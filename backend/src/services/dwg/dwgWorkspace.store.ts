import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { logger } from '../../logging/logger.js';
import type {
  GadComparisonFinding,
  GadConfirmedElevatorEntry,
  GadDeclaredElevatorRoster,
  GadElevatorMappingEntry,
  GadEngineerSignOff,
  GadExtractionSummary,
  GadPageDiscovery,
  GadProjectMapping,
  GadRosterDecisionInput,
  GadRosterVerificationState,
  GadRowVerificationOverride,
  GadRowVerifyDecision,
  GadSheetPairMapping,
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
import { PythonWorkerError, sanitizeWorkerText } from '../gads/pythonWorker.js';
import {
  buildConfirmedRosterFromDecisions,
  reconcileDeclaredRoster,
  scopeConfirmedRosterForSlot,
} from '../gads/rosterReconciliation.js';
import {
  InvalidWorkspaceIdError,
  ProjectNotFoundError,
} from '../gads/workspace/errors.js';
import {
  assertSufficientDiskSpace,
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
import {
  assertPageRangeValid,
  reconcilePairKindAndStatus,
} from '../gads/workspace/mappingStage.js';
import { syncElevatorTablesForFindingSignOff } from '../gads/workspace/analysisStage.js';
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
  if (process.env.KONE_APP_DATA_DIR) {
    return path.resolve(process.env.KONE_APP_DATA_DIR, 'dwg_workspaces');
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
      relativePath: sheet.relativePath ?? sheet.originalFilename,
      dxfPath: path.join(dxfDir, sheet.storedDxfFilename!),
      layoutName: sheet.layoutName ?? null,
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

const MSL_EXTRACT_CATEGORIES = new Set([
  'CAR_INTERIOR_DRAWING',
  'COP_DRAWING',
  'LANDING_DRAWING',
]);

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
        selectedPages.has(sheet.pageNumber)
    )
    .map((sheet) => {
      const disc = discByPage.get(sheet.pageNumber);
      const mappedLifts = mappedLiftMap.get(sheet.pageNumber) ?? [];
      const liftIds =
        mappedLifts.length > 0
          ? mappedLifts
          : disc?.elevatorIds ?? [];
      return {
        pageNumber: sheet.pageNumber,
        sheetCategory: disc?.sheetCategory ?? 'UNKNOWN_NEEDS_REVIEW',
        sheetCode: disc?.sheetCode ?? null,
        subViews: disc?.subViews ?? [],
        elevatorIds: liftIds,
        dxfPath: path.join(dxfDir, sheet.storedDxfFilename!),
        layoutName: sheet.layoutName ?? null,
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
      this.fsOps.clearDownstreamMappingAndResults(projectDir, { createCropsDir: false }),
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
      try {
        const parsed = await this.fsOps.readJsonOptional<DwgProjectWorkspace>(
          this.fsOps.getMetadataPath(projectDir)
        );
        if (parsed && parsed.projectId === entry.name && typeof parsed.updatedAt === 'string') {
          projects.push(parsed);
        }
      } catch (err) {
        logger.warn('Skipping DWG workspace with unreadable or corrupt metadata', {
          event: 'dwg.workspace.metadata_corrupt',
          projectId: entry.name,
          errorName: err instanceof Error ? err.name : 'UnknownError',
        });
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

  async uploadSlotBundles(
    projectId: string,
    entries: Array<{
      slot: DwgSlot;
      uploadedFiles: Array<{ tempPath: string; originalName: string }>;
      uploadKind: 'ZIP' | 'MULTI_FILE';
      sourceLabel: string;
    }>,
    ingestWorker: DwgIngestWorker,
    progressRange?: {
      startPercent: number;
      endPercent: number;
      manageStart?: boolean;
      manageComplete?: boolean;
    }
  ): Promise<DwgProjectWorkspace> {
    return this.fsOps.withProjectLock(projectId, async () => {
      const projectDir = this.resolveProjectDir(projectId);
      const workspace = await this.getProject(projectId);
      if (!workspace) throw new ProjectNotFoundError();

      if (entries.length === 0) {
        throw new PdfValidationError('EMPTY_CAD_UPLOAD', 'No CAD files were uploaded.', 400);
      }
      // Pre-validate every slot entry before touching disk or starting progress.
      // For MULTI_FILE folder uploads, auto-ignore non-CAD files (.bak, .dwl, .pdf, etc.) matching ZIP behavior.
      const normalizedEntries = entries.map((entry) => {
        if (entry.uploadKind === 'ZIP') {
          return entry;
        }
        const filtered = entry.uploadedFiles.filter((f) => {
          const ext = path.extname(f.originalName || f.tempPath).toLowerCase();
          return ext === '.dwg' || ext === '.dxf' || ext === '.zip';
        });
        return { ...entry, uploadedFiles: filtered };
      });
      try {
        let totalUploadBytes = 0;
        for (const entry of normalizedEntries) {
          if (entry.uploadedFiles.length === 0) {
            throw new PdfValidationError(
              'UNSUPPORTED_CAD_FORMAT',
              'No valid .dwg, .dxf, or .zip CAD files were found in the upload.',
              400
            );
          }
          for (const f of entry.uploadedFiles) {
            try {
              const st = await fs.stat(f.tempPath);
              totalUploadBytes += st.size;
            } catch {
              // Missing temp file will fail downstream with normal ingest error
            }
          }
        }
        await assertSufficientDiskSpace(projectDir, totalUploadBytes * 3);
      } catch (err) {
        this.progressTracker.fail(
          projectId,
          err instanceof PdfValidationError ? err.code : 'DWG_INGEST_FAILED',
          err instanceof Error ? sanitizeWorkerText(err.message) : 'CAD upload failed validation.'
        );
        throw err;
      }

      const effectiveEntries = normalizedEntries;

      await this.ensureProjectSubdirs(projectDir);
      const nonce = crypto.randomBytes(6).toString('hex');
      const allSwapPairs: Array<{
        staged: string;
        target: string;
        backup: string;
        hadTarget: boolean;
        touched: boolean;
        restored: boolean;
      }> = [];

      const stagedSlots = effectiveEntries.map((entry) => {
        const { rawDir, dxfDir, thumbsDir, hiresDir } = buildDwgSlotDirs(projectDir, entry.slot);
        const swapPairs = [
          {
            staged: `${rawDir}.${nonce}.tmp`,
            target: rawDir,
            backup: `${rawDir}.${nonce}.bak`,
            hadTarget: false,
            touched: false,
            restored: false,
          },
          {
            staged: `${dxfDir}.${nonce}.tmp`,
            target: dxfDir,
            backup: `${dxfDir}.${nonce}.bak`,
            hadTarget: false,
            touched: false,
            restored: false,
          },
          {
            staged: `${thumbsDir}.${nonce}.tmp`,
            target: thumbsDir,
            backup: `${thumbsDir}.${nonce}.bak`,
            hadTarget: false,
            touched: false,
            restored: false,
          },
        ];
        allSwapPairs.push(...swapPairs);
        return {
          ...entry,
          hiresDir,
          swapPairs,
          ingested: null as Awaited<ReturnType<DwgIngestWorker['ingestSlot']>> | null,
        };
      });

      const startPercent = progressRange?.startPercent ?? 5;
      const endPercent = progressRange?.endPercent ?? 92;
      const manageStart = progressRange?.manageStart !== false;
      const manageComplete = progressRange?.manageComplete !== false;
      const totalFiles = effectiveEntries.reduce((sum, e) => sum + e.uploadedFiles.length, 0);

      if (manageStart) {
        this.progressTracker.start(
          projectId,
          'UPLOAD_INSPECT',
          Math.max(1, totalFiles),
          `Ingesting ${effectiveEntries.map((e) => (e.slot === 'slDwg' ? 'Supply-Line' : 'Customer-Approved')).join(' & ')} CAD files...`,
          'UNPACK'
        );
      }

      const rollbackSwaps = async (): Promise<void> => {
        for (const pair of [...allSwapPairs].reverse()) {
          if (!pair.touched) continue;
          await fs.rm(pair.target, { recursive: true, force: true }).catch(() => undefined);
          if (pair.hadTarget) {
            try {
              await this.fsOps.renameWithRetry(pair.backup, pair.target);
              pair.restored = true;
            } catch {
              pair.restored = false;
            }
          }
        }
      };

      let committed = false;
      try {
        await Promise.all(
          allSwapPairs.map((pair) => fs.mkdir(pair.staged, { recursive: true }))
        );

        const span = endPercent - startPercent;
        for (let i = 0; i < stagedSlots.length; i += 1) {
          const item = stagedSlots[i]!;
          const slotStart = Math.round(startPercent + (span * i) / stagedSlots.length);
          const slotEnd = Math.round(startPercent + (span * (i + 1)) / stagedSlots.length);

          item.ingested = await ingestWorker.ingestSlot(
            {
              slot: item.slot,
              uploadedFiles: item.uploadedFiles,
              outFilesDir: item.swapPairs[0]!.staged,
              outDxfDir: item.swapPairs[1]!.staged,
              outThumbsDir: item.swapPairs[2]!.staged,
              renderThumbnails: true,
            },
            (evt) => {
              this.progressTracker.update(projectId, {
                phase: evt.phase,
                percent: mapRangePercent(evt.current, evt.total, slotStart, slotEnd),
                current: evt.current,
                total: evt.total,
                message: evt.message,
                pageNumber: evt.pageNumber,
                sheetCode: evt.sheetCode,
              });
            }
          );
        }

        // All slots succeeded ingestion; swap staged directories and persist workspace atomically.
        for (const pair of allSwapPairs) {
          pair.hadTarget = await fs
            .access(pair.target)
            .then(() => true)
            .catch(() => false);
          if (pair.hadTarget) {
            await fs.rm(pair.backup, { recursive: true, force: true });
            await this.fsOps.renameWithRetry(pair.target, pair.backup);
          }
          pair.touched = true;
          await this.fsOps.renameWithRetry(pair.staged, pair.target);
        }

        const now = new Date().toISOString();
        const uploadedSlotSet = new Set(stagedSlots.map((s) => s.slot));
        for (const item of stagedSlots) {
          const ingested = item.ingested!;
          const metadata: DwgSlotMetadata = {
            uploadedAt: now,
            uploadKind: ingested.uploadKind ?? item.uploadKind,
            sourceLabel: item.sourceLabel,
            totalFilesReceived: ingested.totalFilesReceived,
            activeSheetCount: ingested.activeSheetCount,
            ignoredFiles: ingested.ignoredFiles,
            sheets: ingested.sheets,
          };
          workspace.files[item.slot] = metadata;
        }

        if (uploadedSlotSet.has('slDwg') && !uploadedSlotSet.has('approvedDwg') && workspace.files.approvedDwg) {
          delete workspace.files.approvedDwg.discovery;
        } else if (uploadedSlotSet.has('approvedDwg') && !uploadedSlotSet.has('slDwg') && workspace.files.slDwg) {
          delete workspace.files.slDwg.discovery;
        }

        this.resetDerivedWorkspaceState(workspace, false);
        workspace.stage =
          workspace.files.slDwg && workspace.files.approvedDwg ? 'TRIAGED' : 'FILES_UPLOADED';
        workspace.updatedAt = now;

        // Commit workspace.json BEFORE deleting downstream artifacts so a write failure keeps prior state intact.
        await this.fsOps.writeJsonAtomic(this.fsOps.getMetadataPath(projectDir), workspace);
        committed = true;

        for (const item of stagedSlots) {
          await fs.rm(item.hiresDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
          await fs.mkdir(item.hiresDir, { recursive: true });
        }
        await this.clearDownstreamDiscoveryMappingResults(projectDir);
        if (manageComplete) {
          const summary = stagedSlots
            .map(
              (s) =>
                `${s.ingested!.sheets.length} sheet(s) for ${s.slot === 'slDwg' ? 'Supply-Line' : 'Customer-Approved'}`
            )
            .join(', ');
          this.progressTracker.complete(projectId, `Ingested ${summary}.`);
        }
        return workspace;
      } catch (err) {
        if (!committed) {
          await rollbackSwaps();
        }
        this.progressTracker.fail(
          projectId,
          err instanceof PdfValidationError || err instanceof PythonWorkerError
            ? err.code
            : 'DWG_INGEST_FAILED',
          err instanceof Error ? sanitizeWorkerText(err.message) : 'CAD ingest failed.'
        );
        throw err;
      } finally {
        await Promise.all(
          allSwapPairs.flatMap((pair) => {
            const ops: Promise<void>[] = [
              fs.rm(pair.staged, { recursive: true, force: true }).catch(() => undefined),
            ];
            if (committed || !pair.hadTarget || !pair.touched || pair.restored) {
              ops.push(
                fs.rm(pair.backup, { recursive: true, force: true }).catch(() => undefined)
              );
            }
            return ops;
          })
        );
      }
    });
  }

  async uploadSlotBundle(
    projectId: string,
    slot: DwgSlot,
    uploadedFiles: Array<{ tempPath: string; originalName: string }>,
    uploadKind: 'ZIP' | 'MULTI_FILE',
    sourceLabel: string,
    ingestWorker: DwgIngestWorker,
    progressRange?: {
      startPercent: number;
      endPercent: number;
      manageStart?: boolean;
      manageComplete?: boolean;
    }
  ): Promise<DwgProjectWorkspace> {
    return this.uploadSlotBundles(
      projectId,
      [{ slot, uploadedFiles, uploadKind, sourceLabel }],
      ingestWorker,
      progressRange
    );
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

      if (input.manualOverride === 'INCLUDE' && sheet.healthStatus === 'CONVERSION_FAILED') {
        throw new PdfValidationError(
          'CANNOT_INCLUDE_FAILED_SHEET',
          `Sheet page ${input.pageNumber} failed CAD conversion and cannot be included.`,
          400
        );
      }

      sheet.manualOverride = input.manualOverride;
      sheet.effectiveSkipped =
        sheet.healthStatus === 'CONVERSION_FAILED' || input.manualOverride === 'SKIP';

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
      if (workspace.files.slDwg) delete workspace.files.slDwg.discovery;
      if (workspace.files.approvedDwg) delete workspace.files.approvedDwg.discovery;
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

        await this.clearDownstreamDiscoveryMappingResults(projectDir);
        this.resetDerivedWorkspaceState(workspace, true);
        if (workspace.files.slDwg) delete workspace.files.slDwg.discovery;
        if (workspace.files.approvedDwg) delete workspace.files.approvedDwg.discovery;
        workspace.rosterVerification = rosterVerification;
        workspace.stage = 'ROSTER_PENDING';
        workspace.updatedAt = now;
        await this.fsOps.writeJsonAtomic(this.fsOps.getMetadataPath(projectDir), workspace);
        this.progressTracker.complete(projectId, 'G-Sheet roster scan complete.');
        return { project: workspace, rosterVerification };
      } catch (err) {
        this.progressTracker.fail(
          projectId,
          err instanceof PdfValidationError || err instanceof PythonWorkerError
            ? err.code
            : 'DWG_GSHEET_SCAN_FAILED',
          err instanceof Error
            ? sanitizeWorkerText(err.message)
            : 'G-Sheet roster scan failed.'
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
      if (workspace.files.slDwg) delete workspace.files.slDwg.discovery;
      if (workspace.files.approvedDwg) delete workspace.files.approvedDwg.discovery;
      workspace.stage = 'ROSTER_CONFIRMED';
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
          {
            mode: 'FULL',
            sheets: slInputs,
            confirmedRoster: scopeConfirmedRosterForSlot(confirmedRoster, 'sl'),
          },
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
          {
            mode: 'FULL',
            sheets: appInputs,
            confirmedRoster: scopeConfirmedRosterForSlot(confirmedRoster, 'approved'),
          },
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
        const existingMapping = await this.fsOps.readJsonOptional<GadProjectMapping>(
          this.fsOps.getMappingPath(projectDir)
        );
        const mapping = proposeProjectMapping(slDiscovery, appDiscovery, confirmedRoster);
        mapping.version = existingMapping ? existingMapping.version + 1 : 1;

        await this.fsOps.clearDownstreamResultsOnly(projectDir, { createCropsDir: false });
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
          err instanceof PdfValidationError || err instanceof PythonWorkerError
            ? err.code
            : 'DWG_DISCOVERY_FAILED',
          err instanceof Error
            ? sanitizeWorkerText(err.message)
            : 'DWG discovery failed.'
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

      const slMeta = workspace.files.slDwg;
      const appMeta = workspace.files.approvedDwg;
      if (!slMeta?.discovery || !appMeta?.discovery) {
        throw new PdfValidationError(
          'DISCOVERY_NOT_RUN',
          'Sheet classification and elevator discovery must be completed before saving a mapping.',
          400
        );
      }

      const slMaxPage = slMeta.sheets.length;
      const appMaxPage = appMeta.sheets.length;

      const seenElevators = new Set<string>();
      const sanitizedElevators: GadElevatorMappingEntry[] = mapping.elevators.map((entry) => {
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
      const sanitizedPairs: GadSheetPairMapping[] = mapping.sheetPairs.map((pair) => {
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
          mapping.locked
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

      const existing = await this.fsOps.readJsonOptional<GadProjectMapping>(
        this.fsOps.getMappingPath(projectDir)
      );
      const now = new Date().toISOString();
      const nextMapping: GadProjectMapping = {
        version: (existing?.version ?? 0) + 1,
        locked: mapping.locked,
        generatedAt: existing?.generatedAt ?? mapping.generatedAt ?? now,
        lockedAt: mapping.locked ? now : null,
        elevators: sanitizedElevators,
        sheetPairs: sanitizedPairs,
      };

      await this.fsOps.writeJsonAtomic(this.fsOps.getMappingPath(projectDir), nextMapping);
      await this.fsOps.clearDownstreamResultsOnly(projectDir, { createCropsDir: false });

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
      const confirmedRoster: GadConfirmedElevatorEntry[] | undefined =
        workspace.rosterVerification?.status === 'CONFIRMED'
          ? workspace.rosterVerification.confirmedRoster
          : undefined;

      this.progressTracker.start(
        projectId,
        'EXTRACT_AND_COMPARE',
        Math.max(1, slSheets.length + appSheets.length),
        'Extracting CAD specifications, schedules, and safety signals...',
        'EXTRACT_SL_PAGE'
      );

      try {
        const extracted = await extractionWorker.extract(
          {
            slSheets,
            approvedSheets: appSheets,
            slConfirmedRoster: scopeConfirmedRosterForSlot(confirmedRoster, 'sl'),
            approvedConfirmedRoster: scopeConfirmedRosterForSlot(confirmedRoster, 'approved'),
          },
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
          err instanceof PdfValidationError || err instanceof PythonWorkerError
            ? err.code
            : 'DWG_ANALYSIS_FAILED',
          err instanceof Error
            ? sanitizeWorkerText(err.message)
            : 'DWG analysis failed.'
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
      const updatedTables = syncElevatorTablesForFindingSignOff(
        results.elevatorTables,
        findingId,
        signOff
      );

      const baseUpdated = {
        ...results,
        ms2Verdict,
        findingCounts,
        findings: updatedFindings,
        ...(updatedTables ? { elevatorTables: updatedTables } : {}),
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
    if (slotKey !== 'sl' && slotKey !== 'approved') {
      throw new PdfValidationError('INVALID_SLOT', 'Invalid CAD slot key.', 400);
    }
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

    const projectDir = this.resolveProjectDir(projectId);
    const workspace = await this.getProject(projectId);
    if (!workspace) throw new ProjectNotFoundError();

    const slotField = keyToSlot(slotKey);
    const slotMeta = workspace.files[slotField];
    const uploadedAt = slotMeta?.uploadedAt ?? null;
    const sheet = slotMeta?.sheets.find((s) => s.pageNumber === pageNumber);
    if (!sheet || !sheet.storedDxfFilename) {
      return null;
    }

    const inflightKey = `${projectId}:${slotKey}:${pageNumber}:${uploadedAt ?? ''}`;
    const existing = this.inFlightHiRes.get(inflightKey);
    if (existing) return existing;

    const task = (async (): Promise<string | null> => {
      const { dxfDir, hiresDir } = buildDwgSlotDirs(projectDir, slotField);
      const dxfPath = path.join(dxfDir, sheet.storedDxfFilename!);
      const outPngPath = path.resolve(hiresDir, `page_${String(pageNumber).padStart(4, '0')}.png`);
      if (!outPngPath.startsWith(`${path.resolve(hiresDir)}${path.sep}`)) {
        throw new InvalidWorkspaceIdError('Hi-Res output path escapes project directory.');
      }

      const renderTmpDir = path.join(this.baseDir, '.render_tmp');
      await fs.mkdir(renderTmpDir, { recursive: true });
      const tmpPngPath = path.join(
        renderTmpDir,
        `${projectId}_${slotKey}_${pageNumber}_${crypto.randomBytes(4).toString('hex')}.tmp.png`
      );
      try {
        await renderWorker.renderPage({
          dxfPath,
          layoutName: sheet.layoutName ?? null,
          outPngPath: tmpPngPath,
          maxWidth: 2200,
        });

        await this.fsOps.withProjectLock(projectId, async () => {
          const current = await this.getProject(projectId);
          if (!current) {
            throw new ProjectNotFoundError();
          }
          const currentSlot = current.files[slotField];
          if (!currentSlot || currentSlot.uploadedAt !== uploadedAt) {
            throw new PdfValidationError(
              'WORKSPACE_STALE',
              'CAD files changed while rendering the Hi-Res preview. Retry the preview.',
              409
            );
          }
          await fs.mkdir(hiresDir, { recursive: true });
          await this.fsOps.renameWithRetry(tmpPngPath, outPngPath);
        });
        return outPngPath;
      } finally {
        await fs.rm(tmpPngPath, { force: true }).catch(() => undefined);
      }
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

    const workspace = await this.getProject(projectId);
    if (!workspace) throw new ProjectNotFoundError();

    const slMeta = workspace.files.slDwg;
    const appMeta = workspace.files.approvedDwg;
    const slUploadedAt = slMeta?.uploadedAt ?? null;
    const appUploadedAt = appMeta?.uploadedAt ?? null;
    const slSheet = slMeta?.sheets.find((s) => s.pageNumber === slPage);
    const appSheet = appMeta?.sheets.find((s) => s.pageNumber === approvedPage);
    if (!slSheet?.storedDxfFilename || !appSheet?.storedDxfFilename) {
      return null;
    }

    const inflightKey = `${projectId}:${slPage}:${approvedPage}:${slUploadedAt ?? ''}:${appUploadedAt ?? ''}`;
    const existing = this.inFlightOverlay.get(inflightKey);
    if (existing) return existing;

    const task = (async (): Promise<string | null> => {
      const slDxfPath = path.join(projectDir, 'files', 'sl_dxf', slSheet.storedDxfFilename!);
      const appDxfPath = path.join(projectDir, 'files', 'approved_dxf', appSheet.storedDxfFilename!);
      const renderTmpDir = path.join(this.baseDir, '.render_tmp');
      await fs.mkdir(renderTmpDir, { recursive: true });
      const tmpPngPath = path.join(
        renderTmpDir,
        `${projectId}_ov_${slPage}_${approvedPage}_${crypto.randomBytes(4).toString('hex')}.tmp.png`
      );
      try {
        await overlayWorker.renderOverlay({
          slDxfPath,
          approvedDxfPath: appDxfPath,
          slLayoutName: slSheet.layoutName ?? null,
          approvedLayoutName: appSheet.layoutName ?? null,
          outPngPath: tmpPngPath,
          maxWidth: 2200,
        });

        await this.fsOps.withProjectLock(projectId, async () => {
          const current = await this.getProject(projectId);
          if (!current) {
            throw new ProjectNotFoundError();
          }
          const currentSl = current.files.slDwg;
          const currentApp = current.files.approvedDwg;
          if (
            !currentSl ||
            !currentApp ||
            currentSl.uploadedAt !== slUploadedAt ||
            currentApp.uploadedAt !== appUploadedAt
          ) {
            throw new PdfValidationError(
              'WORKSPACE_STALE',
              'CAD files changed while generating the diff overlay. Retry the overlay.',
              409
            );
          }
          await fs.mkdir(overlaysDir, { recursive: true });
          await this.fsOps.renameWithRetry(tmpPngPath, outPngPath);
        });
        return outPngPath;
      } finally {
        await fs.rm(tmpPngPath, { force: true }).catch(() => undefined);
      }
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
