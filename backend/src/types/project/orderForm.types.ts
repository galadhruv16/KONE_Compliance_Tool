/**
 * Canonical Branch A (`TDS <-> KTOC Order Form`) Integration Contract (`schemaVersion: 1`).
 * See Docs/BRANCH_A_MERGE_CONTRACT.md.
 */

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

export interface ProjectOrderFormSpecsData {
  schemaVersion: 1;
  providerName: string;
  updatedAt: string;
  sourceDocumentName: string | null;
  elevators: OrderFormElevatorSpecs[];
  comparisonSummary?: {
    totalChecks?: number;
    matched?: number;
    mismatched?: number;
    reviewRequired?: number;
    missing?: number;
  };
}

export interface ProjectOrderFormSummary {
  status: 'NOT_CONFIGURED' | 'PENDING_MERGE' | 'READY';
  updatedAt: string | null;
  sourceDocumentName: string | null;
  elevatorCount: number;
  providerName: string | null;
}
