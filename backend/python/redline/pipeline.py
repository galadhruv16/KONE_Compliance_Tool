import logging
import os
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

os.environ.setdefault("OMP_NUM_THREADS", "2")

import fitz  # PyMuPDF  # noqa: E402
import numpy as np  # noqa: E402

logging.getLogger("RapidOCR").setLevel(logging.ERROR)
from rapidocr import RapidOCR  # noqa: E402

from redline.alignment import (
    evaluate_aligned_residual,
    prepare_sl_match_surfaces,
    save_padded_crop_pair,
)
from redline.detectors import (
    build_noise_mask_and_log,
    detect_black_crossout_diffs,
    detect_color_ink_regions,
    render_upright_bgr,
)
from redline.filters import (
    extract_sl_page_word_set,
    is_approval_stamp_text,
    is_shifted_cad_noise,
    isolate_color_ink_for_ocr,
    run_ocr_on_crop,
)


def _sanitize_pair_id(pair_id: Any) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", str(pair_id or "pair")).strip("_")
    return cleaned or "pair"


def hunt_redlines_for_project(payload: Dict[str, Any]) -> Dict[str, Any]:
    sl_pdf_path = str(payload.get("slPdfPath") or "")
    app_pdf_path = str(payload.get("approvedPdfPath") or "")
    crops_dir = Path(str(payload["cropsDir"]))
    crops_dir.mkdir(parents=True, exist_ok=True)
    pairs = payload.get("pairs") or []

    ocr_engine: Optional[RapidOCR] = None

    def get_ocr() -> RapidOCR:
        nonlocal ocr_engine
        if ocr_engine is None:
            ocr_engine = RapidOCR(params={"Global.use_cls": False, "Global.log_level": "error"})
        return ocr_engine

    sl_doc: Optional[fitz.Document] = None
    app_doc: Optional[fitz.Document] = None

    candidates: List[Dict[str, Any]] = []
    filtered_noise: List[Dict[str, Any]] = []
    scanned_app_pages: Set[int] = set()
    scanned_pair_keys: Set[Tuple[Optional[int], int]] = set()
    sl_cache: Dict[int, np.ndarray] = {}
    app_cache: Dict[int, np.ndarray] = {}
    app_scan_cache: Dict[int, Tuple[np.ndarray, List[Tuple[int, int, int, int, str]]]] = {}
    sl_word_cache: Dict[int, Tuple[Set[str], str]] = {}
    sl_surf_cache: Dict[int, Tuple[np.ndarray, np.ndarray, np.ndarray]] = {}

    try:
        sl_doc = fitz.open(sl_pdf_path) if sl_pdf_path else None
        app_doc = fitz.open(app_pdf_path) if app_pdf_path else None

        finding_seq = 1
        for pair in pairs:
            app_cfg = pair.get("approvedPage")
            if not app_cfg or not app_doc:
                continue
            app_pno = int(app_cfg["pageNumber"])
            if app_pno < 1 or app_pno > len(app_doc):
                continue

            sl_cfg = pair.get("slPage")
            sl_pno = int(sl_cfg["pageNumber"]) if sl_cfg else None
            pair_key = (sl_pno, app_pno)
            if pair_key in scanned_pair_keys:
                continue
            scanned_pair_keys.add(pair_key)

            if app_pno not in app_cache:
                app_cache[app_pno] = render_upright_bgr(
                    app_doc[app_pno - 1],
                    int(app_cfg.get("rotationDeg") or 0),
                    float(app_cfg.get("skewDeg") or 0.0),
                )
            app_bgr = app_cache[app_pno]

            sl_bgr: Optional[np.ndarray] = None
            if sl_pno and sl_doc and 1 <= sl_pno <= len(sl_doc):
                if sl_pno not in sl_cache:
                    sl_cache[sl_pno] = render_upright_bgr(
                        sl_doc[sl_pno - 1],
                        int(sl_cfg.get("rotationDeg") or 0),
                        float(sl_cfg.get("skewDeg") or 0.0),
                    )
                sl_bgr = sl_cache[sl_pno]

            if app_pno not in scanned_app_pages:
                scanned_app_pages.add(app_pno)
                noise_mask, page_noise = build_noise_mask_and_log(app_bgr, app_pno)
                filtered_noise.extend(page_noise)
                ink_boxes = detect_color_ink_regions(app_bgr, noise_mask)
                app_scan_cache[app_pno] = (noise_mask, ink_boxes)
                pair_ink_boxes = ink_boxes
            else:
                noise_mask, ink_boxes = app_scan_cache[app_pno]
                pair_ink_boxes = []

            cross_boxes: List[Tuple[int, int, int, int, str]] = []
            if sl_bgr is not None:
                cross_boxes = detect_black_crossout_diffs(
                    app_bgr, sl_bgr, noise_mask, ink_boxes
                )

            all_boxes = [
                ("COLOR_INK_HSV", b) for b in pair_ink_boxes
            ] + [
                ("BLACK_CROSSOUT_DIFF", b) for b in cross_boxes
            ]
            if not all_boxes:
                continue

            engine = get_ocr()
            sl_words, sl_full = extract_sl_page_word_set(
                sl_doc, sl_pno, sl_bgr, engine, sl_word_cache
            )
            sl_surfaces: Optional[Tuple[np.ndarray, np.ndarray, np.ndarray]] = None
            if sl_pno and sl_bgr is not None:
                if sl_pno not in sl_surf_cache:
                    sl_surf_cache[sl_pno] = prepare_sl_match_surfaces(sl_bgr)
                sl_surfaces = sl_surf_cache[sl_pno]

            safe_pair_id = _sanitize_pair_id(pair.get("pairId"))
            for det_kind, box in all_boxes[:25]:
                base_name = f"redline_{safe_pair_id}_p{app_pno}_{finding_seq:03d}"
                rect_norm, sl_rect_norm, app_crop_file, sl_crop_file, app_crop_img, sl_crop_img, match_score = (
                    save_padded_crop_pair(
                        app_bgr,
                        sl_bgr,
                        box[:4],
                        crops_dir,
                        base_name,
                        det_kind=det_kind,
                        sl_surfaces=sl_surfaces,
                        ocr_engine=engine,
                    )
                )
                if det_kind == "COLOR_INK_HSV":
                    ink_only_crop = isolate_color_ink_for_ocr(app_crop_img)
                    ocr_txt, ocr_conf, _ = run_ocr_on_crop(engine, ink_only_crop)
                    if len(ocr_txt.strip()) <= 2:
                        full_app_txt, full_conf, _ = run_ocr_on_crop(engine, app_crop_img)
                        if full_app_txt.strip():
                            ocr_txt = f"{box[4]} mark near: {full_app_txt}"
                            ocr_conf = max(ocr_conf, full_conf)
                else:
                    ocr_txt, ocr_conf, _ = run_ocr_on_crop(engine, app_crop_img)

                if is_approval_stamp_text(ocr_txt, rect_norm):
                    filtered_noise.append(
                        {
                            "sourcePage": app_pno,
                            "category": "APPROVAL_STAMP",
                            "label": ocr_txt[:60] or "Approval stamp text",
                            "rectNorm": list(rect_norm),
                        }
                    )
                    (crops_dir / app_crop_file).unlink(missing_ok=True)
                    if sl_crop_file:
                        (crops_dir / sl_crop_file).unlink(missing_ok=True)
                    continue

                if det_kind == "BLACK_CROSSOUT_DIFF":
                    orig_ocr_txt = ocr_txt
                    orig_is_noise, orig_noise_reason = is_shifted_cad_noise(
                        orig_ocr_txt, sl_words, sl_full, app_crop_img, sl_crop_img
                    )
                    if orig_is_noise:
                        filtered_noise.append(
                            {
                                "sourcePage": app_pno,
                                "category": "SHIFTED_CAD_BLOCK",
                                "label": orig_noise_reason[:80],
                                "rectNorm": list(rect_norm),
                            }
                        )
                        (crops_dir / app_crop_file).unlink(missing_ok=True)
                        if sl_crop_file:
                            (crops_dir / sl_crop_file).unlink(missing_ok=True)
                        continue

                    if sl_crop_img is not None and sl_surfaces is not None:
                        res_is_noise, res_reason, res_novel_txt = evaluate_aligned_residual(
                            engine, app_crop_img, sl_crop_img, match_score, orig_ocr_txt
                        )
                        if res_is_noise:
                            filtered_noise.append(
                                {
                                    "sourcePage": app_pno,
                                    "category": "SHIFTED_CAD_BLOCK",
                                    "label": res_reason[:80],
                                    "rectNorm": list(rect_norm),
                                }
                            )
                            (crops_dir / app_crop_file).unlink(missing_ok=True)
                            if sl_crop_file:
                                (crops_dir / sl_crop_file).unlink(missing_ok=True)
                            continue
                        if res_novel_txt:
                            ocr_txt = res_novel_txt

                sl_ctx_lines: List[str] = []
                if sl_crop_img is not None:
                    _, _, sl_ctx_lines = run_ocr_on_crop(engine, sl_crop_img)

                is_low_conf = ocr_conf < 0.78 or len(ocr_txt.strip()) < 3
                is_crossout = det_kind == "BLACK_CROSSOUT_DIFF"
                if is_crossout:
                    review_reason = "Black-ink cross-out or structural addition requires engineer confirmation."
                elif is_low_conf:
                    review_reason = "Handwritten or low-confidence OCR markup (DEC-011 fail-loudly)."
                else:
                    review_reason = "Scanned ink annotation requires engineer or VisionReader confirmation."

                candidates.append(
                    {
                        "findingId": f"red-{finding_seq:03d}",
                        "pairId": str(pair["pairId"]),
                        "slPageNumber": sl_pno,
                        "approvedPageNumber": app_pno,
                        "sheetCategory": str(pair.get("sheetCategory") or "UNKNOWN_NEEDS_REVIEW"),
                        "sheetCode": pair.get("sheetCode"),
                        "elevatorIds": [str(e) for e in (pair.get("elevatorIds") or [])],
                        "detectorKind": det_kind,
                        "inkColor": box[4],
                        "approvedRectNorm": list(rect_norm),
                        "slRectNorm": list(sl_rect_norm) if sl_rect_norm else None,
                        "approvedCropFilename": app_crop_file,
                        "slCropFilename": sl_crop_file,
                        "ocrText": ocr_txt,
                        "nearestCadContext": sl_ctx_lines,
                        "ocrConfidence": ocr_conf,
                        "visionReaderMode": "OFFLINE_OCR",
                        "requiresHumanReview": True,
                        "reviewReason": review_reason,
                    }
                )
                finding_seq += 1

    finally:
        if sl_doc:
            sl_doc.close()
        if app_doc:
            app_doc.close()

    return {
        "ok": True,
        "pagesScanned": len(scanned_app_pages),
        "candidates": candidates,
        "filteredNoise": filtered_noise,
    }
