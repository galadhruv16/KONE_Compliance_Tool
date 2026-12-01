export type GadProjectStage =
  | 'CREATED'
  | 'FILES_UPLOADED'
  | 'TRIAGED'
  | 'DISCOVERED'
  | 'MAPPED'
  | 'COMPARED';

export type GadMs2Verdict =
  | 'PENDING'
  | 'BLOCKED'
  | 'CLEAR_WITH_LOCAL_NOTES'
  | 'REQUIRES_REVIEW';

export type GadPdfSlot = 'slPdf' | 'approvedPdf';
export type GadPdfSlotKey = 'sl' | 'approved';

export type GadPageEncodingKind =
  | 'VARIPDM_VECTOR_STROKES'
  | 'AUTOCAD_SHX'
  | 'ADOBE_ANNOTATED_TEXT'
  | 'PURE_SCAN_NO_TEXT'
  | 'MIXED_OR_VECTOR_TEXT'
  | 'UNKNOWN';

export type GadTriagePageClass =
  | 'CAD_DRAWING'
  | 'ADMIN_NON_DRAWING'
  | 'FINISHES_OR_SUPPLEMENTAL';

export type GadSheetCategory =
  | 'G_SHEET'
  | 'I_SHEET'
  | 'LAYOUT_A_SHEET'
  | 'LAYOUT_B_SHEET'
  | 'FLOOR_CHART'
  | 'UNKNOWN_NEEDS_REVIEW';

export type GadSimilarToRuleType =
  | 'SIMILAR_TO'
  | 'MIRROR'
  | 'ALL_ELEVATORS_SAME'
  | 'TYPICAL_FOR';

export interface GadSimilarToRule {
  rawText: string;
  ruleType: GadSimilarToRuleType;
  primaryLiftId?: string | null;
  coveredLiftIds: string[];
}

export interface GadPageDiscovery {
  pageNumber: number;
  sheetCategory: GadSheetCategory;
  sheetCode: string | null;
  drawingNumber: string | null;
  revisionTag: string | null;
  sheetPageLabel: string | null;
  towerOrGroupTags: string[];
  equipmentRaw: string | null;
  elevatorIds: string[];
  similarToRules: GadSimilarToRule[];
  exceptionNotes: string[];
  sourceMethod: 'NATIVE_AND_SHX' | 'RAPIDOCR_REGIONS' | 'HYBRID';
  confidence: number;
  reasons: string[];
}

export interface GadDiscoverySummary {
  completedAt: string;
  slDiscoveredElevators: string[];
  approvedDiscoveredElevators: string[];
  mergedElevators: string[];
  slSheetCounts: Record<GadSheetCategory, number>;
  approvedSheetCounts: Record<GadSheetCategory, number>;
  similarToRuleCount: number;
  unknownSheetCount: number;
}

export type GadElevatorMatchStatus = 'MATCHED' | 'SL_ONLY' | 'APPROVED_ONLY';

export interface GadElevatorMappingEntry {
  elevatorId: string;
  inSl: boolean;
  inApproved: boolean;
  status: GadElevatorMatchStatus;
  similarToElevatorId: string | null;
  notes: string;
}

export type GadSheetPairKind =
  | 'EXACT_MATCH'
  | 'SIMILAR_TO_LINK'
  | 'FLOOR_CHART_LINK'
  | 'UNMATCHED_SL_SHEET'
  | 'UNMATCHED_APPROVED_SHEET'
  | 'MANUAL_LINK';

export type GadPairResolutionStatus =
  | 'PROPOSED'
  | 'CONFIRMED'
  | 'INTENTIONALLY_OMITTED'
  | 'FLAGGED_MISSING';

export interface GadSheetPairMapping {
  pairId: string;
  pairKind: GadSheetPairKind;
  sheetCategory: GadSheetCategory;
  label: string;
  slPageNumbers: number[];
  approvedPageNumbers: number[];
  coveredElevators: string[];
  resolutionStatus: GadPairResolutionStatus;
  notes: string;
}

export interface GadProjectMapping {
  version: number;
  locked: boolean;
  generatedAt: string;
  lockedAt: string | null;
  elevators: GadElevatorMappingEntry[];
  sheetPairs: GadSheetPairMapping[];
}

export interface GadMappingSummary {
  locked: boolean;
  totalElevators: number;
  matchedElevators: number;
  totalSheetPairs: number;
  pairedCount: number;
  unmatchedSlCount: number;
  unmatchedApprovedCount: number;
  floorChartLinkCount: number;
  similarToLinkCount: number;
  updatedAt: string;
}

export interface GadPageTriageState {
  pageNumber: number;
  pageClass: GadTriagePageClass;
  autoSkipped: boolean;
  effectiveSkipped: boolean;
  manualOverride: 'INCLUDE' | 'SKIP' | null;
  detectedRotationFixDeg: 0 | 90 | 180 | 270;
  effectiveRotationDeg: 0 | 90 | 180 | 270;
  skewDeg: number;
  confidence: number;
  reasons: string[];
  normThumbFilename: string;
}

export interface GadTriageSummary {
  totalPages: number;
  activeDrawingPages: number;
  skippedAdminPages: number;
  rotatedPagesAdjusted: number;
  completedAt: string;
}

export interface GadPageInventoryItem {
  pageNumber: number;
  widthPt: number;
  heightPt: number;
  orientation: 'LANDSCAPE' | 'PORTRAIT';
  pdfRotationDeg: number;
  textCharCount: number;
  vectorPathCount: number;
  imageCount: number;
  annotCount: number;
  hasShxAnnotations: boolean;
  hasAdobeMarkups: boolean;
  encodingKind: GadPageEncodingKind;
  thumbFilename: string;
}

export interface GadDocumentSlotMetadata {
  originalName: string;
  storedFilename: 'sl.pdf' | 'approved.pdf';
  sizeBytes: number;
  pageCount: number | null;
  uploadedAt: string;
  producer?: string;
  creator?: string;
  documentEncodingSummary?: GadPageEncodingKind;
  pages?: GadPageInventoryItem[];
  triage?: GadPageTriageState[];
  discovery?: GadPageDiscovery[];
}

export interface GadFindingCounts {
  supplyLineImpact: number;
  localConstructionOnly: number;
  requiresReview: number;
}

export interface GadProjectWorkspace {
  projectId: string;
  projectName: string;
  towerOrScope: string;
  referenceNo: string;
  stage: GadProjectStage;
  createdAt: string;
  updatedAt: string;
  files: {
    slPdf: GadDocumentSlotMetadata | null;
    approvedPdf: GadDocumentSlotMetadata | null;
  };
  triageSummary?: GadTriageSummary;
  discoverySummary?: GadDiscoverySummary;
  mappingSummary?: GadMappingSummary;
  ms2Verdict: GadMs2Verdict;
  findingCounts: GadFindingCounts;
}

export interface CreateGadProjectInput {
  projectName: string;
  towerOrScope?: string;
  referenceNo?: string;
}
