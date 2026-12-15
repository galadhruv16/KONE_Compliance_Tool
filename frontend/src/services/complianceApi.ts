import type {
  ApiCompareReport,
  ComplianceProjectWorkspace,
  ComplianceSummary,
  CreateComplianceProjectPayload,
  ElevatorReportData,
} from '../types/ktocTds.js';
import { API_BASE_URL, parseApiJson } from './apiClient.js';

export function transformApiReportToUi(report: ApiCompareReport): {
  summary: ComplianceSummary;
  elevators: ElevatorReportData[];
} {
  const summary: ComplianceSummary = {
    totalElevators: report.overallSummary.totalElevators,
    totalParameters: report.overallSummary.totalParameters,
    matches: report.overallSummary.totalMatches,
    mismatches: report.overallSummary.totalMismatches,
    reviewRequired: report.overallSummary.totalReviewRequired,
    tdsDate: report.metadata.tdsDocumentDate || 'N/A',
    ktocDate: report.metadata.ktocDocumentDate || 'N/A',
  };

  const elevators: ElevatorReportData[] = report.elevators.map((el) => ({
    tdsId: el.tdsElevatorId,
    ktocId: el.ktocElevatorId,
    parameters: el.parameters.map((p) => ({
      canonicalKey: p.canonicalKey,
      displayName: p.displayName,
      category: p.category,
      tdsValue: p.tdsEvidence
        ? `${p.normalizedTdsValue ?? p.tdsEvidence.rawValue} ${p.unit || ''}`.trim()
        : 'Missing',
      tdsSource: p.tdsEvidence
        ? `${p.tdsEvidence.sourceLocation.sheetOrPage}!${p.tdsEvidence.sourceLocation.cellOrSection || ''}`
        : 'N/A',
      ktocValue: p.ktocEvidence
        ? `${p.normalizedKtocValue ?? p.ktocEvidence.rawValue} ${p.unit || ''}`.trim()
        : 'Missing',
      ktocSource: p.ktocEvidence
        ? `${p.ktocEvidence.sourceLocation.sheetOrPage} (${p.ktocEvidence.sourceLocation.cellOrSection || ''})`
        : 'N/A',
      status: p.status,
      mappingSource: p.mappingSource,
      reviewReason: p.reviewReason,
    })),
  }));

  return { summary, elevators };
}

export async function listComplianceProjects(): Promise<ComplianceProjectWorkspace[]> {
  const res = await fetch(`${API_BASE_URL}/compliance/projects`);
  const data = await parseApiJson<{ projects: ComplianceProjectWorkspace[] }>(res);
  return data.projects;
}

export async function createComplianceProject(
  input: CreateComplianceProjectPayload
): Promise<ComplianceProjectWorkspace> {
  const res = await fetch(`${API_BASE_URL}/compliance/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = await parseApiJson<{ project: ComplianceProjectWorkspace }>(res);
  return data.project;
}

export async function getComplianceProject(
  projectId: string
): Promise<{ project: ComplianceProjectWorkspace; report: ApiCompareReport | null }> {
  const res = await fetch(
    `${API_BASE_URL}/compliance/projects/${encodeURIComponent(projectId)}`
  );
  return parseApiJson<{ project: ComplianceProjectWorkspace; report: ApiCompareReport | null }>(
    res
  );
}

export async function runComplianceProjectComparison(
  projectId: string,
  files: { tdsFile?: File; ktocFile?: File },
  signal?: AbortSignal
): Promise<{ project: ComplianceProjectWorkspace; report: ApiCompareReport }> {
  const formData = new FormData();
  if (files.tdsFile) {
    formData.append('tdsFile', files.tdsFile);
  }
  if (files.ktocFile) {
    formData.append('ktocFile', files.ktocFile);
  }

  const res = await fetch(
    `${API_BASE_URL}/compliance/projects/${encodeURIComponent(projectId)}/compare`,
    {
      method: 'POST',
      body: formData,
      signal,
    }
  );
  return parseApiJson<{ project: ComplianceProjectWorkspace; report: ApiCompareReport }>(res);
}

export async function deleteComplianceProject(projectId: string): Promise<void> {
  const res = await fetch(
    `${API_BASE_URL}/compliance/projects/${encodeURIComponent(projectId)}`,
    { method: 'DELETE' }
  );
  await parseApiJson<{ deleted: boolean; projectId: string }>(res);
}
