import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { GadPageInventoryItem } from '../../types/gad.js';
import type { UnifiedPdfSourceFileEntry } from '../../types/project.js';
import { PdfValidationError } from '../gads/pdfInventory.service.js';
import {
  PythonWorkerError,
  PythonWorkerProgressEvent,
  runPythonWorkerJson,
  sanitizeWorkerText,
} from '../gads/pythonWorker.js';

export interface PdfBundleUploadedFile {
  tempPath: string;
  originalName: string;
  relativePath?: string;
}

export interface PdfBundleIngestInput {
  uploadedFiles: PdfBundleUploadedFile[];
  outPdfPath: string;
  outThumbsDir: string;
}

export interface PdfBundleIngestResult {
  uploadKind: 'SINGLE_PDF' | 'MULTI_PDF' | 'ZIP';
  totalFilesReceived: number;
  ignoredFiles: Array<{ originalName: string; reason: string }>;
  sourceFiles: UnifiedPdfSourceFileEntry[];
  sizeBytes: number;
  pageCount: number;
  producer: string;
  creator: string;
  documentEncodingSummary: string;
  pages: GadPageInventoryItem[];
}

export interface PdfBundleIngestWorker {
  ingestSlot(
    input: PdfBundleIngestInput,
    onProgress?: (event: PythonWorkerProgressEvent) => void
  ): Promise<PdfBundleIngestResult>;
}

const VALIDATION_ERROR_CODES = new Set([
  'MIXED_SLOT_FORMAT_NOT_ALLOWED',
  'NO_VALID_PDF_FILES',
  'CORRUPT_PDF_FILE',
  'ENCRYPTED_PDF_NOT_SUPPORTED',
  'EMPTY_PDF_FILE',
  'PDF_PAGE_LIMIT_EXCEEDED',
  'INVALID_ZIP_ARCHIVE',
  'ZIP_LIMIT_EXCEEDED',
  'ZIP_SIZE_EXCEEDED',
]);

export class PythonPdfBundleIngestWorker implements PdfBundleIngestWorker {
  private readonly scriptPath: string;

  constructor(scriptPath = path.resolve(__dirname, '../../../python/pdf_bundle_ingest.py')) {
    this.scriptPath = scriptPath;
  }

  async ingestSlot(
    input: PdfBundleIngestInput,
    onProgress?: (event: PythonWorkerProgressEvent) => void
  ): Promise<PdfBundleIngestResult> {
    const configPath = path.join(
      os.tmpdir(),
      `pdf-bundle-ingest-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.json`
    );
    const fileCount = Math.max(1, input.uploadedFiles.length);
    const timeoutMs = Math.min(900_000, Math.max(180_000, fileCount * 15_000));

    await fs.writeFile(configPath, JSON.stringify(input), 'utf8');
    try {
      const res = await runPythonWorkerJson<
        { ok: boolean; code?: string; message?: string } & Partial<PdfBundleIngestResult>
      >(this.scriptPath, ['--input', configPath], timeoutMs, onProgress, 180_000, {
        acceptJsonOnNonZeroExit: true,
      });

      if (!res.ok) {
        const code = res.code ?? 'PDF_BUNDLE_INGEST_FAILED';
        const message = sanitizeWorkerText(res.message ?? '') || 'PDF bundle ingest failed.';
        if (VALIDATION_ERROR_CODES.has(code)) {
          throw new PdfValidationError(code, message, 400);
        }
        throw new PythonWorkerError(code, message, 500);
      }

      if (!Array.isArray(res.pages) || !Array.isArray(res.sourceFiles)) {
        throw new PythonWorkerError(
          'PDF_WORKER_INVALID_OUTPUT',
          'PDF bundle ingest worker returned invalid payload shape.',
          500
        );
      }

      return {
        uploadKind: res.uploadKind ?? 'SINGLE_PDF',
        totalFilesReceived: res.totalFilesReceived ?? input.uploadedFiles.length,
        ignoredFiles: res.ignoredFiles ?? [],
        sourceFiles: res.sourceFiles,
        sizeBytes: res.sizeBytes ?? 0,
        pageCount: res.pageCount ?? res.pages.length,
        producer: res.producer ?? '',
        creator: res.creator ?? '',
        documentEncodingSummary: res.documentEncodingSummary ?? 'UNKNOWN',
        pages: res.pages,
      };
    } finally {
      await fs.rm(configPath, { force: true }).catch(() => undefined);
    }
  }
}
