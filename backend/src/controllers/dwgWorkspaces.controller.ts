import fs from 'node:fs/promises';
import path from 'node:path';
import { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { logger } from '../logging/logger.js';
import type { ApiResponse } from '../types/api.js';
import type {
  GadPageTriageState,
  GadProjectMapping,
  GadProjectWorkspace,
} from '../types/gad.js';
import type { DwgProjectWorkspace, DwgSlot, DwgSlotKey } from '../types/dwg.js';
import {
  buildGadChecklistCsv,
  buildGadChecklistWorkbookBuffer,
} from '../services/gads/checklistExport.service.js';
import { ProjectNotFoundError } from '../services/gads/workspace.store.js';
import { DwgWorkspaceStore } from '../services/dwg/dwgWorkspace.store.js';
import type {
  DwgDiscoveryWorker,
  DwgExtractionWorker,
  DwgIngestWorker,
  DwgOverlayWorker,
  DwgRenderWorker,
} from '../services/dwg/dwgWorkers.service.js';
import { handleKnownWorkspaceError, sendPngFile } from './gads/errorMapper.js';
import {
  PythonWorkerError,
  sanitizeWorkerText,
} from '../services/gads/pythonWorker.js';
import {
  ConfirmRosterSchema,
  CreateProjectSchema,
  DeclaredRosterSchema,
  SaveMappingSchema,
  SignOffSchema,
  VerifyTableRowSchema,
} from './gads/schemas.js';

const SheetOverrideSchema = z.object({
  slot: z.enum(['slDwg', 'approvedDwg']),
  pageNumber: z.number().int().min(1).max(5000),
  manualOverride: z.enum(['INCLUDE', 'SKIP']).nullable(),
});

const STRICT_INT_RE = /^\d+$/;

function parseBoundedPageInt(raw: unknown): number | null {
  if (raw === undefined || raw === null) return null;
  const str = String(raw).trim();
  if (!STRICT_INT_RE.test(str)) return null;
  const num = Number(str);
  if (!Number.isInteger(num) || num < 1 || num > 5000) return null;
  return num;
}

function adaptDwgWorkspaceForExport(project: DwgProjectWorkspace): GadProjectWorkspace {
  const buildTriageFromSheets = (
    sheets: NonNullable<DwgProjectWorkspace['files']['slDwg']>['sheets']
  ): GadPageTriageState[] =>
    sheets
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
    projectId: project.projectId,
    projectName: project.projectName,
    towerOrScope: project.towerOrScope,
    referenceNo: project.referenceNo,
    stage: project.stage,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    files: {
      slPdf: project.files.slDwg
        ? {
            originalName: project.files.slDwg.sourceLabel,
            storedFilename: 'sl.pdf',
            sizeBytes: 0,
            pageCount: project.files.slDwg.sheets.length,
            uploadedAt: project.files.slDwg.uploadedAt,
            triage: buildTriageFromSheets(project.files.slDwg.sheets),
          }
        : null,
      approvedPdf: project.files.approvedDwg
        ? {
            originalName: project.files.approvedDwg.sourceLabel,
            storedFilename: 'approved.pdf',
            sizeBytes: 0,
            pageCount: project.files.approvedDwg.sheets.length,
            uploadedAt: project.files.approvedDwg.uploadedAt,
            triage: buildTriageFromSheets(project.files.approvedDwg.sheets),
          }
        : null,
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

function buildSourceLabel(files: Express.Multer.File[]): string {
  if (files.length === 1) {
    return path.basename(files[0]!.originalname);
  }
  return `${files.length} CAD file(s)`;
}

function handleDwgWorkspaceError(err: unknown, req: Request, res: Response): boolean {
  if (handleKnownWorkspaceError(err, req, res)) return true;
  if (err instanceof PythonWorkerError) {
    logger.warn('DWG Python worker error', {
      event: 'dwg.workspace.worker_error',
      correlationId: req.correlationId,
      projectId: req.params.projectId,
      code: err.code,
      httpStatus: err.httpStatus,
    });
    res.status(err.httpStatus).json({
      success: false,
      error: {
        code: err.code,
        message: sanitizeWorkerText(err.message),
        correlationId: req.correlationId,
      },
    });
    return true;
  }
  return false;
}

async function cleanupMulterFiles(files: Express.Multer.File[]): Promise<void> {
  await Promise.all(
    files.map((file) =>
      file.path ? fs.rm(file.path, { force: true }).catch(() => undefined) : Promise.resolve()
    )
  );
}

const MAX_TOTAL_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB total request ceiling

function parseRelativePathsBody(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((v) => (typeof v === 'string' ? v.replace(/\\/g, '/').replace(/^\/+/, '') : ''));
  } catch {
    return [];
  }
}

export function createDwgWorkspacesController(
  store: DwgWorkspaceStore,
  ingestWorker: DwgIngestWorker,
  discoveryWorker: DwgDiscoveryWorker,
  extractionWorker: DwgExtractionWorker,
  overlayWorker: DwgOverlayWorker,
  renderWorker: DwgRenderWorker
) {
  return {
    listProjects: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      const startedAt = Date.now();
      try {
        const projects = await store.listProjects();
        logger.info('Listed DWG GAD project workspaces', {
          event: 'dwg.workspace.list',
          correlationId: req.correlationId,
          projectCount: projects.length,
          durationMs: Date.now() - startedAt,
        });
        res.status(200).json({
          success: true,
          data: { projects },
        });
      } catch (err) {
        if (handleDwgWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    createProject: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      const startedAt = Date.now();
      try {
        const parsed = CreateProjectSchema.safeParse(req.body);
        if (!parsed.success) {
          logger.warn('DWG GAD project workspace creation validation failed', {
            event: 'dwg.workspace.validation_failed',
            correlationId: req.correlationId,
            issueCount: parsed.error.issues.length,
          });
          res.status(400).json({
            success: false,
            error: {
              code: 'INVALID_PROJECT_INPUT',
              message: parsed.error.issues[0]?.message ?? 'Invalid project input.',
              correlationId: req.correlationId,
            },
          });
          return;
        }

        const project = await store.createProject(parsed.data);
        logger.info('Created DWG GAD project workspace', {
          event: 'dwg.workspace.created',
          correlationId: req.correlationId,
          projectId: project.projectId,
          stage: project.stage,
          durationMs: Date.now() - startedAt,
        });
        res.status(201).json({
          success: true,
          data: { project },
        });
      } catch (err) {
        if (handleDwgWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    getProject: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      const startedAt = Date.now();
      try {
        const project = await store.getProject(req.params.projectId);
        if (!project) {
          throw new ProjectNotFoundError();
        }
        logger.info('Fetched DWG GAD project workspace', {
          event: 'dwg.workspace.fetched',
          correlationId: req.correlationId,
          projectId: project.projectId,
          stage: project.stage,
          durationMs: Date.now() - startedAt,
        });
        res.status(200).json({
          success: true,
          data: { project },
        });
      } catch (err) {
        if (handleDwgWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    deleteProject: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      const startedAt = Date.now();
      try {
        const deleted = await store.deleteProject(req.params.projectId);
        if (!deleted) {
          throw new ProjectNotFoundError();
        }
        logger.info('Deleted DWG GAD project workspace', {
          event: 'dwg.workspace.deleted',
          correlationId: req.correlationId,
          projectId: req.params.projectId,
          durationMs: Date.now() - startedAt,
        });
        res.status(200).json({
          success: true,
          data: { deleted: true, projectId: req.params.projectId },
        });
      } catch (err) {
        if (handleDwgWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    uploadProjectFiles: async (
      req: Request,
      res: Response,
      next: NextFunction
    ): Promise<void> => {
      const startedAt = Date.now();
      const filesMap = req.files as { [fieldname: string]: Express.Multer.File[] } | undefined;
      const slFiles = filesMap?.['slFiles'] ?? [];
      const approvedFiles = filesMap?.['approvedFiles'] ?? [];
      const allTempFiles = [...slFiles, ...approvedFiles];

      let cleaned = false;
      const cleanupOnce = async () => {
        if (cleaned) return;
        cleaned = true;
        await cleanupMulterFiles(allTempFiles);
      };

      try {
        if (slFiles.length === 0 && approvedFiles.length === 0) {
          await cleanupOnce();
          res.status(400).json({
            success: false,
            error: {
              code: 'MISSING_CAD_FILES',
              message: 'Provide at least one CAD file or ZIP archive (slFiles and/or approvedFiles).',
              correlationId: req.correlationId,
            },
          });
          return;
        }

        const totalBytes = allTempFiles.reduce((sum, f) => sum + (f.size || 0), 0);
        if (totalBytes > MAX_TOTAL_UPLOAD_BYTES) {
          await cleanupOnce();
          res.status(413).json({
            success: false,
            error: {
              code: 'UPLOAD_TOTAL_SIZE_EXCEEDED',
              message: 'Total CAD upload exceeds the 2 GB per-request limit.',
              correlationId: req.correlationId,
            },
          });
          return;
        }

        const slRelPaths = parseRelativePathsBody(req.body?.slRelativePaths);
        const approvedRelPaths = parseRelativePathsBody(req.body?.approvedRelativePaths);
        const slotEntries = (
          [
            ['slDwg', slFiles, slRelPaths],
            ['approvedDwg', approvedFiles, approvedRelPaths],
          ] as const
        ).filter(([, files]) => files.length > 0);
        const uploadedSlots: DwgSlot[] = slotEntries.map(([slot]) => slot);
        const latestProject = await store.uploadSlotBundles(
          req.params.projectId,
          slotEntries.map(([slot, files, relPaths]) => ({
            slot,
            uploadedFiles: files.map((f, idx) => ({
              tempPath: f.path,
              originalName: relPaths[idx] || f.originalname,
            })),
            uploadKind: files.some((f) => f.originalname.toLowerCase().endsWith('.zip'))
              ? 'ZIP'
              : 'MULTI_FILE',
            sourceLabel: buildSourceLabel(files),
          })),
          ingestWorker
        );

        logger.info('Uploaded and ingested DWG/DXF bundles', {
          event: 'dwg.workspace.files_uploaded',
          correlationId: req.correlationId,
          projectId: latestProject.projectId,
          uploadedSlots,
          slSheetCount: latestProject.files.slDwg?.sheets.length ?? null,
          approvedSheetCount: latestProject.files.approvedDwg?.sheets.length ?? null,
          stage: latestProject.stage,
          durationMs: Date.now() - startedAt,
        });

        await cleanupOnce();
        res.status(200).json({
          success: true,
          data: { project: latestProject, uploadedSlots },
        });
      } catch (err) {
        await cleanupOnce();
        if (handleDwgWorkspaceError(err, req, res)) return;
        next(err);
      } finally {
        await cleanupOnce();
      }
    },

    updateSheetOverride: async (
      req: Request,
      res: Response,
      next: NextFunction
    ): Promise<void> => {
      const startedAt = Date.now();
      try {
        const parsed = SheetOverrideSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            success: false,
            error: {
              code: 'INVALID_SHEET_OVERRIDE',
              message: parsed.error.issues[0]?.message ?? 'Invalid sheet override payload.',
              correlationId: req.correlationId,
            },
          });
          return;
        }

        const project = await store.updateSheetOverride(req.params.projectId, parsed.data);
        logger.info('Updated DWG sheet include/skip override', {
          event: 'dwg.workspace.sheet_override_updated',
          correlationId: req.correlationId,
          projectId: project.projectId,
          slot: parsed.data.slot,
          pageNumber: parsed.data.pageNumber,
          manualOverride: parsed.data.manualOverride,
          durationMs: Date.now() - startedAt,
        });
        res.status(200).json({
          success: true,
          data: { project },
        });
      } catch (err) {
        if (handleDwgWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    updateDeclaredRoster: async (
      req: Request,
      res: Response,
      next: NextFunction
    ): Promise<void> => {
      const startedAt = Date.now();
      try {
        const parsed = DeclaredRosterSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            success: false,
            error: {
              code: 'INVALID_ROSTER_INPUT',
              message: parsed.error.issues[0]?.message ?? 'Invalid declared elevator roster.',
              correlationId: req.correlationId,
            },
          });
          return;
        }

        const project = await store.updateDeclaredRoster(req.params.projectId, parsed.data);
        logger.info('Updated declared DWG elevator roster', {
          event: 'dwg.workspace.roster_updated',
          correlationId: req.correlationId,
          projectId: project.projectId,
          expectedCount: parsed.data.expectedCount,
          stage: project.stage,
          durationMs: Date.now() - startedAt,
        });
        res.status(200).json({
          success: true,
          data: { project },
        });
      } catch (err) {
        if (handleDwgWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    scanGSheetsForRoster: async (
      req: Request,
      res: Response,
      next: NextFunction
    ): Promise<void> => {
      const startedAt = Date.now();
      try {
        const { project, rosterVerification } = await store.scanGSheetsForRoster(
          req.params.projectId,
          discoveryWorker
        );
        logger.info('Completed DWG G-Sheet-only elevator pre-scan', {
          event: 'dwg.workspace.gsheets_scanned',
          correlationId: req.correlationId,
          projectId: project.projectId,
          expectedCount: rosterVerification.expectedCount,
          detectedUniqueCount: rosterVerification.detectedUniqueCount,
          hasConflicts: rosterVerification.hasConflicts,
          durationMs: Date.now() - startedAt,
        });
        res.status(200).json({
          success: true,
          data: { project, rosterVerification },
        });
      } catch (err) {
        if (handleDwgWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    confirmRoster: async (
      req: Request,
      res: Response,
      next: NextFunction
    ): Promise<void> => {
      const startedAt = Date.now();
      try {
        const parsed = ConfirmRosterSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            success: false,
            error: {
              code: 'INVALID_ROSTER_DECISION',
              message: parsed.error.issues[0]?.message ?? 'Invalid roster confirmation decisions.',
              correlationId: req.correlationId,
            },
          });
          return;
        }

        const project = await store.confirmRoster(req.params.projectId, parsed.data.decisions);
        logger.info('Confirmed canonical DWG elevator roster', {
          event: 'dwg.workspace.roster_confirmed',
          correlationId: req.correlationId,
          projectId: project.projectId,
          confirmedCount: project.rosterVerification?.confirmedRoster.length ?? 0,
          durationMs: Date.now() - startedAt,
        });
        res.status(200).json({
          success: true,
          data: { project },
        });
      } catch (err) {
        if (handleDwgWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    getProgress: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const projectId = req.params.projectId;
        const workspace = await store.getProject(projectId);
        if (!workspace) {
          throw new ProjectNotFoundError();
        }
        const progress = store.getProgress(projectId);
        res.status(200).json({
          success: true,
          data: { progress },
        });
      } catch (err) {
        if (handleDwgWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    streamProgress: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const projectId = req.params.projectId;
        const workspace = await store.getProject(projectId);
        if (!workspace) {
          throw new ProjectNotFoundError();
        }

        if (req.destroyed || res.destroyed || res.writableEnded) {
          return;
        }

        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders();

        let closed = false;
        let heartbeat: NodeJS.Timeout | null = null;
        let unsubscribe: (() => void) | null = null;

        const cleanup = () => {
          closed = true;
          if (heartbeat) {
            clearInterval(heartbeat);
            heartbeat = null;
          }
          if (unsubscribe) {
            const unsub = unsubscribe;
            unsubscribe = null;
            try {
              unsub();
            } catch {
              // Ensure teardown stays idempotent even if unsubscribe throws
            }
          }
          req.removeListener?.('close', cleanup);
          res.removeListener?.('close', cleanup);
          res.removeListener?.('error', cleanup);
        };

        req.on('close', cleanup);
        res.on('close', cleanup);
        res.on('error', cleanup);

        const sendEvent = (evt: unknown) => {
          if (closed || res.writableEnded || res.destroyed) return;
          try {
            res.write(`data: ${JSON.stringify(evt)}\n\n`);
          } catch {
            cleanup();
          }
        };

        sendEvent(store.getProgress(projectId));
        if (closed || res.writableEnded || res.destroyed) {
          cleanup();
          return;
        }

        unsubscribe = store.subscribeProgress(projectId, sendEvent);
        if (closed || res.writableEnded || res.destroyed) {
          cleanup();
          return;
        }

        heartbeat = setInterval(() => {
          if (closed || res.writableEnded || res.destroyed) {
            cleanup();
            return;
          }
          try {
            res.write(': ping\n\n');
          } catch {
            cleanup();
          }
        }, 15_000);
        heartbeat.unref();
      } catch (err) {
        if (handleDwgWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    discoverAndPropose: async (
      req: Request,
      res: Response,
      next: NextFunction
    ): Promise<void> => {
      const startedAt = Date.now();
      try {
        const { project, mapping } = await store.discoverAndProposeMapping(
          req.params.projectId,
          discoveryWorker
        );
        logger.info('Completed DWG discovery and mapping proposal', {
          event: 'dwg.workspace.discover_and_propose',
          correlationId: req.correlationId,
          projectId: project.projectId,
          pairedCount: project.mappingSummary?.pairedCount ?? 0,
          totalElevators: project.mappingSummary?.totalElevators ?? 0,
          durationMs: Date.now() - startedAt,
        });
        res.status(200).json({
          success: true,
          data: { project, mapping },
        });
      } catch (err) {
        if (handleDwgWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    getMapping: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const mapping = await store.getMapping(req.params.projectId);
        if (!mapping) {
          const payload: ApiResponse = {
            success: false,
            error: {
              code: 'MAPPING_NOT_FOUND',
              message: 'Mapping has not been generated yet for this project.',
              correlationId: req.correlationId,
            },
          };
          res.status(404).json(payload);
          return;
        }
        res.status(200).json({
          success: true,
          data: { mapping },
        });
      } catch (err) {
        if (handleDwgWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    saveMapping: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      const startedAt = Date.now();
      try {
        const parsed = SaveMappingSchema.safeParse(req.body);
        if (!parsed.success) {
          const issue = parsed.error.issues[0];
          const fieldPath = issue?.path?.length ? `${issue.path.join('.')}: ` : '';
          res.status(400).json({
            success: false,
            error: {
              code: 'INVALID_MAPPING_INPUT',
              message: issue ? `${fieldPath}${issue.message}` : 'Invalid mapping payload.',
              correlationId: req.correlationId,
            },
          });
          return;
        }

        const now = new Date().toISOString();
        const nextMapping: GadProjectMapping = {
          version: 0,
          locked: parsed.data.lock,
          generatedAt: now,
          lockedAt: parsed.data.lock ? now : null,
          elevators: parsed.data.elevators,
          sheetPairs: parsed.data.sheetPairs,
        };

        const { project, mapping } = await store.saveMapping(req.params.projectId, nextMapping);
        logger.info(
          mapping.locked
            ? 'Locked DWG elevator and sheet mapping gate'
            : 'Saved draft DWG elevator and sheet mapping',
          {
            event: mapping.locked ? 'dwg.workspace.mapping_locked' : 'dwg.workspace.mapping_saved',
            correlationId: req.correlationId,
            projectId: project.projectId,
            locked: mapping.locked,
            pairedCount: project.mappingSummary?.pairedCount ?? 0,
            unmatchedSlCount: project.mappingSummary?.unmatchedSlCount ?? 0,
            durationMs: Date.now() - startedAt,
          }
        );
        res.status(200).json({
          success: true,
          data: { project, mapping },
        });
      } catch (err) {
        if (handleDwgWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    analyzeProject: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      const startedAt = Date.now();
      try {
        const { project, extraction, results } = await store.analyzeProject(
          req.params.projectId,
          extractionWorker
        );
        logger.info('Completed DWG extraction and deterministic MS2 comparison', {
          event: 'dwg.workspace.analyzed',
          correlationId: req.correlationId,
          projectId: project.projectId,
          slPagesExtracted: extraction.summary.slPagesExtracted,
          approvedPagesExtracted: extraction.summary.approvedPagesExtracted,
          dimensionOverrides: results.cadSignals.dimensionOverrides.length,
          revClouds: results.cadSignals.revClouds.length,
          noteDiffs: results.cadSignals.noteDiffs.length,
          healthAlerts: results.cadSignals.healthAlerts.length,
          ms2Verdict: results.ms2Verdict,
          durationMs: Date.now() - startedAt,
        });
        res.status(200).json({
          success: true,
          data: { project, extraction, results },
        });
      } catch (err) {
        if (handleDwgWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    getExtraction: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const extraction = await store.getExtraction(req.params.projectId);
        if (!extraction) {
          res.status(404).json({
            success: false,
            error: {
              code: 'EXTRACTION_NOT_FOUND',
              message: 'DWG extraction has not been run yet for this project.',
              correlationId: req.correlationId,
            },
          });
          return;
        }
        res.status(200).json({
          success: true,
          data: { extraction },
        });
      } catch (err) {
        if (handleDwgWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    getResults: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const results = await store.getResults(req.params.projectId);
        if (!results) {
          res.status(404).json({
            success: false,
            error: {
              code: 'RESULTS_NOT_FOUND',
              message: 'Comparison has not been executed yet for this project.',
              correlationId: req.correlationId,
            },
          });
          return;
        }
        res.status(200).json({
          success: true,
          data: { results },
        });
      } catch (err) {
        if (handleDwgWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    signOffFinding: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      const startedAt = Date.now();
      try {
        const parsed = SignOffSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            success: false,
            error: {
              code: 'INVALID_SIGNOFF_INPUT',
              message: parsed.error.issues[0]?.message ?? 'Invalid sign-off payload.',
              correlationId: req.correlationId,
            },
          });
          return;
        }

        const { project, results } = await store.updateFindingSignOff(
          req.params.projectId,
          req.params.findingId,
          parsed.data
        );
        logger.info('Updated engineer sign-off for DWG comparison finding', {
          event: 'dwg.workspace.finding_signed_off',
          correlationId: req.correlationId,
          projectId: project.projectId,
          findingId: req.params.findingId,
          decision: parsed.data.decision,
          ms2Verdict: project.ms2Verdict,
          durationMs: Date.now() - startedAt,
        });
        res.status(200).json({
          success: true,
          data: { project, results },
        });
      } catch (err) {
        if (handleDwgWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    verifyTableRow: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      const startedAt = Date.now();
      try {
        const parsed = VerifyTableRowSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            success: false,
            error: {
              code: 'INVALID_ROW_VERIFY_INPUT',
              message: parsed.error.issues[0]?.message ?? 'Invalid table row verification payload.',
              correlationId: req.correlationId,
            },
          });
          return;
        }

        const { project, results } = await store.verifyTableRow(
          req.params.projectId,
          req.params.rowId,
          parsed.data
        );
        logger.info('Updated inline verification override for DWG elevator table row', {
          event: 'dwg.workspace.table_row_verified',
          correlationId: req.correlationId,
          projectId: project.projectId,
          rowId: req.params.rowId,
          decision: parsed.data.decision,
          ms2Verdict: project.ms2Verdict,
          durationMs: Date.now() - startedAt,
        });
        res.status(200).json({
          success: true,
          data: { project, results },
        });
      } catch (err) {
        if (handleDwgWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    exportChecklist: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      const startedAt = Date.now();
      try {
        const rawFormat = req.query.format;
        const format = rawFormat === undefined ? 'xlsx' : String(rawFormat).toLowerCase();
        if (format !== 'xlsx' && format !== 'csv') {
          res.status(400).json({
            success: false,
            error: {
              code: 'INVALID_EXPORT_FORMAT',
              message: 'Export format must be "xlsx" or "csv".',
              correlationId: req.correlationId,
            },
          });
          return;
        }

        const project = await store.getProject(req.params.projectId);
        if (!project) {
          throw new ProjectNotFoundError();
        }
        const results = await store.getResults(req.params.projectId);
        if (!results) {
          res.status(404).json({
            success: false,
            error: {
              code: 'RESULTS_NOT_FOUND',
              message: 'Run DWG comparison before exporting the MS2 checklist.',
              correlationId: req.correlationId,
            },
          });
          return;
        }

        const adaptedWorkspace = adaptDwgWorkspaceForExport(project);
        logger.info('Exported DWG MS2 checklist', {
          event: 'dwg.workspace.checklist_exported',
          correlationId: req.correlationId,
          projectId: project.projectId,
          format,
          findingCount: results.findings.length,
          durationMs: Date.now() - startedAt,
        });

        if (format === 'csv') {
          const csvBody = buildGadChecklistCsv(adaptedWorkspace, results);
          res.setHeader('Content-Type', 'text/csv; charset=utf-8');
          res.setHeader(
            'Content-Disposition',
            `attachment; filename="kone_dwg_ms2_checklist_${project.projectId}.csv"`
          );
          res.status(200).send(csvBody);
          return;
        }

        const xlsxBuffer = await buildGadChecklistWorkbookBuffer(
          adaptedWorkspace,
          results,
          results.cadSignals
        );
        res.setHeader(
          'Content-Type',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        );
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="kone_dwg_ms2_checklist_${project.projectId}.xlsx"`
        );
        res.status(200).send(xlsxBuffer);
      } catch (err) {
        if (handleDwgWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    getPageThumbnail: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const rawSlot = req.params.slotKey;
        if (rawSlot !== 'sl' && rawSlot !== 'approved') {
          res.status(400).json({
            success: false,
            error: {
              code: 'INVALID_DWG_SLOT',
              message: 'Slot must be "sl" or "approved".',
              correlationId: req.correlationId,
            },
          });
          return;
        }

        const variantParam = req.query.variant;
        const variant = variantParam === undefined ? 'raw' : String(variantParam);
        if (variant !== 'raw' && variant !== 'normalized' && variant !== 'hires') {
          res.status(400).json({
            success: false,
            error: {
              code: 'INVALID_THUMB_VARIANT',
              message: 'Thumbnail variant must be "raw", "normalized", or "hires".',
              correlationId: req.correlationId,
            },
          });
          return;
        }

        const pageNumber = parseBoundedPageInt(req.params.pageNumber);
        if (pageNumber === null) {
          res.status(400).json({
            success: false,
            error: {
              code: 'INVALID_PAGE_NUMBER',
              message: 'Page number must be an integer between 1 and 5000.',
              correlationId: req.correlationId,
            },
          });
          return;
        }

        const thumbPath =
          variant === 'hires'
            ? await store.ensureHiResPageImage(
                req.params.projectId,
                rawSlot as DwgSlotKey,
                pageNumber,
                renderWorker
              )
            : await store.resolveThumbnailPath(
                req.params.projectId,
                rawSlot as DwgSlotKey,
                pageNumber,
                variant
              );
        if (!thumbPath) {
          res.status(404).json({
            success: false,
            error: {
              code: 'THUMBNAIL_NOT_FOUND',
              message: 'Requested sheet thumbnail does not exist.',
              correlationId: req.correlationId,
            },
          });
          return;
        }

        sendPngFile(
          res,
          next,
          thumbPath,
          req.query.v ? 'private, max-age=600' : 'no-store'
        );
      } catch (err) {
        if (handleDwgWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    getOverlayImage: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const slPage = parseBoundedPageInt(req.query.slPage);
        const approvedPage = parseBoundedPageInt(req.query.approvedPage);
        if (slPage === null || approvedPage === null) {
          res.status(400).json({
            success: false,
            error: {
              code: 'INVALID_OVERLAY_PARAMS',
              message: 'Both slPage and approvedPage must be integers between 1 and 5000.',
              correlationId: req.correlationId,
            },
          });
          return;
        }

        const project = await store.getProject(req.params.projectId);
        if (!project) {
          throw new ProjectNotFoundError();
        }

        const overlayPath = await store.ensureOverlayImage(
          req.params.projectId,
          slPage,
          approvedPage,
          overlayWorker
        );
        if (!overlayPath) {
          res.status(404).json({
            success: false,
            error: {
              code: 'OVERLAY_NOT_FOUND',
              message: 'Requested CAD diff overlay could not be generated for those sheets.',
              correlationId: req.correlationId,
            },
          });
          return;
        }

        sendPngFile(
          res,
          next,
          overlayPath,
          req.query.v ? 'private, max-age=600' : 'no-store'
        );
      } catch (err) {
        if (handleDwgWorkspaceError(err, req, res)) return;
        next(err);
      }
    },
  };
}
