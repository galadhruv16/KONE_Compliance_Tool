import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { GadPageDiscovery, GadSheetPairMapping } from '../src/types/gad.js';
import type {
  DwgPageExtractionExtra,
  DwgSheetInventoryItem,
} from '../src/types/dwg.js';
import {
  diffFreeTextNotesForPair,
  runDwgDeterministicComparison,
} from '../src/services/dwg/dwgComparison.service.js';
import {
  DwgWorkspaceStore,
} from '../src/services/dwg/dwgWorkspace.store.js';
import { PdfValidationError } from '../src/services/gads/pdfInventory.service.js';
import type {
  DwgDiscoveryWorker,
  DwgExtractionWorker,
  DwgIngestWorker,
  DwgOverlayWorker,
  DwgRenderWorker,
} from '../src/services/dwg/dwgWorkers.service.js';

function makeSheet(
  pageNumber: number,
  originalFilename: string,
  healthStatus: DwgSheetInventoryItem['healthStatus'] = 'HEALTHY',
  healthWarnings: string[] = []
): DwgSheetInventoryItem {
  return {
    sheetIndex: pageNumber - 1,
    pageNumber,
    originalFilename,
    relativePath: originalFilename,
    storedDwgFilename: null,
    storedDxfFilename: `sheet_${String(pageNumber).padStart(4, '0')}.dxf`,
    sizeBytes: 1024,
    sourceFormat: 'DXF',
    dwgVersion: 'AC1024',
    layoutNames: [],
    insunits: 4,
    visibleTextCount: 50,
    vectorLineCount: 200,
    dimensionCount: 10,
    rasterUnderlayCount: 0,
    unresolvedXrefs: [],
    offSheetEntityCount: 0,
    frameSource: 'BLOCK:Border',
    healthStatus,
    healthWarnings,
    suspectedDuplicate: false,
    duplicateReason: null,
    thumbFilename: `page_${String(pageNumber).padStart(4, '0')}.png`,
    effectiveSkipped: false,
    manualOverride: null,
  };
}

function makeDiscovery(
  pageNumber: number,
  sheetCategory: GadPageDiscovery['sheetCategory'],
  sheetCode: string,
  elevatorIds: string[]
): GadPageDiscovery {
  return {
    pageNumber,
    sheetCategory,
    sheetCode,
    drawingNumber: `T-100-${sheetCode}`,
    revisionTag: 'R0',
    sheetPageLabel: `${pageNumber} (1)`,
    towerOrGroupTags: [],
    equipmentRaw: elevatorIds.join(', '),
    elevatorIds,
    similarToRules: [],
    exceptionNotes: [],
    sourceMethod: 'NATIVE_AND_SHX',
    confidence: 0.95,
    reasons: [],
    subViews: sheetCategory === 'G_SHEET' ? ['TECH_SPEC_TABLE'] : ['LIFT_SECTION_VIEW'],
    discoveryMode: 'TITLE_BLOCK_CONVENTION',
  };
}

describe('DWG comparison integrator & isolated DwgWorkspaceStore', () => {
  it('diffs free-text notes (exact removal, Jaccard MODIFIED, added/removed) and flags CAD safety signals as REQUIRES_ENGINEERING_REVIEW', () => {
    const pair: GadSheetPairMapping = {
      pairId: 'pair-1',
      pairKind: 'EXACT_SHEET_MATCH',
      sheetCategory: 'I_SHEET',
      label: 'I-1',
      slPageNumbers: [1],
      approvedPageNumbers: [1],
      coveredElevators: ['PE01'],
      resolutionStatus: 'CONFIRMED',
      notes: '',
    };

    const slExtras: DwgPageExtractionExtra[] = [
      {
        pageNumber: 1,
        dimensionOverrides: [],
        revClouds: [],
        freeTextNotes: [
          { text: 'Standard pit ladder required on left wall.', rectNorm: [0.1, 0.1, 0.3, 0.15], layer: 'TEXT' },
          { text: 'Provide one additional landing door transom beam above floor.', rectNorm: [0.1, 0.2, 0.4, 0.25], layer: 'TEXT' },
          { text: 'Removed legacy inspection hatch note.', rectNorm: [0.1, 0.3, 0.4, 0.35], layer: 'TEXT' },
        ],
        healthStatus: 'HEALTHY',
        healthWarnings: [],
      },
    ];
    const approvedExtras: DwgPageExtractionExtra[] = [
      {
        pageNumber: 1,
        dimensionOverrides: [
          {
            signalId: 'dim_ovr_approved_p1_0',
            slot: 'approved',
            pageNumber: 1,
            sheetCode: 'I-1',
            rawText: '4550 PH',
            displayedValue: 4550,
            measuredValue: 4600,
            deltaMm: -50,
            dimCode: 'PH',
            rectNorm: [0.2, 0.7, 0.25, 0.75],
            layer: 'DIM',
          },
        ],
        revClouds: [
          {
            signalId: 'revcloud_approved_p1_0',
            slot: 'approved',
            pageNumber: 1,
            sheetCode: 'I-1',
            rectNorm: [0.5, 0.5, 0.7, 0.6],
            locationLabel: 'Middle-Center',
            enclosedTexts: ['REVISED PIT DOOR'],
            layer: 'REV',
          },
        ],
        freeTextNotes: [
          { text: 'standard pit ladder required on left wall', rectNorm: [0.1, 0.1, 0.3, 0.15], layer: 'TEXT' },
          { text: 'Provide two additional landing door transom beam above floor.', rectNorm: [0.1, 0.2, 0.4, 0.25], layer: 'TEXT' },
          { text: 'Customer requested extra HLI at ground lobby.', rectNorm: [0.4, 0.3, 0.6, 0.35], layer: 'TEXT' },
        ],
        healthStatus: 'UNRESOLVED_XREF',
        healthWarnings: ['Unresolved external reference(s): missing_bg.dwg'],
      },
    ];

    const noteDiffs = diffFreeTextNotesForPair(pair, slExtras, approvedExtras, 'I-1');
    assert.equal(noteDiffs.length, 3);
    assert.ok(noteDiffs.some((d) => d.changeKind === 'MODIFIED' && d.approvedText?.includes('two additional')));
    assert.ok(noteDiffs.some((d) => d.changeKind === 'REMOVED_FROM_SL' && d.slText?.includes('legacy inspection hatch')));
    assert.ok(noteDiffs.some((d) => d.changeKind === 'ADDED_IN_APPROVED' && d.approvedText?.includes('extra HLI')));

    const result = runDwgDeterministicComparison({
      mapping: {
        version: 1,
        locked: true,
        generatedAt: new Date().toISOString(),
        lockedAt: new Date().toISOString(),
        elevators: [
          {
            elevatorId: 'PE01',
            slPages: [1],
            approvedPages: [1],
            status: 'MATCHED',
            similarToElevatorId: null,
          },
        ],
        sheetPairs: [pair],
      },
      extraction: {
        version: 1,
        mappingVersion: 1,
        extractedAt: new Date().toISOString(),
        slPages: [
          {
            slot: 'slPdf',
            pageNumber: 1,
            sheetCategory: 'I_SHEET',
            sheetCode: 'I-1',
            extractionMethod: 'NATIVE_TEXT',
            specParams: [],
            dimensionCallouts: [],
            floorCharts: [],
            digitalAnnotations: [],
            warnings: [],
          },
        ],
        approvedPages: [
          {
            slot: 'approvedPdf',
            pageNumber: 1,
            sheetCategory: 'I_SHEET',
            sheetCode: 'I-1',
            extractionMethod: 'NATIVE_TEXT',
            specParams: [],
            dimensionCallouts: [],
            floorCharts: [],
            digitalAnnotations: [],
            warnings: [],
          },
        ],
        slCadExtras: slExtras,
        approvedCadExtras: approvedExtras,
        summary: {
          extractedAt: new Date().toISOString(),
          mappingVersion: 1,
          slPagesExtracted: 1,
          approvedPagesExtracted: 1,
          specParamCount: 0,
          dimensionCalloutCount: 0,
          floorChartCount: 0,
          digitalAnnotationCount: 0,
        },
      },
      slDiscovery: [makeDiscovery(1, 'I_SHEET', 'I-1', ['PE01'])],
      approvedDiscovery: [makeDiscovery(1, 'I_SHEET', 'I-1', ['PE01'])],
      slSheets: [makeSheet(1, 'SL_I1.dxf')],
      approvedSheets: [makeSheet(1, 'APP_I1.dxf', 'UNRESOLVED_XREF', ['Missing xref'])],
    });

    assert.equal(result.cadSignals.dimensionOverrides.length, 1);
    assert.equal(result.cadSignals.revClouds.length, 1);
    assert.equal(result.cadSignals.healthAlerts.length, 1);
    assert.equal(result.cadSignals.noteDiffs.length, 0);
    assert.equal(result.findings.filter((f) => f.parameterKey === 'dwg_note_diff').length, 0);
    assert.equal(result.findingCounts.supplyLineImpact, 0);
    assert.equal(result.ms2Verdict, 'REQUIRES_REVIEW');

    const ovrFinding = result.findings.find((f) => f.parameterKey === 'dwg_dimension_override');
    const rcFinding = result.findings.find((f) => f.parameterKey === 'dwg_revcloud');
    const healthFinding = result.findings.find((f) => f.parameterKey === 'dwg_sheet_health');
    assert.equal(ovrFinding?.classification, 'REQUIRES_ENGINEERING_REVIEW');
    assert.equal(rcFinding?.classification, 'REQUIRES_ENGINEERING_REVIEW');
    assert.equal(healthFinding?.classification, 'REQUIRES_ENGINEERING_REVIEW');
    assert.ok(result.findingCounts.requiresReview >= 3);
    assert.ok(result.actionSummary);
  });

  it('supports isolated CRUD, path-traversal rejection, ingest invalidation, duplicate override, sign-off verdict transition, and cached renders', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-store-test-'));
    const prevEnv = process.env.DWG_WORKSPACES_DIR;
    process.env.DWG_WORKSPACES_DIR = tempRoot;
    try {
      const store = new DwgWorkspaceStore();
      assert.equal(store.baseDir, path.resolve(tempRoot));

      // Reject path-traversal project IDs
      await assert.rejects(() => store.getProject('../escape'), /Project identifier/i);
      await assert.rejects(() => store.getProject('BAD!ID'), /Project identifier/i);

      // Create & list
      const created = await store.createProject({
        projectName: 'Tower 1 DWG Test',
        towerOrScope: 'T1',
        declaredRoster: { expectedCount: 1, declaredNames: ['PE01'] },
      });
      const list = await store.listProjects();
      assert.equal(list.length, 1);
      assert.equal(list[0]!.projectId, created.projectId);

      // Stub workers
      const ingestWorker: DwgIngestWorker = {
        async ingestSlot(input) {
          await fs.mkdir(input.outDxfDir, { recursive: true });
          await fs.mkdir(input.outThumbsDir, { recursive: true });
          await fs.writeFile(path.join(input.outDxfDir, 'sheet_0001.dxf'), 'DXF1', 'utf8');
          await fs.writeFile(path.join(input.outDxfDir, 'sheet_0002.dxf'), 'DXF2', 'utf8');
          await fs.writeFile(path.join(input.outThumbsDir, 'page_0001.png'), 'PNG1', 'utf8');
          return {
            uploadKind: 'MULTI_FILE',
            totalFilesReceived: 2,
            activeSheetCount: 2,
            ignoredFiles: [],
            sheets: [
              makeSheet(1, 'T1-G-1.dxf'),
              makeSheet(2, 'T1-G-1 - Copy.dxf'),
            ],
          };
        },
      };

      const discoveryWorker: DwgDiscoveryWorker = {
        async discover(input) {
          if (input.mode === 'G_SHEETS_ONLY') {
            return {
              scan: {
                totalActivePagesChecked: 1,
                gSheetPages: [
                  {
                    pageNumber: 1,
                    sheetCode: 'G-1',
                    drawingNumber: 'T-100-G-1',
                    equipmentRaw: 'PE01',
                    detectedElevators: ['PE01'],
                    sapByElevator: {},
                    similarToCoveredElevators: [],
                    sourceMethod: 'NATIVE_AND_SHX',
                    confidence: 0.95,
                  },
                ],
                detectedElevators: ['PE01'],
                sapByElevator: {},
                warnings: [],
              },
            };
          }
          return {
            pages: input.sheets.map((s) => makeDiscovery(s.pageNumber, 'G_SHEET', 'G-1', ['PE01'])),
          };
        },
      };

      const extractionWorker: DwgExtractionWorker = {
        async extract(input) {
          return {
            slPages: input.slSheets.map((s) => ({
              slot: 'slPdf' as const,
              pageNumber: s.pageNumber,
              sheetCategory: s.sheetCategory,
              sheetCode: s.sheetCode,
              extractionMethod: 'NATIVE_TEXT' as const,
              specParams: [],
              dimensionCallouts: [],
              floorCharts: [],
              digitalAnnotations: [],
              warnings: [],
            })),
            approvedPages: input.approvedSheets.map((s) => ({
              slot: 'approvedPdf' as const,
              pageNumber: s.pageNumber,
              sheetCategory: s.sheetCategory,
              sheetCode: s.sheetCode,
              extractionMethod: 'NATIVE_TEXT' as const,
              specParams: [],
              dimensionCallouts: [],
              floorCharts: [],
              digitalAnnotations: [],
              warnings: [],
            })),
            slCadExtras: input.slSheets.map((s) => ({
              pageNumber: s.pageNumber,
              dimensionOverrides: [],
              revClouds: [],
              freeTextNotes: [],
              healthStatus: 'HEALTHY' as const,
              healthWarnings: [],
            })),
            approvedCadExtras: input.approvedSheets.map((s) => ({
              pageNumber: s.pageNumber,
              dimensionOverrides: [
                {
                  signalId: `ovr_p${s.pageNumber}`,
                  slot: 'approved' as const,
                  pageNumber: s.pageNumber,
                  sheetCode: s.sheetCode,
                  rawText: '4550 PH',
                  displayedValue: 4550,
                  measuredValue: 4600,
                  deltaMm: -50,
                  dimCode: 'PH',
                  rectNorm: [0.2, 0.2, 0.3, 0.3],
                  layer: 'DIM',
                },
              ],
              revClouds: [],
              freeTextNotes: [],
              healthStatus: 'HEALTHY' as const,
              healthWarnings: [],
            })),
          };
        },
      };

      const dummySrc = path.join(tempRoot, 'upload.dxf');
      await fs.writeFile(dummySrc, '0\nSECTION\n2\nHEADER\n0\nENDSEC\n0\nEOF\n', 'utf8');

      // Upload SL then Approved -> stage transitions UPLOADED -> TRIAGED
      const afterSl = await store.uploadSlotBundle(
        created.projectId,
        'slDwg',
        [{ tempPath: dummySrc, originalName: 'sl.dxf' }],
        'MULTI_FILE',
        'sl.dxf',
        ingestWorker
      );
      assert.equal(afterSl.stage, 'FILES_UPLOADED');

      const afterApp = await store.uploadSlotBundle(
        created.projectId,
        'approvedDwg',
        [{ tempPath: dummySrc, originalName: 'app.dxf' }],
        'MULTI_FILE',
        'app.dxf',
        ingestWorker
      );
      assert.equal(afterApp.stage, 'TRIAGED');

      // SKIP duplicate sheet 2 -> activeSheetCount becomes 1
      const afterSkip = await store.updateSheetOverride(created.projectId, {
        slot: 'slDwg',
        pageNumber: 2,
        manualOverride: 'SKIP',
      });
      assert.equal(afterSkip.files.slDwg?.activeSheetCount, 1);

      // Re-INCLUDE sheet 2 -> activeSheetCount becomes 2
      const afterInclude = await store.updateSheetOverride(created.projectId, {
        slot: 'slDwg',
        pageNumber: 2,
        manualOverride: 'INCLUDE',
      });
      assert.equal(afterInclude.files.slDwg?.activeSheetCount, 2);

      // Skip duplicates on both slots cleanly before roster/discovery/analysis
      await store.updateSheetOverride(created.projectId, {
        slot: 'slDwg',
        pageNumber: 2,
        manualOverride: 'SKIP',
      });
      await store.updateSheetOverride(created.projectId, {
        slot: 'approvedDwg',
        pageNumber: 2,
        manualOverride: 'SKIP',
      });

      // Roster scan & confirm
      const scanRes = await store.scanGSheetsForRoster(created.projectId, discoveryWorker);
      assert.equal(scanRes.rosterVerification.items.length, 1);
      const confirmed = await store.confirmRoster(created.projectId, [
        { itemId: scanRes.rosterVerification.items[0]!.itemId, decision: 'APPROVED_SCANNED' },
      ]);
      assert.equal(confirmed.rosterVerification?.status, 'CONFIRMED');

      // Discover + propose + lock mapping
      const { mapping } = await store.discoverAndProposeMapping(created.projectId, discoveryWorker);
      assert.ok(mapping.sheetPairs.length >= 1);
      const locked = await store.saveMapping(created.projectId, { ...mapping, locked: true });
      assert.equal(locked.project.stage, 'MAPPED');

      // Analyze -> COMPARED with REQUIRES_REVIEW from dimensionOverride
      const analyzed = await store.analyzeProject(created.projectId, extractionWorker);
      assert.equal(analyzed.project.stage, 'COMPARED');
      assert.equal(analyzed.results.ms2Verdict, 'REQUIRES_REVIEW');
      assert.equal(analyzed.project.cadSignalSummary?.dimensionOverrides, 1);

      // Sign-off override as CONFIRMED_SL_IMPACT -> verdict becomes BLOCKED
      const ovrFinding = analyzed.results.findings.find(
        (f) => f.parameterKey === 'dwg_dimension_override'
      );
      assert.ok(ovrFinding);
      const signedOff = await store.updateFindingSignOff(
        created.projectId,
        ovrFinding.findingId,
        { decision: 'CONFIRMED_SL_IMPACT', comment: 'Confirmed headroom change' }
      );
      assert.equal(signedOff.results.ms2Verdict, 'BLOCKED');

      // Re-uploading SL invalidates roster, mapping, extraction, results
      const reuploaded = await store.uploadSlotBundle(
        created.projectId,
        'slDwg',
        [{ tempPath: dummySrc, originalName: 'sl-v2.dxf' }],
        'MULTI_FILE',
        'sl-v2.dxf',
        ingestWorker
      );
      assert.equal(reuploaded.ms2Verdict, 'PENDING');
      assert.equal(reuploaded.mappingSummary, undefined);
      assert.equal(await store.getResults(created.projectId), null);
      assert.equal(await store.getMapping(created.projectId), null);

      // Out-of-bounds pageNumber rejected
      await assert.rejects(
        () => store.resolveThumbnailPath(created.projectId, 'sl', 0, 'raw'),
        /Invalid page number/i
      );
      const thumbPath = await store.resolveThumbnailPath(created.projectId, 'sl', 1, 'raw');
      assert.ok(thumbPath && thumbPath.endsWith('page_0001.png'));

      // Concurrent Hi-Res and Overlay caching + deduplication
      let renderCalls = 0;
      const renderWorker: DwgRenderWorker = {
        async renderPage(input) {
          renderCalls += 1;
          await new Promise((r) => setTimeout(r, 25));
          await fs.writeFile(input.outPngPath, 'HIRES', 'utf8');
          return { width: 2200, height: 1554, outputPath: input.outPngPath };
        },
      };
      const [hr1, hr2] = await Promise.all([
        store.ensureHiResPageImage(created.projectId, 'sl', 1, renderWorker),
        store.ensureHiResPageImage(created.projectId, 'sl', 1, renderWorker),
      ]);
      assert.equal(renderCalls, 1);
      assert.equal(hr1, hr2);
      assert.equal(await store.ensureHiResPageImage(created.projectId, 'sl', 1, renderWorker), hr1);
      assert.equal(renderCalls, 1);

      let overlayCalls = 0;
      const overlayWorker: DwgOverlayWorker = {
        async renderOverlay(input) {
          overlayCalls += 1;
          await new Promise((r) => setTimeout(r, 25));
          await fs.writeFile(input.outPngPath, 'OVERLAY', 'utf8');
          return {
            width: 2200,
            height: 1554,
            samePixels: 100,
            onlySlPixels: 10,
            onlyApprovedPixels: 10,
            diffRatio: 0.17,
          };
        },
      };
      const [ov1, ov2] = await Promise.all([
        store.ensureOverlayImage(created.projectId, 1, 1, overlayWorker),
        store.ensureOverlayImage(created.projectId, 1, 1, overlayWorker),
      ]);
      assert.equal(overlayCalls, 1);
      assert.equal(ov1, ov2);

      // Delete cleans workspace completely
      assert.equal(await store.deleteProject(created.projectId), true);
      assert.equal(await store.getProject(created.projectId), null);
      assert.equal(await store.deleteProject(created.projectId), false);
    } finally {
      if (prevEnv === undefined) {
        delete process.env.DWG_WORKSPACES_DIR;
      } else {
        process.env.DWG_WORKSPACES_DIR = prevEnv;
      }
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  });

  it('invalidates downstream state and transitions roster stages accurately (VER-014)', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-ver014-'));
    const store = new DwgWorkspaceStore(tempRoot);
    try {
      const created = await store.createProject({
        projectName: 'Roster Stage Transition',
        declaredRoster: { expectedCount: 1, declaredNames: ['PE01'] },
      });

      const ingestWorker: DwgIngestWorker = {
        async ingestSlot(input) {
          await fs.mkdir(input.outDxfDir, { recursive: true });
          await fs.mkdir(input.outThumbsDir, { recursive: true });
          await fs.writeFile(path.join(input.outDxfDir, 'sheet_0001.dxf'), 'DXF1', 'utf8');
          await fs.writeFile(path.join(input.outThumbsDir, 'page_0001.png'), 'PNG1', 'utf8');
          return {
            uploadKind: 'MULTI_FILE',
            totalFilesReceived: 1,
            activeSheetCount: 1,
            ignoredFiles: [],
            sheets: [makeSheet(1, 'T1-G-1.dxf')],
          };
        },
      };
      const discoveryWorker: DwgDiscoveryWorker = {
        async discover(input) {
          if (input.mode === 'G_SHEETS_ONLY') {
            return {
              scan: {
                totalActivePagesChecked: 1,
                gSheetPages: [
                  {
                    pageNumber: 1,
                    sheetCode: 'G-1',
                    drawingNumber: 'T-100-G-1',
                    equipmentRaw: 'PE01',
                    detectedElevators: ['PE01'],
                    sapByElevator: {},
                    similarToCoveredElevators: [],
                    sourceMethod: 'NATIVE_AND_SHX',
                    confidence: 0.95,
                  },
                ],
                detectedElevators: ['PE01'],
                sapByElevator: {},
                warnings: [],
              },
            };
          }
          return { pages: [makeDiscovery(1, 'G_SHEET', 'G-1', ['PE01'])] };
        },
      };
      const extractionWorker: DwgExtractionWorker = {
        async extract(input) {
          return {
            slPages: input.slSheets.map((s) => ({
              slot: 'slPdf' as const,
              pageNumber: s.pageNumber,
              sheetCategory: s.sheetCategory,
              sheetCode: s.sheetCode,
              extractionMethod: 'NATIVE_TEXT' as const,
              specParams: [],
              dimensionCallouts: [],
              floorCharts: [],
              digitalAnnotations: [],
              warnings: [],
            })),
            approvedPages: input.approvedSheets.map((s) => ({
              slot: 'approvedPdf' as const,
              pageNumber: s.pageNumber,
              sheetCategory: s.sheetCategory,
              sheetCode: s.sheetCode,
              extractionMethod: 'NATIVE_TEXT' as const,
              specParams: [],
              dimensionCallouts: [],
              floorCharts: [],
              digitalAnnotations: [],
              warnings: [],
            })),
            slCadExtras: [],
            approvedCadExtras: [],
          };
        },
      };

      const dummySrc = path.join(tempRoot, 'upload.dxf');
      await fs.writeFile(dummySrc, 'DXF', 'utf8');
      await store.uploadSlotBundle(created.projectId, 'slDwg', [{ tempPath: dummySrc, originalName: 'sl.dxf' }], 'MULTI_FILE', 'sl.dxf', ingestWorker);
      await store.uploadSlotBundle(created.projectId, 'approvedDwg', [{ tempPath: dummySrc, originalName: 'app.dxf' }], 'MULTI_FILE', 'app.dxf', ingestWorker);

      const scan1 = await store.scanGSheetsForRoster(created.projectId, discoveryWorker);
      assert.equal(scan1.project.stage, 'ROSTER_PENDING');
      const conf1 = await store.confirmRoster(created.projectId, [
        { itemId: scan1.rosterVerification.items[0]!.itemId, decision: 'APPROVED_SCANNED' },
      ]);
      assert.equal(conf1.stage, 'ROSTER_CONFIRMED');

      const { mapping } = await store.discoverAndProposeMapping(created.projectId, discoveryWorker);
      await store.saveMapping(created.projectId, { ...mapping, locked: true });
      const analyzed = await store.analyzeProject(created.projectId, extractionWorker);
      assert.equal(analyzed.project.stage, 'COMPARED');
      assert.ok(analyzed.project.files.slDwg?.discovery);
      assert.ok(analyzed.project.files.approvedDwg?.discovery);

      // Re-scanning on a COMPARED project transitions to ROSTER_PENDING and clears stale state
      const scan2 = await store.scanGSheetsForRoster(created.projectId, discoveryWorker);
      assert.equal(scan2.project.stage, 'ROSTER_PENDING');
      assert.equal(scan2.project.files.slDwg?.discovery, undefined);
      assert.equal(scan2.project.files.approvedDwg?.discovery, undefined);
      assert.equal(scan2.project.discoverySummary, undefined);
      assert.equal(scan2.project.mappingSummary, undefined);
      assert.equal(scan2.project.extractionSummary, undefined);
      assert.equal(scan2.project.cadSignalSummary, undefined);
      assert.equal(scan2.project.ms2Verdict, 'PENDING');
      assert.equal(await store.getMapping(created.projectId), null);
      assert.equal(await store.getResults(created.projectId), null);

      const conf2 = await store.confirmRoster(created.projectId, [
        { itemId: scan2.rosterVerification.items[0]!.itemId, decision: 'APPROVED_SCANNED' },
      ]);
      assert.equal(conf2.stage, 'ROSTER_CONFIRMED');
      assert.equal(conf2.files.slDwg?.discovery, undefined);
      assert.equal(conf2.files.approvedDwg?.discovery, undefined);

      // updateDeclaredRoster also clears discovery
      await store.discoverAndProposeMapping(created.projectId, discoveryWorker);
      const afterRosterUpdate = await store.updateDeclaredRoster(created.projectId, {
        expectedCount: 2,
        declaredNames: ['PE01', 'PE02'],
      });
      assert.equal(afterRosterUpdate.files.slDwg?.discovery, undefined);
      assert.equal(afterRosterUpdate.files.approvedDwg?.discovery, undefined);
      assert.equal(afterRosterUpdate.stage, 'TRIAGED');
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  });

  it('validates saveMapping inputs and promotes PROPOSED unmatched SL to FLAGGED_MISSING on lock (VER-015)', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-ver015-'));
    const store = new DwgWorkspaceStore(tempRoot);
    try {
      const created = await store.createProject({ projectName: 'SaveMapping Validation' });
      const now = new Date().toISOString();
      const baseMapping = {
        version: 1,
        locked: false,
        generatedAt: now,
        lockedAt: null,
        elevators: [
          {
            elevatorId: 'PE01',
            inSl: true,
            inApproved: false,
            status: 'SL_ONLY' as const,
            similarToElevatorId: null,
            notes: '',
          },
        ],
        sheetPairs: [
          {
            pairId: 'p1',
            pairKind: 'UNMATCHED_SL_SHEET' as const,
            sheetCategory: 'G_SHEET' as const,
            label: 'G-1',
            slPageNumbers: [1],
            approvedPageNumbers: [],
            coveredElevators: ['pe01'],
            resolutionStatus: 'PROPOSED' as const,
            notes: '',
          },
        ],
      };

      // Reject pre-discovery save
      await assert.rejects(
        () => store.saveMapping(created.projectId, baseMapping),
        (err: unknown) => (err as { code?: string; httpStatus?: number }).code === 'DISCOVERY_NOT_RUN'
      );

      const ingestWorker: DwgIngestWorker = {
        async ingestSlot(input) {
          await fs.mkdir(input.outDxfDir, { recursive: true });
          await fs.mkdir(input.outThumbsDir, { recursive: true });
          await fs.writeFile(path.join(input.outDxfDir, 'sheet_0001.dxf'), 'DXF1', 'utf8');
          await fs.writeFile(path.join(input.outThumbsDir, 'page_0001.png'), 'PNG1', 'utf8');
          return {
            uploadKind: 'MULTI_FILE',
            totalFilesReceived: 1,
            activeSheetCount: 1,
            ignoredFiles: [],
            sheets: [makeSheet(1, 'T1-G-1.dxf')],
          };
        },
      };
      const discoveryWorker: DwgDiscoveryWorker = {
        async discover() {
          return { pages: [makeDiscovery(1, 'G_SHEET', 'G-1', ['PE01'])] };
        },
      };
      const dummySrc = path.join(tempRoot, 'upload.dxf');
      await fs.writeFile(dummySrc, 'DXF', 'utf8');
      await store.uploadSlotBundle(created.projectId, 'slDwg', [{ tempPath: dummySrc, originalName: 'sl.dxf' }], 'MULTI_FILE', 'sl.dxf', ingestWorker);
      await store.uploadSlotBundle(created.projectId, 'approvedDwg', [{ tempPath: dummySrc, originalName: 'app.dxf' }], 'MULTI_FILE', 'app.dxf', ingestWorker);
      await store.discoverAndProposeMapping(created.projectId, discoveryWorker);

      // Out-of-range page numbers
      await assert.rejects(
        () =>
          store.saveMapping(created.projectId, {
            ...baseMapping,
            sheetPairs: [{ ...baseMapping.sheetPairs[0]!, slPageNumbers: [9] }],
          }),
        (err: unknown) => (err as { code?: string }).code === 'INVALID_MAPPING_PAGES'
      );

      // Duplicate pairId
      await assert.rejects(
        () =>
          store.saveMapping(created.projectId, {
            ...baseMapping,
            sheetPairs: [
              baseMapping.sheetPairs[0]!,
              { ...baseMapping.sheetPairs[0]!, label: 'G-1 dup' },
            ],
          }),
        (err: unknown) => (err as { code?: string }).code === 'INVALID_MAPPING_INPUT'
      );

      // Self-referential similarToElevatorId
      await assert.rejects(
        () =>
          store.saveMapping(created.projectId, {
            ...baseMapping,
            elevators: [{ ...baseMapping.elevators[0]!, similarToElevatorId: 'pe01' }],
          }),
        (err: unknown) => (err as { code?: string }).code === 'INVALID_MAPPING_INPUT'
      );

      // Lock promotes PROPOSED unmatched SL -> FLAGGED_MISSING and emits unmatched_sl_sheet in comparison
      const locked = await store.saveMapping(created.projectId, { ...baseMapping, locked: true });
      assert.equal(locked.mapping.sheetPairs[0]!.resolutionStatus, 'FLAGGED_MISSING');
      assert.deepEqual(locked.mapping.sheetPairs[0]!.coveredElevators, ['PE01']);

      const emptyExtraction: DwgExtractionWorker = {
        async extract() {
          return { slPages: [], approvedPages: [], slCadExtras: [], approvedCadExtras: [] };
        },
      };
      const analyzed = await store.analyzeProject(created.projectId, emptyExtraction);
      assert.ok(analyzed.results.findings.some((f) => f.parameterKey === 'unmatched_sl_sheet'));
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  });

  it('classifies MODIFIED free-text note using strictest MS2 severity across both SL and Approved (VER-022)', () => {
    const pair: GadSheetPairMapping = {
      pairId: 'pair-mod',
      pairKind: 'EXACT_MATCH',
      sheetCategory: 'I_SHEET',
      label: 'I-1',
      slPageNumbers: [1],
      approvedPageNumbers: [1],
      coveredElevators: ['PE01'],
      resolutionStatus: 'CONFIRMED',
      notes: '',
    };

    const slExtras: DwgPageExtractionExtra[] = [
      {
        pageNumber: 1,
        dimensionOverrides: [],
        revClouds: [],
        freeTextNotes: [
          {
            text: 'Provide HLI indicator at ground floor lobby shaft wall.',
            rectNorm: [0.1, 0.1, 0.4, 0.2],
            layer: 'TEXT',
          },
        ],
        healthStatus: 'HEALTHY',
        healthWarnings: [],
      },
    ];
    const approvedExtras: DwgPageExtractionExtra[] = [
      {
        pageNumber: 1,
        dimensionOverrides: [],
        revClouds: [],
        freeTextNotes: [
          {
            text: 'Provide indicator at ground floor lobby shaft wall shifted 100mm by builder.',
            rectNorm: [0.1, 0.1, 0.4, 0.2],
            layer: 'TEXT',
          },
        ],
        healthStatus: 'HEALTHY',
        healthWarnings: [],
      },
    ];

    const noteDiffs = diffFreeTextNotesForPair(pair, slExtras, approvedExtras, 'I-1');
    assert.equal(noteDiffs.length, 1);
    assert.equal(noteDiffs[0]!.changeKind, 'MODIFIED');
    assert.equal(noteDiffs[0]!.classification, 'SUPPLY_LINE_IMPACT');
  });

  it('alerts on CONVERSION_FAILED unless manually skipped and rejects INCLUDE override with 400 (VER-025)', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-ver025-'));
    const store = new DwgWorkspaceStore(tempRoot);
    try {
      const failedSheet: DwgSheetInventoryItem = {
        ...makeSheet(1, 'broken.dwg', 'CONVERSION_FAILED', ['ODA failed']),
        storedDxfFilename: null,
        effectiveSkipped: true,
        manualOverride: null,
      };

      // Comparison emits health alert when effectiveSkipped=true & manualOverride=null
      const resUnacked = runDwgDeterministicComparison({
        mapping: {
          version: 1,
          locked: true,
          generatedAt: new Date().toISOString(),
          lockedAt: new Date().toISOString(),
          elevators: [],
          sheetPairs: [],
        },
        extraction: {
          version: 1,
          mappingVersion: 1,
          extractedAt: new Date().toISOString(),
          slPages: [],
          approvedPages: [],
          slCadExtras: [],
          approvedCadExtras: [],
          summary: {
            extractedAt: new Date().toISOString(),
            mappingVersion: 1,
            slPagesExtracted: 0,
            approvedPagesExtracted: 0,
            specParamCount: 0,
            dimensionCalloutCount: 0,
            floorChartCount: 0,
            digitalAnnotationCount: 0,
          },
        },
        slDiscovery: [],
        approvedDiscovery: [],
        slSheets: [failedSheet],
        approvedSheets: [],
      });
      assert.equal(resUnacked.cadSignals.healthAlerts.length, 1);
      assert.equal(resUnacked.cadSignals.healthAlerts[0]!.healthStatus, 'CONVERSION_FAILED');

      // Manual SKIP suppresses alert
      const resSkipped = runDwgDeterministicComparison({
        mapping: {
          version: 1,
          locked: true,
          generatedAt: new Date().toISOString(),
          lockedAt: new Date().toISOString(),
          elevators: [],
          sheetPairs: [],
        },
        extraction: {
          version: 1,
          mappingVersion: 1,
          extractedAt: new Date().toISOString(),
          slPages: [],
          approvedPages: [],
          slCadExtras: [],
          approvedCadExtras: [],
          summary: {
            extractedAt: new Date().toISOString(),
            mappingVersion: 1,
            slPagesExtracted: 0,
            approvedPagesExtracted: 0,
            specParamCount: 0,
            dimensionCalloutCount: 0,
            floorChartCount: 0,
            digitalAnnotationCount: 0,
          },
        },
        slDiscovery: [],
        approvedDiscovery: [],
        slSheets: [{ ...failedSheet, manualOverride: 'SKIP' }],
        approvedSheets: [],
      });
      assert.equal(resSkipped.cadSignals.healthAlerts.length, 0);

      // Store rejects INCLUDE on CONVERSION_FAILED with 400
      const created = await store.createProject({ projectName: 'Failed Sheet Override' });
      const ingestWorker: DwgIngestWorker = {
        async ingestSlot(input) {
          await fs.mkdir(input.outDxfDir, { recursive: true });
          await fs.mkdir(input.outThumbsDir, { recursive: true });
          return {
            uploadKind: 'MULTI_FILE',
            totalFilesReceived: 1,
            activeSheetCount: 0,
            ignoredFiles: [],
            sheets: [failedSheet],
          };
        },
      };
      const dummySrc = path.join(tempRoot, 'broken.dwg');
      await fs.writeFile(dummySrc, 'BAD', 'utf8');
      await store.uploadSlotBundle(created.projectId, 'slDwg', [{ tempPath: dummySrc, originalName: 'broken.dwg' }], 'MULTI_FILE', 'broken.dwg', ingestWorker);

      await assert.rejects(
        () =>
          store.updateSheetOverride(created.projectId, {
            slot: 'slDwg',
            pageNumber: 1,
            manualOverride: 'INCLUDE',
          }),
        (err: unknown) => {
          const e = err as { code?: string; httpStatus?: number };
          return e.code === 'CANNOT_INCLUDE_FAILED_SHEET' && e.httpStatus === 400;
        }
      );

      // Setting override to null keeps effectiveSkipped=true for CONVERSION_FAILED
      const afterNull = await store.updateSheetOverride(created.projectId, {
        slot: 'slDwg',
        pageNumber: 1,
        manualOverride: null,
      });
      assert.equal(afterNull.files.slDwg?.sheets[0]?.effectiveSkipped, true);
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  });

  it('survives corrupt workspace.json in listProjects, resolves coveredElevators fallback, skips omitted-only extraction, and keeps cadSignals on verifyTableRow split (VER-027)', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-ver027-'));
    const store = new DwgWorkspaceStore(tempRoot);
    try {
      // 1. listProjects skips corrupt workspace.json alongside valid workspace
      const valid = await store.createProject({ projectName: 'Valid Workspace' });
      const corruptDir = path.join(tempRoot, 'corrupt-workspace');
      await fs.mkdir(corruptDir, { recursive: true });
      await fs.writeFile(path.join(corruptDir, 'workspace.json'), '{not-valid-json', 'utf8');

      const projects = await store.listProjects();
      assert.equal(projects.length, 1);
      assert.equal(projects[0]!.projectId, valid.projectId);

      // 2. resolveElevatorIdsForPage falls back to mapping coveredElevators before GROUP
      const cmp = runDwgDeterministicComparison({
        mapping: {
          version: 1,
          locked: true,
          generatedAt: new Date().toISOString(),
          lockedAt: new Date().toISOString(),
          elevators: [],
          sheetPairs: [
            {
              pairId: 'p-cov',
              pairKind: 'EXACT_MATCH',
              sheetCategory: 'I_SHEET',
              label: 'I-1',
              slPageNumbers: [1],
              approvedPageNumbers: [1],
              coveredElevators: ['PE07'],
              resolutionStatus: 'CONFIRMED',
              notes: '',
            },
          ],
        },
        extraction: {
          version: 1,
          mappingVersion: 1,
          extractedAt: new Date().toISOString(),
          slPages: [],
          approvedPages: [],
          slCadExtras: [],
          approvedCadExtras: [
            {
              pageNumber: 1,
              dimensionOverrides: [
                {
                  signalId: 'ovr-cov',
                  slot: 'approved',
                  pageNumber: 1,
                  sheetCode: 'I-1',
                  rawText: '4550 PH',
                  displayedValue: 4550,
                  measuredValue: 4600,
                  deltaMm: -50,
                  dimCode: 'PH',
                  rectNorm: [0.1, 0.1, 0.2, 0.2],
                  layer: 'DIM',
                },
              ],
              revClouds: [],
              freeTextNotes: [],
              healthStatus: 'HEALTHY',
              healthWarnings: [],
            },
          ],
          summary: {
            extractedAt: new Date().toISOString(),
            mappingVersion: 1,
            slPagesExtracted: 0,
            approvedPagesExtracted: 0,
            specParamCount: 0,
            dimensionCalloutCount: 0,
            floorChartCount: 0,
            digitalAnnotationCount: 0,
          },
        },
        slDiscovery: [],
        approvedDiscovery: [],
        slSheets: [makeSheet(1, 'SL_I1.dxf')],
        approvedSheets: [makeSheet(1, 'APP_I1.dxf')],
      });
      const ovrFinding = cmp.findings.find((f) => f.parameterKey === 'dwg_dimension_override');
      assert.deepEqual(ovrFinding?.elevatorIds, ['PE07']);

      // 3. All INTENTIONALLY_OMITTED pairs -> 0 sheets sent to extractionWorker
      const ingestWorker: DwgIngestWorker = {
        async ingestSlot(input) {
          await fs.mkdir(input.outDxfDir, { recursive: true });
          await fs.mkdir(input.outThumbsDir, { recursive: true });
          await fs.writeFile(path.join(input.outDxfDir, 'sheet_0001.dxf'), 'DXF1', 'utf8');
          await fs.writeFile(path.join(input.outThumbsDir, 'page_0001.png'), 'PNG1', 'utf8');
          return {
            uploadKind: 'MULTI_FILE',
            totalFilesReceived: 1,
            activeSheetCount: 1,
            ignoredFiles: [],
            sheets: [makeSheet(1, 'T1-G-1.dxf')],
          };
        },
      };
      const discoveryWorker: DwgDiscoveryWorker = {
        async discover() {
          return { pages: [makeDiscovery(1, 'G_SHEET', 'G-1', ['PE01', 'PE02'])] };
        },
      };
      const dummySrc = path.join(tempRoot, 'upload.dxf');
      await fs.writeFile(dummySrc, 'DXF', 'utf8');
      await store.uploadSlotBundle(valid.projectId, 'slDwg', [{ tempPath: dummySrc, originalName: 'sl.dxf' }], 'MULTI_FILE', 'sl.dxf', ingestWorker);
      await store.uploadSlotBundle(valid.projectId, 'approvedDwg', [{ tempPath: dummySrc, originalName: 'app.dxf' }], 'MULTI_FILE', 'app.dxf', ingestWorker);
      const { mapping } = await store.discoverAndProposeMapping(valid.projectId, discoveryWorker);
      await store.saveMapping(valid.projectId, {
        ...mapping,
        locked: true,
        sheetPairs: mapping.sheetPairs.map((p) => ({
          ...p,
          resolutionStatus: 'INTENTIONALLY_OMITTED' as const,
        })),
      });

      let slExtractCount = -1;
      let appExtractCount = -1;
      const omitExtractWorker: DwgExtractionWorker = {
        async extract(input) {
          slExtractCount = input.slSheets.length;
          appExtractCount = input.approvedSheets.length;
          return { slPages: [], approvedPages: [], slCadExtras: [], approvedCadExtras: [] };
        },
      };
      await store.analyzeProject(valid.projectId, omitExtractWorker);
      assert.equal(slExtractCount, 0);
      assert.equal(appExtractCount, 0);

      // 4. verifyTableRow multi-lift split preserves cadSignals and updates findingCounts/actionSummary
      await store.saveMapping(valid.projectId, { ...mapping, locked: true });
      const multiLiftExtractWorker: DwgExtractionWorker = {
        async extract(input) {
          return {
            slPages: input.slSheets.map((s) => ({
              slot: 'slPdf' as const,
              pageNumber: s.pageNumber,
              sheetCategory: s.sheetCategory,
              sheetCode: s.sheetCode,
              extractionMethod: 'NATIVE_TEXT' as const,
              specParams: [
                {
                  parameterName: 'Rated load',
                  canonicalKey: 'rated_load',
                  component: 'Technical Specification',
                  elevatorScope: ['PE01', 'PE02'],
                  rawValue: '1000 kg',
                  numericValue: 1000,
                  unit: 'kg',
                  sourcePage: s.pageNumber,
                  sourceRegion: 'SPEC_TABLE' as const,
                  extractionMethod: 'NATIVE_TEXT' as const,
                  confidence: 1,
                  verificationStatus: 'VERIFIED' as const,
                  sourceView: 'TECH_SPEC_TABLE' as const,
                },
              ],
              dimensionCallouts: [],
              floorCharts: [],
              digitalAnnotations: [],
              warnings: [],
            })),
            approvedPages: input.approvedSheets.map((s) => ({
              slot: 'approvedPdf' as const,
              pageNumber: s.pageNumber,
              sheetCategory: s.sheetCategory,
              sheetCode: s.sheetCode,
              extractionMethod: 'NATIVE_TEXT' as const,
              specParams: [
                {
                  parameterName: 'Rated load',
                  canonicalKey: 'rated_load',
                  component: 'Technical Specification',
                  elevatorScope: ['PE01', 'PE02'],
                  rawValue: '1250 kg',
                  numericValue: 1250,
                  unit: 'kg',
                  sourcePage: s.pageNumber,
                  sourceRegion: 'SPEC_TABLE' as const,
                  extractionMethod: 'NATIVE_TEXT' as const,
                  confidence: 1,
                  verificationStatus: 'VERIFIED' as const,
                  sourceView: 'TECH_SPEC_TABLE' as const,
                },
              ],
              dimensionCallouts: [],
              floorCharts: [],
              digitalAnnotations: [],
              warnings: [],
            })),
            slCadExtras: [],
            approvedCadExtras: [
              {
                pageNumber: 1,
                dimensionOverrides: [
                  {
                    signalId: 'ovr-split',
                    slot: 'approved',
                    pageNumber: 1,
                    sheetCode: 'G-1',
                    rawText: '4550 PH',
                    displayedValue: 4550,
                    measuredValue: 4600,
                    deltaMm: -50,
                    dimCode: 'PH',
                    rectNorm: [0.2, 0.2, 0.3, 0.3],
                    layer: 'DIM',
                  },
                ],
                revClouds: [],
                freeTextNotes: [],
                healthStatus: 'HEALTHY',
                healthWarnings: [],
              },
            ],
          };
        },
      };

      const analyzed = await store.analyzeProject(valid.projectId, multiLiftExtractWorker);
      const pe01Table = analyzed.results.elevatorTables?.find((t) => t.elevatorId === 'PE01');
      const loadRow = pe01Table?.rows.find((r) => r.parameterKey === 'rated_load');
      assert.ok(loadRow);
      assert.ok(loadRow.linkedFindingId);
      const beforeSlCount = analyzed.results.findingCounts.supplyLineImpact;

      const verified = await store.verifyTableRow(valid.projectId, loadRow.rowId, {
        decision: 'CONFIRMED_LOCAL_ONLY',
        comment: 'Confirmed local for PE01 only',
      });
      assert.equal(verified.results.cadSignals.dimensionOverrides.length, 1);
      assert.equal(verified.results.cadSignals.dimensionOverrides[0]!.signalId, 'ovr-split');
      const splitFinding = verified.results.findings.find((f) => f.findingId.endsWith('--PE01'));
      assert.ok(splitFinding);
      assert.deepEqual(splitFinding.elevatorIds, ['PE01']);
      assert.equal(splitFinding.signOff?.effectiveClassification, 'LOCAL_CONSTRUCTION_ONLY');
      const remainingFinding = verified.results.findings.find(
        (f) => f.findingId === loadRow.linkedFindingId
      );
      assert.deepEqual(remainingFinding?.elevatorIds, ['PE02']);
      assert.equal(verified.results.findingCounts.supplyLineImpact, beforeSlCount);
      assert.equal(verified.results.findingCounts.localConstructionOnly, 1);
      assert.ok(verified.results.actionSummary);
      assert.equal(
        verified.project.findingCounts.supplyLineImpact,
        verified.results.findingCounts.supplyLineImpact
      );
      assert.equal(
        verified.project.findingCounts.localConstructionOnly,
        verified.results.findingCounts.localConstructionOnly
      );
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  });

  it('REV-026: prefers human-verified mapping pair coveredElevators over raw discovery elevatorIds for CAD signals', () => {
    const result = runDwgDeterministicComparison({
      mapping: {
        version: 1,
        locked: true,
        generatedAt: new Date().toISOString(),
        lockedAt: new Date().toISOString(),
        elevators: [
          { elevatorId: 'PE01', inSl: true, inApproved: true, status: 'MATCHED', similarToElevatorId: null, notes: '' },
          { elevatorId: 'PE02', inSl: true, inApproved: true, status: 'MATCHED', similarToElevatorId: null, notes: '' },
        ],
        sheetPairs: [
          {
            pairId: 'pair-human',
            pairKind: 'EXACT_MATCH',
            sheetCategory: 'I_SHEET',
            label: 'I-1',
            slPageNumbers: [1],
            approvedPageNumbers: [1],
            coveredElevators: ['PE02'],
            resolutionStatus: 'CONFIRMED',
            notes: 'Human-corrected assignment',
          },
        ],
      },
      extraction: {
        version: 1,
        mappingVersion: 1,
        extractedAt: new Date().toISOString(),
        slPages: [],
        approvedPages: [],
        slCadExtras: [],
        approvedCadExtras: [
          {
            pageNumber: 1,
            dimensionOverrides: [
              {
                signalId: 'ovr-rev026',
                slot: 'approved',
                pageNumber: 1,
                sheetCode: 'I-1',
                rawText: '4550 PH',
                displayedValue: 4550,
                measuredValue: 4600,
                deltaMm: -50,
                dimCode: 'PH',
                rectNorm: [0.2, 0.2, 0.3, 0.3],
                layer: 'DIM',
              },
            ],
            revClouds: [
              {
                signalId: 'rc-rev026',
                slot: 'approved',
                pageNumber: 1,
                sheetCode: 'I-1',
                rectNorm: [0.5, 0.5, 0.6, 0.6],
                locationLabel: 'Middle-Center',
                enclosedTexts: ['CHECK'],
                layer: 'REV',
              },
            ],
            freeTextNotes: [],
            healthStatus: 'UNRESOLVED_XREF',
            healthWarnings: ['Missing xref'],
          },
        ],
        summary: {
          extractedAt: new Date().toISOString(),
          mappingVersion: 1,
          slPagesExtracted: 0,
          approvedPagesExtracted: 0,
          specParamCount: 0,
          dimensionCalloutCount: 0,
          floorChartCount: 0,
          digitalAnnotationCount: 0,
        },
      },
      slDiscovery: [makeDiscovery(1, 'I_SHEET', 'I-1', ['PE01'])],
      approvedDiscovery: [makeDiscovery(1, 'I_SHEET', 'I-1', ['PE01'])],
      slSheets: [makeSheet(1, 'SL_I1.dxf')],
      approvedSheets: [
        makeSheet(1, 'APP_I1.dxf', 'UNRESOLVED_XREF', ['Missing xref']),
        makeSheet(2, 'APP_CONV_FAIL.dxf', 'CONVERSION_FAILED', ['ODA failed']),
      ],
    });

    const ovr = result.findings.find((f) => f.parameterKey === 'dwg_dimension_override');
    const rc = result.findings.find((f) => f.parameterKey === 'dwg_revcloud');
    const health = result.findings.find(
      (f) => f.parameterKey === 'dwg_sheet_health' && f.approvedPageNumber === 1
    );
    const unmappedHealth = result.findings.find(
      (f) => f.parameterKey === 'dwg_sheet_health' && f.approvedPageNumber === 2
    );
    assert.deepEqual(ovr?.elevatorIds, ['PE02']);
    assert.deepEqual(rc?.elevatorIds, ['PE02']);
    assert.deepEqual(health?.elevatorIds, ['PE02']);
    assert.deepEqual(unmappedHealth?.elevatorIds, ['GROUP']);
  });

  it('FIX-06: reconciles pairKind on saveMapping, syncs elevatorTables on updateFindingSignOff, blocks empty-mapping extraction, skips partial workspace.json, and omits unused crops/ (REV-010, REV-011, REV-027, REV-032)', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-fix06-'));
    const store = new DwgWorkspaceStore(tempRoot);
    try {
      // REV-032: listProjects skips partial JSON {"projectId":"valid-id"} missing updatedAt
      const valid = await store.createProject({ projectName: 'Fix06 Workspace' });
      const partialDir = path.join(tempRoot, 'valid-id');
      await fs.mkdir(partialDir, { recursive: true });
      await fs.writeFile(
        path.join(partialDir, 'workspace.json'),
        JSON.stringify({ projectId: 'valid-id' }),
        'utf8'
      );
      const listed = await store.listProjects();
      assert.equal(listed.length, 1);
      assert.equal(listed[0]!.projectId, valid.projectId);

      // Seed both slots
      const dummySrc = path.join(tempRoot, 'upload.dxf');
      await fs.writeFile(dummySrc, 'DXF', 'utf8');
      const ingestWorker: DwgIngestWorker = {
        async ingestSlot(input) {
          await fs.mkdir(input.outDxfDir, { recursive: true });
          await fs.mkdir(input.outThumbsDir, { recursive: true });
          await fs.writeFile(path.join(input.outDxfDir, 'sheet_0001.dxf'), 'DXF1', 'utf8');
          await fs.writeFile(path.join(input.outThumbsDir, 'page_0001.png'), 'PNG1', 'utf8');
          return {
            uploadKind: 'MULTI_FILE',
            totalFilesReceived: 1,
            activeSheetCount: 1,
            ignoredFiles: [],
            sheets: [makeSheet(1, 'T1-G-1.dxf')],
          };
        },
      };
      const discoveryWorker: DwgDiscoveryWorker = {
        async discover() {
          return { pages: [makeDiscovery(1, 'G_SHEET', 'G-1', ['PE01'])] };
        },
      };
      await store.uploadSlotBundle(valid.projectId, 'slDwg', [{ tempPath: dummySrc, originalName: 'sl.dxf' }], 'MULTI_FILE', 'sl.dxf', ingestWorker);
      await store.uploadSlotBundle(valid.projectId, 'approvedDwg', [{ tempPath: dummySrc, originalName: 'app.dxf' }], 'MULTI_FILE', 'app.dxf', ingestWorker);
      const { mapping } = await store.discoverAndProposeMapping(valid.projectId, discoveryWorker);

      // REV-032: DWG discoverAndProposeMapping does not create unused crops/ dir
      const cropsAfterDiscover = await fs
        .access(path.join(tempRoot, valid.projectId, 'crops'))
        .then(() => true)
        .catch(() => false);
      assert.equal(cropsAfterDiscover, false);

      // REV-010: clearing Approved pages on EXACT_MATCH pair reconciles to UNMATCHED_SL_SHEET + FLAGGED_MISSING
      const clearedSave = await store.saveMapping(valid.projectId, {
        ...mapping,
        locked: true,
        sheetPairs: [
          {
            ...mapping.sheetPairs[0]!,
            pairKind: 'EXACT_MATCH',
            resolutionStatus: 'PROPOSED',
            slPageNumbers: [1],
            approvedPageNumbers: [],
          },
        ],
      });
      assert.equal(clearedSave.mapping.sheetPairs[0]!.pairKind, 'UNMATCHED_SL_SHEET');
      assert.equal(clearedSave.mapping.sheetPairs[0]!.resolutionStatus, 'FLAGGED_MISSING');

      const cropsAfterSave = await fs
        .access(path.join(tempRoot, valid.projectId, 'crops'))
        .then(() => true)
        .catch(() => false);
      assert.equal(cropsAfterSave, false);

      const unmatchedCmp = await store.analyzeProject(valid.projectId, {
        async extract() {
          return { slPages: [], approvedPages: [], slCadExtras: [], approvedCadExtras: [] };
        },
      });
      assert.ok(
        unmatchedCmp.results.findings.some(
          (f) => f.layer === 'MARKUP_OR_COVERAGE' && f.parameterKey === 'unmatched_sl_sheet'
        ),
        'Expected coverage finding for reconciled UNMATCHED_SL_SHEET pair'
      );

      // REV-010: filling Approved pages on UNMATCHED_SL_SHEET reconciles to MANUAL_LINK + CONFIRMED
      const refilledSave = await store.saveMapping(valid.projectId, {
        ...clearedSave.mapping,
        locked: true,
        sheetPairs: [
          {
            ...clearedSave.mapping.sheetPairs[0]!,
            pairKind: 'UNMATCHED_SL_SHEET',
            resolutionStatus: 'FLAGGED_MISSING',
            slPageNumbers: [1],
            approvedPageNumbers: [1],
          },
        ],
      });
      assert.equal(refilledSave.mapping.sheetPairs[0]!.pairKind, 'MANUAL_LINK');
      assert.equal(refilledSave.mapping.sheetPairs[0]!.resolutionStatus, 'CONFIRMED');

      // REV-011: verifyTableRow -> CONFIRMED_MATCH_OCR_CORRECTED, then updateFindingSignOff -> CONFIRMED_SL_IMPACT
      const analyzed = await store.analyzeProject(valid.projectId, {
        async extract(input) {
          return {
            slPages: input.slSheets.map((s) => ({
              slot: 'slPdf' as const,
              pageNumber: s.pageNumber,
              sheetCategory: s.sheetCategory,
              sheetCode: s.sheetCode,
              extractionMethod: 'NATIVE_TEXT' as const,
              specParams: [
                {
                  parameterName: 'Rated load',
                  canonicalKey: 'rated_load',
                  component: 'Technical Specification',
                  elevatorScope: ['PE01'],
                  rawValue: '1000 kg',
                  numericValue: 1000,
                  unit: 'kg',
                  sourcePage: s.pageNumber,
                  sourceRegion: 'SPEC_TABLE' as const,
                  extractionMethod: 'NATIVE_TEXT' as const,
                  confidence: 1,
                  verificationStatus: 'VERIFIED' as const,
                  sourceView: 'TECH_SPEC_TABLE' as const,
                },
              ],
              dimensionCallouts: [],
              floorCharts: [],
              digitalAnnotations: [],
              warnings: [],
            })),
            approvedPages: input.approvedSheets.map((s) => ({
              slot: 'approvedPdf' as const,
              pageNumber: s.pageNumber,
              sheetCategory: s.sheetCategory,
              sheetCode: s.sheetCode,
              extractionMethod: 'NATIVE_TEXT' as const,
              specParams: [
                {
                  parameterName: 'Rated load',
                  canonicalKey: 'rated_load',
                  component: 'Technical Specification',
                  elevatorScope: ['PE01'],
                  rawValue: '1250 kg',
                  numericValue: 1250,
                  unit: 'kg',
                  sourcePage: s.pageNumber,
                  sourceRegion: 'SPEC_TABLE' as const,
                  extractionMethod: 'NATIVE_TEXT' as const,
                  confidence: 1,
                  verificationStatus: 'VERIFIED' as const,
                  sourceView: 'TECH_SPEC_TABLE' as const,
                },
              ],
              dimensionCallouts: [],
              floorCharts: [],
              digitalAnnotations: [],
              warnings: [],
            })),
            slCadExtras: [],
            approvedCadExtras: [],
          };
        },
      });
      const loadRow = analyzed.results.elevatorTables
        ?.find((t) => t.elevatorId === 'PE01')
        ?.rows.find((r) => r.parameterKey === 'rated_load');
      assert.ok(loadRow?.linkedFindingId);

      const afterVerify = await store.verifyTableRow(valid.projectId, loadRow.rowId, {
        decision: 'CONFIRMED_MATCH_OCR_CORRECTED',
        correctedApprovedValue: '1000 kg',
        comment: 'Initial OCR correction',
      });
      assert.equal(afterVerify.results.actionSummary?.totals.slChanges, 0);

      const afterSignOff = await store.updateFindingSignOff(valid.projectId, loadRow.linkedFindingId, {
        decision: 'CONFIRMED_SL_IMPACT',
        comment: 'Re-opened as genuine SL impact',
      });
      assert.ok((afterSignOff.results.actionSummary?.totals.slChanges ?? 0) >= 1);
      const pe01Summary = afterSignOff.results.actionSummary?.elevators.find((e) => e.elevatorId === 'PE01');
      assert.ok(pe01Summary && pe01Summary.counts.slChanges >= 1);
      const syncedRow = afterSignOff.results.elevatorTables
        ?.find((t) => t.elevatorId === 'PE01')
        ?.rows.find((r) => r.rowId === loadRow.rowId);
      assert.equal(syncedRow?.status, 'MISMATCH');
      assert.equal(syncedRow?.override?.decision, 'CONFIRMED_SL_IMPACT');

      // REV-027: locked mapping with sheetPairs: [] extracts 0 sheets
      await store.saveMapping(valid.projectId, {
        ...refilledSave.mapping,
        locked: true,
        sheetPairs: [],
      });
      let slCount = -1;
      let appCount = -1;
      await store.analyzeProject(valid.projectId, {
        async extract(input) {
          slCount = input.slSheets.length;
          appCount = input.approvedSheets.length;
          return { slPages: [], approvedPages: [], slCadExtras: [], approvedCadExtras: [] };
        },
      });
      assert.equal(slCount, 0);
      assert.equal(appCount, 0);
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  });

  it('bounds verbose similarToRules notes and passes SaveMappingSchema validation', async () => {
    const { proposeProjectMapping } = await import('../src/services/gads/mappingProposal.service.js');
    const { SaveMappingSchema } = await import('../src/controllers/gads/schemas.js');
    const verboseRule = 'TOP CLEARANCES (BUFFER COMPRESSED): L3-45922003, L4-45922004/L1-45922001, L2-45922002 (Mirror Image) '.repeat(6);
    const makeSheet = (pageNumber: number) => ({
      pageNumber,
      sheetCategory: 'LAYOUT_A_SHEET' as const,
      sheetCode: 'A-1',
      drawingNumber: 'T-0008155383-01-40-A-1',
      revisionTag: null,
      sheetPageLabel: '1(1)',
      towerOrGroupTags: [],
      equipmentRaw: '45922001, 45922002, 45922003, 45922004',
      elevatorIds: ['L1', 'L2', 'L3', 'L4'],
      subViews: ['AUTHORITY_CLEARANCE_TABLE' as const],
      similarToRules: [
        {
          rawText: verboseRule,
          ruleType: 'SIMILAR_TO' as const,
          primaryLiftId: 'L1',
          coveredLiftIds: ['L2', 'L3', 'L4'],
        },
        {
          rawText: verboseRule,
          ruleType: 'MIRROR' as const,
          coveredLiftIds: ['L2', 'L3', 'L4'],
        },
      ],
      exceptionNotes: [],
      sourceMethod: 'NATIVE_AND_SHX' as const,
      confidence: 0.99,
      reasons: [],
    });

    const mapping = proposeProjectMapping([makeSheet(1)], [makeSheet(1)]);
    assert.ok(mapping.sheetPairs.length >= 1);
    for (const pair of mapping.sheetPairs) {
      assert.ok(pair.notes.length <= 580, `pair.notes too long: ${pair.notes.length}`);
      assert.ok(pair.label.length <= 160, `pair.label too long: ${pair.label.length}`);
    }
    for (const elev of mapping.elevators) {
      assert.ok(elev.notes.length <= 380, `elevator.notes too long: ${elev.notes.length}`);
    }
    const parsed = SaveMappingSchema.safeParse({
      elevators: mapping.elevators,
      sheetPairs: mapping.sheetPairs,
      lock: true,
    });
    assert.equal(parsed.success, true, parsed.success ? '' : parsed.error.issues[0]?.message);
  });

  it('excludes free-text CAD note diffs and untagged minor dimension overrides from MS2 comparison while keeping tagged major overrides and bomImpactPattern rules', async () => {
    const { classifyMarkupTextMs2 } = await import(
      '../src/services/gads/comparison/ms2Classifier.js'
    );

    const longMrNotes =
      'Notes: Ventilation to ensure the temperature is within 5C - 40C in Machine room. ' +
      'Lighting with sufficient Lux in Machine room by Customer. ' +
      'Machine Room Door 1050 W x2000 H with 2hrs fire rating, opening towards outside the machine room by customer. ' +
      '1500 X 1500mm Lockable Trap Door required at topmost floor and machine room floor with Two hours Fire rating by Customer at Machine Room Floor.';

    // Direct classifyMarkupTextMs2 checks remain valid for PDF digital annotations / rule pack
    const nonSupplyLineNotes = [
      'M/C Door size 1050(w) x 2000(h)',
      '*MACHINE ROOM DOOR',
      'MACHINE LIFTING EYE CAPACITY FOR 80KN',
      'Emergency Stop',
      'Trap door',
      'Machine beam reinforcement by customer',
      'Ceiling slab thickness 200mm',
      'Add waterproofing on pit wall',
      'Remove debris from shaft',
      longMrNotes,
    ];
    for (const note of nonSupplyLineNotes) {
      assert.equal(
        classifyMarkupTextMs2(note),
        'REQUIRES_ENGINEERING_REVIEW',
        `Expected REQUIRES_ENGINEERING_REVIEW for: ${note}`
      );
    }

    const supplyLineNotes = [
      'Landing door width changed to 1100mm',
      'Car ceiling trap door required',
      'Change traction machine to MX20',
      'Add 2 stops',
      'Customer requested extra HLI',
    ];
    for (const note of supplyLineNotes) {
      assert.equal(
        classifyMarkupTextMs2(note),
        'SUPPLY_LINE_IMPACT',
        `Expected SUPPLY_LINE_IMPACT for: ${note}`
      );
    }

    const pair: GadSheetPairMapping = {
      pairId: 'pair-mr-notes',
      pairKind: 'EXACT_MATCH',
      sheetCategory: 'I_SHEET',
      label: 'I-2',
      slPageNumbers: [1],
      approvedPageNumbers: [1],
      coveredElevators: ['PE01'],
      resolutionStatus: 'CONFIRMED',
      notes: '',
    };

    const slNoteModified =
      '11. M/C Door size is 800(w) x 2000(h) and should not open towards the inside of the room.';
    const appNoteModified =
      '11. M/C Door size is 1050(w) x 2000(h) and should not open towards the inside of the room.';

    const result = runDwgDeterministicComparison({
      mapping: {
        version: 1,
        locked: true,
        generatedAt: new Date().toISOString(),
        lockedAt: new Date().toISOString(),
        elevators: [
          {
            elevatorId: 'PE01',
            inSl: true,
            inApproved: true,
            status: 'MATCHED',
            similarToElevatorId: null,
            notes: '',
          },
        ],
        sheetPairs: [pair],
      },
      extraction: {
        version: 1,
        mappingVersion: 1,
        extractedAt: new Date().toISOString(),
        slPages: [
          {
            slot: 'slPdf',
            pageNumber: 1,
            sheetCategory: 'I_SHEET',
            sheetCode: 'I-2',
            extractionMethod: 'NATIVE_TEXT',
            specParams: [],
            dimensionCallouts: [],
            floorCharts: [],
            digitalAnnotations: [],
            warnings: [],
          },
        ],
        approvedPages: [
          {
            slot: 'approvedPdf',
            pageNumber: 1,
            sheetCategory: 'I_SHEET',
            sheetCode: 'I-2',
            extractionMethod: 'NATIVE_TEXT',
            specParams: [],
            dimensionCallouts: [],
            floorCharts: [],
            digitalAnnotations: [],
            warnings: [],
          },
        ],
        slCadExtras: [
          {
            pageNumber: 1,
            dimensionOverrides: [
              {
                signalId: 'minor-sl-50',
                slot: 'sl',
                pageNumber: 1,
                sheetCode: 'I-2',
                rawText: '50',
                displayedValue: 50,
                measuredValue: 41.67,
                deltaMm: 8.3,
                dimCode: null,
                rectNorm: [0.1, 0.1, 0.15, 0.15],
                layer: 'DIM',
              },
            ],
            revClouds: [],
            freeTextNotes: [
              { text: slNoteModified, rectNorm: [0.1, 0.1, 0.5, 0.15], layer: 'TEXT' },
              { text: '*MACHINE ROOM DOOR', rectNorm: [0.1, 0.2, 0.3, 0.25], layer: 'TEXT' },
            ],
            healthStatus: 'HEALTHY',
            healthWarnings: [],
          },
        ],
        approvedCadExtras: [
          {
            pageNumber: 1,
            dimensionOverrides: [
              {
                signalId: 'minor-app-300',
                slot: 'approved',
                pageNumber: 1,
                sheetCode: 'I-2',
                rawText: '300',
                displayedValue: 300,
                measuredValue: 200,
                deltaMm: 100,
                dimCode: null,
                rectNorm: [0.2, 0.2, 0.25, 0.25],
                layer: 'DIM',
              },
              {
                signalId: 'major-app-ph',
                slot: 'approved',
                pageNumber: 1,
                sheetCode: 'I-2',
                rawText: '4550 PH',
                displayedValue: 4550,
                measuredValue: 4600,
                deltaMm: -50,
                dimCode: 'PH',
                rectNorm: [0.3, 0.7, 0.35, 0.75],
                layer: 'DIM',
              },
            ],
            revClouds: [],
            freeTextNotes: [
              { text: appNoteModified, rectNorm: [0.1, 0.1, 0.5, 0.15], layer: 'TEXT' },
              { text: 'Emergency Stop', rectNorm: [0.2, 0.2, 0.3, 0.25], layer: 'TEXT' },
              { text: 'Trap door', rectNorm: [0.2, 0.3, 0.3, 0.35], layer: 'TEXT' },
              { text: 'MACHINE LIFTING EYE CAPACITY FOR 80KN', rectNorm: [0.2, 0.4, 0.5, 0.45], layer: 'TEXT' },
              { text: 'Customer requested extra HLI at ground lobby.', rectNorm: [0.3, 0.3, 0.6, 0.35], layer: 'TEXT' },
              { text: longMrNotes, rectNorm: [0.1, 0.3, 0.6, 0.5], layer: 'TEXT' },
            ],
            healthStatus: 'HEALTHY',
            healthWarnings: [],
          },
        ],
        summary: {
          extractedAt: new Date().toISOString(),
          mappingVersion: 1,
          slPagesExtracted: 1,
          approvedPagesExtracted: 1,
          specParamCount: 0,
          dimensionCalloutCount: 0,
          floorChartCount: 0,
          digitalAnnotationCount: 0,
        },
      },
      slDiscovery: [makeDiscovery(1, 'I_SHEET', 'I-2', ['PE01'])],
      approvedDiscovery: [makeDiscovery(1, 'I_SHEET', 'I-2', ['PE01'])],
      slSheets: [makeSheet(1, 'SL_I2.dxf')],
      approvedSheets: [makeSheet(1, 'APP_I2.dxf')],
    });

    // Free-text notes must NOT appear anywhere in results, counts, or actionSummary
    assert.equal(result.cadSignals.noteDiffs.length, 0);
    assert.equal(result.findings.filter((f) => f.parameterKey === 'dwg_note_diff').length, 0);
    const elevSummary = result.actionSummary?.elevators.find((e) => e.elevatorId === 'PE01');
    assert.ok(elevSummary);
    assert.equal(
      elevSummary.items.filter((i) => i.parameterKey === 'dwg_note_diff').length,
      0
    );

    // Untagged minor dimension overrides (dimCode === null) must be excluded; tagged PH override retained
    assert.equal(result.cadSignals.dimensionOverrides.length, 1);
    assert.equal(result.cadSignals.dimensionOverrides[0]!.dimCode, 'PH');
    const ovrFindings = result.findings.filter((f) => f.parameterKey === 'dwg_dimension_override');
    assert.equal(ovrFindings.length, 1);
    assert.ok(ovrFindings[0]!.title.includes('4550 PH'));

    assert.equal(result.findingCounts.supplyLineImpact, 0);
    assert.equal(result.findingCounts.localConstructionOnly, 0);
    assert.equal(result.findingCounts.requiresReview, 1);
    assert.equal(result.ms2Verdict, 'REQUIRES_REVIEW');
  });

  it('suppresses unchanged identical SL+Approved major dimension overrides while retaining changed or one-sided overrides', () => {
    const result = runDwgDeterministicComparison({
      mapping: {
        version: 1,
        locked: true,
        generatedAt: new Date().toISOString(),
        lockedAt: new Date().toISOString(),
        elevators: [
          {
            elevatorId: 'FL1',
            inSl: true,
            inApproved: true,
            status: 'MATCHED',
            similarToElevatorId: null,
            notes: '',
          },
        ],
        sheetPairs: [
          {
            pairId: 'pair-b1',
            pairKind: 'EXACT_MATCH',
            sheetCategory: 'LAYOUT_B_SHEET',
            label: 'B-1',
            slPageNumbers: [1],
            approvedPageNumbers: [1],
            coveredElevators: ['FL1'],
            resolutionStatus: 'CONFIRMED',
            notes: '',
          },
        ],
      },
      extraction: {
        version: 1,
        mappingVersion: 1,
        extractedAt: new Date().toISOString(),
        slPages: [
          {
            slot: 'slPdf',
            pageNumber: 1,
            sheetCategory: 'LAYOUT_B_SHEET',
            sheetCode: 'B-1',
            extractionMethod: 'NATIVE_TEXT',
            specParams: [],
            dimensionCallouts: [],
            floorCharts: [],
            digitalAnnotations: [],
            warnings: [],
          },
        ],
        approvedPages: [
          {
            slot: 'approvedPdf',
            pageNumber: 1,
            sheetCategory: 'LAYOUT_B_SHEET',
            sheetCode: 'B-1',
            extractionMethod: 'NATIVE_TEXT',
            specParams: [],
            dimensionCallouts: [],
            floorCharts: [],
            digitalAnnotations: [],
            warnings: [],
          },
        ],
        slCadExtras: [
          {
            pageNumber: 1,
            dimensionOverrides: [
              {
                signalId: 'sl-ovr-travel-same',
                slot: 'sl',
                pageNumber: 1,
                sheetCode: 'B-1',
                rawText: 'TRAVEL HEIGHT 95555',
                displayedValue: 95555,
                measuredValue: 5050,
                deltaMm: 90505,
                dimCode: 'TRAVEL',
                rectNorm: [0.1, 0.1, 0.2, 0.2],
                layer: 'DIM',
              },
              {
                signalId: 'sl-ovr-ph-changed',
                slot: 'sl',
                pageNumber: 1,
                sheetCode: 'B-1',
                rawText: '2000 PH',
                displayedValue: 2000,
                measuredValue: 2100,
                deltaMm: -100,
                dimCode: 'PH',
                rectNorm: [0.3, 0.3, 0.4, 0.4],
                layer: 'DIM',
              },
            ],
            revClouds: [],
            freeTextNotes: [],
            healthStatus: 'HEALTHY',
            healthWarnings: [],
          },
        ],
        approvedCadExtras: [
          {
            pageNumber: 1,
            dimensionOverrides: [
              {
                signalId: 'app-ovr-travel-same',
                slot: 'approved',
                pageNumber: 1,
                sheetCode: 'B-1',
                rawText: 'TRAVEL HEIGHT 95555',
                displayedValue: 95555,
                measuredValue: 5050,
                deltaMm: 90505,
                dimCode: 'TRAVEL',
                rectNorm: [0.1, 0.1, 0.2, 0.2],
                layer: 'DIM',
              },
              {
                signalId: 'app-ovr-ph-changed',
                slot: 'approved',
                pageNumber: 1,
                sheetCode: 'B-1',
                rawText: '2200 PH',
                displayedValue: 2200,
                measuredValue: 2100,
                deltaMm: 100,
                dimCode: 'PH',
                rectNorm: [0.3, 0.3, 0.4, 0.4],
                layer: 'DIM',
              },
            ],
            revClouds: [],
            freeTextNotes: [],
            healthStatus: 'HEALTHY',
            healthWarnings: [],
          },
        ],
        summary: {
          extractedAt: new Date().toISOString(),
          mappingVersion: 1,
          slPagesExtracted: 1,
          approvedPagesExtracted: 1,
          specParamCount: 0,
          dimensionCalloutCount: 0,
          floorChartCount: 0,
          digitalAnnotationCount: 0,
        },
      },
      slDiscovery: [makeDiscovery(1, 'LAYOUT_B_SHEET', 'B-1', ['FL1'])],
      approvedDiscovery: [makeDiscovery(1, 'LAYOUT_B_SHEET', 'B-1', ['FL1'])],
      slSheets: [makeSheet(1, 'SL_B1.dxf')],
      approvedSheets: [makeSheet(1, 'APP_B1.dxf')],
    });

    assert.equal(result.cadSignals.dimensionOverrides.length, 2);
    assert.ok(
      result.cadSignals.dimensionOverrides.every((o) => o.dimCode === 'PH'),
      'Unchanged TRAVEL baseline override must be suppressed on both SL and Approved'
    );
    const ovrFindings = result.findings.filter((f) => f.parameterKey === 'dwg_dimension_override');
    assert.equal(ovrFindings.length, 2);
  });

  it('OPT-06: increments mapping.version monotonically on DWG discoverAndProposeMapping re-runs', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-opt06-ver-'));
    const store = new DwgWorkspaceStore(tempRoot);
    try {
      const created = await store.createProject({ projectName: 'Version Bump Test' });
      const ingestWorker: DwgIngestWorker = {
        async ingestSlot(input) {
          await fs.mkdir(input.outDxfDir, { recursive: true });
          await fs.mkdir(input.outThumbsDir, { recursive: true });
          await fs.writeFile(path.join(input.outDxfDir, 'sheet_0001.dxf'), 'DXF1', 'utf8');
          await fs.writeFile(path.join(input.outThumbsDir, 'page_0001.png'), 'PNG1', 'utf8');
          return {
            uploadKind: 'MULTI_FILE',
            totalFilesReceived: 1,
            activeSheetCount: 1,
            ignoredFiles: [],
            sheets: [makeSheet(1, 'T1-G-1.dxf')],
          };
        },
      };
      const discoveryWorker: DwgDiscoveryWorker = {
        async discover() {
          return { pages: [makeDiscovery(1, 'G_SHEET', 'G-1', ['PE01'])] };
        },
      };
      const dummySrc = path.join(tempRoot, 'upload.dxf');
      await fs.writeFile(dummySrc, 'DXF', 'utf8');
      await store.uploadSlotBundle(
        created.projectId,
        'slDwg',
        [{ tempPath: dummySrc, originalName: 'sl.dxf' }],
        'MULTI_FILE',
        'sl.dxf',
        ingestWorker
      );
      await store.uploadSlotBundle(
        created.projectId,
        'approvedDwg',
        [{ tempPath: dummySrc, originalName: 'app.dxf' }],
        'MULTI_FILE',
        'app.dxf',
        ingestWorker
      );

      const first = await store.discoverAndProposeMapping(created.projectId, discoveryWorker);
      assert.equal(first.mapping.version, 1);

      const mappingPath = path.join(tempRoot, created.projectId, 'mapping.json');
      const existing = JSON.parse(await fs.readFile(mappingPath, 'utf8'));
      await fs.writeFile(mappingPath, JSON.stringify({ ...existing, version: 2 }), 'utf8');

      const second = await store.discoverAndProposeMapping(created.projectId, discoveryWorker);
      assert.equal(second.mapping.version, 3);
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  });

  it('OPT-07: DWG dual-slot upload fails atomically without partial commit or stuck RUNNING progress', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-dwg-opt07-atomic-'));
    const store = new DwgWorkspaceStore(tempRoot);
    try {
      const created = await store.createProject({ projectName: 'Atomic DWG Dual Upload' });
      const goodSrc = path.join(tempRoot, 'sl.dxf');
      await fs.writeFile(goodSrc, 'DXF', 'utf8');

      let calls = 0;
      const failOnSecondWorker: DwgIngestWorker = {
        async ingestSlot(input) {
          calls += 1;
          if (calls === 2) {
            throw new PdfValidationError('INVALID_APPROVED_CAD', 'Approved CAD corrupt', 400);
          }
          await fs.mkdir(input.outDxfDir, { recursive: true });
          await fs.mkdir(input.outThumbsDir, { recursive: true });
          await fs.writeFile(path.join(input.outDxfDir, 'sheet_0001.dxf'), 'DXF1', 'utf8');
          await fs.writeFile(path.join(input.outThumbsDir, 'page_0001.png'), 'PNG1', 'utf8');
          return {
            uploadKind: 'MULTI_FILE',
            totalFilesReceived: 1,
            activeSheetCount: 1,
            ignoredFiles: [],
            sheets: [makeSheet(1, 'SL_1.dxf')],
          };
        },
      };

      const okWorker: DwgIngestWorker = {
        async ingestSlot(input) {
          await fs.mkdir(input.outDxfDir, { recursive: true });
          await fs.mkdir(input.outThumbsDir, { recursive: true });
          await fs.writeFile(path.join(input.outDxfDir, 'sheet_0001.dxf'), 'DXF0', 'utf8');
          await fs.writeFile(path.join(input.outThumbsDir, 'page_0001.png'), 'PNG0', 'utf8');
          return {
            uploadKind: 'MULTI_FILE',
            totalFilesReceived: 1,
            activeSheetCount: 1,
            ignoredFiles: [],
            sheets: [makeSheet(1, 'ORIGINAL_SL.dxf')],
          };
        },
      };

      await store.uploadSlotBundle(
        created.projectId,
        'slDwg',
        [{ tempPath: goodSrc, originalName: 'orig.dxf' }],
        'MULTI_FILE',
        'orig.dxf',
        okWorker
      );
      const before = await store.getProject(created.projectId);
      const origUploadedAt = before?.files.slDwg?.uploadedAt;
      assert.ok(origUploadedAt);

      await assert.rejects(
        () =>
          store.uploadSlotBundles(
            created.projectId,
            [
              {
                slot: 'slDwg',
                uploadedFiles: [{ tempPath: goodSrc, originalName: 'new_sl.dxf' }],
                uploadKind: 'MULTI_FILE',
                sourceLabel: 'new_sl.dxf',
              },
              {
                slot: 'approvedDwg',
                uploadedFiles: [{ tempPath: goodSrc, originalName: 'bad_app.dxf' }],
                uploadKind: 'MULTI_FILE',
                sourceLabel: 'bad_app.dxf',
              },
            ],
            failOnSecondWorker
          ),
        (err: unknown) => (err as { code?: string }).code === 'INVALID_APPROVED_CAD'
      );

      const after = await store.getProject(created.projectId);
      assert.equal(after?.files.slDwg?.uploadedAt, origUploadedAt, 'Prior SL slot must stay intact');
      assert.equal(after?.files.approvedDwg, null);
      const progress = store.getProgress(created.projectId);
      assert.equal(progress.status, 'FAILED', 'Progress must transition to FAILED, never stay RUNNING');
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  });
});
