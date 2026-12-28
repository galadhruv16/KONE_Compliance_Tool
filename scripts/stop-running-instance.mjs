import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function resolveAppDataDir() {
  if (process.env.KONE_APP_DATA_DIR?.trim()) {
    return path.resolve(process.env.KONE_APP_DATA_DIR);
  }
  const base =
    process.platform === 'win32'
      ? process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
      : path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'KONE_Compliance_Tool_Data');
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const lockPath = path.join(resolveAppDataDir(), 'server.lock');
  if (!fs.existsSync(lockPath)) return;

  let lock = null;
  try {
    lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  } catch {
    fs.rmSync(lockPath, { force: true });
    return;
  }

  const pids = new Set();
  if (Number.isInteger(lock?.pid) && lock.pid > 0) pids.add(lock.pid);
  if (Number.isInteger(lock?.serverPid) && lock.serverPid > 0) pids.add(lock.serverPid);

  for (const pid of pids) {
    if (!isPidAlive(pid)) continue;
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
        timeout: 5000,
      });
    } else {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        // Already exited
      }
    }
  }

  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const anyAlive = Array.from(pids).some((pid) => isPidAlive(pid));
    if (!anyAlive) break;
    await sleep(200);
  }

  fs.rmSync(lockPath, { force: true });
}

main().catch(() => {
  // Best-effort shutdown helper for upgrades
});
