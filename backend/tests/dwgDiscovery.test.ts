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
});
