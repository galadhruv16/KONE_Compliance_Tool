import re
from typing import Any, Dict, List, Optional, Set, Tuple

from discovery.classifiers import sanitize_legend_text
from pdf_utils import (
    _NON_LIFT_PREFIX_PAT,
    canonicalize_lift_display,
    expand_lift_token_or_range,
    extract_slot_lift_ids,
    lift_canonical_key,
)


_EQUIP_NUM_LABEL_RE = re.compile(
    r"equ[iprnuaewlm]{0,6}(?:m[aeo](?:nt|m|n|t)|rnent)\s*[nmr]um[bpoe]",
    re.IGNORECASE,
)
_SLOT_STOP_KEYWORDS = (
    "fl ref",
    "fl. ref",
    "fl rel",
    "fl. rel",
    "f. rel",
    "drg",
    "dng",
    "0xg",
    "drawing",
    "issue",
    "imue",
    "page",
    "poge",
    "pa9",
    "cust",
    "camos",
    "tender",
    "all the items",
    "rated",
    "safety code",
    "actual",
    "minimum",
    "maximum reaction",
    "load",
    "kn",
    "guide rail force",
    "fx2",
    "fy2",
    "fx1",
    "fy1",
    "static",
    "impact",
    "counterweight",
    "kone product",
    "rated load",
    "number of persons",
)
_SAP_EQUIP_NUM_RE = re.compile(r"(?<![A-Za-z0-9-])(\d{7,10})(?![A-Za-z0-9-])")
_VIEW_CAPTION_SAP_RE = re.compile(
    r"(?:machine room plan|car and shaft plan|plumbing(?:\s*\(wire\))?|guides|top clearances|pit clearances|forces on pit|refuge space|for landing call|view from|dividing beam|accessories|roping|lifting eye|lift well accessories|osg location|tension weight|lift section|map cutout|technical specification|headroom)[^:\n]{0,60}?(?::|\()\s*(\d{7,10})\b",
    re.IGNORECASE,
)
_INLINE_LIFT_SAP_RE = re.compile(
    r"\b((?:[A-Z]{1,3}\d{0,2}\s*-\s*)?[A-Z]{1,4}\s*0?\d{1,2})\s*\(\s*(\d{7,10})\s*\)",
    re.IGNORECASE,
)
_DRG_NUMBER_LINE_RE = re.compile(r"T[-−]\d|-\d{2}-", re.IGNORECASE)


def extract_inline_lift_sap_pairs(lines_src: List[str]) -> Dict[str, str]:
    """
    Extract explicit inline lift-to-SAP pairings such as 'FL1 (45909971)' or
    'T4-PE04 (46261723)' while rejecting non-lift codes via extract_slot_lift_ids.
    """
    pairs: Dict[str, str] = {}
    for line in lines_src:
        if not line or _DRG_NUMBER_LINE_RE.search(line):
            continue
        for m in _INLINE_LIFT_SAP_RE.finditer(line):
            raw_lift = canonicalize_lift_display(m.group(1))
            sap_id = m.group(2).strip()
            valid = extract_slot_lift_ids(raw_lift)
            if len(valid) == 1 and sap_id not in pairs:
                pairs[sap_id] = valid[0]
    return pairs


def _slice_until_slot_stop(lines: List[str], start_idx: int, max_len: int = 6) -> List[str]:
    sliced: List[str] = [lines[start_idx]]
    end_idx = min(len(lines), start_idx + max_len)
    for j in range(start_idx + 1, end_idx):
        low = lines[j].lower()
        if any(stop in low for stop in _SLOT_STOP_KEYWORDS):
            break
        sliced.append(lines[j])
    return sliced


def _dedupe_prefixed_lifts(items: List[str]) -> List[str]:
    # First collapse items sharing the same compactKey, preferring hyphenated canonical forms (e.g. B-FL01 over BFL01)
    by_compact: Dict[str, str] = {}
    for lid in items:
        up = canonicalize_lift_display(lid)
        if not up:
            continue
        ck = lift_canonical_key(up)["compactKey"]
        prev = by_compact.get(ck)
        if prev is None:
            by_compact[ck] = up
        elif ("-" in up and "-" not in prev) or (("-" in up) == ("-" in prev) and len(up) > len(prev)):
            by_compact[ck] = up
    collapsed = list(by_compact.values())
    prefixed_tails = {lid.split("-", 1)[1] for lid in collapsed if "-" in lid}
    prefixed_towers = {lid.split("-", 1)[0] for lid in collapsed if "-" in lid}
    return [
        lid
        for lid in collapsed
        if "-" in lid or (lid not in prefixed_tails and lid not in prefixed_towers)
    ]


def extract_sap_equipment_numbers(lines_src: List[str]) -> List[str]:
    """
    Extract 7-10 digit SAP numeric equipment IDs (e.g., 46261723) from Equipment Number
    title-block slots or explicit view captions while skipping drawing numbers and pin codes.
    """
    found: List[str] = []

    def _add_sap(val: str) -> None:
        if val not in found:
            found.append(val)

    for idx, line in enumerate(lines_src):
        m_lbl = _EQUIP_NUM_LABEL_RE.search(line)
        if m_lbl:
            after_lbl = re.sub(
                r"^[a-z]*(?:\([a-z0-9]?\))?\s*[:|-]*",
                "",
                line[m_lbl.end() :],
                flags=re.IGNORECASE,
            )
            segments = [after_lbl] + _slice_until_slot_stop(lines_src, idx, 6)[1:]
            for seg in segments:
                if not seg or _DRG_NUMBER_LINE_RE.search(seg):
                    continue
                for m_num in _SAP_EQUIP_NUM_RE.finditer(seg):
                    _add_sap(m_num.group(1))

        m_view = _VIEW_CAPTION_SAP_RE.search(line)
        if m_view and not _DRG_NUMBER_LINE_RE.search(line):
            _add_sap(m_view.group(1))

    return found


def _match_vocab_tokens(text: str, project_lift_vocab: Optional[Set[str]]) -> List[str]:
    if not text or not project_lift_vocab:
        return []
    hits: List[str] = []
    # Match longest tokens first so "T1-PE01" wins before any suffix
    for tok in sorted(project_lift_vocab, key=len, reverse=True):
        if re.search(rf"(?<![A-Za-z0-9-]){re.escape(tok)}(?![A-Za-z0-9-])", text, re.IGNORECASE):
            up = tok.upper()
            if up not in hits:
                hits.append(up)
    return hits


def _extract_lifts_with_vocab(
    text: str,
    project_lift_vocab: Optional[Set[str]] = None,
    trusted_slot: bool = False,
) -> List[str]:
    if not text:
        return []
    base = extract_slot_lift_ids(text) if trusted_slot else expand_lift_token_or_range(text)
    merged = list(base)
    for tok in _match_vocab_tokens(text, project_lift_vocab):
        if tok not in merged:
            merged.append(tok)
    prefixed_tails = {lid.split("-", 1)[1] for lid in merged if "-" in lid}
    return [lid for lid in merged if "-" in lid or lid not in prefixed_tails]


def extract_similar_to_and_exceptions(
    text_all: str,
    project_lift_vocab: Optional[Set[str]] = None,
) -> Tuple[List[Dict[str, Any]], List[str]]:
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
            "coveredLiftIds": _extract_lifts_with_vocab(
                normalized_line,
                project_lift_vocab=project_lift_vocab,
                trusted_slot=(rule_type in {"SIMILAR_TO", "MIRROR", "TYPICAL_FOR"}),
            ),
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
            lifts = _extract_lifts_with_vocab(line, project_lift_vocab=project_lift_vocab, trusted_slot=True)
            m_pair = re.search(
                r"\b([A-Z0-9-]{2,12})\s+(?:is\s+)?similar(?:\s+elevator)?\s+(?:of|to)\s+(.+)$",
                line,
                re.IGNORECASE,
            )
            primary: Optional[str] = None
            if m_pair:
                left_id = m_pair.group(1).upper()
                right_lifts = _extract_lifts_with_vocab(
                    m_pair.group(2), project_lift_vocab=project_lift_vocab, trusted_slot=True
                )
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
    project_lift_vocab: Optional[Set[str]] = None,
    sap_to_lift_alias: Optional[Dict[str, str]] = None,
    sub_views: Optional[List[str]] = None,
) -> Tuple[Optional[str], List[str]]:
    """
    Extract lift ownership strictly from explicit per-sheet / per-table headers rather
    than the bottom-right contract title block (which repeats all contract lifts on single-lift sheets).
    """
    view_set = set(sub_views or [])
    has_tech_spec = sheet_category == "G_SHEET" or "TECH_SPEC_TABLE" in view_set
    has_diagram_view = (
        sheet_category
        in {
            "I_SHEET",
            "LAYOUT_A_SHEET",
            "LAYOUT_B_SHEET",
            "CAR_INTERIOR_DRAWING",
            "COP_DRAWING",
            "LANDING_DRAWING",
            "FLOOR_CHART",
        }
        or bool(view_set - {"TECH_SPEC_TABLE", "BRACKET_DETAIL"})
    )

    scoped_texts: List[str] = []
    panel_slot_re = re.compile(
        rf"(?:for\s*elevator|{_EQUIP_NUM_LABEL_RE.pattern}|headroom\s*&\s*pit|floor\s*chart)",
        re.I,
    )
    for idx, line in enumerate(panel_lines):
        if panel_slot_re.search(line):
            scoped_texts.append(" ".join(_slice_until_slot_stop(panel_lines, idx, 5)))

    if has_diagram_view:
        caption_kw_re = re.compile(
            r"(?:machine room plan|car and shaft plan|plumbing|guides|top clearances|pit clearances|clearances|forces on pit|refuge space|dividing beam|accessories|lift well accessories|lifting eye|guide rail|osg location|tension weight|roping|map cutout|section c-c|landing call and hall lantern|car interior|cop drawing|car operating panel|landing drawing|floor chart|for landing call|view from)",
            re.I,
        )
        for line in mid_lines + top_lines:
            if caption_kw_re.search(line) and (
                re.search(r"(?:[A-Z]\d?-)?[A-Z]{1,4}\d|\d{7,10}", line, re.I)
            ):
                scoped_texts.append(line.strip())

    top_lines = sanitize_legend_text("\n".join(top_lines)).splitlines()
    mid_lines = sanitize_legend_text("\n".join(mid_lines)).splitlines()
    panel_lines = sanitize_legend_text("\n".join(panel_lines)).splitlines()

    if has_tech_spec:
        spec_hdr_line_re = re.compile(
            r"equipment\s*numb|technical\s*spec|^(?:[A-Z]\d-)?(?:[A-Z]{2,4}0?\d|[A-Z]\d{1,2})\b|\b(?:[A-Z]{1,3}\d{0,2}\s*-\s*)?[A-Z]{1,4}\s*0?\d{1,2}\s*\(\s*\d{7,10}\s*\)",
            re.I,
        )
        for line in top_lines:
            if spec_hdr_line_re.search(line) and not re.search(r"(?:see|refer)\s+technical\s+spec", line, re.I):
                scoped_texts.append(line.strip())
        if "TECH_SPEC_TABLE" in view_set:
            for idx, line in enumerate(mid_lines):
                if re.search(r"(?:equipment\s*numb|technical\s*spec)", line, re.I) and not re.search(
                    r"(?:see|refer)\s+technical\s+spec", line, re.I
                ):
                    scoped_texts.append(" ".join(_slice_until_slot_stop(mid_lines, idx, 5)))

    raw_scope = ", ".join(scoped_texts).strip() if scoped_texts else None
    lifts = (
        _extract_lifts_with_vocab(raw_scope, project_lift_vocab=project_lift_vocab, trusted_slot=True)
        if raw_scope
        else []
    )
    inline_pairs = extract_inline_lift_sap_pairs(scoped_texts + panel_lines + mid_lines + top_lines)
    for lift_id in inline_pairs.values():
        if not project_lift_vocab or lift_id in project_lift_vocab:
            if lift_id not in lifts:
                lifts.append(lift_id)
    if sap_to_lift_alias:
        scoped_sap_nums = extract_sap_equipment_numbers(scoped_texts + panel_lines + mid_lines + top_lines)
        for sap in scoped_sap_nums:
            alias = sap_to_lift_alias.get(sap)
            if alias and alias not in lifts:
                lifts.append(alias)

    if not lifts and project_lift_vocab:
        scoped_region_text = "\n".join(panel_lines + mid_lines + top_lines)
        lifts = _match_vocab_tokens(scoped_region_text, project_lift_vocab)

    for rule in similar_rules:
        for lid in rule.get("coveredLiftIds") or []:
            if lid not in lifts:
                lifts.append(lid)

    return raw_scope, _dedupe_prefixed_lifts(lifts)


def collect_trusted_slot_lift_vocab(
    sheet_category: str,
    title_block_lines: List[str],
    panel_lines: List[str],
    mid_lines: List[str],
    top_lines: List[str],
    spec_hdr_lines: List[str],
    similar_rules: List[Dict[str, Any]],
    sub_views: Optional[List[str]] = None,
) -> Set[str]:
    """
    Collect candidate lift IDs from trusted structural slots (Equipment Number blocks,
    For Elevator(s) headers, Floor Chart headers, Tech Spec headers, and Similar To captions)
    across the packet.
    """
    vocab: Set[str] = set()
    slot_chunks: List[str] = []
    has_tech_spec = sheet_category == "G_SHEET" or (
        bool(sub_views) and "TECH_SPEC_TABLE" in sub_views
    )

    if has_tech_spec and spec_hdr_lines:
        clean_hdr = sanitize_legend_text("\n".join(spec_hdr_lines)).splitlines()
        if clean_hdr:
            slot_chunks.append(" ".join(clean_hdr))

    slot_trigger_re = re.compile(
        rf"(?:for\s*elevator|{_EQUIP_NUM_LABEL_RE.pattern}|technical\s+specification(?:\s+for\s+elevator)?|headroom\s*&\s*pit|floor\s*chart\s*(?:for|:)|similar\s+(?:of|to)|same\s+as)",
        re.I,
    )
    clean_top = sanitize_legend_text("\n".join(top_lines)).splitlines()
    clean_mid = sanitize_legend_text("\n".join(mid_lines)).splitlines()
    clean_panel = sanitize_legend_text("\n".join(panel_lines)).splitlines()
    for src in (title_block_lines, clean_panel, clean_top, clean_mid):
        for idx, line in enumerate(src):
            if slot_trigger_re.search(line) and not re.search(
                r"(?:see|refer)\s+technical\s+spec", line, re.I
            ):
                slot_chunks.append(" ".join(_slice_until_slot_stop(src, idx, 6)))

    for rule in similar_rules:
        for lid in rule.get("coveredLiftIds") or []:
            if lid:
                vocab.add(str(lid).upper())

    for chunk in slot_chunks:
        for lid in extract_slot_lift_ids(chunk):
            vocab.add(lid.upper())

    return vocab


def extract_equipment_and_towers(
    title_block_lines: List[str],
    all_lines: List[str],
    similar_rules: List[Dict[str, Any]],
    fallback_filename: str = "",
    sheet_category: str = "UNKNOWN_NEEDS_REVIEW",
    panel_lines: Optional[List[str]] = None,
    mid_lines: Optional[List[str]] = None,
    top_lines: Optional[List[str]] = None,
    project_lift_vocab: Optional[Set[str]] = None,
    sap_to_lift_alias: Optional[Dict[str, str]] = None,
    sub_views: Optional[List[str]] = None,
) -> Tuple[Optional[str], List[str], List[str], List[str]]:
    equipment_raw: Optional[str] = None
    tower_tags: List[str] = []
    view_set = set(sub_views or [])
    has_tech_spec = sheet_category == "G_SHEET" or "TECH_SPEC_TABLE" in view_set

    def scan_equipment_lines(lines_src: List[str]) -> Optional[str]:
        for idx, line in enumerate(lines_src):
            m_lbl = _EQUIP_NUM_LABEL_RE.search(line)
            if m_lbl:
                window = _slice_until_slot_stop(lines_src, idx, 7)
                candidates: List[str] = []
                after_lbl = re.sub(
                    r"^[a-z]*(?:\([a-z0-9]?\))?\s*[:|-]*",
                    "",
                    line[m_lbl.end() :],
                    flags=re.IGNORECASE,
                ).strip()
                if after_lbl:
                    for tok in re.split(r"[,;/|\s]+", after_lbl):
                        up_tok = tok.upper()
                        if re.fullmatch(r"(?:[A-Z]{1,3}\d{0,2}-)?(?:[A-Z]{1,4}\d{1,2})", up_tok):
                            if not _NON_LIFT_PREFIX_PAT.match(up_tok.split("-")[-1]) and extract_slot_lift_ids(up_tok):
                                candidates.append(up_tok)
                pre_start = max(0, idx - 4)
                for cand in lines_src[pre_start:idx]:
                    if re.fullmatch(r"\s*(?:[A-Z]{1,3}\d{0,2}-)?(?:[A-Z]{1,4}0?\d{1,2})\s*", cand, re.IGNORECASE):
                        up_c = cand.strip().upper()
                        if not _NON_LIFT_PREFIX_PAT.match(up_c.split("-")[-1]) and extract_slot_lift_ids(up_c):
                            candidates.append(cand.strip())
                for cand in window[1:]:
                    m_cand = re.search(r"\b((?:[A-Z]{1,3}\d{0,2}-)?(?:[A-Z]{2,4}0?\d{1,2}|[A-Z]\d{1,2}))\b", cand, re.IGNORECASE)
                    if m_cand:
                        up_c = m_cand.group(1).upper()
                        if not _NON_LIFT_PREFIX_PAT.match(up_c.split("-")[-1]) and extract_slot_lift_ids(up_c):
                            candidates.append(cand.strip())
                if candidates:
                    return ", ".join(candidates)
        return None

    if project_lift_vocab:
        if has_tech_spec:
            equipment_raw = scan_equipment_lines(title_block_lines) or scan_equipment_lines(all_lines)
        else:
            equipment_raw = scan_equipment_lines(title_block_lines)
    else:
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

    contract_lifts = _extract_lifts_with_vocab(
        equipment_raw or "",
        project_lift_vocab=project_lift_vocab,
        trusted_slot=True,
    )
    if not contract_lifts and project_lift_vocab:
        contract_lifts = _match_vocab_tokens("\n".join(title_block_lines), project_lift_vocab)

    tb_sap_nums = extract_sap_equipment_numbers(title_block_lines) or extract_sap_equipment_numbers(all_lines)
    if tb_sap_nums and not equipment_raw:
        equipment_raw = ", ".join(tb_sap_nums)
    for sap in tb_sap_nums:
        alias = sap_to_lift_alias.get(sap) if sap_to_lift_alias else None
        if alias:
            if alias not in contract_lifts:
                contract_lifts.append(alias)
        elif not contract_lifts and sap not in contract_lifts:
            contract_lifts.append(sap)

    for rule in similar_rules:
        for lid in rule.get("coveredLiftIds") or []:
            if lid not in contract_lifts:
                contract_lifts.append(lid)
    contract_lifts = _dedupe_prefixed_lifts(contract_lifts)

    scoped_raw, scoped_lifts = _extract_scoped_lift_candidates(
        sheet_category,
        panel_lines or [],
        mid_lines or [],
        top_lines or [],
        similar_rules,
        project_lift_vocab=project_lift_vocab,
        sap_to_lift_alias=sap_to_lift_alias,
        sub_views=sub_views,
    )

    if scoped_lifts and (
        sheet_category
        in {
            "G_SHEET",
            "I_SHEET",
            "LAYOUT_A_SHEET",
            "LAYOUT_B_SHEET",
            "LANDING_DRAWING",
            "CAR_INTERIOR_DRAWING",
            "COP_DRAWING",
        }
        or bool(view_set - {"BRACKET_DETAIL"})
    ):
        lifts = scoped_lifts
        if scoped_raw and not equipment_raw:
            equipment_raw = scoped_raw
    else:
        lifts = list(contract_lifts)
        for lid in scoped_lifts:
            if lid not in lifts:
                lifts.append(lid)

    if not lifts and project_lift_vocab:
        lifts = _match_vocab_tokens("\n".join(all_lines), project_lift_vocab)
    if not lifts and not contract_lifts and fallback_filename:
        if project_lift_vocab:
            lifts = _match_vocab_tokens(fallback_filename, project_lift_vocab)
        else:
            lifts = _extract_lifts_with_vocab(fallback_filename, project_lift_vocab=project_lift_vocab)
    lifts = _dedupe_prefixed_lifts(lifts)
    if not lifts and not contract_lifts and mid_lines and not project_lift_vocab:
        lifts = _extract_lifts_with_vocab("\n".join(mid_lines), project_lift_vocab=project_lift_vocab)
    lifts = _dedupe_prefixed_lifts(lifts)
    if not contract_lifts:
        contract_lifts = list(lifts)

    for lid in lifts + contract_lifts:
        if "-" in lid:
            prefix = lid.split("-", 1)[0]
            if prefix not in tower_tags:
                tower_tags.append(prefix)

    return equipment_raw, tower_tags, lifts, contract_lifts
