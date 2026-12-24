import type {
  GadDeclaredElevatorRoster,
  GadDiscoverySummary,
  GadExtractionSummary,
  GadFindingCounts,
  GadMappingSummary,
  GadMs2Classification,
  GadMs2Verdict,
  GadPageDiscovery,
  GadProjectComparisonResult,
  GadProjectExtractionData,
  GadProjectStage,
  GadRosterVerificationState,
  GadSheetCategory,
} from './gad.js';

export type DwgSlot = 'slDwg' | 'approvedDwg';
export type DwgSlotKey = 'sl' | 'approved';

export type DwgSheetHealthStatus =
  | 'HEALTHY'
  | 'UNRESOLVED_XREF'
  | 'EXPLODED_OR_RASTER_UNREADABLE'
  | 'BORDER_FALLBACK'
  | 'CONVERSION_FAILED';

export interface DwgIgnoredFileRecord {
  originalName: string;
  reason: string;
}

export interface DwgSheetInventoryItem {
  sheetIndex: number;
  pageNumber: number;
  originalFilename: string;
  relativePath: string;
  layoutName?: string | null;
  storedDwgFilename: string | null;
  storedDxfFilename: string | null;
  sizeBytes: number;
  sourceFormat: 'DWG' | 'DXF';
  dwgVersion: string | null;
  layoutNames: string[];
  insunits: number | null;
  visibleTextCount: number;
  vectorLineCount: number;
  dimensionCount: number;
  rasterUnderlayCount: number;
  unresolvedXrefs: string[];
  offSheetEntityCount: number;
  frameSource: string;
  healthStatus: DwgSheetHealthStatus;
  healthWarnings: string[];
  suspectedDuplicate: boolean;
  duplicateReason: string | null;
  thumbFilename: string | null;
  effectiveSkipped: boolean;
  manualOverride: 'INCLUDE' | 'SKIP' | null;
}

export interface DwgSlotMetadata {
  uploadedAt: string;
  uploadKind: 'ZIP' | 'MULTI_FILE';
  sourceLabel: string;
  totalFilesReceived: number;
  activeSheetCount: number;
  ignoredFiles: DwgIgnoredFileRecord[];
  sheets: DwgSheetInventoryItem[];
  discovery?: GadPageDiscovery[];
}

export interface DwgDimensionOverrideSignal {
  signalId: string;
  slot: DwgSlotKey;
  pageNumber: number;
  sheetCode: string | null;
  rawText: string;
  displayedValue: number;
  measuredValue: number;
  deltaMm: number;
  dimCode: string | null;
  rectNorm: [number, number, number, number];
  layer: string;
}

export interface DwgRevCloudSignal {
  signalId: string;
  slot: DwgSlotKey;
  pageNumber: number;
  sheetCode: string | null;
  rectNorm: [number, number, number, number];
  locationLabel: string;
  enclosedTexts: string[];
  layer: string;
}

export interface DwgFreeTextNoteEntry {
  text: string;
  rectNorm: [number, number, number, number];
  layer: string;
}

export interface DwgFreeTextNoteDiffSignal {
  signalId: string;
  changeKind: 'ADDED_IN_APPROVED' | 'REMOVED_FROM_SL' | 'MODIFIED';
  sheetCategory: GadSheetCategory;
  sheetCode: string | null;
  slPageNumber: number | null;
  approvedPageNumber: number | null;
  slText: string | null;
  approvedText: string | null;
  rectNorm: [number, number, number, number] | null;
  locationLabel: string | null;
  classification: GadMs2Classification;
  elevatorIds: string[];
}

export interface DwgHealthAlert {
  slot: DwgSlotKey;
  pageNumber: number;
  filename: string;
  healthStatus: DwgSheetHealthStatus;
  message: string;
}

export interface DwgCadSignalsPayload {
  dimensionOverrides: DwgDimensionOverrideSignal[];
  revClouds: DwgRevCloudSignal[];
  noteDiffs: DwgFreeTextNoteDiffSignal[];
  healthAlerts: DwgHealthAlert[];
}

export interface DwgCadSignalSummary {
  dimensionOverrides: number;
  revClouds: number;
  noteDiffs: number;
  healthAlerts: number;
}

export interface DwgPageExtractionExtra {
  pageNumber: number;
  dimensionOverrides: DwgDimensionOverrideSignal[];
  revClouds: DwgRevCloudSignal[];
  freeTextNotes: DwgFreeTextNoteEntry[];
  healthStatus: DwgSheetHealthStatus;
  healthWarnings: string[];
}

export interface DwgProjectExtractionData extends GadProjectExtractionData {
  slCadExtras: DwgPageExtractionExtra[];
  approvedCadExtras: DwgPageExtractionExtra[];
}

export interface DwgProjectComparisonResult extends GadProjectComparisonResult {
  cadSignals: DwgCadSignalsPayload;
}

export interface DwgProjectWorkspace {
  projectId: string;
  projectName: string;
  towerOrScope: string;
  referenceNo: string;
  stage: GadProjectStage;
  createdAt: string;
  updatedAt: string;
  files: {
    slDwg: DwgSlotMetadata | null;
    approvedDwg: DwgSlotMetadata | null;
  };
  declaredRoster?: GadDeclaredElevatorRoster;
  rosterVerification?: GadRosterVerificationState;
  discoverySummary?: GadDiscoverySummary;
  mappingSummary?: GadMappingSummary;
  extractionSummary?: GadExtractionSummary;
  cadSignalSummary?: DwgCadSignalSummary;
  ms2Verdict: GadMs2Verdict;
  findingCounts: GadFindingCounts;
}

export interface CreateDwgProjectInput {
  projectName: string;
  towerOrScope?: string;
  referenceNo?: string;
  declaredRoster?: {
    expectedCount: number;
    declaredNames: string[];
  };
}

export type DwgProjectStep = 'setup' | 'upload' | 'roster' | 'mapping' | 'processing' | 'results';
