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
const EXTRACT_SCRIPT = path.join(PYTHON_DIR, 'dwg_extract.py');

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

interface SpecEntry {
  parameterName: string;
  canonicalKey: string | null;
  elevatorScope: string[];
  rawValue: string;
  numericValue: number | null;
  unit: string | null;
  sourcePage: number;
  sourceRegion: string;
  extractionMethod: string;
  verificationStatus?: string;
  sourceView?: string | null;
}

interface FloorChart {
  scheduleId: string;
  elevatorIds: string[];
  sourcePage: number;
  totalRows: number;
  travelSumMm?: number;
  hasSideAColumn?: boolean;
  hasSideCColumn?: boolean;
  stops: Array<{
    floorNo: number | null;
    floorMark: string;
    serviceSideA: string | null;
    serviceSideC: string | null;
    floorDistanceMm: number | null;
    cumulativeLevelMm: number | null;
  }>;
}

interface PageResult {
  slot: string;
  pageNumber: number;
  sheetCategory: string;
  sheetCode: string | null;
  specParams: SpecEntry[];
  dimensionCallouts: SpecEntry[];
  floorCharts: FloorChart[];
  landingEquipmentInventory?: Array<{
    deviceFamily: string;
    count: number;
    codes: string[];
  }>;
  warnings: string[];
}

interface PageExtra {
  pageNumber: number;
  dimensionOverrides: Array<{
    signalId: string;
    slot: string;
    rawText: string;
    displayedValue: number;
    measuredValue: number;
    deltaMm: number;
    dimCode: string | null;
  }>;
  revClouds: Array<{
    signalId: string;
    slot: string;
    locationLabel: string;
    enclosedTexts: string[];
  }>;
  freeTextNotes: Array<{
    text: string;
    rectNorm: number[];
    layer: string;
  }>;
  healthStatus: string;
}

interface ExtractOutput {
  ok: boolean;
  slPages: PageResult[];
  approvedPages: PageResult[];
  slCadExtras: PageExtra[];
  approvedCadExtras: PageExtra[];
}

async function runExtractCli(
  workDir: string,
  payload: Record<string, unknown>
): Promise<{ parsed: ExtractOutput; stderr: string }> {
  const cfgPath = path.join(workDir, 'extract-config.json');
  await fs.writeFile(cfgPath, JSON.stringify(payload), 'utf8');
  const { stdout, stderr } = await execFileAsync(
    pythonExe,
    [EXTRACT_SCRIPT, '--input', cfgPath],
    {
      cwd: workDir,
      env: { ...process.env, PYTHONUNBUFFERED: '1' },
      windowsHide: true,
      maxBuffer: 10 * 1024 * 1024,
    }
  );
  assert.equal(stdout.includes('__PROGRESS__'), false);
  return { parsed: JSON.parse(stdout.trim()) as ExtractOutput, stderr };
}

describe('DWG extractors & CAD signals (backend/python/dwg_extract.py)', () => {
  it('extracts G-sheet specs (excluding builder notes & EN81-20/reaction loads), Floor Chart (excluding LANDING NO), dims, overrides, revclouds, notes, and KDS blocks', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-extract-all-'));
    try {
      const gDxf = path.join(workDir, 'G1.dxf');
      const fcDxf = path.join(workDir, 'B8.dxf');
      const iDxf = path.join(workDir, 'I1.dxf');

      const buildScript = `
import sys
from pathlib import Path
import ezdxf

work = Path(sys.argv[1])

def make_sheet(w=841.0, h=594.0):
    doc = ezdxf.new("R2010")
    b = doc.blocks.new("Border")
    b.add_lwpolyline([(0, 0), (w, 0), (w, h), (0, h)], close=True)
    msp = doc.modelspace()
    msp.add_blockref("Border", insert=(0, 0))
    return doc, msp

# 1. G-sheet with 15 fields + equipment_number, 2 lift columns, builder notes right of table, EN81-20 & Reaction Loads below
doc_g, msp_g = make_sheet()
msp_g.add_text("TECHNICAL SPECIFICATION FOR ELEVATOR", dxfattribs={"height": 6.0}).set_placement((30, 560))
msp_g.add_text("Important information for builders", dxfattribs={"height": 5.0}).set_placement((340, 540))
rows = [
    ("Equipment number", "PE01", "PE02", "Rated load 9999 kg"),
    ("Safety code", "EN81-20", "EN81-20", "BUILDER NOTE IGNORE"),
    ("KONE product type", "MonoSpace 700", "MonoSpace 700", "Travel 88888 mm"),
    ("Rated load", "1000 kg", "1600 kg", "Rated speed 9.9 m/s"),
    ("Number of persons", "13", "21", ""),
    ("Rated speed", "2.5 m/s", "3.0 m/s", ""),
    ("Acceleration/deceleration", "1.0 m/s2", "1.0 m/s2", ""),
    ("Travel", "30000 mm", "33000 mm", ""),
    ("No. of floors/No. of stops", "10/10", "11/11", ""),
    ("Car entrances", "1", "2", ""),
    ("Door width", "900 mm", "1100 mm", ""),
    ("Door height", "2100 mm", "2100 mm", ""),
    ("Car internal height", "2600 mm", "2600 mm", ""),
    ("Car internal width", "1600 mm", "2100 mm", ""),
    ("Car internal depth", "1400 mm", "1600 mm", ""),
    ("Car area", "2.24 m2", "3.36 m2", ""),
]
y = 520.0
for lbl, v1, v2, builder in rows:
    msp_g.add_text(lbl, dxfattribs={"height": 3.5}).set_placement((30, y))
    msp_g.add_text(v1, dxfattribs={"height": 3.5}).set_placement((160, y))
    msp_g.add_text(v2, dxfattribs={"height": 3.5}).set_placement((250, y))
    if builder:
        msp_g.add_text(builder, dxfattribs={"height": 3.5}).set_placement((340, y))
    y -= 14.0

# Out-of-scope sections below table (must stop before these)
msp_g.add_text("EN81-20 Headroom clearance", dxfattribs={"height": 3.5}).set_placement((30, y - 10))
msp_g.add_text("Travel", dxfattribs={"height": 3.5}).set_placement((30, y - 24))
msp_g.add_text("55555 mm", dxfattribs={"height": 3.5}).set_placement((160, y - 24))
msp_g.add_text("MAXIMUM REACTION LOADS", dxfattribs={"height": 3.5}).set_placement((30, y - 40))
msp_g.add_text("Rated load", dxfattribs={"height": 3.5}).set_placement((30, y - 54))
msp_g.add_text("7777 kg", dxfattribs={"height": 3.5}).set_placement((160, y - 54))
doc_g.saveas(work / "G1.dxf")

# 2. Floor Chart with 10 stops and adjacent LANDING NO table left of Floor NO
doc_fc, msp_fc = make_sheet()
msp_fc.add_text("FLOOR CHART PE01", dxfattribs={"height": 6.0}).set_placement((260, 560))
msp_fc.add_text("LANDING NO", dxfattribs={"height": 3.5}).set_placement((140, 520))
msp_fc.add_text("Floor NO", dxfattribs={"height": 3.5}).set_placement((220, 520))
msp_fc.add_text("Service Floor A", dxfattribs={"height": 3.0}).set_placement((290, 520))
msp_fc.add_text("Service Floor C", dxfattribs={"height": 3.0}).set_placement((380, 520))
msp_fc.add_text("Floor Mark", dxfattribs={"height": 3.5}).set_placement((460, 520))
msp_fc.add_text("Floor Distance", dxfattribs={"height": 3.5}).set_placement((550, 520))
fy = 490.0
for idx in range(10):
    fno = idx + 1
    mark = "G" if fno == 1 else str(fno - 1)
    dist = "" if fno == 10 else "3000"
    side_a = "×" if fno % 2 == 1 else "M"
    side_c = "–" if fno % 2 == 1 else "X"
    # Adjacent LANDING NO value left of Floor NO (must be excluded)
    msp_fc.add_text(str(900 + fno), dxfattribs={"height": 3.5}).set_placement((140, fy))
    msp_fc.add_text(str(fno), dxfattribs={"height": 3.5}).set_placement((220, fy))
    msp_fc.add_text(side_a, dxfattribs={"height": 3.5}).set_placement((290, fy))
    msp_fc.add_text(side_c, dxfattribs={"height": 3.5}).set_placement((380, fy))
    msp_fc.add_text(mark, dxfattribs={"height": 3.5}).set_placement((460, fy))
    if dist:
        msp_fc.add_text(dist, dxfattribs={"height": 3.5}).set_placement((550, fy))
    fy -= 22.0
doc_fc.saveas(work / "B8.dxf")

# 3. I-sheet with DIMENSION entities (normal <>, manual override, tolerance/formula),
#    exploded text dims, false-friend '30 SH', REVCLOUD, free-text note, and KDS blocks.
doc_i2 = ezdxf.new("R2010")
b2 = doc_i2.blocks.new("Border")
b2.add_lwpolyline([(0, 0), (16820, 0), (16820, 11880), (0, 11880)], close=True)
msp2 = doc_i2.modelspace()
msp2.add_blockref("Border", insert=(0, 0))
msp2.add_text("PIT AND TOP CLEARANCES", dxfattribs={"height": 120.0}).set_placement((7200, 9800))

# Normal <> PH dimension measuring 4600
dn = msp2.add_linear_dim(base=(2000, 1000), p1=(2000, 1000), p2=(6600, 1000), text="<> PH", override={"dimtxt": 80.0})
dn.render()
# Manual override '4550 PH' over measured 4600 (deltaMm = -50)
do1 = msp2.add_linear_dim(base=(2000, 2200), p1=(2000, 2200), p2=(6600, 2200), text="4550 PH", override={"dimtxt": 80.0})
do1.render()
# Tolerance MTEXT stacking (must NOT be flagged)
dtol = msp2.add_linear_dim(base=(2000, 3400), p1=(2000, 3400), p2=(3500, 3400), text="\\\\A1; {\\\\H1.0x;\\\\S+40^ -0;}", override={"dimtxt": 80.0})
dtol.render()
# Formula (must NOT be flagged)
dfrm = msp2.add_linear_dim(base=(2000, 4400), p1=(2000, 4400), p2=(4500, 4400), text="TH/2+SH", override={"dimtxt": 80.0})
dfrm.render()

# Standalone SH 6775 (valid) and false-friend '30 SH' (rejected by dimBounds)
msp2.add_text("SH 6775", dxfattribs={"height": 100.0}).set_placement((8500, 9000))
msp2.add_text("30 SH", dxfattribs={"height": 100.0}).set_placement((8500, 8400))
# Exploded dimension (loose TEXT)
msp2.add_text("2600 CH", dxfattribs={"height": 100.0}).set_placement((8500, 7800))

# REVCLOUD bulged LWPOLYLINE (8 bulged segments) enclosing note text
pts = [
    (11000, 7000, 0, 0, 0.5),
    (12000, 7000, 0, 0, 0.5),
    (13000, 7000, 0, 0, 0.5),
    (13000, 7800, 0, 0, 0.5),
    (13000, 8600, 0, 0, 0.5),
    (12000, 8600, 0, 0, 0.5),
    (11000, 8600, 0, 0, 0.5),
    (11000, 7800, 0, 0, 0.5),
]
msp2.add_lwpolyline(pts, format="xyseb", close=True, dxfattribs={"layer": "REV_LAYER"})
msp2.add_text("REVISED PIT DOOR", dxfattribs={"height": 90.0}).set_placement((11300, 7700))

# Free-text engineering note outside title block
msp2.add_text("One additional HLI shall be provided", dxfattribs={"height": 90.0}).set_placement((1500, 9500))
# Title block noise (bottom-right, must be excluded from freeTextNotes)
msp2.add_text("KONE CORPORATION ALL RIGHTS RESERVED", dxfattribs={"height": 80.0}).set_placement((12500, 1200))

# KDS11 / KDS22 blocks for landing inventory
doc_i2.blocks.new("KDS11_L1").add_line((0, 0), (100, 0))
doc_i2.blocks.new("KDS22_H1").add_line((0, 0), (100, 0))
msp2.add_blockref("KDS11_L1", insert=(9000, 3000))
msp2.add_blockref("KDS22_H1", insert=(9500, 3000))
doc_i2.saveas(work / "I1.dxf")
`;
      await execFileAsync(pythonExe, ['-c', buildScript, workDir], {
        cwd: workDir,
        windowsHide: true,
      });

      const { parsed, stderr } = await runExtractCli(workDir, {
        slSheets: [
          {
            pageNumber: 1,
            sheetCategory: 'G_SHEET',
            sheetCode: 'G-1',
            subViews: ['TECH_SPEC_TABLE'],
            elevatorIds: ['PE01', 'PE02'],
            dxfPath: gDxf,
          },
          {
            pageNumber: 2,
            sheetCategory: 'FLOOR_CHART',
            sheetCode: 'B-8',
            subViews: ['FLOOR_CHART_SCHEDULE'],
            elevatorIds: ['PE01'],
            dxfPath: fcDxf,
          },
        ],
        approvedSheets: [
          {
            pageNumber: 1,
            sheetCategory: 'I_SHEET',
            sheetCode: 'I-1',
            subViews: ['LIFT_SECTION_VIEW'],
            elevatorIds: ['PE01'],
            dxfPath: iDxf,
          },
        ],
      });

      assert.equal(parsed.ok, true);
      assert.ok(stderr.includes('__PROGRESS__'));
      assert.equal(parsed.slPages.length, 2);
      assert.equal(parsed.approvedPages.length, 1);
      assert.equal(parsed.slCadExtras.length, 2);
      assert.equal(parsed.approvedCadExtras.length, 1);

      // 1. Verify G-sheet 15-field (+ equipment_number) extraction and builder/EN81-20/reaction exclusion
      const gPage = parsed.slPages[0];
      assert.equal(gPage.slot, 'slPdf');
      const gKeys = new Set(gPage.specParams.map((p) => p.canonicalKey));
      for (const expectedKey of [
        'equipment_number',
        'safety_code',
        'kone_product_type',
        'rated_load',
        'num_persons',
        'rated_speed',
        'accel_rate',
        'travel',
        'floors_stops',
        'car_entrances',
        'door_width',
        'door_height',
        'car_internal_height',
        'car_internal_width',
        'car_internal_depth',
        'car_area',
      ]) {
        assert.ok(gKeys.has(expectedKey), `Missing G-sheet key ${expectedKey}`);
      }
      const pe01Load = gPage.specParams.find(
        (p) => p.canonicalKey === 'rated_load' && p.elevatorScope.includes('PE01')
      );
      const pe02Load = gPage.specParams.find(
        (p) => p.canonicalKey === 'rated_load' && p.elevatorScope.includes('PE02')
      );
      assert.equal(pe01Load?.numericValue, 1000);
      assert.equal(pe02Load?.numericValue, 1600);
      assert.equal(
        gPage.specParams.some((p) => p.numericValue === 9999 || p.numericValue === 88888 || p.numericValue === 55555 || p.numericValue === 7777),
        false,
        'Builder notes, EN81-20 clearances, and reaction load rows must be excluded'
      );

      // 2. Verify 10-stop Floor Chart with LANDING NO excluded and exact travelSumMm (9 * 3000 = 27000)
      const fcPage = parsed.slPages[1];
      assert.equal(fcPage.floorCharts.length, 1);
      const fc = fcPage.floorCharts[0];
      assert.equal(fc.totalRows, 10);
      assert.equal(fc.travelSumMm, 27000);
      assert.equal(fc.hasSideAColumn, true);
      assert.equal(fc.hasSideCColumn, true);
      assert.equal(fc.stops[0].serviceSideA, 'X');
      assert.equal(fc.stops[0].serviceSideC, '-');
      assert.equal(fc.stops[1].serviceSideA, 'M');
      assert.equal(fc.stops[1].serviceSideC, 'X');
      assert.equal(
        fc.stops.some((s) => s.floorNo !== null && s.floorNo >= 900),
        false,
        'LANDING NO values must never bleed into Floor Chart rows'
      );
      assert.equal(fc.stops[0].cumulativeLevelMm, 0);
      assert.equal(fc.stops[9].cumulativeLevelMm, 27000);

      // 3. Verify I-sheet dimensions: 'SH 6775' kept, '30 SH' rejected, exploded '2600 CH' kept
      const iPage = parsed.approvedPages[0];
      assert.equal(iPage.slot, 'approvedPdf');
      const shDim = iPage.dimensionCallouts.find((d) => d.canonicalKey === 'shaft_headroom_sh');
      assert.equal(shDim?.numericValue, 6775);
      assert.equal(
        iPage.dimensionCallouts.some((d) => d.numericValue === 30),
        false,
        'False-friend 30 SH must be rejected by dimBounds'
      );
      const chDim = iPage.dimensionCallouts.find((d) => d.canonicalKey === 'car_height_ch');
      assert.equal(chDim?.numericValue, 2600);
      assert.equal(chDim?.sourceView, 'LIFT_SECTION_VIEW');

      // 4. Verify manual DIMENSION override detection (ignore <>, tolerance, formula)
      const iExtra = parsed.approvedCadExtras[0];
      assert.equal(iExtra.dimensionOverrides.length, 1);
      const ovr = iExtra.dimensionOverrides[0];
      assert.equal(ovr.slot, 'approved');
      assert.equal(ovr.dimCode, 'PH');
      assert.equal(ovr.displayedValue, 4550);
      assert.equal(ovr.measuredValue, 4600);
      assert.equal(ovr.deltaMm, -50);

      // 5. Verify REVCLOUD capture with enclosed text
      assert.equal(iExtra.revClouds.length, 1);
      assert.equal(iExtra.revClouds[0].enclosedTexts.includes('REVISED PIT DOOR'), true);
      assert.equal(typeof iExtra.revClouds[0].locationLabel, 'string');

      // 6. Verify free-text engineering note captured & title-block boilerplate excluded
      assert.equal(
        iExtra.freeTextNotes.some((n) => n.text.includes('One additional HLI shall be provided')),
        true
      );
      assert.equal(
        iExtra.freeTextNotes.some((n) => n.text.includes('ALL RIGHTS RESERVED')),
        false
      );

      // 7. Verify KDS11/KDS22 block landing inventory
      const inv = iPage.landingEquipmentInventory ?? [];
      assert.equal(inv.find((item) => item.deviceFamily === 'LCS')?.count, 1);
      assert.ok((inv.find((item) => item.deviceFamily === 'HLI')?.count ?? 0) >= 1);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('disambiguates DBG, parses DESCRIPTION OF ITEMS, handles descending floor charts, and returns JSON errors on invalid input', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-extract-edge-'));
    try {
      const mDxf = path.join(workDir, 'M1.dxf');
      const fcDescDxf = path.join(workDir, 'FC_DESC.dxf');

      await execFileAsync(
        pythonExe,
        [
          '-c',
          `
import sys
from pathlib import Path
import ezdxf

work = Path(sys.argv[1])

def make_sheet(w=841.0, h=594.0):
    doc = ezdxf.new("R2010")
    b = doc.blocks.new("Border")
    b.add_lwpolyline([(0, 0), (w, 0), (w, h), (0, h)], close=True)
    msp = doc.modelspace()
    msp.add_blockref("Border", insert=(0, 0))
    return doc, msp

doc_m, msp_m = make_sheet()
msp_m.add_text("DESCRIPTION OF ITEMS", dxfattribs={"height": 5.0}).set_placement((50, 520))
msp_m.add_text("1 Floor Decoration", dxfattribs={"height": 3.5}).set_placement((50, 495))
msp_m.add_text("Granite Black", dxfattribs={"height": 3.5}).set_placement((200, 495))
msp_m.add_text("99 Custom Trim", dxfattribs={"height": 3.5}).set_placement((50, 475))
msp_m.add_text("Hairline Bronze", dxfattribs={"height": 3.5}).set_placement((200, 475))
msp_m.add_text("CAR AND SHAFT PLAN", dxfattribs={"height": 5.0}).set_placement((460, 500))
msp_m.add_text("1850 DBG", dxfattribs={"height": 3.5}).set_placement((480, 420))
msp_m.add_text("1100 DBG", dxfattribs={"height": 3.5}).set_placement((640, 420))
msp_m.add_text("CWT", dxfattribs={"height": 3.5}).set_placement((660, 410))
msp_m.add_text("COP", dxfattribs={"height": 3.5}).set_placement((700, 320))
msp_m.add_line((350, 200), (550, 200))
msp_m.add_line((350, 400), (550, 400))
msp_m.add_line((350, 200), (350, 400))
msp_m.add_line((550, 200), (550, 400))
doc_m.saveas(work / "M1.dxf")

doc_d, msp_d = make_sheet()
msp_d.add_text("Floor NO", dxfattribs={"height": 3.5}).set_placement((150, 500))
msp_d.add_text("Floor Mark", dxfattribs={"height": 3.5}).set_placement((260, 500))
msp_d.add_text("Floor Distance", dxfattribs={"height": 3.5}).set_placement((380, 500))
for idx, (fno, mark, dist) in enumerate([(3, "2", ""), (2, "1", "3200"), (1, "G", "3500")]):
    y = 470 - idx * 25
    msp_d.add_text(str(fno), dxfattribs={"height": 3.5}).set_placement((150, y))
    msp_d.add_text(mark, dxfattribs={"height": 3.5}).set_placement((260, y))
    if dist:
        msp_d.add_text(dist, dxfattribs={"height": 3.5}).set_placement((380, y))
doc_d.saveas(work / "FC_DESC.dxf")
`,
          workDir,
        ],
        { cwd: workDir, windowsHide: true }
      );

      const { parsed } = await runExtractCli(workDir, {
        slSheets: [
          {
            pageNumber: 1,
            sheetCategory: 'CAR_INTERIOR_DRAWING',
            sheetCode: 'S-1',
            subViews: ['CAR_INTERIOR_ITEMS', 'CAR_SHAFT_PLAN'],
            elevatorIds: ['PE01'],
            dxfPath: mDxf,
          },
          {
            pageNumber: 2,
            sheetCategory: 'FLOOR_CHART',
            sheetCode: 'B-9',
            subViews: ['FLOOR_CHART_SCHEDULE'],
            elevatorIds: ['PE01'],
            dxfPath: fcDescDxf,
          },
        ],
        approvedSheets: [],
      });

      const mPage = parsed.slPages[0];
      assert.equal(
        mPage.specParams.find((p) => p.canonicalKey === 'item_1_floor_decoration')?.rawValue,
        'Granite Black'
      );
      assert.equal(
        mPage.specParams.find((p) => p.canonicalKey === 'item_99_custom_trim')?.rawValue,
        'Hairline Bronze'
      );
      assert.equal(
        mPage.specParams.find((p) => p.canonicalKey === 'cop_wall_position')?.rawValue,
        'Right'
      );
      assert.equal(
        mPage.dimensionCallouts.find((d) => d.canonicalKey === 'car_dbg')?.numericValue,
        1850
      );
      assert.equal(
        mPage.dimensionCallouts.find((d) => d.canonicalKey === 'cwt_dbg')?.numericValue,
        1100
      );

      const fc = parsed.slPages[1].floorCharts[0];
      assert.equal(fc.travelSumMm, 6700);
      assert.equal(fc.stops[2].cumulativeLevelMm, 0);
      assert.equal(fc.stops[1].cumulativeLevelMm, 3500);
      assert.equal(fc.stops[0].cumulativeLevelMm, 6700);

      // Verify missing input JSON exits 1 with structured JSON error
      let errRes: { code?: number; stdout?: string } | null = null;
      try {
        await execFileAsync(
          pythonExe,
          [EXTRACT_SCRIPT, '--input', path.join(workDir, 'missing.json')],
          { cwd: workDir, windowsHide: true }
        );
      } catch (err) {
        errRes = err as { code?: number; stdout?: string };
      }
      assert.equal(errRes?.code, 1);
      const errJson = JSON.parse((errRes?.stdout ?? '').trim()) as { ok: boolean; code: string };
      assert.equal(errJson.ok, false);
      assert.equal(errJson.code, 'INVALID_INPUT_JSON');
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });
});
