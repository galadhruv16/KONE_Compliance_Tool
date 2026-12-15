import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { logger } from '../../logging/logger.js';

const execFileAsync = promisify(execFile);

function sanitizeWorkerText(raw: string): string {
  return raw
    .replace(/[A-Za-z]:\\[^\s"'|]+/g, '<path>')
    .replace(/\/(?:Users|home|tmp|var|opt|app)[^\s"'|]+/g, '<path>')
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
  timeoutMs = 120_000
): Promise<T> {
  const pythonExe = await resolvePythonExecutable();

  try {
    await fs.access(scriptPath);
  } catch {
    throw new PythonWorkerError(
      'PDF_WORKER_SCRIPT_MISSING',
      `Worker script missing: ${path.basename(scriptPath)}`,
      503
    );
  }

  let stdout = '';
  try {
    const result = await execFileAsync(pythonExe, [scriptPath, ...args], {
      timeout: timeoutMs,
      maxBuffer: 25 * 1024 * 1024,
      windowsHide: true,
    });
    stdout = result.stdout;
  } catch (err) {
    const execErr = err as { message?: string; killed?: boolean; signal?: string; stderr?: string };
    const isTimeout = Boolean(
      execErr?.killed && (execErr?.signal === 'SIGTERM' || !execErr?.signal)
    );
    const stderrTail = typeof execErr?.stderr === 'string' ? execErr.stderr.trim().slice(-300) : '';
    const scriptName = path.basename(scriptPath);
    logger.error('Python worker execution failed', {
      event: 'gad.python_worker.failed',
      script: scriptName,
      isTimeout,
      signal: execErr?.signal ?? null,
      stderrTail: sanitizeWorkerText(stderrTail),
    });
    const detail = isTimeout
      ? `Local Python worker (${scriptName}) timed out after ${Math.round(timeoutMs / 1000)}s.`
      : `Local Python worker (${scriptName}) failed to complete.`;
    throw new PythonWorkerError(
      isTimeout ? 'PDF_WORKER_TIMEOUT' : 'PDF_WORKER_EXECUTION_FAILED',
      detail,
      isTimeout ? 504 : 500
    );
  }

  let parsed: T;
  try {
    parsed = JSON.parse(stdout.trim()) as T;
  } catch {
    throw new PythonWorkerError(
      'PDF_WORKER_INVALID_OUTPUT',
      'Local Python worker returned malformed JSON output.',
      500
    );
  }

  return parsed;
}
