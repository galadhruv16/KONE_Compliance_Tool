import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { GadWorkspaceStore } from '../src/services/gads/workspace.store.js';
import { DwgWorkspaceStore } from '../src/services/dwg/dwgWorkspace.store.js';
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
});
