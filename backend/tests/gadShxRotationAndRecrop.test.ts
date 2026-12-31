import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, it } from 'node:test';

const execFileAsync = promisify(execFile);

describe('OPT-01: SHX rotated coordinates and non-numeric G-sheet cell re-crop', () => {
  it('transforms SHX annotation coordinates consistently for 90, 180, and 270 degree rotations', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-opt01-shx-'));
    try {
      const pyExe = path.resolve(
      process.cwd(),
      process.platform === 'win32' ? 'python/.venv/Scripts/python.exe' : 'python/.venv/bin/python'
    );
      const pyDir = path.resolve(process.cwd(), 'python');
      const script = `
import json, sys
from pathlib import Path
import fitz

sys.path.insert(0, sys.argv[1])
from discovery.pipeline import _extract_page_shx_and_text

out_dir = Path(sys.argv[2])

def build_rotated_pdf(rot_deg: int, path: Path) -> None:
    # Upright logical canvas is (1000, 800).
    # Rotate annotations inversely so applying rot_deg clockwise restores upright coordinates.
    uw, uh = 1000.0, 800.0
    if rot_deg in (90, 270):
        pw, ph = uh, uw
    else:
        pw, ph = uw, uh

    def inv_point(ux, uy):
        # Upright normalized (nx, ny) -> pre-rotation normalized (px, py)
        nx, ny = ux / uw, uy / uh
        if rot_deg == 90:
            # transform_norm_point(px, py, 90) = (1 - py, px)
            px, py = ny, 1.0 - nx
        elif rot_deg == 180:
            px, py = 1.0 - nx, 1.0 - ny
        elif rot_deg == 270:
            # transform_norm_point(px, py, 270) = (py, 1 - px)
            px, py = 1.0 - ny, nx
        else:
            px, py = nx, ny
        return px * pw, py * ph

    doc = fitz.open()
    page = doc.new_page(width=pw, height=ph)
    # Place annotations in upright positions:
    # - top-left spec header (nx=0.10, ny=0.05)
    # - bottom-right title block (nx=0.80, ny=0.90)
    samples = [
        ("SPEC HEADER TE1", 100.0, 40.0),
        ("TITLE BLOCK G-1", 800.0, 720.0),
        ("MID NOTE", 500.0, 400.0),
    ]
    for txt, ux, uy in samples:
        x1, y1 = inv_point(ux, uy)
        x2, y2 = inv_point(ux + 20.0, uy + 10.0)
        rect = fitz.Rect(min(x1, x2), min(y1, y2), max(x1, x2), max(y1, y2))
        a = page.add_freetext_annot(rect, txt)
        a.set_info(title="AutoCAD SHX Text", content=txt)
        a.update()
    doc.save(str(path))
    doc.close()

results = {}
for deg in (0, 90, 180, 270):
    pdf_path = out_dir / f"shx_{deg}.pdf"
    build_rotated_pdf(deg, pdf_path)
    d = fitz.open(str(pdf_path))
    try:
        _, _, items, tb, top, spec_hdr, has_shx = _extract_page_shx_and_text(d.load_page(0), deg)
        results[str(deg)] = {
            "has_shx": has_shx,
            "tb": tb,
            "top": top,
            "spec_hdr": spec_hdr,
            "coords": {txt: [round(nx, 3), round(ny, 3)] for nx, ny, txt in items},
        }
    finally:
        d.close()

print(json.dumps(results))
`;
      const { stdout } = await execFileAsync(pyExe, ['-c', script, pyDir, tmpDir], {
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
      });
      const data = JSON.parse(stdout.trim());
      for (const deg of ['0', '90', '180', '270']) {
        assert.equal(data[deg].has_shx, true, `rot=${deg} should detect SHX`);
        assert.deepEqual(data[deg].tb, ['TITLE BLOCK G-1'], `rot=${deg} title block`);
        assert.deepEqual(data[deg].top, ['SPEC HEADER TE1'], `rot=${deg} top bucket`);
        assert.deepEqual(data[deg].spec_hdr, ['SPEC HEADER TE1'], `rot=${deg} spec_hdr bucket`);
        assert.ok(
          Math.abs(data[deg].coords['SPEC HEADER TE1'][0] - data['0'].coords['SPEC HEADER TE1'][0]) <= 0.005,
          `rot=${deg} spec x`
        );
        assert.ok(
          Math.abs(data[deg].coords['SPEC HEADER TE1'][1] - data['0'].coords['SPEC HEADER TE1'][1]) <= 0.005,
          `rot=${deg} spec y`
        );
        assert.ok(
          Math.abs(data[deg].coords['TITLE BLOCK G-1'][0] - data['0'].coords['TITLE BLOCK G-1'][0]) <= 0.005,
          `rot=${deg} tb x`
        );
        assert.ok(
          Math.abs(data[deg].coords['TITLE BLOCK G-1'][1] - data['0'].coords['TITLE BLOCK G-1'][1]) <= 0.005,
          `rot=${deg} tb y`
        );
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('recovers non-numeric safety_code via G-sheet cell re-crop while rejecting non-numeric rated_load', async () => {
    const pyExe = path.resolve(
      process.cwd(),
      process.platform === 'win32' ? 'python/.venv/Scripts/python.exe' : 'python/.venv/bin/python'
    );
    const pyDir = path.resolve(process.cwd(), 'python');
    const script = `
import json, sys, types
import numpy as np

sys.path.insert(0, sys.argv[1])
import extractors.spec_tables as st
from extractors.tokens import SpatialToken

# Stub crop rendering & ink detection to isolate cell re-crop validation logic
orig_render = st.render_crop_bgr
orig_strip = st.strip_table_gridlines
orig_ink = st.has_cell_ink
st.render_crop_bgr = lambda *a, **kw: np.zeros((32, 120, 3), dtype=np.uint8)
st.strip_table_gridlines = lambda bgr: (bgr, False)
st.has_cell_ink = lambda bgr: True

class FakeOcrResult:
    def __init__(self, txt, score):
        self.txts = [txt]
        self.scores = [score]

def make_ocr(mapping):
    idx = {"n": 0}
    def run(_bgr, **_kw):
        val = mapping[idx["n"] % len(mapping)]
        idx["n"] += 1
        return FakeOcrResult(val[0], val[1])
    return run

try:
    tokens = [
        SpatialToken(0.05, 0.05, 0.25, 0.07, "TECHNICAL SPECIFICATION FOR ELEVATOR", "NATIVE"),
        SpatialToken(0.05, 0.08, 0.16, 0.10, "Equipment Number", "NATIVE"),
        SpatialToken(0.24, 0.08, 0.29, 0.10, "TE1", "NATIVE"),
        SpatialToken(0.05, 0.12, 0.16, 0.14, "Safety code", "NATIVE"),
        SpatialToken(0.05, 0.16, 0.16, 0.18, "Rated load", "NATIVE"),
    ]
    # First re-crop returns "EN 81-20" for safety_code, second returns "ABC" for rated_load
    entries = st.parse_spec_table_from_tokens(
        tokens,
        page_number=1,
        default_elevators=["TE1"],
        extraction_method="NATIVE_TEXT",
        cell_recrop_ctx=(None, 0, 0.0, make_ocr([("EN 81-20", 0.95), ("ABC", 0.95)])),
    )
    by_key = {e["canonicalKey"]: e for e in entries}
    # Also verify borderline confidence triggers NEEDS_VERIFICATION
    entries_low = st.parse_spec_table_from_tokens(
        tokens,
        page_number=1,
        default_elevators=["TE1"],
        extraction_method="NATIVE_TEXT",
        cell_recrop_ctx=(None, 0, 0.0, make_ocr([("EN 81-20", 0.85), ("ABC", 0.95)])),
    )
    by_key_low = {e["canonicalKey"]: e for e in entries_low}
    print(json.dumps({
        "keys": sorted(by_key.keys()),
        "safety_code": by_key.get("safety_code"),
        "safety_code_low": by_key_low.get("safety_code"),
        "rated_load_present": "rated_load" in by_key,
    }))
finally:
    st.render_crop_bgr = orig_render
    st.strip_table_gridlines = orig_strip
    st.has_cell_ink = orig_ink
`;
    const { stdout } = await execFileAsync(pyExe, ['-c', script, pyDir], {
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    });
    const out = JSON.parse(stdout.trim());
    assert.ok(out.safety_code, 'safety_code should be recovered by cell re-crop');
    assert.equal(out.safety_code.rawValue, 'EN 81-20');
    assert.equal(out.safety_code.extractionMethod, 'RAPIDOCR_CROP');
    assert.equal(out.safety_code.verificationStatus, 'VERIFIED');
    assert.equal(out.safety_code_low.verificationStatus, 'NEEDS_VERIFICATION');
    assert.equal(out.rated_load_present, false, 'non-numeric rated_load must still be rejected');
  });
});
