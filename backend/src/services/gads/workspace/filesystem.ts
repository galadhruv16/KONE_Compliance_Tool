import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { GadPdfSlotKey } from '../../../types/gad.js';
import { PdfValidationError } from '../pdfInventory.service.js';
import { InvalidWorkspaceIdError } from './errors.js';

export const PROJECT_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{2,63}$/;
export const WORKSPACE_SUBDIRS = ['files', 'pages', 'crops', 'reports'] as const;

export function getMinFreeDiskBytes(): number {
  const raw = process.env.KONE_MIN_FREE_DISK_MB;
  const parsed = raw ? parseInt(raw, 10) : NaN;
  const floorMb = Number.isFinite(parsed) && parsed >= 0 ? parsed : 500;
  return floorMb * 1024 * 1024;
}

export async function checkDiskSpaceForOperation(
  targetDir: string,
  requiredBytes = 0
): Promise<{ freeBytes: number; ok: boolean }> {
  const floorBytes = Math.max(getMinFreeDiskBytes(), Math.max(0, requiredBytes));
  try {
    await fs.mkdir(targetDir, { recursive: true });
    const stats = await fs.statfs(targetDir);
    const freeBytes = Number(stats.bavail) * Number(stats.bsize);
    if (!Number.isFinite(freeBytes) || freeBytes < 0) {
      return { freeBytes: -1, ok: true };
    }
    return { freeBytes, ok: freeBytes >= floorBytes };
  } catch {
    return { freeBytes: -1, ok: true };
  }
}

export async function assertSufficientDiskSpace(
  targetDir: string,
  requiredBytes = 0
): Promise<void> {
  const { ok } = await checkDiskSpaceForOperation(targetDir, requiredBytes);
  if (!ok) {
    throw new PdfValidationError(
      'INSUFFICIENT_DISK_SPACE',
      'Insufficient free disk space to safely process this upload. Free up disk space and retry.',
      507
    );
  }
}

function isOrphanedArtifactName(name: string): boolean {
  return (
    name.endsWith('.tmp') ||
    name.endsWith('.tmp.pdf') ||
    name.endsWith('.tmp.png') ||
    name.endsWith('.bak') ||
    (name.startsWith('crops.') && name.endsWith('.tmp'))
  );
}

async function pruneOrphanedEntriesInDir(dirPath: string, cutoffMs: number): Promise<number> {
  let removed = 0;
  let entries;
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    if (!isOrphanedArtifactName(entry.name)) continue;
    const fullPath = path.join(dirPath, entry.name);
    try {
      const st = await fs.stat(fullPath);
      if (st.mtimeMs < cutoffMs) {
        await fs.rm(fullPath, { recursive: true, force: true });
        removed += 1;
      }
    } catch {
      // Best-effort cleanup only
    }
  }
  return removed;
}

export async function cleanupOrphanedTempArtifacts(
  baseDir: string,
  maxAgeMs = 10 * 60 * 1000
): Promise<number> {
  const cutoffMs = Date.now() - Math.max(0, maxAgeMs);
  let removed = 0;

  const renderTmpDir = path.join(baseDir, '.render_tmp');
  try {
    const tmpEntries = await fs.readdir(renderTmpDir, { withFileTypes: true });
    for (const entry of tmpEntries) {
      if (!isOrphanedArtifactName(entry.name)) continue;
      const fullPath = path.join(renderTmpDir, entry.name);
      try {
        const st = await fs.stat(fullPath);
        if (st.mtimeMs < cutoffMs) {
          await fs.rm(fullPath, { recursive: true, force: true });
          removed += 1;
        }
      } catch {
        // Ignore racing removal
      }
    }
  } catch {
    // Directory may not exist yet
  }

  let projectEntries;
  try {
    projectEntries = await fs.readdir(baseDir, { withFileTypes: true });
  } catch {
    return removed;
  }

  for (const entry of projectEntries) {
    if (!entry.isDirectory() || !PROJECT_ID_PATTERN.test(entry.name)) continue;
    const projectDir = path.join(baseDir, entry.name);
    removed += await pruneOrphanedEntriesInDir(projectDir, cutoffMs);
    removed += await pruneOrphanedEntriesInDir(path.join(projectDir, 'files'), cutoffMs);
    removed += await pruneOrphanedEntriesInDir(path.join(projectDir, 'pages'), cutoffMs);
  }
  return removed;
}

export function resolveDefaultWorkspacesDir(): string {
  if (process.env.GAD_WORKSPACES_DIR) {
    return path.resolve(process.env.GAD_WORKSPACES_DIR);
  }
  if (process.env.KONE_APP_DATA_DIR) {
    return path.resolve(process.env.KONE_APP_DATA_DIR, 'workspaces');
  }
  return path.resolve(__dirname, '../../../../workspaces');
}

export class WorkspaceFilesystem {
  private readonly projectLocks = new Map<string, Promise<void>>();

  constructor(readonly baseDir: string) {}

  /** Serialize mutating operations per projectId to prevent lost updates and file races. */
  async withProjectLock<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.projectLocks.get(projectId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const next = prev.then(() => gate);
    this.projectLocks.set(projectId, next);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.projectLocks.get(projectId) === next) {
        this.projectLocks.delete(projectId);
      }
    }
  }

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

  getMetadataPath(projectDir: string): string {
    return path.join(projectDir, 'workspace.json');
  }

  getMappingPath(projectDir: string): string {
    return path.join(projectDir, 'mapping.json');
  }

  getExtractionPath(projectDir: string): string {
    return path.join(projectDir, 'extraction.json');
  }

  getRedlinesPath(projectDir: string): string {
    return path.join(projectDir, 'redlines.json');
  }

  getResultsPath(projectDir: string): string {
    return path.join(projectDir, 'results.json');
  }

  async ensureBaseDir(): Promise<void> {
    await fs.mkdir(this.baseDir, { recursive: true });
  }

  async renameWithRetry(src: string, dest: string): Promise<void> {
    const maxAttempts = 5;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        await fs.rename(src, dest);
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if ((code === 'EPERM' || code === 'EBUSY') && attempt < maxAttempts) {
          await new Promise((resolve) => setTimeout(resolve, 60 * attempt));
          continue;
        }
        throw err;
      }
    }
  }

  async writeJsonAtomic(filePath: string, payload: unknown): Promise<void> {
    const tempPath = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    await fs.writeFile(tempPath, JSON.stringify(payload, null, 2), 'utf8');
    try {
      await this.renameWithRetry(tempPath, filePath);
    } catch (err) {
      await fs.rm(tempPath, { force: true }).catch(() => undefined);
      throw err;
    }
  }

  async readJsonOptional<T>(filePath: string): Promise<T | null> {
    try {
      const raw = await fs.readFile(filePath, 'utf8');
      return JSON.parse(raw) as T;
    } catch (err) {
      const nodeErr = err as NodeJS.ErrnoException;
      if (nodeErr?.code === 'ENOENT') {
        return null;
      }
      throw err;
    }
  }

  async clearDownstreamResultsOnly(
    projectDir: string,
    opts?: { createCropsDir?: boolean }
  ): Promise<void> {
    const createCropsDir = opts?.createCropsDir !== false;
    const rmOpts = { force: true, maxRetries: 5, retryDelay: 100 };
    const rmDirOpts = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 };
    await Promise.all([
      fs.rm(this.getExtractionPath(projectDir), rmOpts),
      fs.rm(this.getRedlinesPath(projectDir), rmOpts),
      fs.rm(this.getResultsPath(projectDir), rmOpts),
      fs.rm(path.join(projectDir, 'crops'), rmDirOpts),
      fs.rm(path.join(projectDir, 'reports'), rmDirOpts),
    ]);
    await Promise.all([
      ...(createCropsDir ? [fs.mkdir(path.join(projectDir, 'crops'), { recursive: true })] : []),
      fs.mkdir(path.join(projectDir, 'reports'), { recursive: true }),
    ]);
  }

  async clearDownstreamMappingAndResults(
    projectDir: string,
    opts?: { createCropsDir?: boolean }
  ): Promise<void> {
    await Promise.all([
      fs.rm(this.getMappingPath(projectDir), { force: true }),
      this.clearDownstreamResultsOnly(projectDir, opts),
    ]);
  }

  buildContainedThumbnailPath(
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
}
