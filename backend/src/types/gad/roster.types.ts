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
  slAliases?: string[];
  approvedAliases?: string[];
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
