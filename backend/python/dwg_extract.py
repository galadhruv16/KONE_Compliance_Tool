from __future__ import annotations

from concurrent.futures import ProcessPoolExecutor, as_completed
import json
import os
from pathlib import Path
import sys
from typing import Any, Dict, List, Optional, Tuple

PYTHON_DIR = str(Path(__file__).resolve().parent)
if PYTHON_DIR not in sys.path:
    sys.path.insert(0, PYTHON_DIR)

from dwg.cad_signals import (  # noqa: E402
    detect_dimension_overrides,
    extract_free_text_notes,
    extract_revcloud_signals,
)
from dwg.extractors import (  # noqa: E402
    extract_dwg_dimensions,
    extract_dwg_floor_charts,
    extract_dwg_msl_and_landing,
    extract_dwg_spec_table,
    get_excluded_rects_for_notes,
)
from dwg.flattener import (  # noqa: E402
    _collect_unresolved_xrefs,
    _get_active_viewports,
    build_world_model_cache,
    flatten_dxf_doc_layout,
    flatten_dxf_sheet,
)
from pdf_utils import emit_progress  # noqa: E402


def _write_json(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload))


def _redacted_stderr(code: str, exc: Optional[BaseException] = None) -> None:
    if exc is None:
        line = f"dwg_extract fatal: {code}\n"
    else:
        line = f"dwg_extract fatal: {code} ({type(exc).__name__})\n"
    sys.stderr.write(line)
    sys.stderr.flush()


def _fallback_sheet_result(
    task: Dict[str, Any], exc: BaseException
) -> Tuple[str, Dict[str, Any], Dict[str, Any]]:
    slot_key = str(task["slotKey"])
    gad_slot = "slPdf" if slot_key == "sl" else "approvedPdf"
    page_number = int(task["pageNumber"])
    sheet_category = str(task.get("sheetCategory") or "UNKNOWN_NEEDS_REVIEW")
    sheet_code = task.get("sheetCode")
    warning = f"DXF extraction failed: {type(exc).__name__}"
    page_result: Dict[str, Any] = {
        "slot": gad_slot,
        "pageNumber": page_number,
        "sheetCategory": sheet_category,
        "sheetCode": sheet_code,
        "extractionMethod": "NATIVE_TEXT",
        "specParams": [],
        "dimensionCallouts": [],
        "floorCharts": [],
        "digitalAnnotations": [],
        "landingEquipmentInventory": [],
        "warnings": [warning],
        "dimOcrFallbackUsed": False,
    }
    cad_extra: Dict[str, Any] = {
        "pageNumber": page_number,
        "dimensionOverrides": [],
        "revClouds": [],
        "freeTextNotes": [],
        "healthStatus": "EXPLODED_OR_RASTER_UNREADABLE",
        "healthWarnings": [warning],
    }
    return (slot_key, page_result, cad_extra)


def _extract_single_sheet(task: Dict[str, Any]) -> Tuple[str, Dict[str, Any], Dict[str, Any]]:
    try:
        return _extract_single_sheet_unchecked(task)
    except Exception as exc:
        return _fallback_sheet_result(task, exc)


_DIMENSIONAL_SUBVIEWS = frozenset(
    {
        "CAR_SHAFT_PLAN",
        "LIFT_SECTION_VIEW",
        "CAR_SHAFT_SECTION",
        "MACHINE_ROOM_PLAN",
        "SHAFT_OVERVIEW",
        "LANDING_OPENING_VIEW",
        "AUTHORITY_CLEARANCE_TABLE",
        "BUILDER_PIT_FORCES",
        "BUILDER_GUIDE_RAILS",
    }
)


def _extract_flattened_sheet(
    task: Dict[str, Any],
    flattened: Any,
) -> Tuple[str, Dict[str, Any], Dict[str, Any]]:
    slot_key = str(task["slotKey"])  # "sl" | "approved"
    gad_slot = "slPdf" if slot_key == "sl" else "approvedPdf"
    page_number = int(task["pageNumber"])
    sheet_category = str(task.get("sheetCategory") or "UNKNOWN_NEEDS_REVIEW")
    sheet_code = task.get("sheetCode")
    sub_views = [str(v) for v in (task.get("subViews") or [])]
    elevator_ids = [str(e) for e in (task.get("elevatorIds") or [])]
    confirmed_roster = task.get("confirmedRoster")

    spec_params = extract_dwg_spec_table(
        flattened,
        page_number,
        elevator_ids,
        sheet_category=sheet_category,
        sub_views=sub_views,
        confirmed_roster=confirmed_roster,
    )
    floor_charts = extract_dwg_floor_charts(
        flattened,
        page_number,
        elevator_ids,
        sheet_category=sheet_category,
        sub_views=sub_views,
        confirmed_roster=confirmed_roster,
    )
    skip_dimensions = sheet_category in ("G_SHEET", "FLOOR_CHART") and not (
        set(sub_views) & _DIMENSIONAL_SUBVIEWS
    )
    dimension_callouts = (
        []
        if skip_dimensions
        else extract_dwg_dimensions(
            flattened,
            page_number,
            elevator_ids,
            sheet_category=sheet_category,
            sub_views=sub_views,
        )
    )
    msl_params, landing_inventory = extract_dwg_msl_and_landing(
        flattened,
        page_number,
        elevator_ids,
        sheet_category=sheet_category,
        sub_views=sub_views,
    )
    spec_params.extend(msl_params)

    warnings = list(flattened.health_warnings)
    if (sheet_category == "G_SHEET" or "TECH_SPEC_TABLE" in sub_views) and not any(
        p.get("sourceRegion") == "SPEC_TABLE" for p in spec_params
    ):
        warnings.append(
            f"G-Sheet page {page_number}: TECHNICAL SPECIFICATION table rows were sparse or obscured."
        )
    if (sheet_category == "FLOOR_CHART" or "FLOOR_CHART_SCHEDULE" in sub_views) and not floor_charts:
        warnings.append(
            f"Floor Chart page {page_number}: Could not anchor Floor NO / Floor Distance headers."
        )

    excluded_rects = get_excluded_rects_for_notes(
        flattened, sheet_category=sheet_category, sub_views=sub_views
    )
    dimension_overrides = detect_dimension_overrides(
        flattened, slot_key, page_number, sheet_code
    )
    revclouds = extract_revcloud_signals(
        flattened, slot_key, page_number, sheet_code
    )
    free_text_notes = extract_free_text_notes(flattened, excluded_rects)

    page_result: Dict[str, Any] = {
        "slot": gad_slot,
        "pageNumber": page_number,
        "sheetCategory": sheet_category,
        "sheetCode": sheet_code,
        "extractionMethod": "NATIVE_TEXT",
        "specParams": spec_params,
        "dimensionCallouts": dimension_callouts,
        "floorCharts": floor_charts,
        "digitalAnnotations": [],
        "landingEquipmentInventory": landing_inventory,
        "warnings": warnings,
        "dimOcrFallbackUsed": False,
    }
    cad_extra: Dict[str, Any] = {
        "pageNumber": page_number,
        "dimensionOverrides": dimension_overrides,
        "revClouds": revclouds,
        "freeTextNotes": free_text_notes,
        "healthStatus": flattened.health_status,
        "healthWarnings": list(flattened.health_warnings),
    }
    return (slot_key, page_result, cad_extra)


def _extract_single_sheet_unchecked(
    task: Dict[str, Any]
) -> Tuple[str, Dict[str, Any], Dict[str, Any]]:
    dxf_path = Path(str(task["dxfPath"]))
    layout_name = task.get("layoutName")
    flattened = flatten_dxf_sheet(
        dxf_path,
        layout_name=str(layout_name) if layout_name else None,
    )
    return _extract_flattened_sheet(task, flattened)


def _extract_dxf_group(
    group_tasks: List[Dict[str, Any]],
) -> List[Tuple[str, Dict[str, Any], Dict[str, Any], Dict[str, Any]]]:
    import ezdxf

    if not group_tasks:
        return []
    has_layouts = any(bool(task.get("layoutName")) for task in group_tasks)
    if not has_layouts:
        out: List[Tuple[str, Dict[str, Any], Dict[str, Any], Dict[str, Any]]] = []
        for task in group_tasks:
            try:
                slot_key, page_res, cad_extra = _extract_single_sheet(task)
            except Exception as exc:
                slot_key, page_res, cad_extra = _fallback_sheet_result(task, exc)
            out.append((slot_key, page_res, cad_extra, task))
        return out

    dxf_path = Path(str(group_tasks[0]["dxfPath"]))
    try:
        doc = ezdxf.readfile(str(dxf_path))
    except Exception as exc:
        return [(*_fallback_sheet_result(task, exc), task) for task in group_tasks]

    try:
        off_frozen = {
            str(layer.dxf.name).upper()
            for layer in doc.layers
            if layer.is_off() or layer.is_frozen()
        }
    except Exception:
        off_frozen = set()
    unresolved_xrefs = _collect_unresolved_xrefs(doc, dxf_path)

    needs_cache = any(
        task.get("layoutName")
        and doc.layouts.get(str(task["layoutName"])) is not None
        and _get_active_viewports(doc.layouts.get(str(task["layoutName"])))
        for task in group_tasks
    )
    msp_cache = (
        build_world_model_cache(doc, off_frozen, layout_count=max(1, len(group_tasks)))
        if needs_cache
        else None
    )

    out = []
    for task in group_tasks:
        lay_name = task.get("layoutName")
        try:
            if lay_name and lay_name in doc.layouts:
                flattened = flatten_dxf_doc_layout(
                    doc,
                    dxf_path,
                    str(lay_name),
                    off_frozen=off_frozen,
                    unresolved_xrefs=unresolved_xrefs,
                    msp_cache=msp_cache,
                )
            else:
                flattened = flatten_dxf_sheet(dxf_path, doc=doc)
            slot_key, page_res, cad_extra = _extract_flattened_sheet(task, flattened)
        except Exception as exc:
            slot_key, page_res, cad_extra = _fallback_sheet_result(task, exc)
        out.append((slot_key, page_res, cad_extra, task))
    return out


def extract_dwg_project(config: Dict[str, Any]) -> Dict[str, Any]:
    tasks: List[Dict[str, Any]] = []
    for slot_key, cfg_key, roster_key in (
        ("sl", "slSheets", "slConfirmedRoster"),
        ("approved", "approvedSheets", "approvedConfirmedRoster"),
    ):
        slot_roster = config.get(roster_key)
        for entry in config.get(cfg_key) or []:
            task = dict(entry)
            task["slotKey"] = slot_key
            if slot_roster and not task.get("confirmedRoster"):
                task["confirmedRoster"] = slot_roster
            tasks.append(task)

    # Group by (slotKey, dxfPath) so multi-layout DXFs open once per slot/file.
    groups_map: Dict[Tuple[str, str], List[Dict[str, Any]]] = {}
    for task in tasks:
        key = (str(task["slotKey"]), str(Path(str(task["dxfPath"]))))
        groups_map.setdefault(key, []).append(task)
    groups = list(groups_map.values())

    sl_pages: List[Dict[str, Any]] = []
    approved_pages: List[Dict[str, Any]] = []
    sl_extras: List[Dict[str, Any]] = []
    approved_extras: List[Dict[str, Any]] = []

    total = max(1, len(tasks))
    completed = 0
    if groups:
        if len(groups) <= 1:
            for group in groups:
                try:
                    group_results = _extract_dxf_group(group)
                except Exception as exc:
                    group_results = [(*_fallback_sheet_result(t, exc), t) for t in group]
                for slot_key, page_res, cad_extra, task in group_results:
                    if slot_key == "sl":
                        sl_pages.append(page_res)
                        sl_extras.append(cad_extra)
                    else:
                        approved_pages.append(page_res)
                        approved_extras.append(cad_extra)
                    completed += 1
                    emit_progress(
                        "EXTRACT_SL_PAGE" if slot_key == "sl" else "EXTRACT_APPROVED_PAGE",
                        completed,
                        total,
                        f"Extracted DWG sheet {completed} of {len(tasks)}.",
                        page_number=int(task["pageNumber"]),
                        sheet_code=task.get("sheetCode"),
                    )
        else:
            max_workers = min(4, os.cpu_count() or 2)
            with ProcessPoolExecutor(max_workers=max_workers) as executor:
                futures = {executor.submit(_extract_dxf_group, group): group for group in groups}
                for future in as_completed(futures):
                    group = futures[future]
                    try:
                        group_results = future.result()
                    except Exception as exc:
                        group_results = [(*_fallback_sheet_result(t, exc), t) for t in group]
                    for slot_key, page_res, cad_extra, task in group_results:
                        if slot_key == "sl":
                            sl_pages.append(page_res)
                            sl_extras.append(cad_extra)
                        else:
                            approved_pages.append(page_res)
                            approved_extras.append(cad_extra)
                        completed += 1
                        emit_progress(
                            "EXTRACT_SL_PAGE" if slot_key == "sl" else "EXTRACT_APPROVED_PAGE",
                            completed,
                            total,
                            f"Extracted DWG sheet {completed} of {len(tasks)}.",
                            page_number=int(task["pageNumber"]),
                            sheet_code=task.get("sheetCode"),
                        )

    sl_pages.sort(key=lambda item: int(item["pageNumber"]))
    approved_pages.sort(key=lambda item: int(item["pageNumber"]))
    sl_extras.sort(key=lambda item: int(item["pageNumber"]))
    approved_extras.sort(key=lambda item: int(item["pageNumber"]))

    return {
        "ok": True,
        "slPages": sl_pages,
        "approvedPages": approved_pages,
        "slCadExtras": sl_extras,
        "approvedCadExtras": approved_extras,
    }


def main() -> int:
    if len(sys.argv) < 3 or sys.argv[1] != "--input":
        _redacted_stderr("INVALID_ARGS")
        _write_json(
            {
                "ok": False,
                "code": "INVALID_ARGS",
                "message": "Usage: dwg_extract.py --input <payload.json>",
            }
        )
        return 1

    input_path = Path(sys.argv[2])
    try:
        config = json.loads(input_path.read_text(encoding="utf-8"))
    except Exception as exc:
        _redacted_stderr("INVALID_INPUT_JSON", exc)
        _write_json(
            {
                "ok": False,
                "code": "INVALID_INPUT_JSON",
                "message": f"Failed to read DWG extract payload ({type(exc).__name__}).",
            }
        )
        return 1

    try:
        result = extract_dwg_project(config)
    except Exception as exc:
        _redacted_stderr("DWG_EXTRACT_FAILED", exc)
        _write_json(
            {
                "ok": False,
                "code": "DWG_EXTRACT_FAILED",
                "message": f"DWG extraction failed ({type(exc).__name__}).",
            }
        )
        return 1

    _write_json(result)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
