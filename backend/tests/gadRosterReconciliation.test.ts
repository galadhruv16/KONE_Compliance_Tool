import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { promisify } from 'node:util';
import { resolvePythonExecutable } from '../src/services/gads/pythonWorker.js';
import {
  buildConfirmedRosterFromDecisions,
  mergeSlAndApprovedGSheetCandidates,
  parseLiftCanonicalParts,
  reconcileDeclaredRoster,
  RosterReconciliationError,
  scopeConfirmedRosterForSlot,
} from '../src/services/gads/rosterReconciliation.js';
import { GadGSheetScanSlotResult } from '../src/types/gad.js';

const execFileAsync = promisify(execFile);

function makeScan(
  elevators: string[],
  sapByElevator: Record<string, string> = {},
  pageNumber = 1
): GadGSheetScanSlotResult {
  return {
    totalActivePagesChecked: 7,
    gSheetPages: elevators.length
      ? [
          {
            pageNumber,
            sheetCode: 'G-1',
            drawingNumber: null,
            equipmentRaw: elevators.join(', '),
            detectedElevators: elevators,
            sapByElevator,
            similarToCoveredElevators: [],
            sourceMethod: 'NATIVE_AND_SHX',
            confidence: 0.94,
          },
        ]
      : [],
    detectedElevators: elevators,
    sapByElevator,
    warnings: [],
  };
}

describe('Phase W2 — Declared Roster Reconciliation & G-Sheet Pre-Scan', () => {
  const now = '2026-12-21T10:00:00.000Z';

  it('1. matches exact elevator names on both SL and Approved G-Sheets cleanly', () => {
    const state = reconcileDeclaredRoster(
      { expectedCount: 1, declaredNames: ['B-FL01'], updatedAt: now },
      makeScan(['B-FL01'], { 'B-FL01': '46296785' }),
      makeScan(['B-FL01'], { 'B-FL01': '46296785' }),
      now
    );
    assert.strictEqual(state.hasConflicts, false);
    assert.strictEqual(state.countMismatch, false);
    assert.strictEqual(state.items.length, 1);
    assert.strictEqual(state.items[0]!.matchStatus, 'EXACT_MATCH');
    assert.strictEqual(state.items[0]!.userDecision, 'APPROVED_SCANNED');
    assert.strictEqual(state.items[0]!.resolvedCanonicalId, 'B-FL01');
  });

  it('2. flags FL 01 vs B-FL01 as MINOR_DIFF_MATCH requiring explicit approval', () => {
    const state = reconcileDeclaredRoster(
      { expectedCount: 1, declaredNames: ['FL 01'], updatedAt: now },
      makeScan(['B-FL01'], { 'B-FL01': '46296785' }),
      makeScan(['B-FL01'], { 'B-FL01': '46296785' }),
      now
    );
    assert.strictEqual(state.hasConflicts, true);
    assert.strictEqual(state.countMismatch, false);
    assert.strictEqual(state.items[0]!.matchStatus, 'MINOR_DIFF_MATCH');
    assert.strictEqual(state.items[0]!.suggestedCanonicalId, 'B-FL01');
    assert.strictEqual(state.items[0]!.userDecision, 'PENDING');
    assert.ok(state.items[0]!.diffReason.includes('FL 01'));
    assert.ok(state.items[0]!.diffReason.includes('B-FL01'));
  });

  it('3. matches FL 1 vs B FL 1 as MINOR_DIFF_MATCH with canonical key parity', () => {
    assert.deepStrictEqual(parseLiftCanonicalParts('FL 1'), {
      display: 'FL1',
      compactKey: 'FL1',
      coreKey: 'FL1',
      prefix: '',
      coreType: 'FL',
      numberInt: 1,
    });
    assert.deepStrictEqual(parseLiftCanonicalParts('B FL 1'), {
      display: 'B-FL1',
      compactKey: 'BFL1',
      coreKey: 'FL1',
      prefix: 'B',
      coreType: 'FL',
      numberInt: 1,
    });
    const state = reconcileDeclaredRoster(
      { expectedCount: 1, declaredNames: ['FL 1'], updatedAt: now },
      makeScan(['B FL 1']),
      makeScan(['B FL 1']),
      now
    );
    assert.strictEqual(state.items[0]!.matchStatus, 'MINOR_DIFF_MATCH');
    assert.strictEqual(state.items[0]!.suggestedCanonicalId, 'B-FL1');
  });

  it('4. merges BFL01 and B-FL01 via compactKey/hyphen preference and flags MINOR_DIFF_MATCH', () => {
    const state = reconcileDeclaredRoster(
      { expectedCount: 1, declaredNames: ['BFL01'], updatedAt: now },
      makeScan(['B-FL01'], { 'B-FL01': '46296785' }),
      makeScan(['BFL01'], { BFL01: '46296785' }),
      now
    );
    assert.strictEqual(state.detectedUniqueCount, 1);
    assert.strictEqual(state.items[0]!.matchStatus, 'MINOR_DIFF_MATCH');
    assert.strictEqual(state.items[0]!.suggestedCanonicalId, 'B-FL01');
  });

  it('5. merges SL and Approved G-Sheet candidates via shared 7-10 digit SAP ID', () => {
    const merged = mergeSlAndApprovedGSheetCandidates(
      makeScan(['T1-PE01'], { 'T1-PE01': '46296785' }),
      makeScan(['B-PE01'], { 'B-PE01': '46296785' })
    );
    assert.strictEqual(merged.length, 1);
    assert.deepStrictEqual(merged[0]!.sapNumbers, ['46296785']);
    assert.strictEqual(merged[0]!.slDetectedName, 'T1-PE01');
    assert.strictEqual(merged[0]!.approvedDetectedName, 'B-PE01');
  });

  it('6. never auto-resolves ambiguous FL 1 vs A-FL01 and B-FL01 (AMBIGUOUS_CONFLICT)', () => {
    const state = reconcileDeclaredRoster(
      { expectedCount: 1, declaredNames: ['FL 1'], updatedAt: now },
      makeScan(['A-FL01', 'B-FL01']),
      makeScan(['A-FL01', 'B-FL01']),
      now
    );
    assert.strictEqual(state.hasConflicts, true);
    assert.strictEqual(state.countMismatch, true);
    assert.strictEqual(state.items[0]!.matchStatus, 'AMBIGUOUS_CONFLICT');
    assert.strictEqual(state.items[0]!.userDecision, 'PENDING');
    assert.deepStrictEqual(state.items[0]!.candidateOptions, ['A-FL01', 'B-FL01']);
    assert.strictEqual(state.items[0]!.suggestedCanonicalId, null);
  });

  it('7. flags missing Approved G-Sheet lift as PARTIAL_PDF_MATCH', () => {
    const state = reconcileDeclaredRoster(
      { expectedCount: 1, declaredNames: ['B-FL01'], updatedAt: now },
      makeScan(['B-FL01'], { 'B-FL01': '46296785' }),
      makeScan([]),
      now
    );
    assert.strictEqual(state.hasConflicts, true);
    assert.strictEqual(state.items[0]!.matchStatus, 'PARTIAL_PDF_MATCH');
    assert.strictEqual(state.items[0]!.slDetectedName, 'B-FL01');
    assert.strictEqual(state.items[0]!.approvedDetectedName, null);
    assert.strictEqual(state.items[0]!.userDecision, 'PENDING');
  });

  it('8. surfaces extra G-Sheet elevator and count mismatch', () => {
    const state = reconcileDeclaredRoster(
      { expectedCount: 1, declaredNames: ['PE01'], updatedAt: now },
      makeScan(['PE01', 'PE02']),
      makeScan(['PE01', 'PE02']),
      now
    );
    assert.strictEqual(state.countMismatch, true);
    assert.strictEqual(state.detectedUniqueCount, 2);
    assert.strictEqual(state.items[0]!.matchStatus, 'EXACT_MATCH');
    assert.strictEqual(state.items[1]!.matchStatus, 'EXTRA_IN_GSHEET');
    assert.strictEqual(state.items[1]!.declaredName, null);
    assert.strictEqual(state.items[1]!.suggestedCanonicalId, 'PE02');
  });

  it('9. flags declared elevator absent from both G-Sheets as MISSING_IN_GSHEET with remaining options', () => {
    const state = reconcileDeclaredRoster(
      { expectedCount: 1, declaredNames: ['SE99'], updatedAt: now },
      makeScan(['PE01']),
      makeScan(['PE01']),
      now
    );
    assert.strictEqual(state.items[0]!.matchStatus, 'MISSING_IN_GSHEET');
    assert.deepStrictEqual(state.items[0]!.candidateOptions, ['PE01']);
    assert.strictEqual(state.items[1]!.matchStatus, 'EXTRA_IN_GSHEET');
  });

  it('10. fails loudly when confirming with unresolved PENDING conflict or duplicate canonical ID', () => {
    const state = reconcileDeclaredRoster(
      { expectedCount: 1, declaredNames: ['FL 01'], updatedAt: now },
      makeScan(['B-FL01'], { 'B-FL01': '46296785' }),
      makeScan(['B-FL01'], { 'B-FL01': '46296785' }),
      now
    );
    assert.throws(
      () => buildConfirmedRosterFromDecisions(state, []),
      (err: unknown) =>
        err instanceof RosterReconciliationError && err.code === 'ROSTER_CONFLICT_UNRESOLVED'
    );

    const confirmed = buildConfirmedRosterFromDecisions(state, [
      { itemId: state.items[0]!.itemId, decision: 'APPROVED_SCANNED' },
    ]);
    assert.strictEqual(confirmed.confirmedRoster.length, 1);
    assert.strictEqual(confirmed.confirmedRoster[0]!.canonicalId, 'B-FL01');
    assert.deepStrictEqual(confirmed.confirmedRoster[0]!.sapNumbers, ['46296785']);
    assert.ok(confirmed.confirmedRoster[0]!.aliases.includes('FL 01'));
    assert.ok(confirmed.confirmedRoster[0]!.aliases.includes('BFL01'));

    assert.throws(
      () =>
        buildConfirmedRosterFromDecisions(state, [
          { itemId: state.items[0]!.itemId, decision: 'EXCLUDED' },
        ]),
      (err: unknown) =>
        err instanceof RosterReconciliationError && err.code === 'INVALID_ROSTER_DECISION'
    );
  });

  it('11. runs Python scan_gsheets_only (SHX) and enforces confirmedRoster anti-phantom lock', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-w2-gscan-'));
    try {
      const pyExe = await resolvePythonExecutable();
      const pythonDir = path.resolve(__dirname, '../python');
      const script = `
import json, sys
from pathlib import Path
import fitz

sys.path.insert(0, ${JSON.stringify(pythonDir)})
from discovery.pipeline import scan_gsheets_only, discover_pages

pdf_path = Path(${JSON.stringify(path.join(tmpDir, 'multi_g.pdf'))})
doc = fitz.open()
def add_shx(pg, x, y, txt):
    a = pg.add_freetext_annot(fitz.Rect(x, y, x + 240, y + 18), txt)
    a.set_info(title="AutoCAD SHX Text", content=txt)
    a.update()

p1 = doc.new_page(width=1190, height=842)
add_shx(p1, 50, 40, "TECHNICAL SPECIFICATION FOR ELEVATOR")
add_shx(p1, 50, 62, "Equipment Number B-FL01(46296785)")
add_shx(p1, 700, 720, "GENERAL DRAWING")
add_shx(p1, 700, 750, "T-000111222-01-01-G-1")
for k in range(18):
    add_shx(p1, 50, 120 + k * 25, f"Row {k}")

p2 = doc.new_page(width=1190, height=842)
add_shx(p2, 50, 40, "CAR AND SHAFT PLAN FOR ELEVATOR(S): B-FL01(46296785)")
add_shx(p2, 50, 65, "NOISE PHANTOM: Z9")
add_shx(p2, 700, 720, "INSTALLATION LAYOUT")
add_shx(p2, 700, 750, "T-000111222-01-01-I-1")
for k in range(18):
    add_shx(p2, 50, 120 + k * 25, f"Dim {k}")

doc.save(str(pdf_path))
doc.close()

gscan_spec = Path(${JSON.stringify(path.join(tmpDir, 'gscan_spec.json'))})
gscan_spec.write_text(json.dumps({
    "pdfPath": str(pdf_path),
    "originalName": "multi_g.pdf",
    "mode": "G_SHEETS_ONLY",
    "pages": [{"pageNumber": 1, "rotationDeg": 0, "skewDeg": 0.0}, {"pageNumber": 2, "rotationDeg": 0, "skewDeg": 0.0}]
}), encoding="utf-8")
gscan = scan_gsheets_only(gscan_spec)

disc_spec = Path(${JSON.stringify(path.join(tmpDir, 'disc_spec.json'))})
disc_spec.write_text(json.dumps({
    "pdfPath": str(pdf_path),
    "originalName": "multi_g.pdf",
    "pages": [{"pageNumber": 1, "rotationDeg": 0, "skewDeg": 0.0}, {"pageNumber": 2, "rotationDeg": 0, "skewDeg": 0.0}],
    "confirmedRoster": [{
        "canonicalId": "B-FL01",
        "declaredName": "FL 01",
        "aliases": ["B-FL01", "BFL01", "FL 01"],
        "sapNumbers": ["46296785"],
        "inSlGSheet": True,
        "inApprovedGSheet": True
    }]
}), encoding="utf-8")
disc = discover_pages(disc_spec)
print(json.dumps({"gscan": gscan, "disc": disc}))
`;
      const { stdout } = await execFileAsync(pyExe, ['-c', script], {
        timeout: 60000,
        windowsHide: true,
      });
      const out = JSON.parse(stdout.trim());
      assert.strictEqual(out.gscan.ok, true);
      assert.strictEqual(out.gscan.gSheetPages.length, 1);
      assert.deepStrictEqual(out.gscan.detectedElevators, ['B-FL01']);
      assert.strictEqual(out.gscan.sapByElevator['B-FL01'], '46296785');
      assert.strictEqual(out.disc.ok, true);
      assert.deepStrictEqual(out.disc.pages[0].elevatorIds, ['B-FL01']);
      assert.deepStrictEqual(out.disc.pages[1].elevatorIds, ['B-FL01']);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('12. blocks cross-tower/conflicting-SAP auto-approval (C2) and order-dependent greedy claiming (M3)', () => {
    const sapConflict = reconcileDeclaredRoster(
      { expectedCount: 1, declaredNames: ['A-FL01'], updatedAt: now },
      makeScan(['A-FL01'], { 'A-FL01': '11111111' }),
      makeScan(['B-FL01'], { 'B-FL01': '22222222' }),
      now
    );
    assert.strictEqual(sapConflict.hasConflicts, true);
    assert.notStrictEqual(sapConflict.items[0]!.matchStatus, 'EXACT_MATCH');
    assert.strictEqual(sapConflict.items[0]!.userDecision, 'PENDING');

    const crossSideDiff = reconcileDeclaredRoster(
      { expectedCount: 1, declaredNames: ['A-FL01'], updatedAt: now },
      makeScan(['A-FL01']),
      makeScan(['FL01']),
      now
    );
    assert.strictEqual(crossSideDiff.items[0]!.matchStatus, 'MINOR_DIFF_MATCH');
    assert.strictEqual(crossSideDiff.items[0]!.userDecision, 'PENDING');

    const greedy = reconcileDeclaredRoster(
      { expectedCount: 2, declaredNames: ['A-FL01', 'B-FL01'], updatedAt: now },
      makeScan(['C-FL01']),
      makeScan(['C-FL01']),
      now
    );
    assert.strictEqual(greedy.items[0]!.matchStatus, 'AMBIGUOUS_CONFLICT');
    assert.strictEqual(greedy.items[1]!.matchStatus, 'AMBIGUOUS_CONFLICT');
  });

  it('13. rejects duplicate canonical IDs across decisions, handles KEEP_DECLARED/CUSTOM_NAME/MANUAL_LINK, and parses M1 tags', () => {
    assert.strictEqual(parseLiftCanonicalParts('LIFT-1').coreKey, 'LIFT1');
    assert.strictEqual(parseLiftCanonicalParts('LIFT - 1').coreKey, 'LIFT1');
    assert.strictEqual(parseLiftCanonicalParts('T1-01').coreKey, '1');
    assert.strictEqual(parseLiftCanonicalParts('T1-01').prefix, 'T1');
    assert.strictEqual(parseLiftCanonicalParts('SHL01').coreKey, 'SHL1');
    assert.strictEqual(parseLiftCanonicalParts('SHL01').prefix, '');
    assert.strictEqual(parseLiftCanonicalParts('B - FL 01').compactKey, 'BFL1');
    assert.strictEqual(parseLiftCanonicalParts('BFL01').compactKey, 'BFL1');
    assert.strictEqual(parseLiftCanonicalParts('B-FLO1').compactKey, 'BFL1');
    assert.strictEqual(parseLiftCanonicalParts('T1-PE0I').display, 'T1-PE01');

    // Duplicate canonical IDs rejected (L6 #10)
    const dupState = reconcileDeclaredRoster(
      { expectedCount: 2, declaredNames: ['A-FL01', 'B-FL01'], updatedAt: now },
      makeScan(['C-FL01']),
      makeScan(['C-FL01']),
      now
    );
    assert.strictEqual(dupState.items.length, 3);
    const extraItemId = dupState.items[2]!.itemId;
    assert.throws(
      () =>
        buildConfirmedRosterFromDecisions(dupState, [
          { itemId: dupState.items[0]!.itemId, decision: 'CUSTOM_NAME', customName: 'B-FL01' },
          { itemId: dupState.items[1]!.itemId, decision: 'CUSTOM_NAME', customName: 'BFL01' },
          { itemId: extraItemId, decision: 'EXCLUDED' },
        ]),
      (err: unknown) =>
        err instanceof RosterReconciliationError && err.code === 'INVALID_ROSTER_DECISION'
    );

    // KEEP_DECLARED, CUSTOM_NAME, MANUAL_LINK, and legacy undefined declaredRoster
    const kept = buildConfirmedRosterFromDecisions(dupState, [
      { itemId: dupState.items[0]!.itemId, decision: 'KEEP_DECLARED' },
      { itemId: dupState.items[1]!.itemId, decision: 'MANUAL_LINK', linkedScannedName: 'c - fl 01' },
      { itemId: extraItemId, decision: 'EXCLUDED' },
    ]);
    assert.strictEqual(kept.confirmedRoster.length, 2);
    assert.strictEqual(kept.confirmedRoster[0]!.canonicalId, 'A-FL01');
    assert.strictEqual(kept.confirmedRoster[1]!.canonicalId, 'C-FL01');

    const legacy = reconcileDeclaredRoster(undefined, makeScan(['B-FL01']), makeScan(['B-FL01']), now);
    assert.strictEqual(legacy.expectedCount, 1);
    assert.strictEqual(legacy.detectedUniqueCount, 1);
  });

  it('14. preserves CUSTOM_NAME confirmedRoster detection during Python discover_pages (H1)', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-w2-h1-'));
    try {
      const pyExe = await resolvePythonExecutable();
      const pythonDir = path.resolve(__dirname, '../python');
      const script = `
import json, sys
from pathlib import Path
import fitz

sys.path.insert(0, ${JSON.stringify(pythonDir)})
from discovery.pipeline import discover_pages

pdf_path = Path(${JSON.stringify(path.join(tmpDir, 'custom_name.pdf'))})
doc = fitz.open()
def add_shx(pg, x, y, txt):
    a = pg.add_freetext_annot(fitz.Rect(x, y, x + 260, y + 18), txt)
    a.set_info(title="AutoCAD SHX Text", content=txt)
    a.update()

p1 = doc.new_page(width=1190, height=842)
add_shx(p1, 50, 40, "TECHNICAL SPECIFICATION FOR ELEVATOR")
add_shx(p1, 50, 62, "Equipment Number B-FL01(46296785)")
add_shx(p1, 700, 720, "GENERAL DRAWING")
add_shx(p1, 700, 750, "T-000111222-01-01-G-1")
for k in range(18):
    add_shx(p1, 50, 120 + k * 25, f"Row {k}")

p2 = doc.new_page(width=1190, height=842)
add_shx(p2, 50, 40, "TECHNICAL SPECIFICATION FOR ELEVATOR")
add_shx(p2, 50, 62, "Equipment Number A-PE01(46296786)")
add_shx(p2, 700, 720, "GENERAL DRAWING")
add_shx(p2, 700, 750, "T-000111222-01-01-G-2")
for k in range(18):
    add_shx(p2, 50, 120 + k * 25, f"Row {k}")

doc.save(str(pdf_path))
doc.close()

disc_spec = Path(${JSON.stringify(path.join(tmpDir, 'disc_h1.json'))})
disc_spec.write_text(json.dumps({
    "pdfPath": str(pdf_path),
    "originalName": "custom_name.pdf",
    "pages": [{"pageNumber": 1, "rotationDeg": 0, "skewDeg": 0.0}, {"pageNumber": 2, "rotationDeg": 0, "skewDeg": 0.0}],
    "confirmedRoster": [
        {
            "canonicalId": "FIRE-1",
            "declaredName": "FIRE-1",
            "aliases": ["B-FL01", "BFL01"],
            "sapNumbers": ["46296785"],
            "inSlGSheet": True,
            "inApprovedGSheet": True
        },
        {
            "canonicalId": "A-PE01",
            "declaredName": "A-PE01",
            "aliases": ["A-PE01"],
            "sapNumbers": ["46296786"],
            "inSlGSheet": True,
            "inApprovedGSheet": True
        }
    ]
}), encoding="utf-8")
print(json.dumps(discover_pages(disc_spec)))
`;
      const { stdout } = await execFileAsync(pyExe, ['-c', script], {
        timeout: 60000,
        windowsHide: true,
      });
      const out = JSON.parse(stdout.trim());
      assert.strictEqual(out.ok, true);
      assert.deepStrictEqual(out.pages[0].elevatorIds, ['FIRE-1']);
      assert.deepStrictEqual(out.pages[1].elevatorIds, ['A-PE01']);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('15. isolates Pass 2 tiers (N1) and blocks Pass 2/3 SAP conflicts with clean MANUAL_LINK resolution (N3)', () => {
    // N1: compactKey match ("PE 01") must NOT be blocked by fuzzy hit ("FE 01")
    const compactVsFuzzy = reconcileDeclaredRoster(
      { expectedCount: 2, declaredNames: ['PE 01', 'FE 01'], updatedAt: now },
      makeScan(['PE01']),
      makeScan(['PE01']),
      now
    );
    assert.strictEqual(compactVsFuzzy.items[0]!.matchStatus, 'MINOR_DIFF_MATCH');
    assert.strictEqual(compactVsFuzzy.items[0]!.suggestedCanonicalId, 'PE01');
    assert.strictEqual(compactVsFuzzy.items[1]!.matchStatus, 'MISSING_IN_GSHEET');

    // N1: compactKey match ("B FL 01") must NOT be blocked by coreKey hit ("A-FL01")
    const compactVsCore = reconcileDeclaredRoster(
      { expectedCount: 2, declaredNames: ['B FL 01', 'A-FL01'], updatedAt: now },
      makeScan(['B-FL01']),
      makeScan(['B-FL01']),
      now
    );
    assert.strictEqual(compactVsCore.items[0]!.matchStatus, 'MINOR_DIFF_MATCH');
    assert.strictEqual(compactVsCore.items[0]!.suggestedCanonicalId, 'B-FL01');
    assert.strictEqual(compactVsCore.items[1]!.matchStatus, 'MISSING_IN_GSHEET');

    // N3: Pass 2 must detect SAP conflict and emit AMBIGUOUS_CONFLICT with canonicalId option
    const pass2Sap = reconcileDeclaredRoster(
      { expectedCount: 1, declaredNames: ['A FL 01'], updatedAt: now },
      makeScan(['A-FL01'], { 'A-FL01': '11111111' }),
      makeScan(['A-FL01'], { 'A-FL01': '22222222' }),
      now
    );
    assert.strictEqual(pass2Sap.items[0]!.matchStatus, 'AMBIGUOUS_CONFLICT');
    assert.deepStrictEqual(pass2Sap.items[0]!.candidateOptions, ['A-FL01']);

    // N3: Pass 3 compactKey merge must NOT combine entries with conflicting SAPs
    const pass3Sap = reconcileDeclaredRoster(
      { expectedCount: 1, declaredNames: ['B-FL01'], updatedAt: now },
      makeScan(['B-FL01'], { 'B-FL01': '11111111' }),
      makeScan(['BFL01'], { BFL01: '22222222' }),
      now
    );
    assert.strictEqual(pass3Sap.detectedUniqueCount, 2);
    assert.strictEqual(pass3Sap.items[0]!.matchStatus, 'PARTIAL_PDF_MATCH');
    assert.strictEqual(pass3Sap.items[1]!.matchStatus, 'EXTRA_IN_GSHEET');
    assert.strictEqual(pass3Sap.items[1]!.suggestedCanonicalId, 'BFL01');

    // N3: ambiguous MANUAL_LINK compactKey shared by >=2 candidates must throw instead of silently picking one
    assert.throws(
      () =>
        buildConfirmedRosterFromDecisions(pass3Sap, [
          { itemId: pass3Sap.items[0]!.itemId, decision: 'MANUAL_LINK', linkedScannedName: 'BFL1' },
          { itemId: pass3Sap.items[1]!.itemId, decision: 'EXCLUDED' },
        ]),
      (err: unknown) =>
        err instanceof RosterReconciliationError && err.code === 'INVALID_ROSTER_DECISION'
    );

    // N3: MANUAL_LINK resolves cleanly via unambiguous alias/display variant
    const aliasLinkState = reconcileDeclaredRoster(
      { expectedCount: 1, declaredNames: ['T9-PE09'], updatedAt: now },
      makeScan(['B-FL01']),
      makeScan(['BFL01']),
      now
    );
    const linked = buildConfirmedRosterFromDecisions(aliasLinkState, [
      { itemId: aliasLinkState.items[0]!.itemId, decision: 'MANUAL_LINK', linkedScannedName: 'BFL01' },
      { itemId: aliasLinkState.items[1]!.itemId, decision: 'EXCLUDED' },
    ]);
    assert.strictEqual(linked.confirmedRoster[0]!.canonicalId, 'B-FL01');
  });

  it('recognizes pure-alpha lift names like CPL and T1-CPL in canonical parsing and Python slot extraction', async () => {
    assert.deepStrictEqual(parseLiftCanonicalParts('CPL'), {
      display: 'CPL',
      compactKey: 'CPL',
      coreKey: 'CPL',
      prefix: '',
      coreType: 'CPL',
      numberInt: null,
    });
    assert.deepStrictEqual(parseLiftCanonicalParts('T1-CPL'), {
      display: 'T1-CPL',
      compactKey: 'T1CPL',
      coreKey: 'CPL',
      prefix: 'T1',
      coreType: 'CPL',
      numberInt: null,
    });

    const state = reconcileDeclaredRoster(
      { expectedCount: 1, declaredNames: ['CPL'], updatedAt: now },
      makeScan(['CPL'], { CPL: '45909971' }),
      makeScan(['CPL'], { CPL: '45909971' }),
      now
    );
    assert.strictEqual(state.hasConflicts, false);
    assert.strictEqual(state.items[0]!.matchStatus, 'EXACT_MATCH');
    assert.strictEqual(state.items[0]!.resolvedCanonicalId, 'CPL');

    const py = await resolvePythonExecutable();
    const pyCode = [
      'import json, sys',
      "sys.path.insert(0, 'python')",
      'from pdf_utils import extract_slot_lift_ids, lift_canonical_key',
      'from discovery.equipment import extract_inline_lift_sap_pairs',
      'from dwg.discovery import expand_dwg_lift_ranges',
      'out = {',
      "  'bare': extract_slot_lift_ids('CPL'),",
      "  'mixed': extract_slot_lift_ids('Equipment Number: CPL, PL01'),",
      "  'prefixed': extract_slot_lift_ids('T1-CPL'),",
      "  'wordPrefixed': extract_slot_lift_ids('LIFT CPL'),",
      "  'stopwords': extract_slot_lift_ids('ALL FFL MRL CWT OSG COP L1+L2+L3+N+PE'),",
      "  'sap': extract_inline_lift_sap_pairs(['CPL (45909971)']),",
      "  'dwg': expand_dwg_lift_ranges('CPL', trusted_slot=True),",
      "  'canon': lift_canonical_key('T1-CPL'),",
      '}',
      'print(json.dumps(out))',
    ].join('\n');
    const { stdout } = await execFileAsync(py, ['-c', pyCode], {
      cwd: process.cwd().endsWith('backend') ? process.cwd() : path.resolve(process.cwd(), 'backend'),
    });
    const parsed = JSON.parse(stdout.trim());
    assert.deepStrictEqual(parsed.bare, ['CPL']);
    assert.deepStrictEqual(parsed.mixed, ['PL01', 'CPL']);
    assert.deepStrictEqual(parsed.prefixed, ['T1-CPL']);
    assert.deepStrictEqual(parsed.wordPrefixed, ['CPL']);
    assert.deepStrictEqual(parsed.stopwords, []);
    assert.deepStrictEqual(parsed.sap, { '45909971': 'CPL' });
    assert.deepStrictEqual(parsed.dwg, ['CPL']);
    assert.strictEqual(parsed.canon.prefix, 'T1');
    assert.strictEqual(parsed.canon.coreKey, 'CPL');
  });

  it('isolates slAliases from approvedAliases via scopeConfirmedRosterForSlot when SL/Approved names swap', () => {
    const now = '2026-12-29T00:00:00.000Z';
    const state = reconcileDeclaredRoster(
      { expectedCount: 2, declaredNames: ['B-FL1', 'B-FL2'], updatedAt: now },
      makeScan(['B-FL1', 'B-FL2'], { 'B-FL1': '45909970', 'B-FL2': '45909971' }),
      makeScan(['FL2', 'FL1'], { FL2: '45909970', FL1: '45909971' }),
      now
    );
    const { confirmedRoster } = buildConfirmedRosterFromDecisions(
      state,
      state.items.map((item) => ({ itemId: item.itemId, decision: 'APPROVED_SCANNED' }))
    );

    const bfl1 = confirmedRoster.find((e) => e.canonicalId === 'B-FL1')!;
    const bfl2 = confirmedRoster.find((e) => e.canonicalId === 'B-FL2')!;
    assert.ok(bfl1.aliases.includes('FL2'));
    assert.ok(bfl2.aliases.includes('FL1'));

    const slRoster = scopeConfirmedRosterForSlot(confirmedRoster, 'sl')!;
    const appRoster = scopeConfirmedRosterForSlot(confirmedRoster, 'approved')!;

    assert.ok(slRoster.find((e) => e.canonicalId === 'B-FL1')!.aliases.includes('B-FL1'));
    assert.strictEqual(slRoster.find((e) => e.canonicalId === 'B-FL1')!.aliases.includes('FL2'), false);
    assert.ok(slRoster.find((e) => e.canonicalId === 'B-FL2')!.aliases.includes('B-FL2'));
    assert.strictEqual(slRoster.find((e) => e.canonicalId === 'B-FL2')!.aliases.includes('FL1'), false);

    assert.ok(appRoster.find((e) => e.canonicalId === 'B-FL1')!.aliases.includes('FL2'));
    assert.strictEqual(appRoster.find((e) => e.canonicalId === 'B-FL1')!.aliases.includes('B-FL2'), false);
    assert.ok(appRoster.find((e) => e.canonicalId === 'B-FL2')!.aliases.includes('FL1'));
    assert.strictEqual(appRoster.find((e) => e.canonicalId === 'B-FL2')!.aliases.includes('B-FL1'), false);
  });
});
