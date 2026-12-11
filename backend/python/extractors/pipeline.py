import logging
import math
import os
import re
from typing import Any, Dict, List, Optional

os.environ.setdefault("OMP_NUM_THREADS", "2")

import fitz  # PyMuPDF  # noqa: E402

logging.getLogger("RapidOCR").setLevel(logging.ERROR)
from rapidocr import RapidOCR  # noqa: E402

from extractors.callouts_and_msl import (
    extract_dimension_and_hardware_callouts,
    extract_m_and_s_layout_features,
    parse_description_of_items_table,
)
from extractors.floor_chart import (
    _find_floor_no_headers,
    parse_single_floor_chart_strip,
)
from extractors.spec_tables import (
    parse_authority_clearance_table,
    parse_reaction_loads_tables,
    parse_spec_table_from_tokens,
)
from extractors.tokens import (
    SpatialToken,
    cluster_1d_centers,
    collect_native_and_annot_tokens,
    ocr_bgr_to_tokens,
    render_crop_bgr,
)


class _LazyRapidOCR:
    """Defer loading ONNX RapidOCR models until a scanned/crop OCR pass actually runs."""

    def __init__(self) -> None:
        self._engine: Optional[RapidOCR] = None

    def __call__(self, img: Any) -> Any:
        if self._engine is None:
            self._engine = RapidOCR(params={"Global.use_cls": False, "Global.log_level": "error"})
        return self._engine(img)


def extract_page_structured(
    page: fitz.Page,
    page_cfg: Dict[str, Any],
    slot: str,
    ocr_engine: Any,
) -> Dict[str, Any]:
    page_number = int(page_cfg["pageNumber"])
    sheet_category = str(page_cfg.get("sheetCategory") or "UNKNOWN_NEEDS_REVIEW")
    sheet_code = page_cfg.get("sheetCode")
    rotation_deg = int(page_cfg.get("rotationDeg") or 0)
    skew_deg = float(page_cfg.get("skewDeg") or 0.0)
    default_elevators = [str(e) for e in (page_cfg.get("elevatorIds") or [])]

    native_tokens, digital_annotations, bulk_cad_square = collect_native_and_annot_tokens(
        page, rotation_deg
    )

    has_dense_cad_tokens = bulk_cad_square or len(native_tokens) >= 25
    all_tokens = list(native_tokens)
    spec_params: List[Dict[str, Any]] = []
    dimension_callouts: List[Dict[str, Any]] = []
    floor_charts: List[Dict[str, Any]] = []
    warnings: List[str] = []

    used_ocr = False

    if sheet_category == "G_SHEET" or any(
        "technical specification" in t.text.lower() for t in native_tokens
    ):
        if has_dense_cad_tokens:
            spec_method = "CAD_ANNOT_TEXT" if bulk_cad_square else "NATIVE_TEXT"
            spec_params = parse_spec_table_from_tokens(
                native_tokens, page_number, default_elevators, spec_method
            )
        else:
            used_ocr = True
            table_box = (0.015, 0.02, 0.48, 0.89)
            table_bgr = render_crop_bgr(
                page, table_box, rotation_deg, skew_deg, scale=3.4, max_side=2600
            )
            table_tokens = ocr_bgr_to_tokens(ocr_engine, table_bgr, region_box=table_box)
            all_tokens.extend(table_tokens)
            spec_params = parse_spec_table_from_tokens(
                table_tokens, page_number, default_elevators, "RAPIDOCR_CROP"
            )

    if sheet_category == "LAYOUT_A_SHEET" or any(
        "headroom & pit" in t.text.lower() for t in all_tokens
    ):
        if has_dense_cad_tokens:
            auth_method = "CAD_ANNOT_TEXT" if bulk_cad_square else "NATIVE_TEXT"
            spec_params.extend(
                parse_authority_clearance_table(native_tokens, page_number, default_elevators, auth_method)
            )
        else:
            used_ocr = True
            auth_box = (0.73, 0.48, 0.995, 0.82)
            auth_bgr = render_crop_bgr(
                page, auth_box, rotation_deg, skew_deg, scale=3.6, max_side=2400
            )
            auth_tokens = ocr_bgr_to_tokens(ocr_engine, auth_bgr, region_box=auth_box)
            all_tokens.extend(auth_tokens)
            spec_params.extend(
                parse_authority_clearance_table(auth_tokens, page_number, default_elevators, "RAPIDOCR_CROP")
            )

    if sheet_category == "LAYOUT_B_SHEET":
        if has_dense_cad_tokens:
            rx_method = "CAD_ANNOT_TEXT" if bulk_cad_square else "NATIVE_TEXT"
            spec_params.extend(
                parse_reaction_loads_tables(native_tokens, page_number, default_elevators, rx_method)
            )
        else:
            used_ocr = True
            rx_box = (0.75, 0.34, 0.995, 0.72)
            rx_bgr = render_crop_bgr(
                page, rx_box, rotation_deg, skew_deg, scale=3.6, max_side=2400
            )
            rx_tokens = ocr_bgr_to_tokens(ocr_engine, rx_bgr, region_box=rx_box)
            all_tokens.extend(rx_tokens)
            spec_params.extend(
                parse_reaction_loads_tables(rx_tokens, page_number, default_elevators, "RAPIDOCR_CROP")
            )

    should_check_floor_chart = (
        sheet_category in ("FLOOR_CHART", "LAYOUT_B_SHEET", "I_SHEET", "G_SHEET")
        or any(re.search(r"floor\s*n[o0]|landing call and", t.text, re.I) for t in all_tokens)
    )
    if should_check_floor_chart:
        if has_dense_cad_tokens:
            fc_method = "CAD_ANNOT_TEXT" if bulk_cad_square else "NATIVE_TEXT"
            hdrs = _find_floor_no_headers(all_tokens)
            x_clusters = cluster_1d_centers([h.cx for h in hdrs], gap=0.05)
            for idx, xc in enumerate(x_clusters):
                left_x = max(0.0, xc - 0.115) if idx == 0 else max(xc - 0.025, (x_clusters[idx - 1] + xc) * 0.5)
                right_x = min(1.0, xc + 0.125) if idx + 1 == len(x_clusters) else min(x_clusters[idx + 1] - 0.012, xc + 0.125)
                strip_toks = [t for t in all_tokens if left_x <= t.cx <= right_x]
                fc = parse_single_floor_chart_strip(
                    strip_toks, page_number, idx, default_elevators, fc_method
                )
                if fc:
                    floor_charts.append(fc)
        else:
            used_ocr = True
            if sheet_category in ("FLOOR_CHART", "LAYOUT_B_SHEET"):
                hdr_tokens: List[SpatialToken] = []
                for half_box in ((0.01, 0.02, 0.54, 0.14), (0.48, 0.02, 0.99, 0.14)):
                    h_bgr = render_crop_bgr(
                        page, half_box, rotation_deg, skew_deg, scale=3.6, max_side=2200
                    )
                    hdr_tokens.extend(ocr_bgr_to_tokens(ocr_engine, h_bgr, region_box=half_box))
                all_tokens.extend(hdr_tokens)
                hdrs = _find_floor_no_headers(hdr_tokens)
            else:
                coarse_bgr = render_crop_bgr(
                    page, (0.0, 0.0, 1.0, 1.0), rotation_deg, skew_deg, scale=2.2, max_side=2200
                )
                coarse_tokens = ocr_bgr_to_tokens(ocr_engine, coarse_bgr)
                all_tokens.extend(coarse_tokens)
                hdrs = _find_floor_no_headers(coarse_tokens)

            x_clusters = cluster_1d_centers([h.cx for h in hdrs], gap=0.05)
            for idx, xc in enumerate(x_clusters):
                if idx == 0:
                    left_x = max(0.0, xc - 0.115)
                else:
                    dx_prev = xc - x_clusters[idx - 1]
                    left_x = (
                        max(x_clusters[idx - 1] + 0.085, xc - 0.115)
                        if dx_prev < 0.23
                        else max(xc - 0.115, (x_clusters[idx - 1] + xc) * 0.5)
                    )
                if idx + 1 == len(x_clusters):
                    right_x = min(1.0, xc + 0.13)
                else:
                    dx_next = x_clusters[idx + 1] - xc
                    right_x = (
                        min(xc + 0.095, x_clusters[idx + 1] - 0.102)
                        if dx_next < 0.23
                        else min(x_clusters[idx + 1] - 0.015, xc + 0.13)
                    )
                strip_box = (left_x, 0.02, right_x, 0.84)
                strip_bgr = render_crop_bgr(
                    page, strip_box, rotation_deg, skew_deg, scale=3.6, max_side=2700
                )
                strip_tokens = ocr_bgr_to_tokens(ocr_engine, strip_bgr, region_box=strip_box)
                all_tokens.extend(strip_tokens)
                fc = parse_single_floor_chart_strip(
                    strip_tokens, page_number, idx, default_elevators, "RAPIDOCR_CROP"
                )
                if fc:
                    floor_charts.append(fc)

    if not has_dense_cad_tokens:
        if not used_ocr:
            used_ocr = True
            full_bgr = render_crop_bgr(
                page, (0.0, 0.0, 1.0, 1.0), rotation_deg, skew_deg, scale=2.2, max_side=2200
            )
            all_tokens.extend(ocr_bgr_to_tokens(ocr_engine, full_bgr))
        elif sheet_category == "G_SHEET":
            rest_box = (0.48, 0.02, 0.99, 0.96)
            rest_bgr = render_crop_bgr(
                page, rest_box, rotation_deg, skew_deg, scale=2.0, max_side=2000
            )
            all_tokens.extend(ocr_bgr_to_tokens(ocr_engine, rest_bgr, region_box=rest_box))
        elif sheet_category in ("FLOOR_CHART", "LAYOUT_B_SHEET"):
            full_bgr = render_crop_bgr(
                page, (0.0, 0.0, 1.0, 1.0), rotation_deg, skew_deg, scale=2.0, max_side=2000
            )
            all_tokens.extend(ocr_bgr_to_tokens(ocr_engine, full_bgr))

    if sheet_category == "I_SHEET" and not has_dense_cad_tokens:
        rx_hints = [
            t
            for t in all_tokens
            if re.search(r"maximum\s*reaction|reaction\s*loads|\brm[5-9]\b|\brm10\b", t.text, re.I)
        ]
        if rx_hints:
            rx_cx = sum(t.cx for t in rx_hints) / len(rx_hints)
            rx_cy = sum(t.cy for t in rx_hints) / len(rx_hints)
            i_rx_box = (
                max(0.02, rx_cx - 0.14),
                max(0.05, rx_cy - 0.08),
                min(0.98, rx_cx + 0.18),
                min(0.95, rx_cy + 0.18),
            )
            i_rx_bgr = render_crop_bgr(
                page, i_rx_box, rotation_deg, skew_deg, scale=4.0, max_side=2400
            )
            i_rx_tokens = ocr_bgr_to_tokens(ocr_engine, i_rx_bgr, region_box=i_rx_box)
            all_tokens.extend(i_rx_tokens)
            spec_params.extend(
                parse_reaction_loads_tables(i_rx_tokens, page_number, default_elevators, "RAPIDOCR_CROP")
            )
    elif sheet_category == "I_SHEET" and has_dense_cad_tokens:
        spec_params.extend(
            parse_reaction_loads_tables(all_tokens, page_number, default_elevators, "NATIVE_TEXT")
        )

    callout_method = (
        "CAD_ANNOT_TEXT"
        if bulk_cad_square
        else ("RAPIDOCR_CROP" if used_ocr else "NATIVE_TEXT")
    )

    if sheet_category in ("LANDING_DRAWING", "CAR_INTERIOR_DRAWING", "COP_DRAWING") or any(
        "description of item" in t.text.lower() for t in all_tokens
    ):
        desc_params = parse_description_of_items_table(
            page,
            all_tokens,
            page_number,
            default_elevators,
            ocr_engine,
            rotation_deg,
            skew_deg,
            callout_method,
        )
        spec_params.extend(desc_params)

    ms_params, ms_extra_tokens = extract_m_and_s_layout_features(
        page,
        sheet_category,
        all_tokens,
        page_number,
        default_elevators,
        ocr_engine,
        rotation_deg,
        skew_deg,
        callout_method,
    )
    if ms_extra_tokens:
        all_tokens = [
            t
            for t in all_tokens
            if not (t.cx <= 0.14 and 0.08 <= t.cy <= 0.45 and re.search(r"(?:ch|hh|h\d|ss|0∠|0hz)", t.text, re.I))
        ] + ms_extra_tokens
    spec_params.extend(ms_params)

    dimension_callouts = extract_dimension_and_hardware_callouts(
        all_tokens, page_number, default_elevators, callout_method
    )

    for da in digital_annotations:
        rx = (da["rectNorm"][0] + da["rectNorm"][2]) * 0.5
        ry = (da["rectNorm"][1] + da["rectNorm"][3]) * 0.5
        nearby = []
        for t in all_tokens:
            if not t.text or t.text == da["content"]:
                continue
            d = math.hypot(t.cx - rx, t.cy - ry)
            if d <= 0.14:
                nearby.append((d, t.text))
        nearby.sort(key=lambda item: item[0])
        ctx: List[str] = []
        for _, txt in nearby:
            if txt not in ctx:
                ctx.append(txt)
            if len(ctx) >= 5:
                break
        da["nearestCadContext"] = ctx

    if has_dense_cad_tokens and digital_annotations:
        page_method = "HYBRID"
    elif bulk_cad_square:
        page_method = "CAD_ANNOT_TEXT"
    elif used_ocr and native_tokens:
        page_method = "HYBRID"
    elif used_ocr:
        page_method = "RAPIDOCR_CROP"
    else:
        page_method = "NATIVE_TEXT"

    if sheet_category == "G_SHEET" and len(spec_params) == 0:
        warnings.append(
            f"G-Sheet page {page_number}: TECHNICAL SPECIFICATION table rows were sparse or obscured."
        )
    if sheet_category == "FLOOR_CHART" and len(floor_charts) == 0:
        warnings.append(
            f"Floor Chart page {page_number}: Could not anchor Floor NO / Floor Distance headers."
        )

    return {
        "slot": slot,
        "pageNumber": page_number,
        "sheetCategory": sheet_category,
        "sheetCode": sheet_code,
        "extractionMethod": page_method,
        "specParams": spec_params,
        "dimensionCallouts": dimension_callouts,
        "floorCharts": floor_charts,
        "digitalAnnotations": digital_annotations,
        "warnings": warnings,
    }


def extract_project_specs(payload: Dict[str, Any]) -> Dict[str, Any]:
    ocr_engine = _LazyRapidOCR()

    results: Dict[str, List[Dict[str, Any]]] = {"slPages": [], "approvedPages": []}
    for slot_key, pdf_key, out_key in [
        ("slPdf", "slPdfPath", "slPages"),
        ("approvedPdf", "approvedPdfPath", "approvedPages"),
    ]:
        pdf_path = str(payload.get(pdf_key) or "")
        pages_cfg = payload.get(out_key) or []
        if not pdf_path or not pages_cfg:
            continue
        doc = fitz.open(pdf_path)
        try:
            for p_cfg in pages_cfg:
                pno = int(p_cfg["pageNumber"])
                if pno < 1 or pno > len(doc):
                    continue
                results[out_key].append(
                    extract_page_structured(doc[pno - 1], p_cfg, slot_key, ocr_engine)
                )
        finally:
            doc.close()

    return {
        "ok": True,
        "slPages": results["slPages"],
        "approvedPages": results["approvedPages"],
    }
