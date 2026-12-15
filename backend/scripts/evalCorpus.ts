import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { runDeterministicComparison } from '../src/services/gads/comparisonEngine.service.js';
import { proposeProjectMapping } from '../src/services/gads/mappingProposal.service.js';
import { PythonPageTriageWorker } from '../src/services/gads/pageTriage.service.js';
import { PythonPdfInventoryInspector } from '../src/services/gads/pdfInventory.service.js';
import { PythonSheetDiscoveryWorker } from '../src/services/gads/sheetDiscovery.service.js';
import { PythonSpecExtractionWorker } from '../src/services/gads/specExtraction.service.js';
import {
  GadPageDiscovery,
  GadPageExtractionResult,
  GadPageTriageState,
  GadProjectExtractionData,
  GadProjectMapping,
} from '../src/types/gad.js';

interface TruthSheetSpec {
  slot: 'sl' | 'approved';
  pageNumber: number;
  sheetCategory: string;
}

interface TruthDiscrepancySpec {
  elevatorId?: string;
  canonicalKey: string;
}

interface CorpusTruth {
  expectedSheets?: TruthSheetSpec[];
  expectedDiscrepancies?: TruthDiscrepancySpec[];
}

interface CaseEvalMetrics {
  name: string;
  runtimeSec: number;
  falseMatchRate: number | null;
  discrepancyRecall: number | null;
  missingRate: number;
  verificationBurden: number;
  sheetClassAccuracy: number;
  verdict: string;
}

function parseCorpusArg(argv: string[]): string {
  const flagIdx = argv.indexOf('--corpus');
  if (flagIdx !== -1 && argv[flagIdx + 1]) {
    return path.resolve(process.cwd(), argv[flagIdx + 1]);
  }
  const eqArg = argv.find((a) => a.startsWith('--corpus='));
  if (eqArg) {
    return path.resolve(process.cwd(), eqArg.slice('--corpus='.length));
  }
  return path.resolve(__dirname, '../../eval_corpus');
}

function buildExtractionData(
  mappingVersion: number,
  slPages: GadPageExtractionResult[],
  approvedPages: GadPageExtractionResult[]
): GadProjectExtractionData {
  const now = new Date().toISOString();
  const all = [...slPages, ...approvedPages];
  return {
    version: 1,
    mappingVersion,
    extractedAt: now,
    slPages,
    approvedPages,
    summary: {
      extractedAt: now,
      mappingVersion,
      slPagesExtracted: slPages.length,
      approvedPagesExtracted: approvedPages.length,
      specParamCount: all.reduce((s, p) => s + p.specParams.length, 0),
      dimensionCalloutCount: all.reduce((s, p) => s + p.dimensionCallouts.length, 0),
      floorChartCount: all.reduce((s, p) => s + p.floorCharts.length, 0),
      digitalAnnotationCount: all.reduce((s, p) => s + p.digitalAnnotations.length, 0),
    },
  };
}

function toExtractionInputs(
  pages: GadPageDiscovery[],
  triage: GadPageTriageState[],
  elevators: GadProjectMapping['elevators']
) {
  const triageByPage = new Map<number, GadPageTriageState>(triage.map((t) => [t.pageNumber, t]));
  const allLiftIds = elevators.map((e) => e.elevatorId);
  return pages
    .filter((p) => {
      const tr = triageByPage.get(p.pageNumber);
      return !tr || !tr.effectiveSkipped;
    })
    .map((p) => {
      const tr = triageByPage.get(p.pageNumber);
      return {
        pageNumber: p.pageNumber,
        sheetCategory: p.sheetCategory,
        sheetCode: p.sheetCode,
        rotationDeg: tr?.effectiveRotationDeg ?? 0,
        skewDeg: tr?.skewDeg ?? 0,
        elevatorIds: p.elevatorIds.length > 0 ? p.elevatorIds : allLiftIds,
      };
    });
}

async function evaluateCase(caseDir: string, caseName: string): Promise<CaseEvalMetrics> {
  const slPdfPath = path.join(caseDir, 'sl.pdf');
  const approvedPdfPath = path.join(caseDir, 'approved.pdf');
  const truthPath = path.join(caseDir, 'truth.json');

  let truth: CorpusTruth | null = null;
  try {
    const raw = await fs.readFile(truthPath, 'utf8');
    truth = JSON.parse(raw) as CorpusTruth;
  } catch {
    truth = null;
  }

  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-eval-case-'));
  const t0 = performance.now();

  try {
    const inventory = new PythonPdfInventoryInspector();
    const triageWorker = new PythonPageTriageWorker();
    const discoveryWorker = new PythonSheetDiscoveryWorker();
    const specWorker = new PythonSpecExtractionWorker();

    await inventory.inspectAndRender(slPdfPath, path.join(scratch, 'raw-sl'));
    await inventory.inspectAndRender(approvedPdfPath, path.join(scratch, 'raw-app'));

    const slTriage = await triageWorker.triagePdf(slPdfPath, path.join(scratch, 'norm-sl'));
    const appTriage = await triageWorker.triagePdf(approvedPdfPath, path.join(scratch, 'norm-app'));

    const slDiscovery = await discoveryWorker.discoverPages({
      pdfPath: slPdfPath,
      originalName: 'sl.pdf',
      pages: slTriage
        .filter((t) => !t.effectiveSkipped)
        .map((t) => ({
          pageNumber: t.pageNumber,
          rotationDeg: t.effectiveRotationDeg,
          skewDeg: t.skewDeg,
        })),
    });
    const approvedDiscovery = await discoveryWorker.discoverPages({
      pdfPath: approvedPdfPath,
      originalName: 'approved.pdf',
      pages: appTriage
        .filter((t) => !t.effectiveSkipped)
        .map((t) => ({
          pageNumber: t.pageNumber,
          rotationDeg: t.effectiveRotationDeg,
          skewDeg: t.skewDeg,
        })),
    });

    const proposed = proposeProjectMapping(slDiscovery, approvedDiscovery);
    const confirmedMapping: GadProjectMapping = {
      ...proposed,
      locked: true,
      lockedAt: new Date().toISOString(),
      sheetPairs: proposed.sheetPairs.map((pair) => ({
        ...pair,
        resolutionStatus:
          pair.resolutionStatus === 'INTENTIONALLY_OMITTED'
            ? 'INTENTIONALLY_OMITTED'
            : pair.pairKind === 'EXACT_MATCH' ||
                pair.pairKind === 'SIMILAR_TO_LINK' ||
                pair.pairKind === 'FLOOR_CHART_LINK'
              ? 'CONFIRMED'
              : 'FLAGGED_MISSING',
      })),
    };

    const specOut = await specWorker.extractSpecs({
      slPdfPath,
      approvedPdfPath,
      slPages: toExtractionInputs(slDiscovery, slTriage, confirmedMapping.elevators),
      approvedPages: toExtractionInputs(approvedDiscovery, appTriage, confirmedMapping.elevators),
    });

    const extraction = buildExtractionData(
      confirmedMapping.version,
      specOut.slPages,
      specOut.approvedPages
    );

    const comparison = runDeterministicComparison({
      mapping: confirmedMapping,
      extraction,
      redlines: null,
      slDiscovery,
      approvedDiscovery,
    });

    const runtimeSec = Number(((performance.now() - t0) / 1000).toFixed(2));
    const tableRows = (comparison.elevatorTables ?? []).flatMap((t) => t.rows);
    const totalRows = Math.max(1, tableRows.length);
    const missingRows = tableRows.filter((r) => r.status === 'MISSING').length;
    const verifyRows = tableRows.filter((r) => r.status === 'VERIFY').length;
    const reviewFindings = comparison.findings.filter(
      (f) => f.classification === 'REQUIRES_ENGINEERING_REVIEW'
    ).length;

    const missingRate = missingRows / totalRows;
    const verificationBurden =
      (verifyRows + reviewFindings) / Math.max(1, tableRows.length + comparison.findings.length);

    let sheetClassAccuracy = 1.0;
    if (truth?.expectedSheets && truth.expectedSheets.length > 0) {
      let correct = 0;
      for (const exp of truth.expectedSheets) {
        const list = exp.slot === 'sl' ? slDiscovery : approvedDiscovery;
        const found = list.find((d) => d.pageNumber === exp.pageNumber);
        if (found && found.sheetCategory === exp.sheetCategory) {
          correct += 1;
        }
      }
      sheetClassAccuracy = correct / truth.expectedSheets.length;
    } else {
      const allDisc = [...slDiscovery, ...approvedDiscovery];
      const known = allDisc.filter((d) => d.sheetCategory !== 'UNKNOWN_NEEDS_REVIEW').length;
      sheetClassAccuracy = allDisc.length > 0 ? known / allDisc.length : 1.0;
    }

    let falseMatchRate: number | null = null;
    let discrepancyRecall: number | null = null;
    if (truth?.expectedDiscrepancies && truth.expectedDiscrepancies.length > 0) {
      let caught = 0;
      let falselyCleared = 0;
      for (const exp of truth.expectedDiscrepancies) {
        const keyLower = exp.canonicalKey.toLowerCase();
        const hitFinding = comparison.findings.some(
          (f) =>
            (!exp.elevatorId || f.elevatorIds.includes(exp.elevatorId)) &&
            (f.parameterKey.toLowerCase().includes(keyLower) ||
              f.title.toLowerCase().includes(keyLower) ||
              f.findingId.toLowerCase().includes(keyLower))
        );
        const hitRow = tableRows.find(
          (r) =>
            (!exp.elevatorId || r.elevatorId === exp.elevatorId) &&
            r.parameterKey.toLowerCase() === keyLower
        );
        const isDetected = hitFinding || (hitRow !== undefined && hitRow.status !== 'MATCH');
        if (isDetected) {
          caught += 1;
        } else if (hitRow && hitRow.status === 'MATCH') {
          falselyCleared += 1;
        }
      }
      discrepancyRecall = caught / truth.expectedDiscrepancies.length;
      falseMatchRate = falselyCleared / truth.expectedDiscrepancies.length;
    }

    return {
      name: caseName,
      runtimeSec,
      falseMatchRate,
      discrepancyRecall,
      missingRate,
      verificationBurden,
      sheetClassAccuracy,
      verdict: comparison.ms2Verdict,
    };
  } finally {
    await fs.rm(scratch, { recursive: true, force: true });
  }
}

function fmtPct(v: number | null): string {
  return v === null ? 'N/A' : `${(v * 100).toFixed(1)}%`;
}

async function main(): Promise<void> {
  const corpusDir = parseCorpusArg(process.argv.slice(2));
  let entries: Array<{ name: string; isDirectory: () => boolean }>;
  try {
    entries = await fs.readdir(corpusDir, { withFileTypes: true });
  } catch {
    console.log(
      `[eval:corpus] No corpus directory at "${corpusDir}". ` +
        `Create <case>/sl.pdf + <case>/approved.pdf (+ optional truth.json) or pass --corpus <dir> to score accuracy metrics.`
    );
    return;
  }

  const caseDirs = entries.filter((e) => e.isDirectory()).map((e) => e.name);
  const runnable: Array<{ name: string; dir: string }> = [];
  for (const name of caseDirs) {
    const dir = path.join(corpusDir, name);
    try {
      await fs.access(path.join(dir, 'sl.pdf'));
      await fs.access(path.join(dir, 'approved.pdf'));
      runnable.push({ name, dir });
    } catch {
      // Ignore non-case folders without both PDFs
    }
  }

  if (runnable.length === 0) {
    console.log(
      `[eval:corpus] Found 0 runnable cases under "${corpusDir}" (each case folder needs sl.pdf & approved.pdf).`
    );
    return;
  }

  const results: CaseEvalMetrics[] = [];
  for (const c of runnable) {
    console.log(`[eval:corpus] Running case "${c.name}"...`);
    results.push(await evaluateCase(c.dir, c.name));
  }

  console.log('\n[eval:corpus] Summary:');
  for (const r of results) {
    console.log(
      `- ${r.name}: verdict=${r.verdict}, FMR=${fmtPct(r.falseMatchRate)}, ` +
        `DiscrepancyRecall=${fmtPct(r.discrepancyRecall)}, MissingRate=${fmtPct(r.missingRate)}, ` +
        `VerificationBurden=${fmtPct(r.verificationBurden)}, SheetClassAcc=${fmtPct(r.sheetClassAccuracy)}, ` +
        `Runtime=${r.runtimeSec.toFixed(2)}s`
    );
  }
}

main().catch((err) => {
  console.error('[eval:corpus] Fatal error:', err);
  process.exit(1);
});
