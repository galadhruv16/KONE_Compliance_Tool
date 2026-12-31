import type {
  CreateDwgProjectInput,
  DwgProjectComparisonResult,
  DwgProjectExtractionData,
  DwgProjectWorkspace,
  DwgSlot,
  DwgSlotKey,
} from '../types/dwg.js';
import type {
  GadElevatorMappingEntry,
  GadProgressEvent,
  GadProjectMapping,
  GadRosterDecisionInput,
  GadRowVerifyDecision,
  GadSheetPairMapping,
} from '../types/gad.js';
import { API_BASE_URL, parseApiJson } from './apiClient.js';

export * from '../types/dwg.js';
export { API_BASE_URL };

export const ODA_UNAVAILABLE_PLAIN_MESSAGE =
  'No DWG converter found (AutoCAD, progeCAD, or ODA File Converter). Install AutoCAD, progeCAD, or ODA File Converter to process .dwg files, or upload .dxf files directly.';

export function isOdaConverterUnavailable(
  code: string | null | undefined,
  message: string | null | undefined
): boolean {
  if (code === 'ODA_CONVERTER_UNAVAILABLE') return true;
  if (!message) return false;
  return (
    /oda\s*file\s*converter/i.test(message) &&
    /not installed|unavailable|not found|could not (?:find|launch)/i.test(message)
  );
}

export async function listDwgProjects(): Promise<DwgProjectWorkspace[]> {
  const res = await fetch(`${API_BASE_URL}/dwg-gads/projects`);
  const data = await parseApiJson<{ projects: DwgProjectWorkspace[] }>(res);
  return data.projects;
}

export async function createDwgProject(
  input: CreateDwgProjectInput
): Promise<DwgProjectWorkspace> {
  const res = await fetch(`${API_BASE_URL}/dwg-gads/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = await parseApiJson<{ project: DwgProjectWorkspace }>(res);
  return data.project;
}

export async function getDwgProject(projectId: string): Promise<DwgProjectWorkspace> {
  const res = await fetch(`${API_BASE_URL}/dwg-gads/projects/${encodeURIComponent(projectId)}`);
  const data = await parseApiJson<{ project: DwgProjectWorkspace }>(res);
  return data.project;
}

export async function deleteDwgProject(projectId: string): Promise<void> {
  const res = await fetch(`${API_BASE_URL}/dwg-gads/projects/${encodeURIComponent(projectId)}`, {
    method: 'DELETE',
  });
  await parseApiJson<{ deleted: boolean; projectId: string }>(res);
}

export function uploadDwgSlotFilesWithProgress(
  projectId: string,
  slot: DwgSlot,
  files: File[],
  onUploadPercent?: (percent: number) => void,
  relativePaths?: string[]
): Promise<DwgProjectWorkspace> {
  const fieldName = slot === 'slDwg' ? 'slFiles' : 'approvedFiles';
  const pathsFieldName = slot === 'slDwg' ? 'slRelativePaths' : 'approvedRelativePaths';
  const formData = new FormData();
  const relPaths: string[] = [];
  files.forEach((file, idx) => {
    formData.append(fieldName, file, file.name);
    const webkitRel = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
    relPaths.push(relativePaths?.[idx] || webkitRel || file.name);
  });
  formData.append(pathsFieldName, JSON.stringify(relPaths));

  return new Promise<DwgProjectWorkspace>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(
      'POST',
      `${API_BASE_URL}/dwg-gads/projects/${encodeURIComponent(projectId)}/files`,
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
        data?: { project: DwgProjectWorkspace };
        error?: { code?: string; message?: string };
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

      const errorCode = json?.error?.code;
      const rawMessage = json?.error?.message;
      const message = isOdaConverterUnavailable(errorCode, rawMessage)
        ? rawMessage?.trim() || ODA_UNAVAILABLE_PLAIN_MESSAGE
        : rawMessage || `CAD upload failed (HTTP ${xhr.status}).`;
      reject(Object.assign(new Error(message), { code: errorCode }));
    };

    xhr.onerror = () => {
      reject(
        new Error('Network error while uploading CAD files. Please check the local backend server.')
      );
    };

    xhr.onabort = () => {
      reject(new Error('CAD upload was cancelled.'));
    };

    xhr.send(formData);
  });
}

export async function updateDwgSheetOverride(
  projectId: string,
  input: {
    slot: DwgSlot;
    pageNumber: number;
    manualOverride: 'INCLUDE' | 'SKIP' | null;
  }
): Promise<DwgProjectWorkspace> {
  const res = await fetch(
    `${API_BASE_URL}/dwg-gads/projects/${encodeURIComponent(projectId)}/sheets/override`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }
  );
  const data = await parseApiJson<{ project: DwgProjectWorkspace }>(res);
  return data.project;
}

export async function updateDwgDeclaredRoster(
  projectId: string,
  roster: { expectedCount: number; declaredNames: string[] }
): Promise<DwgProjectWorkspace> {
  const res = await fetch(
    `${API_BASE_URL}/dwg-gads/projects/${encodeURIComponent(projectId)}/roster`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(roster),
    }
  );
  const data = await parseApiJson<{ project: DwgProjectWorkspace }>(res);
  return data.project;
}

export async function scanDwgGSheetsForRoster(
  projectId: string
): Promise<DwgProjectWorkspace> {
  const res = await fetch(
    `${API_BASE_URL}/dwg-gads/projects/${encodeURIComponent(projectId)}/roster/scan-gsheets`,
    { method: 'POST' }
  );
  const data = await parseApiJson<{ project: DwgProjectWorkspace }>(res);
  return data.project;
}

export async function confirmDwgRoster(
  projectId: string,
  decisions: GadRosterDecisionInput[]
): Promise<DwgProjectWorkspace> {
  const res = await fetch(
    `${API_BASE_URL}/dwg-gads/projects/${encodeURIComponent(projectId)}/roster/confirm`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decisions }),
    }
  );
  const data = await parseApiJson<{ project: DwgProjectWorkspace }>(res);
  return data.project;
}

export async function discoverAndProposeDwgMapping(
  projectId: string
): Promise<{ project: DwgProjectWorkspace; mapping: GadProjectMapping }> {
  const res = await fetch(
    `${API_BASE_URL}/dwg-gads/projects/${encodeURIComponent(projectId)}/discover-and-propose`,
    { method: 'POST' }
  );
  return parseApiJson<{ project: DwgProjectWorkspace; mapping: GadProjectMapping }>(res);
}

export async function getDwgMapping(projectId: string): Promise<GadProjectMapping | null> {
  const res = await fetch(
    `${API_BASE_URL}/dwg-gads/projects/${encodeURIComponent(projectId)}/mapping`
  );
  if (res.status === 404) {
    return null;
  }
  const data = await parseApiJson<{ mapping: GadProjectMapping }>(res);
  return data.mapping;
}

export async function saveDwgMapping(
  projectId: string,
  input: {
    elevators: GadElevatorMappingEntry[];
    sheetPairs: GadSheetPairMapping[];
    lock: boolean;
  }
): Promise<{ project: DwgProjectWorkspace; mapping: GadProjectMapping }> {
  const res = await fetch(
    `${API_BASE_URL}/dwg-gads/projects/${encodeURIComponent(projectId)}/mapping`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }
  );
  return parseApiJson<{ project: DwgProjectWorkspace; mapping: GadProjectMapping }>(res);
}

export async function analyzeDwgProject(projectId: string): Promise<{
  project: DwgProjectWorkspace;
  extraction: DwgProjectExtractionData;
  results: DwgProjectComparisonResult;
}> {
  const res = await fetch(
    `${API_BASE_URL}/dwg-gads/projects/${encodeURIComponent(projectId)}/analyze`,
    { method: 'POST' }
  );
  return parseApiJson<{
    project: DwgProjectWorkspace;
    extraction: DwgProjectExtractionData;
    results: DwgProjectComparisonResult;
  }>(res);
}

export async function getDwgProjectExtraction(
  projectId: string
): Promise<DwgProjectExtractionData | null> {
  const res = await fetch(
    `${API_BASE_URL}/dwg-gads/projects/${encodeURIComponent(projectId)}/extraction`
  );
  if (res.status === 404) {
    return null;
  }
  const data = await parseApiJson<{ extraction: DwgProjectExtractionData }>(res);
  return data.extraction;
}

export async function getDwgProjectResults(
  projectId: string
): Promise<DwgProjectComparisonResult | null> {
  const res = await fetch(
    `${API_BASE_URL}/dwg-gads/projects/${encodeURIComponent(projectId)}/results`
  );
  if (res.status === 404) {
    return null;
  }
  const data = await parseApiJson<{ results: DwgProjectComparisonResult }>(res);
  return data.results;
}

export async function signOffDwgFinding(
  projectId: string,
  findingId: string,
  input: {
    decision: 'CONFIRMED_SL_IMPACT' | 'CONFIRMED_LOCAL_ONLY' | 'FLAGGED_CUSTOMER_CLARIFICATION';
    comment?: string;
  }
): Promise<{ project: DwgProjectWorkspace; results: DwgProjectComparisonResult }> {
  const res = await fetch(
    `${API_BASE_URL}/dwg-gads/projects/${encodeURIComponent(projectId)}/findings/${encodeURIComponent(
      findingId
    )}/sign-off`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }
  );
  return parseApiJson<{ project: DwgProjectWorkspace; results: DwgProjectComparisonResult }>(res);
}

export async function verifyDwgTableRow(
  projectId: string,
  rowId: string,
  input: {
    decision: GadRowVerifyDecision;
    correctedSlValue?: string | null;
    correctedApprovedValue?: string | null;
    comment?: string;
  }
): Promise<{ project: DwgProjectWorkspace; results: DwgProjectComparisonResult }> {
  const res = await fetch(
    `${API_BASE_URL}/dwg-gads/projects/${encodeURIComponent(projectId)}/table-rows/${encodeURIComponent(
      rowId
    )}/verify`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }
  );
  return parseApiJson<{ project: DwgProjectWorkspace; results: DwgProjectComparisonResult }>(res);
}

export async function downloadDwgChecklist(
  projectId: string,
  format: 'xlsx' | 'csv' = 'xlsx'
): Promise<void> {
  const url = `${API_BASE_URL}/dwg-gads/projects/${encodeURIComponent(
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
  const filename = match?.[1] || `kone_dwg_ms2_checklist_${projectId}.${format}`;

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

export function getDwgThumbnailUrl(
  projectId: string,
  slotKey: DwgSlotKey,
  pageNumber: number,
  cacheVersion?: string,
  variant: 'raw' | 'normalized' | 'hires' = 'raw'
): string {
  const base = `${API_BASE_URL}/dwg-gads/projects/${encodeURIComponent(
    projectId
  )}/files/${slotKey}/pages/${pageNumber}/thumbnail`;
  const params = new URLSearchParams();
  if (variant !== 'raw') params.set('variant', variant);
  if (cacheVersion) params.set('v', cacheVersion);
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

export function getDwgOverlayUrl(
  projectId: string,
  slPage: number,
  approvedPage: number,
  cacheVersion?: string
): string {
  const base = `${API_BASE_URL}/dwg-gads/projects/${encodeURIComponent(projectId)}/overlay`;
  const params = new URLSearchParams({
    slPage: String(slPage),
    approvedPage: String(approvedPage),
  });
  if (cacheVersion) params.set('v', cacheVersion);
  return `${base}?${params.toString()}`;
}

export function getDwgProgressUrl(projectId: string): string {
  return `${API_BASE_URL}/dwg-gads/projects/${encodeURIComponent(projectId)}/progress`;
}

export async function getDwgProgress(
  projectId: string,
  signal?: AbortSignal
): Promise<GadProgressEvent> {
  const res = await fetch(getDwgProgressUrl(projectId), signal ? { signal } : undefined);
  const data = await parseApiJson<{ progress: GadProgressEvent }>(res);
  return data.progress;
}

export function getDwgProgressStreamUrl(projectId: string): string {
  return `${API_BASE_URL}/dwg-gads/projects/${encodeURIComponent(projectId)}/progress/stream`;
}
