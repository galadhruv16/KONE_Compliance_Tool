import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  CreateGadProjectInput,
  GadPdfSlot,
  GadPdfSlotKey,
  GadProjectWorkspace,
} from '../../types/gad.js';
import {
  assertValidPdfBuffer,
  PdfInventoryInspector,
} from './pdfInventory.service.js';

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

  private async clearDownstreamArtifacts(projectDir: string): Promise<void> {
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

      // Changing either compiled PDF invalidates stale downstream triage/mapping/results
      await this.clearDownstreamArtifacts(projectDir);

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

  async resolveThumbnailPath(
    projectId: string,
    slotKey: GadPdfSlotKey,
    pageNumber: number
  ): Promise<string | null> {
    const projectDir = this.resolveProjectDir(projectId);
    if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > 5000) {
      throw new InvalidWorkspaceIdError('Invalid page number for thumbnail.');
    }

    const slotThumbsDir = path.resolve(projectDir, 'pages', slotKey);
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
