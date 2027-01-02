import fs from 'node:fs/promises';
import { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { logger } from '../logging/logger.js';
import type { UnifiedSlotKey } from '../types/project.js';
import type {
  DwgDiscoveryWorker,
  DwgExtractionWorker,
  DwgIngestWorker,
  DwgOverlayWorker,
  DwgRenderWorker,
} from '../services/dwg/dwgWorkers.service.js';
import {
  buildGadChecklistCsv,
  buildGadChecklistWorkbookBuffer,
} from '../services/gads/checklistExport.service.js';
import type { PageTriageWorker } from '../services/gads/pageTriage.service.js';
import { PythonWorkerError, sanitizeWorkerText } from '../services/gads/pythonWorker.js';
import type { SheetDiscoveryWorker } from '../services/gads/sheetDiscovery.service.js';
import type { SpecExtractionWorker } from '../services/gads/specExtraction.service.js';
import { ProjectNotFoundError } from '../services/gads/workspace/errors.js';
import type { PdfBundleIngestWorker } from '../services/projects/pdfBundleIngest.service.js';
import {
  adaptUnifiedWorkspaceForExport,
  UnifiedProjectStore,
} from '../services/projects/unifiedProject.store.js';
import { handleKnownWorkspaceError, sendPngFile } from './gads/errorMapper.js';
import {
  ConfirmRosterSchema,
  CreateProjectSchema,
  DeclaredRosterSchema,
  SaveMappingSchema,
  SignOffSchema,
  VerifyTableRowSchema,
} from './gads/schemas.js';

const UnifiedPageOverrideSchema = z
  .object({
    slot: z.enum(['sl', 'approved']),
    pageNumber: z.number().int().min(1).max(5000),
    manualOverride: z.enum(['INCLUDE', 'SKIP']).nullable().optional(),
    rotationDeg: z
      .union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)])
      .optional(),
  })
  .refine(
    (d) => d.manualOverride !== undefined || d.rotationDeg !== undefined,
    { message: 'Provide manualOverride and/or rotationDeg.' }
  );

const STRICT_INT_RE = /^\d+$/;
const MAX_SSE_SUBSCRIBERS_PER_PROJECT = 20;
const sseSubscriberCounts = new Map<string, number>();

function resolveMaxTotalUploadBytes(): number {
  const raw = process.env.GAD_MAX_TOTAL_UPLOAD_BYTES;
  const parsed = raw ? Number.parseInt(raw, 10) : NaN;
  if (Number.isFinite(parsed) && parsed > 0) return parsed;
  return 2 * 1024 * 1024 * 1024; // 2 GB cumulative upload cap
}

function parseBoundedPageInt(raw: unknown): number | null {
  if (raw === undefined || raw === null) return null;
  const str = String(raw).trim();
  if (!STRICT_INT_RE.test(str)) return null;
  const num = Number(str);
  if (!Number.isInteger(num) || num < 1 || num > 5000) return null;
  return num;
}

function parseRelativePathsBody(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((v) =>
      typeof v === 'string' ? v.replace(/\\/g, '/').replace(/^\/+/, '') : ''
    );
  } catch {
    return [];
  }
}

function parseRequestedFormat(raw: unknown): 'CAD' | 'PDF' | 'AUTO' {
  const val = String(raw ?? 'AUTO').trim().toUpperCase();
  if (val === 'CAD' || val === 'PDF') return val;
  return 'AUTO';
}

async function cleanupMulterFiles(files: Express.Multer.File[]): Promise<void> {
  await Promise.all(
    files.map((file) =>
      file.path ? fs.rm(file.path, { force: true }).catch(() => undefined) : Promise.resolve()
    )
  );
}

function handleProjectError(err: unknown, req: Request, res: Response): boolean {
  if (handleKnownWorkspaceError(err, req, res)) return true;
  if (err instanceof PythonWorkerError) {
    logger.warn('Unified project Python worker error', {
      event: 'project.workspace.worker_error',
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

export interface ProjectsControllerDeps {
  store: UnifiedProjectStore;
  dwgIngestWorker: DwgIngestWorker;
  dwgDiscoveryWorker: DwgDiscoveryWorker;
  dwgExtractionWorker: DwgExtractionWorker;
  dwgOverlayWorker: DwgOverlayWorker;
  dwgRenderWorker: DwgRenderWorker;
  pdfBundleIngestWorker: PdfBundleIngestWorker;
  pageTriageWorker: PageTriageWorker;
  pdfDiscoveryWorker: SheetDiscoveryWorker;
  pdfSpecWorker: SpecExtractionWorker;
}

export function createProjectsController(deps: ProjectsControllerDeps) {
  const { store } = deps;

  return {
    listProjects: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const projects = await store.listProjects();
        res.status(200).json({ success: true, data: { projects } });
      } catch (err) {
        if (handleProjectError(err, req, res)) return;
        next(err);
      }
    },

    createProject: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const parsed = CreateProjectSchema.safeParse(req.body);
        if (!parsed.success) {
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
        logger.info('Created unified project workspace', {
          event: 'project.workspace.created',
          correlationId: req.correlationId,
          projectId: project.projectId,
        });
        res.status(201).json({ success: true, data: { project } });
      } catch (err) {
        if (handleProjectError(err, req, res)) return;
        next(err);
      }
    },

    getProject: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const project = await store.getProject(req.params.projectId);
        if (!project) throw new ProjectNotFoundError();
        res.status(200).json({ success: true, data: { project } });
      } catch (err) {
        if (handleProjectError(err, req, res)) return;
        next(err);
      }
    },

    deleteProject: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const deleted = await store.deleteProject(req.params.projectId);
        if (!deleted) throw new ProjectNotFoundError();
        res.status(200).json({ success: true, data: { deleted: true } });
      } catch (err) {
        if (handleProjectError(err, req, res)) return;
        next(err);
      }
    },

    getDashboard: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const dashboard = await store.getProjectDashboard(req.params.projectId);
        if (!dashboard) throw new ProjectNotFoundError();
        res.status(200).json({ success: true, data: dashboard });
      } catch (err) {
        if (handleProjectError(err, req, res)) return;
        next(err);
      }
    },

    getElevatorSpecs: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const specs = await store.getElevatorSpecs(req.params.projectId, req.params.elevatorId);
        res.status(200).json({ success: true, data: specs });
      } catch (err) {
        if (handleProjectError(err, req, res)) return;
        next(err);
      }
    },

    uploadGadFiles: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      const filesMap = (req.files ?? {}) as Record<string, Express.Multer.File[]>;
      const slRaw = filesMap.slFiles ?? [];
      const appRaw = filesMap.approvedFiles ?? [];
      const allTempFiles = [...slRaw, ...appRaw];

      try {
        const totalUploadBytes = allTempFiles.reduce((sum, f) => sum + Math.max(0, f.size || 0), 0);
        const maxTotalBytes = resolveMaxTotalUploadBytes();
        if (totalUploadBytes > maxTotalBytes) {
          res.status(413).json({
            success: false,
            error: {
              code: 'UPLOAD_TOO_LARGE',
              message: `Combined upload size exceeds the maximum allowed limit (${Math.round(maxTotalBytes / (1024 * 1024))} MB).`,
              correlationId: req.correlationId,
            },
          });
          return;
        }

        const slRel = parseRelativePathsBody(req.body?.slRelativePaths);
        const appRel = parseRelativePathsBody(req.body?.approvedRelativePaths);
        const slFormat = parseRequestedFormat(req.body?.slFormat);
        const appFormat = parseRequestedFormat(req.body?.approvedFormat);

        const project = await store.uploadSlotFiles(
          req.params.projectId,
          {
            ...(slRaw.length > 0
              ? {
                  sl: {
                    files: slRaw.map((f, i) => ({
                      tempPath: f.path,
                      originalName: f.originalname,
                      relativePath: slRel[i] || f.originalname,
                    })),
                    requestedFormat: slFormat,
                  },
                }
              : {}),
            ...(appRaw.length > 0
              ? {
                  approved: {
                    files: appRaw.map((f, i) => ({
                      tempPath: f.path,
                      originalName: f.originalname,
                      relativePath: appRel[i] || f.originalname,
                    })),
                    requestedFormat: appFormat,
                  },
                }
              : {}),
          },
          {
            dwgIngestWorker: deps.dwgIngestWorker,
            pdfBundleIngestWorker: deps.pdfBundleIngestWorker,
            pageTriageWorker: deps.pageTriageWorker,
          },
          { totalUploadBytes }
        );

        res.status(200).json({ success: true, data: { project } });
      } catch (err) {
        if (handleProjectError(err, req, res)) return;
        next(err);
      } finally {
        await cleanupMulterFiles(allTempFiles);
      }
    },

    updatePageOverride: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const parsed = UnifiedPageOverrideSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            success: false,
            error: {
              code: 'INVALID_OVERRIDE_INPUT',
              message: parsed.error.issues[0]?.message ?? 'Invalid override input.',
              correlationId: req.correlationId,
            },
          });
          return;
        }
        const project = await store.updatePageOverride(
          req.params.projectId,
          parsed.data,
          deps.pageTriageWorker
        );
        res.status(200).json({ success: true, data: { project } });
      } catch (err) {
        if (handleProjectError(err, req, res)) return;
        next(err);
      }
    },

    updateDeclaredRoster: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const parsed = DeclaredRosterSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            success: false,
            error: {
              code: 'INVALID_ROSTER_INPUT',
              message: parsed.error.issues[0]?.message ?? 'Invalid declared roster.',
              correlationId: req.correlationId,
            },
          });
          return;
        }
        const project = await store.updateDeclaredRoster(req.params.projectId, parsed.data);
        res.status(200).json({ success: true, data: { project } });
      } catch (err) {
        if (handleProjectError(err, req, res)) return;
        next(err);
      }
    },

    scanGSheets: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const project = await store.scanGSheetsForRoster(req.params.projectId, {
          pdfDiscoveryWorker: deps.pdfDiscoveryWorker,
          dwgDiscoveryWorker: deps.dwgDiscoveryWorker,
        });
        res.status(200).json({ success: true, data: { project } });
      } catch (err) {
        if (handleProjectError(err, req, res)) return;
        next(err);
      }
    },

    confirmRoster: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const parsed = ConfirmRosterSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            success: false,
            error: {
              code: 'INVALID_ROSTER_DECISIONS',
              message: parsed.error.issues[0]?.message ?? 'Invalid roster confirmation.',
              correlationId: req.correlationId,
            },
          });
          return;
        }
        const project = await store.confirmRoster(req.params.projectId, parsed.data.decisions);
        res.status(200).json({ success: true, data: { project } });
      } catch (err) {
        if (handleProjectError(err, req, res)) return;
        next(err);
      }
    },

    getProgress: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const progress = store.getProgress(req.params.projectId);
        res.status(200).json({ success: true, data: { progress } });
      } catch (err) {
        if (handleProjectError(err, req, res)) return;
        next(err);
      }
    },

    streamProgress: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      let cleanupRef: (() => void) | null = null;
      try {
        const projectId = req.params.projectId;
        const exists = await store.getProject(projectId);
        if (!exists) {
          res.status(404).json({
            success: false,
            error: {
              code: 'PROJECT_NOT_FOUND',
              message: `Project "${projectId}" was not found.`,
              correlationId: req.correlationId,
            },
          });
          return;
        }

        const currentCount = sseSubscriberCounts.get(projectId) ?? 0;
        if (currentCount >= MAX_SSE_SUBSCRIBERS_PER_PROJECT) {
          res.status(429).json({
            success: false,
            error: {
              code: 'TOO_MANY_STREAMS',
              message: 'Too many active progress streams for this project.',
              correlationId: req.correlationId,
            },
          });
          return;
        }

        const initial = store.getProgress(projectId);
        sseSubscriberCounts.set(projectId, currentCount + 1);

        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders?.();

        let closed = false;
        let unsubscribe = () => {};
        let heartbeat: ReturnType<typeof setInterval> | null = null;

        const cleanup = () => {
          if (closed) return;
          closed = true;
          if (heartbeat) {
            clearInterval(heartbeat);
            heartbeat = null;
          }
          unsubscribe();
          const count = sseSubscriberCounts.get(projectId) ?? 1;
          if (count <= 1) sseSubscriberCounts.delete(projectId);
          else sseSubscriberCounts.set(projectId, count - 1);
          if (!res.writableEnded) {
            try {
              res.end();
            } catch {
              // ignore closed socket error
            }
          }
        };
        cleanupRef = cleanup;

        const safeWrite = (chunk: string) => {
          if (closed || res.writableEnded || res.destroyed) {
            cleanup();
            return;
          }
          try {
            res.write(chunk);
          } catch {
            cleanup();
          }
        };

        req.on('close', cleanup);
        req.on('error', cleanup);
        res.on('close', cleanup);
        res.on('error', cleanup);

        safeWrite(`data: ${JSON.stringify(initial)}\n\n`);
        unsubscribe = store.subscribeProgress(projectId, (evt) => {
          safeWrite(`data: ${JSON.stringify(evt)}\n\n`);
        });
        heartbeat = setInterval(() => {
          safeWrite(': ping\n\n');
        }, 15_000);
        heartbeat.unref?.();
      } catch (err) {
        if (cleanupRef) cleanupRef();
        if (res.headersSent) return;
        if (handleProjectError(err, req, res)) return;
        next(err);
      }
    },

    discoverAndPropose: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const { workspace, mapping } = await store.discoverAndProposeMapping(
          req.params.projectId,
          {
            pdfDiscoveryWorker: deps.pdfDiscoveryWorker,
            dwgDiscoveryWorker: deps.dwgDiscoveryWorker,
          }
        );
        res.status(200).json({ success: true, data: { project: workspace, mapping } });
      } catch (err) {
        if (handleProjectError(err, req, res)) return;
        next(err);
      }
    },

    getMapping: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const project = await store.getProject(req.params.projectId);
        if (!project) throw new ProjectNotFoundError();
        const mapping = await store.getMapping(req.params.projectId);
        res.status(200).json({ success: true, data: { mapping } });
      } catch (err) {
        if (handleProjectError(err, req, res)) return;
        next(err);
      }
    },

    saveMapping: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const parsed = SaveMappingSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            success: false,
            error: {
              code: 'INVALID_MAPPING_INPUT',
              message: parsed.error.issues[0]?.message ?? 'Invalid mapping payload.',
              correlationId: req.correlationId,
            },
          });
          return;
        }
        const { workspace, mapping } = await store.saveMapping(req.params.projectId, parsed.data);
        res.status(200).json({ success: true, data: { project: workspace, mapping } });
      } catch (err) {
        if (handleProjectError(err, req, res)) return;
        next(err);
      }
    },

    analyzeProject: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const { workspace, extraction, results } = await store.analyzeProject(
          req.params.projectId,
          {
            pdfSpecWorker: deps.pdfSpecWorker,
            dwgExtractionWorker: deps.dwgExtractionWorker,
          }
        );
        res.status(200).json({
          success: true,
          data: { project: workspace, extraction, results },
        });
      } catch (err) {
        if (handleProjectError(err, req, res)) return;
        next(err);
      }
    },

    getExtraction: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const project = await store.getProject(req.params.projectId);
        if (!project) throw new ProjectNotFoundError();
        const extraction = await store.getExtraction(req.params.projectId);
        res.status(200).json({ success: true, data: { extraction } });
      } catch (err) {
        if (handleProjectError(err, req, res)) return;
        next(err);
      }
    },

    getResults: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const project = await store.getProject(req.params.projectId);
        if (!project) throw new ProjectNotFoundError();
        const results = await store.getResults(req.params.projectId);
        res.status(200).json({ success: true, data: { results } });
      } catch (err) {
        if (handleProjectError(err, req, res)) return;
        next(err);
      }
    },

    signOffFinding: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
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
        const { workspace, results } = await store.updateFindingSignOff(
          req.params.projectId,
          req.params.findingId,
          parsed.data
        );
        res.status(200).json({ success: true, data: { project: workspace, results } });
      } catch (err) {
        if (handleProjectError(err, req, res)) return;
        next(err);
      }
    },

    verifyTableRow: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const parsed = VerifyTableRowSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            success: false,
            error: {
              code: 'INVALID_VERIFY_ROW_INPUT',
              message: parsed.error.issues[0]?.message ?? 'Invalid row verification payload.',
              correlationId: req.correlationId,
            },
          });
          return;
        }
        const { workspace, results } = await store.verifyTableRow(
          req.params.projectId,
          req.params.rowId,
          parsed.data
        );
        res.status(200).json({ success: true, data: { project: workspace, results } });
      } catch (err) {
        if (handleProjectError(err, req, res)) return;
        next(err);
      }
    },

    exportChecklist: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const project = await store.getProject(req.params.projectId);
        if (!project) throw new ProjectNotFoundError();
        const [results, mapping] = await Promise.all([
          store.getResults(req.params.projectId),
          store.getMapping(req.params.projectId),
        ]);
        if (!results) {
          res.status(400).json({
            success: false,
            error: {
              code: 'RESULTS_NOT_FOUND',
              message: 'Run comparison before exporting the MS2 checklist.',
              correlationId: req.correlationId,
            },
          });
          return;
        }
        const adapted = adaptUnifiedWorkspaceForExport(project);
        const safeSlug = project.projectId.replace(/[^a-zA-Z0-9_-]/g, '_');
        const format =
          req.query.format === undefined
            ? 'xlsx'
            : String(req.query.format).trim().toLowerCase();
        if (format !== 'xlsx' && format !== 'csv') {
          res.status(400).json({
            success: false,
            error: {
              code: 'INVALID_EXPORT_FORMAT',
              message: 'Query parameter format must be "xlsx" or "csv".',
              correlationId: req.correlationId,
            },
          });
          return;
        }

        if (format === 'csv') {
          const csv = buildGadChecklistCsv(adapted, results);
          res.setHeader('Content-Type', 'text/csv; charset=utf-8');
          res.setHeader(
            'Content-Disposition',
            `attachment; filename="KONE_MS2_Checklist_${safeSlug}.csv"`
          );
          res.status(200).send(csv);
          return;
        }

        const buf = await buildGadChecklistWorkbookBuffer(
          adapted,
          results,
          project.files.sl?.format === 'CAD' || project.files.approved?.format === 'CAD'
            ? results.cadSignals
            : undefined
        );
        res.setHeader(
          'Content-Type',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        );
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="KONE_MS2_Checklist_${safeSlug}.xlsx"`
        );
        res.status(200).send(buf);
      } catch (err) {
        if (handleProjectError(err, req, res)) return;
        next(err);
      }
    },

    getPageThumbnail: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const slotKey = req.params.slotKey as UnifiedSlotKey;
        if (slotKey !== 'sl' && slotKey !== 'approved') {
          res.status(400).json({
            success: false,
            error: {
              code: 'INVALID_SLOT_KEY',
              message: 'Slot key must be "sl" or "approved".',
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
        const rawVariant =
          req.query.variant === undefined
            ? 'normalized'
            : String(req.query.variant).trim().toLowerCase();
        if (rawVariant !== 'raw' && rawVariant !== 'normalized' && rawVariant !== 'hires') {
          res.status(400).json({
            success: false,
            error: {
              code: 'INVALID_THUMBNAIL_VARIANT',
              message: 'Query parameter variant must be "raw", "normalized", or "hires".',
              correlationId: req.correlationId,
            },
          });
          return;
        }
        const variant: 'raw' | 'normalized' | 'hires' = rawVariant;

        const pngPath = await store.ensurePageThumbnail(
          req.params.projectId,
          slotKey,
          pageNumber,
          variant,
          {
            pageTriageWorker: deps.pageTriageWorker,
            dwgRenderWorker: deps.dwgRenderWorker,
          }
        );
        if (!pngPath) {
          res.status(404).json({
            success: false,
            error: {
              code: 'THUMBNAIL_NOT_FOUND',
              message: 'Requested drawing preview image was not found.',
              correlationId: req.correlationId,
            },
          });
          return;
        }
        const cacheControl = req.query.v ? 'private, max-age=300' : 'no-store';
        sendPngFile(res, next, pngPath, cacheControl);
      } catch (err) {
        if (handleProjectError(err, req, res)) return;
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
              code: 'INVALID_PAGE_NUMBER',
              message: 'Query parameters slPage and approvedPage must be integers between 1 and 5000.',
              correlationId: req.correlationId,
            },
          });
          return;
        }
        const pngPath = await store.ensureOverlayImage(
          req.params.projectId,
          slPage,
          approvedPage,
          deps.dwgOverlayWorker
        );
        if (!pngPath) {
          res.status(404).json({
            success: false,
            error: {
              code: 'OVERLAY_NOT_FOUND',
              message: 'Could not generate CAD overlay for the requested sheet pair.',
              correlationId: req.correlationId,
            },
          });
          return;
        }
        const cacheControl = req.query.v ? 'private, max-age=300' : 'no-store';
        sendPngFile(res, next, pngPath, cacheControl);
      } catch (err) {
        if (handleProjectError(err, req, res)) return;
        next(err);
      }
    },
  };
}
