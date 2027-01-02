import {
  GadComparisonFinding,
  GadElevatorFloorDiffMatrix,
  GadPageDiscovery,
  GadProjectComparisonResult,
  GadProjectExtractionData,
  GadProjectMapping,
  GadProjectRedlineData,
} from '../../types/gad.js';
import { buildProjectActionSummary } from './comparison/actionSummaryBuilder.js';
import {
  buildElevatorComparisonTables,
  recomputeTableCounts,
} from './comparison/elevatorTableBuilder.js';
import {
  buildFloorDiffForLift,
  selectFloorChartForLift,
} from './comparison/floorChartDiff.js';
import { buildLayer3MarkupAndCoverageDiffs } from './comparison/markupCoverageDiff.js';
import {
  classifyMarkupTextMs2,
  classifySpecKeyMs2,
  computeVerdictFromFindings,
} from './comparison/ms2Classifier.js';
import { runPhysicsInvariantAudit } from './comparison/physicsAudit.js';
import { buildLayer1SpecDiffs } from './comparison/specDiff.js';
import { getRulePack } from './rulePack.js';

export { classifyMarkupTextMs2, classifySpecKeyMs2, computeVerdictFromFindings };

function resolveRootInheritanceTarget(
  liftId: string,
  inheritanceMap: Map<string, string>
): string | null {
  const visited = new Set<string>([liftId]);
  let current = inheritanceMap.get(liftId);
  while (current) {
    if (visited.has(current)) {
      // Break circular Similar-To chains safely
      return null;
    }
    visited.add(current);
    const next = inheritanceMap.get(current);
    if (!next) {
      return current;
    }
    current = next;
  }
  return null;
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

  const rawInheritanceMap = new Map<string, string>();
  for (const elev of mapping.elevators) {
    if (elev.similarToElevatorId && elev.similarToElevatorId !== elev.elevatorId) {
      rawInheritanceMap.set(elev.elevatorId, elev.similarToElevatorId);
    }
  }
  for (const disc of [...approvedDiscovery, ...slDiscovery]) {
    for (const rule of disc.similarToRules) {
      if (!rule.primaryLiftId) continue;
      for (const coveredId of rule.coveredLiftIds) {
        if (coveredId !== rule.primaryLiftId && !rawInheritanceMap.has(coveredId)) {
          rawInheritanceMap.set(coveredId, rule.primaryLiftId);
        }
      }
    }
  }

  const inheritanceMap = new Map<string, string>();
  for (const liftId of rawInheritanceMap.keys()) {
    const resolved = resolveRootInheritanceTarget(liftId, rawInheritanceMap);
    if (resolved && resolved !== liftId) {
      inheritanceMap.set(liftId, resolved);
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

  const specDiffFindings = buildLayer1SpecDiffs({
    mapping,
    extraction,
    hydratedElevators,
    inheritanceMap,
    slDiscovery,
    approvedDiscovery,
  });

  const elevatorTables = buildElevatorComparisonTables({
    mapping,
    extraction,
    hydratedElevators,
    inheritanceMap,
    specDiffFindings,
    slDiscovery,
    approvedDiscovery,
  });

  const gTravelByLift = new Map<string, { sl: number | null; app: number | null }>();
  const gSheetFloorsStopsByLift = new Map<
    string,
    { floorsSl: number | null; floorsApp: number | null; stopsSl: number | null; stopsApp: number | null }
  >();
  const parseMm = (raw: string | null): number | null => {
    if (!raw) return null;
    const cleaned = raw.replace(/(\d),(?=\d{3}\b)/g, '$1');
    const m = cleaned.match(/(\d+(?:\.\d+)?)\s*(mm|m)?/i);
    if (!m) return null;
    const n = Number.parseFloat(m[1]);
    if (!Number.isFinite(n)) return null;
    if (m[2]?.toLowerCase() === 'm') return Math.round(n * 1000);
    if (!m[2] && n > 0 && n < 1000) return Math.round(n * 1000);
    return Math.round(n);
  };
  const parseFloorsAndStops = (
    raw: string | null
  ): { floors: number | null; stops: number | null } => {
    if (!raw) return { floors: null, stops: null };
    const slash = raw.match(/(\d+)\s*(?:floors?)?\s*\/\s*(\d+)/i);
    if (slash) {
      return {
        floors: Number.parseInt(slash[1]!, 10),
        stops: Number.parseInt(slash[2]!, 10),
      };
    }
    const pure = raw.match(/^\s*(\d+)\b/);
    return { floors: null, stops: pure ? Number.parseInt(pure[1]!, 10) : null };
  };
  for (const tbl of elevatorTables) {
    const travelRow = tbl.rows.find(
      (r) => r.section === 'G_SHEET_CORE' && r.parameterKey === 'travel'
    );
    gTravelByLift.set(tbl.elevatorId, {
      sl: parseMm(travelRow?.slValue ?? null),
      app: parseMm(travelRow?.approvedValue ?? null),
    });
    const stopsRow = tbl.rows.find(
      (r) => r.section === 'G_SHEET_CORE' && r.parameterKey === 'floors_stops'
    );
    const parsedSl = parseFloorsAndStops(stopsRow?.slValue ?? null);
    const parsedApp = parseFloorsAndStops(stopsRow?.approvedValue ?? null);
    gSheetFloorsStopsByLift.set(tbl.elevatorId, {
      floorsSl: parsedSl.floors,
      floorsApp: parsedApp.floors,
      stopsSl: parsedSl.stops,
      stopsApp: parsedApp.stops,
    });
  }

  const slSheetCodeByPage = new Map(
    extraction.slPages.map((p) => [p.pageNumber, p.sheetCode])
  );
  const appSheetCodeByPage = new Map(
    extraction.approvedPages.map((p) => [p.pageNumber, p.sheetCode])
  );

  for (const liftId of hydratedElevators) {
    const inheritedFrom = inheritanceMap.get(liftId) ?? null;
    const slChart = selectFloorChartForLift(extraction.slPages, liftId, inheritedFrom);
    const appChart = selectFloorChartForLift(extraction.approvedPages, liftId, inheritedFrom);
    const gTrav = gTravelByLift.get(liftId);
    const gFs = gSheetFloorsStopsByLift.get(liftId);
    const slChartSheetCode = slChart ? (slSheetCodeByPage.get(slChart.sourcePage) ?? null) : null;
    const appChartSheetCode = appChart ? (appSheetCodeByPage.get(appChart.sourcePage) ?? null) : null;
    const fcDiff = buildFloorDiffForLift(liftId, slChart, appChart, {
      slSheetCode: slChartSheetCode,
      appSheetCode: appChartSheetCode,
      gSheetTravelMmSl: gTrav?.sl ?? null,
      gSheetTravelMmApproved: gTrav?.app ?? null,
      gSheetFloorsSl: gFs?.floorsSl ?? null,
      gSheetFloorsApproved: gFs?.floorsApp ?? null,
      gSheetStopsSl: gFs?.stopsSl ?? null,
      gSheetStopsApproved: gFs?.stopsApp ?? null,
    });
    if (fcDiff.matrix.totalStopsSl > 0 || fcDiff.matrix.totalStopsApproved > 0) {
      floorDiffMatrices.push({
        ...fcDiff.matrix,
        gSheetTravelMmSl: gTrav?.sl ?? null,
        gSheetTravelMmApproved: gTrav?.app ?? null,
      });
    }
    findings.push(...fcDiff.findings);
  }

  findings.push(...specDiffFindings);

  const physicsAudit = runPhysicsInvariantAudit({
    extraction,
    elevatorTables,
    hydratedElevators,
    inheritanceMap,
  });
  if (physicsAudit.flaggedRowIds.size > 0) {
    for (let i = 0; i < elevatorTables.length; i += 1) {
      const tbl = elevatorTables[i]!;
      let touched = false;
      const updatedRows = tbl.rows.map((row) => {
        const note = physicsAudit.flaggedRowIds.get(row.rowId);
        if (!note || row.override) return row;
        touched = true;
        const physIds = physicsAudit.flaggedRowFindings.get(row.rowId) ?? [];
        const mergedPhysIds = Array.from(
          new Set([...(row.linkedPhysicsFindingIds ?? []), ...physIds])
        );
        // Preserve MISMATCH status so real differences are never downgraded to VERIFY.
        const nextStatus: typeof row.status = row.status === 'MISMATCH' ? 'MISMATCH' : 'VERIFY';
        return {
          ...row,
          status: nextStatus,
          verificationNote: row.verificationNote ? `${row.verificationNote}; ${note}` : note,
          linkedFindingId: row.linkedFindingId ?? mergedPhysIds[0] ?? null,
          ...(mergedPhysIds.length > 0 ? { linkedPhysicsFindingIds: mergedPhysIds } : {}),
        };
      });
      if (touched) {
        elevatorTables[i] = {
          ...tbl,
          rows: updatedRows,
          counts: recomputeTableCounts(updatedRows),
        };
      }
    }
  }
  findings.push(...physicsAudit.findings);

  const layer3Findings = buildLayer3MarkupAndCoverageDiffs({
    mapping,
    extraction,
    redlines,
    approvedDiscovery,
    hydratedElevators,
    existingCount: findings.length,
  });
  findings.push(...layer3Findings);

  const { findingCounts, ms2Verdict } = computeVerdictFromFindings(findings);
  const actionSummary = buildProjectActionSummary({
    hydratedElevators,
    similarToExpansions,
    elevatorTables,
    floorDiffMatrices,
    findings,
  });

  return {
    version: (input.previousVersion ?? 0) + 1,
    comparedAt: new Date().toISOString(),
    extractionVersion: extraction.version,
    redlineVersion: redlines?.version ?? null,
    rulePackVersion: getRulePack().version,
    ms2Verdict,
    findingCounts,
    hydratedElevators,
    similarToExpansions,
    findings,
    floorDiffMatrices,
    elevatorTables,
    actionSummary,
  };
}
