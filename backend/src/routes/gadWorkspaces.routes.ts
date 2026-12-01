import { Router } from 'express';
import { createGadWorkspacesController } from '../controllers/gadWorkspaces.controller.js';
import { GadWorkspaceStore } from '../services/gads/workspace.store.js';

export function createGadWorkspacesRouter(store: GadWorkspaceStore): Router {
  const router = Router();
  const controller = createGadWorkspacesController(store);

  router.get('/projects', controller.listProjects);
  router.post('/projects', controller.createProject);
  router.get('/projects/:projectId', controller.getProject);
  router.delete('/projects/:projectId', controller.deleteProject);

  return router;
}
