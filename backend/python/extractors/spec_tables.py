import re
from typing import Any, Dict, List, Optional, Set, Tuple

import numpy as np

from extractors.tokens import (
    SpatialToken,
    cluster_1d_centers,
    parse_numeric_and_unit,
    render_crop_bgr,
)
from pdf_utils import expand_lift_token_or_range


SPEC_ROW_RULES: List[Tuple[str, List[str]]] = [
    ("equipment_number", ["equipment number", "equinment number", "equiomenl number"]),
    ("safety_code", ["safety code", "sofety code", "safely code"]),
    ("kone_product_type", ["kone product type", "product type"]),
    ("rated_load", ["rated load", "rated lood"]),
    ("num_persons", ["number of persons", "no. of persons", "no of persons"]),
    ("rated_speed", ["rated speed", "roted speed"]),
    ("accel_rate", ["acceleration/deceleration", "acceleration rate", "deceleration rate", "decelerotion"]),
    ("travel", ["travel", "trovel", "trave1", "trave"]),
    ("floors_stops", ["no. of floors", "floors/no. of stops", "floors/stops", "no. of stops", "number of floors"]),
    ("car_entrances", ["car entrances", "cor entrances"]),
    ("door_width", ["door width", "clear door width"]),
    ("door_height", ["door height", "clear door height"]),
    ("car_internal_height", ["car internal height", "cor internal height"]),
    ("car_internal_width", ["car internal width", "cor internal width"]),
    ("car_internal_depth", ["car internal depth", "cor internal depth"]),
    ("car_area", ["car area", "car orea"]),
]

_STOP_SECTION_RE = re.compile(
    r"\b(?:motor|traction\s*mach|electrical\s*(?:req|data|spec|param)|power\s*supply|shaft\s*light|pit\s*light|hoistway\s*light|lighting\s*circuit|main\s*switch|reaction\s*load)\b",
    re.IGNORECASE,
)

_G_SPEC_BOUNDS: Dict[str, Tuple[float, float]] = {
    "rated_load": (100.0, 25000.0),
    "num_persons": (1.0, 100.0),
    "rated_speed": (0.1, 15.0),
    "accel_rate": (0.1, 3.0),
    "car_internal_width": (700.0, 4500.0),
    "car_internal_depth": (800.0, 4500.0),
    "car_internal_height": (1900.0, 4500.0),
    "car_area": (0.3, 20.0),
    "car_entrances": (1.0, 3.0),
    "door_width": (600.0, 3500.0),
    "door_height": (1800.0, 3500.0),
}


def _is_valid_g_spec_value(
    canon_key: str, raw_label: str, raw_val: str, num_val: Optional[float], unit: Optional[str]
) -> bool:
    low_val = raw_val.lower()
    low_lbl = raw_label.lower()
    if canon_key == "rated_speed":
        if re.search(r"\b(?:rpm|r/min|kw|hz|amp|volt)\b", low_val) or re.search(
            r"\b(?:motor|rpm|traction)\b", low_lbl
        ):
            return False
        if num_val is not None:
            if unit and unit.lower() == "m/min":
                return 10.0 <= num_val <= 900.0
            return 0.1 <= num_val <= 15.0
        return False

    if canon_key == "travel":
        if num_val is not None:
            if unit and unit.lower() == "m":
                return 1.5 <= num_val <= 600.0
            return 1500.0 <= num_val <= 600000.0
        return False

    bounds = _G_SPEC_BOUNDS.get(canon_key)
    if bounds and num_val is not None:
        return bounds[0] <= num_val <= bounds[1]
    return True


def match_spec_canonical_key(label: str) -> Optional[str]:
    low = re.sub(r"\s+", " ", label.strip().lower())
    for key, patterns in SPEC_ROW_RULES:
        if key == "travel":
            if len(low) > 22 or "point of" in low:
                continue
        for pat in patterns:
            if pat in low:
                return key
    return None


def parse_spec_table_from_tokens(
    tokens: List[SpatialToken],
    page_number: int,
    default_elevators: List[str],
    extraction_method: str,
    cell_recrop_ctx: Optional[Tuple[Any, int, float, Any]] = None,
) -> List[Dict[str, Any]]:
    """
    Parse KONE's TECHNICAL SPECIFICATION FOR ELEVATOR multi-column table dynamically.
    Handles 1, 2, 3, or more columns cleanly by detecting the right neighbor block edge
    instead of using a fixed column width cutoff.
    """
    equip_toks = [
        t
        for t in tokens
        if re.search(r"equ[iprnuaewlmo]*m[aeo]nt\s*n[uv]mb", t.text, re.IGNORECASE)
        and t.cx <= 0.25
        and t.cy <= 0.25
    ]
    spec_title_toks = [
        t
        for t in tokens
        if "technical specification" in t.text.lower() and t.cx <= 0.28 and t.cy <= 0.25
    ]
    if not equip_toks and not spec_title_toks:
        return []

    anchor_y = equip_toks[0].cy if equip_toks else spec_title_toks[0].cy
    anchor_x0 = equip_toks[0].x0 if equip_toks else spec_title_toks[0].x0

    neighbor_toks = [
        t
        for t in tokens
        if t.x0 >= 0.22
        and t.cy <= anchor_y + 0.25
        and "technical specification" not in t.text.lower()
        and re.search(
            r"import[ao]nt\s*inform|all\s+the\s+items\s+mark|electrical\s+schem|key\s+plan",
            t.text,
            re.IGNORECASE,
        )
    ]
    table_right_bound = (
        max(0.22, min(0.58, min(t.x0 for t in neighbor_toks) - 0.008))
        if neighbor_toks
        else 0.48
    )

    stop_section_ys = [
        t.cy
        for t in tokens
        if t.cy > anchor_y + 0.05
        and t.x0 <= anchor_x0 + 0.045
        and t.cx <= 0.16
        and not re.match(r"^\d+\.", t.text.strip())
        and _STOP_SECTION_RE.search(t.text)
    ]
    max_table_y = min(min(stop_section_ys) - 0.005, 0.88) if stop_section_ys else 0.88

    candidates = [t for t in tokens if t.cx <= table_right_bound + 0.015 and t.cy <= max_table_y]
    if not candidates:
        return []

    header_row_toks = [
        t
        for t in candidates
        if abs(t.cy - anchor_y) <= 0.024
        and t.cx > 0.12
        and t.cx <= table_right_bound - 0.004
        and not (t.cy <= 0.045 and re.fullmatch(r"\d{1,2}|[A-H]", t.text.strip()))
        and "technical specification" not in t.text.lower()
        and "import" not in t.text.lower()
    ]
    if not header_row_toks and spec_title_toks:
        header_row_toks = [
            t
            for t in candidates
            if abs(t.cy - spec_title_toks[0].cy) <= 0.022
            and t.cx > 0.12
            and t.cx <= table_right_bound - 0.004
            and not (t.cy <= 0.045 and re.fullmatch(r"\d{1,2}|[A-H]", t.text.strip()))
            and "technical specification" not in t.text.lower()
        ]

    value_row_xs = [
        t.cx
        for t in candidates
        if anchor_y + 0.008 <= t.cy <= anchor_y + 0.32
        and 0.13 <= t.cx <= table_right_bound - 0.004
    ]
    lift_header_xs = [
        t.cx
        for t in header_row_toks
        if 0.13 <= t.cx <= table_right_bound - 0.004
        and expand_lift_token_or_range(t.text, from_equipment_field=True)
    ]
    header_xs = lift_header_xs or [
        t.cx for t in header_row_toks if 0.13 <= t.cx <= table_right_bound - 0.004
    ]
    col_centers = cluster_1d_centers(header_xs if header_xs else value_row_xs, gap=0.038)
    if not col_centers:
        return []

    max_col_x = min(table_right_bound + 0.01, max(col_centers) + 0.055)
    label_x_max = min(col_centers) - 0.032

    col_elevators_raw: List[List[str]] = [[] for _ in col_centers]
    for h_t in header_row_toks:
        if h_t.cx < label_x_max:
            continue
        nearest_i = min(range(len(col_centers)), key=lambda i: abs(h_t.cx - col_centers[i]))
        if abs(h_t.cx - col_centers[nearest_i]) > 0.048:
            continue
        for l_id in expand_lift_token_or_range(h_t.text, from_equipment_field=True):
            if l_id not in col_elevators_raw[nearest_i]:
                col_elevators_raw[nearest_i].append(l_id)

    claimed_elsewhere = [set(c) for c in col_elevators_raw]
    col_elevators: List[List[str]] = []
    for idx, lifts in enumerate(col_elevators_raw):
        if lifts:
            col_elevators.append(sorted(set(lifts)))
        else:
            others = set().union(*(claimed_elsewhere[j] for j in range(len(col_centers)) if j != idx))
            rem = [d for d in default_elevators if d not in others]
            col_elevators.append(rem if rem else list(default_elevators))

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
        label_toks = [t for t in grp_sorted if t.cx <= label_x_max]
        if not label_toks:
            continue
        raw_label = " ".join(t.text for t in label_toks).strip()
        if not raw_label or raw_label.lower().startswith("electrical requirements"):
            continue
        if raw_label.lower() in {"a", "b", "c", "d", "e", "f", "g", "h"}:
            continue

        canon_key = match_spec_canonical_key(raw_label)
        if canon_key is None:
            continue
        if len(raw_label) > 65 or re.match(r"^\d+\.", raw_label):
            continue
        right_vals = [t for t in grp_sorted if t.cx > label_x_max]
        if not right_vals and cell_recrop_ctx is None:
            continue

        col_valid_tokens: Dict[int, List[Tuple[float, str, Optional[float], Optional[str]]]] = {}
        for val_tok in right_vals:
            nearest_idx = min(
                range(len(col_centers)), key=lambda i: abs(val_tok.cx - col_centers[i])
            )
            dist_x = abs(val_tok.cx - col_centers[nearest_idx])
            if dist_x > 0.055:
                continue
            raw_val = val_tok.text.strip()
            if not raw_val:
                continue
            if canon_key == "rated_speed":
                raw_val = re.sub(r"\bm/s[A-Za-z]\b", "m/s", raw_val, flags=re.IGNORECASE)
            num_val, unit = parse_numeric_and_unit(raw_val)
            if not _is_valid_g_spec_value(canon_key, raw_label, raw_val, num_val, unit):
                continue
            col_valid_tokens.setdefault(nearest_idx, []).append((dist_x, raw_val, num_val, unit))

        matched_cols: Set[int] = set()
        for col_idx, items in col_valid_tokens.items():
            items.sort(key=lambda item: item[0])
            matched_cols.add(col_idx)
            scope = col_elevators[col_idx] or list(default_elevators)
            _, primary_raw, primary_num, primary_unit = items[0]

            distinct_raws: List[str] = []
            distinct_sigs: List[Tuple[Optional[float], str]] = []
            for _, rv, nv, _ in items:
                compact = re.sub(r"\s+", "", rv.upper())
                is_dup = any(
                    (
                        nv is not None
                        and sn is not None
                        and abs(nv - sn) <= 1e-6
                    )
                    or compact == sc
                    for sn, sc in distinct_sigs
                )
                if not is_dup:
                    distinct_sigs.append((nv, compact))
                    distinct_raws.append(rv)

            has_conflict = len(distinct_sigs) > 1
            dedupe_key = (canon_key, tuple(scope))
            if dedupe_key in seen_entries:
                continue
            seen_entries.add(dedupe_key)

            entry: Dict[str, Any] = {
                "parameterName": raw_label,
                "canonicalKey": canon_key,
                "elevatorScope": scope,
                "rawValue": primary_raw,
                "numericValue": primary_num,
                "unit": primary_unit,
                "sourcePage": page_number,
                "sourceRegion": "SPEC_TABLE",
                "extractionMethod": extraction_method,
                "confidence": 0.96 if extraction_method != "RAPIDOCR_CROP" else 0.86,
                "verificationStatus": "NEEDS_VERIFICATION" if has_conflict else "VERIFIED",
            }
            if has_conflict:
                entry["verificationNote"] = f"Multiple values detected in cell: {' | '.join(distinct_raws)}"
            extracted.append(entry)

        if cell_recrop_ctx is not None and len(matched_cols) < len(col_centers):
            page_obj, rot_deg, sk_deg, ocr_eng = cell_recrop_ctx
            row_y = (
                sum(t.cy for t in right_vals) / len(right_vals)
                if right_vals
                else sum(t.cy for t in label_toks) / len(label_toks)
            )
            for col_idx in range(len(col_centers)):
                if col_idx in matched_cols:
                    continue
                col_x = col_centers[col_idx]
                cell_box = (
                    max(0.0, col_x - 0.026),
                    max(0.0, row_y - 0.0075),
                    min(1.0, col_x + 0.026),
                    min(1.0, row_y + 0.0075),
                )
                try:
                    cell_bgr = render_crop_bgr(
                        page_obj, cell_box, rot_deg, sk_deg, scale=5.0, max_side=600
                    )
                    gray_mask = np.min(cell_bgr, axis=2) < 200
                    row_dark = np.mean(gray_mask, axis=1)
                    col_dark = np.mean(gray_mask, axis=0)
                    clean_bgr = cell_bgr.copy()
                    clean_bgr[row_dark > 0.80, :] = 255
                    clean_bgr[:, col_dark > 0.80] = 255
                    if float(np.mean(clean_bgr < 230)) < 0.001:
                        continue
                    try:
                        rec_out = ocr_eng(clean_bgr, use_det=False, use_cls=False, use_rec=True)
                    finally:
                        if hasattr(ocr_eng, "use_det"):
                            ocr_eng.use_det = True
                        if hasattr(ocr_eng, "use_cls"):
                            ocr_eng.use_cls = False
                        if hasattr(ocr_eng, "use_rec"):
                            ocr_eng.use_rec = True
                    txts = getattr(rec_out, "txts", None)
                    scores = getattr(rec_out, "scores", None)
                    if not txts or not scores or float(scores[0]) < 0.80:
                        continue
                    rec_val = str(txts[0]).strip()
                    if not rec_val:
                        continue
                    if canon_key == "rated_speed":
                        rec_val = re.sub(r"\bm/s[A-Za-z]\b", "m/s", rec_val, flags=re.IGNORECASE)
                    num_val, unit = parse_numeric_and_unit(rec_val)
                    if num_val is None or not _is_valid_g_spec_value(
                        canon_key, raw_label, rec_val, num_val, unit
                    ):
                        continue
                    scope = col_elevators[col_idx] or list(default_elevators)
                    dedupe_key = (canon_key, tuple(scope))
                    if dedupe_key in seen_entries:
                        continue
                    seen_entries.add(dedupe_key)
                    extracted.append(
                        {
                            "parameterName": raw_label,
                            "canonicalKey": canon_key,
                            "elevatorScope": scope,
                            "rawValue": rec_val,
                            "numericValue": num_val,
                            "unit": unit,
                            "sourcePage": page_number,
                            "sourceRegion": "SPEC_TABLE",
                            "extractionMethod": "RAPIDOCR_CROP",
                            "confidence": 0.88,
                            "verificationStatus": "VERIFIED",
                            "verificationNote": "Recovered via cell recognizer re-crop",
                        }
                    )
                except Exception:
                    continue

    return extracted
