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

export interface CreateGadProjectPayload {
  projectName: string;
  towerOrScope?: string;
  referenceNo?: string;
}

export const API_BASE_URL = (
  import.meta.env.VITE_API_BASE_URL || 'http://localhost:5050/api/v1'
).replace(/\/+$/, '');

async function parseApiJson<T>(response: Response): Promise<T> {
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.success) {
    const message =
      payload?.error?.message || `Request failed with status ${response.status}`;
    throw new Error(message);
  }
  return payload.data as T;
}

export async function listGadProjects(): Promise<GadProjectWorkspace[]> {
  const res = await fetch(`${API_BASE_URL}/gads/projects`);
  const data = await parseApiJson<{ projects: GadProjectWorkspace[] }>(res);
  return data.projects;
}

export async function createGadProject(
  input: CreateGadProjectPayload
): Promise<GadProjectWorkspace> {
  const res = await fetch(`${API_BASE_URL}/gads/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = await parseApiJson<{ project: GadProjectWorkspace }>(res);
  return data.project;
}

export async function getGadProject(projectId: string): Promise<GadProjectWorkspace> {
  const res = await fetch(`${API_BASE_URL}/gads/projects/${encodeURIComponent(projectId)}`);
  const data = await parseApiJson<{ project: GadProjectWorkspace }>(res);
  return data.project;
}

export async function deleteGadProject(projectId: string): Promise<void> {
  const res = await fetch(`${API_BASE_URL}/gads/projects/${encodeURIComponent(projectId)}`, {
    method: 'DELETE',
  });
  await parseApiJson<{ deleted: boolean; projectId: string }>(res);
}
