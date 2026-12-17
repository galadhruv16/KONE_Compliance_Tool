import re
from typing import Any, Dict, List, Optional, Tuple

import cv2
import fitz  # PyMuPDF
import numpy as np

from extractors.tokens import (
    SpatialToken,
    cluster_1d_centers,
    ocr_bgr_to_tokens,
    recrop_verify_token,
    render_crop_bgr,
)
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

    mark_hdrs = [t for t in tokens if re.fullmatch(r"fl[o0][oe]r\s*m[ao]rks?", t.text.strip(), re.I)]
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


def verify_floor_chart_outliers(
    page: fitz.Page,
    fc: Dict[str, Any],
    unique_rows: List[SpatialToken],
    dist_x: float,
    rotation_deg: int,
    skew_deg: float,
    ocr_engine: Any,
) -> None:
    """
    Re-crop and verify anomalous or missing interfloor distances (e.g. 1993mm when median=3050mm)
    at 4.5x DPI + CLAHE, then recompute cumulativeLevelMm & travelSumMm.
    """
    stops: List[Dict[str, Any]] = fc.get("stops") or []
    if not stops or len(stops) != len(unique_rows):
        return

    typical_vals = sorted(
        int(s["floorDistanceMm"])
        for s in stops[1:]
        if s.get("floorDistanceMm") is not None and 1500 <= int(s["floorDistanceMm"]) <= 9000
    )
    median_h = typical_vals[len(typical_vals) // 2] if typical_vals else 3050
    abs_devs = sorted(abs(v - median_h) for v in typical_vals)
    mad = abs_devs[len(abs_devs) // 2] if abs_devs else 0
    outlier_tol = max(1200, int(round(4.0 * mad)))

    recrops = 0
    for idx, stop in enumerate(stops):
        if idx == 0:
            continue
        cur = stop.get("floorDistanceMm")
        cur_int = int(cur) if cur is not None else None
        is_outlier = (
            cur_int is None
            or cur_int < 1800
            or cur_int > 12000
            or abs(cur_int - median_h) > outlier_tol
        )
        if not is_outlier:
            continue

        row_y = unique_rows[idx].cy
        resolved_cleanly = False
        if recrops < 6:
            recrops += 1
            cell_box = (
                max(0.0, dist_x - 0.025),
                max(0.0, row_y - 0.012),
                min(1.0, dist_x + 0.055),
                min(1.0, row_y + 0.012),
            )
            toks = recrop_verify_token(
                page, cell_box, rotation_deg, skew_deg, ocr_engine, try_vertical=False, pad=0.008
            )
            cands = [
                (int(t.text.strip()), float(getattr(t, "confidence", 0.0)))
                for t in toks
                if re.fullmatch(r"\d{4,5}", t.text.strip()) and 1500 <= int(t.text.strip()) <= 15000
            ]
            if cands:
                best_val, best_score = max(cands, key=lambda x: x[1])
                stop["floorDistanceMm"] = best_val
                cur_int = best_val
                if best_score >= 0.90 and (cur is None or best_val == int(cur)):
                    resolved_cleanly = True

        if not resolved_cleanly or cur_int is None or cur_int < 1800 or cur_int > 15000:
            stop["distanceVerification"] = "NEEDS_VERIFICATION"

    running_mm = 0
    for stop in reversed(stops):
        if stop["floorDistanceMm"] is not None:
            stop["cumulativeLevelMm"] = running_mm
            running_mm += stop["floorDistanceMm"]
    fc["travelSumMm"] = running_mm


def parse_single_floor_chart_strip(
    tokens: List[SpatialToken],
    page_number: int,
    strip_idx: int,
    default_elevators: List[str],
    extraction_method: str,
    row_verify_ctx: Optional[Tuple[fitz.Page, int, float, Any]] = None,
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
    max_grid_y = min(t.cy for t in legend_toks) - 0.008 if legend_toks else 0.95

    fixture_zone_tokens = [
        t
        for t in tokens
        if (t.cy < hdr_y - 0.005)
        or (t.cx < col_floor_no_x - 0.012 and t.cy <= hdr_y + 0.28)
    ]
    below_tokens = [t for t in tokens if hdr_y + 0.010 <= t.cy <= max_grid_y]

    series = None
    strip_lifts: List[str] = []

    def parse_fc_lifts(txt: str) -> List[str]:
        return expand_lift_token_or_range(txt)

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
    median_dy = max(0.005, min(0.08, dys[len(dys) // 2])) if dys else 0.012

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

    fc_out: Dict[str, Any] = {
        "scheduleId": f"fc-p{page_number}-{strip_idx + 1}",
        "elevatorIds": strip_lifts,
        "sourcePage": page_number,
        "totalRows": len(stops),
        "signalizationSeries": series,
        "fixtureBindings": fixture_bindings,
        "stops": stops,
        "travelSumMm": running_mm,
        "extractionMethod": extraction_method,
        "confidence": 0.94 if extraction_method != "RAPIDOCR_CROP" else 0.85,
    }
    if row_verify_ctx is not None:
        v_page, v_rot, v_skew, v_ocr = row_verify_ctx
        dist_anchor_x = col_dist_toks[0].cx if col_dist_toks else (col_dist_x + 0.015)
        verify_floor_chart_outliers(
            v_page, fc_out, unique_rows, dist_anchor_x, v_rot, v_skew, v_ocr
        )
    return fc_out


def detect_table_grid_boxes(bgr: np.ndarray) -> List[Tuple[float, float, float, float]]:
    """
    Detect rectangular table grids anywhere on a page using OpenCV horizontal + vertical
    line intersections. Requires >= 4 real HxV line crossings so stray CAD walls/frames
    are ignored, and caps output to the top 10 grid candidates by crossing density.
    """
    h, w = bgr.shape[:2]
    if h < 40 or w < 40:
        return []

    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    thresh = cv2.adaptiveThreshold(
        gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 25, 14
    )
    h_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (max(24, w // 45), 1))
    v_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (1, max(24, h // 35)))
    h_lines = cv2.morphologyEx(thresh, cv2.MORPH_OPEN, h_kernel)
    v_lines = cv2.morphologyEx(thresh, cv2.MORPH_OPEN, v_kernel)

    # Strip page-spanning CAD frame lines (>=80% width/height) so border-touching
    # Floor Chart tables do not fuse into the outer page frame and get discarded.
    h_border = cv2.morphologyEx(
        h_lines,
        cv2.MORPH_OPEN,
        cv2.getStructuringElement(cv2.MORPH_RECT, (max(40, int(w * 0.80)), 1)),
    )
    v_border = cv2.morphologyEx(
        v_lines,
        cv2.MORPH_OPEN,
        cv2.getStructuringElement(cv2.MORPH_RECT, (1, max(40, int(h * 0.80)))),
    )
    h_lines = cv2.bitwise_and(
        h_lines,
        cv2.bitwise_not(cv2.dilate(h_border, cv2.getStructuringElement(cv2.MORPH_RECT, (1, 9)))),
    )
    v_lines = cv2.bitwise_and(
        v_lines,
        cv2.bitwise_not(cv2.dilate(v_border, cv2.getStructuringElement(cv2.MORPH_RECT, (9, 1)))),
    )

    h_dil = cv2.dilate(h_lines, cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3)), iterations=1)
    v_dil = cv2.dilate(v_lines, cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3)), iterations=1)
    intersections = cv2.bitwise_and(h_dil, v_dil)

    grid = cv2.dilate(
        cv2.bitwise_or(h_lines, v_lines),
        cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5)),
        iterations=1,
    )
    num_labels, _, stats, _ = cv2.connectedComponentsWithStats(grid)
    scored_boxes: List[Tuple[int, Tuple[float, float, float, float]]] = []
    for idx in range(1, num_labels):
        bx = int(stats[idx, cv2.CC_STAT_LEFT])
        by = int(stats[idx, cv2.CC_STAT_TOP])
        bw = int(stats[idx, cv2.CC_STAT_WIDTH])
        bh = int(stats[idx, cv2.CC_STAT_HEIGHT])
        if bw > int(w * 0.88) and bh > int(h * 0.88):
            continue
        if int(w * 0.06) <= bw <= int(w * 0.92) and int(h * 0.08) <= bh <= int(h * 0.90):
            roi_int = intersections[by : by + bh, bx : bx + bw]
            n_int, _ = cv2.connectedComponents(roi_int)
            n_crossings = max(0, int(n_int) - 1)
            if n_crossings < 4:
                continue
            scored_boxes.append(
                (
                    n_crossings,
                    (
                        round(bx / float(w), 4),
                        round(by / float(h), 4),
                        round((bx + bw) / float(w), 4),
                        round((by + bh) / float(h), 4),
                    ),
                )
            )

    scored_boxes.sort(key=lambda item: item[0], reverse=True)
    return [box for _, box in scored_boxes[:10]]


def locate_floor_chart_strip_boxes(
    page: fitz.Page,
    rotation_deg: int,
    skew_deg: float,
    ocr_engine: Any,
    coarse_bgr: np.ndarray,
    coarse_tokens: List[SpatialToken],
    sheet_category: str,
    sub_views: Optional[List[str]] = None,
) -> Tuple[List[Tuple[float, float, float, float]], List[SpatialToken]]:
    """
    100% dynamically locate Floor Chart strip bounding boxes anywhere on the page
    using full-page coarse OCR + OpenCV H/V table-grid detection (zero fixed top-14% lock).
    """
    is_fc_page = sheet_category == "FLOOR_CHART" or "FLOOR_CHART_SCHEDULE" in (sub_views or ())
    hdrs = _find_floor_no_headers(coarse_tokens)
    has_fc_hint = bool(hdrs) or any(
        re.search(
            r"floor\s*(?:n[o0]|m[ao]rk|dist)|service\s*floor|served\s*floor|main\s*floor|landing\s*call",
            t.text,
            re.I,
        )
        for t in coarse_tokens
    )
    if not is_fc_page and not has_fc_hint:
        return [], []

    extra_tokens: List[SpatialToken] = []
    grid_boxes = detect_table_grid_boxes(coarse_bgr)

    probe_limit = 6 if is_fc_page else 4
    probe_count = 0
    for gx0, gy0, gx1, gy1 in grid_boxes:
        if probe_count >= probe_limit:
            break
        already_has_hdr = any(
            (gx0 - 0.03) <= h.cx <= (gx1 + 0.03) and (gy0 - 0.05) <= h.cy <= (gy1 + 0.02)
            for h in hdrs
        )
        if already_has_hdr:
            continue
        if len(hdrs) > 0 and (gx1 - gx0) * (gy1 - gy0) < 0.04:
            continue
        if not is_fc_page and (hdrs or (gy1 - gy0) < 0.16):
            continue
        sub_h = max(0.14, min(gy1 - gy0, max(0.16, (gy1 - gy0) * 0.40)))
        probe_box = (
            max(0.0, gx0 - 0.02),
            max(0.0, gy0 - 0.06),
            min(1.0, gx1 + 0.02),
            min(1.0, gy0 + sub_h),
        )
        probe_bgr = render_crop_bgr(
            page, probe_box, rotation_deg, skew_deg, scale=3.4, max_side=2200
        )
        probe_count += 1
        probe_toks = ocr_bgr_to_tokens(ocr_engine, probe_bgr, region_box=probe_box)
        if probe_toks:
            extra_tokens.extend(probe_toks)
            hdrs.extend(_find_floor_no_headers(probe_toks))

    if not hdrs:
        return [], extra_tokens

    dedup_hdrs: List[SpatialToken] = []
    for h in sorted(hdrs, key=lambda t: (t.cy, t.cx)):
        if not any(abs(h.cx - dh.cx) <= 0.04 and abs(h.cy - dh.cy) <= 0.04 for dh in dedup_hdrs):
            dedup_hdrs.append(h)

    y_bands: List[List[SpatialToken]] = []
    for h in dedup_hdrs:
        if not y_bands or abs(h.cy - y_bands[-1][0].cy) > 0.18:
            y_bands.append([h])
        else:
            y_bands[-1].append(h)

    all_probe_tokens = list(coarse_tokens) + extra_tokens
    strip_boxes: List[Tuple[float, float, float, float]] = []
    for b_idx, band in enumerate(y_bands):
        band_y = sum(h.cy for h in band) / len(band)
        x_clusters = cluster_1d_centers([h.cx for h in band], gap=0.05)
        next_band_y = (
            (sum(h.cy for h in y_bands[b_idx + 1]) / len(y_bands[b_idx + 1])) - 0.12
            if b_idx + 1 < len(y_bands)
            else 0.96
        )

        for idx, xc in enumerate(x_clusters):
            if idx == 0:
                left_x = max(0.0, xc - 0.115)
            else:
                dx_prev = xc - x_clusters[idx - 1]
                left_x = (
                    max(x_clusters[idx - 1] + 0.085, xc - 0.115)
                    if dx_prev < 0.23
                    else max(xc - 0.115, (x_clusters[idx - 1] + xc) * 0.5)
                )
            dist_hdr_x1 = max(
                (
                    t.x1
                    for t in all_probe_tokens
                    if abs(t.cy - band_y) <= 0.03
                    and xc < t.cx <= (x_clusters[idx + 1] - 0.015 if idx + 1 < len(x_clusters) else xc + 0.30)
                    and re.search(r"fl[o0][oe]r\s*d[il]st", t.text, re.I)
                ),
                default=0.0,
            )
            if idx + 1 == len(x_clusters):
                right_x = min(1.0, max(xc + 0.13, dist_hdr_x1 + 0.04 if dist_hdr_x1 > 0.0 else 0.0))
            else:
                dx_next = x_clusters[idx + 1] - xc
                right_x = (
                    min(xc + 0.095, x_clusters[idx + 1] - 0.102)
                    if dx_next < 0.23
                    else min(
                        x_clusters[idx + 1] - 0.015,
                        max(xc + 0.13, dist_hdr_x1 + 0.04 if dist_hdr_x1 > 0.0 else 0.0),
                    )
                )

            enclosing = [
                gb
                for gb in grid_boxes
                if (gb[0] - 0.04) <= xc <= (gb[2] + 0.04)
                and (gb[1] - 0.06) <= band_y <= gb[3]
            ]
            if enclosing:
                enc = min(enclosing, key=lambda g: (g[2] - g[0]) * (g[3] - g[1]))
                left_x = max(left_x, enc[0] - 0.025) if idx > 0 else min(left_x, max(0.0, enc[0] - 0.025))
                right_x = min(right_x, enc[2] + 0.025) if idx + 1 < len(x_clusters) else max(right_x, min(1.0, enc[2] + 0.025))
                top_y = max(0.01, min(band_y - 0.14, enc[1] - 0.08))
                bot_y = min(next_band_y, max(band_y + 0.25, enc[3] + 0.05))
            else:
                top_y = max(0.01, band_y - 0.14)
                bot_y = min(next_band_y, band_y + 0.78)

            if right_x > left_x + 0.05 and bot_y > top_y + 0.08:
                strip_boxes.append((left_x, top_y, right_x, bot_y))

    return strip_boxes, extra_tokens
