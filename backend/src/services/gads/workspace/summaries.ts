import crypto from 'node:crypto';
import {
  GadDiscoverySummary,
  GadPageDiscovery,
  GadPageExtractionResult,
  GadPageTriageState,
  GadSheetCategory,
  GadTriageSummary,
} from '../../../types/gad.js';

export function buildProjectSlug(projectName: string): string {
  const cleaned = projectName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);

  const prefix = cleaned.length >= 2 ? cleaned : 'gad-project';
  const suffix = crypto.randomBytes(4).toString('hex');
  return `${prefix}-${suffix}`;
}

export function computeTriageSummary(
  slTriage: GadPageTriageState[] | undefined,
  approvedTriage: GadPageTriageState[] | undefined,
  completedAt: string
): GadTriageSummary {
  const combined = [...(slTriage ?? []), ...(approvedTriage ?? [])];
  let activeDrawingPages = 0;
  let skippedAdminPages = 0;
  let rotatedPagesAdjusted = 0;

  for (const item of combined) {
    if (item.effectiveSkipped) {
      skippedAdminPages += 1;
    } else {
      activeDrawingPages += 1;
    }
    if (item.effectiveRotationDeg !== 0 || Math.abs(item.skewDeg) >= 0.45) {
      rotatedPagesAdjusted += 1;
    }
  }

  return {
    totalPages: combined.length,
    activeDrawingPages,
    skippedAdminPages,
    rotatedPagesAdjusted,
    completedAt,
  };
}

export function emptySheetCategoryCounts(): Record<GadSheetCategory, number> {
  return {
    G_SHEET: 0,
    I_SHEET: 0,
    LAYOUT_A_SHEET: 0,
    LAYOUT_B_SHEET: 0,
    FLOOR_CHART: 0,
    LANDING_DRAWING: 0,
    CAR_INTERIOR_DRAWING: 0,
    COP_DRAWING: 0,
    UNKNOWN_NEEDS_REVIEW: 0,
  };
}

export function computeDiscoverySummary(
  slDiscovery: GadPageDiscovery[] | undefined,
  approvedDiscovery: GadPageDiscovery[] | undefined,
  completedAt: string
): GadDiscoverySummary {
  const slList = slDiscovery ?? [];
  const appList = approvedDiscovery ?? [];

  const slSheetCounts = emptySheetCategoryCounts();
  const approvedSheetCounts = emptySheetCategoryCounts();

  const slElevSet = new Set<string>();
  const appElevSet = new Set<string>();
  let similarToRuleCount = 0;
  let unknownSheetCount = 0;

  for (const pg of slList) {
    slSheetCounts[pg.sheetCategory] = (slSheetCounts[pg.sheetCategory] ?? 0) + 1;
    if (pg.sheetCategory === 'UNKNOWN_NEEDS_REVIEW') unknownSheetCount += 1;
    similarToRuleCount += pg.similarToRules.length;
    for (const lift of pg.elevatorIds) slElevSet.add(lift);
  }

  for (const pg of appList) {
    approvedSheetCounts[pg.sheetCategory] = (approvedSheetCounts[pg.sheetCategory] ?? 0) + 1;
    if (pg.sheetCategory === 'UNKNOWN_NEEDS_REVIEW') unknownSheetCount += 1;
    similarToRuleCount += pg.similarToRules.length;
    for (const lift of pg.elevatorIds) appElevSet.add(lift);
  }

  const slDiscoveredElevators = Array.from(slElevSet).sort();
  const approvedDiscoveredElevators = Array.from(appElevSet).sort();
  const mergedElevators = Array.from(
    new Set([...slDiscoveredElevators, ...approvedDiscoveredElevators])
  ).sort();

  return {
    completedAt,
    slDiscoveredElevators,
    approvedDiscoveredElevators,
    mergedElevators,
    slSheetCounts,
    approvedSheetCounts,
    similarToRuleCount,
    unknownSheetCount,
  };
}

export function countExtractionStats(pages: GadPageExtractionResult[]): {
  specParams: number;
  dims: number;
  charts: number;
  annots: number;
} {
  let specParams = 0;
  let dims = 0;
  let charts = 0;
  let annots = 0;
  for (const pg of pages) {
    specParams += pg.specParams.length;
    dims += pg.dimensionCallouts.length;
    charts += pg.floorCharts.length;
    annots += pg.digitalAnnotations.length;
  }
  return { specParams, dims, charts, annots };
}
