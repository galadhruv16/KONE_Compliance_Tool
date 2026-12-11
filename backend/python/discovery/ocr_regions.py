from typing import Any, Callable, List, Optional, Tuple

import cv2
import fitz  # PyMuPDF
import numpy as np

from pdf_utils import pixmap_to_bgr, render_page_bgr, rotate_bgr_clockwise

MAX_TB_OCR_WIDTH = 880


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

    tb_corner_crop = crop_norm_box(bgr_norm, (0.79, 0.87, 0.99, 0.99), MAX_TB_OCR_WIDTH)
    tb_res = ocr_crop(engine, tb_corner_crop) + ([native_text] if native_text else [])
    tb_joined_preview = "\n".join(tb_res).lower()
    if "drawing title" not in tb_joined_preview and "equipment" not in tb_joined_preview:
        tb_mid_crop = crop_norm_box(bgr_norm, (0.48, 0.84, 0.83, 0.99), MAX_TB_OCR_WIDTH)
        tb_res = ocr_crop(engine, tb_mid_crop) + tb_res

    top_crop = crop_norm_box(bgr_norm, (0.02, 0.02, 0.98, 0.18), 1500)
    top_res = ocr_crop(engine, top_crop)
    panel_crop = crop_norm_box(bgr_norm, (0.75, 0.34, 0.99, 0.78), 760)
    panel_res = ocr_crop(engine, panel_crop)
    mid_crop = crop_norm_box(bgr_norm, (0.03, 0.24, 0.96, 0.86), 1450)
    mid_res = ocr_crop(engine, mid_crop)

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

    return tb_res, top_res, panel_res, mid_res, bgr_norm
