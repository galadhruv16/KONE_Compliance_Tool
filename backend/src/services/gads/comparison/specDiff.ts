import {
  GadComparisonFinding,
  GadMs2Classification,
  GadPageExtractionResult,
  GadProjectExtractionData,
  GadProjectMapping,
  GadSpecParamEntry,
} from '../../../types/gad.js';
import { classifySpecKeyMs2 } from './ms2Classifier.js';
import {
  areSpecValuesEquivalent,
  hasUnverifiedSide,
  parseSlashPair,
} from './specEquivalence.js';

function buildUnverifiedRationale(
  slParam: GadSpecParamEntry,
  appParam: GadSpecParamEntry,
  compTag = ''
): string {
  const notes = [slParam.verificationNote, appParam.verificationNote]
    .filter((n): n is string => Boolean(n && n.trim()))
    .join('; ');
  const tag = compTag ? ` (${compTag})` : '';
  return `${slParam.parameterName}${tag} requires verification ("${slParam.rawValue}" vs "${appParam.rawValue}")${notes ? `: ${notes}` : '.'}`;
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
  return classifySpecKeyMs2(canonKey);
}

export const STRUCTURAL_DIM_KEYS = new Set<string>([
  'shaft_headroom_sh',
  'pit_depth_ph',
  'car_height_ch',
  'top_floor_datum_e',
  'top_height_ht',
  'door_clear_height_hh',
  'door_raw_height_hr',
  'shaft_width_ww',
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

export function collectHierarchicalStructuralDimsForLift(
  pages: GadPageExtractionResult[],
  targetLift: string,
  inheritedFromLift: string | null
): Map<string, GadSpecParamEntry> {
  const resolved = new Map<string, GadSpecParamEntry>();

  // Gather G_SHEET anchors for tie-breaking when two candidates have identical support
  const gSheetAnchors = new Map<string, number>();
  for (const pg of pages) {
    if (pg.sheetCategory !== 'G_SHEET') continue;
    for (const s of pg.specParams) {
      if (!s.canonicalKey || s.numericValue === null) continue;
      const matchesLift =
        s.elevatorScope.length === 0 ||
        s.elevatorScope.includes(targetLift) ||
        (inheritedFromLift ? s.elevatorScope.includes(inheritedFromLift) : false);
      if (matchesLift) {
        gSheetAnchors.set(s.canonicalKey, s.numericValue);
      }
    }
  }

  const collectTier = (
    pageFilter: (pg: GadPageExtractionResult) => boolean,
    allowedKeys: Set<string>
  ) => {
    const candidatesByKey = new Map<string, Array<{ item: GadSpecParamEntry; specificity: number }>>();

    for (const pg of pages) {
      if (!pageFilter(pg)) continue;
      for (const item of [...pg.specParams, ...pg.dimensionCallouts]) {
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

        const list = candidatesByKey.get(normKey) ?? [];
        list.push({ item, specificity });
        candidatesByKey.set(normKey, list);
      }
    }

    for (const [normKey, entries] of candidatesByKey.entries()) {
      if (resolved.has(normKey) || entries.length === 0) continue;

      const maxSpec = Math.max(...entries.map((e) => e.specificity));
      const topSpecEntries = entries.filter((e) => e.specificity === maxSpec).map((e) => e.item);

      // Group by numericValue (or normalized rawValue) for consensus voting
      const groups = new Map<
        string,
        { rep: GadSpecParamEntry; count: number; verifiedCount: number; matchesG: boolean }
      >();
      const gAnchorKey = DIM_TO_GSHEET_ANCHOR[normKey];
      const gAnchorVal = gAnchorKey ? gSheetAnchors.get(gAnchorKey) : undefined;

      for (const item of topSpecEntries) {
        const valKey =
          item.numericValue !== null ? String(item.numericValue) : item.rawValue.trim().toUpperCase();
        const isVerified = item.verificationStatus !== 'NEEDS_VERIFICATION';
        const matchesG =
          gAnchorVal !== undefined &&
          item.numericValue !== null &&
          Math.abs(item.numericValue - gAnchorVal) < 1e-6;
        const prev = groups.get(valKey);
        if (!prev) {
          groups.set(valKey, {
            rep: item,
            count: 1,
            verifiedCount: isVerified ? 1 : 0,
            matchesG,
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

      const bestGroup = Array.from(groups.values()).sort((a, b) => {
        const aHasVer = a.verifiedCount > 0 ? 1 : 0;
        const bHasVer = b.verifiedCount > 0 ? 1 : 0;
        if (bHasVer !== aHasVer) return bHasVer - aHasVer;
        if (b.matchesG !== a.matchesG) return b.matchesG ? 1 : -1;
        if (b.count !== a.count) return b.count - a.count;
        return b.rep.confidence - a.rep.confidence;
      })[0];

      if (bestGroup) {
        resolved.set(
          normKey,
          bestGroup.rep.canonicalKey === normKey
            ? bestGroup.rep
            : { ...bestGroup.rep, canonicalKey: normKey }
        );
      }
    }
  };

  // Priority 1: I_SHEET primary source of truth for all structural dims
  collectTier((pg) => pg.sheetCategory === 'I_SHEET', STRUCTURAL_DIM_KEYS);
  // Priority 2: A_SHEET fallback ONLY for SH, PH, CH, HH when omitted from I_SHEET
  collectTier((pg) => pg.sheetCategory === 'LAYOUT_A_SHEET', A_SHEET_FALLBACK_KEYS);
  // Priority 3: B_SHEET & Landing Drawing fallback for LL, HH, LR, HR, travel when omitted from I_SHEET
  collectTier(
    (pg) => pg.sheetCategory === 'LAYOUT_B_SHEET' || pg.sheetCategory === 'LANDING_DRAWING',
    B_SHEET_FALLBACK_KEYS
  );
  // Priority 4: Other sheets (e.g. G_SHEET travel) ONLY when I/A/B did not supply the key
  collectTier(
    (pg) =>
      pg.sheetCategory !== 'I_SHEET' &&
      pg.sheetCategory !== 'LAYOUT_A_SHEET' &&
      pg.sheetCategory !== 'LAYOUT_B_SHEET' &&
      pg.sheetCategory !== 'LANDING_DRAWING',
    STRUCTURAL_DIM_KEYS
  );
  // Priority 5: G_SHEET Technical Specification table fallback (BB/DD/CH/LL/HH/Travel)
  const gSheetSpecByKey = new Map<string, { item: GadSpecParamEntry; specificity: number }>();
  for (const pg of pages) {
    if (pg.sheetCategory !== 'G_SHEET') continue;
    for (const s of pg.specParams) {
      if (!s.canonicalKey) continue;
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
      if (!prev || specificity > prev.specificity) {
        gSheetSpecByKey.set(s.canonicalKey, { item: s, specificity });
      }
    }
  }
  for (const [dimKey, gSpecKey] of Object.entries(DIM_TO_GSHEET_ANCHOR)) {
    if (resolved.has(dimKey)) continue;
    const gMatch = gSheetSpecByKey.get(gSpecKey);
    if (gMatch) {
      resolved.set(dimKey, {
        ...gMatch.item,
        canonicalKey: dimKey,
      });
    }
  }

  // Drop legacy unsplit guide_rail_dbg if split car_dbg / cwt_dbg are already resolved
  if (resolved.has('car_dbg') || resolved.has('cwt_dbg')) {
    resolved.delete('guide_rail_dbg');
  }

  return resolved;
}

export function collectSpecMapForLift(
  pages: GadPageExtractionResult[],
  targetLift: string,
  inheritedFromLift: string | null
): Map<string, GadSpecParamEntry> {
  const map = new Map<string, GadSpecParamEntry>();

  const applyEntries = (predicate: (scope: string[]) => boolean) => {
    for (const pg of pages) {
      for (const item of [...pg.specParams, ...pg.dimensionCallouts]) {
        if (!item.canonicalKey || item.canonicalKey === 'equipment_number') continue;
        if (isOutOfScopeKey(item.canonicalKey)) continue;
        if (!predicate(item.elevatorScope)) continue;
        map.set(item.canonicalKey, item);
      }
    }
  };

  applyEntries((scope) => scope.length === 0);
  if (inheritedFromLift) {
    applyEntries((scope) => scope.includes(inheritedFromLift));
  }
  applyEntries((scope) => scope.includes(targetLift));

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
}): GadComparisonFinding[] {
  const { mapping, extraction, hydratedElevators, inheritanceMap } = params;
  const specDiffBuckets = new Map<string, GadComparisonFinding>();
  const pairedSheetPairs = mapping.sheetPairs.filter(
    (p) => p.slPageNumbers.length > 0 && p.approvedPageNumbers.length > 0
  );
  const slPagesByNo = new Map(extraction.slPages.map((p) => [p.pageNumber, p]));
  const appPagesByNo = new Map(extraction.approvedPages.map((p) => [p.pageNumber, p]));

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

    for (const liftId of pairLifts) {
      const inheritedFrom = inheritanceMap.get(liftId) ?? null;
      const slSpecs = collectSpecMapForLift(slPairPages, liftId, inheritedFrom);
      const appSpecs = collectSpecMapForLift(appPairPages, liftId, inheritedFrom);

      const slHasTable = Array.from(slSpecs.keys()).some((k) => k.startsWith('item_'));
      const appHasTable = Array.from(appSpecs.keys()).some((k) => k.startsWith('item_'));
      const slHasBEquip = Array.from(slSpecs.keys()).some((k) => k.startsWith('b_equip_count_'));
      const appHasBEquip = Array.from(appSpecs.keys()).some((k) => k.startsWith('b_equip_count_'));
      const hasItem4 = slSpecs.has('item_4_key_switch') || appSpecs.has('item_4_key_switch');
      const hasItem9 = slSpecs.has('item_9_handrail') || appSpecs.has('item_9_handrail');

      for (const [canonKey, slParam] of slSpecs.entries()) {
        if (STRUCTURAL_DIM_KEYS.has(normalizeDimKey(canonKey) ?? '')) continue;
        if (hasItem4 && canonKey === 'fireman_switch') continue;
        if (hasItem9 && canonKey === 'handrail') continue;

        const appParam = appSpecs.get(canonKey);
        if (!appParam) {
          const isRemovedTableItem = slHasTable && appHasTable && canonKey.startsWith('item_');
          const isRemovedBEquip = slHasBEquip && appHasBEquip && canonKey.startsWith('b_equip_count_');
          if (isRemovedTableItem || isRemovedBEquip) {
            const cls = classifySpecKeyMs2(canonKey);
            pushSpecBucket(`${pair.pairId}|removed|${canonKey}|${slParam.rawValue}`, {
              liftId,
              inheritedFrom,
              sheetCategory: pair.sheetCategory,
              sheetCode: sheetCodeLabel,
              slPageNumber: slParam.sourcePage,
              approvedPageNumber: appPairPages[0].pageNumber,
              parameterKey: canonKey,
              title: `${slParam.parameterName} Removed`,
              slValue: slParam.rawValue,
              approvedValue: 'Removed / Not listed in Approved',
              classification: cls,
              rationale: `${slParam.parameterName} ("${slParam.rawValue}") is present on SL p${slParam.sourcePage} (${sheetCodeLabel ?? pair.label}) but removed on Approved p${appPairPages[0].pageNumber}.`,
            });
          }
          continue;
        }

        comparedPairEntityKeys.add(`${liftId}|${canonKey}`);

        if (hasUnverifiedSide(slParam, appParam)) {
          pushSpecBucket(
            `verify|${pair.pairId}|${canonKey}|${slParam.rawValue}|${appParam.rawValue}`,
            {
              liftId,
              inheritedFrom,
              sheetCategory: pair.sheetCategory,
              sheetCode: sheetCodeLabel,
              slPageNumber: slParam.sourcePage,
              approvedPageNumber: appParam.sourcePage,
              parameterKey: canonKey,
              title: `${slParam.parameterName} Requires Verification`,
              slValue: slParam.rawValue,
              approvedValue: appParam.rawValue,
              classification: 'REQUIRES_ENGINEERING_REVIEW',
              rationale: buildUnverifiedRationale(slParam, appParam),
            }
          );
        } else if (!areSpecValuesEquivalent(canonKey, slParam, appParam)) {
          const cls = resolveMismatchClassification(canonKey, slParam, appParam);
          const unparseablePair =
            canonKey === 'floors_stops' && !isComparableFloorsStops(slParam, appParam);
          pushSpecBucket(
            `${pair.pairId}|${canonKey}|${slParam.rawValue}|${appParam.rawValue}`,
            {
              liftId,
              inheritedFrom,
              sheetCategory: pair.sheetCategory,
              sheetCode: sheetCodeLabel,
              slPageNumber: slParam.sourcePage,
              approvedPageNumber: appParam.sourcePage,
              parameterKey: canonKey,
              title: `${slParam.parameterName} Mismatch`,
              slValue: slParam.rawValue,
              approvedValue: appParam.rawValue,
              classification: cls,
              rationale: unparseablePair
                ? `${slParam.parameterName} value ("${slParam.rawValue}" vs "${appParam.rawValue}") could not be parsed as a numeric floors/stops pair; verify engineering impact.`
                : cls === 'SUPPLY_LINE_IMPACT'
                  ? `${slParam.parameterName} changed from "${slParam.rawValue}" (SL) to "${appParam.rawValue}" (Approved), impacting factory specification.`
                  : `Specification difference detected on ${slParam.parameterName}; verify engineering impact.`,
            }
          );
        }
      }

      for (const [canonKey, appParam] of appSpecs.entries()) {
        if (STRUCTURAL_DIM_KEYS.has(normalizeDimKey(canonKey) ?? '')) continue;
        if (slSpecs.has(canonKey)) continue;
        const isAddedTableRow = slHasTable && appHasTable && canonKey.startsWith('item_');
        const isAddedNote = slHasTable && appHasTable && canonKey === 'customer_table_note';
        const isAddedBEquip = slHasBEquip && appHasBEquip && canonKey.startsWith('b_equip_count_');
        const isAddedCopCutout =
          (slSpecs.has('cop_main_width_mm') || slSpecs.has('cop_ext_width_mm')) &&
          canonKey === 'cop_ext_display_width_mm';
        if (!isAddedTableRow && !isAddedNote && !isAddedBEquip && !isAddedCopCutout) continue;

        const cls = classifySpecKeyMs2(canonKey);
        pushSpecBucket(`${pair.pairId}|added|${canonKey}|${appParam.rawValue}`, {
          liftId,
          inheritedFrom,
          sheetCategory: pair.sheetCategory,
          sheetCode: sheetCodeLabel,
          slPageNumber: slPairPages[0].pageNumber,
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
              ? `${appParam.parameterName} ("${appParam.rawValue}") was added on Approved p${appParam.sourcePage} (${sheetCodeLabel ?? pair.label}), impacting factory BOM.`
              : `Note/annotation "${appParam.rawValue}" was added below Description of Items on Approved p${appParam.sourcePage}; verify against referenced document.`,
        });
      }
    }
  }

  if (pairedSheetPairs.length > 0) {
    // Hierarchical I_SHEET -> A_SHEET/B_SHEET fallback resolution for all 14 structural dims
    for (const liftId of hydratedElevators) {
      const inheritedFrom = inheritanceMap.get(liftId) ?? null;
      const slDims = collectHierarchicalStructuralDimsForLift(
        extraction.slPages,
        liftId,
        inheritedFrom
      );
      const appDims = collectHierarchicalStructuralDimsForLift(
        extraction.approvedPages,
        liftId,
        inheritedFrom
      );

      for (const [canonKey, slParam] of slDims.entries()) {
        const appParam = appDims.get(canonKey);
        if (!appParam) continue;
        comparedPairEntityKeys.add(`${liftId}|${canonKey}`);

        if (hasUnverifiedSide(slParam, appParam)) {
          const slPg = slPagesByNo.get(slParam.sourcePage);
          const appPg = appPagesByNo.get(appParam.sourcePage);
          const dimSheetCode =
            slPg?.sheetCode && appPg?.sheetCode && slPg.sheetCode !== appPg.sheetCode
              ? `${slPg.sheetCode} ↔ ${appPg.sheetCode}`
              : (appPg?.sheetCode ?? slPg?.sheetCode ?? null);
          const compTag = slParam.component ?? appParam.component ?? '';
          pushSpecBucket(
            `verify|hier|${canonKey}|${slParam.sourcePage}|${appParam.sourcePage}|${slParam.rawValue}|${appParam.rawValue}`,
            {
              liftId,
              inheritedFrom,
              sheetCategory: slPg?.sheetCategory ?? appPg?.sheetCategory ?? 'I_SHEET',
              sheetCode: dimSheetCode,
              slPageNumber: slParam.sourcePage,
              approvedPageNumber: appParam.sourcePage,
              parameterKey: canonKey,
              title: `${slParam.parameterName} Requires Verification`,
              slValue: slParam.rawValue,
              approvedValue: appParam.rawValue,
              classification: 'REQUIRES_ENGINEERING_REVIEW',
              rationale: buildUnverifiedRationale(slParam, appParam, compTag),
            }
          );
        } else if (!areSpecValuesEquivalent(canonKey, slParam, appParam)) {
          const slPg = slPagesByNo.get(slParam.sourcePage);
          const appPg = appPagesByNo.get(appParam.sourcePage);
          const dimSheetCode =
            slPg?.sheetCode && appPg?.sheetCode && slPg.sheetCode !== appPg.sheetCode
              ? `${slPg.sheetCode} ↔ ${appPg.sheetCode}`
              : (appPg?.sheetCode ?? slPg?.sheetCode ?? null);
          const cls = classifySpecKeyMs2(canonKey);
          const compTag = slParam.component ?? appParam.component ?? '';
          pushSpecBucket(
            `hier|${canonKey}|${slParam.sourcePage}|${appParam.sourcePage}|${slParam.rawValue}|${appParam.rawValue}`,
            {
              liftId,
              inheritedFrom,
              sheetCategory: slPg?.sheetCategory ?? appPg?.sheetCategory ?? 'I_SHEET',
              sheetCode: dimSheetCode,
              slPageNumber: slParam.sourcePage,
              approvedPageNumber: appParam.sourcePage,
              parameterKey: canonKey,
              title: `${slParam.parameterName} Mismatch`,
              slValue: slParam.rawValue,
              approvedValue: appParam.rawValue,
              classification: cls,
              rationale: `${slParam.parameterName}${compTag ? ` (${compTag})` : ''} changed from "${slParam.rawValue}" (SL p${slParam.sourcePage}${slPg?.sheetCode ? ` ${slPg.sheetCode}` : ''}) to "${appParam.rawValue}" (Approved p${appParam.sourcePage}${appPg?.sheetCode ? ` ${appPg.sheetCode}` : ''}), impacting factory specification.`,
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
        if (comparedPairEntityKeys.has(`${liftId}|${canonKey}`)) continue;

        const appParam = appAllSpecs.get(canonKey);
        if (!appParam) continue;

        if (hasUnverifiedSide(slParam, appParam)) {
          const slPg = slPagesByNo.get(slParam.sourcePage);
          const appPg = appPagesByNo.get(appParam.sourcePage);
          const crossSheetCode =
            slPg?.sheetCode && appPg?.sheetCode && slPg.sheetCode !== appPg.sheetCode
              ? `${slPg.sheetCode} ↔ ${appPg.sheetCode}`
              : (appPg?.sheetCode ?? slPg?.sheetCode ?? null);
          pushSpecBucket(
            `verify|relocated|${canonKey}|${slParam.sourcePage}|${appParam.sourcePage}|${slParam.rawValue}|${appParam.rawValue}`,
            {
              liftId,
              inheritedFrom,
              sheetCategory: appPg?.sheetCategory ?? slPg?.sheetCategory ?? 'LAYOUT_B_SHEET',
              sheetCode: crossSheetCode,
              slPageNumber: slParam.sourcePage,
              approvedPageNumber: appParam.sourcePage,
              parameterKey: canonKey,
              title: `${slParam.parameterName} Requires Verification`,
              slValue: slParam.rawValue,
              approvedValue: appParam.rawValue,
              classification: 'REQUIRES_ENGINEERING_REVIEW',
              rationale: buildUnverifiedRationale(slParam, appParam),
            }
          );
        } else if (!areSpecValuesEquivalent(canonKey, slParam, appParam)) {
          const slPg = slPagesByNo.get(slParam.sourcePage);
          const appPg = appPagesByNo.get(appParam.sourcePage);
          const crossSheetCode =
            slPg?.sheetCode && appPg?.sheetCode && slPg.sheetCode !== appPg.sheetCode
              ? `${slPg.sheetCode} ↔ ${appPg.sheetCode}`
              : (appPg?.sheetCode ?? slPg?.sheetCode ?? null);
          const cls = resolveMismatchClassification(canonKey, slParam, appParam);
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
              rationale:
                cls === 'SUPPLY_LINE_IMPACT'
                  ? `${slParam.parameterName} changed from "${slParam.rawValue}" (SL p${slParam.sourcePage}${slPg?.sheetCode ? ` ${slPg.sheetCode}` : ''}) to "${appParam.rawValue}" (Approved p${appParam.sourcePage}${appPg?.sheetCode ? ` ${appPg.sheetCode}` : ''}), impacting factory specification.`
                  : `${slParam.parameterName} differs between SL p${slParam.sourcePage}${slPg?.sheetCode ? ` ${slPg.sheetCode}` : ''} ("${slParam.rawValue}") and relocated Approved table on p${appParam.sourcePage}${appPg?.sheetCode ? ` ${appPg.sheetCode}` : ''} ("${appParam.rawValue}"); verify engineering impact.`,
            }
          );
        }
      }
    }
  }

  if (pairedSheetPairs.length === 0) {
    for (const liftId of hydratedElevators) {
      const inheritedFrom = inheritanceMap.get(liftId) ?? null;
      const slSpecs = collectSpecMapForLift(extraction.slPages, liftId, inheritedFrom);
      const appSpecs = collectSpecMapForLift(extraction.approvedPages, liftId, inheritedFrom);

      for (const [canonKey, slParam] of slSpecs.entries()) {
        const appParam = appSpecs.get(canonKey);
        if (!appParam) continue;
        if (hasUnverifiedSide(slParam, appParam)) {
          pushSpecBucket(`verify|${canonKey}|${slParam.rawValue}|${appParam.rawValue}`, {
            liftId,
            inheritedFrom,
            sheetCategory: 'G_SHEET',
            sheetCode: null,
            slPageNumber: slParam.sourcePage,
            approvedPageNumber: appParam.sourcePage,
            parameterKey: canonKey,
            title: `${slParam.parameterName} Requires Verification`,
            slValue: slParam.rawValue,
            approvedValue: appParam.rawValue,
            classification: 'REQUIRES_ENGINEERING_REVIEW',
            rationale: buildUnverifiedRationale(slParam, appParam),
          });
        } else if (!areSpecValuesEquivalent(canonKey, slParam, appParam)) {
          const cls = resolveMismatchClassification(canonKey, slParam, appParam);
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
            rationale:
              cls === 'SUPPLY_LINE_IMPACT'
                ? `${slParam.parameterName} changed from "${slParam.rawValue}" (SL) to "${appParam.rawValue}" (Approved), impacting factory specification.`
                : `Specification difference detected on ${slParam.parameterName}; verify engineering impact.`,
          });
        }
      }
    }
  }

  return Array.from(specDiffBuckets.values());
}
