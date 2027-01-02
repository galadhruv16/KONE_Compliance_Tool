import logging
import math
import os
import re
from typing import Any, Dict, List, Optional, Tuple

os.environ.setdefault("OMP_NUM_THREADS", "2")

import fitz  # PyMuPDF  # noqa: E402

from pdf_utils import create_rapidocr, emit_progress  # noqa: E402

from extractors.callouts_and_msl import (
    extract_b_sheet_shaft_specs,
    extract_dimension_and_hardware_callouts,
    extract_m_and_s_layout_features,
    parse_description_of_items_table,
    verify_and_recover_page_dimensions,
)
from extractors.floor_chart import (
    _find_floor_no_headers,
    locate_floor_chart_strip_boxes,
    parse_single_floor_chart_strip,
)
from extractors.markup_gate import scan_page_visual_markups
from extractors.spec_tables import (
    parse_spec_table_from_tokens,
)
from extractors.table_grid import find_spec_table_grid
from extractors.tokens import (
    SpatialToken,
    cluster_1d_centers,
    collect_native_and_annot_tokens,
    is_garbled_text_layer,
    merge_ocr_tokens_without_native_overlap,
    ocr_bgr_dual_orientation,
    ocr_bgr_tiled_dual_orientation,
    ocr_bgr_to_tokens,
    ocr_flags,
    render_crop_bgr,
)
from extractors.vision_client import (
    VisionClient,
    resolve_vision_config,
    transcribe_markup_crops,
    verify_and_recover_dim_view,
    verify_and_recover_gsheet_specs,
)


class _LazyRapidOCR:
    """Defer loading ONNX RapidOCR models until a scanned/crop OCR pass actually runs."""

    def __init__(self) -> None:
        self._engine: Optional[Any] = None

    def __call__(self, img: Any, **kwargs: Any) -> Any:
        if self._engine is None:
            self._engine = create_rapidocr(use_det=True, use_cls=False, use_rec=True)
        use_det = kwargs.pop("use_det", True)
        use_cls = kwargs.pop("use_cls", False)
        use_rec = kwargs.pop("use_rec", True)
        with ocr_flags(self._engine, use_det=use_det, use_cls=use_cls, use_rec=use_rec):
            return self._engine(img, use_det=use_det, use_cls=use_cls, use_rec=use_rec, **kwargs)


_FC_HINT_RE = re.compile(
    r"floor\s*(?:n[o0]|m[ao]rk|dist)|service\s*floor|served\s*floor|main\s*floor|landing\s*call",
    re.I,
)

_DIMENSIONAL_VIEWS = frozenset(
    {
        "CAR_SHAFT_PLAN",
        "LIFT_SECTION_VIEW",
        "CAR_SHAFT_SECTION",
        "MACHINE_ROOM_PLAN",
        "AUTHORITY_CLEARANCE_TABLE",
        "BUILDER_PIT_FORCES",
        "LANDING_OPENING_VIEW",
        "FLOOR_CHART_SCHEDULE",
    }
)
_NON_FC_DIM_VIEWS = _DIMENSIONAL_VIEWS - {"FLOOR_CHART_SCHEDULE"}


def extract_page_structured(
    page: fitz.Page,
    page_cfg: Dict[str, Any],
    slot: str,
    ocr_engine: Any,
    vision_client: Optional[VisionClient] = None,
) -> Dict[str, Any]:
    page_number = int(page_cfg["pageNumber"])
    sheet_category = str(page_cfg.get("sheetCategory") or "UNKNOWN_NEEDS_REVIEW")
    sheet_code = page_cfg.get("sheetCode")
    sub_views = [str(v) for v in (page_cfg.get("subViews") or [])]
    sub_view_set = set(sub_views)
    has_dim_view = any(v in _DIMENSIONAL_VIEWS for v in sub_view_set)
    has_non_fc_dim_view = any(v in _NON_FC_DIM_VIEWS for v in sub_view_set)
    rotation_deg = int(page_cfg.get("rotationDeg") or 0)
    skew_deg = float(page_cfg.get("skewDeg") or 0.0)
    default_elevators = [str(e) for e in (page_cfg.get("elevatorIds") or [])]
    confirmed_roster = page_cfg.get("confirmedRoster")

    native_tokens, digital_annotations, bulk_cad_square = collect_native_and_annot_tokens(
        page, rotation_deg
    )

    garbled_text = is_garbled_text_layer(native_tokens)
    has_dense_cad_tokens = (not garbled_text) and (bulk_cad_square or len(native_tokens) >= 25)
    all_tokens = [] if garbled_text else list(native_tokens)
    spec_params: List[Dict[str, Any]] = []
    dimension_callouts: List[Dict[str, Any]] = []
    floor_charts: List[Dict[str, Any]] = []
    warnings: List[str] = []
    if garbled_text:
        warnings.append(
            f"Page {page_number}: Garbled or corrupted native text layer detected — fell back to visual OCR."
        )
    gsheet_table_box: Optional[Tuple[float, float, float, float]] = None

    used_ocr = False
    full_page_ocr_done = False
    tiled_dual_ocr_done = False

    if (
        sheet_category == "G_SHEET"
        or "TECH_SPEC_TABLE" in sub_view_set
        or any("technical specification" in t.text.lower() for t in native_tokens)
    ):
        spec_table_grid = find_spec_table_grid(page, rotation_deg, skew_deg)
        if has_dense_cad_tokens:
            spec_method = "CAD_ANNOT_TEXT" if bulk_cad_square else "NATIVE_TEXT"
            spec_params = parse_spec_table_from_tokens(
                native_tokens,
                page_number,
                default_elevators,
                spec_method,
                warnings=warnings,
                table_grid=spec_table_grid,
                confirmed_roster=confirmed_roster,
            )
        if not spec_params:
            used_ocr = True
            full_page_ocr_done = True
            if spec_table_grid is not None:
                gx0, gy0, gx1, gy1 = spec_table_grid["bbox"]
                table_box = (
                    max(0.0, gx0 - 0.015),
                    max(0.0, gy0 - 0.03),
                    min(1.0, gx1 + 0.015),
                    min(1.0, gy1 + 0.015),
                )
            else:
                table_box = (0.015, 0.02, 0.52, 0.90)
            gsheet_table_box = table_box

            table_bgr = render_crop_bgr(
                page, table_box, rotation_deg, skew_deg, scale=3.4, max_side=2600
            )
            table_tokens = ocr_bgr_to_tokens(ocr_engine, table_bgr, region_box=table_box)
            all_tokens.extend(table_tokens)

            rest_tokens: List[SpatialToken] = []
            rest_strips: List[Tuple[float, float, float, float]] = []
            if spec_table_grid is not None:
                if table_box[0] > 0.14:
                    rest_strips.append((0.01, 0.02, table_box[0], 0.96))
                if table_box[2] < 0.92:
                    rest_strips.append((table_box[2], 0.02, 0.99, 0.96))
                if table_box[1] > 0.18:
                    rest_strips.append((table_box[0], 0.02, table_box[2], table_box[1]))
                if table_box[3] < 0.80:
                    rest_strips.append((table_box[0], table_box[3], table_box[2], 0.96))
            else:
                rest_strips.append((0.48, 0.02, 0.99, 0.96))

            for rbox in rest_strips:
                rest_bgr = render_crop_bgr(
                    page, rbox, rotation_deg, skew_deg, scale=2.4, max_side=2400
                )
                r_toks = ocr_bgr_to_tokens(ocr_engine, rest_bgr, region_box=rbox)
                rest_tokens.extend(r_toks)
            all_tokens.extend(rest_tokens)

            spec_parse_tokens = (
                table_tokens
                if spec_table_grid is not None
                else table_tokens
                + merge_ocr_tokens_without_native_overlap(table_tokens, rest_tokens, iou_threshold=0.35)
            )
            spec_params = parse_spec_table_from_tokens(
                spec_parse_tokens,
                page_number,
                default_elevators,
                "RAPIDOCR_CROP",
                cell_recrop_ctx=(page, rotation_deg, skew_deg, ocr_engine),
                warnings=warnings,
                table_grid=spec_table_grid,
                confirmed_roster=confirmed_roster,
            )

    if has_dense_cad_tokens:
        should_check_native_fc = (
            sheet_category in ("FLOOR_CHART", "LAYOUT_B_SHEET", "I_SHEET", "G_SHEET")
            or "FLOOR_CHART_SCHEDULE" in sub_view_set
            or any(_FC_HINT_RE.search(t.text) for t in all_tokens)
        )
        if should_check_native_fc:
            fc_method = "CAD_ANNOT_TEXT" if bulk_cad_square else "NATIVE_TEXT"
            hdrs = _find_floor_no_headers(all_tokens)
            y_bands: List[List[SpatialToken]] = []
            for h in sorted(hdrs, key=lambda t: (t.cy, t.cx)):
                if not y_bands or abs(h.cy - y_bands[-1][0].cy) > 0.18:
                    y_bands.append([h])
                else:
                    y_bands[-1].append(h)
            strip_seq = 0
            for b_idx, band in enumerate(y_bands):
                band_y = sum(h.cy for h in band) / len(band)
                top_y = max(0.0, band_y - 0.16)
                bot_y = (
                    (sum(h.cy for h in y_bands[b_idx + 1]) / len(y_bands[b_idx + 1])) - 0.12
                    if b_idx + 1 < len(y_bands)
                    else 1.0
                )
                x_clusters = cluster_1d_centers([h.cx for h in band], gap=0.05)
                for idx, xc in enumerate(x_clusters):
                    left_x = max(0.0, xc - 0.115) if idx == 0 else max(xc - 0.025, (x_clusters[idx - 1] + xc) * 0.5)
                    dist_hdr_x1 = max(
                        (
                            t.x1
                            for t in all_tokens
                            if abs(t.cy - band_y) <= 0.03
                            and xc < t.cx <= (x_clusters[idx + 1] - 0.012 if idx + 1 < len(x_clusters) else xc + 0.30)
                            and re.search(r"fl[o0][oe]r\s*d[il]st", t.text, re.I)
                        ),
                        default=0.0,
                    )
                    base_right = max(xc + 0.125, dist_hdr_x1 + 0.04 if dist_hdr_x1 > 0.0 else 0.0)
                    right_x = min(1.0, base_right) if idx + 1 == len(x_clusters) else min(x_clusters[idx + 1] - 0.012, base_right)
                    strip_toks = [
                        t
                        for t in all_tokens
                        if left_x <= t.cx <= right_x and top_y <= t.cy <= bot_y
                    ]
                    fc = parse_single_floor_chart_strip(
                        strip_toks, page_number, strip_seq, default_elevators, fc_method
                    )
                    if fc:
                        floor_charts.append(fc)
                        strip_seq += 1
    has_vector_only_fc_canvas = (
        has_dense_cad_tokens
        and (sheet_category == "FLOOR_CHART" or "FLOOR_CHART_SCHEDULE" in sub_view_set)
        and not bulk_cad_square
        and not any(_FC_HINT_RE.search(t.text) for t in native_tokens)
        and len(page.get_drawings()) >= 800
    )

    if not floor_charts:
        should_locate_scanned_fc = False
        coarse_bgr = None
        coarse_tokens: List[SpatialToken] = []

        if (sheet_category == "G_SHEET" or "TECH_SPEC_TABLE" in sub_view_set) and (
            has_dense_cad_tokens or full_page_ocr_done
        ):
            if "FLOOR_CHART_SCHEDULE" in sub_view_set or any(
                _FC_HINT_RE.search(t.text) for t in all_tokens
            ):
                should_locate_scanned_fc = True
                coarse_bgr = render_crop_bgr(
                    page, (0.0, 0.0, 1.0, 1.0), rotation_deg, skew_deg, scale=2.2, max_side=2400
                )
                coarse_tokens = list(all_tokens)
        elif (
            not has_dense_cad_tokens
            and (
                sheet_category in ("FLOOR_CHART", "LAYOUT_B_SHEET", "I_SHEET", "LAYOUT_A_SHEET")
                or "FLOOR_CHART_SCHEDULE" in sub_view_set
                or has_dim_view
                or any(_FC_HINT_RE.search(t.text) for t in all_tokens)
            )
        ) or has_vector_only_fc_canvas:
            used_ocr = True
            full_page_ocr_done = True
            if (
                sheet_category in ("I_SHEET", "LAYOUT_A_SHEET", "LAYOUT_B_SHEET")
                or has_dim_view
            ):
                tiled_dual_ocr_done = True
                coarse_tokens = ocr_bgr_tiled_dual_orientation(
                    ocr_engine,
                    page,
                    rotation_deg,
                    skew_deg,
                    grid=(2, 2),
                    overlap=0.12,
                    tile_scale=3.0,
                    tile_max_side=2200,
                    dual_fn=ocr_bgr_dual_orientation,
                )
            else:
                coarse_bgr = render_crop_bgr(
                    page, (0.0, 0.0, 1.0, 1.0), rotation_deg, skew_deg, scale=2.2, max_side=2400
                )
                coarse_tokens = ocr_bgr_to_tokens(ocr_engine, coarse_bgr)
            all_tokens.extend(coarse_tokens)
            if (
                sheet_category == "FLOOR_CHART"
                or "FLOOR_CHART_SCHEDULE" in sub_view_set
                or any(_FC_HINT_RE.search(t.text) for t in coarse_tokens)
            ):
                should_locate_scanned_fc = True

        if should_locate_scanned_fc:
            if coarse_bgr is None:
                coarse_bgr = render_crop_bgr(
                    page, (0.0, 0.0, 1.0, 1.0), rotation_deg, skew_deg, scale=2.2, max_side=2400
                )
            strip_boxes, extra_hdr_toks = locate_floor_chart_strip_boxes(
                page,
                rotation_deg,
                skew_deg,
                ocr_engine,
                coarse_bgr,
                coarse_tokens,
                sheet_category,
                sub_views=sub_views,
            )
            all_tokens.extend(extra_hdr_toks)
            for idx, strip_box in enumerate(strip_boxes):
                strip_bgr = render_crop_bgr(
                    page, strip_box, rotation_deg, skew_deg, scale=3.6, max_side=2700
                )
                strip_tokens = ocr_bgr_to_tokens(ocr_engine, strip_bgr, region_box=strip_box)
                all_tokens.extend(strip_tokens)
                fc = parse_single_floor_chart_strip(
                    strip_tokens,
                    page_number,
                    idx,
                    default_elevators,
                    "RAPIDOCR_CROP",
                    row_verify_ctx=(page, rotation_deg, skew_deg, ocr_engine),
                )
                if fc:
                    floor_charts.append(fc)

    if not has_dense_cad_tokens and not used_ocr:
        used_ocr = True
        full_page_ocr_done = True
        full_bgr = render_crop_bgr(
            page, (0.0, 0.0, 1.0, 1.0), rotation_deg, skew_deg, scale=2.2, max_side=2200
        )
        all_tokens.extend(ocr_bgr_to_tokens(ocr_engine, full_bgr))

    callout_method = (
        "CAD_ANNOT_TEXT"
        if bulk_cad_square
        else ("RAPIDOCR_CROP" if used_ocr else "NATIVE_TEXT")
    )

    if not spec_params and (
        "TECH_SPEC_TABLE" in sub_view_set
        or any("technical specification" in t.text.lower() for t in all_tokens)
    ):
        late_grid = find_spec_table_grid(page, rotation_deg, skew_deg)
        spec_params = parse_spec_table_from_tokens(
            all_tokens,
            page_number,
            default_elevators,
            callout_method,
            cell_recrop_ctx=(page, rotation_deg, skew_deg, ocr_engine) if used_ocr else None,
            warnings=warnings,
            table_grid=late_grid,
            confirmed_roster=confirmed_roster,
        )

    if (
        sheet_category in ("LANDING_DRAWING", "CAR_INTERIOR_DRAWING", "COP_DRAWING")
        or "CAR_INTERIOR_ITEMS" in sub_view_set
        or "COP_PANEL_VIEW" in sub_view_set
        or any("description of item" in t.text.lower() for t in all_tokens)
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
            sheet_category=sheet_category,
            sub_views=sub_views,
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
        sub_views=sub_views,
    )
    if ms_extra_tokens:
        all_tokens = [
            t
            for t in all_tokens
            if not (t.cx <= 0.14 and 0.08 <= t.cy <= 0.45 and re.search(r"(?:ch|hh|h\d|ss|0∠|0hz)", t.text, re.I))
        ] + ms_extra_tokens
    spec_params.extend(ms_params)

    dimension_callouts = extract_dimension_and_hardware_callouts(
        all_tokens,
        page_number,
        default_elevators,
        callout_method,
        sheet_category=sheet_category,
        sub_views=sub_views,
    )
    dense_native_fc_no_vectors = (
        sheet_category == "FLOOR_CHART"
        and has_dense_cad_tokens
        and not bulk_cad_square
        and len(page.get_drawings()) < 800
        and not has_non_fc_dim_view
    )
    min_expected_dims = (
        4
        if (
            sheet_category == "I_SHEET"
            or any(
                v in sub_view_set
                for v in ("CAR_SHAFT_PLAN", "LIFT_SECTION_VIEW", "CAR_SHAFT_SECTION")
            )
        )
        else 1
    )
    needs_dim_ocr_fallback = (
        not tiled_dual_ocr_done
        and not dense_native_fc_no_vectors
        and (
            has_dense_cad_tokens
            or sheet_category == "UNKNOWN_NEEDS_REVIEW"
            or has_dim_view
        )
        and (
            sheet_category in ("I_SHEET", "LAYOUT_A_SHEET", "LAYOUT_B_SHEET", "UNKNOWN_NEEDS_REVIEW")
            or has_dim_view
        )
        and len(dimension_callouts) < min_expected_dims
    )
    if needs_dim_ocr_fallback:
        used_ocr = True
        full_page_ocr_done = True
        tiled_dual_ocr_done = True
        dim_fallback_tokens = ocr_bgr_tiled_dual_orientation(
            ocr_engine,
            page,
            rotation_deg,
            skew_deg,
            grid=(2, 2),
            overlap=0.12,
            tile_scale=3.0,
            tile_max_side=2200,
            dual_fn=ocr_bgr_dual_orientation,
        )
        all_tokens.extend(
            merge_ocr_tokens_without_native_overlap(
                all_tokens, dim_fallback_tokens, iou_threshold=0.3
            )
        )
        callout_method = "RAPIDOCR_CROP"
        dimension_callouts = extract_dimension_and_hardware_callouts(
            all_tokens,
            page_number,
            default_elevators,
            callout_method,
            sheet_category=sheet_category,
            sub_views=sub_views,
        )
    if (
        sheet_category in ("I_SHEET", "LAYOUT_A_SHEET", "LAYOUT_B_SHEET", "G_SHEET", "UNKNOWN_NEEDS_REVIEW")
        or has_dim_view
    ):
        dimension_callouts = verify_and_recover_page_dimensions(
            page,
            all_tokens,
            dimension_callouts,
            page_number,
            default_elevators,
            rotation_deg,
            skew_deg,
            ocr_engine,
            callout_method,
            sheet_category=sheet_category,
            sub_views=sub_views,
        )

    b_equip_inventory: List[Dict[str, Any]] = []
    if (
        sheet_category in ("LAYOUT_B_SHEET", "I_SHEET")
        or any(
            v in sub_view_set
            for v in ("BUILDER_PIT_FORCES", "BUILDER_GUIDE_RAILS", "LIFT_SECTION_VIEW")
        )
    ):
        spec_params.extend(
            extract_b_sheet_shaft_specs(
                all_tokens,
                page_number,
                default_elevators,
                callout_method,
                sheet_category=sheet_category,
                sub_views=sub_views,
            )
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

    if has_dense_cad_tokens and (digital_annotations or used_ocr):
        page_method = "HYBRID"
    elif bulk_cad_square:
        page_method = "CAD_ANNOT_TEXT"
    elif used_ocr and native_tokens:
        page_method = "HYBRID"
    elif used_ocr:
        page_method = "RAPIDOCR_CROP"
    else:
        page_method = "NATIVE_TEXT"

    visual_markups: List[Dict[str, Any]] = []
    if slot == "approvedPdf":
        try:
            visual_markups = scan_page_visual_markups(
                page,
                rotation_deg,
                skew_deg,
                page_number,
                spec_params,
                dimension_callouts,
                slot=slot,
            )
        except Exception as exc:
            warnings.append(
                f"Page {page_number}: visual markup gate failed ({type(exc).__name__})."
            )

    if vision_client is not None and vision_client.enabled:
        if visual_markups:
            visual_markups = transcribe_markup_crops(
                page, rotation_deg, skew_deg, visual_markups, default_elevators, vision_client
            )
        has_ink_overlap = any(bool(m.get("overlappingParamKeys")) for m in visual_markups)
        is_gsheet_page = sheet_category == "G_SHEET" or "TECH_SPEC_TABLE" in sub_view_set
        if is_gsheet_page and (not has_dense_cad_tokens or used_ocr):
            v_box = gsheet_table_box or (0.015, 0.02, 0.52, 0.90)
            spec_params = verify_and_recover_gsheet_specs(
                page,
                rotation_deg,
                skew_deg,
                v_box,
                spec_params,
                default_elevators,
                page_number,
                vision_client,
                has_ink_overlap=has_ink_overlap,
            )
        is_dim_page = sheet_category in ("I_SHEET", "LAYOUT_A_SHEET") or has_non_fc_dim_view
        if is_dim_page and (not has_dense_cad_tokens or used_ocr):
            dimension_callouts = verify_and_recover_dim_view(
                page,
                rotation_deg,
                skew_deg,
                dimension_callouts,
                default_elevators,
                page_number,
                vision_client,
                has_ink_overlap=has_ink_overlap,
            )

    if (sheet_category == "G_SHEET" or "TECH_SPEC_TABLE" in sub_view_set) and not any(
        p.get("sourceRegion") == "SPEC_TABLE" for p in spec_params
    ):
        warnings.append(
            f"G-Sheet page {page_number}: TECHNICAL SPECIFICATION table rows were sparse or obscured."
        )
    if (sheet_category == "FLOOR_CHART" or "FLOOR_CHART_SCHEDULE" in sub_view_set) and len(floor_charts) == 0:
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
        "visualMarkups": visual_markups,
        "landingEquipmentInventory": b_equip_inventory,
        "warnings": warnings,
        "dimOcrFallbackUsed": bool(needs_dim_ocr_fallback),
    }


def extract_project_specs(payload: Dict[str, Any]) -> Dict[str, Any]:
    ocr_engine = _LazyRapidOCR()
    vision_cfg = resolve_vision_config(os.environ)
    vision_client = VisionClient(vision_cfg) if vision_cfg.get("enabled") else None

    sl_pages_cfg = payload.get("slPages") or []
    app_pages_cfg = payload.get("approvedPages") or []
    total_pages = max(1, len(sl_pages_cfg) + len(app_pages_cfg))
    done_pages = 0

    results: Dict[str, List[Dict[str, Any]]] = {"slPages": [], "approvedPages": []}
    for slot_key, pdf_key, out_key, roster_key, label, phase in [
        ("slPdf", "slPdfPath", "slPages", "slConfirmedRoster", "Supply-Line", "EXTRACT_SL_PAGE"),
        ("approvedPdf", "approvedPdfPath", "approvedPages", "approvedConfirmedRoster", "Customer-Approved", "EXTRACT_APPROVED_PAGE"),
    ]:
        pdf_path = str(payload.get(pdf_key) or "")
        pages_cfg = payload.get(out_key) or []
        slot_roster = payload.get(roster_key)
        if not pdf_path or not pages_cfg:
            continue
        doc = fitz.open(pdf_path)
        try:
            slot_total = len(pages_cfg)
            for idx, p_cfg in enumerate(pages_cfg):
                pno = int(p_cfg["pageNumber"])
                if pno < 1 or pno > len(doc):
                    continue
                eff_cfg = dict(p_cfg)
                if slot_roster and not eff_cfg.get("confirmedRoster"):
                    eff_cfg["confirmedRoster"] = slot_roster
                sheet_code = eff_cfg.get("sheetCode")
                code_suffix = f" ({sheet_code})" if sheet_code else ""
                emit_progress(
                    phase,
                    done_pages,
                    total_pages,
                    f"Extracting {label} page {idx + 1} of {slot_total}{code_suffix}...",
                    page_number=pno,
                    sheet_code=sheet_code,
                )
                results[out_key].append(
                    extract_page_structured(
                        doc[pno - 1], eff_cfg, slot_key, ocr_engine, vision_client=vision_client
                    )
                )
                done_pages += 1
                emit_progress(
                    phase,
                    done_pages,
                    total_pages,
                    f"Completed {label} page {idx + 1} of {slot_total}{code_suffix}.",
                    page_number=pno,
                    sheet_code=sheet_code,
                )
        finally:
            doc.close()

    return {
        "ok": True,
        "slPages": results["slPages"],
        "approvedPages": results["approvedPages"],
    }
