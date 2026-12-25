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


PROGRESS_PREFIX = "__PROGRESS__"


def emit_progress(
    phase: str,
    current: int,
    total: int,
    message: str,
    page_number: Optional[int] = None,
    sheet_code: Optional[str] = None,
) -> None:
    payload: Dict[str, Any] = {
        "phase": phase,
        "current": int(current),
        "total": max(1, int(total)),
        "message": str(message),
    }
    if page_number is not None:
        payload["pageNumber"] = int(page_number)
    if sheet_code:
        payload["sheetCode"] = str(sheet_code)
    try:
        sys.stderr.write(f"{PROGRESS_PREFIX}{json.dumps(payload)}\n")
        sys.stderr.flush()
    except Exception:
        pass


NON_LIFT_TOKENS = {
    "A0",
    "A1",
    "A2",
    "A3",
    "A4",
    "R0",
    "R1",
    "R2",
    "R3",
    "R4",
    "R5",
    "R6",
    "R7",
    "R8",
    "R9",
    "G1",
    "G2",
    "I1",
    "I2",
    "I3",
    "I4",
    "I5",
    "B1",
    "B2",
    "B3",
    "B4",
    "B5",
    "B6",
    "B7",
    "B8",
    "X1",
    "X2",
    "X3",
    "X4",
    "X5",
    "Y1",
    "Y2",
    "Y3",
    "Y4",
    "Y5",
    "S1",
    "M1",
    "EN81",
    "IS14665",
    "R25",
}


# Prefixes that belong strictly to product models, code standards, or reaction load tables — NEVER elevator IDs
ALWAYS_NON_LIFT_PREFIXES = (
    "RM",
    "RP",
    "PT",
    "PC",
    "EN",
    "DN",
    "CN",
    "ED",
    "ON",
    "NM",
    "KW",
    "KM",
    "KV",
    "KD",
    "DR",
    "PP",
    "LN",
    "AM",
    "HS",
    "HR",
    "HV",
    "HL",
    "LC",
    "OP",
    "PG",
    "FX",
    "FY",
    "FZ",
    "FCWT",
    "CWT",
    "OSG",
    "KDM",
    "NMX",
    "OBC",
    "OL",
    "PW",
    "SH",
    "PH",
    "CH",
    "BB",
    "DD",
    "WW",
    "WD",
    "LL",
    "HH",
    "CM",
    "MM",
    "KG",
    "KN",
    "HZ",
)

_NON_LIFT_PREFIX_PAT = re.compile(
    rf"^(?:{'|'.join(ALWAYS_NON_LIFT_PREFIXES)})\d+$"
)
_OCR_SLIP_PE_BRACKET_PAT = re.compile(r"(?<=[A-Z]\d-)P\[(?=\d)", re.IGNORECASE)
_OCR_SLIP_PE_ZERO_PAT = re.compile(r"(?<=[A-Z]\d-PE)[OD](?=\d)", re.IGNORECASE)
_OCR_SLIP_GENERAL_ZERO_PAT = re.compile(
    r"(\b(?:[A-Z]{1,3}\d{0,2}-)?(?:PE|PL|FL|FE|SL|SE|GL|TE|HL|CL|RL|BL|EL|AL))[OD](\d\b)",
    re.IGNORECASE,
)
_OCR_SLIP_ZERO_I_PAT = re.compile(
    r"(\b(?:[A-Z]{1,3}\d{0,2}-)?(?:PE|PL|FL|FE|SL|SE|GL|TE|HL|CL|RL|BL|EL|AL)0)[Il](\b)",
    re.IGNORECASE,
)
_HYPHEN_SPACE_PAT = re.compile(
    r"\b([A-Z]{1,4}\d{0,2})\s*-\s*([A-Z]{0,4}\s*0?\d{1,2})\b",
    re.IGNORECASE,
)
_KNOWN_LIFT_CODES = ("PE", "PL", "FL", "FE", "SL", "SE", "GL", "TE", "HL", "CL", "RL", "BL", "EL", "AL")
_CODE_DIGIT_SPACE_PAT = re.compile(
    rf"(?<![A-Za-z])({'|'.join(_KNOWN_LIFT_CODES)})\s+(0?\d{{1,2}})(?![A-Za-z0-9])",
    re.IGNORECASE,
)
_TOWER_CODE_SPACE_PAT = re.compile(
    rf"\b([A-Z]{{1,3}}\d{{0,2}})\s+({'|'.join(_KNOWN_LIFT_CODES)})(0?\d{{1,2}})(?![A-Za-z0-9])",
    re.IGNORECASE,
)
_NON_TOWER_SPACE_WORDS = frozenset({
    "OF", "IN", "ON", "TO", "AT", "BY", "AS", "IS", "OR", "NO", "AN", "IF",
    "FOR", "AND", "THE", "SEE", "PER", "REF", "VIA", "ALL", "HAS", "ARE", "NOT",
    "UP", "DO", "GO", "SO", "MY", "ME", "WE", "US", "IT", "BE", "HE",
})
_UNHYPH_BARE_THREE_LETTER = frozenset({"SHL"})
_CANON_FULL_RE = re.compile(
    r"^([A-Z]{1,4}\d{0,2})-([A-Z]{0,4}?)0*(\d+)$"
)
_CANON_FULL_ALPHA_RE = re.compile(
    r"^([A-Z]{1,4}\d{0,2})-([A-Z]{2,5})$"
)
_CANON_UNHYPH_RE = re.compile(
    rf"^([A-Z])({'|'.join(_KNOWN_LIFT_CODES)})0*(\d+)$"
)
_CANON_BARE_RE = re.compile(
    r"^([A-Z]{1,4}?)0*(\d+)$"
)
_CANON_BARE_ALPHA_RE = re.compile(
    r"^([A-Z]{2,5})$"
)


def canonicalize_lift_display(raw: str) -> str:
    """
    Normalize a single lift identifier string: trim, uppercase, unify dashes,
    collapse spaces around '-', repair O/D->0 and 0I->01 slips, and collapse
    'FL 01' -> 'FL01' / 'B FL 1' -> 'B-FL1' without rewriting 'FLOOR 1' / 'FLR 1'.
    """
    if not raw:
        return ""
    s = raw.strip().upper().replace("–", "-").replace("—", "-").replace("−", "-")
    s = re.sub(r"\s+", " ", s)
    s = _OCR_SLIP_PE_BRACKET_PAT.sub("PE", s)
    s = _OCR_SLIP_PE_ZERO_PAT.sub("0", s)
    s = _OCR_SLIP_GENERAL_ZERO_PAT.sub(r"\g<1>0\g<2>", s)
    s = _OCR_SLIP_ZERO_I_PAT.sub(r"\g<1>1\g<2>", s)
    s = _HYPHEN_SPACE_PAT.sub(r"\1-\2", s)
    s = _CODE_DIGIT_SPACE_PAT.sub(r"\1\2", s)
    m_tc = re.match(
        rf"^([A-Z]{{1,3}}\d{{0,2}}) ({'|'.join(_KNOWN_LIFT_CODES)})(0?\d{{1,2}})$",
        s,
    )
    if m_tc and m_tc.group(1) not in _NON_TOWER_SPACE_WORDS:
        s = f"{m_tc.group(1)}-{m_tc.group(2)}{m_tc.group(3)}"
    return s


def lift_canonical_key(raw: str) -> Dict[str, Any]:
    """
    Compute canonical identity parts for a lift identifier:
    - display: cleaned display string (e.g. 'B-FL01')
    - compactKey: hyphen/space stripped & trailing leading-zero stripped (e.g. 'BFL1')
    - coreKey: core type + integer number without tower prefix (e.g. 'FL1')
    - prefix: tower/group prefix (e.g. 'B', 'T1', or '')
    - coreType: lift type code (e.g. 'FL', 'PE', 'L', 'LIFT')
    - numberInt: parsed integer lift number or None
    """
    display = canonicalize_lift_display(raw)
    no_sep = re.sub(r"[\s-]+", "", display)
    compact_key = re.sub(r"(\D)0+(\d+)$", r"\1\2", no_sep)

    prefix = ""
    core_type = ""
    number_int: Optional[int] = None
    core_key = compact_key

    m_full = _CANON_FULL_RE.match(display)
    if m_full:
        left, right_alpha, num_str = m_full.group(1), m_full.group(2), m_full.group(3)
        if left in ("LIFT", "ELEV"):
            prefix = ""
            core_type = left
            number_int = int(num_str)
            core_key = f"{core_type}{number_int}"
        else:
            prefix = left
            core_type = right_alpha
            number_int = int(num_str)
            core_key = f"{core_type}{number_int}" if core_type else f"{number_int}"
    else:
        m_unhyph = _CANON_UNHYPH_RE.match(no_sep)
        if m_unhyph and (m_unhyph.group(1) + m_unhyph.group(2)) not in _UNHYPH_BARE_THREE_LETTER:
            prefix = m_unhyph.group(1)
            core_type = m_unhyph.group(2)
            number_int = int(m_unhyph.group(3))
            core_key = f"{core_type}{number_int}"
        else:
            m_full_alpha = _CANON_FULL_ALPHA_RE.match(display)
            if m_full_alpha:
                left, right_alpha = m_full_alpha.group(1), m_full_alpha.group(2)
                if left in ("LIFT", "ELEV"):
                    prefix = ""
                    core_type = right_alpha
                    core_key = right_alpha
                else:
                    prefix = left
                    core_type = right_alpha
                    core_key = right_alpha
            else:
                m_bare = _CANON_BARE_RE.match(no_sep)
                if m_bare:
                    core_type = m_bare.group(1)
                    number_int = int(m_bare.group(2))
                    core_key = f"{core_type}{number_int}"
                else:
                    m_bare_alpha = _CANON_BARE_ALPHA_RE.match(no_sep)
                    if m_bare_alpha:
                        core_type = m_bare_alpha.group(1)
                        core_key = core_type

    return {
        "display": display,
        "compactKey": compact_key,
        "coreKey": core_key,
        "prefix": prefix,
        "coreType": core_type,
        "numberInt": number_int,
    }
_LONG_MP_TOKEN_PAT = re.compile(r"^(?:M|P)\d{5,}$")
_LONG_T_TOKEN_PAT = re.compile(r"^T\d{6,}$")
_ALPHA_DASH_NUM_PAT = re.compile(r"^[A-Z]-\d+$")
_LIFT_RANGE_PAT = re.compile(
    r"\b([A-Z]{1,3}\d{0,2}-)?([A-Z]{1,4})(\d{1,3})\s*(?:to|~|-|/)\s*(?:\1)?([A-Z]{1,4})?(\d{1,3})\b",
    re.IGNORECASE,
)
_LIFT_SINGLE_PAT = re.compile(
    r"\b(?:[A-Z]{1,3}\d{0,2}-)?(?:[A-Z]{2,4}0?\d{1,2}|[AC]\d{1,2})\b",
    re.IGNORECASE,
)
_NON_LIFT_COMPOUND_PAT = re.compile(
    r"^(?:[A-Z0-9]+-)?(?:FX|FY|FZ|FCWT|CWT|OSG|KDM|NMX|OBC|DR|PG|PP|UN|NO|TO|OF|PT|PW|OL|OB|T8|T11|CY)\d+"
)
_ALPHA_LEFT_SKIP = {
    "G",
    "A",
    "B",
    "I",
    "R",
    "FFL",
    "REV",
    "SH",
    "PH",
    "CH",
    "PG",
    "RM",
    "RP",
    "PT",
    "PC",
    "EN",
    "DN",
    "CN",
    "ON",
    "ED",
    "PW",
}
_BAD_LIFT_SUBSTRINGS = (
    "CTS",
    "REV",
    "CAMO",
    "PIN",
    "STD",
    "EN8",
    "IS1",
    "ISO",
    "DIN",
    "FLR",
    "UNIT",
    "COM",
    "KDS",
    "LCS",
    "LCI",
    "LC1",
    "LCL",
    "DOP",
    "FFL",
    "CYO",
    "OBC",
    "FCWT",
    "KDM",
    "NMX",
    "KCE",
    "FRD",
    "HLI",
    "GIS",
)


def expand_lift_token_or_range(raw_text: str, from_equipment_field: bool = False) -> List[str]:
    """
    Dynamically discover elevator identifiers and expand ranges such as:
    - PL01, PL02
    - T3-PE01, T3-PE02
    - TE1 to TE6 / TE1-TE6 / TE1~TE6
    - TB-GL5~GL8 / TB-GL5~GL6
    """
    if not raw_text:
        return []

    cleaned = raw_text.replace("–", "-").replace("—", "-").replace("−", "-")
    # Repair common OCR character slips in lift tags (e.g. "T1-P[01" -> "T1-PE01", "B-FLO1" -> "B-FL01", "FL0I" -> "FL01")
    cleaned = _OCR_SLIP_PE_BRACKET_PAT.sub("PE", cleaned)
    cleaned = _OCR_SLIP_PE_ZERO_PAT.sub("0", cleaned)
    cleaned = _OCR_SLIP_GENERAL_ZERO_PAT.sub(r"\g<1>0\g<2>", cleaned)
    cleaned = _OCR_SLIP_ZERO_I_PAT.sub(r"\g<1>1\g<2>", cleaned)
    # Normalize spaces around hyphens between tower prefix and lift tag (e.g. "B - FL01" -> "B-FL01")
    cleaned = _HYPHEN_SPACE_PAT.sub(r"\1-\2", cleaned)
    if from_equipment_field:
        # Collapse single space inside known 2-letter lift codes without touching "FLOOR 1" / "FLR 1"
        cleaned = _CODE_DIGIT_SPACE_PAT.sub(r"\1\2", cleaned)
        cleaned = _TOWER_CODE_SPACE_PAT.sub(
            lambda m: m.group(0) if m.group(1).upper() in _NON_TOWER_SPACE_WORDS else f"{m.group(1)}-{m.group(2)}{m.group(3)}",
            cleaned,
        )
    found: List[str] = []

    def add_unique(val: str) -> None:
        v = val.strip().upper()
        if not v:
            return
        compact = v.replace("-", "")
        tail = v.split("-")[-1]
        m_num = re.search(r"(\d+)$", tail)
        if m_num and int(m_num.group(1)) == 0:
            return
        if _NON_LIFT_PREFIX_PAT.match(tail):
            return
        if not from_equipment_field and (compact in NON_LIFT_TOKENS or v in NON_LIFT_TOKENS):
            return
        if _LONG_MP_TOKEN_PAT.match(compact):
            return
        if _LONG_T_TOKEN_PAT.match(compact):
            return
        if _ALPHA_DASH_NUM_PAT.match(v):
            return
        if v not in found:
            found.append(v)

    # 1. Explicit ranges like TE1 to TE6, PE01-PE06, TB-GL5~GL8
    for m in _LIFT_RANGE_PAT.finditer(cleaned):
        tower_prefix = (m.group(1) or "").upper()
        alpha_left = (m.group(2) or "").upper()
        num_left_str = m.group(3)
        alpha_right = (m.group(4) or alpha_left).upper()
        num_right_str = m.group(5)
        if alpha_left != alpha_right:
            continue
        if alpha_left in _ALPHA_LEFT_SKIP:
            continue
        start_n = int(num_left_str)
        end_n = int(num_right_str)
        if start_n == 0:
            continue
        if 1 <= (end_n - start_n) <= 24:
            pad_len = max(len(num_left_str), len(num_right_str))
            for n in range(start_n, end_n + 1):
                add_unique(f"{tower_prefix}{alpha_left}{str(n).zfill(pad_len)}")

    # 2. Individual elevator tags (e.g., PL01, FE01, T3-PE04, TB-GL5, SHL01, GL7, TE2)
    for m in _LIFT_SINGLE_PAT.finditer(cleaned):
        tok = m.group(0).upper()
        if any(bad in tok for bad in _BAD_LIFT_SUBSTRINGS):
            continue
        if _NON_LIFT_COMPOUND_PAT.match(tok):
            continue
        add_unique(tok)

    # De-duplicate bare suffix token (e.g. "GL8") if prefixed token ("TB-GL8") is already present
    prefixed_suffixes = {item.split("-", 1)[1] for item in found if "-" in item}
    deduped = [item for item in found if "-" in item or item not in prefixed_suffixes]
    return deduped


_SLOT_SHEET_PREFIXES = {"G", "A", "B", "I", "R", "X", "Y"}
_SLOT_RANGE_RE = re.compile(
    r"(?<![A-Za-z0-9-])([A-Z])(\d{1,2})\s*(?:to|[-~–])\s*\1(\d{1,2})(?![A-Za-z0-9-])",
    re.IGNORECASE,
)
_SLOT_SHORT_RE = re.compile(
    r"(?<![A-Za-z0-9-])([A-Z]\d{1,2})(?![A-Za-z0-9]|-(?!\d{7,10}(?![A-Za-z0-9])))"
)
_SLOT_PREFIXED_NUM_RE = re.compile(
    r"\b(?:LIFT|ELEV)\s*[-]?\s*(\d{1,2})(?![A-Za-z0-9-])",
    re.IGNORECASE,
)
_SLOT_PREFIXED_CODE_RE = re.compile(
    r"\b(?:LIFT|ELEVATOR)\s*[-#:]?\s*([A-Z]\d{1,2})(?![A-Za-z0-9-])",
    re.IGNORECASE,
)
_SLOT_PREFIXED_ALPHA_RE = re.compile(
    r"\b(?:LIFT|ELEVATOR)\s*[-#:]?\s*([A-Z]{2,4})(?![A-Za-z0-9-])"
)
_SLOT_TOWER_ALPHA_RE = re.compile(
    r"(?<![A-Za-z0-9-])([A-Z]{1,3}\d{0,2})-([A-Z]{2,4})(?![A-Za-z0-9-])"
)
_SLOT_BARE_ALPHA_LIFT_RE = re.compile(
    r"(?<![A-Za-z0-9-])([A-Z]{2}[LE])(?![A-Za-z0-9-])"
)
_SLOT_ALPHA_STOPWORDS = frozenset({
    # Common 3-letter words/abbreviations ending in L or E
    "ALL", "FFL", "SSL", "MRL", "DEL", "TEL", "COL", "VOL", "SOL", "VAL",
    "CAL", "BAL", "NIL", "OIL", "REF", "SEE", "THE", "ONE", "USE", "DUE",
    "PRE", "AGE", "ARE", "AVE", "EYE", "FEE", "ICE", "PIE", "TIE", "TOE",
    "KCE", "LCE", "DCE", "ACE", "LCL", "HLE", "CLE", "ELE",
    # Common CAD/elevator non-lift abbreviations (2-4 letters)
    "CAR", "PIT", "TOP", "MAX", "MIN", "TYP", "LMR", "STD", "ISO", "DIN",
    "REV", "DRG", "DWG", "PDF", "CAD", "GAD", "TDS", "BOM", "SAP", "QTY",
    "NOS", "TBD", "TBC", "YES", "NOT", "AND", "FOR", "BUT", "OUT", "OFF",
    "END", "NEW", "OLD", "LOW", "MID", "SUB", "AUX", "EXT", "INT", "SEC",
    "DET", "DIM", "DIA", "RAD", "LEN", "WID", "HGT", "DEP", "THK", "CWT",
    "OSG", "COP", "LOP", "DOP", "LCS", "LCI", "HLI", "FRD", "KDS", "KDM",
    "NMX", "OBC", "DBG", "KONE", "PLAN", "VIEW", "NOTE", "PAGE", "DATE",
    "NAME", "SIZE", "LINE", "FIRE", "SIDE", "CODE", "MODE", "NODE", "CORE",
    "WIRE", "PIPE", "BASE", "CASE", "FACE", "GATE", "RATE", "SAFE", "SAME",
    "TYPE", "WIDE", "ZONE", "NONE", "DONE", "DOOR", "WALL", "ROOF", "MAIN",
    "LEFT", "LIFT", "ELEV", "WITH", "FROM", "THIS", "THAT", "HAVE", "BEEN",
    "WILL", "EACH", "ONLY", "ALSO", "INTO", "OVER", "SUCH", "THAN", "THEM",
    "THEN", "THEY", "WHEN", "WHAT", "YOUR", "AREA", "LOAD", "STOP", "DOOR",
    "UNIT", "SPEC", "TECH", "DATA", "INFO", "ITEM", "MARK", "PART", "REF",
    "NO", "NA", "OF", "IN", "ON", "TO", "AT", "BY", "AS", "IS", "OR", "AN",
    "IF", "UP", "DO", "GO", "SO", "IT", "BE", "HE", "WE", "US", "ME", "MY",
    "MM", "CM", "KG", "KN", "KW", "HZ", "MR", "GF", "UG", "LG", "BF", "TF",
    "RF", "MS", "SS", "GI", "AL", "CU", "AC", "DC", "EN", "IS",
})
_SLOT_NON_TOWER_PREFIXES = _NON_TOWER_SPACE_WORDS | frozenset({
    "REV", "ISO", "DIN", "STD", "EN", "IS", "FFL", "SSL", "KONE", "DRG", "DWG",
})


def extract_slot_lift_ids(raw_text: str) -> List[str]:
    """
    Extract lift identifiers inside trusted structural slots (Equipment Number header,
    For Elevator(s) headers, Floor Chart headers, Similar To rules).

    Extends expand_lift_token_or_range with short lift tokens like L1, L2, P1..P6,
    F1, E1, S1, M1, and LIFT-1 while filtering common drawing/code prefixes (G1, A1,
    B1, I1, R1, X1, Y1, E81) unless explicitly prefixed with Lift/Elevator.
    """
    if not raw_text or not raw_text.strip():
        return []

    # Strip 3-phase electrical notation (e.g. "L1+L2+L3+N+PE") before slot lift matching
    raw_text = re.sub(
        r"\bL1\s*\+\s*L2(?:\s*\+\s*L3)?(?:\s*\+\s*N(?:\s*\+\s*PE)?)?\b",
        " ",
        raw_text,
        flags=re.IGNORECASE,
    )

    raw_expanded = expand_lift_token_or_range(raw_text, from_equipment_field=True)
    # Strip sheet-code / paper-size false positives (G1, A1, B4, I2, R1, X1, Y1, E81, EN81, IS14665)
    # while preserving S1/M1 service/car lifts inside structural slots; explicit "Lift A1" is added below.
    _slot_block_tokens = NON_LIFT_TOKENS - {"S1", "M1"}
    found: List[str] = []
    for item in raw_expanded:
        up = item.upper()
        if up in _slot_block_tokens:
            continue
        if len(up) <= 3 and up[0] in _SLOT_SHEET_PREFIXES and up[1:].isdigit():
            continue
        if up == "E81":
            continue
        found.append(up)

    existing_upper = {item.upper() for item in found}
    prefixed_suffixes = {item.split("-", 1)[1].upper() for item in found if "-" in item}
    prefixed_towers = {item.split("-", 1)[0].upper() for item in found if "-" in item}

    def _add(tok: str) -> None:
        up = tok.strip().upper()
        if not up or up in existing_upper or up in prefixed_suffixes or up in prefixed_towers:
            return
        m_tail_num = re.search(r"(\d+)$", up.split("-")[-1])
        if m_tail_num and int(m_tail_num.group(1)) == 0:
            return
        if "-" not in up and any(
            item.endswith("-" + up) or item.startswith(up + "-") for item in existing_upper
        ):
            return
        existing_upper.add(up)
        found.append(up)

    for m in _SLOT_RANGE_RE.finditer(raw_text):
        prefix = m.group(1).upper()
        if prefix in _SLOT_SHEET_PREFIXES:
            continue
        start_n = int(m.group(2))
        end_n = int(m.group(3))
        if start_n == 0:
            continue
        pad_len = max(len(m.group(2)), len(m.group(3)))
        if 0 < end_n - start_n <= 20:
            for n in range(start_n, end_n + 1):
                _add(f"{prefix}{str(n).zfill(pad_len) if pad_len > 1 else n}")

    for m in _SLOT_PREFIXED_CODE_RE.finditer(raw_text):
        tok = m.group(1).upper()
        if tok != "E81":
            _add(tok)

    for m in _SLOT_PREFIXED_NUM_RE.finditer(raw_text):
        _add(f"LIFT-{int(m.group(1))}")

    for m in _SLOT_SHORT_RE.finditer(raw_text.upper()):
        tok = m.group(1).upper()
        if tok[0] in _SLOT_SHEET_PREFIXES or tok == "E81":
            continue
        if int(tok[1:]) == 0:
            continue
        _add(tok)

    # Pure-alpha lift names inside trusted slots (e.g. "CPL", "T1-CPL", "LIFT CPL")
    for m in _SLOT_PREFIXED_ALPHA_RE.finditer(raw_text):
        tok = m.group(1).upper()
        if tok not in _SLOT_ALPHA_STOPWORDS and tok not in ALWAYS_NON_LIFT_PREFIXES:
            _add(tok)

    for m in _SLOT_TOWER_ALPHA_RE.finditer(raw_text):
        left, right = m.group(1).upper(), m.group(2).upper()
        if (
            left not in _SLOT_NON_TOWER_PREFIXES
            and right not in _SLOT_ALPHA_STOPWORDS
            and right not in ALWAYS_NON_LIFT_PREFIXES
        ):
            _add(f"{left}-{right}")

    for m in _SLOT_BARE_ALPHA_LIFT_RE.finditer(raw_text):
        tok = m.group(1).upper()
        if tok not in _SLOT_ALPHA_STOPWORDS and tok not in ALWAYS_NON_LIFT_PREFIXES:
            _add(tok)

    stripped_up = raw_text.strip().upper()
    if stripped_up in _KNOWN_LIFT_CODES:
        _add(stripped_up)

    prefixed_after_suffixes = {item.split("-", 1)[1] for item in found if "-" in item}
    prefixed_after_towers = {item.split("-", 1)[0] for item in found if "-" in item}
    return [
        item
        for item in found
        if "-" in item or (item not in prefixed_after_suffixes and item not in prefixed_after_towers)
    ]


def rotate_bgr_clockwise(img: np.ndarray, deg: int) -> np.ndarray:
    """Rotate a BGR image clockwise by 0, 90, 180, or 270 degrees."""
    norm = deg % 360
    if norm == 90:
        return cv2.rotate(img, cv2.ROTATE_90_CLOCKWISE)
    if norm == 180:
        return cv2.rotate(img, cv2.ROTATE_180)
    if norm == 270:
        return cv2.rotate(img, cv2.ROTATE_90_COUNTERCLOCKWISE)
    return img


def deskew_bgr(img: np.ndarray, skew_deg: float) -> np.ndarray:
    """Deskew a BGR image for small tilt angles (0.4 to 10.0 degrees)."""
    if abs(skew_deg) < 0.4 or abs(skew_deg) > 10.0:
        return img
    h, w = img.shape[:2]
    matrix = cv2.getRotationMatrix2D((w / 2.0, h / 2.0), skew_deg, 1.0)
    return cv2.warpAffine(
        img,
        matrix,
        (w, h),
        flags=cv2.INTER_CUBIC,
        borderMode=cv2.BORDER_CONSTANT,
        borderValue=(255, 255, 255),
    )


def pixmap_to_bgr(pix: fitz.Pixmap) -> np.ndarray:
    """Convert a PyMuPDF Pixmap (1-, 3-, or 4-channel) safely to a BGR numpy array."""
    arr = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, pix.n)
    if pix.n == 4:
        return cv2.cvtColor(arr, cv2.COLOR_RGBA2BGR)
    if pix.n == 1:
        return cv2.cvtColor(arr, cv2.COLOR_GRAY2BGR)
    return cv2.cvtColor(arr, cv2.COLOR_RGB2BGR)


def render_page_bgr(
    page: fitz.Page,
    max_dim: int,
    max_scale: float = 4.0,
    rotation_deg: int = 0,
    skew_deg: float = 0.0,
) -> np.ndarray:
    """Render a PDF page to BGR with bounded scaling, optional clockwise rotation, and deskew."""
    rect = page.rect
    max_pt = max(float(rect.width), float(rect.height), 1.0)
    scale = min(max_scale, float(max_dim) / max_pt)
    pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
    bgr = pixmap_to_bgr(pix)
    if rotation_deg % 360 != 0:
        bgr = rotate_bgr_clockwise(bgr, rotation_deg)
    if abs(skew_deg) >= 0.4:
        bgr = deskew_bgr(bgr, skew_deg)
    return bgr


def save_bgr_png(img_bgr: np.ndarray, out_path: Path) -> bool:
    """Write a BGR image as PNG using Unicode-safe imencode + Path.write_bytes."""
    target = Path(out_path)
    target.parent.mkdir(parents=True, exist_ok=True)
    ok, encoded = cv2.imencode(".png", img_bgr)
    if not ok:
        return False
    target.write_bytes(encoded.tobytes())
    return True


def flatten_scan_illumination(gray: np.ndarray) -> np.ndarray:
    """Normalize uneven scanner background illumination; fast no-op on clean CAD renders."""
    if gray.size == 0:
        return gray
    bg_median = float(np.median(gray))
    bg_std = float(np.std(gray))
    if bg_median >= 242.0 and bg_std <= 14.0:
        return gray
    k = max(21, (min(gray.shape[:2]) // 30) | 1)
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
    bg = cv2.morphologyEx(gray, cv2.MORPH_CLOSE, kernel)
    return cv2.divide(gray, np.maximum(bg, 1), scale=255)


def adaptive_foreground_mask(gray: np.ndarray) -> np.ndarray:
    """Compute adaptive ink foreground mask without white-paper speckle noise."""
    if gray.size == 0:
        return gray
    norm = flatten_scan_illumination(gray)
    adapt = cv2.adaptiveThreshold(
        norm,
        255,
        cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
        cv2.THRESH_BINARY_INV,
        31,
        15,
    )
    ink_cap = (norm < 230).astype(np.uint8) * 255
    return cv2.bitwise_and(adapt, ink_cap)


def assess_scan_quality(
    gray: np.ndarray,
    width_pt: float,
    height_pt: float,
    is_raster_like: bool,
    embedded_max_px: Optional[int] = None,
) -> Dict[str, Any]:
    """Score scan blur, contrast, and effective DPI for triage warnings."""
    h, w = gray.shape[:2]
    fg_mask = adaptive_foreground_mask(gray)
    tile_vars: List[float] = []
    for r in range(6):
        y0 = (r * h) // 6
        y1 = ((r + 1) * h) // 6
        for c in range(6):
            x0 = (c * w) // 6
            x1 = ((c + 1) * w) // 6
            if y1 <= y0 or x1 <= x0:
                continue
            tile_fg = fg_mask[y0:y1, x0:x1]
            if float(np.mean(tile_fg > 0)) >= 0.005:
                tile_gray = gray[y0:y1, x0:x1]
                tile_vars.append(float(cv2.Laplacian(tile_gray, cv2.CV_64F).var()))

    if tile_vars:
        blur_score = float(np.median(tile_vars))
    else:
        blur_score = float(cv2.Laplacian(gray, cv2.CV_64F).var()) if gray.size > 0 else 0.0

    if gray.size > 0:
        p95 = float(np.percentile(gray, 95))
        p5 = float(np.percentile(gray, 5))
        if p5 > 210.0 and np.any(fg_mask > 0):
            fg_vals = gray[fg_mask > 0]
            contrast_score = max(p95 - p5, p95 - float(np.percentile(fg_vals, 25)))
        else:
            contrast_score = p95 - p5
    else:
        contrast_score = 0.0
    max_px = embedded_max_px if embedded_max_px is not None else max(gray.shape[:2])
    effective_dpi = (
        round((float(max_px) / max(width_pt, height_pt, 1.0)) * 72.0, 1)
        if is_raster_like
        else None
    )

    if not is_raster_like:
        level = "GOOD"
    elif (
        blur_score < 45.0
        or contrast_score < 65.0
        or (effective_dpi is not None and effective_dpi < 110.0)
    ):
        level = "POOR"
    elif blur_score < 90.0 or contrast_score < 110.0:
        level = "FAIR"
    else:
        level = "GOOD"

    warning = (
        "Low scan quality detected (blur/contrast/DPI); verify extracted values carefully."
        if level == "POOR"
        else None
    )
    return {
        "level": level,
        "blurScore": round(blur_score, 2),
        "contrastScore": round(contrast_score, 2),
        "effectiveDpi": effective_dpi,
        "warning": warning,
    }


def detect_cad_frame_and_title_block(gray_upright: np.ndarray) -> Tuple[bool, bool]:
    """Detect outer CAD border frame and bottom-right title-block grid on upright pages."""
    if gray_upright.size == 0:
        return False, False
    h, w = gray_upright.shape[:2]
    fg = adaptive_foreground_mask(gray_upright)

    min_len = max(20, int(min(h, w) * 0.55))
    lines = cv2.HoughLinesP(
        fg,
        rho=1,
        theta=np.pi / 180.0,
        threshold=80,
        minLineLength=min_len,
        maxLineGap=14,
    )
    horiz_edges = 0
    vert_edges = 0
    if lines is not None:
        for line in lines[:, 0, :]:
            x1, y1, x2, y2 = int(line[0]), int(line[1]), int(line[2]), int(line[3])
            dx = abs(x2 - x1)
            dy = abs(y2 - y1)
            ym = 0.5 * (y1 + y2) / max(h, 1)
            xm = 0.5 * (x1 + x2) / max(w, 1)
            if dy <= max(6, int(0.02 * h)) and dx >= min_len and (ym < 0.08 or ym > 0.92):
                horiz_edges += 1
            elif dx <= max(6, int(0.02 * w)) and dy >= min_len and (xm < 0.08 or xm > 0.92):
                vert_edges += 1
    has_cad_frame = horiz_edges >= 1 and vert_edges >= 1

    tb_y0 = int(h * 0.72)
    tb_x0 = int(w * 0.62)
    tb_roi = fg[tb_y0:, tb_x0:]
    has_title_block_grid = False
    if tb_roi.size > 0:
        tb_min_len = max(12, int(0.08 * w))
        tb_lines = cv2.HoughLinesP(
            tb_roi,
            rho=1,
            theta=np.pi / 180.0,
            threshold=40,
            minLineLength=tb_min_len,
            maxLineGap=8,
        )
        tb_h = 0
        tb_v = 0
        if tb_lines is not None:
            for line in tb_lines[:, 0, :]:
                x1, y1, x2, y2 = int(line[0]), int(line[1]), int(line[2]), int(line[3])
                dx = abs(x2 - x1)
                dy = abs(y2 - y1)
                if dy <= 6 and dx >= tb_min_len:
                    tb_h += 1
                elif dx <= 6 and dy >= max(10, int(0.04 * h)):
                    tb_v += 1
        has_title_block_grid = tb_h >= 3 and tb_v >= 2

    return has_cad_frame, has_title_block_grid


def create_rapidocr(
    use_det: bool = True,
    use_cls: bool = False,
    use_rec: bool = True,
) -> Any:
    """Initialize RapidOCR with English PP-OCRv5 mobile recognition (no CJK/Cyrillic misreads)."""
    os.environ.setdefault("OMP_NUM_THREADS", "2")
    import rapidocr as rapidocr_pkg  # type: ignore
    from rapidocr import LangRec, ModelType, OCRVersion, RapidOCR  # type: ignore

    for name in ("RapidOCR", "rapidocr"):
        logging.getLogger(name).setLevel(logging.ERROR)

    models_dir = Path(rapidocr_pkg.__file__).resolve().parent / "models"
    has_en_rec = bool(list(models_dir.glob("*en_PP-OCR*rec*.onnx")))
    allow_download = os.environ.get("ALLOW_MODEL_DOWNLOAD", "").strip() == "1"
    offline_strict = os.environ.get("OFFLINE_STRICT", "true").strip().lower() != "false"
    allow_default_rec = os.environ.get("KONE_OCR_ALLOW_DEFAULT_REC", "").strip() == "1"

    if use_rec and not has_en_rec and not allow_download:
        if allow_default_rec:
            logging.getLogger("kone.ocr").warning(
                "RapidOCR English rec model not cached; falling back to default rec model (KONE_OCR_ALLOW_DEFAULT_REC=1)."
            )
            return RapidOCR(
                params={
                    "Global.use_det": use_det,
                    "Global.use_cls": use_cls,
                    "Global.use_rec": use_rec,
                    "Global.log_level": "error",
                }
            )
        if offline_strict:
            raise RuntimeError(
                "RapidOCR English model not cached. Run 'npm run setup' once while online."
            )

    return RapidOCR(
        params={
            "Global.use_det": use_det,
            "Global.use_cls": use_cls,
            "Global.use_rec": use_rec,
            "Global.log_level": "error",
            "Rec.lang_type": LangRec.EN,
            "Rec.ocr_version": OCRVersion.PPOCRV5,
            "Rec.model_type": ModelType.MOBILE,
        }
    )
