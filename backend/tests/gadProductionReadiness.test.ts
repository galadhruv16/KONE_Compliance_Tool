import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { promisify } from 'node:util';
import ExcelJS from 'exceljs';
import request from 'supertest';
import {
  buildSupplyLineEmailDraft,
  groupElevatorSummaries,
} from '../../frontend/src/utils/actionSummaryEmail.js';
import type { GadProjectWorkspace as FrontendGadProjectWorkspace } from '../../frontend/src/types/gad.js';
import { createApp } from '../src/app.js';
import {
  buildGadChecklistCsv,
  buildGadChecklistWorkbookBuffer,
} from '../src/services/gads/checklistExport.service.js';
import { buildProjectActionSummary } from '../src/services/gads/comparison/actionSummaryBuilder.js';
import {
  buildLayer1SpecDiffs,
  collectHierarchicalStructuralDimsForLift,
} from '../src/services/gads/comparison/specDiff.js';
import { areSpecValuesEquivalent } from '../src/services/gads/comparison/specEquivalence.js';
import {
  checkDiskSpaceForOperation,
  cleanupOrphanedTempArtifacts,
} from '../src/services/gads/workspace/filesystem.js';
import { getRecentLogs, logger } from '../src/logging/logger.js';
import { proposeProjectMapping } from '../src/services/gads/mappingProposal.service.js';
import { resolvePythonExecutable } from '../src/services/gads/pythonWorker.js';
import { reconcileDeclaredRoster } from '../src/services/gads/rosterReconciliation.js';
import type {
  GadPageDiscovery,
  GadPageExtractionResult,
  GadProjectComparisonResult,
  GadProjectWorkspace,
} from '../src/types/gad.js';

const execFileAsync = promisify(execFile);

describe('Production-Readiness Remediation Regression Tests (DEC-022)', () => {
  it('generates direct short Supply-Line email and keeps verification-only lifts out of cleanElevatorIds', () => {
    const summary = buildProjectActionSummary({
      hydratedElevators: ['L1', 'L2'],
      similarToExpansions: [],
      elevatorTables: [
        {
          elevatorId: 'L1',
          inheritedFrom: null,
          counts: { total: 1, match: 0, mismatch: 1, verify: 0, missing: 0 },
          rows: [
            {
              rowId: 'row--L1--STRUCTURAL_DIM--shaft_headroom_sh',
              elevatorId: 'L1',
              section: 'STRUCTURAL_DIM',
              parameterKey: 'shaft_headroom_sh',
              parameterLabel: 'Headroom Height (SH)',
              component: 'Shaft',
              slSheetCode: 'I-1',
              slPageNumber: 2,
              approvedSheetCode: 'I-1',
              approvedPageNumber: 2,
              slValue: '4500 mm',
              approvedValue: '4800 mm',
              status: 'MISMATCH',
              initialStatus: 'MISMATCH',
              verificationNote: null,
              linkedFindingId: null,
              override: null,
            },
          ],
        },
        {
          elevatorId: 'L2',
          inheritedFrom: null,
          counts: { total: 1, match: 0, mismatch: 0, verify: 1, missing: 0 },
          rows: [
            {
              rowId: 'row--L2--STRUCTURAL_DIM--pit_depth_ph',
              elevatorId: 'L2',
              section: 'STRUCTURAL_DIM',
              parameterKey: 'pit_depth_ph',
              parameterLabel: 'Pit Depth (PH)',
              component: 'Shaft',
              slSheetCode: 'I-1',
              slPageNumber: 2,
              approvedSheetCode: 'I-1',
              approvedPageNumber: 2,
              slValue: '1600',
              approvedValue: '1600 m',
              status: 'VERIFY',
              initialStatus: 'VERIFY',
              verificationNote: 'Incompatible units',
              linkedFindingId: null,
              override: null,
            },
          ],
        },
      ],
      floorDiffMatrices: [],
      findings: [],
    });

    const grouped = groupElevatorSummaries(summary, {
      includeMissing: false,
      includeVerification: false,
      includeLocalNotes: false,
      groupIdenticalLifts: true,
    });
    assert.deepStrictEqual(grouped.cleanElevatorIds, []);
    assert.deepStrictEqual(grouped.verificationOnlyElevatorIds, ['L2']);

    const proj: FrontendGadProjectWorkspace = {
      projectId: 'p1',
      projectName: 'Skyline',
      towerOrScope: 'T1',
      referenceNo: 'REF-1',
      stage: 'COMPARED',
      createdAt: '2026-12-26T00:00:00.000Z',
      updatedAt: '2026-12-26T00:00:00.000Z',
      files: {},
      ms2Verdict: 'BLOCKED',
      findingCounts: { supplyLineImpact: 1, localConstructionOnly: 0, requiresReview: 1 },
    };

    const draft = buildSupplyLineEmailDraft(proj, summary, {
      includeMissing: false,
      includeVerification: false,
      includeLocalNotes: false,
      groupIdenticalLifts: true,
      includeSheetRefs: false,
    });
    assert.strictEqual(draft.subject, 'SL Drawing Changes – Skyline (T1)');
    assert.ok(draft.body.includes('1. Change Overhead (SH) from 4500 mm to 4800 mm'));
    assert.ok(!draft.body.includes('[Sheet I-1'));
    assert.ok(draft.body.includes('Pending drawing alerts (not clear yet): L2'));
  });

  it('compares bare mm travel and captures car_dbg on BUILDER_GUIDE_RAILS sheets', () => {
    const mk = (raw: string, num: number | null, unit: string | null) => ({
      parameterName: 'Travel',
      canonicalKey: 'travel',
      elevatorScope: ['L1'],
      rawValue: raw,
      numericValue: num,
      unit,
      sourcePage: 1,
      sourceRegion: 'DIMENSION_CALLOUT' as const,
      extractionMethod: 'NATIVE_TEXT' as const,
      confidence: 0.95,
    });
    assert.strictEqual(
      areSpecValuesEquivalent('travel', mk('36000', 36000, null), mk('36000 mm', 36000, 'mm')),
      true
    );

    const pages: GadPageExtractionResult[] = [
      {
        slot: 'slPdf',
        pageNumber: 5,
        sheetCategory: 'LAYOUT_B_SHEET',
        sheetCode: 'B-6',
        extractionMethod: 'NATIVE_TEXT',
        specParams: [],
        dimensionCallouts: [
          {
            parameterName: 'Car Guide Rail DBG',
            canonicalKey: 'car_dbg',
            elevatorScope: ['L1'],
            rawValue: '1850 DBG',
            numericValue: 1850,
            unit: 'mm',
            sourcePage: 5,
            sourceRegion: 'DIMENSION_CALLOUT',
            sourceView: 'BUILDER_GUIDE_RAILS',
            extractionMethod: 'NATIVE_TEXT',
            confidence: 0.95,
          },
        ],
        floorCharts: [],
        digitalAnnotations: [],
        warnings: [],
      },
    ];
    const dims = collectHierarchicalStructuralDimsForLift(pages, 'L1', null);
    assert.strictEqual(dims.get('car_dbg')?.rawValue, '1850 DBG');
  });

  it('prevents cross-tower fuzzy roster merge and cross-tower mapping when sheet codes repeat', () => {
    const recon = reconcileDeclaredRoster(
      { expectedCount: 2, declaredNames: ['T1-PE01', 'T2-PE01'], updatedAt: new Date().toISOString() },
      {
        totalActivePagesChecked: 1,
        gSheetPages: [],
        detectedElevators: [],
        sapByElevator: {},
        warnings: [],
      },
      {
        totalActivePagesChecked: 1,
        gSheetPages: [
          {
            pageNumber: 1,
            sheetCode: 'G-1',
            drawingNumber: null,
            equipmentRaw: 'T2-PE01',
            detectedElevators: ['T2-PE01'],
            sapByElevator: {},
            similarToCoveredElevators: [],
            sourceMethod: 'NATIVE_AND_SHX',
            confidence: 0.95,
          },
        ],
        detectedElevators: ['T2-PE01'],
        sapByElevator: {},
        warnings: [],
      }
    );
    const t1Item = recon.items.find((i) => i.declaredName === 'T1-PE01');
    assert.strictEqual(t1Item?.matchStatus, 'MISSING_IN_GSHEET');

    const mkSheet = (pageNumber: number, tower: string, lifts: string[]): GadPageDiscovery => ({
      pageNumber,
      sheetCategory: 'G_SHEET',
      sheetCode: 'G-1',
      drawingNumber: null,
      revisionTag: null,
      sheetPageLabel: null,
      towerOrGroupTags: [tower],
      equipmentRaw: lifts.join(', '),
      elevatorIds: lifts,
      contractElevatorIds: lifts,
      subViews: ['TECH_SPEC_TABLE'],
      similarToRules: [],
      exceptionNotes: [],
      sourceMethod: 'NATIVE_TEXT',
      confidence: 0.95,
      reasons: [],
    });
    const proposed = proposeProjectMapping(
      [mkSheet(1, 'TOWER 1', ['T1-PE01']), mkSheet(2, 'TOWER 2', ['T2-PE01'])],
      [mkSheet(1, 'TOWER 2', ['T2-PE01']), mkSheet(2, 'TOWER 1', ['T1-PE01'])]
    );
    const t1Pair = proposed.sheetPairs.find((p) => p.slPageNumbers.includes(1));
    assert.deepStrictEqual(t1Pair?.approvedPageNumbers, [2]);
    const t2Pair = proposed.sheetPairs.find((p) => p.slPageNumbers.includes(2));
    assert.deepStrictEqual(t2Pair?.approvedPageNumbers, [1]);
  });

  it('parses PDF meter travel/speed, DWG mid-row interfloor heights, and scopes duplicates by folder', async () => {
    const pyExe = await resolvePythonExecutable();
    const pyDir = path.resolve(process.cwd(), 'python');
    const script = `
import json, sys
sys.path.insert(0, ${JSON.stringify(pyDir)})
from extractors.tokens import parse_numeric_and_unit
from dwg.ingest import flag_suspected_duplicates
from dwg.flattener import DwgTextAtom, DwgDimensionAtom, FlattenedDwgSheet
from dwg.extractors import extract_dwg_floor_charts, extract_dwg_dimensions

t_num, t_unit = parse_numeric_and_unit("45.5 m")
s_num, s_unit = parse_numeric_and_unit("105 m/min")
a_num, a_unit = parse_numeric_and_unit("approx. 1,600 mm")

entries = [
    {"originalFilename": "G-1.dwg", "relativePath": "TowerA/G-1.dwg"},
    {"originalFilename": "G-1.dwg", "relativePath": "TowerB/G-1.dwg"},
]
flag_suspected_duplicates(entries)

# DWG mid-row interfloor distance between Floor 1 (y=0.30) and Floor 2 (y=0.34) at y=0.32
def mk_atom(text, nx, ny):
    return DwgTextAtom(
        text=text, raw_text=text, source="TEXT",
        x=nx * 100.0, y=ny * 100.0, nx=nx, ny=ny,
        height_norm=0.01, rotation_deg=0.0,
        layer="0", block_path="", in_frame=True,
    )

atoms = [
    mk_atom("Floor NO", 0.10, 0.25),
    mk_atom("Floor Mark", 0.16, 0.25),
    mk_atom("Floor Dist", 0.24, 0.25),
    mk_atom("1", 0.10, 0.30),
    mk_atom("G", 0.16, 0.30),
    mk_atom("3500", 0.24, 0.32),
    mk_atom("2", 0.10, 0.34),
    mk_atom("1", 0.16, 0.34),
    mk_atom("1600", 0.45, 0.50),
    mk_atom("BB", 0.47, 0.50),
]
sheet = FlattenedDwgSheet(
    dxf_path="test.dxf",
    dwg_version="AC1032",
    insunits=4,
    layout_names=[],
    frame_bbox=(0.0, 0.0, 100.0, 100.0),
    frame_source="BLOCK:Border",
    text_atoms=atoms,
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
fcs = extract_dwg_floor_charts(sheet, 1, ["L1"])
dims = extract_dwg_dimensions(sheet, 1, ["L1"], "I_SHEET", ["CAR_SHAFT_PLAN"])

print(json.dumps({
    "travel": [t_num, t_unit],
    "speed": [s_num, s_unit],
    "approx": [a_num, a_unit],
    "dups": [e["suspectedDuplicate"] for e in entries],
    "midDist": fcs[0]["stops"][0]["floorDistanceMm"] if fcs and fcs[0]["stops"] else None,
    "travelSum": fcs[0]["travelSumMm"] if fcs else 0,
    "hasBb": any(d["canonicalKey"] == "car_width_bb" and d["numericValue"] == 1600 for d in dims),
}))
`;
    const { stdout } = await execFileAsync(pyExe, ['-c', script], { timeout: 30_000 });
    const parsed = JSON.parse(stdout.trim());
    assert.deepStrictEqual(parsed.travel, [45.5, 'm']);
    assert.deepStrictEqual(parsed.speed, [105.0, 'm/min']);
    assert.deepStrictEqual(parsed.approx, [1600.0, 'mm']);
    assert.deepStrictEqual(parsed.dups, [false, false]);
    assert.strictEqual(parsed.midDist, 3500);
    assert.strictEqual(parsed.travelSum, 3500);
    assert.strictEqual(parsed.hasBb, true);
  });

  it('sanitizes XLSX formulas, includes Floor-Chart in CSV, includes CAD Signals sheet, and serves SPA frontendDistDir', async () => {
    const ws: GadProjectWorkspace = {
      projectId: 'exp-test',
      projectName: '=CMD|calc',
      towerOrScope: 'T1',
      referenceNo: 'R1',
      stage: 'COMPARED',
      createdAt: '2026-12-26T00:00:00.000Z',
      updatedAt: '2026-12-26T00:00:00.000Z',
      files: {},
      ms2Verdict: 'BLOCKED',
      findingCounts: { supplyLineImpact: 1, localConstructionOnly: 0, requiresReview: 0 },
    };
    const results: GadProjectComparisonResult = {
      version: 1,
      comparedAt: '2026-12-26T00:00:00.000Z',
      extractionVersion: 1,
      redlineVersion: null,
      ms2Verdict: 'BLOCKED',
      findingCounts: { supplyLineImpact: 1, localConstructionOnly: 0, requiresReview: 0 },
      hydratedElevators: ['L1'],
      similarToExpansions: [],
      findings: [
        {
          findingId: 'f1',
          layer: 'SPEC_DIMENSION_DIFF',
          classification: 'SUPPLY_LINE_IMPACT',
          elevatorIds: ['L1'],
          sheetCategory: 'G_SHEET',
          sheetCode: 'G-1',
          slPageNumber: 1,
          approvedPageNumber: 1,
          parameterKey: 'travel',
          title: '=HYPERLINK("bad")',
          slValue: '1000 mm',
          approvedValue: '2000 mm',
          rationale: '+SUM(1,2)',
          slCropFilename: null,
          approvedCropFilename: null,
          similarToExpanded: false,
          signOff: null,
        },
      ],
      floorDiffMatrices: [
        {
          elevatorId: 'L1',
          slSourcePage: 2,
          approvedSourcePage: 2,
          totalStopsSl: 2,
          totalStopsApproved: 2,
          travelSumMmSl: 3000,
          travelSumMmApproved: 3200,
          diffCount: 1,
          rows: [
            {
              floorNo: 1,
              floorMarkSl: 'G',
              floorMarkApproved: 'G',
              serviceSideASl: 'X',
              serviceSideAApproved: 'X',
              serviceSideCSl: null,
              serviceSideCApproved: null,
              distanceMmSl: 3000,
              distanceMmApproved: 3200,
              devicesSl: [],
              devicesApproved: [],
              hasDifference: true,
              classification: 'SUPPLY_LINE_IMPACT',
              diffReasons: ['Interfloor height 3000 mm → 3200 mm'],
            },
          ],
        },
      ],
    };

    const csv = buildGadChecklistCsv(ws, results);
    assert.ok(csv.includes('FLOOR_CHART_DIFF_MATRIX'));
    assert.ok(csv.includes('TOTAL_TRAVEL_SUM'));

    const buf = await buildGadChecklistWorkbookBuffer(ws, results, {
      dimensionOverrides: [
        {
          slot: 'approved',
          pageNumber: 3,
          sheetCode: 'A-1',
          dimCode: 'PH',
          rawText: '4550 PH',
          displayedValue: 4550,
          measuredValue: 4600,
          deltaMm: -50,
        },
      ],
      revClouds: [],
      healthAlerts: [],
    });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    assert.ok(wb.getWorksheet('CAD Signals'));
    const summaryVal = wb.getWorksheet('MS2 Summary')?.getCell('B2').value;
    assert.strictEqual(summaryVal, "'=CMD|calc");

    const distDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-spa-dist-'));
    try {
      await fs.writeFile(path.join(distDir, 'index.html'), '<html><body>KONE_SPA_OK</body></html>', 'utf8');
      const app = createApp({ frontendDistDir: distDir });
      const spaRes = await request(app).get('/gads/projects/test-proj/results');
      assert.strictEqual(spaRes.status, 200);
      assert.ok(spaRes.text.includes('KONE_SPA_OK'));
      const api404 = await request(app).get('/api/v1/does-not-exist');
      assert.strictEqual(api404.status, 404);
    } finally {
      await fs.rm(distDir, { recursive: true, force: true });
    }
  });

  it('rejects negated/opposite interior prose under fuzzy match while preserving benign OCR typos', () => {
    const mkItem = (raw: string) => ({
      parameterName: 'Interior Item',
      canonicalKey: 'item_2_ceiling',
      elevatorScope: ['L1'],
      rawValue: raw,
      numericValue: null,
      unit: null,
      sourcePage: 1,
      sourceRegion: 'SPEC_TABLE' as const,
      extractionMethod: 'OCR_RAPIDOCR' as const,
      confidence: 0.9,
    });

    assert.strictEqual(
      areSpecValuesEquivalent(
        'item_2_ceiling',
        mkItem('CEILING WITH FULL HEIGHT MIRROR ON REAR WALL'),
        mkItem('CEILING WITHOUT FULL HEIGHT MIRROR ON REAR WALL')
      ),
      false
    );
    assert.strictEqual(
      areSpecValuesEquivalent(
        'item_2_ceiling',
        mkItem('CAR FAN INCLUDED BY KONE FACTORY'),
        mkItem('CAR FAN NOT INCLUDED BY KONE FACTORY')
      ),
      false
    );
    assert.strictEqual(
      areSpecValuesEquivalent(
        'item_2_ceiling',
        mkItem('COP ON LEFT SIDE WALL'),
        mkItem('COP ON RIGHT SIDE WALL')
      ),
      false
    );
    assert.strictEqual(
      areSpecValuesEquivalent(
        'item_2_ceiling',
        mkItem('MANUAL RESCUE DOOR PANEL'),
        mkItem('AUTOMATIC RESCUE DOOR PANEL')
      ),
      false
    );
    assert.strictEqual(
      areSpecValuesEquivalent(
        'item_2_ceiling',
        mkItem('MATTE STAINLESS STEEL FINISH'),
        mkItem('GLOSS STAINLESS STEEL FINISH')
      ),
      false
    );
    assert.strictEqual(
      areSpecValuesEquivalent(
        'item_2_ceiling',
        mkItem('SILVER BRUSHED STST-ST4'),
        mkItem('SIVER BRUSHIED STSI-ST4')
      ),
      true
    );
  });

  it('emits REQUIRES_ENGINEERING_REVIEW when matching G-sheet/MSL values carry alternateValues', () => {
    const findings = buildLayer1SpecDiffs({
      mapping: {
        version: 1,
        locked: true,
        generatedAt: '2026-12-28T00:00:00.000Z',
        lockedAt: '2026-12-28T00:00:00.000Z',
        elevators: [{ elevatorId: 'L1', equipmentNumber: null, similarToElevatorId: null, notes: '' }],
        sheetPairs: [
          {
            pairId: 'p-g1',
            sheetCategory: 'G_SHEET',
            pairKind: 'EXACT_MATCH',
            label: 'G-1',
            slPageNumbers: [1],
            approvedPageNumbers: [1],
            coveredElevators: ['L1'],
            resolutionStatus: 'APPROVED',
            notes: '',
          },
        ],
      },
      extraction: {
        version: 1,
        mappingVersion: 1,
        extractedAt: '2026-12-28T00:00:00.000Z',
        summary: {
          extractedAt: '2026-12-28T00:00:00.000Z',
          mappingVersion: 1,
          slPagesExtracted: 1,
          approvedPagesExtracted: 1,
          specParamCount: 2,
          dimensionCalloutCount: 0,
          floorChartCount: 0,
          digitalAnnotationCount: 0,
        },
        slPages: [
          {
            slot: 'slPdf',
            pageNumber: 1,
            sheetCategory: 'G_SHEET',
            sheetCode: 'G-1',
            extractionMethod: 'NATIVE_TEXT',
            specParams: [
              {
                parameterName: 'Rated Load',
                canonicalKey: 'rated_load',
                elevatorScope: ['L1'],
                rawValue: '1000 kg',
                numericValue: 1000,
                unit: 'kg',
                sourcePage: 1,
                sourceRegion: 'SPEC_TABLE',
                extractionMethod: 'NATIVE_TEXT',
                confidence: 0.95,
                alternateValues: ['1250 kg'],
              },
            ],
            dimensionCallouts: [],
            floorCharts: [],
            digitalAnnotations: [],
            warnings: [],
          },
        ],
        approvedPages: [
          {
            slot: 'approvedPdf',
            pageNumber: 1,
            sheetCategory: 'G_SHEET',
            sheetCode: 'G-1',
            extractionMethod: 'NATIVE_TEXT',
            specParams: [
              {
                parameterName: 'Rated Load',
                canonicalKey: 'rated_load',
                elevatorScope: ['L1'],
                rawValue: '1000 kg',
                numericValue: 1000,
                unit: 'kg',
                sourcePage: 1,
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
      },
      hydratedElevators: ['L1'],
      inheritanceMap: new Map(),
    });

    const conflictFinding = findings.find(
      (f) => f.parameterKey === 'rated_load' && f.classification === 'REQUIRES_ENGINEERING_REVIEW'
    );
    assert.ok(conflictFinding, 'Expected conflict finding for alternateValues on matching G-sheet value');
    assert.ok(conflictFinding.title.includes('Conflicting Values'));
  });

  it('cleans stale temp artifacts, checks disk space, enforces PDF page limit, and writes persistent logs', async () => {
    const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-preship-'));
    const origLogDir = process.env.KONE_LOG_DIR;
    try {
      const projDir = path.join(tmpBase, 'demo-proj');
      await fs.mkdir(path.join(projDir, 'files'), { recursive: true });
      await fs.mkdir(path.join(tmpBase, '.render_tmp'), { recursive: true });

      const liveJson = path.join(projDir, 'workspace.json');
      const staleTmp = path.join(projDir, 'files', 'sl.abc123.tmp.pdf');
      const staleBak = path.join(projDir, 'workspace.json.old.bak');
      const staleRender = path.join(tmpBase, '.render_tmp', 'demo_sl_1.tmp.png');
      const freshTmp = path.join(projDir, 'files', 'active.tmp.pdf');

      await Promise.all([
        fs.writeFile(liveJson, '{}'),
        fs.writeFile(staleTmp, 'old'),
        fs.writeFile(staleBak, 'old'),
        fs.writeFile(staleRender, 'old'),
        fs.writeFile(freshTmp, 'new'),
      ]);
      const pastDate = new Date(Date.now() - 60 * 60 * 1000);
      await Promise.all([
        fs.utimes(staleTmp, pastDate, pastDate),
        fs.utimes(staleBak, pastDate, pastDate),
        fs.utimes(staleRender, pastDate, pastDate),
      ]);

      const removed = await cleanupOrphanedTempArtifacts(tmpBase, 10 * 60 * 1000);
      assert.strictEqual(removed, 3);
      assert.ok(await fs.access(liveJson).then(() => true).catch(() => false));
      assert.ok(await fs.access(freshTmp).then(() => true).catch(() => false));
      assert.strictEqual(await fs.access(staleTmp).then(() => true).catch(() => false), false);

      const disk = await checkDiskSpaceForOperation(tmpBase, 1024);
      assert.strictEqual(typeof disk.freeBytes, 'number');
      assert.strictEqual(typeof disk.ok, 'boolean');

      // Persistent rotating log file check
      const logDir = path.join(tmpBase, 'logs');
      process.env.KONE_LOG_DIR = logDir;
      logger.info('Preship logger smoke test', { event: 'test.preship.log' });
      const logContent = await fs.readFile(path.join(logDir, 'app.log'), 'utf8');
      assert.ok(logContent.includes('test.preship.log'));
      assert.ok(getRecentLogs(20).some((entry) => entry.event === 'test.preship.log'));

      // PDF page-count limit check in pdf_inventory.py
      const pyExe = await resolvePythonExecutable();
      const pyDir = path.resolve(process.cwd(), 'python');
      const pdfPath = path.join(tmpBase, 'two_pages.pdf');
      const thumbsDir = path.join(tmpBase, 'thumbs');
      const pyScript = `
import json, os, sys, fitz
os.environ["GAD_MAX_PDF_PAGES"] = "1"
sys.path.insert(0, ${JSON.stringify(pyDir)})
doc = fitz.open()
doc.new_page(width=200, height=200)
doc.new_page(width=200, height=200)
doc.save(${JSON.stringify(pdfPath)})
doc.close()
import pdf_inventory
print(json.dumps(pdf_inventory.inspect_and_render(pdf_inventory.Path(${JSON.stringify(pdfPath)}), pdf_inventory.Path(${JSON.stringify(thumbsDir)}))))
`;
      const { stdout } = await execFileAsync(pyExe, ['-E', '-s', '-c', pyScript], { timeout: 20_000 });
      const res = JSON.parse(stdout.trim());
      assert.strictEqual(res.ok, false);
      assert.strictEqual(res.code, 'PDF_PAGE_LIMIT_EXCEEDED');
    } finally {
      if (origLogDir === undefined) delete process.env.KONE_LOG_DIR;
      else process.env.KONE_LOG_DIR = origLogDir;
      await fs.rm(tmpBase, { recursive: true, force: true });
    }
  });
});
