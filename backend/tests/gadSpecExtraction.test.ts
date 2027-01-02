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
  PdfValidationError,
} from '../src/services/gads/pdfInventory.service.js';
import {
  SheetDiscoveryInput,
  SheetDiscoveryWorker,
} from '../src/services/gads/sheetDiscovery.service.js';
import {
  computeSpecExtractionTimeoutMs,
  PythonSpecExtractionWorker,
  SpecExtractionInput,
  SpecExtractionWorker,
} from '../src/services/gads/specExtraction.service.js';
import { buildExtractionPageInputs } from '../src/services/gads/workspace/analysisStage.js';
import { resolvePythonExecutable } from '../src/services/gads/pythonWorker.js';
import { GadWorkspaceStore } from '../src/services/gads/workspace.store.js';
import {
  GadDocumentSlotMetadata,
  GadPageDiscovery,
  GadPageTriageState,
  GadSheetCategory,
  GadSubViewTag,
} from '../src/types/gad.js';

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

    const pyExe = path.resolve(
      process.cwd(),
      process.platform === 'win32' ? 'python/.venv/Scripts/python.exe' : 'python/.venv/bin/python'
    );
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

    const pyExe = path.resolve(
      process.cwd(),
      process.platform === 'win32' ? 'python/.venv/Scripts/python.exe' : 'python/.venv/bin/python'
    );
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
    p3.insert_text((730, 220), "10 Access Card Reader", fontsize=8)
    p3.insert_text((840, 220), "HID RFID Reader" if is_app else "Not included", fontsize=8)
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
assert any(s["canonicalKey"] == "item_10_access_card_reader" and "RFID" in s["rawValue"] for s in ext["approvedPages"][2]["specParams"]), ext["approvedPages"][2]["specParams"]
assert any(s["canonicalKey"] == "item_10_access_card_reader" and "Not included" in s["rawValue"] for s in ext["slPages"][2]["specParams"]), ext["slPages"][2]["specParams"]
`;
    await execFileAsync(pyExe, ['-c', pyScript, slPdfPath, appPdfPath]);
  });

  it('extracts grouped G-sheet 15-field columns without neighbor bleed, omits EN81-20/reaction/car_mass rows, and extracts split Floor NO charts', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-f7-asym-'));
    tempRoots.push(tmpDir);
    const pdfPath = path.join(tmpDir, 'asymmetric_entities.pdf');
    const pyExe = path.resolve(
      process.cwd(),
      process.platform === 'win32' ? 'python/.venv/Scripts/python.exe' : 'python/.venv/bin/python'
    );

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
p1.insert_text((55, 114), "Car area", fontsize=8)
p1.insert_text((212, 114), "3.42 m²", fontsize=8)
p1.insert_text((302, 114), "3.56 m2", fontsize=8)
p1.insert_text((55, 130), "Rated speed", fontsize=8)
p1.insert_text((212, 130), "4.00 m/s", fontsize=8)
p1.insert_text((302, 130), "4.00 m/s", fontsize=8)
p1.insert_text((55, 146), "Main fuses", fontsize=8)
p1.insert_text((212, 146), "63 A", fontsize=8)
p1.insert_text((302, 146), "80 A", fontsize=8)
p1.insert_text((55, 175), "MOTOR / TRACTION MACHINE", fontsize=8)
p1.insert_text((55, 192), "Rated speed", fontsize=8)
p1.insert_text((212, 192), "221.4 rpm", fontsize=8)
p1.insert_text((302, 192), "204 rpm", fontsize=8)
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
g_all = ext["slPages"][0]["specParams"]
assert not any(s["canonicalKey"] in {"car_mass_k_t", "main_fuses"} for s in g_all), g_all
g_floors = [s for s in g_all if s["canonicalKey"] == "floors_stops"]
col1 = [s for s in g_floors if s["numericValue"] == 52]
col2 = [s for s in g_floors if s["numericValue"] == 53]
assert len(col1) == 1 and col1[0]["elevatorScope"] == ["T1-PE01", "T1-PE02", "T1-PE05", "T1-PE06"], g_floors
assert len(col2) == 1 and col2[0]["elevatorScope"] == ["T1-PE03", "T1-PE04"], g_floors
g_areas = [s for s in g_all if s["canonicalKey"] == "car_area"]
assert any(s["numericValue"] == 3.42 and s["unit"] in {"m²", "m2"} for s in g_areas), g_areas
g_speeds = [s for s in g_all if s["canonicalKey"] == "rated_speed"]
assert g_speeds and all(s.get("unit") != "rpm" and s["numericValue"] == 4.0 for s in g_speeds), g_speeds

assert not any(str(s.get("canonicalKey", "")).startswith("en81_row_") for s in ext["slPages"][1]["specParams"]), ext["slPages"][1]["specParams"]
assert not any(str(s.get("canonicalKey", "")).startswith(("reaction_", "guide_rail_f")) for s in ext["slPages"][2]["specParams"]), ext["slPages"][2]["specParams"]

fc_list = ext["slPages"][3]["floorCharts"]
assert len(fc_list) == 1 and fc_list[0]["totalRows"] == 2, fc_list
assert len(fc_list[0]["elevatorIds"]) == 6, fc_list
`;
    await execFileAsync(pyExe, ['-c', pyScript, pdfPath]);
  });

  it('repairs OCR angle digits, Car vs CWT DBG, CH bounds, Floor Chart device codes, and 2-lift Similar-To primary direction', async () => {
    const pyExe = path.resolve(
      process.cwd(),
      process.platform === 'win32' ? 'python/.venv/Scripts/python.exe' : 'python/.venv/bin/python'
    );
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

# 3. Out-of-scope EN81-20 & reaction helpers removed from spec_extractor
assert not hasattr(se, "parse_authority_clearance_table")
assert not hasattr(se, "parse_reaction_loads_tables")

# 4. Dimension callouts: reject "260 CH", "455 PH", "242 HH", & "EN81-20", extract E/HT cleanly, and split Car 1830 DBG vs CWT 1070 DBG
callouts = se.extract_dimension_and_hardware_callouts(
    [
        se.SpatialToken(0.2, 0.2, 0.25, 0.22, "260 CH", "RAPIDOCR_CROP"),
        se.SpatialToken(0.2, 0.22, 0.25, 0.24, "455 PH", "RAPIDOCR_CROP"),
        se.SpatialToken(0.2, 0.24, 0.25, 0.26, "242 HH", "RAPIDOCR_CROP"),
        se.SpatialToken(0.2, 0.25, 0.25, 0.27, "EN81-20 2020 E", "RAPIDOCR_CROP"),
        se.SpatialToken(0.2, 0.27, 0.25, 0.29, "4200 E", "RAPIDOCR_CROP"),
        se.SpatialToken(0.2, 0.29, 0.25, 0.31, "HT=3950", "RAPIDOCR_CROP"),
        se.SpatialToken(0.2, 0.3, 0.25, 0.32, "1070 DBG", "RAPIDOCR_CROP"),
        se.SpatialToken(0.2, 0.4, 0.25, 0.42, "1830, DBG", "RAPIDOCR_CROP"),
        se.SpatialToken(0.2, 0.43, 0.25, 0.45, "1700 BB", "RAPIDOCR_CROP"),
        se.SpatialToken(0.2, 0.46, 0.25, 0.48, "LCS6 LOP provision by customer", "RAPIDOCR_CROP"),
    ],
    3,
    ["T1-PE01"],
    "RAPIDOCR_CROP",
    sheet_category="I_SHEET",
)
assert not any(c["canonicalKey"] in {"car_height_ch", "pit_depth_ph", "door_clear_height_hh", "signalization_hardware"} for c in callouts), callouts
e_vals = [c["numericValue"] for c in callouts if c["canonicalKey"] == "top_floor_datum_e"]
ht_vals = [c["numericValue"] for c in callouts if c["canonicalKey"] == "top_height_ht"]
assert e_vals == [4200.0], callouts
assert ht_vals == [3950.0], callouts
car_dbg_vals = [c["numericValue"] for c in callouts if c["canonicalKey"] == "car_dbg"]
cwt_dbg_vals = [c["numericValue"] for c in callouts if c["canonicalKey"] == "cwt_dbg"]
assert car_dbg_vals == [1830.0] and cwt_dbg_vals == [1070.0], (car_dbg_vals, cwt_dbg_vals, callouts)

# 4b2. Spurious 1655 near vertical 1800 DD / 2800 WD must not steal DD or WD
adj_callouts = se.extract_dimension_and_hardware_callouts(
    [
        se.SpatialToken(0.560, 0.250, 0.570, 0.275, "1655", "RAPIDOCR_90"),
        se.SpatialToken(0.573, 0.300, 0.583, 0.309, "DD", "RAPIDOCR_90"),
        se.SpatialToken(0.573, 0.312, 0.583, 0.326, "1800", "RAPIDOCR_90"),
        se.SpatialToken(0.292, 0.648, 0.300, 0.675, "2800 WD", "RAPIDOCR_90"),
    ],
    4,
    ["T1-PE02"],
    "RAPIDOCR_CROP",
    sheet_category="I_SHEET",
)
dd_vals = [c["numericValue"] for c in adj_callouts if c["canonicalKey"] == "car_depth_dd"]
wd_vals = [c["numericValue"] for c in adj_callouts if c["canonicalKey"] == "shaft_depth_wd"]
assert dd_vals == [1800.0] and wd_vals == [2800.0], (dd_vals, wd_vals, adj_callouts)

# 4a. Dual-orientation OCR recovers rotated 90-deg vertical dimensions ("4550 PH", "2480 HR", "2400 HH", "2600 CH", "2800 WD")
import fitz
rot_doc = fitz.open()
rpg = rot_doc.new_page(width=1190, height=842)
rpg.insert_text((100, 500), "4550 PH", fontsize=14, rotate=90)
rpg.insert_text((150, 500), "2480 HR", fontsize=14, rotate=90)
rpg.insert_text((200, 500), "2400 HH", fontsize=14, rotate=90)
rpg.insert_text((250, 500), "2600 CH", fontsize=14, rotate=90)
rpg.insert_text((300, 500), "2800 WD", fontsize=14, rotate=90)
rpg.insert_text((450, 200), "SH 6775", fontsize=14, rotate=90)
rpix = rpg.get_pixmap(matrix=fitz.Matrix(2.0, 2.0), alpha=False)
rscan = fitz.open()
rspg = rscan.new_page(width=1190, height=842)
rspg.insert_image(rspg.rect, pixmap=rpix)
rot_pdf_path = os.path.join(os.path.dirname(os.path.abspath("python")) if False else ".", "rot_dim_test.pdf")
import tempfile
with tempfile.TemporaryDirectory() as td:
    rp = os.path.join(td, "rot_dims.pdf")
    rscan.save(rp)
    rscan.close()
    rot_doc.close()
    rext = se.extract_project_specs({
        "slPdfPath": rp,
        "approvedPdfPath": "",
        "slPages": [{"pageNumber": 1, "sheetCategory": "I_SHEET", "sheetCode": "I-1", "rotationDeg": 0, "skewDeg": 0.0, "elevatorIds": ["T1-PE01"]}],
        "approvedPages": [],
    })
    rdims = {d["canonicalKey"]: d["numericValue"] for d in rext["slPages"][0]["dimensionCallouts"]}
    assert rdims.get("pit_depth_ph") == 4550.0, rdims
    assert rdims.get("door_raw_height_hr") == 2480.0, rdims
    assert rdims.get("door_clear_height_hh") == 2400.0, rdims
    assert rdims.get("car_height_ch") == 2600.0, rdims
    assert rdims.get("shaft_depth_wd") == 2800.0, rdims
    assert rdims.get("shaft_headroom_sh") == 6775.0, rdims

# 4b. B-Sheet Travel, Shaft Height, and position-independent landing equipment inventory
b_toks = [
    se.SpatialToken(0.18, 0.25, 0.30, 0.27, "TRAVEL: 50500 mm", "NATIVE_TEXT"),
    se.SpatialToken(0.18, 0.30, 0.32, 0.32, "SHAFT HEIGHT 57800", "NATIVE_TEXT"),
    se.SpatialToken(0.45, 0.22, 0.50, 0.24, "LCS5", "NATIVE_TEXT"),
    se.SpatialToken(0.62, 0.42, 0.67, 0.44, "LCS5", "NATIVE_TEXT"),
    se.SpatialToken(0.48, 0.55, 0.53, 0.57, "HLI-H", "NATIVE_TEXT"),
    se.SpatialToken(0.55, 0.60, 0.60, 0.62, "FRD AE", "NATIVE_TEXT"),
]
b_shaft = se.extract_b_sheet_shaft_specs(b_toks, 8, ["T1-PE01"], "NATIVE_TEXT")
assert any(s["canonicalKey"] == "b_sheet_travel" and s["numericValue"] == 50500.0 for s in b_shaft), b_shaft
assert any(s["canonicalKey"] == "b_sheet_shaft_height" and s["numericValue"] == 57800.0 for s in b_shaft), b_shaft
b_eq_params, b_eq_inv = se.extract_b_sheet_equipment_counts(b_toks, 8, ["T1-PE01"], "NATIVE_TEXT")
eq_map = {s["canonicalKey"]: s["numericValue"] for s in b_eq_params}
assert eq_map.get("b_equip_count_lcs") == 2.0 and eq_map.get("b_equip_count_hli") == 1.0 and eq_map.get("b_equip_count_frd") == 1.0, b_eq_params
assert len(b_eq_inv) == 3, b_eq_inv

# 5. Floor-chart fixture normalization ("HL-H", "LCSS", clipped "-7;9-51", "52") + bottom Floor NO=1 recovery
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
    se.SpatialToken(0.18, 0.18, 0.21, 0.19, "52", "RAPIDOCR_CROP"),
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

  it('dynamically locates scanned Floor Charts placed anywhere on a page (bottom-right quadrant) without fixed crop locks', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-f7-dynfc-'));
    tempRoots.push(tmpDir);
    const scanPdfPath = path.join(tmpDir, 'bottom_right_fc_scan.pdf');
    const pyExe = path.resolve(
      process.cwd(),
      process.platform === 'win32' ? 'python/.venv/Scripts/python.exe' : 'python/.venv/bin/python'
    );
    const pyScript = `
import fitz, sys, os
sys.path.insert(0, os.path.abspath("python"))
import spec_extractor as se

out_pdf = sys.argv[1]
vec_doc = fitz.open()
pg = vec_doc.new_page(width=1190, height=842)
# Draw Floor Chart table in the bottom-right quadrant (y = 500..780, x = 680..1020)
s = pg.new_shape()
s.draw_rect(fitz.Rect(680, 500, 1020, 770))
for y in (535, 575, 625, 675, 725):
    s.draw_line(fitz.Point(680, y), fitz.Point(1020, y))
for x in (735, 785, 845, 920):
    s.draw_line(fitz.Point(x, 535), fitz.Point(x, 770))
s.finish(color=(0, 0, 0), width=1.4)
s.commit()

pg.insert_text((695, 520), "T2-PE01", fontsize=9)
pg.insert_text((688, 560), "Floor NO", fontsize=8)
pg.insert_text((748, 560), "A", fontsize=8)
pg.insert_text((795, 560), "Floor Mark", fontsize=8)
pg.insert_text((855, 560), "Floor Distance", fontsize=8)

for row_y, fno, sa, fm, fd in [
    (605, "3", "X", "2", ""),
    (655, "2", "X", "1", "3300"),
    (705, "1", "M", "G", "4200"),
]:
    pg.insert_text((700, row_y), fno, fontsize=10)
    pg.insert_text((750, row_y), sa, fontsize=10)
    pg.insert_text((805, row_y), fm, fontsize=10)
    if fd:
        pg.insert_text((865, row_y), fd, fontsize=10)

# Rasterize into a pure scanned image PDF (no native text tokens)
pix = pg.get_pixmap(matrix=fitz.Matrix(2.0, 2.0), alpha=False)
scan_doc = fitz.open()
spg = scan_doc.new_page(width=1190, height=842)
spg.insert_image(spg.rect, pixmap=pix)
scan_doc.save(out_pdf)
scan_doc.close()
vec_doc.close()

ext = se.extract_project_specs({
    "slPdfPath": out_pdf,
    "approvedPdfPath": "",
    "slPages": [{
        "pageNumber": 1,
        "sheetCategory": "FLOOR_CHART",
        "sheetCode": "B-9",
        "rotationDeg": 0,
        "skewDeg": 0.0,
        "elevatorIds": ["T2-PE01"],
    }],
    "approvedPages": [],
})
fcs = ext["slPages"][0]["floorCharts"]
assert len(fcs) == 1, ext["slPages"][0]
assert fcs[0]["totalRows"] == 3, fcs[0]
assert fcs[0]["stops"][1]["floorDistanceMm"] == 3300, fcs[0]["stops"]
assert fcs[0]["stops"][2]["floorMark"] == "G" and fcs[0]["stops"][2]["floorDistanceMm"] == 4200, fcs[0]["stops"]
`;
    await execFileAsync(pyExe, ['-c', pyScript, scanPdfPath]);
  });

  it('recovers Trovel -> travel, 0D -> DD, and 1700 88 stacked under 1830 DBG as car_width_bb', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-f7-dd-travel-bb-'));
    tempRoots.push(tmpDir);
    const pdfPath = path.join(tmpDir, 'bb_dd_travel.pdf');

    const pyExe = path.resolve(
      process.cwd(),
      process.platform === 'win32' ? 'python/.venv/Scripts/python.exe' : 'python/.venv/bin/python'
    );
    const pyScript = `
import fitz, sys
sys.path.insert(0, ${JSON.stringify(path.resolve(process.cwd(), 'python'))})
from extractors.tokens import SpatialToken
from extractors.spec_tables import parse_spec_table_from_tokens
from extractors.callouts_and_msl import extract_dimension_and_hardware_callouts, verify_and_recover_page_dimensions

doc = fitz.open()
pg = doc.new_page(width=1190, height=842)
pg.insert_text((222, 130), "1", fontsize=11)
doc.save(sys.argv[1])

class _StatefulOcrMock:
    def __init__(self):
        self.use_det = True
    def __call__(self, img, **kwargs):
        if "use_det" in kwargs:
            self.use_det = kwargs["use_det"]
        class _Res:
            txts = ("1",)
            scores = (0.98,)
        return _Res()

mock_ocr = _StatefulOcrMock()
g_toks = [
    SpatialToken(0.03, 0.06, 0.12, 0.08, "Equipment number", "RAPIDOCR_CROP"),
    SpatialToken(0.16, 0.06, 0.22, 0.08, "T1-PE01", "RAPIDOCR_CROP"),
    SpatialToken(0.28, 0.06, 0.34, 0.08, "T1-PE02", "RAPIDOCR_CROP"),
    SpatialToken(0.03, 0.14, 0.10, 0.16, "Car entrances", "RAPIDOCR_CROP"),
    SpatialToken(0.28, 0.14, 0.33, 0.16, "1", "RAPIDOCR_CROP"),
    SpatialToken(0.03, 0.18, 0.09, 0.20, "Trovel", "RAPIDOCR_CROP"),
    SpatialToken(0.16, 0.18, 0.22, 0.20, "160850 mm", "RAPIDOCR_CROP"),
    SpatialToken(0.28, 0.18, 0.34, 0.20, "160850 mm", "RAPIDOCR_CROP"),
]
specs = parse_spec_table_from_tokens(g_toks, 1, ["T1-PE01", "T1-PE02"], "RAPIDOCR_CROP", cell_recrop_ctx=(pg, 0, 0.0, mock_ocr))
assert mock_ocr.use_det is True, "use_det must be restored after cell_recrop_ctx recognition"
assert any(s["canonicalKey"] == "travel" and s["numericValue"] == 160850 for s in specs), specs
assert any(s["canonicalKey"] == "car_entrances" and s["elevatorScope"] == ["T1-PE01"] and s["numericValue"] == 1 for s in specs), specs

dim_toks = [
    SpatialToken(0.60, 0.078, 0.625, 0.090, "1830 DBG", "RAPIDOCR_CROP"),
    SpatialToken(0.60, 0.094, 0.625, 0.106, "1700 88", "RAPIDOCR_CROP"),
    SpatialToken(0.574, 0.300, 0.582, 0.308, "0D", "RAPIDOCR_90"),
    SpatialToken(0.574, 0.312, 0.582, 0.326, "1800", "RAPIDOCR_90"),
]
cands = extract_dimension_and_hardware_callouts(dim_toks, 3, ["T1-PE03"], "RAPIDOCR_CROP", "I_SHEET")
verified = verify_and_recover_page_dimensions(pg, dim_toks, cands, 3, ["T1-PE03"], 0, 0.0, None, "RAPIDOCR_CROP", "I_SHEET")
keys = {c["canonicalKey"]: c["rawValue"] for c in verified}
assert keys.get("car_depth_dd") == "1800 DD", verified
assert keys.get("car_width_bb") == "1700 BB", verified
doc.close()
`;
    await execFileAsync(pyExe, ['-c', pyScript, pdfPath]);
  });

  it('runs dual-orientation OCR fallback on AutoCAD SHX I_SHEET pages lacking vector dimension tokens and sets HYBRID', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-f7-shx-fallback-'));
    tempRoots.push(tmpDir);
    const pdfPath = path.join(tmpDir, 'shx_vector_dims.pdf');

    const pyExe = path.resolve(
      process.cwd(),
      process.platform === 'win32' ? 'python/.venv/Scripts/python.exe' : 'python/.venv/bin/python'
    );
    const pyScript = `
import fitz, sys
sys.path.insert(0, ${JSON.stringify(path.resolve(process.cwd(), 'python'))})
import spec_extractor as se

out_pdf = sys.argv[1]
vec_doc = fitz.open()
vpg = vec_doc.new_page(width=1190, height=842)
vpg.insert_text((240, 180), "2775 WW", fontsize=14)
vpg.insert_text((240, 260), "2475 WD", fontsize=14)
vpg.insert_text((620, 120), "2230 DBG", fontsize=14)
vpg.insert_text((620, 165), "970 DBG", fontsize=14)
vpg.insert_text((160, 540), "5500 SH", fontsize=14, rotate=90)
vpg.insert_text((280, 540), "4550 PH", fontsize=14, rotate=90)
vpg.insert_text((500, 540), "1600 DD", fontsize=14, rotate=90)
pix = vpg.get_pixmap(matrix=fitz.Matrix(2.0, 2.0), alpha=False)

shx_doc = fitz.open()
spg = shx_doc.new_page(width=1190, height=842)
spg.insert_image(spg.rect, pixmap=pix)
for idx in range(32):
    x = 50 + (idx % 8) * 100
    y = 650 + (idx // 8) * 35
    ann = spg.add_rect_annot(fitz.Rect(x, y, x + 70, y + 20))
    ann.set_info(subject="AutoCAD SHX Text", content=f"SHX LABEL {idx + 1}")
    ann.update()

shx_doc.save(out_pdf)
shx_doc.close()
vec_doc.close()

ext = se.extract_project_specs({
    "slPdfPath": "",
    "approvedPdfPath": out_pdf,
    "slPages": [],
    "approvedPages": [{
        "pageNumber": 1,
        "sheetCategory": "I_SHEET",
        "sheetCode": "I-1",
        "rotationDeg": 0,
        "skewDeg": 0.0,
        "elevatorIds": ["T1-FE01"],
    }],
})
pg_res = ext["approvedPages"][0]
assert pg_res["extractionMethod"] == "HYBRID", pg_res["extractionMethod"]
dims = {d["canonicalKey"]: d["numericValue"] for d in pg_res["dimensionCallouts"]}
assert dims.get("shaft_width_ww") == 2775.0, dims
assert dims.get("shaft_depth_wd") == 2475.0, dims
assert dims.get("shaft_headroom_sh") == 5500.0, dims
assert dims.get("pit_depth_ph") == 4550.0, dims
assert dims.get("car_dbg") == 2230.0, dims
assert dims.get("cwt_dbg") == 970.0, dims
assert dims.get("car_depth_dd") == 1600.0, dims
`;
    await execFileAsync(pyExe, ['-c', pyScript, pdfPath]);
  });

  it('tightens single-column G-sheet right bound, ignores Note #8 stop false positive, recovers missing Car entrances, and flags cell conflicts', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-f7-1col-gsheet-'));
    tempRoots.push(tmpDir);
    const pdfPath = path.join(tmpDir, 'single_col_gsheet.pdf');

    const pyExe = path.resolve(
      process.cwd(),
      process.platform === 'win32' ? 'python/.venv/Scripts/python.exe' : 'python/.venv/bin/python'
    );
    const pyScript = `
import fitz, sys, numpy as np
sys.path.insert(0, ${JSON.stringify(path.resolve(process.cwd(), 'python'))})
from extractors.tokens import SpatialToken
from extractors.spec_tables import parse_spec_table_from_tokens

doc = fitz.open()
pg = doc.new_page(width=1190, height=842)
shape = pg.new_shape()
shape.draw_rect(fitz.Rect(185, 171, 246, 183))
shape.finish(color=(0, 0, 0), width=1.2)
shape.commit()
pg.insert_text((212, 180), "1", fontsize=11)
doc.save(sys.argv[1])

class _CellOcrMock:
    def __init__(self):
        self.use_det = True
        self.saw_stripped_borders = False
    def __call__(self, img, **kwargs):
        if "use_det" in kwargs:
            self.use_det = kwargs["use_det"]
        gray_mask = np.min(img, axis=2) < 200
        assert not np.any(np.mean(gray_mask, axis=1) > 0.80), "Horizontal table border not stripped"
        assert not np.any(np.mean(gray_mask, axis=0) > 0.80), "Vertical table border not stripped"
        self.saw_stripped_borders = True
        class _Res:
            txts = ("1",)
            scores = (0.94,)
        return _Res()

mock_ocr = _CellOcrMock()
toks = [
    SpatialToken(0.030, 0.055, 0.110, 0.067, "Equipment number", "RAPIDOCR_CROP"),
    SpatialToken(0.160, 0.055, 0.202, 0.067, "T1-FE01", "RAPIDOCR_CROP"),
    SpatialToken(0.252, 0.055, 0.331, 0.067, "Important information for builders:", "RAPIDOCR_CROP"),
    SpatialToken(0.030, 0.075, 0.100, 0.087, "Safety code", "RAPIDOCR_CROP"),
    SpatialToken(0.155, 0.075, 0.207, 0.087, "EN81-20:2020", "RAPIDOCR_CROP"),
    SpatialToken(0.030, 0.115, 0.075, 0.127, "Travel", "RAPIDOCR_CROP"),
    SpatialToken(0.168, 0.115, 0.208, 0.127, "157800 mm", "RAPIDOCR_CROP"),
    SpatialToken(0.218, 0.115, 0.246, 0.127, "162450mm", "RAPIDOCR_CROP"),
    SpatialToken(0.030, 0.177, 0.130, 0.189, "No. of floors/No. of stops", "RAPIDOCR_CROP"),
    SpatialToken(0.165, 0.177, 0.197, 0.189, "53/51", "RAPIDOCR_CROP"),
    SpatialToken(0.250, 0.186, 0.460, 0.198, "8. Elevator main switch and isolator can't have earth leakage.", "RAPIDOCR_CROP"),
    SpatialToken(0.030, 0.204, 0.105, 0.216, "Car entrances", "RAPIDOCR_CROP"),
    SpatialToken(0.030, 0.234, 0.095, 0.246, "Door width", "RAPIDOCR_CROP"),
    SpatialToken(0.160, 0.234, 0.202, 0.246, "1000 mm", "RAPIDOCR_CROP"),
    SpatialToken(0.030, 0.254, 0.095, 0.266, "Door height", "RAPIDOCR_CROP"),
    SpatialToken(0.160, 0.254, 0.202, 0.266, "2100 mm", "RAPIDOCR_CROP"),
    SpatialToken(0.030, 0.274, 0.115, 0.286, "Car internal height", "RAPIDOCR_CROP"),
    SpatialToken(0.160, 0.274, 0.202, 0.286, "2600 mm", "RAPIDOCR_CROP"),
    SpatialToken(0.030, 0.294, 0.115, 0.306, "Car internal width", "RAPIDOCR_CROP"),
    SpatialToken(0.160, 0.294, 0.202, 0.306, "2100 mm", "RAPIDOCR_CROP"),
    SpatialToken(0.030, 0.314, 0.115, 0.326, "Car internal depth", "RAPIDOCR_CROP"),
    SpatialToken(0.160, 0.314, 0.202, 0.326, "1600 mm", "RAPIDOCR_CROP"),
    SpatialToken(0.030, 0.334, 0.085, 0.346, "Car area", "RAPIDOCR_CROP"),
    SpatialToken(0.160, 0.334, 0.202, 0.346, "3.36 m2", "RAPIDOCR_CROP"),
    SpatialToken(0.030, 0.400, 0.140, 0.412, "MOTOR / TRACTION MACHINE", "RAPIDOCR_CROP"),
    SpatialToken(0.030, 0.420, 0.095, 0.432, "Rated speed", "RAPIDOCR_CROP"),
    SpatialToken(0.160, 0.420, 0.202, 0.432, "220 rpm", "RAPIDOCR_CROP"),
]
specs = parse_spec_table_from_tokens(
    toks, 1, ["T1-FE01"], "RAPIDOCR_CROP", cell_recrop_ctx=(pg, 0, 0.0, mock_ocr)
)
assert mock_ocr.use_det is True
assert mock_ocr.saw_stripped_borders is True
by_key = {s["canonicalKey"]: s for s in specs}
for req_k in (
    "safety_code",
    "travel",
    "floors_stops",
    "car_entrances",
    "door_width",
    "door_height",
    "car_internal_height",
    "car_internal_width",
    "car_internal_depth",
    "car_area",
):
    assert req_k in by_key, f"Missing {req_k}: {list(by_key.keys())}"
assert "rated_speed" not in by_key, by_key
assert by_key["car_entrances"]["numericValue"] == 1.0, by_key["car_entrances"]
assert by_key["car_entrances"]["verificationStatus"] == "NEEDS_VERIFICATION", by_key["car_entrances"]
travel_entries = [s for s in specs if s["canonicalKey"] == "travel"]
assert len(travel_entries) == 1, travel_entries
assert travel_entries[0]["rawValue"] == "157800 mm", travel_entries[0]
assert travel_entries[0]["verificationStatus"] == "NEEDS_VERIFICATION", travel_entries[0]
note = travel_entries[0].get("verificationNote", "")
assert "157800 mm" in note and "162450mm" in note, travel_entries[0]
doc.close()
`;
    await execFileAsync(pyExe, ['-c', pyScript, pdfPath]);
  });

  it('recovers 2100 CJK-garbled BB stacked under 2230 DBG and vertical left-edge 1600 DD via 4.5x CLAHE crop', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-f7-bb-dd-'));
    tempRoots.push(tmpDir);
    const pdfPath = path.join(tmpDir, 'i_sheet_bb_dd.pdf');

    const pyExe = path.resolve(
      process.cwd(),
      process.platform === 'win32' ? 'python/.venv/Scripts/python.exe' : 'python/.venv/bin/python'
    );
    const pyScript = `
import fitz, sys
sys.path.insert(0, ${JSON.stringify(path.resolve(process.cwd(), 'python'))})
from extractors.tokens import SpatialToken
from extractors.pipeline import _LazyRapidOCR
from extractors.callouts_and_msl import extract_dimension_and_hardware_callouts, verify_and_recover_page_dimensions

vec_doc = fitz.open()
vpg = vec_doc.new_page(width=1190, height=842)
vpg.insert_text((683, 232), "1600 DD", fontsize=14, rotate=90)
pix = vpg.get_pixmap(matrix=fitz.Matrix(2.0, 2.0), alpha=False)

doc = fitz.open()
pg = doc.new_page(width=1190, height=842)
pg.insert_image(pg.rect, pixmap=pix)
doc.save(sys.argv[1])
vec_doc.close()

dim_toks = [
    SpatialToken(0.665, 0.098, 0.695, 0.110, "2230 DBG", "RAPIDOCR_CROP"),
    SpatialToken(0.665, 0.113, 0.695, 0.123, "2100 \\u65e5\\u65e5", "RAPIDOCR_CROP"),
    SpatialToken(0.665, 0.126, 0.695, 0.138, "970 DBG", "RAPIDOCR_CROP"),
    SpatialToken(0.665, 0.350, 0.695, 0.365, "1000 LL", "RAPIDOCR_CROP"),
]
cands = extract_dimension_and_hardware_callouts(dim_toks, 2, ["T1-FE01"], "RAPIDOCR_CROP", "I_SHEET")
verified = verify_and_recover_page_dimensions(
    pg, dim_toks, cands, 2, ["T1-FE01"], 0, 0.0, _LazyRapidOCR(), "RAPIDOCR_CROP", "I_SHEET"
)
by_key = {c["canonicalKey"]: c for c in verified}
assert by_key.get("car_width_bb", {}).get("rawValue") == "2100 BB", verified
assert by_key.get("car_width_bb", {}).get("verificationStatus") == "NEEDS_VERIFICATION", verified
assert by_key.get("car_depth_dd", {}).get("rawValue") == "1600 DD", verified
assert by_key.get("car_depth_dd", {}).get("verificationStatus") == "NEEDS_VERIFICATION", verified
doc.close()
`;
    await execFileAsync(pyExe, ['-c', pyScript, pdfPath]);
  });

  it('merges adjacent G-sheet fragments, resolves sub-line conflicts deterministically, enforces anchor-relative bounds & EN81-20 stops, and handles gridlines/OCR failures (F3/F7/F9/F10)', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-f3-f7-f9-f10-'));
    tempRoots.push(tmpDir);
    const pdfPath = path.join(tmpDir, 'spec_table_review.pdf');

    const pyExe = path.resolve(
      process.cwd(),
      process.platform === 'win32' ? 'python/.venv/Scripts/python.exe' : 'python/.venv/bin/python'
    );
    const pyScript = `
import fitz, sys, numpy as np, cv2
sys.path.insert(0, ${JSON.stringify(path.resolve(process.cwd(), 'python'))})
from extractors.tokens import SpatialToken, strip_table_gridlines, has_cell_ink
from extractors.spec_tables import parse_spec_table_from_tokens

# F9: anti-aliased gridline only -> stripped & no ink; line + digit '1' -> ink present
img_line = np.full((60, 60, 3), 255, dtype=np.uint8)
img_line[:, 58] = 120
img_line[:, 57] = 205  # anti-aliased edge inside threshold 215
clean_line, stripped_1 = strip_table_gridlines(img_line)
assert stripped_1 is True
assert has_cell_ink(clean_line) is False, "Anti-aliased gridline-only cell must have no ink after strip"

img_digit = img_line.copy()
cv2.putText(img_digit, "1", (20, 42), cv2.FONT_HERSHEY_SIMPLEX, 1.0, (0, 0, 0), 2)
clean_digit, stripped_2 = strip_table_gridlines(img_digit)
assert stripped_2 is True
assert has_cell_ink(clean_digit) is True, "Line + digit '1' must still detect ink"

# F3: fragment merging (157800 + mm, EN81-20: + 2020) and sub-line conflict deterministic primary
frag_toks = [
    SpatialToken(0.030, 0.055, 0.110, 0.067, "Equipment number", "RAPIDOCR_CROP"),
    SpatialToken(0.160, 0.055, 0.205, 0.067, "T1-PE01", "RAPIDOCR_CROP"),
    SpatialToken(0.030, 0.080, 0.100, 0.092, "Safety code", "RAPIDOCR_CROP"),
    SpatialToken(0.155, 0.080, 0.186, 0.092, "EN81-20:", "RAPIDOCR_CROP", confidence=0.95),
    SpatialToken(0.188, 0.080, 0.210, 0.092, "2020", "RAPIDOCR_CROP", confidence=0.95),
    SpatialToken(0.030, 0.115, 0.075, 0.127, "Travel", "RAPIDOCR_CROP"),
    SpatialToken(0.160, 0.115, 0.190, 0.127, "157800", "RAPIDOCR_CROP", confidence=0.93),
    SpatialToken(0.194, 0.115, 0.210, 0.127, "mm", "RAPIDOCR_CROP", confidence=0.93),
    SpatialToken(0.030, 0.145, 0.095, 0.157, "Rated load", "RAPIDOCR_CROP"),
    SpatialToken(0.160, 0.142, 0.202, 0.150, "1600 kg", "RAPIDOCR_CROP", confidence=0.96),
    SpatialToken(0.160, 0.151, 0.202, 0.159, "1800 kg", "RAPIDOCR_CROP", confidence=0.82),
    # F7: EN81-20 section header must stop parsing lower rows
    SpatialToken(0.030, 0.190, 0.150, 0.202, "EN81-20 HEADROOM & PIT CLEARANCE", "RAPIDOCR_CROP"),
    SpatialToken(0.030, 0.220, 0.095, 0.232, "Door width", "RAPIDOCR_CROP"),
    SpatialToken(0.160, 0.220, 0.202, 0.232, "1000 mm", "RAPIDOCR_CROP"),
]
frag_specs = parse_spec_table_from_tokens(frag_toks, 1, ["T1-PE01"], "RAPIDOCR_CROP")
by_f = {s["canonicalKey"]: s for s in frag_specs}
assert by_f["safety_code"]["rawValue"] == "EN81-20:2020" and by_f["safety_code"]["verificationStatus"] == "VERIFIED", by_f["safety_code"]
assert by_f["travel"]["rawValue"] == "157800 mm" and by_f["travel"]["verificationStatus"] == "VERIFIED", by_f["travel"]
assert by_f["rated_load"]["rawValue"] == "1600 kg" and by_f["rated_load"]["verificationStatus"] == "NEEDS_VERIFICATION", by_f["rated_load"]
assert by_f["rated_load"].get("alternateValues") == ["1800 kg"], by_f["rated_load"]
assert "door_width" not in by_f, by_f

# F7: right-shifted (+0.20) single-column G-sheet still detects Motor stop section
shifted_toks = [
    SpatialToken(t.x0 + 0.20, t.y0, t.x1 + 0.20, t.y1, t.text, t.source)
    for t in [
        SpatialToken(0.030, 0.055, 0.110, 0.067, "Equipment number", "RAPIDOCR_CROP"),
        SpatialToken(0.160, 0.055, 0.205, 0.067, "T1-PE01", "RAPIDOCR_CROP"),
        SpatialToken(0.030, 0.115, 0.075, 0.127, "Travel", "RAPIDOCR_CROP"),
        SpatialToken(0.160, 0.115, 0.205, 0.127, "157800 mm", "RAPIDOCR_CROP"),
        SpatialToken(0.030, 0.200, 0.130, 0.212, "MOTOR / TRACTION MACHINE", "RAPIDOCR_CROP"),
        SpatialToken(0.030, 0.230, 0.095, 0.242, "Rated speed", "RAPIDOCR_CROP"),
        SpatialToken(0.160, 0.230, 0.205, 0.242, "2.5 m/s", "RAPIDOCR_CROP"),
    ]
]
shifted_specs = {s["canonicalKey"]: s for s in parse_spec_table_from_tokens(shifted_toks, 1, ["T1-PE01"], "RAPIDOCR_CROP")}
assert "travel" in shifted_specs and "rated_speed" not in shifted_specs, shifted_specs

# F7: multi-column (>=3 lifts) G-sheet with 'Key plan' at x~0.25 above table keeps all 3 columns
multi_toks = [
    SpatialToken(0.245, 0.020, 0.310, 0.032, "Key plan", "NATIVE_TEXT"),
    SpatialToken(0.030, 0.060, 0.110, 0.072, "Equipment number", "NATIVE_TEXT"),
    SpatialToken(0.160, 0.060, 0.210, 0.072, "T1-PE01", "NATIVE_TEXT"),
    SpatialToken(0.250, 0.060, 0.300, 0.072, "T1-PE02", "NATIVE_TEXT"),
    SpatialToken(0.340, 0.060, 0.390, 0.072, "T1-PE03", "NATIVE_TEXT"),
    SpatialToken(0.030, 0.100, 0.095, 0.112, "Rated load", "NATIVE_TEXT"),
    SpatialToken(0.160, 0.100, 0.210, 0.112, "1600 kg", "NATIVE_TEXT"),
    SpatialToken(0.250, 0.100, 0.300, 0.112, "1800 kg", "NATIVE_TEXT"),
    SpatialToken(0.340, 0.100, 0.390, 0.112, "2000 kg", "NATIVE_TEXT"),
]
multi_specs = parse_spec_table_from_tokens(multi_toks, 1, ["T1-PE01", "T1-PE02", "T1-PE03"], "NATIVE_TEXT")
load_by_lift = {s["elevatorScope"][0]: s["numericValue"] for s in multi_specs if s["canonicalKey"] == "rated_load"}
assert load_by_lift == {"T1-PE01": 1600.0, "T1-PE02": 1800.0, "T1-PE03": 2000.0}, load_by_lift

# F10: raising OCR engine during cell re-crop emits redacted warning, never crashes, restores OCR flags
doc = fitz.open()
pg = doc.new_page(width=1190, height=842)
pg.insert_text((212, 130), "1", fontsize=11)
doc.save(sys.argv[1])

class _RaisingOcrMock:
    def __init__(self):
        self.use_det = True
        self.use_cls = True
        self.use_rec = False
    def __call__(self, img, **kwargs):
        if "use_det" in kwargs:
            self.use_det = kwargs["use_det"]
        raise RuntimeError("simulated rapidocr failure")

raising_ocr = _RaisingOcrMock()
warns = []
err_toks = [
    SpatialToken(0.030, 0.055, 0.110, 0.067, "Equipment number", "RAPIDOCR_CROP"),
    SpatialToken(0.160, 0.055, 0.210, 0.067, "T1-PE01", "RAPIDOCR_CROP"),
    SpatialToken(0.030, 0.145, 0.105, 0.157, "Car entrances", "RAPIDOCR_CROP"),
]
parse_spec_table_from_tokens(err_toks, 2, ["T1-PE01"], "RAPIDOCR_CROP", cell_recrop_ctx=(pg, 0, 0.0, raising_ocr), warnings=warns)
assert raising_ocr.use_det is True and raising_ocr.use_cls is True and raising_ocr.use_rec is False, "OCR flags must restore to prior values"
assert len(warns) == 1 and "cell re-crop failed for car_entrances" in warns[0] and "RuntimeError" in warns[0], warns
doc.close()
`;
    await execFileAsync(pyExe, ['-c', pyScript, pdfPath]);
  });

  it('skips SHX OCR fallback on FLOOR_CHART, keeps native confidence 0.94, filters BB suspects, prioritizes DD over 8-crop cap, and recovers mirrored DD (F5/F6/F11)', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-f5-f6-f11-'));
    tempRoots.push(tmpDir);
    const pdfPath = path.join(tmpDir, 'shx_fc_and_mirrored_dd.pdf');

    const pyExe = path.resolve(
      process.cwd(),
      process.platform === 'win32' ? 'python/.venv/Scripts/python.exe' : 'python/.venv/bin/python'
    );
    const pyScript = `
import fitz, sys
sys.path.insert(0, ${JSON.stringify(path.resolve(process.cwd(), 'python'))})
import extractors.pipeline as pl
import extractors.callouts_and_msl as cm
from extractors.tokens import SpatialToken

# F5a: dense CAD FLOOR_CHART with 0 dims must NOT call ocr_bgr_dual_orientation
fc_doc = fitz.open()
fpg = fc_doc.new_page(width=1190, height=842)
for idx in range(30):
    fpg.insert_text((60 + (idx % 5) * 120, 120 + (idx // 5) * 40), f"FC ITEM {idx}", fontsize=10)
orig_dual = pl.ocr_bgr_dual_orientation
called = {"count": 0}
def _spy_dual(*args, **kwargs):
    called["count"] += 1
    return orig_dual(*args, **kwargs)
pl.ocr_bgr_dual_orientation = _spy_dual
try:
    fc_res = pl.extract_page_structured(
        fpg,
        {"pageNumber": 1, "sheetCategory": "FLOOR_CHART", "sheetCode": "B-9", "rotationDeg": 0, "skewDeg": 0.0, "elevatorIds": ["T1-PE01"]},
        "slPdf",
        pl._LazyRapidOCR(),
    )
    assert called["count"] == 0, "FLOOR_CHART must not invoke SHX dual-orientation OCR fallback"
    assert fc_res["extractionMethod"] == "NATIVE_TEXT", fc_res["extractionMethod"]
    assert fc_res.get("dimOcrFallbackUsed") is False, fc_res
finally:
    pl.ocr_bgr_dual_orientation = orig_dual
    fc_doc.close()

# F5b: dense I_SHEET with 3 native callouts -> fallback runs, native callouts keep 0.94 confidence
i_doc = fitz.open()
ipg = i_doc.new_page(width=1190, height=842)
ipg.insert_text((200, 160), "2775 WW", fontsize=12)
ipg.insert_text((200, 220), "2475 WD", fontsize=12)
ipg.insert_text((200, 280), "5500 SH", fontsize=12)
for idx in range(26):
    ipg.insert_text((50, 400 + idx * 12), f"CAD NOTE {idx}", fontsize=8)
pl.ocr_bgr_dual_orientation = lambda eng, bgr, region_box=(0.0, 0.0, 1.0, 1.0): [
    SpatialToken(0.25, 0.40, 0.30, 0.42, "4550 PH", "RAPIDOCR_90", confidence=0.89),
]
try:
    i_res = pl.extract_page_structured(
        ipg,
        {"pageNumber": 1, "sheetCategory": "I_SHEET", "sheetCode": "I-1", "rotationDeg": 0, "skewDeg": 0.0, "elevatorIds": ["T1-PE01"]},
        "slPdf",
        None,
    )
    assert i_res.get("dimOcrFallbackUsed") is True
    by_key = {c["canonicalKey"]: c for c in i_res["dimensionCallouts"]}
    assert by_key["shaft_width_ww"]["confidence"] == 0.94, by_key["shaft_width_ww"]
    assert by_key["pit_depth_ph"]["confidence"] == 0.89, by_key["pit_depth_ph"]
finally:
    pl.ocr_bgr_dual_orientation = orig_dual
    i_doc.close()

# F6a: 2100 LL directly below DBG must NOT become BB
doc = fitz.open()
pg = doc.new_page(width=1190, height=842)
ll_toks = [
    SpatialToken(0.60, 0.10, 0.63, 0.112, "2230 DBG", "RAPIDOCR_CROP"),
    SpatialToken(0.60, 0.12, 0.63, 0.132, "2100 LL", "RAPIDOCR_CROP"),
]
ll_cands = cm.extract_dimension_and_hardware_callouts(ll_toks, 1, ["T1-PE01"], "RAPIDOCR_CROP", "I_SHEET")
ll_ver = cm.verify_and_recover_page_dimensions(pg, ll_toks, ll_cands, 1, ["T1-PE01"], 0, 0.0, None, "RAPIDOCR_CROP", "I_SHEET")
assert not any(c["canonicalKey"] == "car_width_bb" for c in ll_ver), ll_ver

# F6b: >=8 generic out-of-bounds suspects + missing DD -> synthetic DD box still re-cropped
busy_toks = [
    SpatialToken(0.665, 0.098, 0.695, 0.110, "2230 DBG", "RAPIDOCR_CROP"),
    SpatialToken(0.665, 0.350, 0.695, 0.365, "1000 LL", "RAPIDOCR_CROP"),
]
for i in range(10):
    busy_toks.append(SpatialToken(0.10 + (i % 5) * 0.11, 0.20 + (i // 5) * 0.15, 0.14 + (i % 5) * 0.11, 0.22 + (i // 5) * 0.15, "99 SH", "RAPIDOCR_CROP"))
busy_cands = cm.extract_dimension_and_hardware_callouts(busy_toks, 1, ["T1-PE01"], "RAPIDOCR_CROP", "I_SHEET")
recrop_calls = []
orig_recrop = cm.recrop_verify_token
def _spy_recrop(p, box, rot, sk, eng, **kw):
    recrop_calls.append(box)
    return []
cm.recrop_verify_token = _spy_recrop
try:
    cm.verify_and_recover_page_dimensions(pg, busy_toks, busy_cands, 1, ["T1-PE01"], 0, 0.0, object(), "RAPIDOCR_CROP", "I_SHEET")
    assert any(b[0] < 0.65 and b[2] <= 0.64 for b in recrop_calls), f"Synthetic DD box starved: {recrop_calls}"
finally:
    cm.recrop_verify_token = orig_recrop
doc.close()

# F11: Mirrored I-sheet layout (DD on right side of car plan) -> recovered as NEEDS_VERIFICATION
vec_doc = fitz.open()
vpg = vec_doc.new_page(width=1190, height=842)
vpg.insert_text((930, 232), "1600 DD", fontsize=14, rotate=90)
pix = vpg.get_pixmap(matrix=fitz.Matrix(2.0, 2.0), alpha=False)
mdoc = fitz.open()
mpg = mdoc.new_page(width=1190, height=842)
mpg.insert_image(mpg.rect, pixmap=pix)
mdoc.save(sys.argv[1])
vec_doc.close()

m_toks = [
    SpatialToken(0.665, 0.098, 0.695, 0.110, "2230 DBG", "RAPIDOCR_CROP"),
    SpatialToken(0.665, 0.350, 0.695, 0.365, "1000 LL", "RAPIDOCR_CROP"),
]
m_cands = cm.extract_dimension_and_hardware_callouts(m_toks, 2, ["T1-FE01"], "RAPIDOCR_CROP", "I_SHEET")
m_ver = cm.verify_and_recover_page_dimensions(mpg, m_toks, m_cands, 2, ["T1-FE01"], 0, 0.0, pl._LazyRapidOCR(), "RAPIDOCR_CROP", "I_SHEET")
dd_item = next((c for c in m_ver if c["canonicalKey"] == "car_depth_dd"), None)
assert dd_item is not None and dd_item["rawValue"] == "1600 DD", m_ver
assert dd_item["verificationStatus"] == "NEEDS_VERIFICATION", dd_item
mdoc.close()
`;
    await execFileAsync(pyExe, ['-c', pyScript, pdfPath]);
  });
});

describe('GAD-F7 Extraction Gate & REST API (/api/v1/gads/projects/:id/extract)', () => {
  const tempRoots: string[] = [];

  after(async () => {
    await Promise.all(
      tempRoots.map((dir) => fs.rm(dir, { recursive: true, force: true }))
    );
  });

  async function buildMockedApp(specWorkerOverride?: SpecExtractionWorker) {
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
      gadSpecExtractionWorker: specWorkerOverride ?? specWorker,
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

  it('computes bounded extraction timeouts (180s floor, 1800s ceiling) and returns structured 504 GAD_EXTRACTION_TIMEOUT with correlationId (F8)', async () => {
    assert.strictEqual(computeSpecExtractionTimeoutMs(2), 180_000);
    assert.strictEqual(computeSpecExtractionTimeoutMs(100), 1_800_000);

    const timeoutWorker: SpecExtractionWorker = {
      async extractSpecs() {
        throw new PdfValidationError(
          'GAD_EXTRACTION_TIMEOUT',
          'Local Python worker (spec_extractor.py) timed out after 180s.',
          504
        );
      },
    };
    const { app } = await buildMockedApp(timeoutWorker);

    const createRes = await request(app)
      .post('/api/v1/gads/projects')
      .send({ projectName: 'Tower Timeout Test', towerOrScope: 'TE1' });
    assert.strictEqual(createRes.status, 201);
    const projectId = createRes.body.data.project.projectId as string;

    await request(app)
      .post(`/api/v1/gads/projects/${projectId}/files`)
      .attach('slPdf', makeFakePdfBuffer(), 'sl.pdf')
      .attach('approvedPdf', makeFakePdfBuffer(), 'app.pdf');
    await request(app).post(`/api/v1/gads/projects/${projectId}/triage`);
    await request(app).post(`/api/v1/gads/projects/${projectId}/discover`);
    const propRes = await request(app).post(
      `/api/v1/gads/projects/${projectId}/mapping/propose`
    );
    const mapping = propRes.body.data.mapping;
    await request(app)
      .put(`/api/v1/gads/projects/${projectId}/mapping`)
      .send({ elevators: mapping.elevators, sheetPairs: mapping.sheetPairs, lock: true });

    const timeoutRes = await request(app)
      .post(`/api/v1/gads/projects/${projectId}/extract`)
      .set('x-correlation-id', 'req-timeout-504-test');

    assert.strictEqual(timeoutRes.status, 504);
    assert.strictEqual(timeoutRes.body.success, false);
    assert.strictEqual(timeoutRes.body.error.code, 'GAD_EXTRACTION_TIMEOUT');
    assert.strictEqual(typeof timeoutRes.body.error.message, 'string');
    assert.strictEqual(timeoutRes.body.error.correlationId, 'req-timeout-504-test');
  });

  it('GH-6 localizes shifted G-sheet spec grids, detects shifted title blocks, and runs 2x2 tiled dual-orientation OCR', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-gh6-grid-'));
    try {
      const pyExe = await resolvePythonExecutable();
      const pyDir = path.resolve(process.cwd(), 'python');
      const gPdfPath = path.join(tmpDir, 'right_shifted_g.pdf');
      const iPdfPath = path.join(tmpDir, 'tiled_i_sheet.pdf');

      const script = `
import json, sys
import fitz
import numpy as np

sys.path.insert(0, ${JSON.stringify(pyDir)})
import spec_extractor as se
from extractors.table_grid import extract_raster_table_cells, extract_vector_table_cells, find_spec_table_grid
from extractors.tokens import ocr_bgr_tiled_dual_orientation

W, H = 1190, 842

# 1. Right-shifted G-Sheet table (x=0.54..0.94, y=0.14..0.44) + shifted title block (x=0.55..0.92, y=0.72..0.92)
doc = fitz.open()
pg = doc.new_page(width=W, height=H)
col_xs = [0.54 * W, 0.78 * W, 0.94 * W]
row_ys = [0.14 * H, 0.19 * H, 0.24 * H, 0.29 * H, 0.34 * H, 0.39 * H, 0.44 * H]
shape = pg.new_shape()
for y in row_ys:
    shape.draw_line((col_xs[0], y), (col_xs[-1], y))
for x in col_xs:
    shape.draw_line((x, row_ys[0]), (x, row_ys[-1]))
# Shifted bottom-right title block grid
tb_xs = [0.55 * W, 0.74 * W, 0.92 * W]
tb_ys = [0.72 * H, 0.79 * H, 0.86 * H, 0.92 * H]
for y in tb_ys:
    shape.draw_line((tb_xs[0], y), (tb_xs[-1], y))
for x in tb_xs:
    shape.draw_line((x, tb_ys[0]), (x, tb_ys[-1]))
shape.finish(color=(0, 0, 0), width=1.2)
shape.commit()

rows_text = [
    ("Equipment Number", "P1"),
    ("Rated load", "1000 kg"),
    ("Rated speed", "1.75 m/s"),
    ("Travel", "36000 mm"),
    ("Stops", "12"),
    ("Suspension", "2:1"),
]
for idx, (lbl, val) in enumerate(rows_text):
    y_txt = row_ys[idx] + 24
    pg.insert_text((col_xs[0] + 10, y_txt), lbl, fontsize=11)
    pg.insert_text((col_xs[1] + 14, y_txt), val, fontsize=11)
pg.insert_text((tb_xs[0] + 10, tb_ys[0] + 25), "GENERAL DRAWING", fontsize=11)
pg.insert_text((tb_xs[1] + 10, tb_ys[1] + 25), "PRJ-99-G-1", fontsize=11)

# Verify vector title block + vector spec grid before rasterizing
vec_info = extract_vector_table_cells(pg, 0)
assert vec_info["titleBlockBbox"] is not None, vec_info
tbx0, tby0, tbx1, tby1 = vec_info["titleBlockBbox"]
assert 0.50 <= tbx0 <= 0.60 and 0.68 <= tby0 <= 0.76, vec_info["titleBlockBbox"]

pix = pg.get_pixmap(matrix=fitz.Matrix(2.0, 2.0), alpha=False)
g_scan = fitz.open()
g_spg = g_scan.new_page(width=W, height=H)
g_spg.insert_image(g_spg.rect, pixmap=pix)
g_scan.save(${JSON.stringify(gPdfPath)})
g_scan.close()
doc.close()

# Test raster grid localization + end-to-end extraction on rasterized shifted G-Sheet
g_check = fitz.open(${JSON.stringify(gPdfPath)})
r_grid = find_spec_table_grid(g_check[0], 0, 0.0)
assert r_grid is not None and r_grid["bbox"][0] >= 0.48, r_grid
g_check.close()

g_res = se.extract_project_specs({
    "slPdfPath": ${JSON.stringify(gPdfPath)},
    "approvedPdfPath": "",
    "slPages": [{"pageNumber": 1, "sheetCategory": "G_SHEET", "sheetCode": "G-1", "rotationDeg": 0, "skewDeg": 0.0, "elevatorIds": ["P1"]}],
    "approvedPages": [],
})
g_vals = {p["canonicalKey"]: p["numericValue"] for p in g_res["slPages"][0]["specParams"]}
assert g_vals.get("rated_load") == 1000.0, g_vals
assert g_vals.get("rated_speed") == 1.75, g_vals
assert g_vals.get("travel") == 36000.0, g_vals

# 2. Tiled dual-orientation OCR near center seam on raster I-Sheet
idoc = fitz.open()
ipg = idoc.new_page(width=W, height=H)
ipg.insert_text((0.49 * W, 0.30 * H), "SH 6200", fontsize=14)
ipg.insert_text((0.28 * W, 0.51 * H), "4550 PH", fontsize=14, rotate=90)
ipg.insert_text((0.68 * W, 0.51 * H), "2600 CH", fontsize=14, rotate=90)
ipix = ipg.get_pixmap(matrix=fitz.Matrix(2.0, 2.0), alpha=False)
iscan = fitz.open()
ispg = iscan.new_page(width=W, height=H)
ispg.insert_image(ispg.rect, pixmap=ipix)
iscan.save(${JSON.stringify(iPdfPath)})
iscan.close()
idoc.close()

i_res = se.extract_project_specs({
    "slPdfPath": ${JSON.stringify(iPdfPath)},
    "approvedPdfPath": "",
    "slPages": [{"pageNumber": 1, "sheetCategory": "I_SHEET", "sheetCode": "I-1", "rotationDeg": 0, "skewDeg": 0.0, "elevatorIds": ["P1"]}],
    "approvedPages": [],
})
idims = {d["canonicalKey"]: d["numericValue"] for d in i_res["slPages"][0]["dimensionCallouts"]}
assert idims.get("shaft_headroom_sh") == 6200.0, idims
assert idims.get("pit_depth_ph") == 4550.0, idims
assert idims.get("car_height_ch") == 2600.0, idims

# Verify seam deduplication does not emit duplicate SH callouts
sh_count = sum(1 for d in i_res["slPages"][0]["dimensionCallouts"] if d["canonicalKey"] == "shaft_headroom_sh")
assert sh_count == 1, i_res["slPages"][0]["dimensionCallouts"]
print(json.dumps({"ok": True, "g_vals": g_vals, "idims": idims}))
`;

      const { stdout } = await execFileAsync(pyExe, ['-c', script], { timeout: 90000 });
      const parsed = JSON.parse(stdout.trim());
      assert.strictEqual(parsed.ok, true);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('GH-7 enforces view-cluster lift scoping, DBG safety checks, shifted item matching, and MAD floor-chart outlier verification', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-gh7-views-mad-'));
    try {
      const pyExe = await resolvePythonExecutable();
      const pyDir = path.resolve(process.cwd(), 'python');
      const script = `
import json, sys
import fitz

sys.path.insert(0, ${JSON.stringify(pyDir)})
import extractors.callouts_and_msl as cm
import extractors.floor_chart as fc_mod
from extractors.tokens import SpatialToken

# 1. Multi-view proximity clustering (side-by-side L1 left vs L2 right, dy = 0.24 > 0.16)
view_toks = [
    SpatialToken(0.18, 0.12, 0.36, 0.14, "CAR AND SHAFT PLAN FOR ELEVATOR(S): L1", "RAPIDOCR_CROP"),
    SpatialToken(0.72, 0.12, 0.90, 0.14, "CAR AND SHAFT PLAN FOR ELEVATOR(S): L2", "RAPIDOCR_CROP"),
    SpatialToken(0.20, 0.36, 0.26, 0.38, "2800 WW", "RAPIDOCR_CROP"),
    SpatialToken(0.74, 0.36, 0.80, 0.38, "2950 WW", "RAPIDOCR_CROP"),
]
clusters = cm.detect_drawing_view_clusters(view_toks)
assert len(clusters) == 2, clusters
multi_callouts = cm.extract_dimension_and_hardware_callouts(view_toks, 1, ["L1", "L2"], "RAPIDOCR_CROP", "I_SHEET")
ww_by_scope = {tuple(c["elevatorScope"]): c["numericValue"] for c in multi_callouts if c["canonicalKey"] == "shaft_width_ww"}
assert ww_by_scope.get(("L1",)) == 2800.0, ww_by_scope
assert ww_by_scope.get(("L2",)) == 2950.0, ww_by_scope

# 2. Single ambiguous DBG without Car/CWT label or BB reference -> NEEDS_VERIFICATION
single_dbg = cm.extract_dimension_and_hardware_callouts(
    [SpatialToken(0.45, 0.40, 0.52, 0.42, "1830 DBG", "RAPIDOCR_CROP")],
    2,
    ["L1"],
    "RAPIDOCR_CROP",
    "I_SHEET",
)
assert len(single_dbg) == 1 and single_dbg[0]["canonicalKey"] == "car_dbg", single_dbg
assert single_dbg[0]["verificationStatus"] == "NEEDS_VERIFICATION", single_dbg
assert "without Car/CWT label or BB reference" in (single_dbg[0].get("verificationNote") or ""), single_dbg

# 3. Relational sanity check: Car DBG <= CWT DBG flags BOTH NEEDS_VERIFICATION without dropping
doc = fitz.open()
pg = doc.new_page(width=1190, height=842)
bad_dbg_toks = [
    SpatialToken(0.40, 0.30, 0.46, 0.32, "CAR 1800 DBG", "RAPIDOCR_CROP"),
    SpatialToken(0.40, 0.45, 0.46, 0.47, "CWT 1850 DBG", "RAPIDOCR_CROP"),
    SpatialToken(0.40, 0.25, 0.46, 0.27, "1650 BB", "RAPIDOCR_CROP"),
]
cands = cm.extract_dimension_and_hardware_callouts(bad_dbg_toks, 2, ["L1"], "RAPIDOCR_CROP", "I_SHEET")
# Disable OCR recrop side-effects for pure relational check
verified_bad = cm.verify_and_recover_page_dimensions(pg, bad_dbg_toks, cands, 2, ["L1"], 0, 0.0, None, "RAPIDOCR_CROP", "I_SHEET")
car_dbg_row = next((c for c in verified_bad if c["canonicalKey"] == "car_dbg"), None)
cwt_dbg_row = next((c for c in verified_bad if c["canonicalKey"] == "cwt_dbg"), None)
assert car_dbg_row is not None and cwt_dbg_row is not None, verified_bad
assert car_dbg_row["verificationStatus"] == "NEEDS_VERIFICATION", car_dbg_row
assert cwt_dbg_row["verificationStatus"] == "NEEDS_VERIFICATION", cwt_dbg_row
assert "Car DBG <= CWT DBG" in (car_dbg_row.get("verificationNote") or ""), car_dbg_row

# 4. Shifted DESCRIPTION OF ITEMS numbering
assert cm.match_desc_item_row("7 Top Panel")[0] == "item_6_top_panel"
assert cm.match_desc_item_row("12 Handrail")[0] == "item_9_handrail"

# 5. Floor-chart sample hack removal ("10152") + MAD confidence outlier verification
assert fc_mod.expand_floor_range_tokens("10152") == ["10152"]

fc_obj = {
    "stops": [
        {"floorNo": 5, "floorMark": "4", "floorDistanceMm": None},
        {"floorNo": 4, "floorMark": "3", "floorDistanceMm": 5800},
        {"floorNo": 3, "floorMark": "2", "floorDistanceMm": 3050},
        {"floorNo": 2, "floorMark": "1", "floorDistanceMm": 3050},
        {"floorNo": 1, "floorMark": "G", "floorDistanceMm": 3100},
    ]
}
urows = [SpatialToken(0.3, 0.2 + i * 0.05, 0.32, 0.22 + i * 0.05, str(5 - i), "RAPIDOCR_CROP") for i in range(5)]

orig_fc_recrop = fc_mod.recrop_verify_token
# 5a: Genuine 5800 double-height floor confirmed at >= 0.90 confidence beats weaker close-to-median distractor
fc_mod.recrop_verify_token = lambda *a, **kw: [
    SpatialToken(0.4, 0.25, 0.44, 0.27, "3050", "RAPIDOCR_RECROP", confidence=0.72),
    SpatialToken(0.4, 0.25, 0.44, 0.27, "5800", "RAPIDOCR_RECROP", confidence=0.96),
]
try:
    fc_mod.verify_floor_chart_outliers(pg, fc_obj, urows, 0.42, 0, 0.0, None)
    assert fc_obj["stops"][1]["floorDistanceMm"] == 5800, fc_obj["stops"][1]
    assert fc_obj["stops"][1].get("distanceVerification") is None, fc_obj["stops"][1]
    assert fc_obj["travelSumMm"] == 5800 + 3050 + 3050 + 3100, fc_obj

    # 5b: Low-confidence (< 0.90) re-crop on outlier marks NEEDS_VERIFICATION
    fc_obj_low = {
        "stops": [
            {"floorNo": 4, "floorMark": "3", "floorDistanceMm": None},
            {"floorNo": 3, "floorMark": "2", "floorDistanceMm": 5900},
            {"floorNo": 2, "floorMark": "1", "floorDistanceMm": 3050},
            {"floorNo": 1, "floorMark": "G", "floorDistanceMm": 3050},
        ]
    }
    fc_mod.recrop_verify_token = lambda *a, **kw: [
        SpatialToken(0.4, 0.25, 0.44, 0.27, "5900", "RAPIDOCR_RECROP", confidence=0.81),
    ]
    fc_mod.verify_floor_chart_outliers(pg, fc_obj_low, urows[:4], 0.42, 0, 0.0, None)
    assert fc_obj_low["stops"][1].get("distanceVerification") == "NEEDS_VERIFICATION", fc_obj_low["stops"][1]
finally:
    fc_mod.recrop_verify_token = orig_fc_recrop
    doc.close()

print(json.dumps({"ok": True}))
`;
      const { stdout } = await execFileAsync(pyExe, ['-c', script], { timeout: 60000 });
      const parsed = JSON.parse(stdout.trim());
      assert.strictEqual(parsed.ok, true);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('Phase A4: propagates subViews through buildExtractionPageInputs and /extract, extracts shifted bottom-right spec tables + rotated combined dims, stamps sourceView provenance, and preserves F5a guard', async () => {
    // 1. Direct unit check on buildExtractionPageInputs subViews propagation
    const mockSlot: GadDocumentSlotMetadata = {
      slot: 'slPdf',
      originalFilename: 'combined.pdf',
      storedFilename: 'sl.pdf',
      uploadedAt: new Date().toISOString(),
      fileSizeBytes: 1024,
      pageCount: 1,
      producer: 'UnitTest',
      creator: 'UnitTest',
      documentEncodingSummary: 'NATIVE_TEXT',
      pages: [],
      discovery: [
        makeDiscoveryPage(1, 'I_SHEET', {
          elevatorIds: ['L1'],
          subViews: ['TECH_SPEC_TABLE', 'CAR_SHAFT_PLAN'] as GadSubViewTag[],
        }),
      ],
    };
    const builtInputs = buildExtractionPageInputs(mockSlot, [1], new Map());
    assert.deepStrictEqual(builtInputs[0]?.subViews, ['TECH_SPEC_TABLE', 'CAR_SHAFT_PLAN']);

    // 2. REST API /extract propagation check
    let capturedInput: SpecExtractionInput | null = null;
    const { app } = await (async () => {
      const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-a4-api-'));
      tempRoots.push(tmpRoot);
      const store = new GadWorkspaceStore(tmpRoot);
      const appInstance = createApp({
        gadWorkspaceStore: store,
        gadPdfInspector: {
          async inspectAndRender(_pdfPath: string, thumbsDir: string): Promise<PdfInspectionResult> {
            await fs.mkdir(thumbsDir, { recursive: true });
            await fs.writeFile(path.join(thumbsDir, 'page_0001.png'), Buffer.from('PNG'));
            return {
              pageCount: 1,
              producer: 'UnitTest',
              creator: 'UnitTest',
              documentEncodingSummary: 'NATIVE_TEXT',
              pages: [
                {
                  pageNumber: 1,
                  widthPt: 1190,
                  heightPt: 842,
                  orientation: 'LANDSCAPE',
                  pdfRotationDeg: 0,
                  textCharCount: 200,
                  vectorPathCount: 100,
                  imageCount: 0,
                  annotCount: 0,
                  hasShxAnnotations: false,
                  hasAdobeMarkups: false,
                  encodingKind: 'NATIVE_TEXT',
                  thumbFilename: 'page_0001.png',
                },
              ],
            };
          },
        },
        gadPageTriageWorker: {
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
        },
        gadSheetDiscoveryWorker: {
          async discoverPages(): Promise<GadPageDiscovery[]> {
            return [
              makeDiscoveryPage(1, 'I_SHEET', {
                sheetCode: null,
                elevatorIds: ['L1'],
                subViews: ['TECH_SPEC_TABLE', 'CAR_SHAFT_PLAN'],
              }),
            ];
          },
        },
        gadSpecExtractionWorker: {
          async extractSpecs(input: SpecExtractionInput) {
            capturedInput = input;
            return {
              slPages: input.slPages.map((pg) => ({
                slot: 'slPdf',
                pageNumber: pg.pageNumber,
                sheetCategory: pg.sheetCategory,
                sheetCode: pg.sheetCode,
                extractionMethod: 'NATIVE_TEXT',
                specParams: [],
                dimensionCallouts: [],
                floorCharts: [],
                digitalAnnotations: [],
                warnings: [],
              })),
              approvedPages: input.approvedPages.map((pg) => ({
                slot: 'approvedPdf',
                pageNumber: pg.pageNumber,
                sheetCategory: pg.sheetCategory,
                sheetCode: pg.sheetCode,
                extractionMethod: 'NATIVE_TEXT',
                specParams: [],
                dimensionCallouts: [],
                floorCharts: [],
                digitalAnnotations: [],
                warnings: [],
              })),
            };
          },
        },
      });
      return { app: appInstance };
    })();

    const createRes = await request(app)
      .post('/api/v1/gads/projects')
      .send({ projectName: 'Adaptive SubViews Gate', towerOrScope: 'L1' });
    const projectId = createRes.body.data.project.projectId as string;
    await request(app)
      .post(`/api/v1/gads/projects/${projectId}/files`)
      .attach('slPdf', makeFakePdfBuffer(), 'sl.pdf')
      .attach('approvedPdf', makeFakePdfBuffer(), 'app.pdf');
    await request(app).post(`/api/v1/gads/projects/${projectId}/triage`);
    await request(app).post(`/api/v1/gads/projects/${projectId}/discover`);
    const propRes = await request(app).post(`/api/v1/gads/projects/${projectId}/mapping/propose`);
    const mapping = propRes.body.data.mapping;
    await request(app)
      .put(`/api/v1/gads/projects/${projectId}/mapping`)
      .send({ elevators: mapping.elevators, sheetPairs: mapping.sheetPairs, lock: true });
    const extRes = await request(app).post(`/api/v1/gads/projects/${projectId}/extract`);
    assert.strictEqual(extRes.status, 200);
    assert.ok(capturedInput !== null);
    assert.deepStrictEqual(
      (capturedInput as SpecExtractionInput).slPages[0]?.subViews,
      ['TECH_SPEC_TABLE', 'CAR_SHAFT_PLAN']
    );

    // 3. Python worker checks for shifted bottom-right G-spec table, subView triggers, sourceView provenance & F5a guard
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-a4-py-'));
    tempRoots.push(tmpDir);
    const pyExe = await resolvePythonExecutable();
    const pyDir = path.resolve(process.cwd(), 'python');
    const shiftedPdfPath = path.join(tmpDir, 'shifted_gi.pdf');
    const mslPdfPath = path.join(tmpDir, 'subview_ms.pdf');

    const pyScript = `
import json, sys, fitz
sys.path.insert(0, ${JSON.stringify(pyDir)})
import extractors.pipeline as pl
import extractors.callouts_and_msl as cm
from extractors.table_grid import find_spec_table_grid
from extractors.tokens import SpatialToken

W, H = 1190, 842

# A) Shifted bottom-right G-Spec grid (y=0.54..0.90, x=0.52..0.95) + CAR AND SHAFT PLAN top-left (rasterized scan)
vec_doc = fitz.open()
vpg = vec_doc.new_page(width=W, height=H)
vpg.insert_text((60, 80), "CAR AND SHAFT PLAN FOR ELEVATOR(S): L1", fontsize=13)
vpg.insert_text((90, 160), "2800 WW", fontsize=14)
vpg.insert_text((90, 220), "2400 WD", fontsize=14)
vpg.insert_text((260, 220), "2600 CH", fontsize=14, rotate=90)

col_xs = [0.52 * W, 0.78 * W, 0.95 * W]
row_ys = [0.54 * H, 0.60 * H, 0.66 * H, 0.72 * H, 0.78 * H, 0.84 * H, 0.90 * H]
shp = vpg.new_shape()
for y in row_ys:
    shp.draw_line((col_xs[0], y), (col_xs[-1], y))
for x in col_xs:
    shp.draw_line((x, row_ys[0]), (x, row_ys[-1]))
shp.finish(color=(0, 0, 0), width=1.2)
shp.commit()
spec_rows = [
    ("TECHNICAL SPECIFICATION FOR ELEVATOR", "L1"),
    ("Equipment Number", "L1"),
    ("Safety code", "EN81-20:2020"),
    ("Rated load", "1600 kg"),
    ("Rated speed", "2.5 m/s"),
    ("Travel", "45000 mm"),
]
for idx, (lbl, val) in enumerate(spec_rows):
    yt = row_ys[idx] + 24
    vpg.insert_text((col_xs[0] + 8, yt), lbl, fontsize=10)
    vpg.insert_text((col_xs[1] + 10, yt), val, fontsize=10)

pix = vpg.get_pixmap(matrix=fitz.Matrix(2.0, 2.0), alpha=False)
scan_doc = fitz.open()
spg = scan_doc.new_page(width=W, height=H)
spg.insert_image(spg.rect, pixmap=pix)
scan_doc.save(${JSON.stringify(shiftedPdfPath)})
scan_doc.close()
vec_doc.close()

chk_doc = fitz.open(${JSON.stringify(shiftedPdfPath)})
grid_hit = find_spec_table_grid(chk_doc[0], 0, 0.0)
assert grid_hit is not None and grid_hit["bbox"][1] >= 0.52, grid_hit
chk_doc.close()

shifted_ext = pl.extract_project_specs({
    "slPdfPath": ${JSON.stringify(shiftedPdfPath)},
    "approvedPdfPath": "",
    "slPages": [{
        "pageNumber": 1,
        "sheetCategory": "I_SHEET",
        "sheetCode": None,
        "subViews": ["TECH_SPEC_TABLE", "CAR_SHAFT_PLAN", "CAR_SHAFT_SECTION"],
        "rotationDeg": 0,
        "skewDeg": 0.0,
        "elevatorIds": ["L1"],
    }],
    "approvedPages": [],
})
s_pg = shifted_ext["slPages"][0]
spec_by_k = {p["canonicalKey"]: p for p in s_pg["specParams"]}
assert spec_by_k.get("rated_load", {}).get("numericValue") == 1600.0, s_pg["specParams"]
assert spec_by_k.get("rated_speed", {}).get("numericValue") == 2.5, s_pg["specParams"]
assert spec_by_k.get("travel", {}).get("numericValue") == 45000.0, s_pg["specParams"]
assert spec_by_k["rated_load"].get("sourceView") == "TECH_SPEC_TABLE", spec_by_k["rated_load"]

dim_by_k = {d["canonicalKey"]: d for d in s_pg["dimensionCallouts"]}
assert dim_by_k.get("shaft_width_ww", {}).get("numericValue") == 2800.0, s_pg["dimensionCallouts"]
assert dim_by_k.get("car_height_ch", {}).get("numericValue") == 2600.0, s_pg["dimensionCallouts"]
assert dim_by_k["shaft_width_ww"].get("sourceView") == "CAR_SHAFT_PLAN", dim_by_k["shaft_width_ww"]

# B) Multi-caption mixed page + bottom-left Floor Chart + UNKNOWN_NEEDS_REVIEW sourceView=None + B-shaft travel
mixed_doc = fitz.open()
mp = mixed_doc.new_page(width=W, height=H)
mp.insert_text((60, 70), "CAR AND SHAFT PLAN", fontsize=11)
mp.insert_text((80, 120), "2800 WW", fontsize=11)
mp.insert_text((680, 70), "LIFT SECTION VIEW", fontsize=11)
mp.insert_text((700, 120), "5500 SH", fontsize=11)
mp.insert_text((700, 150), "TRAVEL: 48000 mm", fontsize=11)
mp.insert_text((680, 420), "FORCES ON PIT", fontsize=11)
mp.insert_text((700, 470), "1000 LL", fontsize=11)
mp.insert_text((60, 490), "Floor NO", fontsize=9)
mp.insert_text((115, 490), "A", fontsize=9)
mp.insert_text((145, 490), "Floor Mark", fontsize=9)
mp.insert_text((215, 490), "Floor Distance", fontsize=9)
for sy, fno, sa, fm, fd in [(520, "3", "X", "2", ""), (545, "2", "X", "1", "3250"), (570, "1", "M", "G", "4000")]:
    mp.insert_text((68, sy), fno, fontsize=9)
    mp.insert_text((115, sy), sa, fontsize=9)
    mp.insert_text((150, sy), fm, fontsize=9)
    if fd:
        mp.insert_text((220, sy), fd, fontsize=9)
for idx in range(18):
    mp.insert_text((360 + (idx % 3) * 80, 260 + (idx // 3) * 20), f"CAD {idx}", fontsize=8)

# Page 2: UNKNOWN_NEEDS_REVIEW with no captions and empty subViews
up = mixed_doc.new_page(width=W, height=H)
up.insert_text((200, 220), "2500 WW", fontsize=11)
for idx in range(26):
    up.insert_text((60, 300 + idx * 14), f"COVER NOTE {idx}", fontsize=8)

# Page 3: UNKNOWN_NEEDS_REVIEW with 0 dims (triggers dimOcrFallbackUsed)
up0 = mixed_doc.new_page(width=W, height=H)
for idx in range(28):
    up0.insert_text((60, 120 + idx * 16), f"EMPTY SHEET LINE {idx}", fontsize=8)

mp, up, up0 = mixed_doc[0], mixed_doc[1], mixed_doc[2]

orig_dual = pl.ocr_bgr_dual_orientation
pl.ocr_bgr_dual_orientation = lambda eng, bgr, region_box=(0.0, 0.0, 1.0, 1.0): []
try:
    mixed_res_p1 = pl.extract_page_structured(
        mp,
        {
            "pageNumber": 1,
            "sheetCategory": "I_SHEET",
            "sheetCode": None,
            "subViews": ["CAR_SHAFT_PLAN", "LIFT_SECTION_VIEW", "BUILDER_PIT_FORCES", "FLOOR_CHART_SCHEDULE"],
            "rotationDeg": 0,
            "skewDeg": 0.0,
            "elevatorIds": ["L1"],
        },
        "slPdf",
        None,
    )
    p1_dims = {d["canonicalKey"]: d for d in mixed_res_p1["dimensionCallouts"]}
    assert p1_dims["shaft_width_ww"]["sourceView"] == "CAR_SHAFT_PLAN", p1_dims["shaft_width_ww"]
    assert p1_dims["shaft_headroom_sh"]["sourceView"] == "LIFT_SECTION_VIEW", p1_dims["shaft_headroom_sh"]
    assert p1_dims["door_clear_width_ll"]["sourceView"] == "BUILDER_PIT_FORCES", p1_dims["door_clear_width_ll"]
    b_trav = next((s for s in mixed_res_p1["specParams"] if s["canonicalKey"] == "b_sheet_travel"), None)
    assert b_trav is not None and b_trav["sourceView"] == "LIFT_SECTION_VIEW", mixed_res_p1["specParams"]
    assert len(mixed_res_p1["floorCharts"]) == 1, mixed_res_p1
    assert mixed_res_p1["floorCharts"][0]["travelSumMm"] == 7250, mixed_res_p1["floorCharts"][0]

    unk_res = pl.extract_page_structured(
        up,
        {
            "pageNumber": 2,
            "sheetCategory": "UNKNOWN_NEEDS_REVIEW",
            "sheetCode": None,
            "subViews": [],
            "rotationDeg": 0,
            "skewDeg": 0.0,
            "elevatorIds": ["L1"],
        },
        "slPdf",
        None,
    )
    unk_ww = next((d for d in unk_res["dimensionCallouts"] if d["canonicalKey"] == "shaft_width_ww"), None)
    assert unk_ww is not None and unk_ww.get("sourceView") is None, unk_ww

    unk0_res = pl.extract_page_structured(
        up0,
        {
            "pageNumber": 3,
            "sheetCategory": "UNKNOWN_NEEDS_REVIEW",
            "sheetCode": None,
            "subViews": [],
            "rotationDeg": 0,
            "skewDeg": 0.0,
            "elevatorIds": ["L1"],
        },
        "slPdf",
        None,
    )
    assert unk0_res.get("dimOcrFallbackUsed") is True, unk0_res
finally:
    pl.ocr_bgr_dual_orientation = orig_dual
    mixed_doc.close()

# C) All caption mappings (MACHINE ROOM, VIEW FROM LANDING, HEADROOM & PIT, TOP/PIT CLEARANCES)
cap_callouts = cm.extract_dimension_and_hardware_callouts(
    [
        SpatialToken(0.10, 0.10, 0.25, 0.12, "MACHINE ROOM PLAN", "NATIVE_TEXT"),
        SpatialToken(0.12, 0.18, 0.18, 0.20, "3950 HT", "NATIVE_TEXT"),
        SpatialToken(0.60, 0.10, 0.78, 0.12, "VIEW FROM LANDING", "NATIVE_TEXT"),
        SpatialToken(0.62, 0.18, 0.68, 0.20, "1000 LL", "NATIVE_TEXT"),
        SpatialToken(0.10, 0.55, 0.28, 0.57, "HEADROOM & PIT", "NATIVE_TEXT"),
        SpatialToken(0.12, 0.62, 0.18, 0.64, "5200 SH", "NATIVE_TEXT"),
        SpatialToken(0.60, 0.55, 0.76, 0.57, "TOP CLEARANCES", "NATIVE_TEXT"),
        SpatialToken(0.62, 0.62, 0.68, 0.64, "4550 PH", "NATIVE_TEXT"),
    ],
    1,
    ["L1"],
    "NATIVE_TEXT",
)
cap_by_k = {c["canonicalKey"]: c["sourceView"] for c in cap_callouts}
assert cap_by_k.get("top_height_ht") == "MACHINE_ROOM_PLAN", cap_by_k
assert cap_by_k.get("door_clear_width_ll") == "LANDING_OPENING_VIEW", cap_by_k
assert cap_by_k.get("shaft_headroom_sh") == "AUTHORITY_CLEARANCE_TABLE", cap_by_k
assert cap_by_k.get("pit_depth_ph") == "LIFT_SECTION_VIEW", cap_by_k

# D) M/S extraction triggered via subViews=['CAR_INTERIOR_ITEMS', 'COP_PANEL_VIEW'] on UNKNOWN_NEEDS_REVIEW
ms_doc = fitz.open()
ms_pg = ms_doc.new_page(width=W, height=H)
ms_pg.insert_text((230, 120), "Main COP", fontsize=9)
ms_pg.insert_text((240, 145), "325", fontsize=9)
ms_pg.insert_text((600, 510), "DESCRIPTION OF ITEMS", fontsize=9)
ms_pg.insert_text((600, 530), "5 Side Wall", fontsize=8)
ms_pg.insert_text((730, 530), "PP10FT Steel", fontsize=8)
ms_doc.save(${JSON.stringify(mslPdfPath)})
ms_doc.close()

ms_ext = pl.extract_project_specs({
    "slPdfPath": ${JSON.stringify(mslPdfPath)},
    "approvedPdfPath": "",
    "slPages": [{
        "pageNumber": 1,
        "sheetCategory": "UNKNOWN_NEEDS_REVIEW",
        "sheetCode": None,
        "subViews": ["CAR_INTERIOR_ITEMS", "COP_PANEL_VIEW"],
        "rotationDeg": 0,
        "skewDeg": 0.0,
        "elevatorIds": ["L1"],
    }],
    "approvedPages": [],
})
ms_by_k = {s["canonicalKey"]: s for s in ms_ext["slPages"][0]["specParams"]}
assert ms_by_k.get("cop_main_width_mm", {}).get("sourceView") == "COP_PANEL_VIEW", ms_by_k
assert ms_by_k.get("item_5_side_wall", {}).get("sourceView") == "CAR_INTERIOR_ITEMS", ms_by_k

# E) F5a guard preserved even when subViews includes FLOOR_CHART_SCHEDULE on dense native-text FLOOR_CHART (< 800 drawings)
fc_doc = fitz.open()
fpg = fc_doc.new_page(width=W, height=H)
for idx in range(30):
    fpg.insert_text((60 + (idx % 5) * 120, 120 + (idx // 5) * 40), f"FC ITEM {idx}", fontsize=10)
fc_called = {"count": 0}
pl.ocr_bgr_dual_orientation = lambda *a, **kw: fc_called.__setitem__("count", fc_called["count"] + 1) or []
try:
    fc_res = pl.extract_page_structured(
        fpg,
        {
            "pageNumber": 1,
            "sheetCategory": "FLOOR_CHART",
            "sheetCode": "B-9",
            "subViews": ["FLOOR_CHART_SCHEDULE"],
            "rotationDeg": 0,
            "skewDeg": 0.0,
            "elevatorIds": ["L1"],
        },
        "slPdf",
        pl._LazyRapidOCR(),
    )
    assert fc_called["count"] == 0, "F5a regression: dual OCR must not run on dense native FLOOR_CHART"
    assert fc_res["extractionMethod"] == "NATIVE_TEXT", fc_res["extractionMethod"]
    assert fc_res.get("dimOcrFallbackUsed") is False, fc_res
finally:
    pl.ocr_bgr_dual_orientation = orig_dual
    fc_doc.close()

print(json.dumps({"ok": True}))
`;
    const { stdout } = await execFileAsync(pyExe, ['-c', pyScript], { timeout: 90000 });
    const parsed = JSON.parse(stdout.trim());
    assert.strictEqual(parsed.ok, true);
  });

  it('Floor chart extraction: normalizes Unicode ×, filters outlier recrops strictly by row Y-proximity, and recovers missed single-char side cells without breaking single-entrance charts', async () => {
    const pyExe = await resolvePythonExecutable();
    const pyDir = path.resolve(process.cwd(), 'python');
    const pyScript = `
import json, sys, fitz
sys.path.insert(0, ${JSON.stringify(pyDir)})
import extractors.floor_chart as fc_mod
from extractors.tokens import SpatialToken
from pdf_utils import create_rapidocr

# 1. Unicode lookalike service-side normalization (FC1)
assert fc_mod.normalize_service_side_token("×") == "X"
assert fc_mod.normalize_service_side_token("✕") == "X"
assert fc_mod.normalize_service_side_token("✖") == "X"
assert fc_mod.normalize_service_side_token("Х") == "X"
assert fc_mod.normalize_service_side_token("x") == "X"
assert fc_mod.normalize_service_side_token("N") == "N"
assert fc_mod.normalize_service_side_token("—") == "-"
assert fc_mod.normalize_service_side_token("?") is None

# 2. parse_single_floor_chart_strip preserves Unicode × as X in Side A & Side C
strip_toks = [
    SpatialToken(0.865, 0.040, 0.885, 0.050, "Floor NO", "RAPIDOCR_CROP"),
    SpatialToken(0.892, 0.050, 0.900, 0.060, "A", "RAPIDOCR_CROP"),
    SpatialToken(0.907, 0.050, 0.915, 0.060, "C", "RAPIDOCR_CROP"),
    SpatialToken(0.922, 0.040, 0.945, 0.050, "Floor Mark", "RAPIDOCR_CROP"),
    SpatialToken(0.955, 0.032, 0.985, 0.044, "Floor Distance", "RAPIDOCR_CROP"),
    # Floor 3
    SpatialToken(0.871, 0.068, 0.877, 0.074, "3", "RAPIDOCR_CROP"),
    SpatialToken(0.894, 0.068, 0.898, 0.074, "×", "RAPIDOCR_CROP"),
    SpatialToken(0.909, 0.068, 0.913, 0.074, "N", "RAPIDOCR_CROP"),
    SpatialToken(0.925, 0.068, 0.930, 0.074, "T", "RAPIDOCR_CROP"),
    # Floor 2
    SpatialToken(0.871, 0.078, 0.877, 0.084, "2", "RAPIDOCR_CROP"),
    SpatialToken(0.894, 0.078, 0.898, 0.084, "×", "RAPIDOCR_CROP"),
    SpatialToken(0.909, 0.078, 0.913, 0.084, "N", "RAPIDOCR_CROP"),
    SpatialToken(0.925, 0.078, 0.930, 0.084, "1", "RAPIDOCR_CROP"),
    SpatialToken(0.959, 0.078, 0.969, 0.084, "3050", "RAPIDOCR_CROP"),
    # Floor 1 (Side C = ×)
    SpatialToken(0.871, 0.088, 0.877, 0.094, "1", "RAPIDOCR_CROP"),
    SpatialToken(0.894, 0.088, 0.898, 0.094, "N", "RAPIDOCR_CROP"),
    SpatialToken(0.909, 0.088, 0.913, 0.094, "×", "RAPIDOCR_CROP"),
    SpatialToken(0.925, 0.088, 0.930, 0.094, "G", "RAPIDOCR_CROP"),
    SpatialToken(0.959, 0.088, 0.969, 0.094, "5400", "RAPIDOCR_CROP"),
]
fc_parsed = fc_mod.parse_single_floor_chart_strip(strip_toks, 7, 0, ["B-FL01"], "RAPIDOCR_CROP")
assert fc_parsed is not None and fc_parsed["hasSideCColumn"] is True, fc_parsed
assert [s["serviceSideA"] for s in fc_parsed["stops"]] == ["X", "X", "N"], fc_parsed["stops"]
assert [s["serviceSideC"] for s in fc_parsed["stops"]] == ["N", "N", "X"], fc_parsed["stops"]

# 3. Dense 56-row outlier recrop filters out higher-confidence adjacent-row distractor (FC3)
doc = fitz.open()
pg = doc.new_page(width=2384, height=1684)
dense_stops = []
dense_rows = []
mdy = 0.0101
for i in range(56):
    fno = 56 - i
    cy = 0.070 + i * mdy
    dist = None if fno == 56 else (4200 if fno == 24 else (5675 if fno == 23 else 3050))
    dense_stops.append({"floorNo": fno, "floorMark": str(fno), "floorDistanceMm": dist})
    dense_rows.append(SpatialToken(0.871, cy - 0.003, 0.877, cy + 0.003, str(fno), "RAPIDOCR_CROP"))

fc_dense = {"stops": [dict(s) for s in dense_stops]}
f24_cy = dense_rows[56 - 24].cy
f23_cy = dense_rows[56 - 23].cy
orig_recrop = fc_mod.recrop_verify_token
try:
    def _mock_recrop(_p, box, *_a, **_kw):
        mid_y = (box[1] + box[3]) * 0.5
        if abs(mid_y - f23_cy) < 0.003:
            # Adjacent F24 (4200) has HIGHER confidence than target F23 (5675)
            return [
                SpatialToken(0.959, f24_cy - 0.003, 0.969, f24_cy + 0.003, "4200", "RAPIDOCR_RECROP", confidence=0.9999),
                SpatialToken(0.959, f23_cy - 0.003, 0.969, f23_cy + 0.003, "5675", "RAPIDOCR_RECROP", confidence=0.9986),
            ]
        return [
            SpatialToken(0.959, f24_cy - 0.003, 0.969, f24_cy + 0.003, "4200", "RAPIDOCR_RECROP", confidence=0.9998),
        ]

    fc_mod.recrop_verify_token = _mock_recrop
    fc_mod.verify_floor_chart_outliers(pg, fc_dense, dense_rows, 0.968, 0, 0.0, None, median_dy=mdy)
    f23_stop = next(s for s in fc_dense["stops"] if s["floorNo"] == 23)
    assert f23_stop["floorDistanceMm"] == 5675, f23_stop
    assert f23_stop.get("distanceVerification") is None, f23_stop
    expected_sum = 53 * 3050 + 4200 + 5675
    assert fc_dense["travelSumMm"] == expected_sum, (fc_dense["travelSumMm"], expected_sum)

    # 4. If ONLY adjacent row is returned, never overwrite 5675 with 4200; flag NEEDS_VERIFICATION
    fc_miss = {"stops": [dict(s) for s in dense_stops]}
    fc_mod.recrop_verify_token = lambda *a, **kw: [
        SpatialToken(0.959, f24_cy - 0.003, 0.969, f24_cy + 0.003, "4200", "RAPIDOCR_RECROP", confidence=0.9999),
    ]
    fc_mod.verify_floor_chart_outliers(pg, fc_miss, dense_rows, 0.968, 0, 0.0, None, median_dy=mdy)
    f23_miss = next(s for s in fc_miss["stops"] if s["floorNo"] == 23)
    assert f23_miss["floorDistanceMm"] == 5675, f23_miss
    assert f23_miss.get("distanceVerification") == "NEEDS_VERIFICATION", f23_miss
finally:
    fc_mod.recrop_verify_token = orig_recrop
    doc.close()

# 5. Single-cell recovery on a real rendered PDF recovers missed 'X' and leaves col_c_x=None untouched (FC2)
doc2 = fitz.open()
W, H = 1190, 842
p2 = doc2.new_page(width=W, height=H)
shp = p2.new_shape()
shp.draw_rect(fitz.Rect(0.885 * W, 0.195 * H, 0.910 * W, 0.215 * H))
shp.finish(color=(0, 0, 0), width=0.8)
shp.commit()
p2.insert_text((0.893 * W, 0.209 * H), "X", fontsize=11)
ocr = create_rapidocr(use_det=True, use_cls=False, use_rec=True)
fc_rec = {
    "stops": [
        {"floorNo": 1, "floorMark": "G", "serviceSideA": None, "serviceSideC": None, "floorDistanceMm": 3050}
    ]
}
u_rec = [SpatialToken(0.865, 0.200, 0.875, 0.210, "1", "RAPIDOCR_CROP")]
fc_mod.recover_missing_service_side_cells(
    p2, fc_rec, u_rec, col_a_x=0.8975, col_c_x=None, col_floor_no_x=0.870, col_mark_x=0.925,
    median_dy=0.020, rotation_deg=0, skew_deg=0.0, ocr_engine=ocr
)
assert fc_rec["stops"][0]["serviceSideA"] == "X", fc_rec["stops"][0]
assert fc_rec["stops"][0].get("sideAVerification") is None, fc_rec["stops"][0]
assert fc_rec["stops"][0]["serviceSideC"] is None, fc_rec["stops"][0]
assert fc_rec["stops"][0].get("sideCVerification") is None, fc_rec["stops"][0]

# 6. C-only single-column floor chart omits A column cleanly and recovers C without touching A (FC6)
c_only_toks = [
    SpatialToken(0.865, 0.040, 0.885, 0.050, "Floor NO", "RAPIDOCR_CROP"),
    SpatialToken(0.896, 0.050, 0.904, 0.060, "C", "RAPIDOCR_CROP"),
    SpatialToken(0.922, 0.040, 0.945, 0.050, "Floor Mark", "RAPIDOCR_CROP"),
    SpatialToken(0.955, 0.032, 0.985, 0.044, "Floor Distance", "RAPIDOCR_CROP"),
    SpatialToken(0.871, 0.068, 0.877, 0.074, "2", "RAPIDOCR_CROP"),
    SpatialToken(0.898, 0.068, 0.902, 0.074, "×", "RAPIDOCR_CROP"),
    SpatialToken(0.925, 0.068, 0.930, 0.074, "1", "RAPIDOCR_CROP"),
    SpatialToken(0.871, 0.078, 0.877, 0.084, "1", "RAPIDOCR_CROP"),
    SpatialToken(0.898, 0.078, 0.902, 0.084, "X", "RAPIDOCR_CROP"),
    SpatialToken(0.925, 0.078, 0.930, 0.084, "G", "RAPIDOCR_CROP"),
    SpatialToken(0.959, 0.078, 0.969, 0.084, "3200", "RAPIDOCR_CROP"),
]
fc_c_only = fc_mod.parse_single_floor_chart_strip(c_only_toks, 7, 0, ["L1"], "RAPIDOCR_CROP")
assert fc_c_only is not None, fc_c_only
assert fc_c_only["hasSideAColumn"] is False and fc_c_only["hasSideCColumn"] is True, fc_c_only
assert [s["serviceSideA"] for s in fc_c_only["stops"]] == [None, None], fc_c_only["stops"]
assert [s["serviceSideC"] for s in fc_c_only["stops"]] == ["X", "X"], fc_c_only["stops"]

fc_rec_c = {
    "stops": [
        {"floorNo": 1, "floorMark": "G", "serviceSideA": None, "serviceSideC": None, "floorDistanceMm": 3050}
    ]
}
fc_mod.recover_missing_service_side_cells(
    p2, fc_rec_c, u_rec, col_a_x=None, col_c_x=0.8975, col_floor_no_x=0.870, col_mark_x=0.925,
    median_dy=0.020, rotation_deg=0, skew_deg=0.0, ocr_engine=ocr
)
assert fc_rec_c["stops"][0]["serviceSideA"] is None, fc_rec_c["stops"][0]
assert fc_rec_c["stops"][0].get("sideAVerification") is None, fc_rec_c["stops"][0]
assert fc_rec_c["stops"][0]["serviceSideC"] == "X", fc_rec_c["stops"][0]
assert fc_rec_c["stops"][0].get("sideCVerification") is None, fc_rec_c["stops"][0]
doc2.close()

print(json.dumps({"ok": True}))
`;
    const { stdout } = await execFileAsync(pyExe, ['-c', pyScript], { timeout: 90000 });
    const parsed = JSON.parse(stdout.trim());
    assert.strictEqual(parsed.ok, true);
  });

  it('Floor chart extraction: computes bottom-up cumulativeLevelMm and travelSumMm for both ascending and descending native-only strips (REV-02)', async () => {
    const pyExe = await resolvePythonExecutable();
    const pyDir = path.resolve(process.cwd(), 'python');
    const pyScript = `
import json, sys
sys.path.insert(0, ${JSON.stringify(pyDir)})
import extractors.floor_chart as fc_mod
from extractors.tokens import SpatialToken

hdr = [
    SpatialToken(0.865, 0.040, 0.885, 0.050, "Floor NO", "NATIVE_TEXT"),
    SpatialToken(0.892, 0.050, 0.900, 0.060, "A", "NATIVE_TEXT"),
    SpatialToken(0.922, 0.040, 0.945, 0.050, "Floor Mark", "NATIVE_TEXT"),
    SpatialToken(0.955, 0.032, 0.985, 0.044, "Floor Distance", "NATIVE_TEXT"),
]
asc_toks = hdr + [
    SpatialToken(0.871, 0.068, 0.877, 0.074, "1", "NATIVE_TEXT"),
    SpatialToken(0.894, 0.068, 0.898, 0.074, "X", "NATIVE_TEXT"),
    SpatialToken(0.925, 0.068, 0.930, 0.074, "G", "NATIVE_TEXT"),
    SpatialToken(0.959, 0.068, 0.969, 0.074, "3200", "NATIVE_TEXT"),
    SpatialToken(0.871, 0.078, 0.877, 0.084, "2", "NATIVE_TEXT"),
    SpatialToken(0.894, 0.078, 0.898, 0.084, "X", "NATIVE_TEXT"),
    SpatialToken(0.925, 0.078, 0.930, 0.084, "1", "NATIVE_TEXT"),
    SpatialToken(0.959, 0.078, 0.969, 0.084, "3050", "NATIVE_TEXT"),
    SpatialToken(0.871, 0.088, 0.877, 0.094, "3", "NATIVE_TEXT"),
    SpatialToken(0.894, 0.088, 0.898, 0.094, "X", "NATIVE_TEXT"),
    SpatialToken(0.925, 0.088, 0.930, 0.094, "2", "NATIVE_TEXT"),
]
desc_toks = hdr + [
    SpatialToken(0.871, 0.068, 0.877, 0.074, "3", "NATIVE_TEXT"),
    SpatialToken(0.894, 0.068, 0.898, 0.074, "X", "NATIVE_TEXT"),
    SpatialToken(0.925, 0.068, 0.930, 0.074, "2", "NATIVE_TEXT"),
    SpatialToken(0.871, 0.078, 0.877, 0.084, "2", "NATIVE_TEXT"),
    SpatialToken(0.894, 0.078, 0.898, 0.084, "X", "NATIVE_TEXT"),
    SpatialToken(0.925, 0.078, 0.930, 0.084, "1", "NATIVE_TEXT"),
    SpatialToken(0.959, 0.078, 0.969, 0.084, "3050", "NATIVE_TEXT"),
    SpatialToken(0.871, 0.088, 0.877, 0.094, "1", "NATIVE_TEXT"),
    SpatialToken(0.894, 0.088, 0.898, 0.094, "X", "NATIVE_TEXT"),
    SpatialToken(0.925, 0.088, 0.930, 0.094, "G", "NATIVE_TEXT"),
    SpatialToken(0.959, 0.088, 0.969, 0.094, "3200", "NATIVE_TEXT"),
]
fc_asc = fc_mod.parse_single_floor_chart_strip(asc_toks, 7, 0, ["L1"], "NATIVE_TEXT", row_verify_ctx=None)
fc_desc = fc_mod.parse_single_floor_chart_strip(desc_toks, 7, 0, ["L1"], "NATIVE_TEXT", row_verify_ctx=None)
assert fc_asc is not None and fc_asc["travelSumMm"] == 6250, fc_asc
assert [s["cumulativeLevelMm"] for s in fc_asc["stops"]] == [0, 3200, None], fc_asc["stops"]
assert fc_desc is not None and fc_desc["travelSumMm"] == 6250, fc_desc
assert [s["cumulativeLevelMm"] for s in fc_desc["stops"]] == [None, 3200, 0], fc_desc["stops"]
print(json.dumps({"ok": True}))
`;
    const { stdout } = await execFileAsync(pyExe, ['-c', pyScript], { timeout: 60000 });
    const parsed = JSON.parse(stdout.trim());
    assert.strictEqual(parsed.ok, true);
  });

  it('FIX-03: flags missing Floor 1 distance on ascending charts, keeps top blank unflagged, and crops rotated hi_mid_clip upright (REV-024, REV-035)', async () => {
    const pyExe = await resolvePythonExecutable();
    const pyDir = path.resolve(process.cwd(), 'python');
    const pyScript = `
import fitz, inspect, json, sys
sys.path.insert(0, ${JSON.stringify(pyDir)})
import extractors.floor_chart as fc_mod
from extractors.tokens import SpatialToken
import discovery.ocr_regions as ocr_regions
import redline.pipeline as redline_pipe

# 1. REV-024: ascending floorNo 1..5 with Floor 1 and Floor 5 both missing floorDistanceMm
doc = fitz.open()
pg = doc.new_page(width=1190, height=842)
asc_fc = {
    "stops": [
        {"floorNo": 1, "floorMark": "G", "floorDistanceMm": None},
        {"floorNo": 2, "floorMark": "1", "floorDistanceMm": 3200},
        {"floorNo": 3, "floorMark": "2", "floorDistanceMm": 3050},
        {"floorNo": 4, "floorMark": "3", "floorDistanceMm": 3050},
        {"floorNo": 5, "floorMark": "4", "floorDistanceMm": None},
    ]
}
asc_rows = [SpatialToken(0.3, 0.2 + i * 0.05, 0.32, 0.22 + i * 0.05, str(i + 1), "RAPIDOCR_CROP") for i in range(5)]

desc_fc = {
    "stops": [
        {"floorNo": 5, "floorMark": "4", "floorDistanceMm": None},
        {"floorNo": 4, "floorMark": "3", "floorDistanceMm": 3050},
        {"floorNo": 3, "floorMark": "2", "floorDistanceMm": 3050},
        {"floorNo": 2, "floorMark": "1", "floorDistanceMm": 3200},
        {"floorNo": 1, "floorMark": "G", "floorDistanceMm": 3100},
    ]
}
desc_rows = [SpatialToken(0.3, 0.2 + i * 0.05, 0.32, 0.22 + i * 0.05, str(5 - i), "RAPIDOCR_CROP") for i in range(5)]

orig_recrop = fc_mod.recrop_verify_token
fc_mod.recrop_verify_token = lambda *a, **kw: []
try:
    fc_mod.verify_floor_chart_outliers(pg, asc_fc, asc_rows, 0.42, 0, 0.0, None)
    assert asc_fc["stops"][0].get("distanceVerification") == "NEEDS_VERIFICATION", asc_fc["stops"][0]
    assert asc_fc["stops"][4].get("distanceVerification") is None, asc_fc["stops"][4]

    fc_mod.verify_floor_chart_outliers(pg, desc_fc, desc_rows, 0.42, 0, 0.0, None)
    assert desc_fc["stops"][0].get("distanceVerification") is None, desc_fc["stops"][0]
finally:
    fc_mod.recrop_verify_token = orig_recrop

# 2. REV-035: discovery/ocr_regions.py routes hi_mid_clip through render_crop_bgr in upright rotated coords
pg_rot = doc.new_page(width=842, height=1190)
pg_rot.draw_rect(fitz.Rect(20, 20, 822, 1170), color=(0, 0, 0), width=1.0)
calls = []
orig_render_crop = ocr_regions.render_crop_bgr
def fake_render_crop(page, norm_rect, rot_deg, skew_deg, scale, max_side=2400):
    calls.append((norm_rect, rot_deg, skew_deg, scale, max_side))
    return orig_render_crop(page, norm_rect, rot_deg, skew_deg, scale=scale, max_side=max_side)
ocr_regions.render_crop_bgr = fake_render_crop
class FakeOcr:
    def __call__(self, img):
        class Out:
            txts = ["INSTALLATION LAYOUT"]
        return Out()
try:
    ocr_regions.run_rapidocr_regions(pg_rot, 90, 0.0, "", lambda: FakeOcr())
    assert len(calls) == 1, calls
    assert calls[0][0] == (0.04, 0.20, 0.96, 0.72), calls[0]
    assert calls[0][1] == 90 and calls[0][3] == 3.2 and calls[0][4] == 2100, calls[0]
finally:
    ocr_regions.render_crop_bgr = orig_render_crop
    doc.close()

# 3. REV-035: redline/pipeline.py drops app_cache and evicts sl_cache / sl_surf_cache after last use
src = inspect.getsource(redline_pipe.hunt_redlines_for_project)
assert "app_cache" not in src, "app_cache should be removed"
assert "sl_cache.pop(sl_pno, None)" in src and "sl_surf_cache.pop(sl_pno, None)" in src

print(json.dumps({"ok": True}))
`;
    const { stdout } = await execFileAsync(pyExe, ['-c', pyScript], { timeout: 60000 });
    const parsed = JSON.parse(stdout.trim());
    assert.strictEqual(parsed.ok, true);
  });
});
