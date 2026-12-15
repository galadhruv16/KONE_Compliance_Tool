import { createApp } from './app.js';
import { logger } from './logging/logger.js';

const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 5050;
const parsedReqTimeout = process.env.REQUEST_TIMEOUT_MS
  ? parseInt(process.env.REQUEST_TIMEOUT_MS, 10)
  : 600_000;
const REQUEST_TIMEOUT_MS =
  Number.isFinite(parsedReqTimeout) && parsedReqTimeout > 0 ? parsedReqTimeout : 600_000;

const app = createApp();

const server = app.listen(PORT, () => {
  logger.info(`KONE Compliance API server running on port ${PORT}`, { port: PORT });
});
server.requestTimeout = REQUEST_TIMEOUT_MS;
server.headersTimeout = 65_000;
server.timeout = 0;
