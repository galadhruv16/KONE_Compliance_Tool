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

function waitForHealth(url, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const req = http.get(url, (res) => {
        res.resume();
        if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
          resolve();
          return;
        }
        if (Date.now() >= deadline) {
          reject(new Error(`Server responded with HTTP ${res.statusCode} at ${url}`));
          return;
        }
        setTimeout(attempt, 350);
      });
      req.on('error', () => {
        if (Date.now() >= deadline) {
          reject(new Error(`Timed out waiting for local server at ${url}`));
          return;
        }
        setTimeout(attempt, 350);
      });
      req.setTimeout(2500, () => req.destroy());
    };
    attempt();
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

async function main() {
  if (!fs.existsSync(SERVER_ENTRY)) {
    throw new Error(`Missing backend entrypoint: ${SERVER_ENTRY}`);
  }
  const port = await pickFreePort(5050, 5099);
  const appDataDir = resolveAppDataDir();
  fs.mkdirSync(path.join(appDataDir, 'workspaces'), { recursive: true });
  fs.mkdirSync(path.join(appDataDir, 'dwg_workspaces'), { recursive: true });

  const pythonPath = resolvePythonPath();
  const bundledOda = path.join(APP_ROOT, 'runtime', 'oda', 'ODAFileConverter.exe');

  const env = {
    ...process.env,
    HOST: '127.0.0.1',
    PORT: String(port),
    NODE_ENV: 'production',
    KONE_SERVE_FRONTEND: 'true',
    KONE_APP_DATA_DIR: appDataDir,
    OFFLINE_STRICT: 'true',
    ...(pythonPath ? { GAD_PYTHON_PATH: pythonPath } : {}),
    ...(fs.existsSync(bundledOda) ? { DWG_ODA_CONVERTER_PATH: bundledOda } : {}),
  };

  console.log('==============================================================');
  console.log('  KONE Compliance Tool — Offline Desktop Edition');
  console.log(`  Data Folder : ${appDataDir}`);
  console.log(`  Python OCR  : ${pythonPath || 'NOT FOUND (check install)'}`);
  console.log(`  UI Assets   : ${fs.existsSync(FRONTEND_DIST) ? 'Bundled' : 'Missing'}`);
  console.log('==============================================================');

  const serverChild = spawn(NODE_EXE, [SERVER_ENTRY], {
    cwd: BACKEND_DIR,
    env,
    stdio: 'inherit',
    windowsHide: true,
  });

  let shuttingDown = false;
  const shutdown = (code = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    killTree(serverChild);
    process.exit(code);
  };

  process.on('SIGINT', () => shutdown(0));
  process.on('SIGTERM', () => shutdown(0));
  serverChild.on('exit', (code) => {
    if (!shuttingDown) shutdown(code ?? 0);
  });

  const appUrl = `http://127.0.0.1:${port}`;
  await waitForHealth(`${appUrl}/api/v1/health`, 45000);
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
