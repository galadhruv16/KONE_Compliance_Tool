# KONE Compliance Tool (TDS–KTOC & Compare GADs)

Internal, strictly offline engineering compliance and Milestone 2 (`MS2`) verification workbench for KONE elevator documentation.

From the root landing selector (`/` — *"What do you want to do?"*), active engineering focus is exclusively **GAD Comparison** (`DEC-021`):

1. **Branch A — Compare KTOC Document with TDS (`/ktoc-tds`) *(Frozen / Dormant — `DEC-021`)*:** Retained in the codebase untouched, but excluded from active focus, code analysis, and `npm test` until explicitly reactivated by the user.
2. **Branch B — Compare GADs (`/gads`):** End-to-end visual and structured comparison between a compiled **Supply-Line Drawing PDF** (VariPDM vector strokes / AutoCAD SHX / text) and a **Customer-Approved Drawing PDF** (native text, Adobe markups, or scanned red-pen PDFs) inside isolated local project workspaces (`backend/workspaces/<projectId>/`).
3. **Branch C — KTOC ↔ AutoCAD Group PDFs *(Deferred / Future Phase 9)*:** Direct KTOC-to-AutoCAD drawing verification, deferred until Branch B validation is complete.

> **Phase 2 Project-Centric Workspace (`DEC-027`, 2027-01-02 — Implemented):** `/` is now **Projects Home** listing Unified Projects (`backend/projects/`) plus read-only adopted legacy PDF (`backend/workspaces/`) and DWG (`backend/dwg_workspaces/`) workspaces. Entering a project opens an exclusive workspace (`/projects/:projectId`) with a slim top nav (`Dashboard` | `Elevators & Specs` | `Compare GADs` | `TDS & KTOC`), unified **Compare GADs** accepting **CAD (`.dwg`/`.dxf`) or PDF** (single, multi-PDF, folder, or ZIP via `pdf_bundle_ingest.py`) independently per slot (including `SL DWG ↔ Approved PDF`), progressive **Elevator Specs** (4-section **Supply-Line Drawings** latest-revision view with disclaimer + verified SL overrides + Hi-Res Proof Viewer, and a separate schema-ready **Supply-Line Order Form** view driven by `order-form-specs.json`), and a clean pending-merge integration slot for frozen Branch A (see local `Docs/PROJECT_WORKSPACE_REVAMP_PLAN.md` and `Docs/BRANCH_A_MERGE_CONTRACT.md`). Legacy `/gads/*`, `/dwg-gads/*`, and frozen `/ktoc-tds/*` routes remain intact.

---

## Key Features

### Branch A — TDS ↔ KTOC Compliance Checker (`/ktoc-tds`) *(Frozen / Dormant — `DEC-021`)*
> Excluded from active focus, analysis, and automated testing (`npm test`) until explicitly reactivated. Code remains untouched in the repository.
- Isolated per-project workspaces (`backend/ktoc_workspaces/<projectId>/`, gitignored) preserving uploaded Excel TDS + KTOC PDF files and saved compliance reports so completed runs open immediately onto the results dashboard.
- Dynamic multi-elevator sheet/column discovery from arbitrary customer Excel workbooks and KONE KTOC PDFs (`50 MB` upload cap per file, magic-byte validated).
- Deterministic unit normalization and exact numeric equality checks (rejecting ranges, ambiguous aliases, and unverified units into `REVIEW_REQUIRED` / `NOT_COMPARABLE`).
- Offline alias resolution (`MockGroqProvider` deterministic token normalizer — zero external LLM/API calls) and printable/PDF report dashboard with Excel cell and PDF page/column provenance.

### Branch B — Compare GADs Workspace Pipeline (`/gads`)
1. **Isolated Workspaces & Dual PDF Ingestion (`100 MB`/file):** Per-project local directories (`files/`, `pages/`, `crops/`, `reports/`) storing state cleanly without an external database server.
2. **Scan Normalization & Admin-Page Triage (`page_triage.py`):** OpenCV automatic `90°` / `180°` / `270°` rotation and skew correction, blank/cover/email/submittal page filtering into a manual override tray, and normalized preview rendering.
3. **Adaptive Sheet Discovery & View-Bag Classification (`sheet_discovery.py`):**
   - Extracts title-block metadata from `AutoCAD SHX Text`, VariPDM vector strokes, and multi-region `RapidOCR` (with a gated `2×2` coarse canvas sweep `run_coarse_canvas_sweep` and CLAHE fallback when view hits are sparse or title blocks are missing).
   - Evaluates declarative `viewSignatures` (`17` canonical `GadSubViewTag` tags including `CAR_INTERIOR_ITEMS` and `COP_PANEL_VIEW`) and `coverPageExclusions` from [`backend/rules/gad-rules.v1.json`](backend/rules/gad-rules.v1.json) (`v1.1.0`) first (`detect_sub_views`, `classify_sheet_category_with_mode`), emitting `discoveryMode` (`TITLE_BLOCK_CONVENTION` vs. `CONTENT_DRIVEN`), anchoring `g_sheet_lift_vocab` to any `TECH_SPEC_TABLE` page, and keeping architectural cover/index sheets safely under `UNKNOWN_NEEDS_REVIEW`.
   - Separates view-owner lifts from contract title-block lift ranges (`contractElevatorIds`), ignores non-lift prefixes (`RM`, `RP`, `EN`, etc.), and detects `"Similar To"` / `"Similar Elevator Of"` / `"MIRROR"` rules.
4. **Interactive Two-Tier Elevator & Document Mapping Gate (`mappingProposal.service.ts`):**
   - Runs **Tier 1** conventional/same-category pairing (Floor Chart clustering, exact/compatible `sheetCategory` + `drawingNumber`/`sheetCode`/`subViews`, N-to-1 split `G_SHEET` merges, and 1-to-N `"Similar To"` links with `1–2` lift primary specificity precedence) followed by **Tier 2** (`runTier2CrossCategoryMapping`) cross-category M-to-N view-overlap split/merge pairing across remaining sheets, while rejecting `HOOK_TERRACE_PLAN` mismatches, empty-view covers, and disjoint lifts and surfacing `UNMATCHED_SL_SHEET` (`FLAGGED_MISSING`) / `UNMATCHED_APPROVED_SHEET` (`PROPOSED`) before locking `mapping.json`.
5. **SubView-Driven CAD Spec & Schedule Extraction (`spec_extractor.py`):**
   - Propagates `subViews` to Python extractors (`SpecExtractionPageInput` / `buildExtractionPageInputs`), triggering G-Spec (`TECH_SPEC_TABLE`, shifted down to `t.cy <= 0.75` and `table_grid` `gy0 <= 0.72`), Floor Chart (`FLOOR_CHART_SCHEDULE` while keeping dense native `< 800` drawings Floor Charts OCR-free), tiled dim OCR, `DESCRIPTION OF ITEMS`, and B-shaft specs regardless of rigid `sheetCategory`, while stamping per-entry `sourceView` provenance (`_detect_view_provenance_clusters`).
   - Neighbor-bounded multi-column `G_SHEET` spec table parser strictly scoped to `equipment_number` + the 15 core Technical Specification parameters (anchor-relative stop/right bounds, same-line fragment merging, deterministic conflict primary selection, EN81-20 section header guard, and rejecting motor `rpm`).
   - Dual-orientation (`0°` + `90° CW`) `RapidOCR` recovery (scoped to `I`/`A`/`B`/dimensional-view/`UNKNOWN_NEEDS_REVIEW` sheets; dense native `FLOOR_CHART` stays `NATIVE_TEXT`) and automated `4.5×` CLAHE re-crop verification (`NEEDS_VERIFICATION` flagging for inferred, normalized, synthetic, or border-stripped/single-digit recoveries) across structural dimensions (`SH`, `PH`, `CH`, `E`, `HT`, `HH`, `HR`, `WW`, `WD`, split `Car DBG` vs `CWT DBG`, `BB`, `DD`, `LL`, `LR` — excluding `AH`/`HE`/`FFL`/refuge/trap-door/`LCS`/`LOP`/`HLI` noise).
   - Dynamic 4x OCR `"DESCRIPTION OF ITEMS"` tables (`item_<num>_<slug>`), geometric `COP Position` (`Center` / `Left` / `Right`), border-stripped OpenCV H×V dynamic 4-field `FloorChartMatrix` schedules (`Floor NO`, `Floor Mark`, `Opening Side A/C`, `Interfloor Height`, `travelSumMm`, outlier re-crop), and native Adobe PDF markup extraction (`FreeText`, `Ink`, `Highlight`, `StrikeOut`, etc.).
6. **View-Ranked Comparison, Per-Elevator Action Summary, Inline Verification & MS2 Export (`actionSummaryBuilder.ts`, `comparisonEngine.service.ts`, `checklistExport.service.ts`):**
   - Hydrates `"Similar To"` fleets with 1–2 lift specificity precedence, collects `G_SHEET_CORE` specs from any `SPEC_TABLE` page (`hasGCoreSpecTable`), supports cross-layout `M`/`S`/`L` pairs via `CAR_INTERIOR_ITEMS`/`COP_PANEL_VIEW` (`isMslSheetPair`), ranks structural dimensions by `sourceView` first and `sheetCategory` second across Tiers 1–5 (forcing `NEEDS_VERIFICATION` on unclassified Tier 4 `UNKNOWN_NEEDS_REVIEW` dims per `DEC-011`), disables scanned ink/redline hunting by default (`redlines: null` while preserving native digital PDF annotations and unmatched sheet coverage alerts), classifies findings strictly into `SUPPLY_LINE_IMPACT` (blocks MS2), `LOCAL_CONSTRUCTION_ONLY`, or `REQUIRES_ENGINEERING_REVIEW`, and builds a 100% offline deterministic `actionSummary` per elevator + project-wide alerts.
   - Frontend Stage 4 dashboard opens by default on **Action Summary** (`ActionSummaryView.tsx`, defaulting to SL Changes + Missing Values with count-badged toggles for compact collapsible **Drawing Alerts**, Local Construction Notes, and `"Group identical lifts"` enabled by default, collapsed clean-lift strip, inline `View Proof`, inline `Verify / Edit`, and `<SupplyLineEmailModal />` with direct imperative lines `Change <ShortLabel> from <SL> to <Approved>`, optional `"Include sheet/page refs"` and `"Selected lift only"` toggles, 1-click Copy, `.txt`, and Outlook `.eml` draft download), while keeping **Elevator Parameter & Dimension Table** (`ElevatorComparisonTableView.tsx`), **Floor-Chart Diff Matrix**, optional `Native PDF Annotations`, and `Coverage & Sheet Alerts` tabs one click away. Under **Policy A (`DEC-022`)**, clean matches from fallbacks/re-crops resolve straight to `MATCH` (keeping provenance), genuine mismatches classify straight to `SUPPLY_LINE_IMPACT` / `LOCAL_CONSTRUCTION_ONLY`, and only incompatible units, genuine same-tier conflicting values, unparseable `floors_stops`, unmatched sheets, and unreadable/failed drawings stay under **Drawing Alerts**. Supports 1-click **100%–500% 2600px Hi-Res Proof Viewer** (`?variant=hires`), inline OCR correction (`PATCH /api/v1/gads/projects/:id/table-rows/:rowId/verify` with multi-lift finding split safety), and formula-sanitized **6-sheet Excel (`.xlsx`)** / **CSV** exports (`Action Summary` + `Elevator Dimension Matrix` + optional DWG `CAD Signals` sheet, and Floor-Chart diff matrix in CSV).
7. **Multi-Folder CAD Uploads & Multi-Tower Scaling (`/dwg-gads`):** Recursive folder drag-and-drop (`webkitGetAsEntry()`), automatic non-CAD file filtering, folder badges (`relativePaths`), `500` CAD files/slot (`2 GB` request ceiling), chunked ODA conversion (`ODA_BATCH_SIZE = 20`), folder-scoped duplicate detection/sorting, and cross-tower isolation in both roster reconciliation and mapping proposal.

---

## Architecture, Privacy & Safety Policy

- **100% Local & CPU-Only Offline Execution:** Zero external LLM, cloud OCR, or network API calls (`OfflineRapidOcrVisionReader`, offline `MockGroqProvider`). Designed to run cleanly on standard CPU-only workstations.
- **Fail-Loudly Safety Policy:** Ambiguous mappings, failed OCR, unmatched drawings, or unmapped parameter changes never auto-clear as matches; they block under `REVIEW_REQUIRED` / `REQUIRES_ENGINEERING_REVIEW`.
- **Private Data Exclusion:** Local engineering docs (`Docs/`), project workspaces (`backend/workspaces/`, `backend/ktoc_workspaces/`), uploaded files (`uploads/`), `.env*` secrets, and `.pdf`/`.xlsx`/`.csv`/`.pptx`/`.dwg` fixtures are gitignored and never tracked in version control.

---

## Repository Structure

```text
KONE_Compliance_Tool/
├── AGENTS.md                        # Mandatory AI coding agent & contributor rules
├── CHANGELOG.md                     # Detailed milestone, bug-fix & verification log
├── package.json                     # Root runner scripts (setup, start, dev, build, test)
├── scripts/
│   └── bootstrap.mjs                # Auto-provisions npm deps, .env, Python .venv & spawns apps
├── backend/
│   ├── .env.example                 # Default PORT=5050, NODE_ENV, LOG_LEVEL, CORS_ORIGIN
│   ├── python/
│   │   ├── requirements.txt         # pymupdf, opencv-python-headless, numpy, rapidocr, onnxruntime
│   │   ├── pdf_utils.py             # Shared PDF/image conversion, rotation, deskew & lift helpers
│   │   ├── pdf_inventory.py         # Encoding detection & raw thumbnail rendering
│   │   ├── page_triage.py           # 4-way scan orientation, scanQuality & admin-page filtering
│   │   ├── sheet_discovery.py       # Discovery CLI + facade -> discovery/ package (multi-pass lift vocab)
│   │   ├── discovery/               # Dynamic TB regions, weighted classifiers, equipment & pipeline
│   │   ├── spec_extractor.py        # Spec extraction CLI + facade -> extractors/ package
│   │   ├── extractors/              # table_grid, tiled tokens, spec tables, callouts/MSL & floor charts
│   │   ├── rule_pack.py             # Offline Python loader for backend/rules/gad-rules.v1.json
│   │   ├── redline_hunter.py        # Redline CLI + facade -> redline/ package
│   │   └── redline/                 # Modular detectors, noise filters, alignment & pipeline
│   ├── rules/
│   │   └── gad-rules.v1.json        # Versioned v1.1.0 extraction matchers, viewSignatures, cover exclusions & MS2 rules
│   ├── scripts/
│   │   └── evalCorpus.ts            # Local corpus evaluation harness (npm run eval:corpus)
│   ├── src/
│   │   ├── app.ts / server.ts       # Express server (:5050), CORS, error & upload middleware
│   │   ├── types/
│   │   │   ├── gad.ts               # Re-export barrel for GAD types
│   │   │   └── gad/                 # Modular workspace, triage, discovery, mapping, extraction, redline & comparison types
│   │   ├── routes/                  # health.routes.ts, compliance.routes.ts, gadWorkspaces.routes.ts
│   │   ├── controllers/
│   │   │   ├── compliance.controller.ts
│   │   │   ├── complianceWorkspaces.controller.ts
│   │   │   ├── gadWorkspaces.controller.ts  # Controller barrel
│   │   │   └── gads/                # Modular REST handlers, Zod schemas & error mappers
│   │   ├── engine/ / parsers/       # Branch A Excel/PDF parsers & deterministic compliance engine
│   │   └── services/
│   │       ├── compliance/          # Branch A isolated workspace store (backend/ktoc_workspaces/)
│   │       └── gads/
│   │           ├── rulePack.ts      # Zod-validated singleton loader for gad-rules.v1.json
│   │           ├── workspace/       # Atomic persistence, project mutexes & stage orchestrators
│   │           ├── comparison/      # MS2 classifier, actionSummaryBuilder, spec/elevator-table/floor-chart/coverage diff modules
│   │           ├── workspace.store.ts / comparisonEngine.service.ts  # Service facades
│   │           └── ...              # Mapping proposal, triage, workers & checklist export
│   └── tests/                       # Node test suite: npm test runs 27 active files / 32 suites / 244 tests (gad*.test.ts, dwg*.test.ts, health.test.ts)
└── frontend/
    └── src/
        ├── App.tsx                  # Client routes: /, /gads, /gads/projects/:id, /ktoc-tds, /ktoc-tds/projects/:id
        ├── constants/               # gadLabels.ts (stage, verdict, category & sub-view labels)
        ├── utils/                   # formatters.ts, actionSummaryEmail.ts (grouping & SL email formatter)
        ├── types/                   # Canonical frontend GAD & KTOC/TDS types
        ├── hooks/                   # useGadProjectWorkspace.ts (workspace actions & race guards)
        ├── services/                # apiClient.ts, complianceApi.ts & gadApi.ts
        ├── pages/                   # ModeSelectorPage, GadWorkspacesPage, GadProjectDetailPage,
        │                            # KtocTdsWorkspacesPage, KtocTdsProjectDetailPage, LandingPage, ResultsDashboard
        └── components/
            ├── common/              # AppHeader, ProcessingModal, HighResProofViewerModal
            └── gads/
                ├── project/         # Workflow stepper, upload bays, triage/discovery/footer banners
                ├── mapping/         # GadMappingWorkbench, ElevatorInventoryTable, SheetPairCard
                ├── ms2/             # GadMs2DashboardPanel, ActionSummaryView, SupplyLineEmailModal, ElevatorComparisonTableView, Ms2VerdictBanner, Ms2FindingCard, FloorChartDiffMatrixView
                └── GadExtractionSummaryPanel.tsx
```

---

## Prerequisites & Environment Setup

### System Prerequisites
- **Node.js:** `>= 22.0.0` (required for `--env-file-if-exists=.env` and built-in `node --test`)
- **npm:** `>= 10.0.0`
- **Python:** `3.10+` (used automatically to create `backend/python/.venv`)

### Environment Variables
If `backend/.env` does not exist yet, `npm start` / `npm run setup` copies [`backend/.env.example`](backend/.env.example) automatically:

```env
PORT=5050
NODE_ENV=development
LOG_LEVEL=info
CORS_ORIGIN=http://localhost:3030
REQUEST_TIMEOUT_MS=600000
GAD_EXTRACTION_TIMEOUT_CEILING_MS=1800000
```

---

## Quick Start & Workspace Commands

Run all commands from the repository root (`KONE_Compliance_Tool/`):

```bash
# 1. One-command setup, build & single-port production start (recommended)
# Creates backend/.env, installs npm deps, provisions backend/python/.venv,
# compiles backend (tsc) + frontend (Vite), and serves API + UI on one port:
#   - App & API: http://127.0.0.1:5050
npm start

# 2. Hot-reload development mode (tsx watch backend :5050 + Vite dev frontend :3030)
npm run dev

# 3. Provision environment, npm packages, and Python .venv without starting servers
npm run setup

# 4. Type-check and build both backend (tsc) and frontend (tsc -b && vite build)
npm run build

# 5. Run GAD + shared health automated tests ONLY (Branch A excluded per DEC-021)
npm test

# 6. Run offline accuracy benchmarking against an optional local eval corpus directory
npm run eval:corpus

# 7. Package standalone offline Windows desktop installer (release/KONE_Compliance_Tool_Setup.exe)
npm run package:exe
# Optional flags: --dry-run, --skip-build, --skip-iexpress, --skip-python

# 8. Build lightweight app-only patch ZIP (~0.56 MB) for rapid updates without rebuilding Node/Python
npm run package:patch
# Optional flags: --skip-build, --out <zipPath>
```

---

## Windows Desktop `.exe` Packaging & IT Admin Allowlist Guide

For teams without a shared server or VM (`DEC-022`), build a self-contained offline installer on a Windows build machine and distribute it to individual laptops:

```bash
# Check prerequisites without copying files
node scripts/build-windows-exe.mjs --dry-run

# Build release/KONE_Compliance_Tool_Setup.exe (bundles Node, Python, PP-OCRv5 models, backend & UI)
npm run package:exe
```

On non-Windows hosts, trigger the manual **`Build Windows Setup EXE`** GitHub Actions workflow ([`.github/workflows/build-windows-setup.yml`](.github/workflows/build-windows-setup.yml), `workflow_dispatch` on `windows-latest`) to build `KONE_Compliance_Tool_Setup.exe`, `KONE_Compliance_Tool_Portable.zip`, `KONE_Compliance_Tool_Patch.zip`, and `ALLOWLIST_MANIFEST.txt` as downloadable release artifacts.

### Runtime Layout on Each User Laptop
- **Application install folder:** `%LOCALAPPDATA%\KONE_Compliance_Tool\` (user-writable — **no admin rights required** once allowlisted)
- **User workspace data folder:** `%LOCALAPPDATA%\KONE_Compliance_Tool_Data\` (`workspaces/` and `dwg_workspaces/`, kept separate from binaries)
- **Local network binding:** `http://127.0.0.1:5050` (auto-picks the first free port in `5050..5099`; **strictly loopback-only, zero outbound network calls**, `OFFLINE_STRICT=true`)

### Rapid App Updates (`DEC-025`)
After installing `KONE_Compliance_Tool_Setup.exe` once on a laptop, subsequent code/rule/UI fixes do not require re-shipping the ~216 MB installer unless Node or Python dependencies change:
1. On the dev machine, run `npm run package:patch` to generate `release/KONE_Compliance_Tool_Patch.zip` (**~0.56 MB**; contains `app/backend/dist`, `app/backend/python`, `app/backend/rules`, `app/frontend/dist`, scripts, and `patch-manifest.json` with SHA-256 hashes + dependency fingerprints).
2. Copy the patch ZIP to the laptop's `Downloads` folder (or drag it directly onto `%LOCALAPPDATA%\KONE_Compliance_Tool\Apply_Update.cmd`) and run **`Apply_Update.cmd`**.
3. The updater verifies every file's SHA-256, checks `runtime-manifest.json` dependency fingerprints (failing loudly if a full `Setup.exe` reinstall is required), stops any running instance cleanly, atomically swaps updated directories/files with `.bak` rollback while preserving `runtime/`, `node_modules/`, and `%LOCALAPPDATA%\KONE_Compliance_Tool_Data\`, records `app-version.json`, and restarts the app.

### Binaries / Paths for IT Admin Allowlisting
Submit these items to IT security / endpoint control (AppLocker, Defender Application Control, etc.):
1. **Installer:** `KONE_Compliance_Tool_Setup.exe` (built using Windows built-in `iexpress.exe`)
2. **Launcher script:** `%LOCALAPPDATA%\KONE_Compliance_Tool\Start_KONE_Compliance_Tool.cmd`
3. **Patch updater script:** `%LOCALAPPDATA%\KONE_Compliance_Tool\Apply_Update.cmd`
4. **Bundled Node runtime:** `%LOCALAPPDATA%\KONE_Compliance_Tool\runtime\node.exe`
5. **Bundled Python OCR runtime:** `%LOCALAPPDATA%\KONE_Compliance_Tool\runtime\python\python.exe` (includes offline `PyMuPDF`, `OpenCV`, `ezdxf`, `RapidOCR`, and cached English PP-OCRv5 ONNX models)
6. **Optional (only for `.dwg` mode; `.dxf` & `.pdf` work without it):** Auto-detects **full AutoCAD (`accoreconsole.exe`)** under `C:\Program Files\Autodesk\AutoCAD*\` (`DEC-024`), **progeCAD (`OdCopyEx.exe`)** under `C:\Program Files*\PSOFT|progeSOFT|ProgeCAD\progeCAD*\` (`DEC-026`), or locally installed `ODAFileConverter.exe` (e.g., `C:\Program Files\ODA\ODAFileConverter 27.11.0\ODAFileConverter.exe`, or placed in `%LOCALAPPDATA%\KONE_Compliance_Tool\runtime\oda\ODAFileConverter.exe`). Override via `DWG_CONVERTER_BACKEND=auto|oda|autocad|progecad`, `DWG_AUTOCAD_CONSOLE_PATH`, `DWG_PROGECAD_CONVERTER_PATH`, or `DWG_ODA_CONVERTER_PATH`.

---

## REST API Overview (`/api/v1`)

| Method & Path | Purpose |
|---|---|
| `GET /api/v1/health` | Service health check, cached real Python/RapidOCR/ODA/disk probe, app & rule-pack versions |
| `GET /api/v1/diagnostics` | Redacted runtime diagnostics, engine checks, issues, and recent log entries |
| `POST /api/v1/compliance/compare` | **Branch A *(Frozen / Dormant, `DEC-021`)*:** Excluded from active focus & testing |
| `GET/POST/DELETE /api/v1/compliance/projects` | **Branch A *(Frozen / Dormant, `DEC-021`)*:** Excluded from active focus & testing |
| `POST /api/v1/compliance/projects/:id/compare` | **Branch A *(Frozen / Dormant, `DEC-021`)*:** Excluded from active focus & testing |
| `GET/POST/DELETE /api/v1/gads/projects` | **Branch B:** Create, list, fetch, or delete isolated GAD workspaces |
| `POST /api/v1/gads/projects/:id/files` | Upload `slPdf` & `approvedPdf` compiled PDFs and run PyMuPDF inventory |
| `PATCH /api/v1/gads/projects/:id/roster` | Update optional declared elevator count & G-sheet names (preserves PDFs/triage) |
| `POST /api/v1/gads/projects/:id/roster/scan-gsheets` | Auto-triage if needed, run fast G-sheet-only scan, and reconcile declared roster |
| `POST /api/v1/gads/projects/:id/roster/confirm` | Persist explicit engineer decisions and lock canonical `confirmedRoster` |
| `POST /api/v1/gads/projects/:id/triage` | Auto-rotate/deskew scans and classify admin pages vs. CAD sheets |
| `PATCH /api/v1/gads/projects/:id/triage` | Override triage skip state or manual rotation angle per page |
| `POST /api/v1/gads/projects/:id/discover` | Classify sheets, `subViews`, lifts, exceptions, and `"Similar To"` rules |
| `POST /api/v1/gads/projects/:id/discover-and-propose` | Run roster-anchored discovery + mapping proposal in one lock with live progress |
| `POST /api/v1/gads/projects/:id/mapping/propose` | Auto-propose elevator & sheet pairs (`mapping.json` draft) |
| `GET/PUT /api/v1/gads/projects/:id/mapping` | Inspect, edit, and lock the `mapping.json` Mapping Gate |
| `POST /api/v1/gads/projects/:id/analyze` | Unified extraction + deterministic MS2 comparison with live `0–100%` progress |
| `GET /api/v1/gads/projects/:id/progress` / `progress/stream` | Fetch snapshot or subscribe to real-time SSE (`text/event-stream`) progress |
| `POST/GET /api/v1/gads/projects/:id/extract` / `extraction` | Run or read 15-field G-sheet, I>A>B dim, B-sheet inventory & 4-field Floor-Chart extraction |
| `POST /api/v1/gads/projects/:id/redlines/hunt` | Run OpenCV/RapidOCR redline hunting & aligned crop generation |
| `GET /api/v1/gads/projects/:id/redlines` | Fetch deduplicated redline candidates & filtered noise summary |
| `GET /api/v1/gads/projects/:id/crops/:file` | Serve paired SL/Approved visual proof crop PNGs |
| `GET /api/v1/gads/projects/:id/files/:slot/pages/:n/thumbnail` | Serve raw, normalized, or `?variant=hires` (2600px cached) page PNG |
| `POST /api/v1/gads/projects/:id/compare` | Run deterministic elevator comparison & compute MS2 Gate verdict (`redlines: null` by default) |
| `GET /api/v1/gads/projects/:id/results` | Fetch persisted `results.json` findings, `actionSummary`, `elevatorTables`, Floor-Chart diff & verdict |
| `PATCH /api/v1/gads/projects/:id/findings/:fid/sign-off` | Persist engineer MS2 sign-off decision & recalculate verdict |
| `PATCH /api/v1/gads/projects/:id/table-rows/:rowId/verify` | Persist inline table row verification / OCR correction & recalculate verdict |
| `GET /api/v1/gads/projects/:id/export?format=xlsx\|csv` | Export 6-sheet MS2 Checklist (`Action Summary` + `Elevator Dimension Matrix` included) or CSV |

---

## Tech Stack

- **Backend:** Node.js `>=22`, Express `^4.21.2`, TypeScript `^5.7.2`, Zod `^4.6.7`, Multer `^2.5.0`, ExcelJS `^4.4.0`, `pdf-parse` `^2.4.5`, Node built-in `node --test` + `tsx` + Supertest
- **Frontend:** React `^18.3.1`, TypeScript `^5.7.2`, Vite `^6.0.7`
- **Python CV / OCR Worker (`backend/python/.venv`):** PyMuPDF (`>=1.25.0,<1.27.0`), OpenCV Headless (`>=4.10.0,<4.13.0`), NumPy (`>=2.0.0,<2.4.0`), RapidOCR (`>=3.4.0,<4.0.0`, English PP-OCRv5 `en_PP-OCRv5_rec_mobile.onnx` pre-warmed offline by `npm run setup`), ONNX Runtime (`>=1.20.0,<1.35.0`)
- **Rule Pack & Evaluation:** Centralized JSON rule pack at [`backend/rules/gad-rules.v1.json`](backend/rules/gad-rules.v1.json) (`rulePackVersion`) and corpus benchmarking script `npm run eval:corpus` (`backend/scripts/evalCorpus.ts`).

---

## Verification Status

- **`npm run build`:** Backend TypeScript (`tsc`) and Frontend (`tsc -b && vite build`, `90` modules, `dist/assets/index-BJ75nxsr.js 540.50 kB | gzip: 143.27 kB`) pass cleanly with `0` occurrences of `localhost:5050` in `frontend/dist/assets/*.js`.
- **`npm test`:** **`244 / 244` tests passing across `32 / 32` suites** in `27` test files (`fail 0`, `cancelled 0`, `skipped 0`, `todo 0`, `duration_ms 539000.231651`), covering **GAD comparison and shared health checks only** (`18` `gad*.test.ts`, `8` `dwg*.test.ts`, `1` `health.test.ts` — legacy Branch A test files were removed).
- **`npm run package:exe` & `npm run package:patch`:** Full offline installer (`KONE_Compliance_Tool_Setup.exe`, `216.33 MB`), portable archive (`KONE_Compliance_Tool_Portable.zip`, `222.36 MB`), and lightweight app patch (`KONE_Compliance_Tool_Patch.zip`, `0.56 MB`) verified locally with isolated portable smoke test (`PORTABLE_SMOKE_OK`).
- **`npm run eval:corpus`:** Local corpus evaluation harness (`backend/scripts/evalCorpus.ts`) computes `FMR`, `Discrepancy Recall`, `Missing Rate`, `Verification Burden`, `Sheet Class Accuracy`, and runtime (exits `0` gracefully when no local `eval_corpus/` folder is present).
- **Development Log:** See [`CHANGELOG.md`](CHANGELOG.md) for the complete chronological change history.
