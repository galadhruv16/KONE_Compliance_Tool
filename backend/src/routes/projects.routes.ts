import os from 'node:os';
import { Router } from 'express';
import multer from 'multer';
import {
  createProjectsController,
  ProjectsControllerDeps,
} from '../controllers/projects.controller.js';
import {
  cleanupAbortedUploads,
  createMulterUploadErrorHandler,
} from '../middleware/uploadErrorHandler.js';

const MAX_UPLOAD_BYTES = 250 * 1024 * 1024;
const parsedMaxFilesPerSlot = process.env.DWG_MAX_FILES_PER_SLOT
  ? parseInt(process.env.DWG_MAX_FILES_PER_SLOT, 10)
  : 500;
const MAX_UPLOAD_FILES_PER_SLOT =
  Number.isFinite(parsedMaxFilesPerSlot) && parsedMaxFilesPerSlot > 0
    ? parsedMaxFilesPerSlot
    : 500;
const MAX_UPLOAD_FILES = MAX_UPLOAD_FILES_PER_SLOT * 2;

const unifiedUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, os.tmpdir()),
  }),
  limits: {
    fileSize: MAX_UPLOAD_BYTES,
    files: MAX_UPLOAD_FILES,
  },
});

const handleMulterUploadError = createMulterUploadErrorHandler(250);

export interface CreateProjectsRouterOptions extends ProjectsControllerDeps {
  /** Reserved drop-in Express router mount for future Branch A merge (`DEC-027`). */
  branchARouter?: Router;
}

export function createProjectsRouter(opts: CreateProjectsRouterOptions): Router {
  const router = Router();
  const controller = createProjectsController(opts);

  // Unified Project & Dashboard endpoints
  router.get('/', controller.listProjects);
  router.post('/', controller.createProject);
  router.get('/:projectId', controller.getProject);
  router.delete('/:projectId', controller.deleteProject);
  router.get('/:projectId/dashboard', controller.getDashboard);
  router.get('/:projectId/elevators/:elevatorId/specs', controller.getElevatorSpecs);

  // Hybrid Compare GADs endpoints
  router.post(
    '/:projectId/gad/files',
    cleanupAbortedUploads,
    unifiedUpload.fields([
      { name: 'slFiles', maxCount: MAX_UPLOAD_FILES_PER_SLOT },
      { name: 'approvedFiles', maxCount: MAX_UPLOAD_FILES_PER_SLOT },
    ]),
    handleMulterUploadError,
    controller.uploadGadFiles
  );
  router.patch('/:projectId/gad/pages/override', controller.updatePageOverride);
  router.patch('/:projectId/gad/roster', controller.updateDeclaredRoster);
  router.post('/:projectId/gad/roster/scan-gsheets', controller.scanGSheets);
  router.post('/:projectId/gad/roster/confirm', controller.confirmRoster);
  router.get('/:projectId/gad/progress', controller.getProgress);
  router.get('/:projectId/gad/progress/stream', controller.streamProgress);
  router.post('/:projectId/gad/discover-and-propose', controller.discoverAndPropose);
  router.get('/:projectId/gad/mapping', controller.getMapping);
  router.put('/:projectId/gad/mapping', controller.saveMapping);
  router.post('/:projectId/gad/analyze', controller.analyzeProject);
  router.get('/:projectId/gad/extraction', controller.getExtraction);
  router.get('/:projectId/gad/results', controller.getResults);
  router.patch('/:projectId/gad/findings/:findingId/sign-off', controller.signOffFinding);
  router.patch('/:projectId/gad/table-rows/:rowId/verify', controller.verifyTableRow);
  router.get('/:projectId/gad/export', controller.exportChecklist);
  router.get(
    '/:projectId/gad/files/:slotKey/pages/:pageNumber/thumbnail',
    controller.getPageThumbnail
  );
  router.get('/:projectId/gad/overlay', controller.getOverlayImage);

  // Reserved optional Branch A sub-router mount (`Docs/BRANCH_A_MERGE_CONTRACT.md`)
  if (opts.branchARouter) {
    router.use('/:projectId/ktoc-tds', opts.branchARouter);
  }

  return router;
}
