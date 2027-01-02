import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { DwgWorkspaceStore } from '../src/services/dwg/dwgWorkspace.store.js';
import type {
  DwgDiscoveryWorker,
  DwgExtractionWorker,
  DwgIngestWorker,
  DwgOverlayWorker,
  DwgRenderWorker,
} from '../src/services/dwg/dwgWorkers.service.js';
import type { PageTriageWorker } from '../src/services/gads/pageTriage.service.js';
import type { SheetDiscoveryWorker } from '../src/services/gads/sheetDiscovery.service.js';
import type { SpecExtractionWorker } from '../src/services/gads/specExtraction.service.js';
import { GadWorkspaceStore } from '../src/services/gads/workspace.store.js';
import type { PdfBundleIngestWorker } from '../src/services/projects/pdfBundleIngest.service.js';
import { UnifiedProjectStore } from '../src/services/projects/unifiedProject.store.js';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

describe('Unified Projects API & Hybrid SL CAD <-> Approved PDF (/api/v1/projects)', () => {
  let tmpRoot = '';
  let projectsDir = '';
  let legacyPdfDir = '';
  let legacyDwgDir = '';
  let unifiedStore: UnifiedProjectStore;
  let gadStore: GadWorkspaceStore;
  let dwgStore: DwgWorkspaceStore;
  let app: ReturnType<typeof createApp>;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-unified-api-'));
    projectsDir = path.join(tmpRoot, 'projects');
    legacyPdfDir = path.join(tmpRoot, 'workspaces');
    legacyDwgDir = path.join(tmpRoot, 'dwg_workspaces');
    gadStore = new GadWorkspaceStore(legacyPdfDir);
    dwgStore = new DwgWorkspaceStore(legacyDwgDir);
    unifiedStore = new UnifiedProjectStore(projectsDir, gadStore, dwgStore);

    const stubDwgIngest: DwgIngestWorker = {
      async ingestSlot(input) {
        const dxfName = 'sheet_0001.dxf';
        await fs.writeFile(path.join(input.outDxfDir, dxfName), '0\nEOF\n', 'utf8');
        await fs.writeFile(path.join(input.outThumbsDir, 'page_0001.png'), TINY_PNG);
        return {
          uploadKind: 'MULTI_FILE',
          totalFilesReceived: input.uploadedFiles.length,
          activeSheetCount: 1,
          ignoredFiles: [],
          sheets: [
            {
              sheetIndex: 0,
              pageNumber: 1,
              originalFilename: input.uploadedFiles[0]!.originalName,
              relativePath: input.uploadedFiles[0]!.originalName,
              storedDwgFilename: null,
              storedDxfFilename: dxfName,
              sizeBytes: 6,
              sourceFormat: 'DXF',
              dwgVersion: 'AC1027',
              layoutNames: ['Model'],
              insunits: 4,
              visibleTextCount: 25,
              vectorLineCount: 120,
              dimensionCount: 10,
              rasterUnderlayCount: 0,
              unresolvedXrefs: [],
              offSheetEntityCount: 0,
              frameSource: 'BORDER',
              healthStatus: 'HEALTHY',
              healthWarnings: [],
              suspectedDuplicate: false,
              duplicateReason: null,
              thumbFilename: 'page_0001.png',
              effectiveSkipped: false,
              manualOverride: null,
            },
          ],
        };
      },
    };

    const stubPdfBundleIngest: PdfBundleIngestWorker = {
      async ingestSlot(input) {
        await fs.writeFile(input.outPdfPath, '%PDF-1.4\n%%EOF\n', 'utf8');
        await fs.writeFile(path.join(input.outThumbsDir, 'page_0001.png'), TINY_PNG);
        return {
          uploadKind: 'SINGLE_PDF',
          totalFilesReceived: input.uploadedFiles.length,
          ignoredFiles: [],
          sourceFiles: [
            {
              fileIndex: 0,
              originalFilename: input.uploadedFiles[0]!.originalName,
              relativePath: input.uploadedFiles[0]!.relativePath ?? input.uploadedFiles[0]!.originalName,
              startPage: 1,
              endPage: 1,
              pageCount: 1,
              sizeBytes: 15,
            },
          ],
          sizeBytes: 15,
          pageCount: 1,
          producer: 'Stub PDF',
          creator: 'Test',
          documentEncodingSummary: 'PURE_SCAN_NO_TEXT',
          pages: [
            {
              pageNumber: 1,
              widthPt: 842,
              heightPt: 595,
              orientation: 'LANDSCAPE',
              pdfRotationDeg: 0,
              textCharCount: 0,
              vectorPathCount: 0,
              imageCount: 1,
              annotCount: 0,
              hasShxAnnotations: false,
              hasAdobeMarkups: false,
              encodingKind: 'PURE_SCAN_NO_TEXT',
              thumbFilename: 'page_0001.png',
            },
          ],
        };
      },
    };

    const stubTriage: PageTriageWorker = {
      async triagePdf(_pdfPath, normDir) {
        await fs.writeFile(path.join(normDir, 'page_0001.png'), TINY_PNG);
        return [
          {
            pageNumber: 1,
            pageClass: 'DRAWING',
            autoSkipped: false,
            effectiveSkipped: false,
            manualOverride: null,
            detectedRotationFixDeg: 0,
            effectiveRotationDeg: 0,
            skewDeg: 0,
            confidence: 0.99,
            reasons: ['stub'],
            normThumbFilename: 'page_0001.png',
          },
        ];
      },
      async renderSingleNormalizedThumb(_pdfPath, _pageNumber, outPngPath) {
        await fs.writeFile(outPngPath, TINY_PNG);
      },
    };

    const stubDwgDiscovery: DwgDiscoveryWorker = {
      async discover(input) {
        if (input.mode === 'G_SHEETS_ONLY') {
          return {
            scan: {
              totalActivePagesChecked: 1,
              gSheetPages: [
                {
                  pageNumber: 1,
                  confidence: 0.98,
                  equipmentRaw: 'FL1',
                  detectedElevators: ['FL1'],
                  sapByElevator: { FL1: '10020030' },
                  reasons: ['G-sheet stub'],
                },
              ],
              detectedElevators: ['FL1'],
              sapByElevator: { FL1: '10020030' },
              warnings: [],
            },
          };
        }
        return {
          pages: [
            {
              pageNumber: 1,
              sheetCategory: 'G_SHEET',
              sheetCode: 'G-1',
              drawingNumber: 'DWG-G1',
              revisionTag: 'A',
              sheetPageLabel: '1/1',
              towerOrGroupTags: [],
              equipmentRaw: 'FL1',
              elevatorIds: ['FL1'],
              similarToRules: [],
              exceptionNotes: [],
              sourceMethod: 'NATIVE_AND_SHX',
              confidence: 0.98,
              reasons: ['CAD G-sheet'],
            },
          ],
        };
      },
    };

    const stubPdfDiscovery: SheetDiscoveryWorker = {
      async scanGSheetsOnly() {
        return {
          totalActivePagesChecked: 1,
          gSheetPages: [
            {
              pageNumber: 1,
              confidence: 0.96,
              equipmentRaw: 'FL1',
              detectedElevators: ['FL1'],
              sapByElevator: { FL1: '10020030' },
              reasons: ['PDF G-sheet stub'],
            },
          ],
          detectedElevators: ['FL1'],
          sapByElevator: { FL1: '10020030' },
          warnings: [],
        };
      },
      async discoverPages() {
        return [
          {
            pageNumber: 1,
            sheetCategory: 'G_SHEET',
            sheetCode: 'G-1',
            drawingNumber: 'PDF-G1',
            revisionTag: 'B',
            sheetPageLabel: '1/1',
            towerOrGroupTags: [],
            equipmentRaw: 'FL1',
            elevatorIds: ['FL1'],
            similarToRules: [],
            exceptionNotes: [],
            sourceMethod: 'RAPIDOCR_REGIONS',
            confidence: 0.94,
            reasons: ['PDF G-sheet'],
          },
        ];
      },
    };

    const stubDwgExtraction: DwgExtractionWorker = {
      async extract() {
        return {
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
                  parameterName: 'Equipment Number',
                  canonicalKey: 'equipment_number',
                  elevatorScope: ['FL1'],
                  rawValue: '10020030',
                  numericValue: null,
                  unit: null,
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
          ],
          approvedPages: [],
          slCadExtras: [],
          approvedCadExtras: [],
        };
      },
    };

    const stubPdfSpec: SpecExtractionWorker = {
      async extractSpecs() {
        return {
          slPages: [],
          approvedPages: [
            {
              slot: 'approvedPdf',
              pageNumber: 1,
              sheetCategory: 'G_SHEET',
              sheetCode: 'G-1',
              extractionMethod: 'RAPIDOCR_CROP',
              specParams: [
                {
                  parameterName: 'Rated Load',
                  canonicalKey: 'rated_load',
                  elevatorScope: ['FL1'],
                  rawValue: '1250 kg',
                  numericValue: 1250,
                  unit: 'kg',
                  sourcePage: 1,
                  sourceRegion: 'SPEC_TABLE',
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
        };
      },
    };

    const stubRender: DwgRenderWorker = {
      async renderPage(input) {
        await fs.writeFile(input.outPngPath, TINY_PNG);
        return { width: 1, height: 1, outputPath: input.outPngPath };
      },
    };

    const stubOverlay: DwgOverlayWorker = {
      async renderOverlay() {
        throw new Error('Overlay should never be invoked for hybrid CAD+PDF pairs');
      },
    };

    app = createApp({
      gadWorkspaceStore: gadStore,
      dwgWorkspaceStore: dwgStore,
      unifiedProjectStore: unifiedStore,
      dwgIngestWorker: stubDwgIngest,
      dwgDiscoveryWorker: stubDwgDiscovery,
      dwgExtractionWorker: stubDwgExtraction,
      dwgOverlayWorker: stubOverlay,
      dwgRenderWorker: stubRender,
      pdfBundleIngestWorker: stubPdfBundleIngest,
      gadPageTriageWorker: stubTriage,
      gadSheetDiscoveryWorker: stubPdfDiscovery,
      gadSpecExtractionWorker: stubPdfSpec,
    });
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('adopts legacy PDF & DWG workspaces read-only without mutating or deleting them', async () => {
    const legPdf = await gadStore.createProject({ projectName: 'Legacy PDF Tower' });
    const legDwg = await dwgStore.createProject({ projectName: 'Legacy DWG Tower' });

    const listRes = await request(app).get('/api/v1/projects');
    assert.equal(listRes.status, 200);
    const ids = (listRes.body.data.projects as Array<{ projectId: string; origin: string }>).map(
      (p) => [p.projectId, p.origin]
    );
    assert.ok(ids.some(([id, o]) => id === legPdf.projectId && o === 'LEGACY_PDF'));
    assert.ok(ids.some(([id, o]) => id === legDwg.projectId && o === 'LEGACY_DWG'));

    const dashRes = await request(app).get(`/api/v1/projects/${legPdf.projectId}/dashboard`);
    assert.equal(dashRes.status, 200);
    assert.equal(dashRes.body.data.project.origin, 'LEGACY_PDF');

    const delLegacy = await request(app).delete(`/api/v1/projects/${legPdf.projectId}`);
    assert.equal(delLegacy.status, 409);
    assert.equal(delLegacy.body.error.code, 'LEGACY_PROJECT_PROTECTED');
    assert.ok(await gadStore.getProject(legPdf.projectId), 'Legacy PDF workspace must remain intact');

    const mutateLegacy = await request(app)
      .patch(`/api/v1/projects/${legDwg.projectId}/gad/roster`)
      .send({ expectedCount: 1, declaredNames: ['FL1'] });
    assert.equal(mutateLegacy.status, 409);
    assert.equal(mutateLegacy.body.error.code, 'LEGACY_PROJECT_READ_ONLY_IN_UNIFIED_API');
  });

  it('runs the full hybrid SL CAD <-> Approved PDF lifecycle, enforces mixed-slot & overlay guards, and feeds Tab 1 & Tab 2 specs', async () => {
    // 1. Create Unified Project
    const createRes = await request(app)
      .post('/api/v1/projects')
      .send({ projectName: 'Hybrid Tower One', towerOrScope: 'Tower A', referenceNo: 'REF-1' });
    assert.equal(createRes.status, 201);
    const projectId = createRes.body.data.project.projectId as string;

    // 2. Empty project dashboard reports isNewEmptyProject = true
    const emptyDash = await request(app).get(`/api/v1/projects/${projectId}/dashboard`);
    assert.equal(emptyDash.status, 200);
    assert.equal(emptyDash.body.data.isNewEmptyProject, true);

    // 3. Reject mixed CAD + PDF in a single slot with 400 MIXED_SLOT_FORMAT_NOT_ALLOWED
    const mixedRes = await request(app)
      .post(`/api/v1/projects/${projectId}/gad/files`)
      .attach('slFiles', Buffer.from('0\nEOF\n'), 'G-1.dxf')
      .attach('slFiles', Buffer.from('%PDF-1.4\n%%EOF\n'), 'G-1.pdf');
    assert.equal(mixedRes.status, 400);
    assert.equal(mixedRes.body.error.code, 'MIXED_SLOT_FORMAT_NOT_ALLOWED');

    // 4. Upload SL CAD (.dxf) + Approved PDF (.pdf)
    const uploadRes = await request(app)
      .post(`/api/v1/projects/${projectId}/gad/files`)
      .attach('slFiles', Buffer.from('0\nEOF\n'), 'G-1.dxf')
      .attach('approvedFiles', Buffer.from('%PDF-1.4\n%%EOF\n'), 'Approved_G-1.pdf');
    assert.equal(uploadRes.status, 200);
    assert.equal(uploadRes.body.data.project.files.sl.format, 'CAD');
    assert.equal(uploadRes.body.data.project.files.approved.format, 'PDF');

    // 5. Thumbnail endpoint works for both CAD and PDF slots
    const slThumb = await request(app).get(`/api/v1/projects/${projectId}/gad/files/sl/pages/1/thumbnail`);
    assert.equal(slThumb.status, 200);
    assert.equal(slThumb.headers['content-type'], 'image/png');
    const appThumb = await request(app).get(`/api/v1/projects/${projectId}/gad/files/approved/pages/1/thumbnail`);
    assert.equal(appThumb.status, 200);

    // 6. Overlay is rejected for hybrid CAD+PDF pairs
    const ovRes = await request(app).get(`/api/v1/projects/${projectId}/gad/overlay?slPage=1&approvedPage=1`);
    assert.equal(ovRes.status, 400);
    assert.equal(ovRes.body.error.code, 'OVERLAY_REQUIRES_CAD_PAIR');

    // 7. Override PDF rotation
    const overrideRes = await request(app)
      .patch(`/api/v1/projects/${projectId}/gad/pages/override`)
      .send({ slot: 'approved', pageNumber: 1, rotationDeg: 90 });
    assert.equal(overrideRes.status, 200);

    // 8. Scan G-sheets & confirm roster
    const scanRes = await request(app).post(`/api/v1/projects/${projectId}/gad/roster/scan-gsheets`);
    assert.equal(scanRes.status, 200);
    const items = scanRes.body.data.project.rosterVerification.items as Array<{ itemId: string }>;
    const decisions = items.map((it) => ({ itemId: it.itemId, decision: 'APPROVED_SCANNED' }));
    const confirmRes = await request(app)
      .post(`/api/v1/projects/${projectId}/gad/roster/confirm`)
      .send({ decisions });
    assert.equal(confirmRes.status, 200);

    // 9. Discover & propose mapping, then lock mapping
    const discRes = await request(app).post(`/api/v1/projects/${projectId}/gad/discover-and-propose`);
    assert.equal(discRes.status, 200);
    const mapping = discRes.body.data.mapping;
    const saveRes = await request(app)
      .put(`/api/v1/projects/${projectId}/gad/mapping`)
      .send({ elevators: mapping.elevators, sheetPairs: mapping.sheetPairs, lock: true });
    assert.equal(saveRes.status, 200);
    assert.equal(saveRes.body.data.mapping.locked, true);

    // 10. Run hybrid analyze
    const analyzeRes = await request(app).post(`/api/v1/projects/${projectId}/gad/analyze`);
    assert.equal(analyzeRes.status, 200);
    const results = analyzeRes.body.data.results;
    assert.ok(results.findings.length >= 1, 'Expected mismatch finding between 1000 kg SL CAD and 1250 kg Approved PDF');

    // 11. Sign off finding
    const findingId = results.findings[0].findingId as string;
    const signOffRes = await request(app)
      .patch(`/api/v1/projects/${projectId}/gad/findings/${encodeURIComponent(findingId)}/sign-off`)
      .send({ decision: 'CONFIRMED_SL_IMPACT', comment: 'Confirmed impact' });
    assert.equal(signOffRes.status, 200);

    // 12. Verify table row with corrected SL value and confirm it reflects in Elevator Specs!
    const loadRow = (results.elevatorTables[0].rows as Array<{ rowId: string; parameterKey: string }>).find(
      (r) => r.parameterKey === 'rated_load'
    );
    assert.ok(loadRow, 'Expected rated_load row in elevatorTables');
    const verifyRes = await request(app)
      .patch(`/api/v1/projects/${projectId}/gad/table-rows/${encodeURIComponent(loadRow.rowId)}/verify`)
      .send({ decision: 'CONFIRMED_MATCH_OCR_CORRECTED', correctedSlValue: '1020 kg', comment: 'Verified CAD stamp' });
    assert.equal(verifyRes.status, 200);

    // 13. Save Order Form specs via Branch A contract and verify both Tab 1 & Tab 2
    await unifiedStore.saveOrderFormSpecs(projectId, {
      schemaVersion: 1,
      providerName: 'KTOC-TDS Branch A',
      updatedAt: '2027-01-02T03:00:00.000Z',
      sourceDocumentName: 'KTOC_Hybrid.pdf',
      elevators: [
        {
          elevatorId: 'FL1',
          fields: [
            { parameterKey: 'rated_load', parameterLabel: 'Rated Load', category: 'General', value: '1020', unit: 'kg' },
          ],
        },
      ],
    });

    const specsRes = await request(app).get(`/api/v1/projects/${projectId}/elevators/FL1/specs`);
    assert.equal(specsRes.status, 200);
    const loadSpec = (specsRes.body.data.slDrawings.gSheetCore as Array<{ canonicalKey: string; value: string; isVerifiedOverride: boolean }>).find(
      (f) => f.canonicalKey === 'rated_load'
    );
    assert.equal(loadSpec?.value, '1020 kg');
    assert.equal(loadSpec?.isVerifiedOverride, true);
    assert.equal(specsRes.body.data.orderForm.status, 'READY');
    assert.equal(specsRes.body.data.orderForm.matchedBy, 'ELEVATOR_ID');

    const finalDash = await request(app).get(`/api/v1/projects/${projectId}/dashboard`);
    assert.equal(finalDash.status, 200);
    assert.equal(finalDash.body.data.orderFormSummary.status, 'READY');
    assert.equal(finalDash.body.data.gadStatus.overlaySupported, false);

    // 14. Export XLSX & CSV
    const csvRes = await request(app).get(`/api/v1/projects/${projectId}/gad/export?format=csv`);
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.headers['content-type'] ?? '', /text\/csv/i);

    const xlsxRes = await request(app).get(`/api/v1/projects/${projectId}/gad/export?format=xlsx`);
    assert.equal(xlsxRes.status, 200);
    assert.match(xlsxRes.headers['content-type'] ?? '', /spreadsheetml/i);

    // 15. Delete Unified Project succeeds
    const delRes = await request(app).delete(`/api/v1/projects/${projectId}`);
    assert.equal(delRes.status, 200);
    assert.equal(delRes.body.data.deleted, true);
  });

  it('enforces multi-lift finding split, unlinked CONFIRMED_SL_IMPACT, Cache-Control, 404 SSE, 413 upload cap, and listProjects skips extraction.json (REV-002/010/012)', async () => {
    const createRes = await request(app)
      .post('/api/v1/projects')
      .send({ projectName: 'Hardening Regression Project' });
    assert.equal(createRes.status, 201);
    const projectId = createRes.body.data.project.projectId as string;
    const projectDir = path.join(projectsDir, projectId);

    // SSE 404 for unknown project
    const sseMissing = await request(app).get('/api/v1/projects/nonexistent-proj/gad/progress/stream');
    assert.equal(sseMissing.status, 404);

    // Cumulative upload byte cap -> 413
    const prevCap = process.env.GAD_MAX_TOTAL_UPLOAD_BYTES;
    process.env.GAD_MAX_TOTAL_UPLOAD_BYTES = '10';
    try {
      const tooLarge = await request(app)
        .post(`/api/v1/projects/${projectId}/gad/files`)
        .attach('slFiles', Buffer.from('0123456789ABCDEF'), 'big.pdf');
      assert.equal(tooLarge.status, 413);
      assert.equal(tooLarge.body.error.code, 'UPLOAD_TOO_LARGE');
    } finally {
      if (prevCap === undefined) delete process.env.GAD_MAX_TOTAL_UPLOAD_BYTES;
      else process.env.GAD_MAX_TOTAL_UPLOAD_BYTES = prevCap;
    }

    // Upload valid SL + Approved PDF to verify Cache-Control
    const upRes = await request(app)
      .post(`/api/v1/projects/${projectId}/gad/files`)
      .attach('slFiles', Buffer.from('%PDF-1.4\n%%EOF\n'), 'G-1.pdf')
      .attach('approvedFiles', Buffer.from('%PDF-1.4\n%%EOF\n'), 'G-1.pdf');
    assert.equal(upRes.status, 200);

    const noVersionThumb = await request(app).get(
      `/api/v1/projects/${projectId}/gad/files/sl/pages/1/thumbnail?variant=normalized`
    );
    assert.equal(noVersionThumb.status, 200);
    assert.equal(noVersionThumb.headers['cache-control'], 'no-store');

    const versionedThumb = await request(app).get(
      `/api/v1/projects/${projectId}/gad/files/sl/pages/1/thumbnail?variant=normalized&v=123`
    );
    assert.equal(versionedThumb.status, 200);
    assert.equal(versionedThumb.headers['cache-control'], 'private, max-age=300');

    // listProjects must not read extraction.json (even if corrupt/huge)
    await fs.writeFile(path.join(projectDir, 'extraction.json'), '{INVALID_JSON_NOT_READ', 'utf8');
    const listRes = await request(app).get('/api/v1/projects');
    assert.equal(listRes.status, 200);
    assert.ok(listRes.body.data.projects.some((p: { projectId: string }) => p.projectId === projectId));

    // Seed results.json with a shared multi-lift finding & an unlinked row
    await fs.writeFile(
      path.join(projectDir, 'results.json'),
      JSON.stringify({
        version: 1,
        comparedAt: '2027-01-02T00:00:00.000Z',
        extractionVersion: 1,
        redlineVersion: null,
        ms2Verdict: 'BLOCKED',
        findingCounts: { supplyLineImpact: 1, localConstructionOnly: 0, requiresReview: 0 },
        hydratedElevators: ['FL1', 'FL2'],
        similarToExpansions: [],
        floorDiffMatrices: [],
        cadSignals: [],
        findings: [
          {
            findingId: 'shared-ww',
            layer: 'SPEC_DIMENSION_DIFF',
            classification: 'SUPPLY_LINE_IMPACT',
            elevatorIds: ['FL1', 'FL2'],
            sheetCategory: 'I_SHEET',
            sheetCode: 'I-1',
            slPageNumber: 1,
            approvedPageNumber: 1,
            parameterKey: 'shaft_width_ww',
            title: 'WW Mismatch',
            slValue: '2100 mm',
            approvedValue: '2200 mm',
            rationale: 'Shared',
            slCropFilename: null,
            approvedCropFilename: null,
            similarToExpanded: false,
            signOff: null,
          },
        ],
        elevatorTables: [
          {
            elevatorId: 'FL1',
            inheritedFrom: null,
            counts: { total: 2, match: 1, mismatch: 1, verify: 0, missing: 0 },
            rows: [
              {
                rowId: 'row--FL1--STRUCTURAL_DIM--shaft_width_ww',
                elevatorId: 'FL1',
                section: 'STRUCTURAL_DIM',
                parameterKey: 'shaft_width_ww',
                parameterLabel: 'Shaft Width (WW)',
                component: 'Shaft',
                slSheetCode: 'I-1',
                slPageNumber: 1,
                approvedSheetCode: 'I-1',
                approvedPageNumber: 1,
                slValue: '2100 mm',
                approvedValue: '2200 mm',
                status: 'MISMATCH',
                initialStatus: 'MISMATCH',
                verificationNote: null,
                linkedFindingId: 'shared-ww',
                override: null,
              },
              {
                rowId: 'row--FL1--G_SHEET_CORE--rated_load',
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
                override: null,
              },
            ],
          },
        ],
      }),
      'utf8'
    );

    // 1. Verifying FL1 splits shared-ww so FL2 stays blocked
    const splitRes = await request(app)
      .patch(`/api/v1/projects/${projectId}/gad/table-rows/row--FL1--STRUCTURAL_DIM--shaft_width_ww/verify`)
      .send({ decision: 'CONFIRMED_LOCAL_ONLY', correctedApprovedValue: '2100 mm', comment: 'FL1 only' });
    assert.equal(splitRes.status, 200);
    const findingsAfterSplit = splitRes.body.data.results.findings as Array<{
      findingId: string;
      elevatorIds: string[];
      approvedValue: string;
      signOff: { effectiveClassification: string } | null;
    }>;
    const orig = findingsAfterSplit.find((f) => f.findingId === 'shared-ww');
    const split = findingsAfterSplit.find((f) => f.findingId === 'shared-ww--FL1');
    assert.deepEqual(orig?.elevatorIds, ['FL2']);
    assert.equal(orig?.signOff, null);
    assert.deepEqual(split?.elevatorIds, ['FL1']);
    assert.equal(split?.approvedValue, '2100 mm');
    assert.equal(split?.signOff?.effectiveClassification, 'LOCAL_CONSTRUCTION_ONLY');
    assert.equal(splitRes.body.data.results.ms2Verdict, 'BLOCKED');

    // 2. Marking unlinked row CONFIRMED_SL_IMPACT synthesizes a blocking finding
    const synthRes = await request(app)
      .patch(`/api/v1/projects/${projectId}/gad/table-rows/row--FL1--G_SHEET_CORE--rated_load/verify`)
      .send({ decision: 'CONFIRMED_SL_IMPACT', correctedApprovedValue: '1250 kg', comment: 'Missed change' });
    assert.equal(synthRes.status, 200);
    const synthFinding = (synthRes.body.data.results.findings as Array<{
      findingId: string;
      parameterKey: string;
      approvedValue: string;
      signOff: { effectiveClassification: string } | null;
    }>).find((f) => f.parameterKey === 'rated_load');
    assert.ok(synthFinding);
    assert.equal(synthFinding.approvedValue, '1250 kg');
    assert.equal(synthFinding.signOff?.effectiveClassification, 'SUPPLY_LINE_IMPACT');
  });

  it('cleans up opposite-format directories on CAD -> PDF slot switch (REV-011)', async () => {
    const createRes = await request(app)
      .post('/api/v1/projects')
      .send({ projectName: 'Slot Switch Cleanup Project' });
    assert.equal(createRes.status, 201);
    const projectId = createRes.body.data.project.projectId as string;
    const projectDir = path.join(projectsDir, projectId);

    const cadUp = await request(app)
      .post(`/api/v1/projects/${projectId}/gad/files`)
      .attach('slFiles', Buffer.from('0\nEOF\n'), 'I-1.dxf');
    assert.equal(cadUp.status, 200);
    assert.equal(cadUp.body.data.project.files.sl.format, 'CAD');
    await fs.access(path.join(projectDir, 'files', 'sl_dxf'));

    const pdfUp = await request(app)
      .post(`/api/v1/projects/${projectId}/gad/files`)
      .attach('slFiles', Buffer.from('%PDF-1.4\n%%EOF\n'), 'G-1.pdf');
    assert.equal(pdfUp.status, 200);
    assert.equal(pdfUp.body.data.project.files.sl.format, 'PDF');
    await assert.rejects(() => fs.access(path.join(projectDir, 'files', 'sl_dxf')));
    await assert.rejects(() => fs.access(path.join(projectDir, 'files', 'sl_raw')));
  });

  it('validates saveMapping, saveOrderFormSpecs, query params, ZIP64/corrupt ZIP detection, and read-only legacy Hi-Res adoption cache (REV-016/018/019/020/021/022)', async () => {
    const { inspectZipEntryNames, detectSlotUploadFormat } = await import('../src/services/projects/slotFormatDetector.js');
    const { runDwgDeterministicComparison } = await import('../src/services/dwg/dwgComparison.service.js');

    // 1. Hybrid SL CAD <-> Approved PDF suppresses false-positive SL baseline overrides (REV-016)
    const hybridRes = runDwgDeterministicComparison({
      mapping: {
        version: 1,
        locked: true,
        generatedAt: '2027-01-02T00:00:00.000Z',
        lockedAt: '2027-01-02T00:00:00.000Z',
        elevators: [{ elevatorId: 'FL1', inSl: true, inApproved: true, status: 'MATCHED', similarToElevatorId: null, notes: '' }],
        sheetPairs: [{ pairId: 'p1', pairKind: 'EXACT_MATCH', sheetCategory: 'I_SHEET', label: 'I-1', slPageNumbers: [1], approvedPageNumbers: [1], coveredElevators: ['FL1'], resolutionStatus: 'CONFIRMED', notes: '' }],
      },
      extraction: {
        version: 1,
        mappingVersion: 1,
        extractedAt: '2027-01-02T00:00:00.000Z',
        slPages: [],
        approvedPages: [],
        summary: { extractedAt: '2027-01-02T00:00:00.000Z', mappingVersion: 1, slPagesExtracted: 0, approvedPagesExtracted: 0, specParamCount: 0, dimensionCalloutCount: 0, floorChartCount: 0, digitalAnnotationCount: 0 },
        slCadExtras: [
          {
            slot: 'sl',
            pageNumber: 1,
            healthStatus: 'HEALTHY',
            healthWarnings: [],
            dimensionOverrides: [{ signalId: 'ovr-1', slot: 'sl', pageNumber: 1, dimCode: 'TRAVEL', displayedValue: 12000, measuredValue: 9000, overrideText: '12000', rectNorm: [0, 0, 0.1, 0.1] }],
            revClouds: [{ signalId: 'rc-1', slot: 'sl', pageNumber: 1, layer: 'REV', enclosedTexts: ['A'], rectNorm: [0, 0, 0.1, 0.1] }],
            freeTextNotes: [],
            kdsSignals: [],
          },
        ],
        approvedCadExtras: [],
      },
      slDiscovery: [],
      approvedDiscovery: [],
      slSheets: [{ sheetIndex: 0, pageNumber: 1, originalFilename: 'I-1.dxf', relativePath: 'I-1.dxf', storedDwgFilename: null, storedDxfFilename: 's1.dxf', sizeBytes: 10, sourceFormat: 'DXF', dwgVersion: 'AC1027', layoutNames: ['Model'], insunits: 4, visibleTextCount: 1, vectorLineCount: 1, dimensionCount: 1, rasterUnderlayCount: 0, unresolvedXrefs: [], offSheetEntityCount: 0, frameSource: 'BORDER', healthStatus: 'HEALTHY', healthWarnings: [], suspectedDuplicate: false, duplicateReason: null, thumbFilename: 'p1.png', effectiveSkipped: false, manualOverride: null }],
      approvedSheets: [],
    });
    assert.equal(hybridRes.cadSignals.dimensionOverrides.length, 0);
    assert.equal(hybridRes.cadSignals.revClouds.length, 0);

    // 2. Corrupt ZIP throws INVALID_ZIP_ARCHIVE (REV-020)
    const badZipPath = path.join(tmpRoot, 'bad.zip');
    await fs.writeFile(badZipPath, Buffer.from('not a real zip'));
    assert.equal(await inspectZipEntryNames(badZipPath), null);
    await assert.rejects(
      () => detectSlotUploadFormat([{ tempPath: badZipPath, originalName: 'bad.zip' }], 'AUTO'),
      (err: { code?: string }) => err.code === 'INVALID_ZIP_ARCHIVE'
    );

    // 3. saveOrderFormSpecs rejects malformed payload (REV-022) & saveMapping enforces DISCOVERY_NOT_RUN / validation (REV-018)
    const createRes = await request(app).post('/api/v1/projects').send({ projectName: 'Validation Project' });
    const projectId = createRes.body.data.project.projectId as string;
    await assert.rejects(
      () => unifiedStore.saveOrderFormSpecs(projectId, { schemaVersion: 1, providerName: '', sourceDocumentName: 'x', updatedAt: '', elevators: 'bad' as unknown as [] }),
      (err: { code?: string }) => err.code === 'INVALID_ORDER_FORM_SPECS'
    );

    const mapBeforeDisc = await request(app)
      .put(`/api/v1/projects/${projectId}/gad/mapping`)
      .send({ elevators: [], sheetPairs: [], lock: false });
    assert.equal(mapBeforeDisc.status, 400);
    assert.equal(mapBeforeDisc.body.error.code, 'DISCOVERY_NOT_RUN');

    // Invalid ?format= and ?variant= return 400 (REV-021)
    const badVariant = await request(app).get(`/api/v1/projects/${projectId}/gad/files/sl/pages/1/thumbnail?variant=bogus`);
    assert.equal(badVariant.status, 400);
    assert.equal(badVariant.body.error.code, 'INVALID_THUMBNAIL_VARIANT');

    await request(app)
      .post(`/api/v1/projects/${projectId}/gad/files`)
      .attach('slFiles', Buffer.from('%PDF-1.4\n%%EOF\n'), 'G-1.pdf')
      .attach('approvedFiles', Buffer.from('%PDF-1.4\n%%EOF\n'), 'G-1.pdf');
    await request(app).post(`/api/v1/projects/${projectId}/gad/discover-and-propose`);

    const selfRefMap = await request(app)
      .put(`/api/v1/projects/${projectId}/gad/mapping`)
      .send({
        elevators: [{ elevatorId: 'FL1', inSl: true, inApproved: true, status: 'MATCHED', similarToElevatorId: 'FL1', notes: '' }],
        sheetPairs: [],
        lock: false,
      });
    assert.equal(selfRefMap.status, 400);
    assert.equal(selfRefMap.body.error.code, 'INVALID_MAPPING_INPUT');

    const draftMap = await request(app)
      .put(`/api/v1/projects/${projectId}/gad/mapping`)
      .send({
        elevators: [{ elevatorId: 'FL1', inSl: true, inApproved: true, status: 'MATCHED', similarToElevatorId: null, notes: '' }],
        sheetPairs: [],
        lock: false,
      });
    assert.equal(draftMap.status, 200);
    assert.equal(draftMap.body.data.project.stage, 'DISCOVERED');

    // 4. Read-only legacy PDF Hi-Res render caches into .adopted_cache/ without touching workspaces/ (REV-019)
    const legacyId = 'legacy-pdf-ro';
    const legacyDir = path.join(legacyPdfDir, legacyId);
    await fs.mkdir(path.join(legacyDir, 'files'), { recursive: true });
    await fs.mkdir(path.join(legacyDir, 'pages', 'sl'), { recursive: true });
    await fs.writeFile(path.join(legacyDir, 'files', 'sl.pdf'), '%PDF-1.4\n%%EOF\n', 'utf8');
    await fs.writeFile(
      path.join(legacyDir, 'workspace.json'),
      JSON.stringify({
        projectId: legacyId,
        projectName: 'Legacy Read Only',
        towerOrScope: '',
        referenceNo: '',
        stage: 'TRIAGED',
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
        files: {
          slPdf: {
            originalName: 'sl.pdf',
            storedFilename: 'sl.pdf',
            sizeBytes: 15,
            pageCount: 1,
            uploadedAt: '2026-12-01T00:00:00.000Z',
            producer: 'Stub',
            creator: 'Stub',
            documentEncodingSummary: 'PURE_SCAN_NO_TEXT',
            pages: [],
            triage: [{ pageNumber: 1, pageClass: 'CAD_DRAWING', autoSkipped: false, effectiveSkipped: false, manualOverride: null, detectedRotationFixDeg: 0, effectiveRotationDeg: 0, skewDeg: 0, confidence: 0.99, reasons: [], normThumbFilename: 'page_0001.png' }],
          },
          approvedPdf: null,
        },
        ms2Verdict: 'PENDING',
        findingCounts: { supplyLineImpact: 0, localConstructionOnly: 0, requiresReview: 0 },
      }),
      'utf8'
    );
    const legacyThumb = await request(app).get(`/api/v1/projects/${legacyId}/gad/files/sl/pages/1/thumbnail?variant=hires`);
    assert.equal(legacyThumb.status, 200);
    await fs.access(path.join(projectsDir, '.adopted_cache', legacyId, 'pages', 'sl_hires', 'page_0001.png'));
    await assert.rejects(() => fs.access(path.join(legacyDir, 'pages', 'sl_hires')));
  });
});
