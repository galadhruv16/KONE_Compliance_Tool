import { describe, it } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { MulterError } from 'multer';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import { createMulterUploadErrorHandler } from '../src/middleware/uploadErrorHandler.js';

describe('Health Check API', () => {
  const app = createApp();

  it('GET /api/v1/health returns 200 with service status', async () => {
    const res = await request(app).get('/api/v1/health');

    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.success, true);
    assert.strictEqual(res.body.data.status, 'UP');
    assert.strictEqual(res.body.data.service, 'kone-compliance-checker');
    assert.strictEqual(typeof res.body.data.version, 'string');
    assert.strictEqual(typeof res.body.data.rulePackVersion, 'string');
    assert.strictEqual(typeof res.body.data.checks?.pythonReady, 'boolean');
    assert.strictEqual(typeof res.body.data.checks?.rapidOcrReady, 'boolean');
    assert.strictEqual(typeof res.body.data.checks?.odaReady, 'boolean');
    assert.strictEqual(typeof res.body.data.checks?.autocadReady, 'boolean');
    assert.strictEqual(typeof res.body.data.checks?.progecadReady, 'boolean');
    assert.strictEqual(typeof res.body.data.checks?.dwgConverterReady, 'boolean');
    assert.ok(['oda', 'autocad', 'progecad', 'none'].includes(res.body.data.checks?.dwgConverterBackend));
    assert.strictEqual(typeof res.body.data.checks?.diskOk, 'boolean');
    assert.strictEqual(res.headers['x-content-type-options'], 'nosniff');
    assert.strictEqual(res.headers['x-frame-options'], 'DENY');
    assert.strictEqual(res.headers['referrer-policy'], 'no-referrer');
    assert.ok(res.headers['x-correlation-id'], 'Response should include x-correlation-id header');
  });

  it('GET /api/v1/diagnostics returns safe metadata, checks, and recentLogs', async () => {
    const res = await request(app).get('/api/v1/diagnostics');
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.success, true);
    assert.strictEqual(typeof res.body.data.appVersion, 'string');
    assert.strictEqual(typeof res.body.data.rulePackVersion, 'string');
    assert.strictEqual(typeof res.body.data.offlineStrict, 'boolean');
    assert.ok(Array.isArray(res.body.data.recentLogs));
    assert.ok(Array.isArray(res.body.data.issues));
  });

  it('blocks non-loopback Host headers and cross-origin mutating requests', async () => {
    const badHostRes = await request(app)
      .get('/api/v1/health')
      .set('Host', 'evil.example:5050');
    assert.strictEqual(badHostRes.status, 403);
    assert.strictEqual(badHostRes.body.error.code, 'FORBIDDEN_HOST');

    const badOriginRes = await request(app)
      .post('/api/v1/gads/projects')
      .set('Origin', 'https://evil.example')
      .send({ projectName: 'Blocked CSRF Test' });
    assert.strictEqual(badOriginRes.status, 403);
    assert.strictEqual(badOriginRes.body.error.code, 'FORBIDDEN_ORIGIN');

    const okOriginRes = await request(app)
      .post('/api/v1/gads/projects')
      .set('Host', '127.0.0.1:5050')
      .set('Origin', 'http://127.0.0.1:5050')
      .send({});
    assert.notStrictEqual(okOriginRes.status, 403);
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

  it('errorHandler includes correlationId on 400 malformed JSON and redacts paths in 500 logs', async () => {
    const corrId = 'corr-malformed-json-1';
    const badJsonRes = await request(app)
      .post('/api/v1/health')
      .set('x-correlation-id', corrId)
      .set('Content-Type', 'application/json')
      .send('{"broken":');

    assert.strictEqual(badJsonRes.status, 400);
    assert.strictEqual(badJsonRes.body.error.code, 'INVALID_JSON');
    assert.strictEqual(badJsonRes.body.error.correlationId, corrId);

    const errApp = express();
    errApp.use((req, _res, next) => {
      req.correlationId = 'corr-boom-500';
      next();
    });
    errApp.get('/boom', () => {
      throw new Error(
        'Cannot read C:\\Program Files (x86)\\ODA\\secret.exe or \\\\fileserver\\kone\\G-1.dwg'
      );
    });
    errApp.use(errorHandler);

    const loggedLines: string[] = [];
    const origConsoleError = console.error;
    console.error = (...args: unknown[]) => {
      loggedLines.push(args.map(String).join(' '));
    };
    try {
      const boomRes = await request(errApp).get('/boom');
      assert.strictEqual(boomRes.status, 500);
      assert.strictEqual(boomRes.body.error.code, 'INTERNAL_SERVER_ERROR');
      assert.strictEqual(boomRes.body.error.correlationId, 'corr-boom-500');
      assert.ok(loggedLines.length >= 1, 'Expected unhandled error to be logged');
      const parsedLog = JSON.parse(loggedLines[0]!) as {
        errorName?: string;
        error?: string;
        correlationId?: string;
      };
      assert.strictEqual(parsedLog.correlationId, 'corr-boom-500');
      assert.strictEqual(parsedLog.errorName, 'Error');
      assert.ok(parsedLog.error && !parsedLog.error.includes('Program Files'), 'Expected drive path redacted');
      assert.ok(parsedLog.error && !parsedLog.error.includes('fileserver'), 'Expected UNC path redacted');
      assert.ok(parsedLog.error && parsedLog.error.includes('<path>'));
    } finally {
      console.error = origConsoleError;
    }
  });

  it('uploadErrorHandler includes correlationId on 413 and 400 Multer errors', async () => {
    const uploadApp = express();
    uploadApp.use((req, _res, next) => {
      req.correlationId = 'corr-upload-err';
      next();
    });
    uploadApp.post('/too-big', (_req, _res, next) => {
      next(new MulterError('LIMIT_FILE_SIZE'));
    });
    uploadApp.post('/bad-field', (_req, _res, next) => {
      next(new MulterError('LIMIT_UNEXPECTED_FILE', 'extra'));
    });
    uploadApp.use(createMulterUploadErrorHandler(50));

    const tooBigRes = await request(uploadApp).post('/too-big');
    assert.strictEqual(tooBigRes.status, 413);
    assert.strictEqual(tooBigRes.body.error.code, 'FILE_TOO_LARGE');
    assert.strictEqual(tooBigRes.body.error.correlationId, 'corr-upload-err');

    const badFieldRes = await request(uploadApp).post('/bad-field');
    assert.strictEqual(badFieldRes.status, 400);
    assert.strictEqual(badFieldRes.body.error.code, 'INVALID_UPLOAD_FIELDS');
    assert.strictEqual(badFieldRes.body.error.correlationId, 'corr-upload-err');
  });

  it('uploadErrorHandler removes already-written Multer temp files on MulterError', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-multer-clean-'));
    const tempFile = path.join(tmpDir, 'orphan.pdf');
    await fs.writeFile(tempFile, '%PDF-1.4 test');
    try {
      const cleanupApp = express();
      cleanupApp.use((req, _res, next) => {
        req.correlationId = 'corr-multer-clean';
        next();
      });
      cleanupApp.post('/upload-fail', (req, _res, next) => {
        (req as express.Request).files = {
          slPdf: [{ path: tempFile } as Express.Multer.File],
        };
        next(new MulterError('LIMIT_FILE_SIZE'));
      });
      cleanupApp.use(createMulterUploadErrorHandler(100));

      const res = await request(cleanupApp).post('/upload-fail');
      assert.strictEqual(res.status, 413);
      await new Promise((resolve) => setTimeout(resolve, 50));
      const exists = await fs
        .access(tempFile)
        .then(() => true)
        .catch(() => false);
      assert.strictEqual(exists, false, 'Expected Multer temp file to be deleted on error');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
