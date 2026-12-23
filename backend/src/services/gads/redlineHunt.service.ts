import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  GadRedlineFindingCandidate,
  GadRedlineNoiseFilteredItem,
  GadSheetCategory,
} from '../../types/gad.js';
import { PdfValidationError } from './pdfInventory.service.js';
import { PythonWorkerError, runPythonWorkerJson, sanitizeWorkerText } from './pythonWorker.js';

export interface RedlineHuntPageRef {
  pageNumber: number;
  rotationDeg: 0 | 90 | 180 | 270;
  skewDeg: number;
}

export interface RedlineHuntPairInput {
  pairId: string;
  sheetCategory: GadSheetCategory;
  sheetCode: string | null;
  elevatorIds: string[];
  slPage: RedlineHuntPageRef | null;
  approvedPage: RedlineHuntPageRef;
}

export interface RedlineHuntInput {
  slPdfPath: string;
  approvedPdfPath: string;
  cropsDir: string;
  pairs: RedlineHuntPairInput[];
}

export interface RedlineHuntOutput {
  pagesScanned: number;
  candidates: GadRedlineFindingCandidate[];
  filteredNoise: GadRedlineNoiseFilteredItem[];
}

export interface RedlineHunterWorker {
  huntRedlines(input: RedlineHuntInput): Promise<RedlineHuntOutput>;
}

interface RedlineHuntRawOutput {
  ok: boolean;
  code?: string;
  message?: string;
  pagesScanned?: number;
  candidates?: GadRedlineFindingCandidate[];
  filteredNoise?: GadRedlineNoiseFilteredItem[];
}

export class PythonRedlineHunterWorker implements RedlineHunterWorker {
  private readonly scriptPath: string;

  constructor(scriptPath = path.resolve(__dirname, '../../../python/redline_hunter.py')) {
    this.scriptPath = scriptPath;
  }

  async huntRedlines(input: RedlineHuntInput): Promise<RedlineHuntOutput> {
    const tmpInputPath = path.join(
      os.tmpdir(),
      `kone_redline_${crypto.randomBytes(6).toString('hex')}.json`
    );

    try {
      await fs.writeFile(tmpInputPath, JSON.stringify(input), 'utf8');
      const timeoutMs = Math.min(1_200_000, Math.max(300_000, input.pairs.length * 35_000));
      const parsed = await runPythonWorkerJson<RedlineHuntRawOutput>(
        this.scriptPath,
        ['--input', tmpInputPath],
        timeoutMs
      );

      if (!parsed.ok || !Array.isArray(parsed.candidates)) {
        throw new PdfValidationError(
          parsed.code || 'REDLINE_HUNT_FAILED',
          sanitizeWorkerText(parsed.message ?? '') || 'Redline markup hunting failed.',
          422
        );
      }

      return {
        pagesScanned: parsed.pagesScanned ?? 0,
        candidates: parsed.candidates,
        filteredNoise: parsed.filteredNoise ?? [],
      };
    } catch (err) {
      if (err instanceof PdfValidationError) throw err;
      if (err instanceof PythonWorkerError) {
        throw new PdfValidationError(
          err.code,
          err.message || 'Redline hunter worker failed.',
          err.httpStatus
        );
      }
      throw new PdfValidationError(
        'REDLINE_HUNT_WORKER_ERROR',
        'Unexpected failure while hunting red-pen markups.',
        500
      );
    } finally {
      await fs.rm(tmpInputPath, { force: true }).catch(() => undefined);
    }
  }
}
