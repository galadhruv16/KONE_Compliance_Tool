import ExcelJS from 'exceljs';
import {
  GadComparisonFinding,
  GadMs2Classification,
  GadProjectComparisonResult,
  GadProjectWorkspace,
} from '../../types/gad.js';

function effectiveClassificationOf(finding: GadComparisonFinding): GadMs2Classification {
  return finding.signOff ? finding.signOff.effectiveClassification : finding.classification;
}

function collectSkippedAdminRows(workspace: GadProjectWorkspace) {
  const skipped: Array<{
    slotLabel: string;
    pageNumber: number;
    pageClass: string;
    override: string;
    reasons: string;
  }> = [];

  for (const [slotLabel, meta] of [
    ['Supply-Line PDF', workspace.files.slPdf],
    ['Customer-Approved PDF', workspace.files.approvedPdf],
  ] as const) {
    for (const tri of meta?.triage ?? []) {
      if (tri.effectiveSkipped) {
        skipped.push({
          slotLabel,
          pageNumber: tri.pageNumber,
          pageClass: tri.pageClass,
          override: tri.manualOverride ?? 'AUTO',
          reasons: tri.reasons.join('; '),
        });
      }
    }
  }
  return skipped;
}

function csvEscape(val: unknown): string {
  let str = val === null || val === undefined ? '' : String(val);
  // Neutralize Excel/Sheets CSV formula injection while preserving plain negative numbers
  if (/^[=+@\t\r]/.test(str) || (/^-/.test(str) && !/^-\d+(?:\.\d+)?$/.test(str))) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildGadChecklistCsv(
  workspace: GadProjectWorkspace,
  results: GadProjectComparisonResult
): string {
  const lines: string[] = [];
  lines.push(
    [
      'Finding ID',
      'Layer',
      'Initial Classification',
      'Effective Classification',
      'Sign-Off Decision',
      'Engineer Comment',
      'Signed Off At',
      'Elevators',
      'Sheet Code',
      'SL Page',
      'Approved Page',
      'Location',
      'Title',
      'SL Value',
      'Approved Value',
      'Rationale',
    ]
      .map(csvEscape)
      .join(',')
  );

  for (const f of results.findings) {
    lines.push(
      [
        f.findingId,
        f.layer,
        f.classification,
        effectiveClassificationOf(f),
        f.signOff?.decision ?? 'PENDING',
        f.signOff?.comment ?? '',
        f.signOff?.signedOffAt ?? '',
        f.elevatorIds.join('; '),
        f.sheetCode ?? f.sheetCategory,
        f.slPageNumber ?? '',
        f.approvedPageNumber ?? '',
        f.locationLabel ?? '',
        f.title,
        f.slValue ?? '',
        f.approvedValue ?? '',
        f.rationale,
      ]
        .map(csvEscape)
        .join(',')
    );
  }

  lines.push('');
  lines.push(['Audit Section', 'Subject', 'Detail', 'Notes'].map(csvEscape).join(','));
  lines.push(
    [
      'MS2_VERDICT',
      workspace.projectName,
      results.ms2Verdict,
      `SL=${results.findingCounts.supplyLineImpact}, Review=${results.findingCounts.requiresReview}, Local=${results.findingCounts.localConstructionOnly}`,
    ]
      .map(csvEscape)
      .join(',')
  );

  for (const exp of results.similarToExpansions) {
    lines.push(
      ['SIMILAR_TO_EXPANSION', exp.elevatorId, exp.inheritedFrom, exp.note]
        .map(csvEscape)
        .join(',')
    );
  }

  for (const sk of collectSkippedAdminRows(workspace)) {
    lines.push(
      ['SKIPPED_ADMIN_PAGE', `${sk.slotLabel} p${sk.pageNumber}`, sk.pageClass, sk.reasons]
        .map(csvEscape)
        .join(',')
    );
  }

  if (results.elevatorTables && results.elevatorTables.length > 0) {
    lines.push('');
    lines.push(
      [
        'Elevator',
        'Section',
        'Parameter',
        'Component',
        'SL Sheet',
        'SL Page',
        'SL Value',
        'Approved Sheet',
        'Approved Page',
        'Approved Value',
        'Status',
        'Verification Note',
        'Engineer Decision',
        'Engineer Note',
      ]
        .map(csvEscape)
        .join(',')
    );
    for (const tbl of results.elevatorTables) {
      for (const r of tbl.rows) {
        lines.push(
          [
            r.elevatorId,
            r.section,
            r.parameterLabel,
            r.component,
            r.slSheetCode ?? '',
            r.slPageNumber ?? '',
            r.slValue ?? '',
            r.approvedSheetCode ?? '',
            r.approvedPageNumber ?? '',
            r.approvedValue ?? '',
            r.status,
            r.verificationNote ?? '',
            r.override?.decision ?? '',
            r.override?.comment ?? '',
          ]
            .map(csvEscape)
            .join(',')
        );
      }
    }
  }

  return lines.join('\r\n');
}

export async function buildGadChecklistWorkbookBuffer(
  workspace: GadProjectWorkspace,
  results: GadProjectComparisonResult
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'KONE Compliance Checker';
  wb.created = new Date();

  // Sheet 1: MS2 Summary
  const summarySheet = wb.addWorksheet('MS2 Summary');
  summarySheet.columns = [
    { header: 'Field', key: 'field', width: 30 },
    { header: 'Value', key: 'value', width: 55 },
  ];
  summarySheet.addRows([
    { field: 'Project Name', value: workspace.projectName },
    { field: 'Tower / Scope', value: workspace.towerOrScope || '—' },
    { field: 'Reference No', value: workspace.referenceNo || '—' },
    { field: 'MS2 Release Verdict', value: results.ms2Verdict },
    { field: 'Supply-Line Impact Findings', value: results.findingCounts.supplyLineImpact },
    { field: 'Requires Engineering Review', value: results.findingCounts.requiresReview },
    { field: 'Local Construction Only', value: results.findingCounts.localConstructionOnly },
    { field: 'Hydrated Elevators', value: results.hydratedElevators.join(', ') },
    { field: 'Compared At', value: results.comparedAt },
    { field: 'Skipped Admin Pages', value: collectSkippedAdminRows(workspace).length },
  ]);
  summarySheet.getRow(1).font = { bold: true };

  // Sheet 2 (when elevatorTables present): Elevator Dimension Matrix
  if (results.elevatorTables && results.elevatorTables.length > 0) {
    const matrixSheet = wb.addWorksheet('Elevator Dimension Matrix');
    matrixSheet.columns = [
      { header: 'Elevator', key: 'elevator', width: 14 },
      { header: 'Section', key: 'section', width: 18 },
      { header: 'Parameter', key: 'parameter', width: 28 },
      { header: 'Component', key: 'component', width: 18 },
      { header: 'SL Sheet', key: 'slSheet', width: 14 },
      { header: 'SL Page', key: 'slPage', width: 10 },
      { header: 'SL Value', key: 'slValue', width: 22 },
      { header: 'Approved Sheet', key: 'appSheet', width: 16 },
      { header: 'Approved Page', key: 'appPage', width: 14 },
      { header: 'Approved Value', key: 'appValue', width: 22 },
      { header: 'Status', key: 'status', width: 14 },
      { header: 'Verification Note', key: 'verNote', width: 32 },
      { header: 'Engineer Decision', key: 'decision', width: 28 },
      { header: 'Engineer Note', key: 'comment', width: 32 },
    ];
    matrixSheet.getRow(1).font = { bold: true };

    for (const tbl of results.elevatorTables) {
      for (const r of tbl.rows) {
        const added = matrixSheet.addRow({
          elevator: r.elevatorId,
          section: r.section,
          parameter: r.parameterLabel,
          component: r.component,
          slSheet: r.slSheetCode ?? '',
          slPage: r.slPageNumber ?? '',
          slValue: r.slValue ?? '',
          appSheet: r.approvedSheetCode ?? '',
          appPage: r.approvedPageNumber ?? '',
          appValue: r.approvedValue ?? '',
          status: r.status,
          verNote: r.verificationNote ?? '',
          decision: r.override?.decision ?? '',
          comment: r.override?.comment ?? '',
        });
        const fillHex =
          r.status === 'MATCH'
            ? 'FFD1FAE5'
            : r.status === 'MISMATCH'
              ? 'FFFEE2E2'
              : r.status === 'VERIFY'
                ? 'FFFEF3C7'
                : 'FFF1F5F9';
        added.getCell('status').fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: fillHex },
        };
      }
    }
  }

  // Sheet 2/3: Mismatches & Review Queue (Findings)
  const findingsSheet = wb.addWorksheet('Red-Pen Findings');
  findingsSheet.columns = [
    { header: 'Finding ID', key: 'findingId', width: 16 },
    { header: 'Layer', key: 'layer', width: 22 },
    { header: 'Effective Classification', key: 'effectiveClass', width: 26 },
    { header: 'Initial Classification', key: 'initialClass', width: 26 },
    { header: 'Sign-Off Decision', key: 'decision', width: 26 },
    { header: 'Engineer Comment', key: 'comment', width: 32 },
    { header: 'Elevators', key: 'elevators', width: 18 },
    { header: 'Sheet', key: 'sheet', width: 14 },
    { header: 'SL Page', key: 'slPage', width: 10 },
    { header: 'Approved Page', key: 'appPage', width: 14 },
    { header: 'Location', key: 'location', width: 18 },
    { header: 'Title', key: 'title', width: 34 },
    { header: 'SL Value', key: 'slVal', width: 26 },
    { header: 'Approved Value', key: 'appVal', width: 28 },
    { header: 'Rationale', key: 'rationale', width: 42 },
  ];
  findingsSheet.getRow(1).font = { bold: true };

  for (const f of results.findings) {
    const eff = effectiveClassificationOf(f);
    const row = findingsSheet.addRow({
      findingId: f.findingId,
      layer: f.layer,
      effectiveClass: eff,
      initialClass: f.classification,
      decision: f.signOff?.decision ?? 'PENDING',
      comment: f.signOff?.comment ?? '',
      elevators: f.elevatorIds.join(', '),
      sheet: f.sheetCode ?? f.sheetCategory,
      slPage: f.slPageNumber ?? '',
      appPage: f.approvedPageNumber ?? '',
      location: f.locationLabel ?? '',
      title: f.title,
      slVal: f.slValue ?? '',
      appVal: f.approvedValue ?? '',
      rationale: f.rationale,
    });
    const fillHex =
      eff === 'SUPPLY_LINE_IMPACT'
        ? 'FFFEE2E2'
        : eff === 'LOCAL_CONSTRUCTION_ONLY'
          ? 'FFD1FAE5'
          : 'FFFEF3C7';
    row.getCell('effectiveClass').fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: fillHex },
    };
  }

  // Sheet 3: Floor-Chart Diff Matrix
  const fcSheet = wb.addWorksheet('Floor-Chart Diff Matrix');
  fcSheet.columns = [
    { header: 'Elevator ID', key: 'lift', width: 14 },
    { header: 'Floor No', key: 'floorNo', width: 10 },
    { header: 'SL Mark', key: 'markSl', width: 12 },
    { header: 'Approved Mark', key: 'markApp', width: 14 },
    { header: 'SL Side A/C', key: 'sideSl', width: 14 },
    { header: 'Approved Side A/C', key: 'sideApp', width: 16 },
    { header: 'SL Dist (mm)', key: 'distSl', width: 14 },
    { header: 'Approved Dist (mm)', key: 'distApp', width: 16 },
    { header: 'SL Devices', key: 'devSl', width: 18 },
    { header: 'Approved Devices', key: 'devApp', width: 18 },
    { header: 'Has Diff', key: 'hasDiff', width: 10 },
    { header: 'Diff Reasons', key: 'reasons', width: 38 },
  ];
  fcSheet.getRow(1).font = { bold: true };

  for (const m of results.floorDiffMatrices) {
    for (const r of m.rows) {
      fcSheet.addRow({
        lift: m.elevatorId,
        floorNo: r.floorNo ?? '',
        markSl: r.floorMarkSl ?? '',
        markApp: r.floorMarkApproved ?? '',
        sideSl: `${r.serviceSideASl ?? '-'}/${r.serviceSideCSl ?? '-'}`,
        sideApp: `${r.serviceSideAApproved ?? '-'}/${r.serviceSideCApproved ?? '-'}`,
        distSl: r.distanceMmSl ?? '',
        distApp: r.distanceMmApproved ?? '',
        devSl: r.devicesSl.join(', '),
        devApp: r.devicesApproved.join(', '),
        hasDiff: r.hasDifference ? 'YES' : 'NO',
        reasons: r.diffReasons.join('; '),
      });
    }
    if (m.travelSumMmSl != null || m.travelSumMmApproved != null) {
      fcSheet.addRow({
        lift: m.elevatorId,
        floorNo: 'SUM',
        markSl: 'Travel Sum',
        markApp: m.gSheetTravelMmApproved != null ? `G-Sheet: ${m.gSheetTravelMmApproved}mm` : '',
        sideSl: '',
        sideApp: '',
        distSl: m.travelSumMmSl ?? '',
        distApp: m.travelSumMmApproved ?? '',
        devSl: '',
        devApp: '',
        hasDiff:
          m.travelSumMmSl != null && m.travelSumMmApproved != null && m.travelSumMmSl !== m.travelSumMmApproved
            ? 'YES'
            : 'NO',
        reasons: 'Floor-to-floor distance travel sum (mm)',
      });
    }
  }

  // Sheet 4: Skipped Admin & Similar-To Audit
  const auditSheet = wb.addWorksheet('Skipped Admin & Audit');
  auditSheet.columns = [
    { header: 'Category', key: 'cat', width: 22 },
    { header: 'Item', key: 'item', width: 28 },
    { header: 'Status / Source', key: 'status', width: 24 },
    { header: 'Notes / Reason', key: 'notes', width: 52 },
  ];
  auditSheet.getRow(1).font = { bold: true };

  for (const exp of results.similarToExpansions) {
    auditSheet.addRow({
      cat: 'Similar-To Expansion',
      item: exp.elevatorId,
      status: `Inherited from ${exp.inheritedFrom}`,
      notes: exp.note,
    });
  }
  for (const sk of collectSkippedAdminRows(workspace)) {
    auditSheet.addRow({
      cat: 'Skipped Admin Page',
      item: `${sk.slotLabel} Page ${sk.pageNumber}`,
      status: `${sk.pageClass} (${sk.override})`,
      notes: sk.reasons,
    });
  }

  const rawBuffer = await wb.xlsx.writeBuffer();
  return Buffer.from(rawBuffer);
}
