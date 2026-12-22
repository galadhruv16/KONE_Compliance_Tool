import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  GadComparisonFinding,
  GadConfirmedElevatorEntry,
  GadDeclaredElevatorRoster,
  GadEngineerSignOff,
  GadExtractionSummary,
  GadPageDiscovery,
  GadProjectMapping,
  GadRosterDecisionInput,
  GadRosterVerificationState,
  GadRowVerificationOverride,
  GadRowVerifyDecision,
} from '../../types/gad.js';
import type {
  CreateDwgProjectInput,
  DwgCadSignalSummary,
  DwgProjectComparisonResult,
  DwgProjectExtractionData,
  DwgProjectWorkspace,
  DwgSheetInventoryItem,
  DwgSlot,
  DwgSlotKey,
  DwgSlotMetadata,
} from '../../types/dwg.js';
import { buildProjectActionSummary } from '../gads/comparison/actionSummaryBuilder.js';
import { recomputeTableCounts } from '../gads/comparison/elevatorTableBuilder.js';
import { computeVerdictFromFindings } from '../gads/comparisonEngine.service.js';
import {
  computeMappingSummary,
  proposeProjectMapping,
} from '../gads/mappingProposal.service.js';
import { PdfValidationError } from '../gads/pdfInventory.service.js';
import {
  buildConfirmedRosterFromDecisions,
  reconcileDeclaredRoster,
} from '../gads/rosterReconciliation.js';
import {
  InvalidWorkspaceIdError,
  ProjectNotFoundError,
} from '../gads/workspace/errors.js';
import {
  PROJECT_ID_PATTERN,
  WorkspaceFilesystem,
} from '../gads/workspace/filesystem.js';
import {
  GadProgressEvent,
  GadProgressTracker,
  mapRangePercent,
} from '../gads/workspace/progressTracker.js';
import {
  buildProjectSlug,
  computeDiscoverySummary,
  countExtractionStats,
} from '../gads/workspace/summaries.js';
import { runDwgDeterministicComparison } from './dwgComparison.service.js';
import type {
  DwgDiscoveryWorker,
  DwgExtractionWorker,
  DwgExtractSheetInput,
  DwgIngestWorker,
  DwgOverlayWorker,
  DwgRenderWorker,
} from './dwgWorkers.service.js';

export const DWG_WORKSPACE_SUBDIRS = [
  'files/sl_raw',
  'files/sl_dxf',
  'files/approved_raw',
  'files/approved_dxf',
  'pages/sl',
  'pages/sl_hires',
  'pages/approved',
  'pages/approved_hires',
  'pages/overlays',
  'reports',
] as const;

export function resolveDefaultDwgWorkspacesDir(): string {
  if (process.env.DWG_WORKSPACES_DIR) {
    return path.resolve(process.env.DWG_WORKSPACES_DIR);
  }
  return path.resolve(__dirname, '../../../dwg_workspaces');
}

function slotToKey(slot: DwgSlot): DwgSlotKey {
  return slot === 'slDwg' ? 'sl' : 'approved';
}

function keyToSlot(slotKey: DwgSlotKey): DwgSlot {
  return slotKey === 'sl' ? 'slDwg' : 'approvedDwg';
}

function emptyFindingCounts() {
  return {
    supplyLineImpact: 0,
    localConstructionOnly: 0,
    requiresReview: 0,
  };
}

function assertValidPageNumber(pageNumber: number, label = 'page number'): void {
  if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > 5000) {
    throw new InvalidWorkspaceIdError(`Invalid ${label}.`);
  }
}

function buildDwgSlotDirs(projectDir: string, slot: DwgSlot) {
  const key = slotToKey(slot);
  return {
    rawDir: path.join(projectDir, 'files', `${key}_raw`),
    dxfDir: path.join(projectDir, 'files', `${key}_dxf`),
    thumbsDir: path.join(projectDir, 'pages', key),
    hiresDir: path.join(projectDir, 'pages', `${key}_hires`),
  };
}

function buildDeclaredRoster(
  declared?: { expectedCount: number; declaredNames: string[] }
): GadDeclaredElevatorRoster | undefined {
  if (!declared) return undefined;
  const cleanedNames = declared.declaredNames.map((n) => n.trim()).filter((n) => n.length > 0);
  const expectedCount =
    Number.isInteger(declared.expectedCount) && declared.expectedCount >= 0
      ? declared.expectedCount
      : cleanedNames.length;
  return {
    expectedCount,
    declaredNames: cleanedNames,
    updatedAt: new Date().toISOString(),
  };
}

function buildActiveDiscoveryInputs(
  projectDir: string,
  slot: DwgSlot,
  meta: DwgSlotMetadata
) {
  const { dxfDir } = buildDwgSlotDirs(projectDir, slot);
  return meta.sheets
    .filter(
      (sheet) =>
        !sheet.effectiveSkipped &&
        sheet.healthStatus !== 'CONVERSION_FAILED' &&
        Boolean(sheet.storedDxfFilename)
    )
    .map((sheet) => ({
      pageNumber: sheet.pageNumber,
      originalFilename: sheet.originalFilename,
      dxfPath: path.join(dxfDir, sheet.storedDxfFilename!),
    }));
}

function buildMappedLiftMap(mapping: GadProjectMapping, slotKey: DwgSlotKey): Map<number, string[]> {
  const map = new Map<number, Set<string>>();
  for (const pair of mapping.sheetPairs) {
    if (pair.resolutionStatus === 'INTENTIONALLY_OMITTED') continue;
    const pages = slotKey === 'sl' ? pair.slPageNumbers : pair.approvedPageNumbers;
    for (const pno of pages) {
      let set = map.get(pno);
      if (!set) {
        set = new Set<string>();
        map.set(pno, set);
      }
      for (const eid of pair.coveredElevators) {
        set.add(eid);
      }
    }
  }
  const out = new Map<number, string[]>();
  for (const [pno, set] of map.entries()) {
    out.set(pno, Array.from(set).sort());
  }
  return out;
}

function buildExtractionInputsForSlot(
  projectDir: string,
  slot: DwgSlot,
  meta: DwgSlotMetadata,
  mapping: GadProjectMapping
): DwgExtractSheetInput[] {
  const slotKey = slotToKey(slot);
  const { dxfDir } = buildDwgSlotDirs(projectDir, slot);
  const discByPage = new Map((meta.discovery ?? []).map((d) => [d.pageNumber, d]));
  const mappedLiftMap = buildMappedLiftMap(mapping, slotKey);

  const selectedPages = new Set<number>();
  for (const pair of mapping.sheetPairs) {
    if (pair.resolutionStatus === 'INTENTIONALLY_OMITTED') continue;
    const pages = slotKey === 'sl' ? pair.slPageNumbers : pair.approvedPageNumbers;
    for (const pno of pages) selectedPages.add(pno);
  }

  return meta.sheets
    .filter(
      (sheet) =>
        !sheet.effectiveSkipped &&
        sheet.healthStatus !== 'CONVERSION_FAILED' &&
        Boolean(sheet.storedDxfFilename) &&
        (selectedPages.size === 0 || selectedPages.has(sheet.pageNumber))
    )
    .map((sheet) => {
      const disc = discByPage.get(sheet.pageNumber);
      const liftIds =
        disc && disc.elevatorIds.length > 0
          ? disc.elevatorIds
          : mappedLiftMap.get(sheet.pageNumber) ?? [];
      return {
        pageNumber: sheet.pageNumber,
        sheetCategory: disc?.sheetCategory ?? 'UNKNOWN_NEEDS_REVIEW',
        sheetCode: disc?.sheetCode ?? null,
        subViews: disc?.subViews ?? [],
        elevatorIds: liftIds,
        dxfPath: path.join(dxfDir, sheet.storedDxfFilename!),
      };
    });
}

function computeCadSignalSummary(results: DwgProjectComparisonResult): DwgCadSignalSummary {
  return {
    dimensionOverrides: results.cadSignals.dimensionOverrides.length,
    revClouds: results.cadSignals.revClouds.length,
    noteDiffs: results.cadSignals.noteDiffs.length,
    healthAlerts: results.cadSignals.healthAlerts.length,
  };
}

export class DwgWorkspaceStore {
  readonly baseDir: string;
  private readonly fsOps: WorkspaceFilesystem;
  private readonly progressTracker = new GadProgressTracker();
  private readonly inFlightHiRes = new Map<string, Promise<string | null>>();
  private readonly inFlightOverlay = new Map<string, Promise<string | null>>();

  constructor(baseDir = resolveDefaultDwgWorkspacesDir()) {
    this.baseDir = path.resolve(baseDir);
    this.fsOps = new WorkspaceFilesystem(this.baseDir);
  }

  resolveProjectDir(projectId: string): string {
    return this.fsOps.resolveProjectDir(projectId);
  }

  getProgress(projectId: string): GadProgressEvent {
    this.resolveProjectDir(projectId);
    return this.progressTracker.getSnapshot(projectId);
  }

  subscribeProgress(projectId: string, listener: (event: GadProgressEvent) => void): () => void {
    this.resolveProjectDir(projectId);
    return this.progressTracker.subscribe(projectId, listener);
  }

  private async ensureProjectSubdirs(projectDir: string): Promise<void> {
    await Promise.all(
      DWG_WORKSPACE_SUBDIRS.map((rel) =>
        fs.mkdir(path.join(projectDir, rel), { recursive: true })
      )
    );
  }

  private async clearDownstreamDiscoveryMappingResults(projectDir: string): Promise<void> {
    await Promise.all([
      this.fsOps.clearDownstreamMappingAndResults(projectDir),
      fs.rm(path.join(projectDir, 'pages', 'overlays'), { recursive: true, force: true }),
    ]);
    await fs.mkdir(path.join(projectDir, 'pages', 'overlays'), { recursive: true });
  }

  private resetDerivedWorkspaceState(workspace: DwgProjectWorkspace, keepRoster = false): void {
    if (!keepRoster) {
      delete workspace.rosterVerification;
    }
    delete workspace.discoverySummary;
    delete workspace.mappingSummary;
    delete workspace.extractionSummary;
    delete workspace.cadSignalSummary;
    workspace.ms2Verdict = 'PENDING';
    workspace.findingCounts = emptyFindingCounts();
  }

  async createProject(input: CreateDwgProjectInput): Promise<DwgProjectWorkspace> {
    await this.fsOps.ensureBaseDir();

    const trimmedName = input.projectName.trim();
    const projectId = buildProjectSlug(trimmedName);
    const projectDir = this.resolveProjectDir(projectId);

    await fs.mkdir(projectDir, { recursive: false });
    await this.ensureProjectSubdirs(projectDir);

    const now = new Date().toISOString();
    const declaredRoster = buildDeclaredRoster(input.declaredRoster);
    const workspace: DwgProjectWorkspace = {
      projectId,
      projectName: trimmedName,
      towerOrScope: (input.towerOrScope ?? '').trim(),
      referenceNo: (input.referenceNo ?? '').trim(),
      stage: 'CREATED',
      createdAt: now,
      updatedAt: now,
      files: {
        slDwg: null,
        approvedDwg: null,
      },
      ...(declaredRoster ? { declaredRoster } : {}),
      ms2Verdict: 'PENDING',
      findingCounts: emptyFindingCounts(),
    };

    await this.fsOps.writeJsonAtomic(this.fsOps.getMetadataPath(projectDir), workspace);
    return workspace;
  }

  async listProjects(): Promise<DwgProjectWorkspace[]> {
    await this.fsOps.ensureBaseDir();
    const entries = await fs.readdir(this.baseDir, { withFileTypes: true });
    const projects: DwgProjectWorkspace[] = [];

    for (const entry of entries) {
      if (!entry.isDirectory() || !PROJECT_ID_PATTERN.test(entry.name)) {
        continue;
      }
      const projectDir = path.join(this.baseDir, entry.name);
      const parsed = await this.fsOps.readJsonOptional<DwgProjectWorkspace>(
        this.fsOps.getMetadataPath(projectDir)
      );
      if (parsed && parsed.projectId === entry.name) {
        projects.push(parsed);
      }
    }

    projects.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return projects;
  }

  async getProject(projectId: string): Promise<DwgProjectWorkspace | null> {
    const projectDir = this.resolveProjectDir(projectId);
    return this.fsOps.readJsonOptional<DwgProjectWorkspace>(
      this.fsOps.getMetadataPath(projectDir)
    );
  }

  async deleteProject(projectId: string): Promise<boolean> {
    return this.fsOps.withProjectLock(projectId, async () => {
      const projectDir = this.resolveProjectDir(projectId);
      try {
        await fs.access(projectDir);
      } catch (err) {
        const nodeErr = err as NodeJS.ErrnoException;
        if (nodeErr?.code === 'ENOENT') {
          return false;
        }
        throw err;
      }
      await fs.rm(projectDir, { recursive: true, force: false });
      this.progressTracker.delete(projectId);
      return true;
    });
  }

  async uploadSlotBundle(
    projectId: string,
    slot: DwgSlot,
    uploadedFiles: Array<{ tempPath: string; originalName: string }>,
    uploadKind: 'ZIP' | 'MULTI_FILE',
    sourceLabel: string,
    ingestWorker: DwgIngestWorker
  ): Promise<DwgProjectWorkspace> {
    return this.fsOps.withProjectLock(projectId, async () => {
      const projectDir = this.resolveProjectDir(projectId);
      const workspace = await this.getProject(projectId);
      if (!workspace) throw new ProjectNotFoundError();

      if (uploadedFiles.length === 0) {
        throw new PdfValidationError('EMPTY_CAD_UPLOAD', 'No CAD files were uploaded.', 400);
      }

      await this.ensureProjectSubdirs(projectDir);
      const { rawDir, dxfDir, thumbsDir, hiresDir } = buildDwgSlotDirs(projectDir, slot);

      this.progressTracker.start(
        projectId,
        'UPLOAD_INSPECT',
        Math.max(1, uploadedFiles.length),
        `Ingesting ${slot === 'slDwg' ? 'Supply-Line' : 'Customer-Approved'} CAD files...`,
        'UNPACK'
      );

      try {
        await fs.rm(hiresDir, { recursive: true, force: true });
        await fs.mkdir(hiresDir, { recursive: true });

        const ingested = await ingestWorker.ingestSlot(
          {
            slot,
            uploadedFiles,
            outFilesDir: rawDir,
            outDxfDir: dxfDir,
            outThumbsDir: thumbsDir,
            renderThumbnails: true,
          },
          (evt) => {
            this.progressTracker.update(projectId, {
              phase: evt.phase,
              percent: mapRangePercent(evt.current, evt.total, 5, 92),
              current: evt.current,
              total: evt.total,
              message: evt.message,
              pageNumber: evt.pageNumber,
              sheetCode: evt.sheetCode,
            });
          }
        );

        const now = new Date().toISOString();
        const metadata: DwgSlotMetadata = {
          uploadedAt: now,
          uploadKind: ingested.uploadKind ?? uploadKind,
          sourceLabel,
          totalFilesReceived: ingested.totalFilesReceived,
          activeSheetCount: ingested.activeSheetCount,
          ignoredFiles: ingested.ignoredFiles,
          sheets: ingested.sheets,
        };

        workspace.files[slot] = metadata;
        if (slot === 'slDwg' && workspace.files.approvedDwg) {
          delete workspace.files.approvedDwg.discovery;
        } else if (slot === 'approvedDwg' && workspace.files.slDwg) {
          delete workspace.files.slDwg.discovery;
        }

        await this.clearDownstreamDiscoveryMappingResults(projectDir);
        this.resetDerivedWorkspaceState(workspace, false);
        workspace.stage =
          workspace.files.slDwg && workspace.files.approvedDwg ? 'TRIAGED' : 'FILES_UPLOADED';
        workspace.updatedAt = now;

        await this.fsOps.writeJsonAtomic(this.fsOps.getMetadataPath(projectDir), workspace);
        this.progressTracker.complete(
          projectId,
          `Ingested ${ingested.sheets.length} sheet(s) for ${slot === 'slDwg' ? 'Supply-Line' : 'Customer-Approved'}.`
        );
        return workspace;
      } catch (err) {
        this.progressTracker.fail(
          projectId,
          err instanceof PdfValidationError ? err.code : 'DWG_INGEST_FAILED',
          err instanceof Error ? err.message : 'CAD ingest failed.'
        );
        throw err;
      }
    });
  }

  async updateSheetOverride(
    projectId: string,
    input: {
      slot: DwgSlot;
      pageNumber: number;
      manualOverride: 'INCLUDE' | 'SKIP' | null;
    }
  ): Promise<DwgProjectWorkspace> {
    return this.fsOps.withProjectLock(projectId, async () => {
      const projectDir = this.resolveProjectDir(projectId);
      const workspace = await this.getProject(projectId);
      if (!workspace) throw new ProjectNotFoundError();

      const slotMeta = workspace.files[input.slot];
      if (!slotMeta) {
        throw new PdfValidationError(
          'MISSING_DWG_SLOT',
          `Slot "${input.slot}" has not been uploaded yet.`,
          400
        );
      }

      const sheet = slotMeta.sheets.find((s) => s.pageNumber === input.pageNumber);
      if (!sheet) {
        throw new PdfValidationError(
          'SHEET_NOT_FOUND',
          `Sheet page ${input.pageNumber} was not found in "${input.slot}".`,
          404
        );
      }

      sheet.manualOverride = input.manualOverride;
      sheet.effectiveSkipped =
        input.manualOverride === 'SKIP'
          ? true
          : input.manualOverride === 'INCLUDE'
            ? false
            : sheet.healthStatus === 'CONVERSION_FAILED';

      slotMeta.activeSheetCount = slotMeta.sheets.filter((s) => !s.effectiveSkipped).length;
      if (workspace.files.slDwg) delete workspace.files.slDwg.discovery;
      if (workspace.files.approvedDwg) delete workspace.files.approvedDwg.discovery;

      await this.clearDownstreamDiscoveryMappingResults(projectDir);
      this.resetDerivedWorkspaceState(workspace, false);
      workspace.stage =
        workspace.files.slDwg && workspace.files.approvedDwg ? 'TRIAGED' : 'FILES_UPLOADED';
      workspace.updatedAt = new Date().toISOString();

      await this.fsOps.writeJsonAtomic(this.fsOps.getMetadataPath(projectDir), workspace);
      return workspace;
    });
  }

  async updateDeclaredRoster(
    projectId: string,
    declared: { expectedCount: number; declaredNames: string[] }
  ): Promise<DwgProjectWorkspace> {
    return this.fsOps.withProjectLock(projectId, async () => {
      const projectDir = this.resolveProjectDir(projectId);
      const workspace = await this.getProject(projectId);
      if (!workspace) throw new ProjectNotFoundError();

      workspace.declaredRoster = buildDeclaredRoster(declared);
      await this.clearDownstreamDiscoveryMappingResults(projectDir);
      this.resetDerivedWorkspaceState(workspace, false);
      workspace.stage =
        workspace.files.slDwg && workspace.files.approvedDwg
          ? 'TRIAGED'
          : workspace.files.slDwg || workspace.files.approvedDwg
            ? 'FILES_UPLOADED'
            : 'CREATED';
      workspace.updatedAt = new Date().toISOString();

      await this.fsOps.writeJsonAtomic(this.fsOps.getMetadataPath(projectDir), workspace);
      return workspace;
    });
  }

  async scanGSheetsForRoster(
    projectId: string,
    discoveryWorker: DwgDiscoveryWorker
  ): Promise<{ project: DwgProjectWorkspace; rosterVerification: GadRosterVerificationState }> {
    return this.fsOps.withProjectLock(projectId, async () => {
      const projectDir = this.resolveProjectDir(projectId);
      const workspace = await this.getProject(projectId);
      if (!workspace) throw new ProjectNotFoundError();

      const slMeta = workspace.files.slDwg;
      const appMeta = workspace.files.approvedDwg;
      if (!slMeta || !appMeta) {
        throw new PdfValidationError(
          'MISSING_DWG_FILES',
          'Both Supply-Line and Customer-Approved CAD bundles are required before scanning G-Sheets.',
          400
        );
      }

      const slInputs = buildActiveDiscoveryInputs(projectDir, 'slDwg', slMeta);
      const appInputs = buildActiveDiscoveryInputs(projectDir, 'approvedDwg', appMeta);

      this.progressTracker.start(
        projectId,
        'GSHEET_SCAN',
        Math.max(1, slInputs.length + appInputs.length),
        'Scanning G-Sheet title blocks for elevator roster...',
        'GSHEET_SCAN_SL'
      );

      try {
        const slRes = await discoveryWorker.discover(
          { mode: 'G_SHEETS_ONLY', sheets: slInputs },
          (evt) => {
            this.progressTracker.update(projectId, {
              phase: evt.phase,
              percent: mapRangePercent(evt.current, evt.total, 5, 48),
              current: evt.current,
              total: evt.total,
              message: evt.message,
              pageNumber: evt.pageNumber,
              sheetCode: evt.sheetCode,
            });
          }
        );

        const appRes = await discoveryWorker.discover(
          { mode: 'G_SHEETS_ONLY', sheets: appInputs },
          (evt) => {
            this.progressTracker.update(projectId, {
              phase: evt.phase,
              percent: mapRangePercent(evt.current, evt.total, 50, 92),
              current: evt.current,
              total: evt.total,
              message: evt.message,
              pageNumber: evt.pageNumber,
              sheetCode: evt.sheetCode,
            });
          }
        );

        const emptyScan = {
          totalActivePagesChecked: 0,
          gSheetPages: [],
          detectedElevators: [],
          sapByElevator: {},
          warnings: [],
        };
        const slScan = slRes.scan ?? emptyScan;
        const appScan = appRes.scan ?? emptyScan;

        const now = new Date().toISOString();
        const rosterVerification = reconcileDeclaredRoster(
          workspace.declaredRoster,
          slScan,
          appScan,
          now
        );

        workspace.rosterVerification = rosterVerification;
        workspace.updatedAt = now;
        await this.fsOps.writeJsonAtomic(this.fsOps.getMetadataPath(projectDir), workspace);
        this.progressTracker.complete(projectId, 'G-Sheet roster scan complete.');
        return { project: workspace, rosterVerification };
      } catch (err) {
        this.progressTracker.fail(
          projectId,
          err instanceof PdfValidationError ? err.code : 'DWG_GSHEET_SCAN_FAILED',
          err instanceof Error ? err.message : 'G-Sheet roster scan failed.'
        );
        throw err;
      }
    });
  }

  async confirmRoster(
    projectId: string,
    decisions: GadRosterDecisionInput[]
  ): Promise<DwgProjectWorkspace> {
    return this.fsOps.withProjectLock(projectId, async () => {
      const projectDir = this.resolveProjectDir(projectId);
      const workspace = await this.getProject(projectId);
      if (!workspace) throw new ProjectNotFoundError();

      if (!workspace.rosterVerification) {
        throw new PdfValidationError(
          'ROSTER_SCAN_REQUIRED',
          'Scan G-Sheets before confirming the elevator roster.',
          400
        );
      }

      const { confirmedRoster, resolvedItems } = buildConfirmedRosterFromDecisions(
        workspace.rosterVerification,
        decisions
      );
      const now = new Date().toISOString();
      workspace.rosterVerification = {
        ...workspace.rosterVerification,
        status: 'CONFIRMED',
        confirmedAt: now,
        items: resolvedItems,
        confirmedRoster,
      };

      await this.clearDownstreamDiscoveryMappingResults(projectDir);
      this.resetDerivedWorkspaceState(workspace, true);
      workspace.stage = 'TRIAGED';
      workspace.updatedAt = now;

      await this.fsOps.writeJsonAtomic(this.fsOps.getMetadataPath(projectDir), workspace);
      return workspace;
    });
  }

  async discoverAndProposeMapping(
    projectId: string,
    discoveryWorker: DwgDiscoveryWorker
  ): Promise<{ project: DwgProjectWorkspace; mapping: GadProjectMapping }> {
    return this.fsOps.withProjectLock(projectId, async () => {
      const projectDir = this.resolveProjectDir(projectId);
      const workspace = await this.getProject(projectId);
      if (!workspace) throw new ProjectNotFoundError();

      const slMeta = workspace.files.slDwg;
      const appMeta = workspace.files.approvedDwg;
      if (!slMeta || !appMeta) {
        throw new PdfValidationError(
          'MISSING_DWG_FILES',
          'Both Supply-Line and Customer-Approved CAD bundles are required before discovery.',
          400
        );
      }

      const slInputs = buildActiveDiscoveryInputs(projectDir, 'slDwg', slMeta);
      const appInputs = buildActiveDiscoveryInputs(projectDir, 'approvedDwg', appMeta);
      const confirmedRoster: GadConfirmedElevatorEntry[] | undefined =
        workspace.rosterVerification?.status === 'CONFIRMED'
          ? workspace.rosterVerification.confirmedRoster
          : undefined;

      this.progressTracker.start(
        projectId,
        'DISCOVERY_AND_PROPOSE',
        Math.max(1, slInputs.length + appInputs.length),
        'Discovering DWG sheets and proposing mappings...',
        'DISCOVER_SL'
      );

      try {
        const slRes = await discoveryWorker.discover(
          { mode: 'FULL', sheets: slInputs, confirmedRoster },
          (evt) => {
            this.progressTracker.update(projectId, {
              phase: evt.phase,
              percent: mapRangePercent(evt.current, evt.total, 5, 48),
              current: evt.current,
              total: evt.total,
              message: evt.message,
              pageNumber: evt.pageNumber,
              sheetCode: evt.sheetCode,
            });
          }
        );
        const appRes = await discoveryWorker.discover(
          { mode: 'FULL', sheets: appInputs, confirmedRoster },
          (evt) => {
            this.progressTracker.update(projectId, {
              phase: evt.phase,
              percent: mapRangePercent(evt.current, evt.total, 50, 90),
              current: evt.current,
              total: evt.total,
              message: evt.message,
              pageNumber: evt.pageNumber,
              sheetCode: evt.sheetCode,
            });
          }
        );

        const slDiscovery: GadPageDiscovery[] = slRes.pages ?? [];
        const appDiscovery: GadPageDiscovery[] = appRes.pages ?? [];

        slMeta.discovery = slDiscovery;
        appMeta.discovery = appDiscovery;

        const now = new Date().toISOString();
        const mapping = proposeProjectMapping(slDiscovery, appDiscovery, confirmedRoster);

        await this.fsOps.clearDownstreamResultsOnly(projectDir);
        await fs.rm(path.join(projectDir, 'pages', 'overlays'), { recursive: true, force: true });
        await fs.mkdir(path.join(projectDir, 'pages', 'overlays'), { recursive: true });
        await this.fsOps.writeJsonAtomic(this.fsOps.getMappingPath(projectDir), mapping);

        workspace.discoverySummary = computeDiscoverySummary(slDiscovery, appDiscovery, now);
        workspace.mappingSummary = computeMappingSummary(mapping, now);
        delete workspace.extractionSummary;
        delete workspace.cadSignalSummary;
        workspace.stage = 'DISCOVERED';
        workspace.ms2Verdict = 'PENDING';
        workspace.findingCounts = emptyFindingCounts();
        workspace.updatedAt = now;

        await this.fsOps.writeJsonAtomic(this.fsOps.getMetadataPath(projectDir), workspace);
        this.progressTracker.complete(
          projectId,
          `Discovery complete: ${mapping.sheetPairs.length} sheet pair(s) proposed.`
        );
        return { project: workspace, mapping };
      } catch (err) {
        this.progressTracker.fail(
          projectId,
          err instanceof PdfValidationError ? err.code : 'DWG_DISCOVERY_FAILED',
          err instanceof Error ? err.message : 'DWG discovery failed.'
        );
        throw err;
      }
    });
  }

  async getMapping(projectId: string): Promise<GadProjectMapping | null> {
    const projectDir = this.resolveProjectDir(projectId);
    const workspace = await this.getProject(projectId);
    if (!workspace) throw new ProjectNotFoundError();
    return this.fsOps.readJsonOptional<GadProjectMapping>(
      this.fsOps.getMappingPath(projectDir)
    );
  }

  async saveMapping(
    projectId: string,
    mapping: GadProjectMapping
  ): Promise<{ project: DwgProjectWorkspace; mapping: GadProjectMapping }> {
    return this.fsOps.withProjectLock(projectId, async () => {
      const projectDir = this.resolveProjectDir(projectId);
      const workspace = await this.getProject(projectId);
      if (!workspace) throw new ProjectNotFoundError();

      const existing = await this.fsOps.readJsonOptional<GadProjectMapping>(
        this.fsOps.getMappingPath(projectDir)
      );
      const now = new Date().toISOString();
      const nextMapping: GadProjectMapping = {
        ...mapping,
        version: (existing?.version ?? 0) + 1,
        lockedAt: mapping.locked ? mapping.lockedAt ?? now : null,
      };

      await this.fsOps.writeJsonAtomic(this.fsOps.getMappingPath(projectDir), nextMapping);
      await this.fsOps.clearDownstreamResultsOnly(projectDir);

      workspace.mappingSummary = computeMappingSummary(nextMapping, now);
      delete workspace.extractionSummary;
      delete workspace.cadSignalSummary;
      workspace.stage = nextMapping.locked ? 'MAPPED' : 'DISCOVERED';
      workspace.ms2Verdict = 'PENDING';
      workspace.findingCounts = emptyFindingCounts();
      workspace.updatedAt = now;

      await this.fsOps.writeJsonAtomic(this.fsOps.getMetadataPath(projectDir), workspace);
      return { project: workspace, mapping: nextMapping };
    });
  }

  async analyzeProject(
    projectId: string,
    extractionWorker: DwgExtractionWorker
  ): Promise<{
    project: DwgProjectWorkspace;
    extraction: DwgProjectExtractionData;
    results: DwgProjectComparisonResult;
  }> {
    return this.fsOps.withProjectLock(projectId, async () => {
      const projectDir = this.resolveProjectDir(projectId);
      const workspace = await this.getProject(projectId);
      if (!workspace) throw new ProjectNotFoundError();

      const slMeta = workspace.files.slDwg;
      const appMeta = workspace.files.approvedDwg;
      if (!slMeta || !appMeta) {
        throw new PdfValidationError(
          'MISSING_DWG_FILES',
          'Both Supply-Line and Customer-Approved CAD bundles are required before analysis.',
          400
        );
      }

      const mapping = await this.fsOps.readJsonOptional<GadProjectMapping>(
        this.fsOps.getMappingPath(projectDir)
      );
      if (!mapping || !mapping.locked) {
        throw new PdfValidationError(
          'MAPPING_NOT_LOCKED',
          'Confirm and lock the Mapping Gate before running DWG comparison.',
          400
        );
      }

      const slSheets = buildExtractionInputsForSlot(projectDir, 'slDwg', slMeta, mapping);
      const appSheets = buildExtractionInputsForSlot(projectDir, 'approvedDwg', appMeta, mapping);

      this.progressTracker.start(
        projectId,
        'EXTRACT_AND_COMPARE',
        Math.max(1, slSheets.length + appSheets.length),
        'Extracting CAD specifications, schedules, and safety signals...',
        'EXTRACT_SL_PAGE'
      );

      try {
        const extracted = await extractionWorker.extract(
          { slSheets, approvedSheets: appSheets },
          (evt) => {
            this.progressTracker.update(projectId, {
              phase: evt.phase,
              percent: mapRangePercent(evt.current, evt.total, 5, 82),
              current: evt.current,
              total: evt.total,
              message: evt.message,
              pageNumber: evt.pageNumber,
              sheetCode: evt.sheetCode,
            });
          }
        );

        const existingExtraction = await this.fsOps.readJsonOptional<DwgProjectExtractionData>(
          this.fsOps.getExtractionPath(projectDir)
        );
        const existingResults = await this.fsOps.readJsonOptional<DwgProjectComparisonResult>(
          this.fsOps.getResultsPath(projectDir)
        );
        const now = new Date().toISOString();

        const slStats = countExtractionStats(extracted.slPages);
        const appStats = countExtractionStats(extracted.approvedPages);
        const extractionSummary: GadExtractionSummary = {
          extractedAt: now,
          mappingVersion: mapping.version,
          slPagesExtracted: extracted.slPages.length,
          approvedPagesExtracted: extracted.approvedPages.length,
          specParamCount: slStats.specParams + appStats.specParams,
          dimensionCalloutCount: slStats.dims + appStats.dims,
          floorChartCount: slStats.charts + appStats.charts,
          digitalAnnotationCount: slStats.annots + appStats.annots,
        };

        const extraction: DwgProjectExtractionData = {
          version: (existingExtraction?.version ?? 0) + 1,
          mappingVersion: mapping.version,
          extractedAt: now,
          slPages: extracted.slPages,
          approvedPages: extracted.approvedPages,
          slCadExtras: extracted.slCadExtras,
          approvedCadExtras: extracted.approvedCadExtras,
          summary: extractionSummary,
        };

        this.progressTracker.update(projectId, {
          phase: 'COMPARE',
          percent: 88,
          message: 'Running deterministic MS2 comparison and CAD signal checks...',
        });

        const results = runDwgDeterministicComparison({
          mapping,
          extraction,
          slDiscovery: slMeta.discovery ?? [],
          approvedDiscovery: appMeta.discovery ?? [],
          slSheets: slMeta.sheets,
          approvedSheets: appMeta.sheets,
          previousVersion: existingResults?.version,
        });

        await this.fsOps.writeJsonAtomic(this.fsOps.getExtractionPath(projectDir), extraction);
        await this.fsOps.writeJsonAtomic(this.fsOps.getResultsPath(projectDir), results);

        workspace.extractionSummary = extractionSummary;
        workspace.cadSignalSummary = computeCadSignalSummary(results);
        workspace.ms2Verdict = results.ms2Verdict;
        workspace.findingCounts = results.findingCounts;
        workspace.stage = 'COMPARED';
        workspace.updatedAt = now;

        await this.fsOps.writeJsonAtomic(this.fsOps.getMetadataPath(projectDir), workspace);
        this.progressTracker.complete(
          projectId,
          `DWG comparison complete — MS2 verdict: ${results.ms2Verdict}.`
        );
        return { project: workspace, extraction, results };
      } catch (err) {
        this.progressTracker.fail(
          projectId,
          err instanceof PdfValidationError ? err.code : 'DWG_ANALYSIS_FAILED',
          err instanceof Error ? err.message : 'DWG analysis failed.'
        );
        throw err;
      }
    });
  }

  async getExtraction(projectId: string): Promise<DwgProjectExtractionData | null> {
    const projectDir = this.resolveProjectDir(projectId);
    const workspace = await this.getProject(projectId);
    if (!workspace) throw new ProjectNotFoundError();
    return this.fsOps.readJsonOptional<DwgProjectExtractionData>(
      this.fsOps.getExtractionPath(projectDir)
    );
  }

  async getResults(projectId: string): Promise<DwgProjectComparisonResult | null> {
    const projectDir = this.resolveProjectDir(projectId);
    const workspace = await this.getProject(projectId);
    if (!workspace) throw new ProjectNotFoundError();
    return this.fsOps.readJsonOptional<DwgProjectComparisonResult>(
      this.fsOps.getResultsPath(projectDir)
    );
  }

  async updateFindingSignOff(
    projectId: string,
    findingId: string,
    input: { decision: GadEngineerSignOff['decision']; comment?: string }
  ): Promise<{ project: DwgProjectWorkspace; results: DwgProjectComparisonResult }> {
    return this.fsOps.withProjectLock(projectId, async () => {
      const projectDir = this.resolveProjectDir(projectId);
      const workspace = await this.getProject(projectId);
      if (!workspace) throw new ProjectNotFoundError();

      const results = await this.fsOps.readJsonOptional<DwgProjectComparisonResult>(
        this.fsOps.getResultsPath(projectDir)
      );
      if (!results) {
        throw new PdfValidationError(
          'RESULTS_NOT_FOUND',
          'Run DWG comparison before signing off findings.',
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

      const baseUpdated = {
        ...results,
        ms2Verdict,
        findingCounts,
        findings: updatedFindings,
      };
      const updatedResults: DwgProjectComparisonResult = {
        ...baseUpdated,
        actionSummary: buildProjectActionSummary(baseUpdated),
      };

      const updatedWorkspace: DwgProjectWorkspace = {
        ...workspace,
        updatedAt: new Date().toISOString(),
        ms2Verdict,
        findingCounts,
      };

      await this.fsOps.writeJsonAtomic(this.fsOps.getResultsPath(projectDir), updatedResults);
      await this.fsOps.writeJsonAtomic(this.fsOps.getMetadataPath(projectDir), updatedWorkspace);
      return { project: updatedWorkspace, results: updatedResults };
    });
  }

  async verifyTableRow(
    projectId: string,
    rowId: string,
    input: {
      decision: GadRowVerifyDecision;
      correctedSlValue?: string | null;
      correctedApprovedValue?: string | null;
      comment?: string;
    }
  ): Promise<{ project: DwgProjectWorkspace; results: DwgProjectComparisonResult }> {
    return this.fsOps.withProjectLock(projectId, async () => {
      const projectDir = this.resolveProjectDir(projectId);
      const workspace = await this.getProject(projectId);
      if (!workspace) throw new ProjectNotFoundError();

      const results = await this.fsOps.readJsonOptional<DwgProjectComparisonResult>(
        this.fsOps.getResultsPath(projectDir)
      );
      if (!results) {
        throw new PdfValidationError(
          'RESULTS_NOT_FOUND',
          'Run DWG comparison before verifying table rows.',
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
      const nextStatus = input.decision === 'CONFIRMED_SL_IMPACT' ? 'MISMATCH' : 'MATCH';

      const updatedFindings = [...results.findings];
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
                  ? 'Verified match (value corrected) in Elevator Table'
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

      const updatedRows = targetTable.rows.map((r, idx) =>
        idx === foundRowIdx
          ? {
              ...targetRow,
              slValue: nextSlValue,
              approvedValue: nextApprovedValue,
              status: nextStatus as typeof targetRow.status,
              linkedFindingId: nextLinkedFindingId,
              override,
            }
          : r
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
      const baseUpdated = {
        ...results,
        ms2Verdict,
        findingCounts,
        findings: updatedFindings,
        elevatorTables: updatedTables,
      };
      const updatedResults: DwgProjectComparisonResult = {
        ...baseUpdated,
        actionSummary: buildProjectActionSummary(baseUpdated),
      };

      const updatedWorkspace: DwgProjectWorkspace = {
        ...workspace,
        updatedAt: now,
        ms2Verdict,
        findingCounts,
      };

      await this.fsOps.writeJsonAtomic(this.fsOps.getResultsPath(projectDir), updatedResults);
      await this.fsOps.writeJsonAtomic(this.fsOps.getMetadataPath(projectDir), updatedWorkspace);
      return { project: updatedWorkspace, results: updatedResults };
    });
  }

  async resolveThumbnailPath(
    projectId: string,
    slotKey: DwgSlotKey,
    pageNumber: number,
    variant: 'raw' | 'normalized' | 'hires' = 'raw'
  ): Promise<string | null> {
    assertValidPageNumber(pageNumber, 'page number for thumbnail');
    const projectDir = this.resolveProjectDir(projectId);
    const subdir = variant === 'hires' ? `${slotKey}_hires` : slotKey;
    const targetDir = path.resolve(projectDir, 'pages', subdir);
    const filename = `page_${String(pageNumber).padStart(4, '0')}.png`;
    const resolvedPath = path.resolve(targetDir, filename);

    if (!resolvedPath.startsWith(`${targetDir}${path.sep}`)) {
      throw new InvalidWorkspaceIdError('Thumbnail path escapes project directory.');
    }

    try {
      await fs.access(resolvedPath);
      return resolvedPath;
    } catch {
      return null;
    }
  }

  async ensureHiResPageImage(
    projectId: string,
    slotKey: DwgSlotKey,
    pageNumber: number,
    renderWorker: DwgRenderWorker
  ): Promise<string | null> {
    assertValidPageNumber(pageNumber, 'page number for Hi-Res render');
    const cached = await this.resolveThumbnailPath(projectId, slotKey, pageNumber, 'hires');
    if (cached) return cached;

    const inflightKey = `${projectId}:${slotKey}:${pageNumber}`;
    const existing = this.inFlightHiRes.get(inflightKey);
    if (existing) return existing;

    const task = (async () => {
      const projectDir = this.resolveProjectDir(projectId);
      const workspace = await this.getProject(projectId);
      if (!workspace) throw new ProjectNotFoundError();

      const slotMeta = workspace.files[keyToSlot(slotKey)];
      const sheet = slotMeta?.sheets.find((s) => s.pageNumber === pageNumber);
      if (!sheet || !sheet.storedDxfFilename) {
        return null;
      }

      const { dxfDir, hiresDir } = buildDwgSlotDirs(projectDir, keyToSlot(slotKey));
      await fs.mkdir(hiresDir, { recursive: true });
      const dxfPath = path.join(dxfDir, sheet.storedDxfFilename);
      const outPngPath = path.resolve(hiresDir, `page_${String(pageNumber).padStart(4, '0')}.png`);
      if (!outPngPath.startsWith(`${path.resolve(hiresDir)}${path.sep}`)) {
        throw new InvalidWorkspaceIdError('Hi-Res output path escapes project directory.');
      }

      await renderWorker.renderPage({ dxfPath, outPngPath, maxWidth: 2200 });
      return outPngPath;
    })();

    this.inFlightHiRes.set(inflightKey, task);
    try {
      return await task;
    } finally {
      if (this.inFlightHiRes.get(inflightKey) === task) {
        this.inFlightHiRes.delete(inflightKey);
      }
    }
  }

  async ensureOverlayImage(
    projectId: string,
    slPage: number,
    approvedPage: number,
    overlayWorker: DwgOverlayWorker
  ): Promise<string | null> {
    assertValidPageNumber(slPage, 'SL page number for overlay');
    assertValidPageNumber(approvedPage, 'Approved page number for overlay');

    const projectDir = this.resolveProjectDir(projectId);
    const overlaysDir = path.resolve(projectDir, 'pages', 'overlays');
    const filename = `sl_${String(slPage).padStart(4, '0')}_app_${String(approvedPage).padStart(4, '0')}.png`;
    const outPngPath = path.resolve(overlaysDir, filename);
    if (!outPngPath.startsWith(`${overlaysDir}${path.sep}`)) {
      throw new InvalidWorkspaceIdError('Overlay path escapes project directory.');
    }

    try {
      await fs.access(outPngPath);
      return outPngPath;
    } catch {
      // Render on demand below
    }

    const inflightKey = `${projectId}:${slPage}:${approvedPage}`;
    const existing = this.inFlightOverlay.get(inflightKey);
    if (existing) return existing;

    const task = (async () => {
      const workspace = await this.getProject(projectId);
      if (!workspace) throw new ProjectNotFoundError();

      const slSheet = workspace.files.slDwg?.sheets.find((s) => s.pageNumber === slPage);
      const appSheet = workspace.files.approvedDwg?.sheets.find((s) => s.pageNumber === approvedPage);
      if (!slSheet?.storedDxfFilename || !appSheet?.storedDxfFilename) {
        return null;
      }

      const slDxfPath = path.join(projectDir, 'files', 'sl_dxf', slSheet.storedDxfFilename);
      const appDxfPath = path.join(projectDir, 'files', 'approved_dxf', appSheet.storedDxfFilename);
      await fs.mkdir(overlaysDir, { recursive: true });
      await overlayWorker.renderOverlay({
        slDxfPath,
        approvedDxfPath: appDxfPath,
        outPngPath,
        maxWidth: 2200,
      });
      return outPngPath;
    })();

    this.inFlightOverlay.set(inflightKey, task);
    try {
      return await task;
    } finally {
      if (this.inFlightOverlay.get(inflightKey) === task) {
        this.inFlightOverlay.delete(inflightKey);
      }
    }
  }
}

export const defaultDwgWorkspaceStore = new DwgWorkspaceStore();
