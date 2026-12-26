import {
  GadConfirmedElevatorEntry,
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

const CONTENT_VIEW_WEIGHTS: Partial<Record<GadSubViewTag, number>> = {
  TECH_SPEC_TABLE: 65,
  FLOOR_CHART_SCHEDULE: 65,
  AUTHORITY_CLEARANCE_TABLE: 60,
  CAR_SHAFT_PLAN: 58,
  BUILDER_PIT_FORCES: 58,
  BUILDER_GUIDE_RAILS: 58,
  LIFT_SECTION_VIEW: 55,
  MACHINE_ROOM_PLAN: 55,
  CAR_INTERIOR_ITEMS: 55,
  COP_PANEL_VIEW: 55,
  CAR_SHAFT_SECTION: 45,
  LANDING_OPENING_VIEW: 40,
};

const CONTENT_VIEW_CATEGORY_AFFINITY: Partial<Record<GadSubViewTag, GadSheetCategory>> = {
  TECH_SPEC_TABLE: 'G_SHEET',
  FLOOR_CHART_SCHEDULE: 'FLOOR_CHART',
  AUTHORITY_CLEARANCE_TABLE: 'LAYOUT_A_SHEET',
  CAR_SHAFT_PLAN: 'I_SHEET',
  LIFT_SECTION_VIEW: 'I_SHEET',
  CAR_SHAFT_SECTION: 'I_SHEET',
  MACHINE_ROOM_PLAN: 'I_SHEET',
  BUILDER_PIT_FORCES: 'LAYOUT_B_SHEET',
  BUILDER_GUIDE_RAILS: 'LAYOUT_B_SHEET',
  LANDING_OPENING_VIEW: 'LANDING_DRAWING',
  CAR_INTERIOR_ITEMS: 'CAR_INTERIOR_DRAWING',
  COP_PANEL_VIEW: 'COP_DRAWING',
};

const LANDING_VIEW_ELIGIBLE_CATEGORIES = new Set<GadSheetCategory>([
  'LAYOUT_B_SHEET',
  'LANDING_DRAWING',
  'FLOOR_CHART',
  'UNKNOWN_NEEDS_REVIEW',
]);

function normalizeBaseSheetCode(sheetCode: string | null): string {
  if (!sheetCode) return '';
  return sheetCode.replace(/\s*\(Floor Chart\)\s*/i, '').trim().toUpperCase();
}

function shareOrEmptyLifts(a: string[], b: string[]): { compatible: boolean; overlap: string[] } {
  if (a.length === 0 || b.length === 0) {
    // Never award fake overlap bonuses when one side has no detected elevator IDs.
    return { compatible: true, overlap: [] };
  }
  const setB = new Set(b);
  const overlap = a.filter((id) => setB.has(id));
  return { compatible: overlap.length > 0, overlap };
}

function normalizeTowerTag(tag: string): string {
  return tag.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '');
}

function evaluateTowerCompatibility(
  sl: GadPageDiscovery,
  app: GadPageDiscovery
): { compatible: boolean; bonus: number } {
  const slTags = (sl.towerOrGroupTags ?? []).map(normalizeTowerTag).filter(Boolean);
  const appTags = (app.towerOrGroupTags ?? []).map(normalizeTowerTag).filter(Boolean);
  if (slTags.length === 0 || appTags.length === 0) {
    return { compatible: true, bonus: 0 };
  }
  const appSet = new Set(appTags);
  const hasOverlap = slTags.some((t) => appSet.has(t));
  return hasOverlap ? { compatible: true, bonus: 40 } : { compatible: false, bonus: -200 };
}

function buildSimilarTargetMap(
  slSheets: GadPageDiscovery[],
  approvedSheets: GadPageDiscovery[]
): Map<string, string> {
  const map = new Map<string, string>();
  for (const sheet of [...slSheets, ...approvedSheets]) {
    for (const rule of sheet.similarToRules) {
      if (rule.primaryLiftId) {
        for (const covered of rule.coveredLiftIds) {
          if (covered !== rule.primaryLiftId && !map.has(covered)) {
            map.set(covered, rule.primaryLiftId);
          }
        }
      }
    }
  }
  return map;
}

function resolveSimilarRoot(liftId: string, similarTargetMap: Map<string, string>): string {
  const visited = new Set<string>([liftId]);
  let current = similarTargetMap.get(liftId);
  while (current && !visited.has(current)) {
    visited.add(current);
    const next = similarTargetMap.get(current);
    if (!next) return current;
    current = next;
  }
  return current ?? liftId;
}

function evaluateLiftCompatibility(
  sl: GadPageDiscovery,
  app: GadPageDiscovery,
  similarTargetMap: Map<string, string>
): { compatible: boolean; overlap: string[]; bridgedBySimilar: boolean } {
  const direct = shareOrEmptyLifts(sl.elevatorIds, app.elevatorIds);
  if (direct.compatible) {
    return { compatible: true, overlap: direct.overlap, bridgedBySimilar: false };
  }

  const appRuleLifts = app.similarToRules.flatMap((r) => r.coveredLiftIds);
  const slRuleLifts = sl.similarToRules.flatMap((r) => r.coveredLiftIds);
  if (
    (appRuleLifts.length > 0 && shareOrEmptyLifts(sl.elevatorIds, appRuleLifts).compatible) ||
    (slRuleLifts.length > 0 && shareOrEmptyLifts(slRuleLifts, app.elevatorIds).compatible)
  ) {
    return { compatible: true, overlap: [], bridgedBySimilar: true };
  }

  const slRoots = new Set(sl.elevatorIds.map((id) => resolveSimilarRoot(id, similarTargetMap)));
  const sharedRoots = app.elevatorIds
    .map((id) => resolveSimilarRoot(id, similarTargetMap))
    .filter((root) => slRoots.has(root));
  if (sharedRoots.length > 0) {
    return { compatible: true, overlap: Array.from(new Set(sharedRoots)), bridgedBySimilar: true };
  }

  return { compatible: false, overlap: [], bridgedBySimilar: false };
}

function getTier2ContentViews(sheet: GadPageDiscovery): GadSubViewTag[] {
  const views = sheet.subViews ?? [];
  return views.filter((view) => {
    if (CONTENT_VIEW_WEIGHTS[view] === undefined) return false;
    // LANDING_OPENING_VIEW frequently appears as incidental text on G/I/A/M/S sheets
    if (
      view === 'LANDING_OPENING_VIEW' &&
      !LANDING_VIEW_ELIGIBLE_CATEGORIES.has(sheet.sheetCategory)
    ) {
      return false;
    }
    return true;
  });
}

function getEffectiveSheetLifts(sheet: GadPageDiscovery): string[] {
  return Array.from(
    new Set([...sheet.elevatorIds, ...sheet.similarToRules.flatMap((r) => r.coveredLiftIds)])
  );
}

function appendBoundedNote(existing: string, addition: string): string {
  const combined = existing ? `${existing} ${addition}` : addition;
  return combined.length <= 580 ? combined : `${combined.slice(0, 577)}...`;
}

function truncateLabel(label: string): string {
  return label.length <= 160 ? label : `${label.slice(0, 157)}...`;
}

function truncateElevatorNote(note: string): string {
  return note.length <= 380 ? note : `${note.slice(0, 377)}...`;
}

function buildElevatorInventory(
  slSheets: GadPageDiscovery[],
  approvedSheets: GadPageDiscovery[],
  confirmedRoster?: GadConfirmedElevatorEntry[]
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

  if (confirmedRoster && confirmedRoster.length > 0) {
    return confirmedRoster.map((entry) => {
      const elevatorId = entry.canonicalId;
      const inSl = slSet.has(elevatorId) || entry.inSlGSheet;
      const inApproved = appSet.has(elevatorId) || entry.inApprovedGSheet;
      const baseNote = similarNotesMap.get(elevatorId) ?? '';
      const notes = truncateElevatorNote(
        !inSl && !inApproved
          ? [
              baseNote,
              'Confirmed elevator not detected on Supply-Line or Customer-Approved sheets; assign sheets manually or verify PDFs.',
            ]
              .filter(Boolean)
              .join(' ')
          : baseNote
      );
      return {
        elevatorId,
        inSl,
        inApproved,
        status: inSl && inApproved ? 'MATCHED' : inSl ? 'SL_ONLY' : 'APPROVED_ONLY',
        similarToElevatorId: similarTargetMap.get(elevatorId) ?? null,
        notes,
      };
    });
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
      notes: truncateElevatorNote(similarNotesMap.get(elevatorId) ?? ''),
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

  // Split I-Sheet plans vs vertical section views when each sheet carries a distinct sub-view
  if (isISheetPair) {
    const slPlanOnly = slSet.has('CAR_SHAFT_PLAN') && !slSet.has('LIFT_SECTION_VIEW');
    const slSectionOnly = slSet.has('LIFT_SECTION_VIEW') && !slSet.has('CAR_SHAFT_PLAN');
    const appPlanOnly = appSet.has('CAR_SHAFT_PLAN') && !appSet.has('LIFT_SECTION_VIEW');
    const appSectionOnly = appSet.has('LIFT_SECTION_VIEW') && !appSet.has('CAR_SHAFT_PLAN');
    if ((slPlanOnly && appSectionOnly) || (slSectionOnly && appPlanOnly)) {
      return { compatible: false, bonusScore: 0, sharedViews };
    }
  }

  // Builder sheets: Landing Opening elevations should not pair with Pit Forces / Guide Rail sheets,
  // and dedicated Guide Rail / Bracket sheets should not pair with Pit Forces / Lifting Hook sheets.
  const isBSheetPair = sl.sheetCategory === 'LAYOUT_B_SHEET' && app.sheetCategory === 'LAYOUT_B_SHEET';
  if (isBSheetPair) {
    const slLandingOnly = slSet.has('LANDING_OPENING_VIEW') && !slSet.has('BUILDER_PIT_FORCES');
    const appLandingOnly = appSet.has('LANDING_OPENING_VIEW') && !appSet.has('BUILDER_PIT_FORCES');
    if (slLandingOnly !== appLandingOnly) {
      return { compatible: false, bonusScore: 0, sharedViews };
    }

    const slGuideOnly =
      slSet.has('BUILDER_GUIDE_RAILS') &&
      !slSet.has('BUILDER_PIT_FORCES') &&
      !slSet.has('REACTION_LOADS_PIT');
    const appGuideOnly =
      appSet.has('BUILDER_GUIDE_RAILS') &&
      !appSet.has('BUILDER_PIT_FORCES') &&
      !appSet.has('REACTION_LOADS_PIT');
    const slPitOnly =
      (slSet.has('BUILDER_PIT_FORCES') || slSet.has('REACTION_LOADS_PIT')) &&
      !slSet.has('BUILDER_GUIDE_RAILS');
    const appPitOnly =
      (appSet.has('BUILDER_PIT_FORCES') || appSet.has('REACTION_LOADS_PIT')) &&
      !appSet.has('BUILDER_GUIDE_RAILS');
    if ((slGuideOnly && appPitOnly) || (slPitOnly && appGuideOnly)) {
      return { compatible: false, bonusScore: 0, sharedViews };
    }
  }

  let bonusScore = sharedViews.length * 40;
  if (slStandaloneMr && appStandaloneMr) {
    bonusScore += 65;
  }
  if (slShaftOverviewOnly && appShaftOverviewOnly) {
    bonusScore += 65;
  }
  if (isISheetPair && ((slSet.has('CAR_SHAFT_PLAN') && appSet.has('CAR_SHAFT_PLAN')) || (slSet.has('LIFT_SECTION_VIEW') && appSet.has('LIFT_SECTION_VIEW')))) {
    bonusScore += 65;
  }
  if (isBSheetPair && ((slSet.has('BUILDER_GUIDE_RAILS') && appSet.has('BUILDER_GUIDE_RAILS')) || (slSet.has('BUILDER_PIT_FORCES') && appSet.has('BUILDER_PIT_FORCES')))) {
    bonusScore += 65;
  }

  return { compatible: true, bonusScore, sharedViews };
}

function evaluateTier2ViewMatch(
  sl: GadPageDiscovery,
  app: GadPageDiscovery,
  hasStandaloneMrInSl: boolean,
  hasStandaloneMrInApp: boolean
): { compatible: boolean; score: number; sharedViews: GadSubViewTag[] } {
  const slViews = getTier2ContentViews(sl);
  const appViews = getTier2ContentViews(app);
  if (slViews.length === 0 || appViews.length === 0) {
    return { compatible: false, score: 0, sharedViews: [] };
  }

  const slAllSet = new Set<GadSubViewTag>(sl.subViews ?? []);
  const appAllSet = new Set<GadSubViewTag>(app.subViews ?? []);
  const sharedViews = slViews.filter((v) => appViews.includes(v));
  if (sharedViews.length === 0) {
    return { compatible: false, score: 0, sharedViews };
  }

  // Reject incompatible view mixes (DEC-011)
  if (slAllSet.has('HOOK_TERRACE_PLAN') !== appAllSet.has('HOOK_TERRACE_PLAN')) {
    return { compatible: false, score: 0, sharedViews: [] };
  }

  const slShaftOverviewOnly =
    slAllSet.has('SHAFT_OVERVIEW') && !slAllSet.has('CAR_SHAFT_SECTION');
  const appShaftOverviewOnly =
    appAllSet.has('SHAFT_OVERVIEW') && !appAllSet.has('CAR_SHAFT_SECTION');
  if (slShaftOverviewOnly !== appShaftOverviewOnly) {
    return { compatible: false, score: 0, sharedViews: [] };
  }

  const slStandaloneMr =
    slAllSet.has('MACHINE_ROOM_PLAN') && !slAllSet.has('CAR_SHAFT_SECTION');
  const appStandaloneMr =
    appAllSet.has('MACHINE_ROOM_PLAN') && !appAllSet.has('CAR_SHAFT_SECTION');
  if (hasStandaloneMrInSl && hasStandaloneMrInApp && slStandaloneMr !== appStandaloneMr) {
    return { compatible: false, score: 0, sharedViews: [] };
  }

  const slPlanOnly = slAllSet.has('CAR_SHAFT_PLAN') && !slAllSet.has('LIFT_SECTION_VIEW');
  const slSectionOnly = slAllSet.has('LIFT_SECTION_VIEW') && !slAllSet.has('CAR_SHAFT_PLAN');
  const appPlanOnly = appAllSet.has('CAR_SHAFT_PLAN') && !appAllSet.has('LIFT_SECTION_VIEW');
  const appSectionOnly = appAllSet.has('LIFT_SECTION_VIEW') && !appAllSet.has('CAR_SHAFT_PLAN');
  if ((slPlanOnly && appSectionOnly) || (slSectionOnly && appPlanOnly)) {
    return { compatible: false, score: 0, sharedViews: [] };
  }

  const viewWeightSum = sharedViews.reduce(
    (sum, view) => sum + (CONTENT_VIEW_WEIGHTS[view] ?? 40),
    0
  );
  return { compatible: true, score: viewWeightSum, sharedViews };
}

function resolveTier2PairCategory(
  sl: GadPageDiscovery,
  app: GadPageDiscovery,
  sharedViews: GadSubViewTag[]
): GadSheetCategory {
  let topView = sharedViews[0];
  let topWeight = -1;
  for (const view of sharedViews) {
    const w = CONTENT_VIEW_WEIGHTS[view] ?? 0;
    if (w > topWeight) {
      topWeight = w;
      topView = view;
    }
  }
  const affinityCat = topView ? CONTENT_VIEW_CATEGORY_AFFINITY[topView] : undefined;
  if (affinityCat && (sl.sheetCategory === affinityCat || app.sheetCategory === affinityCat)) {
    return affinityCat;
  }
  if (
    topView === 'LANDING_OPENING_VIEW' &&
    (sl.sheetCategory === 'LAYOUT_B_SHEET' || app.sheetCategory === 'LAYOUT_B_SHEET')
  ) {
    return 'LAYOUT_B_SHEET';
  }
  if (affinityCat && affinityCat !== 'UNKNOWN_NEEDS_REVIEW') {
    return affinityCat;
  }
  if (sl.sheetCategory !== 'UNKNOWN_NEEDS_REVIEW') return sl.sheetCategory;
  if (app.sheetCategory !== 'UNKNOWN_NEEDS_REVIEW') return app.sheetCategory;
  return 'UNKNOWN_NEEDS_REVIEW';
}

function buildTier2PairLabel(
  sl: GadPageDiscovery,
  app: GadPageDiscovery,
  category: GadSheetCategory,
  coveredElevators: string[]
): string {
  if (category === 'FLOOR_CHART') {
    return truncateLabel(
      `Floor Charts${coveredElevators.length > 0 ? ` (${coveredElevators.join(', ')})` : ''}`
    );
  }
  if (sl.sheetCategory === category) return truncateLabel(buildPairLabel(sl));
  if (app.sheetCategory === category) return truncateLabel(buildPairLabel(app));
  return truncateLabel(CATEGORY_DISPLAY[category]);
}

function runTier2CrossCategoryMapping(params: {
  slSheets: GadPageDiscovery[];
  approvedSheets: GadPageDiscovery[];
  sheetPairs: GadSheetPairMapping[];
  usedSl: Set<number>;
  usedApproved: Set<number>;
  hasStandaloneMrInSl: boolean;
  hasStandaloneMrInApp: boolean;
  similarTargetMap: Map<string, string>;
  nextPairId: () => string;
}): void {
  const {
    slSheets,
    approvedSheets,
    sheetPairs,
    usedSl,
    usedApproved,
    hasStandaloneMrInSl,
    hasStandaloneMrInApp,
    similarTargetMap,
    nextPairId,
  } = params;

  const slByPage = new Map(slSheets.map((s) => [s.pageNumber, s]));
  const appByPage = new Map(approvedSheets.map((a) => [a.pageNumber, a]));

  // Tier 2A: Cross-category 1-to-1 view-overlap pairing for remaining unused SL & Approved sheets
  interface Tier2Candidate {
    sl: GadPageDiscovery;
    app: GadPageDiscovery;
    score: number;
    sharedViews: GadSubViewTag[];
  }

  const tier2Candidates: Tier2Candidate[] = [];
  for (const sl of slSheets) {
    if (usedSl.has(sl.pageNumber)) continue;
    for (const app of approvedSheets) {
      if (usedApproved.has(app.pageNumber)) continue;

      const viewCheck = evaluateTier2ViewMatch(
        sl,
        app,
        hasStandaloneMrInSl,
        hasStandaloneMrInApp
      );
      if (!viewCheck.compatible) continue;

      const liftCheck = evaluateLiftCompatibility(sl, app, similarTargetMap);
      if (!liftCheck.compatible) continue;

      const slViews = getTier2ContentViews(sl);
      const appViews = getTier2ContentViews(app);
      const unionCount = new Set([...slViews, ...appViews]).size;
      let score = viewCheck.score + liftCheck.overlap.length * 20;
      score += Math.round((viewCheck.sharedViews.length / Math.max(1, unionCount)) * 20);
      if (
        sl.drawingNumber &&
        app.drawingNumber &&
        sl.drawingNumber.trim().toUpperCase() === app.drawingNumber.trim().toUpperCase()
      ) {
        score += 40;
      }
      const slCode = normalizeBaseSheetCode(sl.sheetCode);
      const appCode = normalizeBaseSheetCode(app.sheetCode);
      if (slCode && appCode && slCode === appCode) {
        score += 30;
      }

      tier2Candidates.push({
        sl,
        app,
        score,
        sharedViews: viewCheck.sharedViews,
      });
    }
  }

  tier2Candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.sl.pageNumber !== b.sl.pageNumber) return a.sl.pageNumber - b.sl.pageNumber;
    return a.app.pageNumber - b.app.pageNumber;
  });

  for (const cand of tier2Candidates) {
    if (usedSl.has(cand.sl.pageNumber) || usedApproved.has(cand.app.pageNumber)) {
      continue;
    }
    usedSl.add(cand.sl.pageNumber);
    usedApproved.add(cand.app.pageNumber);

    const covered = Array.from(
      new Set([
        ...getEffectiveSheetLifts(cand.sl),
        ...getEffectiveSheetLifts(cand.app),
      ])
    ).sort();
    const category = resolveTier2PairCategory(cand.sl, cand.app, cand.sharedViews);
    const hasFloorChart = cand.sharedViews.includes('FLOOR_CHART_SCHEDULE');

    sheetPairs.push({
      pairId: nextPairId(),
      pairKind: hasFloorChart ? 'FLOOR_CHART_LINK' : 'EXACT_MATCH',
      sheetCategory: category,
      label: buildTier2PairLabel(cand.sl, cand.app, category, covered),
      slPageNumbers: [cand.sl.pageNumber],
      approvedPageNumbers: [cand.app.pageNumber],
      coveredElevators: covered,
      resolutionStatus: 'PROPOSED',
      notes: appendBoundedNote(
        '',
        `Cross-category view match [${cand.sharedViews.join(', ')}] (SL p${cand.sl.pageNumber} ↔ Approved p${cand.app.pageNumber}${covered.length > 0 ? `; lifts: ${covered.join(', ')}` : ''}).`
      ),
    });
  }

  // Tier 2B: M-to-N split/merge linking (attach remaining split sheets onto multi-view counterpart pairs)
  interface Tier2MergeCandidate {
    side: 'sl' | 'approved';
    page: GadPageDiscovery;
    pair: GadSheetPairMapping;
    anchorPageNumber: number;
    score: number;
    sharedViews: GadSubViewTag[];
  }

  while (true) {
    let bestMerge: Tier2MergeCandidate | null = null;

    const considerMerge = (cand: Tier2MergeCandidate) => {
      if (
        !bestMerge ||
        cand.score > bestMerge.score ||
        (cand.score === bestMerge.score &&
          (cand.page.pageNumber < bestMerge.page.pageNumber ||
            (cand.page.pageNumber === bestMerge.page.pageNumber &&
              cand.pair.pairId < bestMerge.pair.pairId)))
      ) {
        bestMerge = cand;
      }
    };

    for (const app of approvedSheets) {
      if (usedApproved.has(app.pageNumber)) continue;
      if (getTier2ContentViews(app).length === 0) continue;

      for (const pair of sheetPairs) {
        if (
          pair.slPageNumbers.length === 0 ||
          pair.approvedPageNumbers.length === 0 ||
          pair.approvedPageNumbers.includes(app.pageNumber)
        ) {
          continue;
        }
        const pairSlPages = pair.slPageNumbers
          .map((n) => slByPage.get(n))
          .filter((p): p is GadPageDiscovery => Boolean(p));
        const pairAppPages = pair.approvedPageNumbers
          .map((n) => appByPage.get(n))
          .filter((p): p is GadPageDiscovery => Boolean(p));

        const existingAppViews = new Set(pairAppPages.flatMap(getTier2ContentViews));
        const existingAppLifts = new Set(pairAppPages.flatMap(getEffectiveSheetLifts));

        for (const slSheet of pairSlPages) {
          const viewCheck = evaluateTier2ViewMatch(
            slSheet,
            app,
            hasStandaloneMrInSl,
            hasStandaloneMrInApp
          );
          if (!viewCheck.compatible) continue;

          const liftCheck = evaluateLiftCompatibility(slSheet, app, similarTargetMap);
          if (!liftCheck.compatible) continue;

          const hasUncoveredView = viewCheck.sharedViews.some((v) => !existingAppViews.has(v));
          const slLifts = new Set(getEffectiveSheetLifts(slSheet));
          const hasUncoveredLift = app.elevatorIds.some(
            (id) =>
              !existingAppLifts.has(id) &&
              (slLifts.size === 0 || slLifts.has(id) || liftCheck.bridgedBySimilar)
          );
          if (!hasUncoveredView && !hasUncoveredLift) continue;

          const score =
            viewCheck.score + liftCheck.overlap.length * 20 + (hasUncoveredView ? 30 : 0);
          considerMerge({
            side: 'approved',
            page: app,
            pair,
            anchorPageNumber: slSheet.pageNumber,
            score,
            sharedViews: viewCheck.sharedViews,
          });
        }
      }
    }

    for (const sl of slSheets) {
      if (usedSl.has(sl.pageNumber)) continue;
      if (getTier2ContentViews(sl).length === 0) continue;

      for (const pair of sheetPairs) {
        if (
          pair.slPageNumbers.length === 0 ||
          pair.approvedPageNumbers.length === 0 ||
          pair.slPageNumbers.includes(sl.pageNumber)
        ) {
          continue;
        }
        const pairSlPages = pair.slPageNumbers
          .map((n) => slByPage.get(n))
          .filter((p): p is GadPageDiscovery => Boolean(p));
        const pairAppPages = pair.approvedPageNumbers
          .map((n) => appByPage.get(n))
          .filter((p): p is GadPageDiscovery => Boolean(p));

        const existingSlViews = new Set(pairSlPages.flatMap(getTier2ContentViews));
        const existingSlLifts = new Set(pairSlPages.flatMap(getEffectiveSheetLifts));

        for (const appSheet of pairAppPages) {
          const viewCheck = evaluateTier2ViewMatch(
            sl,
            appSheet,
            hasStandaloneMrInSl,
            hasStandaloneMrInApp
          );
          if (!viewCheck.compatible) continue;

          const liftCheck = evaluateLiftCompatibility(sl, appSheet, similarTargetMap);
          if (!liftCheck.compatible) continue;

          const hasUncoveredView = viewCheck.sharedViews.some((v) => !existingSlViews.has(v));
          const appLifts = new Set(getEffectiveSheetLifts(appSheet));
          const hasUncoveredLift = sl.elevatorIds.some(
            (id) =>
              !existingSlLifts.has(id) &&
              (appLifts.size === 0 || appLifts.has(id) || liftCheck.bridgedBySimilar)
          );
          if (!hasUncoveredView && !hasUncoveredLift) continue;

          const score =
            viewCheck.score + liftCheck.overlap.length * 20 + (hasUncoveredView ? 30 : 0);
          considerMerge({
            side: 'sl',
            page: sl,
            pair,
            anchorPageNumber: appSheet.pageNumber,
            score,
            sharedViews: viewCheck.sharedViews,
          });
        }
      }
    }

    const chosen = bestMerge as Tier2MergeCandidate | null;
    if (!chosen) break;

    if (chosen.side === 'approved') {
      usedApproved.add(chosen.page.pageNumber);
      chosen.pair.approvedPageNumbers = Array.from(
        new Set([...chosen.pair.approvedPageNumbers, chosen.page.pageNumber])
      ).sort((a, b) => a - b);
      chosen.pair.notes = appendBoundedNote(
        chosen.pair.notes,
        `Linked split Approved p${chosen.page.pageNumber} (${chosen.page.sheetCode ?? chosen.page.sheetCategory}) via shared views [${chosen.sharedViews.join(', ')}] with SL p${chosen.anchorPageNumber}.`
      );
    } else {
      usedSl.add(chosen.page.pageNumber);
      chosen.pair.slPageNumbers = Array.from(
        new Set([...chosen.pair.slPageNumbers, chosen.page.pageNumber])
      ).sort((a, b) => a - b);
      chosen.pair.notes = appendBoundedNote(
        chosen.pair.notes,
        `Linked split SL p${chosen.page.pageNumber} (${chosen.page.sheetCode ?? chosen.page.sheetCategory}) via shared views [${chosen.sharedViews.join(', ')}] with Approved p${chosen.anchorPageNumber}.`
      );
    }

    chosen.pair.coveredElevators = Array.from(
      new Set([...chosen.pair.coveredElevators, ...getEffectiveSheetLifts(chosen.page)])
    ).sort();
    if (
      chosen.sharedViews.includes('FLOOR_CHART_SCHEDULE') &&
      chosen.pair.pairKind === 'EXACT_MATCH'
    ) {
      chosen.pair.pairKind = 'FLOOR_CHART_LINK';
    }
  }
}

export function proposeProjectMapping(
  slSheets: GadPageDiscovery[],
  approvedSheets: GadPageDiscovery[],
  confirmedRoster?: GadConfirmedElevatorEntry[]
): GadProjectMapping {
  const elevators = buildElevatorInventory(slSheets, approvedSheets, confirmedRoster);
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
    const emitFloorChartPair = (
      matchingSls: GadPageDiscovery[],
      matchedApps: GadPageDiscovery[]
    ) => {
      const coveredSet = new Set<string>();
      for (const s of matchingSls) {
        usedSl.add(s.pageNumber);
        for (const lift of s.elevatorIds) coveredSet.add(lift);
      }
      for (const a of matchedApps) {
        usedApproved.add(a.pageNumber);
        for (const lift of a.elevatorIds) coveredSet.add(lift);
      }
      const slNums = matchingSls.map((s) => s.pageNumber).sort((a, b) => a - b);
      const appNums = matchedApps.map((a) => a.pageNumber).sort((a, b) => a - b);
      const isSplitCombined = slNums.length !== appNums.length;

      sheetPairs.push({
        pairId: `pair-${pairSeq++}`,
        pairKind: 'FLOOR_CHART_LINK',
        sheetCategory: 'FLOOR_CHART',
        label: truncateLabel(
          `Floor Charts${coveredSet.size > 0 ? ` (${Array.from(coveredSet).sort().join(', ')})` : ''}`
        ),
        slPageNumbers: slNums,
        approvedPageNumbers: appNums,
        coveredElevators: Array.from(coveredSet).sort(),
        resolutionStatus: 'PROPOSED',
        notes: appendBoundedNote(
          '',
          isSplitCombined
            ? `Linked combined vs. split Floor Charts (${slNums.length} SL sheet(s) ↔ ${appNums.length} Approved sheet(s)).`
            : 'Matched Floor Chart schedule sheets.'
        ),
      });
    };

    const hasLiftOverlap = (a: string[], b: string[]): boolean => {
      if (a.length === 0 || b.length === 0) return false;
      const setB = new Set(b);
      return a.some((id) => setB.has(id));
    };

    // Pass A: Cluster lift-scoped Floor Charts strictly by non-empty overlap
    // so an empty-elevatorIds chart can never bridge disjoint tower clusters.
    for (const slFc of slFloorCharts) {
      if (usedSl.has(slFc.pageNumber) || slFc.elevatorIds.length === 0) continue;

      const matchedApps = appFloorCharts.filter(
        (appFc) =>
          !usedApproved.has(appFc.pageNumber) &&
          appFc.elevatorIds.length > 0 &&
          hasLiftOverlap(slFc.elevatorIds, appFc.elevatorIds)
      );

      if (matchedApps.length > 0) {
        const matchingSls = [slFc];
        for (const otherSl of slFloorCharts) {
          if (
            otherSl.pageNumber === slFc.pageNumber ||
            usedSl.has(otherSl.pageNumber) ||
            otherSl.elevatorIds.length === 0
          ) {
            continue;
          }
          const overlapsApp = matchedApps.some((a) =>
            hasLiftOverlap(otherSl.elevatorIds, a.elevatorIds)
          );
          if (overlapsApp) {
            matchingSls.push(otherSl);
          }
        }
        emitFloorChartPair(matchingSls, matchedApps);
      }
    }

    // Pass B: Pair remaining empty-lift Floor Charts against remaining unmatched charts
    // by matching base sheet code first, then 1:1 order, without touching Pass A clusters.
    const remEmptySl = slFloorCharts.filter(
      (s) => !usedSl.has(s.pageNumber) && s.elevatorIds.length === 0
    );
    const remEmptyApp = appFloorCharts.filter(
      (a) => !usedApproved.has(a.pageNumber) && a.elevatorIds.length === 0
    );
    for (const slFc of remEmptySl) {
      if (usedSl.has(slFc.pageNumber)) continue;
      const slCode = normalizeBaseSheetCode(slFc.sheetCode);
      if (!slCode) continue;
      const matchApp = appFloorCharts.find(
        (a) =>
          !usedApproved.has(a.pageNumber) &&
          normalizeBaseSheetCode(a.sheetCode) === slCode
      );
      if (matchApp) {
        emitFloorChartPair([slFc], [matchApp]);
      }
    }
    for (const appFc of remEmptyApp) {
      if (usedApproved.has(appFc.pageNumber)) continue;
      const appCode = normalizeBaseSheetCode(appFc.sheetCode);
      if (!appCode) continue;
      const matchSl = slFloorCharts.find(
        (s) =>
          !usedSl.has(s.pageNumber) &&
          normalizeBaseSheetCode(s.sheetCode) === appCode
      );
      if (matchSl) {
        emitFloorChartPair([matchSl], [appFc]);
      }
    }
    const leftoverEmptySl = slFloorCharts.filter(
      (s) => !usedSl.has(s.pageNumber) && s.elevatorIds.length === 0
    );
    const leftoverUnmatchedApp = appFloorCharts.filter((a) => !usedApproved.has(a.pageNumber));
    const pairCount = Math.min(leftoverEmptySl.length, leftoverUnmatchedApp.length);
    for (let i = 0; i < pairCount; i += 1) {
      emitFloorChartPair([leftoverEmptySl[i]!], [leftoverUnmatchedApp[i]!]);
    }
    const leftoverEmptyApp = appFloorCharts.filter(
      (a) => !usedApproved.has(a.pageNumber) && a.elevatorIds.length === 0
    );
    const leftoverUnmatchedSl = slFloorCharts.filter((s) => !usedSl.has(s.pageNumber));
    const revPairCount = Math.min(leftoverUnmatchedSl.length, leftoverEmptyApp.length);
    for (let i = 0; i < revPairCount; i += 1) {
      emitFloorChartPair([leftoverUnmatchedSl[i]!], [leftoverEmptyApp[i]!]);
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
      const towerCheck = evaluateTowerCompatibility(sl, app);
      const appRuleLifts = app.similarToRules.flatMap((r) => r.coveredLiftIds);
      const slRuleLifts = sl.similarToRules.flatMap((r) => r.coveredLiftIds);
      const hasSimilarCoverage =
        (appRuleLifts.length > 0 && shareOrEmptyLifts(sl.elevatorIds, appRuleLifts).compatible) ||
        (slRuleLifts.length > 0 && shareOrEmptyLifts(slRuleLifts, app.elevatorIds).compatible);

      if (!liftCheck.compatible && !hasSimilarCoverage) {
        continue;
      }
      if (!towerCheck.compatible && liftCheck.overlap.length === 0 && !hasSimilarCoverage) {
        continue;
      }

      let score = 50 + subViewCheck.bonusScore + towerCheck.bonus; // same sheetCategory + subView + tower affinity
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
      label: truncateLabel(buildPairLabel(cand.sl)),
      slPageNumbers: [cand.sl.pageNumber],
      approvedPageNumbers: [cand.app.pageNumber],
      coveredElevators: covered,
      resolutionStatus: 'PROPOSED',
      notes: appendBoundedNote(
        '',
        similarText
          ? `Collapsed / Similar-To rule detected: ${similarText}`
          : `Matched by sheet type and ${covered.length > 0 ? `elevator IDs (${covered.join(', ')})` : 'sheet code'}.`
      ),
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
        if (!evaluateTowerCompatibility(sl, appSheet).compatible && sl.elevatorIds.length === 0) {
          return false;
        }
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
          evaluateTowerCompatibility(sl, appSheet).compatible &&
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
      existingSimPair.notes = appendBoundedNote(
        existingSimPair.notes,
        `Mapped multiple SL sheets (${existingSimPair.slPageNumbers.join(', ')}) to shared Approved view.`
      );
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
        if (usedSl.has(sl.pageNumber)) return false;
        if (!(sl.subViews ?? []).includes('LANDING_OPENING_VIEW')) return false;
        if (!evaluateTowerCompatibility(sl, app).compatible) return false;
        const slCode = normalizeBaseSheetCode(sl.sheetCode);
        if (appCode && slCode && appCode === slCode) return true;
        return (
          sl.sheetCategory === 'FLOOR_CHART' &&
          shareOrEmptyLifts(sl.elevatorIds, app.elevatorIds).compatible
        );
      });
      if (coHostedSl) {
        usedSl.add(coHostedSl.pageNumber);
        usedApproved.add(app.pageNumber);
        const covered = Array.from(new Set([...coHostedSl.elevatorIds, ...app.elevatorIds])).sort();
        sheetPairs.push({
          pairId: `pair-${pairSeq++}`,
          pairKind: 'EXACT_MATCH',
          sheetCategory: 'LAYOUT_B_SHEET',
          label: truncateLabel(buildPairLabel(app)),
          slPageNumbers: [coHostedSl.pageNumber],
          approvedPageNumbers: [app.pageNumber],
          coveredElevators: covered,
          resolutionStatus: 'PROPOSED',
          notes: appendBoundedNote(
            '',
            `Matched Approved ${app.sheetCode ?? `p${app.pageNumber}`} Landing Opening view against co-hosted view on SL p${coHostedSl.pageNumber} (${coHostedSl.sheetCode ?? 'B-Sheet'}).`
          ),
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
      existingOneToMany.notes = appendBoundedNote(
        existingOneToMany.notes,
        `Also linked Approved p${app.pageNumber} (${existingOneToMany.approvedPageNumbers.join(', ')}).`
      );
    }
  }

  // Tier 2: View-driven cross-category & M-to-N split/merge pairing for remaining unmatched sheets
  const similarTargetMap = buildSimilarTargetMap(slSheets, approvedSheets);
  runTier2CrossCategoryMapping({
    slSheets,
    approvedSheets,
    sheetPairs,
    usedSl,
    usedApproved,
    hasStandaloneMrInSl,
    hasStandaloneMrInApp,
    similarTargetMap,
    nextPairId: () => `pair-${pairSeq++}`,
  });

  // 4. Surface remaining unmatched SL sheets loudly (`FLAGGED_MISSING` per DEC-011)
  for (const sl of slSheets) {
    if (usedSl.has(sl.pageNumber)) continue;
    sheetPairs.push({
      pairId: `pair-${pairSeq++}`,
      pairKind: 'UNMATCHED_SL_SHEET',
      sheetCategory: sl.sheetCategory,
      label: truncateLabel(buildPairLabel(sl)),
      slPageNumbers: [sl.pageNumber],
      approvedPageNumbers: [],
      coveredElevators: [...sl.elevatorIds].sort(),
      resolutionStatus: 'FLAGGED_MISSING',
      notes: appendBoundedNote(
        '',
        'Supply-Line sheet has no matching Customer-Approved page. Assign a target Approved page or mark intentionally omitted before comparison.'
      ),
    });
  }

  // 5. Surface remaining extra Customer-Approved sheets clearly
  for (const app of approvedSheets) {
    if (usedApproved.has(app.pageNumber)) continue;
    sheetPairs.push({
      pairId: `pair-${pairSeq++}`,
      pairKind: 'UNMATCHED_APPROVED_SHEET',
      sheetCategory: app.sheetCategory,
      label: truncateLabel(buildPairLabel(app)),
      slPageNumbers: [],
      approvedPageNumbers: [app.pageNumber],
      coveredElevators: [...app.elevatorIds].sort(),
      resolutionStatus: 'PROPOSED',
      notes: appendBoundedNote(
        '',
        'Extra Customer-Approved sheet with no matching Supply-Line page. Link to an SL page or leave unlinked for standalone review.'
      ),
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
