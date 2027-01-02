import os
import re
from typing import Any, Dict, List, Optional, Set, Tuple

import cv2
import numpy as np

from extractors.tokens import (
    SpatialToken,
    cluster_1d_centers,
    has_cell_ink,
    ocr_flags,
    parse_numeric_and_unit,
    render_crop_bgr,
    strip_table_gridlines,
)
from pdf_utils import expand_lift_token_or_range, extract_slot_lift_ids
from rule_pack import get_g_spec_bounds, get_g_spec_rules


SPEC_ROW_RULES: List[Tuple[str, List[str]]] = get_g_spec_rules()

_STOP_SECTION_RE = re.compile(
    r"\b(?:motor|traction\s*mach|electrical\s*(?:req|data|spec|param)|power\s*supply|shaft\s*light|pit\s*light|hoistway\s*light|lighting\s*circuit|main\s*switch|reaction\s*load)\b",
    re.IGNORECASE,
)

_EN81_SECTION_RE = re.compile(
    r"\ben\s*81[- ]?20\b.*\b(?:headroom|pit|clearance|refuge)\b",
    re.IGNORECASE,
)

_OUT_OF_SCOPE_LABEL_RE = re.compile(
    r"\b(?:headroom|pit\s*depth|clearance|refuge)\b",
    re.IGNORECASE,
)

_UNIT_END_RE = re.compile(r"(?:mm|kg|m/s[2²]?|m[2²]|m|deg|°|%)$", re.IGNORECASE)

_G_SPEC_BOUNDS: Dict[str, Tuple[float, Optional[float]]] = get_g_spec_bounds()
_GARBAGE_EQUIP_RE = re.compile(r"^\d+\.\s*[A-Za-z]$")
_ACCEL_UNIT_NOISE_RE = re.compile(r"m/s\s*(?:\{\}\$|\^2|2\$|\$)", re.IGNORECASE)


def _get_ocr_verify_threshold() -> float:
    raw = os.environ.get("GAD_OCR_VERIFY_THRESHOLD", "0.88").strip()
    try:
        val = float(raw)
        if 0.0 < val <= 1.0:
            return val
    except ValueError:
        pass
    return 0.88


def _normalize_accel_value(raw_val: str) -> Tuple[str, bool]:
    cleaned = _ACCEL_UNIT_NOISE_RE.sub("m/s²", raw_val)
    return cleaned, cleaned != raw_val


def _is_valid_equipment_number(raw_val: str) -> bool:
    stripped = raw_val.strip()
    if not stripped or _GARBAGE_EQUIP_RE.match(stripped):
        return False
    alnum_len = len(re.sub(r"[^A-Za-z0-9]", "", stripped))
    return alnum_len >= 3


def _build_roster_alias_map(
    confirmed_roster: Optional[List[Dict[str, Any]]],
) -> Tuple[Dict[str, str], Dict[str, str]]:
    alias_to_canon: Dict[str, str] = {}
    sap_to_canon: Dict[str, str] = {}
    if not confirmed_roster:
        return alias_to_canon, sap_to_canon
    for entry in confirmed_roster:
        if not isinstance(entry, dict):
            continue
        canon = str(entry.get("canonicalId") or "").strip().upper()
        if not canon:
            continue
        alias_to_canon[re.sub(r"[^A-Z0-9]", "", canon)] = canon
        for alias in entry.get("aliases") or []:
            key = re.sub(r"[^A-Z0-9]", "", str(alias or "").upper())
            if key:
                alias_to_canon[key] = canon
        for sap in entry.get("sapNumbers") or []:
            s_key = re.sub(r"[^A-Z0-9]", "", str(sap or "").upper())
            if s_key:
                sap_to_canon[s_key] = canon
    return alias_to_canon, sap_to_canon


def _is_valid_g_spec_value(
    canon_key: str, raw_label: str, raw_val: str, num_val: Optional[float], unit: Optional[str]
) -> bool:
    if canon_key == "equipment_number":
        return _is_valid_equipment_number(raw_val)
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
    if bounds:
        if num_val is None:
            return canon_key == "car_entrances"
        lo, hi = bounds
        return num_val >= lo and (hi is None or num_val <= hi)
    return True


def _infer_unit_from_label(canon_key: str, raw_label: str, unit: Optional[str]) -> Optional[str]:
    if unit:
        return unit
    low_lbl = raw_label.lower()
    if canon_key == "travel" and re.search(r"\(\s*m\s*\)|\bin\s+m\b|\bmeters?\b", low_lbl):
        return "m"
    if canon_key == "rated_speed" and re.search(r"\(\s*m/min\s*\)|\bm/min\b", low_lbl):
        return "m/min"
    return unit


def match_spec_canonical_key(label: str) -> Optional[str]:
    low = re.sub(r"\s+", " ", label.strip().lower())
    for key, patterns in SPEC_ROW_RULES:
        if key == "travel":
            if len(low) > 38 or "point of" in low:
                continue
        for pat in patterns:
            if pat in low:
                return key
    return None


def _is_red_ink_crop(bgr: np.ndarray) -> bool:
    """Detect red-pen markup dominance (R > 150 and R - max(G,B) > 60 covering > 5% of crop)."""
    if bgr.size == 0 or bgr.ndim < 3:
        return False
    b_ch = bgr[:, :, 0].astype(np.int16)
    g_ch = bgr[:, :, 1].astype(np.int16)
    r_ch = bgr[:, :, 2].astype(np.int16)
    red_mask = (r_ch > 150) & ((r_ch - np.maximum(g_ch, b_ch)) > 60)
    return float(np.mean(red_mask)) > 0.05


def _merge_cell_line_fragments(
    col_toks: List[SpatialToken],
) -> List[Tuple[str, Tuple[float, float, float, float], float, float]]:
    """
    Merge adjacent same-line OCR fragments (vertical overlap >= 50% and horizontal gap <= 0.012)
    into a single candidate before validation, while keeping separate complete unit-bearing values apart.
    Returns list of (merged_text, bbox, min_confidence, center_y).
    """
    if not col_toks:
        return []
    ordered = sorted(col_toks, key=lambda t: (t.x0, t.cy))
    groups: List[List[SpatialToken]] = [[ordered[0]]]
    for tok in ordered[1:]:
        prev = groups[-1][-1]
        prev_h = max(prev.y1 - prev.y0, 1e-6)
        cur_h = max(tok.y1 - tok.y0, 1e-6)
        v_overlap = max(0.0, min(prev.y1, tok.y1) - max(prev.y0, tok.y0))
        h_gap = tok.x0 - prev.x1
        both_complete_vals = bool(
            _UNIT_END_RE.search(prev.text.strip()) and re.match(r"^\d", tok.text.strip())
        )
        if v_overlap >= 0.50 * min(prev_h, cur_h) and h_gap <= 0.012 and not both_complete_vals:
            groups[-1].append(tok)
        else:
            groups.append([tok])

    merged: List[Tuple[str, Tuple[float, float, float, float], float, float]] = []
    for grp in groups:
        parts: List[str] = []
        for tok in grp:
            t = tok.text.strip()
            if not t:
                continue
            if not parts:
                parts.append(t)
            elif parts[-1].endswith((":", "/")) or t.startswith(("/", "%")):
                parts[-1] = parts[-1] + t
            else:
                parts.append(t)
        txt = " ".join(parts).strip()
        if not txt:
            continue
        bbox = (
            min(t.x0 for t in grp),
            min(t.y0 for t in grp),
            max(t.x1 for t in grp),
            max(t.y1 for t in grp),
        )
        conf = min(getattr(t, "confidence", 1.0) for t in grp)
        cy = sum(t.cy for t in grp) / len(grp)
        merged.append((txt, bbox, conf, cy))
    return merged


def parse_spec_table_from_tokens(
    tokens: List[SpatialToken],
    page_number: int,
    default_elevators: List[str],
    extraction_method: str,
    cell_recrop_ctx: Optional[Tuple[Any, int, float, Any]] = None,
    warnings: Optional[List[str]] = None,
    table_grid: Optional[Dict[str, Any]] = None,
    confirmed_roster: Optional[List[Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    """
    Parse KONE's TECHNICAL SPECIFICATION FOR ELEVATOR multi-column table dynamically.
    Handles 1, 2, 3, or more columns cleanly using anchor-relative bounds, optional
    detected table grid coordinates (`colXs`/`rowYs`), and structural column centers.

    Conflict primary selection rule (when a cell contains multiple distinct valid values):
      1. Prefer non-red (printed/black) ink over red-pen markup when image crop inspection is available.
      2. Otherwise prefer higher OCR/native token confidence.
      3. Otherwise prefer the top-most value (min normalized cy), then left-most.
    """
    equip_toks = sorted(
        [
            t
            for t in tokens
            if re.search(r"equ[iprnuaewlmo]*m[aeo]nt\s*n[uv]mb", t.text, re.IGNORECASE)
            and 0.0 <= t.cx <= 0.95
            and t.cy <= 0.75
        ],
        key=lambda t: (t.cy, t.x0),
    )
    spec_title_toks = sorted(
        [
            t
            for t in tokens
            if "technical specification" in t.text.lower()
            and 0.0 <= t.cx <= 0.95
            and t.cy <= 0.75
        ],
        key=lambda t: (t.cy, t.x0),
    )
    if not equip_toks and not spec_title_toks:
        return []

    if table_grid and table_grid.get("bbox"):
        gx0, gy0, gx1, gy1 = [float(v) for v in table_grid["bbox"]]
        grid_equip = [
            t
            for t in equip_toks
            if (gx0 - 0.03) <= t.cx <= (gx1 + 0.03) and (gy0 - 0.03) <= t.cy <= (gy1 + 0.03)
        ]
        grid_title = [
            t
            for t in spec_title_toks
            if (gx0 - 0.03) <= t.cx <= (gx1 + 0.03) and (gy0 - 0.03) <= t.cy <= (gy1 + 0.03)
        ]
        if grid_equip:
            equip_toks = grid_equip
        if grid_title:
            spec_title_toks = grid_title

    anchor_tok: Optional[SpatialToken] = None
    if equip_toks and spec_title_toks:
        title_tok = spec_title_toks[0]
        matching_equip = next(
            (
                et
                for et in equip_toks
                if abs(et.cy - title_tok.cy) <= 0.08 and abs(et.x0 - title_tok.x0) <= 0.12
            ),
            None,
        )
        anchor_tok = matching_equip if matching_equip is not None else title_tok
    else:
        anchor_tok = equip_toks[0] if equip_toks else spec_title_toks[0]

    anchor_y = anchor_tok.cy
    anchor_x0 = anchor_tok.x0

    cand_grid_ys = [float(y) for y in (table_grid.get("rowYs") or [])] if table_grid else []
    if len(cand_grid_ys) >= 4 and cand_grid_ys[0] - 0.05 <= anchor_y <= cand_grid_ys[-1]:
        max_y_bound = max(0.88, min(0.96, cand_grid_ys[-1] + 0.01))
    elif anchor_y > 0.45:
        max_y_bound = 0.94
    else:
        max_y_bound = 0.88

    max_scan_right = min(0.98, anchor_x0 + 0.65)
    min_val_x = anchor_x0 + 0.09

    _NEIGHBOR_RE = re.compile(
        r"import[ao]nt\s*inform|all\s+the\s+items\s+mark|electrical\s+schem|key\s+plan",
        re.IGNORECASE,
    )

    def _collect_headers(bound_right: float) -> List[SpatialToken]:
        seen_ids: Set[int] = set()
        hdrs: List[SpatialToken] = []
        for t in tokens:
            if not (
                t.cy <= max_y_bound
                and t.cx > anchor_x0 + 0.08
                and t.cx <= bound_right
                and not (t.cy <= 0.045 and re.fullmatch(r"\d{1,2}|[A-H]", t.text.strip()))
                and "technical specification" not in t.text.lower()
                and not _NEIGHBOR_RE.search(t.text)
            ):
                continue
            near_anchor = abs(t.cy - anchor_y) <= 0.024
            near_title = bool(spec_title_toks) and abs(t.cy - spec_title_toks[0].cy) <= 0.022
            if (near_anchor or near_title) and id(t) not in seen_ids:
                seen_ids.add(id(t))
                hdrs.append(t)
        return hdrs

    provisional_hdrs = _collect_headers(max_scan_right)
    provisional_lift_xs = [
        t.cx
        for t in provisional_hdrs
        if t.cx >= min_val_x and extract_slot_lift_ids(t.text)
    ]
    provisional_val_xs = [
        t.cx
        for t in tokens
        if anchor_y + 0.008 <= t.cy <= anchor_y + 0.32
        and min_val_x <= t.cx <= max_scan_right
        and not _NEIGHBOR_RE.search(t.text)
    ]
    provisional_hdr_xs = provisional_lift_xs or [
        t.cx for t in provisional_hdrs if t.cx >= min_val_x
    ]
    provisional_cols = cluster_1d_centers(
        provisional_hdr_xs if provisional_hdr_xs else provisional_val_xs, gap=0.038
    )
    if not provisional_cols:
        return []

    last_provisional_col = max(provisional_cols)
    neighbor_min_x = (
        max(anchor_x0 + 0.19, last_provisional_col + 0.02)
        if provisional_lift_xs
        else anchor_x0 + 0.19
    )
    neighbor_toks = [
        t
        for t in tokens
        if t.x0 >= neighbor_min_x
        and (anchor_y - 0.015) <= t.cy <= (anchor_y + 0.25)
        and "technical specification" not in t.text.lower()
        and _NEIGHBOR_RE.search(t.text)
    ]

    struct_floor = (
        max(0.35, anchor_x0 + 0.32)
        if len(provisional_cols) >= 2
        else max(0.22, anchor_x0 + 0.19)
    )
    if neighbor_toks:
        table_right_bound = max(
            struct_floor,
            min(max_scan_right, min(t.x0 for t in neighbor_toks) - 0.008),
        )
    else:
        table_right_bound = min(0.98, max(struct_floor, anchor_x0 + 0.55))

    if len(provisional_cols) >= 2:
        table_right_bound = max(table_right_bound, last_provisional_col + 0.04)

    header_row_toks = _collect_headers(table_right_bound - 0.004)
    value_row_xs = [
        t.cx
        for t in tokens
        if anchor_y + 0.008 <= t.cy <= anchor_y + 0.32
        and min_val_x <= t.cx <= table_right_bound - 0.004
        and not _NEIGHBOR_RE.search(t.text)
    ]
    lift_header_xs = [
        t.cx
        for t in header_row_toks
        if t.cx >= min_val_x
        and extract_slot_lift_ids(t.text)
    ]
    header_xs = lift_header_xs or [
        t.cx for t in header_row_toks if t.cx >= min_val_x
    ]
    col_centers = cluster_1d_centers(header_xs if header_xs else value_row_xs, gap=0.038)

    grid_col_xs: List[float] = []
    grid_row_ys: List[float] = []
    col_bounds: Optional[List[Tuple[float, float]]] = None
    if table_grid:
        cand_xs = [float(x) for x in (table_grid.get("colXs") or [])]
        cand_ys = [float(y) for y in (table_grid.get("rowYs") or [])]
        if (
            len(cand_xs) >= 3
            and len(cand_ys) >= 4
            and cand_xs[0] - 0.05 <= anchor_x0 <= cand_xs[-2] + 0.05
            and cand_ys[0] - 0.05 <= anchor_y <= cand_ys[-1]
        ):
            grid_col_xs = cand_xs
            grid_row_ys = cand_ys
            if col_centers:
                bounds_for_cols: List[Tuple[float, float]] = []
                all_bracketed = True
                for cc in col_centers:
                    matched_span = next(
                        (
                            (grid_col_xs[j], grid_col_xs[j + 1])
                            for j in range(len(grid_col_xs) - 1)
                            if (grid_col_xs[j] - 0.005) <= cc <= (grid_col_xs[j + 1] + 0.005)
                            and (grid_col_xs[j + 1] - grid_col_xs[j]) <= 0.24
                        ),
                        None,
                    )
                    if matched_span is None:
                        all_bracketed = False
                        break
                    bounds_for_cols.append(matched_span)
                if all_bracketed and bounds_for_cols:
                    col_bounds = bounds_for_cols
            else:
                data_spans = [
                    (grid_col_xs[j], grid_col_xs[j + 1])
                    for j in range(1, len(grid_col_xs) - 1)
                    if (grid_col_xs[j] + grid_col_xs[j + 1]) * 0.5 >= min_val_x
                    and (grid_col_xs[j + 1] - grid_col_xs[j]) <= 0.24
                ]
                if data_spans:
                    col_bounds = data_spans
                    col_centers = [(gx0 + gx1) * 0.5 for gx0, gx1 in data_spans]

    if not col_centers:
        return []

    if col_bounds:
        max_col_x = max(table_right_bound + 0.01, col_bounds[-1][1] + 0.01)
        label_x_max = col_bounds[0][0] - 0.002
    else:
        max_col_x = min(table_right_bound + 0.01, max(col_centers) + 0.055)
        label_x_max = min(col_centers) - 0.032

    label_x1s = sorted(
        t.x1
        for t in tokens
        if t.cy >= (anchor_y - 0.01)
        and t.cy <= max_y_bound
        and t.x0 <= anchor_x0 + 0.045
        and t.cx <= label_x_max
        and match_spec_canonical_key(t.text) is not None
    )
    if label_x1s:
        p90_idx = min(len(label_x1s) - 1, int(0.90 * len(label_x1s)))
        label_col_x1 = min(label_x_max, label_x1s[p90_idx])
    else:
        label_col_x1 = label_x_max

    stop_section_ys = [
        t.cy
        for t in tokens
        if t.cy > anchor_y + 0.05
        and t.x0 <= anchor_x0 + 0.045
        and t.cx <= label_col_x1 + 0.01
        and not re.match(r"^\d+\.", t.text.strip())
        and (_STOP_SECTION_RE.search(t.text) or _EN81_SECTION_RE.search(t.text))
    ]
    max_table_y = min(min(stop_section_ys) - 0.005, max_y_bound) if stop_section_ys else max_y_bound

    candidates = [t for t in tokens if t.cx <= table_right_bound + 0.015 and t.cy <= max_table_y]
    if not candidates:
        return []

    alias_to_canon, sap_to_canon = _build_roster_alias_map(confirmed_roster)
    ocr_verify_threshold = _get_ocr_verify_threshold()

    col_elevators_raw: List[List[str]] = [[] for _ in col_centers]
    for h_t in header_row_toks:
        if h_t.cx < label_x_max:
            continue
        if col_bounds:
            nearest_i = next(
                (i for i, (bx0, bx1) in enumerate(col_bounds) if (bx0 - 0.01) <= h_t.cx <= (bx1 + 0.01)),
                min(range(len(col_centers)), key=lambda i: abs(h_t.cx - col_centers[i])),
            )
            bx0, bx1 = col_bounds[nearest_i]
            if not ((bx0 - 0.01) <= h_t.cx <= (bx1 + 0.01)):
                continue
        else:
            nearest_i = min(range(len(col_centers)), key=lambda i: abs(h_t.cx - col_centers[i]))
            if abs(h_t.cx - col_centers[nearest_i]) > 0.048:
                continue
        compact_hdr = re.sub(r"[^A-Z0-9]", "", h_t.text.upper())
        if compact_hdr and compact_hdr in alias_to_canon:
            mapped_canon = alias_to_canon[compact_hdr]
            if mapped_canon not in col_elevators_raw[nearest_i]:
                col_elevators_raw[nearest_i].append(mapped_canon)
            continue
        for l_id in extract_slot_lift_ids(h_t.text):
            l_compact = re.sub(r"[^A-Z0-9]", "", l_id.upper())
            resolved_id = alias_to_canon.get(l_compact, l_id)
            if resolved_id not in col_elevators_raw[nearest_i]:
                col_elevators_raw[nearest_i].append(resolved_id)

    claimed_elsewhere = [set(c) for c in col_elevators_raw]
    col_elevators: List[List[str]] = []
    for idx, lifts in enumerate(col_elevators_raw):
        if lifts:
            col_elevators.append(sorted(set(lifts)))
        else:
            others = set().union(*(claimed_elsewhere[j] for j in range(len(col_centers)) if j != idx))
            rem = [d for d in default_elevators if d not in others]
            if not rem and len(col_centers) == 1 and len(default_elevators) == 1:
                col_elevators.append(list(default_elevators))
            else:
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
        if canon_key is None or _OUT_OF_SCOPE_LABEL_RE.search(raw_label):
            continue
        if len(raw_label) > 65 or re.match(r"^\d+\.", raw_label):
            continue
        right_vals = [t for t in grp_sorted if t.cx > label_x_max]
        if not right_vals and cell_recrop_ctx is None:
            continue

        col_tok_buckets: Dict[int, List[SpatialToken]] = {}
        for val_tok in right_vals:
            if re.fullmatch(r"\d{1,2}\.", val_tok.text.strip()):
                continue
            if col_bounds:
                nearest_idx = next(
                    (
                        i
                        for i, (bx0, bx1) in enumerate(col_bounds)
                        if (bx0 - 0.005) <= val_tok.cx <= (bx1 - 0.001) and val_tok.x0 < bx1
                    ),
                    None,
                )
                if nearest_idx is None:
                    continue
            else:
                nearest_idx = min(
                    range(len(col_centers)), key=lambda i: abs(val_tok.cx - col_centers[i])
                )
                dist_x = abs(val_tok.cx - col_centers[nearest_idx])
                if dist_x > 0.055:
                    continue
            if not val_tok.text.strip():
                continue
            col_tok_buckets.setdefault(nearest_idx, []).append(val_tok)

        col_valid_tokens: Dict[
            int, List[Tuple[str, Optional[float], Optional[str], Tuple[float, float, float, float], float, float, bool]]
        ] = {}
        for col_idx, bucket in col_tok_buckets.items():
            for raw_val, bbox, conf, cy in _merge_cell_line_fragments(bucket):
                was_norm = False
                if canon_key == "rated_speed":
                    raw_val = re.sub(r"\bm/s[A-Za-z]\b", "m/s", raw_val, flags=re.IGNORECASE)
                elif canon_key == "accel_rate":
                    raw_val, was_norm = _normalize_accel_value(raw_val)
                num_val, unit = parse_numeric_and_unit(raw_val)
                unit = _infer_unit_from_label(canon_key, raw_label, unit)
                if not _is_valid_g_spec_value(canon_key, raw_label, raw_val, num_val, unit):
                    continue
                col_valid_tokens.setdefault(col_idx, []).append(
                    (raw_val, num_val, unit, bbox, conf, cy, was_norm)
                )

        matched_cols: Set[int] = set()
        for col_idx, items in col_valid_tokens.items():
            matched_cols.add(col_idx)
            scope = col_elevators[col_idx] or list(default_elevators)

            distinct_items: List[
                Tuple[str, Optional[float], Optional[str], Tuple[float, float, float, float], float, float, bool]
            ] = []
            distinct_sigs: List[Tuple[Optional[float], str]] = []
            for item in items:
                rv, nv, _, _, _, _, _ = item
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
                    distinct_items.append(item)

            has_conflict = len(distinct_items) > 1
            if has_conflict:
                def _primary_rank(
                    cand: Tuple[str, Optional[float], Optional[str], Tuple[float, float, float, float], float, float, bool],
                ) -> Tuple[int, float, float, float]:
                    _, _, _, bbox, conf, cy, _ = cand
                    is_red = 0
                    if cell_recrop_ctx is not None:
                        page_obj, rot_deg, sk_deg, _ = cell_recrop_ctx
                        try:
                            cand_bgr = render_crop_bgr(
                                page_obj, bbox, rot_deg, sk_deg, scale=3.0, max_side=400
                            )
                            is_red = 1 if _is_red_ink_crop(cand_bgr) else 0
                        except (ValueError, RuntimeError, cv2.error):
                            is_red = 0
                    return (is_red, -conf, cy, bbox[0])

                ordered_cands = sorted(distinct_items, key=_primary_rank)
                primary_item = ordered_cands[0]
            else:
                ordered_cands = distinct_items
                primary_item = distinct_items[0]

            primary_raw, primary_num, primary_unit, primary_bbox, primary_conf, _, primary_norm = primary_item
            distinct_raws = [it[0] for it in ordered_cands]

            if canon_key == "equipment_number" and sap_to_canon:
                sap_compact = re.sub(r"[^A-Z0-9]", "", primary_raw.upper())
                if sap_compact in sap_to_canon and not col_elevators_raw[col_idx]:
                    scope = [sap_to_canon[sap_compact]]

            dedupe_key = (
                (canon_key, tuple(scope), col_idx)
                if not col_elevators[col_idx]
                else (canon_key, tuple(scope), -1)
            )
            if dedupe_key in seen_entries:
                continue
            seen_entries.add(dedupe_key)

            real_conf = (
                round(max(0.0, min(0.99, float(primary_conf))), 3)
                if extraction_method == "RAPIDOCR_CROP"
                else 0.96
            )
            low_ocr_conf = (
                extraction_method == "RAPIDOCR_CROP" and float(primary_conf) < ocr_verify_threshold
            )
            needs_verify = has_conflict or low_ocr_conf or primary_norm
            note_parts: List[str] = []
            if has_conflict:
                note_parts.append(f"Multiple values detected in cell: {' | '.join(distinct_raws)}")
            if primary_norm:
                note_parts.append("Normalized OCR unit formatting")
            if low_ocr_conf:
                note_parts.append(
                    f"Low OCR confidence ({real_conf:.2f} < {ocr_verify_threshold:.2f}) — verify"
                )

            entry: Dict[str, Any] = {
                "parameterName": raw_label,
                "canonicalKey": canon_key,
                "elevatorScope": scope,
                "rawValue": primary_raw,
                "numericValue": primary_num,
                "unit": primary_unit,
                "sourcePage": page_number,
                "sourceRegion": "SPEC_TABLE",
                "sourceView": "TECH_SPEC_TABLE",
                "extractionMethod": extraction_method,
                "confidence": real_conf,
                "rectNorm": [
                    round(max(0.0, min(1.0, primary_bbox[0])), 4),
                    round(max(0.0, min(1.0, primary_bbox[1])), 4),
                    round(max(0.0, min(1.0, primary_bbox[2])), 4),
                    round(max(0.0, min(1.0, primary_bbox[3])), 4),
                ],
                "verificationStatus": "NEEDS_VERIFICATION" if needs_verify else "VERIFIED",
            }
            if note_parts:
                entry["verificationNote"] = "; ".join(note_parts)
            if has_conflict:
                entry["alternateValues"] = [rv for rv in distinct_raws if rv != primary_raw]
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
                cell_box = None
                if len(grid_col_xs) >= 2 and len(grid_row_ys) >= 2:
                    j_hit = next(
                        (
                            j
                            for j in range(len(grid_col_xs) - 1)
                            if (grid_col_xs[j] - 0.005) <= col_x <= (grid_col_xs[j + 1] + 0.005)
                            and (grid_col_xs[j + 1] - grid_col_xs[j]) <= 0.22
                        ),
                        None,
                    )
                    r_hit = next(
                        (
                            r
                            for r in range(len(grid_row_ys) - 1)
                            if (grid_row_ys[r] - 0.004) <= row_y <= (grid_row_ys[r + 1] + 0.004)
                            and (grid_row_ys[r + 1] - grid_row_ys[r]) <= 0.08
                        ),
                        None,
                    )
                    if j_hit is not None and r_hit is not None:
                        gx0, gx1 = grid_col_xs[j_hit], grid_col_xs[j_hit + 1]
                        gy0, gy1 = grid_row_ys[r_hit], grid_row_ys[r_hit + 1]
                        inset_x = 0.10 * (gx1 - gx0)
                        inset_y = 0.10 * (gy1 - gy0)
                        if (gx1 - gx0 - 2 * inset_x) > 0.006 and (gy1 - gy0 - 2 * inset_y) > 0.003:
                            cell_box = (
                                max(0.0, gx0 + inset_x),
                                max(0.0, gy0 + inset_y),
                                min(1.0, gx1 - inset_x),
                                min(1.0, gy1 - inset_y),
                            )
                if cell_box is None:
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
                    clean_bgr, stripped_any = strip_table_gridlines(cell_bgr)
                    if not has_cell_ink(clean_bgr):
                        continue
                    with ocr_flags(ocr_eng, use_det=False, use_cls=False, use_rec=True):
                        rec_out = ocr_eng(clean_bgr, use_det=False, use_cls=False, use_rec=True)
                    txts = getattr(rec_out, "txts", None)
                    scores = getattr(rec_out, "scores", None)
                    if not txts or not scores or float(scores[0]) < 0.80:
                        continue
                    rec_val = str(txts[0]).strip()
                    if not rec_val:
                        continue
                    if canon_key == "rated_speed":
                        rec_val = re.sub(r"\bm/s[A-Za-z]\b", "m/s", rec_val, flags=re.IGNORECASE)
                    elif canon_key == "accel_rate":
                        rec_val, _ = _normalize_accel_value(rec_val)
                    num_val, unit = parse_numeric_and_unit(rec_val)
                    unit = _infer_unit_from_label(canon_key, raw_label, unit)
                    if not _is_valid_g_spec_value(
                        canon_key, raw_label, rec_val, num_val, unit
                    ):
                        continue
                    scope = col_elevators[col_idx] or list(default_elevators)
                    dedupe_key = (
                        (canon_key, tuple(scope), col_idx)
                        if not col_elevators[col_idx]
                        else (canon_key, tuple(scope), -1)
                    )
                    if dedupe_key in seen_entries:
                        continue
                    seen_entries.add(dedupe_key)
                    rec_score = float(scores[0])
                    is_single_digit = len(re.sub(r"\D", "", rec_val)) <= 1
                    needs_verify = is_single_digit or rec_score < 0.92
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
                            "sourceView": "TECH_SPEC_TABLE",
                            "extractionMethod": "RAPIDOCR_CROP",
                            "confidence": round(min(0.95, rec_score), 3),
                            "rectNorm": [
                                round(max(0.0, min(1.0, cell_box[0])), 4),
                                round(max(0.0, min(1.0, cell_box[1])), 4),
                                round(max(0.0, min(1.0, cell_box[2])), 4),
                                round(max(0.0, min(1.0, cell_box[3])), 4),
                            ],
                            "verificationStatus": "NEEDS_VERIFICATION" if needs_verify else "VERIFIED",
                            "verificationNote": "Recovered via cell recognizer re-crop",
                        }
                    )
                except (ValueError, RuntimeError, cv2.error) as exc:
                    if warnings is not None:
                        warnings.append(
                            f"G-Sheet page {page_number}: cell re-crop failed for {canon_key} col {col_idx} ({type(exc).__name__})"
                        )
                    continue

    return extracted
