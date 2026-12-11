import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  GadDocumentSlotMetadata,
  GadEngineerSignOff,
  GadExtractionSummary,
  GadProjectComparisonResult,
  GadProjectExtractionData,
  GadProjectMapping,
  GadProjectRedlineData,
  GadProjectWorkspace,
  GadRedlineSummary,
} from '../../../types/gad.js';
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
  specWorker: SpecExtractionWorker
): Promise<{
  project: GadProjectWorkspace;
  extraction: GadProjectExtractionData;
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
  const extracted = await specWorker.extractSpecs({
    slPdfPath: path.join(filesDir, slFile.storedFilename),
    approvedPdfPath: path.join(filesDir, appFile.storedFilename),
    slPages: buildExtractionPageInputs(slFile, slNumbers, slLiftMap),
    approvedPages: buildExtractionPageInputs(appFile, appNumbers, appLiftMap),
  });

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
  return { project: workspace, extraction: extractionData };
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
    const crossOutDiffCount = enrichedCandidates.filter(
      (c) => c.detectorKind === 'BLACK_CROSSOUT_DIFF'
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
      crossOutDiffCount,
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

  const redlines = await getProjectRedlines(projectId);
  const existing = await getProjectResults(projectId);

  const results = runDeterministicComparison({
    mapping,
    extraction,
    redlines,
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

  const updatedResults: GadProjectComparisonResult = {
    ...results,
    ms2Verdict,
    findingCounts,
    findings: updatedFindings,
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
