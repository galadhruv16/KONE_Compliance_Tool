import json
import logging
import os
import re
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import cv2
import fitz  # PyMuPDF
import numpy as np

from pdf_utils import deskew_bgr, expand_lift_token_or_range, rotate_bgr_clockwise

# Silence noisy info logs before importing/instantiating RapidOCR so stdout stays pure JSON
logging.getLogger("RapidOCR").setLevel(logging.ERROR)
from rapidocr import RapidOCR  # noqa: E402


MAX_TB_OCR_WIDTH = 880
MAX_TOP_OCR_WIDTH = 980


def render_normalized_page_bgr(page: fitz.Page, rotation_deg: int, skew_deg: float) -> np.ndarray:
    rect = page.rect
    max_pt = max(float(rect.width), float(rect.height), 1.0)
    scale = min(2.4, 2000.0 / max_pt)
    pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
    arr = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, pix.n)
    if pix.n == 4:
        bgr = cv2.cvtColor(arr, cv2.COLOR_RGBA2BGR)
    elif pix.n == 1:
        bgr = cv2.cvtColor(arr, cv2.COLOR_GRAY2BGR)
    else:
        bgr = cv2.cvtColor(arr, cv2.COLOR_RGB2BGR)

    if rotation_deg:
        bgr = rotate_bgr_clockwise(bgr, rotation_deg)
    if abs(skew_deg) >= 0.4:
        bgr = deskew_bgr(bgr, skew_deg)
    return bgr


def crop_norm_box(
    img_bgr: np.ndarray, box: Tuple[float, float, float, float], max_width: int
) -> np.ndarray:
    h, w = img_bgr.shape[:2]
    x0 = max(0, min(w - 1, int(round(w * box[0]))))
    y0 = max(0, min(h - 1, int(round(h * box[1]))))
    x1 = max(x0 + 1, min(w, int(round(w * box[2]))))
    y1 = max(y0 + 1, min(h, int(round(h * box[3]))))
    crop = img_bgr[y0:y1, x0:x1]
    cw = crop.shape[1]
    if cw > max_width:
        scale = max_width / float(cw)
        crop = cv2.resize(
            crop,
            (max_width, max(1, int(round(crop.shape[0] * scale)))),
            interpolation=cv2.INTER_AREA,
        )
    return crop


def ocr_crop(engine: RapidOCR, crop_bgr: np.ndarray) -> List[str]:
    out = engine(crop_bgr)
    txts = getattr(out, "txts", None)
    if not txts:
        return []
    return [str(t).strip() for t in txts if str(t).strip()]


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

    # Prioritize MACHINE_ROOM_PLAN on I-sheets when machine-room equipment/tanks/reactions appear (e.g. Approved p4, p6, SL I-7)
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
        or re.search(r"in\s+machine\s+room|maximum\s+reaction\s+loads.*machine", mr_text)
        or "rm5" in mr_text
        or "rm10" in mr_text
    )
    if has_mr_indicators:
        add_view("MACHINE_ROOM_PLAN")

    # Separate SHAFT_OVERVIEW (pressurization cutout / terrace-note overview) when NOT a Machine Room layout
    if not has_mr_indicators and (
        "pressurization" in panel_mid
        or "trap door of size" in panel_mid
        or "trap door agreed" in panel_mid
        or ("refer note" in panel_mid and "page" in panel_mid)
    ):
        add_view("SHAFT_OVERVIEW")
    elif not has_mr_indicators and sheet_category == "I_SHEET":
        # SL I-8 (combined 6-lift shaft layout without Car/Pit clearances section or machine room equipment)
        has_car_pit_view = any(
            kw in panel_mid for kw in ("for elevator(s)", "plumbing:", "guides:", "top clearances", "pit clearances")
        )
        if not has_car_pit_view and ("steel beam" in panel_mid or "cop" in panel_mid or "cl door" in panel_mid or "t1-pe01" in panel_mid):
            add_view("SHAFT_OVERVIEW")

    if sheet_category == "I_SHEET" and "MACHINE_ROOM_PLAN" not in views and "SHAFT_OVERVIEW" not in views and "HOOK_TERRACE_PLAN" not in views:
        add_view("CAR_SHAFT_SECTION")

    if ("maximum reaction loads" in combined or "rm5" in combined or "rm10" in combined) and (
        "machine" in combined or "rm5" in combined
    ):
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


def extract_similar_to_and_exceptions(text_all: str) -> Tuple[List[Dict[str, Any]], List[str]]:
    rules: List[Dict[str, Any]] = []
    seen_rules = set()
    exceptions: List[str] = []

    def add_rule(rule_type: str, line: str, primary: Optional[str] = None) -> None:
        normalized_line = re.sub(r"\s+", " ", line[:160]).strip()
        dedupe_key = (rule_type, normalized_line.lower())
        if dedupe_key in seen_rules:
            return
        seen_rules.add(dedupe_key)
        entry: Dict[str, Any] = {
            "rawText": normalized_line,
            "ruleType": rule_type,
            "coveredLiftIds": expand_lift_token_or_range(normalized_line),
        }
        if primary is not None:
            entry["primaryLiftId"] = primary
        rules.append(entry)

    for raw_line in text_all.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        low = line.lower()

        if "mirror" in low:
            add_rule("MIRROR", line)
        elif "all elevator" in low or "same view" in low:
            add_rule("ALL_ELEVATORS_SAME", line)
        elif "similar" in low or "same as" in low:
            lifts = expand_lift_token_or_range(line)
            m_pair = re.search(
                r"\b([A-Z0-9-]{2,12})\s+(?:is\s+)?similar(?:\s+elevator)?\s+(?:of|to)\s+(.+)$",
                line,
                re.IGNORECASE,
            )
            primary: Optional[str] = None
            if m_pair:
                left_id = m_pair.group(1).upper()
                right_lifts = expand_lift_token_or_range(m_pair.group(2))
                # Distinguish "T1-PE01 similar to T1-PE02, T1-PE05, T1-PE06" (left is drawn primary)
                # from "PL02 is similar elevator of PL01" / "PE02 similar to PE01" (right single ID is primary).
                if " of " in line.lower() or "same as" in line.lower():
                    primary = right_lifts[0] if right_lifts else (lifts[-1] if lifts else None)
                elif len(right_lifts) >= 2:
                    primary = left_id if left_id in lifts else (lifts[0] if lifts else None)
                else:
                    primary = right_lifts[0] if right_lifts else left_id
            elif lifts:
                primary = lifts[0]
            add_rule("SIMILAR_TO", line, primary=primary)
        elif "typical" in low:
            add_rule("TYPICAL_FOR", line)

        if (
            any(
                kw in low
                for kw in (
                    "except",
                    "only for",
                    "keep",
                    "remove",
                    "refer comment",
                    "refer note",
                    "comments as per",
                    "not applicable",
                )
            )
            or re.search(r"re[fl]e?r\s*(?:comment|n[o0][lt]e)", low)
            or re.search(r"m[ao]rked\s+(?:on|in)\s+t\d", low)
        ):
            if line[:160] not in exceptions and len(line) >= 6:
                exceptions.append(line[:160])

    return rules, exceptions


def _extract_scoped_lift_candidates(
    sheet_category: str,
    panel_lines: List[str],
    mid_lines: List[str],
    top_lines: List[str],
    similar_rules: List[Dict[str, Any]],
) -> Tuple[Optional[str], List[str]]:
    """
    Extract lift ownership strictly from explicit per-sheet / per-table headers rather
    than the bottom-right contract title block (which repeats all contract lifts on single-lift sheets).
    """
    scoped_texts: List[str] = []
    # 1. Explicit ownership in right spec/table panel: FOR ELEVATOR(S), HEADROOM & PIT, reaction table Equipment Number
    for idx, line in enumerate(panel_lines):
        if re.search(r"(?:for\s*elevator|equ[iprnuaewlm]*m[aeo]nt\s*numb|headroom\s*&\s*pit)", line, re.I):
            scoped_texts.append(" ".join(panel_lines[idx : min(len(panel_lines), idx + 5)]))

    # 2. Explicit single/paired view captions (only when NOT a combined multi-lift layout header)
    if sheet_category in {"I_SHEET", "LAYOUT_A_SHEET", "LAYOUT_B_SHEET", "CAR_INTERIOR_DRAWING", "COP_DRAWING", "LANDING_DRAWING"}:
        for line in mid_lines + top_lines:
            if re.search(
                r"(?:car and shaft plan|plumbing|guides|clearances|forces on pit|dividing beam|accessories|car interior|cop drawing|landing drawing)\s*[:\-]\s*(?:[A-Z]\d?-)?[A-Z]{1,4}\d",
                line,
                re.I,
            ):
                scoped_texts.append(line.strip())

    # 3. For G_SHEET, only use top-left spec table header rows
    if sheet_category == "G_SHEET":
        for line in top_lines:
            if re.search(r"equipment\s*numb|technical\s*spec|^(?:[A-Z]\d-)?[A-Z]{2,4}0?\d", line, re.I):
                scoped_texts.append(line.strip())

    raw_scope = ", ".join(scoped_texts).strip() if scoped_texts else None
    lifts = expand_lift_token_or_range(raw_scope or "", from_equipment_field=bool(scoped_texts)) if raw_scope else []

    for rule in similar_rules:
        for lid in rule.get("coveredLiftIds") or []:
            if lid not in lifts:
                lifts.append(lid)

    return raw_scope, lifts


def extract_equipment_and_towers(
    title_block_lines: List[str],
    all_lines: List[str],
    similar_rules: List[Dict[str, Any]],
    fallback_filename: str = "",
    sheet_category: str = "UNKNOWN_NEEDS_REVIEW",
    panel_lines: Optional[List[str]] = None,
    mid_lines: Optional[List[str]] = None,
    top_lines: Optional[List[str]] = None,
) -> Tuple[Optional[str], List[str], List[str], List[str]]:
    equipment_raw: Optional[str] = None
    tower_tags: List[str] = []

    # 1. Locate line right after "Equipment number(s)" / "Equipment Number" / OCR variants
    def scan_equipment_lines(lines_src: List[str]) -> Optional[str]:
        for idx, line in enumerate(lines_src):
            if re.search(r"equ[iprnuaewlm]*m[aeo]nt\s*numb", line, re.IGNORECASE):
                window = lines_src[idx : min(len(lines_src), idx + 7)]
                candidates: List[str] = []
                # Also check inline after "Equipment Number:" on same line
                inline_after = re.split(r"equ[iprnuaewlm]*m[aeo]nt\s*numb[a-z]*(?:\(s\))?\s*[:|-]*", line, flags=re.IGNORECASE)
                if len(inline_after) > 1 and inline_after[1].strip():
                    for tok in re.split(r"[,;/|\s]+", inline_after[1].strip()):
                        if re.fullmatch(r"(?:[A-Z]{1,3}\d{0,2}-)?(?:[A-Z]{1,4}\d{1,2})", tok, re.IGNORECASE):
                            candidates.append(tok.upper())
                # Check tokens both immediately preceding (when OCR orders value boxes slightly above label) and following
                pre_start = max(0, idx - 4)
                for cand in lines_src[pre_start:idx]:
                    if re.fullmatch(r"\s*(?:[A-Z]{1,3}\d{0,2}-)?(?:[A-Z]{1,4}0?\d{1,2})\s*", cand, re.IGNORECASE):
                        candidates.append(cand.strip())
                for cand in window[1:]:
                    clow = cand.lower()
                    if any(stop in clow for stop in ("fl ref", "fl ret", "drg", "drawing", "issue", "page", "all the items", "rated", "safety code")):
                        break
                    if re.search(r"\b(?:[A-Z]{1,3}\d{0,2}-)?(?:[A-Z]{2,4}0?\d{1,2}|[A-Z]\d{1,2})\b", cand, re.IGNORECASE):
                        candidates.append(cand.strip())
                if candidates:
                    return ", ".join(candidates)
        return None

    equipment_raw = scan_equipment_lines(title_block_lines) or scan_equipment_lines(all_lines)

    if not equipment_raw:
        tb_flat = " ".join(title_block_lines)
        m_grp = re.findall(
            r"(?:TB|TA|T\d{1,2})-[A-Z]{1,4}\d+(?:\s*(?:~|-|/|to)\s*(?:(?:TB|TA|T\d{1,2})-)?[A-Z]{1,4}\d+)*",
            tb_flat,
            re.IGNORECASE,
        )
        if m_grp:
            equipment_raw = ", ".join(m_grp)
        else:
            # Look inside title block lines for explicit comma/period separated lift lists like "PL01. PL02" or "A1, A2"
            for line in title_block_lines:
                if re.search(r"\b[A-Z]{1,3}\d{1,2}(?:\s*[,./]\s*[A-Z]{1,3}\d{1,2})+\b", line, re.IGNORECASE):
                    equipment_raw = line.strip()
                    break

    combined_header = "\n".join(all_lines)
    for m in re.finditer(r"\bTower\s*[A-Z]\b|\bTower\s*\d+\b", combined_header, re.IGNORECASE):
        t = m.group(0).strip()
        if t not in tower_tags:
            tower_tags.append(t)

    # Extract contract-level title-block lifts vs per-sheet scoped lifts
    contract_lifts = expand_lift_token_or_range(equipment_raw or "", from_equipment_field=True)
    for rule in similar_rules:
        for lid in rule.get("coveredLiftIds") or []:
            if lid not in contract_lifts:
                contract_lifts.append(lid)

    scoped_raw, scoped_lifts = _extract_scoped_lift_candidates(
        sheet_category,
        panel_lines or [],
        mid_lines or [],
        top_lines or [],
        similar_rules,
    )

    # On sheet types where each sheet may describe 1 or a subset of lifts while the bottom-right
    # title block repeats the whole group, prefer explicit per-sheet scoped lifts when discovered.
    if scoped_lifts and sheet_category in {
        "G_SHEET",
        "I_SHEET",
        "LAYOUT_A_SHEET",
        "LAYOUT_B_SHEET",
        "LANDING_DRAWING",
        "CAR_INTERIOR_DRAWING",
        "COP_DRAWING",
    }:
        lifts = scoped_lifts
        if scoped_raw and not equipment_raw:
            equipment_raw = scoped_raw
    else:
        lifts = list(contract_lifts)
        for lid in scoped_lifts:
            if lid not in lifts:
                lifts.append(lid)

    if not lifts and fallback_filename:
        lifts = expand_lift_token_or_range(fallback_filename)
    # Final dedupe: strip bare suffixes ("PE03") when prefixed ("T1-PE03") exists
    prefixed_tails = {lid.split("-", 1)[1] for lid in lifts if "-" in lid}
    lifts = [lid for lid in lifts if "-" in lid or lid not in prefixed_tails]
    # Also ensure mid-body mentions populate lifts when title block is obscured by stamps (e.g. Approved p6)
    if not lifts and mid_lines:
        lifts = expand_lift_token_or_range("\n".join(mid_lines))
    if not contract_lifts:
        contract_lifts = list(lifts)

    # Derive clean tower prefixes only from confirmed lift prefixes like T3-FE01 or TB-GL5
    for lid in lifts + contract_lifts:
        if "-" in lid:
            prefix = lid.split("-", 1)[0]
            if prefix not in tower_tags:
                tower_tags.append(prefix)

    return equipment_raw, tower_tags, lifts, contract_lifts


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


def discover_pages(spec_path: Path) -> Dict[str, Any]:
    spec = json.loads(spec_path.read_text(encoding="utf-8"))
    pdf_path = Path(spec["pdfPath"])
    pages_spec = spec.get("pages", [])
    source_filename = str(spec.get("originalName") or "")

    if not pdf_path.is_file():
        return {"ok": False, "code": "PDF_FILE_MISSING", "message": "Source PDF missing."}

    doc = fitz.open(str(pdf_path))
    ocr_engine: Optional[RapidOCR] = None

    def get_ocr() -> RapidOCR:
        nonlocal ocr_engine
        if ocr_engine is None:
            ocr_engine = RapidOCR(params={"Global.use_cls": False, "Global.log_level": "error"})
        return ocr_engine

    try:
        discovered: List[Dict[str, Any]] = []

        for pg_cfg in pages_spec:
            pg_num = int(pg_cfg["pageNumber"])
            rot_deg = int(pg_cfg.get("rotationDeg", 0))
            skew_deg = float(pg_cfg.get("skewDeg", 0.0))

            if pg_num < 1 or pg_num > doc.page_count:
                continue

            page = doc.load_page(pg_num - 1)
            native_text = (page.get_text("text") or "").strip()
            annot_lines: List[str] = []
            title_annot_lines: List[str] = []
            top_annot_lines: List[str] = []
            has_shx = False
            w_pt = max(float(page.rect.width), 1.0)
            h_pt = max(float(page.rect.height), 1.0)

            for a in page.annots() or []:
                info = a.info or {}
                content = str(info.get("content") or "").strip()
                if not content:
                    continue
                annot_lines.append(content)
                title = str(info.get("title") or "")
                if "autocad shx text" in title.lower():
                    has_shx = True
                ar = a.rect
                if (ar.x0 / w_pt) >= 0.48 and (ar.y0 / h_pt) >= 0.80:
                    title_annot_lines.append(content)
                if (ar.y0 / h_pt) <= 0.25:
                    top_annot_lines.append(content)

            use_native_only = has_shx and len(annot_lines) >= 20
            reasons: List[str] = []

            def run_rapidocr_regions() -> Tuple[List[str], List[str], List[str], List[str]]:
                engine = get_ocr()
                bgr_norm = render_normalized_page_bgr(page, rot_deg, skew_deg)
                tb_corner_crop = crop_norm_box(bgr_norm, (0.79, 0.87, 0.99, 0.99), MAX_TB_OCR_WIDTH)
                tb_res = ocr_crop(engine, tb_corner_crop) + ([native_text] if native_text else [])
                tb_joined_preview = "\n".join(tb_res).lower()
                if "drawing title" not in tb_joined_preview and "equipment" not in tb_joined_preview:
                    tb_mid_crop = crop_norm_box(bgr_norm, (0.48, 0.84, 0.83, 0.99), MAX_TB_OCR_WIDTH)
                    tb_res = ocr_crop(engine, tb_mid_crop) + tb_res
                # Top strip (Floor Chart / G-table headers) + right sidebar panel + mid/lower canvas strip
                top_crop = crop_norm_box(bgr_norm, (0.02, 0.02, 0.98, 0.18), 1500)
                top_res = ocr_crop(engine, top_crop)
                panel_crop = crop_norm_box(bgr_norm, (0.75, 0.34, 0.99, 0.78), 760)
                panel_res = ocr_crop(engine, panel_crop)
                mid_crop = crop_norm_box(bgr_norm, (0.03, 0.24, 0.96, 0.86), 1450)
                mid_res = ocr_crop(engine, mid_crop)
                # For combined I_SHEET without explicit car/pit title yet, inspect crisp high-DPI center band for Machine Room vs Shaft Overview
                if "install" in tb_joined_preview and "machine room" not in "\n".join(mid_res).lower() and "for elevator" not in "\n".join(panel_res).lower():
                    hi_mid_clip = fitz.Rect(w_pt * 0.04, h_pt * 0.20, w_pt * 0.96, h_pt * 0.72)
                    hi_s = min(3.2, 2100.0 / max(hi_mid_clip.width, hi_mid_clip.height, 1.0))
                    hi_pix = page.get_pixmap(matrix=fitz.Matrix(hi_s, hi_s), clip=hi_mid_clip, alpha=False)
                    hi_arr = np.frombuffer(hi_pix.samples, dtype=np.uint8).reshape(hi_pix.height, hi_pix.width, hi_pix.n)
                    hi_bgr = cv2.cvtColor(hi_arr, cv2.COLOR_RGB2BGR if hi_pix.n == 3 else cv2.COLOR_RGBA2BGR)
                    if rot_deg:
                        hi_bgr = rotate_bgr_clockwise(hi_bgr, rot_deg)
                    mid_res.extend(ocr_crop(engine, hi_bgr))
                # CLAHE contrast fallback for very faint bracket/detail scans (e.g. Approved p15-18)
                if len(tb_res) <= 2 and len(top_res) <= 3 and len(mid_res) <= 4:
                    faint_crop = crop_norm_box(bgr_norm, (0.04, 0.10, 0.98, 0.98), 1700)
                    lab = cv2.cvtColor(faint_crop, cv2.COLOR_BGR2LAB)
                    l_ch, a_ch, b_ch = cv2.split(lab)
                    l_boost = cv2.createCLAHE(clipLimit=3.5, tileGridSize=(8, 8)).apply(l_ch)
                    boost_bgr = cv2.cvtColor(cv2.merge([l_boost, a_ch, b_ch]), cv2.COLOR_LAB2BGR)
                    boost_lines = ocr_crop(engine, boost_bgr)
                    if boost_lines:
                        mid_res.extend(boost_lines)
                return tb_res, top_res, panel_res, mid_res

            panel_lines: List[str] = []
            mid_lines: List[str] = []
            if use_native_only:
                tb_lines = title_annot_lines if title_annot_lines else annot_lines
                top_lines = top_annot_lines if top_annot_lines else annot_lines[:35]
                body_lines = annot_lines
                source_method = "NATIVE_AND_SHX"
                reasons.append("Extracted directly from embedded AutoCAD SHX text annotations")
            else:
                tb_lines, top_lines, panel_lines, mid_lines = run_rapidocr_regions()
                body_lines = annot_lines + panel_lines + mid_lines
                source_method = "HYBRID" if (native_text or annot_lines) else "RAPIDOCR_REGIONS"
                reasons.append("Read normalized title block, view captions, and spec header panel with RapidOCR")

            all_lines = tb_lines + top_lines + panel_lines + mid_lines + annot_lines
            tb_joined = "\n".join(tb_lines)
            top_joined = "\n".join(top_lines)
            all_joined = "\n".join(all_lines)

            drawing_no, sheet_code = extract_drawing_and_sheet_code(tb_joined + "\n" + all_joined)
            sheet_cat, conf, cat_reasons = classify_sheet_category(
                tb_joined, top_joined, "\n".join(body_lines), sheet_code
            )

            # Fallback: if SHX annotations missed the title block (yielding UNKNOWN or no equipment), run RapidOCR regions
            if use_native_only and (sheet_cat == "UNKNOWN_NEEDS_REVIEW" or not drawing_no):
                ocr_tb, ocr_top, ocr_panel, ocr_mid = run_rapidocr_regions()
                tb_lines = ocr_tb + tb_lines
                top_lines = ocr_top + top_lines
                panel_lines = ocr_panel + panel_lines
                mid_lines = ocr_mid + mid_lines
                all_lines = tb_lines + top_lines + panel_lines + mid_lines + annot_lines
                tb_joined = "\n".join(tb_lines)
                top_joined = "\n".join(top_lines)
                all_joined = "\n".join(all_lines)
                drawing_no, sheet_code = extract_drawing_and_sheet_code(tb_joined + "\n" + all_joined)
                sheet_cat, conf, cat_reasons = classify_sheet_category(
                    tb_joined, top_joined, "\n".join(body_lines), sheet_code
                )
                source_method = "HYBRID"
                reasons.append("AutoCAD SHX title block incomplete; supplemented with RapidOCR regions")

            reasons.extend(cat_reasons)

            if sheet_cat == "FLOOR_CHART" and sheet_code and "Floor Chart" not in sheet_code:
                sheet_code = f"{sheet_code} (Floor Chart)"

            sub_views = classify_sub_views(
                sheet_cat,
                tb_joined,
                "\n".join(panel_lines),
                "\n".join(mid_lines),
                top_joined,
                "\n".join(body_lines),
            )
            similar_rules, exceptions = extract_similar_to_and_exceptions(all_joined)
            equipment_raw, tower_tags, elevator_ids, contract_elevator_ids = extract_equipment_and_towers(
                tb_lines,
                all_lines,
                similar_rules,
                source_filename,
                sheet_category=sheet_cat,
                panel_lines=panel_lines,
                mid_lines=mid_lines,
                top_lines=top_lines,
            )
            if sheet_cat == "G_SHEET" and not use_native_only:
                engine = get_ocr()
                bgr_norm = render_normalized_page_bgr(page, rot_deg, skew_deg)
                spec_hdr_crop = crop_norm_box(bgr_norm, (0.02, 0.048, 0.43, 0.095), 980)
                spec_hdr_lines = ocr_crop(engine, spec_hdr_crop)
                if spec_hdr_lines:
                    equipment_raw2, tower_tags2, elevator_ids2, contract2 = extract_equipment_and_towers(
                        tb_lines,
                        spec_hdr_lines + all_lines,
                        similar_rules,
                        source_filename,
                        sheet_category=sheet_cat,
                        panel_lines=panel_lines,
                        mid_lines=[],
                        top_lines=spec_hdr_lines,
                    )
                    if elevator_ids2:
                        equipment_raw = equipment_raw2 or equipment_raw
                        tower_tags = tower_tags2
                        elevator_ids = elevator_ids2
                        if not contract_elevator_ids:
                            contract_elevator_ids = contract2
            rev_tag, sheet_page_label = extract_revision_and_page_label(tb_lines)

            discovered.append(
                {
                    "pageNumber": pg_num,
                    "sheetCategory": sheet_cat,
                    "sheetCode": sheet_code,
                    "drawingNumber": drawing_no,
                    "revisionTag": rev_tag,
                    "sheetPageLabel": sheet_page_label,
                    "towerOrGroupTags": tower_tags,
                    "equipmentRaw": equipment_raw,
                    "elevatorIds": elevator_ids,
                    "contractElevatorIds": contract_elevator_ids,
                    "subViews": sub_views,
                    "similarToRules": similar_rules,
                    "exceptionNotes": exceptions,
                    "sourceMethod": source_method,
                    "confidence": round(conf, 2),
                    "reasons": reasons,
                }
            )

        return {"ok": True, "pages": discovered}
    finally:
        doc.close()


def main() -> int:
    if len(sys.argv) < 2:
        print(json.dumps({"ok": False, "code": "INVALID_ARGS", "message": "Expected <spec_json_path>."}))
        return 0
    spec_path = Path(os.path.abspath(sys.argv[1]))
    print(json.dumps(discover_pages(spec_path)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
