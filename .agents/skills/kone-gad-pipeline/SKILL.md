---
name: kone-gad-pipeline
description: >-
  Reference for the KONE PDF (/gads) and native DWG/DXF (/dwg-gads) GAD
  comparison pipelines. Load when modifying, debugging, or reviewing discovery,
  extraction, mapping, comparison, action summaries, proofs, or exports.
---

# KONE GAD Comparison Pipeline Reference

> **Branch A (`TDS ↔ KTOC`) is frozen (`DEC-021`).** Never inspect, edit, or test Branch A.

## 1. PDF GAD Pipeline (`/gads`, `backend/workspaces/<projectId>/`)

Compares Supply-Line VariPDM PDFs vs. Customer-Approved red-pen/scanned PDFs (`DEC-012`).

1. **Upload (`GAD-F1`–`GAD-F3`):** `%PDF-` magic-byte check, PyMuPDF inventory, raw/normalized PNG thumbnails.
2. **Triage (`GAD-F4`):** OpenCV rotation/skew normalization (`0°`/`90°`/`180°`/`270°`), cover/admin/email/SDS filtering with manual override tray.
3. **Discovery & Mapping (`GAD-F5`–`GAD-F6`):**
   - `AutoCAD SHX` / `RapidOCR` (gated `2×2` `run_coarse_canvas_sweep`) / vector title-block extraction via `backend/rules/gad-rules.v1.json` (`v1.1.0`, `viewSignatures` + `coverPageExclusions`).
   - `subViews`: `TECH_SPEC_TABLE`, `CAR_SHAFT_PLAN`, `LIFT_SECTION_VIEW`, `CAR_SHAFT_SECTION`, `MACHINE_ROOM_PLAN`, `SHAFT_OVERVIEW`, `HOOK_TERRACE_PLAN`, `AUTHORITY_CLEARANCE_TABLE`, `BUILDER_PIT_FORCES`, `BUILDER_GUIDE_RAILS`, `REACTION_LOADS_MR`, `REACTION_LOADS_PIT`, `LANDING_OPENING_VIEW`, `FLOOR_CHART_SCHEDULE`, `CAR_INTERIOR_ITEMS`, `COP_PANEL_VIEW`, `BRACKET_DETAIL`.
   - `discoveryMode`: `TITLE_BLOCK_CONVENTION` | `CONTENT_DRIVEN`; view-owner vs contract lift discovery anchored to `TECH_SPEC_TABLE`; `"Similar To"` detection.
   - Two-Tier mapping (`Tier 1` conventional + `Tier 2` M-to-N view-overlap `runTier2CrossCategoryMapping`) and human-verified `mapping.json` gate.
4. **Extraction (`GAD-F7`):**
   - Content-driven via `subViews` + token cues with `sourceView` provenance (`_detect_view_provenance_clusters`).
   - Strict 15-field N-column G-sheet spec tables (`+ equipment_number`, `t.cy <= 0.75`, `table_grid` `gy0 <= 0.72`) with anchor-relative bounds, fragment merging, deterministic conflict selection, EN81-20 header stops (`Safety code` kept), redacted re-crop warnings.
   - Dual-orientation (`0°` + `90° CW`) RapidOCR on `I`/`A`/`B`/dimensional/`UNKNOWN_NEEDS_REVIEW` sheets (dense native `FLOOR_CHART` `< 800` drawings stays `NATIVE_TEXT`) + `4.5×` CLAHE re-crop (`NEEDS_VERIFICATION` for inferred/normalized/synthetic recoveries and single-digit/border-stripped cell re-crops).
   - `I_SHEET` primary / `A_SHEET` fallback dimensions (`SH`, `PH`, `CH`, `E`, `HT`, `HH`, `HR`, `WW`, `WD`, `car_dbg`/`cwt_dbg`, `BB`, `DD`, `LL`, `LR`); `B_SHEET`/`BUILDER_*` `Travel` fallback; 4x DPI `"DESCRIPTION OF ITEMS"` (`item_<num>_<slug>`); geometric `COP Position`; 4-field `FloorChartMatrix` (`Floor NO`, `Floor Mark`, `Opening Side A/C`, `Interfloor Height`, `travelSumMm`); native Adobe annotations.
5. **Markup (`GAD-F8`):** `POST /redlines/hunt` stays available for compatibility; default Stage 4 passes `redlines: null` and keeps native digital annotations + unmatched/cross-sheet alerts.
6. **Compare, Action Summary, Verify & Export (`GAD-F9`–`GAD-F10`):**
   - `"Similar To"` fleet hydration; `hasGCoreSpecTable` Layer 1 diff; `isMslSheetPair` cross-layout `M`/`S`/`L`.
   - `sourceView`-first / `sheetCategory`-second structural precedence (`Tiers 1–5`; Tier 4 `UNKNOWN_NEEDS_REVIEW` with `sourceView == null` → `NEEDS_VERIFICATION`).
   - 4-field Floor-Chart diff (`travelSumMm` + `gSheetTravelMm`); MS2 verdicts (`SUPPLY_LINE_IMPACT`, `LOCAL_CONSTRUCTION_ONLY`, `REQUIRES_ENGINEERING_REVIEW`).
   - Offline `actionSummaryBuilder.ts`, `<ActionSummaryView />`, `<SupplyLineEmailModal />`, `<ElevatorComparisonTableView />`, 2600px `<HighResProofViewerModal />`, `PATCH /table-rows/:rowId/verify`, 6-sheet `.xlsx`/`.csv` export (4-sheet legacy compatible).

## 2. Native DWG/DXF Pipeline (`/dwg-gads`, `backend/dwg_workspaces/<projectId>/`, `DEC-020`)

- **Python (`backend/python/dwg/`):** `converter.py`, `ingest.py`, `flattener.py`, `discovery.py`, `extractors.py`, `cad_signals.py`, `renderer.py`, `overlay.py`.
- **TS (`backend/src/services/dwg/`):** `dwgWorkspace.store.ts`, `dwgWorkers.service.ts`, `dwgComparison.service.ts`.

## 3. Shared Helpers & Key Paths

- **Python:** `backend/python/pdf_utils.py`, `backend/python/rule_pack.py`, `backend/python/extractors/table_grid.py`.
- **Backend GAD:** `backend/src/services/gads/` (`workspace.store.ts`, `mappingProposal.service.ts`, `comparisonEngine.service.ts`, `rosterReconciliation.ts`, `rulePack.ts`, `checklistExport.service.ts`, `pythonWorker.ts`, `visionReader.service.ts`).
- **Rules:** `backend/rules/gad-rules.v1.json` (via `rulePack.ts`).
