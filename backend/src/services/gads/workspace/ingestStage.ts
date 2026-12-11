import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  GadPdfSlot,
  GadPdfSlotKey,
  GadProjectWorkspace,
} from '../../../types/gad.js';
import { PageTriageWorker } from '../pageTriage.service.js';
import {
  assertValidPdfBuffer,
  assertValidPdfFile,
  PdfInventoryInspector,
  PdfValidationError,
} from '../pdfInventory.service.js';
import { ProjectNotFoundError } from './errors.js';
import { WorkspaceFilesystem } from './filesystem.js';
import { computeTriageSummary } from './summaries.js';

const HIRES_PREVIEW_DIM_PX = 2600;

export async function saveSlotPdfStage(
  fsOps: WorkspaceFilesystem,
  getProject: (projectId: string) => Promise<GadProjectWorkspace | null>,
  projectId: string,
  slot: GadPdfSlot,
  file: { originalName: string; buffer?: Buffer; filePath?: string; sizeBytes?: number },
  inspector: PdfInventoryInspector
): Promise<GadProjectWorkspace> {
  const projectDir = fsOps.resolveProjectDir(projectId);
  const workspace = await getProject(projectId);
  if (!workspace) {
    throw new ProjectNotFoundError();
  }

  let sizeBytes = 0;
  if (file.filePath) {
    sizeBytes = await assertValidPdfFile(file.filePath);
  } else if (file.buffer) {
    assertValidPdfBuffer(file.buffer);
    sizeBytes = file.buffer.length;
  } else {
    throw new PdfValidationError('EMPTY_PDF_FILE', 'Uploaded file is empty.', 400);
  }

  const slotKey: GadPdfSlotKey = slot === 'slPdf' ? 'sl' : 'approved';
  const storedFilename = slot === 'slPdf' ? 'sl.pdf' : 'approved.pdf';
  const nonce = crypto.randomBytes(4).toString('hex');

  const filesDir = path.join(projectDir, 'files');
  const pagesDir = path.join(projectDir, 'pages');
  await Promise.all([
    fs.mkdir(filesDir, { recursive: true }),
    fs.mkdir(pagesDir, { recursive: true }),
  ]);

  const tmpPdfPath = path.join(filesDir, `${slotKey}.${nonce}.tmp.pdf`);
  const tmpThumbsDir = path.join(pagesDir, `${slotKey}.${nonce}.tmp`);
  const targetPdfPath = path.join(filesDir, storedFilename);
  const targetThumbsDir = path.join(pagesDir, slotKey);

  try {
    if (file.filePath) {
      await fs.copyFile(file.filePath, tmpPdfPath);
    } else if (file.buffer) {
      await fs.writeFile(tmpPdfPath, file.buffer);
    }
    const inspection = await inspector.inspectAndRender(tmpPdfPath, tmpThumbsDir);

    await fsOps.renameWithRetry(tmpPdfPath, targetPdfPath);
    await fs.rm(targetThumbsDir, { recursive: true, force: true });
    await fsOps.renameWithRetry(tmpThumbsDir, targetThumbsDir);

    await Promise.all([
      fs.rm(path.join(pagesDir, 'sl_norm'), { recursive: true, force: true }),
      fs.rm(path.join(pagesDir, 'approved_norm'), { recursive: true, force: true }),
      fs.rm(path.join(pagesDir, 'sl_hires'), { recursive: true, force: true }),
      fs.rm(path.join(pagesDir, 'approved_hires'), { recursive: true, force: true }),
      fsOps.clearDownstreamMappingAndResults(projectDir),
    ]);

    const now = new Date().toISOString();
    workspace.files[slot] = {
      originalName: path.basename(file.originalName || storedFilename),
      storedFilename,
      sizeBytes: file.sizeBytes ?? sizeBytes,
      pageCount: inspection.pageCount,
      uploadedAt: now,
      producer: inspection.producer,
      creator: inspection.creator,
      documentEncodingSummary: inspection.documentEncodingSummary,
      pages: inspection.pages,
    };

    if (slot === 'slPdf' && workspace.files.approvedPdf) {
      delete workspace.files.approvedPdf.triage;
      delete workspace.files.approvedPdf.discovery;
    }
    if (slot === 'approvedPdf' && workspace.files.slPdf) {
      delete workspace.files.slPdf.triage;
      delete workspace.files.slPdf.discovery;
    }
    delete workspace.triageSummary;
    delete workspace.discoverySummary;
    delete workspace.mappingSummary;
    delete workspace.extractionSummary;
    delete workspace.redlineSummary;

    workspace.stage =
      workspace.files.slPdf && workspace.files.approvedPdf ? 'FILES_UPLOADED' : 'CREATED';
    workspace.ms2Verdict = 'PENDING';
    workspace.findingCounts = {
      supplyLineImpact: 0,
      localConstructionOnly: 0,
      requiresReview: 0,
    };
    workspace.updatedAt = now;

    await fsOps.writeJsonAtomic(fsOps.getMetadataPath(projectDir), workspace);
    return workspace;
  } finally {
    await Promise.all([
      fs.rm(tmpPdfPath, { force: true }).catch(() => undefined),
      fs.rm(tmpThumbsDir, { recursive: true, force: true }).catch(() => undefined),
    ]);
  }
}

export async function runPageTriageStage(
  fsOps: WorkspaceFilesystem,
  getProject: (projectId: string) => Promise<GadProjectWorkspace | null>,
  projectId: string,
  triageWorker: PageTriageWorker
): Promise<GadProjectWorkspace> {
  const projectDir = fsOps.resolveProjectDir(projectId);
  const workspace = await getProject(projectId);
  if (!workspace) {
    throw new ProjectNotFoundError();
  }
  if (!workspace.files.slPdf || !workspace.files.approvedPdf) {
    throw new PdfValidationError(
      'MISSING_PDF_FILES',
      'Both Supply-Line and Customer-Approved PDFs must be uploaded before page triage.',
      400
    );
  }

  const filesDir = path.join(projectDir, 'files');
  const pagesDir = path.join(projectDir, 'pages');
  const slPdfPath = path.join(filesDir, workspace.files.slPdf.storedFilename);
  const approvedPdfPath = path.join(filesDir, workspace.files.approvedPdf.storedFilename);

  const nonce = crypto.randomBytes(4).toString('hex');
  const slTmpDir = path.join(pagesDir, `sl_norm.${nonce}.tmp`);
  const approvedTmpDir = path.join(pagesDir, `approved_norm.${nonce}.tmp`);
  const slTargetDir = path.join(pagesDir, 'sl_norm');
  const approvedTargetDir = path.join(pagesDir, 'approved_norm');

  try {
    const slTriage = await triageWorker.triagePdf(slPdfPath, slTmpDir);
    const approvedTriage = await triageWorker.triagePdf(approvedPdfPath, approvedTmpDir);

    await fs.rm(slTargetDir, { recursive: true, force: true });
    await fsOps.renameWithRetry(slTmpDir, slTargetDir);
    await fs.rm(approvedTargetDir, { recursive: true, force: true });
    await fsOps.renameWithRetry(approvedTmpDir, approvedTargetDir);
    await Promise.all([
      fs.rm(path.join(pagesDir, 'sl_hires'), { recursive: true, force: true }),
      fs.rm(path.join(pagesDir, 'approved_hires'), { recursive: true, force: true }),
    ]);

    await fsOps.clearDownstreamMappingAndResults(projectDir);

    const now = new Date().toISOString();
    workspace.files.slPdf.triage = slTriage;
    workspace.files.approvedPdf.triage = approvedTriage;
    delete workspace.files.slPdf.discovery;
    delete workspace.files.approvedPdf.discovery;
    delete workspace.discoverySummary;
    delete workspace.mappingSummary;
    delete workspace.extractionSummary;
    delete workspace.redlineSummary;
    workspace.triageSummary = computeTriageSummary(slTriage, approvedTriage, now);
    workspace.stage = 'TRIAGED';
    workspace.ms2Verdict = 'PENDING';
    workspace.findingCounts = {
      supplyLineImpact: 0,
      localConstructionOnly: 0,
      requiresReview: 0,
    };
    workspace.updatedAt = now;

    await fsOps.writeJsonAtomic(fsOps.getMetadataPath(projectDir), workspace);
    return workspace;
  } finally {
    await Promise.all([
      fs.rm(slTmpDir, { recursive: true, force: true }).catch(() => undefined),
      fs.rm(approvedTmpDir, { recursive: true, force: true }).catch(() => undefined),
    ]);
  }
}

export async function updatePageTriageOverrideStage(
  fsOps: WorkspaceFilesystem,
  getProject: (projectId: string) => Promise<GadProjectWorkspace | null>,
  projectId: string,
  input: {
    slot: GadPdfSlot;
    pageNumber: number;
    manualOverride?: 'INCLUDE' | 'SKIP' | null;
    rotationDeg?: 0 | 90 | 180 | 270;
  },
  triageWorker: PageTriageWorker
): Promise<GadProjectWorkspace> {
  const projectDir = fsOps.resolveProjectDir(projectId);
  const workspace = await getProject(projectId);
  if (!workspace) {
    throw new ProjectNotFoundError();
  }

  const slotMeta = workspace.files[input.slot];
  if (!slotMeta || !slotMeta.triage) {
    throw new PdfValidationError(
      'TRIAGE_NOT_RUN',
      'Run page cleanup & admin filter before adjusting page triage overrides.',
      400
    );
  }

  const targetPage = slotMeta.triage.find((p) => p.pageNumber === input.pageNumber);
  if (!targetPage) {
    throw new PdfValidationError(
      'INVALID_PAGE_NUMBER',
      `Page ${input.pageNumber} does not exist in selected PDF.`,
      404
    );
  }

  if (input.manualOverride !== undefined) {
    targetPage.manualOverride = input.manualOverride;
    targetPage.effectiveSkipped =
      input.manualOverride === 'SKIP'
        ? true
        : input.manualOverride === 'INCLUDE'
          ? false
          : targetPage.autoSkipped;
  }

  if (input.rotationDeg !== undefined && input.rotationDeg !== targetPage.effectiveRotationDeg) {
    const slotKey: GadPdfSlotKey = input.slot === 'slPdf' ? 'sl' : 'approved';
    const pdfPath = path.join(projectDir, 'files', slotMeta.storedFilename);
    const normDir = path.join(projectDir, 'pages', `${slotKey}_norm`);
    await fs.mkdir(normDir, { recursive: true });
    const outPngPath = path.join(normDir, targetPage.normThumbFilename);
    const tmpPngPath = path.join(
      normDir,
      `${targetPage.normThumbFilename}.${crypto.randomBytes(3).toString('hex')}.tmp.png`
    );

    try {
      await triageWorker.renderSingleNormalizedThumb(
        pdfPath,
        targetPage.pageNumber,
        tmpPngPath,
        input.rotationDeg,
        targetPage.skewDeg
      );
      await fsOps.renameWithRetry(tmpPngPath, outPngPath);
      await fs
        .rm(path.join(projectDir, 'pages', `${slotKey}_hires`, targetPage.normThumbFilename), {
          force: true,
        })
        .catch(() => undefined);
      targetPage.effectiveRotationDeg = input.rotationDeg;
    } finally {
      await fs.rm(tmpPngPath, { force: true }).catch(() => undefined);
    }
  }

  const now = new Date().toISOString();
  workspace.triageSummary = computeTriageSummary(
    workspace.files.slPdf?.triage,
    workspace.files.approvedPdf?.triage,
    now
  );

  if (
    workspace.stage === 'DISCOVERED' ||
    workspace.stage === 'MAPPED' ||
    workspace.stage === 'EXTRACTED' ||
    workspace.stage === 'REDLINES_HUNTED' ||
    workspace.stage === 'COMPARED'
  ) {
    await fsOps.clearDownstreamMappingAndResults(projectDir);
    if (workspace.files.slPdf) delete workspace.files.slPdf.discovery;
    if (workspace.files.approvedPdf) delete workspace.files.approvedPdf.discovery;
    delete workspace.discoverySummary;
    delete workspace.mappingSummary;
    delete workspace.extractionSummary;
    delete workspace.redlineSummary;
    workspace.stage = 'TRIAGED';
  }
  workspace.ms2Verdict = 'PENDING';
  workspace.updatedAt = now;

  await fsOps.writeJsonAtomic(fsOps.getMetadataPath(projectDir), workspace);
  return workspace;
}

export async function ensureHiResPageImageStage(
  fsOps: WorkspaceFilesystem,
  inFlightHiRes: Map<string, Promise<string | null>>,
  getProject: (projectId: string) => Promise<GadProjectWorkspace | null>,
  projectId: string,
  slotKey: GadPdfSlotKey,
  pageNumber: number,
  triageWorker: PageTriageWorker
): Promise<string | null> {
  const projectDir = fsOps.resolveProjectDir(projectId);
  const resolvedHires = fsOps.buildContainedThumbnailPath(
    projectDir,
    slotKey,
    pageNumber,
    'hires'
  );

  try {
    await fs.access(resolvedHires);
    return resolvedHires;
  } catch {
    // Cache miss: render and persist below
  }

  const existingJob = inFlightHiRes.get(resolvedHires);
  if (existingJob) {
    return existingJob;
  }

  const renderJob = (async (): Promise<string | null> => {
    const workspace = await getProject(projectId);
    if (!workspace) {
      throw new ProjectNotFoundError();
    }
    const slotField: GadPdfSlot = slotKey === 'sl' ? 'slPdf' : 'approvedPdf';
    const slotMeta = workspace.files[slotField];
    if (!slotMeta) {
      return null;
    }
    const maxPages = slotMeta.pageCount ?? slotMeta.pages?.length ?? 0;
    if (pageNumber < 1 || pageNumber > maxPages) {
      return null;
    }

    const pdfPath = path.join(projectDir, 'files', slotMeta.storedFilename);
    const triageEntry = slotMeta.triage?.find((t) => t.pageNumber === pageNumber);
    const rotDeg = triageEntry?.effectiveRotationDeg ?? 0;
    const skewDeg = triageEntry?.skewDeg ?? 0;

    const hiresDir = path.dirname(resolvedHires);
    await fs.mkdir(hiresDir, { recursive: true });
    const tmpPath = path.join(
      hiresDir,
      `${path.basename(resolvedHires)}.${crypto.randomBytes(3).toString('hex')}.tmp.png`
    );
    try {
      await triageWorker.renderSingleNormalizedThumb(
        pdfPath,
        pageNumber,
        tmpPath,
        rotDeg,
        skewDeg,
        HIRES_PREVIEW_DIM_PX
      );
      // Guard against concurrent deleteProject / PDF replacement while rendering
      const current = await getProject(projectId);
      if (!current) {
        return null;
      }
      await fsOps.renameWithRetry(tmpPath, resolvedHires);
      return resolvedHires;
    } finally {
      await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    }
  })();

  inFlightHiRes.set(resolvedHires, renderJob);
  try {
    return await renderJob;
  } finally {
    inFlightHiRes.delete(resolvedHires);
  }
}
