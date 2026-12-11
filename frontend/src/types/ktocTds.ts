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
