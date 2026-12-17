import json
import logging
import os
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

os.environ.setdefault("OMP_NUM_THREADS", "2")

import fitz  # PyMuPDF  # noqa: E402
import numpy as np  # noqa: E402

from extractors.table_grid import find_spec_table_grid  # noqa: E402
from pdf_utils import create_rapidocr, extract_slot_lift_ids  # noqa: E402

from discovery.classifiers import (
    classify_sheet_category_with_mode,
    classify_sub_views,
    detect_sub_views,
    extract_drawing_and_sheet_code,
    extract_revision_and_page_label,
)
from discovery.equipment import (
    collect_trusted_slot_lift_vocab,
    extract_equipment_and_towers,
    extract_inline_lift_sap_pairs,
    extract_sap_equipment_numbers,
    extract_similar_to_and_exceptions,
)
from discovery.ocr_regions import (
    crop_norm_box,
    ocr_crop,
    render_normalized_page_bgr,
    run_rapidocr_regions,
)


def discover_pages(spec_path: Path) -> Dict[str, Any]:
    spec = json.loads(spec_path.read_text(encoding="utf-8"))
    pdf_path = Path(spec["pdfPath"])
    pages_spec = spec.get("pages", [])
    source_filename = str(spec.get("originalName") or "")

    if not pdf_path.is_file():
        return {"ok": False, "code": "PDF_FILE_MISSING", "message": "Source PDF missing."}

    try:
        doc = fitz.open(str(pdf_path))
    except Exception:
        return {"ok": False, "code": "CORRUPT_PDF_FILE", "message": "Could not open PDF for sheet discovery."}

    ocr_engine: Optional[Any] = None

    def get_ocr() -> Any:
        nonlocal ocr_engine
        if ocr_engine is None:
            ocr_engine = create_rapidocr(use_det=True, use_cls=False, use_rec=True)
        return ocr_engine

    try:
        pass1_records: List[Dict[str, Any]] = []
        project_lift_vocab: Set[str] = set()
        g_sheet_lift_vocab: Set[str] = set()
        sap_to_lift_alias: Dict[str, str] = {}
        all_packet_sap_nums: Set[str] = set()

        # Pass 1: Extract text/annotations, classify pages, and build the project-wide
        # lift identifier vocabulary from trusted structural slots across all sheets.
        for pg_cfg in pages_spec:
            pg_num = int(pg_cfg["pageNumber"])
            rot_deg = int(pg_cfg.get("rotationDeg", 0))
            skew_deg = float(pg_cfg.get("skewDeg", 0.0))

            if pg_num < 1 or pg_num > doc.page_count:
                continue

            page = doc.load_page(pg_num - 1)
            native_text = (page.get_text("text") or "").strip()
            annot_lines: List[str] = []
            annot_items: List[Tuple[float, float, str]] = []
            title_annot_lines: List[str] = []
            top_annot_lines: List[str] = []
            has_shx = False
            w_pt = max(float(page.rect.width), 1.0)
            h_pt = max(float(page.rect.height), 1.0)
            shx_spec_hdr_lines: List[str] = []

            for a in page.annots() or []:
                info = a.info or {}
                content = str(info.get("content") or "").strip()
                if not content or ("abbreviations:" in content.lower() and len(content) > 120):
                    continue
                annot_lines.append(content)
                title = str(info.get("title") or "")
                if "autocad shx text" in title.lower():
                    has_shx = True
                ar = a.rect * page.rotation_matrix
                nx, ny = ar.x0 / w_pt, ar.y0 / h_pt
                annot_items.append((nx, ny, content))
                if nx >= 0.48 and ny >= 0.80:
                    title_annot_lines.append(content)
                if ny <= 0.25:
                    top_annot_lines.append(content)
                if nx <= 0.45 and ny <= 0.085:
                    shx_spec_hdr_lines.append(content)

            use_native_only = has_shx and len(annot_lines) >= 20
            reasons: List[str] = []
            cached_bgr_norm: Optional[np.ndarray] = None

            panel_lines: List[str] = []
            mid_lines: List[str] = []
            if use_native_only:
                tb_lines = list(title_annot_lines)
                top_lines = top_annot_lines if top_annot_lines else annot_lines[:35]
                body_lines = list(annot_lines)
                source_method = "NATIVE_AND_SHX"
                reasons.append("Extracted directly from embedded AutoCAD SHX text annotations")
            else:
                tb_lines, top_lines, panel_lines, mid_lines, cached_bgr_norm = run_rapidocr_regions(
                    page, rot_deg, skew_deg, native_text, get_ocr
                )
                body_lines = annot_lines + panel_lines + mid_lines
                source_method = "HYBRID" if (native_text or annot_lines) else "RAPIDOCR_REGIONS"
                reasons.append("Read normalized title block, view captions, and spec header panel with RapidOCR")

            all_lines = tb_lines + top_lines + panel_lines + mid_lines + annot_lines
            tb_joined = "\n".join(tb_lines)
            top_joined = "\n".join(top_lines)
            panel_joined = "\n".join(panel_lines)
            mid_joined = "\n".join(mid_lines)
            body_joined = "\n".join(body_lines)
            all_joined = "\n".join(all_lines)

            drawing_no, sheet_code = extract_drawing_and_sheet_code(tb_joined, all_joined)
            raw_sub_views = detect_sub_views(
                tb_joined, panel_joined, mid_joined, top_joined, body_joined
            )
            sheet_cat, conf, cat_reasons, discovery_mode = classify_sheet_category_with_mode(
                tb_joined,
                top_joined,
                body_joined,
                sheet_code,
                precomputed_sub_views=raw_sub_views,
            )

            # Fallback: if SHX annotations missed the title block (yielding UNKNOWN or no equipment), run RapidOCR regions
            if use_native_only and (sheet_cat == "UNKNOWN_NEEDS_REVIEW" or not tb_lines or not drawing_no):
                ocr_tb, ocr_top, ocr_panel, ocr_mid, cached_bgr_norm = run_rapidocr_regions(
                    page, rot_deg, skew_deg, native_text, get_ocr
                )
                tb_lines = ocr_tb + tb_lines
                top_lines = ocr_top + top_lines
                panel_lines = ocr_panel + panel_lines
                mid_lines = ocr_mid + mid_lines
                body_lines = body_lines + ocr_panel + ocr_mid
                all_lines = tb_lines + top_lines + panel_lines + mid_lines + annot_lines
                tb_joined = "\n".join(tb_lines)
                top_joined = "\n".join(top_lines)
                panel_joined = "\n".join(panel_lines)
                mid_joined = "\n".join(mid_lines)
                body_joined = "\n".join(body_lines)
                all_joined = "\n".join(all_lines)
                drawing_no, sheet_code = extract_drawing_and_sheet_code(tb_joined, all_joined)
                raw_sub_views = detect_sub_views(
                    tb_joined, panel_joined, mid_joined, top_joined, body_joined
                )
                sheet_cat, conf, cat_reasons, discovery_mode = classify_sheet_category_with_mode(
                    tb_joined,
                    top_joined,
                    body_joined,
                    sheet_code,
                    precomputed_sub_views=raw_sub_views,
                )
                source_method = "HYBRID"
                reasons.append("AutoCAD SHX title block incomplete; supplemented with RapidOCR regions")

            reasons.extend(cat_reasons)

            if sheet_cat == "FLOOR_CHART" and sheet_code and "Floor Chart" not in sheet_code:
                sheet_code = f"{sheet_code} (Floor Chart)"

            sub_views = classify_sub_views(
                sheet_cat,
                tb_joined,
                panel_joined,
                mid_joined,
                top_joined,
                body_joined,
                precomputed_views=raw_sub_views,
            )
            has_tech_spec = ("TECH_SPEC_TABLE" in sub_views) or (sheet_cat == "G_SHEET")
            spec_hdr_lines: List[str] = []
            if has_tech_spec:
                if not use_native_only:
                    engine = get_ocr()
                    bgr_norm = (
                        cached_bgr_norm
                        if cached_bgr_norm is not None
                        else render_normalized_page_bgr(page, rot_deg, skew_deg)
                    )
                    spec_grid = find_spec_table_grid(page, rot_deg, skew_deg, bgr_coarse=bgr_norm)
                    if spec_grid and spec_grid.get("bbox"):
                        gx0, gy0, gx1, gy1 = spec_grid["bbox"]
                        row_ys = spec_grid.get("rowYs") or []
                        hdr_y1 = float(gy0) + 0.15 * max(0.01, float(gy1) - float(gy0))
                        if len(row_ys) >= 3:
                            hdr_y1 = max(hdr_y1, float(row_ys[2]) + 0.008)
                        elif len(row_ys) >= 2:
                            hdr_y1 = max(hdr_y1, float(row_ys[1]) + 0.008)
                        hdr_y1 = min(float(gy1), max(float(gy0) + 0.05, hdr_y1))
                        hdr_box = (
                            max(0.0, float(gx0) - 0.005),
                            max(0.0, float(gy0) - 0.005),
                            min(1.0, float(gx1) + 0.005),
                            min(1.0, hdr_y1),
                        )
                        spec_hdr_crop = crop_norm_box(bgr_norm, hdr_box, 1200)
                        spec_hdr_lines = ocr_crop(engine, spec_hdr_crop)
                    else:
                        spec_hdr_crop = crop_norm_box(bgr_norm, (0.02, 0.035, 0.45, 0.125), 980)
                        spec_hdr_lines = ocr_crop(engine, spec_hdr_crop)
                elif shx_spec_hdr_lines:
                    spec_hdr_lines = list(shx_spec_hdr_lines)
                else:
                    spec_grid = find_spec_table_grid(page, rot_deg, skew_deg)
                    if spec_grid and spec_grid.get("bbox"):
                        gx0, gy0, gx1, gy1 = spec_grid["bbox"]
                        hdr_y1 = min(float(gy1), float(gy0) + max(0.08, 0.20 * max(0.01, float(gy1) - float(gy0))))
                        spec_hdr_lines = [
                            txt
                            for nx, ny, txt in annot_items
                            if (float(gx0) - 0.01) <= nx <= (float(gx1) + 0.01)
                            and (float(gy0) - 0.01) <= ny <= hdr_y1
                        ]

            prelim_similar_rules, _ = extract_similar_to_and_exceptions(all_joined)
            inline_sap_pairs = extract_inline_lift_sap_pairs(spec_hdr_lines + all_lines)
            for sap, lift in inline_sap_pairs.items():
                if has_tech_spec or sap not in sap_to_lift_alias:
                    sap_to_lift_alias[sap] = lift

            page_sap_nums = (
                extract_sap_equipment_numbers(tb_lines)
                or extract_sap_equipment_numbers(spec_hdr_lines + panel_lines)
                or extract_sap_equipment_numbers(all_lines)
            )
            all_packet_sap_nums.update(page_sap_nums)
            if has_tech_spec and page_sap_nums:
                spec_src_lines = spec_hdr_lines if spec_hdr_lines else top_lines
                spec_lifts = extract_slot_lift_ids(" ".join(spec_src_lines))
                if spec_lifts and len(spec_lifts) == len(page_sap_nums):
                    for sap, lift in zip(page_sap_nums, spec_lifts):
                        sap_to_lift_alias[sap] = lift

            if has_tech_spec:
                hdr_lifts = extract_slot_lift_ids(" ".join(spec_hdr_lines)) if spec_hdr_lines else []
                if hdr_lifts:
                    for lid in hdr_lifts:
                        g_sheet_lift_vocab.add(lid.upper())
                else:
                    filtered_top = [
                        ln for ln in top_lines if "l1+l2" not in ln.lower() and "tn-s" not in ln.lower()
                    ]
                    for lid in extract_slot_lift_ids(" ".join(filtered_top)):
                        g_sheet_lift_vocab.add(lid.upper())
                for lid in inline_sap_pairs.values():
                    g_sheet_lift_vocab.add(lid.upper())

            slot_vocab = collect_trusted_slot_lift_vocab(
                sheet_category=sheet_cat,
                title_block_lines=tb_lines,
                panel_lines=panel_lines,
                mid_lines=mid_lines,
                top_lines=(spec_hdr_lines if (has_tech_spec and spec_hdr_lines) else top_lines),
                spec_hdr_lines=spec_hdr_lines,
                similar_rules=prelim_similar_rules,
                sub_views=sub_views,
            )
            if has_tech_spec:
                g_sheet_lift_vocab.update(slot_vocab)
            if sheet_cat != "UNKNOWN_NEEDS_REVIEW":
                project_lift_vocab.update(slot_vocab)
            pass1_records.append(
                {
                    "pageNumber": pg_num,
                    "sheetCategory": sheet_cat,
                    "sheetCode": sheet_code,
                    "drawingNumber": drawing_no,
                    "subViews": sub_views,
                    "discoveryMode": discovery_mode,
                    "sourceMethod": source_method,
                    "confidence": round(conf, 2),
                    "reasons": reasons,
                    "tb_lines": tb_lines,
                    "top_lines": top_lines,
                    "panel_lines": panel_lines,
                    "mid_lines": mid_lines,
                    "all_lines": all_lines,
                    "all_joined": all_joined,
                    "spec_hdr_lines": spec_hdr_lines,
                }
            )

        # When TECH_SPEC_TABLE / G-Sheet(s) explicitly establish the contract elevator roster
        # (and no Similar-To/extra trusted lifts exist outside it), keep project_lift_vocab
        # tightly anchored to TECH_SPEC_TABLE + Similar-To + explicit title-block slots.
        if g_sheet_lift_vocab:
            extra_trusted: Set[str] = set()
            for rec in pass1_records:
                is_tech_spec_pg = rec["sheetCategory"] == "G_SHEET" or (
                    "TECH_SPEC_TABLE" in (rec.get("subViews") or [])
                )
                sim_rules, _ = extract_similar_to_and_exceptions(rec["all_joined"])
                for rule in sim_rules:
                    for lid in rule.get("coveredLiftIds") or []:
                        if lid:
                            extra_trusted.add(str(lid).upper())
                if not is_tech_spec_pg and rec["sheetCategory"] != "UNKNOWN_NEEDS_REVIEW":
                    extra_trusted.update(
                        collect_trusted_slot_lift_vocab(
                            sheet_category=rec["sheetCategory"],
                            title_block_lines=rec["tb_lines"],
                            panel_lines=[],
                            mid_lines=[],
                            top_lines=[],
                            spec_hdr_lines=[],
                            similar_rules=[],
                            sub_views=rec.get("subViews"),
                        )
                    )
            project_lift_vocab = set(g_sheet_lift_vocab) | extra_trusted

        # Prune bare tower/suffix fragments when prefixed IDs (e.g. T4-PE04) exist in project_lift_vocab.
        prefixed_towers = {t.split("-", 1)[0] for t in project_lift_vocab if "-" in t}
        prefixed_tails = {t.split("-", 1)[1] for t in project_lift_vocab if "-" in t}
        project_lift_vocab = {
            t
            for t in project_lift_vocab
            if "-" in t or (t not in prefixed_towers and t not in prefixed_tails)
        }
        if len(project_lift_vocab) == 1:
            only_lift = next(iter(project_lift_vocab))
            for sap in all_packet_sap_nums:
                if sap not in sap_to_lift_alias:
                    sap_to_lift_alias[sap] = only_lift

        # Pass 2: Resolve per-page lift ownership and Similar To rules using project_lift_vocab.
        discovered: List[Dict[str, Any]] = []
        vocab_arg: Optional[Set[str]] = project_lift_vocab if project_lift_vocab else None
        alias_arg: Optional[Dict[str, str]] = sap_to_lift_alias if sap_to_lift_alias else None
        for rec in pass1_records:
            sheet_cat = rec["sheetCategory"]
            rec_views = rec["subViews"]
            tb_lines = rec["tb_lines"]
            top_lines = rec["top_lines"]
            panel_lines = rec["panel_lines"]
            mid_lines = rec["mid_lines"]
            all_lines = rec["all_lines"]
            all_joined = rec["all_joined"]
            spec_hdr_lines = rec["spec_hdr_lines"]
            has_tech_spec = sheet_cat == "G_SHEET" or ("TECH_SPEC_TABLE" in rec_views)

            similar_rules, exceptions = extract_similar_to_and_exceptions(
                all_joined,
                project_lift_vocab=vocab_arg,
            )
            equipment_raw, tower_tags, elevator_ids, contract_elevator_ids = extract_equipment_and_towers(
                tb_lines,
                all_lines,
                similar_rules,
                source_filename,
                sheet_category=sheet_cat,
                panel_lines=panel_lines,
                mid_lines=mid_lines,
                top_lines=top_lines,
                project_lift_vocab=vocab_arg,
                sap_to_lift_alias=alias_arg,
                sub_views=rec_views,
            )
            if has_tech_spec and spec_hdr_lines:
                equipment_raw2, tower_tags2, elevator_ids2, contract2 = extract_equipment_and_towers(
                    tb_lines,
                    spec_hdr_lines + all_lines,
                    similar_rules,
                    source_filename,
                    sheet_category=sheet_cat,
                    panel_lines=panel_lines,
                    mid_lines=[],
                    top_lines=spec_hdr_lines,
                    project_lift_vocab=vocab_arg,
                    sap_to_lift_alias=alias_arg,
                    sub_views=rec_views,
                )
                if elevator_ids2:
                    equipment_raw = equipment_raw2 or equipment_raw
                    if len(rec_views) <= 1 and sheet_cat == "G_SHEET":
                        tower_tags = tower_tags2
                        elevator_ids = elevator_ids2
                    else:
                        merged_lifts = list(elevator_ids2)
                        for lid in elevator_ids:
                            if lid not in merged_lifts:
                                merged_lifts.append(lid)
                        elevator_ids = merged_lifts
                        for tag in tower_tags2:
                            if tag not in tower_tags:
                                tower_tags.append(tag)
                    if not contract_elevator_ids:
                        contract_elevator_ids = contract2
            if not elevator_ids and len(project_lift_vocab) == 1 and sheet_cat != "UNKNOWN_NEEDS_REVIEW":
                only_lift = next(iter(project_lift_vocab))
                elevator_ids = [only_lift]
                if not contract_elevator_ids:
                    contract_elevator_ids = [only_lift]
            rev_tag, sheet_page_label = extract_revision_and_page_label(tb_lines)

            discovered.append(
                {
                    "pageNumber": rec["pageNumber"],
                    "sheetCategory": sheet_cat,
                    "sheetCode": rec["sheetCode"],
                    "drawingNumber": rec["drawingNumber"],
                    "revisionTag": rev_tag,
                    "sheetPageLabel": sheet_page_label,
                    "towerOrGroupTags": tower_tags,
                    "equipmentRaw": equipment_raw,
                    "elevatorIds": elevator_ids,
                    "contractElevatorIds": contract_elevator_ids,
                    "subViews": rec_views,
                    "discoveryMode": rec["discoveryMode"],
                    "similarToRules": similar_rules,
                    "exceptionNotes": exceptions,
                    "sourceMethod": rec["sourceMethod"],
                    "confidence": rec["confidence"],
                    "reasons": rec["reasons"],
                }
            )

        return {"ok": True, "pages": discovered}
    finally:
        doc.close()
