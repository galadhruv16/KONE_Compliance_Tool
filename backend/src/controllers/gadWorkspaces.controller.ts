import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { logger } from '../logging/logger.js';
import { ApiResponse } from '../types/api.js';
import { GadWorkspaceStore, InvalidWorkspaceIdError } from '../services/gads/workspace.store.js';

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

function sendInvalidIdIfApplicable(
  err: unknown,
  req: Request,
  res: Response
): boolean {
  if (!(err instanceof InvalidWorkspaceIdError)) {
    return false;
  }

  logger.warn('Rejected invalid GAD project identifier', {
    event: 'gad.workspace.invalid_id',
    correlationId: req.correlationId,
  });

  const payload: ApiResponse = {
    success: false,
    error: {
      code: err.code,
      message: err.message,
    },
  };
  res.status(400).json(payload);
  return true;
}

export function createGadWorkspacesController(store: GadWorkspaceStore) {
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
          logger.warn('Requested GAD project workspace not found', {
            event: 'gad.workspace.not_found',
            correlationId: req.correlationId,
            projectId: req.params.projectId,
          });
          res.status(404).json({
            success: false,
            error: {
              code: 'PROJECT_NOT_FOUND',
              message: 'Project workspace not found.',
            },
          });
          return;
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
        if (sendInvalidIdIfApplicable(err, req, res)) return;
        next(err);
      }
    },

    deleteProject: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      const startedAt = Date.now();
      try {
        const deleted = await store.deleteProject(req.params.projectId);
        if (!deleted) {
          logger.warn('GAD project workspace delete target not found', {
            event: 'gad.workspace.delete_not_found',
            correlationId: req.correlationId,
            projectId: req.params.projectId,
          });
          res.status(404).json({
            success: false,
            error: {
              code: 'PROJECT_NOT_FOUND',
              message: 'Project workspace not found.',
            },
          });
          return;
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
        if (sendInvalidIdIfApplicable(err, req, res)) return;
        next(err);
      }
    },
  };
}
