import { NextFunction, Request, Response } from 'express';
import { logger } from '../../logging/logger.js';
import { ApiResponse } from '../../types/api.js';
import { RedlineHunterWorker } from '../../services/gads/redlineHunt.service.js';
import { SheetDiscoveryWorker } from '../../services/gads/sheetDiscovery.service.js';
import { SpecExtractionWorker } from '../../services/gads/specExtraction.service.js';
import { VisionReader } from '../../services/gads/visionReader.service.js';
import { GadWorkspaceStore, ProjectNotFoundError } from '../../services/gads/workspace.store.js';
import { handleKnownWorkspaceError, sendPngFile } from './errorMapper.js';

export function createExtractionRedlineHandlers(
  store: GadWorkspaceStore,
  specWorker: SpecExtractionWorker,
  huntWorker: RedlineHunterWorker,
  visionReader: VisionReader,
  discoveryWorker?: SheetDiscoveryWorker
) {
  return {
    getProgress: async (
      req: Request,
      res: Response,
      next: NextFunction
    ): Promise<void> => {
      try {
        const projectId = req.params.projectId;
        const workspace = await store.getProject(projectId);
        if (!workspace) {
          throw new ProjectNotFoundError();
        }
        const progress = store.progressTracker.getSnapshot(projectId);
        res.status(200).json({
          success: true,
          data: { progress },
        });
      } catch (err) {
        if (handleKnownWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    streamProgress: async (
      req: Request,
      res: Response,
      next: NextFunction
    ): Promise<void> => {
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

        // Emit immediate snapshot
        sendEvent(store.progressTracker.getSnapshot(projectId));
        if (closed || res.writableEnded || res.destroyed) {
          cleanup();
          return;
        }

        unsubscribe = store.progressTracker.subscribe(projectId, sendEvent);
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
        if (handleKnownWorkspaceError(err, req, res)) return;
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
        if (!discoveryWorker) {
          throw new Error('Sheet discovery worker is not configured.');
        }
        const { project, mapping } = await store.runDiscoverAndPropose(
          req.params.projectId,
          discoveryWorker
        );
        logger.info('Completed combined discovery and mapping proposal', {
          event: 'gad.workspace.discover_and_propose',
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
        if (handleKnownWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    analyzeProject: async (
      req: Request,
      res: Response,
      next: NextFunction
    ): Promise<void> => {
      const startedAt = Date.now();
      try {
        const { project, extraction, results } = await store.runExtractAndCompare(
          req.params.projectId,
          specWorker
        );
        logger.info('Completed unified GAD extraction & MS2 comparison', {
          event: 'gad.workspace.analyzed',
          correlationId: req.correlationId,
          projectId: project.projectId,
          slPagesExtracted: extraction.summary.slPagesExtracted,
          approvedPagesExtracted: extraction.summary.approvedPagesExtracted,
          ms2Verdict: results.ms2Verdict,
          durationMs: Date.now() - startedAt,
        });
        res.status(200).json({
          success: true,
          data: { project, extraction, results },
        });
      } catch (err) {
        if (handleKnownWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    extractSpecs: async (
      req: Request,
      res: Response,
      next: NextFunction
    ): Promise<void> => {
      const startedAt = Date.now();
      try {
        const { project, extraction } = await store.runSpecExtraction(
          req.params.projectId,
          specWorker
        );

        const dimOcrFallbackPages = [
          ...extraction.slPages,
          ...extraction.approvedPages,
        ].filter((p) => p.dimOcrFallbackUsed).length;

        logger.info('Completed structured CAD spec & floor-chart extraction', {
          event: 'gad.workspace.specs_extracted',
          correlationId: req.correlationId,
          projectId: project.projectId,
          slPagesExtracted: extraction.summary.slPagesExtracted,
          approvedPagesExtracted: extraction.summary.approvedPagesExtracted,
          specParamCount: extraction.summary.specParamCount,
          dimensionCalloutCount: extraction.summary.dimensionCalloutCount,
          floorChartCount: extraction.summary.floorChartCount,
          digitalAnnotationCount: extraction.summary.digitalAnnotationCount,
          dimOcrFallbackPages,
          durationMs: Date.now() - startedAt,
        });

        res.status(200).json({
          success: true,
          data: { project, extraction },
        });
      } catch (err) {
        if (handleKnownWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    getExtraction: async (
      req: Request,
      res: Response,
      next: NextFunction
    ): Promise<void> => {
      try {
        const extraction = await store.getProjectExtraction(req.params.projectId);
        if (!extraction) {
          const payload: ApiResponse = {
            success: false,
            error: {
              code: 'EXTRACTION_NOT_FOUND',
              message: 'Structured spec & floor-chart extraction has not been run yet.',
            },
          };
          res.status(404).json(payload);
          return;
        }

        res.status(200).json({
          success: true,
          data: { extraction },
        });
      } catch (err) {
        if (handleKnownWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    huntRedlines: async (
      req: Request,
      res: Response,
      next: NextFunction
    ): Promise<void> => {
      const startedAt = Date.now();
      try {
        const { project, redlines } = await store.runRedlineHunt(
          req.params.projectId,
          huntWorker,
          visionReader
        );

        logger.info('Completed scanned red-pen markup & cross-out hunt', {
          event: 'gad.workspace.redlines_hunted',
          correlationId: req.correlationId,
          projectId: project.projectId,
          visionReaderMode: redlines.summary.visionReaderMode,
          pagesScanned: redlines.summary.pagesScanned,
          totalCandidates: redlines.summary.totalCandidates,
          colorInkCount: redlines.summary.colorInkCount,
          crossOutDiffCount: redlines.summary.crossOutDiffCount,
          noiseFilteredCount: redlines.summary.noiseFilteredCount,
          requiresReviewCount: redlines.summary.requiresReviewCount,
          durationMs: Date.now() - startedAt,
        });

        res.status(200).json({
          success: true,
          data: { project, redlines },
        });
      } catch (err) {
        if (handleKnownWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    getRedlines: async (
      req: Request,
      res: Response,
      next: NextFunction
    ): Promise<void> => {
      try {
        const redlines = await store.getProjectRedlines(req.params.projectId);
        if (!redlines) {
          const payload: ApiResponse = {
            success: false,
            error: {
              code: 'REDLINES_NOT_FOUND',
              message: 'Red-pen markup hunt has not been run yet for this project.',
            },
          };
          res.status(404).json(payload);
          return;
        }

        res.status(200).json({
          success: true,
          data: { redlines },
        });
      } catch (err) {
        if (handleKnownWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    getRedlineCrop: async (
      req: Request,
      res: Response,
      next: NextFunction
    ): Promise<void> => {
      try {
        const cropPath = await store.resolveCropPath(
          req.params.projectId,
          req.params.filename
        );
        if (!cropPath) {
          res.status(404).json({
            success: false,
            error: {
              code: 'CROP_NOT_FOUND',
              message: 'Requested redline crop image does not exist.',
            },
          });
          return;
        }

        sendPngFile(res, next, cropPath, 'no-store');
      } catch (err) {
        if (handleKnownWorkspaceError(err, req, res)) return;
        next(err);
      }
    },
  };
}
