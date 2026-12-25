import fs from 'node:fs/promises';
import path from 'node:path';
import {
  CreateGadProjectInput,
  GadElevatorMappingEntry,
  GadEngineerSignOff,
  GadPdfSlot,
  GadPdfSlotKey,
  GadProjectComparisonResult,
  GadProjectExtractionData,
  GadProjectMapping,
  GadProjectRedlineData,
  GadProjectWorkspace,
  GadRosterDecisionInput,
  GadRowVerifyDecision,
  GadSheetPairMapping,
} from '../../types/gad.js';
import { logger } from '../../logging/logger.js';
import { PageTriageWorker } from './pageTriage.service.js';
import { PdfInventoryInspector } from './pdfInventory.service.js';
import { RedlineHunterWorker } from './redlineHunt.service.js';
import { SheetDiscoveryWorker } from './sheetDiscovery.service.js';
import { SpecExtractionWorker } from './specExtraction.service.js';
import { VisionReader } from './visionReader.service.js';
import { InvalidWorkspaceIdError, ProjectNotFoundError } from './workspace/errors.js';
import {
  PROJECT_ID_PATTERN,
  resolveDefaultWorkspacesDir,
  WORKSPACE_SUBDIRS,
  WorkspaceFilesystem,
} from './workspace/filesystem.js';
import {
  ensureHiResPageImageStage,
  runPageTriageStage,
  saveSlotPdfStage,
  saveSlotPdfsStage,
  SlotPdfUploadInput,
  updatePageTriageOverrideStage,
  UploadProgressRange,
} from './workspace/ingestStage.js';
import {
  proposeProjectMappingStage,
  runSheetDiscoveryStage,
  saveProjectMappingStage,
} from './workspace/mappingStage.js';
import {
  confirmRosterStage,
  scanGSheetsForRosterStage,
  updateDeclaredRosterStage,
} from './workspace/rosterStage.js';
import { GadProgressTracker } from './workspace/progressTracker.js';
import {
  runProjectComparisonStage,
  runRedlineHuntStage,
  runSpecExtractionStage,
  updateFindingSignOffStage,
  verifyTableRowStage,
} from './workspace/analysisStage.js';
import { buildProjectSlug } from './workspace/summaries.js';
import { deduplicateRedlineCandidates } from './workspace/redlineDedup.js';

export { InvalidWorkspaceIdError, ProjectNotFoundError, deduplicateRedlineCandidates };

export class GadWorkspaceStore {
  readonly baseDir: string;
  readonly progressTracker = new GadProgressTracker();
  private readonly fsOps: WorkspaceFilesystem;
  private readonly inFlightHiRes = new Map<string, Promise<string | null>>();

  constructor(baseDir: string = resolveDefaultWorkspacesDir()) {
    this.baseDir = path.resolve(baseDir);
    this.fsOps = new WorkspaceFilesystem(this.baseDir);
  }

  resolveProjectDir(projectId: string): string {
    return this.fsOps.resolveProjectDir(projectId);
  }

  async createProject(input: CreateGadProjectInput): Promise<GadProjectWorkspace> {
    await this.fsOps.ensureBaseDir();

    const projectId = buildProjectSlug(input.projectName);
    const projectDir = this.resolveProjectDir(projectId);

    await fs.mkdir(projectDir, { recursive: false });
    await Promise.all(
      WORKSPACE_SUBDIRS.map((subDir) =>
        fs.mkdir(path.join(projectDir, subDir), { recursive: true })
      )
    );

    const now = new Date().toISOString();
    const workspace: GadProjectWorkspace = {
      projectId,
      projectName: input.projectName.trim(),
      towerOrScope: (input.towerOrScope ?? '').trim(),
      referenceNo: (input.referenceNo ?? '').trim(),
      stage: 'CREATED',
      createdAt: now,
      updatedAt: now,
      files: {
        slPdf: null,
        approvedPdf: null,
      },
      ...(input.declaredRoster
        ? {
            declaredRoster: {
              expectedCount: input.declaredRoster.expectedCount,
              declaredNames: input.declaredRoster.declaredNames.map((n) => n.trim()),
              updatedAt: now,
            },
          }
        : {}),
      ms2Verdict: 'PENDING',
      findingCounts: {
        supplyLineImpact: 0,
        localConstructionOnly: 0,
        requiresReview: 0,
      },
    };

    await this.fsOps.writeJsonAtomic(this.fsOps.getMetadataPath(projectDir), workspace);
    return workspace;
  }

  async getProject(projectId: string): Promise<GadProjectWorkspace | null> {
    const projectDir = this.resolveProjectDir(projectId);
    return this.fsOps.readJsonOptional<GadProjectWorkspace>(
      this.fsOps.getMetadataPath(projectDir)
    );
  }

  async listProjects(): Promise<GadProjectWorkspace[]> {
    await this.fsOps.ensureBaseDir();
    const entries = await fs.readdir(this.baseDir, { withFileTypes: true });
    const projects: GadProjectWorkspace[] = [];

    for (const entry of entries) {
      if (!entry.isDirectory() || !PROJECT_ID_PATTERN.test(entry.name)) {
        continue;
      }
      try {
        const project = await this.getProject(entry.name);
        if (project) {
          projects.push(project);
        }
      } catch (err) {
        logger.warn('Skipping unreadable GAD workspace metadata', {
          event: 'gad.workspace.metadata_corrupt',
          projectId: entry.name,
          errorName: err instanceof Error ? err.name : 'UnknownError',
        });
      }
    }

    projects.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return projects;
  }

  async saveSlotPdfs(
    projectId: string,
    entries: SlotPdfUploadInput[],
    inspector: PdfInventoryInspector,
    progressRange?: UploadProgressRange
  ): Promise<GadProjectWorkspace> {
    return this.fsOps.withProjectLock(projectId, () =>
      saveSlotPdfsStage(
        this.fsOps,
        (id) => this.getProject(id),
        projectId,
        entries,
        inspector,
        this.progressTracker,
        progressRange
      )
    );
  }

  async saveSlotPdf(
    projectId: string,
    slot: GadPdfSlot,
    file: { originalName: string; buffer?: Buffer; filePath?: string; sizeBytes?: number },
    inspector: PdfInventoryInspector,
    progressRange?: UploadProgressRange
  ): Promise<GadProjectWorkspace> {
    return this.saveSlotPdfs(projectId, [{ slot, file }], inspector, progressRange);
  }

  async runPageTriage(
    projectId: string,
    triageWorker: PageTriageWorker
  ): Promise<GadProjectWorkspace> {
    return this.fsOps.withProjectLock(projectId, () =>
      runPageTriageStage(
        this.fsOps,
        (id) => this.getProject(id),
        projectId,
        triageWorker,
        { tracker: this.progressTracker, startPct: 5, endPct: 96, manageLifecycle: true }
      )
    );
  }

  async updatePageTriageOverride(
    projectId: string,
    input: {
      slot: GadPdfSlot;
      pageNumber: number;
      manualOverride?: 'INCLUDE' | 'SKIP' | null;
      rotationDeg?: 0 | 90 | 180 | 270;
    },
    triageWorker: PageTriageWorker
  ): Promise<GadProjectWorkspace> {
    return this.fsOps.withProjectLock(projectId, () =>
      updatePageTriageOverrideStage(
        this.fsOps,
        (id) => this.getProject(id),
        projectId,
        input,
        triageWorker
      )
    );
  }

  async updateDeclaredRoster(
    projectId: string,
    input: { expectedCount: number; declaredNames: string[] }
  ): Promise<GadProjectWorkspace> {
    return this.fsOps.withProjectLock(projectId, () =>
      updateDeclaredRosterStage(this.fsOps, (id) => this.getProject(id), projectId, input)
    );
  }

  async scanGSheetsForRoster(
    projectId: string,
    discoveryWorker: SheetDiscoveryWorker,
    triageWorker: PageTriageWorker
  ): Promise<GadProjectWorkspace> {
    return this.fsOps.withProjectLock(projectId, () =>
      scanGSheetsForRosterStage(
        this.fsOps,
        (id) => this.getProject(id),
        projectId,
        discoveryWorker,
        triageWorker,
        this.progressTracker
      )
    );
  }

  async confirmRoster(
    projectId: string,
    decisions: GadRosterDecisionInput[]
  ): Promise<GadProjectWorkspace> {
    return this.fsOps.withProjectLock(projectId, () =>
      confirmRosterStage(this.fsOps, (id) => this.getProject(id), projectId, decisions)
    );
  }

  async runSheetDiscovery(
    projectId: string,
    discoveryWorker: SheetDiscoveryWorker
  ): Promise<GadProjectWorkspace> {
    return this.fsOps.withProjectLock(projectId, () =>
      runSheetDiscoveryStage(
        this.fsOps,
        (id) => this.getProject(id),
        projectId,
        discoveryWorker,
        { tracker: this.progressTracker, startPct: 5, endPct: 90, manageLifecycle: true }
      )
    );
  }

  async runDiscoverAndPropose(
    projectId: string,
    discoveryWorker: SheetDiscoveryWorker
  ): Promise<{
    project: GadProjectWorkspace;
    mapping: GadProjectMapping;
  }> {
    return this.fsOps.withProjectLock(projectId, async () => {
      this.progressTracker.start(
        projectId,
        'DISCOVERY_AND_PROPOSE',
        3,
        'Discovering sheets & views across Supply-Line PDF...',
        'DISCOVER_PASS1_PAGE'
      );
      try {
        await runSheetDiscoveryStage(
          this.fsOps,
          (id) => this.getProject(id),
          projectId,
          discoveryWorker,
          { tracker: this.progressTracker, startPct: 5, endPct: 90, manageLifecycle: false }
        );
        this.progressTracker.update(projectId, {
          phase: 'PROPOSE_MAPPING',
          percent: 93,
          message: 'Pairing Supply-Line & Customer-Approved sheets...',
        });
        const proposed = await proposeProjectMappingStage(
          this.fsOps,
          (id) => this.getProject(id),
          (id) => this.getProjectMapping(id),
          projectId
        );
        this.progressTracker.complete(projectId, 'Sheet discovery & mapping proposal complete.');
        return proposed;
      } catch (err) {
        this.progressTracker.fail(
          projectId,
          err instanceof Error && 'code' in err ? String((err as { code?: string }).code ?? 'DISCOVER_PROPOSE_FAILED') : 'DISCOVER_PROPOSE_FAILED',
          err instanceof Error ? err.message : 'Discovery & mapping proposal failed.'
        );
        throw err;
      }
    });
  }

  async runExtractAndCompare(
    projectId: string,
    specWorker: SpecExtractionWorker
  ): Promise<{
    project: GadProjectWorkspace;
    extraction: GadProjectExtractionData;
    results: GadProjectComparisonResult;
  }> {
    return this.fsOps.withProjectLock(projectId, async () => {
      this.progressTracker.start(
        projectId,
        'EXTRACT_AND_COMPARE',
        4,
        'Preparing Supply-Line & Customer-Approved sheets for extraction...',
        'EXTRACT_SL_PAGE'
      );
      try {
        const { extraction } = await runSpecExtractionStage(
          this.fsOps,
          (id) => this.getProject(id),
          (id) => this.getProjectMapping(id),
          (id) => this.getProjectExtraction(id),
          projectId,
          specWorker,
          { tracker: this.progressTracker, startPct: 5, endPct: 85, manageLifecycle: false }
        );
        this.progressTracker.update(projectId, {
          phase: 'COMPARE_FLEET',
          percent: 88,
          message: 'Running deterministic fleet comparison & Floor-Chart checks...',
        });
        const { project, results } = await runProjectComparisonStage(
          this.fsOps,
          (id) => this.getProject(id),
          (id) => this.getProjectMapping(id),
          (id) => this.getProjectExtraction(id),
          (id) => this.getProjectRedlines(id),
          (id) => this.getProjectResults(id),
          projectId
        );
        this.progressTracker.update(projectId, {
          phase: 'BUILD_SUMMARY',
          percent: 96,
          message: 'Saving MS2 Action Summary & results...',
        });
        this.progressTracker.complete(projectId, 'Analysis & MS2 comparison complete.');
        return { project, extraction, results };
      } catch (err) {
        this.progressTracker.fail(
          projectId,
          err instanceof Error && 'code' in err ? String((err as { code?: string }).code ?? 'ANALYZE_FAILED') : 'ANALYZE_FAILED',
          err instanceof Error ? err.message : 'Extraction & comparison failed.'
        );
        throw err;
      }
    });
  }

  async proposeProjectMappingFile(projectId: string): Promise<{
    project: GadProjectWorkspace;
    mapping: GadProjectMapping;
  }> {
    return this.fsOps.withProjectLock(projectId, () =>
      proposeProjectMappingStage(
        this.fsOps,
        (id) => this.getProject(id),
        (id) => this.getProjectMapping(id),
        projectId
      )
    );
  }

  async getProjectMapping(projectId: string): Promise<GadProjectMapping | null> {
    const projectDir = this.resolveProjectDir(projectId);
    const workspace = await this.getProject(projectId);
    if (!workspace) {
      throw new ProjectNotFoundError();
    }
    return this.fsOps.readJsonOptional<GadProjectMapping>(
      this.fsOps.getMappingPath(projectDir)
    );
  }

  async saveProjectMapping(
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
    return this.fsOps.withProjectLock(projectId, () =>
      saveProjectMappingStage(
        this.fsOps,
        (id) => this.getProject(id),
        (id) => this.getProjectMapping(id),
        projectId,
        input
      )
    );
  }

  async runSpecExtraction(
    projectId: string,
    specWorker: SpecExtractionWorker
  ): Promise<{
    project: GadProjectWorkspace;
    extraction: GadProjectExtractionData;
  }> {
    return this.fsOps.withProjectLock(projectId, () =>
      runSpecExtractionStage(
        this.fsOps,
        (id) => this.getProject(id),
        (id) => this.getProjectMapping(id),
        (id) => this.getProjectExtraction(id),
        projectId,
        specWorker,
        { tracker: this.progressTracker, startPct: 5, endPct: 95, manageLifecycle: true }
      )
    );
  }

  async getProjectExtraction(projectId: string): Promise<GadProjectExtractionData | null> {
    const projectDir = this.resolveProjectDir(projectId);
    const workspace = await this.getProject(projectId);
    if (!workspace) {
      throw new ProjectNotFoundError();
    }
    return this.fsOps.readJsonOptional<GadProjectExtractionData>(
      this.fsOps.getExtractionPath(projectDir)
    );
  }

  async runRedlineHunt(
    projectId: string,
    huntWorker: RedlineHunterWorker,
    visionReader: VisionReader
  ): Promise<{
    project: GadProjectWorkspace;
    redlines: GadProjectRedlineData;
  }> {
    return this.fsOps.withProjectLock(projectId, () =>
      runRedlineHuntStage(
        this.fsOps,
        (id) => this.getProject(id),
        (id) => this.getProjectMapping(id),
        (id) => this.getProjectExtraction(id),
        (id) => this.getProjectRedlines(id),
        projectId,
        huntWorker,
        visionReader
      )
    );
  }

  async getProjectRedlines(projectId: string): Promise<GadProjectRedlineData | null> {
    const projectDir = this.resolveProjectDir(projectId);
    const workspace = await this.getProject(projectId);
    if (!workspace) {
      throw new ProjectNotFoundError();
    }
    return this.fsOps.readJsonOptional<GadProjectRedlineData>(
      this.fsOps.getRedlinesPath(projectDir)
    );
  }

  async resolveCropPath(projectId: string, filename: string): Promise<string | null> {
    return this.fsOps.resolveCropPath(projectId, filename);
  }

  async runProjectComparison(projectId: string): Promise<{
    project: GadProjectWorkspace;
    results: GadProjectComparisonResult;
  }> {
    return this.fsOps.withProjectLock(projectId, () =>
      runProjectComparisonStage(
        this.fsOps,
        (id) => this.getProject(id),
        (id) => this.getProjectMapping(id),
        (id) => this.getProjectExtraction(id),
        (id) => this.getProjectRedlines(id),
        (id) => this.getProjectResults(id),
        projectId
      )
    );
  }

  async getProjectResults(projectId: string): Promise<GadProjectComparisonResult | null> {
    const projectDir = this.resolveProjectDir(projectId);
    const workspace = await this.getProject(projectId);
    if (!workspace) {
      throw new ProjectNotFoundError();
    }
    return this.fsOps.readJsonOptional<GadProjectComparisonResult>(
      this.fsOps.getResultsPath(projectDir)
    );
  }

  async updateFindingSignOff(
    projectId: string,
    findingId: string,
    input: { decision: GadEngineerSignOff['decision']; comment?: string }
  ): Promise<{ project: GadProjectWorkspace; results: GadProjectComparisonResult }> {
    return this.fsOps.withProjectLock(projectId, () =>
      updateFindingSignOffStage(
        this.fsOps,
        (id) => this.getProject(id),
        (id) => this.getProjectResults(id),
        projectId,
        findingId,
        input
      )
    );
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
  ): Promise<{ project: GadProjectWorkspace; results: GadProjectComparisonResult }> {
    return this.fsOps.withProjectLock(projectId, () =>
      verifyTableRowStage(
        this.fsOps,
        (id) => this.getProject(id),
        (id) => this.getProjectResults(id),
        projectId,
        rowId,
        input
      )
    );
  }

  async resolveThumbnailPath(
    projectId: string,
    slotKey: GadPdfSlotKey,
    pageNumber: number,
    variant: 'raw' | 'normalized' | 'hires' = 'raw'
  ): Promise<string | null> {
    return this.fsOps.resolveThumbnailPath(projectId, slotKey, pageNumber, variant);
  }

  async ensureHiResPageImage(
    projectId: string,
    slotKey: GadPdfSlotKey,
    pageNumber: number,
    triageWorker: PageTriageWorker
  ): Promise<string | null> {
    return ensureHiResPageImageStage(
      this.fsOps,
      this.inFlightHiRes,
      (id) => this.getProject(id),
      projectId,
      slotKey,
      pageNumber,
      triageWorker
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
}
