# Changelog

All notable changes to the KONE TDS–KTOC Compliance Checker will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added — Branch A (`KTOC ↔ TDS`) Isolated Project Workspaces & Sample Docs (`2026-12-15`)
- **Synthetic Presentation Dataset (`Docs/Sample_KTOC_TDS/`):**
  - Generated 100% synthetic, non-confidential presentation demo files [`demo_horizon_tower_tds.xlsx`](Docs/Sample_KTOC_TDS/demo_horizon_tower_tds.xlsx) and [`demo_horizon_tower_ktoc.pdf`](Docs/Sample_KTOC_TDS/demo_horizon_tower_ktoc.pdf) (*Horizon Meridian Tower — Synthetic Demo Project*, `6` elevators / `78` parameters: `72` matches, `5` intentional mismatches, `1` range review note), leaving `test_fixtures/` untouched for automated tests.
- **Isolated Branch A Workspace Persistence ([`backend/src/types/complianceWorkspace.ts`](backend/src/types/complianceWorkspace.ts), [`backend/src/services/compliance/workspace.store.ts`](backend/src/services/compliance/workspace.store.ts)):**
  - Implemented `ComplianceWorkspaceStore` persisting per-project folders under `backend/ktoc_workspaces/<projectId>/` (overrideable via `KTOC_WORKSPACES_DIR`, gitignored alongside `backend/workspaces/`), with per-project async mutex locks, Windows-safe atomic JSON/file writes, path-traversal guards, magic-byte PDF (`%PDF-`) and Excel (`ZIP`/`OLE2`) validation, and fail-loudly parser protection so corrupt uploads never overwrite previously saved valid reports or files.
- **Backend API & Backward Compatibility ([`backend/src/controllers/complianceWorkspaces.controller.ts`](backend/src/controllers/complianceWorkspaces.controller.ts), [`backend/src/routes/compliance.routes.ts`](backend/src/routes/compliance.routes.ts), [`backend/src/app.ts`](backend/src/app.ts)):**
  - Added `/api/v1/compliance/projects` (`GET`, `POST`), `/api/v1/compliance/projects/:projectId` (`GET`, `DELETE`), and `/api/v1/compliance/projects/:projectId/compare` (`POST`, supporting both new uploads and re-runs over stored workspace documents), while preserving stateless `POST /api/v1/compliance/compare` intact.
- **Frontend Workspace Hub & Saved Results Flow ([`frontend/src/pages/KtocTdsWorkspacesPage.tsx`](frontend/src/pages/KtocTdsWorkspacesPage.tsx), [`frontend/src/pages/KtocTdsProjectDetailPage.tsx`](frontend/src/pages/KtocTdsProjectDetailPage.tsx), [`frontend/src/services/complianceApi.ts`](frontend/src/services/complianceApi.ts), [`frontend/src/types/ktocTds.ts`](frontend/src/types/ktocTds.ts), [`frontend/src/pages/LandingPage.tsx`](frontend/src/pages/LandingPage.tsx), [`frontend/src/pages/ResultsDashboard.tsx`](frontend/src/pages/ResultsDashboard.tsx), [`frontend/src/pages/ModeSelectorPage.tsx`](frontend/src/pages/ModeSelectorPage.tsx), [`frontend/src/App.tsx`](frontend/src/App.tsx)):**
  - Added `/ktoc-tds` workspace hub mirroring `/gads` (create project, list saved projects with stage/assessment badges & counts, 2-step delete confirmation) and `/ktoc-tds/projects/:projectId` opening directly onto `<ResultsDashboard />` whenever a saved report exists, or `<LandingPage />` with staged workspace file cards and `"View Saved Results"` / `"Update Documents"` navigation.
- **Verified (`complianceWorkspaces.test.ts`, `npm run build`, `npm test`):**
  - Added [`backend/tests/complianceWorkspaces.test.ts`](backend/tests/complianceWorkspaces.test.ts) (`4` integration tests covering CRUD, path-traversal/input errors, 7-elevator comparison persistence, re-runs, and invalid magic-byte safety).
  - `npm run build` (`backend tsc` + `frontend tsc -b && vite build`): passed (`exit 0`, `67` modules).
  - `npm test`: **`99 / 99` tests passed across `22 / 22` suites** (`fail 0`, `cancelled 0`, `skipped 0`).

### Added — KONE Browser Tab Favicon (`2026-12-15`)
- Added `<link rel="icon" type="image/png" href="/assets/kone-logo.png" />` and `<link rel="apple-touch-icon" href="/assets/kone-logo.png" />` in [`frontend/index.html`](frontend/index.html) so the KONE logo appears in the browser tab.

### Fixed — Elevator Discovery SAP Aliasing, Slot Pruning, Floor Chart Priority & 180° Triage Guard (`2026-12-15`)
- **Slot Lift ID Lookahead & Prefix Pruning ([`backend/python/pdf_utils.py`](backend/python/pdf_utils.py)):**
  - Updated `_SLOT_PREFIXED_NUM_RE` and `_SLOT_PREFIXED_CODE_RE` in `extract_slot_lift_ids` to use `(?![A-Za-z0-9-])` instead of trailing `\b`, preventing `"ELEVATOR T4-PE04"` from matching `"ELEVATOR T4"` as a bare `"T4"` token, and pruned bare tower prefixes (`prefixed_towers`) alongside bare suffixes whenever a prefixed ID (`T4-PE04`) is present.
- **SAP Numeric Equipment ID Aliasing & Slot Stop-Word Truncation ([`backend/python/discovery/equipment.py`](backend/python/discovery/equipment.py), [`backend/python/discovery/pipeline.py`](backend/python/discovery/pipeline.py)):**
  - Broadened `_EQUIP_NUM_LABEL_RE` for real OCR variants (`Equpment mumber(s)`, `Equipmem numoer(8)`, `Equprnent rumber(a)`), added `_slice_until_slot_stop` / `_SLOT_STOP_KEYWORDS` (`FL ref`, `Drg`, `Issue`, `Page`, `Pa9`, reaction loads) so `collect_trusted_slot_lift_vocab` and `scan_equipment_lines` never ingest revision/page-label tokens (`PA9`) or reaction load IDs (`RM5`), added `extract_sap_equipment_numbers` plus packet-level `sap_to_lift_alias` pairing (`G_SHEET` spec header lift ↔ VariPDM SAP equipment ID such as `46261723` → `T4-PE04`) and `project_lift_vocab` tower/suffix pruning in `discover_pages`, and guarded `fallback_filename` / `mid_lines` fallbacks in `extract_equipment_and_towers` so `UNKNOWN_NEEDS_REVIEW` pages cannot invent new duplicate lift IDs (`PE4`) when `project_lift_vocab` is already established.
- **B-Series Floor Chart Classification & `8 -> B` Drawing Code Recovery ([`backend/python/discovery/classifiers.py`](backend/python/discovery/classifiers.py)):**
  - Boosted `FLOOR_CHART` host scoring (`0.75`) when a verified Floor Chart table is hosted on a `LAYOUT FOR BUILDER` / `B-*` sheet so combined Floor Chart + landing-opening `B-2` pages classify as `FLOOR_CHART` instead of `LAYOUT_B_SHEET`, and mapped OCR `-8-` drawing-code misreads on builder sheets to `B-*`.
- **180° Triage Guard with Bottom-Right Density & Title-Block OCR Tiebreaker ([`backend/python/page_triage.py`](backend/python/page_triage.py)):**
  - Updated `detect_coarse_rotation_deg` so pages with higher bottom-right foreground density (`br_density > tl_density`) require stronger classifier consensus (`>= max(4, 75%)`), and added a deterministic RapidOCR bottom-right title-block keyword tiebreaker (`_count_tb_orientation_hits`) whenever `has_tb_0` is present, preventing false 180° inversions on tall shaft-grid sheets (`B-3`).
- **Verified (`gadGeneralizationStress.test.ts`, `gadTriage.test.ts`, `npm run build`, `npm test`, and Read-Only Real PDF Audit):**
  - Added regression tests in [`backend/tests/gadGeneralizationStress.test.ts`](backend/tests/gadGeneralizationStress.test.ts) and [`backend/tests/gadTriage.test.ts`](backend/tests/gadTriage.test.ts).
  - `npm run build` (`backend tsc` + `frontend tsc -b && vite build`): passed (`exit 0`, `64` modules).
  - `npm test`: **`95 / 95` tests passed across `21 / 21` suites** (`fail 0`, `cancelled 0`, `skipped 0`, `212.09s`).
  - Read-only check against `godrej-t4-pe4-b8e90ea9` (`T4 PE4 SL.pdf` `5` pages + `T4 PE4 Approved.pdf` `7` pages): all `12 / 12` pages triaged at `0°` rotation, classified cleanly (`G-1`, `I-1`, `A-1`, `B-1`, `B-2 (Floor Chart)`, `B-3`), and resolved strictly to `["T4-PE04"]` with zero bogus IDs or `UNKNOWN_NEEDS_REVIEW`.

### Updated — Open-Ended & Extended CAD Dimension Bounds (`gad-rules.v1.json`, Extractors & Validation — 2026-12-15)
- **Updated `dimBounds` & Matching `gSheetBounds` ([`backend/rules/gad-rules.v1.json`](backend/rules/gad-rules.v1.json)):**
  - Raised `SH` (`[2500, 14000]`) and `TRAVEL` (`[2000, 600000]`), and removed upper limits (`null` / unbounded) for `LL` (`[700, null]`), `LR` (`[800, null]`), `BB` (`[800, null]`), `DD` (`[900, null]`), `WW` (`[1200, null]`), `WD` (`[1400, null]`), and `DBG` (`[400, null]`) alongside corresponding G-sheet specification bounds (`car_internal_width: [700.0, null]`, `car_internal_depth: [800.0, null]`, `door_width: [600.0, null]`).
- **Updated Bound Consumers Across TypeScript & Python (`rulePack.ts`, `rule_pack.py`, `spec_tables.py`, `callouts_and_msl.py`, `gadRulePack.test.ts`):**
  - Updated `NumericBoundsSchema` in [`backend/src/services/gads/rulePack.ts`](backend/src/services/gads/rulePack.ts) and tuple loaders/validators in [`backend/python/rule_pack.py`](backend/python/rule_pack.py) to support nullable upper limits (`[lo, null]`) while continuing to reject `lo > hi` when `hi` is specified.
  - Updated upper-bound comparisons in [`spec_tables.py`](backend/python/extractors/spec_tables.py) and [`callouts_and_msl.py`](backend/python/extractors/callouts_and_msl.py) (`extract_dimension_and_hardware_callouts`, `verify_and_recover_page_dimensions`, and `_BB_MISREAD_RE` + `DIM_BOUNDS["BB"]` stacked `DBG → BB` recovery, removing the hardcoded `4000 mm` ceiling).
  - Verified full suite in [`gadRulePack.test.ts`](backend/tests/gadRulePack.test.ts) (`npm run build` + `npm test`: **`93 / 93` tests passed across `21 / 21` suites** in `16` test files).

### Added & Hardened — Generalization Hardening Baseline (`GH-1`–`GH-9`, 2026-12-15)
- **Centralized Versioned Rule Pack (`GH-1`):**
  - Added [`backend/rules/gad-rules.v1.json`](backend/rules/gad-rules.v1.json) (`version: "1.0.0"`) unifying `gSheetSpecRules`, `gSheetBounds`, `dimBounds`, `dimComponentMeta`, `descItemMatchers`, `supplyLineImpactKeys`, `bomImpactPattern`, `localPositionPattern`, and `crossSheetPointerPattern`.
  - Loaded via Zod-validated [`backend/src/services/gads/rulePack.ts`](backend/src/services/gads/rulePack.ts) (TypeScript) and [`backend/python/rule_pack.py`](backend/python/rule_pack.py) (Python), stamped on comparison outputs (`rulePackVersion`) and MS2 exports (`RULE_PACK_VERSION` in CSV & `Rule Pack Version` in XLSX), with TS/Python parity verified in [`backend/tests/gadRulePack.test.ts`](backend/tests/gadRulePack.test.ts).
- **MS2 Comparison Safety Hardening (`GH-2`):**
  - Updated [`backend/src/services/gads/comparison/specEquivalence.ts`](backend/src/services/gads/comparison/specEquivalence.ts), [`specDiff.ts`](backend/src/services/gads/comparison/specDiff.ts), [`elevatorTableBuilder.ts`](backend/src/services/gads/comparison/elevatorTableBuilder.ts), [`floorChartDiff.ts`](backend/src/services/gads/comparison/floorChartDiff.ts), [`actionSummaryBuilder.ts`](backend/src/services/gads/comparison/actionSummaryBuilder.ts), and [`comparisonEngine.service.ts`](backend/src/services/gads/comparisonEngine.service.ts) to block MS2 (`REQUIRES_ENGINEERING_REVIEW`) on one-sided missing `G_SHEET_CORE` / `STRUCTURAL_DIM` / Floor Chart distance fields and incompatible metric units (`m/s` ↔ `m/min`, `m` ↔ `mm`, `mm` ↔ `m` ↔ `cm`), require strict alphanumeric BOM model code equality (`extractStrictAlphanumericCodes`), remove `G_SHEET` tie-break bias on `I_SHEET` conflicts, tag `fallbackSource` (`A_SHEET`/`B_SHEET`/`G_SHEET`) with `G_SHEET` structural fallbacks forced to `NEEDS_VERIFICATION`, emit `floor_chart_vs_g_*` findings without suppression, and use real sheet codes instead of hardcoded `'B-4'`.
- **4-Way Orientation, Adaptive Illumination, Scan Quality & Content Triage (`GH-3`):**
  - Upgraded [`backend/python/pdf_utils.py`](backend/python/pdf_utils.py) (`flatten_scan_illumination`, `adaptive_foreground_mask`, `assess_scan_quality`, `detect_cad_frame_and_title_block`) and [`backend/python/page_triage.py`](backend/python/page_triage.py) for `0°`/`90°`/`180°`/`270°` corner-density + `RapidOCR` orientation voting, frame/TB + OCR content classification (removing blind A4 auto-skipping), and `scanQuality` telemetry (`GadScanQuality`), verified in [`backend/tests/gadTriage.test.ts`](backend/tests/gadTriage.test.ts).
- **English PP-OCRv5 Mobile Recognition & Offline Pre-Warm (`GH-4`):**
  - Centralized `create_rapidocr` in [`backend/python/pdf_utils.py`](backend/python/pdf_utils.py) targeting English `PP-OCRv5` (`LangRec.EN`, `OCRVersion.PPOCRV5`, `ModelType.MOBILE`) across triage, discovery, extraction, and redline workers, and updated [`scripts/bootstrap.mjs`](scripts/bootstrap.mjs) `npm run setup` to pre-warm and cache `en_PP-OCRv5_rec_mobile.onnx` locally for strict offline runtime execution (`DEC-009`).
- **Generalized Discovery, Abstention Gate & Project Lift Vocabulary (`GH-5`):**
  - Added slot-only `extract_slot_lift_ids` in [`pdf_utils.py`](backend/python/pdf_utils.py) and refactored [`discovery/classifiers.py`](backend/python/discovery/classifiers.py), [`discovery/equipment.py`](backend/python/discovery/equipment.py), and [`discovery/pipeline.py`](backend/python/discovery/pipeline.py) to generalize drawing numbers, score sheet categories with confidence-margin abstention (`UNKNOWN_NEEDS_REVIEW`), purge sample literals, and propagate two-pass `project_lift_vocab` for unfamiliar short lift IDs (`L1`/`L2`, `P1`..`P6`).
- **Dynamic Grid Localization & Tiled Dual-Orientation OCR (`GH-6`):**
  - Created [`backend/python/extractors/table_grid.py`](backend/python/extractors/table_grid.py) (`extract_vector_table_cells`, `extract_raster_table_cells`, `find_spec_table_grid`), integrated dynamic title-block detection into [`discovery/ocr_regions.py`](backend/python/discovery/ocr_regions.py), added `ocr_bgr_tiled_dual_orientation` (`2×2` grid, `0.12` overlap, `IoU >= 0.45` dedup) in [`extractors/tokens.py`](backend/python/extractors/tokens.py), and enabled location-independent `G_SHEET` anchoring, grid-cell inset re-crops, and tiled `I`/`A`/`B` OCR in [`spec_tables.py`](backend/python/extractors/spec_tables.py) and [`extractors/pipeline.py`](backend/python/extractors/pipeline.py).
- **View Clustering, DBG Safety & MAD Floor-Chart Outliers (`GH-7`):**
  - Updated [`extractors/callouts_and_msl.py`](backend/python/extractors/callouts_and_msl.py) (`detect_drawing_view_clusters`, uncertain single-`DBG` `NEEDS_VERIFICATION`, `car_dbg <= cwt_dbg` relational check, shifted `"DESCRIPTION OF ITEMS"` label matching) and [`extractors/floor_chart.py`](backend/python/extractors/floor_chart.py) (removed `"10152"` and `1[1I]-` hacks; added MAD threshold `max(1200, 4.0 * MAD)` + highest-confidence `>= 0.90` re-crop acceptance while strictly preserving reversed stop ordering and `A`/`C` sides).
- **Stress Suite, Eval Corpus Harness & Docs (`GH-8`–`GH-9`):**
  - Added 8-test [`backend/tests/gadGeneralizationStress.test.ts`](backend/tests/gadGeneralizationStress.test.ts), [`backend/scripts/evalCorpus.ts`](backend/scripts/evalCorpus.ts) (`npm run eval:corpus`), `.gitignore` entry for `eval_corpus/`, and `DEC-016` / safety documentation updates.
  - Verified full workspace gate: `npm test` passed **`92 / 92` tests across `21 / 21` suites** in `16` test files (`fail 0`, `skipped 0`).

### Added — Per-Elevator Action Summary & Supply-Line Email Generator (2026-12-14)
- **Shared Action Summary Types (`backend/src/types/gad/comparison.types.ts`, `frontend/src/types/gad.ts`):**
  - Added `GadActionSummaryBucket`, `GadActionSummarySource`, `GadActionSummaryItem`, `GadElevatorActionSummary`, and `GadProjectActionSummary`, plus optional `actionSummary?: GadProjectActionSummary` on `GadProjectComparisonResult`.
- **100% Offline Deterministic Action Summary Builder (`backend/src/services/gads/comparison/actionSummaryBuilder.ts`):**
  - Implemented `buildProjectActionSummary` and `formatProvenance` generating concise, provenance-cited action sentences per elevator across `G_SHEET_CORE`, `STRUCTURAL_DIM`, `MSL_ITEMS`, concise per-floor `FLOOR_CHART` schedules (Stop Count, Travel Sum, and every differing floor without duplicating `FLOOR_CHART_DIFF` findings), `NATIVE_ANNOTATION`, `COVERAGE` alerts (`elevators` vs `projectWideItems`), and orphaned `SPEC_DIMENSION_DIFF` findings with strict row-to-finding deduplication and deterministic `groupSignature` generation across `"Similar To"` lifts.
  - Explicitly distinguishes `SL_CHANGE`, all three `MISSING_VALUE` scenarios (`Approved` missing, `SL` missing, both missing), `NEEDS_VERIFICATION`, and `LOCAL_NOTE`, while omitting clean `MATCH` and `CONFIRMED_MATCH_OCR_CORRECTED` rows.
- **Pipeline, Live Reactivity & Export Integration (`comparisonEngine.service.ts`, `analysisStage.ts`, `comparisonExport.handlers.ts`, `checklistExport.service.ts`):**
  - Wired `buildProjectActionSummary` into `runDeterministicComparison`, `verifyTableRowStage` (`PATCH /table-rows/:rowId/verify`), and `updateFindingSignOffStage` (`PATCH /findings/:findingId/sign-off`), and added a read-only in-memory hydration fallback in `GET /api/v1/gads/projects/:projectId/results` for legacy `results.json` workspaces.
  - Updated `checklistExport.service.ts` to insert `Action Summary` as Sheet 2 (`6-sheet` `.xlsx` + matching CSV section) whenever `actionSummary` or `elevatorTables` exist, preserving the legacy `4-sheet` workbook when neither is present.
- **Stage 4 Default Tab & Supply-Line Email Modal (`ActionSummaryView.tsx`, `SupplyLineEmailModal.tsx`, `actionSummaryEmail.ts`, `GadMs2DashboardPanel.tsx`, `GadMs2Dashboard.styles.ts`):**
  - Made **Action Summary** the new default Stage 4 tab (keeping `Elevator Parameter & Dimension Table`, `Floor-Chart Diff Matrix`, `Native PDF Annotations`, and `Coverage & Sheet Alerts` one click away), defaulting to `SL_CHANGE` + `MISSING_VALUE` with count-badged toggles (`Include Missing Values`, `Include Needs Verification`, `Include Local Construction Notes`, `Group identical lifts`), clean-lift collapse strip, inline `View Proof` (2600px Hi-Res modal), and inline `Verify / Edit` wired to `onVerifyTableRow`.
  - Built deterministic offline `buildSupplyLineEmailDraft` + `groupElevatorSummaries` and `<SupplyLineEmailModal />` supporting filter/grouping toggles, editable Subject & Body with manual-edit preservation/reset, 1-click clipboard copy (`Body`, `Subject`, `Subject + Body`), and `.txt` download.
- **Verified (`gadActionSummary.test.ts`, `gadMs2DashboardExport.test.ts`, `npm run build`, `npm test`):**
  - Added `backend/tests/gadActionSummary.test.ts` (`8` tests covering provenance formatting, sentence templates, missing-value variants, floor-chart diff summaries, annotation/coverage routing, `"Similar To"` `groupSignature` parity, live verify/sign-off reactivity, read-only legacy `GET /results`, orphaned finding fallback, and email grouping/drafting) and updated `backend/tests/gadMs2DashboardExport.test.ts` (`6-sheet` modern export alongside preserved `4-sheet` legacy test).
  - `npm run build` (`backend tsc` + `frontend tsc -b && vite build`, `64` modules in `1.92s`): passed (`exit 0`).
  - `npm test`: **`71 / 71` tests passed across `18 / 18` suites** in `13` test files (`fail 0`, `cancelled 0`, `skipped 0`, `176.30s`).

### Fixed — Review Hardening for `37c7452` (F1–F12 — 2026-12-14)
- **F1 — `NEEDS_VERIFICATION` Gate Across All Comparison Loops (`specEquivalence.ts`, `specDiff.ts`, `elevatorTableBuilder.ts`):**
  - Added shared `hasUnverifiedSide(a, b)` helper and checked it **before** `areSpecValuesEquivalent` across all four comparison loops (Layer 1 per-sheet-pair, hierarchical structural, relocatable entity, and unmapped fallback) using distinct `verify|...` bucket keys. Even when primary values happen to match (e.g., `157800 mm` on both sides with a cell conflict), comparison now emits `REQUIRES_ENGINEERING_REVIEW` linked to the table `VERIFY` row so `ms2Verdict` never auto-clears.
- **F2 — Recovered & Inferred Values Marked `NEEDS_VERIFICATION` (`callouts_and_msl.py`, `spec_tables.py`):**
  - Geometric car-plan DBG-stack BB recovery now emits `NEEDS_VERIFICATION` (`confidence: 0.75`) unless the original token literally contains `BB`.
  - `4.5×` CLAHE re-crop recovery emits `NEEDS_VERIFICATION` whenever the recovered callout comes from a synthetic crop box (`LL` above `LR`, left/right `DD`) or normalized OCR label (`0D/D0/OD`, `B8/8B`, `D8G`, `88`, `日日`).
  - Recognizer-only (`use_det=False`) G-sheet cell re-crops emit `NEEDS_VERIFICATION` whenever the recovered value is single-digit, `score < 0.92`, or `strip_table_gridlines` stripped gridlines.
- **F3 — G-Sheet Fragment Merging & Deterministic Conflict Primary (`spec_tables.py`, `extraction.types.ts`):**
  - Added `_merge_cell_line_fragments` (vertical overlap `>= 50%`, horizontal gap `<= 0.012`, preserving separate unit-bearing values) before `_is_valid_g_spec_value` so split tokens (`157800` + `mm`, `EN81-20:` + `2020`) no longer cause false conflicts.
  - Added deterministic conflict primary ranking (1: non-red printed ink via `_is_red_ink_crop` when crop rendering is available, 2: higher token confidence, 3: min `cy`, 4: min `x0`) and optional `alternateValues?: string[]` on `GadSpecParamEntry`.
- **F4 — Exact Numeric Slash-Pair Parsing for `floors_stops` (`specEquivalence.ts`, `specDiff.ts`):**
  - Added `parseSlashPair` (`(\d+)\s*\/\s*(\d+)`) so `53/52` vs `53 / 52 nos` matches by exact `[floors, stops]` integers while differing pairs (`53/51` vs `53/52`) remain `SUPPLY_LINE_IMPACT`, pure integer pairs (`52` vs `53`) remain comparable, and unparseable pairs (`53/52` vs `53 floors`) classify as `REQUIRES_ENGINEERING_REVIEW`.
- **F5 — Scoped SHX OCR Fallback & Preserved Native Confidence (`pipeline.py`, `tokens.py`, `callouts_and_msl.py`, `extraction.types.ts`, `extractionRedlines.handlers.ts`):**
  - Removed `FLOOR_CHART` from `needs_dim_ocr_fallback`, deduplicated fallback OCR tokens against native tokens via `merge_ocr_tokens_without_native_overlap` (`IoU >= 0.3` and same normalized text), emitted `dimOcrFallbackUsed` on page results + redacted `dimOcrFallbackPages` log metric, preserved native/SHX callout confidence at `0.94`, and flagged native-vs-OCR value collisions (excluding pre-disambiguation `guide_rail_dbg`) as `NEEDS_VERIFICATION`.
- **F6 — Tightened BB Suspect Regex & Priority-Sorted Re-Crop Cap (`callouts_and_msl.py`):**
  - Replaced the open `[^\d\s]{1,3}` BB suspect pattern with `_BB_MISREAD_RE` (`88|B8|8B|BB|日日|8日|日8|ВВ`), preventing `2100 LL` from matching as BB.
  - Added `Suspect(code, token, priority, synthetic)` sorting (priority `0` synthetic targeted boxes -> `1` BB-stack -> `2` generic out-of-bounds) with `MAX_RECROPS_PER_PAGE = 8` and `MAX_RECROPS_PER_KEY = 2` so synthetic DD boxes are never starved.
- **F7 — Anchor-Relative G-Sheet Bounds & EN81-20 Section Header Guard (`spec_tables.py`):**
  - Replaced absolute `cx <= 0.16` and `0.22` right-bound coordinates with anchor-relative `label_col_x1` (90th percentile of matched label `x1`) and structure-derived right bounds (`>= 2` columns keep `max(table_right_bound, last_col + 0.04)` and `0.35` floor even if `"Key plan"` sits above at `x≈0.25`).
  - Added `_EN81_SECTION_RE` (`EN81-20` + `headroom|pit|clearance|refuge`) stop detection in the label column while keeping the `Safety code` (`EN81-20:2020`) row, plus `_OUT_OF_SCOPE_LABEL_RE` row filtering.
- **F8 — Request/Worker Timeout Semantics & Structured 504 (`server.ts`, `backend/.env.example`, `specExtraction.service.ts`, `pythonWorker.ts`, `types/api.ts`, `errorMapper.ts`):**
  - Configured `REQUEST_TIMEOUT_MS` (default `600_000`), `server.headersTimeout = 65_000`, and `server.timeout = 0` in `server.ts`, and documented `REQUEST_TIMEOUT_MS` + `GAD_EXTRACTION_TIMEOUT_CEILING_MS` in `backend/.env.example`.
  - Lowered worker extraction timeout floor from `600_000` to `180_000` (`computeSpecExtractionTimeoutMs`, ceiling `1_800_000`), mapped timeout-killed Python workers to HTTP `504` (`PDF_WORKER_TIMEOUT` -> `GAD_EXTRACTION_TIMEOUT`), and included `correlationId` in GAD error payloads (`errorMapper.ts`, `ApiError`). Documented async extraction jobs as **Proposed** (`DEC-015`).
- **F9 & F10 — Shared Gridline Stripping, OCR Flag Context Manager & Warning Propagation (`tokens.py`, `spec_tables.py`, `pipeline.py`):**
  - Extracted `INK_THRESHOLD = 215`, `strip_table_gridlines` (`±2px` dilation), `has_cell_ink` (single-channel grayscale), and `ocr_flags` context manager in `tokens.py`; reused `ocr_flags` in both `spec_tables.py` and `_LazyRapidOCR.__call__`.
  - Replaced `except Exception: continue` in `spec_tables.py` with `(ValueError, RuntimeError, cv2.error)` catching that emits redacted warnings (`warnings` list) without crashing.
- **F11 — Mirrored DD Synthetic Boxes (`callouts_and_msl.py`):**
  - Replaced hardcoded left-edge DD offsets with DBG→door span-relative named constants (`_DD_*`) generating both left and right synthetic boxes so mirrored I-sheet plans recover `DD` (with `NEEDS_VERIFICATION`).
- **F12 — Regression Tests & Verification (`gadComparisonEngine.test.ts`, `gadSpecExtraction.test.ts`):**
  - Updated the two F2 assertions in `gadSpecExtraction.test.ts` (`2100 日日` BB recovery and single-digit border-stripped `car_entrances = 1` cell re-crop) from implicit/`VERIFIED` to `NEEDS_VERIFICATION` per `DEC-011` (inferred/re-cropped single-digit values must require engineer verification rather than silently matching).
  - Added unit/integration regression tests for F1, F3, F4, F5, F6, F7, F8 (timeout formula + 504 `GAD_EXTRACTION_TIMEOUT` with `correlationId`), F9, F10, and F11.
  - `npm run build` (`backend tsc` + `frontend tsc -b && vite build`, `61` modules in `2.27s`): passed (`exit 0`).
  - `npm test`: **`63 / 63` tests passed across `17 / 17` suites** (`fail 0`, `cancelled 0`, `skipped 0`, `177.53s`).

### Fixed & Hardened (SHX Vector-Dimension OCR Fallback, Single-Column G-Sheet Cutoff, I-Sheet `BB`/`DD` Recovery & `floors_stops` Equivalence — 2026-12-13)
- **AutoCAD SHX Vector-Dimension OCR Fallback (`backend/python/extractors/pipeline.py`):**
  - Added dual-orientation `RapidOCR` fallback (`ocr_bgr_dual_orientation`) on `I_SHEET`, `LAYOUT_A_SHEET`, `LAYOUT_B_SHEET`, and `FLOOR_CHART` pages when dense SHX/native CAD tokens yield sparse vector dimension callouts (`< 4` on `I_SHEET`, `< 1` on `LAYOUT_A_SHEET`/`LAYOUT_B_SHEET`/`FLOOR_CHART`), leaving `verify_and_recover_page_dimensions` scoped cleanly and updating `page_method` to `"HYBRID"` whenever `used_ocr` ran on dense CAD pages.
- **Single-Column `G_SHEET` Bound, Cutoff, Cell Re-Crop & Conflict Guard (`backend/python/extractors/spec_tables.py`):**
  - Removed `en\s*81[- ]?20` from `_STOP_SECTION_RE` so `Safety code` (`EN81-20:2020`) cannot stop table parsing, tightened `table_right_bound` (`t.x0 >= 0.22`, excluding `"technical specification"`) for single-column G-sheets, clamped `stop_section_ys` strictly to the left label column (`t.x0 <= anchor_x0 + 0.045`, `t.cx <= 0.16`, non-numbered labels) so Builder Note #8 (`8. Elevator main switch...`) does not truncate lower rows, allowed `5.0×` `use_det=False` cell re-crop even when `matched_cols` is `0` with table gridline border stripping (`> 80%` dark row/col mask) for reliable single-digit `car_entrances` recovery (`0.605 -> 0.944`), and grouped same-cell values to emit a single primary entry flagged `NEEDS_VERIFICATION` when red-pen text conflicts with printed text (e.g., `Travel`: `157800 mm | 162450mm`).
- **`I_SHEET` `BB` CJK-Glyph & Left-Edge `DD` Recovery (`backend/python/extractors/callouts_and_msl.py`):**
  - Broadened `car_width_bb` suspect detection and car-plan DBG-stack fallback to recover CJK/glyph misreads (`2100 日日` → `2100 BB`, guarded by `val_int < max_car_dbg`) and added targeted `4.5× CLAHE` re-cropping along the `I_SHEET` car-plan left edge between DBG and door width callouts to recover rotated vertical `DD` (`1600 DD`).
- **Exact `floors_stops` Slash-Pair Comparison & Extraction Timeout Scaling (`backend/src/services/gads/comparison/specEquivalence.ts`, `backend/src/services/gads/specExtraction.service.ts`, `backend/src/server.ts`):**
  - Compared `floors_stops` and pure `N/M` slash-pairs strictly after whitespace normalization so differing stop counts with matching leading floor counts (`53/51` vs `53/52`) flag `MISMATCH` (`SUPPLY_LINE_IMPACT`) while `53 / 52` vs `53/52` matches.
  - Scaled `PythonSpecExtractionWorker` timeout to `Math.min(1_800_000, Math.max(600_000, totalPages * 45_000))` and set `server.requestTimeout = 1_800_000` so multi-page dual-orientation SHX extraction completes reliably without hitting the 300s default timeout.
- **Verified (`npm run build`, `npm test`, and Read-Only Real-Workspace Audits):**
  - Added 4 regression tests in `backend/tests/gadSpecExtraction.test.ts` and `backend/tests/gadComparisonEngine.test.ts` covering SHX `HYBRID` fallback, single-column G-sheet right bound / Note #8 cutoff / border-stripped `Car entrances` re-crop / conflict flagging, `2100 日日 -> 2100 BB` & left-edge `1600 DD` recovery, and `floors_stops` slash-pair comparison.
  - `npm run build` (`backend tsc` + `frontend tsc -b && vite build`, `61` modules in `2.18s`): passed (`exit 0`).
  - `npm test`: **`59 / 59` tests passed across `17 / 17` suites** (`fail 0`, `cancelled 0`, `skipped 0`, `178.23s`).
  - Isolated read-only workspace verification (`backend/workspaces/` untouched):
    - `l-t-manora-a1-a2-285031ac` (`T1-FE01`, `243.4s`): SL `G-1` extracted `15 / 15` core fields + `equipment_number` (`Car Entrances = 1`, `Travel = 157800 mm` flagged `NEEDS_VERIFICATION`), SL `I-1` extracted `2100 BB` and `1600 DD`, Approved `I-1`/`A-1`/`B-1`/`B-2` recovered dimensions as `HYBRID`, and `buildElevatorComparisonTables` reported **`0` `MISSING` rows** in both `G_SHEET_CORE` and `STRUCTURAL_DIM` (`31` total: `28` match, `2` mismatch, `1` verify, `0` missing).
    - `godrej-reserve-46cee921` (`T1-PE01`–`T1-PE06`, `853.5s`): **`31 / 31 MATCH`** (`0` `MISMATCH`, `0` `VERIFY`, `0` `MISSING`) across all 6 elevators (`CLEAR_WITH_LOCAL_NOTES`).

### Added, Changed & Fixed (Elevator-Wise Table, Dual-Orientation 3-Pass Verification & Streamlined MS2 — Milestones 1–2)
- **Milestone 1 — Dual-Orientation CAD Extraction, Car vs. CWT DBG Split & 3-Pass Verification Loop (`tokens.py`, `spec_tables.py`, `callouts_and_msl.py`, `floor_chart.py`, `pipeline.py`, `ms2Classifier.ts`, `specDiff.ts`):**
  - Added `ocr_bgr_dual_orientation` and `recrop_verify_token` (`4.5×` DPI + CLAHE) in `backend/python/extractors/tokens.py` to recover `90° CW` rotated vertical CAD dimensions (`PH`, `SH`, `HH`, `HR`, `E`, `HT`, `WD`, `DD`) alongside upright text without degrading horizontal tokens.
  - Clamped `G_SHEET` table bounds (`_STOP_SECTION_RE`) before Motor/Electrical/Lighting/Circuit sections and added `_G_SPEC_BOUNDS` + `_is_valid_g_spec_value` in `spec_tables.py` (rejecting motor `rpm` false positives and repairing `m/s[A-Za-z]` OCR typos).
  - Split guide-rail `DBG` cleanly into `car_dbg` (`Car Guide Rail DBG`) vs `cwt_dbg` (`CWT Guide Rail DBG`) via `_disambiguate_dbg_callouts` + `DIM_COMPONENT_META`, unified `TRAVEL` → `travel`, excluded `AH`/`HE`/`FFL`/refuge/trap-door/lights/customer-cutouts, removed B-sheet `LCS`/`LOP`/`HLI` equipment count diffing (`isOutOfScopeKey` in `ms2Classifier.ts` & `specDiff.ts`), and added `verify_and_recover_page_dimensions` (`NEEDS_VERIFICATION` bounds & relational pruning).
  - Added `verify_floor_chart_outliers` (`4.5×` CLAHE re-crop) and `travelSumMm` on Floor Charts (`floor_chart.py`).
- **Milestone 2 — `Similar-To` Specificity Fix, Elevator-Wise Table, Inline Verification API, Export & Stage 4 UI (`specDiff.ts`, `elevatorTableBuilder.ts`, `floorChartDiff.ts`, `comparisonEngine.service.ts`, `analysisStage.ts`, `checklistExport.service.ts`, `ElevatorComparisonTableView.tsx`, `GadMs2DashboardPanel.tsx`):**
  - Fixed `collectHierarchicalStructuralDimsForLift` specificity ranking in `specDiff.ts` so `1–2` lift primary sheets (`scopeLen <= 2`) beat multi-lift overview sheets (`scopeLen >= 3`) during `"Similar To"` inheritance (`0` false `WW` mismatches on inherited lifts).
  - Built `buildElevatorComparisonTables` (`backend/src/services/gads/comparison/elevatorTableBuilder.ts`) producing ordered per-elevator rows (`G_SHEET_CORE`, `STRUCTURAL_DIM`, `MSL_ITEMS` when M/S/L sheets exist) with `Component`, source SL/Approved sheet & page, values, `MATCH`/`MISMATCH`/`VERIFY`/`MISSING` status, verification notes, and linked finding IDs; attached `travelSumMmSl`/`travelSumMmApproved` and `gSheetTravelMm*` on `floorDiffMatrices`.
  - Disabled scanned ink/handwriting redline inclusion in default `runProjectComparisonStage` (`analysisStage.ts` passes `redlines: null` while preserving native Adobe `digitalAnnotations` via `markupCoverageDiff.ts`).
  - Added `PATCH /api/v1/gads/projects/:projectId/table-rows/:rowId/verify` (`verifyTableRowStage` + `VerifyTableRowSchema`) supporting `CONFIRMED_MATCH_OCR_CORRECTED`, `CONFIRMED_SL_IMPACT`, and `CONFIRMED_LOCAL_ONLY` with optional corrected SL/Approved values, multi-lift finding split safety, and atomic `ms2Verdict` recomputation.
  - Updated `checklistExport.service.ts` to add Sheet 2 **`Elevator Dimension Matrix`** (5-sheet `.xlsx` + CSV section when `elevatorTables` exist, preserving 4-sheet compatibility on legacy `results.json`) and Travel Sum summary rows in `Floor-Chart Diff Matrix`.
  - Overhauled Stage 4 frontend (`ElevatorComparisonTableView.tsx`, `GadMs2DashboardPanel.tsx`, `FloorChartDiffMatrixView.tsx`, `GadProjectDetailPage.tsx`, `GadStageActionFooter.tsx`, `GadWorkflowStepper.tsx`, `GadExtractionSummaryPanel.tsx`): made **Elevator Parameter & Dimension Table** the default tab with per-elevator/status/section filters, side-by-side 2600px `<HighResProofViewerModal />` proof inspection, inline OCR correction & MS2 verification, optional `Native PDF Annotations` tab (shown only when present), and streamlined `Extract Specs & Floor Charts → Run Verification & MS2 Comparison →` without ink-hunting clutter.
  - **Verified (`npm run build`, `npm test`, Real-PDF Check & Browser QA):**
    - `npm run build` (`backend tsc` + `frontend tsc -b && vite build`, `61` modules): passed (`exit 0`).
    - `npm test`: **`55 / 55` tests passed across `17 / 17` suites** (`fail 0`, `cancelled 0`, `skipped 0`), including Branch A (`/ktoc-tds`) and regression tests covering `'Trovel'`/`use_det` restoration, `0D -> DD`, stacked `1700 88 -> 1700 BB`, Landing Door `LL`/`HH` & `G_SHEET` structural fallbacks, `Similar-To` specificity, `PATCH /table-rows/:rowId/verify`, and 5-sheet `.xlsx` export.
    - **Extraction & Fallback Hardening (`spec_tables.py`, `pipeline.py`, `callouts_and_msl.py`, `specDiff.ts`):**
      - Fixed `Trovel` OCR alias for `travel` + travel bounds validation, added 5.0× recognizer-only (`use_det=False`) recovery for missed single-digit G-sheet cells (`car_entrances`), and restored stateful `RapidOCR.use_det`/`use_cls`/`use_rec` flags after `use_det=False` calls.
      - Added `0D`/`D0`/`OD` → `DD` normalization, neighbor `4.5×` CLAHE `LL` recovery above `LR`, and geometric `1700 88` car-plan DBG-stack `BB` recovery.
      - Enabled `LAYOUT_B_SHEET` / `LANDING_DRAWING` `LL`/`HH` Priority 3 fallback and `G_SHEET` Technical Spec Priority 5 fallback (`BB`/`DD`/`CH`/`LL`/`HH`/`Travel`) in `collectHierarchicalStructuralDimsForLift`.
      - Read-only verification on `godrej-reserve-46cee921` (`T1-PE01`–`T1-PE06`) confirmed **`31 / 31 MATCH`** (`0` `MISMATCH`, `0` `VERIFY`, `0` `MISSING`) across all 6 elevators.

### Added & Improved (Dynamic Zero-Hardcoding GAD V2 — Phases V2.1–V2.6 per `DEC-014`)
- **Phase V2.1 — Strict 15-Field `G_SHEET` Scope & Out-of-Scope Drop (`spec_tables.py`, `tokens.py`, `pipeline.py`, `ms2Classifier.ts`, `specDiff.ts`):**
  - Narrowed `G_SHEET` `SPEC_ROW_RULES` strictly to `equipment_number` plus the 15 core Technical Specification parameters (`kone_product_type`, `rated_load`, `num_persons`, `rated_speed`, `accel_rate`, `floors_stops`, `car_internal_width`, `car_internal_depth`, `car_internal_height`, `car_area`, `car_entrances`, `door_width`, `door_height`, `safety_code`), adding `m2`/`m²` support in `parse_numeric_and_unit`.
  - Removed out-of-scope `EN81-20` Headroom & Pit clearance extraction/comparison (`en81_row_*`), `MAXIMUM REACTION LOADS` (`reaction_mr_*`, `reaction_pit_*`), `Guide Rail Force` (`guide_rail_*`), `car_mass_k_t`, and electrical fuse parameters from Python extractors and TypeScript diffing (`isOutOfScopeKey`).
- **Phase V2.2 — `I_SHEET` Primary Dimensions, `A_SHEET` Fallback & `B_SHEET` Travel/Equipment Inventory (`callouts_and_msl.py`, `specDiff.ts`, `ms2Classifier.ts`, `extraction.types.ts`):**
  - Added `top_floor_datum_e` (`E`), `top_height_ht` (`HT`), `b_sheet_travel`, `b_sheet_shaft_height` (`extract_b_sheet_shaft_specs`), and position-independent B-sheet landing equipment inventory (`extract_b_sheet_equipment_counts` emitting `b_equip_count_*` for `lcs`, `hli`, `lci`, `lop`, `frd`, `frm`, `switch_button`).
  - Added `collectHierarchicalStructuralDimsForLift` in `specDiff.ts` enforcing `I_SHEET > A_SHEET(SH/PH/CH/HH) > B_SHEET(LR/HR) > other` precedence and position-independent B-sheet equipment count diffing (`SUPPLY_LINE_IMPACT`).
- **Phase V2.3 — Dynamic Full-Page Floor Chart Localization & Strict 4-Field Comparison (`floor_chart.py`, `pipeline.py`, `floorChartDiff.ts`):**
  - Replaced the fixed top-14% Floor Chart header lock with single-pass coarse OCR + border-stripped OpenCV H×V table-grid intersection detection (`detect_table_grid_boxes` requiring `>= 4` crossings after stripping `>= 80%` page-spanning frame lines, + `locate_floor_chart_strip_boxes` 2D y/x clustering with `_FC_HINT_RE` gating on non-Floor-Chart sheets) and raised `median_dy` / `max_grid_y` caps (`0.08` / `0.95`).
  - Narrowed Floor Chart diffing in `floorChartDiff.ts` strictly to 4 fields (`Number of Floors`, `Floor Marks`, `Opening Side A/C`, `Interfloor Height`), dropping `landingDevices` diffing.
- **Phase V2.4 — Dynamic `DESCRIPTION OF ITEMS` & Zero Hardcoded Strings (`callouts_and_msl.py`):**
  - Captured any unseen numbered table row dynamically (`item_<num>_<slug>`) in `parse_description_of_items_table` and removed legacy hardcoded contractor initials (`nty|vhy|vky|rah[il]|ecof`) in favor of generalized CAD/date token exclusions.
- **Phase V2.5 — Visual Comment & Annotation Locator + Client-Agnostic Stamp Previews (`redline/filters.py`, `redline/detectors.py`, `redline/pipeline.py`, `redline.types.ts`, `analysisStage.ts`, `markupCoverageDiff.ts`):**
  - Purged all hardcoded client, consultant, developer, and reviewer strings (`L&T`, `LODHA`, etc.) and shifted-CAD text-diff suppression across `backend/python/`.
  - Removed whole-sheet `BLACK_CROSSOUT_DIFF` alignment/residual diffing in favor of 5-color HSV ink segmentation (`RED`, `BLUE`, `GREEN`, `MAGENTA`, `HIGHLIGHTER`, `PURPLE`), coordinate-free black ink handwriting morphology (`BLACK_HANDWRITING`), native PDF annotation context cards (`DIGITAL_ANNOTATION`), and 9-zone `compute_location_label` (`Upper-Left`..`Lower-Right`) scanning each unique Approved page once.
  - Replaced silent stamp dropping with preserved crop thumbnails on `APPROVAL_STAMP` items (`cropFilename`, `locationLabel`, `inkColor`, `reason`) detected geometrically (`is_circular_seal_crop`, formal title-block zones, generic approval regex, and 3-page cross-page histogram clustering `_reclassify_cross_page_stamps`).
- **Phase V2.6 — Visual-First Redline UI, Ignored Stamps Dropdown, Export & Verification (`GadRedlineGalleryPanel.tsx`, `GadMs2DashboardPanel.tsx`, `Ms2FindingCard.tsx`, `FloorChartDiffMatrixView.tsx`, `GadProjectDetailPage.tsx`, `checklistExport.service.ts`):**
  - Updated Visual Comments & MS2 cards with `Page N · <locationLabel>` locator pills, 1-click `Open Hi-Res Full Sheet`, de-emphasized low-confidence OCR, strict 4-field Floor Chart Diff columns, and a collapsed-by-default `"Ignored Signatures & Stamps (N)"` drawer displaying clickable crop thumbnails -> `<HighResProofViewerModal />`; added a `Location` column to CSV and Sheet 2 of the `.xlsx` export.
  - **Verified (`npm run build`, `npm test`, Live PDF Checks & Read-Only Browser QA):**
    - `npm run build` (`backend tsc` + `frontend tsc -b && vite build`, `61` modules in `2.03s`): passed (`exit 0`).
    - `npm test`: **`51 / 51` tests passed across `17 / 17` suites** (`fail 0`, `cancelled 0`, `skipped 0`), including full Branch A (`/ktoc-tds`) and new V2 regression tests in `gadSpecExtraction.test.ts`, `gadComparisonEngine.test.ts`, `gadRedlineHunt.test.ts`, and `gadMs2DashboardExport.test.ts`.
    - Isolated live 25-page SL vs. 18-page Approved PDF E2E audit (`audit_v2.ts` in temp dir, `backend/workspaces/` untouched): `0` out-of-scope keys (`en81_row_*`/`reaction_*`/`car_mass`/`main_fuses`), exact 15-field `G_SHEET` keys (`+ equipment_number`), `3` B-sheet equipment inventory counts, `43` visual comments (`31` `COLOR_INK_HSV` + `12` `BLACK_HANDWRITING`, retaining `APP p4`/`p5`/`p14` notes), `71` `APPROVAL_STAMP` crops saved (`allStampCropsSaved: true`), `csvLen: 65147`, `xlsxLen: 43095`. Subsequent targeted read-only verification on `sl.pdf` pages 24–25 after border-line subtraction confirmed **`53 / 53` stops across all 6 lifts (`T1-PE01`–`T1-PE06`)**.
    - Live read-only browser QA on `http://localhost:3030` (`/`, `/gads`, read-only `godrej-reserve-7e02c694` + 2600px Hi-Res modal zoom `150%`, `/ktoc-tds`): **`0` console errors** and **`0` failed/4xx/5xx HTTP requests**.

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
