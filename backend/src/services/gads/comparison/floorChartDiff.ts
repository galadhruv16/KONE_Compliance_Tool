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

export function computeTravelSumMm(chart: GadFloorChartSchedule | null): number | null {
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
  gSheetFloorsSl?: number | null;
  gSheetFloorsApproved?: number | null;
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
  const emitPerStopFindings = Boolean(slChart && appChart);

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
  } else if (!slChart && appChart) {
    findings.push({
      findingId: `fc-missing-sl-${elevatorId}`,
      layer: 'FLOOR_CHART_DIFF',
      classification: 'REQUIRES_ENGINEERING_REVIEW',
      elevatorIds: [elevatorId],
      sheetCategory: 'FLOOR_CHART',
      sheetCode: sheetCodeLabel,
      slPageNumber: null,
      approvedPageNumber: appChart.sourcePage,
      parameterKey: 'floor_chart_coverage',
      title: `Missing Supply-Line Floor Chart (${elevatorId})`,
      slValue: null,
      approvedValue: `${appChart.totalRows} stops on Approved p${appChart.sourcePage}`,
      rationale: 'Customer-Approved Floor Chart has no matching Supply-Line schedule for this elevator.',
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

  const hasSideColumn = (
    chart: GadFloorChartSchedule | null,
    side: 'A' | 'C'
  ): boolean => {
    if (!chart) return false;
    const explicit = side === 'A' ? chart.hasSideAColumn : chart.hasSideCColumn;
    if (typeof explicit === 'boolean') return explicit;
    return chart.stops.some((st) => {
      const raw = side === 'A' ? st.serviceSideA : st.serviceSideC;
      const ver = side === 'A' ? st.sideAVerification : st.sideCVerification;
      return (raw ?? '').trim() !== '' || ver === 'NEEDS_VERIFICATION';
    });
  };

  const slHasA = hasSideColumn(slChart, 'A');
  const appHasA = hasSideColumn(appChart, 'A');
  const slHasC = hasSideColumn(slChart, 'C');
  const appHasC = hasSideColumn(appChart, 'C');

  // FC6: When one sheet shows both A & C columns and the other shows only a single column
  // (A-only or C-only, on either SL or Approved), skip comparing the omitted column if the
  // 2-column sheet has zero served and zero unverified entries on that omitted side.
  // If the 2-column sheet DOES have a served opening (e.g. X/M/E) or unverified OCR cell
  // on the omitted side, still compare it so real entrance changes are never missed.
  const shouldCompareSideColumn = (
    slPresent: boolean,
    appPresent: boolean,
    side: 'A' | 'C'
  ): boolean => {
    if (slPresent && appPresent) return true;
    if (!slPresent && !appPresent) return false;
    const presentStops = slPresent ? slStops : appStops;
    return presentStops.some((st) => {
      const raw = side === 'A' ? st.serviceSideA : st.serviceSideC;
      const ver = side === 'A' ? st.sideAVerification : st.sideCVerification;
      return normSide(raw) !== '' || ver === 'NEEDS_VERIFICATION';
    });
  };

  const compareSideA = shouldCompareSideColumn(slHasA, appHasA, 'A');
  const compareSideC = shouldCompareSideColumn(slHasC, appHasC, 'C');

  const formatStopSummary = (st: (typeof slStops)[number]): string => {
    const parts = [`Mark=${st.floorMark}`];
    if (compareSideA || (st.serviceSideA ?? '').trim() !== '') {
      parts.push(`A=${st.serviceSideA ?? '—'}`);
    }
    if (compareSideC) {
      parts.push(`C=${st.serviceSideC ?? '—'}`);
    }
    parts.push(`Dist=${st.floorDistanceMm ?? '—'}mm`);
    return parts.join(', ');
  };

  type StopPair = { sl?: (typeof slStops)[number]; app?: (typeof appStops)[number]; sortFloorNo: number };
  const slUniqueMarks =
    slStops.length > 0 &&
    new Set(slStops.map((s) => normalizeText(s.floorMark))).size === slStops.length;
  const appUniqueMarks =
    appStops.length > 0 &&
    new Set(appStops.map((a) => normalizeText(a.floorMark))).size === appStops.length;
  const slFloorNoList = slStops.map((s) => s.floorNo).filter((n): n is number => n !== null);
  const appFloorNoList = appStops.map((a) => a.floorNo).filter((n): n is number => n !== null);
  const slFloorNoSet = new Set(slFloorNoList);
  const appFloorNoSet = new Set(appFloorNoList);
  const hasCleanFloorNos =
    slFloorNoList.length === slStops.length &&
    appFloorNoList.length === appStops.length &&
    slFloorNoSet.size === slStops.length &&
    appFloorNoSet.size === appStops.length;
  const floorNoSetsMatch =
    slFloorNoSet.size === appFloorNoSet.size &&
    Array.from(slFloorNoSet).every((n) => appFloorNoSet.has(n));
  const slMarkSet = new Set(
    slStops.map((s) => normalizeText(s.floorMark)).filter(Boolean)
  );
  const appMarkSet = new Set(
    appStops.map((a) => normalizeText(a.floorMark)).filter(Boolean)
  );
  let markOverlap = 0;
  for (const m of slMarkSet) {
    if (appMarkSet.has(m)) markOverlap += 1;
  }
  const hasGoodMarkOverlap =
    slMarkSet.size > 0 &&
    appMarkSet.size > 0 &&
    markOverlap >= Math.ceil(Math.min(slMarkSet.size, appMarkSet.size) * 0.5);
  const alignByFloorMark =
    slUniqueMarks &&
    appUniqueMarks &&
    (slStops.length !== appStops.length ||
      (hasCleanFloorNos && !floorNoSetsMatch && hasGoodMarkOverlap));

  const stopEntries: Array<[number, StopPair]> = [];
  const integrityIssues: string[] = [];
  if (alignByFloorMark) {
    const byMark = new Map<string, StopPair>();
    let appBlankMarks = 0;
    let slBlankMarks = 0;
    for (const a of appStops) {
      const mKey = normalizeText(a.floorMark);
      if (!mKey) {
        appBlankMarks += 1;
        continue;
      }
      byMark.set(mKey, { ...(byMark.get(mKey) ?? { sortFloorNo: a.floorNo ?? 0 }), app: a, sortFloorNo: a.floorNo ?? 0 });
    }
    for (const s of slStops) {
      const mKey = normalizeText(s.floorMark);
      if (!mKey) {
        slBlankMarks += 1;
        continue;
      }
      const existing = byMark.get(mKey);
      byMark.set(mKey, {
        ...(existing ?? { sortFloorNo: s.floorNo ?? 0 }),
        sl: s,
        sortFloorNo: existing?.app?.floorNo ?? s.floorNo ?? existing?.sortFloorNo ?? 0,
      });
    }
    if (slBlankMarks > 0) {
      integrityIssues.push(`SL: ${slBlankMarks} blank floorMark stop(s)`);
    }
    if (appBlankMarks > 0) {
      integrityIssues.push(`Approved: ${appBlankMarks} blank floorMark stop(s)`);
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
    const seenSlFloorNos = new Set<number>();
    const seenAppFloorNos = new Set<number>();
    let slNullFloorNos = 0;
    let appNullFloorNos = 0;
    let slDupFloorNos = 0;
    let appDupFloorNos = 0;
    for (const s of slStops) {
      if (s.floorNo !== null) {
        if (seenSlFloorNos.has(s.floorNo)) {
          slDupFloorNos += 1;
        } else {
          seenSlFloorNos.add(s.floorNo);
        }
        byFloorNo.set(s.floorNo, { ...(byFloorNo.get(s.floorNo) ?? { sortFloorNo: s.floorNo }), sl: s, sortFloorNo: s.floorNo });
      } else {
        slNullFloorNos += 1;
      }
    }
    for (const a of appStops) {
      if (a.floorNo !== null) {
        if (seenAppFloorNos.has(a.floorNo)) {
          appDupFloorNos += 1;
        } else {
          seenAppFloorNos.add(a.floorNo);
        }
        byFloorNo.set(a.floorNo, { ...(byFloorNo.get(a.floorNo) ?? { sortFloorNo: a.floorNo }), app: a, sortFloorNo: a.floorNo });
      } else {
        appNullFloorNos += 1;
      }
    }
    if (slDupFloorNos > 0) {
      integrityIssues.push(`SL: ${slDupFloorNos} duplicate floorNo collision(s)`);
    }
    if (appDupFloorNos > 0) {
      integrityIssues.push(`Approved: ${appDupFloorNos} duplicate floorNo collision(s)`);
    }
    if (slNullFloorNos > 0) {
      integrityIssues.push(`SL: ${slNullFloorNos} null floorNo stop(s)`);
    }
    if (appNullFloorNos > 0) {
      integrityIssues.push(`Approved: ${appNullFloorNos} null floorNo stop(s)`);
    }
    const sortedFloorNos = Array.from(byFloorNo.keys()).sort((a, b) => b - a);
    for (const fno of sortedFloorNos) {
      stopEntries.push([fno, byFloorNo.get(fno)!]);
    }
  }

  if (integrityIssues.length > 0) {
    findings.push({
      findingId: `fc-integrity-${elevatorId}`,
      layer: 'FLOOR_CHART_DIFF',
      classification: 'REQUIRES_ENGINEERING_REVIEW',
      elevatorIds: [elevatorId],
      sheetCategory: 'FLOOR_CHART',
      sheetCode: sheetCodeLabel,
      slPageNumber: slChart?.sourcePage ?? null,
      approvedPageNumber: appChart?.sourcePage ?? null,
      parameterKey: 'floor_chart_stop_integrity',
      title: `Floor Chart Stop Integrity Anomaly (${elevatorId})`,
      slValue: slChart ? `${slStops.length} stops` : null,
      approvedValue: appChart ? `${appStops.length} stops` : null,
      rationale: `Floor Chart contains ambiguous or unkeyed stop entries (${integrityIssues.join('; ')}); verify schedule rows manually.`,
      slCropFilename: null,
      approvedCropFilename: null,
      similarToExpanded: false,
      signOff: null,
    });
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

      if (compareSideA && normSide(s.serviceSideA) !== normSide(a.serviceSideA)) {
        reasons.push(`Side A ${s.serviceSideA ?? '—'} → ${a.serviceSideA ?? '—'}`);
        rowClass = 'SUPPLY_LINE_IMPACT';
      }

      if (compareSideC && normSide(s.serviceSideC) !== normSide(a.serviceSideC)) {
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
      if (emitPerStopFindings) {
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
          slValue: s ? formatStopSummary(s) : 'Missing',
          approvedValue: a ? formatStopSummary(a) : 'Missing',
          rationale: reasons.join('; '),
          slCropFilename: null,
          approvedCropFilename: null,
          similarToExpanded: false,
          signOff: null,
        });
      }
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

  const bothChartsMatchCleanly =
    Boolean(slChart && appChart) &&
    diffCount === 0 &&
    slStops.length === appStops.length &&
    travelSumMmSl === travelSumMmApproved;
  const gTravelMatches =
    options?.gSheetTravelMmSl === options?.gSheetTravelMmApproved;
  const gFloorsStopsMatches =
    options?.gSheetFloorsSl === options?.gSheetFloorsApproved &&
    options?.gSheetStopsSl === options?.gSheetStopsApproved;

  if (
    travelSumMmSl !== null &&
    options?.gSheetTravelMmSl != null &&
    Math.abs(travelSumMmSl - options.gSheetTravelMmSl) > 5 &&
    !(bothChartsMatchCleanly && gTravelMatches)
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
      title: `SL Floor Chart Travel Sum (${travelSumMmSl} mm) ≠ SL G-Sheet Travel (${options.gSheetTravelMmSl} mm)`,
      slValue: `${travelSumMmSl} mm (G-Sheet: ${options.gSheetTravelMmSl} mm)`,
      approvedValue: travelSumMmApproved !== null ? `${travelSumMmApproved} mm` : null,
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
    Math.abs(travelSumMmApproved - options.gSheetTravelMmApproved) > 5 &&
    !(bothChartsMatchCleanly && gTravelMatches)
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
      title: `Approved Floor Chart Travel Sum (${travelSumMmApproved} mm) ≠ Approved G-Sheet Travel (${options.gSheetTravelMmApproved} mm)`,
      slValue: travelSumMmSl !== null ? `${travelSumMmSl} mm` : null,
      approvedValue: `${travelSumMmApproved} mm (G-Sheet: ${options.gSheetTravelMmApproved} mm)`,
      rationale: `Approved Floor Chart interfloor travel sum (${travelSumMmApproved} mm) does not match Approved G-Sheet Travel (${options.gSheetTravelMmApproved} mm); verify Floor Chart extraction.`,
      slCropFilename: null,
      approvedCropFilename: null,
      similarToExpanded: false,
      signOff: null,
    });
  }

  const countServedStops = (stops: typeof slStops): number => {
    const hasAnySideToken = stops.some(
      (st) => (st.serviceSideA ?? '').trim() !== '' || (st.serviceSideC ?? '').trim() !== ''
    );
    if (!hasAnySideToken) return stops.length;
    return stops.filter(
      (st) => normSide(st.serviceSideA) !== '' || normSide(st.serviceSideC) !== ''
    ).length;
  };

  if (
    slStops.length > 0 &&
    options?.gSheetFloorsSl != null &&
    slStops.length !== options.gSheetFloorsSl &&
    !(bothChartsMatchCleanly && gFloorsStopsMatches)
  ) {
    findings.push({
      findingId: `fc-floors-vs-g-sl-${elevatorId}`,
      layer: 'FLOOR_CHART_DIFF',
      classification: 'REQUIRES_ENGINEERING_REVIEW',
      elevatorIds: [elevatorId],
      sheetCategory: 'FLOOR_CHART',
      sheetCode: options.slSheetCode ?? sheetCodeLabel,
      slPageNumber: slChart?.sourcePage ?? null,
      approvedPageNumber: null,
      parameterKey: 'floor_chart_vs_g_floors_sl',
      title: `SL Floor Chart Floors (${slStops.length}) ≠ SL G-Sheet Floors (${options.gSheetFloorsSl})`,
      slValue: `${slStops.length} floors (G-Sheet: ${options.gSheetFloorsSl})`,
      approvedValue: appStops.length > 0 ? `${appStops.length} floors` : null,
      rationale: `SL Floor Chart total floor row count (${slStops.length}) differs from SL G-Sheet floor count (${options.gSheetFloorsSl}); verify missing or extra rows.`,
      slCropFilename: null,
      approvedCropFilename: null,
      similarToExpanded: false,
      signOff: null,
    });
  }

  const slServedStops = countServedStops(slStops);
  if (
    slStops.length > 0 &&
    options?.gSheetStopsSl != null &&
    slServedStops !== options.gSheetStopsSl &&
    !(bothChartsMatchCleanly && gFloorsStopsMatches)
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
      title: `SL Floor Chart Served Stops (${slServedStops}) ≠ SL G-Sheet Stops (${options.gSheetStopsSl})`,
      slValue: `${slServedStops} stops (G-Sheet: ${options.gSheetStopsSl})`,
      approvedValue: appStops.length > 0 ? `${countServedStops(appStops)} stops` : null,
      rationale: `SL Floor Chart served stop count (${slServedStops} of ${slStops.length} floors) differs from SL G-Sheet stop count (${options.gSheetStopsSl}); verify missing, extra, or non-served rows.`,
      slCropFilename: null,
      approvedCropFilename: null,
      similarToExpanded: false,
      signOff: null,
    });
  }

  if (
    appStops.length > 0 &&
    options?.gSheetFloorsApproved != null &&
    appStops.length !== options.gSheetFloorsApproved &&
    !(bothChartsMatchCleanly && gFloorsStopsMatches)
  ) {
    findings.push({
      findingId: `fc-floors-vs-g-app-${elevatorId}`,
      layer: 'FLOOR_CHART_DIFF',
      classification: 'REQUIRES_ENGINEERING_REVIEW',
      elevatorIds: [elevatorId],
      sheetCategory: 'FLOOR_CHART',
      sheetCode: options.appSheetCode ?? sheetCodeLabel,
      slPageNumber: null,
      approvedPageNumber: appChart?.sourcePage ?? null,
      parameterKey: 'floor_chart_vs_g_floors_app',
      title: `Approved Floor Chart Floors (${appStops.length}) ≠ Approved G-Sheet Floors (${options.gSheetFloorsApproved})`,
      slValue: slStops.length > 0 ? `${slStops.length} floors` : null,
      approvedValue: `${appStops.length} floors (G-Sheet: ${options.gSheetFloorsApproved})`,
      rationale: `Approved Floor Chart total floor row count (${appStops.length}) differs from Approved G-Sheet floor count (${options.gSheetFloorsApproved}); verify missing or extra rows.`,
      slCropFilename: null,
      approvedCropFilename: null,
      similarToExpanded: false,
      signOff: null,
    });
  }

  const appServedStops = countServedStops(appStops);
  if (
    appStops.length > 0 &&
    options?.gSheetStopsApproved != null &&
    appServedStops !== options.gSheetStopsApproved &&
    !(bothChartsMatchCleanly && gFloorsStopsMatches)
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
      title: `Approved Floor Chart Served Stops (${appServedStops}) ≠ Approved G-Sheet Stops (${options.gSheetStopsApproved})`,
      slValue: slStops.length > 0 ? `${slServedStops} stops` : null,
      approvedValue: `${appServedStops} stops (G-Sheet: ${options.gSheetStopsApproved})`,
      rationale: `Approved Floor Chart served stop count (${appServedStops} of ${appStops.length} floors) differs from Approved G-Sheet stop count (${options.gSheetStopsApproved}); verify missing, extra, or non-served rows.`,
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
