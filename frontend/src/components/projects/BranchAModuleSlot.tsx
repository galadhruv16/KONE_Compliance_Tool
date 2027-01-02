import React from 'react';
import type {
  ProjectOrderFormSummary,
  UnifiedProjectWorkspace,
} from '../../types/project.js';

export interface BranchAModuleSlotProps {
  projectId: string;
  project: UnifiedProjectWorkspace;
  orderFormSummary: ProjectOrderFormSummary;
  elevatorCount: number;
  onOrderFormUpdated: () => void;
  onOpenDashboard?: () => void;
  onOpenGad?: () => void;
}

/**
 * Frozen Branch A (`TDS <-> KTOC Order Form`) Integration Slot (`DEC-021`, `DEC-027`).
 * Replace this component's body when merging the standalone Branch A project per
 * Docs/BRANCH_A_MERGE_CONTRACT.md. Never import frozen Branch A code here.
 */
export const BranchAModuleSlot: React.FC<BranchAModuleSlotProps> = ({
  projectId,
  project,
  orderFormSummary,
  elevatorCount,
  onOpenDashboard,
  onOpenGad,
}) => {
  return (
    <main style={styles.container}>
      <div style={styles.wrap}>
        <div style={styles.card}>
          <div style={styles.badgeRow}>
            <span style={styles.pendingBadge}>Integration Slot • Pending Merge</span>
            <span style={styles.contractBadge}>schemaVersion: 1</span>
          </div>

          <h1 style={styles.title}>Compare TDS &amp; KTOC Order Form</h1>
          <p style={styles.subtitle}>
            Branch A is currently frozen while developed separately. This project workspace
            already reserves the isolated drop-in slot so the standalone module can plug in
            cleanly with zero rewrites to GAD comparisons or the Project Dashboard.
          </p>

          <div style={styles.infoGrid}>
            <div style={styles.infoTile}>
              <div style={styles.infoLabel}>Project</div>
              <div style={styles.infoValue}>{project.projectName}</div>
              <div style={styles.infoHint}>ID: {projectId}</div>
            </div>
            <div style={styles.infoTile}>
              <div style={styles.infoLabel}>Detected Elevators</div>
              <div style={styles.infoValue}>{elevatorCount}</div>
              <div style={styles.infoHint}>Auto-unioned from GAD &amp; Order Form</div>
            </div>
            <div style={styles.infoTile}>
              <div style={styles.infoLabel}>Order Form Specs</div>
              <div style={styles.infoValue}>
                {orderFormSummary.status === 'READY'
                  ? `${orderFormSummary.elevatorCount} elevator(s) ready`
                  : 'Pending Merge'}
              </div>
              <div style={styles.infoHint}>
                {orderFormSummary.sourceDocumentName ?? 'Awaiting order-form-specs.json'}
              </div>
            </div>
          </div>

          <div style={styles.contractBox}>
            <h2 style={styles.contractTitle}>Reserved Merge Contract</h2>
            <ul style={styles.contractList}>
              <li>
                <strong>API Mount:</strong> <code>/api/v1/projects/{projectId}/ktoc-tds/*</code>
              </li>
              <li>
                <strong>Private Storage:</strong> <code>projects/{projectId}/ktoc_tds/</code>
              </li>
              <li>
                <strong>Specs Feed:</strong> <code>projects/{projectId}/order-form-specs.json</code>
                {' '}(populates <strong>Tab 2: Supply-Line Order Form (KTOC)</strong> on every elevator&apos;s Specs page)
              </li>
            </ul>
          </div>

          <div style={styles.actions}>
            {onOpenGad && (
              <button type="button" style={styles.primaryBtn} onClick={onOpenGad}>
                Open Compare GADs →
              </button>
            )}
            {onOpenDashboard && (
              <button type="button" style={styles.secondaryBtn} onClick={onOpenDashboard}>
                Back to Dashboard
              </button>
            )}
          </div>
        </div>
      </div>
    </main>
  );
};

const styles: Record<string, React.CSSProperties> = {
  container: {
    flex: 1,
    padding: '32px 28px',
    backgroundColor: '#F8FAFC',
  },
  wrap: {
    maxWidth: '920px',
    margin: '0 auto',
  },
  card: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #E2E8F0',
    borderRadius: '12px',
    padding: '32px',
    boxShadow: '0 1px 3px rgba(15, 23, 42, 0.05)',
  },
  badgeRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    marginBottom: '14px',
  },
  pendingBadge: {
    fontSize: '11px',
    fontWeight: 700,
    color: '#92400E',
    backgroundColor: '#FEF3C7',
    border: '1px solid #FDE68A',
    padding: '4px 10px',
    borderRadius: '999px',
  },
  contractBadge: {
    fontSize: '11px',
    fontWeight: 600,
    color: '#475569',
    backgroundColor: '#F1F5F9',
    border: '1px solid #CBD5E1',
    padding: '4px 10px',
    borderRadius: '999px',
    fontFamily: 'monospace',
  },
  title: {
    fontSize: '24px',
    fontWeight: 700,
    color: '#0F172A',
    margin: '0 0 10px',
  },
  subtitle: {
    fontSize: '14px',
    lineHeight: 1.6,
    color: '#475569',
    margin: '0 0 24px',
  },
  infoGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
    gap: '14px',
    marginBottom: '24px',
  },
  infoTile: {
    backgroundColor: '#F8FAFC',
    border: '1px solid #E2E8F0',
    borderRadius: '8px',
    padding: '14px 16px',
  },
  infoLabel: {
    fontSize: '11px',
    fontWeight: 700,
    color: '#64748B',
    textTransform: 'uppercase',
    letterSpacing: '0.04em',
    marginBottom: '4px',
  },
  infoValue: {
    fontSize: '16px',
    fontWeight: 700,
    color: '#0F172A',
  },
  infoHint: {
    fontSize: '12px',
    color: '#64748B',
    marginTop: '3px',
  },
  contractBox: {
    backgroundColor: '#F1F5F9',
    border: '1px solid #CBD5E1',
    borderRadius: '8px',
    padding: '16px 20px',
    marginBottom: '24px',
  },
  contractTitle: {
    fontSize: '13px',
    fontWeight: 700,
    color: '#0F172A',
    margin: '0 0 10px',
  },
  contractList: {
    margin: 0,
    paddingLeft: '18px',
    fontSize: '13px',
    color: '#334155',
    lineHeight: 1.8,
  },
  actions: {
    display: 'flex',
    alignItems: 'center',
    gap: '12px',
    flexWrap: 'wrap',
  },
  primaryBtn: {
    backgroundColor: '#00509E',
    color: '#FFFFFF',
    border: 'none',
    borderRadius: '7px',
    padding: '10px 18px',
    fontSize: '13px',
    fontWeight: 600,
    cursor: 'pointer',
  },
  secondaryBtn: {
    backgroundColor: '#FFFFFF',
    color: '#334155',
    border: '1px solid #CBD5E1',
    borderRadius: '7px',
    padding: '10px 18px',
    fontSize: '13px',
    fontWeight: 600,
    cursor: 'pointer',
  },
};
