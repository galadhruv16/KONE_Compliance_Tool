import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { resolveVisionRuntimeStatus } from '../src/services/gads/visionConfig.js';

const BACKEND_ROOT = path.resolve(__dirname, '..');
const PYTHON_EXE = (() => {
  const win = path.join(BACKEND_ROOT, 'python', '.venv', 'Scripts', 'python.exe');
  if (fs.existsSync(win)) return win;
  const posix = path.join(BACKEND_ROOT, 'python', '.venv', 'bin', 'python');
  if (fs.existsSync(posix)) return posix;
  return 'python3';
})();
const PYTHON_DIR = path.join(BACKEND_ROOT, 'python');

function runPyJson<T>(script: string, envExtra: Record<string, string> = {}): T {
  const res = spawnSync(PYTHON_EXE, ['-c', script], {
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      ...process.env,
      PYTHONPATH: PYTHON_DIR,
      PYTHONUTF8: '1',
      ...envExtra,
    },
  });
  assert.equal(res.status, 0, `Python failed:\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`);
  const lines = res.stdout.trim().split(/\r?\n/);
  return JSON.parse(lines[lines.length - 1]!) as T;
}

describe('DEC-028 PDF Extraction Hardening', () => {
  it('sanitizes UTF-16 surrogates and classifies ODA v23 vector-only & Acme CAD+Adobe pages correctly', () => {
    const out = runPyJson<{
      sanitized: string;
      odaVec: string;
      acmeWithAnnot: string;
      genVec: string;
      canonScan: string;
    }>(`
import json
from pdf_inventory import _sanitize_utf8_text, classify_page_encoding
print(json.dumps({
    "sanitized": _sanitize_utf8_text("Adobe PSL 1.3e for Canon\\udc8f\\udc90"),
    "odaVec": classify_page_encoding("ODA PDF Export v23.12.1.0", 0, 120, 0, False, False),
    "acmeWithAnnot": classify_page_encoding("Acme CAD Converter", 112, 5200, 0, False, True),
    "genVec": classify_page_encoding("UnknownExporter", 10, 150, 0, False, False),
    "canonScan": classify_page_encoding("Adobe PSL 1.3e for Canon", 0, 0, 1, False, False),
}))
`);
    assert.ok(out.sanitized.startsWith('Adobe PSL 1.3e for Canon'));
    assert.equal(out.odaVec, 'VARIPDM_VECTOR_STROKES');
    assert.equal(out.acmeWithAnnot, 'VARIPDM_VECTOR_STROKES');
    assert.equal(out.genVec, 'VARIPDM_VECTOR_STROKES');
    assert.equal(out.canonScan, 'PURE_SCAN_NO_TEXT');
  });

  it('detects garbled ToUnicode CMap text layers without false-flagging clean CAD tokens', () => {
    const out = runPyJson<{ clean: boolean; garbledPua: boolean; garbledNonAscii: boolean }>(`
import json
from extractors.tokens import SpatialToken, is_garbled_text_layer
clean = [SpatialToken(0,0,0.1,0.05, f"2125 WW {i}", "NATIVE_TEXT") for i in range(20)]
pua = [SpatialToken(0,0,0.1,0.05, "\\ue001\\ue002\\ufffd\\ufffd", "NATIVE_TEXT") for _ in range(20)]
non_ascii = [SpatialToken(0,0,0.1,0.05, "αβγδεζηθ", "NATIVE_TEXT") for _ in range(20)]
print(json.dumps({
    "clean": is_garbled_text_layer(clean),
    "garbledPua": is_garbled_text_layer(pua),
    "garbledNonAscii": is_garbled_text_layer(non_ascii),
}))
`);
    assert.equal(out.clean, false);
    assert.equal(out.garbledPua, true);
    assert.equal(out.garbledNonAscii, true);
  });

  it('propagates real OCR confidence, rejects garbage equipment_number, and normalizes accel_rate', () => {
    const out = runPyJson<{
      hasGarbageEquip: boolean;
      accelRaw: string | null;
      accelStatus: string | null;
      speedConf: number | null;
      speedStatus: string | null;
      loadStatus: string | null;
      hasRectNorm: boolean;
      rosterScopedLift: string[] | null;
    }>(`
import json
from extractors.tokens import SpatialToken
from extractors.spec_tables import parse_spec_table_from_tokens
tokens = [
    SpatialToken(0.05, 0.08, 0.22, 0.10, "TECHNICAL SPECIFICATION FOR ELEVATOR", "RAPIDOCR_CROP", 0.99),
    SpatialToken(0.24, 0.08, 0.30, 0.10, "L1-A", "RAPIDOCR_CROP", 0.99),
    SpatialToken(0.05, 0.12, 0.18, 0.14, "Equipment Number", "RAPIDOCR_CROP", 0.99),
    SpatialToken(0.24, 0.12, 0.30, 0.14, "1. C", "RAPIDOCR_CROP", 0.72),
    SpatialToken(0.05, 0.15, 0.16, 0.17, "Rated load", "RAPIDOCR_CROP", 0.98),
    SpatialToken(0.24, 0.15, 0.30, 0.17, "1020 kg", "RAPIDOCR_CROP", 0.97),
    SpatialToken(0.05, 0.18, 0.16, 0.20, "Rated speed", "RAPIDOCR_CROP", 0.98),
    SpatialToken(0.24, 0.18, 0.30, 0.20, "1.00 m/s", "RAPIDOCR_CROP", 0.71),
    SpatialToken(0.05, 0.21, 0.20, 0.23, "Acceleration/deceleration rate", "RAPIDOCR_CROP", 0.98),
    SpatialToken(0.24, 0.21, 0.31, 0.23, "0.5 m/s{}$", "RAPIDOCR_CROP", 0.95),
]
roster = [{"canonicalId": "FL1", "aliases": ["L1-A", "FL1"], "sapNumbers": []}]
rows = parse_spec_table_from_tokens(tokens, 1, ["FL1"], "RAPIDOCR_CROP", confirmed_roster=roster)
by_k = {r["canonicalKey"]: r for r in rows}
print(json.dumps({
    "hasGarbageEquip": "equipment_number" in by_k,
    "accelRaw": by_k.get("accel_rate", {}).get("rawValue"),
    "accelStatus": by_k.get("accel_rate", {}).get("verificationStatus"),
    "speedConf": by_k.get("rated_speed", {}).get("confidence"),
    "speedStatus": by_k.get("rated_speed", {}).get("verificationStatus"),
    "loadStatus": by_k.get("rated_load", {}).get("verificationStatus"),
    "hasRectNorm": isinstance(by_k.get("rated_load", {}).get("rectNorm"), list),
    "rosterScopedLift": by_k.get("rated_load", {}).get("elevatorScope"),
}))
`);
    assert.equal(out.hasGarbageEquip, false);
    assert.equal(out.accelRaw, '0.5 m/s²');
    assert.equal(out.accelStatus, 'NEEDS_VERIFICATION');
    assert.equal(out.speedConf, 0.71);
    assert.equal(out.speedStatus, 'NEEDS_VERIFICATION');
    assert.equal(out.loadStatus, 'VERIFIED');
    assert.equal(out.hasRectNorm, true);
    assert.deepEqual(out.rosterScopedLift, ['FL1']);
  });

  it('separates duplex Total WW from single-car WW without colliding shaft_width_ww', () => {
    const out = runPyJson<{ keys: Record<string, string[]> }>(`
import json
from extractors.tokens import SpatialToken
from extractors.callouts_and_msl import extract_dimension_and_hardware_callouts
tokens = [
    SpatialToken(0.20, 0.40, 0.28, 0.42, "2125 WW", "NATIVE_TEXT", 1.0),
    SpatialToken(0.25, 0.46, 0.34, 0.48, "4400 WW", "NATIVE_TEXT", 1.0),
    SpatialToken(0.50, 0.46, 0.54, 0.48, "Total", "NATIVE_TEXT", 1.0),
    SpatialToken(0.545, 0.46, 0.61, 0.48, "4100 WW", "NATIVE_TEXT", 1.0),
]
callouts = extract_dimension_and_hardware_callouts(tokens, 2, ["A1"], "NATIVE_TEXT", sheet_category="I_SHEET")
grouped = {}
for c in callouts:
    grouped.setdefault(c["canonicalKey"], []).append(c["rawValue"])
print(json.dumps({"keys": grouped}))
`);
    assert.deepEqual(out.keys.shaft_width_ww, ['2125 WW']);
    assert.ok(Array.isArray(out.keys.total_shaft_width_ww));
    assert.ok(out.keys.total_shaft_width_ww.includes('4400 WW'));
    assert.ok(out.keys.total_shaft_width_ww.includes('4100 WW'));
  });

  it('detects blue pen markup overlapping 2125 WW, locks it NEEDS_VERIFICATION, ignores circular seal, and clusters Adobe Ink', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gad-mk-test-'));
    try {
      const pdfPath = path.join(tmpDir, 'approved.pdf');
      const out = runPyJson<{
        markupCount: number;
        hasBlue: boolean;
        hasAdobeCluster: boolean;
        wwStatus: string;
        wwNote: string;
        overlaps: string[];
      }>(`
import json, fitz
from extractors.markup_gate import scan_page_visual_markups

doc = fitz.open()
page = doc.new_page(width=1000, height=700)
# Printed 2125 WW
page.insert_text((250, 300), "2125 WW", fontsize=14, color=(0, 0, 0))
# Blue pen strike-through + override near 2125 WW
page.draw_line((240, 312), (320, 318), color=(0.05, 0.15, 0.90), width=4)
# Circular blue approval seal (should be filtered out)
page.draw_circle((800, 450), 55, color=(0.05, 0.15, 0.90), width=3)
# Two close empty Adobe Ink strokes (should cluster into one ADOBE_INK_CLUSTER)
ink1 = page.add_ink_annot([[(500, 200), (540, 210)]])
ink1.set_colors(stroke=(0.9, 0.1, 0.1))
ink1.update()
ink2 = page.add_ink_annot([[(510, 215), (550, 220)]])
ink2.set_colors(stroke=(0.9, 0.1, 0.1))
ink2.update()
doc.save(r"${pdfPath.replace(/\\/g, '\\\\')}")
doc.close()

doc2 = fitz.open(r"${pdfPath.replace(/\\/g, '\\\\')}")
dims = [{
    "canonicalKey": "shaft_width_ww",
    "rawValue": "2125 WW",
    "rectNorm": [0.245, 0.405, 0.315, 0.435],
    "verificationStatus": "VERIFIED",
}]
markups = scan_page_visual_markups(doc2[0], 0, 0.0, 2, [], dims, slot="approvedPdf")
doc2.close()
print(json.dumps({
    "markupCount": len(markups),
    "hasBlue": any(m["inkColor"] == "BLUE" for m in markups),
    "hasAdobeCluster": any(m["kind"] == "ADOBE_INK_CLUSTER" for m in markups),
    "wwStatus": dims[0]["verificationStatus"],
    "wwNote": dims[0].get("verificationNote", ""),
    "overlaps": [k for m in markups for k in m["overlappingParamKeys"]],
}))
`);
      assert.equal(out.hasBlue, true);
      assert.equal(out.hasAdobeCluster, true);
      assert.equal(out.markupCount, 2, 'Circular seal must be excluded and close Ink strokes clustered');
      assert.equal(out.wwStatus, 'NEEDS_VERIFICATION');
      assert.match(out.wwNote, /Blue pen\/ink markup/i);
      assert.ok(out.overlaps.includes('shaft_width_ww'));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('handles vision_client Gemini/Groq failover, OFFLINE_STRICT blocking, and bad-JSON degradation locally', () => {
    const out = runPyJson<{
      offlineDisabled: boolean;
      noFallbackCfg: { primary: string; fallback: string | null; chainLen: number };
      geminiOk: Record<string, unknown> | null;
      failoverOk: Record<string, unknown> | null;
      fallbackHitCount: number;
      badJsonSafe: Record<string, unknown> | null;
    }>(`
import json, threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from extractors.vision_client import VisionClient, resolve_vision_config

state = {"fallback_hits": 0}
class Handler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass
    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        _ = self.rfile.read(length)
        if self.path.startswith("/gemini-ok/"):
            body = {"candidates": [{"content": {"parts": [{"text": '{"isNoiseOrStamp": false, "markupAction": "OVERRIDE", "printedText": "2125", "revisedText": "2225", "fullNote": "Change WW to 2225", "affectedElevators": ["A1"], "confidence": 0.96}'}]}}]}
            self.send_response(200)
        elif self.path.startswith("/gemini-429/"):
            self.send_response(429)
            body = {"error": "rate_limited"}
        elif self.path == "/groq-ok":
            state["fallback_hits"] += 1
            body = {"choices": [{"message": {"content": '{"isNoiseOrStamp": false, "markupAction": "NOTE", "fullNote": "From Groq fallback", "confidence": 0.9}'}}]}
            self.send_response(200)
        elif self.path == "/bad-json":
            body = {"choices": [{"message": {"content": "NOT JSON AT ALL"}}]}
            self.send_response(200)
        else:
            self.send_response(404)
            body = {}
        raw = json.dumps(body).encode("utf-8")
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

srv = HTTPServer(("127.0.0.1", 0), Handler)
port = srv.server_address[1]
t = threading.Thread(target=srv.serve_forever, daemon=True)
t.start()
try:
    offline_cfg = resolve_vision_config({"OFFLINE_STRICT": "true", "GEMINI_API_KEY": "secret"})
    no_fb_cfg = resolve_vision_config({
        "OFFLINE_STRICT": "false",
        "GAD_VISION_PRIMARY": "gemini",
        "GAD_VISION_FALLBACK": "none",
        "GEMINI_API_KEY": "k1",
        "GROQ_API_KEY": "k2",
    })
    ok_cfg = resolve_vision_config({
        "OFFLINE_STRICT": "false",
        "GAD_VISION_PRIMARY": "gemini",
        "GEMINI_API_KEY": "k1",
        "GEMINI_API_BASE_URL": f"http://127.0.0.1:{port}/gemini-ok",
    })
    fail_cfg = resolve_vision_config({
        "OFFLINE_STRICT": "false",
        "GAD_VISION_PRIMARY": "gemini",
        "GAD_VISION_FALLBACK": "groq",
        "GEMINI_API_KEY": "k1",
        "GEMINI_API_BASE_URL": f"http://127.0.0.1:{port}/gemini-429",
        "GROQ_API_KEY": "k2",
        "GROQ_VISION_ENDPOINT": f"http://127.0.0.1:{port}/groq-ok",
    })
    bad_cfg = resolve_vision_config({
        "OFFLINE_STRICT": "false",
        "GAD_VISION_PRIMARY": "groq",
        "GROQ_API_KEY": "k2",
        "GROQ_VISION_ENDPOINT": f"http://127.0.0.1:{port}/bad-json",
    })
    dummy_png = b"\\x89PNG\\r\\n\\x1a\\n"
    g_res = VisionClient(ok_cfg).call_json("test", dummy_png)
    f_res = VisionClient(fail_cfg).call_json("test", dummy_png)
    b_res = VisionClient(bad_cfg).call_json("test", dummy_png)
    print(json.dumps({
        "offlineDisabled": not offline_cfg["enabled"],
        "noFallbackCfg": {
            "primary": no_fb_cfg["primary"],
            "fallback": no_fb_cfg["fallback"],
            "chainLen": len(no_fb_cfg["chain"]),
        },
        "geminiOk": g_res,
        "failoverOk": f_res,
        "fallbackHitCount": state["fallback_hits"],
        "badJsonSafe": b_res,
    }))
finally:
    srv.shutdown()
    srv.server_close()
`);
    assert.equal(out.offlineDisabled, true);
    assert.deepEqual(out.noFallbackCfg, { primary: 'gemini', fallback: null, chainLen: 1 });
    assert.deepEqual(
      resolveVisionRuntimeStatus({
        OFFLINE_STRICT: 'false',
        GAD_VISION_PRIMARY: 'gemini',
        GAD_VISION_FALLBACK: 'none',
        GEMINI_API_KEY: 'k1',
        GROQ_API_KEY: 'k2',
      }),
      { mode: 'hybrid', primaryProvider: 'gemini', fallbackProvider: null }
    );
    assert.equal(out.geminiOk?.revisedText, '2225');
    assert.equal(out.failoverOk?.fullNote, 'From Groq fallback');
    assert.equal(out.fallbackHitCount, 1);
    assert.equal(out.badJsonSafe, null);
  });

  it('fails closed when OFFLINE_STRICT is unset and preserves markupLocked/alternateValues in verify_and_recover_gsheet_specs (REV-001/REV-003)', () => {
    const out = runPyJson<{
      unsetDisabled: boolean;
      maxCallsZeroDisabled: boolean;
      keptLocked: boolean;
      keptStatus: string;
      hwLocked: boolean;
      hwAlts: string[];
    }>(`
import json, fitz
from unittest.mock import patch
from extractors.vision_client import resolve_vision_config, verify_and_recover_gsheet_specs

unset_cfg = resolve_vision_config({"GEMINI_API_KEY": "k1"})
zero_cfg = resolve_vision_config({"OFFLINE_STRICT": "false", "GEMINI_API_KEY": "k1", "GAD_VISION_MAX_CALLS_PER_RUN": "0"})

class FakeClient:
    enabled = True
    def remaining_budget(self):
        return 5
    def call_json(self, prompt, png_bytes):
        return {
            "elevators": ["A1"],
            "specs": [
                {"elevatorId": "A1", "canonicalKey": "rated_load", "rawValue": "1000 kg", "printedValue": "1000 kg", "handwrittenOverride": None},
                {"elevatorId": "A1", "canonicalKey": "rated_speed", "rawValue": "1.0 m/s", "printedValue": "1.0 m/s", "handwrittenOverride": "1.5 m/s"},
            ]
        }

doc = fitz.open()
page = doc.new_page(width=600, height=400)
existing = [
    {"canonicalKey": "rated_load", "elevatorScope": ["A1"], "rawValue": "1000 kg", "numericValue": 1000.0, "unit": "kg", "confidence": 0.9, "verificationStatus": "NEEDS_VERIFICATION", "markupLocked": True},
    {"canonicalKey": "rated_speed", "elevatorScope": ["A1"], "rawValue": "1.0 m/s", "numericValue": 1.0, "unit": "m/s", "confidence": 0.95, "verificationStatus": "VERIFIED"},
]
out_specs = verify_and_recover_gsheet_specs(page, 0, 0.0, (0, 0, 1, 1), existing, ["A1"], 1, FakeClient(), has_ink_overlap=True)
doc.close()
by_k = {s["canonicalKey"]: s for s in out_specs}
print(json.dumps({
    "unsetDisabled": not unset_cfg["enabled"],
    "maxCallsZeroDisabled": not zero_cfg["enabled"],
    "keptLocked": bool(by_k["rated_load"].get("markupLocked")),
    "keptStatus": by_k["rated_load"].get("verificationStatus"),
    "hwLocked": bool(by_k["rated_speed"].get("markupLocked")),
    "hwAlts": by_k["rated_speed"].get("alternateValues") or [],
}))
`);
    assert.equal(out.unsetDisabled, true);
    assert.equal(out.maxCallsZeroDisabled, true);
    assert.equal(out.keptLocked, true);
    assert.equal(out.keptStatus, 'NEEDS_VERIFICATION');
    assert.equal(out.hwLocked, true);
    assert.deepEqual(out.hwAlts, ['1.5 m/s']);
  });

  it('validates Vision keys, rejects bool/out-of-bounds/non-HTTP URLs, degrades bad confidence safely, and honors GAD_OCR_VERIFY_THRESHOLD (REV-014/REV-024)', () => {
    const out = runPyJson<{
      fileSchemeBlocked: boolean;
      badConf: number;
      dimKeys: string[];
      calloutStatus: string | null;
    }>(`
import json, fitz
from extractors.tokens import SpatialToken
from extractors.callouts_and_msl import extract_dimension_and_hardware_callouts
from extractors.vision_client import _http_post_json, transcribe_markup_crops, verify_and_recover_dim_view

file_blocked = False
try:
    _http_post_json("file:///etc/passwd", {}, {}, 1.0)
except ValueError:
    file_blocked = True

class MarkupClient:
    enabled = True
    def remaining_budget(self):
        return 5
    def call_json(self, prompt, png_bytes):
        return {"isNoiseOrStamp": False, "markupAction": "NOTE", "fullNote": "Check", "confidence": "high"}

class DimClient:
    enabled = True
    def remaining_budget(self):
        return 5
    def call_json(self, prompt, png_bytes):
        return {"dims": [
            {"canonicalKey": "hallucinated_key", "rawValue": "2000 mm", "numericValue": 2000},
            {"canonicalKey": "shaft_width_ww", "rawValue": "true", "numericValue": True},
            {"canonicalKey": "shaft_headroom_sh", "rawValue": "999999 mm", "numericValue": 999999},
            {"canonicalKey": "shaft_width_ww", "rawValue": "2100 mm", "numericValue": 2100},
        ]}

doc = fitz.open()
page = doc.new_page(width=600, height=400)
mks = transcribe_markup_crops(page, 0, 0.0, [{"rectNorm": [0.1, 0.1, 0.2, 0.2], "markupId": "m1"}], ["A1"], MarkupClient())
dims = verify_and_recover_dim_view(page, 0, 0.0, [], ["A1"], 1, DimClient())
doc.close()

toks = [SpatialToken(0.2, 0.4, 0.3, 0.43, "2125 WW", "RAPIDOCR_CROP", 0.91)]
callouts = extract_dimension_and_hardware_callouts(toks, 1, ["A1"], "RAPIDOCR_CROP", sheet_category="I_SHEET")
print(json.dumps({
    "fileSchemeBlocked": file_blocked,
    "badConf": mks[0]["confidence"],
    "dimKeys": [d["canonicalKey"] for d in dims],
    "calloutStatus": callouts[0].get("verificationStatus") if callouts else None,
}))
`, { GAD_OCR_VERIFY_THRESHOLD: '0.95' });
    assert.equal(out.fileSchemeBlocked, true);
    assert.equal(out.badConf, 0);
    assert.deepEqual(out.dimKeys, ['shaft_width_ww']);
    assert.equal(out.calloutStatus, 'NEEDS_VERIFICATION');
  });
});
