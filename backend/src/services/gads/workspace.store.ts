import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  CreateGadProjectInput,
  GadDiscoverySummary,
  GadElevatorMappingEntry,
  GadEngineerSignOff,
  GadExtractionSummary,
  GadMappingSummary,
  GadPageDiscovery,
  GadPageTriageState,
  GadPdfSlot,
  GadPdfSlotKey,
  GadProjectComparisonResult,
  GadProjectExtractionData,
  GadProjectMapping,
  GadProjectRedlineData,
  GadProjectWorkspace,
  GadRedlineFindingCandidate,
  GadRedlineSummary,
  GadSheetCategory,
  GadSheetPairMapping,
  GadTriageSummary,
} from '../../types/gad.js';
import {
  computeMappingSummary,
  proposeProjectMapping,
} from './mappingProposal.service.js';
import {
  computeVerdictFromFindings,
  runDeterministicComparison,
} from './comparisonEngine.service.js';
import {
  RedlineHunterWorker,
  RedlineHuntPairInput,
} from './redlineHunt.service.js';
import {
  SpecExtractionPageInput,
  SpecExtractionWorker,
} from './specExtraction.service.js';
import { VisionReader } from './visionReader.service.js';
import { PageTriageWorker } from './pageTriage.service.js';
import {
  assertValidPdfBuffer,
  assertValidPdfFile,
  PdfInventoryInspector,
  PdfValidationError,
} from './pdfInventory.service.js';
import { SheetDiscoveryWorker } from './sheetDiscovery.service.js';

const PROJECT_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{2,63}$/;
const WORKSPACE_SUBDIRS = ['files', 'pages', 'crops', 'reports'] as const;
const HIRES_PREVIEW_DIM_PX = 2600;

export class InvalidWorkspaceIdError extends Error {
  readonly code = 'INVALID_PROJECT_ID';

  constructor(message = 'Invalid project workspace identifier.') {
    super(message);
    this.name = 'InvalidWorkspaceIdError';
  }
}

export class ProjectNotFoundError extends Error {
  readonly code = 'PROJECT_NOT_FOUND';

  constructor(message = 'Project workspace not found.') {
    super(message);
    this.name = 'ProjectNotFoundError';
  }
}

function resolveDefaultWorkspacesDir(): string {
  if (process.env.GAD_WORKSPACES_DIR) {
    return path.resolve(process.env.GAD_WORKSPACES_DIR);
  }
  return path.resolve(__dirname, '../../../workspaces');
}

function buildProjectSlug(projectName: string): string {
  const cleaned = projectName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);

  const prefix = cleaned.length >= 2 ? cleaned : 'gad-project';
  const suffix = crypto.randomBytes(4).toString('hex');
  return `${prefix}-${suffix}`;
}

function computeTriageSummary(
  slTriage: GadPageTriageState[] | undefined,
  approvedTriage: GadPageTriageState[] | undefined,
  completedAt: string
): GadTriageSummary {
  const combined = [...(slTriage ?? []), ...(approvedTriage ?? [])];
  let activeDrawingPages = 0;
  let skippedAdminPages = 0;
  let rotatedPagesAdjusted = 0;

  for (const item of combined) {
    if (item.effectiveSkipped) {
      skippedAdminPages += 1;
    } else {
      activeDrawingPages += 1;
    }
    if (item.effectiveRotationDeg !== 0 || Math.abs(item.skewDeg) >= 0.45) {
      rotatedPagesAdjusted += 1;
    }
  }

  return {
    totalPages: combined.length,
    activeDrawingPages,
    skippedAdminPages,
    rotatedPagesAdjusted,
    completedAt,
  };
}

function emptySheetCategoryCounts(): Record<GadSheetCategory, number> {
  return {
    G_SHEET: 0,
    I_SHEET: 0,
    LAYOUT_A_SHEET: 0,
    LAYOUT_B_SHEET: 0,
    FLOOR_CHART: 0,
    LANDING_DRAWING: 0,
    CAR_INTERIOR_DRAWING: 0,
    COP_DRAWING: 0,
    UNKNOWN_NEEDS_REVIEW: 0,
  };
}

function computeDiscoverySummary(
  slDiscovery: GadPageDiscovery[] | undefined,
  approvedDiscovery: GadPageDiscovery[] | undefined,
  completedAt: string
): GadDiscoverySummary {
  const slList = slDiscovery ?? [];
  const appList = approvedDiscovery ?? [];

  const slSheetCounts = emptySheetCategoryCounts();
  const approvedSheetCounts = emptySheetCategoryCounts();

  const slElevSet = new Set<string>();
  const appElevSet = new Set<string>();
  let similarToRuleCount = 0;
  let unknownSheetCount = 0;

  for (const pg of slList) {
    slSheetCounts[pg.sheetCategory] = (slSheetCounts[pg.sheetCategory] ?? 0) + 1;
    if (pg.sheetCategory === 'UNKNOWN_NEEDS_REVIEW') unknownSheetCount += 1;
    similarToRuleCount += pg.similarToRules.length;
    for (const lift of pg.elevatorIds) slElevSet.add(lift);
  }

  for (const pg of appList) {
    approvedSheetCounts[pg.sheetCategory] = (approvedSheetCounts[pg.sheetCategory] ?? 0) + 1;
    if (pg.sheetCategory === 'UNKNOWN_NEEDS_REVIEW') unknownSheetCount += 1;
    similarToRuleCount += pg.similarToRules.length;
    for (const lift of pg.elevatorIds) appElevSet.add(lift);
  }

  const slDiscoveredElevators = Array.from(slElevSet).sort();
  const approvedDiscoveredElevators = Array.from(appElevSet).sort();
  const mergedElevators = Array.from(new Set([...slDiscoveredElevators, ...approvedDiscoveredElevators])).sort();

  return {
    completedAt,
    slDiscoveredElevators,
    approvedDiscoveredElevators,
    mergedElevators,
    slSheetCounts,
    approvedSheetCounts,
    similarToRuleCount,
    unknownSheetCount,
  };
}

export class GadWorkspaceStore {
  readonly baseDir: string;
  private readonly inFlightHiRes = new Map<string, Promise<string | null>>();

  constructor(baseDir: string = resolveDefaultWorkspacesDir()) {
    this.baseDir = path.resolve(baseDir);
  }

  /**
   * Validate projectId syntax and verify the resolved folder never leaves baseDir.
   */
  resolveProjectDir(projectId: string): string {
    if (!PROJECT_ID_PATTERN.test(projectId)) {
      throw new InvalidWorkspaceIdError(
        'Project identifier may only contain lowercase letters, numbers, hyphens, and underscores (3–64 characters).'
      );
    }

    const resolvedDir = path.resolve(this.baseDir, projectId);
    const expectedPrefix = `${this.baseDir}${path.sep}`;
    if (!resolvedDir.startsWith(expectedPrefix)) {
      throw new InvalidWorkspaceIdError('Project path escapes workspace root.');
    }

    return resolvedDir;
  }

  private getMetadataPath(projectDir: string): string {
    return path.join(projectDir, 'workspace.json');
  }

  private getMappingPath(projectDir: string): string {
    return path.join(projectDir, 'mapping.json');
  }

  private getExtractionPath(projectDir: string): string {
    return path.join(projectDir, 'extraction.json');
  }

  private getRedlinesPath(projectDir: string): string {
    return path.join(projectDir, 'redlines.json');
  }

  private getResultsPath(projectDir: string): string {
    return path.join(projectDir, 'results.json');
  }

  private async ensureBaseDir(): Promise<void> {
    await fs.mkdir(this.baseDir, { recursive: true });
  }

  private async writeJsonAtomic(filePath: string, payload: unknown): Promise<void> {
    const tempPath = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    await fs.writeFile(tempPath, JSON.stringify(payload, null, 2), 'utf8');
    await fs.rename(tempPath, filePath);
  }

  private async writeWorkspaceJsonAtomic(
    projectDir: string,
    workspace: GadProjectWorkspace
  ): Promise<void> {
    await this.writeJsonAtomic(this.getMetadataPath(projectDir), workspace);
  }

  private async clearDownstreamResultsOnly(projectDir: string): Promise<void> {
    await Promise.all([
      fs.rm(this.getExtractionPath(projectDir), { force: true }),
      fs.rm(this.getRedlinesPath(projectDir), { force: true }),
      fs.rm(path.join(projectDir, 'results.json'), { force: true }),
      fs.rm(path.join(projectDir, 'crops'), { recursive: true, force: true }),
      fs.rm(path.join(projectDir, 'reports'), { recursive: true, force: true }),
    ]);
    await Promise.all([
      fs.mkdir(path.join(projectDir, 'crops'), { recursive: true }),
      fs.mkdir(path.join(projectDir, 'reports'), { recursive: true }),
    ]);
  }

  private async clearDownstreamMappingAndResults(projectDir: string): Promise<void> {
    await Promise.all([
      fs.rm(this.getMappingPath(projectDir), { force: true }),
      this.clearDownstreamResultsOnly(projectDir),
    ]);
  }

  async createProject(input: CreateGadProjectInput): Promise<GadProjectWorkspace> {
    await this.ensureBaseDir();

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
      ms2Verdict: 'PENDING',
      findingCounts: {
        supplyLineImpact: 0,
        localConstructionOnly: 0,
        requiresReview: 0,
      },
    };

    await this.writeWorkspaceJsonAtomic(projectDir, workspace);
    return workspace;
  }

  async getProject(projectId: string): Promise<GadProjectWorkspace | null> {
    const projectDir = this.resolveProjectDir(projectId);
    const metadataPath = this.getMetadataPath(projectDir);

    try {
      const raw = await fs.readFile(metadataPath, 'utf8');
      return JSON.parse(raw) as GadProjectWorkspace;
    } catch (err) {
      const nodeErr = err as NodeJS.ErrnoException;
      if (nodeErr?.code === 'ENOENT') {
        return null;
      }
      throw err;
    }
  }

  async listProjects(): Promise<GadProjectWorkspace[]> {
    await this.ensureBaseDir();
    const entries = await fs.readdir(this.baseDir, { withFileTypes: true });
    const projects: GadProjectWorkspace[] = [];

    for (const entry of entries) {
      if (!entry.isDirectory() || !PROJECT_ID_PATTERN.test(entry.name)) {
        continue;
      }
      const project = await this.getProject(entry.name);
      if (project) {
        projects.push(project);
      }
    }

    projects.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return projects;
  }

  async saveSlotPdf(
    projectId: string,
    slot: GadPdfSlot,
    file: { originalName: string; buffer?: Buffer; filePath?: string; sizeBytes?: number },
    inspector: PdfInventoryInspector
  ): Promise<GadProjectWorkspace> {
    const projectDir = this.resolveProjectDir(projectId);
    const workspace = await this.getProject(projectId);
    if (!workspace) {
      throw new ProjectNotFoundError();
    }

    let sizeBytes = 0;
    if (file.filePath) {
      sizeBytes = await assertValidPdfFile(file.filePath);
    } else if (file.buffer) {
      assertValidPdfBuffer(file.buffer);
      sizeBytes = file.buffer.length;
    } else {
      throw new PdfValidationError('EMPTY_PDF_FILE', 'Uploaded file is empty.', 400);
    }

    const slotKey: GadPdfSlotKey = slot === 'slPdf' ? 'sl' : 'approved';
    const storedFilename = slot === 'slPdf' ? 'sl.pdf' : 'approved.pdf';
    const nonce = crypto.randomBytes(4).toString('hex');

    const filesDir = path.join(projectDir, 'files');
    const pagesDir = path.join(projectDir, 'pages');
    await Promise.all([
      fs.mkdir(filesDir, { recursive: true }),
      fs.mkdir(pagesDir, { recursive: true }),
    ]);

    const tmpPdfPath = path.join(filesDir, `${slotKey}.${nonce}.tmp.pdf`);
    const tmpThumbsDir = path.join(pagesDir, `${slotKey}.${nonce}.tmp`);
    const targetPdfPath = path.join(filesDir, storedFilename);
    const targetThumbsDir = path.join(pagesDir, slotKey);

    try {
      if (file.filePath) {
        await fs.copyFile(file.filePath, tmpPdfPath);
      } else if (file.buffer) {
        await fs.writeFile(tmpPdfPath, file.buffer);
      }
      const inspection = await inspector.inspectAndRender(tmpPdfPath, tmpThumbsDir);

      // Promote staged PDF and page thumbnails atomically only after inspection passes
      await fs.rename(tmpPdfPath, targetPdfPath);
      await fs.rm(targetThumbsDir, { recursive: true, force: true });
      await fs.rename(tmpThumbsDir, targetThumbsDir);

      // Clear prior normalized & hi-res triage thumbnails when source PDFs change
      await Promise.all([
        fs.rm(path.join(pagesDir, 'sl_norm'), { recursive: true, force: true }),
        fs.rm(path.join(pagesDir, 'approved_norm'), { recursive: true, force: true }),
        fs.rm(path.join(pagesDir, 'sl_hires'), { recursive: true, force: true }),
        fs.rm(path.join(pagesDir, 'approved_hires'), { recursive: true, force: true }),
        this.clearDownstreamMappingAndResults(projectDir),
      ]);

      const now = new Date().toISOString();
      workspace.files[slot] = {
        originalName: path.basename(file.originalName || storedFilename),
        storedFilename,
        sizeBytes: file.sizeBytes ?? sizeBytes,
        pageCount: inspection.pageCount,
        uploadedAt: now,
        producer: inspection.producer,
        creator: inspection.creator,
        documentEncodingSummary: inspection.documentEncodingSummary,
        pages: inspection.pages,
      };

      // Reset triage & discovery across both slots when source PDFs change
      if (slot === 'slPdf' && workspace.files.approvedPdf) {
        delete workspace.files.approvedPdf.triage;
        delete workspace.files.approvedPdf.discovery;
      }
      if (slot === 'approvedPdf' && workspace.files.slPdf) {
        delete workspace.files.slPdf.triage;
        delete workspace.files.slPdf.discovery;
      }
      delete workspace.triageSummary;
      delete workspace.discoverySummary;
      delete workspace.mappingSummary;
      delete workspace.extractionSummary;
      delete workspace.redlineSummary;

      workspace.stage =
        workspace.files.slPdf && workspace.files.approvedPdf ? 'FILES_UPLOADED' : 'CREATED';
      workspace.ms2Verdict = 'PENDING';
      workspace.findingCounts = {
        supplyLineImpact: 0,
        localConstructionOnly: 0,
        requiresReview: 0,
      };
      workspace.updatedAt = now;

      await this.writeWorkspaceJsonAtomic(projectDir, workspace);
      return workspace;
    } finally {
      await Promise.all([
        fs.rm(tmpPdfPath, { force: true }).catch(() => undefined),
        fs.rm(tmpThumbsDir, { recursive: true, force: true }).catch(() => undefined),
      ]);
    }
  }

  async runPageTriage(
    projectId: string,
    triageWorker: PageTriageWorker
  ): Promise<GadProjectWorkspace> {
    const projectDir = this.resolveProjectDir(projectId);
    const workspace = await this.getProject(projectId);
    if (!workspace) {
      throw new ProjectNotFoundError();
    }
    if (!workspace.files.slPdf || !workspace.files.approvedPdf) {
      throw new PdfValidationError(
        'MISSING_PDF_FILES',
        'Both Supply-Line and Customer-Approved PDFs must be uploaded before page triage.',
        400
      );
    }

    const filesDir = path.join(projectDir, 'files');
    const pagesDir = path.join(projectDir, 'pages');
    const slPdfPath = path.join(filesDir, workspace.files.slPdf.storedFilename);
    const approvedPdfPath = path.join(filesDir, workspace.files.approvedPdf.storedFilename);

    const nonce = crypto.randomBytes(4).toString('hex');
    const slTmpDir = path.join(pagesDir, `sl_norm.${nonce}.tmp`);
    const approvedTmpDir = path.join(pagesDir, `approved_norm.${nonce}.tmp`);
    const slTargetDir = path.join(pagesDir, 'sl_norm');
    const approvedTargetDir = path.join(pagesDir, 'approved_norm');

    try {
      const slTriage = await triageWorker.triagePdf(slPdfPath, slTmpDir);
      const approvedTriage = await triageWorker.triagePdf(approvedPdfPath, approvedTmpDir);

      await fs.rm(slTargetDir, { recursive: true, force: true });
      await fs.rename(slTmpDir, slTargetDir);
      await fs.rm(approvedTargetDir, { recursive: true, force: true });
      await fs.rename(approvedTmpDir, approvedTargetDir);
      await Promise.all([
        fs.rm(path.join(pagesDir, 'sl_hires'), { recursive: true, force: true }),
        fs.rm(path.join(pagesDir, 'approved_hires'), { recursive: true, force: true }),
      ]);

      await this.clearDownstreamMappingAndResults(projectDir);

      const now = new Date().toISOString();
      workspace.files.slPdf.triage = slTriage;
      workspace.files.approvedPdf.triage = approvedTriage;
      delete workspace.files.slPdf.discovery;
      delete workspace.files.approvedPdf.discovery;
      delete workspace.discoverySummary;
      delete workspace.mappingSummary;
      delete workspace.extractionSummary;
      delete workspace.redlineSummary;
      workspace.triageSummary = computeTriageSummary(slTriage, approvedTriage, now);
      workspace.stage = 'TRIAGED';
      workspace.ms2Verdict = 'PENDING';
      workspace.findingCounts = {
        supplyLineImpact: 0,
        localConstructionOnly: 0,
        requiresReview: 0,
      };
      workspace.updatedAt = now;

      await this.writeWorkspaceJsonAtomic(projectDir, workspace);
      return workspace;
    } finally {
      await Promise.all([
        fs.rm(slTmpDir, { recursive: true, force: true }).catch(() => undefined),
        fs.rm(approvedTmpDir, { recursive: true, force: true }).catch(() => undefined),
      ]);
    }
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
    const projectDir = this.resolveProjectDir(projectId);
    const workspace = await this.getProject(projectId);
    if (!workspace) {
      throw new ProjectNotFoundError();
    }

    const slotMeta = workspace.files[input.slot];
    if (!slotMeta || !slotMeta.triage) {
      throw new PdfValidationError(
        'TRIAGE_NOT_RUN',
        'Run page cleanup & admin filter before adjusting page triage overrides.',
        400
      );
    }

    const targetPage = slotMeta.triage.find((p) => p.pageNumber === input.pageNumber);
    if (!targetPage) {
      throw new PdfValidationError(
        'INVALID_PAGE_NUMBER',
        `Page ${input.pageNumber} does not exist in selected PDF.`,
        404
      );
    }

    if (input.manualOverride !== undefined) {
      targetPage.manualOverride = input.manualOverride;
      targetPage.effectiveSkipped =
        input.manualOverride === 'SKIP'
          ? true
          : input.manualOverride === 'INCLUDE'
            ? false
            : targetPage.autoSkipped;
    }

    if (input.rotationDeg !== undefined && input.rotationDeg !== targetPage.effectiveRotationDeg) {
      const slotKey: GadPdfSlotKey = input.slot === 'slPdf' ? 'sl' : 'approved';
      const pdfPath = path.join(projectDir, 'files', slotMeta.storedFilename);
      const normDir = path.join(projectDir, 'pages', `${slotKey}_norm`);
      await fs.mkdir(normDir, { recursive: true });
      const outPngPath = path.join(normDir, targetPage.normThumbFilename);
      const tmpPngPath = path.join(
        normDir,
        `${targetPage.normThumbFilename}.${crypto.randomBytes(3).toString('hex')}.tmp.png`
      );

      try {
        await triageWorker.renderSingleNormalizedThumb(
          pdfPath,
          targetPage.pageNumber,
          tmpPngPath,
          input.rotationDeg,
          targetPage.skewDeg
        );
        await fs.rename(tmpPngPath, outPngPath);
        await fs
          .rm(path.join(projectDir, 'pages', `${slotKey}_hires`, targetPage.normThumbFilename), {
            force: true,
          })
          .catch(() => undefined);
        targetPage.effectiveRotationDeg = input.rotationDeg;
      } finally {
        await fs.rm(tmpPngPath, { force: true }).catch(() => undefined);
      }
    }

    const now = new Date().toISOString();
    workspace.triageSummary = computeTriageSummary(
      workspace.files.slPdf?.triage,
      workspace.files.approvedPdf?.triage,
      now
    );

    if (
      workspace.stage === 'DISCOVERED' ||
      workspace.stage === 'MAPPED' ||
      workspace.stage === 'EXTRACTED' ||
      workspace.stage === 'REDLINES_HUNTED' ||
      workspace.stage === 'COMPARED'
    ) {
      await this.clearDownstreamMappingAndResults(projectDir);
      if (workspace.files.slPdf) delete workspace.files.slPdf.discovery;
      if (workspace.files.approvedPdf) delete workspace.files.approvedPdf.discovery;
      delete workspace.discoverySummary;
      delete workspace.mappingSummary;
      delete workspace.extractionSummary;
      delete workspace.redlineSummary;
      workspace.stage = 'TRIAGED';
    }
    workspace.ms2Verdict = 'PENDING';
    workspace.updatedAt = now;

    await this.writeWorkspaceJsonAtomic(projectDir, workspace);
    return workspace;
  }

  async runSheetDiscovery(
    projectId: string,
    discoveryWorker: SheetDiscoveryWorker
  ): Promise<GadProjectWorkspace> {
    const projectDir = this.resolveProjectDir(projectId);
    const workspace = await this.getProject(projectId);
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

    const slDiscovery = await discoveryWorker.discoverPages({
      pdfPath: path.join(filesDir, workspace.files.slPdf.storedFilename),
      originalName: workspace.files.slPdf.originalName,
      pages: slActivePages,
    });
    const approvedDiscovery = await discoveryWorker.discoverPages({
      pdfPath: path.join(filesDir, workspace.files.approvedPdf.storedFilename),
      originalName: workspace.files.approvedPdf.originalName,
      pages: approvedActivePages,
    });

    await this.clearDownstreamMappingAndResults(projectDir);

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

    await this.writeWorkspaceJsonAtomic(projectDir, workspace);
    return workspace;
  }

  private assertPageRangeValid(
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

  async proposeProjectMappingFile(projectId: string): Promise<{
    project: GadProjectWorkspace;
    mapping: GadProjectMapping;
  }> {
    const projectDir = this.resolveProjectDir(projectId);
    const workspace = await this.getProject(projectId);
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

    const existing = await this.getProjectMapping(projectId);
    const mapping = proposeProjectMapping(slDiscovery, approvedDiscovery);
    if (existing) {
      mapping.version = existing.version + 1;
    }

    await this.clearDownstreamResultsOnly(projectDir);

    const now = new Date().toISOString();
    await this.writeJsonAtomic(this.getMappingPath(projectDir), mapping);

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

    await this.writeWorkspaceJsonAtomic(projectDir, workspace);
    return { project: workspace, mapping };
  }

  async getProjectMapping(projectId: string): Promise<GadProjectMapping | null> {
    const projectDir = this.resolveProjectDir(projectId);
    const workspace = await this.getProject(projectId);
    if (!workspace) {
      throw new ProjectNotFoundError();
    }

    try {
      const raw = await fs.readFile(this.getMappingPath(projectDir), 'utf8');
      return JSON.parse(raw) as GadProjectMapping;
    } catch (err) {
      const nodeErr = err as NodeJS.ErrnoException;
      if (nodeErr?.code === 'ENOENT') {
        return null;
      }
      throw err;
    }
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
    const projectDir = this.resolveProjectDir(projectId);
    const workspace = await this.getProject(projectId);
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

      const slPageNumbers = this.assertPageRangeValid(
        pair.slPageNumbers,
        slMaxPage,
        'Supply-Line'
      );
      const approvedPageNumbers = this.assertPageRangeValid(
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

      let resolutionStatus = pair.resolutionStatus;
      if (input.lock) {
        if (slPageNumbers.length > 0 && approvedPageNumbers.length > 0) {
          if (resolutionStatus === 'PROPOSED') {
            resolutionStatus = 'CONFIRMED';
          }
        } else if (slPageNumbers.length > 0 && resolutionStatus === 'PROPOSED') {
          resolutionStatus = 'FLAGGED_MISSING';
        }
      }

      const coveredElevators = Array.from(
        new Set(pair.coveredElevators.map((id) => id.trim().toUpperCase()).filter(Boolean))
      );

      return {
        pairId,
        pairKind: pair.pairKind,
        sheetCategory: pair.sheetCategory,
        label: pair.label.trim() || `Pair ${pairId}`,
        slPageNumbers,
        approvedPageNumbers,
        coveredElevators,
        resolutionStatus,
        notes: (pair.notes ?? '').trim(),
      };
    });

    const existing = await this.getProjectMapping(projectId);
    const now = new Date().toISOString();
    const mapping: GadProjectMapping = {
      version: (existing?.version ?? 0) + 1,
      locked: input.lock,
      generatedAt: existing?.generatedAt ?? now,
      lockedAt: input.lock ? now : null,
      elevators: sanitizedElevators,
      sheetPairs: sanitizedPairs,
    };

    await this.clearDownstreamResultsOnly(projectDir);
    await this.writeJsonAtomic(this.getMappingPath(projectDir), mapping);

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

    await this.writeWorkspaceJsonAtomic(projectDir, workspace);
    return { project: workspace, mapping };
  }

  private buildExtractionPageInputs(
    slotMeta: NonNullable<GadProjectWorkspace['files']['slPdf']>,
    pageNumbers: number[],
    pairLiftLookup: Map<number, string[]>
  ): SpecExtractionPageInput[] {
    const discoveryMap = new Map(
      (slotMeta.discovery ?? []).map((d) => [d.pageNumber, d])
    );
    const triageMap = new Map(
      (slotMeta.triage ?? []).map((t) => [t.pageNumber, t])
    );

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

  async runSpecExtraction(
    projectId: string,
    specWorker: SpecExtractionWorker
  ): Promise<{
    project: GadProjectWorkspace;
    extraction: GadProjectExtractionData;
  }> {
    const projectDir = this.resolveProjectDir(projectId);
    const workspace = await this.getProject(projectId);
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

    const mapping = await this.getProjectMapping(projectId);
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
      slPages: this.buildExtractionPageInputs(slFile, slNumbers, slLiftMap),
      approvedPages: this.buildExtractionPageInputs(appFile, appNumbers, appLiftMap),
    });

    const existing = await this.getProjectExtraction(projectId);
    const now = new Date().toISOString();

    const countStats = (pages: typeof extracted.slPages) => {
      let specParams = 0;
      let dims = 0;
      let charts = 0;
      let annots = 0;
      for (const pg of pages) {
        specParams += pg.specParams.length;
        dims += pg.dimensionCallouts.length;
        charts += pg.floorCharts.length;
        annots += pg.digitalAnnotations.length;
      }
      return { specParams, dims, charts, annots };
    };

    const slStats = countStats(extracted.slPages);
    const appStats = countStats(extracted.approvedPages);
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

    await this.writeJsonAtomic(this.getExtractionPath(projectDir), extractionData);
    await Promise.all([
      fs.rm(this.getRedlinesPath(projectDir), { force: true }),
      fs.rm(this.getResultsPath(projectDir), { force: true }),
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

    await this.writeWorkspaceJsonAtomic(projectDir, workspace);
    return { project: workspace, extraction: extractionData };
  }

  async getProjectExtraction(projectId: string): Promise<GadProjectExtractionData | null> {
    const projectDir = this.resolveProjectDir(projectId);
    const workspace = await this.getProject(projectId);
    if (!workspace) {
      throw new ProjectNotFoundError();
    }

    try {
      const raw = await fs.readFile(this.getExtractionPath(projectDir), 'utf8');
      return JSON.parse(raw) as GadProjectExtractionData;
    } catch (err) {
      const nodeErr = err as NodeJS.ErrnoException;
      if (nodeErr?.code === 'ENOENT') {
        return null;
      }
      throw err;
    }
  }

  async runRedlineHunt(
    projectId: string,
    huntWorker: RedlineHunterWorker,
    visionReader: VisionReader
  ): Promise<{
    project: GadProjectWorkspace;
    redlines: GadProjectRedlineData;
  }> {
    const projectDir = this.resolveProjectDir(projectId);
    const workspace = await this.getProject(projectId);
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

    const mapping = await this.getProjectMapping(projectId);
    if (!mapping || !mapping.locked) {
      throw new PdfValidationError(
        'MAPPING_NOT_LOCKED',
        'Confirm and lock the Mapping Gate before hunting scanned redlines.',
        400
      );
    }

    const extraction = await this.getProjectExtraction(projectId);
    if (!extraction) {
      throw new PdfValidationError(
        'EXTRACTION_NOT_RUN',
        'Run structured spec and floor-chart extraction (GAD-F7) before hunting scanned redlines.',
        400
      );
    }

    const slTriageMap = new Map(
      (slFile.triage ?? []).map((t) => [t.pageNumber, t])
    );
    const appTriageMap = new Map(
      (appFile.triage ?? []).map((t) => [t.pageNumber, t])
    );
    const slDiscMap = new Map(
      (slFile.discovery ?? []).map((d) => [d.pageNumber, d])
    );
    const appDiscMap = new Map(
      (appFile.discovery ?? []).map((d) => [d.pageNumber, d])
    );

    const huntPairs: RedlineHuntPairInput[] = [];
    const seenPagePairs = new Set<string>();
    for (const pair of mapping.sheetPairs) {
      if (pair.resolutionStatus === 'INTENTIONALLY_OMITTED') continue;
      if (pair.approvedPageNumbers.length === 0) continue;

      const slPageNums: Array<number | null> =
        pair.slPageNumbers.length > 0 ? pair.slPageNumbers : [null];
      const useLiftOverlapNarrowing =
        pair.approvedPageNumbers.length > 1 && pair.slPageNumbers.length > 1;

      const slPoolByApp = new Map<number, Array<number | null>>();
      for (const appPageNum of pair.approvedPageNumbers) {
        if (!useLiftOverlapNarrowing) {
          slPoolByApp.set(appPageNum, slPageNums);
          continue;
        }
        const appLifts = new Set(appDiscMap.get(appPageNum)?.elevatorIds ?? []);
        const overlapping =
          appLifts.size > 0
            ? slPageNums.filter((slNo) => {
                if (!slNo) return false;
                const slLifts = slDiscMap.get(slNo)?.elevatorIds ?? [];
                return slLifts.some((id) => appLifts.has(id));
              })
            : [];
        slPoolByApp.set(appPageNum, overlapping.length > 0 ? overlapping : slPageNums);
      }

      for (const slPageNum of slPageNums) {
        const slTri = slPageNum ? slTriageMap.get(slPageNum) : undefined;
        for (const appPageNum of pair.approvedPageNumbers) {
          const allowedSl = slPoolByApp.get(appPageNum) ?? slPageNums;
          if (!allowedSl.includes(slPageNum)) continue;
          const pairKey = `${slPageNum ?? 'null'}|${appPageNum}`;
          if (seenPagePairs.has(pairKey)) continue;
          seenPagePairs.add(pairKey);

          const appTri = appTriageMap.get(appPageNum);
          huntPairs.push({
            pairId: pair.pairId,
            sheetCategory: pair.sheetCategory,
            sheetCode: pair.label,
            elevatorIds: pair.coveredElevators,
            slPage: slPageNum
              ? {
                  pageNumber: slPageNum,
                  rotationDeg: slTri?.effectiveRotationDeg ?? 0,
                  skewDeg: slTri?.skewDeg ?? 0,
                }
              : null,
            approvedPage: {
              pageNumber: appPageNum,
              rotationDeg: appTri?.effectiveRotationDeg ?? 0,
              skewDeg: appTri?.skewDeg ?? 0,
            },
          });
        }
      }
    }

    const cropsDir = path.join(projectDir, 'crops');
    await fs.rm(cropsDir, { recursive: true, force: true });
    await fs.mkdir(cropsDir, { recursive: true });

    const filesDir = path.join(projectDir, 'files');
    const raw = await huntWorker.huntRedlines({
      slPdfPath: path.join(filesDir, slFile.storedFilename),
      approvedPdfPath: path.join(filesDir, appFile.storedFilename),
      cropsDir,
      pairs: huntPairs,
    });

    const enrichedCandidates = deduplicateRedlineCandidates(
      await visionReader.enrichCandidates(raw.candidates, cropsDir)
    );

    const existing = await this.getProjectRedlines(projectId);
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
      this.writeJsonAtomic(this.getRedlinesPath(projectDir), redlinesData),
      fs.rm(this.getResultsPath(projectDir), { force: true }),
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

    await this.writeWorkspaceJsonAtomic(projectDir, workspace);
    return { project: workspace, redlines: redlinesData };
  }

  async getProjectRedlines(projectId: string): Promise<GadProjectRedlineData | null> {
    const projectDir = this.resolveProjectDir(projectId);
    const workspace = await this.getProject(projectId);
    if (!workspace) {
      throw new ProjectNotFoundError();
    }

    try {
      const raw = await fs.readFile(this.getRedlinesPath(projectDir), 'utf8');
      return JSON.parse(raw) as GadProjectRedlineData;
    } catch (err) {
      const nodeErr = err as NodeJS.ErrnoException;
      if (nodeErr?.code === 'ENOENT') {
        return null;
      }
      throw err;
    }
  }

  async resolveCropPath(projectId: string, filename: string): Promise<string | null> {
    const projectDir = this.resolveProjectDir(projectId);
    if (!/^[a-zA-Z0-9_.-]+\.png$/.test(filename)) {
      throw new InvalidWorkspaceIdError('Invalid crop image filename.');
    }

    const cropsDir = path.resolve(projectDir, 'crops');
    const resolvedCrop = path.resolve(cropsDir, filename);
    if (!resolvedCrop.startsWith(`${cropsDir}${path.sep}`)) {
      throw new InvalidWorkspaceIdError('Crop path escapes project directory.');
    }

    try {
      await fs.access(resolvedCrop);
      return resolvedCrop;
    } catch {
      return null;
    }
  }

  async runProjectComparison(projectId: string): Promise<{
    project: GadProjectWorkspace;
    results: GadProjectComparisonResult;
  }> {
    const projectDir = this.resolveProjectDir(projectId);
    const workspace = await this.getProject(projectId);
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

    const mapping = await this.getProjectMapping(projectId);
    if (!mapping || !mapping.locked) {
      throw new PdfValidationError(
        'MAPPING_NOT_LOCKED',
        'Confirm and lock the Elevator & Sheet Mapping Gate before running comparison.',
        400
      );
    }

    const extraction = await this.getProjectExtraction(projectId);
    if (!extraction) {
      throw new PdfValidationError(
        'EXTRACTION_NOT_RUN',
        'Run structured spec and floor-chart extraction (GAD-F7) before running comparison.',
        400
      );
    }

    const redlines = await this.getProjectRedlines(projectId);
    const existing = await this.getProjectResults(projectId);

    const results = runDeterministicComparison({
      mapping,
      extraction,
      redlines,
      slDiscovery: slFile.discovery,
      approvedDiscovery: appFile.discovery,
      previousVersion: existing?.version ?? 0,
    });

    await this.writeJsonAtomic(this.getResultsPath(projectDir), results);

    const now = new Date().toISOString();
    workspace.stage = 'COMPARED';
    workspace.ms2Verdict = results.ms2Verdict;
    workspace.findingCounts = results.findingCounts;
    workspace.updatedAt = now;

    await this.writeWorkspaceJsonAtomic(projectDir, workspace);
    return { project: workspace, results };
  }

  async getProjectResults(projectId: string): Promise<GadProjectComparisonResult | null> {
    const projectDir = this.resolveProjectDir(projectId);
    const workspace = await this.getProject(projectId);
    if (!workspace) {
      throw new ProjectNotFoundError();
    }

    try {
      const raw = await fs.readFile(this.getResultsPath(projectDir), 'utf8');
      return JSON.parse(raw) as GadProjectComparisonResult;
    } catch (err) {
      const nodeErr = err as NodeJS.ErrnoException;
      if (nodeErr?.code === 'ENOENT') {
        return null;
      }
      throw err;
    }
  }

  /**
   * Records an engineer MS2 sign-off decision on a comparison finding and recalculates
   * the project's effective MS2 gate verdict and finding counts.
   */
  async updateFindingSignOff(
    projectId: string,
    findingId: string,
    input: { decision: GadEngineerSignOff['decision']; comment?: string },
  ): Promise<{ project: GadProjectWorkspace; results: GadProjectComparisonResult }> {
    const projectDir = this.resolveProjectDir(projectId);
    const workspace = await this.getProject(projectId);
    if (!workspace) {
      throw new ProjectNotFoundError();
    }

    const results = await this.getProjectResults(projectId);
    if (!results) {
      throw new PdfValidationError(
        'RESULTS_NOT_FOUND',
        'Run MS2 comparison before signing off findings.',
        400,
      );
    }

    const findingIndex = results.findings.findIndex((item) => item.findingId === findingId);
    if (findingIndex === -1) {
      throw new PdfValidationError(
        'FINDING_NOT_FOUND',
        `Finding "${findingId}" was not found in project "${projectId}".`,
        404,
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
      idx === findingIndex
        ? {
            ...item,
            signOff,
          }
        : item,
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

    await this.writeJsonAtomic(this.getResultsPath(projectDir), updatedResults);
    await this.writeJsonAtomic(this.getMetadataPath(projectDir), updatedWorkspace);

    return { project: updatedWorkspace, results: updatedResults };
  }

  private buildContainedThumbnailPath(
    projectDir: string,
    slotKey: GadPdfSlotKey,
    pageNumber: number,
    variant: 'raw' | 'normalized' | 'hires'
  ): string {
    if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > 5000) {
      throw new InvalidWorkspaceIdError('Invalid page number for thumbnail.');
    }

    const subdirName =
      variant === 'hires'
        ? `${slotKey}_hires`
        : variant === 'normalized'
          ? `${slotKey}_norm`
          : slotKey;
    const slotThumbsDir = path.resolve(projectDir, 'pages', subdirName);
    const thumbFile = `page_${String(pageNumber).padStart(4, '0')}.png`;
    const resolvedThumb = path.resolve(slotThumbsDir, thumbFile);

    if (!resolvedThumb.startsWith(`${slotThumbsDir}${path.sep}`)) {
      throw new InvalidWorkspaceIdError('Thumbnail path escapes project directory.');
    }
    return resolvedThumb;
  }

  async resolveThumbnailPath(
    projectId: string,
    slotKey: GadPdfSlotKey,
    pageNumber: number,
    variant: 'raw' | 'normalized' | 'hires' = 'raw'
  ): Promise<string | null> {
    const projectDir = this.resolveProjectDir(projectId);
    const resolvedThumb = this.buildContainedThumbnailPath(
      projectDir,
      slotKey,
      pageNumber,
      variant
    );

    try {
      await fs.access(resolvedThumb);
      return resolvedThumb;
    } catch {
      return null;
    }
  }

  /**
   * Serve cached high-resolution page PNG (2600px) or render & cache it on demand
   * from the stored PDF with the page's normalized rotation and deskew applied.
   */
  async ensureHiResPageImage(
    projectId: string,
    slotKey: GadPdfSlotKey,
    pageNumber: number,
    triageWorker: PageTriageWorker
  ): Promise<string | null> {
    const projectDir = this.resolveProjectDir(projectId);
    const resolvedHires = this.buildContainedThumbnailPath(
      projectDir,
      slotKey,
      pageNumber,
      'hires'
    );

    try {
      await fs.access(resolvedHires);
      return resolvedHires;
    } catch {
      // Cache miss: render and persist below
    }

    const existingJob = this.inFlightHiRes.get(resolvedHires);
    if (existingJob) {
      return existingJob;
    }

    const renderJob = (async (): Promise<string | null> => {
      const workspace = await this.getProject(projectId);
      if (!workspace) {
        throw new ProjectNotFoundError();
      }
      const slotField: GadPdfSlot = slotKey === 'sl' ? 'slPdf' : 'approvedPdf';
      const slotMeta = workspace.files[slotField];
      if (!slotMeta) {
        return null;
      }
      const maxPages = slotMeta.pageCount ?? slotMeta.pages?.length ?? 0;
      if (pageNumber < 1 || pageNumber > maxPages) {
        return null;
      }

      const pdfPath = path.join(projectDir, 'files', slotMeta.storedFilename);
      const triageEntry = slotMeta.triage?.find((t) => t.pageNumber === pageNumber);
      const rotDeg = triageEntry?.effectiveRotationDeg ?? 0;
      const skewDeg = triageEntry?.skewDeg ?? 0;

      const hiresDir = path.dirname(resolvedHires);
      await fs.mkdir(hiresDir, { recursive: true });
      const tmpPath = path.join(
        hiresDir,
        `${path.basename(resolvedHires)}.${crypto.randomBytes(3).toString('hex')}.tmp.png`
      );
      try {
        await triageWorker.renderSingleNormalizedThumb(
          pdfPath,
          pageNumber,
          tmpPath,
          rotDeg,
          skewDeg,
          HIRES_PREVIEW_DIM_PX
        );
        await fs.rename(tmpPath, resolvedHires);
        return resolvedHires;
      } finally {
        await fs.rm(tmpPath, { force: true }).catch(() => undefined);
      }
    })();

    this.inFlightHiRes.set(resolvedHires, renderJob);
    try {
      return await renderJob;
    } finally {
      this.inFlightHiRes.delete(resolvedHires);
    }
  }

  async deleteProject(projectId: string): Promise<boolean> {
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
    return true;
  }
}

function rectIoU(
  a: [number, number, number, number],
  b: [number, number, number, number]
): number {
  const ix0 = Math.max(a[0], b[0]);
  const iy0 = Math.max(a[1], b[1]);
  const ix1 = Math.min(a[2], b[2]);
  const iy1 = Math.min(a[3], b[3]);
  const iw = Math.max(0, ix1 - ix0);
  const ih = Math.max(0, iy1 - iy0);
  const inter = iw * ih;
  if (inter <= 0) return 0;
  const areaA = Math.max(0, a[2] - a[0]) * Math.max(0, a[3] - a[1]);
  const areaB = Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}

/** Merge duplicate redline detections at the same Approved-page box when multiple SL sheets map to one Approved sheet. */
export function deduplicateRedlineCandidates(
  candidates: GadRedlineFindingCandidate[]
): GadRedlineFindingCandidate[] {
  const deduped: GadRedlineFindingCandidate[] = [];
  for (const cand of candidates) {
    const existing = deduped.find(
      (item) =>
        item.approvedPageNumber === cand.approvedPageNumber &&
        item.detectorKind === cand.detectorKind &&
        item.inkColor === cand.inkColor &&
        rectIoU(item.approvedRectNorm, cand.approvedRectNorm) >= 0.65
    );
    if (!existing) {
      deduped.push({ ...cand, elevatorIds: [...cand.elevatorIds] });
      continue;
    }
    existing.elevatorIds = Array.from(
      new Set([...existing.elevatorIds, ...cand.elevatorIds])
    ).sort();
    if (!existing.slPageNumber && cand.slPageNumber) {
      existing.slPageNumber = cand.slPageNumber;
      existing.slRectNorm = cand.slRectNorm;
      existing.slCropFilename = cand.slCropFilename;
    }
    if (!existing.ocrText && cand.ocrText) {
      existing.ocrText = cand.ocrText;
      existing.ocrConfidence = Math.max(existing.ocrConfidence, cand.ocrConfidence);
    }
  }
  return deduped;
}
