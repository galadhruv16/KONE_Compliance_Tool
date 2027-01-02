import type {
  CreateGadProjectPayload,
  GadElevatorMappingEntry,
  GadEngineerSignOff,
  GadProgressEvent,
  GadProjectMapping,
  GadRosterDecisionInput,
  GadRowVerifyDecision,
  GadSheetPairMapping,
} from '../types/gad.js';
import type {
  DwgProjectComparisonResult,
  DwgProjectExtractionData,
} from '../types/dwg.js';
import type {
  ProjectDashboardResponse,
  ProjectElevatorSpecsResponse,
  ProjectListSummary,
  UnifiedProjectWorkspace,
  UnifiedSlotFormat,
  UnifiedSlotKey,
} from '../types/project.js';
import { API_BASE_URL, parseApiJson } from './apiClient.js';

export * from '../types/project.js';

export async function listProjects(): Promise<ProjectListSummary[]> {
  const res = await fetch(`${API_BASE_URL}/projects`);
  const data = await parseApiJson<{ projects: ProjectListSummary[] }>(res);
  return data.projects;
}

export async function createProject(
  input: CreateGadProjectPayload
): Promise<UnifiedProjectWorkspace> {
  const res = await fetch(`${API_BASE_URL}/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = await parseApiJson<{ project: UnifiedProjectWorkspace }>(res);
  return data.project;
}

export async function getProject(projectId: string): Promise<UnifiedProjectWorkspace> {
  const res = await fetch(`${API_BASE_URL}/projects/${encodeURIComponent(projectId)}`);
  const data = await parseApiJson<{ project: UnifiedProjectWorkspace }>(res);
  return data.project;
}

export async function deleteProject(projectId: string): Promise<void> {
  const res = await fetch(`${API_BASE_URL}/projects/${encodeURIComponent(projectId)}`, {
    method: 'DELETE',
  });
  await parseApiJson<{ deleted: boolean }>(res);
}

export async function getProjectDashboard(
  projectId: string
): Promise<ProjectDashboardResponse> {
  const res = await fetch(
    `${API_BASE_URL}/projects/${encodeURIComponent(projectId)}/dashboard`
  );
  return parseApiJson<ProjectDashboardResponse>(res);
}

export async function getElevatorSpecs(
  projectId: string,
  elevatorId: string
): Promise<ProjectElevatorSpecsResponse> {
  const res = await fetch(
    `${API_BASE_URL}/projects/${encodeURIComponent(projectId)}/elevators/${encodeURIComponent(elevatorId)}/specs`
  );
  return parseApiJson<ProjectElevatorSpecsResponse>(res);
}

export interface UnifiedUploadBundlePayload {
  slFiles?: File[];
  approvedFiles?: File[];
  slFormat?: UnifiedSlotFormat | 'AUTO';
  approvedFormat?: UnifiedSlotFormat | 'AUTO';
  slRelativePaths?: string[];
  approvedRelativePaths?: string[];
}

export function uploadUnifiedGadFilesWithProgress(
  projectId: string,
  payload: UnifiedUploadBundlePayload,
  onUploadPercent?: (percent: number) => void,
  signal?: AbortSignal
): Promise<UnifiedProjectWorkspace> {
  const formData = new FormData();
  if (payload.slFormat) formData.append('slFormat', payload.slFormat);
  if (payload.approvedFormat) formData.append('approvedFormat', payload.approvedFormat);
  if (payload.slRelativePaths?.length) {
    formData.append('slRelativePaths', JSON.stringify(payload.slRelativePaths));
  }
  if (payload.approvedRelativePaths?.length) {
    formData.append('approvedRelativePaths', JSON.stringify(payload.approvedRelativePaths));
  }
  for (const file of payload.slFiles ?? []) {
    formData.append('slFiles', file, file.name);
  }
  for (const file of payload.approvedFiles ?? []) {
    formData.append('approvedFiles', file, file.name);
  }

  return new Promise<UnifiedProjectWorkspace>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const onAbort = () => xhr.abort();
    const cleanupSignal = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
    };
    if (signal) {
      if (signal.aborted) {
        reject(new Error('Upload cancelled.'));
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    xhr.open(
      'POST',
      `${API_BASE_URL}/projects/${encodeURIComponent(projectId)}/gad/files`
    );
    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable && evt.total > 0 && onUploadPercent) {
        onUploadPercent(Math.min(100, Math.round((evt.loaded / evt.total) * 100)));
      }
    };
    xhr.onload = () => {
      cleanupSignal();
      try {
        const parsed = JSON.parse(xhr.responseText);
        if (xhr.status >= 200 && xhr.status < 300 && parsed?.success) {
          resolve(parsed.data.project as UnifiedProjectWorkspace);
          return;
        }
        reject(new Error(parsed?.error?.message || `Upload failed (${xhr.status})`));
      } catch {
        reject(new Error(`Upload failed (${xhr.status})`));
      }
    };
    xhr.onerror = () => {
      cleanupSignal();
      reject(new Error('Network error while uploading drawing files.'));
    };
    xhr.onabort = () => {
      cleanupSignal();
      reject(new Error('Upload cancelled.'));
    };
    xhr.send(formData);
  });
}

export async function updateUnifiedPageOverride(
  projectId: string,
  input: {
    slot: UnifiedSlotKey;
    pageNumber: number;
    manualOverride?: 'INCLUDE' | 'SKIP' | null;
    rotationDeg?: 0 | 90 | 180 | 270;
  }
): Promise<UnifiedProjectWorkspace> {
  const res = await fetch(
    `${API_BASE_URL}/projects/${encodeURIComponent(projectId)}/gad/pages/override`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }
  );
  const data = await parseApiJson<{ project: UnifiedProjectWorkspace }>(res);
  return data.project;
}

export async function updateUnifiedDeclaredRoster(
  projectId: string,
  input: { expectedCount: number; declaredNames: string[] }
): Promise<UnifiedProjectWorkspace> {
  const res = await fetch(
    `${API_BASE_URL}/projects/${encodeURIComponent(projectId)}/gad/roster`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }
  );
  const data = await parseApiJson<{ project: UnifiedProjectWorkspace }>(res);
  return data.project;
}

export async function scanUnifiedGSheets(
  projectId: string
): Promise<UnifiedProjectWorkspace> {
  const res = await fetch(
    `${API_BASE_URL}/projects/${encodeURIComponent(projectId)}/gad/roster/scan-gsheets`,
    { method: 'POST' }
  );
  const data = await parseApiJson<{ project: UnifiedProjectWorkspace }>(res);
  return data.project;
}

export async function confirmUnifiedRoster(
  projectId: string,
  decisions: GadRosterDecisionInput[]
): Promise<UnifiedProjectWorkspace> {
  const res = await fetch(
    `${API_BASE_URL}/projects/${encodeURIComponent(projectId)}/gad/roster/confirm`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decisions }),
    }
  );
  const data = await parseApiJson<{ project: UnifiedProjectWorkspace }>(res);
  return data.project;
}

export async function discoverAndProposeUnifiedMapping(
  projectId: string
): Promise<{ project: UnifiedProjectWorkspace; mapping: GadProjectMapping }> {
  const res = await fetch(
    `${API_BASE_URL}/projects/${encodeURIComponent(projectId)}/gad/discover-and-propose`,
    { method: 'POST' }
  );
  return parseApiJson<{ project: UnifiedProjectWorkspace; mapping: GadProjectMapping }>(res);
}

export async function getUnifiedMapping(
  projectId: string
): Promise<GadProjectMapping | null> {
  const res = await fetch(
    `${API_BASE_URL}/projects/${encodeURIComponent(projectId)}/gad/mapping`
  );
  const data = await parseApiJson<{ mapping: GadProjectMapping | null }>(res);
  return data.mapping;
}

export async function saveUnifiedMapping(
  projectId: string,
  payload: {
    elevators: GadElevatorMappingEntry[];
    sheetPairs: GadSheetPairMapping[];
    lock: boolean;
  }
): Promise<{ project: UnifiedProjectWorkspace; mapping: GadProjectMapping }> {
  const res = await fetch(
    `${API_BASE_URL}/projects/${encodeURIComponent(projectId)}/gad/mapping`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }
  );
  return parseApiJson<{ project: UnifiedProjectWorkspace; mapping: GadProjectMapping }>(res);
}

export async function analyzeUnifiedProject(projectId: string): Promise<{
  project: UnifiedProjectWorkspace;
  extraction: DwgProjectExtractionData;
  results: DwgProjectComparisonResult;
}> {
  const res = await fetch(
    `${API_BASE_URL}/projects/${encodeURIComponent(projectId)}/gad/analyze`,
    { method: 'POST' }
  );
  return parseApiJson<{
    project: UnifiedProjectWorkspace;
    extraction: DwgProjectExtractionData;
    results: DwgProjectComparisonResult;
  }>(res);
}

export async function getUnifiedExtraction(
  projectId: string
): Promise<DwgProjectExtractionData | null> {
  const res = await fetch(
    `${API_BASE_URL}/projects/${encodeURIComponent(projectId)}/gad/extraction`
  );
  const data = await parseApiJson<{ extraction: DwgProjectExtractionData | null }>(res);
  return data.extraction;
}

export async function getUnifiedResults(
  projectId: string
): Promise<DwgProjectComparisonResult | null> {
  const res = await fetch(
    `${API_BASE_URL}/projects/${encodeURIComponent(projectId)}/gad/results`
  );
  const data = await parseApiJson<{ results: DwgProjectComparisonResult | null }>(res);
  return data.results;
}

export async function signOffUnifiedFinding(
  projectId: string,
  findingId: string,
  decision: GadEngineerSignOff['decision'],
  comment: string
): Promise<{ project: UnifiedProjectWorkspace; results: DwgProjectComparisonResult }> {
  const res = await fetch(
    `${API_BASE_URL}/projects/${encodeURIComponent(projectId)}/gad/findings/${encodeURIComponent(findingId)}/sign-off`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision, comment }),
    }
  );
  return parseApiJson<{ project: UnifiedProjectWorkspace; results: DwgProjectComparisonResult }>(res);
}

export async function verifyUnifiedTableRow(
  projectId: string,
  rowId: string,
  input: {
    decision: GadRowVerifyDecision;
    correctedSlValue?: string | null;
    correctedApprovedValue?: string | null;
    comment?: string;
  }
): Promise<{ project: UnifiedProjectWorkspace; results: DwgProjectComparisonResult }> {
  const res = await fetch(
    `${API_BASE_URL}/projects/${encodeURIComponent(projectId)}/gad/table-rows/${encodeURIComponent(rowId)}/verify`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }
  );
  return parseApiJson<{ project: UnifiedProjectWorkspace; results: DwgProjectComparisonResult }>(res);
}

export async function downloadUnifiedChecklist(
  projectId: string,
  format: 'xlsx' | 'csv'
): Promise<void> {
  const url = `${API_BASE_URL}/projects/${encodeURIComponent(projectId)}/gad/export?format=${format}`;
  const res = await fetch(url);
  if (!res.ok) {
    const errPayload = await res.json().catch(() => null);
    throw new Error(errPayload?.error?.message || `Export failed (${res.status})`);
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = `KONE_MS2_Checklist_${projectId}.${format}`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

export function getUnifiedThumbnailUrl(
  projectId: string,
  slotKey: UnifiedSlotKey,
  pageNumber: number,
  variant: 'raw' | 'normalized' | 'hires' = 'normalized',
  cacheVersion?: string
): string {
  const base = `${API_BASE_URL}/projects/${encodeURIComponent(projectId)}/gad/files/${slotKey}/pages/${pageNumber}/thumbnail?variant=${variant}`;
  return cacheVersion ? `${base}&v=${encodeURIComponent(cacheVersion)}` : base;
}

export function getUnifiedOverlayUrl(
  projectId: string,
  slPageNumber: number,
  approvedPageNumber: number,
  cacheVersion?: string
): string {
  const base = `${API_BASE_URL}/projects/${encodeURIComponent(projectId)}/gad/overlay?slPage=${slPageNumber}&approvedPage=${approvedPageNumber}`;
  return cacheVersion ? `${base}&v=${encodeURIComponent(cacheVersion)}` : base;
}

export async function getUnifiedProgress(
  projectId: string,
  signal?: AbortSignal
): Promise<GadProgressEvent> {
  const res = await fetch(
    `${API_BASE_URL}/projects/${encodeURIComponent(projectId)}/gad/progress`,
    { signal }
  );
  const data = await parseApiJson<{ progress: GadProgressEvent }>(res);
  return data.progress;
}

export function getUnifiedProgressStreamUrl(projectId: string): string {
  return `${API_BASE_URL}/projects/${encodeURIComponent(projectId)}/gad/progress/stream`;
}
