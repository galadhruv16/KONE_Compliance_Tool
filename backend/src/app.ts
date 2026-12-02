import express, { Express } from 'express';
import cors from 'cors';
import { requestContext } from './middleware/requestContext.js';
import { errorHandler } from './middleware/errorHandler.js';
import healthRoutes from './routes/health.routes.js';
import { complianceRouter } from './routes/compliance.routes.js';
import { createGadWorkspacesRouter } from './routes/gadWorkspaces.routes.js';
import {
  PageTriageWorker,
  PythonPageTriageWorker,
} from './services/gads/pageTriage.service.js';
import {
  PdfInventoryInspector,
  PythonPdfInventoryInspector,
} from './services/gads/pdfInventory.service.js';
import {
  PythonSheetDiscoveryWorker,
  SheetDiscoveryWorker,
} from './services/gads/sheetDiscovery.service.js';
import {
  PythonSpecExtractionWorker,
  SpecExtractionWorker,
} from './services/gads/specExtraction.service.js';
import { GadWorkspaceStore } from './services/gads/workspace.store.js';

export interface CreateAppOptions {
  gadWorkspaceStore?: GadWorkspaceStore;
  gadPdfInspector?: PdfInventoryInspector;
  gadPageTriageWorker?: PageTriageWorker;
  gadSheetDiscoveryWorker?: SheetDiscoveryWorker;
  gadSpecExtractionWorker?: SpecExtractionWorker;
}

export function createApp(options: CreateAppOptions = {}): Express {
  const app = express();
  const gadStore = options.gadWorkspaceStore ?? new GadWorkspaceStore();
  const gadInspector = options.gadPdfInspector ?? new PythonPdfInventoryInspector();
  const gadTriageWorker = options.gadPageTriageWorker ?? new PythonPageTriageWorker();
  const gadDiscoveryWorker = options.gadSheetDiscoveryWorker ?? new PythonSheetDiscoveryWorker();
  const gadSpecWorker = options.gadSpecExtractionWorker ?? new PythonSpecExtractionWorker();

  app.use(cors({ origin: true, credentials: true }));
  app.use(express.json());
  app.use(requestContext);

  // Mount API v1 routes
  app.use('/api/v1', healthRoutes);
  app.use('/api/v1/compliance', complianceRouter);
  app.use(
    '/api/v1/gads',
    createGadWorkspacesRouter(
      gadStore,
      gadInspector,
      gadTriageWorker,
      gadDiscoveryWorker,
      gadSpecWorker
    )
  );

  // Error handling middleware
  app.use(errorHandler);

  return app;
}
