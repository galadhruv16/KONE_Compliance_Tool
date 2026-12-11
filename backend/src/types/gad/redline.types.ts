import { GadSheetCategory } from './discovery.types.js';

export type GadRedlineDetectorKind =
  | 'COLOR_INK_HSV'
  | 'BLACK_CROSSOUT_DIFF'
  | 'ADOBE_DIGITAL_MARKUP';

export type GadVisionReaderMode = 'OFFLINE_OCR' | 'POC_VISION_API';

export interface GadRedlineFindingCandidate {
  findingId: string;
  pairId: string;
  slPageNumber: number | null;
  approvedPageNumber: number;
  sheetCategory: GadSheetCategory;
  sheetCode: string | null;
  elevatorIds: string[];
  detectorKind: GadRedlineDetectorKind;
  inkColor: 'RED' | 'BLUE' | 'MAGENTA' | 'HIGHLIGHTER' | 'BLACK_INK' | 'DIGITAL' | null;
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
}

export interface GadRedlineSummary {
  huntedAt: string;
  visionReaderMode: GadVisionReaderMode;
  pagesScanned: number;
  totalCandidates: number;
  colorInkCount: number;
  crossOutDiffCount: number;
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
