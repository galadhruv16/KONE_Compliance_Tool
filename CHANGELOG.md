# Changelog

All notable changes to the KONE TDS–KTOC Compliance Checker will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed, Fixed & Refactored (Codebase Audit, Bug Fixes & Modular Architecture)
- **Python Pipeline Modularization & Reliability (`backend/python/`):**
  - Consolidated shared PyMuPDF pixmap conversion (`pixmap_to_bgr`, `render_page_bgr`), Unicode-safe PNG writing (`save_bgr_png`), and `RapidOCR` initialization (`create_rapidocr`) in [`backend/python/pdf_utils.py`](backend/python/pdf_utils.py), pre-compiled regexes in `expand_lift_token_or_range`, and added top-level JSON error handling in `pdf_inventory.py` and `page_triage.py`.
  - Split `sheet_discovery.py`, `redline_hunter.py`, and `spec_extractor.py` into focused modular packages (`backend/python/discovery/`, `backend/python/redline/`, `backend/python/extractors/`) while preserving 100% compatible top-level CLI entrypoints and function facades.
  - Fixed 1-channel grayscale `pixmap_to_bgr` crashes in `ocr_regions.py`, SHX `body_lines` propagation in `discovery/pipeline.py`, PyMuPDF document handle leaks and unsanitized `pairId` crop filenames in `redline/pipeline.py`, handrail regex false matches (`\bHR\d{2,3}[A-Z]?\b`) and unconditional `"Follow PO"` overrides on `item_8_equipment_mark` in `extractors/callouts_and_msl.py`, and lazy-loaded `RapidOCR` in Python workers.
- **Backend TypeScript Modularization & Bug Fixes (`backend/src/`):**
  - Split `backend/src/types/gad.ts` into domain modules under `backend/src/types/gad/` (with barrel re-exports in `types/gad.ts`), split `workspace.store.ts` into `backend/src/services/gads/workspace/`, split `comparisonEngine.service.ts` into `backend/src/services/gads/comparison/`, and split `gadWorkspaces.controller.ts` into `backend/src/controllers/gads/`.
  - Added per-project mutex serialization (`withProjectLock`), atomic JSON writes with retry and staging (`writeJsonAtomic`, staged `crops.<nonce>.tmp` swap, project-existence guard before hi-res thumbnail rename), and corrupt workspace fault isolation in `listProjects()`.
  - Fixed `selectFloorChartForLift` fallback scoping (`fc.elevatorIds.length === 0`), unique `findingId` generation on `floorNo === null` collisions, page-scoped Layer 3C `digitalAnnotations` elevator tags, `"Similar To"` cycle guards (`resolveRootInheritanceTarget`), HTTP error path redaction (`sanitizeWorkerText`) and status propagation, CSV formula neutralization (`csvEscape`), Express `5mb` JSON/malformed-JSON error handling, `excel.parser.ts` unit regex, and `compliance.engine.ts` `REVIEW_REQUIRED` preservation.
- **Frontend React Modularization, Bug Fixes & Dead-File Cleanup (`frontend/src/`):**
  - Extracted shared constants (`constants/gadLabels.ts`), formatters (`utils/formatters.ts`), API JSON client (`services/apiClient.ts`), domain types (`types/gad.ts`, `types/ktocTds.ts`), and `hooks/useGadProjectWorkspace.ts` (stale-project ref guards, `Promise.all` parallel hydration, downstream state invalidation).
  - Organized components into `components/common/` (`AppHeader`, `ProcessingModal`, `HighResProofViewerModal`) and `components/gads/` (`project/`, `mapping/`, `ms2/`, `GadExtractionSummaryPanel`, `GadRedlineGalleryPanel`), removing the 7 superseded monolithic component files.
  - Fixed `HighResProofViewerModal` stuck loading state on source toggles, `GadMappingWorkbench` empty-discovery custom-pair default and empty filter state, `GadMs2DashboardPanel` `PENDING` banner styling, lightweight `normalized` inline card previews (`hires` reserved for modal zoom), sign-off error catching & draft resets, unique Floor-Chart Diff Matrix keys, truncation notices for floor stops (`>30`) and masked noise items (`>60`), `GadWorkspacesPage` unmount guards and delete state locking, and `App.tsx` / `LandingPage.tsx` / `ResultsDashboard.tsx` abort/timer cleanup and status handling.
- **Verified (Post-Refactor Build, Unit/Integration Suite & Browser QA):**
  - `npm run build` (`backend tsc` + `frontend tsc -b && vite build`): passed (`exit 0`, `61` modules bundled in `2.67s`).
  - `npm test`: **`50 / 50` tests passed across `17 / 17` suites** (`fail 0`, `cancelled 0`, `skipped 0`).
  - Live browser QA on `http://localhost:3030`: verified Mode Selector (`/`), GAD Hub (`/gads`), create/delete lifecycle of `"QA Verification Project"`, read-only existing workspace inspection (`43` thumbnails + `2600px` Hi-Res modal), `/ktoc-tds`, and malformed route handling with **`0` console errors** and **`0` unexpected HTTP failures**.

### Planned & Documented (`DEC-014`: Dynamic Zero-Hardcoding GAD V2 Roadmap)
- Authored fresh step-by-step implementation blueprint in local `Docs/DYNAMIC_GAD_V2_PLAN.md` (`Phase V2.1`–`Phase V2.6`) and recorded `DEC-014` in `Docs/DECISIONS.md`.
- Updated `Docs/DOMAIN_RULES.md`, `Docs/IMPLEMENTATION_PLAN.md`, `Docs/PRD.md`, `Docs/TESTING.md`, `AGENTS.md`, and `README.md` (`50 / 50` verified tests across `17` suites; Stages 1–4 complete), and removed the superseded `Docs/ENTITY_NORMALIZATION_HANDOFF.md`.

### Added & Improved (Stage 4: UX Polish, Timeout Scaling & Live 25p vs. 18p Asymmetric E2E Hardening)
- **Stage 4C — Frontend Type Sync & UX Visibility (`gadApi.ts`, `GadProjectDetailPage.tsx`, `GadMappingWorkbench.tsx`, `GadMs2DashboardPanel.tsx`):**
  - Added `GadSubViewTag`, `GAD_SUB_VIEW_LABELS`, `subViews`, and `contractElevatorIds` support to `frontend/src/services/gadApi.ts`.
  - Rendered semantic sub-view pills, muted `Contract: N lifts` fallback tags, and view-vs-contract lift tooltips across `GadProjectDetailPage.tsx` and `GadMappingWorkbench.tsx` (including `formatPageOptionLabel` and `SheetSideColumn`).
  - Added `Relocated Table`, `Approved Extra Sheet`, and `Missing From Approved` badges plus adaptive `'split' | 'left' | 'right'` Hi-Res zoom button focus in `GadMs2DashboardPanel.tsx`.
- **Worker Timeout Scaling & Process Diagnostics (`pythonWorker.ts`, `sheetDiscovery.service.ts`, `specExtraction.service.ts`, `redlineHunt.service.ts`):**
  - Scaled Python worker timeouts dynamically with page/pair counts across sheet discovery, spec extraction, and redline hunting, and enriched timeout/signal stderr diagnostics in `runPythonWorkerJson`.
- **Stage 4B/4D — Real Asymmetric 25p vs. 18p Accuracy Hardening (`sheet_discovery.py`, `spec_extractor.py`, `redline_hunter.py`, `comparisonEngine.service.ts`):**
  - **`sheet_discovery.py`:** Restored `1500`/`1450` OCR crop widths with `hi_mid_clip` clamping, hardened `classify_sub_views` OCR patterns for `MACHINE_ROOM_PLAN` and `LANDING_OPENING_VIEW`, and fixed 2-lift `"similar to"` primary lift direction (`left_id`).
  - **`spec_extractor.py`:** Added degree OCR repair (`B0°` -> `80°`), comma dimension matching (`1830, DBG`), `2.2`x coarse `I_SHEET` OCR pass (`Car 1830 DBG` preference over `CWT 1070 DBG`), stacked `MAXIMUM REACTION LOADS` header repairs, Floor Chart fixture code/range normalization (`LCSS` -> `LCS5`, `HL-H`/`HU-H` -> `HLI-H`, `[0]10152`, clipped `-7;9-51`), `median_dy` row-bleed clamping with missing stop-1/interior-gap recovery, and `Floor Mark`-indexed `landingDevices` binding (`'0'` -> `'G'` fallback).
  - **`comparisonEngine.service.ts`:** Normalized `²` -> `2` in `areUnitsCompatible`, normalized `Side A/C` (`N`/`-`/`—`/empty equivalence), aligned Floor Charts by unique `floorMark` when stop counts differ, and suppressed unreadable single-side OCR fixture ranges (`unreadableDeviceCodes`) when both charts declare the same device code.
  - **`redline_hunter.py`:** Removed over-aggressive circular `in_stamp_zone` masking (retaining handwritten blue notes on `APP p4`, `APP p5`, `APP p14`), replaced Sobel pixel counting with `cv2.HoughLinesP` continuous diagonal stroke detection in `has_diagonal_crossout_strokes`, and strengthened `is_shifted_cad_noise` (`difflib.SequenceMatcher` + scanned boilerplate patterns) and `is_approval_stamp_text` signature filtering.
- **Verified (`Stage 4`):**
  - `npm run build` (`backend tsc` + `frontend tsc -b && vite build`): passed cleanly (`exit 0`, `dist/assets/index-CQ4-aY76.js` built in `1.17s`).
  - `npm test`: **`50 / 50` tests passed across `17 / 17` suites** (`fail 0`, `cancelled 0`, `skipped 0`), with added regression coverage in `gadComparisonEngine.test.ts`, `gadSpecExtraction.test.ts`, and `gadRedlineHunt.test.ts`.
  - Isolated live E2E audit on the real 25-page SL vs. 18-page Approved PDFs (baseline -> Stage 4B -> Stage 4D, live `backend/workspaces/` untouched): `SUPPLY_LINE_IMPACT` dropped **`344 -> 71 -> 31`** (`REQUIRES_ENGINEERING_REVIEW`: `78 -> 92 -> 64`); Floor Chart diffs dropped **`318 -> 46 -> 6`** with **`53 / 53`** rows extracted on all 6 lifts (`T1-PE01`..`T1-PE06`); `Redline candidates` dropped **`82 -> 54`** (`17` color ink retaining `APP p4`/`p5`/`p14` notes, `37` conservative `BLACK_CROSSOUT_DIFF`, `1,780` noise regions filtered); `.xlsx` (`34,608` B) & `.csv` (`39,532` B) exports succeeded in `21m6s`.

### Added & Improved (Asymmetric Entity-Normalized GAD Architecture — Stages 1–3)
- **Stage 1 — Semantic Sub-View Triage, Scoped Lift Ownership & Asymmetric Mapping (`gad.ts`, `pdf_utils.py`, `sheet_discovery.py`, `mappingProposal.service.ts`, `workspace.store.ts`):**
  - Added `GadSubViewTag`, optional `subViews?: GadSubViewTag[]`, and `contractElevatorIds?: string[]` on `GadPageDiscovery` (`backend/src/types/gad.ts`) to distinguish view owner lifts from title-block contract lift lists and tag view roles (`MACHINE_ROOM_PLAN`, `SHAFT_OVERVIEW`, `HOOK_TERRACE_PLAN`, `CAR_SHAFT_SECTION`, `AUTHORITY_CLEARANCE_TABLE`, `REACTION_LOADS_MR`, `REACTION_LOADS_PIT`, `LANDING_OPENING_VIEW`, `FLOOR_CHART_SCHEDULE`).
  - Hardened `expand_lift_token_or_range` in `backend/python/pdf_utils.py` with `ALWAYS_NON_LIFT_PREFIXES` (`RM`, `RP`, `EN`, etc.) and common RapidOCR lift-ID repairs (`P[01` → `PE01`, `PEO6`/`PED3` → `PE06`/`PE03`).
  - Updated `backend/python/sheet_discovery.py` with `classify_sub_views`, `"PLAN FOR HOOK"` → `I_SHEET`, scoped lift extraction (`_extract_scoped_lift_candidates`), multi-region RapidOCR + CLAHE faint-scan fallback, bare suffix deduplication against prefixed lift IDs, and `"similar to"` vs `"similar elevator of"` primary-lift direction detection.
  - Updated `backend/src/services/gads/mappingProposal.service.ts` with `evaluateSubViewMatch` (isolating `HOOK_TERRACE_PLAN`, `SHAFT_OVERVIEW`, standalone `MACHINE_ROOM_PLAN`, and `LANDING_OPENING_VIEW`), N-to-1 split `G_SHEET` merging, 1-to-N `I_SHEET` MR merging, and co-hosted `FLOOR_CHART` / `LAYOUT_B_SHEET` pairing, plus preserved page-level `discovery.elevatorIds` in `buildExtractionPageInputs` (`workspace.store.ts`).
- **Stage 2 — Entity-Normalized Spec, EN81-20, Relocated Reaction Loads & Multi-Strip Floor Charts (`spec_extractor.py`):**
  - Replaced fixed column bounds in `parse_spec_table_from_tokens` with neighbor-anchored dynamic right bounds (`Important information` /Neighbor exclusion), excluded top border grid index digits from `header_row_toks`, and anchored column centers on lift-ID headers so grouped `G_SHEET` columns (e.g. `PE01,02,05,06` vs `PE03,04`) never bleed across columns.
  - Added `parse_authority_clearance_table` for A-sheet `HEADROOM & PIT DIMENSIONS` (`en81_row_1`..`en81_row_10`) and `parse_reaction_loads_tables` (`REACTION_ROW_RULES`: `reaction_mr_rm5`..`rm10`, `reaction_pit_rp1`..`rp5_upwards`, `guide_rail_fx_car`..`fy_cwt`) handling both per-lift B-sheets and multi-column relocated I-sheet reaction tables beside `OPENINGS`.
  - Updated Floor Chart extraction with `_find_floor_no_headers` (split `Floor` / `NO` + `Floor Mark` fallback), split left/right high-DPI header scans, adaptive narrow-spacing bounds (`dx < 0.23`), and bottom range-legend lift scope overrides.
- **Stage 3 — Cross-Sheet Relocatable Entity Diff & Redline Hunt Deduplication (`comparisonEngine.service.ts`, `workspace.store.ts`):**
  - Expanded `SUPPLY_LINE_IMPACT_KEYS` in `backend/src/services/gads/comparisonEngine.service.ts` with G-sheet engineering specs (`floors_stops`, `accel_rate`, `undercut_angle`, `balancing_factor`, `car_mass_k_t`, electrical parameters) and `en81_row_1`..`en81_row_10`, while routing `reaction_mr_*`, `reaction_pit_*`, and `guide_rail_*` under `REQUIRES_ENGINEERING_REVIEW` (`DEC-011`).
  - Added cross-sheet comparison in `runDeterministicComparison` specifically for relocatable structural/clearance entities (`en81_row_*`, `reaction_mr_*`, `reaction_pit_*`, `guide_rail_*`) across relocated sheets (e.g. `B-1 ↔ I-5`), keeping `M`/`S`/`L` hardware strictly sheet-pair-scoped, and surfaced un-omitted `UNMATCHED_APPROVED_SHEET` pages (`unmatched_approved_sheet`) under `REQUIRES_ENGINEERING_REVIEW`.
  - Added lift-overlap narrowing for `N × M` multi-SL × multi-Approved hunt pairs, cross-pair `(slPage, appPage)` deduplication, and `deduplicateRedlineCandidates` (`rectIoU >= 0.65`) merging duplicate redline detections while unioning `elevatorIds` in `backend/src/services/gads/workspace.store.ts`.
- **Verification & Handoff (Paused Cleanly at Stage 3):**
  - Added Stage 1–3 regression tests in `backend/tests/gadMappingProposal.test.ts`, `gadSpecExtraction.test.ts`, `gadComparisonEngine.test.ts`, and `gadRedlineHunt.test.ts`.
  - `npm run build` (`backend tsc` + `frontend tsc -b && vite build`): passed (`dist/assets/index-8JO3epVW.js`, built in `2.05s`).
  - `npm test`: **`47 / 47` tests passed across `17 / 17` suites** (`fail 0`, `skipped 0`).
  - Authored local continuation handoff document (`Docs/ENTITY_NORMALIZATION_HANDOFF.md`) detailing Stage 4+ remaining work (live asymmetric PDF E2E verification, view-level `redline_hunter` alignment across embedded vs combined sheets, faint scan UX, and UI sub-view badges).

### Added & Improved (M/S/L Signalization Sheets, 500% Hi-Res Proof Viewer & Template-Aligned Redline Hunter)
- **Documentation, Agent Instructions & Privacy Controls:**
  - Created root `AGENTS.md` instructing future AI agents to read local documentation, follow architectural/offline guardrails (`DEC-001`..`DEC-013`), preserve local `backend/workspaces/` state, and run build/test verification before finishing.
  - Updated `CHANGELOG.md`, `README.md`, and local `Docs/*.md` (`PRD.md`, `SYSTEM_DESIGN.md`, `API_DESIGN.md`, `IMPLEMENTATION_PLAN.md`, `DOMAIN_RULES.md`, `SECURITY.md`, `TESTING.md`, `Docs/AGENTS.md`) to match implemented code and remove stale Phase 5 / `Planned` markers.
  - Hardened `.gitignore` and removed `Docs/` from Git tracking (`git rm -r --cached Docs`) so private engineering documentation, customer uploads, workspaces, and `.env*` files remain strictly local and never push to GitHub.
- **M/S/L Signalization Sheet Support, `"DESCRIPTION OF ITEMS"` Table Parser & Sheet-Scoped Diff (`page_triage.py`, `sheet_discovery.py`, `spec_extractor.py`, `mappingProposal.service.ts`, `comparisonEngine.service.ts`, `pageTriage.service.ts`, `types/gad.ts`):**
  - Added dedicated M/S/L sheet categories (`LANDING_DRAWING`, `CAR_INTERIOR_DRAWING`, `COP_DRAWING`), recognized `M-`/`S-`/`L-` title-block codes (`L-1`, `S-1`, `M-1`, `M-2`, `M-3`), prioritized `M`/`S`/`L` sheet codes over bare page indices in pairing (`mappingProposal.service.ts`), and exempted visual builder-finish rows in `page_triage.py`.
  - Added 4x resolution OCR parsing for `"DESCRIPTION OF ITEMS"` specification tables (`extract_description_of_items_table`) and geometric `COP Position` callout extraction (`Center` / `Left` / `Right`, avoiding false `"DOP"` misreads) in `spec_extractor.py`.
  - Scoped Layer 1 spec comparison strictly per mapped sheet pair in `comparisonEngine.service.ts` with OCR-resilient token/prose normalization, eliminating cross-sheet (`P7 vs P1`) spec mismatches and false prose diffs (`backend/tests/gadComparisonEngine.test.ts`, `gadMappingProposal.test.ts`, `gadSpecExtraction.test.ts`).
- **Cached 2600px Hi-Res Preview Endpoint & Interactive 500% Proof Modal (`gadWorkspaces.controller.ts`, `workspace.store.ts`, `HighResProofViewerModal.tsx`, `GadMappingWorkbench.tsx`, `GadMs2DashboardPanel.tsx`, `GadRedlineGalleryPanel.tsx`, `GadProjectDetailPage.tsx`, `gadApi.ts`):**
  - Extended `GET /api/v1/gads/projects/:projectId/files/:slotKey/pages/:pageNumber/thumbnail?variant=hires` to render on-demand cached 2600px PNG proofs (`sl_hires` / `approved_hires`) via PyMuPDF (`zoom = 2600 / max(w, h)`).
  - Created `frontend/src/components/HighResProofViewerModal.tsx` supporting `100%`–`500%` zoom, drag-to-pan, and synchronized Side-by-Side SL vs. Approved inspection across Mapping Workbench, Redline Gallery, Project Detail thumbnails, and MS2 Checklist cards.
- **Whole-Sheet SL Template Alignment & Checkmark Suppression (`redline_hunter.py`, `gadRedlineHunt.test.ts`):**
  - Replaced coordinate-blind SL reference crops with multi-scale whole-sheet template alignment (`find_aligned_sl_box`), pairing shifted Approved markups to the matching visual feature anywhere on the SL sheet.
  - Added aligned residual stroke verification (`evaluate_aligned_residual`) to suppress hand-drawn verification checkmarks (`✓`, e.g., `HLI ✓`, `LCS ✓`, `FRD AE ✓`) that add no changed specification or strike-through content.
- **Verified (`M/S/L`, `Hi-Res`, `Template Alignment`):**
  - `npm test`: `43 / 43` tests passed across `17 / 17` suites (`backend/tests/*.test.ts`).
  - Live API & browser verification on `godrej-reserve-comparison-1-7a463e84`: `5` redline findings (`red-001`–`red-005` cleanly template-aligned; verification checkmarks suppressed) and `MS2 BLOCKED` verdict (`57` total findings).

### Fixed & Added (P1–P3 QA Hardening, Python/UI Optimizations & Root `npm start` Runner — `b5bcbd6`, `33187c4`)
- **Embedded Floor-Chart Discovery (`33187c4`, `sheet_discovery.py`, `spec_extractor.py`):** Enabled detection of embedded floor charts appearing on scanned Approved `LAYOUT_B_SHEET` pages.
- **Offline Policy Alignment & De-Hardcoding (`b5bcbd6`, `backend/package.json`, `services/groq/`, `parsers/`, `compliance.engine.ts`):**
  - Removed legacy `groq-sdk` dependency and `backend/src/services/groq/groq.service.ts`; refactored `MockGroqProvider` (`groq.mock.ts`) into a clean offline dynamic token/suffix normalizer without hardcoded lift maps or silent `ktocElevatorIds[0]` fallback.
  - Enforced exact numeric value equality in `compliance.engine.ts` (car height, rated speed, numeric parsing fallback fixes), removed hardcoded dates/overrides from `excel.parser.ts` and `pdf.parser.ts`, added structured error handling instead of silent swallowing, and fixed large-PDF node heap usage.
- **Python Shared Helpers & Backend/UI Hardening (`pdf_utils.py`, `redline_hunter.py`, `sheet_discovery.py`, `spec_extractor.py`, `workspace.store.ts`, `GadMs2DashboardPanel.tsx`, `ResultsDashboard.tsx`):**
  - Extracted common Python PDF/OCR utilities into `backend/python/pdf_utils.py` (`resolve_page_size`, OCR/image helpers).
  - Updated port configuration (`5050` backend, `3030` frontend dev / CORS), responsive layout fixes across dashboards, and export reliability improvements (`backend/tests/compliance.engine.test.ts`, `health.test.ts`, `pdf.parser.test.ts`, `gadRedlineHunt.test.ts`, `groq.service.test.ts`).
- **One-Command Workspace Runner (`package.json`, `scripts/bootstrap.mjs`):**
  - Added root `scripts/bootstrap.mjs` supporting `npm start`, `npm run dev`, `npm run setup`, `npm run build`, and `npm test` to provision Python `.venv` dependencies, install npm packages, build TypeScript/Vite assets, and launch both frontend (`3030`) and backend (`5050`).

### Improved (Trial-Run Hardening: SHX Discovery, Spec Whitelisting & Redline Precision)
- **Sheet Discovery & Elevator Parsing ([sheet_discovery.py](file:///c:/Users/Dhruv%20Gala/Desktop/KONE_Compliance_Tool/backend/python/sheet_discovery.py)):**
  - Added automatic `RAPIDOCR_REGIONS` title-block fallback when `AUTOCAD_SHX` annotations are incomplete or yield `UNKNOWN_NEEDS_REVIEW`, eliminating `6/7` unknown SL sheets on `L&T Manora A1,A2` (`0` unknown).
  - Supported singular `Equipment Number` headers and kept explicit lift IDs (`A1`, `A2`) when parsed directly from the `Equipment Number` field instead of dropping them as paper-size tokens.
- **Spec & Floor-Chart Extraction ([spec_extractor.py](file:///c:/Users/Dhruv%20Gala/Desktop/KONE_Compliance_Tool/backend/python/spec_extractor.py)):**
  - Whitelisted canonical elevator spec rows (`canon_key` required) and filtered numbered builder prose/disclaimers on G-sheets.
  - Enabled floor-chart strip detection across scanned `G_SHEET` and `I_SHEET` pages (`Floor Charts (2)`).
- **Redline Noise Filtering & Ink-Isolated OCR ([redline_hunter.py](file:///c:/Users/Dhruv%20Gala/Desktop/KONE_Compliance_Tool/backend/python/redline_hunter.py)):**
  - Widened outer CAD frame & axis grid index masking (`5.2%` top/bottom, `4.6%` left/right, bottom-right title-block corner) and added blue circular approval-seal detection + expanded L&T stamp keywords (`TOUB`, `TOBRR`, `BROLIM`, `LARSEN`, `TOUBRO`).
  - Added global `cv2.findTransformECC` affine alignment, axis-aligned H/V CAD line subtraction, and stricter black-diff thresholds to eliminate printed-table & border false positives.
  - Added `isolate_color_ink_for_ocr` so RapidOCR reads only handwritten colored ink (`2225 mm | 200 mm`, `4000mm | available | Req.4030 | mm`, `.02m²`) instead of surrounding CAD print.
- **UI Messaging ([GadExtractionSummaryPanel.tsx](file:///c:/Users/Dhruv%20Gala/Desktop/KONE_Compliance_Tool/frontend/src/components/GadExtractionSummaryPanel.tsx), [GadProjectDetailPage.tsx](file:///c:/Users/Dhruv%20Gala/Desktop/KONE_Compliance_Tool/frontend/src/pages/GadProjectDetailPage.tsx)):**
  - Updated the Digital Annotations empty-state notice to reflect when `GAD-F8` Scanned Redline Hunt has already completed.

### Added (`GAD-F10`: MS2 Red-Pen Review Dashboard, Engineer Sign-Off & Checklist Export)
- Created `backend/src/services/gads/checklistExport.service.ts` using `exceljs` to generate:
  - **4-Sheet MS2 Excel Workbook (`buildGadChecklistWorkbookBuffer`):** `MS2 Summary` (verdict, counts, project metadata), `Red-Pen Findings` (all findings with initial & effective classification, engineer sign-off decision, comment, timestamp, and rationale), `Floor-Chart Diff Matrix` (per-elevator stop-by-stop SL vs Approved comparison), and `Skipped Admin & Audit` (all skipped administrative pages and `"Similar To"` inheritance audit trail).
  - **CSV Export (`buildGadChecklistCsv`):** RFC-4180 escaped CSV containing all findings, sign-offs, `"Similar To"` expansions, and skipped admin pages.
- Extended `backend/src/services/gads/workspace.store.ts` (`updateFindingSignOff`), `backend/src/controllers/gadWorkspaces.controller.ts` (`signOffFinding`, `exportChecklist`), and `backend/src/routes/gadWorkspaces.routes.ts`:
  - `PATCH /api/v1/gads/projects/:projectId/findings/:findingId/sign-off`: Persists engineer decision (`CONFIRMED_SL_IMPACT`, `CONFIRMED_LOCAL_ONLY`, `FLAGGED_CUSTOMER_CLARIFICATION`) and optional comment, updates `effectiveClassification`, and recalculates `findingCounts` & `ms2Verdict` atomically in `results.json` and `workspace.json`.
  - `GET /api/v1/gads/projects/:projectId/export?format=xlsx|csv`: Streams attachment `kone_ms2_checklist_<projectId>.xlsx` or `.csv` (rejects invalid format with `400 INVALID_EXPORT_FORMAT`).
- Built `frontend/src/components/GadMs2DashboardPanel.tsx` and wired it into `frontend/src/pages/GadProjectDetailPage.tsx` and `frontend/src/services/gadApi.ts`:
  - **MS2 Readiness Summary Banner:** Color-coded `BLOCKED` / `REQUIRES_REVIEW` / `CLEAR_WITH_LOCAL_NOTES` verdict banner, KPI counts, skipped-admin & `"Similar To"` audit notice, and Excel/CSV download actions.
  - **Multi-Filter Findings & Proof Cards:** Filter by Classification, Diff Layer, Elevator ID, and Sign-Off Status; inspect side-by-side SL vs Approved values and visual crop/thumbnail proofs with click-to-zoom lightbox; record persistent inline engineer sign-offs.
  - **Interactive Floor-Chart Diff Matrix:** Per-elevator stop schedule diff table highlighting changed floor marks, openings, floor-to-floor heights, and devices.
- Added unit and REST API integration tests in `backend/tests/gadMs2DashboardExport.test.ts`.

### Verified (`GAD-F10`)
- Backend `tsc` build and `npm test` passed (**`33/33` tests across `17/17` suites**).
- Frontend `tsc -b && vite build` passed cleanly (`dist/assets/index-CMYHpvJ9.js`).
- Live browser E2E verification on `http://localhost:3030/gads` passed with zero console errors and zero failed network requests.

### Added (`GAD-F9`: Fleet Normalization, Three-Layer Diff & MS2 Gate Engine)
- Extended `backend/src/types/gad.ts` with `GadFindingLayer`, `GadMs2Classification`, `GadEngineerSignOff`, `GadComparisonFinding`, `GadFloorDiffCell`, `GadElevatorFloorDiffMatrix`, and `GadProjectComparisonResult`.
- Created `backend/src/services/gads/comparisonEngine.service.ts`:
  - **Virtual Fleet Hydration (`GAD-F9.1`):** Expands `"Similar To"` / `"MIRROR"` / `"All Elevators"` rules across `mapping.elevators` while letting explicit per-lift parameters/exceptions override group defaults cleanly.
  - **Three-Layer Deterministic Diff (`GAD-F9.2`):** Diffs Layer 1 canonical Spec/Clearance/Hardware parameters (`SPEC_DIMENSION_DIFF`), Layer 2 normalized Floor Chart stop schedules (`FLOOR_CHART_DIFF` + `GadElevatorFloorDiffMatrix`), and Layer 3 Adobe annotations, scanned redline crops, cross-sheet pointers, and unmatched SL sheets (`MARKUP_OR_COVERAGE`).
  - **MS2 Gate Rule Engine (`GAD-F9.3`):** Deterministically classifies findings into `SUPPLY_LINE_IMPACT` (blocks MS2), `LOCAL_CONSTRUCTION_ONLY`, or `REQUIRES_ENGINEERING_REVIEW` (`DEC-010` / `DEC-011`) and computes `ms2Verdict` (`BLOCKED` / `REQUIRES_REVIEW` / `CLEAR_WITH_LOCAL_NOTES`).
- Extended `backend/src/services/gads/workspace.store.ts`, `backend/src/controllers/gadWorkspaces.controller.ts`, and `backend/src/routes/gadWorkspaces.routes.ts` to persist `results.json`, advance stage to `COMPARED`, log `gad.workspace.compared`, and expose `POST /api/v1/gads/projects/:projectId/compare` and `GET /api/v1/gads/projects/:projectId/results`.
- Added unit and REST API integration tests in `backend/tests/gadComparisonEngine.test.ts`, and wired `runGadProjectComparison` / `getGadProjectResults` + **`Run Fleet Diff & MS2 Gate →`** trigger into `frontend/src/services/gadApi.ts` and `frontend/src/pages/GadProjectDetailPage.tsx`.

### Verified (`GAD-F9`)
- Backend `tsc` build and `npm test` passed (**`31/31` tests across `16/16` suites**).
- Frontend `tsc -b && vite build` passed cleanly.

### Added (`GAD-F8`: Scanned Red-Pen Markup Hunting, Noise Filtering & Pluggable `VisionReader`)
- Extended `backend/src/types/gad.ts` with `REDLINES_HUNTED` stage, `GadRedlineDetectorKind`, `GadVisionReaderMode`, `GadRedlineFindingCandidate`, `GadRedlineNoiseFilteredItem`, `GadRedlineSummary`, and `GadProjectRedlineData`.
- Added `backend/python/redline_hunter.py`:
  - **Non-Comment Noise Filter (`GAD-F8.1`):** Masks static outer drawing borders, axis grid index margins, Hough-detected grid axis bubbles, circular approval seals, and known stamp titleblocks (`LODHA`, `DMS`, `L&T`, `SIGNATURE/STAMP`).
  - **Dual Ink + Cross-Out Detector (`GAD-F8.2`):** Combines calibrated OpenCV HSV ink masking (red, blue, high-saturation magenta, highlighter) with tile-anchored `matchTemplate` local translation-tolerant structural diffing (`BLACK_CROSSOUT_DIFF`) to catch scratched-out cross-outs and handwritten black notes even on monochrome scans or slightly shifted views.
  - **Context-Padded Visual Crops & CPU `RapidOCR` (`GAD-F8.3` / `GAD-F8.4`):** Exports padded paired SL + Approved PNG crops into `workspaces/<projectId>/crops/` and sets `requiresHumanReview = true` (`DEC-011`) on scanned ink / cross-out findings.
- Added `backend/src/services/gads/redlineHunt.service.ts` (`PythonRedlineHunterWorker`) and modular `backend/src/services/gads/visionReader.service.ts` (`OfflineRapidOcrVisionReader` default per `DEC-009` + opt-in `PocVisionApiReader` per `DEC-013` toggled via `OFFLINE_STRICT=false` + `GAD_POC_VISION_API_KEY`).
- Extended `backend/src/services/gads/workspace.store.ts`, `backend/src/controllers/gadWorkspaces.controller.ts`, `backend/src/routes/gadWorkspaces.routes.ts`, and `backend/src/app.ts` to persist `redlines.json`, enforce the `EXTRACTED` gate (`400 EXTRACTION_NOT_RUN`), invalidate downstream redlines on upstream re-extract/unlock, and expose `POST /api/v1/gads/projects/:projectId/redlines/hunt`, `GET /api/v1/gads/projects/:projectId/redlines`, and secure traversal-jailed `GET /api/v1/gads/projects/:projectId/crops/:filename`.
- Added `huntGadProjectRedlines` / `getGadProjectRedlines` / `getGadRedlineCropUrl` in `frontend/src/services/gadApi.ts`, `"Redlines Hunted"` stage label in `frontend/src/pages/GadWorkspacesPage.tsx`, and built `frontend/src/components/GadRedlineGalleryPanel.tsx` integrated into `frontend/src/pages/GadProjectDetailPage.tsx` with side-by-side SL/Approved crop zoom modal, filter tabs, masked noise audit tab, and `Hunt Scanned Redlines & Cross-Outs →` action.
- Added unit and API integration tests in `backend/tests/gadRedlineHunt.test.ts`.

### Verified (`GAD-F8`)
- Backend `tsc` build and `npm test` passed (**`29/29` tests across `14/14` suites**).
- Frontend `tsc -b && vite build` passed (`dist/assets/index-CDKP990d.js`).

### Added (`GAD-F7`: Structured Drawing Spec, Floor-Chart & Digital Annotation Extraction)
- Added structured extraction schemas (`EXTRACTED` stage, `GadSpecParamEntry`, `GadFloorStopRow`, `GadFloorChartSchedule`, `GadDigitalAnnotationRecord`, `GadPageExtractionResult`, `GadExtractionSummary`, `GadProjectExtractionData`) in `backend/src/types/gad.ts`.
- Added `backend/python/spec_extractor.py` and refined hardware/component exclusions in `backend/python/sheet_discovery.py`:
  - Separates `AutoCAD SHX Text` bulk `Square` boxes (`CAD_ANNOT_TEXT`) from genuine Adobe digital annotations (`FreeText`, `Ink`, `Highlight`, `StrikeOut`, etc.), anchoring annotations to nearest CAD context tokens.
  - Parses multi-column `TECHNICAL SPECIFICATION FOR ELEVATOR` tables across native text, AutoCAD SHX, and zoomed `RapidOCR` crops, plus `SH`/`PH`/`CH`/`BB`/`DD`/`WW`/`WD`/`LL`/`HH`/`HR`/`LR` and hardware callouts (`H64R`, `KDS`, `LCS`, `LCI`, `FRD`).
  - Dynamically clusters single combined and multi-strip split Floor Charts (`Floor NO` headers), preserving ground floor `G`, `Side A`/`Side C` service flags, slab distances (`mm`), cumulative heights (`mm`), and landing device ranges.
- Added `backend/src/services/gads/specExtraction.service.ts` (`PythonSpecExtractionWorker`), extended `backend/src/services/gads/workspace.store.ts`, `backend/src/controllers/gadWorkspaces.controller.ts`, `backend/src/routes/gadWorkspaces.routes.ts`, and `backend/src/app.ts` to persist `extraction.json`, enforce the locked `mapping.json` gate (`400 MAPPING_NOT_LOCKED`), invalidate stale extractions on mapping unlock/changes, and expose `POST /api/v1/gads/projects/:projectId/extract` and `GET /api/v1/gads/projects/:projectId/extraction`.
- Added `extractGadProjectSpecs` / `getGadProjectExtraction` to `frontend/src/services/gadApi.ts`, `"Specs Extracted"` stage label in `frontend/src/pages/GadWorkspacesPage.tsx`, and built `frontend/src/components/GadExtractionSummaryPanel.tsx` integrated into `frontend/src/pages/GadProjectDetailPage.tsx`.
- Added `backend/tests/gadSpecExtraction.test.ts` testing real multi-column G-1, split vs. combined Floor Charts, Adobe `FreeText` context anchoring, locked-mapping gate, and unlock invalidation.

### Fixed & Refactored (Code Review & Browser QA)
- **Compliance Engine (`backend/src/engine/compliance.engine.ts`):** Preserved `REVIEW_REQUIRED` guard on `CAR_CLEAR_HEIGHT_MM`, switched `RATED_SPEED_MPS` to `NUMERIC_EXACT`, derived `groqInterpretationUsed` from live `GROQ_API_KEY` env presence, and tightened `parseNumericValue` to return `null` for ranges or malformed multi-dot strings.
- **Upload & Memory Safety:** Extracted shared `backend/src/middleware/uploadErrorHandler.ts` (`createMulterUploadErrorHandler`) across `compliance.routes.ts` and `gadWorkspaces.routes.ts`; switched `gadPdfUpload` to `multer.diskStorage` (`os.tmpdir()`) with guaranteed temp cleanup in `gadWorkspaces.controller.ts`.
- **Python Worker Optimization:** Extracted shared `rotate_bgr_clockwise` and `deskew_bgr` helpers into `backend/python/pdf_utils.py` reused by `page_triage.py` and `sheet_discovery.py`; vectorized connected-component filtering in `page_triage.py` via NumPy LUT indexing (`keep_lut[labels]`).
- **Frontend & Responsive QA (`frontend/`):** Replaced `alert(...)` in `frontend/src/App.tsx` with a typed error banner (`ApiCompareReport`, `ApiCompareElevator`, `ApiCompareParameter`); updated `AppHeader.tsx` (`whiteSpace: 'nowrap'`), `GadWorkspacesPage.tsx` (`width: '100%'` and `whiteSpace: 'nowrap'` on `+ New Project`), and verified at `652x800` viewport cleanly.

### Verified (`GAD-F7` + Code Review + QA)
- Backend `tsc` build and `npm test` passed (**`26/26` tests across `11/11` suites**, `0` failures, `0` skipped).
- Frontend `tsc -b && vite build` passed and browser QA re-verification passed at `652x800` with zero horizontal scrollbars or wrapping issues.

### Added (`GAD-F6`: Interactive Elevator & Document Mapping Gate)
- Added dynamic project alignment proposal service `backend/src/services/gads/mappingProposal.service.ts` (`proposeProjectMapping`, `computeMappingSummary`) and mapping types (`GadElevatorMappingEntry`, `GadSheetPairMapping`, `GadProjectMapping`, `GadMappingSummary`) in `backend/src/types/gad.ts`:
  - Pairs matching sheets across Supply-Line and Customer-Approved sets (`EXACT_MATCH`), resolves `"Similar To"` / `"MIRROR"` / `"All Elevators"` 1-to-many rules (`SIMILAR_TO_LINK`), and pairs combined vs. individually split Floor Charts across multiple lifts (`FLOOR_CHART_LINK`).
  - Defaults any Supply-Line sheet lacking Customer-Approved coverage to `FLAGGED_MISSING` (`DEC-011` fail-loudly safeguard) rather than guessing matches across unequal PDFs.
- Extended `backend/src/services/gads/workspace.store.ts` (shared `writeJsonAtomic` helper, `clearDownstreamResultsOnly`, `proposeProjectMappingFile`, `getProjectMapping`, `saveProjectMapping`, plus automatic `mappingSummary` / `mapping.json` invalidation across upload, triage, override, and discovery resets), `backend/src/controllers/gadWorkspaces.controller.ts` (Zod validation + `gad.workspace.mapping_proposed` / `gad.workspace.mapping_saved` / `gad.workspace.mapping_locked` structured correlation logs), and `backend/src/routes/gadWorkspaces.routes.ts` exposing:
  - `POST /api/v1/gads/projects/:projectId/mapping/propose`
  - `GET /api/v1/gads/projects/:projectId/mapping`
  - `PUT /api/v1/gads/projects/:projectId/mapping`
- Added pure unit + Supertest REST API integration tests in `backend/tests/gadMappingProposal.test.ts` verifying exact pairing, 1-to-many `SIMILAR_TO_LINK`, combined ↔ split `FLOOR_CHART_LINK`, out-of-bounds page & self-referential validation errors, draft vs. locked `MAPPED` persistence, and invalidation on re-discovery.
- Extended `frontend/src/services/gadApi.ts` and created `frontend/src/components/GadMappingWorkbench.tsx` integrated into `frontend/src/pages/GadProjectDetailPage.tsx` with the Elevator Inventory & `"Similar To"` Matrix, filterable Sheet-to-Sheet Pairing Matrix, clickable normalized thumbnails on both sides, missing-coverage warning & one-click omission controls, custom manual pair creation, and `Confirm & Lock Mapping →` / `Unlock Mapping to Edit` gate controls.

### Verified (`GAD-F6`)
- Backend `tsc` build and `npm test` passed (**`24/24` tests across `9/9` suites**, `0` failures, `0` skipped).
- Frontend `tsc -b && vite build` passed (`dist/assets/index-BtmIFA43.js`).
- Verified live browser end-to-end flow on `http://localhost:3030/` (`sl_mapping_e2e.pdf` + `approved_mapping_e2e.pdf` -> triage `7 Active / 1 Skipped` -> `Discover Sheets & Elevators →` -> `Propose & Open Mapping Gate →` -> `3 Paired`, `2 Similar-To / Floor Charts`, `1 Flagged Missing` -> `Mark Intentionally Omitted` -> `0 Flagged Missing` -> `Confirm & Lock Mapping →` -> `LOCKED v2` + disabled inputs -> reload persistence -> `"Mapped"` hub stage badge -> clean workspace delete) with `0` console errors and `0` HTTP `>= 400` responses.

### Added (`GAD-F5`: Dynamic Sheet Classification & Elevator / Group Discovery)
- Installed CPU-based `rapidocr>=3.4.0,<4.0.0` (`3.10.0`) and `onnxruntime>=1.20.0,<1.35.0` (`1.32.0`) in `backend/python/requirements.txt` (`.venv/` gitignored) and added `backend/python/sheet_discovery.py`:
  - Uses native PDF text + `AutoCAD SHX Text` annotations instantaneously (`~2s` across 4 sheets) when present, and falls back seamlessly to `RapidOCR` on normalized zoomed KONE title-block crops `(0.79..0.99, 0.87..0.99)` (plus conditional mid-bottom bar `(0.48..0.83, 0.84..0.99)`) and top header strips `(0.03..0.96, 0.02..0.17)` for VariPDM stroke sheets and `PURE_SCAN_NO_TEXT` scans.
  - Dynamically classifies every active non-skipped page into `G_SHEET`, `I_SHEET`, `LAYOUT_A_SHEET`, `LAYOUT_B_SHEET`, `FLOOR_CHART`, or `UNKNOWN_NEEDS_REVIEW`, normalizing `Sheet Code`, `Drawing Number`, `Revision` (ignoring `CAMOS R25.2`), `Page` labels, dynamic tower/group tags, and ranges (`PE1-PE6`, `TB-GL5~GL8`, `TE1 to TE6`) without hardcoded lift prefixes.
  - Extracts and deduplicates `"Similar To"`, `"MIRROR"`, `"All Elevators"`, and `"Typical"` captions alongside inline per-lift exception notes ahead of the `GAD-F6` Mapping Gate.
- Added `backend/src/services/gads/sheetDiscovery.service.ts` (`PythonSheetDiscoveryWorker`), updated `backend/src/types/gad.ts` (`DISCOVERED` stage, `GadPageDiscovery`, `GadDiscoverySummary`), `backend/src/services/gads/workspace.store.ts`, `backend/src/controllers/gadWorkspaces.controller.ts`, `backend/src/routes/gadWorkspaces.routes.ts`, and `backend/src/app.ts` to expose `POST /api/v1/gads/projects/:projectId/discover` with structured `gad.workspace.sheets_discovered` correlation logs.
- Upgraded `frontend/src/services/gadApi.ts`, `frontend/src/pages/GadWorkspacesPage.tsx`, and `frontend/src/pages/GadProjectDetailPage.tsx` with the **Discover Sheets & Elevators →** action, discovered elevator chip strip, detected `"Similar To"` / `"MIRROR"` callout box, per-thumbnail sheet/lift/similarity badges, and `"Sheets Discovered"` stage label.
- Added automated sheet classification, dynamic lift discovery, Floor Chart detection, `Similar To` deduplication, skipped-admin isolation, and triage-override invalidation tests in `backend/tests/gadWorkspaces.test.ts`.

### Verified (`GAD-F5`)
- Benchmarked `sheet_discovery.py` against real VariPDM (`Juhu_SL_G1`), Customer Scan (`Juhu_App_4554`), and `AutoCAD SHX` (`Godrej_FE01`) sheets cleanly.
- Backend `tsc` build and `npm test` passed (**`22/22` tests across `7/7` suites** including `similarToRuleCount === 1` dedupe check).
- Frontend `tsc -b && vite build` passed (`dist/assets/index-CDybtQrg.js`).
- Verified live browser end-to-end flow on `http://localhost:3030/` (`disc_sl.pdf` + `disc_app.pdf` -> triage `4 Active / 1 Skipped` -> `Discover Sheets & Elevators →` -> `PE01`, `PE02` chips, `G-1`, `B-4 (Floor Chart)`, `A-1`, `Similar Rule` badges -> reload persistence -> `"Sheets Discovered"` hub badge -> clean delete) with `0` console errors and `0` HTTP `>= 400` responses.

### Added (`GAD-F4`: Page Pre-Processing, Orientation Fix & Admin-Page Filtering)
- Installed `opencv-python-headless>=4.10.0,<4.13.0` and `numpy>=2.0.0,<2.4.0` in `backend/python/requirements.txt` (`.venv/` gitignored) and added `backend/python/page_triage.py`:
  - Detects sideways scan/CAD orientations (`0°`/`90°`/`180°`/`270°`) using elongated glyph-chain span scoring (`>= 2.5x` aspect ratio) so tall vertical CAD shaft elevations do not trigger false flips, plus weighted-median `HoughLinesP` scanner skew measurement & affine deskew.
  - Classifies each page into `CAD_DRAWING`, `ADMIN_NON_DRAWING` (Shop Drawing Submittal cover forms, scanned email printouts, blank separator sheets), or `FINISHES_OR_SUPPLEMENTAL` and generates normalized upright preview PNGs (`pages/<slot>_norm/`) plus single-page `--render-single` updates without mutating uploaded PDF binaries.
- Extracted shared Python subprocess helper `backend/src/services/gads/pythonWorker.ts` reused across `pdfInventory.service.ts` and new `backend/src/services/gads/pageTriage.service.ts`.
- Extended `backend/src/types/gad.ts`, `backend/src/services/gads/workspace.store.ts`, `backend/src/controllers/gadWorkspaces.controller.ts`, and `backend/src/routes/gadWorkspaces.routes.ts` with:
  - `POST /api/v1/gads/projects/:projectId/triage` (runs cleanup + admin filtering across both uploaded PDFs, transitions stage to `TRIAGED`, emits `gad.workspace.triage_completed` structured correlation logs).
  - `PATCH /api/v1/gads/projects/:projectId/triage` (manual `INCLUDE`/`SKIP` toggle and `0/90/180/270` thumbnail re-render, emits `gad.workspace.triage_overridden`).
  - `GET /api/v1/gads/projects/:projectId/files/:slotKey/pages/:pageNumber/thumbnail?variant=normalized` (`raw` vs `normalized` query validation).
- Upgraded `frontend/src/services/gadApi.ts` and `frontend/src/pages/GadProjectDetailPage.tsx` with the triage action CTA, active/skipped/fixed summary banner, `↻ 90°` & `Skip` per-page thumbnail controls, expandable **Skipped Non-Drawing & Admin Pages** review drawer with 1-click **Include as Drawing** restore, and normalized lightbox previews.
- Added automated triage classification, rotation, normalized thumbnail, manual override, and upload-replacement invalidation tests in `backend/tests/gadWorkspaces.test.ts`.

### Verified (`GAD-F4`)
- Empirically benchmarked `page_triage.py` on real KONE PDF shapes (A4 sideways `SDS` cover forms, scanned emails, A3 customer returns, VariPDM `G-1` vectors, `Godrej` rotated floor charts).
- Backend `tsc` build and `npm test` passed (**`21/21` tests across `7/7` suites**).
- Frontend `tsc -b && vite build` passed (`dist/assets/index-DqShHBsJ.js`).
- Verified live browser end-to-end flow on `http://localhost:3030/` (create project -> upload `triage_sl.pdf` + `triage_approved.pdf` -> `Clean Scans & Filter Admin Pages →` -> `4 Active / 1 Skipped / 1 Orientation Fixed` -> `↻ 90°` manual rotations -> `Include as Drawing` + re-`Skip` -> hard reload persistence -> `"Pages Ready"` stage badge -> clean deletion) with `0` failed requests and `0` console errors.

### Added (`GAD-F3`: Dual Compiled PDF Upload, Inventory & Page Thumbnails)
- Set up local Python PDF inspection worker environment (`backend/python/requirements.txt` with `pymupdf>=1.25.0,<1.27.0`; `.venv/` excluded via `.gitignore`) and added `backend/python/pdf_inventory.py` to inspect encryption/validity, producer metadata (`Acme CAD Converter`, `pdfplot`, scanners), per-page text/vector/annotation counts, page orientation/rotation, and generate `340px`-bounded PNG page thumbnails cleanly.
- Extended GAD workspace types and services (`backend/src/types/gad.ts`, `backend/src/services/gads/pdfInventory.service.ts`, `backend/src/services/gads/workspace.store.ts`) with:
  - Magic-byte `%PDF-` signature validation (tolerating leading UTF-8 BOM `\xEF\xBB\xBF` observed on real exports).
  - Transactional PDF + thumbnail staging that preserves the prior valid file on failed replacements and clears stale downstream `mapping.json` / `crops/` / `results.json` artifacts only after replacement succeeds.
  - Strict canonical thumbnail resolution guards (`resolveThumbnailPath`).
- Added multipart PDF upload and thumbnail endpoints in `backend/src/controllers/gadWorkspaces.controller.ts` and `backend/src/routes/gadWorkspaces.routes.ts`:
  - `POST /api/v1/gads/projects/:projectId/files` (`slPdf` and/or `approvedPdf`, 100 MB per-file ceiling, structured `gad.workspace.files_uploaded` & `pdf_validation_failed` correlation logs).
  - `GET /api/v1/gads/projects/:projectId/files/:slotKey/pages/:pageNumber/thumbnail`.
- Upgraded `frontend/src/services/gadApi.ts` and `frontend/src/pages/GadProjectDetailPage.tsx` with drag-and-drop & replace upload bays, page-count and encoding badges, scrollable page thumbnail grids (`90°` rotation pills), click-to-enlarge preview modal, and reload-persistent status bar.
- Added automated upload, corruption, BOM magic-byte, replacement invalidation, and thumbnail guard tests in `backend/tests/gadWorkspaces.test.ts`.

### Verified (`GAD-F3`)
- Backend `tsc` build and `npm test` passed (**`20/20` tests across `7/7` suites**, including real PyMuPDF inspection on 91-page `test_fixtures/sample_ktoc.pdf`).
- Frontend `tsc -b && vite build` passed (`dist/assets/index-DRxFFpgX.js`).
- Verified live browser end-to-end flow on `http://localhost:3030/` (`test_sl.pdf` 2p VariPDM Vector Sheet + `test_approved.pdf` 3p with Page 2 `90°` badge -> thumbnails HTTP `200` -> modal lightbox -> hard reload persistence -> `"PDFs Uploaded"` badge -> clean deletion) with `50/50` successful network requests and `0` console errors.

### Added (`GAD-F2`: Individual GAD Project Workspaces)
- Added isolated per-project local workspace types (`backend/src/types/gad.ts`) and atomic disk storage engine (`backend/src/services/gads/workspace.store.ts`) storing metadata (`workspace.json`) and subdirectories (`files/`, `pages/`, `crops/`, `reports/`) under gitignored `backend/workspaces/<projectId>/`.
- Added GAD project workspace controller & router (`backend/src/controllers/gadWorkspaces.controller.ts`, `backend/src/routes/gadWorkspaces.routes.ts`) mounted at `/api/v1/gads`:
  - `GET /api/v1/gads/projects`
  - `POST /api/v1/gads/projects` (Zod-validated)
  - `GET /api/v1/gads/projects/:projectId` (strict path-traversal and `projectId` syntax checks)
  - `DELETE /api/v1/gads/projects/:projectId` (recursive disk cleanup)
- Recorded structured JSON logs (`gad.workspace.list`, `created`, `fetched`, `deleted`, `validation_failed`, `invalid_id`, `not_found`) with correlation IDs and durations in `backend/src/controllers/gadWorkspaces.controller.ts`.
- Added typed frontend API client (`frontend/src/services/gadApi.ts`), interactive GAD Project Workspaces Hub (`frontend/src/pages/GadWorkspacesPage.tsx`), individual workspace view (`frontend/src/pages/GadProjectDetailPage.tsx`), and `/gads/projects/:projectId` route handling in `frontend/src/App.tsx`.
- Added automated unit/HTTP integration tests (`backend/tests/gadWorkspaces.test.ts`).

### Verified (`GAD-F2`)
- Backend `tsc` build and `npm test` passed (**`17/17` tests across `7/7` suites**).
- Frontend `tsc -b && vite build` passed (`dist/assets/index-C8UPm1Cb.js`).
- Verified live browser CRUD flow on `http://localhost:3030/` (`/gads` -> inline validation -> create `"Verification Tower 1"` -> direct URL reload on `/gads/projects/<id>` -> `← All Projects` list check -> inline two-step delete -> empty state restored) with `0` console errors and `0` failed requests.

### Added (`GAD-F1`: Top-Level Workflow Selector & Routing)
- Added `frontend/src/components/AppHeader.tsx` shared header component preserving the undistorted KONE logo (`/assets/kone-logo.png`) and adding an explicit `< All Workflows` mode-switch control across sub-workflows.
- Added `frontend/src/pages/ModeSelectorPage.tsx` (`/` root route) presenting the *"What do you want to do?"* entry choice with Option 1 (**Compare GADs** -> `/gads`) and Option 2 (**Compare KTOC Document with TDS** -> `/ktoc-tds`).
- Added `frontend/src/pages/GadWorkspacesPage.tsx` (`/gads` entry shell) displaying the upcoming 4-stage project workflow pending `GAD-F2`.
- Updated `frontend/src/App.tsx`, `frontend/src/pages/LandingPage.tsx`, and `frontend/src/pages/ResultsDashboard.tsx` to route cleanly via browser history across `/`, `/gads`, and `/ktoc-tds` while keeping `POST /api/v1/compliance/compare` intact.

### Verified (`GAD-F1`)
- Frontend `tsc -b && vite build` passed (`0` errors).
- Backend `tsc` build and automated suite (`npm test` — `13/13` tests across `6/6` suites) passed.
- Verified live browser navigation across `http://localhost:3030/`, `/gads`, and `/ktoc-tds` (including `< All Workflows` return and direct URL reload on `/ktoc-tds`) with `0` console errors.

### Documentation & Architecture Alignment
- Restructured `Docs/PRD.md` (`v3.0`) with a dedicated top-level entry selector (**"What do you want to do?"**: `Compare GADs` vs. `Compare KTOC Document with TDS`) and a completely separate **Part II — Branch B: Compare GADs** breaking the GAD workflow into 10 atomic features (`GAD-F1` through `GAD-F10`), concrete sub-steps, Step A exclusions (`.dwg` ignored, admin/email/`SDS` pages skipped with override tray), and a mandatory pre-comparison Elevator & Document Mapping Gate.
- Added `DEC-012` (Dual-Branch Entry Flow & Isolated Local Filesystem Project Workspaces for Compare GADs) and `DEC-013` (Bounded POC Laptop Vision Adapter vs. Strictly Offline Production Default) in `Docs/DECISIONS.md`.
- Updated `Docs/SECURITY.md` with GAD workspace isolation/path-safety requirements and `Docs/IMPLEMENTATION_PLAN.md` (`Step B1`–`Step B6`) to track feature-by-feature incremental implementation.
- Excluded `workspaces/` and `backend/workspaces/` in `.gitignore`.

## [0.3.0] - 2026-11-25

### Added
- `DEC-009` in `Docs/DECISIONS.md`: Strictly Offline, Zero-Third-Party-API Local Architecture (supersedes `DEC-007` and `DEC-008`, mandates removal of `groq-sdk` and prohibits cloud LLMs/APIs).
- `DEC-010` in `Docs/DECISIONS.md`: PDF-to-PDF Drawing Verification & MS2 Material-Order Impact Gate prioritizing per-group/per-elevator discrepancy reporting over automated PDF red-pen markup rendering.
- `DEC-011` in `Docs/DECISIONS.md`: Fail-Loudly Policy — Accuracy Over Silent Fallback (forbids substituting inferior fallback engines; mandates explicit blocking errors when required hardware/vision capability or verification certainty is missing).
- Expanded `Docs/PRD.md` (`v2.0`, `FR-11`–`FR-14`), `Docs/DOMAIN_RULES.md` (Sections 13–14), `Docs/SYSTEM_DESIGN.md`, `Docs/API_DESIGN.md`, `Docs/SECURITY.md`, `Docs/TESTING.md`, and `Docs/IMPLEMENTATION_PLAN.md` to cover:
  - Supply-Line Drawing PDF ↔ Customer-Approved Drawing PDF ("Red-Pen Checklist") supporting printed/handwritten/scanned customer returns, basic Adobe text edits, asymmetric local view shifts, `G-sheet`/`I-sheet`/`A/B`/`Floor Chart` hierarchies, and `SUPPLY_LINE_IMPACT` vs. `LOCAL_CONSTRUCTION_ONLY` vs. `REQUIRES_ENGINEERING_REVIEW` MS2 classifications.
  - KTOC ↔ Supply-Line AutoCAD Group Drawing PDF verification.
  - Zero-compromise fail-loudly policy requiring best-available local engines during testing and explicit capability/hardware reporting upfront.
- Committed working frontend UI refinements (`frontend/index.html`, `frontend/src/App.tsx`, `frontend/src/components/ProcessingModal.tsx`, `frontend/src/pages/LandingPage.tsx`, `frontend/src/pages/ResultsDashboard.tsx`).

### Changed
- Updated `README.md` with current development ports (`5050` backend, `3030` frontend) and expanded offline compliance tool overview.
- Reorganized `Docs/IMPLEMENTATION_PLAN.md` Phases 1–10 cleanly, scheduling `groq-sdk` removal and de-hardcoding as Phase 5 before drawing workflows (Phases 6–9).

### Verified
- Backend TypeScript build (`npm run build`) and automated suite (`npm test` — 13/13 tests across 6 suites) passed.
- Frontend TypeScript check & Vite build (`npm run build`) passed.
- Note: `groq-sdk` removal and drawing-comparison code implementation are documented and scheduled for upcoming phases, not yet implemented in source code.

## [0.2.0] - 2026-10-27

### Added
- Approved dependencies: `groq-sdk`, `zod`, `multer`, `exceljs`, `pdf-parse` (backend).
- Intermediate evidence model (`ExtractedEvidence`) preserving cell addresses and PDF page references (`src/types/evidence.ts`).
- Compliance comparison models with mapping provenance tracking (`src/types/compliance.ts`).
- Groq semantic interpretation provider interface (`IGroqProvider`) and Zod schemas (`src/services/groq/groq.interface.ts`).
- Hermetic `MockGroqProvider` for fast, zero-cost automated testing (`src/services/groq/groq.mock.ts`).
- Production-ready `GroqProvider` with bounded prompts, structured JSON mode, timeout controls, and canonical key hallucination safeguards (`src/services/groq/groq.service.ts`).
- Automated unit test suite verifying Groq mock provider behavior and human-review fallback routing (`tests/groq.service.test.ts`).
- Architecture decisions `DEC-007` (Hybrid Groq Semantic Interpretation) and `DEC-008` (Three-Tier Security Gate) in `Docs/DECISIONS.md`.
- Updated `Docs/SYSTEM_DESIGN.md`, `Docs/SECURITY.md`, and `Docs/IMPLEMENTATION_PLAN.md` reflecting the Groq-integrated hybrid architecture.

## [0.1.0] - 2026-10-27

### Added
- Project scaffold establishing modular monolith architecture.
- Backend initialization with Node.js, Express, and TypeScript.
- Backend structured logger conforming to `LOGGING.md`.
- Request context middleware providing correlation IDs (`x-correlation-id`).
- Centralized error-handling middleware preventing stack trace leakage.
- Health endpoint (`GET /api/v1/health`) complying with `API_DESIGN.md`.
- Automated test suite for the health endpoint and middleware.
- Frontend initialization with React, TypeScript, and Vite.
- Base TypeScript and environment configurations (`.env.example`).
- Project root `.gitignore` and `README.md`.
