import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  collectFilesRecursive,
  computeBackendDepsSha256,
  computePythonReqsSha256,
  sha256File,
} from './runtime-fingerprint.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const BACKEND_DIR = path.join(ROOT_DIR, 'backend');
const FRONTEND_DIR = path.join(ROOT_DIR, 'frontend');
const RELEASE_DIR = path.join(ROOT_DIR, 'release');

const PATCH_SCRIPTS = [
  'desktop-launcher.mjs',
  'stop-running-instance.mjs',
  'create-shortcut.vbs',
  'runtime-fingerprint.mjs',
  'apply-patch.mjs',
];

function log(msg) {
  console.log(`[package:patch] ${msg}`);
}

function parseArgs(argv) {
  let skipBuild = false;
  let outPath = path.join(RELEASE_DIR, 'KONE_Compliance_Tool_Patch.zip');
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--skip-build') {
      skipBuild = true;
    } else if (arg === '--out' && argv[i + 1]) {
      outPath = path.resolve(argv[i + 1]);
      i += 1;
    }
  }
  return { skipBuild, outPath };
}

function copyFiltered(src, dest, shouldSkip = () => false) {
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

function readAppAndRuleVersions() {
  let appVersion = '0.1.0';
  let rulePackVersion = 'unknown';
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(BACKEND_DIR, 'package.json'), 'utf8'));
    if (typeof pkg.version === 'string' && pkg.version.trim()) appVersion = pkg.version.trim();
  } catch {
    // Fallback
  }
  try {
    const rules = JSON.parse(
      fs.readFileSync(path.join(BACKEND_DIR, 'rules', 'gad-rules.v1.json'), 'utf8')
    );
    if (typeof rules.version === 'string' && rules.version.trim()) {
      rulePackVersion = rules.version.trim();
    }
  } catch {
    // Fallback
  }
  return { appVersion, rulePackVersion };
}

function main() {
  const { skipBuild, outPath } = parseArgs(process.argv.slice(2));

  if (!skipBuild) {
    log('Running backend & frontend production build...');
    const buildRes = spawnSync(
      process.execPath,
      [path.join(ROOT_DIR, 'scripts', 'bootstrap.mjs'), '--build-only'],
      { cwd: ROOT_DIR, stdio: 'inherit', windowsHide: true }
    );
    if (buildRes.status !== 0) {
      throw new Error(`Build failed (exit=${buildRes.status}).`);
    }
  }

  const requiredDirs = [
    path.join(BACKEND_DIR, 'dist'),
    path.join(BACKEND_DIR, 'python'),
    path.join(BACKEND_DIR, 'rules'),
    path.join(FRONTEND_DIR, 'dist'),
  ];
  for (const dir of requiredDirs) {
    if (!fs.existsSync(dir)) {
      throw new Error(`Missing build directory: ${dir}. Run without --skip-build.`);
    }
  }

  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kone-patch-stage-'));
  try {
    const appBackendOut = path.join(stageDir, 'app', 'backend');
    fs.mkdirSync(appBackendOut, { recursive: true });

    copyFiltered(path.join(BACKEND_DIR, 'dist'), path.join(appBackendOut, 'dist'));
    copyFiltered(path.join(BACKEND_DIR, 'rules'), path.join(appBackendOut, 'rules'));
    copyFiltered(
      path.join(BACKEND_DIR, 'python'),
      path.join(appBackendOut, 'python'),
      (_p, entry) => {
        return entry.name === '.venv' || entry.name === '__pycache__' || entry.name.endsWith('.pyc');
      }
    );
    fs.copyFileSync(
      path.join(BACKEND_DIR, 'package.json'),
      path.join(appBackendOut, 'package.json')
    );

    copyFiltered(
      path.join(FRONTEND_DIR, 'dist'),
      path.join(stageDir, 'app', 'frontend', 'dist')
    );

    const scriptsOut = path.join(stageDir, 'scripts');
    fs.mkdirSync(scriptsOut, { recursive: true });
    for (const scriptName of PATCH_SCRIPTS) {
      const srcScript = path.join(ROOT_DIR, 'scripts', scriptName);
      if (!fs.existsSync(srcScript)) {
        throw new Error(`Missing script for patch: ${srcScript}`);
      }
      fs.copyFileSync(srcScript, path.join(scriptsOut, scriptName));
    }

    const filesMap = {};
    for (const { relPosix, fullPath } of collectFilesRecursive(stageDir)) {
      filesMap[relPosix] = sha256File(fullPath);
    }

    const { appVersion, rulePackVersion } = readAppAndRuleVersions();
    const manifest = {
      formatVersion: 1,
      appVersion,
      rulePackVersion,
      builtAt: new Date().toISOString(),
      backendDepsSha256: computeBackendDepsSha256(BACKEND_DIR),
      pythonReqsSha256: computePythonReqsSha256(path.join(BACKEND_DIR, 'python')),
      files: filesMap,
    };
    fs.writeFileSync(
      path.join(stageDir, 'patch-manifest.json'),
      JSON.stringify(manifest, null, 2),
      'utf8'
    );

    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.rmSync(outPath, { force: true });

    if (process.platform === 'win32') {
      const tarRes = spawnSync(
        'tar.exe',
        ['-a', '-cf', outPath, '-C', stageDir, 'app', 'scripts', 'patch-manifest.json'],
        { stdio: 'inherit', windowsHide: true }
      );
      if (tarRes.status !== 0 || !fs.existsSync(outPath)) {
        throw new Error(`Failed to create patch archive (exit=${tarRes.status}).`);
      }
    } else {
      const zipRes = spawnSync(
        'zip',
        ['-r', '-q', outPath, 'app', 'scripts', 'patch-manifest.json'],
        { cwd: stageDir, stdio: 'inherit', windowsHide: true }
      );
      if (zipRes.error?.code === 'ENOENT') {
        const pyScript = [
          'import os, sys, zipfile',
          'stage_dir, out_path = sys.argv[1], sys.argv[2]',
          'roots = sys.argv[3:]',
          'with zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:',
          '    for root_name in roots:',
          '        full_root = os.path.join(stage_dir, root_name)',
          '        if os.path.isfile(full_root):',
          '            zf.write(full_root, arcname=root_name.replace(os.sep, "/"))',
          '        elif os.path.isdir(full_root):',
          '            for dirpath, _dirnames, filenames in os.walk(full_root):',
          '                for fname in sorted(filenames):',
          '                    fpath = os.path.join(dirpath, fname)',
          '                    rel = os.path.relpath(fpath, stage_dir).replace(os.sep, "/")',
          '                    zf.write(fpath, arcname=rel)',
        ].join('\n');
        const pyRes = spawnSync(
          'python3',
          ['-c', pyScript, stageDir, outPath, 'app', 'scripts', 'patch-manifest.json'],
          { stdio: 'inherit', windowsHide: true }
        );
        if (pyRes.status !== 0 || !fs.existsSync(outPath)) {
          throw new Error(`Failed to create patch archive via python3 zipfile (exit=${pyRes.status}).`);
        }
      } else if (zipRes.status !== 0 || !fs.existsSync(outPath)) {
        throw new Error(`Failed to create patch archive via zip (exit=${zipRes.status}).`);
      }
    }

    const sizeMb = (fs.statSync(outPath).size / (1024 * 1024)).toFixed(2);
    const digest = sha256File(outPath);
    log(`SUCCESS: Built ${outPath}`);
    log(`Version   : v${appVersion} (rulePack ${rulePackVersion})`);
    log(`Files     : ${Object.keys(filesMap).length}`);
    log(`Size      : ${sizeMb} MB`);
    log(`SHA-256   : ${digest}`);
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}

try {
  main();
} catch (err) {
  console.error('[package:patch] ERROR:', err instanceof Error ? err.message : String(err));
  process.exit(1);
}
