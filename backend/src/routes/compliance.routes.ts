import { Router } from 'express';
import multer from 'multer';
import { compareDocumentsHandler } from '../controllers/compliance.controller.js';
import { createComplianceWorkspacesController } from '../controllers/complianceWorkspaces.controller.js';
import { createMulterUploadErrorHandler } from '../middleware/uploadErrorHandler.js';
import { ComplianceWorkspaceStore } from '../services/compliance/workspace.store.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 50 * 1024 * 1024, // 50MB max file size
  },
});

const handleMulterUploadError = createMulterUploadErrorHandler(50);

export function createComplianceRouter(
  store: ComplianceWorkspaceStore = new ComplianceWorkspaceStore()
): Router {
  const router = Router();
  const workspacesController = createComplianceWorkspacesController(store);

  // Legacy stateless comparison endpoint (backward compatible)
  router.post(
    '/compare',
    upload.fields([
      { name: 'tdsFile', maxCount: 1 },
      { name: 'ktocFile', maxCount: 1 },
    ]),
    handleMulterUploadError,
    compareDocumentsHandler
  );

  // Isolated Branch A project workspaces
  router.get('/projects', workspacesController.listProjects);
  router.post('/projects', workspacesController.createProject);
  router.get('/projects/:projectId', workspacesController.getProject);
  router.post(
    '/projects/:projectId/compare',
    upload.fields([
      { name: 'tdsFile', maxCount: 1 },
      { name: 'ktocFile', maxCount: 1 },
    ]),
    handleMulterUploadError,
    workspacesController.compareProject
  );
  router.delete('/projects/:projectId', workspacesController.deleteProject);

  return router;
}

export const complianceRouter = createComplianceRouter();
