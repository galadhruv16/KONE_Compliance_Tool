import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeBackendDepsSha256,
  computePythonReqsSha256,
} from './runtime-fingerprint.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const BACKEND_DIR = path.join(ROOT_DIR, 'backend');
const FRONTEND_DIR = path.join(ROOT_DIR, 'frontend');
const RELEASE_DIR = path.join(ROOT_DIR, 'release');
const PORTABLE_DIR = path.join(RELEASE_DIR, 'KONE_Compliance_Tool');
const PORTABLE_ZIP = path.join(RELEASE_DIR, 'KONE_Compliance_Tool_Portable.zip');
const ALLOWLIST_MANIFEST = path.join(RELEASE_DIR, 'ALLOWLIST_MANIFEST.txt');
const STAGE_DIR = path.join(RELEASE_DIR, 'stage');
const OUTPUT_EXE = path.join(RELEASE_DIR, 'KONE_Compliance_Tool_Setup.exe');

const ARGS = new Set(process.argv.slice(2));
const SKIP_IEXPRESS = ARGS.has('--skip-iexpress');
const IEXPRESS_ONLY = ARGS.has('--iexpress-only');
const SKIP_BUILD = ARGS.has('--skip-build');
const SKIP_PYTHON = ARGS.has('--skip-python');
const DRY_RUN = ARGS.has('--dry-run');

const PYTHON_EXCLUDED_TOP_DIRS = new Set([
  'doc',
  'include',
  'libs',
  'tools',
  'tcl',
  'scripts',
  'site-packages',
]);

const PYTHON_EXCLUDED_LIB_DIRS = new Set([
  'test',
  'idlelib',
  'tkinter',
  'ensurepip',
  'turtledemo',
  'site-packages',
]);

const SITE_PKG_EXCLUDED_NAMES = new Set([
  'pip',
  'setuptools',
  'wheel',
  '_pytest',
  'pytest',
]);

function log(msg) {
  console.log(`[package:exe] ${msg}`);
}

function run(cmd, args, cwd = ROOT_DIR) {
  log(`Running: ${cmd} ${args.join(' ')}`);
  const res = spawnSync(cmd, args, { cwd, stdio: 'inherit', windowsHide: true });
  if (res.status !== 0) {
    throw new Error(`Command failed (${res.status}): ${cmd} ${args.join(' ')}`);
  }
}

function copyFiltered(src, dest, shouldSkip) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (shouldSkip(srcPath, entry)) continue;
    if (entry.isDirectory()) {
      copyFiltered(srcPath, destPath, shouldSkip);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(1024 * 1024);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
    }
    return hash.digest('hex');
  } finally {
    fs.closeSync(fd);
  }
}

function writeAllowlistManifest(entries) {
  const lines = [
    'KONE Compliance Tool (Offline Desktop Edition) — IT Allowlist Manifest',
    `Generated: ${new Date().toISOString()}`,
    'Runtime Mode: Strictly Offline (OFFLINE_STRICT=true, loopback 127.0.0.1 only)',
    '',
    'SHA-256  |  Size (MB)  |  Artifact',
    '----------------------------------------------------------------------',
  ];
  for (const filePath of entries) {
    if (!fs.existsSync(filePath)) continue;
    const st = fs.statSync(filePath);
    const mb = (st.size / (1024 * 1024)).toFixed(2).padStart(8);
    const rel = path.relative(RELEASE_DIR, filePath);
    lines.push(`${sha256File(filePath)}  |  ${mb} MB  |  ${rel}`);
  }
  lines.push('');
  fs.writeFileSync(ALLOWLIST_MANIFEST, lines.join('\r\n'), 'utf8');
  log(`Wrote allowlist manifest: ${ALLOWLIST_MANIFEST}`);
}

function resolveVenvBasePython() {
  const pyvenvCfg = path.join(BACKEND_DIR, 'python', '.venv', 'pyvenv.cfg');
  if (!fs.existsSync(pyvenvCfg)) return null;
  const content = fs.readFileSync(pyvenvCfg, 'utf8');
  const homeMatch = content.match(/^home\s*=\s*(.+)$/m);
  if (!homeMatch) return null;
  return homeMatch[1].trim();
}

function isExcludedSitePackage(name) {
  const lower = name.toLowerCase();
  if (SITE_PKG_EXCLUDED_NAMES.has(lower)) return true;
  if (/^(pip|setuptools|wheel|pytest)-.+\.dist-info$/i.test(name)) return true;
  return false;
}

function stagePortablePython(destDir) {
  const basePythonDir = resolveVenvBasePython();
  const venvSitePackages = path.join(BACKEND_DIR, 'python', '.venv', 'Lib', 'site-packages');
  if (!basePythonDir || !fs.existsSync(basePythonDir)) {
    throw new Error(
      'Base Python runtime for backend/python/.venv could not be located via pyvenv.cfg.'
    );
  }
  if (!fs.existsSync(venvSitePackages)) {
    throw new Error(`Missing Python site-packages: ${venvSitePackages}`);
  }

  log(`Staging trimmed portable Python runtime from ${basePythonDir}...`);
  const baseResolved = path.resolve(basePythonDir);
  const baseLibDir = path.join(baseResolved, 'Lib');
  copyFiltered(baseResolved, destDir, (srcPath, entry) => {
    const lower = entry.name.toLowerCase();
    if (lower === '__pycache__' || lower.endsWith('.pyc')) return true;
    const parent = path.dirname(path.resolve(srcPath));
    if (parent === baseResolved && entry.isDirectory() && PYTHON_EXCLUDED_TOP_DIRS.has(lower)) {
      return true;
    }
    if (parent === baseLibDir && entry.isDirectory() && PYTHON_EXCLUDED_LIB_DIRS.has(lower)) {
      return true;
    }
    return false;
  });

  const destSitePackages = path.join(destDir, 'Lib', 'site-packages');
  log('Copying RapidOCR, PyMuPDF, OpenCV, ezdxf & cached PP-OCRv5 models...');
  const venvSpResolved = path.resolve(venvSitePackages);
  copyFiltered(venvSpResolved, destSitePackages, (srcPath, entry) => {
    const lower = entry.name.toLowerCase();
    if (lower === '__pycache__' || lower.endsWith('.pyc')) return true;
    const parent = path.dirname(path.resolve(srcPath));
    if (parent === venvSpResolved && isExcludedSitePackage(entry.name)) return true;
    return false;
  });

  // Check VC++ runtime DLL presence for clean-laptop portability
  const hasVcDll =
    fs.existsSync(path.join(destDir, 'vcruntime140_1.dll')) ||
    fs.existsSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'vcruntime140_1.dll'));
  if (!hasVcDll) {
    log('WARNING: vcruntime140_1.dll not bundled or found in System32; target laptops need VC++ 2015-2022 x64 Redistributable.');
  }

  // Smoke-test the staged portable Python in isolated mode (-E -s) with PYTHONPATH/PYTHONHOME cleared
  const stagedPython = path.join(destDir, 'python.exe');
  if (!fs.existsSync(stagedPython)) {
    throw new Error(`Staged Python executable missing: ${stagedPython}`);
  }
  const cleanEnv = { ...process.env, PYTHONNOUSERSITE: '1', PYTHONUTF8: '1' };
  delete cleanEnv.PYTHONPATH;
  delete cleanEnv.PYTHONHOME;

  const smokeScript =
    'import fitz, cv2, numpy, ezdxf, rapidocr, onnxruntime; from pathlib import Path; import rapidocr as r; assert list((Path(r.__file__).resolve().parent / "models").glob("*en_PP-OCR*rec*.onnx")), "missing en_PP-OCRv5 model"; print("OK")';
  const check = spawnSync(stagedPython, ['-E', '-s', '-c', smokeScript], {
    encoding: 'utf8',
    windowsHide: true,
    env: cleanEnv,
  });
  if (check.status !== 0) {
    throw new Error(`Portable Python smoke test failed: ${check.stderr || check.stdout}`);
  }
  log('Portable Python runtime isolated smoke test passed.');
}

function installProductionBackendDeps(appBackendDir) {
  fs.copyFileSync(
    path.join(BACKEND_DIR, 'package.json'),
    path.join(appBackendDir, 'package.json')
  );
  const lockPath = path.join(BACKEND_DIR, 'package-lock.json');
  const hasLock = fs.existsSync(lockPath);
  if (hasLock) {
    fs.copyFileSync(lockPath, path.join(appBackendDir, 'package-lock.json'));
  }
  const npmArgs = hasLock
    ? ['ci', '--omit=dev', '--ignore-scripts']
    : ['install', '--omit=dev', '--ignore-scripts'];
  log(`Installing production-only backend dependencies (${npmArgs.join(' ')})...`);
  const res = spawnSync(
    process.platform === 'win32' ? 'cmd.exe' : 'npm',
    process.platform === 'win32' ? ['/d', '/s', '/c', 'npm', ...npmArgs] : npmArgs,
    { cwd: appBackendDir, stdio: 'inherit', windowsHide: true }
  );
  if (res.status !== 0) {
    throw new Error(`Production npm install failed (${res.status}) inside ${appBackendDir}`);
  }
  const expressDir = path.join(appBackendDir, 'node_modules', 'express');
  if (!fs.existsSync(expressDir)) {
    throw new Error(`Expected express module missing after production install: ${expressDir}`);
  }
}

function buildIExpressSed(sedPath, stagedExeName) {
  const lines = [
    '[Version]',
    'Class=IEXPRESS',
    'SEDVersion=3',
    '[Options]',
    'PackagePurpose=InstallApp',
    'ShowInstallProgramWindow=0',
    'HideExtractAnimation=0',
    'UseLongFileName=1',
    'InsideCompressed=0',
    'CAB_FixedSize=0',
    'CAB_ResvCodeSigning=0',
    'RebootMode=N',
    'InstallPrompt=%InstallPrompt%',
    'DisplayLicense=%DisplayLicense%',
    'FinishMessage=%FinishMessage%',
    'TargetName=%TargetName%',
    'FriendlyName=%FriendlyName%',
    'AppLaunched=%AppLaunched%',
    'PostInstallCmd=%PostInstallCmd%',
    'AdminQuietInstCmd=%AdminQuietInstCmd%',
    'UserQuietInstCmd=%UserQuietInstCmd%',
    'SourceFiles=SourceFiles',
    '[Strings]',
    'InstallPrompt=Install KONE Compliance Tool (Offline Desktop Edition) to your user profile?',
    'DisplayLicense=',
    'FinishMessage=KONE Compliance Tool has been installed. A Desktop shortcut was created.',
    `TargetName=${stagedExeName}`,
    'FriendlyName=KONE Compliance Tool Setup',
    'AppLaunched=cmd.exe /c install-and-run.cmd',
    'PostInstallCmd=<None>',
    'AdminQuietInstCmd=',
    'UserQuietInstCmd=',
    'FILE0="payload.zip"',
    'FILE1="install-and-run.cmd"',
    '[SourceFiles]',
    'SourceFiles0=.\\',
    '[SourceFiles0]',
    '%FILE0%=',
    '%FILE1%=',
  ];
  fs.writeFileSync(sedPath, lines.join('\r\n') + '\r\n', 'ascii');
}

function main() {
  if (process.platform !== 'win32' && !DRY_RUN && !SKIP_IEXPRESS) {
    throw new Error('Windows .exe packaging requires Windows (iexpress.exe).');
  }

  if (DRY_RUN) {
    const basePython = resolveVenvBasePython();
    const iexpressExists = fs.existsSync('C:\\Windows\\System32\\iexpress.exe');
    const vcDllExists = fs.existsSync(
      path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'vcruntime140_1.dll')
    );
    log(`Dry run OK. Node=${process.execPath}`);
    log(`Base Python=${basePython || 'NOT FOUND'}`);
    log(`Backend lockfile=${fs.existsSync(path.join(BACKEND_DIR, 'package-lock.json')) ? 'PRESENT' : 'MISSING'}`);
    log(`VC++ vcruntime140_1.dll=${vcDllExists ? 'PRESENT' : 'MISSING'}`);
    log(`IExpress=${iexpressExists ? 'AVAILABLE' : 'NOT FOUND'}`);
    log(`Portable ZIP target=${PORTABLE_ZIP}`);
    log(`Setup EXE target=${OUTPUT_EXE}`);
    log(`Allowlist manifest target=${ALLOWLIST_MANIFEST}`);
    return;
  }

  if (IEXPRESS_ONLY) {
    if (!fs.existsSync(PORTABLE_ZIP)) {
      throw new Error(`Missing portable archive for --iexpress-only: ${PORTABLE_ZIP}`);
    }
    fs.rmSync(STAGE_DIR, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    fs.mkdirSync(STAGE_DIR, { recursive: true });
    const manifestEntries = [
      PORTABLE_ZIP,
      path.join(PORTABLE_DIR, 'Start_KONE_Compliance_Tool.cmd'),
      path.join(PORTABLE_DIR, 'Apply_Update.cmd'),
      path.join(PORTABLE_DIR, 'runtime', 'node.exe'),
      path.join(PORTABLE_DIR, 'runtime', 'python', 'python.exe'),
    ];
    buildSetupExeFromZip(manifestEntries);
    return;
  }

  if (!SKIP_BUILD) {
    run(process.execPath, [path.join(ROOT_DIR, 'scripts', 'bootstrap.mjs'), '--build-only']);
  }

  fs.rmSync(PORTABLE_DIR, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  fs.rmSync(STAGE_DIR, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  fs.rmSync(PORTABLE_ZIP, { force: true });
  fs.mkdirSync(PORTABLE_DIR, { recursive: true });
  fs.mkdirSync(STAGE_DIR, { recursive: true });

  // 1. Copy Node runtime
  fs.mkdirSync(path.join(PORTABLE_DIR, 'runtime'), { recursive: true });
  fs.copyFileSync(process.execPath, path.join(PORTABLE_DIR, 'runtime', 'node.exe'));

  // 2. Stage trimmed portable Python runtime (unless skipped)
  if (!SKIP_PYTHON) {
    stagePortablePython(path.join(PORTABLE_DIR, 'runtime', 'python'));
  }

  // 3. Copy compiled backend + rules + Python worker scripts + production-only node_modules
  const appBackendDir = path.join(PORTABLE_DIR, 'app', 'backend');
  fs.mkdirSync(appBackendDir, { recursive: true });
  copyFiltered(path.join(BACKEND_DIR, 'dist'), path.join(appBackendDir, 'dist'), () => false);
  copyFiltered(path.join(BACKEND_DIR, 'rules'), path.join(appBackendDir, 'rules'), () => false);
  copyFiltered(path.join(BACKEND_DIR, 'python'), path.join(appBackendDir, 'python'), (_p, entry) => {
    return entry.name === '.venv' || entry.name === '__pycache__' || entry.name.endsWith('.pyc');
  });
  installProductionBackendDeps(appBackendDir);

  // 4. Copy compiled frontend bundle
  copyFiltered(
    path.join(FRONTEND_DIR, 'dist'),
    path.join(PORTABLE_DIR, 'app', 'frontend', 'dist'),
    () => false
  );

  // 5. Launcher, shortcut VBS (no PowerShell Bypass), and upgrade shutdown helper
  const scriptsOut = path.join(PORTABLE_DIR, 'scripts');
  fs.mkdirSync(scriptsOut, { recursive: true });
  fs.copyFileSync(
    path.join(ROOT_DIR, 'scripts', 'desktop-launcher.mjs'),
    path.join(scriptsOut, 'desktop-launcher.mjs')
  );
  fs.copyFileSync(
    path.join(ROOT_DIR, 'scripts', 'stop-running-instance.mjs'),
    path.join(scriptsOut, 'stop-running-instance.mjs')
  );
  fs.copyFileSync(
    path.join(ROOT_DIR, 'scripts', 'create-shortcut.vbs'),
    path.join(scriptsOut, 'create-shortcut.vbs')
  );
  fs.copyFileSync(
    path.join(ROOT_DIR, 'scripts', 'runtime-fingerprint.mjs'),
    path.join(scriptsOut, 'runtime-fingerprint.mjs')
  );
  fs.copyFileSync(
    path.join(ROOT_DIR, 'scripts', 'apply-patch.mjs'),
    path.join(scriptsOut, 'apply-patch.mjs')
  );

  // Record runtime dependency fingerprints so Apply_Update.cmd can safely validate small patches
  const runtimeManifest = {
    formatVersion: 1,
    builtAt: new Date().toISOString(),
    backendDepsSha256: computeBackendDepsSha256(BACKEND_DIR),
    pythonReqsSha256: computePythonReqsSha256(path.join(BACKEND_DIR, 'python')),
  };
  fs.writeFileSync(
    path.join(PORTABLE_DIR, 'runtime-manifest.json'),
    JSON.stringify(runtimeManifest, null, 2),
    'utf8'
  );

  const startCmd = [
    '@echo off',
    'setlocal',
    'cd /d "%~dp0"',
    '"%~dp0runtime\\node.exe" "%~dp0scripts\\desktop-launcher.mjs" %*',
    'if errorlevel 1 pause',
    '',
  ].join('\r\n');
  fs.writeFileSync(path.join(PORTABLE_DIR, 'Start_KONE_Compliance_Tool.cmd'), startCmd, 'utf8');

  const applyUpdateCmd = [
    '@echo off',
    'setlocal',
    'cd /d "%~dp0"',
    '"%~dp0runtime\\node.exe" "%~dp0scripts\\apply-patch.mjs" %*',
    'if errorlevel 1 pause',
    '',
  ].join('\r\n');
  fs.writeFileSync(path.join(PORTABLE_DIR, 'Apply_Update.cmd'), applyUpdateCmd, 'utf8');

  // 6. Always emit Portable ZIP (works standalone or via IT deployment tools)
  log('Creating KONE_Compliance_Tool_Portable.zip...');
  run('tar.exe', ['-a', '-cf', PORTABLE_ZIP, '-C', RELEASE_DIR, 'KONE_Compliance_Tool']);

  const manifestEntries = [
    PORTABLE_ZIP,
    path.join(PORTABLE_DIR, 'Start_KONE_Compliance_Tool.cmd'),
    path.join(PORTABLE_DIR, 'Apply_Update.cmd'),
    path.join(PORTABLE_DIR, 'runtime', 'node.exe'),
    path.join(PORTABLE_DIR, 'runtime', 'python', 'python.exe'),
  ];

  if (SKIP_IEXPRESS) {
    writeAllowlistManifest(manifestEntries);
    log(`Portable folder & ZIP staged at: ${PORTABLE_ZIP} (--skip-iexpress set)`);
    return;
  }

  buildSetupExeFromZip(manifestEntries);
}

function buildSetupExeFromZip(manifestEntries) {
  // 7. Stage payload.zip + safe atomic-swap install script (zero PowerShell bypass)
  const payloadZip = path.join(STAGE_DIR, 'payload.zip');
  fs.copyFileSync(PORTABLE_ZIP, payloadZip);

  const installAndRunCmd = [
    '@echo off',
    'setlocal',
    'set "INSTALL_DIR=%LOCALAPPDATA%\\KONE_Compliance_Tool"',
    'set "NEW_DIR=%LOCALAPPDATA%\\KONE_Compliance_Tool_new"',
    'set "OLD_DIR=%LOCALAPPDATA%\\KONE_Compliance_Tool_old"',
    'echo Extracting KONE Compliance Tool to staging folder...',
    'if exist "%NEW_DIR%" rmdir /s /q "%NEW_DIR%"',
    'mkdir "%NEW_DIR%"',
    'tar.exe -xf "%~dp0payload.zip" -C "%NEW_DIR%"',
    'if errorlevel 1 (',
    '  echo ERROR: Extraction failed. Check free disk space and retry.',
    '  rmdir /s /q "%NEW_DIR%" >nul 2>&1',
    '  pause',
    '  exit /b 1',
    ')',
    'if exist "%NEW_DIR%\\KONE_Compliance_Tool\\runtime\\node.exe" (',
    '  echo Stopping any running KONE Compliance Tool instance...',
    '  "%NEW_DIR%\\KONE_Compliance_Tool\\runtime\\node.exe" "%NEW_DIR%\\KONE_Compliance_Tool\\scripts\\stop-running-instance.mjs"',
    ')',
    'if exist "%OLD_DIR%" rmdir /s /q "%OLD_DIR%"',
    'if exist "%INSTALL_DIR%" (',
    '  move /Y "%INSTALL_DIR%" "%OLD_DIR%" >nul 2>&1',
    '  if errorlevel 1 (',
    '    echo ERROR: Could not replace existing installation. Close any running KONE Compliance Tool window and retry.',
    '    rmdir /s /q "%NEW_DIR%" >nul 2>&1',
    '    pause',
    '    exit /b 1',
    '  )',
    ')',
    'move /Y "%NEW_DIR%\\KONE_Compliance_Tool" "%INSTALL_DIR%" >nul 2>&1',
    'if errorlevel 1 (',
    '  echo ERROR: Swap failed. Rolling back previous installation...',
    '  if exist "%OLD_DIR%" move /Y "%OLD_DIR%" "%INSTALL_DIR%" >nul 2>&1',
    '  rmdir /s /q "%NEW_DIR%" >nul 2>&1',
    '  pause',
    '  exit /b 1',
    ')',
    'rmdir /s /q "%NEW_DIR%" >nul 2>&1',
    'if exist "%OLD_DIR%" rmdir /s /q "%OLD_DIR%" >nul 2>&1',
    'if exist "%INSTALL_DIR%\\scripts\\create-shortcut.vbs" (',
    '  cscript //nologo "%INSTALL_DIR%\\scripts\\create-shortcut.vbs"',
    ')',
    'echo Starting KONE Compliance Tool...',
    'start "" "%INSTALL_DIR%\\Start_KONE_Compliance_Tool.cmd"',
    'exit /b 0',
    '',
  ].join('\r\n');
  const installCmdPath = path.join(STAGE_DIR, 'install-and-run.cmd');
  fs.writeFileSync(installCmdPath, installAndRunCmd, 'utf8');

  const sedFilename = 'kone_setup.sed';
  const sedPath = path.join(STAGE_DIR, sedFilename);
  const stagedExeName = path.basename(OUTPUT_EXE);
  const stagedExePath = path.join(STAGE_DIR, stagedExeName);
  buildIExpressSed(sedPath, stagedExeName);

  log('Running iexpress.exe to build single-file setup EXE...');
  const res = spawnSync('iexpress.exe', ['/N', '/Q', sedFilename], {
    cwd: STAGE_DIR,
    stdio: 'inherit',
    windowsHide: true,
  });
  if (res.status !== 0 || !fs.existsSync(stagedExePath)) {
    throw new Error(
      `iexpress.exe failed (exit=${res.status}). Check ${sedPath} and payload size.`
    );
  }
  fs.rmSync(OUTPUT_EXE, { force: true });
  try {
    fs.renameSync(stagedExePath, OUTPUT_EXE);
  } catch {
    fs.copyFileSync(stagedExePath, OUTPUT_EXE);
    fs.rmSync(stagedExePath, { force: true });
  }
  manifestEntries.unshift(OUTPUT_EXE);
  writeAllowlistManifest(manifestEntries);
  log(`SUCCESS: Built ${OUTPUT_EXE}`);
}

try {
  main();
} catch (err) {
  console.error('[package:exe] ERROR:', err instanceof Error ? err.message : String(err));
  process.exit(1);
}
