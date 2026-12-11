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

  it('detects red/blue ink markups and black-ink cross-outs while filtering border grid bubbles and saving paired crops', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-f8-py-'));
    tempRoots.push(tmpDir);
    const slPdfPath = path.join(tmpDir, 'sl_redline_base.pdf');
    const appPdfPath = path.join(tmpDir, 'app_redline_marked.pdf');
    const cropsDir = path.join(tmpDir, 'crops');

    const pyExe = path.resolve(process.cwd(), 'python/.venv/Scripts/python.exe');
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
# 1. Red pen circle + note around 5100 SH
r_shape = ap.new_shape()
r_shape.draw_rect(fitz.Rect(225, 200, 345, 240))
r_shape.finish(color=(0.92, 0.08, 0.08), width=3.5)
r_shape.commit()
ap.insert_text((360, 225), "CHANGE TO 5400", fontsize=13, color=(0.9, 0.08, 0.08))

# 2. Blue pen arrow/tick on right side
b_shape = ap.new_shape()
b_shape.draw_rect(fitz.Rect(680, 440, 790, 490))
b_shape.finish(color=(0.06, 0.25, 0.92), width=3.5)
b_shape.commit()

# 3. Black-ink cross-out hatch over "remove" + handwritten-style "TO KEEP"
k_shape = ap.new_shape()
for off in range(0, 65, 10):
    k_shape.draw_line(fitz.Point(235 + off, 368), fitz.Point(245 + off, 392))
k_shape.draw_rect(fitz.Rect(310, 365, 415, 395))
k_shape.finish(color=(0.02, 0.02, 0.02), width=2.8)
k_shape.commit()
ap.insert_text((318, 385), "TO KEEP", fontsize=11, color=(0.02, 0.02, 0.02))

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

    const colorFindings = out.candidates.filter((c) => c.detectorKind === 'COLOR_INK_HSV');
    const crossFindings = out.candidates.filter((c) => c.detectorKind === 'BLACK_CROSSOUT_DIFF');
    assert.ok(colorFindings.length >= 2, 'Expected both red and blue HSV ink findings');
    assert.ok(
      colorFindings.some((c) => c.inkColor === 'RED'),
      'Expected RED ink finding'
    );
    assert.ok(
      colorFindings.some((c) => c.inkColor === 'BLUE'),
      'Expected BLUE ink finding'
    );
    assert.ok(crossFindings.length >= 1, 'Expected BLACK_CROSSOUT_DIFF finding for black hatch');

    for (const c of out.candidates) {
      assert.strictEqual(c.requiresHumanReview, true);
      await fs.access(path.join(cropsDir, c.approvedCropFilename));
      assert.ok(c.slCropFilename);
      await fs.access(path.join(cropsDir, c.slCropFilename));
    }
  });

  it('scans multi-SL and shared-Approved pairs without duplicating color ink or skipping second SL diffs', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-f8-multi-'));
    tempRoots.push(tmpDir);
    const slPdfPath = path.join(tmpDir, 'sl_multi.pdf');
    const appPdfPath = path.join(tmpDir, 'app_shared.pdf');
    const cropsDir = path.join(tmpDir, 'crops');

    const pyExe = path.resolve(process.cwd(), 'python/.venv/Scripts/python.exe');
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

def draw_black_hatch(pg):
    k = pg.new_shape()
    for off in range(0, 65, 10):
        k.draw_line(fitz.Point(235 + off, 368), fitz.Point(245 + off, 392))
    k.draw_rect(fitz.Rect(310, 365, 415, 395))
    k.finish(color=(0.02, 0.02, 0.02), width=2.8)
    k.commit()

sl = fitz.open()
# Page 1 already contains the black hatch (so no black cross-out diff against app_p1)
sl_p1 = draw_base(sl)
draw_black_hatch(sl_p1)
# Page 2 omits the black hatch (so app_p1 vs sl_p2 MUST trigger BLACK_CROSSOUT_DIFF)
draw_base(sl)
sl.save(sl_path)

app = fitz.open()
ap = draw_base(app)
draw_black_hatch(ap)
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

    const secondSlCrossOuts = out.candidates.filter(
      (c) =>
        c.pairId === 'pair-b' &&
        c.slPageNumber === 2 &&
        c.approvedPageNumber === 1 &&
        c.detectorKind === 'BLACK_CROSSOUT_DIFF'
    );
    assert.ok(
      secondSlCrossOuts.length >= 1,
      'Expected BLACK_CROSSOUT_DIFF against second SL page on shared Approved page'
    );
  });

  it('guards findTransformECC on incompatible or uniform sheets while aligning shifted matching sheets', async () => {
    const pyExe = path.resolve(process.cwd(), 'python/.venv/Scripts/python.exe');
    const pyDir = path.resolve(process.cwd(), 'python');
    const pyCheck = `
import sys, numpy as np, cv2
sys.path.insert(0, sys.argv[1])
import redline_hunter as rh

ecc_calls = 0
orig_ecc = cv2.findTransformECC
def spy_ecc(*args, **kwargs):
    global ecc_calls
    ecc_calls += 1
    return orig_ecc(*args, **kwargs)
cv2.findTransformECC = spy_ecc

# 1. Blank sheet -> must skip ECC completely
blank = np.full((600, 800), 255, dtype=np.uint8)
drawing = np.full((600, 800), 255, dtype=np.uint8)
cv2.rectangle(drawing, (60, 60), (740, 540), 0, 3)
res_blank = rh.align_sl_to_approved_gray(drawing, blank)
assert res_blank is blank and ecc_calls == 0

# 2. Orthogonal/incompatible patterns -> must skip ECC via pre-correlation check
ortho = np.full((600, 800), 255, dtype=np.uint8)
for x in range(150, 650, 40):
    cv2.line(ortho, (x, 120), (x, 480), 0, 3)
app_boxes = np.full((600, 800), 255, dtype=np.uint8)
cv2.rectangle(app_boxes, (10, 10), (40, 40), 0, 3)
res_incompat = rh.align_sl_to_approved_gray(app_boxes, ortho)
assert res_incompat is ortho and ecc_calls == 0

# 3. Genuine matched sheet with 4px shift -> must run bounded ECC and improve correlation
base = np.full((600, 800), 255, dtype=np.uint8)
cv2.rectangle(base, (50, 50), (750, 550), 0, 3)
cv2.rectangle(base, (180, 150), (420, 400), 0, 3)
cv2.putText(base, "5100 SH", (220, 260), cv2.FONT_HERSHEY_SIMPLEX, 1.1, 0, 3)
shifted = cv2.warpAffine(base, np.float32([[1, 0, 4], [0, 1, 3]]), (800, 600), borderValue=255)
res_aligned = rh.align_sl_to_approved_gray(shifted, base)
assert ecc_calls == 1
assert float(np.mean(np.abs(res_aligned.astype(np.float32) - shifted.astype(np.float32)))) < float(np.mean(np.abs(base.astype(np.float32) - shifted.astype(np.float32))))
print("ecc_guard_ok=True")
`;
    const { stdout } = await execFileAsync(pyExe, ['-c', pyCheck, pyDir]);
    assert.ok(stdout.includes('ecc_guard_ok=True'));
  });

  it('vectorized CC filter helper applies min/max geometry bounds without losing valid components', async () => {
    const pyExe = path.resolve(process.cwd(), 'python/.venv/Scripts/python.exe');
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

  it('filters shifted clean CAD text and client approval stamps while retaining genuine additions and SL-side context', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-f8-shift-'));
    tempRoots.push(tmpDir);
    const slPdfPath = path.join(tmpDir, 'sl_shift.pdf');
    const appPdfPath = path.join(tmpDir, 'app_shift.pdf');
    const cropsDir = path.join(tmpDir, 'crops');

    const pyExe = path.resolve(process.cwd(), 'python/.venv/Scripts/python.exe');
    const pyScript = `
import fitz, sys
sl_path, app_path = sys.argv[1], sys.argv[2]

sl = fitz.open()
sp = sl.new_page(width=1190, height=842)
sp.insert_text((260, 220), "Ceiling level", fontsize=14)
sp.insert_text((520, 290), "FRD AE", fontsize=14)
sp.insert_text((260, 440), "FB-9B", fontsize=12)
sl.save(sl_path)

app = fitz.open()
ap = app.new_page(width=1190, height=842)
# Shifted >60px vertically (> 28px margin) without any redline meaning
ap.insert_text((260, 310), "Ceiling level", fontsize=14)
# Shifted FRD AE with harmless V checkmark only (must align to SL and filter out)
ap.insert_text((520, 195), "FRD AE", fontsize=14)
chk = ap.new_shape()
chk.draw_line(fitz.Point(540, 174), fitz.Point(547, 181))
chk.draw_line(fitz.Point(547, 181), fitz.Point(562, 166))
chk.finish(color=(0.02, 0.02, 0.02), width=2.2)
chk.commit()
# Client blue approval stamp in right margin
ap.insert_text((840, 310), "ECOFIRST 28/10/26", fontsize=13, color=(0.06, 0.25, 0.92))
# Genuine structural addition in black ink next to FB-9B
ap.insert_text((260, 460), "Trap door", fontsize=14, color=(0.02, 0.02, 0.02))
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
          pairId: 'pair-m1',
          sheetCategory: 'CAR_INTERIOR_DRAWING',
          sheetCode: 'M-1',
          elevatorIds: ['T3-FE01'],
          slPage: { pageNumber: 1, rotationDeg: 0, skewDeg: 0 },
          approvedPage: { pageNumber: 1, rotationDeg: 0, skewDeg: 0 },
        },
      ],
    });

    assert.ok(out.filteredNoise.some((n) => n.category === 'APPROVAL_STAMP'));
    assert.ok(out.filteredNoise.some((n) => n.category === 'SHIFTED_CAD_BLOCK'));
    assert.strictEqual(
      out.candidates.some((c) => /ceiling\s+level/i.test(c.ocrText)),
      false,
      'Shifted Ceiling level label must be suppressed'
    );
    assert.strictEqual(
      out.candidates.some((c) => /frd\s*ae/i.test(c.ocrText)),
      false,
      'Shifted FRD AE with verification checkmark must align and be suppressed'
    );
    assert.strictEqual(
      out.candidates.some((c) => /ecofirst/i.test(c.ocrText)),
      false,
      'Client approval stamp must be suppressed'
    );
    const trap = out.candidates.find((c) => /trap\s*door/i.test(c.ocrText));
    assert.ok(trap, 'Genuine Trap door addition must be retained');
    assert.ok(
      trap.nearestCadContext.some((c) => /FB-9B/i.test(c)),
      'nearestCadContext must reflect SL crop context rather than duplicating Approved text'
    );
  });

  it('retains blue handwritten notes inside the lower-right note area without over-aggressive circular seal masking', async () => {
    const pyExe = path.resolve(process.cwd(), 'python/.venv/Scripts/python.exe');
    const pyScript = `
import os, sys, cv2, numpy as np
sys.path.insert(0, os.path.abspath("python"))
import redline_hunter as rh

img = np.full((1500, 2100, 3), 255, dtype=np.uint8)
# Simulate a handwritten blue underlined note + callout arrow around (nx=0.74, ny=0.62)
cv2.putText(img, "Note *2", (1490, 935), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (210, 60, 20), 3)
cv2.line(img, (1485, 950), (1640, 955), (210, 60, 20), 4)
cv2.arrowedLine(img, (1485, 945), (1420, 900), (210, 60, 20), 3)
mask, _ = rh.build_noise_mask_and_log(img, 5)
boxes = rh.detect_color_ink_regions(img, mask)
assert len(boxes) >= 1 and any(b[4] == "BLUE" for b in boxes), boxes

# Printed text must not trigger has_diagonal_crossout_strokes, whereas hand-drawn X strokes must
blank = np.full((180, 260, 3), 255, dtype=np.uint8)
printed = blank.copy()
cv2.putText(printed, "KEY PLAN:", (45, 95), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 0, 0), 2)
assert not rh.has_diagonal_crossout_strokes(printed, blank), "Printed KEY PLAN must not be treated as diagonal cross-out"

crossed = blank.copy()
cv2.line(crossed, (45, 35), (210, 145), (0, 0, 0), 3)
cv2.line(crossed, (210, 35), (45, 145), (0, 0, 0), 3)
assert rh.has_diagonal_crossout_strokes(crossed, blank), "Genuine hand-drawn X cross-out must be detected"

# Scanned-OCR shifted boilerplate is suppressed, while genuine redline actions are retained
sl_words = {"KEY", "PLAN", "MACHINE", "ROOM", "CONDITIONED"}
assert rh.is_shifted_cad_noise("KEY PLAN:", sl_words, "KEY PLAN", printed, blank)[0]
assert rh.is_shifted_cad_noise("Note: Mochine Room to be Air conditioned", sl_words, "", printed, blank)[0]
assert rh.is_shifted_cad_noise("T1-PE03 similar to T1-PE04", sl_words, "", printed, blank)[0]
assert not rh.is_shifted_cad_noise("TO KEEP EXISTING BEAM", sl_words, "", printed, blank)[0]
assert not rh.is_shifted_cad_noise("This note is not applicable", sl_words, "", printed, blank)[0]
`;
    await execFileAsync(pyExe, ['-c', pyScript]);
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
