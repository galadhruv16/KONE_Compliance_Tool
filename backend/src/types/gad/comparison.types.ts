import { GadSheetCategory } from './discovery.types.js';

export type GadMs2Verdict =
  | 'PENDING'
  | 'BLOCKED'
  | 'CLEAR_WITH_LOCAL_NOTES'
  | 'REQUIRES_REVIEW';

export interface GadFindingCounts {
  supplyLineImpact: number;
  localConstructionOnly: number;
  requiresReview: number;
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
