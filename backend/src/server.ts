import { createApp } from './app.js';
import { logger } from './logging/logger.js';
import { terminateAllActiveWorkers } from './services/gads/pythonWorker.js';

const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 5050;
const HOST = process.env.HOST?.trim() || '127.0.0.1';
const parsedReqTimeout = process.env.REQUEST_TIMEOUT_MS
  ? parseInt(process.env.REQUEST_TIMEOUT_MS, 10)
  : 600_000;
const REQUEST_TIMEOUT_MS =
  Number.isFinite(parsedReqTimeout) && parsedReqTimeout > 0 ? parsedReqTimeout : 600_000;

const app = createApp();

const server = app.listen(PORT, HOST, () => {
  logger.info(`KONE Compliance API server running on http://${HOST}:${PORT}`, {
    host: HOST,
    port: PORT,
    serveFrontend: process.env.KONE_SERVE_FRONTEND === 'true',
  });
});
server.requestTimeout = REQUEST_TIMEOUT_MS;
server.headersTimeout = 65_000;
server.keepAliveTimeout = 65_000;
server.timeout = 0;

let shuttingDown = false;
function handleGracefulShutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`Received ${signal}, shutting down cleanly...`, { signal });
  terminateAllActiveWorkers();
  server.close(() => {
    process.exit(0);
  });
  const forceTimer = setTimeout(() => {
    process.exit(0);
  }, 5000);
  forceTimer.unref();
}

process.on('SIGINT', () => handleGracefulShutdown('SIGINT'));
process.on('SIGTERM', () => handleGracefulShutdown('SIGTERM'));
