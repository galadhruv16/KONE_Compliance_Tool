import React, { useMemo, useState } from 'react';
import type { ProjectElevatorSummary } from '../../types/project.js';

interface ProjectElevatorsPageProps {
  elevators: ProjectElevatorSummary[];
  onSelectElevator: (elevatorId: string) => void;
  onOpenGad: () => void;
}

export const ProjectElevatorsPage: React.FC<ProjectElevatorsPageProps> = ({
  elevators,
  onSelectElevator,
  onOpenGad,
}) => {
  const [search, setSearch] = useState('');
  const [viewMode, setViewMode] = useState<'grid' | 'table'>('grid');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'EXTRACTED' | 'DISCOVERED_ONLY' | 'DECLARED_ONLY'>('ALL');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return elevators.filter((e) => {
      if (statusFilter !== 'ALL' && e.specStatus !== statusFilter) return false;
      if (!q) return true;
      return (
        e.elevatorId.toLowerCase().includes(q) ||
        e.sapNumbers.some((s) => s.toLowerCase().includes(q)) ||
        (e.quickSpecs.productType ?? '').toLowerCase().includes(q)
      );
    });
  }, [elevators, search, statusFilter]);

  return (
    <main style={styles.page}>
      <div style={styles.wrap}>
        <div style={styles.headerRow}>
          <div>
            <h1 style={styles.title}>Elevators &amp; Specifications</h1>
            <p style={styles.subtitle}>
              Progressively detected from Compare GADs. Select any elevator to view its
              latest Supply-Line drawing specs and Order Form tab.
            </p>
          </div>
          <div style={styles.viewToggle}>
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              style={{ ...styles.toggleBtn, ...(viewMode === 'grid' ? styles.toggleBtnActive : {}) }}
            >
              Cards
            </button>
            <button
              type="button"
              onClick={() => setViewMode('table')}
              style={{ ...styles.toggleBtn, ...(viewMode === 'table' ? styles.toggleBtnActive : {}) }}
            >
              Table
            </button>
          </div>
        </div>

        <div style={styles.toolbar}>
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by lift ID, SAP number, or product type..."
            style={styles.searchInput}
          />
          <div style={styles.filterPills}>
            {(
              [
                ['ALL', 'All'],
                ['EXTRACTED', 'SL Specs Ready'],
                ['DISCOVERED_ONLY', 'Discovered'],
                ['DECLARED_ONLY', 'Declared'],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setStatusFilter(k)}
                style={{ ...styles.pill, ...(statusFilter === k ? styles.pillActive : {}) }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {filtered.length === 0 ? (
          <div style={styles.emptyBox}>
            {elevators.length === 0 ? (
              <>
                <p style={{ margin: '0 0 12px' }}>No elevators have been detected in this project yet.</p>
                <button type="button" style={styles.primaryBtn} onClick={onOpenGad}>
                  Go to Compare GADs →
                </button>
              </>
            ) : (
              <p style={{ margin: 0 }}>No elevators match your search/filter.</p>
            )}
          </div>
        ) : viewMode === 'grid' ? (
          <div style={styles.grid}>
            {filtered.map((elev) => (
              <button
                key={elev.elevatorId}
                type="button"
                onClick={() => onSelectElevator(elev.elevatorId)}
                style={styles.card}
              >
                <div style={styles.cardTop}>
                  <span style={styles.liftId}>{elev.elevatorId}</span>
                  <span style={styles.statusChip}>{elev.specStatus.replace('_', ' ')}</span>
                </div>
                {elev.sapNumbers.length > 0 && (
                  <div style={styles.sap}>SAP: {elev.sapNumbers.join(', ')}</div>
                )}
                <div style={styles.quickMeta}>
                  <div><strong>Product:</strong> {elev.quickSpecs.productType ?? '—'}</div>
                  <div><strong>Load / Speed:</strong> {[elev.quickSpecs.ratedLoad, elev.quickSpecs.ratedSpeed].filter(Boolean).join(' • ') || '—'}</div>
                  <div><strong>Shaft:</strong> {elev.quickSpecs.shaftSize ?? '—'}</div>
                  <div><strong>Travel:</strong> {elev.quickSpecs.travel ?? '—'}</div>
                </div>
                <div style={styles.cardFooter}>
                  <span style={{ color: '#00509E', fontWeight: 700, fontSize: '12px' }}>
                    View Specifications →
                  </span>
                </div>
              </button>
            ))}
          </div>
        ) : (
          <div style={styles.tableWrap}>
            <table style={styles.table}>
              <thead>
                <tr>
                  <th style={styles.th}>Elevator</th>
                  <th style={styles.th}>SAP No.</th>
                  <th style={styles.th}>Status</th>
                  <th style={styles.th}>Product</th>
                  <th style={styles.th}>Load</th>
                  <th style={styles.th}>Speed</th>
                  <th style={styles.th}>Stops</th>
                  <th style={styles.th}>Travel</th>
                  <th style={styles.th}>Shaft (WW×WD)</th>
                  <th style={styles.th}>Order Form</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((elev) => (
                  <tr
                    key={elev.elevatorId}
                    tabIndex={0}
                    role="button"
                    onClick={() => onSelectElevator(elev.elevatorId)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelectElevator(elev.elevatorId);
                      }
                    }}
                    style={styles.tr}
                  >
                    <td style={{ ...styles.td, fontWeight: 700, color: '#00509E' }}>{elev.elevatorId}</td>
                    <td style={{ ...styles.td, fontFamily: 'monospace' }}>{elev.sapNumbers[0] ?? '—'}</td>
                    <td style={styles.td}>{elev.specStatus.replace('_', ' ')}</td>
                    <td style={styles.td}>{elev.quickSpecs.productType ?? '—'}</td>
                    <td style={styles.td}>{elev.quickSpecs.ratedLoad ?? '—'}</td>
                    <td style={styles.td}>{elev.quickSpecs.ratedSpeed ?? '—'}</td>
                    <td style={styles.td}>{elev.quickSpecs.floorsStops ?? '—'}</td>
                    <td style={styles.td}>{elev.quickSpecs.travel ?? '—'}</td>
                    <td style={styles.td}>{elev.quickSpecs.shaftSize ?? '—'}</td>
                    <td style={styles.td}>{elev.hasOrderFormSpecs ? 'Ready' : 'Pending'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </main>
  );
};

const styles: Record<string, React.CSSProperties> = {
  page: { flex: 1, padding: '26px 28px', backgroundColor: '#F8FAFC' },
  wrap: { maxWidth: '1280px', margin: '0 auto' },
  headerRow: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', marginBottom: '18px', gap: '12px', flexWrap: 'wrap' },
  title: { fontSize: '22px', fontWeight: 800, color: '#0F172A', margin: '0 0 4px' },
  subtitle: { fontSize: '13px', color: '#475569', margin: 0 },
  viewToggle: { display: 'flex', border: '1px solid #CBD5E1', borderRadius: '6px', overflow: 'hidden', backgroundColor: '#FFFFFF' },
  toggleBtn: { border: 'none', backgroundColor: 'transparent', padding: '6px 14px', fontSize: '12px', fontWeight: 600, color: '#475569', cursor: 'pointer' },
  toggleBtnActive: { backgroundColor: '#00509E', color: '#FFFFFF' },
  toolbar: { display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap', marginBottom: '18px' },
  searchInput: { flex: '1 1 260px', maxWidth: '400px', padding: '8px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '13px', backgroundColor: '#FFFFFF' },
  filterPills: { display: 'flex', gap: '6px', flexWrap: 'wrap' },
  pill: { border: '1px solid #CBD5E1', backgroundColor: '#FFFFFF', color: '#475569', borderRadius: '999px', padding: '5px 12px', fontSize: '12px', fontWeight: 600, cursor: 'pointer' },
  pillActive: { backgroundColor: '#00509E', border: '1px solid #00509E', color: '#FFFFFF' },
  emptyBox: { backgroundColor: '#FFFFFF', border: '1px solid #E2E8F0', borderRadius: '10px', padding: '40px 24px', textAlign: 'center', fontSize: '13px', color: '#64748B' },
  primaryBtn: { backgroundColor: '#00509E', color: '#FFFFFF', border: 'none', borderRadius: '6px', padding: '8px 16px', fontSize: '13px', fontWeight: 600, cursor: 'pointer' },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(270px, 1fr))', gap: '14px' },
  card: { textAlign: 'left', backgroundColor: '#FFFFFF', border: '1px solid #E2E8F0', borderRadius: '10px', padding: '16px 18px', cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: '8px' },
  cardTop: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' },
  liftId: { fontSize: '18px', fontWeight: 800, color: '#0F172A' },
  statusChip: { fontSize: '10px', fontWeight: 700, color: '#475569', backgroundColor: '#F1F5F9', padding: '2px 7px', borderRadius: '999px' },
  sap: { fontSize: '11px', color: '#64748B', fontFamily: 'monospace' },
  quickMeta: { fontSize: '12px', color: '#334155', display: 'flex', flexDirection: 'column', gap: '4px', lineHeight: 1.45 },
  cardFooter: { borderTop: '1px solid #F1F5F9', paddingTop: '8px', marginTop: 'auto' },
  tableWrap: { backgroundColor: '#FFFFFF', border: '1px solid #E2E8F0', borderRadius: '10px', overflowX: 'auto' },
  table: { width: '100%', borderCollapse: 'collapse', fontSize: '12.5px' },
  th: { textAlign: 'left', padding: '10px 12px', backgroundColor: '#F8FAFC', borderBottom: '1px solid #E2E8F0', color: '#475569', fontWeight: 700, whiteSpace: 'nowrap' },
  tr: { cursor: 'pointer', borderBottom: '1px solid #F1F5F9' },
  td: { padding: '10px 12px', color: '#0F172A', whiteSpace: 'nowrap' },
};
