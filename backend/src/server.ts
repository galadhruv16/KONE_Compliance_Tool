import { createApp } from './app.js';
import { logger } from './logging/logger.js';
import { resolveDefaultDwgWorkspacesDir } from './services/dwg/dwgWorkspace.store.js';
import { resolveDefaultProjectsDir } from './services/projects/unifiedProject.store.js';
import { terminateAllActiveWorkers } from './services/gads/pythonWorker.js';
import {
  cleanupOrphanedTempArtifacts,
  resolveDefaultWorkspacesDir,
} from './services/gads/workspace/filesystem.js';

const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 5050;
const HOST = process.env.HOST?.trim() || '127.0.0.1';
const parsedReqTimeout = process.env.REQUEST_TIMEOUT_MS
  ? parseInt(process.env.REQUEST_TIMEOUT_MS, 10)
  : 1_800_000;
const REQUEST_TIMEOUT_MS =
  Number.isFinite(parsedReqTimeout) && parsedReqTimeout > 0 ? parsedReqTimeout : 1_800_000;

const app = createApp();

const server = app.listen(PORT, HOST, () => {
  logger.info(`KONE Compliance API server running on http://${HOST}:${PORT}`, {
    host: HOST,
    port: PORT,
    serveFrontend: process.env.KONE_SERVE_FRONTEND === 'true',
  });

  // Best-effort cleanup of stale temp/backup artifacts left by previous crashes.
  Promise.all([
    cleanupOrphanedTempArtifacts(resolveDefaultWorkspacesDir()),
    cleanupOrphanedTempArtifacts(resolveDefaultDwgWorkspacesDir()),
    cleanupOrphanedTempArtifacts(resolveDefaultProjectsDir()),
  ])
    .then(([gadRemoved, dwgRemoved, projectsRemoved]) => {
      if (gadRemoved > 0 || dwgRemoved > 0 || projectsRemoved > 0) {
        logger.info('Cleaned orphaned temporary workspace artifacts on startup', {
          event: 'server.startup.temp_cleanup',
          gadRemoved,
          dwgRemoved,
          projectsRemoved,
        });
      }
    })
    .catch(() => undefined);
});
server.requestTimeout = REQUEST_TIMEOUT_MS;
server.headersTimeout = 65_000;
server.keepAliveTimeout = 65_000;
server.timeout = 0;

let shuttingDown = false;
let parentWatchdog: NodeJS.Timeout | null = null;

function handleGracefulShutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  if (parentWatchdog) {
    clearInterval(parentWatchdog);
    parentWatchdog = null;
  }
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

const rawParentPid = process.env.KONE_PARENT_PID;
const parentPid = rawParentPid ? parseInt(rawParentPid, 10) : NaN;
if (Number.isInteger(parentPid) && parentPid > 0) {
  parentWatchdog = setInterval(() => {
    try {
      process.kill(parentPid, 0);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ESRCH') {
        handleGracefulShutdown('PARENT_EXIT');
      }
    }
  }, 3000);
  parentWatchdog.unref();
}

process.on('SIGINT', () => handleGracefulShutdown('SIGINT'));
process.on('SIGTERM', () => handleGracefulShutdown('SIGTERM'));
