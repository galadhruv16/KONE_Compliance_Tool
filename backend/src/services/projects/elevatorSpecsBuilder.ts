import type {
  GadComparisonFinding,
  GadDeclaredElevatorRoster,
  GadDiscoverySummary,
  GadElevatorComparisonRow,
  GadMs2Classification,
  GadPageDiscovery,
  GadPageExtractionResult,
  GadProjectComparisonResult,
  GadProjectExtractionData,
  GadProjectMapping,
  GadRosterVerificationState,
  GadSheetCategory,
  GadSpecParamEntry,
} from '../../types/gad.js';
import type {
  ElevatorLandingEquipmentView,
  ElevatorMs2Status,
  ElevatorSlDrawingSpecsView,
  ElevatorSlSourceSheetView,
  ElevatorSpecFieldView,
  OrderFormElevatorSpecs,
  OrderFormElevatorSpecsView,
  ProjectElevatorSummary,
  ProjectOrderFormSpecsData,
  UnifiedSlotFormat,
} from '../../types/project.js';
import {
  G_SHEET_CORE_ORDER,
  inferMslComponent,
  STRUCTURAL_DIM_ORDER,
} from '../gads/comparison/elevatorTableBuilder.js';
import { computeTravelSumMm, selectFloorChartForLift } from '../gads/comparison/floorChartDiff.js';
import {
  collectGCoreSpecMapForLift,
  collectHierarchicalStructuralDimsForLift,
  collectSpecMapForLift,
  GSHEET_TO_DIM_ANCHOR,
  hasGCoreSpecTable,
  isMslEntityKey,
  MSL_CATEGORIES,
} from '../gads/comparison/specDiff.js';

export const SL_SPECS_DISCLAIMER =
  'Detected specifications extracted from the latest Supply-Line drawing revisions. These are not the authoritative real/contract specifications — verify against official order documentation before release.';

const MS2_SEVERITY_RANK: Record<ElevatorMs2Status, number> = {
  SUPPLY_LINE_IMPACT: 4,
  REQUIRES_ENGINEERING_REVIEW: 3,
  LOCAL_CONSTRUCTION_ONLY: 2,
  CLEAR: 1,
  PENDING: 0,
};

export function normalizeLiftCompareKey(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function naturalSortElevatorIds(ids: string[]): string[] {
  return [...ids].sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
  );
}

function resolveRootTarget(
  liftId: string,
  direct: Map<string, string>
): string | null {
  const visited = new Set<string>([liftId]);
  let curr = direct.get(liftId) ?? null;
  let lastValid: string | null = null;
  while (curr && !visited.has(curr)) {
    visited.add(curr);
    lastValid = curr;
    curr = direct.get(curr) ?? null;
  }
  return lastValid;
}

export function buildInheritanceMap(
  mapping: GadProjectMapping | null | undefined,
  slDiscovery: GadPageDiscovery[] | undefined
): Map<string, string> {
  const direct = new Map<string, string>();
  if (mapping) {
    for (const entry of mapping.elevators) {
      if (entry.similarToElevatorId && entry.similarToElevatorId !== entry.elevatorId) {
        direct.set(entry.elevatorId, entry.similarToElevatorId);
      }
    }
  }
  if (slDiscovery) {
    for (const disc of slDiscovery) {
      for (const rule of disc.similarToRules ?? []) {
        const primary = rule.primaryLiftId?.trim();
        if (!primary) continue;
        for (const covered of rule.coveredLiftIds ?? []) {
          const clean = covered.trim();
          if (clean && clean !== primary && !direct.has(clean)) {
            direct.set(clean, primary);
          }
        }
      }
    }
  }
  const resolved = new Map<string, string>();
  for (const liftId of direct.keys()) {
    const root = resolveRootTarget(liftId, direct);
    if (root && root !== liftId) {
      resolved.set(liftId, root);
    }
  }
  return resolved;
}

interface CollectElevatorsInput {
  declaredRoster?: GadDeclaredElevatorRoster | null;
  rosterVerification?: GadRosterVerificationState | null;
  discoverySummary?: GadDiscoverySummary | null;
  mapping?: GadProjectMapping | null;
  results?: GadProjectComparisonResult | null;
  orderFormSpecs?: ProjectOrderFormSpecsData | null;
  extraction?: GadProjectExtractionData | null;
}

function collectSlSapNumbersByKey(
  input: CollectElevatorsInput,
  extraction: GadProjectExtractionData | null | undefined
): Map<string, Set<string>> {
  const byKey = new Map<string, Set<string>>();
  const addSap = (liftId: string | null | undefined, sap: string | null | undefined) => {
    const cleanLift = (liftId ?? '').trim();
    const cleanSap = (sap ?? '').trim();
    if (!cleanLift || !cleanSap) return;
    const key = normalizeLiftCompareKey(cleanLift);
    if (!key) return;
    let set = byKey.get(key);
    if (!set) {
      set = new Set<string>();
      byKey.set(key, set);
    }
    set.add(cleanSap);
  };

  for (const c of input.rosterVerification?.confirmedRoster ?? []) {
    if (!c.inSlGSheet) continue;
    for (const s of c.sapNumbers ?? []) addSap(c.canonicalId, s);
  }
  for (const item of input.rosterVerification?.items ?? []) {
    const label =
      item.resolvedCanonicalId ??
      item.suggestedCanonicalId ??
      item.declaredName ??
      item.slDetectedName ??
      item.approvedDetectedName;
    if (item.slSapNumber) addSap(label, item.slSapNumber);
  }
  for (const pg of extraction?.slPages ?? []) {
    for (const sp of pg.specParams) {
      if (sp.canonicalKey !== 'equipment_number') continue;
      for (const lid of sp.elevatorScope ?? []) {
        addSap(lid, sp.rawValue);
      }
    }
  }
  return byKey;
}

function collectCanonicalElevatorUniverse(input: CollectElevatorsInput): {
  ids: string[];
  keyToCanonical: Map<string, string>;
  discoveredKeys: Set<string>;
} {
  const keyToCanonical = new Map<string, string>();
  const discoveredKeys = new Set<string>();

  const register = (raw: string | null | undefined, isDiscovered: boolean) => {
    const clean = (raw ?? '').trim();
    if (!clean) return;
    const key = normalizeLiftCompareKey(clean);
    if (!key) return;
    if (!keyToCanonical.has(key)) {
      keyToCanonical.set(key, clean);
    }
    if (isDiscovered) {
      discoveredKeys.add(key);
    }
  };

  // Highest casing priority first: hydrated -> mapping -> confirmed roster -> discovery -> declared -> order form
  for (const id of input.results?.hydratedElevators ?? []) register(id, true);
  for (const e of input.mapping?.elevators ?? []) register(e.elevatorId, true);
  for (const c of input.rosterVerification?.confirmedRoster ?? []) register(c.canonicalId, true);
  for (const item of input.rosterVerification?.items ?? []) {
    const label = item.resolvedCanonicalId ?? item.suggestedCanonicalId ?? item.declaredName ?? item.slDetectedName ?? item.approvedDetectedName;
    register(label, Boolean(item.slDetectedName || item.approvedDetectedName));
  }
  for (const id of input.discoverySummary?.mergedElevators ?? []) register(id, true);
  for (const id of input.declaredRoster?.declaredNames ?? []) register(id, false);

  // Deduplicate order-form lifts that already match an existing canonical lift by SAP number.
  const existingSapKeys = new Set<string>();
  const sapMap = collectSapNumbersByKey(input, input.extraction);
  for (const k of keyToCanonical.keys()) {
    for (const s of sapMap.get(k) ?? []) {
      const sk = normalizeLiftCompareKey(s);
      if (sk) existingSapKeys.add(sk);
    }
  }
  for (const ofe of input.orderFormSpecs?.elevators ?? []) {
    const ofSapKey = ofe.sapNumber ? normalizeLiftCompareKey(ofe.sapNumber) : '';
    if (ofSapKey && existingSapKeys.has(ofSapKey)) continue;
    register(ofe.elevatorId, false);
  }

  return {
    ids: naturalSortElevatorIds(Array.from(keyToCanonical.values())),
    keyToCanonical,
    discoveredKeys,
  };
}

function collectSapNumbersByKey(
  input: CollectElevatorsInput,
  extraction: GadProjectExtractionData | null | undefined
): Map<string, Set<string>> {
  const byKey = new Map<string, Set<string>>();
  const addSap = (liftId: string | null | undefined, sap: string | null | undefined) => {
    const cleanLift = (liftId ?? '').trim();
    const cleanSap = (sap ?? '').trim();
    if (!cleanLift || !cleanSap) return;
    const key = normalizeLiftCompareKey(cleanLift);
    if (!key) return;
    let set = byKey.get(key);
    if (!set) {
      set = new Set<string>();
      byKey.set(key, set);
    }
    set.add(cleanSap);
  };

  for (const c of input.rosterVerification?.confirmedRoster ?? []) {
    for (const s of c.sapNumbers ?? []) addSap(c.canonicalId, s);
  }
  for (const item of input.rosterVerification?.items ?? []) {
    const label = item.resolvedCanonicalId ?? item.suggestedCanonicalId ?? item.declaredName ?? item.slDetectedName ?? item.approvedDetectedName;
    if (item.slSapNumber) addSap(label, item.slSapNumber);
    if (item.approvedSapNumber) addSap(label, item.approvedSapNumber);
  }
  for (const pg of extraction?.slPages ?? []) {
    for (const sp of pg.specParams) {
      if (sp.canonicalKey !== 'equipment_number') continue;
      for (const lid of sp.elevatorScope ?? []) {
        addSap(lid, sp.rawValue);
      }
    }
  }
  return byKey;
}

function matchOrderFormElevator(
  elevatorId: string,
  sapNumbers: string[],
  orderFormSpecs: ProjectOrderFormSpecsData | null | undefined
): { matchedBy: 'ELEVATOR_ID' | 'SAP_NUMBER' | null; elevator: OrderFormElevatorSpecs | null } {
  if (!orderFormSpecs || orderFormSpecs.elevators.length === 0) {
    return { matchedBy: null, elevator: null };
  }
  const targetKey = normalizeLiftCompareKey(elevatorId);
  const byId = orderFormSpecs.elevators.find(
    (e) => normalizeLiftCompareKey(e.elevatorId) === targetKey
  );
  if (byId) {
    return { matchedBy: 'ELEVATOR_ID', elevator: byId };
  }
  if (sapNumbers.length > 0) {
    const sapSet = new Set(sapNumbers.map((s) => normalizeLiftCompareKey(s)).filter(Boolean));
    const bySap = orderFormSpecs.elevators.find((e) => {
      if (!e.sapNumber) return false;
      return sapSet.has(normalizeLiftCompareKey(e.sapNumber));
    });
    if (bySap) {
      return { matchedBy: 'SAP_NUMBER', elevator: bySap };
    }
  }
  return { matchedBy: null, elevator: null };
}

function effectiveFindingClass(f: GadComparisonFinding): GadMs2Classification {
  return f.signOff?.effectiveClassification ?? f.classification;
}

function computeMs2StatusForLift(
  liftId: string,
  results: GadProjectComparisonResult | null | undefined
): ElevatorMs2Status {
  if (!results) return 'PENDING';
  const targetKey = normalizeLiftCompareKey(liftId);
  const hydratedKeys = new Set(
    (results.hydratedElevators ?? []).map((id) => normalizeLiftCompareKey(id)).filter(Boolean)
  );
  if (hydratedKeys.size > 0 && !hydratedKeys.has(targetKey)) {
    return 'PENDING';
  }
  let best: ElevatorMs2Status = 'CLEAR';

  for (const f of results.findings) {
    const applies = f.elevatorIds.some((id) => {
      const k = normalizeLiftCompareKey(id);
      return k === targetKey || k === 'GROUP';
    });
    if (!applies) continue;
    const cls = effectiveFindingClass(f);
    if (MS2_SEVERITY_RANK[cls] > MS2_SEVERITY_RANK[best]) {
      best = cls;
    }
  }
  return best;
}

function formatSpecDisplayValue(param: GadSpecParamEntry): string {
  const raw = (param.rawValue ?? '').trim();
  if (raw) return raw;
  if (param.numericValue !== null) {
    return param.unit ? `${param.numericValue} ${param.unit}` : String(param.numericValue);
  }
  return '';
}

function findSlOverrideRow(
  results: GadProjectComparisonResult | null | undefined,
  liftId: string,
  section: GadElevatorComparisonRow['section'],
  canonicalKey: string
): GadElevatorComparisonRow | null {
  if (!results?.elevatorTables) return null;
  const targetKey = normalizeLiftCompareKey(liftId);
  const table = results.elevatorTables.find(
    (t) => normalizeLiftCompareKey(t.elevatorId) === targetKey
  );
  if (!table) return null;
  return (
    table.rows.find(
      (r) =>
        r.section === section &&
        r.parameterKey === canonicalKey &&
        Boolean(r.override?.correctedSlValue && r.override.correctedSlValue.trim().length > 0)
    ) ?? null
  );
}

function toFieldView(opts: {
  canonicalKey: string;
  label: string;
  component: string;
  section: ElevatorSpecFieldView['section'];
  param: GadSpecParamEntry;
  slDiscoveryByPage: Map<number, GadPageDiscovery>;
  slPagesByNo: Map<number, GadPageExtractionResult>;
  overrideRow: GadElevatorComparisonRow | null;
  inheritedFrom: string | null;
}): ElevatorSpecFieldView {
  const {
    canonicalKey,
    label,
    component,
    section,
    param,
    slDiscoveryByPage,
    slPagesByNo,
    overrideRow,
    inheritedFrom,
  } = opts;
  const pg = slPagesByNo.get(param.sourcePage);
  const disc = slDiscoveryByPage.get(param.sourcePage);
  const rawExtractedValue = formatSpecDisplayValue(param);
  const correctedSl = overrideRow?.override?.correctedSlValue?.trim() || null;
  const isVerifiedOverride = Boolean(correctedSl);

function parseOverrideNumeric(raw: string): number | null {
  const cleaned = raw
    .replace(/(\d)[\s\u00a0]+(?=\d{3}(?:\b|[.,]))/g, '$1')
    .replace(/(\d),(?=\d{3}(?:\b|\.))/g, '$1')
    .replace(/(\d),(\d{1,2})(?!\d)/g, '$1.$2')
    .trim();
  const m = cleaned.match(/([+-]?\d+(?:\.\d+)?)/);
  if (!m) return null;
  const n = Number.parseFloat(m[1]!);
  return Number.isFinite(n) ? n : null;
}

  return {
    canonicalKey,
    label,
    component,
    section,
    value: correctedSl ?? rawExtractedValue,
    rawExtractedValue,
    numericValue: correctedSl ? parseOverrideNumeric(correctedSl) : param.numericValue,
    unit: param.unit,
    sourcePage: param.sourcePage,
    sourceSheetCode: disc?.sheetCode ?? pg?.sheetCode ?? null,
    sourceCategory: disc?.sheetCategory ?? pg?.sheetCategory ?? null,
    sourceView: param.sourceView ?? null,
    extractionMethod: param.extractionMethod ?? null,
    verificationStatus: isVerifiedOverride
      ? 'VERIFIED'
      : param.verificationStatus === 'NEEDS_VERIFICATION'
        ? 'NEEDS_VERIFICATION'
        : 'VERIFIED',
    verificationNote: param.verificationNote ?? null,
    isVerifiedOverride,
    overrideComment: isVerifiedOverride ? overrideRow?.override?.comment ?? null : null,
    verifiedAt: isVerifiedOverride ? overrideRow?.override?.verifiedAt ?? null : null,
    inheritedFrom,
  };
}

function isSingleLiftPage(
  pg: GadPageExtractionResult,
  disc?: GadPageDiscovery
): boolean {
  const lifts = new Set<string>();
  for (const id of disc?.elevatorIds ?? []) {
    if (id.trim()) lifts.add(id.trim());
  }
  for (const entry of [...pg.specParams, ...pg.dimensionCallouts]) {
    for (const id of entry.elevatorScope ?? []) {
      if (id.trim()) lifts.add(id.trim());
    }
  }
  return lifts.size <= 1;
}

function collectBSeatShaftHeight(
  slPages: GadPageExtractionResult[],
  slDiscoveryByPage: Map<number, GadPageDiscovery>,
  targetLift: string,
  inheritedFrom: string | null
): GadSpecParamEntry | null {
  let best: GadSpecParamEntry | null = null;
  for (const pg of slPages) {
    if (pg.sheetCategory !== 'LAYOUT_B_SHEET' && pg.sheetCategory !== 'FLOOR_CHART') continue;
    const singleLift = isSingleLiftPage(pg, slDiscoveryByPage.get(pg.pageNumber));
    for (const item of [...pg.specParams, ...pg.dimensionCallouts]) {
      if (item.canonicalKey !== 'b_sheet_shaft_height') continue;
      const scope = item.elevatorScope ?? [];
      if (scope.includes(targetLift)) return item;
      if (inheritedFrom && scope.includes(inheritedFrom)) {
        best = item;
      } else if (scope.length === 0 && singleLift && !best) {
        best = item;
      }
    }
  }
  return best;
}

function collectSlMslMapForLift(
  slPages: GadPageExtractionResult[],
  slDiscoveryByPage: Map<number, GadPageDiscovery>,
  liftId: string,
  inheritedFrom: string | null
): Map<string, GadSpecParamEntry> {
  const mslPages = slPages.filter((pg) => {
    if (MSL_CATEGORIES.has(pg.sheetCategory)) return true;
    const disc = slDiscoveryByPage.get(pg.pageNumber);
    if (disc && MSL_CATEGORIES.has(disc.sheetCategory)) return true;
    if (
      (disc?.subViews ?? []).some(
        (sv) => sv === 'CAR_INTERIOR_ITEMS' || sv === 'COP_PANEL_VIEW'
      )
    ) {
      return true;
    }
    return [...pg.specParams, ...pg.dimensionCallouts].some(
      (it) =>
        it.sourceView === 'CAR_INTERIOR_ITEMS' ||
        it.sourceView === 'COP_PANEL_VIEW' ||
        Boolean(it.canonicalKey && isMslEntityKey(it.canonicalKey))
    );
  });
  if (mslPages.length === 0) return new Map();

  const rawMap = collectSpecMapForLift(mslPages, liftId, inheritedFrom, {
    allowSharedPairFallback: false,
  });
  const hasItem4 = rawMap.has('item_4_key_switch');
  const hasItem9 = rawMap.has('item_9_handrail');
  const filtered = new Map<string, GadSpecParamEntry>();
  for (const [k, v] of rawMap.entries()) {
    if (!isMslEntityKey(k)) continue;
    if (hasItem4 && k === 'fireman_switch') continue;
    if (hasItem9 && k === 'handrail') continue;
    filtered.set(k, v);
  }
  return filtered;
}

function buildSlLandingEquipmentInventory(
  slPages: GadPageExtractionResult[],
  slDiscoveryByPage: Map<number, GadPageDiscovery>,
  liftId: string,
  inheritedFrom: string | null
): ElevatorLandingEquipmentView[] {
  const out: ElevatorLandingEquipmentView[] = [];
  for (const pg of slPages) {
    const disc = slDiscoveryByPage.get(pg.pageNumber);
    const sheetCode = disc?.sheetCode ?? pg.sheetCode ?? null;
    const singleLift = isSingleLiftPage(pg, disc);
    for (const item of pg.landingEquipmentInventory ?? []) {
      const scope = item.elevatorScope ?? [];
      const matches =
        (scope.length === 0 && singleLift) ||
        scope.includes(liftId) ||
        (inheritedFrom !== null && scope.includes(inheritedFrom));
      if (!matches) continue;
      out.push({
        equipmentType: item.codes.length > 0
          ? `${item.deviceFamily} (${item.codes.join(', ')})`
          : item.deviceFamily,
        totalCount: item.count,
        sourcePage: item.sourcePage ?? pg.pageNumber,
        sheetCode,
      });
    }
  }
  return out;
}

function extractSlFieldsForLift(opts: {
  liftId: string;
  inheritedFrom: string | null;
  slPages: GadPageExtractionResult[];
  slDiscovery?: GadPageDiscovery[];
  results?: GadProjectComparisonResult | null;
}): {
  gSheetCore: ElevatorSpecFieldView[];
  structuralDims: ElevatorSpecFieldView[];
  mslItems: ElevatorSpecFieldView[];
  landingEquipmentInventory: ElevatorLandingEquipmentView[];
  floorChart: ElevatorSlDrawingSpecsView['floorChart'];
  sourceSheets: ElevatorSlSourceSheetView[];
  sapFromG: string | null;
} {
  const { liftId, inheritedFrom, slPages, slDiscovery, results } = opts;
  const slDiscoveryByPage = new Map((slDiscovery ?? []).map((d) => [d.pageNumber, d]));
  const slPagesByNo = new Map(slPages.map((p) => [p.pageNumber, p]));
  const slGSheetPages = slPages.filter(hasGCoreSpecTable);

  // Section 4 first so floorChartTravelMm is available to Section 2 fallback
  const slChart = selectFloorChartForLift(slPages, liftId, inheritedFrom);
  const travelSumMm = computeTravelSumMm(slChart);
  const floorChartDisc = slChart ? slDiscoveryByPage.get(slChart.sourcePage) : undefined;
  const floorChartPg = slChart ? slPagesByNo.get(slChart.sourcePage) : undefined;

  // Section 2: Structural & shaft dimensions (SL ONLY)
  const dimMap = collectHierarchicalStructuralDimsForLift(slPages, liftId, inheritedFrom, {
    floorChartTravelMm: travelSumMm,
    floorChartSourcePage: slChart?.sourcePage ?? null,
  });
  const bShaftHeight = collectBSeatShaftHeight(slPages, slDiscoveryByPage, liftId, inheritedFrom);
  if (bShaftHeight && !dimMap.has('b_sheet_shaft_height')) {
    dimMap.set('b_sheet_shaft_height', bShaftHeight);
  }

  const structuralDims: ElevatorSpecFieldView[] = [];
  for (const meta of STRUCTURAL_DIM_ORDER) {
    const param = dimMap.get(meta.key);
    if (!param) continue;
    const ovr = findSlOverrideRow(results, liftId, 'STRUCTURAL_DIM', meta.key);
    structuralDims.push(
      toFieldView({
        canonicalKey: meta.key,
        label: meta.label,
        component: meta.component,
        section: 'STRUCTURAL_DIM',
        param,
        slDiscoveryByPage,
        slPagesByNo,
        overrideRow: ovr,
        inheritedFrom:
          inheritedFrom &&
          !param.elevatorScope.includes(liftId) &&
          param.elevatorScope.includes(inheritedFrom)
            ? inheritedFrom
            : null,
      })
    );
  }

  // Section 1: G-Sheet Core specs (+ SAP / Equipment Number) (SL ONLY)
  // Never use single-scope fallback across unrelated lifts (prevents FL1 specs bleeding onto declared/Order-Form-only lifts)
  const gCoreMap = collectGCoreSpecMapForLift(slGSheetPages, liftId, inheritedFrom, {
    allowSingleScopeFallback: false,
  });
  const gSheetCore: ElevatorSpecFieldView[] = [];
  let sapFromG: string | null = null;
  for (const pg of slGSheetPages) {
    for (const sp of pg.specParams) {
      if (sp.canonicalKey !== 'equipment_number') continue;
      // SAP / Equipment Number is unique per physical elevator — never inherit via Similar To.
      if (sp.elevatorScope.includes(liftId)) {
        sapFromG = sp.rawValue.trim() || null;
        break;
      }
    }
    if (sapFromG) break;
  }

  for (const meta of G_SHEET_CORE_ORDER) {
    let param = gCoreMap.get(meta.key);
    if (!param) {
      const anchorKey = GSHEET_TO_DIM_ANCHOR[meta.key];
      if (anchorKey) {
        param = dimMap.get(anchorKey);
      }
    }
    if (!param) continue;
    const ovr = findSlOverrideRow(results, liftId, 'G_SHEET_CORE', meta.key);
    gSheetCore.push(
      toFieldView({
        canonicalKey: meta.key,
        label: meta.label,
        component: meta.component,
        section: 'G_SHEET_CORE',
        param,
        slDiscoveryByPage,
        slPagesByNo,
        overrideRow: ovr,
        inheritedFrom:
          inheritedFrom &&
          !param.elevatorScope.includes(liftId) &&
          param.elevatorScope.includes(inheritedFrom)
            ? inheritedFrom
            : null,
      })
    );
  }

  // Section 3: Car Interior, COP & M/S/L items + Landing equipment inventory (SL ONLY)
  const mslMap = collectSlMslMapForLift(slPages, slDiscoveryByPage, liftId, inheritedFrom);
  const mslItems: ElevatorSpecFieldView[] = [];
  for (const [k, param] of Array.from(mslMap.entries()).sort(([a], [b]) => a.localeCompare(b))) {
    const ovr = findSlOverrideRow(results, liftId, 'MSL_ITEMS', k);
    mslItems.push(
      toFieldView({
        canonicalKey: k,
        label: param.parameterName || k.replace(/_/g, ' '),
        component: inferMslComponent(k, param),
        section: 'MSL_ITEMS',
        param,
        slDiscoveryByPage,
        slPagesByNo,
        overrideRow: ovr,
        inheritedFrom:
          inheritedFrom &&
          !param.elevatorScope.includes(liftId) &&
          param.elevatorScope.includes(inheritedFrom)
            ? inheritedFrom
            : null,
      })
    );
  }

  const landingEquipmentInventory = buildSlLandingEquipmentInventory(
    slPages,
    slDiscoveryByPage,
    liftId,
    inheritedFrom
  );

  // Also overlay any verified SL table row whose canonicalKey wasn't found directly in slPages
  const targetKey = normalizeLiftCompareKey(liftId);
  const table = results?.elevatorTables?.find(
    (t) => normalizeLiftCompareKey(t.elevatorId) === targetKey
  );
  if (table) {
    const seenG = new Set(gSheetCore.map((f) => f.canonicalKey));
    const seenD = new Set(structuralDims.map((f) => f.canonicalKey));
    const seenM = new Set(mslItems.map((f) => f.canonicalKey));
    for (const row of table.rows) {
      const corrected = row.override?.correctedSlValue?.trim();
      if (!corrected) continue;
      if (row.section === 'G_SHEET_CORE' && !seenG.has(row.parameterKey)) {
        const disc = row.slPageNumber ? slDiscoveryByPage.get(row.slPageNumber) : undefined;
        gSheetCore.push({
          canonicalKey: row.parameterKey,
          label: row.parameterLabel,
          component: row.component,
          section: 'G_SHEET_CORE',
          value: corrected,
          rawExtractedValue: row.slValue ?? '',
          numericValue: null,
          unit: null,
          sourcePage: row.slPageNumber,
          sourceSheetCode: row.slSheetCode ?? disc?.sheetCode ?? null,
          sourceCategory: disc?.sheetCategory ?? null,
          sourceView: null,
          extractionMethod: null,
          verificationStatus: 'VERIFIED',
          verificationNote: row.verificationNote,
          isVerifiedOverride: true,
          overrideComment: row.override?.comment ?? null,
          verifiedAt: row.override?.verifiedAt ?? null,
          inheritedFrom,
        });
      } else if (row.section === 'STRUCTURAL_DIM' && !seenD.has(row.parameterKey)) {
        const disc = row.slPageNumber ? slDiscoveryByPage.get(row.slPageNumber) : undefined;
        structuralDims.push({
          canonicalKey: row.parameterKey,
          label: row.parameterLabel,
          component: row.component,
          section: 'STRUCTURAL_DIM',
          value: corrected,
          rawExtractedValue: row.slValue ?? '',
          numericValue: null,
          unit: null,
          sourcePage: row.slPageNumber,
          sourceSheetCode: row.slSheetCode ?? disc?.sheetCode ?? null,
          sourceCategory: disc?.sheetCategory ?? null,
          sourceView: null,
          extractionMethod: null,
          verificationStatus: 'VERIFIED',
          verificationNote: row.verificationNote,
          isVerifiedOverride: true,
          overrideComment: row.override?.comment ?? null,
          verifiedAt: row.override?.verifiedAt ?? null,
          inheritedFrom,
        });
      } else if (row.section === 'MSL_ITEMS' && !seenM.has(row.parameterKey)) {
        const disc = row.slPageNumber ? slDiscoveryByPage.get(row.slPageNumber) : undefined;
        mslItems.push({
          canonicalKey: row.parameterKey,
          label: row.parameterLabel,
          component: row.component,
          section: 'MSL_ITEMS',
          value: corrected,
          rawExtractedValue: row.slValue ?? '',
          numericValue: null,
          unit: null,
          sourcePage: row.slPageNumber,
          sourceSheetCode: row.slSheetCode ?? disc?.sheetCode ?? null,
          sourceCategory: disc?.sheetCategory ?? null,
          sourceView: null,
          extractionMethod: null,
          verificationStatus: 'VERIFIED',
          verificationNote: row.verificationNote,
          isVerifiedOverride: true,
          overrideComment: row.override?.comment ?? null,
          verifiedAt: row.override?.verifiedAt ?? null,
          inheritedFrom,
        });
      }
    }
  }

  const floorChart: ElevatorSlDrawingSpecsView['floorChart'] = slChart
    ? {
        sourcePage: slChart.sourcePage,
        sheetCode: floorChartDisc?.sheetCode ?? floorChartPg?.sheetCode ?? null,
        totalStops: slChart.stops.length || slChart.totalRows,
        travelSumMm,
        hasSideAColumn:
          typeof slChart.hasSideAColumn === 'boolean'
            ? slChart.hasSideAColumn
            : slChart.stops.some((s) => Boolean(s.serviceSideA)),
        hasSideCColumn:
          typeof slChart.hasSideCColumn === 'boolean'
            ? slChart.hasSideCColumn
            : slChart.stops.some((s) => Boolean(s.serviceSideC)),
        stops: slChart.stops,
      }
    : null;

  const pageNums = new Set<number>();
  for (const f of [...gSheetCore, ...structuralDims, ...mslItems]) {
    if (f.sourcePage !== null) pageNums.add(f.sourcePage);
  }
  for (const eq of landingEquipmentInventory) {
    if (eq.sourcePage !== null) pageNums.add(eq.sourcePage);
  }
  if (floorChart?.sourcePage !== null && floorChart?.sourcePage !== undefined) {
    pageNums.add(floorChart.sourcePage);
  }

  const sourceSheets: ElevatorSlSourceSheetView[] = Array.from(pageNums)
    .sort((a, b) => a - b)
    .map((pno) => {
      const disc = slDiscoveryByPage.get(pno);
      const pg = slPagesByNo.get(pno);
      const sheetCode = disc?.sheetCode ?? pg?.sheetCode ?? null;
      const sheetCategory: GadSheetCategory =
        disc?.sheetCategory ?? pg?.sheetCategory ?? 'UNKNOWN_NEEDS_REVIEW';
      return {
        pageNumber: pno,
        sheetCode,
        sheetCategory,
        label: sheetCode ? `SL p.${pno} (${sheetCode})` : `SL p.${pno}`,
      };
    });

  return {
    gSheetCore,
    structuralDims,
    mslItems,
    landingEquipmentInventory,
    floorChart,
    sourceSheets,
    sapFromG,
  };
}

export interface BuildElevatorsSummaryParams {
  declaredRoster?: GadDeclaredElevatorRoster | null;
  rosterVerification?: GadRosterVerificationState | null;
  discoverySummary?: GadDiscoverySummary | null;
  slDiscovery?: GadPageDiscovery[];
  mapping?: GadProjectMapping | null;
  extraction?: GadProjectExtractionData | null;
  results?: GadProjectComparisonResult | null;
  orderFormSpecs?: ProjectOrderFormSpecsData | null;
  slSourceFormat?: UnifiedSlotFormat | null;
}

export function buildProjectElevatorsSummary(
  params: BuildElevatorsSummaryParams
): ProjectElevatorSummary[] {
  const { ids, discoveredKeys } = collectCanonicalElevatorUniverse(params);
  const inheritanceMap = buildInheritanceMap(params.mapping, params.slDiscovery);
  const sapMap = collectSapNumbersByKey(params, params.extraction);
  const slPages = params.extraction?.slPages ?? [];

  return ids.map((elevatorId) => {
    const key = normalizeLiftCompareKey(elevatorId);
    const inheritedFrom = inheritanceMap.get(elevatorId) ?? null;
    const sapNumbers = Array.from(sapMap.get(key) ?? []);
    const ofMatch = matchOrderFormElevator(elevatorId, sapNumbers, params.orderFormSpecs);

    let hasSlDrawingSpecs = false;
    let quickSpecs: ProjectElevatorSummary['quickSpecs'] = {
      productType: null,
      ratedLoad: null,
      ratedSpeed: null,
      floorsStops: null,
      travel: null,
      shaftSize: null,
    };
    let slSourcePages: number[] = [];

    if (slPages.length > 0) {
      const detail = extractSlFieldsForLift({
        liftId: elevatorId,
        inheritedFrom,
        slPages,
        slDiscovery: params.slDiscovery,
        results: params.results,
      });
      hasSlDrawingSpecs =
        detail.gSheetCore.length > 0 ||
        detail.structuralDims.length > 0 ||
        detail.mslItems.length > 0 ||
        detail.floorChart !== null;

      const gByKey = new Map(detail.gSheetCore.map((f) => [f.canonicalKey, f.value]));
      const dByKey = new Map(detail.structuralDims.map((f) => [f.canonicalKey, f.value]));
      const ww = dByKey.get('shaft_width_ww');
      const wd = dByKey.get('shaft_depth_wd');
      quickSpecs = {
        productType: gByKey.get('kone_product_type') ?? null,
        ratedLoad: gByKey.get('rated_load') ?? null,
        ratedSpeed: gByKey.get('rated_speed') ?? null,
        floorsStops: gByKey.get('floors_stops') ?? null,
        travel:
          gByKey.get('travel') ??
          dByKey.get('travel') ??
          (detail.floorChart?.travelSumMm ? `${detail.floorChart.travelSumMm} mm` : null),
        shaftSize: ww && wd ? `${ww} × ${wd}` : ww ?? wd ?? null,
      };
      slSourcePages = detail.sourceSheets.map((s) => s.pageNumber);
      if (detail.sapFromG && !sapNumbers.includes(detail.sapFromG)) {
        sapNumbers.push(detail.sapFromG);
      }
    }

    const specStatus: ProjectElevatorSummary['specStatus'] = hasSlDrawingSpecs
      ? 'EXTRACTED'
      : discoveredKeys.has(key)
        ? 'DISCOVERED_ONLY'
        : 'DECLARED_ONLY';

    return {
      elevatorId,
      sapNumbers,
      inheritedFrom,
      specStatus,
      hasSlDrawingSpecs,
      hasOrderFormSpecs: Boolean(ofMatch.elevator),
      ms2Status: computeMs2StatusForLift(elevatorId, params.results),
      quickSpecs,
      slSourcePages,
      sourceFormat: hasSlDrawingSpecs ? (params.slSourceFormat ?? null) : null,
    };
  });
}

export interface BuildElevatorDetailParams extends BuildElevatorsSummaryParams {
  elevatorId: string;
  slRevisionUpdatedAt?: string | null;
}

export function buildElevatorDetailSpecs(
  params: BuildElevatorDetailParams
): {
  found: boolean;
  elevatorId: string;
  allElevatorIds: string[];
  sapNumbers: string[];
  ms2Status: ElevatorMs2Status;
  slDrawings: ElevatorSlDrawingSpecsView;
  orderForm: OrderFormElevatorSpecsView;
} {
  const { ids, keyToCanonical } = collectCanonicalElevatorUniverse(params);
  const reqKey = normalizeLiftCompareKey(params.elevatorId);
  const canonicalId = keyToCanonical.get(reqKey);
  if (!canonicalId) {
    return {
      found: false,
      elevatorId: params.elevatorId,
      allElevatorIds: ids,
      sapNumbers: [],
      ms2Status: 'PENDING',
      slDrawings: {
        disclaimer: SL_SPECS_DISCLAIMER,
        hasData: false,
        sourceFormat: null,
        sourceRevisionUpdatedAt: null,
        inheritedFrom: null,
        sapNumber: null,
        gSheetCore: [],
        structuralDims: [],
        mslItems: [],
        landingEquipmentInventory: [],
        floorChart: null,
        sourceSheets: [],
      },
      orderForm: {
        status: params.orderFormSpecs ? 'NOT_CONFIGURED' : 'PENDING_MERGE',
        providerName: params.orderFormSpecs?.providerName ?? null,
        sourceDocumentName: params.orderFormSpecs?.sourceDocumentName ?? null,
        updatedAt: params.orderFormSpecs?.updatedAt ?? null,
        matchedBy: null,
        elevator: null,
      },
    };
  }

  const inheritanceMap = buildInheritanceMap(params.mapping, params.slDiscovery);
  const inheritedFrom = inheritanceMap.get(canonicalId) ?? null;
  const sapMap = collectSapNumbersByKey(params, params.extraction);
  const slSapMap = collectSlSapNumbersByKey(params, params.extraction);
  const sapNumbers = Array.from(sapMap.get(reqKey) ?? []);
  const slSapNumbers = Array.from(slSapMap.get(reqKey) ?? []);

  // STRICT INVARIANT (DEC-027): Only ever read extraction.slPages — NEVER approvedPages!
  const slPages = params.extraction?.slPages ?? [];
  const extracted =
    slPages.length > 0
      ? extractSlFieldsForLift({
          liftId: canonicalId,
          inheritedFrom,
          slPages,
          slDiscovery: params.slDiscovery,
          results: params.results,
        })
      : {
          gSheetCore: [],
          structuralDims: [],
          mslItems: [],
          landingEquipmentInventory: [],
          floorChart: null,
          sourceSheets: [],
          sapFromG: null,
        };

  if (extracted.sapFromG && !sapNumbers.includes(extracted.sapFromG)) {
    sapNumbers.push(extracted.sapFromG);
  }

  const hasData =
    extracted.gSheetCore.length > 0 ||
    extracted.structuralDims.length > 0 ||
    extracted.mslItems.length > 0 ||
    extracted.landingEquipmentInventory.length > 0 ||
    extracted.floorChart !== null;

  const ofMatch = matchOrderFormElevator(canonicalId, sapNumbers, params.orderFormSpecs);
  const orderForm: OrderFormElevatorSpecsView = !params.orderFormSpecs
    ? {
        status: 'PENDING_MERGE',
        providerName: null,
        sourceDocumentName: null,
        updatedAt: null,
        matchedBy: null,
        elevator: null,
      }
    : ofMatch.elevator
      ? {
          status: 'READY',
          providerName: params.orderFormSpecs.providerName,
          sourceDocumentName:
            ofMatch.elevator.sourceDocumentName ?? params.orderFormSpecs.sourceDocumentName,
          updatedAt: ofMatch.elevator.extractedAt ?? params.orderFormSpecs.updatedAt,
          matchedBy: ofMatch.matchedBy,
          elevator: ofMatch.elevator,
        }
      : {
          status: 'NOT_CONFIGURED',
          providerName: params.orderFormSpecs.providerName,
          sourceDocumentName: params.orderFormSpecs.sourceDocumentName,
          updatedAt: params.orderFormSpecs.updatedAt,
          matchedBy: null,
          elevator: null,
        };

  return {
    found: true,
    elevatorId: canonicalId,
    allElevatorIds: ids,
    sapNumbers,
    ms2Status: computeMs2StatusForLift(canonicalId, params.results),
    slDrawings: {
      disclaimer: SL_SPECS_DISCLAIMER,
      hasData,
      sourceFormat: hasData ? (params.slSourceFormat ?? null) : null,
      sourceRevisionUpdatedAt:
        params.slRevisionUpdatedAt ?? params.extraction?.extractedAt ?? null,
      inheritedFrom,
      sapNumber: extracted.sapFromG ?? slSapNumbers[0] ?? null,
      gSheetCore: extracted.gSheetCore,
      structuralDims: extracted.structuralDims,
      mslItems: extracted.mslItems,
      landingEquipmentInventory: extracted.landingEquipmentInventory,
      floorChart: extracted.floorChart,
      sourceSheets: extracted.sourceSheets,
    },
    orderForm,
  };
}
