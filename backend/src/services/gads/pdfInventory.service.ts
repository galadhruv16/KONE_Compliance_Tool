import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { GadPageEncodingKind, GadPageInventoryItem } from '../../types/gad.js';

const execFileAsync = promisify(execFile);

export interface PdfInspectionResult {
  pageCount: number;
  producer: string;
  creator: string;
  documentEncodingSummary: GadPageEncodingKind;
  pages: GadPageInventoryItem[];
}

export interface PdfInventoryInspector {
  inspectAndRender(pdfPath: string, thumbsDir: string): Promise<PdfInspectionResult>;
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

async function resolvePythonExecutable(): Promise<string> {
  if (process.env.GAD_PYTHON_PATH) {
    return process.env.GAD_PYTHON_PATH;
  }

  const backendRoot = path.resolve(__dirname, '../../../');
  const windowsVenvPython = path.join(backendRoot, 'python', '.venv', 'Scripts', 'python.exe');
  const posixVenvPython = path.join(backendRoot, 'python', '.venv', 'bin', 'python');

  for (const candidate of [windowsVenvPython, posixVenvPython]) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // Try next candidate
    }
  }

  throw new PdfValidationError(
    'PDF_WORKER_UNAVAILABLE',
    'Local Python PDF worker environment (backend/python/.venv) is not available.',
    503
  );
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

  async inspectAndRender(pdfPath: string, thumbsDir: string): Promise<PdfInspectionResult> {
    const pythonExe = await resolvePythonExecutable();

    try {
      await fs.access(this.scriptPath);
    } catch {
      throw new PdfValidationError(
        'PDF_WORKER_SCRIPT_MISSING',
        'PDF inspection worker script could not be found.',
        503
      );
    }

    let stdout = '';
    try {
      const result = await execFileAsync(pythonExe, [this.scriptPath, pdfPath, thumbsDir], {
        timeout: 120_000,
        maxBuffer: 20 * 1024 * 1024,
        windowsHide: true,
      });
      stdout = result.stdout;
    } catch (err) {
      throw new PdfValidationError(
        'PDF_WORKER_EXECUTION_FAILED',
        `Local PDF worker failed while inspecting document: ${
          err instanceof Error ? err.message : String(err)
        }`,
        500
      );
    }

    let parsed: WorkerRawOutput;
    try {
      parsed = JSON.parse(stdout.trim()) as WorkerRawOutput;
    } catch {
      throw new PdfValidationError(
        'PDF_WORKER_INVALID_OUTPUT',
        'Local PDF worker returned malformed output.',
        500
      );
    }

    if (!parsed.ok) {
      const code = parsed.code || 'CORRUPT_PDF_FILE';
      const httpStatus = code.startsWith('INVALID_WORKER') ? 500 : 400;
      throw new PdfValidationError(
        code,
        parsed.message || 'Uploaded PDF could not be processed.',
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
