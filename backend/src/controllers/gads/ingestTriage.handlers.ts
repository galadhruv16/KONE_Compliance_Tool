import fs from 'node:fs/promises';
import { NextFunction, Request, Response } from 'express';
import { logger } from '../../logging/logger.js';
import { GadPdfSlot, GadPdfSlotKey } from '../../types/gad.js';
import { PageTriageWorker } from '../../services/gads/pageTriage.service.js';
import { PdfInventoryInspector } from '../../services/gads/pdfInventory.service.js';
import {
  GadWorkspaceStore,
  ProjectNotFoundError,
} from '../../services/gads/workspace.store.js';
import { handleKnownWorkspaceError, sendPngFile } from './errorMapper.js';
import { TriageOverrideSchema } from './schemas.js';

export function createIngestTriageHandlers(
  store: GadWorkspaceStore,
  inspector: PdfInventoryInspector,
  triageWorker: PageTriageWorker
) {
  return {
    uploadProjectFiles: async (
      req: Request,
      res: Response,
      next: NextFunction
    ): Promise<void> => {
      const startedAt = Date.now();
      const filesMap = req.files as
        | { [fieldname: string]: Express.Multer.File[] }
        | undefined;
      const slFile = filesMap?.['slPdf']?.[0];
      const approvedFile = filesMap?.['approvedPdf']?.[0];

      try {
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

        const presentEntries = slotEntries.filter(
          (entry): entry is { slot: GadPdfSlot; file: Express.Multer.File } => Boolean(entry.file)
        );
        const uploadingBoth = presentEntries.length === 2;

        for (let i = 0; i < presentEntries.length; i += 1) {
          const { slot, file } = presentEntries[i]!;
          const progressRange = uploadingBoth
            ? i === 0
              ? { startPct: 5, endPct: 48, manageStart: true, manageComplete: false }
              : { startPct: 50, endPct: 95, manageStart: false, manageComplete: true }
            : undefined;
          latestWorkspace = await store.saveSlotPdf(
            req.params.projectId,
            slot,
            {
              originalName: file.originalname,
              filePath: file.path,
              buffer: file.buffer,
              sizeBytes: file.size,
            },
            inspector,
            progressRange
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
      } finally {
        await Promise.all([
          slFile?.path ? fs.unlink(slFile.path).catch(() => undefined) : Promise.resolve(),
          approvedFile?.path
            ? fs.unlink(approvedFile.path).catch(() => undefined)
            : Promise.resolve(),
        ]);
      }
    },

    runTriage: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      const startedAt = Date.now();
      try {
        const project = await store.runPageTriage(req.params.projectId, triageWorker);
        logger.info('Completed GAD page orientation and admin-page triage', {
          event: 'gad.workspace.triage_completed',
          correlationId: req.correlationId,
          projectId: project.projectId,
          activeDrawingPages: project.triageSummary?.activeDrawingPages ?? 0,
          skippedAdminPages: project.triageSummary?.skippedAdminPages ?? 0,
          rotatedPagesAdjusted: project.triageSummary?.rotatedPagesAdjusted ?? 0,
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

    updateTriageOverride: async (
      req: Request,
      res: Response,
      next: NextFunction
    ): Promise<void> => {
      const startedAt = Date.now();
      try {
        const parsed = TriageOverrideSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            success: false,
            error: {
              code: 'INVALID_TRIAGE_OVERRIDE',
              message: parsed.error.issues[0]?.message || 'Invalid triage override input.',
            },
          });
          return;
        }

        const project = await store.updatePageTriageOverride(
          req.params.projectId,
          parsed.data,
          triageWorker
        );

        logger.info('Updated GAD page triage override', {
          event: 'gad.workspace.triage_overridden',
          correlationId: req.correlationId,
          projectId: project.projectId,
          slot: parsed.data.slot,
          pageNumber: parsed.data.pageNumber,
          manualOverride: parsed.data.manualOverride ?? null,
          rotationDeg: parsed.data.rotationDeg ?? null,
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

        const variantParam = req.query.variant;
        const variant = variantParam === undefined ? 'raw' : String(variantParam);
        if (variant !== 'raw' && variant !== 'normalized' && variant !== 'hires') {
          res.status(400).json({
            success: false,
            error: {
              code: 'INVALID_THUMB_VARIANT',
              message: 'Thumbnail variant must be "raw", "normalized", or "hires".',
            },
          });
          return;
        }

        const pageNumber = Number(req.params.pageNumber);
        const thumbPath =
          variant === 'hires'
            ? await store.ensureHiResPageImage(
                req.params.projectId,
                rawSlot as GadPdfSlotKey,
                pageNumber,
                triageWorker
              )
            : await store.resolveThumbnailPath(
                req.params.projectId,
                rawSlot as GadPdfSlotKey,
                pageNumber,
                variant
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

        sendPngFile(
          res,
          next,
          thumbPath,
          req.query.v ? 'private, max-age=600' : 'no-store'
        );
      } catch (err) {
        if (handleKnownWorkspaceError(err, req, res)) return;
        next(err);
      }
    },
  };
}
