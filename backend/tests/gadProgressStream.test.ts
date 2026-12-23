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
  PythonWorkerError,
  PythonWorkerProgressEvent,
  runPythonWorkerJson,
  sanitizeWorkerText,
} from '../src/services/gads/pythonWorker.js';
import { computeWeightedSpecExtractionTimeoutMs } from '../src/services/gads/specExtraction.service.js';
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
      let analyzeStarted = false;
      let sseSettled = false;
      let analyzePromise: Promise<request.Response> | null = null;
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
                  if (!analyzeStarted) {
                    analyzeStarted = true;
                    analyzePromise = request(app)
                      .post(`/api/v1/gads/projects/${projectId}/analyze`)
                      .expect(200);
                    analyzePromise.catch((err) => {
                      if (!sseSettled) {
                        sseSettled = true;
                        reject(err);
                      }
                    });
                  }
                  if (evt.operation === 'EXTRACT_AND_COMPARE' && evt.status === 'COMPLETED') {
                    sseSettled = true;
                    resolve();
                  }
                }
              }
            });
          }
        );
        sseReq.on('error', (err) => {
          if (!sseSettled) {
            sseSettled = true;
            reject(err);
          }
        });
      });
      if (analyzePromise) {
        const analyzeRes = await analyzePromise;
        assert.ok(analyzeRes.body.data.extraction);
        assert.ok(analyzeRes.body.data.results);
      }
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

  it('4. ignores malformed __PROGRESS__ lacking numeric current/total and guards NaN percent (H3)', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-w4-nan-'));
    tempRoots.push(tmpDir);
    const scriptPath = path.join(tmpDir, 'bad_progress.py');
    await fs.writeFile(
      scriptPath,
      [
        'import json, sys',
        'sys.stderr.write("__PROGRESS__" + json.dumps({"phase":"X","message":"No counts"}) + "\\n")',
        'sys.stderr.write("__PROGRESS__" + json.dumps({"phase":"Y","current":"1","total":2,"message":"Str count"}) + "\\n")',
        'sys.stderr.write("__PROGRESS__" + json.dumps({"phase":"Z","current":1,"total":2,"message":"Valid"}) + "\\n")',
        'sys.stderr.flush()',
        'print(json.dumps({"ok": True}))',
      ].join('\n'),
      'utf8'
    );
    const events: PythonWorkerProgressEvent[] = [];
    await runPythonWorkerJson<{ ok: boolean }>(scriptPath, [], 30_000, (e) => events.push(e));
    assert.strictEqual(events.length, 1);
    assert.strictEqual(events[0]!.phase, 'Z');

    const tracker = new GadProgressTracker();
    tracker.start('p-nan', 'EXTRACT_AND_COMPARE', 2, 'Start');
    tracker.update('p-nan', { percent: Number.NaN, message: 'NaN tick' });
    assert.strictEqual(tracker.getSnapshot('p-nan').percent, 2);
    assert.ok(Number.isFinite(tracker.getSnapshot('p-nan').percent));
  });

  it('5. redacts forward-slash/backslash paths, handles worker timeout, and deletes progress snapshots on workspace delete (M7, M8)', async () => {
    assert.strictEqual(
      sanitizeWorkerText('Failed opening C:/Users/Alice/secret.pdf and C:\\Temp\\x.pdf and /home/bob/a.pdf'),
      'Failed opening <path> and <path> and <path>'
    );
    assert.strictEqual(
      sanitizeWorkerText(
        'Failed opening C:\\Users\\Dhruv Gala\\Desktop\\KONE_Compliance_Tool\\backend\\src\\services\\gads\\pythonWorker.ts:19 and C:/Program Files/KONE/My Tool/crash.log while processing'
      ),
      'Failed opening <path> and <path> while processing'
    );
    assert.strictEqual(
      sanitizeWorkerText('Working in C:\\Users\\Dhruv Gala\\Desktop\\KONE_Compliance_Tool\\package.json'),
      'Working in <path>'
    );
    assert.strictEqual(
      sanitizeWorkerText('Cannot read C:\\Users\\Alice\\file.pdf (page 1/5)'),
      'Cannot read <path> (page 1/5)'
    );
    assert.strictEqual(
      sanitizeWorkerText('Failed opening C:\\Users\\Alice\\a.pdf on 2026/12/21'),
      'Failed opening <path> on 2026/12/21'
    );
    assert.strictEqual(
      sanitizeWorkerText('Cannot read C:\\Users\\Alice\\file.pdf and/or retry'),
      'Cannot read <path> and/or retry'
    );
    assert.strictEqual(
      sanitizeWorkerText('Dir is C:\\Users\\Dhruv Gala\\'),
      'Dir is <path>'
    );
    assert.strictEqual(
      sanitizeWorkerText('Root file C:\\file.txt ok'),
      'Root file <path> ok'
    );
    assert.strictEqual(
      sanitizeWorkerText('C:\\Program Files (x86)\\ODA\\ODAFileConverter 25.4\\ODAFileConverter.exe'),
      '<path>'
    );
    assert.strictEqual(
      sanitizeWorkerText('C:\\Users\\Dhruv Gala\\Desktop\\Customer Tower 1\\G-1 Sheet.dwg (page 1/5)'),
      '<path> (page 1/5)'
    );
    assert.strictEqual(
      sanitizeWorkerText('\\\\fileserver\\kone\\secret\\G-1.dwg'),
      '<path>'
    );
    assert.strictEqual(
      sanitizeWorkerText(
        'Failed opening \\\\fileserver\\kone\\G-1 Sheet.dwg and C:\\Program Files (x86)\\ODA\\ODAFileConverter 25.4\\ODAFileConverter.exe (page 1/5) on 2026/12/21'
      ),
      'Failed opening <path> and <path> (page 1/5) on 2026/12/21'
    );
    assert.strictEqual(
      sanitizeWorkerText('Cannot reach \\\\fileserver'),
      'Cannot reach <path>'
    );
    assert.strictEqual(
      sanitizeWorkerText('No path here: 2026/12/21 (page 1/5) and ok'),
      'No path here: 2026/12/21 (page 1/5) and ok'
    );

    // Non-object JSON outputs must fail with PDF_WORKER_INVALID_OUTPUT (REV-031)
    const tmpJsonDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-w4-json-'));
    tempRoots.push(tmpJsonDir);
    for (const payload of ['null', '123', '[]']) {
      const badJsonScript = path.join(tmpJsonDir, `bad_${payload.length}.py`);
      await fs.writeFile(badJsonScript, `print(${JSON.stringify(payload)})\n`, 'utf8');
      await assert.rejects(
        () => runPythonWorkerJson<{ ok: boolean }>(badJsonScript, [], 15_000),
        (err: unknown) =>
          err instanceof PythonWorkerError &&
          err.code === 'PDF_WORKER_INVALID_OUTPUT' &&
          err.httpStatus === 500
      );
    }

    const tracker = new GadProgressTracker();
    const failEvt = tracker.fail('p-redact', 'ERR', 'Boom at C:/Users/Alice/secret.pdf');
    assert.ok(!failEvt.message.includes('Alice'));
    assert.ok(!failEvt.error!.message.includes('Alice'));
    tracker.delete('p-redact');
    assert.strictEqual(tracker.getSnapshot('p-redact').status, 'IDLE');

    // Worker timeout rejects with PDF_WORKER_TIMEOUT (504)
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-w4-to-'));
    tempRoots.push(tmpDir);
    const sleepScript = path.join(tmpDir, 'sleep_worker.py');
    await fs.writeFile(sleepScript, 'import time\ntime.sleep(10)\n', 'utf8');
    await assert.rejects(
      () => runPythonWorkerJson<{ ok: boolean }>(sleepScript, [], 300),
      (err: unknown) => err instanceof PythonWorkerError && err.code === 'PDF_WORKER_TIMEOUT' && err.httpStatus === 504
    );

    // Idle watchdog reports idleTimeoutMs ("without progress") rather than hard ceiling timeoutMs (N7)
    await assert.rejects(
      () => runPythonWorkerJson<{ ok: boolean }>(sleepScript, [], 5_000, undefined, 250),
      (err: unknown) =>
        err instanceof PythonWorkerError &&
        err.code === 'PDF_WORKER_TIMEOUT' &&
        err.httpStatus === 504 &&
        /without progress/i.test(err.message)
    );

    // Weighted spec timeout gives heavy 14-page packet > 630s
    const weighted = computeWeightedSpecExtractionTimeoutMs([
      ...Array.from({ length: 10 }, (_, i) => ({
        pageNumber: i + 1,
        sheetCategory: 'FLOOR_CHART' as const,
        sheetCode: `F-${i + 1}`,
        rotationDeg: 0 as const,
        skewDeg: 0,
        elevatorIds: ['B-FL01'],
      })),
      ...Array.from({ length: 4 }, (_, i) => ({
        pageNumber: i + 11,
        sheetCategory: 'G_SHEET' as const,
        sheetCode: `G-${i + 1}`,
        rotationDeg: 0 as const,
        skewDeg: 0,
        elevatorIds: ['B-FL01'],
      })),
    ]);
    assert.strictEqual(weighted, 1_190_000);
  });

  it('6. returns 400/404 on /progress endpoints, fails tracker on standalone /extract error, and clears snapshot on DELETE (M4, M7, M8, L3)', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-w4-err-'));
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
              textCharCount: 10,
              vectorPathCount: 10,
              imageCount: 0,
              annotCount: 5,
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
    const failingSpecWorker: SpecExtractionWorker = {
      async extractSpecs() {
        throw new Error('Crash at C:/Users/Secret/file.pdf');
      },
    };

    const app = express();
    app.use(express.json());
    app.use(
      '/api/v1/gads',
      createGadWorkspacesRouter(store, inspector, triageWorker, discoveryWorker, failingSpecWorker)
    );

    // Invalid projectId -> 400; nonexistent valid-format projectId -> 404
    await request(app).get('/api/v1/gads/projects/..%2Fetc/progress').expect(400);
    await request(app).get('/api/v1/gads/projects/nonexistent-proj-123/progress').expect(404);
    await request(app).get('/api/v1/gads/projects/nonexistent-proj-123/progress/stream').expect(404);

    // Standalone POST /extract failure transitions progressTracker to FAILED with redacted path
    const createRes = await request(app)
      .post('/api/v1/gads/projects')
      .send({ projectName: 'Extract Fail Test' })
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
    await request(app)
      .put(`/api/v1/gads/projects/${projectId}/mapping`)
      .send({
        elevators: dpRes.body.data.mapping.elevators,
        sheetPairs: dpRes.body.data.mapping.sheetPairs,
        lock: true,
      })
      .expect(200);

    await request(app).post(`/api/v1/gads/projects/${projectId}/extract`).expect(500);
    const snap = store.progressTracker.getSnapshot(projectId);
    assert.strictEqual(snap.status, 'FAILED');
    assert.ok(!snap.message.includes('Secret'));
    assert.ok(snap.message.includes('<path>'));

    // DELETE removes progress snapshot
    await request(app).delete(`/api/v1/gads/projects/${projectId}`).expect(200);
    assert.strictEqual(store.progressTracker.getSnapshot(projectId).status, 'IDLE');

    // Dual-file upload where 2nd PDF is corrupt must transition tracker to FAILED, not stay RUNNING (N5)
    const badDualCreate = await request(app)
      .post('/api/v1/gads/projects')
      .send({ projectName: 'Corrupt Second PDF Test' })
      .expect(201);
    const badDualId = badDualCreate.body.data.project.projectId as string;
    await request(app)
      .post(`/api/v1/gads/projects/${badDualId}/files`)
      .attach('slPdf', MINIMAL_PDF, 'sl.pdf')
      .attach('approvedPdf', Buffer.from('not-a-pdf'), 'bad.pdf')
      .expect(400);
    const badDualSnap = store.progressTracker.getSnapshot(badDualId);
    assert.strictEqual(badDualSnap.status, 'FAILED');
    assert.notStrictEqual(badDualSnap.status, 'RUNNING');
  });
});
