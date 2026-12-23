import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createDwgWorkspacesController } from '../src/controllers/dwgWorkspaces.controller.js';
import { createExtractionRedlineHandlers } from '../src/controllers/gads/extractionRedlines.handlers.js';
import { GadWorkspaceStore } from '../src/services/gads/workspace.store.js';
import { DwgWorkspaceStore } from '../src/services/dwg/dwgWorkspace.store.js';
import { PdfValidationError } from '../src/services/gads/pdfInventory.service.js';
import { PythonWorkerError } from '../src/services/gads/pythonWorker.js';
import { PythonDwgIngestWorker } from '../src/services/dwg/dwgWorkers.service.js';
import type {
  DwgDiscoveryWorker,
  DwgExtractionWorker,
  DwgIngestWorker,
  DwgOverlayWorker,
  DwgRenderWorker,
} from '../src/services/dwg/dwgWorkers.service.js';
import type { GadPageDiscovery } from '../src/types/gad.js';
import type { DwgSheetInventoryItem } from '../src/types/dwg.js';

const MIN_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41,
  0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
  0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d,
  0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
]);

function makeSheet(pageNumber: number, originalFilename: string): DwgSheetInventoryItem {
  return {
    sheetIndex: pageNumber - 1,
    pageNumber,
    originalFilename,
    relativePath: originalFilename,
    storedDwgFilename: null,
    storedDxfFilename: `sheet_${String(pageNumber).padStart(4, '0')}.dxf`,
    sizeBytes: 128,
    sourceFormat: 'DXF',
    dwgVersion: 'AC1024',
    layoutNames: [],
    insunits: 4,
    visibleTextCount: 30,
    vectorLineCount: 150,
    dimensionCount: 8,
    rasterUnderlayCount: 0,
    unresolvedXrefs: [],
    offSheetEntityCount: 0,
    frameSource: 'BLOCK:Border',
    healthStatus: 'HEALTHY',
    healthWarnings: [],
    suspectedDuplicate: pageNumber === 2,
    duplicateReason: pageNumber === 2 ? 'Duplicate copy' : null,
    thumbFilename: `page_${String(pageNumber).padStart(4, '0')}.png`,
    effectiveSkipped: false,
    manualOverride: null,
  };
}

function makeDiscovery(pageNumber: number): GadPageDiscovery {
  return {
    pageNumber,
    sheetCategory: 'G_SHEET',
    sheetCode: 'G-1',
    drawingNumber: 'T-100-G-1',
    revisionTag: 'R0',
    sheetPageLabel: `${pageNumber} (1)`,
    towerOrGroupTags: [],
    equipmentRaw: 'PE01',
    elevatorIds: ['PE01'],
    similarToRules: [],
    exceptionNotes: [],
    sourceMethod: 'NATIVE_AND_SHX',
    confidence: 0.98,
    reasons: [],
    subViews: ['TECH_SPEC_TABLE'],
    discoveryMode: 'TITLE_BLOCK_CONVENTION',
  };
}

function binaryParser(
  res: request.Response,
  callback: (err: Error | null, body: Buffer) => void
) {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => callback(null, Buffer.concat(chunks)));
}

function makeNoopDwgWorkers() {
  const discoveryWorker: DwgDiscoveryWorker = {
    async discover() {
      return {};
    },
  };
  const extractionWorker: DwgExtractionWorker = {
    async extract() {
      return { slPages: [], approvedPages: [], slCadExtras: [], approvedCadExtras: [] };
    },
  };
  const overlayWorker: DwgOverlayWorker = {
    async renderOverlay() {
      return {
        width: 0,
        height: 0,
        samePixels: 0,
        onlySlPixels: 0,
        onlyApprovedPixels: 0,
        diffRatio: 0,
      };
    },
  };
  const renderWorker: DwgRenderWorker = {
    async renderPage(input) {
      return { width: 0, height: 0, outputPath: input.outPngPath };
    },
  };
  return { discoveryWorker, extractionWorker, overlayWorker, renderWorker };
}

describe('DWG Workspaces REST API (/api/v1/dwg-gads)', () => {
  it('runs the full isolated E2E workflow from project create through export, overlay, SSE, and delete', async () => {
    const tempGadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-api-gad-iso-'));
    const tempDwgDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-api-dwg-iso-'));
    const tempFiles: string[] = [];

    const ingestWorker: DwgIngestWorker = {
      async ingestSlot(input) {
        for (const f of input.uploadedFiles) {
          tempFiles.push(f.tempPath);
        }
        await fs.mkdir(input.outDxfDir, { recursive: true });
        await fs.mkdir(input.outThumbsDir, { recursive: true });
        await fs.writeFile(path.join(input.outDxfDir, 'sheet_0001.dxf'), 'DXF1', 'utf8');
        await fs.writeFile(path.join(input.outDxfDir, 'sheet_0002.dxf'), 'DXF2', 'utf8');
        await fs.writeFile(path.join(input.outThumbsDir, 'page_0001.png'), MIN_PNG);
        return {
          uploadKind: 'MULTI_FILE',
          totalFilesReceived: input.uploadedFiles.length,
          activeSheetCount: 2,
          ignoredFiles: [],
          sheets: [makeSheet(1, 'T1-G-1.dxf'), makeSheet(2, 'T1-G-1 - Copy.dxf')],
        };
      },
    };

    const discoveryWorker: DwgDiscoveryWorker = {
      async discover(input) {
        if (input.mode === 'G_SHEETS_ONLY') {
          return {
            scan: {
              totalActivePagesChecked: 1,
              gSheetPages: [
                {
                  pageNumber: 1,
                  sheetCode: 'G-1',
                  drawingNumber: 'T-100-G-1',
                  equipmentRaw: 'PE01',
                  detectedElevators: ['PE01'],
                  sapByElevator: {},
                  similarToCoveredElevators: [],
                  sourceMethod: 'NATIVE_AND_SHX',
                  confidence: 0.98,
                },
              ],
              detectedElevators: ['PE01'],
              sapByElevator: {},
              warnings: [],
            },
          };
        }
        return { pages: input.sheets.map((s) => makeDiscovery(s.pageNumber)) };
      },
    };

    const extractionWorker: DwgExtractionWorker = {
      async extract(input) {
        return {
          slPages: input.slSheets.map((s) => ({
            slot: 'slPdf' as const,
            pageNumber: s.pageNumber,
            sheetCategory: s.sheetCategory,
            sheetCode: s.sheetCode,
            extractionMethod: 'NATIVE_TEXT' as const,
            specParams: [
              {
                parameterName: 'Rated load',
                canonicalKey: 'rated_load',
                component: 'Technical Specification',
                elevatorScope: ['PE01'],
                rawValue: '1000 kg',
                numericValue: 1000,
                unit: 'kg',
                sourcePage: s.pageNumber,
                sourceRegion: 'SPEC_TABLE' as const,
                extractionMethod: 'NATIVE_TEXT' as const,
                confidence: 1,
                verificationStatus: 'VERIFIED' as const,
                sourceView: 'TECH_SPEC_TABLE' as const,
              },
            ],
            dimensionCallouts: [],
            floorCharts: [],
            digitalAnnotations: [],
            warnings: [],
          })),
          approvedPages: input.approvedSheets.map((s) => ({
            slot: 'approvedPdf' as const,
            pageNumber: s.pageNumber,
            sheetCategory: s.sheetCategory,
            sheetCode: s.sheetCode,
            extractionMethod: 'NATIVE_TEXT' as const,
            specParams: [
              {
                parameterName: 'Rated load',
                canonicalKey: 'rated_load',
                component: 'Technical Specification',
                elevatorScope: ['PE01'],
                rawValue: '1000 kg',
                numericValue: 1000,
                unit: 'kg',
                sourcePage: s.pageNumber,
                sourceRegion: 'SPEC_TABLE' as const,
                extractionMethod: 'NATIVE_TEXT' as const,
                confidence: 1,
                verificationStatus: 'VERIFIED' as const,
                sourceView: 'TECH_SPEC_TABLE' as const,
              },
            ],
            dimensionCallouts: [],
            floorCharts: [],
            digitalAnnotations: [],
            warnings: [],
          })),
          slCadExtras: input.slSheets.map((s) => ({
            pageNumber: s.pageNumber,
            dimensionOverrides: [],
            revClouds: [],
            freeTextNotes: [],
            healthStatus: 'HEALTHY' as const,
            healthWarnings: [],
          })),
          approvedCadExtras: input.approvedSheets.map((s) => ({
            pageNumber: s.pageNumber,
            dimensionOverrides: [
              {
                signalId: `ovr_p${s.pageNumber}`,
                slot: 'approved' as const,
                pageNumber: s.pageNumber,
                sheetCode: s.sheetCode,
                rawText: '4550 PH',
                displayedValue: 4550,
                measuredValue: 4600,
                deltaMm: -50,
                dimCode: 'PH',
                rectNorm: [0.2, 0.2, 0.3, 0.3],
                layer: 'DIM',
              },
            ],
            revClouds: [],
            freeTextNotes: [],
            healthStatus: 'HEALTHY' as const,
            healthWarnings: [],
          })),
        };
      },
    };

    const overlayWorker: DwgOverlayWorker = {
      async renderOverlay(input) {
        await fs.writeFile(input.outPngPath, MIN_PNG);
        return {
          width: 1,
          height: 1,
          samePixels: 1,
          onlySlPixels: 0,
          onlyApprovedPixels: 0,
          diffRatio: 0,
        };
      },
    };

    const renderWorker: DwgRenderWorker = {
      async renderPage(input) {
        await fs.writeFile(input.outPngPath, MIN_PNG);
        return { width: 1, height: 1, outputPath: input.outPngPath };
      },
    };

    const app = createApp({
      gadWorkspaceStore: new GadWorkspaceStore(tempGadDir),
      dwgWorkspaceStore: new DwgWorkspaceStore(tempDwgDir),
      dwgIngestWorker: ingestWorker,
      dwgDiscoveryWorker: discoveryWorker,
      dwgExtractionWorker: extractionWorker,
      dwgOverlayWorker: overlayWorker,
      dwgRenderWorker: renderWorker,
    });

    try {
      // 1. Create DWG project
      const createRes = await request(app)
        .post('/api/v1/dwg-gads/projects')
        .send({
          projectName: 'API Test Tower',
          towerOrScope: 'T1',
          declaredRoster: { expectedCount: 1, declaredNames: ['PE01'] },
        })
        .expect(201);
      assert.equal(createRes.body.success, true);
      const projectId = createRes.body.data.project.projectId as string;

      // 2. Reject missing files
      await request(app)
        .post(`/api/v1/dwg-gads/projects/${projectId}/files`)
        .expect(400)
        .expect((res) => assert.equal(res.body.error.code, 'MISSING_CAD_FILES'));

      // 3. Reject invalid projectId and unknown project
      await request(app).get('/api/v1/dwg-gads/projects/BAD!ID').expect(400);
      await request(app).get('/api/v1/dwg-gads/projects/nonexistent-proj').expect(404);
      await request(app).get('/api/v1/dwg-gads/projects/nonexistent-proj/progress/stream').expect(404);

      // 4. Upload synthetic DXF files and verify Multer temp cleanup
      const dxfBuf = Buffer.from('0\nSECTION\n2\nHEADER\n0\nENDSEC\n0\nEOF\n', 'utf8');
      const uploadRes = await request(app)
        .post(`/api/v1/dwg-gads/projects/${projectId}/files`)
        .attach('slFiles', dxfBuf, 'T1-G-1.dxf')
        .attach('approvedFiles', dxfBuf, 'T1-G-1.dxf')
        .expect(200);
      assert.equal(uploadRes.body.data.project.stage, 'TRIAGED');
      assert.equal(tempFiles.length, 2);
      for (const p of tempFiles) {
        await assert.rejects(() => fs.access(p));
      }

      // 5. Toggle sheet overrides to skip duplicates
      const ovrSl = await request(app)
        .patch(`/api/v1/dwg-gads/projects/${projectId}/sheets/override`)
        .send({ slot: 'slDwg', pageNumber: 2, manualOverride: 'SKIP' })
        .expect(200);
      assert.equal(ovrSl.body.data.project.files.slDwg.activeSheetCount, 1);
      await request(app)
        .patch(`/api/v1/dwg-gads/projects/${projectId}/sheets/override`)
        .send({ slot: 'approvedDwg', pageNumber: 2, manualOverride: 'SKIP' })
        .expect(200);

      // 6. Update declared roster, scan G-Sheets, confirm roster
      await request(app)
        .patch(`/api/v1/dwg-gads/projects/${projectId}/roster`)
        .send({ expectedCount: 1, declaredNames: ['PE01'] })
        .expect(200);
      const scanRes = await request(app)
        .post(`/api/v1/dwg-gads/projects/${projectId}/roster/scan-gsheets`)
        .expect(200);
      const itemId = scanRes.body.data.rosterVerification.items[0].itemId as string;
      const confirmRes = await request(app)
        .post(`/api/v1/dwg-gads/projects/${projectId}/roster/confirm`)
        .send({ decisions: [{ itemId, decision: 'APPROVED_SCANNED' }] })
        .expect(200);
      assert.equal(confirmRes.body.data.project.rosterVerification.status, 'CONFIRMED');

      // 7. Discover & propose, inspect mapping, lock mapping
      const discRes = await request(app)
        .post(`/api/v1/dwg-gads/projects/${projectId}/discover-and-propose`)
        .expect(200);
      const proposedMapping = discRes.body.data.mapping;
      await request(app).get(`/api/v1/dwg-gads/projects/${projectId}/mapping`).expect(200);
      const lockRes = await request(app)
        .put(`/api/v1/dwg-gads/projects/${projectId}/mapping`)
        .send({
          elevators: proposedMapping.elevators,
          sheetPairs: proposedMapping.sheetPairs,
          lock: true,
        })
        .expect(200);
      assert.equal(lockRes.body.data.mapping.locked, true);

      // 8. Check progress snapshot and SSE stream
      await request(app).get(`/api/v1/dwg-gads/projects/${projectId}/progress`).expect(200);
      const server = app.listen(0);
      try {
        const addr = server.address();
        assert.ok(addr && typeof addr === 'object');
        const firstChunk = await new Promise<string>((resolve, reject) => {
          const req = http.get(
            `http://127.0.0.1:${addr.port}/api/v1/dwg-gads/projects/${projectId}/progress/stream`,
            (res) => {
              assert.equal(res.statusCode, 200);
              assert.ok(String(res.headers['content-type']).includes('text/event-stream'));
              res.once('data', (chunk: Buffer) => {
                const text = chunk.toString('utf8');
                req.destroy();
                resolve(text);
              });
            }
          );
          req.on('error', reject);
        });
        assert.ok(firstChunk.startsWith('data: '));
        const sseJson = JSON.parse(firstChunk.replace(/^data:\s*/, '').trim()) as {
          projectId: string;
        };
        assert.equal(sseJson.projectId, projectId);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }

      // 9. Analyze, fetch extraction & results
      const analyzeRes = await request(app)
        .post(`/api/v1/dwg-gads/projects/${projectId}/analyze`)
        .expect(200);
      assert.equal(analyzeRes.body.data.project.stage, 'COMPARED');
      assert.equal(analyzeRes.body.data.results.ms2Verdict, 'REQUIRES_REVIEW');
      await request(app).get(`/api/v1/dwg-gads/projects/${projectId}/extraction`).expect(200);
      await request(app).get(`/api/v1/dwg-gads/projects/${projectId}/results`).expect(200);

      // 10. Fetch overlay PNG and validate invalid overlay params
      await request(app)
        .get(`/api/v1/dwg-gads/projects/${projectId}/overlay?slPage=abc&approvedPage=1`)
        .expect(400);
      const overlayRes = await request(app)
        .get(`/api/v1/dwg-gads/projects/${projectId}/overlay?slPage=1&approvedPage=1`)
        .buffer(true)
        .parse(binaryParser)
        .expect(200)
        .expect('Content-Type', /image\/png/);
      assert.deepEqual((overlayRes.body as Buffer).subarray(0, 8), MIN_PNG.subarray(0, 8));

      // 11. Fetch raw + hires thumbnails and validate invalid page number
      await request(app)
        .get(`/api/v1/dwg-gads/projects/${projectId}/files/sl/pages/0/thumbnail`)
        .expect(400);
      for (const variant of ['raw', 'hires']) {
        const thumbRes = await request(app)
          .get(`/api/v1/dwg-gads/projects/${projectId}/files/sl/pages/1/thumbnail?variant=${variant}`)
          .buffer(true)
          .parse(binaryParser)
          .expect(200)
          .expect('Content-Type', /image\/png/);
        assert.deepEqual((thumbRes.body as Buffer).subarray(0, 8), MIN_PNG.subarray(0, 8));
      }

      // 12. Sign off finding -> verdict becomes BLOCKED
      const ovrFinding = analyzeRes.body.data.results.findings.find(
        (f: { parameterKey: string }) => f.parameterKey === 'dwg_dimension_override'
      );
      assert.ok(ovrFinding);
      const signOffRes = await request(app)
        .patch(`/api/v1/dwg-gads/projects/${projectId}/findings/${ovrFinding.findingId}/sign-off`)
        .send({ decision: 'CONFIRMED_SL_IMPACT', comment: 'Confirmed PH override' })
        .expect(200);
      assert.equal(signOffRes.body.data.results.ms2Verdict, 'BLOCKED');

      // 13. Verify table row
      const rowId = analyzeRes.body.data.results.elevatorTables[0].rows[0].rowId as string;
      const verifyRes = await request(app)
        .patch(`/api/v1/dwg-gads/projects/${projectId}/table-rows/${rowId}/verify`)
        .send({
          decision: 'CONFIRMED_MATCH_OCR_CORRECTED',
          correctedApprovedValue: '1000 kg',
          comment: 'Verified in CAD',
        })
        .expect(200);
      assert.equal(verifyRes.body.success, true);

      // 14. Export XLSX & CSV (+ invalid format)
      await request(app)
        .get(`/api/v1/dwg-gads/projects/${projectId}/export?format=pdf`)
        .expect(400);
      const xlsxRes = await request(app)
        .get(`/api/v1/dwg-gads/projects/${projectId}/export?format=xlsx`)
        .buffer(true)
        .parse(binaryParser)
        .expect(200)
        .expect('Content-Type', /spreadsheetml\.sheet/);
      assert.equal((xlsxRes.body as Buffer).subarray(0, 2).toString('utf8'), 'PK');

      const csvRes = await request(app)
        .get(`/api/v1/dwg-gads/projects/${projectId}/export?format=csv`)
        .expect(200)
        .expect('Content-Type', /text\/csv/);
      assert.ok(csvRes.text.includes('API Test Tower'));

      // 15. Complete isolation: PDF /api/v1/gads/projects must remain empty
      const gadList = await request(app).get('/api/v1/gads/projects').expect(200);
      assert.deepEqual(gadList.body.data.projects, []);

      // 16. Delete DWG project and verify 404 thereafter
      await request(app).delete(`/api/v1/dwg-gads/projects/${projectId}`).expect(200);
      await request(app).get(`/api/v1/dwg-gads/projects/${projectId}`).expect(404);
    } finally {
      await fs.rm(tempGadDir, { recursive: true, force: true });
      await fs.rm(tempDwgDir, { recursive: true, force: true });
    }
  });

  it('cleans up Multer temp files even when ingest worker fails', async () => {
    const tempGadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-api-gad-err-'));
    const tempDwgDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-api-dwg-err-'));
    const capturedTemps: string[] = [];

    const failingIngest: DwgIngestWorker = {
      async ingestSlot(input) {
        for (const f of input.uploadedFiles) capturedTemps.push(f.tempPath);
        throw new Error('Simulated ingest failure');
      },
    };
    const noopDiscovery: DwgDiscoveryWorker = { async discover() { return {}; } };
    const noopExtract: DwgExtractionWorker = {
      async extract() {
        return { slPages: [], approvedPages: [], slCadExtras: [], approvedCadExtras: [] };
      },
    };
    const noopOverlay: DwgOverlayWorker = {
      async renderOverlay() {
        return { width: 0, height: 0, samePixels: 0, onlySlPixels: 0, onlyApprovedPixels: 0, diffRatio: 0 };
      },
    };
    const noopRender: DwgRenderWorker = {
      async renderPage(input) { return { width: 0, height: 0, outputPath: input.outPngPath }; },
    };

    const app = createApp({
      gadWorkspaceStore: new GadWorkspaceStore(tempGadDir),
      dwgWorkspaceStore: new DwgWorkspaceStore(tempDwgDir),
      dwgIngestWorker: failingIngest,
      dwgDiscoveryWorker: noopDiscovery,
      dwgExtractionWorker: noopExtract,
      dwgOverlayWorker: noopOverlay,
      dwgRenderWorker: noopRender,
    });

    try {
      const createRes = await request(app)
        .post('/api/v1/dwg-gads/projects')
        .send({ projectName: 'Cleanup Test' })
        .expect(201);
      const projectId = createRes.body.data.project.projectId as string;

      await request(app)
        .post(`/api/v1/dwg-gads/projects/${projectId}/files`)
        .attach('slFiles', Buffer.from('bad'), 'bad.dxf')
        .expect(500);

      assert.equal(capturedTemps.length, 1);
      await assert.rejects(() => fs.access(capturedTemps[0]!));
    } finally {
      await fs.rm(tempGadDir, { recursive: true, force: true });
      await fs.rm(tempDwgDir, { recursive: true, force: true });
    }
  });

  it('propagates INVALID_ZIP_ARCHIVE as HTTP 400 from the real Python ingest worker and cleans temp files', async () => {
    const tempGadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-api-gad-zip-'));
    const tempDwgDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-api-dwg-zip-'));
    const capturedTemps: string[] = [];
    const realIngest = new PythonDwgIngestWorker();
    const capturingIngest: DwgIngestWorker = {
      ingestSlot(input, onProgress) {
        for (const file of input.uploadedFiles) capturedTemps.push(file.tempPath);
        return realIngest.ingestSlot(input, onProgress);
      },
    };
    const noops = makeNoopDwgWorkers();
    const app = createApp({
      gadWorkspaceStore: new GadWorkspaceStore(tempGadDir),
      dwgWorkspaceStore: new DwgWorkspaceStore(tempDwgDir),
      dwgIngestWorker: capturingIngest,
      dwgDiscoveryWorker: noops.discoveryWorker,
      dwgExtractionWorker: noops.extractionWorker,
      dwgOverlayWorker: noops.overlayWorker,
      dwgRenderWorker: noops.renderWorker,
    });

    try {
      const createRes = await request(app)
        .post('/api/v1/dwg-gads/projects')
        .send({ projectName: 'Corrupt Zip Test' })
        .expect(201);
      const projectId = createRes.body.data.project.projectId as string;

      const uploadRes = await request(app)
        .post(`/api/v1/dwg-gads/projects/${projectId}/files`)
        .attach('slFiles', Buffer.from('not a zip archive', 'utf8'), 'corrupt.zip')
        .expect(400);
      assert.equal(uploadRes.body.success, false);
      assert.equal(uploadRes.body.error.code, 'INVALID_ZIP_ARCHIVE');
      assert.ok(typeof uploadRes.body.error.message === 'string');
      assert.ok(uploadRes.body.error.message.length > 0);

      assert.equal(capturedTemps.length, 1);
      await assert.rejects(() => fs.access(capturedTemps[0]!));

      const progressRes = await request(app)
        .get(`/api/v1/dwg-gads/projects/${projectId}/progress`)
        .expect(200);
      assert.equal(progressRes.body.data.progress.status, 'FAILED');
      assert.equal(progressRes.body.data.progress.error.code, 'INVALID_ZIP_ARCHIVE');

      const filesEntries = await fs.readdir(path.join(tempDwgDir, projectId, 'files'));
      assert.deepEqual(
        filesEntries.filter((name) => /\.(tmp|bak)$/.test(name)),
        []
      );
      const pagesEntries = await fs.readdir(path.join(tempDwgDir, projectId, 'pages'));
      assert.deepEqual(
        pagesEntries.filter((name) => /\.(tmp|bak)$/.test(name)),
        []
      );
    } finally {
      await fs.rm(tempGadDir, { recursive: true, force: true });
      await fs.rm(tempDwgDir, { recursive: true, force: true });
    }
  });

  it('maps ODA_CONVERTER_UNAVAILABLE to HTTP 503 and preserves the progress error', async () => {
    const tempGadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-api-gad-oda-'));
    const tempDwgDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-api-dwg-oda-'));
    const noops = makeNoopDwgWorkers();
    const odaError = new PdfValidationError(
      'ODA_CONVERTER_UNAVAILABLE',
      'ODA File Converter is not installed on this workstation.',
      503
    );
    const ingestWorker: DwgIngestWorker = {
      async ingestSlot() {
        throw odaError;
      },
    };
    const app = createApp({
      gadWorkspaceStore: new GadWorkspaceStore(tempGadDir),
      dwgWorkspaceStore: new DwgWorkspaceStore(tempDwgDir),
      dwgIngestWorker: ingestWorker,
      dwgDiscoveryWorker: noops.discoveryWorker,
      dwgExtractionWorker: noops.extractionWorker,
      dwgOverlayWorker: noops.overlayWorker,
      dwgRenderWorker: noops.renderWorker,
    });

    try {
      const createRes = await request(app)
        .post('/api/v1/dwg-gads/projects')
        .send({ projectName: 'ODA Unavailable Test' })
        .expect(201);
      const projectId = createRes.body.data.project.projectId as string;

      const uploadRes = await request(app)
        .post(`/api/v1/dwg-gads/projects/${projectId}/files`)
        .attach('slFiles', Buffer.from('AC1024 synthetic dwg', 'utf8'), 'T-100-B-1.dwg')
        .expect(503);
      assert.equal(uploadRes.body.success, false);
      assert.equal(uploadRes.body.error.code, 'ODA_CONVERTER_UNAVAILABLE');
      assert.equal(
        uploadRes.body.error.message,
        'ODA File Converter is not installed on this workstation.'
      );

      const progressRes = await request(app)
        .get(`/api/v1/dwg-gads/projects/${projectId}/progress`)
        .expect(200);
      assert.equal(progressRes.body.data.progress.status, 'FAILED');
      assert.equal(progressRes.body.data.progress.error.code, 'ODA_CONVERTER_UNAVAILABLE');
      assert.equal(
        progressRes.body.data.progress.error.message,
        'ODA File Converter is not installed on this workstation.'
      );
    } finally {
      await fs.rm(tempGadDir, { recursive: true, force: true });
      await fs.rm(tempDwgDir, { recursive: true, force: true });
    }
  });

  it('propagates PythonWorkerError HTTP status and exact code', async () => {
    const tempGadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-api-gad-timeout-'));
    const tempDwgDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-api-dwg-timeout-'));
    const noops = makeNoopDwgWorkers();
    const ingestWorker: DwgIngestWorker = {
      async ingestSlot() {
        throw new PythonWorkerError(
          'PDF_WORKER_TIMEOUT',
          'Local Python worker (dwg_ingest.py) timed out after 300s.',
          504
        );
      },
    };
    const app = createApp({
      gadWorkspaceStore: new GadWorkspaceStore(tempGadDir),
      dwgWorkspaceStore: new DwgWorkspaceStore(tempDwgDir),
      dwgIngestWorker: ingestWorker,
      dwgDiscoveryWorker: noops.discoveryWorker,
      dwgExtractionWorker: noops.extractionWorker,
      dwgOverlayWorker: noops.overlayWorker,
      dwgRenderWorker: noops.renderWorker,
    });

    try {
      const createRes = await request(app)
        .post('/api/v1/dwg-gads/projects')
        .send({ projectName: 'Worker Timeout Test' })
        .expect(201);
      const projectId = createRes.body.data.project.projectId as string;

      const uploadRes = await request(app)
        .post(`/api/v1/dwg-gads/projects/${projectId}/files`)
        .attach('slFiles', Buffer.from('0\nSECTION\n2\nHEADER\n0\nENDSEC\n0\nEOF\n', 'utf8'), 'T-100-G-1.dxf')
        .expect(504);
      assert.equal(uploadRes.body.success, false);
      assert.equal(uploadRes.body.error.code, 'PDF_WORKER_TIMEOUT');
      assert.match(uploadRes.body.error.message, /timed out/i);

      const progressRes = await request(app)
        .get(`/api/v1/dwg-gads/projects/${projectId}/progress`)
        .expect(200);
      assert.equal(progressRes.body.data.progress.status, 'FAILED');
      assert.equal(progressRes.body.data.progress.error.code, 'PDF_WORKER_TIMEOUT');
    } finally {
      await fs.rm(tempGadDir, { recursive: true, force: true });
      await fs.rm(tempDwgDir, { recursive: true, force: true });
    }
  });

  it('keeps the previous slot DXF, thumbnail, and metadata intact after a failed re-upload', async () => {
    const tempGadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-api-gad-reupload-'));
    const tempDwgDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-api-dwg-reupload-'));
    const noops = makeNoopDwgWorkers();
    let failUpload = false;
    const ingestWorker: DwgIngestWorker = {
      async ingestSlot(input) {
        await fs.mkdir(input.outDxfDir, { recursive: true });
        await fs.mkdir(input.outThumbsDir, { recursive: true });
        if (failUpload) {
          await fs.writeFile(path.join(input.outDxfDir, 'sheet_0001.dxf'), 'REPLACED_DXF', 'utf8');
          await fs.writeFile(path.join(input.outThumbsDir, 'page_0001.png'), 'REPLACED_THUMB', 'utf8');
          throw new PythonWorkerError(
            'ODA_CONVERTER_UNAVAILABLE',
            'ODA File Converter failed during conversion.',
            503
          );
        }
        await fs.writeFile(path.join(input.outDxfDir, 'sheet_0001.dxf'), 'ORIGINAL_DXF', 'utf8');
        await fs.writeFile(path.join(input.outThumbsDir, 'page_0001.png'), MIN_PNG);
        return {
          uploadKind: 'MULTI_FILE',
          totalFilesReceived: input.uploadedFiles.length,
          activeSheetCount: 1,
          ignoredFiles: [],
          sheets: [makeSheet(1, 'T-100-G-1.dxf')],
        };
      },
    };
    const app = createApp({
      gadWorkspaceStore: new GadWorkspaceStore(tempGadDir),
      dwgWorkspaceStore: new DwgWorkspaceStore(tempDwgDir),
      dwgIngestWorker: ingestWorker,
      dwgDiscoveryWorker: noops.discoveryWorker,
      dwgExtractionWorker: noops.extractionWorker,
      dwgOverlayWorker: noops.overlayWorker,
      dwgRenderWorker: noops.renderWorker,
    });

    try {
      const createRes = await request(app)
        .post('/api/v1/dwg-gads/projects')
        .send({ projectName: 'Reupload Atomic Test' })
        .expect(201);
      const projectId = createRes.body.data.project.projectId as string;
      const dxfBuf = Buffer.from('0\nSECTION\n2\nHEADER\n0\nENDSEC\n0\nEOF\n', 'utf8');

      const firstRes = await request(app)
        .post(`/api/v1/dwg-gads/projects/${projectId}/files`)
        .attach('slFiles', dxfBuf, 'T-100-G-1.dxf')
        .expect(200);
      const originalMeta = firstRes.body.data.project.files.slDwg;
      assert.equal(originalMeta.sheets[0].originalFilename, 'T-100-G-1.dxf');

      failUpload = true;
      const failedRes = await request(app)
        .post(`/api/v1/dwg-gads/projects/${projectId}/files`)
        .attach('slFiles', dxfBuf, 'T-100-G-2.dxf')
        .expect(503);
      assert.equal(failedRes.body.error.code, 'ODA_CONVERTER_UNAVAILABLE');

      const afterRes = await request(app)
        .get(`/api/v1/dwg-gads/projects/${projectId}`)
        .expect(200);
      assert.deepEqual(afterRes.body.data.project.files.slDwg, originalMeta);

      const projectDir = path.join(tempDwgDir, projectId);
      const dxfContent = await fs.readFile(
        path.join(projectDir, 'files', 'sl_dxf', 'sheet_0001.dxf'),
        'utf8'
      );
      assert.equal(dxfContent, 'ORIGINAL_DXF');

      const thumbRes = await request(app)
        .get(`/api/v1/dwg-gads/projects/${projectId}/files/sl/pages/1/thumbnail`)
        .buffer(true)
        .parse(binaryParser)
        .expect(200)
        .expect('Content-Type', /image\/png/);
      assert.deepEqual(thumbRes.body as Buffer, MIN_PNG);

      const filesEntries = await fs.readdir(path.join(projectDir, 'files'));
      assert.deepEqual(
        filesEntries.filter((name) => /\.(tmp|bak)$/.test(name)),
        []
      );
      const pagesEntries = await fs.readdir(path.join(projectDir, 'pages'));
      assert.deepEqual(
        pagesEntries.filter((name) => /\.(tmp|bak)$/.test(name)),
        []
      );
    } finally {
      await fs.rm(tempGadDir, { recursive: true, force: true });
      await fs.rm(tempDwgDir, { recursive: true, force: true });
    }
  });

  it('guards resolveThumbnailPath slotKey, rejects mid-render stale cache commits (409), and avoids resurrecting deleted project dirs', async () => {
    const tempDwgDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-ver021-'));
    const store = new DwgWorkspaceStore(tempDwgDir);

    try {
      const proj = await store.createProject({ projectName: 'Cache Race Guard' });
      const projectId = proj.projectId;

      // 1. Invalid slotKey guard on resolveThumbnailPath
      await assert.rejects(
        () =>
          store.resolveThumbnailPath(
            projectId,
            'evil' as unknown as 'sl' | 'approved',
            1,
            'raw'
          ),
        (err: unknown) => {
          const e = err as { code?: string; httpStatus?: number };
          return e.code === 'INVALID_SLOT' && e.httpStatus === 400;
        }
      );

      // Seed initial upload
      const dxfPath = path.join(tempDwgDir, 'seed.dxf');
      await fs.writeFile(dxfPath, 'SEED_DXF', 'utf8');
      const seedIngest: DwgIngestWorker = {
        async ingestSlot(input) {
          await fs.writeFile(path.join(input.outFilesDir, 'sheet_0001.dwg'), 'DWG', 'utf8');
          await fs.writeFile(path.join(input.outDxfDir, 'sheet_0001.dxf'), 'DXF', 'utf8');
          await fs.writeFile(path.join(input.outThumbsDir, 'page_0001.png'), MIN_PNG);
          return {
            uploadKind: 'MULTI_FILE',
            totalFilesReceived: 1,
            activeSheetCount: 1,
            ignoredFiles: [],
            sheets: [
              {
                sheetIndex: 0,
                pageNumber: 1,
                originalFilename: 'T-100-G-1.dxf',
                relativePath: 'T-100-G-1.dxf',
                storedDwgFilename: null,
                storedDxfFilename: 'sheet_0001.dxf',
                sizeBytes: 8,
                sourceFormat: 'DXF',
                dwgVersion: 'ASCII',
                layoutNames: [],
                insunits: 4,
                visibleTextCount: 10,
                vectorLineCount: 10,
                dimensionCount: 0,
                rasterUnderlayCount: 0,
                unresolvedXrefs: [],
                offSheetEntityCount: 0,
                frameSource: 'BLOCK:Border',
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
      await store.uploadSlotBundle(
        projectId,
        'slDwg',
        [{ tempPath: dxfPath, originalName: 'T-100-G-1.dxf' }],
        'MULTI_FILE',
        'seed',
        seedIngest
      );

      // 2. Mid-render re-upload invalidates stale Hi-Res render (409 WORKSPACE_STALE)
      let renderStarted!: () => void;
      const startedPromise = new Promise<void>((r) => {
        renderStarted = r;
      });
      let releaseRender!: () => void;
      const gatePromise = new Promise<void>((r) => {
        releaseRender = r;
      });
      const slowRender: DwgRenderWorker = {
        async renderPage(input) {
          await fs.writeFile(input.outPngPath, MIN_PNG);
          renderStarted();
          await gatePromise;
          return { width: 1, height: 1, outputPath: input.outPngPath };
        },
      };

      const staleRenderPromise = store.ensureHiResPageImage(projectId, 'sl', 1, slowRender);
      await startedPromise;
      await store.uploadSlotBundle(
        projectId,
        'slDwg',
        [{ tempPath: dxfPath, originalName: 'T-100-G-1.dxf' }],
        'MULTI_FILE',
        'reupload',
        seedIngest
      );
      releaseRender();

      await assert.rejects(
        () => staleRenderPromise,
        (err: unknown) => {
          const e = err as { code?: string; httpStatus?: number };
          return e.code === 'WORKSPACE_STALE' && e.httpStatus === 409;
        }
      );

      // 3. Concurrent deleteProject during in-flight render does not resurrect projectDir
      const proj2 = await store.createProject({ projectName: 'Delete Race Guard' });
      const project2Id = proj2.projectId;
      const project2Dir = path.join(tempDwgDir, project2Id);
      await store.uploadSlotBundle(
        project2Id,
        'slDwg',
        [{ tempPath: dxfPath, originalName: 'T-100-G-1.dxf' }],
        'MULTI_FILE',
        'seed2',
        seedIngest
      );
      let delStarted!: () => void;
      const delStartedPromise = new Promise<void>((r) => {
        delStarted = r;
      });
      let delRelease!: () => void;
      const delGatePromise = new Promise<void>((r) => {
        delRelease = r;
      });
      const delSlowRender: DwgRenderWorker = {
        async renderPage(input) {
          await fs.writeFile(input.outPngPath, MIN_PNG);
          delStarted();
          await delGatePromise;
          return { width: 1, height: 1, outputPath: input.outPngPath };
        },
      };
      const delRenderPromise = store.ensureHiResPageImage(project2Id, 'sl', 1, delSlowRender);
      await delStartedPromise;
      await store.deleteProject(project2Id);
      delRelease();

      await assert.rejects(
        () => delRenderPromise,
        (err: unknown) => {
          const e = err as { code?: string; name?: string };
          return e.code === 'PROJECT_NOT_FOUND' && e.name === 'ProjectNotFoundError';
        }
      );
      const resurrected = await fs
        .access(project2Dir)
        .then(() => true)
        .catch(() => false);
      assert.equal(resurrected, false);
    } finally {
      await fs.rm(tempDwgDir, { recursive: true, force: true });
    }
  });

  it('FIX-06: SSE streamProgress leaks zero listeners or timers on initial write throw (both routers) and dual-slot upload never emits premature COMPLETED (REV-012, REV-027)', async () => {
    const tempGadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-api-gad-fix06-'));
    const tempDwgDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-api-dwg-fix06-'));
    const gadStore = new GadWorkspaceStore(tempGadDir);
    const dwgStore = new DwgWorkspaceStore(tempDwgDir);
    const noops = makeNoopDwgWorkers();

    try {
      // 1. REV-012: DWG streamProgress cleanup on first write throw
      const dwgProj = await dwgStore.createProject({ projectName: 'SSE Leak DWG' });
      const dwgController = createDwgWorkspacesController(
        dwgStore,
        noops.ingestWorker,
        noops.discoveryWorker,
        noops.extractionWorker,
        noops.overlayWorker,
        noops.renderWorker
      );

      const makeMockReqRes = (projectId: string) => {
        const req = Object.assign(new EventEmitter(), {
          params: { projectId },
          destroyed: false,
        });
        const res = Object.assign(new EventEmitter(), {
          destroyed: false,
          writableEnded: false,
          setHeader() {
            return this;
          },
          flushHeaders() {},
          write() {
            throw new Error('broken pipe');
          },
        });
        return { req, res };
      };

      const dwgMocks = makeMockReqRes(dwgProj.projectId);
      let dwgNextErr: unknown = null;
      await dwgController.streamProgress(
        dwgMocks.req as unknown as Request,
        dwgMocks.res as unknown as Response,
        ((err?: unknown) => {
          dwgNextErr = err;
        }) as NextFunction
      );
      assert.equal(dwgNextErr, null);
      assert.equal(dwgMocks.req.listenerCount('close'), 0);
      assert.equal(dwgMocks.res.listenerCount('close'), 0);
      assert.equal(dwgMocks.res.listenerCount('error'), 0);

      // 2. REV-012: GAD streamProgress cleanup on first write throw
      const gadProj = await gadStore.createProject({ projectName: 'SSE Leak GAD' });
      const gadHandlers = createExtractionRedlineHandlers(
        gadStore,
        {} as never,
        {} as never,
        {} as never
      );
      const gadMocks = makeMockReqRes(gadProj.projectId);
      let gadNextErr: unknown = null;
      await gadHandlers.streamProgress(
        gadMocks.req as unknown as Request,
        gadMocks.res as unknown as Response,
        ((err?: unknown) => {
          gadNextErr = err;
        }) as NextFunction
      );
      assert.equal(gadNextErr, null);
      assert.equal(gadMocks.req.listenerCount('close'), 0);
      assert.equal(gadMocks.res.listenerCount('close'), 0);
      assert.equal(gadMocks.res.listenerCount('error'), 0);

      // 3. REV-027: dual-slot POST /files emits monotonic progress without premature COMPLETED
      const dualProj = await dwgStore.createProject({ projectName: 'Dual Slot Progress' });
      const events: Array<{ status: string; percent: number }> = [];
      const unsub = dwgStore.subscribeProgress(dualProj.projectId, (evt) => {
        events.push({ status: evt.status, percent: evt.percent });
      });
      const dualIngest: DwgIngestWorker = {
        async ingestSlot(input, onProgress) {
          onProgress?.({
            phase: 'CONVERT',
            current: 1,
            total: 2,
            message: 'Halfway',
          });
          await fs.writeFile(path.join(input.outDxfDir, 'sheet_0001.dxf'), 'DXF', 'utf8');
          await fs.writeFile(path.join(input.outThumbsDir, 'page_0001.png'), MIN_PNG);
          onProgress?.({
            phase: 'CONVERT',
            current: 2,
            total: 2,
            message: 'Done slot',
          });
          return {
            uploadKind: 'MULTI_FILE',
            totalFilesReceived: 1,
            activeSheetCount: 1,
            ignoredFiles: [],
            sheets: [makeSheet(1, `${input.slot}.dxf`)],
          };
        },
      };
      const app = createApp({
        gadWorkspaceStore: gadStore,
        dwgWorkspaceStore: dwgStore,
        dwgIngestWorker: dualIngest,
        dwgDiscoveryWorker: noops.discoveryWorker,
        dwgExtractionWorker: noops.extractionWorker,
        dwgOverlayWorker: noops.overlayWorker,
        dwgRenderWorker: noops.renderWorker,
      });

      const dxfBuf = Buffer.from('0\nSECTION\n2\nHEADER\n0\nENDSEC\n0\nEOF\n', 'utf8');
      await request(app)
        .post(`/api/v1/dwg-gads/projects/${dualProj.projectId}/files`)
        .attach('slFiles', dxfBuf, 'sl.dxf')
        .attach('approvedFiles', dxfBuf, 'app.dxf')
        .expect(200);
      unsub();

      const completedEvents = events.filter((e) => e.status === 'COMPLETED');
      assert.equal(completedEvents.length, 1);
      assert.equal(events[events.length - 1]!.status, 'COMPLETED');
      for (let i = 1; i < events.length; i += 1) {
        assert.ok(
          events[i]!.percent >= events[i - 1]!.percent,
          `Expected monotonic progress, got ${events[i - 1]!.percent} -> ${events[i]!.percent}`
        );
      }
    } finally {
      await fs.rm(tempGadDir, { recursive: true, force: true });
      await fs.rm(tempDwgDir, { recursive: true, force: true });
    }
  });
});
