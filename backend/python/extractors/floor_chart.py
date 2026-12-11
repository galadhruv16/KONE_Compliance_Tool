import re
from typing import Any, Dict, List, Optional

from extractors.tokens import SpatialToken
from pdf_utils import expand_lift_token_or_range


def expand_floor_range_tokens(spec: Optional[str]) -> List[str]:
    if not spec:
        return []
    cleaned = re.sub(r"^\[[^\]]*\]\s*", "", spec.strip().upper()).replace("~", "-")
    if not cleaned or cleaned in {"-", "--", "N/A", "NONE"}:
        return []
    marks: List[str] = []
    for part in re.split(r"[;,/]+", cleaned):
        part = part.strip()
        if not part:
            continue
        m_101 = re.fullmatch(r"101(\d{2})", part)
        if m_101:
            part = m_101.group(1)
        m_clip = re.match(r"^-\s*(\d{1,3})$", part)
        if m_clip:
            end_n = int(m_clip.group(1))
            if 2 <= end_n <= 150:
                marks.extend(str(n) for n in range(1, end_n + 1))
            continue
        m = re.match(r"^(\d{1,3})\s*-\s*(\d{1,3})$", part)
        if m:
            start_n, end_n = int(m.group(1)), int(m.group(2))
            if 0 <= (end_n - start_n) <= 150:
                marks.extend(str(n) for n in range(start_n, end_n + 1))
        else:
            marks.append(part)
    return marks


def _find_floor_no_headers(tokens: List[SpatialToken]) -> List[SpatialToken]:
    """
    Locate 'Floor NO' anchor tokens cleanly, handling cases where RapidOCR splits 'Floor'
    and 'NO' across stacked boxes or where 'Floor NO' appears beside 'Floor Mark'.
    """
    direct = [
        t
        for t in tokens
        if re.search(r"fl[o0][oe]r\s*n[o0]", t.text, re.IGNORECASE)
        and "landing" not in t.text.lower()
    ]
    anchors = list(direct)

    floor_only = [t for t in tokens if re.fullmatch(r"fl[o0][oe]rs?", t.text.strip(), re.I)]
    no_only = [t for t in tokens if re.fullmatch(r"n[o0]\.?", t.text.strip(), re.I)]
    for ft in floor_only:
        if any(abs(ft.cx - a.cx) <= 0.025 and abs(ft.cy - a.cy) <= 0.025 for a in anchors):
            continue
        if any(abs(ft.cx - nt.cx) <= 0.025 and abs(ft.cy - nt.cy) <= 0.025 for nt in no_only):
            anchors.append(ft)

    mark_hdrs = [t for t in tokens if re.search(r"fl[o0][oe]r\s*m[ao]rk", t.text, re.I)]
    for mt in mark_hdrs:
        approx_x = mt.x0 - 0.044
        if not any(abs(approx_x - a.cx) <= 0.032 and abs(mt.cy - a.cy) <= 0.032 for a in anchors):
            has_col_digits = any(
                abs(t.cx - approx_x) <= 0.024 and t.cy > mt.cy + 0.01 and re.match(r"^\d{1,3}$", t.text.strip())
                for t in tokens
            )
            if has_col_digits:
                anchors.append(
                    SpatialToken(approx_x - 0.01, mt.y0, approx_x + 0.01, mt.y1, "Floor NO", mt.source)
                )

    return sorted(anchors, key=lambda t: t.cx)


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
    floor_no_hdrs = _find_floor_no_headers(tokens)
    if not floor_no_hdrs:
        return None

    hdr_y = floor_no_hdrs[0].cy
    hdr_band = [t for t in tokens if abs(t.cy - hdr_y) <= 0.025]

    col_floor_no_x = floor_no_hdrs[0].cx
    col_mark_toks = [t for t in hdr_band if re.search(r"floor\s*m[ao]rk", t.text, re.I)]
    col_dist_toks = [t for t in hdr_band if re.search(r"floor\s*dist", t.text, re.I)]

    col_mark_x = col_mark_toks[0].x0 if col_mark_toks else col_floor_no_x + 0.055
    col_dist_x = col_dist_toks[0].x0 if col_dist_toks else col_mark_x + 0.040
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
    prefix_hint = ""
    for dl in default_elevators:
        if "-" in dl:
            prefix_hint = dl.split("-", 1)[0]
            break

    def parse_fc_lifts(txt: str) -> List[str]:
        norm_txt = txt
        if prefix_hint:
            norm_txt = re.sub(r"\b1[1I]-(?=(?:PE|PL|TE|FE)\d)", f"{prefix_hint}-", norm_txt, flags=re.I)
        return expand_lift_token_or_range(norm_txt)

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
        for lift in parse_fc_lifts(t.text):
            if lift not in strip_lifts:
                strip_lifts.append(lift)

    def norm_fc_device_code(raw: str) -> str:
        up = raw.strip().upper()
        if up == "LCSS":
            return "LCS5"
        if up in {"HU-H", "IU-H", "HUI-H", "HLIH", "HL-H", "HLI"}:
            return "HLI-H"
        return up

    fixture_bindings: List[Dict[str, Any]] = []
    seen_fixture_keys = set()
    fixture_toks = [
        t
        for t in fixture_zone_tokens
        if re.match(r"^(LCS\d*|LCI\d*|FRD|HLI[-A-Z]*|DOP\d*)$", norm_fc_device_code(t.text), re.IGNORECASE)
    ]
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
            txt = re.sub(r"^\[[^\]]*\]\s*", "", rc.text.strip())
            if re.match(r"^[-0-9;,~:GBPB/]+$", txt, re.I):
                txt = txt.replace(":", ",")
                da = abs(rc.cx - fx_a_x)
                dc = abs(rc.cx - fx_c_x)
                if da <= dc and da <= 0.032 and side_a_val is None:
                    side_a_val = txt
                elif dc < da and dc <= 0.032 and side_c_val is None:
                    side_c_val = txt
            elif not re.match(r"^(Type|\(Without key\)|Landing Call.*)$", txt, re.I):
                desc_parts.append(txt)
        code_up = norm_fc_device_code(ft.text)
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

    unique_rows: List[SpatialToken] = []
    for r in floor_no_rows:
        if not unique_rows or abs(r.cy - unique_rows[-1].cy) > 0.0055:
            unique_rows.append(r)

    dys = sorted(
        unique_rows[i + 1].cy - unique_rows[i].cy
        for i in range(len(unique_rows) - 1)
        if unique_rows[i + 1].cy > unique_rows[i].cy
    )
    median_dy = max(0.005, min(0.025, dys[len(dys) // 2])) if dys else 0.012

    recovered_rows: List[SpatialToken] = []
    for idx, r in enumerate(unique_rows):
        recovered_rows.append(r)
        if idx + 1 < len(unique_rows):
            nxt = unique_rows[idx + 1]
            r_no, nxt_no = int(r.text.strip()), int(nxt.text.strip())
            if abs(r_no - nxt_no) == 2 and 1.45 * median_dy <= (nxt.cy - r.cy) <= 2.6 * median_dy:
                mid_no = (r_no + nxt_no) // 2
                mid_cy = (r.cy + nxt.cy) * 0.5
                recovered_rows.append(
                    SpatialToken(r.x0, mid_cy - 0.003, r.x1, mid_cy + 0.003, str(mid_no), extraction_method)
                )
    if recovered_rows and int(recovered_rows[-1].text.strip()) == 2:
        last_r = recovered_rows[-1]
        bot_cy = last_r.cy + median_dy
        has_bottom_cells = any(
            (last_r.cy + 0.55 * median_dy) <= t.cy <= (last_r.cy + 1.45 * median_dy)
            and t.cx > col_floor_no_x + 0.008
            for t in below_tokens
        )
        if has_bottom_cells:
            recovered_rows.append(
                SpatialToken(
                    last_r.x0,
                    bot_cy - 0.003,
                    last_r.x1,
                    bot_cy + 0.003,
                    "1",
                    extraction_method,
                )
            )
    unique_rows = recovered_rows

    last_stop_y = unique_rows[-1].cy
    bottom_lifts: List[str] = []
    has_bottom_range = False
    for t in tokens:
        if last_stop_y + 0.001 < t.cy <= last_stop_y + 0.065:
            if re.search(r"(?:~|to|\-)\s*(?:[A-Z]{1,4}\d+|\d{1,2})", t.text, re.I):
                has_bottom_range = True
            for lift in parse_fc_lifts(t.text):
                if lift not in bottom_lifts:
                    bottom_lifts.append(lift)

    if bottom_lifts and (not strip_lifts or len(bottom_lifts) > len(strip_lifts) or has_bottom_range):
        strip_lifts = bottom_lifts
    elif not strip_lifts:
        strip_lifts = list(default_elevators)

    has_distinct_c_col = col_c_x is not None

    stops: List[Dict[str, Any]] = []
    for idx, anchor in enumerate(unique_rows):
        floor_no = int(anchor.text.strip())
        y_prev = unique_rows[idx - 1].cy if idx > 0 else anchor.cy - median_dy
        y_next = unique_rows[idx + 1].cy if idx + 1 < len(unique_rows) else anchor.cy + median_dy
        y_top = max((anchor.cy + y_prev) * 0.5, anchor.cy - median_dy * 0.65)
        y_bot = min((anchor.cy + y_next) * 0.5, anchor.cy + median_dy * 0.65)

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

        devices: List[str] = []
        fm_upper = floor_mark.upper()
        for fb in fixture_bindings:
            served_marks = expand_floor_range_tokens(fb.get("sideA")) + expand_floor_range_tokens(
                fb.get("sideC")
            )
            if not served_marks:
                continue
            matched = fm_upper in served_marks or (fm_upper == "G" and "0" in served_marks)
            if matched and fb["deviceCode"] not in devices:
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
