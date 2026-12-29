import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function sha256File(filePath) {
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

export function sha256String(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

export function computeBackendDepsSha256(backendDir) {
  const pkgPath = path.join(backendDir, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const declaredDeps = Object.entries(pkg.dependencies ?? {}).sort(([a], [b]) =>
    a.localeCompare(b)
  );

  const lockVersions = [];
  const lockPath = path.join(backendDir, 'package-lock.json');
  if (fs.existsSync(lockPath)) {
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    if (lock && typeof lock.packages === 'object' && lock.packages !== null) {
      for (const [pkgKey, meta] of Object.entries(lock.packages)) {
        if (!pkgKey || !meta || meta.dev === true) continue;
        lockVersions.push([pkgKey, meta.version ?? '']);
      }
      lockVersions.sort(([a], [b]) => a.localeCompare(b));
    }
  }

  return sha256String(
    JSON.stringify({
      dependencies: declaredDeps,
      lockProd: lockVersions,
    })
  );
}

export function computePythonReqsSha256(pythonDir) {
  const reqPath = path.join(pythonDir, 'requirements.txt');
  const raw = fs.readFileSync(reqPath, 'utf8');
  const normalized = raw
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
    .join('\n');
  return sha256String(normalized);
}

export function collectFilesRecursive(rootDir, baseDir = rootDir) {
  const out = [];
  if (!fs.existsSync(rootDir)) return out;
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const fullPath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFilesRecursive(fullPath, baseDir));
    } else if (entry.isFile()) {
      const relPosix = path.relative(baseDir, fullPath).split(path.sep).join('/');
      out.push({ relPosix, fullPath });
    }
  }
  out.sort((a, b) => a.relPosix.localeCompare(b.relPosix));
  return out;
}
