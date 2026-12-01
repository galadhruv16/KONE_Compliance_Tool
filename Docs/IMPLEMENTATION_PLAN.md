# IMPLEMENTATION_PLAN.md

## 1. Purpose

This document defines the implementation order for the TDS–KTOC compliance application.

Build and validate the project incrementally. Each phase must produce a working, testable result before the next phase begins.

Do not implement every phase in one large coding-agent request.

## 2. Working Rules

- Follow `AGENTS.md`.
- Review the relevant documentation before each phase.
- Complete one small, coherent task at a time.
- Do not begin the next phase while the current phase has unresolved critical defects.
- Update `CHANGELOG.md` after every completed feature or meaningful modification.
- Update technical documentation when the design or behavior changes.
- Do not add features merely because a later phase might need them.
- Respect organizational restrictions on runtimes, packages, and document handling.

## Phase 0: Repository and Environment Verification

### Objectives

- Inspect the repository and current Git state.
- Confirm the available runtime and package manager.
- Confirm which dependencies and tools are approved.
- Review all project documents.
- Identify any conflicts between the proposed architecture and the target environment.

### Acceptance criteria

- The repository structure is understood.
- Required documentation exists or missing files are identified.
- Runtime and dependency restrictions are documented.
- No production functionality has been added prematurely.

## Phase 1: Project Skeleton (Completed Baseline)

### Objectives

- Establish the approved frontend and backend structure.
- Configure TypeScript and basic development commands.
- Add only necessary dependencies.
- Establish basic validation and testing conventions.
- Implement a minimal health endpoint if appropriate.

### Acceptance criteria

- The application builds.
- The backend starts.
- The health endpoint behaves as documented.
- Basic tests, type checking, and linting work where configured.
- No document-processing or comparison framework has been added prematurely.

## Phase 2: Canonical Data Model & Intermediate Evidence (Completed Baseline)

### Objectives

- Define the normalized representation of an extracted parameter (`ExtractedEvidence`).
- Define source-reference structures (sheet, cell address, column header, page, section).
- Define comparison result types, elevator grouping, and statuses.

### Acceptance criteria

- Types reflect `DOMAIN_RULES.md` and `API_DESIGN.md`.
- Source traceability can be preserved to the cell/page level.
- Missing, invalid, ambiguous, and incomparable values are distinguishable.
- No arbitrary engineering tolerances or unapproved aliases are introduced.

## Phase 3: Excel TDS & PDF KTOC Extraction (Baseline Implemented — Hardcoded Debt Pending Phase 5)

### Objectives

- Accept supported Excel workbook formats (`.xlsx`) and text-based KTOC PDFs (`.pdf`).
- Extract elevator specifications preserving sheet names, cell coordinates, and PDF page/column provenance.
- Separate customer project requirements from supplier confirmations and comments.

### Acceptance criteria

- Valid synthetic fixtures are parsed correctly.
- Invalid documents produce controlled errors.
- Unsupported structures do not silently generate incorrect values.
- Tests cover supported layouts and failure cases.

## Phase 4: Deterministic TDS ↔ KTOC Comparison & Studio UI (Baseline Implemented)

### Objectives

- Compare normalized TDS and KTOC parameters deterministically.
- Expose `POST /api/v1/compliance/compare` and render the React Studio Upload / Results Dashboard.

### Acceptance criteria

- Comparison engine is independent of the frontend and HTTP layer.
- Results classify `MATCH`, `MISMATCH`, `MISSING_IN_TDS`, `MISSING_IN_KTOC`, `REVIEW_REQUIRED`, and `NOT_COMPARABLE`.
- Source references are displayed in the UI.

## Phase 5: Strictly Offline Policy Alignment & De-Hardcoding (Next Immediate Step)

### Objectives

- Remove `groq-sdk`, `GroqProvider`, and all external cloud AI configuration per `DEC-009`.
- Remove hardcoded dates (`29th Oct 2025`, `05.10.2026`), hardcoded lift prefixes (`C-`), hardcoded dimension overrides (`2607`), and static elevator alias maps from `MockGroqProvider`, `excel.parser.ts`, `pdf.parser.ts`, and `compliance.engine.ts`.
- Replace hardcoded elevator matching with dynamic, document-driven discovery and explicit `REVIEW_REQUIRED` fallback for ambiguous lift pairs.

### Acceptance criteria

- Zero references to `groq-sdk`, `GROQ_API_KEY`, or external third-party AI APIs remain in code or `package.json`.
- Any project/elevator naming convention is discovered dynamically from uploaded files without hardcoded sheet-to-lift maps.
- Existing TDS ↔ KTOC tests pass offline with zero outbound network activity.

## Phase 6–8: Branch B (`Compare GADs`) — Feature-by-Feature Incremental Delivery (`PRD.md` Part II)

> **Dual-Branch Architecture (`DEC-012`):** Branch B (**Compare GADs**) runs as an independent workflow branch alongside Branch A (**Compare KTOC Document with TDS**). Build and verify each **Step (`B1`–`B6`)** and its sub-steps one at a time against real project PDFs before moving to the next step. Explicit Step A exclusions: ignore `.dwg` binaries, filter non-drawing admin pages (`SDS`, emails) into a skip tray, and keep KTOC↔GAD deferred to Phase 9 (`Part III`).

### Step B1 (`GAD-F1` & `GAD-F2`): Mode Selector Home & GAD Project Workspaces
- **Sub-steps:**
  - `GAD-F1.1`–`GAD-F1.3`: Add root Mode Selector page (`"/"` — *"What do you want to do?"*) routing **Compare GADs** -> `/gads` and **Compare KTOC Document with TDS** -> `/ktoc-tds`, preserving all Branch A functionality unchanged.
  - `GAD-F2.1`–`GAD-F2.3`: Implement isolated local filesystem workspaces (`backend/workspaces/<projectId>/`, gitignored), CRUD endpoints (`GET/POST/DELETE /api/v1/gads/projects`), and the GAD Project Hub UI.
- **Acceptance criteria:** Branch A works with zero regressions; distinct GAD projects stay isolated on disk and persist across browser reloads.

### Step B2 (`GAD-F3` & `GAD-F4`): Dual Compiled PDF Upload, Scan Normalization & Admin-Page Filter
- **Sub-steps:**
  - `GAD-F3.1`–`GAD-F3.3`: Two-slot compiled PDF upload API + UI inside a project workspace (`slPdf` VariPDM + `approvedPdf` Customer-Approved), `%PDF-` magic-byte checks, producer inspection, and batched page thumbnail generation.
  - `GAD-F4.1`–`GAD-F4.3`: Lightweight local Python worker (`PyMuPDF` + `OpenCV`) for scan rotation (`90°`/`180°`/`270°`) & skew correction, non-drawing administrative page classifier (`SDS` cover sheets, emails), and **"Skipped Admin Pages"** manual override tray.
- **Acceptance criteria:** Rotated/sideways pages normalize upright; admin/email pages are isolated with manual restore toggles; corrupt/non-PDF inputs fail cleanly.

### Step B3 (`GAD-F5` & `GAD-F6`): Sheet/Elevator Discovery & Interactive Mapping Gate UI
- **Sub-steps:**
  - `GAD-F5.1`–`GAD-F5.3`: VariPDM stroke-path title-block cropping (`RapidOCR` + `AutoCAD SHX Text` / Adobe annotations), sheet classification (`G-SHEET`, `I-SHEET`, `LAYOUT_A_SHEET`, `LAYOUT_B_SHEET`, `FLOOR_CHART`), dynamic lift discovery, and `"Similar To"` / per-lift exception detection.
  - `GAD-F6.1`–`GAD-F6.3`: Auto-proposed alignment engine (handling unequal page counts, 1-to-many `"Similar To"` links, and combined/split Floor Charts) + Interactive Visual Mapping Workbench allowing engineer edits before locking `mapping.json` and clicking **"Start Comparison"**.
- **Acceptance criteria:** No hardcoded lift prefixes; unmatched SL pages surface explicitly (`DEC-011`); comparison runs only against human-confirmed mappings.

### Step B4 (`GAD-F7`): Structured CAD Spec & Unified Floor-Chart Extractor
- **Sub-steps:**
  - `GAD-F7.1`–`GAD-F7.3`: Region-anchored parsing of `G-SHEET`, `A/B`, `I-SHEET` tables (`SH`, `PH`, `CH`, `WW`, `WD`, `BB`, `DD`, `LL`, `HH`, finishes, handrails, ceiling, fixtures, Fireman Switch), combined & split Floor Chart normalization (`FloorChartMatrix`), and native Adobe annotation extraction.
- **Acceptance criteria:** Accurately reads VariPDM stroke-path tables without embedded text streams; normalizes combined and split floor charts to identical internal shapes.

### Step B5 (`GAD-F8`): Scanned Red-Pen Markup Hunting & Pluggable `VisionReader`
- **Sub-steps:**
  - `GAD-F8.1`–`GAD-F8.4`: Grid-bubble/stamp noise masking (`X3/Y4`, `L&T`, `LODHA DMS`), OpenCV colored-ink + region-anchored cross-out/shift diff detector, context-padded SL + Approved PNG proof crops, and pluggable `VisionReader` (`RapidOCR` locally + offline default per `DEC-009` + opt-in sanitized POC test mode per `DEC-013`).
- **Acceptance criteria:** Captures colored ink notes, crossed-out text overrides, and shifted views while keeping unreadable handwriting loudly flagged under `REQUIRES_ENGINEERING_REVIEW` (`DEC-011`).

### Step B6 (`GAD-F9` & `GAD-F10`): Fleet Normalization, MS2 Gate Engine & Visual Checklist Dashboard
- **Sub-steps:**
  - `GAD-F9.1`–`GAD-F9.4`: `"Similar To"` fleet expansion with per-lift exceptions, 3-layer deterministic diff, MS2 gate classifier (`SUPPLY_LINE_IMPACT`, `LOCAL_CONSTRUCTION_ONLY`, `REQUIRES_ENGINEERING_REVIEW`), and cross-sheet pointer linking (`"Refer Sheet 6"`).
  - `GAD-F10.1`–`GAD-F10.5`: MS2 Readiness banner, per-group/per-elevator filter, side-by-side zoomed SL vs. Approved crop cards, Floor-Chart diff matrix tab, persistent human sign-off overrides (`results.json`), and Red-Pen Checklist Excel/CSV export.
- **Acceptance criteria:** Full traceability from every finding to zoomed page crops; exported checklist matches reviewed UI sign-off state 100%; zero silent `MS2_CLEAR` guesses.

## Phase 9: Future Branch C — KTOC Order Form ↔ Supply-Line AutoCAD Drawing Verification (Deferred Until Branch B Complete)

### Objectives

- Expand KTOC extraction beyond initial 13 numeric parameters to include finishes, ceiling, handrail, front wall, fixture/button codes, and stop schedules as verified against real samples.
- Compare KTOC Order Form against Supply-Line AutoCAD Group PDFs (`G-sheet`, `I-sheet`, `A/B`, `Floor Charts`).
- Expose `POST /api/v1/drawings/verify-ktoc` and its corresponding UI view.

### Acceptance criteria

- Group PDFs are matched dynamically to KTOC elevator groups.
- Code-standard differences (e.g., IS vs. EN passenger calculations) and unmapped parameters flag `REVIEW_REQUIRED` unless explicitly covered by an approved rule.

## Phase 10: Security, Accuracy Benchmarking & End-to-End Validation

### Objectives

- Verify upload limits, MIME/magic-byte validation, and temporary-file cleanup across all workflows.
- Verify zero outbound network calls (strict IT compliance).
- Benchmark accuracy (zero missed discrepancies) and hardware utilization (CPU/RAM/GPU requirements) using real multi-page group PDFs, surfacing any upgrade requirements explicitly.
- Run full unit, parser, API, and UI verification suites.

### Acceptance criteria

- Zero third-party API calls or secret exposure.
- Any unsupported hardware/engine constraint fails explicitly upfront (`DEC-011`).
- All documented security and testing checklists pass honestly.

## 3. Phase Completion Rule

A phase is complete only when its acceptance criteria have been verified and the relevant documentation and changelog are updated.

Do not mark a phase complete because the coding agent generated code that looks plausible.

## 4. Scope Change Rule

If a phase reveals a requirement that materially changes the architecture or domain rules:

1. Stop implementation of the affected part.
2. Explain the newly discovered requirement.
3. Update the relevant design document after the decision is approved.
4. Record the decision in `DECISIONS.md`.
5. Revise this plan if necessary.

Keep the initial implementation narrow. A reliable comparison of a few approved parameters is more valuable than a large application that compares everything incorrectly.