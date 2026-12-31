from __future__ import annotations

from dataclasses import replace
import math
import re
import statistics
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

from dwg.discovery import _build_confirmed_resolver, expand_dwg_lift_ranges
from dwg.flattener import DwgDimensionAtom, DwgTextAtom, FlattenedDwgSheet
from pdf_utils import canonicalize_lift_display, lift_canonical_key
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

_OUT_OF_SCOPE_LABEL_RE = re.compile(
    r"\b(?:headroom|pit\s*depth|clearance|refuge)\b",
    re.IGNORECASE,
)

_NUM_UNIT_RE = re.compile(
    r"([+-]?(?:\d{1,3}(?:,\d{3})+|\d{1,3}(?:[ \u00a0]\d{3})+|\d+))(?:\.(\d+))?"
    r"(?:\s*(m/s\s*\^?\s*2|m/s²|m/sec|mps|m/s|m/min|mm|kg|kN|m\s*\^?\s*2|m²|m|deg|°|%)(?![A-Za-z]))?",
    re.IGNORECASE,
)

_DIM_NUMBER_PATTERN = r"(?:\d{1,3}(?:,\d{3})+|\d{2,6})(?:\.\d+)?"
_DIM_CODES_NO_E = r"TRAVEL(?:\s+HEIGHT)?|TH|SH|PH|CH|HT|BB|DD|WW|WD|LL|HH|LR|HR|DBG"
_DIM_VAL_CODE_RE = re.compile(
    rf"(?<![A-Za-z0-9/])({_DIM_NUMBER_PATTERN})\s*(?:mm\s*|=\s*)?({_DIM_CODES_NO_E})(?![A-Za-z0-9])",
    re.IGNORECASE,
)
_DIM_E_VAL_CODE_RE = re.compile(
    rf"(?<![A-Za-z0-9/])({_DIM_NUMBER_PATTERN})(?:\s+|\s*mm\s*|\s*=\s*)(E)(?![A-Za-z0-9])",
    re.IGNORECASE,
)
_DIM_CODE_VAL_RE = re.compile(
    rf"(?<![A-Za-z0-9\-_])({_DIM_CODES_NO_E})\s*[:=\-]?\s*({_DIM_NUMBER_PATTERN})(?:\s*mm)?(?![A-Za-z0-9/])",
    re.IGNORECASE,
)
_DIM_E_CODE_VAL_RE = re.compile(
    rf"(?<!\S)(E)\s*[:=\-]?\s*({_DIM_NUMBER_PATTERN})(?:\s*mm)?(?![A-Za-z0-9/])",
    re.IGNORECASE,
)

_FLOOR_NO_RE = re.compile(r"\b(?:fl[o0]{2}r|stop|level|fl\.?)\s*n[o0]\b", re.IGNORECASE)
_FLOOR_MARK_RE = re.compile(r"fl[o0]{2}r\s*m[ao]rk", re.IGNORECASE)
_FLOOR_DIST_RE = re.compile(
    r"fl[o0]{2}r\s*d[il]st|interfloor|floor\s*height|floor\s*to\s*floor|f\.?f\.?h\.?|f-f|level\s*diff",
    re.IGNORECASE,
)
_FC_SKIP_ROW_RE = re.compile(
    r"(?:main\s*floor|served\s*floor|non[- ]?served|emergency\s*floor|abbreviations|"
    r"floor\s*n[o0]\b|floor\s*m[ao]rk|floor\s*d[il]st|service\s*floor|landing\s*n[o0]\b|"
    r"side\s*[ac]\s*served|legend\b|remarks?\b|note\s*:|total\b)",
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

_LANDING_TAG_RE = re.compile(
    r"\b(LCS|HLI|LCI|LOP|FRD|FRM)(?:[-_.][A-Z0-9]{1,6}|[0-9]{1,5}|\s+[0-9]{1,5})?"
    r"(?![A-Za-z0-9])(?!\s+[A-Za-z])(?!\s+[0-9]{1,5}\s+[A-Za-z])",
    re.IGNORECASE,
)
_DESC_HDR_RE = re.compile(r"description\s+of\s+items?", re.IGNORECASE)
_DESC_STOP_RE = re.compile(
    r"(?:abbreviations|important\s+information|electrical\s+req|note\s*:|scale\s*1\s*:|copyright|kone\s+corporation|drawing\s+title)",
    re.IGNORECASE,
)
_DESC_NUM_RE = re.compile(r"^(\d{1,2}(?:\.\d{1,2})?)\s+(.+)$")
_DESC_UNIT_START_RE = re.compile(
    r"^(?:mm|cm|m|kg|kn|m/s\S*|m[²2]|deg|°|%)(?:\b|$)", re.IGNORECASE
)
_DESC_DATE_RE = re.compile(r"^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}\b")
_LEGEND_HEADER_RE = re.compile(
    r"^\s*(?:legend|abbreviations?|symbols?|notes?|key)\s*:?\s*$", re.IGNORECASE
)
_NON_DIM_TEXT_RE = re.compile(
    r"\b(?:refuge\s+space|trap\s+door|hole\s+provision|pit\s+light)\b",
    re.IGNORECASE,
)
_LANDING_TAG_DEF_RE = re.compile(
    r"^\s*(?:LCS|HLI|LCI|LOP|FRD|FRM)\s*[-–:=]\s*\S", re.IGNORECASE
)
_LANDING_PRECEDE_NOISE_RE = re.compile(
    r"\b(?:AND|FOR|OF|WITH|WITHOUT|NO|DELETE|REMOVE|OMIT|PROVISION|SWITCH|STATION)\s+$",
    re.IGNORECASE,
)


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
    int_part = re.sub(r"[,\s\u00a0]", "", match.group(1))
    frac_part = match.group(2)
    try:
        value = float(f"{int_part}.{frac_part}" if frac_part is not None else int_part)
    except ValueError:
        return (None, None)
    raw_unit = match.group(3)
    if raw_unit is None:
        return (value, None)
    norm = re.sub(r"\s+", "", raw_unit.strip())
    low = norm.lower().replace("^", "")
    if low == "m/s2":
        return (value, "m/s²")
    if low == "m2":
        return (value, "m²")
    if low == "kn":
        return (value, "kN")
    if low in ("m/sec", "mps"):
        return (value, "m/s")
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


def _is_title_block_atom(atom: DwgTextAtom) -> bool:
    return atom.nx >= 0.72 and atom.ny >= 0.72


def _compute_legend_zones(
    in_frame: Sequence[DwgTextAtom],
) -> List[Tuple[float, float, float, float, int]]:
    zones: List[Tuple[float, float, float, float, int]] = []
    for hdr in in_frame:
        htxt = " ".join(hdr.text.split()).strip()
        if not _LEGEND_HEADER_RE.match(htxt):
            continue
        hx0, _, hx1, _ = _atom_rect(hdr)
        zones.append(
            (hx0 - 0.03, hdr.ny - 0.015, min(1.0, hx1 + 0.28), hdr.ny + 0.32, id(hdr))
        )
    return zones


def _is_legend_or_note_atom(
    atom: DwgTextAtom,
    in_frame: Sequence[DwgTextAtom],
    legend_zones: Optional[Sequence[Tuple[float, float, float, float, int]]] = None,
) -> bool:
    text = " ".join(atom.text.split()).strip()
    if not text:
        return True
    if len(text) > 48:
        return True
    if _LEGEND_HEADER_RE.match(text):
        return True
    zones = legend_zones if legend_zones is not None else _compute_legend_zones(in_frame)
    atom_id = id(atom)
    for zx0, zy0, zx1, zy1, hdr_id in zones:
        if hdr_id == atom_id:
            continue
        if zy0 <= atom.ny <= zy1 and zx0 <= atom.nx <= zx1:
            return True
    return False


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
            if len(low) > 38 or "point of" in low:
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
    visible_in_frame = [a for a in in_frame if not a.occluded_by_wipeout]
    if not in_frame or not visible_in_frame:
        return None
    triggered = (
        sheet_category == "G_SHEET"
        or "TECH_SPEC_TABLE" in sub_view_set
        or any(
            "technical specification" in a.text.lower() for a in visible_in_frame
        )
    )
    if not triggered:
        return None

    anchors = [
        a
        for a in visible_in_frame
        if _ANCHOR_SPEC_RE.search(a.text)
        and a.nx <= 0.75
        and not _is_title_block_atom(a)
    ]
    if not anchors:
        return None

    x_clusters = _cluster_1d([a.nx for a in anchors], gap=0.05)
    if not x_clusters:
        return None
    label_anchor_x = x_clusters[0]
    label_anchors = [a for a in anchors if abs(a.nx - label_anchor_x) <= 0.055]
    if not label_anchors:
        return None
    label_x0 = max(0.0, min(a.nx for a in label_anchors) - 0.015)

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

    label_ys = sorted({round(a.ny, 4) for a in label_anchors})
    diffs = [b - a for a, b in zip(label_ys, label_ys[1:]) if (b - a) > 0.004]
    median_dy = statistics.median(diffs) if diffs else 0.014
    row_tol = max(0.005, min(0.024, 0.45 * median_dy))

    # Determine right-edge max_x BEFORE any builder notes / electrical schematic column.
    max_x = 0.98
    builder_hdrs = [
        a
        for a in visible_in_frame
        if a.nx >= label_anchor_x + 0.18
        and (hdr_y - 0.05) <= a.ny <= (hdr_y + 0.30)
        and _BUILDER_STOP_RE.search(a.text)
    ]
    if builder_hdrs:
        max_x = min(max_x, min(a.nx for a in builder_hdrs) - 0.008)

    # Collect candidate value atoms to estimate where value columns start (strictly left of max_x).
    hdr_val_candidates = [
        a
        for a in visible_in_frame
        if abs(a.ny - hdr_y) <= row_tol
        and (label_anchor_x + 0.04) <= a.nx < max_x
    ]
    col_probe = list(hdr_val_candidates)
    if not col_probe:
        sample_y_lo = hdr_y - row_tol
        sample_y_hi = max(a.ny for a in label_anchors) + row_tol
        col_probe = [
            a
            for a in visible_in_frame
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
    # Recompute label-column atoms using all matching spec labels for adaptive Y-pitch.
    label_col_atoms = sorted(
        [
            a
            for a in visible_in_frame
            if label_x0 <= a.nx < label_x1 and a.ny >= hdr_y - row_tol
        ],
        key=lambda a: (a.ny, a.nx),
    )
    spec_label_ys = sorted(
        {
            round(a.ny, 4)
            for a in label_col_atoms
            if _match_g_spec_key(a.text.strip(), rules)
        }
    )
    spec_diffs = [
        b - a for a, b in zip(spec_label_ys, spec_label_ys[1:]) if (b - a) > 0.004
    ]
    if spec_diffs:
        median_dy = statistics.median(spec_diffs)
        row_tol = max(0.005, min(0.024, 0.45 * median_dy))
        label_col_atoms = sorted(
            [
                a
                for a in visible_in_frame
                if label_x0 <= a.nx < label_x1 and a.ny >= hdr_y - row_tol
            ],
            key=lambda a: (a.ny, a.nx),
        )

    stop_y = 0.98
    safety_row_ys = [
        a.ny
        for a in label_col_atoms
        if _match_g_spec_key(a.text.strip(), rules) == "safety_code"
    ]
    scan_atoms = sorted(
        [
            a
            for a in visible_in_frame
            if label_x0 <= a.nx <= label_x1 + 0.08 and a.ny > hdr_y + row_tol * 0.5
        ],
        key=lambda a: (a.ny, a.nx),
    )
    for atom in scan_atoms:
        if any(abs(atom.ny - sy) <= row_tol * 1.25 for sy in safety_row_ys):
            continue
        txt = atom.text.strip()
        if _SPEC_STOP_SECTION_RE.search(txt):
            stop_y = atom.ny - row_tol * 0.5
            break

    matched_label_ys = [
        a.ny
        for a in label_col_atoms
        if a.ny <= stop_y and _match_g_spec_key(a.text.strip(), rules)
    ]
    last_spec_row_y = max(matched_label_ys) if matched_label_ys else hdr_y
    tight_y1 = min(stop_y, last_spec_row_y + row_tol * 1.5)
    col_half_pad = (
        (col_centers[-1] - col_centers[-2]) * 0.5
        if len(col_centers) >= 2
        else 0.08
    )
    tight_x1 = min(max_x, col_centers[-1] + col_half_pad)

    bbox = (
        round(_clamp01(label_x0), 4),
        round(_clamp01(hdr_y - row_tol * 1.5), 4),
        round(_clamp01(tight_x1), 4),
        round(_clamp01(tight_y1), 4),
    )
    return {
        "in_frame": in_frame,
        "label_x0": label_x0,
        "label_x1": label_x1,
        "max_x": max_x,
        "hdr_y": hdr_y,
        "stop_y": stop_y,
        "row_tol": row_tol,
        "median_dy": median_dy,
        "col_centers": col_centers,
        "label_col_atoms": label_col_atoms,
        "bbox": bbox,
    }


def _resolve_extracted_elevator_scope(
    raw_ids: Sequence[str],
    default_list: Sequence[str],
    confirmed_roster: Optional[Sequence[Dict[str, Any]]] = None,
    is_single_scope: bool = False,
) -> List[str]:
    clean_defaults = [canonicalize_lift_display(str(e)) for e in default_list if str(e).strip()]
    clean_defaults = [e for e in clean_defaults if e]
    default_set = set(clean_defaults)

    default_by_compact: Dict[str, List[str]] = {}
    default_by_core: Dict[str, List[str]] = {}
    for did in clean_defaults:
        info = lift_canonical_key(did)
        if info["compactKey"]:
            default_by_compact.setdefault(info["compactKey"], []).append(did)
        if info["coreKey"]:
            default_by_core.setdefault(info["coreKey"], []).append(did)

    resolve_confirmed = None
    if confirmed_roster:
        _, resolve_confirmed = _build_confirmed_resolver(confirmed_roster)

    resolved: List[str] = []
    for raw in raw_ids:
        raw_str = str(raw).strip()
        if not raw_str:
            continue
        mapped: Optional[str] = None
        if resolve_confirmed is not None:
            mapped = resolve_confirmed(raw_str)
        if mapped is None and clean_defaults:
            canon = canonicalize_lift_display(raw_str)
            if canon in default_set:
                mapped = canon
            else:
                info = lift_canonical_key(canon)
                c_matches = default_by_compact.get(info["compactKey"], [])
                core_matches = default_by_core.get(info["coreKey"], [])
                if len(c_matches) == 1:
                    mapped = c_matches[0]
                elif len(core_matches) == 1:
                    mapped = core_matches[0]
        if mapped is None:
            if not clean_defaults:
                canon = canonicalize_lift_display(raw_str) or raw_str
                if canon not in resolved:
                    resolved.append(canon)
            continue
        if mapped not in resolved:
            resolved.append(mapped)

    if is_single_scope and clean_defaults:
        if not resolved or not any(r in default_set for r in resolved):
            return list(clean_defaults)
    elif not resolved and clean_defaults:
        return list(clean_defaults)

    return resolved


def extract_dwg_spec_table(
    sheet: FlattenedDwgSheet,
    page_number: int,
    default_elevators: Sequence[str],
    sheet_category: str = "",
    sub_views: Optional[Sequence[str]] = None,
    confirmed_roster: Optional[Sequence[Dict[str, Any]]] = None,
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
    median_dy: float = float(region.get("median_dy") or 0.014)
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
    col_ambiguous: Dict[int, bool] = {}
    hdr_vals = [
        a
        for a in in_frame
        if not a.occluded_by_wipeout
        and abs(a.ny - hdr_y) <= row_tol
        and label_x1 <= a.nx < max_x
    ]
    for atom in sorted(hdr_vals, key=lambda a: (a.nx, a.ny)):
        ci = _nearest_col(atom.nx)
        expanded = expand_dwg_lift_ranges(atom.text, trusted_slot=True)
        for eid in expanded:
            if eid not in col_elevators[ci]:
                col_elevators[ci].append(eid)

    # Also check header band immediately above Equipment Number row (e.g.,
    # "TECHNICAL SPECIFICATION FOR ELEVATOR" row holding L1, L2, L3, L4).
    if any(not ids for ids in col_elevators):
        above_hdr_vals = [
            a
            for a in in_frame
            if not a.occluded_by_wipeout
            and (hdr_y - 2.5 * median_dy) <= a.ny < (hdr_y - row_tol)
            and label_x1 <= a.nx < max_x
        ]
        for atom in sorted(above_hdr_vals, key=lambda a: (a.nx, a.ny)):
            ci = _nearest_col(atom.nx)
            if col_elevators[ci]:
                continue
            expanded = expand_dwg_lift_ranges(atom.text, trusted_slot=True)
            for eid in expanded:
                if eid not in col_elevators[ci]:
                    col_elevators[ci].append(eid)

    default_list = [str(e) for e in default_elevators if str(e).strip()]
    initial_claimed = [set(ids) for ids in col_elevators]
    for ci in range(len(col_centers)):
        if col_elevators[ci]:
            continue
        claimed = {
            eid
            for other_ci, ids in enumerate(initial_claimed)
            if other_ci != ci
            for eid in ids
        }
        remaining = [e for e in default_list if e not in claimed]
        if len(col_centers) == len(default_list) and default_list:
            preferred = default_list[ci]
            if preferred not in claimed:
                col_elevators[ci] = [preferred]
                initial_claimed[ci].add(preferred)
            elif remaining:
                col_elevators[ci] = [remaining[0]]
                initial_claimed[ci].add(remaining[0])
        elif remaining:
            col_elevators[ci] = list(remaining)
            if len(col_centers) > 1:
                col_ambiguous[ci] = True

    is_single_col = len(col_centers) == 1
    for ci in range(len(col_centers)):
        col_elevators[ci] = _resolve_extracted_elevator_scope(
            col_elevators[ci],
            default_list,
            confirmed_roster=confirmed_roster,
            is_single_scope=is_single_col,
        )

    def _is_complete_unit_value(text: str) -> bool:
        match = _NUM_UNIT_RE.fullmatch(text.strip())
        return bool(match and match.group(3))

    def _cell_candidates(atoms: List[DwgTextAtom]) -> List[str]:
        if not atoms:
            return []
        ordered = sorted(atoms, key=lambda a: (round(a.ny, 4), a.nx))
        line_groups: List[List[DwgTextAtom]] = []
        for atom in ordered:
            if (
                not line_groups
                or abs(atom.ny - line_groups[-1][0].ny) > row_tol * 0.45
            ):
                line_groups.append([atom])
            else:
                line_groups[-1].append(atom)
        candidates: List[str] = []
        for line in line_groups:
            line_sorted = sorted(line, key=lambda a: a.nx)
            chunks: List[str] = []
            current: List[str] = []
            current_single_complete = False
            for atom in line_sorted:
                piece = atom.text.replace("\n", " ").strip()
                if not piece:
                    continue
                complete = _is_complete_unit_value(piece)
                if current and current_single_complete and complete:
                    chunks.append(" ".join(current).strip())
                    current = [piece]
                    current_single_complete = True
                else:
                    if not current:
                        current = [piece]
                        current_single_complete = complete
                    else:
                        current.append(piece)
                        current_single_complete = False
            if current:
                joined = " ".join(current).strip()
                if joined:
                    chunks.append(joined)
            for chunk in chunks:
                if chunk and chunk not in candidates:
                    candidates.append(chunk)
        return candidates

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
    seen_entries: Set[Tuple[str, Tuple[str, ...], int]] = set()
    for group in row_labels:
        group_sorted = sorted(group, key=lambda a: a.nx)
        row_label = " ".join(a.text.replace("\n", " ").strip() for a in group_sorted).strip()
        if not row_label or len(row_label) > 65 or re.match(r"^\d+\.", row_label):
            continue
        if _OUT_OF_SCOPE_LABEL_RE.search(row_label):
            continue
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
            visible_atoms = [a for a in cell_sorted if not a.occluded_by_wipeout]
            occluded_atoms = [a for a in cell_sorted if a.occluded_by_wipeout]
            primary_atoms = visible_atoms if visible_atoms else occluded_atoms
            primary_candidates = _cell_candidates(primary_atoms)
            if not primary_candidates:
                continue
            occluded_candidates = (
                _cell_candidates(occluded_atoms)
                if (visible_atoms and occluded_atoms)
                else []
            )

            raw_val = (
                primary_candidates[0]
                if canon_key != "equipment_number"
                else " ".join(primary_candidates)
            )
            alternate_values: List[str] = []
            needs_verif = False
            verif_notes: List[str] = []
            if visible_atoms and occluded_atoms:
                needs_verif = True
                for value in occluded_candidates:
                    if value != raw_val and value not in primary_candidates and value not in alternate_values:
                        alternate_values.append(value)
                verif_notes.append("Cell text is occluded by a WIPEOUT entity.")
            elif occluded_atoms and not visible_atoms:
                needs_verif = True
                verif_notes.append("Cell text is occluded by a WIPEOUT entity.")
            if canon_key != "equipment_number" and len(primary_candidates) > 1:
                needs_verif = True
                for value in primary_candidates[1:]:
                    if value not in alternate_values:
                        alternate_values.append(value)
                verif_notes.append("Multiple distinct values detected in the same cell.")
            if col_ambiguous.get(ci):
                needs_verif = True
                verif_notes.append(
                    "Ambiguous multi-column G-sheet header scope; verify column-to-lift assignment"
                )

            num_val, unit = _parse_num_unit(raw_val)
            if canon_key in ("equipment_number", "safety_code", "kone_product_type", "floors_stops"):
                num_val = None if canon_key != "floors_stops" else num_val
                if canon_key in ("equipment_number", "safety_code", "kone_product_type"):
                    unit = None
            elif not _is_valid_g_spec_value(canon_key, row_label, raw_val, num_val, unit, bounds_map):
                continue

            dedupe_key = (
                canon_key,
                tuple(col_elevators[ci]),
                ci if col_ambiguous.get(ci) else -1,
            )
            if dedupe_key in seen_entries:
                continue
            seen_entries.add(dedupe_key)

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


_STACK_NO_RE = re.compile(r"n[o0]\.?", re.IGNORECASE)
_STACK_MARK_RE = re.compile(r"mark", re.IGNORECASE)
_STACK_DIST_RE = re.compile(r"(?:dist(?:ance)?|height)", re.IGNORECASE)


def _find_stacked_lower_header(
    atoms: Sequence[DwgTextAtom],
    hdr: DwgTextAtom,
    strip_left: float,
    strip_right: float,
    lower_re: re.Pattern[str],
    row_limit_y: Optional[float] = None,
) -> Optional[DwgTextAtom]:
    candidates = [
        a
        for a in atoms
        if strip_left <= a.nx < strip_right
        and abs(a.nx - hdr.nx) <= 0.03
        and 0.0 < (a.ny - hdr.ny) <= 0.045
        and lower_re.fullmatch(a.text.strip())
        and (row_limit_y is None or a.ny < row_limit_y - 0.002)
    ]
    if not candidates:
        return None
    return min(candidates, key=lambda a: a.ny)


def _find_stacked_floor_pair(
    atoms: Sequence[DwgTextAtom],
    hdr_ny: float,
    strip_left: float,
    strip_right: float,
    lower_re: re.Pattern[str],
    row_limit_y: Optional[float] = None,
) -> Optional[DwgTextAtom]:
    lowers = [
        a
        for a in atoms
        if strip_left <= a.nx < strip_right
        and 0.0 < (a.ny - hdr_ny) <= 0.045
        and lower_re.fullmatch(a.text.strip())
        and (row_limit_y is None or a.ny < row_limit_y - 0.002)
    ]
    for low in sorted(lowers, key=lambda a: (a.ny, a.nx)):
        has_floor_above = any(
            strip_left <= up.nx < strip_right
            and re.fullmatch(r"fl[o0]{2}rs?", up.text.strip(), re.IGNORECASE)
            and abs(up.nx - low.nx) <= 0.03
            and abs(up.ny - hdr_ny) <= 0.03
            for up in atoms
        )
        if has_floor_above:
            return low
    return None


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
    has_mark_or_dist = any(
        _FLOOR_MARK_RE.search(a.text)
        or _FLOOR_DIST_RE.search(a.text)
        or re.fullmatch(r"(?:floor|mark|dist(?:ance)?)", a.text.strip(), re.I)
        for a in atoms
    )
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

            numeric_rows = [
                a.ny
                for a in atoms
                if strip_left <= a.nx < strip_right
                and abs(a.nx - hdr.nx) <= 0.025
                and a.ny > hdr.ny + 0.001
                and re.fullmatch(r"\d{1,3}", a.text.strip())
                and 1 <= int(a.text.strip()) <= 160
            ]
            first_numeric_y = min(numeric_rows) if numeric_rows else None

            def _in_band(candidate: DwgTextAtom) -> bool:
                if not (
                    strip_left <= candidate.nx < strip_right
                    and abs(candidate.ny - hdr.ny) <= 0.025
                ):
                    return False
                return (
                    first_numeric_y is None
                    or candidate.ny < first_numeric_y - 0.002
                )

            probe_band = [a for a in atoms if _in_band(a)]
            dist_hdr = next((a for a in probe_band if _FLOOR_DIST_RE.search(a.text)), None)
            if dist_hdr is None:
                dist_hdr = _find_stacked_floor_pair(
                    atoms,
                    hdr.ny,
                    strip_left,
                    strip_right,
                    _STACK_DIST_RE,
                    first_numeric_y,
                )
            if dist_hdr is not None:
                dist_right_edge = max(_atom_rect(dist_hdr)[2] + 0.015, dist_hdr.nx + 0.055)
                if s_idx + 1 == len(band_sorted):
                    strip_right = min(strip_right, dist_right_edge + 0.03)
                else:
                    next_strip_hdr = band_sorted[s_idx + 1]
                    between_hdrs = [
                        a
                        for a in atoms
                        if dist_hdr.nx < a.nx < next_strip_hdr.nx
                        and abs(a.ny - hdr.ny) <= 0.025
                        and (first_numeric_y is None or a.ny < first_numeric_y - 0.002)
                        and re.search(r"\blanding\s*n[o0]\.?\b", a.text, re.I)
                    ]
                    if between_hdrs:
                        strip_right = min(strip_right, min(a.nx for a in between_hdrs) - 0.01)
                    else:
                        strip_right = min(strip_right, dist_right_edge)

            hdr_band = [a for a in atoms if _in_band(a)]
            mark_hdr = next((a for a in hdr_band if _FLOOR_MARK_RE.search(a.text)), None)
            if mark_hdr is None:
                mark_hdr = _find_stacked_floor_pair(
                    atoms,
                    hdr.ny,
                    strip_left,
                    strip_right,
                    _STACK_MARK_RE,
                    first_numeric_y,
                )
            dist_hdr = next((a for a in hdr_band if _FLOOR_DIST_RE.search(a.text)), None)
            if dist_hdr is None:
                dist_hdr = _find_stacked_floor_pair(
                    atoms,
                    hdr.ny,
                    strip_left,
                    strip_right,
                    _STACK_DIST_RE,
                    first_numeric_y,
                )

            strips.append(
                {
                    "hdr": hdr,
                    "strip_left": strip_left,
                    "strip_right": strip_right,
                    "bot_y": bot_y,
                    "hdr_band": hdr_band,
                    "mark_hdr": mark_hdr,
                    "dist_hdr": dist_hdr,
                    "first_numeric_y": first_numeric_y,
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
    confirmed_roster: Optional[Sequence[Dict[str, Any]]] = None,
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
        first_numeric_y: Optional[float] = strip.get("first_numeric_y")

        floor_no_x = hdr.nx
        mark_hdr: Optional[DwgTextAtom] = strip.get("mark_hdr")
        dist_hdr: Optional[DwgTextAtom] = strip.get("dist_hdr")
        if mark_hdr is None:
            mark_hdr = next((a for a in hdr_band if _FLOOR_MARK_RE.search(a.text)), None)
        if mark_hdr is None:
            mark_hdr = _find_stacked_floor_pair(
                atoms,
                hdr.ny,
                strip_left,
                strip_right,
                _STACK_MARK_RE,
                first_numeric_y,
            )
        if dist_hdr is None:
            dist_hdr = next((a for a in hdr_band if _FLOOR_DIST_RE.search(a.text)), None)
        if dist_hdr is None:
            dist_hdr = _find_stacked_floor_pair(
                atoms,
                hdr.ny,
                strip_left,
                strip_right,
                _STACK_DIST_RE,
                first_numeric_y,
            )
        floor_no_lower = _find_stacked_lower_header(
            atoms,
            hdr,
            strip_left,
            strip_right,
            _STACK_NO_RE,
            first_numeric_y,
        )

        side_upper = (mark_hdr.nx - 0.004) if mark_hdr is not None else strip_right

        def _is_side_header(atom: DwgTextAtom, letter: str) -> bool:
            if not (floor_no_x + 0.005 < atom.nx < side_upper):
                return False
            if atom.ny < hdr.ny - 0.02 or atom.ny > hdr.ny + 0.025:
                return False
            if letter == "a":
                return bool(
                    re.search(r"(?:service\s*floor|served\s*side|side)\s*a\b", atom.text, re.I)
                    or atom.text.strip().upper() == "A"
                )
            return bool(
                re.search(r"(?:service\s*floor|served\s*side|side)\s*c\b", atom.text, re.I)
                or atom.text.strip().upper() == "C"
            )

        side_a_hdr = next(
            (a for a in hdr_band if _is_side_header(a, "a")),
            None,
        )
        side_c_hdr = next(
            (a for a in hdr_band if _is_side_header(a, "c")),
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

        side_a_fallback = False
        if side_a_hdr is None and side_c_hdr is None and mark_hdr is not None:
            service_floor_hdr = next(
                (
                    a
                    for a in hdr_band
                    if re.fullmatch(r"service\s*floor", a.text.strip(), re.I)
                ),
                None,
            )
            if service_floor_hdr is not None:
                col_map["side_a"] = (floor_no_x + mark_hdr.nx) * 0.5
                side_a_fallback = True

        # Find bottom of header row (handle stacked "Floor NO" / "Floor Mark" / "Floor Distance").
        hdr_ys = [
            a.ny
            for a in [
                hdr,
                mark_hdr,
                dist_hdr,
                side_a_hdr,
                side_c_hdr,
                floor_no_lower,
            ]
            if a is not None
        ]
        hdr_max_y = max(hdr_ys)
        if first_numeric_y is not None and first_numeric_y > hdr_max_y:
            hdr_bottom_y = min(hdr_max_y + 0.004, (hdr_max_y + first_numeric_y) * 0.5)
        else:
            hdr_bottom_y = hdr_max_y + 0.004

        # Extract lift scope right above the strip header.
        above_tokens = [
            a
            for a in atoms
            if strip_left <= a.nx < strip_right
            and (hdr.ny - 0.14) <= a.ny < (hdr.ny - 0.005)
        ]
        strip_elevators: List[str] = []
        for a in sorted(above_tokens, key=lambda t: (t.ny, t.nx)):
            for eid in expand_dwg_lift_ranges(a.text, trusted_slot=True):
                if eid not in strip_elevators:
                    strip_elevators.append(eid)
        strip_elevators = _resolve_extracted_elevator_scope(
            strip_elevators,
            default_list,
            confirmed_roster=confirmed_roster,
            is_single_scope=(len(strips) == 1),
        )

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
                if abs(a.nx - floor_no_x) <= 0.025
                and re.fullmatch(r"\d{1,3}", a.text.strip())
                and 1 <= int(a.text.strip()) <= 160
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
        stop_ys: List[float] = []
        mid_row_dists: List[Tuple[float, int]] = []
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

            def _parse_fc_dist_atoms(dist_atoms: List[DwgTextAtom]) -> Optional[int]:
                raw_d = sorted(dist_atoms, key=lambda a: a.nx)[0].text.strip().replace(",", "")
                m_d = re.fullmatch(r"(\d{3,5})(?:\.0+)?(?:\s*mm)?", raw_d, re.IGNORECASE)
                if m_d:
                    parsed_d = int(m_d.group(1))
                    if 500 <= parsed_d <= 60000:
                        return parsed_d
                m_m = re.fullmatch(r"(\d{1,2}(?:\.\d{1,3})?)\s*m", raw_d, re.IGNORECASE)
                if m_m:
                    parsed_m = round(float(m_m.group(1)) * 1000)
                    if 500 <= parsed_m <= 60000:
                        return parsed_m
                return None

            floor_no_val: Optional[int] = None
            if "floor_no" in assigned:
                raw_fn = sorted(assigned["floor_no"], key=lambda a: a.nx)[0].text.strip()
                if re.fullmatch(r"\d{1,3}", raw_fn):
                    parsed_fn = int(raw_fn)
                    if 1 <= parsed_fn <= 160:
                        floor_no_val = parsed_fn

            if floor_no_val is None:
                # Retain mid-row interfloor distances positioned between consecutive floor rows.
                if "floor_dist" in assigned and "floor_mark" not in assigned:
                    mid_d = _parse_fc_dist_atoms(assigned["floor_dist"])
                    if mid_d is not None:
                        mid_y = sum(a.ny for a in assigned["floor_dist"]) / len(assigned["floor_dist"])
                        mid_row_dists.append((mid_y, mid_d))
                continue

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
                floor_dist_val = _parse_fc_dist_atoms(assigned["floor_dist"])

            # Ensure we have a valid mark if floor_no exists.
            if not floor_mark_val:
                floor_mark_val = str(floor_no_val)

            stop_ys.append(cluster[0].ny)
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

        # Attach mid-row interfloor distances positioned between consecutive floor rows.
        if mid_row_dists and len(stops) >= 2:
            is_desc_mid = stops[0]["floorNo"] > stops[-1]["floorNo"]
            for mid_y, mid_d in mid_row_dists:
                for i in range(len(stop_ys) - 1):
                    y_hi, y_lo = stop_ys[i], stop_ys[i + 1]
                    if (y_hi + 0.10 * median_dy) <= mid_y <= (y_lo - 0.10 * median_dy):
                        target_idx = (i + 1) if is_desc_mid else i
                        if stops[target_idx].get("floorDistanceMm") is None:
                            stops[target_idx]["floorDistanceMm"] = mid_d
                        break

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
            if s.get("floorNo") is not None and isinstance(s.get("floorDistanceMm"), int)
        )

        schedules.append(
            {
                "scheduleId": f"fc_p{page_number}_s{strip_idx}",
                "elevatorIds": strip_elevators,
                "sourcePage": page_number,
                "totalRows": len(stops),
                "travelSumMm": travel_sum,
                "hasSideAColumn": side_a_hdr is not None or side_a_fallback,
                "hasSideCColumn": side_c_hdr is not None,
                "signalizationSeries": None,
                "fixtureBindings": [],
                "stops": stops,
                "extractionMethod": "NATIVE_TEXT",
                "confidence": 1.0,
            }
        )

    return schedules


_KNOWN_VIEW_TAGS = frozenset(tag for _, tag in _VIEW_CAPTION_TAGS) | frozenset(
    {"CAR_SHAFT_SECTION"}
)


def _infer_source_view(
    nx: float,
    ny: float,
    block_path: str,
    caption_atoms: List[Tuple[DwgTextAtom, str]],
    sub_views: Optional[Sequence[str]] = None,
) -> Optional[str]:
    low_bp = (block_path or "").lower()
    for needle, tag in _BLOCK_PATH_VIEW_HINTS:
        if needle in low_bp:
            return tag
    best_tag: Optional[str] = None
    best_dist = 0.45
    for atom, tag in caption_atoms:
        dist = math.hypot(atom.nx - nx, atom.ny - ny)
        if dist < best_dist:
            best_dist = dist
            best_tag = tag
    if best_tag is not None:
        return best_tag
    for candidate in sub_views or []:
        if candidate in _KNOWN_VIEW_TAGS:
            return candidate
    return None


def _normalize_dim_code(code: str) -> str:
    norm = re.sub(r"\s+", " ", (code or "").upper().strip())
    if norm in ("TRAVEL HEIGHT", "TH"):
        return "TRAVEL"
    return norm


def _parse_dim_pairs(text: str) -> List[Tuple[str, float]]:
    if not text:
        return []
    out: List[Tuple[str, float]] = []
    seen_spans: List[Tuple[int, int]] = []
    for match in _DIM_VAL_CODE_RE.finditer(text):
        try:
            val = float(match.group(1).replace(",", ""))
        except ValueError:
            continue
        code = _normalize_dim_code(match.group(2))
        out.append((code, val))
        seen_spans.append(match.span())
    for match in _DIM_E_VAL_CODE_RE.finditer(text):
        sp = match.span()
        if any(not (sp[1] <= s[0] or sp[0] >= s[1]) for s in seen_spans):
            continue
        try:
            val = float(match.group(1).replace(",", ""))
        except ValueError:
            continue
        code = _normalize_dim_code(match.group(2))
        out.append((code, val))
        seen_spans.append(sp)
    for regex in (_DIM_CODE_VAL_RE, _DIM_E_CODE_VAL_RE):
        for match in regex.finditer(text):
            sp = match.span()
            if any(not (sp[1] <= s[0] or sp[0] >= s[1]) for s in seen_spans):
                continue
            try:
                val = float(match.group(2).replace(",", ""))
            except ValueError:
                continue
            code = _normalize_dim_code(match.group(1))
            out.append((code, val))
            seen_spans.append(sp)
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
    legend_zones = _compute_legend_zones(in_frame)
    caption_atoms: List[Tuple[DwgTextAtom, str]] = []
    cwt_points: List[Tuple[float, float]] = []
    car_points: List[Tuple[float, float]] = []
    for atom in in_frame:
        if _is_title_block_atom(atom):
            continue
        if _is_legend_or_note_atom(atom, in_frame, legend_zones):
            continue
        low = atom.text.lower()
        for pat, tag in _VIEW_CAPTION_TAGS:
            if pat.search(atom.text):
                caption_atoms.append((atom, tag))
                break
        if re.search(r"\b(?:cwt|counterweight)\b", low):
            cwt_points.append((atom.nx, atom.ny))
        if re.search(r"\b(?:car\s+dbg|car\s+guide)\b", low):
            car_points.append((atom.nx, atom.ny))

    raw_hits: List[Dict[str, Any]] = []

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
        source_view = _infer_source_view(
            nx, ny, block_path, caption_atoms, sub_views=sub_views
        )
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

    def _is_dimension_noise(text: str, nx: float, ny: float) -> bool:
        cleaned = " ".join((text or "").split()).strip()
        if not cleaned:
            return True
        if nx >= 0.72 and ny >= 0.72:
            return True
        if len(cleaned) > 140:
            return True
        if _NON_DIM_TEXT_RE.search(cleaned):
            return True
        return False

    for dim in sheet.dimensions:
        text = (dim.display_text or "").strip()
        if not text:
            continue
        if _is_dimension_noise(text, dim.nx, dim.ny):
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
        if atom.source in ("DIM_TEXT", "DIM_MTEXT"):
            continue
        if _is_dimension_noise(atom.text, atom.nx, atom.ny):
            continue
        pairs = _parse_dim_pairs(atom.text)
        if not pairs:
            continue
        rect = _atom_rect(atom)
        for code, val in pairs:
            _record_hit(code, val, atom.text, atom.nx, atom.ny, atom.block_path, rect)

    # Adjacent (number, code) pairing fallback for split CAD atoms (e.g. "1600" next to "BB").
    _standalone_codes = {
        "BB", "DD", "CH", "WW", "WD", "SH", "PH", "LL", "HH", "LR", "HR", "DBG", "E", "HT", "TH"
    }
    code_atoms = [
        a for a in in_frame
        if a.source not in ("DIM_TEXT", "DIM_MTEXT")
        and not _is_dimension_noise(a.text, a.nx, a.ny)
        and a.text.strip().upper().rstrip(":=") in _standalone_codes
    ]
    if code_atoms:
        num_atoms: List[Tuple[float, float, float, str, str, Tuple[float, float, float, float]]] = []
        for dim in sheet.dimensions:
            t = (dim.display_text or "").strip().replace(",", "")
            if _is_dimension_noise(t, dim.nx, dim.ny):
                continue
            m = re.fullmatch(r"(\d{3,6})(?:\.0+)?(?:\s*mm)?", t, re.IGNORECASE)
            if m:
                val = float(m.group(1))
                if 400 <= val <= 600000:
                    pad = 0.015
                    rect = (
                        round(_clamp01(dim.nx - pad), 4),
                        round(_clamp01(dim.ny - pad), 4),
                        round(_clamp01(dim.nx + pad), 4),
                        round(_clamp01(dim.ny + pad), 4),
                    )
                    num_atoms.append((dim.nx, dim.ny, val, t, dim.block_path, rect))
        for a in in_frame:
            if a.source in ("DIM_TEXT", "DIM_MTEXT") or _is_dimension_noise(a.text, a.nx, a.ny):
                continue
            t = a.text.strip().replace(",", "")
            m = re.fullmatch(r"(\d{3,6})(?:\.0+)?(?:\s*mm)?", t, re.IGNORECASE)
            if m:
                val = float(m.group(1))
                if 400 <= val <= 600000:
                    num_atoms.append((a.nx, a.ny, val, t, a.block_path, _atom_rect(a)))
        used_num_idxs: Set[int] = set()
        for ca in code_atoms:
            code_u = _normalize_dim_code(ca.text.strip().upper().rstrip(":="))
            best_idx: Optional[int] = None
            best_dist = 99.0
            for idx, (nx, ny, val, _, _, _) in enumerate(num_atoms):
                if idx in used_num_idxs:
                    continue
                if abs(nx - ca.nx) > 0.055 or abs(ny - ca.ny) > 0.025:
                    continue
                if not _within_bounds(code_u, val):
                    continue
                d = math.hypot(nx - ca.nx, ny - ca.ny)
                if d < best_dist:
                    best_dist = d
                    best_idx = idx
            if best_idx is not None:
                used_num_idxs.add(best_idx)
                nx, ny, val, raw_t, bpath, rect = num_atoms[best_idx]
                _record_hit(code_u, val, f"{raw_t} {code_u}", nx, ny, bpath, rect)

    # Disambiguate DBG -> car_dbg vs cwt_dbg using proximity, BB reference, and physical invariant car_dbg > cwt_dbg.
    bb_vals = [h["value"] for h in raw_hits if h["code"] == "BB"]
    max_bb = max(bb_vals) if bb_vals else None
    dbg_hits = [h for h in raw_hits if h["code"] == "DBG"]
    distinct_dbg_vals = sorted({h["value"] for h in dbg_hits})
    for hit in dbg_hits:
        min_cwt = min((math.hypot(hit["nx"] - x, hit["ny"] - y) for x, y in cwt_points), default=99.0)
        min_car = min((math.hypot(hit["nx"] - x, hit["ny"] - y) for x, y in car_points), default=99.0)
        if min_cwt <= 0.10 and min_cwt < min_car:
            hit["canonKey"] = "cwt_dbg"
            hit["needsVerif"] = False
        elif (
            min_car <= 0.10
            and min_car < min_cwt
            and (max_bb is None or hit["value"] >= max_bb * 0.92)
        ):
            hit["canonKey"] = "car_dbg"
            hit["needsVerif"] = False
        elif len(distinct_dbg_vals) >= 2:
            if (
                hit["value"] == distinct_dbg_vals[-1]
                and (max_bb is None or hit["value"] >= max_bb * 0.90)
            ):
                hit["canonKey"] = "car_dbg"
            else:
                hit["canonKey"] = "cwt_dbg"
            if len(distinct_dbg_vals) >= 3:
                hit["needsVerif"] = True
                hit["verifNote"] = (
                    "Three or more distinct unlabeled DBG values detected; verify car/counterweight mapping."
                )
            else:
                hit["needsVerif"] = False
        elif max_bb is not None:
            hit["canonKey"] = "car_dbg" if hit["value"] >= max_bb * 0.92 else "cwt_dbg"
            hit["needsVerif"] = False
        else:
            hit["canonKey"] = "guide_rail_dbg"
            hit["needsVerif"] = True

    car_dbg_hits = [h for h in raw_hits if h.get("canonKey") == "car_dbg"]
    cwt_dbg_hits = [h for h in raw_hits if h.get("canonKey") == "cwt_dbg"]
    if car_dbg_hits and cwt_dbg_hits:
        min_car_dbg = min(h["value"] for h in car_dbg_hits)
        max_cwt_dbg = max(h["value"] for h in cwt_dbg_hits)
        if min_car_dbg <= max_cwt_dbg:
            for hit in car_dbg_hits + cwt_dbg_hits:
                hit["needsVerif"] = True
                hit["verifNote"] = (
                    "DBG assignment violates car_dbg > cwt_dbg invariant; verify car/counterweight mapping."
                )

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
        entry: Dict[str, Any] = {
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
        if hit.get("verifNote"):
            entry["verificationNote"] = hit["verifNote"]
        results.append(entry)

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


def _locate_description_table(
    sheet: FlattenedDwgSheet,
) -> Optional[Dict[str, Any]]:
    """Locate the DESCRIPTION OF ITEMS table bounds and non-header atoms."""
    in_frame = [
        a
        for a in sheet.text_atoms
        if a.in_frame and not a.occluded_by_wipeout and a.text.strip()
    ]
    desc_hdrs = [a for a in in_frame if _DESC_HDR_RE.search(a.text)]
    if not desc_hdrs:
        return None
    hdr = sorted(desc_hdrs, key=lambda a: (a.ny, a.nx))[0]
    max_desc_x = min(1.0, hdr.nx + 0.42)
    for atom in in_frame:
        if (
            atom.nx > hdr.nx + 0.22
            and abs(atom.ny - hdr.ny) <= 0.15
            and not _is_title_block_atom(atom)
            and any(pat.search(atom.text) for pat, _ in _VIEW_CAPTION_TAGS)
        ):
            max_desc_x = min(max_desc_x, atom.nx - 0.01)
    left_x0 = max(0.0, hdr.nx - 0.12)
    left_col_x1 = hdr.nx + 0.12

    stop_y = 1.0
    for atom in in_frame:
        if (
            left_x0 <= atom.nx <= left_col_x1
            and atom.ny > hdr.ny + 0.004
            and _DESC_STOP_RE.search(atom.text)
        ):
            stop_y = min(stop_y, atom.ny - 0.002)

    table_atoms = [
        a
        for a in in_frame
        if hdr.ny + 0.004 < a.ny < stop_y
        and left_x0 <= a.nx <= max_desc_x
        and not _is_title_block_atom(a)
        and (
            (bool(a.text.strip()) and bool(_DESC_NUM_RE.match(a.text.strip().splitlines()[0].strip())))
            or not any(pat.search(a.text) for pat, _ in _VIEW_CAPTION_TAGS)
        )
    ]
    if not table_atoms:
        return None
    all_bbox_atoms = table_atoms + [hdr]
    bbox = (
        round(_clamp01(min(a.nx for a in all_bbox_atoms) - 0.01), 4),
        round(_clamp01(hdr.ny - 0.015), 4),
        round(_clamp01(max(_atom_rect(a)[2] for a in all_bbox_atoms) + 0.005), 4),
        round(_clamp01(max(a.ny for a in all_bbox_atoms) + 0.02), 4),
    )
    return {
        "hdr": hdr,
        "atoms": table_atoms,
        "left_col_x1": left_col_x1,
        "bbox": bbox,
    }


def _point_to_segment_distance(
    px: float,
    py: float,
    x1: float,
    y1: float,
    x2: float,
    y2: float,
) -> float:
    dx = x2 - x1
    dy = y2 - y1
    if abs(dx) < 1e-12 and abs(dy) < 1e-12:
        return math.hypot(px - x1, py - y1)
    t = ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)
    t = max(0.0, min(1.0, t))
    return math.hypot(px - (x1 + t * dx), py - (y1 + t * dy))


def _local_car_plan_cluster(
    sheet: FlattenedDwgSheet,
    anchor_x: float,
    anchor_y: float,
) -> Optional[Dict[str, Any]]:
    """Find the nearest local connected line cluster representing a car-plan box."""
    candidates: List[Tuple[float, float, float, float]] = []
    for seg in sheet.lines:
        x0, y0 = float(seg.nx0), float(seg.ny0)
        x1, y1 = float(seg.nx1), float(seg.ny1)
        if max(abs(x1 - x0), abs(y1 - y0)) >= 0.65:
            continue
        on_outer_v = (
            (abs(x0) <= 0.012 and abs(x1) <= 0.012)
            or (abs(x0 - 1.0) <= 0.012 and abs(x1 - 1.0) <= 0.012)
        )
        on_outer_h = (
            (abs(y0) <= 0.012 and abs(y1) <= 0.012)
            or (abs(y0 - 1.0) <= 0.012 and abs(y1 - 1.0) <= 0.012)
        )
        if on_outer_v or on_outer_h:
            continue
        bx0, bx1 = min(x0, x1), max(x0, x1)
        by0, by1 = min(y0, y1), max(y0, y1)
        if (
            bx1 < anchor_x - 0.45
            or bx0 > anchor_x + 0.45
            or by1 < anchor_y - 0.45
            or by0 > anchor_y + 0.45
        ):
            continue
        candidates.append((x0, y0, x1, y1))
    if len(candidates) < 3:
        return None

    # Filter micro-hatch segments unless too few segments remain.
    non_micro = [
        seg for seg in candidates if math.hypot(seg[2] - seg[0], seg[3] - seg[1]) >= 0.003
    ]
    if len(non_micro) >= 20:
        candidates = non_micro

    n = len(candidates)
    parent = list(range(n))

    def find(idx: int) -> int:
        while parent[idx] != idx:
            parent[idx] = parent[parent[idx]]
            idx = parent[idx]
        return idx

    def union(a_idx: int, b_idx: int) -> None:
        ra, rb = find(a_idx), find(b_idx)
        if ra != rb:
            parent[rb] = ra

    cell_size = 0.03
    inv_cell = 1.0 / cell_size
    tol = 0.03
    endpoint_tol_sq = 0.025 * 0.025
    bboxes = [
        (min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1))
        for x0, y0, x1, y1 in candidates
    ]
    grid: Dict[Tuple[int, int], List[int]] = {}
    for i, (bx0, by0, bx1, by1) in enumerate(bboxes):
        cx0 = int(math.floor(bx0 * inv_cell))
        cx1 = int(math.floor(bx1 * inv_cell))
        cy0 = int(math.floor(by0 * inv_cell))
        cy1 = int(math.floor(by1 * inv_cell))
        # Guard against huge segments inserting into hundreds of cells.
        if (cx1 - cx0 + 1) * (cy1 - cy0 + 1) > 120:
            x0, y0, x1, y1 = candidates[i]
            ep0 = (int(math.floor(x0 * inv_cell)), int(math.floor(y0 * inv_cell)))
            ep1 = (int(math.floor(x1 * inv_cell)), int(math.floor(y1 * inv_cell)))
            for cx, cy in (ep0, ep1):
                grid.setdefault((cx, cy), []).append(i)
        else:
            for cx in range(cx0, cx1 + 1):
                for cy in range(cy0, cy1 + 1):
                    grid.setdefault((cx, cy), []).append(i)

    for i, (x0, y0, x1, y1) in enumerate(candidates):
        bx0, by0, bx1, by1 = bboxes[i]
        pad_x0 = bx0 - tol
        pad_x1 = bx1 + tol
        pad_y0 = by0 - tol
        pad_y1 = by1 + tol
        cx0 = int(math.floor(bx0 * inv_cell)) - 1
        cx1 = int(math.floor(bx1 * inv_cell)) + 1
        cy0 = int(math.floor(by0 * inv_cell)) - 1
        cy1 = int(math.floor(by1 * inv_cell)) + 1
        if (cx1 - cx0 + 1) * (cy1 - cy0 + 1) > 200:
            cells_iter: Any = (
                (gx + dx, gy + dy)
                for gx in (cx0 + 1, cx1 - 1)
                for gy in (cy0 + 1, cy1 - 1)
                for dx in (-1, 0, 1)
                for dy in (-1, 0, 1)
            )
        else:
            cells_iter = (
                (gx, gy)
                for gx in range(cx0, cx1 + 1)
                for gy in range(cy0, cy1 + 1)
            )
        for cell in cells_iter:
            bucket = grid.get(cell)
            if not bucket:
                continue
            for j in bucket:
                if j <= i:
                    continue
                ubx0, uby0, ubx1, uby1 = bboxes[j]
                if pad_x1 < ubx0 or pad_x0 > ubx1 or pad_y1 < uby0 or pad_y0 > uby1:
                    continue
                if find(i) == find(j):
                    continue
                u0, v0, u1, v1 = candidates[j]
                dx00 = x0 - u0
                dy00 = y0 - v0
                dx01 = x0 - u1
                dy01 = y0 - v1
                dx10 = x1 - u0
                dy10 = y1 - v0
                dx11 = x1 - u1
                dy11 = y1 - v1
                connected = (
                    dx00 * dx00 + dy00 * dy00 <= endpoint_tol_sq
                    or dx01 * dx01 + dy01 * dy01 <= endpoint_tol_sq
                    or dx10 * dx10 + dy10 * dy10 <= endpoint_tol_sq
                    or dx11 * dx11 + dy11 * dy11 <= endpoint_tol_sq
                )
                if not connected:
                    connected = (
                        _point_to_segment_distance(x0, y0, u0, v0, u1, v1) <= 0.015
                        or _point_to_segment_distance(x1, y1, u0, v0, u1, v1) <= 0.015
                        or _point_to_segment_distance(u0, v0, x0, y0, x1, y1) <= 0.015
                        or _point_to_segment_distance(u1, v1, x0, y0, x1, y1) <= 0.015
                    )
                if connected:
                    union(i, j)

    groups: Dict[int, List[int]] = {}
    for i in range(n):
        groups.setdefault(find(i), []).append(i)

    ranked: List[Tuple[Tuple[float, int], Dict[str, Any]]] = []
    for idxs in groups.values():
        if len(idxs) < 3:
            continue
        gx0 = min(min(candidates[i][0], candidates[i][2]) for i in idxs)
        gx1 = max(max(candidates[i][0], candidates[i][2]) for i in idxs)
        gy0 = min(min(candidates[i][1], candidates[i][3]) for i in idxs)
        gy1 = max(max(candidates[i][1], candidates[i][3]) for i in idxs)
        width = gx1 - gx0
        height = gy1 - gy0
        if width < 0.04 or height < 0.04:
            continue
        dx = max(gx0 - anchor_x, 0.0, anchor_x - gx1)
        dy = max(gy0 - anchor_y, 0.0, anchor_y - gy1)
        dist = math.hypot(dx, dy)
        if dist > 0.35:
            continue
        ranked.append(
            (
                (round(dist, 4), -len(idxs)),
                {
                    "min_x": gx0,
                    "max_x": gx1,
                    "min_y": gy0,
                    "max_y": gy1,
                    "line_count": len(idxs),
                    "distance": dist,
                },
            )
        )
    if not ranked:
        return None
    ranked.sort(key=lambda item: item[0])
    best = ranked[0][1]
    ambiguous = False
    if len(ranked) > 1:
        second = ranked[1][1]
        if second["distance"] <= best["distance"] + 0.025:
            x_overlap = min(best["max_x"], second["max_x"]) - max(
                best["min_x"], second["min_x"]
            )
            y_overlap = min(best["max_y"], second["max_y"]) - max(
                best["min_y"], second["min_y"]
            )
            if x_overlap <= 0.0 or y_overlap <= 0.0:
                ambiguous = True
    best["ambiguous"] = ambiguous
    return best


def _split_single_atom_desc_row(
    num_str: str,
    rest_first: str,
    matchers: List[Tuple[str, str, str]],
) -> Optional[Tuple[str, str]]:
    """Split a combined '1 Floor Decoration 0, Flooring not ordered' line into (label, value)."""
    probe = f"{num_str} {rest_first}".strip()
    for _key, canon_label, _pattern in matchers:
        m_lbl_num = re.match(r"^(\d+(?:\.\d+)?)\s+(.+)$", canon_label.strip())
        if not m_lbl_num:
            continue
        lbl_num, lbl_words = m_lbl_num.group(1), m_lbl_num.group(2).strip()
        if lbl_num != num_str:
            continue
        flex_pat = r"\s+".join(re.escape(w) for w in lbl_words.split())
        m_pref = re.match(rf"^({flex_pat})(?:\s*[:\-]\s*|\s+|$)(.*)$", rest_first, re.IGNORECASE)
        if m_pref:
            label = m_pref.group(1).strip()
            value = m_pref.group(2).strip()
            return (label, value if value else "Present")

    # Fallback: match any matcher regex against probe when exact item number wording varies.
    for _key, canon_label, pattern in matchers:
        try:
            m_pat = re.search(pattern, probe, re.IGNORECASE)
        except re.error:
            continue
        if m_pat and m_pat.start() <= len(num_str) + 1:
            end_in_rest = m_pat.end() - (len(num_str) + 1)
            if end_in_rest > 0:
                tail = rest_first[end_in_rest:]
                if not tail or tail[0].isspace() or tail[0] in ":-":
                    label = rest_first[:end_in_rest].strip()
                    value = tail.lstrip(" :-\t").strip()
                    if label:
                        return (label, value if value else "Present")

    # Safe punctuation fallback: never split internal hyphens inside finish codes like AFP-ST4AFP.
    parts = re.split(r"\s+-\s+|\s*:\s*|\s{2,}", rest_first, maxsplit=1)
    if len(parts) == 2 and parts[0].strip() and parts[1].strip():
        return (parts[0].strip(), parts[1].strip())
    return None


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
    sub_view_set = set(sub_views or [])
    desc_table = _locate_description_table(sheet)
    if desc_table is not None:
        raw_item_atoms: List[DwgTextAtom] = desc_table["atoms"]
        item_atoms: List[DwgTextAtom] = []
        for atom in raw_item_atoms:
            raw_lines = [ln.strip() for ln in atom.text.splitlines() if ln.strip()]
            if len(raw_lines) <= 1:
                item_atoms.append(atom)
                continue
            _, ay0, _, ay1 = _atom_rect(atom)
            span_h = max(ay1 - ay0, 0.014 * len(raw_lines))
            step_y = max(0.012, span_h / len(raw_lines))
            for line_idx, line_txt in enumerate(raw_lines):
                item_atoms.append(
                    replace(atom, text=line_txt, ny=atom.ny + line_idx * step_y)
                )
        left_col_x1: float = desc_table["left_col_x1"]

        def _desc_text(atom: DwgTextAtom) -> str:
            return " ".join(atom.text.replace("\n", " ").split()).strip()

        numbered_anchor_ys: List[float] = []
        for atom in item_atoms:
            if atom.nx > left_col_x1:
                continue
            txt = _desc_text(atom)
            if not txt or _DESC_DATE_RE.match(txt):
                continue
            m_anchor = _DESC_NUM_RE.match(txt)
            if m_anchor:
                if _DESC_UNIT_START_RE.match(m_anchor.group(2).strip()):
                    continue
                numbered_anchor_ys.append(atom.ny)
            elif re.fullmatch(r"\d{1,2}(?:\.\d{1,2})?", txt):
                numbered_anchor_ys.append(atom.ny)
        anchor_ys = sorted({round(v, 5) for v in numbered_anchor_ys})
        anchor_diffs = [
            b - a for a, b in zip(anchor_ys, anchor_ys[1:]) if (b - a) > 0.004
        ]
        if anchor_diffs:
            median_dy = statistics.median(anchor_diffs)
            row_tol = max(0.004, min(0.014, 0.38 * median_dy))
        else:
            median_dy = 0.024
            row_tol = 0.012

        rows: List[List[DwgTextAtom]] = []
        for atom in sorted(item_atoms, key=lambda a: (a.ny, a.nx)):
            if not rows or abs(atom.ny - rows[-1][0].ny) > row_tol:
                rows.append([atom])
            else:
                rows[-1].append(atom)

        parsed_rows: List[Dict[str, Any]] = []
        for row in rows:
            row_sorted = sorted(row, key=lambda a: a.nx)
            first_text = _desc_text(row_sorted[0])
            if not first_text:
                continue
            if _DESC_DATE_RE.match(first_text):
                continue
            m_num = _DESC_NUM_RE.match(first_text)
            if m_num and re.match(
                r"^\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\b",
                first_text,
                re.IGNORECASE,
            ):
                continue
            num_str = ""
            label = ""
            value = ""
            label_atoms: List[DwgTextAtom] = []
            value_atoms: List[DwgTextAtom] = []
            if m_num:
                rest_first = m_num.group(2).strip()
                if _DESC_UNIT_START_RE.match(rest_first):
                    continue
                num_str = m_num.group(1)
                if len(row_sorted) >= 2:
                    label = rest_first
                    label_atoms = [row_sorted[0]]
                    value_atoms = row_sorted[1:]
                    value = " ".join(_desc_text(a) for a in value_atoms).strip()
                else:
                    split_res = _split_single_atom_desc_row(num_str, rest_first, matchers)
                    if split_res is None:
                        continue
                    label, value = split_res
                    label_atoms = [row_sorted[0]]
            elif (
                re.fullmatch(r"\d{1,2}(?:\.\d{1,2})?", first_text)
                and len(row_sorted) >= 3
            ):
                num_str = first_text
                label_atoms = row_sorted[:2]
                label = _desc_text(row_sorted[1])
                value_atoms = row_sorted[2:]
                value = " ".join(_desc_text(a) for a in value_atoms).strip()
            else:
                # Merge wrapped continuation lines (e.g. finish codes) in the value column.
                if parsed_rows:
                    prev = parsed_rows[-1]
                    row_y = sum(a.ny for a in row_sorted) / len(row_sorted)
                    joined = " ".join(_desc_text(a) for a in row_sorted).strip()
                    if (
                        joined
                        and len(joined) <= 48
                        and not _DESC_STOP_RE.search(joined)
                        and not re.match(r"^\d{1,2}(?:\.\d{1,2})?\s+[A-Za-z]", joined)
                        and all(a.nx > prev["label_right"] for a in row_sorted)
                        and 0.0 < (row_y - prev["row_y"]) <= max(0.018, median_dy * 0.9)
                    ):
                        prev["value"] = f"{prev['value']} {joined}".strip()
                        prev["atoms"].extend(row_sorted)
                continue

            if not label or not value:
                continue
            label_right = max(_atom_rect(a)[2] for a in label_atoms)
            row_y = sum(a.ny for a in row_sorted) / len(row_sorted)
            parsed_rows.append(
                {
                    "num_str": num_str,
                    "label": label,
                    "value": value,
                    "row_y": row_y,
                    "label_right": label_right,
                    "atoms": list(row_sorted),
                }
            )

        if sheet_category == "LANDING_DRAWING" or "LANDING_OPENING_VIEW" in sub_view_set:
            desc_source_view = "LANDING_OPENING_VIEW"
        elif (
            "CAR_INTERIOR_ITEMS" in sub_view_set
            or sheet_category == "CAR_INTERIOR_DRAWING"
        ):
            desc_source_view = "CAR_INTERIOR_ITEMS"
        else:
            desc_source_view = "COP_PANEL_VIEW"

        for parsed in parsed_rows:
            canon_key, param_name = _match_desc_item_key(
                parsed["num_str"], parsed["label"], matchers
            )
            row_atoms_all = parsed["atoms"]
            rect = (
                round(_clamp01(min(a.nx for a in row_atoms_all)), 4),
                round(_clamp01(min(_atom_rect(a)[1] for a in row_atoms_all)), 4),
                round(_clamp01(max(_atom_rect(a)[2] for a in row_atoms_all)), 4),
                round(_clamp01(max(_atom_rect(a)[3] for a in row_atoms_all)), 4),
            )
            spec_params.append(
                {
                    "parameterName": param_name,
                    "canonicalKey": canon_key,
                    "component": "Description of Items",
                    "elevatorScope": list(default_list),
                    "rawValue": parsed["value"],
                    "numericValue": None,
                    "unit": None,
                    "sourcePage": page_number,
                    "sourceRegion": "SPEC_TABLE",
                    "extractionMethod": "NATIVE_TEXT",
                    "confidence": 1.0,
                    "rectNorm": list(rect),
                    "verificationStatus": "VERIFIED",
                    "sourceView": desc_source_view,
                }
            )

    # 2. Geometric COP Position relative to local car plan center.
    legend_zones = _compute_legend_zones(in_frame)
    cop_allowed_category = sheet_category in ("CAR_INTERIOR_DRAWING", "COP_DRAWING")
    if (
        cop_allowed_category
        or sheet_category == "I_SHEET"
        or "CAR_SHAFT_PLAN" in sub_view_set
        or "CAR_INTERIOR_ITEMS" in sub_view_set
        or "COP_PANEL_VIEW" in sub_view_set
    ):
        cop_atoms = [
            a
            for a in in_frame
            if not _is_title_block_atom(a)
            and not _is_legend_or_note_atom(a, in_frame, legend_zones)
            and (
                re.fullmatch(r"cop(?:\s*position)?", a.text.strip(), re.I)
                or re.search(r"\bcop\s*pos", a.text, re.I)
            )
        ]
        if cop_atoms:
            cop_atoms.sort(
                key=lambda a: (
                    0 if re.search(r"cop\s*pos", a.text, re.I) else 1,
                    len(a.text.strip()),
                    a.ny,
                    a.nx,
                )
            )
            cop = cop_atoms[0]
            cluster = _local_car_plan_cluster(sheet, cop.nx, cop.ny)
            if cluster is None:
                caption_candidates: List[Tuple[float, DwgTextAtom]] = []
                for atom in in_frame:
                    if atom is cop or _is_title_block_atom(atom):
                        continue
                    if _is_legend_or_note_atom(atom, in_frame, legend_zones):
                        continue
                    for pat, tag in _VIEW_CAPTION_TAGS:
                        if tag not in ("CAR_SHAFT_PLAN", "CAR_INTERIOR_ITEMS"):
                            continue
                        if pat.search(atom.text):
                            dist = math.hypot(atom.nx - cop.nx, atom.ny - cop.ny)
                            if dist <= 0.55:
                                caption_candidates.append((dist, atom))
                            break
                for _, cap_atom in sorted(caption_candidates, key=lambda item: item[0]):
                    cluster = _local_car_plan_cluster(sheet, cap_atom.nx, cap_atom.ny)
                    if cluster is not None:
                        break

            pos: Optional[str] = None
            verified = False
            if cluster is not None:
                car_cx = (cluster["min_x"] + cluster["max_x"]) * 0.5
                car_span = max(0.05, cluster["max_x"] - cluster["min_x"])
                offset = (cop.nx - car_cx) / car_span
                if abs(offset) <= 0.12:
                    pos = "Center"
                elif offset < 0:
                    pos = "Left"
                else:
                    pos = "Right"
                cop_dx = max(cluster["min_x"] - cop.nx, 0.0, cop.nx - cluster["max_x"])
                cop_dy = max(cluster["min_y"] - cop.ny, 0.0, cop.ny - cluster["max_y"])
                cop_dist = math.hypot(cop_dx, cop_dy)
                verified = (not bool(cluster.get("ambiguous"))) and cop_dist <= 0.03

            if pos is not None and (verified or cop_allowed_category):
                if "COP_PANEL_VIEW" in sub_view_set or sheet_category == "COP_DRAWING":
                    cop_source_view = "COP_PANEL_VIEW"
                elif (
                    "CAR_INTERIOR_ITEMS" in sub_view_set
                    or sheet_category == "CAR_INTERIOR_DRAWING"
                ):
                    cop_source_view = "CAR_INTERIOR_ITEMS"
                else:
                    cop_source_view = "CAR_SHAFT_PLAN"
                cop_entry: Dict[str, Any] = {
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
                    "confidence": 0.9 if verified else 0.6,
                    "rectNorm": list(_atom_rect(cop)),
                    "verificationStatus": "VERIFIED" if verified else "NEEDS_VERIFICATION",
                    "sourceView": cop_source_view,
                }
                if not verified:
                    cop_entry["verificationNote"] = (
                        "Local car-plan geometry around COP is ambiguous; verify wall side."
                    )
                spec_params.append(cop_entry)

    # 3. Landing equipment inventory (exact text tags + KDS11_*/KDS22_* INSERT blocks).
    family_counts: Dict[str, int] = {}
    family_codes: Dict[str, Set[str]] = {}
    kds_inserts: List[Tuple[float, float, str]] = []

    for ins in sheet.insert_blocks:
        name_up = ins.name.upper()
        if name_up.startswith("KDS11"):
            kds_inserts.append((ins.nx, ins.ny, "LCS"))
            family_counts["LCS"] = family_counts.get("LCS", 0) + 1
            family_codes.setdefault("LCS", set()).add(ins.name)
        elif name_up.startswith("KDS22"):
            kds_inserts.append((ins.nx, ins.ny, "HLI"))
            family_counts["HLI"] = family_counts.get("HLI", 0) + 1
            family_codes.setdefault("HLI", set()).add(ins.name)

    for atom in in_frame:
        if _is_title_block_atom(atom) or _is_legend_or_note_atom(atom, in_frame, legend_zones):
            continue
        cleaned = " ".join(atom.text.split()).strip()
        if not cleaned or len(cleaned) > 48:
            continue
        if _LANDING_TAG_DEF_RE.match(cleaned):
            continue
        if any(pat.search(cleaned) for pat, _ in _VIEW_CAPTION_TAGS):
            continue
        for match in _LANDING_TAG_RE.finditer(cleaned):
            family = match.group(1).upper()
            code = match.group(0).strip().upper()
            if code == family and _LANDING_PRECEDE_NOISE_RE.search(cleaned[: match.start()]):
                continue
            if any(
                fam == family
                and math.hypot(atom.nx - ix, atom.ny - iy) <= 0.03
                for ix, iy, fam in kds_inserts
            ):
                continue
            family_counts[family] = family_counts.get(family, 0) + 1
            family_codes.setdefault(family, set()).add(code)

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
    desc_table = _locate_description_table(sheet)
    if desc_table is not None:
        rects.append(desc_table["bbox"])
    for strip in _locate_floor_chart_strips(sheet, sheet_category=sheet_category, sub_views=sub_views):
        hdr: DwgTextAtom = strip["hdr"]
        s_left: float = strip["strip_left"]
        s_right: float = strip["strip_right"]
        s_bot: float = strip["bot_y"]
        s_atoms: List[DwgTextAtom] = strip["atoms"]
        stop_ys = sorted(
            {
                round(a.ny, 5)
                for a in s_atoms
                if s_left <= a.nx < s_right
                and abs(a.nx - hdr.nx) <= 0.025
                and hdr.ny + 0.002 < a.ny < s_bot
                and re.fullmatch(r"\d{1,3}", a.text.strip())
                and 1 <= int(a.text.strip()) <= 160
            }
        )
        if stop_ys:
            diffs = [b - a for a, b in zip(stop_ys, stop_ys[1:]) if (b - a) > 0.002]
            row_pitch = statistics.median(diffs) if diffs else 0.02
            last_stop_y = stop_ys[0]
            max_gap = max(0.08, row_pitch * 3.5)
            for y_val in stop_ys[1:]:
                if (y_val - last_stop_y) > max_gap:
                    break
                last_stop_y = y_val
            tight_bot = min(s_bot, last_stop_y + row_pitch)
        else:
            tight_bot = min(s_bot, hdr.ny + 0.06)
        rects.append(
            (
                round(_clamp01(s_left), 4),
                round(_clamp01(hdr.ny - 0.05), 4),
                round(_clamp01(s_right), 4),
                round(_clamp01(tight_bot), 4),
            )
        )
    return rects
