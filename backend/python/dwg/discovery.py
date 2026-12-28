from __future__ import annotations

from concurrent.futures import ProcessPoolExecutor, as_completed
import os
from pathlib import Path
import re
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

from discovery.classifiers import (
    extract_drawing_and_sheet_code,
    extract_revision_and_page_label,
)
from discovery.equipment import extract_inline_lift_sap_pairs
from dwg.flattener import (
    DwgTextAtom,
    FlattenedDwgSheet,
    _collect_unresolved_xrefs,
    _get_active_viewports,
    _plain_mtext_safe,
    build_world_model_cache,
    clean_cad_text,
    flatten_dxf_doc_layout,
    flatten_dxf_sheet,
)
from pdf_utils import (
    NON_LIFT_TOKENS,
    _ALPHA_LEFT_SKIP,
    _BAD_LIFT_SUBSTRINGS,
    _HYPHEN_SPACE_PAT,
    _LIFT_RANGE_PAT,
    _LIFT_SINGLE_PAT,
    _LONG_MP_TOKEN_PAT,
    _LONG_T_TOKEN_PAT,
    _NON_LIFT_COMPOUND_PAT,
    _NON_LIFT_PREFIX_PAT,
    _OCR_SLIP_GENERAL_ZERO_PAT,
    _OCR_SLIP_PE_BRACKET_PAT,
    _OCR_SLIP_PE_ZERO_PAT,
    _OCR_SLIP_ZERO_I_PAT,
    canonicalize_lift_display,
    emit_progress,
    extract_slot_lift_ids,
    lift_canonical_key,
)
from rule_pack import get_cover_page_exclusions, get_view_signatures


_SI_UNIT_PREFIXES = frozenset({"MM", "CM", "KG", "KN", "HZ"})
_CROSS_REF_TECH_SPEC_RE = re.compile(
    r"(?:see|refer(?:\s+to)?|as\s+per)\s+technical\s+specification[^\n.]*",
    re.IGNORECASE,
)
_MTEXT_FORMAT_RE = re.compile(r"\{|\}|\\P|\\[LlOoKk~]|\\[A-Za-z][^;\r\n{}\\]*;")
_DOT_RANGE_RE = re.compile(
    r"\b((?:[A-Za-z]{1,2}\d{0,2}-)?[A-Za-z]{1,4}\d{1,3})\s*\.{2,3}\s*((?:[A-Za-z]{1,2}\d{0,2}-)?[A-Za-z]{1,4}\d{1,3})\b"
)
_ALPHA_DASH_NUM_RE = re.compile(r"^[A-Z]-\d+$")
_FILENAME_SHEET_CODE_RE = re.compile(
    r"(?:^|[-_\s])([GIABMSL])([-_\s]?)(\d{1,3})(?=$|[-_.\s(])",
    re.IGNORECASE,
)
_KONE_LONG_DRG_RE = re.compile(r"\b(T-\d{6,}[\w.-]*)\b", re.IGNORECASE)
_KONE_SHORT_DRG_RE = re.compile(r"\b(T-\d{3,5}-[GIABMSL]-\d{1,3})\b", re.IGNORECASE)
_SHEET_CODE_FROM_DRG_RE = re.compile(r"-([GIABMSL])-(\d{1,3})(?=$|[^A-Za-z0-9])", re.IGNORECASE)
_PAGE_OF_RE = re.compile(r"\bPage\s+(\d{1,3}\s+of\s+\d{1,3})\b", re.IGNORECASE)
_SHEET_PAREN_LABEL_RE = re.compile(r"\b(\d{1,3}\s*\(\s*\d{1,3}\s*\))")
_REV_TAG_RE = re.compile(r"\b(?:REV(?:ISION)?\s*[:\-]?\s*)?(R\d{1,2})(?!\.\d)\b", re.IGNORECASE)
_SAP_4_RE = re.compile(r"(?<![A-Za-z0-9-])(4\d{7})(?![A-Za-z0-9-])")
_SAP_8_RE = re.compile(r"(?<![A-Za-z0-9-])(\d{8})(?![A-Za-z0-9-])")

_ABBREV_HEADER_RE = re.compile(
    r"^\s*abbreviations(?:\s+used)?\s*:?|\babbreviations\s*:|\babbreviations\s+used\b",
    re.IGNORECASE,
)
_ABBREV_STOP_RE = re.compile(
    r"(?:technical\s+specification|car\s+(?:and|&)\s+shaft|lift\s+section|elevator\s+section|"
    r"machine\s+room\s+(?:plan|layout|door)|headroom\s*&?\s*pit|buffer\s+compressed|"
    r"forces?\s+on\s+pit|guide\s+rail|floor\s*chart|floor\s*n[o0]\b|view\s+from\s+landing|"
    r"for\s+landing\s+call|description\s+of\s+items|plan\s+for\s+hook|terrace\s+plan|"
    r"for\s+elevator\(?s\)?|car\s+interior\s+drawing|cop\s+drawing|car\s+operating\s+panel|"
    r"equipment\s*numb|important\s+information)",
    re.IGNORECASE,
)
_ABBREV_HARD_STOP_RE = re.compile(
    r"(?:technical\s+specification|floor\s*chart|equipment\s*numb|cop\s+drawing|car\s+interior\s+drawing)",
    re.IGNORECASE,
)
_ABBREV_NON_LEGEND_RE = re.compile(
    r"\b(?:similar|same\s+as|mirror|typical|note|refer)\b",
    re.IGNORECASE,
)
_ABBREV_DEF_LINE_RE = re.compile(
    r"^\s*(?:WW|WD|BB|DD|D0|D1|DBG|LL|HH|LR|HR|CH|CL|PH|SH|H|COP|LOP|LCS|HLI|KDS|FFL|SSL|OC|MR|MRL|E|HT|TH)\s*[-–:=]\s*\S",
    re.IGNORECASE,
)
_ABBREV_KEYWORD_DEF_RE = re.compile(
    r"^\s*(?:WW|WD|BB|DD|D0|DBG|LL|HH|LR|HR|CH|CL|PH|SH|H)\s*[-–:]?\s*(?:SHAFT|CAR|DOOR|DISTANCE|CENTRE|CENTER|PIT|HEADROOM|TRAVEL|STRUCTURAL|OPERATING|CLEAR|DEPTH|WIDTH|HEIGHT)\b",
    re.IGNORECASE,
)

_EQUIP_NUM_LABEL_RE = re.compile(
    r"equ[iprnuaewlm]{0,6}(?:m[aeo](?:nt|m|n|t)|rnent)\s*[nmr]um[bpoe]r?(?:\(?s\)?)?",
    re.IGNORECASE,
)
_EQUIP_STOP_KEYWORDS = (
    "fl ref",
    "fl. ref",
    "drg",
    "drawing",
    "issue",
    "page",
    "cust",
    "camos",
    "tender",
    "all the items",
    "important information",
    "rated load",
    "rated speed",
    "safety code",
    "kone product",
    "number of persons",
    "actual",
    "minimum",
    "maximum reaction",
    "guide rail force",
)
_BUILDER_NOTE_STOP_RE = re.compile(
    r"(?:important\s+information\s+for\s+builders|all\s+the\s+items|"
    r"(?:see|refer(?:\s+to)?|as\s+per)\s+technical\s+specification|"
    r"rated\s+load|rated\s+speed|safety\s+code|kone\s+product\s+type)",
    re.IGNORECASE,
)
_EXCEPTION_RE = re.compile(
    r"(?:refer\s+(?:sheet|page|tower|note|comment|drawing)|see\s+sheet|"
    r"fireman\s*['’]?\s*s?\s*switch|trap\s+door|comments?\s+as\s+per|"
    r"\bexcept\b|\bonly\s+for\b|not\s+applicable)",
    re.IGNORECASE,
)
_CAPTION_KW_RE = re.compile(
    r"(?:machine\s+room\s+plan|car\s+and\s+shaft\s+plan|plumbing|guides|"
    r"top\s+clearances|pit\s+clearances|clearances|forces?\s+on\s+pit|"
    r"refuge\s+space|dividing\s+beam|guide\s+rail|osg\s+location|"
    r"tension\s+weight|roping|lift\s+section|view\s+from|for\s+landing\s+call|"
    r"car\s+interior|cop\s+drawing|car\s+operating\s+panel|landing\s+drawing|floor\s+chart)",
    re.IGNORECASE,
)
_FLOOR_CHART_NO_RE = re.compile(r"\bfl[o0]{2}r\s*n[o0]\b", re.IGNORECASE)
_FLOOR_CHART_MARK_RE = re.compile(r"\bfl[o0]{2}r\s*m[ao]rk\b", re.IGNORECASE)
_FLOOR_CHART_DIST_RE = re.compile(r"\bfl[o0]{2}r\s*d[il]st", re.IGNORECASE)
_CAD_DIM_CALLOUT_RE = re.compile(
    r"\b\d{3,4}\s*(?:SH|PH|CH|WW|WD|BB|DD|LL|LR|HR|DBG)\b",
    re.IGNORECASE,
)
_SHEET_CODE_CATEGORY_MAP = {
    "G": "G_SHEET",
    "I": "I_SHEET",
    "A": "LAYOUT_A_SHEET",
    "B": "LAYOUT_B_SHEET",
    "M": "CAR_INTERIOR_DRAWING",
    "S": "COP_DRAWING",
    "L": "LANDING_DRAWING",
}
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
_BLOCK_SUBVIEW_HINTS = (
    ("shaft_toppitsectionview", "LIFT_SECTION_VIEW"),
    ("plan_carandwellplan", "CAR_SHAFT_PLAN"),
    ("kds11", "LANDING_OPENING_VIEW"),
    ("kds22", "LANDING_OPENING_VIEW"),
)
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
_INLINE_LIFT_SAP_4_RE = re.compile(
    r"\b((?:[A-Z]{1,3}\d{0,2}\s*-\s*)?(?:[A-Z]{1,4}\s*0?\d{1,2}|[A-Z]{2,4}))\s*"
    r"(?:\(\s*(4\d{7})\s*\)|:\s*(4\d{7})(?!\d)|-\s*(4\d{7})(?!\d))",
    re.IGNORECASE,
)
_CLEAN_LAYOUT_CODE_RE = re.compile(r"^([GIABMSL])-(\d{1,3})$", re.IGNORECASE)
_GSHEET_LAYOUT_CODE_RE = re.compile(r"^G-?\d{1,3}$", re.IGNORECASE)


def _is_valid_dwg_lift_token(token: str) -> bool:
    if not token:
        return False
    val = token.strip().upper()
    if not val:
        return False
    compact = val.replace("-", "")
    tail = val.split("-")[-1]
    alpha_match = re.match(r"^([A-Z]+)", tail)
    alpha_prefix = alpha_match.group(1) if alpha_match else ""
    if alpha_prefix in _SI_UNIT_PREFIXES:
        return False
    m_num = re.search(r"(\d+)$", tail)
    if m_num and int(m_num.group(1)) == 0:
        return False
    if _NON_LIFT_PREFIX_PAT.match(tail):
        return False
    if compact in NON_LIFT_TOKENS or val in NON_LIFT_TOKENS:
        return False
    if _LONG_MP_TOKEN_PAT.match(compact) or _LONG_T_TOKEN_PAT.match(compact):
        return False
    if _ALPHA_DASH_NUM_RE.match(val):
        return False
    return True


def expand_dwg_lift_ranges(raw: str, *, trusted_slot: bool = False) -> List[str]:
    """Expand standard/shorthand lift ranges and single tokens in source order."""
    if not raw:
        return []
    cleaned = raw.replace("–", "-").replace("—", "-").replace("−", "-")
    cleaned = _DOT_RANGE_RE.sub(r"\1-\2", cleaned)
    cleaned = _OCR_SLIP_PE_BRACKET_PAT.sub("PE", cleaned)
    cleaned = _OCR_SLIP_PE_ZERO_PAT.sub("0", cleaned)
    cleaned = _OCR_SLIP_GENERAL_ZERO_PAT.sub(r"\g<1>0\g<2>", cleaned)
    cleaned = _OCR_SLIP_ZERO_I_PAT.sub(r"\g<1>1\g<2>", cleaned)
    cleaned = _HYPHEN_SPACE_PAT.sub(r"\1-\2", cleaned)

    events: List[Tuple[int, int, List[str]]] = []
    covered_spans: List[Tuple[int, int]] = []
    for m in _LIFT_RANGE_PAT.finditer(cleaned):
        tower_prefix = (m.group(1) or "").upper()
        alpha_left = (m.group(2) or "").upper()
        num_left_str = m.group(3)
        alpha_right = (m.group(4) or alpha_left).upper()
        num_right_str = m.group(5)
        if alpha_left != alpha_right:
            continue
        if alpha_left in _ALPHA_LEFT_SKIP or alpha_left in _SI_UNIT_PREFIXES:
            continue
        start_num = int(num_left_str)
        end_num = int(num_right_str)
        if start_num == 0 or not (1 <= (end_num - start_num) <= 24):
            continue
        pad_width = max(len(num_left_str), len(num_right_str))
        tokens = [
            f"{tower_prefix}{alpha_left}{str(num).zfill(pad_width)}"
            for num in range(start_num, end_num + 1)
        ]
        events.append((m.start(), m.end(), tokens))
        covered_spans.append((m.start(), m.end()))

    for m in _LIFT_SINGLE_PAT.finditer(cleaned):
        if any(start < m.end() and m.start() < end for start, end in covered_spans):
            continue
        events.append((m.start(), m.end(), [m.group(0)]))

    result: List[str] = []
    for _, _, tokens in sorted(events, key=lambda item: item[0]):
        for raw_tok in tokens:
            canon = canonicalize_lift_display(raw_tok)
            if not canon or any(bad in canon for bad in _BAD_LIFT_SUBSTRINGS):
                continue
            if _NON_LIFT_COMPOUND_PAT.match(canon):
                continue
            if _is_valid_dwg_lift_token(canon) and canon not in result:
                result.append(canon)

    if trusted_slot:
        for slot_tok in extract_slot_lift_ids(cleaned):
            canon = canonicalize_lift_display(slot_tok)
            if not canon or any(bad in canon for bad in _BAD_LIFT_SUBSTRINGS):
                continue
            if _NON_LIFT_COMPOUND_PAT.match(canon):
                continue
            if _is_valid_dwg_lift_token(canon) and canon not in result:
                result.append(canon)

    prefixed_suffixes = {item.split("-", 1)[1] for item in result if "-" in item}
    return [item for item in result if "-" in item or item not in prefixed_suffixes]


def extract_filename_sheet_code(filename: str) -> Optional[str]:
    """Extract a KONE sheet code such as 'B-8' or 'G-1' from an original CAD filename."""
    if not filename:
        return None
    base = Path(filename).name
    matches = list(_FILENAME_SHEET_CODE_RE.finditer(base))
    if not matches:
        return None
    separated = [m for m in matches if m.group(2)]
    chosen = separated[-1] if separated else matches[-1]
    return f"{chosen.group(1).upper()}-{chosen.group(3)}"


def strip_abbrev_blocks(texts: List[str]) -> List[str]:
    """Remove 'ABBREVIATIONS USED' / 'ABBREVIATIONS:' legends and CAD definition lines."""
    if not texts:
        return []
    out: List[str] = []
    in_abbrev = False
    abbrev_chars = 0
    for entry in texts:
        if entry is None:
            continue
        for raw_line in str(entry).splitlines():
            stripped = raw_line.strip()
            low = stripped.lower()
            if in_abbrev:
                is_def = bool(_ABBREV_DEF_LINE_RE.match(stripped)) and not bool(
                    _ABBREV_HARD_STOP_RE.search(low)
                )
                if (
                    not stripped
                    or (
                        not is_def
                        and (
                            _ABBREV_STOP_RE.search(low)
                            or _ABBREV_NON_LEGEND_RE.search(low)
                        )
                    )
                    or abbrev_chars > 2600
                ):
                    in_abbrev = False
                else:
                    abbrev_chars += len(stripped) + 1
                    continue
            if _ABBREV_HEADER_RE.search(stripped):
                prefix = re.split(
                    r"abbreviations(?:\s+used)?\s*:?",
                    raw_line,
                    maxsplit=1,
                    flags=re.IGNORECASE,
                )[0].strip()
                if prefix:
                    out.append(prefix)
                in_abbrev = True
                abbrev_chars = len(stripped)
                continue
            if _ABBREV_KEYWORD_DEF_RE.match(stripped):
                continue
            if stripped:
                out.append(stripped)
    return out


def _group_atoms_into_lines(
    atoms: Sequence[DwgTextAtom],
    *,
    use_raw_y: bool = False,
    y_tol: Optional[float] = None,
) -> List[str]:
    visible = [atom for atom in atoms if atom.text and atom.text.strip()]
    if not visible:
        return []
    if use_raw_y:
        ys = [float(a.y) for a in visible]
        xs = [float(a.x) for a in visible]
        y_span = max(ys) - min(ys) if len(ys) > 1 else 0.0
        x_span = max(xs) - min(xs) if len(xs) > 1 else 0.0
        tol = y_tol if y_tol is not None else max(1e-3, 0.005 * y_span)
        y_gap_break = max(1e-3, 0.03 * y_span) if y_span > 0.0 else float("inf")
        x_gap_split = max(1e-3, 0.25 * x_span) if x_span > 0.0 else float("inf")
        ordered = sorted(visible, key=lambda a: (-float(a.y), float(a.x)))
        get_y = lambda a: float(a.y)
        get_x = lambda a: float(a.x)
    else:
        tol = y_tol if y_tol is not None else 0.005
        y_gap_break = 0.03
        x_gap_split = 0.25
        ordered = sorted(visible, key=lambda a: (float(a.ny), float(a.nx)))
        get_y = lambda a: float(a.ny)
        get_x = lambda a: float(a.nx)

    rows: List[Tuple[float, List[DwgTextAtom]]] = []
    for atom in ordered:
        ay = get_y(atom)
        if rows and abs(ay - rows[-1][0]) <= tol:
            row_atoms = rows[-1][1]
            row_atoms.append(atom)
            avg_y = sum(get_y(item) for item in row_atoms) / len(row_atoms)
            rows[-1] = (avg_y, row_atoms)
        else:
            rows.append((ay, [atom]))

    lines: List[str] = []
    prev_y: Optional[float] = None
    for row_y, row_atoms in rows:
        if prev_y is not None and abs(row_y - prev_y) > y_gap_break:
            lines.append("")
        prev_y = row_y
        row_atoms.sort(key=get_x)
        x_chunks: List[List[DwgTextAtom]] = []
        for atom in row_atoms:
            if not atom.text.strip():
                continue
            if x_chunks and (get_x(atom) - get_x(x_chunks[-1][-1])) > x_gap_split:
                x_chunks.append([atom])
            elif x_chunks:
                x_chunks[-1].append(atom)
            else:
                x_chunks.append([atom])
        for chunk in x_chunks:
            joined = " ".join(
                re.sub(r"\s+", " ", atom.text).strip()
                for atom in chunk
                if atom.text.strip()
            )
            if joined:
                lines.append(joined)
    return lines


def _partition_sheet_texts(
    sheet: FlattenedDwgSheet,
) -> Tuple[List[str], List[str], List[str]]:
    tb_model_atoms: List[DwgTextAtom] = []
    body_model_atoms: List[DwgTextAtom] = []
    for atom in sheet.text_atoms:
        if not atom.in_frame or atom.occluded_by_wipeout:
            continue
        if atom.nx >= 0.55 and atom.ny >= 0.62:
            tb_model_atoms.append(atom)
        else:
            body_model_atoms.append(atom)

    tb_lines = _group_atoms_into_lines(tb_model_atoms, use_raw_y=False)

    paper_by_layout: Dict[str, List[DwgTextAtom]] = {}
    for atom in sheet.paper_space_texts:
        if atom.occluded_by_wipeout or not atom.text or not atom.text.strip():
            continue
        layout_key = atom.layout_name or ""
        paper_by_layout.setdefault(layout_key, []).append(atom)
    paper_lines: List[str] = []
    for layout_key in sorted(paper_by_layout.keys()):
        paper_lines.extend(_group_atoms_into_lines(paper_by_layout[layout_key], use_raw_y=True))

    tb_texts = tb_lines + paper_lines
    body_texts = _group_atoms_into_lines(body_model_atoms, use_raw_y=False)
    return tb_texts, body_texts, paper_lines


def _strip_cross_ref_notes(text: str) -> str:
    return _CROSS_REF_TECH_SPEC_RE.sub(" ", text or "")


def _has_floor_chart_table_headers(tb_text: str, body_text: str) -> bool:
    tb_lower = (tb_text or "").lower()
    body_lower = (body_text or "").lower()
    all_lower = f"{tb_lower}\n{body_lower}"
    has_fc_no_hdr = bool(_FLOOR_CHART_NO_RE.search(all_lower))
    has_fc_mark_hdr = bool(_FLOOR_CHART_MARK_RE.search(all_lower))
    has_fc_dist_hdr = bool(_FLOOR_CHART_DIST_RE.search(all_lower))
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
        if re.search(pat, body_lower):
            fc_signals += 1
    return (
        has_fc_no_hdr and (has_fc_mark_hdr or has_fc_dist_hdr or has_fc_kds)
    ) or fc_signals >= 3


def _contains_gsheet_cue(text: str) -> bool:
    cleaned = _MTEXT_FORMAT_RE.sub(" ", text or "")
    cleaned = _strip_cross_ref_notes(cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).lower()
    return (
        "technical specification" in cleaned
        or "kone product type" in cleaned
        or ("rated load" in cleaned and "rated speed" in cleaned)
        or "general drawing" in cleaned
    )


def detect_sub_views_from_sheet(
    sheet: FlattenedDwgSheet,
    tb_lines: Sequence[str],
    body_lines: Sequence[str],
) -> List[str]:
    """Detect semantic sub-views with umbrella title-block separation and I-sheet guards."""
    views: List[str] = []

    def _add(tag: str) -> None:
        if tag not in views:
            views.append(tag)

    tb_text = _strip_cross_ref_notes("\n".join(tb_lines or []))
    body_text = _strip_cross_ref_notes("\n".join(body_lines or []))
    all_text = f"{tb_text}\n{body_text}"
    tb_low = tb_text.lower()
    body_low = body_text.lower()
    all_low = all_text.lower()

    sigs = get_view_signatures()
    for tag, sig in sigs.items():
        if any(re.search(ep, all_low, re.IGNORECASE) for ep in sig.get("excludePatterns", [])):
            continue
        hits = 0
        for pat in sig.get("patterns", []):
            if re.search(pat, body_low, re.IGNORECASE):
                hits += 1
            elif pat not in _TB_UMBRELLA_PATTERNS and re.search(pat, tb_low, re.IGNORECASE):
                hits += 1
        if hits >= int(sig.get("minHits", 1)):
            _add(tag)

    if _has_floor_chart_table_headers(tb_low, body_low):
        fc_sig = sigs.get("FLOOR_CHART_SCHEDULE", {})
        if not any(
            re.search(ep, all_low, re.IGNORECASE)
            for ep in fc_sig.get("excludePatterns", [])
        ):
            _add("FLOOR_CHART_SCHEDULE")

    for ins in sheet.insert_blocks:
        name_low = (ins.name or "").lower()
        for hint, tag in _BLOCK_SUBVIEW_HINTS:
            if hint in name_low:
                _add(tag)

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
                    body_low,
                    re.IGNORECASE,
                )
            )
        )
        if any(view in section_guard_views for view in views) and not has_explicit_i_cue:
            views.remove("CAR_SHAFT_SECTION")

    car_section_sig = sigs.get("CAR_SHAFT_SECTION", {})
    if ("CAR_SHAFT_PLAN" in views or "LIFT_SECTION_VIEW" in views) and not any(
        re.search(ep, all_low, re.IGNORECASE)
        for ep in car_section_sig.get("excludePatterns", [])
    ):
        _add("CAR_SHAFT_SECTION")

    return views


def _sheet_code_in_text(sheet_code: str, text: str) -> bool:
    if not sheet_code or not text:
        return False
    m = re.match(r"^\s*([A-Za-z])\s*[-_]?\s*(\d{1,3})\s*$", sheet_code)
    if not m:
        return bool(
            re.search(
                rf"(?<![A-Za-z0-9]){re.escape(sheet_code)}(?![A-Za-z0-9])",
                text,
                re.IGNORECASE,
            )
        )
    letter = m.group(1)
    number = m.group(2)
    return bool(
        re.search(
            rf"(?<![A-Za-z0-9]){letter}\s*[-_]?\s*{number}(?![A-Za-z0-9])",
            text,
            re.IGNORECASE,
        )
    )


def _extract_dwg_drawing_and_sheet_code(
    tb_joined: str,
    all_joined: str,
    original_filename: str,
    layout_name: Optional[str] = None,
) -> Tuple[Optional[str], Optional[str], bool]:
    """Return (drawing_number, sheet_code, sheet_code_from_tb)."""
    drawing_number: Optional[str] = None
    sheet_code: Optional[str] = None
    from_tb = False

    # 1. Prefer the drawing number explicitly paired with the "Drg no" / "Drawing no" slot
    # over earlier reference-drawing tables inside the title-block quadrant (e.g. B-3 / I-1 refs on L-1/M-1/S-1).
    for m_slot in re.finditer(
        r"\b(?:drg\.?|drawing)\s*(?:no\.?|number)\b[^\n]*\n\s*([^\n]+)",
        tb_joined,
        re.IGNORECASE,
    ):
        slot_line = m_slot.group(1)
        m_slot_long = _KONE_LONG_DRG_RE.search(slot_line)
        if m_slot_long:
            drawing_number = m_slot_long.group(1).upper().rstrip(".,;")
            m_code = _SHEET_CODE_FROM_DRG_RE.search(drawing_number)
            if m_code:
                sheet_code = f"{m_code.group(1).upper()}-{m_code.group(2)}"
                return drawing_number, sheet_code, True
        m_slot_short = _KONE_SHORT_DRG_RE.search(slot_line)
        if m_slot_short:
            drawing_number = m_slot_short.group(1).upper()
            m_code = _SHEET_CODE_FROM_DRG_RE.search(drawing_number)
            if m_code:
                sheet_code = f"{m_code.group(1).upper()}-{m_code.group(2)}"
            return drawing_number, sheet_code, True

    # 2. Prefer the bottom-most match in tb_joined (own Drg no sits below reference tables).
    tb_long_matches = list(_KONE_LONG_DRG_RE.finditer(tb_joined))
    m_long = tb_long_matches[-1] if tb_long_matches else _KONE_LONG_DRG_RE.search(all_joined)
    if m_long:
        drawing_number = m_long.group(1).upper().rstrip(".,;")
        m_code = _SHEET_CODE_FROM_DRG_RE.search(drawing_number)
        if m_code:
            sheet_code = f"{m_code.group(1).upper()}-{m_code.group(2)}"
            from_tb = bool(tb_long_matches)
            return drawing_number, sheet_code, from_tb

    tb_short_matches = list(_KONE_SHORT_DRG_RE.finditer(tb_joined))
    m_short = tb_short_matches[-1] if tb_short_matches else _KONE_SHORT_DRG_RE.search(all_joined)
    if m_short:
        drawing_number = m_short.group(1).upper()
        m_code = _SHEET_CODE_FROM_DRG_RE.search(drawing_number)
        if m_code:
            sheet_code = f"{m_code.group(1).upper()}-{m_code.group(2)}"
            from_tb = bool(tb_short_matches)
        return drawing_number, sheet_code, from_tb

    clf_drg, clf_code = extract_drawing_and_sheet_code(tb_joined, all_joined)
    if clf_drg:
        drawing_number = clf_drg
    if clf_code:
        explicit_sheet_header = bool(
            re.search(
                r"\bSheet\s*(?:No\.?|Code)?\s*[:\-]?\s*[GABIMSL]-?\d{1,2}\b",
                tb_joined,
                re.IGNORECASE,
            )
        )
        bare_floor_chart_fallback = (
            _has_floor_chart_table_headers(tb_joined, all_joined)
            and not clf_drg
            and not explicit_sheet_header
        )
        if not bare_floor_chart_fallback:
            sheet_code = clf_code
            from_tb = _sheet_code_in_text(clf_code, tb_joined)
            return drawing_number, sheet_code, from_tb

    if not sheet_code and layout_name:
        m_lay = _CLEAN_LAYOUT_CODE_RE.match(str(layout_name).strip())
        if m_lay:
            sheet_code = f"{m_lay.group(1).upper()}-{m_lay.group(2)}"
            from_tb = True
            return drawing_number, sheet_code, from_tb

    if not sheet_code:
        sheet_code = extract_filename_sheet_code(original_filename)
        from_tb = False
    return drawing_number, sheet_code, from_tb


def _extract_rev_and_page_label(tb_lines: List[str]) -> Tuple[Optional[str], Optional[str]]:
    rev_tag, page_label = extract_revision_and_page_label(tb_lines)
    joined = "\n".join(tb_lines)
    if not rev_tag:
        cleaned = re.sub(r"CAMOS\s*R\d+(?:\.\d+)?", "", joined, flags=re.IGNORECASE)
        m_rev = _REV_TAG_RE.search(cleaned)
        if m_rev:
            rev_tag = m_rev.group(1).upper()
    if not page_label:
        m_page = _PAGE_OF_RE.search(joined)
        if m_page:
            page_label = re.sub(r"\s+", " ", m_page.group(1)).strip()
        else:
            m_paren = _SHEET_PAREN_LABEL_RE.search(joined)
            if m_paren:
                page_label = re.sub(r"\s+", " ", m_paren.group(1)).strip()
    return rev_tag, page_label


def _slice_until_equip_stop(lines: List[str], start_idx: int, max_len: int = 6) -> List[str]:
    sliced = [lines[start_idx]]
    for j in range(start_idx + 1, min(len(lines), start_idx + max_len)):
        low = lines[j].lower()
        if _EQUIP_NUM_LABEL_RE.search(lines[j]) or any(
            kw in low for kw in _EQUIP_STOP_KEYWORDS
        ):
            break
        sliced.append(lines[j])
    return sliced


def _extract_equipment_raw_and_lifts(lines_src: List[str]) -> Tuple[Optional[str], List[str]]:
    raw_parts: List[str] = []
    lifts: List[str] = []
    sap_parts: List[str] = []
    for idx, line in enumerate(lines_src):
        m_lbl = _EQUIP_NUM_LABEL_RE.search(line)
        if not m_lbl:
            continue
        after_lbl = re.sub(r"^[\s:;\-|/]+", "", line[m_lbl.end() :]).strip()
        # Bound before builder notes on the same row.
        after_lbl = _BUILDER_NOTE_STOP_RE.split(after_lbl, maxsplit=1)[0].strip()
        segments = [seg for seg in [after_lbl] + _slice_until_equip_stop(lines_src, idx, 5)[1:] if seg]
        for seg in segments:
            seg_clean = _BUILDER_NOTE_STOP_RE.split(seg, maxsplit=1)[0].strip()
            if not seg_clean:
                continue
            for m_sap in _SAP_8_RE.finditer(seg_clean):
                sap_id = m_sap.group(1)
                if sap_id not in sap_parts:
                    sap_parts.append(sap_id)
            seg_lifts = expand_dwg_lift_ranges(seg_clean, trusted_slot=True)
            if seg_lifts:
                if seg_clean not in raw_parts:
                    raw_parts.append(seg_clean)
                for lid in seg_lifts:
                    if lid not in lifts:
                        lifts.append(lid)
    if lifts:
        combined_raw = list(raw_parts)
        for sap_id in sap_parts:
            if not any(sap_id in part for part in combined_raw):
                combined_raw.append(sap_id)
        return ", ".join(combined_raw), lifts
    if sap_parts:
        return ", ".join(sap_parts), []
    return None, []


def _extract_similar_and_exceptions(lines: List[str]) -> Tuple[List[Dict[str, Any]], List[str]]:
    rules: List[Dict[str, Any]] = []
    seen_rules: Set[Tuple[str, str]] = set()
    exceptions: List[str] = []

    def _add_rule(rule_type: str, line: str, primary: Optional[str] = None) -> None:
        normalized = re.sub(r"\s+", " ", line[:160]).strip()
        key = (rule_type, normalized.lower())
        if key in seen_rules:
            return
        seen_rules.add(key)
        entry: Dict[str, Any] = {
            "rawText": normalized,
            "ruleType": rule_type,
            "coveredLiftIds": expand_dwg_lift_ranges(normalized, trusted_slot=True),
        }
        if primary is not None:
            entry["primaryLiftId"] = primary
        rules.append(entry)

    for raw_line in lines:
        line = raw_line.strip()
        if not line:
            continue
        low = line.lower()
        lifts = expand_dwg_lift_ranges(line, trusted_slot=True)
        has_explicit_mirror_view = bool(
            re.search(r"\bmirror\s+(?:view|image|layout)\b", low, re.IGNORECASE)
        )

        if "similar" in low or "same as" in low:
            if lifts:
                primary: Optional[str] = None
                m_pair = re.search(
                    r"\b([A-Za-z0-9-]{2,14})\s+(?:is\s+)?"
                    r"(similar(?:\s+elevator)?\s+(?:of|to)|same\s+as)\s+(.+)$",
                    line,
                    re.IGNORECASE,
                )
                if m_pair:
                    left_id = canonicalize_lift_display(m_pair.group(1))
                    rel_low = m_pair.group(2).lower()
                    right_lifts = expand_dwg_lift_ranges(
                        m_pair.group(3), trusted_slot=True
                    )
                    if rel_low.endswith(" of") or "same as" in rel_low:
                        primary = (
                            right_lifts[0]
                            if right_lifts
                            else (lifts[-1] if lifts else None)
                        )
                    else:
                        primary = (
                            left_id
                            if left_id in lifts
                            else (lifts[0] if lifts else None)
                        )
                else:
                    primary = lifts[0]
                _add_rule("SIMILAR_TO", line, primary=primary)
        elif "mirror" in low:
            if lifts or has_explicit_mirror_view:
                _add_rule("MIRROR", line)
        elif "all elevators have this same view" in low or "all elevator" in low or "same view" in low:
            _add_rule("ALL_ELEVATORS_SAME", line)
        elif "typical" in low:
            if lifts or has_explicit_mirror_view:
                _add_rule("TYPICAL_FOR", line)

        if _EXCEPTION_RE.search(line) and len(line) >= 6:
            clipped = line[:160]
            if clipped not in exceptions:
                exceptions.append(clipped)

    return rules, exceptions


def _classify_dwg_sheet(
    tb_lines: List[str],
    body_lines: List[str],
    sheet_code: Optional[str],
    sheet_code_from_tb: bool,
    sub_views: List[str],
) -> Tuple[str, str, float, List[str]]:
    tb_clean = "\n".join(tb_lines)
    tb_low = tb_clean.lower()
    body_low = "\n".join(body_lines).lower()
    all_low = f"{tb_low}\n{body_low}"
    all_low_clean = _strip_cross_ref_notes(all_low)

    has_fc_table_headers = _has_floor_chart_table_headers(tb_low, body_low)
    has_spec_table = (
        "technical specification for elevator" in all_low_clean
        or ("rated load" in all_low_clean and "rated speed" in all_low_clean)
        or "kone product type" in all_low_clean
    )

    if not has_spec_table and not has_fc_table_headers and "floor chart" not in all_low:
        has_cad_dims = bool(_CAD_DIM_CALLOUT_RE.search(all_low))
        strong_cover = ("floor plan view", "list of drawings", "drawing index", "document index", "cover sheet")
        for pat in get_cover_page_exclusions():
            cre = re.compile(pat, re.IGNORECASE)
            if cre.search(tb_low):
                if not has_cad_dims or any(tok in pat.lower() for tok in strong_cover):
                    return (
                        "UNKNOWN_NEEDS_REVIEW",
                        "CONTENT_DRIVEN",
                        0.25,
                        [f"Cover/index page exclusion matched ({pat})"],
                    )
            elif cre.search(body_low) and not has_cad_dims:
                return (
                    "UNKNOWN_NEEDS_REVIEW",
                    "CONTENT_DRIVEN",
                    0.25,
                    [f"Cover/index page exclusion matched ({pat})"],
                )

    tb_scores: Dict[str, float] = {cat: 0.0 for cat in _SHEET_CATEGORIES}
    content_scores: Dict[str, float] = {cat: 0.0 for cat in _SHEET_CATEGORIES}
    reasons_by_cat: Dict[str, List[str]] = {cat: [] for cat in _SHEET_CATEGORIES}

    def _add_tb(cat: str, pts: float, reason: str) -> None:
        tb_scores[cat] += pts
        if reason not in reasons_by_cat[cat]:
            reasons_by_cat[cat].append(reason)

    def _add_content(cat: str, pts: float, reason: str) -> None:
        content_scores[cat] += pts
        if reason not in reasons_by_cat[cat]:
            reasons_by_cat[cat].append(reason)

    code_up = (sheet_code or "").upper()
    code_letter = code_up.split("-", 1)[0] if "-" in code_up else ""

    if tb_lines:
        m_explicit_title = re.search(
            r"\bdrawing\s+title\b[^\n]*\n((?:(?!\b(?:equipment\s+number|drg\.?\s*no|drawing\s+no|fl\s+ref)\b)[^\n]+\n?){1,3})",
            tb_low,
            re.IGNORECASE,
        )
        title_probe = m_explicit_title.group(1).strip() if m_explicit_title else tb_low
        explicit_title_cat: Optional[str] = None

        if "general drawing" in title_probe or "general arrangement" in title_probe or "general specification" in title_probe:
            _add_tb("G_SHEET", 0.60, "Matched General Drawing title block")
            explicit_title_cat = "G_SHEET"
        if "installation layout" in title_probe or "car and shaft plan" in title_probe or "lift section view" in title_probe:
            _add_tb("I_SHEET", 0.60, "Matched Installation Layout title block")
            explicit_title_cat = "I_SHEET"
        if "authority approval" in title_probe or "approval layout" in title_probe or "buffer compressed" in title_probe:
            _add_tb("LAYOUT_A_SHEET", 0.60, "Matched Authority Approval title block")
            explicit_title_cat = "LAYOUT_A_SHEET"
        if (
            "layout for builder" in title_probe
            or "forces on pit" in title_probe
            or "guide rail and bracket" in title_probe
            or "guide rail and dividing beam" in title_probe
        ):
            _add_tb("LAYOUT_B_SHEET", 0.60, "Matched Layout for Builder title block")
            explicit_title_cat = "LAYOUT_B_SHEET"
        if "floor chart" in title_probe:
            _add_tb("FLOOR_CHART", 0.65, "Matched Floor Chart title block")
            explicit_title_cat = "FLOOR_CHART"
        if "cop drawing" in title_probe or "car operating panel" in title_probe:
            _add_tb("COP_DRAWING", 0.60, "Matched COP Drawing title block")
            explicit_title_cat = "COP_DRAWING"
        if "car interior" in title_probe:
            _add_tb("CAR_INTERIOR_DRAWING", 0.60, "Matched Car Interior title block")
            explicit_title_cat = "CAR_INTERIOR_DRAWING"
        if (
            ("landing drawing" in title_probe or "landing signalization" in title_probe or "landing signalisation" in title_probe)
            and not has_fc_table_headers
        ):
            _add_tb("LANDING_DRAWING", 0.60, "Matched Landing Drawing title block")
            explicit_title_cat = "LANDING_DRAWING"

        if m_explicit_title and explicit_title_cat:
            _add_tb(explicit_title_cat, 0.35, "Boosted explicit Drawing title slot match")
        elif m_explicit_title and not explicit_title_cat:
            # Fallback to broad title-block scan if the line after "Drawing title" held a non-title label.
            if "general drawing" in tb_low or "general arrangement" in tb_low or "general specification" in tb_low:
                _add_tb("G_SHEET", 0.60, "Matched General Drawing title block")
            if "installation layout" in tb_low or "car and shaft plan" in tb_low or "lift section view" in tb_low:
                _add_tb("I_SHEET", 0.60, "Matched Installation Layout title block")
            if "authority approval" in tb_low or "approval layout" in tb_low or "buffer compressed" in tb_low:
                _add_tb("LAYOUT_A_SHEET", 0.60, "Matched Authority Approval title block")
            if (
                "layout for builder" in tb_low
                or "forces on pit" in tb_low
                or "guide rail and bracket" in tb_low
                or "guide rail and dividing beam" in tb_low
            ):
                _add_tb("LAYOUT_B_SHEET", 0.60, "Matched Layout for Builder title block")
            if "floor chart" in tb_low:
                _add_tb("FLOOR_CHART", 0.65, "Matched Floor Chart title block")
            if "cop drawing" in tb_low or "car operating panel" in tb_low:
                _add_tb("COP_DRAWING", 0.60, "Matched COP Drawing title block")
            if "car interior" in tb_low:
                _add_tb("CAR_INTERIOR_DRAWING", 0.60, "Matched Car Interior title block")
            if (
                ("landing drawing" in tb_low or "landing signalization" in tb_low or "landing signalisation" in tb_low)
                and not has_fc_table_headers
            ):
                _add_tb("LANDING_DRAWING", 0.60, "Matched Landing Drawing title block")

    if sheet_code_from_tb and code_letter in _SHEET_CODE_CATEGORY_MAP:
        if not (has_fc_table_headers and code_letter == "B"):
            mapped_cat = _SHEET_CODE_CATEGORY_MAP[code_letter]
            _add_tb(mapped_cat, 0.75, f"Matched {code_letter}-series sheet code from title block")

    sigs = get_view_signatures()
    for tag in sub_views:
        sig = sigs.get(tag)
        if not sig:
            continue
        affinity = sig["categoryAffinity"]
        if affinity not in content_scores:
            continue
        if has_fc_table_headers and affinity in ("LAYOUT_B_SHEET", "LANDING_DRAWING"):
            continue
        # Avoid letting bare title-block umbrella cues override content scoring when TB is present.
        if any(pat not in _TB_UMBRELLA_PATTERNS and re.search(pat, body_low, re.IGNORECASE) for pat in sig["patterns"]):
            _add_content(affinity, float(sig["weight"]), f"Detected {tag} sub-view content")
        else:
            _add_content(affinity, float(sig["weight"]) * 0.85, f"Detected {tag} sub-view signature")

    if has_fc_table_headers:
        _add_content("FLOOR_CHART", 0.92, "Detected Floor Chart schedule headers (Floor NO / Mark / Distance)")
        if code_letter == "B":
            _add_content("FLOOR_CHART", 0.30, "Promoted B-series sheet with Floor Chart schedule to FLOOR_CHART")

    if has_spec_table:
        _add_content("G_SHEET", 0.40, "Detected Technical Specification table cues")

    # Filename code fallback gives a gentle tie-breaker only when TB is blank.
    if not sheet_code_from_tb and code_letter in _SHEET_CODE_CATEGORY_MAP and not has_fc_table_headers:
        fallback_cat = _SHEET_CODE_CATEGORY_MAP[code_letter]
        _add_content(fallback_cat, 0.35, f"Filename fallback sheet code ({sheet_code})")

    total_scores = {cat: tb_scores[cat] + content_scores[cat] for cat in _SHEET_CATEGORIES}
    ranked = sorted(total_scores.items(), key=lambda kv: kv[1], reverse=True)
    top_cat, top_score = ranked[0]
    second_score = ranked[1][1]

    if top_score < 0.40 or (top_score < 0.85 and (top_score - second_score) < 0.12):
        reasons = list(reasons_by_cat[top_cat]) if top_score > 0 else []
        reasons.append("Sheet classification confidence below threshold; routed for review")
        return "UNKNOWN_NEEDS_REVIEW", "CONTENT_DRIVEN", round(min(0.45, max(0.10, top_score)), 2), reasons

    discovery_mode = "TITLE_BLOCK_CONVENTION" if tb_scores[top_cat] > 0 else "CONTENT_DRIVEN"
    confidence = round(min(0.99, max(0.90, top_score)) if top_score >= 0.55 else min(0.89, top_score), 2)
    return top_cat, discovery_mode, confidence, reasons_by_cat[top_cat]


def _build_confirmed_resolver(confirmed_roster: Sequence[Dict[str, Any]]):
    confirmed_canonicals: Set[str] = set()
    alias_to_canonical: Dict[str, str] = {}
    confirmed_compact_map: Dict[str, str] = {}
    core_buckets: Dict[str, List[str]] = {}
    sap_to_canonical: Dict[str, str] = {}

    for entry in confirmed_roster:
        canon_id = canonicalize_lift_display(str(entry.get("canonicalId") or ""))
        if not canon_id:
            continue
        confirmed_canonicals.add(canon_id)
        alias_to_canonical[canon_id] = canon_id
        info = lift_canonical_key(canon_id)
        if info["compactKey"]:
            confirmed_compact_map[info["compactKey"]] = canon_id
        if info["coreKey"]:
            bucket = core_buckets.setdefault(info["coreKey"], [])
            if canon_id not in bucket:
                bucket.append(canon_id)
        for sap in entry.get("sapNumbers") or []:
            sap_str = str(sap).strip()
            if sap_str:
                sap_to_canonical[sap_str] = canon_id

    ambiguous_core = {ck for ck, lst in core_buckets.items() if len(lst) > 1}
    unambiguous_core = {ck: lst[0] for ck, lst in core_buckets.items() if len(lst) == 1}

    for entry in confirmed_roster:
        canon_id = canonicalize_lift_display(str(entry.get("canonicalId") or ""))
        if not canon_id:
            continue
        c_ck = lift_canonical_key(canon_id)["compactKey"]
        for raw_alias in [entry.get("declaredName")] + list(entry.get("aliases") or []):
            if not raw_alias:
                continue
            al_str = canonicalize_lift_display(str(raw_alias))
            if not al_str:
                continue
            al_ck = lift_canonical_key(al_str)["compactKey"]
            if al_ck in ambiguous_core and al_ck != c_ck:
                continue
            alias_to_canonical.setdefault(al_str, canon_id)
            if al_ck:
                confirmed_compact_map.setdefault(al_ck, canon_id)

    def _resolve(raw_tok: Optional[str]) -> Optional[str]:
        if not raw_tok:
            return None
        up = canonicalize_lift_display(str(raw_tok))
        if not up:
            return None
        if up in confirmed_canonicals:
            return up
        if up in sap_to_canonical:
            return sap_to_canonical[up]
        if up in alias_to_canonical:
            return alias_to_canonical[up]
        info = lift_canonical_key(up)
        if info["compactKey"] in confirmed_compact_map:
            return confirmed_compact_map[info["compactKey"]]
        if info["coreKey"] in unambiguous_core:
            return unambiguous_core[info["coreKey"]]
        return None

    return confirmed_canonicals, _resolve


def _extract_sap_map_from_lines(lines: List[str], detected_lifts: List[str]) -> Dict[str, str]:
    sap_map: Dict[str, str] = {}

    for sap_id, lift_id in extract_inline_lift_sap_pairs(lines).items():
        canon = canonicalize_lift_display(lift_id)
        if _is_valid_dwg_lift_token(canon) and canon not in sap_map:
            sap_map[canon] = sap_id

    for line in lines:
        for m in _INLINE_LIFT_SAP_4_RE.finditer(line):
            sap_match = m.group(2) or m.group(3) or m.group(4)
            if not sap_match:
                continue
            canon = canonicalize_lift_display(m.group(1))
            if (
                " " not in canon
                and _is_valid_dwg_lift_token(canon)
                and len(extract_slot_lift_ids(canon)) == 1
                and canon not in sap_map
            ):
                sap_map[canon] = sap_match

    all_saps = list(dict.fromkeys(m.group(1) for line in lines for m in _SAP_4_RE.finditer(line)))
    if detected_lifts and all_saps:
        if len(detected_lifts) == len(all_saps):
            for lift_id, sap_id in zip(detected_lifts, all_saps):
                sap_map.setdefault(lift_id, sap_id)
        elif len(detected_lifts) == 1 and len(all_saps) == 1:
            sap_map.setdefault(detected_lifts[0], all_saps[0])
    return sap_map


def _discover_single_flattened_sheet(
    cfg: Dict[str, Any],
    sheet: FlattenedDwgSheet,
) -> Tuple[Dict[str, Any], Dict[str, str], List[str]]:
    page_number = int(cfg["pageNumber"])
    original_filename = str(cfg.get("originalFilename") or "")
    layout_name = cfg.get("layoutName")
    confirmed_roster = cfg.get("confirmedRoster") or []

    raw_tb_lines, raw_body_lines, paper_lines = _partition_sheet_texts(sheet)
    tb_lines = strip_abbrev_blocks(raw_tb_lines)
    body_lines = strip_abbrev_blocks(raw_body_lines)
    all_lines = tb_lines + body_lines

    tb_joined = "\n".join(tb_lines)
    body_joined = "\n".join(body_lines)
    all_joined = "\n".join(all_lines)

    drawing_no, sheet_code, sheet_code_from_tb = _extract_dwg_drawing_and_sheet_code(
        tb_joined,
        all_joined,
        original_filename,
        layout_name=str(layout_name) if layout_name else None,
    )
    revision_tag, sheet_page_label = _extract_rev_and_page_label(tb_lines)
    sub_views = detect_sub_views_from_sheet(sheet, tb_lines, body_lines)

    sheet_category, discovery_mode, confidence, reasons = _classify_dwg_sheet(
        tb_lines,
        body_lines,
        sheet_code,
        sheet_code_from_tb,
        sub_views,
    )
    if sheet_category == "UNKNOWN_NEEDS_REVIEW":
        if any("Cover/index page exclusion matched" in r for r in reasons):
            sub_views = [view for view in sub_views if view == "BRACKET_DETAIL"]
    elif not sub_views:
        default_subview = _DEFAULT_CATEGORY_SUBVIEW.get(sheet_category)
        if default_subview:
            sub_views.append(default_subview)
    if paper_lines:
        reasons.append("Harvested title-block metadata from Paper Space layout(s)")
    if not sheet_code_from_tb and sheet_code:
        reasons.append(f"Used filename fallback for sheet code ({sheet_code})")

    similar_rules, exception_notes = _extract_similar_and_exceptions(all_lines)

    tb_equip_raw, tb_equip_lifts = _extract_equipment_raw_and_lifts(tb_lines)
    body_equip_raw, body_equip_lifts = _extract_equipment_raw_and_lifts(body_lines)
    equipment_raw = tb_equip_raw or body_equip_raw

    spec_hdr_lifts: List[str] = []
    if sheet_category == "G_SHEET" or "TECH_SPEC_TABLE" in sub_views:
        for line in body_lines:
            clean_line = _BUILDER_NOTE_STOP_RE.split(line, maxsplit=1)[0].strip()
            if not clean_line:
                continue
            if _EQUIP_NUM_LABEL_RE.search(clean_line) or "technical specification" in clean_line.lower():
                for lid in expand_dwg_lift_ranges(clean_line, trusted_slot=True):
                    if lid not in spec_hdr_lifts:
                        spec_hdr_lifts.append(lid)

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
        or bool(set(sub_views) - {"TECH_SPEC_TABLE", "BRACKET_DETAIL"})
    )
    caption_lifts: List[str] = []
    if has_diagram_view:
        for line in body_lines:
            if _CAPTION_KW_RE.search(line):
                for lid in expand_dwg_lift_ranges(line, trusted_slot=True):
                    if lid not in caption_lifts:
                        caption_lifts.append(lid)

    def _extend_unique(dst: List[str], src: Sequence[str]) -> None:
        for item in src:
            if item and item not in dst:
                dst.append(item)

    scoped_lifts: List[str] = []
    _extend_unique(scoped_lifts, body_equip_lifts)
    _extend_unique(scoped_lifts, spec_hdr_lifts)
    _extend_unique(scoped_lifts, caption_lifts)
    for rule in similar_rules:
        _extend_unique(scoped_lifts, rule.get("coveredLiftIds") or [])

    contract_elevator_ids: List[str] = []
    _extend_unique(contract_elevator_ids, tb_equip_lifts)
    _extend_unique(contract_elevator_ids, scoped_lifts)

    elevator_ids: List[str] = list(scoped_lifts) if scoped_lifts else list(tb_equip_lifts)

    # Blank title block / Floor Chart fallback: scan sanitized body lines for lift IDs & ranges.
    if not elevator_ids:
        _extend_unique(elevator_ids, expand_dwg_lift_ranges(body_joined))
    if not contract_elevator_ids:
        contract_elevator_ids = list(elevator_ids)

    # Deduplicate bare suffix tokens when tower-prefixed forms exist.
    prefixed_tails = {lid.split("-", 1)[1] for lid in elevator_ids if "-" in lid}
    elevator_ids = [lid for lid in elevator_ids if "-" in lid or lid not in prefixed_tails]
    prefixed_c_tails = {lid.split("-", 1)[1] for lid in contract_elevator_ids if "-" in lid}
    contract_elevator_ids = [
        lid for lid in contract_elevator_ids if "-" in lid or lid not in prefixed_c_tails
    ]

    sap_by_elevator = _extract_sap_map_from_lines(all_lines, elevator_ids)

    if confirmed_roster:
        confirmed_canonicals, resolve_confirmed = _build_confirmed_resolver(confirmed_roster)
        if confirmed_canonicals:
            filtered_out: List[str] = []
            locked_elev: List[str] = []
            for tok in elevator_ids:
                res = resolve_confirmed(tok)
                if res and res not in locked_elev:
                    locked_elev.append(res)
                elif not res and tok not in filtered_out:
                    filtered_out.append(tok)
            locked_contract: List[str] = []
            for tok in contract_elevator_ids:
                res = resolve_confirmed(tok)
                if res and res not in locked_contract:
                    locked_contract.append(res)
                elif not res and tok not in filtered_out:
                    filtered_out.append(tok)

            body_sap_pairs: List[Tuple[str, str]] = []
            for m_sap in _SAP_8_RE.finditer(body_equip_raw or ""):
                sap_id = m_sap.group(1)
                res = resolve_confirmed(sap_id)
                if res and (res, sap_id) not in body_sap_pairs:
                    body_sap_pairs.append((res, sap_id))

            tb_sap_pairs: List[Tuple[str, str]] = []
            for source in (tb_equip_raw or "", tb_joined):
                for m_sap in _SAP_8_RE.finditer(source):
                    sap_id = m_sap.group(1)
                    res = resolve_confirmed(sap_id)
                    if res and (res, sap_id) not in tb_sap_pairs:
                        tb_sap_pairs.append((res, sap_id))

            for res, _ in body_sap_pairs:
                if res not in locked_elev:
                    locked_elev.append(res)
                if res not in locked_contract:
                    locked_contract.append(res)

            for res, _ in tb_sap_pairs:
                if res not in locked_contract:
                    locked_contract.append(res)
            if not locked_elev:
                for res, _ in tb_sap_pairs:
                    if res not in locked_elev:
                        locked_elev.append(res)

            sap_resolved_pairs: List[Tuple[str, str]] = body_sap_pairs + [
                pair for pair in tb_sap_pairs if pair not in body_sap_pairs
            ]

            for rule in similar_rules:
                if rule.get("coveredLiftIds"):
                    resolved_cov: List[str] = []
                    for tok in rule["coveredLiftIds"]:
                        res = resolve_confirmed(tok)
                        if res and res not in resolved_cov:
                            resolved_cov.append(res)
                    rule["coveredLiftIds"] = resolved_cov
                if rule.get("primaryLiftId"):
                    rule["primaryLiftId"] = resolve_confirmed(rule["primaryLiftId"])
            resolved_saps: Dict[str, str] = {}
            for lift_id, sap_id in sap_by_elevator.items():
                res = resolve_confirmed(lift_id)
                if res:
                    resolved_saps.setdefault(res, sap_id)
            for res, sap_id in sap_resolved_pairs:
                resolved_saps.setdefault(res, sap_id)
            sap_by_elevator = resolved_saps
            elevator_ids = locked_elev
            contract_elevator_ids = locked_contract
            if filtered_out:
                reasons.append(
                    f"Filtered unconfirmed lift token(s) against confirmed roster: {', '.join(filtered_out)}"
                )

    tower_tags: List[str] = []
    for m_tower in re.finditer(r"\bTower\s*[A-Z0-9]+\b", all_joined, re.IGNORECASE):
        tag = m_tower.group(0).strip()
        if tag not in tower_tags:
            tower_tags.append(tag)
    # Include parent folder / tower subfolder name from relativePath when present (multi-tower uploads).
    rel_path = str(cfg.get("relativePath") or "").replace("\\", "/").strip("/")
    if "/" in rel_path:
        parent_parts = [p.strip() for p in rel_path.split("/")[:-1] if p.strip()]
        for part in parent_parts:
            tag_norm = re.sub(r"\s+", " ", part).upper()
            if tag_norm and tag_norm not in tower_tags and len(tag_norm) <= 40:
                tower_tags.append(tag_norm)
    for lid in elevator_ids + contract_elevator_ids:
        if "-" in lid:
            prefix = lid.split("-", 1)[0]
            if prefix not in tower_tags:
                tower_tags.append(prefix)

    discovery: Dict[str, Any] = {
        "pageNumber": page_number,
        "sheetCategory": sheet_category,
        "sheetCode": sheet_code,
        "drawingNumber": drawing_no,
        "revisionTag": revision_tag,
        "sheetPageLabel": sheet_page_label,
        "towerOrGroupTags": tower_tags,
        "equipmentRaw": equipment_raw,
        "elevatorIds": elevator_ids,
        "contractElevatorIds": contract_elevator_ids,
        "subViews": sub_views,
        "discoveryMode": discovery_mode,
        "similarToRules": similar_rules,
        "exceptionNotes": exception_notes,
        "sourceMethod": "NATIVE_AND_SHX",
        "confidence": confidence,
        "reasons": reasons,
    }
    return discovery, sap_by_elevator, all_lines


def _discover_single_dxf_internal(
    cfg: Dict[str, Any],
    flattened_cache: Optional[Dict[str, FlattenedDwgSheet]] = None,
) -> Tuple[Dict[str, Any], Dict[str, str], List[str]]:
    dxf_path = Path(str(cfg["dxfPath"]))
    layout_name = cfg.get("layoutName")
    cache_key = str(dxf_path)
    sheet = (
        flattened_cache.get(cache_key)
        if flattened_cache is not None and not layout_name
        else None
    )
    if sheet is None:
        sheet = flatten_dxf_sheet(
            dxf_path,
            layout_name=str(layout_name) if layout_name else None,
        )
    return _discover_single_flattened_sheet(cfg, sheet)


def _layout_has_gsheet_paper_cue(doc: Any, layout_name: str) -> bool:
    if _GSHEET_LAYOUT_CODE_RE.match(str(layout_name or "").strip()):
        return True
    layout = doc.layouts.get(layout_name)
    if layout is None:
        return False
    chunks: List[str] = []
    for entity in layout:
        try:
            etype = entity.dxftype()
            if etype == "TEXT":
                chunks.append(clean_cad_text(entity.dxf.get("text", "") or ""))
            elif etype == "MTEXT":
                try:
                    raw = entity.plain_text()
                except Exception:
                    raw = _plain_mtext_safe(entity.dxf.get("text", "") or "")
                chunks.append(clean_cad_text(raw))
            elif etype == "INSERT":
                for attrib in getattr(entity, "attribs", []) or []:
                    chunks.append(clean_cad_text(attrib.dxf.get("text", "") or ""))
                blk = doc.blocks.get(str(entity.dxf.name))
                if blk is not None:
                    for be in blk:
                        bt = be.dxftype()
                        if bt == "TEXT":
                            chunks.append(clean_cad_text(be.dxf.get("text", "") or ""))
                        elif bt == "MTEXT":
                            chunks.append(clean_cad_text(_plain_mtext_safe(be.dxf.get("text", "") or "")))
        except Exception:
            continue
    return _contains_gsheet_cue("\n".join(chunks))


def _discover_dxf_group_gsheets(
    group_cfgs: List[Dict[str, Any]],
) -> Tuple[List[Tuple[Dict[str, Any], Dict[str, str], List[str]]], List[Tuple[int, str]]]:
    import ezdxf

    results: List[Tuple[Dict[str, Any], Dict[str, str], List[str]]] = []
    failures: List[Tuple[int, str]] = []
    if not group_cfgs:
        return results, failures

    dxf_path = Path(str(group_cfgs[0]["dxfPath"]))
    has_layouts = any(bool(cfg.get("layoutName")) for cfg in group_cfgs)
    if not has_layouts:
        flattened_cache: Dict[str, FlattenedDwgSheet] = {}
        for cfg in group_cfgs:
            if not _quick_is_gsheet_candidate(cfg, flattened_cache=flattened_cache):
                continue
            page_num = _safe_page_number(cfg.get("pageNumber"))
            try:
                results.append(
                    _discover_single_dxf_internal(cfg, flattened_cache=flattened_cache)
                )
            except Exception as exc:
                failures.append((page_num, _failure_exception_name(exc)))
        return results, failures

    try:
        doc = ezdxf.readfile(str(dxf_path))
    except Exception as exc:
        exc_name = _failure_exception_name(exc)
        for cfg in group_cfgs:
            failures.append((_safe_page_number(cfg.get("pageNumber")), exc_name))
        return results, failures

    try:
        off_frozen = {
            str(layer.dxf.name).upper()
            for layer in doc.layers
            if layer.is_off() or layer.is_frozen()
        }
    except Exception:
        off_frozen = set()
    unresolved_xrefs = _collect_unresolved_xrefs(doc, dxf_path)

    matched_cfgs = [
        cfg
        for cfg in group_cfgs
        if cfg.get("layoutName") and _layout_has_gsheet_paper_cue(doc, str(cfg["layoutName"]))
    ]
    target_cfgs = matched_cfgs if matched_cfgs else list(group_cfgs)

    needs_cache = any(
        cfg.get("layoutName")
        and doc.layouts.get(str(cfg["layoutName"])) is not None
        and _get_active_viewports(doc.layouts.get(str(cfg["layoutName"])))
        for cfg in target_cfgs
    )
    msp_cache = (
        build_world_model_cache(doc, off_frozen, layout_count=max(1, len(group_cfgs)))
        if needs_cache
        else None
    )

    for cfg in target_cfgs:
        page_num = _safe_page_number(cfg.get("pageNumber"))
        lay_name = cfg.get("layoutName")
        try:
            if lay_name and lay_name in doc.layouts:
                sheet = flatten_dxf_doc_layout(
                    doc,
                    dxf_path,
                    str(lay_name),
                    off_frozen=off_frozen,
                    unresolved_xrefs=unresolved_xrefs,
                    msp_cache=msp_cache,
                )
            else:
                sheet = flatten_dxf_sheet(dxf_path, doc=doc)
            results.append(_discover_single_flattened_sheet(cfg, sheet))
        except Exception as exc:
            failures.append((page_num, _failure_exception_name(exc)))
    return results, failures


def _disambiguate_group_sheet_codes(
    group_cfgs: Sequence[Dict[str, Any]],
    group_discoveries: List[Dict[str, Any]],
) -> None:
    if len(group_cfgs) < 2 or len(group_discoveries) < 2:
        return
    cfg_by_page = {_safe_page_number(c.get("pageNumber")): c for c in group_cfgs}
    code_counts: Dict[str, int] = {}
    for disc in group_discoveries:
        code = (disc.get("sheetCode") or "").strip().upper()
        if code:
            code_counts[code] = code_counts.get(code, 0) + 1

    for disc in group_discoveries:
        code = (disc.get("sheetCode") or "").strip().upper()
        if not code or code_counts.get(code, 0) <= 1:
            continue
        cfg = cfg_by_page.get(_safe_page_number(disc.get("pageNumber")))
        if not cfg:
            continue
        lay_name = str(cfg.get("layoutName") or "").strip()
        m_lay = _CLEAN_LAYOUT_CODE_RE.match(lay_name)
        if not m_lay:
            continue
        norm_lay = f"{m_lay.group(1).upper()}-{m_lay.group(2)}"
        if norm_lay != code:
            disc["sheetCode"] = norm_lay
            disc_reasons = disc.setdefault("reasons", [])
            disc_reasons.append(
                f"Disambiguated duplicated title-block sheet code ({code}) using Paper Space layout name ({norm_lay})"
            )


def _discover_dxf_group_full(group_cfgs: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    import ezdxf

    if not group_cfgs:
        return []
    has_layouts = any(bool(cfg.get("layoutName")) for cfg in group_cfgs)
    if not has_layouts:
        out: List[Dict[str, Any]] = []
        for cfg in group_cfgs:
            out.append(discover_single_dxf_sheet(cfg))
        return out

    dxf_path = Path(str(group_cfgs[0]["dxfPath"]))
    try:
        doc = ezdxf.readfile(str(dxf_path))
    except Exception as exc:
        return [_failed_discovery_payload(cfg.get("pageNumber"), exc) for cfg in group_cfgs]

    try:
        off_frozen = {
            str(layer.dxf.name).upper()
            for layer in doc.layers
            if layer.is_off() or layer.is_frozen()
        }
    except Exception:
        off_frozen = set()
    unresolved_xrefs = _collect_unresolved_xrefs(doc, dxf_path)

    needs_cache = any(
        cfg.get("layoutName")
        and doc.layouts.get(str(cfg["layoutName"])) is not None
        and _get_active_viewports(doc.layouts.get(str(cfg["layoutName"])))
        for cfg in group_cfgs
    )
    msp_cache = (
        build_world_model_cache(doc, off_frozen, layout_count=max(1, len(group_cfgs)))
        if needs_cache
        else None
    )

    out = []
    for cfg in group_cfgs:
        lay_name = cfg.get("layoutName")
        try:
            if lay_name and lay_name in doc.layouts:
                sheet = flatten_dxf_doc_layout(
                    doc,
                    dxf_path,
                    str(lay_name),
                    off_frozen=off_frozen,
                    unresolved_xrefs=unresolved_xrefs,
                    msp_cache=msp_cache,
                )
            else:
                sheet = flatten_dxf_sheet(dxf_path, doc=doc)
            discovery, _, _ = _discover_single_flattened_sheet(cfg, sheet)
            out.append(discovery)
        except Exception as exc:
            out.append(_failed_discovery_payload(cfg.get("pageNumber"), exc))

    _disambiguate_group_sheet_codes(group_cfgs, out)
    return out


def _safe_page_number(value: Any, fallback: int = 0) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return fallback


def _failure_exception_name(exc: BaseException) -> str:
    return type(exc).__name__ or "Exception"


def _failed_discovery_payload(page_number: Any, exc: BaseException) -> Dict[str, Any]:
    return {
        "pageNumber": _safe_page_number(page_number),
        "sheetCategory": "UNKNOWN_NEEDS_REVIEW",
        "sheetCode": None,
        "drawingNumber": None,
        "revisionTag": None,
        "sheetPageLabel": None,
        "towerOrGroupTags": [],
        "equipmentRaw": None,
        "elevatorIds": [],
        "contractElevatorIds": [],
        "subViews": [],
        "discoveryMode": "CONTENT_DRIVEN",
        "similarToRules": [],
        "exceptionNotes": [f"Discovery failed: {_failure_exception_name(exc)}"],
        "sourceMethod": "NATIVE_AND_SHX",
        "confidence": 0.0,
        "reasons": ["Discovery failed; sheet routed to engineering review"],
    }


def discover_single_dxf_sheet(cfg: Dict[str, Any]) -> Dict[str, Any]:
    """Discover sheet classification, metadata, lift ownership, and rules for one DXF sheet."""
    try:
        discovery, _, _ = _discover_single_dxf_internal(cfg)
        return discovery
    except Exception as exc:
        return _failed_discovery_payload(cfg.get("pageNumber"), exc)


_GSHEET_CHUNK_BYTES = 1024 * 1024
_GSHEET_CHUNK_OVERLAP = 512
_GSHEET_SEP_RE = r"(?:\s+|\\[Pp]|\\[LlOoKk~]|\{[^}]{0,80};|[;{}]){1,4}"
_GSHEET_PRIMARY_BYTE_CUES: Tuple[Tuple[str, re.Pattern[bytes]], ...] = (
    (
        "technical specification",
        re.compile(b"technical" + _GSHEET_SEP_RE.encode("ascii") + b"specification"),
    ),
    (
        "kone product type",
        re.compile(
            b"kone"
            + _GSHEET_SEP_RE.encode("ascii")
            + b"product"
            + _GSHEET_SEP_RE.encode("ascii")
            + b"type"
        ),
    ),
    (
        "general drawing",
        re.compile(b"general" + _GSHEET_SEP_RE.encode("ascii") + b"drawing"),
    ),
)
_GSHEET_RATED_LOAD_RE = re.compile(
    b"rated" + _GSHEET_SEP_RE.encode("ascii") + b"load"
)
_GSHEET_RATED_SPEED_RE = re.compile(
    b"rated" + _GSHEET_SEP_RE.encode("ascii") + b"speed"
)


def _slice_has_unstripped_cue(
    buf_lower: bytes,
    buf_raw: bytes,
    pattern: re.Pattern[bytes],
    canonical_phrase: str,
) -> bool:
    for m in pattern.finditer(buf_lower):
        start = max(0, m.start() - 160)
        end = min(len(buf_raw), m.end() + 160)
        cleaned = _MTEXT_FORMAT_RE.sub(
            " ", buf_raw[start:end].decode("latin-1", errors="ignore")
        )
        cleaned = _strip_cross_ref_notes(cleaned)
        cleaned = re.sub(r"\s+", " ", cleaned).lower()
        if canonical_phrase in cleaned:
            return True
    return False


def _quick_is_gsheet_candidate(
    sheet_cfg: Dict[str, Any],
    flattened_cache: Optional[Dict[str, FlattenedDwgSheet]] = None,
) -> bool:
    filename = str(sheet_cfg.get("originalFilename") or "")
    if "G-" in filename.upper():
        return True
    code = extract_filename_sheet_code(filename)
    if code and code.upper().startswith("G-"):
        return True
    dxf_path = Path(str(sheet_cfg["dxfPath"]))
    if not dxf_path.is_file():
        return False
    try:
        is_binary = False
        saw_rated_load = False
        saw_rated_speed = False
        tail = b""
        with dxf_path.open("rb") as fh:
            chunk_idx = 0
            while True:
                chunk = fh.read(_GSHEET_CHUNK_BYTES)
                if not chunk:
                    break
                if chunk_idx == 0 and chunk.startswith(b"AutoCAD Binary DXF"):
                    is_binary = True
                    break
                chunk_idx += 1
                window = tail + chunk
                low = window.lower()
                for phrase, pattern in _GSHEET_PRIMARY_BYTE_CUES:
                    if _slice_has_unstripped_cue(low, window, pattern, phrase):
                        return True
                if not saw_rated_load and _slice_has_unstripped_cue(
                    low, window, _GSHEET_RATED_LOAD_RE, "rated load"
                ):
                    saw_rated_load = True
                if not saw_rated_speed and _slice_has_unstripped_cue(
                    low, window, _GSHEET_RATED_SPEED_RE, "rated speed"
                ):
                    saw_rated_speed = True
                if saw_rated_load and saw_rated_speed:
                    return True
                tail = window[-_GSHEET_CHUNK_OVERLAP:]
        if is_binary:
            cache_key = str(dxf_path)
            sheet = (
                flattened_cache.get(cache_key)
                if flattened_cache is not None
                else None
            )
            if sheet is None:
                sheet = flatten_dxf_sheet(dxf_path)
                if flattened_cache is not None:
                    flattened_cache[cache_key] = sheet
            joined = "\n".join(
                a.text for a in sheet.text_atoms if a.in_frame and not a.occluded_by_wipeout
            )
            joined += "\n" + "\n".join(
                a.text for a in sheet.paper_space_texts if not a.occluded_by_wipeout
            )
            return _contains_gsheet_cue(joined)
        return False
    except Exception:
        return False


def _discover_gsheet_worker(cfg: Dict[str, Any]) -> Tuple[Dict[str, Any], Dict[str, str], List[str]]:
    return _discover_single_dxf_internal(cfg)


def _discover_full_worker(cfg: Dict[str, Any]) -> Dict[str, Any]:
    return discover_single_dxf_sheet(cfg)


def run_dwg_discovery(config: Dict[str, Any]) -> Dict[str, Any]:
    """Run G_SHEETS_ONLY pre-scan or FULL discovery across active DXF sheets."""
    mode = str(config.get("mode") or "FULL").upper()
    sheets = list(config.get("sheets") or [])
    confirmed_roster = config.get("confirmedRoster") or []
    total_sheets = len(sheets)

    # Group sheets by dxfPath so multi-layout DXF files are parsed once per file.
    groups_map: Dict[str, List[Dict[str, Any]]] = {}
    for sheet_cfg in sheets:
        item = dict(sheet_cfg)
        if confirmed_roster:
            item["confirmedRoster"] = confirmed_roster
        key = str(Path(str(item["dxfPath"])))
        groups_map.setdefault(key, []).append(item)
    groups = list(groups_map.values())

    if mode == "G_SHEETS_ONLY":
        raw_results: List[Tuple[Dict[str, Any], Dict[str, str], List[str]]] = []
        probe_failures: List[Tuple[int, str]] = []
        total_groups = max(1, len(groups))
        if len(groups) <= 1:
            for idx, group in enumerate(groups):
                g_res, g_fail = _discover_dxf_group_gsheets(group)
                raw_results.extend(g_res)
                probe_failures.extend(g_fail)
                emit_progress(
                    "GSHEET_PROBE_PAGE",
                    idx + 1,
                    total_groups,
                    f"Scanned G-sheet candidate group {idx + 1} of {len(groups)}.",
                    page_number=_safe_page_number(group[0].get("pageNumber")),
                    sheet_code=g_res[0][0].get("sheetCode") if g_res else None,
                )
        else:
            try:
                _cfg_pool = int(os.environ.get("DWG_MAX_POOL_WORKERS", "2"))
            except ValueError:
                _cfg_pool = 2
            max_workers = max(1, min(_cfg_pool, os.cpu_count() or 2))
            with ProcessPoolExecutor(max_workers=max_workers) as executor:
                future_map = {
                    executor.submit(_discover_dxf_group_gsheets, group): group
                    for group in groups
                }
                completed = 0
                for future in as_completed(future_map):
                    group = future_map[future]
                    completed += 1
                    try:
                        g_res, g_fail = future.result()
                    except Exception as exc:
                        exc_name = _failure_exception_name(exc)
                        g_res = []
                        g_fail = [(_safe_page_number(item.get("pageNumber")), exc_name) for item in group]
                    raw_results.extend(g_res)
                    probe_failures.extend(g_fail)
                    emit_progress(
                        "GSHEET_PROBE_PAGE",
                        completed,
                        total_groups,
                        f"Scanned G-sheet candidate group {completed} of {len(groups)}.",
                        page_number=_safe_page_number(group[0].get("pageNumber")),
                        sheet_code=g_res[0][0].get("sheetCode") if g_res else None,
                    )

        g_sheet_pages: List[Dict[str, Any]] = []
        detected_elevators: List[str] = []
        sap_by_elevator: Dict[str, str] = {}
        for discovery, local_saps, all_lines in sorted(
            raw_results, key=lambda r: _safe_page_number(r[0].get("pageNumber"))
        ):
            cleaned_all = _strip_cross_ref_notes("\n".join(all_lines)).lower()
            is_g_sheet = (
                discovery["sheetCategory"] == "G_SHEET"
                or "TECH_SPEC_TABLE" in (discovery.get("subViews") or [])
                or (
                    discovery["sheetCategory"] != "UNKNOWN_NEEDS_REVIEW"
                    and (
                        "technical specification" in cleaned_all
                        or "kone product type" in cleaned_all
                    )
                )
            )
            if not is_g_sheet:
                continue

            sim_covered: List[str] = []
            for rule in discovery.get("similarToRules") or []:
                for lid in rule.get("coveredLiftIds") or []:
                    if lid and lid not in sim_covered:
                        sim_covered.append(lid)

            page_lifts = list(discovery.get("elevatorIds") or [])
            probe_page: Dict[str, Any] = {
                "pageNumber": _safe_page_number(discovery.get("pageNumber")),
                "sheetCode": discovery["sheetCode"],
                "drawingNumber": discovery["drawingNumber"],
                "equipmentRaw": discovery["equipmentRaw"],
                "detectedElevators": page_lifts,
                "sapByElevator": local_saps,
                "similarToCoveredElevators": sim_covered,
                "sourceMethod": "NATIVE_AND_SHX",
                "confidence": discovery["confidence"],
            }
            g_sheet_pages.append(probe_page)
            for lid in page_lifts:
                if lid not in detected_elevators:
                    detected_elevators.append(lid)
            for lid, sap_id in local_saps.items():
                sap_by_elevator.setdefault(lid, sap_id)

        warnings: List[str] = [
            f"Discovery failed on page {page_num} ({exc_name}); sheet skipped."
            for page_num, exc_name in sorted(probe_failures, key=lambda item: item[0])
        ]
        if not g_sheet_pages:
            warnings.append("No G-Sheet (Technical Specification) DXF sheet was detected in this packet.")
        elif not detected_elevators:
            warnings.append("G-Sheet detected, but no elevator IDs could be extracted automatically.")

        scan = {
            "totalActivePagesChecked": total_sheets,
            "gSheetPages": g_sheet_pages,
            "detectedElevators": detected_elevators,
            "sapByElevator": sap_by_elevator,
            "warnings": warnings,
        }
        return {"ok": True, "scan": scan}

    discoveries: List[Dict[str, Any]] = []
    total_work = max(1, total_sheets)
    completed_sheets = 0
    if len(groups) <= 1:
        for group in groups:
            try:
                group_res = _discover_dxf_group_full(group)
            except Exception as exc:
                group_res = [_failed_discovery_payload(item.get("pageNumber"), exc) for item in group]
            for res in group_res:
                discoveries.append(res)
                completed_sheets += 1
                emit_progress(
                    "DISCOVER_PAGE",
                    completed_sheets,
                    total_work,
                    f"Discovered DXF sheet {completed_sheets} of {total_sheets}.",
                    page_number=_safe_page_number(res.get("pageNumber")),
                    sheet_code=res.get("sheetCode"),
                )
    else:
        try:
            _cfg_pool = int(os.environ.get("DWG_MAX_POOL_WORKERS", "2"))
        except ValueError:
            _cfg_pool = 2
        max_workers = max(1, min(_cfg_pool, os.cpu_count() or 2))
        with ProcessPoolExecutor(max_workers=max_workers) as executor:
            future_map = {
                executor.submit(_discover_dxf_group_full, group): group
                for group in groups
            }
            for future in as_completed(future_map):
                group = future_map[future]
                try:
                    group_res = future.result()
                except Exception as exc:
                    group_res = [_failed_discovery_payload(item.get("pageNumber"), exc) for item in group]
                for res in group_res:
                    discoveries.append(res)
                    completed_sheets += 1
                    emit_progress(
                        "DISCOVER_PAGE",
                        completed_sheets,
                        total_work,
                        f"Discovered DXF sheet {completed_sheets} of {total_sheets}.",
                        page_number=_safe_page_number(res.get("pageNumber")),
                        sheet_code=res.get("sheetCode"),
                    )

    discoveries.sort(key=lambda item: _safe_page_number(item.get("pageNumber")))
    return {"ok": True, "pages": discoveries}
