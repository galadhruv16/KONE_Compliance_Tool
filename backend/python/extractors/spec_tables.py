import re
from typing import Any, Dict, List, Optional, Tuple

from extractors.tokens import (
    SpatialToken,
    cluster_1d_centers,
    parse_numeric_and_unit,
)
from pdf_utils import expand_lift_token_or_range


SPEC_ROW_RULES: List[Tuple[str, List[str]]] = [
    ("riser_fuses_lighting", ["riser fuses for separate lighting"]),
    ("short_circuit_lighting", ["short circuit current, lighting"]),
    ("short_circuit_mains", ["short circuit current, mains"]),
    ("equipment_number", ["equipment number", "equinment number"]),
    ("safety_code", ["safety code", "sofety code", "safely code"]),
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

REACTION_ROW_RULES: List[Tuple[str, str, str, str]] = [
    ("reaction_mr_rm5", "MR Reaction RM5", "MR", r"^rm5\b"),
    ("reaction_mr_rm6", "MR Reaction RM6", "MR", r"^rm6\b"),
    ("reaction_mr_rm7", "MR Reaction RM7", "MR", r"^rm7\b"),
    ("reaction_mr_rm8", "MR Reaction RM8", "MR", r"^rm8\b"),
    ("reaction_mr_rm9", "MR Reaction RM9", "MR", r"^rm9\b"),
    ("reaction_mr_rm10", "MR Reaction RM10", "MR", r"^rm10\b"),
    ("reaction_pit_rp1", "Pit Reaction RP1", "PIT", r"^rp1\b"),
    ("reaction_pit_rp2", "Pit Reaction RP2", "PIT", r"^rp2\b"),
    ("reaction_pit_rp3", "Pit Reaction RP3", "PIT", r"^rp3\b"),
    ("reaction_pit_rp4", "Pit Reaction RP4", "PIT", r"^rp4\b"),
    ("reaction_pit_rp5_upwards", "Pit Reaction RP5-Upwards", "PIT", r"^rp5\b"),
    ("guide_rail_fx_car", "Guide Rail Force Fx car", "RAIL", r"^fx\s*car\b"),
    ("guide_rail_fy_car", "Guide Rail Force Fy car", "RAIL", r"^fy\s*car\b"),
    ("guide_rail_fx_cwt", "Guide Rail Force Fx cwt", "RAIL", r"^fx\s*cwt\b"),
    ("guide_rail_fy_cwt", "Guide Rail Force Fy cwt", "RAIL", r"^fy\s*cwt\b"),
]


def match_spec_canonical_key(label: str) -> Optional[str]:
    low = re.sub(r"\s+", " ", label.strip().lower())
    for key, patterns in SPEC_ROW_RULES:
        for pat in patterns:
            if pat in low:
                return key
    return None


def parse_spec_table_from_tokens(
    tokens: List[SpatialToken],
    page_number: int,
    default_elevators: List[str],
    extraction_method: str,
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

    neighbor_toks = [
        t
        for t in tokens
        if t.cx >= 0.30
        and t.cy <= anchor_y + 0.25
        and re.search(
            r"import[ao]nt\s*inform|all\s+the\s+items\s+mark|electrical\s+schem|key\s+plan",
            t.text,
            re.IGNORECASE,
        )
    ]
    table_right_bound = (
        max(0.35, min(0.58, min(t.x0 for t in neighbor_toks) - 0.010))
        if neighbor_toks
        else 0.48
    )

    candidates = [t for t in tokens if t.cx <= table_right_bound + 0.015 and t.cy <= 0.88]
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


def parse_authority_clearance_table(
    tokens: List[SpatialToken],
    page_number: int,
    default_elevators: List[str],
    extraction_method: str,
) -> List[Dict[str, Any]]:
    """
    Parse KONE's 'HEADROOM & PIT DIMENSIONS' (EN81-20) table typically found on A-sheets.
    Handles OCR punctuation slips like '1.5.2.5.6.2' or '(0)' for '(a)'.
    """
    hdr_toks = [
        t
        for t in tokens
        if re.search(r"headroom\s*&\s*pit|clause\s*\(en\)", t.text, re.IGNORECASE)
        and t.cx >= 0.50
        and t.cy >= 0.40
    ]
    if not hdr_toks:
        return []

    hdr_y = min(t.cy for t in hdr_toks)
    region_toks = [t for t in tokens if t.cx >= 0.72 and hdr_y - 0.01 <= t.cy <= hdr_y + 0.28]
    if not region_toks:
        return []

    actual_hdrs = [t for t in region_toks if t.text.strip().upper() == "ACTUAL"]
    min_hdrs = [t for t in region_toks if t.text.strip().upper() == "MINIMUM"]
    clause_hdrs = [t for t in region_toks if "clause" in t.text.lower()]
    if not actual_hdrs:
        return []

    actual_x = actual_hdrs[0].cx
    min_x = min_hdrs[0].cx if min_hdrs else actual_x + 0.08
    clause_y = clause_hdrs[0].cy if clause_hdrs else actual_hdrs[0].cy

    hdr_lifts: List[str] = []
    for t in region_toks:
        if hdr_y <= t.cy <= actual_hdrs[0].cy + 0.01:
            for lid in expand_lift_token_or_range(t.text, from_equipment_field=True):
                if lid not in hdr_lifts:
                    hdr_lifts.append(lid)
    scope = (
        list(default_elevators)
        if len(default_elevators) > 1 and (not hdr_lifts or any(l in default_elevators for l in hdr_lifts))
        else (hdr_lifts or list(default_elevators))
    )

    body_toks = sorted(
        [t for t in region_toks if t.cy > max(clause_y, actual_hdrs[0].cy) + 0.004],
        key=lambda t: (t.cy, t.cx),
    )

    rows_y: List[List[SpatialToken]] = []
    for tok in body_toks:
        if "layout approved" in tok.text.lower() or "date:" in tok.text.lower():
            break
        if not rows_y or abs(tok.cy - rows_y[-1][0].cy) > 0.0055:
            rows_y.append([tok])
        else:
            rows_y[-1].append(tok)

    extracted: List[Dict[str, Any]] = []
    seen_keys = set()
    clause_row_pat = re.compile(r"^(\d{1,2})\s*\.\s*(5\.\d[\d.a-zA-Z()]*)", re.IGNORECASE)

    for grp in rows_y:
        grp_s = sorted(grp, key=lambda t: t.cx)
        left_toks = [t for t in grp_s if t.cx < actual_x - 0.025]
        if not left_toks:
            continue
        left_joined = " ".join(t.text.strip() for t in left_toks)
        m_row = clause_row_pat.match(left_joined)
        if not m_row:
            continue

        row_idx = m_row.group(1)
        clause_raw = m_row.group(2)
        canon_key = f"en81_row_{row_idx}"
        if canon_key in seen_keys:
            continue

        val_toks = [t for t in grp_s if t.cx >= actual_x - 0.022]
        if not val_toks:
            continue
        actual_toks = [t for t in val_toks if abs(t.cx - actual_x) <= 0.032]
        if not actual_toks and any("refuge" in t.text.lower() for t in val_toks):
            raw_val = " ".join(t.text.strip() for t in val_toks if "refuge" in t.text.lower() or "x" in t.text.lower()).strip()
            num_val, unit = (None, None)
        elif actual_toks:
            raw_val = actual_toks[0].text.strip()
            if abs(actual_toks[0].cx - min_x) < abs(actual_toks[0].cx - actual_x):
                continue
            num_val, unit = parse_numeric_and_unit(raw_val)
            if num_val is not None and not unit:
                unit = "mm"
                raw_val = f"{int(num_val) if float(num_val).is_integer() else num_val} mm"
        else:
            continue

        seen_keys.add(canon_key)
        extracted.append(
            {
                "parameterName": f"EN81 Clearance {row_idx} ({clause_raw})",
                "canonicalKey": canon_key,
                "elevatorScope": scope,
                "rawValue": raw_val,
                "numericValue": num_val,
                "unit": unit,
                "sourcePage": page_number,
                "sourceRegion": "SPEC_TABLE",
                "extractionMethod": extraction_method,
                "confidence": 0.92 if extraction_method != "RAPIDOCR_CROP" else 0.86,
            }
        )

    return extracted


def parse_reaction_loads_tables(
    tokens: List[SpatialToken],
    page_number: int,
    default_elevators: List[str],
    extraction_method: str,
) -> List[Dict[str, Any]]:
    """
    Parse KONE's 'MAXIMUM REACTION LOADS' (Machine Room RM5..RM10 & Pit RP1..RP5) and
    'Guide Rail Force' (Fx/Fy car & cwt) tables on either B-sheets or combined I-sheets.
    Handles 1-column per-lift tables and multi-column grouped tables (e.g. Approved I-5).
    """
    anchors = [
        t
        for t in tokens
        if re.search(r"maximum\s*reaction|reaction\s*loads|guide\s*rail\s*force", t.text, re.IGNORECASE)
    ]
    row_hints = [
        t
        for t in tokens
        if any(re.match(pat, t.text.strip(), re.IGNORECASE) for _, _, _, pat in REACTION_ROW_RULES)
    ]
    if not anchors and not row_hints:
        return []

    extracted: List[Dict[str, Any]] = []
    seen_entries = set()

    zone_bounds: List[Tuple[float, float]] = []
    if any(t.cx >= 0.72 for t in anchors + row_hints):
        zone_bounds.append((0.74, 1.0))
    if any(t.cx < 0.72 for t in anchors + row_hints):
        zone_bounds.append((0.30, 0.70))

    for x_min, x_max in zone_bounds:
        z_toks = [t for t in tokens if x_min <= t.cx <= x_max and t.cy >= 0.25 and t.cy <= 0.89]
        if not z_toks:
            continue

        openings_hdr = [t for t in z_toks if re.match(r"^openings$", t.text.strip(), re.I)]
        openings_x = openings_hdr[0].x0 - 0.008 if openings_hdr else x_max

        z_toks = [t for t in z_toks if t.cx <= openings_x]
        rows_y: List[List[SpatialToken]] = []
        for tok in sorted(z_toks, key=lambda t: (t.cy, t.cx)):
            if not rows_y or abs(tok.cy - rows_y[-1][0].cy) > 0.0065:
                rows_y.append([tok])
            else:
                rows_y[-1].append(tok)

        col_centers: List[float] = []
        col_scopes: List[List[str]] = []
        pending_hdr_tokens: List[SpatialToken] = []

        for grp in rows_y:
            grp_s = sorted(grp, key=lambda t: t.cx)
            joined_low = " ".join(t.text.lower() for t in grp_s)

            if re.search(r"equ[iprnuaewlmo]*m[aeo]n[tl]\s*n[uv]mb", joined_low):
                pending_hdr_tokens = [
                    t for t in grp_s if not re.search(r"equ[iprnuaewlmo]*m[aeo]n[tl]", t.text, re.I)
                ]
                continue

            if re.search(r"in\s+m[ao]ch[il][nm]{1,2}e\s+r[oopm]{2,4}", joined_low) and any(
                expand_lift_token_or_range(re.sub(r"\b7(\d-PE)", r"T\1", t.text, flags=re.I))
                for t in grp_s
            ):
                pending_hdr_tokens.extend(
                    t
                    for t in grp_s
                    if expand_lift_token_or_range(re.sub(r"\b7(\d-PE)", r"T\1", t.text, flags=re.I))
                )
                continue

            if re.search(r"\bload\b", joined_low) and re.search(r"\bkn\b", joined_low):
                kn_toks = sorted([t for t in grp_s if t.text.strip().upper() == "KN"], key=lambda t: t.cx)
                if kn_toks:
                    col_centers = [t.cx for t in kn_toks]
                    col_scopes = []
                    for c_x in col_centers:
                        matched_lifts: List[str] = []
                        for ht in pending_hdr_tokens:
                            if abs(ht.cx - c_x) <= 0.045 or len(col_centers) == 1:
                                hdr_norm = re.sub(r"\b7(\d-PE)", r"T\1", ht.text, flags=re.I)
                                for lid in expand_lift_token_or_range(hdr_norm, from_equipment_field=True):
                                    if lid not in matched_lifts:
                                        matched_lifts.append(lid)
                        col_scopes.append(matched_lifts or list(default_elevators))
                continue

            matched_rule: Optional[Tuple[str, str, str, str]] = None
            label_tok: Optional[SpatialToken] = None
            for tok in grp_s:
                for rule in REACTION_ROW_RULES:
                    if re.match(rule[3], tok.text.strip(), re.IGNORECASE):
                        matched_rule = rule
                        label_tok = tok
                        break
                if matched_rule:
                    break

            if not matched_rule or not label_tok:
                continue

            canon_key, param_label, _, _ = matched_rule
            val_toks = [
                t
                for t in grp_s
                if t.cx > label_tok.cx + 0.015 and re.match(r"^[+-]?\d+(?:\.\d+)?$", t.text.strip())
            ]
            if not val_toks:
                continue

            if not col_centers:
                col_centers = [val_toks[0].cx]
                col_scopes = [list(default_elevators)]

            for vt in val_toks:
                nearest_idx = min(range(len(col_centers)), key=lambda i: abs(vt.cx - col_centers[i]))
                if abs(vt.cx - col_centers[nearest_idx]) > 0.045:
                    continue
                scope = col_scopes[nearest_idx] if nearest_idx < len(col_scopes) else list(default_elevators)
                raw_num = vt.text.strip()
                num_val = float(raw_num)
                dedupe = (canon_key, tuple(scope), raw_num)
                if dedupe in seen_entries:
                    continue
                seen_entries.add(dedupe)
                extracted.append(
                    {
                        "parameterName": param_label,
                        "canonicalKey": canon_key,
                        "elevatorScope": scope,
                        "rawValue": f"{raw_num} kN",
                        "numericValue": num_val,
                        "unit": "kN",
                        "sourcePage": page_number,
                        "sourceRegion": "SPEC_TABLE",
                        "extractionMethod": extraction_method,
                        "confidence": 0.92 if extraction_method != "RAPIDOCR_CROP" else 0.85,
                    }
                )

    return extracted
