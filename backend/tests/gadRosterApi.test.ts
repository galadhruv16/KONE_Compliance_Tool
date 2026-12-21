import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import express from 'express';
import request from 'supertest';
import { createGadWorkspacesRouter } from '../src/routes/gadWorkspaces.routes.js';
import { PageTriageWorker } from '../src/services/gads/pageTriage.service.js';
import { PdfInventoryInspector } from '../src/services/gads/pdfInventory.service.js';
import {
  SheetDiscoveryInput,
  SheetDiscoveryWorker,
} from '../src/services/gads/sheetDiscovery.service.js';
import { GadWorkspaceStore } from '../src/services/gads/workspace.store.js';
import { GadConfirmedElevatorEntry } from '../src/types/gad.js';

const MINIMAL_PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n', 'ascii');

describe('Phase W3 — Backend Roster REST APIs, Stage Transitions & Mapping Integration', () => {
  const tempRoots: string[] = [];

  after(async () => {
    for (const dir of tempRoots) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  function setupTestApp(baseDir: string) {
    const store = new GadWorkspaceStore(baseDir);
    let triageCalled = 0;
    let lastConfirmedRosterPassed: GadConfirmedElevatorEntry[] | undefined;

    const inspector: PdfInventoryInspector = {
      async inspectAndRender(_pdfPath: string, thumbsDir: string) {
        await fs.mkdir(thumbsDir, { recursive: true });
        return {
          pageCount: 2,
          producer: 'MockPDF',
          creator: 'MockPDF',
          documentEncodingSummary: 'AUTOCAD_SHX',
          pages: [
            {
              pageNumber: 1,
              widthPt: 1190,
              heightPt: 842,
              orientation: 'LANDSCAPE',
              pdfRotationDeg: 0,
              textCharCount: 100,
              vectorPathCount: 20,
              imageCount: 0,
              annotCount: 30,
              hasShxAnnotations: true,
              hasAdobeMarkups: false,
              encodingKind: 'AUTOCAD_SHX',
              thumbFilename: 'page-001.png',
            },
            {
              pageNumber: 2,
              widthPt: 1190,
              heightPt: 842,
              orientation: 'LANDSCAPE',
              pdfRotationDeg: 0,
              textCharCount: 100,
              vectorPathCount: 20,
              imageCount: 0,
              annotCount: 30,
              hasShxAnnotations: true,
              hasAdobeMarkups: false,
              encodingKind: 'AUTOCAD_SHX',
              thumbFilename: 'page-002.png',
            },
          ],
        };
      },
    };

    const triageWorker: PageTriageWorker = {
      async triagePdf(_pdfPath: string, normThumbsDir: string) {
        await fs.mkdir(normThumbsDir, { recursive: true });
        triageCalled += 1;
        return [1, 2].map((n) => ({
          pageNumber: n,
          pageClass: 'CAD_DRAWING' as const,
          autoSkipped: false,
          effectiveSkipped: false,
          manualOverride: null,
          detectedRotationFixDeg: 0 as const,
          effectiveRotationDeg: 0 as const,
          skewDeg: 0,
          confidence: 0.96,
          reasons: ['mock'],
          normThumbFilename: `page-00${n}.png`,
        }));
      },
      async renderSingleNormalizedThumb() {
        return;
      },
    };

    const discoveryWorker: SheetDiscoveryWorker = {
      async scanGSheetsOnly() {
        return {
          totalActivePagesChecked: 2,
          gSheetPages: [
            {
              pageNumber: 1,
              sheetCode: 'G-1',
              drawingNumber: 'T-0001-G-1',
              equipmentRaw: 'B-FL01(46296785)',
              detectedElevators: ['B-FL01'],
              sapByElevator: { 'B-FL01': '46296785' },
              similarToCoveredElevators: [],
              sourceMethod: 'NATIVE_AND_SHX',
              confidence: 0.95,
            },
          ],
          detectedElevators: ['B-FL01'],
          sapByElevator: { 'B-FL01': '46296785' },
          warnings: [],
        };
      },
      async discoverPages(input: SheetDiscoveryInput) {
        lastConfirmedRosterPassed = input.confirmedRoster;
        return [
          {
            pageNumber: 1,
            sheetCategory: 'G_SHEET',
            sheetCode: 'G-1',
            drawingNumber: 'T-0001-G-1',
            revisionTag: 'R1',
            sheetPageLabel: '1(2)',
            towerOrGroupTags: ['B'],
            equipmentRaw: 'B-FL01',
            elevatorIds: ['B-FL01'],
            contractElevatorIds: ['B-FL01'],
            subViews: ['TECH_SPEC_TABLE'],
            discoveryMode: 'TITLE_BLOCK_CONVENTION',
            similarToRules: [],
            exceptionNotes: [],
            sourceMethod: 'NATIVE_AND_SHX',
            confidence: 0.95,
            reasons: ['mock'],
          },
          {
            pageNumber: 2,
            sheetCategory: 'I_SHEET',
            sheetCode: 'I-1',
            drawingNumber: 'T-0001-I-1',
            revisionTag: 'R1',
            sheetPageLabel: '2(2)',
            towerOrGroupTags: ['B'],
            equipmentRaw: 'B-FL01',
            elevatorIds: ['B-FL01'],
            contractElevatorIds: ['B-FL01'],
            subViews: ['CAR_SHAFT_PLAN'],
            discoveryMode: 'TITLE_BLOCK_CONVENTION',
            similarToRules: [],
            exceptionNotes: [],
            sourceMethod: 'NATIVE_AND_SHX',
            confidence: 0.94,
            reasons: ['mock'],
          },
        ];
      },
    };

    const app = express();
    app.use(express.json());
    app.use(
      '/api/v1/gads',
      createGadWorkspacesRouter(store, inspector, triageWorker, discoveryWorker)
    );
    return {
      app,
      getTriageCalled: () => triageCalled,
      getLastConfirmedRosterPassed: () => lastConfirmedRosterPassed,
    };
  }

  it('runs full roster lifecycle: create -> upload -> auto-triage scan -> reject incomplete -> confirm -> discover -> propose -> re-upload invalidates scan only', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-w3-api-'));
    tempRoots.push(tmpDir);
    const { app, getTriageCalled, getLastConfirmedRosterPassed } = setupTestApp(tmpDir);

    // 1. Create with declaredRoster
    const createRes = await request(app)
      .post('/api/v1/gads/projects')
      .send({
        projectName: 'Lavie Roster Test',
        declaredRoster: { expectedCount: 1, declaredNames: ['FL 01'] },
      })
      .expect(201);
    const projectId = createRes.body.data.project.projectId as string;
    assert.deepStrictEqual(createRes.body.data.project.declaredRoster.declaredNames, ['FL 01']);

    // 2. Upload both PDFs
    await request(app)
      .post(`/api/v1/gads/projects/${projectId}/files`)
      .attach('slPdf', MINIMAL_PDF, 'sl.pdf')
      .attach('approvedPdf', MINIMAL_PDF, 'approved.pdf')
      .expect(200);

    // 3. Scan G-sheets (auto-triages because triage hasn't run yet!)
    const scanRes = await request(app)
      .post(`/api/v1/gads/projects/${projectId}/roster/scan-gsheets`)
      .expect(200);
    assert.ok(getTriageCalled() >= 2, 'Expected auto-triage for both SL and Approved');
    const scannedProject = scanRes.body.data.project;
    assert.strictEqual(scannedProject.stage, 'ROSTER_PENDING');
    assert.strictEqual(scannedProject.rosterVerification.items[0].matchStatus, 'MINOR_DIFF_MATCH');
    assert.strictEqual(scannedProject.rosterVerification.items[0].suggestedCanonicalId, 'B-FL01');

    // 4. Reject incomplete confirm (empty decisions array or missing item) with 400
    await request(app)
      .post(`/api/v1/gads/projects/${projectId}/roster/confirm`)
      .send({ decisions: [] })
      .expect(400);

    // 5. Approve scanned B-FL01
    const itemId = scannedProject.rosterVerification.items[0].itemId as string;
    const confirmRes = await request(app)
      .post(`/api/v1/gads/projects/${projectId}/roster/confirm`)
      .send({ decisions: [{ itemId, decision: 'APPROVED_SCANNED' }] })
      .expect(200);
    assert.strictEqual(confirmRes.body.data.project.stage, 'ROSTER_CONFIRMED');
    assert.strictEqual(confirmRes.body.data.project.rosterVerification.status, 'CONFIRMED');
    assert.strictEqual(
      confirmRes.body.data.project.rosterVerification.confirmedRoster[0].canonicalId,
      'B-FL01'
    );

    // 6. Full discovery receives confirmedRoster
    await request(app).post(`/api/v1/gads/projects/${projectId}/discover`).expect(200);
    assert.ok(getLastConfirmedRosterPassed());
    assert.strictEqual(getLastConfirmedRosterPassed()![0]!.canonicalId, 'B-FL01');

    // 7. Propose mapping outputs strictly ["B-FL01"]
    const propRes = await request(app)
      .post(`/api/v1/gads/projects/${projectId}/mapping/propose`)
      .expect(200);
    assert.deepStrictEqual(
      propRes.body.data.mapping.elevators.map((e: { elevatorId: string }) => e.elevatorId),
      ['B-FL01']
    );

    // 8. Re-uploading PDF preserves declaredRoster & clears rosterVerification
    const reuploadRes = await request(app)
      .post(`/api/v1/gads/projects/${projectId}/files`)
      .attach('slPdf', MINIMAL_PDF, 'sl-v2.pdf')
      .expect(200);
    assert.deepStrictEqual(reuploadRes.body.data.project.declaredRoster.declaredNames, ['FL 01']);
    assert.strictEqual(reuploadRes.body.data.project.rosterVerification, undefined);

    // 9. PATCH /roster updates declaredRoster cleanly
    const patchRes = await request(app)
      .patch(`/api/v1/gads/projects/${projectId}/roster`)
      .send({ expectedCount: 2, declaredNames: ['PE01', 'PE02'] })
      .expect(200);
    assert.deepStrictEqual(patchRes.body.data.project.declaredRoster.declaredNames, ['PE01', 'PE02']);
    assert.strictEqual(patchRes.body.data.project.stage, 'FILES_UPLOADED');
  });

  it('keeps declaredRoster optional on POST /projects for backward compatibility', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-w3-legacy-'));
    tempRoots.push(tmpDir);
    const { app } = setupTestApp(tmpDir);
    const res = await request(app)
      .post('/api/v1/gads/projects')
      .send({ projectName: 'Legacy Caller' })
      .expect(201);
    assert.strictEqual(res.body.data.project.declaredRoster, undefined);
    assert.strictEqual(res.body.data.project.stage, 'CREATED');
  });

  it('rejects duplicate declaredNames, allows empty decisions when all EXACT_MATCH, and resets downstream state on triage/roster edits (M5, M9, L6)', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-w3-val-'));
    tempRoots.push(tmpDir);
    const { app } = setupTestApp(tmpDir);

    // Duplicate declaredNames rejected on POST /projects
    const dupCreate = await request(app)
      .post('/api/v1/gads/projects')
      .send({
        projectName: 'Dup Roster Test',
        declaredRoster: { expectedCount: 2, declaredNames: ['FL 01', 'FL01'] },
      })
      .expect(400);
    assert.strictEqual(dupCreate.body.error.code, 'INVALID_PROJECT_INPUT');

    // Exact-match project allows { decisions: [] } on confirm
    const exactCreate = await request(app)
      .post('/api/v1/gads/projects')
      .send({
        projectName: 'Exact Match Confirm',
        declaredRoster: { expectedCount: 1, declaredNames: ['B-FL01'] },
      })
      .expect(201);
    const projectId = exactCreate.body.data.project.projectId as string;

    // Duplicate declaredNames rejected on PATCH /roster
    const dupPatch = await request(app)
      .patch(`/api/v1/gads/projects/${projectId}/roster`)
      .send({ expectedCount: 2, declaredNames: ['B-FL01', 'BFL01'] })
      .expect(400);
    assert.strictEqual(dupPatch.body.error.code, 'INVALID_ROSTER_INPUT');

    await request(app)
      .post(`/api/v1/gads/projects/${projectId}/files`)
      .attach('slPdf', MINIMAL_PDF, 'sl.pdf')
      .attach('approvedPdf', MINIMAL_PDF, 'approved.pdf')
      .expect(200);
    await request(app).post(`/api/v1/gads/projects/${projectId}/roster/scan-gsheets`).expect(200);

    // { decisions: [] } succeeds when all items are already EXACT_MATCH
    const confirmExact = await request(app)
      .post(`/api/v1/gads/projects/${projectId}/roster/confirm`)
      .send({ decisions: [] })
      .expect(200);
    assert.strictEqual(confirmExact.body.data.project.stage, 'ROSTER_CONFIRMED');

    // Duplicate canonical IDs rejected with 400 INVALID_ROSTER_DECISION
    await request(app).post(`/api/v1/gads/projects/${projectId}/discover-and-propose`).expect(200);

    // PATCH /triage clears rosterVerification and resets findingCounts
    const triagePatch = await request(app)
      .patch(`/api/v1/gads/projects/${projectId}/triage`)
      .send({ slot: 'slPdf', pageNumber: 2, manualOverride: 'SKIP' })
      .expect(200);
    assert.strictEqual(triagePatch.body.data.project.rosterVerification, undefined);
    assert.deepStrictEqual(triagePatch.body.data.project.findingCounts, {
      supplyLineImpact: 0,
      localConstructionOnly: 0,
      requiresReview: 0,
    });

    // PATCH /roster on later-stage project clears rosterVerification, mappingSummary, findingCounts
    await request(app).post(`/api/v1/gads/projects/${projectId}/roster/scan-gsheets`).expect(200);
    const patchRoster = await request(app)
      .patch(`/api/v1/gads/projects/${projectId}/roster`)
      .send({ expectedCount: 1, declaredNames: ['PE01'] })
      .expect(200);
    assert.strictEqual(patchRoster.body.data.project.rosterVerification, undefined);
    assert.strictEqual(patchRoster.body.data.project.mappingSummary, undefined);
    assert.deepStrictEqual(patchRoster.body.data.project.findingCounts, {
      supplyLineImpact: 0,
      localConstructionOnly: 0,
      requiresReview: 0,
    });

    // Duplicate canonical ID rejection via confirm API on 2-lift conflict
    const twoLiftCreate = await request(app)
      .post('/api/v1/gads/projects')
      .send({
        projectName: 'Dup Confirm API',
        declaredRoster: { expectedCount: 2, declaredNames: ['A-FL01', 'B-FL01'] },
      })
      .expect(201);
    const p2 = twoLiftCreate.body.data.project.projectId as string;
    await request(app)
      .post(`/api/v1/gads/projects/${p2}/files`)
      .attach('slPdf', MINIMAL_PDF, 'sl.pdf')
      .attach('approvedPdf', MINIMAL_PDF, 'approved.pdf')
      .expect(200);
    const s2 = await request(app)
      .post(`/api/v1/gads/projects/${p2}/roster/scan-gsheets`)
      .expect(200);
    const items = s2.body.data.project.rosterVerification.items;
    const dupConfirm = await request(app)
      .post(`/api/v1/gads/projects/${p2}/roster/confirm`)
      .send({
        decisions: [
          { itemId: items[0].itemId, decision: 'CUSTOM_NAME', customName: 'B-FL01' },
          { itemId: items[1].itemId, decision: 'CUSTOM_NAME', customName: 'BFL01' },
        ],
      })
      .expect(400);
    assert.strictEqual(dupConfirm.body.error.code, 'INVALID_ROSTER_DECISION');
  });
});
