import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { promisify } from 'node:util';
import { PythonPageTriageWorker } from '../src/services/gads/pageTriage.service.js';
import { resolvePythonExecutable } from '../src/services/gads/pythonWorker.js';

const execFileAsync = promisify(execFile);

describe('GH-3 Page Triage: 4-Way Orientation, Adaptive Illumination, Scan Quality & Content Triage', () => {
  const tempDirs: string[] = [];

  after(async () => {
    for (const dir of tempDirs) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('normalizes 4-way raster orientations (0, 90, 180, 270), keeps A4 CAD scans, skips scanned admin covers, and scores scanQuality', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-gh3-triage-'));
    tempDirs.push(tmpDir);

    const pdfPath = path.join(tmpDir, 'triage_cases.pdf');
    const normDir = path.join(tmpDir, 'norm');
    const pyExe = await resolvePythonExecutable();

    // Generate synthetic raster scan PDF pages using PyMuPDF + PIL/OpenCV:
    // p1: 180°-inverted landscape raster CAD sheet (should fix 180°)
    // p2: 270°-CW (needs 90° CW) raster CAD sheet (should fix 90°)
    // p3: 90°-CW (needs 270° CW) raster CAD sheet (should fix 270°)
    // p4: A4 raster CAD scan with outer frame + bottom-right title-block grid (must NOT auto-skip)
    // p5: A4 raster Shop Drawing Submittal admin cover (must auto-skip)
    // p6: Very blurry / low-contrast / low-DPI raster scan (must flag scanQuality.level === 'POOR')
    await execFileAsync(
      pyExe,
      [
        '-c',
        `
import sys, fitz, cv2, numpy as np

def render_upright_cad_image(w_pt=1190, h_pt=842, scale=2.0):
    tmp = fitz.open()
    pg = tmp.new_page(width=w_pt, height=h_pt)
    pg.draw_rect(fitz.Rect(24, 24, w_pt - 24, h_pt - 24), width=2)
    # Bottom-right title block grid
    tb_x0, tb_y0 = w_pt - 340, h_pt - 200
    pg.draw_rect(fitz.Rect(tb_x0, tb_y0, w_pt - 24, h_pt - 24), width=1.5)
    for gy in (tb_y0 + 45, tb_y0 + 90, tb_y0 + 135):
        pg.draw_line((tb_x0, gy), (w_pt - 24, gy), width=1)
    for gx in (tb_x0 + 110, tb_x0 + 210):
        pg.draw_line((gx, tb_y0), (gx, h_pt - 24), width=1)
    pg.insert_text((80, 95), "GENERAL ARRANGEMENT DRAWING", fontsize=22)
    pg.insert_text((80, 155), "TECHNICAL SPECIFICATION FOR ELEVATOR", fontsize=18)
    pg.insert_text((80, 220), "INSTALLATION LAYOUT AND SHAFT PLAN", fontsize=18)
    pg.insert_text((80, 285), "RATED LOAD 1600 KG  RATED SPEED 2.5 M/S", fontsize=16)
    pg.insert_text((tb_x0 + 14, tb_y0 + 30), "GENERAL DRAWING G-1", fontsize=13)
    pg.insert_text((tb_x0 + 14, tb_y0 + 75), "EQUIPMENT NUMBER L1", fontsize=12)
    pix = pg.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
    arr = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, 3).copy()
    tmp.close()
    return cv2.cvtColor(arr, cv2.COLOR_RGB2BGR)

def insert_bgr_page(out_doc, bgr, w_pt, h_pt):
    ok, enc = cv2.imencode(".png", bgr)
    assert ok
    pg = out_doc.new_page(width=w_pt, height=h_pt)
    pg.insert_image(fitz.Rect(0, 0, w_pt, h_pt), stream=enc.tobytes())

out = fitz.open()
base = render_upright_cad_image(1190, 842, scale=2.0)

# Page 1: 180-inverted scan
insert_bgr_page(out, cv2.rotate(base, cv2.ROTATE_180), 1190, 842)
# Page 2: 270 CW scan (rotated 90 CCW relative to upright -> needs +90 CW)
insert_bgr_page(out, cv2.rotate(base, cv2.ROTATE_90_COUNTERCLOCKWISE), 842, 1190)
# Page 3: 90 CW scan (rotated 90 CW relative to upright -> needs +270 CW)
insert_bgr_page(out, cv2.rotate(base, cv2.ROTATE_90_CLOCKWISE), 842, 1190)

# Page 4: A4 CAD scan (595x842 pt) with CAD border + title block
a4_cad = render_upright_cad_image(595, 842, scale=2.5)
insert_bgr_page(out, a4_cad, 595, 842)

# Page 5: A4 scanned admin cover (no CAD frame)
tmp_adm = fitz.open()
pa = tmp_adm.new_page(width=595, height=842)
pa.insert_text((55, 110), "SHOP DRAWING SUBMITTAL", fontsize=20)
pa.insert_text((55, 160), "Dear Sir,", fontsize=16)
pa.insert_text((55, 200), "Subject: Transmittal for Review", fontsize=16)
pa.insert_text((55, 240), "Best regards, Consultant", fontsize=16)
pix_a = pa.get_pixmap(matrix=fitz.Matrix(2.0, 2.0), alpha=False)
arr_a = np.frombuffer(pix_a.samples, dtype=np.uint8).reshape(pix_a.height, pix_a.width, 3).copy()
tmp_adm.close()
insert_bgr_page(out, cv2.cvtColor(arr_a, cv2.COLOR_RGB2BGR), 595, 842)

# Page 6: Low-DPI + blurry + washed-out contrast scan
low_bgr = render_upright_cad_image(1190, 842, scale=0.8)
low_bgr = cv2.GaussianBlur(low_bgr, (9, 9), 3.0)
# Compress dynamic range to very faint contrast (< 50)
low_bgr = np.clip(185 + (low_bgr.astype(np.float32) - 255.0) * 0.18, 130, 230).astype(np.uint8)
insert_bgr_page(out, low_bgr, 1190, 842)

out.save(sys.argv[1])
out.close()
`,
        pdfPath,
      ],
      { windowsHide: true }
    );

    const worker = new PythonPageTriageWorker();
    const pages = await worker.triagePdf(pdfPath, normDir);
    assert.equal(pages.length, 6);

    const [p1, p2, p3, p4, p5, p6] = pages;
    assert.equal(p1!.detectedRotationFixDeg, 180);
    assert.equal(p2!.detectedRotationFixDeg, 90);
    assert.equal(p3!.detectedRotationFixDeg, 270);

    // A4 CAD scan with frame + title block must stay active CAD_DRAWING
    assert.equal(p4!.pageClass, 'CAD_DRAWING');
    assert.equal(p4!.autoSkipped, false);

    // A4 scanned admin cover must be skipped via OCR keywords
    assert.equal(p5!.pageClass, 'ADMIN_NON_DRAWING');
    assert.equal(p5!.autoSkipped, true);

    // Crisp 144+ DPI scan vs blurry low-contrast low-DPI scan
    assert.ok(p4!.scanQuality);
    assert.notEqual(p4!.scanQuality.level, 'POOR');
    assert.ok(p6!.scanQuality);
    assert.equal(p6!.scanQuality.level, 'POOR');
    assert.ok(p6!.scanQuality.warning);
  });

  it('flattens uneven scanner illumination and detects CAD frame/title-block in pdf_utils.py', async () => {
    const pyExe = await resolvePythonExecutable();
    const pythonDir = path.resolve(__dirname, '../python');
    const script = [
      'import json, sys, cv2, numpy as np',
      `sys.path.insert(0, ${JSON.stringify(pythonDir)})`,
      'from pdf_utils import flatten_scan_illumination, adaptive_foreground_mask, assess_scan_quality, detect_cad_frame_and_title_block',
      // Create shaded gray scan (gradient from 120 on left to 240 on right) with dark text & CAD frame
      'h, w = 600, 900',
      'grad = np.tile(np.linspace(125, 240, w, dtype=np.uint8), (h, 1))',
      'cv2.rectangle(grad, (20, 20), (w - 20, h - 20), 40, 2)',
      'tb_x0, tb_y0 = w - 280, h - 150',
      'cv2.rectangle(grad, (tb_x0, tb_y0), (w - 20, h - 20), 40, 2)',
      'for gy in (tb_y0 + 35, tb_y0 + 70, tb_y0 + 105): cv2.line(grad, (tb_x0, gy), (w - 20, gy), 40, 1)',
      'for gx in (tb_x0 + 90, tb_x0 + 180): cv2.line(grad, (gx, tb_y0), (gx, h - 20), 40, 1)',
      'cv2.putText(grad, "CAR WIDTH 2100 BB", (80, 120), cv2.FONT_HERSHEY_SIMPLEX, 0.9, 30, 2)',
      'flat = flatten_scan_illumination(grad)',
      'fg = adaptive_foreground_mask(grad)',
      'has_frame, has_tb = detect_cad_frame_and_title_block(grad)',
      'qual_vec = assess_scan_quality(grad, 1190.0, 842.0, False)',
      'qual_low_dpi = assess_scan_quality(grad, 1190.0, 842.0, True)',
      'print(json.dumps({',
      '  "flatLeftMedian": float(np.median(flat[:, :100])),',
      '  "fgNoiseOutside": float(np.mean(fg[200:400, 200:500] > 0)),',
      '  "hasFrame": has_frame,',
      '  "hasTb": has_tb,',
      '  "qualVec": qual_vec,',
      '  "qualLowDpi": qual_low_dpi,',
      '}))',
    ].join('\n');

    const { stdout } = await execFileAsync(pyExe, ['-c', script], { windowsHide: true });
    const data = JSON.parse(stdout.trim()) as {
      flatLeftMedian: number;
      fgNoiseOutside: number;
      hasFrame: boolean;
      hasTb: boolean;
      qualVec: { level: string; effectiveDpi: number | null };
      qualLowDpi: { level: string; effectiveDpi: number | null; warning: string | null };
    };

    // Shaded left background (125) normalized close to white (> 235) with < 1% speckle noise
    assert.ok(data.flatLeftMedian >= 235, `Expected flatLeftMedian >= 235, got ${data.flatLeftMedian}`);
    assert.ok(data.fgNoiseOutside < 0.01, `Expected low speckle noise, got ${data.fgNoiseOutside}`);
    assert.equal(data.hasFrame, true);
    assert.equal(data.hasTb, true);
    assert.equal(data.qualVec.level, 'GOOD');
    assert.equal(data.qualVec.effectiveDpi, null);
    assert.equal(data.qualLowDpi.level, 'POOR');
    assert.ok(data.qualLowDpi.effectiveDpi !== null && data.qualLowDpi.effectiveDpi < 110);
    assert.ok(data.qualLowDpi.warning);
  });

  it('does not falsely flip an upright CAD page 180 degrees when a bottom-right title block is present', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-upright-tb-guard-'));
    tempDirs.push(tmpDir);

    const pdfPath = path.join(tmpDir, 'upright_cad_guard.pdf');
    const normDir = path.join(tmpDir, 'norm');
    const pyExe = await resolvePythonExecutable();

    await execFileAsync(
      pyExe,
      [
        '-c',
        `
import sys, fitz, cv2, numpy as np

def render_upright_cad(w_pt=1190, h_pt=842):
    tmp = fitz.open()
    pg = tmp.new_page(width=w_pt, height=h_pt)
    pg.draw_rect(fitz.Rect(24, 24, w_pt - 24, h_pt - 24), width=2)
    tb_x0, tb_y0 = w_pt - 340, h_pt - 200
    pg.draw_rect(fitz.Rect(tb_x0, tb_y0, w_pt - 24, h_pt - 24), width=1.5)
    for gy in (tb_y0 + 45, tb_y0 + 90, tb_y0 + 135):
        pg.draw_line((tb_x0, gy), (w_pt - 24, gy), width=1)
    for gx in (tb_x0 + 110, tb_x0 + 210):
        pg.draw_line((gx, tb_y0), (gx, h_pt - 24), width=1)
    pg.insert_text((100, 120), "LAYOUT FOR BUILDER", fontsize=18)
    pg.insert_text((tb_x0 + 14, tb_y0 + 30), "B-3", fontsize=14)
    pg.insert_text((tb_x0 + 14, tb_y0 + 75), "T4-PE04", fontsize=13)
    pix = pg.get_pixmap(matrix=fitz.Matrix(2.0, 2.0), alpha=False)
    arr = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, 3).copy()
    tmp.close()
    return cv2.cvtColor(arr, cv2.COLOR_RGB2BGR)

base = render_upright_cad()
# Inject ambiguous inverted-looking small marks in upper-left that might trigger <6 CLS 180 votes
cv2.putText(base, "3050", (180, 300), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (20, 20, 20), 2)
out = fitz.open()
for img in (base, cv2.rotate(base, cv2.ROTATE_180)):
    ok, enc = cv2.imencode(".png", img)
    assert ok
    pg = out.new_page(width=1190, height=842)
    pg.insert_image(fitz.Rect(0, 0, 1190, 842), stream=enc.tobytes())
out.save(sys.argv[1])
out.close()
`,
        pdfPath,
      ],
      { windowsHide: true }
    );

    const worker = new PythonPageTriageWorker();
    const pages = await worker.triagePdf(pdfPath, normDir);
    assert.equal(pages.length, 2);
    assert.equal(pages[0]!.detectedRotationFixDeg, 0);
    assert.equal(pages[1]!.detectedRotationFixDeg, 180);
  });

  it('keeps upright landscape CAD sheets with dense vertical dimension columns at 0 degrees when bottom-right title block is readable', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-upright-land-vert-'));
    tempDirs.push(tmpDir);

    const pdfPath = path.join(tmpDir, 'upright_landscape_vertical_dims.pdf');
    const normDir = path.join(tmpDir, 'norm');
    const pyExe = await resolvePythonExecutable();

    await execFileAsync(
      pyExe,
      [
        '-c',
        `
import sys, fitz
doc = fitz.open()
pg = doc.new_page(width=1191, height=842)
pg.draw_rect(fitz.Rect(24, 24, 1167, 818), width=2)
tb_x0, tb_y0 = 830, 650
pg.draw_rect(fitz.Rect(tb_x0, tb_y0, 1167, 818), width=1.5)
pg.insert_text((tb_x0 + 18, tb_y0 + 40), "KONE", fontsize=16)
pg.insert_text((tb_x0 + 18, tb_y0 + 70), "Drawing title", fontsize=11)
pg.insert_text((tb_x0 + 18, tb_y0 + 95), "GUIDE RAIL AND BRACKET FIXING", fontsize=11)
pg.insert_text((tb_x0 + 18, tb_y0 + 125), "Equipment number(s): 45909971", fontsize=10)
# Dense vertical dimension labels along 7 shaft columns (v_span >> h_span)
for col in range(7):
    x = 80 + col * 100
    pg.draw_line((x, 60), (x, 760), width=1.2)
    for row in range(14):
        pg.insert_text((x + 12, 95 + row * 48), "3100  5000", fontsize=11, rotate=90)
doc.save(sys.argv[1])
doc.close()
`,
        pdfPath,
      ],
      { windowsHide: true }
    );

    const worker = new PythonPageTriageWorker();
    const pages = await worker.triagePdf(pdfPath, normDir);
    assert.equal(pages.length, 1);
    assert.equal(pages[0]!.detectedRotationFixDeg, 0);
  });
});
