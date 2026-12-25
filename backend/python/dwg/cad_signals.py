from __future__ import annotations

import math
import re
from typing import Any, Dict, List, Optional, Sequence, Tuple

from dwg.extractors import _atom_rect, _clamp01, _compute_location_label, _parse_dim_pairs
from dwg.flattener import FlattenedDwgSheet


_TOLERANCE_OR_FORMULA_RE = re.compile(
    r"(\b(?:TH|SH|PH|CH|WW|WD|BB|DD|LL|HH|LR|HR|DBG)\s*[/+\-*]\s*(?:\d+|TH|SH|PH|CH)|"
    r"^\s*[+-]\d+(?:\.\d+)?\s*$|"
    r"^\s*[+-]\d+(?:\.\d+)?\s*/\s*[+-]\d+(?:\.\d+)?\s*$)",
    re.IGNORECASE,
)

_PURE_NUM_RE = re.compile(
    r"^\s*(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)(?:\.(\d+))?\s*(?:mm)?\s*$",
    re.IGNORECASE,
)
_LEADING_NUM_RE = re.compile(
    r"^\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?\b", re.IGNORECASE
)
_NON_NUMERIC_LABEL_RE = re.compile(
    r"^\s*\(?\s*(?:EQ\.?|VARIES|NTS|TBD)\s*\)?\s*$", re.IGNORECASE
)
_PURE_DIM_NOTE_RE = re.compile(
    r"^\s*\d[\d,.\s]*(?:mm|m|kg|kN)?\s*(?:SH|PH|CH|E|HT|BB|DD|WW|WD|LL|HH|LR|HR|DBG|TRAVEL)?\s*$",
    re.IGNORECASE,
)
_CODE_DIM_NOTE_RE = re.compile(
    r"^\s*(?:WW|WD|BB|DD|D0|D1|DBG|LL|HH|LR|HR|CH|CL|PH|SH|HT|E|TRAVEL(?:\s+HEIGHT)?)"
    r"\s*[:=]?\s*\d[\d,.\s]*(?:mm|m|kg|kN)?\s*$",
    re.IGNORECASE,
)
_ABBREV_DEF_NOTE_RE = re.compile(
    r"^\s*(?:WW|WD|BB|DD|D0|D1|DBG|LL|HH|LR|HR|CH|CL|PH|SH|H|COP|LOP|LCS|HLI|KDS|"
    r"FFL|SSL|OC|MR|MRL|E|HT|TH|TRAVEL)\s*[-–:=]\s*"
    r"(?:SHAFT|CAR|DOOR|DISTANCE|CENTRE|CENTER|PIT|HEADROOM|TRAVEL|"
    r"OPERATING\s+PANEL|LANDING\s+CALL|HALL\s+LANTERN|FINISHED\s+FLOOR|"
    r"STRUCTURAL\s+SLAB|MACHINE\s+ROOM|OVERHEAD|WIDTH|DEPTH|HEIGHT|CLEAR)\b",
    re.IGNORECASE,
)
_NOISE_NOTE_RE = re.compile(
    r"(?:\babbreviations\b|\bscale\s*1\s*:|\bffl\b|\bcl\s+door\b|©|\bcopyright\b|"
    r"\ball\s+rights\s+reserved\b|\bkone\s+corporation\b|\bproprietary\b)",
    re.IGNORECASE,
)
_NOTE_SOURCES = frozenset({"TEXT", "MTEXT", "MLEADER"})


def _strip_mtext_wrappers(text: str) -> str:
    """Strip benign MTEXT alignment/style wrappers while preserving override text."""
    cleaned = str(text or "")
    cleaned = re.sub(r"\\S[^;]*;", "", cleaned)
    cleaned = re.sub(r"\\[A-Za-z][^;\r\n{}\\]*;", "", cleaned)
    cleaned = re.sub(r"\\P", " ", cleaned)
    cleaned = re.sub(r"\\[LlOoKk~]", " ", cleaned)
    cleaned = cleaned.replace("{", "").replace("}", "")
    return re.sub(r"\s+", " ", cleaned).strip()


def _parse_override_value_and_code(
    display_text: str,
    raw_text: str,
) -> Tuple[Optional[float], Optional[str]]:
    candidates = (
        display_text,
        _strip_mtext_wrappers(raw_text),
    )
    for candidate in candidates:
        text = _strip_mtext_wrappers(candidate or "").strip()
        if not text:
            continue
        if _NON_NUMERIC_LABEL_RE.match(text):
            continue
        pairs = _parse_dim_pairs(text)
        if pairs:
            code, val = pairs[0]
            return (val, code)
        clean_num = text.replace(",", "")
        m_num = _PURE_NUM_RE.match(clean_num)
        if m_num:
            try:
                whole = m_num.group(1).replace(",", "")
                frac = m_num.group(2)
                return (float(f"{whole}.{frac}" if frac else whole), None)
            except ValueError:
                continue
        m_lead = _LEADING_NUM_RE.match(text)
        if m_lead:
            try:
                whole = m_lead.group(1).replace(",", "")
                frac = m_lead.group(2)
                return (float(f"{whole}.{frac}" if frac else whole), None)
            except ValueError:
                continue
    return (None, None)


def _insunits_scale_to_mm(sheet: FlattenedDwgSheet, measured: float) -> float:
    """Best-effort $INSUNITS scaling only when geometry is clearly in cm/m rather than mm."""
    units = getattr(sheet, "insunits", None)
    magnitude = abs(float(measured))
    if not math.isfinite(magnitude) or magnitude <= 0.0:
        return 1.0
    if units == 5 and magnitude < 2000.0:
        return 10.0
    if units == 6 and magnitude < 100.0:
        return 1000.0
    return 1.0


def detect_dimension_overrides(
    sheet: FlattenedDwgSheet,
    slot: str,
    page_number: int,
    sheet_code: Optional[str],
) -> List[Dict[str, Any]]:
    """Detect manual DIMENSION text overrides that materially disagree with measured geometry."""
    signals: List[Dict[str, Any]] = []
    slot_key = "sl" if slot in ("sl", "slDwg", "slPdf") else "approved"

    for idx, dim in enumerate(sheet.dimensions):
        raw = (dim.raw_text or "").strip()
        if not raw or "<>" in raw or dim.measured_value is None:
            continue
        if _TOLERANCE_OR_FORMULA_RE.search(raw):
            continue

        displayed_val, dim_code = _parse_override_value_and_code(dim.display_text, raw)
        if displayed_val is None:
            continue

        measured = float(dim.measured_value)
        if abs(displayed_val - measured) <= max(2.0, 0.005 * abs(measured)):
            continue
        scale = _insunits_scale_to_mm(sheet, measured)
        if scale != 1.0:
            scaled_measured = measured * scale
            if abs(displayed_val - scaled_measured) <= max(2.0, 0.005 * abs(scaled_measured)):
                continue
            if abs(displayed_val - scaled_measured) < abs(displayed_val - measured):
                measured = scaled_measured

        pad = 0.018
        rect = [
            round(_clamp01(dim.nx - pad), 4),
            round(_clamp01(dim.ny - pad), 4),
            round(_clamp01(dim.nx + pad), 4),
            round(_clamp01(dim.ny + pad), 4),
        ]
        signals.append(
            {
                "signalId": f"dim_ovr_{slot_key}_p{page_number}_{idx}",
                "slot": slot_key,
                "pageNumber": int(page_number),
                "sheetCode": sheet_code,
                "rawText": raw,
                "displayedValue": round(float(displayed_val), 2),
                "measuredValue": round(measured, 2),
                "deltaMm": round(float(displayed_val) - measured, 1),
                "dimCode": dim_code,
                "rectNorm": rect,
                "layer": str(dim.layer or "0"),
            }
        )

    return signals


def extract_revcloud_signals(
    sheet: FlattenedDwgSheet,
    slot: str,
    page_number: int,
    sheet_code: Optional[str],
) -> List[Dict[str, Any]]:
    """Extract CAD REVCLOUD polylines along with enclosed visible in-frame texts."""
    signals: List[Dict[str, Any]] = []
    slot_key = "sl" if slot in ("sl", "slDwg", "slPdf") else "approved"
    in_frame = [a for a in sheet.text_atoms if a.in_frame and not a.occluded_by_wipeout and a.text.strip()]

    for idx, rc in enumerate(sheet.revclouds):
        x0, y0, x1, y1 = rc.rect_norm
        rect = (
            round(_clamp01(min(x0, x1)), 4),
            round(_clamp01(min(y0, y1)), 4),
            round(_clamp01(max(x0, x1)), 4),
            round(_clamp01(max(y0, y1)), 4),
        )
        ex0 = rect[0] - 0.02
        ey0 = rect[1] - 0.02
        ex1 = rect[2] + 0.02
        ey1 = rect[3] + 0.02

        enclosed: List[str] = []
        seen: set[str] = set()
        for atom in in_frame:
            if ex0 <= atom.nx <= ex1 and ey0 <= atom.ny <= ey1:
                cleaned = " ".join(atom.text.split()).strip()
                if cleaned and cleaned not in seen:
                    seen.add(cleaned)
                    enclosed.append(cleaned)

        signals.append(
            {
                "signalId": f"revcloud_{slot_key}_p{page_number}_{idx}",
                "slot": slot_key,
                "pageNumber": int(page_number),
                "sheetCode": sheet_code,
                "rectNorm": list(rect),
                "locationLabel": _compute_location_label(rect),
                "enclosedTexts": enclosed,
                "layer": str(rc.layer or "0"),
            }
        )

    return signals


def extract_free_text_notes(
    sheet: FlattenedDwgSheet,
    excluded_rects: Sequence[Tuple[float, float, float, float]],
) -> List[Dict[str, Any]]:
    """Extract non-boilerplate in-frame engineering notes outside title block and tables."""
    notes: List[Dict[str, Any]] = []
    seen_texts: set[str] = set()

    for atom in sheet.text_atoms:
        if not atom.in_frame or atom.occluded_by_wipeout:
            continue
        if atom.source not in _NOTE_SOURCES:
            continue
        # Exclude title-block zone (bottom-right).
        if atom.nx >= 0.65 and atom.ny >= 0.62:
            continue
        if any(
            x0 <= atom.nx <= x1 and y0 <= atom.ny <= y1
            for x0, y0, x1, y1 in excluded_rects
        ):
            continue

        cleaned = " ".join(atom.text.split()).strip()
        if len(cleaned) < 8:
            continue
        if len(re.findall(r"[A-Za-z]", cleaned)) < 2:
            continue
        if _PURE_DIM_NOTE_RE.match(cleaned):
            continue
        if _CODE_DIM_NOTE_RE.match(cleaned):
            continue
        if _ABBREV_DEF_NOTE_RE.match(cleaned):
            continue
        if _NOISE_NOTE_RE.search(cleaned):
            continue
        if cleaned in seen_texts:
            continue
        seen_texts.add(cleaned)

        notes.append(
            {
                "text": cleaned,
                "rectNorm": list(_atom_rect(atom)),
                "layer": str(atom.layer or "0"),
            }
        )

    return notes
