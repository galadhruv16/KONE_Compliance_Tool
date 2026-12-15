import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ComplianceEngine } from '../../engine/compliance.engine.js';
import { logger } from '../../logging/logger.js';
import { ExcelTdsParser } from '../../parsers/excel.parser.js';
import { PdfKtocParser } from '../../parsers/pdf.parser.js';
import { ComplianceReport } from '../../types/compliance.js';
import {
  ComplianceAssessmentStatus,
  ComplianceProjectWorkspace,
  CreateComplianceProjectInput,
} from '../../types/complianceWorkspace.js';

export const COMPLIANCE_PROJECT_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{2,63}$/;

export class ComplianceInvalidWorkspaceIdError extends Error {
  readonly code = 'INVALID_PROJECT_ID';

  constructor(message = 'Invalid project workspace identifier.') {
    super(message);
    this.name = 'ComplianceInvalidWorkspaceIdError';
  }
}

export class ComplianceProjectNotFoundError extends Error {
  readonly code = 'PROJECT_NOT_FOUND';

  constructor(message = 'Project workspace not found.') {
    super(message);
    this.name = 'ComplianceProjectNotFoundError';
  }
}

export class ComplianceDocumentValidationError extends Error {
  readonly code: string;
  readonly httpStatus: number;

  constructor(code: string, message: string, httpStatus = 400) {
    super(message);
    this.name = 'ComplianceDocumentValidationError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export function resolveDefaultComplianceWorkspacesDir(): string {
  if (process.env.KTOC_WORKSPACES_DIR) {
    return path.resolve(process.env.KTOC_WORKSPACES_DIR);
  }
  return path.resolve(__dirname, '../../../ktoc_workspaces');
}

function buildComplianceProjectSlug(projectName: string): string {
  const cleaned = projectName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);

  const prefix = cleaned.length >= 2 ? cleaned : 'ktoc-project';
  const suffix = crypto.randomBytes(4).toString('hex');
  return `${prefix}-${suffix}`;
}

export function assertValidPdfBuffer(buffer: Buffer): void {
  if (!buffer || buffer.length === 0) {
    throw new ComplianceDocumentValidationError(
      'EMPTY_PDF_FILE',
      'Uploaded KTOC PDF file is empty.',
      400
    );
  }

  let offset = 0;
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    offset = 3;
  }

  const headerSample = buffer.subarray(offset, offset + 64).toString('latin1').trimStart();
  if (!headerSample.startsWith('%PDF-')) {
    throw new ComplianceDocumentValidationError(
      'INVALID_PDF_MAGIC_BYTES',
      'Uploaded KTOC file is not a valid PDF document (missing %PDF- signature).',
      400
    );
  }
}

export function assertValidExcelBuffer(buffer: Buffer): void {
  if (!buffer || buffer.length === 0) {
    throw new ComplianceDocumentValidationError(
      'EMPTY_EXCEL_FILE',
      'Uploaded TDS Excel file is empty.',
      400
    );
  }

  if (buffer.length < 4) {
    throw new ComplianceDocumentValidationError(
      'INVALID_EXCEL_MAGIC_BYTES',
      'Uploaded TDS file is not a valid Excel (.xlsx or .xls) workbook.',
      400
    );
  }

  const isZipXlsx =
    buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04;
  const isOleXls =
    buffer[0] === 0xd0 && buffer[1] === 0xcf && buffer[2] === 0x11 && buffer[3] === 0xe0;

  if (!isZipXlsx && !isOleXls) {
    throw new ComplianceDocumentValidationError(
      'INVALID_EXCEL_MAGIC_BYTES',
      'Uploaded TDS file is not a valid Excel (.xlsx or .xls) workbook.',
      400
    );
  }
}

export class ComplianceWorkspaceStore {
  readonly baseDir: string;
  private readonly projectLocks = new Map<string, Promise<void>>();

  constructor(baseDir: string = resolveDefaultComplianceWorkspacesDir()) {
    this.baseDir = path.resolve(baseDir);
  }

  private async withProjectLock<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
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
    if (!COMPLIANCE_PROJECT_ID_PATTERN.test(projectId)) {
      throw new ComplianceInvalidWorkspaceIdError(
        'Project identifier may only contain lowercase letters, numbers, hyphens, and underscores (3–64 characters).'
      );
    }

    const resolvedDir = path.resolve(this.baseDir, projectId);
    const expectedPrefix = `${this.baseDir}${path.sep}`;
    if (!resolvedDir.startsWith(expectedPrefix)) {
      throw new ComplianceInvalidWorkspaceIdError('Project path escapes workspace root.');
    }

    return resolvedDir;
  }

  private getMetadataPath(projectDir: string): string {
    return path.join(projectDir, 'workspace.json');
  }

  private getReportPath(projectDir: string): string {
    return path.join(projectDir, 'report.json');
  }

  private async ensureBaseDir(): Promise<void> {
    await fs.mkdir(this.baseDir, { recursive: true });
  }

  private async renameWithRetry(src: string, dest: string): Promise<void> {
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        await fs.rename(src, dest);
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if ((code === 'EPERM' || code === 'EBUSY') && attempt < maxAttempts) {
          await new Promise((resolve) => setTimeout(resolve, 40 * attempt));
          continue;
        }
        throw err;
      }
    }
  }

  private async writeJsonAtomic(filePath: string, payload: unknown): Promise<void> {
    const tempPath = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    await fs.writeFile(tempPath, JSON.stringify(payload, null, 2), 'utf8');
    try {
      await this.renameWithRetry(tempPath, filePath);
    } catch (err) {
      await fs.rm(tempPath, { force: true }).catch(() => undefined);
      throw err;
    }
  }

  private async writeBufferAtomic(filePath: string, buffer: Buffer): Promise<void> {
    const tempPath = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    await fs.writeFile(tempPath, buffer);
    try {
      await this.renameWithRetry(tempPath, filePath);
    } catch (err) {
      await fs.rm(tempPath, { force: true }).catch(() => undefined);
      throw err;
    }
  }

  private async readJsonOptional<T>(filePath: string): Promise<T | null> {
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

  async createProject(
    input: CreateComplianceProjectInput
  ): Promise<ComplianceProjectWorkspace> {
    await this.ensureBaseDir();

    const projectId = buildComplianceProjectSlug(input.projectName);
    const projectDir = this.resolveProjectDir(projectId);

    await fs.mkdir(projectDir, { recursive: false });
    await fs.mkdir(path.join(projectDir, 'files'), { recursive: true });

    const now = new Date().toISOString();
    const workspace: ComplianceProjectWorkspace = {
      projectId,
      projectName: input.projectName.trim(),
      towerOrScope: (input.towerOrScope ?? '').trim(),
      referenceNo: (input.referenceNo ?? '').trim(),
      stage: 'CREATED',
      assessmentStatus: 'PENDING',
      createdAt: now,
      updatedAt: now,
      files: {
        tdsFile: null,
        ktocFile: null,
      },
      summary: null,
    };

    await this.writeJsonAtomic(this.getMetadataPath(projectDir), workspace);
    return workspace;
  }

  async listProjects(): Promise<ComplianceProjectWorkspace[]> {
    await this.ensureBaseDir();
    const entries = await fs.readdir(this.baseDir, { withFileTypes: true });
    const projects: ComplianceProjectWorkspace[] = [];

    for (const entry of entries) {
      if (!entry.isDirectory() || !COMPLIANCE_PROJECT_ID_PATTERN.test(entry.name)) {
        continue;
      }
      try {
        const project = await this.getProject(entry.name);
        if (project) {
          projects.push(project);
        }
      } catch (err) {
        logger.warn('Skipping unreadable KTOC-TDS workspace metadata', {
          event: 'compliance.workspace.metadata_corrupt',
          projectId: entry.name,
          reason: err instanceof Error ? err.message : 'Unknown error',
        });
      }
    }

    projects.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return projects;
  }

  async getProject(projectId: string): Promise<ComplianceProjectWorkspace | null> {
    const projectDir = this.resolveProjectDir(projectId);
    return this.readJsonOptional<ComplianceProjectWorkspace>(
      this.getMetadataPath(projectDir)
    );
  }

  async getReport(projectId: string): Promise<ComplianceReport | null> {
    const projectDir = this.resolveProjectDir(projectId);
    return this.readJsonOptional<ComplianceReport>(this.getReportPath(projectDir));
  }

  async deleteProject(projectId: string): Promise<boolean> {
    const projectDir = this.resolveProjectDir(projectId);
    return this.withProjectLock(projectId, async () => {
      const existing = await this.getProject(projectId);
      if (!existing) {
        return false;
      }
      await fs.rm(projectDir, { recursive: true, force: true });
      return true;
    });
  }

  async compareAndSave(
    projectId: string,
    uploads: {
      tdsFile?: { originalName: string; buffer: Buffer };
      ktocFile?: { originalName: string; buffer: Buffer };
    },
    deps: {
      tdsParser: ExcelTdsParser;
      pdfParser: PdfKtocParser;
      complianceEngine: ComplianceEngine;
    }
  ): Promise<{ project: ComplianceProjectWorkspace; report: ComplianceReport }> {
    const projectDir = this.resolveProjectDir(projectId);

    return this.withProjectLock(projectId, async () => {
      const workspace = await this.getProject(projectId);
      if (!workspace) {
        throw new ComplianceProjectNotFoundError();
      }

      if (uploads.tdsFile) {
        assertValidExcelBuffer(uploads.tdsFile.buffer);
      }
      if (uploads.ktocFile) {
        assertValidPdfBuffer(uploads.ktocFile.buffer);
      }

      const filesDir = path.join(projectDir, 'files');
      let tdsBuffer: Buffer;
      if (uploads.tdsFile) {
        tdsBuffer = uploads.tdsFile.buffer;
      } else if (workspace.files.tdsFile) {
        const storedTdsPath = path.join(filesDir, path.basename(workspace.files.tdsFile.storedFileName));
        try {
          tdsBuffer = await fs.readFile(storedTdsPath);
        } catch (err) {
          if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
            throw new ComplianceDocumentValidationError(
              'MISSING_FILES',
              'Both TDS Excel (.xlsx/.xls) and KTOC PDF (.pdf) documents are required.',
              400
            );
          }
          throw err;
        }
      } else {
        throw new ComplianceDocumentValidationError(
          'MISSING_FILES',
          'Both TDS Excel (.xlsx/.xls) and KTOC PDF (.pdf) documents are required.',
          400
        );
      }

      let ktocBuffer: Buffer;
      if (uploads.ktocFile) {
        ktocBuffer = uploads.ktocFile.buffer;
      } else if (workspace.files.ktocFile) {
        const storedKtocPath = path.join(filesDir, path.basename(workspace.files.ktocFile.storedFileName));
        try {
          ktocBuffer = await fs.readFile(storedKtocPath);
        } catch (err) {
          if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
            throw new ComplianceDocumentValidationError(
              'MISSING_FILES',
              'Both TDS Excel (.xlsx/.xls) and KTOC PDF (.pdf) documents are required.',
              400
            );
          }
          throw err;
        }
      } else {
        throw new ComplianceDocumentValidationError(
          'MISSING_FILES',
          'Both TDS Excel (.xlsx/.xls) and KTOC PDF (.pdf) documents are required.',
          400
        );
      }

      let tdsData;
      let ktocData;
      try {
        tdsData = await deps.tdsParser.parseBuffer(tdsBuffer);
        ktocData = await deps.pdfParser.parseBuffer(ktocBuffer);
      } catch (err) {
        throw new ComplianceDocumentValidationError(
          'DOCUMENT_PARSE_FAILED',
          err instanceof Error ? err.message : 'Unable to parse uploaded TDS or KTOC document.',
          400
        );
      }

      const report = await deps.complianceEngine.compare(tdsData, ktocData);
      const now = new Date().toISOString();

      await fs.mkdir(filesDir, { recursive: true });

      if (uploads.tdsFile) {
        const safeOriginal = path.basename(uploads.tdsFile.originalName || 'tds.xlsx');
        const ext = safeOriginal.toLowerCase().endsWith('.xls') ? '.xls' : '.xlsx';
        const storedFileName = `tds${ext}`;
        const prevStored = workspace.files.tdsFile?.storedFileName;
        await this.writeBufferAtomic(path.join(filesDir, storedFileName), uploads.tdsFile.buffer);
        if (prevStored && prevStored !== storedFileName) {
          await fs.rm(path.join(filesDir, path.basename(prevStored)), { force: true }).catch(() => undefined);
        }
        workspace.files.tdsFile = {
          originalName: safeOriginal,
          storedFileName,
          sizeBytes: uploads.tdsFile.buffer.length,
          uploadedAt: now,
        };
      }

      if (uploads.ktocFile) {
        const safeOriginal = path.basename(uploads.ktocFile.originalName || 'ktoc.pdf');
        const storedFileName = 'ktoc.pdf';
        await this.writeBufferAtomic(path.join(filesDir, storedFileName), uploads.ktocFile.buffer);
        workspace.files.ktocFile = {
          originalName: safeOriginal,
          storedFileName,
          sizeBytes: uploads.ktocFile.buffer.length,
          uploadedAt: now,
        };
      }

      let assessmentStatus: ComplianceAssessmentStatus = 'COMPLIANT';
      if (report.overallSummary.totalMismatches > 0) {
        assessmentStatus = 'DISCREPANCIES_DETECTED';
      } else if (report.overallSummary.totalReviewRequired > 0) {
        assessmentStatus = 'REVIEW_REQUIRED';
      }

      workspace.stage = 'COMPARED';
      workspace.assessmentStatus = assessmentStatus;
      workspace.updatedAt = now;
      workspace.summary = {
        totalElevators: report.overallSummary.totalElevators,
        totalParameters: report.overallSummary.totalParameters,
        totalMatches: report.overallSummary.totalMatches,
        totalMismatches: report.overallSummary.totalMismatches,
        totalReviewRequired: report.overallSummary.totalReviewRequired,
        tdsDate: report.metadata.tdsDocumentDate,
        ktocDate: report.metadata.ktocDocumentDate,
        comparedAt: now,
      };

      await this.writeJsonAtomic(this.getReportPath(projectDir), report);
      await this.writeJsonAtomic(this.getMetadataPath(projectDir), workspace);

      return { project: workspace, report };
    });
  }
}
