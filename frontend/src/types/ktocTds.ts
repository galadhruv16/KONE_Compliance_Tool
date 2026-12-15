export interface ParameterItem {
  canonicalKey: string;
  displayName: string;
  category: string;
  tdsValue: string;
  tdsSource: string;
  ktocValue: string;
  ktocSource: string;
  status:
    | 'MATCH'
    | 'MISMATCH'
    | 'REVIEW_REQUIRED'
    | 'MISSING_IN_TDS'
    | 'MISSING_IN_KTOC'
    | 'NOT_COMPARABLE';
  mappingSource: string;
  reviewReason?: string;
}

export interface ElevatorReportData {
  tdsId: string;
  ktocId: string;
  parameters: ParameterItem[];
}

export interface ComplianceSummary {
  totalElevators: number;
  totalParameters: number;
  matches: number;
  mismatches: number;
  reviewRequired: number;
  tdsDate: string;
  ktocDate: string;
}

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

export interface CreateComplianceProjectPayload {
  projectName: string;
  towerOrScope?: string;
  referenceNo?: string;
}

export interface ApiCompareEvidence {
  rawValue: string;
  sourceLocation: {
    sheetOrPage: string;
    cellOrSection?: string;
  };
}

export interface ApiCompareParameter {
  canonicalKey: string;
  displayName: string;
  category: string;
  status: ParameterItem['status'];
  tdsEvidence: ApiCompareEvidence | null;
  ktocEvidence: ApiCompareEvidence | null;
  normalizedTdsValue: number | string | null;
  normalizedKtocValue: number | string | null;
  unit: string | null;
  mappingSource: string;
  reviewReason?: string;
}

export interface ApiCompareElevator {
  tdsElevatorId: string;
  ktocElevatorId: string;
  parameters: ApiCompareParameter[];
}

export interface ApiCompareReport {
  overallSummary: {
    totalElevators: number;
    totalParameters: number;
    totalMatches: number;
    totalMismatches: number;
    totalReviewRequired: number;
  };
  metadata: {
    tdsDocumentDate?: string;
    ktocDocumentDate?: string;
  };
  elevators: ApiCompareElevator[];
}
