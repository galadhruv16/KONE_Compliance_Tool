import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { after, describe, it } from 'node:test';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { PageTriageWorker } from '../src/services/gads/pageTriage.service.js';
import {
  PdfInspectionResult,
  PdfInventoryInspector,
} from '../src/services/gads/pdfInventory.service.js';
import {
  PythonRedlineHunterWorker,
  RedlineHunterWorker,
  RedlineHuntInput,
} from '../src/services/gads/redlineHunt.service.js';
import {
  SheetDiscoveryWorker,
} from '../src/services/gads/sheetDiscovery.service.js';
import {
  SpecExtractionInput,
  SpecExtractionWorker,
} from '../src/services/gads/specExtraction.service.js';
import {
  OfflineRapidOcrVisionReader,
  PocVisionApiReader,
} from '../src/services/gads/visionReader.service.js';
import {
  deduplicateRedlineCandidates,
  GadWorkspaceStore,
} from '../src/services/gads/workspace.store.js';
import {
  GadPageDiscovery,
  GadPageTriageState,
  GadRedlineFindingCandidate,
  GadSheetCategory,
} from '../src/types/gad.js';

const execFileAsync = promisify(execFile);

function makeDiscoveryPage(
  pageNumber: number,
  sheetCategory: GadSheetCategory,
  overrides: Partial<GadPageDiscovery> = {}
): GadPageDiscovery {
  return {
    pageNumber,
    sheetCategory,
    sheetCode: null,
    drawingNumber: null,
    revisionTag: null,
    sheetPageLabel: null,
    towerOrGroupTags: [],
    equipmentRaw: null,
    elevatorIds: [],
    similarToRules: [],
    exceptionNotes: [],
    sourceMethod: 'NATIVE_AND_SHX',
    confidence: 0.94,
    reasons: ['test'],
    ...overrides,
  };
}

function makeFakePdfBuffer(): Buffer {
  return Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
}

describe('GAD-F8 Python OpenCV Redline Hunter & Noise Masker', () => {
  const tempRoots: string[] = [];

  after(async () => {
    await Promise.all(
      tempRoots.map((dir) => fs.rm(dir, { recursive: true, force: true }))
    );
  });

  it('detects digital annotations, multi-color ink (RED/BLUE/GREEN/PURPLE), and black handwriting with locationLabel while filtering grid bubbles', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-f8-py-'));
    tempRoots.push(tmpDir);
    const slPdfPath = path.join(tmpDir, 'sl_redline_base.pdf');
    const appPdfPath = path.join(tmpDir, 'app_redline_marked.pdf');
    const cropsDir = path.join(tmpDir, 'crops');

    const pyExe = path.resolve(
      process.cwd(),
      process.platform === 'win32' ? 'python/.venv/Scripts/python.exe' : 'python/.venv/bin/python'
    );
    const pyScript = `
import fitz, sys

sl_path, app_path = sys.argv[1], sys.argv[2]

def draw_base(doc):
    pg = doc.new_page(width=1190, height=842)
    s = pg.new_shape()
    s.draw_rect(fitz.Rect(30, 30, 1160, 812))
    s.draw_rect(fitz.Rect(200, 180, 500, 620))
    # Outer top grid bubble in margin (should be masked by BORDER_FRAME / GRID_BUBBLE)
    s.draw_circle(fitz.Point(350, 14), 10)
    s.finish(color=(0, 0, 0), width=1.2)
    s.commit()
    pg.insert_text((345, 17), "X3", fontsize=8)
    pg.insert_text((240, 220), "5100 SH", fontsize=12)
    pg.insert_text((240, 380), "remove", fontsize=12)
    return pg

sl = fitz.open()
draw_base(sl)
sl.save(sl_path)

app = fitz.open()
ap = draw_base(app)
# 1. Digital PDF FreeText annotation (Upper-Center)
annot = ap.add_freetext_annot(fitz.Rect(460, 110, 650, 150), "Increase headroom to 5400 mm", fontsize=10)
annot.set_info(title="Reviewer", subject="Comment")
annot.update()

# 2. Red pen box around 5100 SH (Upper-Left)
r_shape = ap.new_shape()
r_shape.draw_rect(fitz.Rect(225, 200, 345, 240))
r_shape.finish(color=(0.92, 0.08, 0.08), width=3.5)
r_shape.commit()

# 3. Blue pen callout on right (Middle-Right)
b_shape = ap.new_shape()
b_shape.draw_rect(fitz.Rect(860, 400, 980, 450))
b_shape.finish(color=(0.06, 0.25, 0.92), width=3.5)
b_shape.commit()

# 4. Green & Purple pen strokes (Lower-Center / Middle-Left)
g_shape = ap.new_shape()
g_shape.draw_rect(fitz.Rect(520, 640, 640, 680))
g_shape.finish(color=(0.08, 0.72, 0.22), width=3.5)
g_shape.commit()

p_shape = ap.new_shape()
p_shape.draw_rect(fitz.Rect(110, 430, 190, 475))
p_shape.finish(color=(0.62, 0.12, 0.84), width=3.5)
p_shape.commit()

# 5. Bold black-ink hand-drawn X cross-out over "remove" (Middle-Left)
k_shape = ap.new_shape()
k_shape.draw_line(fitz.Point(225, 360), fitz.Point(335, 415))
k_shape.draw_line(fitz.Point(335, 360), fitz.Point(225, 415))
k_shape.finish(color=(0.02, 0.02, 0.02), width=3.2)
k_shape.commit()

app.save(app_path)
`;

    await execFileAsync(pyExe, ['-c', pyScript, slPdfPath, appPdfPath]);

    const worker = new PythonRedlineHunterWorker();
    const out = await worker.huntRedlines({
      slPdfPath,
      approvedPdfPath: appPdfPath,
      cropsDir,
      pairs: [
        {
          pairId: 'pair-1',
          sheetCategory: 'G_SHEET',
          sheetCode: 'G-1',
          elevatorIds: ['PE01'],
          slPage: { pageNumber: 1, rotationDeg: 0, skewDeg: 0 },
          approvedPage: { pageNumber: 1, rotationDeg: 0, skewDeg: 0 },
        },
      ],
    });

    assert.strictEqual(out.pagesScanned, 1);
    assert.ok(out.filteredNoise.some((n) => n.category === 'BORDER_FRAME'));

    const digitalFindings = out.candidates.filter((c) => c.detectorKind === 'DIGITAL_ANNOTATION');
    const colorFindings = out.candidates.filter((c) => c.detectorKind === 'COLOR_INK_HSV');
    const blackHwFindings = out.candidates.filter((c) => c.detectorKind === 'BLACK_HANDWRITING');

    assert.strictEqual(digitalFindings.length, 1, 'Expected 1 DIGITAL_ANNOTATION finding');
    assert.ok(digitalFindings[0].ocrText.includes('5400 mm'));
    assert.ok(colorFindings.some((c) => c.inkColor === 'RED'), 'Expected RED ink');
    assert.ok(colorFindings.some((c) => c.inkColor === 'BLUE'), 'Expected BLUE ink');
    assert.ok(colorFindings.some((c) => c.inkColor === 'GREEN'), 'Expected GREEN ink');
    assert.ok(colorFindings.some((c) => c.inkColor === 'PURPLE'), 'Expected PURPLE ink');
    assert.ok(blackHwFindings.length >= 1, 'Expected BLACK_HANDWRITING X cross-out finding');

    for (const c of out.candidates) {
      assert.strictEqual(c.requiresHumanReview, true);
      assert.ok(c.locationLabel && c.locationLabel.includes('-'), `Expected locationLabel on ${c.findingId}`);
      await fs.access(path.join(cropsDir, c.approvedCropFilename));
      assert.ok(c.slCropFilename);
      await fs.access(path.join(cropsDir, c.slCropFilename));
    }
  });

  it('scans shared Approved pages once across multi-SL pairs without duplicating findings', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-f8-multi-'));
    tempRoots.push(tmpDir);
    const slPdfPath = path.join(tmpDir, 'sl_multi.pdf');
    const appPdfPath = path.join(tmpDir, 'app_shared.pdf');
    const cropsDir = path.join(tmpDir, 'crops');

    const pyExe = path.resolve(
      process.cwd(),
      process.platform === 'win32' ? 'python/.venv/Scripts/python.exe' : 'python/.venv/bin/python'
    );
    const pyScript = `
import fitz, sys

sl_path, app_path = sys.argv[1], sys.argv[2]

def draw_base(doc):
    pg = doc.new_page(width=1190, height=842)
    s = pg.new_shape()
    s.draw_rect(fitz.Rect(30, 30, 1160, 812))
    s.draw_rect(fitz.Rect(200, 180, 500, 620))
    s.finish(color=(0, 0, 0), width=1.2)
    s.commit()
    pg.insert_text((240, 220), "5100 SH", fontsize=12)
    return pg

sl = fitz.open()
draw_base(sl)
draw_base(sl)
sl.save(sl_path)

app = fitz.open()
ap = draw_base(app)
r_shape = ap.new_shape()
r_shape.draw_rect(fitz.Rect(225, 200, 345, 240))
r_shape.finish(color=(0.92, 0.08, 0.08), width=3.5)
r_shape.commit()
app.save(app_path)
`;

    await execFileAsync(pyExe, ['-c', pyScript, slPdfPath, appPdfPath]);

    const worker = new PythonRedlineHunterWorker();
    const out = await worker.huntRedlines({
      slPdfPath,
      approvedPdfPath: appPdfPath,
      cropsDir,
      pairs: [
        {
          pairId: 'pair-a',
          sheetCategory: 'LAYOUT_A_SHEET',
          sheetCode: 'A-1',
          elevatorIds: ['A1'],
          slPage: { pageNumber: 1, rotationDeg: 0, skewDeg: 0 },
          approvedPage: { pageNumber: 1, rotationDeg: 0, skewDeg: 0 },
        },
        {
          pairId: 'pair-b',
          sheetCategory: 'LAYOUT_A_SHEET',
          sheetCode: 'A-1',
          elevatorIds: ['A2'],
          slPage: { pageNumber: 2, rotationDeg: 0, skewDeg: 0 },
          approvedPage: { pageNumber: 1, rotationDeg: 0, skewDeg: 0 },
        },
      ],
    });

    assert.strictEqual(out.pagesScanned, 1);
    const redFindings = out.candidates.filter(
      (c) => c.detectorKind === 'COLOR_INK_HSV' && c.inkColor === 'RED'
    );
    assert.strictEqual(redFindings.length, 1, 'Expected shared Approved page color ink once');
    assert.deepStrictEqual(redFindings[0].elevatorIds, ['A1', 'A2']);
  });

  it('vectorized CC filter helper applies min/max geometry bounds without losing valid components', async () => {
    const pyExe = path.resolve(
      process.cwd(),
      process.platform === 'win32' ? 'python/.venv/Scripts/python.exe' : 'python/.venv/bin/python'
    );
    const pyDir = path.resolve(process.cwd(), 'python');
    const pyCheck = `
import sys, numpy as np
sys.path.insert(0, sys.argv[1])
import redline_hunter as rh

stats = np.array([
    [0, 0, 1000, 1000, 999999],  # background label 0 (always excluded)
    [10, 20, 9, 20, 180],        # too narrow
    [10, 20, 30, 30, 159],       # area below threshold
    [10, 20, 400, 20, 8000],     # exceeds max_w=350
    [15, 25, 30, 20, 600],       # exact valid component for color ink / black threshold check
], dtype=np.int32)

assert rh._filter_cc_boxes(stats[:1], 160, 10, 10) == []
assert rh._filter_cc_boxes(stats, 160, 10, 10) == [(10, 20, 400, 20), (15, 25, 30, 20)]
assert rh._filter_cc_boxes(stats, 500, 22, 14, max_w=350, max_h=350) == [(15, 25, 30, 20)]
print("cc_filter_ok=True")
`;
    const { stdout } = await execFileAsync(pyExe, ['-c', pyCheck, pyDir]);
    assert.ok(stdout.includes('cc_filter_ok=True'));
  });

  it('rejects clean CAD geometry and uniform printed text while detecting black-ink handwriting and computing 3x3 locationLabel', async () => {
    const pyExe = path.resolve(
      process.cwd(),
      process.platform === 'win32' ? 'python/.venv/Scripts/python.exe' : 'python/.venv/bin/python'
    );
    const pyScript = `
import os, sys, cv2, numpy as np
sys.path.insert(0, os.path.abspath("python"))
import redline_hunter as rh

# 1. 3x3 locationLabel check
assert rh.compute_location_label((0.05, 0.05, 0.20, 0.20)) == "Upper-Left"
assert rh.compute_location_label((0.40, 0.40, 0.60, 0.60)) == "Middle-Center"
assert rh.compute_location_label((0.75, 0.72, 0.92, 0.88)) == "Lower-Right"

# 2. Clean CAD wall lines + thin uniform printed text must yield ZERO black handwriting boxes
cad_only = np.full((1200, 1600, 3), 255, dtype=np.uint8)
cv2.rectangle(cad_only, (150, 150), (1400, 1000), (0, 0, 0), 2)
cv2.line(cad_only, (400, 150), (400, 1000), (0, 0, 0), 2)
cv2.putText(cad_only, "5100 SH CLEARANCE", (500, 300), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (0, 0, 0), 1)
mask_cad, _ = rh.build_noise_mask_and_log(cad_only, 1)
assert rh.detect_black_handwriting_regions(cad_only, mask_cad, []) == [], "Clean CAD must not trigger black handwriting"

# 3. Bold hand-drawn X cross-out + thick organic handwritten note must be detected
marked = cad_only.copy()
cv2.line(marked, (600, 500), (760, 590), (0, 0, 0), 5)
cv2.line(marked, (760, 500), (600, 590), (0, 0, 0), 5)
bw_boxes = rh.detect_black_handwriting_regions(marked, mask_cad, [])
assert len(bw_boxes) >= 1, "Expected bold black-ink cross-out to be detected"
`;
    await execFileAsync(pyExe, ['-c', pyScript]);
  });

  it('dynamically filters repeating client-agnostic stamps across 3+ pages with saved crops while protecting engineering notes', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-f8-repstamp-'));
    tempRoots.push(tmpDir);
    const appPdfPath = path.join(tmpDir, 'app_stamps.pdf');
    const cropsDir = path.join(tmpDir, 'crops');

    const pyExe = path.resolve(
      process.cwd(),
      process.platform === 'win32' ? 'python/.venv/Scripts/python.exe' : 'python/.venv/bin/python'
    );
    const pyScript = `
import fitz, sys
app_path = sys.argv[1]

app = fitz.open()
for pno in range(1, 5):
    pg = app.new_page(width=1190, height=842)
    s = pg.new_shape()
    s.draw_rect(fitz.Rect(30, 30, 1160, 812))
    s.finish(color=(0, 0, 0), width=1.2)
    s.commit()

    if pno <= 3:
        # Repeating unknown consultant stamp in same Lower-Right location across 3 pages (purple ink)
        st = pg.new_shape()
        st.draw_rect(fitz.Rect(910, 560, 1080, 620))
        st.finish(color=(0.55, 0.12, 0.78), width=3.0)
        st.commit()
        pg.insert_text((925, 595), "ACME CORP XYZ", fontsize=12, color=(0.55, 0.12, 0.78))
    else:
        # Page 4 has an engineering comment in the same general region -> Safety Guard must protect it!
        st = pg.new_shape()
        st.draw_rect(fitz.Rect(880, 550, 1090, 625))
        st.finish(color=(0.06, 0.25, 0.92), width=3.0)
        st.commit()
        pg.insert_text((892, 592), "NOTE: CHANGE FINISH", fontsize=11, color=(0.06, 0.25, 0.92))

app.save(app_path)
`;
    await execFileAsync(pyExe, ['-c', pyScript, appPdfPath]);

    const worker = new PythonRedlineHunterWorker();
    const out = await worker.huntRedlines({
      slPdfPath: '',
      approvedPdfPath: appPdfPath,
      cropsDir,
      pairs: [1, 2, 3, 4].map((pno) => ({
        pairId: `pair-p${pno}`,
        sheetCategory: 'FLOOR_CHART',
        sheetCode: `B-${pno}`,
        elevatorIds: ['T1-PE01'],
        slPage: null,
        approvedPage: { pageNumber: pno, rotationDeg: 0, skewDeg: 0 },
      })),
    });

    const stamps = out.filteredNoise.filter((n) => n.category === 'APPROVAL_STAMP');
    assert.strictEqual(stamps.length, 3, 'All 3 repeating ACME CORP XYZ stamps must be auto-filtered');
    for (const st of stamps) {
      assert.ok(st.cropFilename, 'Filtered stamp must preserve cropFilename for UI verification dropdown');
      assert.strictEqual(st.locationLabel, 'Lower-Right');
      await fs.access(path.join(cropsDir, st.cropFilename!));
    }

    assert.strictEqual(out.candidates.length, 1, 'Page 4 engineering note must be retained');
    assert.strictEqual(out.candidates[0].approvedPageNumber, 4);
    assert.ok(/CHANGE\s+FINISH/i.test(out.candidates[0].ocrText));
  });
});

describe('GAD-F8 Modular VisionReader Adapter', () => {
  const tempRoots: string[] = [];

  after(async () => {
    await Promise.all(
      tempRoots.map((dir) => fs.rm(dir, { recursive: true, force: true }))
    );
  });

  it('keeps OFFLINE_OCR untouched and supports opt-in POC Vision API enrichment with fallback', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-f8-vr-'));
    tempRoots.push(tmpDir);
    await fs.writeFile(path.join(tmpDir, 'crop_1_app.png'), Buffer.from('PNG'));

    const sampleCandidate: GadRedlineFindingCandidate = {
      findingId: 'red-001',
      pairId: 'pair-1',
      slPageNumber: 1,
      approvedPageNumber: 1,
      sheetCategory: 'LAYOUT_A_SHEET',
      sheetCode: 'A-1',
      elevatorIds: ['PE01'],
      detectorKind: 'COLOR_INK_HSV',
      inkColor: 'RED',
      approvedRectNorm: [0.2, 0.2, 0.4, 0.4],
      slRectNorm: [0.2, 0.2, 0.4, 0.4],
      approvedCropFilename: 'crop_1_app.png',
      slCropFilename: 'crop_1_sl.png',
      ocrText: 'unreadable',
      nearestCadContext: ['5100 SH'],
      ocrConfidence: 0.42,
      visionReaderMode: 'OFFLINE_OCR',
      requiresHumanReview: true,
      reviewReason: 'Low confidence',
    };

    const offline = new OfflineRapidOcrVisionReader();
    const offOut = await offline.enrichCandidates([sampleCandidate], tmpDir);
    assert.strictEqual(offOut[0].visionReaderMode, 'OFFLINE_OCR');
    assert.strictEqual(offOut[0].ocrText, 'unreadable');

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Increase SH to 5400 mm' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    try {
      const poc = new PocVisionApiReader({
        apiKey: 'test-key',
        endpoint: 'https://example.invalid/v1/chat/completions',
      });
      const pocOut = await poc.enrichCandidates([sampleCandidate], tmpDir);
      assert.strictEqual(pocOut[0].visionReaderMode, 'POC_VISION_API');
      assert.strictEqual(pocOut[0].ocrText, 'Increase SH to 5400 mm');
      assert.ok(pocOut[0].ocrConfidence >= 0.85);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('OPT-07: PocVisionApiReader aborts stalled fetch cleanly via timeoutMs and returns original candidates', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-f8-vr-timeout-'));
    tempRoots.push(tmpDir);
    await fs.writeFile(path.join(tmpDir, 'crop_1_app.png'), Buffer.from('PNG'));

    const sampleCandidate: GadRedlineFindingCandidate = {
      findingId: 'red-timeout',
      pairId: 'pair-1',
      slPageNumber: 1,
      approvedPageNumber: 1,
      sheetCategory: 'LAYOUT_A_SHEET',
      sheetCode: 'A-1',
      elevatorIds: ['PE01'],
      detectorKind: 'COLOR_INK_HSV',
      inkColor: 'RED',
      approvedRectNorm: [0.2, 0.2, 0.4, 0.4],
      slRectNorm: [0.2, 0.2, 0.4, 0.4],
      approvedCropFilename: 'crop_1_app.png',
      slCropFilename: 'crop_1_sl.png',
      ocrText: 'original text',
      nearestCadContext: ['5100 SH'],
      ocrConfidence: 0.42,
      visionReaderMode: 'OFFLINE_OCR',
      requiresHumanReview: true,
      reviewReason: 'Low confidence',
    };

    const origFetch = globalThis.fetch;
    globalThis.fetch = ((_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        const sig = init?.signal;
        if (!sig) return;
        if (sig.aborted) {
          reject(sig.reason ?? new Error('Aborted'));
          return;
        }
        sig.addEventListener('abort', () => {
          reject(sig.reason ?? new Error('Aborted'));
        });
      })) as typeof fetch;

    try {
      const start = Date.now();
      const poc = new PocVisionApiReader({
        apiKey: 'test-key',
        endpoint: 'https://example.invalid/v1/chat/completions',
        timeoutMs: 100,
      });
      const out = await poc.enrichCandidates([sampleCandidate], tmpDir);
      const elapsed = Date.now() - start;
      assert.strictEqual(out[0]!.ocrText, 'original text');
      assert.strictEqual(out[0]!.visionReaderMode, 'OFFLINE_OCR');
      assert.ok(elapsed < 2000, `Expected quick timeout abort, took ${elapsed}ms`);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe('GAD-F8 Redline Hunt REST API & Crop Serving', () => {
  const tempRoots: string[] = [];

  after(async () => {
    await Promise.all(
      tempRoots.map((dir) => fs.rm(dir, { recursive: true, force: true }))
    );
  });

  async function buildMockedApp() {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-gad-f8-api-'));
    tempRoots.push(tempRoot);
    const store = new GadWorkspaceStore(tempRoot);

    const inspector: PdfInventoryInspector = {
      async inspectAndRender(_pdfPath: string, thumbsDir: string): Promise<PdfInspectionResult> {
        await fs.mkdir(thumbsDir, { recursive: true });
        await fs.writeFile(path.join(thumbsDir, 'page_0001.png'), Buffer.from('PNG'));
        return {
          pageCount: 1,
          producer: 'UnitTest',
          creator: 'UnitTest',
          documentEncodingSummary: 'PURE_SCAN_NO_TEXT',
          pages: [
            {
              pageNumber: 1,
              widthPt: 1190,
              heightPt: 842,
              orientation: 'LANDSCAPE',
              pdfRotationDeg: 0,
              textCharCount: 0,
              vectorPathCount: 0,
              imageCount: 1,
              annotCount: 0,
              hasShxAnnotations: false,
              hasAdobeMarkups: false,
              encodingKind: 'PURE_SCAN_NO_TEXT',
              thumbFilename: 'page_0001.png',
            },
          ],
        };
      },
    };

    const triageWorker: PageTriageWorker = {
      async triagePdf(_pdfPath: string, normDir: string): Promise<GadPageTriageState[]> {
        await fs.mkdir(normDir, { recursive: true });
        await fs.writeFile(path.join(normDir, 'page_0001_norm.png'), Buffer.from('PNG'));
        return [
          {
            pageNumber: 1,
            pageClass: 'CAD_DRAWING',
            autoSkipped: false,
            effectiveSkipped: false,
            manualOverride: null,
            detectedRotationFixDeg: 0,
            effectiveRotationDeg: 0,
            skewDeg: 0,
            confidence: 0.99,
            reasons: ['test'],
            normThumbFilename: 'page_0001_norm.png',
          },
        ];
      },
      async renderSingleNormalizedThumb(_p, _n, outPng) {
        await fs.writeFile(outPng, Buffer.from('PNG'));
      },
    };

    const discoveryWorker: SheetDiscoveryWorker = {
      async discoverPages(): Promise<GadPageDiscovery[]> {
        return [
          makeDiscoveryPage(1, 'G_SHEET', {
            sheetCode: 'G-1',
            elevatorIds: ['PE01'],
          }),
        ];
      },
    };

    const specWorker: SpecExtractionWorker = {
      async extractSpecs(input: SpecExtractionInput) {
        return {
          slPages: input.slPages.map((pg) => ({
            slot: 'slPdf',
            pageNumber: pg.pageNumber,
            sheetCategory: pg.sheetCategory,
            sheetCode: pg.sheetCode,
            extractionMethod: 'RAPIDOCR_CROP',
            specParams: [],
            dimensionCallouts: [],
            floorCharts: [],
            digitalAnnotations: [],
            warnings: [],
          })),
          approvedPages: input.approvedPages.map((pg) => ({
            slot: 'approvedPdf',
            pageNumber: pg.pageNumber,
            sheetCategory: pg.sheetCategory,
            sheetCode: pg.sheetCode,
            extractionMethod: 'RAPIDOCR_CROP',
            specParams: [],
            dimensionCallouts: [],
            floorCharts: [],
            digitalAnnotations: [],
            warnings: [],
          })),
        };
      },
    };

    const huntWorker: RedlineHunterWorker = {
      async huntRedlines(input: RedlineHuntInput) {
        await fs.writeFile(path.join(input.cropsDir, 'redline_pair-1_p1_001_app.png'), Buffer.from('PNG_APP'));
        await fs.writeFile(path.join(input.cropsDir, 'redline_pair-1_p1_001_sl.png'), Buffer.from('PNG_SL'));
        return {
          pagesScanned: 1,
          candidates: [
            {
              findingId: 'red-001',
              pairId: 'pair-1',
              slPageNumber: 1,
              approvedPageNumber: 1,
              sheetCategory: 'G_SHEET',
              sheetCode: 'G-1',
              elevatorIds: ['PE01'],
              detectorKind: 'COLOR_INK_HSV',
              inkColor: 'RED',
              approvedRectNorm: [0.1, 0.2, 0.3, 0.4],
              slRectNorm: [0.1, 0.2, 0.3, 0.4],
              approvedCropFilename: 'redline_pair-1_p1_001_app.png',
              slCropFilename: 'redline_pair-1_p1_001_sl.png',
              ocrText: 'Keep Fireman Switch',
              nearestCadContext: ['FIREMAN SWITCH'],
              ocrConfidence: 0.72,
              visionReaderMode: 'OFFLINE_OCR',
              requiresHumanReview: true,
              reviewReason: 'Handwritten or low-confidence OCR markup (DEC-011 fail-loudly).',
            },
          ],
          filteredNoise: [
            {
              sourcePage: 1,
              category: 'APPROVAL_STAMP',
              label: 'LODHA DMS Stamp',
              rectNorm: [0.8, 0.8, 0.95, 0.95],
            },
          ],
        };
      },
    };

    const app = createApp({
      gadWorkspaceStore: store,
      gadPdfInspector: inspector,
      gadPageTriageWorker: triageWorker,
      gadSheetDiscoveryWorker: discoveryWorker,
      gadSpecExtractionWorker: specWorker,
      gadRedlineHunterWorker: huntWorker,
      gadVisionReader: new OfflineRapidOcrVisionReader(),
    });

    return { app };
  }

  it('enforces extraction gate, persists redlines.json, serves crops securely, and invalidates on re-extract', async () => {
    const { app } = await buildMockedApp();

    const createRes = await request(app)
      .post('/api/v1/gads/projects')
      .send({ projectName: 'Tower Redline Gate', towerOrScope: 'PE01' });
    const projectId = createRes.body.data.project.projectId as string;

    await request(app)
      .post(`/api/v1/gads/projects/${projectId}/files`)
      .attach('slPdf', makeFakePdfBuffer(), 'sl.pdf')
      .attach('approvedPdf', makeFakePdfBuffer(), 'app.pdf');
    await request(app).post(`/api/v1/gads/projects/${projectId}/triage`);
    await request(app).post(`/api/v1/gads/projects/${projectId}/discover`);
    const propRes = await request(app).post(`/api/v1/gads/projects/${projectId}/mapping/propose`);
    const mapping = propRes.body.data.mapping;
    await request(app)
      .put(`/api/v1/gads/projects/${projectId}/mapping`)
      .send({ elevators: mapping.elevators, sheetPairs: mapping.sheetPairs, lock: true });

    // Reject before GAD-F7 extraction
    const earlyHunt = await request(app).post(
      `/api/v1/gads/projects/${projectId}/redlines/hunt`
    );
    assert.strictEqual(earlyHunt.status, 400);
    assert.strictEqual(earlyHunt.body.error.code, 'EXTRACTION_NOT_RUN');

    // Run extraction -> stage EXTRACTED
    await request(app).post(`/api/v1/gads/projects/${projectId}/extract`);

    // Hunt redlines -> stage REDLINES_HUNTED
    const huntRes = await request(app).post(
      `/api/v1/gads/projects/${projectId}/redlines/hunt`
    );
    assert.strictEqual(huntRes.status, 200);
    assert.strictEqual(huntRes.body.data.project.stage, 'REDLINES_HUNTED');
    assert.strictEqual(huntRes.body.data.project.redlineSummary.totalCandidates, 1);
    assert.strictEqual(huntRes.body.data.project.redlineSummary.noiseFilteredCount, 1);
    assert.strictEqual(huntRes.body.data.project.redlineSummary.requiresReviewCount, 1);

    // GET redlines returns persisted data
    const getRedRes = await request(app).get(
      `/api/v1/gads/projects/${projectId}/redlines`
    );
    assert.strictEqual(getRedRes.status, 200);
    assert.strictEqual(getRedRes.body.data.redlines.candidates[0].inkColor, 'RED');

    // Crop PNG serving works and blocks traversal
    const cropRes = await request(app).get(
      `/api/v1/gads/projects/${projectId}/crops/redline_pair-1_p1_001_app.png`
    );
    assert.strictEqual(cropRes.status, 200);
    assert.ok(cropRes.headers['content-type'].includes('image/png'));

    const badCropRes = await request(app).get(
      `/api/v1/gads/projects/${projectId}/crops/..%2Fevil.png`
    );
    assert.strictEqual(badCropRes.status, 400);

    const missingCropRes = await request(app).get(
      `/api/v1/gads/projects/${projectId}/crops/missing_crop.png`
    );
    assert.strictEqual(missingCropRes.status, 404);

    // Re-running extraction invalidates redlines.json cleanly
    const reExt = await request(app).post(`/api/v1/gads/projects/${projectId}/extract`);
    assert.strictEqual(reExt.status, 200);
    assert.strictEqual(reExt.body.data.project.stage, 'EXTRACTED');
    assert.strictEqual(reExt.body.data.project.redlineSummary, undefined);

    const postInvGet = await request(app).get(
      `/api/v1/gads/projects/${projectId}/redlines`
    );
    assert.strictEqual(postInvGet.status, 404);
  });

  it('passes all SL pages in multi-SL sheetPairs to redline hunt instead of only slPageNumbers[0]', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-gad-f8-multisl-'));
    tempRoots.push(tempRoot);
    const store = new GadWorkspaceStore(tempRoot);

    const makePages = (count: number) =>
      Array.from({ length: count }, (_, idx) => ({
        pageNumber: idx + 1,
        widthPt: 1190,
        heightPt: 842,
        orientation: 'LANDSCAPE' as const,
        pdfRotationDeg: 0,
        textCharCount: 100,
        vectorPathCount: 10,
        imageCount: 0,
        annotCount: 0,
        hasShxAnnotations: false,
        hasAdobeMarkups: false,
        encodingKind: 'NATIVE_TEXT' as const,
        thumbFilename: `page_000${idx + 1}.png`,
      }));

    const inspector: PdfInventoryInspector = {
      async inspectAndRender(pdfPath: string, thumbsDir: string): Promise<PdfInspectionResult> {
        await fs.mkdir(thumbsDir, { recursive: true });
        const count = path.basename(pdfPath).startsWith('sl') ? 2 : 1;
        for (let p = 1; p <= count; p += 1) {
          await fs.writeFile(path.join(thumbsDir, `page_000${p}.png`), Buffer.from('PNG'));
        }
        return {
          pageCount: count,
          producer: 'UnitTest',
          creator: 'UnitTest',
          documentEncodingSummary: 'NATIVE_TEXT',
          pages: makePages(count),
        };
      },
    };

    const triageWorker: PageTriageWorker = {
      async triagePdf(pdfPath: string, normDir: string): Promise<GadPageTriageState[]> {
        await fs.mkdir(normDir, { recursive: true });
        const count = path.basename(pdfPath).startsWith('sl') ? 2 : 1;
        for (let p = 1; p <= count; p += 1) {
          await fs.writeFile(path.join(normDir, `page_000${p}_norm.png`), Buffer.from('PNG'));
        }
        return Array.from({ length: count }, (_, idx) => ({
          pageNumber: idx + 1,
          pageClass: 'CAD_DRAWING' as const,
          autoSkipped: false,
          effectiveSkipped: false,
          manualOverride: null,
          detectedRotationFixDeg: 0,
          effectiveRotationDeg: 0,
          skewDeg: 0,
          confidence: 0.99,
          reasons: ['test'],
          normThumbFilename: `page_000${idx + 1}_norm.png`,
        }));
      },
      async renderSingleNormalizedThumb(_p, _n, outPng) {
        await fs.writeFile(outPng, Buffer.from('PNG'));
      },
    };

    const discoveryWorker: SheetDiscoveryWorker = {
      async discoverPages(input): Promise<GadPageDiscovery[]> {
        return input.pages.map((p) =>
          makeDiscoveryPage(p.pageNumber, 'FLOOR_CHART', {
            sheetCode: `B-${p.pageNumber + 2}`,
            elevatorIds: ['A1', 'A2'],
          })
        );
      },
    };

    const specWorker: SpecExtractionWorker = {
      async extractSpecs(input: SpecExtractionInput) {
        return {
          slPages: input.slPages.map((pg) => ({
            slot: 'slPdf',
            pageNumber: pg.pageNumber,
            sheetCategory: pg.sheetCategory,
            sheetCode: pg.sheetCode,
            extractionMethod: 'NATIVE_PDF',
            specParams: [],
            dimensionCallouts: [],
            floorCharts: [],
            digitalAnnotations: [],
            warnings: [],
          })),
          approvedPages: input.approvedPages.map((pg) => ({
            slot: 'approvedPdf',
            pageNumber: pg.pageNumber,
            sheetCategory: pg.sheetCategory,
            sheetCode: pg.sheetCode,
            extractionMethod: 'NATIVE_PDF',
            specParams: [],
            dimensionCallouts: [],
            floorCharts: [],
            digitalAnnotations: [],
            warnings: [],
          })),
        };
      },
    };

    let capturedPairs: RedlineHuntInput['pairs'] = [];
    const huntWorker: RedlineHunterWorker = {
      async huntRedlines(input: RedlineHuntInput) {
        capturedPairs = input.pairs;
        return {
          pagesScanned: 1,
          candidates: [],
          filteredNoise: [],
        };
      },
    };

    const app = createApp({
      gadWorkspaceStore: store,
      gadPdfInspector: inspector,
      gadPageTriageWorker: triageWorker,
      gadSheetDiscoveryWorker: discoveryWorker,
      gadSpecExtractionWorker: specWorker,
      gadRedlineHunterWorker: huntWorker,
      gadVisionReader: new OfflineRapidOcrVisionReader(),
    });

    const createRes = await request(app)
      .post('/api/v1/gads/projects')
      .send({ projectName: 'Multi SL Redline Test', towerOrScope: 'A1,A2' });
    const projectId = createRes.body.data.project.projectId as string;

    await request(app)
      .post(`/api/v1/gads/projects/${projectId}/files`)
      .attach('slPdf', makeFakePdfBuffer(), 'sl.pdf')
      .attach('approvedPdf', makeFakePdfBuffer(), 'app.pdf');
    await request(app).post(`/api/v1/gads/projects/${projectId}/triage`);
    await request(app).post(`/api/v1/gads/projects/${projectId}/discover`);
    const propRes = await request(app).post(`/api/v1/gads/projects/${projectId}/mapping/propose`);
    const mapping = propRes.body.data.mapping;
    const putRes = await request(app)
      .put(`/api/v1/gads/projects/${projectId}/mapping`)
      .send({
        elevators: mapping.elevators,
        sheetPairs: [
          {
            ...mapping.sheetPairs[0],
            slPageNumbers: [1, 2],
            approvedPageNumbers: [1],
            resolutionStatus: 'CONFIRMED',
          },
        ],
        lock: true,
      });
    assert.strictEqual(putRes.status, 200);
    const extractRes = await request(app).post(`/api/v1/gads/projects/${projectId}/extract`);
    assert.strictEqual(extractRes.status, 200);
    const huntRes = await request(app).post(`/api/v1/gads/projects/${projectId}/redlines/hunt`);
    assert.strictEqual(huntRes.status, 200);
    assert.deepStrictEqual(
      capturedPairs.map((p) => [p.slPage?.pageNumber ?? null, p.approvedPage?.pageNumber ?? null]),
      [
        [1, 1],
        [2, 1],
      ]
    );
  });

  it('narrows multi-SL × multi-APP redline hunt pairs by overlapping lifts and deduplicates identical overlapping candidates', async () => {
    // 1. Unit check for deduplicateRedlineCandidates
    const merged = deduplicateRedlineCandidates([
      {
        findingId: 'red-1',
        pairId: 'pair-3',
        slPageNumber: 3,
        approvedPageNumber: 2,
        sheetCategory: 'I_SHEET',
        sheetCode: 'I-1',
        elevatorIds: ['T1-PE01'],
        detectorKind: 'COLOR_INK_HSV',
        inkColor: 'BLUE',
        approvedRectNorm: [0.40, 0.25, 0.55, 0.35],
        slRectNorm: [0.40, 0.25, 0.55, 0.35],
        approvedCropFilename: 'a1.png',
        slCropFilename: 's1.png',
        ocrText: 'Note *2 cancel trap door',
        nearestCadContext: [],
        ocrConfidence: 0.91,
        visionReaderMode: 'OFFLINE_OCR',
        requiresHumanReview: true,
        reviewReason: 'Blue ink note',
      },
      {
        findingId: 'red-2',
        pairId: 'pair-3',
        slPageNumber: 4,
        approvedPageNumber: 2,
        sheetCategory: 'I_SHEET',
        sheetCode: 'I-1',
        elevatorIds: ['T1-PE02'],
        detectorKind: 'COLOR_INK_HSV',
        inkColor: 'BLUE',
        approvedRectNorm: [0.402, 0.251, 0.548, 0.352],
        slRectNorm: [0.402, 0.251, 0.548, 0.352],
        approvedCropFilename: 'a2.png',
        slCropFilename: 's2.png',
        ocrText: 'Note *2 cancel trap door',
        nearestCadContext: [],
        ocrConfidence: 0.9,
        visionReaderMode: 'OFFLINE_OCR',
        requiresHumanReview: true,
        reviewReason: 'Blue ink note',
      },
    ]);
    assert.strictEqual(merged.length, 1);
    assert.deepStrictEqual(merged[0].elevatorIds, ['T1-PE01', 'T1-PE02']);

    // 2. Integration check: 2 SL (PE01, PE02) × 2 APP (PE01, PE02) narrows from 4 pairs -> 2 matching pairs
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-gad-f8-nxm-'));
    tempRoots.push(tempRoot);
    const store = new GadWorkspaceStore(tempRoot);

    const makePages = (count: number) =>
      Array.from({ length: count }, (_, idx) => ({
        pageNumber: idx + 1,
        widthPt: 1190,
        heightPt: 842,
        orientation: 'LANDSCAPE' as const,
        pdfRotationDeg: 0,
        textCharCount: 100,
        vectorPathCount: 10,
        imageCount: 0,
        annotCount: 0,
        hasShxAnnotations: false,
        hasAdobeMarkups: false,
        encodingKind: 'NATIVE_TEXT' as const,
        thumbFilename: `page_000${idx + 1}.png`,
      }));

    const inspector: PdfInventoryInspector = {
      async inspectAndRender(_pdfPath: string, thumbsDir: string): Promise<PdfInspectionResult> {
        await fs.mkdir(thumbsDir, { recursive: true });
        for (let p = 1; p <= 2; p += 1) {
          await fs.writeFile(path.join(thumbsDir, `page_000${p}.png`), Buffer.from('PNG'));
        }
        return {
          pageCount: 2,
          producer: 'UnitTest',
          creator: 'UnitTest',
          documentEncodingSummary: 'NATIVE_TEXT',
          pages: makePages(2),
        };
      },
    };

    const triageWorker: PageTriageWorker = {
      async triagePdf(_pdfPath: string, normDir: string): Promise<GadPageTriageState[]> {
        await fs.mkdir(normDir, { recursive: true });
        for (let p = 1; p <= 2; p += 1) {
          await fs.writeFile(path.join(normDir, `page_000${p}_norm.png`), Buffer.from('PNG'));
        }
        return Array.from({ length: 2 }, (_, idx) => ({
          pageNumber: idx + 1,
          pageClass: 'CAD_DRAWING' as const,
          autoSkipped: false,
          effectiveSkipped: false,
          manualOverride: null,
          detectedRotationFixDeg: 0,
          effectiveRotationDeg: 0,
          skewDeg: 0,
          confidence: 0.99,
          reasons: ['test'],
          normThumbFilename: `page_000${idx + 1}_norm.png`,
        }));
      },
      async renderSingleNormalizedThumb(_p, _n, outPng) {
        await fs.writeFile(outPng, Buffer.from('PNG'));
      },
    };

    const discoveryWorker: SheetDiscoveryWorker = {
      async discoverPages(): Promise<GadPageDiscovery[]> {
        return [
          makeDiscoveryPage(1, 'I_SHEET', { sheetCode: 'I-1', elevatorIds: ['T1-PE01'] }),
          makeDiscoveryPage(2, 'I_SHEET', { sheetCode: 'I-2', elevatorIds: ['T1-PE02'] }),
        ];
      },
    };

    const specWorker: SpecExtractionWorker = {
      async extractSpecs(input: SpecExtractionInput) {
        return {
          slPages: input.slPages.map((pg) => ({
            slot: 'slPdf',
            pageNumber: pg.pageNumber,
            sheetCategory: pg.sheetCategory,
            sheetCode: pg.sheetCode,
            extractionMethod: 'NATIVE_PDF',
            specParams: [],
            dimensionCallouts: [],
            floorCharts: [],
            digitalAnnotations: [],
            warnings: [],
          })),
          approvedPages: input.approvedPages.map((pg) => ({
            slot: 'approvedPdf',
            pageNumber: pg.pageNumber,
            sheetCategory: pg.sheetCategory,
            sheetCode: pg.sheetCode,
            extractionMethod: 'NATIVE_PDF',
            specParams: [],
            dimensionCallouts: [],
            floorCharts: [],
            digitalAnnotations: [],
            warnings: [],
          })),
        };
      },
    };

    let capturedPairs: RedlineHuntInput['pairs'] = [];
    const huntWorker: RedlineHunterWorker = {
      async huntRedlines(input: RedlineHuntInput) {
        capturedPairs = input.pairs;
        return { pagesScanned: 2, candidates: [], filteredNoise: [] };
      },
    };

    const app = createApp({
      gadWorkspaceStore: store,
      gadPdfInspector: inspector,
      gadPageTriageWorker: triageWorker,
      gadSheetDiscoveryWorker: discoveryWorker,
      gadSpecExtractionWorker: specWorker,
      gadRedlineHunterWorker: huntWorker,
      gadVisionReader: new OfflineRapidOcrVisionReader(),
    });

    const createRes = await request(app)
      .post('/api/v1/gads/projects')
      .send({ projectName: 'N x M Redline Narrowing', towerOrScope: 'T1-PE01,T1-PE02' });
    const projectId = createRes.body.data.project.projectId as string;

    await request(app)
      .post(`/api/v1/gads/projects/${projectId}/files`)
      .attach('slPdf', makeFakePdfBuffer(), 'sl.pdf')
      .attach('approvedPdf', makeFakePdfBuffer(), 'app.pdf');
    await request(app).post(`/api/v1/gads/projects/${projectId}/triage`);
    await request(app).post(`/api/v1/gads/projects/${projectId}/discover`);
    const propRes = await request(app).post(`/api/v1/gads/projects/${projectId}/mapping/propose`);
    const mapping = propRes.body.data.mapping;
    await request(app)
      .put(`/api/v1/gads/projects/${projectId}/mapping`)
      .send({
        elevators: mapping.elevators,
        sheetPairs: [
          {
            ...mapping.sheetPairs[0],
            slPageNumbers: [1, 2],
            approvedPageNumbers: [1, 2],
            resolutionStatus: 'CONFIRMED',
          },
        ],
        lock: true,
      });
    await request(app).post(`/api/v1/gads/projects/${projectId}/extract`);
    const huntRes = await request(app).post(`/api/v1/gads/projects/${projectId}/redlines/hunt`);
    assert.strictEqual(huntRes.status, 200);
    assert.deepStrictEqual(
      capturedPairs.map((p) => [p.slPage?.pageNumber ?? null, p.approvedPage?.pageNumber ?? null]),
      [
        [1, 1],
        [2, 2],
      ]
    );
  });
});
