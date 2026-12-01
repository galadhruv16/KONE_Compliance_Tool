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
  });
});
