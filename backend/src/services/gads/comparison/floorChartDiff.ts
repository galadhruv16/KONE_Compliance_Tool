import {
  GadComparisonFinding,
  GadElevatorFloorDiffMatrix,
  GadFloorChartSchedule,
  GadFloorDiffCell,
  GadMs2Classification,
  GadPageExtractionResult,
} from '../../../types/gad.js';
import { normalizeText } from './specEquivalence.js';

export function selectFloorChartForLift(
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

  // Only fall back to un-scoped group charts (never match a chart explicitly scoped to unrelated lifts)
  const genericChart = allCharts.find((fc) => fc.elevatorIds.length === 0);
  return genericChart ?? null;
}

export function buildFloorDiffForLift(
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

  const collectBindingMeta = (chart: GadFloorChartSchedule | null | undefined) => {
    const map = new Map<string, boolean>();
    for (const fb of chart?.fixtureBindings ?? []) {
      const code = fb.deviceCode.trim().toUpperCase();
      if (!code) continue;
      const hasRange = Boolean((fb.sideA && fb.sideA.trim()) || (fb.sideC && fb.sideC.trim()));
      map.set(code, Boolean(map.get(code)) || hasRange);
    }
    return map;
  };
  const slBindingMeta = collectBindingMeta(slChart);
  const appBindingMeta = collectBindingMeta(appChart);
  const unreadableDeviceCodes = new Set<string>();
  for (const [code, slHasRange] of slBindingMeta.entries()) {
    if (appBindingMeta.has(code) && slHasRange !== appBindingMeta.get(code)) {
      unreadableDeviceCodes.add(code);
    }
  }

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
        reasons.push(`Slab distance ${s.floorDistanceMm} mm → ${a.floorDistanceMm} mm`);
        rowClass = 'SUPPLY_LINE_IMPACT';
      }
      if (normSide(s.serviceSideA) !== normSide(a.serviceSideA)) {
        reasons.push(`Side A ${s.serviceSideA ?? '—'} → ${a.serviceSideA ?? '—'}`);
        rowClass = 'SUPPLY_LINE_IMPACT';
      }
      if (normSide(s.serviceSideC) !== normSide(a.serviceSideC)) {
        reasons.push(`Side C ${s.serviceSideC ?? '—'} → ${a.serviceSideC ?? '—'}`);
        rowClass = 'SUPPLY_LINE_IMPACT';
      }
      const sDevs = [...s.landingDevices]
        .filter((d) => !unreadableDeviceCodes.has(d.trim().toUpperCase()))
        .sort()
        .join(',');
      const aDevs = [...a.landingDevices]
        .filter((d) => !unreadableDeviceCodes.has(d.trim().toUpperCase()))
        .sort()
        .join(',');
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
      const baseId = `fc-${elevatorId}-f${fno}`;
      const findingId = seenFindingIds.has(baseId) ? `${baseId}-r${idx}` : baseId;
      seenFindingIds.add(findingId);

      findings.push({
        findingId,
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
