import json
import math
import os
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import cv2
import fitz  # PyMuPDF
import numpy as np


MAX_WORK_DIM_PX = 1100
MAX_THUMB_DIM_PX = 340


def render_page_bgr(page: fitz.Page, max_dim: int = MAX_WORK_DIM_PX) -> np.ndarray:
    rect = page.rect
    max_pt = max(float(rect.width), float(rect.height), 1.0)
    scale = min(2.0, max_dim / max_pt)
    pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
    arr = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, pix.n)
    if pix.n == 4:
        bgr = cv2.cvtColor(arr, cv2.COLOR_RGBA2BGR)
    elif pix.n == 1:
        bgr = cv2.cvtColor(arr, cv2.COLOR_GRAY2BGR)
    else:
        bgr = cv2.cvtColor(arr, cv2.COLOR_RGB2BGR)
    return bgr


def rotate_bgr_clockwise(img: np.ndarray, deg: int) -> np.ndarray:
    norm = deg % 360
    if norm == 90:
        return cv2.rotate(img, cv2.ROTATE_90_CLOCKWISE)
    if norm == 180:
        return cv2.rotate(img, cv2.ROTATE_180)
    if norm == 270:
        return cv2.rotate(img, cv2.ROTATE_90_COUNTERCLOCKWISE)
    return img


def deskew_bgr(img: np.ndarray, skew_deg: float) -> np.ndarray:
    if abs(skew_deg) < 0.4 or abs(skew_deg) > 10.0:
        return img
    h, w = img.shape[:2]
    center = (w / 2.0, h / 2.0)
    matrix = cv2.getRotationMatrix2D(center, skew_deg, 1.0)
    return cv2.warpAffine(
        img,
        matrix,
        (w, h),
        flags=cv2.INTER_CUBIC,
        borderMode=cv2.BORDER_CONSTANT,
        borderValue=(255, 255, 255),
    )


def save_thumbnail(img_bgr: np.ndarray, out_path: Path) -> None:
    h, w = img_bgr.shape[:2]
    scale = min(1.0, MAX_THUMB_DIM_PX / float(max(h, w, 1)))
    if scale < 1.0:
        thumb = cv2.resize(
            img_bgr,
            (max(1, int(round(w * scale))), max(1, int(round(h * scale)))),
            interpolation=cv2.INTER_AREA,
        )
    else:
        thumb = img_bgr
    out_path.parent.mkdir(parents=True, exist_ok=True)
    ok, encoded = cv2.imencode(".png", thumb)
    if ok:
        out_path.write_bytes(encoded.tobytes())


def detect_coarse_rotation_deg(gray: np.ndarray, pdf_rotation_deg: int) -> Tuple[int, List[str]]:
    """
    Detect whether a rendered page needs a 0/90/180/270 degree clockwise adjustment
    to appear upright. Merges glyph-sized blobs horizontally vs vertically and
    measures elongated word-line span lengths so tall CAD vertical shaft lines
    never trigger false 90-degree flips.
    """
    h, w = gray.shape[:2]
    reasons: List[str] = []

    y0, y1 = int(h * 0.025), int(h * 0.975)
    x0, x1 = int(w * 0.025), int(w * 0.975)
    crop = gray[y0:y1, x0:x1]
    if crop.size == 0:
        return 0, reasons

    _, fg = cv2.threshold(crop, 205, 255, cv2.THRESH_BINARY_INV)
    num_labels, _, stats, _ = cv2.connectedComponentsWithStats(fg, connectivity=8)

    glyph_mask = np.zeros_like(fg)
    glyph_count = 0
    for idx in range(1, num_labels):
        bw = int(stats[idx, cv2.CC_STAT_WIDTH])
        bh = int(stats[idx, cv2.CC_STAT_HEIGHT])
        area = int(stats[idx, cv2.CC_STAT_AREA])
        # Ignore giant border frames, shaft lines, and tiny noise specks
        if 3 <= bw <= 65 and 3 <= bh <= 65 and 6 <= area <= 1200:
            gx = int(stats[idx, cv2.CC_STAT_LEFT])
            gy = int(stats[idx, cv2.CC_STAT_TOP])
            glyph_mask[gy : gy + bh, gx : gx + bw] = fg[gy : gy + bh, gx : gx + bw]
            glyph_count += 1

    # Merge glyphs horizontally vs vertically and measure total span of true word chains (>= 2.5x aspect)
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

    if pdf_rotation_deg in (90, 270) and is_portrait_canvas:
        fix = (360 - pdf_rotation_deg) % 360
        if v_span > max(120, h_span * 1.25):
            reasons.append(f"Sideways PDF rotation metadata ({pdf_rotation_deg}°) restored upright")
            return fix, reasons

    if glyph_count >= 12 and v_span > max(180, h_span * 1.35):
        suggested = 270 if pdf_rotation_deg == 0 else (360 - pdf_rotation_deg) % 360
        if suggested == 0:
            suggested = 270
        reasons.append(f"Vertical text flow detected; normalized {suggested}° clockwise")
        return suggested, reasons

    if pdf_rotation_deg == 180:
        reasons.append("PDF 180° inverted page flag normalized")
        return 180, reasons

    return 0, reasons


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
    ink_ratio = float(np.mean(inner < 215)) if inner.size > 0 else 0.0

    if ink_ratio < 0.004 and vector_path_count < 30:
        reasons.append("Blank or near-empty separator page")
        return "ADMIN_NON_DRAWING", True, 0.96, reasons

    # Strong CAD indicator (vector stroke paths or CAD sheet header strings)
    cad_keywords = (
        "general arrangement",
        "general drawing",
        "installation layout",
        "floor chart",
        "hoistway",
        "machine room",
        "pit depth",
        "headroom",
        "car dimensions",
        "layout for builder",
        "sl drawing",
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
    )
    has_admin_text = any(kw in text_lower for kw in admin_keywords)

    if has_admin_text and vector_path_count < 400 and not has_cad_text:
        reasons.append("Matched submittal cover or email header wording without CAD geometry")
        return "ADMIN_NON_DRAWING", True, 0.92, reasons

    if vector_path_count >= 400 or has_cad_text:
        reasons.append("Verified engineering drawing structure / CAD vector density")
        return "CAD_DRAWING", False, 0.95, reasons

    # Visual image/geometry checks for pure scanned pages or visual finish slides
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

    max_pt = max(width_pt, height_pt)
    min_pt = min(width_pt, height_pt)
    is_a4_or_smaller_scan = max_pt <= 860.0 and min_pt <= 620.0

    # A4 (595x842pt) raster scans without CAD text/vectors match office emails & SDS cover forms;
    # genuine KONE GAD sheets arrive on A3/A1 paper (~1190x842 or 2384x1684) or vector viewports.
    if is_a4_or_smaller_scan and image_count >= 1 and text_char_count < 50:
        reasons.append("A4 raster form/email size without CAD drawing vector geometry")
        return "ADMIN_NON_DRAWING", True, 0.88, reasons

    # Larger scanned sheets or engineering landscape/wide layouts
    aspect_ratio = float(w) / float(max(h, 1))
    if not is_a4_or_smaller_scan and (long_line_count >= 4 or aspect_ratio >= 1.15):
        reasons.append("Large-format engineering sheet (A3/A1 CAD scan)")
        return "CAD_DRAWING", False, 0.88, reasons

    if aspect_ratio < 0.85 and long_line_count < 5:
        reasons.append("Portrait form/email layout without outer CAD drawing border frame")
        return "ADMIN_NON_DRAWING", True, 0.84, reasons

    if image_count >= 1 and text_char_count == 0 and long_line_count <= 2:
        reasons.append("Scanned form/letter page without engineering drawing frame")
        return "ADMIN_NON_DRAWING", True, 0.78, reasons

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
            page = doc.load_page(idx)
            pdf_rot = int(page.rotation or 0)
            extracted_text = (page.get_text("text") or "").strip()
            text_chars = len(extracted_text)
            vector_paths = len(page.get_drawings())
            image_count = len(page.get_images(full=False))
            is_raster_like = text_chars < 60 or image_count >= 1

            bgr_raw = render_page_bgr(page, MAX_WORK_DIM_PX)
            gray_raw = cv2.cvtColor(bgr_raw, cv2.COLOR_BGR2GRAY)

            rot_fix_deg, rot_reasons = detect_coarse_rotation_deg(gray_raw, pdf_rot)
            bgr_rot = rotate_bgr_clockwise(bgr_raw, rot_fix_deg)
            gray_rot = cv2.cvtColor(bgr_rot, cv2.COLOR_BGR2GRAY)

            skew_deg = detect_fine_skew_deg(gray_rot, is_raster_like)
            bgr_norm = deskew_bgr(bgr_rot, skew_deg)
            if abs(skew_deg) >= 0.45:
                rot_reasons.append(f"Deskewed {skew_deg:+.2f}°")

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
) -> Dict[str, Any]:
    if not pdf_path.is_file():
        return {"ok": False, "code": "PDF_FILE_MISSING", "message": "Source PDF missing."}

    doc = fitz.open(str(pdf_path))
    try:
        if page_number < 1 or page_number > doc.page_count:
            return {"ok": False, "code": "INVALID_PAGE_NUMBER", "message": "Page number out of range."}
        page = doc.load_page(page_number - 1)
        bgr = render_page_bgr(page, MAX_WORK_DIM_PX)
        bgr = rotate_bgr_clockwise(bgr, rotation_deg)
        bgr = deskew_bgr(bgr, skew_deg)
        save_thumbnail(bgr, out_png_path)
        return {"ok": True, "thumbFilename": out_png_path.name}
    finally:
        doc.close()


def main() -> int:
    if len(sys.argv) >= 2 and sys.argv[1] == "--render-single":
        if len(sys.argv) != 7:
            print(json.dumps({"ok": False, "code": "INVALID_ARGS", "message": "Expected 5 args after --render-single"}))
            return 0
        pdf_path = Path(os.path.abspath(sys.argv[2]))
        page_num = int(sys.argv[3])
        out_png = Path(os.path.abspath(sys.argv[4]))
        rot_deg = int(sys.argv[5]) % 360
        skew_deg = float(sys.argv[6])
        print(json.dumps(render_single_normalized_thumb(pdf_path, page_num, out_png, rot_deg, skew_deg)))
        return 0

    if len(sys.argv) < 3:
        print(json.dumps({"ok": False, "code": "INVALID_ARGS", "message": "Expected <pdf_path> <norm_thumbs_dir>."}))
        return 0

    pdf_path = Path(os.path.abspath(sys.argv[1]))
    norm_thumbs_dir = Path(os.path.abspath(sys.argv[2]))
    print(json.dumps(triage_pdf(pdf_path, norm_thumbs_dir)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
