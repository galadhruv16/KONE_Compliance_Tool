import re
from typing import Any, Dict, List, Optional, Tuple

import cv2
import fitz  # PyMuPDF
import numpy as np

from pdf_utils import deskew_bgr, pixmap_to_bgr, rotate_bgr_clockwise

REV_MARKUP_SUBTYPES = {
    "FreeText",
    "Text",
    "Ink",
    "Highlight",
    "StrikeOut",
    "Underline",
    "Squiggly",
    "Caret",
    "Popup",
    "Polygon",
    "PolyLine",
    "Line",
    "Circle",
}


class SpatialToken:
    __slots__ = ("x0", "y0", "x1", "y1", "cx", "cy", "text", "source")

    def __init__(
        self,
        x0: float,
        y0: float,
        x1: float,
        y1: float,
        text: str,
        source: str,
    ) -> None:
        self.x0 = x0
        self.y0 = y0
        self.x1 = x1
        self.y1 = y1
        self.cx = (x0 + x1) * 0.5
        self.cy = (y0 + y1) * 0.5
        self.text = text.strip()
        self.source = source


def transform_norm_point(nx: float, ny: float, rotation_deg: int) -> Tuple[float, float]:
    norm = rotation_deg % 360
    if norm == 90:
        return (1.0 - ny, nx)
    if norm == 180:
        return (1.0 - nx, 1.0 - ny)
    if norm == 270:
        return (ny, 1.0 - nx)
    return (nx, ny)


def transform_norm_rect(
    rect: fitz.Rect, page_w: float, page_h: float, rotation_deg: int
) -> Tuple[float, float, float, float]:
    pts = [
        transform_norm_point(rect.x0 / page_w, rect.y0 / page_h, rotation_deg),
        transform_norm_point(rect.x1 / page_w, rect.y1 / page_h, rotation_deg),
    ]
    xs = [max(0.0, min(1.0, p[0])) for p in pts]
    ys = [max(0.0, min(1.0, p[1])) for p in pts]
    return (min(xs), min(ys), max(xs), max(ys))


def is_boilerplate_token(text: str) -> bool:
    u = text.upper()
    if "AUTOMATICALLY GENERATED FILE" in u or "CHECK THE CONTENT FROM THE SOURCE FILE" in u:
        return True
    if "ABBREVIATIONS:" in u and len(text) > 120:
        return True
    if u in {"C  KONE CORPORATION", "KONE CORPORATION"}:
        return True
    return False


def parse_numeric_and_unit(raw: str) -> Tuple[Optional[float], Optional[str]]:
    if not raw:
        return (None, None)
    cleaned = raw.strip().replace(",", "")
    cleaned = re.sub(r"^B(?=\d+\s*°)", "8", cleaned)
    cleaned = re.sub(r"(?<=\d)O(?=\s*(?:°|mm|kg|kW|A|rpm|Hz)\b)", "0", cleaned)
    m = re.match(
        r"^([+-]?\d+(?:\.\d+)?)\s*(°|deg|mm|m/s2|m/s²|m/s|m2|m²|kg|kW|kA|KA|kN|rpm|Hz|V|A|%)?",
        cleaned,
        re.IGNORECASE,
    )
    if not m:
        return (None, None)
    try:
        val = float(m.group(1))
    except ValueError:
        return (None, None)
    unit = m.group(2)
    if unit:
        unit = unit.lower() if unit.lower() in {"mm", "kg", "rpm"} else unit
    return (val, unit)


def cluster_1d_centers(values: List[float], gap: float = 0.045) -> List[float]:
    if not values:
        return []
    pts = sorted(values)
    groups: List[List[float]] = [[pts[0]]]
    for v in pts[1:]:
        if v - groups[-1][-1] <= gap:
            groups[-1].append(v)
        else:
            groups.append([v])
    return [sum(g) / len(g) for g in groups]


def collect_native_and_annot_tokens(
    page: fitz.Page, rotation_deg: int
) -> Tuple[List[SpatialToken], List[Dict[str, Any]], bool]:
    """
    Separate true AutoCAD SHX / CAD Square text items from digital Adobe reviewer markups.
    Returns (cad_tokens, digital_annotations, used_cad_square_mode).
    """
    w = max(float(page.rect.width), 1.0)
    h = max(float(page.rect.height), 1.0)

    annots = list(page.annots() or [])
    square_shx_or_cad = [
        a
        for a in annots
        if a.type
        and a.type[1] == "Square"
        and (
            "SHX" in str(a.info.get("subject") or "").upper()
            or "SHX" in str(a.info.get("title") or "").upper()
            or not str(a.info.get("title") or "").strip()
        )
    ]
    bulk_cad_square_mode = len(square_shx_or_cad) >= 30

    cad_tokens: List[SpatialToken] = []
    digital_annotations: List[Dict[str, Any]] = []

    text_dict = page.get_text("dict") or {}
    for blk in text_dict.get("blocks", []):
        for line in blk.get("lines", []):
            spans = line.get("spans", [])
            if not spans:
                continue
            groups: List[List[Dict[str, Any]]] = []
            for sp in spans:
                sp_txt = str(sp.get("text") or "")
                if not sp_txt.strip() or not sp.get("bbox"):
                    continue
                if not groups:
                    groups.append([sp])
                    continue
                prev_bbox = groups[-1][-1]["bbox"]
                cur_bbox = sp["bbox"]
                if float(cur_bbox[0]) - float(prev_bbox[2]) > 8.0:
                    groups.append([sp])
                else:
                    groups[-1].append(sp)
            for grp in groups:
                grp_txt = "".join(str(s.get("text") or "") for s in grp).strip()
                if not grp_txt or is_boilerplate_token(grp_txt):
                    continue
                gx0 = min(float(s["bbox"][0]) for s in grp)
                gy0 = min(float(s["bbox"][1]) for s in grp)
                gx1 = max(float(s["bbox"][2]) for s in grp)
                gy1 = max(float(s["bbox"][3]) for s in grp)
                x0, y0, x1, y1 = transform_norm_rect(
                    fitz.Rect(gx0, gy0, gx1, gy1), w, h, rotation_deg
                )
                cad_tokens.append(SpatialToken(x0, y0, x1, y1, grp_txt, "NATIVE_TEXT"))

    for idx, annot in enumerate(annots):
        subtype = str(annot.type[1]) if annot.type else "Unknown"
        subj = str(annot.info.get("subject") or "").strip()
        title = str(annot.info.get("title") or "").strip()
        content = str(annot.info.get("content") or "").strip()
        mod_date = str(annot.info.get("modDate") or "").strip() or None
        rect_norm = transform_norm_rect(annot.rect, w, h, rotation_deg)

        is_shx = "SHX" in subj.upper() or "SHX" in title.upper()
        is_bulk_cad_square = (
            bulk_cad_square_mode and subtype == "Square" and not subj and (is_shx or not title)
        )

        if is_shx or is_bulk_cad_square:
            if content and not is_boilerplate_token(content):
                cad_tokens.append(
                    SpatialToken(
                        rect_norm[0],
                        rect_norm[1],
                        rect_norm[2],
                        rect_norm[3],
                        content,
                        "CAD_ANNOT_TEXT",
                    )
                )
            continue

        is_reviewer = subtype in REV_MARKUP_SUBTYPES or subtype == "Square"
        if not is_reviewer:
            continue
        if not content and subtype not in {"Ink", "Highlight", "StrikeOut", "Underline"}:
            continue
        digital_annotations.append(
            {
                "annotId": f"annot-{page.number + 1}-{idx + 1}",
                "sourcePage": page.number + 1,
                "subtype": subtype,
                "author": title or None,
                "subject": subj or None,
                "content": content or f"[{subtype} markup without typed note]",
                "modifiedAt": mod_date,
                "rectNorm": [round(v, 4) for v in rect_norm],
                "nearestCadContext": [],
            }
        )

    return cad_tokens, digital_annotations, bulk_cad_square_mode


def render_crop_bgr(
    page: fitz.Page,
    norm_rect: Tuple[float, float, float, float],
    rotation_deg: int,
    skew_deg: float,
    scale: float,
    max_side: int = 2400,
) -> np.ndarray:
    """
    Render a sub-region expressed in UPRIGHT NORMALIZED coordinates without rotating full high-res buffers unnecessarily.
    """
    w = max(float(page.rect.width), 1.0)
    h = max(float(page.rect.height), 1.0)
    inv_deg = (360 - (rotation_deg % 360)) % 360
    p1 = transform_norm_point(norm_rect[0], norm_rect[1], inv_deg)
    p2 = transform_norm_point(norm_rect[2], norm_rect[3], inv_deg)
    clip = fitz.Rect(
        max(0.0, min(w, min(p1[0], p2[0]) * w)),
        max(0.0, min(h, min(p1[1], p2[1]) * h)),
        max(0.0, min(w, max(p1[0], p2[0]) * w)),
        max(0.0, min(h, max(p1[1], p2[1]) * h)),
    )
    if clip.width < 4 or clip.height < 4:
        clip = page.rect

    eff_scale = scale
    max_dim = max(clip.width, clip.height, 1.0)
    if max_dim * eff_scale > max_side:
        eff_scale = max_side / max_dim

    pix = page.get_pixmap(matrix=fitz.Matrix(eff_scale, eff_scale), clip=clip, alpha=False)
    bgr = pixmap_to_bgr(pix)

    if rotation_deg:
        bgr = rotate_bgr_clockwise(bgr, rotation_deg)
    if abs(skew_deg) >= 0.4:
        bgr = deskew_bgr(bgr, skew_deg)
    return bgr


def ocr_bgr_to_tokens(
    engine: Any,
    bgr: np.ndarray,
    region_box: Tuple[float, float, float, float] = (0.0, 0.0, 1.0, 1.0),
    source_tag: str = "RAPIDOCR_CROP",
) -> List[SpatialToken]:
    out = engine(bgr)
    boxes = getattr(out, "boxes", None)
    txts = getattr(out, "txts", None)
    if not txts or boxes is None:
        return []

    h, w = bgr.shape[:2]
    rw = region_box[2] - region_box[0]
    rh = region_box[3] - region_box[1]
    tokens: List[SpatialToken] = []
    for box, raw_txt in zip(boxes, txts):
        txt = str(raw_txt).strip()
        if not txt or is_boilerplate_token(txt):
            continue
        xs = [float(pt[0]) / max(w, 1) for pt in box]
        ys = [float(pt[1]) / max(h, 1) for pt in box]
        x0 = region_box[0] + min(xs) * rw
        x1 = region_box[0] + max(xs) * rw
        y0 = region_box[1] + min(ys) * rh
        y1 = region_box[1] + max(ys) * rh
        tokens.append(SpatialToken(x0, y0, x1, y1, txt, source_tag))
    return tokens


def _filter_horizontal_tokens(
    tokens: List[SpatialToken],
    img_w: int,
    img_h: int,
    region_box: Tuple[float, float, float, float],
) -> List[SpatialToken]:
    """Keep only upright horizontal text boxes (or <=2 char square markers), dropping vertical text garble."""
    rw = max(region_box[2] - region_box[0], 1e-6)
    rh = max(region_box[3] - region_box[1], 1e-6)
    kept: List[SpatialToken] = []
    for tok in tokens:
        box_w_px = ((tok.x1 - tok.x0) / rw) * img_w
        box_h_px = ((tok.y1 - tok.y0) / rh) * img_h
        if box_w_px >= box_h_px * 0.80 or len(tok.text.strip()) <= 2:
            kept.append(tok)
    return kept


def ocr_bgr_dual_orientation(
    engine: Any,
    bgr: np.ndarray,
    region_box: Tuple[float, float, float, float] = (0.0, 0.0, 1.0, 1.0),
) -> List[SpatialToken]:
    """
    Run orientation-aware RapidOCR:
    1. Upright 0-deg pass keeping horizontal boxes (eliminating garbled vertical text like 260CH / 455PH).
    2. 90-deg CW pass reading vertical CAD dimension strings upright, mapped back to upright page coords.
    """
    h, w = bgr.shape[:2]
    rw = region_box[2] - region_box[0]
    rh = region_box[3] - region_box[1]

    raw_0 = ocr_bgr_to_tokens(engine, bgr, region_box=region_box, source_tag="RAPIDOCR_CROP")
    kept_0 = _filter_horizontal_tokens(raw_0, w, h, region_box)

    rot_bgr = rotate_bgr_clockwise(bgr, 90)
    rot_h, rot_w = rot_bgr.shape[:2]
    raw_90 = ocr_bgr_to_tokens(
        engine, rot_bgr, region_box=(0.0, 0.0, 1.0, 1.0), source_tag="RAPIDOCR_90"
    )
    horiz_90 = _filter_horizontal_tokens(raw_90, rot_w, rot_h, (0.0, 0.0, 1.0, 1.0))

    combined = list(kept_0)
    for rt in horiz_90:
        if len(rt.text.strip()) <= 1:
            continue
        ux0 = region_box[0] + rt.y0 * rw
        ux1 = region_box[0] + rt.y1 * rw
        uy0 = region_box[1] + (1.0 - rt.x1) * rh
        uy1 = region_box[1] + (1.0 - rt.x0) * rh
        mapped = SpatialToken(
            max(0.0, min(1.0, ux0)),
            max(0.0, min(1.0, uy0)),
            max(0.0, min(1.0, ux1)),
            max(0.0, min(1.0, uy1)),
            rt.text,
            "RAPIDOCR_90",
        )
        is_dup = any(
            abs(mapped.cx - ex.cx) <= 0.025
            and abs(mapped.cy - ex.cy) <= 0.025
            and mapped.text.upper() == ex.text.upper()
            for ex in combined
        )
        if not is_dup:
            combined.append(mapped)

    return combined


def recrop_verify_token(
    page: fitz.Page,
    norm_rect: Tuple[float, float, float, float],
    rotation_deg: int,
    skew_deg: float,
    ocr_engine: Any,
    try_vertical: bool = True,
    pad: float = 0.025,
) -> List[SpatialToken]:
    """
    Re-crop a tight region around an uncertain callout at 4.5x DPI + mild CLAHE
    contrast enhancement, trying 0-deg (and optionally 90-deg CW) OCR.
    """
    crop_box = (
        max(0.0, norm_rect[0] - pad),
        max(0.0, norm_rect[1] - pad),
        min(1.0, norm_rect[2] + pad),
        min(1.0, norm_rect[3] + pad),
    )
    bgr = render_crop_bgr(page, crop_box, rotation_deg, skew_deg, scale=4.5, max_side=1600)
    lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB)
    l_ch, a_ch, b_ch = cv2.split(lab)
    l_eq = cv2.createCLAHE(clipLimit=1.8, tileGridSize=(8, 8)).apply(l_ch)
    enhanced = cv2.cvtColor(cv2.merge([l_eq, a_ch, b_ch]), cv2.COLOR_LAB2BGR)

    if try_vertical:
        return ocr_bgr_dual_orientation(ocr_engine, enhanced, region_box=crop_box)
    h, w = enhanced.shape[:2]
    toks = ocr_bgr_to_tokens(ocr_engine, enhanced, region_box=crop_box, source_tag="RAPIDOCR_RECROP")
    return _filter_horizontal_tokens(toks, w, h, crop_box)
