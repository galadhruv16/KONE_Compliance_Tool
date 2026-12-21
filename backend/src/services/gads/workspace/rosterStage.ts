import path from 'node:path';
import {
  GadDeclaredElevatorRoster,
  GadGSheetScanSlotResult,
  GadProjectWorkspace,
  GadRosterDecisionInput,
} from '../../../types/gad.js';
import { PageTriageWorker } from '../pageTriage.service.js';
import { PdfValidationError } from '../pdfInventory.service.js';
import {
  buildConfirmedRosterFromDecisions,
  reconcileDeclaredRoster,
} from '../rosterReconciliation.js';
import { SheetDiscoveryWorker } from '../sheetDiscovery.service.js';
import { ProjectNotFoundError } from './errors.js';
import { WorkspaceFilesystem } from './filesystem.js';
import { runPageTriageStage } from './ingestStage.js';
import { GadProgressTracker, mapRangePercent } from './progressTracker.js';

export async function updateDeclaredRosterStage(
  fsOps: WorkspaceFilesystem,
  getProject: (projectId: string) => Promise<GadProjectWorkspace | null>,
  projectId: string,
  input: { expectedCount: number; declaredNames: string[] }
): Promise<GadProjectWorkspace> {
  const projectDir = fsOps.resolveProjectDir(projectId);
  const workspace = await getProject(projectId);
  if (!workspace) {
    throw new ProjectNotFoundError();
  }

  const now = new Date().toISOString();
  const declaredRoster: GadDeclaredElevatorRoster = {
    expectedCount: input.expectedCount,
    declaredNames: input.declaredNames.map((n) => n.trim()),
    updatedAt: now,
  };

  await fsOps.clearDownstreamMappingAndResults(projectDir);

  workspace.declaredRoster = declaredRoster;
  delete workspace.rosterVerification;
  if (workspace.files.slPdf) delete workspace.files.slPdf.discovery;
  if (workspace.files.approvedPdf) delete workspace.files.approvedPdf.discovery;
  delete workspace.discoverySummary;
  delete workspace.mappingSummary;
  delete workspace.extractionSummary;
  delete workspace.redlineSummary;

  const hasBothPdfs = Boolean(workspace.files.slPdf && workspace.files.approvedPdf);
  const isTriaged = Boolean(workspace.files.slPdf?.triage && workspace.files.approvedPdf?.triage);
  workspace.stage = isTriaged ? 'TRIAGED' : hasBothPdfs ? 'FILES_UPLOADED' : 'CREATED';
  workspace.ms2Verdict = 'PENDING';
  workspace.findingCounts = {
    supplyLineImpact: 0,
    localConstructionOnly: 0,
    requiresReview: 0,
  };
  workspace.updatedAt = now;

  await fsOps.writeJsonAtomic(fsOps.getMetadataPath(projectDir), workspace);
  return workspace;
}

export async function scanGSheetsForRosterStage(
  fsOps: WorkspaceFilesystem,
  getProject: (projectId: string) => Promise<GadProjectWorkspace | null>,
  projectId: string,
  discoveryWorker: SheetDiscoveryWorker,
  triageWorker: PageTriageWorker,
  progressTracker?: GadProgressTracker
): Promise<GadProjectWorkspace> {
  const projectDir = fsOps.resolveProjectDir(projectId);
  let workspace = await getProject(projectId);
  if (!workspace) {
    throw new ProjectNotFoundError();
  }

  if (!workspace.files.slPdf || !workspace.files.approvedPdf) {
    throw new PdfValidationError(
      'MISSING_PDF_FILES',
      'Both Supply-Line and Customer-Approved PDFs must be uploaded before scanning G-Sheets.',
      400
    );
  }

  const needsAutoTriage = !workspace.files.slPdf.triage || !workspace.files.approvedPdf.triage;
  const slStart = needsAutoTriage ? 45 : 5;
  const slEnd = needsAutoTriage ? 70 : 50;
  const appStart = needsAutoTriage ? 70 : 50;
  const appEnd = needsAutoTriage ? 94 : 92;

  progressTracker?.start(
    projectId,
    'GSHEET_SCAN',
    2,
    needsAutoTriage
      ? 'Preparing pages & checking orientation...'
      : 'Scanning Supply-Line PDF for G-Sheets...',
    needsAutoTriage ? 'TRIAGE_PAGE' : 'GSHEET_PROBE_PAGE'
  );

  try {
    if (needsAutoTriage) {
      workspace = await runPageTriageStage(
        fsOps,
        getProject,
        projectId,
        triageWorker,
        progressTracker
          ? { tracker: progressTracker, startPct: 2, endPct: 45, manageLifecycle: false }
          : undefined
      );
    }

    const filesDir = path.join(projectDir, 'files');
    const slActivePages = workspace.files.slPdf!.triage!
      .filter((t) => !t.effectiveSkipped)
      .map((t) => ({
        pageNumber: t.pageNumber,
        rotationDeg: t.effectiveRotationDeg,
        skewDeg: t.skewDeg,
      }));
    const approvedActivePages = workspace.files.approvedPdf!.triage!
      .filter((t) => !t.effectiveSkipped)
      .map((t) => ({
        pageNumber: t.pageNumber,
        rotationDeg: t.effectiveRotationDeg,
        skewDeg: t.skewDeg,
      }));

    const runSlotScan = async (
      pdfPath: string,
      originalName: string,
      pages: typeof slActivePages,
      label: string,
      startPct: number,
      endPct: number
    ): Promise<GadGSheetScanSlotResult> => {
      const onProg = (evt: { phase: string; current: number; total: number; message: string; pageNumber?: number; sheetCode?: string }) => {
        progressTracker?.update(projectId, {
          phase: evt.phase,
          percent: mapRangePercent(evt.current, evt.total, startPct, endPct),
          current: evt.current,
          total: evt.total,
          message: `${label}: ${evt.message}`,
          pageNumber: evt.pageNumber,
          sheetCode: evt.sheetCode,
        });
      };

      if (discoveryWorker.scanGSheetsOnly) {
        return discoveryWorker.scanGSheetsOnly({ pdfPath, originalName, pages }, onProg);
      }
      // Compatibility fallback for mock workers implementing only discoverPages
      const discovered = await discoveryWorker.discoverPages({ pdfPath, originalName, pages }, onProg);
      const gPages = discovered
        .filter(
          (d) =>
            d.sheetCategory === 'G_SHEET' || (d.subViews ?? []).includes('TECH_SPEC_TABLE')
        )
        .map((d) => ({
          pageNumber: d.pageNumber,
          sheetCode: d.sheetCode,
          drawingNumber: d.drawingNumber,
          equipmentRaw: d.equipmentRaw,
          detectedElevators: d.elevatorIds,
          sapByElevator: {},
          similarToCoveredElevators: d.similarToRules.flatMap((r) => r.coveredLiftIds),
          sourceMethod: d.sourceMethod,
          confidence: d.confidence,
        }));
      return {
        totalActivePagesChecked: pages.length,
        gSheetPages: gPages,
        detectedElevators: Array.from(new Set(gPages.flatMap((p) => p.detectedElevators))),
        sapByElevator: {},
        warnings: gPages.length
          ? []
          : ['No G-Sheet (Technical Specification) page was detected in this PDF.'],
      };
    };

    const slScan = await runSlotScan(
      path.join(filesDir, workspace.files.slPdf!.storedFilename),
      workspace.files.slPdf!.originalName,
      slActivePages,
      'Supply-Line',
      slStart,
      slEnd
    );
    const approvedScan = await runSlotScan(
      path.join(filesDir, workspace.files.approvedPdf!.storedFilename),
      workspace.files.approvedPdf!.originalName,
      approvedActivePages,
      'Customer-Approved',
      appStart,
      appEnd
    );

    progressTracker?.update(projectId, {
      phase: 'RECONCILE_ROSTER',
      percent: 96,
      message: 'Reconciling declared elevators against G-Sheets...',
    });

    const now = new Date().toISOString();
    const verification = reconcileDeclaredRoster(
      workspace.declaredRoster,
      slScan,
      approvedScan,
      now
    );

    await fsOps.clearDownstreamMappingAndResults(projectDir);

    workspace.rosterVerification = verification;
    delete workspace.files.slPdf!.discovery;
    delete workspace.files.approvedPdf!.discovery;
    delete workspace.discoverySummary;
    delete workspace.mappingSummary;
    delete workspace.extractionSummary;
    delete workspace.redlineSummary;
    workspace.stage = 'ROSTER_PENDING';
    workspace.ms2Verdict = 'PENDING';
    workspace.findingCounts = {
      supplyLineImpact: 0,
      localConstructionOnly: 0,
      requiresReview: 0,
    };
    workspace.updatedAt = now;

    await fsOps.writeJsonAtomic(fsOps.getMetadataPath(projectDir), workspace);
    progressTracker?.complete(projectId, 'G-Sheet elevator verification ready.');
    return workspace;
  } catch (err) {
    progressTracker?.fail(
      projectId,
      err instanceof PdfValidationError ? err.code : 'GSHEET_SCAN_FAILED',
      err instanceof Error ? err.message : 'G-Sheet elevator scan failed.'
    );
    throw err;
  }
}

export async function confirmRosterStage(
  fsOps: WorkspaceFilesystem,
  getProject: (projectId: string) => Promise<GadProjectWorkspace | null>,
  projectId: string,
  decisions: GadRosterDecisionInput[]
): Promise<GadProjectWorkspace> {
  const projectDir = fsOps.resolveProjectDir(projectId);
  const workspace = await getProject(projectId);
  if (!workspace) {
    throw new ProjectNotFoundError();
  }

  if (!workspace.rosterVerification) {
    throw new PdfValidationError(
      'ROSTER_SCAN_NOT_RUN',
      'Scan G-Sheets before confirming the elevator roster.',
      400
    );
  }

  const { confirmedRoster, resolvedItems } = buildConfirmedRosterFromDecisions(
    workspace.rosterVerification,
    decisions
  );

  const now = new Date().toISOString();
  await fsOps.clearDownstreamMappingAndResults(projectDir);

  workspace.rosterVerification = {
    ...workspace.rosterVerification,
    status: 'CONFIRMED',
    confirmedAt: now,
    items: resolvedItems,
    confirmedRoster,
  };
  if (workspace.files.slPdf) delete workspace.files.slPdf.discovery;
  if (workspace.files.approvedPdf) delete workspace.files.approvedPdf.discovery;
  delete workspace.discoverySummary;
  delete workspace.mappingSummary;
  delete workspace.extractionSummary;
  delete workspace.redlineSummary;
  workspace.stage = 'ROSTER_CONFIRMED';
  workspace.ms2Verdict = 'PENDING';
  workspace.findingCounts = {
    supplyLineImpact: 0,
    localConstructionOnly: 0,
    requiresReview: 0,
  };
  workspace.updatedAt = now;

  await fsOps.writeJsonAtomic(fsOps.getMetadataPath(projectDir), workspace);
  return workspace;
}
