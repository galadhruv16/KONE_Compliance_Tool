import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  GadComparisonFinding,
  GadDocumentSlotMetadata,
  GadElevatorComparisonTable,
  GadEngineerSignOff,
  GadExtractionSummary,
  GadProjectComparisonResult,
  GadProjectExtractionData,
  GadProjectMapping,
  GadProjectRedlineData,
  GadProjectWorkspace,
  GadRedlineSummary,
  GadRowVerificationOverride,
  GadRowVerifyDecision,
} from '../../../types/gad.js';
import { buildProjectActionSummary } from '../comparison/actionSummaryBuilder.js';
import { recomputeTableCounts } from '../comparison/elevatorTableBuilder.js';
import {
  computeVerdictFromFindings,
  runDeterministicComparison,
} from '../comparisonEngine.service.js';
import { PdfValidationError } from '../pdfInventory.service.js';
import { RedlineHunterWorker } from '../redlineHunt.service.js';
import {
  SpecExtractionPageInput,
  SpecExtractionWorker,
} from '../specExtraction.service.js';
import { VisionReader } from '../visionReader.service.js';
import { ProjectNotFoundError } from './errors.js';
import { WorkspaceFilesystem } from './filesystem.js';
import { GadProgressTracker, mapRangePercent } from './progressTracker.js';
import { buildRedlineHuntPairs, deduplicateRedlineCandidates } from './redlineDedup.js';
import { countExtractionStats } from './summaries.js';

export function buildExtractionPageInputs(
  slotMeta: GadDocumentSlotMetadata,
  pageNumbers: number[],
  pairLiftLookup: Map<number, string[]>
): SpecExtractionPageInput[] {
  const discoveryMap = new Map((slotMeta.discovery ?? []).map((d) => [d.pageNumber, d]));
  const triageMap = new Map((slotMeta.triage ?? []).map((t) => [t.pageNumber, t]));

  return pageNumbers.map((pageNumber) => {
    const disc = discoveryMap.get(pageNumber);
    const tri = triageMap.get(pageNumber);
    const explicitLifts = disc?.elevatorIds ?? [];
    const mergedLifts =
      explicitLifts.length > 0 ? explicitLifts : pairLiftLookup.get(pageNumber) ?? [];
    return {
      pageNumber,
      sheetCategory: disc?.sheetCategory ?? 'UNKNOWN_NEEDS_REVIEW',
      sheetCode: disc?.sheetCode ?? null,
      subViews: disc?.subViews ?? [],
      rotationDeg: tri?.effectiveRotationDeg ?? 0,
      skewDeg: tri?.skewDeg ?? 0,
      elevatorIds: mergedLifts,
    };
  });
}

export async function runSpecExtractionStage(
  fsOps: WorkspaceFilesystem,
  getProject: (projectId: string) => Promise<GadProjectWorkspace | null>,
  getProjectMapping: (projectId: string) => Promise<GadProjectMapping | null>,
  getProjectExtraction: (projectId: string) => Promise<GadProjectExtractionData | null>,
  projectId: string,
  specWorker: SpecExtractionWorker,
  progressOpts?: {
    tracker: GadProgressTracker;
    startPct?: number;
    endPct?: number;
    manageLifecycle?: boolean;
  }
): Promise<{
  project: GadProjectWorkspace;
  extraction: GadProjectExtractionData;
}> {
  const tracker = progressOpts?.tracker;
  const startPct = progressOpts?.startPct ?? 5;
  const endPct = progressOpts?.endPct ?? 85;
  const manageLifecycle = progressOpts?.manageLifecycle ?? true;
  const projectDir = fsOps.resolveProjectDir(projectId);
  const workspace = await getProject(projectId);
  if (!workspace) {
    throw new ProjectNotFoundError();
  }

  const slFile = workspace.files.slPdf;
  const appFile = workspace.files.approvedPdf;
  if (!slFile || !appFile) {
    throw new PdfValidationError(
      'MISSING_PDF_FILES',
      'Both Supply-Line and Customer-Approved PDFs are required for structured extraction.',
      400
    );
  }

  const mapping = await getProjectMapping(projectId);
  if (!mapping || !mapping.locked) {
    throw new PdfValidationError(
      'MAPPING_NOT_LOCKED',
      'Confirm and lock the Elevator & Sheet Mapping Gate before extracting specs and floor charts.',
      400
    );
  }

  const slPageSet = new Set<number>();
  const appPageSet = new Set<number>();
  const slLiftMap = new Map<number, string[]>();
  const appLiftMap = new Map<number, string[]>();

  for (const pair of mapping.sheetPairs) {
    if (pair.resolutionStatus === 'INTENTIONALLY_OMITTED') {
      continue;
    }
    for (const p of pair.slPageNumbers) {
      slPageSet.add(p);
      slLiftMap.set(
        p,
        Array.from(new Set([...(slLiftMap.get(p) ?? []), ...pair.coveredElevators]))
      );
    }
    for (const p of pair.approvedPageNumbers) {
      appPageSet.add(p);
      appLiftMap.set(
        p,
        Array.from(new Set([...(appLiftMap.get(p) ?? []), ...pair.coveredElevators]))
      );
    }
  }

  const slNumbers = Array.from(slPageSet).sort((a, b) => a - b);
  const appNumbers = Array.from(appPageSet).sort((a, b) => a - b);

  const filesDir = path.join(projectDir, 'files');
  if (tracker && manageLifecycle) {
    tracker.start(
      projectId,
      'EXTRACT_AND_COMPARE',
      Math.max(1, slNumbers.length + appNumbers.length),
      'Starting structured CAD spec & dimension extraction...',
      'EXTRACT_SL_PAGE'
    );
  }
  try {
    const extracted = await specWorker.extractSpecs(
      {
        slPdfPath: path.join(filesDir, slFile.storedFilename),
        approvedPdfPath: path.join(filesDir, appFile.storedFilename),
        slPages: buildExtractionPageInputs(slFile, slNumbers, slLiftMap),
        approvedPages: buildExtractionPageInputs(appFile, appNumbers, appLiftMap),
      },
      (evt) => {
        tracker?.update(projectId, {
          phase: evt.phase,
          percent: mapRangePercent(evt.current, evt.total, startPct, endPct),
          current: evt.current,
          total: evt.total,
          message: evt.message,
          pageNumber: evt.pageNumber,
          sheetCode: evt.sheetCode,
        });
      }
    );

    const existing = await getProjectExtraction(projectId);
    const now = new Date().toISOString();

    const slStats = countExtractionStats(extracted.slPages);
    const appStats = countExtractionStats(extracted.approvedPages);
    const summary: GadExtractionSummary = {
      extractedAt: now,
      mappingVersion: mapping.version,
      slPagesExtracted: extracted.slPages.length,
      approvedPagesExtracted: extracted.approvedPages.length,
      specParamCount: slStats.specParams + appStats.specParams,
      dimensionCalloutCount: slStats.dims + appStats.dims,
      floorChartCount: slStats.charts + appStats.charts,
      digitalAnnotationCount: slStats.annots + appStats.annots,
    };

    const extractionData: GadProjectExtractionData = {
      version: (existing?.version ?? 0) + 1,
      mappingVersion: mapping.version,
      extractedAt: now,
      slPages: extracted.slPages,
      approvedPages: extracted.approvedPages,
      summary,
    };

    await fsOps.writeJsonAtomic(fsOps.getExtractionPath(projectDir), extractionData);
    await Promise.all([
      fs.rm(fsOps.getRedlinesPath(projectDir), { force: true }),
      fs.rm(fsOps.getResultsPath(projectDir), { force: true }),
      fs.rm(path.join(projectDir, 'crops'), { recursive: true, force: true }),
    ]);
    await fs.mkdir(path.join(projectDir, 'crops'), { recursive: true });

    workspace.extractionSummary = summary;
    delete workspace.redlineSummary;
    workspace.stage = 'EXTRACTED';
    workspace.ms2Verdict = 'PENDING';
    workspace.findingCounts = {
      supplyLineImpact: 0,
      localConstructionOnly: 0,
      requiresReview: 0,
    };
    workspace.updatedAt = now;

    await fsOps.writeJsonAtomic(fsOps.getMetadataPath(projectDir), workspace);
    if (tracker && manageLifecycle) {
      tracker.complete(projectId, 'Structured CAD extraction complete.');
    }
    return { project: workspace, extraction: extractionData };
  } catch (err) {
    if (tracker && manageLifecycle) {
      tracker.fail(
        projectId,
        err instanceof PdfValidationError ? err.code : 'SPEC_EXTRACTION_FAILED',
        err instanceof Error ? err.message : 'Structured CAD extraction failed.'
      );
    }
    throw err;
  }
}

export async function runRedlineHuntStage(
  fsOps: WorkspaceFilesystem,
  getProject: (projectId: string) => Promise<GadProjectWorkspace | null>,
  getProjectMapping: (projectId: string) => Promise<GadProjectMapping | null>,
  getProjectExtraction: (projectId: string) => Promise<GadProjectExtractionData | null>,
  getProjectRedlines: (projectId: string) => Promise<GadProjectRedlineData | null>,
  projectId: string,
  huntWorker: RedlineHunterWorker,
  visionReader: VisionReader
): Promise<{
  project: GadProjectWorkspace;
  redlines: GadProjectRedlineData;
}> {
  const projectDir = fsOps.resolveProjectDir(projectId);
  const workspace = await getProject(projectId);
  if (!workspace) {
    throw new ProjectNotFoundError();
  }

  const slFile = workspace.files.slPdf;
  const appFile = workspace.files.approvedPdf;
  if (!slFile || !appFile) {
    throw new PdfValidationError(
      'MISSING_PDF_FILES',
      'Both Supply-Line and Customer-Approved PDFs are required to hunt redlines.',
      400
    );
  }

  const mapping = await getProjectMapping(projectId);
  if (!mapping || !mapping.locked) {
    throw new PdfValidationError(
      'MAPPING_NOT_LOCKED',
      'Confirm and lock the Mapping Gate before hunting scanned redlines.',
      400
    );
  }

  const extraction = await getProjectExtraction(projectId);
  if (!extraction) {
    throw new PdfValidationError(
      'EXTRACTION_NOT_RUN',
      'Run structured spec and floor-chart extraction (GAD-F7) before hunting scanned redlines.',
      400
    );
  }

  const huntPairs = buildRedlineHuntPairs(mapping, slFile, appFile);
  const cropsDir = path.join(projectDir, 'crops');
  const tmpCropsDir = path.join(projectDir, `crops.${crypto.randomBytes(4).toString('hex')}.tmp`);
  await fs.mkdir(tmpCropsDir, { recursive: true });

  const filesDir = path.join(projectDir, 'files');
  try {
    const raw = await huntWorker.huntRedlines({
      slPdfPath: path.join(filesDir, slFile.storedFilename),
      approvedPdfPath: path.join(filesDir, appFile.storedFilename),
      cropsDir: tmpCropsDir,
      pairs: huntPairs,
    });

    const enrichedCandidates = deduplicateRedlineCandidates(
      await visionReader.enrichCandidates(raw.candidates, tmpCropsDir)
    );

    await fs.rm(cropsDir, { recursive: true, force: true });
    await fsOps.renameWithRetry(tmpCropsDir, cropsDir);

    const existing = await getProjectRedlines(projectId);
    const now = new Date().toISOString();

    const colorInkCount = enrichedCandidates.filter(
      (c) => c.detectorKind === 'COLOR_INK_HSV'
    ).length;
    const blackHandwritingCount = enrichedCandidates.filter(
      (c) => c.detectorKind === 'BLACK_HANDWRITING' || c.detectorKind === 'BLACK_CROSSOUT_DIFF'
    ).length;
    const digitalAnnotationCount = enrichedCandidates.filter(
      (c) => c.detectorKind === 'DIGITAL_ANNOTATION' || c.detectorKind === 'ADOBE_DIGITAL_MARKUP'
    ).length;
    const ignoredStampCount = raw.filteredNoise.filter(
      (n) => n.category === 'APPROVAL_STAMP'
    ).length;
    const requiresReviewCount = enrichedCandidates.filter(
      (c) => c.requiresHumanReview
    ).length;

    const summary: GadRedlineSummary = {
      huntedAt: now,
      visionReaderMode: visionReader.mode,
      pagesScanned: raw.pagesScanned,
      totalCandidates: enrichedCandidates.length,
      colorInkCount,
      crossOutDiffCount: blackHandwritingCount,
      digitalAnnotationCount,
      blackHandwritingCount,
      ignoredStampCount,
      noiseFilteredCount: raw.filteredNoise.length,
      requiresReviewCount,
    };

    const redlinesData: GadProjectRedlineData = {
      version: (existing?.version ?? 0) + 1,
      extractionVersion: extraction.version,
      huntedAt: now,
      visionReaderMode: visionReader.mode,
      candidates: enrichedCandidates,
      filteredNoise: raw.filteredNoise,
      summary,
    };

    await Promise.all([
      fsOps.writeJsonAtomic(fsOps.getRedlinesPath(projectDir), redlinesData),
      fs.rm(fsOps.getResultsPath(projectDir), { force: true }),
    ]);
    workspace.redlineSummary = summary;
    workspace.stage = 'REDLINES_HUNTED';
    workspace.ms2Verdict = 'PENDING';
    workspace.findingCounts = {
      supplyLineImpact: 0,
      localConstructionOnly: 0,
      requiresReview: 0,
    };
    workspace.updatedAt = now;

    await fsOps.writeJsonAtomic(fsOps.getMetadataPath(projectDir), workspace);
    return { project: workspace, redlines: redlinesData };
  } finally {
    await fs.rm(tmpCropsDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function runProjectComparisonStage(
  fsOps: WorkspaceFilesystem,
  getProject: (projectId: string) => Promise<GadProjectWorkspace | null>,
  getProjectMapping: (projectId: string) => Promise<GadProjectMapping | null>,
  getProjectExtraction: (projectId: string) => Promise<GadProjectExtractionData | null>,
  getProjectRedlines: (projectId: string) => Promise<GadProjectRedlineData | null>,
  getProjectResults: (projectId: string) => Promise<GadProjectComparisonResult | null>,
  projectId: string
): Promise<{
  project: GadProjectWorkspace;
  results: GadProjectComparisonResult;
}> {
  const projectDir = fsOps.resolveProjectDir(projectId);
  const workspace = await getProject(projectId);
  if (!workspace) {
    throw new ProjectNotFoundError();
  }

  const slFile = workspace.files.slPdf;
  const appFile = workspace.files.approvedPdf;
  if (!slFile?.discovery || !appFile?.discovery) {
    throw new PdfValidationError(
      'DISCOVERY_NOT_RUN',
      'Sheet discovery must be completed before running comparison.',
      400
    );
  }

  const mapping = await getProjectMapping(projectId);
  if (!mapping || !mapping.locked) {
    throw new PdfValidationError(
      'MAPPING_NOT_LOCKED',
      'Confirm and lock the Elevator & Sheet Mapping Gate before running comparison.',
      400
    );
  }

  const extraction = await getProjectExtraction(projectId);
  if (!extraction) {
    throw new PdfValidationError(
      'EXTRACTION_NOT_RUN',
      'Run structured spec and floor-chart extraction (GAD-F7) before running comparison.',
      400
    );
  }

  await getProjectRedlines(projectId);
  const existing = await getProjectResults(projectId);

  // Scanned ink/redline hunting is disabled by default; native Adobe digital annotations
  // remain included via extraction.approvedPages[].digitalAnnotations in buildLayer3MarkupAndCoverageDiffs.
  const results = runDeterministicComparison({
    mapping,
    extraction,
    redlines: null,
    slDiscovery: slFile.discovery,
    approvedDiscovery: appFile.discovery,
    previousVersion: existing?.version ?? 0,
  });

  await fsOps.writeJsonAtomic(fsOps.getResultsPath(projectDir), results);

  const now = new Date().toISOString();
  workspace.stage = 'COMPARED';
  workspace.ms2Verdict = results.ms2Verdict;
  workspace.findingCounts = results.findingCounts;
  workspace.updatedAt = now;

  await fsOps.writeJsonAtomic(fsOps.getMetadataPath(projectDir), workspace);
  return { project: workspace, results };
}

export function syncElevatorTablesForFindingSignOff(
  tables: GadElevatorComparisonTable[] | undefined,
  findingId: string,
  signOff: GadEngineerSignOff
): GadElevatorComparisonTable[] | undefined {
  if (!tables || tables.length === 0) return tables;
  let anyTableChanged = false;
  const updated = tables.map((tbl) => {
    let rowChanged = false;
    const nextRows = tbl.rows.map((row) => {
      if (row.linkedFindingId !== findingId) return row;
      rowChanged = true;
      if (signOff.decision === 'CONFIRMED_SL_IMPACT') {
        return {
          ...row,
          status: 'MISMATCH' as const,
          override: {
            decision: 'CONFIRMED_SL_IMPACT' as const,
            correctedSlValue: row.override?.correctedSlValue ?? null,
            correctedApprovedValue: row.override?.correctedApprovedValue ?? null,
            comment: signOff.comment,
            verifiedAt: signOff.signedOffAt,
          },
        };
      }
      if (signOff.decision === 'CONFIRMED_LOCAL_ONLY') {
        return {
          ...row,
          status: 'MATCH' as const,
          override: {
            decision: 'CONFIRMED_LOCAL_ONLY' as const,
            correctedSlValue: row.override?.correctedSlValue ?? null,
            correctedApprovedValue: row.override?.correctedApprovedValue ?? null,
            comment: signOff.comment,
            verifiedAt: signOff.signedOffAt,
          },
        };
      }
      return {
        ...row,
        status: (row.initialStatus === 'MATCH' ? 'VERIFY' : row.initialStatus) as typeof row.status,
        override: null,
      };
    });
    if (!rowChanged) return tbl;
    anyTableChanged = true;
    return {
      ...tbl,
      counts: recomputeTableCounts(nextRows),
      rows: nextRows,
    };
  });
  return anyTableChanged ? updated : tables;
}

export async function updateFindingSignOffStage(
  fsOps: WorkspaceFilesystem,
  getProject: (projectId: string) => Promise<GadProjectWorkspace | null>,
  getProjectResults: (projectId: string) => Promise<GadProjectComparisonResult | null>,
  projectId: string,
  findingId: string,
  input: { decision: GadEngineerSignOff['decision']; comment?: string }
): Promise<{ project: GadProjectWorkspace; results: GadProjectComparisonResult }> {
  const projectDir = fsOps.resolveProjectDir(projectId);
  const workspace = await getProject(projectId);
  if (!workspace) {
    throw new ProjectNotFoundError();
  }

  const results = await getProjectResults(projectId);
  if (!results) {
    throw new PdfValidationError(
      'RESULTS_NOT_FOUND',
      'Run MS2 comparison before signing off findings.',
      400
    );
  }

  const findingIndex = results.findings.findIndex((item) => item.findingId === findingId);
  if (findingIndex === -1) {
    throw new PdfValidationError(
      'FINDING_NOT_FOUND',
      `Finding "${findingId}" was not found in project "${projectId}".`,
      404
    );
  }

  const effectiveClassification =
    input.decision === 'CONFIRMED_SL_IMPACT'
      ? 'SUPPLY_LINE_IMPACT'
      : input.decision === 'CONFIRMED_LOCAL_ONLY'
        ? 'LOCAL_CONSTRUCTION_ONLY'
        : 'REQUIRES_ENGINEERING_REVIEW';

  const signOff: GadEngineerSignOff = {
    decision: input.decision,
    effectiveClassification,
    comment: input.comment?.trim() ?? '',
    signedOffAt: new Date().toISOString(),
  };

  const updatedFindings = results.findings.map((item, idx) =>
    idx === findingIndex ? { ...item, signOff } : item
  );

  const { ms2Verdict, findingCounts } = computeVerdictFromFindings(updatedFindings);
  const updatedTables = syncElevatorTablesForFindingSignOff(
    results.elevatorTables,
    findingId,
    signOff
  );

  const baseUpdatedResults = {
    ...results,
    ms2Verdict,
    findingCounts,
    findings: updatedFindings,
    ...(updatedTables ? { elevatorTables: updatedTables } : {}),
  };
  const shouldPersistActionSummary =
    Boolean(results.actionSummary) ||
    Boolean(results.elevatorTables && results.elevatorTables.length > 0);
  const updatedResults: GadProjectComparisonResult = {
    ...baseUpdatedResults,
    ...(shouldPersistActionSummary
      ? { actionSummary: buildProjectActionSummary(baseUpdatedResults) }
      : {}),
  };

  const now = new Date().toISOString();
  const updatedWorkspace: GadProjectWorkspace = {
    ...workspace,
    updatedAt: now,
    ms2Verdict,
    findingCounts,
  };

  await fsOps.writeJsonAtomic(fsOps.getResultsPath(projectDir), updatedResults);
  await fsOps.writeJsonAtomic(fsOps.getMetadataPath(projectDir), updatedWorkspace);

  return { project: updatedWorkspace, results: updatedResults };
}

export async function verifyTableRowStage(
  fsOps: WorkspaceFilesystem,
  getProject: (projectId: string) => Promise<GadProjectWorkspace | null>,
  getProjectResults: (projectId: string) => Promise<GadProjectComparisonResult | null>,
  projectId: string,
  rowId: string,
  input: {
    decision: GadRowVerifyDecision;
    correctedSlValue?: string | null;
    correctedApprovedValue?: string | null;
    comment?: string;
  }
): Promise<{ project: GadProjectWorkspace; results: GadProjectComparisonResult }> {
  const projectDir = fsOps.resolveProjectDir(projectId);
  const workspace = await getProject(projectId);
  if (!workspace) {
    throw new ProjectNotFoundError();
  }

  const results = await getProjectResults(projectId);
  if (!results) {
    throw new PdfValidationError(
      'RESULTS_NOT_FOUND',
      'Run MS2 comparison before verifying table rows.',
      400
    );
  }

  const tables = results.elevatorTables ?? [];
  let foundTableIdx = -1;
  let foundRowIdx = -1;
  for (let tIdx = 0; tIdx < tables.length; tIdx += 1) {
    const rIdx = tables[tIdx]!.rows.findIndex((r) => r.rowId === rowId);
    if (rIdx !== -1) {
      foundTableIdx = tIdx;
      foundRowIdx = rIdx;
      break;
    }
  }

  if (foundTableIdx === -1 || foundRowIdx === -1) {
    throw new PdfValidationError(
      'TABLE_ROW_NOT_FOUND',
      `Table row "${rowId}" was not found in project "${projectId}".`,
      404
    );
  }

  const targetTable = tables[foundTableIdx]!;
  const targetRow = targetTable.rows[foundRowIdx]!;
  const now = new Date().toISOString();
  const cleanSlCorrection = input.correctedSlValue?.trim() ? input.correctedSlValue.trim() : null;
  const cleanAppCorrection = input.correctedApprovedValue?.trim()
    ? input.correctedApprovedValue.trim()
    : null;
  const trimmedComment = input.comment?.trim() ?? '';

  const override: GadRowVerificationOverride = {
    decision: input.decision,
    correctedSlValue: cleanSlCorrection,
    correctedApprovedValue: cleanAppCorrection,
    comment: trimmedComment,
    verifiedAt: now,
  };

  const nextSlValue = cleanSlCorrection ?? targetRow.slValue;
  const nextApprovedValue = cleanAppCorrection ?? targetRow.approvedValue;
  const nextStatus =
    input.decision === 'CONFIRMED_SL_IMPACT' ? 'MISMATCH' : 'MATCH';

  let updatedFindings = [...results.findings];
  let nextLinkedFindingId = targetRow.linkedFindingId;

  const signOff: GadEngineerSignOff =
    input.decision === 'CONFIRMED_SL_IMPACT'
      ? {
          decision: 'CONFIRMED_SL_IMPACT',
          effectiveClassification: 'SUPPLY_LINE_IMPACT',
          comment: trimmedComment || 'Confirmed Supply-Line impact in Elevator Table',
          signedOffAt: now,
        }
      : {
          decision: 'CONFIRMED_LOCAL_ONLY',
          effectiveClassification: 'LOCAL_CONSTRUCTION_ONLY',
          comment:
            trimmedComment ||
            (input.decision === 'CONFIRMED_MATCH_OCR_CORRECTED'
              ? 'Verified match (OCR corrected) in Elevator Table'
              : 'Confirmed local / non-blocking in Elevator Table'),
          signedOffAt: now,
        };

  const findingIdx = nextLinkedFindingId
    ? updatedFindings.findIndex((f) => f.findingId === nextLinkedFindingId)
    : -1;

  if (findingIdx !== -1) {
    const existingFinding = updatedFindings[findingIdx]!;
    if (existingFinding.elevatorIds.length > 1) {
      const splitId = `${existingFinding.findingId}--${targetRow.elevatorId}`;
      const existingSplitIdx = updatedFindings.findIndex((f) => f.findingId === splitId);
      const remainingLifts = existingFinding.elevatorIds.filter(
        (id) => id !== targetRow.elevatorId
      );
      updatedFindings[findingIdx] = {
        ...existingFinding,
        elevatorIds: remainingLifts,
      };
      const splitFinding: GadComparisonFinding = {
        ...existingFinding,
        findingId: splitId,
        elevatorIds: [targetRow.elevatorId],
        slValue: nextSlValue,
        approvedValue: nextApprovedValue,
        signOff,
      };
      if (existingSplitIdx !== -1) {
        updatedFindings[existingSplitIdx] = splitFinding;
      } else {
        updatedFindings.push(splitFinding);
      }
      nextLinkedFindingId = splitId;
    } else {
      updatedFindings[findingIdx] = {
        ...existingFinding,
        slValue: nextSlValue,
        approvedValue: nextApprovedValue,
        signOff,
      };
    }
  } else if (input.decision === 'CONFIRMED_SL_IMPACT') {
    const createdFindingId = `row-${targetRow.rowId.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
    const existingCreatedIdx = updatedFindings.findIndex(
      (f) => f.findingId === createdFindingId
    );
    const createdFinding: GadComparisonFinding = {
      findingId: createdFindingId,
      layer: 'SPEC_DIMENSION_DIFF',
      classification: 'SUPPLY_LINE_IMPACT',
      elevatorIds: [targetRow.elevatorId],
      sheetCategory:
        targetRow.section === 'G_SHEET_CORE'
          ? 'G_SHEET'
          : targetRow.section === 'MSL_ITEMS'
            ? 'CAR_INTERIOR_DRAWING'
            : 'I_SHEET',
      sheetCode: targetRow.approvedSheetCode ?? targetRow.slSheetCode,
      slPageNumber: targetRow.slPageNumber,
      approvedPageNumber: targetRow.approvedPageNumber,
      parameterKey: targetRow.parameterKey,
      title: `${targetRow.parameterLabel} (${targetRow.component}) — Confirmed Impact`,
      slValue: nextSlValue,
      approvedValue: nextApprovedValue,
      rationale: trimmedComment || 'Confirmed Supply-Line impact during table verification.',
      slCropFilename: null,
      approvedCropFilename: null,
      similarToExpanded: false,
      signOff,
    };
    if (existingCreatedIdx !== -1) {
      updatedFindings[existingCreatedIdx] = createdFinding;
    } else {
      updatedFindings.push(createdFinding);
    }
    nextLinkedFindingId = createdFindingId;
  }

  const updatedRow = {
    ...targetRow,
    slValue: nextSlValue,
    approvedValue: nextApprovedValue,
    status: nextStatus as typeof targetRow.status,
    linkedFindingId: nextLinkedFindingId,
    override,
  };

  const updatedRows = targetTable.rows.map((r, idx) =>
    idx === foundRowIdx ? updatedRow : r
  );
  const updatedTables = tables.map((tbl, idx) =>
    idx === foundTableIdx
      ? {
          ...tbl,
          counts: recomputeTableCounts(updatedRows),
          rows: updatedRows,
        }
      : tbl
  );

  const { ms2Verdict, findingCounts } = computeVerdictFromFindings(updatedFindings);

  const baseUpdatedResults = {
    ...results,
    ms2Verdict,
    findingCounts,
    findings: updatedFindings,
    elevatorTables: updatedTables,
  };
  const updatedResults: GadProjectComparisonResult = {
    ...baseUpdatedResults,
    actionSummary: buildProjectActionSummary(baseUpdatedResults),
  };

  const updatedWorkspace: GadProjectWorkspace = {
    ...workspace,
    updatedAt: now,
    ms2Verdict,
    findingCounts,
  };

  await fsOps.writeJsonAtomic(fsOps.getResultsPath(projectDir), updatedResults);
  await fsOps.writeJsonAtomic(fsOps.getMetadataPath(projectDir), updatedWorkspace);

  return { project: updatedWorkspace, results: updatedResults };
}
