from __future__ import annotations

import math
import re
import statistics
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

from dwg.discovery import expand_dwg_lift_ranges
from dwg.flattener import DwgDimensionAtom, DwgTextAtom, FlattenedDwgSheet
from rule_pack import (
    get_desc_item_matchers,
    get_dim_bounds,
    get_dim_component_meta,
    get_g_spec_bounds,
    get_g_spec_rules,
)


_SPEC_PARAM_LABELS: Dict[str, str] = {
    "equipment_number": "Equipment number",
    "safety_code": "Safety code",
    "kone_product_type": "KONE product type",
    "rated_load": "Rated load",
    "num_persons": "Number of persons",
    "rated_speed": "Rated speed",
    "accel_rate": "Acceleration/deceleration rate",
    "travel": "Travel",
    "floors_stops": "No. of floors/No. of stops",
    "car_entrances": "Car entrances",
    "door_width": "Door width",
    "door_height": "Door height",
    "car_internal_height": "Car internal height",
    "car_internal_width": "Car internal width",
    "car_internal_depth": "Car internal depth",
    "car_area": "Car area",
}

_DIM_KEY_MAP: Dict[str, str] = {
    "SH": "shaft_headroom_sh",
    "PH": "pit_depth_ph",
    "CH": "car_height_ch",
    "E": "top_floor_datum_e",
    "HT": "top_height_ht",
    "BB": "car_width_bb",
    "DD": "car_depth_dd",
    "WW": "shaft_width_ww",
    "WD": "shaft_depth_wd",
    "LL": "door_clear_width_ll",
    "HH": "door_clear_height_hh",
    "LR": "door_raw_width_lr",
    "HR": "door_raw_height_hr",
    "DBG": "guide_rail_dbg",
    "TRAVEL": "travel",
}

_BUILDER_STOP_RE = re.compile(
    r"(?:important\s+information\s+for\s+builders|important\s+information|electrical\s+schematic|for\s+builders\b)",
    re.IGNORECASE,
)

_SPEC_STOP_SECTION_RE = re.compile(
    r"(?:electrical\s+req|electrical\s+data|electrical\s+spec|en\s*81[- ]?20|reaction\s+load|maximum\s+reaction|\bmotor\b|traction\s*mach|power\s+supply|shaft\s+light|pit\s+light|hoistway\s+light|main\s+switch)",
    re.IGNORECASE,
)

_ANCHOR_SPEC_RE = re.compile(
    r"(?:equipment\s*number|safety\s*code|rated\s*load|rated\s*speed|kone\s*product\s*type)",
    re.IGNORECASE,
)

_NUM_UNIT_RE = re.compile(
    r"([+-]?\d{1,3}(?:,\d{3})+|[+-]?\d+)(?:\.(\d+))?\s*(m/s[2²]?|m/min|mm|kg|kN|m[2²]|m|deg|°|%)?",
    re.IGNORECASE,
)

_DIM_CODES_GROUP = r"SH|PH|CH|HT|BB|DD|WW|WD|LL|HH|LR|HR|DBG|TRAVEL|E"
_DIM_VAL_CODE_RE = re.compile(
    rf"(?<![A-Za-z0-9/])(\d{{2,6}}(?:\.\d+)?)\s*(?:mm\s*)?({_DIM_CODES_GROUP})(?![A-Za-z0-9])",
    re.IGNORECASE,
)
_DIM_CODE_VAL_RE = re.compile(
    rf"(?<![A-Za-z0-9])({_DIM_CODES_GROUP})\s*[:=\-]?\s*(\d{{2,6}}(?:\.\d+)?)(?:\s*mm)?(?![A-Za-z0-9/])",
    re.IGNORECASE,
)

_FLOOR_NO_RE = re.compile(r"\bfl[o0]{2}r\s*n[o0]\b", re.IGNORECASE)
_FLOOR_MARK_RE = re.compile(r"fl[o0]{2}r\s*m[ao]rk", re.IGNORECASE)
_FLOOR_DIST_RE = re.compile(r"fl[o0]{2}r\s*d[il]st|interfloor|floor\s*height", re.IGNORECASE)
_FC_SKIP_ROW_RE = re.compile(
    r"(?:main\s*floor|served\s*floor|non[- ]?served|emergency\s*floor|abbreviations|"
    r"floor\s*n[o0]\b|floor\s*m[ao]rk|floor\s*d[il]st|service\s*floor|landing\s*n[o0]\b|"
    r"side\s*[ac]\s*served|legend\b|remarks?\b|note\s*:)",
    re.IGNORECASE,
)
_SERVICE_TOKEN_VALID = frozenset({"X", "N", "M", "E", "-"})

_VIEW_CAPTION_TAGS: List[Tuple[re.Pattern[str], str]] = [
    (re.compile(r"car\s+(?:and|&)\s+shaft\s+plan|plumbing\s*\(wire\)|plumbing\s+and\s+guides", re.I), "CAR_SHAFT_PLAN"),
    (re.compile(r"pit\s+and\s+top\s+clearances?|lift\s+section\s+view|elevator\s+section\s+view|top\s+clearances?|pit\s+clearances?", re.I), "LIFT_SECTION_VIEW"),
    (re.compile(r"car\s+(?:and|&)\s+shaft\s+section", re.I), "CAR_SHAFT_SECTION"),
    (re.compile(r"view\s+from\s+landing|for\s+landing\s+call|landing\s+raw\s+opening|landing\s+drawing", re.I), "LANDING_OPENING_VIEW"),
    (re.compile(r"machine\s+room\s+(?:plan|layout|door)|m/?c\s+room", re.I), "MACHINE_ROOM_PLAN"),
    (re.compile(r"headroom\s*&\s*pit|buffer\s+compressed|refuge\s+space", re.I), "AUTHORITY_CLEARANCE_TABLE"),
    (re.compile(r"forces?\s+on\s+pit|layout\s+for\s+builder", re.I), "BUILDER_PIT_FORCES"),
    (re.compile(r"guide\s+rail\s+(?:and|&)\s+(?:dividing\s+beam|bracket)", re.I), "BUILDER_GUIDE_RAILS"),
    (re.compile(r"car\s+interior(?:\s+drawing)?", re.I), "CAR_INTERIOR_ITEMS"),
    (re.compile(r"cop\s+drawing|car\s+operating\s+panel", re.I), "COP_PANEL_VIEW"),
]

_BLOCK_PATH_VIEW_HINTS: List[Tuple[str, str]] = [
    ("plan_carandwellplan", "CAR_SHAFT_PLAN"),
    ("shaft_toppitsectionview", "LIFT_SECTION_VIEW"),
    ("kds11", "LANDING_OPENING_VIEW"),
    ("kds22", "LANDING_OPENING_VIEW"),
]

_LANDING_TAG_RE = re.compile(r"\b(LCS|HLI|LCI|LOP|FRD|FRM)(?:[-_\s]?[A-Z0-9]{0,5})?\b", re.IGNORECASE)
_DESC_HDR_RE = re.compile(r"description\s+of\s+items?", re.IGNORECASE)
_DESC_STOP_RE = re.compile(
    r"(?:abbreviations|important\s+information|electrical\s+req|note\s*:|scale\s*1\s*:|copyright|kone\s+corporation|drawing\s+title)",
    re.IGNORECASE,
)
_DESC_NUM_RE = re.compile(r"^(\d+(?:\.\d+)?)\s+(.+)$")


def _parse_num_unit(raw: str) -> Tuple[Optional[float], Optional[str]]:
    """Parse first numeric value and optional engineering unit from a CAD text string."""
    if not raw:
        return (None, None)
    cleaned = raw.strip().replace("\u00a0", " ")
    if not cleaned:
        return (None, None)
    match = _NUM_UNIT_RE.search(cleaned)
    if not match:
        return (None, None)
    int_part = match.group(1).replace(",", "")
    frac_part = match.group(2)
    try:
        value = float(f"{int_part}.{frac_part}" if frac_part is not None else int_part)
    except ValueError:
        return (None, None)
    raw_unit = match.group(3)
    if raw_unit is None:
        return (value, None)
    norm = raw_unit.strip()
    low = norm.lower()
    if low == "m/s2":
        return (value, "m/s²")
    if low == "m2":
        return (value, "m²")
    if low == "kn":
        return (value, "kN")
    if low in ("mm", "kg", "m", "m/s", "m/s²", "m/min", "m²", "deg", "°", "%"):
        return (value, low)
    return (value, norm)


def _compute_location_label(rect_norm: Tuple[float, float, float, float]) -> str:
    """Map normalized bbox [x0, y0, x1, y1] to a 9-zone sheet position label."""
    cx = (float(rect_norm[0]) + float(rect_norm[2])) * 0.5
    cy = (float(rect_norm[1]) + float(rect_norm[3])) * 0.5
    row = "Upper" if cy < (1.0 / 3.0) else ("Middle" if cy < (2.0 / 3.0) else "Lower")
    col = "Left" if cx < (1.0 / 3.0) else ("Center" if cx < (2.0 / 3.0) else "Right")
    return f"{row}-{col}"


def _clamp01(value: float) -> float:
    return max(0.0, min(1.0, float(value)))


def _atom_rect(atom: DwgTextAtom) -> Tuple[float, float, float, float]:
    h = max(0.008, min(0.06, float(atom.height_norm or 0.01)))
    first_line = atom.text.splitlines()[0] if atom.text else ""
    w = max(0.012, min(0.45, len(first_line) * h * 0.52))
    x0 = _clamp01(atom.nx)
    y0 = _clamp01(atom.ny - h)
    x1 = _clamp01(atom.nx + w)
    y1 = _clamp01(atom.ny + h * 0.2)
    return (round(x0, 4), round(y0, 4), round(x1, 4), round(y1, 4))


def _cluster_1d(vals: Sequence[float], gap: float = 0.035) -> List[float]:
    if not vals:
        return []
    ordered = sorted(float(v) for v in vals)
    groups: List[List[float]] = [[ordered[0]]]
    for val in ordered[1:]:
        if val - groups[-1][-1] <= gap:
            groups[-1].append(val)
        else:
            groups.append([val])
    return [sum(g) / len(g) for g in groups]


def _normalize_service_token(raw: str) -> Optional[str]:
    text = raw.strip().replace("×", "X").replace("✕", "X").replace("χ", "X").replace("Χ", "X")
    text = text.replace("–", "-").replace("—", "-").replace("−", "-").upper()
    if not text:
        return None
    if text in _SERVICE_TOKEN_VALID:
        return text
    if len(text) == 1 and text in {"X", "N", "M", "E", "-"}:
        return text
    return None


def _match_g_spec_key(label: str, rules: List[Tuple[str, List[str]]]) -> Optional[str]:
    low = re.sub(r"\s+", " ", label.strip().lower())
    if not low:
        return None
    for key, patterns in rules:
        if key == "travel":
            if len(low) > 25 or "point of" in low:
                continue
        for pat in patterns:
            if pat in low:
                return key
    return None


def _is_valid_g_spec_value(
    canon_key: str,
    raw_label: str,
    raw_val: str,
    num_val: Optional[float],
    unit: Optional[str],
    bounds_map: Dict[str, Tuple[float, Optional[float]]],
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
    bounds = bounds_map.get(canon_key)
    if bounds and num_val is not None:
        lo, hi = bounds
        return num_val >= lo and (hi is None or num_val <= hi)
    return True


def _locate_spec_table_region(
    sheet: FlattenedDwgSheet,
    sheet_category: str = "",
    sub_views: Optional[Sequence[str]] = None,
) -> Optional[Dict[str, Any]]:
    sub_view_set = set(sub_views or [])
    in_frame = [a for a in sheet.text_atoms if a.in_frame and a.text.strip()]
    if not in_frame:
        return None
    triggered = (
        sheet_category == "G_SHEET"
        or "TECH_SPEC_TABLE" in sub_view_set
        or any("technical specification" in a.text.lower() for a in in_frame)
    )
    if not triggered:
        return None

    anchors = [a for a in in_frame if _ANCHOR_SPEC_RE.search(a.text) and a.nx <= 0.55]
    if not anchors:
        return None

    x_clusters = _cluster_1d([a.nx for a in anchors], gap=0.05)
    label_anchor_x = x_clusters[0]
    label_anchors = [a for a in anchors if abs(a.nx - label_anchor_x) <= 0.055]
    label_x0 = max(0.0, min(a.nx for a in label_anchors) - 0.015)

    # Determine right-edge max_x BEFORE any builder notes / electrical schematic column.
    max_x = 0.98
    builder_hdrs = [
        a
        for a in in_frame
        if a.nx > label_anchor_x + 0.08 and _BUILDER_STOP_RE.search(a.text)
    ]
    if builder_hdrs:
        max_x = min(max_x, min(a.nx for a in builder_hdrs) - 0.008)

    label_ys = sorted({round(a.ny, 4) for a in label_anchors})
    diffs = [b - a for a, b in zip(label_ys, label_ys[1:]) if (b - a) > 0.004]
    median_dy = statistics.median(diffs) if diffs else 0.014
    row_tol = max(0.005, min(0.024, 0.45 * median_dy))

    rules = get_g_spec_rules()
    equip_atoms = [
        a
        for a in label_anchors
        if _match_g_spec_key(a.text, rules) == "equipment_number"
    ]
    if equip_atoms:
        hdr_y = min(a.ny for a in equip_atoms)
    else:
        hdr_y = min(a.ny for a in label_anchors)

    # Collect candidate value atoms to estimate where value columns start (strictly left of max_x).
    hdr_val_candidates = [
        a
        for a in in_frame
        if abs(a.ny - hdr_y) <= row_tol
        and (label_anchor_x + 0.04) <= a.nx < max_x
    ]
    col_probe = list(hdr_val_candidates)
    if not col_probe:
        sample_y_lo = hdr_y - row_tol
        sample_y_hi = max(a.ny for a in label_anchors) + row_tol
        col_probe = [
            a
            for a in in_frame
            if sample_y_lo <= a.ny <= sample_y_hi
            and (label_anchor_x + 0.055) <= a.nx < max_x
            and not _match_g_spec_key(a.text, rules)
        ]

    col_centers = _cluster_1d([a.nx for a in col_probe], gap=0.04)
    if col_centers:
        # Filter out column centers too close to label anchor if text is clearly part of the label.
        filtered_centers = [c for c in col_centers if c >= label_anchor_x + 0.045]
        if filtered_centers:
            col_centers = filtered_centers
    if not col_centers:
        return None

    label_x1 = max(label_anchor_x + 0.03, col_centers[0] - 0.025)
    # Recompute label-column atoms sorted top-to-bottom starting from header row.
    label_col_atoms = sorted(
        [
            a
            for a in in_frame
            if label_x0 <= a.nx < label_x1 and a.ny >= hdr_y - row_tol
        ],
        key=lambda a: (a.ny, a.nx),
    )

    stop_y = 0.98
    for atom in label_col_atoms:
        if atom.ny <= hdr_y + row_tol * 0.5:
            continue
        txt = atom.text.strip()
        # Keep Safety code row (its value may say EN81-20), stop at EN81-20 section headers etc.
        if _match_g_spec_key(txt, rules) == "safety_code":
            continue
        if _SPEC_STOP_SECTION_RE.search(txt):
            stop_y = atom.ny - row_tol * 0.5
            break

    bbox = (
        round(_clamp01(label_x0), 4),
        round(_clamp01(hdr_y - row_tol * 1.5), 4),
        round(_clamp01(max_x), 4),
        round(_clamp01(stop_y), 4),
    )
    return {
        "in_frame": in_frame,
        "label_x0": label_x0,
        "label_x1": label_x1,
        "max_x": max_x,
        "hdr_y": hdr_y,
        "stop_y": stop_y,
        "row_tol": row_tol,
        "col_centers": col_centers,
        "label_col_atoms": label_col_atoms,
        "bbox": bbox,
    }


def extract_dwg_spec_table(
    sheet: FlattenedDwgSheet,
    page_number: int,
    default_elevators: Sequence[str],
    sheet_category: str = "",
    sub_views: Optional[Sequence[str]] = None,
) -> List[Dict[str, Any]]:
    """Extract strict 15-field (+ equipment_number) N-column G-sheet technical spec table."""
    region = _locate_spec_table_region(sheet, sheet_category=sheet_category, sub_views=sub_views)
    if region is None:
        return []

    rules = get_g_spec_rules()
    bounds_map = get_g_spec_bounds()
    in_frame: List[DwgTextAtom] = region["in_frame"]
    label_x1: float = region["label_x1"]
    max_x: float = region["max_x"]
    hdr_y: float = region["hdr_y"]
    stop_y: float = region["stop_y"]
    row_tol: float = region["row_tol"]
    col_centers: List[float] = region["col_centers"]
    label_col_atoms: List[DwgTextAtom] = region["label_col_atoms"]

    # Map each value column center to its elevator scope via equipment_number header row.
    def _nearest_col(nx: float) -> int:
        return min(range(len(col_centers)), key=lambda i: abs(col_centers[i] - nx))

    def _col_bounds(col_idx: int) -> Tuple[float, float]:
        left = (
            label_x1
            if col_idx == 0
            else (col_centers[col_idx - 1] + col_centers[col_idx]) * 0.5
        )
        right = (
            max_x
            if col_idx + 1 == len(col_centers)
            else (col_centers[col_idx] + col_centers[col_idx + 1]) * 0.5
        )
        return (left, right)

    col_elevators: List[List[str]] = [[] for _ in col_centers]
    hdr_vals = [
        a
        for a in in_frame
        if abs(a.ny - hdr_y) <= row_tol and label_x1 <= a.nx < max_x
    ]
    for atom in sorted(hdr_vals, key=lambda a: (a.nx, a.ny)):
        ci = _nearest_col(atom.nx)
        expanded = expand_dwg_lift_ranges(atom.text)
        for eid in expanded:
            if eid not in col_elevators[ci]:
                col_elevators[ci].append(eid)

    default_list = [str(e) for e in default_elevators if str(e).strip()]
    for ci in range(len(col_centers)):
        if not col_elevators[ci]:
            if len(col_centers) == len(default_list) and default_list:
                col_elevators[ci] = [default_list[ci]]
            elif default_list:
                col_elevators[ci] = list(default_list)

    # Group label atoms inside [hdr_y - row_tol, stop_y] into rows by Y.
    row_labels: List[List[DwgTextAtom]] = []
    for atom in label_col_atoms:
        if atom.ny < hdr_y - row_tol or atom.ny > stop_y:
            continue
        if not row_labels or abs(atom.ny - row_labels[-1][0].ny) > row_tol:
            row_labels.append([atom])
        else:
            row_labels[-1].append(atom)

    entries: List[Dict[str, Any]] = []
    for group in row_labels:
        group_sorted = sorted(group, key=lambda a: a.nx)
        row_label = " ".join(a.text.replace("\n", " ").strip() for a in group_sorted).strip()
        canon_key = _match_g_spec_key(row_label, rules)
        if not canon_key:
            continue
        row_y = sum(a.ny for a in group_sorted) / len(group_sorted)
        row_atoms = [
            a
            for a in in_frame
            if abs(a.ny - row_y) <= row_tol and label_x1 <= a.nx < max_x
        ]
        if not row_atoms:
            continue

        by_col: Dict[int, List[DwgTextAtom]] = {}
        for atom in row_atoms:
            by_col.setdefault(_nearest_col(atom.nx), []).append(atom)

        for ci, cell_atoms in sorted(by_col.items()):
            cell_sorted = sorted(cell_atoms, key=lambda a: (round(a.ny, 4), a.nx))
            # Check for distinct conflicting values at exact same column cell vs same-line fragments.
            line_groups: List[List[DwgTextAtom]] = []
            for atom in cell_sorted:
                if not line_groups or abs(atom.ny - line_groups[-1][0].ny) > row_tol * 0.45:
                    line_groups.append([atom])
                else:
                    line_groups[-1].append(atom)

            joined_lines: List[str] = []
            for lg in line_groups:
                lg_sorted = sorted(lg, key=lambda a: a.nx)
                joined = " ".join(a.text.replace("\n", " ").strip() for a in lg_sorted).strip()
                if joined:
                    joined_lines.append(joined)
            if not joined_lines:
                continue

            distinct_lines = list(dict.fromkeys(joined_lines))
            raw_val = distinct_lines[0] if canon_key != "equipment_number" else " ".join(distinct_lines)
            alternate_values: List[str] = []
            needs_verif = any(a.occluded_by_wipeout for a in cell_sorted)
            verif_notes: List[str] = []
            if needs_verif:
                verif_notes.append("Cell text is occluded by a WIPEOUT entity.")
            if canon_key != "equipment_number" and len(distinct_lines) > 1:
                alternate_values = distinct_lines[1:]
                needs_verif = True
                verif_notes.append("Multiple distinct values detected in the same cell.")

            num_val, unit = _parse_num_unit(raw_val)
            if canon_key in ("equipment_number", "safety_code", "kone_product_type", "floors_stops"):
                num_val = None if canon_key != "floors_stops" else num_val
                if canon_key in ("equipment_number", "safety_code", "kone_product_type"):
                    unit = None
            elif not _is_valid_g_spec_value(canon_key, row_label, raw_val, num_val, unit, bounds_map):
                continue

            left_x, right_x = _col_bounds(ci)
            cell_rect = (
                round(_clamp01(max(left_x, min(a.nx for a in cell_sorted) - 0.005)), 4),
                round(_clamp01(row_y - row_tol), 4),
                round(_clamp01(min(right_x, max(_atom_rect(a)[2] for a in cell_sorted) + 0.005)), 4),
                round(_clamp01(row_y + row_tol * 0.4), 4),
            )
            entry: Dict[str, Any] = {
                "parameterName": _SPEC_PARAM_LABELS.get(canon_key, row_label),
                "canonicalKey": canon_key,
                "component": "Technical Specification",
                "elevatorScope": list(col_elevators[ci]),
                "rawValue": raw_val,
                "numericValue": num_val,
                "unit": unit,
                "sourcePage": page_number,
                "sourceRegion": "SPEC_TABLE",
                "extractionMethod": "NATIVE_TEXT",
                "confidence": 1.0,
                "rectNorm": list(cell_rect),
                "verificationStatus": "NEEDS_VERIFICATION" if needs_verif else "VERIFIED",
                "sourceView": "TECH_SPEC_TABLE",
            }
            if alternate_values:
                entry["alternateValues"] = alternate_values
            if verif_notes:
                entry["verificationNote"] = " ".join(verif_notes)
            entries.append(entry)

    return entries


def _find_floor_no_headers(atoms: List[DwgTextAtom]) -> List[DwgTextAtom]:
    direct = [
        a
        for a in atoms
        if _FLOOR_NO_RE.search(a.text) and "landing" not in a.text.lower()
    ]
    anchors = list(direct)
    floor_only = [a for a in atoms if re.fullmatch(r"fl[o0]{2}rs?", a.text.strip(), re.I)]
    no_only = [a for a in atoms if re.fullmatch(r"n[o0]\.?", a.text.strip(), re.I)]
    for fa in floor_only:
        if any(abs(fa.nx - h.nx) <= 0.025 and abs(fa.ny - h.ny) <= 0.025 for h in anchors):
            continue
        if any(
            abs(fa.nx - na.nx) <= 0.025 and 0.0 < (na.ny - fa.ny) <= 0.03
            for na in no_only
        ):
            anchors.append(fa)
    return sorted(anchors, key=lambda a: (a.ny, a.nx))


def _locate_floor_chart_strips(
    sheet: FlattenedDwgSheet,
    sheet_category: str = "",
    sub_views: Optional[Sequence[str]] = None,
) -> List[Dict[str, Any]]:
    sub_view_set = set(sub_views or [])
    atoms = [a for a in sheet.text_atoms if a.in_frame and not a.occluded_by_wipeout and a.text.strip()]
    if not atoms:
        return []

    has_floor_no = bool(_find_floor_no_headers(atoms))
    has_mark_or_dist = any(_FLOOR_MARK_RE.search(a.text) or _FLOOR_DIST_RE.search(a.text) for a in atoms)
    triggered = (
        sheet_category == "FLOOR_CHART"
        or "FLOOR_CHART_SCHEDULE" in sub_view_set
        or (has_floor_no and has_mark_or_dist)
    )
    if not triggered or not has_floor_no:
        return []

    hdrs = _find_floor_no_headers(atoms)
    y_bands: List[List[DwgTextAtom]] = []
    for hdr in hdrs:
        if not y_bands or abs(hdr.ny - y_bands[-1][0].ny) > 0.15:
            y_bands.append([hdr])
        else:
            y_bands[-1].append(hdr)

    col_tol = 0.015
    strips: List[Dict[str, Any]] = []
    for b_idx, band in enumerate(y_bands):
        band_sorted = sorted(band, key=lambda a: a.nx)
        bot_y = (
            min(h.ny for h in y_bands[b_idx + 1]) - 0.06
            if b_idx + 1 < len(y_bands)
            else 1.0
        )
        for s_idx, hdr in enumerate(band_sorted):
            # CRITICAL ISOLATION: strictly exclude adjacent LANDING NO columns left of Floor NO.
            strip_left = max(0.0, hdr.nx - col_tol)
            if s_idx + 1 < len(band_sorted):
                strip_right = band_sorted[s_idx + 1].nx - 0.01
            else:
                strip_right = 1.0

            hdr_band = [
                a
                for a in atoms
                if strip_left <= a.nx < strip_right and abs(a.ny - hdr.ny) <= 0.045
            ]
            dist_hdr = next((a for a in hdr_band if _FLOOR_DIST_RE.search(a.text)), None)
            if s_idx + 1 == len(band_sorted) and dist_hdr is not None:
                strip_right = min(strip_right, max(_atom_rect(dist_hdr)[2], dist_hdr.nx + 0.04) + 0.05)

            strips.append(
                {
                    "hdr": hdr,
                    "strip_left": strip_left,
                    "strip_right": strip_right,
                    "bot_y": bot_y,
                    "hdr_band": hdr_band,
                    "atoms": atoms,
                }
            )
    return strips


def extract_dwg_floor_charts(
    sheet: FlattenedDwgSheet,
    page_number: int,
    default_elevators: Sequence[str],
    sheet_category: str = "",
    sub_views: Optional[Sequence[str]] = None,
) -> List[Dict[str, Any]]:
    """Extract dynamic multi-strip Floor Chart schedules with strict LANDING NO left-edge isolation."""
    strips = _locate_floor_chart_strips(sheet, sheet_category=sheet_category, sub_views=sub_views)
    if not strips:
        return []

    default_list = [str(e) for e in default_elevators if str(e).strip()]
    schedules: List[Dict[str, Any]] = []

    for strip_idx, strip in enumerate(strips):
        hdr: DwgTextAtom = strip["hdr"]
        strip_left: float = strip["strip_left"]
        strip_right: float = strip["strip_right"]
        bot_y: float = strip["bot_y"]
        hdr_band: List[DwgTextAtom] = strip["hdr_band"]
        atoms: List[DwgTextAtom] = strip["atoms"]

        floor_no_x = hdr.nx
        mark_hdr = next((a for a in hdr_band if _FLOOR_MARK_RE.search(a.text)), None)
        dist_hdr = next((a for a in hdr_band if _FLOOR_DIST_RE.search(a.text)), None)

        side_a_hdr = next(
            (
                a
                for a in hdr_band
                if a.nx > floor_no_x
                and a.ny >= hdr.ny - 0.02
                and (
                    re.search(r"(?:service\s*floor|served\s*side|side)\s*a\b", a.text, re.I)
                    or a.text.strip().upper() == "A"
                )
            ),
            None,
        )
        side_c_hdr = next(
            (
                a
                for a in hdr_band
                if a.nx > floor_no_x
                and a.ny >= hdr.ny - 0.02
                and (
                    re.search(r"(?:service\s*floor|served\s*side|side)\s*c\b", a.text, re.I)
                    or a.text.strip().upper() == "C"
                )
            ),
            None,
        )

        col_map: Dict[str, float] = {"floor_no": floor_no_x}
        if side_a_hdr is not None:
            col_map["side_a"] = side_a_hdr.nx
        if side_c_hdr is not None:
            col_map["side_c"] = side_c_hdr.nx
        if mark_hdr is not None:
            col_map["floor_mark"] = mark_hdr.nx
        if dist_hdr is not None:
            col_map["floor_dist"] = dist_hdr.nx

        # Find bottom of header row (handle stacked "Floor NO" / "Service Floor A/C").
        hdr_ys = [a.ny for a in [hdr, mark_hdr, dist_hdr, side_a_hdr, side_c_hdr] if a is not None]
        hdr_bottom_y = max(hdr_ys) + 0.004

        # Extract lift scope right above the strip header.
        above_tokens = [
            a
            for a in atoms
            if strip_left <= a.nx < strip_right
            and (hdr.ny - 0.14) <= a.ny < (hdr.ny - 0.005)
        ]
        strip_elevators: List[str] = []
        for a in sorted(above_tokens, key=lambda t: (t.ny, t.nx)):
            for eid in expand_dwg_lift_ranges(a.text):
                if eid not in strip_elevators:
                    strip_elevators.append(eid)
        if not strip_elevators:
            strip_elevators = list(default_list)

        row_candidates = [
            a
            for a in atoms
            if strip_left <= a.nx < strip_right
            and hdr_bottom_y < a.ny < bot_y
            and not _FC_SKIP_ROW_RE.search(a.text)
        ]
        if not row_candidates:
            continue

        # Determine exact Y-pitch from numeric Floor NO tokens.
        fn_ys = sorted(
            {
                round(a.ny, 5)
                for a in row_candidates
                if abs(a.nx - floor_no_x) <= 0.025 and re.fullmatch(r"\d{1,3}", a.text.strip())
            }
        )
        diffs = [b - a for a, b in zip(fn_ys, fn_ys[1:]) if (b - a) > 0.002]
        median_dy = statistics.median(diffs) if diffs else 0.016
        y_cluster_tol = max(0.003, 0.35 * median_dy)

        row_clusters: List[List[DwgTextAtom]] = []
        for atom in sorted(row_candidates, key=lambda a: (a.ny, a.nx)):
            if not row_clusters or abs(atom.ny - row_clusters[-1][0].ny) > y_cluster_tol:
                row_clusters.append([atom])
            else:
                row_clusters[-1].append(atom)

        stops: List[Dict[str, Any]] = []
        for cluster in row_clusters:
            # Skip legend-style rows carrying prose phrases.
            row_joined = " ".join(a.text for a in cluster)
            if _FC_SKIP_ROW_RE.search(row_joined):
                continue

            assigned: Dict[str, List[DwgTextAtom]] = {}
            for atom in cluster:
                col_key = min(col_map.keys(), key=lambda k: abs(col_map[k] - atom.nx))
                # Reject distant stray tokens outside reasonable column slack.
                if abs(col_map[col_key] - atom.nx) > 0.08:
                    continue
                assigned.setdefault(col_key, []).append(atom)

            floor_no_val: Optional[int] = None
            if "floor_no" in assigned:
                raw_fn = sorted(assigned["floor_no"], key=lambda a: a.nx)[0].text.strip()
                if re.fullmatch(r"\d{1,3}", raw_fn):
                    floor_no_val = int(raw_fn)

            floor_mark_val = ""
            if "floor_mark" in assigned:
                floor_mark_val = " ".join(
                    a.text.strip() for a in sorted(assigned["floor_mark"], key=lambda a: a.nx)
                ).strip()

            side_a_val: Optional[str] = None
            if "side_a" in assigned:
                raw_a = sorted(assigned["side_a"], key=lambda a: a.nx)[0].text
                side_a_val = _normalize_service_token(raw_a)

            side_c_val: Optional[str] = None
            if "side_c" in assigned:
                raw_c = sorted(assigned["side_c"], key=lambda a: a.nx)[0].text
                side_c_val = _normalize_service_token(raw_c)

            floor_dist_val: Optional[int] = None
            if "floor_dist" in assigned:
                raw_d = sorted(assigned["floor_dist"], key=lambda a: a.nx)[0].text.strip().replace(",", "")
                m_d = re.fullmatch(r"(\d{3,5})(?:\.0+)?(?:\s*mm)?", raw_d, re.IGNORECASE)
                if m_d:
                    parsed_d = int(m_d.group(1))
                    if 500 <= parsed_d <= 30000:
                        floor_dist_val = parsed_d

            if floor_no_val is None and floor_dist_val is None:
                continue
            if floor_no_val is None and not floor_mark_val:
                continue
            # Ensure we have a valid mark if floor_no exists.
            if not floor_mark_val and floor_no_val is not None:
                floor_mark_val = str(floor_no_val)

            stops.append(
                {
                    "floorNo": floor_no_val,
                    "floorMark": floor_mark_val,
                    "serviceSideA": side_a_val,
                    "serviceSideC": side_c_val,
                    "floorDistanceMm": floor_dist_val,
                    "cumulativeLevelMm": None,
                    "landingDevices": [],
                }
            )

        if len(stops) < 2:
            continue

        # Compute cumulative levels bottom-up regardless of ascending vs descending order.
        numbered = [s["floorNo"] for s in stops if s["floorNo"] is not None]
        is_descending = len(numbered) >= 2 and numbered[0] > numbered[-1]
        ordered = list(reversed(stops)) if is_descending else list(stops)
        running = 0
        for s in ordered:
            s["cumulativeLevelMm"] = running
            dist = s.get("floorDistanceMm")
            if isinstance(dist, (int, float)):
                running += int(round(dist))

        travel_sum = sum(
            int(s["floorDistanceMm"])
            for s in stops
            if isinstance(s.get("floorDistanceMm"), int)
        )

        schedules.append(
            {
                "scheduleId": f"fc_p{page_number}_s{strip_idx}",
                "elevatorIds": strip_elevators,
                "sourcePage": page_number,
                "totalRows": len(stops),
                "travelSumMm": travel_sum,
                "hasSideAColumn": side_a_hdr is not None,
                "hasSideCColumn": side_c_hdr is not None,
                "signalizationSeries": None,
                "fixtureBindings": [],
                "stops": stops,
                "extractionMethod": "NATIVE_TEXT",
                "confidence": 1.0,
            }
        )

    return schedules


def _infer_source_view(
    nx: float,
    ny: float,
    block_path: str,
    caption_atoms: List[Tuple[DwgTextAtom, str]],
) -> Optional[str]:
    low_bp = (block_path or "").lower()
    for needle, tag in _BLOCK_PATH_VIEW_HINTS:
        if needle in low_bp:
            return tag
    best_tag: Optional[str] = None
    best_dist = 0.25
    for atom, tag in caption_atoms:
        dist = math.hypot(atom.nx - nx, atom.ny - ny)
        if dist < best_dist:
            best_dist = dist
            best_tag = tag
    return best_tag


def _parse_dim_pairs(text: str) -> List[Tuple[str, float]]:
    if not text:
        return []
    out: List[Tuple[str, float]] = []
    seen_spans: List[Tuple[int, int]] = []
    for match in _DIM_VAL_CODE_RE.finditer(text):
        try:
            val = float(match.group(1))
        except ValueError:
            continue
        code = match.group(2).upper()
        out.append((code, val))
        seen_spans.append(match.span())
    for match in _DIM_CODE_VAL_RE.finditer(text):
        sp = match.span()
        if any(not (sp[1] <= s[0] or sp[0] >= s[1]) for s in seen_spans):
            continue
        try:
            val = float(match.group(2))
        except ValueError:
            continue
        code = match.group(1).upper()
        out.append((code, val))
    return out


def extract_dwg_dimensions(
    sheet: FlattenedDwgSheet,
    page_number: int,
    default_elevators: Sequence[str],
    sheet_category: str = "",
    sub_views: Optional[Sequence[str]] = None,
) -> List[Dict[str, Any]]:
    """Extract structural dimensions from DIMENSION entities and exploded loose TEXT atoms."""
    dim_bounds = get_dim_bounds()
    dim_meta = get_dim_component_meta()
    default_list = [str(e) for e in default_elevators if str(e).strip()]

    in_frame = [a for a in sheet.text_atoms if a.in_frame and not a.occluded_by_wipeout and a.text.strip()]
    caption_atoms: List[Tuple[DwgTextAtom, str]] = []
    cwt_points: List[Tuple[float, float]] = []
    car_points: List[Tuple[float, float]] = []
    for atom in in_frame:
        low = atom.text.lower()
        for pat, tag in _VIEW_CAPTION_TAGS:
            if pat.search(atom.text):
                caption_atoms.append((atom, tag))
                break
        if re.search(r"\b(?:cwt|counterweight)\b", low):
            cwt_points.append((atom.nx, atom.ny))
        if re.search(r"\b(?:car\s+dbg|\bbb\b|car\s+width)\b", low):
            car_points.append((atom.nx, atom.ny))

    raw_hits: List[Dict[str, Any]] = []
    covered_dim_points: List[Tuple[float, float]] = []

    def _within_bounds(code: str, value: float) -> bool:
        bounds = dim_bounds.get(code)
        if not bounds:
            return False
        lo, hi = bounds
        if value < lo:
            return False
        if hi is not None and value > hi:
            return False
        return True

    def _record_hit(
        code: str,
        value: float,
        raw_text: str,
        nx: float,
        ny: float,
        block_path: str,
        rect: Tuple[float, float, float, float],
    ) -> None:
        if not _within_bounds(code, value):
            return
        source_view = _infer_source_view(nx, ny, block_path, caption_atoms)
        raw_hits.append(
            {
                "code": code,
                "value": value,
                "rawText": raw_text.strip(),
                "nx": nx,
                "ny": ny,
                "rect": rect,
                "sourceView": source_view,
            }
        )

    for dim in sheet.dimensions:
        covered_dim_points.append((dim.nx, dim.ny))
        text = (dim.display_text or "").strip()
        if not text:
            continue
        pad = 0.015
        rect = (
            round(_clamp01(dim.nx - pad), 4),
            round(_clamp01(dim.ny - pad), 4),
            round(_clamp01(dim.nx + pad), 4),
            round(_clamp01(dim.ny + pad), 4),
        )
        for code, val in _parse_dim_pairs(text):
            _record_hit(code, val, text, dim.nx, dim.ny, dim.block_path, rect)

    # Exploded dimension fallback from loose in-frame TEXT/MTEXT atoms.
    for atom in in_frame:
        if any(math.hypot(atom.nx - dx, atom.ny - dy) <= 0.02 for dx, dy in covered_dim_points):
            continue
        pairs = _parse_dim_pairs(atom.text)
        if not pairs:
            continue
        rect = _atom_rect(atom)
        for code, val in pairs:
            _record_hit(code, val, atom.text, atom.nx, atom.ny, atom.block_path, rect)

    # Disambiguate DBG -> car_dbg vs cwt_dbg using proximity and physical invariant car_dbg > cwt_dbg.
    dbg_hits = [h for h in raw_hits if h["code"] == "DBG"]
    distinct_dbg_vals = sorted({h["value"] for h in dbg_hits})
    for hit in dbg_hits:
        min_cwt = min((math.hypot(hit["nx"] - x, hit["ny"] - y) for x, y in cwt_points), default=99.0)
        min_car = min((math.hypot(hit["nx"] - x, hit["ny"] - y) for x, y in car_points), default=99.0)
        if min_cwt <= 0.12 and min_cwt < min_car:
            hit["canonKey"] = "cwt_dbg"
            hit["needsVerif"] = False
        elif min_car <= 0.12 and min_car < min_cwt:
            hit["canonKey"] = "car_dbg"
            hit["needsVerif"] = False
        elif len(distinct_dbg_vals) >= 2:
            if hit["value"] == distinct_dbg_vals[-1]:
                hit["canonKey"] = "car_dbg"
            else:
                hit["canonKey"] = "cwt_dbg"
            hit["needsVerif"] = False
        else:
            hit["canonKey"] = "guide_rail_dbg"
            hit["needsVerif"] = True

    dedup: Set[Tuple[str, float, float, float]] = set()
    results: List[Dict[str, Any]] = []
    for hit in raw_hits:
        code = hit["code"]
        canon_key = hit.get("canonKey") or _DIM_KEY_MAP.get(code)
        if not canon_key:
            continue
        dedup_key = (canon_key, float(hit["value"]), round(hit["nx"], 2), round(hit["ny"], 2))
        if dedup_key in dedup:
            continue
        dedup.add(dedup_key)

        param_name, component = dim_meta.get(canon_key, (code, "Dimensions"))
        results.append(
            {
                "parameterName": param_name,
                "canonicalKey": canon_key,
                "component": component,
                "elevatorScope": list(default_list),
                "rawValue": hit["rawText"],
                "numericValue": float(hit["value"]),
                "unit": "mm",
                "sourcePage": page_number,
                "sourceRegion": "DIMENSION_CALLOUT",
                "extractionMethod": "NATIVE_TEXT",
                "confidence": 1.0,
                "rectNorm": list(hit["rect"]),
                "verificationStatus": "NEEDS_VERIFICATION" if hit.get("needsVerif") else "VERIFIED",
                "sourceView": hit["sourceView"],
            }
        )

    return results


def _slugify_item_label(label: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "_", label.lower()).strip("_")
    return slug[:36] or "item"


def _match_desc_item_key(
    num_str: str,
    label: str,
    matchers: List[Tuple[str, str, str]],
) -> Tuple[str, str]:
    probe = f"{num_str} {label}".strip()
    for key, canon_label, pattern in matchers:
        try:
            if re.search(pattern, probe, re.IGNORECASE):
                return (key, canon_label)
        except re.error:
            continue
    return (f"item_{num_str.replace('.', '_')}_{_slugify_item_label(label)}", f"{num_str} {label}".strip())


def extract_dwg_msl_and_landing(
    sheet: FlattenedDwgSheet,
    page_number: int,
    default_elevators: Sequence[str],
    sheet_category: str = "",
    sub_views: Optional[Sequence[str]] = None,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """Extract M/S/L DESCRIPTION OF ITEMS tables, geometric COP position, and landing equipment inventory."""
    default_list = [str(e) for e in default_elevators if str(e).strip()]
    in_frame = [a for a in sheet.text_atoms if a.in_frame and not a.occluded_by_wipeout and a.text.strip()]
    matchers = get_desc_item_matchers()
    spec_params: List[Dict[str, Any]] = []

    # 1. DESCRIPTION OF ITEMS table parsing.
    desc_hdrs = [a for a in in_frame if _DESC_HDR_RE.search(a.text)]
    if desc_hdrs:
        hdr = sorted(desc_hdrs, key=lambda a: (a.ny, a.nx))[0]
        max_desc_x = min(1.0, hdr.nx + 0.42)
        for atom in in_frame:
            if atom.nx > hdr.nx + 0.22 and any(pat.search(atom.text) for pat, _ in _VIEW_CAPTION_TAGS):
                max_desc_x = min(max_desc_x, atom.nx - 0.01)
        item_atoms = [
            a
            for a in in_frame
            if a.ny > hdr.ny + 0.004
            and a.nx >= max(0.0, hdr.nx - 0.12)
            and a.nx <= max_desc_x
            and not any(pat.search(a.text) for pat, _ in _VIEW_CAPTION_TAGS)
        ]
        # Determine Y rows.
        rows: List[List[DwgTextAtom]] = []
        for atom in sorted(item_atoms, key=lambda a: (a.ny, a.nx)):
            if _DESC_STOP_RE.search(atom.text):
                break
            if not rows or abs(atom.ny - rows[-1][0].ny) > 0.012:
                rows.append([atom])
            else:
                rows[-1].append(atom)

        for row in rows:
            row_sorted = sorted(row, key=lambda a: a.nx)
            first_text = row_sorted[0].text.strip()
            m_num = _DESC_NUM_RE.match(first_text)
            if m_num:
                num_str = m_num.group(1)
                rest_first = m_num.group(2).strip()
                if len(row_sorted) >= 2:
                    label = rest_first
                    value = " ".join(a.text.strip() for a in row_sorted[1:]).strip()
                else:
                    parts = re.split(r"\s*[:\-]\s*|\s{2,}", rest_first, maxsplit=1)
                    if len(parts) == 2:
                        label, value = parts[0].strip(), parts[1].strip()
                    else:
                        continue
            elif re.fullmatch(r"\d+(?:\.\d+)?", first_text) and len(row_sorted) >= 3:
                num_str = first_text
                label = row_sorted[1].text.strip()
                value = " ".join(a.text.strip() for a in row_sorted[2:]).strip()
            else:
                continue

            if not label or not value:
                continue
            canon_key, param_name = _match_desc_item_key(num_str, label, matchers)
            rect = (
                round(_clamp01(min(a.nx for a in row_sorted)), 4),
                round(_clamp01(min(_atom_rect(a)[1] for a in row_sorted)), 4),
                round(_clamp01(max(_atom_rect(a)[2] for a in row_sorted)), 4),
                round(_clamp01(max(_atom_rect(a)[3] for a in row_sorted)), 4),
            )
            spec_params.append(
                {
                    "parameterName": param_name,
                    "canonicalKey": canon_key,
                    "component": "Description of Items",
                    "elevatorScope": list(default_list),
                    "rawValue": value,
                    "numericValue": None,
                    "unit": None,
                    "sourcePage": page_number,
                    "sourceRegion": "SPEC_TABLE",
                    "extractionMethod": "NATIVE_TEXT",
                    "confidence": 1.0,
                    "rectNorm": list(rect),
                    "verificationStatus": "VERIFIED",
                    "sourceView": "CAR_INTERIOR_ITEMS"
                    if "CAR_INTERIOR_ITEMS" in set(sub_views or []) or sheet_category == "CAR_INTERIOR_DRAWING"
                    else "COP_PANEL_VIEW",
                }
            )

    # 2. Geometric COP Position relative to car plan center.
    sub_view_set = set(sub_views or [])
    if (
        sheet_category in ("CAR_INTERIOR_DRAWING", "COP_DRAWING", "I_SHEET")
        or "CAR_SHAFT_PLAN" in sub_view_set
        or "COP_PANEL_VIEW" in sub_view_set
    ):
        cop_atoms = [
            a
            for a in in_frame
            if re.fullmatch(r"cop(?:\s*position)?", a.text.strip(), re.I)
            or re.search(r"\bcop\s*pos", a.text, re.I)
        ]
        if cop_atoms and len(sheet.lines) >= 4:
            # Estimate car plan horizontal center from frame-clipped line midpoints inside car plan region.
            xs = [(seg.nx0 + seg.nx1) * 0.5 for seg in sheet.lines if 0.05 <= seg.nx0 <= 0.95]
            if xs:
                car_cx = sum(xs) / len(xs)
                car_span = max(0.1, max(xs) - min(xs))
                cop = cop_atoms[0]
                offset = (cop.nx - car_cx) / car_span
                if abs(offset) <= 0.12:
                    pos = "Center"
                elif offset < 0:
                    pos = "Left"
                else:
                    pos = "Right"
                spec_params.append(
                    {
                        "parameterName": "COP Position",
                        "canonicalKey": "cop_wall_position",
                        "component": "COP Panel",
                        "elevatorScope": list(default_list),
                        "rawValue": pos,
                        "numericValue": None,
                        "unit": None,
                        "sourcePage": page_number,
                        "sourceRegion": "DIMENSION_CALLOUT",
                        "extractionMethod": "NATIVE_TEXT",
                        "confidence": 0.9,
                        "rectNorm": list(_atom_rect(cop)),
                        "verificationStatus": "NEEDS_VERIFICATION",
                        "sourceView": "COP_PANEL_VIEW" if "COP_PANEL_VIEW" in sub_view_set else "CAR_SHAFT_PLAN",
                    }
                )

    # 3. Landing equipment inventory (exact text tags + KDS11_*/KDS22_* INSERT blocks).
    family_counts: Dict[str, int] = {}
    family_codes: Dict[str, Set[str]] = {}

    for atom in in_frame:
        for match in _LANDING_TAG_RE.finditer(atom.text):
            family = match.group(1).upper()
            code = match.group(0).strip().upper()
            family_counts[family] = family_counts.get(family, 0) + 1
            family_codes.setdefault(family, set()).add(code)

    for ins in sheet.insert_blocks:
        name_up = ins.name.upper()
        if name_up.startswith("KDS11"):
            family_counts["LCS"] = family_counts.get("LCS", 0) + 1
            family_codes.setdefault("LCS", set()).add(ins.name)
        elif name_up.startswith("KDS22"):
            family_counts["HLI"] = family_counts.get("HLI", 0) + 1
            family_codes.setdefault("HLI", set()).add(ins.name)

    landing_inventory: List[Dict[str, Any]] = [
        {
            "deviceFamily": family,
            "count": count,
            "codes": sorted(family_codes.get(family, set())),
            "elevatorScope": list(default_list),
            "sourcePage": page_number,
        }
        for family, count in sorted(family_counts.items())
        if count > 0
    ]

    return (spec_params, landing_inventory)


def get_excluded_rects_for_notes(
    sheet: FlattenedDwgSheet,
    sheet_category: str = "",
    sub_views: Optional[Sequence[str]] = None,
) -> List[Tuple[float, float, float, float]]:
    """Return normalized bounding boxes of spec tables and floor charts to exclude from free-text notes."""
    rects: List[Tuple[float, float, float, float]] = []
    spec_region = _locate_spec_table_region(sheet, sheet_category=sheet_category, sub_views=sub_views)
    if spec_region is not None:
        rects.append(spec_region["bbox"])
    for strip in _locate_floor_chart_strips(sheet, sheet_category=sheet_category, sub_views=sub_views):
        hdr: DwgTextAtom = strip["hdr"]
        rects.append(
            (
                round(_clamp01(strip["strip_left"]), 4),
                round(_clamp01(hdr.ny - 0.05), 4),
                round(_clamp01(strip["strip_right"]), 4),
                round(_clamp01(strip["bot_y"]), 4),
            )
        )
    return rects
