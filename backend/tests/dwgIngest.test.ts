import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PYTHON_DIR = path.resolve(__dirname, '../python');
const INGEST_SCRIPT = path.join(PYTHON_DIR, 'dwg_ingest.py');

const MINIMAL_DXF = [
  '0',
  'SECTION',
  '2',
  'HEADER',
  '0',
  'ENDSEC',
  '0',
  'SECTION',
  '2',
  'ENTITIES',
  '0',
  'LINE',
  '8',
  '0',
  '10',
  '0',
  '20',
  '0',
  '11',
  '100',
  '21',
  '0',
  '0',
  'ENDSEC',
  '0',
  'EOF',
  '',
].join('\n');

interface IngestSheet {
  sheetIndex: number;
  pageNumber: number;
  originalFilename: string;
  relativePath: string;
  storedDwgFilename: string | null;
  storedDxfFilename: string | null;
  sourceFormat: 'DWG' | 'DXF';
  dwgVersion: string | null;
  suspectedDuplicate: boolean;
  duplicateReason: string | null;
  frameSource: string;
  visibleTextCount: number;
  vectorLineCount: number;
  dimensionCount: number;
  layoutNames: string[];
  offSheetEntityCount: number;
  healthStatus: string;
  healthWarnings: string[];
  effectiveSkipped: boolean;
}

interface IngestOutput {
  ok: boolean;
  code?: string;
  message?: string;
  uploadKind?: 'ZIP' | 'MULTI_FILE';
  totalFilesReceived?: number;
  activeSheetCount?: number;
  ignoredFiles?: Array<{ originalName: string; reason: string }>;
  sheets?: IngestSheet[];
}

function resolvePythonExecutable(): string {
  const candidates = [
    path.join(PYTHON_DIR, '.venv', 'Scripts', 'python.exe'),
    path.join(PYTHON_DIR, '.venv', 'bin', 'python'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error('Local Python virtual environment interpreter was not found.');
}

const pythonExe = resolvePythonExecutable();

async function runIngestCli(
  workDir: string,
  config: Record<string, unknown>
): Promise<{ stdout: string; stderr: string }> {
  const configPath = path.join(workDir, 'ingest-config.json');
  await fs.writeFile(configPath, JSON.stringify(config), 'utf8');
  const { stdout, stderr } = await execFileAsync(
    pythonExe,
    [INGEST_SCRIPT, '--input', configPath],
    {
      cwd: workDir,
      env: { ...process.env, PYTHONUNBUFFERED: '1' },
      windowsHide: true,
      maxBuffer: 10 * 1024 * 1024,
    }
  );
  return { stdout, stderr };
}

async function listFilesRecursive(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listFilesRecursive(fullPath)));
    } else {
      files.push(fullPath);
    }
  }
  return files;
}

describe('DWG ingest worker (backend/python/dwg_ingest.py)', () => {
  it('safely ingests a ZIP with CAD files, ignores noise, blocks zip-slip, and flags duplicates', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-ingest-zip-'));
    try {
      const zipPath = path.join(workDir, 'T-100-Packet.zip');
      const buildZipScript = `
import sys
import zipfile
from pathlib import Path
import ezdxf

zip_path = Path(sys.argv[1])
work_dir = Path(sys.argv[2])

def build_dxf(idx):
    doc = ezdxf.new("R2010")
    border = doc.blocks.new("Border")
    border.add_lwpolyline([(0, 0), (841, 0), (841, 594), (0, 594)], close=True)
    msp = doc.modelspace()
    msp.add_blockref("Border", insert=(0, 0))
    msp.add_line((10, 10), (100 + idx, 10))
    msp.add_text("SYNTHETIC SHEET " + str(idx), dxfattribs={"height": 2.5}).set_placement((20, 20))
    tmp = work_dir / f"build_{idx}.dxf"
    doc.saveas(tmp)
    data = tmp.read_bytes()
    tmp.unlink()
    return data

with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
    zf.writestr("T-100-B-2.dxf", build_dxf(1))
    zf.writestr("T-100-G-1.dxf", build_dxf(2))
    zf.writestr("T-100-G-1 - Copy.dxf", build_dxf(3))
    zf.writestr("notes.pdf", b"%PDF-1.4")
    zf.writestr("T-100-G-1.bak", b"backup")
    zf.writestr("../evil_escape.dxf", build_dxf(4))
    zf.writestr("__MACOSX/._T-100-G-1.dxf", b"appledouble")
`;
      await execFileAsync(pythonExe, ['-c', buildZipScript, zipPath, workDir], {
        cwd: workDir,
        windowsHide: true,
      });

      const outFilesDir = path.join(workDir, 'files');
      const outDxfDir = path.join(workDir, 'dxf');
      const outThumbsDir = path.join(workDir, 'thumbs');

      const { stdout, stderr } = await runIngestCli(workDir, {
        slot: 'slDwg',
        uploadedFiles: [{ tempPath: zipPath, originalName: 'T-100-Packet.zip' }],
        outFilesDir,
        outDxfDir,
        outThumbsDir,
        renderThumbnails: false,
      });

      assert.equal(stdout.includes('__PROGRESS__'), false);
      const parsed = JSON.parse(stdout.trim()) as IngestOutput;
      assert.equal(parsed.ok, true);
      assert.equal(parsed.uploadKind, 'ZIP');
      assert.equal(parsed.totalFilesReceived, 7);
      assert.equal(parsed.activeSheetCount, 3);
      assert.equal(parsed.sheets?.length, 3);

      const progressLines = stderr
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.startsWith('__PROGRESS__'));
      assert.ok(progressLines.length > 0);
      for (const line of progressLines) {
        const payload = JSON.parse(line.slice('__PROGRESS__'.length)) as {
          phase: string;
          message: string;
          current: number;
          total: number;
        };
        assert.equal(typeof payload.phase, 'string');
        assert.equal(typeof payload.message, 'string');
        assert.equal(typeof payload.current, 'number');
        assert.equal(typeof payload.total, 'number');
      }

      const sheets = parsed.sheets ?? [];
      const gSheets = sheets.filter((sheet) => sheet.originalFilename.includes('G-1'));
      const b2Sheet = sheets.find((sheet) => sheet.originalFilename === 'T-100-B-2.dxf');
      assert.equal(gSheets.length, 2);
      assert.ok(b2Sheet, 'Expected T-100-B-2.dxf to be present');
      assert.equal(sheets[0].pageNumber, 1);
      assert.equal(sheets[0].originalFilename.includes('G-1'), true);
      assert.equal(b2Sheet.pageNumber, 3);
      assert.deepEqual(
        [...new Set(gSheets.map((sheet) => sheet.pageNumber))].sort((a, b) => a - b),
        [1, 2]
      );

      const originalG1 = sheets.find(
        (sheet) => sheet.originalFilename === 'T-100-G-1.dxf'
      );
      const copyG1 = sheets.find((sheet) =>
        sheet.originalFilename.includes('- Copy')
      );
      assert.ok(originalG1);
      assert.ok(copyG1);
      assert.equal(originalG1.suspectedDuplicate, true);
      assert.equal(copyG1.suspectedDuplicate, true);
      assert.ok(originalG1.duplicateReason && originalG1.duplicateReason.length > 0);
      assert.ok(copyG1.duplicateReason && copyG1.duplicateReason.length > 0);
      assert.equal(b2Sheet.suspectedDuplicate, false);
      assert.equal(b2Sheet.duplicateReason, null);

      const ignored = parsed.ignoredFiles ?? [];
      assert.equal(
        ignored.some(
          (item) =>
            item.originalName === 'notes.pdf' && item.reason === 'Ignored non-CAD file'
        ),
        true
      );
      assert.equal(
        ignored.some(
          (item) =>
            item.originalName === 'T-100-G-1.bak' &&
            item.reason === 'Ignored non-CAD file'
        ),
        true
      );
      assert.equal(
        ignored.some(
          (item) =>
            item.originalName === '../evil_escape.dxf' &&
            item.reason === 'Blocked unsafe archive path'
        ),
        true
      );
      assert.equal(
        ignored.some((item) => item.originalName === '__MACOSX/._T-100-G-1.dxf'),
        true
      );

      for (const sheet of sheets) {
        assert.equal(sheet.storedDwgFilename, null);
        assert.ok(sheet.storedDxfFilename);
        const storedPath = path.join(outDxfDir, sheet.storedDxfFilename);
        const stat = await fs.stat(storedPath);
        assert.equal(stat.isFile(), true);
        assert.equal(sheet.frameSource, 'BLOCK:Border');
        assert.equal(sheet.healthStatus, 'HEALTHY');
        assert.ok(sheet.visibleTextCount >= 1);
        assert.ok(sheet.vectorLineCount >= 5);
      }

      const allFilesUnderWorkDir = await listFilesRecursive(workDir);
      assert.equal(
        allFilesUnderWorkDir.some(
          (filePath) => path.basename(filePath) === 'evil_escape.dxf'
        ),
        false
      );
      assert.equal(existsSync(path.join(workDir, 'evil_escape.dxf')), false);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('ingests direct multi-file DXF uploads, ignores corrupt headers, and flags (1) copies', async () => {
    const workDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'kone-dwg-ingest-multi-')
    );
    try {
      const goodPath = path.join(workDir, 'good-G-2.dxf');
      const copyPath = path.join(workDir, 'good-G-2(1).dxf');
      const badPath = path.join(workDir, 'bad.dxf');
      const ignoredPath = path.join(workDir, 'notes.txt');
      await fs.writeFile(goodPath, MINIMAL_DXF, 'utf8');
      await fs.writeFile(copyPath, MINIMAL_DXF, 'utf8');
      await fs.writeFile(badPath, 'this is not a CAD file', 'utf8');
      await fs.writeFile(ignoredPath, 'meeting notes', 'utf8');

      const outFilesDir = path.join(workDir, 'files');
      const outDxfDir = path.join(workDir, 'dxf');
      const outThumbsDir = path.join(workDir, 'thumbs');

      const { stdout } = await runIngestCli(workDir, {
        slot: 'approvedDwg',
        uploadedFiles: [
          { tempPath: goodPath, originalName: 'good-G-2.dxf' },
          { tempPath: copyPath, originalName: 'good-G-2(1).dxf' },
          { tempPath: badPath, originalName: 'bad.dxf' },
          { tempPath: ignoredPath, originalName: 'notes.txt' },
        ],
        outFilesDir,
        outDxfDir,
        outThumbsDir,
        renderThumbnails: false,
      });

      const parsed = JSON.parse(stdout.trim()) as IngestOutput;
      assert.equal(parsed.ok, true);
      assert.equal(parsed.uploadKind, 'MULTI_FILE');
      assert.equal(parsed.totalFilesReceived, 4);
      assert.equal(parsed.activeSheetCount, 2);
      assert.equal(parsed.sheets?.length, 2);

      const sheets = parsed.sheets ?? [];
      assert.deepEqual(
        sheets.map((sheet) => sheet.originalFilename),
        ['good-G-2(1).dxf', 'good-G-2.dxf']
      );
      for (const sheet of sheets) {
        assert.equal(sheet.sourceFormat, 'DXF');
        assert.equal(sheet.dwgVersion, 'ASCII');
        assert.equal(sheet.storedDwgFilename, null);
        assert.equal(sheet.suspectedDuplicate, true);
        assert.ok(sheet.duplicateReason && sheet.duplicateReason.length > 0);
        assert.ok(sheet.storedDxfFilename);
        assert.equal(sheet.frameSource, 'BORDER_FALLBACK');
        assert.equal(sheet.healthStatus, 'BORDER_FALLBACK');
        assert.ok(sheet.vectorLineCount >= 1);
        const stat = await fs.stat(path.join(outDxfDir, sheet.storedDxfFilename));
        assert.equal(stat.isFile(), true);
      }

      const ignored = parsed.ignoredFiles ?? [];
      assert.equal(
        ignored.some(
          (item) =>
            item.originalName === 'bad.dxf' &&
            item.reason === 'Unrecognized or corrupt CAD file header'
        ),
        true
      );
      assert.equal(
        ignored.some(
          (item) =>
            item.originalName === 'notes.txt' &&
            item.reason === 'Ignored non-CAD file'
        ),
        true
      );
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('marks CONVERSION_FAILED sheets effectiveSkipped and excludes them from activeSheetCount', async () => {
    const workDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'kone-dwg-ingest-conv-fail-')
    );
    try {
      const fakeDwgPath = path.join(workDir, 'T-100-B-1.dwg');
      await fs.writeFile(fakeDwgPath, Buffer.from('AC1024 synthetic dwg payload', 'latin1'));
      const configPath = path.join(workDir, 'conv-config.json');
      await fs.writeFile(
        configPath,
        JSON.stringify({
          slot: 'slDwg',
          uploadedFiles: [{ tempPath: fakeDwgPath, originalName: 'T-100-B-1.dwg' }],
          outFilesDir: path.join(workDir, 'files'),
          outDxfDir: path.join(workDir, 'dxf'),
          outThumbsDir: path.join(workDir, 'thumbs'),
          renderThumbnails: true,
        }),
        'utf8'
      );
      const script = `
import json
import sys
from pathlib import Path

python_dir = Path(sys.argv[1])
config_path = Path(sys.argv[2])
sys.path.insert(0, str(python_dir))
import dwg.ingest as ingest_mod

ingest_mod.convert_dwg_dir_to_dxf = lambda in_dir, out_dir: {}
result = ingest_mod.ingest_cad_slot(json.loads(config_path.read_text(encoding="utf-8")))
print(json.dumps(result))
`;
      const { stdout } = await execFileAsync(
        pythonExe,
        ['-c', script, PYTHON_DIR, configPath],
        {
          cwd: workDir,
          env: { ...process.env, PYTHONUNBUFFERED: '1' },
          windowsHide: true,
        }
      );
      const jsonLine = stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.startsWith('{'))
        .pop();
      assert.ok(jsonLine, 'Expected JSON ingest result on stdout');
      const parsed = JSON.parse(jsonLine) as IngestOutput;
      assert.equal(parsed.ok, true);
      assert.equal(parsed.activeSheetCount, 0);
      assert.equal(parsed.sheets?.length, 1);
      const sheet = parsed.sheets![0]!;
      assert.equal(sheet.sourceFormat, 'DWG');
      assert.equal(sheet.healthStatus, 'CONVERSION_FAILED');
      assert.equal(sheet.effectiveSkipped, true);
      assert.equal(sheet.storedDxfFilename, null);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('rejects corrupt and encrypted ZIP archives with INVALID_ZIP_ARCHIVE', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-ingest-badzip-'));
    try {
      const corruptZip = path.join(workDir, 'corrupt.zip');
      await fs.writeFile(corruptZip, Buffer.from('not a real zip archive', 'utf8'));

      const encryptedZip = path.join(workDir, 'encrypted.zip');
      await execFileAsync(
        pythonExe,
        [
          '-c',
          `
import sys, zipfile
from pathlib import Path
p = Path(sys.argv[1])
with zipfile.ZipFile(p, "w", zipfile.ZIP_DEFLATED) as zf:
    zf.writestr("secret.dxf", b"0\\nSECTION\\n2\\nHEADER\\n0\\nENDSEC\\n0\\nEOF\\n")
# Set general purpose bit 0 (encrypted flag) in both local file header and central directory
data = bytearray(p.read_bytes())
data[6] |= 0x01
cd_idx = data.index(b"PK\\x01\\x02")
data[cd_idx + 8] |= 0x01
p.write_bytes(bytes(data))
`,
          encryptedZip,
        ],
        { cwd: workDir, windowsHide: true }
      );

      for (const zipFile of [corruptZip, encryptedZip]) {
        let exitCode = 0;
        let stdout = '';
        try {
          await runIngestCli(workDir, {
            slot: 'slDwg',
            uploadedFiles: [{ tempPath: zipFile, originalName: path.basename(zipFile) }],
            outFilesDir: path.join(workDir, 'files'),
            outDxfDir: path.join(workDir, 'dxf'),
            outThumbsDir: path.join(workDir, 'thumbs'),
            renderThumbnails: false,
          });
        } catch (err) {
          const e = err as { code?: number; stdout?: string };
          exitCode = e.code ?? 1;
          stdout = e.stdout ?? '';
        }
        assert.equal(exitCode, 1);
        const parsed = JSON.parse(stdout.trim()) as IngestOutput;
        assert.equal(parsed.ok, false);
        assert.equal(parsed.code, 'INVALID_ZIP_ARCHIVE');
      }
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('safely stages Windows reserved ZIP member names like CON.dxf and dedupes leading "Copy of "', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-ingest-resv-'));
    try {
      const zipPath = path.join(workDir, 'reserved.zip');
      await execFileAsync(
        pythonExe,
        [
          '-c',
          `
import sys, zipfile
from pathlib import Path
p = Path(sys.argv[1])
dxf = sys.argv[2].encode("utf-8")
with zipfile.ZipFile(p, "w", zipfile.ZIP_DEFLATED) as zf:
    zf.writestr("CON.dxf", dxf)
    zf.writestr("T-100-G-1.dxf", dxf)
    zf.writestr("Copy of T-100-G-1.dxf", dxf)
`,
          zipPath,
          MINIMAL_DXF,
        ],
        { cwd: workDir, windowsHide: true }
      );

      const { stdout } = await runIngestCli(workDir, {
        slot: 'slDwg',
        uploadedFiles: [{ tempPath: zipPath, originalName: 'reserved.zip' }],
        outFilesDir: path.join(workDir, 'files'),
        outDxfDir: path.join(workDir, 'dxf'),
        outThumbsDir: path.join(workDir, 'thumbs'),
        renderThumbnails: false,
      });
      const parsed = JSON.parse(stdout.trim()) as IngestOutput;
      assert.equal(parsed.ok, true);
      assert.equal(parsed.sheets?.length, 3);
      const conSheet = parsed.sheets!.find((s) => s.originalFilename === 'CON.dxf');
      const origG1 = parsed.sheets!.find((s) => s.originalFilename === 'T-100-G-1.dxf');
      const copyG1 = parsed.sheets!.find((s) => s.originalFilename === 'Copy of T-100-G-1.dxf');
      assert.ok(conSheet);
      assert.ok(origG1);
      assert.ok(copyG1);
      assert.equal(origG1.suspectedDuplicate, true);
      assert.equal(copyG1.suspectedDuplicate, true);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('exits with code 1 and NO_VALID_CAD_FILES when upload has no valid CAD drawings', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-ingest-empty-'));
    try {
      const txtPath = path.join(workDir, 'readme.txt');
      await fs.writeFile(txtPath, 'hello', 'utf8');
      let exitCode = 0;
      let stdout = '';
      try {
        await runIngestCli(workDir, {
          slot: 'slDwg',
          uploadedFiles: [{ tempPath: txtPath, originalName: 'readme.txt' }],
          outFilesDir: path.join(workDir, 'files'),
          outDxfDir: path.join(workDir, 'dxf'),
          outThumbsDir: path.join(workDir, 'thumbs'),
          renderThumbnails: false,
        });
      } catch (err) {
        const e = err as { code?: number; stdout?: string };
        exitCode = e.code ?? 1;
        stdout = e.stdout ?? '';
      }
      assert.equal(exitCode, 1);
      const parsed = JSON.parse(stdout.trim()) as IngestOutput;
      assert.equal(parsed.ok, false);
      assert.equal(parsed.code, 'NO_VALID_CAD_FILES');
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('preserves pass-1 ODA outputs when audit=True retry times out and ignores 0-byte DXFs', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-oda-retry-'));
    try {
      const script = `
import json, subprocess, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})
from dwg import converter

work = Path(sys.argv[1])
in_dir = work / "in"
out_dir = work / "out"
in_dir.mkdir()
out_dir.mkdir()
(in_dir / "good.dwg").write_bytes(b"AC1024good")
(in_dir / "bad.dwg").write_bytes(b"AC1024bad")

calls = []
orig_find = converter.find_oda_converter
orig_run = subprocess.run
def fake_run(cmd, timeout=None, **kwargs):
    is_audit = cmd[6] == "1"
    calls.append({"audit": is_audit, "timeout": timeout})
    if not is_audit:
        (out_dir / "good.dxf").write_text("0\\nSECTION\\n2\\nEOF\\n", encoding="utf-8")
        (out_dir / "bad.dxf").write_bytes(b"")  # 0-byte DXF must be ignored
        return subprocess.CompletedProcess(cmd, 0)
    raise subprocess.TimeoutExpired(cmd, timeout)

converter.find_oda_converter = lambda: "fake_oda.exe"
subprocess.run = fake_run
try:
    res = converter.convert_dwg_dir_to_dxf(in_dir, out_dir)
finally:
    converter.find_oda_converter = orig_find
    subprocess.run = orig_run

print(json.dumps({
    "keys": sorted(res.keys()),
    "calls": calls,
}))
`;
      const { stdout } = await execFileAsync(pythonExe, ['-c', script, workDir], {
        cwd: PYTHON_DIR,
        windowsHide: true,
      });
      const parsed = JSON.parse(stdout.trim()) as {
        keys: string[];
        calls: Array<{ audit: boolean; timeout: number }>;
      };
      assert.deepEqual(parsed.keys, ['good.dwg']);
      assert.deepEqual(parsed.calls, [
        { audit: false, timeout: 150 },
        { audit: true, timeout: 90 },
      ]);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('expands a compiled multi-layout DXF into sequential non-duplicate sheets sharing one stored DXF', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-ingest-multilay-'));
    try {
      const dxfPath = path.join(workDir, 'compiled_packet.dxf');
      const buildScript = `
import sys
from pathlib import Path
import ezdxf

out = Path(sys.argv[1])
doc = ezdxf.new("R2010")
msp = doc.modelspace()
msp.add_text("MODEL CONTENT", dxfattribs={"height": 100}).set_placement((0, 0))
tb = doc.blocks.new("Title_Block")
tb.add_lwpolyline([(0, 0), (841, 0), (841, 594), (0, 594)], close=True)

g1 = doc.layouts.new("G-1")
g1.dxf.taborder = 1
g1.dxf.paper_width = 841.0
g1.dxf.paper_height = 594.0
g1.add_blockref("Title_Block", insert=(0, 0))
g1.add_text("TECHNICAL SPECIFICATION FOR ELEVATOR", dxfattribs={"height": 5}).set_placement((30, 560))
for i in range(18):
    g1.add_text(f"ROW {i}", dxfattribs={"height": 3}).set_placement((30, 540 - i * 8))

i1 = doc.layouts.new("I-1")
i1.dxf.taborder = 2
i1.dxf.paper_width = 841.0
i1.dxf.paper_height = 594.0
i1.add_blockref("Title_Block", insert=(0, 0))
vp = i1.add_viewport(center=(420.5, 297.0), size=(841.0, 594.0), view_center_point=(0.0, 0.0), view_height=1000.0)
vp.dxf.status = 2

doc.saveas(out)
`;
      await execFileAsync(pythonExe, ['-c', buildScript, dxfPath], {
        cwd: workDir,
        windowsHide: true,
      });

      const outFilesDir = path.join(workDir, 'files');
      const outDxfDir = path.join(workDir, 'dxf');
      const outThumbsDir = path.join(workDir, 'thumbs');
      const { stdout } = await runIngestCli(workDir, {
        slot: 'slDwg',
        uploadedFiles: [{ tempPath: dxfPath, originalName: 'compiled_packet.dxf' }],
        outFilesDir,
        outDxfDir,
        outThumbsDir,
        renderThumbnails: true,
      });

      const parsed = JSON.parse(stdout.trim()) as {
        ok: boolean;
        sheets: Array<IngestSheet & { layoutName?: string | null; thumbFilename?: string | null }>;
      };
      assert.equal(parsed.ok, true);
      assert.equal(parsed.sheets.length, 2);
      assert.equal(parsed.sheets[0].pageNumber, 1);
      assert.equal(parsed.sheets[0].layoutName, 'G-1');
      assert.equal(parsed.sheets[0].suspectedDuplicate, false);
      assert.equal(parsed.sheets[0].thumbFilename, 'page_0001.png');
      assert.equal(parsed.sheets[1].pageNumber, 2);
      assert.equal(parsed.sheets[1].layoutName, 'I-1');
      assert.equal(parsed.sheets[1].suspectedDuplicate, false);
      assert.equal(parsed.sheets[1].thumbFilename, 'page_0002.png');
      assert.equal(parsed.sheets[0].storedDxfFilename, parsed.sheets[1].storedDxfFilename);
      assert.equal(existsSync(path.join(outThumbsDir, 'page_0001.png')), true);
      assert.equal(existsSync(path.join(outThumbsDir, 'page_0002.png')), true);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('preserves existing slot files when a re-upload fails validation', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-ingest-atomic-'));
    try {
      const outFilesDir = path.join(workDir, 'files');
      const outDxfDir = path.join(workDir, 'dxf');
      const outThumbsDir = path.join(workDir, 'thumbs');
      await fs.mkdir(outFilesDir, { recursive: true });
      await fs.mkdir(outDxfDir, { recursive: true });
      await fs.mkdir(outThumbsDir, { recursive: true });
      await fs.writeFile(path.join(outFilesDir, 'sentinel.dwg'), 'KEEP_DWG', 'utf8');
      await fs.writeFile(path.join(outDxfDir, 'sentinel.dxf'), 'KEEP_DXF', 'utf8');
      await fs.writeFile(path.join(outThumbsDir, 'sentinel.png'), 'KEEP_PNG', 'utf8');

      const badZip = path.join(workDir, 'corrupt.zip');
      await fs.writeFile(badZip, 'not a valid zip file', 'utf8');

      let failed = false;
      try {
        await runIngestCli(workDir, {
          slot: 'slDwg',
          uploadedFiles: [{ tempPath: badZip, originalName: 'bad.zip' }],
          outFilesDir,
          outDxfDir,
          outThumbsDir,
          renderThumbnails: false,
        });
      } catch {
        failed = true;
      }
      assert.equal(failed, true, 'Invalid ZIP upload must fail');
      assert.equal(await fs.readFile(path.join(outFilesDir, 'sentinel.dwg'), 'utf8'), 'KEEP_DWG');
      assert.equal(await fs.readFile(path.join(outDxfDir, 'sentinel.dxf'), 'utf8'), 'KEEP_DXF');
      assert.equal(await fs.readFile(path.join(outThumbsDir, 'sentinel.png'), 'utf8'), 'KEEP_PNG');

      // Also test non-CAD file upload preserves sentinels
      const txtFile = path.join(workDir, 'readme.txt');
      await fs.writeFile(txtFile, 'plain text', 'utf8');
      let nonCadFailed = false;
      try {
        await runIngestCli(workDir, {
          slot: 'slDwg',
          uploadedFiles: [{ tempPath: txtFile, originalName: 'readme.txt' }],
          outFilesDir,
          outDxfDir,
          outThumbsDir,
          renderThumbnails: false,
        });
      } catch {
        nonCadFailed = true;
      }
      assert.equal(nonCadFailed, true, 'Non-CAD upload must fail');
      assert.equal(await fs.readFile(path.join(outFilesDir, 'sentinel.dwg'), 'utf8'), 'KEEP_DWG');
      assert.equal(await fs.readFile(path.join(outDxfDir, 'sentinel.dxf'), 'utf8'), 'KEEP_DXF');
      assert.equal(await fs.readFile(path.join(outThumbsDir, 'sentinel.png'), 'utf8'), 'KEEP_PNG');
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('auto-falls back to AutoCAD accoreconsole.exe when ODA is missing, supports audit retry, and honors DWG_CONVERTER_BACKEND=autocad', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-acad-conv-'));
    try {
      const script = `
import json, os, subprocess, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})
from dwg import converter

work = Path(sys.argv[1])
in_dir = work / "in with space"
out_dir = work / "out with space"
in_dir.mkdir()
out_dir.mkdir()
fake_acad = work / "accoreconsole.exe"
fake_acad.write_bytes(b"fake")
(in_dir / "good.dwg").write_bytes(b"AC1024good")
(in_dir / "retry.dwg").write_bytes(b"AC1024retry")

scr_normal = converter._build_autocad_dxfout_script(out_dir / "good.dxf", audit=False)
scr_audit = converter._build_autocad_dxfout_script(out_dir / "retry.dxf", audit=True)

orig_env_acad = os.environ.get("DWG_AUTOCAD_CONSOLE_PATH")
orig_env_backend = os.environ.get("DWG_CONVERTER_BACKEND")
orig_find_oda = converter.find_oda_converter
orig_run = subprocess.run

calls = []
def fake_run(cmd, **kwargs):
    dwg_arg = Path(cmd[2])
    scr_arg = Path(cmd[4])
    scr_text = scr_arg.read_text(encoding="utf-8")
    is_audit = "_.AUDIT" in scr_text
    calls.append({"dwg": dwg_arg.name, "audit": is_audit, "has_i": cmd[1] == "/i", "has_s": cmd[3] == "/s"})
    out_dxf = out_dir / f"{dwg_arg.stem}.dxf"
    if dwg_arg.name == "good.dwg":
        out_dxf.write_text("0\\nSECTION\\n2\\nEOF\\n", encoding="utf-8")
    elif dwg_arg.name == "retry.dwg":
        if not is_audit:
            out_dxf.write_bytes(b"")  # 0-byte DXF must trigger single-file audit retry
        else:
            out_dxf.write_text("0\\nSECTION\\n2\\nEOF\\n", encoding="utf-8")
    return subprocess.CompletedProcess(cmd, 0)

try:
    os.environ["DWG_AUTOCAD_CONSOLE_PATH"] = str(fake_acad)
    converter.find_oda_converter = lambda: None
    subprocess.run = fake_run

    found_acad = converter.find_autocad_console()
    backend_auto, _ = converter.resolve_dwg_converter()
    res = converter.convert_dwg_dir_to_dxf(in_dir, out_dir)

    # Override test: force AutoCAD even when ODA exists
    converter.find_oda_converter = lambda: "fake_oda.exe"
    os.environ["DWG_CONVERTER_BACKEND"] = "autocad"
    backend_override, _ = converter.resolve_dwg_converter()
finally:
    converter.find_oda_converter = orig_find_oda
    subprocess.run = orig_run
    if orig_env_acad is None:
        os.environ.pop("DWG_AUTOCAD_CONSOLE_PATH", None)
    else:
        os.environ["DWG_AUTOCAD_CONSOLE_PATH"] = orig_env_acad
    if orig_env_backend is None:
        os.environ.pop("DWG_CONVERTER_BACKEND", None)
    else:
        os.environ["DWG_CONVERTER_BACKEND"] = orig_env_backend

leftover_scr = [p.name for p in work.iterdir() if p.name.startswith("dwg_acad_scr_")]
print(json.dumps({
    "found_acad": found_acad == str(fake_acad),
    "backend_auto": backend_auto,
    "backend_override": backend_override,
    "keys": sorted(res.keys()),
    "calls": calls,
    "leftover_scr": leftover_scr,
    "scr_normal": scr_normal,
    "scr_audit": scr_audit,
}))
`;
      const { stdout } = await execFileAsync(pythonExe, ['-E', '-s', '-c', script, workDir], {
        cwd: PYTHON_DIR,
        windowsHide: true,
      });
      const parsed = JSON.parse(stdout.trim()) as {
        found_acad: boolean;
        backend_auto: string;
        backend_override: string;
        keys: string[];
        calls: Array<{ dwg: string; audit: boolean; has_i: boolean; has_s: boolean }>;
        leftover_scr: string[];
        scr_normal: string;
        scr_audit: string;
      };
      assert.equal(parsed.found_acad, true);
      assert.equal(parsed.backend_auto, 'autocad');
      assert.equal(parsed.backend_override, 'autocad');
      assert.deepEqual(parsed.keys, ['good.dwg', 'retry.dwg']);
      assert.deepEqual(parsed.calls, [
        { dwg: 'good.dwg', audit: false, has_i: true, has_s: true },
        { dwg: 'retry.dwg', audit: false, has_i: true, has_s: true },
        { dwg: 'retry.dwg', audit: true, has_i: true, has_s: true },
      ]);
      assert.deepEqual(parsed.leftover_scr, []);
      assert.ok(parsed.scr_normal.includes('FILEDIA 0\r\nCMDDIA 0\r\nEXPERT 5\r\n_.DXFOUT\r\n'));
      assert.ok(parsed.scr_normal.includes('out with space/good.dxf"'));
      assert.ok(!parsed.scr_normal.includes('_.AUDIT'));
      assert.ok(parsed.scr_normal.endsWith('_.QUIT\r\nY\r\n\r\n'));
      assert.ok(parsed.scr_audit.includes('_.AUDIT\r\nY\r\n_.DXFOUT\r\n'));
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });

  it('auto-falls back to progeCAD OdCopyEx.exe after ODA/AutoCAD, retries ACAD2013 on 0-byte DXF, and honors backend overrides', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-progecad-conv-'));
    try {
      const script = `
import json, os, subprocess, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(PYTHON_DIR)})
from dwg import converter

work = Path(sys.argv[1])
in_dir = work / "in with space"
out_dir = work / "out with space"
bim_dir = work / "progeCAD 2026 Professional ENG" / "BimConverter"
in_dir.mkdir()
out_dir.mkdir()
bim_dir.mkdir(parents=True)
fake_pcad = bim_dir / "OdCopyEx.exe"
fake_pcad.write_bytes(b"fake")
(in_dir / "good.dwg").write_bytes(b"AC1024good")
(in_dir / "retry.dwg").write_bytes(b"AC1024retry")

orig_env_pcad = os.environ.get("DWG_PROGECAD_CONVERTER_PATH")
orig_env_acad = os.environ.get("DWG_AUTOCAD_CONSOLE_PATH")
orig_env_oda = os.environ.get("DWG_ODA_CONVERTER_PATH")
orig_env_backend = os.environ.get("DWG_CONVERTER_BACKEND")
orig_find_oda = converter.find_oda_converter
orig_find_acad = converter.find_autocad_console
orig_run = subprocess.run

calls = []
def fake_run(cmd, **kwargs):
    dwg_arg = Path(cmd[1])
    out_dxf = Path(cmd[2])
    out_ver = cmd[3]
    out_type = cmd[4]
    calls.append({
        "exe": Path(cmd[0]).name,
        "dwg": dwg_arg.name,
        "outVer": out_ver,
        "outType": out_type,
        "input": kwargs.get("input"),
        "cwdMatchesParent": Path(kwargs.get("cwd", "")).resolve() == bim_dir.resolve(),
    })
    if dwg_arg.name == "good.dwg":
        out_dxf.write_text("0\\nSECTION\\n2\\nEOF\\n", encoding="utf-8")
    elif dwg_arg.name == "retry.dwg":
        if out_ver == "ACAD2018":
            out_dxf.write_bytes(b"")  # 0-byte DXF must trigger ACAD2013 retry
        else:
            out_dxf.write_text("0\\nSECTION\\n2\\nEOF\\n", encoding="utf-8")
    return subprocess.CompletedProcess(cmd, 0)

try:
    os.environ["DWG_PROGECAD_CONVERTER_PATH"] = str(fake_pcad)
    os.environ.pop("DWG_AUTOCAD_CONSOLE_PATH", None)
    os.environ.pop("DWG_ODA_CONVERTER_PATH", None)
    os.environ.pop("DWG_CONVERTER_BACKEND", None)
    converter.find_oda_converter = lambda: None
    converter.find_autocad_console = lambda: None
    subprocess.run = fake_run

    found_pcad = converter.find_progecad_converter()
    backend_auto, _ = converter.resolve_dwg_converter()
    res = converter.convert_dwg_dir_to_dxf(in_dir, out_dir)

    # Precedence test: ODA > AutoCAD > progeCAD when no explicit env path is set
    os.environ.pop("DWG_PROGECAD_CONVERTER_PATH", None)
    orig_find_pcad = converter.find_progecad_converter
    converter.find_progecad_converter = lambda: str(fake_pcad)
    converter.find_oda_converter = lambda: "fake_oda.exe"
    converter.find_autocad_console = lambda: "fake_acad.exe"
    b_oda, _ = converter.resolve_dwg_converter()
    converter.find_oda_converter = lambda: None
    b_acad, _ = converter.resolve_dwg_converter()
    converter.find_autocad_console = lambda: None
    b_pcad, _ = converter.resolve_dwg_converter()

    # Explicit backend override tests
    converter.find_oda_converter = lambda: "fake_oda.exe"
    converter.find_autocad_console = lambda: "fake_acad.exe"
    os.environ["DWG_CONVERTER_BACKEND"] = "progecad"
    o_pcad, _ = converter.resolve_dwg_converter()
    os.environ["DWG_CONVERTER_BACKEND"] = "autocad"
    o_acad, _ = converter.resolve_dwg_converter()
    os.environ["DWG_CONVERTER_BACKEND"] = "oda"
    o_oda, _ = converter.resolve_dwg_converter()
    converter.find_progecad_converter = orig_find_pcad
finally:
    converter.find_oda_converter = orig_find_oda
    converter.find_autocad_console = orig_find_acad
    subprocess.run = orig_run
    for k, v in (
        ("DWG_PROGECAD_CONVERTER_PATH", orig_env_pcad),
        ("DWG_AUTOCAD_CONSOLE_PATH", orig_env_acad),
        ("DWG_ODA_CONVERTER_PATH", orig_env_oda),
        ("DWG_CONVERTER_BACKEND", orig_env_backend),
    ):
        if v is None:
            os.environ.pop(k, None)
        else:
            os.environ[k] = v

print(json.dumps({
    "found_pcad": found_pcad == str(fake_pcad),
    "backend_auto": backend_auto,
    "precedence": [b_oda, b_acad, b_pcad],
    "overrides": [o_pcad, o_acad, o_oda],
    "keys": sorted(res.keys()),
    "calls": calls,
}))
`;
      const { stdout } = await execFileAsync(pythonExe, ['-E', '-s', '-c', script, workDir], {
        cwd: PYTHON_DIR,
        windowsHide: true,
      });
      const parsed = JSON.parse(stdout.trim()) as {
        found_pcad: boolean;
        backend_auto: string;
        precedence: string[];
        overrides: string[];
        keys: string[];
        calls: Array<{
          exe: string;
          dwg: string;
          outVer: string;
          outType: string;
          input: string;
          cwdMatchesParent: boolean;
        }>;
      };
      assert.equal(parsed.found_pcad, true);
      assert.equal(parsed.backend_auto, 'progecad');
      assert.deepEqual(parsed.precedence, ['oda', 'autocad', 'progecad']);
      assert.deepEqual(parsed.overrides, ['progecad', 'autocad', 'oda']);
      assert.deepEqual(parsed.keys, ['good.dwg', 'retry.dwg']);
      assert.deepEqual(parsed.calls, [
        {
          exe: 'OdCopyEx.exe',
          dwg: 'good.dwg',
          outVer: 'ACAD2018',
          outType: 'DXF',
          input: '\r\n',
          cwdMatchesParent: true,
        },
        {
          exe: 'OdCopyEx.exe',
          dwg: 'retry.dwg',
          outVer: 'ACAD2018',
          outType: 'DXF',
          input: '\r\n',
          cwdMatchesParent: true,
        },
        {
          exe: 'OdCopyEx.exe',
          dwg: 'retry.dwg',
          outVer: 'ACAD2013',
          outType: 'DXF',
          input: '\r\n',
          cwdMatchesParent: true,
        },
      ]);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });
});
