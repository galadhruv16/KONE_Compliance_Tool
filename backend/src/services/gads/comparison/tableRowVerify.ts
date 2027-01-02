import type {
  GadComparisonFinding,
  GadElevatorComparisonTable,
  GadEngineerSignOff,
  GadFindingCounts,
  GadMs2Verdict,
  GadRowVerificationOverride,
  GadRowVerifyDecision,
} from '../../../types/gad.js';
import { recomputeTableCounts } from './elevatorTableBuilder.js';
import { computeVerdictFromFindings } from './ms2Classifier.js';

export interface TableRowVerifyInput {
  decision: GadRowVerifyDecision;
  correctedSlValue?: string | null;
  correctedApprovedValue?: string | null;
  comment?: string;
}

export interface TableRowVerifyOutcome {
  found: boolean;
  findings: GadComparisonFinding[];
  elevatorTables: GadElevatorComparisonTable[];
  ms2Verdict: GadMs2Verdict;
  findingCounts: GadFindingCounts;
}

/**
 * Sync elevator table rows after signing off a finding directly in the Findings view.
 * Handles both primary `linkedFindingId` and secondary `linkedPhysicsFindingIds` (DEC-011).
 */
export function syncElevatorTablesForFindingSignOff(
  tables: GadElevatorComparisonTable[] | undefined,
  findingId: string,
  signOff: GadEngineerSignOff,
  allFindings?: GadComparisonFinding[]
): GadElevatorComparisonTable[] | undefined {
  if (!tables || tables.length === 0) return tables;
  const findingsById = allFindings
    ? new Map(allFindings.map((f) => [f.findingId, f]))
    : null;

  let anyTableChanged = false;
  const updated = tables.map((tbl) => {
    let rowChanged = false;
    const nextRows = tbl.rows.map((row) => {
      const matchesPrimary = row.linkedFindingId === findingId;
      const matchesPhysics = Boolean(row.linkedPhysicsFindingIds?.includes(findingId));
      if (!matchesPrimary && !matchesPhysics) return row;

      // If this row references multiple findings (primary + physics), avoid falsely clearing
      // the row to MATCH while another referenced finding is still blocking/unresolved.
      if (findingsById && signOff.decision === 'CONFIRMED_LOCAL_ONLY') {
        const relatedIds = new Set<string>();
        if (row.linkedFindingId) relatedIds.add(row.linkedFindingId);
        for (const pid of row.linkedPhysicsFindingIds ?? []) relatedIds.add(pid);
        const hasOtherBlocking = Array.from(relatedIds).some((rid) => {
          if (rid === findingId) return false;
          const other = findingsById.get(rid);
          if (!other) return false;
          const eff = other.signOff ? other.signOff.effectiveClassification : other.classification;
          return eff !== 'LOCAL_CONSTRUCTION_ONLY';
        });
        if (hasOtherBlocking) {
          return row;
        }
      }

      rowChanged = true;
      if (signOff.decision === 'CONFIRMED_SL_IMPACT') {
        return {
          ...row,
          status: 'MISMATCH' as const,
          override: {
            decision: 'CONFIRMED_SL_IMPACT' as const,
            correctedSlValue: row.override?.correctedSlValue ?? null,
            correctedApprovedValue: row.override?.correctedApprovedValue ?? null,
            comment: signOff.comment,
            verifiedAt: signOff.signedOffAt,
          },
        };
      }
      if (signOff.decision === 'CONFIRMED_LOCAL_ONLY') {
        return {
          ...row,
          status: 'MATCH' as const,
          override: {
            decision: 'CONFIRMED_LOCAL_ONLY' as const,
            correctedSlValue: row.override?.correctedSlValue ?? null,
            correctedApprovedValue: row.override?.correctedApprovedValue ?? null,
            comment: signOff.comment,
            verifiedAt: signOff.signedOffAt,
          },
        };
      }
      return {
        ...row,
        status: (row.initialStatus === 'MATCH' ? 'VERIFY' : row.initialStatus) as typeof row.status,
        override: null,
      };
    });
    if (!rowChanged) return tbl;
    anyTableChanged = true;
    return {
      ...tbl,
      counts: recomputeTableCounts(nextRows),
      rows: nextRows,
    };
  });
  return anyTableChanged ? updated : tables;
}

/**
 * Shared table-row verification logic used across PDF, DWG, and Unified workspaces.
 * - Splits shared multi-lift findings (`${findingId}--${elevatorId}`) so sibling lifts stay blocked.
 * - Synthesizes a blocking `SUPPLY_LINE_IMPACT` finding when an unlinked row is marked `CONFIRMED_SL_IMPACT`.
 * - Propagates corrected SL/Approved values to the linked finding.
 * - Reconciles all `linkedPhysicsFindingIds` referencing `phys-*` findings so sign-off never dead-ends (DEC-011).
 */
export function applyTableRowVerification(params: {
  elevatorTables: GadElevatorComparisonTable[] | undefined;
  findings: GadComparisonFinding[];
  rowId: string;
  input: TableRowVerifyInput;
  now?: string;
  defaultLocalComment?: string;
}): TableRowVerifyOutcome {
  const tables = params.elevatorTables ?? [];
  let foundTableIdx = -1;
  let foundRowIdx = -1;
  for (let tIdx = 0; tIdx < tables.length; tIdx += 1) {
    const rIdx = tables[tIdx]!.rows.findIndex((r) => r.rowId === params.rowId);
    if (rIdx !== -1) {
      foundTableIdx = tIdx;
      foundRowIdx = rIdx;
      break;
    }
  }

  if (foundTableIdx === -1 || foundRowIdx === -1) {
    const { ms2Verdict, findingCounts } = computeVerdictFromFindings(params.findings);
    return {
      found: false,
      findings: params.findings,
      elevatorTables: tables,
      ms2Verdict,
      findingCounts,
    };
  }

  const targetTable = tables[foundTableIdx]!;
  const targetRow = targetTable.rows[foundRowIdx]!;
  const now = params.now ?? new Date().toISOString();
  const cleanSlCorrection = params.input.correctedSlValue?.trim()
    ? params.input.correctedSlValue.trim()
    : null;
  const cleanAppCorrection = params.input.correctedApprovedValue?.trim()
    ? params.input.correctedApprovedValue.trim()
    : null;
  const trimmedComment = params.input.comment?.trim() ?? '';

  const override: GadRowVerificationOverride = {
    decision: params.input.decision,
    correctedSlValue: cleanSlCorrection,
    correctedApprovedValue: cleanAppCorrection,
    comment: trimmedComment,
    verifiedAt: now,
  };

  const nextSlValue = cleanSlCorrection ?? targetRow.slValue;
  const nextApprovedValue = cleanAppCorrection ?? targetRow.approvedValue;
  const nextStatus = params.input.decision === 'CONFIRMED_SL_IMPACT' ? 'MISMATCH' : 'MATCH';

  const updatedFindings = [...params.findings];
  let nextLinkedFindingId = targetRow.linkedFindingId;

  const signOff: GadEngineerSignOff =
    params.input.decision === 'CONFIRMED_SL_IMPACT'
      ? {
          decision: 'CONFIRMED_SL_IMPACT',
          effectiveClassification: 'SUPPLY_LINE_IMPACT',
          comment: trimmedComment || 'Confirmed Supply-Line impact in Elevator Table',
          signedOffAt: now,
        }
      : {
          decision: 'CONFIRMED_LOCAL_ONLY',
          effectiveClassification: 'LOCAL_CONSTRUCTION_ONLY',
          comment:
            trimmedComment ||
            (params.input.decision === 'CONFIRMED_MATCH_OCR_CORRECTED'
              ? params.defaultLocalComment ?? 'Verified match (OCR corrected) in Elevator Table'
              : 'Confirmed local / non-blocking in Elevator Table'),
          signedOffAt: now,
        };

  const findingIdx = nextLinkedFindingId
    ? updatedFindings.findIndex((f) => f.findingId === nextLinkedFindingId)
    : -1;

  if (findingIdx !== -1) {
    const existingFinding = updatedFindings[findingIdx]!;
    if (existingFinding.elevatorIds.length > 1) {
      const splitId = `${existingFinding.findingId}--${targetRow.elevatorId}`;
      const existingSplitIdx = updatedFindings.findIndex((f) => f.findingId === splitId);
      const remainingLifts = existingFinding.elevatorIds.filter(
        (id) => id !== targetRow.elevatorId
      );
      updatedFindings[findingIdx] = {
        ...existingFinding,
        elevatorIds: remainingLifts,
      };
      const splitFinding: GadComparisonFinding = {
        ...existingFinding,
        findingId: splitId,
        elevatorIds: [targetRow.elevatorId],
        ...(existingFinding.parameterKey === 'physics_invariant_audit'
          ? {}
          : { slValue: nextSlValue, approvedValue: nextApprovedValue }),
        signOff,
      };
      if (existingSplitIdx !== -1) {
        updatedFindings[existingSplitIdx] = splitFinding;
      } else {
        updatedFindings.push(splitFinding);
      }
      nextLinkedFindingId = splitId;
    } else {
      updatedFindings[findingIdx] = {
        ...existingFinding,
        ...(existingFinding.parameterKey === 'physics_invariant_audit'
          ? {}
          : { slValue: nextSlValue, approvedValue: nextApprovedValue }),
        signOff,
      };
    }
  } else if (params.input.decision === 'CONFIRMED_SL_IMPACT') {
    const createdFindingId = `row-${targetRow.rowId.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
    const existingCreatedIdx = updatedFindings.findIndex(
      (f) => f.findingId === createdFindingId
    );
    const createdFinding: GadComparisonFinding = {
      findingId: createdFindingId,
      layer: 'SPEC_DIMENSION_DIFF',
      classification: 'SUPPLY_LINE_IMPACT',
      elevatorIds: [targetRow.elevatorId],
      sheetCategory:
        targetRow.section === 'G_SHEET_CORE'
          ? 'G_SHEET'
          : targetRow.section === 'MSL_ITEMS'
            ? 'CAR_INTERIOR_DRAWING'
            : 'I_SHEET',
      sheetCode: targetRow.approvedSheetCode ?? targetRow.slSheetCode,
      slPageNumber: targetRow.slPageNumber,
      approvedPageNumber: targetRow.approvedPageNumber,
      parameterKey: targetRow.parameterKey,
      title: `${targetRow.parameterLabel} (${targetRow.component}) — Confirmed Impact`,
      slValue: nextSlValue,
      approvedValue: nextApprovedValue,
      rationale: trimmedComment || 'Confirmed Supply-Line impact during table verification.',
      slCropFilename: null,
      approvedCropFilename: null,
      similarToExpanded: false,
      signOff,
    };
    if (existingCreatedIdx !== -1) {
      updatedFindings[existingCreatedIdx] = createdFinding;
    } else {
      updatedFindings.push(createdFinding);
    }
    nextLinkedFindingId = createdFindingId;
  }

  // Reconcile any additional physics findings linked to this row (so clearing/confirming
  // the row also signs off every `phys-*` violation attached to it).
  const physIds = targetRow.linkedPhysicsFindingIds ?? [];
  for (const physId of physIds) {
    if (physId === nextLinkedFindingId) continue;
    const pIdx = updatedFindings.findIndex((f) => f.findingId === physId);
    if (pIdx === -1) continue;
    updatedFindings[pIdx] = {
      ...updatedFindings[pIdx]!,
      signOff,
    };
  }

  const updatedRow = {
    ...targetRow,
    slValue: nextSlValue,
    approvedValue: nextApprovedValue,
    status: nextStatus as typeof targetRow.status,
    linkedFindingId: nextLinkedFindingId,
    override,
  };

  const updatedRows = targetTable.rows.map((r, idx) =>
    idx === foundRowIdx ? updatedRow : r
  );
  const updatedTables = tables.map((tbl, idx) =>
    idx === foundTableIdx
      ? {
          ...tbl,
          counts: recomputeTableCounts(updatedRows),
          rows: updatedRows,
        }
      : tbl
  );

  const { ms2Verdict, findingCounts } = computeVerdictFromFindings(updatedFindings);
  return {
    found: true,
    findings: updatedFindings,
    elevatorTables: updatedTables,
    ms2Verdict,
    findingCounts,
  };
}
