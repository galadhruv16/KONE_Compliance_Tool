import fs from 'node:fs';
import path from 'node:path';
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
  frontendDistDir?: string;
}

function buildCorsConfig(rawCorsOrigin?: string): {
  origin: boolean | string | ((origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => void);
  credentials: boolean;
} {
  const candidate = (rawCorsOrigin ?? process.env.CORS_ORIGIN)?.trim();
  const configured = (candidate || 'http://localhost:3030,http://127.0.0.1:3030')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (configured.includes('*')) {
    return { origin: '*', credentials: false };
  }

  const allowedOrigins = new Set(configured);
  return {
    origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
      if (!origin || allowedOrigins.has(origin)) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
    credentials: true,
  };
}

export function createApp(options: CreateAppOptions = {}): Express {
  const app = express();
  app.disable('x-powered-by');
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

  app.use(cors(buildCorsConfig(options.corsOrigin)));
  app.use(requestContext);
  app.use(express.json({ limit: '5mb' }));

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

  // Optional single-port SPA hosting (enabled in production npm start & Windows desktop .exe)
  const resolvedFrontendDist =
    options.frontendDistDir ??
    (process.env.KONE_SERVE_FRONTEND === 'true'
      ? path.resolve(__dirname, '../../frontend/dist')
      : undefined);
  if (resolvedFrontendDist && fs.existsSync(resolvedFrontendDist)) {
    const indexHtml = path.join(resolvedFrontendDist, 'index.html');
    app.use(express.static(resolvedFrontendDist));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      if (!fs.existsSync(indexHtml)) {
        next();
        return;
      }
      res.sendFile(indexHtml);
    });
  }

  // Error handling middleware
  app.use(errorHandler);

  return app;
}
