import re
from typing import Dict, List, Optional, Tuple


def extract_drawing_and_sheet_code(text_joined: str) -> Tuple[Optional[str], Optional[str]]:
    """
    Extract normalized drawing number and sheet code such as G-1, A-1, B-4, I-2.
    Supports standard KONE long drawing IDs, generic alphanumeric project-drawing IDs
    (e.g., PRJ-202601-G-1 or KONE_12345_I2), and explicit Sheet No./Code headers.
    """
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

    fallback_code = re.search(r"\b([GABIMSL]-\d{1,2})\b", text_joined, re.IGNORECASE)
    if fallback_code:
        sheet_code = fallback_code.group(1).upper()

    return drawing_number, sheet_code


def classify_sheet_category(
    title_block_text: str,
    top_header_text: str,
    body_text: str,
    sheet_code: Optional[str],
) -> Tuple[str, float, List[str]]:
    tb_lower = title_block_text.lower()
    top_lower = top_header_text.lower()
    body_lower = body_text.lower()
    all_lower = f"{tb_lower}\n{top_lower}\n{body_lower}"
    code_up = (sheet_code or "").upper()

    scores: Dict[str, float] = {
        "FLOOR_CHART": 0.0,
        "G_SHEET": 0.0,
        "I_SHEET": 0.0,
        "LAYOUT_A_SHEET": 0.0,
        "LAYOUT_B_SHEET": 0.0,
        "LANDING_DRAWING": 0.0,
        "CAR_INTERIOR_DRAWING": 0.0,
        "COP_DRAWING": 0.0,
    }
    cat_reasons: Dict[str, List[str]] = {cat: [] for cat in scores}

    def add_score(cat: str, pts: float, reason: str) -> None:
        scores[cat] += pts
        if reason not in cat_reasons[cat]:
            cat_reasons[cat].append(reason)

    # --- 1. FLOOR_CHART ---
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
    if has_fc_tb:
        add_score("FLOOR_CHART", 0.60, "Title block matches Floor Chart")
    elif has_fc_title_body:
        add_score("FLOOR_CHART", 0.40, "Header/body contains Floor Chart title")
    if has_fc_table_structure:
        add_score("FLOOR_CHART", 0.60, "Identified Floor Chart / landing stop schedule table")
    elif fc_signals >= 2:
        add_score("FLOOR_CHART", 0.35, "Partial Floor Chart schedule signals detected")
    if (has_fc_tb or has_fc_title_body or has_fc_table_structure) and (
        "layout for builder" in tb_lower or code_up.startswith("B-")
    ):
        fc_host_pts = 0.75 if has_fc_table_structure else 0.38
        add_score("FLOOR_CHART", fc_host_pts, "Floor Chart schedule hosted on B-series builder sheet")

    # --- 2. G_SHEET ---
    if "general drawing" in tb_lower or "general arrangement" in tb_lower:
        add_score("G_SHEET", 0.60, "Matched General Drawing / Technical Specification title block")
    elif "general" in tb_lower:
        add_score("G_SHEET", 0.45, "Matched General sheet header")
    if code_up.startswith("G-"):
        add_score("G_SHEET", 0.40, "Matched G-series sheet code")
    if (
        "technical specification" in all_lower
        or ("specification" in all_lower and ("rated load" in all_lower or "equipment" in all_lower or "general" in tb_lower))
    ):
        add_score("G_SHEET", 0.45, "Detected technical specification table content")

    # --- 3. I_SHEET ---
    if "installation layout" in tb_lower or "installatic" in tb_lower:
        add_score("I_SHEET", 0.60, "Matched Installation Layout title block")
    if code_up.startswith("I-"):
        add_score("I_SHEET", 0.40, "Matched I-series sheet code")
    if "plan for hook" in all_lower or "hook at lmr" in all_lower or "terrace plan" in all_lower:
        add_score("I_SHEET", 0.50, "Matched Terrace / LMR Hook Plan caption")
    elif (
        "car and shaft plan" in all_lower
        or "plumbing:" in all_lower
        or "top clearances" in all_lower
        or "pit clearances" in all_lower
        or "machine room plan" in all_lower
        or "machine room door" in all_lower
    ):
        add_score("I_SHEET", 0.35, "Detected Car & Shaft / Machine Room installation layout content")

    # --- 4. LAYOUT_A_SHEET ---
    if "authority approval" in tb_lower or "approval layout" in tb_lower:
        add_score("LAYOUT_A_SHEET", 0.60, "Matched Authority Approval title block")
    if code_up.startswith("A-"):
        add_score("LAYOUT_A_SHEET", 0.40, "Matched A-series sheet code")
    if "headroom & pit" in all_lower or "headroom&pit" in all_lower or "refuge space" in all_lower:
        add_score("LAYOUT_A_SHEET", 0.35, "Detected Headroom & Pit / Refuge clearance table")

    # --- 5. LAYOUT_B_SHEET ---
    if "layout for builder" in tb_lower:
        add_score("LAYOUT_B_SHEET", 0.55, "Matched Layout for Builder title block")
    if code_up.startswith("B-"):
        add_score("LAYOUT_B_SHEET", 0.38, "Matched B-series sheet code")
    if (
        "forces on pit" in all_lower
        or "guide rail and dividing beam" in all_lower
        or "structural opening" in all_lower
        or "hole provision by customer" in all_lower
    ):
        add_score("LAYOUT_B_SHEET", 0.35, "Detected Builder structural forces / landing opening content")

    # --- 6. LANDING_DRAWING ---
    if "landing drawing" in tb_lower or "landlng drawing" in tb_lower:
        add_score("LANDING_DRAWING", 0.60, "Matched Landing Drawing title block")
    if code_up.startswith("L-"):
        add_score("LANDING_DRAWING", 0.40, "Matched L-series sheet code")
    if "view from landing" in all_lower or "for landing call" in all_lower or "lop and hli" in all_lower:
        add_score("LANDING_DRAWING", 0.35, "Detected Landing call / structural opening view cues")

    # --- 7. CAR_INTERIOR_DRAWING ---
    if "car interior" in tb_lower or "car lnterior" in tb_lower:
        add_score("CAR_INTERIOR_DRAWING", 0.60, "Matched Car Interior Drawing title block")
    if code_up.startswith("M-"):
        add_score("CAR_INTERIOR_DRAWING", 0.40, "Matched M-series sheet code")
    if (
        "car interior" in top_lower
        or "car wall" in all_lower
        or "car ceiling" in all_lower
        or "car floor" in all_lower
    ):
        add_score("CAR_INTERIOR_DRAWING", 0.40, "Detected Car Interior finish / architectural cues")

    # --- 8. COP_DRAWING ---
    if "cop drawing" in tb_lower or "car operating panel" in tb_lower:
        add_score("COP_DRAWING", 0.60, "Matched COP Drawing title block")
    if code_up.startswith("S-"):
        add_score("COP_DRAWING", 0.40, "Matched S-series sheet code")
    if (
        "cop drawing" in top_lower
        or "car operating panel" in body_lower
        or "cop face plate" in all_lower
        or ("intercom" in all_lower and "push button" in all_lower)
    ):
        add_score("COP_DRAWING", 0.40, "Detected COP panel fixture cues")

    ranked = sorted(scores.items(), key=lambda kv: kv[1], reverse=True)
    top1_cat, top1_score = ranked[0]
    top2_cat, top2_score = ranked[1]

    if top1_score < 0.45 or (top1_score < 0.85 and (top1_score - top2_score) < 0.12):
        reasons = list(cat_reasons[top1_cat]) if top1_score > 0 else []
        if top1_score > 0 and (top1_score - top2_score) < 0.12 and top2_score > 0:
            reasons.append(
                f"Ambiguous sheet classification ({top1_cat}={top1_score:.2f} vs {top2_cat}={top2_score:.2f}); routed for review"
            )
        else:
            reasons.append("Sheet type could not be verified with high confidence")
        return "UNKNOWN_NEEDS_REVIEW", round(min(0.45, max(0.10, top1_score)), 2), reasons

    return top1_cat, round(min(0.98, top1_score), 2), cat_reasons[top1_cat]


def classify_sub_views(
    sheet_category: str,
    tb_text: str,
    panel_text: str,
    mid_text: str,
    top_text: str,
    body_text: str,
) -> List[str]:
    """Identify semantic sub-views/tables present on a page for entity-level mapping."""
    combined = "\n".join([tb_text, panel_text, mid_text, top_text, body_text]).lower()
    panel_mid = "\n".join([panel_text, mid_text, top_text, body_text]).lower()
    views: List[str] = []

    def add_view(tag: str) -> None:
        if tag not in views:
            views.append(tag)

    if sheet_category == "G_SHEET" or (
        "technical specification for elevator" in combined and sheet_category != "I_SHEET"
    ):
        add_view("TECH_SPEC_TABLE")

    if (
        "headroom & pit" in combined
        or "headroom&pit" in combined
        or "refuge space" in combined
        or sheet_category == "LAYOUT_A_SHEET"
    ):
        add_view("AUTHORITY_CLEARANCE_TABLE")

    if "plan for hook" in combined or "hook at lmr" in combined or "terrace plan" in combined:
        add_view("HOOK_TERRACE_PLAN")

    if (
        "car and shaft plan" in panel_mid
        or "for elevator(s)" in panel_mid
        or "plumbing:" in panel_mid
        or "plumbing and guides" in panel_mid
        or "pit and top clearances" in panel_mid
        or "top clearances" in panel_mid
    ):
        add_view("CAR_SHAFT_SECTION")

    mr_text = re.sub(r"aligned with the machine room[^\n.]*", "", panel_mid)
    has_mr_indicators = sheet_category == "I_SHEET" and (
        "machine room door" in mr_text
        or "machine room:" in mr_text
        or "machine room plan" in mr_text
        or "machine room layout" in mr_text
        or "fire tank" in mr_text
        or "dom. tank" in mr_text
        or "flushing tank" in mr_text
        or "exhaust fan" in mr_text
        or "main switch" in mr_text
        or "kceccg" in mr_text
        or "m/c room door" in mr_text
        or bool(re.search(r"m[ao]ch[il][nm]{1,2}e\s*r[oopm]{2,4}|max[il]?mum\s*reaction\s*loads", mr_text))
        or "rm5" in mr_text
        or "rm10" in mr_text
    )
    if has_mr_indicators:
        add_view("MACHINE_ROOM_PLAN")

    if not has_mr_indicators and (
        "pressurization" in panel_mid
        or "trap door of size" in panel_mid
        or "trap door agreed" in panel_mid
        or ("refer note" in panel_mid and "page" in panel_mid)
    ):
        add_view("SHAFT_OVERVIEW")
    elif not has_mr_indicators and sheet_category == "I_SHEET":
        has_car_pit_view = any(
            kw in panel_mid for kw in ("for elevator(s)", "plumbing:", "guides:", "top clearances", "pit clearances")
        )
        if not has_car_pit_view and ("steel beam" in panel_mid or "cop" in panel_mid or "cl door" in panel_mid):
            add_view("SHAFT_OVERVIEW")

    if sheet_category == "I_SHEET" and "MACHINE_ROOM_PLAN" not in views and "SHAFT_OVERVIEW" not in views and "HOOK_TERRACE_PLAN" not in views:
        add_view("CAR_SHAFT_SECTION")

    if (
        re.search(r"max[il]?mum\s*reaction\s*loads", combined)
        or "rm5" in combined
        or "rm10" in combined
    ) and ("machine" in combined or "rm5" in combined):
        add_view("REACTION_LOADS_MR")
    if "reaction loads" in combined and ("pit" in combined or "rp1" in combined):
        add_view("REACTION_LOADS_PIT")
    if "forces on pit" in panel_mid:
        add_view("BUILDER_PIT_FORCES")
    if "guide rail and dividing beam" in panel_mid or "lift well accessories" in panel_mid:
        add_view("BUILDER_GUIDE_RAILS")

    if (
        "structural opening" in combined
        or "view from landing" in combined
        or "for landing call" in combined
        or "landing call floor" in combined
        or "lop and hli" in combined
        or "hole provision by customer" in combined
        or bool(re.search(r"v[il]?ew\s*from\s*l[ao]nding|structur[ao]l\s*ope[nh]ing|l[o0]p\s*and\s*h[lu]i?", combined))
        or re.search(r"for\s*landing", combined)
        or (
            sheet_category in ("LAYOUT_B_SHEET", "FLOOR_CHART")
            and "REACTION_LOADS_PIT" not in views
            and "BUILDER_GUIDE_RAILS" not in views
            and (
                re.search(r"\b\d{3,4}\s*(?:lr|ll|hr|hh)\b", panel_mid)
                or re.search(r"\bfloor\s*(?:g|b\d|\d{1,2}\s*[-~]\s*\d{1,2})\b", panel_mid)
            )
        )
        or sheet_category == "LANDING_DRAWING"
    ):
        add_view("LANDING_OPENING_VIEW")

    if sheet_category == "FLOOR_CHART" or re.search(r"fl[o0][oe]r\s*n[o0].*fl[o0][oe]r\s*d[il]st", combined, re.S):
        add_view("FLOOR_CHART_SCHEDULE")

    if (
        ("bracket" in panel_mid or "center beam" in panel_mid)
        and sheet_category == "UNKNOWN_NEEDS_REVIEW"
    ):
        add_view("BRACKET_DETAIL")

    if not views:
        if sheet_category == "I_SHEET":
            add_view("CAR_SHAFT_SECTION")
        elif sheet_category == "LAYOUT_B_SHEET":
            add_view("BUILDER_PIT_FORCES")

    return views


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
        r"(?:SHEET[A-Z]?\s*:?\s*(\d+\s*OF\s*\d+)|(\d+\s*\(\s*\d+\s*\)))",
        joined,
        re.IGNORECASE,
    )
    sheet_page_label = (
        re.sub(r"\s+", " ", (sheet_pg_match.group(1) or sheet_pg_match.group(2))).strip()
        if sheet_pg_match
        else None
    )
    return revision_tag, sheet_page_label
