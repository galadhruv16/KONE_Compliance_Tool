import type {
  GadDeclaredElevatorRoster,
  GadDiscoverySummary,
  GadDocumentSlotMetadata,
  GadExtractionSummary,
  GadFloorChartSchedule,
  GadMappingSummary,
  GadMs2Classification,
  GadMs2Verdict,
  GadProjectStage,
  GadRosterVerificationState,
  GadSheetCategory,
  GadSubViewTag,
  GadTableRowSection,
} from './gad.js';
import type { DwgCadSignalSummary, DwgSlotMetadata } from './dwg.js';

export type ProjectOrigin = 'UNIFIED' | 'LEGACY_PDF' | 'LEGACY_DWG';
export type UnifiedSlotFormat = 'CAD' | 'PDF';
export type UnifiedSlotKey = 'sl' | 'approved';

export interface UnifiedPdfSourceFileEntry {
  fileIndex: number;
  originalFilename: string;
  relativePath: string;
  startPage: number;
  endPage: number;
  pageCount: number;
  sizeBytes: number;
}

export interface UnifiedPdfSlotData {
  format: 'PDF';
  uploadKind: 'SINGLE_PDF' | 'MULTI_PDF' | 'ZIP';
  sourceLabel: string;
  totalFilesReceived: number;
  ignoredFiles: Array<{ originalName: string; reason: string }>;
  sourceFiles: UnifiedPdfSourceFileEntry[];
  pdf: GadDocumentSlotMetadata;
}

export interface UnifiedCadSlotData {
  format: 'CAD';
  cad: DwgSlotMetadata;
}

export type UnifiedGadSlotData = UnifiedPdfSlotData | UnifiedCadSlotData;

export interface UnifiedProjectFindingCounts {
  supplyLineImpact: number;
  localConstructionOnly: number;
  requiresReview: number;
}

export interface UnifiedProjectWorkspace {
  projectId: string;
  origin: ProjectOrigin;
  projectName: string;
  towerOrScope: string;
  referenceNo: string;
  stage: GadProjectStage;
  createdAt: string;
  updatedAt: string;
  files: {
    sl: UnifiedGadSlotData | null;
    approved: UnifiedGadSlotData | null;
  };
  declaredRoster?: GadDeclaredElevatorRoster;
  rosterVerification?: GadRosterVerificationState;
  discoverySummary?: GadDiscoverySummary;
  mappingSummary?: GadMappingSummary;
  extractionSummary?: GadExtractionSummary;
  cadSignalSummary?: DwgCadSignalSummary;
  ms2Verdict: GadMs2Verdict;
  findingCounts: UnifiedProjectFindingCounts;
}

export interface ProjectListSummary {
  projectId: string;
  origin: ProjectOrigin;
  projectName: string;
  towerOrScope: string;
  referenceNo: string;
  stage: GadProjectStage;
  createdAt: string;
  updatedAt: string;
  slFormat: UnifiedSlotFormat | null;
  approvedFormat: UnifiedSlotFormat | null;
  elevatorCount: number;
  elevatorPreview: string[];
  ms2Verdict: GadMs2Verdict;
  findingCounts: UnifiedProjectFindingCounts;
  hasOrderFormSpecs: boolean;
}

export type ElevatorSpecStatus = 'EXTRACTED' | 'DISCOVERED_ONLY' | 'DECLARED_ONLY';
export type ElevatorMs2Status = GadMs2Classification | 'CLEAR' | 'PENDING';

export interface ProjectElevatorSummary {
  elevatorId: string;
  sapNumbers: string[];
  inheritedFrom: string | null;
  specStatus: ElevatorSpecStatus;
  hasSlDrawingSpecs: boolean;
  hasOrderFormSpecs: boolean;
  ms2Status: ElevatorMs2Status;
  quickSpecs: {
    productType: string | null;
    ratedLoad: string | null;
    ratedSpeed: string | null;
    floorsStops: string | null;
    travel: string | null;
    shaftSize: string | null;
  };
  slSourcePages: number[];
  sourceFormat: UnifiedSlotFormat | null;
}

export interface ElevatorSpecFieldView {
  canonicalKey: string;
  label: string;
  component: string;
  section: GadTableRowSection | 'OTHER';
  value: string;
  rawExtractedValue: string;
  numericValue: number | null;
  unit: string | null;
  sourcePage: number | null;
  sourceSheetCode: string | null;
  sourceCategory: GadSheetCategory | null;
  sourceView: GadSubViewTag | null;
  extractionMethod: string | null;
  verificationStatus: 'VERIFIED' | 'NEEDS_VERIFICATION' | 'UNVERIFIED';
  verificationNote: string | null;
  isVerifiedOverride: boolean;
  overrideComment: string | null;
  verifiedAt: string | null;
  inheritedFrom: string | null;
}

export interface ElevatorLandingEquipmentView {
  equipmentType: string;
  totalCount: number;
  sourcePage: number | null;
  sheetCode: string | null;
}

export interface ElevatorSlSourceSheetView {
  pageNumber: number;
  sheetCode: string | null;
  sheetCategory: GadSheetCategory;
  label: string;
}

export interface ElevatorSlDrawingSpecsView {
  disclaimer: string;
  hasData: boolean;
  sourceFormat: UnifiedSlotFormat | null;
  sourceRevisionUpdatedAt: string | null;
  inheritedFrom: string | null;
  sapNumber: string | null;
  gSheetCore: ElevatorSpecFieldView[];
  structuralDims: ElevatorSpecFieldView[];
  mslItems: ElevatorSpecFieldView[];
  landingEquipmentInventory: ElevatorLandingEquipmentView[];
  floorChart: {
    sourcePage: number | null;
    sheetCode: string | null;
    totalStops: number;
    travelSumMm: number | null;
    hasSideAColumn: boolean;
    hasSideCColumn: boolean;
    stops: GadFloorChartSchedule['stops'];
  } | null;
  sourceSheets: ElevatorSlSourceSheetView[];
}

export interface OrderFormSpecField {
  parameterKey: string;
  parameterLabel: string;
  category: string;
  value: string;
  unit?: string | null;
  sourcePage?: number | null;
  sourceSection?: string | null;
  sourceReference?: string | null;
  confidence?: number | null;
  notes?: string | null;
}

export interface OrderFormElevatorSpecs {
  elevatorId: string;
  sapNumber?: string | null;
  sourceDocumentName?: string | null;
  extractedAt?: string | null;
  fields: OrderFormSpecField[];
}

export interface ProjectOrderFormSummary {
  status: 'NOT_CONFIGURED' | 'PENDING_MERGE' | 'READY';
  updatedAt: string | null;
  sourceDocumentName: string | null;
  elevatorCount: number;
  providerName: string | null;
}

export interface OrderFormElevatorSpecsView {
  status: 'NOT_CONFIGURED' | 'PENDING_MERGE' | 'READY';
  providerName: string | null;
  sourceDocumentName: string | null;
  updatedAt: string | null;
  matchedBy: 'ELEVATOR_ID' | 'SAP_NUMBER' | null;
  elevator: OrderFormElevatorSpecs | null;
}

export interface ProjectElevatorSpecsResponse {
  projectId: string;
  projectName: string;
  origin: ProjectOrigin;
  elevatorId: string;
  allElevatorIds: string[];
  sapNumbers: string[];
  ms2Status: ElevatorMs2Status;
  slDrawings: ElevatorSlDrawingSpecsView;
  orderForm: OrderFormElevatorSpecsView;
}

export interface ProjectDashboardResponse {
  project: UnifiedProjectWorkspace;
  isNewEmptyProject: boolean;
  gadStatus: {
    hasSlFiles: boolean;
    hasApprovedFiles: boolean;
    slFormat: UnifiedSlotFormat | null;
    approvedFormat: UnifiedSlotFormat | null;
    stage: GadProjectStage;
    ms2Verdict: GadMs2Verdict;
    findingCounts: UnifiedProjectFindingCounts;
    overlaySupported: boolean;
  };
  orderFormSummary: ProjectOrderFormSummary;
  elevators: ProjectElevatorSummary[];
}

export type ProjectNavSection = 'dashboard' | 'elevators' | 'gad' | 'ktoc-tds';
