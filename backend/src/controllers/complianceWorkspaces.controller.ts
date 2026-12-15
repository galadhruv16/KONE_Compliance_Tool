import { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { ComplianceEngine } from '../engine/compliance.engine.js';
import { logger } from '../logging/logger.js';
import { ExcelTdsParser } from '../parsers/excel.parser.js';
import { PdfKtocParser } from '../parsers/pdf.parser.js';
import {
  ComplianceDocumentValidationError,
  ComplianceInvalidWorkspaceIdError,
  ComplianceProjectNotFoundError,
  ComplianceWorkspaceStore,
} from '../services/compliance/workspace.store.js';
import { MockGroqProvider } from '../services/groq/groq.mock.js';

const CreateComplianceProjectSchema = z.object({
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

const tdsParser = new ExcelTdsParser();
const pdfParser = new PdfKtocParser();
// Strictly offline local alias resolution (DEC-009)
const groqProvider = new MockGroqProvider();
const complianceEngine = new ComplianceEngine(groqProvider);

function handleKnownComplianceWorkspaceError(
  err: unknown,
  req: Request,
  res: Response
): boolean {
  if (err instanceof ComplianceInvalidWorkspaceIdError) {
    logger.warn('Rejected invalid KTOC-TDS workspace identifier', {
      event: 'compliance.workspace.invalid_id',
      correlationId: req.correlationId,
    });
    res.status(400).json({
      success: false,
      error: {
        code: err.code,
        message: err.message,
        correlationId: req.correlationId,
      },
    });
    return true;
  }

  if (err instanceof ComplianceProjectNotFoundError) {
    logger.warn('Target KTOC-TDS project workspace not found', {
      event: 'compliance.workspace.not_found',
      correlationId: req.correlationId,
      projectId: req.params.projectId,
    });
    res.status(404).json({
      success: false,
      error: {
        code: err.code,
        message: err.message,
        correlationId: req.correlationId,
      },
    });
    return true;
  }

  if (err instanceof ComplianceDocumentValidationError) {
    logger.warn('KTOC-TDS workspace document validation failed', {
      event: 'compliance.workspace.document_validation_failed',
      correlationId: req.correlationId,
      projectId: req.params.projectId,
      code: err.code,
    });
    res.status(err.httpStatus).json({
      success: false,
      error: {
        code: err.code,
        message: err.message,
        correlationId: req.correlationId,
      },
    });
    return true;
  }

  return false;
}

export function createComplianceWorkspacesController(store: ComplianceWorkspaceStore) {
  return {
    listProjects: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      const startedAt = Date.now();
      try {
        const projects = await store.listProjects();
        logger.info('Listed KTOC-TDS project workspaces', {
          event: 'compliance.workspace.list',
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
        const parsed = CreateComplianceProjectSchema.safeParse(req.body);
        if (!parsed.success) {
          logger.warn('KTOC-TDS project workspace creation validation failed', {
            event: 'compliance.workspace.validation_failed',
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
        logger.info('Created KTOC-TDS project workspace', {
          event: 'compliance.workspace.created',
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
          throw new ComplianceProjectNotFoundError();
        }
        const report = await store.getReport(req.params.projectId);

        logger.info('Fetched KTOC-TDS project workspace', {
          event: 'compliance.workspace.fetched',
          correlationId: req.correlationId,
          projectId: project.projectId,
          stage: project.stage,
          hasReport: report !== null,
          durationMs: Date.now() - startedAt,
        });
        res.status(200).json({
          success: true,
          data: { project, report },
        });
      } catch (err) {
        if (handleKnownComplianceWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    compareProject: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      const startedAt = Date.now();
      try {
        const files = req.files as { [fieldname: string]: Express.Multer.File[] } | undefined;
        const tdsUpload = files?.['tdsFile']?.[0];
        const ktocUpload = files?.['ktocFile']?.[0];

        logger.info('Processing workspace KTOC-TDS comparison', {
          event: 'compliance.workspace.compare.started',
          correlationId: req.correlationId,
          projectId: req.params.projectId,
          hasNewTds: Boolean(tdsUpload),
          hasNewKtoc: Boolean(ktocUpload),
        });

        const result = await store.compareAndSave(
          req.params.projectId,
          {
            tdsFile: tdsUpload
              ? { originalName: tdsUpload.originalname, buffer: tdsUpload.buffer }
              : undefined,
            ktocFile: ktocUpload
              ? { originalName: ktocUpload.originalname, buffer: ktocUpload.buffer }
              : undefined,
          },
          { tdsParser, pdfParser, complianceEngine }
        );

        logger.info('Completed workspace KTOC-TDS comparison', {
          event: 'compliance.workspace.compare.completed',
          correlationId: req.correlationId,
          projectId: result.project.projectId,
          assessmentStatus: result.project.assessmentStatus,
          totalElevators: result.report.overallSummary.totalElevators,
          durationMs: Date.now() - startedAt,
        });

        res.status(200).json({
          success: true,
          data: result,
        });
      } catch (err) {
        if (handleKnownComplianceWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

    deleteProject: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      const startedAt = Date.now();
      try {
        const deleted = await store.deleteProject(req.params.projectId);
        if (!deleted) {
          throw new ComplianceProjectNotFoundError();
        }

        logger.info('Deleted KTOC-TDS project workspace', {
          event: 'compliance.workspace.deleted',
          correlationId: req.correlationId,
          projectId: req.params.projectId,
          durationMs: Date.now() - startedAt,
        });
        res.status(200).json({
          success: true,
          data: { deleted: true, projectId: req.params.projectId },
        });
      } catch (err) {
        if (handleKnownComplianceWorkspaceError(err, req, res)) return;
        next(err);
      }
    },
  };
}
