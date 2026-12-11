import re
from typing import List, Optional, Tuple


def extract_drawing_and_sheet_code(text_joined: str) -> Tuple[Optional[str], Optional[str]]:
    """
    Extract normalized drawing number and sheet code such as G-1, A-1, B-4, I-2.
    Handles scanned clipped leading 'T' (e.g., '-0009493625-01-20-1-2') and OCR '1' vs 'I'.
    """
    drg_pat = re.compile(
        r"(?:T[- ]?)?-?(\d{7,}-\d{2}-\d{2})-([A-Z1])-(\d{1,2})\b",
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
        sheet_code = f"{raw_letter}-{num}"
        drawing_number = f"T-{core}-{sheet_code}"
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
    reasons: List[str] = []

    has_fc_title = "floor chart" in tb_lower or "floor chart" in top_lower or "floor chart" in body_lower
    has_fc_no_hdr = bool(re.search(r"fl[o0][oe]r\s*n[o0]\b", all_lower))
    has_fc_mark_hdr = bool(re.search(r"fl[o0][oe]r\s*m[ao]rk", all_lower))
    has_fc_dist_hdr = bool(re.search(r"fl[o0][oe]r\s*d[il]s", all_lower))
    has_fc_kds = bool(re.search(r"\bk[do02]5?330\b", all_lower))
    fc_signals = 0
    for pat in (
        r"fl[o0][oe]r\s*m[ao]rk",
        r"fl[o0][oe]r\s*d[il]s",
        r"served\s*side",
        r"serv[il]ce\s*(?:fl|a\b)",
        r"landing\s*call\s*and",
        r"\bk[do02]5?330\b",
        r"\bhli[-–]?h\b",
        r"\blcs\d\b",
    ):
        if re.search(pat, top_lower) or re.search(pat, body_lower):
            fc_signals += 1

    if has_fc_title or (
        (has_fc_no_hdr and (has_fc_mark_hdr or has_fc_dist_hdr or has_fc_kds))
        or (fc_signals >= 3 and ("layout for builder" in tb_lower or (sheet_code or "").startswith("B-")))
    ):
        reasons.append("Identified Floor Chart / landing stop schedule table")
        return "FLOOR_CHART", 0.92, reasons

    if (
        "general drawing" in tb_lower
        or "general arrangement" in tb_lower
        or (sheet_code or "").startswith("G-")
        or ("general" in tb_lower and "specification" in all_lower)
    ):
        reasons.append("Matched General Drawing / Technical Specification title block")
        return "G_SHEET", 0.94, reasons

    if (
        "installation layout" in tb_lower
        or "installatic" in tb_lower
        or (sheet_code or "").startswith("I-")
    ):
        reasons.append("Matched Installation Layout title block or I-sheet code")
        return "I_SHEET", 0.93, reasons

    if (
        "authority approval" in tb_lower
        or "approval layout" in tb_lower
        or (sheet_code or "").startswith("A-")
    ):
        reasons.append("Matched Authority Approval layout (A-sheet)")
        return "LAYOUT_A_SHEET", 0.92, reasons

    if "layout for builder" in tb_lower or (sheet_code or "").startswith("B-"):
        reasons.append("Matched Layout for Builder (B-sheet)")
        return "LAYOUT_B_SHEET", 0.9, reasons

    if (
        "landing drawing" in tb_lower
        or "landlng drawing" in tb_lower
        or (sheet_code or "").startswith("L-")
    ):
        reasons.append("Matched Landing Drawing (L-sheet)")
        return "LANDING_DRAWING", 0.93, reasons

    if (
        "car interior" in tb_lower
        or "car lnterior" in tb_lower
        or (sheet_code or "").startswith("M-")
    ):
        reasons.append("Matched Car Interior Drawing (M-sheet)")
        return "CAR_INTERIOR_DRAWING", 0.93, reasons

    if (
        "cop drawing" in tb_lower
        or "car operating panel" in tb_lower
        or (sheet_code or "").startswith("S-")
    ):
        reasons.append("Matched COP Drawing (S-sheet)")
        return "COP_DRAWING", 0.93, reasons

    if "general" in tb_lower:
        reasons.append("Matched General sheet header")
        return "G_SHEET", 0.78, reasons

    if "plan for hook" in all_lower or "hook at lmr" in all_lower or "terrace plan" in all_lower:
        reasons.append("Matched Terrace / LMR Hook Plan caption")
        return "I_SHEET", 0.88, reasons

    reasons.append("Sheet type could not be verified with high confidence")
    return "UNKNOWN_NEEDS_REVIEW", 0.45, reasons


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
        if not has_car_pit_view and ("steel beam" in panel_mid or "cop" in panel_mid or "cl door" in panel_mid or "t1-pe01" in panel_mid):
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
                re.search(r"\b1150\s*lr\b|\b1000\s*ll\b|\b2480\s*hr\b|\b2400\s*hh\b", panel_mid)
                or re.search(r"\bfloor\s*(?:52|1[-~]|g)\b", panel_mid)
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
