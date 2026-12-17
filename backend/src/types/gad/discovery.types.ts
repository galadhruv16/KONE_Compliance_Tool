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
