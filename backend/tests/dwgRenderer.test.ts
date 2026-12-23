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
const RENDER_SCRIPT = path.join(PYTHON_DIR, 'dwg_render_page.py');
const INGEST_SCRIPT = path.join(PYTHON_DIR, 'dwg_ingest.py');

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

async function runPythonJson<T>(script: string, args: string[] = []): Promise<T> {
  const { stdout } = await execFileAsync(pythonExe, ['-c', script, ...args], {
    cwd: PYTHON_DIR,
    env: { ...process.env, PYTHONUNBUFFERED: '1' },
    windowsHide: true,
    maxBuffer: 10 * 1024 * 1024,
  });
  return JSON.parse(stdout.trim()) as T;
}

describe('DWG fast renderer (backend/python/dwg/renderer.py & dwg_render_page.py)', () => {
  it('renders an A1 DXF with 500 lines and 0/90/270 deg text at 720px and 2200px within budget', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-render-a1-'));
    try {
      const dxfPath = path.join(workDir, 'synthetic_a1.dxf');
      const buildScript = `
import sys
from pathlib import Path
import ezdxf

out = Path(sys.argv[1])
doc = ezdxf.new("R2010")
border = doc.blocks.new("Border")
border.add_lwpolyline([(0, 0), (841, 0), (841, 594), (0, 594)], close=True)
msp = doc.modelspace()
msp.add_blockref("Border", insert=(0, 0))

for i in range(500):
    x = 20.0 + (i % 50) * 15.0
    y = 20.0 + (i // 50) * 50.0
    msp.add_line((x, y), (x + 12.0, y + 35.0))

msp.add_text("HORIZONTAL SPEC 2500mm", dxfattribs={"height": 8.0}).set_placement((60, 500))
msp.add_text("VERTICAL 90 DEG TEXT", dxfattribs={"height": 7.0, "rotation": 90.0}).set_placement((760, 120))
msp.add_text("VERTICAL 270 DEG TEXT", dxfattribs={"height": 7.0, "rotation": 270.0}).set_placement((790, 420))
msp.add_text("EXOTIC \u2603 \u03a9 \u4e2d", dxfattribs={"height": 6.0}).set_placement((60, 460))
doc.saveas(out)
`;
      await execFileAsync(pythonExe, ['-c', buildScript, dxfPath], {
        cwd: workDir,
        windowsHide: true,
      });

      for (const maxWidth of [720, 2200]) {
        const outPng = path.join(workDir, `sheet_${maxWidth}.png`);
        const start = Date.now();
        const { stdout } = await execFileAsync(
          pythonExe,
          [RENDER_SCRIPT, '--dxf', dxfPath, '--out', outPng, '--max-width', String(maxWidth)],
          {
            cwd: workDir,
            env: { ...process.env, PYTHONUNBUFFERED: '1' },
            windowsHide: true,
            maxBuffer: 10 * 1024 * 1024,
          }
        );
        const elapsedMs = Date.now() - start;
        // Cold Python spawn imports ezdxf (~1s idle), cv2, and fitz; allow headroom under parallel npm test CPU contention.
        assert.ok(elapsedMs < 30000, `CLI render spawn at ${maxWidth}px took ${elapsedMs}ms (>= 30000ms)`);

        const parsed = JSON.parse(stdout.trim()) as {
          ok: boolean;
          width: number;
          height: number;
          outputPath: string;
        };
        assert.equal(parsed.ok, true);
        assert.equal(parsed.width, maxWidth);
        const aspect = parsed.width / parsed.height;
        assert.ok(
          aspect >= 1.4 && aspect <= 1.43,
          `Expected aspect ratio in [1.40, 1.43], got ${aspect}`
        );

        const pngBytes = await fs.readFile(outPng);
        assert.ok(pngBytes.length > 100);
        assert.deepEqual(pngBytes.subarray(0, 8), PNG_SIGNATURE);

        const stats = await runPythonJson<{
          shape: number[];
          darkPixels: number;
          hasHorizTextInk: boolean;
          hasRot90Ink: boolean;
          hasRot270Ink: boolean;
          rightBorderInk: number;
          bottomBorderInk: number;
          innerRenderMs: number;
        }>(
          `
import json, sys, time, cv2, numpy as np
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})
from dwg.flattener import flatten_dxf_sheet
from dwg.renderer import render_flattened_sheet_png

img = cv2.imread(sys.argv[1], cv2.IMREAD_COLOR)
h, w = img.shape[:2]
gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
dark = int(np.sum(gray < 180))
# Horizontal text near y=500 in 594mm sheet -> top area (ny ~= 0.16)
horiz_roi = gray[int(h * 0.10):int(h * 0.22), int(w * 0.05):int(w * 0.35)]
# 90 deg text near x=760 in 841mm sheet -> right area (nx ~= 0.90)
rot_roi = gray[int(h * 0.40):int(h * 0.85), int(w * 0.87):int(w * 0.93)]
# 270 deg text near x=790, y=420 in 841x594 sheet
rot270_roi = gray[int(h * 0.18):int(h * 0.62), int(w * 0.92):int(w * 0.98)]
right_border_ink = int(np.sum(gray[:, w - 1] < 180))
bottom_border_ink = int(np.sum(gray[h - 1, :] < 180))
sheet = flatten_dxf_sheet(Path(sys.argv[2]))
bench_out = Path(sys.argv[1]).with_name(f"bench_{sys.argv[3]}.png")
t0 = time.perf_counter()
render_flattened_sheet_png(sheet, bench_out, max_width=int(sys.argv[3]))
inner_ms = (time.perf_counter() - t0) * 1000.0
bench_out.unlink(missing_ok=True)
print(json.dumps({
    "shape": [h, w],
    "darkPixels": dark,
    "hasHorizTextInk": bool(np.sum(horiz_roi < 180) > 20),
    "hasRot90Ink": bool(np.sum(rot_roi < 180) > 20),
    "hasRot270Ink": bool(np.sum(rot270_roi < 180) > 20),
    "rightBorderInk": right_border_ink,
    "bottomBorderInk": bottom_border_ink,
    "innerRenderMs": round(inner_ms, 1),
}))
`,
          [outPng, dxfPath, String(maxWidth)]
        );
        assert.ok(
          stats.innerRenderMs < 3000,
          `Inner render_flattened_sheet_png at ${maxWidth}px took ${stats.innerRenderMs}ms (>= 3000ms)`
        );
        assert.equal(stats.shape[0], parsed.height);
        assert.equal(stats.shape[1], parsed.width);
        assert.ok(stats.darkPixels > 500, `Expected non-zero dark ink pixels, got ${stats.darkPixels}`);
        assert.equal(stats.hasHorizTextInk, true);
        assert.equal(stats.hasRot90Ink, true);
        assert.equal(stats.hasRot270Ink, true);
        assert.ok(
          stats.rightBorderInk > 0,
          `Right outer border x === w-1 must contain ink, got ${stats.rightBorderInk}`
        );
        assert.ok(
          stats.bottomBorderInk > 0,
          `Bottom outer border y === h-1 must contain ink, got ${stats.bottomBorderInk}`
        );
      }
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('handles portrait sizing, empty sheets, and binary mask output cleanly', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-render-edge-'));
    try {
      const res = await runPythonJson<{
        portraitSize: number[];
        landscapeSize: number[];
        tinySize: number[];
        emptyPngOk: boolean;
        emptyDarkPixels: number;
        maskDtype: string;
        maskShape: number[];
        maskMax: number;
      }>(
        `
import json, sys, cv2, numpy as np
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})
from dwg.flattener import FlattenedDwgSheet
from dwg.renderer import compute_canvas_size, render_binary_ink_mask, render_flattened_sheet_png

work = Path(sys.argv[1])
empty_sheet = FlattenedDwgSheet(
    dxf_path="empty.dxf",
    dwg_version="AC1024",
    insunits=4,
    layout_names=[],
    frame_bbox=(0.0, 0.0, 841.0, 594.0),
    frame_source="BLOCK:Border",
    text_atoms=[],
    paper_space_texts=[],
    lines=[],
    dimensions=[],
    insert_blocks=[],
    revclouds=[],
    off_sheet_entity_count=0,
    raster_underlay_count=0,
    unresolved_xrefs=[],
    health_status="HEALTHY",
    health_warnings=[],
)
out_png = work / "empty.png"
w, h = render_flattened_sheet_png(empty_sheet, out_png, max_width=720)
img = cv2.imread(str(out_png), cv2.IMREAD_GRAYSCALE)
mask = render_binary_ink_mask(empty_sheet, w, h)

print(json.dumps({
    "portraitSize": list(compute_canvas_size((0.0, 0.0, 594.0, 841.0), max_width=2200)),
    "landscapeSize": list(compute_canvas_size((0.0, 0.0, 841.0, 594.0), max_width=2200)),
    "tinySize": list(compute_canvas_size((0.0, 0.0, 1000.0, 10.0), max_width=200)),
    "emptyPngOk": bool(out_png.is_file() and img is not None and img.shape == (h, w)),
    "emptyDarkPixels": int(np.sum(img < 255)),
    "maskDtype": str(mask.dtype),
    "maskShape": list(mask.shape),
    "maskMax": int(mask.max()),
}))
`,
        [workDir]
      );

      assert.deepEqual(res.portraitSize, [1554, 2200]);
      assert.deepEqual(res.landscapeSize, [2200, 1554]);
      assert.deepEqual(res.tinySize, [200, 64]);
      assert.equal(res.emptyPngOk, true);
      assert.equal(res.emptyDarkPixels, 0);
      assert.equal(res.maskDtype, 'uint8');
      assert.deepEqual(res.maskShape, [509, 720]);
      assert.equal(res.maskMax, 0);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('generates page_0001.png thumbnail during dwg_ingest.py when renderThumbnails is true', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-render-thumb-'));
    try {
      const dxfPath = path.join(workDir, 'T-100-G-1.dxf');
      await execFileAsync(
        pythonExe,
        [
          '-c',
          `
import sys, ezdxf
doc = ezdxf.new("R2010")
b = doc.blocks.new("Border")
b.add_lwpolyline([(0, 0), (841, 0), (841, 594), (0, 594)], close=True)
msp = doc.modelspace()
msp.add_blockref("Border", insert=(0, 0))
msp.add_line((50, 50), (700, 500))
msp.add_text("THUMB TEST", dxfattribs={"height": 12.0}).set_placement((100, 300))
doc.saveas(sys.argv[1])
`,
          dxfPath,
        ],
        { cwd: workDir, windowsHide: true }
      );

      const outFilesDir = path.join(workDir, 'files');
      const outDxfDir = path.join(workDir, 'dxf');
      const outThumbsDir = path.join(workDir, 'thumbs');
      const configPath = path.join(workDir, 'cfg.json');
      await fs.writeFile(
        configPath,
        JSON.stringify({
          slot: 'slDwg',
          uploadedFiles: [{ tempPath: dxfPath, originalName: 'T-100-G-1.dxf' }],
          outFilesDir,
          outDxfDir,
          outThumbsDir,
          renderThumbnails: true,
        }),
        'utf8'
      );

      const { stdout } = await execFileAsync(
        pythonExe,
        [INGEST_SCRIPT, '--input', configPath],
        {
          cwd: workDir,
          env: { ...process.env, PYTHONUNBUFFERED: '1' },
          windowsHide: true,
          maxBuffer: 10 * 1024 * 1024,
        }
      );

      const parsed = JSON.parse(stdout.trim()) as {
        ok: boolean;
        sheets: Array<{ pageNumber: number; thumbFilename: string | null }>;
      };
      assert.equal(parsed.ok, true);
      assert.equal(parsed.sheets.length, 1);
      assert.equal(parsed.sheets[0].thumbFilename, 'page_0001.png');

      const thumbPath = path.join(outThumbsDir, 'page_0001.png');
      const bytes = await fs.readFile(thumbPath);
      assert.deepEqual(bytes.subarray(0, 8), PNG_SIGNATURE);

      const dims = await runPythonJson<{ w: number; h: number }>(
        `import json, sys, cv2; img = cv2.imread(sys.argv[1]); print(json.dumps({"h": img.shape[0], "w": img.shape[1]}))`,
        [thumbPath]
      );
      assert.equal(dims.w, 720);
      assert.equal(dims.h, 509);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('renders a line-free text-only DXF verifying 0/90/270 deg and multi-line MTEXT line-2 ink', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-render-textonly-'));
    try {
      const stats = await runPythonJson<{
        hasHorizTextInk: boolean;
        hasRot90Ink: boolean;
        hasRot270Ink: boolean;
        hasMultilineLine1Ink: boolean;
        hasMultilineLine2Ink: boolean;
      }>(
        `
import json, sys, cv2, numpy as np
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})
from dwg.flattener import DwgTextAtom, FlattenedDwgSheet
from dwg.renderer import render_flattened_sheet_png

work = Path(sys.argv[1])
atoms = [
    DwgTextAtom(
        text="HORIZ ONLY",
        raw_text="HORIZ ONLY",
        source="TEXT",
        x=100.0, y=500.0,
        nx=0.10, ny=0.12,
        height_norm=0.025,
        rotation_deg=0.0,
        layer="0",
        block_path="",
        in_frame=True,
    ),
    DwgTextAtom(
        text="ROT 90 ONLY",
        raw_text="ROT 90 ONLY",
        source="TEXT",
        x=720.0, y=150.0,
        nx=0.82, ny=0.72,
        height_norm=0.025,
        rotation_deg=90.0,
        layer="0",
        block_path="",
        in_frame=True,
    ),
    DwgTextAtom(
        text="ROT 270 ONLY",
        raw_text="ROT 270 ONLY",
        source="TEXT",
        x=780.0, y=450.0,
        nx=0.92, ny=0.22,
        height_norm=0.025,
        rotation_deg=270.0,
        layer="0",
        block_path="",
        in_frame=True,
    ),
    DwgTextAtom(
        text="FIRST LINE\\nSECOND LINE",
        raw_text="FIRST LINE\\\\PSECOND LINE",
        source="MTEXT",
        x=100.0, y=260.0,
        nx=0.10, ny=0.50,
        height_norm=0.028,
        rotation_deg=0.0,
        layer="0",
        block_path="",
        in_frame=True,
    ),
]
sheet = FlattenedDwgSheet(
    dxf_path="textonly.dxf",
    dwg_version="AC1024",
    insunits=4,
    layout_names=[],
    frame_bbox=(0.0, 0.0, 841.0, 594.0),
    frame_source="BLOCK:Border",
    text_atoms=atoms,
    paper_space_texts=[],
    lines=[],
    dimensions=[],
    insert_blocks=[],
    revclouds=[],
    off_sheet_entity_count=0,
    raster_underlay_count=0,
    unresolved_xrefs=[],
    health_status="HEALTHY",
    health_warnings=[],
)
out_png = work / "textonly.png"
w, h = render_flattened_sheet_png(sheet, out_png, max_width=1400)
gray = cv2.imread(str(out_png), cv2.IMREAD_GRAYSCALE)
fs = max(4.5, min(42.0, 0.028 * h * 0.92))
dy = fs * 1.2
l1_y = int(round(0.50 * h))
l2_y = int(round(0.50 * h + dy))
print(json.dumps({
    "hasHorizTextInk": bool(np.sum(gray[int(h * 0.08):int(h * 0.16), int(w * 0.08):int(w * 0.30)] < 180) > 20),
    "hasRot90Ink": bool(np.sum(gray[int(h * 0.45):int(h * 0.78), int(w * 0.79):int(w * 0.85)] < 180) > 20),
    "hasRot270Ink": bool(np.sum(gray[int(h * 0.18):int(h * 0.55), int(w * 0.89):int(w * 0.95)] < 180) > 20),
    "hasMultilineLine1Ink": bool(np.sum(gray[max(0, l1_y - int(fs)):min(h, l1_y + 4), int(w * 0.09):int(w * 0.32)] < 180) > 20),
    "hasMultilineLine2Ink": bool(np.sum(gray[max(0, l2_y - int(fs)):min(h, l2_y + 4), int(w * 0.09):int(w * 0.35)] < 180) > 20),
}))
`,
        [workDir]
      );
      assert.equal(stats.hasHorizTextInk, true);
      assert.equal(stats.hasRot90Ink, true);
      assert.equal(stats.hasRot270Ink, true);
      assert.equal(stats.hasMultilineLine1Ink, true);
      assert.equal(stats.hasMultilineLine2Ink, true);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('returns structured JSON error with exit code 1 and redacted message when DXF path is missing', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-render-err-'));
    try {
      const missing = path.join(workDir, 'does_not_exist.dxf');
      const outPng = path.join(workDir, 'out.png');
      let caughtError: { code?: number; stdout?: string } | null = null;
      try {
        await execFileAsync(
          pythonExe,
          [RENDER_SCRIPT, '--dxf', missing, '--out', outPng],
          { cwd: workDir, windowsHide: true }
        );
      } catch (err) {
        caughtError = err as { code?: number; stdout?: string };
      }
      assert.ok(caughtError, 'Expected non-zero exit for missing DXF');
      assert.equal(caughtError.code, 1);
      const parsed = JSON.parse((caughtError.stdout ?? '').trim()) as {
        ok: boolean;
        code: string;
        message: string;
      };
      assert.equal(parsed.ok, false);
      assert.equal(parsed.code, 'DWG_RENDER_FAILED');
      assert.ok(parsed.message.length > 0);
      assert.equal(parsed.message.includes(workDir), false);
      assert.equal(parsed.message.includes('does_not_exist.dxf'), false);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });
});
