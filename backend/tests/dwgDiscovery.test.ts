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
const DISCOVER_CLI = path.join(PYTHON_DIR, 'dwg_discover.py');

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

interface GSheetProbePage {
  pageNumber: number;
  sheetCode: string | null;
  drawingNumber: string | null;
  equipmentRaw: string | null;
  detectedElevators: string[];
  sapByElevator: Record<string, string>;
  similarToCoveredElevators: string[];
  sourceMethod: string;
  confidence: number;
}

interface GSheetScanResponse {
  ok: boolean;
  scan: {
    totalActivePagesChecked: number;
    gSheetPages: GSheetProbePage[];
    detectedElevators: string[];
    sapByElevator: Record<string, string>;
    warnings: string[];
  };
}

interface FullDiscoveryPage {
  pageNumber: number;
  sheetCategory: string;
  sheetCode: string | null;
  drawingNumber: string | null;
  revisionTag: string | null;
  sheetPageLabel: string | null;
  towerOrGroupTags: string[];
  equipmentRaw: string | null;
  elevatorIds: string[];
  contractElevatorIds: string[];
  subViews: string[];
  discoveryMode: string;
  similarToRules: Array<{
    rawText: string;
    ruleType: string;
    primaryLiftId?: string | null;
    coveredLiftIds: string[];
  }>;
  exceptionNotes: string[];
  sourceMethod: string;
  confidence: number;
  reasons: string[];
}

interface FullDiscoveryResponse {
  ok: boolean;
  pages: FullDiscoveryPage[];
}

async function runDiscoveryCli(configPath: string): Promise<{ stdout: string; stderr: string }> {
  const run = await execFileAsync(pythonExe, [DISCOVER_CLI, '--input', configPath], {
    cwd: PYTHON_DIR,
    env: { ...process.env, PYTHONUNBUFFERED: '1' },
    windowsHide: true,
    maxBuffer: 10 * 1024 * 1024,
  });
  return { stdout: String(run.stdout), stderr: String(run.stderr) };
}

async function writeConfig(workDir: string, name: string, payload: unknown): Promise<string> {
  const cfgPath = path.join(workDir, name);
  await fs.writeFile(cfgPath, JSON.stringify(payload), 'utf-8');
  return cfgPath;
}

async function generateRemediationFixtures(workDir: string): Promise<void> {
  const script = `
import sys
from pathlib import Path
import ezdxf

work = Path(sys.argv[1])

def make_doc():
    doc = ezdxf.new("R2010")
    border = doc.blocks.new("Border")
    border.add_lwpolyline([(0, 0), (1000, 0), (1000, 700), (0, 700)], close=True)
    doc.modelspace().add_blockref("Border", insert=(0, 0))
    return doc

def add_text(layout, text, x, y, height=3.0):
    layout.add_text(text, dxfattribs={"height": height}).set_placement((x, y))

# B-6: umbrella "LAYOUT FOR BUILDER" in TB must not leak BUILDER_PIT_FORCES
doc = make_doc(); msp = doc.modelspace()
add_text(msp, "GUIDE RAIL AND BRACKET", 120, 600, 4.0)
add_text(msp, "LAYOUT FOR BUILDER", 700, 120, 3.5)
add_text(msp, "Drg no T-200-B-6", 700, 80)
doc.saveas(work / "T-200-B-6.dxf")

# B-8: Floor Chart with basement marks B-1/B-2 in TB zone; sheet code must stay B-8
doc = make_doc(); msp = doc.modelspace()
add_text(msp, "Floor NO", 120, 620)
add_text(msp, "Floor Mark", 240, 620)
add_text(msp, "Floor Distance", 360, 620)
add_text(msp, "T3-PE01-PE06", 120, 580)
add_text(msp, "LAYOUT FOR BUILDER", 700, 120, 3.5)
add_text(msp, "B-1", 700, 80)
add_text(msp, "B-2", 700, 60)
doc.saveas(work / "T-200-B-8.dxf")

# I-9: standalone MR sheet must not get CAR_SHAFT_SECTION from "FOR ELEVATOR(S)"
doc = make_doc(); msp = doc.modelspace()
add_text(msp, "MACHINE ROOM PLAN", 120, 600, 4.0)
add_text(msp, "FOR ELEVATOR(S)", 120, 570)
add_text(msp, "INSTALLATION LAYOUT", 700, 120, 3.5)
add_text(msp, "Drg no T-200-I-9", 700, 80)
doc.saveas(work / "T-200-I-9.dxf")

# X-1: cover / drawing index page mentioning I-1 CAR AND SHAFT PLAN
doc = make_doc(); msp = doc.modelspace()
add_text(msp, "DRAWING INDEX", 700, 100, 3.5)
add_text(msp, "I-1 CAR AND SHAFT PLAN", 120, 600, 4.0)
doc.saveas(work / "T-200-X-1.dxf")

# M-1: Car Interior Drawing
doc = make_doc(); msp = doc.modelspace()
add_text(msp, "DESCRIPTION OF ITEMS / Floor Decoration", 120, 600, 4.0)
add_text(msp, "Drg no T-200-M-1", 700, 80)
doc.saveas(work / "T-200-M-1.dxf")

# S-1: COP Drawing
doc = make_doc(); msp = doc.modelspace()
add_text(msp, "COP DRAWING", 120, 600, 4.0)
add_text(msp, "Drg no T-200-S-1", 700, 80)
doc.saveas(work / "T-200-S-1.dxf")

# I-2: single-lift diagram with 6-lift contract title block
doc = make_doc(); msp = doc.modelspace()
add_text(msp, "CAR AND SHAFT PLAN: T1-PE01", 120, 600, 4.0)
add_text(msp, "INSTALLATION LAYOUT", 700, 140, 3.5)
add_text(msp, "Drg no T-200-I-2", 700, 110)
add_text(msp, "Equipment number(s)", 700, 80)
add_text(msp, "T1-PE01, T1-PE02, T1-PE03, T1-PE04, T1-PE05, T1-PE06", 700, 60)
doc.saveas(work / "T-200-I-2.dxf")

# B-7: multi-layout Paper Space Guide-1 and Guide-2
doc = make_doc()
ps1 = doc.layouts.new("Guide-1")
add_text(ps1, "Drg no", 700, 80)
add_text(ps1, "T-200-B-7", 760, 80)
add_text(ps1, "Equipment number(s)", 700, 55)
add_text(ps1, "T1-PE01", 700, 40)
ps2 = doc.layouts.new("Guide-2")
add_text(ps2, "Equipment number(s)", 700, 55)
add_text(ps2, "T1-PE02", 700, 40)
doc.saveas(work / "T-200-B-7.dxf")

# M-2: similar/same-as/mirror rules and preserved non-abbrev definitions
doc = make_doc(); msp = doc.modelspace()
add_text(msp, "DESCRIPTION OF ITEMS / Floor Decoration", 120, 620, 4.0)
add_text(msp, "T1-PE02 same as T1-PE01", 120, 590)
add_text(msp, "T1-PE01 similar to T1-PE02 (mirror)", 120, 570)
add_text(msp, "10 Mirror: Full height mirror", 120, 550)
add_text(msp, "COP: Car Operating Panel", 120, 530)
add_text(msp, "SH = 4500 mm", 120, 510)
add_text(msp, "Drg no T-200-M-2", 700, 80)
doc.saveas(work / "T-200-M-2.dxf")

# G-5: SAP-only G-sheet title block for confirmedRoster resolution
doc = make_doc(); msp = doc.modelspace()
add_text(msp, "Drg no T-200-G-5", 700, 110)
add_text(msp, "Equipment number(s)", 700, 80)
add_text(msp, "46296785", 700, 60)
doc.saveas(work / "T-200-G-5.dxf")

# G-1 and G-2 healthy G-sheets plus corrupt G-9 sibling
doc = make_doc(); msp = doc.modelspace()
add_text(msp, "TECHNICAL SPECIFICATION FOR ELEVATOR", 60, 650, 4.0)
add_text(msp, "Equipment Number", 60, 620)
add_text(msp, "T1-PE01-2", 180, 620)
add_text(msp, "Drg no T-400-G-1", 700, 80)
doc.saveas(work / "T-400-G-1.dxf")

doc = make_doc(); msp = doc.modelspace()
add_text(msp, "TECHNICAL SPECIFICATION FOR ELEVATOR", 60, 650, 4.0)
add_text(msp, "Equipment Number", 60, 620)
add_text(msp, "T2-PE01-PE02", 180, 620)
add_text(msp, "Drg no T-400-G-2", 700, 80)
doc.saveas(work / "T-400-G-2.dxf")
(work / "T-400-G-9.dxf").write_bytes(b"not a valid dxf payload")

# I-4: references technical specification but is not a G-sheet
doc = make_doc(); msp = doc.modelspace()
add_text(msp, "CAR AND SHAFT PLAN", 120, 600, 4.0)
add_text(msp, "Refer to technical specification", 120, 570)
add_text(msp, "Drg no T-300-I-4", 700, 80)
doc.saveas(work / "T-300-I-4.dxf")
`;
  await execFileAsync(pythonExe, ['-c', script, workDir], {
    cwd: PYTHON_DIR,
    env: { ...process.env, PYTHONUNBUFFERED: '1' },
    windowsHide: true,
    maxBuffer: 10 * 1024 * 1024,
  });
}

async function generateSyntheticFixtures(workDir: string): Promise<void> {
  const script = `
import sys
from pathlib import Path
import ezdxf

work = Path(sys.argv[1])

def make_bordered_doc():
    doc = ezdxf.new("R2010")
    border = doc.blocks.new("Border")
    border.add_lwpolyline([(0, 0), (1000, 0), (1000, 700), (0, 700)], close=True)
    doc.modelspace().add_blockref("Border", insert=(0, 0))
    return doc

# 1. T-100-G-1.dxf: G-sheet with shorthand lift ranges and SAP number
doc_g1 = make_bordered_doc()
msp = doc_g1.modelspace()
msp.add_text("TECHNICAL SPECIFICATION FOR ELEVATOR", dxfattribs={"height": 4.0}).set_placement((60, 650))
msp.add_text("Equipment Number", dxfattribs={"height": 3.0}).set_placement((60, 620))
msp.add_text("T1-PE01-2, T1-PE05-6", dxfattribs={"height": 3.0}).set_placement((180, 620))
msp.add_text("46296785", dxfattribs={"height": 3.0}).set_placement((360, 620))
msp.add_text("ABBREVIATIONS USED", dxfattribs={"height": 2.5}).set_placement((60, 260))
msp.add_text("D0 - Clear door opening", dxfattribs={"height": 2.5}).set_placement((60, 250))
msp.add_text("BB - Car width", dxfattribs={"height": 2.5}).set_placement((60, 240))
msp.add_text("GENERAL DRAWING", dxfattribs={"height": 3.5}).set_placement((700, 120))
msp.add_text("Drg no T-100-G-1", dxfattribs={"height": 3.0}).set_placement((700, 80))
msp.add_text("R1", dxfattribs={"height": 2.5}).set_placement((900, 80))
msp.add_text("1 (4)", dxfattribs={"height": 2.5}).set_placement((900, 50))
doc_g1.saveas(work / "T-100-G-1.dxf")

# 2. T-100-I-1.dxf: I-sheet with Similar To rule
doc_i1 = make_bordered_doc()
msp = doc_i1.modelspace()
msp.add_text("CAR AND SHAFT PLAN", dxfattribs={"height": 4.0}).set_placement((120, 600))
msp.add_text("T1-PE01 similar to T1-PE02,T1-PE05,T1-PE06", dxfattribs={"height": 3.0}).set_placement((120, 560))
msp.add_text("INSTALLATION LAYOUT", dxfattribs={"height": 3.5}).set_placement((700, 120))
msp.add_text("Drg no T-100-I-1", dxfattribs={"height": 3.0}).set_placement((700, 80))
doc_i1.saveas(work / "T-100-I-1.dxf")

# 3. T-100-B-8.dxf: Blank title block Floor Chart with body lift range
doc_b8 = make_bordered_doc()
msp = doc_b8.modelspace()
msp.add_text("Floor NO", dxfattribs={"height": 3.0}).set_placement((120, 620))
msp.add_text("Floor Mark", dxfattribs={"height": 3.0}).set_placement((240, 620))
msp.add_text("Floor Distance", dxfattribs={"height": 3.0}).set_placement((360, 620))
msp.add_text("T3-PE01-PE06", dxfattribs={"height": 3.0}).set_placement((120, 580))
doc_b8.saveas(work / "T-100-B-8.dxf")

# 4. T-100-B-6.dxf: Model Space guide-rail text + Paper Space Guide-1 title block
doc_b6 = make_bordered_doc()
msp = doc_b6.modelspace()
msp.add_text("GUIDE RAIL AND BRACKET", dxfattribs={"height": 4.0}).set_placement((120, 600))
ps = doc_b6.layouts.new("Guide-1")
ps.add_text("Drg no", dxfattribs={"height": 3.0}).set_placement((700, 80))
ps.add_text("T-100-B-6", dxfattribs={"height": 3.0}).set_placement((760, 80))
ps.add_text("Equipment number(s)", dxfattribs={"height": 3.0}).set_placement((700, 55))
ps.add_text("T3-PE01", dxfattribs={"height": 3.0}).set_placement((700, 40))
doc_b6.saveas(work / "T-100-B-6.dxf")
`;
  await execFileAsync(pythonExe, ['-c', script, workDir], {
    cwd: PYTHON_DIR,
    env: { ...process.env, PYTHONUNBUFFERED: '1' },
    windowsHide: true,
    maxBuffer: 10 * 1024 * 1024,
  });
}

describe('DWG sheet discovery (backend/python/dwg_discover.py)', () => {
  it('supports G_SHEETS_ONLY and FULL discovery with shorthand ranges, Similar To, blank TB, and Paper Space', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-disc-'));
    try {
      await generateSyntheticFixtures(workDir);

      const sheets = [
        { pageNumber: 1, originalFilename: 'T-100-G-1.dxf', dxfPath: path.join(workDir, 'T-100-G-1.dxf') },
        { pageNumber: 2, originalFilename: 'T-100-I-1.dxf', dxfPath: path.join(workDir, 'T-100-I-1.dxf') },
        { pageNumber: 3, originalFilename: 'T-100-B-8.dxf', dxfPath: path.join(workDir, 'T-100-B-8.dxf') },
        { pageNumber: 4, originalFilename: 'T-100-B-6.dxf', dxfPath: path.join(workDir, 'T-100-B-6.dxf') },
      ];

      // 1. G_SHEETS_ONLY mode
      const gCfgPath = path.join(workDir, 'g_cfg.json');
      await fs.writeFile(gCfgPath, JSON.stringify({ mode: 'G_SHEETS_ONLY', sheets }), 'utf-8');
      const gRun = await execFileAsync(pythonExe, [DISCOVER_CLI, '--input', gCfgPath], {
        cwd: PYTHON_DIR,
        env: { ...process.env, PYTHONUNBUFFERED: '1' },
        windowsHide: true,
        maxBuffer: 10 * 1024 * 1024,
      });

      assert.equal(gRun.stdout.includes('__PROGRESS__'), false);
      assert.equal(gRun.stderr.includes('__PROGRESS__'), true);
      const gResult = JSON.parse(gRun.stdout.trim()) as GSheetScanResponse;
      assert.equal(gResult.ok, true);
      assert.deepEqual(
        Object.keys(gResult.scan).sort(),
        ['detectedElevators', 'gSheetPages', 'sapByElevator', 'totalActivePagesChecked', 'warnings'],
      );
      assert.equal(gResult.scan.totalActivePagesChecked, 4);
      assert.equal(gResult.scan.gSheetPages.length, 1);
      assert.deepEqual(gResult.scan.detectedElevators, ['T1-PE01', 'T1-PE02', 'T1-PE05', 'T1-PE06']);
      assert.equal(gResult.scan.gSheetPages[0].sheetCode, 'G-1');
      assert.equal(gResult.scan.gSheetPages[0].sourceMethod, 'NATIVE_AND_SHX');
      assert.equal(gResult.scan.gSheetPages[0].drawingNumber, 'T-100-G-1');
      assert.equal(gResult.scan.gSheetPages[0].detectedElevators.includes('D0'), false);
      assert.equal(gResult.scan.gSheetPages[0].detectedElevators.includes('BB'), false);
      assert.equal(gResult.scan.sapByElevator['T1-PE01'], undefined);

      // 2. FULL mode
      const fullCfgPath = path.join(workDir, 'full_cfg.json');
      await fs.writeFile(fullCfgPath, JSON.stringify({ mode: 'FULL', sheets }), 'utf-8');
      const fullRun = await execFileAsync(pythonExe, [DISCOVER_CLI, '--input', fullCfgPath], {
        cwd: PYTHON_DIR,
        env: { ...process.env, PYTHONUNBUFFERED: '1' },
        windowsHide: true,
        maxBuffer: 10 * 1024 * 1024,
      });

      assert.equal(fullRun.stdout.includes('__PROGRESS__'), false);
      assert.equal(fullRun.stderr.includes('__PROGRESS__'), true);
      const fullResult = JSON.parse(fullRun.stdout.trim()) as FullDiscoveryResponse;
      assert.equal(fullResult.ok, true);
      assert.equal(fullResult.pages.length, 4);

      const g1 = fullResult.pages.find((p) => p.pageNumber === 1);
      const i1 = fullResult.pages.find((p) => p.pageNumber === 2);
      const b8 = fullResult.pages.find((p) => p.pageNumber === 3);
      const b6 = fullResult.pages.find((p) => p.pageNumber === 4);
      assert.ok(g1 && i1 && b8 && b6);

      // G-1 assertions
      assert.equal(g1.sheetCategory, 'G_SHEET');
      assert.equal(g1.sheetCode, 'G-1');
      assert.equal(g1.drawingNumber, 'T-100-G-1');
      assert.equal(g1.revisionTag, 'R1');
      assert.equal(g1.sheetPageLabel, '1 (4)');
      assert.equal(g1.discoveryMode, 'TITLE_BLOCK_CONVENTION');
      assert.equal(g1.sourceMethod, 'NATIVE_AND_SHX');
      assert.deepEqual(g1.elevatorIds, ['T1-PE01', 'T1-PE02', 'T1-PE05', 'T1-PE06']);
      assert.equal(g1.subViews.includes('TECH_SPEC_TABLE'), true);
      assert.ok(g1.confidence >= 0.9);

      // I-1 assertions
      assert.equal(i1.sheetCategory, 'I_SHEET');
      assert.equal(i1.sheetCode, 'I-1');
      assert.equal(i1.subViews.includes('CAR_SHAFT_PLAN'), true);
      assert.equal(i1.similarToRules.length, 1);
      assert.equal(i1.similarToRules[0].ruleType, 'SIMILAR_TO');
      assert.equal(i1.similarToRules[0].primaryLiftId, 'T1-PE01');
      assert.deepEqual(i1.similarToRules[0].coveredLiftIds, ['T1-PE01', 'T1-PE02', 'T1-PE05', 'T1-PE06']);

      // Blank-TB B-8 Floor Chart assertions
      assert.equal(b8.sheetCategory, 'FLOOR_CHART');
      assert.equal(b8.sheetCode, 'B-8');
      assert.equal(b8.discoveryMode, 'CONTENT_DRIVEN');
      assert.equal(b8.subViews.includes('FLOOR_CHART_SCHEDULE'), true);
      assert.deepEqual(b8.elevatorIds, ['T3-PE01', 'T3-PE02', 'T3-PE03', 'T3-PE04', 'T3-PE05', 'T3-PE06']);

      // Paper Space Guide-1 B-6 assertions
      assert.equal(b6.sheetCategory, 'LAYOUT_B_SHEET');
      assert.equal(b6.sheetCode, 'B-6');
      assert.equal(b6.drawingNumber, 'T-100-B-6');
      assert.equal(b6.discoveryMode, 'TITLE_BLOCK_CONVENTION');
      assert.deepEqual(b6.elevatorIds, ['T3-PE01']);
      assert.equal(b6.subViews.includes('BUILDER_GUIDE_RAILS'), true);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('rejects 0-numbered lifts, SI prefixes, and abbreviation legend leaks', async () => {
    const script = `
import json, sys
sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})
from dwg.discovery import expand_dwg_lift_ranges, extract_filename_sheet_code, strip_abbrev_blocks

print(json.dumps({
    "shorthand": expand_dwg_lift_ranges("T1-PE01-2, T1-PE05-6"),
    "range_dots": expand_dwg_lift_ranges("T3-PE01..T3-PE04"),
    "rejected": expand_dwg_lift_ranges("D0 PE0 FL0 MM10 CM5 KG100 KN20 HZ50 T1-MM01-2"),
    "filename_code": extract_filename_sheet_code("T-0009440925-04-60-B-8.dwg"),
    "stripped": strip_abbrev_blocks([
        "ABBREVIATIONS USED",
        "D0 - Clear door opening",
        "BB - Car width",
        "DD - Car depth",
        "CH - Car height",
        "TECHNICAL SPECIFICATION FOR ELEVATOR",
        "T1-PE01",
    ]),
}))
`;
    const { stdout } = await execFileAsync(pythonExe, ['-c', script], {
      cwd: PYTHON_DIR,
      env: { ...process.env, PYTHONUNBUFFERED: '1' },
      windowsHide: true,
    });
    const out = JSON.parse(stdout.trim()) as {
      shorthand: string[];
      range_dots: string[];
      rejected: string[];
      filename_code: string | null;
      stripped: string[];
    };
    assert.deepEqual(out.shorthand, ['T1-PE01', 'T1-PE02', 'T1-PE05', 'T1-PE06']);
    assert.deepEqual(out.range_dots, ['T3-PE01', 'T3-PE02', 'T3-PE03', 'T3-PE04']);
    assert.deepEqual(out.rejected, []);
    assert.equal(out.filename_code, 'B-8');
    assert.deepEqual(out.stripped, ['TECHNICAL SPECIFICATION FOR ELEVATOR', 'T1-PE01']);
  });

  it('fixes discovery parity: umbrella guards, cover cleanup, M/S mapping, scoped lifts, Paper Space multi-layout, and SAP roster resolution', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-rem-'));
    try {
      await generateRemediationFixtures(workDir);
      const sheet = (pageNumber: number, filename: string) => ({
        pageNumber,
        originalFilename: filename,
        dxfPath: path.join(workDir, filename),
      });
      const sheets = [
        sheet(1, 'T-200-B-6.dxf'),
        sheet(2, 'T-200-B-8.dxf'),
        sheet(3, 'T-200-I-9.dxf'),
        sheet(4, 'T-200-X-1.dxf'),
        sheet(5, 'T-200-M-1.dxf'),
        sheet(6, 'T-200-S-1.dxf'),
        sheet(7, 'T-200-I-2.dxf'),
        sheet(8, 'T-200-B-7.dxf'),
        sheet(9, 'T-200-M-2.dxf'),
      ];
      const cfgPath = await writeConfig(workDir, 'rem_full.json', { mode: 'FULL', sheets });
      const run = await runDiscoveryCli(cfgPath);
      assert.equal(run.stdout.includes('__PROGRESS__'), false);
      assert.equal(run.stderr.includes('__PROGRESS__'), true);
      const result = JSON.parse(run.stdout.trim()) as FullDiscoveryResponse;
      assert.equal(result.ok, true);
      assert.deepEqual(
        result.pages.map((p) => p.pageNumber),
        [1, 2, 3, 4, 5, 6, 7, 8, 9],
      );
      const byPage = (n: number): FullDiscoveryPage => {
        const page = result.pages.find((p) => p.pageNumber === n);
        assert.ok(page, `missing page ${n}`);
        return page;
      };

      // 1. Umbrella TB non-leakage & standalone MR guard
      const b6 = byPage(1);
      assert.equal(b6.sheetCategory, 'LAYOUT_B_SHEET');
      assert.equal(b6.sheetCode, 'B-6');
      assert.equal(b6.subViews.includes('BUILDER_GUIDE_RAILS'), true);
      assert.equal(b6.subViews.includes('BUILDER_PIT_FORCES'), false);
      const b8 = byPage(2);
      assert.equal(b8.sheetCategory, 'FLOOR_CHART');
      assert.equal(b8.sheetCode, 'B-8');
      assert.equal(b8.sheetCode === 'B-1', false);
      assert.equal(b8.subViews.includes('FLOOR_CHART_SCHEDULE'), true);
      assert.equal(b8.subViews.includes('BUILDER_PIT_FORCES'), false);
      const mr = byPage(3);
      assert.equal(mr.sheetCategory, 'I_SHEET');
      assert.equal(mr.subViews.includes('MACHINE_ROOM_PLAN'), true);
      assert.equal(mr.subViews.includes('CAR_SHAFT_SECTION'), false);

      // 2. Cover / index page clears subViews
      const cover = byPage(4);
      assert.equal(cover.sheetCategory, 'UNKNOWN_NEEDS_REVIEW');
      assert.deepEqual(cover.subViews, []);

      // 3. M-* / S-* mapping parity
      const m1 = byPage(5);
      assert.equal(m1.sheetCategory, 'CAR_INTERIOR_DRAWING');
      assert.equal(m1.sheetCode, 'M-1');
      assert.equal(m1.subViews.includes('CAR_INTERIOR_ITEMS'), true);
      const s1 = byPage(6);
      assert.equal(s1.sheetCategory, 'COP_DRAWING');
      assert.equal(s1.sheetCode, 'S-1');
      assert.equal(s1.subViews.includes('COP_PANEL_VIEW'), true);

      // 4. Single-lift diagram scoping vs 6-lift contract title block
      const i2 = byPage(7);
      assert.equal(i2.sheetCategory, 'I_SHEET');
      assert.deepEqual(i2.elevatorIds, ['T1-PE01']);
      assert.deepEqual(i2.contractElevatorIds, [
        'T1-PE01', 'T1-PE02', 'T1-PE03', 'T1-PE04', 'T1-PE05', 'T1-PE06',
      ]);

      // 6. Multi-layout Paper Space harvests all layouts
      const b7 = byPage(8);
      assert.equal(b7.sheetCategory, 'LAYOUT_B_SHEET');
      assert.equal(b7.sheetCode, 'B-7');
      assert.deepEqual(b7.elevatorIds, ['T1-PE01', 'T1-PE02']);
      assert.deepEqual(b7.contractElevatorIds, ['T1-PE01', 'T1-PE02']);
      assert.equal(b7.equipmentRaw?.includes('T1-PE01'), true);
      assert.equal(b7.equipmentRaw?.includes('T1-PE02'), true);

      // 9. Similar/same-as rule precedence and no spurious mirror rule
      const m2 = byPage(9);
      assert.equal(m2.similarToRules.length, 2);
      const sameAsRule = m2.similarToRules.find((r) => r.rawText.includes('same as'));
      const similarRule = m2.similarToRules.find((r) => r.rawText.includes('similar to'));
      assert.ok(sameAsRule && similarRule);
      assert.equal(sameAsRule.ruleType, 'SIMILAR_TO');
      assert.equal(sameAsRule.primaryLiftId, 'T1-PE01');
      assert.equal(similarRule.ruleType, 'SIMILAR_TO');
      assert.equal(similarRule.primaryLiftId, 'T1-PE01');
      assert.equal(m2.similarToRules.some((r) => r.rawText.includes('10 Mirror')), false);

      // 7. confirmedRoster SAP-only title block resolution (FULL + G_SHEETS_ONLY)
      const roster = [
        {
          canonicalId: 'T1-PE01',
          declaredName: 'T1-PE01',
          aliases: ['T1-PE01'],
          sapNumbers: ['46296785'],
        },
      ];
      const sapSheets = [sheet(1, 'T-200-G-5.dxf')];
      const sapFullCfg = await writeConfig(workDir, 'sap_full.json', {
        mode: 'FULL',
        sheets: sapSheets,
        confirmedRoster: roster,
      });
      const sapFullRun = await runDiscoveryCli(sapFullCfg);
      const sapFull = JSON.parse(sapFullRun.stdout.trim()) as FullDiscoveryResponse;
      assert.equal(sapFull.ok, true);
      assert.equal(sapFull.pages.length, 1);
      assert.equal(sapFull.pages[0].sheetCategory, 'G_SHEET');
      assert.deepEqual(sapFull.pages[0].elevatorIds, ['T1-PE01']);
      assert.deepEqual(sapFull.pages[0].contractElevatorIds, ['T1-PE01']);

      const sapScanCfg = await writeConfig(workDir, 'sap_scan.json', {
        mode: 'G_SHEETS_ONLY',
        sheets: sapSheets,
        confirmedRoster: roster,
      });
      const sapScanRun = await runDiscoveryCli(sapScanCfg);
      const sapScan = JSON.parse(sapScanRun.stdout.trim()) as GSheetScanResponse;
      assert.equal(sapScan.ok, true);
      assert.equal(sapScan.scan.gSheetPages.length, 1);
      assert.deepEqual(sapScan.scan.detectedElevators, ['T1-PE01']);
      assert.equal(sapScan.scan.sapByElevator['T1-PE01'], '46296785');

      // 9 (unit). Abbreviation preservation and exact ordered range expansion
      const pyScript = `
import json, sys
sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})
from dwg.discovery import expand_dwg_lift_ranges, strip_abbrev_blocks

print(json.dumps({
    "stripped": strip_abbrev_blocks([
        "ABBREVIATIONS USED",
        "D0 - Clear door opening",
        "TECHNICAL SPECIFICATION FOR ELEVATOR",
        "COP: Car Operating Panel",
        "SH = 4500 mm",
    ]),
    "ordered": expand_dwg_lift_ranges("T1-PE01-PE04, T1-PE05-6"),
}))
`;
      const pyOut = await execFileAsync(pythonExe, ['-c', pyScript], {
        cwd: PYTHON_DIR,
        env: { ...process.env, PYTHONUNBUFFERED: '1' },
        windowsHide: true,
      });
      const parsed = JSON.parse(String(pyOut.stdout).trim()) as {
        stripped: string[];
        ordered: string[];
      };
      assert.deepEqual(parsed.stripped, [
        'TECHNICAL SPECIFICATION FOR ELEVATOR',
        'COP: Car Operating Panel',
        'SH = 4500 mm',
      ]);
      assert.deepEqual(parsed.ordered, [
        'T1-PE01', 'T1-PE02', 'T1-PE03', 'T1-PE04', 'T1-PE05', 'T1-PE06',
      ]);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('isolates corrupt DXF siblings in FULL and G_SHEETS_ONLY batches without leaking paths', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-rem-corrupt-'));
    try {
      await generateRemediationFixtures(workDir);
      const sheets = [
        { pageNumber: 1, originalFilename: 'T-400-G-1.dxf', dxfPath: path.join(workDir, 'T-400-G-1.dxf') },
        { pageNumber: 2, originalFilename: 'T-400-G-9.dxf', dxfPath: path.join(workDir, 'T-400-G-9.dxf') },
        { pageNumber: 3, originalFilename: 'T-400-G-2.dxf', dxfPath: path.join(workDir, 'T-400-G-2.dxf') },
      ];

      const fullCfg = await writeConfig(workDir, 'corrupt_full.json', { mode: 'FULL', sheets });
      const fullRun = await runDiscoveryCli(fullCfg);
      assert.equal(fullRun.stdout.includes('__PROGRESS__'), false);
      assert.equal(fullRun.stderr.includes('__PROGRESS__'), true);
      const full = JSON.parse(fullRun.stdout.trim()) as FullDiscoveryResponse;
      assert.equal(full.ok, true);
      assert.deepEqual(full.pages.map((p) => p.pageNumber), [1, 2, 3]);

      const g1 = full.pages.find((p) => p.pageNumber === 1);
      const failed = full.pages.find((p) => p.pageNumber === 2);
      const g2 = full.pages.find((p) => p.pageNumber === 3);
      assert.ok(g1 && failed && g2);
      assert.equal(g1.sheetCategory, 'G_SHEET');
      assert.equal(g1.sheetCode, 'G-1');
      assert.deepEqual(g1.elevatorIds, ['T1-PE01', 'T1-PE02']);
      assert.equal(g2.sheetCategory, 'G_SHEET');
      assert.equal(g2.sheetCode, 'G-2');
      assert.deepEqual(g2.elevatorIds, ['T2-PE01', 'T2-PE02']);

      assert.equal(failed.sheetCategory, 'UNKNOWN_NEEDS_REVIEW');
      assert.equal(failed.confidence, 0);
      assert.deepEqual(failed.subViews, []);
      assert.deepEqual(failed.elevatorIds, []);
      assert.deepEqual(failed.contractElevatorIds, []);
      assert.equal(failed.exceptionNotes.length, 1);
      assert.equal(failed.exceptionNotes[0].startsWith('Discovery failed: '), true);
      const failedJson = JSON.stringify(failed);
      assert.equal(failedJson.includes(workDir), false);
      assert.equal(failedJson.includes('not a valid dxf payload'), false);

      const scanCfg = await writeConfig(workDir, 'corrupt_scan.json', { mode: 'G_SHEETS_ONLY', sheets });
      const scanRun = await runDiscoveryCli(scanCfg);
      assert.equal(scanRun.stdout.includes('__PROGRESS__'), false);
      assert.equal(scanRun.stderr.includes('__PROGRESS__'), true);
      const progressFrames = scanRun.stderr
        .split(/\r?\n/)
        .filter((line) => line.includes('__PROGRESS__'));
      assert.equal(progressFrames.length, 3);
      const scan = JSON.parse(scanRun.stdout.trim()) as GSheetScanResponse;
      assert.equal(scan.ok, true);
      assert.equal(scan.scan.totalActivePagesChecked, 3);
      assert.deepEqual(scan.scan.gSheetPages.map((p) => p.pageNumber), [1, 3]);
      assert.deepEqual(scan.scan.detectedElevators, [
        'T1-PE01', 'T1-PE02', 'T2-PE01', 'T2-PE02',
      ]);
      assert.equal(
        scan.scan.warnings.some(
          (w) => w.includes('Discovery failed on page 2') && w.includes('sheet skipped'),
        ),
        true,
      );
      const scanJson = JSON.stringify(scan);
      assert.equal(scanJson.includes(workDir), false);
      assert.equal(scanJson.includes('not a valid dxf payload'), false);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('rejects cross-reference tech-spec text as G-sheet trigger and returns JSON INVALID_ARGUMENTS on bad CLI args', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-rem-prefilter-'));
    try {
      await generateRemediationFixtures(workDir);
      const dxfPath = path.join(workDir, 'T-300-I-4.dxf');

      const prefilterCfg = await writeConfig(workDir, 'prefilter_i.json', {
        mode: 'G_SHEETS_ONLY',
        sheets: [{ pageNumber: 1, originalFilename: 'T-300-I-4.dxf', dxfPath }],
      });
      const prefilterRun = await runDiscoveryCli(prefilterCfg);
      const prefilterScan = JSON.parse(prefilterRun.stdout.trim()) as GSheetScanResponse;
      assert.equal(prefilterScan.ok, true);
      assert.equal(prefilterScan.scan.totalActivePagesChecked, 1);
      assert.equal(prefilterScan.scan.gSheetPages.length, 0);
      assert.equal(
        prefilterScan.scan.warnings.includes(
          'No G-Sheet (Technical Specification) DXF sheet was detected in this packet.',
        ),
        true,
      );

      // Force candidate inclusion via G- filename so the scan-level is_g_sheet filter is exercised.
      const forcedCfg = await writeConfig(workDir, 'prefilter_g.json', {
        mode: 'G_SHEETS_ONLY',
        sheets: [{ pageNumber: 1, originalFilename: 'T-300-G-4.dxf', dxfPath }],
      });
      const forcedRun = await runDiscoveryCli(forcedCfg);
      assert.equal(forcedRun.stderr.includes('GSHEET_PROBE_PAGE'), true);
      const forcedScan = JSON.parse(forcedRun.stdout.trim()) as GSheetScanResponse;
      assert.equal(forcedScan.ok, true);
      assert.equal(forcedScan.scan.gSheetPages.length, 0);

      const pyScript = `
import json, sys
sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})
from dwg.discovery import _contains_gsheet_cue, _quick_is_gsheet_candidate

dxf_path = sys.argv[1]
mt = "{" + chr(92) + "fArial;Rated Load}" + chr(92) + "PRated Speed"
print(json.dumps({
    "prefilter": _quick_is_gsheet_candidate({
        "originalFilename": "T-300-I-4.dxf",
        "dxfPath": dxf_path,
    }),
    "cue_mtext": _contains_gsheet_cue(mt),
    "cue_refer": _contains_gsheet_cue("Refer to technical specification"),
    "cue_general": _contains_gsheet_cue("General Drawing"),
}))
`;
      const pyOut = await execFileAsync(pythonExe, ['-c', pyScript, dxfPath], {
        cwd: PYTHON_DIR,
        env: { ...process.env, PYTHONUNBUFFERED: '1' },
        windowsHide: true,
      });
      const pyResult = JSON.parse(String(pyOut.stdout).trim()) as {
        prefilter: boolean;
        cue_mtext: boolean;
        cue_refer: boolean;
        cue_general: boolean;
      };
      assert.equal(pyResult.prefilter, false);
      assert.equal(pyResult.cue_mtext, true);
      assert.equal(pyResult.cue_refer, false);
      assert.equal(pyResult.cue_general, true);

      let cliErr: (Error & { stdout?: string | Buffer }) | null = null;
      try {
        await execFileAsync(pythonExe, [DISCOVER_CLI, '--bad-arg'], {
          cwd: PYTHON_DIR,
          env: { ...process.env, PYTHONUNBUFFERED: '1' },
          windowsHide: true,
        });
      } catch (err) {
        cliErr = err as Error & { stdout?: string | Buffer };
      }
      assert.ok(cliErr);
      const errorPayload = JSON.parse(String(cliErr.stdout ?? '').trim()) as {
        ok: boolean;
        code: string;
        message: string;
      };
      assert.equal(errorPayload.ok, false);
      assert.equal(errorPayload.code, 'INVALID_ARGUMENTS');
      assert.equal(typeof errorPayload.message, 'string');
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('preserves scoped lift IDs with confirmedRoster SAPs, multi-MTEXT prefilter, G-sheet footnotes, and similar-to relation phrase', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-disc-rev-'));
    try {
      const pyScript = `
import json, sys
from pathlib import Path
import ezdxf
sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})
from dwg.discovery import (
    _contains_gsheet_cue,
    _extract_similar_and_exceptions,
    discover_single_dxf_sheet,
)

work = Path(sys.argv[1])

def make_border(doc):
    b = doc.blocks.new("Border")
    b.add_lwpolyline([(0, 0), (841, 0), (841, 594), (0, 594)], close=True)
    doc.modelspace().add_blockref("Border", insert=(0, 0))

# BUG-1: Single-lift diagram sheet with multi-lift + multi-SAP contract TB under confirmedRoster
doc_i = ezdxf.new("R2010")
make_border(doc_i)
msp = doc_i.modelspace()
msp.add_text("CAR AND SHAFT PLAN: T1-PE01", dxfattribs={"height": 3.5}).set_placement((120, 420))
msp.add_text("Equipment number(s)", dxfattribs={"height": 3.0}).set_placement((600, 120))
msp.add_text("T1-PE01 (46296785), T1-PE02 (46296786), T1-PE03 (46296787)", dxfattribs={"height": 2.5}).set_placement((600, 100))
msp.add_text("Drg no T-200-I-2", dxfattribs={"height": 3.0}).set_placement((600, 60))
p_i = work / "T-200-I-2.dxf"
doc_i.saveas(p_i)

confirmed = [
    {"canonicalId": "T1-PE01", "sapNumbers": ["46296785"], "aliases": []},
    {"canonicalId": "T1-PE02", "sapNumbers": ["46296786"], "aliases": []},
    {"canonicalId": "T1-PE03", "sapNumbers": ["46296787"], "aliases": []},
]
disc_i = discover_single_dxf_sheet({
    "pageNumber": 1,
    "originalFilename": "T-200-I-2.dxf",
    "dxfPath": str(p_i),
    "confirmedRoster": confirmed,
})

# BUG-3: Pure G_SHEET with body footnote mentioning one lift must keep all 4 TB lifts
doc_g = ezdxf.new("R2010")
make_border(doc_g)
m_g = doc_g.modelspace()
m_g.add_text("TECHNICAL SPECIFICATION FOR ELEVATOR", dxfattribs={"height": 3.5}).set_placement((50, 540))
m_g.add_text("Rated Load", dxfattribs={"height": 2.5}).set_placement((50, 500))
m_g.add_text("Rated Speed", dxfattribs={"height": 2.5}).set_placement((50, 480))
m_g.add_text("Note: Builder access door for T1-PE01 only", dxfattribs={"height": 2.5}).set_placement((50, 200))
m_g.add_text("Equipment number(s)", dxfattribs={"height": 3.0}).set_placement((600, 120))
m_g.add_text("T1-PE01, T1-PE02, T1-PE03, T1-PE04", dxfattribs={"height": 2.5}).set_placement((600, 100))
m_g.add_text("Drg no T-200-G-1", dxfattribs={"height": 3.0}).set_placement((600, 60))
p_g = work / "T-200-G-1.dxf"
doc_g.saveas(p_g)
disc_g = discover_single_dxf_sheet({
    "pageNumber": 2,
    "originalFilename": "T-200-G-1.dxf",
    "dxfPath": str(p_g),
})

# BUG-2: multi-MTEXT strings with \\P before a later ;
mt1 = "{" + chr(92) + "fArial;Rated Load}" + chr(92) + "PRated Speed" + chr(10) + "{" + chr(92) + "fArial;Footer note}"
mt2 = "HEADER" + chr(92) + "PLINE2" + chr(10) + "1" + chr(10) + "TECHNICAL SPECIFICATION FOR ELEVATOR" + chr(10) + "1" + chr(10) + "{" + chr(92) + "fArial;END}"

# BUG-4: relation phrase check instead of full-line " of "
rules1, _ = _extract_similar_and_exceptions(["T1-PE01 similar to T1-PE02 (mirror of T1-PE01)"])
rules2, _ = _extract_similar_and_exceptions(["Plan of T1-PE01 similar to T1-PE02"])
rules3, _ = _extract_similar_and_exceptions(["T1-PE02 same as T1-PE01"])

print(json.dumps({
    "i_elevs": disc_i["elevatorIds"],
    "i_contract": disc_i["contractElevatorIds"],
    "g_cat": disc_g["sheetCategory"],
    "g_subs": disc_g["subViews"],
    "g_elevs": disc_g["elevatorIds"],
    "mt1": _contains_gsheet_cue(mt1),
    "mt2": _contains_gsheet_cue(mt2),
    "p1": rules1[0]["primaryLiftId"] if rules1 else None,
    "p2": rules2[0]["primaryLiftId"] if rules2 else None,
    "p3": rules3[0]["primaryLiftId"] if rules3 else None,
}))
`;
      const { stdout } = await execFileAsync(pythonExe, ['-c', pyScript, workDir], {
        cwd: PYTHON_DIR,
        env: { ...process.env, PYTHONUNBUFFERED: '1' },
        windowsHide: true,
      });
      const res = JSON.parse(String(stdout).trim()) as {
        i_elevs: string[];
        i_contract: string[];
        g_cat: string;
        g_subs: string[];
        g_elevs: string[];
        mt1: boolean;
        mt2: boolean;
        p1: string | null;
        p2: string | null;
        p3: string | null;
      };
      assert.deepEqual(res.i_elevs, ['T1-PE01']);
      assert.deepEqual(res.i_contract, ['T1-PE01', 'T1-PE02', 'T1-PE03']);
      assert.equal(res.g_cat, 'G_SHEET');
      assert.deepEqual(res.g_subs, ['TECH_SPEC_TABLE']);
      assert.deepEqual(res.g_elevs, ['T1-PE01', 'T1-PE02', 'T1-PE03', 'T1-PE04']);
      assert.equal(res.mt1, true);
      assert.equal(res.mt2, true);
      assert.equal(res.p1, 'T1-PE01');
      assert.equal(res.p2, 'T1-PE01');
      assert.equal(res.p3, 'T1-PE01');
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('handles body SAP isolation, abbreviations stop on Similar To, trusted-slot IDs, G_SHEETS_ONLY index exclusion, and dot ranges', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-disc-fix02-'));
    try {
      const pyScript = `
import json, sys
from pathlib import Path
import ezdxf
sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})
from dwg.discovery import (
    _extract_similar_and_exceptions,
    discover_single_dxf_sheet,
    expand_dwg_lift_ranges,
    run_dwg_discovery,
    strip_abbrev_blocks,
)

work = Path(sys.argv[1])

def make_border(doc):
    b = doc.blocks.new("Border")
    b.add_lwpolyline([(0, 0), (841, 0), (841, 594), (0, 594)], close=True)
    doc.modelspace().add_blockref("Border", insert=(0, 0))

confirmed = [
    {"canonicalId": "T1-PE01", "sapNumbers": ["46296785"], "aliases": []},
    {"canonicalId": "T1-PE02", "sapNumbers": ["46296786"], "aliases": []},
    {"canonicalId": "T1-PE03", "sapNumbers": ["46296787"], "aliases": []},
]

# Body-SAP-only diagram (no lift token in body, SAP 46296786 under Equipment number in body)
doc_sap = ezdxf.new("R2010")
make_border(doc_sap)
ms = doc_sap.modelspace()
ms.add_text("CAR AND SHAFT PLAN", dxfattribs={"height": 3.5}).set_placement((120, 420))
ms.add_text("Equipment number: 46296786", dxfattribs={"height": 3.0}).set_placement((120, 390))
ms.add_text("Equipment number(s)", dxfattribs={"height": 3.0}).set_placement((600, 120))
ms.add_text("46296785, 46296786, 46296787", dxfattribs={"height": 2.5}).set_placement((600, 100))
ms.add_text("Drg no T-200-I-3", dxfattribs={"height": 3.0}).set_placement((600, 60))
p_sap = work / "T-200-I-3.dxf"
doc_sap.saveas(p_sap)
disc_sap = discover_single_dxf_sheet({
    "pageNumber": 1,
    "originalFilename": "T-200-I-3.dxf",
    "dxfPath": str(p_sap),
    "confirmedRoster": confirmed,
})

# DRAWING INDEX mentioning "G-1 Technical Specification" must be excluded from G_SHEETS_ONLY
doc_idx = ezdxf.new("R2010")
make_border(doc_idx)
mi = doc_idx.modelspace()
mi.add_text("DRAWING INDEX", dxfattribs={"height": 6.0}).set_placement((100, 500))
mi.add_text("G-1 Technical Specification", dxfattribs={"height": 3.5}).set_placement((100, 450))
p_idx = work / "index.dxf"
doc_idx.saveas(p_idx)
gsheet_scan = run_dwg_discovery({
    "mode": "G_SHEETS_ONLY",
    "sheets": [{"pageNumber": 1, "originalFilename": "index.dxf", "dxfPath": str(p_idx)}],
})

# strip_abbrev_blocks preserves subsequent Similar To line
after_abbrev = strip_abbrev_blocks([
    "ABBREVIATIONS USED:",
    "WW - SHAFT WIDTH",
    "T1-PE01 similar to T1-PE02",
])

# Similar To prose without lift IDs emits zero rules
no_lift_rules, _ = _extract_similar_and_exceptions(["Finish similar to approved sample"])

print(json.dumps({
    "bodySapElevs": disc_sap["elevatorIds"],
    "bodySapContract": disc_sap["contractElevatorIds"],
    "gIndexCount": len(gsheet_scan["scan"]["gSheetPages"]),
    "afterAbbrev": after_abbrev,
    "trustedSlot": expand_dwg_lift_ranges("L1, L2, P1, LIFT-1", trusted_slot=True),
    "noLiftRules": len(no_lift_rules),
    "dotRange": expand_dwg_lift_ranges("TB-GL01..TB-GL04"),
}))
`;
      const { stdout } = await execFileAsync(pythonExe, ['-c', pyScript, workDir], {
        cwd: PYTHON_DIR,
        env: { ...process.env, PYTHONUNBUFFERED: '1' },
        windowsHide: true,
      });
      const res = JSON.parse(String(stdout).trim()) as {
        bodySapElevs: string[];
        bodySapContract: string[];
        gIndexCount: number;
        afterAbbrev: string[];
        trustedSlot: string[];
        noLiftRules: number;
        dotRange: string[];
      };
      assert.deepEqual(res.bodySapElevs, ['T1-PE02']);
      assert.deepEqual(res.bodySapContract, ['T1-PE02', 'T1-PE01', 'T1-PE03']);
      assert.equal(res.gIndexCount, 0);
      assert.deepEqual(res.afterAbbrev, ['T1-PE01 similar to T1-PE02']);
      assert.deepEqual([...res.trustedSlot].sort(), ['L1', 'L2', 'LIFT-1', 'P1']);
      assert.equal(res.noLiftRules, 0);
      assert.deepEqual(res.dotRange, ['TB-GL01', 'TB-GL02', 'TB-GL03', 'TB-GL04']);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('extracts hyphen-SAP lift IDs cleanly without space-prefixed SAP pollution and disambiguates duplicate layout codes', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-disc-sap-lay-'));
    try {
      const pyScript = `
import json, sys
from pathlib import Path
import ezdxf
sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})
from dwg.discovery import expand_dwg_lift_ranges, _extract_sap_map_from_lines, run_dwg_discovery

work = Path(sys.argv[1])
sap_line = "TOP CLEARANCES: L3-45922003, L4-45922004/L1-45922001, L2-45922002 (Mirror Image)"
noisy_lines = [
    sap_line,
    "WW L2-45922002",
    "CAR L3-45922003",
    "KCE L1-45922001",
    "HT L1-45922001",
]
lifts = expand_dwg_lift_ranges(sap_line, trusted_slot=True)
sap_map = _extract_sap_map_from_lines(noisy_lines, lifts)

# Multi-layout DXF with right-hand Builder Note above Equipment Number and duplicated A-1 Drg no on A-2
doc = ezdxf.new("R2010")
msp = doc.modelspace()
msp.add_text("AUTHORITY VIEW", dxfattribs={"height": 200}).set_placement((0, 0))
tb = doc.blocks.new("Title_Block")
tb.add_lwpolyline([(0, 0), (841, 0), (841, 594), (0, 594)], close=True)

g1 = doc.layouts.new("G-1")
g1.dxf.taborder = 1
g1.dxf.paper_width = 841.0
g1.dxf.paper_height = 594.0
g1.add_blockref("Title_Block", insert=(0, 0))
g1.add_text("TECHNICAL SPECIFICATION FOR ELEVATOR", dxfattribs={"height": 4}).set_placement((28, 570))
g1.add_text("L1, L2, L3, L4", dxfattribs={"height": 4}).set_placement((142, 570))
g1.add_text("All the items marked with * should be provided by Builder", dxfattribs={"height": 3}).set_placement((211, 564))
g1.add_text("Equipment Number", dxfattribs={"height": 3}).set_placement((28, 560))
g1.add_text("45922001, 45922002, 45922003, 45922004", dxfattribs={"height": 3}).set_placement((142, 560))
g1.add_text("T-0008155383-01-40-G-1", dxfattribs={"height": 3}).set_placement((715, 15))
g1.add_text("GENERAL DRAWING", dxfattribs={"height": 4}).set_placement((715, 43))

a1 = doc.layouts.new("A-1")
a1.dxf.taborder = 2
a1.dxf.paper_width = 841.0
a1.dxf.paper_height = 594.0
a1.add_blockref("Title_Block", insert=(0, 0))
a1.add_text("T-0008155383-01-40-A-1", dxfattribs={"height": 3}).set_placement((715, 15))
a1.add_text("LAYOUT FOR AUTHORITY APPROVAL", dxfattribs={"height": 4}).set_placement((715, 43))
v1 = a1.add_viewport(center=(420.5, 297.0), size=(841.0, 594.0), view_center_point=(0.0, 0.0), view_height=2000.0)
v1.dxf.status = 2

a2 = doc.layouts.new("A-2")
a2.dxf.taborder = 3
a2.dxf.paper_width = 841.0
a2.dxf.paper_height = 594.0
a2.add_blockref("Title_Block", insert=(0, 0))
a2.add_text("T-0008155383-01-40-A-1", dxfattribs={"height": 3}).set_placement((715, 15))
a2.add_text("LAYOUT FOR AUTHORITY APPROVAL", dxfattribs={"height": 4}).set_placement((715, 43))
v2 = a2.add_viewport(center=(420.5, 297.0), size=(841.0, 594.0), view_center_point=(0.0, 0.0), view_height=2000.0)
v2.dxf.status = 2

p = work / "multi_disc.dxf"
doc.saveas(p)

gs = run_dwg_discovery({
    "mode": "G_SHEETS_ONLY",
    "sheets": [
        {"pageNumber": 1, "originalFilename": "multi.dxf • G-1", "dxfPath": str(p), "layoutName": "G-1"},
        {"pageNumber": 2, "originalFilename": "multi.dxf • A-1", "dxfPath": str(p), "layoutName": "A-1"},
        {"pageNumber": 3, "originalFilename": "multi.dxf • A-2", "dxfPath": str(p), "layoutName": "A-2"},
    ],
})
full = run_dwg_discovery({
    "mode": "FULL",
    "sheets": [
        {"pageNumber": 1, "originalFilename": "multi.dxf • G-1", "dxfPath": str(p), "layoutName": "G-1"},
        {"pageNumber": 2, "originalFilename": "multi.dxf • A-1", "dxfPath": str(p), "layoutName": "A-1"},
        {"pageNumber": 3, "originalFilename": "multi.dxf • A-2", "dxfPath": str(p), "layoutName": "A-2"},
    ],
})

print(json.dumps({
    "lifts": lifts,
    "sapMap": sap_map,
    "gElevs": gs["scan"]["detectedElevators"],
    "gPages": len(gs["scan"]["gSheetPages"]),
    "fullCodes": [pg["sheetCode"] for pg in full["pages"]],
}))
`;
      const { stdout } = await execFileAsync(pythonExe, ['-c', pyScript, workDir], {
        cwd: PYTHON_DIR,
        env: { ...process.env, PYTHONUNBUFFERED: '1' },
        windowsHide: true,
      });
      const res = JSON.parse(String(stdout).trim()) as {
        lifts: string[];
        sapMap: Record<string, string>;
        gElevs: string[];
        gPages: number;
        fullCodes: string[];
      };
      assert.deepEqual([...res.lifts].sort(), ['L1', 'L2', 'L3', 'L4']);
      assert.deepEqual(res.sapMap, {
        L1: '45922001',
        L2: '45922002',
        L3: '45922003',
        L4: '45922004',
      });
      assert.equal(res.gPages, 1);
      assert.deepEqual([...res.gElevs].sort(), ['L1', 'L2', 'L3', 'L4']);
      assert.deepEqual(res.fullCodes, ['G-1', 'A-1', 'A-2']);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('prefers official TB sheet code over stale title text while keeping B-series Floor Charts classified as FLOOR_CHART', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-disc-tiebreak-'));
    try {
      const pyScript = `
import json, sys
from pathlib import Path
import ezdxf
sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})
from dwg.discovery import run_dwg_discovery

work = Path(sys.argv[1])

def make_doc():
    doc = ezdxf.new("R2010")
    border = doc.blocks.new("Border")
    border.add_lwpolyline([(0, 0), (1000, 0), (1000, 700), (0, 700)], close=True)
    doc.modelspace().add_blockref("Border", insert=(0, 0))
    return doc

# I-3 with stale "LAYOUT FOR AUTHORITY APPROVAL" title text
d1 = make_doc()
m1 = d1.modelspace()
m1.add_text("Drg no T-200-I-3", dxfattribs={"height": 3.5}).set_placement((700, 80))
m1.add_text("LAYOUT FOR AUTHORITY APPROVAL", dxfattribs={"height": 3.5}).set_placement((700, 120))
p1 = work / "T-200-I-3.dxf"
d1.saveas(p1)

# B-5 Floor Chart with "LAYOUT FOR BUILDER" title text
d2 = make_doc()
m2 = d2.modelspace()
m2.add_text("Drg no T-200-B-5", dxfattribs={"height": 3.5}).set_placement((700, 80))
m2.add_text("LAYOUT FOR BUILDER", dxfattribs={"height": 3.5}).set_placement((700, 120))
m2.add_text("Floor NO", dxfattribs={"height": 3.0}).set_placement((120, 620))
m2.add_text("Floor Mark", dxfattribs={"height": 3.0}).set_placement((240, 620))
m2.add_text("Floor Distance", dxfattribs={"height": 3.0}).set_placement((360, 620))
p2 = work / "T-200-B-5.dxf"
d2.saveas(p2)

res = run_dwg_discovery({
    "mode": "FULL",
    "sheets": [
        {"pageNumber": 1, "originalFilename": "T-200-I-3.dxf", "dxfPath": str(p1)},
        {"pageNumber": 2, "originalFilename": "T-200-B-5.dxf", "dxfPath": str(p2)},
    ],
})
print(json.dumps({
    "cats": [pg["sheetCategory"] for pg in res["pages"]],
}))
`;
      const { stdout } = await execFileAsync(pythonExe, ['-c', pyScript, workDir], {
        cwd: PYTHON_DIR,
        env: { ...process.env, PYTHONUNBUFFERED: '1' },
        windowsHide: true,
      });
      const res = JSON.parse(String(stdout).trim()) as { cats: string[] };
      assert.deepEqual(res.cats, ['I_SHEET', 'FLOOR_CHART']);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('prefers Drg no slot over reference-drawing table, classifies LANDING SIGNALIZATION DRAWING, and expands multi-line MTEXT DESCRIPTION OF ITEMS', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-msl-mtext-'));
    try {
      const pyScript = `
import json, sys
from pathlib import Path
import ezdxf
sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})
from dwg.discovery import run_dwg_discovery
from dwg.flattener import flatten_dxf_sheet
from dwg.extractors import extract_dwg_msl_and_landing

work = Path(sys.argv[1])

def make_doc():
    doc = ezdxf.new("R2010")
    border = doc.blocks.new("Border")
    border.add_lwpolyline([(0, 0), (1000, 0), (1000, 700), (0, 700)], close=True)
    doc.modelspace().add_blockref("Border", insert=(0, 0))
    return doc

# 1. SL L-1 with B-3 reference table above Drg no slot
d_l1 = make_doc()
ml = d_l1.modelspace()
ml.add_text("T-0006639024-03-10-B-3_A", dxfattribs={"height": 3.0}).set_placement((900, 185))
ml.add_text("Drawing title", dxfattribs={"height": 3.0}).set_placement((850, 55))
ml.add_text("LANDING DRAWING", dxfattribs={"height": 3.5}).set_placement((850, 42))
ml.add_text("Drg no", dxfattribs={"height": 3.0}).set_placement((850, 22))
ml.add_text("T-0006639024-03-10-L-1", dxfattribs={"height": 3.5}).set_placement((850, 8))
ml.add_text("DESCRIPTION OF ITEMS", dxfattribs={"height": 4.0}).set_placement((200, 220))
mt_l1 = ml.add_mtext(
    "1 Button Round surface with braille\\P2 Display Dot Matrix\\P3 Faceplate Silver brushed StSt with AFP-ST4AFP",
    dxfattribs={"char_height": 3.0, "insert": (200, 200)},
)
p_l1 = work / "sl_l1.dxf"
d_l1.saveas(p_l1)

# 2. Approved L-Drawing titled "LANDING SIGNALIZATION DRAWING" with COP revision history
d_la = make_doc()
ma = d_la.modelspace()
ma.add_text("COP button updated", dxfattribs={"height": 3.0}).set_placement((840, 140))
ma.add_text("Drawing title", dxfattribs={"height": 3.0}).set_placement((850, 55))
ma.add_text("LANDING SIGNALIZATION DRAWING", dxfattribs={"height": 3.5}).set_placement((850, 42))
ma.add_text("Drg no", dxfattribs={"height": 3.0}).set_placement((850, 22))
ma.add_text("KONE-L-Drawing-01", dxfattribs={"height": 3.5}).set_placement((850, 8))
p_la = work / "app_l.dxf"
d_la.saveas(p_la)

# 3. COP S-1 drawing with valueless items (2 Intercom, 7 mini USB) and AFP-ST4AFP finish code
d_s1 = make_doc()
ms = d_s1.modelspace()
ms.add_text("Drawing title", dxfattribs={"height": 3.0}).set_placement((850, 55))
ms.add_text("COP DRAWING", dxfattribs={"height": 3.5}).set_placement((850, 42))
ms.add_text("Drg no", dxfattribs={"height": 3.0}).set_placement((850, 22))
ms.add_text("T-0006639024-03-10-S-1", dxfattribs={"height": 3.5}).set_placement((850, 8))
ms.add_text("DESCRIPTION OF ITEMS", dxfattribs={"height": 4.0}).set_placement((600, 410))
ms.add_mtext(
    "1 Display 10.4 inch vertical Media LCD\\P2 Intercom\\P5 Faceplate Silver brushed StSt with AFP-ST4AFP\\P7 mini USB",
    dxfattribs={"char_height": 3.0, "insert": (600, 390)},
)
p_s1 = work / "sl_s1.dxf"
d_s1.saveas(p_s1)

disc = run_dwg_discovery({
    "mode": "FULL",
    "sheets": [
        {"pageNumber": 1, "originalFilename": "sl_l1.dxf", "dxfPath": str(p_l1)},
        {"pageNumber": 2, "originalFilename": "app_l.dxf", "dxfPath": str(p_la)},
        {"pageNumber": 3, "originalFilename": "sl_s1.dxf", "dxfPath": str(p_s1)},
    ],
})

l1_params, _ = extract_dwg_msl_and_landing(flatten_dxf_sheet(p_l1), 1, ["FL1"], sheet_category="LANDING_DRAWING", sub_views=["LANDING_OPENING_VIEW"])
s1_params, _ = extract_dwg_msl_and_landing(flatten_dxf_sheet(p_s1), 3, ["FL1"], sheet_category="COP_DRAWING", sub_views=["COP_PANEL_VIEW"])

print(json.dumps({
    "codes": [pg["sheetCode"] for pg in disc["pages"]],
    "cats": [pg["sheetCategory"] for pg in disc["pages"]],
    "l1Items": {p["canonicalKey"]: p["rawValue"] for p in l1_params},
    "s1Items": {p["canonicalKey"]: p["rawValue"] for p in s1_params},
}))
`;
      const { stdout } = await execFileAsync(pythonExe, ['-c', pyScript, workDir], {
        cwd: PYTHON_DIR,
        env: { ...process.env, PYTHONUNBUFFERED: '1' },
        windowsHide: true,
      });
      const res = JSON.parse(String(stdout).trim()) as {
        codes: Array<string | null>;
        cats: string[];
        l1Items: Record<string, string>;
        s1Items: Record<string, string>;
      };
      assert.equal(res.codes[0], 'L-1');
      assert.equal(res.codes[2], 'S-1');
      assert.deepEqual(res.cats, ['LANDING_DRAWING', 'LANDING_DRAWING', 'COP_DRAWING']);
      assert.equal(res.l1Items.item_1_button, 'Round surface with braille');
      assert.equal(res.l1Items.item_2_display, 'Dot Matrix');
      assert.equal(res.l1Items.item_3_faceplate, 'Silver brushed StSt with AFP-ST4AFP');
      assert.equal(res.s1Items.item_1_display, '10.4 inch vertical Media LCD');
      assert.equal(res.s1Items.item_2_intercom, 'Present');
      assert.equal(res.s1Items.item_5_faceplate, 'Silver brushed StSt with AFP-ST4AFP');
      assert.equal(res.s1Items.item_7_mini_usb, 'Present');
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('detects ASCII G-sheet cues straddling a 1 MiB chunk boundary and flattens Binary DXFs only once', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-disc-opt03-'));
    try {
      const pyScript = `
import json, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})
import dwg.discovery as disc
from dwg.flattener import DwgTextAtom, FlattenedDwgSheet

work = Path(sys.argv[1])

# 1. ASCII DXF with "TECHNICAL SPECIFICATION" straddling the 1 MiB chunk boundary
boundary_path = work / "boundary.dxf"
pad_len = (1024 * 1024) - 10
with boundary_path.open("wb") as fh:
    fh.write(b"0\\nSECTION\\n" + b"X" * pad_len + b"TECHNICAL SPECIFICATION FOR ELEVATOR\\n0\\nEOF\\n")
ascii_hit = disc._quick_is_gsheet_candidate({"dxfPath": str(boundary_path), "originalFilename": "sheet_01.dxf"})

# Also verify non-matching ASCII DXF returns False
miss_path = work / "miss.dxf"
miss_path.write_bytes(b"0\\nSECTION\\n" + b"Y" * 1024 + b"\\n0\\nEOF\\n")
ascii_miss = disc._quick_is_gsheet_candidate({"dxfPath": str(miss_path), "originalFilename": "sheet_02.dxf"})

# VER-001: Verify MTEXT \P and double-space / font-code cues still trigger candidate detection
bs = chr(92).encode("ascii")
mtext_cue_path = work / "mtext_cue.dxf"
mtext_cue_path.write_bytes(b"0\\nSECTION\\n{" + bs + b"fArial;TECHNICAL}" + bs + b"PSPECIFICATION  FOR\\n0\\nEOF\\n")
ascii_mtext_hit = disc._quick_is_gsheet_candidate({"dxfPath": str(mtext_cue_path), "originalFilename": "sheet_03.dxf"})

split_rated_path = work / "split_rated.dxf"
split_rated_path.write_bytes(b"0\\nSECTION\\nRATED  LOAD\\n" + b"Z" * 1024 + b"\\nRATED" + bs + b"PSPEED\\n0\\nEOF\\n")
ascii_split_rated_hit = disc._quick_is_gsheet_candidate({"dxfPath": str(split_rated_path), "originalFilename": "sheet_04.dxf"})

# Cross-ref note must still be ignored
xref_path = work / "xref_cue.dxf"
xref_path.write_bytes(b"0\\nSECTION\\nSEE TECHNICAL SPECIFICATION FOR DETAILS\\n0\\nEOF\\n")
ascii_xref_miss = disc._quick_is_gsheet_candidate({"dxfPath": str(xref_path), "originalFilename": "sheet_05.dxf"})

# 2. Binary DXF G-sheet calls flatten_dxf_sheet only once inside _discover_dxf_group_gsheets
bin_path = work / "bin_gsheet.dxf"
bin_path.write_bytes(b"AutoCAD Binary DXF\\r\\n\\x1a\\x00" + b"\\x00" * 64)

flatten_calls = 0
orig_flatten = disc.flatten_dxf_sheet
def fake_flatten(dxf_path, layout_name=None, doc=None):
    global flatten_calls
    flatten_calls += 1
    return FlattenedDwgSheet(
        dxf_path=str(dxf_path),
        dwg_version="AC1024",
        insunits=4,
        layout_names=[],
        frame_bbox=(0.0, 0.0, 1000.0, 700.0),
        frame_source="BLOCK:Border",
        text_atoms=[
            DwgTextAtom(
                text="TECHNICAL SPECIFICATION FOR ELEVATOR",
                raw_text="TECHNICAL SPECIFICATION FOR ELEVATOR",
                source="TEXT",
                x=100.0,
                y=630.0,
                nx=0.1,
                ny=0.1,
                height_norm=0.01,
                rotation_deg=0.0,
                layer="0",
                block_path="",
                in_frame=True,
                occluded_by_wipeout=False,
            )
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

disc.flatten_dxf_sheet = fake_flatten
try:
    res, fails = disc._discover_dxf_group_gsheets([
        {"pageNumber": 1, "originalFilename": "sheet_bin.dxf", "dxfPath": str(bin_path)}
    ])
finally:
    disc.flatten_dxf_sheet = orig_flatten

print(json.dumps({
    "asciiHit": ascii_hit,
    "asciiMiss": ascii_miss,
    "asciiMtextHit": ascii_mtext_hit,
    "asciiSplitRatedHit": ascii_split_rated_hit,
    "asciiXrefMiss": ascii_xref_miss,
    "flattenCalls": flatten_calls,
    "discoveredCount": len(res),
    "failCount": len(fails),
}))
`;
      const { stdout } = await execFileAsync(pythonExe, ['-c', pyScript, workDir], {
        cwd: PYTHON_DIR,
        env: { ...process.env, PYTHONUNBUFFERED: '1' },
        windowsHide: true,
      });
      const res = JSON.parse(String(stdout).trim()) as {
        asciiHit: boolean;
        asciiMiss: boolean;
        asciiMtextHit: boolean;
        asciiSplitRatedHit: boolean;
        asciiXrefMiss: boolean;
        flattenCalls: number;
        discoveredCount: number;
        failCount: number;
      };
      assert.equal(res.asciiHit, true);
      assert.equal(res.asciiMiss, false);
      assert.equal(res.asciiMtextHit, true);
      assert.equal(res.asciiSplitRatedHit, true);
      assert.equal(res.asciiXrefMiss, false);
      assert.equal(res.flattenCalls, 1, 'Binary DXF must be flattened exactly once');
      assert.equal(res.discoveredCount, 1);
      assert.equal(res.failCount, 0);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });
});
