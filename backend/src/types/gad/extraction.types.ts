import { GadSheetCategory, GadSubViewTag } from './discovery.types.js';

export type GadPdfSlot = 'slPdf' | 'approvedPdf';
export type GadPdfSlotKey = 'sl' | 'approved';

export type GadExtractionMethod =
  | 'NATIVE_TEXT'
  | 'CAD_ANNOT_TEXT'
  | 'ADOBE_MARKUP'
  | 'RAPIDOCR_CROP'
  | 'HYBRID';

export interface GadSpecParamEntry {
  parameterName: string;
  canonicalKey: string | null;
  component?: string;
  elevatorScope: string[];
  rawValue: string;
  numericValue: number | null;
  unit: string | null;
  sourcePage: number;
  sourceRegion: 'SPEC_TABLE' | 'DIMENSION_CALLOUT' | 'NOTE_BLOCK' | 'ANNOTATION';
  extractionMethod: GadExtractionMethod;
  confidence: number;
  rectNorm?: [number, number, number, number];
  verificationStatus?: 'VERIFIED' | 'NEEDS_VERIFICATION';
  verificationNote?: string;
  markupLocked?: boolean;
  alternateValues?: string[];
  fallbackSource?: 'G_SHEET' | 'A_SHEET' | 'B_SHEET' | null;
  sourceView?: GadSubViewTag | null;
}

export interface GadFloorStopRow {
  floorNo: number | null;
  floorMark: string;
  serviceSideA: string | null;
  serviceSideC: string | null;
  floorDistanceMm: number | null;
  cumulativeLevelMm: number | null;
  landingDevices: string[];
  distanceVerification?: 'VERIFIED' | 'NEEDS_VERIFICATION';
  sideAVerification?: 'VERIFIED' | 'NEEDS_VERIFICATION';
  sideCVerification?: 'VERIFIED' | 'NEEDS_VERIFICATION';
}

export interface GadFloorChartSchedule {
  scheduleId: string;
  elevatorIds: string[];
  sourcePage: number;
  totalRows: number;
  travelSumMm?: number;
  hasSideAColumn?: boolean;
  hasSideCColumn?: boolean;
  signalizationSeries: string | null;
  fixtureBindings: Array<{
    deviceCode: string;
    description: string;
    sideA: string | null;
    sideC: string | null;
  }>;
  stops: GadFloorStopRow[];
  extractionMethod: GadExtractionMethod;
  confidence: number;
}

export interface GadDigitalAnnotationRecord {
  annotId: string;
  sourcePage: number;
  subtype: string;
  author: string | null;
  subject: string | null;
  content: string;
  modifiedAt: string | null;
  rectNorm: [number, number, number, number];
  nearestCadContext: string[];
}

export interface GadLandingEquipmentCount {
  deviceFamily: string;
  count: number;
  codes: string[];
  elevatorScope: string[];
  sourcePage: number;
}

export interface GadVisualMarkupSignal {
  markupId: string;
  pageNumber: number;
  kind: 'COLOR_INK' | 'ADOBE_INK_CLUSTER' | 'ADOBE_SHAPE';
  inkColor: string;
  rectNorm: [number, number, number, number];
  locationLabel: string;
  overlappingParamKeys: string[];
  visionTranscription: string | null;
  markupAction: string | null;
  printedText: string | null;
  revisedText: string | null;
  affectedElevators: string[];
  confidence: number;
  source: 'OPENCV_GATE' | 'VISION_API';
}

export interface GadPageExtractionResult {
  slot: GadPdfSlot;
  pageNumber: number;
  sheetCategory: GadSheetCategory;
  sheetCode: string | null;
  extractionMethod: GadExtractionMethod;
  specParams: GadSpecParamEntry[];
  dimensionCallouts: GadSpecParamEntry[];
  floorCharts: GadFloorChartSchedule[];
  digitalAnnotations: GadDigitalAnnotationRecord[];
  visualMarkups?: GadVisualMarkupSignal[];
  landingEquipmentInventory?: GadLandingEquipmentCount[];
  warnings: string[];
  dimOcrFallbackUsed?: boolean;
}

export interface GadExtractionSummary {
  extractedAt: string;
  mappingVersion: number;
  slPagesExtracted: number;
  approvedPagesExtracted: number;
  specParamCount: number;
  dimensionCalloutCount: number;
  floorChartCount: number;
  digitalAnnotationCount: number;
}

export interface GadProjectExtractionData {
  version: number;
  mappingVersion: number;
  extractedAt: string;
  slPages: GadPageExtractionResult[];
  approvedPages: GadPageExtractionResult[];
  summary: GadExtractionSummary;
}
