import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  GadConfirmedElevatorEntry,
  GadGSheetScanSlotResult,
  GadPageDiscovery,
  GadSheetCategory,
  GadSubViewTag,
} from '../../types/gad.js';
import type {
  DwgIgnoredFileRecord,
  DwgPageExtractionExtra,
  DwgSheetInventoryItem,
  DwgSlot,
} from '../../types/dwg.js';
import type { GadPageExtractionResult } from '../../types/gad.js';
import { PdfValidationError } from '../gads/pdfInventory.service.js';
import {
  PythonWorkerError,
  PythonWorkerProgressEvent,
  runPythonWorkerJson,
  sanitizeWorkerText,
} from '../gads/pythonWorker.js';

const PYTHON_DIR = path.resolve(__dirname, '../../../python');

const INGEST_TIMEOUT_MS = 300_000;
const OVERLAY_TIMEOUT_MS = 60_000;
const RENDER_TIMEOUT_MS = 60_000;

export interface DwgIngestInput {
  slot: DwgSlot;
  uploadedFiles: Array<{ tempPath: string; originalName: string }>;
  outFilesDir: string;
  outDxfDir: string;
  outThumbsDir: string;
  renderThumbnails: boolean;
}

export interface DwgIngestResult {
  uploadKind: 'ZIP' | 'MULTI_FILE';
  totalFilesReceived: number;
  activeSheetCount: number;
  ignoredFiles: DwgIgnoredFileRecord[];
  sheets: DwgSheetInventoryItem[];
}

export interface DwgIngestWorker {
  ingestSlot(
    input: DwgIngestInput,
    onProgress?: (event: PythonWorkerProgressEvent) => void
  ): Promise<DwgIngestResult>;
}

export interface DwgDiscoverSheetInput {
  pageNumber: number;
  originalFilename: string;
  dxfPath: string;
  layoutName?: string | null;
  sheetCategory?: GadSheetCategory;
}

export interface DwgDiscoverInput {
  mode: 'G_SHEETS_ONLY' | 'FULL';
  sheets: DwgDiscoverSheetInput[];
  confirmedRoster?: GadConfirmedElevatorEntry[];
}

export interface DwgDiscoverResult {
  scan?: GadGSheetScanSlotResult;
  pages?: GadPageDiscovery[];
}

export interface DwgDiscoveryWorker {
  discover(
    input: DwgDiscoverInput,
    onProgress?: (event: PythonWorkerProgressEvent) => void
  ): Promise<DwgDiscoverResult>;
}

export interface DwgExtractSheetInput {
  pageNumber: number;
  sheetCategory: GadSheetCategory;
  sheetCode: string | null;
  subViews: GadSubViewTag[];
  elevatorIds: string[];
  dxfPath: string;
  layoutName?: string | null;
}

export interface DwgExtractInput {
  slSheets: DwgExtractSheetInput[];
  approvedSheets: DwgExtractSheetInput[];
  slConfirmedRoster?: GadConfirmedElevatorEntry[];
  approvedConfirmedRoster?: GadConfirmedElevatorEntry[];
}

export interface DwgExtractResult {
  slPages: GadPageExtractionResult[];
  approvedPages: GadPageExtractionResult[];
  slCadExtras: DwgPageExtractionExtra[];
  approvedCadExtras: DwgPageExtractionExtra[];
}

export interface DwgExtractionWorker {
  extract(
    input: DwgExtractInput,
    onProgress?: (event: PythonWorkerProgressEvent) => void
  ): Promise<DwgExtractResult>;
}

export interface DwgOverlayInput {
  slDxfPath: string;
  approvedDxfPath: string;
  slLayoutName?: string | null;
  approvedLayoutName?: string | null;
  outPngPath: string;
  maxWidth?: number;
}

export interface DwgOverlayResult {
  width: number;
  height: number;
  samePixels: number;
  onlySlPixels: number;
  onlyApprovedPixels: number;
  diffRatio: number;
}

export interface DwgOverlayWorker {
  renderOverlay(input: DwgOverlayInput): Promise<DwgOverlayResult>;
}

export interface DwgRenderInput {
  dxfPath: string;
  layoutName?: string | null;
  outPngPath: string;
  maxWidth?: number;
}

export interface DwgRenderResult {
  width: number;
  height: number;
  outputPath: string;
}

export interface DwgRenderWorker {
  renderPage(input: DwgRenderInput): Promise<DwgRenderResult>;
}

async function withTempJsonConfig<T>(
  prefix: string,
  payload: unknown,
  fn: (configPath: string) => Promise<T>
): Promise<T> {
  const filename = `${prefix}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.json`;
  const configPath = path.join(os.tmpdir(), filename);
  await fs.writeFile(configPath, JSON.stringify(payload), 'utf8');
  try {
    return await fn(configPath);
  } finally {
    await fs.rm(configPath, { force: true }).catch(() => undefined);
  }
}

export class PythonDwgIngestWorker implements DwgIngestWorker {
  private readonly scriptPath = path.join(PYTHON_DIR, 'dwg_ingest.py');

  async ingestSlot(
    input: DwgIngestInput,
    onProgress?: (event: PythonWorkerProgressEvent) => void
  ): Promise<DwgIngestResult> {
    const fileCount = Math.max(1, input.uploadedFiles.length);
    const ingestTimeoutMs = Math.min(1_800_000, Math.max(INGEST_TIMEOUT_MS, fileCount * 25_000));
    return withTempJsonConfig('dwg-ingest', input, async (configPath) => {
      const res = await runPythonWorkerJson<
        { ok: boolean; code?: string; message?: string } & Partial<DwgIngestResult>
      >(this.scriptPath, ['--input', configPath], ingestTimeoutMs, onProgress, 240_000, {
        acceptJsonOnNonZeroExit: true,
      });

      if (!res.ok) {
        const code = res.code ?? 'DWG_INGEST_FAILED';
        const message = sanitizeWorkerText(res.message ?? '') || 'CAD ingest failed.';
        if (
          code === 'NO_VALID_CAD_FILES' ||
          code === 'INVALID_ZIP_ARCHIVE' ||
          code === 'ZIP_LIMIT_EXCEEDED' ||
          code === 'ZIP_SIZE_EXCEEDED'
        ) {
          throw new PdfValidationError(code, message, 400);
        }
        if (code === 'ODA_CONVERTER_UNAVAILABLE') {
          throw new PdfValidationError(code, message, 503);
        }
        if (code === 'ODA_CONVERSION_TIMEOUT') {
          throw new PythonWorkerError(code, message, 504);
        }
        throw new PythonWorkerError(code, message, 500);
      }

      return {
        uploadKind: res.uploadKind ?? 'MULTI_FILE',
        totalFilesReceived: res.totalFilesReceived ?? 0,
        activeSheetCount: res.activeSheetCount ?? 0,
        ignoredFiles: res.ignoredFiles ?? [],
        sheets: res.sheets ?? [],
      };
    });
  }
}

export class PythonDwgDiscoveryWorker implements DwgDiscoveryWorker {
  private readonly scriptPath = path.join(PYTHON_DIR, 'dwg_discover.py');

  async discover(
    input: DwgDiscoverInput,
    onProgress?: (event: PythonWorkerProgressEvent) => void
  ): Promise<DwgDiscoverResult> {
    return withTempJsonConfig('dwg-discover', input, async (configPath) => {
      const timeoutMs = Math.min(900_000, Math.max(180_000, input.sheets.length * 15_000));
      const res = await runPythonWorkerJson<
        { ok: boolean; code?: string; message?: string } & Partial<DwgDiscoverResult>
      >(this.scriptPath, ['--input', configPath], timeoutMs, onProgress, 180_000, {
        acceptJsonOnNonZeroExit: true,
      });

      if (!res.ok) {
        throw new PythonWorkerError(
          res.code ?? 'DWG_DISCOVERY_FAILED',
          sanitizeWorkerText(res.message ?? '') || 'DWG sheet discovery failed.',
          500
        );
      }

      if (
        input.mode === 'G_SHEETS_ONLY'
          ? res.scan === null || typeof res.scan !== 'object' || Array.isArray(res.scan)
          : !Array.isArray(res.pages)
      ) {
        throw new PythonWorkerError(
          'PDF_WORKER_INVALID_OUTPUT',
          'DWG discovery worker returned invalid payload shape.',
          500
        );
      }

      return {
        scan: res.scan,
        pages: res.pages,
      };
    });
  }
}

export class PythonDwgExtractionWorker implements DwgExtractionWorker {
  private readonly scriptPath = path.join(PYTHON_DIR, 'dwg_extract.py');

  async extract(
    input: DwgExtractInput,
    onProgress?: (event: PythonWorkerProgressEvent) => void
  ): Promise<DwgExtractResult> {
    return withTempJsonConfig('dwg-extract', input, async (configPath) => {
      const totalSheets = input.slSheets.length + input.approvedSheets.length;
      const timeoutMs = Math.min(1_200_000, Math.max(300_000, totalSheets * 20_000));
      const res = await runPythonWorkerJson<
        { ok: boolean; code?: string; message?: string } & Partial<DwgExtractResult>
      >(this.scriptPath, ['--input', configPath], timeoutMs, onProgress, 180_000, {
        acceptJsonOnNonZeroExit: true,
      });

      if (!res.ok) {
        throw new PythonWorkerError(
          res.code ?? 'DWG_EXTRACT_FAILED',
          sanitizeWorkerText(res.message ?? '') || 'DWG extraction failed.',
          500
        );
      }

      if (!Array.isArray(res.slPages) || !Array.isArray(res.approvedPages)) {
        throw new PythonWorkerError(
          'PDF_WORKER_INVALID_OUTPUT',
          'DWG extraction worker returned invalid payload shape.',
          500
        );
      }

      return {
        slPages: res.slPages,
        approvedPages: res.approvedPages,
        slCadExtras: res.slCadExtras ?? [],
        approvedCadExtras: res.approvedCadExtras ?? [],
      };
    });
  }
}

export class PythonDwgOverlayWorker implements DwgOverlayWorker {
  private readonly scriptPath = path.join(PYTHON_DIR, 'dwg_overlay.py');

  async renderOverlay(input: DwgOverlayInput): Promise<DwgOverlayResult> {
    const args = [
      '--sl-dxf',
      input.slDxfPath,
      '--approved-dxf',
      input.approvedDxfPath,
      ...(input.slLayoutName ? [`--sl-layout=${input.slLayoutName}`] : []),
      ...(input.approvedLayoutName ? [`--approved-layout=${input.approvedLayoutName}`] : []),
      '--out',
      input.outPngPath,
      '--max-width',
      String(input.maxWidth ?? 2200),
    ];
    const res = await runPythonWorkerJson<
      { ok: boolean; code?: string; message?: string } & Partial<DwgOverlayResult>
    >(this.scriptPath, args, OVERLAY_TIMEOUT_MS, undefined, undefined, {
      acceptJsonOnNonZeroExit: true,
    });

    if (!res.ok) {
      throw new PythonWorkerError(
        res.code ?? 'DWG_OVERLAY_FAILED',
        sanitizeWorkerText(res.message ?? '') || 'DWG vector overlay generation failed.',
        500
      );
    }

    return {
      width: res.width ?? 0,
      height: res.height ?? 0,
      samePixels: res.samePixels ?? 0,
      onlySlPixels: res.onlySlPixels ?? 0,
      onlyApprovedPixels: res.onlyApprovedPixels ?? 0,
      diffRatio: res.diffRatio ?? 0,
    };
  }
}

export class PythonDwgRenderWorker implements DwgRenderWorker {
  private readonly scriptPath = path.join(PYTHON_DIR, 'dwg_render_page.py');

  async renderPage(input: DwgRenderInput): Promise<DwgRenderResult> {
    const args = [
      '--dxf',
      input.dxfPath,
      ...(input.layoutName ? [`--layout=${input.layoutName}`] : []),
      '--out',
      input.outPngPath,
      '--max-width',
      String(input.maxWidth ?? 2200),
    ];
    const res = await runPythonWorkerJson<
      { ok: boolean; code?: string; message?: string } & Partial<DwgRenderResult>
    >(this.scriptPath, args, RENDER_TIMEOUT_MS, undefined, undefined, {
      acceptJsonOnNonZeroExit: true,
    });

    if (!res.ok) {
      throw new PythonWorkerError(
        res.code ?? 'DWG_RENDER_FAILED',
        sanitizeWorkerText(res.message ?? '') || 'DWG page rendering failed.',
        500
      );
    }

    return {
      width: res.width ?? 0,
      height: res.height ?? 0,
      outputPath: res.outputPath ?? input.outPngPath,
    };
  }
}
