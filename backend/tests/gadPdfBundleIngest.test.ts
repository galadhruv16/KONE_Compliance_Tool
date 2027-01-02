import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

const BACKEND_ROOT = path.resolve(__dirname, '..');
const PYTHON_EXE = (() => {
  const win = path.join(BACKEND_ROOT, 'python', '.venv', 'Scripts', 'python.exe');
  if (fs.existsSync(win)) return win;
  const posix = path.join(BACKEND_ROOT, 'python', '.venv', 'bin', 'python');
  if (fs.existsSync(posix)) return posix;
  return 'python3';
})();
const SCRIPT_PATH = path.join(BACKEND_ROOT, 'python', 'pdf_bundle_ingest.py');

function runPy(script: string, envExtra: Record<string, string> = {}): Record<string, unknown> {
  const res = spawnSync(PYTHON_EXE, ['-c', script], {
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      ...process.env,
      PYTHONPATH: path.join(BACKEND_ROOT, 'python'),
      PYTHONUTF8: '1',
      ...envExtra,
    },
  });
  assert.equal(res.status, 0, `Python helper failed:\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`);
  const lines = res.stdout.trim().split(/\r?\n/);
  return JSON.parse(lines[lines.length - 1]!) as Record<string, unknown>;
}

function runBundleIngest(
  tmpDir: string,
  uploadedFiles: Array<{ tempPath: string; originalName: string; relativePath?: string }>,
  envExtra: Record<string, string> = {}
): { status: number; payload: Record<string, unknown> } {
  const cfgPath = path.join(tmpDir, `cfg-${Math.random().toString(16).slice(2)}.json`);
  const outPdfPath = path.join(tmpDir, `out-${Math.random().toString(16).slice(2)}.pdf`);
  const outThumbsDir = path.join(tmpDir, `thumbs-${Math.random().toString(16).slice(2)}`);
  fs.writeFileSync(
    cfgPath,
    JSON.stringify({ uploadedFiles, outPdfPath, outThumbsDir }),
    'utf8'
  );
  const res = spawnSync(PYTHON_EXE, [SCRIPT_PATH, '--input', cfgPath], {
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      ...process.env,
      PYTHONPATH: path.join(BACKEND_ROOT, 'python'),
      PYTHONUTF8: '1',
      ...envExtra,
    },
  });
  const trimmed = (res.stdout || '').trim();
  const payload = JSON.parse(trimmed) as Record<string, unknown>;
  return { status: res.status ?? -1, payload };
}

describe('pdf_bundle_ingest.py (DEC-027 Multi-PDF / ZIP / Folder Ingest)', () => {
  it('fast-copies a single PDF preserving producer metadata and sourceFiles provenance', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gad-bundle-single-'));
    try {
      const pdfPath = path.join(tmpDir, 'G-1.pdf');
      runPy(`
import fitz, json
doc = fitz.open()
doc.set_metadata({"producer": "KONE Test Producer 1.0", "creator": "Unit Test"})
p = doc.new_page(width=800, height=600)
p.insert_text((50, 50), "G-1 TECHNICAL SPECIFICATION")
doc.save(r"${pdfPath.replace(/\\/g, '\\\\')}")
doc.close()
print(json.dumps({"ok": True}))
`);

      const { status, payload } = runBundleIngest(tmpDir, [
        { tempPath: pdfPath, originalName: 'G-1.pdf', relativePath: 'TowerA/G-1.pdf' },
      ]);
      assert.equal(status, 0);
      assert.equal(payload.ok, true);
      assert.equal(payload.uploadKind, 'SINGLE_PDF');
      assert.equal(payload.pageCount, 1);
      assert.equal(payload.producer, 'KONE Test Producer 1.0');
      const sourceFiles = payload.sourceFiles as Array<Record<string, unknown>>;
      assert.equal(sourceFiles.length, 1);
      assert.equal(sourceFiles[0]?.originalFilename, 'G-1.pdf');
      assert.equal(sourceFiles[0]?.startPage, 1);
      assert.equal(sourceFiles[0]?.endPage, 1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('deterministically sorts multi-PDF uploads by sheet category (G -> I -> B) with accurate page provenance', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gad-bundle-multi-'));
    try {
      const bPath = path.join(tmpDir, 'B-1.pdf');
      const iPath = path.join(tmpDir, 'I-1.pdf');
      const gPath = path.join(tmpDir, 'G-1.pdf');
      runPy(`
import fitz, json
def make_pdf(path, pages, label):
    doc = fitz.open()
    for idx in range(pages):
        p = doc.new_page(width=800, height=600)
        p.insert_text((50, 50), f"{label} page {idx + 1}")
    doc.save(path)
    doc.close()
make_pdf(r"${bPath.replace(/\\/g, '\\\\')}", 2, "B-1")
make_pdf(r"${iPath.replace(/\\/g, '\\\\')}", 1, "I-1")
make_pdf(r"${gPath.replace(/\\/g, '\\\\')}", 1, "G-1")
print(json.dumps({"ok": True}))
`);

      // Upload intentionally out of order: B-1, I-1, G-1
      const { status, payload } = runBundleIngest(tmpDir, [
        { tempPath: bPath, originalName: 'B-1.pdf', relativePath: 'Set/B-1.pdf' },
        { tempPath: iPath, originalName: 'I-1.pdf', relativePath: 'Set/I-1.pdf' },
        { tempPath: gPath, originalName: 'G-1.pdf', relativePath: 'Set/G-1.pdf' },
      ]);
      assert.equal(status, 0);
      assert.equal(payload.ok, true);
      assert.equal(payload.uploadKind, 'MULTI_PDF');
      assert.equal(payload.pageCount, 4);
      const sourceFiles = payload.sourceFiles as Array<{
        originalFilename: string;
        startPage: number;
        endPage: number;
      }>;
      assert.deepEqual(
        sourceFiles.map((s) => [s.originalFilename, s.startPage, s.endPage]),
        [
          ['G-1.pdf', 1, 1],
          ['I-1.pdf', 2, 2],
          ['B-1.pdf', 3, 4],
        ]
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('extracts PDFs from ZIP, ignores __MACOSX/non-PDF, blocks zip-slip, and rejects mixed CAD+PDF ZIPs', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gad-bundle-zip-'));
    try {
      const pdfZip = path.join(tmpDir, 'ok.zip');
      const mixedZip = path.join(tmpDir, 'mixed.zip');
      runPy(`
import fitz, zipfile, io, json
def pdf_bytes(text):
    d = fitz.open()
    p = d.new_page(width=600, height=400)
    p.insert_text((30, 30), text)
    b = d.tobytes()
    d.close()
    return b

with zipfile.ZipFile(r"${pdfZip.replace(/\\/g, '\\\\')}", "w") as z:
    z.writestr("Packet/G-1.pdf", pdf_bytes("G-1"))
    z.writestr("Packet/I-1.pdf", pdf_bytes("I-1"))
    z.writestr("__MACOSX/._G-1.pdf", b"junk")
    z.writestr("Packet/readme.txt", b"notes")
    z.writestr("../evil.pdf", pdf_bytes("EVIL"))

with zipfile.ZipFile(r"${mixedZip.replace(/\\/g, '\\\\')}", "w") as z:
    z.writestr("G-1.pdf", pdf_bytes("G-1"))
    z.writestr("I-1.dxf", b"0\\nEOF\\n")
print(json.dumps({"ok": True}))
`);

      const okRes = runBundleIngest(tmpDir, [{ tempPath: pdfZip, originalName: 'ok.zip' }]);
      assert.equal(okRes.status, 0);
      assert.equal(okRes.payload.ok, true);
      assert.equal(okRes.payload.uploadKind, 'ZIP');
      assert.equal(okRes.payload.pageCount, 2);
      const ignored = okRes.payload.ignoredFiles as Array<{ originalName: string; reason: string }>;
      assert.ok(ignored.some((i) => i.originalName.includes('readme.txt')));
      assert.ok(ignored.some((i) => i.originalName.includes('evil.pdf')));

      const mixedRes = runBundleIngest(tmpDir, [{ tempPath: mixedZip, originalName: 'mixed.zip' }]);
      assert.equal(mixedRes.payload.ok, false);
      assert.equal(mixedRes.payload.code, 'MIXED_SLOT_FORMAT_NOT_ALLOWED');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects corrupt PDFs, encrypted PDFs, and bundles exceeding GAD_MAX_PDF_PAGES', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gad-bundle-errs-'));
    try {
      const corruptPath = path.join(tmpDir, 'corrupt.pdf');
      const encryptedPath = path.join(tmpDir, 'locked.pdf');
      const threePagePath = path.join(tmpDir, 'three.pdf');
      fs.writeFileSync(corruptPath, 'NOT A PDF AT ALL');
      runPy(`
import fitz, json
d = fitz.open()
d.new_page()
d.save(r"${encryptedPath.replace(/\\/g, '\\\\')}", encryption=fitz.PDF_ENCRYPT_AES_256, user_pw="secret", owner_pw="owner")
d.close()
d2 = fitz.open()
for _ in range(3):
    d2.new_page()
d2.save(r"${threePagePath.replace(/\\/g, '\\\\')}")
d2.close()
print(json.dumps({"ok": True}))
`);

      const corruptRes = runBundleIngest(tmpDir, [{ tempPath: corruptPath, originalName: 'corrupt.pdf' }]);
      assert.equal(corruptRes.payload.ok, false);
      assert.equal(corruptRes.payload.code, 'CORRUPT_PDF_FILE');

      const encRes = runBundleIngest(tmpDir, [{ tempPath: encryptedPath, originalName: 'locked.pdf' }]);
      assert.equal(encRes.payload.ok, false);
      assert.equal(encRes.payload.code, 'ENCRYPTED_PDF_NOT_SUPPORTED');

      const limitRes = runBundleIngest(
        tmpDir,
        [{ tempPath: threePagePath, originalName: 'three.pdf' }],
        { GAD_MAX_PDF_PAGES: '2' }
      );
      assert.equal(limitRes.payload.ok, false);
      assert.equal(limitRes.payload.code, 'PDF_PAGE_LIMIT_EXCEEDED');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('enforces cumulative ZIP entry and byte budgets across multiple ZIP archives (REV-012)', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gad-bundle-cumzip-'));
    try {
      const zip1 = path.join(tmpDir, 'part1.zip');
      const zip2 = path.join(tmpDir, 'part2.zip');
      const out = runPy(`
import fitz, zipfile, json
from pathlib import Path
import pdf_bundle_ingest as pbi

def pdf_bytes(text):
    d = fitz.open()
    p = d.new_page(width=400, height=300)
    p.insert_text((30, 30), text)
    b = d.tobytes()
    d.close()
    return b

with zipfile.ZipFile(r"${zip1.replace(/\\/g, '\\\\')}", "w") as z:
    z.writestr("A.pdf", pdf_bytes("A"))
    z.writestr("B.pdf", pdf_bytes("B"))
with zipfile.ZipFile(r"${zip2.replace(/\\/g, '\\\\')}", "w") as z:
    z.writestr("C.pdf", pdf_bytes("C"))

pbi.MAX_ZIP_ENTRIES = 2
budget = {"entries": 0, "bytes": 0}
pbi._safe_extract_pdf_zip(Path(r"${zip1.replace(/\\/g, '\\\\')}"), Path(r"${path.join(tmpDir, 'd1').replace(/\\/g, '\\\\')}"), [], budget=budget)
code = None
try:
    pbi._safe_extract_pdf_zip(Path(r"${zip2.replace(/\\/g, '\\\\')}"), Path(r"${path.join(tmpDir, 'd2').replace(/\\/g, '\\\\')}"), [], budget=budget)
except pbi.BundleIngestError as exc:
    code = exc.code
print(json.dumps({"code": code, "entriesUsed": budget["entries"]}))
`);
      assert.equal(out.entriesUsed, 2);
      assert.equal(out.code, 'ZIP_LIMIT_EXCEEDED');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
