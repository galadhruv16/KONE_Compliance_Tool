import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { logger } from '../../logging/logger.js';

const PROGRESS_PREFIX = '__PROGRESS__';
const MAX_STDOUT_BYTES = 100 * 1024 * 1024;
const MAX_STDERR_TAIL_CHARS = 4096;

const parsedMaxWorkers = process.env.GAD_MAX_CONCURRENT_WORKERS
  ? parseInt(process.env.GAD_MAX_CONCURRENT_WORKERS, 10)
  : 2;
const MAX_CONCURRENT_WORKERS =
  Number.isFinite(parsedMaxWorkers) && parsedMaxWorkers >= 1 ? parsedMaxWorkers : 2;

let activeWorkerCount = 0;
const workerWaitQueue: Array<() => void> = [];
const activeChildPids = new Set<number>();

async function acquireWorkerSlot(): Promise<() => void> {
  if (activeWorkerCount < MAX_CONCURRENT_WORKERS) {
    activeWorkerCount += 1;
  } else {
    await new Promise<void>((resolve) => {
      workerWaitQueue.push(resolve);
    });
    activeWorkerCount += 1;
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeWorkerCount = Math.max(0, activeWorkerCount - 1);
    const next = workerWaitQueue.shift();
    if (next) next();
  };
}

function killProcessTree(pid: number): void {
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
        timeout: 5000,
      });
    } catch {
      // Best-effort cleanup
    }
    return;
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // Ignore if already exited
  }
}

export function terminateAllActiveWorkers(): void {
  for (const pid of Array.from(activeChildPids)) {
    killProcessTree(pid);
    activeChildPids.delete(pid);
  }
}

export interface PythonWorkerProgressEvent {
  phase: string;
  current: number;
  total: number;
  message: string;
  pageNumber?: number;
  sheetCode?: string;
}

export function sanitizeWorkerText(raw: string): string {
  // Balanced single-level parenthesized segment (e.g. "(x86)") or normal non-delimiter token.
  // Excludes spaces, slashes, quotes, and prose delimiters ()[]{},; so trailing "(page 1/5)"
  // or dates like "2026/12/21" are never swallowed into <path>.
  const winSegWord = '(?:[^\\s\\\\/:*?"<>|\'()[\\]{},;]+|\\([^\\s\\\\/:*?"<>|\'()[\\]{},;]+\\))+';
  const winDirSeg = `${winSegWord}(?: ${winSegWord})*`;
  const winFileTok = '[^\\s\\\\/:*?"<>|\'()[\\]{},;]+';
  // Allow space-separated filenames only when ending in a short file extension (plus optional :line).
  const winSpacedFile = `${winFileTok}(?: (?!and\\b|or\\b)${winFileTok})*\\.[A-Za-z0-9]{1,6}(?::\\d+)*`;
  const winPlainFile = '[^\\\\/\\s"\'|()[\\]{},;]+';
  const uncSpacedFile = `${winFileTok}(?: (?!and\\b|or\\b)${winFileTok})*\\.[A-Za-z0-9]{1,8}(?::\\d+)*`;

  const uncPathRe = new RegExp(
    `\\\\\\\\[^\\s"'|<>\\\\]+\\\\(?:${winDirSeg}\\\\)*(?:${uncSpacedFile}|[^\\\\/\\s"'|()[\\]{},;]+)?|\\\\\\\\[^\\s"'|<>\\\\]+\\\\[^\\s"'|<>]+|\\\\\\\\[^\\s"'|<>]+`,
    'g'
  );
  const drivePathRe = new RegExp(
    `[A-Za-z]:([\\\\/])(?:(?:${winDirSeg}\\1)+(?:${winSpacedFile}|${winPlainFile})?|${winSpacedFile}|${winPlainFile})`,
    'g'
  );

  return raw
    // Windows UNC paths (\\server\share\...\file.ext) and bare UNC prefixes (\\server).
    .replace(uncPathRe, '<path>')
    // Windows drive paths with optional spaces and balanced parenthesized segments like (x86).
    .replace(drivePathRe, '<path>')
    .replace(/\/(?:Users|home|tmp|var|opt|app|workspace)[^\s"'|]+/g, '<path>')
    .trim();
}

export class PythonWorkerError extends Error {
  readonly code: string;
  readonly httpStatus: number;

  constructor(code: string, message: string, httpStatus = 500) {
    super(message);
    this.name = 'PythonWorkerError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export async function resolvePythonExecutable(): Promise<string> {
  if (process.env.GAD_PYTHON_PATH) {
    return process.env.GAD_PYTHON_PATH;
  }

  const backendRoot = path.resolve(__dirname, '../../../');
  const windowsVenvPython = path.join(backendRoot, 'python', '.venv', 'Scripts', 'python.exe');
  const posixVenvPython = path.join(backendRoot, 'python', '.venv', 'bin', 'python');

  for (const candidate of [windowsVenvPython, posixVenvPython]) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // Try next candidate
    }
  }

  throw new PythonWorkerError(
    'PDF_WORKER_UNAVAILABLE',
    'Local Python worker environment (backend/python/.venv) is not available.',
    503
  );
}

export async function runPythonWorkerJson<T extends { ok: boolean; code?: string; message?: string }>(
  scriptPath: string,
  args: string[],
  timeoutMs = 120_000,
  onProgress?: (event: PythonWorkerProgressEvent) => void,
  idleTimeoutMs?: number,
  options?: { acceptJsonOnNonZeroExit?: boolean }
): Promise<T> {
  const pythonExe = await resolvePythonExecutable();
  const acceptJsonOnNonZeroExit = options?.acceptJsonOnNonZeroExit === true;

  try {
    await fs.access(scriptPath);
  } catch {
    throw new PythonWorkerError(
      'PDF_WORKER_SCRIPT_MISSING',
      `Worker script missing: ${path.basename(scriptPath)}`,
      503
    );
  }

  const scriptName = path.basename(scriptPath);
  const releaseSlot = await acquireWorkerSlot();
  let stdout: string;
  try {
    stdout = await new Promise<string>((resolve, reject) => {
      const childEnv: NodeJS.ProcessEnv = {
        ...process.env,
        PYTHONUNBUFFERED: '1',
        PYTHONNOUSERSITE: '1',
        PYTHONUTF8: '1',
      };
      delete childEnv.PYTHONPATH;
      delete childEnv.PYTHONHOME;

      const child = spawn(pythonExe, ['-E', '-s', scriptPath, ...args], {
        windowsHide: true,
        env: childEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      if (child.pid) {
        activeChildPids.add(child.pid);
      }

    const stdoutChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrLineBuffer = '';
    let stderrErrorTail = '';
    let settled = false;
    let timedOut = false;
    let idleTimedOut = false;
    let tooLarge = false;
    let sigkillTimer: NodeJS.Timeout | null = null;
    let idleHandle: NodeJS.Timeout | null = null;
    const useIdleTimeout =
      typeof idleTimeoutMs === 'number' && Number.isFinite(idleTimeoutMs) && idleTimeoutMs > 0;

    const cleanupTimers = () => {
      clearTimeout(timeoutHandle);
      if (idleHandle) {
        clearTimeout(idleHandle);
        idleHandle = null;
      }
      if (sigkillTimer) {
        clearTimeout(sigkillTimer);
        sigkillTimer = null;
      }
    };

    const terminateChild = () => {
      if (process.platform === 'win32' && child.pid) {
        killProcessTree(child.pid);
        return;
      }
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore if already exited
      }
      if (!sigkillTimer) {
        sigkillTimer = setTimeout(() => {
          try {
            if (child.exitCode === null && child.signalCode === null) {
              child.kill('SIGKILL');
            }
          } catch {
            // Ignore if already exited
          }
        }, 1500);
        sigkillTimer.unref();
      }
    };

    const resetIdleTimer = () => {
      if (!useIdleTimeout || settled || timedOut || tooLarge) return;
      if (idleHandle) {
        clearTimeout(idleHandle);
      }
      idleHandle = setTimeout(() => {
        if (settled) return;
        idleTimedOut = true;
        timedOut = true;
        terminateChild();
      }, idleTimeoutMs);
    };

    const fail = (err: PythonWorkerError) => {
      if (settled) return;
      settled = true;
      cleanupTimers();
      reject(err);
    };

    const appendStderrError = (line: string) => {
      if (!line) return;
      stderrErrorTail = (stderrErrorTail ? `${stderrErrorTail}\n${line}` : line).slice(
        -MAX_STDERR_TAIL_CHARS
      );
    };

    const processStderrLine = (rawLine: string) => {
      const line = rawLine.trim();
      if (!line) return;
      if (line.startsWith(PROGRESS_PREFIX)) {
        const jsonPart = line.slice(PROGRESS_PREFIX.length);
        try {
          const parsed = JSON.parse(jsonPart) as PythonWorkerProgressEvent;
          if (
            parsed &&
            typeof parsed.phase === 'string' &&
            typeof parsed.message === 'string' &&
            typeof parsed.current === 'number' &&
            Number.isFinite(parsed.current) &&
            typeof parsed.total === 'number' &&
            Number.isFinite(parsed.total)
          ) {
            resetIdleTimer();
            onProgress?.(parsed);
          }
        } catch {
          // Silently ignore malformed progress lines; never leak into stderrErrorTail
        }
        return;
      }
      appendStderrError(line);
    };

    const timeoutHandle = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      terminateChild();
    }, timeoutMs);
    resetIdleTimer();

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > MAX_STDOUT_BYTES) {
        if (!tooLarge) {
          tooLarge = true;
          terminateChild();
        }
        return;
      }
      stdoutChunks.push(chunk);
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderrLineBuffer += chunk;
      const lines = stderrLineBuffer.split(/\r?\n/);
      stderrLineBuffer = lines.pop() ?? '';
      for (const line of lines) {
        processStderrLine(line);
      }
    });

    child.on('error', (spawnErr) => {
      logger.error('Failed to spawn Python worker', {
        event: 'gad.python_worker.spawn_error',
        script: scriptName,
        reason: sanitizeWorkerText(spawnErr.message),
      });
      fail(
        new PythonWorkerError(
          'PDF_WORKER_EXECUTION_FAILED',
          `Local Python worker (${scriptName}) failed to start.`,
          500
        )
      );
    });

    child.on('close', (code, signal) => {
      if (child.pid) {
        activeChildPids.delete(child.pid);
      }
      if (stderrLineBuffer) {
        processStderrLine(stderrLineBuffer);
        stderrLineBuffer = '';
      }
      cleanupTimers();

      if (tooLarge) {
        fail(
          new PythonWorkerError(
            'PDF_WORKER_OUTPUT_TOO_LARGE',
            `Local Python worker (${scriptName}) output exceeded 100 MB limit.`,
            500
          )
        );
        return;
      }

      if (timedOut) {
        logger.error('Python worker execution timed out', {
          event: 'gad.python_worker.failed',
          script: scriptName,
          isTimeout: true,
          idleTimeout: idleTimedOut,
          signal: signal ?? null,
          stderrTail: sanitizeWorkerText(stderrErrorTail.slice(-300)),
        });
        const timeoutMessage =
          idleTimedOut && useIdleTimeout
            ? `Local Python worker (${scriptName}) timed out after ${Math.round(idleTimeoutMs / 1000)}s without progress.`
            : `Local Python worker (${scriptName}) timed out after ${Math.round(timeoutMs / 1000)}s.`;
        fail(new PythonWorkerError('PDF_WORKER_TIMEOUT', timeoutMessage, 504));
        return;
      }

      if (code !== 0 || signal) {
        if (code !== 0 && !signal && acceptJsonOnNonZeroExit) {
          const rawOut = Buffer.concat(stdoutChunks).toString('utf8').trim();
          try {
            const parsed = JSON.parse(rawOut) as unknown;
            if (
              parsed !== null &&
              typeof parsed === 'object' &&
              !Array.isArray(parsed) &&
              (parsed as { ok?: unknown }).ok === false &&
              typeof (parsed as { code?: unknown }).code === 'string' &&
              (parsed as { code: string }).code.trim().length > 0
            ) {
              if (settled) return;
              settled = true;
              resolve(rawOut);
              return;
            }
          } catch {
            // Malformed output falls through to the generic worker failure below.
          }
        }
        logger.error('Python worker execution failed', {
          event: 'gad.python_worker.failed',
          script: scriptName,
          isTimeout: false,
          exitCode: code,
          signal: signal ?? null,
          stderrTail: sanitizeWorkerText(stderrErrorTail.slice(-300)),
        });
        fail(
          new PythonWorkerError(
            'PDF_WORKER_EXECUTION_FAILED',
            `Local Python worker (${scriptName}) failed to complete.`,
            500
          )
        );
        return;
      }

      if (settled) return;
      settled = true;
      resolve(Buffer.concat(stdoutChunks).toString('utf8'));
    });
  });
  } finally {
    releaseSlot();
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    throw new PythonWorkerError(
      'PDF_WORKER_INVALID_OUTPUT',
      'Local Python worker returned malformed JSON output.',
      500
    );
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new PythonWorkerError(
      'PDF_WORKER_INVALID_OUTPUT',
      'Local Python worker returned malformed JSON output.',
      500
    );
  }

  return parsed as T;
}
