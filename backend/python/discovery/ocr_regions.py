from typing import Any, Callable, List, Optional, Tuple

import cv2
import fitz  # PyMuPDF
import numpy as np

from discovery.classifiers import count_view_signature_hits
from extractors.table_grid import extract_raster_table_cells, extract_vector_table_cells
from pdf_utils import pixmap_to_bgr, render_page_bgr, rotate_bgr_clockwise

MAX_TB_OCR_WIDTH = 880
_TB_CUE_KEYWORDS = (
    "drawing title",
    "equipment",
    "general drawing",
    "installation layout",
    "layout for builder",
    "authority approval",
    "floor chart",
    "landing drawing",
    "car interior",
    "cop drawing",
)


def render_normalized_page_bgr(
    page: fitz.Page, rotation_deg: int, skew_deg: float
) -> np.ndarray:
    return render_page_bgr(
        page,
        max_dim=2000,
        max_scale=2.4,
        rotation_deg=rotation_deg,
        skew_deg=skew_deg,
    )


def crop_norm_box(
    img_bgr: np.ndarray, box: Tuple[float, float, float, float], max_width: int
) -> np.ndarray:
    h, w = img_bgr.shape[:2]
    x0 = max(0, min(w - 1, int(round(w * box[0]))))
    y0 = max(0, min(h - 1, int(round(h * box[1]))))
    x1 = max(x0 + 1, min(w, int(round(w * box[2]))))
    y1 = max(y0 + 1, min(h, int(round(h * box[3]))))
    crop = img_bgr[y0:y1, x0:x1]
    cw = crop.shape[1]
    if cw > max_width:
        scale = max_width / float(cw)
        crop = cv2.resize(
            crop,
            (max_width, max(1, int(round(crop.shape[0] * scale)))),
            interpolation=cv2.INTER_AREA,
        )
    return crop


def ocr_crop(engine: Any, crop_bgr: np.ndarray) -> List[str]:
    out = engine(crop_bgr)
    txts = getattr(out, "txts", None)
    if not txts:
        return []
    return [str(t).strip() for t in txts if str(t).strip()]


def run_coarse_canvas_sweep(
    bgr_norm: np.ndarray,
    engine: Any,
    overlap: float = 0.08,
    max_width: int = 1350,
) -> List[str]:
    """Run an overlapping 2x2 coarse OCR sweep over the normalized page BGR."""
    half_ov = max(0.0, float(overlap)) * 0.5
    lines: List[str] = []
    for row_idx in range(2):
        ry0 = max(0.0, row_idx * 0.5 - (half_ov if row_idx > 0 else 0.0))
        ry1 = min(1.0, (row_idx + 1) * 0.5 + (half_ov if row_idx == 0 else 0.0))
        for col_idx in range(2):
            tx0 = max(0.0, col_idx * 0.5 - (half_ov if col_idx > 0 else 0.0))
            tx1 = min(1.0, (col_idx + 1) * 0.5 + (half_ov if col_idx == 0 else 0.0))
            tile_crop = crop_norm_box(bgr_norm, (tx0, ry0, tx1, ry1), max_width)
            lines.extend(ocr_crop(engine, tile_crop))
    return lines


def run_rapidocr_regions(
    page: fitz.Page,
    rot_deg: int,
    skew_deg: float,
    native_text: str,
    get_ocr: Callable[[], Any],
) -> Tuple[List[str], List[str], List[str], List[str], np.ndarray]:
    """Run multi-region RapidOCR on title block, top strip, side panel, and center canvas."""
    engine = get_ocr()
    bgr_norm = render_normalized_page_bgr(page, rot_deg, skew_deg)
    w_pt = max(float(page.rect.width), 1.0)
    h_pt = max(float(page.rect.height), 1.0)

    vec_tb = extract_vector_table_cells(page, rot_deg).get("titleBlockBbox")
    dyn_tb = vec_tb or extract_raster_table_cells(bgr_norm).get("titleBlockBbox")

    if dyn_tb is not None:
        tb_x0, tb_y0, tb_x1, tb_y1 = dyn_tb
        tb_x0 = max(0.0, tb_x0 - 0.01)
        tb_y0 = max(0.0, tb_y0 - 0.01)
        tb_x1 = min(1.0, tb_x1 + 0.01)
        tb_y1 = min(1.0, tb_y1 + 0.01)
        if (tb_x1 - tb_x0) > 0.32:
            corner_box = (tb_x0 + 0.45 * (tb_x1 - tb_x0), tb_y0, tb_x1, tb_y1)
            mid_box = (tb_x0, tb_y0, tb_x0 + 0.65 * (tb_x1 - tb_x0), tb_y1)
        else:
            corner_box = (tb_x0, tb_y0, tb_x1, tb_y1)
            mid_box = (max(0.45, tb_x0 - 0.25), max(0.76, tb_y0 - 0.04), min(0.95, tb_x0 + 0.12), 0.99)
    else:
        corner_box = (0.79, 0.87, 0.99, 0.99)
        mid_box = (0.48, 0.84, 0.83, 0.99)

    tb_corner_crop = crop_norm_box(bgr_norm, corner_box, MAX_TB_OCR_WIDTH)
    tb_res = ocr_crop(engine, tb_corner_crop) + ([native_text] if native_text else [])
    tb_joined_preview = "\n".join(tb_res).lower()
    if "drawing title" not in tb_joined_preview and "equipment" not in tb_joined_preview:
        tb_mid_crop = crop_norm_box(bgr_norm, mid_box, MAX_TB_OCR_WIDTH)
        tb_res = ocr_crop(engine, tb_mid_crop) + tb_res
        tb_joined_preview = "\n".join(tb_res).lower()

    top_crop = crop_norm_box(bgr_norm, (0.02, 0.02, 0.98, 0.18), 1500)
    top_res = ocr_crop(engine, top_crop)
    panel_crop = crop_norm_box(bgr_norm, (0.75, 0.34, 0.99, 0.78), 760)
    panel_res = ocr_crop(engine, panel_crop)
    mid_crop = crop_norm_box(bgr_norm, (0.03, 0.22, 0.96, 0.95), 1650)
    mid_res = ocr_crop(engine, mid_crop)
    mid_low_joined = "\n".join(mid_res).lower()
    if len(mid_res) <= 8 or not any(
        kw in mid_low_joined
        for kw in (
            "car and shaft",
            "plumbing",
            "top clearances",
            "pit clearances",
            "lifting eye",
            "forces on pit",
            "guide rail",
            "dividing beam",
            "lift well accessories",
            "osg location",
            "tension weight",
            "view from",
            "for landing call",
        )
    ):
        bot_cap_crop = crop_norm_box(bgr_norm, (0.03, 0.84, 0.65, 0.96), 1100)
        bot_cap_lines = ocr_crop(engine, bot_cap_crop)
        for line in bot_cap_lines:
            if line not in mid_res:
                mid_res.append(line)
        mid_low_joined = "\n".join(mid_res).lower()
    has_explicit_i_view = any(
        kw in mid_low_joined
        for kw in (
            "machine room",
            "shaft overview",
            "car and shaft",
            "plan for hook",
            "terrace plan",
        )
    )
    if (
        "install" in tb_joined_preview
        and not has_explicit_i_view
        and "for elevator" not in "\n".join(panel_res).lower()
    ):
        hi_mid_clip = fitz.Rect(w_pt * 0.04, h_pt * 0.20, w_pt * 0.96, h_pt * 0.72)
        hi_s = min(3.2, 2100.0 / max(hi_mid_clip.width, hi_mid_clip.height, 1.0))
        hi_pix = page.get_pixmap(matrix=fitz.Matrix(hi_s, hi_s), clip=hi_mid_clip, alpha=False)
        hi_bgr = pixmap_to_bgr(hi_pix)
        if rot_deg:
            hi_bgr = rotate_bgr_clockwise(hi_bgr, rot_deg)
        mid_res.extend(ocr_crop(engine, hi_bgr))

    # CLAHE contrast fallback for very faint bracket/detail scans
    if len(tb_res) <= 2 and len(top_res) <= 3 and len(mid_res) <= 4:
        faint_crop = crop_norm_box(bgr_norm, (0.04, 0.10, 0.98, 0.98), 1700)
        lab = cv2.cvtColor(faint_crop, cv2.COLOR_BGR2LAB)
        l_ch, a_ch, b_ch = cv2.split(lab)
        l_boost = cv2.createCLAHE(clipLimit=3.5, tileGridSize=(8, 8)).apply(l_ch)
        boost_bgr = cv2.cvtColor(cv2.merge([l_boost, a_ch, b_ch]), cv2.COLOR_LAB2BGR)
        boost_lines = ocr_crop(engine, boost_bgr)
        if boost_lines:
            mid_res.extend(boost_lines)

    # Adaptive 2x2 coarse canvas sweep, strictly gated so conventional VariPDM sheets skip it
    collected_text = "\n".join(tb_res + top_res + panel_res + mid_res)
    view_sig_hits = count_view_signature_hits(collected_text)
    has_tb_cues = any(kw in tb_joined_preview for kw in _TB_CUE_KEYWORDS)
    tb_missing = (dyn_tb is None) and not has_tb_cues
    mid_sparse = len(mid_res) <= 6 or len("".join(mid_res).strip()) < 80
    if view_sig_hits < 2 or (tb_missing and mid_sparse):
        sweep_lines = run_coarse_canvas_sweep(bgr_norm, engine, overlap=0.08, max_width=1350)
        seen_norm = {ln.strip().lower() for ln in mid_res}
        for line in sweep_lines:
            norm_line = line.strip().lower()
            if norm_line and norm_line not in seen_norm:
                seen_norm.add(norm_line)
                mid_res.append(line)

    return tb_res, top_res, panel_res, mid_res, bgr_norm
