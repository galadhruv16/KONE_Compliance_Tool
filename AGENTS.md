# AGENTS.md — KONE Compliance Tool Operating Guide

**Mandatory instructions for all AI coding agents and contributors working in this repository.**

> **ACTIVE FOCUS — GAD COMPARISON ONLY (`DEC-021`, 2026-12-22):**
> Branch A (`TDS ↔ KTOC`, `/ktoc-tds`, `/api/v1/compliance/*`, `backend/src/engine/`, `backend/src/parsers/`, `backend/src/services/compliance/`, `backend/src/services/groq/`, `backend/src/controllers/compliance*.ts`, `backend/src/routes/compliance.routes.ts`, Branch A frontend pages/services, `backend/ktoc_workspaces/`, and the 6 Branch A test files) is **FROZEN / DORMANT**.
> Leave it in the codebase untouched. **NEVER read, analyze, audit, edit, test, include in `npm test`, or spend time verifying Branch A** until the user explicitly brings it back into focus. Entire active focus is **GAD Comparison** (`/gads` PDF and `/dwg-gads` DWG/DXF).

---

## 1. Mandatory Pre-Work: Read Documentation First

Before inspecting, modifying, or designing any feature, you **MUST** read the workspace documentation so you understand the requirements, architecture, domain rules, and historical decisions:

1. [`README.md`](README.md) — Overview, prerequisites, and root workspace commands.
2. [`CHANGELOG.md`](CHANGELOG.md) — Step-by-step history of every implemented milestone, bug fix, and verification run.
3. **Local Private Documentation Folder (`Docs/` — kept local-only, excluded from Git):**
   - `Docs/AGENTS.md` — Detailed coding discipline, error-handling, API-stability, and UI/backend guardrails.
   - `Docs/PRD.md` — Dual-branch product requirements (`Branch A: TDS ↔ KTOC`, `Branch B: Compare GADs` `GAD-F1`–`GAD-F10`, `Future Branch C`).
   - `Docs/SYSTEM_DESIGN.md` — Modular monolith architecture, Node + Python worker topology, and data models.
   - `Docs/API_DESIGN.md` — REST `/api/v1` endpoint contracts, error schemas, and query variants.
   - `Docs/DOMAIN_RULES.md` — Parameter normalization, unit conversions, drawing hierarchy (`G`/`I`/`A`/`B`/`M`/`S`/`L`/Floor-Chart), and MS2 gate semantics.
   - `Docs/DECISIONS.md` — Architecture Decision Records (`DEC-001` through `DEC-021`; `DEC-020` reserved for `DWG_GAD_PIPELINE_PLAN.md` `TASK-12`).
   - `Docs/GUIDED_WIZARD_ROSTER_PROGRESS_PLAN.md` — Completed step-by-step plan (`Phase W1`–`Phase W7`, `DEC-019`) for the 6-page guided GAD wizard, declared elevator roster verification, and real-time progress streaming.
   - `Docs/IMPLEMENTATION_PLAN.md` — Completed phases (`1`–`8` & Dynamic V2 `8B` -> `Docs/DYNAMIC_GAD_V2_PLAN.md`), and deferred Branch C (`Phase 9`).
   - `Docs/DYNAMIC_GAD_V2_PLAN.md` — Completed step-by-step plan (`Phase V2.1`–`Phase V2.6`, `DEC-014`) for zero-hardcoding dynamic GAD extraction, position-independent equipment counts, and visual comment previews.
   - `Docs/SECURITY.md`, `Docs/LOGGING.md`, `Docs/TESTING.md`, `Docs/TASK_TEMPLATE.md` — Privacy, redacted logging, and testing contracts.

> **Important:** Because `Docs/` contains project specifications and internal references, it is **excluded from Git tracking** and stays only on the local machine. When working in this local workspace, read `Docs/*.md` directly from disk. If cloning cleanly from GitHub where `Docs/` is absent, follow `AGENTS.md`, `README.md`, and `CHANGELOG.md`, and inspect the codebase directly before proposing changes.

---

## 2. Project Architecture & Implemented Workflows

This repository is a strictly local/offline modular monolith whose **active focus is exclusively GAD Comparison (`DEC-021`)**:

- **Branch A — Compare KTOC Document with TDS (`/ktoc-tds`) — FROZEN / DORMANT (`DEC-021`):**
  - Retained in the codebase untouched for potential future reactivation.
  - **NEVER read, analyze, audit, refactor, test, or verify Branch A** (including `backend/src/engine/`, `backend/src/parsers/`, `backend/src/services/compliance/`, `backend/src/services/groq/`, `backend/src/controllers/compliance*.ts`, `backend/src/routes/compliance.routes.ts`, Branch A frontend pages/services, `backend/ktoc_workspaces/`, and the 6 Branch A test files) until the user explicitly brings it back into focus.
- **Branch B — Compare GADs (`/gads`, Isolated Project Workspaces per `DEC-012`):**
  - Compares two compiled multi-page PDFs (Supply-Line VariPDM PDF vs. Customer-Approved red-pen/scanned PDF) stored inside isolated per-project folders at `backend/workspaces/<projectId>/`.
  - **Pipeline stages:**
    1. **Workspace & Dual PDF Upload (`GAD-F1`–`GAD-F3`):** Magic-byte `%PDF-` validation, PyMuPDF inventory, raw/normalized PNG thumbnail rendering.
    2. **Page Triage (`GAD-F4`):** OpenCV scan rotation/skew normalization (`0°`/`90°`/`180°`/`270°`), non-drawing admin/email/SDS cover filtering with manual override tray.
    3. **Sheet Discovery & Mapping Gate (`GAD-F5`–`GAD-F6`):** `AutoCAD SHX` / `RapidOCR` (with gated `2×2` coarse sweep `run_coarse_canvas_sweep`) / vector title-block extraction using declarative `viewSignatures` and `coverPageExclusions` (`gad-rules.v1.json` `v1.1.0`) to detect view-bag `subViews` (`TECH_SPEC_TABLE`, `CAR_SHAFT_PLAN`, `LIFT_SECTION_VIEW`, `CAR_SHAFT_SECTION`, `MACHINE_ROOM_PLAN`, `SHAFT_OVERVIEW`, `HOOK_TERRACE_PLAN`, `AUTHORITY_CLEARANCE_TABLE`, `BUILDER_PIT_FORCES`, `BUILDER_GUIDE_RAILS`, `REACTION_LOADS_MR`, `REACTION_LOADS_PIT`, `LANDING_OPENING_VIEW`, `FLOOR_CHART_SCHEDULE`, `CAR_INTERIOR_ITEMS`, `COP_PANEL_VIEW`, `BRACKET_DETAIL`) and `discoveryMode` (`TITLE_BLOCK_CONVENTION` | `CONTENT_DRIVEN`); scoped view-owner vs contract title-block lift discovery anchored to any `TECH_SPEC_TABLE` page; `"Similar To"` detection; Two-Tier (`Tier 1` conventional + `Tier 2` M-to-N cross-category view-overlap `runTier2CrossCategoryMapping`) & human-verified `mapping.json` gate before comparison.
    4. **Structured Extraction (`GAD-F7`):** Content-driven triggers via `subViews` + token cues with per-entry `sourceView` provenance (`_detect_view_provenance_clusters`); strict 15-field N-column G-sheet spec tables (`+ equipment_number`, triggered on `G_SHEET`/`TECH_SPEC_TABLE` down to `t.cy <= 0.75` and `table_grid` `gy0 <= 0.72`) with anchor-relative bounds, same-line fragment merging, deterministic conflict primary selection, EN81-20 section header stops (`Safety code` preserved), and redacted cell re-crop warnings; dual-orientation (`0°` + `90° CW`) `RapidOCR` (scoped to `I`/`A`/`B`/dimensional-view/`UNKNOWN_NEEDS_REVIEW` sheets — dense native `FLOOR_CHART` with `< 800` drawings stays `NATIVE_TEXT`) + `4.5×` CLAHE re-crop verification (`NEEDS_VERIFICATION` for inferred/normalized/synthetic recoveries and single-digit/border-stripped cell re-crops), `I_SHEET` primary / `A_SHEET` fallback structural dimensions (`SH`, `PH`, `CH`, `E`, `HT`, `HH`, `HR`, `WW`, `WD`, split `car_dbg` vs `cwt_dbg`, `BB`, `DD`, `LL`, `LR` — omitting `AH`/`HE`/`FFL`/refuge/trap-door/LCS-LOP-HLI noise), `B_SHEET`/`BUILDER_*` `Travel` fallback, 4x high-DPI dynamic `"DESCRIPTION OF ITEMS"` tables (`item_<num>_<slug>`), geometric `COP Position`, border-stripped dynamic 4-field `FloorChartMatrix` schedules (`Floor NO`, `Floor Mark`, `Opening Side A/C`, `Interfloor Height`, `travelSumMm`, outlier re-crop), and native Adobe annotations.
    5. **Visual Comment & Markup Locator (`GAD-F8`, Disabled by Default in Stage 4):** Scanned ink/redline hunting (`POST /redlines/hunt`) stays available in the backend API for backward compatibility, while default Stage 4 comparison passes `redlines: null` and retains only native digital PDF annotations (`extraction.approvedPages[].digitalAnnotations`) plus unmatched sheet / cross-sheet pointer coverage alerts.
    6. **Comparison, Per-Elevator Action Summary, Elevator-Wise Table, Inline Verify & Export (`GAD-F9`–`GAD-F10`):** `"Similar To"` virtual fleet hydration with 1–2 lift specificity precedence, `hasGCoreSpecTable` Layer 1 spec diff across any `SPEC_TABLE` page, cross-layout `M`/`S`/`L` support (`isMslSheetPair` via `CAR_INTERIOR_ITEMS`/`COP_PANEL_VIEW`), `sourceView`-first / `sheetCategory`-second structural dimension precedence (`Tiers 1–5`, forcing `NEEDS_VERIFICATION` on Tier 4 `UNKNOWN_NEEDS_REVIEW` entries with `sourceView == null`), 4-field Floor-Chart diff matrix (`travelSumMm` + `gSheetTravelMm`), deterministic MS2 verdicts (`SUPPLY_LINE_IMPACT`, `LOCAL_CONSTRUCTION_ONLY`, `REQUIRES_ENGINEERING_REVIEW`), offline deterministic per-elevator `actionSummary` (`actionSummaryBuilder.ts`), default **Action Summary** Stage 4 tab (`<ActionSummaryView />` defaulting to SL Changes + Missing Values with count-badged toggles, clean-lift strip, inline `View Proof`, inline `Verify / Edit`, and `<SupplyLineEmailModal />`), **Elevator Parameter & Dimension Table** (`<ElevatorComparisonTableView />` with per-lift/status/section filters, 2600px Hi-Res `<HighResProofViewerModal />` zoom, and inline OCR correction via `PATCH /table-rows/:rowId/verify`), optional `Native PDF Annotations` tab (shown only when present), and 6-sheet `.xlsx`/`.csv` checklist export (`Action Summary` + `Elevator Dimension Matrix` sheets included when present; 4-sheet legacy compatibility preserved).
- **Future Branch C (Deferred — Phase 9):** KTOC ↔ AutoCAD Group PDF verification (`POST /api/v1/drawings/verify-ktoc`). Do **not** build speculative Branch C code unless explicitly requested.

---

## 3. Tools, Stack & Standard Commands

### Tech Stack
- **Root Runner:** Node.js (`>=22.0.0`), npm (`>=10.0.0`), [`scripts/bootstrap.mjs`](scripts/bootstrap.mjs)
- **Backend (`backend/`, port `5050`):** TypeScript (`^5.7.2`), Express (`^4.21.2`), Zod (`^4.6.7`), Multer (`^2.5.0`), ExcelJS (`^4.4.0`), `pdf-parse` (`^2.4.5`), Node built-in test runner (`node --test` + `tsx`)
- **Frontend (`frontend/`, port `3030`):** React (`^18.3.1`), TypeScript (`^5.7.2`), Vite (`^6.0.7`)
- **Python Spatial/CV Worker (`backend/python/.venv`, Python `3.10+`):**
  - `pymupdf>=1.25.0,<1.27.0` (PDF inventory, vector/SHX inspection, high-DPI & 2600px Hi-Res rendering)
  - `opencv-python-headless>=4.10.0,<4.13.0` & `numpy>=2.0.0,<2.4.0` (skew/rotation, HSV ink isolation, template matching, residual diffing)
  - `rapidocr>=3.4.0,<4.0.0` & `onnxruntime>=1.20.0,<1.35.0` (100% offline CPU OCR using English PP-OCRv5 `en_PP-OCRv5_rec_mobile.onnx`, pre-warmed by `npm run setup`)
  - Shared Python helpers live in [`backend/python/pdf_utils.py`](backend/python/pdf_utils.py), [`backend/python/rule_pack.py`](backend/python/rule_pack.py), and [`backend/python/extractors/table_grid.py`](backend/python/extractors/table_grid.py) — always reuse them instead of duplicating PDF/image utilities.
  - Centralized versioned GAD rules (`v1.1.0`, including `viewSignatures` and `coverPageExclusions`) live in [`backend/rules/gad-rules.v1.json`](backend/rules/gad-rules.v1.json) and load through [`backend/src/services/gads/rulePack.ts`](backend/src/services/gads/rulePack.ts) (`rulePackVersion`).

### Workspace Commands (Run from Root)
```bash
npm start            # Auto-provisions setup if needed, builds, and launches backend (:5050) + frontend (:3030)
npm run dev          # Starts backend + Vite dev frontend concurrently
npm run setup        # Installs npm dependencies + provisions backend/python/.venv + caches English RapidOCR ONNX model
npm run build        # Type-checks and builds backend (tsc) and frontend (tsc -b && vite build)
npm test             # Runs GAD + shared health tests ONLY (24 files / 29 suites / 155 tests; excludes Branch A per DEC-021)
npm run eval:corpus  # Benchmarks offline accuracy/metrics against eval_corpus/ (or --corpus <dir>)
```

---

## 4. Strict Project Rules & Guardrails

### A. Protect Live Project State & User Work (CRITICAL)
1. **Never touch workspace data:** Existing `backend/workspaces/` (and `backend/dwg_workspaces/` if present) folders contain live engineering uploads, verified `mapping.json`, crops, and review sign-offs. Never delete, clear, overwrite, or run destructive API calls (`DELETE /projects/:id`, unrequested re-uploads) against existing user workspaces during development. Leave dormant `backend/ktoc_workspaces/` completely untouched.
2. **Preserve running processes & local `.env`:** Leave `backend/.env`, `frontend/.env`, and any active user `npm start` processes intact unless explicitly asked to restart/reconfigure them.
3. **No destructive Git commands:** Never run `git reset --hard`, `git clean -fdx`, `git checkout --`, or revert uncommitted user work without explicit approval. Always check `git status -s` first.

### B. Privacy, Offline Execution & Git Exclusions (Non-Negotiable)
1. **Strictly Offline Production (`DEC-009`):** Never add cloud LLM/OCR SDKs (`groq-sdk`, Gemini, OpenAI, Anthropic, external OCR) or outbound network calls on confidential documents. Default execution must stay `OFFLINE_STRICT=true` (`OfflineRapidOcrVisionReader`).
2. **Never Track Private Docs, Uploads, Workspaces, or Secrets in Git:**
   - The following must **ALWAYS** remain gitignored and excluded from Git commits/pushes:
     - `Docs/` and `docs/` (private documentation, reference PDFs/PPTX)
     - `uploads/`, `backend/uploads/`, `drawings/`, `workspaces/`, `backend/workspaces/`, `ktoc_workspaces/`, `backend/ktoc_workspaces/`, `eval_corpus/`, `test_fixtures/`, `reports/`
     - `.env`, `.env.*`, `backend/.env*`, `frontend/.env*` (only `.env.example` templates are tracked)
     - `.pdf`, `.xlsx`, `.xls`, `.xlsm`, `.csv`, `.docx`, `.dwg`, `.dxf`, `.pptx`, `.ppt`, `.zip`
   - Before every commit or push, verify `git status -s` and `git ls-files` contain **zero** private files, uploads, `Docs/` entries, or credentials.
3. **Privacy-Conscious Logs (`LOGGING.md`):** Never log full extracted tables, uploaded file paths, tokens, or secrets. Use structured redacted logging with correlation IDs.

### C. Engineering Accuracy & Domain Safety (`DEC-002`, `DEC-005`, `DEC-011`)
1. **Fail-Loudly Rule (`DEC-011`):** Never convert ambiguous mappings, failed OCR, or low-confidence handwriting into `MATCH`, `LOCAL_CONSTRUCTION_ONLY`, or `MS2_CLEAR`. Route uncertainty to `REVIEW_REQUIRED` / `REQUIRES_ENGINEERING_REVIEW`.
2. **Exact Numeric & Scoped Comparisons:** Never use loose tolerance/fuzzy matches where exact normalized values are required; in Branch B, keep Layer 1 spec comparisons scoped per mapped sheet pair rather than cross-comparing unrelated sheets.
3. **Never Bypass Errors or Hardcode Project Rules:** Never hardcode lift prefixes (`C-`, `PE`, `TE`), dates, or dimensions, and never silently swallow errors (`catch` blocks must handle or surface structured errors).
4. **Branch A Freeze & Zero-Analysis Rule (`DEC-021`):** Branch A (`TDS ↔ KTOC`, `/ktoc-tds`, `/api/v1/compliance/*`, and its 6 test files) is frozen/dormant. Never read, analyze, edit, test, include in `npm test`, or spend time verifying Branch A until the user explicitly brings it back into focus.

---

## 5. Required Change Discipline & Verification

1. **Plan & Reuse First:** Check existing GAD services (`backend/src/services/gads/`, `backend/src/services/dwg/`, `backend/python/pdf_utils.py`, `backend/python/dwg/`) before writing new helpers. Keep responsibilities cleanly separated (`routes` -> `controllers` -> `services`/`python`). Do **not** inspect or analyze dormant Branch A (`DEC-021`).
2. **Test Honestly Before Claiming Completion (GAD Only per `DEC-021`):**
   - Run `npm run build` and `npm test` after making changes. `npm test` runs strictly `tests/gad*.test.ts tests/dwg*.test.ts tests/health.test.ts` — name new GAD tests `gad*.test.ts` or `dwg*.test.ts` so they are picked up automatically.
   - **Never** run `node --test tests/**/*.test.ts` or execute any of the 6 excluded Branch A test files (`compliance.engine.test.ts`, `compliance.routes.test.ts`, `complianceWorkspaces.test.ts`, `excel.parser.test.ts`, `groq.service.test.ts`, `pdf.parser.test.ts`). Never skip, weaken, or delete active GAD tests to hide regressions.
   - Only report test counts, endpoints, symbols, or verification results you directly observed after your final edit.
3. **Update Changelog & Docs After Verified Changes:**
   - Record every completed feature, bug fix, refactor, or dependency/config change in [`CHANGELOG.md`](CHANGELOG.md).
   - Keep [`README.md`](README.md), [`AGENTS.md`](AGENTS.md), and relevant local `Docs/*.md` files synchronized with actual implemented behavior.
