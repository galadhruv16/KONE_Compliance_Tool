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

describe('DWG flattener (backend/python/dwg/flattener.py)', () => {
  it('flattens depth-4 nested blocks identically to exploded geometry', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-flat-nest-'));
    try {
      const script = `
import json, sys
from pathlib import Path
import ezdxf
sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})
from dwg.flattener import flatten_dxf_sheet

work = Path(sys.argv[1])

def add_border(doc):
    b = doc.blocks.new("Border")
    b.add_lwpolyline([(0, 0), (1000, 0), (1000, 700), (0, 700)], close=True)
    doc.modelspace().add_blockref("Border", insert=(0, 0))

# Build DXF A with 4 nested INSERT levels (distinct translation & scale at every level)
doc_a = ezdxf.new("R2010")
add_border(doc_a)
b4 = doc_a.blocks.new("L4")
b4.add_line((2, 4), (10, 4))
b4.add_text("DEPTH4 LABEL", dxfattribs={"height": 2.5}).set_placement((2, 6))
b3 = doc_a.blocks.new("L3")
b3.add_blockref("L4", insert=(5, 10), dxfattribs={"xscale": 2.0, "yscale": 1.5})
b2 = doc_a.blocks.new("L2")
b2.add_blockref("L3", insert=(20, 30), dxfattribs={"xscale": 1.5, "yscale": 2.0})
b1 = doc_a.blocks.new("L1")
b1.add_blockref("L2", insert=(50, 40), dxfattribs={"xscale": 0.5, "yscale": 0.5})
doc_a.modelspace().add_blockref("L1", insert=(100, 200), dxfattribs={"xscale": 2.0, "yscale": 2.0})
path_a = work / "nested.dxf"
doc_a.saveas(path_a)

# Manual world-space transform (row-vector order: L4 -> L3 -> L2 -> L1 -> world):
# x: ((x*2 + 5)*1.5 + 20)*0.5 + 50  -> *2 + 100
# y: ((y*1.5 + 10)*2 + 30)*0.5 + 40 -> *2 + 200
def tx(x, y):
    x, y = x * 2.0 + 5.0, y * 1.5 + 10.0
    x, y = x * 1.5 + 20.0, y * 2.0 + 30.0
    x, y = x * 0.5 + 50.0, y * 0.5 + 40.0
    x, y = x * 2.0 + 100.0, y * 2.0 + 200.0
    return (x, y)

doc_b = ezdxf.new("R2010")
add_border(doc_b)
msp_b = doc_b.modelspace()
msp_b.add_line(tx(2, 4), tx(10, 4))
msp_b.add_text("DEPTH4 LABEL", dxfattribs={"height": 2.5 * 1.5 * 2.0 * 0.5 * 2.0}).set_placement(tx(2, 6))
path_b = work / "exploded.dxf"
doc_b.saveas(path_b)

fa = flatten_dxf_sheet(path_a)
fb = flatten_dxf_sheet(path_b)

def ser_lines(sheet):
    segs = []
    for s in sheet.lines:
        p0 = (round(s.nx0, 6), round(s.ny0, 6))
        p1 = (round(s.nx1, 6), round(s.ny1, 6))
        segs.append(sorted([p0, p1]))
    return sorted(segs)

print(json.dumps({
    "frameA": fa.frame_source,
    "frameB": fb.frame_source,
    "textsA": [{"text": t.text, "nx": t.nx, "ny": t.ny} for t in fa.text_atoms],
    "textsB": [{"text": t.text, "nx": t.nx, "ny": t.ny} for t in fb.text_atoms],
    "linesA": ser_lines(fa),
    "linesB": ser_lines(fb),
}))
`;
      const res = await runPythonJson<{
        frameA: string;
        frameB: string;
        textsA: Array<{ text: string; nx: number; ny: number }>;
        textsB: Array<{ text: string; nx: number; ny: number }>;
        linesA: number[][][];
        linesB: number[][][];
      }>(script, [workDir]);

      assert.equal(res.frameA, 'BLOCK:Border');
      assert.equal(res.frameB, 'BLOCK:Border');
      assert.equal(res.textsA.length, 1);
      assert.equal(res.textsB.length, 1);
      assert.equal(res.textsA[0].text, 'DEPTH4 LABEL');
      assert.equal(res.textsB[0].text, 'DEPTH4 LABEL');
      assert.ok(Math.abs(res.textsA[0].nx - res.textsB[0].nx) < 1e-5);
      assert.ok(Math.abs(res.textsA[0].ny - res.textsB[0].ny) < 1e-5);
      assert.equal(res.linesA.length, res.linesB.length);
      for (let i = 0; i < res.linesA.length; i++) {
        for (let p = 0; p < 2; p++) {
          assert.ok(Math.abs(res.linesA[i][p][0] - res.linesB[i][p][0]) < 1e-5);
          assert.ok(Math.abs(res.linesA[i][p][1] - res.linesB[i][p][1]) < 1e-5);
        }
      }
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('excludes OFF and FROZEN layer entities including layer 0 inheritance', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-flat-layers-'));
    try {
      const script = `
import json, sys
from pathlib import Path
import ezdxf
sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})
from dwg.flattener import flatten_dxf_sheet

work = Path(sys.argv[1])
doc = ezdxf.new("R2010")
doc.layers.add("VISIBLE")
off_layer = doc.layers.add("HIDDEN_OFF")
off_layer.off()
frz_layer = doc.layers.add("HIDDEN_FROZEN")
frz_layer.freeze()

b = doc.blocks.new("Border")
b.add_lwpolyline([(0, 0), (1000, 0), (1000, 700), (0, 700)], close=True)
msp = doc.modelspace()
msp.add_blockref("Border", insert=(0, 0))
msp.add_text("KEEP ME", dxfattribs={"layer": "VISIBLE", "height": 2.5}).set_placement((100, 100))
msp.add_text("OFF TEXT", dxfattribs={"layer": "HIDDEN_OFF", "height": 2.5}).set_placement((100, 120))
msp.add_text("FROZEN TEXT", dxfattribs={"layer": "HIDDEN_FROZEN", "height": 2.5}).set_placement((100, 140))

blk0 = doc.blocks.new("ZERO_LAYER_BLK")
blk0.add_text("INHERITED OFF", dxfattribs={"layer": "0", "height": 2.5}).set_placement((10, 10))
msp.add_blockref("ZERO_LAYER_BLK", insert=(150, 150), dxfattribs={"layer": "HIDDEN_OFF"})

out = work / "layers.dxf"
doc.saveas(out)
flat = flatten_dxf_sheet(out)
print(json.dumps({"texts": [t.text for t in flat.text_atoms]}))
`;
      const res = await runPythonJson<{ texts: string[] }>(script, [workDir]);
      assert.deepEqual(res.texts, ['KEEP ME']);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('clips off-sheet junk entities outside the Border block', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-flat-clip-'));
    try {
      const script = `
import json, sys
from pathlib import Path
import ezdxf
sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})
from dwg.flattener import flatten_dxf_sheet

work = Path(sys.argv[1])
doc = ezdxf.new("R2010")
b = doc.blocks.new("Border")
b.add_lwpolyline([(0, 0), (1000, 0), (1000, 700), (0, 700)], close=True)
msp = doc.modelspace()
msp.add_blockref("Border", insert=(0, 0))
msp.add_text("INSIDE", dxfattribs={"height": 2.5}).set_placement((100, 100))
msp.add_line((100, 200), (300, 200))
msp.add_text("STRAY JUNK", dxfattribs={"height": 2.5}).set_placement((50000, 50000))
msp.add_line((50000, 100), (50500, 100))

out = work / "clip.dxf"
doc.saveas(out)
flat = flatten_dxf_sheet(out)
print(json.dumps({
    "frameSource": flat.frame_source,
    "offSheetCount": flat.off_sheet_entity_count,
    "texts": [{"text": t.text, "inFrame": t.in_frame} for t in flat.text_atoms],
    "maxLineNx": max(max(s.nx0, s.nx1) for s in flat.lines),
}))
`;
      const res = await runPythonJson<{
        frameSource: string;
        offSheetCount: number;
        texts: Array<{ text: string; inFrame: boolean }>;
        maxLineNx: number;
      }>(script, [workDir]);
      assert.equal(res.frameSource, 'BLOCK:Border');
      assert.ok(res.offSheetCount >= 2);
      const stray = res.texts.find((t) => t.text === 'STRAY JUNK');
      const inside = res.texts.find((t) => t.text === 'INSIDE');
      assert.ok(stray);
      assert.equal(stray.inFrame, false);
      assert.ok(inside);
      assert.equal(inside.inFrame, true);
      assert.ok(res.maxLineNx <= 1.05);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('harvests non-empty Paper Space layout texts tagged with layout name', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-flat-ps-'));
    try {
      const script = `
import json, sys
from pathlib import Path
import ezdxf
sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})
from dwg.flattener import flatten_dxf_sheet

work = Path(sys.argv[1])
doc = ezdxf.new("R2010")
b = doc.blocks.new("Border")
b.add_lwpolyline([(0, 0), (1000, 0), (1000, 700), (0, 700)], close=True)
doc.modelspace().add_blockref("Border", insert=(0, 0))
ps = doc.layouts.new("Guide-1")
ps.add_text("DRG NO 12345", dxfattribs={"height": 3.0}).set_placement((20, 20))
ps.add_mtext("EQUIPMENT NUMBER 999").set_location((20, 40))

out = work / "paperspace.dxf"
doc.saveas(out)
flat = flatten_dxf_sheet(out)
print(json.dumps({
    "layoutNames": flat.layout_names,
    "paperTexts": [{"text": t.text, "layout": t.layout_name} for t in flat.paper_space_texts],
}))
`;
      const res = await runPythonJson<{
        layoutNames: string[];
        paperTexts: Array<{ text: string; layout: string | null }>;
      }>(script, [workDir]);
      assert.ok(res.layoutNames.includes('Guide-1'));
      assert.ok(
        res.paperTexts.some((t) => t.text === 'DRG NO 12345' && t.layout === 'Guide-1')
      );
      assert.ok(
        res.paperTexts.some(
          (t) => t.text === 'EQUIPMENT NUMBER 999' && t.layout === 'Guide-1'
        )
      );
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('decodes AutoCAD escape codes cleanly', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-flat-esc-'));
    try {
      const script = `
import json, sys
from pathlib import Path
import ezdxf
sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})
from dwg.flattener import clean_cad_text, flatten_dxf_sheet

work = Path(sys.argv[1])
doc = ezdxf.new("R2010")
b = doc.blocks.new("Border")
b.add_lwpolyline([(0, 0), (1000, 0), (1000, 700), (0, 700)], close=True)
msp = doc.modelspace()
msp.add_blockref("Border", insert=(0, 0))
samples = ["%%p10", "90%%d", "%%c25", "100%%%", "%%uUNDER%%u"]
for i, s in enumerate(samples):
    msp.add_text(s, dxfattribs={"height": 2.5}).set_placement((50, 50 + i * 20))

out = work / "escapes.dxf"
doc.saveas(out)
flat = flatten_dxf_sheet(out)
print(json.dumps({
    "direct": [clean_cad_text(s) for s in samples],
    "flattened": [t.text for t in flat.text_atoms],
}))
`;
      const res = await runPythonJson<{ direct: string[]; flattened: string[] }>(
        script,
        [workDir]
      );
      const expected = ['±10', '90°', 'Ø25', '100%', 'UNDER'];
      assert.deepEqual(res.direct, expected);
      assert.deepEqual(res.flattened, expected);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('flags EXPLODED_OR_RASTER_UNREADABLE for vector-exploded and raster-underlay sheets', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-flat-health-'));
    try {
      const script = `
import json, sys
from pathlib import Path
import ezdxf
sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})
from dwg.flattener import flatten_dxf_sheet

work = Path(sys.argv[1])

# Case 6a: 600 lines and 0 texts
doc_vec = ezdxf.new("R2010")
b = doc_vec.blocks.new("Border")
b.add_lwpolyline([(0, 0), (1000, 0), (1000, 700), (0, 700)], close=True)
msp = doc_vec.modelspace()
msp.add_blockref("Border", insert=(0, 0))
for i in range(600):
    y = 10 + (i % 600)
    msp.add_line((10, y), (500, y))
p_vec = work / "exploded_vec.dxf"
doc_vec.saveas(p_vec)
f_vec = flatten_dxf_sheet(p_vec)

# Case 6b: IMAGE raster underlay with low text count
doc_img = ezdxf.new("R2010")
b2 = doc_img.blocks.new("Border")
b2.add_lwpolyline([(0, 0), (1000, 0), (1000, 700), (0, 700)], close=True)
msp2 = doc_img.modelspace()
msp2.add_blockref("Border", insert=(0, 0))
img_def = doc_img.add_image_def(filename="scan.png", size_in_pixel=(100, 100))
msp2.add_image(img_def, insert=(50, 50), size_in_units=(200, 200))
msp2.add_text("TITLE", dxfattribs={"height": 2.5}).set_placement((60, 60))
msp2.add_text("NO 1", dxfattribs={"height": 2.5}).set_placement((60, 80))
p_img = work / "raster_img.dxf"
doc_img.saveas(p_img)
f_img = flatten_dxf_sheet(p_img)

print(json.dumps({
    "vecStatus": f_vec.health_status,
    "vecWarnings": f_vec.health_warnings,
    "vecLineCount": len(f_vec.lines),
    "imgStatus": f_img.health_status,
    "imgRasterCount": f_img.raster_underlay_count,
}))
`;
      const res = await runPythonJson<{
        vecStatus: string;
        vecWarnings: string[];
        vecLineCount: number;
        imgStatus: string;
        imgRasterCount: number;
      }>(script, [workDir]);
      assert.ok(res.vecLineCount >= 600);
      assert.equal(res.vecStatus, 'EXPLODED_OR_RASTER_UNREADABLE');
      assert.ok(res.vecWarnings.length >= 1);
      assert.equal(res.imgRasterCount, 1);
      assert.equal(res.imgStatus, 'EXPLODED_OR_RASTER_UNREADABLE');
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('detects WIPEOUT occlusion only on earlier text inside the wipeout box', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-flat-wipe-'));
    try {
      const script = `
import json, sys
from pathlib import Path
import ezdxf
sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})
from dwg.flattener import flatten_dxf_sheet

work = Path(sys.argv[1])
doc = ezdxf.new("R2010")
b = doc.blocks.new("Border")
b.add_lwpolyline([(0, 0), (1000, 0), (1000, 700), (0, 700)], close=True)
msp = doc.modelspace()
msp.add_blockref("Border", insert=(0, 0))
msp.add_text("COVERED", dxfattribs={"height": 2.5}).set_placement((200, 200))
msp.add_text("OUTSIDE", dxfattribs={"height": 2.5}).set_placement((600, 200))
msp.add_wipeout([(150, 150), (300, 150), (300, 250), (150, 250)])
msp.add_text("ABOVE", dxfattribs={"height": 2.5}).set_placement((210, 200))

out = work / "wipeout.dxf"
doc.saveas(out)
flat = flatten_dxf_sheet(out)
print(json.dumps({
    "atoms": {t.text: t.occluded_by_wipeout for t in flat.text_atoms},
}))
`;
      const res = await runPythonJson<{ atoms: Record<string, boolean> }>(
        script,
        [workDir]
      );
      assert.equal(res.atoms['COVERED'], true);
      assert.equal(res.atoms['OUTSIDE'], false);
      assert.equal(res.atoms['ABOVE'], false);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('flags UNRESOLVED_XREF when an external reference is missing on disk', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-flat-xref-'));
    try {
      const script = `
import json, sys
from pathlib import Path
import ezdxf
sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})
from dwg.flattener import flatten_dxf_sheet

work = Path(sys.argv[1])
doc = ezdxf.new("R2010")
b = doc.blocks.new("Border")
b.add_lwpolyline([(0, 0), (1000, 0), (1000, 700), (0, 700)], close=True)
msp = doc.modelspace()
msp.add_blockref("Border", insert=(0, 0))
for i in range(20):
    msp.add_text(f"LABEL {i}", dxfattribs={"height": 2.5}).set_placement((50, 50 + i * 15))
doc.add_xref_def(filename="missing_ref.dwg", name="XREF_MISSING")

out = work / "xref.dxf"
doc.saveas(out)
flat = flatten_dxf_sheet(out)
print(json.dumps({
    "unresolved": flat.unresolved_xrefs,
    "healthStatus": flat.health_status,
}))
`;
      const res = await runPythonJson<{
        unresolved: string[];
        healthStatus: string;
      }>(script, [workDir]);
      assert.ok(res.unresolved.includes('XREF_MISSING'));
      assert.equal(res.healthStatus, 'UNRESOLVED_XREF');
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('never probes UNC, absolute, drive-prefixed, or parent-traversal XREF paths and redacts warnings', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-flat-unc-'));
    try {
      const script = `
import json, sys
from pathlib import Path
import ezdxf
sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})
from dwg import flattener

work = Path(sys.argv[1])
doc = ezdxf.new("R2010")
b = doc.blocks.new("Border")
b.add_lwpolyline([(0, 0), (1000, 0), (1000, 700), (0, 700)], close=True)
msp = doc.modelspace()
msp.add_blockref("Border", insert=(0, 0))
for i in range(20):
    msp.add_text(f"LABEL {i}", dxfattribs={"height": 2.5}).set_placement((50, 50 + i * 15))

doc.add_xref_def(filename=r"\\\\192.0.2.99\\secret_share\\dir\\unc_ref.dwg", name="UNC_XREF")
doc.add_xref_def(filename=r"C:\\Users\\alice\\private\\abs_ref.dwg", name="ABS_XREF")
doc.add_xref_def(filename="../escape/parent_ref.dwg", name="PARENT_XREF")
# Valid bare filename sitting in base_dir
(work / "local_ok.dwg").write_bytes(b"AC1024")
doc.add_xref_def(filename="local_ok.dwg", name="LOCAL_OK")

out = work / "unc_xref.dxf"
doc.saveas(out)

# Also verify in-memory unnamed xref block falls back to sanitized basename (ezdxf drops empty block names on save)
doc_unnamed = ezdxf.new("R2010")
doc_unnamed.add_xref_def(filename=r"\\\\192.0.2.99\\secret_share\\dir\\unc_ref.dwg", name="")

probed = []
orig_is_file = Path.is_file
def spy_is_file(self):
    probed.append(str(self))
    return orig_is_file(self)

Path.is_file = spy_is_file
try:
    flat = flattener.flatten_dxf_sheet(out)
    unnamed_unresolved = flattener._collect_unresolved_xrefs(doc_unnamed, out)
finally:
    Path.is_file = orig_is_file

print(json.dumps({
    "unresolved": flat.unresolved_xrefs,
    "unnamedUnresolved": unnamed_unresolved,
    "warnings": flat.health_warnings,
    "probed": probed,
}))
`;
      const res = await runPythonJson<{
        unresolved: string[];
        unnamedUnresolved: string[];
        warnings: string[];
        probed: string[];
      }>(script, [workDir]);

      assert.ok(res.unresolved.includes('UNC_XREF'));
      assert.deepEqual(res.unnamedUnresolved, ['unc_ref.dwg']);
      assert.ok(res.unresolved.includes('ABS_XREF'));
      assert.ok(res.unresolved.includes('PARENT_XREF'));
      assert.equal(res.unresolved.includes('LOCAL_OK'), false);
      assert.equal(
        res.warnings.some((w) => w.includes('192.0.2.99') || w.includes('secret_share') || w.includes('alice')),
        false
      );
      assert.equal(
        res.probed.some((p) => p.includes('192.0.2.99') || p.includes('alice') || p.includes('escape')),
        false
      );
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('skips dimlfac on angular dims and extracts X/Y ordinate axes via group-70 bit 64', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-flat-dimlfac-'));
    try {
      const script = `
import json, sys
from pathlib import Path
import ezdxf
from ezdxf.math import Vec3
sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})
from dwg.flattener import _safe_dimension_measurement

doc = ezdxf.new("R2010")
style = doc.dimstyles.new("SCALED10")
style.dxf.dimlfac = 10.0
msp = doc.modelspace()
lin = msp.add_linear_dim(base=(0, 20), p1=(0, 0), p2=(100, 0), dimstyle="SCALED10").dimension
ang = msp.add_angular_dim_3p((5, 5), (0, 0), (10, 0), (0, 10), dimstyle="SCALED10").dimension

class FakeDxf:
    def __init__(self, dt):
        self._dt = dt
    def hasattr(self, k):
        return k == "dimtype"
    def get(self, k, default=None):
        return self._dt if k == "dimtype" else default

class FakeOrdinate:
    def __init__(self, dt, vec):
        self.dxf = FakeDxf(dt)
        self.dimtype = dt & 15
        self._vec = vec
    def get_measurement(self):
        return self._vec
    def override(self):
        return {"dimlfac": 2.0}

ord_x = FakeOrdinate(102, Vec3(-123.0, 456.0, 0.0))  # 6 | 64 | 32
ord_y = FakeOrdinate(38, Vec3(-123.0, 456.0, 0.0))   # 6 | 32

print(json.dumps({
    "linear": _safe_dimension_measurement(lin),
    "angular": _safe_dimension_measurement(ang),
    "ordinateX": _safe_dimension_measurement(ord_x),
    "ordinateY": _safe_dimension_measurement(ord_y),
}))
`;
      const res = await runPythonJson<{
        linear: number;
        angular: number;
        ordinateX: number;
        ordinateY: number;
      }>(script, [workDir]);
      assert.equal(res.linear, 1000);
      assert.equal(res.angular, 90);
      assert.equal(res.ordinateX, 246);
      assert.equal(res.ordinateY, 912);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('preserves \\pxql; before stripping, cleans MLEADER, detects 5-vertex unclosed border, and extracts ACAD_TABLE', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-flat-rev007-021-'));
    try {
      const script = `
import json, sys
from pathlib import Path
import ezdxf
sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})
from dwg.flattener import _plain_mtext_safe, clean_cad_text, flatten_dxf_sheet

work = Path(sys.argv[1])

# Direct clean_cad_text check: lowercase \\pxql; must not turn into newline + "xql;"
direct_pxql = clean_cad_text(_plain_mtext_safe(r"\\pxql;\\LTEST\\l\\PSECOND"))
direct_raw_px = clean_cad_text(r"\\pxql;TEXT")

# 5-vertex unclosed-flag rectangular border (no Border block)
doc = ezdxf.new("R2010")
msp = doc.modelspace()
msp.add_lwpolyline([(0, 0), (1000, 0), (1000, 700), (0, 700), (0, 0)], close=False)
msp.add_text("KONE", dxfattribs={"height": 5.0}).set_placement((850, 50))
msp.add_mtext(r"\\pxql;\\LHEADING\\l\\PVALUE 123").set_location((100, 500))

# MLEADER with MTEXT formatting codes
ml = msp.add_multileader_mtext("Standard")
ml.quick_leader(content=r"{\\fArial;\\LNOTE LINE\\l\\PDETAIL 456}", target=ezdxf.math.Vec2(300, 400), segment1=ezdxf.math.Vec2(50, 50))

# Block *T1 backing an ACAD_TABLE entity with real DXF AcDbBlockReference/AcDbTable tags
tbl_blk = doc.blocks.new("*T1")
tbl_blk.add_text("TABLE CELL A1", dxfattribs={"height": 4.0}).set_placement((10, 20))

out = work / "combo.dxf"
doc.saveas(out)
# Inject raw ACAD_TABLE tags because ezdxf's factory.new() omits geometry/insert on export
txt = out.read_text(encoding="utf-8")
owner = msp.block_record_handle
tbl_tags = (
    f"0\\nACAD_TABLE\\n5\\nFEFE\\n330\\n{owner}\\n"
    "100\\nAcDbEntity\\n8\\n0\\n"
    "100\\nAcDbBlockReference\\n2\\n*T1\\n"
    "10\\n200.0\\n20\\n300.0\\n30\\n0.0\\n"
    "100\\nAcDbTable\\n"
)
marker = "ENTITIES\\n"
idx = txt.find(marker) + len(marker)
out.write_text(txt[:idx] + tbl_tags + txt[idx:], encoding="utf-8")
flat = flatten_dxf_sheet(out)

print(json.dumps({
    "directPxql": direct_pxql,
    "directRawPx": direct_raw_px,
    "frameSource": flat.frame_source,
    "texts": [{"text": t.text, "source": t.source, "x": round(t.x, 1), "y": round(t.y, 1)} for t in flat.text_atoms],
}))
`;
      const res = await runPythonJson<{
        directPxql: string;
        directRawPx: string;
        frameSource: string;
        texts: Array<{ text: string; source: string; x: number; y: number }>;
      }>(script, [workDir]);

      assert.equal(res.directPxql, 'TEST\nSECOND');
      assert.equal(res.directRawPx.includes('\n'), false);
      assert.equal(res.frameSource, 'OUTER_RECT');
      assert.ok(res.texts.some((t) => t.source === 'MTEXT' && t.text === 'HEADING\nVALUE 123'));
      assert.ok(
        res.texts.some((t) => t.source === 'MLEADER' && t.text === 'NOTE LINE\nDETAIL 456')
      );
      assert.ok(
        res.texts.some(
          (t) => t.source === 'ACAD_TABLE' && t.text === 'TABLE CELL A1' && t.x === 210 && t.y === 320
        )
      );
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('detects and flattens compiled multi-layout DXF sheets while preserving single-sheet Model Space DXFs', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-flat-multilay-'));
    try {
      const script = `
import json, sys
from pathlib import Path
import ezdxf
sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})
from dwg.flattener import detect_sheet_layouts, flatten_dxf_layouts, flatten_dxf_sheet

work = Path(sys.argv[1])

# 1. Single-sheet Model Space DXF with Border + metadata-only layout must return []
single = ezdxf.new("R2010")
b = single.blocks.new("Border")
b.add_lwpolyline([(0, 0), (1000, 0), (1000, 700), (0, 700)], close=True)
single.modelspace().add_blockref("Border", insert=(0, 0))
ps_meta = single.layouts.new("Meta-1")
ps_meta.add_text("Drg no T-100-G-1", dxfattribs={"height": 3.0}).set_placement((20, 20))
single_path = work / "single.dxf"
single.saveas(single_path)
single_layouts = detect_sheet_layouts(ezdxf.readfile(str(single_path)))

# 2. Multi-layout compiled DXF: G-1 (Paper Space only, 0 VPs), I-1 (1 VP), B-1 (2 VPs)
multi = ezdxf.new("R2010")
msp = multi.modelspace()
# View I-1 content around (0, 0)
msp.add_text("CAR AND SHAFT PLAN", dxfattribs={"height": 250}).set_placement((-1000, 1000))
msp.add_text("5000 PH", dxfattribs={"height": 200}).set_placement((-1000, 500))
msp.add_line((-2000, 0), (2000, 0))
# View B-1 strip 1 around (20000, 0) and strip 2 around (40000, 0)
msp.add_text("STRIP ONE", dxfattribs={"height": 250}).set_placement((19500, 0))
msp.add_text("STRIP TWO", dxfattribs={"height": 250}).set_placement((39500, 0))

tb_blk = multi.blocks.new("Title_Block")
tb_blk.add_lwpolyline([(0, 0), (841, 0), (841, 594), (0, 594)], close=True)
tb_blk.add_text("Drg no", dxfattribs={"height": 4}).set_placement((715, 25))

g1 = multi.layouts.new("G-1")
g1.dxf.taborder = 1
g1.dxf.paper_width = 841.0
g1.dxf.paper_height = 594.0
g1.add_blockref("Title_Block", insert=(0, 0))
g1.add_text("TECHNICAL SPECIFICATION FOR ELEVATOR", dxfattribs={"height": 5}).set_placement((30, 560))
g1.add_text("L1, L2, L3, L4", dxfattribs={"height": 5}).set_placement((150, 560))
for i in range(18):
    g1.add_text(f"SPEC ROW {i}", dxfattribs={"height": 3}).set_placement((30, 540 - i * 8))

i1 = multi.layouts.new("I-1")
i1.dxf.taborder = 2
i1.dxf.paper_width = 841.0
i1.dxf.paper_height = 594.0
i1.add_blockref("Title_Block", insert=(0, 0))
i1.add_text("T-200-I-1", dxfattribs={"height": 4}).set_placement((715, 15))
vp_i1 = i1.add_viewport(center=(420.5, 297.0), size=(841.0, 594.0), view_center_point=(0.0, 0.0), view_height=10000.0)
vp_i1.dxf.status = 2

b1 = multi.layouts.new("B-1")
b1.dxf.taborder = 3
b1.dxf.paper_width = 841.0
b1.dxf.paper_height = 594.0
b1.add_blockref("Title_Block", insert=(0, 0))
b1.add_text("T-200-B-1", dxfattribs={"height": 4}).set_placement((715, 15))
vp_b1a = b1.add_viewport(center=(200.0, 297.0), size=(300.0, 500.0), view_center_point=(20000.0, 0.0), view_height=5000.0)
vp_b1a.dxf.status = 2
vp_b1b = b1.add_viewport(center=(600.0, 297.0), size=(300.0, 500.0), view_center_point=(40000.0, 0.0), view_height=5000.0)
vp_b1b.dxf.status = 3

multi_path = work / "multi.dxf"
multi.saveas(multi_path)
multi_doc = ezdxf.readfile(str(multi_path))
detected = detect_sheet_layouts(multi_doc)
# Drop default empty Layout1 if present
detected_filtered = [n for n in detected if n in ("G-1", "I-1", "B-1")]
sheets = flatten_dxf_layouts(multi_path, detected_filtered)

print(json.dumps({
    "singleLayouts": single_layouts,
    "detected": detected_filtered,
    "g1Texts": [a.text for a in sheets["G-1"].text_atoms if a.in_frame],
    "g1Paper": len(sheets["G-1"].paper_space_texts),
    "g1Frame": sheets["G-1"].frame_source,
    "g1Health": sheets["G-1"].health_status,
    "i1Texts": [a.text for a in sheets["I-1"].text_atoms if a.in_frame],
    "i1Lines": len(sheets["I-1"].lines),
    "b1Texts": [a.text for a in sheets["B-1"].text_atoms if a.in_frame],
    "stripOneX": next((round(a.nx, 3) for a in sheets["B-1"].text_atoms if a.text == "STRIP ONE"), None),
    "stripTwoX": next((round(a.nx, 3) for a in sheets["B-1"].text_atoms if a.text == "STRIP TWO"), None),
}))
`;
      const res = await runPythonJson<{
        singleLayouts: string[];
        detected: string[];
        g1Texts: string[];
        g1Paper: number;
        g1Frame: string;
        g1Health: string;
        i1Texts: string[];
        i1Lines: number;
        b1Texts: string[];
        stripOneX: number | null;
        stripTwoX: number | null;
      }>(script, [workDir]);

      assert.deepEqual(res.singleLayouts, []);
      assert.deepEqual(res.detected, ['G-1', 'I-1', 'B-1']);
      assert.ok(res.g1Texts.includes('TECHNICAL SPECIFICATION FOR ELEVATOR'));
      assert.ok(res.g1Texts.includes('L1, L2, L3, L4'));
      assert.equal(res.g1Paper, 0);
      assert.equal(res.g1Frame, 'LAYOUT_PAPER:G-1');
      assert.equal(res.g1Health, 'HEALTHY');
      assert.ok(res.i1Texts.includes('CAR AND SHAFT PLAN'));
      assert.ok(res.i1Texts.includes('5000 PH'));
      assert.ok(res.i1Texts.includes('T-200-I-1'));
      assert.ok(res.i1Lines >= 1);
      assert.ok(res.b1Texts.includes('STRIP ONE'));
      assert.ok(res.b1Texts.includes('STRIP TWO'));
      assert.ok(res.stripOneX !== null && res.stripTwoX !== null && res.stripOneX < res.stripTwoX);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('filters false revclouds on mechanical layers and alternating bulges while keeping true REVCLOUDs', async () => {
    const script = `
import json, sys
sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})
from dwg.flattener import _is_revcloud_lwpolyline

def mk_pts(bulges):
    return [(i * 10.0, 0.0, 0.0, 0.0, b) for i, b in enumerate(bulges)]

res = {
    "guiderails": _is_revcloud_lwpolyline(mk_pts([0.5] * 10), "Guiderails"),
    "contAlternating": _is_revcloud_lwpolyline(mk_pts([0.5, -0.5] * 5), "CONT_25"),
    "contSparse": _is_revcloud_lwpolyline(mk_pts([0.5] * 8 + [0.0] * 10), "CONT_25"),
    "contSixOnly": _is_revcloud_lwpolyline(mk_pts([0.5] * 6), "CONT_25"),
    "genericUniform8": _is_revcloud_lwpolyline(mk_pts([0.5] * 8), "0"),
    "revLayer6": _is_revcloud_lwpolyline(mk_pts([0.5] * 6), "REV_LAYER"),
}
print(json.dumps(res))
`;
    const res = await runPythonJson<{
      guiderails: boolean;
      contAlternating: boolean;
      contSparse: boolean;
      contSixOnly: boolean;
      genericUniform8: boolean;
      revLayer6: boolean;
    }>(script, []);
    assert.equal(res.guiderails, false);
    assert.equal(res.contAlternating, false);
    assert.equal(res.contSparse, false);
    assert.equal(res.contSixOnly, false);
    assert.equal(res.genericUniform8, true);
    assert.equal(res.revLayer6, true);
  });

  it('occludes viewport-projected Model Space text under a Paper Space WIPEOUT while keeping later Paper Space text visible', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-flat-wipeout-'));
    try {
      const script = `
import json, sys
from pathlib import Path
import ezdxf
sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})
from dwg.flattener import build_world_model_cache, flatten_dxf_doc_layout

work = Path(sys.argv[1])
doc = ezdxf.new("R2010")
msp = doc.modelspace()
# Model space text centered at (500, 350)
msp.add_text("MODEL HIDDEN TEXT", dxfattribs={"height": 10}).set_placement((500, 350))

ps = doc.layouts.new("G-1")
ps.add_lwpolyline([(0, 0), (1000, 0), (1000, 700), (0, 700)], close=True)
# Viewport covering the full layout mapping model (0..1000, 0..700) 1:1
ps.add_viewport(
    center=(500, 350),
    size=(1000, 700),
    view_center_point=(500, 350),
    view_height=700,
    dxfattribs={"status": 1, "id": 2},
)
# Paper Space wipeout covering (400..600, 250..450)
ps.add_wipeout([(400, 250), (600, 250), (600, 450), (400, 450)])
# Paper Space text drawn AFTER the wipeout inside the same box
ps.add_text("PAPER VISIBLE TEXT", dxfattribs={"height": 10}).set_placement((500, 350))

path = work / "wipeout_vp.dxf"
doc.saveas(path)
loaded = ezdxf.readfile(path)
cache = build_world_model_cache(loaded, set())
sheet = flatten_dxf_doc_layout(loaded, path, "G-1", off_frozen=set(), unresolved_xrefs=[], msp_cache=cache)
out = {t.text: t.occluded_by_wipeout for t in sheet.text_atoms}
print(json.dumps(out))
`;
      const res = await runPythonJson<Record<string, boolean>>(script, [workDir]);
      assert.equal(res['MODEL HIDDEN TEXT'], true);
      assert.equal(res['PAPER VISIBLE TEXT'], false);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('emits segments for off-center ARCs crossing the frame while culling completely off-sheet ARCs', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-flat-arc-'));
    try {
      const script = `
import json, sys
from pathlib import Path
import ezdxf
sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})
from dwg.flattener import build_world_model_cache, flatten_dxf_doc_layout, flatten_dxf_sheet

work = Path(sys.argv[1])

def make_dxf(add_crossing_arc: bool, path: Path):
    doc = ezdxf.new("R2010")
    b = doc.blocks.new("Border")
    b.add_lwpolyline([(0, 0), (1000, 0), (1000, 700), (0, 700)], close=True)
    msp = doc.modelspace()
    msp.add_blockref("Border", insert=(0, 0))
    if add_crossing_arc:
        # Center well outside left edge (-200, 350), radius 400 -> crosses into (200, 350)
        msp.add_arc(center=(-200, 350), radius=400, start_angle=-45, end_angle=45, dxfattribs={"layer": "ARC_CROSS"})
    # Completely off-sheet arc far outside frame
    msp.add_arc(center=(5000, 5000), radius=100, start_angle=0, end_angle=90, dxfattribs={"layer": "ARC_OUT"})
    doc.saveas(path)

p_with = work / "with_arc.dxf"
p_without = work / "without_arc.dxf"
make_dxf(True, p_with)
make_dxf(False, p_without)

s_with = flatten_dxf_sheet(p_with)
s_without = flatten_dxf_sheet(p_without)

# Also check Paper Space flatten_dxf_doc_layout
doc_ps = ezdxf.new("R2010")
b_ps = doc_ps.blocks.new("Border")
b_ps.add_lwpolyline([(0, 0), (1000, 0), (1000, 700), (0, 700)], close=True)
ps = doc_ps.layouts.new("I-1")
ps.add_blockref("Border", insert=(0, 0))
ps.add_arc(center=(-200, 350), radius=400, start_angle=-45, end_angle=45, dxfattribs={"layer": "ARC_CROSS"})
ps.add_arc(center=(5000, 5000), radius=100, start_angle=0, end_angle=90, dxfattribs={"layer": "ARC_OUT"})
p_ps = work / "ps_arc.dxf"
doc_ps.saveas(p_ps)
loaded_ps = ezdxf.readfile(p_ps)
s_ps = flatten_dxf_doc_layout(loaded_ps, p_ps, "I-1", off_frozen=set(), unresolved_xrefs=[], msp_cache=build_world_model_cache(loaded_ps, set()))

print(json.dumps({
    "msCrossCount": sum(1 for ln in s_with.lines if ln.layer == "ARC_CROSS"),
    "msOutCount": sum(1 for ln in s_with.lines if ln.layer == "ARC_OUT"),
    "msOffWith": s_with.off_sheet_entity_count,
    "msOffWithout": s_without.off_sheet_entity_count,
    "psCrossCount": sum(1 for ln in s_ps.lines if ln.layer == "ARC_CROSS"),
    "psOutCount": sum(1 for ln in s_ps.lines if ln.layer == "ARC_OUT"),
    "psOffCount": s_ps.off_sheet_entity_count,
}))
`;
      const res = await runPythonJson<{
        msCrossCount: number;
        msOutCount: number;
        msOffWith: number;
        msOffWithout: number;
        psCrossCount: number;
        psOutCount: number;
        psOffCount: number;
      }>(script, [workDir]);
      assert.ok(res.msCrossCount >= 1, 'MS off-center crossing ARC must emit segments');
      assert.equal(res.msOutCount, 0);
      assert.ok(res.msOffWithout >= 1, 'Completely off-sheet MS ARC must increment off_sheet_entity_count');
      assert.equal(res.msOffWith, res.msOffWithout, 'Crossing MS ARC must not increment off_sheet_entity_count');
      assert.ok(res.psCrossCount >= 1, 'PS off-center crossing ARC must emit segments');
      assert.equal(res.psOutCount, 0);
      assert.ok(res.psOffCount >= 1, 'Completely off-sheet PS ARC must increment off_sheet_entity_count');
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });
});
