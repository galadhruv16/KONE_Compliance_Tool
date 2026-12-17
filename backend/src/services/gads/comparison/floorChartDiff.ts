import {
  GadComparisonFinding,
  GadElevatorFloorDiffMatrix,
  GadFloorChartSchedule,
  GadFloorDiffCell,
  GadMs2Classification,
  GadPageExtractionResult,
} from '../../../types/gad.js';
import { normalizeText } from './specEquivalence.js';

function pickBestMatchingChart(charts: GadFloorChartSchedule[]): GadFloorChartSchedule | null {
  if (charts.length === 0) return null;
  if (charts.length === 1) return charts[0]!;
  return [...charts].sort((a, b) => {
    const aHasStops = a.stops.length > 0 ? 0 : 1;
    const bHasStops = b.stops.length > 0 ? 0 : 1;
    if (aHasStops !== bHasStops) return aHasStops - bHasStops;
    return a.elevatorIds.length - b.elevatorIds.length;
  })[0]!;
}

export function selectFloorChartForLift(
  pages: GadPageExtractionResult[],
  targetLift: string,
  inheritedFromLift: string | null
): GadFloorChartSchedule | null {
  const allCharts = pages.flatMap((p) => p.floorCharts);
  const direct = pickBestMatchingChart(allCharts.filter((fc) => fc.elevatorIds.includes(targetLift)));
  if (direct) return direct;

  if (inheritedFromLift) {
    const inherited = pickBestMatchingChart(
      allCharts.filter((fc) => fc.elevatorIds.includes(inheritedFromLift))
    );
    if (inherited) return inherited;
  }

  // Only fall back to un-scoped group charts (never match a chart explicitly scoped to unrelated lifts)
  return pickBestMatchingChart(allCharts.filter((fc) => fc.elevatorIds.length === 0));
}

function computeTravelSumMm(chart: GadFloorChartSchedule | null): number | null {
  if (!chart) return null;
  if (typeof chart.travelSumMm === 'number' && Number.isFinite(chart.travelSumMm) && chart.travelSumMm > 0) {
    return chart.travelSumMm;
  }
  let sum = 0;
  let hasDist = false;
  for (const s of chart.stops) {
    if (typeof s.floorDistanceMm === 'number' && Number.isFinite(s.floorDistanceMm) && s.floorDistanceMm > 0) {
      sum += s.floorDistanceMm;
      hasDist = true;
    }
  }
  return hasDist ? sum : null;
}

export interface FloorChartDiffOptions {
  slSheetCode?: string | null;
  appSheetCode?: string | null;
  gSheetTravelMmSl?: number | null;
  gSheetTravelMmApproved?: number | null;
  gSheetStopsSl?: number | null;
  gSheetStopsApproved?: number | null;
}

export function buildFloorDiffForLift(
  elevatorId: string,
  slChart: GadFloorChartSchedule | null,
  appChart: GadFloorChartSchedule | null,
  options?: FloorChartDiffOptions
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
        travelSumMmSl: null,
        travelSumMmApproved: null,
        diffCount: 0,
        rows: [],
      },
      findings: [],
    };
  }

  const sheetCodeLabel = options?.slSheetCode ?? options?.appSheetCode ?? 'Floor Chart';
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
      sheetCode: sheetCodeLabel,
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

  const normSide = (v: string | null | undefined): string => {
    const c = (v ?? '').trim().toUpperCase();
    return !c || c === 'N' || c === '-' || c === '—' ? '' : c;
  };

  type StopPair = { sl?: (typeof slStops)[number]; app?: (typeof appStops)[number]; sortFloorNo: number };
  const slUniqueMarks =
    slStops.length > 0 &&
    new Set(slStops.map((s) => normalizeText(s.floorMark))).size === slStops.length;
  const appUniqueMarks =
    appStops.length > 0 &&
    new Set(appStops.map((a) => normalizeText(a.floorMark))).size === appStops.length;
  const alignByFloorMark =
    slStops.length !== appStops.length && slUniqueMarks && appUniqueMarks;

  const stopEntries: Array<[number, StopPair]> = [];
  if (alignByFloorMark) {
    const byMark = new Map<string, StopPair>();
    for (const a of appStops) {
      const mKey = normalizeText(a.floorMark);
      if (!mKey) continue;
      byMark.set(mKey, { ...(byMark.get(mKey) ?? { sortFloorNo: a.floorNo ?? 0 }), app: a, sortFloorNo: a.floorNo ?? 0 });
    }
    for (const s of slStops) {
      const mKey = normalizeText(s.floorMark);
      if (!mKey) continue;
      const existing = byMark.get(mKey);
      byMark.set(mKey, {
        ...(existing ?? { sortFloorNo: s.floorNo ?? 0 }),
        sl: s,
        sortFloorNo: existing?.app?.floorNo ?? s.floorNo ?? existing?.sortFloorNo ?? 0,
      });
    }
    const sorted = Array.from(byMark.values()).sort((x, y) => y.sortFloorNo - x.sortFloorNo);
    for (const item of sorted) {
      stopEntries.push([item.sortFloorNo, item]);
    }
  } else {
    const byFloorNo = new Map<
      number,
      { sl?: (typeof slStops)[number]; app?: (typeof appStops)[number]; sortFloorNo: number }
    >();
    for (const s of slStops) {
      if (s.floorNo !== null) {
        byFloorNo.set(s.floorNo, { ...(byFloorNo.get(s.floorNo) ?? { sortFloorNo: s.floorNo }), sl: s, sortFloorNo: s.floorNo });
      }
    }
    for (const a of appStops) {
      if (a.floorNo !== null) {
        byFloorNo.set(a.floorNo, { ...(byFloorNo.get(a.floorNo) ?? { sortFloorNo: a.floorNo }), app: a, sortFloorNo: a.floorNo });
      }
    }
    const sortedFloorNos = Array.from(byFloorNo.keys()).sort((a, b) => b - a);
    for (const fno of sortedFloorNos) {
      stopEntries.push([fno, byFloorNo.get(fno)!]);
    }
  }

  const rows: GadFloorDiffCell[] = [];
  let diffCount = 0;
  const seenFindingIds = new Set<string>();

  for (let idx = 0; idx < stopEntries.length; idx += 1) {
    const [fno, pair] = stopEntries[idx];
    const s = pair.sl;
    const a = pair.app;
    const reasons: string[] = [];
    let rowClass: GadMs2Classification | null = null;

    if (!s || !a) {
      reasons.push(!s ? 'Extra stop in Approved Floor Chart' : 'Stop missing in Approved Floor Chart');
      rowClass = 'SUPPLY_LINE_IMPACT';
    } else {
      if (s.floorDistanceMm !== null && a.floorDistanceMm !== null && s.floorDistanceMm !== a.floorDistanceMm) {
        reasons.push(`Interfloor height ${s.floorDistanceMm} mm → ${a.floorDistanceMm} mm`);
        rowClass = 'SUPPLY_LINE_IMPACT';
      } else if ((s.floorDistanceMm === null) !== (a.floorDistanceMm === null)) {
        reasons.push(`Interfloor height missing on ${a.floorDistanceMm === null ? 'Approved' : 'SL'} — verify`);
        if (!rowClass) rowClass = 'REQUIRES_ENGINEERING_REVIEW';
      }
      if (s.distanceVerification === 'NEEDS_VERIFICATION' || a.distanceVerification === 'NEEDS_VERIFICATION') {
        reasons.push('Interfloor height OCR flagged NEEDS_VERIFICATION');
        if (!rowClass) rowClass = 'REQUIRES_ENGINEERING_REVIEW';
      }
      if (normSide(s.serviceSideA) !== normSide(a.serviceSideA)) {
        reasons.push(`Side A ${s.serviceSideA ?? '—'} → ${a.serviceSideA ?? '—'}`);
        rowClass = 'SUPPLY_LINE_IMPACT';
      }
      if (normSide(s.serviceSideC) !== normSide(a.serviceSideC)) {
        reasons.push(`Side C ${s.serviceSideC ?? '—'} → ${a.serviceSideC ?? '—'}`);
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
      const baseId = `fc-${elevatorId}-f${fno}`;
      const findingId = seenFindingIds.has(baseId) ? `${baseId}-r${idx}` : baseId;
      seenFindingIds.add(findingId);

      findings.push({
        findingId,
        layer: 'FLOOR_CHART_DIFF',
        classification: rowClass ?? 'REQUIRES_ENGINEERING_REVIEW',
        elevatorIds: [elevatorId],
        sheetCategory: 'FLOOR_CHART',
        sheetCode: sheetCodeLabel,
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

  const travelSumMmSl = computeTravelSumMm(slChart);
  const travelSumMmApproved = computeTravelSumMm(appChart);
  const hasSlImpactRow = findings.some((f) => f.classification === 'SUPPLY_LINE_IMPACT');

  if (
    travelSumMmSl !== null &&
    travelSumMmApproved !== null &&
    travelSumMmSl !== travelSumMmApproved &&
    !hasSlImpactRow
  ) {
    findings.push({
      findingId: `fc-travel-sum-${elevatorId}`,
      layer: 'FLOOR_CHART_DIFF',
      classification: 'SUPPLY_LINE_IMPACT',
      elevatorIds: [elevatorId],
      sheetCategory: 'FLOOR_CHART',
      sheetCode: sheetCodeLabel,
      slPageNumber: slChart?.sourcePage ?? null,
      approvedPageNumber: appChart?.sourcePage ?? null,
      parameterKey: 'floor_chart_travel_sum',
      title: `Floor Chart Travel Sum Mismatch (${elevatorId})`,
      slValue: `${travelSumMmSl} mm`,
      approvedValue: `${travelSumMmApproved} mm`,
      rationale: `Floor Chart interfloor height sum differs: SL ${travelSumMmSl} mm vs Approved ${travelSumMmApproved} mm.`,
      slCropFilename: null,
      approvedCropFilename: null,
      similarToExpanded: false,
      signOff: null,
    });
  }

  if (
    travelSumMmSl !== null &&
    options?.gSheetTravelMmSl != null &&
    Math.abs(travelSumMmSl - options.gSheetTravelMmSl) > 5
  ) {
    findings.push({
      findingId: `fc-travel-vs-g-sl-${elevatorId}`,
      layer: 'FLOOR_CHART_DIFF',
      classification: 'REQUIRES_ENGINEERING_REVIEW',
      elevatorIds: [elevatorId],
      sheetCategory: 'FLOOR_CHART',
      sheetCode: options.slSheetCode ?? sheetCodeLabel,
      slPageNumber: slChart?.sourcePage ?? null,
      approvedPageNumber: null,
      parameterKey: 'floor_chart_vs_g_travel_sl',
      title: `SL Floor Chart Travel Sum (${travelSumMmSl} mm) ≠ G-Sheet Travel (${options.gSheetTravelMmSl} mm)`,
      slValue: `${travelSumMmSl} mm`,
      approvedValue: `${options.gSheetTravelMmSl} mm`,
      rationale: `SL Floor Chart interfloor travel sum (${travelSumMmSl} mm) does not match SL G-Sheet Travel (${options.gSheetTravelMmSl} mm); verify Floor Chart extraction.`,
      slCropFilename: null,
      approvedCropFilename: null,
      similarToExpanded: false,
      signOff: null,
    });
  }

  if (
    travelSumMmApproved !== null &&
    options?.gSheetTravelMmApproved != null &&
    Math.abs(travelSumMmApproved - options.gSheetTravelMmApproved) > 5
  ) {
    findings.push({
      findingId: `fc-travel-vs-g-app-${elevatorId}`,
      layer: 'FLOOR_CHART_DIFF',
      classification: 'REQUIRES_ENGINEERING_REVIEW',
      elevatorIds: [elevatorId],
      sheetCategory: 'FLOOR_CHART',
      sheetCode: options.appSheetCode ?? sheetCodeLabel,
      slPageNumber: null,
      approvedPageNumber: appChart?.sourcePage ?? null,
      parameterKey: 'floor_chart_vs_g_travel_app',
      title: `Approved Floor Chart Travel Sum (${travelSumMmApproved} mm) ≠ G-Sheet Travel (${options.gSheetTravelMmApproved} mm)`,
      slValue: `${options.gSheetTravelMmApproved} mm`,
      approvedValue: `${travelSumMmApproved} mm`,
      rationale: `Approved Floor Chart interfloor travel sum (${travelSumMmApproved} mm) does not match Approved G-Sheet Travel (${options.gSheetTravelMmApproved} mm); verify Floor Chart extraction.`,
      slCropFilename: null,
      approvedCropFilename: null,
      similarToExpanded: false,
      signOff: null,
    });
  }

  if (
    slStops.length > 0 &&
    options?.gSheetStopsSl != null &&
    slStops.length !== options.gSheetStopsSl
  ) {
    findings.push({
      findingId: `fc-stops-vs-g-sl-${elevatorId}`,
      layer: 'FLOOR_CHART_DIFF',
      classification: 'REQUIRES_ENGINEERING_REVIEW',
      elevatorIds: [elevatorId],
      sheetCategory: 'FLOOR_CHART',
      sheetCode: options.slSheetCode ?? sheetCodeLabel,
      slPageNumber: slChart?.sourcePage ?? null,
      approvedPageNumber: null,
      parameterKey: 'floor_chart_vs_g_stops_sl',
      title: `SL Floor Chart Stops (${slStops.length}) ≠ G-Sheet Stops (${options.gSheetStopsSl})`,
      slValue: `${slStops.length} stops`,
      approvedValue: `${options.gSheetStopsSl} stops`,
      rationale: `SL Floor Chart stop count (${slStops.length}) differs from SL G-Sheet stop count (${options.gSheetStopsSl}); verify missing or extra rows.`,
      slCropFilename: null,
      approvedCropFilename: null,
      similarToExpanded: false,
      signOff: null,
    });
  }

  if (
    appStops.length > 0 &&
    options?.gSheetStopsApproved != null &&
    appStops.length !== options.gSheetStopsApproved
  ) {
    findings.push({
      findingId: `fc-stops-vs-g-app-${elevatorId}`,
      layer: 'FLOOR_CHART_DIFF',
      classification: 'REQUIRES_ENGINEERING_REVIEW',
      elevatorIds: [elevatorId],
      sheetCategory: 'FLOOR_CHART',
      sheetCode: options.appSheetCode ?? sheetCodeLabel,
      slPageNumber: null,
      approvedPageNumber: appChart?.sourcePage ?? null,
      parameterKey: 'floor_chart_vs_g_stops_app',
      title: `Approved Floor Chart Stops (${appStops.length}) ≠ G-Sheet Stops (${options.gSheetStopsApproved})`,
      slValue: `${options.gSheetStopsApproved} stops`,
      approvedValue: `${appStops.length} stops`,
      rationale: `Approved Floor Chart stop count (${appStops.length}) differs from Approved G-Sheet stop count (${options.gSheetStopsApproved}); verify missing or extra rows.`,
      slCropFilename: null,
      approvedCropFilename: null,
      similarToExpanded: false,
      signOff: null,
    });
  }

  return {
    matrix: {
      elevatorId,
      slSourcePage: slChart?.sourcePage ?? null,
      approvedSourcePage: appChart?.sourcePage ?? null,
      totalStopsSl: slStops.length,
      totalStopsApproved: appStops.length,
      travelSumMmSl,
      travelSumMmApproved,
      diffCount,
      rows,
    },
    findings,
  };
}
