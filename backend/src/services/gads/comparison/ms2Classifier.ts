import {
  GadComparisonFinding,
  GadFindingCounts,
  GadMs2Classification,
  GadMs2Verdict,
} from '../../../types/gad.js';
import { getRulePack } from '../rulePack.js';

const rulePack = getRulePack();

export const SUPPLY_LINE_IMPACT_KEYS = rulePack.supplyLineImpactKeySet;

export const LOCAL_CONSTRUCTION_ONLY_KEYS = rulePack.localConstructionOnlyKeySet;

export const BOM_IMPACT_REGEX = rulePack.bomImpactRegex;

export const LOCAL_POSITION_ONLY_REGEX = rulePack.localPositionOnlyRegex;

export const CROSS_SHEET_POINTER_REGEX = rulePack.crossSheetPointerRegex;

export function classifySpecKeyMs2(canonicalKey: string | null): GadMs2Classification {
  if (
    canonicalKey &&
    (SUPPLY_LINE_IMPACT_KEYS.has(canonicalKey) || canonicalKey.startsWith('item_'))
  ) {
    return 'SUPPLY_LINE_IMPACT';
  }
  if (canonicalKey && LOCAL_CONSTRUCTION_ONLY_KEYS.has(canonicalKey)) {
    return 'LOCAL_CONSTRUCTION_ONLY';
  }
  return 'REQUIRES_ENGINEERING_REVIEW';
}

export function classifyMarkupTextMs2(text: string): GadMs2Classification {
  const cleaned = text.trim();
  if (!cleaned || cleaned.length < 3 || CROSS_SHEET_POINTER_REGEX.test(cleaned)) {
    return 'REQUIRES_ENGINEERING_REVIEW';
  }
  if (BOM_IMPACT_REGEX.test(cleaned)) {
    return 'SUPPLY_LINE_IMPACT';
  }
  if (LOCAL_POSITION_ONLY_REGEX.test(cleaned)) {
    return 'LOCAL_CONSTRUCTION_ONLY';
  }
  return 'REQUIRES_ENGINEERING_REVIEW';
}

export function computeVerdictFromFindings(findings: GadComparisonFinding[]): {
  findingCounts: GadFindingCounts;
  ms2Verdict: GadMs2Verdict;
} {
  let supplyLineImpact = 0;
  let localConstructionOnly = 0;
  let requiresReview = 0;

  for (const f of findings) {
    const eff = f.signOff ? f.signOff.effectiveClassification : f.classification;
    if (eff === 'SUPPLY_LINE_IMPACT') supplyLineImpact += 1;
    else if (eff === 'LOCAL_CONSTRUCTION_ONLY') localConstructionOnly += 1;
    else requiresReview += 1;
  }

  let ms2Verdict: GadMs2Verdict = 'CLEAR_WITH_LOCAL_NOTES';
  if (supplyLineImpact > 0) {
    ms2Verdict = 'BLOCKED';
  } else if (requiresReview > 0) {
    ms2Verdict = 'REQUIRES_REVIEW';
  }

  return {
    findingCounts: {
      supplyLineImpact,
      localConstructionOnly,
      requiresReview,
    },
    ms2Verdict,
  };
}
