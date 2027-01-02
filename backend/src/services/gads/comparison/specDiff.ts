import {
  GadComparisonFinding,
  GadMs2Classification,
  GadPageDiscovery,
  GadPageExtractionResult,
  GadProjectExtractionData,
  GadProjectMapping,
  GadSheetCategory,
  GadSheetPairMapping,
  GadSpecParamEntry,
  GadSubViewTag,
} from '../../../types/gad.js';
import { classifySpecKeyMs2 } from './ms2Classifier.js';
import { hasHardReviewLock } from './elevatorTableBuilder.js';
import { computeTravelSumMm, selectFloorChartForLift } from './floorChartDiff.js';
import {
  areSpecValuesEquivalent,
  areUnitsCompatible,
  normalizeUnitString,
  parseSlashPair,
  toCanonicalMetricValue,
} from './specEquivalence.js';

function appendVerificationNote(
  base: string,
  slParam: GadSpecParamEntry,
  appParam: GadSpecParamEntry
): string {
  const notes = [slParam.verificationNote, appParam.verificationNote]
    .filter((n): n is string => Boolean(n && n.trim()))
    .join('; ');
  return notes ? `${base} (Note: ${notes})` : base;
}

function isComparableFloorsStops(
  slParam: GadSpecParamEntry,
  appParam: GadSpecParamEntry
): boolean {
  if (parseSlashPair(slParam.rawValue) !== null && parseSlashPair(appParam.rawValue) !== null) {
    return true;
  }
  const pureIntRe = /^\d+$/;
  return pureIntRe.test(slParam.rawValue.trim()) && pureIntRe.test(appParam.rawValue.trim());
}

function resolveMismatchClassification(
  canonKey: string,
  slParam: GadSpecParamEntry,
  appParam: GadSpecParamEntry
): GadMs2Classification {
  if (canonKey === 'floors_stops' && !isComparableFloorsStops(slParam, appParam)) {
    return 'REQUIRES_ENGINEERING_REVIEW';
  }
  if (slParam.numericValue !== null && appParam.numericValue !== null) {
    const bareVal = !normalizeUnitString(slParam.unit)
      ? slParam.numericValue
      : !normalizeUnitString(appParam.unit)
        ? appParam.numericValue
        : null;
    if (!areUnitsCompatible(slParam.unit, appParam.unit, canonKey, bareVal)) {
      return 'REQUIRES_ENGINEERING_REVIEW';
    }
  }
  return classifySpecKeyMs2(canonKey);
}

export const G_SHEET_CORE_KEYS = new Set<string>([
  'safety_code',
  'kone_product_type',
  'rated_load',
  'num_persons',
  'rated_speed',
  'accel_rate',
  'travel',
  'floors_stops',
  'car_entrances',
  'door_width',
  'door_height',
  'car_internal_height',
  'car_internal_width',
  'car_internal_depth',
  'car_area',
]);

export const STRUCTURAL_DIM_KEYS = new Set<string>([
  'shaft_headroom_sh',
  'pit_depth_ph',
  'car_height_ch',
  'top_floor_datum_e',
  'top_height_ht',
  'door_clear_height_hh',
  'door_raw_height_hr',
  'shaft_width_ww',
  'total_shaft_width_ww',
  'shaft_depth_wd',
  'car_dbg',
  'cwt_dbg',
  'guide_rail_dbg',
  'car_width_bb',
  'car_depth_dd',
  'door_clear_width_ll',
  'door_raw_width_lr',
  'travel',
]);

export const A_SHEET_FALLBACK_KEYS = new Set<string>([
  'shaft_headroom_sh',
  'pit_depth_ph',
  'car_height_ch',
  'door_clear_height_hh',
]);

export const B_SHEET_FALLBACK_KEYS = new Set<string>([
  'door_clear_width_ll',
  'door_clear_height_hh',
  'door_raw_width_lr',
  'door_raw_height_hr',
  'travel',
]);

export const TIER3_B_FALLBACK_KEYS = new Set<string>([
  ...B_SHEET_FALLBACK_KEYS,
  'shaft_width_ww',
  'total_shaft_width_ww',
  'shaft_depth_wd',
  'shaft_headroom_sh',
  'pit_depth_ph',
  'car_dbg',
  'cwt_dbg',
  'guide_rail_dbg',
]);

export const MSL_CATEGORIES = new Set<GadSheetCategory>([
  'CAR_INTERIOR_DRAWING',
  'COP_DRAWING',
  'LANDING_DRAWING',
]);

const MSL_SUB_VIEWS = new Set<GadSubViewTag>([
  'CAR_INTERIOR_ITEMS',
  'COP_PANEL_VIEW',
]);

const TIER1_VIEWS = new Set<GadSubViewTag>([
  'CAR_SHAFT_PLAN',
  'LIFT_SECTION_VIEW',
  'CAR_SHAFT_SECTION',
  'MACHINE_ROOM_PLAN',
]);

const TIER2_VIEWS = new Set<GadSubViewTag>(['AUTHORITY_CLEARANCE_TABLE']);

const TIER3_VIEWS = new Set<GadSubViewTag>([
  'BUILDER_PIT_FORCES',
  'BUILDER_GUIDE_RAILS',
  'LANDING_OPENING_VIEW',
  'FLOOR_CHART_SCHEDULE',
]);

const NON_STRUCTURAL_OVERRIDE_VIEWS = new Set<GadSubViewTag>([
  'TECH_SPEC_TABLE',
  'HOOK_TERRACE_PLAN',
  'REACTION_LOADS_MR',
  'REACTION_LOADS_PIT',
  'CAR_INTERIOR_ITEMS',
  'COP_PANEL_VIEW',
  'BRACKET_DETAIL',
]);

/** Return true if a page hosts a G-Sheet Technical Specification table. */
export function hasGCoreSpecTable(pg: GadPageExtractionResult): boolean {
  if (pg.sheetCategory === 'G_SHEET') return true;
  return pg.specParams.some(
    (s) =>
      s.sourceRegion === 'SPEC_TABLE' &&
      Boolean(s.canonicalKey && G_SHEET_CORE_KEYS.has(s.canonicalKey))
  );
}

function pageHasMslView(
  pg: GadPageExtractionResult | undefined,
  disc: GadPageDiscovery | undefined
): boolean {
  if (pg && MSL_CATEGORIES.has(pg.sheetCategory)) return true;
  if (
    disc &&
    (MSL_CATEGORIES.has(disc.sheetCategory) ||
      (disc.subViews ?? []).some((v) => MSL_SUB_VIEWS.has(v)))
  ) {
    return true;
  }
  if (pg) {
    return [...pg.specParams, ...pg.dimensionCallouts].some((item) =>
      Boolean(item.sourceView && MSL_SUB_VIEWS.has(item.sourceView))
    );
  }
  return false;
}

/** Return true if a sheet pair covers conventional M/S/L categories or CAR_INTERIOR_ITEMS/COP_PANEL_VIEW sub-views. */
export function isMslSheetPair(
  pair: GadSheetPairMapping,
  slPairPages: GadPageExtractionResult[],
  appPairPages: GadPageExtractionResult[],
  slDiscoveryByPage?: Map<number, GadPageDiscovery>,
  appDiscoveryByPage?: Map<number, GadPageDiscovery>
): boolean {
  if (MSL_CATEGORIES.has(pair.sheetCategory)) return true;
  for (const pNo of pair.slPageNumbers) {
    const pg = slPairPages.find((p) => p.pageNumber === pNo);
    if (pageHasMslView(pg, slDiscoveryByPage?.get(pNo))) return true;
  }
  for (const pNo of pair.approvedPageNumbers) {
    const pg = appPairPages.find((p) => p.pageNumber === pNo);
    if (pageHasMslView(pg, appDiscoveryByPage?.get(pNo))) return true;
  }
  return false;
}

/** Rank a structural dimension entry into Tiers 1-4 by sourceView first, then sheetCategory floor. */
function resolveStructuralCandidateTier(
  pg: GadPageExtractionResult,
  item: GadSpecParamEntry
): 1 | 2 | 3 | 4 {
  const sv = item.sourceView ?? null;
  let viewTier: 1 | 2 | 3 | 4 | null = null;
  if (sv) {
    if (TIER1_VIEWS.has(sv)) viewTier = 1;
    else if (TIER2_VIEWS.has(sv)) viewTier = 2;
    else if (TIER3_VIEWS.has(sv)) viewTier = 3;
    else if (NON_STRUCTURAL_OVERRIDE_VIEWS.has(sv)) viewTier = 4;
  }
  if (pg.sheetCategory === 'LAYOUT_A_SHEET') {
    return (viewTier !== null ? Math.max(2, viewTier) : 2) as 1 | 2 | 3 | 4;
  }
  if (
    pg.sheetCategory === 'LAYOUT_B_SHEET' ||
    pg.sheetCategory === 'LANDING_DRAWING' ||
    pg.sheetCategory === 'FLOOR_CHART'
  ) {
    return (viewTier !== null ? Math.max(3, viewTier) : 3) as 1 | 2 | 3 | 4;
  }
  if (viewTier !== null) return viewTier;
  if (pg.sheetCategory === 'I_SHEET') return 1;
  return 4;
}

function resolveStructuralFindingCategory(
  slParam: GadSpecParamEntry | undefined,
  appParam: GadSpecParamEntry | undefined,
  slPg: GadPageExtractionResult | undefined,
  appPg: GadPageExtractionResult | undefined
): GadSheetCategory {
  const categoryFromView = (p?: GadSpecParamEntry): GadSheetCategory | null => {
    if (!p?.sourceView) return null;
    if (TIER1_VIEWS.has(p.sourceView)) return 'I_SHEET';
    if (TIER2_VIEWS.has(p.sourceView)) return 'LAYOUT_A_SHEET';
    if (p.sourceView === 'FLOOR_CHART_SCHEDULE') return 'FLOOR_CHART';
    if (p.sourceView === 'LANDING_OPENING_VIEW') return 'LANDING_DRAWING';
    if (TIER3_VIEWS.has(p.sourceView)) return 'LAYOUT_B_SHEET';
    return null;
  };
  const fromSl = categoryFromView(slParam);
  if (fromSl) return fromSl;
  const fromApp = categoryFromView(appParam);
  if (fromApp) return fromApp;
  const rawCat = slPg?.sheetCategory ?? appPg?.sheetCategory ?? 'I_SHEET';
  if (
    rawCat === 'G_SHEET' &&
    slParam?.fallbackSource !== 'G_SHEET' &&
    appParam?.fallbackSource !== 'G_SHEET' &&
    appPg?.sheetCategory &&
    appPg.sheetCategory !== 'G_SHEET'
  ) {
    return appPg.sheetCategory;
  }
  return rawCat;
}

export function isOutOfScopeKey(key: string): boolean {
  return (
    key === 'signalization_hardware' ||
    key.startsWith('b_equip_count_') ||
    key.startsWith('en81_row_') ||
    key.startsWith('reaction_mr_') ||
    key.startsWith('reaction_pit_') ||
    key.startsWith('guide_rail_fx_') ||
    key.startsWith('guide_rail_fy_')
  );
}

export function normalizeDimKey(key: string | null): string | null {
  if (!key) return null;
  if (key === 'travel_height' || key === 'b_sheet_travel') return 'travel';
  return key;
}

const DIM_TO_GSHEET_ANCHOR: Record<string, string> = {
  car_width_bb: 'car_internal_width',
  car_depth_dd: 'car_internal_depth',
  car_height_ch: 'car_internal_height',
  door_clear_width_ll: 'door_width',
  door_clear_height_hh: 'door_height',
  travel: 'travel',
};

export const GSHEET_TO_DIM_ANCHOR: Record<string, string> = {
  car_internal_width: 'car_width_bb',
  car_internal_depth: 'car_depth_dd',
  car_internal_height: 'car_height_ch',
  door_width: 'door_clear_width_ll',
  door_height: 'door_clear_height_hh',
  travel: 'travel',
};

export function collectHierarchicalStructuralDimsForLift(
  pages: GadPageExtractionResult[],
  targetLift: string,
  inheritedFromLift: string | null,
  options?: { floorChartTravelMm?: number | null; floorChartSourcePage?: number | null }
): Map<string, GadSpecParamEntry> {
  const resolved = new Map<string, GadSpecParamEntry>();

  const collectTier = (
    allowedKeys: Set<string>,
    fallbackTag?: 'A_SHEET' | 'B_SHEET',
    entryFilter?: (pg: GadPageExtractionResult, item: GadSpecParamEntry) => boolean
  ) => {
    const candidatesByKey = new Map<string, Array<{ item: GadSpecParamEntry; specificity: number }>>();

    for (const pg of pages) {
      for (const item of [...pg.specParams, ...pg.dimensionCallouts]) {
        if (item.sourceRegion === 'SPEC_TABLE') continue;
        if (entryFilter && !entryFilter(pg, item)) continue;
        const normKey = normalizeDimKey(item.canonicalKey);
        if (!normKey || !allowedKeys.has(normKey)) continue;

        let specificity = 0;
        const scopeLen = item.elevatorScope.length;
        if (item.elevatorScope.includes(targetLift)) {
          specificity = scopeLen <= 2 ? 1000 - scopeLen : 800 - Math.min(scopeLen, 100);
        } else if (inheritedFromLift && item.elevatorScope.includes(inheritedFromLift)) {
          specificity = scopeLen <= 2 ? 950 - scopeLen : 750 - Math.min(scopeLen, 100);
        } else if (scopeLen === 0) {
          specificity = 100;
        } else {
          continue;
        }

        // DEC-011: Unclassified Tier 4 entries without view provenance must require engineer verification
        const effectiveItem: GadSpecParamEntry =
          !fallbackTag &&
          pg.sheetCategory === 'UNKNOWN_NEEDS_REVIEW' &&
          (item.sourceView ?? null) === null &&
          item.verificationStatus !== 'NEEDS_VERIFICATION'
            ? {
                ...item,
                verificationStatus: 'NEEDS_VERIFICATION',
                verificationNote:
                  item.verificationNote?.trim() ||
                  'Extracted from unclassified sheet without view provenance; verify drawing manually',
              }
            : item;

        const list = candidatesByKey.get(normKey) ?? [];
        list.push({ item: effectiveItem, specificity });
        candidatesByKey.set(normKey, list);
      }
    }

    for (const [normKey, entries] of candidatesByKey.entries()) {
      if (resolved.has(normKey) || entries.length === 0) continue;

      const maxSpec = Math.max(...entries.map((e) => e.specificity));
      const topSpecEntries = entries.filter((e) => e.specificity === maxSpec).map((e) => e.item);

      // Group by numericValue (or normalized rawValue) without G_SHEET tie-break bias
      const groups = new Map<
        string,
        { rep: GadSpecParamEntry; count: number; verifiedCount: number }
      >();

      for (const item of topSpecEntries) {
        const valKey =
          item.numericValue !== null
            ? String(toCanonicalMetricValue(item.numericValue, item.unit, normKey).value)
            : item.rawValue.trim().toUpperCase();
        const isVerified = item.verificationStatus !== 'NEEDS_VERIFICATION';
        const prev = groups.get(valKey);
        if (!prev) {
          groups.set(valKey, {
            rep: item,
            count: 1,
            verifiedCount: isVerified ? 1 : 0,
          });
        } else {
          prev.count += 1;
          if (isVerified) prev.verifiedCount += 1;
          if (isVerified && prev.rep.verificationStatus === 'NEEDS_VERIFICATION') {
            prev.rep = item;
          } else if (item.confidence > prev.rep.confidence) {
            prev.rep = item;
          }
        }
      }

      const orderedGroups = Array.from(groups.values()).sort((a, b) => {
        const aHasVer = a.verifiedCount > 0 ? 1 : 0;
        const bHasVer = b.verifiedCount > 0 ? 1 : 0;
        if (bHasVer !== aHasVer) return bHasVer - aHasVer;
        if (b.count !== a.count) return b.count - a.count;
        return b.rep.confidence - a.rep.confidence;
      });
      const bestGroup = orderedGroups[0];

      if (bestGroup) {
        const baseEntry: GadSpecParamEntry =
          bestGroup.rep.canonicalKey === normKey
            ? { ...bestGroup.rep }
            : { ...bestGroup.rep, canonicalKey: normKey };

        if (groups.size > 1) {
          const distinctRaws = orderedGroups.map((g) => g.rep.rawValue);
          const alternates = distinctRaws.filter((rv) => rv !== baseEntry.rawValue);
          baseEntry.verificationStatus = 'NEEDS_VERIFICATION';
          baseEntry.alternateValues = alternates;
          baseEntry.verificationNote = `Conflicting values detected on same sheet tier: ${distinctRaws.join(' | ')}`;
        }
        if (fallbackTag && !baseEntry.fallbackSource) {
          baseEntry.fallbackSource = fallbackTag;
        }
        resolved.set(normKey, baseEntry);
      }
    }
  };

  // Tier 1: Primary Installation Layout views or I_SHEET
  collectTier(
    STRUCTURAL_DIM_KEYS,
    undefined,
    (pg, item) => resolveStructuralCandidateTier(pg, item) === 1
  );
  // Tier 2: Authority Clearance Table view or LAYOUT_A_SHEET fallback (SH, PH, CH, HH)
  collectTier(
    A_SHEET_FALLBACK_KEYS,
    'A_SHEET',
    (pg, item) => resolveStructuralCandidateTier(pg, item) === 2
  );
  // Tier 3: Builder / Landing / Floor-Chart views or LAYOUT_B_SHEET / LANDING_DRAWING / FLOOR_CHART fallback
  collectTier(
    TIER3_B_FALLBACK_KEYS,
    'B_SHEET',
    (pg, item) => resolveStructuralCandidateTier(pg, item) === 3
  );
  // Tier 4: Remaining DIMENSION_CALLOUT entries (including non-subset keys from Tiers 2/3)
  collectTier(
    STRUCTURAL_DIM_KEYS,
    undefined,
    (pg, item) => resolveStructuralCandidateTier(pg, item) <= 4
  );
  // Tier 5: Technical Specification table (SPEC_TABLE or G_SHEET) fallback (BB/DD/CH/LL/HH/Travel)
  const gSheetSpecByKey = new Map<string, { item: GadSpecParamEntry; specificity: number }>();
  for (const pg of pages) {
    for (const s of pg.specParams) {
      if (!s.canonicalKey) continue;
      if (s.sourceRegion !== 'SPEC_TABLE' && pg.sheetCategory !== 'G_SHEET') continue;
      if (s.sourceRegion === 'DIMENSION_CALLOUT') continue;
      const scopeLen = s.elevatorScope.length;
      let specificity = 0;
      if (s.elevatorScope.includes(targetLift)) {
        specificity = scopeLen <= 2 ? 1000 - scopeLen : 800 - Math.min(scopeLen, 100);
      } else if (inheritedFromLift && s.elevatorScope.includes(inheritedFromLift)) {
        specificity = scopeLen <= 2 ? 950 - scopeLen : 750 - Math.min(scopeLen, 100);
      } else if (scopeLen === 0) {
        specificity = 100;
      } else {
        continue;
      }
      const prev = gSheetSpecByKey.get(s.canonicalKey);
      if (
        !prev ||
        specificity > prev.specificity ||
        (specificity === prev.specificity &&
          s.sourceRegion === 'SPEC_TABLE' &&
          prev.item.sourceRegion !== 'SPEC_TABLE')
      ) {
        gSheetSpecByKey.set(s.canonicalKey, { item: s, specificity });
      }
    }
  }
  for (const [dimKey, gSpecKey] of Object.entries(DIM_TO_GSHEET_ANCHOR)) {
    if (resolved.has(dimKey)) continue;
    const gMatch = gSheetSpecByKey.get(gSpecKey);
    if (gMatch) {
      const fallbackNote =
        'Sourced from G-Sheet Technical Spec fallback';
      const existingNote = gMatch.item.verificationNote?.trim();
      resolved.set(dimKey, {
        ...gMatch.item,
        canonicalKey: dimKey,
        fallbackSource: 'G_SHEET',
        verificationStatus: gMatch.item.verificationStatus ?? 'VERIFIED',
        verificationNote: existingNote ? `${existingNote}; ${fallbackNote}` : fallbackNote,
      });
    }
  }

  // Floor Chart travel sum fallback if travel is absent from I/A/B/G sheets
  if (
    !resolved.has('travel') &&
    typeof options?.floorChartTravelMm === 'number' &&
    Number.isFinite(options.floorChartTravelMm) &&
    options.floorChartTravelMm > 0
  ) {
    resolved.set('travel', {
      canonicalKey: 'travel',
      parameterName: 'Travel',
      rawValue: `${Math.round(options.floorChartTravelMm)} mm`,
      numericValue: Math.round(options.floorChartTravelMm),
      unit: 'mm',
      elevatorScope: [targetLift],
      sourcePage: options.floorChartSourcePage ?? 0,
      sourceRegion: 'DIMENSION_CALLOUT',
      extractionMethod: 'HYBRID',
      sourceView: 'FLOOR_CHART_SCHEDULE',
      confidence: 0.9,
      fallbackSource: 'B_SHEET',
      verificationStatus: 'VERIFIED',
      verificationNote: 'Sourced from Floor Chart interfloor height sum',
    });
  }

  // Drop legacy unsplit guide_rail_dbg if split car_dbg / cwt_dbg are already resolved
  if (resolved.has('car_dbg') || resolved.has('cwt_dbg')) {
    resolved.delete('guide_rail_dbg');
  }

  return resolved;
}

/** Collect the 15 G-Sheet core specs for a lift from G_SHEET or SPEC_TABLE pages, preferring SPEC_TABLE. */
export function collectGCoreSpecMapForLift(
  pages: GadPageExtractionResult[],
  targetLift: string,
  inheritedFromLift: string | null,
  options?: { allowSingleScopeFallback?: boolean }
): Map<string, GadSpecParamEntry> {
  const bestByKey = new Map<
    string,
    { item: GadSpecParamEntry; scopeTier: number; regionRank: number; scopeSpecificity: number }
  >();
  const singleScopeFallbackPages = new Set<number>();
  if (options?.allowSingleScopeFallback) {
    for (const pg of pages) {
      const scopes = new Set<string>();
      for (const item of pg.specParams) {
        if (
          !item.canonicalKey ||
          !G_SHEET_CORE_KEYS.has(item.canonicalKey) ||
          item.sourceRegion !== 'SPEC_TABLE'
        ) {
          continue;
        }
        scopes.add(JSON.stringify(item.elevatorScope.map((s) => s.trim().toUpperCase()).sort()));
      }
      if (scopes.size === 1) {
        singleScopeFallbackPages.add(pg.pageNumber);
      }
    }
  }

  for (const pg of pages) {
    for (const item of pg.specParams) {
      if (
        !item.canonicalKey ||
        !G_SHEET_CORE_KEYS.has(item.canonicalKey) ||
        item.sourceRegion === 'DIMENSION_CALLOUT' ||
        (item.sourceRegion !== 'SPEC_TABLE' && pg.sheetCategory !== 'G_SHEET')
      ) {
        continue;
      }
      const scope = item.elevatorScope;
      let scopeTier = -1;
      if (scope.includes(targetLift)) {
        scopeTier = 3;
      } else if (inheritedFromLift && scope.includes(inheritedFromLift)) {
        scopeTier = 2;
      } else if (scope.length === 0) {
        scopeTier = 1;
      } else if (
        options?.allowSingleScopeFallback &&
        item.sourceRegion === 'SPEC_TABLE' &&
        singleScopeFallbackPages.has(pg.pageNumber)
      ) {
        scopeTier = 0;
      } else {
        continue;
      }
      const regionRank = item.sourceRegion === 'SPEC_TABLE' ? 1 : 0;
      const scopeSpecificity = scope.length === 0 ? 0 : 1000 - scope.length;
      const prev = bestByKey.get(item.canonicalKey);
      if (
        !prev ||
        scopeTier > prev.scopeTier ||
        (scopeTier === prev.scopeTier &&
          (regionRank > prev.regionRank ||
            (regionRank === prev.regionRank && scopeSpecificity > prev.scopeSpecificity)))
      ) {
        bestByKey.set(item.canonicalKey, { item, scopeTier, regionRank, scopeSpecificity });
      }
    }
  }

  const map = new Map<string, GadSpecParamEntry>();
  for (const [key, entry] of bestByKey.entries()) {
    map.set(key, entry.item);
  }
  return map;
}

const MSL_EXTRA_KEYS = new Set<string>([
  'handrail',
  'false_ceiling',
  'finish_spec',
  'fireman_switch',
  'ceiling_trap_door',
  'customer_table_note',
  'cop_wall_position',
]);

export function isMslEntityKey(key: string): boolean {
  return key.startsWith('item_') || key.startsWith('cop_') || MSL_EXTRA_KEYS.has(key);
}

function inferMslSheetCategory(
  canonKey: string,
  slParam?: GadSpecParamEntry,
  appParam?: GadSpecParamEntry,
  slDiscoveryByPage?: Map<number, GadPageDiscovery>,
  appDiscoveryByPage?: Map<number, GadPageDiscovery>
): GadSheetCategory {
  const view = slParam?.sourceView ?? appParam?.sourceView ?? null;
  if (view === 'COP_PANEL_VIEW') return 'COP_DRAWING';
  if (view === 'CAR_INTERIOR_ITEMS') return 'CAR_INTERIOR_DRAWING';
  if (view === 'LANDING_OPENING_VIEW') return 'LANDING_DRAWING';
  if (canonKey.startsWith('cop_')) return 'COP_DRAWING';
  if (canonKey === 'fireman_switch') return 'LANDING_DRAWING';
  const slSub = slParam ? slDiscoveryByPage?.get(slParam.sourcePage)?.subViews ?? [] : [];
  const appSub = appParam ? appDiscoveryByPage?.get(appParam.sourcePage)?.subViews ?? [] : [];
  const allSub = new Set([...slSub, ...appSub]);
  if (allSub.has('COP_PANEL_VIEW') && !allSub.has('CAR_INTERIOR_ITEMS')) return 'COP_DRAWING';
  return 'CAR_INTERIOR_DRAWING';
}

export function collectSpecMapForLift(
  pages: GadPageExtractionResult[],
  targetLift: string,
  inheritedFromLift: string | null,
  options?: { allowSharedPairFallback?: boolean }
): Map<string, GadSpecParamEntry> {
  const bestByKey = new Map<
    string,
    { item: GadSpecParamEntry; scopeTier: number; scopeSpecificity: number }
  >();
  const fallbackByKey = new Map<string, GadSpecParamEntry[]>();

  for (const pg of pages) {
    for (const item of [...pg.specParams, ...pg.dimensionCallouts]) {
      if (!item.canonicalKey || item.canonicalKey === 'equipment_number') continue;
      if (isOutOfScopeKey(item.canonicalKey)) continue;
      const scope = item.elevatorScope;
      let scopeTier = -1;
      if (scope.includes(targetLift)) {
        scopeTier = 2;
      } else if (inheritedFromLift && scope.includes(inheritedFromLift)) {
        scopeTier = 1;
      } else if (scope.length === 0) {
        scopeTier = 0;
      } else {
        if (options?.allowSharedPairFallback) {
          const list = fallbackByKey.get(item.canonicalKey) ?? [];
          list.push(item);
          fallbackByKey.set(item.canonicalKey, list);
        }
        continue;
      }
      const scopeSpecificity = scope.length === 0 ? 0 : 1000 - scope.length;
      const prev = bestByKey.get(item.canonicalKey);
      if (
        !prev ||
        scopeTier > prev.scopeTier ||
        (scopeTier === prev.scopeTier && scopeSpecificity > prev.scopeSpecificity)
      ) {
        bestByKey.set(item.canonicalKey, { item, scopeTier, scopeSpecificity });
      }
    }
  }

  const map = new Map<string, GadSpecParamEntry>();
  for (const [key, entry] of bestByKey.entries()) {
    map.set(key, entry.item);
  }
  if (options?.allowSharedPairFallback) {
    for (const [key, candidates] of fallbackByKey.entries()) {
      if (map.has(key) || candidates.length === 0) continue;
      const first = candidates[0]!;
      const allEquivalent = candidates.every((cand) =>
        areSpecValuesEquivalent(key, first, cand)
      );
      if (allEquivalent) {
        map.set(key, first);
      }
    }
  }
  return map;
}

export function isRelocatableEntityKey(key: string): boolean {
  return key === 'b_sheet_travel' || key === 'b_sheet_shaft_height';
}

export function buildLayer1SpecDiffs(params: {
  mapping: GadProjectMapping;
  extraction: GadProjectExtractionData;
  hydratedElevators: string[];
  inheritanceMap: Map<string, string>;
  slDiscovery?: GadPageDiscovery[];
  approvedDiscovery?: GadPageDiscovery[];
}): GadComparisonFinding[] {
  const {
    mapping,
    extraction,
    hydratedElevators,
    inheritanceMap,
    slDiscovery,
    approvedDiscovery,
  } = params;
  const specDiffBuckets = new Map<string, GadComparisonFinding>();
  const allPairedSheetPairs = mapping.sheetPairs.filter(
    (p) => p.slPageNumbers.length > 0 && p.approvedPageNumbers.length > 0
  );
  const pairedSheetPairs = allPairedSheetPairs.filter(
    (p) => p.resolutionStatus !== 'INTENTIONALLY_OMITTED'
  );
  const slPagesByNo = new Map(extraction.slPages.map((p) => [p.pageNumber, p]));
  const appPagesByNo = new Map(extraction.approvedPages.map((p) => [p.pageNumber, p]));
  const slDiscoveryByPage = slDiscovery
    ? new Map(slDiscovery.map((d) => [d.pageNumber, d]))
    : undefined;
  const appDiscoveryByPage = approvedDiscovery
    ? new Map(approvedDiscovery.map((d) => [d.pageNumber, d]))
    : undefined;

  const pushSpecBucket = (
    bucketKey: string,
    payload: {
      liftId: string;
      inheritedFrom: string | null;
      sheetCategory: GadComparisonFinding['sheetCategory'];
      sheetCode: string | null;
      slPageNumber: number | null;
      approvedPageNumber: number | null;
      parameterKey: string;
      title: string;
      slValue: string | null;
      approvedValue: string | null;
      rationale: string;
      classification?: GadMs2Classification;
    }
  ) => {
    const existing = specDiffBuckets.get(bucketKey);
    if (existing) {
      if (!existing.elevatorIds.includes(payload.liftId)) {
        existing.elevatorIds.push(payload.liftId);
      }
      if (payload.inheritedFrom) existing.similarToExpanded = true;
      return;
    }
    const cls = payload.classification ?? classifySpecKeyMs2(payload.parameterKey);
    specDiffBuckets.set(bucketKey, {
      findingId: `spec-${specDiffBuckets.size + 1}`,
      layer: 'SPEC_DIMENSION_DIFF',
      classification: cls,
      elevatorIds: [payload.liftId],
      sheetCategory: payload.sheetCategory,
      sheetCode: payload.sheetCode,
      slPageNumber: payload.slPageNumber,
      approvedPageNumber: payload.approvedPageNumber,
      parameterKey: payload.parameterKey,
      title: payload.title,
      slValue: payload.slValue,
      approvedValue: payload.approvedValue,
      rationale: payload.rationale,
      slCropFilename: null,
      approvedCropFilename: null,
      similarToExpanded: Boolean(payload.inheritedFrom),
      signOff: null,
    });
  };

  const comparedPairEntityKeys = new Set<string>();
  const gSheetTravelFindingLifts = new Set<string>();

  for (const pair of pairedSheetPairs) {
    const slPairPages = pair.slPageNumbers
      .map((n) => slPagesByNo.get(n))
      .filter((p): p is GadPageExtractionResult => Boolean(p));
    const appPairPages = pair.approvedPageNumbers
      .map((n) => appPagesByNo.get(n))
      .filter((p): p is GadPageExtractionResult => Boolean(p));
    if (slPairPages.length === 0 || appPairPages.length === 0) continue;

    const pairLifts =
      pair.coveredElevators.length > 0 ? pair.coveredElevators : hydratedElevators;
    const sheetCodeLabel =
      appPairPages[0]?.sheetCode ?? slPairPages[0]?.sheetCode ?? null;
    const pairHasGTable =
      pair.sheetCategory === 'G_SHEET' ||
      slPairPages.some(hasGCoreSpecTable) ||
      appPairPages.some(hasGCoreSpecTable);
    const pairIsMsl = isMslSheetPair(
      pair,
      slPairPages,
      appPairPages,
      slDiscoveryByPage,
      appDiscoveryByPage
    );
    const slDefaultGPage = slPairPages.find(hasGCoreSpecTable) ?? slPairPages[0];
    const appDefaultGPage = appPairPages.find(hasGCoreSpecTable) ?? appPairPages[0];
    const gSheetCodeLabel =
      appDefaultGPage?.sheetCode ?? slDefaultGPage?.sheetCode ?? sheetCodeLabel;

    const slDefaultMslPage =
      slPairPages.find((p) => pageHasMslView(p, slDiscoveryByPage?.get(p.pageNumber))) ??
      slPairPages[0];
    const appDefaultMslPage =
      appPairPages.find((p) => pageHasMslView(p, appDiscoveryByPage?.get(p.pageNumber))) ??
      appPairPages[0];
    const mslSheetCodeLabel =
      appDefaultMslPage?.sheetCode ?? slDefaultMslPage?.sheetCode ?? sheetCodeLabel;

    const emitMatchedParamDiff = (opts: {
      liftId: string;
      inheritedFrom: string | null;
      canonKey: string;
      slParam: GadSpecParamEntry;
      appParam: GadSpecParamEntry;
      sheetCategory: GadSheetCategory;
      sheetCode: string | null;
      isGTravel: boolean;
    }) => {
      const {
        liftId,
        inheritedFrom,
        canonKey,
        slParam,
        appParam,
        sheetCategory,
        sheetCode,
        isGTravel,
      } = opts;
      // Policy A (DEC-022): Compare values straight up first so clean matches never trigger review noise.
      if (areSpecValuesEquivalent(canonKey, slParam, appParam)) {
        if (hasHardReviewLock(slParam) || hasHardReviewLock(appParam)) {
          const hasAlternates =
            Boolean(slParam.alternateValues && slParam.alternateValues.length > 0) ||
            Boolean(appParam.alternateValues && appParam.alternateValues.length > 0);
          const lockTitle = hasAlternates
            ? `${slParam.parameterName} Conflicting Values on Sheet`
            : `${slParam.parameterName} Visual Markup / Override — Verify`;
          const lockRationale = hasAlternates
            ? `${slParam.parameterName} matched "${slParam.rawValue}" vs "${appParam.rawValue}", but conflicting values exist on the same sheet tier.`
            : `${slParam.parameterName} printed values matched "${slParam.rawValue}" vs "${appParam.rawValue}", but a visual markup or handwritten override lock requires manual verification.`;
          pushSpecBucket(
            `conflict|${pair.pairId}|${canonKey}|${slParam.sourcePage}|${appParam.sourcePage}|${slParam.rawValue}|${(slParam.alternateValues ?? []).join(',')}|${(appParam.alternateValues ?? []).join(',')}`,
            {
              liftId,
              inheritedFrom,
              sheetCategory,
              sheetCode,
              slPageNumber: slParam.sourcePage,
              approvedPageNumber: appParam.sourcePage,
              parameterKey: canonKey,
              title: lockTitle,
              slValue: slParam.rawValue,
              approvedValue: appParam.rawValue,
              classification: 'REQUIRES_ENGINEERING_REVIEW',
              rationale: appendVerificationNote(lockRationale, slParam, appParam),
            }
          );
        }
        return;
      }
      if (isGTravel) gSheetTravelFindingLifts.add(liftId);
      const cls = resolveMismatchClassification(canonKey, slParam, appParam);
      const unparseablePair =
        canonKey === 'floors_stops' && !isComparableFloorsStops(slParam, appParam);
      const baseRationale = unparseablePair
        ? `${slParam.parameterName} value ("${slParam.rawValue}" vs "${appParam.rawValue}") could not be parsed as a numeric floors/stops pair; verify engineering impact.`
        : cls === 'SUPPLY_LINE_IMPACT'
          ? `${slParam.parameterName} changed from "${slParam.rawValue}" (SL) to "${appParam.rawValue}" (Approved), impacting factory specification.`
          : cls === 'LOCAL_CONSTRUCTION_ONLY'
            ? `${slParam.parameterName} changed from "${slParam.rawValue}" (SL) to "${appParam.rawValue}" (Approved); local / non-blocking difference (does not block MS2).`
            : `Specification difference detected on ${slParam.parameterName} ("${slParam.rawValue}" vs "${appParam.rawValue}"); verify engineering impact.`;
      pushSpecBucket(
        `${pair.pairId}|${canonKey}|${slParam.rawValue}|${appParam.rawValue}`,
        {
          liftId,
          inheritedFrom,
          sheetCategory,
          sheetCode,
          slPageNumber: slParam.sourcePage,
          approvedPageNumber: appParam.sourcePage,
          parameterKey: canonKey,
          title: `${slParam.parameterName} Mismatch`,
          slValue: slParam.rawValue,
          approvedValue: appParam.rawValue,
          classification: cls,
          rationale: appendVerificationNote(baseRationale, slParam, appParam),
        }
      );
    };

    for (const liftId of pairLifts) {
      const inheritedFrom = inheritanceMap.get(liftId) ?? null;

      // Pass A: G-Sheet Core Technical Specification (from G_SHEET or any page hosting SPEC_TABLE)
      if (pairHasGTable) {
        const allowSingleScopeFallback = pairLifts.length === 1;
        const slGSpecs = collectGCoreSpecMapForLift(slPairPages, liftId, inheritedFrom, {
          allowSingleScopeFallback,
        });
        const appGSpecs = collectGCoreSpecMapForLift(appPairPages, liftId, inheritedFrom, {
          allowSingleScopeFallback,
        });
        const slFc = selectFloorChartForLift(extraction.slPages, liftId, inheritedFrom);
        const appFc = selectFloorChartForLift(extraction.approvedPages, liftId, inheritedFrom);
        const slFallbackDims = collectHierarchicalStructuralDimsForLift(
          extraction.slPages,
          liftId,
          inheritedFrom,
          { floorChartTravelMm: computeTravelSumMm(slFc), floorChartSourcePage: slFc?.sourcePage ?? null }
        );
        const appFallbackDims = collectHierarchicalStructuralDimsForLift(
          extraction.approvedPages,
          liftId,
          inheritedFrom,
          { floorChartTravelMm: computeTravelSumMm(appFc), floorChartSourcePage: appFc?.sourcePage ?? null }
        );
        for (const [gKey, dimKey] of Object.entries(GSHEET_TO_DIM_ANCHOR)) {
          if (!slGSpecs.has(gKey) && slFallbackDims.has(dimKey)) {
            const dimItem = slFallbackDims.get(dimKey)!;
            slGSpecs.set(gKey, {
              ...dimItem,
              canonicalKey: gKey,
            });
          }
          if (!appGSpecs.has(gKey) && appFallbackDims.has(dimKey)) {
            const dimItem = appFallbackDims.get(dimKey)!;
            appGSpecs.set(gKey, {
              ...dimItem,
              canonicalKey: gKey,
            });
          }
        }
        const allGKeys = new Set<string>([...slGSpecs.keys(), ...appGSpecs.keys()]);
        for (const canonKey of allGKeys) {
          const slParam = slGSpecs.get(canonKey);
          const appParam = appGSpecs.get(canonKey);
          const isGTravel = canonKey === 'travel';
          if (slParam && !appParam) {
            if (isGTravel) gSheetTravelFindingLifts.add(liftId);
            const fallbackAppPageNo = appDefaultGPage?.pageNumber ?? null;
            pushSpecBucket(
              `missing|${pair.pairId}|${canonKey}|${slParam.rawValue}|MISSING`,
              {
                liftId,
                inheritedFrom,
                sheetCategory: 'G_SHEET',
                sheetCode: gSheetCodeLabel,
                slPageNumber: slParam.sourcePage,
                approvedPageNumber: fallbackAppPageNo,
                parameterKey: canonKey,
                title: `${slParam.parameterName} Missing on Approved`,
                slValue: slParam.rawValue,
                approvedValue: null,
                classification: 'REQUIRES_ENGINEERING_REVIEW',
                rationale: `${slParam.parameterName} was extracted on SL p${slParam.sourcePage} ("${slParam.rawValue}") but was NOT detected on Approved p${fallbackAppPageNo ?? '?'}; verify drawing manually.`,
              }
            );
            continue;
          }
          if (!slParam && appParam) {
            if (isGTravel) gSheetTravelFindingLifts.add(liftId);
            const fallbackSlPageNo = slDefaultGPage?.pageNumber ?? null;
            pushSpecBucket(
              `missing|${pair.pairId}|${canonKey}|MISSING|${appParam.rawValue}`,
              {
                liftId,
                inheritedFrom,
                sheetCategory: 'G_SHEET',
                sheetCode: gSheetCodeLabel,
                slPageNumber: fallbackSlPageNo,
                approvedPageNumber: appParam.sourcePage,
                parameterKey: canonKey,
                title: `${appParam.parameterName} Missing on Supply-Line`,
                slValue: null,
                approvedValue: appParam.rawValue,
                classification: 'REQUIRES_ENGINEERING_REVIEW',
                rationale: `${appParam.parameterName} was extracted on Approved p${appParam.sourcePage} ("${appParam.rawValue}") but was NOT detected on SL p${fallbackSlPageNo ?? '?'}; verify drawing manually.`,
              }
            );
            continue;
          }
          if (slParam && appParam) {
            comparedPairEntityKeys.add(`${liftId}|${canonKey}`);
            emitMatchedParamDiff({
              liftId,
              inheritedFrom,
              canonKey,
              slParam,
              appParam,
              sheetCategory: 'G_SHEET',
              sheetCode: gSheetCodeLabel,
              isGTravel,
            });
          }
        }
      }

      // Pass B: Sheet-pair-scoped M/S/L (including CAR_INTERIOR_ITEMS / COP_PANEL_VIEW sub-views) & non-structural entries
      const slSpecs = collectSpecMapForLift(slPairPages, liftId, inheritedFrom, {
        allowSharedPairFallback: pairIsMsl,
      });
      const appSpecs = collectSpecMapForLift(appPairPages, liftId, inheritedFrom, {
        allowSharedPairFallback: pairIsMsl,
      });

      const slHasTable = Array.from(slSpecs.keys()).some((k) => k.startsWith('item_'));
      const appHasTable = Array.from(appSpecs.keys()).some((k) => k.startsWith('item_'));
      const slHasBEquip = Array.from(slSpecs.keys()).some((k) => k.startsWith('b_equip_count_'));
      const appHasBEquip = Array.from(appSpecs.keys()).some((k) => k.startsWith('b_equip_count_'));
      const hasItem4 = slSpecs.has('item_4_key_switch') || appSpecs.has('item_4_key_switch');
      const hasItem9 = slSpecs.has('item_9_handrail') || appSpecs.has('item_9_handrail');

      const resolvePairEntryMeta = (
        canonKey: string,
        slParam?: GadSpecParamEntry,
        appParam?: GadSpecParamEntry
      ) => {
        const useMslMeta = pairIsMsl && isMslEntityKey(canonKey);
        const category: GadSheetCategory = useMslMeta
          ? MSL_CATEGORIES.has(pair.sheetCategory)
            ? pair.sheetCategory
            : inferMslSheetCategory(canonKey, slParam, appParam, slDiscoveryByPage, appDiscoveryByPage)
          : pair.sheetCategory;
        return {
          category,
          codeLabel: useMslMeta ? mslSheetCodeLabel : sheetCodeLabel,
          fallbackSlPageNo: (useMslMeta ? slDefaultMslPage : slPairPages[0])?.pageNumber ?? null,
          fallbackAppPageNo: (useMslMeta ? appDefaultMslPage : appPairPages[0])?.pageNumber ?? null,
        };
      };

      for (const [canonKey, slParam] of slSpecs.entries()) {
        if (STRUCTURAL_DIM_KEYS.has(normalizeDimKey(canonKey) ?? '')) continue;
        if (pairHasGTable && G_SHEET_CORE_KEYS.has(canonKey)) continue;
        if (hasItem4 && canonKey === 'fireman_switch') continue;
        if (hasItem9 && canonKey === 'handrail') continue;

        const appParam = appSpecs.get(canonKey);
        const meta = resolvePairEntryMeta(canonKey, slParam, appParam);
        if (!appParam) {
          const isRemovedTableItem = slHasTable && appHasTable && canonKey.startsWith('item_');
          const isRemovedBEquip = slHasBEquip && appHasBEquip && canonKey.startsWith('b_equip_count_');
          if (isRemovedTableItem || isRemovedBEquip) {
            const cls = classifySpecKeyMs2(canonKey);
            pushSpecBucket(`${pair.pairId}|removed|${canonKey}|${slParam.rawValue}`, {
              liftId,
              inheritedFrom,
              sheetCategory: meta.category,
              sheetCode: meta.codeLabel,
              slPageNumber: slParam.sourcePage,
              approvedPageNumber: meta.fallbackAppPageNo,
              parameterKey: canonKey,
              title: `${slParam.parameterName} Removed`,
              slValue: slParam.rawValue,
              approvedValue: 'Removed / Not listed in Approved',
              classification: cls,
              rationale: `${slParam.parameterName} ("${slParam.rawValue}") is present on SL p${slParam.sourcePage} (${meta.codeLabel ?? pair.label}) but removed on Approved p${meta.fallbackAppPageNo ?? '?'}.`,
            });
          } else if (
            (pair.sheetCategory !== 'G_SHEET' || (pairIsMsl && isMslEntityKey(canonKey))) &&
            canonKey !== 'equipment_number' &&
            !STRUCTURAL_DIM_KEYS.has(normalizeDimKey(canonKey) ?? '')
          ) {
            pushSpecBucket(
              `missing|${pair.pairId}|${canonKey}|${slParam.rawValue}|MISSING`,
              {
                liftId,
                inheritedFrom,
                sheetCategory: meta.category,
                sheetCode: meta.codeLabel,
                slPageNumber: slParam.sourcePage,
                approvedPageNumber: meta.fallbackAppPageNo,
                parameterKey: canonKey,
                title: `${slParam.parameterName} Missing on Approved`,
                slValue: slParam.rawValue,
                approvedValue: null,
                classification: 'REQUIRES_ENGINEERING_REVIEW',
                rationale: `${slParam.parameterName} was extracted on SL p${slParam.sourcePage} ("${slParam.rawValue}") but was NOT detected on Approved p${meta.fallbackAppPageNo ?? '?'}; verify drawing manually.`,
              }
            );
          }
          continue;
        }

        comparedPairEntityKeys.add(`${liftId}|${canonKey}`);
        emitMatchedParamDiff({
          liftId,
          inheritedFrom,
          canonKey,
          slParam,
          appParam,
          sheetCategory: meta.category,
          sheetCode: meta.codeLabel,
          isGTravel: false,
        });
      }

      for (const [canonKey, appParam] of appSpecs.entries()) {
        if (STRUCTURAL_DIM_KEYS.has(normalizeDimKey(canonKey) ?? '')) continue;
        if (pairHasGTable && G_SHEET_CORE_KEYS.has(canonKey)) continue;
        if (hasItem4 && canonKey === 'fireman_switch') continue;
        if (hasItem9 && canonKey === 'handrail') continue;
        if (slSpecs.has(canonKey)) continue;
        const meta = resolvePairEntryMeta(canonKey, undefined, appParam);
        const isAddedTableRow = slHasTable && appHasTable && canonKey.startsWith('item_');
        const isAddedNote = slHasTable && appHasTable && canonKey === 'customer_table_note';
        const isAddedBEquip = slHasBEquip && appHasBEquip && canonKey.startsWith('b_equip_count_');
        const isAddedCopCutout =
          (slSpecs.has('cop_main_width_mm') || slSpecs.has('cop_ext_width_mm')) &&
          canonKey === 'cop_ext_display_width_mm';
        if (isAddedTableRow || isAddedNote || isAddedBEquip || isAddedCopCutout) {
          const cls = classifySpecKeyMs2(canonKey);
          pushSpecBucket(`${pair.pairId}|added|${canonKey}|${appParam.rawValue}`, {
            liftId,
            inheritedFrom,
            sheetCategory: meta.category,
            sheetCode: meta.codeLabel,
            slPageNumber: meta.fallbackSlPageNo,
            approvedPageNumber: appParam.sourcePage,
            parameterKey: canonKey,
            title:
              canonKey === 'customer_table_note'
                ? 'Reference Note Added in Description Table'
                : `${appParam.parameterName} Added`,
            slValue: 'Not specified in SL',
            approvedValue: appParam.rawValue,
            classification: cls,
            rationale:
              cls === 'SUPPLY_LINE_IMPACT'
                ? `${appParam.parameterName} ("${appParam.rawValue}") was added on Approved p${appParam.sourcePage} (${meta.codeLabel ?? pair.label}), impacting factory BOM.`
                : `Note/annotation "${appParam.rawValue}" was added below Description of Items on Approved p${appParam.sourcePage}; verify against referenced document.`,
          });
        } else if (
          (pair.sheetCategory !== 'G_SHEET' || (pairIsMsl && isMslEntityKey(canonKey))) &&
          canonKey !== 'equipment_number' &&
          !STRUCTURAL_DIM_KEYS.has(normalizeDimKey(canonKey) ?? '')
        ) {
          pushSpecBucket(
            `missing|${pair.pairId}|${canonKey}|MISSING|${appParam.rawValue}`,
            {
              liftId,
              inheritedFrom,
              sheetCategory: meta.category,
              sheetCode: meta.codeLabel,
              slPageNumber: meta.fallbackSlPageNo,
              approvedPageNumber: appParam.sourcePage,
              parameterKey: canonKey,
              title: `${appParam.parameterName} Missing on Supply-Line`,
              slValue: null,
              approvedValue: appParam.rawValue,
              classification: 'REQUIRES_ENGINEERING_REVIEW',
              rationale: `${appParam.parameterName} was extracted on Approved p${appParam.sourcePage} ("${appParam.rawValue}") but was NOT detected on SL p${meta.fallbackSlPageNo ?? '?'}; verify drawing manually.`,
            }
          );
        }
      }
    }
  }

  if (pairedSheetPairs.length > 0) {
    // Hierarchical I_SHEET -> A_SHEET/B_SHEET fallback resolution for all 14 structural dims
    for (const liftId of hydratedElevators) {
      const inheritedFrom = inheritanceMap.get(liftId) ?? null;
      const slFcHier = selectFloorChartForLift(extraction.slPages, liftId, inheritedFrom);
      const appFcHier = selectFloorChartForLift(extraction.approvedPages, liftId, inheritedFrom);
      const slDims = collectHierarchicalStructuralDimsForLift(
        extraction.slPages,
        liftId,
        inheritedFrom,
        { floorChartTravelMm: computeTravelSumMm(slFcHier), floorChartSourcePage: slFcHier?.sourcePage ?? null }
      );
      const appDims = collectHierarchicalStructuralDimsForLift(
        extraction.approvedPages,
        liftId,
        inheritedFrom,
        { floorChartTravelMm: computeTravelSumMm(appFcHier), floorChartSourcePage: appFcHier?.sourcePage ?? null }
      );

      const allDimKeys = new Set<string>([...slDims.keys(), ...appDims.keys()]);
      for (const canonKey of allDimKeys) {
        const slParam = slDims.get(canonKey);
        const appParam = appDims.get(canonKey);
        if (!slParam || !appParam) {
          const present = (slParam ?? appParam)!;
          const slPg = slParam ? slPagesByNo.get(slParam.sourcePage) : undefined;
          const appPg = appParam ? appPagesByNo.get(appParam.sourcePage) : undefined;
          const dimSheetCode =
            slPg?.sheetCode && appPg?.sheetCode && slPg.sheetCode !== appPg.sheetCode
              ? `${slPg.sheetCode} ↔ ${appPg.sheetCode}`
              : (slPg?.sheetCode ?? appPg?.sheetCode ?? null);
          pushSpecBucket(
            `missing|hier|${canonKey}|${slParam ? `${slParam.sourcePage}|${slParam.rawValue}` : 'MISSING'}|${appParam ? `${appParam.sourcePage}|${appParam.rawValue}` : 'MISSING'}`,
            {
              liftId,
              inheritedFrom,
              sheetCategory: resolveStructuralFindingCategory(slParam, appParam, slPg, appPg),
              sheetCode: dimSheetCode,
              slPageNumber: slParam?.sourcePage ?? null,
              approvedPageNumber: appParam?.sourcePage ?? null,
              parameterKey: canonKey,
              title: `${present.parameterName} Missing on ${slParam ? 'Approved' : 'Supply-Line'}`,
              slValue: slParam?.rawValue ?? null,
              approvedValue: appParam?.rawValue ?? null,
              classification: 'REQUIRES_ENGINEERING_REVIEW',
              rationale: `${present.parameterName} was extracted on ${slParam ? `SL p${slParam.sourcePage}${slPg?.sheetCode ? ` (${slPg.sheetCode})` : ''}` : `Approved p${appParam!.sourcePage}${appPg?.sheetCode ? ` (${appPg.sheetCode})` : ''}`} ("${present.rawValue}") but was NOT detected on ${slParam ? 'Approved' : 'SL'} layout sheets; verify drawing manually.`,
            }
          );
          continue;
        }
        comparedPairEntityKeys.add(`${liftId}|${canonKey}`);

        if (
          canonKey === 'travel' &&
          slParam.fallbackSource === 'G_SHEET' &&
          appParam.fallbackSource === 'G_SHEET' &&
          gSheetTravelFindingLifts.has(liftId)
        ) {
          continue;
        }

        if (!areSpecValuesEquivalent(canonKey, slParam, appParam)) {
          const slPg = slPagesByNo.get(slParam.sourcePage);
          const appPg = appPagesByNo.get(appParam.sourcePage);
          const dimSheetCode =
            slPg?.sheetCode && appPg?.sheetCode && slPg.sheetCode !== appPg.sheetCode
              ? `${slPg.sheetCode} ↔ ${appPg.sheetCode}`
              : (appPg?.sheetCode ?? slPg?.sheetCode ?? null);
          const cls = resolveMismatchClassification(canonKey, slParam, appParam);
          const compTag = slParam.component ?? appParam.component ?? '';
          const baseRationale = `${slParam.parameterName}${compTag ? ` (${compTag})` : ''} changed from "${slParam.rawValue}" (SL p${slParam.sourcePage}${slPg?.sheetCode ? ` ${slPg.sheetCode}` : ''}) to "${appParam.rawValue}" (Approved p${appParam.sourcePage}${appPg?.sheetCode ? ` ${appPg.sheetCode}` : ''})${cls === 'SUPPLY_LINE_IMPACT' ? ', impacting factory specification.' : '.'}`;
          pushSpecBucket(
            `hier|${canonKey}|${slParam.sourcePage}|${appParam.sourcePage}|${slParam.rawValue}|${appParam.rawValue}`,
            {
              liftId,
              inheritedFrom,
              sheetCategory: resolveStructuralFindingCategory(slParam, appParam, slPg, appPg),
              sheetCode: dimSheetCode,
              slPageNumber: slParam.sourcePage,
              approvedPageNumber: appParam.sourcePage,
              parameterKey: canonKey,
              title: `${slParam.parameterName} Mismatch`,
              slValue: slParam.rawValue,
              approvedValue: appParam.rawValue,
              classification: cls,
              rationale: appendVerificationNote(baseRationale, slParam, appParam),
            }
          );
        } else if (hasHardReviewLock(slParam) || hasHardReviewLock(appParam)) {
          const slPg = slPagesByNo.get(slParam.sourcePage);
          const appPg = appPagesByNo.get(appParam.sourcePage);
          const dimSheetCode =
            slPg?.sheetCode && appPg?.sheetCode && slPg.sheetCode !== appPg.sheetCode
              ? `${slPg.sheetCode} ↔ ${appPg.sheetCode}`
              : (appPg?.sheetCode ?? slPg?.sheetCode ?? null);
          const compTag = slParam.component ?? appParam.component ?? '';
          const hasAlternates =
            Boolean(slParam.alternateValues && slParam.alternateValues.length > 0) ||
            Boolean(appParam.alternateValues && appParam.alternateValues.length > 0);
          const lockTitle = hasAlternates
            ? `${slParam.parameterName} Conflicting Values on Sheet`
            : `${slParam.parameterName} Visual Markup / Override — Verify`;
          const baseRationale = hasAlternates
            ? `${slParam.parameterName}${compTag ? ` (${compTag})` : ''} matched "${slParam.rawValue}" vs "${appParam.rawValue}", but conflicting values exist on the same sheet tier.`
            : `${slParam.parameterName}${compTag ? ` (${compTag})` : ''} printed values matched "${slParam.rawValue}" vs "${appParam.rawValue}", but a visual markup or handwritten override lock requires manual verification.`;
          pushSpecBucket(
            `conflict|hier|${canonKey}|${slParam.sourcePage}|${appParam.sourcePage}|${slParam.rawValue}|${(slParam.alternateValues ?? []).join(',')}|${(appParam.alternateValues ?? []).join(',')}`,
            {
              liftId,
              inheritedFrom,
              sheetCategory: resolveStructuralFindingCategory(slParam, appParam, slPg, appPg),
              sheetCode: dimSheetCode,
              slPageNumber: slParam.sourcePage,
              approvedPageNumber: appParam.sourcePage,
              parameterKey: canonKey,
              title: lockTitle,
              slValue: slParam.rawValue,
              approvedValue: appParam.rawValue,
              classification: 'REQUIRES_ENGINEERING_REVIEW',
              rationale: appendVerificationNote(baseRationale, slParam, appParam),
            }
          );
        }
      }
    }

    for (const liftId of hydratedElevators) {
      const inheritedFrom = inheritanceMap.get(liftId) ?? null;
      const slAllSpecs = collectSpecMapForLift(extraction.slPages, liftId, inheritedFrom);
      const appAllSpecs = collectSpecMapForLift(extraction.approvedPages, liftId, inheritedFrom);

      for (const [canonKey, slParam] of slAllSpecs.entries()) {
        if (!isRelocatableEntityKey(canonKey)) continue;
        if (
          comparedPairEntityKeys.has(`${liftId}|${canonKey}`) ||
          comparedPairEntityKeys.has(`${liftId}|${normalizeDimKey(canonKey)}`)
        ) {
          continue;
        }

        const appParam = appAllSpecs.get(canonKey);
        if (!appParam) continue;

        if (!areSpecValuesEquivalent(canonKey, slParam, appParam)) {
          const slPg = slPagesByNo.get(slParam.sourcePage);
          const appPg = appPagesByNo.get(appParam.sourcePage);
          const crossSheetCode =
            slPg?.sheetCode && appPg?.sheetCode && slPg.sheetCode !== appPg.sheetCode
              ? `${slPg.sheetCode} ↔ ${appPg.sheetCode}`
              : (appPg?.sheetCode ?? slPg?.sheetCode ?? null);
          const cls = resolveMismatchClassification(canonKey, slParam, appParam);
          const baseRationale =
            cls === 'SUPPLY_LINE_IMPACT'
              ? `${slParam.parameterName} changed from "${slParam.rawValue}" (SL p${slParam.sourcePage}${slPg?.sheetCode ? ` ${slPg.sheetCode}` : ''}) to "${appParam.rawValue}" (Approved p${appParam.sourcePage}${appPg?.sheetCode ? ` ${appPg.sheetCode}` : ''}), impacting factory specification.`
              : cls === 'LOCAL_CONSTRUCTION_ONLY'
                ? `${slParam.parameterName} changed from "${slParam.rawValue}" (SL p${slParam.sourcePage}${slPg?.sheetCode ? ` ${slPg.sheetCode}` : ''}) to "${appParam.rawValue}" (Approved p${appParam.sourcePage}${appPg?.sheetCode ? ` ${appPg.sheetCode}` : ''}); local / non-blocking difference (does not block MS2).`
                : `${slParam.parameterName} differs between SL p${slParam.sourcePage}${slPg?.sheetCode ? ` ${slPg.sheetCode}` : ''} ("${slParam.rawValue}") and relocated Approved table on p${appParam.sourcePage}${appPg?.sheetCode ? ` ${appPg.sheetCode}` : ''} ("${appParam.rawValue}"); verify engineering impact.`;
          pushSpecBucket(
            `relocated|${canonKey}|${slParam.sourcePage}|${appParam.sourcePage}|${slParam.rawValue}|${appParam.rawValue}`,
            {
              liftId,
              inheritedFrom,
              sheetCategory: appPg?.sheetCategory ?? slPg?.sheetCategory ?? 'LAYOUT_B_SHEET',
              sheetCode: crossSheetCode,
              slPageNumber: slParam.sourcePage,
              approvedPageNumber: appParam.sourcePage,
              parameterKey: canonKey,
              title: `${slParam.parameterName} Mismatch`,
              slValue: slParam.rawValue,
              approvedValue: appParam.rawValue,
              classification: cls,
              rationale: appendVerificationNote(baseRationale, slParam, appParam),
            }
          );
        }
      }
    }
  }

  if (allPairedSheetPairs.length === 0) {
    for (const liftId of hydratedElevators) {
      const inheritedFrom = inheritanceMap.get(liftId) ?? null;
      const slSpecs = collectSpecMapForLift(extraction.slPages, liftId, inheritedFrom);
      const appSpecs = collectSpecMapForLift(extraction.approvedPages, liftId, inheritedFrom);
      const allFallbackKeys = new Set<string>([...slSpecs.keys(), ...appSpecs.keys()]);

      for (const canonKey of allFallbackKeys) {
        const slParam = slSpecs.get(canonKey);
        const appParam = appSpecs.get(canonKey);
        if (!slParam || !appParam) {
          const present = (slParam ?? appParam)!;
          pushSpecBucket(
            `missing|fallback|${canonKey}|${slParam?.rawValue ?? 'MISSING'}|${appParam?.rawValue ?? 'MISSING'}`,
            {
              liftId,
              inheritedFrom,
              sheetCategory: 'G_SHEET',
              sheetCode: null,
              slPageNumber: slParam?.sourcePage ?? null,
              approvedPageNumber: appParam?.sourcePage ?? null,
              parameterKey: canonKey,
              title: `${present.parameterName} Missing on ${slParam ? 'Approved' : 'Supply-Line'}`,
              slValue: slParam?.rawValue ?? null,
              approvedValue: appParam?.rawValue ?? null,
              classification: 'REQUIRES_ENGINEERING_REVIEW',
              rationale: `${present.parameterName} was extracted on ${slParam ? `SL p${slParam.sourcePage}` : `Approved p${appParam!.sourcePage}`} ("${present.rawValue}") but was NOT detected on ${slParam ? 'Approved' : 'SL'}; verify drawing manually.`,
            }
          );
          continue;
        }
        if (!areSpecValuesEquivalent(canonKey, slParam, appParam)) {
          const cls = resolveMismatchClassification(canonKey, slParam, appParam);
          const baseRationale =
            cls === 'SUPPLY_LINE_IMPACT'
              ? `${slParam.parameterName} changed from "${slParam.rawValue}" (SL) to "${appParam.rawValue}" (Approved), impacting factory specification.`
              : cls === 'LOCAL_CONSTRUCTION_ONLY'
                ? `${slParam.parameterName} changed from "${slParam.rawValue}" (SL) to "${appParam.rawValue}" (Approved); local / non-blocking difference (does not block MS2).`
                : `Specification difference detected on ${slParam.parameterName}; verify engineering impact.`;
          pushSpecBucket(`${canonKey}|${slParam.rawValue}|${appParam.rawValue}`, {
            liftId,
            inheritedFrom,
            sheetCategory: 'G_SHEET',
            sheetCode: null,
            slPageNumber: slParam.sourcePage,
            approvedPageNumber: appParam.sourcePage,
            parameterKey: canonKey,
            title: `${slParam.parameterName} Mismatch`,
            slValue: slParam.rawValue,
            approvedValue: appParam.rawValue,
            classification: cls,
            rationale: appendVerificationNote(baseRationale, slParam, appParam),
          });
        }
      }
    }
  }

  return Array.from(specDiffBuckets.values());
}
