import math
import re
from typing import Any, Dict, List, Optional, Tuple

import cv2
import fitz  # PyMuPDF

from extractors.tokens import SpatialToken, ocr_bgr_to_tokens, render_crop_bgr
from pdf_utils import expand_lift_token_or_range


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
        r"(?<![A-Za-z0-9.])(?:(\d{3,5})[\s,]*(SH|PH|CH|BB|DD|WW|WD|LL|HH|HR|LR|DBG|AH|HE)|(\d{2,5})\s*=\s*(SS|CH|BB|DD|WW|WD|LL|HH|HR|LR|SH|PH|HE|H)\b|(SH|PH|CH|BB|B8|8B|DD|WW|WD|LL|HH|HR|LR|DBG|AH|HE)\s*=\s*(\d{2,5}))\b",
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
            min_bounds = {
                "CH": 1500,
                "HH": 1500,
                "HR": 1500,
                "SH": 2000,
                "PH": 400,
                "BB": 500,
                "DD": 500,
                "WW": 500,
                "WD": 500,
                "LL": 500,
                "LR": 500,
                "DBG": 400,
            }
            if int(num_str) < min_bounds.get(code, 100):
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
                if "handrail" in low or re.search(r"\bHR\d{2,3}[A-Z]?\b", clean_val):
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

    max_dbg_by_scope: Dict[Tuple[str, ...], float] = {}
    for c in callouts:
        if c["canonicalKey"] == "guide_rail_dbg" and c["numericValue"] is not None:
            sc_key = tuple(c["elevatorScope"])
            cur = max_dbg_by_scope.get(sc_key)
            if cur is None or float(c["numericValue"]) > cur:
                max_dbg_by_scope[sc_key] = float(c["numericValue"])
    if max_dbg_by_scope:
        callouts = [
            c
            for c in callouts
            if c["canonicalKey"] != "guide_rail_dbg"
            or c["numericValue"] is None
            or float(c["numericValue"]) >= max_dbg_by_scope[tuple(c["elevatorScope"])] - 1e-6
        ]

    return callouts


def parse_description_of_items_table(
    page: fitz.Page,
    tokens: List[SpatialToken],
    page_number: int,
    default_elevators: List[str],
    ocr_engine: Any,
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
        if tok.cx > left_label_x_anchor + 0.055 and tok.cy <= max_row_y + 0.015:
            if len(tok.text.strip()) <= 2 or re.match(r"^\d+\s*(?:dut|oct|c)\s*\d+$", low_t):
                continue
            if re.match(r"^(?:nty|vhy|vky|rah[il]|ecof)", low_t):
                continue
            right_vals.append(tok)

    item_rows.sort(key=lambda r: r[2].cy)
    right_vals.sort(key=lambda v: v.cy)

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
    for r_idx, (canon_key, disp_name, _) in enumerate(item_rows):
        if canon_key in seen_keys:
            continue
        seen_keys.add(canon_key)
        val_txt = row_values.get(r_idx)

        if canon_key == "item_11_ventilation_hole":
            extra = fb_notes[0].text.strip() if fb_notes else ""
            val_txt = f"Additional Ventilation Hole ({extra})" if extra else (val_txt or "Included")
        elif not val_txt:
            val_txt = "Included"

        if canon_key == "item_3_faceplate":
            faceplate_notes = [
                n.text.strip()
                for n in note_lines
                if "only for" in n.text.lower() or "landing door" in n.text.lower()
            ]
            if faceplate_notes:
                val_txt = f"{val_txt} | Note: {' '.join(faceplate_notes)}"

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
    ocr_engine: Any,
    rotation_deg: int,
    skew_deg: float,
    extraction_method: str,
) -> Tuple[List[Dict[str, Any]], List[SpatialToken]]:
    """
    Extract M/S drawing structural specs:
    - CAR_INTERIOR_DRAWING (M-sheets): 90CW vertical strip OCR (exact CH/HH + COP wall view placement),
      and Ceiling Plan Trap Door presence.
    - COP_DRAWING (S-sheets): Main COP & Ext. COP faceplate widths, lower cutout widths,
      and secondary Ext. COP dot-matrix display cutout width.
    """
    params: List[Dict[str, Any]] = []
    extra_tokens: List[SpatialToken] = []

    if sheet_category == "CAR_INTERIOR_DRAWING":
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
