import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  GadConfirmedElevatorEntry,
  GadGSheetProbePage,
  GadGSheetScanSlotResult,
  GadPageDiscovery,
} from '../../types/gad.js';
import { PdfValidationError } from './pdfInventory.service.js';
import {
  PythonWorkerError,
  PythonWorkerProgressEvent,
  runPythonWorkerJson,
  sanitizeWorkerText,
} from './pythonWorker.js';

export interface SheetDiscoveryPageInput {
  pageNumber: number;
  rotationDeg: 0 | 90 | 180 | 270;
  skewDeg: number;
}

export interface SheetDiscoveryInput {
  pdfPath: string;
  originalName: string;
  pages: SheetDiscoveryPageInput[];
  confirmedRoster?: GadConfirmedElevatorEntry[];
}

export interface SheetDiscoveryWorker {
  discoverPages(
    input: SheetDiscoveryInput,
    onProgress?: (event: PythonWorkerProgressEvent) => void
  ): Promise<GadPageDiscovery[]>;
  scanGSheetsOnly?(
    input: SheetDiscoveryInput,
    onProgress?: (event: PythonWorkerProgressEvent) => void
  ): Promise<GadGSheetScanSlotResult>;
}

interface DiscoveryRawOutput {
  ok: boolean;
  code?: string;
  message?: string;
  pages?: GadPageDiscovery[];
}

interface GSheetScanRawOutput {
  ok: boolean;
  code?: string;
  message?: string;
  totalActivePagesChecked?: number;
  gSheetPages?: GadGSheetProbePage[];
  detectedElevators?: string[];
  sapByElevator?: Record<string, string>;
  warnings?: string[];
}

export class PythonSheetDiscoveryWorker implements SheetDiscoveryWorker {
  private readonly scriptPath: string;

  constructor(scriptPath = path.resolve(__dirname, '../../../python/sheet_discovery.py')) {
    this.scriptPath = scriptPath;
  }

  async discoverPages(
    input: SheetDiscoveryInput,
    onProgress?: (event: PythonWorkerProgressEvent) => void
  ): Promise<GadPageDiscovery[]> {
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
        timeoutMs,
        onProgress
      );

      if (!parsed.ok || !Array.isArray(parsed.pages)) {
        throw new PdfValidationError(
          parsed.code || 'SHEET_DISCOVERY_FAILED',
          sanitizeWorkerText(parsed.message ?? '') || 'Sheet classification and elevator discovery failed.',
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

  async scanGSheetsOnly(
    input: SheetDiscoveryInput,
    onProgress?: (event: PythonWorkerProgressEvent) => void
  ): Promise<GadGSheetScanSlotResult> {
    if (input.pages.length === 0) {
      return {
        totalActivePagesChecked: 0,
        gSheetPages: [],
        detectedElevators: [],
        sapByElevator: {},
        warnings: ['No active pages available for G-Sheet scanning.'],
      };
    }

    const tempSpecPath = path.join(
      os.tmpdir(),
      `kone-gad-gscan-${crypto.randomBytes(6).toString('hex')}.json`
    );

    try {
      await fs.writeFile(
        tempSpecPath,
        JSON.stringify({ ...input, mode: 'G_SHEETS_ONLY' }),
        'utf8'
      );
      const timeoutMs = Math.min(600_000, Math.max(120_000, input.pages.length * 15_000));
      const parsed = await runPythonWorkerJson<GSheetScanRawOutput>(
        this.scriptPath,
        [tempSpecPath],
        timeoutMs,
        onProgress
      );

      if (!parsed.ok) {
        throw new PdfValidationError(
          parsed.code || 'GSHEET_SCAN_FAILED',
          sanitizeWorkerText(parsed.message ?? '') || 'G-Sheet elevator pre-scan failed.',
          500
        );
      }

      return {
        totalActivePagesChecked: parsed.totalActivePagesChecked ?? input.pages.length,
        gSheetPages: Array.isArray(parsed.gSheetPages) ? parsed.gSheetPages : [],
        detectedElevators: Array.isArray(parsed.detectedElevators) ? parsed.detectedElevators : [],
        sapByElevator: parsed.sapByElevator ?? {},
        warnings: Array.isArray(parsed.warnings) ? parsed.warnings : [],
      };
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
