from contextlib import contextmanager
import re
from typing import Any, Callable, Dict, Iterator, List, Optional, Tuple

import cv2
import fitz  # PyMuPDF
import numpy as np

from pdf_utils import deskew_bgr, pixmap_to_bgr, rotate_bgr_clockwise

INK_THRESHOLD = 215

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
    __slots__ = ("x0", "y0", "x1", "y1", "cx", "cy", "text", "source", "confidence")

    def __init__(
        self,
        x0: float,
        y0: float,
        x1: float,
        y1: float,
        text: str,
        source: str,
        confidence: float = 1.0,
    ) -> None:
        self.x0 = x0
        self.y0 = y0
        self.x1 = x1
        self.y1 = y1
        self.cx = (x0 + x1) * 0.5
        self.cy = (y0 + y1) * 0.5
        self.text = text.strip()
        self.source = source
        self.confidence = float(confidence)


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
    cleaned = re.sub(r"^(?:approx\.?|min\.?|max\.?|~|≈)\s*", "", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"^B(?=\d+\s*°)", "8", cleaned)
    cleaned = re.sub(r"(?<=\d)O(?=\s*(?:°|mm|m/min|m/s|m|kg|kW|A|rpm|Hz)\b)", "0", cleaned)
    m = re.match(
        r"^([+-]?\d+(?:\.\d+)?)\s*(°|deg|mm|m/min|m/s2|m/s²|m/s|m2|m²|kg|kW|kA|KA|kN|rpm|Hz|V|A|%|m(?![A-Za-z/]))?",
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
        unit = unit.lower() if unit.lower() in {"mm", "m", "m/min", "kg", "rpm"} else unit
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
        rect_norm = transform_norm_rect(annot.rect * page.rotation_matrix, w, h, rotation_deg)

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


@contextmanager
def ocr_flags(ocr_eng: Any, **overrides: Any) -> Iterator[None]:
    """Temporarily apply OCR engine attribute overrides and restore prior values on exit."""
    prev = {k: getattr(ocr_eng, k) for k in overrides if hasattr(ocr_eng, k)}
    try:
        for k, v in overrides.items():
            if hasattr(ocr_eng, k):
                setattr(ocr_eng, k, v)
        yield
    finally:
        for k, v in prev.items():
            setattr(ocr_eng, k, v)


def strip_table_gridlines(
    bgr: np.ndarray,
    threshold: int = INK_THRESHOLD,
    line_ratio: float = 0.80,
    dilate_px: int = 2,
) -> Tuple[np.ndarray, bool]:
    """
    Remove full-width horizontal and full-height vertical table gridlines from a cell crop,
    dilating each stripped row/column mask by ±dilate_px to suppress anti-aliased edge remnants.
    Returns (cleaned_bgr, stripped_any).
    """
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY) if bgr.ndim == 3 else bgr
    dark_mask = gray < threshold
    row_strip = np.mean(dark_mask, axis=1) > line_ratio
    col_strip = np.mean(dark_mask, axis=0) > line_ratio
    stripped_any = bool(np.any(row_strip) or np.any(col_strip))
    if not stripped_any:
        return bgr.copy(), False

    if dilate_px > 0:
        k = np.ones(2 * dilate_px + 1, dtype=np.int32)
        if np.any(row_strip):
            row_strip = np.convolve(row_strip.astype(np.int32), k, mode="same") > 0
        if np.any(col_strip):
            col_strip = np.convolve(col_strip.astype(np.int32), k, mode="same") > 0

    clean_bgr = bgr.copy()
    clean_bgr[row_strip, :] = 255
    clean_bgr[:, col_strip] = 255
    return clean_bgr, True


def has_cell_ink(
    bgr: np.ndarray,
    threshold: int = INK_THRESHOLD,
    min_ratio: float = 0.001,
) -> bool:
    """Check whether a cell crop has non-trivial dark ink using single-channel grayscale."""
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY) if bgr.ndim == 3 else bgr
    return float(np.mean(gray < threshold)) >= min_ratio


def _bbox_iou(a: SpatialToken, b: SpatialToken) -> float:
    ix0 = max(a.x0, b.x0)
    iy0 = max(a.y0, b.y0)
    ix1 = min(a.x1, b.x1)
    iy1 = min(a.y1, b.y1)
    if ix1 <= ix0 or iy1 <= iy0:
        return 0.0
    inter = (ix1 - ix0) * (iy1 - iy0)
    area_a = max((a.x1 - a.x0) * (a.y1 - a.y0), 1e-9)
    area_b = max((b.x1 - b.x0) * (b.y1 - b.y0), 1e-9)
    return inter / max(area_a + area_b - inter, 1e-9)


def merge_ocr_tokens_without_native_overlap(
    native_tokens: List[SpatialToken],
    ocr_tokens: List[SpatialToken],
    iou_threshold: float = 0.3,
) -> List[SpatialToken]:
    """Return only OCR tokens not duplicating an overlapping native token with same normalized text."""
    native_norm = [(nt, re.sub(r"\s+", " ", nt.text.strip().upper())) for nt in native_tokens]
    extra: List[SpatialToken] = []
    for ot in ocr_tokens:
        ot_norm = re.sub(r"\s+", " ", ot.text.strip().upper())
        if not ot_norm:
            continue
        is_dup = any(
            nt_norm == ot_norm and _bbox_iou(nt, ot) >= iou_threshold
            for nt, nt_norm in native_norm
        )
        if not is_dup:
            extra.append(ot)
    return extra


def ocr_bgr_to_tokens(
    engine: Any,
    bgr: np.ndarray,
    region_box: Tuple[float, float, float, float] = (0.0, 0.0, 1.0, 1.0),
    source_tag: str = "RAPIDOCR_CROP",
) -> List[SpatialToken]:
    out = engine(bgr)
    boxes = getattr(out, "boxes", None)
    txts = getattr(out, "txts", None)
    scores = getattr(out, "scores", None)
    if not txts or boxes is None:
        return []

    h, w = bgr.shape[:2]
    rw = region_box[2] - region_box[0]
    rh = region_box[3] - region_box[1]
    tokens: List[SpatialToken] = []
    for idx, (box, raw_txt) in enumerate(zip(boxes, txts)):
        txt = str(raw_txt).strip()
        if not txt or is_boilerplate_token(txt):
            continue
        xs = [float(pt[0]) / max(w, 1) for pt in box]
        ys = [float(pt[1]) / max(h, 1) for pt in box]
        x0 = region_box[0] + min(xs) * rw
        x1 = region_box[0] + max(xs) * rw
        y0 = region_box[1] + min(ys) * rh
        y1 = region_box[1] + max(ys) * rh
        conf = (
            float(scores[idx])
            if scores is not None and idx < len(scores) and scores[idx] is not None
            else 0.85
        )
        tokens.append(SpatialToken(x0, y0, x1, y1, txt, source_tag, confidence=conf))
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
            confidence=rt.confidence,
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


def ocr_bgr_tiled_dual_orientation(
    engine: Any,
    page: fitz.Page,
    rotation_deg: int,
    skew_deg: float,
    grid: Tuple[int, int] = (2, 2),
    overlap: float = 0.12,
    tile_scale: float = 3.0,
    tile_max_side: int = 2200,
    dual_fn: Optional[Callable[..., List[SpatialToken]]] = None,
) -> List[SpatialToken]:
    """
    Run orientation-aware 0-deg + 90-deg CW RapidOCR over overlapping page tiles
    and deduplicate seam detections by IoU >= 0.45 (or close normalized center).
    """
    cols = max(1, int(grid[0]))
    rows = max(1, int(grid[1]))
    tile_w = 1.0 / cols
    tile_h = 1.0 / rows
    half_ov = max(0.0, float(overlap)) * 0.5
    run_dual = dual_fn if dual_fn is not None else ocr_bgr_dual_orientation

    merged: List[SpatialToken] = []
    for r in range(rows):
        ry0 = max(0.0, r * tile_h - (half_ov if r > 0 else 0.0))
        ry1 = min(1.0, (r + 1) * tile_h + (half_ov if r + 1 < rows else 0.0))
        for c in range(cols):
            tx0 = max(0.0, c * tile_w - (half_ov if c > 0 else 0.0))
            tx1 = min(1.0, (c + 1) * tile_w + (half_ov if c + 1 < cols else 0.0))
            tile_box = (tx0, ry0, tx1, ry1)
            tile_bgr = render_crop_bgr(
                page,
                tile_box,
                rotation_deg,
                skew_deg,
                scale=tile_scale,
                max_side=tile_max_side,
            )
            tile_toks = run_dual(engine, tile_bgr, region_box=tile_box)
            for tok in tile_toks:
                nt = re.sub(r"\s+", "", tok.text.upper())
                if not nt:
                    continue
                replaced = False
                is_dup = False
                for idx, ex in enumerate(merged):
                    iou = _bbox_iou(tok, ex)
                    close_center = (
                        abs(tok.cx - ex.cx) <= 0.015 and abs(tok.cy - ex.cy) <= 0.015
                    )
                    if iou < 0.45 and not close_center:
                        continue
                    ne = re.sub(r"\s+", "", ex.text.upper())
                    same_or_clipped = nt == ne or (
                        len(nt) >= 3 and len(ne) >= 3 and (nt in ne or ne in nt)
                    )
                    if same_or_clipped:
                        is_dup = True
                        if len(nt) > len(ne) or (len(nt) == len(ne) and tok.confidence > ex.confidence):
                            merged[idx] = tok
                            replaced = True
                        break
                if not is_dup and not replaced:
                    merged.append(tok)

    return merged


def is_garbled_text_layer(tokens: List[SpatialToken]) -> bool:
    """
    Detect broken ToUnicode CMap / garbled native text layers on CAD PDFs.
    Returns True when >= 15 tokens exist and printable ASCII density is too low
    or replacement/private-use glyphs dominate.
    """
    if len(tokens) < 15:
        return False
    total_chars = 0
    ascii_ok = 0
    bad_glyphs = 0
    for tok in tokens:
        for ch in tok.text:
            if ch.isspace():
                continue
            code = ord(ch)
            total_chars += 1
            if 0x20 <= code <= 0x7E:
                ascii_ok += 1
            elif ch == "\ufffd" or 0xE000 <= code <= 0xF8FF:
                bad_glyphs += 1
    if total_chars < 20:
        return False
    if (bad_glyphs / float(total_chars)) > 0.25:
        return True
    if (ascii_ok / float(total_chars)) < 0.55:
        return True
    return False
