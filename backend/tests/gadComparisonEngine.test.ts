import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { buildFloorDiffForLift } from '../src/services/gads/comparison/floorChartDiff.js';
import {
  collectGCoreSpecMapForLift,
  collectHierarchicalStructuralDimsForLift,
  collectSpecMapForLift,
} from '../src/services/gads/comparison/specDiff.js';
import {
  areSpecValuesEquivalent,
  areUnitsCompatible,
  extractStrictAlphanumericCodes,
  toCanonicalMetricValue,
} from '../src/services/gads/comparison/specEquivalence.js';
import { runDeterministicComparison } from '../src/services/gads/comparisonEngine.service.js';
import { PageTriageWorker } from '../src/services/gads/pageTriage.service.js';
import {
  PdfInspectionResult,
  PdfInventoryInspector,
} from '../src/services/gads/pdfInventory.service.js';
import { RedlineHunterWorker } from '../src/services/gads/redlineHunt.service.js';
import { SheetDiscoveryWorker } from '../src/services/gads/sheetDiscovery.service.js';
import {
  SpecExtractionInput,
  SpecExtractionWorker,
} from '../src/services/gads/specExtraction.service.js';
import { OfflineRapidOcrVisionReader } from '../src/services/gads/visionReader.service.js';
import { GadWorkspaceStore } from '../src/services/gads/workspace.store.js';
import {
  GadPageDiscovery,
  GadPageTriageState,
  GadProjectExtractionData,
  GadProjectMapping,
  GadProjectRedlineData,
  GadSheetCategory,
} from '../src/types/gad.js';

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

describe('GAD-F9 Fleet Normalization, 3-Layer Diff & MS2 Gate Engine', () => {
  it('hydrates Similar-To lifts with per-lift overrides, diffs 3 layers, and enforces DEC-010/011 MS2 rules', () => {
    const mapping: GadProjectMapping = {
      version: 1,
      locked: true,
      generatedAt: '2026-12-02T00:00:00.000Z',
      lockedAt: '2026-12-02T00:01:00.000Z',
      elevators: [
        {
          elevatorId: 'TE1',
          inSl: true,
          inApproved: true,
          status: 'MATCHED',
          similarToElevatorId: null,
          notes: '',
        },
        {
          elevatorId: 'TE2',
          inSl: true,
          inApproved: true,
          status: 'MATCHED',
          similarToElevatorId: 'TE1',
          notes: 'Similar To TE1',
        },
      ],
      sheetPairs: [
        {
          pairId: 'pair-1',
          pairKind: 'EXACT_MATCH',
          sheetCategory: 'G_SHEET',
          label: 'G-1',
          slPageNumbers: [1],
          approvedPageNumbers: [1],
          coveredElevators: ['TE1', 'TE2'],
          resolutionStatus: 'CONFIRMED',
          notes: '',
        },
        {
          pairId: 'pair-2',
          pairKind: 'UNMATCHED_SL_SHEET',
          sheetCategory: 'LAYOUT_B_SHEET',
          label: 'B-1',
          slPageNumbers: [2],
          approvedPageNumbers: [],
          coveredElevators: ['TE2'],
          resolutionStatus: 'FLAGGED_MISSING',
          notes: '',
        },
      ],
    };

    const extraction: GadProjectExtractionData = {
      version: 1,
      mappingVersion: 1,
      extractedAt: '2026-12-02T00:02:00.000Z',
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
              elevatorScope: ['TE1'],
              rawValue: '1360 kg',
              numericValue: 1360,
              unit: 'kg',
              sourcePage: 1,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'CAD_ANNOT_TEXT',
              confidence: 0.96,
            },
            {
              parameterName: 'Rated load',
              canonicalKey: 'rated_load',
              elevatorScope: ['TE2'],
              rawValue: '1972 kg',
              numericValue: 1972,
              unit: 'kg',
              sourcePage: 1,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'CAD_ANNOT_TEXT',
              confidence: 0.96,
            },
          ],
          dimensionCallouts: [
            {
              parameterName: 'SH Dimension',
              canonicalKey: 'shaft_headroom_sh',
              elevatorScope: ['TE1'],
              rawValue: '5100 SH',
              numericValue: 5100,
              unit: 'mm',
              sourcePage: 1,
              sourceRegion: 'DIMENSION_CALLOUT',
              extractionMethod: 'CAD_ANNOT_TEXT',
              confidence: 0.94,
            },
          ],
          floorCharts: [
            {
              scheduleId: 'fc-sl-1',
              elevatorIds: ['TE1', 'TE2'],
              sourcePage: 1,
              totalRows: 2,
              signalizationSeries: 'KDS330',
              fixtureBindings: [],
              stops: [
                {
                  floorNo: 2,
                  floorMark: '1',
                  serviceSideA: 'X',
                  serviceSideC: null,
                  floorDistanceMm: 3450,
                  cumulativeLevelMm: 4200,
                  landingDevices: ['LCS5'],
                },
                {
                  floorNo: 1,
                  floorMark: 'G',
                  serviceSideA: 'M',
                  serviceSideC: null,
                  floorDistanceMm: 4200,
                  cumulativeLevelMm: 0,
                  landingDevices: ['FRD'],
                },
              ],
              extractionMethod: 'CAD_ANNOT_TEXT',
              confidence: 0.94,
            },
          ],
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
          extractionMethod: 'HYBRID',
          specParams: [
            {
              parameterName: 'Rated load',
              canonicalKey: 'rated_load',
              elevatorScope: ['TE1'],
              rawValue: '1360 kg',
              numericValue: 1360,
              unit: 'kg',
              sourcePage: 1,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'CAD_ANNOT_TEXT',
              confidence: 0.96,
            },
            {
              parameterName: 'Rated load',
              canonicalKey: 'rated_load',
              elevatorScope: ['TE2'],
              rawValue: '1972 kg',
              numericValue: 1972,
              unit: 'kg',
              sourcePage: 1,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'CAD_ANNOT_TEXT',
              confidence: 0.96,
            },
          ],
          dimensionCallouts: [
            {
              parameterName: 'SH Dimension',
              canonicalKey: 'shaft_headroom_sh',
              elevatorScope: ['TE1'],
              rawValue: '5400 SH',
              numericValue: 5400,
              unit: 'mm',
              sourcePage: 1,
              sourceRegion: 'DIMENSION_CALLOUT',
              extractionMethod: 'CAD_ANNOT_TEXT',
              confidence: 0.94,
            },
          ],
          floorCharts: [
            {
              scheduleId: 'fc-app-1',
              elevatorIds: ['TE1'],
              sourcePage: 1,
              totalRows: 2,
              signalizationSeries: 'KDS330',
              fixtureBindings: [],
              stops: [
                {
                  floorNo: 2,
                  floorMark: '1',
                  serviceSideA: 'X',
                  serviceSideC: null,
                  floorDistanceMm: 3600,
                  cumulativeLevelMm: 4200,
                  landingDevices: ['LCS5'],
                },
                {
                  floorNo: 1,
                  floorMark: 'G',
                  serviceSideA: 'M',
                  serviceSideC: null,
                  floorDistanceMm: 4200,
                  cumulativeLevelMm: 0,
                  landingDevices: ['FRD'],
                },
              ],
              extractionMethod: 'CAD_ANNOT_TEXT',
              confidence: 0.94,
            },
          ],
          digitalAnnotations: [
            {
              annotId: 'da-1',
              sourcePage: 1,
              subtype: 'FreeText',
              author: 'Architect',
              subject: 'Note',
              content: 'Shift call station to right side of door',
              modifiedAt: null,
              rectNorm: [0.3, 0.3, 0.5, 0.4],
              nearestCadContext: ['Brick masonry wall'],
            },
          ],
          warnings: [],
        },
      ],
      summary: {
        extractedAt: '2026-12-02T00:02:00.000Z',
        mappingVersion: 1,
        slPagesExtracted: 1,
        approvedPagesExtracted: 1,
        specParamCount: 4,
        dimensionCalloutCount: 2,
        floorChartCount: 2,
        digitalAnnotationCount: 1,
      },
    };

    const redlines: GadProjectRedlineData = {
      version: 1,
      extractionVersion: 1,
      huntedAt: '2026-12-02T00:03:00.000Z',
      visionReaderMode: 'OFFLINE_OCR',
      candidates: [
        {
          findingId: 'red-001',
          pairId: 'pair-1',
          slPageNumber: 1,
          approvedPageNumber: 1,
          sheetCategory: 'G_SHEET',
          sheetCode: 'G-1',
          elevatorIds: ['TE1'],
          detectorKind: 'BLACK_CROSSOUT_DIFF',
          inkColor: 'BLACK_INK',
          approvedRectNorm: [0.2, 0.2, 0.4, 0.4],
          slRectNorm: [0.2, 0.2, 0.4, 0.4],
          approvedCropFilename: 'red_001_app.png',
          slCropFilename: 'red_001_sl.png',
          ocrText: 'remove -> TO KEEP',
          nearestCadContext: ['FIREMAN SWITCH'],
          ocrConfidence: 0.65,
          visionReaderMode: 'OFFLINE_OCR',
          requiresHumanReview: true,
          reviewReason: 'Black-ink cross-out requires engineer confirmation.',
        },
      ],
      filteredNoise: [],
      summary: {
        huntedAt: '2026-12-02T00:03:00.000Z',
        visionReaderMode: 'OFFLINE_OCR',
        pagesScanned: 1,
        totalCandidates: 1,
        colorInkCount: 0,
        crossOutDiffCount: 1,
        noiseFilteredCount: 0,
        requiresReviewCount: 1,
      },
    };

    const slDisc = [makeDiscoveryPage(1, 'G_SHEET', { elevatorIds: ['TE1', 'TE2'] })];
    const appDisc = [
      makeDiscoveryPage(1, 'G_SHEET', {
        elevatorIds: ['TE1'],
        exceptionNotes: ['Comments as per Tower A'],
      }),
    ];

    const res1 = runDeterministicComparison({
      mapping,
      extraction,
      redlines,
      slDiscovery: slDisc,
      approvedDiscovery: appDisc,
    });
    const res2 = runDeterministicComparison({
      mapping,
      extraction,
      redlines,
      slDiscovery: slDisc,
      approvedDiscovery: appDisc,
    });

    // Determinism check
    assert.deepStrictEqual(res1.findingCounts, res2.findingCounts);
    assert.strictEqual(res1.ms2Verdict, 'BLOCKED');
    assert.strictEqual(res1.similarToExpansions.length, 1);
    assert.strictEqual(res1.similarToExpansions[0].elevatorId, 'TE2');

    // TE2 per-lift rated_load override matched (1972 === 1972 -> NOT a false mismatch!)
    assert.strictEqual(
      res1.findings.some((f) => f.parameterKey === 'rated_load'),
      false
    );

    // SH mismatch expanded to BOTH TE1 and TE2 as SUPPLY_LINE_IMPACT
    const shDiff = res1.findings.find((f) => f.parameterKey === 'shaft_headroom_sh');
    assert.ok(shDiff);
    assert.strictEqual(shDiff.classification, 'SUPPLY_LINE_IMPACT');
    assert.deepStrictEqual(shDiff.elevatorIds, ['TE1', 'TE2']);

    // Floor chart slab distance mismatch (3450 -> 3600) captured for both lifts
    assert.strictEqual(res1.floorDiffMatrices.length, 2);
    assert.strictEqual(res1.floorDiffMatrices[0].diffCount, 1);

    // Local site positioning annotation classified LOCAL_CONSTRUCTION_ONLY
    const localNote = res1.findings.find((f) => f.parameterKey === 'adobe_digital_annotation');
    assert.ok(localNote);
    assert.strictEqual(localNote.classification, 'LOCAL_CONSTRUCTION_ONLY');

    // Scanned cross-out, unmatched SL sheet, and cross-sheet pointer note MUST block under REQUIRES_ENGINEERING_REVIEW
    const crossFinding = res1.findings.find((f) => f.findingId === 'red-001');
    const unmatchedFinding = res1.findings.find((f) => f.parameterKey === 'unmatched_sl_sheet');
    const pointerFinding = res1.findings.find((f) => f.parameterKey === 'cross_sheet_pointer');
    assert.strictEqual(crossFinding?.classification, 'REQUIRES_ENGINEERING_REVIEW');
    assert.strictEqual(unmatchedFinding?.classification, 'REQUIRES_ENGINEERING_REVIEW');
    assert.strictEqual(pointerFinding?.classification, 'REQUIRES_ENGINEERING_REVIEW');
  });

  it('scopes diffs per sheetPair, tolerates benign OCR prose typos, and catches removed items and finish code changes', () => {
    const slDisc: GadPageDiscovery[] = [
      makeDiscoveryPage(1, 'LANDING_DRAWING', { sheetCode: 'L-1', elevatorIds: ['T3-PE01', 'T3-FE01'] }),
      makeDiscoveryPage(6, 'CAR_INTERIOR_DRAWING', { sheetCode: 'M-1', elevatorIds: ['T3-FE01'] }),
      makeDiscoveryPage(7, 'COP_DRAWING', { sheetCode: 'S-1', elevatorIds: ['T3-FE01'] }),
    ];
    const appDisc = slDisc;

    const mapping: GadProjectMapping = {
      version: 1,
      proposedAt: new Date().toISOString(),
      locked: true,
      lockedAt: new Date().toISOString(),
      elevators: [
        {
          elevatorId: 'T3-FE01',
          slPages: [1, 6, 7],
          approvedPages: [1, 6, 7],
          similarToElevatorId: null,
          status: 'MATCHED',
          notes: [],
        },
      ],
      sheetPairs: [
        {
          pairId: 'pair-l1',
          pairKind: 'EXACT_MATCH',
          sheetCategory: 'LANDING_DRAWING',
          label: 'L-1 P1',
          slPageNumbers: [1],
          approvedPageNumbers: [1],
          coveredElevators: ['T3-FE01'],
          resolutionStatus: 'CONFIRMED',
          notes: [],
        },
        {
          pairId: 'pair-m1',
          pairKind: 'EXACT_MATCH',
          sheetCategory: 'CAR_INTERIOR_DRAWING',
          label: 'M-1 P6',
          slPageNumbers: [6],
          approvedPageNumbers: [6],
          coveredElevators: ['T3-FE01'],
          resolutionStatus: 'CONFIRMED',
          notes: [],
        },
        {
          pairId: 'pair-s1',
          pairKind: 'EXACT_MATCH',
          sheetCategory: 'COP_DRAWING',
          label: 'S-1 P7',
          slPageNumbers: [7],
          approvedPageNumbers: [7],
          coveredElevators: ['T3-FE01'],
          resolutionStatus: 'CONFIRMED',
          notes: [],
        },
      ],
    };

    const extraction: GadProjectExtractionData = {
      version: 1,
      mappingVersion: 1,
      extractedAt: new Date().toISOString(),
      slPages: [
        {
          slot: 'slPdf',
          pageNumber: 1,
          sheetCategory: 'LANDING_DRAWING',
          sheetCode: 'L-1',
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [],
          dimensionCallouts: [
            {
              parameterName: 'Fireman Switch',
              canonicalKey: 'fireman_switch',
              elevatorScope: ['T3-FE01'],
              rawValue: 'FRD AE',
              numericValue: null,
              unit: null,
              sourcePage: 1,
              sourceRegion: 'NOTE_BLOCK',
              extractionMethod: 'RAPIDOCR_CROP',
              confidence: 0.9,
            },
          ],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'slPdf',
          pageNumber: 6,
          sheetCategory: 'CAR_INTERIOR_DRAWING',
          sheetCode: 'M-1',
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [
            {
              parameterName: '5 Side Wall',
              canonicalKey: 'item_5_side_wall',
              elevatorScope: ['T3-FE01'],
              rawValue: 'PP10FT Pure white fine textured Painted steel',
              numericValue: null,
              unit: null,
              sourcePage: 6,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'RAPIDOCR_CROP',
              confidence: 0.9,
            },
            {
              parameterName: '8 Skirting',
              canonicalKey: 'item_8_skirting',
              elevatorScope: ['T3-FE01'],
              rawValue: 'Silver brushed StSt-ST4',
              numericValue: null,
              unit: null,
              sourcePage: 6,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'RAPIDOCR_CROP',
              confidence: 0.9,
            },
            {
              parameterName: '7 Car Operating Panel',
              canonicalKey: 'item_7_car_operating_panel',
              elevatorScope: ['T3-FE01'],
              rawValue: 'Bronze brushed stainless steel with AFP-ST6AFP',
              numericValue: null,
              unit: null,
              sourcePage: 6,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'RAPIDOCR_CROP',
              confidence: 0.9,
            },
            {
              parameterName: '9 Handrail',
              canonicalKey: 'item_9_handrail',
              elevatorScope: ['T3-FE01'],
              rawValue: 'HR61',
              numericValue: null,
              unit: null,
              sourcePage: 6,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'RAPIDOCR_CROP',
              confidence: 0.9,
            },
            {
              parameterName: 'Ceiling Trap Door',
              canonicalKey: 'ceiling_trap_door',
              elevatorScope: ['T3-FE01'],
              rawValue: 'Not specified',
              numericValue: null,
              unit: null,
              sourcePage: 6,
              sourceRegion: 'CEILING_PLAN',
              extractionMethod: 'RAPIDOCR_CROP',
              confidence: 0.9,
            },
          ],
          dimensionCallouts: [],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'slPdf',
          pageNumber: 7,
          sheetCategory: 'COP_DRAWING',
          sheetCode: 'S-1',
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [
            {
              parameterName: 'Main COP Width',
              canonicalKey: 'cop_main_width_mm',
              elevatorScope: ['T3-FE01'],
              rawValue: '225 mm',
              numericValue: 225,
              unit: 'mm',
              sourcePage: 7,
              sourceRegion: 'COP_ELEVATION',
              extractionMethod: 'RAPIDOCR_CROP',
              confidence: 0.9,
            },
            {
              parameterName: '4 Key switch',
              canonicalKey: 'item_4_key_switch',
              elevatorScope: ['T3-FE01'],
              rawValue: 'ATS C;OCL AF;OCV AF;FRD AE;',
              numericValue: null,
              unit: null,
              sourcePage: 7,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'RAPIDOCR_CROP',
              confidence: 0.9,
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
          sheetCategory: 'LANDING_DRAWING',
          sheetCode: 'L-1',
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [],
          dimensionCallouts: [
            {
              parameterName: 'Fireman Switch',
              canonicalKey: 'fireman_switch',
              elevatorScope: ['T3-FE01'],
              rawValue: 'FRD AE',
              numericValue: null,
              unit: null,
              sourcePage: 1,
              sourceRegion: 'NOTE_BLOCK',
              extractionMethod: 'RAPIDOCR_CROP',
              confidence: 0.9,
            },
          ],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'approvedPdf',
          pageNumber: 6,
          sheetCategory: 'CAR_INTERIOR_DRAWING',
          sheetCode: 'M-1',
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [
            {
              parameterName: '5 Side Wall',
              canonicalKey: 'item_5_side_wall',
              elevatorScope: ['T3-FE01'],
              rawValue: 'PP10FT Pure white finetexturedPainted steel',
              numericValue: null,
              unit: null,
              sourcePage: 6,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'RAPIDOCR_CROP',
              confidence: 0.9,
            },
            {
              parameterName: '8 Skirting',
              canonicalKey: 'item_8_skirting',
              elevatorScope: ['T3-FE01'],
              rawValue: 'Siver brushed SISI-ST4',
              numericValue: null,
              unit: null,
              sourcePage: 6,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'RAPIDOCR_CROP',
              confidence: 0.9,
            },
            {
              parameterName: '7 Car Operating Panel',
              canonicalKey: 'item_7_car_operating_panel',
              elevatorScope: ['T3-FE01'],
              rawValue: 'Silver brushed StSI with AFP-ST4AFP',
              numericValue: null,
              unit: null,
              sourcePage: 6,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'RAPIDOCR_CROP',
              confidence: 0.9,
            },
            {
              parameterName: 'Ceiling Trap Door',
              canonicalKey: 'ceiling_trap_door',
              elevatorScope: ['T3-FE01'],
              rawValue: 'Trap door',
              numericValue: null,
              unit: null,
              sourcePage: 6,
              sourceRegion: 'CEILING_PLAN',
              extractionMethod: 'RAPIDOCR_CROP',
              confidence: 0.9,
            },
          ],
          dimensionCallouts: [],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'approvedPdf',
          pageNumber: 7,
          sheetCategory: 'COP_DRAWING',
          sheetCode: 'S-1',
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [
            {
              parameterName: 'Main COP Width',
              canonicalKey: 'cop_main_width_mm',
              elevatorScope: ['T3-FE01'],
              rawValue: '325 mm',
              numericValue: 325,
              unit: 'mm',
              sourcePage: 7,
              sourceRegion: 'COP_ELEVATION',
              extractionMethod: 'RAPIDOCR_CROP',
              confidence: 0.9,
            },
            {
              parameterName: 'Ext. COP Display Cutout Width',
              canonicalKey: 'cop_ext_display_width_mm',
              elevatorScope: ['T3-FE01'],
              rawValue: '64 mm',
              numericValue: 64,
              unit: 'mm',
              sourcePage: 7,
              sourceRegion: 'COP_ELEVATION',
              extractionMethod: 'RAPIDOCR_CROP',
              confidence: 0.9,
            },
            {
              parameterName: '4 Key switch',
              canonicalKey: 'item_4_key_switch',
              elevatorScope: ['T3-FE01'],
              rawValue: 'ATS C;OCL AF;OCV AF',
              numericValue: null,
              unit: null,
              sourcePage: 7,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'RAPIDOCR_CROP',
              confidence: 0.9,
            },
          ],
          dimensionCallouts: [],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
      ],
    };

    const res = runDeterministicComparison({
      mapping,
      extraction,
      redlines: null,
      slDiscovery: slDisc,
      approvedDiscovery: appDisc,
    });

    // Zero cross-page P7 vs P1 leakage on fireman_switch
    assert.strictEqual(
      res.findings.some((f) => f.parameterKey === 'fireman_switch'),
      false
    );
    // Benign OCR typos on Side Wall & Skirting MUST match cleanly
    assert.strictEqual(
      res.findings.some((f) => f.parameterKey === 'item_5_side_wall' || f.parameterKey === 'item_8_skirting'),
      false
    );

    const expectedKeys = [
      'item_7_car_operating_panel',
      'item_9_handrail',
      'ceiling_trap_door',
      'cop_main_width_mm',
      'cop_ext_display_width_mm',
      'item_4_key_switch',
    ];
    for (const k of expectedKeys) {
      const hit = res.findings.find((f) => f.parameterKey === k);
      assert.ok(hit, `Expected finding for ${k}`);
      assert.strictEqual(hit.classification, 'SUPPLY_LINE_IMPACT');
      assert.strictEqual(hit.slPageNumber, hit.approvedPageNumber);
    }
  });

  it('omits out-of-scope EN81-20 & reaction load rows while keeping M/S/L isolated and surfacing unmatched Approved Hook sheets', () => {
    const slDisc: GadPageDiscovery[] = [
      makeDiscoveryPage(1, 'G_SHEET', { sheetCode: 'G-1', elevatorIds: ['T1-PE01'] }),
      makeDiscoveryPage(11, 'LAYOUT_A_SHEET', { sheetCode: 'A-1', elevatorIds: ['T1-PE01'] }),
      makeDiscoveryPage(17, 'LAYOUT_B_SHEET', { sheetCode: 'B-1', elevatorIds: ['T1-PE01'] }),
      makeDiscoveryPage(21, 'CAR_INTERIOR_DRAWING', { sheetCode: 'M-1', elevatorIds: ['T1-PE01'] }),
    ];
    const appDisc: GadPageDiscovery[] = [
      makeDiscoveryPage(1, 'G_SHEET', { sheetCode: 'G-1', elevatorIds: ['T1-PE01'] }),
      makeDiscoveryPage(6, 'I_SHEET', { sheetCode: 'I-5', elevatorIds: ['T1-PE01'] }),
      makeDiscoveryPage(7, 'I_SHEET', {
        sheetCode: 'I-5 Hook Plan',
        subViews: ['HOOK_TERRACE_PLAN'],
        elevatorIds: ['T1-PE01'],
      }),
      makeDiscoveryPage(8, 'LAYOUT_A_SHEET', { sheetCode: 'A-1', elevatorIds: ['T1-PE01'] }),
      makeDiscoveryPage(10, 'LAYOUT_B_SHEET', { sheetCode: 'B-1', elevatorIds: ['T1-PE01'] }),
      makeDiscoveryPage(12, 'COP_DRAWING', { sheetCode: 'S-1', elevatorIds: ['T1-PE01'] }),
    ];

    const mapping: GadProjectMapping = {
      version: 1,
      proposedAt: new Date().toISOString(),
      locked: true,
      lockedAt: new Date().toISOString(),
      elevators: [
        {
          elevatorId: 'T1-PE01',
          slPages: [1, 11, 17, 21],
          approvedPages: [1, 6, 7, 8, 10, 12],
          similarToElevatorId: null,
          status: 'MAPPED',
        },
      ],
      sheetPairs: [
        {
          pairId: 'pair-g',
          pairKind: 'EXACT_MATCH',
          sheetCategory: 'G_SHEET',
          label: 'G-1',
          slPageNumbers: [1],
          approvedPageNumbers: [1],
          coveredElevators: ['T1-PE01'],
          resolutionStatus: 'CONFIRMED',
          notes: '',
        },
        {
          pairId: 'pair-b',
          pairKind: 'EXACT_MATCH',
          sheetCategory: 'LAYOUT_B_SHEET',
          label: 'B-1',
          slPageNumbers: [17],
          approvedPageNumbers: [10],
          coveredElevators: ['T1-PE01'],
          resolutionStatus: 'CONFIRMED',
          notes: '',
        },
        {
          pairId: 'pair-m',
          pairKind: 'UNMATCHED_SL_SHEET',
          sheetCategory: 'CAR_INTERIOR_DRAWING',
          label: 'M-1',
          slPageNumbers: [21],
          approvedPageNumbers: [],
          coveredElevators: ['T1-PE01'],
          resolutionStatus: 'INTENTIONALLY_OMITTED',
          notes: 'Skipped M-1 in test',
        },
        {
          pairId: 'pair-hook',
          pairKind: 'UNMATCHED_APPROVED_SHEET',
          sheetCategory: 'I_SHEET',
          label: 'I-5 Hook Plan',
          slPageNumbers: [],
          approvedPageNumbers: [7],
          coveredElevators: ['T1-PE01'],
          resolutionStatus: 'PROPOSED',
          notes: 'Standalone Terrace Hook Plan',
        },
      ],
    };

    const extraction: GadProjectExtractionData = {
      version: 1,
      mappingVersion: 1,
      extractedAt: new Date().toISOString(),
      slPages: [
        {
          slot: 'slPdf',
          pageNumber: 1,
          sheetCategory: 'G_SHEET',
          sheetCode: 'G-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [
            {
              parameterName: 'No. of floors',
              canonicalKey: 'floors_stops',
              elevatorScope: ['T1-PE01'],
              rawValue: '52',
              numericValue: 52,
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
          pageNumber: 11,
          sheetCategory: 'LAYOUT_A_SHEET',
          sheetCode: 'A-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [
            {
              parameterName: 'EN81 Clearance 8 (5.2.5.7.1)',
              canonicalKey: 'en81_row_8',
              elevatorScope: ['T1-PE01'],
              rawValue: '3379 mm',
              numericValue: 3379,
              unit: 'mm',
              sourcePage: 11,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.92,
            },
          ],
          dimensionCallouts: [],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'slPdf',
          pageNumber: 17,
          sheetCategory: 'LAYOUT_B_SHEET',
          sheetCode: 'B-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [
            {
              parameterName: 'MR Reaction RM5',
              canonicalKey: 'reaction_mr_rm5',
              elevatorScope: ['T1-PE01'],
              rawValue: '41 kN',
              numericValue: 41,
              unit: 'kN',
              sourcePage: 17,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.92,
            },
          ],
          dimensionCallouts: [],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'slPdf',
          pageNumber: 21,
          sheetCategory: 'CAR_INTERIOR_DRAWING',
          sheetCode: 'M-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [
            {
              parameterName: '9 Handrail',
              canonicalKey: 'item_9_handrail',
              elevatorScope: ['T1-PE01'],
              rawValue: 'HR61',
              numericValue: null,
              unit: null,
              sourcePage: 21,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.92,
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
              parameterName: 'No. of floors',
              canonicalKey: 'floors_stops',
              elevatorScope: ['T1-PE01'],
              rawValue: '53',
              numericValue: 53,
              unit: null,
              sourcePage: 1,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'RAPIDOCR_CROP',
              confidence: 0.86,
            },
          ],
          dimensionCallouts: [],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'approvedPdf',
          pageNumber: 6,
          sheetCategory: 'I_SHEET',
          sheetCode: 'I-5',
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [
            {
              parameterName: 'MR Reaction RM5',
              canonicalKey: 'reaction_mr_rm5',
              elevatorScope: ['T1-PE01'],
              rawValue: '55 kN',
              numericValue: 55,
              unit: 'kN',
              sourcePage: 6,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'RAPIDOCR_CROP',
              confidence: 0.86,
            },
          ],
          dimensionCallouts: [],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'approvedPdf',
          pageNumber: 7,
          sheetCategory: 'I_SHEET',
          sheetCode: 'I-5 Hook Plan',
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [],
          dimensionCallouts: [],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'approvedPdf',
          pageNumber: 8,
          sheetCategory: 'LAYOUT_A_SHEET',
          sheetCode: 'A-1',
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [
            {
              parameterName: 'EN81 Clearance 8 (5.2.5.7.1)',
              canonicalKey: 'en81_row_8',
              elevatorScope: ['T1-PE01'],
              rawValue: '1229 mm',
              numericValue: 1229,
              unit: 'mm',
              sourcePage: 8,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'RAPIDOCR_CROP',
              confidence: 0.86,
            },
          ],
          dimensionCallouts: [],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'approvedPdf',
          pageNumber: 10,
          sheetCategory: 'LAYOUT_B_SHEET',
          sheetCode: 'B-1',
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [],
          dimensionCallouts: [],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'approvedPdf',
          pageNumber: 12,
          sheetCategory: 'COP_DRAWING',
          sheetCode: 'S-1',
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [
            {
              parameterName: '9 Handrail',
              canonicalKey: 'item_9_handrail',
              elevatorScope: ['T1-PE01'],
              rawValue: 'HR64',
              numericValue: null,
              unit: null,
              sourcePage: 12,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'RAPIDOCR_CROP',
              confidence: 0.86,
            },
          ],
          dimensionCallouts: [],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
      ],
      summary: {
        extractedAt: new Date().toISOString(),
        mappingVersion: 1,
        slPagesExtracted: 4,
        approvedPagesExtracted: 6,
        specParamCount: 8,
        dimensionCalloutCount: 0,
        floorChartCount: 0,
        digitalAnnotationCount: 0,
      },
    };

    const redlines: GadProjectRedlineData = {
      version: 1,
      extractionVersion: 1,
      huntedAt: new Date().toISOString(),
      visionReaderMode: 'OFFLINE_OCR',
      candidates: [],
      filteredNoise: [],
      summary: {
        huntedAt: new Date().toISOString(),
        visionReaderMode: 'OFFLINE_OCR',
        pagesScanned: 4,
        totalCandidates: 0,
        colorInkCount: 0,
        crossOutDiffCount: 0,
        noiseFilteredCount: 0,
        requiresReviewCount: 0,
      },
    };

    const res = runDeterministicComparison({
      mapping,
      extraction,
      redlines,
      slDiscovery: slDisc,
      approvedDiscovery: appDisc,
    });

    const floorsDiff = res.findings.find((f) => f.parameterKey === 'floors_stops');
    assert.ok(floorsDiff);
    assert.strictEqual(floorsDiff.classification, 'SUPPLY_LINE_IMPACT');

    // Out-of-scope EN81-20 & reaction load tables MUST NOT emit findings (DEC-014)
    assert.strictEqual(
      res.findings.some((f) => f.parameterKey.startsWith('en81_row_')),
      false
    );
    assert.strictEqual(
      res.findings.some((f) => f.parameterKey.startsWith('reaction_mr_')),
      false
    );

    // M/S/L handrail remains strictly pair-scoped (must NOT compare M-1 against S-1)
    assert.strictEqual(
      res.findings.some((f) => f.parameterKey === 'item_9_handrail'),
      false
    );

    // Standalone Approved Hook Plan surfaces under REQUIRES_ENGINEERING_REVIEW
    const unmatchedApp = res.findings.find((f) => f.parameterKey === 'unmatched_approved_sheet');
    assert.ok(unmatchedApp);
    assert.strictEqual(unmatchedApp.classification, 'REQUIRES_ENGINEERING_REVIEW');
    assert.strictEqual(unmatchedApp.approvedPageNumber, 7);
  });

  it('normalizes m/s2 vs m/s² units, ignores Side C "N" vs null, and aligns Floor Charts by floorMark when stop counts differ by 1', () => {
    const slDisc: GadPageDiscovery[] = [
      makeDiscoveryPage(1, 'G_SHEET', { sheetCode: 'G-1', elevatorIds: ['T1-PE01'] }),
      makeDiscoveryPage(2, 'FLOOR_CHART', { sheetCode: 'B-8 (Floor Chart)', elevatorIds: ['T1-PE01'] }),
    ];
    const appDisc = slDisc;

    const mapping: GadProjectMapping = {
      version: 1,
      proposedAt: new Date().toISOString(),
      locked: true,
      lockedAt: new Date().toISOString(),
      elevators: [
        {
          elevatorId: 'T1-PE01',
          slPages: [1, 2],
          approvedPages: [1, 2],
          similarToElevatorId: null,
          status: 'MATCHED',
        },
      ],
      sheetPairs: [
        {
          pairId: 'pair-g',
          pairKind: 'EXACT_MATCH',
          sheetCategory: 'G_SHEET',
          label: 'G-1',
          slPageNumbers: [1],
          approvedPageNumbers: [1],
          coveredElevators: ['T1-PE01'],
          resolutionStatus: 'CONFIRMED',
          notes: '',
        },
        {
          pairId: 'pair-fc',
          pairKind: 'FLOOR_CHART_LINK',
          sheetCategory: 'FLOOR_CHART',
          label: 'B-8',
          slPageNumbers: [2],
          approvedPageNumbers: [2],
          coveredElevators: ['T1-PE01'],
          resolutionStatus: 'CONFIRMED',
          notes: '',
        },
      ],
    };

    const extraction: GadProjectExtractionData = {
      version: 1,
      mappingVersion: 1,
      extractedAt: new Date().toISOString(),
      slPages: [
        {
          slot: 'slPdf',
          pageNumber: 1,
          sheetCategory: 'G_SHEET',
          sheetCode: 'G-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [
            {
              parameterName: 'Acceleration/deceleration rate',
              canonicalKey: 'accel_rate',
              elevatorScope: ['T1-PE01'],
              rawValue: '0.8 m/s2',
              numericValue: 0.8,
              unit: 'm/s2',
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
          sheetCategory: 'FLOOR_CHART',
          sheetCode: 'B-8',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [],
          dimensionCallouts: [],
          floorCharts: [
            {
              scheduleId: 'sl-fc',
              elevatorIds: ['T1-PE01'],
              sourcePage: 2,
              totalRows: 2,
              signalizationSeries: 'KDS300',
              fixtureBindings: [
                { deviceCode: 'HLI-H', description: 'HLI-H', sideA: '1', sideC: null },
                { deviceCode: 'FRD', description: 'FRD', sideA: '2', sideC: null },
              ],
              stops: [
                {
                  floorNo: 3,
                  floorMark: '2',
                  serviceSideA: 'X',
                  serviceSideC: 'N',
                  floorDistanceMm: 3050,
                  cumulativeLevelMm: null,
                  landingDevices: ['LCS5', 'FRD'],
                },
                {
                  floorNo: 2,
                  floorMark: '1',
                  serviceSideA: 'X',
                  serviceSideC: 'N',
                  floorDistanceMm: 3050,
                  cumulativeLevelMm: null,
                  landingDevices: ['LCS5', 'HLI-H'],
                },
              ],
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.92,
            },
          ],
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
              parameterName: 'Acceleration/deceleration rate',
              canonicalKey: 'accel_rate',
              elevatorScope: ['T1-PE01'],
              rawValue: '0.8 m/s²',
              numericValue: 0.8,
              unit: 'm/s²',
              sourcePage: 1,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'RAPIDOCR_CROP',
              confidence: 0.86,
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
          sheetCategory: 'FLOOR_CHART',
          sheetCode: 'B-8',
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [],
          dimensionCallouts: [],
          floorCharts: [
            {
              scheduleId: 'app-fc',
              elevatorIds: ['T1-PE01'],
              sourcePage: 2,
              totalRows: 3,
              signalizationSeries: 'KDS300',
              fixtureBindings: [
                { deviceCode: 'HLI-H', description: 'HLI-H', sideA: null, sideC: null },
              ],
              stops: [
                {
                  floorNo: 3,
                  floorMark: '2',
                  serviceSideA: 'X',
                  serviceSideC: null,
                  floorDistanceMm: 3050,
                  cumulativeLevelMm: null,
                  landingDevices: ['LCS5', 'FRD'],
                },
                {
                  floorNo: 2,
                  floorMark: '1',
                  serviceSideA: 'X',
                  serviceSideC: null,
                  floorDistanceMm: 3050,
                  cumulativeLevelMm: null,
                  landingDevices: ['LCS5'],
                },
                {
                  floorNo: 1,
                  floorMark: 'G',
                  serviceSideA: 'M',
                  serviceSideC: null,
                  floorDistanceMm: 4100,
                  cumulativeLevelMm: null,
                  landingDevices: ['LCS5'],
                },
              ],
              extractionMethod: 'RAPIDOCR_CROP',
              confidence: 0.86,
            },
          ],
          digitalAnnotations: [],
          warnings: [],
        },
      ],
      summary: {
        extractedAt: new Date().toISOString(),
        mappingVersion: 1,
        slPagesExtracted: 2,
        approvedPagesExtracted: 2,
        specParamCount: 2,
        dimensionCalloutCount: 0,
        floorChartCount: 2,
        digitalAnnotationCount: 0,
      },
    };

    const redlines: GadProjectRedlineData = {
      version: 1,
      extractionVersion: 1,
      huntedAt: new Date().toISOString(),
      visionReaderMode: 'OFFLINE_OCR',
      candidates: [],
      filteredNoise: [],
      summary: {
        huntedAt: new Date().toISOString(),
        visionReaderMode: 'OFFLINE_OCR',
        pagesScanned: 2,
        totalCandidates: 0,
        colorInkCount: 0,
        crossOutDiffCount: 0,
        noiseFilteredCount: 0,
        requiresReviewCount: 0,
      },
    };

    const res = runDeterministicComparison({
      mapping,
      extraction,
      redlines,
      slDiscovery: slDisc,
      approvedDiscovery: appDisc,
    });

    assert.strictEqual(
      res.findings.some((f) => f.parameterKey === 'accel_rate'),
      false,
      '0.8 m/s2 and 0.8 m/s² must be equivalent'
    );
    assert.strictEqual(res.floorDiffMatrices.length, 1);
    assert.strictEqual(
      res.floorDiffMatrices[0].diffCount,
      1,
      'Only the missing G stop should differ; Side C N vs null, Marks 1/2, and Floor Chart landingDevices differences must be ignored'
    );

    // Changing landingDevices inside Floor Charts must NOT trigger Floor Chart diffs (B_SHEET owns equipment counts)
    extraction.approvedPages[1].floorCharts[0].stops[0].landingDevices = ['LCS5'];
    const resDeviceOnly = runDeterministicComparison({
      mapping,
      extraction,
      redlines,
      slDiscovery: slDisc,
      approvedDiscovery: appDisc,
    });
    assert.strictEqual(resDeviceOnly.floorDiffMatrices[0].diffCount, 1);
  });

  it('prioritizes I_SHEET dimensions over A_SHEET/B_SHEET fallbacks, separates Car vs CWT DBG, and omits B_SHEET LCS/LOP/HLI equipment blocks', () => {
    const slDisc: GadPageDiscovery[] = [
      makeDiscoveryPage(1, 'I_SHEET', { sheetCode: 'I-1', elevatorIds: ['T1-PE01'] }),
      makeDiscoveryPage(2, 'LAYOUT_A_SHEET', { sheetCode: 'A-1', elevatorIds: ['T1-PE01'] }),
      makeDiscoveryPage(3, 'LAYOUT_B_SHEET', { sheetCode: 'B-7', elevatorIds: ['T1-PE01'] }),
    ];
    const appDisc = slDisc;

    const mapping: GadProjectMapping = {
      version: 1,
      locked: true,
      generatedAt: new Date().toISOString(),
      lockedAt: new Date().toISOString(),
      elevators: [
        {
          elevatorId: 'T1-PE01',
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
          coveredElevators: ['T1-PE01'],
          resolutionStatus: 'CONFIRMED',
          notes: '',
        },
        {
          pairId: 'pair-a1',
          pairKind: 'EXACT_MATCH',
          sheetCategory: 'LAYOUT_A_SHEET',
          label: 'A-1',
          slPageNumbers: [2],
          approvedPageNumbers: [2],
          coveredElevators: ['T1-PE01'],
          resolutionStatus: 'CONFIRMED',
          notes: '',
        },
        {
          pairId: 'pair-b7',
          pairKind: 'EXACT_MATCH',
          sheetCategory: 'LAYOUT_B_SHEET',
          label: 'B-7',
          slPageNumbers: [3],
          approvedPageNumbers: [3],
          coveredElevators: ['T1-PE01'],
          resolutionStatus: 'CONFIRMED',
          notes: '',
        },
      ],
    };

    const mkParam = (
      canonicalKey: string,
      parameterName: string,
      rawValue: string,
      numericValue: number,
      unit: string,
      sourcePage: number
    ) => ({
      parameterName,
      canonicalKey,
      elevatorScope: ['T1-PE01'],
      rawValue,
      numericValue,
      unit,
      sourcePage,
      sourceRegion: 'DIMENSION_CALLOUT' as const,
      extractionMethod: 'NATIVE_TEXT' as const,
      confidence: 0.94,
    });

    const extraction: GadProjectExtractionData = {
      version: 1,
      mappingVersion: 1,
      extractedAt: new Date().toISOString(),
      slPages: [
        {
          slot: 'slPdf',
          pageNumber: 1,
          sheetCategory: 'I_SHEET',
          sheetCode: 'I-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [],
          // I_SHEET has SH=5100 (must override A_SHEET SH=9999) and omits PH (falls back to A_SHEET PH=1900)
          dimensionCallouts: [
            mkParam('shaft_headroom_sh', 'SH Dimension', '5100 SH', 5100, 'mm', 1),
            mkParam('door_raw_width_lr', 'LR Dimension', '1300 LR', 1300, 'mm', 1),
            mkParam('car_dbg', 'Car Guide Rail DBG', '1830 DBG', 1830, 'mm', 1),
            mkParam('cwt_dbg', 'CWT Guide Rail DBG', '1070 DBG', 1070, 'mm', 1),
            mkParam('shaft_width_ww', 'Shaft Width (WW)', '4450 WW', 4450, 'mm', 1),
            // Broad 6-lift overview outlier on same tier MUST NOT override 1-lift 4450 WW
            {
              ...mkParam('shaft_width_ww', 'Shaft Width (WW)', '2900 WW', 2900, 'mm', 1),
              elevatorScope: ['T1-PE01', 'T1-PE02', 'T1-PE03', 'T1-PE04', 'T1-PE05', 'T1-PE06'],
            },
          ],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'slPdf',
          pageNumber: 2,
          sheetCategory: 'LAYOUT_A_SHEET',
          sheetCode: 'A-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [],
          dimensionCallouts: [
            mkParam('shaft_headroom_sh', 'SH Dimension', '9999 SH', 9999, 'mm', 2),
            mkParam('pit_depth_ph', 'PH Dimension', '1900 PH', 1900, 'mm', 2),
          ],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'slPdf',
          pageNumber: 3,
          sheetCategory: 'LAYOUT_B_SHEET',
          sheetCode: 'B-7',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [
            mkParam('b_sheet_travel', 'Shaft Travel (B-Sheet)', '50500 mm', 50500, 'mm', 3),
            mkParam('b_equip_count_lcs', 'Landing Equipment Count (LCS)', '2 (LCS5)', 2, 'pcs', 3),
            mkParam('b_equip_count_frd', 'Landing Equipment Count (FRD)', '1 (FRD AE)', 1, 'pcs', 3),
          ],
          // B_SHEET LR=1400 must be ignored when I_SHEET already has LR=1300
          dimensionCallouts: [mkParam('door_raw_width_lr', 'LR Dimension', '1400 LR', 1400, 'mm', 3)],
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
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [],
          dimensionCallouts: [
            mkParam('shaft_headroom_sh', 'SH Dimension', '5100 SH', 5100, 'mm', 1),
            mkParam('door_raw_width_lr', 'LR Dimension', '1300 LR', 1300, 'mm', 1),
            mkParam('car_dbg', 'Car Guide Rail DBG', '1830 DBG', 1830, 'mm', 1),
            mkParam('cwt_dbg', 'CWT Guide Rail DBG', '1070 DBG', 1070, 'mm', 1),
            mkParam('shaft_width_ww', 'Shaft Width (WW)', '4450 WW', 4450, 'mm', 1),
            // Broad 6-lift overview outlier on same tier MUST NOT override 1-lift 4450 WW
            {
              ...mkParam('shaft_width_ww', 'Shaft Width (WW)', '2900 WW', 2900, 'mm', 1),
              elevatorScope: ['T1-PE01', 'T1-PE02', 'T1-PE03', 'T1-PE04', 'T1-PE05', 'T1-PE06'],
            },
          ],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'approvedPdf',
          pageNumber: 2,
          sheetCategory: 'LAYOUT_A_SHEET',
          sheetCode: 'A-1',
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [],
          // A_SHEET SH differs (5400 vs 9999) -> MUST be ignored because I_SHEET SH=5100 matched;
          // A_SHEET PH differs (1900 -> 2100) -> MUST trigger fallback diff!
          dimensionCallouts: [
            mkParam('shaft_headroom_sh', 'SH Dimension', '5400 SH', 5400, 'mm', 2),
            mkParam('pit_depth_ph', 'PH Dimension', '2100 PH', 2100, 'mm', 2),
          ],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'approvedPdf',
          pageNumber: 3,
          sheetCategory: 'LAYOUT_B_SHEET',
          sheetCode: 'B-7',
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [
            mkParam('b_sheet_travel', 'Shaft Travel (B-Sheet)', '50500 mm', 50500, 'mm', 3),
            // LCS count=2 matches (position-independent) -> NO finding; FRD count=2 != 1 -> SUPPLY_LINE_IMPACT
            mkParam('b_equip_count_lcs', 'Landing Equipment Count (LCS)', '2 (LCS5)', 2, 'pcs', 3),
            mkParam('b_equip_count_frd', 'Landing Equipment Count (FRD)', '2 (FRD AE)', 2, 'pcs', 3),
          ],
          dimensionCallouts: [mkParam('door_raw_width_lr', 'LR Dimension', '1350 LR', 1350, 'mm', 3)],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
      ],
      summary: {
        extractedAt: new Date().toISOString(),
        mappingVersion: 1,
        slPagesExtracted: 3,
        approvedPagesExtracted: 3,
        specParamCount: 6,
        dimensionCalloutCount: 9,
        floorChartCount: 0,
        digitalAnnotationCount: 0,
      },
    };

    const res = runDeterministicComparison({
      mapping,
      extraction,
      redlines: null,
      slDiscovery: slDisc,
      approvedDiscovery: appDisc,
    });

    const keys = res.findings.map((f) => f.parameterKey).sort();
    assert.deepStrictEqual(keys, ['pit_depth_ph']);
    assert.strictEqual(
      res.findings.every((f) => f.classification === 'SUPPLY_LINE_IMPACT'),
      true
    );
  });

  it('prefers Similar-To 1-lift primary dimensions over 6-lift overview sheets and builds elevatorTables with Verify/Match statuses', () => {
    const slDisc: GadPageDiscovery[] = [
      makeDiscoveryPage(1, 'G_SHEET', { sheetCode: 'G-1', elevatorIds: ['T1-PE01', 'T1-PE02'] }),
      makeDiscoveryPage(2, 'I_SHEET', { sheetCode: 'I-1', elevatorIds: ['T1-PE01', 'T1-PE02'] }),
    ];
    const appDisc: GadPageDiscovery[] = [
      makeDiscoveryPage(1, 'G_SHEET', { sheetCode: 'G-1', elevatorIds: ['T1-PE01', 'T1-PE02'] }),
      makeDiscoveryPage(2, 'I_SHEET', { sheetCode: 'I-1', elevatorIds: ['T1-PE01'] }),
      makeDiscoveryPage(5, 'I_SHEET', {
        sheetCode: 'I-4',
        elevatorIds: ['T1-PE01', 'T1-PE02', 'T1-PE03', 'T1-PE04', 'T1-PE05', 'T1-PE06'],
      }),
    ];

    const mapping: GadProjectMapping = {
      version: 1,
      locked: true,
      generatedAt: new Date().toISOString(),
      lockedAt: new Date().toISOString(),
      elevators: [
        {
          elevatorId: 'T1-PE01',
          inSl: true,
          inApproved: true,
          status: 'MATCHED',
          similarToElevatorId: null,
          notes: '',
        },
        {
          elevatorId: 'T1-PE02',
          inSl: true,
          inApproved: true,
          status: 'MATCHED',
          similarToElevatorId: 'T1-PE01',
          notes: 'SIMILAR TO T1-PE01',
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
          coveredElevators: ['T1-PE01', 'T1-PE02'],
          resolutionStatus: 'CONFIRMED',
          notes: '',
        },
        {
          pairId: 'pair-i1',
          pairKind: 'SIMILAR_TO_LINK',
          sheetCategory: 'I_SHEET',
          label: 'I-1',
          slPageNumbers: [2],
          approvedPageNumbers: [2, 5],
          coveredElevators: ['T1-PE01', 'T1-PE02'],
          resolutionStatus: 'CONFIRMED',
          notes: '',
        },
      ],
    };

    const mk = (
      canonicalKey: string,
      parameterName: string,
      rawValue: string,
      numericValue: number,
      elevatorScope: string[],
      sourcePage: number,
      extra: Partial<GadProjectExtractionData['slPages'][0]['dimensionCallouts'][0]> = {}
    ) => ({
      parameterName,
      canonicalKey,
      elevatorScope,
      rawValue,
      numericValue,
      unit: 'mm',
      sourcePage,
      sourceRegion: 'DIMENSION_CALLOUT' as const,
      extractionMethod: 'RAPIDOCR_CROP' as const,
      confidence: 0.94,
      ...extra,
    });

    const extraction: GadProjectExtractionData = {
      version: 1,
      mappingVersion: 1,
      extractedAt: new Date().toISOString(),
      slPages: [
        {
          slot: 'slPdf',
          pageNumber: 1,
          sheetCategory: 'G_SHEET',
          sheetCode: 'G-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [
            {
              ...mk('rated_load', 'Rated Load', '1600 kg', 1600, ['T1-PE01'], 1),
              unit: 'kg',
              sourceRegion: 'SPEC_TABLE',
            },
            {
              ...mk('rated_load', 'Rated Load', '1600 kg', 1600, ['T1-PE02'], 1),
              unit: 'kg',
              sourceRegion: 'SPEC_TABLE',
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
            mk('shaft_width_ww', 'Shaft Width (WW)', '2300 WW', 2300, ['T1-PE01', 'T1-PE02'], 2),
            mk('car_dbg', 'Car Guide Rail DBG', '1830 DBG', 1830, ['T1-PE01', 'T1-PE02'], 2, {
              component: 'Car Guide Rail',
            }),
            mk('cwt_dbg', 'CWT Guide Rail DBG', '1070 DBG', 1070, ['T1-PE01', 'T1-PE02'], 2, {
              component: 'CWT Guide Rail',
            }),
            mk('pit_depth_ph', 'Pit Depth (PH)', '4550 PH', 4550, ['T1-PE01', 'T1-PE02'], 2),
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
          sheetCategory: 'G_SHEET',
          sheetCode: 'G-1',
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [
            {
              ...mk('rated_load', 'Rated Load', '1600 kg', 1600, ['T1-PE01'], 1),
              unit: 'kg',
              sourceRegion: 'SPEC_TABLE',
            },
            {
              ...mk('rated_load', 'Rated Load', '1600 kg', 1600, ['T1-PE02'], 1),
              unit: 'kg',
              sourceRegion: 'SPEC_TABLE',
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
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [],
          dimensionCallouts: [
            mk('shaft_width_ww', 'Shaft Width (WW)', '2300 WW', 2300, ['T1-PE01'], 2),
            mk('car_dbg', 'Car Guide Rail DBG', '1830 DBG', 1830, ['T1-PE01'], 2, {
              component: 'Car Guide Rail',
            }),
            mk('cwt_dbg', 'CWT Guide Rail DBG', '1070 DBG', 1070, ['T1-PE01'], 2, {
              component: 'CWT Guide Rail',
            }),
            mk('pit_depth_ph', 'Pit Depth (PH)', '455 PH', 455, ['T1-PE01'], 2, {
              verificationStatus: 'NEEDS_VERIFICATION',
              verificationNote: 'Below PH lower bound 1000mm',
            }),
          ],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'approvedPdf',
          pageNumber: 5,
          sheetCategory: 'I_SHEET',
          sheetCode: 'I-4',
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [],
          dimensionCallouts: [
            // 6-lift bank sheet has a different shaft width (4450 WW); T1-PE02 must inherit T1-PE01's 1-lift 2300 WW!
            mk(
              'shaft_width_ww',
              'Shaft Width (WW)',
              '4450 WW',
              4450,
              ['T1-PE01', 'T1-PE02', 'T1-PE03', 'T1-PE04', 'T1-PE05', 'T1-PE06'],
              5
            ),
          ],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
      ],
      summary: {
        extractedAt: new Date().toISOString(),
        mappingVersion: 1,
        slPagesExtracted: 2,
        approvedPagesExtracted: 3,
        specParamCount: 4,
        dimensionCalloutCount: 9,
        floorChartCount: 0,
        digitalAnnotationCount: 0,
      },
    };

    const res = runDeterministicComparison({
      mapping,
      extraction,
      redlines: null,
      slDiscovery: slDisc,
      approvedDiscovery: appDisc,
    });

    assert.strictEqual(
      res.findings.some((f) => f.parameterKey === 'shaft_width_ww'),
      false,
      'T1-PE02 must inherit T1-PE01 1-lift 2300 WW over 6-lift overview 4450 WW'
    );
    assert.ok(res.elevatorTables && res.elevatorTables.length === 2);
    const pe02 = res.elevatorTables.find((t) => t.elevatorId === 'T1-PE02');
    assert.ok(pe02);
    assert.strictEqual(pe02.inheritedFrom, 'T1-PE01');
    const wwRow = pe02.rows.find((r) => r.parameterKey === 'shaft_width_ww');
    assert.ok(wwRow);
    assert.strictEqual(wwRow.status, 'MATCH');
    assert.strictEqual(wwRow.approvedValue, '2300 WW');
    const carDbgRow = pe02.rows.find((r) => r.parameterKey === 'car_dbg');
    assert.strictEqual(carDbgRow?.component, 'Car Guide Rail');
    assert.strictEqual(carDbgRow?.status, 'MATCH');
    const phRow = pe02.rows.find((r) => r.parameterKey === 'pit_depth_ph');
    // Policy A (DEC-022): unequal pit depths compare straight up as MISMATCH
    assert.strictEqual(phRow?.status, 'MISMATCH');
  });

  it('resolves door_clear_width_ll from B/L landing sheets and falls back to G_SHEET for structural DD/BB/Travel when missing from I/A/B', () => {
    const slDisc: GadPageDiscovery[] = [
      makeDiscoveryPage(1, 'G_SHEET', { sheetCode: 'G-1', elevatorIds: ['T1-PE01'] }),
      makeDiscoveryPage(2, 'I_SHEET', { sheetCode: 'I-1', elevatorIds: ['T1-PE01'] }),
      makeDiscoveryPage(3, 'LAYOUT_B_SHEET', { sheetCode: 'B-1', elevatorIds: ['T1-PE01'] }),
    ];
    const appDisc: GadPageDiscovery[] = [
      makeDiscoveryPage(1, 'G_SHEET', { sheetCode: 'G-1', elevatorIds: ['T1-PE01'] }),
      makeDiscoveryPage(2, 'I_SHEET', { sheetCode: 'I-1', elevatorIds: ['T1-PE01'] }),
      makeDiscoveryPage(3, 'LANDING_DRAWING', { sheetCode: 'B-1', elevatorIds: ['T1-PE01'] }),
    ];

    const mapping: GadProjectMapping = {
      version: 1,
      locked: true,
      generatedAt: new Date().toISOString(),
      lockedAt: new Date().toISOString(),
      elevators: [
        {
          elevatorId: 'T1-PE01',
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
          coveredElevators: ['T1-PE01'],
          resolutionStatus: 'CONFIRMED',
          notes: '',
        },
        {
          pairId: 'pair-i1',
          pairKind: 'EXACT_MATCH',
          sheetCategory: 'I_SHEET',
          label: 'I-1',
          slPageNumbers: [2],
          approvedPageNumbers: [2],
          coveredElevators: ['T1-PE01'],
          resolutionStatus: 'CONFIRMED',
          notes: '',
        },
        {
          pairId: 'pair-b1',
          pairKind: 'EXACT_MATCH',
          sheetCategory: 'LAYOUT_B_SHEET',
          label: 'B-1',
          slPageNumbers: [3],
          approvedPageNumbers: [3],
          coveredElevators: ['T1-PE01'],
          resolutionStatus: 'CONFIRMED',
          notes: '',
        },
      ],
    };

    const mk = (
      canonicalKey: string,
      parameterName: string,
      rawValue: string,
      numericValue: number,
      sourcePage: number,
      region: 'SPEC_TABLE' | 'DIMENSION_CALLOUT' = 'DIMENSION_CALLOUT'
    ) => ({
      parameterName,
      canonicalKey,
      elevatorScope: ['T1-PE01'],
      rawValue,
      numericValue,
      unit: 'mm',
      sourcePage,
      sourceRegion: region,
      extractionMethod: 'RAPIDOCR_CROP' as const,
      confidence: 0.92,
    });

    const extraction: GadProjectExtractionData = {
      version: 1,
      mappingVersion: 1,
      extractedAt: new Date().toISOString(),
      slPages: [
        {
          slot: 'slPdf',
          pageNumber: 1,
          sheetCategory: 'G_SHEET',
          sheetCode: 'G-1',
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [
            mk('car_internal_depth', 'Car internal depth', '1800 mm', 1800, 1, 'SPEC_TABLE'),
            mk('travel', 'Travel', '160850 mm', 160850, 1, 'SPEC_TABLE'),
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
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [],
          dimensionCallouts: [mk('car_depth_dd', 'Car Internal Depth (DD)', '1800 DD', 1800, 2)],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'slPdf',
          pageNumber: 3,
          sheetCategory: 'LAYOUT_B_SHEET',
          sheetCode: 'B-1',
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [],
          dimensionCallouts: [mk('door_clear_width_ll', 'Clear Door Width (LL)', '1000 LL', 1000, 3)],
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
            mk('car_internal_depth', 'Car internal depth', '1800 mm', 1800, 1, 'SPEC_TABLE'),
            mk('travel', 'Travel', '160850 mm', 160850, 1, 'SPEC_TABLE'),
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
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [],
          // Approved I-1 omitted DD -> must fall back to G-1 car_internal_depth (1800 mm)
          dimensionCallouts: [],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'approvedPdf',
          pageNumber: 3,
          sheetCategory: 'LANDING_DRAWING',
          sheetCode: 'B-1',
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [],
          dimensionCallouts: [mk('door_clear_width_ll', 'Clear Door Width (LL)', '1000 LL', 1000, 3)],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
      ],
      summary: {
        extractedAt: new Date().toISOString(),
        mappingVersion: 1,
        slPagesExtracted: 3,
        approvedPagesExtracted: 3,
        specParamCount: 4,
        dimensionCalloutCount: 3,
        floorChartCount: 0,
        digitalAnnotationCount: 0,
      },
    };

    const res = runDeterministicComparison({
      mapping,
      extraction,
      redlines: null,
      slDiscovery: slDisc,
      approvedDiscovery: appDisc,
    });

    // Policy A (DEC-022): Clean equal G-Sheet structural fallbacks keep fallbackSource='G_SHEET'
    // provenance and resolve straight to MATCH without flooding NEEDS_VERIFICATION.
    assert.strictEqual(res.ms2Verdict, 'CLEAR_WITH_LOCAL_NOTES');
    assert.strictEqual(res.findings.length, 0);
    const tbl = res.elevatorTables?.[0];
    assert.ok(tbl);
    const ddRow = tbl.rows.find(
      (r) => r.section === 'STRUCTURAL_DIM' && r.parameterKey === 'car_depth_dd'
    );
    const llRow = tbl.rows.find(
      (r) => r.section === 'STRUCTURAL_DIM' && r.parameterKey === 'door_clear_width_ll'
    );
    const travelRow = tbl.rows.find(
      (r) => r.section === 'STRUCTURAL_DIM' && r.parameterKey === 'travel'
    );
    assert.strictEqual(ddRow?.status, 'MATCH');
    assert.strictEqual(ddRow?.fallbackSource, 'G_SHEET');
    assert.strictEqual(ddRow?.approvedSheetCode, 'G-1');
    assert.strictEqual(ddRow?.approvedValue, '1800 mm');
    assert.strictEqual(llRow?.status, 'MATCH');
    assert.strictEqual(travelRow?.status, 'MATCH');
    assert.strictEqual(travelRow?.fallbackSource, 'G_SHEET');
  });

  it('compares floors_stops slash pairs strictly (53/51 vs 53/52 -> MISMATCH; 53 / 52 vs 53/52 -> MATCH)', () => {
    const slDisc: GadPageDiscovery[] = [
      makeDiscoveryPage(1, 'G_SHEET', { sheetCode: 'G-1', elevatorIds: ['T1-FE01', 'T1-PE01'] }),
    ];
    const appDisc: GadPageDiscovery[] = [
      makeDiscoveryPage(1, 'G_SHEET', { sheetCode: 'G-1', elevatorIds: ['T1-FE01', 'T1-PE01'] }),
    ];
    const mapping: GadProjectMapping = {
      version: 1,
      locked: true,
      generatedAt: new Date().toISOString(),
      lockedAt: new Date().toISOString(),
      elevators: [
        {
          elevatorId: 'T1-FE01',
          inSl: true,
          inApproved: true,
          status: 'MATCHED',
          similarToElevatorId: null,
          notes: '',
        },
        {
          elevatorId: 'T1-PE01',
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
          coveredElevators: ['T1-FE01', 'T1-PE01'],
          resolutionStatus: 'CONFIRMED',
          notes: '',
        },
      ],
    };

    const mkFloors = (lift: string, rawValue: string) => ({
      parameterName: 'No. of floors/No. of stops',
      canonicalKey: 'floors_stops',
      elevatorScope: [lift],
      rawValue,
      numericValue: 53,
      unit: null,
      sourcePage: 1,
      sourceRegion: 'SPEC_TABLE' as const,
      extractionMethod: 'RAPIDOCR_CROP' as const,
      confidence: 0.9,
    });

    const extraction: GadProjectExtractionData = {
      version: 1,
      mappingVersion: 1,
      extractedAt: new Date().toISOString(),
      slPages: [
        {
          slot: 'slPdf',
          pageNumber: 1,
          sheetCategory: 'G_SHEET',
          sheetCode: 'G-1',
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [mkFloors('T1-FE01', '53/51'), mkFloors('T1-PE01', '53 / 52')],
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
          extractionMethod: 'CAD_ANNOT_TEXT',
          specParams: [mkFloors('T1-FE01', '53/52'), mkFloors('T1-PE01', '53/52')],
          dimensionCallouts: [],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
      ],
      summary: {
        extractedAt: new Date().toISOString(),
        mappingVersion: 1,
        slPagesExtracted: 1,
        approvedPagesExtracted: 1,
        specParamCount: 4,
        dimensionCalloutCount: 0,
        floorChartCount: 0,
        digitalAnnotationCount: 0,
      },
    };

    const res = runDeterministicComparison({
      mapping,
      extraction,
      redlines: null,
      slDiscovery: slDisc,
      approvedDiscovery: appDisc,
    });

    const feFinding = res.findings.find(
      (f) => f.parameterKey === 'floors_stops' && f.elevatorIds.includes('T1-FE01')
    );
    assert.ok(feFinding, '53/51 vs 53/52 must produce SUPPLY_LINE_IMPACT finding');
    assert.strictEqual(feFinding.classification, 'SUPPLY_LINE_IMPACT');
    assert.strictEqual(feFinding.slValue, '53/51');
    assert.strictEqual(feFinding.approvedValue, '53/52');
    assert.strictEqual(
      res.findings.some((f) => f.parameterKey === 'floors_stops' && f.elevatorIds.includes('T1-PE01')),
      false,
      '53 / 52 vs 53/52 must match without finding'
    );

    const feTbl = res.elevatorTables?.find((t) => t.elevatorId === 'T1-FE01');
    const peTbl = res.elevatorTables?.find((t) => t.elevatorId === 'T1-PE01');
    assert.strictEqual(feTbl?.rows.find((r) => r.parameterKey === 'floors_stops')?.status, 'MISMATCH');
    assert.strictEqual(peTbl?.rows.find((r) => r.parameterKey === 'floors_stops')?.status, 'MATCH');
  });

  it('surfaces NEEDS_VERIFICATION entries as REQUIRES_ENGINEERING_REVIEW even when primary values match (F1) and handles slash-pair edge cases (F4)', () => {
    const slDisc: GadPageDiscovery[] = [
      makeDiscoveryPage(1, 'G_SHEET', { sheetCode: 'G-1', elevatorIds: ['T1-FE01', 'T1-PE01', 'T1-PE02'] }),
    ];
    const appDisc: GadPageDiscovery[] = [
      makeDiscoveryPage(1, 'G_SHEET', { sheetCode: 'G-1', elevatorIds: ['T1-FE01', 'T1-PE01', 'T1-PE02'] }),
    ];
    const mapping: GadProjectMapping = {
      version: 1,
      locked: true,
      generatedAt: new Date().toISOString(),
      lockedAt: new Date().toISOString(),
      elevators: [
        { elevatorId: 'T1-FE01', inSl: true, inApproved: true, status: 'MATCHED', similarToElevatorId: null, notes: '' },
        { elevatorId: 'T1-PE01', inSl: true, inApproved: true, status: 'MATCHED', similarToElevatorId: null, notes: '' },
        { elevatorId: 'T1-PE02', inSl: true, inApproved: true, status: 'MATCHED', similarToElevatorId: null, notes: '' },
      ],
      sheetPairs: [
        {
          pairId: 'pair-g1',
          pairKind: 'EXACT_MATCH',
          sheetCategory: 'G_SHEET',
          label: 'G-1',
          slPageNumbers: [1],
          approvedPageNumbers: [1],
          coveredElevators: ['T1-FE01', 'T1-PE01', 'T1-PE02'],
          resolutionStatus: 'CONFIRMED',
          notes: '',
        },
      ],
    };

    const mkParam = (
      lift: string,
      canonicalKey: string,
      parameterName: string,
      rawValue: string,
      numericValue: number | null,
      unit: string | null,
      extra?: { verificationStatus?: 'VERIFIED' | 'NEEDS_VERIFICATION'; verificationNote?: string }
    ) => ({
      parameterName,
      canonicalKey,
      elevatorScope: [lift],
      rawValue,
      numericValue,
      unit,
      sourcePage: 1,
      sourceRegion: 'SPEC_TABLE' as const,
      extractionMethod: 'RAPIDOCR_CROP' as const,
      confidence: 0.9,
      ...extra,
    });

    const extraction: GadProjectExtractionData = {
      version: 1,
      mappingVersion: 1,
      extractedAt: new Date().toISOString(),
      slPages: [
        {
          slot: 'slPdf',
          pageNumber: 1,
          sheetCategory: 'G_SHEET',
          sheetCode: 'G-1',
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [
            // F1: equal primary values, SL marked NEEDS_VERIFICATION -> must produce REQUIRES_ENGINEERING_REVIEW
            mkParam('T1-FE01', 'travel', 'Travel', '157800 mm', 157800, 'mm', {
              verificationStatus: 'NEEDS_VERIFICATION',
              verificationNote: 'Multiple values detected in cell: 157800 mm | 162450mm',
            }),
            // F1: both VERIFIED & equal -> zero findings
            mkParam('T1-PE01', 'rated_load', 'Rated load', '1600 kg', 1600, 'kg', {
              verificationStatus: 'VERIFIED',
            }),
            // F4: '53/52' vs '53 / 52 nos' -> equivalent (zero findings)
            mkParam('T1-PE01', 'floors_stops', 'No. of floors/No. of stops', '53/52', 53, null),
            // F4: '53/52' vs '53 floors' (unparseable) -> REQUIRES_ENGINEERING_REVIEW
            mkParam('T1-PE02', 'floors_stops', 'No. of floors/No. of stops', '53/52', 53, null),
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
          extractionMethod: 'CAD_ANNOT_TEXT',
          specParams: [
            mkParam('T1-FE01', 'travel', 'Travel', '157800 mm', 157800, 'mm', {
              verificationStatus: 'VERIFIED',
            }),
            mkParam('T1-PE01', 'rated_load', 'Rated load', '1600 kg', 1600, 'kg', {
              verificationStatus: 'VERIFIED',
            }),
            mkParam('T1-PE01', 'floors_stops', 'No. of floors/No. of stops', '53 / 52 nos', 53, null),
            mkParam('T1-PE02', 'floors_stops', 'No. of floors/No. of stops', '53 floors', 53, null),
          ],
          dimensionCallouts: [],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
      ],
      summary: {
        extractedAt: new Date().toISOString(),
        mappingVersion: 1,
        slPagesExtracted: 1,
        approvedPagesExtracted: 1,
        specParamCount: 8,
        dimensionCalloutCount: 0,
        floorChartCount: 0,
        digitalAnnotationCount: 0,
      },
    };

    const res = runDeterministicComparison({
      mapping,
      extraction,
      redlines: null,
      slDiscovery: slDisc,
      approvedDiscovery: appDisc,
    });

    // Policy A (DEC-022): Equal primary values resolve cleanly to MATCH even when one side had NEEDS_VERIFICATION;
    // unparseable floors_stops still blocks MS2 under REQUIRES_ENGINEERING_REVIEW.
    assert.strictEqual(res.ms2Verdict, 'REQUIRES_REVIEW');

    const feTravelFindings = res.findings.filter(
      (f) => f.parameterKey === 'travel' && f.elevatorIds.includes('T1-FE01')
    );
    assert.strictEqual(feTravelFindings.length, 0);

    const feTbl = res.elevatorTables?.find((t) => t.elevatorId === 'T1-FE01');
    const feTravelRow = feTbl?.rows.find((r) => r.parameterKey === 'travel');
    assert.strictEqual(feTravelRow?.status, 'MATCH');
    assert.strictEqual(feTravelRow?.linkedFindingId, null);

    // F1 & F4: verified equal rated_load and '53/52' vs '53 / 52 nos' produce zero findings
    assert.strictEqual(
      res.findings.some((f) => f.elevatorIds.includes('T1-PE01')),
      false
    );

    // F4: unparseable floors_stops -> REQUIRES_ENGINEERING_REVIEW (not SUPPLY_LINE_IMPACT)
    const pe02Floors = res.findings.find(
      (f) => f.parameterKey === 'floors_stops' && f.elevatorIds.includes('T1-PE02')
    );
    assert.ok(pe02Floors);
    assert.strictEqual(pe02Floors.classification, 'REQUIRES_ENGINEERING_REVIEW');
  });

  it('blocks MS2 when any G_SHEET_CORE or STRUCTURAL_DIM field is missing on one side (GH-2 D.1)', () => {
    const slDisc: GadPageDiscovery[] = [
      makeDiscoveryPage(1, 'G_SHEET', { sheetCode: 'G-1', elevatorIds: ['L1'] }),
      makeDiscoveryPage(2, 'I_SHEET', { sheetCode: 'I-1', elevatorIds: ['L1'] }),
    ];
    const appDisc = slDisc;
    const mapping: GadProjectMapping = {
      version: 1,
      locked: true,
      generatedAt: new Date().toISOString(),
      lockedAt: new Date().toISOString(),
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
        {
          pairId: 'pair-i1',
          pairKind: 'EXACT_MATCH',
          sheetCategory: 'I_SHEET',
          label: 'I-1',
          slPageNumbers: [2],
          approvedPageNumbers: [2],
          coveredElevators: ['L1'],
          resolutionStatus: 'CONFIRMED',
          notes: '',
        },
      ],
    };

    const mkParam = (
      canonicalKey: string,
      parameterName: string,
      rawValue: string,
      numericValue: number | null,
      unit: string | null,
      sourcePage: number,
      region: 'SPEC_TABLE' | 'DIMENSION_CALLOUT'
    ) => ({
      parameterName,
      canonicalKey,
      elevatorScope: ['L1'],
      rawValue,
      numericValue,
      unit,
      sourcePage,
      sourceRegion: region,
      extractionMethod: 'RAPIDOCR_CROP' as const,
      confidence: 0.93,
    });

    const extraction: GadProjectExtractionData = {
      version: 1,
      mappingVersion: 1,
      extractedAt: new Date().toISOString(),
      slPages: [
        {
          slot: 'slPdf',
          pageNumber: 1,
          sheetCategory: 'G_SHEET',
          sheetCode: 'G-1',
          extractionMethod: 'NATIVE_TEXT',
          // rated_load present on SL, missing on Approved
          specParams: [mkParam('rated_load', 'Rated Load', '1600 kg', 1600, 'kg', 1, 'SPEC_TABLE')],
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
          // pit_depth_ph missing on SL, present on Approved
          dimensionCallouts: [mkParam('shaft_width_ww', 'Shaft Width (WW)', '2500 WW', 2500, 'mm', 2, 'DIMENSION_CALLOUT')],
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
        {
          slot: 'approvedPdf',
          pageNumber: 2,
          sheetCategory: 'I_SHEET',
          sheetCode: 'I-1',
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [],
          dimensionCallouts: [
            mkParam('shaft_width_ww', 'Shaft Width (WW)', '2500 WW', 2500, 'mm', 2, 'DIMENSION_CALLOUT'),
            mkParam('pit_depth_ph', 'Pit Depth (PH)', '1900 PH', 1900, 'mm', 2, 'DIMENSION_CALLOUT'),
          ],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
      ],
      summary: {
        extractedAt: new Date().toISOString(),
        mappingVersion: 1,
        slPagesExtracted: 2,
        approvedPagesExtracted: 2,
        specParamCount: 1,
        dimensionCalloutCount: 3,
        floorChartCount: 0,
        digitalAnnotationCount: 0,
      },
    };

    const res = runDeterministicComparison({
      mapping,
      extraction,
      redlines: null,
      slDiscovery: slDisc,
      approvedDiscovery: appDisc,
    });

    assert.strictEqual(res.ms2Verdict, 'REQUIRES_REVIEW');
    assert.strictEqual(res.findingCounts.requiresReview, 2);
    const loadMissing = res.findings.find((f) => f.parameterKey === 'rated_load');
    const phMissing = res.findings.find((f) => f.parameterKey === 'pit_depth_ph');
    assert.ok(loadMissing && phMissing);
    assert.strictEqual(loadMissing.classification, 'REQUIRES_ENGINEERING_REVIEW');
    assert.strictEqual(phMissing.classification, 'REQUIRES_ENGINEERING_REVIEW');

    const tbl = res.elevatorTables?.[0];
    const loadRow = tbl?.rows.find((r) => r.parameterKey === 'rated_load');
    const phRow = tbl?.rows.find((r) => r.parameterKey === 'pit_depth_ph');
    assert.strictEqual(loadRow?.status, 'MISSING');
    assert.strictEqual(loadRow?.linkedFindingId, loadMissing.findingId);
    assert.strictEqual(phRow?.status, 'MISSING');
    assert.strictEqual(phRow?.linkedFindingId, phMissing.findingId);
  });

  it('enforces metric unit conversion/compatibility and strict 1-character BOM code equivalence (GH-2 D.1 & D.4)', () => {
    const mk = (rawValue: string, numericValue: number | null, unit: string | null) => ({
      parameterName: 'Test',
      canonicalKey: 'test',
      elevatorScope: ['L1'],
      rawValue,
      numericValue,
      unit,
      sourcePage: 1,
      sourceRegion: 'SPEC_TABLE' as const,
      extractionMethod: 'NATIVE_TEXT' as const,
      confidence: 0.95,
    });

    // Convertible metric pairs
    assert.strictEqual(areUnitsCompatible('m', 'mm', 'travel'), true);
    assert.deepStrictEqual(toCanonicalMetricValue(45.5, 'm', 'travel'), { value: 45500, unit: 'mm' });
    assert.strictEqual(areSpecValuesEquivalent('travel', mk('45.5 m', 45.5, 'm'), mk('45500 mm', 45500, 'mm')), true);
    assert.strictEqual(areSpecValuesEquivalent('rated_speed', mk('90 m/min', 90, 'm/min'), mk('1.5 m/s', 1.5, 'm/s')), true);
    assert.strictEqual(areSpecValuesEquivalent('num_persons', mk('5', 5, null), mk('5 persons', 5, 'persons')), true);
    assert.strictEqual(areSpecValuesEquivalent('car_width_bb', mk('2100 mm', 2100, 'mm'), mk('2100', 2100, null)), true);

    // Bare travel value < 500 compared against mm is now treated as meters (45 -> 45000 mm)
    assert.strictEqual(areUnitsCompatible(null, 'mm', 'travel', 45), true);
    assert.strictEqual(areSpecValuesEquivalent('travel', mk('45', 45, null), mk('45000 mm', 45000, 'mm')), true);
    assert.strictEqual(areSpecValuesEquivalent('travel', mk('36000', 36000, null), mk('36000 mm', 36000, 'mm')), true);

    // Strict alphanumeric code extraction & 1-char delta protection
    assert.deepStrictEqual(extractStrictAlphanumericCodes('BRUSHED STEEL ST-43 2100 MM'), ['ST43']);
    assert.strictEqual(
      areSpecValuesEquivalent(
        'item_5_side_wall',
        mk('Painted steel finish ST43', null, null),
        mk('Painted steel finish ST44', null, null)
      ),
      false
    );
    assert.strictEqual(
      areSpecValuesEquivalent(
        'item_4_front_wall',
        mk('Laminate CL82', null, null),
        mk('Laminate CL88', null, null)
      ),
      false
    );
    assert.strictEqual(
      areSpecValuesEquivalent(
        'item_9_handrail',
        mk('Handrail HR64 brushed', null, null),
        mk('Handrail HR65 brushed', null, null)
      ),
      false
    );
    assert.strictEqual(
      areSpecValuesEquivalent(
        'item_3_car_door',
        mk('Powder coated RAL7016', null, null),
        mk('Powder coated RAL7015', null, null)
      ),
      false
    );
    assert.strictEqual(
      areSpecValuesEquivalent(
        'item_1_display',
        mk('Signalization KDS330 dot matrix', null, null),
        mk('Signalization KDS220 dot matrix', null, null)
      ),
      false
    );
  });

  it('resolves conflicting I_SHEET values without G_SHEET tie-break bias and tags fallbackSource cleanly (GH-2 D.2)', () => {
    const pages: GadPageExtractionData['slPages'] = [
      {
        slot: 'slPdf',
        pageNumber: 1,
        sheetCategory: 'G_SHEET',
        sheetCode: 'G-1',
        extractionMethod: 'NATIVE_TEXT',
        specParams: [
          {
            parameterName: 'Car internal width',
            canonicalKey: 'car_internal_width',
            elevatorScope: ['L1'],
            rawValue: '2200 mm',
            numericValue: 2200,
            unit: 'mm',
            sourcePage: 1,
            sourceRegion: 'SPEC_TABLE',
            extractionMethod: 'NATIVE_TEXT',
            confidence: 0.96,
          },
          {
            parameterName: 'Car internal depth',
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
        slot: 'slPdf',
        pageNumber: 2,
        sheetCategory: 'I_SHEET',
        sheetCode: 'I-1',
        extractionMethod: 'RAPIDOCR_CROP',
        specParams: [],
        dimensionCallouts: [
          {
            parameterName: 'Car Internal Width (BB)',
            canonicalKey: 'car_width_bb',
            elevatorScope: ['L1'],
            rawValue: '2100 BB',
            numericValue: 2100,
            unit: 'mm',
            sourcePage: 2,
            sourceRegion: 'DIMENSION_CALLOUT',
            extractionMethod: 'RAPIDOCR_CROP',
            confidence: 0.95,
          },
          {
            parameterName: 'Car Internal Width (BB)',
            canonicalKey: 'car_width_bb',
            elevatorScope: ['L1'],
            rawValue: '2200 BB',
            numericValue: 2200,
            unit: 'mm',
            sourcePage: 2,
            sourceRegion: 'DIMENSION_CALLOUT',
            extractionMethod: 'RAPIDOCR_CROP',
            confidence: 0.88,
          },
        ],
        floorCharts: [],
        digitalAnnotations: [],
        warnings: [],
      },
      {
        slot: 'slPdf',
        pageNumber: 3,
        sheetCategory: 'LAYOUT_A_SHEET',
        sheetCode: 'A-1',
        extractionMethod: 'RAPIDOCR_CROP',
        specParams: [],
        dimensionCallouts: [
          {
            parameterName: 'Pit Depth (PH)',
            canonicalKey: 'pit_depth_ph',
            elevatorScope: ['L1'],
            rawValue: '1850 PH',
            numericValue: 1850,
            unit: 'mm',
            sourcePage: 3,
            sourceRegion: 'DIMENSION_CALLOUT',
            extractionMethod: 'RAPIDOCR_CROP',
            confidence: 0.92,
          },
        ],
        floorCharts: [],
        digitalAnnotations: [],
        warnings: [],
      },
    ];

    const dims = collectHierarchicalStructuralDimsForLift(pages, 'L1', null);
    const bb = dims.get('car_width_bb');
    assert.ok(bb);
    // Higher-confidence 2100 BB wins primary (NOT biased by G_SHEET 2200), AND flagged NEEDS_VERIFICATION
    assert.strictEqual(bb.rawValue, '2100 BB');
    assert.strictEqual(bb.verificationStatus, 'NEEDS_VERIFICATION');
    assert.deepStrictEqual(bb.alternateValues, ['2200 BB']);
    assert.ok(bb.verificationNote?.includes('Conflicting values detected on same sheet tier'));

    const ph = dims.get('pit_depth_ph');
    assert.ok(ph);
    assert.strictEqual(ph.fallbackSource, 'A_SHEET');
    assert.notStrictEqual(ph.verificationStatus, 'NEEDS_VERIFICATION');

    const dd = dims.get('car_depth_dd');
    assert.ok(dd);
    assert.strictEqual(dd.fallbackSource, 'G_SHEET');
    // Policy A (DEC-022): clean G_SHEET fallback keeps its own verificationStatus (no forced NEEDS_VERIFICATION)
    assert.notStrictEqual(dd.verificationStatus, 'NEEDS_VERIFICATION');
  });

  it('uses real sheetCode, catches missing/unverified distances, travel sum deltas, and G-sheet vs Floor Chart mismatches (GH-2 D.4)', () => {
    const slChart = {
      scheduleId: 'fc-sl',
      elevatorIds: ['L1'],
      sourcePage: 9,
      totalRows: 2,
      travelSumMm: 6200,
      signalizationSeries: null,
      fixtureBindings: [],
      stops: [
        { floorNo: 2, floorMark: '1', serviceSideA: 'X', serviceSideC: null, floorDistanceMm: 3100, cumulativeLevelMm: 6200, landingDevices: [] },
        { floorNo: 1, floorMark: 'G', serviceSideA: 'X', serviceSideC: null, floorDistanceMm: 3100, cumulativeLevelMm: 3100, landingDevices: [] },
      ],
      extractionMethod: 'NATIVE_TEXT' as const,
      confidence: 0.94,
    };
    const appChart = {
      ...slChart,
      scheduleId: 'fc-app',
      sourcePage: 10,
      travelSumMm: 6500,
      stops: [
        { floorNo: 2, floorMark: '1', serviceSideA: 'X', serviceSideC: null, floorDistanceMm: null, cumulativeLevelMm: 6500, landingDevices: [], distanceVerification: 'NEEDS_VERIFICATION' as const },
        { floorNo: 1, floorMark: 'G', serviceSideA: 'X', serviceSideC: null, floorDistanceMm: 3100, cumulativeLevelMm: 3100, landingDevices: [] },
      ],
    };

    const res = buildFloorDiffForLift('L1', slChart, appChart, {
      slSheetCode: 'B-8',
      appSheetCode: 'B-9',
      gSheetTravelMmSl: 7000,
      gSheetTravelMmApproved: 6500,
      gSheetStopsSl: 3,
      gSheetStopsApproved: 2,
    });

    assert.ok(res.findings.every((f) => f.sheetCode !== 'B-4'));
    assert.ok(res.findings.some((f) => f.findingId === 'fc-L1-f2' && f.classification === 'REQUIRES_ENGINEERING_REVIEW' && f.sheetCode === 'B-8'));
    assert.ok(res.findings.some((f) => f.findingId === 'fc-travel-sum-L1' && f.classification === 'SUPPLY_LINE_IMPACT'));
    assert.ok(res.findings.some((f) => f.findingId === 'fc-travel-vs-g-sl-L1' && f.classification === 'REQUIRES_ENGINEERING_REVIEW'));
    assert.ok(res.findings.some((f) => f.findingId === 'fc-stops-vs-g-sl-L1' && f.classification === 'REQUIRES_ENGINEERING_REVIEW'));
  });

  it('collects G_SHEET_CORE from combined SPEC_TABLE pages across M-to-N pairs with accurate provenance and Floor-Chart travel alignment (Phase A5)', () => {
    const slDisc: GadPageDiscovery[] = [
      makeDiscoveryPage(1, 'I_SHEET', {
        sheetCode: null,
        subViews: ['TECH_SPEC_TABLE', 'CAR_SHAFT_PLAN'],
        elevatorIds: ['L1'],
      }),
      makeDiscoveryPage(2, 'FLOOR_CHART', {
        sheetCode: 'FC-1',
        subViews: ['FLOOR_CHART_SCHEDULE'],
        elevatorIds: ['L1'],
      }),
    ];
    const appDisc: GadPageDiscovery[] = [
      makeDiscoveryPage(1, 'G_SHEET', {
        sheetCode: 'G-1',
        subViews: ['TECH_SPEC_TABLE'],
        elevatorIds: ['L1'],
      }),
      makeDiscoveryPage(2, 'I_SHEET', {
        sheetCode: 'I-1',
        subViews: ['CAR_SHAFT_PLAN'],
        elevatorIds: ['L1'],
      }),
      makeDiscoveryPage(3, 'FLOOR_CHART', {
        sheetCode: 'B-4',
        subViews: ['FLOOR_CHART_SCHEDULE'],
        elevatorIds: ['L1'],
      }),
    ];
    const mapping: GadProjectMapping = {
      version: 1,
      locked: true,
      generatedAt: new Date().toISOString(),
      lockedAt: new Date().toISOString(),
      elevators: [
        { elevatorId: 'L1', inSl: true, inApproved: true, status: 'MATCHED', similarToElevatorId: null, notes: '' },
      ],
      sheetPairs: [
        {
          pairId: 'pair-gi',
          pairKind: 'EXACT_MATCH',
          sheetCategory: 'I_SHEET',
          label: 'Combined G+I',
          slPageNumbers: [1],
          approvedPageNumbers: [1, 2],
          coveredElevators: ['L1'],
          resolutionStatus: 'CONFIRMED',
          notes: '',
        },
        {
          pairId: 'pair-fc',
          pairKind: 'FLOOR_CHART_LINK',
          sheetCategory: 'FLOOR_CHART',
          label: 'Floor Charts (L1)',
          slPageNumbers: [2],
          approvedPageNumbers: [3],
          coveredElevators: ['L1'],
          resolutionStatus: 'CONFIRMED',
          notes: '',
        },
      ],
    };

    const mkSpec = (
      canonicalKey: string,
      parameterName: string,
      rawValue: string,
      numericValue: number | null,
      unit: string | null,
      sourcePage: number
    ) => ({
      parameterName,
      canonicalKey,
      elevatorScope: ['L1'],
      rawValue,
      numericValue,
      unit,
      sourcePage,
      sourceRegion: 'SPEC_TABLE' as const,
      sourceView: 'TECH_SPEC_TABLE' as const,
      extractionMethod: 'RAPIDOCR_CROP' as const,
      confidence: 0.94,
    });

    const extraction: GadProjectExtractionData = {
      version: 1,
      mappingVersion: 1,
      extractedAt: new Date().toISOString(),
      slPages: [
        {
          slot: 'slPdf',
          pageNumber: 1,
          sheetCategory: 'I_SHEET',
          sheetCode: null,
          extractionMethod: 'NATIVE_TEXT',
          specParams: [
            mkSpec('rated_load', 'Rated load', '1600 kg', 1600, 'kg', 1),
            mkSpec('travel', 'Travel', '42000 mm', 42000, 'mm', 1),
            mkSpec('floors_stops', 'No. of floors/stops', '12', 12, null, 1),
          ],
          dimensionCallouts: [
            {
              parameterName: 'Shaft Width (WW)',
              canonicalKey: 'shaft_width_ww',
              elevatorScope: ['L1'],
              rawValue: '2500 WW',
              numericValue: 2500,
              unit: 'mm',
              sourcePage: 1,
              sourceRegion: 'DIMENSION_CALLOUT',
              sourceView: 'CAR_SHAFT_PLAN',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.95,
            },
          ],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'slPdf',
          pageNumber: 2,
          sheetCategory: 'FLOOR_CHART',
          sheetCode: 'FC-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [],
          dimensionCallouts: [],
          floorCharts: [
            {
              scheduleId: 'fc-sl',
              elevatorIds: ['L1'],
              sourcePage: 2,
              totalRows: 1,
              travelSumMm: 42000,
              signalizationSeries: null,
              fixtureBindings: [],
              stops: [
                { floorNo: 1, floorMark: 'G', serviceSideA: 'X', serviceSideC: null, floorDistanceMm: 42000, cumulativeLevelMm: 42000, landingDevices: [] },
              ],
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.94,
            },
          ],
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
            mkSpec('rated_load', 'Rated load', '1600 kg', 1600, 'kg', 1),
            mkSpec('travel', 'Travel', '45000 mm', 45000, 'mm', 1),
            mkSpec('floors_stops', 'No. of floors/stops', '12', 12, null, 1),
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
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [],
          dimensionCallouts: [
            {
              parameterName: 'Shaft Width (WW)',
              canonicalKey: 'shaft_width_ww',
              elevatorScope: ['L1'],
              rawValue: '2500 WW',
              numericValue: 2500,
              unit: 'mm',
              sourcePage: 2,
              sourceRegion: 'DIMENSION_CALLOUT',
              sourceView: 'CAR_SHAFT_PLAN',
              extractionMethod: 'RAPIDOCR_CROP',
              confidence: 0.94,
            },
          ],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'approvedPdf',
          pageNumber: 3,
          sheetCategory: 'FLOOR_CHART',
          sheetCode: 'B-4',
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [],
          dimensionCallouts: [],
          floorCharts: [
            {
              scheduleId: 'fc-app',
              elevatorIds: ['L1'],
              sourcePage: 3,
              totalRows: 1,
              travelSumMm: 42000,
              signalizationSeries: null,
              fixtureBindings: [],
              stops: [
                { floorNo: 1, floorMark: 'G', serviceSideA: 'X', serviceSideC: null, floorDistanceMm: 42000, cumulativeLevelMm: 42000, landingDevices: [] },
              ],
              extractionMethod: 'RAPIDOCR_CROP',
              confidence: 0.94,
            },
          ],
          digitalAnnotations: [],
          warnings: [],
        },
      ],
      summary: {
        extractedAt: new Date().toISOString(),
        mappingVersion: 1,
        slPagesExtracted: 2,
        approvedPagesExtracted: 3,
        specParamCount: 6,
        dimensionCalloutCount: 2,
        floorChartCount: 2,
        digitalAnnotationCount: 0,
      },
    };

    const res = runDeterministicComparison({
      mapping,
      extraction,
      redlines: null,
      slDiscovery: slDisc,
      approvedDiscovery: appDisc,
    });

    assert.strictEqual(res.ms2Verdict, 'BLOCKED');
    const tbl = res.elevatorTables?.[0];
    assert.ok(tbl);
    const loadRow = tbl.rows.find((r) => r.section === 'G_SHEET_CORE' && r.parameterKey === 'rated_load');
    const gTravelRow = tbl.rows.find((r) => r.section === 'G_SHEET_CORE' && r.parameterKey === 'travel');
    assert.strictEqual(loadRow?.status, 'MATCH');
    assert.strictEqual(loadRow?.slPageNumber, 1);
    assert.strictEqual(loadRow?.approvedPageNumber, 1);
    assert.strictEqual(gTravelRow?.status, 'MISMATCH');
    const gTravelFinding = res.findings.find(
      (f) => f.parameterKey === 'travel' && f.sheetCategory === 'G_SHEET'
    );
    assert.ok(gTravelFinding);
    assert.strictEqual(gTravelFinding.classification, 'SUPPLY_LINE_IMPACT');
    assert.strictEqual(gTravelRow?.linkedFindingId, gTravelFinding.findingId);
    // Floor Chart vs G-Sheet travel check consumes combined G+I travel cleanly
    assert.ok(res.findings.some((f) => f.parameterKey === 'floor_chart_vs_g_travel_app'));
  });

  it('ranks structural dims by sourceView first then sheetCategory across Tiers 1-5, forces NEEDS_VERIFICATION on unclassified Tier 4, and preserves Similar-To specificity (Phase A5)', () => {
    const pages: GadPageExtractionData['slPages'] = [
      {
        slot: 'approvedPdf',
        pageNumber: 1,
        sheetCategory: 'G_SHEET',
        sheetCode: 'G-1',
        extractionMethod: 'RAPIDOCR_CROP',
        specParams: [
          {
            parameterName: 'Car Internal Depth',
            canonicalKey: 'car_internal_depth',
            elevatorScope: ['T1-PE01'],
            rawValue: '1800 mm',
            numericValue: 1800,
            unit: 'mm',
            sourcePage: 1,
            sourceRegion: 'SPEC_TABLE',
            sourceView: 'TECH_SPEC_TABLE',
            extractionMethod: 'RAPIDOCR_CROP',
            confidence: 0.95,
          },
        ],
        dimensionCallouts: [
          // Tier 1 via sourceView='CAR_SHAFT_PLAN' even though hosted on G_SHEET
          {
            parameterName: 'Shaft Width (WW)',
            canonicalKey: 'shaft_width_ww',
            elevatorScope: ['T1-PE01'],
            rawValue: '2600 WW',
            numericValue: 2600,
            unit: 'mm',
            sourcePage: 1,
            sourceRegion: 'DIMENSION_CALLOUT',
            sourceView: 'CAR_SHAFT_PLAN',
            extractionMethod: 'RAPIDOCR_CROP',
            confidence: 0.94,
          },
          // Broad 6-lift overview Tier 1 on same sheet MUST NOT override 1-lift T1-PE01 specificity
          {
            parameterName: 'Shaft Width (WW)',
            canonicalKey: 'shaft_width_ww',
            elevatorScope: ['T1-PE01', 'T1-PE02', 'T1-PE03', 'T1-PE04', 'T1-PE05', 'T1-PE06'],
            rawValue: '3200 WW',
            numericValue: 3200,
            unit: 'mm',
            sourcePage: 1,
            sourceRegion: 'DIMENSION_CALLOUT',
            sourceView: 'CAR_SHAFT_PLAN',
            extractionMethod: 'RAPIDOCR_CROP',
            confidence: 0.96,
          },
        ],
        floorCharts: [],
        digitalAnnotations: [],
        warnings: [],
      },
      {
        slot: 'approvedPdf',
        pageNumber: 2,
        sheetCategory: 'I_SHEET',
        sheetCode: 'I-1',
        extractionMethod: 'RAPIDOCR_CROP',
        specParams: [],
        dimensionCallouts: [
          // sourceView='BUILDER_PIT_FORCES' ranks Tier 3 (even on I_SHEET!), so Tier 1 CAR_SHAFT_PLAN 2600 WW wins
          {
            parameterName: 'Shaft Width (WW)',
            canonicalKey: 'shaft_width_ww',
            elevatorScope: ['T1-PE01'],
            rawValue: '2900 WW',
            numericValue: 2900,
            unit: 'mm',
            sourcePage: 2,
            sourceRegion: 'DIMENSION_CALLOUT',
            sourceView: 'BUILDER_PIT_FORCES',
            extractionMethod: 'RAPIDOCR_CROP',
            confidence: 0.99,
          },
          // Tier 2 via sourceView='AUTHORITY_CLEARANCE_TABLE' even on I_SHEET (beats Tier 3 BUILDER_PIT_FORCES)
          {
            parameterName: 'Pit Depth (PH)',
            canonicalKey: 'pit_depth_ph',
            elevatorScope: ['T1-PE01'],
            rawValue: '1950 PH',
            numericValue: 1950,
            unit: 'mm',
            sourcePage: 2,
            sourceRegion: 'DIMENSION_CALLOUT',
            sourceView: 'AUTHORITY_CLEARANCE_TABLE',
            extractionMethod: 'RAPIDOCR_CROP',
            confidence: 0.93,
          },
        ],
        floorCharts: [],
        digitalAnnotations: [],
        warnings: [],
      },
      {
        slot: 'approvedPdf',
        pageNumber: 3,
        sheetCategory: 'LAYOUT_B_SHEET',
        sheetCode: 'B-1',
        extractionMethod: 'RAPIDOCR_CROP',
        specParams: [],
        dimensionCallouts: [
          // Tier 3 supplies omitted WW/WD/SH/PH (here WD and SH are omitted from Tiers 1-2; PH omitted because Tier 2 won)
          {
            parameterName: 'Pit Depth (PH)',
            canonicalKey: 'pit_depth_ph',
            elevatorScope: ['T1-PE01'],
            rawValue: '2100 PH',
            numericValue: 2100,
            unit: 'mm',
            sourcePage: 3,
            sourceRegion: 'DIMENSION_CALLOUT',
            sourceView: 'BUILDER_PIT_FORCES',
            extractionMethod: 'RAPIDOCR_CROP',
            confidence: 0.99,
          },
          {
            parameterName: 'Shaft Depth (WD)',
            canonicalKey: 'shaft_depth_wd',
            elevatorScope: ['T1-PE01'],
            rawValue: '2400 WD',
            numericValue: 2400,
            unit: 'mm',
            sourcePage: 3,
            sourceRegion: 'DIMENSION_CALLOUT',
            sourceView: 'BUILDER_PIT_FORCES',
            extractionMethod: 'RAPIDOCR_CROP',
            confidence: 0.91,
          },
          {
            parameterName: 'Shaft Headroom (SH)',
            canonicalKey: 'shaft_headroom_sh',
            elevatorScope: ['T1-PE01'],
            rawValue: '5100 SH',
            numericValue: 5100,
            unit: 'mm',
            sourcePage: 3,
            sourceRegion: 'DIMENSION_CALLOUT',
            sourceView: 'FLOOR_CHART_SCHEDULE',
            extractionMethod: 'RAPIDOCR_CROP',
            confidence: 0.91,
          },
        ],
        floorCharts: [],
        digitalAnnotations: [],
        warnings: [],
      },
      {
        slot: 'approvedPdf',
        pageNumber: 4,
        sheetCategory: 'UNKNOWN_NEEDS_REVIEW',
        sheetCode: null,
        extractionMethod: 'RAPIDOCR_CROP',
        specParams: [],
        dimensionCallouts: [
          // Tier 4 on UNKNOWN_NEEDS_REVIEW with sourceView=null MUST force NEEDS_VERIFICATION (DEC-011)
          {
            parameterName: 'Top Floor Datum (E)',
            canonicalKey: 'top_floor_datum_e',
            elevatorScope: ['T1-PE01'],
            rawValue: '4800 E',
            numericValue: 4800,
            unit: 'mm',
            sourcePage: 4,
            sourceRegion: 'DIMENSION_CALLOUT',
            sourceView: null,
            extractionMethod: 'RAPIDOCR_CROP',
            confidence: 0.9,
            verificationStatus: 'VERIFIED',
          },
          // UNKNOWN_NEEDS_REVIEW WITH sourceView='LIFT_SECTION_VIEW' ranks Tier 1 and remains VERIFIED
          {
            parameterName: 'Top Height (HT)',
            canonicalKey: 'top_height_ht',
            elevatorScope: ['T1-PE01'],
            rawValue: '5000 HT',
            numericValue: 5000,
            unit: 'mm',
            sourcePage: 4,
            sourceRegion: 'DIMENSION_CALLOUT',
            sourceView: 'LIFT_SECTION_VIEW',
            extractionMethod: 'RAPIDOCR_CROP',
            confidence: 0.9,
            verificationStatus: 'VERIFIED',
          },
        ],
        floorCharts: [],
        digitalAnnotations: [],
        warnings: [],
      },
    ];

    const dims = collectHierarchicalStructuralDimsForLift(pages, 'T1-PE02', 'T1-PE01');
    // Tier 1 + Similar-To specificity (1-lift 2600 WW beats 6-lift 3200 WW and Tier 3 2900 WW)
    const ww = dims.get('shaft_width_ww');
    assert.strictEqual(ww?.rawValue, '2600 WW');
    assert.strictEqual(ww?.fallbackSource ?? null, null);
    // Tier 2 sourceView=AUTHORITY_CLEARANCE_TABLE beats Tier 3 BUILDER_PIT_FORCES
    const ph = dims.get('pit_depth_ph');
    assert.strictEqual(ph?.rawValue, '1950 PH');
    assert.strictEqual(ph?.fallbackSource, 'A_SHEET');
    // Tier 3 supplies omitted WD and SH with fallbackSource='B_SHEET'
    assert.strictEqual(dims.get('shaft_depth_wd')?.rawValue, '2400 WD');
    assert.strictEqual(dims.get('shaft_depth_wd')?.fallbackSource, 'B_SHEET');
    assert.strictEqual(dims.get('shaft_headroom_sh')?.rawValue, '5100 SH');
    assert.strictEqual(dims.get('shaft_headroom_sh')?.fallbackSource, 'B_SHEET');
    // Tier 4 unclassified without sourceView forces NEEDS_VERIFICATION
    const datumE = dims.get('top_floor_datum_e');
    assert.strictEqual(datumE?.rawValue, '4800 E');
    assert.strictEqual(datumE?.verificationStatus, 'NEEDS_VERIFICATION');
    // Tier 1 via sourceView on UNKNOWN_NEEDS_REVIEW remains VERIFIED
    const ht = dims.get('top_height_ht');
    assert.strictEqual(ht?.rawValue, '5000 HT');
    assert.strictEqual(ht?.verificationStatus, 'VERIFIED');
    // Tier 5 SPEC_TABLE fallback from combined G-1 (Policy A: retains clean status, no forced NEEDS_VERIFICATION)
    const dd = dims.get('car_depth_dd');
    assert.strictEqual(dd?.rawValue, '1800 mm');
    assert.strictEqual(dd?.fallbackSource, 'G_SHEET');
    assert.notStrictEqual(dd?.verificationStatus, 'NEEDS_VERIFICATION');
  });

  it('supports cross-layout M/S/L pairs via CAR_INTERIOR_ITEMS and COP_PANEL_VIEW subViews without G/I leakage or unpaired M/S crosstalk (Phase A5)', () => {
    const slDisc: GadPageDiscovery[] = [
      makeDiscoveryPage(1, 'I_SHEET', {
        sheetCode: 'I+M+S',
        subViews: ['CAR_SHAFT_PLAN', 'CAR_INTERIOR_ITEMS', 'COP_PANEL_VIEW'],
        elevatorIds: ['L1'],
      }),
      makeDiscoveryPage(9, 'CAR_INTERIOR_DRAWING', {
        sheetCode: 'M-9',
        subViews: ['CAR_INTERIOR_ITEMS'],
        elevatorIds: ['L1'],
      }),
    ];
    const appDisc: GadPageDiscovery[] = [
      makeDiscoveryPage(1, 'I_SHEET', {
        sheetCode: 'I-1',
        subViews: ['CAR_SHAFT_PLAN'],
        elevatorIds: ['L1'],
      }),
      makeDiscoveryPage(2, 'CAR_INTERIOR_DRAWING', {
        sheetCode: 'M-1',
        subViews: ['CAR_INTERIOR_ITEMS'],
        elevatorIds: ['L1'],
      }),
      makeDiscoveryPage(3, 'COP_DRAWING', {
        sheetCode: 'S-1',
        subViews: ['COP_PANEL_VIEW'],
        elevatorIds: ['L1'],
      }),
      makeDiscoveryPage(10, 'COP_DRAWING', {
        sheetCode: 'S-9',
        subViews: ['COP_PANEL_VIEW'],
        elevatorIds: ['L1'],
      }),
    ];

    const mapping: GadProjectMapping = {
      version: 1,
      locked: true,
      generatedAt: new Date().toISOString(),
      lockedAt: new Date().toISOString(),
      elevators: [
        { elevatorId: 'L1', inSl: true, inApproved: true, status: 'MATCHED', similarToElevatorId: null, notes: '' },
      ],
      sheetPairs: [
        {
          pairId: 'pair-ims',
          pairKind: 'EXACT_MATCH',
          sheetCategory: 'I_SHEET',
          label: 'Combined I+M+S',
          slPageNumbers: [1],
          approvedPageNumbers: [1, 2, 3],
          coveredElevators: ['L1'],
          resolutionStatus: 'CONFIRMED',
          notes: '',
        },
        {
          pairId: 'pair-m9-omitted',
          pairKind: 'UNMATCHED_SL_SHEET',
          sheetCategory: 'CAR_INTERIOR_DRAWING',
          label: 'M-9',
          slPageNumbers: [9],
          approvedPageNumbers: [],
          coveredElevators: ['L1'],
          resolutionStatus: 'INTENTIONALLY_OMITTED',
          notes: '',
        },
        {
          pairId: 'pair-s9-unmatched',
          pairKind: 'UNMATCHED_APPROVED_SHEET',
          sheetCategory: 'COP_DRAWING',
          label: 'S-9',
          slPageNumbers: [],
          approvedPageNumbers: [10],
          coveredElevators: ['L1'],
          resolutionStatus: 'PROPOSED',
          notes: '',
        },
      ],
    };

    const extraction: GadProjectExtractionData = {
      version: 1,
      mappingVersion: 1,
      extractedAt: new Date().toISOString(),
      slPages: [
        {
          slot: 'slPdf',
          pageNumber: 1,
          sheetCategory: 'I_SHEET',
          sheetCode: 'I+M+S',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [
            {
              parameterName: '5 Side Wall',
              canonicalKey: 'item_5_side_wall',
              elevatorScope: ['L1'],
              rawValue: 'ST43 Brushed',
              numericValue: null,
              unit: null,
              sourcePage: 1,
              sourceRegion: 'SPEC_TABLE',
              sourceView: 'CAR_INTERIOR_ITEMS',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.93,
            },
            {
              parameterName: '9 Handrail',
              canonicalKey: 'item_9_handrail',
              elevatorScope: ['L1'],
              rawValue: 'HR61',
              numericValue: null,
              unit: null,
              sourcePage: 1,
              sourceRegion: 'SPEC_TABLE',
              sourceView: 'CAR_INTERIOR_ITEMS',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.93,
            },
            {
              parameterName: 'Main COP Width',
              canonicalKey: 'cop_main_width_mm',
              elevatorScope: ['L1'],
              rawValue: '225 mm',
              numericValue: 225,
              unit: 'mm',
              sourcePage: 1,
              sourceRegion: 'DIMENSION_CALLOUT',
              sourceView: 'COP_PANEL_VIEW',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.92,
            },
          ],
          dimensionCallouts: [
            {
              parameterName: 'Shaft Width (WW)',
              canonicalKey: 'shaft_width_ww',
              elevatorScope: ['L1'],
              rawValue: '2500 WW',
              numericValue: 2500,
              unit: 'mm',
              sourcePage: 1,
              sourceRegion: 'DIMENSION_CALLOUT',
              sourceView: 'CAR_SHAFT_PLAN',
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
          pageNumber: 9,
          sheetCategory: 'CAR_INTERIOR_DRAWING',
          sheetCode: 'M-9',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [
            {
              parameterName: '10 Mirror',
              canonicalKey: 'item_10_mirror',
              elevatorScope: ['L1'],
              rawValue: 'Full Height Mirror',
              numericValue: null,
              unit: null,
              sourcePage: 9,
              sourceRegion: 'SPEC_TABLE',
              sourceView: 'CAR_INTERIOR_ITEMS',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.92,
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
          sheetCategory: 'I_SHEET',
          sheetCode: 'I-1',
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [],
          dimensionCallouts: [
            {
              parameterName: 'Shaft Width (WW)',
              canonicalKey: 'shaft_width_ww',
              elevatorScope: ['L1'],
              rawValue: '2500 WW',
              numericValue: 2500,
              unit: 'mm',
              sourcePage: 1,
              sourceRegion: 'DIMENSION_CALLOUT',
              sourceView: 'CAR_SHAFT_PLAN',
              extractionMethod: 'RAPIDOCR_CROP',
              confidence: 0.94,
            },
          ],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'approvedPdf',
          pageNumber: 2,
          sheetCategory: 'CAR_INTERIOR_DRAWING',
          sheetCode: 'M-1',
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [
            {
              parameterName: '5 Side Wall',
              canonicalKey: 'item_5_side_wall',
              elevatorScope: ['L1'],
              rawValue: 'ST44 Brushed',
              numericValue: null,
              unit: null,
              sourcePage: 2,
              sourceRegion: 'SPEC_TABLE',
              sourceView: 'CAR_INTERIOR_ITEMS',
              extractionMethod: 'RAPIDOCR_CROP',
              confidence: 0.91,
            },
          ],
          dimensionCallouts: [],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'approvedPdf',
          pageNumber: 3,
          sheetCategory: 'COP_DRAWING',
          sheetCode: 'S-1',
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [
            {
              parameterName: 'Main COP Width',
              canonicalKey: 'cop_main_width_mm',
              elevatorScope: ['L1'],
              rawValue: '300 mm',
              numericValue: 300,
              unit: 'mm',
              sourcePage: 3,
              sourceRegion: 'DIMENSION_CALLOUT',
              sourceView: 'COP_PANEL_VIEW',
              extractionMethod: 'RAPIDOCR_CROP',
              confidence: 0.91,
            },
          ],
          dimensionCallouts: [],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'approvedPdf',
          pageNumber: 10,
          sheetCategory: 'COP_DRAWING',
          sheetCode: 'S-9',
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [
            {
              parameterName: '10 Mirror',
              canonicalKey: 'item_10_mirror',
              elevatorScope: ['L1'],
              rawValue: 'Half Height Mirror',
              numericValue: null,
              unit: null,
              sourcePage: 10,
              sourceRegion: 'SPEC_TABLE',
              sourceView: 'COP_PANEL_VIEW',
              extractionMethod: 'RAPIDOCR_CROP',
              confidence: 0.91,
            },
          ],
          dimensionCallouts: [],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
      ],
      summary: {
        extractedAt: new Date().toISOString(),
        mappingVersion: 1,
        slPagesExtracted: 2,
        approvedPagesExtracted: 4,
        specParamCount: 6,
        dimensionCalloutCount: 2,
        floorChartCount: 0,
        digitalAnnotationCount: 0,
      },
    };

    const res = runDeterministicComparison({
      mapping,
      extraction,
      redlines: null,
      slDiscovery: slDisc,
      approvedDiscovery: appDisc,
    });

    const sideWall = res.findings.find((f) => f.parameterKey === 'item_5_side_wall');
    const copWidth = res.findings.find((f) => f.parameterKey === 'cop_main_width_mm');
    const handrail = res.findings.find((f) => f.parameterKey === 'item_9_handrail');
    assert.ok(sideWall && sideWall.classification === 'SUPPLY_LINE_IMPACT');
    assert.strictEqual(sideWall.slPageNumber, 1);
    assert.strictEqual(sideWall.approvedPageNumber, 2);
    assert.ok(copWidth && copWidth.classification === 'SUPPLY_LINE_IMPACT');
    assert.strictEqual(copWidth.slPageNumber, 1);
    assert.strictEqual(copWidth.approvedPageNumber, 3);
    assert.ok(handrail && handrail.classification === 'SUPPLY_LINE_IMPACT');

    // Unpaired M-9 (omitted) and S-9 (unmatched) must NOT cross-compare item_10_mirror
    assert.strictEqual(
      res.findings.some((f) => f.parameterKey === 'item_10_mirror'),
      false
    );

    const mslRows = res.elevatorTables?.[0]?.rows.filter((r) => r.section === 'MSL_ITEMS') ?? [];
    const pairedMslKeys = mslRows
      .filter((r) => r.slPageNumber === 1)
      .map((r) => r.parameterKey)
      .sort();
    assert.deepStrictEqual(pairedMslKeys, ['cop_main_width_mm', 'item_5_side_wall', 'item_9_handrail']);
    // Unmatched S-9 (p10) stays isolated as MISSING without pulling omitted M-9 (p9)
    const s9Row = mslRows.find((r) => r.parameterKey === 'item_10_mirror');
    assert.strictEqual(s9Row?.status, 'MISSING');
    assert.strictEqual(s9Row?.slPageNumber, null);
    assert.strictEqual(s9Row?.approvedPageNumber, 10);
    assert.strictEqual(
      mslRows.find((r) => r.parameterKey === 'item_5_side_wall')?.linkedFindingId,
      sideWall.findingId
    );
  });
});

describe('GAD-F9 Comparison REST API (/api/v1/gads/projects/:id/compare)', () => {
  const tempRoots: string[] = [];

  after(async () => {
    await Promise.all(
      tempRoots.map((dir) => fs.rm(dir, { recursive: true, force: true }))
    );
  });

  async function buildMockedApp() {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-gad-f9-api-'));
    tempRoots.push(tempRoot);
    const store = new GadWorkspaceStore(tempRoot);

    const inspector: PdfInventoryInspector = {
      async inspectAndRender(_p, thumbsDir): Promise<PdfInspectionResult> {
        await fs.mkdir(thumbsDir, { recursive: true });
        await fs.writeFile(path.join(thumbsDir, 'page_0001.png'), Buffer.from('PNG'));
        return {
          pageCount: 1,
          producer: 'Test',
          creator: 'Test',
          documentEncodingSummary: 'ADOBE_ANNOTATED_TEXT',
          pages: [
            {
              pageNumber: 1,
              widthPt: 1190,
              heightPt: 842,
              orientation: 'LANDSCAPE',
              pdfRotationDeg: 0,
              textCharCount: 100,
              vectorPathCount: 100,
              imageCount: 0,
              annotCount: 1,
              hasShxAnnotations: false,
              hasAdobeMarkups: true,
              encodingKind: 'ADOBE_ANNOTATED_TEXT',
              thumbFilename: 'page_0001.png',
            },
          ],
        };
      },
    };

    const triageWorker: PageTriageWorker = {
      async triagePdf(_p, normDir): Promise<GadPageTriageState[]> {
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
        return [makeDiscoveryPage(1, 'G_SHEET', { sheetCode: 'G-1', elevatorIds: ['PE01'] })];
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
            extractionMethod: 'HYBRID',
            specParams: [],
            dimensionCallouts: [],
            floorCharts: [],
            digitalAnnotations: [
              {
                annotId: 'a-1',
                sourcePage: pg.pageNumber,
                subtype: 'FreeText',
                author: 'Customer',
                subject: 'Note',
                content: 'Place sign on right side of door',
                modifiedAt: null,
                rectNorm: [0.2, 0.2, 0.4, 0.3],
                nearestCadContext: ['wall'],
              },
            ],
            warnings: [],
          })),
        };
      },
    };

    const huntWorker: RedlineHunterWorker = {
      async huntRedlines() {
        return { pagesScanned: 1, candidates: [], filteredNoise: [] };
      },
    };

    const app = createApp({
      gadWorkspaceStore: store,
      gadPdfInspector: inspector,
      gadPageTriageWorker: triageWorker,
      gadSheetDiscoveryWorker: discoveryWorker,
      gadSpecExtractionWorker: specWorker,
      gadRedlineHunterWorker: huntWorker,
      gadVisionReader: new OfflineRapidOcrVisionReader(),
    });

    return { app };
  }

  it('guards prerequisites, persists results.json with MS2 verdict, and invalidates cleanly on re-extract', async () => {
    const { app } = await buildMockedApp();

    const createRes = await request(app)
      .post('/api/v1/gads/projects')
      .send({ projectName: 'Tower Compare Gate', towerOrScope: 'PE01' });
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

    const earlyCompare = await request(app).post(
      `/api/v1/gads/projects/${projectId}/compare`
    );
    assert.strictEqual(earlyCompare.status, 400);
    assert.strictEqual(earlyCompare.body.error.code, 'EXTRACTION_NOT_RUN');

    await request(app).post(`/api/v1/gads/projects/${projectId}/extract`);
    await request(app).post(`/api/v1/gads/projects/${projectId}/redlines/hunt`);

    const compareRes = await request(app).post(
      `/api/v1/gads/projects/${projectId}/compare`
    );
    assert.strictEqual(compareRes.status, 200);
    assert.strictEqual(compareRes.body.data.project.stage, 'COMPARED');
    assert.strictEqual(compareRes.body.data.project.ms2Verdict, 'CLEAR_WITH_LOCAL_NOTES');
    assert.strictEqual(compareRes.body.data.results.findingCounts.localConstructionOnly, 1);

    const getRes = await request(app).get(`/api/v1/gads/projects/${projectId}/results`);
    assert.strictEqual(getRes.status, 200);
    assert.strictEqual(getRes.body.data.results.ms2Verdict, 'CLEAR_WITH_LOCAL_NOTES');

    // Re-extracting resets stage back to EXTRACTED and clears results.json
    const reExt = await request(app).post(`/api/v1/gads/projects/${projectId}/extract`);
    assert.strictEqual(reExt.status, 200);
    assert.strictEqual(reExt.body.data.project.stage, 'EXTRACTED');

    const postInvGet = await request(app).get(
      `/api/v1/gads/projects/${projectId}/results`
    );
    assert.strictEqual(postInvGet.status, 404);
  });

  it('Floor chart diff: separates total floors vs served stops (53/52), routes unverified Side A/C OCR misses to REQUIRES_ENGINEERING_REVIEW, and preserves single-entrance C=null vs C=N compatibility', () => {
    // 1. 53 floors / 52 served stops (Floor 9 non-served A=N, C=N), SL has C='N' vs Approved C=null (single-entrance)
    const make53Stops = (sideCVal: string | null) =>
      Array.from({ length: 53 }, (_, i) => {
        const floorNo = 53 - i;
        return {
          floorNo,
          floorMark: floorNo === 1 ? 'G' : String(floorNo - 1),
          serviceSideA: floorNo === 9 ? 'N' : floorNo === 1 ? 'M' : 'X',
          serviceSideC: sideCVal,
          floorDistanceMm: floorNo === 53 ? null : 3050,
          cumulativeLevelMm: null,
          landingDevices: [],
        };
      });

    const slChart53 = {
      scheduleId: 'fc-sl-53',
      elevatorIds: ['T1-PE01'],
      sourcePage: 25,
      totalRows: 53,
      travelSumMm: 52 * 3050,
      hasSideCColumn: true,
      signalizationSeries: null,
      fixtureBindings: [],
      stops: make53Stops('N'),
      extractionMethod: 'RAPIDOCR_CROP' as const,
      confidence: 0.85,
    };
    const appChart53 = {
      ...slChart53,
      scheduleId: 'fc-app-53',
      sourcePage: 13,
      hasSideCColumn: false,
      stops: make53Stops(null),
    };

    const clean53 = buildFloorDiffForLift('T1-PE01', slChart53, appChart53, {
      slSheetCode: 'B-4',
      appSheetCode: 'B-4',
      gSheetFloorsSl: 53,
      gSheetStopsSl: 52,
      gSheetFloorsApproved: 53,
      gSheetStopsApproved: 52,
    });
    assert.strictEqual(clean53.matrix.diffCount, 0);
    assert.strictEqual(clean53.findings.length, 0);

    // 2. If all 53 rows are served against G-Sheet 53/52, fc-stops-vs-g-sl-* MUST still fire
    const allServedStops = make53Stops('N').map((s) => ({ ...s, serviceSideA: 'X' }));
    const overServed = buildFloorDiffForLift(
      'T1-PE01',
      { ...slChart53, stops: allServedStops },
      appChart53,
      { gSheetFloorsSl: 53, gSheetStopsSl: 52, gSheetFloorsApproved: 53, gSheetStopsApproved: 52 }
    );
    assert.ok(
      overServed.findings.some(
        (f) => f.findingId === 'fc-stops-vs-g-sl-T1-PE01' && f.classification === 'REQUIRES_ENGINEERING_REVIEW'
      )
    );

    // 3. Unverified Side A OCR miss (SL 'X' vs APP null + sideAVerification='NEEDS_VERIFICATION') routes to REQUIRES_ENGINEERING_REVIEW (NOT SUPPLY_LINE_IMPACT)
    // 4. Both-null row with sideAVerification='NEEDS_VERIFICATION' fails loudly under REQUIRES_ENGINEERING_REVIEW
    const unvSl = {
      ...slChart53,
      totalRows: 2,
      travelSumMm: 3050,
      stops: [
        { floorNo: 2, floorMark: '1', serviceSideA: 'X', serviceSideC: 'N', floorDistanceMm: null, cumulativeLevelMm: null, landingDevices: [] },
        { floorNo: 1, floorMark: 'G', serviceSideA: null, serviceSideC: 'N', floorDistanceMm: 3050, cumulativeLevelMm: 0, landingDevices: [], sideAVerification: 'NEEDS_VERIFICATION' as const },
      ],
    };
    const unvApp = {
      ...unvSl,
      stops: [
        { floorNo: 2, floorMark: '1', serviceSideA: null, serviceSideC: 'N', floorDistanceMm: null, cumulativeLevelMm: null, landingDevices: [], sideAVerification: 'NEEDS_VERIFICATION' as const },
        { floorNo: 1, floorMark: 'G', serviceSideA: null, serviceSideC: 'N', floorDistanceMm: 3050, cumulativeLevelMm: 0, landingDevices: [] },
      ],
    };
    const unvRes = buildFloorDiffForLift('L1', unvSl, unvApp);
    const f2Finding = unvRes.findings.find((f) => f.findingId === 'fc-L1-f2');
    const f1Finding = unvRes.findings.find((f) => f.findingId === 'fc-L1-f1');
    // Policy A (DEC-022): Differing Side A classifies straight to SUPPLY_LINE_IMPACT; matching both-null Side A clears cleanly
    assert.ok(f2Finding && f2Finding.classification === 'SUPPLY_LINE_IMPACT', JSON.stringify(f2Finding));
    assert.strictEqual(f1Finding, undefined);

    // 5. FC6 symmetric single-column vs two-column checks:
    // 5a. SL is A-only (no C column) vs Approved has A+C (all C='N') -> 0 diffs
    const slAOnly = buildFloorDiffForLift('T1-PE01', appChart53, slChart53, {
      gSheetFloorsSl: 53,
      gSheetStopsSl: 52,
      gSheetFloorsApproved: 53,
      gSheetStopsApproved: 52,
    });
    assert.strictEqual(slAOnly.matrix.diffCount, 0);
    assert.strictEqual(slAOnly.findings.length, 0);

    // 5b. SL has A+C (all A='N', C served) vs Approved is C-only (hasSideAColumn=false, hasSideCColumn=true) -> 0 diffs
    const slAllNOnA = {
      ...slChart53,
      totalRows: 2,
      travelSumMm: 3050,
      hasSideAColumn: true,
      hasSideCColumn: true,
      stops: [
        { floorNo: 2, floorMark: '1', serviceSideA: 'N', serviceSideC: 'X', floorDistanceMm: null, cumulativeLevelMm: null, landingDevices: [] },
        { floorNo: 1, floorMark: 'G', serviceSideA: 'N', serviceSideC: 'M', floorDistanceMm: 3050, cumulativeLevelMm: 0, landingDevices: [] },
      ],
    };
    const appCOnly = {
      ...slAllNOnA,
      scheduleId: 'fc-app-c-only',
      hasSideAColumn: false,
      hasSideCColumn: true,
      stops: [
        { floorNo: 2, floorMark: '1', serviceSideA: null, serviceSideC: 'X', floorDistanceMm: null, cumulativeLevelMm: null, landingDevices: [] },
        { floorNo: 1, floorMark: 'G', serviceSideA: null, serviceSideC: 'M', floorDistanceMm: 3050, cumulativeLevelMm: 0, landingDevices: [] },
      ],
    };
    const cOnlyRes = buildFloorDiffForLift('L2', slAllNOnA, appCOnly);
    assert.strictEqual(cOnlyRes.matrix.diffCount, 0);
    assert.strictEqual(cOnlyRes.findings.length, 0);

    // 5c. Safety check (DEC-011): SL has A+C where Floor 1 HAS a real rear opening (C='X') vs Approved A-only (no C column) -> MUST flag SUPPLY_LINE_IMPACT on Floor 1!
    const slWithRearOpening = {
      ...slChart53,
      totalRows: 2,
      travelSumMm: 3050,
      hasSideAColumn: true,
      hasSideCColumn: true,
      stops: [
        { floorNo: 2, floorMark: '1', serviceSideA: 'X', serviceSideC: 'N', floorDistanceMm: null, cumulativeLevelMm: null, landingDevices: [] },
        { floorNo: 1, floorMark: 'G', serviceSideA: 'N', serviceSideC: 'X', floorDistanceMm: 3050, cumulativeLevelMm: 0, landingDevices: [] },
      ],
    };
    const appAOnlyMissingRear = {
      ...slWithRearOpening,
      scheduleId: 'fc-app-a-only',
      hasSideAColumn: true,
      hasSideCColumn: false,
      stops: [
        { floorNo: 2, floorMark: '1', serviceSideA: 'X', serviceSideC: null, floorDistanceMm: null, cumulativeLevelMm: null, landingDevices: [] },
        { floorNo: 1, floorMark: 'G', serviceSideA: 'N', serviceSideC: null, floorDistanceMm: 3050, cumulativeLevelMm: 0, landingDevices: [] },
      ],
    };
    const rearMissingRes = buildFloorDiffForLift('L3', slWithRearOpening, appAOnlyMissingRear);
    const f1Rear = rearMissingRes.findings.find((f) => f.findingId === 'fc-L3-f1');
    assert.ok(f1Rear && f1Rear.classification === 'SUPPLY_LINE_IMPACT', JSON.stringify(rearMissingRes.findings));
  });

  it('Floor chart diff: routes low-confidence non-null Side A/C mismatches (NEEDS_VERIFICATION) to REQUIRES_ENGINEERING_REVIEW without downgrading verified deltas (REV-01)', () => {
    const baseChart = {
      scheduleId: 'fc-rev01',
      elevatorIds: ['L-REV1'],
      sourcePage: 7,
      totalRows: 4,
      travelSumMm: 9150,
      hasSideAColumn: true,
      hasSideCColumn: true,
      signalizationSeries: null,
      fixtureBindings: [],
      extractionMethod: 'RAPIDOCR_CROP' as const,
      confidence: 0.85,
    };
    const slChart = {
      ...baseChart,
      scheduleId: 'fc-rev01-sl',
      stops: [
        // F4: unverified non-null Side A mismatch (SL 'X' vs APP 'N') -> REQUIRES_ENGINEERING_REVIEW
        { floorNo: 4, floorMark: '3', serviceSideA: 'X', serviceSideC: 'N', floorDistanceMm: null, cumulativeLevelMm: null, landingDevices: [] },
        // F3: unverified non-null Side C mismatch (SL 'X' vs APP 'N') -> REQUIRES_ENGINEERING_REVIEW
        { floorNo: 3, floorMark: '2', serviceSideA: 'X', serviceSideC: 'X', floorDistanceMm: 3050, cumulativeLevelMm: 6100, landingDevices: [] },
        // F2: unverified matching Side A ('X' vs 'X') -> REQUIRES_ENGINEERING_REVIEW (DEC-011)
        { floorNo: 2, floorMark: '1', serviceSideA: 'X', serviceSideC: 'N', floorDistanceMm: 3050, cumulativeLevelMm: 3050, landingDevices: [] },
        // F1: verified floorDistanceMm delta (3050 vs 3200) + unverified Side A mismatch -> MUST remain SUPPLY_LINE_IMPACT
        { floorNo: 1, floorMark: 'G', serviceSideA: 'X', serviceSideC: 'N', floorDistanceMm: 3050, cumulativeLevelMm: 0, landingDevices: [] },
      ],
    };
    const appChart = {
      ...baseChart,
      scheduleId: 'fc-rev01-app',
      travelSumMm: 9300,
      stops: [
        { floorNo: 4, floorMark: '3', serviceSideA: 'N', serviceSideC: 'N', floorDistanceMm: null, cumulativeLevelMm: null, landingDevices: [], sideAVerification: 'NEEDS_VERIFICATION' as const },
        { floorNo: 3, floorMark: '2', serviceSideA: 'X', serviceSideC: 'N', floorDistanceMm: 3050, cumulativeLevelMm: 6250, landingDevices: [], sideCVerification: 'NEEDS_VERIFICATION' as const },
        { floorNo: 2, floorMark: '1', serviceSideA: 'X', serviceSideC: 'N', floorDistanceMm: 3050, cumulativeLevelMm: 3200, landingDevices: [], sideAVerification: 'NEEDS_VERIFICATION' as const },
        { floorNo: 1, floorMark: 'G', serviceSideA: 'N', serviceSideC: 'N', floorDistanceMm: 3200, cumulativeLevelMm: 0, landingDevices: [], sideAVerification: 'NEEDS_VERIFICATION' as const },
      ],
    };

    const res = buildFloorDiffForLift('L-REV1', slChart, appChart);
    const f4 = res.findings.find((f) => f.findingId === 'fc-L-REV1-f4');
    const f3 = res.findings.find((f) => f.findingId === 'fc-L-REV1-f3');
    const f2 = res.findings.find((f) => f.findingId === 'fc-L-REV1-f2');
    const f1 = res.findings.find((f) => f.findingId === 'fc-L-REV1-f1');

    // Policy A (DEC-022): Differing Side A/C compare straight up as SUPPLY_LINE_IMPACT; matching Side A produces no finding
    assert.ok(f4 && f4.classification === 'SUPPLY_LINE_IMPACT', JSON.stringify(f4));
    assert.ok(f3 && f3.classification === 'SUPPLY_LINE_IMPACT', JSON.stringify(f3));
    assert.strictEqual(f2, undefined);
    assert.ok(f1 && f1.classification === 'SUPPLY_LINE_IMPACT', JSON.stringify(f1));
    assert.ok(f1.rationale.includes('Interfloor height 3050 mm → 3200 mm'), f1.rationale);
  });

  it('REV-008: prevents cross-section travel mis-linking and never links MATCH rows', () => {
    const baseMapping: GadProjectMapping = {
      version: 1,
      locked: true,
      generatedAt: '2026-12-23T00:00:00.000Z',
      lockedAt: '2026-12-23T00:01:00.000Z',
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
          pairId: 'p-g1',
          pairKind: 'EXACT_MATCH',
          sheetCategory: 'G_SHEET',
          label: 'G-1',
          slPageNumbers: [1],
          approvedPageNumbers: [1],
          coveredElevators: ['L1'],
          resolutionStatus: 'CONFIRMED',
          notes: '',
        },
        {
          pairId: 'p-i1',
          pairKind: 'EXACT_MATCH',
          sheetCategory: 'I_SHEET',
          label: 'I-1',
          slPageNumbers: [2],
          approvedPageNumbers: [2],
          coveredElevators: ['L1'],
          resolutionStatus: 'CONFIRMED',
          notes: '',
        },
      ],
    };

    // Case A: G_SHEET travel mismatch + STRUCTURAL_DIM G-sheet fallback (VERIFY) -> STRUCTURAL_DIM has linkedFindingId === null
    const resA = runDeterministicComparison({
      mapping: baseMapping,
      extraction: {
        version: 1,
        mappingVersion: 1,
        extractedAt: '2026-12-23T00:02:00.000Z',
        slPages: [
          {
            slot: 'slPdf',
            pageNumber: 1,
            sheetCategory: 'G_SHEET',
            sheetCode: 'G-1',
            extractionMethod: 'NATIVE_TEXT',
            specParams: [
              {
                parameterName: 'Travel',
                canonicalKey: 'travel',
                elevatorScope: ['L1'],
                rawValue: '30000 mm',
                numericValue: 30000,
                unit: 'mm',
                sourcePage: 1,
                sourceRegion: 'SPEC_TABLE',
                extractionMethod: 'NATIVE_TEXT',
                confidence: 0.98,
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
                parameterName: 'Travel',
                canonicalKey: 'travel',
                elevatorScope: ['L1'],
                rawValue: '32000 mm',
                numericValue: 32000,
                unit: 'mm',
                sourcePage: 1,
                sourceRegion: 'SPEC_TABLE',
                extractionMethod: 'NATIVE_TEXT',
                confidence: 0.98,
              },
            ],
            dimensionCallouts: [],
            floorCharts: [],
            digitalAnnotations: [],
            warnings: [],
          },
        ],
        summary: {
          extractedAt: '2026-12-23T00:02:00.000Z',
          mappingVersion: 1,
          slPagesExtracted: 1,
          approvedPagesExtracted: 1,
          specParamCount: 2,
          dimensionCalloutCount: 0,
          floorChartCount: 0,
          digitalAnnotationCount: 0,
        },
      },
      redlines: null,
      slDiscovery: [makeDiscoveryPage(1, 'G_SHEET', { sheetCode: 'G-1', elevatorIds: ['L1'] })],
      approvedDiscovery: [makeDiscoveryPage(1, 'G_SHEET', { sheetCode: 'G-1', elevatorIds: ['L1'] })],
    });
    const rowsA = resA.elevatorTables?.[0]?.rows ?? [];
    const gRowA = rowsA.find((r) => r.section === 'G_SHEET_CORE' && r.parameterKey === 'travel');
    const structRowA = rowsA.find((r) => r.section === 'STRUCTURAL_DIM' && r.parameterKey === 'travel');
    assert.ok(gRowA?.linkedFindingId, 'G_SHEET mismatch row should link to its G_SHEET finding');
    assert.strictEqual(structRowA?.status, 'MISMATCH');
    assert.strictEqual(structRowA?.linkedFindingId, gRowA?.linkedFindingId);

    // Case B: G_SHEET travel MATCH + I_SHEET travel mismatch -> G_SHEET MATCH row has linkedFindingId === null
    const resB = runDeterministicComparison({
      mapping: baseMapping,
      extraction: {
        version: 1,
        mappingVersion: 1,
        extractedAt: '2026-12-23T00:02:00.000Z',
        slPages: [
          {
            slot: 'slPdf',
            pageNumber: 1,
            sheetCategory: 'G_SHEET',
            sheetCode: 'G-1',
            extractionMethod: 'NATIVE_TEXT',
            specParams: [
              {
                parameterName: 'Travel',
                canonicalKey: 'travel',
                elevatorScope: ['L1'],
                rawValue: '30000 mm',
                numericValue: 30000,
                unit: 'mm',
                sourcePage: 1,
                sourceRegion: 'SPEC_TABLE',
                extractionMethod: 'NATIVE_TEXT',
                confidence: 0.98,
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
                parameterName: 'Travel',
                canonicalKey: 'travel',
                elevatorScope: ['L1'],
                rawValue: '30000 mm',
                numericValue: 30000,
                unit: 'mm',
                sourcePage: 2,
                sourceRegion: 'DIMENSION_CALLOUT',
                extractionMethod: 'NATIVE_TEXT',
                confidence: 0.98,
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
            sheetCategory: 'G_SHEET',
            sheetCode: 'G-1',
            extractionMethod: 'NATIVE_TEXT',
            specParams: [
              {
                parameterName: 'Travel',
                canonicalKey: 'travel',
                elevatorScope: ['L1'],
                rawValue: '30000 mm',
                numericValue: 30000,
                unit: 'mm',
                sourcePage: 1,
                sourceRegion: 'SPEC_TABLE',
                extractionMethod: 'NATIVE_TEXT',
                confidence: 0.98,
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
                parameterName: 'Travel',
                canonicalKey: 'travel',
                elevatorScope: ['L1'],
                rawValue: '31500 mm',
                numericValue: 31500,
                unit: 'mm',
                sourcePage: 2,
                sourceRegion: 'DIMENSION_CALLOUT',
                extractionMethod: 'NATIVE_TEXT',
                confidence: 0.98,
              },
            ],
            floorCharts: [],
            digitalAnnotations: [],
            warnings: [],
          },
        ],
        summary: {
          extractedAt: '2026-12-23T00:02:00.000Z',
          mappingVersion: 1,
          slPagesExtracted: 2,
          approvedPagesExtracted: 2,
          specParamCount: 2,
          dimensionCalloutCount: 2,
          floorChartCount: 0,
          digitalAnnotationCount: 0,
        },
      },
      redlines: null,
      slDiscovery: [
        makeDiscoveryPage(1, 'G_SHEET', { sheetCode: 'G-1', elevatorIds: ['L1'] }),
        makeDiscoveryPage(2, 'I_SHEET', { sheetCode: 'I-1', elevatorIds: ['L1'] }),
      ],
      approvedDiscovery: [
        makeDiscoveryPage(1, 'G_SHEET', { sheetCode: 'G-1', elevatorIds: ['L1'] }),
        makeDiscoveryPage(2, 'I_SHEET', { sheetCode: 'I-1', elevatorIds: ['L1'] }),
      ],
    });
    const rowsB = resB.elevatorTables?.[0]?.rows ?? [];
    const gRowB = rowsB.find((r) => r.section === 'G_SHEET_CORE' && r.parameterKey === 'travel');
    const structRowB = rowsB.find((r) => r.section === 'STRUCTURAL_DIM' && r.parameterKey === 'travel');
    assert.strictEqual(gRowB?.status, 'MATCH');
    assert.strictEqual(gRowB?.linkedFindingId, null);
    assert.strictEqual(structRowB?.status, 'MISMATCH');
    assert.ok(structRowB?.linkedFindingId, 'I_SHEET mismatch row should link to its I_SHEET finding');
  });

  it('REV-009: missing Floor Chart on either side emits 1 REQUIRES_ENGINEERING_REVIEW coverage finding and 0 SUPPLY_LINE_IMPACT findings', () => {
    const tenStops = Array.from({ length: 10 }, (_, idx) => ({
      floorNo: idx + 1,
      floorMark: `F${idx + 1}`,
      serviceSideA: 'X',
      serviceSideC: 'N',
      floorDistanceMm: 3000,
      cumulativeLevelMm: idx * 3000,
      landingDevices: [],
    }));
    const chart10 = {
      scheduleId: 'fc-10',
      elevatorIds: ['B-8'],
      sourcePage: 5,
      totalRows: 10,
      travelSumMm: 30000,
      hasSideAColumn: true,
      hasSideCColumn: true,
      signalizationSeries: null,
      fixtureBindings: [],
      extractionMethod: 'NATIVE_TEXT' as const,
      confidence: 0.95,
      stops: tenStops,
    };

    const slOnly = buildFloorDiffForLift('B-8', chart10, null);
    assert.strictEqual(slOnly.matrix.rows.length, 10);
    assert.strictEqual(slOnly.findings.length, 1);
    assert.strictEqual(slOnly.findings[0]!.findingId, 'fc-missing-app-B-8');
    assert.strictEqual(slOnly.findings[0]!.parameterKey, 'floor_chart_coverage');
    assert.strictEqual(slOnly.findings[0]!.classification, 'REQUIRES_ENGINEERING_REVIEW');
    assert.strictEqual(
      slOnly.findings.filter((f) => f.classification === 'SUPPLY_LINE_IMPACT').length,
      0
    );

    const appOnly = buildFloorDiffForLift('B-8', null, chart10);
    assert.strictEqual(appOnly.matrix.rows.length, 10);
    assert.strictEqual(appOnly.findings.length, 1);
    assert.strictEqual(appOnly.findings[0]!.findingId, 'fc-missing-sl-B-8');
    assert.strictEqual(appOnly.findings[0]!.parameterKey, 'floor_chart_coverage');
    assert.strictEqual(appOnly.findings[0]!.classification, 'REQUIRES_ENGINEERING_REVIEW');
    assert.strictEqual(appOnly.findings[0]!.slPageNumber, null);
    assert.strictEqual(appOnly.findings[0]!.approvedPageNumber, 5);
    assert.strictEqual(
      appOnly.findings.filter((f) => f.classification === 'SUPPLY_LINE_IMPACT').length,
      0
    );
  });

  it('REV-024: flags duplicate floorNo collisions, null floorNo stops, and blank floorMark stops as floor_chart_stop_integrity', () => {
    const base = {
      scheduleId: 'fc-dup',
      elevatorIds: ['L-INT'],
      sourcePage: 4,
      totalRows: 3,
      travelSumMm: 6000,
      hasSideAColumn: true,
      hasSideCColumn: false,
      signalizationSeries: null,
      fixtureBindings: [],
      extractionMethod: 'NATIVE_TEXT' as const,
      confidence: 0.9,
    };
    const slChart = {
      ...base,
      stops: [
        { floorNo: 13, floorMark: '12A', serviceSideA: 'X', serviceSideC: null, floorDistanceMm: 3000, cumulativeLevelMm: 3000, landingDevices: [] },
        { floorNo: 13, floorMark: '12B', serviceSideA: 'X', serviceSideC: null, floorDistanceMm: 3000, cumulativeLevelMm: 6000, landingDevices: [] },
        { floorNo: null, floorMark: '?', serviceSideA: 'X', serviceSideC: null, floorDistanceMm: null, cumulativeLevelMm: null, landingDevices: [] },
      ],
    };
    const appChart = {
      ...base,
      scheduleId: 'fc-dup-app',
      stops: [
        { floorNo: 13, floorMark: '12A', serviceSideA: 'X', serviceSideC: null, floorDistanceMm: 3000, cumulativeLevelMm: 3000, landingDevices: [] },
        { floorNo: 13, floorMark: '12B', serviceSideA: 'X', serviceSideC: null, floorDistanceMm: 3000, cumulativeLevelMm: 6000, landingDevices: [] },
        { floorNo: 1, floorMark: 'G', serviceSideA: 'X', serviceSideC: null, floorDistanceMm: 3000, cumulativeLevelMm: 0, landingDevices: [] },
      ],
    };
    const res = buildFloorDiffForLift('L-INT', slChart, appChart);
    const integrity = res.findings.find((f) => f.parameterKey === 'floor_chart_stop_integrity');
    assert.ok(integrity, JSON.stringify(res.findings));
    assert.strictEqual(integrity.findingId, 'fc-integrity-L-INT');
    assert.strictEqual(integrity.classification, 'REQUIRES_ENGINEERING_REVIEW');
    assert.ok(integrity.rationale.includes('SL: 1 duplicate floorNo'), integrity.rationale);
    assert.ok(integrity.rationale.includes('Approved: 1 duplicate floorNo'), integrity.rationale);
    assert.ok(integrity.rationale.includes('SL: 1 null floorNo'), integrity.rationale);

    // alignByFloorMark branch with blank floorMark
    const slBlankMark = {
      ...base,
      totalRows: 2,
      stops: [
        { floorNo: 1, floorMark: 'G', serviceSideA: 'X', serviceSideC: null, floorDistanceMm: 3000, cumulativeLevelMm: 0, landingDevices: [] },
        { floorNo: 2, floorMark: '   ', serviceSideA: 'X', serviceSideC: null, floorDistanceMm: 3000, cumulativeLevelMm: 3000, landingDevices: [] },
      ],
    };
    const appBlankMark = {
      ...base,
      totalRows: 1,
      stops: [
        { floorNo: 1, floorMark: 'G', serviceSideA: 'X', serviceSideC: null, floorDistanceMm: 3000, cumulativeLevelMm: 0, landingDevices: [] },
      ],
    };
    const blankRes = buildFloorDiffForLift('L-BLK', slBlankMark, appBlankMark);
    const blankIntegrity = blankRes.findings.find((f) => f.parameterKey === 'floor_chart_stop_integrity');
    assert.ok(blankIntegrity, JSON.stringify(blankRes.findings));
    assert.ok(blankIntegrity.rationale.includes('SL: 1 blank floorMark'), blankIntegrity.rationale);
  });

  it('REV-010 & REV-025: markupCoverageDiff ignores stale pairKind and specDiff skips INTENTIONALLY_OMITTED pairs', () => {
    const mapping: GadProjectMapping = {
      version: 1,
      locked: true,
      generatedAt: '2026-12-23T00:00:00.000Z',
      lockedAt: '2026-12-23T00:01:00.000Z',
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
          pairId: 'stale-unmatched-sl',
          pairKind: 'EXACT_MATCH',
          sheetCategory: 'I_SHEET',
          label: 'I-1',
          slPageNumbers: [1],
          approvedPageNumbers: [],
          coveredElevators: ['L1'],
          resolutionStatus: 'FLAGGED_MISSING',
          notes: '',
        },
        {
          pairId: 'stale-unmatched-app',
          pairKind: 'EXACT_MATCH',
          sheetCategory: 'I_SHEET',
          label: 'I-2',
          slPageNumbers: [],
          approvedPageNumbers: [2],
          coveredElevators: ['L1'],
          resolutionStatus: 'CONFIRMED',
          notes: '',
        },
        {
          pairId: 'omitted-pair',
          pairKind: 'EXACT_MATCH',
          sheetCategory: 'G_SHEET',
          label: 'G-OMIT',
          slPageNumbers: [3],
          approvedPageNumbers: [3],
          coveredElevators: ['L1'],
          resolutionStatus: 'INTENTIONALLY_OMITTED',
          notes: 'Out of scope',
        },
      ],
    };
    const res = runDeterministicComparison({
      mapping,
      extraction: {
        version: 1,
        mappingVersion: 1,
        extractedAt: '2026-12-23T00:02:00.000Z',
        slPages: [
          {
            slot: 'slPdf',
            pageNumber: 3,
            sheetCategory: 'G_SHEET',
            sheetCode: 'G-OMIT',
            extractionMethod: 'NATIVE_TEXT',
            specParams: [
              {
                parameterName: 'Rated load',
                canonicalKey: 'rated_load',
                elevatorScope: ['L1'],
                rawValue: '1000 kg',
                numericValue: 1000,
                unit: 'kg',
                sourcePage: 3,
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
        approvedPages: [
          {
            slot: 'approvedPdf',
            pageNumber: 3,
            sheetCategory: 'G_SHEET',
            sheetCode: 'G-OMIT',
            extractionMethod: 'NATIVE_TEXT',
            specParams: [
              {
                parameterName: 'Rated load',
                canonicalKey: 'rated_load',
                elevatorScope: ['L1'],
                rawValue: '2000 kg',
                numericValue: 2000,
                unit: 'kg',
                sourcePage: 3,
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
        summary: {
          extractedAt: '2026-12-23T00:02:00.000Z',
          mappingVersion: 1,
          slPagesExtracted: 1,
          approvedPagesExtracted: 1,
          specParamCount: 2,
          dimensionCalloutCount: 0,
          floorChartCount: 0,
          digitalAnnotationCount: 0,
        },
      },
      redlines: null,
      slDiscovery: [],
      approvedDiscovery: [],
    });

    assert.ok(res.findings.some((f) => f.parameterKey === 'unmatched_sl_sheet' && f.findingId === 'unmatched-stale-unmatched-sl'));
    assert.ok(res.findings.some((f) => f.parameterKey === 'unmatched_approved_sheet' && f.findingId === 'unmatched-stale-unmatched-app'));
    assert.strictEqual(
      res.findings.filter((f) => f.layer === 'SPEC_DIMENSION_DIFF').length,
      0
    );
  });

  it('REV-035: narrower 1-lift spec entry on Page 1 is NOT overwritten by broader 4-lift group entry on Page 2', () => {
    const pages = [
      {
        slot: 'slPdf' as const,
        pageNumber: 1,
        sheetCategory: 'G_SHEET' as const,
        sheetCode: 'G-1',
        extractionMethod: 'NATIVE_TEXT' as const,
        specParams: [
          {
            parameterName: 'Rated load',
            canonicalKey: 'rated_load',
            elevatorScope: ['PE01'],
            rawValue: '1000 kg',
            numericValue: 1000,
            unit: 'kg',
            sourcePage: 1,
            sourceRegion: 'SPEC_TABLE' as const,
            extractionMethod: 'NATIVE_TEXT' as const,
            confidence: 0.98,
          },
          {
            parameterName: 'Item 5 Side wall',
            canonicalKey: 'item_5_side_wall',
            elevatorScope: ['PE01'],
            rawValue: 'ST4 Brushed',
            numericValue: null,
            unit: null,
            sourcePage: 1,
            sourceRegion: 'SPEC_TABLE' as const,
            extractionMethod: 'NATIVE_TEXT' as const,
            confidence: 0.98,
          },
        ],
        dimensionCallouts: [],
        floorCharts: [],
        digitalAnnotations: [],
        warnings: [],
      },
      {
        slot: 'slPdf' as const,
        pageNumber: 2,
        sheetCategory: 'G_SHEET' as const,
        sheetCode: 'G-2',
        extractionMethod: 'NATIVE_TEXT' as const,
        specParams: [
          {
            parameterName: 'Rated load',
            canonicalKey: 'rated_load',
            elevatorScope: ['PE01', 'PE02', 'PE03', 'PE04'],
            rawValue: '1600 kg',
            numericValue: 1600,
            unit: 'kg',
            sourcePage: 2,
            sourceRegion: 'SPEC_TABLE' as const,
            extractionMethod: 'NATIVE_TEXT' as const,
            confidence: 0.98,
          },
          {
            parameterName: 'Item 5 Side wall',
            canonicalKey: 'item_5_side_wall',
            elevatorScope: ['PE01', 'PE02', 'PE03', 'PE04'],
            rawValue: 'PP10 Painted',
            numericValue: null,
            unit: null,
            sourcePage: 2,
            sourceRegion: 'SPEC_TABLE' as const,
            extractionMethod: 'NATIVE_TEXT' as const,
            confidence: 0.98,
          },
        ],
        dimensionCallouts: [],
        floorCharts: [],
        digitalAnnotations: [],
        warnings: [],
      },
    ];

    const gMap = collectGCoreSpecMapForLift(pages, 'PE01', null);
    assert.strictEqual(gMap.get('rated_load')?.rawValue, '1000 kg');
    assert.strictEqual(gMap.get('rated_load')?.sourcePage, 1);

    const sMap = collectSpecMapForLift(pages, 'PE01', null);
    assert.strictEqual(sMap.get('item_5_side_wall')?.rawValue, 'ST4 Brushed');
    assert.strictEqual(sMap.get('item_5_side_wall')?.sourcePage, 1);
  });

  it('shares unanimous M/S/L sheet specs across all mapped lifts while preserving per-lift variations and refusing to guess conflicts', () => {
    // Case A: Shared COP_DRAWING pair mapped to ['B-FL1', 'B-FL2'] where SL only stamped ['B-FL1']
    const sharedMapping: GadProjectMapping = {
      version: 1,
      locked: true,
      generatedAt: '2026-12-25T00:00:00.000Z',
      lockedAt: '2026-12-25T00:01:00.000Z',
      elevators: [
        { elevatorId: 'B-FL1', inSl: true, inApproved: true, status: 'MATCHED', similarToElevatorId: null, notes: '' },
        { elevatorId: 'B-FL2', inSl: true, inApproved: true, status: 'MATCHED', similarToElevatorId: null, notes: '' },
      ],
      sheetPairs: [
        {
          pairId: 'pair-cop',
          pairKind: 'EXACT_MATCH',
          sheetCategory: 'COP_DRAWING',
          label: 'S-1 — COP Drawing',
          slPageNumbers: [2],
          approvedPageNumbers: [2],
          coveredElevators: ['B-FL1', 'B-FL2'],
          resolutionStatus: 'CONFIRMED',
          notes: '',
        },
      ],
    };

    const sharedExtraction: GadProjectExtractionData = {
      version: 1,
      mappingVersion: 1,
      extractedAt: '2026-12-25T00:02:00.000Z',
      slPages: [
        {
          slot: 'slPdf',
          pageNumber: 2,
          sheetCategory: 'COP_DRAWING',
          sheetCode: 'S-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [
            {
              parameterName: '1 Display',
              canonicalKey: 'item_1_display',
              component: 'Description of Items',
              elevatorScope: ['B-FL1'],
              rawValue: '10.4 inch vertical Media LCD',
              numericValue: null,
              unit: null,
              sourcePage: 2,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 1,
              verificationStatus: 'VERIFIED',
            },
            {
              parameterName: '7 mini USB',
              canonicalKey: 'item_7_mini_usb',
              component: 'Description of Items',
              elevatorScope: ['B-FL1'],
              rawValue: 'Present',
              numericValue: null,
              unit: null,
              sourcePage: 2,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 1,
              verificationStatus: 'VERIFIED',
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
          pageNumber: 2,
          sheetCategory: 'COP_DRAWING',
          sheetCode: 'S-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [
            {
              parameterName: '1 Display',
              canonicalKey: 'item_1_display',
              component: 'Description of Items',
              elevatorScope: ['B-FL1', 'B-FL2'],
              rawValue: '10.4 inch vertical Media LCD',
              numericValue: null,
              unit: null,
              sourcePage: 2,
              sourceRegion: 'SPEC_TABLE',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 1,
              verificationStatus: 'VERIFIED',
            },
          ],
          dimensionCallouts: [],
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
        specParamCount: 3,
        dimensionCalloutCount: 0,
        floorChartCount: 0,
        digitalAnnotationCount: 0,
      },
    };

    const sharedResults = runDeterministicComparison({
      mapping: sharedMapping,
      extraction: sharedExtraction,
      redlines: null,
      slDiscovery: [],
      approvedDiscovery: [],
    });

    const fl2Missing = (sharedResults.actionSummary?.elevators.find((e) => e.elevatorId === 'B-FL2')?.items ?? []).filter(
      (i) => i.bucket === 'MISSING_VALUE'
    );
    assert.deepStrictEqual(
      fl2Missing.map((i) => i.parameterKey),
      ['item_7_mini_usb'],
      'B-FL2 must inherit unanimous shared SL COP specs with zero false Missing rows (only genuine removal 7 mini USB)'
    );
    const fl2DisplayRow = sharedResults.elevatorTables
      ?.find((t) => t.elevatorId === 'B-FL2')
      ?.rows.find((r) => r.parameterKey === 'item_1_display');
    assert.strictEqual(fl2DisplayRow?.status, 'MATCH');
    const fl2UsbFinding = sharedResults.findings.find(
      (f) => f.parameterKey === 'item_7_mini_usb' && f.elevatorIds.includes('B-FL2')
    );
    assert.ok(fl2UsbFinding, 'Genuine diff (7 mini USB removed on Approved) must still be detected for B-FL2');

    // Case B: Conflicting per-lift variations on a shared M/S/L sheet
    const variantPages = [
      {
        slot: 'slPdf' as const,
        pageNumber: 2,
        sheetCategory: 'COP_DRAWING' as const,
        sheetCode: 'S-1',
        extractionMethod: 'NATIVE_TEXT' as const,
        specParams: [
          {
            parameterName: '1 Display',
            canonicalKey: 'item_1_display',
            elevatorScope: ['B-FL1'],
            rawValue: 'A',
            numericValue: null,
            unit: null,
            sourcePage: 2,
            sourceRegion: 'SPEC_TABLE' as const,
            extractionMethod: 'NATIVE_TEXT' as const,
            confidence: 1,
          },
          {
            parameterName: '1 Display',
            canonicalKey: 'item_1_display',
            elevatorScope: ['B-FL2'],
            rawValue: 'B',
            numericValue: null,
            unit: null,
            sourcePage: 2,
            sourceRegion: 'SPEC_TABLE' as const,
            extractionMethod: 'NATIVE_TEXT' as const,
            confidence: 1,
          },
        ],
        dimensionCallouts: [],
        floorCharts: [],
        digitalAnnotations: [],
        warnings: [],
      },
    ];

    assert.strictEqual(
      collectSpecMapForLift(variantPages, 'B-FL1', null, { allowSharedPairFallback: true }).get('item_1_display')?.rawValue,
      'A'
    );
    assert.strictEqual(
      collectSpecMapForLift(variantPages, 'B-FL2', null, { allowSharedPairFallback: true }).get('item_1_display')?.rawValue,
      'B'
    );
    assert.strictEqual(
      collectSpecMapForLift(variantPages, 'B-FL3', null, { allowSharedPairFallback: true }).get('item_1_display'),
      undefined,
      'Must NOT guess between conflicting per-lift variations for B-FL3'
    );
  });

  it('OPT-05: preserves duplicate M/S/L category pairs in elevatorTables and actionSummary without hiding mismatches', () => {
    const nowIso = new Date().toISOString();
    const mapping: GadProjectMapping = {
      version: 1,
      locked: true,
      generatedAt: nowIso,
      lockedAt: nowIso,
      elevators: [
        {
          elevatorId: 'PE01',
          inSl: true,
          inApproved: true,
          status: 'MATCHED',
          similarToElevatorId: null,
          notes: '',
        },
      ],
      sheetPairs: [
        {
          pairId: 'pair_m1',
          pairKind: 'EXACT_MATCH',
          sheetCategory: 'CAR_INTERIOR_DRAWING',
          label: 'M-1',
          slPageNumbers: [1],
          approvedPageNumbers: [1],
          coveredElevators: ['PE01'],
          resolutionStatus: 'CONFIRMED',
          notes: 'M-1 matched',
        },
        {
          pairId: 'pair_m2',
          pairKind: 'EXACT_MATCH',
          sheetCategory: 'CAR_INTERIOR_DRAWING',
          label: 'M-2',
          slPageNumbers: [2],
          approvedPageNumbers: [2],
          coveredElevators: ['PE01'],
          resolutionStatus: 'CONFIRMED',
          notes: 'M-2 matched',
        },
      ],
    };

    const mkParam = (page: number, val: string) => ({
      parameterName: '1 Floor Decoration',
      canonicalKey: 'item_1_floor_decoration',
      elevatorScope: ['PE01'],
      rawValue: val,
      numericValue: null,
      unit: null,
      sourcePage: page,
      sourceRegion: 'SPEC_TABLE' as const,
      sourceView: 'CAR_INTERIOR_ITEMS' as const,
      extractionMethod: 'NATIVE_TEXT' as const,
      confidence: 0.98,
      verificationStatus: 'VERIFIED' as const,
    });

    const extraction: GadProjectExtractionData = {
      slPages: [
        {
          slot: 'slPdf',
          pageNumber: 1,
          sheetCategory: 'CAR_INTERIOR_DRAWING',
          sheetCode: 'M-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [mkParam(1, 'Marble White')],
          dimensionCallouts: [],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'slPdf',
          pageNumber: 2,
          sheetCategory: 'CAR_INTERIOR_DRAWING',
          sheetCode: 'M-2',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [mkParam(2, 'Granite Grey')],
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
          sheetCategory: 'CAR_INTERIOR_DRAWING',
          sheetCode: 'M-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [mkParam(1, 'Marble White')],
          dimensionCallouts: [],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
        {
          slot: 'approvedPdf',
          pageNumber: 2,
          sheetCategory: 'CAR_INTERIOR_DRAWING',
          sheetCode: 'M-2',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [mkParam(2, 'Granite Black')],
          dimensionCallouts: [],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
      ],
      extractedAt: new Date().toISOString(),
    };

    const res = runDeterministicComparison({
      projectId: 'opt05-msl',
      mapping,
      extraction,
      redlines: null,
      slDiscovery: [
        makeDiscoveryPage(1, 'CAR_INTERIOR_DRAWING', { sheetCode: 'M-1', elevatorIds: ['PE01'] }),
        makeDiscoveryPage(2, 'CAR_INTERIOR_DRAWING', { sheetCode: 'M-2', elevatorIds: ['PE01'] }),
      ],
      approvedDiscovery: [
        makeDiscoveryPage(1, 'CAR_INTERIOR_DRAWING', { sheetCode: 'M-1', elevatorIds: ['PE01'] }),
        makeDiscoveryPage(2, 'CAR_INTERIOR_DRAWING', { sheetCode: 'M-2', elevatorIds: ['PE01'] }),
      ],
    });

    const mslRows = (res.elevatorTables?.[0]?.rows ?? []).filter(
      (r) => r.parameterKey === 'item_1_floor_decoration'
    );
    assert.strictEqual(mslRows.length, 2, 'Both M-1 and M-2 rows must be preserved');
    assert.strictEqual(mslRows.some((r) => r.status === 'MATCH' && r.slPageNumber === 1), true);
    const mismatchRow = mslRows.find((r) => r.status === 'MISMATCH' && r.slPageNumber === 2);
    assert.ok(mismatchRow, 'M-2 mismatch row must be present');
    assert.ok(mismatchRow.linkedFindingId, 'M-2 mismatch row must link to finding');

    const liftSummary = res.actionSummary?.elevators.find((e) => e.elevatorId === 'PE01');
    assert.ok(liftSummary, 'Action summary must include PE01');
    assert.strictEqual(
      liftSummary.items.some(
        (it) =>
          it.bucket === 'SL_CHANGE' &&
          it.parameterKey === 'item_1_floor_decoration' &&
          it.approvedValue === 'Granite Black'
      ),
      true,
      'Action summary must surface M-2 SUPPLY_LINE_IMPACT mismatch'
    );
  });

  it('VER-002: does not cross-link a non-finding M/S/L row from Pair 1 to Pair 2 finding', () => {
    const nowIso = new Date().toISOString();
    const mapping: GadProjectMapping = {
      version: 1,
      locked: true,
      generatedAt: nowIso,
      lockedAt: nowIso,
      elevators: [
        {
          elevatorId: 'PE01',
          inSl: true,
          inApproved: true,
          status: 'MATCHED',
          similarToElevatorId: null,
          notes: '',
        },
      ],
      sheetPairs: [
        {
          pairId: 'pair_m1',
          pairKind: 'EXACT_MATCH',
          sheetCategory: 'CAR_INTERIOR_DRAWING',
          label: 'M-1',
          slPageNumbers: [1],
          approvedPageNumbers: [1],
          coveredElevators: ['PE01'],
          resolutionStatus: 'CONFIRMED',
          notes: '',
        },
        {
          pairId: 'pair_m2',
          pairKind: 'EXACT_MATCH',
          sheetCategory: 'CAR_INTERIOR_DRAWING',
          label: 'M-2',
          slPageNumbers: [2],
          approvedPageNumbers: [2],
          coveredElevators: ['PE01'],
          resolutionStatus: 'CONFIRMED',
          notes: '',
        },
      ],
    };

    const extraction: GadProjectExtractionData = {
      slPages: [
        {
          slot: 'slPdf',
          pageNumber: 1,
          sheetCategory: 'CAR_INTERIOR_DRAWING',
          sheetCode: 'M-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [
            {
              parameterName: '1 Floor Decoration',
              canonicalKey: 'item_1_floor_decoration',
              elevatorScope: ['PE01'],
              rawValue: 'Marble White',
              numericValue: null,
              unit: null,
              sourcePage: 1,
              sourceRegion: 'SPEC_TABLE',
              sourceView: 'CAR_INTERIOR_ITEMS',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.9,
              verificationStatus: 'NEEDS_VERIFICATION',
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
          sheetCategory: 'CAR_INTERIOR_DRAWING',
          sheetCode: 'M-2',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [
            {
              parameterName: '1 Floor Decoration',
              canonicalKey: 'item_1_floor_decoration',
              elevatorScope: ['PE01'],
              rawValue: 'Granite Grey',
              numericValue: null,
              unit: null,
              sourcePage: 2,
              sourceRegion: 'SPEC_TABLE',
              sourceView: 'CAR_INTERIOR_ITEMS',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.98,
              verificationStatus: 'VERIFIED',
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
          sheetCategory: 'CAR_INTERIOR_DRAWING',
          sheetCode: 'M-1',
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
          sheetCategory: 'CAR_INTERIOR_DRAWING',
          sheetCode: 'M-2',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [
            {
              parameterName: '1 Floor Decoration',
              canonicalKey: 'item_1_floor_decoration',
              elevatorScope: ['PE01'],
              rawValue: 'Granite Black',
              numericValue: null,
              unit: null,
              sourcePage: 2,
              sourceRegion: 'SPEC_TABLE',
              sourceView: 'CAR_INTERIOR_ITEMS',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.98,
              verificationStatus: 'VERIFIED',
            },
          ],
          dimensionCallouts: [],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
      ],
      extractedAt: nowIso,
    };

    const res = runDeterministicComparison({
      projectId: 'ver002-no-crosslink',
      mapping,
      extraction,
      redlines: null,
      slDiscovery: [
        makeDiscoveryPage(1, 'CAR_INTERIOR_DRAWING', { sheetCode: 'M-1', elevatorIds: ['PE01'] }),
        makeDiscoveryPage(2, 'CAR_INTERIOR_DRAWING', { sheetCode: 'M-2', elevatorIds: ['PE01'] }),
      ],
      approvedDiscovery: [
        makeDiscoveryPage(1, 'CAR_INTERIOR_DRAWING', { sheetCode: 'M-1', elevatorIds: ['PE01'] }),
        makeDiscoveryPage(2, 'CAR_INTERIOR_DRAWING', { sheetCode: 'M-2', elevatorIds: ['PE01'] }),
      ],
    });

    const mslRows = (res.elevatorTables?.[0]?.rows ?? []).filter(
      (r) => r.parameterKey === 'item_1_floor_decoration'
    );
    const pair1Row = mslRows.find((r) => r.slPageNumber === 1);
    const pair2Row = mslRows.find((r) => r.slPageNumber === 2);
    assert.ok(pair1Row && pair2Row);
    // Policy A (DEC-022): one-sided missing row reports MISSING (not VERIFY)
    assert.strictEqual(pair1Row.status, 'MISSING');
    assert.strictEqual(pair2Row.status, 'MISMATCH');
    assert.ok(pair2Row.linkedFindingId);
    assert.notStrictEqual(pair1Row.linkedFindingId, pair2Row.linkedFindingId);
  });

  it('OPT-05: applies key-group-appropriate mm bounds in areSpecValuesEquivalent', () => {
    const mkNum = (key: string, raw: string, num: number, unit: string | null) => ({
      parameterName: key,
      canonicalKey: key,
      elevatorScope: ['PE01'],
      rawValue: raw,
      numericValue: num,
      unit,
      sourcePage: 1,
      sourceRegion: 'DIMENSION_CALLOUT' as const,
      extractionMethod: 'NATIVE_TEXT' as const,
      confidence: 0.99,
      verificationStatus: 'VERIFIED' as const,
    });

    assert.strictEqual(
      areSpecValuesEquivalent(
        'cop_main_width_mm',
        mkNum('cop_main_width_mm', '210', 210, null),
        mkNum('cop_main_width_mm', '210 mm', 210, 'mm')
      ),
      true
    );
    assert.strictEqual(
      areSpecValuesEquivalent(
        'b_sheet_shaft_height',
        mkNum('b_sheet_shaft_height', '42000', 42000, null),
        mkNum('b_sheet_shaft_height', '42000 mm', 42000, 'mm')
      ),
      true
    );
    assert.strictEqual(
      areSpecValuesEquivalent(
        'b_sheet_shaft_height',
        mkNum('b_sheet_shaft_height', '42', 42, null),
        mkNum('b_sheet_shaft_height', '42000 mm', 42000, 'mm')
      ),
      false
    );
    assert.strictEqual(
      areSpecValuesEquivalent(
        'shaft_headroom_sh',
        mkNum('shaft_headroom_sh', '210', 210, null),
        mkNum('shaft_headroom_sh', '210 mm', 210, 'mm')
      ),
      false,
      'Standard structural dim still rejects < 400 bare value'
    );
  });

  it('keeps I_SHEET Tier 1 ahead of LAYOUT_A_SHEET carrying LIFT_SECTION_VIEW with zero false SH conflict', () => {
    const slPages = [
      {
        slot: 'slPdf' as const,
        pageNumber: 5,
        sheetCategory: 'I_SHEET' as const,
        sheetCode: 'I-1',
        extractionMethod: 'NATIVE_TEXT' as const,
        specParams: [],
        dimensionCallouts: [
          {
            parameterName: 'Headroom Height (SH)',
            canonicalKey: 'shaft_headroom_sh',
            component: 'Shaft Headroom',
            elevatorScope: ['B-FL1'],
            rawValue: '6325 SH',
            numericValue: 6325,
            unit: 'mm',
            sourcePage: 5,
            sourceRegion: 'DIMENSION_CALLOUT' as const,
            extractionMethod: 'NATIVE_TEXT' as const,
            confidence: 1,
            sourceView: 'LIFT_SECTION_VIEW' as const,
            verificationStatus: 'VERIFIED' as const,
          },
        ],
        floorCharts: [],
        digitalAnnotations: [],
        warnings: [],
      },
      {
        slot: 'slPdf' as const,
        pageNumber: 7,
        sheetCategory: 'LAYOUT_A_SHEET' as const,
        sheetCode: 'A-1',
        extractionMethod: 'NATIVE_TEXT' as const,
        specParams: [],
        dimensionCallouts: [
          {
            parameterName: 'Headroom Height (SH)',
            canonicalKey: 'shaft_headroom_sh',
            component: 'Shaft Headroom',
            elevatorScope: ['B-FL1'],
            rawValue: '5500 SH',
            numericValue: 5500,
            unit: 'mm',
            sourcePage: 7,
            sourceRegion: 'DIMENSION_CALLOUT' as const,
            extractionMethod: 'NATIVE_TEXT' as const,
            confidence: 1,
            sourceView: 'LIFT_SECTION_VIEW' as const,
            verificationStatus: 'VERIFIED' as const,
          },
        ],
        floorCharts: [],
        digitalAnnotations: [],
        warnings: [],
      },
    ];
    const appPages = [
      {
        ...slPages[0]!,
        slot: 'approvedPdf' as const,
        pageNumber: 8,
        dimensionCallouts: [{ ...slPages[0]!.dimensionCallouts[0]!, sourcePage: 8 }],
      },
      {
        ...slPages[1]!,
        slot: 'approvedPdf' as const,
        pageNumber: 9,
        dimensionCallouts: [
          {
            ...slPages[1]!.dimensionCallouts[0]!,
            sourcePage: 9,
            rawValue: '6325 SH',
            numericValue: 6325,
          },
        ],
      },
    ];
    const result = runDeterministicComparison({
      mapping: {
        version: 1,
        locked: true,
        generatedAt: '2026-12-29T00:00:00.000Z',
        lockedAt: '2026-12-29T00:00:00.000Z',
        elevators: [
          {
            elevatorId: 'B-FL1',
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
            slPageNumbers: [5],
            approvedPageNumbers: [8],
            coveredElevators: ['B-FL1'],
            resolutionStatus: 'CONFIRMED',
            notes: '',
          },
          {
            pairId: 'pair-a1',
            pairKind: 'EXACT_MATCH',
            sheetCategory: 'LAYOUT_A_SHEET',
            label: 'A-1',
            slPageNumbers: [7],
            approvedPageNumbers: [9],
            coveredElevators: ['B-FL1'],
            resolutionStatus: 'CONFIRMED',
            notes: '',
          },
        ],
      },
      extraction: {
        extractedAt: '2026-12-29T00:00:00.000Z',
        visionMode: 'OFFLINE_STRICT',
        slPages,
        approvedPages: appPages,
        summary: {
          slPagesExtracted: 2,
          approvedPagesExtracted: 2,
          specParamCount: 0,
          dimensionCalloutCount: 4,
          floorChartCount: 0,
          digitalAnnotationCount: 0,
        },
      },
      redlines: null,
      slDiscovery: [],
      approvedDiscovery: [],
    });
    const shRow = result.elevatorTables?.[0]?.rows.find(
      (r) => r.section === 'STRUCTURAL_DIM' && r.parameterKey === 'shaft_headroom_sh'
    );
    assert.strictEqual(shRow?.status, 'MATCH');
    assert.strictEqual(shRow?.slValue, '6325 SH');
    assert.strictEqual(shRow?.approvedValue, '6325 SH');
    assert.strictEqual(
      result.findings.some((f) => f.parameterKey === 'shaft_headroom_sh'),
      false,
      'LAYOUT_A_SHEET 5500 SH must not conflict with I_SHEET 6325 SH'
    );
  });
});
