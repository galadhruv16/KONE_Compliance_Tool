import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { GadWorkspaceStore } from '../src/services/gads/workspace.store.js';

describe('GAD Project Workspaces API (/api/v1/gads/projects)', () => {
  let tempRoot: string;
  let store: GadWorkspaceStore;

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
});
