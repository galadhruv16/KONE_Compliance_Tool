import math
import os
import re
from typing import Any, Dict, List, NamedTuple, Optional, Tuple

import cv2
import fitz  # PyMuPDF

from extractors.tokens import (
    SpatialToken,
    ocr_bgr_dual_orientation,
    ocr_bgr_to_tokens,
    recrop_verify_token,
    render_crop_bgr,
)
from pdf_utils import expand_lift_token_or_range, extract_slot_lift_ids
from rule_pack import get_desc_item_matchers, get_dim_bounds, get_dim_component_meta

MAX_RECROPS_PER_PAGE = 8
MAX_RECROPS_PER_KEY = 2

_BB_MISREAD_RE = re.compile(
    r"(\d{3,6})\s+(88|B8|8B|BB|日日|8日|日8|ВВ)",
    re.IGNORECASE,
)
_NORMALIZED_MISREAD_TOKEN_RE = re.compile(
    r"\b(?:0D|D0|OD|B8|8B|D8G|88|日日|8日|日8|ВВ)\b",
    re.IGNORECASE,
)

# Relative car-plan DD geometry proportions anchored to DBG -> door vertical span (span = rcy - dcy)
# and DBG callout width, enabling both standard (left-edge) and mirrored (right-edge) DD recovery.
_DD_MIN_VERTICAL_SPAN = 0.12
_DD_MAX_X_ALIGN_DELTA = 0.045
_DD_Y_TOP_FRAC = 0.24
_DD_Y_BOT_MARGIN_FRAC = 0.12


def _get_ocr_verify_threshold() -> float:
    raw = os.environ.get("GAD_OCR_VERIFY_THRESHOLD", "0.88").strip()
    try:
        val = float(raw)
        if 0.0 < val <= 1.0:
            return val
    except ValueError:
        pass
    return 0.88
_DD_X_INNER_SPAN_FRAC = 0.28
_DD_X_OUTER_SPAN_FRAC = 0.58


class Suspect(NamedTuple):
    code: str
    token: SpatialToken
    priority: int
    synthetic: bool


DIM_KEY_MAP = {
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
    "HR": "door_raw_height_hr",
    "LR": "door_raw_width_lr",
    "DBG": "guide_rail_dbg",
}

DIM_COMPONENT_META: Dict[str, Tuple[str, str]] = get_dim_component_meta()

DIM_BOUNDS: Dict[str, Tuple[int, Optional[int]]] = get_dim_bounds()

DESC_ITEM_MATCHERS: List[Tuple[str, str, str]] = get_desc_item_matchers()


_DESC_NUM_PREFIX_RE = re.compile(r"^\^\d+(?:\[.,\]\d+)?(?:\\s[*+]|\\s+)?")
_VIEW_CLUSTER_RE = re.compile(
    r"(?:for\s*elevators?|car\s+and\s+shaft\s+plan|machine\s+room|plumbing|view\s+from\s+landing|pit\s+clearances|top\s+clearances)",
    re.IGNORECASE,
)

_CAPTION_EXCLUSION_RE = re.compile(
    r"abbreviations\s*:|aligned\s+with\s+the\s+machine\s+room|"
    r"(?:see|refer)\s+(?:note|sheet|page|drawing|technical)|floor\s+plan\s+view|"
    r"reservation\s+for\s+car\s+interior|car\s+shell\s+floor\s+thickness",
    re.IGNORECASE,
)

_CAPTION_VIEW_RULES: Tuple[Tuple[str, re.Pattern[str]], ...] = (
    (
        "AUTHORITY_CLEARANCE_TABLE",
        re.compile(
            r"headr[o0]{2}m\s*&?\s*p[il]t|buffer\s+c[o0]mpressed|refuge\s+space|"
            r"t[o0]p\s*&\s*b[o0]tt[o0]m\s+clearance|auth[o0]r[il]ty\s+appr[o0]val|appr[o0]val\s+lay[o0]ut",
            re.IGNORECASE,
        ),
    ),
    (
        "HOOK_TERRACE_PLAN",
        re.compile(r"plan\s+f[o0]r\s+h[o0]{2}k|h[o0]{2}k\s+at\s+lmr|terrace\s+plan|h[o0]{2}k\s+plan", re.IGNORECASE),
    ),
    (
        "CAR_SHAFT_PLAN",
        re.compile(
            r"car\s+(?:and|&)\s+shaft(?!\s+sect[il][o0]n)|car\s+plan(?!\s+sect)|plumb[il]ng\b|cwt\s+pos[il]t[il][o0]n",
            re.IGNORECASE,
        ),
    ),
    (
        "LIFT_SECTION_VIEW",
        re.compile(
            r"l[il]ft\s+sect[il][o0]n|elevat[o0]r\s+sect[il][o0]n|p[il]t\s+and\s+t[o0]p\s+clearances?|"
            r"t[o0]p\s+clearances?|p[il]t\s+clearances?|"
            r"[o0]sg\s+l[o0]cat[il][o0]n|tens[il][o0]n\s+we[il]ght|r[o0]p[il]ng\s+csw",
            re.IGNORECASE,
        ),
    ),
    (
        "MACHINE_ROOM_PLAN",
        re.compile(r"mach[il]ne\s+r[o0]{2}m\b|m/?c\s+r[o0]{2}m\b", re.IGNORECASE),
    ),
    (
        "BUILDER_PIT_FORCES",
        re.compile(r"f[o0]rces?\s+[o0]n\s+p[il]t|l[il]ft[il]ng\s+eye\s+placement|l[il]ft[il]ng\s+h[o0]{2}k\s+deta[il]l", re.IGNORECASE),
    ),
    (
        "BUILDER_GUIDE_RAILS",
        re.compile(r"gu[ai]{1,2}de\s*r[ao][il]?l\s*(?:and|&)|gu[il]de\s+ra[il]l\s+f[o0]rce", re.IGNORECASE),
    ),
    (
        "LANDING_OPENING_VIEW",
        re.compile(
            r"v[il]?ew\s+from\s+l[ao]nd[il]ng|f[o0]r\s+l[ao]nd[il]ng\s+call|"
            r"l[ao]nd[il]ng\s+raw\s+[o0]pen[il]ng|structur[ao]l\s+[o0]pe[nh][il]ng|l[o0]p\s+and\s+h[lu][il]?",
            re.IGNORECASE,
        ),
    ),
    (
        "CAR_INTERIOR_ITEMS",
        re.compile(r"car\s+[il]nter[il][o0]r|reflected\s+ce[il]l[il]ng\s+plan", re.IGNORECASE),
    ),
    (
        "COP_PANEL_VIEW",
        re.compile(r"main\s+cop|ext\.?\s*cop|cop\s+drawing|car\s+operating\s+panel", re.IGNORECASE),
    ),
    (
        "CAR_SHAFT_SECTION",
        re.compile(r"car\s+(?:and|&)\s+shaft\s+sect[il][o0]n|car\s+plan\s+section|for\s+elevators?\b", re.IGNORECASE),
    ),
)

_VERTICAL_DIM_KEYS = frozenset({
    "shaft_headroom_sh",
    "pit_depth_ph",
    "car_height_ch",
    "top_floor_datum_e",
    "top_height_ht",
    "travel",
    "b_sheet_travel",
    "b_sheet_shaft_height",
})
_PLAN_DIM_KEYS = frozenset({
    "shaft_width_ww",
    "shaft_depth_wd",
    "car_width_bb",
    "car_depth_dd",
    "car_dbg",
    "cwt_dbg",
    "guide_rail_dbg",
})
_DOOR_DIM_KEYS = frozenset({
    "door_clear_width_ll",
    "door_clear_height_hh",
    "door_raw_width_lr",
    "door_raw_height_hr",
})
_COP_DESC_ITEM_KEYS = frozenset({
    "item_1_1_display",
    "item_1_display",
    "item_1_button",
    "item_2_display",
    "item_2_intercom",
    "item_3_button",
    "item_3_faceplate",
    "item_4_key_switch",
    "item_5_faceplate",
    "item_6_top_panel",
    "item_7_mini_usb",
    "item_8_equipment_mark",
})
_CAR_INTERIOR_DESC_ITEM_KEYS = frozenset({
    "item_1_floor_decoration",
    "item_2_roof",
    "item_3_car_door",
    "item_4_front_wall",
    "item_5_side_wall",
    "item_6_rear_wall",
    "item_7_car_operating_panel",
    "item_8_skirting",
    "item_9_handrail",
    "item_10_mirror",
    "item_11_ventilation_hole",
})


def _map_caption_to_sub_view(text: str) -> Optional[str]:
    if not text or len(text) > 120:
        return None
    if _CAPTION_EXCLUSION_RE.search(text):
        return None
    for tag, pat in _CAPTION_VIEW_RULES:
        if pat.search(text):
            return tag
    return None


def _detect_view_provenance_clusters(
    tokens: List[SpatialToken],
) -> List[Tuple[float, float, str, List[str]]]:
    """
    Detect diagram view captions anywhere on the canvas and map each to a canonical
    GadSubViewTag alongside optional lift IDs near the caption.
    """
    clusters: List[Tuple[float, float, str, List[str]]] = []
    seen = set()
    phrase_start_re = re.compile(
        r"^(?:car|lift|elev|top|pit|mach|m/?c|forces?|lifting|guide|view|for|headroom|buffer|refuge|plan|terrace|main|ext|reflected)\b",
        re.IGNORECASE,
    )
    for cap in tokens:
        if cap.cx >= 0.68 and cap.cy >= 0.76:
            continue
        view_tag = _map_caption_to_sub_view(cap.text)
        if view_tag is None and phrase_start_re.match(cap.text.strip()):
            same_line = sorted(
                [
                    t
                    for t in tokens
                    if abs(t.cy - cap.cy) <= 0.012 and t.x0 >= cap.x0 - 0.005 and t.x0 <= cap.x1 + 0.22
                ],
                key=lambda t: t.x0,
            )
            parts: List[str] = []
            prev_x1 = cap.x1
            for st in same_line[:4]:
                if st is not cap and (st.x0 - prev_x1) > 0.045:
                    break
                parts.append(st.text.strip())
                prev_x1 = max(prev_x1, st.x1)
            if len(parts) > 1:
                view_tag = _map_caption_to_sub_view(" ".join(parts))
        if view_tag is None:
            continue

        nearby_texts = [cap.text]
        for other in tokens:
            if other is cap:
                continue
            dx = other.cx - cap.cx
            dy = other.cy - cap.cy
            if (abs(dy) <= 0.025 and -0.05 <= dx <= 0.25) or (
                abs(dx) <= 0.12 and 0.0 < dy <= 0.045
            ):
                nearby_texts.append(other.text)
        lifts = extract_slot_lift_ids(" ".join(nearby_texts))
        sig = (round(cap.cx, 1), round(cap.cy, 1), view_tag)
        if any(abs(cap.cx - cx) <= 0.06 and abs(cap.cy - cy) <= 0.04 and vt == view_tag for cx, cy, vt, _ in clusters):
            continue
        if sig in seen:
            continue
        seen.add(sig)
        clusters.append((cap.cx, cap.cy, view_tag, lifts))
    return clusters


def _fallback_sub_view_for_key(
    canon_key: Optional[str],
    sub_views: Optional[List[str]],
) -> Optional[str]:
    if not sub_views:
        return None
    sv = set(sub_views)
    if canon_key in _VERTICAL_DIM_KEYS:
        order = (
            "LIFT_SECTION_VIEW",
            "CAR_SHAFT_SECTION",
            "CAR_SHAFT_PLAN",
            "AUTHORITY_CLEARANCE_TABLE",
            "MACHINE_ROOM_PLAN",
            "BUILDER_PIT_FORCES",
            "BUILDER_GUIDE_RAILS",
            "LANDING_OPENING_VIEW",
            "FLOOR_CHART_SCHEDULE",
        )
    elif canon_key in _PLAN_DIM_KEYS:
        order = (
            "CAR_SHAFT_PLAN",
            "CAR_SHAFT_SECTION",
            "LIFT_SECTION_VIEW",
            "MACHINE_ROOM_PLAN",
            "BUILDER_PIT_FORCES",
            "BUILDER_GUIDE_RAILS",
            "AUTHORITY_CLEARANCE_TABLE",
            "LANDING_OPENING_VIEW",
            "FLOOR_CHART_SCHEDULE",
        )
    elif canon_key in _DOOR_DIM_KEYS:
        order = (
            "CAR_SHAFT_PLAN",
            "CAR_SHAFT_SECTION",
            "LIFT_SECTION_VIEW",
            "AUTHORITY_CLEARANCE_TABLE",
            "LANDING_OPENING_VIEW",
            "BUILDER_PIT_FORCES",
            "BUILDER_GUIDE_RAILS",
            "FLOOR_CHART_SCHEDULE",
        )
    else:
        order = (
            "CAR_INTERIOR_ITEMS",
            "COP_PANEL_VIEW",
            "LANDING_OPENING_VIEW",
            "CAR_SHAFT_PLAN",
            "LIFT_SECTION_VIEW",
            "CAR_SHAFT_SECTION",
            "MACHINE_ROOM_PLAN",
            "AUTHORITY_CLEARANCE_TABLE",
            "BUILDER_PIT_FORCES",
            "BUILDER_GUIDE_RAILS",
            "FLOOR_CHART_SCHEDULE",
        )
    for tag in order:
        if tag in sv:
            return tag
    return None


def _resolve_callout_source_view(
    tok: SpatialToken,
    canon_key: Optional[str],
    scope: List[str],
    view_prov_clusters: List[Tuple[float, float, str, List[str]]],
    sub_views: Optional[List[str]],
) -> Optional[str]:
    if view_prov_clusters:
        scope_set = set(scope)
        scoped = [
            c
            for c in view_prov_clusters
            if not scope_set or not c[3] or any(l in scope_set for l in c[3])
        ]
        pool = scoped if scoped else view_prov_clusters
        best_score = float("inf")
        best_tag: Optional[str] = None
        for cap_x, cap_y, cap_tag, _ in pool:
            dx = abs(tok.cx - cap_x)
            dy = tok.cy - cap_y
            if dx <= 0.42 and -0.38 <= dy <= 0.45:
                dist = math.hypot(dx, 0.65 * dy) if dy >= -0.05 else math.hypot(dx, 0.95 * abs(dy))
                if dist < best_score:
                    best_score = dist
                    best_tag = cap_tag
        if best_tag is not None and best_score <= 0.48:
            return best_tag
    return _fallback_sub_view_for_key(canon_key, sub_views)


def match_desc_item_row(text: str) -> Optional[Tuple[str, str]]:
    low = re.sub(r"\s+", " ", text.strip().lower())
    for canon_key, display_name, pat in DESC_ITEM_MATCHERS:
        if re.search(pat, low, re.IGNORECASE):
            return canon_key, display_name

    # Shifted-numbering fallback: if a numbered row (e.g. "7 Top Panel") has no exact
    # item-number match, match its unanchored label body iff uniquely identified in the rule pack.
    m_num = re.match(r"^\s*\d{1,2}(?:[.,]\d{1,2})?\s+(.+)$", low)
    if m_num:
        body = m_num.group(1).strip()
        body_hits: List[Tuple[str, str]] = []
        for canon_key, display_name, pat in DESC_ITEM_MATCHERS:
            if not pat.startswith("^"):
                continue
            stripped = _DESC_NUM_PREFIX_RE.sub("", pat).strip()
            if not stripped or stripped == pat:
                continue
            if re.match(rf"^(?:{stripped})", body, re.IGNORECASE):
                body_hits.append((canon_key, display_name))
        if len(body_hits) == 1:
            return body_hits[0]
    return None


def detect_drawing_view_clusters(
    tokens: List[SpatialToken],
) -> List[Tuple[float, float, List[str]]]:
    """
    Detect explicit drawing view captions (e.g. 'Car and Shaft Plan', 'For Elevator(s)',
    'Machine Room Plan', 'Plumbing', 'View from Landing', 'Pit/Top Clearances') and bind
    each caption's normalized position `(cx, cy)` to its referenced elevator IDs.
    """
    clusters: List[Tuple[float, float, List[str]]] = []
    seen = set()
    for cap in tokens:
        if not _VIEW_CLUSTER_RE.search(cap.text):
            continue
        nearby_texts = [cap.text]
        for other in tokens:
            if other is cap:
                continue
            dx = other.cx - cap.cx
            dy = other.cy - cap.cy
            if (abs(dy) <= 0.025 and -0.05 <= dx <= 0.25) or (
                abs(dx) <= 0.12 and 0.0 < dy <= 0.045
            ):
                nearby_texts.append(other.text)
        lifts = extract_slot_lift_ids(" ".join(nearby_texts))
        if not lifts:
            continue
        sig = (round(cap.cx, 2), round(cap.cy, 2), tuple(lifts))
        if sig in seen:
            continue
        seen.add(sig)
        clusters.append((cap.cx, cap.cy, lifts))
    return clusters


_DIM_CODE_ONLY_RE = re.compile(
    r"^(SH|PH|CH|BB|B8|8B|DD|0D|D0|OD|WW|WD|LL|HH|HR|LR|DBG|D8G|HT|E)$", re.IGNORECASE
)
_DIM_NUM_ONLY_RE = re.compile(r"^(\d{3,6})$")
_EXCLUDE_NON_DIM_TEXT_RE = re.compile(
    r"\b(?:refuge\s*space|trap\s*door|water\s*depth|shaft\s*light|pit\s*light|well\s*light|m/?c\s*light|main\s*switch|safety\s*circuit|provision\s+by\s+customer|hole\s*provision)\b",
    re.IGNORECASE,
)


def _augment_adjacent_dim_tokens(tokens: List[SpatialToken]) -> List[SpatialToken]:
    """
    1-to-1 tight pairing of split (number, code) tokens of the same orientation
    without allowing distant unrelated numbers (like 1655 or 1000) to steal codes.
    """
    augmented = list(tokens)
    num_toks = [t for t in tokens if _DIM_NUM_ONLY_RE.match(t.text.strip())]
    code_toks = [t for t in tokens if _DIM_CODE_ONLY_RE.match(t.text.strip())]
    if not num_toks or not code_toks:
        return augmented

    direct_re = re.compile(
        r"\d{3,6}[\s,]*(?:SH|PH|CH|BB|DD|0D|D0|OD|WW|WD|LL|HH|HR|LR|DBG|D8G|HT|E)\b|"
        r"\b(?:SH|PH|CH|BB|DD|0D|D0|OD|WW|WD|LL|HH|HR|LR|DBG|D8G|HT)\s+\d{3,6}\b",
        re.IGNORECASE,
    )
    already_matched = [t for t in tokens if direct_re.search(t.text)]

    used_nums = set()
    for ct in code_toks:
        if any(abs(ct.cx - am.cx) <= 0.008 and abs(ct.cy - am.cy) <= 0.008 for am in already_matched):
            continue
        is_ct_rot = ct.source == "RAPIDOCR_90"
        best_idx: Optional[int] = None
        best_d = 1.0
        for idx, nt in enumerate(num_toks):
            if idx in used_nums:
                continue
            if (nt.source == "RAPIDOCR_90") != is_ct_rot:
                continue
            horiz = (
                abs(nt.cy - ct.cy) <= 0.006
                and (-0.004 <= (ct.x0 - nt.x1) <= 0.015 or -0.004 <= (nt.x0 - ct.x1) <= 0.015)
            )
            vert = (
                abs(nt.cx - ct.cx) <= 0.009
                and (-0.004 <= (nt.y0 - ct.y1) <= 0.016 or -0.004 <= (ct.y0 - nt.y1) <= 0.016)
            )
            if horiz or vert:
                d = math.hypot(nt.cx - ct.cx, nt.cy - ct.cy)
                if d < best_d:
                    best_d = d
                    best_idx = idx
        if best_idx is not None:
            used_nums.add(best_idx)
            nt = num_toks[best_idx]
            merged_txt = f"{nt.text.strip()} {ct.text.strip()}"
            augmented.append(
                SpatialToken(
                    min(nt.x0, ct.x0),
                    min(nt.y0, ct.y0),
                    max(nt.x1, ct.x1),
                    max(nt.y1, ct.y1),
                    merged_txt,
                    nt.source,
                )
            )
    return augmented


def _disambiguate_dbg_callouts(
    callouts: List[Dict[str, Any]],
    tokens: List[SpatialToken],
) -> None:
    """
    Split guide_rail_dbg callouts cleanly into Car Guide Rail DBG (car_dbg) vs
    CWT Guide Rail DBG (cwt_dbg) so 1830 Car DBG and 1070 CWT DBG are never conflated.
    """
    bb_vals = [
        float(c["numericValue"])
        for c in callouts
        if c["canonicalKey"] == "car_width_bb" and c["numericValue"] is not None
    ]
    max_bb = max(bb_vals) if bb_vals else None

    cwt_pts = [
        (t.cx, t.cy)
        for t in tokens
        if re.search(r"\b(?:cwt|counter\s*weight|counterweight)\b", t.text, re.IGNORECASE)
    ]
    car_pts = [
        (t.cx, t.cy)
        for t in tokens
        if re.search(r"\bcar\b", t.text, re.IGNORECASE)
    ]

    dbg_items = [c for c in callouts if c["canonicalKey"] == "guide_rail_dbg" and c["numericValue"] is not None]
    if not dbg_items:
        return

    distinct_vals = sorted({float(c["numericValue"]) for c in dbg_items}, reverse=True)
    max_dbg = distinct_vals[0]

    for c in dbg_items:
        val = float(c["numericValue"])
        rect = c.get("rectNorm") or [0.5, 0.5, 0.5, 0.5]
        cx = (rect[0] + rect[2]) * 0.5
        cy = (rect[1] + rect[3]) * 0.5
        d_cwt = min((math.hypot(cx - px, cy - py) for px, py in cwt_pts), default=9.9)
        d_car = min((math.hypot(cx - px, cy - py) for px, py in car_pts), default=9.9)
        single_uncertain_dbg = False

        if len(distinct_vals) >= 2:
            is_car = val >= max_dbg - 1e-6 and (max_bb is None or val >= max_bb * 0.90)
            if d_cwt < 0.08 and d_cwt + 0.02 < d_car:
                is_car = False
            elif d_car < 0.08 and d_car + 0.02 < d_cwt:
                is_car = True
        else:
            if d_cwt < 0.08 and d_cwt + 0.02 < d_car:
                is_car = False
            elif max_bb is not None:
                is_car = val >= max_bb * 0.92
            else:
                is_car = val >= 1350.0
                if d_cwt >= 0.08:
                    single_uncertain_dbg = True

        canon = "car_dbg" if is_car else "cwt_dbg"
        pname, comp = DIM_COMPONENT_META[canon]
        c["canonicalKey"] = canon
        c["parameterName"] = pname
        c["component"] = comp
        if single_uncertain_dbg:
            c["verificationStatus"] = "NEEDS_VERIFICATION"
            c["verificationNote"] = (
                "Single DBG callout without Car/CWT label or BB reference; verify Car vs CWT DBG"
            )


def extract_dimension_and_hardware_callouts(
    tokens: List[SpatialToken],
    page_number: int,
    default_elevators: List[str],
    extraction_method: str,
    sheet_category: str = "UNKNOWN",
    sub_views: Optional[List[str]] = None,
) -> List[Dict[str, Any]]:
    callouts: List[Dict[str, Any]] = []
    seen = set()

    work_tokens = _augment_adjacent_dim_tokens(tokens)

    view_clusters = detect_drawing_view_clusters(work_tokens)
    view_prov_clusters = _detect_view_provenance_clusters(work_tokens)

    lift_anchors: List[Tuple[float, float, List[str]]] = []
    for tok in work_tokens:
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
        if best_lifts:
            return best_lifts
        best_cluster_score = float("inf")
        best_cluster_lifts: List[str] = []
        for cap_x, cap_y, cap_lifts in view_clusters:
            dx = abs(tok.cx - cap_x)
            dy = tok.cy - cap_y
            if dx <= 0.30 and -0.05 <= dy <= 0.35:
                score = dx + 0.5 * max(0.0, dy)
                if score < best_cluster_score:
                    best_cluster_score = score
                    best_cluster_lifts = cap_lifts
        if best_cluster_lifts:
            return best_cluster_lifts
        return list(default_elevators)

    dim_pat = re.compile(
        r"(?<![A-Za-z0-9.])(?:"
        r"((?:\d{1,3}(?:,\d{3})+|\d{3,6}))[\s,]*(?:mm\s*)?(SH|PH|CH|BB|B8|8B|DD|0D|D0|OD|WW|WD|LL|HH|HR|LR|DBG|D8G)\b"
        r"|(SH|PH|CH|BB|B8|8B|DD|0D|D0|OD|WW|WD|LL|HH|HR|LR|DBG|D8G|HT)\s+((?:\d{1,3}(?:,\d{3})+|\d{3,6}))(?:\s*mm)?\b"
        r"|((?:\d{1,3}(?:,\d{3})+|\d{4,5}))\s+(?:mm\s*)?(E|HT|TH)(?![A-Za-z0-9.\-])"
        r"|((?:\d{1,3}(?:,\d{3})+|\d{2,5}))\s*=\s*(SS|CH|BB|DD|0D|D0|OD|WW|WD|LL|HH|HR|LR|SH|PH|HT|E|H|TH)\b"
        r"|(SH|PH|CH|BB|B8|8B|DD|0D|D0|OD|WW|WD|LL|HH|HR|LR|DBG|D8G|HT|E|TH)\s*=\s*((?:\d{1,3}(?:,\d{3})+|\d{2,5}))(?:\s*mm)?\b"
        r"|TRAVEL(?:\s+HEIGHT)?\s*[:=]?\s*((?:\d{1,3}(?:,\d{3})+|\d{4,6}))(?:\s*mm)?\b"
        r")",
        re.IGNORECASE,
    )
    hw_pat = re.compile(
        r"\b(HR\d{2,3}[A-Z]?|FALSE CEILING|HANDRAIL|WALL FINISH|DOOR FINISH)\b",
        re.IGNORECASE,
    )

    ordered_tokens = sorted(
        work_tokens,
        key=lambda t: 0 if t.source in {"NATIVE_TEXT", "CAD_ANNOT_TEXT"} else 1,
    )
    native_by_key_scope: Dict[Tuple[str, Tuple[str, ...], Optional[str]], Dict[str, Any]] = {}

    for tok in ordered_tokens:
        txt = tok.text
        if len(txt) > 140:
            continue
        if tok.cx >= 0.72 and tok.cy >= 0.72:
            continue
        if _EXCLUDE_NON_DIM_TEXT_RE.search(txt):
            continue
        scope = nearest_lifts(tok)
        is_native = tok.source in {"NATIVE_TEXT", "CAD_ANNOT_TEXT"}

        for m in dim_pat.finditer(txt):
            if m.group(1) and m.group(2):
                num_str, code = m.group(1), m.group(2).upper()
            elif m.group(3) and m.group(4):
                code, num_str = m.group(3).upper(), m.group(4)
            elif m.group(5) and m.group(6):
                num_str, code = m.group(5), m.group(6).upper()
            elif m.group(7) and m.group(8):
                num_str, code = m.group(7), m.group(8).upper()
            elif m.group(9) and m.group(10):
                code, num_str = m.group(9).upper(), m.group(10)
            else:
                code, num_str = "TRAVEL", m.group(11)

            raw_code = code
            num_str = num_str.replace(",", "")
            if code in {"B8", "8B"}:
                code = "BB"
            elif code in {"0D", "D0", "OD"}:
                code = "DD"
            elif code == "D8G":
                code = "DBG"
            elif code == "TH":
                code = "TRAVEL"
            if code == "H":
                continue
            if code in {"E", "HT"}:
                if re.search(
                    r"\b(?:EN\s*81|DATE|REV|SCALE)\b|T-\d{5,}|\d+[eE][+-]?\d+",
                    txt,
                    re.IGNORECASE,
                ):
                    continue

            canon = "travel" if code == "TRAVEL" else DIM_KEY_MAP.get(code)
            if not canon:
                continue

            lo, hi = DIM_BOUNDS.get(code, (100, 600000))
            val_int = int(num_str)
            if val_int < lo or (hi is not None and val_int > hi):
                continue

            source_view = _resolve_callout_source_view(
                tok, canon, scope, view_prov_clusters, sub_views
            )
            raw_val = f"{num_str} {code}" if code != "TRAVEL" else f"{num_str} mm"
            key = (canon, num_str, tuple(scope), source_view)
            if key in seen:
                continue

            if not is_native and canon != "guide_rail_dbg":
                native_match = native_by_key_scope.get((canon, tuple(scope), source_view))
                if native_match is not None and native_match.get("numericValue") != float(val_int):
                    native_match["verificationStatus"] = "NEEDS_VERIFICATION"
                    native_match["verificationNote"] = (
                        f"Native callout '{native_match['rawValue']}' conflicts with OCR '{raw_val}'"
                    )
                    seen.add(key)
                    continue

            seen.add(key)
            pname, comp = DIM_COMPONENT_META.get(canon, (f"{code} Dimension", "General CAD"))
            was_normalized = raw_code != code
            tok_conf = float(getattr(tok, "confidence", 1.0))
            real_conf = (
                0.94
                if is_native or extraction_method != "RAPIDOCR_CROP"
                else round(max(0.0, min(0.99, tok_conf)), 3)
            )
            ocr_threshold = _get_ocr_verify_threshold()
            low_ocr_conf = (
                not is_native and extraction_method == "RAPIDOCR_CROP" and tok_conf < ocr_threshold
            )
            notes: List[str] = []
            if was_normalized:
                notes.append(f"Normalized OCR label '{raw_code}' -> '{code}'")
            if low_ocr_conf:
                notes.append(f"Low OCR confidence ({real_conf:.2f} < {ocr_threshold:.2f}) — verify")
            entry: Dict[str, Any] = {
                "parameterName": pname,
                "canonicalKey": canon,
                "component": comp,
                "elevatorScope": scope,
                "rawValue": raw_val,
                "numericValue": float(val_int),
                "unit": "mm",
                "sourcePage": page_number,
                "sourceRegion": "DIMENSION_CALLOUT",
                "sourceView": source_view,
                "extractionMethod": tok.source if is_native else extraction_method,
                "confidence": real_conf,
                "rectNorm": [round(tok.x0, 4), round(tok.y0, 4), round(tok.x1, 4), round(tok.y1, 4)],
                "verificationStatus": "NEEDS_VERIFICATION" if (was_normalized or low_ocr_conf) else "VERIFIED",
            }
            if notes:
                entry["verificationNote"] = "; ".join(notes)
            callouts.append(entry)
            if is_native and (canon, tuple(scope), source_view) not in native_by_key_scope:
                native_by_key_scope[(canon, tuple(scope), source_view)] = entry

        if (
            sheet_category
            in (
                "UNKNOWN",
                "UNKNOWN_NEEDS_REVIEW",
                "G_SHEET",
                "LANDING_DRAWING",
                "CAR_INTERIOR_DRAWING",
                "COP_DRAWING",
            )
            or any(
                v in (sub_views or ())
                for v in ("CAR_INTERIOR_ITEMS", "COP_PANEL_VIEW", "LANDING_OPENING_VIEW", "TECH_SPEC_TABLE")
            )
        ) and hw_pat.search(txt):
            clean_val = txt.strip()
            low_clean = clean_val.lower()
            if (
                "handrail" in low_clean
                and re.fullmatch(r"\d+\s+handr[aoil]{1,3}s?", low_clean)
            ) or "description of item" in low_clean:
                continue
            key = ("hw", clean_val.lower(), tuple(scope), None)
            if key not in seen:
                seen.add(key)
                low = clean_val.lower()
                if "handrail" in low or re.search(r"\bHR\d{2,3}[A-Z]?\b", clean_val):
                    c_key, comp = "handrail", "Car Handrail"
                elif "ceiling" in low:
                    c_key, comp = "false_ceiling", "Car Ceiling"
                elif "finish" in low:
                    c_key, comp = "finish_spec", "Cabin / Door Finish"
                else:
                    continue
                hw_source_view = _resolve_callout_source_view(
                    tok, c_key, scope, view_prov_clusters, sub_views
                )
                callouts.append(
                    {
                        "parameterName": "Hardware / Architectural Callout",
                        "canonicalKey": c_key,
                        "component": comp,
                        "elevatorScope": scope,
                        "rawValue": clean_val,
                        "numericValue": None,
                        "unit": None,
                        "sourcePage": page_number,
                        "sourceRegion": "NOTE_BLOCK",
                        "sourceView": hw_source_view,
                        "extractionMethod": extraction_method,
                        "confidence": 0.9 if extraction_method != "RAPIDOCR_CROP" else 0.82,
                        "rectNorm": [round(tok.x0, 4), round(tok.y0, 4), round(tok.x1, 4), round(tok.y1, 4)],
                        "verificationStatus": "VERIFIED",
                    }
                )

    _disambiguate_dbg_callouts(callouts, work_tokens)
    _disambiguate_total_ww_callouts(callouts, work_tokens)
    return callouts


_TOTAL_WW_CUE_RE = re.compile(r"\b(?:total|overall|combined|duplex|2x)\b", re.IGNORECASE)


def _disambiguate_total_ww_callouts(
    callouts: List[Dict[str, Any]],
    tokens: List[SpatialToken],
) -> None:
    """
    Separate duplex/group Total Shaft Width (e.g. 'Total WW 4100' or '4400 WW' paired with
    single-car '2125 WW') into canonicalKey='total_shaft_width_ww' so it never collides
    with single-car 'shaft_width_ww'.
    """
    ww_entries = [
        c
        for c in callouts
        if c.get("canonicalKey") == "shaft_width_ww" and c.get("numericValue") is not None
    ]
    if not ww_entries:
        return

    # 1. Explicit cue check directly on or adjacent left/top of WW callout.
    for entry in ww_entries:
        rect = entry.get("rectNorm")
        if not rect or len(rect) != 4:
            continue
        x0, y0, x1, y1 = rect
        cx, cy = (x0 + x1) * 0.5, (y0 + y1) * 0.5
        has_cue = False
        for t in tokens:
            if not _TOTAL_WW_CUE_RE.search(t.text):
                continue
            same_tok = abs(t.cx - cx) <= 0.025 and abs(t.cy - cy) <= 0.020
            left_adj = 0.0 <= (x0 - t.x1) <= 0.06 and abs(t.cy - cy) <= 0.018
            top_adj = 0.0 <= (y0 - t.y1) <= 0.03 and abs(t.cx - cx) <= 0.05
            if same_tok or left_adj or top_adj:
                has_cue = True
                break
        if has_cue:
            entry["canonicalKey"] = "total_shaft_width_ww"
            entry["parameterName"] = "Total Duplex/Group Shaft Width (Total WW)"
            entry["component"] = "Group Shaft Well"

    # 2. Geometric ratio check: if remaining WW entries include both single-car and >=1.8x total.
    remaining_ww = [
        c
        for c in callouts
        if c.get("canonicalKey") == "shaft_width_ww" and c.get("numericValue") is not None
    ]
    if len(remaining_ww) < 2:
        return
    min_ww = min(float(c["numericValue"]) for c in remaining_ww)
    if min_ww <= 0:
        return
    for entry in remaining_ww:
        if float(entry["numericValue"]) >= min_ww * 1.8:
            entry["canonicalKey"] = "total_shaft_width_ww"
            entry["parameterName"] = "Total Duplex/Group Shaft Width (Total WW)"
            entry["component"] = "Group Shaft Well"


def verify_and_recover_page_dimensions(
    page: fitz.Page,
    all_tokens: List[SpatialToken],
    callouts: List[Dict[str, Any]],
    page_number: int,
    default_elevators: List[str],
    rotation_deg: int,
    skew_deg: float,
    ocr_engine: Any,
    extraction_method: str,
    sheet_category: str = "UNKNOWN",
    sub_views: Optional[List[str]] = None,
) -> List[Dict[str, Any]]:
    """
    3-Pass Verification Loop for dimensions:
    - Finds out-of-bounds suspect tokens (e.g. 455 PH, 242 HH, 26000 CH, 280 WD) or orphan codes (DD, LL)
      missing from `callouts`, re-crops them at 4.5x DPI + CLAHE (0° & 90°), and recovers clean values.
    - Runs relational engineering sanity checks (HR >= HH, LR >= LL, WW > BB, WD > DD) and flags
      `NEEDS_VERIFICATION` if an anomaly cannot be resolved automatically.
    """
    suspect_pat = re.compile(
        r"(\d{2,6})[\s,]*(SH|PH|CH|BB|DD|0D|D0|OD|WW|WD|LL|HH|HR|LR|DBG|D8G|HT)\b|"
        r"\b(SH|PH|CH|BB|DD|0D|D0|OD|WW|WD|LL|HH|HR|LR|DBG|D8G|HT)[\s=]*(\d{2,6})\b",
        re.IGNORECASE,
    )
    existing_keys = {c["canonicalKey"] for c in callouts}
    suspect_boxes: List[Suspect] = []

    for tok in all_tokens:
        if tok.cx >= 0.72 and tok.cy >= 0.72:
            continue
        if _EXCLUDE_NON_DIM_TEXT_RE.search(tok.text):
            continue
        for m in suspect_pat.finditer(tok.text):
            if m.group(1) and m.group(2):
                num_s, code = m.group(1), m.group(2).upper()
            else:
                code, num_s = m.group(3).upper(), m.group(4)
            if code == "D8G":
                code = "DBG"
            elif code in {"0D", "D0", "OD"}:
                code = "DD"
            canon_k = DIM_KEY_MAP.get(code)
            if canon_k in existing_keys:
                continue
            lo, hi = DIM_BOUNDS.get(code, (100, 600000))
            val = int(num_s)
            if val < lo or (hi is not None and val > hi):
                suspect_boxes.append(Suspect(code, tok, priority=2, synthetic=False))
                break

        txt_up = tok.text.strip().upper()
        if "car_depth_dd" not in existing_keys and txt_up in {"DD", "0D", "D0", "OD"}:
            suspect_boxes.append(Suspect("DD", tok, priority=2, synthetic=False))
        if "car_width_bb" not in existing_keys and _BB_MISREAD_RE.search(tok.text):
            suspect_boxes.append(Suspect("BB", tok, priority=1, synthetic=False))
        if "door_clear_width_ll" not in existing_keys:
            if re.search(r"\b1\d{2}[^\w\s]?\s*L\b|\b\d{3,4}\s*[μu]\b", tok.text, re.IGNORECASE):
                suspect_boxes.append(Suspect("LL", tok, priority=2, synthetic=False))

    if "car_width_bb" not in existing_keys:
        dbg_centers = [
            (0.5 * (c["rectNorm"][0] + c["rectNorm"][2]), 0.5 * (c["rectNorm"][1] + c["rectNorm"][3]))
            for c in callouts
            if c.get("canonicalKey") in {"car_dbg", "guide_rail_dbg"} and c.get("rectNorm")
        ]
        if dbg_centers:
            for tok in all_tokens:
                if _BB_MISREAD_RE.fullmatch(tok.text.strip()):
                    if any(
                        abs(tok.cx - dcx) <= 0.025 and 0.004 <= (tok.cy - dcy) <= 0.045
                        for dcx, dcy in dbg_centers
                    ):
                        suspect_boxes.append(Suspect("BB", tok, priority=1, synthetic=False))

    if "door_clear_width_ll" not in existing_keys:
        lr_cands = [c for c in callouts if c["canonicalKey"] == "door_raw_width_lr" and c.get("rectNorm")]
        for lr_c in lr_cands[:2]:
            rx0, ry0, rx1, ry1 = lr_c["rectNorm"]
            synth_tok = SpatialToken(
                max(0.0, rx0 - 0.015),
                max(0.0, ry0 - 0.028),
                min(1.0, rx1 + 0.015),
                ry1,
                "LL",
                "RAPIDOCR_CROP",
            )
            suspect_boxes.append(Suspect("LL", synth_tok, priority=0, synthetic=True))

    if (
        sheet_category == "I_SHEET"
        or any(v in (sub_views or ()) for v in ("CAR_SHAFT_PLAN", "CAR_SHAFT_SECTION"))
    ) and "car_depth_dd" not in existing_keys:
        dbg_cands = [
            c for c in callouts
            if c["canonicalKey"] in {"car_dbg", "guide_rail_dbg"} and c.get("rectNorm")
        ]
        door_cands = [
            c for c in callouts
            if c["canonicalKey"] in {"door_raw_width_lr", "door_clear_width_ll"} and c.get("rectNorm")
        ]
        added_dd_box = False
        for dc in dbg_cands:
            dcx = 0.5 * (dc["rectNorm"][0] + dc["rectNorm"][2])
            dcy = 0.5 * (dc["rectNorm"][1] + dc["rectNorm"][3])
            dbg_w = max(0.01, abs(dc["rectNorm"][2] - dc["rectNorm"][0]))
            for dr in door_cands:
                rcx = 0.5 * (dr["rectNorm"][0] + dr["rectNorm"][2])
                rcy = 0.5 * (dr["rectNorm"][1] + dr["rectNorm"][3])
                span = rcy - dcy
                if abs(dcx - rcx) <= _DD_MAX_X_ALIGN_DELTA and span >= _DD_MIN_VERTICAL_SPAN:
                    ref_span = max(span, dbg_w * 2.5)
                    y_top = max(0.0, dcy + span * _DD_Y_TOP_FRAC)
                    y_bot = min(1.0, rcy - span * _DD_Y_BOT_MARGIN_FRAC)
                    inner = ref_span * _DD_X_INNER_SPAN_FRAC
                    outer = ref_span * _DD_X_OUTER_SPAN_FRAC
                    for x_left, x_right in [
                        (max(0.0, dcx - outer), max(0.02, dcx - inner)),
                        (min(0.98, dcx + inner), min(1.0, dcx + outer)),
                    ]:
                        if x_right > x_left + 0.01 and y_bot > y_top + 0.01:
                            synth_dd = SpatialToken(
                                x_left,
                                y_top,
                                x_right,
                                y_bot,
                                "DD",
                                "RAPIDOCR_CROP",
                            )
                            suspect_boxes.append(Suspect("DD", synth_dd, priority=0, synthetic=True))
                    added_dd_box = True
                    break
            if added_dd_box:
                break

    suspect_boxes.sort(key=lambda s: s.priority)

    recovered_tokens: List[SpatialToken] = []
    recrop_regions: List[Tuple[Tuple[float, float, float, float], bool, str]] = []
    if ocr_engine is not None:
        seen_rects: List[Tuple[float, float]] = []
        per_key_counts: Dict[str, int] = {}
        pad = 0.035
        for suspect in suspect_boxes:
            if len(seen_rects) >= MAX_RECROPS_PER_PAGE:
                break
            if per_key_counts.get(suspect.code, 0) >= MAX_RECROPS_PER_KEY:
                continue
            stok = suspect.token
            if any(abs(stok.cx - sx) <= 0.04 and abs(stok.cy - sy) <= 0.04 for sx, sy in seen_rects):
                continue
            seen_rects.append((stok.cx, stok.cy))
            per_key_counts[suspect.code] = per_key_counts.get(suspect.code, 0) + 1
            pad_box = (stok.x0, stok.y0, stok.x1, stok.y1)
            rec_toks = recrop_verify_token(
                page,
                pad_box,
                rotation_deg,
                skew_deg,
                ocr_engine,
                try_vertical=True,
                pad=pad,
            )
            recovered_tokens.extend(rec_toks)
            padded_box = (
                max(0.0, pad_box[0] - pad),
                max(0.0, pad_box[1] - pad),
                min(1.0, pad_box[2] + pad),
                min(1.0, pad_box[3] + pad),
            )
            recrop_regions.append((padded_box, suspect.synthetic, suspect.code))

    if recovered_tokens:
        merged_toks = all_tokens + recovered_tokens
        rec_callouts = extract_dimension_and_hardware_callouts(
            merged_toks,
            page_number,
            default_elevators,
            extraction_method,
            sheet_category=sheet_category,
            sub_views=sub_views,
        )
        old_keys = {
            (c["canonicalKey"], c["rawValue"], tuple(c["elevatorScope"])) for c in callouts
        }
        for rc in rec_callouts:
            if rc["canonicalKey"] in existing_keys:
                continue
            rk = (rc["canonicalKey"], rc["rawValue"], tuple(rc["elevatorScope"]))
            if rk not in old_keys:
                rect = rc.get("rectNorm") or [0.0, 0.0, 0.0, 0.0]
                rcx = 0.5 * (rect[0] + rect[2])
                rcy = 0.5 * (rect[1] + rect[3])
                from_synthetic = any(
                    is_synth
                    and (rbox[0] <= rcx <= rbox[2] and rbox[1] <= rcy <= rbox[3])
                    and (
                        DIM_KEY_MAP.get(rcode) == rc["canonicalKey"]
                        or (rcode == "DBG" and rc["canonicalKey"] in {"car_dbg", "cwt_dbg", "guide_rail_dbg"})
                    )
                    for rbox, is_synth, rcode in recrop_regions
                )
                code_normalized = rc.get("verificationStatus") == "NEEDS_VERIFICATION" or any(
                    abs(rt.cx - rcx) <= 0.02
                    and abs(rt.cy - rcy) <= 0.02
                    and bool(_NORMALIZED_MISREAD_TOKEN_RE.search(rt.text))
                    for rt in recovered_tokens
                )
                if from_synthetic or code_normalized:
                    rc["verificationStatus"] = "NEEDS_VERIFICATION"
                    rc["verificationNote"] = (
                        "Recovered from synthetic crop box via 4.5x CLAHE verification loop"
                        if from_synthetic
                        else "Recovered via 4.5x CLAHE verification loop (normalized OCR label)"
                    )
                else:
                    rc["verificationNote"] = "Recovered via 4.5x CLAHE verification loop"
                callouts.append(rc)
                old_keys.add(rk)
        existing_keys = {c["canonicalKey"] for c in callouts}

    # Geometric car-plan stack recovery: if car_width_bb is still missing and "<num> 88/日日/..."
    # sits directly stacked with a guide-rail DBG callout at matching X-center, recover as BB.
    if "car_width_bb" not in existing_keys:
        dbg_callouts = [
            c
            for c in callouts
            if c.get("canonicalKey") in {"car_dbg", "cwt_dbg", "guide_rail_dbg"}
            and c.get("rectNorm")
        ]
        dbg_rects = [c["rectNorm"] for c in dbg_callouts]
        car_dbg_vals = [
            float(c["numericValue"])
            for c in callouts
            if c.get("canonicalKey") == "car_dbg" and c.get("numericValue") is not None
        ]
        max_car_dbg = max(car_dbg_vals) if car_dbg_vals else None
        if dbg_rects:
            all_scan_toks = all_tokens + recovered_tokens
            view_prov_bb = _detect_view_provenance_clusters(all_scan_toks)
            lift_anchors_bb = [
                (t.cx, t.cy, expand_lift_token_or_range(t.text))
                for t in all_scan_toks
                if expand_lift_token_or_range(t.text)
            ]
            bb_lo, bb_hi = DIM_BOUNDS.get("BB", (800, None))
            for tok in all_scan_toks:
                m88 = _BB_MISREAD_RE.fullmatch(tok.text.strip())
                if not m88:
                    continue
                val_int = int(m88.group(1))
                if val_int < bb_lo or (bb_hi is not None and val_int > bb_hi):
                    continue
                if max_car_dbg is not None and val_int >= max_car_dbg:
                    continue
                matched_dbg = next(
                    (
                        dc
                        for dc in dbg_callouts
                        if abs(tok.cx - 0.5 * (dc["rectNorm"][0] + dc["rectNorm"][2])) <= 0.025
                        and abs(tok.cy - 0.5 * (dc["rectNorm"][1] + dc["rectNorm"][3])) <= 0.045
                    ),
                    None,
                )
                if matched_dbg is not None:
                    best_d = 0.16
                    bb_scope = list(default_elevators)
                    for lx, ly, l_ids in lift_anchors_bb:
                        d = math.hypot(tok.cx - lx, tok.cy - ly)
                        if d < best_d:
                            best_d = d
                            bb_scope = l_ids
                    pname, comp = DIM_COMPONENT_META["car_width_bb"]
                    has_literal_bb = bool(re.search(r"\bBB\b", tok.text, re.IGNORECASE))
                    bb_source_view = matched_dbg.get("sourceView") or _resolve_callout_source_view(
                        tok, "car_width_bb", bb_scope, view_prov_bb, sub_views
                    )
                    callouts.append(
                        {
                            "parameterName": pname,
                            "canonicalKey": "car_width_bb",
                            "component": comp,
                            "elevatorScope": bb_scope,
                            "rawValue": f"{val_int} BB",
                            "numericValue": float(val_int),
                            "unit": "mm",
                            "sourcePage": page_number,
                            "sourceRegion": "DIMENSION_CALLOUT",
                            "sourceView": bb_source_view,
                            "extractionMethod": extraction_method,
                            "confidence": 0.88 if has_literal_bb else 0.75,
                            "rectNorm": [round(tok.x0, 4), round(tok.y0, 4), round(tok.x1, 4), round(tok.y1, 4)],
                            "verificationStatus": "VERIFIED" if has_literal_bb else "NEEDS_VERIFICATION",
                            "verificationNote": (
                                "Recovered BB from car-plan DBG stack"
                                if has_literal_bb
                                else f"Recovered BB from car-plan DBG stack (label read as '{tok.text.strip()}')"
                            ),
                        }
                    )
                    break

    # Per-elevator-scope relational sanity checks: never prune a larger lift's valid dims against another lift
    def _prune_pair(smaller_key: str, larger_key: str, strict: bool, label_s: str, label_l: str) -> None:
        all_smalls = [c for c in callouts if c["canonicalKey"] == smaller_key and c["numericValue"] is not None]
        all_larges = [c for c in callouts if c["canonicalKey"] == larger_key and c["numericValue"] is not None]
        if not all_smalls or not all_larges:
            return
        scope_groups: List[Tuple[Tuple[str, ...], List[Dict[str, Any]], List[Dict[str, Any]]]] = []
        unique_scopes = sorted(
            {tuple(sorted(c.get("elevatorScope") or [])) for c in all_smalls + all_larges}
        )
        for sk in unique_scopes:
            s_sub = [c for c in all_smalls if tuple(sorted(c.get("elevatorScope") or [])) == sk]
            l_sub = [c for c in all_larges if tuple(sorted(c.get("elevatorScope") or [])) == sk]
            if s_sub and l_sub:
                scope_groups.append((sk, s_sub, l_sub))
        if not scope_groups and len(unique_scopes) == 1:
            scope_groups.append((unique_scopes[0], all_smalls, all_larges))
        drop_ids: Set[int] = set()
        for _, smalls, larges in scope_groups:
            valid_pairs = [
                (s, l)
                for s in smalls
                for l in larges
                if (float(l["numericValue"]) > float(s["numericValue"]) if strict else float(l["numericValue"]) >= float(s["numericValue"]))
            ]
            if valid_pairs:
                valid_small_ids = {id(s) for s, _ in valid_pairs}
                valid_large_ids = {id(l) for _, l in valid_pairs}
                for s in smalls:
                    if id(s) not in valid_small_ids:
                        drop_ids.add(id(s))
                for l in larges:
                    if id(l) not in valid_large_ids:
                        drop_ids.add(id(l))
            else:
                note = f"Relational check failed: {label_l} <= {label_s}"
                for item in smalls + larges:
                    item["verificationStatus"] = "NEEDS_VERIFICATION"
                    item["verificationNote"] = note
        if drop_ids:
            callouts[:] = [c for c in callouts if id(c) not in drop_ids]

    _prune_pair("door_clear_height_hh", "door_raw_height_hr", False, "HH", "HR")
    _prune_pair("door_clear_width_ll", "door_raw_width_lr", False, "LL", "LR")
    _prune_pair("car_width_bb", "shaft_width_ww", True, "BB", "WW")
    _prune_pair("car_depth_dd", "shaft_depth_wd", True, "DD", "WD")

    car_dbgs = [
        c for c in callouts if c.get("canonicalKey") == "car_dbg" and c.get("numericValue") is not None
    ]
    cwt_dbgs = [
        c for c in callouts if c.get("canonicalKey") == "cwt_dbg" and c.get("numericValue") is not None
    ]
    if car_dbgs and cwt_dbgs:
        if any(
            float(cd["numericValue"]) <= float(cw["numericValue"])
            for cd in car_dbgs
            for cw in cwt_dbgs
        ):
            for item in car_dbgs + cwt_dbgs:
                item["verificationStatus"] = "NEEDS_VERIFICATION"
                item["verificationNote"] = "Relational check failed: Car DBG <= CWT DBG"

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
    sheet_category: str = "UNKNOWN",
    sub_views: Optional[List[str]] = None,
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
        min(0.955, hdr.y1 + 0.35),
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
    unmatched_body: List[SpatialToken] = []
    note_lines: List[SpatialToken] = []

    for tok in body:
        matched = match_desc_item_row(tok.text)
        if matched:
            canon_key, disp = matched
            item_rows.append((canon_key, disp, tok))
        else:
            unmatched_body.append(tok)

    dynamic_row_pat = re.compile(r"^\s*(\d{1,2}(?:[.,]\d{1,2})?)\s+([A-Za-z][A-Za-z0-9 /\-().]{2,48})\s*$")
    known_x_anchor = (
        sum(r[2].x0 for r in item_rows) / len(item_rows) if item_rows else anchor.x0
    )
    candidate_vals: List[SpatialToken] = []
    for tok in unmatched_body:
        t_clean = tok.text.strip()
        m_dyn = dynamic_row_pat.match(t_clean)
        x_aligned = (
            abs(tok.x0 - known_x_anchor) <= 0.055
            if item_rows
            else tok.x0 <= anchor.x0 + 0.12
        )
        if (
            m_dyn
            and x_aligned
            and not re.match(r"^(?:refer\s*to|only\s+for|note\b|comment\b)", t_clean, re.IGNORECASE)
            and not re.match(r"^\d+\s*(?:mm|kg|m/s|m2|m²|kn|kw|hz)\b", t_clean, re.IGNORECASE)
            and not re.match(
                r"^\d{1,2}\s*(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\b",
                t_clean,
                re.IGNORECASE,
            )
        ):
            num_part = m_dyn.group(1).replace(",", ".")
            label_part = re.sub(r"\s+", " ", m_dyn.group(2)).strip()
            num_slug = re.sub(r"[^0-9]+", "_", num_part).strip("_")
            lbl_slug = re.sub(r"[^a-z0-9]+", "_", label_part.lower()).strip("_")[:36]
            if num_slug and lbl_slug:
                item_rows.append((f"item_{num_slug}_{lbl_slug}", f"{num_part} {label_part}", tok))
                continue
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
            if (
                len(tok.text.strip()) <= 2
                or re.match(
                    r"^\d{1,2}\s*(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|[/\-.])\s*\d{2,4}$",
                    low_t,
                )
            ):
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

    item_keys = {r[0] for r in item_rows}
    sv_set = set(sub_views or ())
    if "COP_PANEL_VIEW" in sv_set and "CAR_INTERIOR_ITEMS" not in sv_set:
        desc_source_view: Optional[str] = "COP_PANEL_VIEW"
    elif "CAR_INTERIOR_ITEMS" in sv_set and "COP_PANEL_VIEW" not in sv_set:
        desc_source_view = "CAR_INTERIOR_ITEMS"
    elif sheet_category == "COP_DRAWING":
        desc_source_view = "COP_PANEL_VIEW"
    elif sheet_category == "CAR_INTERIOR_DRAWING":
        desc_source_view = "CAR_INTERIOR_ITEMS"
    elif item_keys & _CAR_INTERIOR_DESC_ITEM_KEYS:
        desc_source_view = "CAR_INTERIOR_ITEMS"
    elif item_keys & _COP_DESC_ITEM_KEYS:
        desc_source_view = "COP_PANEL_VIEW" if sheet_category != "LANDING_DRAWING" else "LANDING_OPENING_VIEW"
    elif sheet_category == "LANDING_DRAWING" or "LANDING_OPENING_VIEW" in sv_set:
        desc_source_view = "LANDING_OPENING_VIEW"
    elif "CAR_INTERIOR_ITEMS" in sv_set:
        desc_source_view = "CAR_INTERIOR_ITEMS"
    elif "COP_PANEL_VIEW" in sv_set:
        desc_source_view = "COP_PANEL_VIEW"
    else:
        desc_source_view = None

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
                "sourceView": desc_source_view,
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
                "sourceView": desc_source_view,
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
    sub_views: Optional[List[str]] = None,
) -> Tuple[List[Dict[str, Any]], List[SpatialToken]]:
    """
    Extract M/S drawing structural specs:
    - CAR_INTERIOR_DRAWING / CAR_INTERIOR_ITEMS (M-sheets): 90CW vertical strip OCR
      (exact CH/HH + COP wall view placement) and Ceiling Plan Trap Door presence.
    - COP_DRAWING / COP_PANEL_VIEW (S-sheets): Main COP & Ext. COP faceplate widths,
      lower cutout widths, and secondary Ext. COP dot-matrix display cutout width.
    """
    params: List[Dict[str, Any]] = []
    extra_tokens: List[SpatialToken] = []
    sv_set = set(sub_views or ())

    if sheet_category == "CAR_INTERIOR_DRAWING" or "CAR_INTERIOR_ITEMS" in sv_set:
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
                    "sourceView": "CAR_INTERIOR_ITEMS",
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
                    "sourceView": "CAR_INTERIOR_ITEMS",
                    "extractionMethod": extraction_method,
                    "confidence": 0.90,
                }
            )

    if sheet_category == "COP_DRAWING" or "COP_PANEL_VIEW" in sv_set:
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
                        "sourceView": "COP_PANEL_VIEW",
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
                        "sourceView": "COP_PANEL_VIEW",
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
                        "sourceView": "COP_PANEL_VIEW",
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
                        "sourceView": "COP_PANEL_VIEW",
                        "extractionMethod": extraction_method,
                        "confidence": 0.88,
                    }
                )

    return params, extra_tokens


_B_TRAVEL_PATS = (
    re.compile(r"\btravel\s*[:=]?\s*(\d{4,6})\s*(?:mm)?\b", re.IGNORECASE),
    re.compile(r"\b(\d{4,6})\s*(?:mm\s*)?travel\b", re.IGNORECASE),
)
_B_SHAFT_HEIGHT_PATS = (
    re.compile(r"\b(?:total\s+)?(?:shaft|well|hoistway)\s*height\s*[:=]?\s*(\d{4,6})\s*(?:mm)?\b", re.IGNORECASE),
    re.compile(r"\b(\d{4,6})\s*(?:mm\s*)?(?:shaft|well|hoistway)\s*height\b", re.IGNORECASE),
)
_B_EQUIP_FAMILIES: List[Tuple[str, re.Pattern[str]]] = [
    ("lcs", re.compile(r"\b(LCSS|LCS[0-9A-Z\-]*)\b", re.IGNORECASE)),
    ("hli", re.compile(r"\b((?:HLI|HL-H|HU-H)[0-9A-Z\-]*)\b", re.IGNORECASE)),
    ("lci", re.compile(r"\b(LCI[0-9A-Z\-]*)\b", re.IGNORECASE)),
    ("lop", re.compile(r"\b(LOP[0-9A-Z\-]*)\b", re.IGNORECASE)),
    ("frd", re.compile(r"\b(FRD(?:\s*AE)?|FIREMAN(?:'?S)?\s*(?:LIFT\s*)?SWITCH)\b", re.IGNORECASE)),
    ("frm", re.compile(r"\b(FRM[0-9A-Z\-]*)\b", re.IGNORECASE)),
    ("switch_button", re.compile(r"\b(KEY\s*SWITCH|PUSH\s*BUTTON|EMERGENCY\s*SWITCH|FIRE\s*SWITCH)\b", re.IGNORECASE)),
]


def extract_b_sheet_shaft_specs(
    tokens: List[SpatialToken],
    page_number: int,
    default_elevators: List[str],
    extraction_method: str,
    sheet_category: str = "UNKNOWN",
    sub_views: Optional[List[str]] = None,
) -> List[Dict[str, Any]]:
    """Extract Travel and Shaft Height callouts on B-sheet / section shaft views."""
    results: List[Dict[str, Any]] = []
    seen = set()
    scope = list(default_elevators)
    view_prov_clusters = _detect_view_provenance_clusters(tokens)
    sv_set = set(sub_views or ())

    def _shaft_source_view(tok: SpatialToken, canon_key: str) -> Optional[str]:
        resolved = _resolve_callout_source_view(
            tok, canon_key, scope, view_prov_clusters, sub_views
        )
        if resolved is not None:
            return resolved
        if sheet_category == "LAYOUT_B_SHEET":
            if "BUILDER_PIT_FORCES" in sv_set:
                return "BUILDER_PIT_FORCES"
            if "BUILDER_GUIDE_RAILS" in sv_set:
                return "BUILDER_GUIDE_RAILS"
        return None

    for tok in tokens:
        if tok.cx >= 0.72 and tok.cy >= 0.78:
            continue
        txt = tok.text.strip()
        if not txt or len(txt) > 120:
            continue

        for pat in _B_TRAVEL_PATS:
            m = pat.search(txt)
            if m:
                val = int(m.group(1))
                if val >= 2000 and ("b_sheet_travel", val) not in seen:
                    seen.add(("b_sheet_travel", val))
                    results.append(
                        {
                            "parameterName": "Shaft Travel (B-Sheet)",
                            "canonicalKey": "b_sheet_travel",
                            "elevatorScope": scope,
                            "rawValue": f"{val} mm",
                            "numericValue": float(val),
                            "unit": "mm",
                            "sourcePage": page_number,
                            "sourceRegion": "DIMENSION_CALLOUT",
                            "sourceView": _shaft_source_view(tok, "b_sheet_travel"),
                            "extractionMethod": extraction_method,
                            "confidence": 0.92 if extraction_method != "RAPIDOCR_CROP" else 0.84,
                        }
                    )
                break

        for pat in _B_SHAFT_HEIGHT_PATS:
            m = pat.search(txt)
            if m:
                val = int(m.group(1))
                if val >= 3000 and ("b_sheet_shaft_height", val) not in seen:
                    seen.add(("b_sheet_shaft_height", val))
                    results.append(
                        {
                            "parameterName": "Shaft Height (B-Sheet)",
                            "canonicalKey": "b_sheet_shaft_height",
                            "elevatorScope": scope,
                            "rawValue": f"{val} mm",
                            "numericValue": float(val),
                            "unit": "mm",
                            "sourcePage": page_number,
                            "sourceRegion": "DIMENSION_CALLOUT",
                            "sourceView": _shaft_source_view(tok, "b_sheet_shaft_height"),
                            "extractionMethod": extraction_method,
                            "confidence": 0.92 if extraction_method != "RAPIDOCR_CROP" else 0.84,
                        }
                    )
                break

    return results


def extract_b_sheet_equipment_counts(
    tokens: List[SpatialToken],
    page_number: int,
    default_elevators: List[str],
    extraction_method: str,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """
    Count landing equipment availability & device counts on LAYOUT_B_SHEET door/opening views
    position-independently (LCS, HLI, LCI, LOP, FRD, FRM, switch/button) regardless of XY placement.
    """
    hits_by_family: Dict[str, List[Tuple[float, float, str]]] = {}

    for tok in tokens:
        if tok.cx >= 0.72 and tok.cy >= 0.78:
            continue
        txt = tok.text.strip()
        if not txt or len(txt) > 48:
            continue
        if re.search(r"hole\s*provision|by\s*builder|by\s*others|legend|abbreviation|notes?\s*:", txt, re.IGNORECASE):
            continue

        matched_fire_family = False
        for fam, pat in _B_EQUIP_FAMILIES:
            if fam == "switch_button" and matched_fire_family:
                continue
            for m in pat.finditer(txt):
                code = re.sub(r"\s+", " ", m.group(1).strip().upper())
                if code == "LCSS":
                    code = "LCS5"
                if fam in {"frd", "frm"}:
                    matched_fire_family = True
                pts = hits_by_family.setdefault(fam, [])
                if not any(abs(tok.cx - px) <= 0.015 and abs(tok.cy - py) <= 0.015 for px, py, _ in pts):
                    pts.append((tok.cx, tok.cy, code))

    spec_entries: List[Dict[str, Any]] = []
    inventory: List[Dict[str, Any]] = []
    scope = list(default_elevators)

    for fam, pts in sorted(hits_by_family.items()):
        count = len(pts)
        if count <= 0:
            continue
        codes = sorted({c for _, _, c in pts})
        spec_entries.append(
            {
                "parameterName": f"Landing Equipment Count ({fam.upper()})",
                "canonicalKey": f"b_equip_count_{fam}",
                "elevatorScope": scope,
                "rawValue": f"{count} ({', '.join(codes)})",
                "numericValue": float(count),
                "unit": "pcs",
                "sourcePage": page_number,
                "sourceRegion": "NOTE_BLOCK",
                "extractionMethod": extraction_method,
                "confidence": 0.90 if extraction_method != "RAPIDOCR_CROP" else 0.84,
            }
        )
        inventory.append(
            {
                "deviceFamily": fam.upper(),
                "count": count,
                "codes": codes,
                "elevatorScope": scope,
                "sourcePage": page_number,
            }
        )

    return spec_entries, inventory
