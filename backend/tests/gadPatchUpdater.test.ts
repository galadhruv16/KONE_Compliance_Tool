import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const BUILD_PATCH_SCRIPT = path.join(REPO_ROOT, 'scripts', 'build-app-patch.mjs');
const APPLY_PATCH_SCRIPT = path.join(REPO_ROOT, 'scripts', 'apply-patch.mjs');

describe('Lightweight App Patch Builder & Atomic Updater (DEC-025)', () => {
  it('builds a compact patch ZIP, applies atomically preserving runtime/node_modules, and blocks tampered/mismatched patches', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-patch-test-'));
    try {
      const patchZip = path.join(tmpRoot, 'KONE_Compliance_Tool_Patch.zip');
      const buildRes = spawnSync(
        process.execPath,
        [BUILD_PATCH_SCRIPT, '--skip-build', '--out', patchZip],
        { cwd: REPO_ROOT, encoding: 'utf8', windowsHide: true }
      );
      assert.equal(buildRes.status, 0, `build-app-patch failed: ${buildRes.stderr}`);

      const zipStat = await fs.stat(patchZip);
      assert.ok(zipStat.size > 10_000, 'Patch ZIP should be non-empty');
      assert.ok(
        zipStat.size < 15 * 1024 * 1024,
        `Patch ZIP should stay compact (< 15 MB), got ${(zipStat.size / (1024 * 1024)).toFixed(2)} MB`
      );
      const fh = await fs.open(patchZip, 'r');
      const magic = Buffer.alloc(4);
      try {
        await fh.read(magic, 0, 4, 0);
      } finally {
        await fh.close();
      }
      assert.deepEqual(
        magic,
        Buffer.from([0x50, 0x4b, 0x03, 0x04]),
        'Patch archive must be a genuine PKZIP file (PK\\x03\\x04)'
      );

      // Extract manifest to read matching runtime fingerprints
      const inspectDir = path.join(tmpRoot, 'inspect');
      await fs.mkdir(inspectDir, { recursive: true });
      const extRes =
        process.platform === 'win32'
          ? spawnSync('tar.exe', ['-xf', patchZip, '-C', inspectDir], { windowsHide: true })
          : spawnSync('unzip', ['-q', '-o', patchZip, '-d', inspectDir], { windowsHide: true });
      assert.equal(extRes.status, 0, 'Patch ZIP should extract cleanly');
      const manifest = JSON.parse(
        await fs.readFile(path.join(inspectDir, 'patch-manifest.json'), 'utf8')
      ) as {
        formatVersion: number;
        appVersion: string;
        rulePackVersion: string;
        backendDepsSha256: string;
        pythonReqsSha256: string;
        files: Record<string, string>;
      };
      assert.equal(manifest.formatVersion, 1);
      assert.ok(manifest.files['app/backend/dist/server.js']);
      assert.ok(manifest.files['app/frontend/dist/index.html']);
      assert.ok(manifest.files['scripts/apply-patch.mjs']);
      assert.ok(
        !Object.keys(manifest.files).some((k) => k.startsWith('runtime/') || k.includes('node_modules/')),
        'Patch must never contain runtime/ or node_modules/'
      );

      // Prepare mock installed app root with sentinels for runtime & node_modules
      const mockInstall = path.join(tmpRoot, 'mock-install');
      await fs.mkdir(path.join(mockInstall, 'runtime'), { recursive: true });
      await fs.mkdir(path.join(mockInstall, 'app', 'backend', 'node_modules'), { recursive: true });
      await fs.mkdir(path.join(mockInstall, 'app', 'backend', 'dist'), { recursive: true });
      await fs.mkdir(path.join(mockInstall, 'app', 'frontend', 'dist'), { recursive: true });
      await fs.mkdir(path.join(mockInstall, 'scripts'), { recursive: true });

      await fs.writeFile(path.join(mockInstall, 'runtime', 'node.exe'), 'RUNTIME_SENTINEL');
      await fs.writeFile(
        path.join(mockInstall, 'app', 'backend', 'node_modules', 'sentinel.txt'),
        'NODE_MODULES_SENTINEL'
      );
      await fs.writeFile(
        path.join(mockInstall, 'app', 'backend', 'dist', 'old.js'),
        'OLD_BACKEND_FILE'
      );
      await fs.writeFile(
        path.join(mockInstall, 'runtime-manifest.json'),
        JSON.stringify({
          formatVersion: 1,
          backendDepsSha256: manifest.backendDepsSha256,
          pythonReqsSha256: manifest.pythonReqsSha256,
        }),
        'utf8'
      );

      // 1. Happy path apply
      const applyOk = spawnSync(
        process.execPath,
        [APPLY_PATCH_SCRIPT, patchZip, '--yes', '--no-restart', '--no-stop', '--app-root', mockInstall],
        { encoding: 'utf8', windowsHide: true }
      );
      assert.equal(applyOk.status, 0, `apply-patch failed: ${applyOk.stderr}`);
      assert.equal(
        await fs.readFile(path.join(mockInstall, 'runtime', 'node.exe'), 'utf8'),
        'RUNTIME_SENTINEL'
      );
      assert.equal(
        await fs.readFile(
          path.join(mockInstall, 'app', 'backend', 'node_modules', 'sentinel.txt'),
          'utf8'
        ),
        'NODE_MODULES_SENTINEL'
      );
      assert.equal(
        await fs
          .access(path.join(mockInstall, 'app', 'backend', 'dist', 'old.js'))
          .then(() => true)
          .catch(() => false),
        false,
        'Stale dist file should be replaced by directory swap'
      );
      assert.ok(
        await fs
          .access(path.join(mockInstall, 'app', 'backend', 'dist', 'server.js'))
          .then(() => true)
          .catch(() => false)
      );
      const assetsDir = path.join(mockInstall, 'app', 'frontend', 'dist', 'assets');
      const assetFiles = (await fs.readdir(assetsDir)).filter((name) => name.endsWith('.js'));
      assert.ok(assetFiles.length > 0, 'Expected at least one built frontend JS bundle');
      for (const fileName of assetFiles) {
        const bundleText = await fs.readFile(path.join(assetsDir, fileName), 'utf8');
        assert.equal(
          bundleText.includes('http://localhost:5050'),
          false,
          `Production bundle ${fileName} must not hardcode http://localhost:5050`
        );
      }
      const versionInfo = JSON.parse(
        await fs.readFile(path.join(mockInstall, 'app-version.json'), 'utf8')
      ) as { appVersion: string; rulePackVersion: string };
      assert.equal(versionInfo.appVersion, manifest.appVersion);
      assert.equal(versionInfo.rulePackVersion, manifest.rulePackVersion);

      // 2. Tampered file inside patch ZIP must fail SHA-256 verification without touching mockInstall
      const tamperedDir = path.join(tmpRoot, 'tampered');
      await fs.cp(inspectDir, tamperedDir, { recursive: true });
      await fs.writeFile(
        path.join(tamperedDir, 'app', 'backend', 'package.json'),
        '{"tampered":true}'
      );
      const tamperedZip = path.join(tmpRoot, 'tampered.zip');
      const rezipRes =
        process.platform === 'win32'
          ? spawnSync(
              'tar.exe',
              ['-a', '-cf', tamperedZip, '-C', tamperedDir, 'app', 'scripts', 'patch-manifest.json'],
              { windowsHide: true }
            )
          : spawnSync(
              'zip',
              ['-r', '-q', tamperedZip, 'app', 'scripts', 'patch-manifest.json'],
              { cwd: tamperedDir, windowsHide: true }
            );
      assert.equal(rezipRes.status, 0);

      const originalPkg = await fs.readFile(
        path.join(mockInstall, 'app', 'backend', 'package.json'),
        'utf8'
      );
      const applyTampered = spawnSync(
        process.execPath,
        [APPLY_PATCH_SCRIPT, tamperedZip, '--yes', '--no-restart', '--no-stop', '--app-root', mockInstall],
        { encoding: 'utf8', windowsHide: true }
      );
      assert.notEqual(applyTampered.status, 0, 'Tampered patch must be rejected');
      assert.ok(applyTampered.stderr.includes('SHA-256 mismatch'));
      assert.equal(
        await fs.readFile(path.join(mockInstall, 'app', 'backend', 'package.json'), 'utf8'),
        originalPkg
      );

      // 3. Mismatched pythonReqsSha256 must fail loudly and leave installation intact
      await fs.writeFile(
        path.join(mockInstall, 'runtime-manifest.json'),
        JSON.stringify({
          formatVersion: 1,
          backendDepsSha256: manifest.backendDepsSha256,
          pythonReqsSha256: '0'.repeat(64),
        }),
        'utf8'
      );
      const applyMismatch = spawnSync(
        process.execPath,
        [APPLY_PATCH_SCRIPT, patchZip, '--yes', '--no-restart', '--no-stop', '--app-root', mockInstall],
        { encoding: 'utf8', windowsHide: true }
      );
      assert.notEqual(applyMismatch.status, 0, 'Dependency mismatch must be rejected');
      assert.ok(applyMismatch.stderr.includes('Python packages changed'));
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });
});
