import json
import logging
import os
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

os.environ.setdefault("OMP_NUM_THREADS", "2")

import fitz  # PyMuPDF  # noqa: E402
import numpy as np  # noqa: E402

from extractors.table_grid import find_spec_table_grid  # noqa: E402
from pdf_utils import (  # noqa: E402
    create_rapidocr,
    emit_progress,
    extract_slot_lift_ids,
    lift_canonical_key,
    render_page_bgr,
)

from discovery.classifiers import (
    classify_sheet_category_with_mode,
    classify_sub_views,
    detect_sub_views,
    extract_drawing_and_sheet_code,
    extract_revision_and_page_label,
    sanitize_legend_text,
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


def _extract_page_shx_and_text(page: fitz.Page) -> Tuple[str, List[str], List[Tuple[float, float, str]], List[str], List[str], List[str], bool]:
    native_text = (page.get_text("text") or "").strip()
    annot_lines: List[str] = []
    annot_items: List[Tuple[float, float, str]] = []
    title_annot_lines: List[str] = []
    top_annot_lines: List[str] = []
    shx_spec_hdr_lines: List[str] = []
    has_shx = False
    w_pt = max(float(page.rect.width), 1.0)
    h_pt = max(float(page.rect.height), 1.0)

    for a in page.annots() or []:
        info = a.info or {}
        content = str(info.get("content") or "").strip()
        content_low = content.lower()
        if not content or (
            ("abbreviations:" in content_low or "abbreviations used" in content_low)
            and len(content) > 120
        ):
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

    return native_text, annot_lines, annot_items, title_annot_lines, top_annot_lines, shx_spec_hdr_lines, has_shx


def _is_gsheet_probe_match(
    sheet_code: Optional[str],
    tb_joined: str,
    top_joined: str,
) -> bool:
    code_up = (sheet_code or "").upper()
    if code_up.startswith("G-"):
        return True
    tb_low = tb_joined.lower()
    if "general drawing" in tb_low or "general arrangement" in tb_low or "general specification" in tb_low:
        return True
    top_clean = sanitize_legend_text(top_joined).lower()
    if "technical specification" in top_clean or "kone product type" in top_clean:
        return True
    if "rated load" in top_clean and "rated speed" in top_clean:
        return True
    if "equipment number" in top_clean and ("rated load" in top_clean or "travel" in top_clean or "safety code" in top_clean):
        return True
    return False


def scan_gsheets_only(spec_path: Path) -> Dict[str, Any]:
    """
    Fast G-sheet-only pre-scan over ALL active pages (never stops at the first G-sheet).
    Pass A checks SHX annotations (~5ms/page) or OCRs ONLY title-block corner + top-left spec strip.
    Pass B runs a mid-page fallback only if Pass A detected 0 G-sheet pages.
    """
    spec = json.loads(spec_path.read_text(encoding="utf-8"))
    pdf_path = Path(spec["pdfPath"])
    pages_spec = spec.get("pages", [])

    if not pdf_path.is_file():
        return {"ok": False, "code": "PDF_FILE_MISSING", "message": "Source PDF missing."}

    try:
        doc = fitz.open(str(pdf_path))
    except Exception:
        return {"ok": False, "code": "CORRUPT_PDF_FILE", "message": "Could not open PDF for G-sheet scan."}

    ocr_engine: Optional[Any] = None

    def get_ocr() -> Any:
        nonlocal ocr_engine
        if ocr_engine is None:
            ocr_engine = create_rapidocr(use_det=True, use_cls=False, use_rec=True)
        return ocr_engine

    try:
        from extractors.table_grid import extract_raster_table_cells, extract_vector_table_cells

        g_pages: List[Dict[str, Any]] = []
        sap_lift_votes: Dict[str, Dict[str, int]] = {}
        all_saps: Set[str] = set()
        cached_non_shx: List[Tuple[int, int, float, List[str], List[str], Optional[str], Optional[str], str]] = []

        def record_sap_vote(sap_id: str, lift_id: str, weight: int) -> None:
            canon = lift_canonical_key(lift_id)["display"]
            if not sap_id or not canon:
                return
            votes = sap_lift_votes.setdefault(sap_id, {})
            votes[canon] = votes.get(canon, 0) + weight

        def parse_matched_gsheet(
            pg_num: int,
            page: fitz.Page,
            rot_deg: int,
            skew_deg: float,
            use_native_only: bool,
            bgr_norm: Optional[np.ndarray],
            annot_items: List[Tuple[float, float, str]],
            shx_spec_hdr_lines: List[str],
            tb_lines: List[str],
            top_lines: List[str],
            all_lines: List[str],
            sheet_code: Optional[str],
            drawing_no: Optional[str],
            source_method: str,
        ) -> Dict[str, Any]:
            spec_hdr_lines: List[str] = []
            if not use_native_only:
                engine = get_ocr()
                if bgr_norm is None:
                    bgr_norm = render_page_bgr(page, max_dim=1800, max_scale=2.2, rotation_deg=rot_deg, skew_deg=skew_deg)
                spec_grid = find_spec_table_grid(page, rot_deg, skew_deg, bgr_coarse=bgr_norm)
                if spec_grid and spec_grid.get("bbox"):
                    gx0, gy0, gx1, gy1 = spec_grid["bbox"]
                    row_ys = spec_grid.get("rowYs") or []
                    if len(row_ys) >= 3:
                        hdr_y1 = float(row_ys[2]) + 0.006
                    elif len(row_ys) >= 2:
                        hdr_y1 = float(row_ys[1]) + 0.006
                    else:
                        hdr_y1 = float(gy0) + min(0.08, 0.12 * max(0.01, float(gy1) - float(gy0)))
                    hdr_y1 = min(float(gy1), max(float(gy0) + 0.03, hdr_y1))
                    hdr_box = (
                        max(0.0, float(gx0) - 0.005),
                        max(0.0, float(gy0) - 0.025),
                        min(1.0, float(gx1) + 0.005),
                        min(1.0, hdr_y1),
                    )
                    spec_hdr_lines = ocr_crop(engine, crop_norm_box(bgr_norm, hdr_box, 1200))
                else:
                    spec_hdr_lines = ocr_crop(engine, crop_norm_box(bgr_norm, (0.01, 0.02, 0.52, 0.11), 1100))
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

            clean_hdr = sanitize_legend_text("\n".join(spec_hdr_lines)).splitlines()
            clean_top = sanitize_legend_text("\n".join(top_lines)).splitlines()
            combined_lines = clean_hdr + clean_top + tb_lines + all_lines
            sim_rules, _ = extract_similar_to_and_exceptions("\n".join(combined_lines))

            hdr_inline = extract_inline_lift_sap_pairs(clean_hdr)
            all_inline = extract_inline_lift_sap_pairs(combined_lines)
            for sap, lift in hdr_inline.items():
                record_sap_vote(sap, lift, 5)
            for sap, lift in all_inline.items():
                record_sap_vote(sap, lift, 1)

            page_saps = (
                extract_sap_equipment_numbers(tb_lines)
                or extract_sap_equipment_numbers(clean_hdr)
                or extract_sap_equipment_numbers(combined_lines)
            )
            all_saps.update(page_saps)

            raw_lifts: List[str] = []
            # Use trusted slot vocabulary (stops cleanly at Builder Notes / spec rows) instead of scanning raw prose
            slot_vocab = collect_trusted_slot_lift_vocab(
                sheet_category="G_SHEET",
                title_block_lines=tb_lines,
                panel_lines=[],
                mid_lines=[],
                top_lines=clean_top,
                spec_hdr_lines=clean_hdr,
                similar_rules=sim_rules,
                sub_views=["TECH_SPEC_TABLE"],
            )
            # Only add explicit slot-header lift IDs from the top lines up to the first stop keyword
            _hdr_stop_kw = (
                "all the items",
                "important information",
                "safety code",
                "kone product",
                "rated load",
                "rated speed",
                "number of persons",
                "concrete structural",
            )
            hdr_safe_lines: List[str] = []
            for ln in clean_hdr:
                low_ln = ln.lower()
                if any(kw in low_ln for kw in _hdr_stop_kw):
                    break
                hdr_safe_lines.append(ln)
            hdr_lifts = extract_slot_lift_ids(" ".join(hdr_safe_lines)) if hdr_safe_lines else []

            if hdr_inline or all_inline:
                for lift in list(hdr_inline.values()) + list(all_inline.values()):
                    if lift not in raw_lifts:
                        raw_lifts.append(lift)
            for lid in hdr_lifts:
                if lid not in raw_lifts:
                    raw_lifts.append(lid)
            for lid in slot_vocab:
                if lid not in raw_lifts:
                    raw_lifts.append(lid)
            if page_saps and hdr_lifts and len(hdr_lifts) == len(page_saps):
                for sap, lift in zip(page_saps, hdr_lifts):
                    record_sap_vote(sap, lift, 5)

            sim_covered: List[str] = []
            for r in sim_rules:
                for lid in r.get("coveredLiftIds") or []:
                    if lid and lid not in sim_covered:
                        sim_covered.append(str(lid).upper())

            eq_raw = ", ".join(clean_hdr[:4]).strip() if clean_hdr else (", ".join(page_saps) if page_saps else None)
            sap_map_local: Dict[str, str] = {}
            for sap, lift in {**all_inline, **hdr_inline}.items():
                sap_map_local[lift_canonical_key(lift)["display"]] = sap

            # If single lift detected and single SAP number found on this G-sheet, bind them directly
            uniq_local = list(dict.fromkeys(lift_canonical_key(x)["display"] for x in raw_lifts if x))
            if len(uniq_local) == 1 and len(page_saps) == 1 and uniq_local[0] not in sap_map_local:
                sap_map_local[uniq_local[0]] = page_saps[0]
                record_sap_vote(page_saps[0], uniq_local[0], 3)

            return {
                "pageNumber": pg_num,
                "sheetCode": sheet_code,
                "drawingNumber": drawing_no,
                "equipmentRaw": eq_raw,
                "detectedElevators": uniq_local,
                "sapByElevator": sap_map_local,
                "similarToCoveredElevators": sim_covered,
                "sourceMethod": source_method,
                "confidence": 0.92 if (sheet_code or "").upper().startswith("G-") else 0.78,
            }

        total_checked = 0
        total_pages_cfg = max(1, len(pages_spec))
        for pg_idx, pg_cfg in enumerate(pages_spec):
            pg_num = int(pg_cfg["pageNumber"])
            rot_deg = int(pg_cfg.get("rotationDeg", 0))
            skew_deg = float(pg_cfg.get("skewDeg", 0.0))
            if pg_num < 1 or pg_num > doc.page_count:
                continue
            total_checked += 1
            emit_progress(
                "GSHEET_PROBE_PAGE",
                pg_idx + 1,
                total_pages_cfg,
                f"Scanning page {pg_num} ({pg_idx + 1} of {total_pages_cfg}) for G-Sheet...",
                page_number=pg_num,
            )
            page = doc.load_page(pg_num - 1)
            (
                native_text,
                annot_lines,
                annot_items,
                title_annot_lines,
                top_annot_lines,
                shx_spec_hdr_lines,
                has_shx,
            ) = _extract_page_shx_and_text(page)
            use_native_only = has_shx and len(annot_lines) >= 20

            if use_native_only:
                tb_lines = list(title_annot_lines)
                top_lines = top_annot_lines if top_annot_lines else annot_lines[:35]
                all_lines = annot_lines
                tb_joined = "\n".join(tb_lines)
                top_joined = "\n".join(top_lines)
                drawing_no, sheet_code = extract_drawing_and_sheet_code(tb_joined, "\n".join(all_lines))
                if _is_gsheet_probe_match(sheet_code, tb_joined, top_joined):
                    emit_progress(
                        "GSHEET_PARSE_PAGE",
                        pg_idx + 1,
                        total_pages_cfg,
                        f"Reading G-Sheet header on page {pg_num}...",
                        page_number=pg_num,
                        sheet_code=sheet_code,
                    )
                    g_pages.append(
                        parse_matched_gsheet(
                            pg_num,
                            page,
                            rot_deg,
                            skew_deg,
                            True,
                            None,
                            annot_items,
                            shx_spec_hdr_lines,
                            tb_lines,
                            top_lines,
                            all_lines,
                            sheet_code,
                            drawing_no,
                            "NATIVE_AND_SHX",
                        )
                    )
                    cached_non_shx.clear()
                continue

            engine = get_ocr()
            bgr_norm = render_page_bgr(page, max_dim=1800, max_scale=2.2, rotation_deg=rot_deg, skew_deg=skew_deg)
            vec_tb = extract_vector_table_cells(page, rot_deg).get("titleBlockBbox")
            dyn_tb = vec_tb or extract_raster_table_cells(bgr_norm).get("titleBlockBbox")
            if dyn_tb is not None:
                tb_x0, tb_y0, tb_x1, tb_y1 = dyn_tb
                tb_x0, tb_y0 = max(0.0, tb_x0 - 0.01), max(0.0, tb_y0 - 0.01)
                tb_x1, tb_y1 = min(1.0, tb_x1 + 0.01), min(1.0, tb_y1 + 0.01)
                if (tb_x1 - tb_x0) > 0.32:
                    corner_box = (tb_x0 + 0.45 * (tb_x1 - tb_x0), tb_y0, tb_x1, tb_y1)
                else:
                    corner_box = (tb_x0, tb_y0, tb_x1, tb_y1)
            else:
                corner_box = (0.79, 0.87, 0.99, 0.99)

            tb_lines = ocr_crop(engine, crop_norm_box(bgr_norm, corner_box, 880))
            if native_text:
                tb_lines.append(native_text)
            top_lines = ocr_crop(engine, crop_norm_box(bgr_norm, (0.01, 0.02, 0.52, 0.16), 1100))
            all_lines = tb_lines + top_lines + annot_lines
            tb_joined = "\n".join(tb_lines)
            top_joined = "\n".join(top_lines)
            drawing_no, sheet_code = extract_drawing_and_sheet_code(tb_joined, "\n".join(all_lines))
            source_method = "HYBRID" if (native_text or annot_lines) else "RAPIDOCR_REGIONS"

            if _is_gsheet_probe_match(sheet_code, tb_joined, top_joined):
                emit_progress(
                    "GSHEET_PARSE_PAGE",
                    pg_idx + 1,
                    total_pages_cfg,
                    f"Reading G-Sheet header on page {pg_num}...",
                    page_number=pg_num,
                    sheet_code=sheet_code,
                )
                g_pages.append(
                    parse_matched_gsheet(
                        pg_num,
                        page,
                        rot_deg,
                        skew_deg,
                        False,
                        bgr_norm,
                        annot_items,
                        shx_spec_hdr_lines,
                        tb_lines,
                        top_lines,
                        all_lines,
                        sheet_code,
                        drawing_no,
                        source_method,
                    )
                )
                cached_non_shx.clear()
            elif not g_pages:
                cached_non_shx.append(
                    (pg_num, rot_deg, skew_deg, tb_lines, top_lines, sheet_code, drawing_no, source_method)
                )

        # Pass B: fallback mid-crop scan ONLY if Pass A found 0 G-sheet pages
        if not g_pages and cached_non_shx:
            engine = get_ocr()
            total_fallback = max(1, len(cached_non_shx))
            for fb_idx, (pg_num, rot_deg, skew_deg, tb_lines, top_lines, sheet_code, drawing_no, source_method) in enumerate(cached_non_shx):
                emit_progress(
                    "GSHEET_PROBE_FALLBACK",
                    fb_idx + 1,
                    total_fallback,
                    f"Deep-scanning page {pg_num} ({fb_idx + 1} of {total_fallback}) for G-Sheet...",
                    page_number=pg_num,
                )
                page = doc.load_page(pg_num - 1)
                bgr_norm = render_page_bgr(page, max_dim=1800, max_scale=2.2, rotation_deg=rot_deg, skew_deg=skew_deg)
                mid_lines = ocr_crop(engine, crop_norm_box(bgr_norm, (0.03, 0.22, 0.96, 0.92), 1400))
                mid_joined = "\n".join(mid_lines)
                top_and_mid = "\n".join(top_lines + mid_lines)
                if _is_gsheet_probe_match(sheet_code, "\n".join(tb_lines), top_and_mid):
                    g_pages.append(
                        parse_matched_gsheet(
                            pg_num,
                            page,
                            rot_deg,
                            skew_deg,
                            False,
                            bgr_norm,
                            [],
                            [],
                            tb_lines,
                            top_lines + mid_lines,
                            tb_lines + top_lines + mid_lines,
                            sheet_code,
                            drawing_no,
                            source_method,
                        )
                    )

        # Consolidate SAP + compactKey canonical lift names across all detected G-sheet pages
        canonical_key_map: Dict[str, str] = {}
        sap_to_lift: Dict[str, str] = {}
        for sap, counts in sap_lift_votes.items():
            best_lift = max(
                counts.items(),
                key=lambda kv: (kv[1] + (2 if "-" in kv[0] else 0), "-" in kv[0], len(kv[0]), kv[0]),
            )[0]
            sap_to_lift[sap] = best_lift
            best_info = lift_canonical_key(best_lift)
            canonical_key_map[best_info["compactKey"]] = best_lift
            for variant in counts.keys():
                v_info = lift_canonical_key(variant)
                if v_info["compactKey"] == best_info["compactKey"] or (
                    best_info["coreKey"] and v_info["coreKey"] == best_info["coreKey"]
                ):
                    canonical_key_map[v_info["compactKey"]] = best_lift

        def _reg(raw_lift: str) -> None:
            info = lift_canonical_key(raw_lift)
            ck, disp = info["compactKey"], info["display"]
            if not ck or not disp:
                return
            prev = canonical_key_map.get(ck)
            if prev is None or ("-" in disp and "-" not in prev) or (("-" in disp) == ("-" in prev) and len(disp) > len(prev)):
                canonical_key_map[ck] = disp

        def _canon(raw_lift: str) -> str:
            info = lift_canonical_key(raw_lift)
            return canonical_key_map.get(info["compactKey"], info["display"])

        for gp in g_pages:
            for lid in gp["detectedElevators"]:
                _reg(lid)

        detected_elevators: List[str] = []
        sap_by_elevator: Dict[str, str] = {}
        for gp in g_pages:
            canon_list: List[str] = []
            new_sap_map: Dict[str, str] = {}
            for lid in gp["detectedElevators"]:
                c = _canon(lid)
                if c and c not in canon_list:
                    canon_list.append(c)
                if lid in gp["sapByElevator"]:
                    new_sap_map[c] = gp["sapByElevator"][lid]
            for sap, lift in sap_to_lift.items():
                c = _canon(lift)
                if c in canon_list and c not in new_sap_map:
                    new_sap_map[c] = sap
            gp["detectedElevators"] = canon_list
            gp["sapByElevator"] = new_sap_map
            gp["similarToCoveredElevators"] = list(
                dict.fromkeys(_canon(x) for x in gp["similarToCoveredElevators"] if x)
            )
            for c in canon_list:
                if c not in detected_elevators:
                    detected_elevators.append(c)
            for c, sap in new_sap_map.items():
                if c not in sap_by_elevator:
                    sap_by_elevator[c] = sap

        # Prune bare tower/suffix fragments if prefixed canonical forms exist
        prefixed_towers = {t.split("-", 1)[0] for t in detected_elevators if "-" in t}
        prefixed_tails = {t.split("-", 1)[1] for t in detected_elevators if "-" in t}
        detected_elevators = [
            t
            for t in detected_elevators
            if "-" in t or (t not in prefixed_towers and t not in prefixed_tails)
        ]

        warnings: List[str] = []
        if not g_pages:
            warnings.append("No G-Sheet (Technical Specification) page was detected in this PDF.")
        elif not detected_elevators:
            warnings.append("G-Sheet page detected, but no elevator IDs could be read automatically.")

        return {
            "ok": True,
            "totalActivePagesChecked": total_checked,
            "gSheetPages": g_pages,
            "detectedElevators": detected_elevators,
            "sapByElevator": sap_by_elevator,
            "warnings": warnings,
        }
    finally:
        doc.close()


def discover_pages(spec_path: Path) -> Dict[str, Any]:
    spec = json.loads(spec_path.read_text(encoding="utf-8"))
    pdf_path = Path(spec["pdfPath"])
    pages_spec = spec.get("pages", [])
    source_filename = str(spec.get("originalName") or "")
    confirmed_roster = spec.get("confirmedRoster") or []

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
        sap_lift_votes: Dict[str, Dict[str, int]] = {}
        all_packet_sap_nums: Set[str] = set()

        def record_sap_vote(sap_id: str, lift_id: str, weight: int) -> None:
            canon = lift_canonical_key(lift_id)["display"]
            if not sap_id or not canon:
                return
            votes = sap_lift_votes.setdefault(sap_id, {})
            votes[canon] = votes.get(canon, 0) + weight

        # Pass 1: Extract text/annotations, classify pages, and build the project-wide
        # lift identifier vocabulary from trusted structural slots across all sheets.
        total_disc_pages = max(1, len(pages_spec))
        for pg_idx, pg_cfg in enumerate(pages_spec):
            pg_num = int(pg_cfg["pageNumber"])
            rot_deg = int(pg_cfg.get("rotationDeg", 0))
            skew_deg = float(pg_cfg.get("skewDeg", 0.0))

            if pg_num < 1 or pg_num > doc.page_count:
                continue

            emit_progress(
                "DISCOVER_PASS1_PAGE",
                pg_idx + 1,
                total_disc_pages,
                f"Reading title block & views on page {pg_num} ({pg_idx + 1} of {total_disc_pages})...",
                page_number=pg_num,
            )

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
                content_low = content.lower()
                if not content or (
                    ("abbreviations:" in content_low or "abbreviations used" in content_low)
                    and len(content) > 120
                ):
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
            hdr_inline_pairs = extract_inline_lift_sap_pairs(spec_hdr_lines) if (has_tech_spec and spec_hdr_lines) else {}
            inline_sap_pairs = extract_inline_lift_sap_pairs(spec_hdr_lines + all_lines)
            for sap, lift in hdr_inline_pairs.items():
                record_sap_vote(sap, lift, 5)
            for sap, lift in inline_sap_pairs.items():
                record_sap_vote(sap, lift, 1)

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
                        record_sap_vote(sap, lift, 5)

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

        # Resolve weighted SAP -> canonical lift votes and build compactKey consolidation map.
        # Hyphenated forms (e.g. B-FL01) receive a +2 bonus over hyphenless forms (e.g. BFL01).
        canonical_key_map: Dict[str, str] = {}
        for sap, counts in sap_lift_votes.items():
            best_lift = max(
                counts.items(),
                key=lambda kv: (kv[1] + (2 if "-" in kv[0] else 0), "-" in kv[0], len(kv[0]), kv[0]),
            )[0]
            sap_to_lift_alias[sap] = best_lift
            best_info = lift_canonical_key(best_lift)
            canonical_key_map[best_info["compactKey"]] = best_lift
            for variant in counts.keys():
                v_info = lift_canonical_key(variant)
                if v_info["compactKey"] == best_info["compactKey"] or (
                    best_info["coreKey"] and v_info["coreKey"] == best_info["coreKey"]
                ):
                    canonical_key_map[v_info["compactKey"]] = best_lift

        def _register_canon_choice(raw_lift: str) -> None:
            info = lift_canonical_key(raw_lift)
            ck = info["compactKey"]
            disp = info["display"]
            if not ck or not disp:
                return
            existing = canonical_key_map.get(ck)
            if existing is None:
                canonical_key_map[ck] = disp
            elif ("-" in disp and "-" not in existing) or (
                ("-" in disp) == ("-" in existing) and len(disp) > len(existing)
            ):
                canonical_key_map[ck] = disp

        def _canon_lift(raw_lift: str) -> str:
            info = lift_canonical_key(raw_lift)
            return canonical_key_map.get(info["compactKey"], info["display"])

        for lid in list(g_sheet_lift_vocab) + list(project_lift_vocab):
            _register_canon_choice(lid)
        g_sheet_lift_vocab = {_canon_lift(lid) for lid in g_sheet_lift_vocab if lid}
        project_lift_vocab = {_canon_lift(lid) for lid in project_lift_vocab if lid}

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
                            extra_trusted.add(_canon_lift(str(lid)))
                if not is_tech_spec_pg and rec["sheetCategory"] != "UNKNOWN_NEEDS_REVIEW":
                    for lid in collect_trusted_slot_lift_vocab(
                        sheet_category=rec["sheetCategory"],
                        title_block_lines=rec["tb_lines"],
                        panel_lines=[],
                        mid_lines=[],
                        top_lines=[],
                        spec_hdr_lines=[],
                        similar_rules=[],
                        sub_views=rec.get("subViews"),
                    ):
                        extra_trusted.add(_canon_lift(lid))
            project_lift_vocab = set(g_sheet_lift_vocab) | extra_trusted

        # Consolidate compactKey duplicates (e.g. BFL01 / B-FLO1 -> B-FL01) and prune bare tower/suffix fragments.
        for lid in list(project_lift_vocab):
            _register_canon_choice(lid)
        project_lift_vocab = {_canon_lift(lid) for lid in project_lift_vocab if lid}
        prefixed_towers = {t.split("-", 1)[0] for t in project_lift_vocab if "-" in t}
        prefixed_tails = {t.split("-", 1)[1] for t in project_lift_vocab if "-" in t}
        project_lift_vocab = {
            t
            for t in project_lift_vocab
            if "-" in t or (t not in prefixed_towers and t not in prefixed_tails)
        }
        confirmed_canonicals: Set[str] = set()
        alias_to_canonical: Dict[str, str] = {}
        confirmed_compact_map: Dict[str, str] = {}
        confirmed_core_buckets: Dict[str, List[str]] = {}
        # Pass A over confirmed_roster: collect canonical IDs, core buckets, and SAP bindings first
        for entry in confirmed_roster:
            canon_id = str(entry.get("canonicalId") or "").strip().upper()
            if not canon_id:
                continue
            confirmed_canonicals.add(canon_id)
            c_info = lift_canonical_key(canon_id)
            alias_to_canonical[canon_id] = canon_id
            if c_info["compactKey"]:
                confirmed_compact_map[c_info["compactKey"]] = canon_id
            if c_info["coreKey"]:
                bucket = confirmed_core_buckets.setdefault(c_info["coreKey"], [])
                if canon_id not in bucket:
                    bucket.append(canon_id)
            for sap in entry.get("sapNumbers") or []:
                sap_str = str(sap).strip()
                if sap_str:
                    sap_to_lift_alias[sap_str] = canon_id

        ambiguous_core_keys: Set[str] = {
            ck for ck, lst in confirmed_core_buckets.items() if len(lst) > 1
        }
        # Only map coreKey -> canonicalId when STRICTLY 1 confirmed elevator shares that coreKey
        unambiguous_core_map: Dict[str, str] = {
            ck: lst[0] for ck, lst in confirmed_core_buckets.items() if len(lst) == 1
        }

        # Pass B over confirmed_roster: register declaredName and aliases while skipping ambiguous bare coreKeys
        for entry in confirmed_roster:
            canon_id = str(entry.get("canonicalId") or "").strip().upper()
            if not canon_id:
                continue
            c_ck = lift_canonical_key(canon_id)["compactKey"]
            decl = entry.get("declaredName")
            if decl:
                d_str = str(decl).strip().upper()
                d_info = lift_canonical_key(d_str)
                d_ck = d_info["compactKey"]
                if not (d_ck in ambiguous_core_keys and d_ck != c_ck):
                    if d_str not in alias_to_canonical:
                        alias_to_canonical[d_str] = canon_id
                    if d_ck and d_ck not in confirmed_compact_map:
                        confirmed_compact_map[d_ck] = canon_id
            for al in entry.get("aliases") or []:
                al_str = str(al).strip().upper()
                if not al_str:
                    continue
                al_info = lift_canonical_key(al_str)
                al_ck = al_info["compactKey"]
                if al_ck in ambiguous_core_keys and al_ck != c_ck:
                    continue
                if al_str not in alias_to_canonical:
                    alias_to_canonical[al_str] = canon_id
                if al_ck and al_ck not in confirmed_compact_map:
                    confirmed_compact_map[al_ck] = canon_id

        def _resolve_confirmed_token(raw_tok: str) -> Optional[str]:
            if not raw_tok:
                return None
            up = str(raw_tok).strip().upper()
            if up in confirmed_canonicals:
                return up
            if up in sap_to_lift_alias and sap_to_lift_alias[up] in confirmed_canonicals:
                return sap_to_lift_alias[up]
            if up in alias_to_canonical:
                return alias_to_canonical[up]
            info = lift_canonical_key(up)
            if info["compactKey"] in confirmed_compact_map:
                return confirmed_compact_map[info["compactKey"]]
            if info["coreKey"] in unambiguous_core_map:
                return unambiguous_core_map[info["coreKey"]]
            return None

        if confirmed_canonicals:
            project_lift_vocab = set(confirmed_canonicals) | set(alias_to_canonical.keys())
        else:
            if len(project_lift_vocab) == 1:
                only_lift = next(iter(project_lift_vocab))
                for sap in all_packet_sap_nums:
                    if sap not in sap_to_lift_alias:
                        sap_to_lift_alias[sap] = only_lift

        # Pass 2: Resolve per-page lift ownership and Similar To rules using project_lift_vocab.
        emit_progress(
            "DISCOVER_PASS2",
            total_disc_pages,
            total_disc_pages,
            "Resolving per-sheet elevator ownership and Similar-To rules...",
        )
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

            def _dedupe_canon_list(items: List[str]) -> List[str]:
                out: List[str] = []
                for item in items:
                    c = _canon_lift(item)
                    if c and c not in out:
                        out.append(c)
                return out

            elevator_ids = _dedupe_canon_list(elevator_ids)
            contract_elevator_ids = _dedupe_canon_list(contract_elevator_ids)
            for rule in similar_rules:
                if rule.get("coveredLiftIds"):
                    rule["coveredLiftIds"] = _dedupe_canon_list(rule["coveredLiftIds"])
                if rule.get("primaryLiftId"):
                    rule["primaryLiftId"] = _canon_lift(rule["primaryLiftId"])

            # Anti-phantom lock when confirmedRoster is provided
            reasons_out = list(rec["reasons"])
            if confirmed_canonicals:
                filtered_out: List[str] = []
                locked_elev: List[str] = []
                for tok in elevator_ids:
                    resolved = _resolve_confirmed_token(tok)
                    if resolved and resolved not in locked_elev:
                        locked_elev.append(resolved)
                    elif not resolved and tok not in filtered_out:
                        filtered_out.append(tok)
                locked_contract: List[str] = []
                for tok in contract_elevator_ids:
                    resolved = _resolve_confirmed_token(tok)
                    if resolved and resolved not in locked_contract:
                        locked_contract.append(resolved)
                    elif not resolved and tok not in filtered_out:
                        filtered_out.append(tok)
                if not locked_elev and len(confirmed_canonicals) == 1 and sheet_cat != "UNKNOWN_NEEDS_REVIEW":
                    only_conf = next(iter(confirmed_canonicals))
                    locked_elev = [only_conf]
                    if not locked_contract:
                        locked_contract = [only_conf]
                if filtered_out:
                    reasons_out.append(
                        f"Filtered unconfirmed lift token(s) against confirmed roster: {', '.join(filtered_out)}"
                    )
                elevator_ids = locked_elev
                contract_elevator_ids = locked_contract
                for rule in similar_rules:
                    if rule.get("coveredLiftIds"):
                        r_out: List[str] = []
                        for tok in rule["coveredLiftIds"]:
                            res_tok = _resolve_confirmed_token(tok)
                            if res_tok and res_tok not in r_out:
                                r_out.append(res_tok)
                        rule["coveredLiftIds"] = r_out
                    if rule.get("primaryLiftId"):
                        rule["primaryLiftId"] = _resolve_confirmed_token(rule["primaryLiftId"])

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
                    "reasons": reasons_out,
                }
            )

        return {"ok": True, "pages": discovered}
    finally:
        doc.close()
