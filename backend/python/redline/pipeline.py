import logging
import os
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

os.environ.setdefault("OMP_NUM_THREADS", "2")

import cv2  # noqa: E402
import fitz  # PyMuPDF  # noqa: E402
import numpy as np  # noqa: E402

from pdf_utils import create_rapidocr  # noqa: E402

from redline.alignment import (
    prepare_sl_match_surfaces,
    save_padded_crop_pair,
)
from redline.detectors import (
    build_noise_mask_and_log,
    detect_black_handwriting_regions,
    detect_color_ink_regions,
    detect_digital_annotations,
    is_circular_seal_crop,
    render_upright_bgr,
)
from redline.filters import (
    compute_location_label,
    has_engineering_safety_cue,
    is_approval_stamp_text,
    is_formal_title_block_zone,
    isolate_color_ink_for_ocr,
    run_ocr_on_crop,
)


def _sanitize_pair_id(pair_id: Any) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", str(pair_id or "pair")).strip("_")
    return cleaned or "pair"


def _compute_crop_hist(crop_bgr: np.ndarray) -> np.ndarray:
    hsv = cv2.cvtColor(crop_bgr, cv2.COLOR_BGR2HSV)
    hist = cv2.calcHist([hsv], [0, 1], None, [16, 8], [0, 180, 0, 256])
    cv2.normalize(hist, hist, alpha=0.0, beta=1.0, norm_type=cv2.NORM_MINMAX)
    return hist


def _ocr_word_tokens(text: str) -> Set[str]:
    return {t for t in re.findall(r"[A-Z0-9]{3,}", text.upper()) if len(set(t)) > 1}


def _reclassify_cross_page_stamps(
    provisional: List[Dict[str, Any]],
    filtered_noise: List[Dict[str, Any]],
    crops_dir: Path,
) -> List[Dict[str, Any]]:
    """
    Client-agnostic cross-page repetition filter:
    Cluster non-digital candidates across distinct Approved pages with matching position
    (|dx| < 0.08, |dy| < 0.08) and similar OCR tokens or visual histogram/size.
    Clusters spanning >= 3 distinct pages (without engineering safety cues outside title block)
    move into filteredNoise (category='APPROVAL_STAMP') while preserving cropFilename for UI audit.
    """
    n = len(provisional)
    if n < 3:
        return provisional

    eligible = [
        idx
        for idx, item in enumerate(provisional)
        if item["detectorKind"] != "DIGITAL_ANNOTATION"
        and (
            is_formal_title_block_zone(tuple(item["approvedRectNorm"]))  # type: ignore[arg-type]
            or not has_engineering_safety_cue(item["ocrText"])
        )
    ]
    if len(eligible) < 3:
        return provisional

    adj: Dict[int, Set[int]] = {i: set() for i in eligible}
    for pos_a in range(len(eligible)):
        i = eligible[pos_a]
        a = provisional[i]
        ax0, ay0, ax1, ay1 = a["approvedRectNorm"]
        acx, acy = (ax0 + ax1) * 0.5, (ay0 + ay1) * 0.5
        aw, ah = max(ax1 - ax0, 1e-4), max(ay1 - ay0, 1e-4)
        a_words = a["_words"]
        a_hist = a["_hist"]

        for pos_b in range(pos_a + 1, len(eligible)):
            j = eligible[pos_b]
            b = provisional[j]
            if a["approvedPageNumber"] == b["approvedPageNumber"]:
                continue
            bx0, by0, bx1, by1 = b["approvedRectNorm"]
            bcx, bcy = (bx0 + bx1) * 0.5, (by0 + by1) * 0.5
            if abs(acx - bcx) >= 0.08 or abs(acy - bcy) >= 0.08:
                continue

            bw, bh = max(bx1 - bx0, 1e-4), max(by1 - by0, 1e-4)
            w_ratio = aw / bw
            h_ratio = ah / bh
            if not (0.5 <= w_ratio <= 2.0 and 0.5 <= h_ratio <= 2.0):
                continue

            b_words = b["_words"]
            tok_sim = 0.0
            if a_words and b_words:
                union = len(a_words | b_words)
                tok_sim = len(a_words & b_words) / float(union) if union else 0.0

            b_hist = b["_hist"]
            hist_sim = float(cv2.compareHist(a_hist, b_hist, cv2.HISTCMP_CORREL)) if a_hist is not None and b_hist is not None else 0.0

            if tok_sim >= 0.35 or hist_sim >= 0.72:
                adj[i].add(j)
                adj[j].add(i)

    visited: Set[int] = set()
    suppressed_indices: Set[int] = set()
    for start in eligible:
        if start in visited:
            continue
        stack = [start]
        comp: List[int] = []
        visited.add(start)
        while stack:
            cur = stack.pop()
            comp.append(cur)
            for nxt in adj[cur]:
                if nxt not in visited:
                    visited.add(nxt)
                    stack.append(nxt)
        distinct_pages = len({provisional[idx]["approvedPageNumber"] for idx in comp})
        if distinct_pages >= 3:
            for idx in comp:
                suppressed_indices.add(idx)
                item = provisional[idx]
                loc = item.get("locationLabel") or compute_location_label(tuple(item["approvedRectNorm"]))  # type: ignore[arg-type]
                if item.get("slCropFilename"):
                    (crops_dir / str(item["slCropFilename"])).unlink(missing_ok=True)
                filtered_noise.append(
                    {
                        "sourcePage": item["approvedPageNumber"],
                        "category": "APPROVAL_STAMP",
                        "label": (item["ocrText"][:60] if item["ocrText"] else "Repeating approval signature/stamp"),
                        "rectNorm": item["approvedRectNorm"],
                        "locationLabel": loc,
                        "inkColor": item.get("inkColor"),
                        "cropFilename": item.get("approvedCropFilename"),
                        "reason": f"Repeating signature/stamp across {distinct_pages} pages ({loc})",
                    }
                )

    return [item for idx, item in enumerate(provisional) if idx not in suppressed_indices]


def hunt_redlines_for_project(payload: Dict[str, Any]) -> Dict[str, Any]:
    sl_pdf_path = str(payload.get("slPdfPath") or "")
    app_pdf_path = str(payload.get("approvedPdfPath") or "")
    crops_dir = Path(str(payload["cropsDir"]))
    crops_dir.mkdir(parents=True, exist_ok=True)
    pairs = payload.get("pairs") or []

    ocr_engine: Optional[Any] = None

    def get_ocr() -> Any:
        nonlocal ocr_engine
        if ocr_engine is None:
            ocr_engine = create_rapidocr(use_det=True, use_cls=False, use_rec=True)
        return ocr_engine

    sl_doc: Optional[fitz.Document] = None
    app_doc: Optional[fitz.Document] = None

    provisional: List[Dict[str, Any]] = []
    filtered_noise: List[Dict[str, Any]] = []
    scanned_app_pages: Set[int] = set()
    sl_cache: Dict[int, np.ndarray] = {}
    sl_surf_cache: Dict[int, Tuple[np.ndarray, np.ndarray, np.ndarray]] = {}

    # Consolidate unique Approved pages across pairs so each Approved page is scanned once
    app_page_plan: Dict[int, Dict[str, Any]] = {}
    for pair in pairs:
        app_cfg = pair.get("approvedPage")
        if not app_cfg:
            continue
        app_pno = int(app_cfg["pageNumber"])
        sl_cfg = pair.get("slPage")
        elevs = [str(e) for e in (pair.get("elevatorIds") or [])]

        if app_pno not in app_page_plan:
            app_page_plan[app_pno] = {
                "pairId": str(pair.get("pairId") or f"p{app_pno}"),
                "sheetCategory": str(pair.get("sheetCategory") or "UNKNOWN_NEEDS_REVIEW"),
                "sheetCode": pair.get("sheetCode"),
                "elevatorIds": list(dict.fromkeys(elevs)),
                "approvedPage": app_cfg,
                "slPage": sl_cfg,
            }
        else:
            existing = app_page_plan[app_pno]
            for eid in elevs:
                if eid not in existing["elevatorIds"]:
                    existing["elevatorIds"].append(eid)
            if existing["slPage"] is None and sl_cfg is not None:
                existing["slPage"] = sl_cfg

    try:
        sl_doc = fitz.open(sl_pdf_path) if sl_pdf_path else None
        app_doc = fitz.open(app_pdf_path) if app_pdf_path else None

        sorted_app_pnos = sorted(app_page_plan.keys())
        sl_last_idx: Dict[int, int] = {}
        for loop_idx, pno in enumerate(sorted_app_pnos):
            sc = app_page_plan[pno]["slPage"]
            if sc:
                sl_last_idx[int(sc["pageNumber"])] = loop_idx

        crop_seq = 1
        for loop_idx, app_pno in enumerate(sorted_app_pnos):
            plan = app_page_plan[app_pno]
            sl_cfg = plan["slPage"]
            sl_pno = int(sl_cfg["pageNumber"]) if sl_cfg else None
            try:
                if not app_doc or app_pno < 1 or app_pno > len(app_doc):
                    continue

                app_cfg = plan["approvedPage"]
                app_bgr = render_upright_bgr(
                    app_doc[app_pno - 1],
                    int(app_cfg.get("rotationDeg") or 0),
                    float(app_cfg.get("skewDeg") or 0.0),
                )
                img_h, img_w = app_bgr.shape[:2]
                scanned_app_pages.add(app_pno)

                sl_bgr: Optional[np.ndarray] = None
                if sl_pno and sl_doc and 1 <= sl_pno <= len(sl_doc):
                    if sl_pno not in sl_cache:
                        sl_cache[sl_pno] = render_upright_bgr(
                            sl_doc[sl_pno - 1],
                            int(sl_cfg.get("rotationDeg") or 0),
                            float(sl_cfg.get("skewDeg") or 0.0),
                        )
                    sl_bgr = sl_cache[sl_pno]

                noise_mask, page_noise = build_noise_mask_and_log(app_bgr, app_pno)
                filtered_noise.extend(page_noise)

                # 1. Digital PDF Annotations (FreeText, Text, Ink, Popup, Line, Highlight, StrikeOut, etc.)
                digital_annots = detect_digital_annotations(
                    app_doc[app_pno - 1],
                    int(app_cfg.get("rotationDeg") or 0),
                    img_w,
                    img_h,
                )

                # 2. Colored-Ink Comments & Markups (Red, Blue, Green, Purple, Highlighter)
                ink_boxes = detect_color_ink_regions(app_bgr, noise_mask)

                # 3. Black-Ink Handwritten Comments & Cross-Outs (Stroke morphology + diagonal cross checks)
                annot_boxes = [d["box"] for d in digital_annots]
                bw_boxes = detect_black_handwriting_regions(app_bgr, noise_mask, ink_boxes + annot_boxes)

                work_items: List[Tuple[str, Tuple[int, int, int, int, str], Optional[Dict[str, Any]]]] = (
                    [("DIGITAL_ANNOTATION", d["box"], d) for d in digital_annots]
                    + [("COLOR_INK_HSV", b, None) for b in ink_boxes]
                    + [("BLACK_HANDWRITING", b, None) for b in bw_boxes]
                )
                if not work_items:
                    continue

                engine = get_ocr()
                sl_surfaces: Optional[Tuple[np.ndarray, np.ndarray, np.ndarray]] = None
                if sl_pno and sl_bgr is not None:
                    if sl_pno not in sl_surf_cache:
                        sl_surf_cache[sl_pno] = prepare_sl_match_surfaces(sl_bgr)
                    sl_surfaces = sl_surf_cache[sl_pno]

                safe_pair_id = _sanitize_pair_id(plan["pairId"])
                for det_kind, box, meta in work_items[:25]:
                    base_name = f"redline_{safe_pair_id}_p{app_pno}_{crop_seq:03d}"
                    crop_seq += 1

                    rect_norm, sl_rect_norm, app_crop_file, sl_crop_file, app_crop_img, sl_crop_img, _ = (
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
                    location_label = compute_location_label(rect_norm)

                    if det_kind == "DIGITAL_ANNOTATION" and meta is not None:
                        ocr_txt = str(meta.get("content") or "").strip()
                        ocr_conf = 0.98
                    elif det_kind == "COLOR_INK_HSV":
                        ink_only_crop = isolate_color_ink_for_ocr(app_crop_img)
                        ocr_txt, ocr_conf, _ = run_ocr_on_crop(engine, ink_only_crop)
                        if len(ocr_txt.strip()) <= 2:
                            full_app_txt, full_conf, _ = run_ocr_on_crop(engine, app_crop_img)
                            if full_app_txt.strip():
                                ocr_txt = full_app_txt
                                ocr_conf = max(ocr_conf, full_conf)
                    else:
                        ocr_txt, ocr_conf, _ = run_ocr_on_crop(engine, app_crop_img)

                    is_seal = det_kind != "DIGITAL_ANNOTATION" and is_circular_seal_crop(app_bgr, box[:4])
                    is_stamp_txt = det_kind != "DIGITAL_ANNOTATION" and is_approval_stamp_text(ocr_txt, rect_norm)
                    has_safety_cue = has_engineering_safety_cue(ocr_txt) and not is_formal_title_block_zone(rect_norm)

                    if is_stamp_txt or (is_seal and not has_safety_cue):
                        if sl_crop_file:
                            (crops_dir / sl_crop_file).unlink(missing_ok=True)
                        filtered_noise.append(
                            {
                                "sourcePage": app_pno,
                                "category": "APPROVAL_STAMP",
                                "label": ocr_txt[:60] or ("Circular approval seal" if is_seal else "Approval stamp/signature"),
                                "rectNorm": list(rect_norm),
                                "locationLabel": location_label,
                                "inkColor": box[4],
                                "cropFilename": app_crop_file,
                                "reason": "Circular approval seal" if is_seal else "Title-block / approval signature zone",
                            }
                        )
                        continue

                    sl_ctx_lines: List[str] = []
                    if sl_crop_img is not None:
                        _, _, sl_ctx_lines = run_ocr_on_crop(engine, sl_crop_img)

                    if det_kind == "DIGITAL_ANNOTATION":
                        subtype = meta.get("subtype") if meta else "Markup"
                        review_reason = f"Digital {subtype} annotation at {location_label}; verify engineering impact."
                    elif det_kind == "BLACK_HANDWRITING":
                        review_reason = f"Handwritten black-ink comment or cross-out at {location_label}; confirm visually."
                    else:
                        review_reason = f"Colored-ink ({box[4]}) markup at {location_label}; inspect crop preview."

                    provisional.append(
                        {
                            "findingId": "",
                            "pairId": str(plan["pairId"]),
                            "slPageNumber": sl_pno,
                            "approvedPageNumber": app_pno,
                            "sheetCategory": plan["sheetCategory"],
                            "sheetCode": plan["sheetCode"],
                            "elevatorIds": list(plan["elevatorIds"]),
                            "detectorKind": det_kind,
                            "inkColor": box[4],
                            "locationLabel": location_label,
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
                            "_words": _ocr_word_tokens(ocr_txt),
                            "_hist": _compute_crop_hist(app_crop_img),
                        }
                    )
            finally:
                if sl_pno is not None and sl_last_idx.get(sl_pno) == loop_idx:
                    sl_cache.pop(sl_pno, None)
                    sl_surf_cache.pop(sl_pno, None)

    finally:
        if sl_doc:
            sl_doc.close()
        if app_doc:
            app_doc.close()

    surviving = _reclassify_cross_page_stamps(provisional, filtered_noise, crops_dir)
    candidates: List[Dict[str, Any]] = []
    for idx, item in enumerate(surviving, start=1):
        item.pop("_words", None)
        item.pop("_hist", None)
        item["findingId"] = f"red-{idx:03d}"
        candidates.append(item)

    return {
        "ok": True,
        "pagesScanned": len(scanned_app_pages),
        "candidates": candidates,
        "filteredNoise": filtered_noise,
    }
