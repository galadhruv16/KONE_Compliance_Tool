import fs from 'node:fs/promises';
import path from 'node:path';
import {
  GadRedlineFindingCandidate,
  GadVisionReaderMode,
} from '../../types/gad.js';

export interface VisionReader {
  readonly mode: GadVisionReaderMode;
  enrichCandidates(
    candidates: GadRedlineFindingCandidate[],
    cropsDir: string
  ): Promise<GadRedlineFindingCandidate[]>;
}

/**
 * Default strictly offline CPU VisionReader (DEC-009 / DEC-011).
 * Preserves local RapidOCR output and keeps scanned ink/cross-outs flagged for review.
 */
export class OfflineRapidOcrVisionReader implements VisionReader {
  readonly mode: GadVisionReaderMode = 'OFFLINE_OCR';

  async enrichCandidates(
    candidates: GadRedlineFindingCandidate[],
    _cropsDir: string
  ): Promise<GadRedlineFindingCandidate[]> {
    return candidates;
  }
}

export interface PocVisionApiOptions {
  apiKey: string;
  endpoint?: string;
  model?: string;
  maxCropsPerRun?: number;
  timeoutMs?: number;
}

/**
 * Opt-in POC developer Vision API adapter (DEC-013).
 * Only sends cropped non-identifying drawing patches when OFFLINE_STRICT=false and key is explicitly set.
 */
export class PocVisionApiReader implements VisionReader {
  readonly mode: GadVisionReaderMode = 'POC_VISION_API';
  private readonly apiKey: string;
  private readonly endpoint: string;
  private readonly model: string;
  private readonly maxCropsPerRun: number;
  private readonly timeoutMs: number;

  constructor(options: PocVisionApiOptions) {
    this.apiKey = options.apiKey;
    this.endpoint =
      options.endpoint || 'https://api.groq.com/openai/v1/chat/completions';
    this.model = options.model || 'llama-3.2-11b-vision-preview';
    this.maxCropsPerRun = options.maxCropsPerRun ?? 12;
    this.timeoutMs = options.timeoutMs ?? 30_000;
  }

  async enrichCandidates(
    candidates: GadRedlineFindingCandidate[],
    cropsDir: string
  ): Promise<GadRedlineFindingCandidate[]> {
    const out: GadRedlineFindingCandidate[] = [];
    let processed = 0;

    for (const cand of candidates) {
      if (processed >= this.maxCropsPerRun) {
        out.push(cand);
        continue;
      }

      processed += 1;
      try {
        const cropPath = path.join(cropsDir, cand.approvedCropFilename);
        const imgBuf = await fs.readFile(cropPath);
        const b64 = imgBuf.toString('base64');

        const controller = new AbortController();
        const timeoutHandle = setTimeout(() => {
          controller.abort(new DOMException(`Vision POC request timed out after ${this.timeoutMs}ms`, 'TimeoutError'));
        }, this.timeoutMs);
        let res: Response;
        try {
          res = await fetch(this.endpoint, {
            method: 'POST',
            signal: controller.signal,
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${this.apiKey}`,
            },
            body: JSON.stringify({
              model: this.model,
              temperature: 0,
              max_tokens: 180,
              messages: [
                {
                  role: 'user',
                  content: [
                    {
                      type: 'text',
                      text: 'Transcribe the handwritten markup, circle, or crossed-out edit visible in this elevator CAD drawing crop. Reply concisely with ONLY the markup note and affected CAD dimension/tag.',
                    },
                    {
                      type: 'image_url',
                      image_url: { url: `data:image/png;base64,${b64}` },
                    },
                  ],
                },
              ],
            }),
          });
        } finally {
          clearTimeout(timeoutHandle);
        }

        if (!res.ok) {
          out.push(cand);
          continue;
        }

        const data = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const text = data.choices?.[0]?.message?.content?.trim();
        if (!text) {
          out.push(cand);
          continue;
        }

        out.push({
          ...cand,
          ocrText: text,
          ocrConfidence: Math.max(cand.ocrConfidence, 0.85),
          visionReaderMode: 'POC_VISION_API',
          requiresHumanReview: cand.detectorKind === 'BLACK_CROSSOUT_DIFF',
          reviewReason:
            cand.detectorKind === 'BLACK_CROSSOUT_DIFF'
              ? cand.reviewReason
              : 'Transcribed by opt-in POC Vision API; verify before final release.',
        });
      } catch {
        out.push(cand);
      }
    }

    return out;
  }
}

export function createDefaultVisionReader(): VisionReader {
  const offlineStrict = process.env.OFFLINE_STRICT !== 'false';
  const apiKey = (process.env.GAD_POC_VISION_API_KEY || '').trim();
  if (!offlineStrict && apiKey) {
    return new PocVisionApiReader({
      apiKey,
      endpoint: process.env.GAD_POC_VISION_ENDPOINT,
      model: process.env.GAD_POC_VISION_MODEL,
    });
  }
  return new OfflineRapidOcrVisionReader();
}
