import os from 'node:os';
import { Router } from 'express';
import multer from 'multer';
import { createDwgWorkspacesController } from '../controllers/dwgWorkspaces.controller.js';
import {
  cleanupAbortedUploads,
  createMulterUploadErrorHandler,
} from '../middleware/uploadErrorHandler.js';
import {
  DwgDiscoveryWorker,
  DwgExtractionWorker,
  DwgIngestWorker,
  DwgOverlayWorker,
  DwgRenderWorker,
  PythonDwgDiscoveryWorker,
  PythonDwgExtractionWorker,
  PythonDwgIngestWorker,
  PythonDwgOverlayWorker,
  PythonDwgRenderWorker,
} from '../services/dwg/dwgWorkers.service.js';
import { DwgWorkspaceStore } from '../services/dwg/dwgWorkspace.store.js';

const MAX_DWG_UPLOAD_BYTES = 250 * 1024 * 1024; // 250MB per CAD file or ZIP archive
const parsedMaxFilesPerSlot = process.env.DWG_MAX_FILES_PER_SLOT
  ? parseInt(process.env.DWG_MAX_FILES_PER_SLOT, 10)
  : 500;
const MAX_DWG_UPLOAD_FILES_PER_SLOT =
  Number.isFinite(parsedMaxFilesPerSlot) && parsedMaxFilesPerSlot > 0
    ? parsedMaxFilesPerSlot
    : 500;
const MAX_DWG_UPLOAD_FILES = MAX_DWG_UPLOAD_FILES_PER_SLOT * 2;

const dwgUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, os.tmpdir()),
  }),
  limits: {
    fileSize: MAX_DWG_UPLOAD_BYTES,
    files: MAX_DWG_UPLOAD_FILES,
  },
});

const handleMulterUploadError = createMulterUploadErrorHandler(250);

export function createDwgWorkspacesRouter(
  store: DwgWorkspaceStore,
  ingestWorker: DwgIngestWorker = new PythonDwgIngestWorker(),
  discoveryWorker: DwgDiscoveryWorker = new PythonDwgDiscoveryWorker(),
  extractionWorker: DwgExtractionWorker = new PythonDwgExtractionWorker(),
  overlayWorker: DwgOverlayWorker = new PythonDwgOverlayWorker(),
  renderWorker: DwgRenderWorker = new PythonDwgRenderWorker()
): Router {
  const router = Router();
  const controller = createDwgWorkspacesController(
    store,
    ingestWorker,
    discoveryWorker,
    extractionWorker,
    overlayWorker,
    renderWorker
  );

  router.get('/projects', controller.listProjects);
  router.post('/projects', controller.createProject);
  router.get('/projects/:projectId', controller.getProject);
  router.delete('/projects/:projectId', controller.deleteProject);
  router.post(
    '/projects/:projectId/files',
    cleanupAbortedUploads,
    dwgUpload.fields([
      { name: 'slFiles', maxCount: MAX_DWG_UPLOAD_FILES_PER_SLOT },
      { name: 'approvedFiles', maxCount: MAX_DWG_UPLOAD_FILES_PER_SLOT },
    ]),
    handleMulterUploadError,
    controller.uploadProjectFiles
  );
  router.patch('/projects/:projectId/sheets/override', controller.updateSheetOverride);
  router.patch('/projects/:projectId/roster', controller.updateDeclaredRoster);
  router.post('/projects/:projectId/roster/scan-gsheets', controller.scanGSheetsForRoster);
  router.post('/projects/:projectId/roster/confirm', controller.confirmRoster);
  router.get('/projects/:projectId/progress', controller.getProgress);
  router.get('/projects/:projectId/progress/stream', controller.streamProgress);
  router.post('/projects/:projectId/discover-and-propose', controller.discoverAndPropose);
  router.get('/projects/:projectId/mapping', controller.getMapping);
  router.put('/projects/:projectId/mapping', controller.saveMapping);
  router.post('/projects/:projectId/analyze', controller.analyzeProject);
  router.get('/projects/:projectId/extraction', controller.getExtraction);
  router.get('/projects/:projectId/results', controller.getResults);
  router.patch('/projects/:projectId/findings/:findingId/sign-off', controller.signOffFinding);
  router.patch('/projects/:projectId/table-rows/:rowId/verify', controller.verifyTableRow);
  router.get('/projects/:projectId/export', controller.exportChecklist);
  router.get(
    '/projects/:projectId/files/:slotKey/pages/:pageNumber/thumbnail',
    controller.getPageThumbnail
  );
  router.get('/projects/:projectId/overlay', controller.getOverlayImage);

  return router;
}
