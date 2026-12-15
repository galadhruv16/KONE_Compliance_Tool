export type ComplianceWorkspaceStage = 'CREATED' | 'FILES_UPLOADED' | 'COMPARED';

export type ComplianceAssessmentStatus =
  | 'PENDING'
  | 'COMPLIANT'
  | 'REVIEW_REQUIRED'
  | 'DISCREPANCIES_DETECTED';

export interface ComplianceUploadedFileMeta {
  originalName: string;
  storedFileName: string;
  sizeBytes: number;
  uploadedAt: string;
}

export interface ComplianceWorkspaceSummary {
  totalElevators: number;
  totalParameters: number;
  totalMatches: number;
  totalMismatches: number;
  totalReviewRequired: number;
  tdsDate?: string;
  ktocDate?: string;
  comparedAt: string;
}

export interface ComplianceProjectWorkspace {
  projectId: string;
  projectName: string;
  towerOrScope: string;
  referenceNo: string;
  stage: ComplianceWorkspaceStage;
  assessmentStatus: ComplianceAssessmentStatus;
  createdAt: string;
  updatedAt: string;
  files: {
    tdsFile: ComplianceUploadedFileMeta | null;
    ktocFile: ComplianceUploadedFileMeta | null;
  };
  summary: ComplianceWorkspaceSummary | null;
}

export interface CreateComplianceProjectInput {
  projectName: string;
  towerOrScope?: string;
  referenceNo?: string;
}
