export type GadProjectStage =
  | 'CREATED'
  | 'FILES_UPLOADED'
  | 'TRIAGED'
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
  ms2Verdict: GadMs2Verdict;
  findingCounts: GadFindingCounts;
}

export interface CreateGadProjectInput {
  projectName: string;
  towerOrScope?: string;
  referenceNo?: string;
}
