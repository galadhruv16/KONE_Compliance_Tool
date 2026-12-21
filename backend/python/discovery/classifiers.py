from functools import lru_cache
import re
from typing import Any, Dict, List, Optional, Tuple

from rule_pack import get_cover_page_exclusions, get_view_signatures

_SHEET_CATEGORIES = (
    "FLOOR_CHART",
    "G_SHEET",
    "I_SHEET",
    "LAYOUT_A_SHEET",
    "LAYOUT_B_SHEET",
    "LANDING_DRAWING",
    "CAR_INTERIOR_DRAWING",
    "COP_DRAWING",
)

_LEGEND_STOP_LINE_RE = re.compile(
    r"(?:technical\s+specification|car\s+(?:and|&)\s+shaft|lift\s+section|elevator\s+section|"
    r"machine\s+room\s+(?:plan|layout|door)|headroom\s*&?\s*pit|buffer\s+compressed|"
    r"forces?\s+on\s+pit|guide\s+rail|floor\s*chart|floor\s*n[o0]\b|view\s+from\s+landing|"
    r"for\s+landing\s+call|description\s+of\s+items|plan\s+for\s+hook|terrace\s+plan|"
    r"for\s+elevator\(?s\)?|car\s+interior\s+drawing|cop\s+drawing|car\s+operating\s+panel|equipment\s*numb)",
    re.IGNORECASE,
)

# Packet-level title-block umbrella phrases that score title-block conventions
# without fabricating body sub-views (e.g. "LAYOUT FOR BUILDER" on B-3 guide rails).
_TB_UMBRELLA_PATTERNS = frozenset(
    {
        "general\\s+(?:drawing|arrangement|specification)",
        "[il]nstallat[il][o0]n\\s+lay[o0]ut",
        "lay[o0]ut\\s+f[o0]r\\s+bu[il]lder",
        "auth[o0]r[il]ty\\s+appr[o0]val",
        "appr[o0]val\\s+lay[o0]ut",
        "f[o0]r\\s+elevat[o0]r\\(?s\\)?",
        "l[ao]nd[il]ng\\s+draw[il]ng",
    }
)

_CAD_DIM_CALLOUT_RE = re.compile(
    r"\b\d{3,4}\s*(?:SH|PH|CH|WW|WD|BB|DD|LL|LR|HR|DBG)\b",
    re.IGNORECASE,
)

_DEFAULT_CATEGORY_SUBVIEW: Dict[str, str] = {
    "G_SHEET": "TECH_SPEC_TABLE",
    "I_SHEET": "CAR_SHAFT_SECTION",
    "LAYOUT_A_SHEET": "AUTHORITY_CLEARANCE_TABLE",
    "LAYOUT_B_SHEET": "BUILDER_PIT_FORCES",
    "FLOOR_CHART": "FLOOR_CHART_SCHEDULE",
    "LANDING_DRAWING": "LANDING_OPENING_VIEW",
    "CAR_INTERIOR_DRAWING": "CAR_INTERIOR_ITEMS",
    "COP_DRAWING": "COP_PANEL_VIEW",
}


@lru_cache(maxsize=1)
def _compiled_view_signatures() -> Dict[str, Dict[str, Any]]:
    raw = get_view_signatures()
    compiled: Dict[str, Dict[str, Any]] = {}
    for tag, sig in raw.items():
        compiled[tag] = {
            "patterns": [
                (pat, re.compile(pat, re.IGNORECASE)) for pat in sig["patterns"]
            ],
            "excludePatterns": [
                re.compile(ep, re.IGNORECASE) for ep in sig.get("excludePatterns", [])
            ],
            "categoryAffinity": str(sig["categoryAffinity"]),
            "weight": float(sig["weight"]),
            "minHits": int(sig.get("minHits", 1)),
        }
    return compiled


@lru_cache(maxsize=1)
def _compiled_cover_exclusions() -> List[Tuple[str, re.Pattern[str]]]:
    return [
        (pat, re.compile(pat, re.IGNORECASE)) for pat in get_cover_page_exclusions()
    ]


_ABBREV_HEADER_RE = re.compile(
    r"^\s*abbreviations(?:\s+used)?\s*:?|\babbreviations\s*:|\babbreviations\s+used\b",
    re.IGNORECASE,
)
_ABBREV_LEGEND_LINE_RE = re.compile(
    r"^\s*(?:WW|WD|BB|DD|D0|DBG|LL|HH|LR|HR|CH|CL|PH|SH|H)\s*[-–:]?\s*(?:SHAFT|CAR|DOOR|DISTANCE|CENTRE|CENTER|PIT|HEADROOM|TRAVEL|STRUCTURAL|OPERATING)\b",
    re.IGNORECASE,
)
_KNOWN_ABBREV_DEF_LINE_RE = re.compile(
    r"^(?:WW|WD|BB|DD|D0|DBG|LL|HH|LR|HR|CH|CL|PH|SH|H|COP|LOP|LCS|HLI|KDS|FFL|SSL|OC|MR|MRL)\s*[-–:=]\s*\S",
    re.IGNORECASE,
)
_HARD_LEGEND_STOP_RE = re.compile(
    r"(?:technical\s+specification|floor\s*chart|equipment\s*numb|cop\s+drawing|car\s+interior\s+drawing)",
    re.IGNORECASE,
)


def sanitize_legend_text(text: str) -> str:
    """Strip ABBREVIATIONS legend blocks, standalone CAD legend definitions, cross-reference pointers, and MR alignment prose."""
    if not text:
        return ""
    lines = text.splitlines()
    out_lines: List[str] = []
    in_abbrev = False
    abbrev_chars = 0
    for line in lines:
        stripped = line.strip()
        low = stripped.lower()
        if in_abbrev:
            is_abbrev_def_line = bool(_KNOWN_ABBREV_DEF_LINE_RE.match(stripped)) and not bool(_HARD_LEGEND_STOP_RE.search(low))
            if not stripped or (not is_abbrev_def_line and _LEGEND_STOP_LINE_RE.search(low)) or abbrev_chars > 2600:
                in_abbrev = False
            else:
                abbrev_chars += len(stripped) + 1
                continue
        if _ABBREV_HEADER_RE.search(stripped):
            prefix = re.split(r"abbreviations(?:\s+used)?\s*:?", line, maxsplit=1, flags=re.IGNORECASE)[0]
            if prefix.strip():
                out_lines.append(prefix)
            in_abbrev = True
            abbrev_chars = len(stripped)
            continue
        if _ABBREV_LEGEND_LINE_RE.match(stripped):
            continue
        out_lines.append(line)

    cleaned = "\n".join(out_lines)
    cleaned = re.sub(
        r"reservation\s+for\s+car\s+interior\s+finishes\s+by\s+customer",
        " ",
        cleaned,
        flags=re.IGNORECASE,
    )
    cleaned = re.sub(r"car\s+shell\s+floor\s+thickness", " ", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"(?:see|refer)\s+technical\s+specification[^\n.]*", " ", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"aligned\s+with\s+the\s+machine\s+room[^\n.]*", " ", cleaned, flags=re.IGNORECASE)
    return cleaned


def _compute_floor_chart_signals(
    tb_lower: str, top_lower: str, body_lower: str
) -> Tuple[bool, bool, bool, int]:
    all_lower = f"{tb_lower}\n{top_lower}\n{body_lower}"
    has_fc_tb = "floor chart" in tb_lower
    has_fc_title_body = "floor chart" in top_lower or "floor chart" in body_lower
    has_fc_no_hdr = bool(re.search(r"fl[o0][oe]r\s*n[o0]\b", all_lower))
    has_fc_mark_hdr = bool(re.search(r"fl[o0][oe]r\s*m[ao]rk", all_lower))
    has_fc_dist_hdr = bool(re.search(r"fl[o0][oe]r\s*d[il]s", all_lower))
    has_fc_kds = bool(re.search(r"\b(?:kds|kss|ksc)[0-9o]{2,3}\b", all_lower))
    fc_signals = 0
    for pat in (
        r"fl[o0][oe]r\s*m[ao]rk",
        r"fl[o0][oe]r\s*d[il]s",
        r"served\s*side",
        r"serv[il]ce\s*(?:fl|a\b)",
        r"landing\s*call\s*and",
        r"\b(?:kds|kss|ksc)[0-9o]{2,3}\b",
        r"\bhli[-–]?h\b",
        r"\blcs\d\b",
    ):
        if re.search(pat, top_lower) or re.search(pat, body_lower):
            fc_signals += 1

    has_fc_table_structure = (
        (has_fc_no_hdr and (has_fc_mark_hdr or has_fc_dist_hdr or has_fc_kds))
        or fc_signals >= 3
    )
    return has_fc_tb, has_fc_title_body, has_fc_table_structure, fc_signals


def _match_cover_page_exclusion(
    tb_lower: str,
    top_lower: str,
    all_clean: str,
    has_fc_table_structure: bool,
) -> Optional[str]:
    if (
        "technical specification for elevator" in all_clean
        or ("rated load" in all_clean and "rated speed" in all_clean)
        or has_fc_table_structure
        or "floor chart" in all_clean
    ):
        return None

    has_cad_dims = bool(_CAD_DIM_CALLOUT_RE.search(all_clean))
    header_zone = f"{tb_lower}\n{top_lower}"
    strong_cover_pats = ("floor plan view", "list of drawings", "drawing index", "document index", "cover sheet")
    for raw_pat, compiled in _compiled_cover_exclusions():
        if compiled.search(header_zone):
            if not has_cad_dims or any(tok in raw_pat for tok in strong_cover_pats):
                return raw_pat
        elif compiled.search(all_clean) and not has_cad_dims:
            return raw_pat
    return None


def count_view_signature_hits(text: str) -> int:
    """Count total semantic view-signature pattern hits across sanitized page text."""
    cleaned = sanitize_legend_text(text)
    if not cleaned.strip():
        return 0
    total_hits = 0
    for sig in _compiled_view_signatures().values():
        if any(ep.search(cleaned) for ep in sig["excludePatterns"]):
            continue
        total_hits += sum(1 for _, cre in sig["patterns"] if cre.search(cleaned))
    return total_hits


def detect_sub_views(
    tb_text: str,
    panel_text: str,
    mid_text: str,
    top_text: str,
    body_text: str,
) -> List[str]:
    """Detect semantic sub-views FIRST from combined sanitized page text (multi-label view-bag)."""
    tb_clean = sanitize_legend_text(tb_text)
    content_clean = sanitize_legend_text("\n".join([top_text, panel_text, mid_text, body_text]))
    all_clean = sanitize_legend_text("\n".join([tb_text, top_text, panel_text, mid_text, body_text]))

    views: List[str] = []

    def add_view(tag: str) -> None:
        if tag not in views:
            views.append(tag)

    sigs = _compiled_view_signatures()
    for tag, sig in sigs.items():
        if any(ep.search(all_clean) for ep in sig["excludePatterns"]):
            continue
        hits = 0
        for raw_pat, cre in sig["patterns"]:
            if cre.search(content_clean):
                hits += 1
            elif raw_pat not in _TB_UMBRELLA_PATTERNS and cre.search(tb_clean):
                hits += 1
        if hits >= sig["minHits"]:
            add_view(tag)

    # Multi-line / column-separated Floor Chart header safety check
    _, _, has_fc_table_structure, _ = _compute_floor_chart_signals(
        tb_text.lower(), top_text.lower(), body_text.lower()
    )
    if has_fc_table_structure and not any(
        ep.search(all_clean) for ep in sigs["FLOOR_CHART_SCHEDULE"]["excludePatterns"]
    ):
        add_view("FLOOR_CHART_SCHEDULE")

    # Guard CAR_SHAFT_SECTION against bare "for elevator(s)" / "installation layout" on
    # non-I sheets and standalone MR / Shaft Overview / Hook Terrace sheets
    if "CAR_SHAFT_SECTION" in views:
        section_guard_views = {
            "AUTHORITY_CLEARANCE_TABLE",
            "BUILDER_PIT_FORCES",
            "BUILDER_GUIDE_RAILS",
            "REACTION_LOADS_PIT",
            "REACTION_LOADS_MR",
            "LANDING_OPENING_VIEW",
            "FLOOR_CHART_SCHEDULE",
            "CAR_INTERIOR_ITEMS",
            "COP_PANEL_VIEW",
            "MACHINE_ROOM_PLAN",
            "SHAFT_OVERVIEW",
            "HOOK_TERRACE_PLAN",
        }
        has_explicit_i_cue = (
            "CAR_SHAFT_PLAN" in views
            or "LIFT_SECTION_VIEW" in views
            or bool(
                re.search(
                    r"(?:car\s+(?:and|&)\s+shaft|pit\s+and\s+top\s+clearances?|"
                    r"top\s+clearances?|pit\s+clearances?|plumb[il]ng)",
                    content_clean,
                    re.IGNORECASE,
                )
            )
        )
        if any(v in section_guard_views for v in views) and not has_explicit_i_cue:
            views.remove("CAR_SHAFT_SECTION")

    # Preserve CAR_SHAFT_SECTION co-tag whenever CAR_SHAFT_PLAN or LIFT_SECTION_VIEW is present
    if ("CAR_SHAFT_PLAN" in views or "LIFT_SECTION_VIEW" in views) and not any(
        ep.search(all_clean) for ep in sigs["CAR_SHAFT_SECTION"]["excludePatterns"]
    ):
        add_view("CAR_SHAFT_SECTION")

    return views


def finalize_sub_views(sheet_category: str, detected_views: List[str]) -> List[str]:
    """Finalize view-bag after classification (clearing cover pages; defaulting bare titled sheets)."""
    if sheet_category == "UNKNOWN_NEEDS_REVIEW":
        return [v for v in detected_views if v == "BRACKET_DETAIL"]
    views = list(detected_views)
    if not views:
        default_tag = _DEFAULT_CATEGORY_SUBVIEW.get(sheet_category)
        if default_tag:
            views.append(default_tag)
    return views


def extract_drawing_and_sheet_code(
    tb_text: str, all_text: str = ""
) -> Tuple[Optional[str], Optional[str]]:
    """
    Extract normalized drawing number and sheet code such as G-1, A-1, B-4, I-2.
    Supports standard KONE long drawing IDs, local KONE-GAD-* IDs, generic alphanumeric
    project-drawing IDs (e.g., PRJ-202601-G-1), and explicit Sheet No./Code headers.
    Bare sheet codes (e.g. B-1) are searched only in the title block (`tb_text`) so body
    notes like '(see drawing B-1)' never fabricate false sheet codes.
    """
    text_joined = f"{tb_text}\n{all_text}" if all_text else tb_text
    drg_pat = re.compile(
        r"(?:T[- ]?)?-?(\d{7,}-\d{2}-\d{2})-([A-Z1C8])-(\d{1,2})\b",
        re.IGNORECASE,
    )
    m = drg_pat.search(text_joined)
    drawing_number: Optional[str] = None
    sheet_code: Optional[str] = None

    if m:
        core = m.group(1)
        raw_letter = m.group(2).upper()
        num = m.group(3)
        if raw_letter == "1" and "install" in text_joined.lower():
            raw_letter = "I"
        elif raw_letter == "C" and "general" in text_joined.lower():
            raw_letter = "G"
        elif raw_letter == "8" and "builder" in text_joined.lower():
            raw_letter = "B"
        sheet_code = f"{raw_letter}-{num}"
        drawing_number = f"T-{core}-{sheet_code}"
        return drawing_number, sheet_code

    generic_drg_pat = re.compile(
        r"\b([A-Z0-9]{2,8}[-_]\d{4,})[-_]([GABIMSL])-?(\d{1,2})\b",
        re.IGNORECASE,
    )
    m_gen = generic_drg_pat.search(text_joined)
    if m_gen:
        core = m_gen.group(1).upper()
        letter = m_gen.group(2).upper()
        num = m_gen.group(3)
        sheet_code = f"{letter}-{num}"
        drawing_number = f"{core}-{sheet_code}"
        return drawing_number, sheet_code

    header_code = re.search(
        r"Sheet\s*(?:No\.?|Code)?\s*[:\-]\s*([GABIMSL]-?\d{1,2})\b",
        text_joined,
        re.IGNORECASE,
    )
    if header_code:
        raw = header_code.group(1).upper()
        sheet_code = raw if "-" in raw else f"{raw[0]}-{raw[1:]}"
        return drawing_number, sheet_code

    local_kone_pat = re.compile(
        r"\b(KONE[-_]GAD[-_][A-Z0-9]{2,12}[-_]\d{1,3})\b",
        re.IGNORECASE,
    )
    m_local = local_kone_pat.search(tb_text) or local_kone_pat.search(text_joined)
    if m_local:
        drawing_number = m_local.group(1).upper()
        return drawing_number, None

    tb_scrubbed = re.sub(
        r"(?:see|refer|drawing)\s+[GABIMSL]-\d{1,2}\b",
        " ",
        tb_text,
        flags=re.IGNORECASE,
    )
    fallback_code = re.search(r"\b([GABIMSL]-\d{1,2})\b", tb_scrubbed, re.IGNORECASE)
    if fallback_code:
        sheet_code = fallback_code.group(1).upper()

    return drawing_number, sheet_code


def classify_sheet_category_with_mode(
    title_block_text: str,
    top_header_text: str,
    body_text: str,
    sheet_code: Optional[str],
    precomputed_sub_views: Optional[List[str]] = None,
) -> Tuple[str, float, List[str], str]:
    """
    View-bag-first sheet classification.
    1. Compute semantic subViews[] across sanitized page text (or use precomputed_sub_views).
    2. Check coverPageExclusions before finalizing so architectural cover/index pages
       classify safely as UNKNOWN_NEEDS_REVIEW.
    3. Score sheetCategory from title-block convention signals PLUS accumulated
       categoryAffinity weights from detected subViews[].
    4. Return (sheetCategory, confidence, reasons, discoveryMode).
    """
    tb_lower = title_block_text.lower()
    top_lower = top_header_text.lower()
    body_lower = body_text.lower()
    tb_clean = sanitize_legend_text(tb_lower)
    top_clean = sanitize_legend_text(top_lower)
    body_clean = sanitize_legend_text(body_lower)
    all_clean = f"{tb_clean}\n{top_clean}\n{body_clean}"
    code_up = (sheet_code or "").upper()

    sub_views = (
        list(precomputed_sub_views)
        if precomputed_sub_views is not None
        else detect_sub_views(title_block_text, "", "", top_header_text, body_text)
    )

    has_fc_tb, has_fc_title_body, has_fc_table_structure, fc_signals = _compute_floor_chart_signals(
        tb_lower, top_lower, body_lower
    )

    # Check declarative coverPageExclusions before scoring/finalizing
    cover_hit = _match_cover_page_exclusion(tb_lower, top_lower, all_clean, has_fc_table_structure)
    if cover_hit is not None:
        return (
            "UNKNOWN_NEEDS_REVIEW",
            0.25,
            [f"Architectural floor plan / drawing index cover sheet ({cover_hit})"],
            "CONTENT_DRIVEN",
        )

    tb_scores: Dict[str, float] = {cat: 0.0 for cat in _SHEET_CATEGORIES}
    content_scores: Dict[str, float] = {cat: 0.0 for cat in _SHEET_CATEGORIES}
    cat_reasons: Dict[str, List[str]] = {cat: [] for cat in _SHEET_CATEGORIES}

    def add_tb(cat: str, pts: float, reason: str) -> None:
        tb_scores[cat] += pts
        if reason not in cat_reasons[cat]:
            cat_reasons[cat].append(reason)

    def add_content(cat: str, pts: float, reason: str) -> None:
        content_scores[cat] += pts
        if reason not in cat_reasons[cat]:
            cat_reasons[cat].append(reason)

    # --- A. Title-block & sheet-code convention signals ---
    if has_fc_tb:
        add_tb("FLOOR_CHART", 0.60, "Title block matches Floor Chart")
    elif has_fc_title_body:
        add_content("FLOOR_CHART", 0.40, "Header/body contains Floor Chart title")

    if "general drawing" in tb_lower or "general arrangement" in tb_lower or "general specification" in tb_lower:
        add_tb("G_SHEET", 0.60, "Matched General Drawing / Technical Specification title block")
    elif "general" in tb_lower:
        add_tb("G_SHEET", 0.45, "Matched General sheet header")
    if code_up.startswith("G-"):
        add_tb("G_SHEET", 0.40, "Matched G-series sheet code")

    if (
        "installation layout" in tb_lower
        or "installatic" in tb_lower
        or "car and shaft plan" in tb_lower
        or "lift section view" in tb_lower
    ):
        add_tb("I_SHEET", 0.60, "Matched Installation Layout title block")
    if code_up.startswith("I-"):
        add_tb("I_SHEET", 0.40, "Matched I-series sheet code")

    if (
        "authority approval" in tb_lower
        or "approval layout" in tb_lower
        or "top & bottom clearance" in tb_lower
        or "buffer compressed" in tb_lower
    ):
        add_tb("LAYOUT_A_SHEET", 0.60, "Matched Authority Approval title block")
    if code_up.startswith("A-"):
        add_tb("LAYOUT_A_SHEET", 0.40, "Matched A-series sheet code")

    if (
        "layout for builder" in tb_lower
        or "lifting hook detail" in tb_lower
        or "forces on pit" in tb_lower
        or "guide rail and bracket" in tb_lower
        or "guide rail and dividing beam" in tb_lower
        or bool(re.search(r"gu[ai]{1,2}de\s*r[ao]i?l\s*(?:and|&)\s*(?:[a-z]{4,9}\s*be[ao]m|br[ao]cket)", tb_lower))
    ):
        add_tb("LAYOUT_B_SHEET", 0.58, "Matched Layout for Builder title block")
    if code_up.startswith("B-"):
        add_tb("LAYOUT_B_SHEET", 0.38, "Matched B-series sheet code")

    if not has_fc_table_structure:
        if "landing drawing" in tb_lower or "landlng drawing" in tb_lower:
            add_tb("LANDING_DRAWING", 0.60, "Matched Landing Drawing title block")
        if code_up.startswith("L-"):
            add_tb("LANDING_DRAWING", 0.40, "Matched L-series sheet code")

    if "car interior" in tb_lower or "car lnterior" in tb_lower:
        add_tb("CAR_INTERIOR_DRAWING", 0.60, "Matched Car Interior Drawing title block")
    if code_up.startswith("M-"):
        add_tb("CAR_INTERIOR_DRAWING", 0.40, "Matched M-series sheet code")

    if "cop drawing" in tb_lower or "car operating panel" in tb_lower:
        add_tb("COP_DRAWING", 0.60, "Matched COP Drawing title block")
    if code_up.startswith("S-"):
        add_tb("COP_DRAWING", 0.40, "Matched S-series sheet code")

    # --- B. Accumulated categoryAffinity weights from detected subViews[] ---
    sigs = _compiled_view_signatures()
    for tag in sub_views:
        sig = sigs.get(tag)
        if not sig:
            continue
        affinity = sig["categoryAffinity"]
        if affinity not in content_scores:
            continue
        if has_fc_table_structure and affinity in ("LAYOUT_B_SHEET", "LANDING_DRAWING"):
            continue
        add_content(affinity, sig["weight"], f"Detected {tag} sub-view content")

    # Floor Chart schedule host precedence and partial schedule signals
    if "FLOOR_CHART_SCHEDULE" not in sub_views and fc_signals >= 2:
        add_content("FLOOR_CHART", 0.35, "Partial Floor Chart schedule signals detected")
    if (has_fc_tb or has_fc_title_body or has_fc_table_structure) and (
        "layout for builder" in tb_lower or code_up.startswith("B-")
    ):
        fc_host_pts = 0.75 if has_fc_table_structure else 0.38
        add_content("FLOOR_CHART", fc_host_pts, "Floor Chart schedule hosted on B-series builder sheet")
    elif has_fc_table_structure and (
        "landing raw opening" in tb_lower
        or "view from landing" in all_clean
        or "for landing call" in all_clean
    ):
        add_content("FLOOR_CHART", 0.30, "Floor Chart schedule co-hosted with landing opening views")

    # Secondary structural/content signals not already covered by a detected subView
    if "TECH_SPEC_TABLE" not in sub_views and (
        "specification" in all_clean
        and ("rated load" in all_clean or "equipment" in all_clean or "general" in tb_lower)
    ):
        add_content("G_SHEET", 0.45, "Detected technical specification table content")

    if not has_fc_table_structure and "BUILDER_PIT_FORCES" not in sub_views and "BUILDER_GUIDE_RAILS" not in sub_views:
        if "structural opening" in all_clean or "hole provision by customer" in all_clean:
            add_content("LAYOUT_B_SHEET", 0.35, "Detected Builder structural forces / landing opening content")

    if "CAR_INTERIOR_ITEMS" not in sub_views:
        interior_finish_hits = sum(
            1 for kw in ("car wall", "car ceiling", "car floor", "handrail", "mirror") if kw in all_clean
        )
        if "car interior" in top_clean or "car interior" in body_clean or interior_finish_hits >= 2:
            add_content("CAR_INTERIOR_DRAWING", 0.40, "Detected Car Interior finish / architectural cues")

    scores = {cat: tb_scores[cat] + content_scores[cat] for cat in _SHEET_CATEGORIES}
    ranked = sorted(scores.items(), key=lambda kv: kv[1], reverse=True)
    top1_cat, top1_score = ranked[0]
    top2_cat, top2_score = ranked[1]

    # Allow genuine multi-view content-driven combined sheets (e.g. TECH_SPEC_TABLE + BUILDER_PIT_FORCES
    # without title blocks) to resolve instead of abstaining on close affinity weights, while keeping
    # ambiguous TB-vs-single-cue sheets and bare sheet codes in UNKNOWN_NEEDS_REVIEW.
    strong_content_views = [
        v for v in sub_views if v not in ("BRACKET_DETAIL", "CAR_SHAFT_SECTION")
    ]
    is_multi_view_content = (
        len(strong_content_views) >= 2
        and content_scores[top1_cat] >= 0.55
        and content_scores[top2_cat] >= 0.40
        and tb_scores[top1_cat] == 0.0
        and tb_scores[top2_cat] == 0.0
    )

    if top1_score < 0.45 or (
        not is_multi_view_content and top1_score < 0.85 and (top1_score - top2_score) < 0.12
    ):
        reasons = list(cat_reasons[top1_cat]) if top1_score > 0 else []
        if top1_score > 0 and (top1_score - top2_score) < 0.12 and top2_score > 0:
            reasons.append(
                f"Ambiguous sheet classification ({top1_cat}={top1_score:.2f} vs {top2_cat}={top2_score:.2f}); routed for review"
            )
        else:
            reasons.append("Sheet type could not be verified with high confidence")
        return (
            "UNKNOWN_NEEDS_REVIEW",
            round(min(0.45, max(0.10, top1_score)), 2),
            reasons,
            "CONTENT_DRIVEN",
        )

    discovery_mode = (
        "TITLE_BLOCK_CONVENTION" if tb_scores.get(top1_cat, 0.0) > 0.0 else "CONTENT_DRIVEN"
    )
    return top1_cat, round(min(0.98, top1_score), 2), cat_reasons[top1_cat], discovery_mode


def classify_sheet_category(
    title_block_text: str,
    top_header_text: str,
    body_text: str,
    sheet_code: Optional[str],
    precomputed_sub_views: Optional[List[str]] = None,
) -> Tuple[str, float, List[str]]:
    cat, conf, reasons, _ = classify_sheet_category_with_mode(
        title_block_text,
        top_header_text,
        body_text,
        sheet_code,
        precomputed_sub_views=precomputed_sub_views,
    )
    return cat, conf, reasons


def classify_sub_views(
    sheet_category: Optional[str],
    tb_text: str,
    panel_text: str,
    mid_text: str,
    top_text: str,
    body_text: str,
    precomputed_views: Optional[List[str]] = None,
) -> List[str]:
    """Identify semantic sub-views/tables present on a page for entity-level mapping."""
    views = (
        list(precomputed_views)
        if precomputed_views is not None
        else detect_sub_views(tb_text, panel_text, mid_text, top_text, body_text)
    )
    if sheet_category is None:
        return views

    if sheet_category == "I_SHEET" and not any(
        v in views
        for v in ("MACHINE_ROOM_PLAN", "HOOK_TERRACE_PLAN", "SHAFT_OVERVIEW", "CAR_SHAFT_PLAN", "LIFT_SECTION_VIEW")
    ):
        panel_mid_clean = sanitize_legend_text("\n".join([panel_text, mid_text, top_text, body_text])).lower()
        has_car_pit_view = any(
            kw in panel_mid_clean
            for kw in ("for elevator(s)", "plumbing:", "guides:", "top clearances", "pit clearances")
        )
        if not has_car_pit_view and (
            "steel beam" in panel_mid_clean or "cop" in panel_mid_clean or "cl door" in panel_mid_clean
        ):
            views.append("SHAFT_OVERVIEW")

    if (
        sheet_category in ("LAYOUT_B_SHEET", "FLOOR_CHART")
        and "LANDING_OPENING_VIEW" not in views
        and "REACTION_LOADS_PIT" not in views
        and "BUILDER_GUIDE_RAILS" not in views
    ):
        panel_mid_clean = sanitize_legend_text("\n".join([panel_text, mid_text, top_text, body_text])).lower()
        if re.search(r"\b\d{3,4}\s*(?:lr|ll|hr|hh)\b", panel_mid_clean) or re.search(
            r"\bfloor\s*(?:g|b\d|\d{1,2}\s*[-~]\s*\d{1,2})\b", panel_mid_clean
        ):
            views.append("LANDING_OPENING_VIEW")

    return finalize_sub_views(sheet_category, views)


def extract_revision_and_page_label(title_block_lines: List[str]) -> Tuple[Optional[str], Optional[str]]:
    joined = "\n".join(title_block_lines)
    # Exclude product version tokens like CAMOS R25.2
    cleaned = re.sub(r"CAMOS\s*R\d+(?:\.\d+)?", "", joined, flags=re.IGNORECASE)
    rev_match = re.search(
        r"\bREV(?:ISION)?\s*[:\-]?\s*(R?\d{1,2}|[A-Z])\b|\b(R\d{1,2})(?!\.\d)\b",
        cleaned,
        re.IGNORECASE,
    )
    revision_tag: Optional[str] = None
    if rev_match:
        tok = (rev_match.group(1) or rev_match.group(2) or "").upper()
        if tok:
            revision_tag = tok if tok.startswith("R") else f"R{tok}"

    sheet_pg_match = re.search(
        r"(?:SHEET[A-Z]?\s*:?\s*(\d{1,3}\s*OF\s*\d{1,3})|(\d{1,3}\s*\(\s*\d{1,3}\s*\)))",
        joined,
        re.IGNORECASE,
    )
    sheet_page_label = (
        re.sub(r"\s+", " ", (sheet_pg_match.group(1) or sheet_pg_match.group(2))).strip()
        if sheet_pg_match
        else None
    )
    return revision_tag, sheet_page_label
