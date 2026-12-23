import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PYTHON_DIR = path.resolve(__dirname, '../python');
const OVERLAY_CLI = path.join(PYTHON_DIR, 'dwg_overlay.py');
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function resolvePythonExecutable(): string {
  const candidates = [
    path.join(PYTHON_DIR, '.venv', 'Scripts', 'python.exe'),
    path.join(PYTHON_DIR, '.venv', 'bin', 'python'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error('Local Python virtual environment interpreter was not found.');
}

const pythonExe = resolvePythonExecutable();

interface OverlayCliResult {
  ok: boolean;
  code?: string;
  message?: string;
  width: number;
  height: number;
  samePixels: number;
  onlySlPixels: number;
  onlyApprovedPixels: number;
  diffRatio: number;
}

async function generateFixtures(workDir: string): Promise<void> {
  const script = `
import sys
from pathlib import Path
import ezdxf

work = Path(sys.argv[1])

def make_a1_doc(with_shaft=True):
    doc = ezdxf.new("R2010")
    border = doc.blocks.new("Border")
    border.add_lwpolyline([(0, 0), (841, 0), (841, 594), (0, 594)], close=True)
    msp = doc.modelspace()
    msp.add_blockref("Border", insert=(0, 0))
    if with_shaft:
        msp.add_lwpolyline([(180, 120), (420, 120), (420, 480), (180, 480)], close=True)
    return doc

# SL sheet: shared border + shaft box + line A + "4600 PH"
doc_sl = make_a1_doc(True)
msp_sl = doc_sl.modelspace()
msp_sl.add_line((200, 180), (380, 180))
msp_sl.add_text("4600 PH", dxfattribs={"height": 12.0}).set_placement((240, 220))
doc_sl.saveas(work / "sl.dxf")

# Approved sheet: shared border + shaft box + line B + "4550 PH"
doc_ap = make_a1_doc(True)
msp_ap = doc_ap.modelspace()
msp_ap.add_line((200, 320), (380, 320))
msp_ap.add_text("4550 PH", dxfattribs={"height": 12.0}).set_placement((240, 360))
doc_ap.saveas(work / "approved.dxf")

# Blank sheets (empty model space)
doc_b1 = ezdxf.new("R2010")
doc_b1.saveas(work / "blank1.dxf")
doc_b2 = ezdxf.new("R2010")
doc_b2.saveas(work / "blank2.dxf")
`;
  await execFileAsync(pythonExe, ['-c', script, workDir], {
    cwd: PYTHON_DIR,
    env: { ...process.env, PYTHONUNBUFFERED: '1' },
    windowsHide: true,
    maxBuffer: 10 * 1024 * 1024,
  });
}

describe('DWG vector diff overlay (backend/python/dwg_overlay.py)', () => {
  it('generates a valid Gray/Red/Blue PNG overlay exposing SL and Approved differences', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-ovl-'));
    try {
      await generateFixtures(workDir);
      const outPng = path.join(workDir, 'nested', 'overlay.png');
      const { stdout } = await execFileAsync(
        pythonExe,
        [
          OVERLAY_CLI,
          '--sl-dxf', path.join(workDir, 'sl.dxf'),
          '--approved-dxf', path.join(workDir, 'approved.dxf'),
          '--out', outPng,
          '--max-width', '2200',
        ],
        {
          cwd: PYTHON_DIR,
          env: { ...process.env, PYTHONUNBUFFERED: '1' },
          windowsHide: true,
          maxBuffer: 10 * 1024 * 1024,
        },
      );

      const result = JSON.parse(stdout.trim()) as OverlayCliResult;
      assert.equal(result.ok, true);
      assert.equal(result.width, 2200);
      assert.ok(result.height > 1500 && result.height < 1600);
      assert.ok(result.samePixels > 0, `expected samePixels > 0, got ${result.samePixels}`);
      assert.ok(result.onlySlPixels > 0, `expected onlySlPixels > 0, got ${result.onlySlPixels}`);
      assert.ok(result.onlyApprovedPixels > 0, `expected onlyApprovedPixels > 0, got ${result.onlyApprovedPixels}`);
      assert.ok(result.diffRatio > 0 && result.diffRatio < 1, `unexpected diffRatio ${result.diffRatio}`);

      const pngBytes = await fs.readFile(outPng);
      assert.ok(pngBytes.length > 1000);
      assert.equal(pngBytes.subarray(0, 8).equals(PNG_SIGNATURE), true);

      // Verify exact BGR colors exist in the generated PNG.
      const colorCheck = await execFileAsync(
        pythonExe,
        [
          '-c',
          `
import json, sys, cv2, numpy as np
img = cv2.imread(sys.argv[1], cv2.IMREAD_COLOR)
assert img is not None
def has_bgr(bgr):
    return bool(np.any(np.all(img == np.array(bgr, dtype=np.uint8), axis=2)))
print(json.dumps({
    "white": has_bgr((255, 255, 255)),
    "gray": has_bgr((175, 175, 175)),
    "red": has_bgr((40, 40, 225)),
    "blue": has_bgr((225, 85, 20)),
}))
`,
          outPng,
        ],
        { cwd: PYTHON_DIR, windowsHide: true },
      );
      const colors = JSON.parse(colorCheck.stdout.trim()) as Record<string, boolean>;
      assert.deepEqual(colors, { white: true, gray: true, red: true, blue: true });
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('handles identical sheets with zero diff and blank sheets without dividing by zero', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-ovl-edge-'));
    try {
      await generateFixtures(workDir);

      const sameOut = path.join(workDir, 'same.png');
      const sameRun = await execFileAsync(
        pythonExe,
        [
          OVERLAY_CLI,
          '--sl-dxf', path.join(workDir, 'sl.dxf'),
          '--approved-dxf', path.join(workDir, 'sl.dxf'),
          '--out', sameOut,
          '--max-width', '800',
        ],
        { cwd: PYTHON_DIR, windowsHide: true },
      );
      const sameRes = JSON.parse(sameRun.stdout.trim()) as OverlayCliResult;
      assert.equal(sameRes.ok, true);
      assert.ok(sameRes.samePixels > 0);
      assert.equal(sameRes.onlySlPixels, 0);
      assert.equal(sameRes.onlyApprovedPixels, 0);
      assert.equal(sameRes.diffRatio, 0);

      const blankOut = path.join(workDir, 'blank.png');
      const blankRun = await execFileAsync(
        pythonExe,
        [
          OVERLAY_CLI,
          '--sl-dxf', path.join(workDir, 'blank1.dxf'),
          '--approved-dxf', path.join(workDir, 'blank2.dxf'),
          '--out', blankOut,
          '--max-width', '400',
        ],
        { cwd: PYTHON_DIR, windowsHide: true },
      );
      const blankRes = JSON.parse(blankRun.stdout.trim()) as OverlayCliResult;
      assert.equal(blankRes.ok, true);
      assert.equal(blankRes.samePixels, 0);
      assert.equal(blankRes.onlySlPixels, 0);
      assert.equal(blankRes.onlyApprovedPixels, 0);
      assert.equal(blankRes.diffRatio, 0);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('aligns sheets whose Border origins are shifted by (500, -300)', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-ovl-shift-'));
    try {
      const script = `
import sys
from pathlib import Path
import ezdxf

work = Path(sys.argv[1])

def make_shifted(name, ox, oy):
    doc = ezdxf.new("R2010")
    border = doc.blocks.new("Border")
    border.add_lwpolyline([(0, 0), (841, 0), (841, 594), (0, 594)], close=True)
    msp = doc.modelspace()
    msp.add_blockref("Border", insert=(ox, oy))
    msp.add_lwpolyline(
        [(ox + 180, oy + 120), (ox + 420, oy + 120), (ox + 420, oy + 480), (ox + 180, oy + 480)],
        close=True,
    )
    msp.add_line((ox + 200, oy + 200), (ox + 400, oy + 200))
    msp.add_text("SHIFTED MATCH", dxfattribs={"height": 12.0}).set_placement((ox + 220, oy + 260))
    doc.saveas(work / name)

make_shifted("sl_shift.dxf", 0.0, 0.0)
make_shifted("ap_shift.dxf", 500.0, -300.0)
`;
      await execFileAsync(pythonExe, ['-c', script, workDir], {
        cwd: PYTHON_DIR,
        windowsHide: true,
      });

      const outPng = path.join(workDir, 'shifted.png');
      const { stdout } = await execFileAsync(
        pythonExe,
        [
          OVERLAY_CLI,
          '--sl-dxf', path.join(workDir, 'sl_shift.dxf'),
          '--approved-dxf', path.join(workDir, 'ap_shift.dxf'),
          '--out', outPng,
          '--max-width', '1200',
        ],
        { cwd: PYTHON_DIR, windowsHide: true },
      );
      const res = JSON.parse(stdout.trim()) as OverlayCliResult;
      assert.equal(res.ok, true);
      assert.ok(res.samePixels > 1000, `expected high samePixels after origin shift, got ${res.samePixels}`);
      assert.ok(res.diffRatio <= 0.05, `expected low diffRatio after origin shift, got ${res.diffRatio}`);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('returns structured DWG_OVERLAY_FAILED JSON with exit code 1 and redacted message for missing inputs', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-ovl-err-'));
    try {
      let exitCode = 0;
      let stdout = '';
      try {
        await execFileAsync(
          pythonExe,
          [
            OVERLAY_CLI,
            '--sl-dxf', path.join(workDir, 'missing_sl.dxf'),
            '--approved-dxf', path.join(workDir, 'missing_ap.dxf'),
            '--out', path.join(workDir, 'out.png'),
          ],
          { cwd: PYTHON_DIR, windowsHide: true },
        );
      } catch (err) {
        const e = err as { code?: number; stdout?: string };
        exitCode = e.code ?? 1;
        stdout = e.stdout ?? '';
      }
      assert.equal(exitCode, 1);
      const parsed = JSON.parse(stdout.trim()) as OverlayCliResult;
      assert.equal(parsed.ok, false);
      assert.equal(parsed.code, 'DWG_OVERLAY_FAILED');
      assert.equal((parsed.message ?? '').includes(workDir), false);
      assert.equal((parsed.message ?? '').includes('missing_sl.dxf'), false);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });
});
