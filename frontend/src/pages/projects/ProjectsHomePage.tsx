import React, { useEffect, useMemo, useState } from 'react';
import { AppHeader } from '../../components/common/AppHeader.js';
import { DiagnosticsModal } from '../../components/common/DiagnosticsModal.js';
import { deleteProject, listProjects } from '../../services/projectApi.js';
import type { ProjectListSummary, ProjectOrigin } from '../../types/project.js';

interface ProjectsHomePageProps {
  onNewProject: () => void;
  onOpenProject: (projectId: string) => void;
  onOpenLegacyPdfHub: () => void;
  onOpenLegacyDwgHub: () => void;
}

function originMeta(origin: ProjectOrigin): { label: string; bg: string; color: string; border: string } {
  if (origin === 'UNIFIED') {
    return { label: 'Unified', bg: '#DBEAFE', color: '#1E40AF', border: '#BFDBFE' };
  }
  if (origin === 'LEGACY_DWG') {
    return { label: 'Adopted DWG', bg: '#E0F2FE', color: '#0369A1', border: '#BAE6FD' };
  }
  return { label: 'Adopted PDF', bg: '#F3E8FF', color: '#6B21A8', border: '#E9D5FF' };
}

function verdictMeta(verdict: ProjectListSummary['ms2Verdict']): {
  label: string;
  bg: string;
  color: string;
} {
  if (verdict === 'BLOCKED') return { label: 'SL Impact', bg: '#FEE2E2', color: '#991B1B' };
  if (verdict === 'REQUIRES_REVIEW') return { label: 'Review Required', bg: '#FEF3C7', color: '#92400E' };
  if (verdict === 'CLEAR_WITH_LOCAL_NOTES') return { label: 'MS2 Clear', bg: '#DCFCE7', color: '#166534' };
  return { label: 'In Progress', bg: '#F1F5F9', color: '#475569' };
}

export const ProjectsHomePage: React.FC<ProjectsHomePageProps> = ({
  onNewProject,
  onOpenProject,
  onOpenLegacyPdfHub,
  onOpenLegacyDwgHub,
}) => {
  const [projects, setProjects] = useState<ProjectListSummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [originFilter, setOriginFilter] = useState<'ALL' | ProjectOrigin>('ALL');
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const load = async () => {
    setIsLoading(true);
    setError(null);
    try {
      const list = await listProjects();
      setProjects(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load projects.');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return projects.filter((p) => {
      if (originFilter !== 'ALL' && p.origin !== originFilter) return false;
      if (!q) return true;
      return (
        p.projectName.toLowerCase().includes(q) ||
        p.towerOrScope.toLowerCase().includes(q) ||
        p.referenceNo.toLowerCase().includes(q) ||
        p.elevatorPreview.some((e) => e.toLowerCase().includes(q))
      );
    });
  }, [projects, search, originFilter]);

  const handleDelete = async (e: React.MouseEvent, proj: ProjectListSummary) => {
    e.stopPropagation();
    if (proj.origin !== 'UNIFIED') return;
    if (!window.confirm(`Delete project "${proj.projectName}"? This cannot be undone.`)) return;
    setDeletingId(proj.projectId);
    try {
      await deleteProject(proj.projectId);
      setProjects((prev) => prev.filter((p) => p.projectId !== proj.projectId));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete project.');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div style={styles.page}>
      <AppHeader
        title="KONE Engineering Compliance Workspace"
        subtitle="Project-Centric GAD Comparison & Elevator Specifications"
        rightContent={
          <div style={styles.headerActions}>
            <button
              type="button"
              style={styles.diagBtn}
              onClick={() => setShowDiagnostics(true)}
            >
              Diagnostics
            </button>
            <button type="button" style={styles.newBtn} onClick={onNewProject}>
              + New Project
            </button>
          </div>
        }
      />

      <main style={styles.main}>
        <div style={styles.wrap}>
          <div style={styles.topRow}>
            <div>
              <h1 style={styles.heading}>Projects</h1>
              <p style={styles.subheading}>
                Open a project to inspect its detected elevators, specifications, and GAD
                comparison workspace.
              </p>
            </div>
            <div style={styles.countBadge}>{projects.length} total</div>
          </div>

          <div style={styles.toolbar}>
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search projects, tower, ref no., or lift ID (e.g. FL1)..."
              style={styles.searchInput}
            />
            <div style={styles.filterPills}>
              {(
                [
                  ['ALL', 'All'],
                  ['UNIFIED', 'Unified'],
                  ['LEGACY_DWG', 'Adopted DWG'],
                  ['LEGACY_PDF', 'Adopted PDF'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setOriginFilter(key)}
                  style={{
                    ...styles.filterPill,
                    ...(originFilter === key ? styles.filterPillActive : {}),
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {error && (
            <div style={styles.errorBanner} role="alert">
              {error}
            </div>
          )}

          {isLoading ? (
            <div style={styles.emptyCard}>
              <div style={styles.emptyTitle}>Loading projects...</div>
            </div>
          ) : filtered.length === 0 ? (
            <div style={styles.emptyCard}>
              <h2 style={styles.emptyTitle}>
                {projects.length === 0 ? 'No projects yet' : 'No matching projects'}
              </h2>
              <p style={styles.emptyText}>
                {projects.length === 0
                  ? 'Create your first project workspace to run hybrid CAD/PDF GAD comparisons and browse detected elevator specifications.'
                  : 'Try clearing your search or switching origin filters.'}
              </p>
              {projects.length === 0 && (
                <button type="button" style={styles.newBtn} onClick={onNewProject}>
                  + Create First Project
                </button>
              )}
            </div>
          ) : (
            <div style={styles.grid}>
              {filtered.map((proj) => {
                const origin = originMeta(proj.origin);
                const verdict = verdictMeta(proj.ms2Verdict);
                const extraElevs = Math.max(0, proj.elevatorCount - proj.elevatorPreview.length);
                return (
                  <article
                    key={proj.projectId}
                    onClick={(e) => {
                      if ((e.target as HTMLElement).closest('button')) return;
                      onOpenProject(proj.projectId);
                    }}
                    style={styles.card}
                  >
                    <div style={styles.cardTop}>
                      <div style={styles.pillRow}>
                        <span
                          style={{
                            ...styles.originPill,
                            backgroundColor: origin.bg,
                            color: origin.color,
                            border: `1px solid ${origin.border}`,
                          }}
                        >
                          {origin.label}
                        </span>
                        <span
                          style={{
                            ...styles.verdictPill,
                            backgroundColor: verdict.bg,
                            color: verdict.color,
                          }}
                        >
                          {verdict.label}
                        </span>
                      </div>
                      {proj.origin === 'UNIFIED' && (
                        <button
                          type="button"
                          disabled={deletingId === proj.projectId}
                          onClick={(e) => void handleDelete(e, proj)}
                          title="Delete unified project"
                          style={styles.deleteBtn}
                        >
                          {deletingId === proj.projectId ? '...' : 'Delete'}
                        </button>
                      )}
                    </div>

                    <h2 style={styles.cardTitle}>
                      <button
                        type="button"
                        onClick={() => onOpenProject(proj.projectId)}
                        style={{
                          background: 'none',
                          border: 'none',
                          padding: 0,
                          font: 'inherit',
                          color: 'inherit',
                          cursor: 'pointer',
                          textAlign: 'left',
                          width: '100%',
                        }}
                      >
                        {proj.projectName}
                      </button>
                    </h2>
                    <div style={styles.cardMeta}>
                      {[proj.towerOrScope, proj.referenceNo].filter(Boolean).join(' • ') ||
                        'No tower/reference specified'}
                    </div>

                    <div style={styles.formatRow}>
                      <span style={styles.formatTag}>
                        SL: {proj.slFormat ?? '—'}
                      </span>
                      <span style={styles.formatTag}>
                        Approved: {proj.approvedFormat ?? '—'}
                      </span>
                      {proj.hasOrderFormSpecs && (
                        <span style={styles.ofTag}>Order Form Ready</span>
                      )}
                    </div>

                    <div style={styles.elevRow}>
                      {proj.elevatorCount === 0 ? (
                        <span style={styles.elevMuted}>No elevators detected yet</span>
                      ) : (
                        <>
                          {proj.elevatorPreview.map((eid) => (
                            <span key={eid} style={styles.elevChip}>
                              {eid}
                            </span>
                          ))}
                          {extraElevs > 0 && (
                            <span style={styles.elevMore}>+{extraElevs} more</span>
                          )}
                        </>
                      )}
                    </div>

                    <div style={styles.cardFooter}>
                      <span style={styles.stageText}>Stage: {proj.stage}</span>
                      <span style={styles.dateText}>
                        {new Date(proj.updatedAt).toLocaleDateString()}
                      </span>
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          <div style={styles.legacyFooter}>
            <span>Standalone legacy workflows:</span>
            <button type="button" style={styles.linkBtn} onClick={onOpenLegacyPdfHub}>
              PDF GADs (/gads)
            </button>
            <span>•</span>
            <button type="button" style={styles.linkBtn} onClick={onOpenLegacyDwgHub}>
              DWG GADs (/dwg-gads)
            </button>
          </div>
        </div>
      </main>

      <DiagnosticsModal open={showDiagnostics} onClose={() => setShowDiagnostics(false)} />
    </div>
  );
};

const styles: Record<string, React.CSSProperties> = {
  page: { minHeight: '100vh', display: 'flex', flexDirection: 'column', backgroundColor: '#F8FAFC' },
  headerActions: { display: 'flex', alignItems: 'center', gap: '10px' },
  diagBtn: {
    backgroundColor: '#F8FAFC',
    border: '1px solid #CBD5E1',
    color: '#334155',
    borderRadius: '6px',
    padding: '7px 14px',
    fontSize: '12px',
    fontWeight: 600,
    cursor: 'pointer',
  },
  newBtn: {
    backgroundColor: '#00509E',
    border: 'none',
    color: '#FFFFFF',
    borderRadius: '6px',
    padding: '8px 16px',
    fontSize: '13px',
    fontWeight: 600,
    cursor: 'pointer',
  },
  main: { flex: 1, padding: '28px' },
  wrap: { maxWidth: '1280px', margin: '0 auto' },
  topRow: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', marginBottom: '20px', gap: '16px' },
  heading: { fontSize: '26px', fontWeight: 800, color: '#0F172A', margin: '0 0 4px' },
  subheading: { fontSize: '14px', color: '#475569', margin: 0 },
  countBadge: { fontSize: '12px', fontWeight: 700, color: '#475569', backgroundColor: '#E2E8F0', padding: '5px 12px', borderRadius: '999px' },
  toolbar: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap', marginBottom: '20px' },
  searchInput: {
    flex: '1 1 280px',
    maxWidth: '460px',
    padding: '9px 14px',
    borderRadius: '7px',
    border: '1px solid #CBD5E1',
    backgroundColor: '#FFFFFF',
    fontSize: '13px',
    color: '#0F172A',
  },
  filterPills: { display: 'flex', gap: '6px', flexWrap: 'wrap' },
  filterPill: {
    border: '1px solid #CBD5E1',
    backgroundColor: '#FFFFFF',
    color: '#475569',
    borderRadius: '999px',
    padding: '6px 12px',
    fontSize: '12px',
    fontWeight: 600,
    cursor: 'pointer',
  },
  filterPillActive: {
    backgroundColor: '#00509E',
    border: '1px solid #00509E',
    color: '#FFFFFF',
  },
  errorBanner: {
    backgroundColor: '#FEF2F2',
    border: '1px solid #FECACA',
    color: '#991B1B',
    borderRadius: '8px',
    padding: '12px 16px',
    fontSize: '13px',
    marginBottom: '18px',
  },
  grid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(330px, 1fr))',
    gap: '16px',
  },
  card: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #E2E8F0',
    borderRadius: '10px',
    padding: '18px 20px',
    cursor: 'pointer',
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
    boxShadow: '0 1px 2px rgba(15, 23, 42, 0.04)',
  },
  cardTop: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' },
  pillRow: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' },
  originPill: { fontSize: '10px', fontWeight: 700, padding: '2px 8px', borderRadius: '999px' },
  verdictPill: { fontSize: '10px', fontWeight: 700, padding: '2px 8px', borderRadius: '999px' },
  deleteBtn: {
    border: '1px solid #FECACA',
    backgroundColor: '#FEF2F2',
    color: '#B91C1C',
    fontSize: '11px',
    fontWeight: 600,
    padding: '3px 8px',
    borderRadius: '5px',
    cursor: 'pointer',
  },
  cardTitle: { fontSize: '17px', fontWeight: 700, color: '#0F172A', margin: 0 },
  cardMeta: { fontSize: '12px', color: '#64748B' },
  formatRow: { display: 'flex', gap: '6px', flexWrap: 'wrap' },
  formatTag: { fontSize: '11px', fontWeight: 600, color: '#334155', backgroundColor: '#F1F5F9', padding: '3px 8px', borderRadius: '5px' },
  ofTag: { fontSize: '11px', fontWeight: 600, color: '#166534', backgroundColor: '#DCFCE7', padding: '3px 8px', borderRadius: '5px' },
  elevRow: { display: 'flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap', minHeight: '24px' },
  elevChip: { fontSize: '11px', fontWeight: 700, color: '#1E40AF', backgroundColor: '#EFF6FF', border: '1px solid #BFDBFE', padding: '2px 7px', borderRadius: '5px' },
  elevMore: { fontSize: '11px', fontWeight: 600, color: '#64748B' },
  elevMuted: { fontSize: '12px', color: '#94A3B8', fontStyle: 'italic' },
  cardFooter: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderTop: '1px solid #F1F5F9', paddingTop: '10px', marginTop: 'auto' },
  stageText: { fontSize: '11px', fontWeight: 600, color: '#64748B' },
  dateText: { fontSize: '11px', color: '#94A3B8' },
  emptyCard: { backgroundColor: '#FFFFFF', border: '1px solid #E2E8F0', borderRadius: '10px', padding: '48px 24px', textAlign: 'center' },
  emptyTitle: { fontSize: '18px', fontWeight: 700, color: '#0F172A', margin: '0 0 8px' },
  emptyText: { fontSize: '13px', color: '#64748B', margin: '0 0 18px' },
  legacyFooter: { display: 'flex', alignItems: 'center', gap: '10px', marginTop: '28px', paddingTop: '16px', borderTop: '1px solid #E2E8F0', fontSize: '12px', color: '#64748B', flexWrap: 'wrap' },
  linkBtn: { background: 'none', border: 'none', color: '#00509E', fontSize: '12px', fontWeight: 600, cursor: 'pointer', padding: 0, textDecoration: 'underline' },
};
