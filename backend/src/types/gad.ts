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

export interface GadDocumentSlotMetadata {
  originalName: string;
  storedFilename: 'sl.pdf' | 'approved.pdf';
  sizeBytes: number;
  pageCount: number | null;
  uploadedAt: string;
  producer?: string;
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
  ms2Verdict: GadMs2Verdict;
  findingCounts: GadFindingCounts;
}

export interface CreateGadProjectInput {
  projectName: string;
  towerOrScope?: string;
  referenceNo?: string;
}
