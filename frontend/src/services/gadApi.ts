export type GadProjectStage =
  | 'CREATED'
  | 'FILES_UPLOADED'
  | 'TRIAGED'
  | 'DISCOVERED'
  | 'MAPPED'
  | 'EXTRACTED'
  | 'REDLINES_HUNTED'
  | 'COMPARED';

export type GadMs2Verdict =
  | 'PENDING'
  | 'BLOCKED'
  | 'CLEAR_WITH_LOCAL_NOTES'
  | 'REQUIRES_REVIEW';

export type GadPdfSlot = 'slPdf' | 'approvedPdf';
export type GadPdfSlotKey = 'sl' | 'approved';

export type GadPageEncodingKind =
  | 'VARIPDM_VECTOR_STROKES'
  | 'AUTOCAD_SHX'
  | 'ADOBE_ANNOTATED_TEXT'
  | 'PURE_SCAN_NO_TEXT'
  | 'MIXED_OR_VECTOR_TEXT'
  | 'UNKNOWN';

export type GadTriagePageClass =
  | 'CAD_DRAWING'
  | 'ADMIN_NON_DRAWING'
  | 'FINISHES_OR_SUPPLEMENTAL';

export type GadSheetCategory =
  | 'G_SHEET'
  | 'I_SHEET'
  | 'LAYOUT_A_SHEET'
  | 'LAYOUT_B_SHEET'
  | 'FLOOR_CHART'
  | 'LANDING_DRAWING'
  | 'CAR_INTERIOR_DRAWING'
  | 'COP_DRAWING'
  | 'UNKNOWN_NEEDS_REVIEW';

export type GadSimilarToRuleType =
  | 'SIMILAR_TO'
  | 'MIRROR'
  | 'ALL_ELEVATORS_SAME'
  | 'TYPICAL_FOR';

export interface GadSimilarToRule {
  rawText: string;
  ruleType: GadSimilarToRuleType;
  primaryLiftId?: string | null;
  coveredLiftIds: string[];
}

export interface GadPageDiscovery {
  pageNumber: number;
  sheetCategory: GadSheetCategory;
  sheetCode: string | null;
  drawingNumber: string | null;
  revisionTag: string | null;
  sheetPageLabel: string | null;
  towerOrGroupTags: string[];
  equipmentRaw: string | null;
  elevatorIds: string[];
  similarToRules: GadSimilarToRule[];
  exceptionNotes: string[];
  sourceMethod: 'NATIVE_AND_SHX' | 'RAPIDOCR_REGIONS' | 'HYBRID';
  confidence: number;
  reasons: string[];
}

export interface GadDiscoverySummary {
  completedAt: string;
  slDiscoveredElevators: string[];
  approvedDiscoveredElevators: string[];
  mergedElevators: string[];
  slSheetCounts: Record<GadSheetCategory, number>;
  approvedSheetCounts: Record<GadSheetCategory, number>;
  similarToRuleCount: number;
  unknownSheetCount: number;
}

export interface GadPageTriageState {
  pageNumber: number;
  pageClass: GadTriagePageClass;
  autoSkipped: boolean;
  effectiveSkipped: boolean;
  manualOverride: 'INCLUDE' | 'SKIP' | null;
  detectedRotationFixDeg: 0 | 90 | 180 | 270;
  effectiveRotationDeg: 0 | 90 | 180 | 270;
  skewDeg: number;
  confidence: number;
  reasons: string[];
  normThumbFilename: string;
}

export interface GadTriageSummary {
  totalPages: number;
  activeDrawingPages: number;
  skippedAdminPages: number;
  rotatedPagesAdjusted: number;
  completedAt: string;
}

export interface GadPageInventoryItem {
  pageNumber: number;
  widthPt: number;
  heightPt: number;
  orientation: 'LANDSCAPE' | 'PORTRAIT';
  pdfRotationDeg: number;
  textCharCount: number;
  vectorPathCount: number;
  imageCount: number;
  annotCount: number;
  hasShxAnnotations: boolean;
  hasAdobeMarkups: boolean;
  encodingKind: GadPageEncodingKind;
  thumbFilename: string;
}

export interface GadDocumentSlotMetadata {
  originalName: string;
  storedFilename: 'sl.pdf' | 'approved.pdf';
  sizeBytes: number;
  pageCount: number | null;
  uploadedAt: string;
  producer?: string;
  creator?: string;
  documentEncodingSummary?: GadPageEncodingKind;
  pages?: GadPageInventoryItem[];
  triage?: GadPageTriageState[];
  discovery?: GadPageDiscovery[];
}

export interface GadFindingCounts {
  supplyLineImpact: number;
  localConstructionOnly: number;
  requiresReview: number;
}

export type GadElevatorMatchStatus = 'MATCHED' | 'SL_ONLY' | 'APPROVED_ONLY';

export interface GadElevatorMappingEntry {
  elevatorId: string;
  inSl: boolean;
  inApproved: boolean;
  status: GadElevatorMatchStatus;
  similarToElevatorId: string | null;
  notes: string;
}

export type GadSheetPairKind =
  | 'EXACT_MATCH'
  | 'SIMILAR_TO_LINK'
  | 'FLOOR_CHART_LINK'
  | 'UNMATCHED_SL_SHEET'
  | 'UNMATCHED_APPROVED_SHEET'
  | 'MANUAL_LINK';

export type GadPairResolutionStatus =
  | 'PROPOSED'
  | 'CONFIRMED'
  | 'INTENTIONALLY_OMITTED'
  | 'FLAGGED_MISSING';

export interface GadSheetPairMapping {
  pairId: string;
  pairKind: GadSheetPairKind;
  sheetCategory: GadSheetCategory;
  label: string;
  slPageNumbers: number[];
  approvedPageNumbers: number[];
  coveredElevators: string[];
  resolutionStatus: GadPairResolutionStatus;
  notes: string;
}

export interface GadProjectMapping {
  version: number;
  locked: boolean;
  generatedAt: string;
  lockedAt: string | null;
  elevators: GadElevatorMappingEntry[];
  sheetPairs: GadSheetPairMapping[];
}

export interface GadMappingSummary {
  locked: boolean;
  totalElevators: number;
  matchedElevators: number;
  totalSheetPairs: number;
  pairedCount: number;
  unmatchedSlCount: number;
  unmatchedApprovedCount: number;
  floorChartLinkCount: number;
  similarToLinkCount: number;
  updatedAt: string;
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
  triageSummary?: GadTriageSummary;
  discoverySummary?: GadDiscoverySummary;
  mappingSummary?: GadMappingSummary;
  extractionSummary?: GadExtractionSummary;
  redlineSummary?: GadRedlineSummary;
  ms2Verdict: GadMs2Verdict;
  findingCounts: GadFindingCounts;
}

export type GadExtractionMethod =
  | 'NATIVE_TEXT'
  | 'CAD_ANNOT_TEXT'
  | 'ADOBE_MARKUP'
  | 'RAPIDOCR_CROP'
  | 'HYBRID';

export interface GadSpecParamEntry {
  parameterName: string;
  canonicalKey: string | null;
  elevatorScope: string[];
  rawValue: string;
  numericValue: number | null;
  unit: string | null;
  sourcePage: number;
  sourceRegion: 'SPEC_TABLE' | 'DIMENSION_CALLOUT' | 'NOTE_BLOCK' | 'ANNOTATION';
  extractionMethod: GadExtractionMethod;
  confidence: number;
}

export interface GadFloorStopRow {
  floorNo: number | null;
  floorMark: string;
  serviceSideA: string | null;
  serviceSideC: string | null;
  floorDistanceMm: number | null;
  cumulativeLevelMm: number | null;
  landingDevices: string[];
}

export interface GadFloorChartSchedule {
  scheduleId: string;
  elevatorIds: string[];
  sourcePage: number;
  totalRows: number;
  signalizationSeries: string | null;
  fixtureBindings: Array<{
    deviceCode: string;
    description: string;
    sideA: string | null;
    sideC: string | null;
  }>;
  stops: GadFloorStopRow[];
  extractionMethod: GadExtractionMethod;
  confidence: number;
}

export interface GadDigitalAnnotationRecord {
  annotId: string;
  sourcePage: number;
  subtype: string;
  author: string | null;
  subject: string | null;
  content: string;
  modifiedAt: string | null;
  rectNorm: [number, number, number, number];
  nearestCadContext: string[];
}

export interface GadPageExtractionResult {
  slot: GadPdfSlot;
  pageNumber: number;
  sheetCategory: GadSheetCategory;
  sheetCode: string | null;
  extractionMethod: GadExtractionMethod;
  specParams: GadSpecParamEntry[];
  dimensionCallouts: GadSpecParamEntry[];
  floorCharts: GadFloorChartSchedule[];
  digitalAnnotations: GadDigitalAnnotationRecord[];
  warnings: string[];
}

export interface GadExtractionSummary {
  extractedAt: string;
  mappingVersion: number;
  slPagesExtracted: number;
  approvedPagesExtracted: number;
  specParamCount: number;
  dimensionCalloutCount: number;
  floorChartCount: number;
  digitalAnnotationCount: number;
}

export interface GadProjectExtractionData {
  version: number;
  mappingVersion: number;
  extractedAt: string;
  slPages: GadPageExtractionResult[];
  approvedPages: GadPageExtractionResult[];
  summary: GadExtractionSummary;
}

export type GadRedlineDetectorKind =
  | 'COLOR_INK_HSV'
  | 'BLACK_CROSSOUT_DIFF'
  | 'ADOBE_DIGITAL_MARKUP';

export type GadVisionReaderMode = 'OFFLINE_OCR' | 'POC_VISION_API';

export interface GadRedlineFindingCandidate {
  findingId: string;
  pairId: string;
  slPageNumber: number | null;
  approvedPageNumber: number;
  sheetCategory: GadSheetCategory;
  sheetCode: string | null;
  elevatorIds: string[];
  detectorKind: GadRedlineDetectorKind;
  inkColor: 'RED' | 'BLUE' | 'MAGENTA' | 'HIGHLIGHTER' | 'BLACK_INK' | 'DIGITAL' | null;
  approvedRectNorm: [number, number, number, number];
  slRectNorm: [number, number, number, number] | null;
  approvedCropFilename: string;
  slCropFilename: string | null;
  ocrText: string;
  nearestCadContext: string[];
  ocrConfidence: number;
  visionReaderMode: GadVisionReaderMode;
  requiresHumanReview: boolean;
  reviewReason: string | null;
}

export interface GadRedlineNoiseFilteredItem {
  sourcePage: number;
  category: 'GRID_BUBBLE' | 'APPROVAL_STAMP' | 'BORDER_FRAME' | 'SHIFTED_CAD_BLOCK';
  label: string;
  rectNorm: [number, number, number, number];
}

export interface GadRedlineSummary {
  huntedAt: string;
  visionReaderMode: GadVisionReaderMode;
  pagesScanned: number;
  totalCandidates: number;
  colorInkCount: number;
  crossOutDiffCount: number;
  noiseFilteredCount: number;
  requiresReviewCount: number;
}

export interface GadProjectRedlineData {
  version: number;
  extractionVersion: number;
  huntedAt: string;
  visionReaderMode: GadVisionReaderMode;
  candidates: GadRedlineFindingCandidate[];
  filteredNoise: GadRedlineNoiseFilteredItem[];
  summary: GadRedlineSummary;
}

export type GadFindingLayer =
  | 'SPEC_DIMENSION_DIFF'
  | 'FLOOR_CHART_DIFF'
  | 'MARKUP_OR_COVERAGE';

export type GadMs2Classification =
  | 'SUPPLY_LINE_IMPACT'
  | 'LOCAL_CONSTRUCTION_ONLY'
  | 'REQUIRES_ENGINEERING_REVIEW';

export interface GadEngineerSignOff {
  decision: 'CONFIRMED_SL_IMPACT' | 'CONFIRMED_LOCAL_ONLY' | 'FLAGGED_CUSTOMER_CLARIFICATION';
  effectiveClassification: GadMs2Classification;
  comment: string;
  signedOffAt: string;
}

export interface GadComparisonFinding {
  findingId: string;
  layer: GadFindingLayer;
  classification: GadMs2Classification;
  elevatorIds: string[];
  sheetCategory: GadSheetCategory;
  sheetCode: string | null;
  slPageNumber: number | null;
  approvedPageNumber: number | null;
  parameterKey: string;
  title: string;
  slValue: string | null;
  approvedValue: string | null;
  rationale: string;
  slCropFilename: string | null;
  approvedCropFilename: string | null;
  similarToExpanded: boolean;
  signOff: GadEngineerSignOff | null;
}

export interface GadFloorDiffCell {
  floorNo: number | null;
  floorMarkSl: string | null;
  floorMarkApproved: string | null;
  serviceSideASl: string | null;
  serviceSideAApproved: string | null;
  serviceSideCSl: string | null;
  serviceSideCApproved: string | null;
  distanceMmSl: number | null;
  distanceMmApproved: number | null;
  devicesSl: string[];
  devicesApproved: string[];
  hasDifference: boolean;
  classification: GadMs2Classification | null;
  diffReasons: string[];
}

export interface GadElevatorFloorDiffMatrix {
  elevatorId: string;
  slSourcePage: number | null;
  approvedSourcePage: number | null;
  totalStopsSl: number;
  totalStopsApproved: number;
  diffCount: number;
  rows: GadFloorDiffCell[];
}

export interface GadProjectComparisonResult {
  version: number;
  comparedAt: string;
  extractionVersion: number;
  redlineVersion: number | null;
  ms2Verdict: GadMs2Verdict;
  findingCounts: GadFindingCounts;
  hydratedElevators: string[];
  similarToExpansions: Array<{
    elevatorId: string;
    inheritedFrom: string;
    note: string;
  }>;
  findings: GadComparisonFinding[];
  floorDiffMatrices: GadElevatorFloorDiffMatrix[];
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

export function getGadChecklistExportUrl(
  projectId: string,
  format: 'xlsx' | 'csv' = 'xlsx'
): string {
  return `${API_BASE_URL}/gads/projects/${encodeURIComponent(
    projectId
  )}/export?format=${format}`;
}

export async function downloadGadChecklist(
  projectId: string,
  format: 'xlsx' | 'csv' = 'xlsx'
): Promise<void> {
  const url = getGadChecklistExportUrl(projectId, format);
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
