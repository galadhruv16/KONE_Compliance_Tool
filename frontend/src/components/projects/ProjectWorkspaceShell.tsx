import React from 'react';
import { AppHeader } from '../common/AppHeader.js';
import type {
  ProjectNavSection,
  ProjectOrderFormSummary,
  UnifiedProjectWorkspace,
} from '../../types/project.js';

interface ProjectWorkspaceShellProps {
  project: UnifiedProjectWorkspace;
  activeNav: ProjectNavSection;
  elevatorCount: number;
  orderFormSummary?: ProjectOrderFormSummary | null;
  onNavigateSection: (section: ProjectNavSection) => void;
  onBackToProjects: () => void;
  isBusy?: boolean;
  children: React.ReactNode;
}

function originBadgeLabel(origin: UnifiedProjectWorkspace['origin']): string | null {
  if (origin === 'LEGACY_PDF') return 'Adopted PDF';
  if (origin === 'LEGACY_DWG') return 'Adopted DWG';
  return null;
}

function verdictShortLabel(verdict: UnifiedProjectWorkspace['ms2Verdict']): {
  label: string;
  bg: string;
  color: string;
} {
  if (verdict === 'BLOCKED') return { label: 'SL Impact', bg: '#FEE2E2', color: '#991B1B' };
  if (verdict === 'REQUIRES_REVIEW') return { label: 'Review', bg: '#FEF3C7', color: '#92400E' };
  if (verdict === 'CLEAR_WITH_LOCAL_NOTES') return { label: 'Clear', bg: '#DCFCE7', color: '#166534' };
  return { label: 'Pending', bg: '#F1F5F9', color: '#475569' };
}

export const ProjectWorkspaceShell: React.FC<ProjectWorkspaceShellProps> = ({
  project,
  activeNav,
  elevatorCount,
  orderFormSummary,
  onNavigateSection,
  onBackToProjects,
  isBusy = false,
  children,
}) => {
  const originTag = originBadgeLabel(project.origin);
  const verdict = verdictShortLabel(project.ms2Verdict);
  const subtitle = [project.towerOrScope, project.referenceNo]
    .filter(Boolean)
    .join(' • ') || 'Exclusive Project Compliance Workspace';

  const headerRight = (
    <div style={styles.headerBadges}>
      {originTag && <span style={styles.originPill}>{originTag}</span>}
      {project.files.sl && (
        <span style={styles.formatPill}>SL: {project.files.sl.format}</span>
      )}
      {project.files.approved && (
        <span style={styles.formatPill}>App: {project.files.approved.format}</span>
      )}
    </div>
  );

  const navItems: Array<{
    key: ProjectNavSection;
    label: string;
    pill?: string;
    pillStyle?: React.CSSProperties;
  }> = [
    { key: 'dashboard', label: 'Dashboard' },
    {
      key: 'elevators',
      label: 'Elevators & Specs',
      pill: String(elevatorCount),
      pillStyle: elevatorCount > 0 ? styles.countPillActive : styles.countPillMuted,
    },
    {
      key: 'gad',
      label: 'Compare GADs',
      pill: project.stage === 'COMPARED' ? verdict.label : undefined,
      pillStyle:
        project.stage === 'COMPARED'
          ? { ...styles.statusPill, backgroundColor: verdict.bg, color: verdict.color }
          : undefined,
    },
    {
      key: 'ktoc-tds',
      label: 'TDS & KTOC',
      pill: orderFormSummary?.status === 'READY' ? 'Ready' : 'Pending Merge',
      pillStyle:
        orderFormSummary?.status === 'READY'
          ? { ...styles.statusPill, backgroundColor: '#DCFCE7', color: '#166534' }
          : { ...styles.statusPill, backgroundColor: '#FEF3C7', color: '#92400E' },
    },
  ];

  return (
    <div style={styles.shell}>
      <AppHeader
        title={project.projectName}
        subtitle={subtitle}
        onSwitchMode={onBackToProjects}
        switchModeLabel="All Projects"
        switchModeTitle="Back to Projects Home"
        rightContent={headerRight}
        disabled={isBusy}
      />

      <nav aria-label="Project Navigation" style={styles.subNav}>
        <div style={styles.subNavInner}>
          {navItems.map((item) => {
            const active = activeNav === item.key;
            return (
              <button
                key={item.key}
                type="button"
                disabled={isBusy}
                onClick={() => onNavigateSection(item.key)}
                style={{
                  ...styles.navTab,
                  ...(active ? styles.navTabActive : {}),
                  opacity: isBusy ? 0.6 : 1,
                  cursor: isBusy ? 'not-allowed' : 'pointer',
                }}
              >
                <span>{item.label}</span>
                {item.pill && <span style={item.pillStyle}>{item.pill}</span>}
              </button>
            );
          })}
        </div>
      </nav>

      <div style={styles.content}>{children}</div>
    </div>
  );
};

const styles: Record<string, React.CSSProperties> = {
  shell: {
    minHeight: '100vh',
    display: 'flex',
    flexDirection: 'column',
    backgroundColor: '#F8FAFC',
  },
  headerBadges: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
  },
  originPill: {
    fontSize: '11px',
    fontWeight: 700,
    color: '#0369A1',
    backgroundColor: '#E0F2FE',
    border: '1px solid #BAE6FD',
    padding: '3px 8px',
    borderRadius: '999px',
  },
  formatPill: {
    fontSize: '11px',
    fontWeight: 600,
    color: '#334155',
    backgroundColor: '#F1F5F9',
    border: '1px solid #CBD5E1',
    padding: '3px 8px',
    borderRadius: '6px',
  },
  subNav: {
    backgroundColor: '#FFFFFF',
    borderBottom: '1px solid #E2E8F0',
    flexShrink: 0,
  },
  subNavInner: {
    padding: '0 28px',
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    overflowX: 'auto',
  },
  navTab: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '8px',
    borderTop: 'none',
    borderLeft: 'none',
    borderRight: 'none',
    borderBottom: '2.5px solid transparent',
    backgroundColor: 'transparent',
    color: '#475569',
    fontSize: '13px',
    fontWeight: 600,
    padding: '12px 14px',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  },
  navTabActive: {
    color: '#00509E',
    borderBottom: '2.5px solid #00509E',
  },
  countPillActive: {
    fontSize: '11px',
    fontWeight: 700,
    backgroundColor: '#DBEAFE',
    color: '#1E40AF',
    padding: '1px 7px',
    borderRadius: '999px',
  },
  countPillMuted: {
    fontSize: '11px',
    fontWeight: 600,
    backgroundColor: '#F1F5F9',
    color: '#64748B',
    padding: '1px 7px',
    borderRadius: '999px',
  },
  statusPill: {
    fontSize: '10px',
    fontWeight: 700,
    padding: '2px 7px',
    borderRadius: '999px',
    letterSpacing: '0.02em',
  },
  content: {
    flex: 1,
    display: 'flex',
    flexDirection: 'column',
  },
};
