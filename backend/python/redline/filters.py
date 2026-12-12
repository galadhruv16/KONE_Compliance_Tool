import math
import re
from typing import Any, List, Optional, Tuple

import cv2
import numpy as np


GENERIC_APPROVAL_ZONE_KEYWORDS = (
    "SIGNATURE/STAMP",
    "LAYOUT APPROVED",
    "APPROVED BY",
    "CHECKED BY",
    "REVIEWED BY",
    "DESIGNED BY",
    "DRAWN BY",
    "SIGNATURE",
    "FOR APPROVAL",
    "APPROVED FOR",
    "IS THE PROPERTY",
    "PERMISSION IN WRITING",
    "COPYRIGHT",
    "DESIGN CONSULTANT",
    "PROJECT MANAGER",
    "CONSULTANT",
)

_ENG_SAFETY_GUARD_PAT = re.compile(
    r"\b(NOTE|NOLE|REFER|APPLICABLE|TRAP\s*DOOR|FINISH|COP|LOP|LCS|HLI|LCI|FRD|WALL|FLOOR|HOOK|BEAM|SHAFT|PIT|HEADROOM|REACTION|MACHINE|DOOR|CAR|CHANGE|CANCEL|REMOVE|PROVIDE|ONLY\s+FOR|KEEP|ADD|SHIFT|DELETE|REVISED|INCREASE|DECREASE|ROSE\s*GOLD|SILVER|BRONZE|MM|KG|M/S|ST\d+|HR\d+|PP\d+|CL\d+)\b",
    re.IGNORECASE,
)

_STAMP_DATE_PAT = re.compile(
    r"\b\d{1,2}[/\-.]\d{1,2}[/\-.]\d{2,4}\b|\b\d{1,2}\s*(?:OCT|NOV|DEC|JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP)[.\s]*\d{2,4}\b",
    re.IGNORECASE,
)


def compute_location_label(rect_norm: Tuple[float, float, float, float]) -> str:
    """Map normalized box center (cx, cy) onto a human-readable 3x3 sheet grid label."""
    cx = (float(rect_norm[0]) + float(rect_norm[2])) * 0.5
    cy = (float(rect_norm[1]) + float(rect_norm[3])) * 0.5
    v_label = "Upper" if cy < 0.34 else ("Lower" if cy > 0.66 else "Middle")
    h_label = "Left" if cx < 0.34 else ("Right" if cx > 0.66 else "Center")
    return f"{v_label}-{h_label}"


def has_engineering_safety_cue(text: str) -> bool:
    """Return True when text contains engineering specs, dimensions, or action keywords."""
    if not text or not text.strip():
        return False
    return bool(_ENG_SAFETY_GUARD_PAT.search(text))


def is_formal_title_block_zone(rect_norm: Tuple[float, float, float, float]) -> bool:
    """Return True when box center sits inside KONE's lower-right formal title block."""
    cx = (float(rect_norm[0]) + float(rect_norm[2])) * 0.5
    cy = (float(rect_norm[1]) + float(rect_norm[3])) * 0.5
    return cx >= 0.72 and cy >= 0.80


def is_approval_stamp_text(
    ocr_txt: str, rect_norm: Tuple[float, float, float, float]
) -> bool:
    """
    Client-agnostic single-page stamp/signature detector.
    Never suppresses an engineering keyword/dimension/action cue unless inside the formal title block.
    """
    if not ocr_txt or not ocr_txt.strip():
        return False
    upper_txt = ocr_txt.upper()
    in_title_block = is_formal_title_block_zone(rect_norm)
    has_eng = has_engineering_safety_cue(upper_txt)

    if has_eng and not in_title_block:
        return False

    if any(kw in upper_txt for kw in GENERIC_APPROVAL_ZONE_KEYWORDS):
        return True

    cx = (float(rect_norm[0]) + float(rect_norm[2])) * 0.5
    cy = (float(rect_norm[1]) + float(rect_norm[3])) * 0.5
    if (cx >= 0.60 and cy >= 0.14) or in_title_block:
        if _STAMP_DATE_PAT.search(upper_txt) and not has_eng:
            return True

    return False


def has_diagonal_crossout_strokes(
    app_crop: np.ndarray, sl_crop: Optional[np.ndarray] = None
) -> bool:
    """Detect hand-drawn continuous diagonal pen cross-out strokes via HoughLinesP."""
    ch, cw = app_crop.shape[:2]
    y0, y1 = int(ch * 0.12), max(int(ch * 0.88), 1)
    x0, x1 = int(cw * 0.12), max(int(cw * 0.88), 1)
    sub_h, sub_w = y1 - y0, x1 - x0
    if sub_h < 20 or sub_w < 20:
        return False

    sub_app = cv2.cvtColor(app_crop[y0:y1, x0:x1], cv2.COLOR_BGR2GRAY)
    if sl_crop is not None and sl_crop.shape[:2] == app_crop.shape[:2]:
        sub_sl = cv2.cvtColor(sl_crop[y0:y1, x0:x1], cv2.COLOR_BGR2GRAY)
        diff = cv2.subtract(sub_sl, sub_app)
        mask = (diff > 35).astype(np.uint8) * 255
    else:
        mask = (sub_app < 180).astype(np.uint8) * 255

    min_len = max(24, int(min(sub_h, sub_w) * 0.22))
    lines = cv2.HoughLinesP(
        mask,
        1,
        np.pi / 180.0,
        threshold=24,
        minLineLength=min_len,
        maxLineGap=6,
    )
    if lines is None:
        return False

    diag_count = 0
    max_diag_len = 0.0
    for seg in lines[:, 0]:
        lx1, ly1, lx2, ly2 = int(seg[0]), int(seg[1]), int(seg[2]), int(seg[3])
        deg = abs(math.degrees(math.atan2(ly2 - ly1, lx2 - lx1)))
        if (18.0 <= deg <= 72.0) or (108.0 <= deg <= 162.0):
            seg_len = math.hypot(lx2 - lx1, ly2 - ly1)
            diag_count += 1
            if seg_len > max_diag_len:
                max_diag_len = seg_len

    return max_diag_len >= max(34.0, min(sub_h, sub_w) * 0.28) or diag_count >= 2


def isolate_color_ink_for_ocr(crop_bgr: np.ndarray) -> np.ndarray:
    """Mask out neutral black/gray CAD print so OCR reads only colored pen annotations."""
    hsv = cv2.cvtColor(crop_bgr, cv2.COLOR_BGR2HSV)
    s_ch = hsv[:, :, 1]
    v_ch = hsv[:, :, 2]
    ink_mask = (s_ch >= 45) & (v_ch >= 35)
    if int(np.count_nonzero(ink_mask)) < 40:
        return crop_bgr
    ink_u8 = cv2.dilate(
        ink_mask.astype(np.uint8) * 255,
        cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3)),
        iterations=1,
    )
    out = np.full_like(crop_bgr, 255)
    out[ink_u8 > 0] = crop_bgr[ink_u8 > 0]
    return out


def run_ocr_on_crop(
    ocr_engine: Any, crop_bgr: np.ndarray
) -> Tuple[str, float, List[str]]:
    out = ocr_engine(crop_bgr)
    txts = getattr(out, "txts", None)
    scores = getattr(out, "scores", None)
    if not txts:
        return ("", 0.0, [])

    lines = [str(t).strip() for t in txts if str(t).strip()]
    joined = " | ".join(lines)
    if scores:
        valid_scores = [float(s) for s in scores if s is not None]
        avg_conf = sum(valid_scores) / len(valid_scores) if valid_scores else 0.0
    else:
        avg_conf = 0.5
    return (joined, round(avg_conf, 3), lines[:10])
