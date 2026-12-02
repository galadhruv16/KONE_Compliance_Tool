import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import ExcelJS from 'exceljs';
import request from 'supertest';
import { createApp } from '../src/app.js';
import {
  buildGadChecklistCsv,
  buildGadChecklistWorkbookBuffer,
} from '../src/services/gads/checklistExport.service.js';
import { GadWorkspaceStore } from '../src/services/gads/workspace.store.js';
import {
  GadProjectComparisonResult,
  GadProjectWorkspace,
} from '../src/types/gad.js';

function makeSampleWorkspace(projectId: string): GadProjectWorkspace {
  const now = new Date().toISOString();
  return {
    projectId,
    projectName: 'T2-MS2-Dashboard-Export-Test',
    towerOrScope: 'Tower 2',
    referenceNo: 'REF-T2-001',
    stage: 'COMPARED',
    createdAt: now,
    updatedAt: now,
    files: {
      slPdf: {
        slot: 'slPdf',
        originalFilename: 'SL.pdf',
        storedFilename: 'sl.pdf',
        sizeBytes: 1024,
        uploadedAt: now,
        pageCount: 2,
        triage: [
          {
            pageNumber: 1,
            pageClass: 'COVER_TOC_ADMIN',
            effectiveSkipped: true,
            reasons: ['Cover/TOC administrative sheet'],
            manualOverride: null,
            thumbnailFilename: 'sl_p1.png',
            rawSize: { widthPt: 842, heightPt: 595 },
            normalizedRotationDeg: 0,
            ocrWordCount: 12,
          },
          {
            pageNumber: 2,
            pageClass: 'TECHNICAL_DRAWING',
            effectiveSkipped: false,
            reasons: ['Hoistway drawing'],
            manualOverride: null,
            thumbnailFilename: 'sl_p2.png',
            rawSize: { widthPt: 842, heightPt: 595 },
            normalizedRotationDeg: 0,
            ocrWordCount: 80,
          },
        ],
      },
      approvedPdf: {
        slot: 'approvedPdf',
        originalFilename: 'Approved.pdf',
        storedFilename: 'approved.pdf',
        sizeBytes: 1024,
        uploadedAt: now,
        pageCount: 1,
        triage: [
          {
            pageNumber: 1,
            pageClass: 'TECHNICAL_DRAWING',
            effectiveSkipped: false,
            reasons: ['Hoistway drawing'],
            manualOverride: null,
            thumbnailFilename: 'app_p1.png',
            rawSize: { widthPt: 842, heightPt: 595 },
            normalizedRotationDeg: 0,
            ocrWordCount: 75,
          },
        ],
      },
    },
    ms2Verdict: 'BLOCKED',
    findingCounts: {
      supplyLineImpact: 1,
      localConstructionOnly: 0,
      requiresReview: 1,
    },
  };
}

function makeSampleResults(): GadProjectComparisonResult {
  return {
    version: 1,
    comparedAt: new Date().toISOString(),
    extractionVersion: 1,
    redlineVersion: 1,
    ms2Verdict: 'BLOCKED',
    findingCounts: {
      supplyLineImpact: 1,
      localConstructionOnly: 0,
      requiresReview: 1,
    },
    hydratedElevators: ['L1', 'L2'],
    similarToExpansions: [
      {
        elevatorId: 'L2',
        inheritedFrom: 'L1',
        note: 'L2 SIMILAR TO L1',
      },
    ],
    findings: [
      {
        findingId: 'F-SL-001',
        layer: 'SPEC_DIMENSION_DIFF',
        classification: 'SUPPLY_LINE_IMPACT',
        elevatorIds: ['L1', 'L2'],
        sheetCategory: 'TECHNICAL_SPEC_TABLE',
        sheetCode: 'L-01',
        slPageNumber: 2,
        approvedPageNumber: 1,
        parameterKey: 'CAR_WIDTH_MM',
        title: 'Car Width (mm)',
        slValue: '1600',
        approvedValue: '1700',
        rationale: 'Car width increased by 100 mm in customer-approved drawing.',
        slCropFilename: null,
        approvedCropFilename: null,
        similarToExpanded: true,
        signOff: null,
      },
      {
        findingId: 'F-REV-002',
        layer: 'MARKUP_OR_COVERAGE',
        classification: 'REQUIRES_ENGINEERING_REVIEW',
        elevatorIds: ['L1'],
        sheetCategory: 'SHAFT_PLAN_SECTION',
        sheetCode: 'H-01',
        slPageNumber: 2,
        approvedPageNumber: 1,
        parameterKey: 'REDLINE_CLOUD',
        title: 'Red-pen cloud near pit ladder',
        slValue: 'Pit ladder standard',
        approvedValue: 'Clouded note: Verify pit ladder clearance',
        rationale: 'Unresolved red-pen cloud detected on approved sheet.',
        slCropFilename: null,
        approvedCropFilename: null,
        similarToExpanded: false,
        signOff: null,
      },
    ],
    floorDiffMatrices: [
      {
        elevatorId: 'L1',
        slSourcePage: 2,
        approvedSourcePage: 1,
        totalStopsSl: 2,
        totalStopsApproved: 2,
        diffCount: 1,
        rows: [
          {
            floorNo: 1,
            floorMarkSl: 'G',
            floorMarkApproved: 'G',
            serviceSideASl: 'X',
            serviceSideAApproved: 'X',
            serviceSideCSl: null,
            serviceSideCApproved: null,
            distanceMmSl: 3500,
            distanceMmApproved: 3500,
            devicesSl: ['COP'],
            devicesApproved: ['COP'],
            hasDifference: false,
            classification: null,
            diffReasons: [],
          },
          {
            floorNo: 2,
            floorMarkSl: '01',
            floorMarkApproved: '01',
            serviceSideASl: 'X',
            serviceSideAApproved: 'X',
            serviceSideCSl: null,
            serviceSideCApproved: 'X',
            distanceMmSl: 3200,
            distanceMmApproved: 3400,
            devicesSl: ['HL'],
            devicesApproved: ['HL', 'FIR'],
            hasDifference: true,
            classification: 'SUPPLY_LINE_IMPACT',
            diffReasons: ['Floor height changed 3200 -> 3400 mm', 'Side C opening added'],
          },
        ],
      },
    ],
  };
}

describe('GAD-F10 MS2 Dashboard Sign-Off & Checklist Export', () => {
  const tempDirs: string[] = [];

  after(async () => {
    for (const dir of tempDirs) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('builds CSV and 4-sheet ExcelJS workbook with sign-offs, floor matrix, and skipped admin audit', async () => {
    const workspace = makeSampleWorkspace('proj-export-unit');
    const results = makeSampleResults();
    results.findings[0]!.signOff = {
      decision: 'CONFIRMED_LOCAL_ONLY',
      effectiveClassification: 'LOCAL_CONSTRUCTION_ONLY',
      comment: 'Verified local builder work only',
      signedOffAt: '2026-12-02T10:00:00.000Z',
    };

    const csv = buildGadChecklistCsv(workspace, results);
    assert.ok(csv.includes('F-SL-001'));
    assert.ok(csv.includes('CONFIRMED_LOCAL_ONLY'));
    assert.ok(csv.includes('Verified local builder work only'));
    assert.ok(csv.includes('SIMILAR_TO_EXPANSION'));
    assert.ok(csv.includes('SKIPPED_ADMIN_PAGE'));

    const buffer = await buildGadChecklistWorkbookBuffer(workspace, results);
    assert.ok(Buffer.isBuffer(buffer));
    assert.ok(buffer.length > 500);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as Parameters<typeof wb.xlsx.load>[0]);
    assert.equal(wb.worksheets.length, 4);
  });

  it('persists finding sign-off, recalculates MS2 verdict, and exports XLSX/CSV via API', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'kone-gad-f10-'));
    tempDirs.push(tempRoot);

    const store = new GadWorkspaceStore(tempRoot);
    const project = await store.createProject({
      projectName: 'T2-MS2-SignOff-Integration',
      towerOrScope: 'Tower 2',
      referenceNo: 'REF-10',
    });

    const projectDir = path.join(tempRoot, project.projectId);
    const seededWorkspace = makeSampleWorkspace(project.projectId);
    await fs.writeFile(
      path.join(projectDir, 'workspace.json'),
      JSON.stringify(seededWorkspace, null, 2),
      'utf8'
    );
    await fs.writeFile(
      path.join(projectDir, 'results.json'),
      JSON.stringify(makeSampleResults(), null, 2),
      'utf8'
    );

    const app = createApp({ gadWorkspaceStore: store });

    // Invalid sign-off decision -> 400
    const badSignOff = await request(app)
      .patch(`/api/v1/gads/projects/${project.projectId}/findings/F-SL-001/sign-off`)
      .send({ decision: 'NOT_A_REAL_DECISION' });
    assert.equal(badSignOff.status, 400);
    assert.equal(badSignOff.body.error.code, 'INVALID_SIGNOFF_INPUT');

    // Unknown finding -> 404
    const missingFinding = await request(app)
      .patch(`/api/v1/gads/projects/${project.projectId}/findings/NOPE-999/sign-off`)
      .send({ decision: 'CONFIRMED_LOCAL_ONLY', comment: 'n/a' });
    assert.equal(missingFinding.status, 404);
    assert.equal(missingFinding.body.error.code, 'FINDING_NOT_FOUND');

    // Sign off SL finding as local-only -> verdict moves BLOCKED -> REQUIRES_REVIEW
    const firstSignOff = await request(app)
      .patch(`/api/v1/gads/projects/${project.projectId}/findings/F-SL-001/sign-off`)
      .send({
        decision: 'CONFIRMED_LOCAL_ONLY',
        comment: 'Confirmed civil shaft dimension unchanged',
      });
    assert.equal(firstSignOff.status, 200);
    assert.equal(firstSignOff.body.data.results.ms2Verdict, 'REQUIRES_REVIEW');
    assert.equal(firstSignOff.body.data.project.ms2Verdict, 'REQUIRES_REVIEW');

    // Sign off remaining review finding as local-only -> verdict moves -> CLEAR_WITH_LOCAL_NOTES
    const secondSignOff = await request(app)
      .patch(`/api/v1/gads/projects/${project.projectId}/findings/F-REV-002/sign-off`)
      .send({
        decision: 'CONFIRMED_LOCAL_ONLY',
        comment: 'Pit ladder clearance confirmed on site',
      });
    assert.equal(secondSignOff.status, 200);
    assert.equal(secondSignOff.body.data.results.ms2Verdict, 'CLEAR_WITH_LOCAL_NOTES');
    assert.deepEqual(secondSignOff.body.data.results.findingCounts, {
      supplyLineImpact: 0,
      localConstructionOnly: 2,
      requiresReview: 0,
    });

    // Export CSV
    const csvRes = await request(app).get(
      `/api/v1/gads/projects/${project.projectId}/export?format=csv`
    );
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.headers['content-type'] ?? '', /text\/csv/);
    assert.ok(csvRes.text.includes('CLEAR_WITH_LOCAL_NOTES'));
    assert.ok(csvRes.text.includes('Confirmed civil shaft dimension unchanged'));

    // Export XLSX (binary)
    const xlsxRes = await request(app)
      .get(`/api/v1/gads/projects/${project.projectId}/export?format=xlsx`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    assert.equal(xlsxRes.status, 200);
    assert.match(
      xlsxRes.headers['content-type'] ?? '',
      /application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet/
    );
    const parsedWb = new ExcelJS.Workbook();
    await parsedWb.xlsx.load(xlsxRes.body as unknown as Parameters<typeof parsedWb.xlsx.load>[0]);
    assert.equal(parsedWb.worksheets.length, 4);

    // Invalid export format -> 400
    const badFormat = await request(app).get(
      `/api/v1/gads/projects/${project.projectId}/export?format=pdf`
    );
    assert.equal(badFormat.status, 400);
    assert.equal(badFormat.body.error.code, 'INVALID_EXPORT_FORMAT');
  });
});
