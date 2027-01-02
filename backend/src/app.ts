import fs from 'node:fs';
import path from 'node:path';
import express, { Express, Router } from 'express';
import cors from 'cors';
import { requestContext } from './middleware/requestContext.js';
import { errorHandler } from './middleware/errorHandler.js';
import healthRoutes from './routes/health.routes.js';
import { createComplianceRouter } from './routes/compliance.routes.js';
import { createDwgWorkspacesRouter } from './routes/dwgWorkspaces.routes.js';
import { createGadWorkspacesRouter } from './routes/gadWorkspaces.routes.js';
import { createProjectsRouter } from './routes/projects.routes.js';
import {
  PdfBundleIngestWorker,
  PythonPdfBundleIngestWorker,
} from './services/projects/pdfBundleIngest.service.js';
import { UnifiedProjectStore } from './services/projects/unifiedProject.store.js';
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
  unifiedProjectStore?: UnifiedProjectStore;
  pdfBundleIngestWorker?: PdfBundleIngestWorker;
  branchAProjectsRouter?: Router;
  corsOrigin?: string;
  frontendDistDir?: string;
  allowNonLocalHost?: boolean;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function extractHostnameFromHeader(rawHost: string | undefined): string {
  if (!rawHost) return '';
  const trimmed = rawHost.trim().toLowerCase();
  if (!trimmed) return '';
  if (trimmed.startsWith('[')) {
    const endIdx = trimmed.indexOf(']');
    return endIdx > 0 ? trimmed.slice(0, endIdx + 1) : trimmed;
  }
  const colonIdx = trimmed.indexOf(':');
  return colonIdx > 0 ? trimmed.slice(0, colonIdx) : trimmed;
}

function isAllowedLoopbackOrigin(rawOrigin: string): boolean {
  try {
    const parsed = new URL(rawOrigin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function buildCorsConfig(rawCorsOrigin?: string): {
  origin: boolean | string | ((origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => void);
  credentials: boolean;
  allowedOrigins: Set<string>;
} {
  const candidate = (rawCorsOrigin ?? process.env.CORS_ORIGIN)?.trim();
  const configured = (candidate || 'http://localhost:3030,http://127.0.0.1:3030')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (configured.includes('*')) {
    return { origin: '*', credentials: false, allowedOrigins: new Set(['*']) };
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
    allowedOrigins,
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
  const unifiedProjectStore =
    options.unifiedProjectStore ??
    new UnifiedProjectStore(undefined, gadStore, dwgStore);
  const pdfBundleIngestWorker =
    options.pdfBundleIngestWorker ?? new PythonPdfBundleIngestWorker();

  const corsConfig = buildCorsConfig(options.corsOrigin);
  const allowNonLocalHost =
    options.allowNonLocalHost === true || process.env.ALLOW_NON_LOCAL_HOST === 'true';

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });
  app.use(requestContext);
  app.use(cors({ origin: corsConfig.origin, credentials: corsConfig.credentials }));
  app.use((req, res, next) => {
    if (!allowNonLocalHost && req.headers.host) {
      const hostname = extractHostnameFromHeader(req.headers.host);
      if (hostname && !LOOPBACK_HOSTS.has(hostname)) {
        res.status(403).json({
          success: false,
          error: {
            code: 'FORBIDDEN_HOST',
            message: 'Requests are restricted to local loopback hosts.',
            correlationId: req.correlationId,
          },
        });
        return;
      }
    }

    if (MUTATING_METHODS.has(req.method.toUpperCase()) && req.headers.origin) {
      const reqOrigin = req.headers.origin.trim();
      const host = req.headers.host?.trim();
      const matchesOwnHost = Boolean(
        host && (reqOrigin === `http://${host}` || reqOrigin === `https://${host}`)
      );
      const matchesConfiguredCors =
        corsConfig.allowedOrigins.has('*') ||
        corsConfig.allowedOrigins.has(reqOrigin) ||
        reqOrigin === 'http://localhost:3030' ||
        reqOrigin === 'http://127.0.0.1:3030';
      if (!matchesOwnHost && !matchesConfiguredCors && !isAllowedLoopbackOrigin(reqOrigin)) {
        res.status(403).json({
          success: false,
          error: {
            code: 'FORBIDDEN_ORIGIN',
            message: 'Cross-origin mutating requests are blocked.',
            correlationId: req.correlationId,
          },
        });
        return;
      }
    }

    next();
  });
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
  app.use(
    '/api/v1/projects',
    createProjectsRouter({
      store: unifiedProjectStore,
      dwgIngestWorker,
      dwgDiscoveryWorker,
      dwgExtractionWorker,
      dwgOverlayWorker,
      dwgRenderWorker,
      pdfBundleIngestWorker,
      pageTriageWorker: gadTriageWorker,
      pdfDiscoveryWorker: gadDiscoveryWorker,
      pdfSpecWorker: gadSpecWorker,
      branchARouter: options.branchAProjectsRouter,
    })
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
