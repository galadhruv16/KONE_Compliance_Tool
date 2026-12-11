import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { GadPageDiscovery } from '../../types/gad.js';
import { PdfValidationError } from './pdfInventory.service.js';
import { PythonWorkerError, runPythonWorkerJson } from './pythonWorker.js';

export interface SheetDiscoveryPageInput {
  pageNumber: number;
  rotationDeg: 0 | 90 | 180 | 270;
  skewDeg: number;
}

export interface SheetDiscoveryInput {
  pdfPath: string;
  originalName: string;
  pages: SheetDiscoveryPageInput[];
}

export interface SheetDiscoveryWorker {
  discoverPages(input: SheetDiscoveryInput): Promise<GadPageDiscovery[]>;
}

interface DiscoveryRawOutput {
  ok: boolean;
  code?: string;
  message?: string;
  pages?: GadPageDiscovery[];
}

export class PythonSheetDiscoveryWorker implements SheetDiscoveryWorker {
  private readonly scriptPath: string;

  constructor(scriptPath = path.resolve(__dirname, '../../../python/sheet_discovery.py')) {
    this.scriptPath = scriptPath;
  }

  async discoverPages(input: SheetDiscoveryInput): Promise<GadPageDiscovery[]> {
    if (input.pages.length === 0) {
      return [];
    }

    const tempSpecPath = path.join(
      os.tmpdir(),
      `kone-gad-disc-${crypto.randomBytes(6).toString('hex')}.json`
    );

    try {
      await fs.writeFile(tempSpecPath, JSON.stringify(input), 'utf8');
      const timeoutMs = Math.min(900_000, Math.max(240_000, input.pages.length * 25_000));
      const parsed = await runPythonWorkerJson<DiscoveryRawOutput>(
        this.scriptPath,
        [tempSpecPath],
        timeoutMs
      );

      if (!parsed.ok || !Array.isArray(parsed.pages)) {
        throw new PdfValidationError(
          parsed.code || 'SHEET_DISCOVERY_FAILED',
          parsed.message || 'Sheet classification and elevator discovery failed.',
          500
        );
      }

      return parsed.pages;
    } catch (err) {
      if (err instanceof PythonWorkerError) {
        throw new PdfValidationError(err.code, err.message, err.httpStatus);
      }
      throw err;
    } finally {
      await fs.rm(tempSpecPath, { force: true }).catch(() => undefined);
    }
  }
}
