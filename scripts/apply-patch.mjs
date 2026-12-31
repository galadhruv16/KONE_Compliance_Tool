import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { sha256File } from './runtime-fingerprint.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const ALLOWED_DIR_PREFIXES = [
  'app/backend/dist/',
  'app/backend/python/',
  'app/backend/rules/',
  'app/frontend/dist/',
  'scripts/',
];
const ALLOWED_EXACT_FILES = new Set(['app/backend/package.json']);
const SWAP_DIRS = [
  'app/backend/dist',
  'app/backend/python',
  'app/backend/rules',
  'app/frontend/dist',
];

function log(msg) {
  console.log(`[apply-patch] ${msg}`);
}

function parseArgs(argv) {
  let zipPath = null;
  let yes = false;
  let noRestart = false;
  let noStop = false;
  let force = false;
  let appRoot = path.resolve(__dirname, '..');

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--yes' || arg === '-y') {
      yes = true;
    } else if (arg === '--no-restart') {
      noRestart = true;
    } else if (arg === '--no-stop') {
      noStop = true;
    } else if (arg === '--force') {
      force = true;
    } else if (arg === '--app-root' && argv[i + 1]) {
      appRoot = path.resolve(argv[i + 1]);
      i += 1;
    } else if (!arg.startsWith('-') && !zipPath) {
      zipPath = path.resolve(arg);
    }
  }
  return { zipPath, yes, noRestart, noStop, force, appRoot };
}

function findLatestPatchZip() {
  const home = os.homedir();
  const searchDirs = [
    path.join(home, 'Downloads'),
    path.join(home, 'Desktop'),
    process.cwd(),
  ];
  const candidates = [];
  for (const dir of searchDirs) {
    if (!fs.existsSync(dir)) continue;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (!/^KONE_Compliance_Tool_Patch.*\.zip$/i.test(entry.name)) continue;
      const fullPath = path.join(dir, entry.name);
      try {
        const st = fs.statSync(fullPath);
        candidates.push({ fullPath, mtimeMs: st.mtimeMs });
      } catch {
        // Ignore unreadable file
      }
    }
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return candidates[0].fullPath;
}

function isSafeAllowedPatchPath(relPosix) {
  if (typeof relPosix !== 'string' || !relPosix) return false;
  if (relPosix.includes('\\') || relPosix.startsWith('/') || /^[A-Za-z]:/.test(relPosix)) {
    return false;
  }
  const parts = relPosix.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return false;
  if (relPosix.includes('node_modules/') || relPosix.startsWith('runtime/')) return false;
  if (ALLOWED_EXACT_FILES.has(relPosix)) return true;
  return ALLOWED_DIR_PREFIXES.some((prefix) => relPosix.startsWith(prefix));
}

function promptConfirm(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      const trimmed = (answer || '').trim().toLowerCase();
      resolve(trimmed === '' || trimmed === 'y' || trimmed === 'yes');
    });
  });
}

function renameSyncWithRetry(src, dest) {
  const maxAttempts = 6;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      fs.renameSync(src, dest);
      return;
    } catch (err) {
      if ((err?.code === 'EBUSY' || err?.code === 'EPERM') && attempt < maxAttempts) {
        const waitMs = 150 * attempt;
        const end = Date.now() + waitMs;
        while (Date.now() < end) {
          // Brief synchronous backoff for Windows AV/handle release
        }
        continue;
      }
      throw err;
    }
  }
}

function extractPatchZip(zipPath, destDir) {
  if (process.platform === 'win32') {
    const res = spawnSync('tar.exe', ['-xf', zipPath, '-C', destDir], {
      stdio: 'inherit',
      windowsHide: true,
    });
    if (res.status !== 0) {
      throw new Error(`Failed to extract patch archive (exit=${res.status}).`);
    }
    return;
  }

  const unzipRes = spawnSync('unzip', ['-q', '-o', zipPath, '-d', destDir], {
    stdio: 'inherit',
    windowsHide: true,
  });
  if (unzipRes.error?.code === 'ENOENT') {
    const pyRes = spawnSync('python3', ['-m', 'zipfile', '-e', zipPath, destDir], {
      stdio: 'inherit',
      windowsHide: true,
    });
    if (pyRes.status !== 0) {
      throw new Error(`Failed to extract patch archive via python3 zipfile (exit=${pyRes.status}).`);
    }
    return;
  }
  if (unzipRes.status !== 0) {
    throw new Error(`Failed to extract patch archive via unzip (exit=${unzipRes.status}).`);
  }
}

function stopRunningApp(appRoot) {
  const stopScript = path.join(appRoot, 'scripts', 'stop-running-instance.mjs');
  if (!fs.existsSync(stopScript)) return;
  log('Stopping any running KONE Compliance Tool instance...');
  spawnSync(process.execPath, [stopScript], {
    stdio: 'inherit',
    windowsHide: true,
    timeout: 15000,
  });
}

function validateExtractedPatch(stageDir) {
  const manifestPath = path.join(stageDir, 'patch-manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error('Invalid patch archive: missing patch-manifest.json.');
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (manifest?.formatVersion !== 1 || !manifest.files || typeof manifest.files !== 'object') {
    throw new Error('Invalid patch-manifest.json format.');
  }
  const entries = Object.entries(manifest.files);
  if (entries.length === 0) {
    throw new Error('Patch manifest contains no files.');
  }

  for (const [relPosix, expectedHash] of entries) {
    if (!isSafeAllowedPatchPath(relPosix)) {
      throw new Error(`Patch contains disallowed or unsafe path: ${relPosix}`);
    }
    if (typeof expectedHash !== 'string' || !/^[a-f0-9]{64}$/i.test(expectedHash)) {
      throw new Error(`Patch contains invalid SHA-256 entry for: ${relPosix}`);
    }
    const targetPath = path.join(stageDir, ...relPosix.split('/'));
    if (!fs.existsSync(targetPath) || !fs.statSync(targetPath).isFile()) {
      throw new Error(`Patch is missing declared file: ${relPosix}`);
    }
    const actualHash = sha256File(targetPath);
    if (actualHash.toLowerCase() !== expectedHash.toLowerCase()) {
      throw new Error(`SHA-256 mismatch for ${relPosix} — patch appears corrupt or tampered.`);
    }
  }

  return manifest;
}

function checkRuntimeCompatibility(appRoot, manifest, force) {
  const runtimeManifestPath = path.join(appRoot, 'runtime-manifest.json');
  if (!fs.existsSync(runtimeManifestPath)) {
    return;
  }
  const runtime = JSON.parse(fs.readFileSync(runtimeManifestPath, 'utf8'));
  const nodeMismatch =
    runtime.backendDepsSha256 &&
    manifest.backendDepsSha256 &&
    runtime.backendDepsSha256 !== manifest.backendDepsSha256;
  const pyMismatch =
    runtime.pythonReqsSha256 &&
    manifest.pythonReqsSha256 &&
    runtime.pythonReqsSha256 !== manifest.pythonReqsSha256;

  if ((nodeMismatch || pyMismatch) && !force) {
    const reasons = [];
    if (nodeMismatch) reasons.push('backend Node dependencies changed');
    if (pyMismatch) reasons.push('Python packages changed');
    throw new Error(
      `This patch cannot be applied directly because ${reasons.join(' and ')}. ` +
        'Install the full KONE_Compliance_Tool_Setup.exe instead (your saved workspaces remain intact).'
    );
  }
}

function applyPatchAtomically(appRoot, stageDir, manifest) {
  const nonce = crypto.randomBytes(4).toString('hex');
  const dirSwaps = [];

  // 1. Directory swaps (dist, python, rules, frontend/dist — preserves node_modules & runtime)
  for (const relDir of SWAP_DIRS) {
    const stagedDir = path.join(stageDir, ...relDir.split('/'));
    if (!fs.existsSync(stagedDir)) continue;
    const targetDir = path.join(appRoot, ...relDir.split('/'));
    dirSwaps.push({
      staged: stagedDir,
      target: targetDir,
      backup: `${targetDir}.${nonce}.bak`,
      hadTarget: false,
      touched: false,
      isDir: true,
    });
  }

  // 2. Individual file swaps (app/backend/package.json and scripts/*)
  const fileTargets = Object.keys(manifest.files).filter(
    (rel) => ALLOWED_EXACT_FILES.has(rel) || rel.startsWith('scripts/')
  );
  const fileSwaps = [];
  for (const relFile of fileTargets) {
    const stagedFile = path.join(stageDir, ...relFile.split('/'));
    const targetFile = path.join(appRoot, ...relFile.split('/'));
    const tempCopy = `${targetFile}.${nonce}.tmp`;
    fs.mkdirSync(path.dirname(targetFile), { recursive: true });
    fs.copyFileSync(stagedFile, tempCopy);
    fileSwaps.push({
      staged: tempCopy,
      target: targetFile,
      backup: `${targetFile}.${nonce}.bak`,
      hadTarget: false,
      touched: false,
      isDir: false,
    });
  }

  // Move staged dirs to sibling temp dirs on same drive as appRoot so renameSync is atomic
  const allSwaps = [];
  for (const sw of dirSwaps) {
    const siblingTmp = `${sw.target}.${nonce}.new`;
    fs.mkdirSync(path.dirname(sw.target), { recursive: true });
    fs.cpSync(sw.staged, siblingTmp, { recursive: true });
    allSwaps.push({ ...sw, staged: siblingTmp });
  }
  allSwaps.push(...fileSwaps);

  let committed = false;
  try {
    for (const sw of allSwaps) {
      sw.hadTarget = fs.existsSync(sw.target);
      if (sw.hadTarget) {
        fs.rmSync(sw.backup, { recursive: true, force: true });
        renameSyncWithRetry(sw.target, sw.backup);
      }
      sw.touched = true;
      renameSyncWithRetry(sw.staged, sw.target);
    }

    const versionInfo = {
      appVersion: manifest.appVersion,
      rulePackVersion: manifest.rulePackVersion,
      patchBuiltAt: manifest.builtAt,
      appliedAt: new Date().toISOString(),
    };
    fs.writeFileSync(
      path.join(appRoot, 'app-version.json'),
      JSON.stringify(versionInfo, null, 2),
      'utf8'
    );
    committed = true;
  } catch (err) {
    // Roll back every touched swap in reverse order
    for (const sw of [...allSwaps].reverse()) {
      if (!sw.touched) continue;
      try {
        fs.rmSync(sw.target, { recursive: true, force: true });
      } catch {
        // Best-effort rollback
      }
      if (sw.hadTarget && fs.existsSync(sw.backup)) {
        try {
          renameSyncWithRetry(sw.backup, sw.target);
        } catch {
          // Leave backup intact if rollback rename fails
        }
      }
    }
    throw err;
  } finally {
    for (const sw of allSwaps) {
      if (!committed) {
        fs.rmSync(sw.staged, { recursive: true, force: true });
      }
      if (committed) {
        fs.rmSync(sw.backup, { recursive: true, force: true });
      }
    }
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const resolvedZip = opts.zipPath || findLatestPatchZip();
  if (!resolvedZip || !fs.existsSync(resolvedZip)) {
    throw new Error(
      'No patch ZIP found. Drag and drop KONE_Compliance_Tool_Patch.zip onto Apply_Update.cmd, ' +
        'or save it to your Downloads/Desktop folder and run Apply_Update.cmd.'
    );
  }

  log(`Patch file : ${resolvedZip}`);
  log(`App root   : ${opts.appRoot}`);

  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kone-apply-patch-'));
  try {
    extractPatchZip(resolvedZip, stageDir);
    const manifest = validateExtractedPatch(stageDir);
    checkRuntimeCompatibility(opts.appRoot, manifest, opts.force);

    log(
      `Verified ${Object.keys(manifest.files).length} files (v${manifest.appVersion}, rulePack ${manifest.rulePackVersion}, built ${manifest.builtAt}).`
    );

    if (!opts.yes) {
      const ok = await promptConfirm(
        `Apply update v${manifest.appVersion} now? Your saved projects will be preserved. [Y/n]: `
      );
      if (!ok) {
        log('Update cancelled.');
        return;
      }
    }

    if (!opts.noStop) {
      stopRunningApp(opts.appRoot);
    }

    applyPatchAtomically(opts.appRoot, stageDir, manifest);
    log(`SUCCESS: Updated KONE Compliance Tool to v${manifest.appVersion}.`);
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }

  if (!opts.noRestart) {
    const startCmd = path.join(opts.appRoot, 'Start_KONE_Compliance_Tool.cmd');
    if (fs.existsSync(startCmd)) {
      log('Launching KONE Compliance Tool...');
      spawn('cmd.exe', ['/c', 'start', '', startCmd], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      }).unref();
    }
  }
}

main().catch((err) => {
  console.error('[apply-patch] ERROR:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
