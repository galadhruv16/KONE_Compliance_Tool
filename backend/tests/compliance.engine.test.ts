import { describe, it } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { ExcelTdsParser } from '../src/parsers/excel.parser.js';
import { PdfKtocParser } from '../src/parsers/pdf.parser.js';
import { ComplianceEngine } from '../src/engine/compliance.engine.js';
import { MockGroqProvider } from '../src/services/groq/groq.mock.js';

describe('Deterministic Compliance Engine (End-to-End)', () => {
  const tdsParser = new ExcelTdsParser();
  const pdfParser = new PdfKtocParser();
  const mockGroq = new MockGroqProvider();
  const engine = new ComplianceEngine(mockGroq);

  const tdsPath = path.resolve('../test_fixtures/sample_tds.xlsx');
  const ktocPath = path.resolve('../test_fixtures/sample_ktoc.pdf');

  it('runs dynamic comparison between sample TDS and KTOC documents', async () => {
    const tdsResult = await tdsParser.parseFile(tdsPath);
    const ktocBuffer = fs.readFileSync(ktocPath);
    const ktocResult = await pdfParser.parseBuffer(ktocBuffer);

    const report = await engine.compare(tdsResult, ktocResult);

    assert.ok(report.jobId);
    assert.strictEqual(report.elevators.length, tdsResult.elevators.length);

    console.log('\n--- Real Compliance Summary ---');
    console.log(`Total Elevators Compared: ${report.overallSummary.totalElevators}`);
    console.log(`Matches: ${report.overallSummary.totalMatches}`);
    console.log(`Mismatches: ${report.overallSummary.totalMismatches}`);
    console.log(`Review Required: ${report.overallSummary.totalReviewRequired}`);

    // Verify Elevator 1 (PL-FL-01)
    const elev1 = report.elevators[0];
    assert.ok(elev1);
    assert.strictEqual(elev1.tdsElevatorId.trim(), '1.1_PL-FL-01');
    assert.strictEqual(elev1.ktocElevatorId, 'C-PL01');

    // Speed comparison (4 m/s in both documents -> MATCH)
    const speedParam = elev1.parameters.find((p) => p.canonicalKey === 'RATED_SPEED_MPS');
    assert.ok(speedParam);
    assert.strictEqual(speedParam.status, 'MATCH');
    assert.strictEqual(speedParam.normalizedTdsValue, 4);
    assert.strictEqual(speedParam.normalizedKtocValue, 4);

    // Rated load capacity comparison (TDS has 1360 kg, KTOC has 1350 kg -> MISMATCH)
    const loadParam = elev1.parameters.find((p) => p.canonicalKey === 'RATED_LOAD_KG');
    assert.ok(loadParam);
    assert.strictEqual(loadParam.status, 'MISMATCH');
    assert.strictEqual(loadParam.normalizedTdsValue, 1360);
    assert.strictEqual(loadParam.normalizedKtocValue, 1350);

    // Clear height (TDS 2400 mm vs KTOC 2500 mm -> MISMATCH) & Headroom (6050 mm -> MATCH)
    const chParam = elev1.parameters.find((p) => p.canonicalKey === 'CAR_CLEAR_HEIGHT_MM');
    assert.ok(chParam);
    assert.strictEqual(chParam.status, 'MISMATCH');
    assert.strictEqual(chParam.normalizedKtocValue, 2500);

    const shParam = elev1.parameters.find((p) => p.canonicalKey === 'HEADROOM_MM');
    assert.ok(shParam);
    assert.strictEqual(shParam.status, 'MATCH');
    assert.strictEqual(shParam.normalizedKtocValue, 6050);

    assert.strictEqual(report.metadata.groqInterpretationUsed, false);
  });

  it('parses numbers with units containing w/x cleanly and rejects ranges (P1.5)', async () => {
    const makeTds = (evidenceList: any[]) => ({
      elevatorCount: 1,
      elevators: [{ sheetName: 'L1', elevatorDesignation: 'L1', evidenceList, warnings: [] }],
      overallWarnings: [],
    });
    const makeKtoc = (evidenceList: any[]) => ({
      elevators: [{ elevatorName: 'L1', evidenceList }],
      warnings: [],
    });

    const report = await engine.compare(
      makeTds([
        {
          evidenceId: 't1',
          documentType: 'TDS_EXCEL',
          sourceLocation: { sheetOrPage: 'L1', cellOrSection: 'D1' },
          elevatorIdentifier: 'L1',
          rawLabel: 'Passenger Capacity',
          rawValue: '20 pax',
          isSupplierCommentOrNote: false,
          extractionMethod: 'DETERMINISTIC_EXCEL',
        },
        {
          evidenceId: 't2',
          documentType: 'TDS_EXCEL',
          sourceLocation: { sheetOrPage: 'L1', cellOrSection: 'D2' },
          elevatorIdentifier: 'L1',
          rawLabel: 'Lift Cabin Size',
          rawValue: '1300 W x 2400 D x 2400 H',
          isSupplierCommentOrNote: false,
          extractionMethod: 'DETERMINISTIC_EXCEL',
        },
        {
          evidenceId: 't3',
          documentType: 'TDS_EXCEL',
          sourceLocation: { sheetOrPage: 'L1', cellOrSection: 'D3' },
          elevatorIdentifier: 'L1',
          rawLabel: 'Pit Depth',
          rawValue: '100-200',
          isSupplierCommentOrNote: false,
          extractionMethod: 'DETERMINISTIC_EXCEL',
        },
      ]),
      makeKtoc([
        {
          evidenceId: 'k1',
          documentType: 'KTOC_PDF',
          sourceLocation: { sheetOrPage: 'P1', cellOrSection: 'Col1' },
          elevatorIdentifier: 'L1',
          rawLabel: 'Number of passengers',
          rawValue: '20',
          isSupplierCommentOrNote: false,
          extractionMethod: 'DETERMINISTIC_PDF',
        },
        {
          evidenceId: 'k2',
          documentType: 'KTOC_PDF',
          sourceLocation: { sheetOrPage: 'P1', cellOrSection: 'Col1' },
          elevatorIdentifier: 'L1',
          rawLabel: 'Car shell width BB',
          rawValue: '1300',
          isSupplierCommentOrNote: false,
          extractionMethod: 'DETERMINISTIC_PDF',
        },
        {
          evidenceId: 'k3',
          documentType: 'KTOC_PDF',
          sourceLocation: { sheetOrPage: 'P1', cellOrSection: 'Col1' },
          elevatorIdentifier: 'L1',
          rawLabel: 'Shaft pit depth PH',
          rawValue: '150',
          isSupplierCommentOrNote: false,
          extractionMethod: 'DETERMINISTIC_PDF',
        },
      ])
    );

    const pax = report.elevators[0]!.parameters.find((p) => p.canonicalKey === 'PASSENGER_CAPACITY');
    assert.strictEqual(pax?.normalizedTdsValue, 20);
    assert.strictEqual(pax?.status, 'MATCH');

    const width = report.elevators[0]!.parameters.find((p) => p.canonicalKey === 'CAR_WIDTH_MM');
    assert.strictEqual(width?.normalizedTdsValue, 1300);
    assert.strictEqual(width?.status, 'MATCH');

    const pit = report.elevators[0]!.parameters.find((p) => p.canonicalKey === 'PIT_DEPTH_MM');
    assert.strictEqual(pit?.normalizedTdsValue, null);
    assert.strictEqual(pit?.status, 'REVIEW_REQUIRED');
  });
});
