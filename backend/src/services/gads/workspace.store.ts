import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  CreateGadProjectInput,
  GadDiscoverySummary,
  GadPageDiscovery,
  GadPageTriageState,
  GadPdfSlot,
  GadPdfSlotKey,
  GadProjectWorkspace,
  GadSheetCategory,
  GadTriageSummary,
} from '../../types/gad.js';
import { PageTriageWorker } from './pageTriage.service.js';
import {
  assertValidPdfBuffer,
  PdfInventoryInspector,
  PdfValidationError,
} from './pdfInventory.service.js';
import { SheetDiscoveryWorker } from './sheetDiscovery.service.js';

const PROJECT_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{2,63}$/;
const WORKSPACE_SUBDIRS = ['files', 'pages', 'crops', 'reports'] as const;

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

  private async ensureBaseDir(): Promise<void> {
    await fs.mkdir(this.baseDir, { recursive: true });
  }

  private async writeWorkspaceJsonAtomic(
    projectDir: string,
    workspace: GadProjectWorkspace
  ): Promise<void> {
    const metadataPath = this.getMetadataPath(projectDir);
    const tempPath = `${metadataPath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    await fs.writeFile(tempPath, JSON.stringify(workspace, null, 2), 'utf8');
    await fs.rename(tempPath, metadataPath);
  }

  private async clearDownstreamMappingAndResults(projectDir: string): Promise<void> {
    await Promise.all([
      fs.rm(path.join(projectDir, 'mapping.json'), { force: true }),
      fs.rm(path.join(projectDir, 'results.json'), { force: true }),
      fs.rm(path.join(projectDir, 'crops'), { recursive: true, force: true }),
      fs.rm(path.join(projectDir, 'reports'), { recursive: true, force: true }),
    ]);
    await Promise.all([
      fs.mkdir(path.join(projectDir, 'crops'), { recursive: true }),
      fs.mkdir(path.join(projectDir, 'reports'), { recursive: true }),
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
    file: { originalName: string; buffer: Buffer },
    inspector: PdfInventoryInspector
  ): Promise<GadProjectWorkspace> {
    const projectDir = this.resolveProjectDir(projectId);
    const workspace = await this.getProject(projectId);
    if (!workspace) {
      throw new ProjectNotFoundError();
    }

    assertValidPdfBuffer(file.buffer);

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
      await fs.writeFile(tmpPdfPath, file.buffer);
      const inspection = await inspector.inspectAndRender(tmpPdfPath, tmpThumbsDir);

      // Promote staged PDF and page thumbnails atomically only after inspection passes
      await fs.rename(tmpPdfPath, targetPdfPath);
      await fs.rm(targetThumbsDir, { recursive: true, force: true });
      await fs.rename(tmpThumbsDir, targetThumbsDir);

      // Clear prior normalized triage thumbnails when source PDFs change
      await Promise.all([
        fs.rm(path.join(pagesDir, 'sl_norm'), { recursive: true, force: true }),
        fs.rm(path.join(pagesDir, 'approved_norm'), { recursive: true, force: true }),
        this.clearDownstreamMappingAndResults(projectDir),
      ]);

      const now = new Date().toISOString();
      workspace.files[slot] = {
        originalName: path.basename(file.originalName || storedFilename),
        storedFilename,
        sizeBytes: file.buffer.length,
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

      await this.clearDownstreamMappingAndResults(projectDir);

      const now = new Date().toISOString();
      workspace.files.slPdf.triage = slTriage;
      workspace.files.approvedPdf.triage = approvedTriage;
      delete workspace.files.slPdf.discovery;
      delete workspace.files.approvedPdf.discovery;
      delete workspace.discoverySummary;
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
      workspace.stage === 'COMPARED'
    ) {
      await this.clearDownstreamMappingAndResults(projectDir);
      if (workspace.files.slPdf) delete workspace.files.slPdf.discovery;
      if (workspace.files.approvedPdf) delete workspace.files.approvedPdf.discovery;
      delete workspace.discoverySummary;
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

  async resolveThumbnailPath(
    projectId: string,
    slotKey: GadPdfSlotKey,
    pageNumber: number,
    variant: 'raw' | 'normalized' = 'raw'
  ): Promise<string | null> {
    const projectDir = this.resolveProjectDir(projectId);
    if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > 5000) {
      throw new InvalidWorkspaceIdError('Invalid page number for thumbnail.');
    }

    const subdirName = variant === 'normalized' ? `${slotKey}_norm` : slotKey;
    const slotThumbsDir = path.resolve(projectDir, 'pages', subdirName);
    const thumbFile = `page_${String(pageNumber).padStart(4, '0')}.png`;
    const resolvedThumb = path.resolve(slotThumbsDir, thumbFile);

    if (!resolvedThumb.startsWith(`${slotThumbsDir}${path.sep}`)) {
      throw new InvalidWorkspaceIdError('Thumbnail path escapes project directory.');
    }

    try {
      await fs.access(resolvedThumb);
      return resolvedThumb;
    } catch {
      return null;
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
