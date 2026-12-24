import { NextFunction, Request, Response } from 'express';
import { logger } from '../../logging/logger.js';
import { ApiResponse } from '../../types/api.js';
import { SheetDiscoveryWorker } from '../../services/gads/sheetDiscovery.service.js';
import { GadWorkspaceStore } from '../../services/gads/workspace.store.js';
import { handleKnownWorkspaceError } from './errorMapper.js';
import { SaveMappingSchema } from './schemas.js';

export function createDiscoveryMappingHandlers(
  store: GadWorkspaceStore,
  discoveryWorker: SheetDiscoveryWorker
) {
  return {
    discoverSheets: async (
      req: Request,
      res: Response,
      next: NextFunction
    ): Promise<void> => {
      const startedAt = Date.now();
      try {
        const project = await store.runSheetDiscovery(req.params.projectId, discoveryWorker);
        logger.info('Completed GAD sheet classification and elevator discovery', {
          event: 'gad.workspace.sheets_discovered',
          correlationId: req.correlationId,
          projectId: project.projectId,
          slSheetCount: project.files.slPdf?.discovery?.length ?? 0,
          approvedSheetCount: project.files.approvedPdf?.discovery?.length ?? 0,
          mergedElevatorCount: project.discoverySummary?.mergedElevators.length ?? 0,
          similarToRuleCount: project.discoverySummary?.similarToRuleCount ?? 0,
          unknownSheetCount: project.discoverySummary?.unknownSheetCount ?? 0,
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

    proposeMapping: async (
      req: Request,
      res: Response,
      next: NextFunction
    ): Promise<void> => {
      const startedAt = Date.now();
      try {
        const { project, mapping } = await store.proposeProjectMappingFile(
          req.params.projectId
        );
        logger.info('Proposed dynamic GAD elevator and sheet mapping', {
          event: 'gad.workspace.mapping_proposed',
          correlationId: req.correlationId,
          projectId: project.projectId,
          pairedCount: project.mappingSummary?.pairedCount ?? 0,
          unmatchedSlCount: project.mappingSummary?.unmatchedSlCount ?? 0,
          unmatchedApprovedCount: project.mappingSummary?.unmatchedApprovedCount ?? 0,
          floorChartLinkCount: project.mappingSummary?.floorChartLinkCount ?? 0,
          similarToLinkCount: project.mappingSummary?.similarToLinkCount ?? 0,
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

    getMapping: async (
      req: Request,
      res: Response,
      next: NextFunction
    ): Promise<void> => {
      try {
        const mapping = await store.getProjectMapping(req.params.projectId);
        if (!mapping) {
          const payload: ApiResponse = {
            success: false,
            error: {
              code: 'MAPPING_NOT_FOUND',
              message: 'Mapping has not been generated yet for this project.',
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
        if (handleKnownWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    saveMapping: async (
      req: Request,
      res: Response,
      next: NextFunction
    ): Promise<void> => {
      const startedAt = Date.now();
      try {
        const parsed = SaveMappingSchema.safeParse(req.body);
        if (!parsed.success) {
          const issue = parsed.error.issues[0];
          const fieldPath = issue?.path?.length ? `${issue.path.join('.')}: ` : '';
          const payload: ApiResponse = {
            success: false,
            error: {
              code: 'INVALID_MAPPING_INPUT',
              message: issue ? `${fieldPath}${issue.message}` : 'Invalid mapping payload.',
            },
          };
          res.status(400).json(payload);
          return;
        }

        const { project, mapping } = await store.saveProjectMapping(
          req.params.projectId,
          parsed.data
        );

        logger.info(
          mapping.locked
            ? 'Locked GAD elevator and sheet mapping gate'
            : 'Saved draft GAD elevator and sheet mapping',
          {
            event: mapping.locked
              ? 'gad.workspace.mapping_locked'
              : 'gad.workspace.mapping_saved',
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
        if (handleKnownWorkspaceError(err, req, res)) return;
        next(err);
      }
    },
  };
}
