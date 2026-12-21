import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { GadPageExtractionResult, GadSheetCategory, GadSubViewTag } from '../../types/gad.js';
import { PdfValidationError } from './pdfInventory.service.js';
import { PythonWorkerError, PythonWorkerProgressEvent, runPythonWorkerJson } from './pythonWorker.js';

export interface SpecExtractionPageInput {
  pageNumber: number;
  sheetCategory: GadSheetCategory;
  sheetCode: string | null;
  subViews?: GadSubViewTag[];
  rotationDeg: 0 | 90 | 180 | 270;
  skewDeg: number;
  elevatorIds: string[];
}

export interface SpecExtractionInput {
  slPdfPath: string;
  approvedPdfPath: string;
  slPages: SpecExtractionPageInput[];
  approvedPages: SpecExtractionPageInput[];
}

export interface SpecExtractionOutput {
  slPages: GadPageExtractionResult[];
  approvedPages: GadPageExtractionResult[];
}

export interface SpecExtractionWorker {
  extractSpecs(
    input: SpecExtractionInput,
    onProgress?: (event: PythonWorkerProgressEvent) => void
  ): Promise<SpecExtractionOutput>;
}

interface SpecExtractRawOutput {
  ok: boolean;
  code?: string;
  message?: string;
  slPages?: GadPageExtractionResult[];
  approvedPages?: GadPageExtractionResult[];
}

export function computeSpecExtractionTimeoutMs(
  totalPages: number,
  ceilingMs?: number
): number {
  const envRaw = process.env.GAD_EXTRACTION_TIMEOUT_CEILING_MS;
  const parsedEnv = envRaw ? parseInt(envRaw, 10) : NaN;
  const ceiling =
    ceilingMs !== undefined && Number.isFinite(ceilingMs) && ceilingMs > 0
      ? ceilingMs
      : Number.isFinite(parsedEnv) && parsedEnv >= 180_000
        ? parsedEnv
        : 1_800_000;
  const safePages = Number.isFinite(totalPages) && totalPages > 0 ? totalPages : 0;
  return Math.min(ceiling, Math.max(180_000, safePages * 45_000));
}

export class PythonSpecExtractionWorker implements SpecExtractionWorker {
  private readonly scriptPath: string;

  constructor(scriptPath = path.resolve(__dirname, '../../../python/spec_extractor.py')) {
    this.scriptPath = scriptPath;
  }

  async extractSpecs(
    input: SpecExtractionInput,
    onProgress?: (event: PythonWorkerProgressEvent) => void
  ): Promise<SpecExtractionOutput> {
    const tmpInputPath = path.join(
      os.tmpdir(),
      `kone_spec_ext_${crypto.randomBytes(6).toString('hex')}.json`
    );

    try {
      await fs.writeFile(tmpInputPath, JSON.stringify(input), 'utf8');
      const totalPages = input.slPages.length + input.approvedPages.length;
      const timeoutMs = computeSpecExtractionTimeoutMs(totalPages);
      const parsed = await runPythonWorkerJson<SpecExtractRawOutput>(
        this.scriptPath,
        ['--input', tmpInputPath],
        timeoutMs,
        onProgress
      );

      if (!parsed.ok || !Array.isArray(parsed.slPages) || !Array.isArray(parsed.approvedPages)) {
        throw new PdfValidationError(
          parsed.code || 'SPEC_EXTRACTION_FAILED',
          parsed.message || 'Drawing spec and floor-chart extraction failed.',
          422
        );
      }

      return {
        slPages: parsed.slPages,
        approvedPages: parsed.approvedPages,
      };
    } catch (err) {
      if (err instanceof PdfValidationError) throw err;
      if (err instanceof PythonWorkerError) {
        const code =
          err.httpStatus === 504 || err.code === 'PDF_WORKER_TIMEOUT'
            ? 'GAD_EXTRACTION_TIMEOUT'
            : err.code;
        throw new PdfValidationError(
          code,
          err.message || 'Spec extraction worker failed.',
          err.httpStatus
        );
      }
      throw new PdfValidationError(
        'SPEC_EXTRACTION_WORKER_ERROR',
        'Unexpected failure during drawing spec extraction.',
        500
      );
    } finally {
      await fs.rm(tmpInputPath, { force: true }).catch(() => undefined);
    }
  }
}
