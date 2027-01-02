# AGENTS.md — KONE Compliance Tool Operating Guide

**Mandatory instructions for all AI coding agents working in this repository.**

> **ACTIVE FOCUS — GAD COMPARISON ONLY (`DEC-021`, 2026-12-22):**
> Branch A (`TDS ↔ KTOC`, `/ktoc-tds`, `/api/v1/compliance/*`, `backend/src/engine/`, `backend/src/parsers/`, `backend/src/services/compliance/`, `backend/src/services/groq/`, `backend/src/controllers/compliance*.ts`, `backend/src/routes/compliance.routes.ts`, Branch A frontend pages/services, `backend/ktoc_workspaces/`) is **FROZEN / DORMANT**.
> Leave it untouched. **NEVER read, analyze, audit, edit, test, or verify Branch A** unless the user explicitly reactivates it. Active focus is exclusively **GAD Comparison** (`/gads` PDF and `/dwg-gads` DWG/DXF). Deferred Branch C (`POST /api/v1/drawings/verify-ktoc`): do not build speculatively.

---

## 1. On-Demand Documentation Lookup

Do **not** read the full `CHANGELOG.md` (~218 KB) or all `Docs/*.md` upfront. Load only what the task needs:

- **PDF/DWG GAD pipeline internals:** Activate workspace skill `kone-gad-pipeline` (`.agents/skills/kone-gad-pipeline/SKILL.md`); consult `Docs/SYSTEM_DESIGN.md` or `Docs/DOMAIN_RULES.md` only when deeper contract detail is needed.
- **REST API contracts:** `Docs/API_DESIGN.md`
- **Requirements / ADRs:** `Docs/PRD.md`, `Docs/DECISIONS.md`
- **Privacy / logging / testing:** `Docs/SECURITY.md`, `Docs/LOGGING.md`, `Docs/TESTING.md`
- **Phase 2 revamp & Branch A merge contract (`DEC-027`, implemented):** `Docs/PROJECT_WORKSPACE_REVAMP_PLAN.md`, `Docs/BRANCH_A_MERGE_CONTRACT.md`
- **Recent history:** Read only the top ~50 lines of [`CHANGELOG.md`](CHANGELOG.md).

`Docs/` is local-only (gitignored). On a clean clone where `Docs/` is absent, inspect [`README.md`](README.md) and source files directly.

---

## 2. Stack & Standard Commands

- **Runtime:** Node.js `>=22.0.0`, npm `>=10.0.0`, [`scripts/bootstrap.mjs`](scripts/bootstrap.mjs)
- **Backend (`backend/`, `:5050`):** TypeScript, Express, Zod, Multer, ExcelJS, `pdf-parse`, Node built-in test runner (`node --test` + `tsx`)
- **Frontend (`frontend/`, `:3030`):** React 18, TypeScript, Vite 6
- **Python Worker (`backend/python/.venv`, Python `3.10+`):** PyMuPDF, OpenCV headless, NumPy, RapidOCR (`en_PP-OCRv5_rec_mobile.onnx`, 100% offline CPU), plus DWG/DXF CAD workers (`backend/python/dwg/`).

```bash
npm start            # Auto-setup if needed, build, and launch backend (:5050) + frontend (:3030)
npm run dev          # Backend + Vite dev frontend concurrently
npm run setup        # Install npm deps + provision backend/python/.venv + cache RapidOCR ONNX model
npm run build        # Type-check and build backend (tsc) and frontend (tsc -b && vite build)
npm test             # GAD + health tests only: tests/gad*.test.ts tests/dwg*.test.ts tests/health.test.ts
npm run eval:corpus  # Benchmark offline accuracy against eval_corpus/ (or --corpus <dir>)
npm run package:exe  # Build Windows desktop executable
npm run package:patch # Build app patch bundle
```

---

## 3. Strict Non-Negotiable Guardrails

- **Live State Protection:** Never delete, clear, overwrite, or mutate `backend/workspaces/`, `backend/dwg_workspaces/`, dormant `backend/ktoc_workspaces/`, or active `backend/projects/` (`DEC-027`). Preserve `backend/.env`, `frontend/.env`, and running `npm start` processes. Never run destructive Git commands (`git reset --hard`, `git clean -fdx`, `git checkout --`) without explicit approval; check `git status -s` first.
- **Offline Privacy & Git Exclusions (`DEC-009`):** Strictly offline (`OFFLINE_STRICT=true`, `OfflineRapidOcrVisionReader`); never add cloud LLM/OCR SDKs or outbound network calls on confidential documents. Always keep `Docs/`, `docs/`, uploads, workspaces, `eval_corpus/`, `test_fixtures/`, `reports/`, `.env*` (except `.env.example`), and document/CAD/archive binaries (`.pdf`, `.xlsx`, `.xls`, `.xlsm`, `.csv`, `.docx`, `.doc`, `.dwg`, `.dxf`, `.pptx`, `.ppt`, `.zip`) gitignored. Verify `git status -s` and `git ls-files` before every commit/push. Keep logs redacted (`Docs/LOGGING.md`).
- **Domain Safety (`DEC-002`, `DEC-005`, `DEC-011`):** Fail-Loudly (`DEC-011` — route ambiguity, failed OCR, or low-confidence reads to `REVIEW_REQUIRED` / `REQUIRES_ENGINEERING_REVIEW`, never `MATCH`/`LOCAL_CONSTRUCTION_ONLY`/`MS2_CLEAR`). Use exact normalized numeric comparisons and scope Layer 1 spec diffs per mapped sheet pair. Never hardcode lift prefixes (`C-`, `PE`, `TE`), dates, or dimensions, and never silently swallow errors.

---

## 4. Change Discipline & Verification

- **Reuse First:** Check `backend/src/services/gads/`, `backend/src/services/dwg/`, `backend/python/pdf_utils.py`, `backend/python/rule_pack.py`, `backend/python/extractors/table_grid.py`, and `backend/python/dwg/` before adding helpers. Keep `routes` -> `controllers` -> `services`/`python` separated.
- **Verify Honestly (GAD Only):** Run `npm run build` and `npm test` after code changes. Name new tests `gad*.test.ts` or `dwg*.test.ts`. Never skip or weaken tests. Report only directly observed results after your final edit.
- **Sync Docs:** Prepend a concise entry to [`CHANGELOG.md`](CHANGELOG.md) and update `AGENTS.md`, [`README.md`](README.md), and relevant local `Docs/*.md` after verified changes.
