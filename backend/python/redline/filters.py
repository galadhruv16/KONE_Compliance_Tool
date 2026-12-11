import difflib
import math
import re
from typing import Any, Dict, List, Optional, Set, Tuple

import cv2
import fitz  # PyMuPDF
import numpy as np


STAMP_OR_GRID_KEYWORDS = (
    "LODHA",
    "DMS",
    "L&T",
    "LARSEN",
    "TOUBRO",
    "TOUB",
    "TOBRR",
    "BROLIM",
    "CONSTRUCTION-MUMBAI",
    "IS THE PROPERTY",
    "PERMISSION IN WRITING",
    "SIGNATURE/STAMP",
    "LAYOUT APPROVED",
    "CHECKED BY",
    "APPROVED BY",
    "DESIGNED BY",
    "REVIEWED BY",
    "KONE CORPORATION",
    "ECOFIRST",
    "ECOTIRST",
    "RAMLDULE",
    "RAHUL",
    "DUBEY",
    "GODREJ",
    "CA NIL",
    "DESIGN CONSULTANT",
)

_ENG_KEYWORD_PAT = re.compile(
    r"\b(FINISH|FLOOR|DOOR|WALL|COP|ROSE\s*GOLD|SILVER|BRONZE|TRAP\s*DOOR|ONLY\s*FOR|NOTE|NOLE|REFER|APPLICABLE|HOOK|BEAM|SHAFT|PIT|HEADROOM|REACTION|MACHINE|CANCEL|KEEP|REMOVE|CHANGE)\b"
)
_STAMP_DATE_PAT = re.compile(
    r"\b\d{1,2}[/\-.]\d{1,2}[/\-.]\d{2,4}\b|\b\d{1,2}\s*(?:OCT|NOV|DEC|JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP)[.\s]*\d{2,4}\b"
)


def is_approval_stamp_text(
    ocr_txt: str, rect_norm: Tuple[float, float, float, float]
) -> bool:
    upper_txt = ocr_txt.upper()
    if any(kw in upper_txt for kw in STAMP_OR_GRID_KEYWORDS):
        return True
    has_eng = bool(_ENG_KEYWORD_PAT.search(upper_txt))
    if rect_norm[0] >= 0.60 and rect_norm[1] >= 0.14:
        if _STAMP_DATE_PAT.search(upper_txt) and not has_eng:
            return True
    if not has_eng and re.search(
        r"\bFOR\s+SITE\b|SITEM[A-Z]{2,}|MORSITE|\bECO[A-Z]{2,6}T\b|\bRA[A-Z]{1,3}\s*DUL[A-Z]?\b",
        upper_txt,
    ):
        return True
    return False


def extract_sl_page_word_set(
    sl_doc: Optional[fitz.Document],
    sl_pno: Optional[int],
    sl_bgr: Optional[np.ndarray],
    ocr_engine: Any,
    sl_word_cache: Dict[int, Tuple[Set[str], str]],
) -> Tuple[Set[str], str]:
    if not sl_pno or sl_bgr is None:
        return (set(), "")
    if sl_pno in sl_word_cache:
        return sl_word_cache[sl_pno]

    chunks: List[str] = []
    native_count = 0
    if sl_doc is not None and 1 <= sl_pno <= len(sl_doc):
        native_words = sl_doc[sl_pno - 1].get_text("words")
        native_count = len(native_words)
        if native_count > 0:
            chunks.extend(str(w[4]).strip() for w in native_words if str(w[4]).strip())

    if native_count < 25:
        out = ocr_engine(sl_bgr)
        txts = getattr(out, "txts", None) or []
        chunks.extend(str(t).strip() for t in txts if str(t).strip())

    joined = " ".join(chunks).upper()
    word_set = set(re.findall(r"[A-Z0-9]{2,}", joined))
    sl_word_cache[sl_pno] = (word_set, joined)
    return sl_word_cache[sl_pno]


def has_diagonal_crossout_strokes(
    app_crop: np.ndarray, sl_crop: Optional[np.ndarray]
) -> bool:
    """Detect hand-drawn continuous diagonal pen cross-out strokes via HoughLinesP."""
    ch, cw = app_crop.shape[:2]
    y0, y1 = int(ch * 0.15), max(int(ch * 0.85), 1)
    x0, x1 = int(cw * 0.15), max(int(cw * 0.85), 1)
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

    min_len = max(26, int(min(sub_h, sub_w) * 0.22))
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


def is_shifted_cad_noise(
    ocr_txt: str,
    sl_words: Set[str],
    sl_full: str,
    app_crop: np.ndarray,
    sl_crop: Optional[np.ndarray],
) -> Tuple[bool, str]:
    """Filter relocated clean CAD blocks/ticks that moved >28px without genuine markup."""
    stripped = ocr_txt.strip()
    upper = stripped.upper()
    has_diag = has_diagonal_crossout_strokes(app_crop, sl_crop)

    if len(stripped) < 3:
        if has_diag:
            return (False, "")
        return (True, "Shifted CAD geometry without text or cross-out strokes")

    if re.search(r"(?:DESCRIPTION\s+)?OF\s+ITEMS?\b", upper) and not re.search(
        r"\b(TO KEEP|CHANGE TO|ONLY FOR|DELETE|REMOVE|ADD )\b", upper
    ):
        return (True, "Relocated Description of Items table block (covered in Spec Diff)")

    if re.fullmatch(
        r"TOWER\s*\d+(?:\s+SIMILAR\s+TO\s+TOWER\s*\d+\s+LIFT\.?)?", stripped.upper()
    ):
        return (True, f"Repeated tower caption ({stripped[:45]})")

    if (
        len(stripped) <= 6
        and re.fullmatch(r"(?:LCS|HLI|FRD|COP|LOP)V?", stripped.upper())
    ):
        return (True, f"Fixture label verification checkmark only ({stripped})")

    has_redline_action = bool(
        re.search(
            r"\b(TO KEEP|CHANGE TO|ONLY FOR|DELETE|REMOVE|CANCEL|NOT APPLICABLE|REFER NOTE|REVISED|PROVIDE|SHIFT|ADD )\b",
            upper,
        )
    )
    if not has_diag:
        if re.search(r"\bKEY\s*PLAN\b", upper) and len(upper) <= 120:
            return (True, f"Shifted KEY PLAN legend ({stripped[:45]})")
        if not has_redline_action:
            if re.search(
                r"ELECTRICAL\s+SCHEMATIC|POWER\s+CABLE.*RESPECT|CABLE\s+TYPES\s+MAY\s+BE|SHAFT\s+LIGHTING.*CAR\s+LIGHTING",
                upper,
            ):
                return (True, f"Shifted ELECTRICAL SCHEMATIC block ({stripped[:45]})")
            if re.search(
                r"MAX[IL]?MUM\s+REACTION\s+L|GUIDE\s+RAIL\s+FORCE|DIMENSIONS\s+FOR\s+THE\s+OPENINGS",
                upper,
            ):
                return (True, f"Shifted Reaction/Openings table ({stripped[:45]})")
            if re.fullmatch(r"[A-Z0-9,\-\s]+SIMILAR\s+TO\s+[A-Z0-9,\-\s]+", upper):
                return (True, f"Printed Similar-To caption ({stripped[:45]})")
            if re.search(
                r"M[AO]CH[IL]NE\s+R[O0]{1,2}M\s+TO\s+BE\s+AIR|ACC[EO]S{1,2}\s+DOOR\s+REQUIREM|ACOMM\s+DOOR|P[IL]T\s+M[AO][IL]NT[EA]N[AO]NCE\s+PL[AO]TFORM|PR\s+MAINLENONCE|REFUGE\s+SPACE\s+(?:IN\s+PIT|ON\s+CAR)|HEADROOM\s*[&:]\s*PIT|CLAUSE\s*\(EN|V[IL]?EW\s+FROM\s+LAND[IL]?NG|STRUCTUR[AO]L\.?\s*OPE[NH]|MAIN\s+TECHNICAL\s+SPECIFICATION|CAR\s+AND\s+SHAFT\s+PLAN|PLUMBING\s+AND\s+GUIDES|LOP\s+[AO]ND\s+H[LU][IL]?\s+HOLE\s+PROV|WELL\s+VENT[IL]?L?ATION|MINIMUM\s+CONCRETE\s+THICKNESS|LEGEND:.*SERVED\s+FLOOR|VERSION\s*\|\s*D[AO]TE|DESIGNED\s+BY|CHECKED\s+BY|ST[EA]{2}L\s+B[EA][AO]M\s*\|\s*BY\s+K[O0][MN]E|F[IR]{1,2}E[IW][NH]?'?S.*L[IF]?T\s+S[WM][IL]?T?CH|TREW'?S\s*\|\s*LFT\s+SWICH",
                upper,
            ):
                return (True, f"Shifted standard CAD note/view ({stripped[:45]})")

    alpha_words = [
        w for w in re.findall(r"[A-Z]{3,}", upper) if len(set(w)) > 1
    ]
    if not alpha_words:
        return (True, f"Shifted CAD dimension fragment ({stripped[:40]})")

    if not sl_words:
        return (False, "")

    matched = 0
    for w in alpha_words:
        w_norm = re.sub(r"C0P", "COP", re.sub(r"\bPED", "PE", w))
        if (
            w in sl_words
            or w_norm in sl_words
            or (len(w) >= 4 and w in sl_full)
            or (w.endswith("V") and w[:-1] in sl_words)
            or (
                len(alpha_words) >= 8
                and len(w) >= 5
                and any(
                    sw.startswith(w[:4]) and abs(len(sw) - len(w)) <= 2
                    for sw in sl_words
                )
            )
            or (
                len(w) >= 4
                and any(
                    abs(len(sw) - len(w_norm)) <= 2
                    and difflib.SequenceMatcher(None, w_norm, sw).ratio() >= 0.78
                    for sw in sl_words
                )
            )
        ):
            matched += 1

    ratio = matched / float(len(alpha_words))
    if not has_diag and not has_redline_action:
        if (
            (len(alpha_words) <= 3 and matched == len(alpha_words))
            or (len(alpha_words) >= 10 and ratio >= 0.58)
            or (len(alpha_words) >= 4 and ratio >= 0.68)
        ):
            return (True, f"Relocated SL CAD block ({stripped[:45]})")
    elif (
        (len(alpha_words) <= 3 and matched == len(alpha_words))
        or (len(alpha_words) >= 8 and ratio >= 0.72)
        or (len(alpha_words) > 3 and ratio >= 0.82)
    ):
        return (True, f"Relocated SL CAD block ({stripped[:45]})")

    return (False, "")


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
