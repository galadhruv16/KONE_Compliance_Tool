import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { promisify } from 'node:util';
import { runDeterministicComparison } from '../src/services/gads/comparisonEngine.service.js';
import { proposeProjectMapping } from '../src/services/gads/mappingProposal.service.js';
import { PythonPageTriageWorker } from '../src/services/gads/pageTriage.service.js';
import { resolvePythonExecutable } from '../src/services/gads/pythonWorker.js';
import { PythonSheetDiscoveryWorker } from '../src/services/gads/sheetDiscovery.service.js';
import { PythonSpecExtractionWorker } from '../src/services/gads/specExtraction.service.js';
import { buildExtractionPageInputs } from '../src/services/gads/workspace/analysisStage.js';
import {
  GadDocumentSlotMetadata,
  GadPageDiscovery,
  GadPageTriageState,
  GadProjectExtractionData,
  GadProjectMapping,
} from '../src/types/gad.js';

const execFileAsync = promisify(execFile);

function makeSlotMeta(
  slot: 'slPdf' | 'approvedPdf',
  filename: string,
  triage: GadPageTriageState[],
  discovery: GadPageDiscovery[]
): GadDocumentSlotMetadata {
  return {
    slot,
    originalFilename: filename,
    storedFilename: filename,
    uploadedAt: new Date().toISOString(),
    fileSizeBytes: 1024,
    pageCount: discovery.length,
    producer: 'AdaptiveTest',
    creator: 'AdaptiveTest',
    documentEncodingSummary: 'NATIVE_TEXT',
    pages: [],
    triage,
    discovery,
  };
}

function buildPairLiftLookups(mapping: GadProjectMapping) {
  const slLiftMap = new Map<number, string[]>();
  const appLiftMap = new Map<number, string[]>();
  const slPageSet = new Set<number>();
  const appPageSet = new Set<number>();

  for (const pair of mapping.sheetPairs) {
    if (pair.resolutionStatus === 'INTENTIONALLY_OMITTED') continue;
    for (const p of pair.slPageNumbers) {
      slPageSet.add(p);
      slLiftMap.set(p, Array.from(new Set([...(slLiftMap.get(p) ?? []), ...pair.coveredElevators])));
    }
    for (const p of pair.approvedPageNumbers) {
      appPageSet.add(p);
      appLiftMap.set(p, Array.from(new Set([...(appLiftMap.get(p) ?? []), ...pair.coveredElevators])));
    }
  }
  return {
    slNumbers: Array.from(slPageSet).sort((a, b) => a - b),
    appNumbers: Array.from(appPageSet).sort((a, b) => a - b),
    slLiftMap,
    appLiftMap,
  };
}

async function runAdaptiveEndToEnd(params: {
  slPdfPath: string;
  appPdfPath: string;
  tmpDir: string;
}) {
  const { slPdfPath, appPdfPath, tmpDir } = params;
  const triageWorker = new PythonPageTriageWorker();
  const discWorker = new PythonSheetDiscoveryWorker();
  const specWorker = new PythonSpecExtractionWorker();

  const [slTriage, appTriage] = await Promise.all([
    triageWorker.triagePdf(slPdfPath, path.join(tmpDir, 'sl_norm')),
    triageWorker.triagePdf(appPdfPath, path.join(tmpDir, 'app_norm')),
  ]);

  const activeSl = slTriage
    .filter((t) => !t.effectiveSkipped)
    .map((t) => ({
      pageNumber: t.pageNumber,
      rotationDeg: t.effectiveRotationDeg,
      skewDeg: t.skewDeg,
    }));
  const activeApp = appTriage
    .filter((t) => !t.effectiveSkipped)
    .map((t) => ({
      pageNumber: t.pageNumber,
      rotationDeg: t.effectiveRotationDeg,
      skewDeg: t.skewDeg,
    }));

  const [slDisc, appDisc] = await Promise.all([
    discWorker.discoverPages({
      pdfPath: slPdfPath,
      originalName: path.basename(slPdfPath),
      pages: activeSl,
    }),
    discWorker.discoverPages({
      pdfPath: appPdfPath,
      originalName: path.basename(appPdfPath),
      pages: activeApp,
    }),
  ]);

  const mapping = proposeProjectMapping(slDisc, appDisc);
  mapping.locked = true;
  mapping.lockedAt = new Date().toISOString();

  const slSlot = makeSlotMeta('slPdf', path.basename(slPdfPath), slTriage, slDisc);
  const appSlot = makeSlotMeta('approvedPdf', path.basename(appPdfPath), appTriage, appDisc);
  const { slNumbers, appNumbers, slLiftMap, appLiftMap } = buildPairLiftLookups(mapping);

  const extracted = await specWorker.extractSpecs({
    slPdfPath,
    approvedPdfPath: appPdfPath,
    slPages: buildExtractionPageInputs(slSlot, slNumbers, slLiftMap),
    approvedPages: buildExtractionPageInputs(appSlot, appNumbers, appLiftMap),
  });

  const extraction: GadProjectExtractionData = {
    version: 1,
    mappingVersion: mapping.version,
    extractedAt: new Date().toISOString(),
    slPages: extracted.slPages,
    approvedPages: extracted.approvedPages,
    summary: {
      extractedAt: new Date().toISOString(),
      mappingVersion: mapping.version,
      slPagesExtracted: extracted.slPages.length,
      approvedPagesExtracted: extracted.approvedPages.length,
      specParamCount: [...extracted.slPages, ...extracted.approvedPages].reduce(
        (sum, pg) => sum + pg.specParams.length,
        0
      ),
      dimensionCalloutCount: [...extracted.slPages, ...extracted.approvedPages].reduce(
        (sum, pg) => sum + pg.dimensionCallouts.length,
        0
      ),
      floorChartCount: [...extracted.slPages, ...extracted.approvedPages].reduce(
        (sum, pg) => sum + pg.floorCharts.length,
        0
      ),
      digitalAnnotationCount: [...extracted.slPages, ...extracted.approvedPages].reduce(
        (sum, pg) => sum + pg.digitalAnnotations.length,
        0
      ),
    },
  };

  const comparison = runDeterministicComparison({
    mapping,
    extraction,
    redlines: null,
    slDiscovery: slDisc,
    approvedDiscovery: appDisc,
  });

  return { slTriage, appTriage, slDisc, appDisc, mapping, extraction, comparison };
}

describe('Phase A6 Adaptive Layout-Agnostic GAD End-to-End Scenarios', () => {
  const tempDirs: string[] = [];

  after(async () => {
    await Promise.all(tempDirs.map((dir) => fs.rm(dir, { recursive: true, force: true })));
  });

  it('Scenario 1: Combined & shifted bottom-right G+I raster sheet vs. conventional 2-page SL packet discovers both views, pairs 1-to-2, and compares with 0 MISSING', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-a6-s1-'));
    tempDirs.push(tmpDir);
    const slPdf = path.join(tmpDir, 'sl_conv.pdf');
    const appPdf = path.join(tmpDir, 'app_combined_shifted.pdf');
    const pyExe = await resolvePythonExecutable();

    const buildScript = `
import fitz
W, H = 1190, 842

# SL Page 1: Conventional G-1
sl = fitz.open()
g_pg = sl.new_page(width=W, height=H)
g_pg.draw_rect(fitz.Rect(24, 24, W - 24, H - 24), width=2)
g_pg.draw_rect(fitz.Rect(830, 670, W - 24, H - 24), width=1.5)
g_col = [45, 290, 460]
g_row = [45 + i * 38 for i in range(9)]
shp = g_pg.new_shape()
for y in g_row:
    shp.draw_line((g_col[0], y), (g_col[-1], y))
for x in g_col:
    shp.draw_line((x, g_row[0]), (x, g_row[-1]))
shp.finish(color=(0, 0, 0), width=1.0)
shp.commit()
spec_rows = [
    ("TECHNICAL SPECIFICATION FOR ELEVATOR", "L1"),
    ("Equipment Number", "L1"),
    ("Safety code", "EN81-20:2020"),
    ("Rated load", "1600 kg"),
    ("Rated speed", "2.5 m/s"),
    ("Travel", "45000 mm"),
    ("Door width", "1000 mm"),
    ("Door height", "2100 mm"),
]
for idx, (lbl, val) in enumerate(spec_rows):
    g_pg.insert_text((g_col[0] + 8, g_row[idx] + 24), lbl, fontsize=11)
    g_pg.insert_text((g_col[1] + 10, g_row[idx] + 24), val, fontsize=11)
g_pg.insert_text((850, 705), "GENERAL DRAWING", fontsize=12)
g_pg.insert_text((850, 735), "Equipment number(s)", fontsize=10)
g_pg.insert_text((850, 760), "L1", fontsize=11)
g_pg.insert_text((850, 788), "T-000100100-10-10-G-1", fontsize=10)
for k in range(18):
    g_pg.insert_text((560, 120 + k * 22), f"SL SPEC NOTE {k}", fontsize=8)

# SL Page 2: Conventional I-1
i_pg = sl.new_page(width=W, height=H)
i_pg.draw_rect(fitz.Rect(24, 24, W - 24, H - 24), width=2)
i_pg.draw_rect(fitz.Rect(830, 670, W - 24, H - 24), width=1.5)
i_pg.insert_text((80, 90), "CAR AND SHAFT PLAN FOR ELEVATOR(S): L1", fontsize=13)
i_pg.insert_text((100, 155), "2800 WW", fontsize=13)
i_pg.insert_text((100, 200), "2400 WD", fontsize=13)
i_pg.insert_text((100, 245), "2600 CH", fontsize=13)
i_pg.insert_text((850, 705), "INSTALLATION LAYOUT", fontsize=12)
i_pg.insert_text((850, 735), "Equipment number(s)", fontsize=10)
i_pg.insert_text((850, 760), "L1", fontsize=11)
i_pg.insert_text((850, 788), "T-000100100-10-10-I-1", fontsize=10)
for k in range(18):
    i_pg.insert_text((520, 120 + k * 22), f"CAD DIM REF {k}", fontsize=8)
sl.save(${JSON.stringify(slPdf)})
sl.close()

# Approved Page 1: Rasterized Combined & Shifted (G spec table in bottom-right y=0.52..0.90 + CAR AND SHAFT PLAN in top-left, no KONE sheet code)
vec = fitz.open()
vpg = vec.new_page(width=W, height=H)
vpg.draw_rect(fitz.Rect(24, 24, W - 24, H - 24), width=2)
vpg.insert_text((60, 70), "CAR AND SHAFT PLAN FOR ELEVATOR(S): L1", fontsize=13)
vpg.insert_text((80, 150), "2800 WW", fontsize=14)
vpg.insert_text((80, 210), "2400 WD", fontsize=14)
vpg.insert_text((260, 210), "2600 CH", fontsize=14, rotate=90)

col_xs = [0.52 * W, 0.78 * W, 0.95 * W]
row_ys = [0.53 * H + i * (0.37 * H / 8.0) for i in range(9)]
shp2 = vpg.new_shape()
for y in row_ys:
    shp2.draw_line((col_xs[0], y), (col_xs[-1], y))
for x in col_xs:
    shp2.draw_line((x, row_ys[0]), (x, row_ys[-1]))
shp2.finish(color=(0, 0, 0), width=1.2)
shp2.commit()
for idx, (lbl, val) in enumerate(spec_rows):
    yt = row_ys[idx] + 22
    vpg.insert_text((col_xs[0] + 8, yt), lbl, fontsize=10)
    vpg.insert_text((col_xs[1] + 10, yt), val, fontsize=10)

pix = vpg.get_pixmap(matrix=fitz.Matrix(2.0, 2.0), alpha=False)
app = fitz.open()
apg = app.new_page(width=W, height=H)
apg.insert_image(apg.rect, pixmap=pix)
app.save(${JSON.stringify(appPdf)})
app.close()
vec.close()
`;
    await execFileAsync(pyExe, ['-c', buildScript], { timeout: 60000, windowsHide: true });

    const { appDisc, mapping, comparison } = await runAdaptiveEndToEnd({
      slPdfPath: slPdf,
      appPdfPath: appPdf,
      tmpDir,
    });

    assert.strictEqual(appDisc.length, 1);
    const appViews = new Set(appDisc[0]!.subViews ?? []);
    assert.ok(appViews.has('TECH_SPEC_TABLE'), `Expected TECH_SPEC_TABLE in ${[...appViews]}`);
    assert.ok(appViews.has('CAR_SHAFT_PLAN'), `Expected CAR_SHAFT_PLAN in ${[...appViews]}`);

    const paired = mapping.sheetPairs.filter(
      (p) => p.slPageNumbers.length > 0 && p.approvedPageNumbers.length > 0
    );
    assert.strictEqual(paired.length, 1);
    assert.deepStrictEqual(paired[0]!.slPageNumbers, [1, 2]);
    assert.deepStrictEqual(paired[0]!.approvedPageNumbers, [1]);

    const tbl = comparison.elevatorTables?.find((t) => t.elevatorId === 'L1');
    assert.ok(tbl);
    assert.strictEqual(tbl.counts.missing, 0);
    assert.strictEqual(tbl.counts.mismatch, 0);
    assert.strictEqual(
      tbl.rows.find((r) => r.section === 'G_SHEET_CORE' && r.parameterKey === 'rated_load')?.status,
      'MATCH'
    );
    assert.strictEqual(
      tbl.rows.find((r) => r.section === 'STRUCTURAL_DIM' && r.parameterKey === 'shaft_width_ww')
        ?.status,
      'MATCH'
    );
  });

  it('Scenario 2: Combined SL Installation Layout vs. 2 split Approved pages without sheet codes pairs 1-to-2 via view-overlap and reconciles all dims', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-a6-s2-'));
    tempDirs.push(tmpDir);
    const slPdf = path.join(tmpDir, 'sl_combined_i.pdf');
    const appPdf = path.join(tmpDir, 'app_split_i.pdf');
    const pyExe = await resolvePythonExecutable();

    const buildScript = `
import fitz
W, H = 1190, 842

# SL Page 1: Combined Plan + Section, consultant border, no I-1 sheet code
sl = fitz.open()
sp = sl.new_page(width=W, height=H)
sp.draw_rect(fitz.Rect(20, 20, W - 20, H - 20), width=1.8)
sp.draw_rect(fitz.Rect(820, 680, W - 20, H - 20), width=1.4)
sp.insert_text((70, 80), "CAR AND SHAFT PLAN FOR ELEVATOR(S): P1", fontsize=12)
sp.insert_text((90, 140), "2800 WW", fontsize=12)
sp.insert_text((90, 180), "2400 WD", fontsize=12)
sp.insert_text((90, 220), "2100 BB", fontsize=12)
sp.insert_text((90, 260), "1600 DD", fontsize=12)
sp.insert_text((620, 80), "LIFT SECTION VIEW FOR ELEVATOR(S): P1", fontsize=12)
sp.insert_text((640, 140), "5500 SH", fontsize=12)
sp.insert_text((640, 180), "1900 PH", fontsize=12)
sp.insert_text((640, 220), "2600 CH", fontsize=12)
sp.insert_text((840, 710), "CONSULTANT GAD BORDER", fontsize=11)
sp.insert_text((840, 740), "Equipment number(s)", fontsize=10)
sp.insert_text((840, 765), "P1", fontsize=11)
sp.insert_text((840, 792), "CONS-PRJ-2001", fontsize=10)
for k in range(20):
    sp.insert_text((400, 320 + k * 18), f"CAD ELEMENT {k}", fontsize=8)
sl.save(${JSON.stringify(slPdf)})
sl.close()

# Approved Page 1: Split CAR AND SHAFT PLAN (no I-1 sheet code)
app = fitz.open()
ap1 = app.new_page(width=W, height=H)
ap1.draw_rect(fitz.Rect(20, 20, W - 20, H - 20), width=1.8)
ap1.draw_rect(fitz.Rect(820, 680, W - 20, H - 20), width=1.4)
ap1.insert_text((70, 80), "CAR AND SHAFT PLAN FOR ELEVATOR(S): P1", fontsize=12)
ap1.insert_text((90, 140), "2800 WW", fontsize=12)
ap1.insert_text((90, 180), "2400 WD", fontsize=12)
ap1.insert_text((90, 220), "2100 BB", fontsize=12)
ap1.insert_text((90, 260), "1600 DD", fontsize=12)
ap1.insert_text((840, 710), "CONSULTANT GAD BORDER", fontsize=11)
ap1.insert_text((840, 740), "Equipment number(s)", fontsize=10)
ap1.insert_text((840, 765), "P1", fontsize=11)
ap1.insert_text((840, 792), "CONS-PRJ-2001-PLAN", fontsize=10)
for k in range(20):
    ap1.insert_text((400, 320 + k * 18), f"CAD PLAN REF {k}", fontsize=8)

# Approved Page 2: Split LIFT SECTION VIEW (no I-1 sheet code)
ap2 = app.new_page(width=W, height=H)
ap2.draw_rect(fitz.Rect(20, 20, W - 20, H - 20), width=1.8)
ap2.draw_rect(fitz.Rect(820, 680, W - 20, H - 20), width=1.4)
ap2.insert_text((70, 80), "LIFT SECTION VIEW FOR ELEVATOR(S): P1", fontsize=12)
ap2.insert_text((90, 140), "5500 SH", fontsize=12)
ap2.insert_text((90, 180), "1900 PH", fontsize=12)
ap2.insert_text((90, 220), "2600 CH", fontsize=12)
ap2.insert_text((840, 710), "CONSULTANT GAD BORDER", fontsize=11)
ap2.insert_text((840, 740), "Equipment number(s)", fontsize=10)
ap2.insert_text((840, 765), "P1", fontsize=11)
ap2.insert_text((840, 792), "CONS-PRJ-2001-SEC", fontsize=10)
for k in range(20):
    ap2.insert_text((400, 320 + k * 18), f"CAD SEC REF {k}", fontsize=8)
app.save(${JSON.stringify(appPdf)})
app.close()
`;
    await execFileAsync(pyExe, ['-c', buildScript], { timeout: 60000, windowsHide: true });

    const { slDisc, appDisc, mapping, comparison } = await runAdaptiveEndToEnd({
      slPdfPath: slPdf,
      appPdfPath: appPdf,
      tmpDir,
    });

    assert.strictEqual(slDisc[0]!.sheetCode, null);
    assert.ok(slDisc[0]!.subViews?.includes('CAR_SHAFT_PLAN'));
    assert.ok(slDisc[0]!.subViews?.includes('LIFT_SECTION_VIEW'));
    assert.strictEqual(appDisc[0]!.sheetCode, null);
    assert.strictEqual(appDisc[1]!.sheetCode, null);

    const paired = mapping.sheetPairs.filter(
      (p) => p.slPageNumbers.length > 0 && p.approvedPageNumbers.length > 0
    );
    assert.strictEqual(paired.length, 1);
    assert.deepStrictEqual(paired[0]!.slPageNumbers, [1]);
    assert.deepStrictEqual(paired[0]!.approvedPageNumbers, [1, 2]);
    assert.strictEqual(
      mapping.sheetPairs.some(
        (p) => p.pairKind === 'UNMATCHED_SL_SHEET' || p.pairKind === 'UNMATCHED_APPROVED_SHEET'
      ),
      false
    );

    const tbl = comparison.elevatorTables?.find((t) => t.elevatorId === 'P1');
    assert.ok(tbl);
    for (const key of [
      'shaft_width_ww',
      'shaft_depth_wd',
      'car_width_bb',
      'car_depth_dd',
      'shaft_headroom_sh',
      'pit_depth_ph',
      'car_height_ch',
    ]) {
      assert.strictEqual(
        tbl.rows.find((r) => r.parameterKey === key)?.status,
        'MATCH',
        `Expected ${key} to reconcile cleanly across 1-to-2 split`
      );
    }
    assert.strictEqual(comparison.ms2Verdict, 'CLEAR_WITH_LOCAL_NOTES');
  });

  it('Scenario 3: Approved packet omits I_SHEET entirely; Tier 2/3 view fallbacks hydrate SH/PH/CH/WW/WD/LL/LR/Travel and flag real mismatches', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-a6-s3-'));
    tempDirs.push(tmpDir);
    const slPdf = path.join(tmpDir, 'sl_with_i.pdf');
    const appPdf = path.join(tmpDir, 'app_no_i.pdf');
    const pyExe = await resolvePythonExecutable();

    const buildScript = `
import fitz
W, H = 1190, 842

# SL: G-1 + I-1 + B-4 (Floor Chart)
sl = fitz.open()
g = sl.new_page(width=W, height=H)
g.draw_rect(fitz.Rect(24, 24, W - 24, H - 24), width=2)
g.draw_rect(fitz.Rect(830, 670, W - 24, H - 24), width=1.5)
g.insert_text((50, 60), "TECHNICAL SPECIFICATION FOR ELEVATOR", fontsize=12)
g.insert_text((290, 60), "L1", fontsize=12)
g.insert_text((50, 95), "Equipment Number", fontsize=11)
g.insert_text((290, 95), "L1", fontsize=11)
g.insert_text((50, 125), "Rated load", fontsize=11)
g.insert_text((290, 125), "1600 kg", fontsize=11)
g.insert_text((50, 155), "Travel", fontsize=11)
g.insert_text((290, 155), "42000 mm", fontsize=11)
g.insert_text((850, 705), "GENERAL DRAWING", fontsize=12)
g.insert_text((850, 735), "Equipment number(s)", fontsize=10)
g.insert_text((850, 760), "L1", fontsize=11)
g.insert_text((850, 788), "T-000200200-10-10-G-1", fontsize=10)
for k in range(18):
    g.insert_text((520, 120 + k * 22), f"G NOTE {k}", fontsize=8)

ip = sl.new_page(width=W, height=H)
ip.draw_rect(fitz.Rect(24, 24, W - 24, H - 24), width=2)
ip.draw_rect(fitz.Rect(830, 670, W - 24, H - 24), width=1.5)
ip.insert_text((60, 70), "CAR AND SHAFT PLAN FOR ELEVATOR(S): L1", fontsize=12)
ip.insert_text((80, 125), "2800 WW", fontsize=12)
ip.insert_text((80, 165), "2400 WD", fontsize=12)
ip.insert_text((80, 205), "1000 LL", fontsize=12)
ip.insert_text((80, 245), "1200 LR", fontsize=12)
ip.insert_text((560, 70), "LIFT SECTION VIEW FOR ELEVATOR(S): L1", fontsize=12)
ip.insert_text((580, 125), "5500 SH", fontsize=12)
ip.insert_text((580, 165), "1900 PH", fontsize=12)
ip.insert_text((580, 205), "2600 CH", fontsize=12)
ip.insert_text((850, 705), "INSTALLATION LAYOUT", fontsize=12)
ip.insert_text((850, 735), "Equipment number(s)", fontsize=10)
ip.insert_text((850, 760), "L1", fontsize=11)
ip.insert_text((850, 788), "T-000200200-10-10-I-1", fontsize=10)
for k in range(18):
    ip.insert_text((360, 320 + k * 20), f"I REF {k}", fontsize=8)

bp = sl.new_page(width=W, height=H)
bp.draw_rect(fitz.Rect(24, 24, W - 24, H - 24), width=2)
bp.draw_rect(fitz.Rect(830, 670, W - 24, H - 24), width=1.5)
bp.insert_text((80, 80), "FORCES ON PIT FOR ELEVATOR(S): L1", fontsize=12)
bp.insert_text((100, 130), "TRAVEL: 42000 mm", fontsize=12)
bp.insert_text((620, 80), "Floor NO", fontsize=10)
bp.insert_text((685, 80), "A", fontsize=10)
bp.insert_text((725, 80), "Floor Mark", fontsize=10)
bp.insert_text((805, 80), "Floor Distance", fontsize=10)
for sy, fno, sa, fm, fd in [(115, "2", "X", "1", "21000"), (145, "1", "M", "G", "21000")]:
    bp.insert_text((630, sy), fno, fontsize=10)
    bp.insert_text((685, sy), sa, fontsize=10)
    bp.insert_text((735, sy), fm, fontsize=10)
    bp.insert_text((815, sy), fd, fontsize=10)
bp.insert_text((850, 705), "LAYOUT FOR BUILDER", fontsize=12)
bp.insert_text((850, 735), "Equipment number(s)", fontsize=10)
bp.insert_text((850, 760), "L1", fontsize=11)
bp.insert_text((850, 788), "T-000200200-10-10-B-4", fontsize=10)
for k in range(18):
    bp.insert_text((100, 320 + k * 20), f"B NOTE {k}", fontsize=8)
sl.save(${JSON.stringify(slPdf)})
sl.close()

# Approved: G-1 + A-1 (AUTHORITY_CLEARANCE_TABLE with SH=5800 mismatch, PH=1900, CH=2600) + B-1 (BUILDER_PIT_FORCES + FLOOR_CHART_SCHEDULE) — NO I_SHEET!
app = fitz.open()
ag = app.new_page(width=W, height=H)
ag.draw_rect(fitz.Rect(24, 24, W - 24, H - 24), width=2)
ag.draw_rect(fitz.Rect(830, 670, W - 24, H - 24), width=1.5)
ag.insert_text((50, 60), "TECHNICAL SPECIFICATION FOR ELEVATOR", fontsize=12)
ag.insert_text((290, 60), "L1", fontsize=12)
ag.insert_text((50, 95), "Equipment Number", fontsize=11)
ag.insert_text((290, 95), "L1", fontsize=11)
ag.insert_text((50, 125), "Rated load", fontsize=11)
ag.insert_text((290, 125), "1600 kg", fontsize=11)
ag.insert_text((50, 155), "Travel", fontsize=11)
ag.insert_text((290, 155), "42000 mm", fontsize=11)
ag.insert_text((850, 705), "GENERAL DRAWING", fontsize=12)
ag.insert_text((850, 735), "Equipment number(s)", fontsize=10)
ag.insert_text((850, 760), "L1", fontsize=11)
ag.insert_text((850, 788), "T-000200200-10-10-G-1", fontsize=10)
for k in range(18):
    ag.insert_text((520, 120 + k * 22), f"G NOTE {k}", fontsize=8)

aa = app.new_page(width=W, height=H)
aa.draw_rect(fitz.Rect(24, 24, W - 24, H - 24), width=2)
aa.draw_rect(fitz.Rect(830, 670, W - 24, H - 24), width=1.5)
aa.insert_text((70, 80), "HEADROOM & PIT CLEARANCE L1", fontsize=12)
aa.insert_text((90, 130), "5800 SH", fontsize=12)
aa.insert_text((90, 170), "1900 PH", fontsize=12)
aa.insert_text((90, 210), "2600 CH", fontsize=12)
aa.insert_text((850, 705), "AUTHORITY APPROVAL", fontsize=12)
aa.insert_text((850, 735), "Equipment number(s)", fontsize=10)
aa.insert_text((850, 760), "L1", fontsize=11)
aa.insert_text((850, 788), "T-000200200-10-10-A-1", fontsize=10)
for k in range(18):
    aa.insert_text((450, 320 + k * 20), f"A REF {k}", fontsize=8)

ab = app.new_page(width=W, height=H)
ab.draw_rect(fitz.Rect(24, 24, W - 24, H - 24), width=2)
ab.draw_rect(fitz.Rect(830, 670, W - 24, H - 24), width=1.5)
ab.insert_text((80, 80), "FORCES ON PIT FOR ELEVATOR(S): L1", fontsize=12)
ab.insert_text((100, 130), "2800 WW", fontsize=12)
ab.insert_text((100, 170), "2400 WD", fontsize=12)
ab.insert_text((100, 210), "1000 LL", fontsize=12)
ab.insert_text((100, 250), "1200 LR", fontsize=12)
ab.insert_text((100, 290), "TRAVEL: 42000 mm", fontsize=12)
ab.insert_text((620, 80), "Floor NO", fontsize=10)
ab.insert_text((685, 80), "A", fontsize=10)
ab.insert_text((725, 80), "Floor Mark", fontsize=10)
bp_y = [(115, "2", "X", "1", "21000"), (145, "1", "M", "G", "21000")]
ab.insert_text((805, 80), "Floor Distance", fontsize=10)
for sy, fno, sa, fm, fd in bp_y:
    ab.insert_text((630, sy), fno, fontsize=10)
    ab.insert_text((685, sy), sa, fontsize=10)
    ab.insert_text((735, sy), fm, fontsize=10)
    ab.insert_text((815, sy), fd, fontsize=10)
ab.insert_text((850, 705), "LAYOUT FOR BUILDER", fontsize=12)
ab.insert_text((850, 735), "Equipment number(s)", fontsize=10)
ab.insert_text((850, 760), "L1", fontsize=11)
ab.insert_text((850, 788), "T-000200200-10-10-B-1", fontsize=10)
for k in range(18):
    ab.insert_text((100, 340 + k * 18), f"B NOTE {k}", fontsize=8)
app.save(${JSON.stringify(appPdf)})
app.close()
`;
    await execFileAsync(pyExe, ['-c', buildScript], { timeout: 60000, windowsHide: true });

    const { appDisc, comparison } = await runAdaptiveEndToEnd({
      slPdfPath: slPdf,
      appPdfPath: appPdf,
      tmpDir,
    });

    assert.strictEqual(
      appDisc.some((d) => d.sheetCategory === 'I_SHEET'),
      false,
      'Approved packet must contain zero I_SHEET pages'
    );

    const tbl = comparison.elevatorTables?.find((t) => t.elevatorId === 'L1');
    assert.ok(tbl);
    const byKey = new Map(tbl.rows.filter((r) => r.section === 'STRUCTURAL_DIM').map((r) => [r.parameterKey, r]));

    // Tier 2 A_SHEET fallback hydrates SH, PH, CH and catches real 5500 -> 5800 SH mismatch
    const shRow = byKey.get('shaft_headroom_sh');
    assert.strictEqual(shRow?.status, 'MISMATCH');
    assert.strictEqual(shRow?.fallbackSource, 'A_SHEET');
    assert.strictEqual(byKey.get('pit_depth_ph')?.status, 'MATCH');
    assert.strictEqual(byKey.get('car_height_ch')?.status, 'MATCH');

    // Tier 3 B_SHEET/FLOOR_CHART fallback hydrates WW, WD, LL, LR, Travel cleanly
    for (const k of ['shaft_width_ww', 'shaft_depth_wd', 'door_clear_width_ll', 'door_raw_width_lr', 'travel']) {
      const row = byKey.get(k);
      assert.strictEqual(row?.status, 'MATCH', `Expected ${k} to match via Tier 3 fallback`);
      assert.strictEqual(row?.fallbackSource, 'B_SHEET', `Expected ${k} fallbackSource=B_SHEET`);
    }

    const shFinding = comparison.findings.find((f) => f.parameterKey === 'shaft_headroom_sh');
    assert.ok(shFinding);
    assert.strictEqual(shFinding.classification, 'SUPPLY_LINE_IMPACT');
    assert.strictEqual(comparison.ms2Verdict, 'BLOCKED');
  });

  it('Scenario 4: Mixed-view sheet (CAR_SHAFT_PLAN + BUILDER_PIT_FORCES) stamps sourceView per view cluster and bottom-left Floor Chart extracts all stops dynamically', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-a6-s4-'));
    tempDirs.push(tmpDir);
    const slPdf = path.join(tmpDir, 'sl_mixed_fc.pdf');
    const appPdf = path.join(tmpDir, 'app_mixed_fc.pdf');
    const pyExe = await resolvePythonExecutable();

    const buildScript = `
import fitz
W, H = 1190, 842

def make_mixed_doc(out_path, f2_dist):
    doc = fitz.open()
    pg = doc.new_page(width=W, height=H)
    pg.draw_rect(fitz.Rect(24, 24, W - 24, H - 24), width=2)
    pg.draw_rect(fitz.Rect(830, 670, W - 24, H - 24), width=1.5)

    # Top-left: CAR AND SHAFT PLAN
    pg.insert_text((60, 70), "CAR AND SHAFT PLAN FOR ELEVATOR(S): L1", fontsize=11)
    pg.insert_text((80, 115), "2800 WW", fontsize=11)
    pg.insert_text((80, 145), "2400 WD", fontsize=11)

    # Top-right: FORCES ON PIT
    pg.insert_text((680, 70), "FORCES ON PIT FOR ELEVATOR(S): L1", fontsize=11)
    pg.insert_text((700, 115), "1900 PH", fontsize=11)
    pg.insert_text((700, 145), "1000 LL", fontsize=11)

    # Bottom-left quadrant: Floor Chart schedule (y=0.55..0.85, x=0.05..0.38)
    pg.insert_text((60, 480), "Floor NO", fontsize=9)
    pg.insert_text((115, 480), "A", fontsize=9)
    pg.insert_text((150, 480), "Floor Mark", fontsize=9)
    pg.insert_text((225, 480), "Floor Distance", fontsize=9)
    rows = [
        (515, "3", "X", "2", "3200"),
        (545, "2", "X", "1", str(f2_dist)),
        (575, "1", "M", "G", "4000"),
    ]
    for sy, fno, sa, fm, fd in rows:
        pg.insert_text((68, sy), fno, fontsize=9)
        pg.insert_text((115, sy), sa, fontsize=9)
        pg.insert_text((155, sy), fm, fontsize=9)
        pg.insert_text((230, sy), fd, fontsize=9)

    pg.insert_text((850, 705), "INSTALLATION LAYOUT", fontsize=11)
    pg.insert_text((850, 735), "Equipment number(s)", fontsize=10)
    pg.insert_text((850, 760), "L1", fontsize=11)
    pg.insert_text((850, 788), "T-000300300-10-10-I-1", fontsize=10)
    for k in range(18):
        pg.insert_text((480, 320 + k * 18), f"MIXED CAD {k}", fontsize=8)
    doc.save(out_path)
    doc.close()

make_mixed_doc(${JSON.stringify(slPdf)}, 3200)
make_mixed_doc(${JSON.stringify(appPdf)}, 3400)
`;
    await execFileAsync(pyExe, ['-c', buildScript], { timeout: 60000, windowsHide: true });

    const { extraction, comparison } = await runAdaptiveEndToEnd({
      slPdfPath: slPdf,
      appPdfPath: appPdf,
      tmpDir,
    });

    const slDims = new Map(
      extraction.slPages[0]!.dimensionCallouts.map((d) => [d.canonicalKey, d])
    );
    assert.strictEqual(slDims.get('shaft_width_ww')?.sourceView, 'CAR_SHAFT_PLAN');
    assert.strictEqual(slDims.get('shaft_depth_wd')?.sourceView, 'CAR_SHAFT_PLAN');
    assert.strictEqual(slDims.get('pit_depth_ph')?.sourceView, 'BUILDER_PIT_FORCES');
    assert.strictEqual(slDims.get('door_clear_width_ll')?.sourceView, 'BUILDER_PIT_FORCES');

    assert.strictEqual(comparison.floorDiffMatrices.length, 1);
    const fc = comparison.floorDiffMatrices[0]!;
    assert.strictEqual(fc.totalStopsSl, 3);
    assert.strictEqual(fc.totalStopsApproved, 3);
    assert.strictEqual(fc.travelSumMmSl, 10400);
    assert.strictEqual(fc.travelSumMmApproved, 10600);
    assert.strictEqual(fc.diffCount, 1);
    const f2Row = fc.rows.find((r) => r.floorNo === 2);
    assert.strictEqual(f2Row?.hasDifference, true);
    assert.strictEqual(f2Row?.classification, 'SUPPLY_LINE_IMPACT');
  });

  it('Scenario 5: Fail-Loudly Safety keeps architectural cover UNKNOWN_NEEDS_REVIEW, never cross-pairs HOOK_TERRACE_PLAN, and forces NEEDS_VERIFICATION on unmapped UNKNOWN fallback dims', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-a6-s5-'));
    tempDirs.push(tmpDir);
    const slPdf = path.join(tmpDir, 'sl_fail_loudly.pdf');
    const appPdf = path.join(tmpDir, 'app_fail_loudly.pdf');
    const pyExe = await resolvePythonExecutable();

    const buildScript = `
import fitz
W, H = 1190, 842

# SL: Page 1 = I-1 (CAR_SHAFT_PLAN)
sl = fitz.open()
sp = sl.new_page(width=W, height=H)
sp.draw_rect(fitz.Rect(24, 24, W - 24, H - 24), width=2)
sp.draw_rect(fitz.Rect(830, 670, W - 24, H - 24), width=1.5)
sp.insert_text((70, 80), "CAR AND SHAFT PLAN FOR ELEVATOR(S): L1", fontsize=12)
sp.insert_text((90, 140), "2800 WW", fontsize=12)
sp.insert_text((850, 705), "INSTALLATION LAYOUT", fontsize=12)
sp.insert_text((850, 735), "Equipment number(s)", fontsize=10)
sp.insert_text((850, 760), "L1", fontsize=11)
sp.insert_text((850, 788), "T-000400400-10-10-I-1", fontsize=10)
for k in range(18):
    sp.insert_text((450, 260 + k * 20), f"SL CAD {k}", fontsize=8)
sl.save(${JSON.stringify(slPdf)})
sl.close()

# Approved:
#   Page 1 = Architectural Cover (Floor Plan View + LIST OF DRAWINGS, no spec/floor chart) -> UNKNOWN_NEEDS_REVIEW
#   Page 2 = Standalone Hook Plan (PLAN FOR HOOK AT LMR) -> HOOK_TERRACE_PLAN, must NOT auto-pair with SL I-1
#   Page 3 = Unclassified fallback sheet (no captions/subViews, carries 2800 WW) -> UNKNOWN_NEEDS_REVIEW, sourceView=None
app = fitz.open()
cp = app.new_page(width=W, height=H)
cp.draw_rect(fitz.Rect(24, 24, W - 24, H - 24), width=2)
cp.insert_text((100, 100), "Floor Plan View", fontsize=16)
cp.insert_text((100, 145), "LIST OF DRAWINGS", fontsize=14)
cp.insert_text((100, 190), "ARCHITECTURAL SUBMITTAL INDEX", fontsize=12)
cp.insert_text((100, 230), "For Elevator(s): L1", fontsize=12)
for k in range(24):
    cp.insert_text((100, 270 + k * 18), f"DWG-{k+1:02d} ARCHITECTURAL SCHEDULE", fontsize=9)

hp = app.new_page(width=W, height=H)
hp.draw_rect(fitz.Rect(24, 24, W - 24, H - 24), width=2)
hp.draw_rect(fitz.Rect(830, 670, W - 24, H - 24), width=1.5)
hp.insert_text((80, 90), "PLAN FOR HOOK AT LMR", fontsize=13)
hp.insert_text((80, 130), "HOOK CAPACITY 30 KN", fontsize=12)
hp.insert_text((850, 705), "INSTALLATION LAYOUT", fontsize=12)
hp.insert_text((850, 735), "Equipment number(s)", fontsize=10)
hp.insert_text((850, 760), "L1", fontsize=11)
hp.insert_text((850, 788), "T-000400400-10-10-I-6", fontsize=10)
for k in range(18):
    hp.insert_text((450, 260 + k * 20), f"HOOK REF {k}", fontsize=8)

up = app.new_page(width=W, height=H)
up.draw_rect(fitz.Rect(24, 24, W - 24, H - 24), width=2)
up.insert_text((120, 160), "2800 WW", fontsize=13)
for k in range(26):
    up.insert_text((100, 240 + k * 16), f"SITE DETAIL NOTE {k}", fontsize=9)
app.save(${JSON.stringify(appPdf)})
app.close()
`;
    await execFileAsync(pyExe, ['-c', buildScript], { timeout: 60000, windowsHide: true });

    const { slDisc, appDisc, mapping, extraction, comparison } = await runAdaptiveEndToEnd({
      slPdfPath: slPdf,
      appPdfPath: appPdf,
      tmpDir,
    });

    // 5a: Architectural cover stays UNKNOWN_NEEDS_REVIEW with empty subViews
    assert.strictEqual(appDisc[0]!.sheetCategory, 'UNKNOWN_NEEDS_REVIEW');
    assert.deepStrictEqual(appDisc[0]!.subViews ?? [], []);

    // 5b: HOOK_TERRACE_PLAN never cross-pairs against SL CAR_SHAFT_PLAN
    assert.ok(appDisc[1]!.subViews?.includes('HOOK_TERRACE_PLAN'));
    assert.strictEqual(
      mapping.sheetPairs.some(
        (p) =>
          p.slPageNumbers.length > 0 &&
          p.approvedPageNumbers.some((ap) => ap === 1 || ap === 2)
      ),
      false,
      'Cover page (p1) and HOOK_TERRACE_PLAN (p2) must never auto-pair with SL I-1'
    );

    // 5c: Pair SL I-1 with Approved unclassified fallback p3 to verify DEC-011 Tier 4 NEEDS_VERIFICATION gate
    const forcedMapping: GadProjectMapping = {
      version: 2,
      locked: true,
      generatedAt: new Date().toISOString(),
      lockedAt: new Date().toISOString(),
      elevators: [
        { elevatorId: 'L1', inSl: true, inApproved: true, status: 'MATCHED', similarToElevatorId: null, notes: '' },
      ],
      sheetPairs: [
        {
          pairId: 'pair-unk',
          pairKind: 'MANUAL_LINK',
          sheetCategory: 'UNKNOWN_NEEDS_REVIEW',
          label: 'Manual Link I-1 <-> Unclassified p3',
          slPageNumbers: [1],
          approvedPageNumbers: [3],
          coveredElevators: ['L1'],
          resolutionStatus: 'CONFIRMED',
          notes: '',
        },
        ...mapping.sheetPairs.filter((p) => p.approvedPageNumbers.includes(2)),
      ],
    };

    const appP3Page = extraction.approvedPages.find((p) => p.pageNumber === 3);
    assert.ok(appP3Page);
    const appP3Ww = appP3Page.dimensionCallouts.find((d) => d.canonicalKey === 'shaft_width_ww');
    assert.ok(appP3Ww);
    assert.strictEqual(appP3Ww.sourceView ?? null, null);

    const dec011Comparison = runDeterministicComparison({
      mapping: forcedMapping,
      extraction,
      redlines: null,
      slDiscovery: slDisc,
      approvedDiscovery: appDisc,
    });

    // Policy A (DEC-022): Identical numeric values resolve to MATCH even on Tier 4 unclassified sheets,
    // while unmatched sheets still keep ms2Verdict at REQUIRES_REVIEW.
    assert.strictEqual(dec011Comparison.ms2Verdict, 'REQUIRES_REVIEW');
    const wwRow = dec011Comparison.elevatorTables?.[0]?.rows.find(
      (r) => r.parameterKey === 'shaft_width_ww'
    );
    assert.strictEqual(wwRow?.status, 'MATCH');
    assert.ok(
      dec011Comparison.findings.some(
        (f) =>
          f.parameterKey === 'shaft_width_ww' &&
          f.classification === 'REQUIRES_ENGINEERING_REVIEW'
      ) === false
    );
    assert.ok(
      dec011Comparison.findings.some(
        (f) =>
          f.parameterKey === 'unmatched_approved_sheet' &&
          f.approvedPageNumber === 2 &&
          f.classification === 'REQUIRES_ENGINEERING_REVIEW'
      )
    );
  });
});
