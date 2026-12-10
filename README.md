# KONE TDS–KTOC & Drawing Compliance Tool

Internal, strictly offline compliance-assistance tool for verifying KONE elevator engineering documents:

1. **TDS ↔ KTOC Order Form (`Branch A` — Implemented):** Compare Customer Excel TDS workbooks against KONE KTOC order PDFs (`/ktoc-tds`).
2. **Compare GADs (`Branch B` — Implemented):** Supply-Line Drawing (VariPDM) ↔ Customer-Approved Drawing comparison inside isolated local project workspaces (`/gads`), supporting `G`/`I`/`A`/`B`/`M`/`S`/`L`/Floor-Chart sheets, `"Similar To"` fleet hydration, 2600px Hi-Res side-by-side proof zoom, template-aligned red-pen & cross-out hunting, MS2 Release Gate sign-offs, and 4-sheet Excel / CSV export.
3. **KTOC ↔ AutoCAD Group PDFs (`Branch C` — Future / Deferred):** Verify system-generated AutoCAD group drawing PDFs against KTOC specifications.

## Architecture & Security Policy

- **100% Local & Offline:** Zero third-party cloud APIs (no Groq SDK, Gemini, OpenAI, or cloud OCR). Built to run on standard CPU-only workstations without a dedicated GPU.
- **Modular Monolith:**
  - [`AGENTS.md`](AGENTS.md): Mandatory operating guide, tools, and guardrails for AI agents and contributors.
  - [`CHANGELOG.md`](CHANGELOG.md): Full step-by-step development log.
  - `Docs/` *(Local-only, gitignored)*: Private architecture, PRD, API design, security, logging, testing, domain rules, and decision logs.
  - `backend/`: Node.js, Express, and TypeScript API server (`backend/python/`: offline PyMuPDF + OpenCV + RapidOCR + ONNX Runtime worker pipeline).
  - `frontend/`: React, TypeScript, and Vite single-page application.

## Prerequisites

- Node.js v22+ (tested on Node v22.14.0; required for `--env-file-if-exists=.env`)
- npm v10+
- Python 3.10+ (tested on Python 3.13; used to auto-provision `backend/python/.venv` if missing)

## Quick Start (One Command from Root)

Run from the repository root (`KONE_Compliance_Tool/`):

```bash
npm start
```

This single command automatically:
1. Verifies Node.js v22+ and creates `backend/.env` from `backend/.env.example` if missing.
2. Installs any missing `backend/` and `frontend/` npm dependencies.
3. Creates and populates `backend/python/.venv` from `backend/python/requirements.txt` if missing.
4. Builds `backend/` TypeScript into `backend/dist/` and launches **both** the Backend API (`http://localhost:5050`) and Frontend UI (`http://localhost:3030`) with prefixed logs and unified `Ctrl+C` shutdown.

Additional root commands:
- `npm run dev` — Setup + start both servers in hot-reload watch mode (`tsx watch` + Vite).
- `npm run setup` — Run environment, npm, and Python `.venv` setup checks without starting servers.
- `npm run build` — Build both backend and frontend bundles.
- `npm test` — Run all backend automated tests.

## Verification Commands

### Backend
- Run tests: `npm test`
- Type-check and build: `npm run build`
- Start compiled production server: `npm start`

### Frontend
- Type-check and build: `npm run build`
- Preview production build: `npm run preview`
