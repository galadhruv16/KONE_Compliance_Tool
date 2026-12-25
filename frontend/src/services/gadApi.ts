import { GAD_SUB_VIEW_LABELS } from '../constants/gadLabels.js';
import {
  CreateGadProjectPayload,
  GadElevatorMappingEntry,
  GadPdfSlot,
  GadPdfSlotKey,
  GadProgressEvent,
  GadProjectComparisonResult,
  GadProjectExtractionData,
  GadProjectMapping,
  GadProjectRedlineData,
  GadProjectWorkspace,
  GadRosterDecisionInput,
  GadRowVerifyDecision,
  GadSheetPairMapping,
} from '../types/gad.js';
import { API_BASE_URL, parseApiJson } from './apiClient.js';

export * from '../types/gad.js';
export { API_BASE_URL, GAD_SUB_VIEW_LABELS };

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

export async function uploadGadProjectFiles(
  projectId: string,
  files: { slPdf?: File; approvedPdf?: File }
): Promise<GadProjectWorkspace> {
  const formData = new FormData();
  if (files.slPdf) {
    formData.append('slPdf', files.slPdf);
  }
  if (files.approvedPdf) {
    formData.append('approvedPdf', files.approvedPdf);
  }

  const res = await fetch(
    `${API_BASE_URL}/gads/projects/${encodeURIComponent(projectId)}/files`,
    {
      method: 'POST',
      body: formData,
    }
  );
  const data = await parseApiJson<{ project: GadProjectWorkspace }>(res);
  return data.project;
}

export function uploadGadProjectFilesWithProgress(
  projectId: string,
  files: { slPdf?: File; approvedPdf?: File },
  onUploadPercent?: (percent: number) => void
): Promise<GadProjectWorkspace> {
  const formData = new FormData();
  if (files.slPdf) {
    formData.append('slPdf', files.slPdf);
  }
  if (files.approvedPdf) {
    formData.append('approvedPdf', files.approvedPdf);
  }

  return new Promise<GadProjectWorkspace>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(
      'POST',
      `${API_BASE_URL}/gads/projects/${encodeURIComponent(projectId)}/files`,
      true
    );

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable && evt.total > 0) {
        onUploadPercent?.(Math.min(100, Math.round((evt.loaded / evt.total) * 100)));
      }
    };

    xhr.onload = () => {
      let json: {
        success?: boolean;
        data?: { project: GadProjectWorkspace };
        error?: { message?: string };
      } | null = null;
      try {
        json = JSON.parse(xhr.responseText || '{}');
      } catch {
        json = null;
      }
      if (xhr.status >= 200 && xhr.status < 300 && json?.success && json.data?.project) {
        onUploadPercent?.(100);
        resolve(json.data.project);
        return;
      }
      reject(
        new Error(
          json?.error?.message || `PDF upload failed (HTTP ${xhr.status}).`
        )
      );
    };

    xhr.onerror = () => {
      reject(new Error('Network error while uploading PDF. Please check the local backend server.'));
    };

    xhr.onabort = () => {
      reject(new Error('PDF upload was cancelled.'));
    };

    xhr.send(formData);
  });
}

export async function updateGadDeclaredRoster(
  projectId: string,
  roster: { expectedCount: number; declaredNames: string[] }
): Promise<GadProjectWorkspace> {
  const res = await fetch(
    `${API_BASE_URL}/gads/projects/${encodeURIComponent(projectId)}/roster`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(roster),
    }
  );
  const data = await parseApiJson<{ project: GadProjectWorkspace }>(res);
  return data.project;
}

export async function scanGadGSheetsForRoster(
  projectId: string
): Promise<GadProjectWorkspace> {
  const res = await fetch(
    `${API_BASE_URL}/gads/projects/${encodeURIComponent(projectId)}/roster/scan-gsheets`,
    { method: 'POST' }
  );
  const data = await parseApiJson<{ project: GadProjectWorkspace }>(res);
  return data.project;
}

export async function confirmGadRoster(
  projectId: string,
  decisions: GadRosterDecisionInput[]
): Promise<GadProjectWorkspace> {
  const res = await fetch(
    `${API_BASE_URL}/gads/projects/${encodeURIComponent(projectId)}/roster/confirm`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decisions }),
    }
  );
  const data = await parseApiJson<{ project: GadProjectWorkspace }>(res);
  return data.project;
}

export async function discoverAndProposeGadMapping(
  projectId: string
): Promise<{ project: GadProjectWorkspace; mapping: GadProjectMapping }> {
  const res = await fetch(
    `${API_BASE_URL}/gads/projects/${encodeURIComponent(projectId)}/discover-and-propose`,
    { method: 'POST' }
  );
  return parseApiJson<{ project: GadProjectWorkspace; mapping: GadProjectMapping }>(res);
}

export async function analyzeGadProject(
  projectId: string
): Promise<{
  project: GadProjectWorkspace;
  extraction: GadProjectExtractionData;
  results: GadProjectComparisonResult;
}> {
  const res = await fetch(
    `${API_BASE_URL}/gads/projects/${encodeURIComponent(projectId)}/analyze`,
    { method: 'POST' }
  );
  return parseApiJson<{
    project: GadProjectWorkspace;
    extraction: GadProjectExtractionData;
    results: GadProjectComparisonResult;
  }>(res);
}

export async function getGadProgress(
  projectId: string,
  signal?: AbortSignal
): Promise<GadProgressEvent> {
  const res = await fetch(
    `${API_BASE_URL}/gads/projects/${encodeURIComponent(projectId)}/progress`,
    signal ? { signal } : undefined
  );
  const data = await parseApiJson<{ progress: GadProgressEvent }>(res);
  return data.progress;
}

export function getGadProgressStreamUrl(projectId: string): string {
  return `${API_BASE_URL}/gads/projects/${encodeURIComponent(projectId)}/progress/stream`;
}

export async function runGadPageTriage(projectId: string): Promise<GadProjectWorkspace> {
  const res = await fetch(
    `${API_BASE_URL}/gads/projects/${encodeURIComponent(projectId)}/triage`,
    { method: 'POST' }
  );
  const data = await parseApiJson<{ project: GadProjectWorkspace }>(res);
  return data.project;
}

export async function updateGadPageTriageOverride(
  projectId: string,
  input: {
    slot: GadPdfSlot;
    pageNumber: number;
    manualOverride?: 'INCLUDE' | 'SKIP' | null;
    rotationDeg?: 0 | 90 | 180 | 270;
  }
): Promise<GadProjectWorkspace> {
  const res = await fetch(
    `${API_BASE_URL}/gads/projects/${encodeURIComponent(projectId)}/triage`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }
  );
  const data = await parseApiJson<{ project: GadProjectWorkspace }>(res);
  return data.project;
}

export async function discoverGadSheets(projectId: string): Promise<GadProjectWorkspace> {
  const res = await fetch(
    `${API_BASE_URL}/gads/projects/${encodeURIComponent(projectId)}/discover`,
    { method: 'POST' }
  );
  const data = await parseApiJson<{ project: GadProjectWorkspace }>(res);
  return data.project;
}

export async function proposeGadMapping(
  projectId: string
): Promise<{ project: GadProjectWorkspace; mapping: GadProjectMapping }> {
  const res = await fetch(
    `${API_BASE_URL}/gads/projects/${encodeURIComponent(projectId)}/mapping/propose`,
    { method: 'POST' }
  );
  return parseApiJson<{ project: GadProjectWorkspace; mapping: GadProjectMapping }>(res);
}

export async function getGadMapping(projectId: string): Promise<GadProjectMapping | null> {
  const res = await fetch(
    `${API_BASE_URL}/gads/projects/${encodeURIComponent(projectId)}/mapping`
  );
  if (res.status === 404) {
    return null;
  }
  const data = await parseApiJson<{ mapping: GadProjectMapping }>(res);
  return data.mapping;
}

export async function saveGadMapping(
  projectId: string,
  input: {
    elevators: GadElevatorMappingEntry[];
    sheetPairs: GadSheetPairMapping[];
    lock: boolean;
  }
): Promise<{ project: GadProjectWorkspace; mapping: GadProjectMapping }> {
  const res = await fetch(
    `${API_BASE_URL}/gads/projects/${encodeURIComponent(projectId)}/mapping`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }
  );
  return parseApiJson<{ project: GadProjectWorkspace; mapping: GadProjectMapping }>(res);
}

export async function extractGadProjectSpecs(
  projectId: string
): Promise<{ project: GadProjectWorkspace; extraction: GadProjectExtractionData }> {
  const res = await fetch(
    `${API_BASE_URL}/gads/projects/${encodeURIComponent(projectId)}/extract`,
    { method: 'POST' }
  );
  return parseApiJson<{ project: GadProjectWorkspace; extraction: GadProjectExtractionData }>(res);
}

export async function getGadProjectExtraction(
  projectId: string
): Promise<GadProjectExtractionData | null> {
  const res = await fetch(
    `${API_BASE_URL}/gads/projects/${encodeURIComponent(projectId)}/extraction`
  );
  if (res.status === 404) {
    return null;
  }
  const data = await parseApiJson<{ extraction: GadProjectExtractionData }>(res);
  return data.extraction;
}

export async function huntGadProjectRedlines(
  projectId: string
): Promise<{ project: GadProjectWorkspace; redlines: GadProjectRedlineData }> {
  const res = await fetch(
    `${API_BASE_URL}/gads/projects/${encodeURIComponent(projectId)}/redlines/hunt`,
    { method: 'POST' }
  );
  return parseApiJson<{ project: GadProjectWorkspace; redlines: GadProjectRedlineData }>(res);
}

export async function getGadProjectRedlines(
  projectId: string
): Promise<GadProjectRedlineData | null> {
  const res = await fetch(
    `${API_BASE_URL}/gads/projects/${encodeURIComponent(projectId)}/redlines`
  );
  if (res.status === 404) {
    return null;
  }
  const data = await parseApiJson<{ redlines: GadProjectRedlineData }>(res);
  return data.redlines;
}

export function getGadRedlineCropUrl(
  projectId: string,
  filename: string,
  cacheVersion?: string
): string {
  const base = `${API_BASE_URL}/gads/projects/${encodeURIComponent(
    projectId
  )}/crops/${encodeURIComponent(filename)}`;
  return cacheVersion ? `${base}?v=${encodeURIComponent(cacheVersion)}` : base;
}

export async function runGadProjectComparison(
  projectId: string
): Promise<{ project: GadProjectWorkspace; results: GadProjectComparisonResult }> {
  const res = await fetch(
    `${API_BASE_URL}/gads/projects/${encodeURIComponent(projectId)}/compare`,
    { method: 'POST' }
  );
  return parseApiJson<{ project: GadProjectWorkspace; results: GadProjectComparisonResult }>(res);
}

export async function getGadProjectResults(
  projectId: string
): Promise<GadProjectComparisonResult | null> {
  const res = await fetch(
    `${API_BASE_URL}/gads/projects/${encodeURIComponent(projectId)}/results`
  );
  if (res.status === 404) {
    return null;
  }
  const data = await parseApiJson<{ results: GadProjectComparisonResult }>(res);
  return data.results;
}

export async function signOffGadFinding(
  projectId: string,
  findingId: string,
  input: {
    decision: 'CONFIRMED_SL_IMPACT' | 'CONFIRMED_LOCAL_ONLY' | 'FLAGGED_CUSTOMER_CLARIFICATION';
    comment?: string;
  }
): Promise<{ project: GadProjectWorkspace; results: GadProjectComparisonResult }> {
  const res = await fetch(
    `${API_BASE_URL}/gads/projects/${encodeURIComponent(projectId)}/findings/${encodeURIComponent(
      findingId
    )}/sign-off`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }
  );
  return parseApiJson<{ project: GadProjectWorkspace; results: GadProjectComparisonResult }>(res);
}

export async function verifyGadTableRow(
  projectId: string,
  rowId: string,
  input: {
    decision: GadRowVerifyDecision;
    correctedSlValue?: string | null;
    correctedApprovedValue?: string | null;
    comment?: string;
  }
): Promise<{ project: GadProjectWorkspace; results: GadProjectComparisonResult }> {
  const res = await fetch(
    `${API_BASE_URL}/gads/projects/${encodeURIComponent(projectId)}/table-rows/${encodeURIComponent(
      rowId
    )}/verify`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }
  );
  return parseApiJson<{ project: GadProjectWorkspace; results: GadProjectComparisonResult }>(res);
}

export async function downloadGadChecklist(
  projectId: string,
  format: 'xlsx' | 'csv' = 'xlsx'
): Promise<void> {
  const url = `${API_BASE_URL}/gads/projects/${encodeURIComponent(
    projectId
  )}/export?format=${format}`;
  const res = await fetch(url);
  if (!res.ok) {
    let message = `Failed to download ${format.toUpperCase()} checklist (HTTP ${res.status})`;
    try {
      const errJson = (await res.json()) as { error?: { message?: string } };
      if (errJson?.error?.message) {
        message = errJson.error.message;
      }
    } catch {
      // Fall back to HTTP status error message when payload isn't JSON
    }
    throw new Error(message);
  }

  const blob = await res.blob();
  const disposition = res.headers.get('content-disposition');
  const match = disposition?.match(/filename="([^"]+)"/i);
  const filename = match?.[1] || `kone_ms2_checklist_${projectId}.${format}`;

  const objectUrl = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }
}

export function getGadThumbnailUrl(
  projectId: string,
  slotKey: GadPdfSlotKey,
  pageNumber: number,
  cacheVersion?: string,
  variant: 'raw' | 'normalized' | 'hires' = 'raw'
): string {
  const base = `${API_BASE_URL}/gads/projects/${encodeURIComponent(
    projectId
  )}/files/${slotKey}/pages/${pageNumber}/thumbnail`;
  const params = new URLSearchParams();
  if (variant !== 'raw') params.set('variant', variant);
  if (cacheVersion) params.set('v', cacheVersion);
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

export async function deleteGadProject(projectId: string): Promise<void> {
  const res = await fetch(`${API_BASE_URL}/gads/projects/${encodeURIComponent(projectId)}`, {
    method: 'DELETE',
  });
  await parseApiJson<{ deleted: boolean; projectId: string }>(res);
}
