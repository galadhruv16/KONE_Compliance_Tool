import { GadFindingCounts, GadMs2Verdict } from './comparison.types.js';
import { GadDiscoverySummary, GadPageDiscovery } from './discovery.types.js';
import { GadExtractionSummary } from './extraction.types.js';
import { GadMappingSummary } from './mapping.types.js';
import { GadRedlineSummary } from './redline.types.js';
import {
  GadDeclaredElevatorRoster,
  GadRosterVerificationState,
} from './roster.types.js';
import {
  GadPageEncodingKind,
  GadPageInventoryItem,
  GadPageTriageState,
  GadTriageSummary,
} from './triage.types.js';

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

export interface CreateGadProjectInput {
  projectName: string;
  towerOrScope?: string;
  referenceNo?: string;
  declaredRoster?: {
    expectedCount: number;
    declaredNames: string[];
  };
}
