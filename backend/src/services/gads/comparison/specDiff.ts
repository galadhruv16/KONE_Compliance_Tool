import {
  GadComparisonFinding,
  GadMs2Classification,
  GadPageExtractionResult,
  GadProjectExtractionData,
  GadProjectMapping,
  GadSpecParamEntry,
} from '../../../types/gad.js';
import { classifySpecKeyMs2 } from './ms2Classifier.js';
import { areSpecValuesEquivalent } from './specEquivalence.js';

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
  return (
    key.startsWith('en81_row_') ||
    key.startsWith('reaction_mr_') ||
    key.startsWith('reaction_pit_') ||
    key.startsWith('guide_rail_')
  );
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
      const hasItem4 = slSpecs.has('item_4_key_switch') || appSpecs.has('item_4_key_switch');
      const hasItem9 = slSpecs.has('item_9_handrail') || appSpecs.has('item_9_handrail');

      for (const [canonKey, slParam] of slSpecs.entries()) {
        if (hasItem4 && canonKey === 'fireman_switch') continue;
        if (hasItem9 && canonKey === 'handrail') continue;

        const appParam = appSpecs.get(canonKey);
        if (!appParam) {
          if (slHasTable && appHasTable && canonKey.startsWith('item_')) {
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

        if (!areSpecValuesEquivalent(canonKey, slParam, appParam)) {
          const cls = classifySpecKeyMs2(canonKey);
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
              rationale:
                cls === 'SUPPLY_LINE_IMPACT'
                  ? `${slParam.parameterName} changed from "${slParam.rawValue}" (SL) to "${appParam.rawValue}" (Approved), impacting factory specification.`
                  : `Specification difference detected on ${slParam.parameterName}; verify engineering impact.`,
            }
          );
        }
      }

      for (const [canonKey, appParam] of appSpecs.entries()) {
        if (slSpecs.has(canonKey)) continue;
        const isAddedTableRow = slHasTable && appHasTable && canonKey.startsWith('item_');
        const isAddedNote = slHasTable && appHasTable && canonKey === 'customer_table_note';
        const isAddedCopCutout =
          (slSpecs.has('cop_main_width_mm') || slSpecs.has('cop_ext_width_mm')) &&
          canonKey === 'cop_ext_display_width_mm';
        if (!isAddedTableRow && !isAddedNote && !isAddedCopCutout) continue;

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
    for (const liftId of hydratedElevators) {
      const inheritedFrom = inheritanceMap.get(liftId) ?? null;
      const slAllSpecs = collectSpecMapForLift(extraction.slPages, liftId, inheritedFrom);
      const appAllSpecs = collectSpecMapForLift(extraction.approvedPages, liftId, inheritedFrom);

      for (const [canonKey, slParam] of slAllSpecs.entries()) {
        if (!isRelocatableEntityKey(canonKey)) continue;
        if (comparedPairEntityKeys.has(`${liftId}|${canonKey}`)) continue;

        const appParam = appAllSpecs.get(canonKey);
        if (!appParam) continue;

        if (!areSpecValuesEquivalent(canonKey, slParam, appParam)) {
          const slPg = slPagesByNo.get(slParam.sourcePage);
          const appPg = appPagesByNo.get(appParam.sourcePage);
          const crossSheetCode =
            slPg?.sheetCode && appPg?.sheetCode && slPg.sheetCode !== appPg.sheetCode
              ? `${slPg.sheetCode} ↔ ${appPg.sheetCode}`
              : (appPg?.sheetCode ?? slPg?.sheetCode ?? null);
          const cls = classifySpecKeyMs2(canonKey);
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
        if (!areSpecValuesEquivalent(canonKey, slParam, appParam)) {
          const cls = classifySpecKeyMs2(canonKey);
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
