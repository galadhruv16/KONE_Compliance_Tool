import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { promisify } from 'node:util';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { resolvePythonExecutable } from '../src/services/gads/pythonWorker.js';
import {
  computeMappingSummary,
  proposeProjectMapping,
} from '../src/services/gads/mappingProposal.service.js';
import { PageTriageWorker } from '../src/services/gads/pageTriage.service.js';
import {
  PdfInspectionResult,
  PdfInventoryInspector,
} from '../src/services/gads/pdfInventory.service.js';
import {
  SheetDiscoveryInput,
  SheetDiscoveryWorker,
} from '../src/services/gads/sheetDiscovery.service.js';
import { GadWorkspaceStore } from '../src/services/gads/workspace.store.js';
import { GadPageDiscovery, GadPageTriageState, GadSheetCategory } from '../src/types/gad.js';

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
    confidence: 0.92,
    reasons: ['unit-test'],
    ...overrides,
  };
}

function makeFakePdfBuffer(): Buffer {
  return Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
}

describe('GAD-F6 Dynamic Mapping Proposal Engine', () => {
  it('pairs exact sheets, Similar-To 1-to-many lifts, combined vs split floor charts, and flags missing SL coverage', () => {
    const slSheets: GadPageDiscovery[] = [
      makeDiscoveryPage(1, 'G_SHEET', {
        sheetCode: 'G-1',
        elevatorIds: ['TE1', 'TE2'],
      }),
      makeDiscoveryPage(2, 'LAYOUT_A_SHEET', {
        sheetCode: 'A-1',
        elevatorIds: ['TE1'],
      }),
      makeDiscoveryPage(3, 'LAYOUT_A_SHEET', {
        sheetCode: 'A-1',
        elevatorIds: ['TE2'],
      }),
      makeDiscoveryPage(4, 'FLOOR_CHART', {
        sheetCode: 'B-4',
        elevatorIds: ['TE1'],
      }),
      makeDiscoveryPage(5, 'FLOOR_CHART', {
        sheetCode: 'B-4',
        elevatorIds: ['TE2'],
      }),
      makeDiscoveryPage(6, 'LAYOUT_B_SHEET', {
        sheetCode: 'B-1',
        elevatorIds: ['TE3'],
      }),
    ];

    const approvedSheets: GadPageDiscovery[] = [
      makeDiscoveryPage(1, 'G_SHEET', {
        sheetCode: 'G-1',
        elevatorIds: ['TE1', 'TE2'],
      }),
      makeDiscoveryPage(2, 'LAYOUT_A_SHEET', {
        sheetCode: 'A-1',
        elevatorIds: ['TE1'],
        similarToRules: [
          {
            rawText: 'TE1 SIMILAR TO TE2',
            ruleType: 'SIMILAR_TO',
            primaryLiftId: 'TE1',
            coveredLiftIds: ['TE1', 'TE2'],
          },
        ],
      }),
      makeDiscoveryPage(3, 'FLOOR_CHART', {
        sheetCode: 'B-4',
        elevatorIds: ['TE1', 'TE2'],
      }),
      makeDiscoveryPage(4, 'I_SHEET', {
        sheetCode: 'I-1',
        elevatorIds: ['TE1'],
      }),
    ];

    const mapping = proposeProjectMapping(slSheets, approvedSheets);

    assert.strictEqual(mapping.locked, false);
    assert.strictEqual(mapping.elevators.length, 3);

    const te1 = mapping.elevators.find((e) => e.elevatorId === 'TE1');
    const te2 = mapping.elevators.find((e) => e.elevatorId === 'TE2');
    const te3 = mapping.elevators.find((e) => e.elevatorId === 'TE3');
    assert.ok(te1 && te2 && te3);
    assert.strictEqual(te1.status, 'MATCHED');
    assert.strictEqual(te2.status, 'MATCHED');
    assert.strictEqual(te2.similarToElevatorId, 'TE1');
    assert.strictEqual(te3.status, 'SL_ONLY');

    // G-1 exact match
    const gMatch = mapping.sheetPairs.find(
      (p) => p.sheetCategory === 'G_SHEET' && p.slPageNumbers.includes(1)
    );
    assert.ok(gMatch);
    assert.strictEqual(gMatch.pairKind, 'EXACT_MATCH');
    assert.deepStrictEqual(gMatch.approvedPageNumbers, [1]);

    // TE1 & TE2 SL A-1 sheets (p2, p3) must bundle onto shared Approved p2 via SIMILAR_TO_LINK
    const te2SimPair = mapping.sheetPairs.find(
      (p) => p.sheetCategory === 'LAYOUT_A_SHEET' && p.slPageNumbers.includes(3)
    );
    assert.ok(te2SimPair);
    assert.strictEqual(te2SimPair.pairKind, 'SIMILAR_TO_LINK');
    assert.deepStrictEqual(te2SimPair.slPageNumbers, [2, 3]);
    assert.deepStrictEqual(te2SimPair.approvedPageNumbers, [2]);

    // Floor Charts combined (Approved p3) <-> split (SL p4, SL p5)
    const fcLinks = mapping.sheetPairs.filter((p) => p.sheetCategory === 'FLOOR_CHART');
    assert.strictEqual(fcLinks.length, 1);
    assert.strictEqual(fcLinks[0].pairKind, 'FLOOR_CHART_LINK');
    assert.deepStrictEqual(fcLinks[0].slPageNumbers, [4, 5]);
    assert.deepStrictEqual(fcLinks[0].approvedPageNumbers, [3]);

    // Unequal SL sheet p6 (TE3 B-1) must default to FLAGGED_MISSING per DEC-011
    const unmatchedSl = mapping.sheetPairs.find(
      (p) => p.pairKind === 'UNMATCHED_SL_SHEET' && p.slPageNumbers.includes(6)
    );
    assert.ok(unmatchedSl);
    assert.strictEqual(unmatchedSl.resolutionStatus, 'FLAGGED_MISSING');
    assert.deepStrictEqual(unmatchedSl.approvedPageNumbers, []);

    // Unequal Approved sheet p4 (I-1) recorded as unmatched approved sheet
    const unmatchedApp = mapping.sheetPairs.find(
      (p) => p.pairKind === 'UNMATCHED_APPROVED_SHEET' && p.approvedPageNumbers.includes(4)
    );
    assert.ok(unmatchedApp);

    const summary = computeMappingSummary(mapping, new Date().toISOString());
    assert.strictEqual(summary.totalElevators, 3);
    assert.strictEqual(summary.matchedElevators, 2);
    assert.strictEqual(summary.unmatchedSlCount, 1);
    assert.strictEqual(summary.unmatchedApprovedCount, 1);
    assert.strictEqual(summary.floorChartLinkCount, 1);
    assert.strictEqual(summary.similarToLinkCount, 1);
    assert.strictEqual(summary.pairedCount, 3);
  });

  it('pairs M/S/L sheets by drawingNumber and avoids false SIMILAR_TO_LINK when tower caption covers no extra lifts', () => {
    const slSheets: GadPageDiscovery[] = [
      makeDiscoveryPage(1, 'LANDING_DRAWING', {
        sheetCode: 'L-1',
        drawingNumber: 'T-0009440925-04-60-L-1',
        elevatorIds: ['T3-PE01', 'T3-PE07', 'T3-FE01'],
      }),
      makeDiscoveryPage(2, 'CAR_INTERIOR_DRAWING', {
        sheetCode: 'M-1',
        drawingNumber: 'T-0009440925-04-60-M-1',
        elevatorIds: ['T3-PE01'],
      }),
      makeDiscoveryPage(3, 'CAR_INTERIOR_DRAWING', {
        sheetCode: 'M-1',
        drawingNumber: 'T-0009440925-05-10-M-1',
        elevatorIds: ['T3-PE07'],
      }),
      makeDiscoveryPage(4, 'COP_DRAWING', {
        sheetCode: 'S-1',
        drawingNumber: 'T-0009440925-06-10-S-1',
        elevatorIds: ['T3-FE01'],
      }),
    ];

    const approvedSheets: GadPageDiscovery[] = [
      makeDiscoveryPage(1, 'LANDING_DRAWING', {
        sheetCode: 'L-1',
        drawingNumber: 'T-0009440925-04-60-L-1',
        elevatorIds: ['T3-PE01', 'T3-PE07', 'T3-FE01'],
      }),
      makeDiscoveryPage(2, 'CAR_INTERIOR_DRAWING', {
        sheetCode: 'M-1',
        drawingNumber: 'T-0009440925-04-60-M-1',
        elevatorIds: ['T3-PE01'],
        similarToRules: [
          {
            rawText: 'Tower 3 similar to Tower 4 lift.',
            ruleType: 'SIMILAR_TO',
            primaryLiftId: null,
            coveredLiftIds: [],
          },
        ],
      }),
      makeDiscoveryPage(3, 'CAR_INTERIOR_DRAWING', {
        sheetCode: 'M-1',
        drawingNumber: 'T-0009440925-05-10-M-1',
        elevatorIds: ['T3-PE07'],
      }),
      makeDiscoveryPage(4, 'COP_DRAWING', {
        sheetCode: 'S-1',
        drawingNumber: 'T-0009440925-06-10-S-1',
        elevatorIds: ['T3-FE01'],
      }),
    ];

    const mapping = proposeProjectMapping(slSheets, approvedSheets);
    assert.strictEqual(mapping.sheetPairs.length, 4);
    for (const pair of mapping.sheetPairs) {
      assert.strictEqual(pair.pairKind, 'EXACT_MATCH', `Expected EXACT_MATCH for ${pair.label}`);
      assert.deepStrictEqual(pair.slPageNumbers, pair.approvedPageNumbers);
    }
    const summary = computeMappingSummary(mapping, new Date().toISOString());
    assert.strictEqual(summary.similarToLinkCount, 0);
    assert.strictEqual(summary.unmatchedSlCount, 0);
    assert.strictEqual(summary.unmatchedApprovedCount, 0);
  });

  it('merges split SL G-sheets, isolates I-sheet sub-views (Hook Plan vs MR vs Shaft Overview), and pairs co-hosted Floor 52 B-9', () => {
    const slSheets: GadPageDiscovery[] = [
      makeDiscoveryPage(1, 'G_SHEET', {
        sheetCode: 'G-1',
        elevatorIds: ['T1-PE01', 'T1-PE02', 'T1-PE03'],
      }),
      makeDiscoveryPage(2, 'G_SHEET', {
        sheetCode: 'G-2',
        elevatorIds: ['T1-PE04', 'T1-PE05', 'T1-PE06'],
      }),
      makeDiscoveryPage(3, 'I_SHEET', {
        sheetCode: 'I-1',
        subViews: ['CAR_SHAFT_SECTION', 'MACHINE_ROOM_PLAN'],
        elevatorIds: ['T1-PE01'],
      }),
      makeDiscoveryPage(4, 'I_SHEET', {
        sheetCode: 'I-7',
        subViews: ['MACHINE_ROOM_PLAN'],
        elevatorIds: ['T1-PE01', 'T1-PE02', 'T1-PE03', 'T1-PE04', 'T1-PE05', 'T1-PE06'],
      }),
      makeDiscoveryPage(5, 'I_SHEET', {
        sheetCode: 'I-8',
        subViews: ['SHAFT_OVERVIEW'],
        elevatorIds: ['T1-PE01', 'T1-PE02', 'T1-PE03', 'T1-PE04', 'T1-PE05', 'T1-PE06'],
      }),
      makeDiscoveryPage(6, 'FLOOR_CHART', {
        sheetCode: 'B-9 (Floor Chart)',
        subViews: ['FLOOR_CHART_SCHEDULE', 'LANDING_OPENING_VIEW'],
        elevatorIds: ['T1-PE01', 'T1-PE02', 'T1-PE03', 'T1-PE04'],
      }),
    ];

    const approvedSheets: GadPageDiscovery[] = [
      makeDiscoveryPage(1, 'G_SHEET', {
        sheetCode: 'G-1',
        elevatorIds: ['T1-PE01', 'T1-PE02', 'T1-PE03', 'T1-PE04', 'T1-PE05', 'T1-PE06'],
      }),
      makeDiscoveryPage(2, 'I_SHEET', {
        sheetCode: 'I-1',
        subViews: ['CAR_SHAFT_SECTION'],
        elevatorIds: ['T1-PE01'],
        similarToRules: [
          {
            rawText: 'T1-PE01 SIMILAR TO T1-PE02, T1-PE05, T1-PE06',
            ruleType: 'SIMILAR_TO',
            primaryLiftId: 'T1-PE01',
            coveredLiftIds: ['T1-PE01', 'T1-PE02', 'T1-PE05', 'T1-PE06'],
          },
        ],
      }),
      makeDiscoveryPage(3, 'I_SHEET', {
        sheetCode: 'I-7',
        subViews: ['MACHINE_ROOM_PLAN'],
        elevatorIds: ['T1-PE01', 'T1-PE02', 'T1-PE03', 'T1-PE04', 'T1-PE05', 'T1-PE06'],
      }),
      makeDiscoveryPage(4, 'I_SHEET', {
        sheetCode: 'I-8',
        subViews: ['SHAFT_OVERVIEW'],
        elevatorIds: ['T1-PE01', 'T1-PE02', 'T1-PE03', 'T1-PE04', 'T1-PE05', 'T1-PE06'],
      }),
      makeDiscoveryPage(5, 'I_SHEET', {
        sheetCode: 'I-5',
        subViews: ['HOOK_TERRACE_PLAN'],
        elevatorIds: ['T1-PE01', 'T1-PE02', 'T1-PE03', 'T1-PE04', 'T1-PE05', 'T1-PE06'],
      }),
      makeDiscoveryPage(6, 'LAYOUT_B_SHEET', {
        sheetCode: 'B-9',
        subViews: ['LANDING_OPENING_VIEW'],
        elevatorIds: ['T1-PE01', 'T1-PE02', 'T1-PE03', 'T1-PE04', 'T1-PE05', 'T1-PE06'],
      }),
    ];

    const mapping = proposeProjectMapping(slSheets, approvedSheets);

    // Split G-1/G-2 SL pages merge into single Approved G-1
    const gPairs = mapping.sheetPairs.filter((p) => p.sheetCategory === 'G_SHEET');
    assert.strictEqual(gPairs.length, 1);
    assert.deepStrictEqual(gPairs[0].slPageNumbers, [1, 2]);
    assert.deepStrictEqual(gPairs[0].approvedPageNumbers, [1]);

    // SHAFT_OVERVIEW (SL p5 <-> APP p4) and HOOK_TERRACE_PLAN (APP p5 unmatched) remain cleanly separated
    const shaftOverviewPair = mapping.sheetPairs.find((p) => p.slPageNumbers.includes(5));
    assert.ok(shaftOverviewPair);
    assert.deepStrictEqual(shaftOverviewPair.approvedPageNumbers, [4]);

    const hookUnmatched = mapping.sheetPairs.find(
      (p) => p.pairKind === 'UNMATCHED_APPROVED_SHEET' && p.approvedPageNumbers.includes(5)
    );
    assert.ok(hookUnmatched, 'Hook Terrace Plan must not falsely pair with SL I-7 MR or I-8 Shaft Overview');

    // Co-hosted Floor 52 B-9 pairs SL p6 (FLOOR_CHART w/ LANDING_OPENING_VIEW) <-> APP p6 (LAYOUT_B_SHEET)
    const b9Pair = mapping.sheetPairs.find((p) => p.approvedPageNumbers.includes(6));
    assert.ok(b9Pair);
    assert.deepStrictEqual(b9Pair.slPageNumbers, [6]);
    assert.notStrictEqual(b9Pair.pairKind, 'UNMATCHED_APPROVED_SHEET');
  });

  it('Phase A3: links combined G+I sheets against split G-1 + I-1 and cross-category Plan/Section splits via Tier 2 view-overlap', () => {
    // 1) SL combined G+I (1 page) <-> Approved split G-1 + I-1 (2 pages)
    const slCombinedGI: GadPageDiscovery[] = [
      makeDiscoveryPage(1, 'G_SHEET', {
        sheetCode: 'G-1',
        subViews: ['TECH_SPEC_TABLE', 'CAR_SHAFT_PLAN', 'CAR_SHAFT_SECTION'],
        elevatorIds: ['L1'],
      }),
    ];
    const appSplitGI: GadPageDiscovery[] = [
      makeDiscoveryPage(1, 'G_SHEET', {
        sheetCode: 'G-1',
        subViews: ['TECH_SPEC_TABLE'],
        elevatorIds: ['L1'],
      }),
      makeDiscoveryPage(2, 'I_SHEET', {
        sheetCode: 'I-1',
        subViews: ['CAR_SHAFT_PLAN', 'CAR_SHAFT_SECTION'],
        elevatorIds: ['L1'],
      }),
    ];
    const m1 = proposeProjectMapping(slCombinedGI, appSplitGI);
    assert.strictEqual(m1.sheetPairs.length, 1);
    assert.deepStrictEqual(m1.sheetPairs[0].slPageNumbers, [1]);
    assert.deepStrictEqual(m1.sheetPairs[0].approvedPageNumbers, [1, 2]);
    assert.strictEqual(m1.sheetPairs[0].pairKind, 'EXACT_MATCH');
    assert.strictEqual(m1.sheetPairs[0].resolutionStatus, 'PROPOSED');
    assert.match(m1.sheetPairs[0].notes, /CAR_SHAFT_PLAN/);

    // 2) Reverse: SL split G-1 + I-1 (2 pages) <-> Approved combined G+I (1 page)
    const m2 = proposeProjectMapping(appSplitGI, slCombinedGI);
    assert.strictEqual(m2.sheetPairs.length, 1);
    assert.deepStrictEqual(m2.sheetPairs[0].slPageNumbers, [1, 2]);
    assert.deepStrictEqual(m2.sheetPairs[0].approvedPageNumbers, [1]);
    assert.strictEqual(m2.sheetPairs[0].pairKind, 'EXACT_MATCH');

    // 3) Cross-category 1-to-2 split without conventional I_SHEET categories on Approved
    const slISheet: GadPageDiscovery[] = [
      makeDiscoveryPage(1, 'I_SHEET', {
        sheetCode: 'I-1',
        subViews: ['CAR_SHAFT_PLAN', 'LIFT_SECTION_VIEW', 'CAR_SHAFT_SECTION'],
        elevatorIds: ['FL1'],
      }),
    ];
    const appCrossSplit: GadPageDiscovery[] = [
      makeDiscoveryPage(1, 'UNKNOWN_NEEDS_REVIEW', {
        drawingNumber: 'CONSULT-01',
        subViews: ['CAR_SHAFT_PLAN'],
        elevatorIds: ['FL1'],
      }),
      makeDiscoveryPage(2, 'LAYOUT_B_SHEET', {
        drawingNumber: 'CONSULT-02',
        subViews: ['LIFT_SECTION_VIEW'],
        elevatorIds: ['FL1'],
      }),
    ];
    const m3 = proposeProjectMapping(slISheet, appCrossSplit);
    assert.strictEqual(m3.sheetPairs.length, 1);
    assert.strictEqual(m3.sheetPairs[0].sheetCategory, 'I_SHEET');
    assert.strictEqual(m3.sheetPairs[0].pairKind, 'EXACT_MATCH');
    assert.strictEqual(m3.sheetPairs[0].resolutionStatus, 'PROPOSED');
    assert.deepStrictEqual(m3.sheetPairs[0].slPageNumbers, [1]);
    assert.deepStrictEqual(m3.sheetPairs[0].approvedPageNumbers, [1, 2]);
    assert.match(m3.sheetPairs[0].notes, /CAR_SHAFT_PLAN/);
    assert.match(m3.sheetPairs[0].notes, /LIFT_SECTION_VIEW/);
  });

  it('Phase A3: pairs cross-category Floor Charts (FLOOR_CHART_LINK) & M/S sheets while rejecting Hook, cover, disjoint lifts, and Plan/Section mismatches', () => {
    const slSheets: GadPageDiscovery[] = [
      makeDiscoveryPage(1, 'FLOOR_CHART', {
        sheetCode: 'B-4 (Floor Chart)',
        subViews: ['FLOOR_CHART_SCHEDULE'],
        elevatorIds: ['P1'],
      }),
      makeDiscoveryPage(2, 'CAR_INTERIOR_DRAWING', {
        sheetCode: 'M-1',
        subViews: ['CAR_INTERIOR_ITEMS'],
        elevatorIds: ['P1'],
      }),
      makeDiscoveryPage(3, 'COP_DRAWING', {
        sheetCode: 'S-1',
        subViews: ['COP_PANEL_VIEW'],
        elevatorIds: ['P1'],
      }),
      // Disjoint elevator ID without Similar To -> must stay UNMATCHED_SL_SHEET
      makeDiscoveryPage(4, 'I_SHEET', {
        sheetCode: 'I-2',
        subViews: ['CAR_SHAFT_PLAN'],
        elevatorIds: ['P9'],
      }),
      // Section-only sheet when Approved only has Plan-only -> must NOT cross-pair via CAR_SHAFT_SECTION
      makeDiscoveryPage(5, 'I_SHEET', {
        sheetCode: 'I-3',
        subViews: ['LIFT_SECTION_VIEW', 'CAR_SHAFT_SECTION'],
        elevatorIds: ['P1'],
      }),
      // Incidental LANDING_OPENING_VIEW on A-sheet vs unmatched B-sheet -> must NOT falsely cross-pair
      makeDiscoveryPage(6, 'LAYOUT_A_SHEET', {
        sheetCode: 'A-1',
        subViews: ['AUTHORITY_CLEARANCE_TABLE', 'LANDING_OPENING_VIEW'],
        elevatorIds: ['P1'],
      }),
    ];

    const approvedSheets: GadPageDiscovery[] = [
      // Floor Chart hosted on a B-sheet without FLOOR_CHART primary category
      makeDiscoveryPage(1, 'LAYOUT_B_SHEET', {
        drawingNumber: 'LOCAL-B-1',
        subViews: ['FLOOR_CHART_SCHEDULE', 'BUILDER_PIT_FORCES'],
        elevatorIds: ['P1'],
      }),
      // Car interior items & COP combined on an unclassified sheet
      makeDiscoveryPage(2, 'UNKNOWN_NEEDS_REVIEW', {
        drawingNumber: 'LOCAL-INT-1',
        subViews: ['CAR_INTERIOR_ITEMS', 'COP_PANEL_VIEW'],
        elevatorIds: ['P1'],
      }),
      // Architectural cover sheet with empty content views -> must stay UNMATCHED_APPROVED_SHEET
      makeDiscoveryPage(3, 'UNKNOWN_NEEDS_REVIEW', {
        subViews: [],
        elevatorIds: ['P1'],
      }),
      // Standalone Hook Terrace Plan -> must never pair
      makeDiscoveryPage(4, 'I_SHEET', {
        subViews: ['HOOK_TERRACE_PLAN', 'CAR_SHAFT_PLAN'],
        elevatorIds: ['P1'],
      }),
      // Plan-only sheet for P1 (matches nothing since SL p4 is P9 and SL p5 is Section-only)
      makeDiscoveryPage(5, 'UNKNOWN_NEEDS_REVIEW', {
        subViews: ['CAR_SHAFT_PLAN', 'CAR_SHAFT_SECTION'],
        elevatorIds: ['P1'],
      }),
      // Extra B-sheet Landing Opening only
      makeDiscoveryPage(6, 'LAYOUT_B_SHEET', {
        subViews: ['LANDING_OPENING_VIEW'],
        elevatorIds: ['P1'],
      }),
    ];

    const mapping = proposeProjectMapping(slSheets, approvedSheets);

    // 1) Cross-category Floor Chart -> FLOOR_CHART_LINK
    const fcPair = mapping.sheetPairs.find((p) => p.slPageNumbers.includes(1));
    assert.ok(fcPair);
    assert.strictEqual(fcPair.pairKind, 'FLOOR_CHART_LINK');
    assert.strictEqual(fcPair.sheetCategory, 'FLOOR_CHART');
    assert.deepStrictEqual(fcPair.approvedPageNumbers, [1]);
    assert.strictEqual(fcPair.resolutionStatus, 'PROPOSED');

    // 2) Split SL M-1 (p2) + S-1 (p3) merged 2-to-1 onto combined Approved p2
    const msPair = mapping.sheetPairs.find((p) => p.approvedPageNumbers.includes(2));
    assert.ok(msPair);
    assert.deepStrictEqual(msPair.slPageNumbers, [2, 3]);
    assert.strictEqual(msPair.pairKind, 'EXACT_MATCH');
    assert.strictEqual(msPair.resolutionStatus, 'PROPOSED');

    // 3) Fail-loudly guards: SL p4 (P9), p5 (Section-only), p6 (A-1) remain FLAGGED_MISSING
    for (const unmatchedSlPage of [4, 5, 6]) {
      const row = mapping.sheetPairs.find(
        (p) => p.pairKind === 'UNMATCHED_SL_SHEET' && p.slPageNumbers.includes(unmatchedSlPage)
      );
      assert.ok(row, `Expected SL p${unmatchedSlPage} to remain UNMATCHED_SL_SHEET`);
      assert.strictEqual(row.resolutionStatus, 'FLAGGED_MISSING');
    }

    // 4) Cover (APP p3), Hook Terrace (APP p4), Plan-only (APP p5), extra B-sheet (APP p6) stay UNMATCHED_APPROVED_SHEET
    for (const unmatchedAppPage of [3, 4, 5, 6]) {
      const row = mapping.sheetPairs.find(
        (p) =>
          p.pairKind === 'UNMATCHED_APPROVED_SHEET' &&
          p.approvedPageNumbers.includes(unmatchedAppPage)
      );
      assert.ok(row, `Expected Approved p${unmatchedAppPage} to remain UNMATCHED_APPROVED_SHEET`);
    }
  });

  it('Phase A3: bridges cross-category view-overlap splits across Similar-To lifts', () => {
    const slSheets: GadPageDiscovery[] = [
      makeDiscoveryPage(1, 'G_SHEET', {
        sheetCode: 'G-1',
        subViews: ['TECH_SPEC_TABLE'],
        elevatorIds: ['TE1', 'TE2'],
      }),
      makeDiscoveryPage(2, 'I_SHEET', {
        sheetCode: 'I-2',
        subViews: ['CAR_SHAFT_PLAN'],
        elevatorIds: ['TE2'],
      }),
    ];
    const approvedSheets: GadPageDiscovery[] = [
      makeDiscoveryPage(1, 'G_SHEET', {
        sheetCode: 'G-1',
        subViews: ['TECH_SPEC_TABLE', 'CAR_SHAFT_PLAN'],
        elevatorIds: ['TE1'],
        similarToRules: [
          {
            rawText: 'TE1 SIMILAR TO TE2',
            ruleType: 'SIMILAR_TO',
            primaryLiftId: 'TE1',
            coveredLiftIds: ['TE1', 'TE2'],
          },
        ],
      }),
    ];

    const mapping = proposeProjectMapping(slSheets, approvedSheets);
    assert.strictEqual(mapping.sheetPairs.length, 1);
    assert.deepStrictEqual(mapping.sheetPairs[0].slPageNumbers, [1, 2]);
    assert.deepStrictEqual(mapping.sheetPairs[0].approvedPageNumbers, [1]);
    assert.deepStrictEqual(mapping.sheetPairs[0].coveredElevators, ['TE1', 'TE2']);
  });
});

describe('GAD-F6 Interactive Mapping REST API', () => {
  const tempRoots: string[] = [];

  after(async () => {
    await Promise.all(
      tempRoots.map((dir) => fs.rm(dir, { recursive: true, force: true }))
    );
  });

  async function buildTestApp() {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-gad-f6-'));
    tempRoots.push(tempRoot);
    const store = new GadWorkspaceStore(tempRoot);

    const inspector: PdfInventoryInspector = {
      async inspectAndRender(pdfPath: string, thumbsDir: string): Promise<PdfInspectionResult> {
        const isSl = path.basename(pdfPath).startsWith('sl');
        const pageCount = isSl ? 3 : 2;
        await fs.mkdir(thumbsDir, { recursive: true });
        const pages = [];
        for (let p = 1; p <= pageCount; p += 1) {
          const thumbFilename = `page_${String(p).padStart(4, '0')}.png`;
          await fs.writeFile(path.join(thumbsDir, thumbFilename), Buffer.from('PNG'));
          pages.push({
            pageNumber: p,
            widthPt: 1190,
            heightPt: 842,
            orientation: 'LANDSCAPE' as const,
            pdfRotationDeg: 0,
            textCharCount: 250,
            vectorPathCount: 1800,
            imageCount: 0,
            annotCount: 0,
            hasShxAnnotations: false,
            hasAdobeMarkups: false,
            encodingKind: isSl ? ('VARIPDM_VECTOR_STROKES' as const) : ('AUTOCAD_SHX' as const),
            thumbFilename,
          });
        }
        return {
          pageCount,
          producer: 'UnitTest',
          creator: 'UnitTest',
          documentEncodingSummary: isSl ? 'VARIPDM_VECTOR_STROKES' : 'AUTOCAD_SHX',
          pages,
        };
      },
    };

    const triageWorker: PageTriageWorker = {
      async triagePdf(pdfPath: string, normThumbsDir: string): Promise<GadPageTriageState[]> {
        const isSl = path.basename(pdfPath).startsWith('sl');
        const pageCount = isSl ? 3 : 2;
        await fs.mkdir(normThumbsDir, { recursive: true });
        const states: GadPageTriageState[] = [];
        for (let p = 1; p <= pageCount; p += 1) {
          const normThumbFilename = `page_${String(p).padStart(4, '0')}_norm.png`;
          await fs.writeFile(path.join(normThumbsDir, normThumbFilename), Buffer.from('PNG'));
          states.push({
            pageNumber: p,
            pageClass: 'CAD_DRAWING',
            autoSkipped: false,
            effectiveSkipped: false,
            manualOverride: null,
            detectedRotationFixDeg: 0,
            effectiveRotationDeg: 0,
            skewDeg: 0,
            confidence: 0.99,
            reasons: ['test'],
            normThumbFilename,
          });
        }
        return states;
      },
      async renderSingleNormalizedThumb(_pdfPath, _pageNumber, outPngPath) {
        await fs.writeFile(outPngPath, Buffer.from('PNG'));
      },
    };

    const discoveryWorker: SheetDiscoveryWorker = {
      async discoverPages(input: SheetDiscoveryInput): Promise<GadPageDiscovery[]> {
        const isSl = input.originalName.toLowerCase().includes('sl');
        if (isSl) {
          return [
            makeDiscoveryPage(1, 'G_SHEET', { sheetCode: 'G-1', elevatorIds: ['TE1', 'TE2'] }),
            makeDiscoveryPage(2, 'LAYOUT_A_SHEET', { sheetCode: 'A-1', elevatorIds: ['TE1'] }),
            makeDiscoveryPage(3, 'LAYOUT_B_SHEET', { sheetCode: 'B-1', elevatorIds: ['TE3'] }),
          ];
        }
        return [
          makeDiscoveryPage(1, 'G_SHEET', { sheetCode: 'G-1', elevatorIds: ['TE1', 'TE2'] }),
          makeDiscoveryPage(2, 'LAYOUT_A_SHEET', {
            sheetCode: 'A-1',
            elevatorIds: ['TE1'],
            similarToRules: [
              {
                rawText: 'TE1 SIMILAR TO TE2',
                ruleType: 'SIMILAR_TO',
                primaryLiftId: 'TE1',
                coveredLiftIds: ['TE1', 'TE2'],
              },
            ],
          }),
        ];
      },
    };

    const app = createApp({
      gadWorkspaceStore: store,
      gadPdfInspector: inspector,
      gadPageTriageWorker: triageWorker,
      gadSheetDiscoveryWorker: discoveryWorker,
    });

    return { app };
  }

  it('guards prerequisites, validates page bounds & self-references, persists lock, and invalidates on re-discover', async () => {
    const { app } = await buildTestApp();

    const createRes = await request(app)
      .post('/api/v1/gads/projects')
      .send({ projectName: 'Tower 1 Mapping Gate', towerOrScope: 'TE1-TE3' });
    assert.strictEqual(createRes.status, 201);
    const projectId = createRes.body.data.project.projectId as string;

    // 404 before mapping exists, 400 if proposing before discovery
    const earlyGet = await request(app).get(`/api/v1/gads/projects/${projectId}/mapping`);
    assert.strictEqual(earlyGet.status, 404);
    assert.strictEqual(earlyGet.body.error.code, 'MAPPING_NOT_FOUND');

    const earlyPropose = await request(app).post(
      `/api/v1/gads/projects/${projectId}/mapping/propose`
    );
    assert.strictEqual(earlyPropose.status, 400);
    assert.strictEqual(earlyPropose.body.error.code, 'DISCOVERY_NOT_RUN');

    // Upload -> Triage -> Discover
    const uploadRes = await request(app)
      .post(`/api/v1/gads/projects/${projectId}/files`)
      .attach('slPdf', makeFakePdfBuffer(), 'sl_bundle.pdf')
      .attach('approvedPdf', makeFakePdfBuffer(), 'approved_bundle.pdf');
    assert.strictEqual(uploadRes.status, 200);

    const triageRes = await request(app).post(`/api/v1/gads/projects/${projectId}/triage`);
    assert.strictEqual(triageRes.status, 200);

    const discoverRes = await request(app).post(`/api/v1/gads/projects/${projectId}/discover`);
    assert.strictEqual(discoverRes.status, 200);

    // Propose mapping
    const proposeRes = await request(app).post(
      `/api/v1/gads/projects/${projectId}/mapping/propose`
    );
    assert.strictEqual(proposeRes.status, 200);
    const proposedMapping = proposeRes.body.data.mapping;
    assert.strictEqual(proposedMapping.locked, false);
    assert.strictEqual(proposeRes.body.data.project.stage, 'DISCOVERED');
    assert.ok(proposeRes.body.data.project.mappingSummary);
    assert.strictEqual(proposeRes.body.data.project.mappingSummary.unmatchedSlCount, 1);

    // Validation: reject out-of-bounds SL page (99)
    const badPageRes = await request(app)
      .put(`/api/v1/gads/projects/${projectId}/mapping`)
      .send({
        elevators: proposedMapping.elevators,
        sheetPairs: [
          {
            ...proposedMapping.sheetPairs[0],
            slPageNumbers: [99],
          },
        ],
        lock: false,
      });
    assert.strictEqual(badPageRes.status, 400);
    assert.strictEqual(badPageRes.body.error.code, 'INVALID_MAPPING_PAGES');

    // Validation: reject self-referential Similar To
    const badSelfRefRes = await request(app)
      .put(`/api/v1/gads/projects/${projectId}/mapping`)
      .send({
        elevators: proposedMapping.elevators.map((e: any, idx: number) =>
          idx === 0 ? { ...e, similarToElevatorId: e.elevatorId } : e
        ),
        sheetPairs: proposedMapping.sheetPairs,
        lock: false,
      });
    assert.strictEqual(badSelfRefRes.status, 400);
    assert.strictEqual(badSelfRefRes.body.error.code, 'INVALID_MAPPING_INPUT');

    // Save draft then lock mapping
    const updatedPairs = proposedMapping.sheetPairs.map((pair: any) =>
      pair.pairKind === 'UNMATCHED_SL_SHEET'
        ? { ...pair, resolutionStatus: 'INTENTIONALLY_OMITTED', notes: 'Local hoistway revision only' }
        : pair
    );

    const draftRes = await request(app)
      .put(`/api/v1/gads/projects/${projectId}/mapping`)
      .send({
        elevators: proposedMapping.elevators,
        sheetPairs: updatedPairs,
        lock: false,
      });
    assert.strictEqual(draftRes.status, 200);
    assert.strictEqual(draftRes.body.data.mapping.locked, false);
    assert.strictEqual(draftRes.body.data.project.stage, 'DISCOVERED');

    const lockRes = await request(app)
      .put(`/api/v1/gads/projects/${projectId}/mapping`)
      .send({
        elevators: proposedMapping.elevators,
        sheetPairs: updatedPairs,
        lock: true,
      });
    assert.strictEqual(lockRes.status, 200);
    assert.strictEqual(lockRes.body.data.mapping.locked, true);
    assert.ok(lockRes.body.data.mapping.lockedAt);
    assert.strictEqual(lockRes.body.data.project.stage, 'MAPPED');
    assert.strictEqual(lockRes.body.data.project.mappingSummary.locked, true);

    // Paired PROPOSED rows promote to CONFIRMED upon lock; INTENTIONALLY_OMITTED persists
    const confirmedRow = lockRes.body.data.mapping.sheetPairs.find(
      (p: any) => p.pairKind === 'EXACT_MATCH'
    );
    const omittedRow = lockRes.body.data.mapping.sheetPairs.find(
      (p: any) => p.pairKind === 'UNMATCHED_SL_SHEET'
    );
    assert.strictEqual(confirmedRow.resolutionStatus, 'CONFIRMED');
    assert.strictEqual(omittedRow.resolutionStatus, 'INTENTIONALLY_OMITTED');

    // GET mapping returns locked mapping
    const getRes = await request(app).get(`/api/v1/gads/projects/${projectId}/mapping`);
    assert.strictEqual(getRes.status, 200);
    assert.strictEqual(getRes.body.data.mapping.locked, true);

    // Re-running discovery invalidates mapping.json and returns stage -> DISCOVERED
    const rediscoverRes = await request(app).post(
      `/api/v1/gads/projects/${projectId}/discover`
    );
    assert.strictEqual(rediscoverRes.status, 200);
    assert.strictEqual(rediscoverRes.body.data.project.stage, 'DISCOVERED');
    assert.strictEqual(rediscoverRes.body.data.project.mappingSummary, undefined);

    const postInvalidateGet = await request(app).get(
      `/api/v1/gads/projects/${projectId}/mapping`
    );
    assert.strictEqual(postInvalidateGet.status, 404);
  });

  it('GH-5 generalizes sheet classification, drawing IDs, abstention, and project-wide short lift ID vocab', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-gh5-discovery-'));
    try {
      const pyExe = await resolvePythonExecutable();
      const pyDir = path.resolve(process.cwd(), 'python');
      const execFileAsync = promisify(execFile);

      const pdfPath = path.join(tmpDir, 'short_lift_vocab.pdf');
      const specPath = path.join(tmpDir, 'discovery_spec.json');

      const script = `
import json, sys
from pathlib import Path
import fitz

sys.path.insert(0, ${JSON.stringify(pyDir)})
from pdf_utils import extract_slot_lift_ids, expand_lift_token_or_range
from discovery.classifiers import classify_sheet_category, extract_drawing_and_sheet_code
from discovery.pipeline import discover_pages

# 1. Slot-only short lift IDs vs generic body text
slot_ids = extract_slot_lift_ids("Equipment Number: L1, L2, P1-P3, Lift 4, G1, A1, B4, I2, R1, X1, Y1, E81, T1-PE01")
assert set(slot_ids) == {"T1-PE01", "P1", "P2", "P3", "LIFT-4", "L1", "L2"}, f"Unexpected slot_ids: {slot_ids}"
assert "L1" not in expand_lift_token_or_range("Wiring note L1 G1 B4")

# 2. Generalized drawing number & sheet code extraction
assert extract_drawing_and_sheet_code("T-0009493625-01-20-G-1") == ("T-0009493625-01-20-G-1", "G-1")
assert extract_drawing_and_sheet_code("PRJ-202601-G-1") == ("PRJ-202601-G-1", "G-1")
assert extract_drawing_and_sheet_code("KONE_12345_I2") == ("KONE_12345-I-2", "I-2")
assert extract_drawing_and_sheet_code("Sheet No: A-3") == (None, "A-3")

# 3. Weighted multi-signal sheet classification + abstention gate
fc_cat, fc_conf, _ = classify_sheet_category(
    "LAYOUT FOR BUILDER", "FLOOR CHART", "Floor No  Floor Mark  Floor Distance  Served Side", "B-4"
)
assert fc_cat == "FLOOR_CHART" and fc_conf >= 0.85

# Bare sheet code alone (< 0.45) and tight conflict (< 0.85 with margin < 0.12) must abstain
bare_cat, _, _ = classify_sheet_category("", "", "", "I-1")
assert bare_cat == "UNKNOWN_NEEDS_REVIEW"
ambig_cat, _, _ = classify_sheet_category("GENERAL", "", "Plan for hook at LMR", None)
assert ambig_cat == "UNKNOWN_NEEDS_REVIEW"

# 4. End-to-end 2-pass project_lift_vocab on SHX packet with short lift IDs L1 & L2
doc = fitz.open()
def add_shx(page, x, y, text):
    annot = page.add_freetext_annot(fitz.Rect(x, y, x + 180, y + 18), text)
    annot.set_info(title="AutoCAD SHX Text", content=text)
    annot.update()

p1 = doc.new_page(width=1190, height=842)
add_shx(p1, 50, 40, "TECHNICAL SPECIFICATION FOR ELEVATOR")
add_shx(p1, 50, 62, "Equipment Number")
add_shx(p1, 210, 62, "L1")
add_shx(p1, 270, 62, "L2")
add_shx(p1, 700, 720, "GENERAL DRAWING")
add_shx(p1, 700, 745, "PRJ-202601-G-1")
add_shx(p1, 700, 770, "Equipment Number: L1, L2")
for k in range(15):
    add_shx(p1, 50, 120 + k * 25, f"Spec Item {k+1}")

p2 = doc.new_page(width=1190, height=842)
add_shx(p2, 50, 40, "CAR AND SHAFT PLAN")
add_shx(p2, 50, 62, "FOR ELEVATOR(S): L1")
add_shx(p2, 50, 88, "L2 is similar elevator of L1")
add_shx(p2, 700, 720, "INSTALLATION LAYOUT")
add_shx(p2, 700, 745, "PRJ-202601-I-1")
add_shx(p2, 700, 770, "Equipment Number: L1, L2")
for k in range(15):
    add_shx(p2, 50, 140 + k * 25, f"Dim Callout {k+1}")

p3 = doc.new_page(width=1190, height=842)
add_shx(p3, 50, 40, "FORCES ON PIT")
add_shx(p3, 50, 65, "PLUMBING: L1")
add_shx(p3, 700, 720, "LAYOUT FOR BUILDER")
add_shx(p3, 700, 745, "PRJ-202601-B-1")
add_shx(p3, 700, 770, "Equipment Number: L1, L2")
for k in range(15):
    add_shx(p3, 50, 140 + k * 25, f"Builder Note {k+1}")

pdf_file = Path(${JSON.stringify(pdfPath)})
doc.save(str(pdf_file))
doc.close()

spec_file = Path(${JSON.stringify(specPath)})
spec_file.write_text(json.dumps({
    "pdfPath": str(pdf_file),
    "originalName": "short_lift_packet.pdf",
    "pages": [
        {"pageNumber": 1, "rotationDeg": 0, "skewDeg": 0.0},
        {"pageNumber": 2, "rotationDeg": 0, "skewDeg": 0.0},
        {"pageNumber": 3, "rotationDeg": 0, "skewDeg": 0.0},
    ],
}), encoding="utf-8")

res = discover_pages(spec_file)
print(json.dumps(res))
`;

      const { stdout } = await execFileAsync(pyExe, ['-c', script], { timeout: 60000 });
      const parsed = JSON.parse(stdout.trim());
      assert.strictEqual(parsed.ok, true);
      assert.strictEqual(parsed.pages.length, 3);

      const gPage = parsed.pages.find((p: any) => p.pageNumber === 1);
      const iPage = parsed.pages.find((p: any) => p.pageNumber === 2);
      const bPage = parsed.pages.find((p: any) => p.pageNumber === 3);
      assert.ok(gPage && iPage && bPage);
      assert.strictEqual(gPage.sheetCategory, 'G_SHEET');
      assert.strictEqual(gPage.drawingNumber, 'PRJ-202601-G-1');
      assert.strictEqual(gPage.sheetCode, 'G-1');
      assert.deepStrictEqual(gPage.elevatorIds, ['L1', 'L2']);

      assert.strictEqual(iPage.sheetCategory, 'I_SHEET');
      assert.strictEqual(iPage.drawingNumber, 'PRJ-202601-I-1');
      assert.strictEqual(iPage.sheetCode, 'I-1');
      assert.ok(iPage.elevatorIds.includes('L1'));
      assert.ok(iPage.elevatorIds.includes('L2'));
      const simRule = (iPage.similarToRules || []).find((r: any) => r.ruleType === 'SIMILAR_TO');
      assert.ok(simRule);
      assert.strictEqual(simRule.primaryLiftId, 'L1');
      assert.ok(simRule.coveredLiftIds.includes('L2'));

      assert.strictEqual(bPage.sheetCategory, 'LAYOUT_B_SHEET');
      assert.deepStrictEqual(bPage.elevatorIds, ['L1']);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('pairs split I-Sheet Plan vs Section and split B-Sheet Pit vs Guide Rails without sheet codes and ignores LANDING_OPENING_VIEW on non-B sheets', () => {
    const slSheets: GadPageDiscovery[] = [
      makeDiscoveryPage(1, 'G_SHEET', {
        elevatorIds: ['FL1'],
        subViews: ['TECH_SPEC_TABLE'],
      }),
      makeDiscoveryPage(2, 'I_SHEET', {
        elevatorIds: ['FL1'],
        subViews: ['LIFT_SECTION_VIEW', 'CAR_SHAFT_SECTION'],
      }),
      makeDiscoveryPage(3, 'I_SHEET', {
        elevatorIds: ['FL1'],
        subViews: ['CAR_SHAFT_PLAN', 'CAR_SHAFT_SECTION', 'SHAFT_OVERVIEW'],
      }),
      makeDiscoveryPage(4, 'LAYOUT_A_SHEET', {
        elevatorIds: ['FL1'],
        subViews: ['AUTHORITY_CLEARANCE_TABLE'],
      }),
      makeDiscoveryPage(5, 'LAYOUT_B_SHEET', {
        elevatorIds: ['FL1'],
        subViews: ['REACTION_LOADS_PIT', 'BUILDER_PIT_FORCES'],
      }),
      makeDiscoveryPage(6, 'LAYOUT_B_SHEET', {
        elevatorIds: ['FL1'],
        subViews: ['BUILDER_GUIDE_RAILS'],
      }),
      makeDiscoveryPage(7, 'FLOOR_CHART', {
        elevatorIds: ['FL1'],
        subViews: ['LANDING_OPENING_VIEW', 'FLOOR_CHART_SCHEDULE'],
      }),
    ];

    const approvedSheets: GadPageDiscovery[] = [
      makeDiscoveryPage(2, 'G_SHEET', {
        drawingNumber: 'KONE-GAD-FL1-02',
        elevatorIds: ['FL1'],
        subViews: ['TECH_SPEC_TABLE', 'LANDING_OPENING_VIEW'],
      }),
      makeDiscoveryPage(3, 'I_SHEET', {
        drawingNumber: 'KONE-GAD-FL1-03',
        elevatorIds: ['FL1'],
        subViews: ['CAR_SHAFT_PLAN', 'CAR_SHAFT_SECTION', 'SHAFT_OVERVIEW'],
      }),
      makeDiscoveryPage(4, 'LAYOUT_B_SHEET', {
        drawingNumber: 'KONE-GAD-FL1-04',
        elevatorIds: ['FL1'],
        subViews: ['REACTION_LOADS_PIT', 'BUILDER_PIT_FORCES'],
      }),
      makeDiscoveryPage(5, 'I_SHEET', {
        drawingNumber: 'KONE-GAD-FL1-05',
        elevatorIds: ['FL1'],
        subViews: ['LIFT_SECTION_VIEW', 'CAR_SHAFT_SECTION', 'LANDING_OPENING_VIEW'],
      }),
      makeDiscoveryPage(6, 'LAYOUT_A_SHEET', {
        drawingNumber: 'KONE-GAD-FL1-06',
        elevatorIds: ['FL1'],
        subViews: ['AUTHORITY_CLEARANCE_TABLE', 'LANDING_OPENING_VIEW'],
      }),
      makeDiscoveryPage(7, 'LAYOUT_B_SHEET', {
        drawingNumber: 'KONE-GAD-FL1-07',
        elevatorIds: ['FL1'],
        subViews: ['BUILDER_GUIDE_RAILS'],
      }),
      makeDiscoveryPage(8, 'FLOOR_CHART', {
        drawingNumber: 'KONE-GAD-FL1-08',
        elevatorIds: ['FL1'],
        subViews: ['LANDING_OPENING_VIEW', 'FLOOR_CHART_SCHEDULE'],
      }),
    ];

    const mapping = proposeProjectMapping(slSheets, approvedSheets);
    assert.deepStrictEqual(
      mapping.elevators.map((e) => e.elevatorId),
      ['FL1']
    );
    const pairKey = (slPg: number) =>
      mapping.sheetPairs.find((p) => p.slPageNumbers.includes(slPg))?.approvedPageNumbers;
    assert.deepStrictEqual(pairKey(1), [2]);
    assert.deepStrictEqual(pairKey(2), [5]);
    assert.deepStrictEqual(pairKey(3), [3]);
    assert.deepStrictEqual(pairKey(4), [6]);
    assert.deepStrictEqual(pairKey(5), [4]);
    assert.deepStrictEqual(pairKey(6), [7]);
    assert.deepStrictEqual(pairKey(7), [8]);
    assert.strictEqual(
      mapping.sheetPairs.filter(
        (p) => p.pairKind === 'UNMATCHED_SL_SHEET' || p.pairKind === 'UNMATCHED_APPROVED_SHEET'
      ).length,
      0
    );
  });

  it('OPT-06: marks co-hosted Landing Opening SL sheet as used and keeps disjoint Floor Chart towers separate', () => {
    // 1. Co-hosted Landing Opening pairing (REV-110)
    const coHostedMapping = proposeProjectMapping(
      [
        makeDiscoveryPage(1, 'LAYOUT_B_SHEET', {
          sheetCode: 'B-9',
          elevatorIds: ['T1-PE01'],
          subViews: ['LANDING_OPENING_VIEW'],
        }),
      ],
      [
        makeDiscoveryPage(1, 'LAYOUT_B_SHEET', {
          sheetCode: 'B-9',
          elevatorIds: ['T2-PE01'],
          subViews: ['LANDING_OPENING_VIEW'],
        }),
      ]
    );
    assert.strictEqual(
      coHostedMapping.sheetPairs.filter((p) => p.pairKind === 'EXACT_MATCH').length,
      1
    );
    assert.strictEqual(
      coHostedMapping.sheetPairs.filter((p) => p.pairKind === 'UNMATCHED_SL_SHEET').length,
      0
    );

    // 2. Disjoint tower Floor Charts plus an empty-elevatorIds Floor Chart (REV-113)
    const fcMapping = proposeProjectMapping(
      [
        makeDiscoveryPage(1, 'FLOOR_CHART', {
          sheetCode: 'B-1',
          elevatorIds: ['T1-PE01'],
          subViews: ['FLOOR_CHART_SCHEDULE'],
        }),
        makeDiscoveryPage(2, 'FLOOR_CHART', {
          sheetCode: 'B-2',
          elevatorIds: ['T2-PE01'],
          subViews: ['FLOOR_CHART_SCHEDULE'],
        }),
        makeDiscoveryPage(3, 'FLOOR_CHART', {
          sheetCode: 'B-3',
          elevatorIds: [],
          subViews: ['FLOOR_CHART_SCHEDULE'],
        }),
      ],
      [
        makeDiscoveryPage(1, 'FLOOR_CHART', {
          sheetCode: 'B-1',
          elevatorIds: ['T1-PE01'],
          subViews: ['FLOOR_CHART_SCHEDULE'],
        }),
        makeDiscoveryPage(2, 'FLOOR_CHART', {
          sheetCode: 'B-2',
          elevatorIds: ['T2-PE01'],
          subViews: ['FLOOR_CHART_SCHEDULE'],
        }),
      ]
    );
    const pairedFcs = fcMapping.sheetPairs.filter((p) => p.pairKind === 'FLOOR_CHART_LINK');
    assert.strictEqual(pairedFcs.length, 2, 'Tower A and Tower B must remain separate pairs');
    assert.deepStrictEqual(
      pairedFcs.find((p) => p.slPageNumbers.includes(1))?.approvedPageNumbers,
      [1]
    );
    assert.deepStrictEqual(
      pairedFcs.find((p) => p.slPageNumbers.includes(2))?.approvedPageNumbers,
      [2]
    );
    assert.deepStrictEqual(
      pairedFcs.find((p) => p.slPageNumbers.includes(1))?.coveredElevators,
      ['T1-PE01']
    );
    assert.deepStrictEqual(
      pairedFcs.find((p) => p.slPageNumbers.includes(2))?.coveredElevators,
      ['T2-PE01']
    );
  });
});
