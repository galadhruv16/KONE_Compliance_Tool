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
  SheetDiscoveryInput,
  SheetDiscoveryWorker,
} from '../src/services/gads/sheetDiscovery.service.js';
import {
  PythonSpecExtractionWorker,
  SpecExtractionInput,
  SpecExtractionWorker,
} from '../src/services/gads/specExtraction.service.js';
import { GadWorkspaceStore } from '../src/services/gads/workspace.store.js';
import { GadPageDiscovery, GadPageTriageState, GadSheetCategory } from '../src/types/gad.js';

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

describe('GAD-F7 Python Spec, Dimension, Floor-Chart & Digital Annotation Extractor', () => {
  const tempRoots: string[] = [];

  after(async () => {
    await Promise.all(
      tempRoots.map((dir) => fs.rm(dir, { recursive: true, force: true }))
    );
  });

  it('extracts multi-column G-1 specs, dimension callouts, split/combined floor charts, and digital annotations with context', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-f7-py-'));
    tempRoots.push(tmpDir);
    const slPdfPath = path.join(tmpDir, 'sl_specs.pdf');
    const appPdfPath = path.join(tmpDir, 'approved_specs.pdf');

    const pyExe = path.resolve(process.cwd(), 'python/.venv/Scripts/python.exe');
    const pyScript = `
import fitz, sys

sl_path, app_path = sys.argv[1], sys.argv[2]

def make_base_page(doc):
    pg = doc.new_page(width=1190, height=842)
    shape = pg.new_shape()
    shape.draw_rect(fitz.Rect(20, 20, 1170, 822))
    shape.finish(color=(0, 0, 0), width=1.0)
    shape.commit()
    return pg

sl = fitz.open()
# Page 1: G-1 Multi-column spec table
p1 = make_base_page(sl)
p1.insert_text((36, 40), "TECHNICAL SPECIFICATION FOR ELEVATOR", fontsize=9)
p1.insert_text((36, 60), "Equipment Number", fontsize=8)
p1.insert_text((198, 60), "TE1", fontsize=8)
p1.insert_text((286, 60), "TE2", fontsize=8)
rows = [
    (80, "Safety code", "EN81-20:2020", "EN81-20:2020"),
    (100, "KONE product type", "PT20/40-19", "PT29/40-19"),
    (120, "Rated load", "1360 kg", "1972 kg"),
    (140, "Rated speed", "2.50 m/s", "2.50 m/s"),
    (160, "Travel", "50500 mm", "50500 mm"),
    (180, "Car internal height", "2600 mm", "2600 mm"),
]
for y, lbl, v1, v2 in rows:
    p1.insert_text((36, y), lbl, fontsize=8)
    p1.insert_text((198, y), v1, fontsize=8)
    p1.insert_text((286, y), v2, fontsize=8)
p1.insert_text((450, 200), "5100 SH", fontsize=10)
p1.insert_text((450, 240), "2100 PH", fontsize=10)
p1.insert_text((450, 280), "Handrail H64R", fontsize=10)
# Extra text tokens so dense native token threshold is cleanly exceeded across sheet
for idx in range(20):
    p1.insert_text((500 + (idx % 4) * 120, 420 + (idx // 4) * 35), f"DETAIL CALLOUT {idx+1}", fontsize=8)

# Page 2: Two side-by-side Split Floor Charts (TE1 & TE2)
p2 = make_base_page(sl)
for strip_idx, (x_base, lift_id, d2) in enumerate([(820, "TE1", "3450"), (990, "TE2", "3450")]):
    p2.insert_text((x_base, 70), "Landing Call And", fontsize=8)
    p2.insert_text((x_base + 70, 70), "KDS330", fontsize=8)
    p2.insert_text((x_base, 90), lift_id, fontsize=8)
    p2.insert_text((x_base + 55, 90), "LANDING NO", fontsize=7)
    p2.insert_text((x_base + 58, 104), "A", fontsize=7)
    p2.insert_text((x_base + 82, 104), "C", fontsize=7)
    p2.insert_text((x_base, 120), "LCS5", fontsize=7)
    p2.insert_text((x_base + 56, 120), "1-3", fontsize=7)
    p2.insert_text((x_base + 82, 120), "-", fontsize=7)
    p2.insert_text((x_base, 145), "FRD", fontsize=7)
    p2.insert_text((x_base + 56, 145), "G", fontsize=7)
    p2.insert_text((x_base + 82, 145), "-", fontsize=7)

    p2.insert_text((x_base, 210), "Floor NO." if strip_idx == 1 else "Floor NO", fontsize=7)
    p2.insert_text((x_base + 42, 210), "A", fontsize=7)
    p2.insert_text((x_base + 62, 210), "Floor Mark", fontsize=7)
    p2.insert_text((x_base + 102, 210), "Floor Distance", fontsize=7)
    stops = [(235, "3", "X", "2", ""), (252, "2", "X", "1", d2), (269, "1", "M", "G", "4200")]
    for sy, fno, sa, fm, fd in stops:
        p2.insert_text((x_base + 6, sy), fno, fontsize=7)
        p2.insert_text((x_base + 42, sy), sa, fontsize=7)
        p2.insert_text((x_base + 66, sy), fm, fontsize=7)
        if fd:
            p2.insert_text((x_base + 105, sy), fd, fontsize=7)
    for idx in range(10):
        p2.insert_text((100, 100 + idx * 25), f"SHAFT NOTE {strip_idx}-{idx}", fontsize=8)
sl.save(sl_path)

# Approved PDF: Page 1 Combined Floor Chart + Adobe FreeText Annotation near 2200 HH
app = fitz.open()
ap1 = make_base_page(app)
ap1.insert_text((420, 300), "2200 HH", fontsize=11)
ap1.insert_text((420, 325), "TE1, TE2 CLEAR DOOR OPENING", fontsize=10)
annot = ap1.add_freetext_annot(fitz.Rect(425, 255, 580, 290), "Customer asks to increase HH to 2400 mm", fontsize=9)
annot.set_info(title="CustomerReviewer", subject="Redline Comment")
annot.update()

x_base = 960
ap1.insert_text((x_base, 70), "Landing Call And", fontsize=8)
ap1.insert_text((x_base + 70, 70), "KDS330", fontsize=8)
ap1.insert_text((x_base, 90), "TE1, TE2", fontsize=8)
ap1.insert_text((x_base + 55, 90), "LANDING NO", fontsize=7)
ap1.insert_text((x_base + 58, 104), "A", fontsize=7)
ap1.insert_text((x_base + 82, 104), "C", fontsize=7)
ap1.insert_text((x_base, 120), "LCS5", fontsize=7)
ap1.insert_text((x_base + 56, 120), "1-3", fontsize=7)
ap1.insert_text((x_base + 82, 120), "-", fontsize=7)
ap1.insert_text((x_base, 210), "Floor NO", fontsize=7)
ap1.insert_text((x_base + 42, 210), "A", fontsize=7)
ap1.insert_text((x_base + 62, 210), "Floor Mark", fontsize=7)
ap1.insert_text((x_base + 102, 210), "Floor Distance", fontsize=7)
for sy, fno, sa, fm, fd in [(235, "3", "X", "2", ""), (252, "2", "X", "1", "3600"), (269, "1", "M", "G", "4200")]:
    ap1.insert_text((x_base + 6, sy), fno, fontsize=7)
    ap1.insert_text((x_base + 42, sy), sa, fontsize=7)
    ap1.insert_text((x_base + 66, sy), fm, fontsize=7)
    if fd:
        ap1.insert_text((x_base + 105, sy), fd, fontsize=7)
for idx in range(15):
    ap1.insert_text((100, 100 + idx * 25), f"APPROVED CONTEXT {idx}", fontsize=8)
app.save(app_path)
`;

    await execFileAsync(pyExe, ['-c', pyScript, slPdfPath, appPdfPath]);

    const worker = new PythonSpecExtractionWorker();
    const out = await worker.extractSpecs({
      slPdfPath,
      approvedPdfPath: appPdfPath,
      slPages: [
        {
          pageNumber: 1,
          sheetCategory: 'G_SHEET',
          sheetCode: 'G-1',
          rotationDeg: 0,
          skewDeg: 0,
          elevatorIds: ['TE1', 'TE2'],
        },
        {
          pageNumber: 2,
          sheetCategory: 'FLOOR_CHART',
          sheetCode: 'B-4',
          rotationDeg: 0,
          skewDeg: 0,
          elevatorIds: ['TE1', 'TE2'],
        },
      ],
      approvedPages: [
        {
          pageNumber: 1,
          sheetCategory: 'FLOOR_CHART',
          sheetCode: 'B-4',
          rotationDeg: 0,
          skewDeg: 0,
          elevatorIds: ['TE1', 'TE2'],
        },
      ],
    });

    assert.strictEqual(out.slPages.length, 2);
    assert.strictEqual(out.approvedPages.length, 1);

    // G-1 Spec Table assertions
    const g1 = out.slPages[0];
    const te1Load = g1.specParams.find(
      (p) => p.canonicalKey === 'rated_load' && p.elevatorScope.includes('TE1')
    );
    const te2Load = g1.specParams.find(
      (p) => p.canonicalKey === 'rated_load' && p.elevatorScope.includes('TE2')
    );
    assert.ok(te1Load && te2Load);
    assert.strictEqual(te1Load.numericValue, 1360);
    assert.strictEqual(te1Load.unit, 'kg');
    assert.strictEqual(te2Load.numericValue, 1972);

    // Dimension & Hardware callouts
    const shDim = g1.dimensionCallouts.find((d) => d.canonicalKey === 'shaft_headroom_sh');
    const hrCallout = g1.dimensionCallouts.find((d) => d.canonicalKey === 'handrail');
    assert.ok(shDim && shDim.numericValue === 5100);
    assert.ok(hrCallout && hrCallout.rawValue.includes('H64R'));

    // Split Floor Charts (SL p2 -> 2 charts: TE1 & TE2)
    const slFcPage = out.slPages[1];
    assert.strictEqual(slFcPage.floorCharts.length, 2);
    assert.deepStrictEqual(slFcPage.floorCharts[0].elevatorIds, ['TE1']);
    assert.deepStrictEqual(slFcPage.floorCharts[1].elevatorIds, ['TE2']);
    assert.strictEqual(slFcPage.floorCharts[0].totalRows, 3);
    assert.strictEqual(slFcPage.floorCharts[0].stops[1].floorDistanceMm, 3450);
    assert.strictEqual(slFcPage.floorCharts[0].stops[2].floorMark, 'G');
    assert.ok(slFcPage.floorCharts[0].stops[2].landingDevices.includes('FRD'));

    // Combined Approved Floor Chart (p1 -> 1 chart covering TE1, TE2 with 3600 mm delta + Adobe FreeText annot)
    const appFcPage = out.approvedPages[0];
    assert.strictEqual(appFcPage.floorCharts.length, 1);
    assert.deepStrictEqual(appFcPage.floorCharts[0].elevatorIds, ['TE1', 'TE2']);
    assert.strictEqual(appFcPage.floorCharts[0].stops[1].floorDistanceMm, 3600);
    assert.strictEqual(appFcPage.digitalAnnotations.length, 1);
    assert.strictEqual(appFcPage.digitalAnnotations[0].subtype, 'FreeText');
    assert.ok(appFcPage.digitalAnnotations[0].content.includes('2400 mm'));
    assert.ok(
      appFcPage.digitalAnnotations[0].nearestCadContext.some((c) => c.includes('2200 HH'))
    );
  });

  it('discovers L/M/S sheet categories and extracts Description of Items, COP widths, and excludes date DD noise', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-f7-msl-'));
    tempRoots.push(tmpDir);
    const slPdfPath = path.join(tmpDir, 'sl_msl.pdf');
    const appPdfPath = path.join(tmpDir, 'app_msl.pdf');

    const pyExe = path.resolve(process.cwd(), 'python/.venv/Scripts/python.exe');
    const pyScript = `
import fitz, json, pathlib, sys
sys.path.insert(0, ${JSON.stringify(path.resolve(process.cwd(), 'python'))})
import sheet_discovery as sd
import spec_extractor as se

sl_path, app_path = sys.argv[1], sys.argv[2]

def build_msl(path, is_app):
    doc = fitz.open()
    # P1: L-1 Landing Drawing
    p1 = doc.new_page(width=1190, height=842)
    p1.insert_text((950, 790), "LANDING DRAWING\\nT-0009440925-04-60-L-1", fontsize=9)
    p1.insert_text((650, 740), "Equipment number: T3-PE01,T3-PE02", fontsize=8)
    p1.insert_text((180, 620), "DESCRIPTION OF ITEMS", fontsize=9)
    p1.insert_text((180, 645), "1 Button", fontsize=8)
    p1.insert_text((310, 645), "Round surface with braille", fontsize=8)
    p1.insert_text((180, 665), "3 Faceplate", fontsize=8)
    p1.insert_text((310, 665), "Silver brushed StSt with AFP-ST4AFP", fontsize=8)
    p1.insert_text((310, 682), "FRD AE", fontsize=8)

    # P2: M-1 Car Interior Drawing (includes 28dd.26 date noise & Trap door)
    p2 = doc.new_page(width=1190, height=842)
    p2.insert_text((950, 790), "CAR INTERIOR DRAWING\\nT-0009440925-04-60-M-1", fontsize=9)
    p2.insert_text((650, 740), "Equipment number: T3-PE01", fontsize=8)
    p2.insert_text((220, 420), "BB=1700", fontsize=10)
    p2.insert_text((100, 300), "CH=2600", fontsize=10)
    p2.insert_text((980, 720), "28dd.26", fontsize=9)
    p2.insert_text((180, 490), "VIEW A", fontsize=9)
    p2.insert_text((440, 490), "VIEW B", fontsize=9)
    p2.insert_text((160, 560), "REFLECTED CEILING PLAN", fontsize=8)
    if is_app:
        p2.insert_text((200, 320), "COP", fontsize=9)
        p2.insert_text((220, 595), "Trap door", fontsize=8)
    else:
        p2.insert_text((455, 320), "COP", fontsize=9)
    p2.insert_text((600, 510), "DESCRIPTION OF ITEMS", fontsize=9)
    p2.insert_text((600, 530), "5 Side Wall", fontsize=8)
    p2.insert_text((730, 530), "PP10FT Pure white fine textured Painted steel", fontsize=8)
    if is_app:
        p2.insert_text((600, 550), "Refer note *1 marked on T1 document.", fontsize=8)

    # P3: S-1 COP Drawing
    p3 = doc.new_page(width=1190, height=842)
    p3.insert_text((950, 790), "COP DRAWING\\nT-0009440925-04-60-S-1", fontsize=9)
    p3.insert_text((650, 740), "Equipment number: T3-PE01", fontsize=8)
    p3.insert_text((230, 120), "Main COP", fontsize=9)
    p3.insert_text((240, 145), "325" if is_app else "225", fontsize=9)
    p3.insert_text((550, 120), "Ext. COP", fontsize=9)
    p3.insert_text((560, 145), "325" if is_app else "225", fontsize=9)
    p3.insert_text((730, 180), "DESCRIPTION OF ITEMS", fontsize=9)
    p3.insert_text((730, 200), "4 Key switch", fontsize=8)
    p3.insert_text((840, 200), "ATS C;OCL AF;OCV AF;" if is_app else "ATS C;OCL AF;OCV AF;FRD AE;", fontsize=8)
    doc.save(path)
    doc.close()

build_msl(sl_path, False)
build_msl(app_path, True)

disc_in = pathlib.Path(sl_path).with_name("disc.json")
disc_in.write_text(json.dumps({
    "pdfPath": app_path,
    "originalName": "app_msl.pdf",
    "pages": [
        {"pageNumber": 1, "rotationDeg": 0, "skewDeg": 0.0, "pageRole": "DRAWING", "sourceKind": "NATIVE_TEXT"},
        {"pageNumber": 2, "rotationDeg": 0, "skewDeg": 0.0, "pageRole": "DRAWING", "sourceKind": "NATIVE_TEXT"},
        {"pageNumber": 3, "rotationDeg": 0, "skewDeg": 0.0, "pageRole": "DRAWING", "sourceKind": "NATIVE_TEXT"},
    ],
}), encoding="utf-8")
disc_out = sd.discover_pages(disc_in)
cats = [p["sheetCategory"] for p in disc_out["pages"]]
assert cats == ["LANDING_DRAWING", "CAR_INTERIOR_DRAWING", "COP_DRAWING"], cats
assert any("Refer note *1" in n for n in disc_out["pages"][1]["exceptionNotes"])

ext = se.extract_project_specs({
    "slPdfPath": sl_path,
    "approvedPdfPath": app_path,
    "slPages": [{"pageNumber": i+1, "sheetCategory": cats[i], "sheetCode": ["L-1","M-1","S-1"][i], "rotationDeg": 0, "skewDeg": 0.0, "elevatorIds": ["T3-PE01"]} for i in range(3)],
    "approvedPages": [{"pageNumber": i+1, "sheetCategory": cats[i], "sheetCode": ["L-1","M-1","S-1"][i], "rotationDeg": 0, "skewDeg": 0.0, "elevatorIds": ["T3-PE01"]} for i in range(3)],
})
app_p2 = ext["approvedPages"][1]
sl_p2 = ext["slPages"][1]
assert not any(c["canonicalKey"] == "car_depth_dd" for c in app_p2["dimensionCallouts"]), "Must exclude 28dd.26 date noise"
assert any(s["canonicalKey"] == "cop_wall_position" and "VIEW A" in s["rawValue"] for s in app_p2["specParams"])
assert any(s["canonicalKey"] == "cop_wall_position" and "VIEW B" in s["rawValue"] for s in sl_p2["specParams"])
assert any(s["canonicalKey"] == "ceiling_trap_door" and s["rawValue"] == "Trap door" for s in app_p2["specParams"])
assert any(s["canonicalKey"] == "cop_main_width_mm" and s["numericValue"] == 325 for s in ext["approvedPages"][2]["specParams"])
assert any(s["canonicalKey"] == "cop_main_width_mm" and s["numericValue"] == 225 for s in ext["slPages"][2]["specParams"])
`;
    await execFileAsync(pyExe, ['-c', pyScript, slPdfPath, appPdfPath]);
  });

  it('extracts grouped G-sheet columns without neighbor bleed, EN81-20 clearances, relocated reaction loads, and split Floor NO charts', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-f7-asym-'));
    tempRoots.push(tmpDir);
    const pdfPath = path.join(tmpDir, 'asymmetric_entities.pdf');
    const pyExe = path.resolve(process.cwd(), 'python/.venv/Scripts/python.exe');

    const pyScript = `
import fitz, sys, os, json
from pathlib import Path
sys.path.insert(0, os.path.abspath("python"))
import sheet_discovery as sd
import spec_extractor as se

out_pdf = sys.argv[1]
doc = fitz.open()

# p1: 2-column G-sheet right next to Important Information block + bottom title block
p1 = doc.new_page(width=1190, height=842)
p1.insert_text((55, 48), "TECHNICAL SPECIFICATION FOR ELEVATOR", fontsize=8)
p1.insert_text((212, 48), "T1-PE01~2, T1-PE05~6", fontsize=7)
p1.insert_text((302, 48), "T1-PE03, T1-PE04", fontsize=7)
p1.insert_text((55, 62), "Equipment Number", fontsize=8)
p1.insert_text((212, 62), "T1-PE01~2, T1-PE05~6", fontsize=7)
p1.insert_text((302, 62), "T1-PE03, T1-PE04", fontsize=7)
p1.insert_text((55, 82), "Car mass (K)+Car sling mass (T)", fontsize=8)
p1.insert_text((212, 82), "3170 kg", fontsize=8)
p1.insert_text((302, 82), "3288 kg", fontsize=8)
p1.insert_text((55, 98), "No. of floors", fontsize=8)
p1.insert_text((212, 98), "52", fontsize=8)
p1.insert_text((302, 98), "53", fontsize=8)
p1.insert_text((395, 48), "Important information for builders:", fontsize=8)
p1.insert_text((1080, 815), "G-1", fontsize=8)
p1.insert_text((950, 795), "T1-PE01~T1-PE06", fontsize=8)

# p2: A-sheet with EN81-20 HEADROOM & PIT DIMENSIONS
p2 = doc.new_page(width=1190, height=842)
p2.insert_text((890, 440), "HEADROOM & PIT DIMENSIONS", fontsize=8)
p2.insert_text((1000, 455), "ACTUAL", fontsize=7)
p2.insert_text((1070, 455), "MINIMUM", fontsize=7)
p2.insert_text((890, 475), "1.5.2.5.7.1", fontsize=7)
p2.insert_text((1000, 475), "2239 mm", fontsize=7)
p2.insert_text((1070, 475), "500 mm", fontsize=7)
p2.insert_text((890, 495), "8.5.2.5.7.1", fontsize=7)
p2.insert_text((1000, 495), "1229 mm", fontsize=7)
p2.insert_text((1070, 495), "35 mm", fontsize=7)
p2.insert_text((1080, 815), "A-1", fontsize=8)
p2.insert_text((950, 795), "T1-PE01", fontsize=8)

# p3: Relocated I-5 page with Hook check vs Grouped MR Reaction Loads beside OPENINGS
p3 = doc.new_page(width=1190, height=842)
p3.insert_text((420, 620), "MAXIMUM REACTION LOADS", fontsize=8)
p3.insert_text((415, 636), "Equipment Number", fontsize=7)
p3.insert_text((515, 636), "T1-PE01", fontsize=7)
p3.insert_text((575, 636), "T1-PE03", fontsize=7)
p3.insert_text((445, 650), "Load", fontsize=7)
p3.insert_text((520, 650), "kN", fontsize=7)
p3.insert_text((580, 650), "kN", fontsize=7)
p3.insert_text((420, 668), "RM5", fontsize=7)
p3.insert_text((520, 668), "41", fontsize=7)
p3.insert_text((580, 668), "52", fontsize=7)
p3.insert_text((665, 636), "OPENINGS", fontsize=8)
p3.insert_text((1080, 815), "I-5", fontsize=8)

# p4: I-2 with Similar-To primary direction rule & standalone HOOK PLAN on p5
p4 = doc.new_page(width=1190, height=842)
p4.insert_text((250, 140), "T1-PE01 similar to T1-PE02, T1-PE05, T1-PE06", fontsize=8)
p4.insert_text((250, 165), "CAR PLAN SECTION", fontsize=8)
p4.insert_text((1080, 815), "I-1", fontsize=8)

p5 = doc.new_page(width=1190, height=842)
p5.insert_text((320, 140), "PLAN FOR HOOK (TERRACE PLAN)", fontsize=9)
p5.insert_text((1080, 815), "I-5", fontsize=8)

# p6: Floor chart with split Floor / NO header and bottom T1-PE01~PE06 legend
p6 = doc.new_page(width=1190, height=842)
p6.insert_text((310, 42), "Floor", fontsize=7)
p6.insert_text((334, 42), "NO", fontsize=7)
p6.insert_text((385, 42), "Floor Mark", fontsize=7)
p6.insert_text((455, 42), "Floor Distance", fontsize=7)
p6.insert_text((540, 42), "LANDING CALL AND INDICATOR", fontsize=7)
p6.insert_text((315, 70), "2", fontsize=7)
p6.insert_text((390, 70), "1", fontsize=7)
p6.insert_text((462, 70), "3350", fontsize=7)
p6.insert_text((315, 90), "1", fontsize=7)
p6.insert_text((390, 90), "G", fontsize=7)
p6.insert_text((462, 90), "4200", fontsize=7)
p6.insert_text((365, 120), "T1-PE01~PE06", fontsize=8)
p6.insert_text((1080, 815), "B-8", fontsize=8)

doc.save(out_pdf)
doc.close()

disc_in = Path(out_pdf).with_suffix(".disc.json")
disc_in.write_text(json.dumps({
    "pdfPath": out_pdf,
    "originalName": "asymmetric_entities.pdf",
    "pages": [{"pageNumber": i+1, "rotationDeg": 0, "skewDeg": 0.0, "pageRole": "DRAWING", "sourceKind": "NATIVE_TEXT"} for i in range(6)],
}), encoding="utf-8")
disc = sd.discover_pages(disc_in)["pages"]
assert disc[3]["similarToRules"][0]["primaryLiftId"] == "T1-PE01", disc[3]
assert set(disc[3]["similarToRules"][0]["coveredLiftIds"]) == {"T1-PE01", "T1-PE02", "T1-PE05", "T1-PE06"}
assert "HOOK_TERRACE_PLAN" in disc[4]["subViews"], disc[4]
assert disc[4]["sheetCategory"] == "I_SHEET"

ext = se.extract_project_specs({
    "slPdfPath": out_pdf,
    "approvedPdfPath": out_pdf,
    "slPages": [
        {"pageNumber": 1, "sheetCategory": "G_SHEET", "sheetCode": "G-1", "rotationDeg": 0, "skewDeg": 0.0, "elevatorIds": ["T1-PE01","T1-PE02","T1-PE03","T1-PE04","T1-PE05","T1-PE06"]},
        {"pageNumber": 2, "sheetCategory": "LAYOUT_A_SHEET", "sheetCode": "A-1", "rotationDeg": 0, "skewDeg": 0.0, "elevatorIds": ["T1-PE01"]},
        {"pageNumber": 3, "sheetCategory": "I_SHEET", "sheetCode": "I-5", "rotationDeg": 0, "skewDeg": 0.0, "elevatorIds": ["T1-PE01","T1-PE03"]},
        {"pageNumber": 6, "sheetCategory": "FLOOR_CHART", "sheetCode": "B-8", "rotationDeg": 0, "skewDeg": 0.0, "elevatorIds": ["T1-PE01","T1-PE02","T1-PE03","T1-PE04","T1-PE05","T1-PE06"]},
    ],
    "approvedPages": [],
})
g_specs = [s for s in ext["slPages"][0]["specParams"] if s["canonicalKey"] == "car_mass_k_t"]
col1 = [s for s in g_specs if s["numericValue"] == 3170]
col2 = [s for s in g_specs if s["numericValue"] == 3288]
assert len(col1) == 1 and col1[0]["elevatorScope"] == ["T1-PE01", "T1-PE02", "T1-PE05", "T1-PE06"], g_specs
assert len(col2) == 1 and col2[0]["elevatorScope"] == ["T1-PE03", "T1-PE04"], g_specs

a_specs = {s["canonicalKey"]: s["numericValue"] for s in ext["slPages"][1]["specParams"]}
assert a_specs.get("en81_row_1") == 2239 and a_specs.get("en81_row_8") == 1229, a_specs

rx_specs = ext["slPages"][2]["specParams"]
assert any(s["canonicalKey"] == "reaction_mr_rm5" and s["numericValue"] == 41 and s["elevatorScope"] == ["T1-PE01"] for s in rx_specs), rx_specs
assert any(s["canonicalKey"] == "reaction_mr_rm5" and s["numericValue"] == 52 and s["elevatorScope"] == ["T1-PE03"] for s in rx_specs), rx_specs

fc_list = ext["slPages"][3]["floorCharts"]
assert len(fc_list) == 1 and fc_list[0]["totalRows"] == 2, fc_list
assert len(fc_list[0]["elevatorIds"]) == 6, fc_list
`;
    await execFileAsync(pyExe, ['-c', pyScript, pdfPath]);
  });

  it('repairs OCR angle digits, stacked reaction headers, Car vs CWT DBG, CH bounds, Floor Chart device codes, and 2-lift Similar-To primary direction', async () => {
    const pyExe = path.resolve(process.cwd(), 'python/.venv/Scripts/python.exe');
    const pyScript = `
import os, sys
sys.path.insert(0, os.path.abspath("python"))
import sheet_discovery as sd
import spec_extractor as se

# 1. 2-lift similar-to primary direction
rules, _ = sd.extract_similar_to_and_exceptions("T1-PE03 similar to T1-PE04")
assert len(rules) == 1 and rules[0]["primaryLiftId"] == "T1-PE03", rules

# 2. Angle OCR repair ("B0°" -> 80°)
val, unit = se.parse_numeric_and_unit("B0°")
assert val == 80.0 and unit == "°", (val, unit)

# 3. Stacked OCR reaction table ("Equiomenl Number", "In machine rpom", "71-PE03")
rx_toks = [
    se.SpatialToken(0.42, 0.74, 0.50, 0.75, "MAXIMUM REACTION LOADS", "RAPIDOCR_CROP"),
    se.SpatialToken(0.41, 0.76, 0.45, 0.77, "Equiomenl Number", "RAPIDOCR_CROP"),
    se.SpatialToken(0.46, 0.76, 0.51, 0.77, "T1-PE01,T1-PE02", "RAPIDOCR_CROP"),
    se.SpatialToken(0.52, 0.76, 0.56, 0.77, "71-PE03,T1-PE04", "RAPIDOCR_CROP"),
    se.SpatialToken(0.41, 0.77, 0.45, 0.78, "(In machine rpom)", "RAPIDOCR_CROP"),
    se.SpatialToken(0.46, 0.77, 0.51, 0.78, "T1-PE05,T1-PE06", "RAPIDOCR_CROP"),
    se.SpatialToken(0.41, 0.78, 0.44, 0.79, "Load", "RAPIDOCR_CROP"),
    se.SpatialToken(0.48, 0.78, 0.49, 0.79, "kN", "RAPIDOCR_CROP"),
    se.SpatialToken(0.53, 0.78, 0.54, 0.79, "kN", "RAPIDOCR_CROP"),
    se.SpatialToken(0.41, 0.80, 0.43, 0.81, "RM5", "RAPIDOCR_CROP"),
    se.SpatialToken(0.48, 0.80, 0.49, 0.81, "41.0", "RAPIDOCR_CROP"),
    se.SpatialToken(0.53, 0.80, 0.54, 0.81, "43.0", "RAPIDOCR_CROP"),
]
rx_out = se.parse_reaction_loads_tables(rx_toks, 6, ["T1-PE01"], "RAPIDOCR_CROP")
rm5_col1 = [s for s in rx_out if s["canonicalKey"] == "reaction_mr_rm5" and s["numericValue"] == 41.0]
assert rm5_col1 and rm5_col1[0]["elevatorScope"] == ["T1-PE01", "T1-PE02", "T1-PE05", "T1-PE06"], rx_out

# 4. Dimension callouts: reject "260 CH", prefer Car 1830 DBG (incl. comma OCR) over CWT 1070 DBG
callouts = se.extract_dimension_and_hardware_callouts(
    [
        se.SpatialToken(0.2, 0.2, 0.25, 0.22, "260 CH", "RAPIDOCR_CROP"),
        se.SpatialToken(0.2, 0.3, 0.25, 0.32, "1070 DBG", "RAPIDOCR_CROP"),
        se.SpatialToken(0.2, 0.4, 0.25, 0.42, "1830, DBG", "RAPIDOCR_CROP"),
    ],
    3,
    ["T1-PE01"],
    "RAPIDOCR_CROP",
)
assert not any(c["canonicalKey"] == "car_height_ch" for c in callouts), callouts
dbg_vals = [c["numericValue"] for c in callouts if c["canonicalKey"] == "guide_rail_dbg"]
assert dbg_vals == [1830.0], dbg_vals

# 5. Floor-chart fixture normalization ("HL-H", "LCSS", clipped "-7;9-51", "10152") + bottom Floor NO=1 recovery
fc_toks = [
    se.SpatialToken(0.30, 0.05, 0.32, 0.06, "Floor NO", "RAPIDOCR_CROP"),
    se.SpatialToken(0.36, 0.05, 0.39, 0.06, "Floor Mark", "RAPIDOCR_CROP"),
    se.SpatialToken(0.41, 0.05, 0.44, 0.06, "Floor Distance", "RAPIDOCR_CROP"),
    se.SpatialToken(0.18, 0.08, 0.22, 0.09, "LANDING NO", "RAPIDOCR_CROP"),
    se.SpatialToken(0.19, 0.10, 0.20, 0.11, "A", "RAPIDOCR_CROP"),
    se.SpatialToken(0.10, 0.13, 0.14, 0.14, "LCSS", "RAPIDOCR_CROP"),
    se.SpatialToken(0.18, 0.13, 0.21, 0.14, "-7;9-51", "RAPIDOCR_CROP"),
    se.SpatialToken(0.10, 0.16, 0.14, 0.17, "HL-H", "RAPIDOCR_CROP"),
    se.SpatialToken(0.18, 0.16, 0.21, 0.17, "1-7;9-51", "RAPIDOCR_CROP"),
    se.SpatialToken(0.10, 0.18, 0.14, 0.19, "HU-H", "RAPIDOCR_CROP"),
    se.SpatialToken(0.18, 0.18, 0.21, 0.19, "10152", "RAPIDOCR_CROP"),
    se.SpatialToken(0.30, 0.20, 0.32, 0.21, "53", "RAPIDOCR_CROP"),
    se.SpatialToken(0.36, 0.20, 0.39, 0.21, "52", "RAPIDOCR_CROP"),
    se.SpatialToken(0.30, 0.212, 0.32, 0.222, "3", "RAPIDOCR_CROP"),
    se.SpatialToken(0.36, 0.212, 0.39, 0.222, "2", "RAPIDOCR_CROP"),
    se.SpatialToken(0.41, 0.212, 0.44, 0.222, "3050", "RAPIDOCR_CROP"),
    se.SpatialToken(0.30, 0.224, 0.32, 0.234, "2", "RAPIDOCR_CROP"),
    se.SpatialToken(0.36, 0.224, 0.39, 0.234, "1", "RAPIDOCR_CROP"),
    se.SpatialToken(0.41, 0.224, 0.44, 0.234, "3050", "RAPIDOCR_CROP"),
    # Bottom stop Floor NO=1 missing from OCR, only Mark="G" and Dist="4100" present at +1*median_dy
    se.SpatialToken(0.36, 0.236, 0.39, 0.246, "G", "RAPIDOCR_CROP"),
    se.SpatialToken(0.41, 0.236, 0.44, 0.246, "4100", "RAPIDOCR_CROP"),
]
fc = se.parse_single_floor_chart_strip(fc_toks, 13, 0, ["T1-PE01"], "RAPIDOCR_CROP")
codes = {b["deviceCode"] for b in fc["fixtureBindings"]}
assert "LCS5" in codes and "HLI-H" in codes, fc["fixtureBindings"]
assert fc["totalRows"] == 4, fc["stops"]
stop52 = next(s for s in fc["stops"] if s["floorMark"] == "52")
stop1 = next(s for s in fc["stops"] if s["floorMark"] == "1")
stopG = next(s for s in fc["stops"] if s["floorNo"] == 1)
assert "HLI-H" in stop52["landingDevices"], stop52
assert "LCS5" in stop1["landingDevices"] and "HLI-H" in stop1["landingDevices"], stop1
assert stopG["floorMark"] == "G" and stopG["floorDistanceMm"] == 4100, stopG
`;
    await execFileAsync(pyExe, ['-c', pyScript]);
  });
});

describe('GAD-F7 Extraction Gate & REST API (/api/v1/gads/projects/:id/extract)', () => {
  const tempRoots: string[] = [];

  after(async () => {
    await Promise.all(
      tempRoots.map((dir) => fs.rm(dir, { recursive: true, force: true }))
    );
  });

  async function buildMockedApp() {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-gad-f7-api-'));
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
          documentEncodingSummary: 'AUTOCAD_SHX',
          pages: [
            {
              pageNumber: 1,
              widthPt: 1190,
              heightPt: 842,
              orientation: 'LANDSCAPE',
              pdfRotationDeg: 0,
              textCharCount: 200,
              vectorPathCount: 1200,
              imageCount: 0,
              annotCount: 0,
              hasShxAnnotations: true,
              hasAdobeMarkups: false,
              encodingKind: 'AUTOCAD_SHX',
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
            elevatorIds: ['TE1'],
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
            extractionMethod: 'CAD_ANNOT_TEXT',
            specParams: [
              {
                parameterName: 'Rated load',
                canonicalKey: 'rated_load',
                elevatorScope: pg.elevatorIds,
                rawValue: '1360 kg',
                numericValue: 1360,
                unit: 'kg',
                sourcePage: pg.pageNumber,
                sourceRegion: 'SPEC_TABLE',
                extractionMethod: 'CAD_ANNOT_TEXT',
                confidence: 0.96,
              },
            ],
            dimensionCallouts: [
              {
                parameterName: 'SH Dimension',
                canonicalKey: 'shaft_headroom_sh',
                elevatorScope: pg.elevatorIds,
                rawValue: '5100 SH',
                numericValue: 5100,
                unit: 'mm',
                sourcePage: pg.pageNumber,
                sourceRegion: 'DIMENSION_CALLOUT',
                extractionMethod: 'CAD_ANNOT_TEXT',
                confidence: 0.94,
              },
            ],
            floorCharts: [],
            digitalAnnotations: [],
            warnings: [],
          })),
          approvedPages: input.approvedPages.map((pg) => ({
            slot: 'approvedPdf',
            pageNumber: pg.pageNumber,
            sheetCategory: pg.sheetCategory,
            sheetCode: pg.sheetCode,
            extractionMethod: 'HYBRID',
            specParams: [],
            dimensionCallouts: [],
            floorCharts: [],
            digitalAnnotations: [
              {
                annotId: 'annot-1-1',
                sourcePage: pg.pageNumber,
                subtype: 'FreeText',
                author: 'Customer',
                subject: 'Comment',
                content: 'Increase SH to 5400 mm',
                modifiedAt: null,
                rectNorm: [0.3, 0.3, 0.5, 0.4],
                nearestCadContext: ['5100 SH', 'TE1'],
              },
            ],
            warnings: [],
          })),
        };
      },
    };

    const app = createApp({
      gadWorkspaceStore: store,
      gadPdfInspector: inspector,
      gadPageTriageWorker: triageWorker,
      gadSheetDiscoveryWorker: discoveryWorker,
      gadSpecExtractionWorker: specWorker,
    });

    return { app };
  }

  it('enforces locked mapping gate, persists extraction.json (EXTRACTED stage), and invalidates on unlock', async () => {
    const { app } = await buildMockedApp();

    const createRes = await request(app)
      .post('/api/v1/gads/projects')
      .send({ projectName: 'Tower Extraction Gate', towerOrScope: 'TE1' });
    assert.strictEqual(createRes.status, 201);
    const projectId = createRes.body.data.project.projectId as string;

    await request(app)
      .post(`/api/v1/gads/projects/${projectId}/files`)
      .attach('slPdf', makeFakePdfBuffer(), 'sl.pdf')
      .attach('approvedPdf', makeFakePdfBuffer(), 'app.pdf');
    await request(app).post(`/api/v1/gads/projects/${projectId}/triage`);
    await request(app).post(`/api/v1/gads/projects/${projectId}/discover`);
    const proposeRes = await request(app).post(
      `/api/v1/gads/projects/${projectId}/mapping/propose`
    );
    const mapping = proposeRes.body.data.mapping;

    // 400 MAPPING_NOT_LOCKED while mapping is still draft
    const earlyExtract = await request(app).post(
      `/api/v1/gads/projects/${projectId}/extract`
    );
    assert.strictEqual(earlyExtract.status, 400);
    assert.strictEqual(earlyExtract.body.error.code, 'MAPPING_NOT_LOCKED');

    // 404 EXTRACTION_NOT_FOUND before running extraction
    const earlyGet = await request(app).get(
      `/api/v1/gads/projects/${projectId}/extraction`
    );
    assert.strictEqual(earlyGet.status, 404);
    assert.strictEqual(earlyGet.body.error.code, 'EXTRACTION_NOT_FOUND');

    // Lock mapping -> stage MAPPED
    const lockRes = await request(app)
      .put(`/api/v1/gads/projects/${projectId}/mapping`)
      .send({
        elevators: mapping.elevators,
        sheetPairs: mapping.sheetPairs,
        lock: true,
      });
    assert.strictEqual(lockRes.status, 200);
    assert.strictEqual(lockRes.body.data.project.stage, 'MAPPED');

    // Extract specs & floor charts -> stage EXTRACTED
    const extractRes = await request(app).post(
      `/api/v1/gads/projects/${projectId}/extract`
    );
    assert.strictEqual(extractRes.status, 200);
    assert.strictEqual(extractRes.body.data.project.stage, 'EXTRACTED');
    assert.strictEqual(extractRes.body.data.project.extractionSummary.specParamCount, 1);
    assert.strictEqual(extractRes.body.data.project.extractionSummary.dimensionCalloutCount, 1);
    assert.strictEqual(extractRes.body.data.project.extractionSummary.digitalAnnotationCount, 1);

    // GET extraction returns persisted payload
    const getExtRes = await request(app).get(
      `/api/v1/gads/projects/${projectId}/extraction`
    );
    assert.strictEqual(getExtRes.status, 200);
    assert.strictEqual(getExtRes.body.data.extraction.slPages[0].specParams[0].numericValue, 1360);
    assert.strictEqual(
      getExtRes.body.data.extraction.approvedPages[0].digitalAnnotations[0].content,
      'Increase SH to 5400 mm'
    );

    // Unlocking mapping invalidates extraction.json and returns stage -> DISCOVERED
    const unlockRes = await request(app)
      .put(`/api/v1/gads/projects/${projectId}/mapping`)
      .send({
        elevators: mapping.elevators,
        sheetPairs: mapping.sheetPairs,
        lock: false,
      });
    assert.strictEqual(unlockRes.status, 200);
    assert.strictEqual(unlockRes.body.data.project.stage, 'DISCOVERED');
    assert.strictEqual(unlockRes.body.data.project.extractionSummary, undefined);

    const postUnlockExt = await request(app).get(
      `/api/v1/gads/projects/${projectId}/extraction`
    );
    assert.strictEqual(postUnlockExt.status, 404);
  });
});
