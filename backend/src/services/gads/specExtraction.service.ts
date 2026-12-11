import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { GadPageExtractionResult, GadSheetCategory } from '../../types/gad.js';
import { PdfValidationError } from './pdfInventory.service.js';
import { PythonWorkerError, runPythonWorkerJson } from './pythonWorker.js';

export interface SpecExtractionPageInput {
  pageNumber: number;
  sheetCategory: GadSheetCategory;
  sheetCode: string | null;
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
  extractSpecs(input: SpecExtractionInput): Promise<SpecExtractionOutput>;
}

interface SpecExtractRawOutput {
  ok: boolean;
  code?: string;
  message?: string;
  slPages?: GadPageExtractionResult[];
  approvedPages?: GadPageExtractionResult[];
}

export class PythonSpecExtractionWorker implements SpecExtractionWorker {
  private readonly scriptPath: string;

  constructor(scriptPath = path.resolve(__dirname, '../../../python/spec_extractor.py')) {
    this.scriptPath = scriptPath;
  }

  async extractSpecs(input: SpecExtractionInput): Promise<SpecExtractionOutput> {
    const tmpInputPath = path.join(
      os.tmpdir(),
      `kone_spec_ext_${crypto.randomBytes(6).toString('hex')}.json`
    );

    try {
      await fs.writeFile(tmpInputPath, JSON.stringify(input), 'utf8');
      const totalPages = input.slPages.length + input.approvedPages.length;
      const timeoutMs = Math.min(1_200_000, Math.max(300_000, totalPages * 25_000));
      const parsed = await runPythonWorkerJson<SpecExtractRawOutput>(
        this.scriptPath,
        ['--input', tmpInputPath],
        timeoutMs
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
        throw new PdfValidationError(
          err.code,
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
