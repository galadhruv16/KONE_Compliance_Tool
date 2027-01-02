import ExcelJS from 'exceljs';
import {
  GadActionSummaryBucket,
  GadActionSummaryItem,
  GadActionSummarySource,
  GadComparisonFinding,
  GadMs2Classification,
  GadProjectActionSummary,
  GadProjectComparisonResult,
  GadProjectWorkspace,
} from '../../types/gad.js';
import { buildProjectActionSummary } from './comparison/actionSummaryBuilder.js';

const ACTION_BUCKET_META: Record<
  GadActionSummaryBucket,
  { label: string; fillHex: string }
> = {
  SL_CHANGE: { label: 'SL Change Required', fillHex: 'FFFEE2E2' },
  MISSING_VALUE: { label: 'Missing / Not Detected', fillHex: 'FFF1F5F9' },
  NEEDS_VERIFICATION: { label: 'Needs Verification', fillHex: 'FFFEF3C7' },
  LOCAL_NOTE: { label: 'Local Note', fillHex: 'FFEFF6FF' },
};

const ACTION_SOURCE_LABELS: Record<GadActionSummarySource, string> = {
  G_SHEET_CORE: 'G-Sheet Core',
  STRUCTURAL_DIM: 'Structural Dim',
  MSL_ITEMS: 'M/S/L Items',
  FLOOR_CHART: 'Floor Chart',
  NATIVE_ANNOTATION: 'PDF Annotation',
  COVERAGE: 'Coverage / Sheet',
};

function resolveExportActionSummary(
  results: GadProjectComparisonResult
): GadProjectActionSummary | null {
  if (results.actionSummary) {
    return results.actionSummary;
  }
  if (results.elevatorTables && results.elevatorTables.length > 0) {
    return buildProjectActionSummary(results);
  }
  return null;
}

function formatSheetPageCell(sheetCode: string | null, pageNumber: number | null): string {
  if (pageNumber === null) return sheetCode ?? '';
  return sheetCode ? `${sheetCode} p.${pageNumber}` : `p.${pageNumber}`;
}

function collectCleanElevatorIds(summary: GadProjectActionSummary): string[] {
  return summary.elevators
    .filter(
      (e) =>
        e.counts.slChanges === 0 &&
        e.counts.missingValues === 0 &&
        e.counts.needsVerification === 0
    )
    .map((e) => e.elevatorId);
}

function collectAllSummaryItems(summary: GadProjectActionSummary): GadActionSummaryItem[] {
  return [...summary.elevators.flatMap((e) => e.items), ...summary.projectWideItems];
}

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

function sanitizeFormulaValue(val: string): string {
  if (/^\s*[=+@|\t\r\n]/.test(val) || (/^\s*-/.test(val) && !/^\s*-\d+(?:\.\d+)?\s*$/.test(val))) {
    return `'${val}`;
  }
  return val;
}

function sanitizeExcelCellValue(val: unknown): unknown {
  if (typeof val !== 'string') return val;
  return sanitizeFormulaValue(val);
}

function sanitizeWorkbookStrings(wb: ExcelJS.Workbook): void {
  wb.eachSheet((sheet) => {
    sheet.eachRow((row, rowNum) => {
      if (rowNum === 1) return;
      row.eachCell((cell) => {
        if (typeof cell.value === 'string') {
          cell.value = sanitizeExcelCellValue(cell.value) as string;
        }
      });
    });
  });
}

function csvEscape(val: unknown): string {
  let str = val === null || val === undefined ? '' : String(val);
  // Neutralize Excel/Sheets CSV formula injection while preserving plain negative numbers
  str = sanitizeFormulaValue(str);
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
  lines.push(
    [
      'RULE_PACK_VERSION',
      workspace.projectName,
      results.rulePackVersion ?? '1.0.0',
      'Rule Pack Version',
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

  const actionSummary = resolveExportActionSummary(results);
  if (actionSummary) {
    const cleanIds = collectCleanElevatorIds(actionSummary);
    const items = collectAllSummaryItems(actionSummary);
    lines.push('');
    lines.push(
      [
        'Action Summary Elevator',
        'Category',
        'Source',
        'Parameter',
        'SL Sheet / Page',
        'Approved Sheet / Page',
        'Action Summary Sentence',
      ]
        .map(csvEscape)
        .join(',')
    );
    for (const item of items) {
      lines.push(
        [
          item.elevatorId === 'PROJECT_WIDE' ? 'Project-Wide' : item.elevatorId,
          ACTION_BUCKET_META[item.bucket].label,
          ACTION_SOURCE_LABELS[item.source],
          item.parameterLabel,
          formatSheetPageCell(item.slSheetCode, item.slPageNumber),
          formatSheetPageCell(item.approvedSheetCode, item.approvedPageNumber),
          item.sentence,
        ]
          .map(csvEscape)
          .join(',')
      );
    }
    if (cleanIds.length > 0) {
      lines.push(
        [
          'CLEAN LIFTS',
          'No Changes Required',
          'Summary',
          `${cleanIds.length} lift(s)`,
          '',
          '',
          `No Changes Required: ${cleanIds.join(', ')}`,
        ]
          .map(csvEscape)
          .join(',')
      );
    }
  }

  if (results.floorDiffMatrices && results.floorDiffMatrices.length > 0) {
    lines.push('');
    lines.push('FLOOR_CHART_DIFF_MATRIX');
    lines.push(
      [
        'Elevator',
        'Floor NO',
        'SL Mark',
        'Approved Mark',
        'SL Side A',
        'Approved Side A',
        'SL Side C',
        'Approved Side C',
        'SL Distance (mm)',
        'Approved Distance (mm)',
        'Has Diff',
        'Reasons',
      ]
        .map(csvEscape)
        .join(',')
    );
    for (const m of results.floorDiffMatrices) {
      for (const r of m.rows) {
        lines.push(
          [
            m.elevatorId,
            r.floorNo ?? '',
            r.floorMarkSl ?? '',
            r.floorMarkApproved ?? '',
            r.serviceSideASl ?? '',
            r.serviceSideAApproved ?? '',
            r.serviceSideCSl ?? '',
            r.serviceSideCApproved ?? '',
            r.distanceMmSl ?? '',
            r.distanceMmApproved ?? '',
            r.hasDifference ? 'YES' : 'NO',
            r.diffReasons.join('; '),
          ]
            .map(csvEscape)
            .join(',')
        );
      }
      lines.push(
        [
          m.elevatorId,
          'TOTAL_TRAVEL_SUM',
          m.gSheetTravelMmSl != null ? `G-Sheet: ${m.gSheetTravelMmSl} mm` : '',
          m.gSheetTravelMmApproved != null ? `G-Sheet: ${m.gSheetTravelMmApproved} mm` : '',
          '',
          '',
          '',
          '',
          m.travelSumMmSl ?? '',
          m.travelSumMmApproved ?? '',
          m.travelSumMmSl != null && m.travelSumMmApproved != null && m.travelSumMmSl !== m.travelSumMmApproved
            ? 'YES'
            : 'NO',
          'Floor-to-floor distance travel sum (mm)',
        ]
          .map(csvEscape)
          .join(',')
      );
    }
  }

  return lines.join('\r\n');
}

export async function buildGadChecklistWorkbookBuffer(
  workspace: GadProjectWorkspace,
  results: GadProjectComparisonResult,
  cadSignals?: {
    dimensionOverrides: Array<{
      slot: string;
      pageNumber: number;
      sheetCode: string | null;
      dimCode: string | null;
      rawText: string;
      displayedValue: number;
      measuredValue: number;
      deltaMm: number;
    }>;
    revClouds: Array<{
      slot: string;
      pageNumber: number;
      sheetCode: string | null;
      layer: string;
      locationLabel: string;
      enclosedTexts: string[];
    }>;
    healthAlerts: Array<{
      slot: string;
      pageNumber: number;
      filename: string;
      healthStatus: string;
      message: string;
    }>;
  }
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
    { field: 'Rule Pack Version', value: results.rulePackVersion ?? '1.0.0' },
    { field: 'Skipped Admin Pages', value: collectSkippedAdminRows(workspace).length },
  ]);
  summarySheet.getRow(1).font = { bold: true };

  // Sheet 2 (when actionSummary or elevatorTables present): Action Summary
  const actionSummary = resolveExportActionSummary(results);
  if (actionSummary) {
    const actionSheet = wb.addWorksheet('Action Summary');
    actionSheet.columns = [
      { header: 'Elevator', key: 'elevator', width: 14 },
      { header: 'Category', key: 'category', width: 22 },
      { header: 'Source', key: 'source', width: 18 },
      { header: 'Parameter', key: 'parameter', width: 28 },
      { header: 'SL Sheet / Page', key: 'slSheetPage', width: 16 },
      { header: 'Approved Sheet / Page', key: 'appSheetPage', width: 20 },
      { header: 'Action Summary Sentence', key: 'sentence', width: 78 },
    ];
    actionSheet.getRow(1).font = { bold: true };

    const allItems = collectAllSummaryItems(actionSummary);
    for (const item of allItems) {
      const bucketMeta = ACTION_BUCKET_META[item.bucket];
      const added = actionSheet.addRow({
        elevator: item.elevatorId === 'PROJECT_WIDE' ? 'Project-Wide' : item.elevatorId,
        category: bucketMeta.label,
        source: ACTION_SOURCE_LABELS[item.source],
        parameter: item.parameterLabel,
        slSheetPage: formatSheetPageCell(item.slSheetCode, item.slPageNumber),
        appSheetPage: formatSheetPageCell(item.approvedSheetCode, item.approvedPageNumber),
        sentence: item.sentence,
      });
      added.getCell('category').fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: bucketMeta.fillHex },
      };
      added.getCell('sentence').alignment = { wrapText: true, vertical: 'top' };
    }

    const cleanIds = collectCleanElevatorIds(actionSummary);
    if (cleanIds.length > 0) {
      const cleanRow = actionSheet.addRow({
        elevator: 'CLEAN LIFTS',
        category: 'No Changes Required',
        source: 'Summary',
        parameter: `${cleanIds.length} lift(s)`,
        slSheetPage: '',
        appSheetPage: '',
        sentence: `No Changes Required: ${cleanIds.join(', ')}`,
      });
      cleanRow.getCell('category').fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFD1FAE5' },
      };
      cleanRow.getCell('sentence').alignment = { wrapText: true, vertical: 'top' };
    }
  }

  // Sheet 3 (when elevatorTables present): Elevator Dimension Matrix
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
        markSl: m.gSheetTravelMmSl != null ? `G-Sheet: ${m.gSheetTravelMmSl}mm` : 'Travel Sum',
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

  if (
    cadSignals &&
    (cadSignals.dimensionOverrides.length > 0 ||
      cadSignals.revClouds.length > 0 ||
      cadSignals.healthAlerts.length > 0)
  ) {
    const cadSheet = wb.addWorksheet('CAD Signals');
    cadSheet.columns = [
      { header: 'Signal Type', key: 'type', width: 22 },
      { header: 'Side', key: 'side', width: 14 },
      { header: 'Page', key: 'page', width: 8 },
      { header: 'Sheet / File', key: 'sheet', width: 24 },
      { header: 'Code / Layer', key: 'code', width: 20 },
      { header: 'Details', key: 'details', width: 64 },
    ];
    cadSheet.getRow(1).font = { bold: true };
    for (const ovr of cadSignals.dimensionOverrides) {
      cadSheet.addRow({
        type: 'Dimension Override',
        side: ovr.slot === 'sl' ? 'Supply-Line' : 'Approved',
        page: ovr.pageNumber,
        sheet: ovr.sheetCode ?? `Page ${ovr.pageNumber}`,
        code: ovr.dimCode ?? '—',
        details: `${ovr.rawText} (displayed ${ovr.displayedValue} mm vs measured ${ovr.measuredValue} mm, delta ${ovr.deltaMm} mm)`,
      });
    }
    for (const rc of cadSignals.revClouds) {
      cadSheet.addRow({
        type: 'REVCLOUD',
        side: rc.slot === 'sl' ? 'Supply-Line' : 'Approved',
        page: rc.pageNumber,
        sheet: rc.sheetCode ?? `Page ${rc.pageNumber}`,
        code: rc.layer,
        details: `${rc.locationLabel}${rc.enclosedTexts.length > 0 ? ` — ${rc.enclosedTexts.join(' | ')}` : ''}`,
      });
    }
    for (const alert of cadSignals.healthAlerts) {
      cadSheet.addRow({
        type: 'Sheet Health Alert',
        side: alert.slot === 'sl' ? 'Supply-Line' : 'Approved',
        page: alert.pageNumber,
        sheet: alert.filename,
        code: alert.healthStatus,
        details: alert.message,
      });
    }
  }

  sanitizeWorkbookStrings(wb);
  const rawBuffer = await wb.xlsx.writeBuffer();
  return Buffer.from(rawBuffer);
}
