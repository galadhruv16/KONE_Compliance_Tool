import {
  GadActionSummaryBucket,
  GadActionSummaryItem,
  GadActionSummarySource,
  GadComparisonFinding,
  GadElevatorActionSummary,
  GadElevatorComparisonRow,
  GadElevatorFloorDiffMatrix,
  GadFloorDiffCell,
  GadMs2Classification,
  GadProjectActionSummary,
  GadProjectComparisonResult,
} from '../../../types/gad.js';
import { classifySpecKeyMs2 } from './ms2Classifier.js';

function cleanVal(val: string | null | undefined): string | null {
  const trimmed = val?.trim();
  return trimmed ? trimmed : null;
}

function sanitizeIdPart(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function stripTrailingPeriod(text: string): string {
  return text.replace(/\.+$/, '');
}

export function formatProvenance(
  slSheetCode: string | null,
  slPageNumber: number | null,
  approvedSheetCode: string | null,
  approvedPageNumber: number | null
): string {
  const slSheet = cleanVal(slSheetCode);
  const appSheet = cleanVal(approvedSheetCode);

  if (slPageNumber !== null && approvedPageNumber !== null) {
    if (slSheet && appSheet && slSheet === appSheet) {
      return `[Sheet ${slSheet}, Approved p. ${approvedPageNumber} vs SL p. ${slPageNumber}]`;
    }
    const appPart = appSheet
      ? `Approved Sheet ${appSheet} p. ${approvedPageNumber}`
      : `Approved p. ${approvedPageNumber}`;
    const slPart = slSheet
      ? `SL Sheet ${slSheet} p. ${slPageNumber}`
      : `SL p. ${slPageNumber}`;
    return `[${appPart} vs ${slPart}]`;
  }

  if (approvedPageNumber !== null) {
    return appSheet
      ? `[Approved Sheet ${appSheet} p. ${approvedPageNumber}]`
      : `[Approved p. ${approvedPageNumber}]`;
  }

  if (slPageNumber !== null) {
    return slSheet
      ? `[SL Sheet ${slSheet} p. ${slPageNumber}]`
      : `[SL p. ${slPageNumber}]`;
  }

  return '';
}

function formatFloorChartProvenance(
  slPage: number | null,
  appPage: number | null
): string {
  if (slPage !== null && appPage !== null) {
    return `[Floor Chart, Approved p. ${appPage} vs SL p. ${slPage}]`;
  }
  if (appPage !== null) {
    return `[Floor Chart, Approved p. ${appPage}]`;
  }
  if (slPage !== null) {
    return `[Floor Chart, SL p. ${slPage}]`;
  }
  return '';
}

function makeGroupSignature(parts: Array<string | number | null | undefined>): string {
  return parts
    .map((p) => (p === null || p === undefined ? '' : String(p).trim().toLowerCase()))
    .join('|');
}

function classificationToBucket(cls: GadMs2Classification): GadActionSummaryBucket {
  if (cls === 'SUPPLY_LINE_IMPACT') return 'SL_CHANGE';
  if (cls === 'LOCAL_CONSTRUCTION_ONLY') return 'LOCAL_NOTE';
  return 'NEEDS_VERIFICATION';
}

function buildTableRowActionItem(
  row: GadElevatorComparisonRow,
  linkedFinding: GadComparisonFinding | undefined
): GadActionSummaryItem | null {
  const slVal = cleanVal(row.slValue);
  const appVal = cleanVal(row.approvedValue);
  const prov = formatProvenance(
    row.slSheetCode,
    row.slPageNumber,
    row.approvedSheetCode,
    row.approvedPageNumber
  );
  const tag = prov ? ` ${prov}` : '';

  let bucket: GadActionSummaryBucket | null = null;
  let sentence = '';

  const signOffEff = linkedFinding?.signOff?.effectiveClassification ?? null;
  const overrideComment = cleanVal(row.override?.comment);
  const signOffComment = cleanVal(linkedFinding?.signOff?.comment);
  const combinedComment = overrideComment ?? signOffComment;

  if (row.status === 'MATCH') {
    if (signOffEff === 'SUPPLY_LINE_IMPACT') {
      bucket = 'SL_CHANGE';
      const noteSuffix = combinedComment ? ` (Note: ${combinedComment})` : '';
      sentence = `${row.parameterLabel}${tag}: Update SL from ${slVal ?? 'Not detected'} to ${appVal ?? 'Not detected'} as per Approved drawing.${noteSuffix}`;
    } else if (signOffEff === 'REQUIRES_ENGINEERING_REVIEW') {
      bucket = 'NEEDS_VERIFICATION';
      const note = combinedComment ?? cleanVal(row.verificationNote);
      const notePart = note ? ` (${note})` : '';
      sentence = `${row.parameterLabel}${tag}: Requires engineer verification — SL shows ${slVal ?? 'Not detected'}, Approved shows ${appVal ?? 'Not detected'}${notePart}.`;
    } else if (row.override?.decision === 'CONFIRMED_LOCAL_ONLY') {
      bucket = 'LOCAL_NOTE';
      const notePart = combinedComment ? ` (${combinedComment})` : '';
      sentence = `${row.parameterLabel}${tag}: Local construction / non-blocking note — SL ${slVal ?? '—'} vs Approved ${appVal ?? '—'}${notePart}.`;
    } else {
      return null;
    }
  } else if (row.status === 'MISMATCH') {
    if (
      row.override?.decision === 'CONFIRMED_LOCAL_ONLY' ||
      signOffEff === 'LOCAL_CONSTRUCTION_ONLY' ||
      (signOffEff === null &&
        (linkedFinding?.classification === 'LOCAL_CONSTRUCTION_ONLY' ||
          classifySpecKeyMs2(row.parameterKey) === 'LOCAL_CONSTRUCTION_ONLY'))
    ) {
      bucket = 'LOCAL_NOTE';
      const notePart = combinedComment ? ` (${combinedComment})` : '';
      sentence = `${row.parameterLabel}${tag}: Local construction / non-blocking note — SL ${slVal ?? '—'} vs Approved ${appVal ?? '—'}${notePart}.`;
    } else if (signOffEff === 'REQUIRES_ENGINEERING_REVIEW') {
      bucket = 'NEEDS_VERIFICATION';
      const note = combinedComment ?? cleanVal(row.verificationNote);
      const notePart = note ? ` (${note})` : '';
      sentence = `${row.parameterLabel}${tag}: Requires engineer verification — SL shows ${slVal ?? 'Not detected'}, Approved shows ${appVal ?? 'Not detected'}${notePart}.`;
    } else {
      bucket = 'SL_CHANGE';
      const noteSuffix = combinedComment ? ` (Note: ${combinedComment})` : '';
      sentence = `${row.parameterLabel}${tag}: Update SL from ${slVal ?? 'Not detected'} to ${appVal ?? 'Not detected'} as per Approved drawing.${noteSuffix}`;
    }
  } else if (row.status === 'MISSING') {
    if (signOffEff === 'LOCAL_CONSTRUCTION_ONLY') {
      bucket = 'LOCAL_NOTE';
      const notePart = combinedComment ? ` (${combinedComment})` : '';
      sentence = `${row.parameterLabel}${tag}: Local construction / non-blocking note — SL ${slVal ?? '—'} vs Approved ${appVal ?? '—'}${notePart}.`;
    } else if (signOffEff === 'SUPPLY_LINE_IMPACT') {
      bucket = 'SL_CHANGE';
      const noteSuffix = combinedComment ? ` (Note: ${combinedComment})` : '';
      sentence = `${row.parameterLabel}${tag}: Update SL from ${slVal ?? 'Not detected'} to ${appVal ?? 'Not detected'} as per Approved drawing.${noteSuffix}`;
    } else if (signOffEff === 'REQUIRES_ENGINEERING_REVIEW') {
      bucket = 'NEEDS_VERIFICATION';
      const note = combinedComment ?? cleanVal(row.verificationNote);
      const notePart = note ? ` (${note})` : '';
      sentence = `${row.parameterLabel}${tag}: Requires engineer verification — SL shows ${slVal ?? 'Not detected'}, Approved shows ${appVal ?? 'Not detected'}${notePart}.`;
    } else {
      bucket = 'MISSING_VALUE';
      if (slVal && !appVal) {
        sentence = `${row.parameterLabel}${tag}: Not detected in Approved drawing (SL shows ${slVal}). Please verify and confirm.`;
      } else if (!slVal && appVal) {
        sentence = `${row.parameterLabel}${tag}: Not detected in SL drawing (Approved shows ${appVal}). Please verify and update SL if needed.`;
      } else {
        sentence = `${row.parameterLabel}${tag}: Not detected in either SL or Approved drawing. Please check drawings manually.`;
      }
    }
  } else {
    // row.status === 'VERIFY'
    if (signOffEff === 'LOCAL_CONSTRUCTION_ONLY') {
      bucket = 'LOCAL_NOTE';
      const notePart = combinedComment ? ` (${combinedComment})` : '';
      sentence = `${row.parameterLabel}${tag}: Local construction / non-blocking note — SL ${slVal ?? '—'} vs Approved ${appVal ?? '—'}${notePart}.`;
    } else if (signOffEff === 'SUPPLY_LINE_IMPACT') {
      bucket = 'SL_CHANGE';
      const noteSuffix = combinedComment ? ` (Note: ${combinedComment})` : '';
      sentence = `${row.parameterLabel}${tag}: Update SL from ${slVal ?? 'Not detected'} to ${appVal ?? 'Not detected'} as per Approved drawing.${noteSuffix}`;
    } else {
      bucket = 'NEEDS_VERIFICATION';
      const verificationNote = cleanVal(row.verificationNote) ?? combinedComment;
      const notePart = verificationNote ? ` (${verificationNote})` : '';
      sentence = `${row.parameterLabel}${tag}: Requires engineer verification — SL shows ${slVal ?? 'Not detected'}, Approved shows ${appVal ?? 'Not detected'}${notePart}.`;
    }
  }

  const sheetCode = cleanVal(row.approvedSheetCode) ?? cleanVal(row.slSheetCode);
  return {
    itemId: `as--${sanitizeIdPart(row.elevatorId)}--${sanitizeIdPart(row.rowId)}`,
    elevatorId: row.elevatorId,
    bucket,
    source: row.section,
    parameterKey: row.parameterKey,
    parameterLabel: row.parameterLabel,
    sheetCode,
    slSheetCode: cleanVal(row.slSheetCode),
    slPageNumber: row.slPageNumber,
    approvedSheetCode: cleanVal(row.approvedSheetCode),
    approvedPageNumber: row.approvedPageNumber,
    slValue: slVal,
    approvedValue: appVal,
    sentence,
    linkedRowId: row.rowId,
    linkedFindingId: row.linkedFindingId ?? linkedFinding?.findingId ?? null,
    groupSignature: makeGroupSignature([
      bucket,
      row.section,
      row.parameterKey,
      row.slSheetCode,
      row.slPageNumber,
      row.approvedSheetCode,
      row.approvedPageNumber,
      slVal,
      appVal,
      sentence,
    ]),
  };
}

function normSideCode(v: string | null | undefined): string {
  const c = (v ?? '').trim().toUpperCase();
  return !c || c === 'N' || c === '-' || c === '—' || c === 'NO' || c === 'NONE' ? '' : c;
}

function formatOpeningSides(sideA: string | null, sideC: string | null): string {
  const parts: string[] = [];
  if (normSideCode(sideA)) parts.push('A');
  if (normSideCode(sideC)) parts.push('C');
  return parts.length > 0 ? parts.join('/') : 'None';
}

function normFloorMark(mark: string | null | undefined): string {
  return (mark ?? '').trim().toLowerCase();
}

function formatFloorDiffClause(row: GadFloorDiffCell): string {
  const floorLabel =
    row.floorNo !== null
      ? `Floor ${row.floorNo}`
      : cleanVal(row.floorMarkApproved) ?? cleanVal(row.floorMarkSl) ?? 'Unnumbered floor';

  const hasSlRow =
    cleanVal(row.floorMarkSl) !== null ||
    normSideCode(row.serviceSideASl) !== '' ||
    normSideCode(row.serviceSideCSl) !== '' ||
    row.distanceMmSl !== null;
  const hasAppRow =
    cleanVal(row.floorMarkApproved) !== null ||
    normSideCode(row.serviceSideAApproved) !== '' ||
    normSideCode(row.serviceSideCApproved) !== '' ||
    row.distanceMmApproved !== null;

  if (!hasSlRow && hasAppRow) {
    const appDetails: string[] = [];
    if (cleanVal(row.floorMarkApproved)) appDetails.push(`mark ${row.floorMarkApproved}`);
    appDetails.push(`opening ${formatOpeningSides(row.serviceSideAApproved, row.serviceSideCApproved)}`);
    if (row.distanceMmApproved !== null) appDetails.push(`interfloor height ${row.distanceMmApproved} mm`);
    return `${floorLabel}: added in Approved (${appDetails.join(', ')})`;
  }

  if (hasSlRow && !hasAppRow) {
    const slDetails: string[] = [];
    if (cleanVal(row.floorMarkSl)) slDetails.push(`mark ${row.floorMarkSl}`);
    slDetails.push(`opening ${formatOpeningSides(row.serviceSideASl, row.serviceSideCSl)}`);
    if (row.distanceMmSl !== null) slDetails.push(`interfloor height ${row.distanceMmSl} mm`);
    return `${floorLabel}: removed in Approved (SL had ${slDetails.join(', ')})`;
  }

  const fieldDiffs: string[] = [];
  if (normFloorMark(row.floorMarkSl) !== normFloorMark(row.floorMarkApproved)) {
    fieldDiffs.push(
      `mark ${cleanVal(row.floorMarkSl) ?? '—'} -> ${cleanVal(row.floorMarkApproved) ?? '—'}`
    );
  }

  const sideAChanged =
    normSideCode(row.serviceSideASl) !== normSideCode(row.serviceSideAApproved);
  const sideCChanged =
    normSideCode(row.serviceSideCSl) !== normSideCode(row.serviceSideCApproved);
  if (sideAChanged || sideCChanged) {
    const slSides = formatOpeningSides(row.serviceSideASl, row.serviceSideCSl);
    const appSides = formatOpeningSides(row.serviceSideAApproved, row.serviceSideCApproved);
    if (slSides !== appSides) {
      fieldDiffs.push(`opening ${slSides} -> ${appSides}`);
    } else {
      fieldDiffs.push(
        `opening ${row.serviceSideASl ?? '—'}/${row.serviceSideCSl ?? '—'} -> ${row.serviceSideAApproved ?? '—'}/${row.serviceSideCApproved ?? '—'}`
      );
    }
  }

  if (row.distanceMmSl !== row.distanceMmApproved) {
    const slDist = row.distanceMmSl !== null ? `${row.distanceMmSl} mm` : '—';
    const appDist = row.distanceMmApproved !== null ? `${row.distanceMmApproved} mm` : '—';
    fieldDiffs.push(`interfloor height ${slDist} -> ${appDist}`);
  }

  if (fieldDiffs.length === 0 && row.diffReasons.length > 0) {
    fieldDiffs.push(row.diffReasons.join(', '));
  }

  return fieldDiffs.length > 0
    ? `${floorLabel}: ${fieldDiffs.join(', ')}`
    : `${floorLabel}: schedule difference`;
}

function buildFloorChartActionItem(
  matrix: GadElevatorFloorDiffMatrix,
  floorChartFindings: GadComparisonFinding[]
): GadActionSummaryItem | null {
  const differingRows = matrix.rows.filter((r) => r.hasDifference);
  const stopCountChanged = matrix.totalStopsSl !== matrix.totalStopsApproved;
  const travelSumChanged =
    matrix.travelSumMmSl != null &&
    matrix.travelSumMmApproved != null &&
    matrix.travelSumMmSl !== matrix.travelSumMmApproved;

  const hasAnyDiff =
    matrix.diffCount > 0 ||
    differingRows.length > 0 ||
    stopCountChanged ||
    travelSumChanged;
  if (!hasAnyDiff) {
    return null;
  }

  const effClasses = floorChartFindings.map(
    (f) => f.signOff?.effectiveClassification ?? f.classification
  );
  const missingApprovedChart =
    matrix.totalStopsSl > 0 &&
    matrix.totalStopsApproved === 0 &&
    matrix.approvedSourcePage === null;
  const missingSlChart =
    matrix.totalStopsApproved > 0 &&
    matrix.totalStopsSl === 0 &&
    matrix.slSourcePage === null;

  let bucket: GadActionSummaryBucket = 'SL_CHANGE';
  if (effClasses.length > 0) {
    if (effClasses.every((c) => c === 'LOCAL_CONSTRUCTION_ONLY')) {
      bucket = 'LOCAL_NOTE';
    } else if (effClasses.some((c) => c === 'SUPPLY_LINE_IMPACT')) {
      bucket = missingApprovedChart || missingSlChart ? 'MISSING_VALUE' : 'SL_CHANGE';
    } else {
      bucket = missingApprovedChart || missingSlChart ? 'MISSING_VALUE' : 'NEEDS_VERIFICATION';
    }
  } else if (missingApprovedChart || missingSlChart) {
    bucket = 'MISSING_VALUE';
  }

  const prov = formatFloorChartProvenance(matrix.slSourcePage, matrix.approvedSourcePage);
  const tag = prov ? ` ${prov}` : '';

  let summaryBody = '';
  if (missingApprovedChart) {
    summaryBody = `Not detected in Approved drawing (SL has ${matrix.totalStopsSl} stops). Please verify and confirm.`;
  } else if (missingSlChart) {
    summaryBody = `Not detected in SL drawing (Approved has ${matrix.totalStopsApproved} stops). Update SL drawing accordingly.`;
  } else {
    const parts: string[] = [];
    if (stopCountChanged) {
      parts.push(
        `Total stops changed from ${matrix.totalStopsSl} (SL) to ${matrix.totalStopsApproved} (Approved)`
      );
    }
    if (travelSumChanged) {
      parts.push(
        `Total Travel Sum differs (SL ${matrix.travelSumMmSl} mm vs Approved ${matrix.travelSumMmApproved} mm)`
      );
    }
    for (const row of differingRows) {
      parts.push(formatFloorDiffClause(row));
    }
    summaryBody = parts.join('; ');
    if (bucket === 'LOCAL_NOTE') {
      summaryBody = `Local construction note — ${summaryBody}`;
    } else if (bucket === 'NEEDS_VERIFICATION') {
      summaryBody = `Requires engineer verification — ${summaryBody}`;
    }
  }

  const sentence = `Floor Chart${tag}: ${stripTrailingPeriod(summaryBody)}.`;
  const slVal =
    matrix.totalStopsSl > 0
      ? `${matrix.totalStopsSl} stops${matrix.travelSumMmSl != null ? `, travel sum ${matrix.travelSumMmSl} mm` : ''}`
      : null;
  const appVal =
    matrix.totalStopsApproved > 0
      ? `${matrix.totalStopsApproved} stops${matrix.travelSumMmApproved != null ? `, travel sum ${matrix.travelSumMmApproved} mm` : ''}`
      : null;

  return {
    itemId: `as--${sanitizeIdPart(matrix.elevatorId)}--floor-chart`,
    elevatorId: matrix.elevatorId,
    bucket,
    source: 'FLOOR_CHART',
    parameterKey: 'floor_chart',
    parameterLabel: 'Floor Chart',
    sheetCode: 'Floor Chart',
    slSheetCode: matrix.slSourcePage !== null ? 'Floor Chart' : null,
    slPageNumber: matrix.slSourcePage,
    approvedSheetCode: matrix.approvedSourcePage !== null ? 'Floor Chart' : null,
    approvedPageNumber: matrix.approvedSourcePage,
    slValue: slVal,
    approvedValue: appVal,
    sentence,
    linkedRowId: null,
    linkedFindingId: floorChartFindings[0]?.findingId ?? null,
    groupSignature: makeGroupSignature([
      bucket,
      'FLOOR_CHART',
      'floor_chart',
      matrix.slSourcePage,
      matrix.approvedSourcePage,
      slVal,
      appVal,
      sentence,
    ]),
  };
}

function splitFindingSheetCodes(finding: GadComparisonFinding): {
  slSheetCode: string | null;
  approvedSheetCode: string | null;
} {
  const raw = cleanVal(finding.sheetCode);
  if (raw && raw.includes('↔')) {
    const [left, right] = raw.split('↔').map((s) => cleanVal(s));
    return {
      slSheetCode: finding.slPageNumber !== null ? left ?? null : null,
      approvedSheetCode: finding.approvedPageNumber !== null ? right ?? null : null,
    };
  }
  const fallback = raw ?? finding.sheetCategory;
  return {
    slSheetCode: finding.slPageNumber !== null ? fallback : null,
    approvedSheetCode: finding.approvedPageNumber !== null ? fallback : null,
  };
}

function inferFindingSource(finding: GadComparisonFinding): GadActionSummarySource {
  if (
    finding.parameterKey === 'adobe_digital_annotation' ||
    finding.parameterKey === 'visual_markup_change'
  ) {
    return 'NATIVE_ANNOTATION';
  }
  if (finding.layer === 'MARKUP_OR_COVERAGE') {
    return 'COVERAGE';
  }
  if (finding.layer === 'FLOOR_CHART_DIFF') {
    return 'FLOOR_CHART';
  }
  if (finding.sheetCategory === 'G_SHEET') {
    return 'G_SHEET_CORE';
  }
  if (
    finding.sheetCategory === 'CAR_INTERIOR_DRAWING' ||
    finding.sheetCategory === 'COP_DRAWING' ||
    finding.sheetCategory === 'LANDING_DRAWING'
  ) {
    return 'MSL_ITEMS';
  }
  return 'STRUCTURAL_DIM';
}

function buildFindingActionItem(
  finding: GadComparisonFinding,
  targetElevatorId: string
): GadActionSummaryItem {
  const effClass = finding.signOff?.effectiveClassification ?? finding.classification;
  const bucket = classificationToBucket(effClass);
  const source = inferFindingSource(finding);
  const { slSheetCode, approvedSheetCode } = splitFindingSheetCodes(finding);
  const prov = formatProvenance(
    slSheetCode,
    finding.slPageNumber,
    approvedSheetCode,
    finding.approvedPageNumber
  );
  const tag = prov ? ` ${prov}` : '';
  const slVal = cleanVal(finding.slValue);
  const appVal = cleanVal(finding.approvedValue);
  const signOffComment = cleanVal(finding.signOff?.comment);
  const rationaleClean = stripTrailingPeriod(finding.rationale.trim());

  let sentence = '';
  let sigSentence = '';

  if (source === 'NATIVE_ANNOTATION') {
    const loc = cleanVal(finding.locationLabel);
    const locPart = loc ? ` (${loc})` : '';
    const quoteText = appVal ?? finding.title;
    const notePart = signOffComment ? ` (Note: ${signOffComment})` : '';
    sentence = `PDF Annotation${tag}${locPart}: "${quoteText}" — review and reflect in SL drawing if applicable.${notePart}`;
    sigSentence = sentence;
  } else if (source === 'COVERAGE') {
    const notePart = signOffComment ? ` (${signOffComment})` : '';
    if (bucket === 'LOCAL_NOTE') {
      sentence = `${finding.title}${tag}: Local construction note — ${signOffComment || rationaleClean}.`;
    } else {
      sentence = `${finding.title}${tag}: ${rationaleClean}.${notePart}`;
    }
    sigSentence = sentence;
  } else {
    // Orphaned SPEC_DIMENSION_DIFF or fallback FLOOR_CHART_DIFF
    const cleanTitle = finding.title.replace(/\s*\([^)]*\)\s*$/, '').trim() || finding.title;
    if (bucket === 'LOCAL_NOTE') {
      sentence = `${finding.title}${tag}: Local construction note — ${signOffComment || rationaleClean}.`;
      sigSentence = `${cleanTitle}${tag}: Local construction note — ${signOffComment || rationaleClean}.`;
    } else if (finding.parameterKey === 'physics_invariant_audit') {
      const notePart = signOffComment ? ` (Note: ${signOffComment})` : '';
      sentence = `${finding.title}${tag}: ${rationaleClean}.${notePart}`;
      sigSentence = `${cleanTitle}${tag}: ${rationaleClean}.${notePart}`;
    } else if (bucket === 'NEEDS_VERIFICATION') {
      const note = signOffComment || rationaleClean;
      const notePart = note ? ` (${note})` : '';
      sentence = `${finding.title}${tag}: Requires engineer verification — SL shows ${slVal ?? 'Not detected'}, Approved shows ${appVal ?? 'Not detected'}${notePart}.`;
      sigSentence = `${cleanTitle}${tag}: Requires engineer verification — SL shows ${slVal ?? 'Not detected'}, Approved shows ${appVal ?? 'Not detected'}${notePart}.`;
    } else if (slVal && appVal) {
      const noteSuffix = signOffComment ? ` (Note: ${signOffComment})` : '';
      sentence = `${finding.title}${tag}: Update SL from ${slVal} to ${appVal} as per Approved drawing.${noteSuffix}`;
      sigSentence = `${cleanTitle}${tag}: Update SL from ${slVal} to ${appVal} as per Approved drawing.${noteSuffix}`;
    } else {
      sentence = `${finding.title}${tag}: ${rationaleClean}.`;
      sigSentence = `${cleanTitle}${tag}: ${rationaleClean}.`;
    }
  }

  return {
    itemId: `as--${sanitizeIdPart(targetElevatorId)}--finding--${sanitizeIdPart(finding.findingId)}`,
    elevatorId: targetElevatorId,
    bucket,
    source,
    parameterKey: finding.parameterKey,
    parameterLabel: finding.title,
    sheetCode: cleanVal(finding.sheetCode) ?? finding.sheetCategory,
    slSheetCode,
    slPageNumber: finding.slPageNumber,
    approvedSheetCode,
    approvedPageNumber: finding.approvedPageNumber,
    slValue: slVal,
    approvedValue: appVal,
    sentence,
    linkedRowId: null,
    linkedFindingId: finding.findingId,
    groupSignature: makeGroupSignature([
      bucket,
      source,
      finding.parameterKey,
      slSheetCode,
      finding.slPageNumber,
      approvedSheetCode,
      finding.approvedPageNumber,
      slVal,
      appVal,
      sigSentence,
    ]),
  };
}

function countBuckets(items: GadActionSummaryItem[]) {
  let slChanges = 0;
  let missingValues = 0;
  let needsVerification = 0;
  let localNotes = 0;
  for (const item of items) {
    if (item.bucket === 'SL_CHANGE') slChanges += 1;
    else if (item.bucket === 'MISSING_VALUE') missingValues += 1;
    else if (item.bucket === 'NEEDS_VERIFICATION') needsVerification += 1;
    else localNotes += 1;
  }
  return { slChanges, missingValues, needsVerification, localNotes };
}

export function buildProjectActionSummary(
  results: Pick<
    GadProjectComparisonResult,
    | 'hydratedElevators'
    | 'similarToExpansions'
    | 'elevatorTables'
    | 'floorDiffMatrices'
    | 'findings'
  >
): GadProjectActionSummary {
  const tables = results.elevatorTables ?? [];
  const findingsById = new Map<string, GadComparisonFinding>(
    results.findings.map((f) => [f.findingId, f])
  );
  const inheritanceByLift = new Map<string, string>();
  for (const exp of results.similarToExpansions) {
    inheritanceByLift.set(exp.elevatorId, exp.inheritedFrom);
  }
  for (const tbl of tables) {
    if (tbl.inheritedFrom && !inheritanceByLift.has(tbl.elevatorId)) {
      inheritanceByLift.set(tbl.elevatorId, tbl.inheritedFrom);
    }
  }

  // Ordered elevator list (preserving hydratedElevators order, excluding 'GROUP' sentinel)
  const orderedElevatorIds: string[] = [];
  const seenLiftSet = new Set<string>();
  const registerLift = (id: string) => {
    if (!id || id === 'GROUP' || seenLiftSet.has(id)) return;
    seenLiftSet.add(id);
    orderedElevatorIds.push(id);
  };
  for (const id of results.hydratedElevators) registerLift(id);
  for (const tbl of tables) registerLift(tbl.elevatorId);
  for (const fc of results.floorDiffMatrices) registerLift(fc.elevatorId);

  const itemsByLift = new Map<string, GadActionSummaryItem[]>();
  const ensureLiftItems = (liftId: string): GadActionSummaryItem[] => {
    registerLift(liftId);
    let list = itemsByLift.get(liftId);
    if (!list) {
      list = [];
      itemsByLift.set(liftId, list);
    }
    return list;
  };
  for (const liftId of orderedElevatorIds) {
    itemsByLift.set(liftId, []);
  }

  // Track findings already represented by elevatorTables for strict deduplication
  // without hiding mismatches from other sheet pairs that share the same parameterKey.
  const representedFindingIds = new Set<string>();
  const representedLiftFindingKeys = new Set<string>();
  const representedUnlinkedNonMatchLiftParamKeys = new Set<string>();

  for (const tbl of tables) {
    const liftItems = ensureLiftItems(tbl.elevatorId);
    for (const row of tbl.rows) {
      if (row.linkedFindingId) {
        representedFindingIds.add(row.linkedFindingId);
        representedLiftFindingKeys.add(`${row.elevatorId}::${row.linkedFindingId}`);
      } else if (row.status !== 'MATCH') {
        representedUnlinkedNonMatchLiftParamKeys.add(`${row.elevatorId}::${row.parameterKey}`);
      }
      for (const physId of row.linkedPhysicsFindingIds ?? []) {
        representedFindingIds.add(physId);
        representedLiftFindingKeys.add(`${row.elevatorId}::${physId}`);
      }
      const linkedFinding = row.linkedFindingId
        ? findingsById.get(row.linkedFindingId)
        : undefined;
      const item = buildTableRowActionItem(row, linkedFinding);
      if (item) {
        liftItems.push(item);
      }
    }
  }

  // Floor-Chart concise per-lift summary (with deduplication against FLOOR_CHART_DIFF findings)
  const floorChartCoveredLifts = new Set<string>();
  for (const matrix of results.floorDiffMatrices) {
    const liftFindings = results.findings.filter(
      (f) => f.layer === 'FLOOR_CHART_DIFF' && f.elevatorIds.includes(matrix.elevatorId)
    );
    const fcItem = buildFloorChartActionItem(matrix, liftFindings);
    if (fcItem) {
      floorChartCoveredLifts.add(matrix.elevatorId);
      ensureLiftItems(matrix.elevatorId).push(fcItem);
    }
  }

  // Remaining findings: Native Annotations, Coverage Alerts, and orphaned Spec/Floor findings
  const projectWideItems: GadActionSummaryItem[] = [];
  for (const finding of results.findings) {
    const isSpecificLifts =
      finding.elevatorIds.length > 0 && !finding.elevatorIds.includes('GROUP');

    if (finding.layer === 'FLOOR_CHART_DIFF') {
      if (!isSpecificLifts) {
        projectWideItems.push(buildFindingActionItem(finding, 'PROJECT_WIDE'));
      } else {
        for (const liftId of finding.elevatorIds) {
          if (
            floorChartCoveredLifts.has(liftId) &&
            !finding.parameterKey.startsWith('floor_chart_vs_g_')
          ) {
            continue;
          }
          ensureLiftItems(liftId).push(buildFindingActionItem(finding, liftId));
        }
      }
      continue;
    }

    if (finding.layer === 'SPEC_DIMENSION_DIFF') {
      if (!isSpecificLifts) {
        if (!representedFindingIds.has(finding.findingId)) {
          projectWideItems.push(buildFindingActionItem(finding, 'PROJECT_WIDE'));
        }
      } else {
        for (const liftId of finding.elevatorIds) {
          if (
            representedLiftFindingKeys.has(`${liftId}::${finding.findingId}`) ||
            representedUnlinkedNonMatchLiftParamKeys.has(`${liftId}::${finding.parameterKey}`)
          ) {
            continue;
          }
          ensureLiftItems(liftId).push(buildFindingActionItem(finding, liftId));
        }
      }
      continue;
    }

    // MARKUP_OR_COVERAGE (including adobe_digital_annotation, unmatched sheets, cross-sheet pointers)
    if (!isSpecificLifts) {
      projectWideItems.push(buildFindingActionItem(finding, 'PROJECT_WIDE'));
    } else {
      for (const liftId of finding.elevatorIds) {
        ensureLiftItems(liftId).push(buildFindingActionItem(finding, liftId));
      }
    }
  }

  const elevators: GadElevatorActionSummary[] = orderedElevatorIds.map((elevatorId) => {
    const items = itemsByLift.get(elevatorId) ?? [];
    return {
      elevatorId,
      inheritedFrom: inheritanceByLift.get(elevatorId) ?? null,
      counts: countBuckets(items),
      items,
    };
  });

  const projectWideCounts = countBuckets(projectWideItems);
  let totalSlChanges = projectWideCounts.slChanges;
  let totalMissingValues = projectWideCounts.missingValues;
  let totalNeedsVerification = projectWideCounts.needsVerification;
  let totalLocalNotes = projectWideCounts.localNotes;
  let cleanElevators = 0;

  for (const elev of elevators) {
    totalSlChanges += elev.counts.slChanges;
    totalMissingValues += elev.counts.missingValues;
    totalNeedsVerification += elev.counts.needsVerification;
    totalLocalNotes += elev.counts.localNotes;
    if (
      elev.counts.slChanges === 0 &&
      elev.counts.missingValues === 0 &&
      elev.counts.needsVerification === 0
    ) {
      cleanElevators += 1;
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    elevators,
    projectWideItems,
    totals: {
      slChanges: totalSlChanges,
      missingValues: totalMissingValues,
      needsVerification: totalNeedsVerification,
      localNotes: totalLocalNotes,
      cleanElevators,
    },
  };
}
