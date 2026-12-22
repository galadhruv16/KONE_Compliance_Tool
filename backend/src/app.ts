import express, { Express } from 'express';
import cors from 'cors';
import { requestContext } from './middleware/requestContext.js';
import { errorHandler } from './middleware/errorHandler.js';
import healthRoutes from './routes/health.routes.js';
import { createComplianceRouter } from './routes/compliance.routes.js';
import { createDwgWorkspacesRouter } from './routes/dwgWorkspaces.routes.js';
import { createGadWorkspacesRouter } from './routes/gadWorkspaces.routes.js';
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
} from './services/dwg/dwgWorkers.service.js';
import { DwgWorkspaceStore } from './services/dwg/dwgWorkspace.store.js';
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
  PythonRedlineHunterWorker,
  RedlineHunterWorker,
} from './services/gads/redlineHunt.service.js';
import {
  PythonSpecExtractionWorker,
  SpecExtractionWorker,
} from './services/gads/specExtraction.service.js';
import {
  createDefaultVisionReader,
  VisionReader,
} from './services/gads/visionReader.service.js';
import { GadWorkspaceStore } from './services/gads/workspace.store.js';
import { ComplianceWorkspaceStore } from './services/compliance/workspace.store.js';

export interface CreateAppOptions {
  complianceWorkspaceStore?: ComplianceWorkspaceStore;
  gadWorkspaceStore?: GadWorkspaceStore;
  gadPdfInspector?: PdfInventoryInspector;
  gadPageTriageWorker?: PageTriageWorker;
  gadSheetDiscoveryWorker?: SheetDiscoveryWorker;
  gadSpecExtractionWorker?: SpecExtractionWorker;
  gadRedlineHunterWorker?: RedlineHunterWorker;
  gadVisionReader?: VisionReader;
  dwgWorkspaceStore?: DwgWorkspaceStore;
  dwgIngestWorker?: DwgIngestWorker;
  dwgDiscoveryWorker?: DwgDiscoveryWorker;
  dwgExtractionWorker?: DwgExtractionWorker;
  dwgOverlayWorker?: DwgOverlayWorker;
  dwgRenderWorker?: DwgRenderWorker;
  corsOrigin?: string;
}

function buildCorsOriginHandler(rawCorsOrigin?: string) {
  const candidate = (rawCorsOrigin ?? process.env.CORS_ORIGIN)?.trim();
  const configured = (candidate || 'http://localhost:3030,http://127.0.0.1:3030')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (configured.includes('*')) {
    return true;
  }

  const allowedOrigins = new Set(configured);
  return (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
    if (!origin || allowedOrigins.has(origin)) {
      callback(null, true);
      return;
    }
    callback(null, false);
  };
}

export function createApp(options: CreateAppOptions = {}): Express {
  const app = express();
  const complianceStore = options.complianceWorkspaceStore ?? new ComplianceWorkspaceStore();
  const gadStore = options.gadWorkspaceStore ?? new GadWorkspaceStore();
  const gadInspector = options.gadPdfInspector ?? new PythonPdfInventoryInspector();
  const gadTriageWorker = options.gadPageTriageWorker ?? new PythonPageTriageWorker();
  const gadDiscoveryWorker = options.gadSheetDiscoveryWorker ?? new PythonSheetDiscoveryWorker();
  const gadSpecWorker = options.gadSpecExtractionWorker ?? new PythonSpecExtractionWorker();
  const gadHuntWorker = options.gadRedlineHunterWorker ?? new PythonRedlineHunterWorker();
  const gadVisionReader = options.gadVisionReader ?? createDefaultVisionReader();
  const dwgStore = options.dwgWorkspaceStore ?? new DwgWorkspaceStore();
  const dwgIngestWorker = options.dwgIngestWorker ?? new PythonDwgIngestWorker();
  const dwgDiscoveryWorker = options.dwgDiscoveryWorker ?? new PythonDwgDiscoveryWorker();
  const dwgExtractionWorker = options.dwgExtractionWorker ?? new PythonDwgExtractionWorker();
  const dwgOverlayWorker = options.dwgOverlayWorker ?? new PythonDwgOverlayWorker();
  const dwgRenderWorker = options.dwgRenderWorker ?? new PythonDwgRenderWorker();

  app.use(
    cors({
      origin: buildCorsOriginHandler(options.corsOrigin),
      credentials: true,
    })
  );
  app.use(express.json({ limit: '5mb' }));
  app.use(requestContext);

  // Mount API v1 routes
  app.use('/api/v1', healthRoutes);
  app.use('/api/v1/compliance', createComplianceRouter(complianceStore));
  app.use(
    '/api/v1/gads',
    createGadWorkspacesRouter(
      gadStore,
      gadInspector,
      gadTriageWorker,
      gadDiscoveryWorker,
      gadSpecWorker,
      gadHuntWorker,
      gadVisionReader
    )
  );
  app.use(
    '/api/v1/dwg-gads',
    createDwgWorkspacesRouter(
      dwgStore,
      dwgIngestWorker,
      dwgDiscoveryWorker,
      dwgExtractionWorker,
      dwgOverlayWorker,
      dwgRenderWorker
    )
  );

  // Error handling middleware
  app.use(errorHandler);

  return app;
}
