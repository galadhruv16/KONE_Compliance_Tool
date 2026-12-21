import { PageTriageWorker } from '../services/gads/pageTriage.service.js';
import { PdfInventoryInspector } from '../services/gads/pdfInventory.service.js';
import {
  PythonRedlineHunterWorker,
  RedlineHunterWorker,
} from '../services/gads/redlineHunt.service.js';
import { SheetDiscoveryWorker } from '../services/gads/sheetDiscovery.service.js';
import {
  PythonSpecExtractionWorker,
  SpecExtractionWorker,
} from '../services/gads/specExtraction.service.js';
import {
  createDefaultVisionReader,
  VisionReader,
} from '../services/gads/visionReader.service.js';
import { GadWorkspaceStore } from '../services/gads/workspace.store.js';
import { createComparisonExportHandlers } from './gads/comparisonExport.handlers.js';
import { createDiscoveryMappingHandlers } from './gads/discoveryMapping.handlers.js';
import { createExtractionRedlineHandlers } from './gads/extractionRedlines.handlers.js';
import { createIngestTriageHandlers } from './gads/ingestTriage.handlers.js';
import { createProjectHandlers } from './gads/projects.handlers.js';
import { createRosterHandlers } from './gads/roster.handlers.js';

export function createGadWorkspacesController(
  store: GadWorkspaceStore,
  inspector: PdfInventoryInspector,
  triageWorker: PageTriageWorker,
  discoveryWorker: SheetDiscoveryWorker,
  specWorker: SpecExtractionWorker = new PythonSpecExtractionWorker(),
  huntWorker: RedlineHunterWorker = new PythonRedlineHunterWorker(),
  visionReader: VisionReader = createDefaultVisionReader()
) {
  return {
    ...createProjectHandlers(store),
    ...createIngestTriageHandlers(store, inspector, triageWorker),
    ...createRosterHandlers(store, discoveryWorker, triageWorker),
    ...createDiscoveryMappingHandlers(store, discoveryWorker),
    ...createExtractionRedlineHandlers(store, specWorker, huntWorker, visionReader, discoveryWorker),
    ...createComparisonExportHandlers(store),
  };
}
