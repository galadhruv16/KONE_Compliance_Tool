import { GadSheetCategory } from './discovery.types.js';

export type GadRedlineDetectorKind =
  | 'DIGITAL_ANNOTATION'
  | 'COLOR_INK_HSV'
  | 'BLACK_HANDWRITING'
  | 'BLACK_CROSSOUT_DIFF'
  | 'ADOBE_DIGITAL_MARKUP';

export type GadVisionReaderMode = 'OFFLINE_OCR' | 'POC_VISION_API';

export type GadRedlineInkColor =
  | 'RED'
  | 'BLUE'
  | 'GREEN'
  | 'PURPLE'
  | 'MAGENTA'
  | 'HIGHLIGHTER'
  | 'BLACK_INK'
  | 'DIGITAL';

export interface GadRedlineFindingCandidate {
  findingId: string;
  pairId: string;
  slPageNumber: number | null;
  approvedPageNumber: number;
  sheetCategory: GadSheetCategory;
  sheetCode: string | null;
  elevatorIds: string[];
  detectorKind: GadRedlineDetectorKind;
  inkColor: GadRedlineInkColor | null;
  locationLabel?: string;
  approvedRectNorm: [number, number, number, number];
  slRectNorm: [number, number, number, number] | null;
  approvedCropFilename: string;
  slCropFilename: string | null;
  ocrText: string;
  nearestCadContext: string[];
  ocrConfidence: number;
  visionReaderMode: GadVisionReaderMode;
  requiresHumanReview: boolean;
  reviewReason: string | null;
}

export interface GadRedlineNoiseFilteredItem {
  sourcePage: number;
  category: 'GRID_BUBBLE' | 'APPROVAL_STAMP' | 'BORDER_FRAME' | 'SHIFTED_CAD_BLOCK';
  label: string;
  rectNorm: [number, number, number, number];
  locationLabel?: string;
  inkColor?: GadRedlineInkColor | null;
  cropFilename?: string | null;
  reason?: string;
}

export interface GadRedlineSummary {
  huntedAt: string;
  visionReaderMode: GadVisionReaderMode;
  pagesScanned: number;
  totalCandidates: number;
  colorInkCount: number;
  crossOutDiffCount: number;
  digitalAnnotationCount?: number;
  blackHandwritingCount?: number;
  ignoredStampCount?: number;
  noiseFilteredCount: number;
  requiresReviewCount: number;
}

export interface GadProjectRedlineData {
  version: number;
  extractionVersion: number;
  huntedAt: string;
  visionReaderMode: GadVisionReaderMode;
  candidates: GadRedlineFindingCandidate[];
  filteredNoise: GadRedlineNoiseFilteredItem[];
  summary: GadRedlineSummary;
}
