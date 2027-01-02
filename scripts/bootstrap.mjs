import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const BACKEND_DIR = path.join(ROOT_DIR, 'backend');
const FRONTEND_DIR = path.join(ROOT_DIR, 'frontend');
const PYTHON_DIR = path.join(BACKEND_DIR, 'python');
const VENV_DIR = path.join(PYTHON_DIR, '.venv');
const WORKSPACES_DIR = path.join(BACKEND_DIR, 'workspaces');

const IS_WIN = process.platform === 'win32';
const REQUIRED_PY_MODULES = ['fitz', 'cv2', 'numpy', 'rapidocr', 'onnxruntime', 'ezdxf'];

const args = new Set(process.argv.slice(2));
const SETUP_ONLY = args.has('--setup-only');
const BUILD_ONLY = args.has('--build-only');
const DEV_MODE = args.has('--dev');

function logStep(msg) {
  console.log(`\x1b[36m[setup]\x1b[0m ${msg}`);
}

function logWarn(msg) {
  console.warn(`\x1b[33m[setup]\x1b[0m ${msg}`);
}

function logError(msg) {
  console.error(`\x1b[31m[error]\x1b[0m ${msg}`);
}

function hashFiles(filePaths) {
  const hash = crypto.createHash('sha256');
  for (const filePath of filePaths) {
    if (fs.existsSync(filePath)) {
      hash.update(path.basename(filePath));
      hash.update(fs.readFileSync(filePath));
    }
  }
  return hash.digest('hex');
}

function runSyncCommand(command, commandArgs, options = {}) {
  const cwd = options.cwd ?? ROOT_DIR;
  const stdio = options.stdio ?? 'inherit';
  if (IS_WIN && command === 'npm') {
    return spawnSync('cmd.exe', ['/d', '/s', '/c', 'npm', ...commandArgs], {
      cwd,
      stdio,
      windowsHide: true,
    });
  }
  return spawnSync(command, commandArgs, { cwd, stdio, windowsHide: true });
}

function assertNodeVersion() {
  const [majorStr] = process.versions.node.split('.');
  const major = Number.parseInt(majorStr, 10);
  if (Number.isNaN(major) || major < 22) {
    throw new Error(
      `Node.js v22+ is required (detected v${process.versions.node}). Backend scripts rely on --env-file-if-exists=.env.`
    );
  }
}

function ensureEnvFile() {
  const envPath = path.join(BACKEND_DIR, '.env');
  const examplePath = path.join(BACKEND_DIR, '.env.example');
  if (!fs.existsSync(envPath)) {
    if (!fs.existsSync(examplePath)) {
      throw new Error(`Missing ${envPath} and ${examplePath}. Cannot initialize backend environment.`);
    }
    fs.copyFileSync(examplePath, envPath);
    logStep('Created backend/.env from backend/.env.example');
  } else {
    logStep('backend/.env is present');
  }
}

function readBackendPort() {
  const envPath = path.join(BACKEND_DIR, '.env');
  if (fs.existsSync(envPath)) {
    const content = fs.readFileSync(envPath, 'utf8');
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const match = /^PORT\s*=\s*(\d+)/.exec(trimmed);
      if (match) {
        const parsed = Number.parseInt(match[1], 10);
        if (parsed > 0 && parsed < 65536) return parsed;
      }
    }
  }
  return 5050;
}

function areDeclaredPackagesPresent(projectDir, nodeModulesDir) {
  const pkgPath = path.join(projectDir, 'package.json');
  if (!fs.existsSync(pkgPath)) return false;
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const allNames = [
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.devDependencies ?? {}),
  ];
  return allNames.every((name) => fs.existsSync(path.join(nodeModulesDir, ...name.split('/'))));
}

function ensureNodeDependencies(projectName, projectDir, sentinelBinName) {
  const nodeModulesDir = path.join(projectDir, 'node_modules');
  const sentinelBin = path.join(
    nodeModulesDir,
    '.bin',
    IS_WIN ? `${sentinelBinName}.cmd` : sentinelBinName
  );
  const stampPath = path.join(nodeModulesDir, '.kone-deps.sha256');
  const lockOrPkgHash = hashFiles([
    path.join(projectDir, 'package.json'),
    path.join(projectDir, 'package-lock.json'),
  ]);

  const hasBin =
    fs.existsSync(nodeModulesDir) &&
    fs.existsSync(sentinelBin) &&
    areDeclaredPackagesPresent(projectDir, nodeModulesDir);
  const previousHash = fs.existsSync(stampPath) ? fs.readFileSync(stampPath, 'utf8').trim() : null;

  if (hasBin && !previousHash) {
    // Existing pre-populated node_modules from workspace; record current hash without redundant reinstall
    fs.writeFileSync(stampPath, lockOrPkgHash, 'utf8');
    logStep(`${projectName}: node_modules verified`);
    return;
  }

  if (hasBin && previousHash === lockOrPkgHash) {
    logStep(`${projectName}: node_modules up to date`);
    return;
  }

  logStep(`${projectName}: installing npm dependencies...`);
  const res = runSyncCommand('npm', ['install'], { cwd: projectDir, stdio: 'inherit' });
  if (res.status !== 0) {
    throw new Error(`${projectName}: npm install failed with exit code ${res.status ?? 'unknown'}.`);
  }
  fs.mkdirSync(nodeModulesDir, { recursive: true });
  fs.writeFileSync(stampPath, lockOrPkgHash, 'utf8');
  logStep(`${projectName}: dependencies installed`);
}

function getVenvPythonPath() {
  return IS_WIN
    ? path.join(VENV_DIR, 'Scripts', 'python.exe')
    : path.join(VENV_DIR, 'bin', 'python');
}

function resolveSystemPython() {
  const candidates = IS_WIN
    ? [
        ['py', ['-3.13']],
        ['py', ['-3']],
        ['python', []],
        ['python3', []],
      ]
    : [
        ['python3', []],
        ['python', []],
      ];

  for (const [cmd, prefixArgs] of candidates) {
    const res = spawnSync(
      cmd,
      [...prefixArgs, '-c', 'import sys, venv; assert sys.version_info >= (3, 10); print(sys.executable)'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
    );
    if (res.status === 0 && res.stdout && res.stdout.trim()) {
      return { cmd, prefixArgs, resolvedPath: res.stdout.trim().split(/\r?\n/)[0] };
    }
  }
  return null;
}

function checkVenvModules(venvPython) {
  const script = [
    'import importlib.util, sys',
    `mods = ${JSON.stringify(REQUIRED_PY_MODULES)}`,
    'missing = [m for m in mods if importlib.util.find_spec(m) is None]',
    'print(",".join(missing))',
    'sys.exit(1 if missing else 0)',
  ].join('; ');
  const res = spawnSync(venvPython, ['-c', script], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  return {
    ok: res.status === 0,
    missing: (res.stdout || '').trim(),
  };
}

function ensurePythonEnvironment() {
  const reqPath = path.join(PYTHON_DIR, 'requirements.txt');
  if (!fs.existsSync(reqPath)) {
    throw new Error(`Missing Python requirements file at ${reqPath}`);
  }

  let venvPython = getVenvPythonPath();
  if (!fs.existsSync(venvPython)) {
    const sysPy = resolveSystemPython();
    if (!sysPy) {
      throw new Error(
        'Python 3.10+ with venv support was not found. Install Python 3.13+ and re-run npm start.'
      );
    }
    logStep(`Creating Python venv via ${sysPy.resolvedPath}...`);
    const createRes = spawnSync(sysPy.cmd, [...sysPy.prefixArgs, '-m', 'venv', VENV_DIR], {
      cwd: PYTHON_DIR,
      stdio: 'inherit',
      windowsHide: true,
    });
    if (createRes.status !== 0 || !fs.existsSync(venvPython)) {
      throw new Error('Failed to create Python virtual environment at backend/python/.venv.');
    }
  }

  const stampPath = path.join(VENV_DIR, '.kone-reqs.sha256');
  const reqHash = hashFiles([reqPath]);
  const prevHash = fs.existsSync(stampPath) ? fs.readFileSync(stampPath, 'utf8').trim() : null;
  const modCheck = checkVenvModules(venvPython);

  if (modCheck.ok && !prevHash) {
    fs.writeFileSync(stampPath, reqHash, 'utf8');
    logStep('backend/python/.venv: Python vision packages verified');
    return;
  }

  if (modCheck.ok && prevHash === reqHash) {
    logStep('backend/python/.venv: Python vision packages up to date');
    return;
  }

  logStep(
    modCheck.ok
      ? 'backend/python/.venv: requirements.txt changed, updating packages...'
      : `backend/python/.venv: installing missing packages (${modCheck.missing || 'initial'})...`
  );
  const pipRes = spawnSync(venvPython, ['-m', 'pip', 'install', '-r', reqPath], {
    cwd: PYTHON_DIR,
    stdio: 'inherit',
    windowsHide: true,
  });
  if (pipRes.status !== 0) {
    throw new Error('pip install -r backend/python/requirements.txt failed.');
  }

  const postCheck = checkVenvModules(venvPython);
  if (!postCheck.ok) {
    throw new Error(`Python venv still missing required modules: ${postCheck.missing}`);
  }
  fs.writeFileSync(stampPath, reqHash, 'utf8');
  logStep('backend/python/.venv: ready');
}

function findRapidOcrEnRecModel() {
  const stack = [VENV_DIR];
  while (stack.length > 0) {
    const dir = stack.pop();
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === '__pycache__') continue;
        stack.push(fullPath);
      } else if (
        entry.isFile() &&
        /en_PP-OCR.*rec.*\.onnx$/i.test(entry.name) &&
        fullPath.includes(`${path.sep}rapidocr${path.sep}models${path.sep}`)
      ) {
        return fullPath;
      }
    }
  }
  return null;
}

function warmRapidOcrModels(venvPython) {
  const existing = findRapidOcrEnRecModel();
  if (existing) {
    logStep(`backend/python/.venv: RapidOCR English PP-OCRv5 model cached (${path.basename(existing)})`);
    return;
  }

  logStep('backend/python/.venv: pre-warming RapidOCR English PP-OCRv5 model (one-time setup)...');
  const script = [
    'import sys, cv2, numpy as np',
    `sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})`,
    'from pdf_utils import create_rapidocr',
    'ocr = create_rapidocr(use_det=True, use_cls=True, use_rec=True)',
    'img = np.full((80, 320, 3), 255, dtype=np.uint8)',
    'cv2.putText(img, "KONE 2100 BB", (20, 50), cv2.FONT_HERSHEY_SIMPLEX, 1.0, (0, 0, 0), 2)',
    'ocr(img)',
  ].join('; ');

  const res = spawnSync(venvPython, ['-c', script], {
    cwd: PYTHON_DIR,
    stdio: 'inherit',
    env: { ...process.env, ALLOW_MODEL_DOWNLOAD: '1' },
    windowsHide: true,
  });
  if (res.status !== 0 || !findRapidOcrEnRecModel()) {
    throw new Error(
      'Failed to pre-warm RapidOCR English PP-OCRv5 model (en_PP-OCRv5_rec_mobile.onnx).'
    );
  }
  logStep('backend/python/.venv: RapidOCR English PP-OCRv5 model cached');
}

function readBackendEnvVar(name) {
  const envPath = path.join(BACKEND_DIR, '.env');
  if (!fs.existsSync(envPath)) return null;
  const content = fs.readFileSync(envPath, 'utf8');
  const pattern = new RegExp(`^${name}\\s*=\\s*(.+)$`);
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = pattern.exec(trimmed);
    if (match) {
      return match[1].trim().replace(/^(['"])(.*)\1$/, '$2').trim() || null;
    }
  }
  return null;
}

function findOdaConverterExecutable() {
  const envPath =
    process.env.DWG_ODA_CONVERTER_PATH?.trim() || readBackendEnvVar('DWG_ODA_CONVERTER_PATH');
  if (envPath) {
    try {
      if (fs.statSync(envPath).isFile()) return envPath;
    } catch {
      // Ignore invalid env override and continue scanning default install locations
    }
  }

  const roots = ['C:\\Program Files\\ODA', 'C:\\Program Files (x86)\\ODA'];
  const stack = [...roots];
  const visited = new Set();
  const matches = [];

  while (stack.length > 0) {
    const dir = stack.pop();
    if (!dir || visited.has(dir)) continue;
    visited.add(dir);
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isFile() && entry.name.toLowerCase() === 'odafileconverter.exe') {
        matches.push(fullPath);
      } else if (entry.isDirectory()) {
        stack.push(fullPath);
      }
    }
  }

  if (matches.length > 0) {
    matches.sort((a, b) => b.localeCompare(a));
    return matches[0];
  }

  const pathEntries = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const exeNames = IS_WIN
    ? ['ODAFileConverter.exe', 'ODAFileConverter']
    : ['ODAFileConverter'];
  for (const dir of pathEntries) {
    for (const exeName of exeNames) {
      const candidate = path.join(dir, exeName);
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
        // Continue checking remaining PATH entries
      }
    }
  }

  return null;
}

function findAutoCadConsoleExecutable() {
  const envPath =
    process.env.DWG_AUTOCAD_CONSOLE_PATH?.trim() || readBackendEnvVar('DWG_AUTOCAD_CONSOLE_PATH');
  if (envPath) {
    try {
      if (fs.statSync(envPath).isFile()) return envPath;
    } catch {
      // Continue scanning default install locations
    }
  }

  const roots = ['C:\\Program Files\\Autodesk', 'C:\\Program Files (x86)\\Autodesk'];
  const matches = [];
  for (const root of roots) {
    let entries;
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^AutoCAD/i.test(entry.name)) continue;
      const candidate = path.join(root, entry.name, 'accoreconsole.exe');
      try {
        if (fs.statSync(candidate).isFile()) matches.push(candidate);
      } catch {
        // Continue
      }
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

  const pathEntries = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathEntries) {
    for (const exeName of IS_WIN ? ['accoreconsole.exe', 'accoreconsole'] : ['accoreconsole']) {
      const candidate = path.join(dir, exeName);
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
        // Continue
      }
    }
  }
  return null;
}

function findProgeCadConverterExecutable() {
  const envPath =
    process.env.DWG_PROGECAD_CONVERTER_PATH?.trim() || readBackendEnvVar('DWG_PROGECAD_CONVERTER_PATH');
  if (envPath) {
    try {
      if (fs.statSync(envPath).isFile()) return envPath;
    } catch {
      // Continue scanning default install locations
    }
  }

  const roots = [
    'C:\\Program Files\\PSOFT',
    'C:\\Program Files\\progeSOFT',
    'C:\\Program Files\\ProgeCAD',
    'C:\\Program Files (x86)\\PSOFT',
    'C:\\Program Files (x86)\\progeSOFT',
    'C:\\Program Files (x86)\\ProgeCAD',
  ];
  const matches = [];
  for (const root of roots) {
    let entries;
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^progeCAD/i.test(entry.name)) continue;
      for (const candidate of [
        path.join(root, entry.name, 'BimConverter', 'OdCopyEx.exe'),
        path.join(root, entry.name, 'OdCopyEx.exe'),
      ]) {
        try {
          if (fs.statSync(candidate).isFile()) matches.push(candidate);
        } catch {
          // Continue
        }
      }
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

  const pathEntries = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathEntries) {
    for (const exeName of IS_WIN ? ['OdCopyEx.exe', 'OdCopyEx'] : ['OdCopyEx']) {
      const candidate = path.join(dir, exeName);
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
        // Continue
      }
    }
  }
  return null;
}

function logOdaConverterStatus() {
  try {
    const odaPath = findOdaConverterExecutable();
    const acadPath = findAutoCadConsoleExecutable();
    const progecadPath = findProgeCadConverterExecutable();
    if (odaPath) {
      logStep(`ODA File Converter found: ${odaPath}`);
    }
    if (acadPath) {
      logStep(`AutoCAD Core Console found: ${acadPath}`);
    }
    if (progecadPath) {
      logStep(`progeCAD OdCopyEx found: ${progecadPath}`);
    }
    if (!odaPath && !acadPath && !progecadPath) {
      logWarn(
        'Warning: No DWG converter detected (.dxf uploads still work; install AutoCAD, progeCAD, or ODA File Converter for .dwg conversion)'
      );
    }
  } catch {
    logWarn(
      'Warning: No DWG converter detected (.dxf uploads still work; install AutoCAD, progeCAD, or ODA File Converter for .dwg conversion)'
    );
  }
}

function buildBackend() {
  logStep('Building backend TypeScript -> backend/dist...');
  const res = runSyncCommand('npm', ['run', 'build'], { cwd: BACKEND_DIR, stdio: 'inherit' });
  if (res.status !== 0) {
    throw new Error(`Backend build failed with exit code ${res.status ?? 'unknown'}.`);
  }
}

function buildFrontend() {
  logStep('Building frontend bundle -> frontend/dist...');
  const res = runSyncCommand('npm', ['run', 'build'], { cwd: FRONTEND_DIR, stdio: 'inherit' });
  if (res.status !== 0) {
    throw new Error(`Frontend build failed with exit code ${res.status ?? 'unknown'}.`);
  }
}

function isPortInUse(port) {
  return new Promise((resolve) => {
    const tester = net
      .createConnection({ port, host: '127.0.0.1' })
      .once('connect', () => {
        tester.destroy();
        resolve(true);
      })
      .once('error', () => {
        // Also check IPv6 loopback (Vite/Node can bind ::1)
        const v6Tester = net
          .createConnection({ port, host: '::1' })
          .once('connect', () => {
            v6Tester.destroy();
            resolve(true);
          })
          .once('error', () => resolve(false));
      });
  });
}

function spawnPrefixedService(name, colorCode, npmArgs, cwd) {
  const command = IS_WIN ? 'cmd.exe' : 'npm';
  const finalArgs = IS_WIN ? ['/d', '/s', '/c', 'npm', ...npmArgs] : npmArgs;
  const child = spawn(command, finalArgs, {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: !IS_WIN,
    windowsHide: true,
  });

  const prefix = `\x1b[${colorCode}m[${name}]\x1b[0m`;
  const pipeLines = (stream, isErr) => {
    let buffer = '';
    stream.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const parts = buffer.split(/\r?\n/);
      buffer = parts.pop() ?? '';
      for (const line of parts) {
        if (isErr) {
          console.error(`${prefix} ${line}`);
        } else {
          console.log(`${prefix} ${line}`);
        }
      }
    });
    stream.on('end', () => {
      if (buffer.trim()) {
        if (isErr) console.error(`${prefix} ${buffer}`);
        else console.log(`${prefix} ${buffer}`);
      }
    });
  };

  pipeLines(child.stdout, false);
  pipeLines(child.stderr, true);
  return child;
}

function killChildTree(child) {
  if (!child || child.exitCode !== null || !child.pid) {
    return;
  }
  if (IS_WIN) {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    return;
  }
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    try {
      child.kill('SIGTERM');
    } catch {
      // Ignore already exited child
    }
  }
}

function checkHttp200(url) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: 2000 }, (res) => {
      res.resume();
      resolve(res.statusCode !== undefined && res.statusCode >= 200 && res.statusCode < 400);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function waitForReady(urls, children, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const { name, child } of children) {
      if (child.exitCode !== null) {
        throw new Error(`${name} exited prematurely with code ${child.exitCode} before becoming ready.`);
      }
    }
    const results = await Promise.all(urls.map((u) => checkHttp200(u)));
    if (results.every(Boolean)) {
      return;
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for backend and frontend to respond.`);
}

async function main() {
  assertNodeVersion();
  ensureEnvFile();
  fs.mkdirSync(WORKSPACES_DIR, { recursive: true });

  ensureNodeDependencies('backend', BACKEND_DIR, 'tsc');
  ensureNodeDependencies('frontend', FRONTEND_DIR, 'vite');
  ensurePythonEnvironment();
  warmRapidOcrModels(getVenvPythonPath());
  logOdaConverterStatus();

  if (SETUP_ONLY) {
    logStep('Setup complete (--setup-only). Run "npm start" to launch all services.');
    return;
  }

  if (BUILD_ONLY) {
    buildBackend();
    buildFrontend();
    logStep('Build complete (--build-only).');
    return;
  }

  const backendPort = readBackendPort();
  const frontendPort = 3030;

  if (!DEV_MODE) {
    const backendBusy = await isPortInUse(backendPort);
    if (backendBusy) {
      throw new Error(
        `Cannot start because port ${backendPort} is already in use. Stop existing server processes before running npm start.`
      );
    }

    buildBackend();
    buildFrontend();

    logStep(`Starting single-port production server on http://127.0.0.1:${backendPort}...`);
    const serverChild = spawn(
      process.execPath,
      ['--env-file-if-exists=.env', path.join(BACKEND_DIR, 'dist', 'server.js')],
      {
      cwd: BACKEND_DIR,
      stdio: 'inherit',
      env: {
        ...process.env,
        HOST: '127.0.0.1',
        PORT: String(backendPort),
        KONE_SERVE_FRONTEND: 'true',
        CORS_ORIGIN: `http://127.0.0.1:${backendPort},http://localhost:${backendPort}`,
      },
    });

    const shutdownProd = (exitCode = 0, reason = null) => {
      if (reason) {
        if (exitCode !== 0) logError(reason);
        else logWarn(reason);
      }
      killChildTree(serverChild);
      process.exit(exitCode);
    };

    process.on('SIGINT', () => shutdownProd(0, 'Received SIGINT, stopping server...'));
    process.on('SIGTERM', () => shutdownProd(0, 'Received SIGTERM, stopping server...'));
    serverChild.on('exit', (code) => {
      process.exit(code ?? 0);
    });

    const appUrl = `http://127.0.0.1:${backendPort}`;
    const healthUrl = `${appUrl}/api/v1/health`;
    try {
      await waitForReady([healthUrl], [{ name: 'server', child: serverChild }], 45000);
    } catch (err) {
      killChildTree(serverChild);
      throw err;
    }

    console.log('');
    console.log('\x1b[32m================================================================\x1b[0m');
    console.log('\x1b[32m  KONE Compliance Tool is READY (Single-Port Local Mode)\x1b[0m');
    console.log(`  Open App    : \x1b[1m${appUrl}\x1b[0m`);
    console.log(`  Health API  : \x1b[1m${healthUrl}\x1b[0m`);
    console.log('  Press Ctrl+C to stop cleanly.');
    console.log('\x1b[32m================================================================\x1b[0m');
    console.log('');
    return;
  }

  const [backendBusy, frontendBusy] = await Promise.all([
    isPortInUse(backendPort),
    isPortInUse(frontendPort),
  ]);

  if (backendBusy || frontendBusy) {
    const busyList = [];
    if (backendBusy) busyList.push(`backend port ${backendPort}`);
    if (frontendBusy) busyList.push(`frontend port ${frontendPort}`);
    throw new Error(
      `Cannot start because ${busyList.join(' and ')} already in use. Stop existing server processes before running npm run dev.`
    );
  }

  logStep('Starting backend (dev watch) and frontend (Vite dev)...');
  const backendChild = spawnPrefixedService('backend', '34', ['run', 'dev'], BACKEND_DIR);
  const frontendChild = spawnPrefixedService('frontend', '35', ['run', 'dev'], FRONTEND_DIR);

  const managed = [
    { name: 'backend', child: backendChild },
    { name: 'frontend', child: frontendChild },
  ];

  let shuttingDown = false;
  const shutdown = (exitCode = 0, reason = null) => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (reason) {
      if (exitCode !== 0) logError(reason);
      else logWarn(reason);
    }
    for (const item of managed) {
      killChildTree(item.child);
    }
    process.exit(exitCode);
  };

  process.on('SIGINT', () => shutdown(0, 'Received SIGINT, stopping services...'));
  process.on('SIGTERM', () => shutdown(0, 'Received SIGTERM, stopping services...'));
  if (!IS_WIN) {
    process.on('SIGHUP', () => shutdown(0, 'Received SIGHUP, stopping services...'));
  }

  for (const { name, child } of managed) {
    child.on('exit', (code, signal) => {
      if (!shuttingDown) {
        shutdown(
          code === 0 ? 1 : (code ?? 1),
          `${name} exited unexpectedly (code=${code ?? 'null'}, signal=${signal ?? 'none'}). Stopping remaining services...`
        );
      }
    });
  }

  const healthUrl = `http://localhost:${backendPort}/api/v1/health`;
  const uiUrl = `http://localhost:${frontendPort}`;

  try {
    await waitForReady([healthUrl, uiUrl], managed, 45000);
  } catch (err) {
    shutdown(1, err instanceof Error ? err.message : String(err));
    return;
  }

  console.log('');
  console.log('\x1b[32m================================================================\x1b[0m');
  console.log('\x1b[32m  KONE Specification Compliance Checker is READY\x1b[0m');
  console.log(`  Frontend UI : \x1b[1m${uiUrl}\x1b[0m`);
  console.log(`  Backend API : \x1b[1m${healthUrl}\x1b[0m`);
  console.log('  Press Ctrl+C to stop both services cleanly.');
  console.log('\x1b[32m================================================================\x1b[0m');
  console.log('');
}

main().catch((err) => {
  logError(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
