import React, { useMemo, useState } from 'react';
import type {
  GadPageExtractionResult,
  GadProjectExtractionData,
  GadSpecParamEntry,
} from '../../types/gad.js';

export interface GadExtractionSummaryPanelProps {
  extraction: GadProjectExtractionData;
  isExtracting: boolean;
  isCadMode?: boolean;
  onReExtract: () => void;
}

type ExtractionTab = 'SPECS' | 'FLOOR_CHARTS' | 'ANNOTATIONS';
type SideFilter = 'ALL' | 'SL' | 'APPROVED';

export const GadExtractionSummaryPanel: React.FC<GadExtractionSummaryPanelProps> = ({
  extraction,
  isExtracting,
  isCadMode = false,
  onReExtract,
}) => {
  const [activeTab, setActiveTab] = useState<ExtractionTab>('SPECS');
  const [sideFilter, setSideFilter] = useState<SideFilter>('ALL');

  const taggedPages = useMemo(() => {
    const out: Array<{ side: 'SL' | 'APPROVED'; sideLabel: string; page: GadPageExtractionResult }> = [];
    if (sideFilter === 'ALL' || sideFilter === 'SL') {
      for (const page of extraction.slPages) {
        out.push({ side: 'SL', sideLabel: 'Supply-Line', page });
      }
    }
    if (sideFilter === 'ALL' || sideFilter === 'APPROVED') {
      for (const page of extraction.approvedPages) {
        out.push({ side: 'APPROVED', sideLabel: 'Customer-Approved', page });
      }
    }
    return out;
  }, [extraction, sideFilter]);

  const flatSpecRows = useMemo(() => {
    const rows: Array<{
      sideLabel: string;
      sheetCode: string | null;
      item: GadSpecParamEntry;
    }> = [];
    for (const entry of taggedPages) {
      for (const sp of [...entry.page.specParams, ...entry.page.dimensionCallouts]) {
        rows.push({
          sideLabel: entry.sideLabel,
          sheetCode: entry.page.sheetCode,
          item: sp,
        });
      }
    }
    return rows;
  }, [taggedPages]);

  const flatFloorCharts = useMemo(() => {
    return taggedPages.flatMap((entry) =>
      entry.page.floorCharts.map((fc) => ({
        sideLabel: entry.sideLabel,
        sheetCode: entry.page.sheetCode,
        chart: fc,
      }))
    );
  }, [taggedPages]);

  const flatAnnotations = useMemo(() => {
    return taggedPages.flatMap((entry) =>
      entry.page.digitalAnnotations.map((annot) => ({
        sideLabel: entry.sideLabel,
        sheetCode: entry.page.sheetCode,
        annot,
      }))
    );
  }, [taggedPages]);

  const { summary } = extraction;

  return (
    <section
      id="gad-extraction-panel"
      style={styles.card}
      aria-label="Structured Spec & Floor-Chart Extraction (GAD-F7)"
    >
      <div style={styles.headerRow}>
        <div>
          <div style={styles.titleLine}>
            <h2 style={styles.heading}>
              Structured Drawing Spec &amp; Floor-Chart Extraction (GAD-F7)
            </h2>
            <span style={styles.readyBadge}>
              EXTRACTED v{extraction.version} • MAP v{extraction.mappingVersion}
            </span>
          </div>
          <p style={styles.subtext}>
            {isCadMode
              ? 'Deterministic parameter tables, clearance callouts, and combined/split floor schedules extracted across mapped sheets.'
              : 'Deterministic parameter tables, clearance callouts, combined/split floor schedules, and embedded Adobe comments extracted across mapped sheets.'}
          </p>
        </div>

        <button
          type="button"
          disabled={isExtracting}
          onClick={onReExtract}
          style={styles.reExtractBtn}
        >
          {isExtracting ? 'Re-Extracting...' : 'Re-Run Spec Extraction'}
        </button>
      </div>

      <div style={styles.kpiGrid}>
        <div style={styles.kpiBox}>
          <span style={styles.kpiValue}>
            {summary.slPagesExtracted + summary.approvedPagesExtracted}
          </span>
          <span style={styles.kpiLabel}>
            Mapped Sheets ({summary.slPagesExtracted} SL / {summary.approvedPagesExtracted} App)
          </span>
        </div>
        <div style={styles.kpiBox}>
          <span style={styles.kpiValue}>{summary.specParamCount}</span>
          <span style={styles.kpiLabel}>Table Spec Params</span>
        </div>
        <div style={styles.kpiBox}>
          <span style={styles.kpiValue}>{summary.dimensionCalloutCount}</span>
          <span style={styles.kpiLabel}>Dimensions &amp; Hardware</span>
        </div>
        <div style={styles.kpiBox}>
          <span style={styles.kpiValue}>{summary.floorChartCount}</span>
          <span style={styles.kpiLabel}>Floor Charts Parsed</span>
        </div>
        <div style={styles.kpiBox}>
          <span style={styles.kpiValue}>{summary.digitalAnnotationCount}</span>
          <span style={styles.kpiLabel}>Digital Markups</span>
        </div>
      </div>

      <div style={styles.controlsRow}>
        <div style={styles.tabsRow}>
          {(
            [
              { id: 'SPECS', label: `Specs & Callouts (${flatSpecRows.length})` },
              { id: 'FLOOR_CHARTS', label: `Floor Charts (${flatFloorCharts.length})` },
              { id: 'ANNOTATIONS', label: `Digital Annotations (${flatAnnotations.length})` },
            ] as Array<{ id: ExtractionTab; label: string }>
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              style={{
                ...styles.tabBtn,
                backgroundColor: activeTab === tab.id ? '#0055D4' : '#F8FAFC',
                color: activeTab === tab.id ? '#FFFFFF' : '#334155',
                borderColor: activeTab === tab.id ? '#0055D4' : '#CBD5E1',
              }}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div style={styles.sideToggle}>
          {(['ALL', 'SL', 'APPROVED'] as SideFilter[]).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => setSideFilter(mode)}
              style={{
                ...styles.filterPill,
                backgroundColor: sideFilter === mode ? '#1E293B' : '#FFFFFF',
                color: sideFilter === mode ? '#FFFFFF' : '#475569',
              }}
            >
              {mode === 'ALL'
                ? isCadMode
                  ? 'Both Packages'
                  : 'Both PDFs'
                : mode === 'SL'
                  ? 'Supply-Line'
                  : 'Approved'}
            </button>
          ))}
        </div>
      </div>

      {activeTab === 'SPECS' && (
        <div style={styles.tableWrap}>
          {flatSpecRows.length === 0 ? (
            <div style={styles.emptyNotice}>
              No table specification or dimension callouts extracted on the selected filter.
            </div>
          ) : (
            <table style={styles.table}>
              <thead>
                <tr>
                  <th style={styles.th}>Document</th>
                  <th style={styles.th}>Page / Sheet</th>
                  <th style={styles.th}>Parameter</th>
                  <th style={styles.th}>Lift Scope</th>
                  <th style={styles.th}>Extracted Value</th>
                  <th style={styles.th}>Source Method</th>
                </tr>
              </thead>
              <tbody>
                {flatSpecRows.slice(0, 140).map((row, idx) => (
                  <tr key={`${row.sideLabel}-${row.item.sourcePage}-${idx}`} style={styles.tr}>
                    <td style={styles.td}>{row.sideLabel}</td>
                    <td style={styles.td}>
                      p{row.item.sourcePage}
                      {row.sheetCode ? ` (${row.sheetCode})` : ''}
                    </td>
                    <td style={styles.tdBold}>
                      {row.item.parameterName}
                      {row.item.canonicalKey ? (
                        <div style={styles.canonTag}>{row.item.canonicalKey}</div>
                      ) : null}
                    </td>
                    <td style={styles.td}>
                      {row.item.elevatorScope.length > 0
                        ? row.item.elevatorScope.join(', ')
                        : 'Group'}
                    </td>
                    <td style={styles.tdVal}>{row.item.rawValue}</td>
                    <td style={styles.td}>
                      <span style={styles.methodChip}>{row.item.extractionMethod}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {flatSpecRows.length > 140 && (
            <div style={styles.truncatedNote}>
              Showing first 140 of {flatSpecRows.length} extracted parameters (full dataset persisted
              for automated GAD-F9 comparison).
            </div>
          )}
        </div>
      )}

      {activeTab === 'FLOOR_CHARTS' && (
        <div style={styles.chartsList}>
          {flatFloorCharts.length === 0 ? (
            <div style={styles.emptyNotice}>
              No Floor Chart tables detected across mapped pages.
            </div>
          ) : (
            flatFloorCharts.map((entry) => {
              const { chart } = entry;
              return (
                <div
                  key={`${entry.sideLabel}-${chart.sourcePage}-${chart.scheduleId}`}
                  style={styles.chartCard}
                >
                  <div style={styles.chartCardHeader}>
                    <div>
                      <span style={styles.chartTitle}>
                        {entry.sideLabel} • Page {chart.sourcePage}
                        {entry.sheetCode ? ` (${entry.sheetCode})` : ''} —{' '}
                        {chart.elevatorIds.length > 0 ? chart.elevatorIds.join(', ') : 'Group Chart'}
                      </span>
                      <span style={styles.chartMeta}>
                        {chart.totalRows} Stops
                        {chart.signalizationSeries ? ` • ${chart.signalizationSeries}` : ''} •{' '}
                        {chart.extractionMethod}
                      </span>
                    </div>
                  </div>

                  {chart.fixtureBindings.length > 0 && (
                    <div style={styles.fixturesBar}>
                      {chart.fixtureBindings.map((fb, idx) => (
                        <span key={`${fb.deviceCode}-${idx}`} style={styles.fixtureChip}>
                          <strong>{fb.deviceCode}</strong>
                          {fb.sideA ? ` A:${fb.sideA}` : ''}
                          {fb.sideC ? ` C:${fb.sideC}` : ''}
                        </span>
                      ))}
                    </div>
                  )}

                  <div style={styles.tableWrap}>
                    <table style={styles.table}>
                      <thead>
                        <tr>
                          <th style={styles.th}>Floor No</th>
                          <th style={styles.th}>Floor Mark</th>
                          <th style={styles.th}>Side A</th>
                          <th style={styles.th}>Side C</th>
                          <th style={styles.th}>Slab Dist (mm)</th>
                          <th style={styles.th}>Cum. Level (mm)</th>
                          <th style={styles.th}>Landing Devices</th>
                        </tr>
                      </thead>
                      <tbody>
                        {chart.stops.slice(0, 30).map((st, idx) => (
                          <tr key={`${chart.scheduleId}-${idx}`} style={styles.tr}>
                            <td style={styles.td}>{st.floorNo ?? '—'}</td>
                            <td style={styles.tdBold}>{st.floorMark}</td>
                            <td style={styles.td}>{st.serviceSideA ?? '—'}</td>
                            <td style={styles.td}>{st.serviceSideC ?? '—'}</td>
                            <td style={styles.tdVal}>
                              {st.floorDistanceMm !== null ? `${st.floorDistanceMm}` : '—'}
                            </td>
                            <td style={styles.td}>
                              {st.cumulativeLevelMm !== null ? `${st.cumulativeLevelMm}` : '—'}
                            </td>
                            <td style={styles.td}>
                              {st.landingDevices.length > 0 ? st.landingDevices.join(', ') : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {chart.stops.length > 30 && (
                      <div style={styles.truncatedNote}>
                        Showing first 30 of {chart.stops.length} extracted floor stops (all stops
                        are compared in the MS2 Floor-Chart Diff Matrix).
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {activeTab === 'ANNOTATIONS' && (
        <div style={styles.chartsList}>
          {flatAnnotations.length === 0 ? (
            <div style={styles.emptyNotice}>
              No embedded Adobe digital annotations (FreeText, Ink, Highlight, StrikeOut) found on
              mapped pages.
            </div>
          ) : (
            flatAnnotations.map(({ sideLabel, sheetCode, annot }) => (
              <div key={`${sideLabel}-${annot.annotId}`} style={styles.annotCard}>
                <div style={styles.annotHeader}>
                  <span style={styles.annotSubtype}>{annot.subtype}</span>
                  <span style={styles.annotMeta}>
                    {sideLabel} • Page {annot.sourcePage}
                    {sheetCode ? ` (${sheetCode})` : ''}
                    {annot.author ? ` • Author: ${annot.author}` : ''}
                  </span>
                </div>
                <div style={styles.annotContent}>{annot.content}</div>
                {annot.nearestCadContext.length > 0 && (
                  <div style={styles.contextRow}>
                    <span style={styles.contextLabel}>Nearest CAD Anchors:</span>
                    {annot.nearestCadContext.map((ctx, i) => (
                      <span key={i} style={styles.contextChip}>
                        {ctx}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}
    </section>
  );
};

const styles: Record<string, React.CSSProperties> = {
  card: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #CBD5E1',
    borderRadius: 12,
    padding: 20,
    marginBottom: 20,
    boxShadow: '0 2px 10px rgba(15, 23, 42, 0.04)',
  },
  headerRow: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 12,
    flexWrap: 'wrap',
    marginBottom: 14,
  },
  titleLine: {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    flexWrap: 'wrap',
    marginBottom: 6,
  },
  heading: {
    margin: 0,
    fontSize: 18,
    fontWeight: 700,
    color: '#0F172A',
  },
  readyBadge: {
    fontSize: 11,
    fontWeight: 700,
    padding: '3px 10px',
    borderRadius: 999,
    backgroundColor: '#EFF6FF',
    color: '#1D4ED8',
    border: '1px solid #BFDBFE',
  },
  subtext: {
    margin: 0,
    fontSize: 13,
    color: '#475569',
  },
  reExtractBtn: {
    padding: '8px 14px',
    borderRadius: 8,
    border: '1px solid #CBD5E1',
    backgroundColor: '#FFFFFF',
    color: '#1E293B',
    fontSize: 13,
    fontWeight: 600,
    cursor: 'pointer',
  },
  kpiGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
    gap: 10,
    marginBottom: 16,
  },
  kpiBox: {
    padding: '10px 12px',
    borderRadius: 8,
    backgroundColor: '#F8FAFC',
    border: '1px solid #E2E8F0',
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
  },
  kpiValue: {
    fontSize: 20,
    fontWeight: 800,
    color: '#0F172A',
  },
  kpiLabel: {
    fontSize: 11,
    color: '#64748B',
    fontWeight: 600,
  },
  controlsRow: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 10,
    marginBottom: 12,
  },
  tabsRow: {
    display: 'flex',
    gap: 6,
    flexWrap: 'wrap',
  },
  tabBtn: {
    padding: '7px 13px',
    borderRadius: 8,
    border: '1px solid #CBD5E1',
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
  },
  sideToggle: {
    display: 'flex',
    gap: 4,
    padding: 3,
    borderRadius: 8,
    backgroundColor: '#F1F5F9',
    border: '1px solid #E2E8F0',
  },
  filterPill: {
    border: 'none',
    borderRadius: 6,
    padding: '5px 10px',
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
  },
  tableWrap: {
    overflowX: 'auto',
    border: '1px solid #E2E8F0',
    borderRadius: 8,
  },
  table: {
    width: '100%',
    borderCollapse: 'collapse',
    fontSize: 12,
  },
  th: {
    textAlign: 'left',
    padding: '8px 10px',
    backgroundColor: '#F8FAFC',
    color: '#475569',
    fontWeight: 600,
    borderBottom: '1px solid #E2E8F0',
  },
  tr: {
    borderBottom: '1px solid #F1F5F9',
  },
  td: {
    padding: '7px 10px',
    color: '#334155',
  },
  tdBold: {
    padding: '7px 10px',
    fontWeight: 600,
    color: '#0F172A',
  },
  tdVal: {
    padding: '7px 10px',
    fontWeight: 700,
    color: '#0369A1',
  },
  canonTag: {
    fontSize: 10,
    color: '#64748B',
    fontFamily: 'monospace',
  },
  methodChip: {
    display: 'inline-block',
    fontSize: 10,
    fontWeight: 700,
    padding: '2px 7px',
    borderRadius: 999,
    backgroundColor: '#F1F5F9',
    color: '#475569',
  },
  truncatedNote: {
    padding: '8px 10px',
    fontSize: 11,
    color: '#64748B',
    backgroundColor: '#F8FAFC',
    borderTop: '1px solid #E2E8F0',
  },
  emptyNotice: {
    padding: 14,
    borderRadius: 8,
    backgroundColor: '#F8FAFC',
    border: '1px dashed #CBD5E1',
    fontSize: 13,
    color: '#475569',
  },
  chartsList: {
    display: 'flex',
    flexDirection: 'column',
    gap: 12,
  },
  chartCard: {
    padding: 12,
    borderRadius: 10,
    border: '1px solid #E2E8F0',
    backgroundColor: '#FFFFFF',
  },
  chartCardHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  chartTitle: {
    fontSize: 14,
    fontWeight: 700,
    color: '#0F172A',
    marginRight: 10,
  },
  chartMeta: {
    fontSize: 12,
    color: '#64748B',
  },
  fixturesBar: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 6,
    marginBottom: 10,
  },
  fixtureChip: {
    fontSize: 11,
    padding: '3px 8px',
    borderRadius: 6,
    backgroundColor: '#EFF6FF',
    color: '#1E40AF',
    border: '1px solid #BFDBFE',
  },
  annotCard: {
    padding: 12,
    borderRadius: 8,
    border: '1px solid #FDE68A',
    backgroundColor: '#FFFDF7',
  },
  annotHeader: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    marginBottom: 6,
  },
  annotSubtype: {
    fontSize: 11,
    fontWeight: 700,
    padding: '2px 8px',
    borderRadius: 999,
    backgroundColor: '#FEF3C7',
    color: '#92400E',
  },
  annotMeta: {
    fontSize: 12,
    color: '#64748B',
  },
  annotContent: {
    fontSize: 13,
    fontWeight: 600,
    color: '#0F172A',
    marginBottom: 6,
  },
  contextRow: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 6,
    alignItems: 'center',
  },
  contextLabel: {
    fontSize: 11,
    color: '#64748B',
    fontWeight: 600,
  },
  contextChip: {
    fontSize: 11,
    padding: '2px 7px',
    borderRadius: 4,
    backgroundColor: '#F1F5F9',
    color: '#334155',
    fontFamily: 'monospace',
  },
};
