import type {
  GadComparisonFinding,
  GadMs2Classification,
  GadPageDiscovery,
  GadProjectMapping,
  GadSheetPairMapping,
} from '../../types/gad.js';
import type {
  DwgCadSignalsPayload,
  DwgDimensionOverrideSignal,
  DwgFreeTextNoteDiffSignal,
  DwgFreeTextNoteEntry,
  DwgHealthAlert,
  DwgPageExtractionExtra,
  DwgProjectComparisonResult,
  DwgProjectExtractionData,
  DwgRevCloudSignal,
  DwgSheetHealthStatus,
  DwgSheetInventoryItem,
  DwgSlotKey,
} from '../../types/dwg.js';
import { buildProjectActionSummary } from '../gads/comparison/actionSummaryBuilder.js';
import {
  classifyMarkupTextMs2,
  computeVerdictFromFindings,
  runDeterministicComparison,
} from '../gads/comparisonEngine.service.js';

const ALERT_HEALTH_STATUSES = new Set<DwgSheetHealthStatus>([
  'EXPLODED_OR_RASTER_UNREADABLE',
  'UNRESOLVED_XREF',
  'CONVERSION_FAILED',
]);

const MS2_SEVERITY_RANK: Record<GadMs2Classification, number> = {
  SUPPLY_LINE_IMPACT: 3,
  REQUIRES_ENGINEERING_REVIEW: 2,
  LOCAL_CONSTRUCTION_ONLY: 1,
};

function normalizeNoteText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '')
    .trim();
}

function tokenizeWords(normalized: string): Set<string> {
  const words = normalized
    .split(/[^a-z0-9]+/)
    .filter((tok) => tok.length >= 2);
  return new Set(words);
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const token of a) {
    if (b.has(token)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function computeLocationLabel(rectNorm: [number, number, number, number] | null): string | null {
  if (!rectNorm) return null;
  const cx = (rectNorm[0] + rectNorm[2]) * 0.5;
  const cy = (rectNorm[1] + rectNorm[3]) * 0.5;
  const row = cy < 1 / 3 ? 'Upper' : cy < 2 / 3 ? 'Middle' : 'Lower';
  const col = cx < 1 / 3 ? 'Left' : cx < 2 / 3 ? 'Center' : 'Right';
  return `${row}-${col}`;
}

function isMajorDimensionOverride(ovr: DwgDimensionOverrideSignal): boolean {
  return typeof ovr.dimCode === 'string' && ovr.dimCode.trim().length > 0;
}

export function diffFreeTextNotesForPair(
  pair: GadSheetPairMapping,
  slExtras: DwgPageExtractionExtra[],
  approvedExtras: DwgPageExtractionExtra[],
  sheetCode: string | null = null
): DwgFreeTextNoteDiffSignal[] {
  const slExtraByPage = new Map(slExtras.map((e) => [e.pageNumber, e]));
  const appExtraByPage = new Map(approvedExtras.map((e) => [e.pageNumber, e]));

  interface TaggedNote {
    entry: DwgFreeTextNoteEntry;
    normalized: string;
    words: Set<string>;
    pageNumber: number;
  }

  const slNotes: TaggedNote[] = [];
  for (const pageNumber of pair.slPageNumbers) {
    const extra = slExtraByPage.get(pageNumber);
    if (!extra) continue;
    for (const entry of extra.freeTextNotes) {
      const normalized = normalizeNoteText(entry.text);
      if (!normalized) continue;
      slNotes.push({
        entry,
        normalized,
        words: tokenizeWords(normalized),
        pageNumber,
      });
    }
  }

  const appNotes: TaggedNote[] = [];
  for (const pageNumber of pair.approvedPageNumbers) {
    const extra = appExtraByPage.get(pageNumber);
    if (!extra) continue;
    for (const entry of extra.freeTextNotes) {
      const normalized = normalizeNoteText(entry.text);
      if (!normalized) continue;
      appNotes.push({
        entry,
        normalized,
        words: tokenizeWords(normalized),
        pageNumber,
      });
    }
  }

  const usedSl = new Set<number>();
  const usedApp = new Set<number>();

  // 1. Exact normalized match removal first
  for (let si = 0; si < slNotes.length; si += 1) {
    const s = slNotes[si]!;
    for (let ai = 0; ai < appNotes.length; ai += 1) {
      if (usedApp.has(ai)) continue;
      if (s.normalized === appNotes[ai]!.normalized) {
        usedSl.add(si);
        usedApp.add(ai);
        break;
      }
    }
  }

  const diffs: DwgFreeTextNoteDiffSignal[] = [];
  let seq = 0;

  // 2. Pair remaining unmatched notes with Jaccard word overlap >= 0.55 as MODIFIED
  const candidatePairs: Array<{ si: number; ai: number; score: number }> = [];
  for (let si = 0; si < slNotes.length; si += 1) {
    if (usedSl.has(si)) continue;
    for (let ai = 0; ai < appNotes.length; ai += 1) {
      if (usedApp.has(ai)) continue;
      const score = jaccardSimilarity(slNotes[si]!.words, appNotes[ai]!.words);
      if (score >= 0.55) {
        candidatePairs.push({ si, ai, score });
      }
    }
  }
  candidatePairs.sort((a, b) => b.score - a.score);

  for (const cand of candidatePairs) {
    if (usedSl.has(cand.si) || usedApp.has(cand.ai)) continue;
    usedSl.add(cand.si);
    usedApp.add(cand.ai);
    const s = slNotes[cand.si]!;
    const a = appNotes[cand.ai]!;
    const slCls = classifyMarkupTextMs2(s.entry.text);
    const appCls = classifyMarkupTextMs2(a.entry.text);
    const classification =
      MS2_SEVERITY_RANK[slCls] >= MS2_SEVERITY_RANK[appCls] ? slCls : appCls;
    diffs.push({
      signalId: `dwg_note_${pair.pairId}_${seq++}`,
      changeKind: 'MODIFIED',
      sheetCategory: pair.sheetCategory,
      sheetCode,
      slPageNumber: s.pageNumber,
      approvedPageNumber: a.pageNumber,
      slText: s.entry.text,
      approvedText: a.entry.text,
      rectNorm: a.entry.rectNorm,
      locationLabel: computeLocationLabel(a.entry.rectNorm),
      classification,
      elevatorIds: [...pair.coveredElevators],
    });
  }

  // 3. Leftover SL notes -> REMOVED_FROM_SL
  for (let si = 0; si < slNotes.length; si += 1) {
    if (usedSl.has(si)) continue;
    const s = slNotes[si]!;
    diffs.push({
      signalId: `dwg_note_${pair.pairId}_${seq++}`,
      changeKind: 'REMOVED_FROM_SL',
      sheetCategory: pair.sheetCategory,
      sheetCode,
      slPageNumber: s.pageNumber,
      approvedPageNumber: pair.approvedPageNumbers[0] ?? null,
      slText: s.entry.text,
      approvedText: null,
      rectNorm: s.entry.rectNorm,
      locationLabel: computeLocationLabel(s.entry.rectNorm),
      classification: classifyMarkupTextMs2(s.entry.text),
      elevatorIds: [...pair.coveredElevators],
    });
  }

  // 4. Leftover Approved notes -> ADDED_IN_APPROVED
  for (let ai = 0; ai < appNotes.length; ai += 1) {
    if (usedApp.has(ai)) continue;
    const a = appNotes[ai]!;
    diffs.push({
      signalId: `dwg_note_${pair.pairId}_${seq++}`,
      changeKind: 'ADDED_IN_APPROVED',
      sheetCategory: pair.sheetCategory,
      sheetCode,
      slPageNumber: pair.slPageNumbers[0] ?? null,
      approvedPageNumber: a.pageNumber,
      slText: null,
      approvedText: a.entry.text,
      rectNorm: a.entry.rectNorm,
      locationLabel: computeLocationLabel(a.entry.rectNorm),
      classification: classifyMarkupTextMs2(a.entry.text),
      elevatorIds: [...pair.coveredElevators],
    });
  }

  return diffs;
}

function findSheetDiscovery(
  discovery: GadPageDiscovery[],
  pageNumber: number
): GadPageDiscovery | undefined {
  return discovery.find((item) => item.pageNumber === pageNumber);
}

function resolveElevatorIdsForPage(
  discovery: GadPageDiscovery[],
  mapping: GadProjectMapping,
  slot: DwgSlotKey,
  pageNumber: number
): string[] {
  const mappedElevators = new Set<string>();
  for (const pair of mapping.sheetPairs) {
    if (pair.resolutionStatus === 'INTENTIONALLY_OMITTED') continue;
    const pages = slot === 'sl' ? pair.slPageNumbers : pair.approvedPageNumbers;
    if (!pages.includes(pageNumber)) continue;
    for (const eid of pair.coveredElevators) {
      const trimmed = eid.trim();
      if (trimmed) mappedElevators.add(trimmed);
    }
  }
  if (mappedElevators.size > 0) {
    return Array.from(mappedElevators);
  }
  const disc = findSheetDiscovery(discovery, pageNumber);
  if (disc && disc.elevatorIds.length > 0) {
    return [...disc.elevatorIds];
  }
  return ['GROUP'];
}

export function runDwgDeterministicComparison(input: {
  mapping: GadProjectMapping;
  extraction: DwgProjectExtractionData;
  slDiscovery: GadPageDiscovery[];
  approvedDiscovery: GadPageDiscovery[];
  slSheets: DwgSheetInventoryItem[];
  approvedSheets: DwgSheetInventoryItem[];
  previousVersion?: number;
}): DwgProjectComparisonResult {
  const {
    mapping,
    extraction,
    slDiscovery,
    approvedDiscovery,
    slSheets,
    approvedSheets,
    previousVersion,
  } = input;

  const baseResult = runDeterministicComparison({
    mapping,
    extraction,
    redlines: null,
    slDiscovery,
    approvedDiscovery,
    previousVersion,
  });

  const slExtras = extraction.slCadExtras ?? [];
  const approvedExtras = extraction.approvedCadExtras ?? [];
  const isHybridPair = (slSheets.length > 0) !== (approvedSheets.length > 0);

  const dimensionOverrides: DwgDimensionOverrideSignal[] = [];
  const revClouds: DwgRevCloudSignal[] = [];
  const healthAlerts: DwgHealthAlert[] = [];
  const noteDiffs: DwgFreeTextNoteDiffSignal[] = [];

  const seenAlerts = new Set<string>();
  const addHealthAlert = (
    slot: DwgSlotKey,
    pageNumber: number,
    filename: string,
    healthStatus: DwgSheetHealthStatus,
    warnings: string[]
  ) => {
    if (!ALERT_HEALTH_STATUSES.has(healthStatus)) return;
    const dedupeKey = `${slot}:${pageNumber}:${healthStatus}`;
    if (seenAlerts.has(dedupeKey)) return;
    seenAlerts.add(dedupeKey);
    const message =
      warnings.length > 0
        ? warnings.join(' ')
        : `Sheet ${filename} flagged with CAD health status ${healthStatus}.`;
    healthAlerts.push({ slot, pageNumber, filename, healthStatus, message });
  };

  for (const sheet of slSheets) {
    if (
      sheet.effectiveSkipped &&
      (sheet.healthStatus !== 'CONVERSION_FAILED' || sheet.manualOverride === 'SKIP')
    ) {
      continue;
    }
    addHealthAlert('sl', sheet.pageNumber, sheet.originalFilename, sheet.healthStatus, sheet.healthWarnings);
  }
  for (const sheet of approvedSheets) {
    if (
      sheet.effectiveSkipped &&
      (sheet.healthStatus !== 'CONVERSION_FAILED' || sheet.manualOverride === 'SKIP')
    ) {
      continue;
    }
    addHealthAlert('approved', sheet.pageNumber, sheet.originalFilename, sheet.healthStatus, sheet.healthWarnings);
  }

  for (const extra of slExtras) {
    // On hybrid CAD<->PDF pairs, SL-side baseline CAD overrides/revclouds have no CAD counterpart
    // to cancel them against, so suppress them as false-positive uncancelled diffs (REV-016).
    if (!isHybridPair) {
      dimensionOverrides.push(...extra.dimensionOverrides.filter(isMajorDimensionOverride));
      revClouds.push(...extra.revClouds);
    }
    const sheet = slSheets.find((s) => s.pageNumber === extra.pageNumber);
    addHealthAlert(
      'sl',
      extra.pageNumber,
      sheet?.originalFilename ?? `sheet_${extra.pageNumber}`,
      extra.healthStatus,
      extra.healthWarnings
    );
  }

  for (const extra of approvedExtras) {
    dimensionOverrides.push(...extra.dimensionOverrides.filter(isMajorDimensionOverride));
    revClouds.push(...extra.revClouds);
    const sheet = approvedSheets.find((s) => s.pageNumber === extra.pageNumber);
    addHealthAlert(
      'approved',
      extra.pageNumber,
      sheet?.originalFilename ?? `sheet_${extra.pageNumber}`,
      extra.healthStatus,
      extra.healthWarnings
    );
  }

  // Suppress unchanged baseline dimension overrides that appear identically on both SL and Approved
  // for the same active mapped sheet pair (e.g. schematic break-line TRAVEL HEIGHT conventions).
  const matchedBaselineOvrIds = new Set<string>();
  const slOverridesByPage = new Map<number, DwgDimensionOverrideSignal[]>();
  const appOverridesByPage = new Map<number, DwgDimensionOverrideSignal[]>();
  for (const ovr of dimensionOverrides) {
    const bucketMap = ovr.slot === 'sl' ? slOverridesByPage : appOverridesByPage;
    const list = bucketMap.get(ovr.pageNumber) ?? [];
    list.push(ovr);
    bucketMap.set(ovr.pageNumber, list);
  }
  for (const pair of mapping.sheetPairs) {
    if (pair.resolutionStatus === 'INTENTIONALLY_OMITTED') continue;
    if (pair.slPageNumbers.length === 0 || pair.approvedPageNumbers.length === 0) continue;
    const pairSlOvrs = pair.slPageNumbers
      .flatMap((pn) => slOverridesByPage.get(pn) ?? [])
      .filter((o) => !matchedBaselineOvrIds.has(o.signalId));
    const pairAppOvrs = pair.approvedPageNumbers
      .flatMap((pn) => appOverridesByPage.get(pn) ?? [])
      .filter((o) => !matchedBaselineOvrIds.has(o.signalId));
    for (const slOvr of pairSlOvrs) {
      const slCode = (slOvr.dimCode ?? '').trim().toUpperCase();
      const matchApp = pairAppOvrs.find(
        (appOvr) =>
          !matchedBaselineOvrIds.has(appOvr.signalId) &&
          (appOvr.dimCode ?? '').trim().toUpperCase() === slCode &&
          Math.abs(appOvr.displayedValue - slOvr.displayedValue) <= 1
      );
      if (matchApp) {
        matchedBaselineOvrIds.add(slOvr.signalId);
        matchedBaselineOvrIds.add(matchApp.signalId);
      }
    }
  }
  const activeDimensionOverrides = dimensionOverrides.filter(
    (ovr) => !matchedBaselineOvrIds.has(ovr.signalId)
  );

  // Suppress unchanged baseline REVCLOUDs that appear on both SL and Approved for the same active mapped pair.
  const matchedBaselineRcIds = new Set<string>();
  const slRcByPage = new Map<number, DwgRevCloudSignal[]>();
  const appRcByPage = new Map<number, DwgRevCloudSignal[]>();
  for (const rc of revClouds) {
    const bucketMap = rc.slot === 'sl' ? slRcByPage : appRcByPage;
    const list = bucketMap.get(rc.pageNumber) ?? [];
    list.push(rc);
    bucketMap.set(rc.pageNumber, list);
  }
  const normRcTexts = (rc: DwgRevCloudSignal) =>
    rc.enclosedTexts.map((t) => t.trim().toLowerCase().replace(/\s+/g, ' ')).filter(Boolean).sort().join('|');
  const rcCenterDist = (a: DwgRevCloudSignal, b: DwgRevCloudSignal) => {
    const ax = (a.rectNorm[0] + a.rectNorm[2]) * 0.5;
    const ay = (a.rectNorm[1] + a.rectNorm[3]) * 0.5;
    const bx = (b.rectNorm[0] + b.rectNorm[2]) * 0.5;
    const by = (b.rectNorm[1] + b.rectNorm[3]) * 0.5;
    return Math.hypot(ax - bx, ay - by);
  };
  for (const pair of mapping.sheetPairs) {
    if (pair.resolutionStatus === 'INTENTIONALLY_OMITTED') continue;
    if (pair.slPageNumbers.length === 0 || pair.approvedPageNumbers.length === 0) continue;
    const pairSlRcs = pair.slPageNumbers
      .flatMap((pn) => slRcByPage.get(pn) ?? [])
      .filter((r) => !matchedBaselineRcIds.has(r.signalId));
    const pairAppRcs = pair.approvedPageNumbers
      .flatMap((pn) => appRcByPage.get(pn) ?? [])
      .filter((r) => !matchedBaselineRcIds.has(r.signalId));
    for (const slRc of pairSlRcs) {
      const slLayer = slRc.layer.trim().toLowerCase();
      const slTexts = normRcTexts(slRc);
      const matchApp = pairAppRcs.find((appRc) => {
        if (matchedBaselineRcIds.has(appRc.signalId)) return false;
        if (appRc.layer.trim().toLowerCase() !== slLayer) return false;
        const appTexts = normRcTexts(appRc);
        if (slTexts && appTexts && slTexts === appTexts) return true;
        return rcCenterDist(slRc, appRc) <= 0.06;
      });
      if (matchApp) {
        matchedBaselineRcIds.add(slRc.signalId);
        matchedBaselineRcIds.add(matchApp.signalId);
      }
    }
  }
  const activeRevClouds = revClouds.filter((rc) => !matchedBaselineRcIds.has(rc.signalId));

  // Free-text CAD note diffs are intentionally excluded from MS2 comparison and review.
  const extraFindings: GadComparisonFinding[] = [];

  for (const ovr of activeDimensionOverrides) {
    const discList = ovr.slot === 'sl' ? slDiscovery : approvedDiscovery;
    const disc = findSheetDiscovery(discList, ovr.pageNumber);
    const label = ovr.dimCode ? `${ovr.dimCode} ` : '';
    const formattedVal = `${ovr.displayedValue} mm (measured ${ovr.measuredValue} mm, delta ${ovr.deltaMm >= 0 ? '+' : ''}${ovr.deltaMm} mm)`;
    extraFindings.push({
      findingId: `dwg-ovr-${ovr.signalId}`,
      layer: 'MARKUP_OR_COVERAGE',
      classification: 'REQUIRES_ENGINEERING_REVIEW',
      elevatorIds: resolveElevatorIdsForPage(discList, mapping, ovr.slot, ovr.pageNumber),
      sheetCategory: disc?.sheetCategory ?? 'UNKNOWN_NEEDS_REVIEW',
      sheetCode: ovr.sheetCode ?? disc?.sheetCode ?? null,
      slPageNumber: ovr.slot === 'sl' ? ovr.pageNumber : null,
      approvedPageNumber: ovr.slot === 'approved' ? ovr.pageNumber : null,
      parameterKey: 'dwg_dimension_override',
      title: `Manual CAD Dimension Override (${label}${ovr.rawText})`,
      slValue: ovr.slot === 'sl' ? formattedVal : null,
      approvedValue: ovr.slot === 'approved' ? formattedVal : null,
      rationale: `CAD DIMENSION text "${ovr.rawText}" overrides measured geometry (${ovr.measuredValue} mm vs displayed ${ovr.displayedValue} mm, delta ${ovr.deltaMm} mm). Engineering review required per DEC-011.`,
      slCropFilename: null,
      approvedCropFilename: null,
      locationLabel: computeLocationLabel(ovr.rectNorm),
      similarToExpanded: false,
      signOff: null,
    });
  }

  for (const rc of activeRevClouds) {
    const discList = rc.slot === 'sl' ? slDiscovery : approvedDiscovery;
    const disc = findSheetDiscovery(discList, rc.pageNumber);
    const summaryText =
      rc.enclosedTexts.length > 0 ? rc.enclosedTexts.join(' | ') : '(No enclosed text)';
    extraFindings.push({
      findingId: `dwg-rc-${rc.signalId}`,
      layer: 'MARKUP_OR_COVERAGE',
      classification: 'REQUIRES_ENGINEERING_REVIEW',
      elevatorIds: resolveElevatorIdsForPage(discList, mapping, rc.slot, rc.pageNumber),
      sheetCategory: disc?.sheetCategory ?? 'UNKNOWN_NEEDS_REVIEW',
      sheetCode: rc.sheetCode ?? disc?.sheetCode ?? null,
      slPageNumber: rc.slot === 'sl' ? rc.pageNumber : null,
      approvedPageNumber: rc.slot === 'approved' ? rc.pageNumber : null,
      parameterKey: 'dwg_revcloud',
      title: `CAD Revision Cloud (${rc.locationLabel})`,
      slValue: rc.slot === 'sl' ? summaryText : null,
      approvedValue: rc.slot === 'approved' ? summaryText : null,
      rationale: `CAD REVCLOUD polyline detected on layer "${rc.layer}" at ${rc.locationLabel}. Engineering review required per DEC-011.`,
      slCropFilename: null,
      approvedCropFilename: null,
      locationLabel: rc.locationLabel,
      similarToExpanded: false,
      signOff: null,
    });
  }

  for (const alert of healthAlerts) {
    const discList = alert.slot === 'sl' ? slDiscovery : approvedDiscovery;
    const disc = findSheetDiscovery(discList, alert.pageNumber);
    extraFindings.push({
      findingId: `dwg-health-${alert.slot}-p${alert.pageNumber}-${alert.healthStatus}`,
      layer: 'MARKUP_OR_COVERAGE',
      classification: 'REQUIRES_ENGINEERING_REVIEW',
      elevatorIds: resolveElevatorIdsForPage(discList, mapping, alert.slot, alert.pageNumber),
      sheetCategory: disc?.sheetCategory ?? 'UNKNOWN_NEEDS_REVIEW',
      sheetCode: disc?.sheetCode ?? null,
      slPageNumber: alert.slot === 'sl' ? alert.pageNumber : null,
      approvedPageNumber: alert.slot === 'approved' ? alert.pageNumber : null,
      parameterKey: 'dwg_sheet_health',
      title: `CAD Sheet Health Alert: ${alert.filename} (${alert.healthStatus})`,
      slValue: alert.slot === 'sl' ? alert.healthStatus : null,
      approvedValue: alert.slot === 'approved' ? alert.healthStatus : null,
      rationale: alert.message,
      slCropFilename: null,
      approvedCropFilename: null,
      locationLabel: null,
      similarToExpanded: false,
      signOff: null,
    });
  }

  const allFindings = [...baseResult.findings, ...extraFindings];
  const { ms2Verdict, findingCounts } = computeVerdictFromFindings(allFindings);

  const cadSignals: DwgCadSignalsPayload = {
    dimensionOverrides: activeDimensionOverrides,
    revClouds: activeRevClouds,
    noteDiffs,
    healthAlerts,
  };

  const baseUpdated = {
    ...baseResult,
    ms2Verdict,
    findingCounts,
    findings: allFindings,
  };

  return {
    ...baseUpdated,
    actionSummary: buildProjectActionSummary(baseUpdated),
    cadSignals,
  };
}
