import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { logger } from '../../logging/logger.js';

const OrderFormSpecsSchema = z.object({
  schemaVersion: z.literal(1).optional(),
  providerName: z.string().trim().min(1),
  sourceDocumentName: z.string(),
  updatedAt: z.string().optional(),
  elevators: z.array(
    z.object({
      elevatorId: z.string().trim().min(1),
      sapNumber: z.string().nullable().optional(),
      sourceDocumentName: z.string().optional(),
      extractedAt: z.string().optional(),
      fields: z.array(
        z.object({
          parameterKey: z.string().trim().min(1),
          parameterLabel: z.string(),
          category: z.string(),
          value: z.string(),
          unit: z.string().nullable().optional(),
        })
      ),
    })
  ),
});
import type {
  CreateGadProjectInput,
  GadConfirmedElevatorEntry,
  GadDeclaredElevatorRoster,
  GadDocumentSlotMetadata,
  GadElevatorMappingEntry,
  GadEngineerSignOff,
  GadExtractionSummary,
  GadPageDiscovery,
  GadPageEncodingKind,
  GadPageExtractionResult,
  GadPageTriageState,
  GadProjectComparisonResult,
  GadProjectMapping,
  GadProjectWorkspace,
  GadRosterDecisionInput,
  GadRowVerificationOverride,
  GadRowVerifyDecision,
  GadSheetPairMapping,
} from '../../types/gad.js';
import type {
  DwgCadSignalSummary,
  DwgPageExtractionExtra,
  DwgProjectComparisonResult,
  DwgProjectExtractionData,
  DwgProjectWorkspace,
  DwgSheetInventoryItem,
  DwgSlot,
  DwgSlotMetadata,
} from '../../types/dwg.js';
import type {
  ProjectDashboardResponse,
  ProjectElevatorSpecsResponse,
  ProjectListSummary,
  ProjectOrderFormSpecsData,
  ProjectOrderFormSummary,
  ProjectOrigin,
  UnifiedCadSlotData,
  UnifiedGadSlotData,
  UnifiedPdfSlotData,
  UnifiedProjectWorkspace,
  UnifiedSlotFormat,
  UnifiedSlotKey,
} from '../../types/project.js';
import { DwgWorkspaceStore } from '../dwg/dwgWorkspace.store.js';
import { runDwgDeterministicComparison } from '../dwg/dwgComparison.service.js';
import type {
  DwgDiscoveryWorker,
  DwgExtractionWorker,
  DwgExtractSheetInput,
  DwgIngestWorker,
  DwgOverlayWorker,
  DwgRenderWorker,
} from '../dwg/dwgWorkers.service.js';
import { buildProjectActionSummary } from '../gads/comparison/actionSummaryBuilder.js';
import { recomputeTableCounts } from '../gads/comparison/elevatorTableBuilder.js';
import {
  computeVerdictFromFindings,
  runDeterministicComparison,
} from '../gads/comparisonEngine.service.js';
import {
  computeMappingSummary,
  proposeProjectMapping,
} from '../gads/mappingProposal.service.js';
import type { PageTriageWorker } from '../gads/pageTriage.service.js';
import { PdfValidationError } from '../gads/pdfInventory.service.js';
import {
  buildConfirmedRosterFromDecisions,
  reconcileDeclaredRoster,
  scopeConfirmedRosterForSlot,
} from '../gads/rosterReconciliation.js';
import type { SheetDiscoveryWorker } from '../gads/sheetDiscovery.service.js';
import type { SpecExtractionPageInput, SpecExtractionWorker } from '../gads/specExtraction.service.js';
import { GadWorkspaceStore } from '../gads/workspace.store.js';
import {
  applyTableRowVerification,
  syncElevatorTablesForFindingSignOff,
} from '../gads/comparison/tableRowVerify.js';
import {
  InvalidWorkspaceIdError,
  ProjectNotFoundError,
} from '../gads/workspace/errors.js';
import {
  assertSufficientDiskSpace,
  PROJECT_ID_PATTERN,
  WorkspaceFilesystem,
} from '../gads/workspace/filesystem.js';
import {
  assertPageRangeValid,
  reconcilePairKindAndStatus,
} from '../gads/workspace/mappingStage.js';
import {
  GadProgressEvent,
  GadProgressTracker,
  mapRangePercent,
} from '../gads/workspace/progressTracker.js';
import {
  buildProjectSlug,
  computeDiscoverySummary,
  countExtractionStats,
} from '../gads/workspace/summaries.js';
import {
  buildElevatorDetailSpecs,
  buildProjectElevatorsSummary,
} from './elevatorSpecsBuilder.js';
import type {
  PdfBundleIngestWorker,
  PdfBundleUploadedFile,
} from './pdfBundleIngest.service.js';
import { detectSlotUploadFormat } from './slotFormatDetector.js';

export const UNIFIED_PROJECT_SUBDIRS = [
  'files/sl_raw',
  'files/sl_dxf',
  'files/approved_raw',
  'files/approved_dxf',
  'pages/sl',
  'pages/sl_norm',
  'pages/sl_hires',
  'pages/approved',
  'pages/approved_norm',
  'pages/approved_hires',
  'pages/overlays',
  'crops',
  'reports',
  'ktoc_tds',
] as const;

export function resolveDefaultProjectsDir(): string {
  if (process.env.PROJECTS_DIR) {
    return path.resolve(process.env.PROJECTS_DIR);
  }
  if (process.env.KONE_APP_DATA_DIR) {
    return path.resolve(process.env.KONE_APP_DATA_DIR, 'projects');
  }
  return path.resolve(__dirname, '../../../projects');
}

function emptyFindingCounts() {
  return {
    supplyLineImpact: 0,
    localConstructionOnly: 0,
    requiresReview: 0,
  };
}

function assertValidPageNumber(pageNumber: number): void {
  if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > 5000) {
    throw new InvalidWorkspaceIdError('Invalid page number.');
  }
}

function buildDeclaredRoster(
  declared?: { expectedCount: number; declaredNames: string[] }
): GadDeclaredElevatorRoster | undefined {
  if (!declared) return undefined;
  const cleanedNames = declared.declaredNames.map((n) => n.trim()).filter((n) => n.length > 0);
  const expectedCount =
    Number.isInteger(declared.expectedCount) && declared.expectedCount >= 0
      ? declared.expectedCount
      : cleanedNames.length;
  return {
    expectedCount,
    declaredNames: cleanedNames,
    updatedAt: new Date().toISOString(),
  };
}

function getSlotDiscovery(slot: UnifiedGadSlotData | null): GadPageDiscovery[] {
  if (!slot) return [];
  return slot.format === 'CAD' ? (slot.cad.discovery ?? []) : (slot.pdf.discovery ?? []);
}

function getSlotActivePageNumbers(slot: UnifiedGadSlotData | null): number[] {
  if (!slot) return [];
  if (slot.format === 'CAD') {
    return slot.cad.sheets
      .filter((s) => !s.effectiveSkipped && s.healthStatus !== 'CONVERSION_FAILED' && Boolean(s.storedDxfFilename))
      .map((s) => s.pageNumber);
  }
  const triage = slot.pdf.triage ?? [];
  if (triage.length === 0) {
    return Array.from({ length: slot.pdf.pageCount ?? 0 }, (_, idx) => idx + 1);
  }
  return triage.filter((t) => !t.effectiveSkipped).map((t) => t.pageNumber);
}

function getSlotPageCount(slot: UnifiedGadSlotData | null): number {
  if (!slot) return 0;
  return slot.format === 'CAD' ? slot.cad.sheets.length : (slot.pdf.pageCount ?? 0);
}

function slotHasActiveSheets(slot: UnifiedGadSlotData | null): boolean {
  return getSlotActivePageNumbers(slot).length > 0;
}

function buildMappedLiftMap(
  mapping: GadProjectMapping,
  slotKey: UnifiedSlotKey
): Map<number, string[]> {
  const map = new Map<number, Set<string>>();
  for (const pair of mapping.sheetPairs) {
    if (pair.resolutionStatus === 'INTENTIONALLY_OMITTED') continue;
    const pages = slotKey === 'sl' ? pair.slPageNumbers : pair.approvedPageNumbers;
    for (const pno of pages) {
      let set = map.get(pno);
      if (!set) {
        set = new Set<string>();
        map.set(pno, set);
      }
      for (const eid of pair.coveredElevators) {
        set.add(eid);
      }
    }
  }
  const out = new Map<number, string[]>();
  for (const [pno, set] of map.entries()) {
    out.set(pno, Array.from(set).sort());
  }
  return out;
}

function buildCadExtractInputs(
  projectDir: string,
  slotKey: UnifiedSlotKey,
  meta: DwgSlotMetadata,
  mapping: GadProjectMapping
): DwgExtractSheetInput[] {
  const dxfDir = path.join(projectDir, 'files', `${slotKey}_dxf`);
  const discByPage = new Map((meta.discovery ?? []).map((d) => [d.pageNumber, d]));
  const mappedLiftMap = buildMappedLiftMap(mapping, slotKey);
  const selectedPages = new Set<number>();
  for (const pair of mapping.sheetPairs) {
    if (pair.resolutionStatus === 'INTENTIONALLY_OMITTED') continue;
    const pages = slotKey === 'sl' ? pair.slPageNumbers : pair.approvedPageNumbers;
    for (const pno of pages) selectedPages.add(pno);
  }
  return meta.sheets
    .filter(
      (s) =>
        !s.effectiveSkipped &&
        s.healthStatus !== 'CONVERSION_FAILED' &&
        Boolean(s.storedDxfFilename) &&
        selectedPages.has(s.pageNumber)
    )
    .map((sheet) => {
      const disc = discByPage.get(sheet.pageNumber);
      const mappedLifts = mappedLiftMap.get(sheet.pageNumber) ?? [];
      return {
        pageNumber: sheet.pageNumber,
        sheetCategory: disc?.sheetCategory ?? 'UNKNOWN_NEEDS_REVIEW',
        sheetCode: disc?.sheetCode ?? null,
        subViews: disc?.subViews ?? [],
        elevatorIds: mappedLifts.length > 0 ? mappedLifts : (disc?.elevatorIds ?? []),
        dxfPath: path.join(dxfDir, sheet.storedDxfFilename!),
        layoutName: sheet.layoutName ?? null,
      };
    });
}

function buildPdfExtractInputs(
  meta: GadDocumentSlotMetadata,
  slotKey: UnifiedSlotKey,
  mapping: GadProjectMapping
): SpecExtractionPageInput[] {
  const discByPage = new Map((meta.discovery ?? []).map((d) => [d.pageNumber, d]));
  const triageByPage = new Map((meta.triage ?? []).map((t) => [t.pageNumber, t]));
  const mappedLiftMap = buildMappedLiftMap(mapping, slotKey);
  const selectedPages = new Set<number>();
  for (const pair of mapping.sheetPairs) {
    if (pair.resolutionStatus === 'INTENTIONALLY_OMITTED') continue;
    const pages = slotKey === 'sl' ? pair.slPageNumbers : pair.approvedPageNumbers;
    for (const pno of pages) selectedPages.add(pno);
  }
  return Array.from(selectedPages)
    .sort((a, b) => a - b)
    .filter((pno) => pno >= 1 && pno <= (meta.pageCount ?? 0))
    .map((pageNumber) => {
      const disc = discByPage.get(pageNumber);
      const tri = triageByPage.get(pageNumber);
      const mappedLifts = mappedLiftMap.get(pageNumber) ?? [];
      const liftIds =
        mappedLifts.length > 0 ? mappedLifts : (disc?.elevatorIds ?? []);
      return {
        pageNumber,
        sheetCategory: disc?.sheetCategory ?? 'UNKNOWN_NEEDS_REVIEW',
        sheetCode: disc?.sheetCode ?? null,
        subViews: disc?.subViews ?? [],
        rotationDeg: tri?.effectiveRotationDeg ?? 0,
        skewDeg: tri?.skewDeg ?? 0,
        elevatorIds: liftIds,
      };
    });
}

function computeCadSignalSummary(results: DwgProjectComparisonResult): DwgCadSignalSummary {
  return {
    dimensionOverrides: results.cadSignals.dimensionOverrides.length,
    revClouds: results.cadSignals.revClouds.length,
    noteDiffs: results.cadSignals.noteDiffs.length,
    healthAlerts: results.cadSignals.healthAlerts.length,
  };
}

export function adaptLegacyPdfWorkspace(ws: GadProjectWorkspace): UnifiedProjectWorkspace {
  const toSlot = (pdf: GadDocumentSlotMetadata | null): UnifiedPdfSlotData | null => {
    if (!pdf) return null;
    return {
      format: 'PDF',
      uploadKind: 'SINGLE_PDF',
      sourceLabel: pdf.originalName,
      totalFilesReceived: 1,
      ignoredFiles: [],
      sourceFiles: [
        {
          fileIndex: 0,
          originalFilename: pdf.originalName,
          relativePath: pdf.originalName,
          startPage: 1,
          endPage: pdf.pageCount ?? 1,
          pageCount: pdf.pageCount ?? 1,
          sizeBytes: pdf.sizeBytes,
        },
      ],
      pdf,
    };
  };

  return {
    projectId: ws.projectId,
    origin: 'LEGACY_PDF',
    projectName: ws.projectName,
    towerOrScope: ws.towerOrScope,
    referenceNo: ws.referenceNo,
    stage: ws.stage,
    createdAt: ws.createdAt,
    updatedAt: ws.updatedAt,
    files: {
      sl: toSlot(ws.files.slPdf),
      approved: toSlot(ws.files.approvedPdf),
    },
    declaredRoster: ws.declaredRoster,
    rosterVerification: ws.rosterVerification,
    discoverySummary: ws.discoverySummary,
    mappingSummary: ws.mappingSummary,
    extractionSummary: ws.extractionSummary,
    ms2Verdict: ws.ms2Verdict,
    findingCounts: ws.findingCounts,
  };
}

export function adaptLegacyDwgWorkspace(ws: DwgProjectWorkspace): UnifiedProjectWorkspace {
  const toSlot = (cad: DwgSlotMetadata | null): UnifiedCadSlotData | null => {
    if (!cad) return null;
    return { format: 'CAD', cad };
  };

  return {
    projectId: ws.projectId,
    origin: 'LEGACY_DWG',
    projectName: ws.projectName,
    towerOrScope: ws.towerOrScope,
    referenceNo: ws.referenceNo,
    stage: ws.stage,
    createdAt: ws.createdAt,
    updatedAt: ws.updatedAt,
    files: {
      sl: toSlot(ws.files.slDwg),
      approved: toSlot(ws.files.approvedDwg),
    },
    declaredRoster: ws.declaredRoster,
    rosterVerification: ws.rosterVerification,
    discoverySummary: ws.discoverySummary,
    mappingSummary: ws.mappingSummary,
    extractionSummary: ws.extractionSummary,
    cadSignalSummary: ws.cadSignalSummary,
    ms2Verdict: ws.ms2Verdict,
    findingCounts: ws.findingCounts,
  };
}

export function adaptUnifiedWorkspaceForExport(
  project: UnifiedProjectWorkspace
): GadProjectWorkspace {
  const adaptSlot = (slot: UnifiedGadSlotData | null, storedName: 'sl.pdf' | 'approved.pdf'): GadDocumentSlotMetadata | null => {
    if (!slot) return null;
    if (slot.format === 'PDF') return slot.pdf;
    const triage: GadPageTriageState[] = slot.cad.sheets
      .filter((s) => s.effectiveSkipped)
      .map((s) => ({
        pageNumber: s.pageNumber,
        pageClass: 'ADMIN_NON_DRAWING',
        autoSkipped: s.healthStatus === 'CONVERSION_FAILED',
        effectiveSkipped: true,
        manualOverride: s.manualOverride,
        detectedRotationFixDeg: 0,
        effectiveRotationDeg: 0,
        skewDeg: 0,
        confidence: 1,
        reasons:
          s.healthWarnings.length > 0
            ? s.healthWarnings
            : [s.duplicateReason || 'Skipped CAD sheet'],
        normThumbFilename: s.thumbFilename ?? '',
      }));
    return {
      originalName: slot.cad.sourceLabel,
      storedFilename: storedName,
      sizeBytes: 0,
      pageCount: slot.cad.sheets.length,
      uploadedAt: slot.cad.uploadedAt,
      triage,
      discovery: slot.cad.discovery,
    };
  };

  return {
    projectId: project.projectId,
    projectName: project.projectName,
    towerOrScope: project.towerOrScope,
    referenceNo: project.referenceNo,
    stage: project.stage,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    files: {
      slPdf: adaptSlot(project.files.sl, 'sl.pdf'),
      approvedPdf: adaptSlot(project.files.approved, 'approved.pdf'),
    },
    declaredRoster: project.declaredRoster,
    rosterVerification: project.rosterVerification,
    discoverySummary: project.discoverySummary,
    mappingSummary: project.mappingSummary,
    extractionSummary: project.extractionSummary,
    ms2Verdict: project.ms2Verdict,
    findingCounts: project.findingCounts,
  };
}

export interface UnifiedUploadSlotInput {
  files: PdfBundleUploadedFile[];
  requestedFormat?: 'CAD' | 'PDF' | 'AUTO';
  sourceLabel?: string;
}

export class UnifiedProjectStore {
  readonly baseDir: string;
  readonly gadStore: GadWorkspaceStore;
  readonly dwgStore: DwgWorkspaceStore;
  private readonly fsOps: WorkspaceFilesystem;
  private readonly progressTracker = new GadProgressTracker();
  private readonly inFlightHiRes = new Map<string, Promise<string | null>>();
  private readonly inFlightOverlay = new Map<string, Promise<string | null>>();

  constructor(
    baseDir = resolveDefaultProjectsDir(),
    gadStore: GadWorkspaceStore = new GadWorkspaceStore(),
    dwgStore: DwgWorkspaceStore = new DwgWorkspaceStore()
  ) {
    this.baseDir = path.resolve(baseDir);
    this.gadStore = gadStore;
    this.dwgStore = dwgStore;
    this.fsOps = new WorkspaceFilesystem(this.baseDir);
  }

  resolveProjectDir(projectId: string): string {
    return this.fsOps.resolveProjectDir(projectId);
  }

  private getOrderFormPath(projectDir: string): string {
    return path.join(projectDir, 'order-form-specs.json');
  }

  getProgress(projectId: string): GadProgressEvent {
    this.resolveProjectDir(projectId);
    return this.progressTracker.getSnapshot(projectId);
  }

  subscribeProgress(projectId: string, listener: (event: GadProgressEvent) => void): () => void {
    this.resolveProjectDir(projectId);
    return this.progressTracker.subscribe(projectId, listener);
  }

  private async ensureProjectSubdirs(projectDir: string): Promise<void> {
    await Promise.all(
      UNIFIED_PROJECT_SUBDIRS.map((sub) => fs.mkdir(path.join(projectDir, sub), { recursive: true }))
    );
  }

  private async readUnifiedRaw(projectId: string): Promise<UnifiedProjectWorkspace | null> {
    const projectDir = this.resolveProjectDir(projectId);
    const data = await this.fsOps.readJsonOptional<UnifiedProjectWorkspace>(
      this.fsOps.getMetadataPath(projectDir)
    );
    return data ? { ...data, origin: 'UNIFIED' } : null;
  }

  async resolveProjectOrigin(projectId: string): Promise<ProjectOrigin | null> {
    this.resolveProjectDir(projectId);
    const unified = await this.readUnifiedRaw(projectId);
    if (unified) return 'UNIFIED';
    const dwg = await this.dwgStore.getProject(projectId);
    if (dwg) return 'LEGACY_DWG';
    const pdf = await this.gadStore.getProject(projectId);
    if (pdf) return 'LEGACY_PDF';
    return null;
  }

  private async requireUnifiedWorkspace(projectId: string): Promise<{
    projectDir: string;
    workspace: UnifiedProjectWorkspace;
  }> {
    const projectDir = this.resolveProjectDir(projectId);
    const workspace = await this.readUnifiedRaw(projectId);
    if (workspace) {
      return { projectDir, workspace };
    }
    const dwg = await this.dwgStore.getProject(projectId);
    const pdf = !dwg ? await this.gadStore.getProject(projectId) : null;
    if (dwg || pdf) {
      throw new PdfValidationError(
        'LEGACY_PROJECT_READ_ONLY_IN_UNIFIED_API',
        'Legacy workspaces are adopted read-only in Unified Projects. Open them through their legacy Compare GADs workflow.',
        409
      );
    }
    throw new ProjectNotFoundError();
  }

  private async clearDownstreamState(projectDir: string): Promise<void> {
    await Promise.all([
      this.fsOps.clearDownstreamMappingAndResults(projectDir, { createCropsDir: true }),
      fs.rm(path.join(projectDir, 'pages', 'overlays'), { recursive: true, force: true }),
    ]);
    await fs.mkdir(path.join(projectDir, 'pages', 'overlays'), { recursive: true });
  }

  private resetDerivedState(ws: UnifiedProjectWorkspace, keepRoster = false): void {
    if (!keepRoster) {
      delete ws.rosterVerification;
    }
    delete ws.discoverySummary;
    delete ws.mappingSummary;
    delete ws.extractionSummary;
    delete ws.cadSignalSummary;
    ws.ms2Verdict = 'PENDING';
    ws.findingCounts = emptyFindingCounts();
  }

  async createProject(input: CreateGadProjectInput): Promise<UnifiedProjectWorkspace> {
    await this.fsOps.ensureBaseDir();
    const projectId = buildProjectSlug(input.projectName);
    const projectDir = this.resolveProjectDir(projectId);

    await fs.mkdir(projectDir, { recursive: false });
    await this.ensureProjectSubdirs(projectDir);

    const now = new Date().toISOString();
    const workspace: UnifiedProjectWorkspace = {
      projectId,
      origin: 'UNIFIED',
      projectName: input.projectName.trim(),
      towerOrScope: (input.towerOrScope ?? '').trim(),
      referenceNo: (input.referenceNo ?? '').trim(),
      stage: 'CREATED',
      createdAt: now,
      updatedAt: now,
      files: {
        sl: null,
        approved: null,
      },
      ...(input.declaredRoster
        ? { declaredRoster: buildDeclaredRoster(input.declaredRoster) }
        : {}),
      ms2Verdict: 'PENDING',
      findingCounts: emptyFindingCounts(),
    };

    await this.fsOps.writeJsonAtomic(this.fsOps.getMetadataPath(projectDir), workspace);
    return workspace;
  }

  async getProject(projectId: string): Promise<UnifiedProjectWorkspace | null> {
    const unified = await this.readUnifiedRaw(projectId);
    if (unified) return unified;
    const dwg = await this.dwgStore.getProject(projectId);
    if (dwg) return adaptLegacyDwgWorkspace(dwg);
    const pdf = await this.gadStore.getProject(projectId);
    if (pdf) return adaptLegacyPdfWorkspace(pdf);
    return null;
  }

  async getOrderFormSpecs(projectId: string): Promise<ProjectOrderFormSpecsData | null> {
    const origin = await this.resolveProjectOrigin(projectId);
    if (origin !== 'UNIFIED') return null;
    const projectDir = this.resolveProjectDir(projectId);
    return this.fsOps.readJsonOptional<ProjectOrderFormSpecsData>(
      this.getOrderFormPath(projectDir)
    );
  }

  async saveOrderFormSpecs(
    projectId: string,
    data: ProjectOrderFormSpecsData
  ): Promise<ProjectOrderFormSpecsData> {
    const parsed = OrderFormSpecsSchema.safeParse(data);
    if (!parsed.success) {
      throw new PdfValidationError(
        'INVALID_ORDER_FORM_SPECS',
        parsed.error.issues[0]?.message ?? 'Invalid order-form specs payload.',
        400
      );
    }
    return this.fsOps.withProjectLock(projectId, async () => {
      const { projectDir, workspace } = await this.requireUnifiedWorkspace(projectId);
      const normalized: ProjectOrderFormSpecsData = {
        ...parsed.data,
        schemaVersion: 1,
        updatedAt: parsed.data.updatedAt || new Date().toISOString(),
      };
      await this.fsOps.writeJsonAtomic(this.getOrderFormPath(projectDir), normalized);
      workspace.updatedAt = new Date().toISOString();
      await this.fsOps.writeJsonAtomic(this.fsOps.getMetadataPath(projectDir), workspace);
      return normalized;
    });
  }

  private async loadProjectArtifactsReadOnly(projectId: string): Promise<{
    workspace: UnifiedProjectWorkspace;
    mapping: GadProjectMapping | null;
    extraction: DwgProjectExtractionData | null;
    results: DwgProjectComparisonResult | null;
    orderFormSpecs: ProjectOrderFormSpecsData | null;
  } | null> {
    const unified = await this.readUnifiedRaw(projectId);
    if (unified) {
      const dir = this.resolveProjectDir(projectId);
      const [mapping, extraction, results, orderFormSpecs] = await Promise.all([
        this.fsOps.readJsonOptional<GadProjectMapping>(this.fsOps.getMappingPath(dir)),
        this.fsOps.readJsonOptional<DwgProjectExtractionData>(this.fsOps.getExtractionPath(dir)),
        this.fsOps.readJsonOptional<DwgProjectComparisonResult>(this.fsOps.getResultsPath(dir)),
        this.fsOps.readJsonOptional<ProjectOrderFormSpecsData>(this.getOrderFormPath(dir)),
      ]);
      return { workspace: unified, mapping, extraction, results, orderFormSpecs };
    }

    const dwg = await this.dwgStore.getProject(projectId);
    if (dwg) {
      const [mapping, extraction, results] = await Promise.all([
        this.dwgStore.getMapping(projectId),
        this.dwgStore.getExtraction(projectId),
        this.dwgStore.getResults(projectId),
      ]);
      return {
        workspace: adaptLegacyDwgWorkspace(dwg),
        mapping,
        extraction,
        results,
        orderFormSpecs: null,
      };
    }

    const pdf = await this.gadStore.getProject(projectId);
    if (pdf) {
      const [mapping, extraction, results] = await Promise.all([
        this.gadStore.getProjectMapping(projectId),
        this.gadStore.getProjectExtraction(projectId),
        this.gadStore.getProjectResults(projectId),
      ]);
      return {
        workspace: adaptLegacyPdfWorkspace(pdf),
        mapping,
        extraction: extraction ? { ...extraction, slCadExtras: [], approvedCadExtras: [] } : null,
        results: results as DwgProjectComparisonResult | null,
        orderFormSpecs: null,
      };
    }

    return null;
  }

  private async loadProjectSummaryArtifactsReadOnly(projectId: string): Promise<{
    mapping: GadProjectMapping | null;
    orderFormSpecs: ProjectOrderFormSpecsData | null;
  } | null> {
    const unified = await this.readUnifiedRaw(projectId);
    if (unified) {
      const dir = this.resolveProjectDir(projectId);
      const [mapping, orderFormSpecs] = await Promise.all([
        this.fsOps.readJsonOptional<GadProjectMapping>(this.fsOps.getMappingPath(dir)),
        this.fsOps.readJsonOptional<ProjectOrderFormSpecsData>(this.getOrderFormPath(dir)),
      ]);
      return { mapping, orderFormSpecs };
    }

    const dwg = await this.dwgStore.getProject(projectId);
    if (dwg) {
      const mapping = await this.dwgStore.getMapping(projectId);
      return { mapping, orderFormSpecs: null };
    }

    const pdf = await this.gadStore.getProject(projectId);
    if (pdf) {
      const mapping = await this.gadStore.getProjectMapping(projectId);
      return { mapping, orderFormSpecs: null };
    }

    return null;
  }

  private buildOrderFormSummary(
    orderFormSpecs: ProjectOrderFormSpecsData | null
  ): ProjectOrderFormSummary {
    if (!orderFormSpecs) {
      return {
        status: 'PENDING_MERGE',
        updatedAt: null,
        sourceDocumentName: null,
        elevatorCount: 0,
        providerName: null,
      };
    }
    return {
      status: 'READY',
      updatedAt: orderFormSpecs.updatedAt,
      sourceDocumentName: orderFormSpecs.sourceDocumentName,
      elevatorCount: orderFormSpecs.elevators.length,
      providerName: orderFormSpecs.providerName,
    };
  }

  async listProjects(): Promise<ProjectListSummary[]> {
    await this.fsOps.ensureBaseDir();
    const seen = new Set<string>();
    const summaries: ProjectListSummary[] = [];

    const summarize = async (ws: UnifiedProjectWorkspace): Promise<ProjectListSummary> => {
      let elevatorIds: string[] = [];
      let hasOrderFormSpecs = false;
      try {
        const artifacts = await this.loadProjectSummaryArtifactsReadOnly(ws.projectId);
        if (artifacts) {
          hasOrderFormSpecs = Boolean(artifacts.orderFormSpecs);
          const elevs = buildProjectElevatorsSummary({
            declaredRoster: ws.declaredRoster,
            rosterVerification: ws.rosterVerification,
            discoverySummary: ws.discoverySummary,
            slDiscovery: getSlotDiscovery(ws.files.sl),
            mapping: artifacts.mapping,
            extraction: null, // lightweight listing — never parse extraction.json or results.json
            results: null,
            orderFormSpecs: artifacts.orderFormSpecs,
            slSourceFormat: ws.files.sl?.format ?? null,
          });
          elevatorIds = elevs.map((e) => e.elevatorId);
        }
      } catch {
        elevatorIds = ws.discoverySummary?.mergedElevators ?? ws.declaredRoster?.declaredNames ?? [];
      }

      return {
        projectId: ws.projectId,
        origin: ws.origin,
        projectName: ws.projectName,
        towerOrScope: ws.towerOrScope,
        referenceNo: ws.referenceNo,
        stage: ws.stage,
        createdAt: ws.createdAt,
        updatedAt: ws.updatedAt,
        slFormat: ws.files.sl?.format ?? null,
        approvedFormat: ws.files.approved?.format ?? null,
        elevatorCount: elevatorIds.length,
        elevatorPreview: elevatorIds.slice(0, 6),
        ms2Verdict: ws.ms2Verdict,
        findingCounts: ws.findingCounts,
        hasOrderFormSpecs,
      };
    };

    // 1. Unified projects (highest precedence)
    try {
      const entries = await fs.readdir(this.baseDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory() || !PROJECT_ID_PATTERN.test(entry.name)) continue;
        try {
          const ws = await this.readUnifiedRaw(entry.name);
          if (!ws) continue;
          seen.add(ws.projectId);
          summaries.push(await summarize(ws));
        } catch (err) {
          logger.warn('Skipping unreadable unified project metadata', {
            event: 'project.workspace.metadata_corrupt',
            projectId: entry.name,
            errorName: err instanceof Error ? err.name : 'UnknownError',
          });
        }
      }
    } catch {
      // Base dir empty/unavailable
    }

    // 2. Read-only adopted legacy DWG workspaces
    try {
      const dwgList = await this.dwgStore.listProjects();
      for (const ws of dwgList) {
        if (seen.has(ws.projectId)) continue;
        seen.add(ws.projectId);
        summaries.push(await summarize(adaptLegacyDwgWorkspace(ws)));
      }
    } catch {
      // Best-effort legacy adoption
    }

    // 3. Read-only adopted legacy PDF workspaces
    try {
      const pdfList = await this.gadStore.listProjects();
      for (const ws of pdfList) {
        if (seen.has(ws.projectId)) continue;
        seen.add(ws.projectId);
        summaries.push(await summarize(adaptLegacyPdfWorkspace(ws)));
      }
    } catch {
      // Best-effort legacy adoption
    }

    summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return summaries;
  }

  async getProjectDashboard(projectId: string): Promise<ProjectDashboardResponse | null> {
    const artifacts = await this.loadProjectArtifactsReadOnly(projectId);
    if (!artifacts) return null;
    const { workspace, mapping, extraction, results, orderFormSpecs } = artifacts;

    const elevators = buildProjectElevatorsSummary({
      declaredRoster: workspace.declaredRoster,
      rosterVerification: workspace.rosterVerification,
      discoverySummary: workspace.discoverySummary,
      slDiscovery: getSlotDiscovery(workspace.files.sl),
      mapping,
      extraction,
      results,
      orderFormSpecs,
      slSourceFormat: workspace.files.sl?.format ?? null,
    });

    const slFormat = workspace.files.sl?.format ?? null;
    const approvedFormat = workspace.files.approved?.format ?? null;

    return {
      project: workspace,
      isNewEmptyProject:
        workspace.origin === 'UNIFIED' &&
        !workspace.files.sl &&
        !workspace.files.approved &&
        !orderFormSpecs,
      gadStatus: {
        hasSlFiles: Boolean(workspace.files.sl),
        hasApprovedFiles: Boolean(workspace.files.approved),
        slFormat,
        approvedFormat,
        stage: workspace.stage,
        ms2Verdict: workspace.ms2Verdict,
        findingCounts: workspace.findingCounts,
        overlaySupported: slFormat === 'CAD' && approvedFormat === 'CAD',
      },
      orderFormSummary: this.buildOrderFormSummary(orderFormSpecs),
      elevators,
    };
  }

  async getElevatorSpecs(
    projectId: string,
    elevatorId: string
  ): Promise<ProjectElevatorSpecsResponse> {
    const artifacts = await this.loadProjectArtifactsReadOnly(projectId);
    if (!artifacts) {
      throw new ProjectNotFoundError();
    }
    const { workspace, mapping, extraction, results, orderFormSpecs } = artifacts;

    const detail = buildElevatorDetailSpecs({
      elevatorId,
      declaredRoster: workspace.declaredRoster,
      rosterVerification: workspace.rosterVerification,
      discoverySummary: workspace.discoverySummary,
      slDiscovery: getSlotDiscovery(workspace.files.sl),
      mapping,
      extraction,
      results,
      orderFormSpecs,
      slSourceFormat: workspace.files.sl?.format ?? null,
      slRevisionUpdatedAt:
        workspace.files.sl?.format === 'CAD'
          ? workspace.files.sl.cad.uploadedAt
          : workspace.files.sl?.pdf.uploadedAt ?? null,
    });

    if (!detail.found) {
      throw new PdfValidationError(
        'ELEVATOR_NOT_FOUND',
        `Elevator "${elevatorId}" was not found in project "${projectId}".`,
        404
      );
    }

    return {
      projectId: workspace.projectId,
      projectName: workspace.projectName,
      origin: workspace.origin,
      elevatorId: detail.elevatorId,
      allElevatorIds: detail.allElevatorIds,
      sapNumbers: detail.sapNumbers,
      ms2Status: detail.ms2Status,
      slDrawings: detail.slDrawings,
      orderForm: detail.orderForm,
    };
  }

  async deleteProject(projectId: string): Promise<boolean> {
    return this.fsOps.withProjectLock(projectId, async () => {
      const origin = await this.resolveProjectOrigin(projectId);
      if (origin === 'LEGACY_PDF' || origin === 'LEGACY_DWG') {
        throw new PdfValidationError(
          'LEGACY_PROJECT_PROTECTED',
          'Legacy workspaces are adopted read-only and cannot be deleted from Unified Projects.',
          409
        );
      }
      if (!origin) return false;
      const projectDir = this.resolveProjectDir(projectId);
      await fs.rm(projectDir, { recursive: true, force: true });
      this.progressTracker.delete(projectId);
      return true;
    });
  }

  async uploadSlotFiles(
    projectId: string,
    slots: { sl?: UnifiedUploadSlotInput; approved?: UnifiedUploadSlotInput },
    workers: {
      dwgIngestWorker: DwgIngestWorker;
      pdfBundleIngestWorker: PdfBundleIngestWorker;
      pageTriageWorker: PageTriageWorker;
    },
    opts?: { totalUploadBytes?: number }
  ): Promise<UnifiedProjectWorkspace> {
    const entries: Array<{ slotKey: UnifiedSlotKey; input: UnifiedUploadSlotInput }> = [];
    if (slots.sl && slots.sl.files.length > 0) entries.push({ slotKey: 'sl', input: slots.sl });
    if (slots.approved && slots.approved.files.length > 0) {
      entries.push({ slotKey: 'approved', input: slots.approved });
    }
    if (entries.length === 0) {
      throw new PdfValidationError(
        'NO_FILES_UPLOADED',
        'Provide Supply-Line and/or Customer-Approved drawing files.',
        400
      );
    }

    // Validate formats for ALL uploaded slots BEFORE mutating any project directory (atomic OPT-07)
    const detectedFormats = new Map<UnifiedSlotKey, UnifiedSlotFormat>();
    for (const { slotKey, input } of entries) {
      const format = await detectSlotUploadFormat(
        input.files,
        input.requestedFormat ?? 'AUTO'
      );
      detectedFormats.set(slotKey, format);
    }

    const requiredBytes = Math.max(0, Number(opts?.totalUploadBytes ?? 0)) * 3;
    return this.fsOps.withProjectLock(projectId, async () => {
      const { projectDir, workspace } = await this.requireUnifiedWorkspace(projectId);
      await assertSufficientDiskSpace(projectDir, requiredBytes);
      await this.ensureProjectSubdirs(projectDir);

      const stagedSlots = new Map<
        UnifiedSlotKey,
        {
          format: UnifiedSlotFormat;
          data: UnifiedGadSlotData;
          stageDirs: Array<{ stagePath: string; targetPath: string; backupPath: string }>;
          retirePaths: Array<{ targetPath: string; backupPath: string }>;
        }
      >();
      const cleanupPaths: string[] = [];

      const totalSlots = entries.length;
      this.progressTracker.start(
        projectId,
        'UPLOAD_INSPECT',
        totalSlots * 100,
        'Processing uploaded drawing package(s)...',
        'INGEST_UPLOAD'
      );

      try {
        for (let i = 0; i < entries.length; i += 1) {
          const { slotKey, input } = entries[i]!;
          const format = detectedFormats.get(slotKey)!;
          const nonce = crypto.randomBytes(4).toString('hex');
          const rangeStart = Math.round((i / totalSlots) * 90) + 5;
          const rangeEnd = Math.round(((i + 1) / totalSlots) * 90) + 5;

          if (format === 'CAD') {
            const rawStage = path.join(projectDir, 'files', `.${slotKey}_raw.${nonce}.tmp`);
            const dxfStage = path.join(projectDir, 'files', `.${slotKey}_dxf.${nonce}.tmp`);
            const thumbStage = path.join(projectDir, 'pages', `.${slotKey}.${nonce}.tmp`);
            const hiresStage = path.join(projectDir, 'pages', `.${slotKey}_hires.${nonce}.tmp`);
            cleanupPaths.push(rawStage, dxfStage, thumbStage, hiresStage);
            await Promise.all([
              fs.mkdir(rawStage, { recursive: true }),
              fs.mkdir(dxfStage, { recursive: true }),
              fs.mkdir(thumbStage, { recursive: true }),
              fs.mkdir(hiresStage, { recursive: true }),
            ]);

            const dwgSlot: DwgSlot = slotKey === 'sl' ? 'slDwg' : 'approvedDwg';
            const res = await workers.dwgIngestWorker.ingestSlot(
              {
                slot: dwgSlot,
                uploadedFiles: input.files.map((f) => ({
                  tempPath: f.tempPath,
                  originalName: f.originalName,
                  relativePath: f.relativePath ?? f.originalName,
                })),
                outFilesDir: rawStage,
                outDxfDir: dxfStage,
                outThumbsDir: thumbStage,
                renderThumbnails: true,
              },
              (evt) => {
                this.progressTracker.update(projectId, {
                  phase: evt.phase,
                  percent: mapRangePercent(evt.current, evt.total, rangeStart, rangeEnd),
                  current: evt.current,
                  total: evt.total,
                  message: evt.message,
                });
              }
            );

            const label =
              input.sourceLabel ||
              (input.files.length === 1 ? path.basename(input.files[0]!.originalName) : `${input.files.length} CAD file(s)`);
            const cadData: UnifiedCadSlotData = {
              format: 'CAD',
              cad: {
                uploadedAt: new Date().toISOString(),
                uploadKind: res.uploadKind,
                sourceLabel: label,
                totalFilesReceived: res.totalFilesReceived,
                activeSheetCount: res.activeSheetCount,
                ignoredFiles: res.ignoredFiles,
                sheets: res.sheets,
              },
            };

            stagedSlots.set(slotKey, {
              format: 'CAD',
              data: cadData,
              stageDirs: [
                { stagePath: rawStage, targetPath: path.join(projectDir, 'files', `${slotKey}_raw`), backupPath: `${rawStage}.bak` },
                { stagePath: dxfStage, targetPath: path.join(projectDir, 'files', `${slotKey}_dxf`), backupPath: `${dxfStage}.bak` },
                { stagePath: thumbStage, targetPath: path.join(projectDir, 'pages', slotKey), backupPath: `${thumbStage}.bak` },
                { stagePath: hiresStage, targetPath: path.join(projectDir, 'pages', `${slotKey}_hires`), backupPath: `${hiresStage}.bak` },
              ],
              retirePaths: [
                {
                  targetPath: path.join(projectDir, 'files', `${slotKey}.pdf`),
                  backupPath: path.join(projectDir, 'files', `.${slotKey}.${nonce}.retire.pdf.bak`),
                },
                {
                  targetPath: path.join(projectDir, 'pages', `${slotKey}_norm`),
                  backupPath: path.join(projectDir, 'pages', `.${slotKey}_norm.${nonce}.retire.bak`),
                },
              ],
            });
          } else {
            // PDF slot: bundle ingest + automatic page triage
            const pdfStage = path.join(projectDir, 'files', `.${slotKey}.${nonce}.tmp.pdf`);
            const thumbStage = path.join(projectDir, 'pages', `.${slotKey}.${nonce}.tmp`);
            const normStage = path.join(projectDir, 'pages', `.${slotKey}_norm.${nonce}.tmp`);
            const hiresStage = path.join(projectDir, 'pages', `.${slotKey}_hires.${nonce}.tmp`);
            cleanupPaths.push(pdfStage, thumbStage, normStage, hiresStage);
            await Promise.all([
              fs.mkdir(thumbStage, { recursive: true }),
              fs.mkdir(normStage, { recursive: true }),
              fs.mkdir(hiresStage, { recursive: true }),
            ]);

            const midPct = Math.round((rangeStart + rangeEnd) * 0.5);
            const bundle = await workers.pdfBundleIngestWorker.ingestSlot(
              {
                uploadedFiles: input.files,
                outPdfPath: pdfStage,
                outThumbsDir: thumbStage,
              },
              (evt) => {
                this.progressTracker.update(projectId, {
                  phase: evt.phase,
                  percent: mapRangePercent(evt.current, evt.total, rangeStart, midPct),
                  current: evt.current,
                  total: evt.total,
                  message: evt.message,
                });
              }
            );

            const triage = await workers.pageTriageWorker.triagePdf(
              pdfStage,
              normStage,
              (evt) => {
                this.progressTracker.update(projectId, {
                  phase: evt.phase,
                  percent: mapRangePercent(evt.current, evt.total, midPct, rangeEnd),
                  current: evt.current,
                  total: evt.total,
                  message: evt.message,
                });
              }
            );

            const label =
              input.sourceLabel ||
              (bundle.sourceFiles.length === 1
                ? bundle.sourceFiles[0]!.originalFilename
                : `${bundle.sourceFiles.length} PDF file(s)`);

            const pdfData: UnifiedPdfSlotData = {
              format: 'PDF',
              uploadKind: bundle.uploadKind,
              sourceLabel: label,
              totalFilesReceived: bundle.totalFilesReceived,
              ignoredFiles: bundle.ignoredFiles,
              sourceFiles: bundle.sourceFiles,
              pdf: {
                originalName: label,
                storedFilename: `${slotKey}.pdf`,
                sizeBytes: bundle.sizeBytes,
                pageCount: bundle.pageCount,
                uploadedAt: new Date().toISOString(),
                producer: bundle.producer,
                creator: bundle.creator,
                documentEncodingSummary: bundle.documentEncodingSummary as GadPageEncodingKind,
                pages: bundle.pages,
                triage,
              },
            };

            stagedSlots.set(slotKey, {
              format: 'PDF',
              data: pdfData,
              stageDirs: [
                { stagePath: pdfStage, targetPath: path.join(projectDir, 'files', `${slotKey}.pdf`), backupPath: `${pdfStage}.bak` },
                { stagePath: thumbStage, targetPath: path.join(projectDir, 'pages', slotKey), backupPath: `${thumbStage}.bak` },
                { stagePath: normStage, targetPath: path.join(projectDir, 'pages', `${slotKey}_norm`), backupPath: `${normStage}.bak` },
                { stagePath: hiresStage, targetPath: path.join(projectDir, 'pages', `${slotKey}_hires`), backupPath: `${hiresStage}.bak` },
              ],
              retirePaths: [
                {
                  targetPath: path.join(projectDir, 'files', `${slotKey}_raw`),
                  backupPath: path.join(projectDir, 'files', `.${slotKey}_raw.${nonce}.retire.bak`),
                },
                {
                  targetPath: path.join(projectDir, 'files', `${slotKey}_dxf`),
                  backupPath: path.join(projectDir, 'files', `.${slotKey}_dxf.${nonce}.retire.bak`),
                },
              ],
            });
          }
        }

        // Atomic swap with full rollback: record backup BEFORE second rename and commit metadata BEFORE deleting backups.
        const appliedSwaps: Array<{
          targetPath: string;
          backupPath: string;
          hadOriginal: boolean;
          movedStage: boolean;
        }> = [];
        try {
          for (const staged of stagedSlots.values()) {
            for (const sw of staged.stageDirs) {
              const hadOriginal = await fs
                .access(sw.targetPath)
                .then(() => true)
                .catch(() => false);
              if (hadOriginal) {
                await this.fsOps.renameWithRetry(sw.targetPath, sw.backupPath);
              }
              const record = {
                targetPath: sw.targetPath,
                backupPath: sw.backupPath,
                hadOriginal,
                movedStage: false,
              };
              appliedSwaps.push(record);
              await this.fsOps.renameWithRetry(sw.stagePath, sw.targetPath);
              record.movedStage = true;
            }
            for (const ret of staged.retirePaths) {
              const hadOriginal = await fs
                .access(ret.targetPath)
                .then(() => true)
                .catch(() => false);
              if (hadOriginal) {
                await this.fsOps.renameWithRetry(ret.targetPath, ret.backupPath);
                appliedSwaps.push({
                  targetPath: ret.targetPath,
                  backupPath: ret.backupPath,
                  hadOriginal: true,
                  movedStage: false,
                });
              }
            }
          }

          for (const [slotKey, staged] of stagedSlots.entries()) {
            workspace.files[slotKey] = staged.data;
          }
          this.resetDerivedState(workspace, false);
          workspace.stage =
            slotHasActiveSheets(workspace.files.sl) && slotHasActiveSheets(workspace.files.approved)
              ? 'TRIAGED'
              : 'CREATED';
          workspace.updatedAt = new Date().toISOString();
          await this.fsOps.writeJsonAtomic(this.fsOps.getMetadataPath(projectDir), workspace);
        } catch (swapErr) {
          for (let i = appliedSwaps.length - 1; i >= 0; i -= 1) {
            const s = appliedSwaps[i]!;
            if (s.movedStage) {
              await fs.rm(s.targetPath, { recursive: true, force: true }).catch(() => undefined);
            }
            if (s.hadOriginal) {
              await this.fsOps.renameWithRetry(s.backupPath, s.targetPath).catch(() => undefined);
            }
          }
          throw swapErr;
        }

        // Only after metadata commits: retire backups & clear stale downstream artifacts.
        for (const s of appliedSwaps) {
          if (s.hadOriginal) {
            await fs.rm(s.backupPath, { recursive: true, force: true }).catch(() => undefined);
          }
        }
        await this.clearDownstreamState(projectDir);

        this.progressTracker.complete(projectId, 'Drawing upload and processing complete.');
        return workspace;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Upload processing failed.';
        this.progressTracker.fail(projectId, 'UPLOAD_INGEST_FAILED', msg);
        for (const p of cleanupPaths) {
          await fs.rm(p, { recursive: true, force: true }).catch(() => undefined);
        }
        throw err;
      }
    });
  }

  async updatePageOverride(
    projectId: string,
    input: {
      slot: UnifiedSlotKey;
      pageNumber: number;
      manualOverride?: 'INCLUDE' | 'SKIP' | null;
      rotationDeg?: 0 | 90 | 180 | 270;
    },
    pageTriageWorker: PageTriageWorker
  ): Promise<UnifiedProjectWorkspace> {
    assertValidPageNumber(input.pageNumber);
    return this.fsOps.withProjectLock(projectId, async () => {
      const { projectDir, workspace } = await this.requireUnifiedWorkspace(projectId);
      const slotData = workspace.files[input.slot];
      if (!slotData) {
        throw new PdfValidationError('SLOT_EMPTY', `No files uploaded in ${input.slot} slot.`, 400);
      }

      if (slotData.format === 'CAD') {
        const sheet = slotData.cad.sheets.find((s) => s.pageNumber === input.pageNumber);
        if (!sheet) {
          throw new PdfValidationError('SHEET_NOT_FOUND', `Sheet ${input.pageNumber} not found.`, 404);
        }
        if (input.manualOverride === 'INCLUDE' && sheet.healthStatus === 'CONVERSION_FAILED') {
          throw new PdfValidationError(
            'CANNOT_INCLUDE_FAILED_SHEET',
            'Sheets that failed CAD conversion cannot be manually included.',
            400
          );
        }
        if (input.manualOverride !== undefined) {
          sheet.manualOverride = input.manualOverride;
          sheet.effectiveSkipped =
            input.manualOverride === 'SKIP'
              ? true
              : input.manualOverride === 'INCLUDE'
                ? false
                : sheet.healthStatus === 'CONVERSION_FAILED';
          slotData.cad.activeSheetCount = slotData.cad.sheets.filter(
            (s) => !s.effectiveSkipped && s.healthStatus !== 'CONVERSION_FAILED'
          ).length;
        }
        delete slotData.cad.discovery;
      } else {
        const triageList = slotData.pdf.triage ?? [];
        const tri = triageList.find((t) => t.pageNumber === input.pageNumber);
        if (!tri) {
          throw new PdfValidationError('PAGE_NOT_FOUND', `Page ${input.pageNumber} not found.`, 404);
        }
        if (input.manualOverride !== undefined) {
          tri.manualOverride = input.manualOverride;
          tri.effectiveSkipped =
            input.manualOverride === 'SKIP'
              ? true
              : input.manualOverride === 'INCLUDE'
                ? false
                : tri.autoSkipped;
        }
        if (input.rotationDeg !== undefined && input.rotationDeg !== tri.effectiveRotationDeg) {
          tri.effectiveRotationDeg = input.rotationDeg;
          const pdfPath = path.join(projectDir, 'files', slotData.pdf.storedFilename);
          const normPath = path.join(
            projectDir,
            'pages',
            `${input.slot}_norm`,
            `page_${String(input.pageNumber).padStart(4, '0')}.png`
          );
          await pageTriageWorker.renderSingleNormalizedThumb(
            pdfPath,
            input.pageNumber,
            normPath,
            tri.effectiveRotationDeg,
            tri.skewDeg
          );
          const hiresPath = path.join(
            projectDir,
            'pages',
            `${input.slot}_hires`,
            `page_${String(input.pageNumber).padStart(4, '0')}.png`
          );
          await fs.rm(hiresPath, { force: true }).catch(() => undefined);
        }
        delete slotData.pdf.discovery;
      }

      await this.clearDownstreamState(projectDir);
      this.resetDerivedState(workspace, false);
      workspace.stage =
        slotHasActiveSheets(workspace.files.sl) && slotHasActiveSheets(workspace.files.approved)
          ? 'TRIAGED'
          : 'CREATED';
      workspace.updatedAt = new Date().toISOString();
      await this.fsOps.writeJsonAtomic(this.fsOps.getMetadataPath(projectDir), workspace);
      return workspace;
    });
  }

  async updateDeclaredRoster(
    projectId: string,
    input: { expectedCount: number; declaredNames: string[] }
  ): Promise<UnifiedProjectWorkspace> {
    return this.fsOps.withProjectLock(projectId, async () => {
      const { projectDir, workspace } = await this.requireUnifiedWorkspace(projectId);
      workspace.declaredRoster = buildDeclaredRoster(input);
      this.resetDerivedState(workspace, false);
      if (workspace.files.sl?.format === 'CAD') delete workspace.files.sl.cad.discovery;
      if (workspace.files.sl?.format === 'PDF') delete workspace.files.sl.pdf.discovery;
      if (workspace.files.approved?.format === 'CAD') delete workspace.files.approved.cad.discovery;
      if (workspace.files.approved?.format === 'PDF') delete workspace.files.approved.pdf.discovery;
      await this.clearDownstreamState(projectDir);
      workspace.stage =
        slotHasActiveSheets(workspace.files.sl) && slotHasActiveSheets(workspace.files.approved)
          ? 'TRIAGED'
          : 'CREATED';
      workspace.updatedAt = new Date().toISOString();
      await this.fsOps.writeJsonAtomic(this.fsOps.getMetadataPath(projectDir), workspace);
      return workspace;
    });
  }

  private async scanSlotGSheets(
    projectDir: string,
    slotKey: UnifiedSlotKey,
    slotData: UnifiedGadSlotData,
    workers: { pdfDiscoveryWorker: SheetDiscoveryWorker; dwgDiscoveryWorker: DwgDiscoveryWorker },
    rangeStart: number,
    rangeEnd: number
  ) {
    if (slotData.format === 'CAD') {
      const dxfDir = path.join(projectDir, 'files', `${slotKey}_dxf`);
      const sheets = slotData.cad.sheets
        .filter((s) => !s.effectiveSkipped && s.healthStatus !== 'CONVERSION_FAILED' && Boolean(s.storedDxfFilename))
        .map((s) => ({
          pageNumber: s.pageNumber,
          originalFilename: s.originalFilename,
          dxfPath: path.join(dxfDir, s.storedDxfFilename!),
          layoutName: s.layoutName ?? null,
        }));
      const res = await workers.dwgDiscoveryWorker.discover(
        { mode: 'G_SHEETS_ONLY', sheets },
        (evt) => {
          this.progressTracker.update(path.basename(projectDir), {
            phase: evt.phase,
            percent: mapRangePercent(evt.current, evt.total, rangeStart, rangeEnd),
            current: evt.current,
            total: evt.total,
            message: evt.message,
          });
        }
      );
      return (
        res.scan ?? {
          totalActivePagesChecked: sheets.length,
          gSheetPages: [],
          detectedElevators: [],
          sapByElevator: {},
          warnings: [],
        }
      );
    }

    if (!workers.pdfDiscoveryWorker.scanGSheetsOnly) {
      return {
        totalActivePagesChecked: 0,
        gSheetPages: [],
        detectedElevators: [],
        sapByElevator: {},
        warnings: ['G-sheet pre-scan is not available on the configured PDF discovery worker.'],
      };
    }

    const triageMap = new Map((slotData.pdf.triage ?? []).map((t) => [t.pageNumber, t]));
    const activePages = getSlotActivePageNumbers(slotData).map((pageNumber) => ({
      pageNumber,
      rotationDeg: triageMap.get(pageNumber)?.effectiveRotationDeg ?? 0,
      skewDeg: triageMap.get(pageNumber)?.skewDeg ?? 0,
    }));
    const pdfPath = path.join(projectDir, 'files', slotData.pdf.storedFilename);
    return workers.pdfDiscoveryWorker.scanGSheetsOnly(
      {
        pdfPath,
        originalName: slotData.pdf.originalName,
        pages: activePages,
      },
      (evt) => {
        this.progressTracker.update(path.basename(projectDir), {
          phase: evt.phase,
          percent: mapRangePercent(evt.current, evt.total, rangeStart, rangeEnd),
          current: evt.current,
          total: evt.total,
          message: evt.message,
        });
      }
    );
  }

  async scanGSheetsForRoster(
    projectId: string,
    workers: { pdfDiscoveryWorker: SheetDiscoveryWorker; dwgDiscoveryWorker: DwgDiscoveryWorker }
  ): Promise<UnifiedProjectWorkspace> {
    return this.fsOps.withProjectLock(projectId, async () => {
      const { projectDir, workspace } = await this.requireUnifiedWorkspace(projectId);
      if (!workspace.files.sl || !workspace.files.approved) {
        throw new PdfValidationError(
          'MISSING_DRAWING_SLOTS',
          'Upload both Supply-Line and Customer-Approved drawings before scanning G-sheets.',
          400
        );
      }

      this.progressTracker.start(projectId, 'GSHEET_SCAN', 100, 'Scanning G-sheets for elevators...', 'SCAN_GSHEETS');
      try {
        const slScan = await this.scanSlotGSheets(projectDir, 'sl', workspace.files.sl, workers, 5, 50);
        const appScan = await this.scanSlotGSheets(projectDir, 'approved', workspace.files.approved, workers, 50, 95);
        await this.clearDownstreamState(projectDir);
        this.resetDerivedState(workspace, true);
        workspace.rosterVerification = reconcileDeclaredRoster(workspace.declaredRoster, slScan, appScan);
        workspace.stage = 'ROSTER_PENDING';
        workspace.updatedAt = new Date().toISOString();
        await this.fsOps.writeJsonAtomic(this.fsOps.getMetadataPath(projectDir), workspace);
        this.progressTracker.complete(projectId, 'G-sheet scan completed.');
        return workspace;
      } catch (err) {
        this.progressTracker.fail(projectId, 'GSHEET_SCAN_FAILED', err instanceof Error ? err.message : 'G-sheet scan failed.');
        throw err;
      }
    });
  }

  async confirmRoster(
    projectId: string,
    decisions: GadRosterDecisionInput[]
  ): Promise<UnifiedProjectWorkspace> {
    return this.fsOps.withProjectLock(projectId, async () => {
      const { projectDir, workspace } = await this.requireUnifiedWorkspace(projectId);
      if (!workspace.rosterVerification) {
        throw new PdfValidationError(
          'ROSTER_NOT_SCANNED',
          'Scan G-sheets before confirming the elevator roster.',
          400
        );
      }
      const { confirmedRoster, resolvedItems } = buildConfirmedRosterFromDecisions(
        workspace.rosterVerification,
        decisions
      );
      workspace.rosterVerification = {
        ...workspace.rosterVerification,
        status: 'CONFIRMED',
        confirmedAt: new Date().toISOString(),
        items: resolvedItems,
        confirmedRoster,
      };
      this.resetDerivedState(workspace, true);
      if (workspace.files.sl?.format === 'CAD') delete workspace.files.sl.cad.discovery;
      if (workspace.files.sl?.format === 'PDF') delete workspace.files.sl.pdf.discovery;
      if (workspace.files.approved?.format === 'CAD') delete workspace.files.approved.cad.discovery;
      if (workspace.files.approved?.format === 'PDF') delete workspace.files.approved.pdf.discovery;
      await this.clearDownstreamState(projectDir);
      workspace.stage = 'ROSTER_CONFIRMED';
      workspace.updatedAt = new Date().toISOString();
      await this.fsOps.writeJsonAtomic(this.fsOps.getMetadataPath(projectDir), workspace);
      return workspace;
    });
  }

  private async discoverSlot(
    projectDir: string,
    projectId: string,
    slotKey: UnifiedSlotKey,
    slotData: UnifiedGadSlotData,
    confirmedRoster: GadConfirmedElevatorEntry[] | undefined,
    workers: { pdfDiscoveryWorker: SheetDiscoveryWorker; dwgDiscoveryWorker: DwgDiscoveryWorker },
    rangeStart: number,
    rangeEnd: number
  ): Promise<GadPageDiscovery[]> {
    const slotRoster = scopeConfirmedRosterForSlot(confirmedRoster, slotKey);
    if (slotData.format === 'CAD') {
      const dxfDir = path.join(projectDir, 'files', `${slotKey}_dxf`);
      const sheets = slotData.cad.sheets
        .filter((s) => !s.effectiveSkipped && s.healthStatus !== 'CONVERSION_FAILED' && Boolean(s.storedDxfFilename))
        .map((s) => ({
          pageNumber: s.pageNumber,
          originalFilename: s.originalFilename,
          dxfPath: path.join(dxfDir, s.storedDxfFilename!),
          layoutName: s.layoutName ?? null,
        }));
      const res = await workers.dwgDiscoveryWorker.discover(
        { mode: 'FULL', sheets, confirmedRoster: slotRoster },
        (evt) => {
          this.progressTracker.update(projectId, {
            phase: evt.phase,
            percent: mapRangePercent(evt.current, evt.total, rangeStart, rangeEnd),
            current: evt.current,
            total: evt.total,
            message: evt.message,
          });
        }
      );
      return res.pages ?? [];
    }

    const triageMap = new Map((slotData.pdf.triage ?? []).map((t) => [t.pageNumber, t]));
    const pages = getSlotActivePageNumbers(slotData).map((pageNumber) => ({
      pageNumber,
      rotationDeg: triageMap.get(pageNumber)?.effectiveRotationDeg ?? 0,
      skewDeg: triageMap.get(pageNumber)?.skewDeg ?? 0,
    }));
    const pdfPath = path.join(projectDir, 'files', slotData.pdf.storedFilename);
    return workers.pdfDiscoveryWorker.discoverPages(
      {
        pdfPath,
        originalName: slotData.pdf.originalName,
        pages,
        confirmedRoster: slotRoster,
      },
      (evt) => {
        this.progressTracker.update(projectId, {
          phase: evt.phase,
          percent: mapRangePercent(evt.current, evt.total, rangeStart, rangeEnd),
          current: evt.current,
          total: evt.total,
          message: evt.message,
        });
      }
    );
  }

  async discoverAndProposeMapping(
    projectId: string,
    workers: { pdfDiscoveryWorker: SheetDiscoveryWorker; dwgDiscoveryWorker: DwgDiscoveryWorker }
  ): Promise<{ workspace: UnifiedProjectWorkspace; mapping: GadProjectMapping }> {
    return this.fsOps.withProjectLock(projectId, async () => {
      const { projectDir, workspace } = await this.requireUnifiedWorkspace(projectId);
      if (!workspace.files.sl || !workspace.files.approved) {
        throw new PdfValidationError(
          'MISSING_DRAWING_SLOTS',
          'Upload both Supply-Line and Customer-Approved drawings before running discovery.',
          400
        );
      }

      const confirmedRoster =
        workspace.rosterVerification?.status === 'CONFIRMED'
          ? workspace.rosterVerification.confirmedRoster
          : undefined;

      this.progressTracker.start(projectId, 'DISCOVERY_AND_PROPOSE', 100, 'Discovering sheets & elevators...', 'DISCOVER_SL');
      try {
        const slDiscovery = await this.discoverSlot(
          projectDir, projectId, 'sl', workspace.files.sl, confirmedRoster, workers, 5, 48
        );
        const appDiscovery = await this.discoverSlot(
          projectDir, projectId, 'approved', workspace.files.approved, confirmedRoster, workers, 48, 92
        );

        if (workspace.files.sl.format === 'CAD') workspace.files.sl.cad.discovery = slDiscovery;
        else workspace.files.sl.pdf.discovery = slDiscovery;
        if (workspace.files.approved.format === 'CAD') workspace.files.approved.cad.discovery = appDiscovery;
        else workspace.files.approved.pdf.discovery = appDiscovery;

        const existingMapping = await this.fsOps.readJsonOptional<GadProjectMapping>(
          this.fsOps.getMappingPath(projectDir)
        );
        const proposed = proposeProjectMapping(slDiscovery, appDiscovery, confirmedRoster);
        const mapping: GadProjectMapping = {
          ...proposed,
          version: (existingMapping?.version ?? 0) + 1,
          locked: false,
          lockedAt: null,
        };

        await this.clearDownstreamState(projectDir);
        await this.fsOps.writeJsonAtomic(this.fsOps.getMappingPath(projectDir), mapping);

        const nowIso = new Date().toISOString();
        workspace.discoverySummary = computeDiscoverySummary(slDiscovery, appDiscovery, nowIso);
        workspace.mappingSummary = computeMappingSummary(mapping, nowIso);
        delete workspace.extractionSummary;
        delete workspace.cadSignalSummary;
        workspace.ms2Verdict = 'PENDING';
        workspace.findingCounts = emptyFindingCounts();
        workspace.stage = 'MAPPED';
        workspace.updatedAt = new Date().toISOString();
        await this.fsOps.writeJsonAtomic(this.fsOps.getMetadataPath(projectDir), workspace);

        this.progressTracker.complete(projectId, 'Discovery and mapping proposal ready.');
        return { workspace, mapping };
      } catch (err) {
        this.progressTracker.fail(projectId, 'DISCOVERY_FAILED', err instanceof Error ? err.message : 'Discovery failed.');
        throw err;
      }
    });
  }

  async getMapping(projectId: string): Promise<GadProjectMapping | null> {
    const origin = await this.resolveProjectOrigin(projectId);
    if (!origin) return null;
    if (origin === 'LEGACY_DWG') return this.dwgStore.getMapping(projectId);
    if (origin === 'LEGACY_PDF') return this.gadStore.getProjectMapping(projectId);
    const projectDir = this.resolveProjectDir(projectId);
    return this.fsOps.readJsonOptional<GadProjectMapping>(this.fsOps.getMappingPath(projectDir));
  }

  async saveMapping(
    projectId: string,
    input: {
      elevators: GadElevatorMappingEntry[];
      sheetPairs: GadSheetPairMapping[];
      lock: boolean;
    }
  ): Promise<{ workspace: UnifiedProjectWorkspace; mapping: GadProjectMapping }> {
    return this.fsOps.withProjectLock(projectId, async () => {
      const { projectDir, workspace } = await this.requireUnifiedWorkspace(projectId);
      const existing = await this.fsOps.readJsonOptional<GadProjectMapping>(
        this.fsOps.getMappingPath(projectDir)
      );
      if (!workspace.discoverySummary && !existing) {
        throw new PdfValidationError(
          'DISCOVERY_NOT_RUN',
          'Run sheet discovery before saving mapping.',
          400
        );
      }

      const seenElevIds = new Set<string>();
      for (const el of input.elevators) {
        const cleanId = (el.elevatorId ?? '').trim();
        if (!cleanId) {
          throw new PdfValidationError(
            'INVALID_MAPPING_INPUT',
            'Elevator ID in mapping cannot be empty.',
            400
          );
        }
        const normKey = cleanId.toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (seenElevIds.has(normKey)) {
          throw new PdfValidationError(
            'INVALID_MAPPING_INPUT',
            `Duplicate elevator ID "${cleanId}" in mapping.`,
            400
          );
        }
        seenElevIds.add(normKey);
        if (
          el.similarToElevatorId &&
          el.similarToElevatorId.trim().toUpperCase().replace(/[^A-Z0-9]/g, '') === normKey
        ) {
          throw new PdfValidationError(
            'INVALID_MAPPING_INPUT',
            `Elevator "${cleanId}" cannot reference itself in similarToElevatorId.`,
            400
          );
        }
      }

      const slMax = getSlotPageCount(workspace.files.sl);
      const appMax = getSlotPageCount(workspace.files.approved);

      const reconciledPairs: GadSheetPairMapping[] = input.sheetPairs.map((pair) => {
        const slPages = assertPageRangeValid(pair.slPageNumbers, slMax, 'Supply-Line');
        const appPages = assertPageRangeValid(pair.approvedPageNumbers, appMax, 'Approved');
        const reconciled = reconcilePairKindAndStatus(
          pair.pairKind,
          pair.resolutionStatus,
          slPages.length,
          appPages.length,
          input.lock
        );
        return {
          ...pair,
          slPageNumbers: slPages,
          approvedPageNumbers: appPages,
          pairKind: reconciled.pairKind,
          resolutionStatus: reconciled.resolutionStatus,
        };
      });

      const now = new Date().toISOString();
      const mapping: GadProjectMapping = {
        version: (existing?.version ?? 0) + 1,
        locked: input.lock,
        generatedAt: existing?.generatedAt ?? now,
        lockedAt: input.lock ? now : null,
        elevators: input.elevators,
        sheetPairs: reconciledPairs,
      };

      await this.fsOps.writeJsonAtomic(this.fsOps.getMappingPath(projectDir), mapping);
      await Promise.all([
        fs.rm(this.fsOps.getExtractionPath(projectDir), { force: true }),
        fs.rm(this.fsOps.getResultsPath(projectDir), { force: true }),
        fs.rm(path.join(projectDir, 'pages', 'overlays'), { recursive: true, force: true }),
      ]);
      await fs.mkdir(path.join(projectDir, 'pages', 'overlays'), { recursive: true });

      workspace.mappingSummary = computeMappingSummary(mapping, now);
      delete workspace.extractionSummary;
      delete workspace.cadSignalSummary;
      workspace.ms2Verdict = 'PENDING';
      workspace.findingCounts = emptyFindingCounts();
      workspace.stage = input.lock ? 'MAPPED' : 'DISCOVERED';
      workspace.updatedAt = now;
      await this.fsOps.writeJsonAtomic(this.fsOps.getMetadataPath(projectDir), workspace);
      return { workspace, mapping };
    });
  }

  async analyzeProject(
    projectId: string,
    workers: {
      pdfSpecWorker: SpecExtractionWorker;
      dwgExtractionWorker: DwgExtractionWorker;
    }
  ): Promise<{
    workspace: UnifiedProjectWorkspace;
    extraction: DwgProjectExtractionData;
    results: DwgProjectComparisonResult;
  }> {
    return this.fsOps.withProjectLock(projectId, async () => {
      const { projectDir, workspace } = await this.requireUnifiedWorkspace(projectId);
      const slSlot = workspace.files.sl;
      const appSlot = workspace.files.approved;
      if (!slSlot || !appSlot) {
        throw new PdfValidationError('MISSING_DRAWING_SLOTS', 'Both drawing slots are required.', 400);
      }

      const mapping = await this.fsOps.readJsonOptional<GadProjectMapping>(
        this.fsOps.getMappingPath(projectDir)
      );
      if (!mapping || !mapping.locked) {
        throw new PdfValidationError(
          'MAPPING_NOT_LOCKED',
          'Confirm and lock the mapping gate before running analysis.',
          400
        );
      }

      const activePairs = mapping.sheetPairs.filter(
        (p) => p.resolutionStatus !== 'INTENTIONALLY_OMITTED'
      );
      if (activePairs.length === 0) {
        throw new PdfValidationError(
          'EMPTY_ACTIVE_MAPPING',
          'At least one non-omitted sheet pair is required to run analysis.',
          400
        );
      }

      const confirmedRoster =
        workspace.rosterVerification?.status === 'CONFIRMED'
          ? workspace.rosterVerification.confirmedRoster
          : undefined;
      const slRoster = scopeConfirmedRosterForSlot(confirmedRoster, 'sl');
      const appRoster = scopeConfirmedRosterForSlot(confirmedRoster, 'approved');

      this.progressTracker.start(projectId, 'EXTRACT_AND_COMPARE', 100, 'Extracting specs & dimensions...', 'EXTRACT_SPECS');
      try {
        let slPages: GadPageExtractionResult[] = [];
        let approvedPages: GadPageExtractionResult[] = [];
        let slCadExtras: DwgPageExtractionExtra[] = [];
        let approvedCadExtras: DwgPageExtractionExtra[] = [];

        const progressCb = (start: number, end: number) => (evt: { phase: string; current: number; total: number; message: string }) => {
          this.progressTracker.update(projectId, {
            phase: evt.phase,
            percent: mapRangePercent(evt.current, evt.total, start, end),
            current: evt.current,
            total: evt.total,
            message: evt.message,
          });
        };

        if (slSlot.format === 'CAD' && appSlot.format === 'CAD') {
          const out = await workers.dwgExtractionWorker.extract(
            {
              slSheets: buildCadExtractInputs(projectDir, 'sl', slSlot.cad, mapping),
              approvedSheets: buildCadExtractInputs(projectDir, 'approved', appSlot.cad, mapping),
              slConfirmedRoster: slRoster,
              approvedConfirmedRoster: appRoster,
            },
            progressCb(5, 85)
          );
          slPages = out.slPages;
          approvedPages = out.approvedPages;
          slCadExtras = out.slCadExtras;
          approvedCadExtras = out.approvedCadExtras;
        } else if (slSlot.format === 'PDF' && appSlot.format === 'PDF') {
          const out = await workers.pdfSpecWorker.extractSpecs(
            {
              slPdfPath: path.join(projectDir, 'files', slSlot.pdf.storedFilename),
              approvedPdfPath: path.join(projectDir, 'files', appSlot.pdf.storedFilename),
              slPages: buildPdfExtractInputs(slSlot.pdf, 'sl', mapping),
              approvedPages: buildPdfExtractInputs(appSlot.pdf, 'approved', mapping),
              slConfirmedRoster: slRoster,
              approvedConfirmedRoster: appRoster,
            },
            progressCb(5, 85)
          );
          slPages = out.slPages;
          approvedPages = out.approvedPages;
        } else {
          // Hybrid pair (CAD+PDF or PDF+CAD) — dispatch each slot to its native worker
          if (slSlot.format === 'CAD') {
            const out = await workers.dwgExtractionWorker.extract(
              {
                slSheets: buildCadExtractInputs(projectDir, 'sl', slSlot.cad, mapping),
                approvedSheets: [],
                slConfirmedRoster: slRoster,
              },
              progressCb(5, 45)
            );
            slPages = out.slPages;
            slCadExtras = out.slCadExtras;
          } else {
            const out = await workers.pdfSpecWorker.extractSpecs(
              {
                slPdfPath: path.join(projectDir, 'files', slSlot.pdf.storedFilename),
                approvedPdfPath: '',
                slPages: buildPdfExtractInputs(slSlot.pdf, 'sl', mapping),
                approvedPages: [],
                slConfirmedRoster: slRoster,
              },
              progressCb(5, 45)
            );
            slPages = out.slPages;
          }

          if (appSlot.format === 'CAD') {
            const out = await workers.dwgExtractionWorker.extract(
              {
                slSheets: [],
                approvedSheets: buildCadExtractInputs(projectDir, 'approved', appSlot.cad, mapping),
                approvedConfirmedRoster: appRoster,
              },
              progressCb(45, 85)
            );
            approvedPages = out.approvedPages;
            approvedCadExtras = out.approvedCadExtras;
          } else {
            const out = await workers.pdfSpecWorker.extractSpecs(
              {
                slPdfPath: '',
                approvedPdfPath: path.join(projectDir, 'files', appSlot.pdf.storedFilename),
                slPages: [],
                approvedPages: buildPdfExtractInputs(appSlot.pdf, 'approved', mapping),
                approvedConfirmedRoster: appRoster,
              },
              progressCb(45, 85)
            );
            approvedPages = out.approvedPages;
          }
        }

        const now = new Date().toISOString();
        const existingExt = await this.fsOps.readJsonOptional<DwgProjectExtractionData>(
          this.fsOps.getExtractionPath(projectDir)
        );
        const existingRes = await this.fsOps.readJsonOptional<DwgProjectComparisonResult>(
          this.fsOps.getResultsPath(projectDir)
        );
        const slStats = countExtractionStats(slPages);
        const appStats = countExtractionStats(approvedPages);
        const summary: GadExtractionSummary = {
          extractedAt: now,
          mappingVersion: mapping.version,
          slPagesExtracted: slPages.length,
          approvedPagesExtracted: approvedPages.length,
          specParamCount: slStats.specParams + appStats.specParams,
          dimensionCalloutCount: slStats.dims + appStats.dims,
          floorChartCount: slStats.charts + appStats.charts,
          digitalAnnotationCount: slStats.annots + appStats.annots,
        };

        const extraction: DwgProjectExtractionData = {
          version: (existingExt?.version ?? 0) + 1,
          mappingVersion: mapping.version,
          extractedAt: now,
          slPages,
          approvedPages,
          summary,
          slCadExtras,
          approvedCadExtras,
        };

        const hasAnyCad = slSlot.format === 'CAD' || appSlot.format === 'CAD';
        let results: DwgProjectComparisonResult;
        if (hasAnyCad) {
          results = runDwgDeterministicComparison({
            mapping,
            extraction,
            slDiscovery: getSlotDiscovery(slSlot),
            approvedDiscovery: getSlotDiscovery(appSlot),
            slSheets: slSlot.format === 'CAD' ? slSlot.cad.sheets : [],
            approvedSheets: appSlot.format === 'CAD' ? appSlot.cad.sheets : [],
            previousVersion: existingRes?.version,
          });
        } else {
          const pdfRes = runDeterministicComparison({
            mapping,
            extraction,
            redlines: null,
            slDiscovery: getSlotDiscovery(slSlot),
            approvedDiscovery: getSlotDiscovery(appSlot),
            previousVersion: existingRes?.version,
          });
          results = {
            ...pdfRes,
            cadSignals: {
              dimensionOverrides: [],
              revClouds: [],
              noteDiffs: [],
              healthAlerts: [],
            },
          };
        }

        await this.fsOps.writeJsonAtomic(this.fsOps.getExtractionPath(projectDir), extraction);
        await this.fsOps.writeJsonAtomic(this.fsOps.getResultsPath(projectDir), results);

        workspace.extractionSummary = summary;
        if (hasAnyCad) {
          workspace.cadSignalSummary = computeCadSignalSummary(results);
        } else {
          delete workspace.cadSignalSummary;
        }
        workspace.ms2Verdict = results.ms2Verdict;
        workspace.findingCounts = results.findingCounts;
        workspace.stage = 'COMPARED';
        workspace.updatedAt = now;
        await this.fsOps.writeJsonAtomic(this.fsOps.getMetadataPath(projectDir), workspace);

        this.progressTracker.complete(projectId, 'Analysis and MS2 comparison complete.');
        return { workspace, extraction, results };
      } catch (err) {
        this.progressTracker.fail(projectId, 'ANALYSIS_FAILED', err instanceof Error ? err.message : 'Analysis failed.');
        throw err;
      }
    });
  }

  async getExtraction(projectId: string): Promise<DwgProjectExtractionData | null> {
    const origin = await this.resolveProjectOrigin(projectId);
    if (!origin) return null;
    if (origin === 'LEGACY_DWG') return this.dwgStore.getExtraction(projectId);
    if (origin === 'LEGACY_PDF') {
      const pdf = await this.gadStore.getProjectExtraction(projectId);
      return pdf ? { ...pdf, slCadExtras: [], approvedCadExtras: [] } : null;
    }
    const projectDir = this.resolveProjectDir(projectId);
    return this.fsOps.readJsonOptional<DwgProjectExtractionData>(
      this.fsOps.getExtractionPath(projectDir)
    );
  }

  async getResults(projectId: string): Promise<DwgProjectComparisonResult | null> {
    const origin = await this.resolveProjectOrigin(projectId);
    if (!origin) return null;
    if (origin === 'LEGACY_DWG') return this.dwgStore.getResults(projectId);
    if (origin === 'LEGACY_PDF') {
      const res = await this.gadStore.getProjectResults(projectId);
      return res as DwgProjectComparisonResult | null;
    }
    const projectDir = this.resolveProjectDir(projectId);
    return this.fsOps.readJsonOptional<DwgProjectComparisonResult>(
      this.fsOps.getResultsPath(projectDir)
    );
  }

  async updateFindingSignOff(
    projectId: string,
    findingId: string,
    input: { decision: GadEngineerSignOff['decision']; comment?: string }
  ): Promise<{ workspace: UnifiedProjectWorkspace; results: DwgProjectComparisonResult }> {
    return this.fsOps.withProjectLock(projectId, async () => {
      const { projectDir, workspace } = await this.requireUnifiedWorkspace(projectId);
      const results = await this.fsOps.readJsonOptional<DwgProjectComparisonResult>(
        this.fsOps.getResultsPath(projectDir)
      );
      if (!results) {
        throw new PdfValidationError('RESULTS_NOT_FOUND', 'Run comparison before signing off.', 400);
      }
      const idx = results.findings.findIndex((f) => f.findingId === findingId);
      if (idx === -1) {
        throw new PdfValidationError('FINDING_NOT_FOUND', `Finding "${findingId}" not found.`, 404);
      }
      const effectiveClassification =
        input.decision === 'CONFIRMED_SL_IMPACT'
          ? 'SUPPLY_LINE_IMPACT'
          : input.decision === 'CONFIRMED_LOCAL_ONLY'
            ? 'LOCAL_CONSTRUCTION_ONLY'
            : 'REQUIRES_ENGINEERING_REVIEW';
      const signOff: GadEngineerSignOff = {
        decision: input.decision,
        effectiveClassification,
        comment: input.comment?.trim() ?? '',
        signedOffAt: new Date().toISOString(),
      };
      const updatedFindings = results.findings.map((f, i) => (i === idx ? { ...f, signOff } : f));
      const { ms2Verdict, findingCounts } = computeVerdictFromFindings(updatedFindings);
      const updatedTables = syncElevatorTablesForFindingSignOff(
        results.elevatorTables,
        findingId,
        signOff,
        updatedFindings
      );
      const baseUpdated = {
        ...results,
        ms2Verdict,
        findingCounts,
        findings: updatedFindings,
        ...(updatedTables ? { elevatorTables: updatedTables } : {}),
      };
      const updatedResults: DwgProjectComparisonResult = {
        ...baseUpdated,
        actionSummary: buildProjectActionSummary(baseUpdated),
      };
      workspace.ms2Verdict = ms2Verdict;
      workspace.findingCounts = findingCounts;
      workspace.updatedAt = new Date().toISOString();
      await this.fsOps.writeJsonAtomic(this.fsOps.getResultsPath(projectDir), updatedResults);
      await this.fsOps.writeJsonAtomic(this.fsOps.getMetadataPath(projectDir), workspace);
      return { workspace, results: updatedResults };
    });
  }

  async verifyTableRow(
    projectId: string,
    rowId: string,
    input: {
      decision: GadRowVerifyDecision;
      correctedSlValue?: string | null;
      correctedApprovedValue?: string | null;
      comment?: string;
    }
  ): Promise<{ workspace: UnifiedProjectWorkspace; results: DwgProjectComparisonResult }> {
    return this.fsOps.withProjectLock(projectId, async () => {
      const { projectDir, workspace } = await this.requireUnifiedWorkspace(projectId);
      const results = await this.fsOps.readJsonOptional<DwgProjectComparisonResult>(
        this.fsOps.getResultsPath(projectDir)
      );
      if (!results) {
        throw new PdfValidationError('RESULTS_NOT_FOUND', 'Run comparison before verifying table rows.', 400);
      }

      const now = new Date().toISOString();
      const outcome = applyTableRowVerification({
        elevatorTables: results.elevatorTables,
        findings: results.findings,
        rowId,
        input,
        now,
        defaultLocalComment: 'Verified match (value corrected) in Elevator Table',
      });
      if (!outcome.found) {
        throw new PdfValidationError('TABLE_ROW_NOT_FOUND', `Table row "${rowId}" not found.`, 404);
      }

      const baseUpdated = {
        ...results,
        ms2Verdict: outcome.ms2Verdict,
        findingCounts: outcome.findingCounts,
        findings: outcome.findings,
        elevatorTables: outcome.elevatorTables,
      };
      const updatedResults: DwgProjectComparisonResult = {
        ...baseUpdated,
        actionSummary: buildProjectActionSummary(baseUpdated),
      };
      workspace.ms2Verdict = outcome.ms2Verdict;
      workspace.findingCounts = outcome.findingCounts;
      workspace.updatedAt = now;
      await this.fsOps.writeJsonAtomic(this.fsOps.getResultsPath(projectDir), updatedResults);
      await this.fsOps.writeJsonAtomic(this.fsOps.getMetadataPath(projectDir), workspace);
      return { workspace, results: updatedResults };
    });
  }

  async ensurePageThumbnail(
    projectId: string,
    slotKey: UnifiedSlotKey,
    pageNumber: number,
    variant: 'raw' | 'normalized' | 'hires',
    workers: { pageTriageWorker: PageTriageWorker; dwgRenderWorker: DwgRenderWorker }
  ): Promise<string | null> {
    assertValidPageNumber(pageNumber);
    const origin = await this.resolveProjectOrigin(projectId);
    if (!origin) return null;

    if (origin === 'LEGACY_PDF') {
      if (variant !== 'hires') {
        return this.gadStore.resolveThumbnailPath(projectId, slotKey, pageNumber, variant);
      }
      // Strict read-only legacy adoption (REV-019): check legacy cache read-only first,
      // and on miss write into backend/projects/.adopted_cache/ — never mutate legacy workspaces/.
      const existingLegacy = await this.gadStore.resolveThumbnailPath(
        projectId,
        slotKey,
        pageNumber,
        'hires'
      );
      if (existingLegacy) return existingLegacy;

      const legacyWs = await this.gadStore.getProject(projectId);
      if (!legacyWs) return null;
      const slotField = slotKey === 'sl' ? 'slPdf' : 'approvedPdf';
      const slotMeta = legacyWs.files[slotField];
      if (!slotMeta) return null;
      const maxPages = slotMeta.pageCount ?? slotMeta.pages?.length ?? 0;
      if (pageNumber < 1 || pageNumber > maxPages) return null;

      const filename = `page_${String(pageNumber).padStart(4, '0')}.png`;
      const cacheOut = path.join(this.baseDir, '.adopted_cache', projectId, 'pages', `${slotKey}_hires`, filename);
      if (await fs.access(cacheOut).then(() => true).catch(() => false)) return cacheOut;

      const tri = slotMeta.triage?.find((t) => t.pageNumber === pageNumber);
      const pdfPath = path.join(this.gadStore.baseDir, projectId, 'files', slotMeta.storedFilename);
      const cacheKey = `adopted-pdf:${projectId}:${slotKey}:${pageNumber}:${slotMeta.uploadedAt ?? ''}:${tri?.effectiveRotationDeg ?? 0}`;
      const inFlight = this.inFlightHiRes.get(cacheKey);
      if (inFlight) return inFlight;

      const renderTmpDir = path.join(this.baseDir, '.render_tmp');
      await fs.mkdir(renderTmpDir, { recursive: true });
      const tmpPng = path.join(renderTmpDir, `adpdf_${projectId}_${slotKey}_${pageNumber}_${crypto.randomBytes(4).toString('hex')}.tmp.png`);
      const task = (async (): Promise<string | null> => {
        try {
          await workers.pageTriageWorker.renderSingleNormalizedThumb(
            pdfPath,
            pageNumber,
            tmpPng,
            tri?.effectiveRotationDeg ?? 0,
            tri?.skewDeg ?? 0,
            2600
          );
          await fs.mkdir(path.dirname(cacheOut), { recursive: true });
          await this.fsOps.renameWithRetry(tmpPng, cacheOut);
          return cacheOut;
        } finally {
          await fs.rm(tmpPng, { force: true }).catch(() => undefined);
        }
      })();
      this.inFlightHiRes.set(cacheKey, task);
      try {
        return await task;
      } finally {
        if (this.inFlightHiRes.get(cacheKey) === task) this.inFlightHiRes.delete(cacheKey);
      }
    }

    if (origin === 'LEGACY_DWG') {
      if (variant !== 'hires') {
        return this.dwgStore.resolveThumbnailPath(projectId, slotKey, pageNumber);
      }
      const existingLegacy = await this.dwgStore.resolveThumbnailPath(
        projectId,
        slotKey,
        pageNumber,
        'hires'
      );
      if (existingLegacy) return existingLegacy;

      const legacyWs = await this.dwgStore.getProject(projectId);
      if (!legacyWs) return null;
      const slotField = slotKey === 'sl' ? 'slDwg' : 'approvedDwg';
      const slotMeta = legacyWs.files[slotField];
      const sheet = slotMeta?.sheets.find((s) => s.pageNumber === pageNumber);
      if (!sheet?.storedDxfFilename) return null;

      const filename = `page_${String(pageNumber).padStart(4, '0')}.png`;
      const cacheOut = path.join(this.baseDir, '.adopted_cache', projectId, 'pages', `${slotKey}_hires`, filename);
      if (await fs.access(cacheOut).then(() => true).catch(() => false)) return cacheOut;

      const dxfPath = path.join(this.dwgStore.baseDir, projectId, 'files', `${slotKey}_dxf`, sheet.storedDxfFilename);
      const cacheKey = `adopted-dwg:${projectId}:${slotKey}:${pageNumber}:${slotMeta?.uploadedAt ?? ''}`;
      const inFlight = this.inFlightHiRes.get(cacheKey);
      if (inFlight) return inFlight;

      const renderTmpDir = path.join(this.baseDir, '.render_tmp');
      await fs.mkdir(renderTmpDir, { recursive: true });
      const tmpPng = path.join(renderTmpDir, `addwg_${projectId}_${slotKey}_${pageNumber}_${crypto.randomBytes(4).toString('hex')}.tmp.png`);
      const task = (async (): Promise<string | null> => {
        try {
          await workers.dwgRenderWorker.renderPage({
            dxfPath,
            layoutName: sheet.layoutName ?? null,
            outPngPath: tmpPng,
            maxWidth: 2600,
          });
          await fs.mkdir(path.dirname(cacheOut), { recursive: true });
          await this.fsOps.renameWithRetry(tmpPng, cacheOut);
          return cacheOut;
        } finally {
          await fs.rm(tmpPng, { force: true }).catch(() => undefined);
        }
      })();
      this.inFlightHiRes.set(cacheKey, task);
      try {
        return await task;
      } finally {
        if (this.inFlightHiRes.get(cacheKey) === task) this.inFlightHiRes.delete(cacheKey);
      }
    }

    const projectDir = this.resolveProjectDir(projectId);
    const workspace = await this.readUnifiedRaw(projectId);
    if (!workspace) return null;
    const slotData = workspace.files[slotKey];
    if (!slotData) return null;
    const filename = `page_${String(pageNumber).padStart(4, '0')}.png`;

    if (slotData.format === 'CAD') {
      const sheet = slotData.cad.sheets.find((s) => s.pageNumber === pageNumber);
      if (!sheet) return null;
      if (variant !== 'hires') {
        const thumbPath = path.join(projectDir, 'pages', slotKey, filename);
        return fs.access(thumbPath).then(() => thumbPath).catch(() => null);
      }
      const hiresPath = path.join(projectDir, 'pages', `${slotKey}_hires`, filename);
      const exists = await fs.access(hiresPath).then(() => true).catch(() => false);
      if (exists) return hiresPath;

      if (!sheet.storedDxfFilename) return null;
      const initialUploadedAt = slotData.cad.uploadedAt ?? null;
      const cacheKey = `${projectId}:${slotKey}:${pageNumber}:${initialUploadedAt ?? ''}`;
      const existingTask = this.inFlightHiRes.get(cacheKey);
      if (existingTask) return existingTask;

      const dxfPath = path.join(projectDir, 'files', `${slotKey}_dxf`, sheet.storedDxfFilename);
      const renderTmpDir = path.join(this.baseDir, '.render_tmp');
      await fs.mkdir(renderTmpDir, { recursive: true });
      const tmpPngPath = path.join(
        renderTmpDir,
        `${projectId}_${slotKey}_${pageNumber}_${crypto.randomBytes(4).toString('hex')}.tmp.png`
      );
      const task = (async (): Promise<string | null> => {
        try {
          await workers.dwgRenderWorker.renderPage({
            dxfPath,
            layoutName: sheet.layoutName ?? null,
            outPngPath: tmpPngPath,
            maxWidth: 2600,
          });
          await this.fsOps.withProjectLock(projectId, async () => {
            const current = await this.readUnifiedRaw(projectId);
            if (!current) throw new ProjectNotFoundError();
            const curSlot = current.files[slotKey];
            if (!curSlot || curSlot.format !== 'CAD' || (curSlot.cad.uploadedAt ?? null) !== initialUploadedAt) {
              throw new PdfValidationError(
                'WORKSPACE_STALE',
                'Drawing changed while rendering the Hi-Res preview. Retry the preview.',
                409
              );
            }
            await fs.mkdir(path.dirname(hiresPath), { recursive: true });
            await this.fsOps.renameWithRetry(tmpPngPath, hiresPath);
          });
          return hiresPath;
        } finally {
          await fs.rm(tmpPngPath, { force: true }).catch(() => undefined);
        }
      })();
      this.inFlightHiRes.set(cacheKey, task);
      try {
        return await task;
      } finally {
        if (this.inFlightHiRes.get(cacheKey) === task) {
          this.inFlightHiRes.delete(cacheKey);
        }
      }
    }

    // PDF slot inside Unified project
    const maxPages = slotData.pdf.pageCount ?? slotData.pdf.pages?.length ?? 0;
    if (pageNumber < 1 || pageNumber > maxPages) return null;

    if (variant === 'raw') {
      const p = path.join(projectDir, 'pages', slotKey, filename);
      return fs.access(p).then(() => p).catch(() => null);
    }
    if (variant === 'normalized') {
      const norm = path.join(projectDir, 'pages', `${slotKey}_norm`, filename);
      const exists = await fs.access(norm).then(() => true).catch(() => false);
      if (exists) return norm;
      const raw = path.join(projectDir, 'pages', slotKey, filename);
      return fs.access(raw).then(() => raw).catch(() => null);
    }

    const hiresPath = path.join(projectDir, 'pages', `${slotKey}_hires`, filename);
    const exists = await fs.access(hiresPath).then(() => true).catch(() => false);
    if (exists) return hiresPath;

    const tri = (slotData.pdf.triage ?? []).find((t) => t.pageNumber === pageNumber);
    const initialUploadedAt = slotData.pdf.uploadedAt ?? null;
    const initialRot = tri?.effectiveRotationDeg ?? 0;
    const initialSkew = tri?.skewDeg ?? 0;
    const cacheKey = `${projectId}:${slotKey}:${pageNumber}:${initialUploadedAt ?? ''}:${initialRot}:${initialSkew}`;
    const existingTask = this.inFlightHiRes.get(cacheKey);
    if (existingTask) return existingTask;

    const pdfPath = path.join(projectDir, 'files', slotData.pdf.storedFilename);
    const renderTmpDir = path.join(this.baseDir, '.render_tmp');
    await fs.mkdir(renderTmpDir, { recursive: true });
    const tmpPngPath = path.join(
      renderTmpDir,
      `${projectId}_${slotKey}_${pageNumber}_${crypto.randomBytes(4).toString('hex')}.tmp.png`
    );
    const task = (async (): Promise<string | null> => {
      try {
        await workers.pageTriageWorker.renderSingleNormalizedThumb(
          pdfPath,
          pageNumber,
          tmpPngPath,
          initialRot,
          initialSkew,
          2600
        );
        await this.fsOps.withProjectLock(projectId, async () => {
          const current = await this.readUnifiedRaw(projectId);
          if (!current) throw new ProjectNotFoundError();
          const curSlot = current.files[slotKey];
          const curTri =
            curSlot?.format === 'PDF'
              ? (curSlot.pdf.triage ?? []).find((t) => t.pageNumber === pageNumber)
              : undefined;
          if (
            !curSlot ||
            curSlot.format !== 'PDF' ||
            (curSlot.pdf.uploadedAt ?? null) !== initialUploadedAt ||
            (curTri?.effectiveRotationDeg ?? 0) !== initialRot ||
            (curTri?.skewDeg ?? 0) !== initialSkew
          ) {
            throw new PdfValidationError(
              'WORKSPACE_STALE',
              'Drawing changed while rendering the Hi-Res preview. Retry the preview.',
              409
            );
          }
          await fs.mkdir(path.dirname(hiresPath), { recursive: true });
          await this.fsOps.renameWithRetry(tmpPngPath, hiresPath);
        });
        return hiresPath;
      } finally {
        await fs.rm(tmpPngPath, { force: true }).catch(() => undefined);
      }
    })();
    this.inFlightHiRes.set(cacheKey, task);
    try {
      return await task;
    } finally {
      if (this.inFlightHiRes.get(cacheKey) === task) {
        this.inFlightHiRes.delete(cacheKey);
      }
    }
  }

  async ensureOverlayImage(
    projectId: string,
    slPageNumber: number,
    approvedPageNumber: number,
    dwgOverlayWorker: DwgOverlayWorker
  ): Promise<string | null> {
    assertValidPageNumber(slPageNumber);
    assertValidPageNumber(approvedPageNumber);

    const origin = await this.resolveProjectOrigin(projectId);
    if (!origin) throw new ProjectNotFoundError();
    if (origin === 'LEGACY_DWG') {
      const ovFilename = `ov_${String(slPageNumber).padStart(4, '0')}_${String(approvedPageNumber).padStart(4, '0')}.png`;
      const legacyOvPath = path.join(this.dwgStore.baseDir, projectId, 'pages', 'overlays', ovFilename);
      if (await fs.access(legacyOvPath).then(() => true).catch(() => false)) {
        return legacyOvPath;
      }
      const cacheOut = path.join(this.baseDir, '.adopted_cache', projectId, 'pages', 'overlays', ovFilename);
      if (await fs.access(cacheOut).then(() => true).catch(() => false)) {
        return cacheOut;
      }
      const legacyWs = await this.dwgStore.getProject(projectId);
      const slSheet = legacyWs?.files.slDwg?.sheets.find((s) => s.pageNumber === slPageNumber);
      const appSheet = legacyWs?.files.approvedDwg?.sheets.find((s) => s.pageNumber === approvedPageNumber);
      if (!slSheet?.storedDxfFilename || !appSheet?.storedDxfFilename) return null;

      const cacheKey = `adopted-ov:${projectId}:${slPageNumber}:${approvedPageNumber}`;
      const existingTask = this.inFlightOverlay.get(cacheKey);
      if (existingTask) return existingTask;

      const renderTmpDir = path.join(this.baseDir, '.render_tmp');
      await fs.mkdir(renderTmpDir, { recursive: true });
      const tmpPng = path.join(renderTmpDir, `adov_${projectId}_${slPageNumber}_${approvedPageNumber}_${crypto.randomBytes(4).toString('hex')}.tmp.png`);
      const task = (async (): Promise<string | null> => {
        try {
          await dwgOverlayWorker.renderOverlay({
            slDxfPath: path.join(this.dwgStore.baseDir, projectId, 'files', 'sl_dxf', slSheet.storedDxfFilename!),
            approvedDxfPath: path.join(this.dwgStore.baseDir, projectId, 'files', 'approved_dxf', appSheet.storedDxfFilename!),
            slLayoutName: slSheet.layoutName ?? null,
            approvedLayoutName: appSheet.layoutName ?? null,
            outPngPath: tmpPng,
          });
          await fs.mkdir(path.dirname(cacheOut), { recursive: true });
          await this.fsOps.renameWithRetry(tmpPng, cacheOut);
          return cacheOut;
        } finally {
          await fs.rm(tmpPng, { force: true }).catch(() => undefined);
        }
      })();
      this.inFlightOverlay.set(cacheKey, task);
      try {
        return await task;
      } finally {
        if (this.inFlightOverlay.get(cacheKey) === task) this.inFlightOverlay.delete(cacheKey);
      }
    }
    if (origin === 'LEGACY_PDF') {
      throw new PdfValidationError(
        'OVERLAY_REQUIRES_CAD_PAIR',
        'Vector CAD overlay is only available when both Supply-Line and Approved slots are CAD drawings.',
        400
      );
    }

    const { projectDir, workspace } = await this.requireUnifiedWorkspace(projectId);
    if (workspace.files.sl?.format !== 'CAD' || workspace.files.approved?.format !== 'CAD') {
      throw new PdfValidationError(
        'OVERLAY_REQUIRES_CAD_PAIR',
        'Vector CAD overlay is only available when both Supply-Line and Approved slots are CAD drawings.',
        400
      );
    }

    const slSheet = workspace.files.sl.cad.sheets.find((s) => s.pageNumber === slPageNumber);
    const appSheet = workspace.files.approved.cad.sheets.find(
      (s) => s.pageNumber === approvedPageNumber
    );
    if (!slSheet?.storedDxfFilename || !appSheet?.storedDxfFilename) {
      return null;
    }

    const outPath = path.join(
      projectDir,
      'pages',
      'overlays',
      `ov_${String(slPageNumber).padStart(4, '0')}_${String(approvedPageNumber).padStart(4, '0')}.png`
    );
    const exists = await fs.access(outPath).then(() => true).catch(() => false);
    if (exists) return outPath;

    const slUploadedAt = workspace.files.sl.cad.uploadedAt ?? null;
    const appUploadedAt = workspace.files.approved.cad.uploadedAt ?? null;
    const cacheKey = `${projectId}:${slPageNumber}:${approvedPageNumber}:${slUploadedAt ?? ''}:${appUploadedAt ?? ''}`;
    const existingTask = this.inFlightOverlay.get(cacheKey);
    if (existingTask) return existingTask;

    const renderTmpDir = path.join(this.baseDir, '.render_tmp');
    await fs.mkdir(renderTmpDir, { recursive: true });
    const tmpPngPath = path.join(
      renderTmpDir,
      `${projectId}_ov_${slPageNumber}_${approvedPageNumber}_${crypto.randomBytes(4).toString('hex')}.tmp.png`
    );
    const task = (async (): Promise<string | null> => {
      try {
        await dwgOverlayWorker.renderOverlay({
          slDxfPath: path.join(projectDir, 'files', 'sl_dxf', slSheet.storedDxfFilename!),
          approvedDxfPath: path.join(projectDir, 'files', 'approved_dxf', appSheet.storedDxfFilename!),
          slLayoutName: slSheet.layoutName ?? null,
          approvedLayoutName: appSheet.layoutName ?? null,
          outPngPath: tmpPngPath,
        });
        await this.fsOps.withProjectLock(projectId, async () => {
          const current = await this.readUnifiedRaw(projectId);
          if (!current) throw new ProjectNotFoundError();
          const curSl = current.files.sl;
          const curApp = current.files.approved;
          if (
            !curSl ||
            curSl.format !== 'CAD' ||
            (curSl.cad.uploadedAt ?? null) !== slUploadedAt ||
            !curApp ||
            curApp.format !== 'CAD' ||
            (curApp.cad.uploadedAt ?? null) !== appUploadedAt
          ) {
            throw new PdfValidationError(
              'WORKSPACE_STALE',
              'CAD files changed while rendering the overlay. Retry.',
              409
            );
          }
          await fs.mkdir(path.dirname(outPath), { recursive: true });
          await this.fsOps.renameWithRetry(tmpPngPath, outPath);
        });
        return outPath;
      } finally {
        await fs.rm(tmpPngPath, { force: true }).catch(() => undefined);
      }
    })();
    this.inFlightOverlay.set(cacheKey, task);
    try {
      return await task;
    } finally {
      if (this.inFlightOverlay.get(cacheKey) === task) {
        this.inFlightOverlay.delete(cacheKey);
      }
    }
  }
}
