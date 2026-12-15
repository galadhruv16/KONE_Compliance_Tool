import { NextFunction, Request, Response } from 'express';
import { logger } from '../../logging/logger.js';
import { ApiResponse } from '../../types/api.js';
import {
  buildGadChecklistCsv,
  buildGadChecklistWorkbookBuffer,
} from '../../services/gads/checklistExport.service.js';
import { buildProjectActionSummary } from '../../services/gads/comparison/actionSummaryBuilder.js';
import {
  GadWorkspaceStore,
  ProjectNotFoundError,
} from '../../services/gads/workspace.store.js';
import { handleKnownWorkspaceError } from './errorMapper.js';
import { SignOffSchema, VerifyTableRowSchema } from './schemas.js';

export function createComparisonExportHandlers(store: GadWorkspaceStore) {
  return {
    compareProject: async (
      req: Request,
      res: Response,
      next: NextFunction
    ): Promise<void> => {
      const startedAt = Date.now();
      try {
        const { project, results } = await store.runProjectComparison(
          req.params.projectId
        );

        logger.info('Completed deterministic GAD fleet diff and MS2 gate evaluation', {
          event: 'gad.workspace.compared',
          correlationId: req.correlationId,
          projectId: project.projectId,
          ms2Verdict: results.ms2Verdict,
          supplyLineImpact: results.findingCounts.supplyLineImpact,
          localConstructionOnly: results.findingCounts.localConstructionOnly,
          requiresReview: results.findingCounts.requiresReview,
          totalFindings: results.findings.length,
          durationMs: Date.now() - startedAt,
        });

        res.status(200).json({
          success: true,
          data: { project, results },
        });
      } catch (err) {
        if (handleKnownWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    getResults: async (
      req: Request,
      res: Response,
      next: NextFunction
    ): Promise<void> => {
      try {
        const results = await store.getProjectResults(req.params.projectId);
        if (!results) {
          const payload: ApiResponse = {
            success: false,
            error: {
              code: 'RESULTS_NOT_FOUND',
              message: 'Comparison has not been executed yet for this project.',
            },
          };
          res.status(404).json(payload);
          return;
        }

        const hydratedResults = results.actionSummary
          ? results
          : {
              ...results,
              actionSummary: buildProjectActionSummary(results),
            };

        res.status(200).json({
          success: true,
          data: { results: hydratedResults },
        });
      } catch (err) {
        if (handleKnownWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    signOffFinding: async (
      req: Request,
      res: Response,
      next: NextFunction
    ): Promise<void> => {
      const startedAt = Date.now();
      try {
        const parsed = SignOffSchema.safeParse(req.body);
        if (!parsed.success) {
          const payload: ApiResponse = {
            success: false,
            error: {
              code: 'INVALID_SIGNOFF_INPUT',
              message: parsed.error.issues[0]?.message ?? 'Invalid sign-off payload.',
            },
          };
          res.status(400).json(payload);
          return;
        }

        const { project, results } = await store.updateFindingSignOff(
          req.params.projectId,
          req.params.findingId,
          parsed.data
        );

        logger.info('Updated engineer sign-off for GAD comparison finding', {
          event: 'gad.workspace.finding_signed_off',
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
        if (handleKnownWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    verifyTableRow: async (
      req: Request,
      res: Response,
      next: NextFunction
    ): Promise<void> => {
      const startedAt = Date.now();
      try {
        const parsed = VerifyTableRowSchema.safeParse(req.body);
        if (!parsed.success) {
          const payload: ApiResponse = {
            success: false,
            error: {
              code: 'INVALID_ROW_VERIFY_INPUT',
              message: parsed.error.issues[0]?.message ?? 'Invalid table row verification payload.',
            },
          };
          res.status(400).json(payload);
          return;
        }

        const { project, results } = await store.verifyTableRow(
          req.params.projectId,
          req.params.rowId,
          parsed.data
        );

        logger.info('Updated inline verification override for GAD elevator table row', {
          event: 'gad.workspace.table_row_verified',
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
        if (handleKnownWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    exportChecklist: async (
      req: Request,
      res: Response,
      next: NextFunction
    ): Promise<void> => {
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
            },
          });
          return;
        }

        const project = await store.getProject(req.params.projectId);
        if (!project) {
          throw new ProjectNotFoundError();
        }
        const results = await store.getProjectResults(req.params.projectId);
        if (!results) {
          res.status(404).json({
            success: false,
            error: {
              code: 'RESULTS_NOT_FOUND',
              message: 'Run fleet comparison before exporting the MS2 checklist.',
            },
          });
          return;
        }

        logger.info('Exported GAD Red-Pen & MS2 checklist', {
          event: 'gad.workspace.checklist_exported',
          correlationId: req.correlationId,
          projectId: project.projectId,
          format,
          findingCount: results.findings.length,
          durationMs: Date.now() - startedAt,
        });

        if (format === 'csv') {
          const csvBody = buildGadChecklistCsv(project, results);
          res.setHeader('Content-Type', 'text/csv; charset=utf-8');
          res.setHeader(
            'Content-Disposition',
            `attachment; filename="kone_ms2_checklist_${project.projectId}.csv"`
          );
          res.status(200).send(csvBody);
          return;
        }

        const xlsxBuffer = await buildGadChecklistWorkbookBuffer(project, results);
        res.setHeader(
          'Content-Type',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        );
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="kone_ms2_checklist_${project.projectId}.xlsx"`
        );
        res.status(200).send(xlsxBuffer);
      } catch (err) {
        if (handleKnownWorkspaceError(err, req, res)) return;
        next(err);
      }
    },
  };
}
