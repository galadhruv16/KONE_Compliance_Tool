import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type {
  GadPageExtractionResult,
  GadProjectComparisonResult,
  GadProjectExtractionData,
  GadProjectMapping,
} from '../src/types/gad.js';
import type { ProjectOrderFormSpecsData } from '../src/types/project.js';
import {
  buildElevatorDetailSpecs,
  buildProjectElevatorsSummary,
  SL_SPECS_DISCLAIMER,
} from '../src/services/projects/elevatorSpecsBuilder.js';

function makeExtraction(): GadProjectExtractionData {
  const slPages: GadPageExtractionResult[] = [
    {
      slot: 'slPdf',
      pageNumber: 1,
      sheetCategory: 'G_SHEET',
      sheetCode: 'G-1',
      extractionMethod: 'NATIVE_TEXT',
      specParams: [
        {
          parameterName: 'Equipment Number',
          canonicalKey: 'equipment_number',
          elevatorScope: ['FL1'],
          rawValue: '12345678',
          numericValue: null,
          unit: null,
          sourcePage: 1,
          sourceRegion: 'SPEC_TABLE',
          extractionMethod: 'NATIVE_TEXT',
          confidence: 0.99,
        },
        {
          parameterName: 'Rated Load',
          canonicalKey: 'rated_load',
          elevatorScope: ['FL1'],
          rawValue: '1000 kg',
          numericValue: 1000,
          unit: 'kg',
          sourcePage: 1,
          sourceRegion: 'SPEC_TABLE',
          extractionMethod: 'NATIVE_TEXT',
          confidence: 0.99,
        },
        {
          parameterName: 'Rated Speed',
          canonicalKey: 'rated_speed',
          elevatorScope: ['FL1'],
          rawValue: '1.5 m/s',
          numericValue: 1.5,
          unit: 'm/s',
          sourcePage: 1,
          sourceRegion: 'SPEC_TABLE',
          extractionMethod: 'NATIVE_TEXT',
          confidence: 0.99,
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
          parameterName: 'Shaft Width (WW)',
          canonicalKey: 'shaft_width_ww',
          elevatorScope: ['FL1'],
          rawValue: '2100 mm',
          numericValue: 2100,
          unit: 'mm',
          sourcePage: 2,
          sourceRegion: 'DIMENSION_CALLOUT',
          extractionMethod: 'NATIVE_TEXT',
          confidence: 0.95,
          sourceView: 'CAR_SHAFT_PLAN',
        },
        {
          parameterName: 'Shaft Depth (WD)',
          canonicalKey: 'shaft_depth_wd',
          elevatorScope: ['FL1'],
          rawValue: '2200 mm',
          numericValue: 2200,
          unit: 'mm',
          sourcePage: 2,
          sourceRegion: 'DIMENSION_CALLOUT',
          extractionMethod: 'NATIVE_TEXT',
          confidence: 0.95,
          sourceView: 'CAR_SHAFT_PLAN',
        },
      ],
      floorCharts: [],
      digitalAnnotations: [],
      warnings: [],
    },
    {
      slot: 'slPdf',
      pageNumber: 3,
      sheetCategory: 'CAR_INTERIOR_DRAWING',
      sheetCode: 'M-1',
      extractionMethod: 'NATIVE_TEXT',
      specParams: [
        {
          parameterName: 'Handrail',
          canonicalKey: 'handrail',
          component: 'Car Interior',
          elevatorScope: ['FL1'],
          rawValue: 'HR64S',
          numericValue: null,
          unit: null,
          sourcePage: 3,
          sourceRegion: 'SPEC_TABLE',
          extractionMethod: 'NATIVE_TEXT',
          confidence: 0.95,
          sourceView: 'CAR_INTERIOR_ITEMS',
        },
      ],
      dimensionCallouts: [],
      floorCharts: [],
      digitalAnnotations: [],
      landingEquipmentInventory: [
        {
          deviceFamily: 'KDS300 LCI',
          count: 4,
          codes: ['KSL'],
          elevatorScope: ['FL1'],
          sourcePage: 3,
        },
      ],
      warnings: [],
    },
    {
      slot: 'slPdf',
      pageNumber: 4,
      sheetCategory: 'FLOOR_CHART',
      sheetCode: 'B-1',
      extractionMethod: 'NATIVE_TEXT',
      specParams: [],
      dimensionCallouts: [],
      floorCharts: [
        {
          scheduleId: 'fc-sl-1',
          elevatorIds: ['FL1'],
          sourcePage: 4,
          totalRows: 3,
          signalizationSeries: 'KDS300',
          fixtureBindings: [],
          stops: [
            { floorNo: 1, floorMark: 'G', serviceSideA: 'Y', serviceSideC: null, floorDistanceMm: 3500, cumulativeLevelMm: 0, landingDevices: ['KSL'] },
            { floorNo: 2, floorMark: '1', serviceSideA: 'Y', serviceSideC: null, floorDistanceMm: 3200, cumulativeLevelMm: 3500, landingDevices: ['KSL'] },
            { floorNo: 3, floorMark: '2', serviceSideA: 'Y', serviceSideC: null, floorDistanceMm: null, cumulativeLevelMm: 6700, landingDevices: ['KSL'] },
          ],
          extractionMethod: 'NATIVE_TEXT',
          confidence: 0.98,
        },
      ],
      digitalAnnotations: [],
      warnings: [],
    },
  ];

  // Put deliberately different values ONLY on Approved to prove zero bleed into SL specs
  const approvedPages: GadPageExtractionResult[] = [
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
          elevatorScope: ['FL1'],
          rawValue: '9999 kg',
          numericValue: 9999,
          unit: 'kg',
          sourcePage: 1,
          sourceRegion: 'SPEC_TABLE',
          extractionMethod: 'NATIVE_TEXT',
          confidence: 0.99,
        },
        {
          parameterName: 'Door Height',
          canonicalKey: 'door_height',
          elevatorScope: ['FL1'],
          rawValue: '2400 mm',
          numericValue: 2400,
          unit: 'mm',
          sourcePage: 1,
          sourceRegion: 'SPEC_TABLE',
          extractionMethod: 'NATIVE_TEXT',
          confidence: 0.99,
        },
      ],
      dimensionCallouts: [
        {
          parameterName: 'Pit Depth (PH)',
          canonicalKey: 'pit_depth_ph',
          elevatorScope: ['FL1'],
          rawValue: '1900 mm',
          numericValue: 1900,
          unit: 'mm',
          sourcePage: 1,
          sourceRegion: 'DIMENSION_CALLOUT',
          extractionMethod: 'NATIVE_TEXT',
          confidence: 0.99,
        },
      ],
      floorCharts: [],
      digitalAnnotations: [],
      warnings: [],
    },
  ];

  return {
    version: 1,
    mappingVersion: 1,
    extractedAt: '2027-01-02T00:00:00.000Z',
    slPages,
    approvedPages,
    summary: {
      extractedAt: '2027-01-02T00:00:00.000Z',
      mappingVersion: 1,
      slPagesExtracted: 4,
      approvedPagesExtracted: 1,
      specParamCount: 6,
      dimensionCalloutCount: 3,
      floorChartCount: 1,
      digitalAnnotationCount: 0,
    },
  };
}

describe('elevatorSpecsBuilder (DEC-027 Strict SL-Only Specs & Order Form Match)', () => {
  const mapping: GadProjectMapping = {
    version: 1,
    locked: true,
    generatedAt: '2027-01-02T00:00:00.000Z',
    lockedAt: '2027-01-02T00:00:00.000Z',
    elevators: [
      { elevatorId: 'FL1', inSl: true, inApproved: true, status: 'MATCHED', similarToElevatorId: null, notes: '' },
      { elevatorId: 'FL2', inSl: true, inApproved: true, status: 'MATCHED', similarToElevatorId: 'FL1', notes: 'Similar To FL1' },
    ],
    sheetPairs: [],
  };

  it('never leaks approvedPages values into slDrawings and populates all 4 sections + disclaimer', () => {
    const extraction = makeExtraction();
    const detail = buildElevatorDetailSpecs({
      elevatorId: 'FL1',
      mapping,
      extraction,
      slSourceFormat: 'PDF',
    });

    assert.equal(detail.found, true);
    assert.equal(detail.slDrawings.disclaimer, SL_SPECS_DISCLAIMER);
    assert.equal(detail.slDrawings.hasData, true);
    assert.equal(detail.slDrawings.sapNumber, '12345678');

    const gMap = new Map(detail.slDrawings.gSheetCore.map((f) => [f.canonicalKey, f.value]));
    const dMap = new Map(detail.slDrawings.structuralDims.map((f) => [f.canonicalKey, f.value]));
    assert.equal(gMap.get('rated_load'), '1000 kg', 'Must show SL load, not Approved 9999 kg');
    assert.equal(gMap.has('door_height'), false, 'Approved-only door_height must never leak into SL view');
    assert.equal(dMap.has('pit_depth_ph'), false, 'Approved-only pit_depth_ph must never leak into SL view');
    assert.equal(dMap.get('shaft_width_ww'), '2100 mm');
    assert.equal(detail.slDrawings.mslItems.some((m) => m.canonicalKey === 'handrail' && m.value === 'HR64S'), true);
    assert.equal(detail.slDrawings.landingEquipmentInventory.length, 1);
    assert.equal(detail.slDrawings.floorChart?.totalStops, 3);
    assert.equal(detail.slDrawings.floorChart?.travelSumMm, 6700);
    assert.equal(detail.orderForm.status, 'PENDING_MERGE');
  });

  it('inherits SL specs for Similar-To elevators and overlays engineer-verified SL overrides', () => {
    const extraction = makeExtraction();
    const results = {
      version: 1,
      extractionVersion: 1,
      mappingVersion: 1,
      comparedAt: '2027-01-02T00:00:00.000Z',
      ms2Verdict: 'CLEAR_WITH_LOCAL_NOTES',
      findingCounts: { supplyLineImpact: 0, localConstructionOnly: 0, requiresReview: 0 },
      hydratedElevators: ['FL1', 'FL2'],
      findings: [],
      floorDiffMatrices: [],
      elevatorTables: [
        {
          elevatorId: 'FL1',
          inheritedFrom: null,
          counts: { total: 1, match: 1, mismatch: 0, verify: 0, missing: 0 },
          rows: [
            {
              rowId: 'row--FL1--G_SHEET_CORE--rated_load',
              elevatorId: 'FL1',
              section: 'G_SHEET_CORE',
              parameterKey: 'rated_load',
              parameterLabel: 'Rated Load',
              component: 'Capacity',
              slSheetCode: 'G-1',
              slPageNumber: 1,
              approvedSheetCode: 'G-1',
              approvedPageNumber: 1,
              slValue: '1000 kg',
              approvedValue: '1000 kg',
              status: 'MATCH',
              initialStatus: 'VERIFY',
              verificationNote: null,
              linkedFindingId: null,
              override: {
                decision: 'CONFIRMED_MATCH_OCR_CORRECTED',
                correctedSlValue: '1050 kg',
                correctedApprovedValue: null,
                comment: 'Verified against stamp',
                verifiedAt: '2027-01-02T01:00:00.000Z',
              },
            },
          ],
        },
      ],
    } as unknown as GadProjectComparisonResult;

    const fl1 = buildElevatorDetailSpecs({ elevatorId: 'FL1', mapping, extraction, results });
    const loadField = fl1.slDrawings.gSheetCore.find((f) => f.canonicalKey === 'rated_load');
    assert.equal(loadField?.value, '1050 kg');
    assert.equal(loadField?.rawExtractedValue, '1000 kg');
    assert.equal(loadField?.isVerifiedOverride, true);
    assert.equal(loadField?.overrideComment, 'Verified against stamp');

    const fl2 = buildElevatorDetailSpecs({ elevatorId: 'FL2', mapping, extraction, results });
    assert.equal(fl2.slDrawings.inheritedFrom, 'FL1');
    assert.equal(fl2.slDrawings.hasData, true);
    assert.equal(fl2.slDrawings.gSheetCore.find((f) => f.canonicalKey === 'rated_speed')?.inheritedFrom, 'FL1');
  });

  it('matches Order Form specs by normalized ID and SAP fallback, and unions Order-Form-only lifts', () => {
    const orderFormSpecs: ProjectOrderFormSpecsData = {
      schemaVersion: 1,
      providerName: 'KTOC-TDS Branch A',
      updatedAt: '2027-01-02T02:00:00.000Z',
      sourceDocumentName: 'KTOC_Order.pdf',
      elevators: [
        {
          elevatorId: 'FL 1', // Normalized match to FL1
          fields: [
            { parameterKey: 'rated_load', parameterLabel: 'Rated Load', category: 'General', value: '1000', unit: 'kg' },
          ],
        },
        {
          elevatorId: 'LIFT-ALT',
          sapNumber: '99887766', // SAP fallback match to FL2
          fields: [
            { parameterKey: 'rated_speed', parameterLabel: 'Rated Speed', category: 'General', value: '1.75', unit: 'm/s' },
          ],
        },
        {
          elevatorId: 'PL1', // Order-Form-only lift
          fields: [
            { parameterKey: 'rated_load', parameterLabel: 'Rated Load', category: 'General', value: '1600', unit: 'kg' },
          ],
        },
      ],
    };

    const summary = buildProjectElevatorsSummary({
      declaredRoster: { expectedCount: 1, declaredNames: ['SE1'], updatedAt: '2027-01-02T00:00:00.000Z' },
      mapping,
      rosterVerification: {
        status: 'CONFIRMED',
        scannedAt: '2027-01-02T00:00:00.000Z',
        confirmedAt: '2027-01-02T00:00:00.000Z',
        slScan: null,
        approvedScan: null,
        expectedCount: 1,
        detectedUniqueCount: 2,
        hasConflicts: false,
        countMismatch: false,
        items: [],
        confirmedRoster: [
          { canonicalId: 'FL1', declaredName: null, aliases: ['FL1'], sapNumbers: ['12345678'], inSlGSheet: true, inApprovedGSheet: true },
          { canonicalId: 'FL2', declaredName: null, aliases: ['FL2'], sapNumbers: ['99887766'], inSlGSheet: true, inApprovedGSheet: true },
        ],
      },
      extraction: makeExtraction(),
      orderFormSpecs,
      slSourceFormat: 'CAD',
    });

    const ids = summary.map((e) => e.elevatorId);
    assert.ok(ids.includes('FL1'));
    assert.ok(ids.includes('FL2'));
    assert.ok(ids.includes('PL1'));
    assert.ok(ids.includes('SE1'));
    assert.equal(summary.find((e) => e.elevatorId === 'FL1')?.specStatus, 'EXTRACTED');
    assert.equal(summary.find((e) => e.elevatorId === 'SE1')?.specStatus, 'DECLARED_ONLY');
    assert.equal(summary.find((e) => e.elevatorId === 'PL1')?.hasOrderFormSpecs, true);
    assert.equal(summary.find((e) => e.elevatorId === 'PL1')?.hasSlDrawingSpecs, false);

    const fl1 = buildElevatorDetailSpecs({
      elevatorId: 'FL1',
      mapping,
      extraction: makeExtraction(),
      orderFormSpecs,
    });
    assert.equal(fl1.orderForm.status, 'READY');
    assert.equal(fl1.orderForm.matchedBy, 'ELEVATOR_ID');

    const fl2 = buildElevatorDetailSpecs({
      elevatorId: 'FL2',
      rosterVerification: {
        status: 'CONFIRMED',
        scannedAt: '2027-01-02T00:00:00.000Z',
        confirmedAt: '2027-01-02T00:00:00.000Z',
        slScan: null,
        approvedScan: null,
        expectedCount: 2,
        detectedUniqueCount: 1,
        hasConflicts: false,
        countMismatch: false,
        items: [],
        confirmedRoster: [
          { canonicalId: 'FL2', declaredName: null, aliases: ['FL2'], sapNumbers: ['99887766'], inSlGSheet: true, inApprovedGSheet: true },
        ],
      },
      mapping,
      extraction: makeExtraction(),
      orderFormSpecs,
    });
    assert.equal(fl2.orderForm.status, 'READY');
    assert.equal(fl2.orderForm.matchedBy, 'SAP_NUMBER');
  });

  it('reports DECLARED_ONLY lifts as PENDING and propagates GROUP-scoped blocking findings (REV-013)', () => {
    const results: GadProjectComparisonResult = {
      version: 1,
      comparedAt: '2027-01-02T00:00:00.000Z',
      extractionVersion: 1,
      redlineVersion: null,
      ms2Verdict: 'BLOCKED',
      findingCounts: { supplyLineImpact: 1, localConstructionOnly: 0, requiresReview: 0 },
      hydratedElevators: ['FL1'],
      similarToExpansions: [],
      floorDiffMatrices: [],
      findings: [
        {
          findingId: 'grp-1',
          layer: 'MARKUP_OR_COVERAGE',
          classification: 'SUPPLY_LINE_IMPACT',
          elevatorIds: ['GROUP'],
          sheetCategory: 'I_SHEET',
          sheetCode: 'I-1',
          slPageNumber: 1,
          approvedPageNumber: 1,
          parameterKey: 'group_note',
          title: 'Group Shaft Revision',
          slValue: null,
          approvedValue: 'Check group shaft',
          rationale: 'Applies to all compared lifts',
          slCropFilename: null,
          approvedCropFilename: null,
          similarToExpanded: false,
          signOff: null,
        },
      ],
    };

    const summary = buildProjectElevatorsSummary({
      declaredRoster: {
        expectedCount: 2,
        declaredNames: ['FL1', 'SE1'],
        updatedAt: '2027-01-02T00:00:00.000Z',
      },
      mapping,
      extraction: makeExtraction(),
      results,
      slSourceFormat: 'PDF',
    });

    assert.equal(summary.find((e) => e.elevatorId === 'FL1')?.ms2Status, 'SUPPLY_LINE_IMPACT');
    assert.equal(summary.find((e) => e.elevatorId === 'SE1')?.ms2Status, 'PENDING');
  });

  it('dedupes SAP-matched order-form lifts, resolves transitive Similar To safely, isolates unscoped entries, recalculates override numericValue, and keeps slDrawings.sapNumber SL-only (REV-015)', () => {
    const ext = makeExtraction();
    // Add an unscoped b_sheet_shaft_height on a multi-lift page (must NOT bleed to FL1/FL2)
    ext.slPages.push({
      slot: 'slPdf',
      pageNumber: 5,
      sheetCategory: 'LAYOUT_B_SHEET',
      sheetCode: 'B-2',
      extractionMethod: 'NATIVE_TEXT',
      specParams: [],
      dimensionCallouts: [
        {
          parameterName: 'Shaft Height',
          canonicalKey: 'b_sheet_shaft_height',
          elevatorScope: [],
          rawValue: '15000 mm',
          numericValue: 15000,
          unit: 'mm',
          sourcePage: 5,
          sourceRegion: 'DIMENSION_CALLOUT',
          extractionMethod: 'NATIVE_TEXT',
          confidence: 0.9,
        },
        {
          parameterName: 'WW',
          canonicalKey: 'shaft_width_ww',
          elevatorScope: ['FL1', 'FL2'],
          rawValue: '2100 mm',
          numericValue: 2100,
          unit: 'mm',
          sourcePage: 5,
          sourceRegion: 'DIMENSION_CALLOUT',
          extractionMethod: 'NATIVE_TEXT',
          confidence: 0.9,
        },
      ],
      floorCharts: [],
      digitalAnnotations: [],
      warnings: [],
    });

    const transitiveMapping: GadProjectMapping = {
      ...mapping,
      elevators: [
        { elevatorId: 'FL1', inSl: true, inApproved: true, status: 'MATCHED', similarToElevatorId: null, notes: '' },
        { elevatorId: 'FL2', inSl: true, inApproved: true, status: 'MATCHED', similarToElevatorId: 'FL1', notes: '' },
        { elevatorId: 'FL3', inSl: true, inApproved: true, status: 'MATCHED', similarToElevatorId: 'FL2', notes: '' },
      ],
    };

    const orderFormSpecs: ProjectOrderFormSpecsData = {
      schemaVersion: 1,
      providerName: 'Branch A',
      updatedAt: '2027-01-02T00:00:00.000Z',
      sourceDocumentName: 'OF.pdf',
      elevators: [
        { elevatorId: 'LEGACY-ALIAS-1', sapNumber: '12345678', fields: [] },
      ],
    };

    const results: GadProjectComparisonResult = {
      version: 1,
      comparedAt: '2027-01-02T00:00:00.000Z',
      extractionVersion: 1,
      redlineVersion: null,
      ms2Verdict: 'CLEAR_WITH_LOCAL_NOTES',
      findingCounts: { supplyLineImpact: 0, localConstructionOnly: 0, requiresReview: 0 },
      hydratedElevators: ['FL1', 'FL2', 'FL3'],
      similarToExpansions: [],
      floorDiffMatrices: [],
      findings: [],
      elevatorTables: [
        {
          elevatorId: 'FL1',
          inheritedFrom: null,
          counts: { total: 1, match: 1, mismatch: 0, verify: 0, missing: 0 },
          rows: [
            {
              rowId: 'r1',
              elevatorId: 'FL1',
              section: 'G_SHEET_CORE',
              parameterKey: 'rated_load',
              parameterLabel: 'Rated Load',
              component: 'General',
              slSheetCode: 'G-1',
              slPageNumber: 1,
              approvedSheetCode: 'G-1',
              approvedPageNumber: 1,
              slValue: '1000 kg',
              approvedValue: '1000 kg',
              status: 'MATCH',
              initialStatus: 'MATCH',
              verificationNote: null,
              linkedFindingId: null,
              override: {
                decision: 'CONFIRMED_MATCH_OCR_CORRECTED',
                correctedSlValue: '1 600 kg',
                correctedApprovedValue: null,
                comment: 'Fixed',
                verifiedAt: '2027-01-02T00:00:00.000Z',
              },
            },
          ],
        },
      ],
    };

    const summary = buildProjectElevatorsSummary({
      mapping: transitiveMapping,
      extraction: ext,
      results,
      orderFormSpecs,
      slSourceFormat: 'PDF',
    });
    assert.ok(!summary.some((e) => e.elevatorId === 'LEGACY-ALIAS-1'), 'SAP-matched OF lift must not create phantom duplicate');

    const fl3 = buildElevatorDetailSpecs({
      elevatorId: 'FL3',
      mapping: transitiveMapping,
      extraction: ext,
      results,
      orderFormSpecs,
      rosterVerification: {
        status: 'CONFIRMED',
        scannedAt: '2027-01-02T00:00:00.000Z',
        confirmedAt: '2027-01-02T00:00:00.000Z',
        slScan: null,
        approvedScan: null,
        expectedCount: 3,
        detectedUniqueCount: 3,
        hasConflicts: false,
        countMismatch: false,
        items: [
          {
            itemId: 'i-fl3',
            declaredName: 'FL3',
            slDetectedName: null,
            slPageNumbers: [],
            slSapNumber: null,
            approvedDetectedName: 'FL3',
            approvedPageNumbers: [1],
            approvedSapNumber: 'APP-ONLY-999',
            matchStatus: 'EXACT_MATCH',
            diffReason: '',
            candidateOptions: [],
            suggestedCanonicalId: 'FL3',
            userDecision: 'APPROVED_SCANNED',
            resolvedCanonicalId: 'FL3',
          },
        ],
        confirmedRoster: [],
      },
    });
    assert.equal(fl3.slDrawings.inheritedFrom, 'FL1', 'FL3 -> FL2 -> FL1 must resolve transitively');
    assert.equal(fl3.slDrawings.sapNumber, null, 'Approved-only SAP must never leak into slDrawings.sapNumber');
    assert.ok(!fl3.slDrawings.structuralDims.some((d) => d.canonicalKey === 'b_sheet_shaft_height'));

    const fl1 = buildElevatorDetailSpecs({
      elevatorId: 'FL1',
      mapping: transitiveMapping,
      extraction: ext,
      results,
      orderFormSpecs,
    });
    const load = fl1.slDrawings.gSheetCore.find((f) => f.canonicalKey === 'rated_load');
    assert.equal(load?.value, '1 600 kg');
    assert.equal(load?.numericValue, 1600);
  });
});
