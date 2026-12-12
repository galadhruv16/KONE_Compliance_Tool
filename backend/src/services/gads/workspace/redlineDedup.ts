import {
  GadDocumentSlotMetadata,
  GadProjectMapping,
  GadRedlineFindingCandidate,
} from '../../../types/gad.js';
import { RedlineHuntPairInput } from '../redlineHunt.service.js';

export function rectIoU(
  a: [number, number, number, number],
  b: [number, number, number, number]
): number {
  const ix0 = Math.max(a[0], b[0]);
  const iy0 = Math.max(a[1], b[1]);
  const ix1 = Math.min(a[2], b[2]);
  const iy1 = Math.min(a[3], b[3]);
  const iw = Math.max(0, ix1 - ix0);
  const ih = Math.max(0, iy1 - iy0);
  const inter = iw * ih;
  if (inter <= 0) return 0;
  const areaA = Math.max(0, a[2] - a[0]) * Math.max(0, a[3] - a[1]);
  const areaB = Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}

/** Merge duplicate redline detections at the same Approved-page box when multiple SL sheets map to one Approved sheet. */
export function deduplicateRedlineCandidates(
  candidates: GadRedlineFindingCandidate[]
): GadRedlineFindingCandidate[] {
  const deduped: GadRedlineFindingCandidate[] = [];
  for (const cand of candidates) {
    const existing = deduped.find(
      (item) =>
        item.approvedPageNumber === cand.approvedPageNumber &&
        item.detectorKind === cand.detectorKind &&
        item.inkColor === cand.inkColor &&
        rectIoU(item.approvedRectNorm, cand.approvedRectNorm) >= 0.65
    );
    if (!existing) {
      deduped.push({ ...cand, elevatorIds: [...cand.elevatorIds] });
      continue;
    }
    existing.elevatorIds = Array.from(
      new Set([...existing.elevatorIds, ...cand.elevatorIds])
    ).sort();
    if (!existing.slPageNumber && cand.slPageNumber) {
      existing.slPageNumber = cand.slPageNumber;
      existing.slRectNorm = cand.slRectNorm;
      existing.slCropFilename = cand.slCropFilename;
    }
    if (!existing.ocrText && cand.ocrText) {
      existing.ocrText = cand.ocrText;
      existing.ocrConfidence = Math.max(existing.ocrConfidence, cand.ocrConfidence);
    }
    if (!existing.locationLabel && cand.locationLabel) {
      existing.locationLabel = cand.locationLabel;
    }
  }
  return deduped;
}

export function buildRedlineHuntPairs(
  mapping: GadProjectMapping,
  slFile: GadDocumentSlotMetadata,
  appFile: GadDocumentSlotMetadata
): RedlineHuntPairInput[] {
  const slTriageMap = new Map((slFile.triage ?? []).map((t) => [t.pageNumber, t]));
  const appTriageMap = new Map((appFile.triage ?? []).map((t) => [t.pageNumber, t]));
  const slDiscMap = new Map((slFile.discovery ?? []).map((d) => [d.pageNumber, d]));
  const appDiscMap = new Map((appFile.discovery ?? []).map((d) => [d.pageNumber, d]));

  const huntPairs: RedlineHuntPairInput[] = [];
  const seenPagePairs = new Set<string>();
  for (const pair of mapping.sheetPairs) {
    if (pair.resolutionStatus === 'INTENTIONALLY_OMITTED') continue;
    if (pair.approvedPageNumbers.length === 0) continue;

    const slPageNums: Array<number | null> =
      pair.slPageNumbers.length > 0 ? pair.slPageNumbers : [null];
    const useLiftOverlapNarrowing =
      pair.approvedPageNumbers.length > 1 && pair.slPageNumbers.length > 1;

    const slPoolByApp = new Map<number, Array<number | null>>();
    for (const appPageNum of pair.approvedPageNumbers) {
      if (!useLiftOverlapNarrowing) {
        slPoolByApp.set(appPageNum, slPageNums);
        continue;
      }
      const appLifts = new Set(appDiscMap.get(appPageNum)?.elevatorIds ?? []);
      const overlapping =
        appLifts.size > 0
          ? slPageNums.filter((slNo) => {
              if (!slNo) return false;
              const slLifts = slDiscMap.get(slNo)?.elevatorIds ?? [];
              return slLifts.some((id) => appLifts.has(id));
            })
          : [];
      slPoolByApp.set(appPageNum, overlapping.length > 0 ? overlapping : slPageNums);
    }

    for (const slPageNum of slPageNums) {
      const slTri = slPageNum ? slTriageMap.get(slPageNum) : undefined;
      for (const appPageNum of pair.approvedPageNumbers) {
        const allowedSl = slPoolByApp.get(appPageNum) ?? slPageNums;
        if (!allowedSl.includes(slPageNum)) continue;
        const pairKey = `${slPageNum ?? 'null'}|${appPageNum}`;
        if (seenPagePairs.has(pairKey)) continue;
        seenPagePairs.add(pairKey);

        const appTri = appTriageMap.get(appPageNum);
        huntPairs.push({
          pairId: pair.pairId,
          sheetCategory: pair.sheetCategory,
          sheetCode: pair.label,
          elevatorIds: pair.coveredElevators,
          slPage: slPageNum
            ? {
                pageNumber: slPageNum,
                rotationDeg: slTri?.effectiveRotationDeg ?? 0,
                skewDeg: slTri?.skewDeg ?? 0,
              }
            : null,
          approvedPage: {
            pageNumber: appPageNum,
            rotationDeg: appTri?.effectiveRotationDeg ?? 0,
            skewDeg: appTri?.skewDeg ?? 0,
          },
        });
      }
    }
  }
  return huntPairs;
}
