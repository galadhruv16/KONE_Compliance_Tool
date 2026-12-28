import os from 'node:os';
import { Router } from 'express';
import multer from 'multer';
import { createGadWorkspacesController } from '../controllers/gadWorkspaces.controller.js';
import {
  cleanupAbortedUploads,
  createMulterUploadErrorHandler,
} from '../middleware/uploadErrorHandler.js';
import {
  PageTriageWorker,
  PythonPageTriageWorker,
} from '../services/gads/pageTriage.service.js';
import {
  PdfInventoryInspector,
  PythonPdfInventoryInspector,
} from '../services/gads/pdfInventory.service.js';
import {
  PythonSheetDiscoveryWorker,
  SheetDiscoveryWorker,
} from '../services/gads/sheetDiscovery.service.js';
import {
  PythonRedlineHunterWorker,
  RedlineHunterWorker,
} from '../services/gads/redlineHunt.service.js';
import {
  PythonSpecExtractionWorker,
  SpecExtractionWorker,
} from '../services/gads/specExtraction.service.js';
import {
  createDefaultVisionReader,
  VisionReader,
} from '../services/gads/visionReader.service.js';
import { GadWorkspaceStore } from '../services/gads/workspace.store.js';

const MAX_GAD_PDF_BYTES = 100 * 1024 * 1024; // 100MB compiled PDF ceiling

const gadPdfUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, os.tmpdir()),
  }),
  limits: {
    fileSize: MAX_GAD_PDF_BYTES,
    files: 2,
  },
});

const handleMulterUploadError = createMulterUploadErrorHandler(100);

export function createGadWorkspacesRouter(
  store: GadWorkspaceStore,
  inspector: PdfInventoryInspector = new PythonPdfInventoryInspector(),
  triageWorker: PageTriageWorker = new PythonPageTriageWorker(),
  discoveryWorker: SheetDiscoveryWorker = new PythonSheetDiscoveryWorker(),
  specWorker: SpecExtractionWorker = new PythonSpecExtractionWorker(),
  huntWorker: RedlineHunterWorker = new PythonRedlineHunterWorker(),
  visionReader: VisionReader = createDefaultVisionReader()
): Router {
  const router = Router();
  const controller = createGadWorkspacesController(
    store,
    inspector,
    triageWorker,
    discoveryWorker,
    specWorker,
    huntWorker,
    visionReader
  );

  router.get('/projects', controller.listProjects);
  router.post('/projects', controller.createProject);
  router.get('/projects/:projectId', controller.getProject);
  router.post(
    '/projects/:projectId/files',
    cleanupAbortedUploads,
    gadPdfUpload.fields([
      { name: 'slPdf', maxCount: 1 },
      { name: 'approvedPdf', maxCount: 1 },
    ]),
    handleMulterUploadError,
    controller.uploadProjectFiles
  );
  router.post('/projects/:projectId/triage', controller.runTriage);
  router.patch('/projects/:projectId/triage', controller.updateTriageOverride);
  router.patch('/projects/:projectId/roster', controller.updateDeclaredRoster);
  router.post('/projects/:projectId/roster/scan-gsheets', controller.scanGSheetsForRoster);
  router.post('/projects/:projectId/roster/confirm', controller.confirmRoster);
  router.get('/projects/:projectId/progress', controller.getProgress);
  router.get('/projects/:projectId/progress/stream', controller.streamProgress);
  router.post('/projects/:projectId/discover', controller.discoverSheets);
  router.post('/projects/:projectId/discover-and-propose', controller.discoverAndPropose);
  router.post('/projects/:projectId/mapping/propose', controller.proposeMapping);
  router.get('/projects/:projectId/mapping', controller.getMapping);
  router.put('/projects/:projectId/mapping', controller.saveMapping);
  router.post('/projects/:projectId/analyze', controller.analyzeProject);
  router.post('/projects/:projectId/extract', controller.extractSpecs);
  router.get('/projects/:projectId/extraction', controller.getExtraction);
  router.post('/projects/:projectId/redlines/hunt', controller.huntRedlines);
  router.get('/projects/:projectId/redlines', controller.getRedlines);
  router.get('/projects/:projectId/crops/:filename', controller.getRedlineCrop);
  router.post('/projects/:projectId/compare', controller.compareProject);
  router.get('/projects/:projectId/results', controller.getResults);
  router.patch('/projects/:projectId/findings/:findingId/sign-off', controller.signOffFinding);
  router.patch('/projects/:projectId/table-rows/:rowId/verify', controller.verifyTableRow);
  router.get('/projects/:projectId/export', controller.exportChecklist);
  router.get(
    '/projects/:projectId/files/:slotKey/pages/:pageNumber/thumbnail',
    controller.getPageThumbnail
  );
  router.delete('/projects/:projectId', controller.deleteProject);

  return router;
}
