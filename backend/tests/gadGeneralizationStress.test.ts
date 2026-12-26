import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { promisify } from 'node:util';
import { buildGadChecklistCsv } from '../src/services/gads/checklistExport.service.js';
import { runDeterministicComparison } from '../src/services/gads/comparisonEngine.service.js';
import { proposeProjectMapping } from '../src/services/gads/mappingProposal.service.js';
import { PythonPageTriageWorker } from '../src/services/gads/pageTriage.service.js';
import { resolvePythonExecutable } from '../src/services/gads/pythonWorker.js';
import { getRulePack } from '../src/services/gads/rulePack.js';
import { parseLiftCanonicalParts } from '../src/services/gads/rosterReconciliation.js';
import { PythonSheetDiscoveryWorker } from '../src/services/gads/sheetDiscovery.service.js';
import { PythonSpecExtractionWorker } from '../src/services/gads/specExtraction.service.js';
import {
  GadPageDiscovery,
  GadPageExtractionResult,
  GadProjectExtractionData,
  GadProjectMapping,
  GadProjectWorkspace,
  GadSheetCategory,
} from '../src/types/gad.js';

const execFileAsync = promisify(execFile);

function makeDisc(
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
    reasons: ['stress-test'],
    ...overrides,
  };
}

function makeExtraction(
  slPages: GadPageExtractionResult[],
  approvedPages: GadPageExtractionResult[]
): GadProjectExtractionData {
  const now = '2026-12-15T00:02:00.000Z';
  const all = [...slPages, ...approvedPages];
  return {
    version: 1,
    mappingVersion: 1,
    extractedAt: now,
    slPages,
    approvedPages,
    summary: {
      extractedAt: now,
      mappingVersion: 1,
      slPagesExtracted: slPages.length,
      approvedPagesExtracted: approvedPages.length,
      specParamCount: all.reduce((s, p) => s + p.specParams.length, 0),
      dimensionCalloutCount: all.reduce((s, p) => s + p.dimensionCallouts.length, 0),
      floorChartCount: all.reduce((s, p) => s + p.floorCharts.length, 0),
      digitalAnnotationCount: all.reduce((s, p) => s + p.digitalAnnotations.length, 0),
    },
  };
}

function baseMapping(elevIds: string[]): GadProjectMapping {
  return {
    version: 1,
    locked: true,
    generatedAt: '2026-12-15T00:00:00.000Z',
    lockedAt: '2026-12-15T00:01:00.000Z',
    elevators: elevIds.map((id) => ({
      elevatorId: id,
      inSl: true,
      inApproved: true,
      status: 'MATCHED',
      similarToElevatorId: null,
      notes: '',
    })),
    sheetPairs: [
      {
        pairId: 'pair-g',
        pairKind: 'EXACT_MATCH',
        sheetCategory: 'G_SHEET',
        label: 'G-1',
        slPageNumbers: [1],
        approvedPageNumbers: [1],
        coveredElevators: elevIds,
        resolutionStatus: 'CONFIRMED',
        notes: '',
      },
      {
        pairId: 'pair-i',
        pairKind: 'EXACT_MATCH',
        sheetCategory: 'I_SHEET',
        label: 'I-1',
        slPageNumbers: [2],
        approvedPageNumbers: [2],
        coveredElevators: elevIds,
        resolutionStatus: 'CONFIRMED',
        notes: '',
      },
      {
        pairId: 'pair-fc',
        pairKind: 'EXACT_MATCH',
        sheetCategory: 'FLOOR_CHART',
        label: 'B-4 (Floor Chart)',
        slPageNumbers: [3],
        approvedPageNumbers: [3],
        coveredElevators: elevIds,
        resolutionStatus: 'CONFIRMED',
        notes: '',
      },
    ],
  };
}

describe('GH-8 Generalization Hardening Stress Suite', () => {
  const tempRoots: string[] = [];

  after(async () => {
    for (const dir of tempRoots) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('1. normalizes 4-way rotated raster CAD pages with uneven scanner illumination', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-gh8-rot-'));
    tempRoots.push(tmpDir);
    const pdfPath = path.join(tmpDir, 'rotated_shadow.pdf');
    const normDir = path.join(tmpDir, 'norm');
    const pyExe = await resolvePythonExecutable();

    const pyScript = `
import cv2, fitz, numpy as np
doc = fitz.open()
for angle in (0, 90, 180, 270):
    base = np.full((840, 1190, 3), 245, dtype=np.uint8)
    # Apply heavy uneven radial scanner vignette + corner frame + right-bottom title block
    yy, xx = np.mgrid[0:840, 0:1190]
    shade = np.clip(50 * ((xx / 1190.0) ** 2 + (yy / 840.0 - 0.3) ** 2), 0, 75).astype(np.uint8)
    base = np.clip(base.astype(np.int16) - shade[:, :, None], 140, 255).astype(np.uint8)
    cv2.rectangle(base, (25, 25), (1165, 815), (30, 30, 30), 3)
    cv2.rectangle(base, (740, 680), (1165, 815), (30, 30, 30), 2)
    cv2.putText(base, "INSTALLATION LAYOUT I-1", (755, 740), cv2.FONT_HERSHEY_SIMPLEX, 0.72, (20, 20, 20), 2)
    cv2.putText(base, "CAR AND SHAFT PLAN", (120, 140), cv2.FONT_HERSHEY_SIMPLEX, 0.85, (20, 20, 20), 2)
    for row_i in range(6):
        cv2.putText(base, f"SH {5500 + row_i * 10}  PH 4550  WW 2800", (140, 250 + row_i * 45), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (25, 25, 25), 2)
    if angle == 90:
        img = cv2.rotate(base, cv2.ROTATE_90_CLOCKWISE)
    elif angle == 180:
        img = cv2.rotate(base, cv2.ROTATE_180)
    elif angle == 270:
        img = cv2.rotate(base, cv2.ROTATE_90_COUNTERCLOCKWISE)
    else:
        img = base
    ok, buf = cv2.imencode(".png", img)
    assert ok
    pg = doc.new_page(width=img.shape[1], height=img.shape[0])
    pg.insert_image(pg.rect, stream=buf.tobytes())
doc.save(${JSON.stringify(pdfPath)})
doc.close()
`;
    await execFileAsync(pyExe, ['-c', pyScript], { timeout: 45000 });
    const worker = new PythonPageTriageWorker();
    const triage = await worker.triagePdf(pdfPath, normDir);
    assert.strictEqual(triage.length, 4);
    for (const t of triage) {
      assert.strictEqual(t.effectiveSkipped, false);
      assert.ok(t.normThumbFilename.endsWith('.png'));
    }
    const p180 = triage.find((t) => t.pageNumber === 3)!;
    assert.strictEqual(p180.effectiveRotationDeg, 180);
  });

  it('2. discovers unfamiliar short project lift IDs (L1, L2) across sheets and proposes Similar-To mapping', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-gh8-shortids-'));
    tempRoots.push(tmpDir);
    const pdfPath = path.join(tmpDir, 'short_lifts_multi.pdf');
    const pyExe = await resolvePythonExecutable();

    const pyScript = `
import fitz
doc = fitz.open()
def add_shx(pg, x, y, txt):
    a = pg.add_freetext_annot(fitz.Rect(x, y, x + 220, y + 18), txt)
    a.set_info(title="AutoCAD SHX Text", content=txt)
    a.update()

p1 = doc.new_page(width=1190, height=842)
add_shx(p1, 50, 40, "TECHNICAL SPECIFICATION FOR ELEVATOR")
add_shx(p1, 50, 62, "Equipment Number")
add_shx(p1, 210, 62, "L1")
add_shx(p1, 280, 62, "L2")
add_shx(p1, 700, 720, "GENERAL DRAWING")
add_shx(p1, 700, 750, "PRJ-77-G-1")
for k in range(18):
    add_shx(p1, 50, 120 + k * 25, f"Row {k}")

p2 = doc.new_page(width=1190, height=842)
add_shx(p2, 50, 40, "CAR AND SHAFT PLAN FOR ELEVATOR(S): L1")
add_shx(p2, 50, 68, "L2 is similar elevator of L1")
add_shx(p2, 700, 720, "INSTALLATION LAYOUT")
add_shx(p2, 700, 750, "PRJ-77-I-1")
for k in range(18):
    add_shx(p2, 50, 120 + k * 25, f"Dim {k}")

doc.save(${JSON.stringify(pdfPath)})
doc.close()
`;
    await execFileAsync(pyExe, ['-c', pyScript], { timeout: 45000 });
    const discWorker = new PythonSheetDiscoveryWorker();
    const discovered = await discWorker.discoverPages({
      pdfPath,
      originalName: 'short_lifts.pdf',
      pages: [
        { pageNumber: 1, rotationDeg: 0, skewDeg: 0 },
        { pageNumber: 2, rotationDeg: 0, skewDeg: 0 },
      ],
    });
    assert.strictEqual(discovered.length, 2);
    assert.deepStrictEqual(discovered[0].elevatorIds, ['L1', 'L2']);
    assert.ok(discovered[1].elevatorIds.includes('L1') && discovered[1].elevatorIds.includes('L2'));

    const mapping = proposeProjectMapping(discovered, discovered);
    const l2Elev = mapping.elevators.find((e) => e.elevatorId === 'L2');
    if (!l2Elev) {
      throw new Error('Expected L2 elevator in proposed mapping');
    }
    assert.strictEqual(l2Elev.similarToElevatorId, 'L1');
  });

  it('3. extracts shifted G-sheet spec tables cleanly via dynamic grid localization and English RapidOCR', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-gh8-gsheet-'));
    tempRoots.push(tmpDir);
    const pdfPath = path.join(tmpDir, 'shifted_g_spec.pdf');
    const pyExe = await resolvePythonExecutable();

    const pyScript = `
import fitz
W, H = 1190, 842
doc = fitz.open()
pg = doc.new_page(width=W, height=H)
col_xs = [0.46 * W, 0.70 * W, 0.90 * W]
row_ys = [0.20 * H, 0.25 * H, 0.30 * H, 0.35 * H, 0.40 * H, 0.45 * H]
s = pg.new_shape()
for y in row_ys:
    s.draw_line((col_xs[0], y), (col_xs[-1], y))
for x in col_xs:
    s.draw_line((x, row_ys[0]), (x, row_ys[-1]))
s.finish(color=(0, 0, 0), width=1.2)
s.commit()
rows = [
    ("Equipment Number", "P1"),
    ("Rated load", "1250 kg"),
    ("Rated speed", "2.0 m/s"),
    ("Travel", "42000 mm"),
    ("No. of stops", "14"),
]
for i, (lbl, val) in enumerate(rows):
    pg.insert_text((col_xs[0] + 10, row_ys[i] + 24), lbl, fontsize=11)
    pg.insert_text((col_xs[1] + 14, row_ys[i] + 24), val, fontsize=11)
pix = pg.get_pixmap(matrix=fitz.Matrix(2.0, 2.0), alpha=False)
scan = fitz.open()
spg = scan.new_page(width=W, height=H)
spg.insert_image(spg.rect, pixmap=pix)
scan.save(${JSON.stringify(pdfPath)})
scan.close()
doc.close()
`;
    await execFileAsync(pyExe, ['-c', pyScript], { timeout: 45000 });
    const worker = new PythonSpecExtractionWorker();
    const out = await worker.extractSpecs({
      slPdfPath: pdfPath,
      approvedPdfPath: '',
      slPages: [
        {
          pageNumber: 1,
          sheetCategory: 'G_SHEET',
          sheetCode: 'G-1',
          rotationDeg: 0,
          skewDeg: 0,
          elevatorIds: ['P1'],
        },
      ],
      approvedPages: [],
    });
    const byKey = new Map(out.slPages[0].specParams.map((p) => [p.canonicalKey, p.numericValue]));
    assert.strictEqual(byKey.get('rated_load'), 1250);
    assert.strictEqual(byKey.get('rated_speed'), 2.0);
    assert.strictEqual(byKey.get('travel'), 42000);
    assert.strictEqual(byKey.get('floors_stops'), 14);
  });

  it('4. enforces metric unit equivalence and flags incompatible units loudly (never silences mismatches)', () => {
    const mapping = baseMapping(['L1']);
    const extraction = makeExtraction(
      [
        {
          slot: 'slPdf',
          pageNumber: 1,
          sheetCategory: 'G_SHEET',
          sheetCode: 'G-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [
            {
              parameterName: 'Rated speed',
              canonicalKey: 'rated_speed',
              elevatorScope: ['L1'],
              rawValue: '1.5 m/s',
              numericValue: 1.5,
              unit: 'm/s',
              sourcePage: 1,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.96,
            },
            {
              parameterName: 'Travel',
              canonicalKey: 'travel',
              elevatorScope: ['L1'],
              rawValue: '15700 mm',
              numericValue: 15700,
              unit: 'mm',
              sourcePage: 1,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.96,
            },
            {
              parameterName: 'Rated load',
              canonicalKey: 'rated_load',
              elevatorScope: ['L1'],
              rawValue: '1000 kg',
              numericValue: 1000,
              unit: 'kg',
              sourcePage: 1,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.96,
            },
          ],
          dimensionCallouts: [],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'slPdf',
          pageNumber: 2,
          sheetCategory: 'I_SHEET',
          sheetCode: 'I-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [],
          dimensionCallouts: [
            {
              parameterName: 'Shaft Headroom (SH)',
              canonicalKey: 'shaft_headroom_sh',
              elevatorScope: ['L1'],
              rawValue: '5500 mm',
              numericValue: 5500,
              unit: 'mm',
              sourcePage: 2,
              sourceRegion: 'DIMENSION_CALLOUT',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.94,
            },
          ],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
      ],
      [
        {
          slot: 'approvedPdf',
          pageNumber: 1,
          sheetCategory: 'G_SHEET',
          sheetCode: 'G-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [
            {
              parameterName: 'Rated speed',
              canonicalKey: 'rated_speed',
              elevatorScope: ['L1'],
              rawValue: '90 m/min',
              numericValue: 90,
              unit: 'm/min',
              sourcePage: 1,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.96,
            },
            {
              parameterName: 'Travel',
              canonicalKey: 'travel',
              elevatorScope: ['L1'],
              rawValue: '15.7 m',
              numericValue: 15.7,
              unit: 'm',
              sourcePage: 1,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.96,
            },
            {
              parameterName: 'Rated load',
              canonicalKey: 'rated_load',
              elevatorScope: ['L1'],
              rawValue: '3.5 kW',
              numericValue: 3.5,
              unit: 'kW',
              sourcePage: 1,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.96,
            },
          ],
          dimensionCallouts: [],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'approvedPdf',
          pageNumber: 2,
          sheetCategory: 'I_SHEET',
          sheetCode: 'I-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [],
          dimensionCallouts: [
            {
              parameterName: 'Shaft Headroom (SH)',
              canonicalKey: 'shaft_headroom_sh',
              elevatorScope: ['L1'],
              rawValue: '5500 mm',
              numericValue: 5500,
              unit: 'mm',
              sourcePage: 2,
              sourceRegion: 'DIMENSION_CALLOUT',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.94,
            },
          ],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
      ]
    );

    const res = runDeterministicComparison({
      mapping,
      extraction,
      redlines: null,
      slDiscovery: [makeDisc(1, 'G_SHEET', { sheetCode: 'G-1', elevatorIds: ['L1'] }), makeDisc(2, 'I_SHEET', { sheetCode: 'I-1', elevatorIds: ['L1'] })],
      approvedDiscovery: [makeDisc(1, 'G_SHEET', { sheetCode: 'G-1', elevatorIds: ['L1'] }), makeDisc(2, 'I_SHEET', { sheetCode: 'I-1', elevatorIds: ['L1'] })],
    });
    const rows = res.elevatorTables?.[0]?.rows ?? [];
    assert.strictEqual(rows.find((r) => r.parameterKey === 'rated_speed')?.status, 'MATCH');
    assert.strictEqual(rows.find((r) => r.parameterKey === 'travel')?.status, 'MATCH');
    assert.strictEqual(res.ms2Verdict, 'REQUIRES_REVIEW');
    assert.ok(
      res.findings.some(
        (f) =>
          f.parameterKey === 'rated_load' &&
          f.classification === 'REQUIRES_ENGINEERING_REVIEW'
      )
    );
  });

  it('5. blocks MS2 clearance whenever any G_SHEET_CORE, STRUCTURAL_DIM, or Floor Distance is one-sided missing', () => {
    const mapping = baseMapping(['L1']);
    const extraction = makeExtraction(
      [
        {
          slot: 'slPdf',
          pageNumber: 1,
          sheetCategory: 'G_SHEET',
          sheetCode: 'G-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [
            {
              parameterName: 'Rated load',
              canonicalKey: 'rated_load',
              elevatorScope: ['L1'],
              rawValue: '1000 kg',
              numericValue: 1000,
              unit: 'kg',
              sourcePage: 1,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.96,
            },
          ],
          dimensionCallouts: [],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'slPdf',
          pageNumber: 2,
          sheetCategory: 'I_SHEET',
          sheetCode: 'I-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [],
          dimensionCallouts: [
            {
              parameterName: 'Clear Door Width (LL)',
              canonicalKey: 'door_clear_width_ll',
              elevatorScope: ['L1'],
              rawValue: '1000 LL',
              numericValue: 1000,
              unit: 'mm',
              sourcePage: 2,
              sourceRegion: 'DIMENSION_CALLOUT',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.94,
            },
          ],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'slPdf',
          pageNumber: 3,
          sheetCategory: 'FLOOR_CHART',
          sheetCode: 'B-4',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [],
          dimensionCallouts: [],
          floorCharts: [
            {
              scheduleId: 'fc-sl',
              elevatorIds: ['L1'],
              sourcePage: 3,
              totalRows: 2,
              signalizationSeries: 'KDS330',
              fixtureBindings: [],
              stops: [
                { floorNo: 2, floorMark: '1', serviceSideA: 'X', serviceSideC: null, floorDistanceMm: 3200, cumulativeLevelMm: 3500, landingDevices: [] },
                { floorNo: 1, floorMark: 'G', serviceSideA: 'M', serviceSideC: null, floorDistanceMm: 3500, cumulativeLevelMm: 0, landingDevices: [] },
              ],
              travelSumMm: 6700,
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.94,
            },
          ],
          digitalAnnotations: [],
          warnings: [],
        },
      ],
      [
        {
          slot: 'approvedPdf',
          pageNumber: 1,
          sheetCategory: 'G_SHEET',
          sheetCode: 'G-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [],
          dimensionCallouts: [],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'approvedPdf',
          pageNumber: 2,
          sheetCategory: 'I_SHEET',
          sheetCode: 'I-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [],
          dimensionCallouts: [],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'approvedPdf',
          pageNumber: 3,
          sheetCategory: 'FLOOR_CHART',
          sheetCode: 'B-4',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [],
          dimensionCallouts: [],
          floorCharts: [
            {
              scheduleId: 'fc-app',
              elevatorIds: ['L1'],
              sourcePage: 3,
              totalRows: 2,
              signalizationSeries: 'KDS330',
              fixtureBindings: [],
              stops: [
                { floorNo: 2, floorMark: '1', serviceSideA: 'X', serviceSideC: null, floorDistanceMm: null, cumulativeLevelMm: null, landingDevices: [] },
                { floorNo: 1, floorMark: 'G', serviceSideA: 'M', serviceSideC: null, floorDistanceMm: 3500, cumulativeLevelMm: 0, landingDevices: [] },
              ],
              travelSumMm: 3500,
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.94,
            },
          ],
          digitalAnnotations: [],
          warnings: [],
        },
      ]
    );

    const res = runDeterministicComparison({
      mapping,
      extraction,
      redlines: null,
      slDiscovery: [
        makeDisc(1, 'G_SHEET', { sheetCode: 'G-1', elevatorIds: ['L1'] }),
        makeDisc(2, 'I_SHEET', { sheetCode: 'I-1', elevatorIds: ['L1'] }),
        makeDisc(3, 'FLOOR_CHART', { sheetCode: 'B-4 (Floor Chart)', elevatorIds: ['L1'] }),
      ],
      approvedDiscovery: [
        makeDisc(1, 'G_SHEET', { sheetCode: 'G-1', elevatorIds: ['L1'] }),
        makeDisc(2, 'I_SHEET', { sheetCode: 'I-1', elevatorIds: ['L1'] }),
        makeDisc(3, 'FLOOR_CHART', { sheetCode: 'B-4 (Floor Chart)', elevatorIds: ['L1'] }),
      ],
    });
    assert.ok(res.ms2Verdict === 'BLOCKED' || res.ms2Verdict === 'REQUIRES_REVIEW');
    assert.ok(
      res.findings.some(
        (f) => f.parameterKey === 'rated_load' && f.classification === 'REQUIRES_ENGINEERING_REVIEW'
      )
    );
    assert.ok(
      res.findings.some(
        (f) => f.parameterKey === 'door_clear_width_ll' && f.classification === 'REQUIRES_ENGINEERING_REVIEW'
      )
    );
    assert.ok(res.findings.some((f) => f.parameterKey === 'floor_stop_2'));
  });

  it('6. marks G_SHEET structural fallbacks as VERIFY and removes G_SHEET tie-break bias on I_SHEET conflicts', () => {
    const mapping = baseMapping(['L1']);
    const extraction = makeExtraction(
      [
        {
          slot: 'slPdf',
          pageNumber: 1,
          sheetCategory: 'G_SHEET',
          sheetCode: 'G-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [
            {
              parameterName: 'Car Internal Depth',
              canonicalKey: 'car_internal_depth',
              elevatorScope: ['L1'],
              rawValue: '1600 mm',
              numericValue: 1600,
              unit: 'mm',
              sourcePage: 1,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.96,
            },
          ],
          dimensionCallouts: [
            {
              parameterName: 'SH',
              canonicalKey: 'shaft_headroom_sh',
              elevatorScope: ['L1'],
              rawValue: '5400 mm',
              numericValue: 5400,
              unit: 'mm',
              sourcePage: 1,
              sourceRegion: 'DIMENSION_CALLOUT',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.94,
            },
          ],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'slPdf',
          pageNumber: 2,
          sheetCategory: 'I_SHEET',
          sheetCode: 'I-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [],
          dimensionCallouts: [
            {
              parameterName: 'SH',
              canonicalKey: 'shaft_headroom_sh',
              elevatorScope: ['L1'],
              rawValue: '5400 SH',
              numericValue: 5400,
              unit: 'mm',
              sourcePage: 2,
              sourceRegion: 'DIMENSION_CALLOUT',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.94,
            },
            {
              parameterName: 'SH',
              canonicalKey: 'shaft_headroom_sh',
              elevatorScope: ['L1'],
              rawValue: '5500 SH',
              numericValue: 5500,
              unit: 'mm',
              sourcePage: 2,
              sourceRegion: 'DIMENSION_CALLOUT',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.94,
            },
          ],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
      ],
      [
        {
          slot: 'approvedPdf',
          pageNumber: 1,
          sheetCategory: 'G_SHEET',
          sheetCode: 'G-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [
            {
              parameterName: 'Car Internal Depth',
              canonicalKey: 'car_internal_depth',
              elevatorScope: ['L1'],
              rawValue: '1600 mm',
              numericValue: 1600,
              unit: 'mm',
              sourcePage: 1,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.96,
            },
          ],
          dimensionCallouts: [],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'approvedPdf',
          pageNumber: 2,
          sheetCategory: 'I_SHEET',
          sheetCode: 'I-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [],
          dimensionCallouts: [
            {
              parameterName: 'SH',
              canonicalKey: 'shaft_headroom_sh',
              elevatorScope: ['L1'],
              rawValue: '5400 SH',
              numericValue: 5400,
              unit: 'mm',
              sourcePage: 2,
              sourceRegion: 'DIMENSION_CALLOUT',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.94,
            },
          ],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
      ]
    );

    const res = runDeterministicComparison({
      mapping,
      extraction,
      redlines: null,
      slDiscovery: [makeDisc(1, 'G_SHEET', { sheetCode: 'G-1', elevatorIds: ['L1'] }), makeDisc(2, 'I_SHEET', { sheetCode: 'I-1', elevatorIds: ['L1'] })],
      approvedDiscovery: [makeDisc(1, 'G_SHEET', { sheetCode: 'G-1', elevatorIds: ['L1'] }), makeDisc(2, 'I_SHEET', { sheetCode: 'I-1', elevatorIds: ['L1'] })],
    });
    const rows = res.elevatorTables?.[0]?.rows ?? [];
    const ddRow = rows.find((r) => r.parameterKey === 'car_depth_dd');
    const shRow = rows.find((r) => r.parameterKey === 'shaft_headroom_sh');
    // Policy A (DEC-022): clean G-sheet fallback keeps fallbackSource='G_SHEET' provenance and
    // resolves equal values to MATCH without verification noise; genuine same-tier SH conflicts stay VERIFY / REQUIRES_REVIEW.
    assert.strictEqual(ddRow?.fallbackSource, 'G_SHEET');
    assert.strictEqual(ddRow?.status, 'MATCH');
    assert.strictEqual(shRow?.status, 'VERIFY');
    assert.strictEqual(res.ms2Verdict, 'REQUIRES_REVIEW');
  });

  it('7. preserves view-cluster scoping, genuine MAD double-height stops, reversed order, and A/C sides', async () => {
    const pyExe = await resolvePythonExecutable();
    const pyDir = path.resolve(process.cwd(), 'python');
    const pyScript = `
import json, sys, fitz
sys.path.insert(0, ${JSON.stringify(pyDir)})
import extractors.callouts_and_msl as cm
import extractors.floor_chart as fc_mod
from extractors.tokens import SpatialToken

toks = [
    SpatialToken(0.15, 0.15, 0.35, 0.17, "CAR AND SHAFT PLAN FOR ELEVATOR(S): P1", "NATIVE_TEXT"),
    SpatialToken(0.70, 0.15, 0.90, 0.17, "CAR AND SHAFT PLAN FOR ELEVATOR(S): P2", "NATIVE_TEXT"),
    SpatialToken(0.18, 0.42, 0.24, 0.44, "2750 WW", "NATIVE_TEXT"),
    SpatialToken(0.74, 0.42, 0.80, 0.44, "3000 WW", "NATIVE_TEXT"),
]
dims = cm.extract_dimension_and_hardware_callouts(toks, 1, ["P1", "P2"], "NATIVE_TEXT", "I_SHEET")
ww_map = {tuple(d["elevatorScope"]): d["numericValue"] for d in dims if d["canonicalKey"] == "shaft_width_ww"}
assert ww_map.get(("P1",)) == 2750.0 and ww_map.get(("P2",)) == 3000.0, ww_map

doc = fitz.open()
pg = doc.new_page(width=1190, height=842)
fc = {
    "stops": [
        {"floorNo": 4, "floorMark": "3", "serviceSideA": "X", "serviceSideC": None, "floorDistanceMm": None},
        {"floorNo": 3, "floorMark": "2", "serviceSideA": "X", "serviceSideC": "X", "floorDistanceMm": 5800},
        {"floorNo": 2, "floorMark": "1", "serviceSideA": "X", "serviceSideC": None, "floorDistanceMm": 3050},
        {"floorNo": 1, "floorMark": "G", "serviceSideA": "M", "serviceSideC": None, "floorDistanceMm": 3200},
    ]
}
urows = [SpatialToken(0.3, 0.2 + i * 0.05, 0.32, 0.22 + i * 0.05, str(4 - i), "RAPIDOCR_CROP") for i in range(4)]
orig = fc_mod.recrop_verify_token
fc_mod.recrop_verify_token = lambda *a, **kw: [SpatialToken(0.4, 0.25, 0.44, 0.27, "5800", "RAPIDOCR_RECROP", confidence=0.95)]
try:
    fc_mod.verify_floor_chart_outliers(pg, fc, urows, 0.42, 0, 0.0, None)
    assert fc["stops"][1]["floorDistanceMm"] == 5800
    assert [s["floorNo"] for s in fc["stops"]] == [4, 3, 2, 1]
    assert fc["travelSumMm"] == 5800 + 3050 + 3200
    assert fc["stops"][1]["cumulativeLevelMm"] == 3050 + 3200
    assert set(fc["stops"][1].keys()) >= {"floorNo", "floorMark", "serviceSideA", "serviceSideC", "floorDistanceMm"}
finally:
    fc_mod.recrop_verify_token = orig
    doc.close()
print(json.dumps({"ok": True}))
`;
    const { stdout } = await execFileAsync(pyExe, ['-c', pyScript], { timeout: 30000 });
    assert.strictEqual(JSON.parse(stdout.trim()).ok, true);
  });

  it('8. distinguishes 1-char model-code changes, abstains on ambiguous sheets, and stamps rulePackVersion on exports', async () => {
    const pyExe = await resolvePythonExecutable();
    const pyDir = path.resolve(process.cwd(), 'python');
    const pyScript = `
import json, sys
sys.path.insert(0, ${JSON.stringify(pyDir)})
from discovery.classifiers import classify_sheet_category
cat, conf, _ = classify_sheet_category("GENERAL", "", "Plan for hook at LMR", None)
assert cat == "UNKNOWN_NEEDS_REVIEW" and conf <= 0.45
print(json.dumps({"ok": True}))
`;
    const { stdout } = await execFileAsync(pyExe, ['-c', pyScript], { timeout: 30000 });
    assert.strictEqual(JSON.parse(stdout.trim()).ok, true);

    const mapping = baseMapping(['L1']);
    mapping.sheetPairs.push({
      pairId: 'pair-cop',
      pairKind: 'EXACT_MATCH',
      sheetCategory: 'COP_DRAWING',
      label: 'S-1',
      slPageNumbers: [4],
      approvedPageNumbers: [4],
      coveredElevators: ['L1'],
      resolutionStatus: 'CONFIRMED',
      notes: '',
    });
    const extraction = makeExtraction(
      [
        {
          slot: 'slPdf',
          pageNumber: 1,
          sheetCategory: 'G_SHEET',
          sheetCode: 'G-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [
            {
              parameterName: 'Safety code',
              canonicalKey: 'safety_code',
              elevatorScope: ['L1'],
              rawValue: 'EN81-20',
              numericValue: null,
              unit: null,
              sourcePage: 1,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.96,
            },
          ],
          dimensionCallouts: [],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'slPdf',
          pageNumber: 4,
          sheetCategory: 'COP_DRAWING',
          sheetCode: 'S-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [
            {
              parameterName: '1 Display Model',
              canonicalKey: 'item_1_display',
              elevatorScope: ['L1'],
              rawValue: 'KDS330',
              numericValue: null,
              unit: null,
              sourcePage: 4,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.95,
            },
          ],
          dimensionCallouts: [],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
      ],
      [
        {
          slot: 'approvedPdf',
          pageNumber: 1,
          sheetCategory: 'G_SHEET',
          sheetCode: 'G-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [
            {
              parameterName: 'Safety code',
              canonicalKey: 'safety_code',
              elevatorScope: ['L1'],
              rawValue: 'EN81-50',
              numericValue: null,
              unit: null,
              sourcePage: 1,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.96,
            },
          ],
          dimensionCallouts: [],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'approvedPdf',
          pageNumber: 4,
          sheetCategory: 'COP_DRAWING',
          sheetCode: 'S-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [
            {
              parameterName: '1 Display Model',
              canonicalKey: 'item_1_display',
              elevatorScope: ['L1'],
              rawValue: 'KDS340',
              numericValue: null,
              unit: null,
              sourcePage: 4,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.95,
            },
          ],
          dimensionCallouts: [],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
      ]
    );

    const res = runDeterministicComparison({
      mapping,
      extraction,
      redlines: null,
      slDiscovery: [
        makeDisc(1, 'G_SHEET', { sheetCode: 'G-1', elevatorIds: ['L1'] }),
        makeDisc(4, 'COP_DRAWING', { sheetCode: 'S-1', elevatorIds: ['L1'] }),
      ],
      approvedDiscovery: [
        makeDisc(1, 'G_SHEET', { sheetCode: 'G-1', elevatorIds: ['L1'] }),
        makeDisc(4, 'COP_DRAWING', { sheetCode: 'S-1', elevatorIds: ['L1'] }),
      ],
    });
    assert.strictEqual(res.rulePackVersion, getRulePack().version);
    const l1Rows = res.elevatorTables?.[0]?.rows ?? [];
    assert.strictEqual(l1Rows.find((r) => r.parameterKey === 'safety_code')?.status, 'MISMATCH');
    assert.strictEqual(l1Rows.find((r) => r.parameterKey === 'item_1_display')?.status, 'MISMATCH');

    const now = new Date().toISOString();
    const ws: GadProjectWorkspace = {
      projectId: 'stress-export',
      projectName: 'Stress Test',
      towerOrScope: 'L1',
      referenceNo: 'REF-1',
      createdAt: now,
      updatedAt: now,
      stage: 'COMPARED',
      files: {
        slPdf: null,
        approvedPdf: null,
      },
      ms2Verdict: res.ms2Verdict,
      findingCounts: res.findingCounts,
    };
    const csv = buildGadChecklistCsv(ws, res);
    assert.ok(csv.includes('RULE_PACK_VERSION'));
    assert.ok(csv.includes(getRulePack().version));
  });

  it('9. prunes prefixed tower fragments, stops trusted slot vocab at FL ref/Issue Pa9, aliases SAP IDs, and classifies B-sheet Floor Charts', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-gh9-sap-fc-'));
    tempRoots.push(tmpDir);
    const pyExe = await resolvePythonExecutable();
    const pythonDir = path.resolve(__dirname, '../python');

    // Unit checks for extract_slot_lift_ids, collect_trusted_slot_lift_vocab, and B-2 Floor Chart classification
    const unitScript = [
      'import json, sys',
      `sys.path.insert(0, ${JSON.stringify(pythonDir)})`,
      'from pdf_utils import extract_slot_lift_ids',
      'from discovery.equipment import collect_trusted_slot_lift_vocab, extract_equipment_and_towers',
      'from discovery.classifiers import classify_sheet_category, extract_drawing_and_sheet_code',
      'slot_ids = extract_slot_lift_ids("TECHNICAL SPECIFICATION FOR ELEVATOR T4-PE04")',
      'tb_lines = ["Equpment number(s)", "46261723", "FL ref, number", "Drg no", "Issue Pa9"]',
      'vocab = sorted(collect_trusted_slot_lift_vocab("LAYOUT_A_SHEET", tb_lines, [], [], [], [], []))',
      '_, _, unknown_lifts, _ = extract_equipment_and_towers([], [], [], fallback_filename="T4 PE4 Approved.pdf", sheet_category="UNKNOWN_NEEDS_REVIEW", project_lift_vocab={"T4-PE04"})',
      'drg, code = extract_drawing_and_sheet_code("LAYOUT FOR BUILDER\\nT-000940925-10-20-8-2")',
      'fc_cat, fc_conf, _ = classify_sheet_category(',
      '    "LAYOUT FOR BUILDER\\nEquipment number(s)\\nT4-PE04",',
      '    "1 2 3 4 5",',
      '    "Floor NO\\nFloor Mark\\nFloor Distance (mm)\\nKDS330\\nVIEW FROM LANDING\\nFOR LANDING CALL",',
      '    code,',
      ')',
      'print(json.dumps({"slotIds": slot_ids, "vocab": vocab, "unknownLifts": unknown_lifts, "drg": drg, "code": code, "fcCat": fc_cat, "fcConf": fc_conf}))',
    ].join('\n');

    const { stdout } = await execFileAsync(pyExe, ['-c', unitScript], { timeout: 30000, windowsHide: true });
    const unitData = JSON.parse(stdout.trim()) as {
      slotIds: string[];
      vocab: string[];
      unknownLifts: string[];
      drg: string | null;
      code: string | null;
      fcCat: string;
      fcConf: number;
    };
    assert.deepStrictEqual(unitData.slotIds, ['T4-PE04']);
    assert.deepStrictEqual(unitData.vocab, []);
    assert.deepStrictEqual(unitData.unknownLifts, []);
    assert.strictEqual(unitData.code, 'B-2');
    assert.strictEqual(unitData.fcCat, 'FLOOR_CHART');
    assert.ok(unitData.fcConf >= 0.9);

    // End-to-end synthetic multi-page VariPDM-like PDF: G-1 has T4-PE04 + SAP 46261723; I-1 & B-2 have SAP 46261723 only
    const pdfPath = path.join(tmpDir, 'sap_alias_floor_chart.pdf');
    const buildPdfScript = `
import fitz
doc = fitz.open()

# Page 1: G-1 (G-sheet header has T4-PE04, TB has SAP 46261723)
p1 = doc.new_page(width=1190, height=842)
p1.draw_rect(fitz.Rect(24, 24, 1166, 818), width=2)
p1.draw_rect(fitz.Rect(830, 650, 1166, 818), width=1.5)
p1.insert_text((45, 58), "TECHNICAL SPECIFICATION FOR ELEVATOR", fontsize=14)
p1.insert_text((260, 58), "T4-PE04", fontsize=14)
p1.insert_text((45, 92), "Safety code  EN81-20:2020", fontsize=12)
p1.insert_text((45, 118), "Rated load   1972 kg", fontsize=12)
p1.insert_text((850, 690), "GENERAL DRAWING", fontsize=13)
p1.insert_text((850, 725), "Equipment number(s)", fontsize=11)
p1.insert_text((850, 750), "46261723", fontsize=12)
p1.insert_text((850, 785), "T-0009440925-15-10-G-1", fontsize=11)

# Page 2: I-1 (SAP 46261723 in title block + view caption)
p2 = doc.new_page(width=1190, height=842)
p2.draw_rect(fitz.Rect(24, 24, 1166, 818), width=2)
p2.draw_rect(fitz.Rect(830, 650, 1166, 818), width=1.5)
p2.insert_text((180, 320), "CAR AND SHAFT PLAN: 46261723", fontsize=14)
p2.insert_text((180, 520), "MACHINE ROOM PLAN: 46261723", fontsize=14)
p2.insert_text((850, 690), "INSTALLATION LAYOUT", fontsize=13)
p2.insert_text((850, 725), "Equipment number(s)", fontsize=11)
p2.insert_text((850, 750), "46261723", fontsize=12)
p2.insert_text((850, 785), "T-0009440925-15-10-I-1", fontsize=11)

# Page 3: B-2 with Floor Chart table + Landing Opening views (SAP 46261723 in TB)
p3 = doc.new_page(width=1190, height=842)
p3.draw_rect(fitz.Rect(24, 24, 1166, 818), width=2)
p3.draw_rect(fitz.Rect(830, 650, 1166, 818), width=1.5)
p3.insert_text((120, 420), "VIEW FROM LANDING, FLOOR G, Side A STRUCTURAL OPENING", fontsize=13)
p3.insert_text((120, 600), "FOR LANDING CALL FLOOR G, Side A", fontsize=13)
p3.insert_text((860, 120), "KDS330", fontsize=12)
p3.insert_text((950, 120), "Floor NO  Floor Mark  Floor Distance (mm)", fontsize=12)
p3.insert_text((950, 155), "1  G  4100", fontsize=12)
p3.insert_text((950, 185), "2  1  3050", fontsize=12)
p3.insert_text((850, 690), "LAYOUT FOR BUILDER", fontsize=13)
p3.insert_text((850, 725), "Equipment number(s)", fontsize=11)
p3.insert_text((850, 750), "46261723", fontsize=12)
p3.insert_text((850, 785), "T-0009440925-15-10-B-2", fontsize=11)

doc.save(${JSON.stringify(pdfPath)})
doc.close()
`;
    await execFileAsync(pyExe, ['-c', buildPdfScript], { timeout: 45000, windowsHide: true });

    const discWorker = new PythonSheetDiscoveryWorker();
    const discovered = await discWorker.discoverPages({
      pdfPath,
      originalName: 'T4 PE4 SL.pdf',
      pages: [
        { pageNumber: 1, rotationDeg: 0, skewDeg: 0 },
        { pageNumber: 2, rotationDeg: 0, skewDeg: 0 },
        { pageNumber: 3, rotationDeg: 0, skewDeg: 0 },
      ],
    });
    assert.strictEqual(discovered.length, 3);
    assert.strictEqual(discovered[0]!.sheetCategory, 'G_SHEET');
    assert.strictEqual(discovered[1]!.sheetCategory, 'I_SHEET');
    assert.strictEqual(discovered[2]!.sheetCategory, 'FLOOR_CHART');
    assert.strictEqual(discovered[2]!.sheetCode, 'B-2 (Floor Chart)');
    for (const pg of discovered) {
      assert.deepStrictEqual(pg.elevatorIds, ['T4-PE04']);
    }
  });

  it('10. discovers Fire Lift FL1, rejects FX2/FY2/FCWT04/PW24/L1+L2+L3, aligns /Rotate 270 SHX coords, and avoids Builder-bullet & Floor-mark-1 truncation', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-fl1-rot270-'));
    tempRoots.push(tmpDir);
    const pyExe = await resolvePythonExecutable();
    const pythonDir = path.resolve(__dirname, '../python');

    const script = `
import json, sys
from pathlib import Path
import fitz

sys.path.insert(0, ${JSON.stringify(pythonDir)})
from pdf_utils import extract_slot_lift_ids, expand_lift_token_or_range
from discovery.classifiers import classify_sheet_category, extract_drawing_and_sheet_code, extract_revision_and_page_label
from discovery.pipeline import discover_pages
from extractors.floor_chart import _find_floor_no_headers
from extractors.spec_tables import parse_spec_table_from_tokens
from extractors.tokens import SpatialToken

# 1. FL1 allowed; FX2, FY2, FCWT04, PW24..PW30, L1+L2+L3+N+PE rejected
fl_ids = extract_slot_lift_ids("TECHNICAL SPECIFICATION FOR ELEVATOR FL1 (45909971) l1+l2+l3+n+pe PW24/30-19 FX2 FY2 FCWT04")
assert fl_ids == ["FL1"], f"Unexpected fl_ids: {fl_ids}"
assert expand_lift_token_or_range("FX2 FY2 FCWT04 FL1") == ["FL1"]

# 2. Body prose '(see drawing B-1)' must not fabricate B-1; KONE-GAD-FL1-02 parses cleanly; FL1 (45909971) not page label
assert extract_drawing_and_sheet_code("GENERAL\\nCONSTRUCTION DOCUMENTATION", "Important info (see drawing B-1)") == (None, None)
assert extract_drawing_and_sheet_code("GENERAL DRAWING\\nKONE-GAD-FL1-02", "") == ("KONE-GAD-FL1-02", None)
assert extract_revision_and_page_label(["R7", "FL1 (45909971)", "2(8)"]) == ("R7", "2(8)")

# 3. Title-block-less consultant sheet classification + ABBREVIATIONS non-false-positive
g_cat, _, _ = classify_sheet_category("CONSTRUCTION DOCUMENTATION(GFC)", "", "TECHNICAL SPECIFICATION FOR ELEVATOR\\nRated load 1632 kg\\nRated speed 3.00 m/s", None)
assert g_cat == "G_SHEET"
i_cat, _, _ = classify_sheet_category("CONSTRUCTION DOCUMENTATION(GFC)", "", "CAR AND SHAFT PLAN FL1\\nPLUMBING (WIRE) FL1", None)
assert i_cat == "I_SHEET"
b_cat, _, _ = classify_sheet_category("CONSTRUCTION DOCUMENTATION(GFC)", "", "GUAIDE RAL AND DMOING BEAM FL1 (45909971)", None)
assert b_cat == "LAYOUT_B_SHEET"
abbr_cat, _, _ = classify_sheet_category("CAR AND SHAFT PLAN", "", "ABBREVIATIONS: LP - Reservation for car interior finishes by customer; UF - Car shell floor thickness", None)
assert abbr_cat == "I_SHEET"

# 4. 'Floor mark 1' section view caption must not synthesize a phantom Floor NO header
hdrs = _find_floor_no_headers([
    SpatialToken(0.85, 0.04, 0.88, 0.05, "Floor NO", "CAD_ANNOT_TEXT"),
    SpatialToken(0.90, 0.04, 0.93, 0.05, "Floor Mark", "CAD_ANNOT_TEXT"),
    SpatialToken(0.62, 0.35, 0.68, 0.36, "Floor mark 1", "CAD_ANNOT_TEXT"),
])
assert len(hdrs) == 1

# 5. Numbered Builder Note bullets outside col_bounds must not bleed into G-sheet value column
grid = {"colXs": [0.04, 0.20, 0.29], "rowYs": [0.06, 0.09, 0.12, 0.15]}
g_toks = [
    SpatialToken(0.045, 0.065, 0.19, 0.085, "TECHNICAL SPECIFICATION FOR ELEVATOR", "RAPIDOCR_CROP"),
    SpatialToken(0.205, 0.065, 0.26, 0.085, "FL1", "RAPIDOCR_CROP"),
    SpatialToken(0.045, 0.095, 0.18, 0.115, "Equipment Number", "RAPIDOCR_CROP"),
    SpatialToken(0.205, 0.095, 0.27, 0.115, "45909971", "RAPIDOCR_CROP"),
    SpatialToken(0.045, 0.125, 0.15, 0.145, "Rated speed", "RAPIDOCR_CROP"),
    SpatialToken(0.205, 0.125, 0.26, 0.145, "3.00 m/s", "RAPIDOCR_CROP"),
    SpatialToken(0.292, 0.125, 0.305, 0.145, "7.", "RAPIDOCR_CROP"),
]
parsed_g = parse_spec_table_from_tokens(g_toks, 1, ["FL1"], "RAPIDOCR_CROP", table_grid=grid)
speed_row = next(r for r in parsed_g if r["canonicalKey"] == "rated_speed")
assert speed_row["rawValue"] == "3.00 m/s"
assert speed_row["verificationStatus"] == "VERIFIED"

# 6. /Rotate 270 SHX annotation coordinate alignment (top-right ABBREVIATIONS vs bottom-right TB)
pdf_path = Path(${JSON.stringify(path.join(tmpDir, 'rot270_shx.pdf'))})
doc = fitz.open()
pg = doc.new_page(width=842, height=1191)
pg.set_rotation(270)
# Display space is 1191 x 842; place annotations in display coords then inverse-transform into mediabox
inv = pg.derotation_matrix
def add_disp_shx(dx, dy, txt):
    r = fitz.Rect(dx, dy, dx + 140, dy + 16) * inv
    a = pg.add_freetext_annot(r, txt)
    a.set_info(title="AutoCAD SHX Text", content=txt)
    a.update()

add_disp_shx(60, 45, "CAR AND SHAFT PLAN FL1")
add_disp_shx(60, 75, "PLUMBING (WIRE) FL1")
add_disp_shx(880, 40, "ABBREVIATIONS: LP - Reservation for car interior finishes by customer " + ("x" * 100))
add_disp_shx(900, 760, "CAR AND SHAFT PLAN")
add_disp_shx(900, 785, "Equipment number(s)")
add_disp_shx(900, 805, "45909971")
add_disp_shx(900, 822, "KONE-GAD-FL1-03")
for k in range(16):
    add_disp_shx(100, 140 + k * 25, f"Dim {k}")
doc.save(str(pdf_path))
doc.close()

spec_path = Path(${JSON.stringify(path.join(tmpDir, 'rot270_spec.json'))})
spec_path.write_text(json.dumps({"pdfPath": str(pdf_path), "originalName": "rot270.pdf", "pages": [{"pageNumber": 1, "rotationDeg": 0, "skewDeg": 0.0}]}), encoding="utf-8")
disc = discover_pages(spec_path)
print(json.dumps(disc))
`;
    const { stdout } = await execFileAsync(pyExe, ['-c', script], { timeout: 60000, windowsHide: true });
    const disc = JSON.parse(stdout.trim());
    assert.strictEqual(disc.ok, true);
    assert.strictEqual(disc.pages[0].sheetCategory, 'I_SHEET');
    assert.strictEqual(disc.pages[0].drawingNumber, 'KONE-GAD-FL1-03');
    assert.ok(disc.pages[0].subViews.includes('CAR_SHAFT_PLAN'));
    assert.deepStrictEqual(disc.pages[0].elevatorIds, ['FL1']);
  });

  it('11. strips ABBREVIATIONS USED legend blocks, rejects 0-numbered lifts (D0), repairs O/D/space OCR slips, and consolidates SAP+compactKey variants', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-w1-canon-'));
    tempRoots.push(tmpDir);
    const pyExe = await resolvePythonExecutable();
    const pythonDir = path.resolve(__dirname, '../python');

    const script = `
import json, sys
from pathlib import Path
import fitz

sys.path.insert(0, ${JSON.stringify(pythonDir)})
from pdf_utils import canonicalize_lift_display, extract_slot_lift_ids, lift_canonical_key
from discovery.classifiers import detect_sub_views, sanitize_legend_text
from discovery.pipeline import discover_pages

# 1. ABBREVIATIONS USED (no colon) and standalone CAD definition lines stripped
legend_sample = "ABBREVIATIONS USED\\nWW - SHAFT WIDTH\\nDD - CAR DEPTH\\nCH - CAR INTERNAL HEIGHT\\nD0 CAR DEPTH"
cleaned = sanitize_legend_text(legend_sample)
assert cleaned.strip() == "", f"Expected empty after legend strip, got: {cleaned!r}"
views = detect_sub_views("INSTALLATION LAYOUT", "", "", legend_sample, legend_sample)
assert "TECH_SPEC_TABLE" not in views, f"Legend falsely triggered TECH_SPEC_TABLE: {views}"

# Standalone OCR-broken legend line without header
standalone_cleaned = sanitize_legend_text("D0  CAR DEPTH\\nCH - CAR INTERNAL HEIGHT\\n2750 WW")
assert "D0" not in standalone_cleaned and "CH -" not in standalone_cleaned and "2750 WW" in standalone_cleaned

# 2. 0-numbered lift guard rejects D0, C0, L0, etc. and SI unit tokens CM2/MM2/KG1/KN5
assert extract_slot_lift_ids("D0 CAR DEPTH") == []
assert extract_slot_lift_ids("C0 L0 P0 F0 E0 M0 S0") == []
assert extract_slot_lift_ids("5 cm2 area 10 MM2 20 KG1 30 KN5 50 HZ1") == []

# 3. OCR O/D->0 and 0I->01 repair + spacing normalization without rewriting FLOOR 1 / FLR 01
assert extract_slot_lift_ids("MACHINE ROOM PLAN: B-FLO1(46296785)") == ["B-FL01"]
assert extract_slot_lift_ids("T1-PEO6 FLD2 FL0I") == ["T1-PE06", "FL02", "FL01"]
assert extract_slot_lift_ids("B - FL 01") == ["B-FL01"]
assert extract_slot_lift_ids("FL 01") == ["FL01"]
assert extract_slot_lift_ids("FLOOR 1") == []
assert extract_slot_lift_ids("FLR 01") == []
assert extract_slot_lift_ids("FLOORS 1") == []

# 4. Canonical key parity checks
assert canonicalize_lift_display("B - FL 01") == "B-FL01"
assert canonicalize_lift_display("B FL 1") == "B-FL1"
assert lift_canonical_key("B-FL01")["compactKey"] == "BFL1"
assert lift_canonical_key("BFL01")["compactKey"] == "BFL1"
assert lift_canonical_key("B - FL 01")["compactKey"] == "BFL1"
assert lift_canonical_key("B-FLO1")["compactKey"] == "BFL1"
assert lift_canonical_key("B-FL1")["compactKey"] == "BFL1"
assert lift_canonical_key("FL 01")["coreKey"] == "FL1"
assert lift_canonical_key("FL 01")["prefix"] == ""

# 5. SAP + compactKey consolidation across 7-page SHX packet (BFL01 on p1, B-FL01/B-FLO1 on p2-7)
pdf_path = Path(${JSON.stringify(path.join(tmpDir, 'sap_compact_consolidate.pdf'))})
doc = fitz.open()
def add_shx(pg, x, y, txt):
    a = pg.add_freetext_annot(fitz.Rect(x, y, x + 220, y + 18), txt)
    a.set_info(title="AutoCAD SHX Text", content=txt)
    a.update()

p1 = doc.new_page(width=1190, height=842)
add_shx(p1, 50, 40, "TECHNICAL SPECIFICATION FOR ELEVATOR")
add_shx(p1, 50, 62, "Equipment Number BFL01(46296785)")
add_shx(p1, 700, 720, "GENERAL DRAWING")
add_shx(p1, 700, 750, "T-000123456-01-01-G-1")
for k in range(18):
    add_shx(p1, 50, 120 + k * 25, f"Param {k}")

for idx in range(2, 8):
    pg = doc.new_page(width=1190, height=842)
    tag = "B-FLO1(46296785)" if idx in (4, 6) else "B-FL01(46296785)"
    add_shx(pg, 50, 40, f"CAR AND SHAFT PLAN FOR ELEVATOR(S): {tag}")
    add_shx(pg, 50, 70, "ABBREVIATIONS USED")
    add_shx(pg, 50, 90, "DD - CAR DEPTH")
    add_shx(pg, 50, 110, "D0 CAR DEPTH")
    add_shx(pg, 50, 130, "CH - CAR INTERNAL HEIGHT")
    add_shx(pg, 700, 720, "INSTALLATION LAYOUT")
    add_shx(pg, 700, 750, f"T-000123456-01-01-I-{idx-1}")
    for k in range(18):
        add_shx(pg, 50, 160 + k * 25, f"Dim {k}")

doc.save(str(pdf_path))
doc.close()

spec_path = Path(${JSON.stringify(path.join(tmpDir, 'consolidate_spec.json'))})
spec_path.write_text(json.dumps({
    "pdfPath": str(pdf_path),
    "originalName": "consolidate.pdf",
    "pages": [{"pageNumber": i, "rotationDeg": 0, "skewDeg": 0.0} for i in range(1, 8)]
}), encoding="utf-8")
disc = discover_pages(spec_path)
print(json.dumps(disc))
`;
    const { stdout } = await execFileAsync(pyExe, ['-c', script], { timeout: 60000, windowsHide: true });
    const disc = JSON.parse(stdout.trim()) as {
      ok: boolean;
      pages: Array<{ pageNumber: number; elevatorIds: string[]; contractElevatorIds: string[]; subViews: string[] }>;
    };
    assert.strictEqual(disc.ok, true);
    assert.strictEqual(disc.pages.length, 7);
    for (const pg of disc.pages) {
      assert.deepStrictEqual(pg.elevatorIds, ['B-FL01']);
      assert.deepStrictEqual(pg.contractElevatorIds, ['B-FL01']);
      if (pg.pageNumber >= 2) {
        assert.ok(!pg.subViews.includes('TECH_SPEC_TABLE'), `Page ${pg.pageNumber} should not have TECH_SPEC_TABLE`);
      }
    }
  });

  it('12. verifies H2/M1/M2 fixes and TS <-> Python canonicalization parity', async () => {
    const pyExe = await resolvePythonExecutable();
    const pythonDir = path.resolve(__dirname, '../python');
    const parityInputs = [
      'B - FL 01',
      'BFL01',
      'B-FLO1',
      'T1-PE0I',
      't1-pe0i',
      'LIFT-1',
      'LIFT - 1',
      'T1-01',
      'SHL01',
      'FL 01',
      'FLOOR 1',
      'FLR 01',
    ];
    const script = `
import json, sys
sys.path.insert(0, ${JSON.stringify(pythonDir)})
from pdf_utils import extract_slot_lift_ids, lift_canonical_key
from discovery.classifiers import sanitize_legend_text
from discovery.equipment import extract_equipment_and_towers, extract_inline_lift_sap_pairs

assert extract_slot_lift_ids("t1-pe0i") == ["T1-PE01"]
assert extract_slot_lift_ids("b fl 01") == ["B-FL01"]
assert extract_slot_lift_ids("B - FL  01") == ["B-FL01"]
assert extract_slot_lift_ids("FL  01") == ["FL01"]
assert extract_slot_lift_ids("LIFT 0") == []
assert extract_slot_lift_ids("LIFT D0") == []
assert extract_slot_lift_ids("D0-D2") == []

# M2 / N2: preserve COP heading outside legend block, strip inside legend block, and stop before real CAD headers
assert "COP - CAR OPERATING PANEL" in sanitize_legend_text("COP - CAR OPERATING PANEL")
stripped_block = sanitize_legend_text(
    "ABBREVIATIONS USED\\nCOP - CAR OPERATING PANEL\\nD0 - CAR DEPTH\\n"
    "G-1 TECHNICAL SPECIFICATION\\nA-1 CAR AND SHAFT PLAN\\nPE01 - FLOOR CHART"
)
assert "CAR OPERATING" not in stripped_block and "D0 - CAR DEPTH" not in stripped_block
assert "G-1 TECHNICAL SPECIFICATION" in stripped_block
assert "A-1 CAR AND SHAFT PLAN" in stripped_block
assert "PE01 - FLOOR CHART" in stripped_block

# M2 / N6: spaced equipment lines (inline & pre_start lookback) & inline SAP pairing
assert extract_inline_lift_sap_pairs(["B FL 01 (46296785)"]) == {"46296785": "B-FL01"}
eq_raw, _, lifts, _ = extract_equipment_and_towers(
    ["Equipment Number: B - FL 01"],
    ["Equipment Number: B - FL 01"],
    [],
    sheet_category="G_SHEET",
)
assert lifts == ["B-FL01"], f"Expected ['B-FL01'], got {lifts!r} (eq_raw={eq_raw!r})"
eq_raw_pre, _, lifts_pre, _ = extract_equipment_and_towers(
    ["B FL 01", "Equipment Number:"],
    ["B FL 01", "Equipment Number:"],
    [],
    sheet_category="G_SHEET",
)
assert lifts_pre == ["B-FL01"], f"Expected ['B-FL01'], got {lifts_pre!r} (eq_raw={eq_raw_pre!r})"

inputs = ${JSON.stringify(parityInputs)}
print(json.dumps({s: lift_canonical_key(s) for s in inputs}))
`;
    const { stdout } = await execFileAsync(pyExe, ['-c', script], {
      timeout: 60000,
      windowsHide: true,
    });
    const pyResults = JSON.parse(stdout.trim()) as Record<string, Record<string, unknown>>;
    for (const raw of parityInputs) {
      assert.deepStrictEqual(
        parseLiftCanonicalParts(raw),
        pyResults[raw],
        `TS/Python canonicalization mismatch for "${raw}"`
      );
    }
  });
});
