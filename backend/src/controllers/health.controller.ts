import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { Request, Response } from 'express';

const execFileAsync = promisify(execFile);
import { getLogFilePath, getRecentLogs } from '../logging/logger.js';
import { getRulePack } from '../services/gads/rulePack.js';
import { resolveVisionRuntimeStatus } from '../services/gads/visionConfig.js';
import {
  getMinFreeDiskBytes,
  resolveDefaultWorkspacesDir,
} from '../services/gads/workspace/filesystem.js';
import { ApiResponse, HealthResponse } from '../types/api.js';

const PROBE_CACHE_TTL_MS = 5 * 60 * 1000;
const REQUIRED_PY_MODULES = ['fitz', 'cv2', 'numpy', 'ezdxf', 'rapidocr', 'onnxruntime'] as const;

let cachedAppVersion: string | null = null;

function getAppVersion(): string {
  if (cachedAppVersion) return cachedAppVersion;
  try {
    const pkgPath = path.resolve(__dirname, '../../package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
    cachedAppVersion = typeof pkg.version === 'string' && pkg.version.trim() ? pkg.version.trim() : '0.1.0';
  } catch {
    cachedAppVersion = '0.1.0';
  }
  return cachedAppVersion;
}

function resolvePythonPath(): string | null {
  if (process.env.GAD_PYTHON_PATH?.trim()) {
    const p = process.env.GAD_PYTHON_PATH.trim();
    return fs.existsSync(p) ? p : null;
  }
  const backendRoot = path.resolve(__dirname, '../../');
  const winVenv = path.join(backendRoot, 'python', '.venv', 'Scripts', 'python.exe');
  if (fs.existsSync(winVenv)) return winVenv;
  const posixVenv = path.join(backendRoot, 'python', '.venv', 'bin', 'python');
  if (fs.existsSync(posixVenv)) return posixVenv;
  return null;
}

function checkOdaReady(): boolean {
  const envOda = process.env.DWG_ODA_CONVERTER_PATH?.trim();
  if (envOda && fs.existsSync(envOda)) return true;
  if (process.platform === 'win32') {
    for (const root of ['C:\\Program Files\\ODA', 'C:\\Program Files (x86)\\ODA']) {
      try {
        if (!fs.existsSync(root)) continue;
        for (const entry of fs.readdirSync(root)) {
          if (fs.existsSync(path.join(root, entry, 'ODAFileConverter.exe'))) {
            return true;
          }
        }
      } catch {
        // Ignore inaccessible dirs
      }
    }
  }
  const pathEntries = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathEntries) {
    for (const exe of process.platform === 'win32'
      ? ['ODAFileConverter.exe', 'ODAFileConverter']
      : ['ODAFileConverter']) {
      try {
        if (fs.statSync(path.join(dir, exe)).isFile()) return true;
      } catch {
        // Continue
      }
    }
  }
  return false;
}

function checkAutoCadReady(): boolean {
  const envAcad = process.env.DWG_AUTOCAD_CONSOLE_PATH?.trim();
  if (envAcad && fs.existsSync(envAcad)) return true;
  if (process.platform === 'win32') {
    for (const root of ['C:\\Program Files\\Autodesk', 'C:\\Program Files (x86)\\Autodesk']) {
      try {
        if (!fs.existsSync(root)) continue;
        for (const entry of fs.readdirSync(root)) {
          if (!/^AutoCAD/i.test(entry)) continue;
          if (fs.existsSync(path.join(root, entry, 'accoreconsole.exe'))) {
            return true;
          }
        }
      } catch {
        // Ignore inaccessible dirs
      }
    }
  }
  const pathEntries = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathEntries) {
    for (const exe of process.platform === 'win32'
      ? ['accoreconsole.exe', 'accoreconsole']
      : ['accoreconsole']) {
      try {
        if (fs.statSync(path.join(dir, exe)).isFile()) return true;
      } catch {
        // Continue
      }
    }
  }
  return false;
}

function checkProgeCadReady(): boolean {
  const envPcad = process.env.DWG_PROGECAD_CONVERTER_PATH?.trim();
  if (envPcad && fs.existsSync(envPcad)) return true;
  if (process.platform === 'win32') {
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
          if (
            fs.existsSync(path.join(root, entry, 'BimConverter', 'OdCopyEx.exe')) ||
            fs.existsSync(path.join(root, entry, 'OdCopyEx.exe'))
          ) {
            return true;
          }
        }
      } catch {
        // Ignore inaccessible dirs
      }
    }
  }
  const pathEntries = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathEntries) {
    for (const exe of process.platform === 'win32'
      ? ['OdCopyEx.exe', 'OdCopyEx']
      : ['OdCopyEx']) {
      try {
        if (fs.statSync(path.join(dir, exe)).isFile()) return true;
      } catch {
        // Continue
      }
    }
  }
  return false;
}

type DwgConverterBackend = 'oda' | 'autocad' | 'progecad' | 'none';

function resolveDwgConverterStatus(): {
  odaReady: boolean;
  autocadReady: boolean;
  progecadReady: boolean;
  dwgConverterReady: boolean;
  dwgConverterBackend: DwgConverterBackend;
} {
  const odaReady = checkOdaReady();
  const autocadReady = checkAutoCadReady();
  const progecadReady = checkProgeCadReady();
  const pref = (process.env.DWG_CONVERTER_BACKEND ?? 'auto').trim().toLowerCase();
  const explicitOda = Boolean(process.env.DWG_ODA_CONVERTER_PATH?.trim());
  const explicitAcad = Boolean(process.env.DWG_AUTOCAD_CONSOLE_PATH?.trim());
  const explicitPcad = Boolean(process.env.DWG_PROGECAD_CONVERTER_PATH?.trim());

  let dwgConverterBackend: DwgConverterBackend = 'none';
  if (pref === 'progecad') {
    dwgConverterBackend = progecadReady ? 'progecad' : 'none';
  } else if (pref === 'autocad') {
    dwgConverterBackend = autocadReady ? 'autocad' : 'none';
  } else if (pref === 'oda') {
    dwgConverterBackend = odaReady ? 'oda' : 'none';
  } else if (explicitOda && !explicitAcad && !explicitPcad && odaReady) {
    dwgConverterBackend = 'oda';
  } else if (explicitAcad && !explicitOda && !explicitPcad && autocadReady) {
    dwgConverterBackend = 'autocad';
  } else if (explicitPcad && !explicitOda && !explicitAcad && progecadReady) {
    dwgConverterBackend = 'progecad';
  } else if (odaReady) {
    dwgConverterBackend = 'oda';
  } else if (autocadReady) {
    dwgConverterBackend = 'autocad';
  } else if (progecadReady) {
    dwgConverterBackend = 'progecad';
  }

  return {
    odaReady,
    autocadReady,
    progecadReady,
    dwgConverterReady: dwgConverterBackend !== 'none',
    dwgConverterBackend,
  };
}

export interface EngineHealthProbe {
  pythonReady: boolean;
  rapidOcrReady: boolean;
  odaReady: boolean;
  autocadReady: boolean;
  progecadReady: boolean;
  dwgConverterReady: boolean;
  dwgConverterBackend: DwgConverterBackend;
  modelCached: boolean;
  missingModules: string[];
  pythonVersion: string | null;
  diskFreeMb: number | null;
  diskOk: boolean;
  issues: string[];
  probedAt: string;
}

let cachedProbe: { value: EngineHealthProbe; expiresAt: number } | null = null;
let pendingProbe: Promise<EngineHealthProbe> | null = null;

export function resetEngineHealthCache(): void {
  cachedProbe = null;
  pendingProbe = null;
}

function resolveDefaultProjectsDirForHealth(): string {
  if (process.env.KONE_PROJECTS_DIR?.trim()) {
    return path.resolve(process.env.KONE_PROJECTS_DIR.trim());
  }
  if (process.env.KONE_APP_DATA_DIR?.trim()) {
    return path.resolve(process.env.KONE_APP_DATA_DIR.trim(), 'projects');
  }
  return path.resolve(__dirname, '../../../projects');
}

function checkDirFreeSpace(targetDir: string): { diskFreeMb: number | null; diskOk: boolean } {
  try {
    fs.mkdirSync(targetDir, { recursive: true });
    const stats = fs.statfsSync(targetDir);
    const freeBytes = Number(stats.bavail) * Number(stats.bsize);
    if (!Number.isFinite(freeBytes) || freeBytes < 0) {
      return { diskFreeMb: null, diskOk: true };
    }
    const diskFreeMb = Math.floor(freeBytes / (1024 * 1024));
    const diskOk = freeBytes >= getMinFreeDiskBytes();
    return { diskFreeMb, diskOk };
  } catch {
    return { diskFreeMb: null, diskOk: true };
  }
}

function checkDiskSpace(): { diskFreeMb: number | null; diskOk: boolean } {
  const ws = checkDirFreeSpace(resolveDefaultWorkspacesDir());
  const prj = checkDirFreeSpace(resolveDefaultProjectsDirForHealth());
  const freeCandidates = [ws.diskFreeMb, prj.diskFreeMb].filter(
    (v): v is number => v !== null
  );
  return {
    diskFreeMb: freeCandidates.length > 0 ? Math.min(...freeCandidates) : null,
    diskOk: ws.diskOk && prj.diskOk,
  };
}

export async function probeEngineHealth(forceRefresh = false): Promise<EngineHealthProbe> {
  const now = Date.now();
  if (!forceRefresh && cachedProbe && now < cachedProbe.expiresAt) {
    return cachedProbe.value;
  }
  if (!forceRefresh && pendingProbe) {
    return pendingProbe;
  }

  const runProbe = async (): Promise<EngineHealthProbe> => {
    const issues: string[] = [];
    const pythonExe = resolvePythonPath();
    let pythonReady = false;
    let rapidOcrReady = false;
    let modelCached = false;
    let missingModules: string[] = [];
    let pythonVersion: string | null = null;

    if (!pythonExe) {
      issues.push('Local Python OCR runtime was not found.');
    } else {
      const probeScript = [
        'import importlib.util, json, sys',
        'from pathlib import Path',
        `mods = ${JSON.stringify(REQUIRED_PY_MODULES)}`,
        'missing = [m for m in mods if importlib.util.find_spec(m) is None]',
        'model_cached = False',
        'if "rapidocr" not in missing:',
        '    import rapidocr as r',
        '    models_dir = Path(r.__file__).resolve().parent / "models"',
        '    model_cached = bool(list(models_dir.glob("*en_PP-OCR*rec*.onnx")))',
        'print(json.dumps({"py": sys.version.split()[0], "missing": missing, "modelCached": model_cached}))',
      ].join('\n');

      const childEnv: NodeJS.ProcessEnv = {
        ...process.env,
        PYTHONNOUSERSITE: '1',
        PYTHONUTF8: '1',
      };
      delete childEnv.PYTHONPATH;
      delete childEnv.PYTHONHOME;

      try {
        const { stdout } = await execFileAsync(pythonExe, ['-E', '-s', '-c', probeScript], {
          encoding: 'utf8',
          timeout: 15_000,
          windowsHide: true,
          env: childEnv,
        });
        if (stdout) {
          const parsed = JSON.parse(stdout.trim()) as {
            py?: string;
            missing?: string[];
            modelCached?: boolean;
          };
          pythonReady = true;
          pythonVersion = typeof parsed.py === 'string' ? parsed.py : null;
          missingModules = Array.isArray(parsed.missing) ? parsed.missing : [];
          modelCached = Boolean(parsed.modelCached);
          rapidOcrReady = missingModules.length === 0 && modelCached;

          if (missingModules.length > 0) {
            issues.push(`Missing Python packages: ${missingModules.join(', ')}.`);
          }
          if (!modelCached) {
            issues.push('RapidOCR English PP-OCRv5 model is not cached offline.');
          }
        } else {
          issues.push('Python runtime probe returned invalid output.');
        }
      } catch {
        issues.push('Python runtime failed to execute health probe.');
      }
    }

    const { odaReady, autocadReady, progecadReady, dwgConverterReady, dwgConverterBackend } =
      resolveDwgConverterStatus();
    if (!dwgConverterReady) {
      issues.push(
        'No DWG converter detected (AutoCAD, progeCAD, or ODA) — .dxf works; .dwg requires AutoCAD, progeCAD, or ODA.'
      );
    }

    const { diskFreeMb, diskOk } = checkDiskSpace();
    if (!diskOk) {
      issues.push(`Low free disk space (${diskFreeMb ?? 0} MB available).`);
    }

    const probedAt = Date.now();
    const value: EngineHealthProbe = {
      pythonReady,
      rapidOcrReady,
      odaReady,
      autocadReady,
      progecadReady,
      dwgConverterReady,
      dwgConverterBackend,
      modelCached,
      missingModules,
      pythonVersion,
      diskFreeMb,
      diskOk,
      issues,
      probedAt: new Date(probedAt).toISOString(),
    };

    cachedProbe = { value, expiresAt: probedAt + PROBE_CACHE_TTL_MS };
    return value;
  };

  pendingProbe = runProbe();
  try {
    return await pendingProbe;
  } finally {
    pendingProbe = null;
  }
}

export async function getHealth(req: Request, res: Response): Promise<void> {
  const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
  const probe = await probeEngineHealth(forceRefresh);

  let rulePackVersion = 'unknown';
  try {
    rulePackVersion = getRulePack().version;
  } catch {
    rulePackVersion = 'unavailable';
  }
  const visionStatus = resolveVisionRuntimeStatus();

  const response: ApiResponse<
    HealthResponse & {
      version: string;
      rulePackVersion: string;
      checks: {
        pythonReady: boolean;
        rapidOcrReady: boolean;
        odaReady: boolean;
        autocadReady: boolean;
        progecadReady: boolean;
        dwgConverterReady: boolean;
        dwgConverterBackend: DwgConverterBackend;
        diskFreeMb: number | null;
        diskOk: boolean;
        visionMode: 'hybrid' | 'offline_only';
        visionProvider: string;
        visionFallbackProvider: string | null;
      };
      issues: string[];
    }
  > = {
    success: true,
    data: {
      status: 'UP',
      service: 'kone-compliance-checker',
      version: getAppVersion(),
      rulePackVersion,
      checks: {
        pythonReady: probe.pythonReady,
        rapidOcrReady: probe.rapidOcrReady,
        odaReady: probe.odaReady,
        autocadReady: probe.autocadReady,
        progecadReady: probe.progecadReady,
        dwgConverterReady: probe.dwgConverterReady,
        dwgConverterBackend: probe.dwgConverterBackend,
        diskFreeMb: probe.diskFreeMb,
        diskOk: probe.diskOk,
        visionMode: visionStatus.mode,
        visionProvider: visionStatus.primaryProvider,
        visionFallbackProvider: visionStatus.fallbackProvider,
      },
      issues: probe.issues,
    },
  };

  res.status(200).json(response);
}

export async function getDiagnostics(req: Request, res: Response): Promise<void> {
  const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
  const probe = await probeEngineHealth(forceRefresh);

  let rulePackVersion = 'unknown';
  try {
    rulePackVersion = getRulePack().version;
  } catch {
    rulePackVersion = 'unavailable';
  }
  const visionStatus = resolveVisionRuntimeStatus();

  const response: ApiResponse<{
    appVersion: string;
    rulePackVersion: string;
    nodeVersion: string;
    platform: string;
    arch: string;
    uptimeSec: number;
    offlineStrict: boolean;
    visionMode: 'hybrid' | 'offline_only';
    visionProvider: string;
    visionFallbackProvider: string | null;
    checks: EngineHealthProbe;
    issues: string[];
    logFileConfigured: boolean;
    recentLogs: Array<Record<string, unknown>>;
  }> = {
    success: true,
    data: {
      appVersion: getAppVersion(),
      rulePackVersion,
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
      uptimeSec: Math.round(process.uptime()),
      offlineStrict: process.env.OFFLINE_STRICT !== 'false',
      visionMode: visionStatus.mode,
      visionProvider: visionStatus.primaryProvider,
      visionFallbackProvider: visionStatus.fallbackProvider,
      checks: probe,
      issues: probe.issues,
      logFileConfigured: Boolean(getLogFilePath()),
      recentLogs: getRecentLogs(100),
    },
  };

  res.status(200).json(response);
}
