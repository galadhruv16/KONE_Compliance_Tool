import { GadSheetCategory } from './discovery.types.js';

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
