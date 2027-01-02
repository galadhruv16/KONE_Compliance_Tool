import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  GadConfirmedElevatorEntry,
  GadPageExtractionResult,
  GadSheetCategory,
  GadSubViewTag,
} from '../../types/gad.js';
import { PdfValidationError } from './pdfInventory.service.js';
import {
  PythonWorkerError,
  PythonWorkerProgressEvent,
  runPythonWorkerJson,
  sanitizeWorkerText,
} from './pythonWorker.js';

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
  slConfirmedRoster?: GadConfirmedElevatorEntry[];
  approvedConfirmedRoster?: GadConfirmedElevatorEntry[];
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

const HEAVY_CATEGORIES = new Set<GadSheetCategory>([
  'FLOOR_CHART',
  'I_SHEET',
  'LAYOUT_A_SHEET',
  'CAR_INTERIOR_DRAWING',
  'COP_DRAWING',
  'UNKNOWN_NEEDS_REVIEW',
]);

const HEAVY_SUBVIEWS = new Set<GadSubViewTag>([
  'FLOOR_CHART_SCHEDULE',
  'CAR_SHAFT_PLAN',
  'LIFT_SECTION_VIEW',
  'CAR_SHAFT_SECTION',
  'CAR_INTERIOR_ITEMS',
  'COP_PANEL_VIEW',
]);

const DEFAULT_EXTRACTION_IDLE_TIMEOUT_MS = 300_000;

function resolveExtractionCeilingMs(ceilingMs?: number): number {
  const envRaw = process.env.GAD_EXTRACTION_TIMEOUT_CEILING_MS;
  const parsedEnv = envRaw ? parseInt(envRaw, 10) : NaN;
  return ceilingMs !== undefined && Number.isFinite(ceilingMs) && ceilingMs > 0
    ? ceilingMs
    : Number.isFinite(parsedEnv) && parsedEnv >= 180_000
      ? parsedEnv
      : 1_800_000;
}

export function computeSpecExtractionTimeoutMs(
  totalPages: number,
  ceilingMs?: number
): number {
  const ceiling = resolveExtractionCeilingMs(ceilingMs);
  const safePages = Number.isFinite(totalPages) && totalPages > 0 ? totalPages : 0;
  return Math.min(ceiling, Math.max(180_000, safePages * 45_000));
}

export function computeWeightedSpecExtractionTimeoutMs(
  pages: SpecExtractionPageInput[],
  ceilingMs?: number
): number {
  const ceiling = resolveExtractionCeilingMs(ceilingMs);
  let totalBudgetMs = 0;
  for (const page of pages) {
    const isHeavy =
      HEAVY_CATEGORIES.has(page.sheetCategory) ||
      (page.subViews ?? []).some((sv) => HEAVY_SUBVIEWS.has(sv));
    totalBudgetMs += isHeavy ? 95_000 : 60_000;
  }
  return Math.min(ceiling, Math.max(240_000, totalBudgetMs));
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
      const allPages = [...input.slPages, ...input.approvedPages];
      const timeoutMs = computeWeightedSpecExtractionTimeoutMs(allPages);
      const parsed = await runPythonWorkerJson<SpecExtractRawOutput>(
        this.scriptPath,
        ['--input', tmpInputPath],
        timeoutMs,
        onProgress,
        DEFAULT_EXTRACTION_IDLE_TIMEOUT_MS
      );

      if (!parsed.ok || !Array.isArray(parsed.slPages) || !Array.isArray(parsed.approvedPages)) {
        throw new PdfValidationError(
          parsed.code || 'SPEC_EXTRACTION_FAILED',
          sanitizeWorkerText(parsed.message ?? '') || 'Drawing spec and floor-chart extraction failed.',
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
