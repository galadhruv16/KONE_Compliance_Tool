import { NextFunction, Request, Response } from 'express';
import { logger } from '../../logging/logger.js';
import {
  GadWorkspaceStore,
  ProjectNotFoundError,
} from '../../services/gads/workspace.store.js';
import { handleKnownWorkspaceError } from './errorMapper.js';
import { CreateProjectSchema } from './schemas.js';

export function createProjectHandlers(store: GadWorkspaceStore) {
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
