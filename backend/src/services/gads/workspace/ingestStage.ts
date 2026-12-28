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
import { assertSufficientDiskSpace, WorkspaceFilesystem } from './filesystem.js';
import { GadProgressTracker, mapRangePercent } from './progressTracker.js';
import { computeTriageSummary } from './summaries.js';

const HIRES_PREVIEW_DIM_PX = 2600;

export interface UploadProgressRange {
  startPct: number;
  endPct: number;
  manageStart?: boolean;
  manageComplete?: boolean;
}

export interface SlotPdfUploadInput {
  slot: GadPdfSlot;
  file: { originalName: string; buffer?: Buffer; filePath?: string; sizeBytes?: number };
}

export async function saveSlotPdfsStage(
  fsOps: WorkspaceFilesystem,
  getProject: (projectId: string) => Promise<GadProjectWorkspace | null>,
  projectId: string,
  entries: SlotPdfUploadInput[],
  inspector: PdfInventoryInspector,
  progressTracker?: GadProgressTracker,
  progressRange?: UploadProgressRange
): Promise<GadProjectWorkspace> {
  const startPct = progressRange?.startPct ?? 5;
  const endPct = progressRange?.endPct ?? 95;
  const manageStart = progressRange?.manageStart ?? true;
  const manageComplete = progressRange?.manageComplete ?? true;
  const projectDir = fsOps.resolveProjectDir(projectId);
  const workspace = await getProject(projectId);
  if (!workspace) {
    throw new ProjectNotFoundError();
  }
  if (entries.length === 0) {
    throw new PdfValidationError('EMPTY_PDF_FILE', 'No PDF files were uploaded.', 400);
  }

  // Pre-validate every uploaded PDF before mutating disk state or starting progress.
  const validatedSizes: number[] = [];
  try {
    for (const entry of entries) {
      const { file } = entry;
      let sizeBytes = 0;
      if (file.filePath) {
        sizeBytes = await assertValidPdfFile(file.filePath);
      } else if (file.buffer) {
        assertValidPdfBuffer(file.buffer);
        sizeBytes = file.buffer.length;
      } else {
        throw new PdfValidationError('EMPTY_PDF_FILE', 'Uploaded file is empty.', 400);
      }
      validatedSizes.push(sizeBytes);
    }
    const totalUploadBytes = validatedSizes.reduce((sum, n) => sum + n, 0);
    await assertSufficientDiskSpace(projectDir, totalUploadBytes * 3);
  } catch (err) {
    progressTracker?.fail(
      projectId,
      err instanceof PdfValidationError ? err.code : 'INVALID_PDF_FILE',
      err instanceof Error ? err.message : 'Uploaded PDF failed validation.'
    );
    throw err;
  }

  const filesDir = path.join(projectDir, 'files');
  const pagesDir = path.join(projectDir, 'pages');
  await Promise.all([
    fs.mkdir(filesDir, { recursive: true }),
    fs.mkdir(pagesDir, { recursive: true }),
  ]);

  const nonce = crypto.randomBytes(4).toString('hex');
  const stagedEntries = entries.map((entry, idx) => {
    const slotKey: GadPdfSlotKey = entry.slot === 'slPdf' ? 'sl' : 'approved';
    const storedFilename: 'sl.pdf' | 'approved.pdf' =
      entry.slot === 'slPdf' ? 'sl.pdf' : 'approved.pdf';
    return {
      slot: entry.slot,
      file: entry.file,
      sizeBytes: validatedSizes[idx]!,
      slotKey,
      storedFilename,
      slotLabel: entry.slot === 'slPdf' ? 'Supply-Line PDF' : 'Customer-Approved PDF',
      tmpPdfPath: path.join(filesDir, `${slotKey}.${nonce}.tmp.pdf`),
      tmpThumbsDir: path.join(pagesDir, `${slotKey}.${nonce}.tmp`),
      targetPdfPath: path.join(filesDir, storedFilename),
      targetThumbsDir: path.join(pagesDir, slotKey),
      inspection: null as Awaited<ReturnType<PdfInventoryInspector['inspectAndRender']>> | null,
    };
  });

  try {
    if (manageStart) {
      progressTracker?.start(
        projectId,
        'UPLOAD_INSPECT',
        stagedEntries.length,
        `Inspecting ${stagedEntries.map((s) => s.slotLabel).join(' & ')}...`,
        'INSPECT_PAGE'
      );
    }

    const span = endPct - startPct;
    for (let i = 0; i < stagedEntries.length; i += 1) {
      const staged = stagedEntries[i]!;
      const slotStart = Math.round(startPct + (span * i) / stagedEntries.length);
      const slotEnd = Math.round(startPct + (span * (i + 1)) / stagedEntries.length);

      if (staged.file.filePath) {
        await fs.copyFile(staged.file.filePath, staged.tmpPdfPath);
      } else if (staged.file.buffer) {
        await fs.writeFile(staged.tmpPdfPath, staged.file.buffer);
      }

      if (!manageStart || i > 0) {
        progressTracker?.update(projectId, {
          phase: 'INSPECT_PAGE',
          percent: slotStart,
          message: `Inspecting ${staged.slotLabel}...`,
        });
      }

      staged.inspection = await inspector.inspectAndRender(
        staged.tmpPdfPath,
        staged.tmpThumbsDir,
        (evt) => {
          progressTracker?.update(projectId, {
            phase: evt.phase,
            percent: mapRangePercent(evt.current, evt.total, slotStart, slotEnd),
            current: evt.current,
            total: evt.total,
            message: `${staged.slotLabel}: ${evt.message}`,
            pageNumber: evt.pageNumber,
          });
        }
      );
    }

    // All slots succeeded validation & inspection; commit files and workspace state atomically with rollback.
    const uploadedSlotSet = new Set(stagedEntries.map((s) => s.slot));
    const now = new Date().toISOString();
    const swapPairs: Array<{
      staged: string;
      target: string;
      backup: string;
      hadTarget: boolean;
      touched: boolean;
      restored: boolean;
    }> = [];
    for (const staged of stagedEntries) {
      swapPairs.push({
        staged: staged.tmpPdfPath,
        target: staged.targetPdfPath,
        backup: `${staged.targetPdfPath}.${nonce}.bak`,
        hadTarget: false,
        touched: false,
        restored: false,
      });
      swapPairs.push({
        staged: staged.tmpThumbsDir,
        target: staged.targetThumbsDir,
        backup: `${staged.targetThumbsDir}.${nonce}.bak`,
        hadTarget: false,
        touched: false,
        restored: false,
      });
    }

    let committed = false;
    try {
      for (const pair of swapPairs) {
        pair.hadTarget = await fs
          .access(pair.target)
          .then(() => true)
          .catch(() => false);
        if (pair.hadTarget) {
          await fs.rm(pair.backup, { recursive: true, force: true });
          await fsOps.renameWithRetry(pair.target, pair.backup);
        }
        pair.touched = true;
        await fsOps.renameWithRetry(pair.staged, pair.target);
      }

      for (const staged of stagedEntries) {
        workspace.files[staged.slot] = {
          originalName: path.basename(staged.file.originalName || staged.storedFilename),
          storedFilename: staged.storedFilename,
          sizeBytes: staged.file.sizeBytes ?? staged.sizeBytes,
          pageCount: staged.inspection!.pageCount,
          uploadedAt: now,
          producer: staged.inspection!.producer,
          creator: staged.inspection!.creator,
          documentEncodingSummary: staged.inspection!.documentEncodingSummary,
          pages: staged.inspection!.pages,
        };
      }

      await Promise.all([
        fs.rm(path.join(pagesDir, 'sl_norm'), { recursive: true, force: true }),
        fs.rm(path.join(pagesDir, 'approved_norm'), { recursive: true, force: true }),
        fs.rm(path.join(pagesDir, 'sl_hires'), { recursive: true, force: true }),
        fs.rm(path.join(pagesDir, 'approved_hires'), { recursive: true, force: true }),
        fsOps.clearDownstreamMappingAndResults(projectDir),
      ]);

      if (uploadedSlotSet.has('slPdf') && !uploadedSlotSet.has('approvedPdf') && workspace.files.approvedPdf) {
        delete workspace.files.approvedPdf.triage;
        delete workspace.files.approvedPdf.discovery;
      }
      if (uploadedSlotSet.has('approvedPdf') && !uploadedSlotSet.has('slPdf') && workspace.files.slPdf) {
        delete workspace.files.slPdf.triage;
        delete workspace.files.slPdf.discovery;
      }
      delete workspace.triageSummary;
      delete workspace.rosterVerification;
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
      committed = true;
    } catch (commitErr) {
      if (!committed) {
        for (const pair of [...swapPairs].reverse()) {
          if (!pair.touched) continue;
          await fs.rm(pair.target, { recursive: true, force: true }).catch(() => undefined);
          if (pair.hadTarget) {
            try {
              await fsOps.renameWithRetry(pair.backup, pair.target);
              pair.restored = true;
            } catch {
              pair.restored = false;
            }
          }
        }
      }
      throw commitErr;
    } finally {
      await Promise.all(
        swapPairs.map((pair) =>
          committed || !pair.hadTarget || !pair.touched || pair.restored
            ? fs.rm(pair.backup, { recursive: true, force: true }).catch(() => undefined)
            : Promise.resolve()
        )
      );
    }
    if (manageComplete) {
      const summary = stagedEntries
        .map(
          (s) =>
            `${s.slotLabel} (${s.inspection!.pageCount} page${s.inspection!.pageCount === 1 ? '' : 's'})`
        )
        .join(', ');
      progressTracker?.complete(projectId, `Uploaded ${summary}.`);
    } else {
      progressTracker?.update(projectId, {
        phase: 'INSPECT_PAGE',
        percent: endPct,
        message: `Uploaded ${stagedEntries.map((s) => s.slotLabel).join(', ')}.`,
      });
    }
    return workspace;
  } catch (err) {
    progressTracker?.fail(
      projectId,
      err instanceof PdfValidationError ? err.code : 'UPLOAD_INSPECT_FAILED',
      err instanceof Error ? err.message : 'PDF inspection failed.'
    );
    throw err;
  } finally {
    await Promise.all(
      stagedEntries.flatMap((staged) => [
        fs.rm(staged.tmpPdfPath, { force: true }).catch(() => undefined),
        fs.rm(staged.tmpThumbsDir, { recursive: true, force: true }).catch(() => undefined),
      ])
    );
  }
}

export async function saveSlotPdfStage(
  fsOps: WorkspaceFilesystem,
  getProject: (projectId: string) => Promise<GadProjectWorkspace | null>,
  projectId: string,
  slot: GadPdfSlot,
  file: { originalName: string; buffer?: Buffer; filePath?: string; sizeBytes?: number },
  inspector: PdfInventoryInspector,
  progressTracker?: GadProgressTracker,
  progressRange?: UploadProgressRange
): Promise<GadProjectWorkspace> {
  return saveSlotPdfsStage(
    fsOps,
    getProject,
    projectId,
    [{ slot, file }],
    inspector,
    progressTracker,
    progressRange
  );
}

export async function runPageTriageStage(
  fsOps: WorkspaceFilesystem,
  getProject: (projectId: string) => Promise<GadProjectWorkspace | null>,
  projectId: string,
  triageWorker: PageTriageWorker,
  progressOpts?: {
    tracker: GadProgressTracker;
    startPct?: number;
    endPct?: number;
    manageLifecycle?: boolean;
  }
): Promise<GadProjectWorkspace> {
  const tracker = progressOpts?.tracker;
  const startPct = progressOpts?.startPct ?? 5;
  const endPct = progressOpts?.endPct ?? 96;
  const midPct = Math.round(startPct + (endPct - startPct) * 0.5);
  const manageLifecycle = progressOpts?.manageLifecycle ?? true;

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

  if (tracker && manageLifecycle) {
    tracker.start(projectId, 'TRIAGE', 2, 'Checking page orientation & layout...', 'TRIAGE_PAGE');
  }

  try {
    const slTriage = await triageWorker.triagePdf(slPdfPath, slTmpDir, (evt) => {
      tracker?.update(projectId, {
        phase: evt.phase,
        percent: mapRangePercent(evt.current, evt.total, startPct, midPct),
        current: evt.current,
        total: evt.total,
        message: `Supply-Line: ${evt.message}`,
        pageNumber: evt.pageNumber,
      });
    });
    const approvedTriage = await triageWorker.triagePdf(approvedPdfPath, approvedTmpDir, (evt) => {
      tracker?.update(projectId, {
        phase: evt.phase,
        percent: mapRangePercent(evt.current, evt.total, midPct, endPct),
        current: evt.current,
        total: evt.total,
        message: `Customer-Approved: ${evt.message}`,
        pageNumber: evt.pageNumber,
      });
    });

    if (tracker && manageLifecycle) {
      tracker.update(projectId, {
        phase: 'SAVING',
        percent: 98,
        message: 'Saving triage metadata...',
      });
    }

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
    delete workspace.rosterVerification;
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
    if (tracker && manageLifecycle) {
      tracker.complete(projectId, 'Page orientation & admin-page cleanup complete.');
    }
    return workspace;
  } catch (err) {
    if (tracker && manageLifecycle) {
      tracker.fail(
        projectId,
        err instanceof PdfValidationError ? err.code : 'TRIAGE_FAILED',
        err instanceof Error ? err.message : 'Page triage failed.'
      );
    }
    throw err;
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
    workspace.stage === 'ROSTER_PENDING' ||
    workspace.stage === 'ROSTER_CONFIRMED' ||
    workspace.stage === 'DISCOVERED' ||
    workspace.stage === 'MAPPED' ||
    workspace.stage === 'EXTRACTED' ||
    workspace.stage === 'REDLINES_HUNTED' ||
    workspace.stage === 'COMPARED'
  ) {
    await fsOps.clearDownstreamMappingAndResults(projectDir);
    if (workspace.files.slPdf) delete workspace.files.slPdf.discovery;
    if (workspace.files.approvedPdf) delete workspace.files.approvedPdf.discovery;
    delete workspace.rosterVerification;
    delete workspace.discoverySummary;
    delete workspace.mappingSummary;
    delete workspace.extractionSummary;
    delete workspace.redlineSummary;
    workspace.stage = 'TRIAGED';
    workspace.findingCounts = {
      supplyLineImpact: 0,
      localConstructionOnly: 0,
      requiresReview: 0,
    };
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
  const initialUploadedAt = slotMeta.uploadedAt ?? null;
  const initialRot = triageEntry?.effectiveRotationDeg ?? 0;
  const initialSkew = triageEntry?.skewDeg ?? 0;

  const inflightKey = `${resolvedHires}:${initialUploadedAt ?? ''}:${initialRot}:${initialSkew}`;
  const existingJob = inFlightHiRes.get(inflightKey);
  if (existingJob) {
    return existingJob;
  }

  const renderJob = (async (): Promise<string | null> => {
    const baseDir = path.dirname(projectDir);
    const renderTmpDir = path.join(baseDir, '.render_tmp');
    await fs.mkdir(renderTmpDir, { recursive: true });
    const tmpPath = path.join(
      renderTmpDir,
      `${projectId}_${slotKey}_${pageNumber}_${crypto.randomBytes(4).toString('hex')}.tmp.png`
    );
    try {
      await triageWorker.renderSingleNormalizedThumb(
        pdfPath,
        pageNumber,
        tmpPath,
        initialRot,
        initialSkew,
        HIRES_PREVIEW_DIM_PX
      );
      await fsOps.withProjectLock(projectId, async () => {
        const current = await getProject(projectId);
        if (!current) {
          throw new ProjectNotFoundError();
        }
        const currentSlot = current.files[slotField];
        const currentTriage = currentSlot?.triage?.find((t) => t.pageNumber === pageNumber);
        if (
          !currentSlot ||
          (currentSlot.uploadedAt ?? null) !== initialUploadedAt ||
          (currentTriage?.effectiveRotationDeg ?? 0) !== initialRot ||
          (currentTriage?.skewDeg ?? 0) !== initialSkew
        ) {
          throw new PdfValidationError(
            'WORKSPACE_STALE',
            'Drawing changed while rendering the Hi-Res preview. Retry the preview.',
            409
          );
        }
        const hiresDir = path.dirname(resolvedHires);
        await fs.mkdir(hiresDir, { recursive: true });
        await fsOps.renameWithRetry(tmpPath, resolvedHires);
      });
      return resolvedHires;
    } finally {
      await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    }
  })();

  inFlightHiRes.set(inflightKey, renderJob);
  try {
    return await renderJob;
  } finally {
    if (inFlightHiRes.get(inflightKey) === renderJob) {
      inFlightHiRes.delete(inflightKey);
    }
  }
}
