import {
  GadComparisonFinding,
  GadMs2Classification,
  GadPageDiscovery,
  GadProjectExtractionData,
  GadProjectMapping,
  GadProjectRedlineData,
} from '../../../types/gad.js';
import {
  classifyMarkupTextMs2,
  CROSS_SHEET_POINTER_REGEX,
} from './ms2Classifier.js';

export function buildLayer3MarkupAndCoverageDiffs(params: {
  mapping: GadProjectMapping;
  extraction: GadProjectExtractionData;
  redlines: GadProjectRedlineData | null;
  approvedDiscovery: GadPageDiscovery[];
  hydratedElevators: string[];
  existingCount: number;
}): GadComparisonFinding[] {
  const {
    mapping,
    extraction,
    redlines,
    approvedDiscovery,
    hydratedElevators,
    existingCount,
  } = params;
  const findings: GadComparisonFinding[] = [];

  const appPageElevators = new Map<number, string[]>();
  for (const disc of approvedDiscovery) {
    if (disc.elevatorIds.length > 0) {
      appPageElevators.set(disc.pageNumber, disc.elevatorIds);
    }
  }
  for (const pair of mapping.sheetPairs) {
    if (pair.coveredElevators.length === 0) continue;
    for (const appPage of pair.approvedPageNumbers) {
      if (!appPageElevators.has(appPage)) {
        appPageElevators.set(appPage, pair.coveredElevators);
      }
    }
  }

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

  for (const disc of approvedDiscovery) {
    for (const note of disc.exceptionNotes) {
      if (CROSS_SHEET_POINTER_REGEX.test(note)) {
        findings.push({
          findingId: `xpointer-p${disc.pageNumber}-${existingCount + findings.length + 1}`,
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

  for (const appPage of extraction.approvedPages) {
    const pageLifts = appPageElevators.get(appPage.pageNumber);
    for (const annot of appPage.digitalAnnotations) {
      const combinedCtx = `${annot.content} ${annot.nearestCadContext.join(' ')}`;
      const cls = classifyMarkupTextMs2(combinedCtx);
      findings.push({
        findingId: `dannot-${annot.annotId}`,
        layer: 'MARKUP_OR_COVERAGE',
        classification: cls,
        elevatorIds: pageLifts && pageLifts.length > 0 ? pageLifts : hydratedElevators,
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

  return findings;
}
