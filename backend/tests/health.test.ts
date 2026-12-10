import { describe, it } from 'node:test';
import assert from 'node:assert';
import request from 'supertest';
import { createApp } from '../src/app.js';

describe('Health Check API', () => {
  const app = createApp();

  it('GET /api/v1/health returns 200 with service status', async () => {
    const res = await request(app).get('/api/v1/health');

    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.success, true);
    assert.deepStrictEqual(res.body.data, {
      status: 'UP',
      service: 'kone-compliance-checker',
    });
    assert.ok(res.headers['x-correlation-id'], 'Response should include x-correlation-id header');
  });

  it('preserves a valid incoming x-correlation-id header', async () => {
    const customCorrelationId = 'test-corr-id-12345';
    const res = await request(app)
      .get('/api/v1/health')
      .set('x-correlation-id', customCorrelationId);

    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers['x-correlation-id'], customCorrelationId);
  });

  it('allows configured CORS_ORIGIN and withholds Access-Control-Allow-Origin for unlisted origins', async () => {
    const allowedRes = await request(app)
      .get('/api/v1/health')
      .set('Origin', 'http://localhost:3030');

    assert.strictEqual(allowedRes.status, 200);
    assert.strictEqual(allowedRes.headers['access-control-allow-origin'], 'http://localhost:3030');

    const blockedRes = await request(app)
      .get('/api/v1/health')
      .set('Origin', 'https://untrusted.example');

    assert.strictEqual(blockedRes.status, 200);
    assert.strictEqual(blockedRes.headers['access-control-allow-origin'], undefined);

    const multiApp = createApp({ corsOrigin: 'http://localhost:3030,http://127.0.0.1:3030' });
    const secondAllowed = await request(multiApp)
      .get('/api/v1/health')
      .set('Origin', 'http://127.0.0.1:3030');
    assert.strictEqual(secondAllowed.headers['access-control-allow-origin'], 'http://127.0.0.1:3030');
  });
});
