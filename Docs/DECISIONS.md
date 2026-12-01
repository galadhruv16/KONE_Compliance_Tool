# DECISIONS.md

## Purpose

Record significant technical and domain decisions that affect the implementation.

This file prevents repeated reconsideration of settled choices and helps future contributors understand why the application is structured as it is.

## Decision Rules

- Record decisions that materially affect architecture, API behavior, security, dependencies, or compliance logic.
- Do not record every minor implementation detail.
- Do not silently reverse an existing decision.
- If a decision must change, document the reason, consequences, and replacement decision.
- Update the relevant design documents when a decision changes the implementation.
- Use `CHANGELOG.md` to record the resulting implementation changes.

## Decision Statuses

- **Proposed:** Awaiting review or approval.
- **Accepted:** Approved for implementation.
- **Superseded:** Replaced by a later decision.
- **Rejected:** Considered and not adopted.

## Decision Record Template

### DEC-XXX: [Short title]

- **Status:** Proposed / Accepted / Superseded / Rejected
- **Date:** YYYY-MM-DD
- **Context:** What problem or requirement prompted this decision?
- **Decision:** What was selected?
- **Alternatives considered:** What reasonable alternatives were evaluated?
- **Reasoning:** Why was this choice made?
- **Consequences:** What benefits, limitations, or trade-offs follow?
- **Affected documents:** Which documents must remain consistent?
- **Approval:** Who approved the decision, if approval is required?

---

## Initial Decisions

### DEC-001: Modular Monolith

- **Status:** Accepted
- **Context:** The application processes two documents and compares a bounded set of engineering parameters.
- **Decision:** Keep the application in a small frontend and backend structure with clearly separated modules.
- **Reasoning:** The initial requirements do not justify distributed services or independently deployed processing components.
- **Consequences:** Modules can be tested independently without introducing unnecessary deployment and communication complexity.
- **Affected documents:** `SYSTEM_DESIGN.md`, `AGENTS.md`

### DEC-002: Deterministic Comparison

- **Status:** Accepted
- **Context:** Compliance results must be explainable and reproducible.
- **Decision:** Use explicit mapping rules, approved unit conversions, and deterministic comparison logic.
- **Reasoning:** Probabilistic model output must not independently determine engineering compliance.
- **Consequences:** Unknown or ambiguous mappings require review. Approved mappings must be maintained deliberately.
- **Affected documents:** `DOMAIN_RULES.md`, `TESTING.md`, `SYSTEM_DESIGN.md`

### DEC-003: No Database in the Initial Version

- **Status:** Accepted
- **Context:** The initial workflow accepts two documents and returns a comparison result.
- **Decision:** Do not add persistent database storage unless an approved requirement demands it.
- **Reasoning:** Persistence adds setup, security, maintenance, and data-retention obligations that are not required by the initial workflow.
- **Consequences:** Results should be returned directly unless a separately approved bounded retrieval mechanism is implemented.
- **Affected documents:** `SYSTEM_DESIGN.md`, `API_DESIGN.md`

### DEC-004: No External Document Transmission by Default

- **Status:** Accepted
- **Context:** Uploaded documents may contain confidential business information.
- **Decision:** Do not transmit document contents to external services without explicit authorization and security approval.
- **Reasoning:** Internal document confidentiality takes priority over convenience.
- **Consequences:** Parsing and processing choices must comply with the approved execution environment.
- **Affected documents:** `SECURITY.md`, `LOGGING.md`, `AGENTS.md`

### DEC-005: Review-Required Is Not a Match

- **Status:** Accepted
- **Context:** Different nomenclature and incomplete extraction can make parameter correspondence uncertain.
- **Decision:** Unknown or ambiguous mappings must not produce `MATCH`.
- **Reasoning:** False compliance matches can hide engineering discrepancies.
- **Consequences:** The UI and API must preserve review-required and not-comparable states.
- **Affected documents:** `DOMAIN_RULES.md`, `API_DESIGN.md`, `TESTING.md`

### DEC-006: Dependency Approval

- **Status:** Accepted
- **Context:** The application may be developed or executed in a restricted corporate environment.
- **Decision:** Verify software and dependency approval before introducing new packages or external integrations.
- **Reasoning:** A technically valid dependency is not necessarily permitted in the target environment.
- **Consequences:** An unavailable or prohibited dependency must trigger an explicit blocker and an approved alternative, not a security-policy bypass.
- **Affected documents:** `AGENTS.md`, `SECURITY.md`, `IMPLEMENTATION_PLAN.md`

### DEC-007: Hybrid Groq LLM Semantic Interpretation & Provider Abstraction

- **Status:** Superseded (by `DEC-009` on 2026-11-25)
- **Context:** Customer TDS workbooks employ bespoke terminology, formatting, and elevator naming that differ from KONE KTOC specifications. Monolithic regex dictionary mapping is brittle, yet an LLM must not act as an ungrounded black-box compliance judge.
- **Decision:** Implement a hybrid architecture. Deterministic parsers extract structured evidence into an intermediate model (`ExtractedEvidence`). Bounded requests are sent to a Groq-hosted LLM (`llama-3.3-70b-versatile`) strictly to interpret unmapped labels and propose canonical keys. Groq responses are validated with Zod against strict schemas. The final compliance status (`MATCH`/`MISMATCH`) is strictly computed by the deterministic comparison engine.
- **Alternatives considered:** Pure rule-based regex engine (fails on unseen customer synonyms); end-to-end LLM document analysis (violates auditability, hallucinates dimensions, leaks confidential documents).
- **Reasoning:** Superseded because corporate IT and confidentiality policies prohibit transmitting confidential documents or metadata to external cloud LLM APIs (Groq, Gemini, etc.).
- **Consequences:** Retained only as historical context; `groq-sdk` and external Groq integration are scheduled for removal in Phase 5.
- **Affected documents:** `SYSTEM_DESIGN.md`, `API_DESIGN.md`, `DOMAIN_RULES.md`, `TESTING.md`, `IMPLEMENTATION_PLAN.md`

### DEC-008: Mandatory Three-Tier Security Gate for Hosted LLMs

- **Status:** Superseded (by `DEC-009` on 2026-11-25)
- **Context:** KONE elevator designs, customer tenders, and KTOC specifications contain confidential commercial and engineering IP. Transmitting real production documents to external AI endpoints poses data leakage risks.
- **Decision:** Enforce a strict three-tier execution and security gate:
  1. **Tier 1 (Local):** Local deterministic parsers, mock Groq provider, zero external network calls.
  2. **Tier 2 (Synthetic / Anonymized):** Redacted, synthetic fixtures tested against Groq in non-production environments.
  3. **Tier 3 (Production KONE Documents):** Hosted LLM transmission authorized only after signed corporate legal/data protection clearance.
- **Reasoning:** Superseded by `DEC-009` to establish an unconditional ban on all third-party cloud APIs across development and production.
- **Consequences:** All processing must run strictly offline on local hardware with free, open-source tooling.
- **Affected documents:** `SECURITY.md`, `LOGGING.md`, `IMPLEMENTATION_PLAN.md`

### DEC-009: Strictly Offline, Zero-Third-Party-API Local Architecture

- **Status:** Accepted
- **Date:** 2026-11-25
- **Context:** Uploaded TDS workbooks, KTOC forms, and engineering drawings contain highly confidential customer and KONE engineering data. Corporate IT policy strictly forbids sending any documents, parameters, or snippets to external third-party APIs (including Groq, Gemini, OpenAI, or cloud OCR services). Additionally, development and target hardware are CPU-only workstations without dedicated GPUs and constrained free RAM (~30% of 16 GB available during typical use).
- **Decision:**
  1. Completely remove `groq-sdk` and all external cloud AI/API integrations; prohibit outbound network calls during document processing.
  2. All parsing, drawing comparison, vision/OCR, and classification must run 100% locally using free, open-source components.
  3. **Zero Inferior Fallback (`DEC-011`):** Never degrade silently to low-accuracy heuristics or weak CPU OCR just to avoid an error. Use deterministic exact extraction for vector documents, and benchmark the highest-accuracy local engines for scanned/handwritten drawings. Where current hardware (CPU-only, ~30% free RAM of 16 GB) lacks the capability to run a required verified engine safely, surface an explicit capability/processing error upfront.
  4. Replace hardcoded mock mappings, dates, and elevator prefix assumptions with dynamic document discovery and explicit human-review flags for unresolved associations.
- **Alternatives considered:** Tiered cloud API usage (`DEC-007`/`DEC-008` — violates corporate IT policy); silent fallback to lightweight/inferior CPU OCR (creates unacceptable risk of missed discrepancies and costly wrong MS2 material orders).
- **Reasoning:** Guarantees zero confidential data exfiltration, zero API cost, deterministic behavior, and zero silent accuracy compromises.
- **Consequences:** If scanned/handwritten drawings require GPU-accelerated local Vision-Language Models that exceed current laptop hardware, the tool explicitly reports the limitation so management can justify hardware upgrades rather than shipping unsafe approximations.
- **Affected documents:** `PRD.md`, `SYSTEM_DESIGN.md`, `SECURITY.md`, `DOMAIN_RULES.md`, `IMPLEMENTATION_PLAN.md`, `TESTING.md`
- **Approval:** Approved by project owner (2026-11-25)

### DEC-010: PDF-to-PDF Drawing Verification & MS2 Material-Order Impact Gate

- **Status:** Accepted
- **Date:** 2026-11-25
- **Context:** Beyond TDS ↔ KTOC checks, engineering verification spans two drawing workflows: (a) comparing KTOC order specs against system-generated AutoCAD group PDFs, and (b) comparing Rev 1 Supply-Line drawings against Customer-Approved drawings to prepare "red-pen" feedback and determine whether changes impact the factory material order prior to Milestone 2 (`MS2` / `MS2D`). Customer-approved drawings always return as PDFs (predominantly printed, handwritten, and scanned back, or occasionally edited with basic Adobe text tools), and drawings often undergo asymmetric local layout shifts (shifted views, resized elements, revised abbreviation/revision tables).
- **Decision:**
  1. Standardize drawing ingestion on **PDF ↔ PDF** rather than proprietary `.dwg` CAD files, since customer approvals/redlines always arrive as PDFs.
  2. Prioritize automated **per-group, per-elevator discrepancy extraction + MS2 Impact Classification** (`SUPPLY_LINE_IMPACT`, `LOCAL_CONSTRUCTION_ONLY`, `REQUIRES_ENGINEERING_REVIEW`) before attempting automated PDF red-pen annotation rendering.
  3. Support multi-sheet group hierarchies (`G-sheet`, `I-sheet`, `A/B` layout sheets, shared and selective-stop `Floor Charts`) and asymmetric region-anchored comparison so physical view shifts do not trigger false page-wide failures.
- **Alternatives considered:** Requiring `.dwg` CAD uploads (unsupported for customer returns, proprietary binary format); naive full-page pixel diffing (breaks when local engineers shift or resize views); immediate PDF red-pen auto-drawing (deferred until discrepancy detection accuracy is proven).
- **Reasoning:** Directly automates the highest-effort manual verification bottleneck while preserving engineering safety at the MS2 release gate.
- **Consequences:** Requires spatial PDF extraction, verified local vision/OCR benchmarking for scanned/handwritten markups (`DEC-011`), and explicit MS2 impact rules verified against sample project documents.
- **Affected documents:** `PRD.md`, `SYSTEM_DESIGN.md`, `API_DESIGN.md`, `DOMAIN_RULES.md`, `IMPLEMENTATION_PLAN.md`, `TESTING.md`
- **Approval:** Approved by project owner (2026-11-25)

### DEC-011: Fail-Loudly Policy — Accuracy Over Silent Fallback

- **Status:** Accepted
- **Date:** 2026-11-25
- **Context:** A missed discrepancy or unflagged customer change before Milestone 2 (`MS2`) can result in an incorrect factory material order causing severe financial loss and reputational damage. Fallback mechanisms that substitute an inferior parser, low-recall OCR, or approximate heuristic can silently miss changes while presenting a seemingly complete report.
- **Decision:**
  1. **Zero Silent Degradation:** Never fall back to an inferior extraction/OCR/matching engine when the primary verified method cannot process a page or document reliably.
  2. **Explicit Blocking Errors:** When extraction fails, alignment anchors fail on shifted views, a scanned/handwritten page lacks a verified high-accuracy local vision/OCR engine, or workstation hardware (CPU/RAM/GPU) cannot execute the required engine within tolerances, **halt and display an explicit blocking error** stating the exact failing pages and capability gap.
  3. **Test With the Best Available Local Models:** During testing and benchmarking, evaluate the highest-accuracy free local open-source engines (including local Vision-Language Models / high-accuracy document parsers). Document hardware requirements objectively so management can approve GPU/memory upgrades if needed.
- **Alternatives considered:** Degrading to lightweight CPU-only OCR or best-effort partial output with warnings (rejected — unacceptable risk of missed handwritten redlines).
- **Reasoning:** An explicit error triggers immediate human verification or hardware escalation; a silent false negative causes wrong manufacturing orders.
- **Consequences:** Scanned/handwritten pages will be explicitly blocked with a clear capability error unless a benchmarked, verified local vision/OCR engine is active and passes accuracy acceptance gates.
- **Affected documents:** `PRD.md`, `SYSTEM_DESIGN.md`, `SECURITY.md`, `IMPLEMENTATION_PLAN.md`, `TESTING.md`
- **Approval:** Approved by project owner (2026-11-25)

### DEC-012: Dual-Branch Entry Flow & Isolated Project Workspaces for Compare GADs

- **Status:** Accepted
- **Date:** 2026-12-01
- **Context:** The GAD comparison workflow operates differently from the stateless TDS ↔ KTOC check (`DEC-003`). Engineers manage multi-page compiled drawings per building contract/project, upload two PDFs inside that project context, review/adjust elevator & sheet mappings (due to unequal page counts, `"Similar To"` collapsed views, and combined/split floor charts) before launching diffing, and inspect/sign off MS2 impacts over time. Additionally, the landing page should clearly ask *"What do you want to do?"* with separate options for **Compare GADs** and **Compare KTOC Document with TDS**.
- **Decision:**
  1. Separate the application at root `/` into two distinct branches: **Branch A (`Compare KTOC Document with TDS`, remaining stateless per `DEC-003`)** and **Branch B (`Compare GADs`, organized as isolated per-project workspaces)**.
  2. Implement GAD project workspaces using isolated local filesystem directories (`backend/workspaces/<projectId>/`, strictly gitignored) storing project JSON state, manually uploaded PDFs, page thumbnails, verified `mapping.json`, cropped proof images, and human sign-off records—avoiding an external database server.
  3. Enforce an explicit **Interactive Elevator & Document Mapping Gate (`GAD-F6`)** before comparison runs so engineers confirm/adjust discovered lifts, page links, and `"Similar To"` inheritance rather than relying on fragile automated guesses.
- **Alternatives considered:** Adding PostgreSQL/SQLite (unnecessary operational complexity for single-workstation local deployment); keeping GADs stateless in HTTP memory (forces re-upload/re-mapping on every refresh and loses MS2 review sign-offs).
- **Reasoning:** Matches real engineering workflow per contract, preserves Branch A stability, eliminates unverified sheet-pairing hallucinations, and avoids database infrastructure.
- **Consequences:** Requires explicit workspace CRUD lifecycle (`create`, `list`, `load`, `delete`), `projectId` path-traversal hardening in `SECURITY.md`, and gitignoring `backend/workspaces/`.
- **Affected documents:** `PRD.md`, `SECURITY.md`, `IMPLEMENTATION_PLAN.md`, `SYSTEM_DESIGN.md`, `API_DESIGN.md`
- **Approval:** Approved by project owner (2026-12-01)

### DEC-013: Bounded POC Laptop Vision Adapter vs. Offline Production Default

- **Status:** Accepted
- **Date:** 2026-12-01
- **Context:** Development and testing occur entirely on a CPU-only laptop (`16 GB` RAM, `~3.7 GB` typical free headroom) with ₹0 software budget and no immediate GPU/RAM upgrade until POC accuracy is proven to management. VariPDM Supply-Line PDFs store spec values and tables primarily as vector strokes (`4,400–27,000+` paths/page) rather than selectable text, while Customer-Approved PDFs are `PURE_SCAN_NO_TEXT` raster scans with handwritten markups and black-ink cross-outs.
- **Decision:**
  1. Run all PDF rendering, vector geometry inspection, page rotation/deskew, admin-page filtering, OpenCV colored-ink/cross-out detection, region cropping, Noise Masking (`X3/Y4` grids & seals), and printed-table `RapidOCR` **100% locally and offline on CPU (`₹0`)**.
  2. Isolate handwritten-markup interpretation behind a pluggable `VisionReader` interface that defaults strictly to offline local execution (`OFFLINE_STRICT=true`, preserving `DEC-009`).
  3. Allow an explicit developer-only POC test configuration (`POC_ALLOW_EXTERNAL_VISION=false` by default) exclusively for cropped, header-stripped/non-confidential handwriting test patches on the development laptop to prove feasibility prior to hardware approval. Confidential customer sheets must never leave the local machine unless sanitized/redacted or explicitly cleared.
- **Alternatives considered:** Running multi-GB Vision-Language Models directly on 3.7 GB free RAM (risks OOM crashes or severe slowdowns); silently skipping handwritten regions (violates `DEC-011`).
- **Reasoning:** Separates deterministic local CV/OCR (`90%+` of the pipeline, offline and free) from the handwriting reader slot, letting the developer validate end-to-end accuracy immediately on CPU without compromising `DEC-009` production guarantees.
- **Consequences:** `VisionReader` must stay cleanly abstracted; low-confidence or disabled-vision handwritten crops automatically emit `REQUIRES_ENGINEERING_REVIEW` with high-res proof crops attached (`DEC-011`).
- **Affected documents:** `PRD.md`, `SECURITY.md`, `IMPLEMENTATION_PLAN.md`
- **Approval:** Approved by project owner (2026-12-01)

---

## Adding a Decision

When a significant decision is made, add a new numbered entry using the template above.

Do not alter an accepted decision merely to make a new implementation easier. Explain why the original decision no longer satisfies the requirements before proposing a replacement.