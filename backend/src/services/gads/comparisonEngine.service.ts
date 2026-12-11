import {
  GadComparisonFinding,
  GadElevatorFloorDiffMatrix,
  GadFindingCounts,
  GadFloorChartSchedule,
  GadFloorDiffCell,
  GadMs2Classification,
  GadMs2Verdict,
  GadPageDiscovery,
  GadPageExtractionResult,
  GadProjectComparisonResult,
  GadProjectExtractionData,
  GadProjectMapping,
  GadProjectRedlineData,
  GadSpecParamEntry,
} from '../../types/gad.js';

const SUPPLY_LINE_IMPACT_KEYS = new Set<string>([
  'safety_code',
  'kone_product_type',
  'rated_load',
  'num_persons',
  'rated_speed',
  'travel',
  'stops_floors',
  'floors_stops',
  'accel_rate',
  'car_entrances',
  'landing_door_type',
  'door_width',
  'door_height',
  'car_internal_height',
  'car_internal_width',
  'car_internal_depth',
  'car_type',
  'car_area',
  'car_guide_rails',
  'car_buffers',
  'car_deco_allowance',
  'cwt_sling',
  'cwt_guide_rails',
  'cwt_buffers',
  'drive_system',
  'control_system',
  'machine_type',
  'traction_sheave_dia',
  'undercut_angle',
  'roping_arrangement',
  'suspension_ropes',
  'osg_car',
  'osg_rope_car',
  'balancing_factor',
  'car_mass_k_t',
  'main_supply_voltage',
  'frequency',
  'riser_fuses',
  'riser_fuses_lighting',
  'nominal_line_current',
  'max_rms_current',
  'main_fuses',
  'lighting_fuses',
  'thermal_losses',
  'motor_output_power',
  'motor_rpm',
  'max_starts_per_hour',
  'short_circuit_mains',
  'short_circuit_lighting',
  'en81_row_1',
  'en81_row_2',
  'en81_row_3',
  'en81_row_4',
  'en81_row_5',
  'en81_row_6',
  'en81_row_7',
  'en81_row_8',
  'en81_row_9',
  'en81_row_10',
  'shaft_headroom_sh',
  'pit_depth_ph',
  'car_height_ch',
  'car_width_bb',
  'car_depth_dd',
  'shaft_width_ww',
  'shaft_depth_wd',
  'door_clear_width_ll',
  'door_clear_height_hh',
  'door_raw_height_hr',
  'door_raw_width_lr',
  'guide_rail_dbg',
  'handrail',
  'false_ceiling',
  'finish_spec',
  'fireman_switch',
  'signalization_hardware',
  // M / S / L Sheet Description-of-Items & geometry keys
  'item_1_button',
  'item_2_display',
  'item_3_faceplate',
  'item_1_floor_decoration',
  'item_2_roof',
  'item_3_car_door',
  'item_4_front_wall',
  'item_5_side_wall',
  'item_6_rear_wall',
  'item_7_car_operating_panel',
  'item_8_skirting',
  'item_9_handrail',
  'item_10_mirror',
  'item_11_ventilation_hole',
  'item_1_display',
  'item_1_1_display',
  'item_2_intercom',
  'item_4_key_switch',
  'item_5_faceplate',
  'item_6_top_panel',
  'item_7_mini_usb',
  'item_8_equipment_mark',
  'cop_wall_position',
  'ceiling_trap_door',
  'cop_main_width_mm',
  'cop_ext_width_mm',
  'cop_lower_plate_width_mm',
  'cop_ext_display_width_mm',
]);

const BOM_IMPACT_REGEX =
  /\b(SH|PH|CH|BB|DD|WW|WD|LL|HH|LR|HR|DBG|LOAD|SPEED|TRAVEL|STOPS?|HANDRAIL|CEILING|FINISH|FIREMAN|FRD|DCS|DOP|COP|LOP|LCS|LCI|HLI|KDS|(?:LANDING\s*|CAR\s*)?DOOR\s*(?:TYPE|WIDTH|HEIGHT|FINISH|MODEL|OPENING|SIZE)|CAR\s*HEIGHT|MACHINE|DRIVE|ADD|REMOVE|ROSE\s*GOLD|DOT\s*MATRIX|TRAP\s*DOOR)\b/i;

const LOCAL_POSITION_ONLY_REGEX =
  /\b(left\s*side|right\s*side|on\s*left|on\s*right|wall\s*filling|masonry|builder\s*work|site\s*note|illumination|pit\s*clean)\b/i;

const CROSS_SHEET_POINTER_REGEX =
  /\b(comments?\s+as\s+per|refer\s+(?:comments?|n[o0][lt]e|sheet|page|tower|drawing)|see\s+sheet)\b/i;

function normalizeText(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toUpperCase();
}

function normalizeScanProse(value: string): string {
  return value
    .toUpperCase()
    .replace(/[;,.]+/g, ' ')
    .replace(/\bCLB2\b/g, 'CL82')
    .replace(/\bPP1OFT\b/g, 'PP10FT')
    .replace(/\b(SISI|SISL|STSI|STSL)\b/g, 'STST')
    .replace(/\b(WHLLE|WHILE)\b/g, 'WHITE')
    .replace(/\bSIVER\b/g, 'SILVER')
    .replace(/\b(BRUSHIED|BRUSHED\.?)\b/g, 'BRUSHED')
    .replace(/\b(FINIAF|FIMISH|FLNISH)\b/g, 'FINISH')
    .replace(/\bTEXLURED\b/g, 'TEXTURED')
    .replace(/\bPAINLED\b/g, 'PAINTED')
    .replace(/\bSTEAL\b/g, 'STEEL')
    .replace(/\bFNE\b/g, 'FINE')
    .replace(/\b(GOID|GOLID)\b/g, 'GOLD')
    .replace(/\b(RELER|REIER)\b/g, 'REFER')
    .replace(/\bNOLE\b/g, 'NOTE')
    .replace(/\bDOCAMENT\b/g, 'DOCUMENT')
    .replace(/([A-Z])[-–]([A-Z0-9])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
}

function levenshteinSimilarity(a: string, b: string): number {
  const la = a.length;
  const lb = b.length;
  if (la === 0 && lb === 0) return 1;
  if (la === 0 || lb === 0) return 0;
  let prev = Array.from({ length: lb + 1 }, (_, i) => i);
  for (let i = 1; i <= la; i++) {
    const curr = [i];
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= lb; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    prev = curr;
  }
  return 1 - prev[lb] / Math.max(la, lb);
}

function extractCriticalTokenSignature(normalizedProse: string): string {
  const codeMatches =
    normalizedProse.match(
      /\b(ST\d+(?:AFP)?|CL\d+|HR\d+|PP\d+FT|FB-\d+[A-Z0-9]*|KM\d+|FRD\s*AE|ATS\s*C|OCL\s*AF|OCV\s*AF|ROSE\s*GOLD|SILVER|BRONZE|PURE\s*WHITE|BLACK|BRUSHED|MIRROR|HAIRLINE|TEXTURED|PAINTED|STAINLESS|GLASS|NOT\s*ORDERED|BY\s*CUSTOMER|INCLUDED|FOLLOW\s*PO|DOT\s*MATRIX|LCD|ROUND|SURFACE|FLUSH|BRAILLE|TRAP\s*DOOR)\b/g
    ) ?? [];
  const numMatches = normalizedProse.match(/\b\d+(?:\.\d+)?\b/g) ?? [];
  const uniqCodes = Array.from(new Set(codeMatches.map((m) => m.replace(/\s+/g, '_')))).sort();
  const uniqNums = Array.from(new Set(numMatches)).sort();
  return `${uniqCodes.join(',')}|${uniqNums.join(',')}`;
}

/** Compare SL vs Approved values strictly for codes/numbers while tolerating benign scan typos in prose. */
function areSpecValuesEquivalent(
  canonKey: string,
  slParam: GadSpecParamEntry,
  appParam: GadSpecParamEntry
): boolean {
  if (
    slParam.numericValue !== null &&
    appParam.numericValue !== null &&
    areUnitsCompatible(slParam.unit, appParam.unit)
  ) {
    return Math.abs(slParam.numericValue - appParam.numericValue) <= 1e-6;
  }
  const n1 = normalizeText(slParam.rawValue);
  const n2 = normalizeText(appParam.rawValue);
  if (n1 === n2) return true;

  if (canonKey.startsWith('item_') || canonKey === 'customer_table_note') {
    const p1 = normalizeScanProse(slParam.rawValue);
    const p2 = normalizeScanProse(appParam.rawValue);
    if (p1 === p2) return true;
    const compact1 = p1.replace(/\s+/g, '');
    const compact2 = p2.replace(/\s+/g, '');
    if (compact1 === compact2) return true;
    const sig1 = extractCriticalTokenSignature(p1);
    const sig2 = extractCriticalTokenSignature(p2);
    if (sig1 !== sig2 || sig1 === '|') return false;
    return levenshteinSimilarity(compact1, compact2) >= 0.86;
  }
  return false;
}

function areUnitsCompatible(u1: string | null, u2: string | null): boolean {
  if (!u1 || !u2) return true;
  return u1.trim().toLowerCase() === u2.trim().toLowerCase();
}

export function classifySpecKeyMs2(canonicalKey: string | null): GadMs2Classification {
  if (canonicalKey && SUPPLY_LINE_IMPACT_KEYS.has(canonicalKey)) {
    return 'SUPPLY_LINE_IMPACT';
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

function collectSpecMapForLift(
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

  // 1. Group / generic defaults
  applyEntries((scope) => scope.length === 0);
  // 2. Similar-To inherited baseline
  if (inheritedFromLift) {
    applyEntries((scope) => scope.includes(inheritedFromLift));
  }
  // 3. Direct per-lift specifications & exceptions ALWAYS win
  applyEntries((scope) => scope.includes(targetLift));

  return map;
}

function selectFloorChartForLift(
  pages: GadPageExtractionResult[],
  targetLift: string,
  inheritedFromLift: string | null
): GadFloorChartSchedule | null {
  const allCharts = pages.flatMap((p) => p.floorCharts);
  const direct = allCharts.find((fc) => fc.elevatorIds.includes(targetLift));
  if (direct) return direct;

  if (inheritedFromLift) {
    const inherited = allCharts.find((fc) => fc.elevatorIds.includes(inheritedFromLift));
    if (inherited) return inherited;
  }

  const groupChart = allCharts.find(
    (fc) => fc.elevatorIds.length === 0 || fc.elevatorIds.length > 1
  );
  return groupChart ?? null;
}

function buildFloorDiffForLift(
  elevatorId: string,
  slChart: GadFloorChartSchedule | null,
  appChart: GadFloorChartSchedule | null
): {
  matrix: GadElevatorFloorDiffMatrix;
  findings: GadComparisonFinding[];
} {
  if (!slChart && !appChart) {
    return {
      matrix: {
        elevatorId,
        slSourcePage: null,
        approvedSourcePage: null,
        totalStopsSl: 0,
        totalStopsApproved: 0,
        diffCount: 0,
        rows: [],
      },
      findings: [],
    };
  }

  const slStops = slChart?.stops ?? [];
  const appStops = appChart?.stops ?? [];
  const findings: GadComparisonFinding[] = [];

  if (slChart && !appChart) {
    findings.push({
      findingId: `fc-missing-app-${elevatorId}`,
      layer: 'FLOOR_CHART_DIFF',
      classification: 'REQUIRES_ENGINEERING_REVIEW',
      elevatorIds: [elevatorId],
      sheetCategory: 'FLOOR_CHART',
      sheetCode: 'B-4',
      slPageNumber: slChart.sourcePage,
      approvedPageNumber: null,
      parameterKey: 'floor_chart_coverage',
      title: `Missing Customer-Approved Floor Chart (${elevatorId})`,
      slValue: `${slChart.totalRows} stops on SL p${slChart.sourcePage}`,
      approvedValue: null,
      rationale: 'Supply-Line Floor Chart has no matching Approved schedule for this elevator.',
      slCropFilename: null,
      approvedCropFilename: null,
      similarToExpanded: false,
      signOff: null,
    });
  }

  const byFloorNo = new Map<
    number,
    { sl?: (typeof slStops)[number]; app?: (typeof appStops)[number] }
  >();
  for (const s of slStops) {
    if (s.floorNo !== null) {
      byFloorNo.set(s.floorNo, { ...(byFloorNo.get(s.floorNo) ?? {}), sl: s });
    }
  }
  for (const a of appStops) {
    if (a.floorNo !== null) {
      byFloorNo.set(a.floorNo, { ...(byFloorNo.get(a.floorNo) ?? {}), app: a });
    }
  }

  const sortedFloorNos = Array.from(byFloorNo.keys()).sort((a, b) => b - a);
  const rows: GadFloorDiffCell[] = [];
  let diffCount = 0;

  for (const fno of sortedFloorNos) {
    const pair = byFloorNo.get(fno)!;
    const s = pair.sl;
    const a = pair.app;
    const reasons: string[] = [];
    let rowClass: GadMs2Classification | null = null;

    if (!s || !a) {
      reasons.push(!s ? 'Extra stop in Approved Floor Chart' : 'Stop missing in Approved Floor Chart');
      rowClass = 'SUPPLY_LINE_IMPACT';
    } else {
      if (s.floorDistanceMm !== null && a.floorDistanceMm !== null && s.floorDistanceMm !== a.floorDistanceMm) {
        reasons.push(`Slab distance ${s.floorDistanceMm} mm → ${a.floorDistanceMm} mm`);
        rowClass = 'SUPPLY_LINE_IMPACT';
      }
      if ((s.serviceSideA ?? '') !== (a.serviceSideA ?? '')) {
        reasons.push(`Side A ${s.serviceSideA ?? '—'} → ${a.serviceSideA ?? '—'}`);
        rowClass = 'SUPPLY_LINE_IMPACT';
      }
      if ((s.serviceSideC ?? '') !== (a.serviceSideC ?? '')) {
        reasons.push(`Side C ${s.serviceSideC ?? '—'} → ${a.serviceSideC ?? '—'}`);
        rowClass = 'SUPPLY_LINE_IMPACT';
      }
      const sDevs = [...s.landingDevices].sort().join(',');
      const aDevs = [...a.landingDevices].sort().join(',');
      if (sDevs !== aDevs) {
        reasons.push(`Landing devices [${sDevs || 'none'}] → [${aDevs || 'none'}]`);
        rowClass = 'SUPPLY_LINE_IMPACT';
      }
      if (normalizeText(s.floorMark) !== normalizeText(a.floorMark)) {
        reasons.push(`Floor mark "${s.floorMark}" → "${a.floorMark}"`);
        if (!rowClass) rowClass = 'REQUIRES_ENGINEERING_REVIEW';
      }
    }

    const hasDifference = reasons.length > 0;
    if (hasDifference) {
      diffCount += 1;
      findings.push({
        findingId: `fc-${elevatorId}-f${fno}`,
        layer: 'FLOOR_CHART_DIFF',
        classification: rowClass ?? 'REQUIRES_ENGINEERING_REVIEW',
        elevatorIds: [elevatorId],
        sheetCategory: 'FLOOR_CHART',
        sheetCode: 'B-4',
        slPageNumber: slChart?.sourcePage ?? null,
        approvedPageNumber: appChart?.sourcePage ?? null,
        parameterKey: `floor_stop_${fno}`,
        title: `Floor ${fno} (${s?.floorMark ?? a?.floorMark ?? fno}) Schedule Delta — ${elevatorId}`,
        slValue: s
          ? `Mark=${s.floorMark}, A=${s.serviceSideA ?? '—'}, Dist=${s.floorDistanceMm ?? '—'}mm`
          : 'Missing',
        approvedValue: a
          ? `Mark=${a.floorMark}, A=${a.serviceSideA ?? '—'}, Dist=${a.floorDistanceMm ?? '—'}mm`
          : 'Missing',
        rationale: reasons.join('; '),
        slCropFilename: null,
        approvedCropFilename: null,
        similarToExpanded: false,
        signOff: null,
      });
    }

    rows.push({
      floorNo: fno,
      floorMarkSl: s?.floorMark ?? null,
      floorMarkApproved: a?.floorMark ?? null,
      serviceSideASl: s?.serviceSideA ?? null,
      serviceSideAApproved: a?.serviceSideA ?? null,
      serviceSideCSl: s?.serviceSideC ?? null,
      serviceSideCApproved: a?.serviceSideC ?? null,
      distanceMmSl: s?.floorDistanceMm ?? null,
      distanceMmApproved: a?.floorDistanceMm ?? null,
      devicesSl: s?.landingDevices ?? [],
      devicesApproved: a?.landingDevices ?? [],
      hasDifference,
      classification: rowClass,
      diffReasons: reasons,
    });
  }

  return {
    matrix: {
      elevatorId,
      slSourcePage: slChart?.sourcePage ?? null,
      approvedSourcePage: appChart?.sourcePage ?? null,
      totalStopsSl: slStops.length,
      totalStopsApproved: appStops.length,
      diffCount,
      rows,
    },
    findings,
  };
}

export function runDeterministicComparison(input: {
  mapping: GadProjectMapping;
  extraction: GadProjectExtractionData;
  redlines: GadProjectRedlineData | null;
  slDiscovery: GadPageDiscovery[];
  approvedDiscovery: GadPageDiscovery[];
  previousVersion?: number;
}): GadProjectComparisonResult {
  const { mapping, extraction, redlines, slDiscovery, approvedDiscovery } = input;
  const findings: GadComparisonFinding[] = [];
  const floorDiffMatrices: GadElevatorFloorDiffMatrix[] = [];

  // Build Similar-To inheritance map from mapping + discovery captions
  const inheritanceMap = new Map<string, string>();
  for (const elev of mapping.elevators) {
    if (elev.similarToElevatorId && elev.similarToElevatorId !== elev.elevatorId) {
      inheritanceMap.set(elev.elevatorId, elev.similarToElevatorId);
    }
  }
  for (const disc of [...approvedDiscovery, ...slDiscovery]) {
    for (const rule of disc.similarToRules) {
      if (!rule.primaryLiftId) continue;
      for (const coveredId of rule.coveredLiftIds) {
        if (coveredId !== rule.primaryLiftId && !inheritanceMap.has(coveredId)) {
          inheritanceMap.set(coveredId, rule.primaryLiftId);
        }
      }
    }
  }

  const hydratedElevators =
    mapping.elevators.length > 0
      ? mapping.elevators.map((e) => e.elevatorId)
      : ['GROUP'];

  const similarToExpansions = hydratedElevators
    .filter((id) => inheritanceMap.has(id))
    .map((id) => ({
      elevatorId: id,
      inheritedFrom: inheritanceMap.get(id)!,
      note: `Hydrated ${id} from ${inheritanceMap.get(id)!} ("Similar To" baseline + per-lift overrides).`,
    }));

  // Layer 1 (sheet-pair-scoped when paired sheets exist, with legacy cross-sheet fallback for unpaired G/B/I setups) & Layer 2 per hydrated elevator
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

      // Detect items / features added in Approved on paired sheets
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

  // Cross-sheet comparison for relocatable engineering/structural tables (EN81 clearances,
  // MR/Pit reaction loads, Guide Rail forces) that may move between B-sheets and I-sheets,
  // while keeping M/S/L hardware and callout checks strictly scoped within each mapped pair.
  const isRelocatableEntityKey = (key: string): boolean =>
    key.startsWith('en81_row_') ||
    key.startsWith('reaction_mr_') ||
    key.startsWith('reaction_pit_') ||
    key.startsWith('guide_rail_');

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

  // Fallback for elevators without paired G/I sheets (e.g. partial mapping or cross-sheet G-sheet Similar-To)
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

  // Layer 2: Floor Chart Diff per hydrated elevator
  for (const liftId of hydratedElevators) {
    const inheritedFrom = inheritanceMap.get(liftId) ?? null;
    const slChart = selectFloorChartForLift(extraction.slPages, liftId, inheritedFrom);
    const appChart = selectFloorChartForLift(extraction.approvedPages, liftId, inheritedFrom);
    const fcDiff = buildFloorDiffForLift(liftId, slChart, appChart);
    if (fcDiff.matrix.totalStopsSl > 0 || fcDiff.matrix.totalStopsApproved > 0) {
      floorDiffMatrices.push(fcDiff.matrix);
    }
    findings.push(...fcDiff.findings);
  }

  findings.push(...Array.from(specDiffBuckets.values()));

  // Layer 3A: Unmatched SL / Customer-Approved sheets flagged for review (DEC-011)
  for (const pair of mapping.sheetPairs) {
    if (pair.pairKind === 'UNMATCHED_SL_SHEET' && pair.resolutionStatus === 'FLAGGED_MISSING') {
      findings.push({
        findingId: `unmatched-${pair.pairId}`,
        layer: 'MARKUP_OR_COVERAGE',
        classification: 'REQUIRES_ENGINEERING_REVIEW',
        elevatorIds: pair.coveredElevators.length > 0 ? pair.coveredElevators : hydratedElevators,
        sheetCategory: pair.sheetCategory,
        sheetCode: pair.label,
        slPageNumber: pair.slPageNumbers[0] ?? null,
        approvedPageNumber: null,
        parameterKey: 'unmatched_sl_sheet',
        title: `Unmatched Supply-Line Sheet (${pair.label})`,
        slValue: `SL Page(s) ${pair.slPageNumbers.join(', ')}`,
        approvedValue: 'Missing from Customer-Approved PDF',
        rationale:
          'Supply-Line sheet has no paired Customer-Approved drawing; flagged for MS2 review (DEC-011).',
        slCropFilename: null,
        approvedCropFilename: null,
        similarToExpanded: false,
        signOff: null,
      });
    } else if (
      pair.pairKind === 'UNMATCHED_APPROVED_SHEET' &&
      pair.resolutionStatus !== 'INTENTIONALLY_OMITTED'
    ) {
      findings.push({
        findingId: `unmatched-${pair.pairId}`,
        layer: 'MARKUP_OR_COVERAGE',
        classification: 'REQUIRES_ENGINEERING_REVIEW',
        elevatorIds: pair.coveredElevators.length > 0 ? pair.coveredElevators : hydratedElevators,
        sheetCategory: pair.sheetCategory,
        sheetCode: pair.label,
        slPageNumber: null,
        approvedPageNumber: pair.approvedPageNumbers[0] ?? null,
        parameterKey: 'unmatched_approved_sheet',
        title: `Unmatched Customer-Approved Sheet (${pair.label})`,
        slValue: 'Absent from Supply-Line PDF',
        approvedValue: `Approved Page(s) ${pair.approvedPageNumbers.join(', ')}`,
        rationale:
          'Customer-Approved sheet has no corresponding Supply-Line sheet (e.g. standalone Terrace/Hook plan or extra detail); verify scope at MS2 (DEC-011).',
        slCropFilename: null,
        approvedCropFilename: null,
        similarToExpanded: false,
        signOff: null,
      });
    }
  }

  // Layer 3B: Cross-sheet pointer notes in discovery
  for (const disc of approvedDiscovery) {
    for (const note of disc.exceptionNotes) {
      if (CROSS_SHEET_POINTER_REGEX.test(note)) {
        findings.push({
          findingId: `xpointer-p${disc.pageNumber}-${findings.length + 1}`,
          layer: 'MARKUP_OR_COVERAGE',
          classification: 'REQUIRES_ENGINEERING_REVIEW',
          elevatorIds: disc.elevatorIds.length > 0 ? disc.elevatorIds : hydratedElevators,
          sheetCategory: disc.sheetCategory,
          sheetCode: disc.sheetCode,
          slPageNumber: null,
          approvedPageNumber: disc.pageNumber,
          parameterKey: 'cross_sheet_pointer',
          title: `Cross-Sheet Reference Note on Approved Page ${disc.pageNumber}`,
          slValue: null,
          approvedValue: note,
          rationale:
            'Cross-sheet pointer note requires engineer verification against referenced drawing.',
          slCropFilename: null,
          approvedCropFilename: null,
          similarToExpanded: false,
          signOff: null,
        });
      }
    }
  }

  // Layer 3C: Embedded Adobe digital annotations (Approved PDF)
  for (const appPage of extraction.approvedPages) {
    for (const annot of appPage.digitalAnnotations) {
      const combinedCtx = `${annot.content} ${annot.nearestCadContext.join(' ')}`;
      const cls = classifyMarkupTextMs2(combinedCtx);
      findings.push({
        findingId: `dannot-${annot.annotId}`,
        layer: 'MARKUP_OR_COVERAGE',
        classification: cls,
        elevatorIds: hydratedElevators,
        sheetCategory: appPage.sheetCategory,
        sheetCode: appPage.sheetCode,
        slPageNumber: null,
        approvedPageNumber: appPage.pageNumber,
        parameterKey: 'adobe_digital_annotation',
        title: `Digital ${annot.subtype} Markup on Approved Page ${appPage.pageNumber}`,
        slValue: annot.nearestCadContext.join(', ') || null,
        approvedValue: annot.content,
        rationale:
          cls === 'SUPPLY_LINE_IMPACT'
            ? `Digital annotation references factory hardware/dimension keywords near [${annot.nearestCadContext.join(', ')}].`
            : cls === 'LOCAL_CONSTRUCTION_ONLY'
              ? 'Digital annotation indicates local site positioning without factory BOM impact.'
              : 'Digital annotation requires engineer review to confirm MS2 release impact.',
        slCropFilename: null,
        approvedCropFilename: null,
        similarToExpanded: false,
        signOff: null,
      });
    }
  }

  // Layer 3D: Scanned Red-Pen & Black Cross-Out Crops (from GAD-F8)
  if (redlines) {
    for (const cand of redlines.candidates) {
      const combinedText = `${cand.ocrText} ${cand.nearestCadContext.join(' ')}`.trim();
      let cls: GadMs2Classification = 'REQUIRES_ENGINEERING_REVIEW';
      if (!cand.requiresHumanReview && combinedText) {
        cls = classifyMarkupTextMs2(combinedText);
      }

      findings.push({
        findingId: cand.findingId,
        layer: 'MARKUP_OR_COVERAGE',
        classification: cls,
        elevatorIds: cand.elevatorIds.length > 0 ? cand.elevatorIds : hydratedElevators,
        sheetCategory: cand.sheetCategory,
        sheetCode: cand.sheetCode,
        slPageNumber: cand.slPageNumber,
        approvedPageNumber: cand.approvedPageNumber,
        parameterKey:
          cand.detectorKind === 'BLACK_CROSSOUT_DIFF' ? 'scanned_crossout' : 'scanned_redline_ink',
        title:
          cand.detectorKind === 'BLACK_CROSSOUT_DIFF'
            ? `Black Cross-Out / Structural Addition (Approved p${cand.approvedPageNumber})`
            : `${cand.inkColor ?? 'Ink'} Scanned Markup (Approved p${cand.approvedPageNumber})`,
        slValue: cand.nearestCadContext.join(' | ') || null,
        approvedValue: cand.ocrText || '(Unreadable handwritten ink)',
        rationale:
          cand.reviewReason ||
          'Scanned markup captured from Customer-Approved sheet; inspect crop pair to confirm MS2 impact.',
        slCropFilename: cand.slCropFilename,
        approvedCropFilename: cand.approvedCropFilename,
        similarToExpanded: false,
        signOff: null,
      });
    }
  }

  const { findingCounts, ms2Verdict } = computeVerdictFromFindings(findings);

  return {
    version: (input.previousVersion ?? 0) + 1,
    comparedAt: new Date().toISOString(),
    extractionVersion: extraction.version,
    redlineVersion: redlines?.version ?? null,
    ms2Verdict,
    findingCounts,
    hydratedElevators,
    similarToExpansions,
    findings,
    floorDiffMatrices,
  };
}
