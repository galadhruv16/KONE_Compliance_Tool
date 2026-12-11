import re
from typing import List

import cv2
import numpy as np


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
    "FL",
    "SH",
    "PH",
    "CH",
    "BB",
    "DD",
    "WW",
    "WD",
    "LL",
    "HH",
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

    cleaned = raw_text.replace("–", "-").replace("—", "-")
    # Repair common OCR character slips in prefixed lift tags (e.g. "T1-P[01" -> "T1-PE01", "T1-PEO6"/"T1-PED3" -> "T1-PE06"/"T1-PE03")
    cleaned = re.sub(r"(?<=[A-Z]\d-)P\[(?=\d)", "PE", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"(?<=[A-Z]\d-PE)[OD](?=\d)", "0", cleaned, flags=re.IGNORECASE)
    found: List[str] = []

    def add_unique(val: str) -> None:
        v = val.strip().upper()
        if not v:
            return
        compact = v.replace("-", "")
        tail = v.split("-")[-1]
        if any(re.match(rf"^{pfx}\d+$", tail) for pfx in ALWAYS_NON_LIFT_PREFIXES):
            return
        if not from_equipment_field and (compact in NON_LIFT_TOKENS or v in NON_LIFT_TOKENS):
            return
        if re.match(r"^(M|P)\d{5,}$", compact):
            return
        if re.match(r"^T\d{6,}$", compact):
            return
        if re.match(r"^[A-Z]-\d+$", v):
            return
        if v not in found:
            found.append(v)

    # 1. Explicit ranges like TE1 to TE6, PE01-PE06, TB-GL5~GL8
    range_pat = re.compile(
        r"\b([A-Z]{1,3}\d{0,2}-)?([A-Z]{1,4})(\d{1,3})\s*(?:to|~|-|/)\s*(?:\1)?([A-Z]{1,4})?(\d{1,3})\b",
        re.IGNORECASE,
    )
    for m in range_pat.finditer(cleaned):
        tower_prefix = (m.group(1) or "").upper()
        alpha_left = (m.group(2) or "").upper()
        num_left_str = m.group(3)
        alpha_right = (m.group(4) or alpha_left).upper()
        num_right_str = m.group(5)
        if alpha_left != alpha_right:
            continue
        if alpha_left in {"G", "A", "B", "I", "R", "FL", "FFL", "REV", "SH", "PH", "CH", "PG", "RM", "RP", "PT", "PC", "EN", "DN", "CN", "ON", "ED", "RM"}:
            continue
        start_n = int(num_left_str)
        end_n = int(num_right_str)
        if 1 <= (end_n - start_n) <= 24:
            pad_len = max(len(num_left_str), len(num_right_str))
            for n in range(start_n, end_n + 1):
                add_unique(f"{tower_prefix}{alpha_left}{str(n).zfill(pad_len)}")

    # 2. Individual elevator tags (e.g., PL01, FE01, T3-PE04, TB-GL5, SHL01, GL7, TE2)
    single_pat = re.compile(
        r"\b(?:[A-Z]{1,3}\d{0,2}-)?(?:[A-Z]{2,4}0?\d{1,2}|[AC]\d{1,2})\b",
        re.IGNORECASE,
    )
    for m in single_pat.finditer(cleaned):
        tok = m.group(0).upper()
        if any(
            bad in tok
            for bad in (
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
                "KDM",
                "NMX",
                "KCE",
                "FRD",
                "HLI",
                "GIS",
            )
        ):
            continue
        if re.match(r"^(?:[A-Z0-9]+-)?(?:FL|DR|PG|PP|UN|NO|TO|OF|PT|PW|OL|OB|T8|T11|CY)\d+", tok):
            continue
        add_unique(tok)

    # De-duplicate bare suffix token (e.g. "GL8") if prefixed token ("TB-GL8") is already present
    prefixed_suffixes = {item.split("-", 1)[1] for item in found if "-" in item}
    deduped = [item for item in found if "-" in item or item not in prefixed_suffixes]
    return deduped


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
