import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import { promisify } from 'node:util';
import ExcelJS from 'exceljs';
import {
  buildGadChecklistCsv,
  buildGadChecklistWorkbookBuffer,
} from '../src/services/gads/checklistExport.service.js';
import {
  BOM_IMPACT_REGEX,
  CROSS_SHEET_POINTER_REGEX,
  LOCAL_POSITION_ONLY_REGEX,
  SUPPLY_LINE_IMPACT_KEYS,
} from '../src/services/gads/comparison/ms2Classifier.js';
import { runDeterministicComparison } from '../src/services/gads/comparisonEngine.service.js';
import { resolvePythonExecutable } from '../src/services/gads/pythonWorker.js';
import {
  getRulePack,
  parseAndCompileRulePack,
  resolveRulePackPath,
} from '../src/services/gads/rulePack.js';
import {
  GadProjectExtractionData,
  GadProjectMapping,
  GadProjectWorkspace,
} from '../src/types/gad.js';

const execFileAsync = promisify(execFile);

describe('GH-1 Centralized Versioned GAD Rule Pack', () => {
  it('loads, validates, and caches gad-rules.v1.json for TS consumers', async () => {
    const resolvedPath = resolveRulePackPath();
    assert.ok(resolvedPath.endsWith(path.join('rules', 'gad-rules.v1.json')));

    const pack = getRulePack();
    assert.equal(pack.version, '1.1.0');
    assert.equal(pack.gSheetSpecRules.length, 16);
    assert.equal(Object.keys(pack.gSheetBounds).length, 11);
    assert.equal(Object.keys(pack.dimBounds).length, 15);
    assert.equal(Object.keys(pack.dimComponentMeta).length, 18);
    assert.equal(pack.descItemMatchers.length, 23);

    const expectedSubViewTags = [
      'TECH_SPEC_TABLE',
      'CAR_SHAFT_SECTION',
      'CAR_SHAFT_PLAN',
      'LIFT_SECTION_VIEW',
      'MACHINE_ROOM_PLAN',
      'SHAFT_OVERVIEW',
      'HOOK_TERRACE_PLAN',
      'AUTHORITY_CLEARANCE_TABLE',
      'BUILDER_PIT_FORCES',
      'BUILDER_GUIDE_RAILS',
      'REACTION_LOADS_MR',
      'REACTION_LOADS_PIT',
      'LANDING_OPENING_VIEW',
      'FLOOR_CHART_SCHEDULE',
      'CAR_INTERIOR_ITEMS',
      'COP_PANEL_VIEW',
      'BRACKET_DETAIL',
    ];
    assert.deepEqual(Object.keys(pack.viewSignatures).sort(), [...expectedSubViewTags].sort());
    assert.ok(
      pack.viewSignatures.LIFT_SECTION_VIEW.excludePatterns.some((p) => /buffer/i.test(p))
    );
    assert.ok(
      pack.viewSignatures.CAR_INTERIOR_ITEMS.excludePatterns.some((p) => /abbreviations/i.test(p))
    );
    assert.ok(
      pack.viewSignatures.CAR_INTERIOR_ITEMS.excludePatterns.some((p) =>
        /reservation\\s\+for\\s\+car\\s\+interior|reservation for car interior/i.test(p)
      )
    );
    for (const expectedCover of ['floor plan view', 'list of drawings', 'drawing index', 'transmittal']) {
      assert.ok(pack.coverPageExclusions.includes(expectedCover));
    }

    assert.equal(SUPPLY_LINE_IMPACT_KEYS.size, new Set(pack.supplyLineImpactKeys).size);
    for (const key of pack.supplyLineImpactKeys) {
      assert.ok(SUPPLY_LINE_IMPACT_KEYS.has(key));
    }
    assert.equal(BOM_IMPACT_REGEX.source, pack.bomImpactRegex.source);
    assert.equal(LOCAL_POSITION_ONLY_REGEX.source, pack.localPositionOnlyRegex.source);
    assert.equal(CROSS_SHEET_POINTER_REGEX.source, pack.crossSheetPointerRegex.source);

    const raw = JSON.parse(await fs.readFile(resolvedPath, 'utf8')) as Record<string, unknown>;
    assert.deepEqual(pack.dimBounds, {
      PH: [1000, 9000],
      SH: [2500, 14000],
      CH: [2000, 4500],
      HH: [1900, 3500],
      HR: [2000, 4000],
      LL: [700, null],
      LR: [800, null],
      BB: [800, null],
      DD: [900, null],
      WW: [1200, null],
      WD: [1400, null],
      DBG: [400, null],
      E: [1500, 8000],
      HT: [2000, 8000],
      TRAVEL: [2000, 600000],
    });
    assert.deepEqual(pack.gSheetBounds.car_internal_width, [700.0, null]);
    assert.deepEqual(pack.gSheetBounds.car_internal_depth, [800.0, null]);
    assert.deepEqual(pack.gSheetBounds.door_width, [600.0, null]);
    assert.throws(() => parseAndCompileRulePack({ ...raw, version: '' }));
    assert.throws(() =>
      parseAndCompileRulePack({
        ...raw,
        dimBounds: { ...(raw.dimBounds as Record<string, unknown>), PH: [9000, 1000] },
      })
    );
    assert.throws(() =>
      parseAndCompileRulePack({
        ...raw,
        coverPageExclusions: [],
      })
    );
    assert.throws(() =>
      parseAndCompileRulePack({
        ...raw,
        viewSignatures: {
          ...(raw.viewSignatures as Record<string, unknown>),
          UNKNOWN_VIEW_TAG: {
            patterns: ['test'],
            excludePatterns: [],
            categoryAffinity: 'G_SHEET',
            weight: 0.5,
          },
        },
      })
    );
    assert.throws(() =>
      parseAndCompileRulePack({
        ...raw,
        viewSignatures: {
          ...(raw.viewSignatures as Record<string, unknown>),
          TECH_SPEC_TABLE: {
            patterns: ['[unclosed('],
            excludePatterns: [],
            categoryAffinity: 'G_SHEET',
            weight: 0.5,
          },
        },
      })
    );
  });

  it('loads identical rule pack data in Python rule_pack.py and extractors', async () => {
    const pythonExe = await resolvePythonExecutable();
    const pythonDir = path.resolve(__dirname, '../python');
    const script = [
      'import json, sys',
      `sys.path.insert(0, ${JSON.stringify(pythonDir)})`,
      'from rule_pack import get_cover_page_exclusions, get_view_signatures, load_rule_pack, validate_rule_pack',
      'from extractors.spec_tables import SPEC_ROW_RULES, _G_SPEC_BOUNDS',
      'from extractors.callouts_and_msl import DIM_BOUNDS, DIM_COMPONENT_META, DESC_ITEM_MATCHERS',
      'pack = load_rule_pack()',
      'bad_raised = False',
      'try:',
      '    validate_rule_pack({"version": "1.1.0"})',
      'except ValueError:',
      '    bad_raised = True',
      'bad_view_raised = False',
      'try:',
      '    bad_pack = json.loads(json.dumps(pack))',
      '    bad_pack["viewSignatures"]["TECH_SPEC_TABLE"]["patterns"] = ["[unclosed("]',
      '    validate_rule_pack(bad_pack)',
      'except ValueError:',
      '    bad_view_raised = True',
      'print(json.dumps({',
      '    "version": pack["version"],',
      '    "specRuleKeys": [k for k, _ in SPEC_ROW_RULES],',
      '    "gSpecBounds": {k: list(v) for k, v in _G_SPEC_BOUNDS.items()},',
      '    "dimBounds": {k: list(v) for k, v in DIM_BOUNDS.items()},',
      '    "dimComponentMeta": {k: list(v) for k, v in DIM_COMPONENT_META.items()},',
      '    "descItemMatchers": [list(x) for x in DESC_ITEM_MATCHERS],',
      '    "viewSignatures": get_view_signatures(),',
      '    "coverPageExclusions": get_cover_page_exclusions(),',
      '    "badRaised": bad_raised,',
      '    "badViewRaised": bad_view_raised,',
      '}))',
    ].join('\n');

    const { stdout } = await execFileAsync(pythonExe, ['-c', script], { windowsHide: true });
    const pyData = JSON.parse(stdout.trim()) as {
      version: string;
      specRuleKeys: string[];
      gSpecBounds: Record<string, Array<number | null>>;
      dimBounds: Record<string, Array<number | null>>;
      dimComponentMeta: Record<string, string[]>;
      descItemMatchers: string[][];
      viewSignatures: Record<string, unknown>;
      coverPageExclusions: string[];
      badRaised: boolean;
      badViewRaised: boolean;
    };

    const tsPack = getRulePack();
    assert.equal(pyData.badRaised, true);
    assert.equal(pyData.badViewRaised, true);
    assert.equal(pyData.version, '1.1.0');
    assert.equal(pyData.version, tsPack.version);
    assert.deepEqual(
      pyData.specRuleKeys,
      tsPack.gSheetSpecRules.map((r) => r.key)
    );
    assert.deepEqual(pyData.gSpecBounds, tsPack.gSheetBounds);
    assert.deepEqual(pyData.dimBounds, tsPack.dimBounds);
    assert.deepEqual(pyData.dimComponentMeta, tsPack.dimComponentMeta);
    assert.deepEqual(pyData.descItemMatchers, tsPack.descItemMatchers);
    assert.deepEqual(pyData.viewSignatures, tsPack.viewSignatures);
    assert.deepEqual(pyData.coverPageExclusions, tsPack.coverPageExclusions);
  });

  it('stamps rulePackVersion on comparison results and exports it in XLSX and CSV', async () => {
    const mapping: GadProjectMapping = {
      version: 1,
      locked: true,
      generatedAt: '2026-12-15T00:00:00.000Z',
      lockedAt: '2026-12-15T00:01:00.000Z',
      elevators: [
        {
          elevatorId: 'L1',
          inSl: true,
          inApproved: true,
          status: 'MATCHED',
          similarToElevatorId: null,
          notes: '',
        },
      ],
      sheetPairs: [
        {
          pairId: 'pair-g1',
          pairKind: 'EXACT_MATCH',
          sheetCategory: 'G_SHEET',
          label: 'G-1',
          slPageNumbers: [1],
          approvedPageNumbers: [1],
          coveredElevators: ['L1'],
          resolutionStatus: 'CONFIRMED',
          notes: '',
        },
      ],
    };

    const extraction: GadProjectExtractionData = {
      version: 1,
      mappingVersion: 1,
      extractedAt: '2026-12-15T00:02:00.000Z',
      slPages: [
        {
          slot: 'slPdf',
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
      ],
      approvedPages: [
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
      ],
      summary: {
        extractedAt: '2026-12-15T00:02:00.000Z',
        mappingVersion: 1,
        slPagesExtracted: 1,
        approvedPagesExtracted: 1,
        specParamCount: 0,
        dimensionCalloutCount: 0,
        floorChartCount: 0,
        digitalAnnotationCount: 0,
      },
    };

    const results = runDeterministicComparison({
      mapping,
      extraction,
      redlines: null,
      slDiscovery: [],
      approvedDiscovery: [],
    });

    assert.equal(results.rulePackVersion, '1.1.0');

    const workspace: GadProjectWorkspace = {
      projectId: 'proj-rulepack-test',
      projectName: 'RulePack Export Test',
      towerOrScope: 'T1',
      referenceNo: 'REF-RP',
      stage: 'COMPARED',
      createdAt: '2026-12-15T00:00:00.000Z',
      updatedAt: '2026-12-15T00:02:00.000Z',
      files: { slPdf: null, approvedPdf: null },
      ms2Verdict: results.ms2Verdict,
      findingCounts: results.findingCounts,
    };

    const csv = buildGadChecklistCsv(workspace, results);
    assert.ok(csv.includes('RULE_PACK_VERSION'));
    assert.ok(csv.includes('1.1.0'));

    const buffer = await buildGadChecklistWorkbookBuffer(workspace, results);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as Parameters<typeof wb.xlsx.load>[0]);
    const summarySheet = wb.getWorksheet('MS2 Summary');
    assert.ok(summarySheet);
    let foundRulePackRow = false;
    summarySheet.eachRow((row) => {
      if (row.getCell(1).value === 'Rule Pack Version') {
        assert.equal(row.getCell(2).value, '1.1.0');
        foundRulePackRow = true;
      }
    });
    assert.equal(foundRulePackRow, true);
  });

  it('extracts unbounded LL/LR/BB/DD/WW/WD/DBG and raised SH=14000 / TRAVEL=600000 bounds cleanly', async () => {
    const pythonExe = await resolvePythonExecutable();
    const pythonDir = path.resolve(__dirname, '../python');
    const script = [
      'import json, sys',
      `sys.path.insert(0, ${JSON.stringify(pythonDir)})`,
      'import fitz',
      'from extractors.tokens import SpatialToken',
      'from extractors.callouts_and_msl import extract_dimension_and_hardware_callouts, verify_and_recover_page_dimensions',
      'from extractors.spec_tables import parse_spec_table_from_tokens',
      'toks = [',
      '    SpatialToken(0.10, 0.12, 0.20, 0.14, "13500 SH", "NATIVE_TEXT"),',
      '    SpatialToken(0.10, 0.15, 0.20, 0.17, "14500 SH", "NATIVE_TEXT"),',
      '    SpatialToken(0.10, 0.18, 0.20, 0.20, "3800 LL", "NATIVE_TEXT"),',
      '    SpatialToken(0.10, 0.21, 0.20, 0.23, "650 LL", "NATIVE_TEXT"),',
      '    SpatialToken(0.10, 0.24, 0.20, 0.26, "4200 LR", "NATIVE_TEXT"),',
      '    SpatialToken(0.10, 0.27, 0.20, 0.29, "5200 BB", "NATIVE_TEXT"),',
      '    SpatialToken(0.10, 0.30, 0.20, 0.32, "5800 DD", "NATIVE_TEXT"),',
      '    SpatialToken(0.10, 0.33, 0.20, 0.35, "12000 WW", "NATIVE_TEXT"),',
      '    SpatialToken(0.10, 0.36, 0.20, 0.38, "9500 WD", "NATIVE_TEXT"),',
      '    SpatialToken(0.10, 0.39, 0.20, 0.41, "5400 DBG", "NATIVE_TEXT"),',
      '    SpatialToken(0.10, 0.42, 0.22, 0.44, "TRAVEL: 580000", "NATIVE_TEXT"),',
      ']',
      'dims = extract_dimension_and_hardware_callouts(toks, 1, ["L1"], "NATIVE_TEXT", "I_SHEET")',
      'by_key = {d["canonicalKey"]: d["numericValue"] for d in dims}',
      'assert by_key.get("shaft_headroom_sh") == 13500.0, dims',
      'assert by_key.get("door_clear_width_ll") == 3800.0, dims',
      'assert by_key.get("door_raw_width_lr") == 4200.0, dims',
      'assert by_key.get("car_width_bb") == 5200.0, dims',
      'assert by_key.get("car_depth_dd") == 5800.0, dims',
      'assert by_key.get("shaft_width_ww") == 12000.0, dims',
      'assert by_key.get("shaft_depth_wd") == 9500.0, dims',
      'assert by_key.get("car_dbg") == 5400.0, dims',
      'assert by_key.get("travel") == 580000.0, dims',
      '# Check DBG-stacked BB recovery > 4000mm (4800 88 under 5400 DBG)',
      'doc = fitz.open()',
      'pg = doc.new_page(width=1190, height=842)',
      'stack_toks = [',
      '    SpatialToken(0.40, 0.20, 0.46, 0.22, "5400 DBG", "RAPIDOCR_CROP"),',
      '    SpatialToken(0.40, 0.23, 0.46, 0.25, "4800 88", "RAPIDOCR_CROP"),',
      '    SpatialToken(0.40, 0.30, 0.46, 0.32, "12000 WW", "RAPIDOCR_CROP"),',
      ']',
      'stack_cands = extract_dimension_and_hardware_callouts(stack_toks, 1, ["L1"], "RAPIDOCR_CROP", "I_SHEET")',
      'stack_ver = verify_and_recover_page_dimensions(pg, stack_toks, stack_cands, 1, ["L1"], 0, 0.0, None, "RAPIDOCR_CROP", "I_SHEET")',
      'doc.close()',
      'assert any(c["canonicalKey"] == "car_width_bb" and c["numericValue"] == 4800.0 for c in stack_ver), stack_ver',
      '# Check companion G-sheet open-ended bounds (car_internal_width, car_internal_depth, door_width)',
      'g_toks = [',
      '    SpatialToken(0.05, 0.10, 0.15, 0.12, "Equipment Number", "NATIVE_TEXT"),',
      '    SpatialToken(0.25, 0.10, 0.32, 0.12, "TE1", "NATIVE_TEXT"),',
      '    SpatialToken(0.05, 0.14, 0.16, 0.16, "Car internal width", "NATIVE_TEXT"),',
      '    SpatialToken(0.25, 0.14, 0.32, 0.16, "5200 mm", "NATIVE_TEXT"),',
      '    SpatialToken(0.05, 0.17, 0.16, 0.19, "Car internal depth", "NATIVE_TEXT"),',
      '    SpatialToken(0.25, 0.17, 0.32, 0.19, "5800 mm", "NATIVE_TEXT"),',
      '    SpatialToken(0.05, 0.20, 0.16, 0.22, "Door width", "NATIVE_TEXT"),',
      '    SpatialToken(0.25, 0.20, 0.32, 0.22, "3800 mm", "NATIVE_TEXT"),',
      ']',
      'g_rows = parse_spec_table_from_tokens(g_toks, 1, ["TE1"], "NATIVE_TEXT")',
      'g_map = {r["canonicalKey"]: r["numericValue"] for r in g_rows}',
      'assert g_map.get("car_internal_width") == 5200.0, g_rows',
      'assert g_map.get("car_internal_depth") == 5800.0, g_rows',
      'assert g_map.get("door_width") == 3800.0, g_rows',
      'print(json.dumps({"ok": True}))',
    ].join('\n');

    const { stdout } = await execFileAsync(pythonExe, ['-c', script], { windowsHide: true });
    assert.equal(JSON.parse(stdout.trim()).ok, true);
  });

  it('classifies top_height_ht (HT) differences as LOCAL_CONSTRUCTION_ONLY without blocking MS2', () => {
    const tsPack = getRulePack();
    assert.equal(tsPack.supplyLineImpactKeySet.has('top_height_ht'), false);
    assert.equal(tsPack.localConstructionOnlyKeySet.has('top_height_ht'), true);

    const mapping: GadProjectMapping = {
      version: 1,
      locked: true,
      generatedAt: '2026-12-25T00:00:00.000Z',
      lockedAt: '2026-12-25T00:01:00.000Z',
      elevators: [
        {
          elevatorId: 'FL1',
          inSl: true,
          inApproved: true,
          status: 'MATCHED',
          similarToElevatorId: null,
          notes: '',
        },
      ],
      sheetPairs: [
        {
          pairId: 'pair-i1',
          pairKind: 'EXACT_MATCH',
          sheetCategory: 'I_SHEET',
          label: 'I-1',
          slPageNumbers: [1],
          approvedPageNumbers: [1],
          coveredElevators: ['FL1'],
          resolutionStatus: 'CONFIRMED',
          notes: '',
        },
      ],
    };

    const extraction: GadProjectExtractionData = {
      version: 1,
      mappingVersion: 1,
      extractedAt: '2026-12-25T00:02:00.000Z',
      slPages: [
        {
          slot: 'slPdf',
          pageNumber: 1,
          sheetCategory: 'I_SHEET',
          sheetCode: 'I-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [],
          dimensionCallouts: [
            {
              parameterName: 'Top Height (HT)',
              canonicalKey: 'top_height_ht',
              component: 'Machine Room / Top Datum',
              elevatorScope: ['FL1'],
              rawValue: '2300 HT',
              numericValue: 2300,
              unit: 'mm',
              sourcePage: 1,
              sourceRegion: 'DIMENSION_CALLOUT',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 1,
              verificationStatus: 'VERIFIED',
            },
          ],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
      ],
      approvedPages: [
        {
          slot: 'approvedPdf',
          pageNumber: 1,
          sheetCategory: 'I_SHEET',
          sheetCode: 'I-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [],
          dimensionCallouts: [
            {
              parameterName: 'Top Height (HT)',
              canonicalKey: 'top_height_ht',
              component: 'Machine Room / Top Datum',
              elevatorScope: ['FL1'],
              rawValue: '2200 HT',
              numericValue: 2200,
              unit: 'mm',
              sourcePage: 1,
              sourceRegion: 'DIMENSION_CALLOUT',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 1,
              verificationStatus: 'VERIFIED',
            },
          ],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
      ],
      summary: {
        extractedAt: '2026-12-25T00:02:00.000Z',
        mappingVersion: 1,
        slPagesExtracted: 1,
        approvedPagesExtracted: 1,
        specParamCount: 0,
        dimensionCalloutCount: 2,
        floorChartCount: 0,
        digitalAnnotationCount: 0,
      },
    };

    const results = runDeterministicComparison({
      mapping,
      extraction,
      redlines: null,
      slDiscovery: [],
      approvedDiscovery: [],
    });

    assert.equal(results.ms2Verdict, 'CLEAR_WITH_LOCAL_NOTES');
    assert.equal(results.findingCounts.supplyLineImpact, 0);
    assert.equal(results.findingCounts.requiresReview, 0);
    assert.equal(results.findingCounts.localConstructionOnly, 1);
    const htFinding = results.findings.find((f) => f.parameterKey === 'top_height_ht');
    assert.ok(htFinding);
    assert.equal(htFinding.classification, 'LOCAL_CONSTRUCTION_ONLY');
    const fl1Summary = results.actionSummary?.elevators.find((e) => e.elevatorId === 'FL1');
    assert.ok(fl1Summary);
    assert.equal(fl1Summary.counts.slChanges, 0);
    assert.equal(fl1Summary.counts.localNotes, 1);
  });

  it('neutralizes leading-space, leading-newline, and pipe formula injection in CSV and XLSX exports while keeping negative numbers intact (REV-021)', async () => {
    const ws: GadProjectWorkspace = {
      projectId: 'formula-inj-test',
      projectName: 'Formula Injection Check',
      towerOrScope: '',
      referenceNo: '',
      stage: 'COMPARED',
      createdAt: '2027-01-02T00:00:00.000Z',
      updatedAt: '2027-01-02T00:00:00.000Z',
      files: { slPdf: null, approvedPdf: null },
      ms2Verdict: 'REQUIRES_REVIEW',
      findingCounts: { supplyLineImpact: 0, localConstructionOnly: 0, requiresReview: 4 },
    };
    const res = {
      version: 1,
      comparedAt: '2027-01-02T00:00:00.000Z',
      extractionVersion: 1,
      redlineVersion: null,
      ms2Verdict: 'REQUIRES_REVIEW' as const,
      findingCounts: { supplyLineImpact: 0, localConstructionOnly: 0, requiresReview: 4 },
      hydratedElevators: ['FL1'],
      similarToExpansions: [],
      floorDiffMatrices: [],
      findings: [
        { findingId: 'f1', layer: 'SPEC_DIMENSION_DIFF' as const, classification: 'REQUIRES_ENGINEERING_REVIEW' as const, elevatorIds: ['FL1'], sheetCategory: 'G_SHEET' as const, sheetCode: 'G-1', slPageNumber: 1, approvedPageNumber: 1, parameterKey: 'p1', title: ' =SUM(A1:A2)', slValue: ' -150 ', approvedValue: '-150', rationale: '\n=HYPERLINK("http://evil")', slCropFilename: null, approvedCropFilename: null, similarToExpanded: false, signOff: null },
        { findingId: 'f2', layer: 'SPEC_DIMENSION_DIFF' as const, classification: 'REQUIRES_ENGINEERING_REVIEW' as const, elevatorIds: ['FL1'], sheetCategory: 'G_SHEET' as const, sheetCode: 'G-1', slPageNumber: 1, approvedPageNumber: 1, parameterKey: 'p2', title: '|cmd', slValue: '10', approvedValue: '20', rationale: 'test', slCropFilename: null, approvedCropFilename: null, similarToExpanded: false, signOff: null },
      ],
    };
    const csv = buildGadChecklistCsv(ws, res);
    assert.ok(csv.includes("' =SUM(A1:A2)"));
    assert.ok(csv.includes("'\n=HYPERLINK"));
    assert.ok(csv.includes("'|cmd"));
    assert.ok(csv.includes(',-150,'));

    const buf = await buildGadChecklistWorkbookBuffer(ws, res);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    const sheet = wb.getWorksheet('Red-Pen Findings');
    assert.ok(sheet);
    const vals: string[] = [];
    sheet.eachRow((row, n) => {
      if (n === 1) return;
      row.eachCell((cell) => {
        if (typeof cell.value === 'string') vals.push(cell.value);
      });
    });
    assert.ok(vals.includes("' =SUM(A1:A2)"));
    assert.ok(vals.some((v) => v.startsWith("'\n=HYPERLINK")));
    assert.ok(vals.includes("'|cmd"));
    assert.ok(vals.includes('-150'));
  });
});
