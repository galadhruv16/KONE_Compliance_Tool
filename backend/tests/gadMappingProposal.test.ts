import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import request from 'supertest';
import { createApp } from '../src/app.js';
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
});
