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
  diffCount: number;
  rows: GadFloorDiffCell[];
}

export interface GadProjectComparisonResult {
  version: number;
  comparedAt: string;
  extractionVersion: number;
  redlineVersion: number | null;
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
}
