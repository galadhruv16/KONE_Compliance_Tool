import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const BACKEND_DIR = path.join(ROOT_DIR, 'backend');
const FRONTEND_DIR = path.join(ROOT_DIR, 'frontend');
const RELEASE_DIR = path.join(ROOT_DIR, 'release');
const PORTABLE_DIR = path.join(RELEASE_DIR, 'KONE_Compliance_Tool');
const STAGE_DIR = path.join(RELEASE_DIR, 'stage');
const OUTPUT_EXE = path.join(RELEASE_DIR, 'KONE_Compliance_Tool_Setup.exe');

const ARGS = new Set(process.argv.slice(2));
const SKIP_IEXPRESS = ARGS.has('--skip-iexpress');
const SKIP_BUILD = ARGS.has('--skip-build');
const SKIP_PYTHON = ARGS.has('--skip-python');
const DRY_RUN = ARGS.has('--dry-run');

function log(msg) {
  console.log(`[package:exe] ${msg}`);
}

function run(cmd, args, cwd = ROOT_DIR) {
  log(`Running: ${cmd} ${args.join(' ')}`);
  const res = spawnSync(cmd, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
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

function resolveVenvBasePython() {
  const pyvenvCfg = path.join(BACKEND_DIR, 'python', '.venv', 'pyvenv.cfg');
  if (!fs.existsSync(pyvenvCfg)) return null;
  const content = fs.readFileSync(pyvenvCfg, 'utf8');
  const homeMatch = content.match(/^home\s*=\s*(.+)$/m);
  if (!homeMatch) return null;
  return homeMatch[1].trim();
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

  log(`Staging portable Python runtime from ${basePythonDir}...`);
  copyFiltered(basePythonDir, destDir, (_p, entry) => {
    const lower = entry.name.toLowerCase();
    return lower === '__pycache__' || lower === 'site-packages';
  });

  const destSitePackages = path.join(destDir, 'Lib', 'site-packages');
  log('Copying RapidOCR, PyMuPDF, OpenCV, ezdxf & cached PP-OCRv5 models...');
  copyFiltered(venvSitePackages, destSitePackages, (_p, entry) => {
    return entry.name === '__pycache__' || entry.name.endsWith('.pyc');
  });

  // Smoke-test the staged portable Python executable
  const stagedPython = path.join(destDir, 'python.exe');
  if (!fs.existsSync(stagedPython)) {
    throw new Error(`Staged Python executable missing: ${stagedPython}`);
  }
  const check = spawnSync(
    stagedPython,
    ['-c', 'import fitz, cv2, numpy, ezdxf, rapidocr; print("OK")'],
    { encoding: 'utf8', windowsHide: true }
  );
  if (check.status !== 0) {
    throw new Error(`Portable Python smoke test failed: ${check.stderr || check.stdout}`);
  }
  log('Portable Python runtime smoke test passed.');
}

function buildIExpressSed(sedPath, payloadZip, installCmd, outputExe) {
  const lines = [
    '[Version]',
    'Class=IEXPRESS',
    'SEDVersion=3',
    '[Options]',
    'PackagePurpose=InstallApp',
    'ShowInstallProgramWindow=1',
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
    `TargetName=${outputExe}`,
    'FriendlyName=KONE Compliance Tool Setup',
    'AppLaunched=cmd.exe /c install-and-run.cmd',
    'PostInstallCmd=<None>',
    'AdminQuietInstCmd=',
    'UserQuietInstCmd=',
    'FILE0="payload.zip"',
    'FILE1="install-and-run.cmd"',
    '[SourceFiles]',
    `SourceFiles0=${path.dirname(payloadZip)}`,
    '[SourceFiles0]',
    '%FILE0%=',
    '%FILE1%=',
  ];
  fs.writeFileSync(sedPath, lines.join('\r\n') + '\r\n', 'utf8');
}

function main() {
  if (process.platform !== 'win32' && !DRY_RUN && !SKIP_IEXPRESS) {
    throw new Error('Windows .exe packaging requires Windows (iexpress.exe).');
  }

  if (DRY_RUN) {
    const basePython = resolveVenvBasePython();
    const iexpressExists = fs.existsSync('C:\\Windows\\System32\\iexpress.exe');
    log(`Dry run OK. Node=${process.execPath}`);
    log(`Base Python=${basePython || 'NOT FOUND'}`);
    log(`IExpress=${iexpressExists ? 'AVAILABLE' : 'NOT FOUND'}`);
    log(`Output target=${OUTPUT_EXE}`);
    return;
  }

  if (!SKIP_BUILD) {
    run(process.execPath, [path.join(ROOT_DIR, 'scripts', 'bootstrap.mjs'), '--build-only']);
  }

  fs.rmSync(PORTABLE_DIR, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  fs.rmSync(STAGE_DIR, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  fs.mkdirSync(PORTABLE_DIR, { recursive: true });
  fs.mkdirSync(STAGE_DIR, { recursive: true });

  // 1. Copy Node runtime
  fs.mkdirSync(path.join(PORTABLE_DIR, 'runtime'), { recursive: true });
  fs.copyFileSync(process.execPath, path.join(PORTABLE_DIR, 'runtime', 'node.exe'));

  // 2. Stage Python runtime (unless skipped)
  if (!SKIP_PYTHON) {
    stagePortablePython(path.join(PORTABLE_DIR, 'runtime', 'python'));
  }

  // 3. Copy compiled backend + rules + Python worker scripts (excluding .venv & tests)
  const appBackendDir = path.join(PORTABLE_DIR, 'app', 'backend');
  fs.mkdirSync(appBackendDir, { recursive: true });
  copyFiltered(path.join(BACKEND_DIR, 'dist'), path.join(appBackendDir, 'dist'), () => false);
  copyFiltered(path.join(BACKEND_DIR, 'rules'), path.join(appBackendDir, 'rules'), () => false);
  copyFiltered(path.join(BACKEND_DIR, 'python'), path.join(appBackendDir, 'python'), (_p, entry) => {
    return entry.name === '.venv' || entry.name === '__pycache__' || entry.name.endsWith('.pyc');
  });
  fs.copyFileSync(
    path.join(BACKEND_DIR, 'package.json'),
    path.join(appBackendDir, 'package.json')
  );
  copyFiltered(
    path.join(BACKEND_DIR, 'node_modules'),
    path.join(appBackendDir, 'node_modules'),
    () => false
  );

  // 4. Copy compiled frontend bundle
  copyFiltered(
    path.join(FRONTEND_DIR, 'dist'),
    path.join(PORTABLE_DIR, 'app', 'frontend', 'dist'),
    () => false
  );

  // 5. Launcher scripts & desktop start shortcut helper
  const scriptsOut = path.join(PORTABLE_DIR, 'scripts');
  fs.mkdirSync(scriptsOut, { recursive: true });
  fs.copyFileSync(
    path.join(ROOT_DIR, 'scripts', 'desktop-launcher.mjs'),
    path.join(scriptsOut, 'desktop-launcher.mjs')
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

  if (SKIP_IEXPRESS) {
    log(`Portable folder staged at: ${PORTABLE_DIR} (--skip-iexpress set)`);
    return;
  }

  // 6. Zip portable folder into flat payload.zip for Windows built-in IExpress
  const payloadZip = path.join(STAGE_DIR, 'payload.zip');
  log('Creating payload.zip for Windows IExpress self-extractor...');
  run('tar.exe', ['-a', '-cf', payloadZip, '-C', RELEASE_DIR, 'KONE_Compliance_Tool']);

  const installAndRunCmd = [
    '@echo off',
    'setlocal',
    'set "INSTALL_DIR=%LOCALAPPDATA%\\KONE_Compliance_Tool"',
    'echo Installing KONE Compliance Tool to "%INSTALL_DIR%"...',
    'if exist "%INSTALL_DIR%" rmdir /s /q "%INSTALL_DIR%"',
    'mkdir "%INSTALL_DIR%"',
    'tar.exe -xf "%~dp0payload.zip" -C "%LOCALAPPDATA%"',
    'if errorlevel 1 (',
    '  echo ERROR: Extraction failed. Please close any running KONE Compliance Tool window and retry.',
    '  pause',
    '  exit /b 1',
    ')',
    'powershell -NoProfile -ExecutionPolicy Bypass -Command "$ws=New-Object -ComObject WScript.Shell; $s=$ws.CreateShortcut([Environment]::GetFolderPath(\'Desktop\')+\'\\KONE Compliance Tool.lnk\'); $s.TargetPath=\'%INSTALL_DIR%\\Start_KONE_Compliance_Tool.cmd\'; $s.WorkingDirectory=\'%INSTALL_DIR%\'; $s.Description=\'KONE Compliance Tool (Offline)\'; $s.Save()"',
    'echo Starting KONE Compliance Tool...',
    'start "" "%INSTALL_DIR%\\Start_KONE_Compliance_Tool.cmd"',
    'exit /b 0',
    '',
  ].join('\r\n');
  const installCmdPath = path.join(STAGE_DIR, 'install-and-run.cmd');
  fs.writeFileSync(installCmdPath, installAndRunCmd, 'utf8');

  const sedPath = path.join(STAGE_DIR, 'kone_setup.sed');
  buildIExpressSed(sedPath, payloadZip, installCmdPath, OUTPUT_EXE);

  log('Running iexpress.exe to build single-file setup EXE...');
  const res = spawnSync('iexpress.exe', ['/N', '/Q', sedPath], {
    stdio: 'inherit',
    windowsHide: true,
  });
  if (res.status !== 0 || !fs.existsSync(OUTPUT_EXE)) {
    throw new Error(
      `iexpress.exe failed (exit=${res.status}). Check ${sedPath} and payload size.`
    );
  }
  log(`SUCCESS: Built ${OUTPUT_EXE}`);
}

try {
  main();
} catch (err) {
  console.error('[package:exe] ERROR:', err instanceof Error ? err.message : String(err));
  process.exit(1);
}
