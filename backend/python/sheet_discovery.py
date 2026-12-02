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

from pdf_utils import deskew_bgr, rotate_bgr_clockwise

# Silence noisy info logs before importing/instantiating RapidOCR so stdout stays pure JSON
logging.getLogger("RapidOCR").setLevel(logging.ERROR)
from rapidocr import RapidOCR  # noqa: E402


MAX_TB_OCR_WIDTH = 880
MAX_TOP_OCR_WIDTH = 980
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
    found: List[str] = []

    def add_unique(val: str) -> None:
        v = val.strip().upper()
        if not v:
            return
        compact = v.replace("-", "")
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
        if alpha_left in {"G", "A", "B", "I", "R", "FL", "FFL", "REV", "SH", "PH", "CH", "PG"}:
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

    fallback_code = re.search(r"\b([GABI]-\d{1,2})\b", text_joined, re.IGNORECASE)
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
    fc_signals = 0
    for pat in (
        r"fl[o0][oe]r\s*m[ao]rk",
        r"fl[o0][oe]r\s*d[il]s",
        r"served\s*side",
        r"serv[il]ce\s*[a-c\b]",
        r"land[il]ng\s*call",
        r"\bhli\b",
        r"\blcs\b",
    ):
        if re.search(pat, top_lower) or re.search(pat, body_lower):
            fc_signals += 1

    if has_fc_title or (
        fc_signals >= 2
        and ("layout for builder" in tb_lower or (sheet_code or "").startswith("B-"))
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

    if "general" in tb_lower:
        reasons.append("Matched General sheet header")
        return "G_SHEET", 0.78, reasons

    reasons.append("Sheet type could not be verified with high confidence")
    return "UNKNOWN_NEEDS_REVIEW", 0.45, reasons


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
                r"\b([A-Z0-9-]{2,12})\s+(?:is\s+)?similar(?:\s+elevator)?\s+(?:of|to)\s+([A-Z0-9-]{2,12})\b",
                line,
                re.IGNORECASE,
            )
            primary = m_pair.group(2).upper() if m_pair else (lifts[-1] if lifts else None)
            add_rule("SIMILAR_TO", line, primary=primary)
        elif "typical" in low:
            add_rule("TYPICAL_FOR", line)

        if any(
            kw in low
            for kw in (
                "except",
                "only for",
                "keep",
                "remove",
                "refer comment",
                "comments as per",
                "not applicable",
            )
        ):
            if line[:160] not in exceptions and len(line) >= 6:
                exceptions.append(line[:160])

    return rules, exceptions


def extract_equipment_and_towers(
    title_block_lines: List[str],
    all_lines: List[str],
    similar_rules: List[Dict[str, Any]],
    fallback_filename: str = "",
) -> Tuple[Optional[str], List[str], List[str]]:
    equipment_raw: Optional[str] = None
    tower_tags: List[str] = []

    # 1. Locate line right after "Equipment number(s)" / "Equipment Number" / OCR variants
    def scan_equipment_lines(lines_src: List[str]) -> Optional[str]:
        for idx, line in enumerate(lines_src):
            if re.search(r"equ[iprnuae]*m[ae]nt\s*number", line, re.IGNORECASE):
                window = lines_src[idx : min(len(lines_src), idx + 7)]
                candidates: List[str] = []
                # Also check inline after "Equipment Number:" on same line
                inline_after = re.split(r"equ[iprnuae]*m[ae]nt\s*number(?:\(s\))?\s*[:|-]*", line, flags=re.IGNORECASE)
                if len(inline_after) > 1 and inline_after[1].strip():
                    for tok in re.split(r"[,;/|\s]+", inline_after[1].strip()):
                        if re.fullmatch(r"(?:[A-Z]{1,3}\d{0,2}-)?(?:[A-Z]{1,4}\d{1,2})", tok, re.IGNORECASE):
                            candidates.append(tok.upper())
                for cand in window[1:]:
                    clow = cand.lower()
                    if any(stop in clow for stop in ("fl ref", "fl ret", "drg", "drawing", "issue", "page", "all the items", "rated")):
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

    # Extract lift IDs strictly from equipment_raw + similar_rules first to avoid stray dimension/part tags
    lifts = expand_lift_token_or_range(equipment_raw or "", from_equipment_field=True)
    for rule in similar_rules:
        for lid in rule.get("coveredLiftIds") or []:
            if lid not in lifts:
                lifts.append(lid)

    if not lifts and fallback_filename:
        lifts = expand_lift_token_or_range(fallback_filename)

    # Derive clean tower prefixes only from confirmed lift prefixes like T3-FE01 or TB-GL5
    for lid in lifts:
        if "-" in lid:
            prefix = lid.split("-", 1)[0]
            if prefix not in tower_tags:
                tower_tags.append(prefix)

    return equipment_raw, tower_tags, lifts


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

            def run_rapidocr_regions() -> Tuple[List[str], List[str]]:
                engine = get_ocr()
                bgr_norm = render_normalized_page_bgr(page, rot_deg, skew_deg)
                tb_corner_crop = crop_norm_box(bgr_norm, (0.79, 0.87, 0.99, 0.99), MAX_TB_OCR_WIDTH)
                tb_res = ocr_crop(engine, tb_corner_crop) + ([native_text] if native_text else [])
                tb_joined_preview = "\n".join(tb_res).lower()
                if "drawing title" not in tb_joined_preview and "equipment" not in tb_joined_preview:
                    tb_mid_crop = crop_norm_box(bgr_norm, (0.48, 0.84, 0.83, 0.99), MAX_TB_OCR_WIDTH)
                    tb_res = ocr_crop(engine, tb_mid_crop) + tb_res
                top_crop = crop_norm_box(bgr_norm, (0.03, 0.02, 0.96, 0.17), MAX_TOP_OCR_WIDTH)
                top_res = ocr_crop(engine, top_crop)
                return tb_res, top_res

            if use_native_only:
                tb_lines = title_annot_lines if title_annot_lines else annot_lines
                top_lines = top_annot_lines if top_annot_lines else annot_lines[:35]
                body_lines = annot_lines
                source_method = "NATIVE_AND_SHX"
                reasons.append("Extracted directly from embedded AutoCAD SHX text annotations")
            else:
                tb_lines, top_lines = run_rapidocr_regions()
                body_lines = annot_lines
                source_method = "HYBRID" if (native_text or annot_lines) else "RAPIDOCR_REGIONS"
                reasons.append("Read normalized title block and top header with RapidOCR")

            all_lines = tb_lines + top_lines + body_lines
            tb_joined = "\n".join(tb_lines)
            top_joined = "\n".join(top_lines)
            all_joined = "\n".join(all_lines)

            drawing_no, sheet_code = extract_drawing_and_sheet_code(tb_joined + "\n" + all_joined)
            sheet_cat, conf, cat_reasons = classify_sheet_category(
                tb_joined, top_joined, "\n".join(body_lines), sheet_code
            )

            # Fallback: if SHX annotations missed the title block (yielding UNKNOWN or no equipment), run RapidOCR regions
            if use_native_only and (sheet_cat == "UNKNOWN_NEEDS_REVIEW" or not drawing_no):
                ocr_tb, ocr_top = run_rapidocr_regions()
                tb_lines = ocr_tb + tb_lines
                top_lines = ocr_top + top_lines
                all_lines = tb_lines + top_lines + body_lines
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

            similar_rules, exceptions = extract_similar_to_and_exceptions(all_joined)
            equipment_raw, tower_tags, elevator_ids = extract_equipment_and_towers(
                tb_lines, all_lines, similar_rules, source_filename
            )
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
