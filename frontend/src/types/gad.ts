export type GadProjectStage =
  | 'CREATED'
  | 'FILES_UPLOADED'
  | 'TRIAGED'
  | 'ROSTER_PENDING'
  | 'ROSTER_CONFIRMED'
  | 'DISCOVERED'
  | 'MAPPED'
  | 'EXTRACTED'
  | 'REDLINES_HUNTED'
  | 'COMPARED';

export interface GadDeclaredElevatorRoster {
  expectedCount: number;
  declaredNames: string[];
  updatedAt: string;
}

export interface GadGSheetProbePage {
  pageNumber: number;
  sheetCode: string | null;
  drawingNumber: string | null;
  equipmentRaw: string | null;
  detectedElevators: string[];
  sapByElevator: Record<string, string>;
  similarToCoveredElevators: string[];
  sourceMethod: 'NATIVE_AND_SHX' | 'RAPIDOCR_REGIONS' | 'HYBRID';
  confidence: number;
}

export interface GadGSheetScanSlotResult {
  totalActivePagesChecked: number;
  gSheetPages: GadGSheetProbePage[];
  detectedElevators: string[];
  sapByElevator: Record<string, string>;
  warnings: string[];
}

export type GadRosterMatchStatus =
  | 'EXACT_MATCH'
  | 'MINOR_DIFF_MATCH'
  | 'PARTIAL_PDF_MATCH'
  | 'AMBIGUOUS_CONFLICT'
  | 'MISSING_IN_GSHEET'
  | 'EXTRA_IN_GSHEET';

export type GadRosterUserDecision =
  | 'PENDING'
  | 'APPROVED_SCANNED'
  | 'KEEP_DECLARED'
  | 'CUSTOM_NAME'
  | 'MANUAL_LINK'
  | 'EXCLUDED';

export interface GadRosterReconciliationItem {
  itemId: string;
  declaredName: string | null;
  slDetectedName: string | null;
  slPageNumbers: number[];
  slSapNumber: string | null;
  approvedDetectedName: string | null;
  approvedPageNumbers: number[];
  approvedSapNumber: string | null;
  matchStatus: GadRosterMatchStatus;
  diffReason: string;
  candidateOptions: string[];
  suggestedCanonicalId: string | null;
  userDecision: GadRosterUserDecision;
  resolvedCanonicalId: string | null;
}

export interface GadConfirmedElevatorEntry {
  canonicalId: string;
  declaredName: string | null;
  aliases: string[];
  sapNumbers: string[];
  inSlGSheet: boolean;
  inApprovedGSheet: boolean;
}

export interface GadRosterVerificationState {
  status: 'PENDING_SCAN' | 'NEEDS_CONFIRMATION' | 'CONFIRMED';
  scannedAt: string | null;
  confirmedAt: string | null;
  slScan: GadGSheetScanSlotResult | null;
  approvedScan: GadGSheetScanSlotResult | null;
  expectedCount: number;
  detectedUniqueCount: number;
  hasConflicts: boolean;
  countMismatch: boolean;
  items: GadRosterReconciliationItem[];
  confirmedRoster: GadConfirmedElevatorEntry[];
}

export interface GadRosterDecisionInput {
  itemId: string;
  decision: Exclude<GadRosterUserDecision, 'PENDING'>;
  customName?: string;
  linkedScannedName?: string;
}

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
  | 'LANDING_DRAWING'
  | 'CAR_INTERIOR_DRAWING'
  | 'COP_DRAWING'
  | 'UNKNOWN_NEEDS_REVIEW';

export type GadSimilarToRuleType =
  | 'SIMILAR_TO'
  | 'MIRROR'
  | 'ALL_ELEVATORS_SAME'
  | 'TYPICAL_FOR';

export type GadSubViewTag =
  | 'TECH_SPEC_TABLE'
  | 'CAR_SHAFT_SECTION'
  | 'CAR_SHAFT_PLAN'
  | 'LIFT_SECTION_VIEW'
  | 'MACHINE_ROOM_PLAN'
  | 'SHAFT_OVERVIEW'
  | 'HOOK_TERRACE_PLAN'
  | 'AUTHORITY_CLEARANCE_TABLE'
  | 'BUILDER_PIT_FORCES'
  | 'BUILDER_GUIDE_RAILS'
  | 'REACTION_LOADS_MR'
  | 'REACTION_LOADS_PIT'
  | 'LANDING_OPENING_VIEW'
  | 'FLOOR_CHART_SCHEDULE'
  | 'CAR_INTERIOR_ITEMS'
  | 'COP_PANEL_VIEW'
  | 'BRACKET_DETAIL';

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
  contractElevatorIds?: string[];
  subViews?: GadSubViewTag[];
  discoveryMode?: 'TITLE_BLOCK_CONVENTION' | 'CONTENT_DRIVEN';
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

export interface GadScanQuality {
  level: 'GOOD' | 'FAIR' | 'POOR';
  blurScore: number;
  contrastScore: number;
  effectiveDpi: number | null;
  warning: string | null;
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
  scanQuality?: GadScanQuality;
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
  declaredRoster?: GadDeclaredElevatorRoster;
  rosterVerification?: GadRosterVerificationState;
  discoverySummary?: GadDiscoverySummary;
  mappingSummary?: GadMappingSummary;
  extractionSummary?: GadExtractionSummary;
  redlineSummary?: GadRedlineSummary;
  ms2Verdict: GadMs2Verdict;
  findingCounts: GadFindingCounts;
}

export type GadExtractionMethod =
  | 'NATIVE_TEXT'
  | 'CAD_ANNOT_TEXT'
  | 'ADOBE_MARKUP'
  | 'RAPIDOCR_CROP'
  | 'HYBRID';

export interface GadSpecParamEntry {
  parameterName: string;
  canonicalKey: string | null;
  elevatorScope: string[];
  rawValue: string;
  numericValue: number | null;
  unit: string | null;
  sourcePage: number;
  sourceRegion: 'SPEC_TABLE' | 'DIMENSION_CALLOUT' | 'NOTE_BLOCK' | 'ANNOTATION';
  extractionMethod: GadExtractionMethod;
  confidence: number;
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
  verificationStatus?: 'VERIFIED' | 'NEEDS_VERIFICATION';
  verificationNote?: string;
  markupLocked?: boolean;
  alternateValues?: string[];
  fallbackSource?: 'G_SHEET' | 'A_SHEET' | 'B_SHEET' | null;
  sourceView?: GadSubViewTag | null;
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

export type GadFindingLayer =
  | 'SPEC_DIMENSION_DIFF'
  | 'FLOOR_CHART_DIFF'
  | 'MARKUP_OR_COVERAGE';

export type GadMs2Classification =
  | 'SUPPLY_LINE_IMPACT'
  | 'LOCAL_CONSTRUCTION_ONLY'
  | 'REQUIRES_ENGINEERING_REVIEW';

export interface GadEngineerSignOff {
  decision: 'CONFIRMED_SL_IMPACT' | 'CONFIRMED_LOCAL_ONLY' | 'FLAGGED_CUSTOMER_CLARIFICATION';
  effectiveClassification: GadMs2Classification;
  comment: string;
  signedOffAt: string;
}

export interface GadComparisonFinding {
  findingId: string;
  layer: GadFindingLayer;
  classification: GadMs2Classification;
  elevatorIds: string[];
  sheetCategory: GadSheetCategory;
  sheetCode: string | null;
  slPageNumber: number | null;
  approvedPageNumber: number | null;
  parameterKey: string;
  title: string;
  slValue: string | null;
  approvedValue: string | null;
  rationale: string;
  slCropFilename: string | null;
  approvedCropFilename: string | null;
  locationLabel?: string | null;
  similarToExpanded: boolean;
  signOff: GadEngineerSignOff | null;
}

export interface GadFloorDiffCell {
  floorNo: number | null;
  floorMarkSl: string | null;
  floorMarkApproved: string | null;
  serviceSideASl: string | null;
  serviceSideAApproved: string | null;
  serviceSideCSl: string | null;
  serviceSideCApproved: string | null;
  distanceMmSl: number | null;
  distanceMmApproved: number | null;
  devicesSl: string[];
  devicesApproved: string[];
  hasDifference: boolean;
  classification: GadMs2Classification | null;
  diffReasons: string[];
}

export interface GadElevatorFloorDiffMatrix {
  elevatorId: string;
  slSourcePage: number | null;
  approvedSourcePage: number | null;
  totalStopsSl: number;
  totalStopsApproved: number;
  travelSumMmSl?: number | null;
  travelSumMmApproved?: number | null;
  gSheetTravelMmSl?: number | null;
  gSheetTravelMmApproved?: number | null;
  diffCount: number;
  rows: GadFloorDiffCell[];
}

export type GadTableRowSection = 'G_SHEET_CORE' | 'STRUCTURAL_DIM' | 'MSL_ITEMS';

export type GadTableRowStatus = 'MATCH' | 'MISMATCH' | 'VERIFY' | 'MISSING';

export type GadRowVerifyDecision =
  | 'CONFIRMED_MATCH_OCR_CORRECTED'
  | 'CONFIRMED_SL_IMPACT'
  | 'CONFIRMED_LOCAL_ONLY';

export interface GadRowVerificationOverride {
  decision: GadRowVerifyDecision;
  correctedSlValue: string | null;
  correctedApprovedValue: string | null;
  comment: string;
  verifiedAt: string;
}

export interface GadElevatorComparisonRow {
  rowId: string;
  elevatorId: string;
  section: GadTableRowSection;
  parameterKey: string;
  parameterLabel: string;
  component: string;
  slSheetCode: string | null;
  slPageNumber: number | null;
  approvedSheetCode: string | null;
  approvedPageNumber: number | null;
  slValue: string | null;
  approvedValue: string | null;
  status: GadTableRowStatus;
  initialStatus: GadTableRowStatus;
  verificationNote: string | null;
  fallbackSource?: 'G_SHEET' | 'A_SHEET' | 'B_SHEET' | null;
  slRectNorm?: [number, number, number, number] | null;
  approvedRectNorm?: [number, number, number, number] | null;
  linkedFindingId: string | null;
  linkedPhysicsFindingIds?: string[];
  override: GadRowVerificationOverride | null;
}

export interface GadElevatorComparisonTable {
  elevatorId: string;
  inheritedFrom: string | null;
  counts: {
    total: number;
    match: number;
    mismatch: number;
    verify: number;
    missing: number;
  };
  rows: GadElevatorComparisonRow[];
}

export type GadActionSummaryBucket =
  | 'SL_CHANGE'
  | 'MISSING_VALUE'
  | 'NEEDS_VERIFICATION'
  | 'LOCAL_NOTE';

export type GadActionSummarySource =
  | 'G_SHEET_CORE'
  | 'STRUCTURAL_DIM'
  | 'MSL_ITEMS'
  | 'FLOOR_CHART'
  | 'NATIVE_ANNOTATION'
  | 'COVERAGE';

export interface GadActionSummaryItem {
  itemId: string;
  elevatorId: string;
  bucket: GadActionSummaryBucket;
  source: GadActionSummarySource;
  parameterKey: string;
  parameterLabel: string;
  sheetCode: string | null;
  slSheetCode: string | null;
  slPageNumber: number | null;
  approvedSheetCode: string | null;
  approvedPageNumber: number | null;
  slValue: string | null;
  approvedValue: string | null;
  sentence: string;
  linkedRowId: string | null;
  linkedFindingId: string | null;
  groupSignature: string;
}

export interface GadElevatorActionSummary {
  elevatorId: string;
  inheritedFrom: string | null;
  counts: {
    slChanges: number;
    missingValues: number;
    needsVerification: number;
    localNotes: number;
  };
  items: GadActionSummaryItem[];
}

export interface GadProjectActionSummary {
  generatedAt: string;
  elevators: GadElevatorActionSummary[];
  projectWideItems: GadActionSummaryItem[];
  totals: {
    slChanges: number;
    missingValues: number;
    needsVerification: number;
    localNotes: number;
    cleanElevators: number;
  };
}

export interface GadProjectComparisonResult {
  version: number;
  comparedAt: string;
  extractionVersion: number;
  redlineVersion: number | null;
  rulePackVersion?: string;
  ms2Verdict: GadMs2Verdict;
  findingCounts: GadFindingCounts;
  hydratedElevators: string[];
  similarToExpansions: Array<{
    elevatorId: string;
    inheritedFrom: string;
    note: string;
  }>;
  findings: GadComparisonFinding[];
  floorDiffMatrices: GadElevatorFloorDiffMatrix[];
  elevatorTables?: GadElevatorComparisonTable[];
  actionSummary?: GadProjectActionSummary;
}

export interface CreateGadProjectPayload {
  projectName: string;
  towerOrScope?: string;
  referenceNo?: string;
  declaredRoster?: {
    expectedCount: number;
    declaredNames: string[];
  };
}

export type GadProjectStep =
  | 'setup'
  | 'upload'
  | 'roster'
  | 'mapping'
  | 'processing'
  | 'results';

export type GadProgressStatus = 'IDLE' | 'RUNNING' | 'COMPLETED' | 'FAILED';

export type GadProgressOperation =
  | 'IDLE'
  | 'UPLOAD_INSPECT'
  | 'TRIAGE'
  | 'GSHEET_SCAN'
  | 'DISCOVERY_AND_PROPOSE'
  | 'EXTRACT_AND_COMPARE';

export interface GadProgressEvent {
  projectId: string;
  operation: GadProgressOperation;
  status: GadProgressStatus;
  phase: string;
  percent: number;
  current: number;
  total: number;
  message: string;
  pageNumber?: number;
  sheetCode?: string;
  updatedAt: string;
  error?: { code: string; message: string };
}
