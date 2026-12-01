import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { logger } from '../logging/logger.js';
import { ApiResponse } from '../types/api.js';
import { GadPdfSlot, GadPdfSlotKey } from '../types/gad.js';
import {
  PdfInventoryInspector,
  PdfValidationError,
} from '../services/gads/pdfInventory.service.js';
import {
  GadWorkspaceStore,
  InvalidWorkspaceIdError,
  ProjectNotFoundError,
} from '../services/gads/workspace.store.js';

const CreateProjectSchema = z.object({
  projectName: z
    .string()
    .trim()
    .min(2, 'Project name must be at least 2 characters.')
    .max(120, 'Project name must be at most 120 characters.'),
  towerOrScope: z
    .string()
    .trim()
    .max(120, 'Tower or scope must be at most 120 characters.')
    .optional()
    .default(''),
  referenceNo: z
    .string()
    .trim()
    .max(80, 'Reference number must be at most 80 characters.')
    .optional()
    .default(''),
});

function handleKnownWorkspaceError(
  err: unknown,
  req: Request,
  res: Response
): boolean {
  if (err instanceof InvalidWorkspaceIdError) {
    logger.warn('Rejected invalid GAD workspace identifier', {
      event: 'gad.workspace.invalid_id',
      correlationId: req.correlationId,
    });
    const payload: ApiResponse = {
      success: false,
      error: { code: err.code, message: err.message },
    };
    res.status(400).json(payload);
    return true;
  }

  if (err instanceof ProjectNotFoundError) {
    logger.warn('Target GAD project workspace not found', {
      event: 'gad.workspace.not_found',
      correlationId: req.correlationId,
      projectId: req.params.projectId,
    });
    const payload: ApiResponse = {
      success: false,
      error: { code: err.code, message: err.message },
    };
    res.status(404).json(payload);
    return true;
  }

  if (err instanceof PdfValidationError) {
    logger.warn('GAD PDF upload validation or inspection failed', {
      event: 'gad.workspace.pdf_validation_failed',
      correlationId: req.correlationId,
      projectId: req.params.projectId,
      code: err.code,
    });
    const payload: ApiResponse = {
      success: false,
      error: { code: err.code, message: err.message },
    };
    res.status(err.httpStatus).json(payload);
    return true;
  }

  return false;
}

export function createGadWorkspacesController(
  store: GadWorkspaceStore,
  inspector: PdfInventoryInspector
) {
  return {
    listProjects: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      const startedAt = Date.now();
      try {
        const projects = await store.listProjects();
        logger.info('Listed GAD project workspaces', {
          event: 'gad.workspace.list',
          correlationId: req.correlationId,
          projectCount: projects.length,
          durationMs: Date.now() - startedAt,
        });
        res.status(200).json({
          success: true,
          data: { projects },
        });
      } catch (err) {
        next(err);
      }
    },

    createProject: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      const startedAt = Date.now();
      try {
        const parsed = CreateProjectSchema.safeParse(req.body);
        if (!parsed.success) {
          logger.warn('GAD project workspace creation validation failed', {
            event: 'gad.workspace.validation_failed',
            correlationId: req.correlationId,
            issueCount: parsed.error.issues.length,
          });
          res.status(400).json({
            success: false,
            error: {
              code: 'INVALID_PROJECT_INPUT',
              message: parsed.error.issues[0]?.message || 'Invalid project input.',
            },
          });
          return;
        }

        const project = await store.createProject(parsed.data);
        logger.info('Created GAD project workspace', {
          event: 'gad.workspace.created',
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

        logger.info('Fetched GAD project workspace', {
          event: 'gad.workspace.fetched',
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
        if (handleKnownWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    uploadProjectFiles: async (
      req: Request,
      res: Response,
      next: NextFunction
    ): Promise<void> => {
      const startedAt = Date.now();
      try {
        const filesMap = req.files as
          | { [fieldname: string]: Express.Multer.File[] }
          | undefined;
        const slFile = filesMap?.['slPdf']?.[0];
        const approvedFile = filesMap?.['approvedPdf']?.[0];

        if (!slFile && !approvedFile) {
          res.status(400).json({
            success: false,
            error: {
              code: 'MISSING_PDF_FILES',
              message:
                'Provide at least one compiled PDF file (slPdf and/or approvedPdf).',
            },
          });
          return;
        }

        const uploadedSlots: GadPdfSlot[] = [];
        let latestWorkspace = await store.getProject(req.params.projectId);
        if (!latestWorkspace) {
          throw new ProjectNotFoundError();
        }

        const slotEntries: Array<{ slot: GadPdfSlot; file?: Express.Multer.File }> = [
          { slot: 'slPdf', file: slFile },
          { slot: 'approvedPdf', file: approvedFile },
        ];

        for (const { slot, file } of slotEntries) {
          if (!file) continue;
          latestWorkspace = await store.saveSlotPdf(
            req.params.projectId,
            slot,
            {
              originalName: file.originalname,
              buffer: file.buffer,
            },
            inspector
          );
          uploadedSlots.push(slot);
        }

        logger.info('Uploaded and inventoried GAD PDFs', {
          event: 'gad.workspace.files_uploaded',
          correlationId: req.correlationId,
          projectId: latestWorkspace.projectId,
          uploadedSlots,
          slPageCount: latestWorkspace.files.slPdf?.pageCount ?? null,
          approvedPageCount: latestWorkspace.files.approvedPdf?.pageCount ?? null,
          stage: latestWorkspace.stage,
          durationMs: Date.now() - startedAt,
        });

        res.status(200).json({
          success: true,
          data: {
            project: latestWorkspace,
            uploadedSlots,
          },
        });
      } catch (err) {
        if (handleKnownWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    getPageThumbnail: async (
      req: Request,
      res: Response,
      next: NextFunction
    ): Promise<void> => {
      try {
        const rawSlot = req.params.slotKey;
        if (rawSlot !== 'sl' && rawSlot !== 'approved') {
          res.status(400).json({
            success: false,
            error: {
              code: 'INVALID_PDF_SLOT',
              message: 'Slot must be "sl" or "approved".',
            },
          });
          return;
        }

        const pageNumber = Number(req.params.pageNumber);
        const thumbPath = await store.resolveThumbnailPath(
          req.params.projectId,
          rawSlot as GadPdfSlotKey,
          pageNumber
        );
        if (!thumbPath) {
          res.status(404).json({
            success: false,
            error: {
              code: 'THUMBNAIL_NOT_FOUND',
              message: 'Requested page thumbnail does not exist.',
            },
          });
          return;
        }

        res.setHeader('Content-Type', 'image/png');
        res.setHeader('Cache-Control', 'no-store');
        res.sendFile(thumbPath);
      } catch (err) {
        if (handleKnownWorkspaceError(err, req, res)) return;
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

        logger.info('Deleted GAD project workspace', {
          event: 'gad.workspace.deleted',
          correlationId: req.correlationId,
          projectId: req.params.projectId,
          durationMs: Date.now() - startedAt,
        });
        res.status(200).json({
          success: true,
          data: { deleted: true, projectId: req.params.projectId },
        });
      } catch (err) {
        if (handleKnownWorkspaceError(err, req, res)) return;
        next(err);
      }
    },
  };
}
