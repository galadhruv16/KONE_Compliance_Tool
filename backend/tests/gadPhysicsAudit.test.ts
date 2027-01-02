import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runDeterministicComparison } from '../src/services/gads/comparisonEngine.service.js';
import { runPhysicsInvariantAudit } from '../src/services/gads/comparison/physicsAudit.js';
import { applyTableRowVerification } from '../src/services/gads/comparison/tableRowVerify.js';
import { resolveVisionRuntimeStatus } from '../src/services/gads/visionConfig.js';
import type {
  GadElevatorComparisonTable,
  GadProjectExtractionData,
  GadProjectMapping,
} from '../src/types/gad.js';

function makeTableRow(
  elevatorId: string,
  section: 'G_SHEET_CORE' | 'STRUCTURAL_DIM',
  parameterKey: string,
  slValue: string | null,
  approvedValue: string | null
) {
  return {
    rowId: `row--${elevatorId}--${section}--${parameterKey}`,
    elevatorId,
    section,
    parameterKey,
    parameterLabel: parameterKey,
    component: 'Test',
    slSheetCode: 'G-1',
    slPageNumber: 1,
    approvedSheetCode: 'G-1',
    approvedPageNumber: 1,
    slValue,
    approvedValue,
    status: 'MATCH' as const,
    initialStatus: 'MATCH' as const,
    verificationNote: null,
    linkedFindingId: null,
    override: null,
  };
}

describe('DEC-028 Physics Invariant Audit & Visual Markup Findings', () => {
  it('flags Car Area vs BB×DD mismatch, Rated Load / Persons flip, and geometric violations', () => {
    const table: GadElevatorComparisonTable = {
      elevatorId: 'A1',
      inheritedFrom: null,
      counts: { total: 8, match: 8, mismatch: 0, verify: 0, missing: 0 },
      rows: [
        makeTableRow('A1', 'G_SHEET_CORE', 'car_internal_width', '1500 mm', '1500 mm'),
        makeTableRow('A1', 'G_SHEET_CORE', 'car_internal_depth', '1600 mm', '1600 mm'),
        makeTableRow('A1', 'G_SHEET_CORE', 'car_area', '2.40 m²', '4.10 m²'),
        makeTableRow('A1', 'G_SHEET_CORE', 'rated_load', '1020 kg', '1020 kg'),
        makeTableRow('A1', 'G_SHEET_CORE', 'num_persons', '15', '8'),
        makeTableRow('A1', 'STRUCTURAL_DIM', 'shaft_width_ww', '2125 mm', '1400 mm'),
        makeTableRow('A1', 'STRUCTURAL_DIM', 'shaft_headroom_sh', '4200 mm', '2100 mm'),
        makeTableRow('A1', 'STRUCTURAL_DIM', 'car_height_ch', '2300 mm', '2300 mm'),
      ],
    };

    const dummyExtraction: GadProjectExtractionData = {
      version: 1,
      mappingVersion: 1,
      extractedAt: '2027-01-02T00:00:00.000Z',
      slPages: [],
      approvedPages: [],
      summary: {
        extractedAt: '2027-01-02T00:00:00.000Z',
        mappingVersion: 1,
        slPagesExtracted: 0,
        approvedPagesExtracted: 0,
        specParamCount: 0,
        dimensionCalloutCount: 0,
        floorChartCount: 0,
        digitalAnnotationCount: 0,
      },
    };

    const audit = runPhysicsInvariantAudit({
      extraction: dummyExtraction,
      elevatorTables: [table],
      hydratedElevators: ['A1'],
      inheritanceMap: new Map(),
    });

    assert.equal(audit.findings.length, 4, 'Expected 4 Approved-side violations and 0 SL-side violations');
    assert.ok(audit.findings.every((f) => f.classification === 'REQUIRES_ENGINEERING_REVIEW'));
    assert.ok(audit.flaggedRowIds.has('row--A1--G_SHEET_CORE--car_area'));
    assert.ok(audit.flaggedRowIds.has('row--A1--G_SHEET_CORE--rated_load'));
    assert.ok(audit.flaggedRowIds.has('row--A1--STRUCTURAL_DIM--shaft_width_ww'));
    assert.ok(audit.flaggedRowIds.has('row--A1--STRUCTURAL_DIM--shaft_headroom_sh'));
  });

  it('skips incomplete/sparse tables cleanly and emits Layer 3 findings for visualMarkups into actionSummary', () => {
    const mapping: GadProjectMapping = {
      version: 1,
      locked: true,
      generatedAt: '2027-01-02T00:00:00.000Z',
      lockedAt: '2027-01-02T00:00:00.000Z',
      elevators: [
        {
          elevatorId: 'A1',
          inSl: true,
          inApproved: true,
          status: 'MATCHED',
          similarToElevatorId: null,
          notes: '',
        },
      ],
      sheetPairs: [
        {
          pairId: 'pair-1',
          pairKind: 'EXACT_MATCH',
          sheetCategory: 'I_SHEET',
          label: 'I-1',
          slPageNumbers: [2],
          approvedPageNumbers: [2],
          coveredElevators: ['A1'],
          resolutionStatus: 'CONFIRMED',
          notes: '',
        },
      ],
    };

    const extraction: GadProjectExtractionData = {
      version: 1,
      mappingVersion: 1,
      extractedAt: '2027-01-02T00:00:00.000Z',
      slPages: [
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
              elevatorScope: ['A1'],
              rawValue: '2125 WW',
              numericValue: 2125,
              unit: 'mm',
              sourcePage: 2,
              sourceRegion: 'DIMENSION_CALLOUT',
              extractionMethod: 'NATIVE_TEXT',
              confidence: 0.96,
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
          pageNumber: 2,
          sheetCategory: 'I_SHEET',
          sheetCode: 'I-1',
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [],
          dimensionCallouts: [
            {
              parameterName: 'Shaft Width (WW)',
              canonicalKey: 'shaft_width_ww',
              elevatorScope: ['A1'],
              rawValue: '2125 WW',
              numericValue: 2125,
              unit: 'mm',
              sourcePage: 2,
              sourceRegion: 'DIMENSION_CALLOUT',
              extractionMethod: 'RAPIDOCR_CROP',
              confidence: 0.9,
              verificationStatus: 'NEEDS_VERIFICATION',
              verificationNote: 'Blue pen/ink markup detected overlapping value',
            },
          ],
          floorCharts: [],
          digitalAnnotations: [],
          visualMarkups: [
            {
              markupId: 'vm-p2-ink-1',
              pageNumber: 2,
              kind: 'COLOR_INK',
              inkColor: 'BLUE',
              rectNorm: [0.24, 0.40, 0.32, 0.45],
              locationLabel: 'Middle-Left',
              overlappingParamKeys: ['shaft_width_ww'],
              visionTranscription: 'Change WW from 2125 to 2225 mm',
              markupAction: 'OVERRIDE',
              printedText: '2125',
              revisedText: '2225',
              affectedElevators: ['A1'],
              confidence: 0.95,
              source: 'VISION_API',
            },
            {
              markupId: 'vm-p2-ink-2',
              pageNumber: 2,
              kind: 'ADOBE_INK_CLUSTER',
              inkColor: 'DIGITAL',
              rectNorm: [0.60, 0.60, 0.70, 0.70],
              locationLabel: 'Lower-Right',
              overlappingParamKeys: [],
              visionTranscription: null,
              markupAction: null,
              printedText: null,
              revisedText: null,
              affectedElevators: [],
              confidence: 0,
              source: 'OPENCV_GATE',
            },
          ],
          warnings: [],
        },
      ],
      summary: {
        extractedAt: '2027-01-02T00:00:00.000Z',
        mappingVersion: 1,
        slPagesExtracted: 1,
        approvedPagesExtracted: 1,
        specParamCount: 0,
        dimensionCalloutCount: 2,
        floorChartCount: 0,
        digitalAnnotationCount: 0,
      },
    };

    const res = runDeterministicComparison({
      mapping,
      extraction,
      redlines: null,
      slDiscovery: [],
      approvedDiscovery: [],
    });

    const vmFindings = res.findings.filter((f) => f.parameterKey === 'visual_markup_change');
    assert.equal(vmFindings.length, 2);
    assert.equal(vmFindings.find((f) => f.findingId === 'vmarkup-vm-p2-ink-1')?.classification, 'SUPPLY_LINE_IMPACT');
    assert.equal(vmFindings.find((f) => f.findingId === 'vmarkup-vm-p2-ink-2')?.classification, 'REQUIRES_ENGINEERING_REVIEW');
    assert.equal(res.ms2Verdict, 'BLOCKED');

    const a1Items = res.actionSummary?.elevators.find((e) => e.elevatorId === 'A1')?.items ?? [];
    assert.ok(a1Items.some((item) => item.linkedFindingId === 'vmarkup-vm-p2-ink-1' && item.source === 'NATIVE_ANNOTATION'));
    assert.ok(a1Items.some((item) => item.linkedFindingId === 'vmarkup-vm-p2-ink-2' && item.source === 'NATIVE_ANNOTATION'));
  });

  it('reports redacted Vision runtime status accurately across offline & hybrid env configurations', () => {
    assert.deepEqual(
      resolveVisionRuntimeStatus({ OFFLINE_STRICT: 'true', GEMINI_API_KEY: 'secret' }),
      { mode: 'offline_only', primaryProvider: 'none', fallbackProvider: null }
    );
    // REV-001: fail closed when OFFLINE_STRICT is unset or max calls <= 0
    assert.deepEqual(
      resolveVisionRuntimeStatus({ GEMINI_API_KEY: 'secret' }),
      { mode: 'offline_only', primaryProvider: 'none', fallbackProvider: null }
    );
    assert.deepEqual(
      resolveVisionRuntimeStatus({
        OFFLINE_STRICT: 'false',
        GEMINI_API_KEY: 'secret',
        GAD_VISION_MAX_CALLS_PER_RUN: '0',
      }),
      { mode: 'offline_only', primaryProvider: 'none', fallbackProvider: null }
    );
    assert.deepEqual(
      resolveVisionRuntimeStatus({
        OFFLINE_STRICT: 'false',
        GEMINI_API_KEY: 'g-secret',
        GROQ_API_KEY: 'q-secret',
      }),
      { mode: 'hybrid', primaryProvider: 'gemini', fallbackProvider: 'groq' }
    );
    assert.deepEqual(
      resolveVisionRuntimeStatus({
        OFFLINE_STRICT: 'false',
        GAD_VISION_PRIMARY: 'ollama',
        GAD_VISION_ENDPOINT: 'http://127.0.0.1:11434/v1/chat/completions',
        GAD_VISION_FALLBACK: 'none',
      }),
      { mode: 'hybrid', primaryProvider: 'ollama', fallbackProvider: null }
    );
  });

  it('handles MIN/MAX suffixes, space-thousands, decimal commas, side-CWT, MISMATCH preservation, and phys-* sign-off (REV-004)', () => {
    const table: GadElevatorComparisonTable = {
      elevatorId: 'A1',
      inheritedFrom: null,
      counts: { total: 8, match: 7, mismatch: 1, verify: 0, missing: 0 },
      rows: [
        makeTableRow('A1', 'G_SHEET_CORE', 'car_internal_width', '1 500 mm', '1 500 mm'),
        makeTableRow('A1', 'G_SHEET_CORE', 'car_internal_depth', '1600 mm', '1600 mm'),
        makeTableRow('A1', 'G_SHEET_CORE', 'car_area', '2,40 m²', '2,40 m²'),
        makeTableRow('A1', 'G_SHEET_CORE', 'rated_load', '1 000 kg', '1 t'),
        makeTableRow('A1', 'G_SHEET_CORE', 'num_persons', '13', '13'),
        makeTableRow('A1', 'STRUCTURAL_DIM', 'shaft_width_ww', '2100 MIN', '2100 MIN'),
        makeTableRow('A1', 'STRUCTURAL_DIM', 'shaft_depth_wd', '2500 MAX', '2500 MAX'),
        makeTableRow('A1', 'STRUCTURAL_DIM', 'cwt_dbg', '2200 mm', '2200 mm'),
      ],
    };
    const dummyExtraction: GadProjectExtractionData = {
      version: 1,
      mappingVersion: 1,
      extractedAt: '2027-01-02T00:00:00.000Z',
      slPages: [],
      approvedPages: [],
      summary: {
        extractedAt: '2027-01-02T00:00:00.000Z',
        mappingVersion: 1,
        slPagesExtracted: 0,
        approvedPagesExtracted: 0,
        specParamCount: 0,
        dimensionCalloutCount: 0,
        floorChartCount: 0,
        digitalAnnotationCount: 0,
      },
    };
    const cleanAudit = runPhysicsInvariantAudit({
      extraction: dummyExtraction,
      elevatorTables: [table],
      hydratedElevators: ['A1'],
      inheritanceMap: new Map(),
    });
    assert.equal(cleanAudit.findings.length, 0, 'MIN/MAX, space-thousands, decimal commas, t, and side-CWT WD>WW must not false-positive');

    // End-to-end: MISMATCH status is preserved and verifying the row signs off phys-* and clears ms2Verdict
    const mapping: GadProjectMapping = {
      version: 1,
      locked: true,
      generatedAt: '2027-01-02T00:00:00.000Z',
      lockedAt: '2027-01-02T00:00:00.000Z',
      elevators: [{ elevatorId: 'A1', inSl: true, inApproved: true, status: 'MATCHED', similarToElevatorId: null, notes: '' }],
      sheetPairs: [{ pairId: 'pair-1', pairKind: 'EXACT_MATCH', sheetCategory: 'I_SHEET', label: 'I-1', slPageNumbers: [2], approvedPageNumbers: [2], coveredElevators: ['A1'], resolutionStatus: 'CONFIRMED', notes: '' }],
    };
    const extraction: GadProjectExtractionData = {
      version: 1,
      mappingVersion: 1,
      extractedAt: '2027-01-02T00:00:00.000Z',
      slPages: [
        {
          slot: 'slPdf',
          pageNumber: 2,
          sheetCategory: 'I_SHEET',
          sheetCode: 'I-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [],
          dimensionCallouts: [
            { parameterName: 'Shaft Headroom (SH)', canonicalKey: 'shaft_headroom_sh', elevatorScope: ['A1'], rawValue: '4200 mm', numericValue: 4200, unit: 'mm', sourcePage: 2, sourceRegion: 'DIMENSION_CALLOUT', extractionMethod: 'NATIVE_TEXT', confidence: 0.99 },
            { parameterName: 'Car Height (CH)', canonicalKey: 'car_height_ch', elevatorScope: ['A1'], rawValue: '2300 mm', numericValue: 2300, unit: 'mm', sourcePage: 2, sourceRegion: 'DIMENSION_CALLOUT', extractionMethod: 'NATIVE_TEXT', confidence: 0.99 },
          ],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
      ],
      approvedPages: [
        {
          slot: 'approvedPdf',
          pageNumber: 2,
          sheetCategory: 'I_SHEET',
          sheetCode: 'I-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [],
          dimensionCallouts: [
            { parameterName: 'Shaft Headroom (SH)', canonicalKey: 'shaft_headroom_sh', elevatorScope: ['A1'], rawValue: '2100 mm', numericValue: 2100, unit: 'mm', sourcePage: 2, sourceRegion: 'DIMENSION_CALLOUT', extractionMethod: 'NATIVE_TEXT', confidence: 0.99 },
            { parameterName: 'Car Height (CH)', canonicalKey: 'car_height_ch', elevatorScope: ['A1'], rawValue: '2300 mm', numericValue: 2300, unit: 'mm', sourcePage: 2, sourceRegion: 'DIMENSION_CALLOUT', extractionMethod: 'NATIVE_TEXT', confidence: 0.99 },
          ],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
      ],
      summary: { extractedAt: '2027-01-02T00:00:00.000Z', mappingVersion: 1, slPagesExtracted: 1, approvedPagesExtracted: 1, specParamCount: 0, dimensionCalloutCount: 4, floorChartCount: 0, digitalAnnotationCount: 0 },
    };

    const res = runDeterministicComparison({ mapping, extraction, redlines: null, slDiscovery: [], approvedDiscovery: [] });
    const shRow = res.elevatorTables?.[0]?.rows.find((r) => r.parameterKey === 'shaft_headroom_sh');
    assert.ok(shRow);
    assert.equal(shRow.status, 'MISMATCH', 'Physics note must preserve MISMATCH status');
    assert.ok((shRow.linkedPhysicsFindingIds ?? []).some((id) => id.startsWith('phys-approved-A1-sh_le_ch')));

    const verified = applyTableRowVerification({
      elevatorTables: res.elevatorTables,
      findings: res.findings,
      rowId: shRow.rowId,
      input: { decision: 'CONFIRMED_LOCAL_ONLY', comment: 'OCR typo checked' },
    });
    assert.equal(verified.found, true);
    const physFinding = verified.findings.find((f) => f.findingId.startsWith('phys-approved-A1-sh_le_ch'));
    assert.equal(physFinding?.signOff?.effectiveClassification, 'LOCAL_CONSTRUCTION_ONLY');
  });

  it('locks equivalent printed values when markupLocked or handwrittenOverride is set (REV-003) and surfaces total_shaft_width_ww (REV-005)', () => {
    const mapping: GadProjectMapping = {
      version: 1,
      locked: true,
      generatedAt: '2027-01-02T00:00:00.000Z',
      lockedAt: '2027-01-02T00:00:00.000Z',
      elevators: [{ elevatorId: 'A1', inSl: true, inApproved: true, status: 'MATCHED', similarToElevatorId: null, notes: '' }],
      sheetPairs: [{ pairId: 'pair-1', pairKind: 'EXACT_MATCH', sheetCategory: 'I_SHEET', label: 'I-1', slPageNumbers: [2], approvedPageNumbers: [2], coveredElevators: ['A1'], resolutionStatus: 'CONFIRMED', notes: '' }],
    };
    const extraction: GadProjectExtractionData = {
      version: 1,
      mappingVersion: 1,
      extractedAt: '2027-01-02T00:00:00.000Z',
      slPages: [
        {
          slot: 'slPdf',
          pageNumber: 2,
          sheetCategory: 'I_SHEET',
          sheetCode: 'I-1',
          extractionMethod: 'NATIVE_TEXT',
          specParams: [],
          dimensionCallouts: [
            { parameterName: 'Shaft Width (WW)', canonicalKey: 'shaft_width_ww', elevatorScope: ['A1'], rawValue: '2125 WW', numericValue: 2125, unit: 'mm', sourcePage: 2, sourceRegion: 'DIMENSION_CALLOUT', extractionMethod: 'NATIVE_TEXT', confidence: 0.99 },
            { parameterName: 'Total Shaft Width (Group WW)', canonicalKey: 'total_shaft_width_ww', elevatorScope: ['A1'], rawValue: '4400 WW', numericValue: 4400, unit: 'mm', sourcePage: 2, sourceRegion: 'DIMENSION_CALLOUT', extractionMethod: 'NATIVE_TEXT', confidence: 0.99 },
          ],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
      ],
      approvedPages: [
        {
          slot: 'approvedPdf',
          pageNumber: 2,
          sheetCategory: 'I_SHEET',
          sheetCode: 'I-1',
          extractionMethod: 'HYBRID',
          specParams: [],
          dimensionCallouts: [
            {
              parameterName: 'Shaft Width (WW)',
              canonicalKey: 'shaft_width_ww',
              elevatorScope: ['A1'],
              rawValue: '2125 WW',
              numericValue: 2125,
              unit: 'mm',
              sourcePage: 2,
              sourceRegion: 'DIMENSION_CALLOUT',
              extractionMethod: 'HYBRID',
              confidence: 0.95,
              verificationStatus: 'NEEDS_VERIFICATION',
              markupLocked: true,
              verificationNote: 'Blue pen/ink markup detected overlapping value — verify override (DEC-011)',
            },
            { parameterName: 'Total Shaft Width (Group WW)', canonicalKey: 'total_shaft_width_ww', elevatorScope: ['A1'], rawValue: '4600 WW', numericValue: 4600, unit: 'mm', sourcePage: 2, sourceRegion: 'DIMENSION_CALLOUT', extractionMethod: 'NATIVE_TEXT', confidence: 0.99 },
          ],
          floorCharts: [],
          digitalAnnotations: [],
          warnings: [],
        },
      ],
      summary: { extractedAt: '2027-01-02T00:00:00.000Z', mappingVersion: 1, slPagesExtracted: 1, approvedPagesExtracted: 1, specParamCount: 0, dimensionCalloutCount: 4, floorChartCount: 0, digitalAnnotationCount: 0 },
    };

    const res = runDeterministicComparison({ mapping, extraction, redlines: null, slDiscovery: [], approvedDiscovery: [] });
    const wwRow = res.elevatorTables?.[0]?.rows.find((r) => r.parameterKey === 'shaft_width_ww');
    assert.equal(wwRow?.status, 'VERIFY', 'markupLocked value must never clear silently as MATCH');
    const wwFinding = res.findings.find((f) => f.parameterKey === 'shaft_width_ww');
    assert.equal(wwFinding?.classification, 'REQUIRES_ENGINEERING_REVIEW');

    const totalWwRow = res.elevatorTables?.[0]?.rows.find((r) => r.parameterKey === 'total_shaft_width_ww');
    assert.equal(totalWwRow?.status, 'MISMATCH', 'total_shaft_width_ww must appear in elevatorTables');
    const totalWwFinding = res.findings.find((f) => f.parameterKey === 'total_shaft_width_ww');
    assert.equal(totalWwFinding?.classification, 'SUPPLY_LINE_IMPACT');
  });

  it('does not over-promote non-change APPROVAL_TICK visual markups overlapping a param to SUPPLY_LINE_IMPACT (REV-017)', () => {
    const mapping: GadProjectMapping = {
      version: 1,
      locked: true,
      generatedAt: '2027-01-02T00:00:00.000Z',
      lockedAt: '2027-01-02T00:00:00.000Z',
      elevators: [{ elevatorId: 'A1', inSl: true, inApproved: true, status: 'MATCHED', similarToElevatorId: null, notes: '' }],
      sheetPairs: [{ pairId: 'pair-1', pairKind: 'EXACT_MATCH', sheetCategory: 'I_SHEET', label: 'I-1', slPageNumbers: [2], approvedPageNumbers: [2], coveredElevators: ['A1'], resolutionStatus: 'CONFIRMED', notes: '' }],
    };
    const extraction: GadProjectExtractionData = {
      version: 1,
      mappingVersion: 1,
      extractedAt: '2027-01-02T00:00:00.000Z',
      slPages: [],
      approvedPages: [
        {
          slot: 'approvedPdf',
          pageNumber: 2,
          sheetCategory: 'I_SHEET',
          sheetCode: 'I-1',
          extractionMethod: 'RAPIDOCR_CROP',
          specParams: [],
          dimensionCallouts: [],
          floorCharts: [],
          digitalAnnotations: [],
          visualMarkups: [
            {
              markupId: 'vm-tick-1',
              pageNumber: 2,
              kind: 'COLOR_INK',
              inkColor: 'BLUE',
              rectNorm: [0.2, 0.2, 0.3, 0.3],
              locationLabel: 'Upper-Left',
              overlappingParamKeys: ['shaft_width_ww'],
              visionTranscription: 'OK Approved',
              markupAction: 'APPROVAL_TICK',
              printedText: '2125',
              revisedText: null,
              affectedElevators: ['A1'],
              confidence: 0.92,
              source: 'VISION_API',
            },
          ],
          warnings: [],
        },
      ],
      summary: { extractedAt: '2027-01-02T00:00:00.000Z', mappingVersion: 1, slPagesExtracted: 0, approvedPagesExtracted: 1, specParamCount: 0, dimensionCalloutCount: 0, floorChartCount: 0, digitalAnnotationCount: 0 },
    };
    const res = runDeterministicComparison({ mapping, extraction, redlines: null, slDiscovery: [], approvedDiscovery: [] });
    const f = res.findings.find((it) => it.findingId === 'vmarkup-vm-tick-1');
    assert.equal(f?.classification, 'REQUIRES_ENGINEERING_REVIEW');
  });
});
