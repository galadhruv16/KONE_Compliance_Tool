import {
  GadElevatorMappingEntry,
  GadMappingSummary,
  GadPageDiscovery,
  GadProjectMapping,
  GadSheetCategory,
  GadSheetPairMapping,
  GadSubViewTag,
} from '../../types/gad.js';

const CATEGORY_DISPLAY: Record<GadSheetCategory, string> = {
  G_SHEET: 'General Drawing (G-Sheet)',
  I_SHEET: 'Installation Layout (I-Sheet)',
  LAYOUT_A_SHEET: 'Authority Approval (A-Sheet)',
  LAYOUT_B_SHEET: 'Builder Layout (B-Sheet)',
  FLOOR_CHART: 'Floor Chart Schedule',
  LANDING_DRAWING: 'Landing Drawing (L-Sheet)',
  CAR_INTERIOR_DRAWING: 'Car Interior Drawing (M-Sheet)',
  COP_DRAWING: 'COP Drawing (S-Sheet)',
  UNKNOWN_NEEDS_REVIEW: 'Unclassified Drawing Sheet',
};

function normalizeBaseSheetCode(sheetCode: string | null): string {
  if (!sheetCode) return '';
  return sheetCode.replace(/\s*\(Floor Chart\)\s*/i, '').trim().toUpperCase();
}

function shareOrEmptyLifts(a: string[], b: string[]): { compatible: boolean; overlap: string[] } {
  if (a.length === 0 || b.length === 0) {
    return { compatible: true, overlap: Array.from(new Set([...a, ...b])) };
  }
  const setB = new Set(b);
  const overlap = a.filter((id) => setB.has(id));
  return { compatible: overlap.length > 0, overlap };
}

function buildElevatorInventory(
  slSheets: GadPageDiscovery[],
  approvedSheets: GadPageDiscovery[]
): GadElevatorMappingEntry[] {
  const slSet = new Set<string>();
  const appSet = new Set<string>();
  const similarTargetMap = new Map<string, string>();
  const similarNotesMap = new Map<string, string>();

  for (const sheet of slSheets) {
    for (const lift of sheet.elevatorIds) slSet.add(lift);
    for (const rule of sheet.similarToRules) {
      if (rule.ruleType === 'SIMILAR_TO' && rule.primaryLiftId) {
        for (const covered of rule.coveredLiftIds) {
          if (covered !== rule.primaryLiftId) {
            similarTargetMap.set(covered, rule.primaryLiftId);
            similarNotesMap.set(covered, rule.rawText);
          }
        }
      }
    }
  }

  for (const sheet of approvedSheets) {
    for (const lift of sheet.elevatorIds) appSet.add(lift);
    for (const rule of sheet.similarToRules) {
      if (rule.ruleType === 'SIMILAR_TO' && rule.primaryLiftId) {
        for (const covered of rule.coveredLiftIds) {
          if (covered !== rule.primaryLiftId) {
            similarTargetMap.set(covered, rule.primaryLiftId);
            similarNotesMap.set(covered, rule.rawText);
          }
        }
      }
    }
  }

  const allLifts = Array.from(new Set([...slSet, ...appSet])).sort();
  return allLifts.map((elevatorId) => {
    const inSl = slSet.has(elevatorId);
    const inApproved = appSet.has(elevatorId);
    return {
      elevatorId,
      inSl,
      inApproved,
      status: inSl && inApproved ? 'MATCHED' : inSl ? 'SL_ONLY' : 'APPROVED_ONLY',
      similarToElevatorId: similarTargetMap.get(elevatorId) ?? null,
      notes: similarNotesMap.get(elevatorId) ?? '',
    };
  });
}

function buildPairLabel(sheet: GadPageDiscovery): string {
  const code = sheet.sheetCode?.trim();
  const baseCat = CATEGORY_DISPLAY[sheet.sheetCategory];
  return code ? `${code} — ${baseCat}` : baseCat;
}

function evaluateSubViewMatch(
  sl: GadPageDiscovery,
  app: GadPageDiscovery,
  hasStandaloneMrInSl: boolean,
  hasStandaloneMrInApp: boolean
): { compatible: boolean; bonusScore: number; sharedViews: GadSubViewTag[] } {
  const slViews = sl.subViews ?? [];
  const appViews = app.subViews ?? [];
  if (slViews.length === 0 || appViews.length === 0) {
    return { compatible: true, bonusScore: 0, sharedViews: [] };
  }

  const slSet = new Set<GadSubViewTag>(slViews);
  const appSet = new Set<GadSubViewTag>(appViews);
  const sharedViews = slViews.filter((v) => appSet.has(v));

  // Terrace Hook Plan must never falsely pair against Machine Room / Car-Shaft views
  if (slSet.has('HOOK_TERRACE_PLAN') !== appSet.has('HOOK_TERRACE_PLAN')) {
    return { compatible: false, bonusScore: 0, sharedViews };
  }

  // Dedicated Shaft Overview / Pressurization sheets should pair with each other
  const slShaftOverviewOnly = slSet.has('SHAFT_OVERVIEW') && !slSet.has('CAR_SHAFT_SECTION');
  const appShaftOverviewOnly = appSet.has('SHAFT_OVERVIEW') && !appSet.has('CAR_SHAFT_SECTION');
  if (slShaftOverviewOnly !== appShaftOverviewOnly) {
    return { compatible: false, bonusScore: 0, sharedViews };
  }

  // Standalone Machine Room layouts (I_SHEET) pair cleanly against each other when both packets have them,
  // avoiding cross-pairing SL I-7 (combined MR) onto Approved I-1/I-2 (Car & Shaft views).
  const isISheetPair = sl.sheetCategory === 'I_SHEET' && app.sheetCategory === 'I_SHEET';
  const slStandaloneMr =
    isISheetPair && slSet.has('MACHINE_ROOM_PLAN') && !slSet.has('CAR_SHAFT_SECTION');
  const appStandaloneMr =
    isISheetPair && appSet.has('MACHINE_ROOM_PLAN') && !appSet.has('CAR_SHAFT_SECTION');
  if (
    isISheetPair &&
    ((slStandaloneMr && !appSet.has('MACHINE_ROOM_PLAN')) ||
      (appStandaloneMr && !slSet.has('MACHINE_ROOM_PLAN')))
  ) {
    return { compatible: false, bonusScore: 0, sharedViews };
  }
  if (
    isISheetPair &&
    hasStandaloneMrInSl &&
    hasStandaloneMrInApp &&
    slStandaloneMr !== appStandaloneMr
  ) {
    return { compatible: false, bonusScore: 0, sharedViews };
  }

  // Builder sheets: Landing Opening elevations should not pair with Pit Forces / Guide Rail sheets
  const slLandingOnly = slSet.has('LANDING_OPENING_VIEW') && !slSet.has('BUILDER_PIT_FORCES');
  const appLandingOnly = appSet.has('LANDING_OPENING_VIEW') && !appSet.has('BUILDER_PIT_FORCES');
  if (slLandingOnly !== appLandingOnly) {
    return { compatible: false, bonusScore: 0, sharedViews };
  }

  let bonusScore = sharedViews.length * 40;
  if (slStandaloneMr && appStandaloneMr) {
    bonusScore += 65;
  }
  if (slShaftOverviewOnly && appShaftOverviewOnly) {
    bonusScore += 65;
  }

  return { compatible: true, bonusScore, sharedViews };
}

export function proposeProjectMapping(
  slSheets: GadPageDiscovery[],
  approvedSheets: GadPageDiscovery[]
): GadProjectMapping {
  const elevators = buildElevatorInventory(slSheets, approvedSheets);
  const sheetPairs: GadSheetPairMapping[] = [];
  const usedSl = new Set<number>();
  const usedApproved = new Set<number>();
  let pairSeq = 1;

  const hasStandaloneMrInSl = slSheets.some((s) => {
    const views = s.subViews ?? [];
    return views.includes('MACHINE_ROOM_PLAN') && !views.includes('CAR_SHAFT_SECTION');
  });
  const hasStandaloneMrInApp = approvedSheets.some((s) => {
    const views = s.subViews ?? [];
    return views.includes('MACHINE_ROOM_PLAN') && !views.includes('CAR_SHAFT_SECTION');
  });

  // 1. Group & pair combined vs split Floor Charts per overlapping elevator cluster
  const slFloorCharts = slSheets.filter((s) => s.sheetCategory === 'FLOOR_CHART');
  const appFloorCharts = approvedSheets.filter((s) => s.sheetCategory === 'FLOOR_CHART');

  if (slFloorCharts.length > 0 && appFloorCharts.length > 0) {
    // Cluster by overlapping elevator IDs so disjoint tower groups stay separate
    for (const slFc of slFloorCharts) {
      if (usedSl.has(slFc.pageNumber)) continue;

      const matchedApps = appFloorCharts.filter(
        (appFc) =>
          !usedApproved.has(appFc.pageNumber) &&
          shareOrEmptyLifts(slFc.elevatorIds, appFc.elevatorIds).compatible
      );

      if (matchedApps.length > 0) {
        const coveredSet = new Set<string>(slFc.elevatorIds);
        for (const a of matchedApps) {
          for (const lift of a.elevatorIds) coveredSet.add(lift);
        }

        // Also pull in additional SL split floor charts covering the same cluster if 1 combined Approved chart exists
        const matchingSls = [slFc];
        for (const otherSl of slFloorCharts) {
          if (otherSl.pageNumber === slFc.pageNumber || usedSl.has(otherSl.pageNumber)) continue;
          const overlapsApp = matchedApps.some(
            (a) => shareOrEmptyLifts(otherSl.elevatorIds, a.elevatorIds).compatible
          );
          if (overlapsApp) {
            matchingSls.push(otherSl);
            for (const lift of otherSl.elevatorIds) coveredSet.add(lift);
          }
        }

        for (const s of matchingSls) usedSl.add(s.pageNumber);
        for (const a of matchedApps) usedApproved.add(a.pageNumber);

        const slNums = matchingSls.map((s) => s.pageNumber).sort((a, b) => a - b);
        const appNums = matchedApps.map((a) => a.pageNumber).sort((a, b) => a - b);
        const isSplitCombined = slNums.length !== appNums.length;

        sheetPairs.push({
          pairId: `pair-${pairSeq++}`,
          pairKind: 'FLOOR_CHART_LINK',
          sheetCategory: 'FLOOR_CHART',
          label: `Floor Charts${coveredSet.size > 0 ? ` (${Array.from(coveredSet).sort().join(', ')})` : ''}`,
          slPageNumbers: slNums,
          approvedPageNumbers: appNums,
          coveredElevators: Array.from(coveredSet).sort(),
          resolutionStatus: 'PROPOSED',
          notes: isSplitCombined
            ? `Linked combined vs. split Floor Charts (${slNums.length} SL sheet(s) ↔ ${appNums.length} Approved sheet(s)).`
            : 'Matched Floor Chart schedule sheets.',
        });
      }
    }
  }

  // 2. Pair remaining sheets by category, sub-views, sheet code, lift overlap, and "Similar To" collapse coverage
  const remainingSl = slSheets.filter((s) => !usedSl.has(s.pageNumber));

  // Score candidate matches deterministically
  interface CandidateMatch {
    sl: GadPageDiscovery;
    app: GadPageDiscovery;
    score: number;
    hasSimilarRule: boolean;
  }

  const candidates: CandidateMatch[] = [];
  for (const sl of remainingSl) {
    for (const app of approvedSheets) {
      if (usedApproved.has(app.pageNumber)) continue;
      if (sl.sheetCategory !== app.sheetCategory) continue;

      const subViewCheck = evaluateSubViewMatch(
        sl,
        app,
        hasStandaloneMrInSl,
        hasStandaloneMrInApp
      );
      if (!subViewCheck.compatible) {
        continue;
      }

      const liftCheck = shareOrEmptyLifts(sl.elevatorIds, app.elevatorIds);
      const appRuleLifts = app.similarToRules.flatMap((r) => r.coveredLiftIds);
      const slRuleLifts = sl.similarToRules.flatMap((r) => r.coveredLiftIds);
      const hasSimilarCoverage =
        (appRuleLifts.length > 0 && shareOrEmptyLifts(sl.elevatorIds, appRuleLifts).compatible) ||
        (slRuleLifts.length > 0 && shareOrEmptyLifts(slRuleLifts, app.elevatorIds).compatible);

      if (!liftCheck.compatible && !hasSimilarCoverage) {
        continue;
      }

      let score = 50 + subViewCheck.bonusScore; // same sheetCategory + subView affinity
      if (
        sl.drawingNumber &&
        app.drawingNumber &&
        sl.drawingNumber.trim().toUpperCase() === app.drawingNumber.trim().toUpperCase()
      ) {
        score += 80;
      }
      const slCode = normalizeBaseSheetCode(sl.sheetCode);
      const appCode = normalizeBaseSheetCode(app.sheetCode);
      if (slCode && appCode && slCode === appCode) {
        score += 100;
      } else if (slCode && appCode) {
        // Same category, different suffix (e.g. shifted B-2 vs B-3 or I-1 vs I-2)
        score += 10;
      }
      score += liftCheck.overlap.length * 20;
      const hasActionableSimilarRule =
        app.similarToRules.some((r) => r.coveredLiftIds.length > 0) ||
        sl.similarToRules.some((r) => r.coveredLiftIds.length > 0);
      if (hasActionableSimilarRule) {
        score += 15;
      }

      candidates.push({
        sl,
        app,
        score,
        hasSimilarRule: hasActionableSimilarRule,
      });
    }
  }

  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.sl.pageNumber !== b.sl.pageNumber) return a.sl.pageNumber - b.sl.pageNumber;
    return a.app.pageNumber - b.app.pageNumber;
  });

  // First assign clean 1-to-1 exact/best matches
  for (const cand of candidates) {
    if (usedSl.has(cand.sl.pageNumber) || usedApproved.has(cand.app.pageNumber)) {
      continue;
    }
    usedSl.add(cand.sl.pageNumber);
    usedApproved.add(cand.app.pageNumber);

    const covered = Array.from(
      new Set([
        ...cand.sl.elevatorIds,
        ...cand.app.elevatorIds,
        ...cand.app.similarToRules.flatMap((r) => r.coveredLiftIds),
      ])
    ).sort();

    const similarText = [...cand.app.similarToRules, ...cand.sl.similarToRules]
      .map((r) => r.rawText)
      .join('; ');

    sheetPairs.push({
      pairId: `pair-${pairSeq++}`,
      pairKind: cand.hasSimilarRule ? 'SIMILAR_TO_LINK' : 'EXACT_MATCH',
      sheetCategory: cand.sl.sheetCategory,
      label: buildPairLabel(cand.sl),
      slPageNumbers: [cand.sl.pageNumber],
      approvedPageNumbers: [cand.app.pageNumber],
      coveredElevators: covered,
      resolutionStatus: 'PROPOSED',
      notes: similarText
        ? `Collapsed / Similar-To rule detected: ${similarText}`
        : `Matched by sheet type and ${covered.length > 0 ? `elevator IDs (${covered.join(', ')})` : 'sheet code'}.`,
    });
  }

  // 3A. Handle N-to-1 collapsed/split SL sheets (e.g. SL G-1 + G-2 -> Approved G-1; SL I-1,2,5,6 -> Approved I-1)
  for (const sl of slSheets) {
    if (usedSl.has(sl.pageNumber)) continue;

    const existingSimPair = sheetPairs.find((pair) => {
      if (pair.sheetCategory !== sl.sheetCategory) return false;
      return pair.approvedPageNumbers.some((appPg) => {
        const appSheet = approvedSheets.find((a) => a.pageNumber === appPg);
        if (!appSheet) return false;
        const subViewCheck = evaluateSubViewMatch(
          sl,
          appSheet,
          hasStandaloneMrInSl,
          hasStandaloneMrInApp
        );
        if (!subViewCheck.compatible) return false;
        const appCovered = new Set([
          ...appSheet.elevatorIds,
          ...appSheet.similarToRules.flatMap((r) => r.coveredLiftIds),
        ]);
        const isSplitG =
          sl.sheetCategory === 'G_SHEET' &&
          shareOrEmptyLifts(sl.contractElevatorIds ?? sl.elevatorIds, appSheet.contractElevatorIds ?? appSheet.elevatorIds)
            .compatible;
        return (
          sl.elevatorIds.some((id) => appCovered.has(id)) || isSplitG
        );
      });
    });

    if (existingSimPair) {
      usedSl.add(sl.pageNumber);
      existingSimPair.slPageNumbers = Array.from(
        new Set([...existingSimPair.slPageNumbers, sl.pageNumber])
      ).sort((a, b) => a - b);
      if (existingSimPair.sheetCategory !== 'G_SHEET') {
        existingSimPair.pairKind = 'SIMILAR_TO_LINK';
      }
      existingSimPair.coveredElevators = Array.from(
        new Set([...existingSimPair.coveredElevators, ...sl.elevatorIds])
      ).sort();
      existingSimPair.notes = `${existingSimPair.notes} Mapped multiple SL sheets (${existingSimPair.slPageNumbers.join(', ')}) to shared Approved view.`;
    }
  }

  // 3B. Handle 1-to-N Approved sub-view sheets sharing one SL counterpart (e.g. Approved p4 + p6 MR -> SL I-7)
  // and co-hosted multi-role sheets (e.g. Approved B-9 Floor 52 openings -> SL B-9 which also hosts Floor Charts)
  for (const app of approvedSheets) {
    if (usedApproved.has(app.pageNumber)) continue;

    // Co-hosted Landing Opening elevation inside a paired FLOOR_CHART page (e.g. Approved B-9 <-> SL B-9)
    const appHasLanding = (app.subViews ?? []).includes('LANDING_OPENING_VIEW');
    if (app.sheetCategory === 'LAYOUT_B_SHEET' && appHasLanding) {
      const appCode = normalizeBaseSheetCode(app.sheetCode);
      const coHostedSl = slSheets.find((sl) => {
        if (!(sl.subViews ?? []).includes('LANDING_OPENING_VIEW')) return false;
        const slCode = normalizeBaseSheetCode(sl.sheetCode);
        if (appCode && slCode && appCode === slCode) return true;
        return (
          sl.sheetCategory === 'FLOOR_CHART' &&
          shareOrEmptyLifts(sl.elevatorIds, app.elevatorIds).compatible
        );
      });
      if (coHostedSl) {
        usedApproved.add(app.pageNumber);
        const covered = Array.from(new Set([...coHostedSl.elevatorIds, ...app.elevatorIds])).sort();
        sheetPairs.push({
          pairId: `pair-${pairSeq++}`,
          pairKind: 'EXACT_MATCH',
          sheetCategory: 'LAYOUT_B_SHEET',
          label: buildPairLabel(app),
          slPageNumbers: [coHostedSl.pageNumber],
          approvedPageNumbers: [app.pageNumber],
          coveredElevators: covered,
          resolutionStatus: 'PROPOSED',
          notes: `Matched Approved ${app.sheetCode ?? `p${app.pageNumber}`} Landing Opening view against co-hosted view on SL p${coHostedSl.pageNumber} (${coHostedSl.sheetCode ?? 'B-Sheet'}).`,
        });
        continue;
      }
    }

    const existingOneToMany =
      app.sheetCategory === 'I_SHEET'
        ? sheetPairs.find((pair) => {
            if (pair.sheetCategory !== app.sheetCategory) return false;
            return pair.slPageNumbers.some((slPg) => {
              const slSheet = slSheets.find((s) => s.pageNumber === slPg);
              if (!slSheet) return false;
              const subViewCheck = evaluateSubViewMatch(
                slSheet,
                app,
                hasStandaloneMrInSl,
                hasStandaloneMrInApp
              );
              if (!subViewCheck.compatible || subViewCheck.sharedViews.length === 0) return false;
              return shareOrEmptyLifts(slSheet.elevatorIds, app.elevatorIds).compatible;
            });
          })
        : undefined;

    if (existingOneToMany) {
      usedApproved.add(app.pageNumber);
      existingOneToMany.approvedPageNumbers = Array.from(
        new Set([...existingOneToMany.approvedPageNumbers, app.pageNumber])
      ).sort((a, b) => a - b);
      existingOneToMany.coveredElevators = Array.from(
        new Set([...existingOneToMany.coveredElevators, ...app.elevatorIds])
      ).sort();
      existingOneToMany.notes = `${existingOneToMany.notes} Also linked Approved p${app.pageNumber} (${existingOneToMany.approvedPageNumbers.join(', ')}).`;
    }
  }

  // 4. Surface remaining unmatched SL sheets loudly (`FLAGGED_MISSING` per DEC-011)
  for (const sl of slSheets) {
    if (usedSl.has(sl.pageNumber)) continue;
    sheetPairs.push({
      pairId: `pair-${pairSeq++}`,
      pairKind: 'UNMATCHED_SL_SHEET',
      sheetCategory: sl.sheetCategory,
      label: buildPairLabel(sl),
      slPageNumbers: [sl.pageNumber],
      approvedPageNumbers: [],
      coveredElevators: [...sl.elevatorIds].sort(),
      resolutionStatus: 'FLAGGED_MISSING',
      notes:
        'Supply-Line sheet has no matching Customer-Approved page. Assign a target Approved page or mark intentionally omitted before comparison.',
    });
  }

  // 5. Surface remaining extra Customer-Approved sheets clearly
  for (const app of approvedSheets) {
    if (usedApproved.has(app.pageNumber)) continue;
    sheetPairs.push({
      pairId: `pair-${pairSeq++}`,
      pairKind: 'UNMATCHED_APPROVED_SHEET',
      sheetCategory: app.sheetCategory,
      label: buildPairLabel(app),
      slPageNumbers: [],
      approvedPageNumbers: [app.pageNumber],
      coveredElevators: [...app.elevatorIds].sort(),
      resolutionStatus: 'PROPOSED',
      notes:
        'Extra Customer-Approved sheet with no matching Supply-Line page. Link to an SL page or leave unlinked for standalone review.',
    });
  }

  return {
    version: 1,
    locked: false,
    generatedAt: new Date().toISOString(),
    lockedAt: null,
    elevators,
    sheetPairs,
  };
}

export function computeMappingSummary(
  mapping: GadProjectMapping,
  updatedAt: string
): GadMappingSummary {
  let pairedCount = 0;
  let unmatchedSlCount = 0;
  let unmatchedApprovedCount = 0;
  let floorChartLinkCount = 0;
  let similarToLinkCount = 0;

  for (const pair of mapping.sheetPairs) {
    if (pair.pairKind === 'UNMATCHED_SL_SHEET') {
      if (pair.resolutionStatus !== 'INTENTIONALLY_OMITTED') {
        unmatchedSlCount += 1;
      }
    } else if (pair.pairKind === 'UNMATCHED_APPROVED_SHEET') {
      if (pair.resolutionStatus !== 'INTENTIONALLY_OMITTED') {
        unmatchedApprovedCount += 1;
      }
    } else {
      pairedCount += 1;
    }

    if (pair.pairKind === 'FLOOR_CHART_LINK') {
      floorChartLinkCount += 1;
    } else if (pair.pairKind === 'SIMILAR_TO_LINK') {
      similarToLinkCount += 1;
    }
  }

  const matchedElevators = mapping.elevators.filter((e) => e.status === 'MATCHED').length;

  return {
    locked: mapping.locked,
    totalElevators: mapping.elevators.length,
    matchedElevators,
    totalSheetPairs: mapping.sheetPairs.length,
    pairedCount,
    unmatchedSlCount,
    unmatchedApprovedCount,
    floorChartLinkCount,
    similarToLinkCount,
    updatedAt,
  };
}
