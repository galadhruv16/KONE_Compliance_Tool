import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import request from 'supertest';
import {
  buildSupplyLineEmailDraft,
  groupElevatorSummaries,
} from '../../frontend/src/utils/actionSummaryEmail.js';
import type { GadProjectWorkspace as FrontendGadProjectWorkspace } from '../../frontend/src/types/gad.js';
import { createApp } from '../src/app.js';
import {
  buildProjectActionSummary,
  formatProvenance,
} from '../src/services/gads/comparison/actionSummaryBuilder.js';
import { runDeterministicComparison } from '../src/services/gads/comparisonEngine.service.js';
import { GadWorkspaceStore } from '../src/services/gads/workspace.store.js';
import {
  GadComparisonFinding,
  GadElevatorComparisonRow,
  GadElevatorFloorDiffMatrix,
  GadPageDiscovery,
  GadProjectComparisonResult,
  GadProjectExtractionData,
  GadProjectMapping,
  GadProjectWorkspace,
} from '../src/types/gad.js';

function makeTableRow(
  overrides: Partial<GadElevatorComparisonRow> = {}
): GadElevatorComparisonRow {
  return {
    rowId: 'row--L1--G_SHEET_CORE--travel',
    elevatorId: 'L1',
    section: 'G_SHEET_CORE',
    parameterKey: 'travel',
    parameterLabel: 'Travel',
    component: 'Shaft',
    slSheetCode: 'G-1',
    slPageNumber: 1,
    approvedSheetCode: 'G-1',
    approvedPageNumber: 2,
    slValue: '157800 mm',
    approvedValue: '162450 mm',
    status: 'MISMATCH',
    initialStatus: 'MISMATCH',
    verificationNote: null,
    linkedFindingId: 'f-travel',
    override: null,
    ...overrides,
  };
}

function makeSampleWorkspace(projectId: string): GadProjectWorkspace {
  const now = '2026-12-14T10:00:00.000Z';
  return {
    projectId,
    projectName: 'Tower-Action-Summary-Test',
    towerOrScope: 'Tower 1',
    referenceNo: 'REF-AS-01',
    stage: 'COMPARED',
    createdAt: now,
    updatedAt: now,
    files: {
      slPdf: {
        slot: 'slPdf',
        originalFilename: 'SL.pdf',
        storedFilename: 'sl.pdf',
        sizeBytes: 1024,
        uploadedAt: now,
        pageCount: 2,
      },
      approvedPdf: {
        slot: 'approvedPdf',
        originalFilename: 'Approved.pdf',
        storedFilename: 'approved.pdf',
        sizeBytes: 1024,
        uploadedAt: now,
        pageCount: 2,
      },
    },
    ms2Verdict: 'BLOCKED',
    findingCounts: {
      supplyLineImpact: 1,
      localConstructionOnly: 0,
      requiresReview: 1,
    },
  };
}

describe('Per-Elevator Action Summary Builder & Live Reactivity', () => {
  const tempDirs: string[] = [];

  after(async () => {
    for (const dir of tempDirs) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('formats provenance tags cleanly for matching, differing, single-side, and absent pages', () => {
    assert.equal(
      formatProvenance('G-1', 1, 'G-1', 2),
      '[Sheet G-1, Approved p. 2 vs SL p. 1]'
    );
    assert.equal(
      formatProvenance('I-1', 3, 'A-1', 4),
      '[Approved Sheet A-1 p. 4 vs SL Sheet I-1 p. 3]'
    );
    assert.equal(
      formatProvenance(null, null, 'G-1', 2),
      '[Approved Sheet G-1 p. 2]'
    );
    assert.equal(formatProvenance('G-1', 1, null, null), '[SL Sheet G-1 p. 1]');
    assert.equal(formatProvenance(null, null, null, 4), '[Approved p. 4]');
    assert.equal(formatProvenance(null, 3, null, null), '[SL p. 3]');
    assert.equal(formatProvenance('G-1', null, 'G-1', null), '');
  });

  it('generates exact sentences for mismatches, all 3 missing cases, verify conflicts, local notes, and omits clean matches', () => {
    const mismatchRow = makeTableRow({
      rowId: 'row--T1-FE01--G_SHEET_CORE--travel',
      elevatorId: 'T1-FE01',
      slSheetCode: 'G-1',
      slPageNumber: 1,
      approvedSheetCode: 'G-1',
      approvedPageNumber: 2,
      slValue: '157800 mm',
      approvedValue: '162450 mm',
      status: 'MISMATCH',
      linkedFindingId: 'f-travel',
      override: {
        decision: 'CONFIRMED_SL_IMPACT',
        correctedSlValue: null,
        correctedApprovedValue: null,
        comment: 'Verified against floor chart',
        verifiedAt: '2026-12-14T10:00:00.000Z',
      },
    });

    const missingApprovedRow = makeTableRow({
      rowId: 'row--T1-FE01--STRUCTURAL_DIM--car_depth_dd',
      elevatorId: 'T1-FE01',
      section: 'STRUCTURAL_DIM',
      parameterKey: 'car_depth_dd',
      parameterLabel: 'Car Internal Depth (DD)',
      slSheetCode: 'I-1',
      slPageNumber: 3,
      approvedSheetCode: 'A-1',
      approvedPageNumber: 4,
      slValue: '1600 mm',
      approvedValue: null,
      status: 'MISSING',
      linkedFindingId: null,
    });

    const missingSlRow = makeTableRow({
      rowId: 'row--T1-FE01--STRUCTURAL_DIM--pit_depth_ph',
      elevatorId: 'T1-FE01',
      section: 'STRUCTURAL_DIM',
      parameterKey: 'pit_depth_ph',
      parameterLabel: 'Pit Depth (PH)',
      slSheetCode: 'I-1',
      slPageNumber: 3,
      approvedSheetCode: 'I-1',
      approvedPageNumber: 4,
      slValue: null,
      approvedValue: '1850 mm',
      status: 'MISSING',
      linkedFindingId: null,
    });

    const missingBothRow = makeTableRow({
      rowId: 'row--T1-FE01--STRUCTURAL_DIM--top_height_ht',
      elevatorId: 'T1-FE01',
      section: 'STRUCTURAL_DIM',
      parameterKey: 'top_height_ht',
      parameterLabel: 'Top Height (HT)',
      slSheetCode: null,
      slPageNumber: null,
      approvedSheetCode: null,
      approvedPageNumber: null,
      slValue: null,
      approvedValue: null,
      status: 'MISSING',
      linkedFindingId: null,
    });

    const verifyRow = makeTableRow({
      rowId: 'row--T1-FE01--STRUCTURAL_DIM--car_width_bb',
      elevatorId: 'T1-FE01',
      section: 'STRUCTURAL_DIM',
      parameterKey: 'car_width_bb',
      parameterLabel: 'Car Internal Width (BB)',
      slSheetCode: 'I-1',
      slPageNumber: 3,
      approvedSheetCode: 'I-1',
      approvedPageNumber: 4,
      slValue: '2100 mm',
      approvedValue: '2100 mm',
      status: 'VERIFY',
      verificationNote: 'Recovered from glyph misread 2100 BB',
      linkedFindingId: 'f-bb-verify',
    });

    const localOverrideRow = makeTableRow({
      rowId: 'row--T1-FE01--MSL_ITEMS--item_4_key_switch',
      elevatorId: 'T1-FE01',
      section: 'MSL_ITEMS',
      parameterKey: 'item_4_key_switch',
      parameterLabel: 'Key Switch Note',
      slSheetCode: 'M-1',
      slPageNumber: 7,
      approvedSheetCode: 'M-1',
      approvedPageNumber: 8,
      slValue: 'Left wall',
      approvedValue: 'Right wall',
      status: 'MATCH',
      linkedFindingId: 'f-local',
      override: {
        decision: 'CONFIRMED_LOCAL_ONLY',
        correctedSlValue: null,
        correctedApprovedValue: null,
        comment: 'Site civil arrangement only',
        verifiedAt: '2026-12-14T10:00:00.000Z',
      },
    });

    const cleanMatchRow = makeTableRow({
      rowId: 'row--T1-FE01--G_SHEET_CORE--rated_load',
      elevatorId: 'T1-FE01',
      parameterKey: 'rated_load',
      parameterLabel: 'Rated Load',
      slValue: '1600 kg',
      approvedValue: '1600 kg',
      status: 'MATCH',
      linkedFindingId: null,
      override: null,
    });

    const ocrCorrectedRow = makeTableRow({
      rowId: 'row--T1-FE01--STRUCTURAL_DIM--car_dbg',
      elevatorId: 'T1-FE01',
      section: 'STRUCTURAL_DIM',
      parameterKey: 'car_dbg',
      parameterLabel: 'Car Guide Rail DBG',
      slValue: '1830 DBG',
      approvedValue: '1830 DBG',
      status: 'MATCH',
      linkedFindingId: null,
      override: {
        decision: 'CONFIRMED_MATCH_OCR_CORRECTED',
        correctedSlValue: null,
        correctedApprovedValue: '1830 DBG',
        comment: 'Confirmed OCR fix',
        verifiedAt: '2026-12-14T10:00:00.000Z',
      },
    });

    const findings: GadComparisonFinding[] = [
      {
        findingId: 'f-travel',
        layer: 'SPEC_DIMENSION_DIFF',
        classification: 'SUPPLY_LINE_IMPACT',
        elevatorIds: ['T1-FE01'],
        sheetCategory: 'G_SHEET',
        sheetCode: 'G-1',
        slPageNumber: 1,
        approvedPageNumber: 2,
        parameterKey: 'travel',
        title: 'Travel Mismatch',
        slValue: '157800 mm',
        approvedValue: '162450 mm',
        rationale: 'Travel increased.',
        slCropFilename: null,
        approvedCropFilename: null,
        similarToExpanded: false,
        signOff: null,
      },
      {
        findingId: 'f-bb-verify',
        layer: 'SPEC_DIMENSION_DIFF',
        classification: 'REQUIRES_ENGINEERING_REVIEW',
        elevatorIds: ['T1-FE01'],
        sheetCategory: 'I_SHEET',
        sheetCode: 'I-1',
        slPageNumber: 3,
        approvedPageNumber: 4,
        parameterKey: 'car_width_bb',
        title: 'Car Internal Width (BB) Requires Verification',
        slValue: '2100 mm',
        approvedValue: '2100 mm',
        rationale: 'Glyph misread.',
        slCropFilename: null,
        approvedCropFilename: null,
        similarToExpanded: false,
        signOff: null,
      },
      {
        findingId: 'f-local',
        layer: 'SPEC_DIMENSION_DIFF',
        classification: 'LOCAL_CONSTRUCTION_ONLY',
        elevatorIds: ['T1-FE01'],
        sheetCategory: 'COP_DRAWING',
        sheetCode: 'M-1',
        slPageNumber: 7,
        approvedPageNumber: 8,
        parameterKey: 'item_4_key_switch',
        title: 'Key Switch Note',
        slValue: 'Left wall',
        approvedValue: 'Right wall',
        rationale: 'Local positioning only.',
        slCropFilename: null,
        approvedCropFilename: null,
        similarToExpanded: false,
        signOff: {
          decision: 'CONFIRMED_LOCAL_ONLY',
          effectiveClassification: 'LOCAL_CONSTRUCTION_ONLY',
          comment: 'Site civil arrangement only',
          signedOffAt: '2026-12-14T10:00:00.000Z',
        },
      },
    ];

    const summary = buildProjectActionSummary({
      hydratedElevators: ['T1-FE01', 'T1-PE02'],
      similarToExpansions: [],
      elevatorTables: [
        {
          elevatorId: 'T1-FE01',
          inheritedFrom: null,
          counts: { total: 8, match: 3, mismatch: 1, verify: 1, missing: 3 },
          rows: [
            mismatchRow,
            missingApprovedRow,
            missingSlRow,
            missingBothRow,
            verifyRow,
            localOverrideRow,
            cleanMatchRow,
            ocrCorrectedRow,
          ],
        },
        {
          elevatorId: 'T1-PE02',
          inheritedFrom: null,
          counts: { total: 1, match: 1, mismatch: 0, verify: 0, missing: 0 },
          rows: [
            makeTableRow({
              rowId: 'row--T1-PE02--G_SHEET_CORE--rated_load',
              elevatorId: 'T1-PE02',
              parameterKey: 'rated_load',
              parameterLabel: 'Rated Load',
              slValue: '1600 kg',
              approvedValue: '1600 kg',
              status: 'MATCH',
              linkedFindingId: null,
            }),
          ],
        },
      ],
      floorDiffMatrices: [],
      findings,
    });

    const fe01 = summary.elevators.find((e) => e.elevatorId === 'T1-FE01')!;
    assert.equal(fe01.counts.slChanges, 1);
    assert.equal(fe01.counts.missingValues, 3);
    assert.equal(fe01.counts.needsVerification, 1);
    assert.equal(fe01.counts.localNotes, 1);
    // Clean matches + OCR-corrected matches omitted; linked findings deduplicated (6 items total)
    assert.equal(fe01.items.length, 6);

    const travelItem = fe01.items.find((i) => i.parameterKey === 'travel')!;
    assert.equal(travelItem.bucket, 'SL_CHANGE');
    assert.equal(
      travelItem.sentence,
      'Travel [Sheet G-1, Approved p. 2 vs SL p. 1]: Update SL from 157800 mm to 162450 mm as per Approved drawing. (Note: Verified against floor chart)'
    );

    const missApp = fe01.items.find((i) => i.parameterKey === 'car_depth_dd')!;
    assert.equal(missApp.bucket, 'MISSING_VALUE');
    assert.equal(
      missApp.sentence,
      'Car Internal Depth (DD) [Approved Sheet A-1 p. 4 vs SL Sheet I-1 p. 3]: Not detected in Approved drawing (SL shows 1600 mm). Please verify and confirm.'
    );

    const missSl = fe01.items.find((i) => i.parameterKey === 'pit_depth_ph')!;
    assert.equal(missSl.bucket, 'MISSING_VALUE');
    assert.equal(
      missSl.sentence,
      'Pit Depth (PH) [Sheet I-1, Approved p. 4 vs SL p. 3]: Not detected in SL drawing (Approved shows 1850 mm). Update SL drawing accordingly.'
    );

    const missBoth = fe01.items.find((i) => i.parameterKey === 'top_height_ht')!;
    assert.equal(missBoth.bucket, 'MISSING_VALUE');
    assert.equal(
      missBoth.sentence,
      'Top Height (HT): Not detected in either SL or Approved drawing. Please check drawings manually.'
    );

    const verifyItem = fe01.items.find((i) => i.parameterKey === 'car_width_bb')!;
    assert.equal(verifyItem.bucket, 'NEEDS_VERIFICATION');
    assert.ok(verifyItem.sentence.includes('Requires engineer verification'));
    assert.ok(verifyItem.sentence.includes('Recovered from glyph misread 2100 BB'));

    const localItem = fe01.items.find((i) => i.parameterKey === 'item_4_key_switch')!;
    assert.equal(localItem.bucket, 'LOCAL_NOTE');
    assert.ok(localItem.sentence.includes('Local construction / non-blocking note'));
    assert.ok(localItem.sentence.includes('Site civil arrangement only'));

    assert.equal(summary.totals.cleanElevators, 1);
  });

  it('summarizes Floor-Chart diffs concisely (every differing floor + stops + travel sum) without duplicating FLOOR_CHART_DIFF findings', () => {
    const fcMatrix: GadElevatorFloorDiffMatrix = {
      elevatorId: 'T1-FE01',
      slSourcePage: 24,
      approvedSourcePage: 14,
      totalStopsSl: 10,
      totalStopsApproved: 11,
      travelSumMmSl: 32000,
      travelSumMmApproved: 35350,
      diffCount: 2,
      rows: [
        {
          floorNo: 1,
          floorMarkSl: 'G',
          floorMarkApproved: 'G',
          serviceSideASl: 'X',
          serviceSideAApproved: 'X',
          serviceSideCSl: null,
          serviceSideCApproved: null,
          distanceMmSl: 3500,
          distanceMmApproved: 3500,
          devicesSl: [],
          devicesApproved: [],
          hasDifference: false,
          classification: null,
          diffReasons: [],
        },
        {
          floorNo: 5,
          floorMarkSl: '04',
          floorMarkApproved: '04',
          serviceSideASl: 'X',
          serviceSideAApproved: 'X',
          serviceSideCSl: null,
          serviceSideCApproved: 'X',
          distanceMmSl: 3200,
          distanceMmApproved: 3350,
          devicesSl: [],
          devicesApproved: [],
          hasDifference: true,
          classification: 'SUPPLY_LINE_IMPACT',
          diffReasons: ['Side C opening added', 'Interfloor height 3200 -> 3350'],
        },
        {
          floorNo: 11,
          floorMarkSl: null,
          floorMarkApproved: '10',
          serviceSideASl: null,
          serviceSideAApproved: 'X',
          serviceSideCSl: null,
          serviceSideCApproved: null,
          distanceMmSl: null,
          distanceMmApproved: 3200,
          devicesSl: [],
          devicesApproved: [],
          hasDifference: true,
          classification: 'SUPPLY_LINE_IMPACT',
          diffReasons: ['Extra stop in Approved Floor Chart'],
        },
      ],
    };

    const summary = buildProjectActionSummary({
      hydratedElevators: ['T1-FE01'],
      similarToExpansions: [],
      elevatorTables: [],
      floorDiffMatrices: [fcMatrix],
      findings: [
        {
          findingId: 'fc-T1-FE01-f5',
          layer: 'FLOOR_CHART_DIFF',
          classification: 'SUPPLY_LINE_IMPACT',
          elevatorIds: ['T1-FE01'],
          sheetCategory: 'FLOOR_CHART',
          sheetCode: 'B-4',
          slPageNumber: 24,
          approvedPageNumber: 14,
          parameterKey: 'floor_stop_5',
          title: 'Floor 5 Schedule Delta',
          slValue: 'Dist=3200mm',
          approvedValue: 'Dist=3350mm',
          rationale: 'Interfloor height changed',
          slCropFilename: null,
          approvedCropFilename: null,
          similarToExpanded: false,
          signOff: null,
        },
        {
          findingId: 'fc-T1-FE01-f11',
          layer: 'FLOOR_CHART_DIFF',
          classification: 'SUPPLY_LINE_IMPACT',
          elevatorIds: ['T1-FE01'],
          sheetCategory: 'FLOOR_CHART',
          sheetCode: 'B-4',
          slPageNumber: 24,
          approvedPageNumber: 14,
          parameterKey: 'floor_stop_11',
          title: 'Floor 11 Schedule Delta',
          slValue: 'Missing',
          approvedValue: 'Mark=10',
          rationale: 'Extra stop in Approved Floor Chart',
          slCropFilename: null,
          approvedCropFilename: null,
          similarToExpanded: false,
          signOff: null,
        },
      ],
    });

    const items = summary.elevators[0]!.items;
    assert.equal(items.length, 1);
    const fcItem = items[0]!;
    assert.equal(fcItem.source, 'FLOOR_CHART');
    assert.equal(fcItem.bucket, 'SL_CHANGE');
    assert.ok(fcItem.sentence.includes('[Floor Chart, Approved p. 14 vs SL p. 24]'));
    assert.ok(fcItem.sentence.includes('Total stops changed from 10 (SL) to 11 (Approved)'));
    assert.ok(fcItem.sentence.includes('Total Travel Sum differs (SL 32000 mm vs Approved 35350 mm)'));
    assert.ok(fcItem.sentence.includes('Floor 5: opening A -> A/C, interfloor height 3200 mm -> 3350 mm'));
    assert.ok(fcItem.sentence.includes('Floor 11: added in Approved'));
  });

  it('routes Native PDF Annotations and Coverage alerts to specific elevators or projectWideItems cleanly', () => {
    const summary = buildProjectActionSummary({
      hydratedElevators: ['L1', 'L2'],
      similarToExpansions: [],
      elevatorTables: [],
      floorDiffMatrices: [],
      findings: [
        {
          findingId: 'dannot-1',
          layer: 'MARKUP_OR_COVERAGE',
          classification: 'SUPPLY_LINE_IMPACT',
          elevatorIds: ['L1'],
          sheetCategory: 'I_SHEET',
          sheetCode: 'I-1',
          slPageNumber: null,
          approvedPageNumber: 5,
          parameterKey: 'adobe_digital_annotation',
          title: 'Digital FreeText Markup on Approved Page 5',
          slValue: 'SH 4200',
          approvedValue: 'Update SH to 4400 mm',
          rationale: 'Digital annotation references SH.',
          slCropFilename: null,
          approvedCropFilename: null,
          locationLabel: 'Upper-Right',
          similarToExpanded: false,
          signOff: null,
        },
        {
          findingId: 'unmatched-hook-plan',
          layer: 'MARKUP_OR_COVERAGE',
          classification: 'REQUIRES_ENGINEERING_REVIEW',
          elevatorIds: ['GROUP'],
          sheetCategory: 'I_SHEET',
          sheetCode: 'I-6',
          slPageNumber: null,
          approvedPageNumber: 12,
          parameterKey: 'unmatched_approved_sheet',
          title: 'Unmatched Customer-Approved Sheet (Hook Plan)',
          slValue: 'Absent from Supply-Line PDF',
          approvedValue: 'Approved Page(s) 12',
          rationale: 'Verify standalone hook plan scope at MS2.',
          slCropFilename: null,
          approvedCropFilename: null,
          similarToExpanded: false,
          signOff: null,
        },
      ],
    });

    assert.equal(summary.elevators[0]!.elevatorId, 'L1');
    assert.equal(summary.elevators[0]!.items.length, 1);
    assert.equal(summary.elevators[0]!.items[0]!.source, 'NATIVE_ANNOTATION');
    assert.equal(summary.elevators[0]!.items[0]!.bucket, 'SL_CHANGE');
    assert.ok(summary.elevators[0]!.items[0]!.sentence.includes('(Upper-Right)'));
    assert.ok(summary.elevators[0]!.items[0]!.sentence.includes('"Update SH to 4400 mm"'));

    assert.equal(summary.elevators[1]!.elevatorId, 'L2');
    assert.equal(summary.elevators[1]!.items.length, 0);

    assert.equal(summary.projectWideItems.length, 1);
    assert.equal(summary.projectWideItems[0]!.elevatorId, 'PROJECT_WIDE');
    assert.equal(summary.projectWideItems[0]!.source, 'COVERAGE');
    assert.equal(summary.projectWideItems[0]!.bucket, 'NEEDS_VERIFICATION');
    assert.ok(
      summary.projectWideItems[0]!.sentence.includes(
        'Unmatched Customer-Approved Sheet (Hook Plan)'
      )
    );
  });

  it('produces identical groupSignature across Similar-To lifts in deterministic comparison', () => {
    const mapping: GadProjectMapping = {
      version: 1,
      locked: true,
      generatedAt: '2026-12-14T10:00:00.000Z',
      lockedAt: '2026-12-14T10:01:00.000Z',
      elevators: [
        {
          elevatorId: 'PE01',
          inSl: true,
          inApproved: true,
          status: 'MATCHED',
          similarToElevatorId: null,
          notes: '',
        },
        {
          elevatorId: 'PE02',
          inSl: true,
          inApproved: true,
          status: 'MATCHED',
          similarToElevatorId: 'PE01',
          notes: 'Similar To PE01',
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
          coveredElevators: ['PE01', 'PE02'],
          resolutionStatus: 'CONFIRMED',
          notes: '',
        },
      ],
    };

    const extraction: GadProjectExtractionData = {
      version: 1,
      mappingVersion: 1,
      extractedAt: '2026-12-14T10:02:00.000Z',
      slPages: [
        {
          slot: 'slPdf',
          pageNumber: 1,
          sheetCategory: 'G_SHEET',
          sheetCode: 'G-1',
          extractionMethod: 'CAD_ANNOT_TEXT',
          specParams: [
            {
              parameterName: 'Rated load',
              canonicalKey: 'rated_load',
              elevatorScope: ['PE01'],
              rawValue: '1000 kg',
              numericValue: 1000,
              unit: 'kg',
              sourcePage: 1,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'CAD_ANNOT_TEXT',
              confidence: 0.96,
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
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [
            {
              parameterName: 'Rated load',
              canonicalKey: 'rated_load',
              elevatorScope: ['PE01'],
              rawValue: '1250 kg',
              numericValue: 1250,
              unit: 'kg',
              sourcePage: 1,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'RAPIDOCR_CROP',
              confidence: 0.95,
            },
          ],
          dimensionCallouts: [],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
      ],
      summary: {
        extractedAt: '2026-12-14T10:02:00.000Z',
        mappingVersion: 1,
        slPagesExtracted: 1,
        approvedPagesExtracted: 1,
        specParamCount: 2,
        dimensionCalloutCount: 0,
        floorChartCount: 0,
        digitalAnnotationCount: 0,
      },
    };

    const discovery: GadPageDiscovery[] = [
      {
        pageNumber: 1,
        sheetCategory: 'G_SHEET',
        sheetCode: 'G-1',
        drawingNumber: null,
        revisionTag: null,
        sheetPageLabel: null,
        towerOrGroupTags: [],
        equipmentRaw: null,
        elevatorIds: ['PE01'],
        similarToRules: [
          {
            rawText: 'PE02 SIMILAR TO PE01',
            ruleType: 'SIMILAR_TO',
            primaryLiftId: 'PE01',
            coveredLiftIds: ['PE02'],
          },
        ],
        exceptionNotes: [],
        sourceMethod: 'NATIVE_AND_SHX',
        confidence: 0.95,
        reasons: ['test'],
      },
    ];

    const result = runDeterministicComparison({
      mapping,
      extraction,
      redlines: null,
      slDiscovery: discovery,
      approvedDiscovery: discovery,
    });

    assert.ok(result.actionSummary);
    const pe01 = result.actionSummary.elevators.find((e) => e.elevatorId === 'PE01')!;
    const pe02 = result.actionSummary.elevators.find((e) => e.elevatorId === 'PE02')!;
    assert.equal(pe02.inheritedFrom, 'PE01');
    assert.equal(pe01.items.length, 1);
    assert.equal(pe02.items.length, 1);
    assert.equal(pe01.items[0]!.groupSignature, pe02.items[0]!.groupSignature);
    assert.notEqual(pe01.items[0]!.itemId, pe02.items[0]!.itemId);
  });

  it('regenerates actionSummary live on row verify and finding sign-off, and hydrates legacy GET /results without mutating disk', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-gad-action-summary-'));
    tempDirs.push(tempRoot);

    const store = new GadWorkspaceStore(tempRoot);
    const project = await store.createProject({
      projectName: 'Action-Summary-Live-API-Test',
      towerOrScope: 'Tower 1',
      referenceNo: 'REF-LIVE-01',
    });

    const projectDir = path.join(tempRoot, project.projectId);
    const seededWorkspace = makeSampleWorkspace(project.projectId);

    // Seed legacy results.json WITHOUT actionSummary
    const legacyResults: GadProjectComparisonResult = {
      version: 1,
      comparedAt: '2026-12-14T10:00:00.000Z',
      extractionVersion: 1,
      redlineVersion: null,
      ms2Verdict: 'BLOCKED',
      findingCounts: {
        supplyLineImpact: 1,
        localConstructionOnly: 0,
        requiresReview: 1,
      },
      hydratedElevators: ['L1'],
      similarToExpansions: [],
      findings: [
        {
          findingId: 'F-TRAVEL-L1',
          layer: 'SPEC_DIMENSION_DIFF',
          classification: 'SUPPLY_LINE_IMPACT',
          elevatorIds: ['L1'],
          sheetCategory: 'G_SHEET',
          sheetCode: 'G-1',
          slPageNumber: 1,
          approvedPageNumber: 2,
          parameterKey: 'travel',
          title: 'Travel Mismatch',
          slValue: '157800 mm',
          approvedValue: '162450 mm',
          rationale: 'Travel changed.',
          slCropFilename: null,
          approvedCropFilename: null,
          similarToExpanded: false,
          signOff: null,
        },
        {
          findingId: 'F-PH-L1',
          layer: 'SPEC_DIMENSION_DIFF',
          classification: 'REQUIRES_ENGINEERING_REVIEW',
          elevatorIds: ['L1'],
          sheetCategory: 'I_SHEET',
          sheetCode: 'I-1',
          slPageNumber: 3,
          approvedPageNumber: 4,
          parameterKey: 'pit_depth_ph',
          title: 'Pit Depth (PH) Requires Verification',
          slValue: '4550 PH',
          approvedValue: '455 PH',
          rationale: 'OCR truncated trailing digit.',
          slCropFilename: null,
          approvedCropFilename: null,
          similarToExpanded: false,
          signOff: null,
        },
      ],
      floorDiffMatrices: [],
      elevatorTables: [
        {
          elevatorId: 'L1',
          inheritedFrom: null,
          counts: { total: 2, match: 0, mismatch: 1, verify: 1, missing: 0 },
          rows: [
            makeTableRow({
              rowId: 'row--L1--G_SHEET_CORE--travel',
              elevatorId: 'L1',
              linkedFindingId: 'F-TRAVEL-L1',
            }),
            makeTableRow({
              rowId: 'row--L1--STRUCTURAL_DIM--pit_depth_ph',
              elevatorId: 'L1',
              section: 'STRUCTURAL_DIM',
              parameterKey: 'pit_depth_ph',
              parameterLabel: 'Pit Depth (PH)',
              slSheetCode: 'I-1',
              slPageNumber: 3,
              approvedSheetCode: 'I-1',
              approvedPageNumber: 4,
              slValue: '4550 PH',
              approvedValue: '455 PH',
              status: 'VERIFY',
              initialStatus: 'VERIFY',
              verificationNote: 'Out of engineering bounds',
              linkedFindingId: 'F-PH-L1',
            }),
          ],
        },
      ],
    };

    await fs.writeFile(
      path.join(projectDir, 'workspace.json'),
      JSON.stringify(seededWorkspace, null, 2),
      'utf8'
    );
    const resultsPath = path.join(projectDir, 'results.json');
    const rawLegacyResultsText = JSON.stringify(legacyResults, null, 2);
    await fs.writeFile(resultsPath, rawLegacyResultsText, 'utf8');

    const app = createApp({ gadWorkspaceStore: store });

    // 1. Legacy GET /results computes actionSummary in-memory without mutating results.json on disk
    const getRes = await request(app).get(`/api/v1/gads/projects/${project.projectId}/results`);
    assert.equal(getRes.status, 200);
    assert.ok(getRes.body.data.results.actionSummary);
    assert.equal(getRes.body.data.results.actionSummary.totals.slChanges, 1);
    assert.equal(getRes.body.data.results.actionSummary.totals.needsVerification, 1);

    const diskAfterGet = await fs.readFile(resultsPath, 'utf8');
    assert.equal(diskAfterGet, rawLegacyResultsText);

    // 2. PATCH /table-rows/:rowId/verify updates actionSummary (OCR-corrected match removes item from discrepancies)
    const verifyRes = await request(app)
      .patch(
        `/api/v1/gads/projects/${project.projectId}/table-rows/row--L1--STRUCTURAL_DIM--pit_depth_ph/verify`
      )
      .send({
        decision: 'CONFIRMED_MATCH_OCR_CORRECTED',
        correctedApprovedValue: '4550 PH',
        comment: 'Verified 4550 mm on hi-res sheet',
      });
    assert.equal(verifyRes.status, 200);
    assert.ok(verifyRes.body.data.results.actionSummary);
    assert.equal(verifyRes.body.data.results.actionSummary.totals.needsVerification, 0);
    assert.equal(verifyRes.body.data.results.actionSummary.totals.slChanges, 1);

    // 3. PATCH /findings/:findingId/sign-off updates actionSummary (signing off travel as local moves SL_CHANGE -> LOCAL_NOTE)
    const signOffRes = await request(app)
      .patch(`/api/v1/gads/projects/${project.projectId}/findings/F-TRAVEL-L1/sign-off`)
      .send({
        decision: 'CONFIRMED_LOCAL_ONLY',
        comment: 'Verified local adjustment only',
      });
    assert.equal(signOffRes.status, 200);
    assert.ok(signOffRes.body.data.results.actionSummary);
    assert.equal(signOffRes.body.data.results.actionSummary.totals.slChanges, 0);
    assert.equal(signOffRes.body.data.results.actionSummary.totals.localNotes, 1);
    assert.equal(signOffRes.body.data.results.actionSummary.totals.cleanElevators, 1);
  });

  it('emits orphaned SPEC_DIMENSION_DIFF findings for legacy workspaces without elevatorTables, while deduplicating table-backed ones', () => {
    const legacyFindingsOnly = buildProjectActionSummary({
      hydratedElevators: ['L1'],
      similarToExpansions: [],
      elevatorTables: [],
      floorDiffMatrices: [],
      findings: [
        {
          findingId: 'F-LEGACY-1',
          layer: 'SPEC_DIMENSION_DIFF',
          classification: 'SUPPLY_LINE_IMPACT',
          elevatorIds: ['L1'],
          sheetCategory: 'G_SHEET',
          sheetCode: 'G-1',
          slPageNumber: 1,
          approvedPageNumber: 2,
          parameterKey: 'rated_speed',
          title: 'Rated Speed',
          slValue: '1.5 m/s',
          approvedValue: '1.75 m/s',
          rationale: 'Speed changed.',
          slCropFilename: null,
          approvedCropFilename: null,
          similarToExpanded: false,
          signOff: null,
        },
      ],
    });

    assert.equal(legacyFindingsOnly.elevators[0]!.items.length, 1);
    assert.equal(legacyFindingsOnly.elevators[0]!.items[0]!.bucket, 'SL_CHANGE');
    assert.equal(
      legacyFindingsOnly.elevators[0]!.items[0]!.sentence,
      'Rated Speed [Sheet G-1, Approved p. 2 vs SL p. 1]: Update SL from 1.5 m/s to 1.75 m/s as per Approved drawing.'
    );

    const tableBacked = buildProjectActionSummary({
      hydratedElevators: ['L1'],
      similarToExpansions: [],
      elevatorTables: [
        {
          elevatorId: 'L1',
          inheritedFrom: null,
          counts: { total: 1, match: 0, mismatch: 1, verify: 0, missing: 0 },
          rows: [
            makeTableRow({
              rowId: 'row--L1--G_SHEET_CORE--rated_speed',
              elevatorId: 'L1',
              parameterKey: 'rated_speed',
              parameterLabel: 'Rated Speed',
              slValue: '1.5 m/s',
              approvedValue: '1.75 m/s',
              status: 'MISMATCH',
              linkedFindingId: null,
            }),
          ],
        },
      ],
      floorDiffMatrices: [],
      findings: [
        {
          findingId: 'F-DUP-1',
          layer: 'SPEC_DIMENSION_DIFF',
          classification: 'SUPPLY_LINE_IMPACT',
          elevatorIds: ['L1'],
          sheetCategory: 'G_SHEET',
          sheetCode: 'G-1',
          slPageNumber: 1,
          approvedPageNumber: 2,
          parameterKey: 'rated_speed',
          title: 'Rated Speed',
          slValue: '1.5 m/s',
          approvedValue: '1.75 m/s',
          rationale: 'Speed changed.',
          slCropFilename: null,
          approvedCropFilename: null,
          similarToExpanded: false,
          signOff: null,
        },
      ],
    });

    assert.equal(tableBacked.elevators[0]!.items.length, 1);
    assert.equal(tableBacked.elevators[0]!.items[0]!.linkedRowId, 'row--L1--G_SHEET_CORE--rated_speed');
  });

  it('groups identical lifts and formats deterministic Supply-Line email drafts offline', () => {
    const summary = buildProjectActionSummary({
      hydratedElevators: ['T1-PE01', 'T1-PE02', 'T1-PE03'],
      similarToExpansions: [
        { elevatorId: 'T1-PE02', inheritedFrom: 'T1-PE01', note: 'Similar To T1-PE01' },
      ],
      elevatorTables: [
        {
          elevatorId: 'T1-PE01',
          inheritedFrom: null,
          counts: { total: 2, match: 0, mismatch: 1, verify: 1, missing: 0 },
          rows: [
            makeTableRow({
              rowId: 'row--T1-PE01--G_SHEET_CORE--travel',
              elevatorId: 'T1-PE01',
              slValue: '157800 mm',
              approvedValue: '162450 mm',
              status: 'MISMATCH',
              linkedFindingId: 'f-1',
            }),
            makeTableRow({
              rowId: 'row--T1-PE01--STRUCTURAL_DIM--car_width_bb',
              elevatorId: 'T1-PE01',
              section: 'STRUCTURAL_DIM',
              parameterKey: 'car_width_bb',
              parameterLabel: 'Car Internal Width (BB)',
              slValue: '2100 mm',
              approvedValue: '2100 mm',
              status: 'VERIFY',
              verificationNote: 'Recovered glyph',
              linkedFindingId: 'f-2',
            }),
          ],
        },
        {
          elevatorId: 'T1-PE02',
          inheritedFrom: 'T1-PE01',
          counts: { total: 2, match: 0, mismatch: 1, verify: 1, missing: 0 },
          rows: [
            makeTableRow({
              rowId: 'row--T1-PE02--G_SHEET_CORE--travel',
              elevatorId: 'T1-PE02',
              slValue: '157800 mm',
              approvedValue: '162450 mm',
              status: 'MISMATCH',
              linkedFindingId: 'f-1',
            }),
            makeTableRow({
              rowId: 'row--T1-PE02--STRUCTURAL_DIM--car_width_bb',
              elevatorId: 'T1-PE02',
              section: 'STRUCTURAL_DIM',
              parameterKey: 'car_width_bb',
              parameterLabel: 'Car Internal Width (BB)',
              slValue: '2100 mm',
              approvedValue: '2100 mm',
              status: 'VERIFY',
              verificationNote: 'Recovered glyph',
              linkedFindingId: 'f-2',
            }),
          ],
        },
        {
          elevatorId: 'T1-PE03',
          inheritedFrom: null,
          counts: { total: 1, match: 1, mismatch: 0, verify: 0, missing: 0 },
          rows: [
            makeTableRow({
              rowId: 'row--T1-PE03--G_SHEET_CORE--travel',
              elevatorId: 'T1-PE03',
              slValue: '157800 mm',
              approvedValue: '157800 mm',
              status: 'MATCH',
              linkedFindingId: null,
            }),
          ],
        },
      ],
      floorDiffMatrices: [],
      findings: [],
    });

    const grouped = groupElevatorSummaries(summary, {
      includeMissing: true,
      includeVerification: false,
      includeLocalNotes: false,
      groupIdenticalLifts: true,
    });
    assert.equal(grouped.groups.length, 1);
    assert.deepEqual(grouped.groups[0]!.elevatorIds, ['T1-PE01', 'T1-PE02']);
    assert.ok(grouped.groups[0]!.headerLabel.includes('Similar To T1-PE01'));
    assert.deepEqual(grouped.cleanElevatorIds, ['T1-PE03']);

    const frontendProj: FrontendGadProjectWorkspace = {
      projectId: 'proj-email',
      projectName: 'Manora Phase 2',
      towerOrScope: 'Tower A',
      referenceNo: 'REF-88',
      stage: 'COMPARED',
      createdAt: '2026-12-14T10:00:00.000Z',
      updatedAt: '2026-12-14T10:00:00.000Z',
      files: {
        slPdf: {
          originalName: 'SL-VariPDM.pdf',
          storedFilename: 'sl.pdf',
          sizeBytes: 1000,
          pageCount: 10,
          uploadedAt: '2026-12-14T10:00:00.000Z',
        },
        approvedPdf: {
          originalName: 'Customer-Approved.pdf',
          storedFilename: 'approved.pdf',
          sizeBytes: 1000,
          pageCount: 10,
          uploadedAt: '2026-12-14T10:00:00.000Z',
        },
      },
      ms2Verdict: 'BLOCKED',
      findingCounts: { supplyLineImpact: 1, localConstructionOnly: 0, requiresReview: 1 },
    };

    const draftDefault = buildSupplyLineEmailDraft(frontendProj, summary, {
      includeMissing: true,
      includeVerification: false,
      includeLocalNotes: false,
      groupIdenticalLifts: true,
    });
    assert.equal(
      draftDefault.subject,
      'GAD Discrepancy Summary – Manora Phase 2 (Tower A) – SL Drawing Updates Required'
    );
    assert.ok(draftDefault.body.includes('Customer-Approved.pdf'));
    assert.ok(draftDefault.body.includes('SL-VariPDM.pdf'));
    assert.ok(draftDefault.body.includes('(Ref: REF-88)'));
    assert.ok(draftDefault.body.includes('T1-PE01, T1-PE02'));
    assert.ok(draftDefault.body.includes('Changes Required in SL Drawings:'));
    assert.ok(!draftDefault.body.includes('Items Requiring Engineer Verification:'));
    assert.ok(draftDefault.body.includes('Elevators with no changes required: T1-PE03'));

    const draftWithVerify = buildSupplyLineEmailDraft(frontendProj, summary, {
      includeMissing: true,
      includeVerification: true,
      includeLocalNotes: false,
      groupIdenticalLifts: true,
    });
    assert.ok(draftWithVerify.body.includes('Items Requiring Engineer Verification:'));
    assert.ok(draftWithVerify.body.includes('Car Internal Width (BB)'));
  });

  it('keeps one-sided MISSING rows in MISSING_VALUE without duplicating NEEDS_VERIFICATION and clears verdict after PATCH verify', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-gad-missing-verify-'));
    tempDirs.push(tempRoot);

    const store = new GadWorkspaceStore(tempRoot);
    const project = await store.createProject({
      projectName: 'Missing-Blocks-MS2-ActionSummary',
      towerOrScope: 'T1',
      referenceNo: 'REF-MISS-01',
    });

    const mapping: GadProjectMapping = {
      version: 1,
      locked: true,
      generatedAt: '2026-12-15T00:00:00.000Z',
      lockedAt: '2026-12-15T00:01:00.000Z',
      elevators: [
        { elevatorId: 'L1', inSl: true, inApproved: true, status: 'MATCHED', similarToElevatorId: null, notes: '' },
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
          specParams: [
            {
              parameterName: 'Rated Load',
              canonicalKey: 'rated_load',
              elevatorScope: ['L1'],
              rawValue: '1600 kg',
              numericValue: 1600,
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
      ],
      approvedPages: [
        {
          slot: 'approvedPdf',
          pageNumber: 1,
          sheetCategory: 'G_SHEET',
          sheetCode: 'G-1',
          extractionMethod: 'RAPIDOCR_CROP',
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
        specParamCount: 1,
        dimensionCalloutCount: 0,
        floorChartCount: 0,
        digitalAnnotationCount: 0,
      },
    };

    const comparison = runDeterministicComparison({
      mapping,
      extraction,
      redlines: null,
      slDiscovery: [],
      approvedDiscovery: [],
    });

    assert.equal(comparison.ms2Verdict, 'REQUIRES_REVIEW');
    assert.ok(comparison.actionSummary);
    const l1Summary = comparison.actionSummary.elevators.find((e) => e.elevatorId === 'L1')!;
    assert.equal(l1Summary.counts.missingValues, 1);
    assert.equal(l1Summary.counts.needsVerification, 0);
    assert.equal(l1Summary.items.length, 1);
    assert.equal(l1Summary.items[0]!.bucket, 'MISSING_VALUE');

    const projectDir = path.join(tempRoot, project.projectId);
    const seededWorkspace = makeSampleWorkspace(project.projectId);
    seededWorkspace.ms2Verdict = comparison.ms2Verdict;
    seededWorkspace.findingCounts = comparison.findingCounts;
    await fs.writeFile(path.join(projectDir, 'workspace.json'), JSON.stringify(seededWorkspace, null, 2), 'utf8');
    await fs.writeFile(path.join(projectDir, 'results.json'), JSON.stringify(comparison, null, 2), 'utf8');

    const app = createApp({ gadWorkspaceStore: store });
    const rowId = comparison.elevatorTables![0]!.rows[0]!.rowId;
    const verifyRes = await request(app)
      .patch(`/api/v1/gads/projects/${project.projectId}/table-rows/${rowId}/verify`)
      .send({
        decision: 'CONFIRMED_MATCH_OCR_CORRECTED',
        correctedApprovedValue: '1600 kg',
        comment: 'Confirmed 1600 kg on Approved G-1',
      });
    assert.equal(verifyRes.status, 200);
    assert.equal(verifyRes.body.data.results.ms2Verdict, 'CLEAR_WITH_LOCAL_NOTES');
    assert.equal(verifyRes.body.data.results.actionSummary.totals.missingValues, 0);
  });

  it('REV-011: honors signOff effectiveClassification on MATCH and MISSING table rows', () => {
    const matchRowSl = makeTableRow({
      rowId: 'row--L1--G_SHEET_CORE--rated_load',
      elevatorId: 'L1',
      parameterKey: 'rated_load',
      parameterLabel: 'Rated Load',
      slValue: '1000 kg',
      approvedValue: '1000 kg',
      status: 'MATCH',
      linkedFindingId: 'f-match-sl',
    });
    const matchRowRev = makeTableRow({
      rowId: 'row--L1--G_SHEET_CORE--rated_speed',
      elevatorId: 'L1',
      parameterKey: 'rated_speed',
      parameterLabel: 'Rated Speed',
      slValue: '1.5 m/s',
      approvedValue: '1.5 m/s',
      status: 'MATCH',
      linkedFindingId: 'f-match-rev',
    });
    const missingRowSl = makeTableRow({
      rowId: 'row--L1--G_SHEET_CORE--door_height',
      elevatorId: 'L1',
      parameterKey: 'door_height',
      parameterLabel: 'Door Height',
      slValue: '2100 mm',
      approvedValue: null,
      status: 'MISSING',
      linkedFindingId: 'f-miss-sl',
    });

    const findings: GadComparisonFinding[] = [
      {
        findingId: 'f-match-sl',
        layer: 'SPEC_DIMENSION_DIFF',
        classification: 'REQUIRES_ENGINEERING_REVIEW',
        elevatorIds: ['L1'],
        sheetCategory: 'G_SHEET',
        sheetCode: 'G-1',
        slPageNumber: 1,
        approvedPageNumber: 2,
        parameterKey: 'rated_load',
        title: 'Rated Load Review',
        slValue: '1000 kg',
        approvedValue: '1000 kg',
        rationale: 'Signed off as SL impact.',
        slCropFilename: null,
        approvedCropFilename: null,
        similarToExpanded: false,
        signOff: {
          decision: 'CONFIRMED_SL_IMPACT',
          effectiveClassification: 'SUPPLY_LINE_IMPACT',
          comment: 'Manual override SL',
          signedOffAt: '2026-12-23T00:00:00.000Z',
        },
      },
      {
        findingId: 'f-match-rev',
        layer: 'SPEC_DIMENSION_DIFF',
        classification: 'SUPPLY_LINE_IMPACT',
        elevatorIds: ['L1'],
        sheetCategory: 'G_SHEET',
        sheetCode: 'G-1',
        slPageNumber: 1,
        approvedPageNumber: 2,
        parameterKey: 'rated_speed',
        title: 'Rated Speed Review',
        slValue: '1.5 m/s',
        approvedValue: '1.5 m/s',
        rationale: 'Re-opened for review.',
        slCropFilename: null,
        approvedCropFilename: null,
        similarToExpanded: false,
        signOff: {
          decision: 'REOPEN_REVIEW',
          effectiveClassification: 'REQUIRES_ENGINEERING_REVIEW',
          comment: 'Need speed check',
          signedOffAt: '2026-12-23T00:00:00.000Z',
        },
      },
      {
        findingId: 'f-miss-sl',
        layer: 'SPEC_DIMENSION_DIFF',
        classification: 'REQUIRES_ENGINEERING_REVIEW',
        elevatorIds: ['L1'],
        sheetCategory: 'G_SHEET',
        sheetCode: 'G-1',
        slPageNumber: 1,
        approvedPageNumber: 2,
        parameterKey: 'door_height',
        title: 'Door Height Missing on Approved',
        slValue: '2100 mm',
        approvedValue: null,
        rationale: 'Confirmed SL impact.',
        slCropFilename: null,
        approvedCropFilename: null,
        similarToExpanded: false,
        signOff: {
          decision: 'CONFIRMED_SL_IMPACT',
          effectiveClassification: 'SUPPLY_LINE_IMPACT',
          comment: 'Door height changed',
          signedOffAt: '2026-12-23T00:00:00.000Z',
        },
      },
    ];

    const summary = buildProjectActionSummary({
      hydratedElevators: ['L1'],
      similarToExpansions: [],
      elevatorTables: [
        {
          elevatorId: 'L1',
          inheritedFrom: null,
          counts: { total: 3, match: 2, mismatch: 0, verify: 0, missing: 1 },
          rows: [matchRowSl, matchRowRev, missingRowSl],
        },
      ],
      floorDiffMatrices: [],
      findings,
    });

    const l1 = summary.elevators[0]!;
    assert.equal(l1.counts.slChanges, 2);
    assert.equal(l1.counts.needsVerification, 1);
    assert.equal(l1.counts.missingValues, 0);
    assert.equal(
      l1.items.find((i) => i.parameterKey === 'rated_load')?.bucket,
      'SL_CHANGE'
    );
    assert.equal(
      l1.items.find((i) => i.parameterKey === 'rated_speed')?.bucket,
      'NEEDS_VERIFICATION'
    );
    assert.equal(
      l1.items.find((i) => i.parameterKey === 'door_height')?.bucket,
      'SL_CHANGE'
    );
    assert.equal(summary.totals.cleanElevators, 0);
  });
});
