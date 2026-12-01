import { NextFunction, Request, Response, Router } from 'express';
import multer, { MulterError } from 'multer';
import { createGadWorkspacesController } from '../controllers/gadWorkspaces.controller.js';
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
import { GadWorkspaceStore } from '../services/gads/workspace.store.js';

const MAX_GAD_PDF_BYTES = 100 * 1024 * 1024; // 100MB compiled PDF ceiling

const gadPdfUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_GAD_PDF_BYTES,
    files: 2,
  },
});

function handleMulterUploadError(
  err: unknown,
  _req: Request,
  res: Response,
  next: NextFunction
): void {
  if (err instanceof MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({
        success: false,
        error: {
          code: 'FILE_TOO_LARGE',
          message: 'Uploaded PDF exceeds the 100 MB workspace limit.',
        },
      });
      return;
    }

    res.status(400).json({
      success: false,
      error: {
        code: 'INVALID_UPLOAD_FIELDS',
        message: err.message,
      },
    });
    return;
  }

  next(err);
}

export function createGadWorkspacesRouter(
  store: GadWorkspaceStore,
  inspector: PdfInventoryInspector = new PythonPdfInventoryInspector(),
  triageWorker: PageTriageWorker = new PythonPageTriageWorker(),
  discoveryWorker: SheetDiscoveryWorker = new PythonSheetDiscoveryWorker()
): Router {
  const router = Router();
  const controller = createGadWorkspacesController(
    store,
    inspector,
    triageWorker,
    discoveryWorker
  );

  router.get('/projects', controller.listProjects);
  router.post('/projects', controller.createProject);
  router.get('/projects/:projectId', controller.getProject);
  router.post(
    '/projects/:projectId/files',
    gadPdfUpload.fields([
      { name: 'slPdf', maxCount: 1 },
      { name: 'approvedPdf', maxCount: 1 },
    ]),
    handleMulterUploadError,
    controller.uploadProjectFiles
  );
  router.post('/projects/:projectId/triage', controller.runTriage);
  router.patch('/projects/:projectId/triage', controller.updateTriageOverride);
  router.post('/projects/:projectId/discover', controller.discoverSheets);
  router.post('/projects/:projectId/mapping/propose', controller.proposeMapping);
  router.get('/projects/:projectId/mapping', controller.getMapping);
  router.put('/projects/:projectId/mapping', controller.saveMapping);
  router.get(
    '/projects/:projectId/files/:slotKey/pages/:pageNumber/thumbnail',
    controller.getPageThumbnail
  );
  router.delete('/projects/:projectId', controller.deleteProject);

  return router;
}
