import fs from 'node:fs';
import path from 'node:path';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_PRIORITIES: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

const MAX_RECENT_LOGS = 200;
const MAX_LOG_FILE_BYTES = 5 * 1024 * 1024;
const MAX_ROTATED_FILES = 5;

const rawLevel = (process.env.LOG_LEVEL ?? 'info').toLowerCase() as LogLevel;
const currentLevel: LogLevel = rawLevel in LEVEL_PRIORITIES ? rawLevel : 'info';

const recentLogs: Array<Record<string, unknown>> = [];

function resolveLogDir(): string | null {
  const explicit = process.env.KONE_LOG_DIR?.trim();
  if (explicit) return path.resolve(explicit);
  const appData = process.env.KONE_APP_DATA_DIR?.trim();
  if (appData) return path.resolve(appData, 'logs');
  return null;
}

export function getLogFilePath(): string | null {
  const dir = resolveLogDir();
  return dir ? path.join(dir, 'app.log') : null;
}

function rotateLogFileIfNeeded(logPath: string): void {
  let size = 0;
  try {
    size = fs.statSync(logPath).size;
  } catch {
    return;
  }
  if (size < MAX_LOG_FILE_BYTES) return;

  for (let i = MAX_ROTATED_FILES; i >= 1; i -= 1) {
    const src = i === 1 ? logPath : `${logPath}.${i - 1}`;
    const dest = `${logPath}.${i}`;
    try {
      if (!fs.existsSync(src)) continue;
      if (i === MAX_ROTATED_FILES && fs.existsSync(dest)) {
        fs.unlinkSync(dest);
      }
      fs.renameSync(src, dest);
    } catch {
      // Never let log rotation crash the server
    }
  }
}

function appendToLogFile(line: string): void {
  const logPath = getLogFilePath();
  if (!logPath) return;
  try {
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    rotateLogFileIfNeeded(logPath);
    fs.appendFileSync(logPath, `${line}\n`, 'utf8');
  } catch {
    // Logging to disk is best-effort and must never break request handling
  }
}

export function getRecentLogs(limit = 100): Array<Record<string, unknown>> {
  const safeLimit = Math.max(1, Math.min(MAX_RECENT_LOGS, Math.floor(limit)));
  return recentLogs.slice(-safeLimit);
}

function log(level: LogLevel, message: string, meta?: Record<string, unknown>): void {
  if (LEVEL_PRIORITIES[level] < LEVEL_PRIORITIES[currentLevel]) {
    return;
  }

  const logEntry: Record<string, unknown> = {
    timestamp: new Date().toISOString(),
    level,
    message,
    ...meta,
  };

  recentLogs.push(logEntry);
  if (recentLogs.length > MAX_RECENT_LOGS) {
    recentLogs.splice(0, recentLogs.length - MAX_RECENT_LOGS);
  }

  const output = JSON.stringify(logEntry);
  appendToLogFile(output);

  if (level === 'error') {
    console.error(output);
  } else if (level === 'warn') {
    console.warn(output);
  } else {
    console.log(output);
  }
}

export const logger = {
  debug: (message: string, meta?: Record<string, unknown>) => log('debug', message, meta),
  info: (message: string, meta?: Record<string, unknown>) => log('info', message, meta),
  warn: (message: string, meta?: Record<string, unknown>) => log('warn', message, meta),
  error: (message: string, meta?: Record<string, unknown>) => log('error', message, meta),
};
