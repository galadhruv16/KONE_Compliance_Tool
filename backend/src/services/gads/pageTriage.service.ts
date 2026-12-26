import path from 'node:path';
import { GadPageTriageState } from '../../types/gad.js';
import { PdfValidationError } from './pdfInventory.service.js';
import {
  PythonWorkerError,
  PythonWorkerProgressEvent,
  runPythonWorkerJson,
  sanitizeWorkerText,
} from './pythonWorker.js';

export interface PageTriageWorker {
  triagePdf(
    pdfPath: string,
    normThumbsDir: string,
    onProgress?: (event: PythonWorkerProgressEvent) => void
  ): Promise<GadPageTriageState[]>;
  renderSingleNormalizedThumb(
    pdfPath: string,
    pageNumber: number,
    outPngPath: string,
    rotationDeg: 0 | 90 | 180 | 270,
    skewDeg: number,
    maxDimPx?: number
  ): Promise<void>;
}

interface TriageRawOutput {
  ok: boolean;
  code?: string;
  message?: string;
  pages?: GadPageTriageState[];
}

interface RenderSingleRawOutput {
  ok: boolean;
  code?: string;
  message?: string;
  thumbFilename?: string;
}

export class PythonPageTriageWorker implements PageTriageWorker {
  private readonly scriptPath: string;

  constructor(scriptPath = path.resolve(__dirname, '../../../python/page_triage.py')) {
    this.scriptPath = scriptPath;
  }

  async triagePdf(
    pdfPath: string,
    normThumbsDir: string,
    onProgress?: (event: PythonWorkerProgressEvent) => void
  ): Promise<GadPageTriageState[]> {
    let parsed: TriageRawOutput;
    try {
      parsed = await runPythonWorkerJson<TriageRawOutput>(
        this.scriptPath,
        [pdfPath, normThumbsDir],
        600_000,
        onProgress,
        180_000
      );
    } catch (err) {
      if (err instanceof PythonWorkerError) {
        throw new PdfValidationError(err.code, err.message, err.httpStatus);
      }
      throw err;
    }

    if (!parsed.ok || !Array.isArray(parsed.pages)) {
      throw new PdfValidationError(
        parsed.code || 'TRIAGE_FAILED',
        sanitizeWorkerText(parsed.message ?? '') || 'Page cleanup and classification failed.',
        500
      );
    }

    return parsed.pages;
  }

  async renderSingleNormalizedThumb(
    pdfPath: string,
    pageNumber: number,
    outPngPath: string,
    rotationDeg: 0 | 90 | 180 | 270,
    skewDeg: number,
    maxDimPx?: number
  ): Promise<void> {
    let parsed: RenderSingleRawOutput;
    const args = [
      '--render-single',
      pdfPath,
      String(pageNumber),
      outPngPath,
      String(rotationDeg),
      String(skewDeg),
    ];
    if (maxDimPx !== undefined) {
      args.push(String(maxDimPx));
    }
    try {
      parsed = await runPythonWorkerJson<RenderSingleRawOutput>(this.scriptPath, args);
    } catch (err) {
      if (err instanceof PythonWorkerError) {
        throw new PdfValidationError(err.code, err.message, err.httpStatus);
      }
      throw err;
    }

    if (!parsed.ok) {
      throw new PdfValidationError(
        parsed.code || 'ROTATE_THUMB_FAILED',
        sanitizeWorkerText(parsed.message ?? '') || 'Could not update rotated page thumbnail.',
        500
      );
    }
  }
}
