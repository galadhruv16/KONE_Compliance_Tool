# AGENTS.md — KONE Compliance Tool Operating Guide

**Mandatory instructions for all AI coding agents and contributors working in this repository.**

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
   - `Docs/DECISIONS.md` — Architecture Decision Records (`DEC-001` through `DEC-014`).
   - `Docs/IMPLEMENTATION_PLAN.md` — Completed phases (`1`–`8`), upcoming Dynamic V2 (`Phase 8B` -> `Docs/DYNAMIC_GAD_V2_PLAN.md`), and deferred Branch C (`Phase 9`).
   - `Docs/DYNAMIC_GAD_V2_PLAN.md` — Fresh step-by-step plan (`Phase V2.1`–`Phase V2.6`, `DEC-014`) for zero-hardcoding dynamic GAD extraction, position-independent equipment counts, and visual comment previews.
   - `Docs/SECURITY.md`, `Docs/LOGGING.md`, `Docs/TESTING.md`, `Docs/TASK_TEMPLATE.md` — Privacy, redacted logging, and testing contracts.

> **Important:** Because `Docs/` contains project specifications and internal references, it is **excluded from Git tracking** and stays only on the local machine. When working in this local workspace, read `Docs/*.md` directly from disk. If cloning cleanly from GitHub where `Docs/` is absent, follow `AGENTS.md`, `README.md`, and `CHANGELOG.md`, and inspect the codebase directly before proposing changes.

---

## 2. Project Architecture & Implemented Workflows

This repository is a strictly local/offline modular monolith supporting two active workflows (`DEC-012`):

- **Branch A — Compare KTOC Document with TDS (`/ktoc-tds`, Stateless per `DEC-003`):**
  - Compares a Customer Excel TDS (`.xlsx`/`.xls`) against a KONE ERP KTOC PDF (`.pdf`) via `POST /api/v1/compliance/compare`.
  - Uses deterministic parameter mapping, unit conversion, exact normalized numeric equality, offline elevator alias resolution (`MockGroqProvider`), and CSV report export.
- **Branch B — Compare GADs (`/gads`, Isolated Project Workspaces per `DEC-012`):**
  - Compares two compiled multi-page PDFs (Supply-Line VariPDM PDF vs. Customer-Approved red-pen/scanned PDF) stored inside isolated per-project folders at `backend/workspaces/<projectId>/`.
  - **Pipeline stages:**
    1. **Workspace & Dual PDF Upload (`GAD-F1`–`GAD-F3`):** Magic-byte `%PDF-` validation, PyMuPDF inventory, raw/normalized PNG thumbnail rendering.
    2. **Page Triage (`GAD-F4`):** OpenCV scan rotation/skew normalization (`0°`/`90°`/`180°`/`270°`), non-drawing admin/email/SDS cover filtering with manual override tray.
    3. **Sheet Discovery & Mapping Gate (`GAD-F5`–`GAD-F6`):** `AutoCAD SHX` / `RapidOCR` / vector title-block extraction classifying `G_SHEET`, `I_SHEET`, `LAYOUT_A_SHEET`, `LAYOUT_B_SHEET`, `FLOOR_CHART`, `LANDING_DRAWING` (`L`), `CAR_INTERIOR_DRAWING` (`S`), and `COP_DRAWING` (`M`) alongside semantic `subViews` tags (`MACHINE_ROOM_PLAN`, `SHAFT_OVERVIEW`, `HOOK_TERRACE_PLAN`, `LANDING_OPENING_VIEW`, etc.); scoped view-owner vs contract title-block lift discovery; `"Similar To"` detection; asymmetric split/combined merging & human-verified `mapping.json` gate before comparison.
    4. **Structured Extraction (`GAD-F7`):** Dynamic N-column G-sheet spec tables, `EN81-20` Headroom & Pit clearances, relocated `MAXIMUM REACTION LOADS` / `Guide Rail Force` (`B`/`I` sheets), 4x high-DPI `"DESCRIPTION OF ITEMS"` tables, geometric `COP Position` (`Center`/`Left`/`Right`), combined/split/4-up `FloorChartMatrix` schedules, and native Adobe annotations.
    5. **Redline Hunting (`GAD-F8`):** Grid-bubble/stamp masking, OpenCV HSV color ink detection, multi-scale whole-sheet SL template alignment (`find_aligned_sl_box`), aligned residual checkmark suppression (`evaluate_aligned_residual`), lift-overlap pair narrowing + candidate IoU deduplication (`deduplicateRedlineCandidates`), paired proof crops, and pluggable `VisionReader` (`OfflineRapidOcrVisionReader` default).
    6. **Comparison, MS2 Review & Export (`GAD-F9`–`GAD-F10`):** `"Similar To"` virtual fleet hydration, sheet-pair-scoped Layer 1 spec diff, cross-sheet relocatable entity diff (`en81_row_*`, `reaction_mr_*`, `reaction_pit_*`, `guide_rail_*`), unmatched sheet surfacing (`unmatched_sl_sheet` / `unmatched_approved_sheet`), Floor-Chart diff matrix, deterministic MS2 verdicts (`SUPPLY_LINE_IMPACT`, `LOCAL_CONSTRUCTION_ONLY`, `REQUIRES_ENGINEERING_REVIEW`), 2600px cached Hi-Res modal (`?variant=hires`, up to `500%` synced zoom/pan in `<HighResProofViewerModal />`), engineer sign-off persistence, and 4-sheet `.xlsx`/`.csv` checklist export.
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
  - `rapidocr>=3.4.0,<4.0.0` & `onnxruntime>=1.20.0,<1.35.0` (100% offline CPU OCR)
  - Shared Python helpers live in [`backend/python/pdf_utils.py`](backend/python/pdf_utils.py) — always reuse them instead of duplicating PDF/image utilities.

### Workspace Commands (Run from Root)
```bash
npm start         # Auto-provisions setup if needed, builds, and launches backend (:5050) + frontend (:3030)
npm run dev       # Starts backend + Vite dev frontend concurrently
npm run setup     # Installs npm dependencies + provisions backend/python/.venv packages
npm run build     # Type-checks and builds backend (tsc) and frontend (tsc -b && vite build)
npm test          # Runs backend automated tests (12 test files / 17 suites / 50 tests)
```

---

## 4. Strict Project Rules & Guardrails

### A. Protect Live Project State & User Work (CRITICAL)
1. **Never touch `backend/workspaces/` data:** Existing workspace folders contain live engineering uploads, verified `mapping.json`, crops, and review sign-offs. Never delete, clear, overwrite, or run destructive API calls (`DELETE /projects/:id`, unrequested re-uploads) against existing user workspaces during development.
2. **Preserve running processes & local `.env`:** Leave `backend/.env`, `frontend/.env`, and any active user `npm start` processes intact unless explicitly asked to restart/reconfigure them.
3. **No destructive Git commands:** Never run `git reset --hard`, `git clean -fdx`, `git checkout --`, or revert uncommitted user work without explicit approval. Always check `git status -s` first.

### B. Privacy, Offline Execution & Git Exclusions (Non-Negotiable)
1. **Strictly Offline Production (`DEC-009`):** Never add cloud LLM/OCR SDKs (`groq-sdk`, Gemini, OpenAI, Anthropic, external OCR) or outbound network calls on confidential documents. Default execution must stay `OFFLINE_STRICT=true` (`OfflineRapidOcrVisionReader`, offline `MockGroqProvider`).
2. **Never Track Private Docs, Uploads, Workspaces, or Secrets in Git:**
   - The following must **ALWAYS** remain gitignored and excluded from Git commits/pushes:
     - `Docs/` and `docs/` (private documentation, reference PDFs/PPTX)
     - `uploads/`, `backend/uploads/`, `drawings/`, `workspaces/`, `backend/workspaces/`, `test_fixtures/`, `reports/`
     - `.env`, `.env.*`, `backend/.env*`, `frontend/.env*` (only `.env.example` templates are tracked)
     - `.pdf`, `.xlsx`, `.xls`, `.xlsm`, `.csv`, `.docx`, `.dwg`, `.dxf`, `.pptx`, `.ppt`, `.zip`
   - Before every commit or push, verify `git status -s` and `git ls-files` contain **zero** private files, uploads, `Docs/` entries, or credentials.
3. **Privacy-Conscious Logs (`LOGGING.md`):** Never log full extracted tables, uploaded file paths, tokens, or secrets. Use structured redacted logging with correlation IDs.

### C. Engineering Accuracy & Domain Safety (`DEC-002`, `DEC-005`, `DEC-011`)
1. **Fail-Loudly Rule (`DEC-011`):** Never convert ambiguous mappings, failed OCR, or low-confidence handwriting into `MATCH`, `LOCAL_CONSTRUCTION_ONLY`, or `MS2_CLEAR`. Route uncertainty to `REVIEW_REQUIRED` / `REQUIRES_ENGINEERING_REVIEW`.
2. **Exact Numeric & Scoped Comparisons:** Never use loose tolerance/fuzzy matches where exact normalized values are required; in Branch B, keep Layer 1 spec comparisons scoped per mapped sheet pair rather than cross-comparing unrelated sheets.
3. **Never Bypass Errors or Hardcode Project Rules:** Never hardcode lift prefixes (`C-`, `PE`, `TE`), dates, or dimensions, and never silently swallow errors (`catch` blocks must handle or surface structured errors).
4. **Cross-Branch Isolation (`DEC-012`):** Never let Branch B changes break Branch A (`POST /api/v1/compliance/compare` or `/ktoc-tds`).

---

## 5. Required Change Discipline & Verification

1. **Plan & Reuse First:** Check existing services (`backend/src/services/gads/`, `backend/python/pdf_utils.py`, `compliance.engine.ts`) before writing new helpers. Keep responsibilities cleanly separated (`routes` -> `controllers` -> `services`/`engine`/`python`).
2. **Test Honestly Before Claiming Completion:**
   - Run `npm run build` and `npm test` after making changes. Never skip, weaken, or delete tests to hide regressions.
   - Only report test counts, endpoints, symbols, or verification results you directly observed after your final edit.
3. **Update Changelog & Docs After Verified Changes:**
   - Record every completed feature, bug fix, refactor, or dependency/config change in [`CHANGELOG.md`](CHANGELOG.md).
   - Keep [`README.md`](README.md), [`AGENTS.md`](AGENTS.md), and relevant local `Docs/*.md` files synchronized with actual implemented behavior.
