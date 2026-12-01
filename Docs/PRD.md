# KONE Compliance Tool (TDS–KTOC & GAD Checker)

**Product Requirements Document (PRD)**

| Attribute | Details |
|---|---|
| Project Name | KONE Compliance Tool (`Branch A: TDS–KTOC` & `Branch B: Compare GADs`) |
| Document Version | 3.0 |
| Status | Active — Dual-Branch Architecture (Branch A Baseline Live; Branch B GAD Specification Active) |
| Product Type | Internal engineering compliance & MS2 verification tool |
| Primary Objective | Provide a single entry point ("What do you want to do?") routing engineers cleanly between **Compare GADs** (per-project workspaces) and **Compare KTOC Document with TDS** (stateless spec check) |
| Input Formats | **Branch A:** Excel (`.xlsx`, `.xls`) + KTOC PDF (`.pdf`)<br>**Branch B:** Two compiled multi-page PDFs (Supply-Line VariPDM `.pdf` + Customer-Approved `.pdf`) |
| Persistence | **Branch A:** Stateless (no database)<br>**Branch B:** Isolated per-project local filesystem workspaces (no external database server; gitignored) |
| Primary Users | Authorized KONE engineering, layout, and process-improvement personnel |

---

## 0. Top-Level Entry Architecture ("What Do You Want To Do?")

Instead of forcing all users directly onto the TDS + KTOC upload screen, the application root (`/`) presents a simple **Workflow Selector**:

1. **Option 1 — Compare GADs (General Arrangement Drawings)** *(Branch B — Detailed in Part II)*:
   - Opens an independent **Project Workspace Hub**.
   - Engineers create/open an individual project workspace, manually upload the two compiled PDFs (Supply-Line VariPDM PDF + Customer-Approved PDF), verify/map elevators and sheets, run the comparison, inspect red-pen crops, and review the MS2 Gate verdict.
2. **Option 2 — Compare KTOC Document with TDS** *(Branch A — Detailed in Part I)*:
   - Opens the existing TDS ↔ KTOC split studio (`/ktoc-tds`) untouched, keeping existing API endpoints (`/api/v1/compliance/compare`) and deterministic spec comparison intact.

> **Branch Separation Principle:** Branch A (`TDS–KTOC`) and Branch B (`Compare GADs`) are treated as **separate product branches** sharing only core shell navigation, upload safety guardrails, and logging standards. Changes to Branch B must never destabilize Branch A.

---

# PART I — BRANCH A: KTOC Document ↔ TDS Compliance Checker

## 1. Product Overview (Branch A: TDS ↔ KTOC)

### 1.1 Problem Statement

Customer-provided Technical Data Sheets (TDS) contain elevator specifications using customer-facing terminology. KONE's KTOC order form, generated through its ERP system and provided to the supply line, contains corresponding technical specifications that may use different terminology or internal nomenclature.

Manually comparing these documents is time-consuming and susceptible to human error. Differences in terminology, unit representation, formatting, and document layout make direct comparison difficult.

A parameter may be present in both documents but remain undetected as equivalent because its labels differ. Conversely, two similar-looking labels may refer to different technical parameters.

The proposed application will automate the extraction, normalization, mapping, and comparison of relevant elevator specifications from both documents.

### 1.2 Proposed Solution

Build a lightweight document-processing application that accepts:

1. A customer Technical Data Sheet in Excel format.
2. A KONE KTOC order form in PDF format.

The application will extract relevant specifications, map equivalent terminology to canonical parameter identifiers, normalize supported units and values, and compare the results.

The application will present matching specifications, discrepancies, missing parameters, and uncertain mappings in a structured report that allows a human reviewer to verify the results against the source documents.

### 1.3 Product Goal

Reduce manual comparison effort and improve the consistency, traceability, and reliability of technical specification checks before an order proceeds to the supply line.

The application is a decision-support tool. It does not independently authorize an order or replace KONE's established engineering approval processes.

---

## 2. Objectives and Success Criteria

### 2.1 Primary Objectives

- Automate extraction of supported technical specifications from Excel and PDF documents.
- Map differing nomenclature to a common internal parameter model.
- Compare equivalent parameters using deterministic comparison rules.
- Detect mismatched values and parameters missing from either document.
- Display original values, normalized values, and source references.
- Identify ambiguous mappings and extraction failures instead of silently guessing.
- Produce a report that a human reviewer can use to investigate discrepancies.

### 2.2 MVP Success Criteria

The following are initial engineering targets and must be validated against a representative document test set.

| Metric | Initial Target |
|---|---|
| Correct parameter extraction | At least 95% on the agreed supported-parameter test set |
| Correct nomenclature mapping | At least 98% on an independently labelled mapping test set |
| Comparison classification accuracy | 100% on deterministic, explicitly defined unit and comparison test cases |
| Silent incorrect matches | Zero in the approved acceptance test suite |
| Source traceability | Every extracted comparison result includes its source location where available |
| Error handling | Invalid, unsupported, and unreadable files produce actionable errors |
| Data persistence | No permanent storage of uploaded document contents in the MVP |

These targets are not claims about achieved performance. Extraction and mapping metrics must be measured separately. Test sets should include known matches, deliberate mismatches, ambiguous labels, missing fields, and malformed input.

For safety-critical or order-critical parameters, a high overall accuracy percentage is not sufficient. Such parameters require explicit acceptance criteria and review of false-positive compliance results.

---

## 3. Scope

### 3.1 In Scope

**Branch A (Baseline Implemented): Compare KTOC Document with TDS**
- Upload one Excel TDS and one KTOC PDF per comparison.
- Validate file extensions, file sizes, and basic file readability.
- Parse supported Excel workbook structures and KTOC order PDFs.
- Normalize parameter names, values, and supported units.
- Map customer-facing terminology dynamically without hardcoded project aliases.
- Compare corresponding parameters (`MATCH`, `MISMATCH`, `MISSING_IN_TDS`, `MISSING_IN_KTOC`, `REVIEW_REQUIRED`, `NOT_COMPARABLE`).
- Display a summary and a detailed comparison table with Excel sheet/cell and PDF page traceability.
- Allow the user to download/export a comparison report.

**Branch B (Separate Product Branch — See Part II): Compare GADs (Supply-Line VariPDM PDF ↔ Customer-Approved PDF)**
- Completely independent workflow entered via the top-level **Compare GADs** mode selector, featuring isolated per-project workspaces, manual two-file compiled PDF upload, an explicit Elevator & Document Mapping Gate prior to running comparison, red-pen/markup detection across vector and scanned drawings, and Milestone 2 (`MS2`) impact classification. See **Part II** for the complete feature-by-feature and sub-step specification (`GAD-F1` through `GAD-F10`).

**Future Branch C (Planned Separate Scope — See Part III): KTOC Order Form ↔ Supply-Line AutoCAD Drawing PDFs**
- Future alignment comparing KTOC order parameters against Supply-Line AutoCAD group PDFs (`G-SHEET`, `I-SHEET`, `LAYOUT_A_B`, `FLOOR_CHART`). See **Part III**.

**Cross-Cutting Controls**
- Operate **100% locally and offline** by default (`DEC-009`), with bounded POC test adapter rules defined in `DEC-013`.
- Enforce a **Fail-Loudly accuracy guarantee (`DEC-011`)**: zero silent fallback to inferior engines; report explicit hardware, capability, or page-verification errors upfront rather than risking missed discrepancies.
- Log processing events, warnings, and errors without exposing confidential document data.
- Keep Branch A temporary files cleaned up after processing, and keep Branch B project workspaces strictly local and gitignored (`DEC-012`).

### 3.2 Out of Scope (Branch A: TDS ↔ KTOC)

Branch A will not implement:

- **Third-party cloud APIs** in production/confidential workflows (`DEC-009`).
- Silent degradation to low-recall CPU heuristics or inferior OCR engines (`DEC-011`).
- Automated `.dwg` CAD file parsing.
- User registration, authentication, authorization, or role management.
- A database or persistent order repository for TDS ↔ KTOC runs (`DEC-003`; isolated project workspaces apply strictly to Branch B per `DEC-012`).
- ERP integration or direct access to KTOC.
- Automatic order modification, MS2 release punching, or supply-line submission.
- Multi-user collaboration or concurrent review workflows.
- Automated email notifications.

### 3.3 Scope Principle

Implement the smallest reliable workflow that solves the comparison problem. Additional features must be justified by a demonstrated requirement, not added merely because a full-scale enterprise application normally has them.

---

## 4. Target Users and Primary Use Case

### 4.1 Target Users

**Primary user:** An authorized KONE engineering or process-improvement employee responsible for verifying customer requirements against the ERP-generated order specifications.

**Secondary user:** An engineering reviewer who investigates discrepancies and confirms whether flagged differences require corrective action.

### 4.2 Primary User Journey

1. The user opens the application.
2. The user uploads the customer TDS Excel file.
3. The user uploads the KTOC order form PDF.
4. The application validates both files.
5. The application extracts the supported technical parameters.
6. The application maps source labels to canonical parameter identifiers.
7. The application normalizes values and units.
8. The comparison engine evaluates corresponding parameters.
9. The application displays matching values, discrepancies, missing parameters, and review-required cases.
10. The user inspects source references and verifies relevant findings.
11. The user downloads the comparison report.
12. Temporary document data is cleaned up according to the application's retention policy.

If any required processing stage fails, the application must communicate the failure and avoid presenting an incomplete result as a complete compliance check.

---

## 5. Functional Requirements

### FR-01: Document Upload

The application must accept exactly one TDS workbook and one KTOC order form per comparison run.

**Requirements:**

- Support `.xlsx` for the TDS.
- Support `.pdf` for the KTOC order form.
- Display the selected filename and upload status.
- Allow the user to replace an uploaded document before starting the comparison.
- Validate that both required documents are present.
- Reject unsupported file types and empty files.
- Apply configurable upload size limits.
- Handle corrupt, encrypted, or unreadable documents gracefully.

**Acceptance criteria:**

- The user cannot start a comparison without both required documents.
- Unsupported formats are rejected with an understandable error.
- An invalid document does not produce a successful comparison report.
- The application does not trust a filename extension as the sole file-validation mechanism.

### FR-02: Excel TDS Extraction

The application must extract supported technical specifications from the uploaded Excel workbook.

**Requirements:**

- Inspect workbook sheets and identify relevant data structures.
- Support agreed worksheet layouts, including supported tables and key-value arrangements.
- Extract parameter labels, values, units, and source locations where available.
- Handle empty cells and irrelevant worksheet content.
- Preserve raw values alongside parsed values.
- Detect duplicate or conflicting occurrences of the same parameter.
- Report unsupported workbook layouts rather than silently ignoring required information.

**Acceptance criteria:**

- Each extracted parameter retains its original label and source location.
- Blank values are not interpreted as numeric zero.
- Conflicting values are surfaced for review.
- Formula-derived values are handled according to an explicitly defined formula and cached-value policy.
- Extraction failures are distinguishable from genuinely missing specifications.

### FR-03: KTOC PDF Extraction

The application must extract supported specifications from the KTOC order form.

**Requirements:**

- Extract text from text-based PDFs.
- Identify relevant labels and associated values.
- Preserve PDF page references for extracted parameters.
- Support the specific table layouts and text patterns found in the approved KTOC samples.
- Detect missing, repeated, or ambiguous values.
- Identify scanned or image-based pages that cannot be processed reliably by the selected extraction method.
- Provide a clear error or review-required result when extraction confidence is insufficient.

**Acceptance criteria:**

- Extracted values retain their original labels and page references.
- Values are not assigned to a parameter solely because they appear near a similar label.
- An unreadable or unsupported page cannot silently result in a passing comparison.
- PDF extraction logic is independently testable using representative KTOC fixtures.

### FR-04: Canonical Parameter Mapping

The application must map source-specific nomenclature to a common internal representation.

**Requirements:**

- Assign a stable canonical identifier to every supported technical parameter.
- Maintain explicit mappings for known customer and KONE labels.
- Normalize harmless differences in case, whitespace, and punctuation.
- Support deterministic alias matching.
- Preserve the original source labels.
- Detect ambiguous mappings and avoid arbitrary selection.
- Record the mapping method and mapping rule version.
- Keep the mapping dictionary separate from the comparison engine.

**Example:**

The following labels are illustrative only and must be verified against real TDS and KTOC documents before being treated as valid mappings.

| Source Label | Canonical Identifier |
|---|---|
| Car Width | `car_width` |
| Cabin Width | `car_width` |
| Car Depth | `car_depth` |
| Cabin Depth | `car_depth` |
| Door Opening Width | `door_opening_width` |
| Shaft Width | `shaft_width` |

The canonical identifiers above represent different concepts. For example, `car_width` must not be treated as equivalent to `shaft_width` merely because both are dimensions expressed in millimetres.

**Acceptance criteria:**

- Known aliases map to their approved canonical identifiers.
- Unknown labels are classified as unmapped.
- Multiple plausible mappings result in review-required status.
- No uncertain mapping can independently produce a confirmed compliance match.

### FR-05: Value and Unit Normalization

The application must convert supported source values into comparable representations.

**Requirements:**

- Parse supported numeric values.
- Normalize supported unit representations.
- Convert compatible units to an agreed canonical unit.
- Handle formatting differences such as spaces, decimal separators, and thousands separators where their meaning is unambiguous.
- Preserve raw values for auditing.
- Distinguish numeric values from textual or categorical values.
- Handle missing, invalid, and unsupported units explicitly.
- Apply parameter-specific comparison tolerances only when approved and configured.

**Acceptance criteria:**

- Equivalent values expressed in supported units compare correctly after conversion.
- Incompatible or unknown units are not silently compared.
- Rounding and tolerance rules are deterministic.
- The report includes both the original value and the normalized value when relevant.

### FR-06: Comparison Engine

The application must compare canonical parameters extracted from the two documents.

**Requirements:**

- Compare parameters by canonical identifier.
- Compare normalized values using parameter-specific rules.
- Identify conflicting duplicate values within a document.
- Distinguish a missing parameter from an extraction failure.
- Avoid treating a failed mapping as a valid mismatch or match.
- Keep comparison rules independent of the user interface and document parsers.
- Produce a structured result for every comparison decision.

**Comparison statuses:**

| Status | Meaning |
|---|---|
| `MATCH` | The mapped parameters agree under the applicable comparison rule |
| `MISMATCH` | The parameters correspond, but their values do not satisfy the comparison rule |
| `MISSING_IN_TDS` | The parameter is found in KTOC but not reliably found in the TDS |
| `MISSING_IN_KTOC` | The parameter is found in the TDS but not reliably found in KTOC |
| `REVIEW_REQUIRED` | Mapping, extraction, units, or source values are ambiguous |
| `NOT_COMPARABLE` | The parameter exists, but no valid comparison rule is available |

A parameter that cannot be extracted reliably must be classified separately from a confirmed missing parameter. The implementation may introduce additional extraction-error statuses where needed.

**Acceptance criteria:**

- Each supported parameter pair receives a deterministic classification.
- The classification can be reproduced from the same extracted inputs, mapping rules, and comparison configuration.
- A missing value never defaults to zero.
- An ambiguous or invalid comparison never defaults to `MATCH`.

### FR-07: Comparison Report UI

The application must display the results in a readable, review-oriented interface.

**Requirements:**

- Display an overall summary of the comparison.
- Display counts of matching, mismatching, missing, and review-required parameters.
- Show TDS and KTOC source labels and values side by side.
- Show normalized values and units where relevant.
- Display source locations.
- Allow filtering by comparison status.
- Visually distinguish confirmed matches from discrepancies and unresolved cases.
- Display processing warnings and incomplete-extraction indicators.
- Make the meaning of every status clear to the user.

**Suggested table structure:**

| Parameter | TDS Value | KTOC Value | Status | Source |
|---|---|---|---|---|
| Car Width | Extracted value | Extracted value | MATCH / MISMATCH | Sheet/cell and PDF page |
| Door Opening Width | Extracted value | Extracted value | REVIEW_REQUIRED | Source references |
| Shaft Width | Extracted value | Missing | MISSING_IN_KTOC | Source references |

The table above is illustrative. Actual values and parameter coverage will be determined after inspecting the supplied documents.

**Acceptance criteria:**

- Users can identify discrepancies without opening every row individually.
- Every displayed result links back to available source references.
- Incomplete extraction is visible and cannot be mistaken for successful full-document verification.

### FR-08: Report Export

The application must allow users to download a comparison report.

**Requirements:**

- Export the structured comparison results in a practical format, such as Excel or CSV.
- Include parameter identifiers, original labels, original values, normalized values, statuses, and source references.
- Include unresolved cases and extraction warnings.
- Include the comparison timestamp and mapping-rule version.
- Avoid including unnecessary document contents or sensitive information in the report.
- Ensure exported results match the results displayed in the application.

**Acceptance criteria:**

- The exported report preserves the comparison classifications.
- Users can distinguish confirmed results from unresolved findings.
- Export generation failures are reported explicitly.

### FR-09: Temporary File Handling

The application must avoid unnecessary persistence of uploaded documents.

**Requirements:**

- Process documents using temporary storage or memory where practical.
- Delete temporary files after processing or when the session is terminated.
- Avoid storing document contents in application logs.
- Avoid retaining extracted customer specifications beyond the intended comparison session.
- Document the limits of cleanup on crashes or forced termination.
- Apply KONE's approved handling requirements before processing actual confidential documents.

**Acceptance criteria:**

- No database is required for normal comparison execution.
- Temporary files are cleaned up according to the documented lifecycle.
- Logs do not contain full customer documents or unnecessary sensitive values.

### FR-10: Processing Logs and Error Handling

The application must produce structured operational logs.

**Requirements:**

- Log processing start and completion.
- Log file-validation outcomes.
- Log extraction failures and warnings.
- Log mapping and comparison stage outcomes.
- Assign a correlation identifier to each comparison run.
- Record elapsed time for major processing stages.
- Avoid logging full document contents.
- Provide actionable user-facing errors without exposing internal stack traces.

**Acceptance criteria:**

- Each failed processing run can be investigated using its correlation identifier.
- Logs distinguish extraction, mapping, normalization, and comparison failures.
- A technical failure cannot be misrepresented as a compliant result.

> **Branch B & Branch C Requirements Moved to Separate Sections:** All General Arrangement Drawing (`Compare GADs`) project workspace, mapping, red-pen detection, and MS2 gate requirements are specified in **Part II (Branch B: Features `GAD-F1` through `GAD-F10`)**. Future KTOC ↔ AutoCAD verification requirements are documented in **Part III (Future Branch C: `FR-14`)**.

---

## 6. Non-Functional Requirements

### 6.1 Reliability

- Processing stages must fail explicitly.
- Unsupported input must not produce a misleading report.
- The comparison engine must behave deterministically.
- Repeated runs on identical inputs and identical rules must yield identical classifications.

### 6.2 Maintainability

- Separate parsing, mapping, normalization, comparison, reporting, and API logic into independent modules.
- Use explicit TypeScript types for extracted specifications and comparison results.
- Keep business rules out of React components and Express route handlers.
- Maintain automated tests for parsing and comparison logic.
- Version mapping dictionaries and comparison rules.

### 6.3 Performance

The application should provide responsive feedback for normal-sized documents.

Initial performance targets:

- Display upload validation feedback promptly.
- Complete processing of typical supported documents within 10 seconds where practical.
- Handle unusually large or complex files without freezing the interface.
- Enforce file-size and processing limits.

Performance targets must be measured against real document samples before being treated as service guarantees.

### 6.4 Security

- Validate file types, sizes, and readability.
- Treat uploaded files as untrusted input.
- Avoid executing macros, embedded scripts, or arbitrary document content.
- Prevent temporary-file path traversal and unsafe filenames.
- Limit memory and processing resources for malformed or oversized documents.
- Restrict network access and external processing according to organizational policy.
- Do not expose confidential technical specifications through logs, analytics, or external APIs.
- Use only software libraries and deployment environments approved for the intended internal use.

### 6.5 Usability

- The workflow must be understandable without technical training.
- The interface must clearly distinguish confirmed matches from discrepancies and uncertainty.
- Error messages must explain what failed and what the user can do next.
- Users must be able to trace results back to source documents.

---

## 7. Proposed Technical Architecture

The MVP will use a modular monolith. All modules can run within one backend application, with no database or microservice infrastructure.

### 7.1 Logical Processing Pipeline

```text
                  React Frontend
                        |
                        v
                 Express API
                        |
                        v
                Input Validation
                        |
             +----------+----------+
             |                     |
             v                     v
       Excel Parser           PDF Parser
             |                     |
             v                     v
        TDS Extractor         KTOC Extractor
             |                     |
             +----------+----------+
                        |
                        v
             Canonical Mapping Engine
                        |
                        v
              Value Normalization
                        |
                        v
               Comparison Engine
                        |
                        v
              Structured Comparison
                        |
                 +------+------+
                 |             |
                 v             v
             Results UI     Report Export
```

### 7.2 Architectural Principles

- The document parsers must not contain compliance decisions.
- The mapping engine must not silently resolve ambiguous terminology.
- The normalization module must not invent missing units or values.
- The comparison engine must not depend on the frontend.
- The API must return structured results rather than presentation-specific text.
- Report export must use the same structured results displayed by the UI.
- Processing stages must provide enough diagnostic information to investigate failures.

The diagram describes logical modules, not separate deployed services.

---

## 8. Data Model

The MVP will use in-memory data structures and validated TypeScript types.

### 8.1 Extracted Specification

Each extracted specification should contain:

- `canonicalKey`: canonical parameter identifier, if mapping succeeds.
- `sourceLabel`: original label from the source document.
- `rawValue`: original extracted value.
- `normalizedValue`: parsed value, when normalization succeeds.
- `unit`: original or normalized unit, as appropriate.
- `sourceDocument`: `TDS` or `KTOC`.
- `sourceLocation`: worksheet/cell reference or PDF page.
- `mappingMethod`: method used to resolve the label.
- `mappingStatus`: mapping outcome.
- `extractionStatus`: extraction outcome and relevant warnings.

The implementation should use explicit nullable or discriminated types rather than filling unavailable values with arbitrary defaults.

### 8.2 Comparison Result

Each comparison result should contain:

- `canonicalKey`
- `tdsSpecification`
- `ktocSpecification`
- `status`
- `comparisonRule`
- `difference`, where meaningful
- `explanation`
- `sourceReferences`
- `warnings`

The final TypeScript schema will be defined during API design. These fields describe the required concepts, not a finalized wire contract.

### 8.3 Mapping Dictionary

The mapping dictionary should support:

- Canonical parameter identifier.
- Approved aliases.
- Parameter category.
- Expected value type.
- Canonical unit, where applicable.
- Permitted conversion rules.
- Comparison strategy.
- Approved tolerance, if applicable.
- Mapping-rule version.
- Mapping provenance and validation status.

All mappings must be based on verified technical terminology or explicitly approved engineering rules.

---

## 9. API Requirements

The API contract will be finalized in the API Design phase.

The anticipated MVP endpoints are:

| Method | Endpoint | Purpose |
|---|---|---|
| `POST` | `/api/comparisons` | Accept both documents and initiate a comparison |
| `GET` | `/api/comparisons/:id` | Retrieve a comparison result while it remains available in memory |
| `GET` | `/api/comparisons/:id/report` | Export a completed comparison report |
| `GET` | `/api/health` | Check application health |

The comparison identifier may be an ephemeral identifier used to reference a result during the application's active lifetime. It does not imply database persistence.

For the initial implementation, synchronous processing is preferred if representative files can be handled reliably within the request lifecycle. Background jobs, queues, and polling should be added only if actual performance requirements justify them.

API responses must distinguish:

- Invalid input.
- Unsupported document structures.
- Extraction failures.
- Ambiguous mappings.
- Completed comparisons with discrepancies.
- Successful comparisons with unresolved cases.

A completed comparison containing mismatches is a successful processing operation, not an HTTP or application error.

---

## 10. Logging and Observability Requirements

Structured logs should contain operational metadata such as:

- Timestamp.
- Log level.
- Correlation identifier.
- Processing stage.
- Event type.
- Duration.
- File-validation outcome.
- Extraction warnings.
- Mapping and comparison counts.
- Error category.

Example conceptual log event:

```json
{
  "level": "warn",
  "event": "parameter_mapping_ambiguous",
  "correlationId": "example-run-id",
  "stage": "mapping",
  "parameterKey": null,
  "message": "Multiple canonical mappings require review"
}
```

The example contains no customer specification values. Production logs should follow the same data-minimization principle.

The logging design must not treat a successful HTTP response as proof of compliance. Operational success and technical compliance are separate concepts.

---

## 11. Testing Strategy

### 11.1 Unit Testing

Test each module independently:

- Excel value extraction.
- PDF text extraction.
- Label normalization.
- Alias matching.
- Unit conversion.
- Numeric parsing.
- Tolerance comparison.
- Missing-value handling.
- Duplicate detection.
- Result classification.
- Report serialization.

### 11.2 Integration Testing

Verify that:

- Excel extraction produces valid internal specifications.
- PDF extraction produces valid internal specifications.
- Both outputs pass through the same mapping and normalization pipeline.
- The comparison engine produces the expected results.
- The API returns the correct result schema.
- Exported reports match the displayed comparison results.

### 11.3 Regression Testing

Maintain a controlled test corpus containing representative and, where permitted, sanitized documents.

Each test case should define:

- Expected extracted parameters.
- Expected canonical mappings.
- Expected normalized values.
- Expected comparison statuses.
- Expected source references.
- Known extraction limitations.

When a parser or mapping rule changes, regression tests must detect newly introduced incorrect matches and missed discrepancies.

### 11.4 Essential Edge Cases

- A required parameter appears in only one document.
- The same parameter has different labels across documents.
- Values match after unit conversion.
- Values differ beyond the approved tolerance.
- The same parameter occurs multiple times with conflicting values.
- A parameter label maps to multiple possible canonical identifiers.
- A numeric value has an unknown unit.
- The PDF contains scanned pages.
- The Excel workbook has multiple relevant sheets.
- A value is missing or represented by a nonnumeric symbol.
- A document is encrypted, corrupt, or unsupported.
- Extraction returns incomplete results.
- A user uploads the wrong document type.
- Report generation fails after a successful comparison.

### 11.5 Safety-Critical Test Principle

Tests must emphasize false matches, not just overall accuracy.

A system that correctly identifies 99 ordinary parameters but incorrectly approves one important dimensional discrepancy is not necessarily acceptable. Critical parameter classes must have explicit tests and review requirements.

---

## 12. Acceptance Criteria for MVP Release

The MVP is considered ready for controlled evaluation when all of the following conditions are satisfied:

- [ ] The user can upload one valid TDS Excel file and one valid KTOC PDF.
- [ ] Supported parameters are extracted from both documents.
- [ ] Extracted values retain their source references.
- [ ] Approved aliases map to the correct canonical identifiers.
- [ ] Ambiguous mappings are surfaced for review.
- [ ] Supported units are normalized correctly.
- [ ] The comparison engine classifies known matches and mismatches correctly.
- [ ] Missing parameters are identified in the correct direction.
- [ ] Extraction failures are distinguishable from genuinely missing values.
- [ ] The UI displays results and allows filtering by status.
- [ ] The user can export the comparison report.
- [ ] Logs provide enough information to diagnose failures without exposing unnecessary sensitive data.
- [ ] Temporary document data is handled according to the defined retention policy.
- [ ] Unit, integration, and regression tests pass.
- [ ] The agreed acceptance test corpus meets its documented extraction and mapping targets.
- [ ] The tool does not automatically authorize or release an order.

---

## 13. Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| PDF layouts change | Incorrect or incomplete extraction | Template-specific parsing, validation, and regression tests |
| Customer nomenclature is ambiguous | Incorrect parameter mapping | Explicit aliases and review-required classification |
| Units are absent or inconsistent | Invalid comparisons | Unit validation and approved conversion rules |
| Duplicate specifications conflict | Misleading result | Detect duplicates and flag conflicts |
| Extraction silently misses a parameter | False compliance result | Extraction completeness checks and required-parameter validation |
| Scanned PDFs cannot be parsed | Incomplete comparison | Detect scanned pages and establish an approved OCR strategy if needed |
| External processing violates policy | Confidentiality breach | Keep processing local or within an approved environment |
| Mapping rules change over time | Inconsistent results | Version mapping dictionaries and regression-test changes |
| Tolerance rules are incorrectly assumed | Incorrect classification | Obtain approved, parameter-specific comparison requirements |
| Temporary data remains after failure | Confidentiality risk | Explicit cleanup, bounded temporary storage, and operational checks |

---

## 14. Development Phases

### Phase 1: Requirements and Document Analysis

- Obtain representative TDS and KTOC samples.
- Identify workbook sheets, PDF layouts, and extraction patterns.
- Build a verified inventory of supported technical parameters.
- Confirm terminology mappings.
- Identify units, value types, and comparison rules.
- Finalize the PRD and acceptance test cases.

**Deliverable:** Approved PRD and parameter specification inventory.

### Phase 2: API Design

- Define request and response schemas.
- Define comparison status enums.
- Specify validation and error contracts.
- Define report export behavior.
- Define correlation identifiers and result lifetime.

**Deliverable:** API contract and example payloads.

### Phase 3: System Design

- Define module boundaries.
- Select document parsing libraries.
- Design canonical parameter and comparison models.
- Specify the mapping dictionary structure.
- Define temporary file handling and data retention.

**Deliverable:** System design and repository structure.

### Phase 4: Logging and Testing Design

- Define structured log events.
- Define processing failure categories.
- Create test fixtures and expected results.
- Establish regression testing and accuracy measurement.

**Deliverable:** Logging specification and test plan.

### Phase 5: Implementation

Implement in the following order:

1. Project setup and type definitions.
2. Excel extraction.
3. PDF extraction.
4. Canonical parameter mapping.
5. Value normalization.
6. Comparison engine.
7. API endpoints.
8. React upload and results interface.
9. Report export.
10. Logging, cleanup, and error handling.

**Deliverable:** Working end-to-end MVP.

### Phase 6: Validation

- Run the agreed test corpus.
- Measure extraction and mapping accuracy.
- Investigate false matches and missed discrepancies.
- Verify cleanup and logging behavior.
- Conduct controlled review with representative documents.
- Fix critical issues before broader internal evaluation.

**Deliverable:** Tested MVP and validation report.

---

## 15. Definition of Done

A feature is complete only when:

1. Its expected behavior is specified.
2. Its implementation follows the defined module boundaries.
3. Its success and failure paths are handled.
4. Automated tests cover its important cases.
5. Its outputs preserve relevant source traceability.
6. Its logs do not unnecessarily expose confidential information.
7. It does not silently convert uncertain data into a confirmed match.
8. Its behavior is documented where necessary.

The project is complete for MVP purposes when the end-to-end comparison workflow meets the release acceptance criteria and has been validated against the agreed document corpus.

---

## 16. Open Decisions

The following items must be resolved using the actual documents and organizational requirements.

- [ ] Which exact parameters must be compared in the first release?
- [ ] What are the actual customer and KONE labels for each parameter?
- [ ] Are the KTOC PDFs text-based, scanned, or a mixture?
- [ ] Which Excel layouts and worksheet structures must be supported?
- [ ] Which units occur in the source documents?
- [ ] Are tolerances required, and which engineering rules define them?
- [ ] How should conflicting duplicate values be handled?
- [ ] Is OCR required for the initial release?
- [ ] Which local or internally approved software libraries may be used?
- [ ] Should report export support Excel, CSV, or both?
- [ ] What upload size and processing-time limits are appropriate?
- [ ] What document cleanup and retention policy is required?

No unverified technical mapping or engineering tolerance should be promoted into a production rule merely to make the first version appear complete.

---

## 17. Guiding Engineering Principles

1. **Correctness over apparent completeness:** An unresolved parameter is preferable to an incorrect match.
2. **Deterministic comparison:** The same normalized inputs and rules must produce the same result.
3. **Traceability:** Every result should be explainable using source values, mapping rules, and comparison rules.
4. **Separation of concerns:** Parsing, mapping, normalization, comparison, presentation, and logging must remain independent.
5. **Minimal infrastructure:** No external database server or distributed architecture; Branch A remains stateless (`DEC-003`), while Branch B uses lightweight isolated per-project local filesystem workspaces (`DEC-012`).
6. **Human oversight:** The tool assists engineering verification; it does not replace approval authority.
7. **Privacy by design:** Process only what is required and avoid unnecessary document retention.
8. **Test real documents:** The actual TDS and KTOC layouts determine implementation details, not assumptions made during initial planning.

---

**Next engineering artifact (Branch A):** `API_DESIGN.md`

The API design translates Branch A into concrete endpoints, request and response schemas, validation rules, error contracts, and comparison result types.

---

# PART II — BRANCH B: Compare GADs (Supply-Line VariPDM PDF ↔ Customer-Approved PDF)

> **Why Separate:** Branch B (`Compare GADs`) is a fundamentally distinct engineering workflow from Branch A (`TDS ↔ KTOC`). Rather than a stateless one-shot Excel-vs-PDF check, **Compare GADs** operates around **isolated per-project workspaces**, manual upload of **two compiled multi-page PDF packets**, an explicit **human-verified Elevator & Document Mapping Gate** before running the comparison, vector/scan markup hunting, and **Milestone 2 (`MS2` / `MS2D`) material-order impact classification**.

---

## B.1 Branch Overview, Scope & Real-World Document Constraints

### B.1.1 High-Level User Flow (`Compare GADs`)
1. Open KONE Compliance Tool home screen (**"What do you want to do?"**) -> select **Compare GADs**.
2. Land on the **GAD Project Workspace Hub** -> **Create a New Project** (or open an existing project workspace).
3. Inside the project workspace, **manually upload two compiled PDFs**:
   - **File 1:** Supply-Line (SL) compiled GAD PDF downloaded from VariPDM.
   - **File 2:** Customer-Approved compiled GAD PDF containing written changes, red-pen markups, crossed-out specs, or Adobe annotations.
4. System runs **Page Triage & Pre-Processing** (rotates/deskews scans, identifies and separates non-drawing admin pages into a reviewable skipped tray, classifies drawing sheet types, discovers elevators/groups).
5. **Interactive Elevator & Document Mapping Step (Mandatory Gate before Diff):** User sees the discovered elevators, groups, paired SL ↔ Approved sheets/views, `"Similar To"` collapsed rules, and combined/split Floor Chart links—and confirms or adjusts mappings before starting comparison.
6. System runs **Region-Anchored Extraction, Red-Pen Markup Hunting & Fleet Normalization** (preserving per-lift exceptions and page count asymmetries).
7. System outputs the **MS2 Red-Pen Checklist Dashboard** with side-by-side zoomed SL vs. Approved visual crops, floor-chart diff matrix, human verification/sign-off controls, and report export.

### B.1.2 Real-World File Encodings Observed in Reference Projects
Every requirement in Branch B is grounded in actual project packets:
- **VariPDM Supply-Line PDFs** (`VariPDM Document Converter (dwg -> pdf)`, `Producer="Acme CAD Converter"`): Pages often contain only ~7–13 embedded text strings while dimensions, spec tables, and title blocks are drawn as **4,400–27,000+ vector stroke paths** (requiring high-DPI region rendering + local OCR rather than naive `pdf-parse`).
- **AutoCAD Exported PDFs** (`pdfplot16.hdi`): Often embed selectable CAD strings inside `Square` annotations authored as `AutoCAD SHX Text` alongside vector geometry.
- **Digital Adobe Edited PDFs**: Contain native `FreeText`, `Ink`, or markup annotations that can be extracted directly along with their coordinates.
- **Customer-Approved Scanned PDFs** (`PURE_SCAN_NO_TEXT`, e.g., Canon office scanners): `0` searchable text characters, mixed `90°` landscape/portrait rotations, non-drawing pages mixed into the packet, blue/red/magenta pen handwriting, black-ink cross-outs (`"remove"` scratched out + `"To Keep"`), circled values (`1500 BB`, `1800 DD`), highlighter ticks, and contractor stamps/grid bubbles (`X3`/`Y4`, `L&T` seal, `LODHA DMS`).

### B.1.3 Explicit Step A Scope & Exclusions
- **Compiled PDF Rule:** Each upload slot accepts **one compiled multi-page PDF** covering the project/tower/group scope (no batching loose single-sheet files in Step A).
- **Ignore Raw AutoCAD Binaries (`.dwg`):** `.dwg` parsing is excluded from Step A (`DEC-010`).
- **Skip Non-Drawing Administrative Pages:** Emails, cover letters, and Shop Drawing Submittal (`SDS`) forms mixed into approved returns must be automatically separated out of comparison with an inspectable skip tray.
- **No Auto-Drawing on Output PDFs Yet:** Rendering red-pen markup vectors directly onto exported PDF drawings remains excluded until detection accuracy is validated (`DEC-010`).
- **KTOC ↔ GAD Alignment Excluded:** Cross-checking KTOC order forms against AutoCAD drawings belongs to Future Branch C (**Part III**).
- **No Dedicated GPU Hardware Assumed:** All development and Step A validation targets a CPU-only laptop (`16 GB` RAM, `~3–4 GB` free headroom) with ₹0 software licensing cost.

---

## B.2 Feature-by-Feature & Sub-Step Breakdown (`GAD-F1` to `GAD-F10`)

Each feature below is structured as small, independently buildable and testable increments to prevent scope creep and AI hallucinations during implementation.

---

### Feature GAD-F1: Top-Level Platform Home ("What Do You Want To Do?")

**Goal:** Introduce a clean two-path decision hub above the existing TDS–KTOC app so engineers explicitly select their workflow.

- **Sub-step `GAD-F1.1` — Mode Selector Landing Route (`/`)**
  - Replace direct TDS+KTOC intake at `/` with a focused, low-clutter launcher titled *"What do you want to do?"*.
  - Present two clear action cards in plain engineering language (zero developer jargon or internal security/hash text):
    1. **Compare GADs** — Compare compiled Supply-Line VariPDM PDF against Customer-Approved red-pen PDF inside a Project Workspace (`MS2` / Red-Pen Checklist).
    2. **Compare KTOC Document with TDS** — Compare Customer Excel TDS workbook against KONE KTOC PDF.
  - Route **Compare GADs** -> `/gads` and **Compare KTOC Document with TDS** -> `/ktoc-tds`.

- **Sub-step `GAD-F1.2` — Shared Minimal Shell & Navigation**
  - Preserve KONE branding, visual design language, crisp contrast, and non-distorted logo header across `/`, `/ktoc-tds`, and `/gads`.
  - Provide a clean breadcrumb / **"Switch Mode"** back link in the header so engineers can return to *"What do you want to do?"* cleanly.

- **Sub-step `GAD-F1.3` — Branch A Regression Verification**
  - Ensure all existing TDS ↔ KTOC APIs (`POST /api/v1/compliance/compare`), Excel/PDF parsers, and Results Dashboard behavior at `/ktoc-tds` operate identically to baseline with zero regressions.

- **Acceptance Criteria:**
  - Opening the app shows both workflow choices cleanly above the fold.
  - Clicking **Compare KTOC Document with TDS** runs a full TDS↔KTOC comparison unchanged.
  - Clicking **Compare GADs** opens an isolated GAD Project Hub without loading TDS/KTOC UI state.

---

### Feature GAD-F2: Individual GAD Project Workspaces (Create, List, Isolate, Delete)

**Goal:** Give every building/contract order its own persistent local workspace so uploaded PDFs, elevator mappings, crops, and MS2 decisions stay organized per project without requiring a database server.

- **Sub-step `GAD-F2.1` — Local Project Workspace Storage Engine**
  - Store workspaces on local disk under a strictly gitignored directory (e.g., `backend/workspaces/<projectId>/`) containing:
    - `workspace.json` (project metadata, upload inventory, page triage states, status, timestamps)
    - `files/` (`sl.pdf`, `approved.pdf` stored under fixed safe filenames)
    - `pages/` (cached normalized preview thumbnails & page orientation metadata)
    - `mapping.json` (confirmed elevator & document map)
    - `crops/` & `results.json` (cropped evidence PNGs, findings, and engineer sign-off state)
  - Enforce strict `projectId` validation and path-traversal guards (`SECURITY.md`).

- **Sub-step `GAD-F2.2` — Project Workspace CRUD APIs**
  - `GET /api/v1/gads/projects` — List all workspaces with summary metadata and current workflow stage (`CREATED`, `FILES_UPLOADED`, `TRIAGED`, `MAPPED`, `COMPARED`).
  - `POST /api/v1/gads/projects` — Create a new workspace (`projectName`, optional `towerOrScope`, `referenceNo`).
  - `GET /api/v1/gads/projects/:projectId` — Fetch full workspace state.
  - `DELETE /api/v1/gads/projects/:projectId` — Recursively clean up the workspace folder from disk.

- **Sub-step `GAD-F2.3` — GAD Project Hub UI (`/gads`)**
  - Display list of existing project workspaces, creation form/modal, stage indicator badge, MS2 summary pill (once compared), *"Open Workspace"* action, and confirmation-guarded *"Delete"* action.

- **Acceptance Criteria:**
  - Two distinct projects (e.g., *Project Alpha* and *Project Beta*) remain 100% isolated on disk and in the UI.
  - Refreshing the browser preserves the active project state cleanly.
  - Workspace files remain completely untracked by Git.

---

### Feature GAD-F3: Manual Dual Compiled PDF Upload (Inside a Project Workspace)

**Goal:** Allow an engineer inside a project workspace to manually upload and validate the two compiled PDF packets.

- **Sub-step `GAD-F3.1` — Dual Compiled PDF Upload Endpoints**
  - Add workspace upload endpoint (`POST /api/v1/gads/projects/:projectId/files`) accepting two explicit slots (`slPdf` and `approvedPdf`, uploaded together or individually/replaced cleanly).
  - Validate `%PDF-` magic bytes, non-zero byte length, readable page tree, non-encrypted state (or return actionable password-locked PDF error), and configurable max upload size.

- **Sub-step `GAD-F3.2` — Initial PDF Technical Inventory**
  - Read total page count, page sizes/orientations, producer metadata (e.g., `Acme CAD Converter` / VariPDM, `pdfplot16.hdi` AutoCAD, scanner producer), presence of native text vs `AutoCAD SHX Text` vs digital Adobe annotations vs pure raster scan.
  - Generate lightweight low-res page thumbnails asynchronously/batched so the UI displays page strips smoothly without spiking laptop RAM.

- **Sub-step `GAD-F3.3` — Project Upload Stage UI**
  - Show clear two-column upload cards inside the project workspace (**1. Supply-Line Compiled PDF (VariPDM)** vs. **2. Customer-Approved Compiled PDF**), displaying filename, total pages, file size, replace button, and **"Analyze & Map Pages"** action button.
  - Prevent advancing to triage/mapping until both valid PDFs are present.

- **Acceptance Criteria:**
  - Rejects non-PDF files (including renamed `.dwg`/`.xlsx`/images), 0-byte files, and corrupt/encrypted PDFs with plain-English errors.
  - Replacing either PDF inside a project automatically invalidates stale downstream mapping/comparison state inside that project.

---

### Feature GAD-F4: Page Pre-Processing, Orientation Fix & Admin-Page Filtering

**Goal:** Automatically straighten crooked/rotated scans and remove non-drawing administrative pages (Step A exclusion) before elevator discovery and matching run.

- **Sub-step `GAD-F4.1` — Scan Rotation & Skew Normalization**
  - For scanned (`PURE_SCAN_NO_TEXT`) pages in the Customer-Approved PDF, detect coarse rotation (`0°`, `90°`, `180°`, `270°` — catching sideways scans like `SDS` sheets or sideways title blocks) and fine scanner skew angle via OpenCV.
  - Store `normalizedRotationDeg` and `skewDeg` per page in `workspace.json` without mutating the uploaded PDF binary.

- **Sub-step `GAD-F4.2` — Non-Drawing Admin Page Classifier**
  - Classify each page in both PDFs into `CAD_DRAWING`, `ADMIN_NON_DRAWING` (e.g., scanned emails, cover letters, Shop Drawing Submittal `SDS` cover forms, blank/divider pages), or `FINISHES_OR_SUPPLEMENTAL` (e.g., visual interior/finish spec slides or standalone `M-` mechanical sheets) using title-block frame detection, CAD line-density metrics, aspect ratio, and header keywords.
  - Mark `ADMIN_NON_DRAWING` pages `skipped = true` by default so they never participate in drawing diffing.

- **Sub-step `GAD-F4.3` — Skipped Admin Pages Review Tray (Manual Override)**
  - Surface a clean **"Skipped Admin / Non-Drawing Pages (X)"** drawer inside the workspace showing thumbnails + detected skip reason.
  - Allow the engineer to override (`"Include as Drawing"` or `"Skip Page"`) before locking the document map.

- **Acceptance Criteria:**
  - `90°` rotated drawing pages render upright during downstream cropping and UI inspection.
  - Cover emails and `SDS` submittal pages are excluded automatically without breaking sheet alignment, while remaining visible for human override.

---

### Feature GAD-F5: Dynamic Sheet Classification & Elevator / Group Discovery

**Goal:** Inspect every active drawing page across both packets to determine what sheet it is, which elevators it belongs to, and whether any `"Similar To"` collapsing rules exist.

- **Sub-step `GAD-F5.1` — Hybrid VariPDM + AutoCAD + Scan Header Reader**
  - Extract page title block, top sheet header, and annotation streams using:
    - Embedded PDF text + `AutoCAD SHX Text` / Adobe `FreeText` annotations where available.
    - High-DPI title-block & caption cropping + local `RapidOCR` when VariPDM stroke paths (`4,400–27,000+` paths) or `PURE_SCAN_NO_TEXT` raster scans hide selectable strings.

- **Sub-step `GAD-F5.2` — Sheet Type & Group Metadata Extraction**
  - Tag every active page with:
    - `sheetCategory`: `G_SHEET`, `I_SHEET`, `LAYOUT_A_SHEET`, `LAYOUT_B_SHEET`, `FLOOR_CHART`, or `UNKNOWN_NEEDS_REVIEW`.
    - `sheetCode`: e.g., `G-1`, `A-1`, `B-2`, `I-1`, `Page X of Y`.
    - `towerOrGroupTag`: dynamically discovered (e.g., `Tower 3`, `PE1–PE6`, `FE01`, `TE1–TE6`, `GL5–GL8`, `A1–A4` — zero hardcoded lift prefixes).
    - `elevatorIdsCovered`: explicit list of lift IDs named on that sheet.
    - `revisionTag`: sheet revision marker if readable.

- **Sub-step `GAD-F5.3` — `"Similar To"` & Per-Lift Exception Caption Parser**
  - Parse group/equivalence captions such as `"TE1 to TE6 all elevators have this same view"`, `"PL02 is Similar Elevator OF PL01"`, `"Same as PE1"`, or `"MIRROR"`.
  - Detect inline exception phrases (e.g., `"Fireman Switch keep on TB-G2 only"`, `"PE04 different capacity"`), marking affected pages with exception flags for the Mapping Gate.

- **Acceptance Criteria:**
  - Works without hardcoded elevator prefixes (`C-`, `PE`, `TE`, `GL`, etc.).
  - Distinguishes `G-1`, `I-1`, `A-n`, `B-n`, and `FLOOR_CHART` pages dynamically on both VariPDM vector PDFs and customer-scanned PDFs.

---

### Feature GAD-F6: Interactive Elevator & Document Mapping Gate (Pre-Comparison Verification)

**Goal:** Explicitly show the engineer how elevators, views, and sheets from SL and Approved PDFs align—including unequal pages, `"Similar To"` expansions, and combined/split Floor Charts—and require confirmation before comparison starts.

- **Sub-step `GAD-F6.1` — Dynamic Alignment Proposal Engine**
  - Match SL pages ↔ Approved pages using `(Tower/Group, Sheet Category/Code, Lift IDs)` instead of page index.
  - Generate three structured alignment views:
    1. **Elevator Inventory Matrix:** Every elevator discovered in SL vs. Approved (`Matched`, `SL Only`, `Approved Only`).
    2. **Sheet-to-Sheet / View-to-View Pairing Table:** Proposed SL page(s) ↔ Approved page(s), including **1-to-Many `"Similar To"` links** (e.g., 1 Approved collapsed sheet mapped to 6 SL per-elevator views) and **Combined ↔ Split Floor Chart** links (1 combined schedule mapped to N per-lift floor chart pages).
    3. **Unmatched Sheet Alerts:** Any SL page lacking an Approved match (or extra Approved sheet lacking an SL baseline) highlighted explicitly (`DEC-011`).

- **Sub-step `GAD-F6.2` — Interactive Mapping Workbench UI**
  - Inside the Project Workspace (after upload & triage, *before* comparison), render the **Elevator & Document Mapping Screen**:
    - Left-to-right visual thumbnails of proposed SL ↔ Approved page pairs.
    - Editable controls to reassign a page to a different elevator/sheet, apply/clear `"Similar To"` inheritance (`TE1–TE6` / `"MIRROR"`), link combined vs. split floor chart pages, or mark an extra/missing page as intentionally omitted vs. MS2 blocker.
    - Clear primary CTA: **"Confirm Mapping & Start Comparison"**.

- **Sub-step `GAD-F6.3` — Lock & Persist `mapping.json`**
  - Save the user-confirmed mapping into the project workspace (`mapping.json`) so the comparison engine executes strictly on verified relationships (eliminating AI mapping guesses).

- **Acceptance Criteria:**
  - Handles unequal page counts cleanly (e.g., 5-page SL vs 7-page Approved, or 25-page SL vs 16-page Approved).
  - User can resolve or confirm every unmapped/collapsed sheet visually before running the diff.

---

### Feature GAD-F7: Structured Drawing Spec & Floor-Chart Extraction (SL + Approved)

**Goal:** Extract deterministic numerical parameters, hardware codes, and landing schedules from both packets cleanly per mapped page/view.

- **Sub-step `GAD-F7.1` — Region-Anchored CAD Table & Dimension Extractor**
  - On `G-SHEET`, `LAYOUT_A_SHEET`, `LAYOUT_B_SHEET`, and `I-SHEET`:
    - Locate Specification Tables, Clearances boxes (`SH`, `PH`, `CH`), Car/Shaft plan callouts (`WW`, `WD`, `BB`, `DD`, `LL`, `HH`), Door/Wall Finishes, False Ceiling, Handrail codes (e.g., `H64R`), Coping/Fireman Switch notes, COP/LOP/DOP callouts, and Equipment Headers (`PE04` exceptions).
    - Crop cells cleanly and extract via `AutoCAD SHX Text` / vector crop `RapidOCR` (SL) + Adobe annotations / crop OCR (Approved).

- **Sub-step `GAD-F7.2` — Combined & Split Floor-Chart Matrix Parser**
  - Detect tabular floor-stop grids whether single combined (`1 chart/page` covering `PE1–PE6`) or multi-chart split (`3 charts/page` or separate pages per elevator).
  - Normalize into unified per-lift records:
    - Lift ID, Total Stops,
    - Per-floor Stop Number, Floor Marking (`0` vs `G`, skipped floors `0,1~26,28~43`), Served Sides (`A` / `C`), Floor-to-Floor Slab Distance (`mm`), Cumulative Travel / Level (`mm`),
    - Landing Call/Indicator Assignments (`LCS`, `HLI`, `FRD`, `DOP`).

- **Sub-step `GAD-F7.3` — Digital Adobe Annotation Extractor**
  - When the Approved PDF contains digital PDF annotations (`FreeText`, `Ink`, `Square`, `Highlight`, `StrikeOut`), extract author, timestamp, annotation rectangle `(x, y, w, h)`, text comment, and nearest underlying CAD label anchor.

- **Acceptance Criteria:**
  - Accurately parses VariPDM stroke-path tables without relying on absent selectable PDF text layers.
  - Produces identical normalized `FloorChartMatrix` shapes regardless of whether source PDFs use combined or split floor charts.

---

### Feature GAD-F8: Scanned Red-Pen Markup Hunting & Pluggable `VisionReader`

**Goal:** Reliably find every handwritten comment, circle, cross-out, or redline on scanned Customer-Approved drawings while ignoring stamps/grids, capture zoomed proof crops, and read edits accurately within laptop constraints.

- **Sub-step `GAD-F8.1` — Non-Comment Stamp & Grid Noise Filter**
  - Detect and mask static engineering grid axis bubbles (`X3`, `Y4`), border frames, and known approval/DMS stamps (`L&T` circular stamps, `LODHA DMS`, revision date stamps) so they do not flood results as false red-pen findings.

- **Sub-step `GAD-F8.2` — Dual Ink + Cross-Out Change Detector**
  - **Color Ink Mask (OpenCV HSV):** Detect blue, red, and magenta pen annotations, bubbles, clouds, arrows, and highlighter ticks.
  - **Region-Anchored Structural Diff:** Align each mapped view locally (per `DOMAIN_RULES` §13.4 — tolerating shifted/resized views or altered abbreviation boxes) against its SL counterpart to catch black-pen additions and scratched-out text (`"remove"` crossed out + `"To Keep"` handwritten beside it).

- **Sub-step `GAD-F8.3` — Context-Padded Visual Evidence Cropping**
  - Merge overlapping ink/diff contours into discrete semantic change regions and export padded PNG crops (capturing both the handwritten markup and adjacent printed CAD context anchor, e.g., `BB` / `DD` / `FIREMAN'S LIFT SWITCH`) into the project's `crops/` folder, alongside matching SL reference crops.

- **Sub-step `GAD-F8.4` — Modular `VisionReader` Interface (CPU OCR + Opt-In POC Adapter)**
  - Run local CPU `RapidOCR` first on clean/printed text regions (`₹0`, offline).
  - Route messy handwriting, crossed-out overrides, arrows, and cross-sheet pointer text through an abstract `VisionReader` interface:
    - **Default Mode (`OFFLINE_STRICT=true` per `DEC-009`):** Local OCR / local `127.0.0.1` open-source VLM if workstation hardware supports it cleanly (`~6–8 GB` free RAM).
    - **POC Developer Test Adapter (`DEC-013`):** Optional explicitly toggled free-tier Vision API adapter strictly for redacted/cropped non-identifying POC test patches on CPU-only development laptops (`Ryzen 5`, `~3.7 GB` free RAM), storing no client headers/project names in API payloads.
  - **Fail-Loudly Rule (`DEC-011`):** Whenever handwriting cannot be verified confidently (low OCR confidence or offline VLM unavailable), **never silently pass**—emit `REQUIRES_ENGINEERING_REVIEW` with the high-res crop attached.

- **Acceptance Criteria:**
  - Captures colored ink notes, highlighter ticks, circled values, and black-ink cross-outs (`"remove"` -> `"To Keep"`) cleanly.
  - Attaches readable SL + Approved crop image pairs for 100% of detected markups.

---

### Feature GAD-F9: Fleet Normalization, Deterministic Diff & MS2 Gate Engine

**Goal:** Turn extracted SL data, Approved data, Floor Charts, and detected Red-Pen crops into an exhaustive, elevator-by-elevator discrepancy list with deterministic MS2 release classification.

- **Sub-step `GAD-F9.1` — Virtual Fleet Hydration & Per-Lift Exceptions**
  - Expand verified `"Similar To"` / group sheets (`TE1–TE6`, `PL02 similar to PL01`, `MIRROR`) into individual virtual per-elevator baselines/approved models.
  - Overlay explicit per-elevator overrides (e.g., `Fireman Switch keep` on one car vs `remove` on three others; different rated capacity on `PE04`) so overrides win cleanly over group defaults.

- **Sub-step `GAD-F9.2` — Three-Layer Deterministic Diff Engine**
  - **Layer 1 (Spec & Clearance Diff):** Compare numeric/coded parameters (`SH`, `PH`, `CH`, `WW/WD`, `BB/DD`, `LL/HH`, capacity, speed, doors, finishes, fixtures) with explicit unit normalization.
  - **Layer 2 (Floor-Chart Matrix Diff):** Diff every stop/floor per elevator (stop count, `0 -> G` renames, skipped floor sequences `0,1~26,28~43`, slab heights `mm`, served sides, `LCS/HLI/FRD/DOP`).
  - **Layer 3 (Markup & Missing Sheet Findings):** Attach every verified Adobe annotation, ink/cross-out red-pen crop, cross-sheet pointer note (`"Comments as per Tower A"`, `"Refer comments on sheet 6 of 16"`), and unmatched mapped sheet.

- **Sub-step `GAD-F9.3` — Deterministic MS2 Gate Rule Engine**
  - Classify every finding strictly per `DOMAIN_RULES.md` Section 14 (`DEC-010`, `DEC-011`):
    - **`SUPPLY_LINE_IMPACT` (Blocks MS2 / `MS2D`)** — structural shaft/car dimensions (`SH`, `PH`, `CH`, `WW`, `WD`, `BB`, `DD`), stops/floor heights, rated speed/load, car/door finishes, ceiling, handrail, COP/LOP/DOP models, Fireman Switch add/keep/remove.
    - **`LOCAL_CONSTRUCTION_ONLY` (Does Not Block MS2)** — site execution notes or left/right positioning changes with identical factory hardware/BOM.
    - **`REQUIRES_ENGINEERING_REVIEW` (Blocks MS2 Until Human Sign-Off)** — low-confidence handwriting, ambiguous arrow/cross-out, unresolved cross-sheet note, unmapped hardware code, or unmatched SL page.

- **Acceptance Criteria:**
  - Identical inputs + identical `mapping.json` produce identical JSON discrepancy & MS2 verdicts every run.
  - Zero findings with unreadable ink or unmatched SL sheets can ever auto-classify as `LOCAL_CONSTRUCTION_ONLY`.

---

### Feature GAD-F10: MS2 Red-Pen Review Dashboard, Sign-Off & Export

**Goal:** Give engineers a single visual workspace screen to verify every finding side-by-side, record sign-offs inside the project, and export the final Red-Pen Checklist.

- **Sub-step `GAD-F10.1` — MS2 Readiness Summary Banner**
  - Top banner displaying explicit release verdict: **`MS2 BLOCKED (X Supply-Line Impacts, Y Review Required)`** vs **`READY FOR MS2 (Local Notes Only)`** plus skipped-admin-page count and `"Similar To"` expansion notice.

- **Sub-step `GAD-F10.2` — Per-Group & Per-Elevator Filter Controls**
  - Filter findings by Impact Category (`SUPPLY_LINE_IMPACT`, `LOCAL_CONSTRUCTION_ONLY`, `REQUIRES_ENGINEERING_REVIEW`), Sheet Type (`G-SHEET`, `I-SHEET`, `LAYOUT_A_B`, `FLOOR_CHART`), Sign-Off State, or individual Lift ID (`PE01`…`PE06`, `FE01`, etc.).

- **Sub-step `GAD-F10.3` — Side-by-Side Visual Crop Proof Cards**
  - Each card shows:
    - Sheet & Page traceability (`SL Page` vs `Approved Page`, affected Lift IDs).
    - **Left Image:** Zoomed SL reference region.
    - **Right Image:** Zoomed Approved red-pen crop (click-to-enlarge modal for inspection).
    - Extracted SL Value vs Approved/Markup Text, MS2 tag, and classification rationale.

- **Sub-step `GAD-F10.4` — Interactive Floor-Chart Diff Matrix View**
  - Dedicated tab rendering unified vs. per-lift floor stops with color-highlighted differences (floor marks, slab heights `mm`, served sides, skipped floors, landing devices).

- **Sub-step `GAD-F10.5` — Persistent Engineer Sign-Off & Checklist Export**
  - Inside each finding card, allow the engineer to confirm/adjust classification (`Confirm Supply-Line Impact`, `Confirm Local Construction Only`, `Flag for Customer Clarification`) with comment + timestamp saved to `results.json` in the project workspace.
  - Export complete **Red-Pen & MS2 Checklist** (CSV / Excel workbook) containing all findings, affected elevators, MS2 classifications, engineer review notes, skipped admin pages list, and `"Similar To"` audit notes.

- **Acceptance Criteria:**
  - Exported CSV/Excel matches reviewed UI state 100%, including engineer overrides.
  - An engineer can trace every single discrepancy directly to zoomed SL & Approved page crops without reopening multi-page PDFs manually.

---

## B.3 Corner-Case Verification Matrix (Mandatory Test Coverage for Branch B)

| Corner Case | Observed Real Pattern | Required System Behavior |
|---|---|---|
| **VariPDM Vector Strokes** | `Acme CAD Converter` PDFs have `~7–13` text items & `4,400–27,000+` stroke paths/page | Render targeted regions at high DPI + local `RapidOCR`; check `AutoCAD SHX Text` if `pdfplot16.hdi` |
| **Pure Raster Scans & Rotations** | `0` selectable text + `90°` rotated `SDS` / sideways sheets | Auto-rotate/deskew via OpenCV; never skip silently |
| **Admin Pages Mixed In** | Email printouts (`4561_001.pdf`), `SDS` submittal cover sheets | Exclude cleanly into *"Skipped Admin Pages"* drawer with manual override |
| **Unequal Page Counts** | More or fewer pages in Approved vs SL (e.g. 5p vs 7p, 25p vs 16p) | Pair via verified Mapping Gate (`Tower + Sheet + Lift`), flag missing SL pages as `REQUIRES_ENGINEERING_REVIEW` |
| **`"Similar To"` / Collapsed Views** | `"TE1 to TE6 all elevators have this same view"`, `"PL02 Similar OF PL01"`, `"MIRROR"` | Expand across virtual fleet in `GAD-F9` with Mapping Gate confirmation |
| **Group Exceptions** | `Fireman Switch keep` on 1 lift vs `remove` on 3; `PE04` different capacity in `PE1–PE6` | Per-lift notes/tables override group defaults |
| **Combined vs. Split Floor Charts** | `1 chart/page` vs `3 charts/page` vs 1 lift/page; `0 -> G`; `0,1~26,28~43` | Normalize both into unified `FloorChartMatrix[liftId][floor]` before diffing |
| **Black-Ink Cross-Outs & Shifted Views** | `"remove"` scratched out + `"To Keep"`; views shifted horizontally | Region-anchored alignment diff + context-padded crops (not whole-page pixel diff) |
| **Grid Bubbles & Approval Stamps** | `X3`/`Y4` axis bubbles, `L&T` circular seal, `LODHA DMS` stamp | Mask static frame/stamp shapes before counting red-pen findings |
| **Cross-Sheet Pointer Notes** | `"Comments as per Tower A"`, `"Refer comments on sheet 6 of 16"` | Flag explicitly under `REQUIRES_ENGINEERING_REVIEW` linked to referenced sheet |

---

## B.4 Incremental Implementation Sequence (Build One Feature & Sub-Step at a Time)

To eliminate AI hallucinations and verify accuracy step-by-step on real reference fixtures before moving forward:

1. **Step B1 (`GAD-F1` + `GAD-F2`):** Build Top-Level Mode Selector (`Compare GADs` vs `Compare KTOC Document with TDS`) + Local GAD Project Workspace Hub (`Create / List / Open / Delete`).
2. **Step B2 (`GAD-F3` + `GAD-F4`):** Build Dual Compiled PDF Upload inside a project + lightweight Python worker (`PyMuPDF + OpenCV`) for validation, thumbnails, rotation fix, and Admin Page Skip Tray.
3. **Step B3 (`GAD-F5` + `GAD-F6`):** Build VariPDM/Scan Header & Sheet Classifier + Interactive Elevator & Document Mapping Gate UI (`Confirm Mapping & Start Comparison`).
4. **Step B4 (`GAD-F7`):** Build Deterministic Spec Table & Unified Combined/Split Floor-Chart Extractor (`RapidOCR` + SHX/vector crops) validated against real SL sheets.
5. **Step B5 (`GAD-F8`):** Build OpenCV Color Ink + Region-Anchored Cross-Out Detector, Noise Masker (`X3/Y4` grids & seals), Context Cropping, and Modular `VisionReader`.
6. **Step B6 (`GAD-F9` + `GAD-F10`):** Build `"Similar To"` Fleet Normalizer, MS2 Impact Classifier, Side-by-Side Crop Review Dashboard, Human Sign-Off, and Checklist Export.

---

## B.5 Branch B Open Decisions & Verification Checklist

- [x] Representative project PDF corpus acquired and audited (VariPDM vector exports, AutoCAD `pdfplot16.hdi` exports, `PURE_SCAN_NO_TEXT` returns, rotated `SDS` / email cover sheets, `"Similar To"` collapsed views, and combined/split Floor Charts).
- [ ] Confirm approved KONE MS2 impact rule matrix with engineering (which component/note categories trigger `SUPPLY_LINE_IMPACT` vs. `LOCAL_CONSTRUCTION_ONLY`).
- [ ] Benchmark local CPU `RapidOCR` accuracy on VariPDM vector tables and cropped scan patches (`Ryzen 5 7520U`, `~3.7 GB` free RAM).
- [ ] Evaluate bounded POC Vision API accuracy on anonymized/header-stripped handwriting crops (`DEC-013`) vs. local GPU VLM requirements once POC demonstrates value.

---

# PART III — FUTURE BRANCH C: KTOC Order Form ↔ Supply-Line AutoCAD Drawings

> **Note:** Deferred until **Branch B (`Compare GADs`) Step A** is complete and validated. Once ready, this branch will align agreed KTOC Order Form specs dynamically against system-generated Supply-Line AutoCAD PDFs (`FR-14` below).

### FR-14: KTOC ↔ Supply-Line AutoCAD Drawing Compliance (Planned)
- Parse CAD nomenclature (`SH`, `PH`, `CH`, `BB`, `DD`, `WW`, `WD`, `LL`, `HH`, front wall, false ceiling, handrail codes, finishes) and floor charts from VariPDM / AutoCAD group PDFs.
- Compare drawing specifications deterministically against agreed KTOC parameters using dynamic group/elevator discovery.
- Surface code-standard differences (such as IS vs. EN passenger calculations) as explicit review items unless an approved equivalence rule is enabled.
