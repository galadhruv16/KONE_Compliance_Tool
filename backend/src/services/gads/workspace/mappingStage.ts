import path from 'node:path';
import {
  GadElevatorMappingEntry,
  GadProjectMapping,
  GadProjectWorkspace,
  GadSheetPairMapping,
} from '../../../types/gad.js';
import {
  computeMappingSummary,
  proposeProjectMapping,
} from '../mappingProposal.service.js';
import { PdfValidationError } from '../pdfInventory.service.js';
import { scopeConfirmedRosterForSlot } from '../rosterReconciliation.js';
import { SheetDiscoveryWorker } from '../sheetDiscovery.service.js';
import { ProjectNotFoundError } from './errors.js';
import { WorkspaceFilesystem } from './filesystem.js';
import { GadProgressTracker, mapRangePercent } from './progressTracker.js';
import { computeDiscoverySummary } from './summaries.js';

export function reconcilePairKindAndStatus(
  pairKind: GadSheetPairMapping['pairKind'],
  resolutionStatus: GadSheetPairMapping['resolutionStatus'],
  slCount: number,
  appCount: number,
  locked: boolean
): {
  pairKind: GadSheetPairMapping['pairKind'];
  resolutionStatus: GadSheetPairMapping['resolutionStatus'];
} {
  let nextPairKind = pairKind;
  let nextStatus = resolutionStatus;
  if (slCount > 0 && appCount === 0) {
    nextPairKind = 'UNMATCHED_SL_SHEET';
    if (locked && nextStatus === 'PROPOSED') {
      nextStatus = 'FLAGGED_MISSING';
    }
  } else if (appCount > 0 && slCount === 0) {
    nextPairKind = 'UNMATCHED_APPROVED_SHEET';
  } else if (slCount > 0 && appCount > 0) {
    if (
      nextPairKind === 'UNMATCHED_SL_SHEET' ||
      nextPairKind === 'UNMATCHED_APPROVED_SHEET'
    ) {
      nextPairKind = 'MANUAL_LINK';
    }
    if (locked && (nextStatus === 'PROPOSED' || nextStatus === 'FLAGGED_MISSING')) {
      nextStatus = 'CONFIRMED';
    }
  }
  return { pairKind: nextPairKind, resolutionStatus: nextStatus };
}

export function assertPageRangeValid(
  pages: number[],
  maxPageCount: number,
  label: string
): number[] {
  const deduped: number[] = [];
  const seen = new Set<number>();
  for (const page of pages) {
    if (!Number.isInteger(page) || page < 1 || page > maxPageCount) {
      throw new PdfValidationError(
        'INVALID_MAPPING_PAGES',
        `Referenced ${label} page ${page} is out of bounds (valid range: 1–${maxPageCount}).`,
        400
      );
    }
    if (!seen.has(page)) {
      seen.add(page);
      deduped.push(page);
    }
  }
  return deduped;
}

export async function runSheetDiscoveryStage(
  fsOps: WorkspaceFilesystem,
  getProject: (projectId: string) => Promise<GadProjectWorkspace | null>,
  projectId: string,
  discoveryWorker: SheetDiscoveryWorker,
  progressOpts?: {
    tracker: GadProgressTracker;
    startPct?: number;
    endPct?: number;
    manageLifecycle?: boolean;
  }
): Promise<GadProjectWorkspace> {
  const tracker = progressOpts?.tracker;
  const startPct = progressOpts?.startPct ?? 5;
  const endPct = progressOpts?.endPct ?? 90;
  const midPct = Math.round(startPct + (endPct - startPct) * 0.5);
  const manageLifecycle = progressOpts?.manageLifecycle ?? true;

  const projectDir = fsOps.resolveProjectDir(projectId);
  const workspace = await getProject(projectId);
  if (!workspace) {
    throw new ProjectNotFoundError();
  }

  if (!workspace.files.slPdf || !workspace.files.approvedPdf) {
    throw new PdfValidationError(
      'MISSING_PDF_FILES',
      'Both Supply-Line and Customer-Approved PDFs must be uploaded before sheet discovery.',
      400
    );
  }

  if (!workspace.files.slPdf.triage || !workspace.files.approvedPdf.triage) {
    throw new PdfValidationError(
      'TRIAGE_NOT_RUN',
      'Run page cleanup & admin filter before discovering sheets and elevators.',
      400
    );
  }

  if (tracker && manageLifecycle) {
    tracker.start(
      projectId,
      'DISCOVERY_AND_PROPOSE',
      2,
      'Discovering sheets & views across Supply-Line PDF...',
      'DISCOVER_PASS1_PAGE'
    );
  }

  const filesDir = path.join(projectDir, 'files');
  const slActivePages = workspace.files.slPdf.triage
    .filter((t) => !t.effectiveSkipped)
    .map((t) => ({
      pageNumber: t.pageNumber,
      rotationDeg: t.effectiveRotationDeg,
      skewDeg: t.skewDeg,
    }));
  const approvedActivePages = workspace.files.approvedPdf.triage
    .filter((t) => !t.effectiveSkipped)
    .map((t) => ({
      pageNumber: t.pageNumber,
      rotationDeg: t.effectiveRotationDeg,
      skewDeg: t.skewDeg,
    }));

  const confirmedRoster =
    workspace.rosterVerification?.status === 'CONFIRMED'
      ? workspace.rosterVerification.confirmedRoster
      : undefined;

  try {
    const slDiscovery = await discoveryWorker.discoverPages(
      {
        pdfPath: path.join(filesDir, workspace.files.slPdf.storedFilename),
        originalName: workspace.files.slPdf.originalName,
        pages: slActivePages,
        confirmedRoster: scopeConfirmedRosterForSlot(confirmedRoster, 'sl'),
      },
      (evt) => {
        tracker?.update(projectId, {
          phase: evt.phase,
          percent: mapRangePercent(evt.current, evt.total, startPct, midPct),
          current: evt.current,
          total: evt.total,
          message: `Supply-Line: ${evt.message}`,
          pageNumber: evt.pageNumber,
          sheetCode: evt.sheetCode,
        });
      }
    );
    const approvedDiscovery = await discoveryWorker.discoverPages(
      {
        pdfPath: path.join(filesDir, workspace.files.approvedPdf.storedFilename),
        originalName: workspace.files.approvedPdf.originalName,
        pages: approvedActivePages,
        confirmedRoster: scopeConfirmedRosterForSlot(confirmedRoster, 'approved'),
      },
      (evt) => {
        tracker?.update(projectId, {
          phase: evt.phase,
          percent: mapRangePercent(evt.current, evt.total, midPct, endPct),
          current: evt.current,
          total: evt.total,
          message: `Customer-Approved: ${evt.message}`,
          pageNumber: evt.pageNumber,
          sheetCode: evt.sheetCode,
        });
      }
    );

    await fsOps.clearDownstreamMappingAndResults(projectDir);

    const now = new Date().toISOString();
    workspace.files.slPdf.discovery = slDiscovery;
    workspace.files.approvedPdf.discovery = approvedDiscovery;
    workspace.discoverySummary = computeDiscoverySummary(slDiscovery, approvedDiscovery, now);
    delete workspace.mappingSummary;
    delete workspace.extractionSummary;
    delete workspace.redlineSummary;
    workspace.stage = 'DISCOVERED';
    workspace.ms2Verdict = 'PENDING';
    workspace.findingCounts = {
      supplyLineImpact: 0,
      localConstructionOnly: 0,
      requiresReview: 0,
    };
    workspace.updatedAt = now;

    await fsOps.writeJsonAtomic(fsOps.getMetadataPath(projectDir), workspace);
    if (tracker && manageLifecycle) {
      tracker.complete(projectId, 'Sheet classification & discovery complete.');
    }
    return workspace;
  } catch (err) {
    if (tracker && manageLifecycle) {
      tracker.fail(
        projectId,
        err instanceof PdfValidationError ? err.code : 'SHEET_DISCOVERY_FAILED',
        err instanceof Error ? err.message : 'Sheet discovery failed.'
      );
    }
    throw err;
  }
}

export async function proposeProjectMappingStage(
  fsOps: WorkspaceFilesystem,
  getProject: (projectId: string) => Promise<GadProjectWorkspace | null>,
  getProjectMapping: (projectId: string) => Promise<GadProjectMapping | null>,
  projectId: string
): Promise<{
  project: GadProjectWorkspace;
  mapping: GadProjectMapping;
}> {
  const projectDir = fsOps.resolveProjectDir(projectId);
  const workspace = await getProject(projectId);
  if (!workspace) {
    throw new ProjectNotFoundError();
  }

  const slDiscovery = workspace.files.slPdf?.discovery;
  const approvedDiscovery = workspace.files.approvedPdf?.discovery;
  if (!slDiscovery || !approvedDiscovery) {
    throw new PdfValidationError(
      'DISCOVERY_NOT_RUN',
      'Sheet classification and elevator discovery must be completed before proposing a mapping.',
      400
    );
  }

  const existing = await getProjectMapping(projectId);
  const confirmedRoster =
    workspace.rosterVerification?.status === 'CONFIRMED'
      ? workspace.rosterVerification.confirmedRoster
      : undefined;
  const mapping = proposeProjectMapping(slDiscovery, approvedDiscovery, confirmedRoster);
  if (existing) {
    mapping.version = existing.version + 1;
  }

  await fsOps.clearDownstreamResultsOnly(projectDir);

  const now = new Date().toISOString();
  await fsOps.writeJsonAtomic(fsOps.getMappingPath(projectDir), mapping);

  workspace.mappingSummary = computeMappingSummary(mapping, now);
  delete workspace.extractionSummary;
  delete workspace.redlineSummary;
  workspace.stage = 'DISCOVERED';
  workspace.ms2Verdict = 'PENDING';
  workspace.findingCounts = {
    supplyLineImpact: 0,
    localConstructionOnly: 0,
    requiresReview: 0,
  };
  workspace.updatedAt = now;

  await fsOps.writeJsonAtomic(fsOps.getMetadataPath(projectDir), workspace);
  return { project: workspace, mapping };
}

export async function saveProjectMappingStage(
  fsOps: WorkspaceFilesystem,
  getProject: (projectId: string) => Promise<GadProjectWorkspace | null>,
  getProjectMapping: (projectId: string) => Promise<GadProjectMapping | null>,
  projectId: string,
  input: {
    elevators: GadElevatorMappingEntry[];
    sheetPairs: GadSheetPairMapping[];
    lock: boolean;
  }
): Promise<{
  project: GadProjectWorkspace;
  mapping: GadProjectMapping;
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
      'Sheet classification and elevator discovery must be completed before saving a mapping.',
      400
    );
  }

  const slMaxPage = slFile.pageCount ?? slFile.pages?.length ?? 0;
  const appMaxPage = appFile.pageCount ?? appFile.pages?.length ?? 0;

  const seenElevators = new Set<string>();
  const sanitizedElevators: GadElevatorMappingEntry[] = input.elevators.map((entry) => {
    const elevatorId = entry.elevatorId.trim().toUpperCase();
    if (!elevatorId || seenElevators.has(elevatorId)) {
      throw new PdfValidationError(
        'INVALID_MAPPING_INPUT',
        `Duplicate or empty elevator ID "${entry.elevatorId}" in mapping payload.`,
        400
      );
    }
    seenElevators.add(elevatorId);

    const similarTo = entry.similarToElevatorId
      ? entry.similarToElevatorId.trim().toUpperCase()
      : null;
    if (similarTo && similarTo === elevatorId) {
      throw new PdfValidationError(
        'INVALID_MAPPING_INPUT',
        `Elevator ${elevatorId} cannot reference itself in "Similar To".`,
        400
      );
    }

    return {
      elevatorId,
      inSl: Boolean(entry.inSl),
      inApproved: Boolean(entry.inApproved),
      status: entry.status,
      similarToElevatorId: similarTo || null,
      notes: (entry.notes ?? '').trim(),
    };
  });

  const seenPairIds = new Set<string>();
  const sanitizedPairs: GadSheetPairMapping[] = input.sheetPairs.map((pair) => {
    const pairId = pair.pairId.trim();
    if (!pairId || seenPairIds.has(pairId)) {
      throw new PdfValidationError(
        'INVALID_MAPPING_INPUT',
        `Duplicate or empty pairId "${pair.pairId}" in mapping payload.`,
        400
      );
    }
    seenPairIds.add(pairId);

    const slPageNumbers = assertPageRangeValid(pair.slPageNumbers, slMaxPage, 'Supply-Line');
    const approvedPageNumbers = assertPageRangeValid(
      pair.approvedPageNumbers,
      appMaxPage,
      'Customer-Approved'
    );

    if (slPageNumbers.length === 0 && approvedPageNumbers.length === 0) {
      throw new PdfValidationError(
        'INVALID_MAPPING_PAGES',
        `Sheet pair "${pair.label || pairId}" must reference at least one Supply-Line or Customer-Approved page.`,
        400
      );
    }

    const { pairKind, resolutionStatus } = reconcilePairKindAndStatus(
      pair.pairKind,
      pair.resolutionStatus,
      slPageNumbers.length,
      approvedPageNumbers.length,
      input.lock
    );

    const coveredElevators = Array.from(
      new Set(pair.coveredElevators.map((id) => id.trim().toUpperCase()).filter(Boolean))
    );

    return {
      pairId,
      pairKind,
      sheetCategory: pair.sheetCategory,
      label: pair.label.trim() || `Pair ${pairId}`,
      slPageNumbers,
      approvedPageNumbers,
      coveredElevators,
      resolutionStatus,
      notes: (pair.notes ?? '').trim(),
    };
  });

  const existing = await getProjectMapping(projectId);
  const now = new Date().toISOString();
  const mapping: GadProjectMapping = {
    version: (existing?.version ?? 0) + 1,
    locked: input.lock,
    generatedAt: existing?.generatedAt ?? now,
    lockedAt: input.lock ? now : null,
    elevators: sanitizedElevators,
    sheetPairs: sanitizedPairs,
  };

  await fsOps.clearDownstreamResultsOnly(projectDir);
  await fsOps.writeJsonAtomic(fsOps.getMappingPath(projectDir), mapping);

  workspace.mappingSummary = computeMappingSummary(mapping, now);
  delete workspace.extractionSummary;
  delete workspace.redlineSummary;
  workspace.stage = input.lock ? 'MAPPED' : 'DISCOVERED';
  workspace.ms2Verdict = 'PENDING';
  workspace.findingCounts = {
    supplyLineImpact: 0,
    localConstructionOnly: 0,
    requiresReview: 0,
  };
  workspace.updatedAt = now;

  await fsOps.writeJsonAtomic(fsOps.getMetadataPath(projectDir), workspace);
  return { project: workspace, mapping };
}
