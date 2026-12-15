import assert from 'node:assert';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { ComplianceWorkspaceStore } from '../src/services/compliance/workspace.store.js';

describe('KTOC-TDS Project Workspaces API (/api/v1/compliance/projects)', () => {
  let tempRoot: string;
  let store: ComplianceWorkspaceStore;
  const sampleTdsPath = path.resolve('../test_fixtures/sample_tds.xlsx');
  const sampleKtocPath = path.resolve('../test_fixtures/sample_ktoc.pdf');

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-ktoc-workspaces-'));
    store = new ComplianceWorkspaceStore(tempRoot);
  });

  afterEach(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it('creates, lists newest-first, fetches, and deletes isolated KTOC-TDS workspaces', async () => {
    const app = createApp({ complianceWorkspaceStore: store });

    const createOne = await request(app)
      .post('/api/v1/compliance/projects')
      .send({
        projectName: 'Sample Tender Alpha',
        towerOrScope: 'PL-FL-01, PL-02',
        referenceNo: '6900946',
      });

    assert.strictEqual(createOne.status, 201);
    assert.strictEqual(createOne.body.success, true);

    const p1 = createOne.body.data.project;
    assert.ok(p1.projectId.startsWith('sample-tender-alpha-'));
    assert.strictEqual(p1.projectName, 'Sample Tender Alpha');
    assert.strictEqual(p1.towerOrScope, 'PL-FL-01, PL-02');
    assert.strictEqual(p1.referenceNo, '6900946');
    assert.strictEqual(p1.stage, 'CREATED');
    assert.strictEqual(p1.assessmentStatus, 'PENDING');
    assert.strictEqual(p1.files.tdsFile, null);
    assert.strictEqual(p1.files.ktocFile, null);
    assert.strictEqual(p1.summary, null);

    // Ensure isolated files directory exists on disk
    const filesStat = await fs.stat(path.join(tempRoot, p1.projectId, 'files'));
    assert.strictEqual(filesStat.isDirectory(), true);

    await new Promise((resolve) => setTimeout(resolve, 15));

    const createTwo = await request(app)
      .post('/api/v1/compliance/projects')
      .send({ projectName: 'Sample Tender Alpha' });

    assert.strictEqual(createTwo.status, 201);
    const p2 = createTwo.body.data.project;
    assert.notStrictEqual(p2.projectId, p1.projectId);

    const listRes = await request(app).get('/api/v1/compliance/projects');
    assert.strictEqual(listRes.status, 200);
    assert.strictEqual(listRes.body.data.projects.length, 2);
    assert.strictEqual(listRes.body.data.projects[0].projectId, p2.projectId);
    assert.strictEqual(listRes.body.data.projects[1].projectId, p1.projectId);

    const getRes = await request(app).get(`/api/v1/compliance/projects/${p1.projectId}`);
    assert.strictEqual(getRes.status, 200);
    assert.strictEqual(getRes.body.data.project.projectId, p1.projectId);
    assert.strictEqual(getRes.body.data.report, null);

    const delRes = await request(app).delete(`/api/v1/compliance/projects/${p1.projectId}`);
    assert.strictEqual(delRes.status, 200);
    assert.strictEqual(delRes.body.data.deleted, true);

    await assert.rejects(() => fs.stat(path.join(tempRoot, p1.projectId)));

    const getMissing = await request(app).get(`/api/v1/compliance/projects/${p1.projectId}`);
    assert.strictEqual(getMissing.status, 404);
    assert.strictEqual(getMissing.body.error.code, 'PROJECT_NOT_FOUND');
  });

  it('rejects invalid input, traversal projectId, and unknown projectId', async () => {
    const app = createApp({ complianceWorkspaceStore: store });

    const invalidCreate = await request(app)
      .post('/api/v1/compliance/projects')
      .send({ projectName: 'A' });
    assert.strictEqual(invalidCreate.status, 400);
    assert.strictEqual(invalidCreate.body.error.code, 'INVALID_PROJECT_INPUT');

    const traversal = await request(app).get('/api/v1/compliance/projects/..%2F..%2Fetc');
    assert.strictEqual(traversal.status, 400);
    assert.strictEqual(traversal.body.error.code, 'INVALID_PROJECT_ID');

    const unknown = await request(app).get('/api/v1/compliance/projects/unknown-project-1234');
    assert.strictEqual(unknown.status, 404);
    assert.strictEqual(unknown.body.error.code, 'PROJECT_NOT_FOUND');
  });

  it('compares uploaded sample TDS and KTOC, persists report, and allows re-run without re-uploading', async () => {
    const app = createApp({ complianceWorkspaceStore: store });
    const created = await store.createProject({
      projectName: 'Presentation Demo Run',
      referenceNo: '6900946',
    });

    const compareRes = await request(app)
      .post(`/api/v1/compliance/projects/${created.projectId}/compare`)
      .attach('tdsFile', sampleTdsPath)
      .attach('ktocFile', sampleKtocPath);

    assert.strictEqual(compareRes.status, 200);
    assert.strictEqual(compareRes.body.success, true);
    const { project, report } = compareRes.body.data;
    assert.strictEqual(project.stage, 'COMPARED');
    assert.strictEqual(project.summary.totalElevators, 7);
    assert.strictEqual(report.elevators.length, 7);
    assert.strictEqual(project.files.tdsFile.originalName, 'sample_tds.xlsx');
    assert.strictEqual(project.files.ktocFile.originalName, 'sample_ktoc.pdf');

    // Fetching project returns saved report immediately
    const getRes = await request(app).get(`/api/v1/compliance/projects/${created.projectId}`);
    assert.strictEqual(getRes.status, 200);
    assert.strictEqual(getRes.body.data.project.stage, 'COMPARED');
    assert.strictEqual(getRes.body.data.report.elevators.length, 7);

    // Re-running compare without attaching files reuses persisted workspace documents
    const rerunRes = await request(app)
      .post(`/api/v1/compliance/projects/${created.projectId}/compare`);
    assert.strictEqual(rerunRes.status, 200);
    assert.strictEqual(rerunRes.body.data.report.elevators.length, 7);
  });

  it('rejects missing files on empty workspace and preserves valid workspace state on invalid magic bytes', async () => {
    const app = createApp({ complianceWorkspaceStore: store });

    const emptyProject = await store.createProject({ projectName: 'Empty Project' });
    const missingRes = await request(app)
      .post(`/api/v1/compliance/projects/${emptyProject.projectId}/compare`);
    assert.strictEqual(missingRes.status, 400);
    assert.strictEqual(missingRes.body.error.code, 'MISSING_FILES');

    // Seed a valid compared project
    const validProject = await store.createProject({ projectName: 'Valid Project' });
    const validCompare = await request(app)
      .post(`/api/v1/compliance/projects/${validProject.projectId}/compare`)
      .attach('tdsFile', sampleTdsPath)
      .attach('ktocFile', sampleKtocPath);
    assert.strictEqual(validCompare.status, 200);

    // Attempt to upload invalid PDF magic bytes
    const badPdfRes = await request(app)
      .post(`/api/v1/compliance/projects/${validProject.projectId}/compare`)
      .attach('ktocFile', Buffer.from('not-a-pdf-file'), 'bad.pdf');
    assert.strictEqual(badPdfRes.status, 400);
    assert.strictEqual(badPdfRes.body.error.code, 'INVALID_PDF_MAGIC_BYTES');

    // Attempt to upload invalid Excel magic bytes
    const badXlsxRes = await request(app)
      .post(`/api/v1/compliance/projects/${validProject.projectId}/compare`)
      .attach('tdsFile', Buffer.from('not-an-excel-file'), 'bad.xlsx');
    assert.strictEqual(badXlsxRes.status, 400);
    assert.strictEqual(badXlsxRes.body.error.code, 'INVALID_EXCEL_MAGIC_BYTES');

    // Original saved files and 7-elevator report remain intact
    const afterBadRes = await request(app).get(
      `/api/v1/compliance/projects/${validProject.projectId}`
    );
    assert.strictEqual(afterBadRes.status, 200);
    assert.strictEqual(afterBadRes.body.data.project.files.tdsFile.originalName, 'sample_tds.xlsx');
    assert.strictEqual(afterBadRes.body.data.project.files.ktocFile.originalName, 'sample_ktoc.pdf');
    assert.strictEqual(afterBadRes.body.data.report.elevators.length, 7);
  });
});
