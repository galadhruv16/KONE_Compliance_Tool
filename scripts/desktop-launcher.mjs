import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..');
const BACKEND_DIR = path.join(APP_ROOT, 'app', 'backend');
const SERVER_ENTRY = path.join(BACKEND_DIR, 'dist', 'server.js');
const FRONTEND_DIST = path.join(APP_ROOT, 'app', 'frontend', 'dist');
const NODE_EXE = fs.existsSync(path.join(APP_ROOT, 'runtime', 'node.exe'))
  ? path.join(APP_ROOT, 'runtime', 'node.exe')
  : process.execPath;

function resolvePythonPath() {
  const candidates = [
    path.join(APP_ROOT, 'runtime', 'python', 'python.exe'),
    path.join(BACKEND_DIR, 'python', '.venv', 'Scripts', 'python.exe'),
    path.join(APP_ROOT, 'runtime', 'python', 'bin', 'python'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || '';
}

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

function isPortFree(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.once('listening', () => {
      server.close(() => resolve(true));
    });
    server.listen(port, host);
  });
}

async function pickFreePort(start = 5050, end = 5099) {
  for (let port = start; port <= end; port += 1) {
    if (await isPortFree(port)) return port;
  }
  throw new Error(`No free local port found between ${start} and ${end}.`);
}

function probeHealthJson(url, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        if (body.length < 16384) body += chunk;
      });
      res.on('end', () => {
        if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
          resolve(null);
          return;
        }
        try {
          const parsed = JSON.parse(body);
          resolve(parsed);
        } catch {
          resolve(null);
        }
      });
    });
    req.on('error', () => resolve(null));
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      resolve(null);
    });
  });
}

function waitForHealth(url, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = async () => {
      const json = await probeHealthJson(url, 2500);
      if (json?.success && json?.data?.status === 'UP') {
        resolve();
        return;
      }
      if (Date.now() >= deadline) {
        reject(new Error(`Timed out waiting for local server at ${url}`));
        return;
      }
      setTimeout(() => {
        void attempt();
      }, 350);
    };
    void attempt();
  });
}

function openBrowser(url) {
  if (process.platform === 'win32') {
    spawn('cmd.exe', ['/c', 'start', '', url], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    }).unref();
    return;
  }
  const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open';
  spawn(cmd, [url], { detached: true, stdio: 'ignore' }).unref();
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32' && child.pid) {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
      timeout: 5000,
    });
    return;
  }
  try {
    child.kill('SIGTERM');
  } catch {
    // Ignore
  }
}

function readLockFile(lockPath) {
  try {
    if (!fs.existsSync(lockPath)) return null;
    const raw = fs.readFileSync(lockPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      Number.isInteger(parsed.pid) &&
      parsed.pid > 0 &&
      Number.isInteger(parsed.port) &&
      parsed.port > 0
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function writeLockAtomic(lockPath, payload) {
  const tmpPath = `${lockPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
  fs.renameSync(tmpPath, lockPath);
}

function removeOwnLock(lockPath, ownerPid) {
  try {
    const existing = readLockFile(lockPath);
    if (!existing || existing.pid === ownerPid) {
      fs.rmSync(lockPath, { force: true });
    }
  } catch {
    // Ignore cleanup errors during shutdown
  }
}

function detectAutoCadConsole() {
  const envPath = process.env.DWG_AUTOCAD_CONSOLE_PATH?.trim();
  if (envPath && fs.existsSync(envPath)) return envPath;
  if (process.platform === 'win32') {
    const matches = [];
    for (const root of ['C:\\Program Files\\Autodesk', 'C:\\Program Files (x86)\\Autodesk']) {
      try {
        if (!fs.existsSync(root)) continue;
        for (const entry of fs.readdirSync(root)) {
          if (!/^AutoCAD/i.test(entry)) continue;
          const candidate = path.join(root, entry, 'accoreconsole.exe');
          if (fs.existsSync(candidate)) matches.push(candidate);
        }
      } catch {
        // Ignore inaccessible dirs
      }
    }
    if (matches.length > 0) {
      matches.sort((a, b) => {
        const ya = Number((/AutoCAD\s+(\d{4})/i.exec(a) || [])[1] || 0);
        const yb = Number((/AutoCAD\s+(\d{4})/i.exec(b) || [])[1] || 0);
        return yb - ya || b.localeCompare(a);
      });
      return matches[0];
    }
  }
  return '';
}

function detectProgeCadConverter() {
  const envPath = process.env.DWG_PROGECAD_CONVERTER_PATH?.trim();
  if (envPath && fs.existsSync(envPath)) return envPath;
  if (process.platform === 'win32') {
    const matches = [];
    for (const root of [
      'C:\\Program Files\\PSOFT',
      'C:\\Program Files\\progeSOFT',
      'C:\\Program Files\\ProgeCAD',
      'C:\\Program Files (x86)\\PSOFT',
      'C:\\Program Files (x86)\\progeSOFT',
      'C:\\Program Files (x86)\\ProgeCAD',
    ]) {
      try {
        if (!fs.existsSync(root)) continue;
        for (const entry of fs.readdirSync(root)) {
          if (!/^progeCAD/i.test(entry)) continue;
          for (const sub of [
            path.join(root, entry, 'BimConverter', 'OdCopyEx.exe'),
            path.join(root, entry, 'OdCopyEx.exe'),
          ]) {
            if (fs.existsSync(sub)) matches.push(sub);
          }
        }
      } catch {
        // Ignore inaccessible dirs
      }
    }
    if (matches.length > 0) {
      matches.sort((a, b) => {
        const ya = Number((/progeCAD\s+(\d{4})/i.exec(a) || [])[1] || 0);
        const yb = Number((/progeCAD\s+(\d{4})/i.exec(b) || [])[1] || 0);
        return yb - ya || b.localeCompare(a);
      });
      return matches[0];
    }
  }
  return '';
}

function detectOdaConverter(bundledOda) {
  if (fs.existsSync(bundledOda)) return bundledOda;
  const envPath = process.env.DWG_ODA_CONVERTER_PATH?.trim();
  if (envPath && fs.existsSync(envPath)) return envPath;
  if (process.platform === 'win32') {
    for (const root of ['C:\\Program Files\\ODA', 'C:\\Program Files (x86)\\ODA']) {
      try {
        if (!fs.existsSync(root)) continue;
        for (const entry of fs.readdirSync(root)) {
          const candidate = path.join(root, entry, 'ODAFileConverter.exe');
          if (fs.existsSync(candidate)) return candidate;
        }
      } catch {
        // Ignore
      }
    }
  }
  return '';
}

function hasVcRuntime() {
  if (process.platform !== 'win32') return true;
  const candidates = [
    path.join(APP_ROOT, 'runtime', 'python', 'vcruntime140_1.dll'),
    path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'vcruntime140_1.dll'),
  ];
  return candidates.some((p) => fs.existsSync(p));
}

async function main() {
  if (!fs.existsSync(SERVER_ENTRY)) {
    throw new Error(`Missing backend entrypoint: ${SERVER_ENTRY}`);
  }

  const appDataDir = resolveAppDataDir();
  const logsDir = path.join(appDataDir, 'logs');
  const logFilePath = path.join(logsDir, 'app.log');
  const lockPath = path.join(appDataDir, 'server.lock');

  fs.mkdirSync(path.join(appDataDir, 'workspaces'), { recursive: true });
  fs.mkdirSync(path.join(appDataDir, 'dwg_workspaces'), { recursive: true });
  fs.mkdirSync(path.join(appDataDir, 'projects'), { recursive: true });
  fs.mkdirSync(logsDir, { recursive: true });

  // Single-instance check with atomic O_EXCL lock acquisition to avoid TOCTOU races.
  let lockAcquired = false;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      try {
        fs.writeFileSync(
          fd,
          JSON.stringify({ pid: process.pid, serverPid: null, port: null, startedAt: new Date().toISOString() }, null, 2),
          'utf8'
        );
      } finally {
        fs.closeSync(fd);
      }
      lockAcquired = true;
      break;
    } catch (err) {
      if (err && err.code !== 'EEXIST') throw err;
      const existingLock = readLockFile(lockPath);
      if (existingLock && existingLock.port) {
        const existingUrl = `http://127.0.0.1:${existingLock.port}`;
        const health = await probeHealthJson(`${existingUrl}/api/v1/health`, 1500);
        if (
          health?.success &&
          health?.data?.status === 'UP' &&
          health?.data?.service === 'kone-compliance-checker'
        ) {
          console.log('==============================================================');
          console.log('  KONE Compliance Tool is already running.');
          console.log(`  Opening browser to ${existingUrl}`);
          console.log('==============================================================');
          if (!process.argv.includes('--no-browser')) {
            openBrowser(existingUrl);
          }
          return;
        }
      }
      fs.rmSync(lockPath, { force: true });
    }
  }
  if (!lockAcquired) {
    throw new Error('Could not acquire single-instance lock file. Close other instances and retry.');
  }

  if (!hasVcRuntime()) {
    console.warn(
      '[warning] vcruntime140_1.dll was not detected. If OCR fails to start, install Microsoft Visual C++ 2015-2022 Redistributable (x64).'
    );
  }

  const port = await pickFreePort(5050, 5099);
  const pythonPath = resolvePythonPath();
  const bundledOda = path.join(APP_ROOT, 'runtime', 'oda', 'ODAFileConverter.exe');
  const odaPath = detectOdaConverter(bundledOda);
  const acadPath = detectAutoCadConsole();
  const progecadPath = detectProgeCadConverter();
  const dwgConvertLabel = odaPath
    ? 'ODA File Converter'
    : acadPath
      ? 'AutoCAD (accoreconsole)'
      : progecadPath
        ? 'progeCAD (OdCopyEx)'
        : '.dxf only (no AutoCAD/progeCAD/ODA found)';

  const env = {
    ...process.env,
    HOST: '127.0.0.1',
    PORT: String(port),
    NODE_ENV: 'production',
    KONE_SERVE_FRONTEND: 'true',
    KONE_APP_DATA_DIR: appDataDir,
    KONE_LOG_DIR: logsDir,
    KONE_PARENT_PID: String(process.pid),
    REQUEST_TIMEOUT_MS: '1800000',
    OFFLINE_STRICT: 'true',
    CORS_ORIGIN: `http://127.0.0.1:${port},http://localhost:${port}`,
    ...(pythonPath ? { GAD_PYTHON_PATH: pythonPath } : {}),
    ...(fs.existsSync(bundledOda) ? { DWG_ODA_CONVERTER_PATH: bundledOda } : {}),
  };

  console.log('==============================================================');
  console.log('  KONE Compliance Tool — Offline Desktop Edition');
  console.log(`  Data Folder : ${appDataDir}`);
  console.log(`  Log File    : ${logFilePath}`);
  console.log(`  Python OCR  : ${pythonPath || 'NOT FOUND (check install)'}`);
  console.log(`  DWG Convert : ${dwgConvertLabel}`);
  console.log(`  UI Assets   : ${fs.existsSync(FRONTEND_DIST) ? 'Bundled' : 'Missing'}`);
  console.log('==============================================================');

  const serverChild = spawn(NODE_EXE, [SERVER_ENTRY], {
    cwd: BACKEND_DIR,
    env,
    stdio: 'inherit',
    windowsHide: true,
  });

  writeLockAtomic(lockPath, {
    pid: process.pid,
    serverPid: serverChild.pid ?? null,
    port,
    startedAt: new Date().toISOString(),
  });

  let shuttingDown = false;
  const shutdown = (code = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    killTree(serverChild);
    removeOwnLock(lockPath, process.pid);
    process.exit(code);
  };

  process.on('SIGINT', () => shutdown(0));
  process.on('SIGTERM', () => shutdown(0));
  process.on('exit', () => {
    removeOwnLock(lockPath, process.pid);
  });
  serverChild.on('exit', (code) => {
    if (!shuttingDown) shutdown(code ?? 0);
  });

  const appUrl = `http://127.0.0.1:${port}`;
  try {
    await waitForHealth(`${appUrl}/api/v1/health`, 45000);
  } catch (err) {
    killTree(serverChild);
    removeOwnLock(lockPath, process.pid);
    throw err;
  }
  console.log(`\nApp is READY at ${appUrl}`);
  console.log('Keep this window open while using the app. Press Ctrl+C to stop.\n');

  if (!process.argv.includes('--no-browser')) {
    openBrowser(appUrl);
  }
}

main().catch((err) => {
  console.error('[launcher error]', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
