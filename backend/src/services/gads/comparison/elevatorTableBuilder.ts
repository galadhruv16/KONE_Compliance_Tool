import {
  GadComparisonFinding,
  GadElevatorComparisonRow,
  GadElevatorComparisonTable,
  GadPageDiscovery,
  GadPageExtractionResult,
  GadProjectExtractionData,
  GadProjectMapping,
  GadSpecParamEntry,
  GadTableRowSection,
  GadTableRowStatus,
} from '../../../types/gad.js';
import {
  collectGCoreSpecMapForLift,
  collectHierarchicalStructuralDimsForLift,
  collectSpecMapForLift,
  G_SHEET_CORE_KEYS,
  GSHEET_TO_DIM_ANCHOR,
  hasGCoreSpecTable,
  isMslSheetPair,
  isOutOfScopeKey,
  isRelocatableEntityKey,
  MSL_CATEGORIES,
  normalizeDimKey,
  STRUCTURAL_DIM_KEYS,
} from './specDiff.js';
import { computeTravelSumMm, selectFloorChartForLift } from './floorChartDiff.js';
import {
  areSpecValuesEquivalent,
  areUnitsCompatible,
  normalizeUnitString,
} from './specEquivalence.js';

export const G_SHEET_CORE_ORDER: Array<{ key: string; label: string; component: string }> = [
  { key: 'safety_code', label: 'Safety Code', component: 'Regulation' },
  { key: 'kone_product_type', label: 'KONE Product Type', component: 'Elevator System' },
  { key: 'rated_load', label: 'Rated Load', component: 'Capacity' },
  { key: 'num_persons', label: 'No. of Persons', component: 'Capacity' },
  { key: 'rated_speed', label: 'Rated Speed', component: 'Drive / Speed' },
  { key: 'accel_rate', label: 'Acceleration / Deceleration', component: 'Drive / Speed' },
  { key: 'travel', label: 'Travel', component: 'Shaft' },
  { key: 'floors_stops', label: 'No. of Floors / Stops', component: 'Shaft' },
  { key: 'car_entrances', label: 'Car Entrances', component: 'Car' },
  { key: 'door_width', label: 'Door Width', component: 'Landing Door' },
  { key: 'door_height', label: 'Door Height', component: 'Landing Door' },
  { key: 'car_internal_height', label: 'Car Internal Height (CH)', component: 'Car' },
  { key: 'car_internal_width', label: 'Car Internal Width (BB)', component: 'Car' },
  { key: 'car_internal_depth', label: 'Car Internal Depth (DD)', component: 'Car' },
  { key: 'car_area', label: 'Car Area', component: 'Car' },
];

export const STRUCTURAL_DIM_ORDER: Array<{ key: string; label: string; component: string }> = [
  { key: 'shaft_width_ww', label: 'Shaft Width (WW)', component: 'Shaft' },
  { key: 'total_shaft_width_ww', label: 'Total Shaft Width (Group WW)', component: 'Group Shaft' },
  { key: 'shaft_depth_wd', label: 'Shaft Depth (WD)', component: 'Shaft' },
  { key: 'shaft_headroom_sh', label: 'Shaft Headroom (SH)', component: 'Shaft' },
  { key: 'pit_depth_ph', label: 'Pit Depth (PH)', component: 'Shaft' },
  { key: 'top_floor_datum_e', label: 'Top Floor Datum (E)', component: 'Shaft' },
  { key: 'top_height_ht', label: 'Top Height (HT)', component: 'Shaft' },
  { key: 'travel', label: 'Travel', component: 'Shaft' },
  { key: 'car_dbg', label: 'Car Guide Rail DBG', component: 'Car Guide Rail' },
  { key: 'cwt_dbg', label: 'CWT Guide Rail DBG', component: 'CWT Guide Rail' },
  { key: 'guide_rail_dbg', label: 'Guide Rail DBG', component: 'Guide Rail' },
  { key: 'car_width_bb', label: 'Car Internal Width (BB)', component: 'Car' },
  { key: 'car_depth_dd', label: 'Car Internal Depth (DD)', component: 'Car' },
  { key: 'car_height_ch', label: 'Car Internal Height (CH)', component: 'Car' },
  { key: 'door_clear_width_ll', label: 'Door Clear Width (LL)', component: 'Landing Door' },
  { key: 'door_clear_height_hh', label: 'Door Clear Height (HH)', component: 'Landing Door' },
  { key: 'door_raw_width_lr', label: 'Door Rough Width (LR)', component: 'Landing Door' },
  { key: 'door_raw_height_hr', label: 'Door Rough Height (HR)', component: 'Landing Door' },
  { key: 'b_sheet_shaft_height', label: 'Shaft Height (B-Sheet)', component: 'Shaft' },
];

export function inferMslComponent(key: string, param?: GadSpecParamEntry): string {
  if (param?.component) return param.component;
  if (key.startsWith('cop_')) return 'COP';
  if (key.includes('handrail') || key.includes('mirror') || key.includes('skirting') || key.includes('wall') || key.includes('floor') || key.includes('roof') || key.includes('trap_door')) {
    return 'Car Interior';
  }
  if (key.includes('door')) return 'Landing Door';
  return 'Interior / COP';
}

function makeRowId(elevatorId: string, section: GadTableRowSection, key: string, suffix = ''): string {
  const cleanLift = elevatorId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const cleanKey = key.replace(/[^a-zA-Z0-9_-]/g, '_');
  return suffix
    ? `row--${cleanLift}--${section}--${cleanKey}--${suffix}`
    : `row--${cleanLift}--${section}--${cleanKey}`;
}

export function hasHardReviewLock(param: GadSpecParamEntry | undefined): boolean {
  if (!param) return false;
  if (param.markupLocked) return true;
  if (param.alternateValues && param.alternateValues.length > 0) return true;
  if (
    param.verificationStatus === 'NEEDS_VERIFICATION' &&
    param.verificationNote &&
    /(?:pen\/ink markup|adobe ink|handwritten override|vision vs local ocr)/i.test(
      param.verificationNote
    )
  ) {
    return true;
  }
  return false;
}

function computeRowStatus(
  canonKey: string,
  slParam: GadSpecParamEntry | undefined,
  appParam: GadSpecParamEntry | undefined
): GadTableRowStatus {
  if (slParam && appParam) {
    if (areSpecValuesEquivalent(canonKey, slParam, appParam)) {
      // Genuine same-tier conflicting values, markup locks, or handwritten overrides must never silently clear as MATCH.
      if (hasHardReviewLock(slParam) || hasHardReviewLock(appParam)) {
        return 'VERIFY';
      }
      return 'MATCH';
    }
    if (slParam.numericValue !== null && appParam.numericValue !== null) {
      const bareVal = !normalizeUnitString(slParam.unit)
        ? slParam.numericValue
        : !normalizeUnitString(appParam.unit)
          ? appParam.numericValue
          : null;
      if (!areUnitsCompatible(slParam.unit, appParam.unit, canonKey, bareVal)) {
        return 'VERIFY';
      }
    }
    return 'MISMATCH';
  }
  return 'MISSING';
}

function findLinkedFindingId(
  findings: GadComparisonFinding[],
  liftId: string,
  section: GadTableRowSection,
  canonKey: string,
  slPageNumber?: number | null,
  approvedPageNumber?: number | null,
  fallbackSource?: GadSpecParamEntry['fallbackSource']
): string | null {
  const matches = findings.filter(
    (f) => f.parameterKey === canonKey && f.elevatorIds.includes(liftId)
  );
  if (matches.length === 0) return null;
  if (section === 'G_SHEET_CORE') {
    return matches.find((f) => f.sheetCategory === 'G_SHEET')?.findingId ?? null;
  }
  if (section === 'STRUCTURAL_DIM') {
    const nonMsl = matches.filter((f) => !MSL_CATEGORIES.has(f.sheetCategory));
    if (fallbackSource === 'G_SHEET') {
      return (
        nonMsl.find((f) => f.sheetCategory === 'G_SHEET')?.findingId ?? null
      );
    }
    return (
      nonMsl.find((f) => f.sheetCategory !== 'G_SHEET')?.findingId ?? null
    );
  }
  const mslMatches = matches.filter((f) => MSL_CATEGORIES.has(f.sheetCategory));
  if (mslMatches.length === 0) return null;
  if (slPageNumber != null || approvedPageNumber != null) {
    const exact = mslMatches.find(
      (f) =>
        (f.slPageNumber ?? null) === (slPageNumber ?? null) &&
        (f.approvedPageNumber ?? null) === (approvedPageNumber ?? null)
    );
    if (exact) return exact.findingId;
    const partial = mslMatches.find(
      (f) =>
        (slPageNumber != null && f.slPageNumber === slPageNumber) ||
        (approvedPageNumber != null && f.approvedPageNumber === approvedPageNumber)
    );
    if (partial) return partial.findingId;
    return null;
  }
  return mslMatches[0]?.findingId ?? null;
}

export function recomputeTableCounts(
  rows: GadElevatorComparisonRow[]
): GadElevatorComparisonTable['counts'] {
  let match = 0;
  let mismatch = 0;
  let verify = 0;
  let missing = 0;
  for (const r of rows) {
    if (r.status === 'MATCH') match += 1;
    else if (r.status === 'MISMATCH') mismatch += 1;
    else if (r.status === 'VERIFY') verify += 1;
    else missing += 1;
  }
  return {
    total: rows.length,
    match,
    mismatch,
    verify,
    missing,
  };
}

export function buildElevatorComparisonTables(params: {
  mapping: GadProjectMapping;
  extraction: GadProjectExtractionData;
  hydratedElevators: string[];
  inheritanceMap: Map<string, string>;
  specDiffFindings: GadComparisonFinding[];
  slDiscovery?: GadPageDiscovery[];
  approvedDiscovery?: GadPageDiscovery[];
}): GadElevatorComparisonTable[] {
  const {
    mapping,
    extraction,
    hydratedElevators,
    inheritanceMap,
    specDiffFindings,
    slDiscovery,
    approvedDiscovery,
  } = params;

  const slPagesByNo = new Map(extraction.slPages.map((p) => [p.pageNumber, p]));
  const appPagesByNo = new Map(extraction.approvedPages.map((p) => [p.pageNumber, p]));
  const slDiscoveryByPage = slDiscovery
    ? new Map(slDiscovery.map((d) => [d.pageNumber, d]))
    : undefined;
  const appDiscoveryByPage = approvedDiscovery
    ? new Map(approvedDiscovery.map((d) => [d.pageNumber, d]))
    : undefined;
  const slGSheetPages = extraction.slPages.filter(hasGCoreSpecTable);
  const appGSheetPages = extraction.approvedPages.filter(hasGCoreSpecTable);

  const mslPairs = mapping.sheetPairs.filter((p) => {
    if (p.resolutionStatus === 'INTENTIONALLY_OMITTED') return false;
    if (p.slPageNumbers.length === 0 && p.approvedPageNumbers.length === 0) return false;
    const slPairPages = p.slPageNumbers
      .map((n) => slPagesByNo.get(n))
      .filter((pg): pg is GadPageExtractionResult => Boolean(pg));
    const appPairPages = p.approvedPageNumbers
      .map((n) => appPagesByNo.get(n))
      .filter((pg): pg is GadPageExtractionResult => Boolean(pg));
    return isMslSheetPair(p, slPairPages, appPairPages, slDiscoveryByPage, appDiscoveryByPage);
  });

  const tables: GadElevatorComparisonTable[] = [];

  for (const liftId of hydratedElevators) {
    const inheritedFrom = inheritanceMap.get(liftId) ?? null;
    const rows: GadElevatorComparisonRow[] = [];

    const buildRow = (opts: {
      rowId: string;
      section: GadTableRowSection;
      parameterKey: string;
      parameterLabel: string;
      component: string;
      slParam?: GadSpecParamEntry;
      appParam?: GadSpecParamEntry;
    }): GadElevatorComparisonRow => {
      const { rowId, section, parameterKey, parameterLabel, component, slParam, appParam } = opts;
      const slPg = slParam ? slPagesByNo.get(slParam.sourcePage) : undefined;
      const appPg = appParam ? appPagesByNo.get(appParam.sourcePage) : undefined;
      const status = computeRowStatus(parameterKey, slParam, appParam);

      let verificationNote = slParam?.verificationNote ?? appParam?.verificationNote ?? null;
      if (!verificationNote && status === 'MISSING') {
        verificationNote = slParam
          ? 'Missing in Customer-Approved extraction'
          : 'Missing in Supply-Line extraction';
      }

      return {
        rowId,
        elevatorId: liftId,
        section,
        parameterKey,
        parameterLabel,
        component,
        slSheetCode: slPg?.sheetCode ?? slPg?.sheetCategory ?? null,
        slPageNumber: slParam?.sourcePage ?? null,
        approvedSheetCode: appPg?.sheetCode ?? appPg?.sheetCategory ?? null,
        approvedPageNumber: appParam?.sourcePage ?? null,
        slValue: slParam?.rawValue ?? null,
        approvedValue: appParam?.rawValue ?? null,
        status,
        initialStatus: status,
        verificationNote,
        fallbackSource: slParam?.fallbackSource ?? appParam?.fallbackSource ?? null,
        slRectNorm: slParam?.rectNorm ?? null,
        approvedRectNorm: appParam?.rectNorm ?? null,
        linkedFindingId:
          status === 'MATCH'
            ? null
            : findLinkedFindingId(
                specDiffFindings,
                liftId,
                section,
                parameterKey,
                slParam?.sourcePage ?? null,
                appParam?.sourcePage ?? null,
                slParam?.fallbackSource ?? appParam?.fallbackSource ?? null
              ),
        override: null,
      };
    };

    // Section 1: Strictly the 15 G-Sheet Technical Specification fields (from G_SHEET or SPEC_TABLE pages)
    const slGSpecs = collectGCoreSpecMapForLift(slGSheetPages, liftId, inheritedFrom);
    const appGSpecs = collectGCoreSpecMapForLift(appGSheetPages, liftId, inheritedFrom);
    // Section 2: Hierarchical Structural & Shaft Dimensions (with Car vs CWT DBG split)
    const slFcTbl = selectFloorChartForLift(extraction.slPages, liftId, inheritedFrom);
    const appFcTbl = selectFloorChartForLift(extraction.approvedPages, liftId, inheritedFrom);
    const slDims = collectHierarchicalStructuralDimsForLift(
      extraction.slPages,
      liftId,
      inheritedFrom,
      { floorChartTravelMm: computeTravelSumMm(slFcTbl), floorChartSourcePage: slFcTbl?.sourcePage ?? null }
    );
    const appDims = collectHierarchicalStructuralDimsForLift(
      extraction.approvedPages,
      liftId,
      inheritedFrom,
      { floorChartTravelMm: computeTravelSumMm(appFcTbl), floorChartSourcePage: appFcTbl?.sourcePage ?? null }
    );
    for (const [gKey, dimKey] of Object.entries(GSHEET_TO_DIM_ANCHOR)) {
      if (!slGSpecs.has(gKey) && slDims.has(dimKey)) {
        slGSpecs.set(gKey, { ...slDims.get(dimKey)!, canonicalKey: gKey });
      }
      if (!appGSpecs.has(gKey) && appDims.has(dimKey)) {
        appGSpecs.set(gKey, { ...appDims.get(dimKey)!, canonicalKey: gKey });
      }
    }
    for (const specDef of G_SHEET_CORE_ORDER) {
      const slParam = slGSpecs.get(specDef.key);
      const appParam = appGSpecs.get(specDef.key);
      if (!slParam && !appParam) continue;
      rows.push(
        buildRow({
          rowId: makeRowId(liftId, 'G_SHEET_CORE', specDef.key),
          section: 'G_SHEET_CORE',
          parameterKey: specDef.key,
          parameterLabel: specDef.label,
          component: specDef.component,
          slParam,
          appParam,
        })
      );
    }

    const slAllSpecs = collectSpecMapForLift(extraction.slPages, liftId, inheritedFrom);
    const appAllSpecs = collectSpecMapForLift(extraction.approvedPages, liftId, inheritedFrom);
    const hasSplitDbg =
      slDims.has('car_dbg') ||
      slDims.has('cwt_dbg') ||
      appDims.has('car_dbg') ||
      appDims.has('cwt_dbg');

    for (const dimDef of STRUCTURAL_DIM_ORDER) {
      if (dimDef.key === 'guide_rail_dbg' && hasSplitDbg) continue;
      const slParam =
        dimDef.key === 'b_sheet_shaft_height'
          ? slAllSpecs.get('b_sheet_shaft_height')
          : slDims.get(dimDef.key);
      const appParam =
        dimDef.key === 'b_sheet_shaft_height'
          ? appAllSpecs.get('b_sheet_shaft_height')
          : appDims.get(dimDef.key);
      if (!slParam && !appParam) continue;
      rows.push(
        buildRow({
          rowId: makeRowId(liftId, 'STRUCTURAL_DIM', dimDef.key),
          section: 'STRUCTURAL_DIM',
          parameterKey: dimDef.key,
          parameterLabel: dimDef.label,
          component: slParam?.component ?? appParam?.component ?? dimDef.component,
          slParam,
          appParam,
        })
      );
    }

    // Section 3: M / S / L Car Interior & COP items (ONLY when M/S/L sheets exist for this lift)
    const seenMslRowKeys = new Set<string>();
    const collectMslFromPages = (
      slPairPages: GadPageExtractionResult[],
      appPairPages: GadPageExtractionResult[],
      pairTag: string
    ) => {
      const slMsl = collectSpecMapForLift(slPairPages, liftId, inheritedFrom, {
        allowSharedPairFallback: true,
      });
      const appMsl = collectSpecMapForLift(appPairPages, liftId, inheritedFrom, {
        allowSharedPairFallback: true,
      });
      const hasItem4 = slMsl.has('item_4_key_switch') || appMsl.has('item_4_key_switch');
      const hasItem9 = slMsl.has('item_9_handrail') || appMsl.has('item_9_handrail');
      const allKeys = Array.from(new Set([...slMsl.keys(), ...appMsl.keys()])).sort();
      for (const k of allKeys) {
        if (k === 'equipment_number' || isOutOfScopeKey(k)) continue;
        if (STRUCTURAL_DIM_KEYS.has(normalizeDimKey(k) ?? '')) continue;
        if (G_SHEET_CORE_KEYS.has(k) || isRelocatableEntityKey(k)) continue;
        if (hasItem4 && k === 'fireman_switch') continue;
        if (hasItem9 && k === 'handrail') continue;
        const slParam = slMsl.get(k);
        const appParam = appMsl.get(k);
        if (!slParam && !appParam) continue;
        const dedupKey = `${pairTag}|${k}`;
        if (seenMslRowKeys.has(dedupKey)) continue;
        seenMslRowKeys.add(dedupKey);
        const paramLabel = slParam?.parameterName ?? appParam?.parameterName ?? k;
        rows.push(
          buildRow({
            rowId: makeRowId(liftId, 'MSL_ITEMS', k, pairTag),
            section: 'MSL_ITEMS',
            parameterKey: k,
            parameterLabel: paramLabel,
            component: inferMslComponent(k, slParam ?? appParam),
            slParam,
            appParam,
          })
        );
      }
    };

    const seenMslCategoryCounts = new Map<string, number>();
    for (const pair of mslPairs) {
      const pairLifts =
        pair.coveredElevators.length > 0 ? pair.coveredElevators : hydratedElevators;
      if (!pairLifts.includes(liftId)) continue;
      const slPairPages = pair.slPageNumbers
        .map((n) => slPagesByNo.get(n))
        .filter((p): p is GadPageExtractionResult => Boolean(p));
      const appPairPages = pair.approvedPageNumbers
        .map((n) => appPagesByNo.get(n))
        .filter((p): p is GadPageExtractionResult => Boolean(p));
      if (slPairPages.length === 0 && appPairPages.length === 0) continue;
      let pairTag = pair.pairId;
      if (MSL_CATEGORIES.has(pair.sheetCategory)) {
        const seenCount = seenMslCategoryCounts.get(pair.sheetCategory) ?? 0;
        seenMslCategoryCounts.set(pair.sheetCategory, seenCount + 1);
        pairTag =
          seenCount === 0 ? pair.sheetCategory : `${pair.sheetCategory}__${pair.pairId}`;
      }
      collectMslFromPages(slPairPages, appPairPages, pairTag);
    }

    tables.push({
      elevatorId: liftId,
      inheritedFrom,
      counts: recomputeTableCounts(rows),
      rows,
    });
  }

  return tables;
}
