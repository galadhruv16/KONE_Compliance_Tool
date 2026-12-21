import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import express from 'express';
import request from 'supertest';
import { createGadWorkspacesRouter } from '../src/routes/gadWorkspaces.routes.js';
import { PageTriageWorker } from '../src/services/gads/pageTriage.service.js';
import { PdfInventoryInspector } from '../src/services/gads/pdfInventory.service.js';
import {
  PythonWorkerProgressEvent,
  runPythonWorkerJson,
} from '../src/services/gads/pythonWorker.js';
import { SheetDiscoveryWorker } from '../src/services/gads/sheetDiscovery.service.js';
import { SpecExtractionWorker } from '../src/services/gads/specExtraction.service.js';
import {
  GadProgressEvent,
  GadProgressTracker,
} from '../src/services/gads/workspace/progressTracker.js';
import { GadWorkspaceStore } from '../src/services/gads/workspace.store.js';

const MINIMAL_PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n', 'ascii');

describe('Phase W4 — Real-Time Progress Streaming (stderr IPC + Tracker + SSE + /analyze)', () => {
  const tempRoots: string[] = [];

  after(async () => {
    for (const dir of tempRoots) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('1. parses __PROGRESS__ lines from Python stderr without corrupting stdout JSON or leaking into errors', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-w4-py-'));
    tempRoots.push(tmpDir);
    const scriptPath = path.join(tmpDir, 'progress_demo.py');
    await fs.writeFile(
      scriptPath,
      [
        'import json, sys',
        'sys.stderr.write("__PROGRESS__" + json.dumps({"phase":"DEMO","current":1,"total":2,"message":"Halfway","pageNumber":1}) + "\\n")',
        'sys.stderr.flush()',
        'sys.stderr.write("__PROGRESS__MALFORMED_JSON\\n")',
        'sys.stderr.flush()',
        'sys.stderr.write("__PROGRESS__" + json.dumps({"phase":"DEMO","current":2,"total":2,"message":"Done","pageNumber":2}) + "\\n")',
        'sys.stderr.flush()',
        'print(json.dumps({"ok": True, "count": 2}))',
      ].join('\n'),
      'utf8'
    );

    const events: PythonWorkerProgressEvent[] = [];
    const result = await runPythonWorkerJson<{ ok: boolean; count: number }>(
      scriptPath,
      [],
      30_000,
      (evt) => events.push(evt)
    );
    assert.deepStrictEqual(result, { ok: true, count: 2 });
    assert.strictEqual(events.length, 2);
    assert.strictEqual(events[0]!.message, 'Halfway');
    assert.strictEqual(events[0]!.pageNumber, 1);
    assert.strictEqual(events[1]!.current, 2);
  });

  it('2. GadProgressTracker enforces monotonic percentages (0 -> 100) and cleans up subscribers', () => {
    const tracker = new GadProgressTracker();
    const seen: GadProgressEvent[] = [];
    const unsub = tracker.subscribe('proj-1', (e) => seen.push(e));

    assert.strictEqual(tracker.getSnapshot('proj-1').status, 'IDLE');
    tracker.start('proj-1', 'EXTRACT_AND_COMPARE', 4, 'Starting...');
    tracker.update('proj-1', { percent: 45, message: 'Page 2' });
    // Regression attempt must NOT drop below 45%
    tracker.update('proj-1', { percent: 20, message: 'Out-of-order tick' });
    assert.strictEqual(tracker.getSnapshot('proj-1').percent, 45);
    tracker.complete('proj-1', 'Done');
    assert.strictEqual(tracker.getSnapshot('proj-1').percent, 100);
    assert.strictEqual(tracker.getSnapshot('proj-1').status, 'COMPLETED');

    const countBeforeUnsub = seen.length;
    unsub();
    tracker.start('proj-1', 'TRIAGE', 2, 'Restarted');
    assert.strictEqual(seen.length, countBeforeUnsub);
  });

  it('3. streams live SSE frames during POST /analyze and closes cleanly with zero hanging timers', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-w4-sse-'));
    tempRoots.push(tmpDir);
    const store = new GadWorkspaceStore(tmpDir);

    const inspector: PdfInventoryInspector = {
      async inspectAndRender(_p, thumbsDir) {
        await fs.mkdir(thumbsDir, { recursive: true });
        return {
          pageCount: 1,
          producer: 'Mock',
          creator: 'Mock',
          documentEncodingSummary: 'AUTOCAD_SHX',
          pages: [
            {
              pageNumber: 1,
              widthPt: 1190,
              heightPt: 842,
              orientation: 'LANDSCAPE',
              pdfRotationDeg: 0,
              textCharCount: 100,
              vectorPathCount: 10,
              imageCount: 0,
              annotCount: 20,
              hasShxAnnotations: true,
              hasAdobeMarkups: false,
              encodingKind: 'AUTOCAD_SHX',
              thumbFilename: 'page_0001.png',
            },
          ],
        };
      },
    };
    const triageWorker: PageTriageWorker = {
      async triagePdf(_p, dir) {
        await fs.mkdir(dir, { recursive: true });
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
            confidence: 0.95,
            reasons: ['mock'],
            normThumbFilename: 'page_0001.png',
          },
        ];
      },
      async renderSingleNormalizedThumb() {
        return;
      },
    };
    const discoveryWorker: SheetDiscoveryWorker = {
      async discoverPages() {
        return [
          {
            pageNumber: 1,
            sheetCategory: 'G_SHEET',
            sheetCode: 'G-1',
            drawingNumber: 'T-1-G-1',
            revisionTag: 'R1',
            sheetPageLabel: '1(1)',
            towerOrGroupTags: [],
            equipmentRaw: 'B-FL01',
            elevatorIds: ['B-FL01'],
            subViews: ['TECH_SPEC_TABLE'],
            similarToRules: [],
            exceptionNotes: [],
            sourceMethod: 'NATIVE_AND_SHX',
            confidence: 0.95,
            reasons: ['mock'],
          },
        ];
      },
    };
    const specWorker: SpecExtractionWorker = {
      async extractSpecs(_input, onProgress) {
        onProgress?.({
          phase: 'EXTRACT_SL_PAGE',
          current: 1,
          total: 2,
          message: 'Extracting Supply-Line page 1 of 1 (G-1)...',
          pageNumber: 1,
          sheetCode: 'G-1',
        });
        await new Promise((r) => setTimeout(r, 40));
        onProgress?.({
          phase: 'EXTRACT_APPROVED_PAGE',
          current: 2,
          total: 2,
          message: 'Extracting Customer-Approved page 1 of 1 (G-1)...',
          pageNumber: 1,
          sheetCode: 'G-1',
        });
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
                  parameterName: 'Rated load',
                  canonicalKey: 'rated_load',
                  elevatorScope: ['B-FL01'],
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
              extractionMethod: 'NATIVE_TEXT',
              specParams: [
                {
                  parameterName: 'Rated load',
                  canonicalKey: 'rated_load',
                  elevatorScope: ['B-FL01'],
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
        };
      },
    };

    const app = express();
    app.use(express.json());
    app.use(
      '/api/v1/gads',
      createGadWorkspacesRouter(store, inspector, triageWorker, discoveryWorker, specWorker)
    );

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;

    try {
      const createRes = await request(app)
        .post('/api/v1/gads/projects')
        .send({ projectName: 'SSE Stream Test' })
        .expect(201);
      const projectId = createRes.body.data.project.projectId as string;

      await request(app)
        .post(`/api/v1/gads/projects/${projectId}/files`)
        .attach('slPdf', MINIMAL_PDF, 'sl.pdf')
        .attach('approvedPdf', MINIMAL_PDF, 'approved.pdf')
        .expect(200);
      await request(app).post(`/api/v1/gads/projects/${projectId}/triage`).expect(200);
      const dpRes = await request(app)
        .post(`/api/v1/gads/projects/${projectId}/discover-and-propose`)
        .expect(200);
      assert.strictEqual(dpRes.body.data.mapping.elevators[0].elevatorId, 'B-FL01');

      await request(app)
        .put(`/api/v1/gads/projects/${projectId}/mapping`)
        .send({
          elevators: dpRes.body.data.mapping.elevators,
          sheetPairs: dpRes.body.data.mapping.sheetPairs,
          lock: true,
        })
        .expect(200);

      // Open SSE stream
      const received: GadProgressEvent[] = [];
      let sseReq: http.ClientRequest | null = null;
      await new Promise<void>((resolve, reject) => {
        sseReq = http.get(
          `http://127.0.0.1:${port}/api/v1/gads/projects/${projectId}/progress/stream`,
          (res) => {
            res.setEncoding('utf8');
            let buf = '';
            res.on('data', (chunk: string) => {
              buf += chunk;
              const parts = buf.split('\n\n');
              buf = parts.pop() ?? '';
              for (const p of parts) {
                if (p.startsWith('data: ')) {
                  const evt = JSON.parse(p.slice(6)) as GadProgressEvent;
                  received.push(evt);
                  if (evt.operation === 'EXTRACT_AND_COMPARE' && evt.status === 'COMPLETED') {
                    resolve();
                  }
                }
              }
            });
          }
        );
        sseReq.on('error', reject);

        // Trigger unified /analyze once stream is attached
        setTimeout(() => {
          request(app)
            .post(`/api/v1/gads/projects/${projectId}/analyze`)
            .expect(200)
            .then((r) => {
              assert.ok(r.body.data.extraction);
              assert.ok(r.body.data.results);
            })
            .catch(reject);
        }, 50);
      });
      sseReq?.destroy();

      assert.ok(received.some((e) => e.phase === 'EXTRACT_SL_PAGE'));
      assert.ok(received.some((e) => e.phase === 'EXTRACT_APPROVED_PAGE'));
      assert.ok(received.some((e) => e.percent === 100 && e.status === 'COMPLETED'));

      // Poll endpoint reflects completed snapshot
      const pollRes = await request(app)
        .get(`/api/v1/gads/projects/${projectId}/progress`)
        .expect(200);
      assert.strictEqual(pollRes.body.data.progress.status, 'COMPLETED');
      assert.strictEqual(pollRes.body.data.progress.percent, 100);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
