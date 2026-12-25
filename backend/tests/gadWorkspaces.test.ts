import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { GadWorkspaceStore } from '../src/services/gads/workspace.store.js';

describe('GAD Project Workspaces & Dual PDF Upload API (/api/v1/gads/projects)', () => {
  let tempRoot: string;
  let store: GadWorkspaceStore;
  const samplePdfPath = path.resolve('../test_fixtures/sample_ktoc.pdf');
  const sampleXlsxPath = path.resolve('../test_fixtures/sample_tds.xlsx');

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-gad-workspaces-'));
    store = new GadWorkspaceStore(tempRoot);
  });

  afterEach(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it('creates isolated project folders and lists projects cleanly', async () => {
    const app = createApp({ gadWorkspaceStore: store });

    const createOne = await request(app)
      .post('/api/v1/gads/projects')
      .send({
        projectName: 'Tower Alpha',
        towerOrScope: 'PE01-PE06, FE01',
        referenceNo: 'KONE-REF-101',
      });

    assert.strictEqual(createOne.status, 201);
    assert.strictEqual(createOne.body.success, true);

    const p1 = createOne.body.data.project;
    assert.ok(p1.projectId.startsWith('tower-alpha-'));
    assert.strictEqual(p1.projectName, 'Tower Alpha');
    assert.strictEqual(p1.towerOrScope, 'PE01-PE06, FE01');
    assert.strictEqual(p1.referenceNo, 'KONE-REF-101');
    assert.strictEqual(p1.stage, 'CREATED');
    assert.strictEqual(p1.ms2Verdict, 'PENDING');
    assert.strictEqual(p1.files.slPdf, null);
    assert.strictEqual(p1.files.approvedPdf, null);

    // Verify isolated subdirectories exist on disk
    const projectDir = path.join(tempRoot, p1.projectId);
    for (const sub of ['files', 'pages', 'crops', 'reports']) {
      const stat = await fs.stat(path.join(projectDir, sub));
      assert.strictEqual(stat.isDirectory(), true);
    }

    // Creating a second project even with identical name produces a distinct workspace
    const createTwo = await request(app)
      .post('/api/v1/gads/projects')
      .send({ projectName: 'Tower Alpha' });
    assert.strictEqual(createTwo.status, 201);
    assert.notStrictEqual(createTwo.body.data.project.projectId, p1.projectId);

    const listRes = await request(app).get('/api/v1/gads/projects');
    assert.strictEqual(listRes.status, 200);
    assert.strictEqual(listRes.body.data.projects.length, 2);
  });

  it('rejects invalid project input with 400 Bad Request', async () => {
    const app = createApp({ gadWorkspaceStore: store });

    const res = await request(app)
      .post('/api/v1/gads/projects')
      .send({ projectName: 'A' });

    assert.strictEqual(res.status, 400);
    assert.strictEqual(res.body.success, false);
    assert.strictEqual(res.body.error.code, 'INVALID_PROJECT_INPUT');
  });

  it('fetches an individual workspace and handles 404 or unsafe projectId', async () => {
    const app = createApp({ gadWorkspaceStore: store });

    const created = await store.createProject({ projectName: 'Sample Tower' });

    const getOk = await request(app).get(`/api/v1/gads/projects/${created.projectId}`);
    assert.strictEqual(getOk.status, 200);
    assert.strictEqual(getOk.body.data.project.projectId, created.projectId);

    const getMissing = await request(app).get('/api/v1/gads/projects/nonexistent-1234');
    assert.strictEqual(getMissing.status, 404);
    assert.strictEqual(getMissing.body.error.code, 'PROJECT_NOT_FOUND');

    const getTraversal = await request(app).get('/api/v1/gads/projects/..%2F..%2Fetc');
    assert.strictEqual(getTraversal.status, 400);
    assert.strictEqual(getTraversal.body.error.code, 'INVALID_PROJECT_ID');
  });

  it('deletes an existing workspace folder cleanly from disk', async () => {
    const app = createApp({ gadWorkspaceStore: store });
    const created = await store.createProject({ projectName: 'Delete Me Tower' });
    const projectDir = path.join(tempRoot, created.projectId);

    const delOk = await request(app).delete(`/api/v1/gads/projects/${created.projectId}`);
    assert.strictEqual(delOk.status, 200);
    assert.strictEqual(delOk.body.data.deleted, true);

    await assert.rejects(() => fs.access(projectDir));

    const getAfterDelete = await request(app).get(`/api/v1/gads/projects/${created.projectId}`);
    assert.strictEqual(getAfterDelete.status, 404);
  });

  it('uploads compiled PDFs using Python PyMuPDF inventory, advances stage, and serves thumbnails', async () => {
    const app = createApp({ gadWorkspaceStore: store });
    const created = await store.createProject({ projectName: 'Upload Inventory Tower' });

    // Upload SL PDF only -> stage remains CREATED
    const slUpload = await request(app)
      .post(`/api/v1/gads/projects/${created.projectId}/files`)
      .attach('slPdf', samplePdfPath);

    assert.strictEqual(slUpload.status, 200);
    assert.deepStrictEqual(slUpload.body.data.uploadedSlots, ['slPdf']);
    const afterSl = slUpload.body.data.project;
    assert.strictEqual(afterSl.stage, 'CREATED');
    assert.ok(afterSl.files.slPdf);
    assert.strictEqual(afterSl.files.slPdf.storedFilename, 'sl.pdf');
    assert.ok(afterSl.files.slPdf.pageCount > 0);
    assert.strictEqual(afterSl.files.slPdf.pages.length, afterSl.files.slPdf.pageCount);
    assert.strictEqual(afterSl.files.slPdf.pages[0].thumbFilename, 'page_0001.png');

    // Fetch generated PNG thumbnail safely
    const thumbOk = await request(app).get(
      `/api/v1/gads/projects/${created.projectId}/files/sl/pages/1/thumbnail`
    );
    assert.strictEqual(thumbOk.status, 200);
    assert.strictEqual(thumbOk.headers['content-type'], 'image/png');
    assert.ok(Buffer.isBuffer(thumbOk.body));
    assert.strictEqual(thumbOk.body.subarray(0, 4).toString('hex'), '89504e47');

    // Upload Approved PDF -> stage advances to FILES_UPLOADED
    const approvedUpload = await request(app)
      .post(`/api/v1/gads/projects/${created.projectId}/files`)
      .attach('approvedPdf', samplePdfPath);

    assert.strictEqual(approvedUpload.status, 200);
    assert.deepStrictEqual(approvedUpload.body.data.uploadedSlots, ['approvedPdf']);
    assert.strictEqual(approvedUpload.body.data.project.stage, 'FILES_UPLOADED');
    assert.ok(approvedUpload.body.data.project.files.approvedPdf);
  });

  it('rejects non-PDF, empty, and corrupt uploads without losing previously uploaded valid PDF', async () => {
    const app = createApp({ gadWorkspaceStore: store });
    const created = await store.createProject({ projectName: 'Validation Tower' });

    // First stage a valid SL PDF
    const initialOk = await request(app)
      .post(`/api/v1/gads/projects/${created.projectId}/files`)
      .attach('slPdf', samplePdfPath);
    assert.strictEqual(initialOk.status, 200);
    const originalPageCount = initialOk.body.data.project.files.slPdf.pageCount;

    // Seed fake downstream artifact to verify valid replacement clears it later
    const projectDir = path.join(tempRoot, created.projectId);
    await fs.writeFile(path.join(projectDir, 'mapping.json'), '{"stale":true}', 'utf8');

    // Reject missing files
    const missingRes = await request(app).post(`/api/v1/gads/projects/${created.projectId}/files`);
    assert.strictEqual(missingRes.status, 400);
    assert.strictEqual(missingRes.body.error.code, 'MISSING_PDF_FILES');

    // Reject Excel file disguised as .pdf (magic-byte check)
    const fakePdfRes = await request(app)
      .post(`/api/v1/gads/projects/${created.projectId}/files`)
      .attach('slPdf', sampleXlsxPath, { filename: 'fake.pdf', contentType: 'application/pdf' });
    assert.strictEqual(fakePdfRes.status, 400);
    assert.strictEqual(fakePdfRes.body.error.code, 'INVALID_PDF_MAGIC_BYTES');

    // Reject empty 0-byte upload
    const emptyRes = await request(app)
      .post(`/api/v1/gads/projects/${created.projectId}/files`)
      .attach('slPdf', Buffer.alloc(0), { filename: 'empty.pdf', contentType: 'application/pdf' });
    assert.strictEqual(emptyRes.status, 400);
    assert.strictEqual(emptyRes.body.error.code, 'EMPTY_PDF_FILE');

    // Reject corrupt PDF body
    const corruptRes = await request(app)
      .post(`/api/v1/gads/projects/${created.projectId}/files`)
      .attach('slPdf', Buffer.from('%PDF-1.7\ncorrupted body without xref'), {
        filename: 'broken.pdf',
        contentType: 'application/pdf',
      });
    assert.strictEqual(corruptRes.status, 400);
    assert.strictEqual(corruptRes.body.error.code, 'CORRUPT_PDF_FILE');

    // Confirm original valid SL PDF and stale mapping were NOT damaged by failed replacements
    const afterFailed = await request(app).get(`/api/v1/gads/projects/${created.projectId}`);
    assert.strictEqual(afterFailed.body.data.project.files.slPdf.pageCount, originalPageCount);
    await assert.doesNotReject(() => fs.access(path.join(projectDir, 'mapping.json')));

    // Now replace with valid PDF -> succeeds and invalidates stale mapping.json
    const replaceOk = await request(app)
      .post(`/api/v1/gads/projects/${created.projectId}/files`)
      .attach('slPdf', samplePdfPath);
    assert.strictEqual(replaceOk.status, 200);
    await assert.rejects(() => fs.access(path.join(projectDir, 'mapping.json')));
  });

  it('validates thumbnail route parameters cleanly', async () => {
    const app = createApp({ gadWorkspaceStore: store });
    const created = await store.createProject({ projectName: 'Thumb Guard Tower' });

    const badSlot = await request(app).get(
      `/api/v1/gads/projects/${created.projectId}/files/other/pages/1/thumbnail`
    );
    assert.strictEqual(badSlot.status, 400);
    assert.strictEqual(badSlot.body.error.code, 'INVALID_PDF_SLOT');

    const badPage = await request(app).get(
      `/api/v1/gads/projects/${created.projectId}/files/sl/pages/0/thumbnail`
    );
    assert.strictEqual(badPage.status, 400);
    assert.strictEqual(badPage.body.error.code, 'INVALID_PROJECT_ID');

    const missingPage = await request(app).get(
      `/api/v1/gads/projects/${created.projectId}/files/sl/pages/99/thumbnail`
    );
    assert.strictEqual(missingPage.status, 404);
    assert.strictEqual(missingPage.body.error.code, 'THUMBNAIL_NOT_FOUND');

    const badVariant = await request(app).get(
      `/api/v1/gads/projects/${created.projectId}/files/sl/pages/1/thumbnail?variant=other`
    );
    assert.strictEqual(badVariant.status, 400);
    assert.strictEqual(badVariant.body.error.code, 'INVALID_THUMB_VARIANT');
  });

  it('runs page orientation normalization and admin-page triage with manual overrides', async () => {
    const app = createApp({ gadWorkspaceStore: store });
    const created = await store.createProject({ projectName: 'Triage Workflow Tower' });

    // Triage requires both PDFs uploaded first
    const prematureTriage = await request(app).post(
      `/api/v1/gads/projects/${created.projectId}/triage`
    );
    assert.strictEqual(prematureTriage.status, 400);
    assert.strictEqual(prematureTriage.body.error.code, 'MISSING_PDF_FILES');

    // Generate two compact synthetic PDFs via Python worker env:
    // 1) SL PDF: 1 clean CAD landscape sheet
    // 2) Approved PDF: p1 Shop Drawing Submittal admin cover + p2 90°-rotated CAD sheet
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const execFileAsync = promisify(execFile);
    const { resolvePythonExecutable } = await import('../src/services/gads/pythonWorker.js');
    const pyExe = await resolvePythonExecutable();

    const slSynthPath = path.join(tempRoot, 'synth_sl.pdf');
    const appSynthPath = path.join(tempRoot, 'synth_app.pdf');
    await execFileAsync(pyExe, [
      '-c',
      `
import fitz, sys
d1 = fitz.open()
p = d1.new_page(width=1190, height=842)
p.insert_text((80, 90), "GENERAL ARRANGEMENT DRAWING - G-1", fontsize=18)
p.draw_rect(fitz.Rect(30, 30, 1160, 812))
d1.save(sys.argv[1]); d1.close()

d2 = fitz.open()
p1 = d2.new_page(width=595, height=841)
p1.insert_text((60, 90), "SHOP DRAWING SUBMITTAL\\nDear Sir, From: Builder\\nSubject: Review", fontsize=14)
p2 = d2.new_page(width=1190, height=842)
for i in range(6):
    p2.insert_text((100, 100 + i*60), "GENERAL ARRANGEMENT DRAWING SH 6775 PH 1600", fontsize=16)
p2.draw_rect(fitz.Rect(30, 30, 1160, 812))
p2.set_rotation(90)
d2.save(sys.argv[2]); d2.close()
`,
      slSynthPath,
      appSynthPath,
    ]);

    const upRes = await request(app)
      .post(`/api/v1/gads/projects/${created.projectId}/files`)
      .attach('slPdf', slSynthPath)
      .attach('approvedPdf', appSynthPath);
    assert.strictEqual(upRes.status, 200);

    const triageRes = await request(app).post(
      `/api/v1/gads/projects/${created.projectId}/triage`
    );
    assert.strictEqual(triageRes.status, 200);
    const triaged = triageRes.body.data.project;
    assert.strictEqual(triaged.stage, 'TRIAGED');
    assert.strictEqual(triaged.triageSummary.totalPages, 3);
    assert.strictEqual(triaged.triageSummary.activeDrawingPages, 2);
    assert.strictEqual(triaged.triageSummary.skippedAdminPages, 1);

    const appP1 = triaged.files.approvedPdf.triage[0];
    const appP2 = triaged.files.approvedPdf.triage[1];
    assert.strictEqual(appP1.pageClass, 'ADMIN_NON_DRAWING');
    assert.strictEqual(appP1.effectiveSkipped, true);
    assert.strictEqual(appP2.pageClass, 'CAD_DRAWING');
    assert.strictEqual(appP2.effectiveSkipped, false);
    assert.strictEqual(appP2.detectedRotationFixDeg, 270);

    // Fetch normalized upright thumbnail
    const normThumbRes = await request(app).get(
      `/api/v1/gads/projects/${created.projectId}/files/approved/pages/2/thumbnail?variant=normalized`
    );
    assert.strictEqual(normThumbRes.status, 200);
    assert.strictEqual(normThumbRes.headers['content-type'], 'image/png');
    assert.strictEqual(normThumbRes.body.subarray(0, 4).toString('hex'), '89504e47');

    // Fetch on-demand cached Hi-Res preview (2600px max dimension) and verify PNG resolution
    const hiresThumbRes = await request(app).get(
      `/api/v1/gads/projects/${created.projectId}/files/approved/pages/2/thumbnail?variant=hires&v=test1`
    );
    assert.strictEqual(hiresThumbRes.status, 200);
    assert.strictEqual(hiresThumbRes.headers['content-type'], 'image/png');
    assert.match(String(hiresThumbRes.headers['cache-control']), /max-age=600/);
    assert.strictEqual(hiresThumbRes.body.subarray(0, 4).toString('hex'), '89504e47');
    const hiresW = hiresThumbRes.body.readUInt32BE(16);
    const hiresH = hiresThumbRes.body.readUInt32BE(20);
    assert.ok(
      Math.max(hiresW, hiresH) >= 1200,
      `Expected hi-res PNG dimension >= 1200px, got ${hiresW}x${hiresH}`
    );

    const hiresCachedPath = path.join(
      tempRoot,
      created.projectId,
      'pages',
      'approved_hires',
      'page_0002.png'
    );
    await fs.access(hiresCachedPath);

    // Manual override: restore skipped admin page + manually rotate Page 2 (invalidates hires cache)
    const overrideRes = await request(app)
      .patch(`/api/v1/gads/projects/${created.projectId}/triage`)
      .send({ slot: 'approvedPdf', pageNumber: 1, manualOverride: 'INCLUDE' });
    assert.strictEqual(overrideRes.status, 200);
    assert.strictEqual(overrideRes.body.data.project.triageSummary.skippedAdminPages, 0);
    assert.strictEqual(overrideRes.body.data.project.triageSummary.activeDrawingPages, 3);

    const rotateRes = await request(app)
      .patch(`/api/v1/gads/projects/${created.projectId}/triage`)
      .send({ slot: 'approvedPdf', pageNumber: 2, rotationDeg: 90 });
    assert.strictEqual(rotateRes.status, 200);
    assert.strictEqual(
      rotateRes.body.data.project.files.approvedPdf.triage[1].effectiveRotationDeg,
      90
    );
    await assert.rejects(fs.access(hiresCachedPath));

    // Replacing SL PDF clears prior triage state cleanly
    const replaceRes = await request(app)
      .post(`/api/v1/gads/projects/${created.projectId}/files`)
      .attach('slPdf', slSynthPath);
    assert.strictEqual(replaceRes.status, 200);
    assert.strictEqual(replaceRes.body.data.project.stage, 'FILES_UPLOADED');
    assert.strictEqual(replaceRes.body.data.project.triageSummary, undefined);
  });

  it('classifies sheets, discovers lifts dynamically, and detects Similar To rules while skipping admin pages', async () => {
    const app = createApp({ gadWorkspaceStore: store });
    const created = await store.createProject({ projectName: 'Discovery Tower' });

    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const execFileAsync = promisify(execFile);
    const { resolvePythonExecutable } = await import('../src/services/gads/pythonWorker.js');
    const pyExe = await resolvePythonExecutable();

    const slDiscPath = path.join(tempRoot, 'disc_sl.pdf');
    const appDiscPath = path.join(tempRoot, 'disc_app.pdf');

    await execFileAsync(pyExe, [
      '-c',
      `
import fitz, sys

def add_tb(pg, title, equip, drg_no, rev_page="R1 1 (3)"):
    pg.draw_rect(fitz.Rect(20, 20, 1170, 822))
    pg.insert_text((955, 750), f"Drawing title\\n{title}", fontsize=11)
    pg.insert_text((955, 782), f"Equipment number(s)\\n{equip}", fontsize=11)
    pg.insert_text((955, 810), f"Drg no {drg_no}  {rev_page}", fontsize=10)

d1 = fitz.open()
p1 = d1.new_page(width=1190, height=842)
add_tb(p1, "GENERAL DRAWING", "PE01, PE02", "T-000123456-01-20-G-1")
p2 = d1.new_page(width=1190, height=842)
p2.insert_text((80, 70), "Service  Floor Mark  Floor Distance  LCS  HLI", fontsize=14)
add_tb(p2, "LAYOUT FOR BUILDER", "PE01, PE02", "T-000123456-01-20-B-4")
d1.save(sys.argv[1]); d1.close()

d2 = fitz.open()
# Page 1: Admin cover (must be skipped in discovery)
pa = d2.new_page(width=595, height=841)
pa.insert_text((60, 100), "SHOP DRAWING SUBMITTAL\\nDear Sir\\nSubject: Check", fontsize=14)
# Page 2: G-1
p2a = d2.new_page(width=1190, height=842)
add_tb(p2a, "GENERAL DRAWING", "PE01, PE02", "T-000123456-01-20-G-1")
# Page 3: A-1 with Similar To caption in top strip
p3a = d2.new_page(width=1190, height=842)
p3a.insert_text((100, 70), "PE02 is Similar Elevator OF PE01", fontsize=16)
add_tb(p3a, "LAYOUT FOR AUTHORITY APPROVAL", "PE01, PE02", "T-000123456-01-20-A-1")
d2.save(sys.argv[2]); d2.close()
`,
      slDiscPath,
      appDiscPath,
    ]);

    const upRes = await request(app)
      .post(`/api/v1/gads/projects/${created.projectId}/files`)
      .attach('slPdf', slDiscPath)
      .attach('approvedPdf', appDiscPath);
    assert.strictEqual(upRes.status, 200);

    // Discovery before triage must reject cleanly
    const premature = await request(app).post(
      `/api/v1/gads/projects/${created.projectId}/discover`
    );
    assert.strictEqual(premature.status, 400);
    assert.strictEqual(premature.body.error.code, 'TRIAGE_NOT_RUN');

    const triageRes = await request(app).post(
      `/api/v1/gads/projects/${created.projectId}/triage`
    );
    assert.strictEqual(triageRes.status, 200);

    const discRes = await request(app).post(
      `/api/v1/gads/projects/${created.projectId}/discover`
    );
    assert.strictEqual(discRes.status, 200);

    const project = discRes.body.data.project;
    assert.strictEqual(project.stage, 'DISCOVERED');
    assert.ok(project.discoverySummary);
    assert.deepStrictEqual(project.discoverySummary.mergedElevators, ['PE01', 'PE02']);

    const slDisc = project.files.slPdf.discovery;
    assert.strictEqual(slDisc.length, 2);
    assert.strictEqual(slDisc[0].sheetCategory, 'G_SHEET');
    assert.strictEqual(slDisc[0].sheetCode, 'G-1');
    assert.strictEqual(slDisc[1].sheetCategory, 'FLOOR_CHART');
    assert.ok(slDisc[1].sheetCode.includes('B-4'));

    // Skipped admin Page 1 must be excluded from discovery
    const appDisc = project.files.approvedPdf.discovery;
    assert.strictEqual(appDisc.length, 2);
    assert.strictEqual(appDisc[0].pageNumber, 2);
    assert.strictEqual(appDisc[0].sheetCategory, 'G_SHEET');
    assert.strictEqual(appDisc[1].pageNumber, 3);
    assert.strictEqual(appDisc[1].sheetCategory, 'LAYOUT_A_SHEET');
    assert.strictEqual(appDisc[1].sheetCode, 'A-1');
    assert.strictEqual(appDisc[1].similarToRules.length, 1);
    assert.strictEqual(project.discoverySummary.similarToRuleCount, 1);
    assert.ok(
      appDisc[1].similarToRules.some(
        (r: any) =>
          r.ruleType === 'SIMILAR_TO' &&
          r.primaryLiftId === 'PE01' &&
          r.coveredLiftIds.includes('PE02')
      )
    );

    // Changing triage overrides clears stale discovery cleanly
    const revertRes = await request(app)
      .patch(`/api/v1/gads/projects/${created.projectId}/triage`)
      .send({ slot: 'approvedPdf', pageNumber: 1, manualOverride: 'INCLUDE' });
    assert.strictEqual(revertRes.status, 200);
    assert.strictEqual(revertRes.body.data.project.stage, 'TRIAGED');
    assert.strictEqual(revertRes.body.data.project.discoverySummary, undefined);
  });

  it('FIX-06: rejects stale Hi-Res render on concurrent rotation change (409 WORKSPACE_STALE) and avoids resurrecting deleted project dirs (REV-013)', async () => {
    const app = createApp({ gadWorkspaceStore: store });
    const created = await store.createProject({ projectName: 'HiRes Race Guard' });

    const upRes = await request(app)
      .post(`/api/v1/gads/projects/${created.projectId}/files`)
      .attach('slPdf', samplePdfPath)
      .attach('approvedPdf', samplePdfPath);
    assert.strictEqual(upRes.status, 200);

    const triageRes = await request(app).post(
      `/api/v1/gads/projects/${created.projectId}/triage`
    );
    assert.strictEqual(triageRes.status, 200);

    const projectDir = store.resolveProjectDir(created.projectId);
    const hiresDir = path.join(projectDir, 'pages', 'sl_hires');
    await fs.rm(hiresDir, { recursive: true, force: true });

    // 1. Concurrent rotation change invalidates in-flight Hi-Res render with 409 WORKSPACE_STALE
    let renderStarted!: () => void;
    const startedPromise = new Promise<void>((r) => {
      renderStarted = r;
    });
    let releaseRender!: () => void;
    const gatePromise = new Promise<void>((r) => {
      releaseRender = r;
    });

    const slowTriageWorker = {
      async renderSingleNormalizedThumb(
        _pdfPath: string,
        _pageNumber: number,
        outPngPath: string
      ) {
        await fs.writeFile(outPngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        renderStarted();
        await gatePromise;
      },
    };
    const fastTriageWorker = {
      async renderSingleNormalizedThumb(
        _pdfPath: string,
        _pageNumber: number,
        outPngPath: string
      ) {
        await fs.writeFile(outPngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      },
    };

    const currentProj = await store.getProject(created.projectId);
    const origRot = currentProj?.files.slPdf?.triage?.[0]?.effectiveRotationDeg ?? 0;
    const nextRot = origRot === 90 ? 180 : 90;

    const staleRenderPromise = store.ensureHiResPageImage(
      created.projectId,
      'sl',
      1,
      slowTriageWorker as never
    );
    await startedPromise;
    await store.updatePageTriageOverride(
      created.projectId,
      { slot: 'slPdf', pageNumber: 1, rotationDeg: nextRot as 0 | 90 | 180 | 270 },
      fastTriageWorker as never
    );
    releaseRender();

    await assert.rejects(
      () => staleRenderPromise,
      (err: unknown) => {
        const e = err as { code?: string; httpStatus?: number };
        return e.code === 'WORKSPACE_STALE' && e.httpStatus === 409;
      }
    );

    // 2. Concurrent deleteProject during in-flight render does not resurrect pages/sl_hires
    const created2 = await store.createProject({ projectName: 'HiRes Delete Guard' });
    await request(app)
      .post(`/api/v1/gads/projects/${created2.projectId}/files`)
      .attach('slPdf', samplePdfPath)
      .attach('approvedPdf', samplePdfPath)
      .expect(200);
    await request(app)
      .post(`/api/v1/gads/projects/${created2.projectId}/triage`)
      .expect(200);
    const project2Dir = store.resolveProjectDir(created2.projectId);

    let delStarted!: () => void;
    const delStartedPromise = new Promise<void>((r) => {
      delStarted = r;
    });
    let delRelease!: () => void;
    const delGatePromise = new Promise<void>((r) => {
      delRelease = r;
    });
    const delSlowWorker = {
      async renderSingleNormalizedThumb(
        _pdfPath: string,
        _pageNumber: number,
        outPngPath: string
      ) {
        await fs.writeFile(outPngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        delStarted();
        await delGatePromise;
      },
    };

    const delRenderPromise = store.ensureHiResPageImage(
      created2.projectId,
      'sl',
      1,
      delSlowWorker as never
    );
    await delStartedPromise;
    await store.deleteProject(created2.projectId);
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
    assert.strictEqual(resurrected, false);
  });

  it('OPT-07: dual-slot PDF upload rejects atomically without overwriting prior SL PDF when Approved file is invalid', async () => {
    const app = createApp({ gadWorkspaceStore: store });
    const created = await store.createProject({ projectName: 'Atomic PDF Dual Upload' });

    await request(app)
      .post(`/api/v1/gads/projects/${created.projectId}/files`)
      .attach('slPdf', samplePdfPath)
      .expect(200);

    const beforeProj = await store.getProject(created.projectId);
    const beforeUploadedAt = beforeProj?.files.slPdf?.uploadedAt;
    assert.ok(beforeUploadedAt);

    const badApproved = path.join(tempRoot, 'not-a-pdf.pdf');
    await fs.writeFile(badApproved, 'NOT_A_PDF_HEADER', 'utf8');

    const failRes = await request(app)
      .post(`/api/v1/gads/projects/${created.projectId}/files`)
      .attach('slPdf', samplePdfPath)
      .attach('approvedPdf', badApproved);
    assert.ok(failRes.status >= 400 && failRes.status < 500);

    const afterProj = await store.getProject(created.projectId);
    assert.strictEqual(afterProj?.files.slPdf?.uploadedAt, beforeUploadedAt);
    assert.strictEqual(afterProj?.files.approvedPdf, null);
  });
});
