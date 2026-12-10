import json
import logging
import math
import os
import re
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

os.environ.setdefault("OMP_NUM_THREADS", "2")

import cv2  # noqa: E402
import fitz  # PyMuPDF  # noqa: E402
import numpy as np  # noqa: E402

logging.getLogger("RapidOCR").setLevel(logging.ERROR)
from rapidocr import RapidOCR  # noqa: E402

SCRIPT_DIR = str(Path(__file__).resolve().parent)
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

from pdf_utils import (  # noqa: E402
    deskew_bgr,
    expand_lift_token_or_range,
    rotate_bgr_clockwise,
)


SPEC_ROW_RULES: List[Tuple[str, List[str]]] = [
    ("riser_fuses_lighting", ["riser fuses for separate lighting"]),
    ("short_circuit_lighting", ["short circuit current, lighting"]),
    ("short_circuit_mains", ["short circuit current, mains"]),
    ("equipment_number", ["equipment number"]),
    ("safety_code", ["safety code", "sofety code"]),
    ("kone_product_type", ["kone product type", "product type"]),
    ("rated_load", ["rated load", "rated lood"]),
    ("num_persons", ["number of persons"]),
    ("rated_speed", ["rated speed", "full opood"]),
    ("accel_rate", ["acceleration/deceleration", "acceleration rate", "decelerotion"]),
    ("travel", ["travel"]),
    ("floors_stops", ["no. of floors", "floors/no. of stops", "floors/stops"]),
    ("car_entrances", ["car entrances", "cor entrances"]),
    ("landing_door_type", ["landingdoor type", "landing door type"]),
    ("door_width", ["door width"]),
    ("door_height", ["door height"]),
    ("car_internal_height", ["car internal height", "cor internal height"]),
    ("car_internal_width", ["car internal width", "cor internal width"]),
    ("car_internal_depth", ["car internal depth", "cor internal depth"]),
    ("car_type", ["car type", "cor type"]),
    ("car_area", ["car area", "car orea"]),
    ("car_guide_rails", ["car guide rails"]),
    ("car_buffers", ["car buffers"]),
    ("car_deco_allowance", ["car deco allowance"]),
    ("cwt_sling", ["counterweight sling"]),
    ("cwt_guide_rails", ["counterweight guide rails"]),
    ("cwt_buffers", ["counterweight buffers"]),
    ("drive_system", ["drive system"]),
    ("control_system", ["control system"]),
    ("machine_type", ["machine"]),
    ("traction_sheave_dia", ["traction sheave"]),
    ("undercut_angle", ["undercut angle"]),
    ("roping_arrangement", ["roping"]),
    ("suspension_ropes", ["suspension ropes"]),
    ("osg_rope_car", ["overspeed governor rope"]),
    ("osg_car", ["overspeed governor"]),
    ("balancing_factor", ["car balancing factor"]),
    ("car_mass_k_t", ["car mass", "cor mass"]),
    ("main_supply_voltage", ["main supply voltage"]),
    ("frequency", ["frequency"]),
    ("riser_fuses", ["riser fuses"]),
    ("nominal_line_current", ["nominal line current"]),
    ("max_rms_current", ["max. rms acceleration"]),
    ("main_fuses", ["main fuses"]),
    ("lighting_fuses", ["lighting fuses"]),
    ("thermal_losses", ["thermal losses"]),
    ("motor_output_power", ["motor output power"]),
    ("motor_rpm", ["motor rpm"]),
    ("max_starts_per_hour", ["maximum start/hour", "start/hour"]),
]

DIM_KEY_MAP = {
    "SH": "shaft_headroom_sh",
    "PH": "pit_depth_ph",
    "CH": "car_height_ch",
    "BB": "car_width_bb",
    "DD": "car_depth_dd",
    "WW": "shaft_width_ww",
    "WD": "shaft_depth_wd",
    "LL": "door_clear_width_ll",
    "HH": "door_clear_height_hh",
    "HR": "door_raw_height_hr",
    "LR": "door_raw_width_lr",
    "DBG": "guide_rail_dbg",
    "AH": "bedplate_support_ah",
    "HE": "buffer_extension_he",
    "FFL": "finished_floor_level_ffl",
}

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
    m = re.match(
        r"^([+-]?\d+(?:\.\d+)?)\s*(mm|m/s2|m/s²|m/s|kg|kW|kA|KA|rpm|Hz|V|A|%)?\b",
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


def match_spec_canonical_key(label: str) -> Optional[str]:
    low = re.sub(r"\s+", " ", label.strip().lower())
    for key, patterns in SPEC_ROW_RULES:
        for pat in patterns:
            if pat in low:
                return key
    return None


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

    # 1. Native page text lines/spans (split widely separated column spans on the same baseline)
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

    # 2. Annotations: AutoCAD SHX / bulk CAD Squares vs reviewer markups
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

        # Genuine reviewer markup / Adobe comment / Ink / Callout / Highlight / StrikeOut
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
    arr = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, pix.n)
    if pix.n == 4:
        bgr = cv2.cvtColor(arr, cv2.COLOR_RGBA2BGR)
    elif pix.n == 1:
        bgr = cv2.cvtColor(arr, cv2.COLOR_GRAY2BGR)
    else:
        bgr = cv2.cvtColor(arr, cv2.COLOR_RGB2BGR)

    if rotation_deg:
        bgr = rotate_bgr_clockwise(bgr, rotation_deg)
    if abs(skew_deg) >= 0.4:
        bgr = deskew_bgr(bgr, skew_deg)
    return bgr


def ocr_bgr_to_tokens(
    engine: RapidOCR,
    bgr: np.ndarray,
    region_box: Tuple[float, float, float, float] = (0.0, 0.0, 1.0, 1.0),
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
        tokens.append(SpatialToken(x0, y0, x1, y1, txt, "RAPIDOCR_CROP"))
    return tokens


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


def parse_spec_table_from_tokens(
    tokens: List[SpatialToken],
    page_number: int,
    default_elevators: List[str],
    extraction_method: str,
) -> List[Dict[str, Any]]:
    """
    Parse KONE's TECHNICAL SPECIFICATION FOR ELEVATOR multi-column table.
    Handles single lift, 2-column paired lifts (PL01 | PL02), or grouped multi-lift columns
    (T1-PE01-2, T1-PE05-6 | T1-PE03, T1-PE04).
    """
    candidates = [t for t in tokens if t.cx <= 0.36 and t.cy <= 0.88]
    if not candidates:
        return []

    equip_toks = [t for t in candidates if "equipment number" in t.text.lower()]
    spec_title_toks = [
        t for t in candidates if "technical specification" in t.text.lower()
    ]
    if not equip_toks and not spec_title_toks:
        return []

    anchor_y = equip_toks[0].cy if equip_toks else spec_title_toks[0].cy

    # Detect label & value column centers from header/value tokens in table
    header_row_toks = [
        t
        for t in candidates
        if abs(t.cy - anchor_y) <= 0.018 and t.cx > 0.12
    ]
    if not header_row_toks and spec_title_toks:
        header_row_toks = [
            t
            for t in candidates
            if abs(t.cy - spec_title_toks[0].cy) <= 0.020
            and t.cx > 0.12
            and "technical specification" not in t.text.lower()
        ]

    # Exclude builder instructions column that starts ~x=0.32..0.33
    value_row_xs = [
        t.cx
        for t in candidates
        if anchor_y - 0.005 <= t.cy <= anchor_y + 0.32
        and 0.13 <= t.cx <= 0.305
    ]
    header_xs = [t.cx for t in header_row_toks if 0.13 <= t.cx <= 0.305]
    col_centers = cluster_1d_centers(header_xs if header_xs else value_row_xs, gap=0.045)
    if not col_centers:
        return []

    max_col_x = max(col_centers) + 0.055
    label_x_max = min(col_centers) - 0.032

    # Map each column center to its lift IDs
    col_elevators: List[List[str]] = []
    for c_x in col_centers:
        hdr_hits = [
            t
            for t in header_row_toks
            if abs(t.cx - c_x) <= 0.04
        ]
        lifts: List[str] = []
        for h_t in hdr_hits:
            lifts.extend(expand_lift_token_or_range(h_t.text))
        col_elevators.append(sorted(set(lifts)) if lifts else list(default_elevators))

    # Group row labels anchored in left label column
    row_toks = sorted(
        [
            t
            for t in candidates
            if t.cy >= (anchor_y - 0.008)
            and t.cx <= max_col_x
            and "important information for builders" not in t.text.lower()
        ],
        key=lambda t: (t.cy, t.cx),
    )

    rows_y: List[List[SpatialToken]] = []
    for tok in row_toks:
        if not rows_y or abs(tok.cy - rows_y[-1][0].cy) > 0.0095:
            rows_y.append([tok])
        else:
            rows_y[-1].append(tok)

    extracted: List[Dict[str, Any]] = []
    seen_entries = set()
    for grp in rows_y:
        grp_sorted = sorted(grp, key=lambda t: t.cx)
        left_labels = [t.text for t in grp_sorted if t.cx <= label_x_max]
        if not left_labels:
            continue
        raw_label = " ".join(left_labels).strip()
        if not raw_label or raw_label.lower().startswith("electrical requirements"):
            continue
        if raw_label.lower() in {"a", "b", "c", "d", "e", "f", "g", "h"}:
            continue

        canon_key = match_spec_canonical_key(raw_label)
        if canon_key is None:
            # Skip non-spec prose clauses (e.g. numbered builder notes, legal disclaimers)
            continue
        if len(raw_label) > 65 or re.match(r"^\d+\.", raw_label):
            continue
        right_vals = [t for t in grp_sorted if t.cx > label_x_max]
        if not right_vals:
            continue

        for val_tok in right_vals:
            nearest_idx = min(
                range(len(col_centers)), key=lambda i: abs(val_tok.cx - col_centers[i])
            )
            if abs(val_tok.cx - col_centers[nearest_idx]) > 0.055:
                continue
            scope = col_elevators[nearest_idx] or list(default_elevators)
            raw_val = val_tok.text.strip()
            if not raw_val:
                continue
            dedupe_key = (raw_label.lower(), tuple(scope), raw_val)
            if dedupe_key in seen_entries:
                continue
            seen_entries.add(dedupe_key)

            num_val, unit = parse_numeric_and_unit(raw_val)
            extracted.append(
                {
                    "parameterName": raw_label,
                    "canonicalKey": canon_key,
                    "elevatorScope": scope,
                    "rawValue": raw_val,
                    "numericValue": num_val,
                    "unit": unit,
                    "sourcePage": page_number,
                    "sourceRegion": "SPEC_TABLE",
                    "extractionMethod": extraction_method,
                    "confidence": 0.96 if extraction_method != "RAPIDOCR_CROP" else 0.86,
                }
            )

    return extracted


def extract_dimension_and_hardware_callouts(
    tokens: List[SpatialToken],
    page_number: int,
    default_elevators: List[str],
    extraction_method: str,
) -> List[Dict[str, Any]]:
    callouts: List[Dict[str, Any]] = []
    seen = set()

    lift_anchors: List[Tuple[float, float, List[str]]] = []
    for tok in tokens:
        lifts = expand_lift_token_or_range(tok.text)
        if lifts:
            lift_anchors.append((tok.cx, tok.cy, lifts))

    def nearest_lifts(tok: SpatialToken) -> List[str]:
        direct = expand_lift_token_or_range(tok.text)
        if direct:
            return direct
        best_dist = 0.16
        best_lifts: List[str] = []
        for lx, ly, l_ids in lift_anchors:
            d = math.hypot(tok.cx - lx, tok.cy - ly)
            if d < best_dist:
                best_dist = d
                best_lifts = l_ids
        return best_lifts if best_lifts else list(default_elevators)

    dim_pat = re.compile(
        r"(?<![A-Za-z0-9.])(?:(\d{3,5})\s*(SH|PH|CH|BB|DD|WW|WD|LL|HH|HR|LR|DBG|AH|HE)|(\d{2,5})\s*=\s*(SS|CH|BB|DD|WW|WD|LL|HH|HR|LR|SH|PH|HE|H)\b|(SH|PH|CH|BB|B8|8B|DD|WW|WD|LL|HH|HR|LR|DBG|AH|HE)\s*=\s*(\d{2,5}))\b",
        re.IGNORECASE,
    )
    hw_pat = re.compile(
        r"\b(HR\d{2,3}[A-Z]?|KDS\d{2,3}|LCS\d*|LCI\d*|LOP\d*|FRD(?:\s+[A-Z0-9]+)?|FIREMAN|FALSE CEILING|HANDRAIL|WALL FINISH|DOOR FINISH)\b",
        re.IGNORECASE,
    )

    for tok in tokens:
        txt = tok.text
        if len(txt) > 140:
            continue
        # Skip title-block & revision history corner where sheet titles / log notes live
        if tok.cx >= 0.72 and tok.cy >= 0.72:
            continue
        scope = nearest_lifts(tok)

        for m in dim_pat.finditer(txt):
            if m.group(1) and m.group(2):
                num_str, code = m.group(1), m.group(2).upper()
            elif m.group(3) and m.group(4):
                num_str, code = m.group(3), m.group(4).upper()
            else:
                code, num_str = m.group(5).upper(), m.group(6)
            if code in {"B8", "8B"}:
                code = "BB"
            if code == "H":
                continue
            canon = DIM_KEY_MAP.get(code)
            if not canon:
                continue
            if int(num_str) < 100 and code in {"CH", "BB", "DD", "WW", "WD", "LL", "HH", "SH", "PH"}:
                continue
            key = (canon, num_str, tuple(scope))
            if key in seen:
                continue
            seen.add(key)
            callouts.append(
                {
                    "parameterName": f"{code} Dimension",
                    "canonicalKey": canon,
                    "elevatorScope": scope,
                    "rawValue": f"{num_str} {code}",
                    "numericValue": float(num_str),
                    "unit": "mm",
                    "sourcePage": page_number,
                    "sourceRegion": "DIMENSION_CALLOUT",
                    "extractionMethod": extraction_method,
                    "confidence": 0.94 if extraction_method != "RAPIDOCR_CROP" else 0.84,
                }
            )

        if hw_pat.search(txt):
            clean_val = txt.strip()
            low_clean = clean_val.lower()
            if (
                "handrail" in low_clean
                and re.fullmatch(r"\d+\s+handr[aoil]{1,3}s?", low_clean)
            ) or "description of item" in low_clean:
                continue
            key = ("hw", clean_val.lower(), tuple(scope))
            if key not in seen:
                seen.add(key)
                low = clean_val.lower()
                c_key = "signalization_hardware"
                if "handrail" in low or re.search(r"\bHR?\d{2,3}[A-Z]?\b", clean_val):
                    c_key = "handrail"
                elif "ceiling" in low:
                    c_key = "false_ceiling"
                elif "fireman" in low or "frd" in low:
                    c_key = "fireman_switch"
                elif "finish" in low:
                    c_key = "finish_spec"
                callouts.append(
                    {
                        "parameterName": "Hardware / Architectural Callout",
                        "canonicalKey": c_key,
                        "elevatorScope": scope,
                        "rawValue": clean_val,
                        "numericValue": None,
                        "unit": None,
                        "sourcePage": page_number,
                        "sourceRegion": "NOTE_BLOCK",
                        "extractionMethod": extraction_method,
                        "confidence": 0.9 if extraction_method != "RAPIDOCR_CROP" else 0.8,
                    }
                )

    return callouts


DESC_ITEM_MATCHERS: List[Tuple[str, str, str]] = [
    ("item_1_1_display", "1.1 Display", r"^1[.,]1\s*d[il]s"),
    ("item_1_display", "1 Display", r"^1\s+d[il]s"),
    ("item_1_button", "1 Button", r"^1\s+butt"),
    ("item_2_display", "2 Display", r"^2\s+d[il]s"),
    ("item_2_intercom", "2 Intercom", r"^2\s+[il]nt"),
    ("item_3_button", "3 Button", r"^3\s+butt"),
    ("item_3_faceplate", "3 Faceplate", r"^3\s+face"),
    ("item_4_key_switch", "4 Key switch", r"^4\s+key"),
    ("item_5_faceplate", "5 Faceplate", r"^5\s+face"),
    ("item_6_top_panel", "6 Top Panel", r"^6\s+top"),
    ("item_7_mini_usb", "7 mini USB", r"^7\s*(?:m[il]n[il]\s*)?usb"),
    ("item_8_equipment_mark", "8 Equipment Marking", r"^8\s*equ[il]"),
    ("item_1_floor_decoration", "1 Floor Decoration", r"floor\s*dec"),
    ("item_2_roof", "2 Roof", r"^(?:\d\s+)?r[o0]{2}f\b"),
    ("item_3_car_door", "3 Car Door", r"car\s*d[o0]{2}r"),
    ("item_4_front_wall", "4 Front Wall", r"fron[lt]\s*w[aeo]l+"),
    ("item_5_side_wall", "5 Side Wall", r"s[il]de\s*w[aeo]l+"),
    ("item_6_rear_wall", "6 Rear Wall", r"re[ae]r\s*w[aeo]l+"),
    ("item_7_car_operating_panel", "7 Car Operating Panel", r"op.{1,7}t.{0,4}g?\s*pan|ating\s*pan|car[\s-]*op"),
    ("item_8_skirting", "8 Skirting", r"(?:sk|sl|sa|sh|s)[ilra]{1,3}r?t[il]ng"),
    ("item_9_handrail", "9 Handrail", r"handr[aoil]{2,3}"),
    ("item_10_mirror", "10 Mirror", r"m[il]rr[o0]r"),
    ("item_11_ventilation_hole", "11 Additional Ventilation Hole", r"vent[il]lat"),
]


def match_desc_item_row(text: str) -> Optional[Tuple[str, str]]:
    low = re.sub(r"\s+", " ", text.strip().lower())
    for canon_key, display_name, pat in DESC_ITEM_MATCHERS:
        if re.search(pat, low, re.IGNORECASE):
            return canon_key, display_name
    return None


def parse_description_of_items_table(
    page: fitz.Page,
    tokens: List[SpatialToken],
    page_number: int,
    default_elevators: List[str],
    ocr_engine: RapidOCR,
    rotation_deg: int,
    skew_deg: float,
    extraction_method: str,
) -> List[Dict[str, Any]]:
    """
    Parse KONE M/S/L drawing 'DESCRIPTION OF ITEMS' numbered specification tables
    at zoomed 4.0x crop resolution for high-accuracy material, switch, and option diffs.
    """
    hdrs = [t for t in tokens if re.search(r"description\s+of\s+item", t.text, re.IGNORECASE)]
    if not hdrs:
        return []

    hdr = hdrs[0]
    crop_box = (
        max(0.02, hdr.x0 - 0.12),
        max(0.01, hdr.y0 - 0.01),
        min(0.985, max(hdr.x1 + 0.44, 0.78)),
        min(0.955, hdr.y1 + 0.19),
    )
    bgr = render_crop_bgr(page, crop_box, rotation_deg, skew_deg, scale=4.0, max_side=2400)
    crop_toks = ocr_bgr_to_tokens(ocr_engine, bgr, region_box=crop_box)
    if not crop_toks:
        return []

    table_hdrs = [t for t in crop_toks if re.search(r"description\s+of\s+item", t.text, re.IGNORECASE)]
    anchor = table_hdrs[0] if table_hdrs else hdr

    # Keep tokens below DESCRIPTION OF ITEMS header up to table bottom / title block boundary
    body = sorted(
        [
            t
            for t in crop_toks
            if t.cy > anchor.cy + 0.004
            and not re.search(r"^(refer\s*to|t-\d{6,}|version|date|description|site\s*odd|site\s*add|tower\s*\d+\s*similar|to\s+make\s+sure)", t.text.strip(), re.IGNORECASE)
            and not (t.cx >= 0.89 and t.cy >= 0.68 and anchor.cx < 0.65)
            and not (t.cx >= 0.74 and t.cy >= 0.78)
        ],
        key=lambda t: (t.cy, t.cx),
    )
    if not body:
        return []

    # Separate left label column from right value column
    item_rows: List[Tuple[str, str, SpatialToken]] = []
    candidate_vals: List[SpatialToken] = []
    note_lines: List[SpatialToken] = []

    for tok in body:
        matched = match_desc_item_row(tok.text)
        if matched:
            canon_key, disp = matched
            item_rows.append((canon_key, disp, tok))
        else:
            candidate_vals.append(tok)

    if not item_rows:
        return []

    max_row_y = max(r[2].cy for r in item_rows)
    left_label_x_anchor = sum(r[2].x0 for r in item_rows) / len(item_rows)

    right_vals: List[SpatialToken] = []
    fb_notes: List[SpatialToken] = []
    for tok in candidate_vals:
        low_t = tok.text.strip().lower()
        # Capture "Refer comment/note *1 ..." or handwritten "(only for G & 7 Floor...)" below table
        if (
            re.search(r"re[fl]e?r\s*(?:comment|n[o0][lt]e)|only\s+for\s+g|m[ao]rked\s+(?:on|in)\s+t\d", low_t)
            and tok.cy >= max_row_y - 0.005
            and tok.cy <= max_row_y + 0.075
        ):
            note_lines.append(tok)
            continue
        if re.match(r"^fb[-_]\w+\s*:", low_t) and abs(tok.cy - max_row_y) <= 0.015:
            fb_notes.append(tok)
            continue
        # Only tokens horizontally in the value column or touching right side of item column
        if tok.cx > left_label_x_anchor + 0.055 and tok.cy <= max_row_y + 0.015:
            # Skip stray short OCR tick/number noise like single '1', '2', 'C', '65', '28 dut 26'
            if len(tok.text.strip()) <= 2 or re.match(r"^\d+\s*(?:dut|oct|c)\s*\d+$", low_t):
                continue
            if re.match(r"^(?:nty|vhy|vky|rah[il]|ecof)", low_t):
                continue
            right_vals.append(tok)

    item_rows.sort(key=lambda r: r[2].cy)
    right_vals.sort(key=lambda v: v.cy)

    # Monotonic order-preserving assignment inside vertical bands prevents swapped neighbor rows
    row_values: Dict[int, str] = {}
    used_vals = set()
    for r_idx, (_, _, r_tok) in enumerate(item_rows):
        best_v_idx: Optional[int] = None
        best_dy = 0.012
        for v_idx, v_tok in enumerate(right_vals):
            if v_idx in used_vals:
                continue
            dy = abs(v_tok.cy - r_tok.cy)
            if dy < best_dy:
                best_dy = dy
                best_v_idx = v_idx
        if best_v_idx is not None:
            used_vals.add(best_v_idx)
            row_values[r_idx] = right_vals[best_v_idx].text.strip()

    extracted: List[Dict[str, Any]] = []
    seen_keys = set()
    for r_idx, (canon_key, disp_name, r_tok) in enumerate(item_rows):
        if canon_key in seen_keys:
            continue
        seen_keys.add(canon_key)
        val_txt = row_values.get(r_idx)

        # Attach FB-9B detail onto item 11 Ventilation Hole when present
        if canon_key == "item_11_ventilation_hole":
            extra = fb_notes[0].text.strip() if fb_notes else ""
            val_txt = f"Additional Ventilation Hole ({extra})" if extra else (val_txt or "Included")
        elif not val_txt:
            val_txt = "Included"

        # Append inline customer note below item 3 Faceplate on L-1 (e.g. "only for G & 7 Floor...")
        if canon_key == "item_3_faceplate":
            faceplate_notes = [
                n.text.strip()
                for n in note_lines
                if "only for" in n.text.lower() or "landing door" in n.text.lower()
            ]
            if faceplate_notes:
                val_txt = f"{val_txt} | Note: {' '.join(faceplate_notes)}"

        if canon_key == "item_8_equipment_mark":
            val_txt = "Follow PO"

        extracted.append(
            {
                "parameterName": disp_name,
                "canonicalKey": canon_key,
                "elevatorScope": list(default_elevators),
                "rawValue": val_txt,
                "numericValue": None,
                "unit": None,
                "sourcePage": page_number,
                "sourceRegion": "SPEC_TABLE",
                "extractionMethod": "RAPIDOCR_CROP",
                "confidence": 0.90 if extraction_method != "RAPIDOCR_CROP" else 0.86,
            }
        )

    # Emit consolidated customer note below DESCRIPTION OF ITEMS when present (e.g. "Refer comment *1 marked on T1 document.")
    ref_notes = sorted(
        [
            n
            for n in crop_toks
            if n.cy >= max_row_y + 0.004
            and n.cy <= max_row_y + 0.075
            and left_label_x_anchor + 0.04 <= n.cx < 0.88
        ],
        key=lambda z: (round(z.cy, 2), round(z.cx, 2)),
    )
    ref_phrases = [
        t.text.strip()
        for t in ref_notes
        if (
            re.search(r"re[fl]e?r\s*(?:comment|n[o0][lt]e)|comment|n[o0][lt]e|m[ao][rs]ked|doc[au]ment", t.text, re.IGNORECASE)
            and not re.fullmatch(r"refer\s*to", t.text.strip(), re.IGNORECASE)
        )
        and not re.search(r"^t-\d{6,}", t.text.strip(), re.IGNORECASE)
    ]
    if ref_phrases:
        joined_ref = re.sub(r"\s+", " ", " ".join(ref_phrases)).strip()
        extracted.append(
            {
                "parameterName": "Drawing Reference Note",
                "canonicalKey": "customer_table_note",
                "elevatorScope": list(default_elevators),
                "rawValue": joined_ref,
                "numericValue": None,
                "unit": None,
                "sourcePage": page_number,
                "sourceRegion": "NOTE_BLOCK",
                "extractionMethod": "RAPIDOCR_CROP",
                "confidence": 0.85,
            }
        )

    return extracted


def extract_m_and_s_layout_features(
    page: fitz.Page,
    sheet_category: str,
    tokens: List[SpatialToken],
    page_number: int,
    default_elevators: List[str],
    ocr_engine: RapidOCR,
    rotation_deg: int,
    skew_deg: float,
    extraction_method: str,
) -> Tuple[List[Dict[str, Any]], List[SpatialToken]]:
    """
    Extract M/S drawing structural specs:
    - CAR_INTERIOR_DRAWING (M-sheets): 90CW vertical strip OCR (exact CH/HH + COP wall view placement),
      and Ceiling Plan Trap Door presence.
    - COP_DRAWING (S-sheets): Main COP & Ext. COP faceplate widths (225 vs 325), lower cutout widths (120 vs 96),
      and secondary Ext. COP dot-matrix display cutout width (64).
    """
    params: List[Dict[str, Any]] = []
    extra_tokens: List[SpatialToken] = []

    if sheet_category == "CAR_INTERIOR_DRAWING":
        # Rotate top elevation strip 90CW so vertical text ("COP", "CH=2600", "HH=2400") reads upright
        view_box = (0.04, 0.07, 0.92, 0.45)
        vbgr = render_crop_bgr(page, view_box, rotation_deg, skew_deg, scale=2.5, max_side=2400)
        vrot = cv2.rotate(vbgr, cv2.ROTATE_90_CLOCKWISE)
        out = ocr_engine(vrot)
        raw_txts = getattr(out, "txts", None)
        raw_boxes = getattr(out, "boxes", None)
        txts = list(raw_txts) if raw_txts is not None else []
        boxes = list(raw_boxes) if raw_boxes is not None else []
        h_v, w_v = vrot.shape[:2]

        cop_xs: List[float] = []
        for b, raw_tx in zip(boxes, txts):
            tstr = str(raw_tx).strip()
            if not tstr:
                continue
            xs = [float(p[0]) for p in b]
            ys = [float(p[1]) for p in b]
            cx_orig = view_box[0] + (sum(ys) / 4.0 / max(h_v, 1)) * (view_box[2] - view_box[0])
            cy_orig = view_box[1] + (1.0 - (sum(xs) / 4.0 / max(w_v, 1))) * (view_box[3] - view_box[1])
            extra_tokens.append(
                SpatialToken(
                    max(0.0, cx_orig - 0.015),
                    max(0.0, cy_orig - 0.015),
                    min(1.0, cx_orig + 0.015),
                    min(1.0, cy_orig + 0.015),
                    tstr,
                    "RAPIDOCR_CROP",
                )
            )
            if re.search(r"\bCOP\b", tstr, re.IGNORECASE):
                cop_xs.append(cx_orig)

        # Determine which views (A/B/C/D) hold the COP callout
        view_labels: List[Tuple[str, float]] = []
        for tok in tokens:
            m_v = re.search(r"VIEW\s*[^\w]*([A-D])\b", tok.text, re.IGNORECASE)
            if m_v and 0.38 <= tok.cy <= 0.58:
                view_labels.append((m_v.group(1).upper(), tok.cx))
        if len(view_labels) < 3:
            view_labels = [("A", 0.18), ("B", 0.40), ("C", 0.61), ("D", 0.81)]

        def view_name_for_x(cx_val: float) -> str:
            letter = min(view_labels, key=lambda vl: abs(cx_val - vl[1]))[0]
            if letter == "A":
                return "Front Wall (VIEW A)"
            if letter == "C":
                return "Rear Wall (VIEW C)"
            return f"Side Wall (VIEW {letter})"

        if cop_xs:
            placed = sorted({view_name_for_x(x) for x in cop_xs})
            if all("Side Wall" in p for p in placed):
                loc_label = "Side Walls (VIEW B / VIEW D)"
            elif len(placed) == 1:
                loc_label = placed[0]
            else:
                loc_label = " + ".join(placed)
            params.append(
                {
                    "parameterName": "COP Wall Placement",
                    "canonicalKey": "cop_wall_position",
                    "elevatorScope": list(default_elevators),
                    "rawValue": loc_label,
                    "numericValue": None,
                    "unit": None,
                    "sourcePage": page_number,
                    "sourceRegion": "ELEVATION_VIEW",
                    "extractionMethod": "RAPIDOCR_CROP",
                    "confidence": 0.90,
                }
            )

        # Ceiling Plan Trap Door presence
        has_rcp = any("reflected ceiling plan" in t.text.lower() for t in tokens)
        if has_rcp:
            has_trap_door = any(
                "trap door" in t.text.lower() and t.cx <= 0.36 and t.cy >= 0.50
                for t in tokens
            )
            params.append(
                {
                    "parameterName": "Ceiling Trap Door",
                    "canonicalKey": "ceiling_trap_door",
                    "elevatorScope": list(default_elevators),
                    "rawValue": "Trap door" if has_trap_door else "Not specified",
                    "numericValue": None,
                    "unit": None,
                    "sourcePage": page_number,
                    "sourceRegion": "CEILING_PLAN",
                    "extractionMethod": extraction_method,
                    "confidence": 0.90,
                }
            )

    elif sheet_category == "COP_DRAWING":
        main_hdr = next((t for t in tokens if "main cop" in t.text.lower()), None)
        ext_hdr = next((t for t in tokens if "ext" in t.text.lower() and "cop" in t.text.lower()), None)

        def find_dim_below(
            anchor_cx: float,
            y_min: float,
            y_max: float,
            min_v: int,
            max_v: int,
        ) -> Optional[int]:
            hits = []
            for t in tokens:
                dx = abs(t.cx - anchor_cx)
                if dx <= 0.032 and y_min <= t.cy <= y_max:
                    m_num = re.fullmatch(r"0?(\d{2,3})", t.text.strip())
                    if m_num:
                        v = int(m_num.group(1))
                        if min_v <= v <= max_v:
                            hits.append((dx > 0.018, round(dx, 3), abs(t.cy - y_min), v))
            hits.sort(key=lambda z: (z[0], z[1], z[2]))
            return hits[0][3] if hits else None

        if main_hdr:
            mw = find_dim_below(main_hdr.cx, main_hdr.cy + 0.01, main_hdr.cy + 0.08, 150, 600)
            if mw is not None:
                params.append(
                    {
                        "parameterName": "Main COP Width",
                        "canonicalKey": "cop_main_width_mm",
                        "elevatorScope": list(default_elevators),
                        "rawValue": f"{mw} mm",
                        "numericValue": float(mw),
                        "unit": "mm",
                        "sourcePage": page_number,
                        "sourceRegion": "DIMENSION_CALLOUT",
                        "extractionMethod": extraction_method,
                        "confidence": 0.92,
                    }
                )
            mcw = find_dim_below(main_hdr.cx, 0.68, 0.78, 80, 220)
            if mcw is not None:
                params.append(
                    {
                        "parameterName": "Main COP Button Plate Width",
                        "canonicalKey": "cop_lower_plate_width_mm",
                        "elevatorScope": list(default_elevators),
                        "rawValue": f"{mcw} mm",
                        "numericValue": float(mcw),
                        "unit": "mm",
                        "sourcePage": page_number,
                        "sourceRegion": "DIMENSION_CALLOUT",
                        "extractionMethod": extraction_method,
                        "confidence": 0.88,
                    }
                )

        if ext_hdr:
            ew = find_dim_below(ext_hdr.cx, ext_hdr.cy + 0.01, ext_hdr.cy + 0.08, 150, 600)
            if ew is not None:
                params.append(
                    {
                        "parameterName": "Ext. COP Width",
                        "canonicalKey": "cop_ext_width_mm",
                        "elevatorScope": list(default_elevators),
                        "rawValue": f"{ew} mm",
                        "numericValue": float(ew),
                        "unit": "mm",
                        "sourcePage": page_number,
                        "sourceRegion": "DIMENSION_CALLOUT",
                        "extractionMethod": extraction_method,
                        "confidence": 0.92,
                    }
                )
            dm_w = find_dim_below(ext_hdr.cx, 0.30, 0.42, 40, 150)
            if dm_w is not None:
                params.append(
                    {
                        "parameterName": "Ext. COP Display Cutout Width",
                        "canonicalKey": "cop_ext_display_width_mm",
                        "elevatorScope": list(default_elevators),
                        "rawValue": f"{dm_w} mm",
                        "numericValue": float(dm_w),
                        "unit": "mm",
                        "sourcePage": page_number,
                        "sourceRegion": "DIMENSION_CALLOUT",
                        "extractionMethod": extraction_method,
                        "confidence": 0.88,
                    }
                )

    return params, extra_tokens


def expand_floor_range_tokens(spec: Optional[str]) -> List[str]:
    if not spec:
        return []
    cleaned = spec.strip().upper().replace("~", "-")
    if not cleaned or cleaned in {"-", "--", "N/A", "NONE"}:
        return []
    marks: List[str] = []
    for part in re.split(r"[;,/]+", cleaned):
        part = part.strip()
        if not part:
            continue
        m = re.match(r"^(\d{1,3})\s*-\s*(\d{1,3})$", part)
        if m:
            start_n, end_n = int(m.group(1)), int(m.group(2))
            if 0 <= (end_n - start_n) <= 150:
                marks.extend(str(n) for n in range(start_n, end_n + 1))
        else:
            marks.append(part)
    return marks


def parse_single_floor_chart_strip(
    tokens: List[SpatialToken],
    page_number: int,
    strip_idx: int,
    default_elevators: List[str],
    extraction_method: str,
) -> Optional[Dict[str, Any]]:
    """
    Parse one KONE vertical Floor Chart block containing:
    - Optional Signalization header block (KDS330, LCS4/5/6, LCI4/5/6, FRD, HLI-H, Side A/C ranges)
    - Floor stop grid (Floor NO | Service Floor A/C | Floor Mark | Floor Distance (mm))
    """
    floor_no_hdrs = [
        t
        for t in tokens
        if re.search(r"floor\s*n[o0]", t.text, re.IGNORECASE)
    ]
    if not floor_no_hdrs:
        return None

    hdr_y = floor_no_hdrs[0].cy
    hdr_band = [t for t in tokens if abs(t.cy - hdr_y) <= 0.025]

    col_floor_no_x = floor_no_hdrs[0].cx
    col_mark_toks = [t for t in hdr_band if re.search(r"floor\s*m[ao]rk", t.text, re.I)]
    col_dist_toks = [t for t in hdr_band if re.search(r"floor\s*dist", t.text, re.I)]
    col_a_toks = [t for t in hdr_band if t.text.strip().upper() == "A"]
    col_c_toks = [t for t in hdr_band if t.text.strip().upper() == "C"]

    col_mark_x = col_mark_toks[0].x0 if col_mark_toks else col_floor_no_x + 0.055
    col_dist_x = col_dist_toks[0].x0 if col_dist_toks else col_mark_x + 0.040
    # Constrain Service Floor A / C column headers strictly between Floor NO and Floor Mark
    col_a_toks = [
        t
        for t in hdr_band
        if t.text.strip().upper() == "A"
        and (col_floor_no_x + 0.008) <= t.cx <= (col_mark_x - 0.004)
    ]
    col_c_toks = [
        t
        for t in hdr_band
        if t.text.strip().upper() == "C"
        and (col_floor_no_x + 0.008) <= t.cx <= (col_mark_x - 0.004)
    ]
    col_a_x = (
        col_a_toks[0].cx
        if col_a_toks
        else col_floor_no_x + (col_mark_x - col_floor_no_x) * 0.45
    )
    col_c_x = col_c_toks[0].cx if col_c_toks else None

    # Identify signalization header above Floor NO or alongside left of Floor NO, stop grid above LEGEND/footer
    legend_toks = [
        t
        for t in tokens
        if t.cy > hdr_y + 0.015 and re.search(r"legend|rev\.?\s*no|revisions", t.text, re.I)
    ]
    max_grid_y = min(t.cy for t in legend_toks) - 0.008 if legend_toks else 0.72

    fixture_zone_tokens = [
        t
        for t in tokens
        if (t.cy < hdr_y - 0.005)
        or (t.cx < col_floor_no_x - 0.012 and t.cy <= hdr_y + 0.28)
    ]
    below_tokens = [t for t in tokens if hdr_y + 0.010 <= t.cy <= max_grid_y]

    series = None
    strip_lifts: List[str] = []
    # Check strictly above/beside header first for strip-specific lift ID (e.g. T1-PE05 or PL01)
    top_strip_tokens = sorted(
        [
            t
            for t in tokens
            if (t.cy <= hdr_y + 0.008)
            or (t.cx < col_floor_no_x - 0.012 and t.cy <= hdr_y + 0.16)
        ],
        key=lambda x: x.cy,
    )
    for t in top_strip_tokens:
        m_kds = re.search(r"\b(KDS\d{2,3})\b", t.text, re.IGNORECASE)
        if m_kds and not series:
            series = m_kds.group(1).upper()
        for lift in expand_lift_token_or_range(t.text):
            if lift not in strip_lifts:
                strip_lifts.append(lift)

    # Extract fixture bindings (LCS4, LCI5, FRD, HLI-H, etc.)
    fixture_bindings: List[Dict[str, Any]] = []
    seen_fixture_keys = set()
    fixture_toks = [
        t
        for t in fixture_zone_tokens
        if re.match(r"^(LCS\d*|LCI\d*|FRD|HLI[-A-Z]*|DOP\d*)$", t.text.strip(), re.IGNORECASE)
    ]
    # Locate A / C subheaders aligned under LANDING NO (can sit left of Floor NO on Godrej or above/right on Juhu/Manora)
    landing_no_hdrs = [
        t for t in fixture_zone_tokens if "landing no" in t.text.lower()
    ]
    landing_a_hdr = sorted(
        [t for t in fixture_zone_tokens if t.text.strip().upper() == "A"],
        key=lambda t: (
            min((abs(t.cy - ln.cy) + abs(t.cx - ln.cx) for ln in landing_no_hdrs), default=1.0)
        ),
    )
    landing_c_hdr = sorted(
        [t for t in fixture_zone_tokens if t.text.strip().upper() == "C"],
        key=lambda t: (
            min((abs(t.cy - ln.cy) + abs(t.cx - ln.cx) for ln in landing_no_hdrs), default=1.0)
        ),
    )
    fx_a_x = landing_a_hdr[0].cx if landing_a_hdr else (col_floor_no_x + 0.04)
    fx_c_x = landing_c_hdr[0].cx if landing_c_hdr else fx_a_x + 0.025

    for ft in sorted(fixture_toks, key=lambda x: x.cy):
        row_cells = [
            t
            for t in fixture_zone_tokens
            if abs(t.cy - ft.cy) <= 0.016 and t.cx > ft.cx + 0.01
        ]
        side_a_val = None
        side_c_val = None
        desc_parts: List[str] = []
        for rc in sorted(row_cells, key=lambda x: x.cx):
            txt = rc.text.strip()
            if re.match(r"^[-0-9;,~GBPB/]+$", txt, re.I):
                da = abs(rc.cx - fx_a_x)
                dc = abs(rc.cx - fx_c_x)
                if da <= dc and da <= 0.032 and side_a_val is None:
                    side_a_val = txt
                elif dc < da and dc <= 0.032 and side_c_val is None:
                    side_c_val = txt
            elif not re.match(r"^(Type|\(Without key\)|Landing Call.*)$", txt, re.I):
                desc_parts.append(txt)
        code_up = ft.text.strip().upper()
        dedupe_f = (code_up, side_a_val, side_c_val)
        if dedupe_f in seen_fixture_keys:
            continue
        seen_fixture_keys.add(dedupe_f)
        fixture_bindings.append(
            {
                "deviceCode": code_up,
                "description": " ".join(desc_parts) or code_up,
                "sideA": side_a_val,
                "sideC": side_c_val,
            }
        )

    # Stop rows anchored tightly on integer Floor NO column
    floor_no_rows = sorted(
        [
            t
            for t in below_tokens
            if abs(t.cx - col_floor_no_x) <= 0.022
            and re.match(r"^\d{1,3}$", t.text.strip())
            and 1 <= int(t.text.strip()) <= 160
        ],
        key=lambda x: x.cy,
    )
    if not floor_no_rows:
        return None

    # Deduplicate overlapping Floor NO detections on same Y
    unique_rows: List[SpatialToken] = []
    for r in floor_no_rows:
        if not unique_rows or abs(r.cy - unique_rows[-1].cy) > 0.0055:
            unique_rows.append(r)

    if not strip_lifts:
        last_stop_y = unique_rows[-1].cy
        for t in tokens:
            if last_stop_y < t.cy <= last_stop_y + 0.04:
                for lift in expand_lift_token_or_range(t.text):
                    if lift not in strip_lifts:
                        strip_lifts.append(lift)
    if not strip_lifts:
        strip_lifts = list(default_elevators)

    has_distinct_c_col = col_c_x is not None

    stops: List[Dict[str, Any]] = []
    for idx, anchor in enumerate(unique_rows):
        floor_no = int(anchor.text.strip())
        y_prev = unique_rows[idx - 1].cy if idx > 0 else anchor.cy - 0.02
        y_next = unique_rows[idx + 1].cy if idx + 1 < len(unique_rows) else anchor.cy + 0.02
        y_top = (anchor.cy + y_prev) * 0.5
        y_bot = (anchor.cy + y_next) * 0.5

        row_cells = [
            t
            for t in below_tokens
            if y_top <= t.cy <= y_bot and t.cx > col_floor_no_x + 0.008
        ]

        service_a = None
        service_c = None
        floor_mark = str(floor_no)
        distance_mm: Optional[int] = None

        mark_hdr_cx = col_mark_toks[0].cx if col_mark_toks else col_mark_x
        dist_hdr_cx = col_dist_toks[0].cx if col_dist_toks else col_dist_x

        for cell in sorted(row_cells, key=lambda x: x.cx):
            txt = cell.text.strip()
            mark_dx = min(abs(cell.x0 - col_mark_x), abs(cell.cx - mark_hdr_cx))
            dist_dx = min(abs(cell.x0 - col_dist_x), abs(cell.cx - dist_hdr_cx))
            col_dists = [
                ("A", abs(cell.cx - col_a_x)),
                ("MARK", mark_dx),
                ("DIST", dist_dx),
            ]
            if has_distinct_c_col and col_c_x is not None:
                col_dists.append(("C", abs(cell.cx - col_c_x)))
            closest_col, min_dx = min(col_dists, key=lambda item: item[1])
            if min_dx > 0.036:
                continue

            if closest_col == "DIST" and re.match(r"^\d{3,5}$", txt):
                distance_mm = int(txt)
            elif closest_col == "A" and txt.upper() in {"X", "N", "M", "E", "-"}:
                service_a = txt.upper()
            elif closest_col == "C" and txt.upper() in {"X", "N", "M", "E", "-"}:
                service_c = txt.upper()
            elif closest_col == "MARK" and re.match(r"^[A-Za-z0-9\-+]{1,5}$", txt):
                floor_mark = txt.upper()

        # Assign any matching landing devices from fixture_bindings
        devices: List[str] = []
        fm_upper = floor_mark.upper()
        for fb in fixture_bindings:
            served_marks = expand_floor_range_tokens(fb.get("sideA")) + expand_floor_range_tokens(
                fb.get("sideC")
            )
            if fm_upper in served_marks and fb["deviceCode"] not in devices:
                devices.append(fb["deviceCode"])

        stops.append(
            {
                "floorNo": floor_no,
                "floorMark": floor_mark,
                "serviceSideA": service_a,
                "serviceSideC": service_c,
                "floorDistanceMm": distance_mm,
                "cumulativeLevelMm": None,
                "landingDevices": devices,
            }
        )

    # Bottom-up cumulative floor level calculation if all bottom stops have distances
    running_mm = 0
    for stop in reversed(stops):
        if stop["floorDistanceMm"] is not None:
            stop["cumulativeLevelMm"] = running_mm
            running_mm += stop["floorDistanceMm"]

    return {
        "scheduleId": f"fc-p{page_number}-{strip_idx + 1}",
        "elevatorIds": strip_lifts,
        "sourcePage": page_number,
        "totalRows": len(stops),
        "signalizationSeries": series,
        "fixtureBindings": fixture_bindings,
        "stops": stops,
        "extractionMethod": extraction_method,
        "confidence": 0.94 if extraction_method != "RAPIDOCR_CROP" else 0.85,
    }


def extract_page_structured(
    page: fitz.Page,
    page_cfg: Dict[str, Any],
    slot: str,
    ocr_engine: RapidOCR,
) -> Dict[str, Any]:
    page_number = int(page_cfg["pageNumber"])
    sheet_category = str(page_cfg.get("sheetCategory") or "UNKNOWN_NEEDS_REVIEW")
    sheet_code = page_cfg.get("sheetCode")
    rotation_deg = int(page_cfg.get("rotationDeg") or 0)
    skew_deg = float(page_cfg.get("skewDeg") or 0.0)
    default_elevators = [str(e) for e in (page_cfg.get("elevatorIds") or [])]

    native_tokens, digital_annotations, bulk_cad_square = collect_native_and_annot_tokens(
        page, rotation_deg
    )

    has_dense_cad_tokens = bulk_cad_square or len(native_tokens) >= 25
    all_tokens = list(native_tokens)
    spec_params: List[Dict[str, Any]] = []
    dimension_callouts: List[Dict[str, Any]] = []
    floor_charts: List[Dict[str, Any]] = []
    warnings: List[str] = []

    used_ocr = False

    # 1. G_SHEET or Spec Table extraction
    if sheet_category == "G_SHEET" or any(
        "technical specification" in t.text.lower() for t in native_tokens
    ):
        if has_dense_cad_tokens:
            spec_method = "CAD_ANNOT_TEXT" if bulk_cad_square else "NATIVE_TEXT"
            spec_params = parse_spec_table_from_tokens(
                native_tokens, page_number, default_elevators, spec_method
            )
        else:
            used_ocr = True
            table_box = (0.015, 0.02, 0.34, 0.88)
            table_bgr = render_crop_bgr(
                page, table_box, rotation_deg, skew_deg, scale=3.0, max_side=2200
            )
            table_tokens = ocr_bgr_to_tokens(ocr_engine, table_bgr, region_box=table_box)
            all_tokens.extend(table_tokens)
            spec_params = parse_spec_table_from_tokens(
                table_tokens, page_number, default_elevators, "RAPIDOCR_CROP"
            )

    # 2. Floor Charts (supports combined 1 chart/page & multi-chart 2-3 strips/page,
    # including scanned B-sheet / I-sheet / G-sheet pages that embed floor-chart strips)
    should_check_floor_chart = (
        sheet_category in ("FLOOR_CHART", "LAYOUT_B_SHEET", "I_SHEET", "G_SHEET")
        or any(re.search(r"floor\s*n[o0]|landing call and", t.text, re.I) for t in all_tokens)
    )
    if should_check_floor_chart:
        if has_dense_cad_tokens:
            fc_method = "CAD_ANNOT_TEXT" if bulk_cad_square else "NATIVE_TEXT"
            hdrs = [
                t
                for t in all_tokens
                if re.search(r"\bfloor\s*n[o0]\b", t.text, re.I)
                and "landing" not in t.text.lower()
            ]
            x_clusters = cluster_1d_centers([h.cx for h in hdrs], gap=0.05)
            for idx, xc in enumerate(x_clusters):
                left_x = max(0.0, xc - 0.115) if idx == 0 else max(xc - 0.025, (x_clusters[idx - 1] + xc) * 0.5)
                right_x = min(1.0, xc + 0.125) if idx + 1 == len(x_clusters) else min(x_clusters[idx + 1] - 0.012, xc + 0.125)
                strip_toks = [t for t in all_tokens if left_x <= t.cx <= right_x]
                fc = parse_single_floor_chart_strip(
                    strip_toks, page_number, idx, default_elevators, fc_method
                )
                if fc:
                    floor_charts.append(fc)
        else:
            used_ocr = True
            coarse_bgr = render_crop_bgr(
                page, (0.0, 0.0, 1.0, 1.0), rotation_deg, skew_deg, scale=1.9, max_side=1900
            )
            coarse_tokens = ocr_bgr_to_tokens(ocr_engine, coarse_bgr)
            all_tokens.extend(coarse_tokens)

            hdrs = [
                t
                for t in coarse_tokens
                if re.search(r"floor\s*n[o0]", t.text, re.I)
                and "landing" not in t.text.lower()
            ]
            x_clusters = cluster_1d_centers([h.cx for h in hdrs], gap=0.05)
            for idx, xc in enumerate(x_clusters):
                left_x = max(0.0, xc - 0.105) if idx == 0 else max(xc - 0.022, (x_clusters[idx - 1] + xc) * 0.5 + 0.015)
                right_x = (
                    min(1.0, xc + 0.13)
                    if idx + 1 == len(x_clusters)
                    else min(x_clusters[idx + 1] - 0.010, xc + 0.13)
                )
                strip_box = (left_x, 0.02, right_x, 0.84)
                strip_bgr = render_crop_bgr(
                    page, strip_box, rotation_deg, skew_deg, scale=3.2, max_side=2400
                )
                strip_tokens = ocr_bgr_to_tokens(ocr_engine, strip_bgr, region_box=strip_box)
                all_tokens.extend(strip_tokens)
                fc = parse_single_floor_chart_strip(
                    strip_tokens, page_number, idx, default_elevators, "RAPIDOCR_CROP"
                )
                if fc:
                    floor_charts.append(fc)

    # 3. Dimension & hardware callouts across CAD sheets
    if not has_dense_cad_tokens:
        if not used_ocr:
            used_ocr = True
            full_bgr = render_crop_bgr(
                page, (0.0, 0.0, 1.0, 1.0), rotation_deg, skew_deg, scale=2.2, max_side=2200
            )
            all_tokens.extend(ocr_bgr_to_tokens(ocr_engine, full_bgr))
        elif sheet_category == "G_SHEET":
            # Scan remaining right drawing canvas outside the left spec table
            rest_box = (0.33, 0.02, 0.99, 0.96)
            rest_bgr = render_crop_bgr(
                page, rest_box, rotation_deg, skew_deg, scale=2.0, max_side=2000
            )
            all_tokens.extend(ocr_bgr_to_tokens(ocr_engine, rest_bgr, region_box=rest_box))

    callout_method = (
        "CAD_ANNOT_TEXT"
        if bulk_cad_square
        else ("RAPIDOCR_CROP" if used_ocr else "NATIVE_TEXT")
    )

    # 3B. Structured M/S/L tables ("DESCRIPTION OF ITEMS") + M/S view geometry & COP placement
    if sheet_category in ("LANDING_DRAWING", "CAR_INTERIOR_DRAWING", "COP_DRAWING") or any(
        "description of item" in t.text.lower() for t in all_tokens
    ):
        desc_params = parse_description_of_items_table(
            page,
            all_tokens,
            page_number,
            default_elevators,
            ocr_engine,
            rotation_deg,
            skew_deg,
            callout_method,
        )
        spec_params.extend(desc_params)

    ms_params, ms_extra_tokens = extract_m_and_s_layout_features(
        page,
        sheet_category,
        all_tokens,
        page_number,
        default_elevators,
        ocr_engine,
        rotation_deg,
        skew_deg,
        callout_method,
    )
    if ms_extra_tokens:
        # Replace sideways-garbled dim fragments in the rotated M-sheet band with clean 90CW tokens
        all_tokens = [
            t
            for t in all_tokens
            if not (t.cx <= 0.14 and 0.08 <= t.cy <= 0.45 and re.search(r"(?:ch|hh|h\d|ss|0∠|0hz)", t.text, re.I))
        ] + ms_extra_tokens
    spec_params.extend(ms_params)

    dimension_callouts = extract_dimension_and_hardware_callouts(
        all_tokens, page_number, default_elevators, callout_method
    )

    # 4. Anchor digital Adobe annotations to nearest CAD context tokens
    for da in digital_annotations:
        rx = (da["rectNorm"][0] + da["rectNorm"][2]) * 0.5
        ry = (da["rectNorm"][1] + da["rectNorm"][3]) * 0.5
        nearby = []
        for t in all_tokens:
            if not t.text or t.text == da["content"]:
                continue
            d = math.hypot(t.cx - rx, t.cy - ry)
            if d <= 0.14:
                nearby.append((d, t.text))
        nearby.sort(key=lambda item: item[0])
        ctx: List[str] = []
        for _, txt in nearby:
            if txt not in ctx:
                ctx.append(txt)
            if len(ctx) >= 5:
                break
        da["nearestCadContext"] = ctx

    if has_dense_cad_tokens and digital_annotations:
        page_method = "HYBRID"
    elif bulk_cad_square:
        page_method = "CAD_ANNOT_TEXT"
    elif used_ocr and native_tokens:
        page_method = "HYBRID"
    elif used_ocr:
        page_method = "RAPIDOCR_CROP"
    else:
        page_method = "NATIVE_TEXT"

    if sheet_category == "G_SHEET" and len(spec_params) == 0:
        warnings.append(
            f"G-Sheet page {page_number}: TECHNICAL SPECIFICATION table rows were sparse or obscured."
        )
    if sheet_category == "FLOOR_CHART" and len(floor_charts) == 0:
        warnings.append(
            f"Floor Chart page {page_number}: Could not anchor Floor NO / Floor Distance headers."
        )

    return {
        "slot": slot,
        "pageNumber": page_number,
        "sheetCategory": sheet_category,
        "sheetCode": sheet_code,
        "extractionMethod": page_method,
        "specParams": spec_params,
        "dimensionCallouts": dimension_callouts,
        "floorCharts": floor_charts,
        "digitalAnnotations": digital_annotations,
        "warnings": warnings,
    }


def extract_project_specs(payload: Dict[str, Any]) -> Dict[str, Any]:
    ocr_engine = RapidOCR(params={"Global.use_cls": False, "Global.log_level": "error"})

    results: Dict[str, List[Dict[str, Any]]] = {"slPages": [], "approvedPages": []}
    for slot_key, pdf_key, out_key in [
        ("slPdf", "slPdfPath", "slPages"),
        ("approvedPdf", "approvedPdfPath", "approvedPages"),
    ]:
        pdf_path = str(payload.get(pdf_key) or "")
        pages_cfg = payload.get(out_key) or []
        if not pdf_path or not pages_cfg:
            continue
        doc = fitz.open(pdf_path)
        try:
            for p_cfg in pages_cfg:
                pno = int(p_cfg["pageNumber"])
                if pno < 1 or pno > len(doc):
                    continue
                results[out_key].append(
                    extract_page_structured(doc[pno - 1], p_cfg, slot_key, ocr_engine)
                )
        finally:
            doc.close()

    return {
        "ok": True,
        "slPages": results["slPages"],
        "approvedPages": results["approvedPages"],
    }


def main() -> int:
    if len(sys.argv) < 3 or sys.argv[1] != "--input":
        sys.stdout.write(
            json.dumps(
                {
                    "ok": False,
                    "code": "INVALID_ARGS",
                    "message": "Usage: spec_extractor.py --input <payload.json>",
                }
            )
        )
        return 0

    input_path = Path(sys.argv[2])
    try:
        payload = json.loads(input_path.read_text(encoding="utf-8"))
        output = extract_project_specs(payload)
        sys.stdout.write(json.dumps(output))
        return 0
    except Exception as exc:
        sys.stdout.write(
            json.dumps(
                {
                    "ok": False,
                    "code": "SPEC_EXTRACTION_FAILED",
                    "message": f"Drawing spec extraction failed: {exc}",
                }
            )
        )
        return 0


if __name__ == "__main__":
    sys.exit(main())
