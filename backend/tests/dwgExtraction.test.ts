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
  verificationNote?: string;
  alternateValues?: string[];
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
  healthWarnings: string[];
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

# Bottom-footnote builder note must NOT wipe out the G-sheet spec table
msp_g.add_text("Note for builders:", dxfattribs={"height": 3.5}).set_placement((117.7, 89.1))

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
# AutoCAD Dimension Text Editor MTEXT alignment wrapper (must be detected)
do2 = msp2.add_linear_dim(base=(2000, 5600), p1=(2000, 5600), p2=(6600, 5600), text="\\\\A1;4550 PH", override={"dimtxt": 80.0})
do2.render()
# Annotated override (must be detected)
do3 = msp2.add_linear_dim(base=(2000, 6600), p1=(2000, 6600), p2=(6600, 6600), text="4550 (MIN)", override={"dimtxt": 80.0})
do3.render()
# Comma thousands + dim code override (must be detected)
do4 = msp2.add_linear_dim(base=(2000, 7600), p1=(2000, 7600), p2=(6600, 7600), text="4,550 PH", override={"dimtxt": 80.0})
do4.render()

# Standalone SH 6775 (valid) and false-friend '30 SH' (rejected by dimBounds)
msp2.add_text("SH 6775", dxfattribs={"height": 100.0}).set_placement((8500, 9000))
msp2.add_text("30 SH", dxfattribs={"height": 100.0}).set_placement((8500, 8400))
# Exploded dimension (loose TEXT)
msp2.add_text("2600 CH", dxfattribs={"height": 100.0}).set_placement((8500, 7800))
# Drawing-number-like code must NOT emit top_floor_datum_e (E guard)
msp2.add_text("T-0009440925-E-2025", dxfattribs={"height": 90.0}).set_placement((1500, 6800))
# Abbreviation definition and code+dim note must NOT leak into freeTextNotes
msp2.add_text("SH - SHAFT HEADROOM", dxfattribs={"height": 90.0}).set_placement((1500, 8800))
msp2.add_text("SH 6775 mm", dxfattribs={"height": 90.0}).set_placement((1500, 8500))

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
      assert.equal(
        gPage.dimensionCallouts.some((d) => d.numericValue === 88888),
        false,
        'Pure G_SHEET must not leak Travel 88888 mm from builder notes into dimensionCallouts'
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
      assert.equal(iExtra.dimensionOverrides.length, 4);
      const ovr = iExtra.dimensionOverrides.find((item) => item.rawText.trim() === '4550 PH');
      assert.ok(ovr, 'Plain 4550 PH override must be detected');
      assert.equal(ovr.slot, 'approved');
      assert.equal(ovr.dimCode, 'PH');
      assert.equal(ovr.displayedValue, 4550);
      assert.equal(ovr.measuredValue, 4600);
      assert.equal(ovr.deltaMm, -50);

      const mtextOvr = iExtra.dimensionOverrides.find((item) => item.rawText.includes('\\A1;'));
      assert.ok(mtextOvr, 'MTEXT \\A1; aligned override must be detected');
      assert.equal(mtextOvr.displayedValue, 4550);
      assert.equal(mtextOvr.dimCode, 'PH');

      const annotatedOvr = iExtra.dimensionOverrides.find((item) => item.rawText.includes('(MIN)'));
      assert.ok(annotatedOvr, 'Annotated override 4550 (MIN) must be detected');
      assert.equal(annotatedOvr.displayedValue, 4550);
      assert.equal(annotatedOvr.dimCode, null);

      const commaOvr = iExtra.dimensionOverrides.find((item) => item.rawText.includes('4,550 PH'));
      assert.ok(commaOvr, 'Comma-thousands override 4,550 PH must be detected');
      assert.equal(commaOvr.displayedValue, 4550);
      assert.equal(commaOvr.dimCode, 'PH');

      // 5. Verify REVCLOUD capture with enclosed text
      assert.equal(iExtra.revClouds.length, 1);
      assert.equal(iExtra.revClouds[0].enclosedTexts.includes('REVISED PIT DOOR'), true);
      assert.equal(typeof iExtra.revClouds[0].locationLabel, 'string');

      // 6. Verify free-text engineering note captured & title-block/abbrev/dim noise excluded
      assert.equal(
        iExtra.freeTextNotes.some((n) => n.text.includes('One additional HLI shall be provided')),
        true
      );
      assert.equal(
        iExtra.freeTextNotes.some((n) => n.text.includes('ALL RIGHTS RESERVED')),
        false
      );
      assert.equal(
        iExtra.freeTextNotes.some((n) => n.text.includes('SHAFT HEADROOM')),
        false,
        'Abbreviation definitions must not leak into freeTextNotes'
      );
      assert.equal(
        iExtra.freeTextNotes.some((n) => n.text.includes('SH 6775 mm')),
        false,
        'Code + numeric dimension notes must not leak into freeTextNotes'
      );

      // 6b. Drawing-number 'E' token must not produce a phantom top_floor_datum_e dimension
      assert.equal(
        iPage.dimensionCallouts.some((d) => d.canonicalKey === 'top_floor_datum_e'),
        false,
        'T-0009440925-E-2025 must not emit top_floor_datum_e'
      );

      // 7. Verify KDS11/KDS22 block landing inventory with exact counts (no HLI SHALL double-count)
      const inv = iPage.landingEquipmentInventory ?? [];
      assert.equal(inv.find((item) => item.deviceFamily === 'LCS')?.count, 1);
      assert.equal(inv.find((item) => item.deviceFamily === 'HLI')?.count, 1);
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
      const mExtra = parsed.slCadExtras[0];
      assert.equal(
        mExtra.freeTextNotes.some((n) => n.text.includes('Floor Decoration')),
        false,
        'DESCRIPTION OF ITEMS rows must be excluded from freeTextNotes'
      );
      assert.equal(
        mExtra.freeTextNotes.some((n) => n.text.includes('Granite Black')),
        false,
        'DESCRIPTION OF ITEMS values must be excluded from freeTextNotes'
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
      let errRes: { code?: number; stdout?: string; stderr?: string } | null = null;
      try {
        await execFileAsync(
          pythonExe,
          [EXTRACT_SCRIPT, '--input', path.join(workDir, 'missing.json')],
          { cwd: workDir, windowsHide: true }
        );
      } catch (err) {
        errRes = err as { code?: number; stdout?: string; stderr?: string };
      }
      assert.equal(errRes?.code, 1);
      const errJson = JSON.parse((errRes?.stdout ?? '').trim()) as { ok: boolean; code: string };
      assert.equal(errJson.ok, false);
      assert.equal(errJson.code, 'INVALID_INPUT_JSON');
      assert.ok(
        (errRes?.stderr ?? '').includes('dwg_extract fatal: INVALID_INPUT_JSON'),
        'Fatal CLI error must emit one redacted stderr diagnostic line'
      );
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('keeps visible G-sheet values over WIPEOUT text, flags side-by-side conflicts, and parses unit boundaries', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-extract-wipeout-'));
    try {
      const gDxf = path.join(workDir, 'G2.dxf');
      await execFileAsync(
        pythonExe,
        [
          '-c',
          `
import sys
from pathlib import Path
import ezdxf

work = Path(sys.argv[1])
doc = ezdxf.new("R2010")
w, h = 841.0, 594.0
b = doc.blocks.new("Border")
b.add_lwpolyline([(0, 0), (w, 0), (w, h), (0, h)], close=True)
msp = doc.modelspace()
msp.add_blockref("Border", insert=(0, 0))
msp.add_text("TECHNICAL SPECIFICATION FOR ELEVATOR", dxfattribs={"height": 6.0}).set_placement((30, 560))
msp.add_text("Equipment number", dxfattribs={"height": 3.5}).set_placement((30, 520))
msp.add_text("PE01", dxfattribs={"height": 3.5}).set_placement((160, 520))
msp.add_text("PE02", dxfattribs={"height": 3.5}).set_placement((250, 520))

msp.add_text("Safety code", dxfattribs={"height": 3.5}).set_placement((30, 506))
msp.add_text("EN81-20", dxfattribs={"height": 3.5}).set_placement((160, 506))
msp.add_text("EN81-20", dxfattribs={"height": 3.5}).set_placement((250, 506))

msp.add_text("Kone product type", dxfattribs={"height": 3.5}).set_placement((30, 492))
msp.add_text("MonoSpace 700", dxfattribs={"height": 3.5}).set_placement((160, 492))
msp.add_text("MonoSpace 700", dxfattribs={"height": 3.5}).set_placement((250, 492))

# Rated load: PE01 has stale WIPEOUT-occluded 1000 kg under visible 1600 kg.
# PE02 has side-by-side 1000 kg / 1250 kg in the same cell.
msp.add_text("Rated load", dxfattribs={"height": 3.5}).set_placement((30, 478))
msp.add_text("1000 kg", dxfattribs={"height": 3.5}).set_placement((160, 478))
msp.add_wipeout([(155, 472), (205, 472), (205, 485), (155, 485)])
msp.add_text("1600 kg", dxfattribs={"height": 3.5}).set_placement((160, 478))
msp.add_text("1000 kg", dxfattribs={"height": 3.5}).set_placement((250, 478))
msp.add_text("1250 kg", dxfattribs={"height": 3.5}).set_placement((262, 478))

msp.add_text("Travel", dxfattribs={"height": 3.5}).set_placement((30, 464))
msp.add_text("30000 max", dxfattribs={"height": 3.5}).set_placement((160, 464))
msp.add_text("33000 mm", dxfattribs={"height": 3.5}).set_placement((250, 464))

msp.add_text("Door width", dxfattribs={"height": 3.5}).set_placement((30, 450))
msp.add_text("900 mm", dxfattribs={"height": 3.5}).set_placement((160, 450))
msp.add_text("1100 mm", dxfattribs={"height": 3.5}).set_placement((250, 450))

# Bottom footnote must not bound the G-sheet table.
msp.add_text("Note for builders:", dxfattribs={"height": 3.5}).set_placement((117.7, 89.1))
doc.saveas(work / "G2.dxf")
`,
          workDir,
        ],
        { cwd: workDir, windowsHide: true }
      );

      const { parsed } = await runExtractCli(workDir, {
        slSheets: [
          {
            pageNumber: 1,
            sheetCategory: 'G_SHEET',
            sheetCode: 'G-2',
            subViews: ['TECH_SPEC_TABLE'],
            elevatorIds: ['PE01', 'PE02'],
            dxfPath: gDxf,
          },
        ],
        approvedSheets: [],
      });

      const gPage = parsed.slPages[0];
      const pe01Load = gPage.specParams.find(
        (p) => p.canonicalKey === 'rated_load' && p.elevatorScope.includes('PE01')
      );
      assert.equal(pe01Load?.rawValue, '1600 kg');
      assert.equal(pe01Load?.numericValue, 1600);
      assert.equal(pe01Load?.unit, 'kg');
      assert.equal(pe01Load?.verificationStatus, 'NEEDS_VERIFICATION');
      assert.ok(pe01Load?.alternateValues?.includes('1000 kg'));
      assert.ok(pe01Load?.verificationNote?.includes('WIPEOUT'));

      const pe02Load = gPage.specParams.find(
        (p) => p.canonicalKey === 'rated_load' && p.elevatorScope.includes('PE02')
      );
      assert.equal(pe02Load?.verificationStatus, 'NEEDS_VERIFICATION');
      assert.equal(pe02Load?.rawValue, '1000 kg');
      assert.ok(pe02Load?.alternateValues?.includes('1250 kg'));

      const pe01Travel = gPage.specParams.find(
        (p) => p.canonicalKey === 'travel' && p.elevatorScope.includes('PE01')
      );
      assert.equal(pe01Travel?.numericValue, 30000);
      assert.equal(pe01Travel?.unit, null, '"30000 max" must not be parsed as 30000 m');

      const pe02Travel = gPage.specParams.find(
        (p) => p.canonicalKey === 'travel' && p.elevatorScope.includes('PE02')
      );
      assert.equal(pe02Travel?.numericValue, 33000);
      assert.equal(pe02Travel?.unit, 'mm');

      const { stdout: unitOut } = await execFileAsync(
        pythonExe,
        [
          '-c',
          `
import json, sys
sys.path.insert(0, sys.argv[1])
from dwg.extractors import _parse_num_unit
print(json.dumps({
    "max": _parse_num_unit("30000 max"),
    "spaceThousands": _parse_num_unit("1 600 kg"),
}))
`,
          PYTHON_DIR,
        ],
        { cwd: workDir, windowsHide: true }
      );
      const unitParsed = JSON.parse(unitOut.trim()) as {
        max: [number, string | null];
        spaceThousands: [number, string];
      };
      assert.deepEqual(unitParsed.max, [30000, null], '"30000 max" must not parse a bogus "m" unit');
      assert.deepEqual(unitParsed.spaceThousands, [1600, 'kg']);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('keeps Floor Chart top rows on A-only charts with Floor Mark C and isolates multi-strip LANDING NO columns', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-extract-fc-'));
    try {
      const aOnlyDxf = path.join(workDir, 'FC_A.dxf');
      const multiDxf = path.join(workDir, 'FC_MULTI.dxf');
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

# A-only chart whose top data row has Floor Mark "C" only 20mm below the header.
doc_a, msp_a = make_sheet()
msp_a.add_text("FLOOR CHART PE01", dxfattribs={"height": 6.0}).set_placement((260, 560))
msp_a.add_text("Floor NO", dxfattribs={"height": 3.5}).set_placement((220, 520))
msp_a.add_text("Service Floor A", dxfattribs={"height": 3.0}).set_placement((290, 520))
msp_a.add_text("Floor Mark", dxfattribs={"height": 3.5}).set_placement((460, 520))
msp_a.add_text("Floor Distance", dxfattribs={"height": 3.5}).set_placement((550, 520))
for idx, (fno, mark) in enumerate([(1, "C"), (2, "1"), (3, "2"), (4, "3")]):
    y = 500.0 - idx * 14.0
    msp_a.add_text(str(fno), dxfattribs={"height": 3.5}).set_placement((220, y))
    msp_a.add_text("X" if idx == 0 else "M", dxfattribs={"height": 3.5}).set_placement((290, y))
    msp_a.add_text(mark, dxfattribs={"height": 3.5}).set_placement((460, y))
    if idx < 3:
        msp_a.add_text("3000", dxfattribs={"height": 3.5}).set_placement((550, y))
doc_a.saveas(work / "FC_A.dxf")

# Two side-by-side strips; strip 2's LANDING NO sits between strip 1 and strip 2 Floor NO.
doc_m, msp_m = make_sheet(1200.0, 594.0)
msp_m.add_text("FLOOR CHART PE01", dxfattribs={"height": 6.0}).set_placement((500, 560))
for x, txt in [(80, "LANDING NO"), (150, "Floor NO"), (300, "Floor Mark"), (420, "Floor Distance")]:
    msp_m.add_text(txt, dxfattribs={"height": 3.5}).set_placement((x, 520))
for x, txt in [(500, "LANDING NO"), (580, "Floor NO"), (700, "Floor Mark"), (820, "Floor Distance")]:
    msp_m.add_text(txt, dxfattribs={"height": 3.5}).set_placement((x, 520))
for idx, (y, fn, mark) in enumerate([(490.0, "1", "G"), (468.0, "2", "1"), (446.0, "3", "2")]):
    msp_m.add_text(str(900 + idx), dxfattribs={"height": 3.5}).set_placement((80, y))
    msp_m.add_text(fn, dxfattribs={"height": 3.5}).set_placement((150, y))
    msp_m.add_text(mark, dxfattribs={"height": 3.5}).set_placement((300, y))
    if idx > 0:
        msp_m.add_text("3000", dxfattribs={"height": 3.5}).set_placement((420, y))
    msp_m.add_text(str(960 + idx), dxfattribs={"height": 3.5}).set_placement((500, y))
    msp_m.add_text(fn, dxfattribs={"height": 3.5}).set_placement((580, y))
    msp_m.add_text(mark, dxfattribs={"height": 3.5}).set_placement((700, y))
    if idx > 0:
        msp_m.add_text("3500", dxfattribs={"height": 3.5}).set_placement((820, y))
doc_m.saveas(work / "FC_MULTI.dxf")
`,
          workDir,
        ],
        { cwd: workDir, windowsHide: true }
      );

      const { parsed } = await runExtractCli(workDir, {
        slSheets: [
          {
            pageNumber: 1,
            sheetCategory: 'FLOOR_CHART',
            sheetCode: 'B-10',
            subViews: ['FLOOR_CHART_SCHEDULE'],
            elevatorIds: ['PE01'],
            dxfPath: aOnlyDxf,
          },
          {
            pageNumber: 2,
            sheetCategory: 'FLOOR_CHART',
            sheetCode: 'B-11',
            subViews: ['FLOOR_CHART_SCHEDULE'],
            elevatorIds: ['PE01'],
            dxfPath: multiDxf,
          },
        ],
        approvedSheets: [],
      });

      const fcA = parsed.slPages[0].floorCharts[0];
      assert.ok(fcA);
      assert.equal(fcA.totalRows, 4);
      assert.equal(fcA.hasSideAColumn, true);
      assert.equal(fcA.hasSideCColumn, false);
      assert.equal(fcA.stops[0].floorNo, 1);
      assert.equal(fcA.stops[0].floorMark, 'C');
      assert.equal(fcA.stops[0].serviceSideA, 'X');
      assert.equal(fcA.stops[0].serviceSideC, null);
      assert.equal(fcA.travelSumMm, 9000);

      const multi = parsed.slPages[1].floorCharts;
      assert.equal(multi.length, 2);
      assert.equal(multi[0].totalRows, 3);
      assert.equal(multi[0].travelSumMm, 6000);
      assert.equal(multi[0].stops[0].floorNo, 1);
      assert.equal(multi[0].stops[0].floorDistanceMm, null);
      assert.equal(
        multi[0].stops.some((s) => s.floorDistanceMm === 960),
        false,
        "Strip 2's LANDING NO must not bleed into Strip 1"
      );
      assert.equal(multi[1].totalRows, 3);
      assert.equal(multi[1].travelSumMm, 7000);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('computes local car-plan COP Position as Right/VERIFIED on multi-view sheets', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-extract-cop-'));
    try {
      const copDxf = path.join(workDir, 'M2.dxf');
      await execFileAsync(
        pythonExe,
        [
          '-c',
          `
import sys
from pathlib import Path
import ezdxf

work = Path(sys.argv[1])
doc = ezdxf.new("R2010")
w, h = 841.0, 594.0
b = doc.blocks.new("Border")
b.add_lwpolyline([(0, 0), (w, 0), (w, h), (0, h)], close=True)
msp = doc.modelspace()
msp.add_blockref("Border", insert=(0, 0))

# Car plan on the left (nx ~ 0.10..0.35), with COP near the right car wall.
msp.add_text("CAR AND SHAFT PLAN", dxfattribs={"height": 4.0}).set_placement((100, 450))
msp.add_line((84, 200), (294, 200))
msp.add_line((84, 400), (294, 400))
msp.add_line((84, 200), (84, 400))
msp.add_line((294, 200), (294, 400))
msp.add_text("COP", dxfattribs={"height": 3.5}).set_placement((290, 300))

# Tall section view and title block on the right bias a whole-sheet average far right.
msp.add_text("LIFT SECTION VIEW", dxfattribs={"height": 4.0}).set_placement((520, 500))
for offset in [0, 60, 120, 180, 240]:
    x = 500 + offset
    msp.add_line((x, 120), (x, 420))
for offset in [0, 80, 160, 240]:
    y = 120 + offset
    msp.add_line((500, y), (760, y))
for offset in [0, 40]:
    msp.add_line((760 + offset, 50), (760 + offset, 150))
    msp.add_line((700, 50 + offset), (820, 50 + offset))
doc.saveas(work / "M2.dxf")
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
            sheetCode: 'M-2',
            subViews: ['CAR_INTERIOR_ITEMS', 'CAR_SHAFT_PLAN'],
            elevatorIds: ['PE01'],
            dxfPath: copDxf,
          },
        ],
        approvedSheets: [],
      });

      const cop = parsed.slPages[0].specParams.find(
        (p) => p.canonicalKey === 'cop_wall_position'
      );
      assert.ok(cop, 'COP Position must be extracted');
      assert.equal(cop.rawValue, 'Right');
      assert.equal(cop.verificationStatus, 'VERIFIED');
      assert.equal(cop.verificationNote, undefined);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('isolates a corrupt sibling DXF so healthy sheets still extract cleanly', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-extract-corrupt-'));
    try {
      const healthyDxf = path.join(workDir, 'healthy.dxf');
      const corruptDxf = path.join(workDir, 'corrupt.dxf');
      await execFileAsync(
        pythonExe,
        [
          '-c',
          `
import sys
from pathlib import Path
import ezdxf

doc = ezdxf.new("R2010")
w, h = 841.0, 594.0
b = doc.blocks.new("Border")
b.add_lwpolyline([(0, 0), (w, 0), (w, h), (0, h)], close=True)
msp = doc.modelspace()
msp.add_blockref("Border", insert=(0, 0))
msp.add_text("SH 6775", dxfattribs={"height": 3.5}).set_placement((420, 500))
doc.saveas(sys.argv[1])
`,
          healthyDxf,
        ],
        { cwd: workDir, windowsHide: true }
      );
      await fs.writeFile(corruptDxf, 'this is not a valid DXF file', 'utf8');

      const { parsed } = await runExtractCli(workDir, {
        slSheets: [
          {
            pageNumber: 1,
            sheetCategory: 'I_SHEET',
            sheetCode: 'I-1',
            subViews: ['LIFT_SECTION_VIEW'],
            elevatorIds: ['PE01'],
            dxfPath: healthyDxf,
          },
          {
            pageNumber: 2,
            sheetCategory: 'I_SHEET',
            sheetCode: 'I-2',
            subViews: ['LIFT_SECTION_VIEW'],
            elevatorIds: ['PE01'],
            dxfPath: corruptDxf,
          },
        ],
        approvedSheets: [],
      });

      assert.equal(parsed.ok, true);
      assert.equal(parsed.slPages.length, 2);
      const healthyPage = parsed.slPages.find((p) => p.pageNumber === 1);
      assert.ok(healthyPage);
      assert.equal(
        healthyPage.dimensionCallouts.find((d) => d.canonicalKey === 'shaft_headroom_sh')?.numericValue,
        6775
      );
      const failedPage = parsed.slPages.find((p) => p.pageNumber === 2);
      assert.ok(failedPage);
      assert.equal(
        failedPage.warnings.some((warning) => warning.includes('DXF extraction failed:')),
        true
      );
      assert.equal(failedPage.specParams.length, 0);
      const failedExtra = parsed.slCadExtras.find((extra) => extra.pageNumber === 2);
      assert.equal(failedExtra?.healthStatus, 'EXPLODED_OR_RASTER_UNREADABLE');
      assert.equal(
        failedExtra?.healthWarnings.some((warning) => warning.includes('DXF extraction failed:')),
        true
      );
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('guards _parse_num_unit backtracking, braced MTEXT overrides, INSUNITS=5 mm delta, wide Floor Distance, far COP, and dense clustering speed', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-ext-rev-'));
    try {
      const pyScript = `
import json, sys, time
from pathlib import Path
import ezdxf
sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})
from dwg.flattener import DwgDimensionAtom, DwgLineSeg, DwgTextAtom, FlattenedDwgSheet, flatten_dxf_sheet
from dwg.extractors import _local_car_plan_cluster, _parse_num_unit, extract_dwg_floor_charts, extract_dwg_msl_and_landing
from dwg.cad_signals import detect_dimension_overrides

work = Path(sys.argv[1])

# 1. _parse_num_unit backtracking checks
num_cases = {
    "1600x1400": _parse_num_unit("1600x1400"),
    "900x2100": _parse_num_unit("900x2100"),
    "24persons": _parse_num_unit("24persons"),
    "2500mmx2000mm": _parse_num_unit("2500mmx2000mm"),
    "30000 max": _parse_num_unit("30000 max"),
    "1 600 kg": _parse_num_unit("1 600 kg"),
}

# 2. Braced MTEXT overrides + INSUNITS=5 mm override not scaled 10x
fake_sheet = FlattenedDwgSheet(
    dxf_path="syn.dxf",
    dwg_version="AC1032",
    insunits=5,
    layout_names=[],
    frame_bbox=(0.0, 0.0, 841.0, 594.0),
    frame_source="BLOCK:Border",
    text_atoms=[],
    paper_space_texts=[],
    lines=[],
    dimensions=[
        DwgDimensionAtom(raw_text="{" + chr(92) + "A1;4550 (MIN)}", display_text="", measured_value=4600.0, nx=0.2, ny=0.2, layer="0", block_path=""),
        DwgDimensionAtom(raw_text="{" + chr(92) + "H1.0x;" + chr(92) + "C1;4550}", display_text="", measured_value=4600.0, nx=0.3, ny=0.2, layer="0", block_path=""),
        DwgDimensionAtom(raw_text="1400", display_text="1400", measured_value=1500.0, nx=0.4, ny=0.2, layer="0", block_path=""),
    ],
    insert_blocks=[],
    revclouds=[],
    off_sheet_entity_count=0,
    raster_underlay_count=0,
    unresolved_xrefs=[],
    health_status="HEALTHY",
    health_warnings=[],
)
ovrs = detect_dimension_overrides(fake_sheet, "approved", 1, "I-1")

# 3. Wide single-strip Floor Chart preserving right-aligned Floor Distance at dist_hdr.nx + 0.05
doc_fc = ezdxf.new("R2010")
w, h = 841.0, 594.0
b = doc_fc.blocks.new("Border")
b.add_lwpolyline([(0, 0), (w, 0), (w, h), (0, h)], close=True)
msp = doc_fc.modelspace()
msp.add_blockref("Border", insert=(0, 0))
def put(txt, nx, ny):
    msp.add_text(txt, dxfattribs={"height": 2.5}).set_placement((nx * w, (1.0 - ny) * h))
put("Floor NO", 0.15, 0.20)
put("A", 0.22, 0.20)
put("Floor Mark", 0.28, 0.20)
put("Floor Distance", 0.36, 0.20)
put("2", 0.15, 0.26)
put("X", 0.22, 0.26)
put("1", 0.28, 0.26)
put("1", 0.15, 0.31)
put("M", 0.22, 0.31)
put("G", 0.28, 0.31)
put("3500", 0.41, 0.31)
p_fc = work / "wide_fc.dxf"
doc_fc.saveas(p_fc)
fcs = extract_dwg_floor_charts(flatten_dxf_sheet(p_fc), 1, ["PE01"], sheet_category="FLOOR_CHART", sub_views=["FLOOR_CHART_SCHEDULE"])

# 4. Far-outside COP (0.35 away from cluster) must be NEEDS_VERIFICATION
far_sheet = FlattenedDwgSheet(
    dxf_path="far.dxf",
    dwg_version="AC1032",
    insunits=4,
    layout_names=[],
    frame_bbox=(0.0, 0.0, 841.0, 594.0),
    frame_source="BLOCK:Border",
    text_atoms=[
        DwgTextAtom("COP", "COP", "TEXT", 450, 300, 0.50, 0.50, 0.005, 0.0, "0", "", True, False, None),
    ],
    paper_space_texts=[],
    lines=[
        DwgLineSeg(0.10, 0.40, 0.20, 0.40, "0"),
        DwgLineSeg(0.20, 0.40, 0.20, 0.60, "0"),
        DwgLineSeg(0.20, 0.60, 0.10, 0.60, "0"),
        DwgLineSeg(0.10, 0.60, 0.10, 0.40, "0"),
    ],
    dimensions=[],
    insert_blocks=[],
    revclouds=[],
    off_sheet_entity_count=0,
    raster_underlay_count=0,
    unresolved_xrefs=[],
    health_status="HEALTHY",
    health_warnings=[],
)
far_params, _ = extract_dwg_msl_and_landing(far_sheet, 1, ["PE01"], sheet_category="COP_DRAWING", sub_views=["COP_PANEL_VIEW"])
cop_param = next((p for p in far_params if p.get("canonicalKey") == "cop_wall_position"), None)

# 5. Dense 5,000-line cluster timing (< 4000ms under parallel load; idle ~392ms)
dense_lines = [
    DwgLineSeg(0.10 + (i % 100) * 0.007, 0.10 + (i // 100) * 0.015, 0.105 + (i % 100) * 0.007, 0.10 + (i // 100) * 0.015, "0")
    for i in range(5000)
]
dense_sheet = FlattenedDwgSheet(
    dxf_path="dense.dxf", dwg_version="AC1032", insunits=4, layout_names=[],
    frame_bbox=(0.0, 0.0, 841.0, 594.0), frame_source="BLOCK:Border",
    text_atoms=[], paper_space_texts=[], lines=dense_lines, dimensions=[],
    insert_blocks=[], revclouds=[], off_sheet_entity_count=0, raster_underlay_count=0,
    unresolved_xrefs=[], health_status="HEALTHY", health_warnings=[],
)
t0 = time.perf_counter()
_local_car_plan_cluster(dense_sheet, 0.45, 0.45)
cluster_ms = round((time.perf_counter() - t0) * 1000.0, 1)

print(json.dumps({
    "numCases": {k: [v[0], v[1]] for k, v in num_cases.items()},
    "ovrs": [{"raw": o["rawText"], "disp": o["displayedValue"], "meas": o["measuredValue"], "delta": o["deltaMm"]} for o in ovrs],
    "travelSumMm": fcs[0]["travelSumMm"] if fcs else None,
    "copVerif": cop_param["verificationStatus"] if cop_param else None,
    "clusterMs": cluster_ms,
}))
`;
      const { stdout } = await execFileAsync(pythonExe, ['-c', pyScript, workDir], {
        cwd: PYTHON_DIR,
        env: { ...process.env, PYTHONUNBUFFERED: '1' },
        windowsHide: true,
      });
      const res = JSON.parse(String(stdout).trim()) as {
        numCases: Record<string, [number | null, string | null]>;
        ovrs: Array<{ raw: string; disp: number; meas: number; delta: number }>;
        travelSumMm: number | null;
        copVerif: string | null;
        clusterMs: number;
      };
      assert.deepEqual(res.numCases['1600x1400'], [1600, null]);
      assert.deepEqual(res.numCases['900x2100'], [900, null]);
      assert.deepEqual(res.numCases['24persons'], [24, null]);
      assert.deepEqual(res.numCases['2500mmx2000mm'], [2500, null]);
      assert.deepEqual(res.numCases['30000 max'], [30000, null]);
      assert.deepEqual(res.numCases['1 600 kg'], [1600, 'kg']);
      assert.equal(res.ovrs.length, 3);
      assert.equal(res.ovrs[0]?.disp, 4550);
      assert.equal(res.ovrs[1]?.disp, 4550);
      assert.equal(res.ovrs[2]?.meas, 1500);
      assert.equal(res.ovrs[2]?.delta, -100);
      assert.equal(res.travelSumMm, 3500);
      assert.equal(res.copVerif, 'NEEDS_VERIFICATION');
      assert.ok(res.clusterMs < 4000, `Expected < 4000ms under parallel load, got ${res.clusterMs}ms`);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('covers FIX-02 tight excluded_rects, multi-col G-sheet fallback, \\pxqc;/\\L overrides, COP:/HLI notes, stacked FC row 1, landing negations, and MonoSpace 5000E', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-extract-fix02-'));
    try {
      const gAmbDxf = path.join(workDir, 'G_AMB.dxf');
      const fcTightDxf = path.join(workDir, 'FC_TIGHT.dxf');
      const iSigDxf = path.join(workDir, 'I_SIG.dxf');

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

# 1. Multi-column G-sheet (2 SAP/unparseable columns across 3 lifts), right-side stop-keyword note, notes below & right
doc_g, mg = make_sheet()
mg.add_text("TECHNICAL SPECIFICATION FOR ELEVATOR", dxfattribs={"height": 6.0}).set_placement((30, 560))
mg.add_text("Equipment number", dxfattribs={"height": 3.5}).set_placement((30, 520))
mg.add_text("46296785", dxfattribs={"height": 3.5}).set_placement((160, 520))
mg.add_text("46296786", dxfattribs={"height": 3.5}).set_placement((250, 520))
mg.add_text("Rated load", dxfattribs={"height": 3.5}).set_placement((30, 500))
mg.add_text("1000 kg", dxfattribs={"height": 3.5}).set_placement((160, 500))
mg.add_text("1600 kg", dxfattribs={"height": 3.5}).set_placement((250, 500))
mg.add_text("Door width", dxfattribs={"height": 3.5}).set_placement((30, 480))
mg.add_text("900 mm", dxfattribs={"height": 3.5}).set_placement((160, 480))
mg.add_text("1100 mm", dxfattribs={"height": 3.5}).set_placement((250, 480))
# Right-side note with "Power supply" must NOT truncate Door width row
mg.add_text("Power supply 400V by customer", dxfattribs={"height": 3.5}).set_placement((550, 510))
# Note below table without builder/EN81-20 headers must survive in freeTextNotes
mg.add_text("Verify shaft plumbness prior to install", dxfattribs={"height": 3.5}).set_placement((40, 350))
doc_g.saveas(work / "G_AMB.dxf")

# 2. Stacked Floor Chart header within 0.003 of Row 1 + note below bottommost stop
doc_fc, mfc = make_sheet()
mfc.add_text("FLOOR CHART PE01", dxfattribs={"height": 6.0}).set_placement((200, 560))
mfc.add_text("Floor NO", dxfattribs={"height": 3.5}).set_placement((180, 500))
mfc.add_text("Floor Mark", dxfattribs={"height": 3.5}).set_placement((300, 500))
mfc.add_text("Floor Distance", dxfattribs={"height": 3.5}).set_placement((420, 500))
# Place Row 1 at ny gap ~0.0035 (< old 0.004 hdr_bottom_y pad -> ~2.1mm below header)
mfc.add_text("1", dxfattribs={"height": 3.0}).set_placement((180, 497.9))
mfc.add_text("G", dxfattribs={"height": 3.0}).set_placement((300, 497.9))
mfc.add_text("3000", dxfattribs={"height": 3.0}).set_placement((420, 497.9))
mfc.add_text("2", dxfattribs={"height": 3.0}).set_placement((180, 475))
mfc.add_text("1", dxfattribs={"height": 3.0}).set_placement((300, 475))
mfc.add_text("3200", dxfattribs={"height": 3.0}).set_placement((420, 475))
mfc.add_text("3", dxfattribs={"height": 3.0}).set_placement((180, 452))
mfc.add_text("2", dxfattribs={"height": 3.0}).set_placement((300, 452))
mfc.add_text("TOTAL 6200", dxfattribs={"height": 3.0}).set_placement((180, 429))
# Engineering note below chart must appear in freeTextNotes
mfc.add_text("Coordinate lobby signage at Level G", dxfattribs={"height": 3.5}).set_placement((180, 300))
doc_fc.saveas(work / "FC_TIGHT.dxf")

# 3. I-sheet with \\pxqc;4550 & \\L4550\\l overrides, COP:/HLI notes, landing negations, MonoSpace 5000E
doc_i, mi = make_sheet(16820.0, 11880.0)
mi.add_text("LIFT SECTION VIEW", dxfattribs={"height": 120.0}).set_placement((7000, 10000))
d1 = mi.add_linear_dim(base=(2000, 2000), p1=(2000, 2000), p2=(6600, 2000), text=r"\\pxqc;4550", override={"dimtxt": 80.0})
d1.render()
d2 = mi.add_linear_dim(base=(2000, 3500), p1=(2000, 3500), p2=(6600, 3500), text=r"\\L4550\\l", override={"dimtxt": 80.0})
d2.render()
mi.add_text("COP: Provide Braille buttons", dxfattribs={"height": 90.0}).set_placement((1500, 9000))
mi.add_text("HLI - Add voice annunciator", dxfattribs={"height": 90.0}).set_placement((1500, 8600))
mi.add_text("VIEW FOR LOP AND HLI", dxfattribs={"height": 90.0}).set_placement((1500, 8200))
mi.add_text("WITHOUT HLI", dxfattribs={"height": 90.0}).set_placement((1500, 7800))
mi.add_text("DELETE LCS", dxfattribs={"height": 90.0}).set_placement((1500, 7400))
mi.add_text("MonoSpace 5000E", dxfattribs={"height": 90.0}).set_placement((1500, 7000))
mi.add_text("3200 mm E", dxfattribs={"height": 90.0}).set_placement((1500, 6600))
doc_i.saveas(work / "I_SIG.dxf")
`,
          workDir,
        ],
        { cwd: workDir, windowsHide: true }
      );

      const { parsed } = await runExtractCli(workDir, {
        slSheets: [
          {
            pageNumber: 1,
            sheetCategory: 'G_SHEET',
            sheetCode: 'G-1',
            subViews: ['TECH_SPEC_TABLE'],
            elevatorIds: ['PE01', 'PE02', 'PE03'],
            dxfPath: gAmbDxf,
          },
          {
            pageNumber: 2,
            sheetCategory: 'FLOOR_CHART',
            sheetCode: 'B-8',
            subViews: ['FLOOR_CHART_SCHEDULE'],
            elevatorIds: ['PE01'],
            dxfPath: fcTightDxf,
          },
          {
            pageNumber: 3,
            sheetCategory: 'I_SHEET',
            sheetCode: 'I-1',
            subViews: ['LIFT_SECTION_VIEW'],
            elevatorIds: ['PE01'],
            dxfPath: iSigDxf,
          },
        ],
        approvedSheets: [],
      });

      // G-sheet checks
      const gPage = parsed.slPages[0];
      const gExtra = parsed.slCadExtras[0];
      const loads = gPage.specParams.filter((p) => p.canonicalKey === 'rated_load');
      assert.equal(loads.length, 2, 'Both ambiguous G-sheet columns must be retained');
      assert.ok(loads.every((p) => p.verificationStatus === 'NEEDS_VERIFICATION'));
      assert.equal(
        gPage.specParams.filter((p) => p.canonicalKey === 'door_width').length,
        2,
        'Right-side Power supply note must not truncate Door width row'
      );
      assert.equal(
        gExtra.freeTextNotes.some((n) => n.text.includes('Power supply 400V by customer')),
        true
      );
      assert.equal(
        gExtra.freeTextNotes.some((n) => n.text.includes('Verify shaft plumbness prior to install')),
        true
      );

      // Floor chart checks
      const fcPage = parsed.slPages[1];
      const fcExtra = parsed.slCadExtras[1];
      const fc = fcPage.floorCharts[0];
      assert.ok(fc);
      assert.equal(fc.stops[0]?.floorNo, 1, 'Row 1 within 0.0035 of header must be retained');
      assert.equal(fc.totalRows, 3);
      assert.equal(
        fcExtra.freeTextNotes.some((n) => n.text.includes('Coordinate lobby signage at Level G')),
        true
      );

      // I-sheet checks
      const iPage = parsed.approvedPages[0] ?? parsed.slPages[2];
      const iExtra = parsed.slCadExtras[2];
      assert.equal(iExtra.dimensionOverrides.length, 2, 'Both \\pxqc;4550 and \\L4550\\l overrides must be detected');
      assert.ok(iExtra.dimensionOverrides.every((o) => o.displayedValue === 4550));
      assert.equal(
        iExtra.freeTextNotes.some((n) => n.text.includes('COP: Provide Braille buttons')),
        true
      );
      assert.equal(
        iExtra.freeTextNotes.some((n) => n.text.includes('HLI - Add voice annunciator')),
        true
      );
      assert.equal(
        (iPage.landingEquipmentInventory ?? []).length,
        0,
        'VIEW FOR LOP AND HLI / WITHOUT HLI / DELETE LCS must not increment landingEquipmentInventory'
      );
      const eDims = iPage.dimensionCallouts.filter((d) => d.canonicalKey === 'top_floor_datum_e');
      assert.deepEqual(eDims.map((d) => d.numericValue), [3200]);

      // Verify dwg_extract.py redacts fatal error path
      const fakePath = path.join(workDir, 'nonexistent_secret_dir', 'payload.json');
      let errOut = '';
      try {
        await execFileAsync(pythonExe, [EXTRACT_SCRIPT, '--input', fakePath], {
          cwd: workDir,
          windowsHide: true,
        });
      } catch (err) {
        errOut = String((err as { stdout?: string }).stdout ?? '');
      }
      assert.equal(errOut.includes('nonexistent_secret_dir'), false);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('filters 3,000 atoms with precomputed legend_zones identically to reference check in under 100 ms', async () => {
    const pyScript = `
import json, sys, time
sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})
from dwg.flattener import DwgTextAtom
import dwg.extractors as ex

atoms = []
for i in range(3000):
    if i in (100, 1500):
        txt = "LEGEND"
    elif i % 25 == 0:
        txt = "THIS IS A VERY LONG NOTE LINE THAT EXCEEDS FORTY EIGHT CHARACTERS EASILY"
    else:
        txt = f"DIM {1000 + i}"
    nx = (i % 60) / 60.0
    ny = (i // 60) / 50.0
    atoms.append(
        DwgTextAtom(
            text=txt,
            raw_text=txt,
            source="TEXT",
            x=nx * 1000.0,
            y=(1.0 - ny) * 700.0,
            nx=nx,
            ny=ny,
            height_norm=0.01,
            rotation_deg=0.0,
            layer="0",
            block_path="",
            in_frame=True,
            occluded_by_wipeout=False,
        )
    )

# Reference unoptimized check
ref = [ex._is_legend_or_note_atom(a, atoms) for a in atoms]

# Precomputed O(N) path
t0 = time.perf_counter()
zones = ex._compute_legend_zones(atoms)
fast = [ex._is_legend_or_note_atom(a, atoms, zones) for a in atoms]
elapsed_ms = (time.perf_counter() - t0) * 1000.0

print(json.dumps({
    "identical": ref == fast,
    "filteredCount": sum(1 for x in fast if x),
    "elapsedMs": round(elapsed_ms, 2),
}))
`;
    const { stdout } = await execFileAsync(pythonExe, ['-c', pyScript], {
      cwd: PYTHON_DIR,
      env: { ...process.env, PYTHONUNBUFFERED: '1' },
      windowsHide: true,
    });
    const res = JSON.parse(String(stdout).trim()) as {
      identical: boolean;
      filteredCount: number;
      elapsedMs: number;
    };
    assert.equal(res.identical, true);
    assert.ok(res.filteredCount > 100);
    assert.ok(res.elapsedMs < 100, `Expected < 100 ms, got ${res.elapsedMs} ms`);
  });

  it('detects manual dimension overrides with stacked tolerances while ignoring <> and tolerance-only dims', async () => {
    const pyScript = `
import json, sys
sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})
from dwg.flattener import DwgDimensionAtom, FlattenedDwgSheet
from dwg.cad_signals import detect_dimension_overrides

sheet = FlattenedDwgSheet(
    dxf_path="sample.dxf",
    dwg_version="AC1024",
    insunits=4,
    layout_names=[],
    frame_bbox=(0.0, 0.0, 1000.0, 700.0),
    frame_source="BLOCK:Border",
    text_atoms=[],
    paper_space_texts=[],
    lines=[],
    dimensions=[
        DwgDimensionAtom(raw_text="2500\\\\S+10^-0;", display_text="2500 +10^-0", measured_value=2100.0, nx=0.2, ny=0.2, layer="DIM", block_path=""),
        DwgDimensionAtom(raw_text="<>\\\\S+10^-0;", display_text="2100 +10^-0", measured_value=2100.0, nx=0.3, ny=0.3, layer="DIM", block_path=""),
        DwgDimensionAtom(raw_text="\\\\A1; {\\\\H1.0x;\\\\S+40^ -0;}", display_text="+40 -0", measured_value=2100.0, nx=0.4, ny=0.4, layer="DIM", block_path=""),
    ],
    insert_blocks=[],
    revclouds=[],
    off_sheet_entity_count=0,
    raster_underlay_count=0,
    unresolved_xrefs=[],
    health_status="HEALTHY",
    health_warnings=[],
)

overrides = detect_dimension_overrides(sheet, "approved", 1, "I-1")
print(json.dumps(overrides))
`;
    const { stdout } = await execFileAsync(pythonExe, ['-c', pyScript], {
      cwd: PYTHON_DIR,
      env: { ...process.env, PYTHONUNBUFFERED: '1' },
      windowsHide: true,
    });
    const overrides = JSON.parse(String(stdout).trim()) as Array<{
      rawText: string;
      displayedValue: number;
      measuredValue: number;
      deltaMm: number;
    }>;
    assert.equal(overrides.length, 1);
    assert.equal(overrides[0].displayedValue, 2500);
    assert.equal(overrides[0].measuredValue, 2100);
    assert.equal(overrides[0].deltaMm, 400);
  });

  it('splits 950 DBG near 1500 BB into car_dbg/cwt_dbg and canonicalizes single-column G-sheet scope', async () => {
    const pyScript = `
import json, sys
sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})
from dwg.flattener import DwgTextAtom, FlattenedDwgSheet
from dwg.extractors import extract_dwg_dimensions, extract_dwg_spec_table

# 1. DBG disambiguation: 950 DBG placed within 0.11 of 1500 BB must stay cwt_dbg, not car_dbg.
def mk_atom(text, nx, ny):
    return DwgTextAtom(
        text=text, raw_text=text, source="TEXT",
        x=nx * 1000.0, y=(1.0 - ny) * 700.0, nx=nx, ny=ny,
        height_norm=0.01, rotation_deg=0.0, layer="0",
        block_path="", in_frame=True,
    )

dim_sheet = FlattenedDwgSheet(
    dxf_path="i2.dxf",
    dwg_version="AC1032",
    insunits=4,
    layout_names=["Model"],
    frame_bbox=(0.0, 0.0, 1000.0, 700.0),
    frame_source="BLOCK:Border",
    text_atoms=[
        mk_atom("CAR AND SHAFT PLAN", 0.2, 0.05),
        mk_atom("1500 BB", 0.18, 0.08),
        mk_atom("1630 DBG", 0.18, 0.065),
        mk_atom("950 DBG", 0.24, 0.15),
    ],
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
dims = extract_dwg_dimensions(dim_sheet, 6, ["B-FL1"], sheet_category="I_SHEET", sub_views=["CAR_SHAFT_PLAN"])
dbg_out = sorted([(d["canonicalKey"], d["numericValue"]) for d in dims if "dbg" in d["canonicalKey"]])

# 2. Single-column G-sheet with header "FL2" and mapped/roster lift "B-FL1" emits ["B-FL1"] on all specs.
g_sheet = FlattenedDwgSheet(
    dxf_path="g1.dxf",
    dwg_version="AC1032",
    insunits=4,
    layout_names=["Model"],
    frame_bbox=(0.0, 0.0, 1000.0, 700.0),
    frame_source="BLOCK:Border",
    text_atoms=[
        mk_atom("TECHNICAL SPECIFICATION", 0.10, 0.04),
        mk_atom("Equipment number", 0.08, 0.07),
        mk_atom("FL2", 0.30, 0.07),
        mk_atom("Safety code", 0.08, 0.10),
        mk_atom("IS 17900", 0.30, 0.10),
        mk_atom("Rated load", 0.08, 0.13),
        mk_atom("1632 kg", 0.30, 0.13),
    ],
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
specs = extract_dwg_spec_table(
    g_sheet,
    5,
    ["B-FL1"],
    sheet_category="G_SHEET",
    sub_views=["TECH_SPEC_TABLE"],
    confirmed_roster=[
        {"canonicalId": "B-FL1", "declaredName": "B-FL1", "aliases": ["B-FL1", "FL2"], "sapNumbers": ["45909970"]},
        {"canonicalId": "B-FL2", "declaredName": "B-FL2", "aliases": ["B-FL2", "FL1"], "sapNumbers": ["45909971"]},
    ],
)
print(json.dumps({
    "dbg": dbg_out,
    "specScopes": [(s["canonicalKey"], s["elevatorScope"]) for s in specs],
}))
`;
    const { stdout } = await execFileAsync(pythonExe, ['-E', '-s', '-c', pyScript], {
      cwd: PYTHON_DIR,
      env: { ...process.env, PYTHONUNBUFFERED: '1' },
      windowsHide: true,
    });
    const parsed = JSON.parse(String(stdout).trim()) as {
      dbg: Array<[string, number]>;
      specScopes: Array<[string, string[]]>;
    };
    assert.deepEqual(parsed.dbg, [
      ['car_dbg', 1630],
      ['cwt_dbg', 950],
    ]);
    assert.ok(parsed.specScopes.length >= 2, 'Expected G-sheet specs to be extracted');
    for (const [key, scope] of parsed.specScopes) {
      assert.deepEqual(scope, ['B-FL1'], `Expected canonical scope ['B-FL1'] for ${key}`);
    }
  });
});
