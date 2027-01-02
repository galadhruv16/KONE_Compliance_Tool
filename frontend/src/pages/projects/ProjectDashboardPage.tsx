import React from 'react';
import type {
  ProjectDashboardResponse,
  ProjectElevatorSummary,
} from '../../types/project.js';

interface ProjectDashboardPageProps {
  dashboard: ProjectDashboardResponse;
  onOpenGad: () => void;
  onOpenKtocTds: () => void;
  onOpenElevators: () => void;
  onSelectElevator: (elevatorId: string) => void;
}

function ms2Badge(status: ProjectElevatorSummary['ms2Status']): {
  label: string;
  bg: string;
  color: string;
} {
  if (status === 'SUPPLY_LINE_IMPACT') return { label: 'SL Impact', bg: '#FEE2E2', color: '#991B1B' };
  if (status === 'REQUIRES_ENGINEERING_REVIEW') return { label: 'Review Req.', bg: '#FEF3C7', color: '#92400E' };
  if (status === 'LOCAL_CONSTRUCTION_ONLY') return { label: 'Local Only', bg: '#E0F2FE', color: '#0369A1' };
  if (status === 'CLEAR') return { label: 'Clear', bg: '#DCFCE7', color: '#166534' };
  return { label: 'Pending', bg: '#F1F5F9', color: '#64748B' };
}

export const ProjectDashboardPage: React.FC<ProjectDashboardPageProps> = ({
  dashboard,
  onOpenGad,
  onOpenKtocTds,
  onOpenElevators,
  onSelectElevator,
}) => {
  const { isNewEmptyProject, gadStatus, orderFormSummary, elevators } = dashboard;

  if (isNewEmptyProject) {
    return (
      <main style={styles.page}>
        <div style={styles.wrap}>
          <div style={styles.heroHeader}>
            <h1 style={styles.heroTitle}>Choose a workflow to start this project</h1>
            <p style={styles.heroSubtitle}>
              As drawings are analyzed, detected elevators and their Supply-Line specifications
              appear automatically on this Project Dashboard.
            </p>
          </div>

          <div style={styles.starterGrid}>
            <div style={styles.starterCard}>
              <div style={styles.starterTag}>Active • CAD &amp; PDF</div>
              <h2 style={styles.starterTitle}>Compare GADs</h2>
              <p style={styles.starterDesc}>
                Upload Supply-Line and Customer-Approved drawings independently in{' '}
                <strong>DWG / DXF</strong> or <strong>PDF</strong> format (single packet,
                multiple PDFs, folder, or ZIP) to run MS2 compliance checks and detect elevator
                specifications.
              </p>
              <button type="button" style={styles.primaryBtn} onClick={onOpenGad}>
                Start Compare GADs →
              </button>
            </div>

            <div style={{ ...styles.starterCard, ...styles.starterCardMuted }}>
              <div style={styles.pendingTag}>Integration Slot • Pending Merge</div>
              <h2 style={styles.starterTitle}>Compare TDS &amp; KTOC Order Form</h2>
              <p style={styles.starterDesc}>
                Reserved slot for the frozen Branch A module. Once merged, Order Form
                specifications will populate <strong>Tab 2</strong> on every elevator&apos;s Specs
                page automatically.
              </p>
              <button type="button" style={styles.secondaryBtn} onClick={onOpenKtocTds}>
                View Integration Slot →
              </button>
            </div>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main style={styles.page}>
      <div style={styles.wrap}>
        <div style={styles.statusStrip}>
          <div style={styles.stripCard}>
            <div style={styles.stripTop}>
              <span style={styles.stripLabel}>Compare GADs</span>
              <span style={styles.stageChip}>{gadStatus.stage}</span>
            </div>
            <div style={styles.stripFormats}>
              <span>SL: <strong>{gadStatus.slFormat ?? 'None'}</strong></span>
              <span>•</span>
              <span>Approved: <strong>{gadStatus.approvedFormat ?? 'None'}</strong></span>
              {gadStatus.overlaySupported && <span style={styles.overlayBadge}>Vector Overlay</span>}
            </div>
            <div style={styles.stripCounts}>
              <span style={{ color: '#991B1B' }}>SL Impact: <strong>{gadStatus.findingCounts.supplyLineImpact}</strong></span>
              <span style={{ color: '#92400E' }}>Review: <strong>{gadStatus.findingCounts.requiresReview}</strong></span>
              <span style={{ color: '#0369A1' }}>Local: <strong>{gadStatus.findingCounts.localConstructionOnly}</strong></span>
            </div>
            <button type="button" style={styles.primaryBtnSm} onClick={onOpenGad}>
              Open Compare GADs →
            </button>
          </div>

          <div style={styles.stripCard}>
            <div style={styles.stripTop}>
              <span style={styles.stripLabel}>TDS &amp; KTOC Order Form</span>
              <span style={orderFormSummary.status === 'READY' ? styles.readyChip : styles.pendingTag}>
                {orderFormSummary.status === 'READY' ? 'Ready' : 'Pending Merge'}
              </span>
            </div>
            <div style={styles.stripFormats}>
              {orderFormSummary.status === 'READY'
                ? `${orderFormSummary.elevatorCount} elevator(s) from ${orderFormSummary.sourceDocumentName ?? 'Order Form'}`
                : 'Frozen Branch A integration slot — awaiting merge'}
            </div>
            <button type="button" style={styles.secondaryBtnSm} onClick={onOpenKtocTds}>
              {orderFormSummary.status === 'READY' ? 'View Order Form →' : 'View Integration Slot →'}
            </button>
          </div>
        </div>

        <div style={styles.sectionHeader}>
          <div>
            <h2 style={styles.sectionTitle}>Detected Elevators ({elevators.length})</h2>
            <p style={styles.sectionSub}>
              Click any elevator to inspect its latest detected Supply-Line drawing specifications
              and Order Form view.
            </p>
          </div>
          {elevators.length > 0 && (
            <button type="button" style={styles.linkBtn} onClick={onOpenElevators}>
              View Full Directory →
            </button>
          )}
        </div>

        {elevators.length === 0 ? (
          <div style={styles.emptyElev}>
            No elevators detected yet. Upload drawings and run discovery in{' '}
            <button type="button" style={styles.inlineLink} onClick={onOpenGad}>
              Compare GADs
            </button>{' '}
            to populate this fleet dashboard.
          </div>
        ) : (
          <div style={styles.elevGrid}>
            {elevators.map((elev) => {
              const badge = ms2Badge(elev.ms2Status);
              return (
                <button
                  key={elev.elevatorId}
                  type="button"
                  onClick={() => onSelectElevator(elev.elevatorId)}
                  style={styles.elevCard}
                >
                  <div style={styles.elevTop}>
                    <div>
                      <div style={styles.elevId}>{elev.elevatorId}</div>
                      {elev.sapNumbers.length > 0 && (
                        <div style={styles.sapText}>SAP: {elev.sapNumbers[0]}</div>
                      )}
                    </div>
                    <span style={{ ...styles.ms2Pill, backgroundColor: badge.bg, color: badge.color }}>
                      {badge.label}
                    </span>
                  </div>

                  {elev.inheritedFrom && (
                    <div style={styles.inheritTag}>Similar to {elev.inheritedFrom}</div>
                  )}

                  <div style={styles.specRows}>
                    <div style={styles.specItem}>
                      <span style={styles.specKey}>Product</span>
                      <span style={styles.specVal}>{elev.quickSpecs.productType ?? '—'}</span>
                    </div>
                    <div style={styles.specItem}>
                      <span style={styles.specKey}>Load / Speed</span>
                      <span style={styles.specVal}>
                        {[elev.quickSpecs.ratedLoad, elev.quickSpecs.ratedSpeed].filter(Boolean).join(' • ') || '—'}
                      </span>
                    </div>
                    <div style={styles.specItem}>
                      <span style={styles.specKey}>Stops / Travel</span>
                      <span style={styles.specVal}>
                        {[elev.quickSpecs.floorsStops, elev.quickSpecs.travel].filter(Boolean).join(' • ') || '—'}
                      </span>
                    </div>
                    <div style={styles.specItem}>
                      <span style={styles.specKey}>Shaft (WW×WD)</span>
                      <span style={styles.specVal}>{elev.quickSpecs.shaftSize ?? '—'}</span>
                    </div>
                  </div>

                  <div style={styles.elevFooter}>
                    <span style={elev.hasSlDrawingSpecs ? styles.slReadyPill : styles.pendingSmallPill}>
                      {elev.hasSlDrawingSpecs
                        ? `SL Specs Ready${elev.sourceFormat ? ` (${elev.sourceFormat})` : ''}`
                        : elev.specStatus === 'DISCOVERED_ONLY'
                          ? 'Pending Extraction'
                          : 'Declared Only'}
                    </span>
                    {elev.hasOrderFormSpecs && (
                      <span style={styles.ofReadyPill}>Order Form</span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </main>
  );
};

const styles: Record<string, React.CSSProperties> = {
  page: { flex: 1, padding: '26px 28px', backgroundColor: '#F8FAFC' },
  wrap: { maxWidth: '1280px', margin: '0 auto' },
  heroHeader: { marginBottom: '24px' },
  heroTitle: { fontSize: '24px', fontWeight: 800, color: '#0F172A', margin: '0 0 6px' },
  heroSubtitle: { fontSize: '14px', color: '#475569', margin: 0 },
  starterGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '20px' },
  starterCard: {
    backgroundColor: '#FFFFFF',
    border: '1.5px solid #BFDBFE',
    borderRadius: '12px',
    padding: '28px',
    display: 'flex',
    flexDirection: 'column',
    gap: '12px',
    boxShadow: '0 1px 4px rgba(0, 80, 158, 0.06)',
  },
  starterCardMuted: { border: '1.5px solid #E2E8F0', boxShadow: '0 1px 3px rgba(15, 23, 42, 0.04)' },
  starterTag: { alignSelf: 'flex-start', fontSize: '11px', fontWeight: 700, color: '#1E40AF', backgroundColor: '#DBEAFE', padding: '3px 10px', borderRadius: '999px' },
  pendingTag: { alignSelf: 'flex-start', fontSize: '11px', fontWeight: 700, color: '#92400E', backgroundColor: '#FEF3C7', padding: '3px 10px', borderRadius: '999px' },
  readyChip: { fontSize: '11px', fontWeight: 700, color: '#166534', backgroundColor: '#DCFCE7', padding: '3px 10px', borderRadius: '999px' },
  starterTitle: { fontSize: '20px', fontWeight: 700, color: '#0F172A', margin: 0 },
  starterDesc: { fontSize: '13.5px', lineHeight: 1.6, color: '#475569', margin: '0 0 6px', flex: 1 },
  primaryBtn: { alignSelf: 'flex-start', backgroundColor: '#00509E', color: '#FFFFFF', border: 'none', borderRadius: '7px', padding: '10px 18px', fontSize: '13px', fontWeight: 600, cursor: 'pointer' },
  secondaryBtn: { alignSelf: 'flex-start', backgroundColor: '#FFFFFF', color: '#334155', border: '1px solid #CBD5E1', borderRadius: '7px', padding: '10px 18px', fontSize: '13px', fontWeight: 600, cursor: 'pointer' },
  statusStrip: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '16px', marginBottom: '26px' },
  stripCard: { backgroundColor: '#FFFFFF', border: '1px solid #E2E8F0', borderRadius: '10px', padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: '10px' },
  stripTop: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' },
  stripLabel: { fontSize: '14px', fontWeight: 700, color: '#0F172A' },
  stageChip: { fontSize: '11px', fontWeight: 700, color: '#1E40AF', backgroundColor: '#EFF6FF', padding: '2px 8px', borderRadius: '999px' },
  stripFormats: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12.5px', color: '#475569', flexWrap: 'wrap' },
  overlayBadge: { fontSize: '10px', fontWeight: 700, color: '#0369A1', backgroundColor: '#E0F2FE', padding: '2px 7px', borderRadius: '5px' },
  stripCounts: { display: 'flex', gap: '14px', fontSize: '12px', flexWrap: 'wrap' },
  primaryBtnSm: { alignSelf: 'flex-start', backgroundColor: '#00509E', color: '#FFFFFF', border: 'none', borderRadius: '6px', padding: '7px 14px', fontSize: '12px', fontWeight: 600, cursor: 'pointer', marginTop: 'auto' },
  secondaryBtnSm: { alignSelf: 'flex-start', backgroundColor: '#FFFFFF', color: '#334155', border: '1px solid #CBD5E1', borderRadius: '6px', padding: '7px 14px', fontSize: '12px', fontWeight: 600, cursor: 'pointer', marginTop: 'auto' },
  sectionHeader: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', marginBottom: '14px', gap: '12px' },
  sectionTitle: { fontSize: '18px', fontWeight: 700, color: '#0F172A', margin: '0 0 2px' },
  sectionSub: { fontSize: '12.5px', color: '#64748B', margin: 0 },
  linkBtn: { background: 'none', border: 'none', color: '#00509E', fontSize: '12.5px', fontWeight: 600, cursor: 'pointer', padding: 0 },
  inlineLink: { background: 'none', border: 'none', color: '#00509E', fontWeight: 600, cursor: 'pointer', padding: 0, textDecoration: 'underline' },
  emptyElev: { backgroundColor: '#FFFFFF', border: '1px dashed #CBD5E1', borderRadius: '10px', padding: '32px', textAlign: 'center', fontSize: '13px', color: '#64748B' },
  elevGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(265px, 1fr))', gap: '14px' },
  elevCard: {
    textAlign: 'left',
    backgroundColor: '#FFFFFF',
    border: '1px solid #E2E8F0',
    borderRadius: '10px',
    padding: '16px 18px',
    cursor: 'pointer',
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
  },
  elevTop: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' },
  elevId: { fontSize: '17px', fontWeight: 800, color: '#0F172A' },
  sapText: { fontSize: '11px', color: '#64748B', fontFamily: 'monospace' },
  ms2Pill: { fontSize: '10px', fontWeight: 700, padding: '2px 8px', borderRadius: '999px', whiteSpace: 'nowrap' },
  inheritTag: { fontSize: '11px', fontWeight: 600, color: '#6B21A8', backgroundColor: '#F3E8FF', padding: '2px 8px', borderRadius: '5px', alignSelf: 'flex-start' },
  specRows: { display: 'flex', flexDirection: 'column', gap: '5px' },
  specItem: { display: 'flex', justifyContent: 'space-between', gap: '8px', fontSize: '12px' },
  specKey: { color: '#64748B' },
  specVal: { color: '#0F172A', fontWeight: 600, textAlign: 'right' },
  elevFooter: { display: 'flex', gap: '6px', flexWrap: 'wrap', borderTop: '1px solid #F1F5F9', paddingTop: '9px', marginTop: 'auto' },
  slReadyPill: { fontSize: '10.5px', fontWeight: 700, color: '#166534', backgroundColor: '#DCFCE7', padding: '2px 7px', borderRadius: '5px' },
  pendingSmallPill: { fontSize: '10.5px', fontWeight: 600, color: '#64748B', backgroundColor: '#F1F5F9', padding: '2px 7px', borderRadius: '5px' },
  ofReadyPill: { fontSize: '10.5px', fontWeight: 700, color: '#1E40AF', backgroundColor: '#DBEAFE', padding: '2px 7px', borderRadius: '5px' },
};
