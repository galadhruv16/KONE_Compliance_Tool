import fs from 'node:fs/promises';
import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { logger } from '../logging/logger.js';
import { ApiResponse } from '../types/api.js';
import { GadPdfSlot, GadPdfSlotKey } from '../types/gad.js';
import { PageTriageWorker } from '../services/gads/pageTriage.service.js';
import {
  PdfInventoryInspector,
  PdfValidationError,
} from '../services/gads/pdfInventory.service.js';
import { SheetDiscoveryWorker } from '../services/gads/sheetDiscovery.service.js';
import {
  PythonRedlineHunterWorker,
  RedlineHunterWorker,
} from '../services/gads/redlineHunt.service.js';
import {
  PythonSpecExtractionWorker,
  SpecExtractionWorker,
} from '../services/gads/specExtraction.service.js';
import {
  buildGadChecklistCsv,
  buildGadChecklistWorkbookBuffer,
} from '../services/gads/checklistExport.service.js';
import {
  createDefaultVisionReader,
  VisionReader,
} from '../services/gads/visionReader.service.js';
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

const TriageOverrideSchema = z
  .object({
    slot: z.enum(['slPdf', 'approvedPdf']),
    pageNumber: z.number().int().min(1).max(5000),
    manualOverride: z.enum(['INCLUDE', 'SKIP']).nullable().optional(),
    rotationDeg: z
      .union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)])
      .optional(),
  })
  .refine(
    (data) => data.manualOverride !== undefined || data.rotationDeg !== undefined,
    { message: 'Provide manualOverride and/or rotationDeg to update page triage.' }
  );

const ElevatorMappingEntrySchema = z.object({
  elevatorId: z.string().trim().min(1).max(32),
  inSl: z.boolean(),
  inApproved: z.boolean(),
  status: z.enum(['MATCHED', 'SL_ONLY', 'APPROVED_ONLY']),
  similarToElevatorId: z.string().trim().max(32).nullable(),
  notes: z.string().max(400).optional().default(''),
});

const SheetPairMappingSchema = z.object({
  pairId: z.string().trim().min(1).max(80),
  pairKind: z.enum([
    'EXACT_MATCH',
    'SIMILAR_TO_LINK',
    'FLOOR_CHART_LINK',
    'UNMATCHED_SL_SHEET',
    'UNMATCHED_APPROVED_SHEET',
    'MANUAL_LINK',
  ]),
  sheetCategory: z.enum([
    'G_SHEET',
    'I_SHEET',
    'LAYOUT_A_SHEET',
    'LAYOUT_B_SHEET',
    'FLOOR_CHART',
    'LANDING_DRAWING',
    'CAR_INTERIOR_DRAWING',
    'COP_DRAWING',
    'UNKNOWN_NEEDS_REVIEW',
  ]),
  label: z.string().trim().max(160),
  slPageNumbers: z.array(z.number().int().min(1).max(5000)).max(200),
  approvedPageNumbers: z.array(z.number().int().min(1).max(5000)).max(200),
  coveredElevators: z.array(z.string().trim().min(1).max(32)).max(64),
  resolutionStatus: z.enum([
    'PROPOSED',
    'CONFIRMED',
    'INTENTIONALLY_OMITTED',
    'FLAGGED_MISSING',
  ]),
  notes: z.string().max(600).optional().default(''),
});

const SaveMappingSchema = z.object({
  elevators: z.array(ElevatorMappingEntrySchema).max(100),
  sheetPairs: z.array(SheetPairMappingSchema).max(500),
  lock: z.boolean().optional().default(false),
});

const SignOffSchema = z.object({
  decision: z.enum([
    'CONFIRMED_SL_IMPACT',
    'CONFIRMED_LOCAL_ONLY',
    'FLAGGED_CUSTOMER_CLARIFICATION',
  ]),
  comment: z.string().max(600).optional().default(''),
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
    logger.warn('GAD PDF upload or triage error', {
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
  inspector: PdfInventoryInspector,
  triageWorker: PageTriageWorker,
  discoveryWorker: SheetDiscoveryWorker,
  specWorker: SpecExtractionWorker = new PythonSpecExtractionWorker(),
  huntWorker: RedlineHunterWorker = new PythonRedlineHunterWorker(),
  visionReader: VisionReader = createDefaultVisionReader()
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
          try {
            latestWorkspace = await store.saveSlotPdf(
              req.params.projectId,
              slot,
              {
                originalName: file.originalname,
                filePath: file.path,
                buffer: file.buffer,
                sizeBytes: file.size,
              },
              inspector
            );
            uploadedSlots.push(slot);
          } finally {
            if (file.path) {
              await fs.unlink(file.path).catch(() => undefined);
            }
          }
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
          const payload: ApiResponse = {
            success: false,
            error: {
              code: 'INVALID_MAPPING_INPUT',
              message: parsed.error.issues[0]?.message ?? 'Invalid mapping payload.',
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

        res.setHeader('Content-Type', 'image/png');
        res.setHeader('Cache-Control', 'no-store');
        res.sendFile(cropPath);
      } catch (err) {
        if (handleKnownWorkspaceError(err, req, res)) return;
        next(err);
      }
    },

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

        res.status(200).json({
          success: true,
          data: { results },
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

        res.setHeader('Content-Type', 'image/png');
        res.setHeader(
          'Cache-Control',
          req.query.v ? 'private, max-age=600' : 'no-store'
        );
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
