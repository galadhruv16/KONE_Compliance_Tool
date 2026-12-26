import fs from 'node:fs/promises';
import path from 'node:path';
import { GadPageEncodingKind, GadPageInventoryItem } from '../../types/gad.js';
import {
  PythonWorkerError,
  PythonWorkerProgressEvent,
  runPythonWorkerJson,
  sanitizeWorkerText,
} from './pythonWorker.js';

export interface PdfInspectionResult {
  pageCount: number;
  producer: string;
  creator: string;
  documentEncodingSummary: GadPageEncodingKind;
  pages: GadPageInventoryItem[];
}

export interface PdfInventoryInspector {
  inspectAndRender(
    pdfPath: string,
    thumbsDir: string,
    onProgress?: (event: PythonWorkerProgressEvent) => void
  ): Promise<PdfInspectionResult>;
}

export class PdfValidationError extends Error {
  readonly code: string;
  readonly httpStatus: number;

  constructor(code: string, message: string, httpStatus = 400) {
    super(message);
    this.name = 'PdfValidationError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export function assertValidPdfBuffer(buffer: Buffer): void {
  if (!buffer || buffer.length === 0) {
    throw new PdfValidationError('EMPTY_PDF_FILE', 'Uploaded file is empty.', 400);
  }

  let offset = 0;
  // Tolerate UTF-8 BOM (\xEF\xBB\xBF) seen on some exported PDFs before %PDF-
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    offset = 3;
  }

  const headerSample = buffer.subarray(offset, offset + 64).toString('latin1').trimStart();
  if (!headerSample.startsWith('%PDF-')) {
    throw new PdfValidationError(
      'INVALID_PDF_MAGIC_BYTES',
      'Uploaded file is not a valid PDF document (missing %PDF- signature).',
      400
    );
  }
}

export async function assertValidPdfFile(filePath: string): Promise<number> {
  const handle = await fs.open(filePath, 'r');
  try {
    const stat = await handle.stat();
    if (stat.size === 0) {
      throw new PdfValidationError('EMPTY_PDF_FILE', 'Uploaded file is empty.', 400);
    }
    const readLen = Math.min(stat.size, 67);
    const headerBuf = Buffer.alloc(readLen);
    await handle.read(headerBuf, 0, readLen, 0);
    assertValidPdfBuffer(headerBuf);
    return stat.size;
  } finally {
    await handle.close();
  }
}

interface WorkerRawOutput {
  ok: boolean;
  code?: string;
  message?: string;
  pageCount?: number;
  producer?: string;
  creator?: string;
  documentEncodingSummary?: GadPageEncodingKind;
  pages?: GadPageInventoryItem[];
}

export class PythonPdfInventoryInspector implements PdfInventoryInspector {
  private readonly scriptPath: string;

  constructor(scriptPath = path.resolve(__dirname, '../../../python/pdf_inventory.py')) {
    this.scriptPath = scriptPath;
  }

  async inspectAndRender(
    pdfPath: string,
    thumbsDir: string,
    onProgress?: (event: PythonWorkerProgressEvent) => void
  ): Promise<PdfInspectionResult> {
    let parsed: WorkerRawOutput;
    try {
      parsed = await runPythonWorkerJson<WorkerRawOutput>(
        this.scriptPath,
        [pdfPath, thumbsDir],
        300_000,
        onProgress,
        120_000
      );
    } catch (err) {
      if (err instanceof PythonWorkerError) {
        throw new PdfValidationError(err.code, err.message, err.httpStatus);
      }
      throw err;
    }

    if (!parsed.ok) {
      const code = parsed.code || 'CORRUPT_PDF_FILE';
      const httpStatus = code.startsWith('INVALID_WORKER') ? 500 : 400;
      throw new PdfValidationError(
        code,
        sanitizeWorkerText(parsed.message ?? '') || 'Uploaded PDF could not be processed.',
        httpStatus
      );
    }

    return {
      pageCount: parsed.pageCount ?? 0,
      producer: parsed.producer ?? '',
      creator: parsed.creator ?? '',
      documentEncodingSummary: parsed.documentEncodingSummary ?? 'UNKNOWN',
      pages: parsed.pages ?? [],
    };
  }
}
