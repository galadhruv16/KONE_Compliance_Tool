import re
from typing import Any, Dict, List, Optional, Tuple

from pdf_utils import expand_lift_token_or_range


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
                else:
                    primary = left_id if left_id in lifts else (lifts[0] if lifts else None)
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
    for idx, line in enumerate(panel_lines):
        if re.search(r"(?:for\s*elevator|equ[iprnuaewlm]*m[aeo]nt\s*numb|headroom\s*&\s*pit)", line, re.I):
            scoped_texts.append(" ".join(panel_lines[idx : min(len(panel_lines), idx + 5)]))

    if sheet_category in {"I_SHEET", "LAYOUT_A_SHEET", "LAYOUT_B_SHEET", "CAR_INTERIOR_DRAWING", "COP_DRAWING", "LANDING_DRAWING"}:
        for line in mid_lines + top_lines:
            if re.search(
                r"(?:car and shaft plan|plumbing|guides|clearances|forces on pit|dividing beam|accessories|car interior|cop drawing|landing drawing)\s*[:\-]\s*(?:[A-Z]\d?-)?[A-Z]{1,4}\d",
                line,
                re.I,
            ):
                scoped_texts.append(line.strip())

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

    def scan_equipment_lines(lines_src: List[str]) -> Optional[str]:
        for idx, line in enumerate(lines_src):
            if re.search(r"equ[iprnuaewlm]*m[aeo]nt\s*numb", line, re.IGNORECASE):
                window = lines_src[idx : min(len(lines_src), idx + 7)]
                candidates: List[str] = []
                inline_after = re.split(r"equ[iprnuaewlm]*m[aeo]nt\s*numb[a-z]*(?:\(s\))?\s*[:|-]*", line, flags=re.IGNORECASE)
                if len(inline_after) > 1 and inline_after[1].strip():
                    for tok in re.split(r"[,;/|\s]+", inline_after[1].strip()):
                        if re.fullmatch(r"(?:[A-Z]{1,3}\d{0,2}-)?(?:[A-Z]{1,4}\d{1,2})", tok, re.IGNORECASE):
                            candidates.append(tok.upper())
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
            for line in title_block_lines:
                if re.search(r"\b[A-Z]{1,3}\d{1,2}(?:\s*[,./]\s*[A-Z]{1,3}\d{1,2})+\b", line, re.IGNORECASE):
                    equipment_raw = line.strip()
                    break

    combined_header = "\n".join(all_lines)
    for m in re.finditer(r"\bTower\s*[A-Z]\b|\bTower\s*\d+\b", combined_header, re.IGNORECASE):
        t = m.group(0).strip()
        if t not in tower_tags:
            tower_tags.append(t)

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
    prefixed_tails = {lid.split("-", 1)[1] for lid in lifts if "-" in lid}
    lifts = [lid for lid in lifts if "-" in lid or lid not in prefixed_tails]
    if not lifts and mid_lines:
        lifts = expand_lift_token_or_range("\n".join(mid_lines))
    if not contract_lifts:
        contract_lifts = list(lifts)

    for lid in lifts + contract_lifts:
        if "-" in lid:
            prefix = lid.split("-", 1)[0]
            if prefix not in tower_tags:
                tower_tags.append(prefix)

    return equipment_raw, tower_tags, lifts, contract_lifts
