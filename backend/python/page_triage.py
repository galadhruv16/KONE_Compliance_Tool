import json
import logging
import math
import os
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import cv2
import fitz  # PyMuPDF
import numpy as np

SCRIPT_DIR = str(Path(__file__).resolve().parent)
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

from pdf_utils import (
    adaptive_foreground_mask,
    assess_scan_quality,
    create_rapidocr,
    deskew_bgr,
    detect_cad_frame_and_title_block,
    emit_progress,
    render_page_bgr as _shared_render_page_bgr,
    rotate_bgr_clockwise,
    save_bgr_png,
)


MAX_WORK_DIM_PX = 1100
MAX_THUMB_DIM_PX = 340

_CLS_ENGINE: Any = None
_TRIAGE_OCR_ENGINE: Any = None


def _get_cls_engine() -> Any:
    global _CLS_ENGINE
    if _CLS_ENGINE is None:
        _CLS_ENGINE = create_rapidocr(use_det=False, use_cls=True, use_rec=False)
    return _CLS_ENGINE


def _get_triage_ocr_engine() -> Any:
    global _TRIAGE_OCR_ENGINE
    if _TRIAGE_OCR_ENGINE is None:
        _TRIAGE_OCR_ENGINE = create_rapidocr()
    return _TRIAGE_OCR_ENGINE


def render_page_bgr(page: fitz.Page, max_dim: int = MAX_WORK_DIM_PX) -> np.ndarray:
    max_scale = 4.0 if max_dim > MAX_WORK_DIM_PX else 2.0
    return _shared_render_page_bgr(page, max_dim=max_dim, max_scale=max_scale)


def save_thumbnail(
    img_bgr: np.ndarray, out_path: Path, max_dim: int = MAX_THUMB_DIM_PX
) -> bool:
    h, w = img_bgr.shape[:2]
    scale = min(1.0, float(max_dim) / float(max(h, w, 1)))
    if scale < 1.0:
        thumb = cv2.resize(
            img_bgr,
            (max(1, int(round(w * scale))), max(1, int(round(h * scale)))),
            interpolation=cv2.INTER_AREA,
        )
    else:
        thumb = img_bgr
    return save_bgr_png(thumb, out_path)


def _extract_word_line_crops_bgr(gray_upright: np.ndarray, max_crops: int = 16) -> List[np.ndarray]:
    """Extract up to `max_crops` horizontal word-line BGR patches for 0 vs 180 orientation voting."""
    h, w = gray_upright.shape[:2]
    y0, y1 = int(h * 0.025), int(h * 0.975)
    x0, x1 = int(w * 0.025), int(w * 0.975)
    inner = gray_upright[y0:y1, x0:x1]
    if inner.size == 0:
        return []

    fg = adaptive_foreground_mask(inner)
    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(fg, connectivity=8)
    valid = (
        (stats[1:, cv2.CC_STAT_WIDTH] >= 3)
        & (stats[1:, cv2.CC_STAT_WIDTH] <= 65)
        & (stats[1:, cv2.CC_STAT_HEIGHT] >= 3)
        & (stats[1:, cv2.CC_STAT_HEIGHT] <= 65)
        & (stats[1:, cv2.CC_STAT_AREA] >= 6)
        & (stats[1:, cv2.CC_STAT_AREA] <= 1200)
    )
    keep_lut = np.zeros(num_labels, dtype=np.uint8)
    keep_lut[1:][valid] = 255
    glyph_mask = keep_lut[labels]

    horiz_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (15, 1))
    h_merged = cv2.dilate(glyph_mask, horiz_kernel)
    h_num, _, h_stats, _ = cv2.connectedComponentsWithStats(h_merged)

    boxes: List[Tuple[int, int, int, int, int]] = []
    ih, iw = inner.shape[:2]
    for i in range(1, h_num):
        bx = int(h_stats[i, cv2.CC_STAT_LEFT])
        by = int(h_stats[i, cv2.CC_STAT_TOP])
        bw = int(h_stats[i, cv2.CC_STAT_WIDTH])
        bh = int(h_stats[i, cv2.CC_STAT_HEIGHT])
        if bw >= 38 and bh >= 10 and (float(bw) / float(max(bh, 1))) >= 2.2:
            if bw <= int(0.65 * iw) and bh <= int(0.12 * ih):
                boxes.append((bw * bh, x0 + bx, y0 + by, bw, bh))

    boxes.sort(key=lambda item: item[0], reverse=True)
    crops: List[np.ndarray] = []
    for _, rx, ry, rw, rh in boxes[:max_crops]:
        px0 = max(0, rx - 4)
        py0 = max(0, ry - 4)
        px1 = min(w, rx + rw + 4)
        py1 = min(h, ry + rh + 4)
        patch = gray_upright[py0:py1, px0:px1]
        if patch.size == 0:
            continue
        crops.append(cv2.cvtColor(patch, cv2.COLOR_GRAY2BGR))
    return crops


_TB_ORIENTATION_KEYWORDS = (
    "kone",
    "drawing",
    "layout",
    "general",
    "install",
    "builder",
    "authority",
    "equipment",
    "project",
    "version",
    "date",
    "scale",
    "sheet",
    "elevator",
    "lift",
    "floor",
)


def _count_tb_orientation_hits(ocr_engine: Any, gray_img: np.ndarray) -> int:
    uh, uw = gray_img.shape[:2]
    roi = gray_img[int(uh * 0.72) :, int(uw * 0.62) :]
    if roi.size == 0:
        return 0
    out = ocr_engine(cv2.cvtColor(roi, cv2.COLOR_GRAY2BGR))
    txts = getattr(out, "txts", None) or []
    joined = " ".join(str(t).lower() for t in txts)
    return sum(1 for kw in _TB_ORIENTATION_KEYWORDS if kw in joined)


def detect_coarse_rotation_deg(
    gray: np.ndarray,
    pdf_rotation_deg: int,
    is_raster_like: bool = False,
    cls_engine: Any = None,
) -> Tuple[int, List[str]]:
    """
    Detect whether a rendered page needs a 0/90/180/270 degree clockwise adjustment
    to appear upright. Resolves axis orientation first via elongated word-line span,
    then checks 4-way polarity (0 vs 180 and 90 vs 270) via title-block corner density
    and RapidOCR Cls text orientation voting.
    """
    h, w = gray.shape[:2]
    reasons: List[str] = []

    y0, y1 = int(h * 0.025), int(h * 0.975)
    x0, x1 = int(w * 0.025), int(w * 0.975)
    crop = gray[y0:y1, x0:x1]
    if crop.size == 0:
        return 0, reasons

    fg = adaptive_foreground_mask(crop)
    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(fg, connectivity=8)

    valid = (
        (stats[1:, cv2.CC_STAT_WIDTH] >= 3)
        & (stats[1:, cv2.CC_STAT_WIDTH] <= 65)
        & (stats[1:, cv2.CC_STAT_HEIGHT] >= 3)
        & (stats[1:, cv2.CC_STAT_HEIGHT] <= 65)
        & (stats[1:, cv2.CC_STAT_AREA] >= 6)
        & (stats[1:, cv2.CC_STAT_AREA] <= 1200)
    )
    glyph_count = int(np.count_nonzero(valid))
    keep_lut = np.zeros(num_labels, dtype=np.uint8)
    keep_lut[1:][valid] = 255
    glyph_mask = keep_lut[labels]

    horiz_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (13, 1))
    vert_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (1, 13))
    h_merged = cv2.dilate(glyph_mask, horiz_kernel)
    v_merged = cv2.dilate(glyph_mask, vert_kernel)

    h_num, _, h_stats, _ = cv2.connectedComponentsWithStats(h_merged)
    v_num, _, v_stats, _ = cv2.connectedComponentsWithStats(v_merged)

    h_span = sum(
        int(h_stats[i, cv2.CC_STAT_WIDTH])
        for i in range(1, h_num)
        if h_stats[i, cv2.CC_STAT_WIDTH] >= 36
        and h_stats[i, cv2.CC_STAT_WIDTH] >= 2.5 * max(int(h_stats[i, cv2.CC_STAT_HEIGHT]), 1)
    )
    v_span = sum(
        int(v_stats[i, cv2.CC_STAT_HEIGHT])
        for i in range(1, v_num)
        if v_stats[i, cv2.CC_STAT_HEIGHT] >= 36
        and v_stats[i, cv2.CC_STAT_HEIGHT] >= 2.5 * max(int(v_stats[i, cv2.CC_STAT_WIDTH]), 1)
    )

    is_portrait_canvas = h > w * 1.05
    is_vertical_axis = (
        (pdf_rotation_deg in (90, 270) and is_portrait_canvas and v_span > max(120, h_span * 1.25))
        or (glyph_count >= 12 and v_span > max(150, h_span * 1.30))
    )

    if is_vertical_axis and not is_portrait_canvas:
        _, has_tb_upright = detect_cad_frame_and_title_block(gray)
        if has_tb_upright or pdf_rotation_deg in (90, 270):
            tb_hits_upright = _count_tb_orientation_hits(_get_triage_ocr_engine(), gray)
            if tb_hits_upright >= 2:
                is_vertical_axis = False

    if is_vertical_axis:
        cand_deg = 270 if pdf_rotation_deg == 0 else ((360 - pdf_rotation_deg) % 360 or 270)
        if pdf_rotation_deg in (90, 270) and is_portrait_canvas and cand_deg == (360 - pdf_rotation_deg) % 360:
            reasons.append(f"Sideways PDF rotation metadata ({pdf_rotation_deg}°) restored upright")
        else:
            reasons.append(f"Vertical text flow detected; normalized {cand_deg}° clockwise")
    else:
        cand_deg = 0 if pdf_rotation_deg != 180 else 180
        if cand_deg == 180:
            reasons.append("PDF 180° inverted page flag normalized")

    if is_raster_like or pdf_rotation_deg != 0:
        upright_cand = rotate_bgr_clockwise(gray, cand_deg)
        uh, uw = upright_cand.shape[:2]
        fg_up = adaptive_foreground_mask(upright_cand)
        br_roi = fg_up[int(uh * 0.78) :, int(uw * 0.65) :]
        tl_roi = fg_up[: int(uh * 0.22), : int(uw * 0.35)]
        br_density = float(np.mean(br_roi > 0)) if br_roi.size > 0 else 0.0
        tl_density = float(np.mean(tl_roi > 0)) if tl_roi.size > 0 else 0.0

        crops_bgr = _extract_word_line_crops_bgr(upright_cand, max_crops=16)
        cls_0_votes = 0
        cls_180_votes = 0
        if crops_bgr:
            engine = cls_engine if cls_engine is not None else _get_cls_engine()
            for crop_bgr in crops_bgr:
                out = engine(crop_bgr)
                cls_res = getattr(out, "cls_res", None)
                if not cls_res:
                    continue
                label = str(cls_res[0][0]).strip()
                score = float(cls_res[0][1])
                if score < 0.60:
                    continue
                if label == "180":
                    cls_180_votes += 1
                elif label == "0":
                    cls_0_votes += 1

        valid_cls_votes = cls_0_votes + cls_180_votes
        _, has_tb_0 = detect_cad_frame_and_title_block(upright_cand)
        upright_180 = rotate_bgr_clockwise(upright_cand, 180)
        _, has_tb_180 = detect_cad_frame_and_title_block(upright_180)

        should_flip_180 = False
        if valid_cls_votes > 0:
            if has_tb_0 and not has_tb_180:
                should_flip_180 = valid_cls_votes >= 6 and cls_180_votes >= int(0.85 * valid_cls_votes)
            elif br_density > tl_density:
                should_flip_180 = cls_180_votes >= max(4, int(0.75 * valid_cls_votes))
            else:
                should_flip_180 = (
                    cls_180_votes >= max(2, int(0.65 * valid_cls_votes))
                    or (cls_180_votes > cls_0_votes and tl_density >= max(0.002, br_density * 1.4))
                )

        if should_flip_180 and has_tb_0:
            ocr_engine = _get_triage_ocr_engine()
            hits_0 = _count_tb_orientation_hits(ocr_engine, upright_cand)
            hits_180 = _count_tb_orientation_hits(ocr_engine, upright_180)
            if hits_0 > hits_180:
                should_flip_180 = False

        if should_flip_180:
            cand_deg = (cand_deg + 180) % 360
            reasons.append("Text-orientation classifier detected 180° inversion; flipped upright")

    return cand_deg, reasons


def detect_fine_skew_deg(gray_upright: np.ndarray, is_raster_like: bool) -> float:
    if not is_raster_like:
        return 0.0

    h, w = gray_upright.shape[:2]
    inner = gray_upright[int(h * 0.08) : int(h * 0.92), int(w * 0.08) : int(w * 0.92)]
    if inner.size == 0:
        return 0.0

    scale = min(1.0, 620.0 / float(max(inner.shape[0], inner.shape[1], 1)))
    if scale < 1.0:
        inner = cv2.resize(
            inner,
            (max(1, int(inner.shape[1] * scale)), max(1, int(inner.shape[0] * scale))),
            interpolation=cv2.INTER_AREA,
        )

    edges = cv2.Canny(inner, 60, 160, apertureSize=3)
    lines = cv2.HoughLinesP(
        edges,
        rho=1,
        theta=np.pi / 360.0,
        threshold=65,
        minLineLength=max(45, int(min(inner.shape[:2]) * 0.14)),
        maxLineGap=8,
    )
    if lines is None or len(lines) == 0:
        return 0.0

    angles_with_weights: List[Tuple[float, float]] = []
    for line in lines[:, 0, :]:
        x1, y1, x2, y2 = int(line[0]), int(line[1]), int(line[2]), int(line[3])
        dx = float(x2 - x1)
        dy = float(y2 - y1)
        length = math.hypot(dx, dy)
        if length < 35.0:
            continue
        ang = math.degrees(math.atan2(dy, dx))
        # Fold near-horizontal and near-vertical angles into [-8, +8] degrees
        if -8.0 <= ang <= 8.0:
            angles_with_weights.append((ang, length))
        elif ang > 172.0:
            angles_with_weights.append((ang - 180.0, length))
        elif ang < -172.0:
            angles_with_weights.append((ang + 180.0, length))
        elif 82.0 <= ang <= 98.0:
            angles_with_weights.append((ang - 90.0, length))
        elif -98.0 <= ang <= -82.0:
            angles_with_weights.append((ang + 90.0, length))

    if len(angles_with_weights) < 4:
        return 0.0

    angles_with_weights.sort(key=lambda item: item[0])
    total_w = sum(w_val for _, w_val in angles_with_weights)
    cum = 0.0
    median_ang = 0.0
    for ang_val, w_val in angles_with_weights:
        cum += w_val
        if cum >= total_w * 0.5:
            median_ang = ang_val
            break

    if abs(median_ang) < 0.45:
        return 0.0
    return round(median_ang, 2)


def classify_page_type(
    bgr_upright: np.ndarray,
    width_pt: float,
    height_pt: float,
    text_sample: str,
    text_char_count: int,
    vector_path_count: int,
    image_count: int,
) -> Tuple[str, bool, float, List[str]]:
    """
    Classify normalized page into CAD_DRAWING, ADMIN_NON_DRAWING, or FINISHES_OR_SUPPLEMENTAL.
    Returns: (pageClass, autoSkipped, confidence, reasons)
    """
    reasons: List[str] = []
    text_lower = text_sample.lower()

    h, w = bgr_upright.shape[:2]
    gray = cv2.cvtColor(bgr_upright, cv2.COLOR_BGR2GRAY)
    inner = gray[int(h * 0.02) : int(h * 0.98), int(w * 0.02) : int(w * 0.98)]
    ink_ratio = float(np.mean(adaptive_foreground_mask(inner) > 0)) if inner.size > 0 else 0.0

    if ink_ratio < 0.004 and vector_path_count < 30:
        reasons.append("Blank or near-empty separator page")
        return "ADMIN_NON_DRAWING", True, 0.96, reasons

    cad_keywords = (
        "general arrangement",
        "general drawing",
        "installation layout",
        "floor chart",
        "technical specification",
        "car interior",
        "cop drawing",
        "landing drawing",
        "hoistway",
        "machine room",
        "pit depth",
        "headroom",
        "car dimensions",
        "layout for builder",
        "sl drawing",
        "equipment number",
    )
    has_cad_text = any(kw in text_lower for kw in cad_keywords)
    admin_keywords = (
        "shop drawing submittal",
        "transmittal",
        "dear sir",
        "best regards",
        "warm regards",
        "sent:",
        "subject:",
        "from:",
        "invoice",
        "covering letter",
    )
    has_admin_text = any(kw in text_lower for kw in admin_keywords)

    if has_admin_text and vector_path_count < 400 and not has_cad_text:
        reasons.append("Matched submittal cover or email header wording without CAD geometry")
        return "ADMIN_NON_DRAWING", True, 0.92, reasons

    if vector_path_count >= 400 or has_cad_text:
        reasons.append("Verified engineering drawing structure / CAD vector density")
        return "CAD_DRAWING", False, 0.95, reasons

    hsv = cv2.cvtColor(bgr_upright, cv2.COLOR_BGR2HSV)
    saturated_ratio = float(np.mean((hsv[:, :, 1] > 65) & (hsv[:, :, 2] < 245)))

    edges = cv2.Canny(inner, 60, 160)
    min_frame_len = int(max(h, w) * 0.38)
    long_lines = cv2.HoughLinesP(
        edges,
        rho=1,
        theta=np.pi / 180.0,
        threshold=90,
        minLineLength=min_frame_len,
        maxLineGap=14,
    )
    long_line_count = len(long_lines) if long_lines is not None else 0

    if saturated_ratio > 0.24 and long_line_count < 6:
        reasons.append("High color photo coverage (finishes or visual presentation sheet)")
        return "FINISHES_OR_SUPPLEMENTAL", False, 0.84, reasons

    has_cad_frame, has_tb_grid = detect_cad_frame_and_title_block(gray)
    aspect_ratio = float(w) / float(max(h, 1))

    if image_count >= 1 and text_char_count < 50 and vector_path_count < 400:
        if has_cad_frame or has_tb_grid:
            reasons.append("Detected CAD border frame / title-block grid")
            return "CAD_DRAWING", False, 0.90, reasons

        ocr_eng = _get_triage_ocr_engine()
        top_roi = bgr_upright[: max(1, int(h * 0.45)), :]
        bot_roi = bgr_upright[int(h * 0.75) :, :]
        ocr_chunks: List[str] = []
        for roi in (top_roi, bot_roi):
            if roi.size == 0:
                continue
            rh, rw = roi.shape[:2]
            if rw > 1000:
                scale = 1000.0 / float(rw)
                roi = cv2.resize(roi, (1000, max(1, int(round(rh * scale)))), interpolation=cv2.INTER_AREA)
            out = ocr_eng(roi)
            txts = getattr(out, "txts", None)
            if txts:
                ocr_chunks.extend(str(t) for t in txts if str(t).strip())
        ocr_text_lower = " ".join(ocr_chunks).lower()

        if any(kw in ocr_text_lower for kw in cad_keywords):
            reasons.append("Fast scan OCR matched CAD drawing header keywords")
            return "CAD_DRAWING", False, 0.88, reasons
        if any(kw in ocr_text_lower for kw in admin_keywords):
            reasons.append("Fast scan OCR matched administrative submittal/email keywords")
            return "ADMIN_NON_DRAWING", True, 0.90, reasons
        if aspect_ratio < 0.85 and long_line_count < 4:
            reasons.append("Portrait scan without CAD border frame or engineering keywords")
            return "ADMIN_NON_DRAWING", True, 0.74, reasons
        reasons.append("Defaulted scanned sheet to active drawing pending mapping verification")
        return "CAD_DRAWING", False, 0.72, reasons

    if aspect_ratio >= 1.15 or long_line_count >= 4 or has_cad_frame or has_tb_grid:
        reasons.append("Engineering layout sheet geometry")
        return "CAD_DRAWING", False, 0.88, reasons

    if aspect_ratio < 0.85 and long_line_count < 5:
        reasons.append("Portrait form/email layout without outer CAD drawing border frame")
        return "ADMIN_NON_DRAWING", True, 0.84, reasons

    reasons.append("Defaulted to active drawing sheet pending mapping verification")
    return "CAD_DRAWING", False, 0.72, reasons


def triage_pdf(pdf_path: Path, norm_thumbs_dir: Path) -> Dict[str, Any]:
    if not pdf_path.is_file():
        return {"ok": False, "code": "PDF_FILE_MISSING", "message": "PDF file missing on disk."}

    try:
        doc = fitz.open(str(pdf_path))
    except Exception:
        return {"ok": False, "code": "CORRUPT_PDF_FILE", "message": "Could not open PDF for triage."}

    try:
        norm_thumbs_dir.mkdir(parents=True, exist_ok=True)
        pages_out: List[Dict[str, Any]] = []

        for idx in range(doc.page_count):
            emit_progress(
                "TRIAGE_PAGE",
                idx + 1,
                doc.page_count,
                f"Checking orientation & layout on page {idx + 1} of {doc.page_count}...",
                page_number=idx + 1,
            )
            page = doc.load_page(idx)
            pdf_rot = int(page.rotation or 0)
            extracted_text = (page.get_text("text") or "").strip()
            text_chars = len(extracted_text)
            vector_paths = len(page.get_drawings())
            image_count = len(page.get_images(full=False))
            is_raster_like = text_chars < 60 or image_count >= 1
            is_scan_raster = image_count >= 1 or (text_chars < 60 and vector_paths < 400)
            embedded_max_px: Optional[int] = None
            if image_count >= 1:
                try:
                    img_infos = page.get_image_info(xrefs=False)
                    dims = [
                        max(int(info.get("width", 0)), int(info.get("height", 0)))
                        for info in img_infos
                    ]
                    if dims and max(dims) > 0:
                        embedded_max_px = max(dims)
                except Exception:
                    embedded_max_px = None

            bgr_raw = render_page_bgr(page, MAX_WORK_DIM_PX)
            gray_raw = cv2.cvtColor(bgr_raw, cv2.COLOR_BGR2GRAY)

            rot_fix_deg, rot_reasons = detect_coarse_rotation_deg(
                gray_raw, pdf_rot, is_raster_like=is_raster_like
            )
            bgr_rot = rotate_bgr_clockwise(bgr_raw, rot_fix_deg)
            gray_rot = cv2.cvtColor(bgr_rot, cv2.COLOR_BGR2GRAY)

            skew_deg = detect_fine_skew_deg(gray_rot, is_raster_like)
            bgr_norm = deskew_bgr(bgr_rot, skew_deg)
            gray_norm = cv2.cvtColor(bgr_norm, cv2.COLOR_BGR2GRAY)
            if abs(skew_deg) >= 0.45:
                rot_reasons.append(f"Deskewed {skew_deg:+.2f}°")

            scan_quality = assess_scan_quality(
                gray_norm,
                float(page.rect.width),
                float(page.rect.height),
                is_scan_raster,
                embedded_max_px=embedded_max_px,
            )

            norm_thumb_name = f"page_{idx + 1:04d}.png"
            save_thumbnail(bgr_norm, norm_thumbs_dir / norm_thumb_name)

            page_class, auto_skipped, confidence, class_reasons = classify_page_type(
                bgr_upright=bgr_norm,
                width_pt=float(page.rect.width),
                height_pt=float(page.rect.height),
                text_sample=extracted_text,
                text_char_count=text_chars,
                vector_path_count=vector_paths,
                image_count=image_count,
            )

            all_reasons = rot_reasons + class_reasons
            pages_out.append(
                {
                    "pageNumber": idx + 1,
                    "pageClass": page_class,
                    "autoSkipped": auto_skipped,
                    "effectiveSkipped": auto_skipped,
                    "manualOverride": None,
                    "detectedRotationFixDeg": rot_fix_deg,
                    "effectiveRotationDeg": rot_fix_deg,
                    "skewDeg": skew_deg,
                    "confidence": round(confidence, 2),
                    "reasons": all_reasons,
                    "normThumbFilename": norm_thumb_name,
                    "scanQuality": scan_quality,
                }
            )

        return {"ok": True, "pages": pages_out}
    finally:
        doc.close()


def render_single_normalized_thumb(
    pdf_path: Path,
    page_number: int,
    out_png_path: Path,
    rotation_deg: int,
    skew_deg: float,
    max_dim: Optional[int] = None,
) -> Dict[str, Any]:
    if not pdf_path.is_file():
        return {"ok": False, "code": "PDF_FILE_MISSING", "message": "Source PDF missing."}

    target_dim = MAX_THUMB_DIM_PX if max_dim is None else max(340, min(int(max_dim), 3200))
    work_dim = max(MAX_WORK_DIM_PX, target_dim)

    try:
        doc = fitz.open(str(pdf_path))
    except Exception:
        return {"ok": False, "code": "CORRUPT_PDF_FILE", "message": "Could not open PDF for thumbnail rendering."}
    try:
        if page_number < 1 or page_number > doc.page_count:
            return {"ok": False, "code": "INVALID_PAGE_NUMBER", "message": "Page number out of range."}
        page = doc.load_page(page_number - 1)
        bgr = render_page_bgr(page, work_dim)
        bgr = rotate_bgr_clockwise(bgr, rotation_deg)
        bgr = deskew_bgr(bgr, skew_deg)
        if not save_thumbnail(bgr, out_png_path, max_dim=target_dim):
            return {"ok": False, "code": "THUMBNAIL_WRITE_FAILED", "message": "Failed to encode normalized thumbnail PNG."}
        return {"ok": True, "thumbFilename": out_png_path.name}
    finally:
        doc.close()


def main() -> int:
    try:
        if len(sys.argv) >= 2 and sys.argv[1] == "--render-single":
            if len(sys.argv) not in (7, 8):
                print(json.dumps({"ok": False, "code": "INVALID_ARGS", "message": "Expected 5 or 6 args after --render-single"}))
                return 0
            pdf_path = Path(os.path.abspath(sys.argv[2]))
            page_num = int(sys.argv[3])
            out_png = Path(os.path.abspath(sys.argv[4]))
            rot_deg = int(sys.argv[5]) % 360
            skew_deg = float(sys.argv[6])
            max_dim = int(sys.argv[7]) if len(sys.argv) == 8 else None
            print(json.dumps(render_single_normalized_thumb(pdf_path, page_num, out_png, rot_deg, skew_deg, max_dim)))
            return 0

        if len(sys.argv) < 3:
            print(json.dumps({"ok": False, "code": "INVALID_ARGS", "message": "Expected <pdf_path> <norm_thumbs_dir>."}))
            return 0

        pdf_path = Path(os.path.abspath(sys.argv[1]))
        norm_thumbs_dir = Path(os.path.abspath(sys.argv[2]))
        print(json.dumps(triage_pdf(pdf_path, norm_thumbs_dir)))
        return 0
    except Exception as exc:
        print(json.dumps({"ok": False, "code": "PAGE_TRIAGE_FAILED", "message": f"Page triage worker error: {exc}"}))
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
