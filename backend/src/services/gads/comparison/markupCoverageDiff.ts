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
import { rectIoU } from '../workspace/redlineDedup.js';

function computeLocationLabel(rectNorm: [number, number, number, number]): string {
  const cx = (rectNorm[0] + rectNorm[2]) * 0.5;
  const cy = (rectNorm[1] + rectNorm[3]) * 0.5;
  const v = cy < 0.34 ? 'Upper' : cy > 0.66 ? 'Lower' : 'Middle';
  const h = cx < 0.34 ? 'Left' : cx > 0.66 ? 'Right' : 'Center';
  return `${v}-${h}`;
}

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
    if (
      pair.slPageNumbers.length > 0 &&
      pair.approvedPageNumbers.length === 0 &&
      pair.resolutionStatus === 'FLAGGED_MISSING'
    ) {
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
      pair.approvedPageNumbers.length > 0 &&
      pair.slPageNumbers.length === 0 &&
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

  const huntedDigitalByPage = new Map<number, Array<{ rect: [number, number, number, number]; content: string }>>();
  for (const cand of redlines?.candidates ?? []) {
    if (cand.detectorKind === 'DIGITAL_ANNOTATION' || cand.detectorKind === 'ADOBE_DIGITAL_MARKUP') {
      const list = huntedDigitalByPage.get(cand.approvedPageNumber) ?? [];
      list.push({ rect: cand.approvedRectNorm, content: cand.ocrText.trim().toLowerCase() });
      huntedDigitalByPage.set(cand.approvedPageNumber, list);
    }
  }

  for (const appPage of extraction.approvedPages) {
    const pageLifts = appPageElevators.get(appPage.pageNumber);
    const huntedOnPage = huntedDigitalByPage.get(appPage.pageNumber) ?? [];
    for (const annot of appPage.digitalAnnotations) {
      const normContent = annot.content.trim().toLowerCase();
      const alreadyHunted = huntedOnPage.some(
        (h) =>
          rectIoU(h.rect, annot.rectNorm) >= 0.25 ||
          (normContent.length > 0 && h.content === normContent)
      );
      if (alreadyHunted) continue;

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
        locationLabel: computeLocationLabel(annot.rectNorm),
        similarToExpanded: false,
        signOff: null,
      });
    }

    for (const vm of appPage.visualMarkups ?? []) {
      const overlapsHunted = huntedOnPage.some((h) => rectIoU(h.rect, vm.rectNorm) >= 0.25);
      const overlapsDigital = appPage.digitalAnnotations.some(
        (da) => rectIoU(da.rectNorm, vm.rectNorm) >= 0.25 && da.content.trim().length > 0
      );
      if (overlapsHunted || overlapsDigital) continue;

      const transcribed = (vm.visionTranscription || vm.revisedText || '').trim();
      const action = (vm.markupAction ?? '').trim().toUpperCase();
      const isNonChangeAction =
        action === 'STAMP' || action === 'APPROVAL_TICK' || action === 'CONFIRMATION';
      const isExplicitChangeAction =
        action === 'OVERRIDE' || action === 'STRIKEOUT' || action === 'SWAP_LIFT';
      const hasRevisedDiff = Boolean(
        vm.revisedText &&
          vm.revisedText.trim().length > 0 &&
          vm.revisedText.trim() !== (vm.printedText ?? '').trim()
      );
      let cls: GadMs2Classification = 'REQUIRES_ENGINEERING_REVIEW';
      if (transcribed) {
        const textCls = classifyMarkupTextMs2(transcribed);
        if (isNonChangeAction) {
          cls = 'REQUIRES_ENGINEERING_REVIEW';
        } else if (
          textCls === 'SUPPLY_LINE_IMPACT' ||
          (vm.overlappingParamKeys.length > 0 && (isExplicitChangeAction || hasRevisedDiff))
        ) {
          cls = 'SUPPLY_LINE_IMPACT';
        } else if (textCls === 'LOCAL_CONSTRUCTION_ONLY' && !isExplicitChangeAction) {
          cls = 'LOCAL_CONSTRUCTION_ONLY';
        }
      }
      const inkLabel =
        vm.inkColor === 'DIGITAL' ? 'Adobe Ink/Shape' : `${vm.inkColor} pen/ink`;
      const summaryVal = transcribed
        ? vm.printedText && vm.revisedText
          ? `${vm.printedText} → ${vm.revisedText} (${transcribed})`
          : transcribed
        : `Unverified ${inkLabel} markup (${vm.locationLabel}) — inspect Hi-Res proof`;
      const overlapNote =
        vm.overlappingParamKeys.length > 0
          ? ` Overlaps parameter(s): ${vm.overlappingParamKeys.join(', ')}.`
          : '';
      const targetLifts =
        vm.affectedElevators && vm.affectedElevators.length > 0
          ? vm.affectedElevators
          : pageLifts && pageLifts.length > 0
            ? pageLifts
            : hydratedElevators;

      findings.push({
        findingId: `vmarkup-${vm.markupId}`,
        layer: 'MARKUP_OR_COVERAGE',
        classification: cls,
        elevatorIds: targetLifts,
        sheetCategory: appPage.sheetCategory,
        sheetCode: appPage.sheetCode,
        slPageNumber: null,
        approvedPageNumber: appPage.pageNumber,
        parameterKey: 'visual_markup_change',
        title: `${inkLabel} Markup on Approved Page ${appPage.pageNumber} (${vm.locationLabel})`,
        slValue: vm.printedText ?? (vm.overlappingParamKeys.join(', ') || null),
        approvedValue: summaryVal,
        rationale:
          vm.source === 'VISION_API'
            ? `Visual markup transcribed by hybrid Vision client (confidence ${vm.confidence.toFixed(2)}).${overlapNote} Verify on Hi-Res proof (DEC-011 / DEC-028).`
            : `${inkLabel} visual markup detected by OpenCV gate.${overlapNote} Automatic transcription unavailable in offline mode — inspect Hi-Res proof (DEC-011 / DEC-028).`,
        slCropFilename: null,
        approvedCropFilename: null,
        locationLabel: vm.locationLabel,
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

      const isDigital =
        cand.detectorKind === 'DIGITAL_ANNOTATION' || cand.detectorKind === 'ADOBE_DIGITAL_MARKUP';
      const isBlackHw =
        cand.detectorKind === 'BLACK_HANDWRITING' || cand.detectorKind === 'BLACK_CROSSOUT_DIFF';

      findings.push({
        findingId: cand.findingId,
        layer: 'MARKUP_OR_COVERAGE',
        classification: cls,
        elevatorIds: cand.elevatorIds.length > 0 ? cand.elevatorIds : hydratedElevators,
        sheetCategory: cand.sheetCategory,
        sheetCode: cand.sheetCode,
        slPageNumber: cand.slPageNumber,
        approvedPageNumber: cand.approvedPageNumber,
        parameterKey: isDigital
          ? 'adobe_digital_annotation'
          : isBlackHw
            ? 'scanned_black_handwriting'
            : 'scanned_redline_ink',
        title: isDigital
          ? `Digital Annotation Markup (Approved p${cand.approvedPageNumber})`
          : isBlackHw
            ? `Black-Ink Handwritten Comment / Cross-Out (Approved p${cand.approvedPageNumber})`
            : `${cand.inkColor ?? 'Ink'} Handwritten Markup (Approved p${cand.approvedPageNumber})`,
        slValue: cand.nearestCadContext.join(' | ') || null,
        approvedValue: cand.ocrText || '(Visual comment preview — inspect crop)',
        rationale:
          cand.reviewReason ||
          'Comment/annotation captured from Customer-Approved sheet; inspect visual crop to confirm MS2 impact.',
        slCropFilename: cand.slCropFilename,
        approvedCropFilename: cand.approvedCropFilename,
        locationLabel: cand.locationLabel ?? computeLocationLabel(cand.approvedRectNorm),
        similarToExpanded: false,
        signOff: null,
      });
    }
  }

  return findings;
}
