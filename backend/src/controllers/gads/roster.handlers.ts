import { NextFunction, Request, Response } from 'express';
import { logger } from '../../logging/logger.js';
import { ApiResponse } from '../../types/api.js';
import { PageTriageWorker } from '../../services/gads/pageTriage.service.js';
import { SheetDiscoveryWorker } from '../../services/gads/sheetDiscovery.service.js';
import { GadWorkspaceStore } from '../../services/gads/workspace.store.js';
import { handleKnownWorkspaceError } from './errorMapper.js';
import { ConfirmRosterSchema, DeclaredRosterSchema } from './schemas.js';

export function createRosterHandlers(
  store: GadWorkspaceStore,
  discoveryWorker: SheetDiscoveryWorker,
  triageWorker: PageTriageWorker
) {
  return {
    updateDeclaredRoster: async (
      req: Request,
      res: Response,
      next: NextFunction
    ): Promise<void> => {
      const startedAt = Date.now();
      try {
        const parsed = DeclaredRosterSchema.safeParse(req.body);
        if (!parsed.success) {
          const payload: ApiResponse = {
            success: false,
            error: {
              code: 'INVALID_ROSTER_INPUT',
              message: parsed.error.issues[0]?.message ?? 'Invalid declared elevator roster.',
              correlationId: req.correlationId,
            },
          };
          res.status(400).json(payload);
          return;
        }

        const project = await store.updateDeclaredRoster(req.params.projectId, parsed.data);
        logger.info('Updated declared GAD elevator roster', {
          event: 'gad.workspace.roster_updated',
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
        if (handleKnownWorkspaceError(err, req, res)) return;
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
        const project = await store.scanGSheetsForRoster(
          req.params.projectId,
          discoveryWorker,
          triageWorker
        );
        logger.info('Completed G-Sheet-only elevator pre-scan', {
          event: 'gad.workspace.gsheets_scanned',
          correlationId: req.correlationId,
          projectId: project.projectId,
          expectedCount: project.rosterVerification?.expectedCount ?? 0,
          detectedUniqueCount: project.rosterVerification?.detectedUniqueCount ?? 0,
          hasConflicts: project.rosterVerification?.hasConflicts ?? false,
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

    confirmRoster: async (
      req: Request,
      res: Response,
      next: NextFunction
    ): Promise<void> => {
      const startedAt = Date.now();
      try {
        const parsed = ConfirmRosterSchema.safeParse(req.body);
        if (!parsed.success) {
          const payload: ApiResponse = {
            success: false,
            error: {
              code: 'INVALID_ROSTER_DECISION',
              message: parsed.error.issues[0]?.message ?? 'Invalid roster confirmation decisions.',
              correlationId: req.correlationId,
            },
          };
          res.status(400).json(payload);
          return;
        }

        const project = await store.confirmRoster(req.params.projectId, parsed.data.decisions);
        logger.info('Confirmed canonical GAD elevator roster', {
          event: 'gad.workspace.roster_confirmed',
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
        if (handleKnownWorkspaceError(err, req, res)) return;
        next(err);
      }
    },
  };
}
