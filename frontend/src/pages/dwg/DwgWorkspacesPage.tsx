import React, { useEffect, useRef, useState } from 'react';
import { AppHeader } from '../../components/common/AppHeader.js';
import { DWG_STAGE_LABELS, MS2_BADGE_MAP } from '../../constants/gadLabels.js';
import { deleteDwgProject, listDwgProjects } from '../../services/dwgApi.js';
import type { DwgProjectWorkspace, DwgSlotMetadata } from '../../types/dwg.js';
import { formatDate } from '../../utils/formatters.js';

interface DwgWorkspacesPageProps {
  onSwitchMode: () => void;
  onNewProject: () => void;
  onOpenProject: (projectId: string) => void;
}

function describeSlotSheets(metadata: DwgSlotMetadata | null): string {
  if (!metadata) return 'Not uploaded';
  const activeCount = metadata.sheets.reduce(
    (count, sheet) =>
      count + (!sheet.effectiveSkipped && sheet.healthStatus !== 'CONVERSION_FAILED' ? 1 : 0),
    0
  );
  return `${activeCount} active / ${metadata.sheets.length} sheets`;
}

export const DwgWorkspacesPage: React.FC<DwgWorkspacesPageProps> = ({
  onSwitchMode,
  onNewProject,
  onOpenProject,
}) => {
  const [projects, setProjects] = useState<DwgProjectWorkspace[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadProjects = async () => {
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const items = await listDwgProjects();
      if (!mountedRef.current) return;
      setProjects(items);
    } catch (err) {
      if (!mountedRef.current) return;
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to load DWG project workspaces.'
      );
    } finally {
      if (mountedRef.current) setIsLoading(false);
    }
  };

  useEffect(() => {
    void loadProjects();
  }, []);

  const handleConfirmDelete = async (projectId: string) => {
    setDeletingId(projectId);
    setErrorMessage(null);
    try {
      await deleteDwgProject(projectId);
      if (!mountedRef.current) return;
      setProjects((prev) => prev.filter((item) => item.projectId !== projectId));
      setConfirmDeleteId(null);
    } catch (err) {
      if (!mountedRef.current) return;
      setErrorMessage(
        err instanceof Error ? err.message : 'Could not delete DWG project workspace.'
      );
    } finally {
      if (mountedRef.current) setDeletingId(null);
    }
  };

  return (
    <div style={styles.container}>
      <AppHeader
        title="DWG CAD GAD Workspaces"
        subtitle="Compare Supply-Line & Customer-Approved AutoCAD Drawings (DWG / DXF)"
        onSwitchMode={onSwitchMode}
        rightContent={
          <button type="button" style={styles.newProjectBtn} onClick={onNewProject}>
            + New DWG Project
          </button>
        }
      />

      <main style={styles.main}>
        <div style={styles.wrap}>
          <div style={styles.topRow}>
            <div>
              <h1 style={styles.heading}>DWG / DXF Project Workspaces</h1>
              <p style={styles.subheading}>
                Create a separate workspace for each building or order to upload ZIP archives,
                folders, or .dwg/.dxf drawings, triage sheet health, map elevators, and verify
                CAD G-Sheet changes locally.
              </p>
            </div>
          </div>

          {errorMessage && (
            <div style={styles.errorBanner}>
              <span>{errorMessage}</span>
              <button type="button" style={styles.retryBtn} onClick={() => void loadProjects()}>
                Retry
              </button>
            </div>
          )}

          {isLoading ? (
            <div style={styles.emptyCard}>
              <p style={styles.emptyText}>Loading DWG project workspaces...</p>
            </div>
          ) : projects.length === 0 ? (
            <div style={styles.emptyCard}>
              <div style={styles.emptyIcon}>
                <svg
                  width="30"
                  height="30"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="#0055D4"
                  strokeWidth="1.8"
                >
                  <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                </svg>
              </div>
              <h2 style={styles.emptyTitle}>No DWG CAD projects yet</h2>
              <p style={styles.emptyText}>
                Create a project workspace to upload your Supply-Line and Customer-Approved
                AutoCAD (.dwg / .dxf) drawing packages as a ZIP archive, folder, or multiple files.
              </p>
              <button type="button" style={styles.createSubmitBtn} onClick={onNewProject}>
                + Create First DWG Project
              </button>
            </div>
          ) : (
            <div style={styles.projectList}>
              {projects.map((project) => {
                const ms2 = MS2_BADGE_MAP[project.ms2Verdict] ?? MS2_BADGE_MAP.PENDING;
                const stageLabel = DWG_STAGE_LABELS[project.stage] ?? project.stage;
                const isConfirmingDelete = confirmDeleteId === project.projectId;
                const isDeleting = deletingId === project.projectId;

                return (
                  <div key={project.projectId} style={styles.projectCard}>
                    <div style={styles.projectMain}>
                      <div style={styles.projectTitleRow}>
                        <h2 style={styles.projectName}>{project.projectName}</h2>
                        <span style={styles.cadBadge}>DWG / DXF</span>
                        <span style={styles.stageBadge}>{stageLabel}</span>
                        <span
                          style={{
                            ...styles.ms2Badge,
                            color: ms2.color,
                            backgroundColor: ms2.bg,
                            borderColor: ms2.border,
                          }}
                        >
                          {ms2.label}
                        </span>
                      </div>

                      <div style={styles.projectMetaRow}>
                        {project.towerOrScope && (
                          <span style={styles.metaItem}>Scope: {project.towerOrScope}</span>
                        )}
                        {project.referenceNo && (
                          <span style={styles.metaItem}>Ref: {project.referenceNo}</span>
                        )}
                        <span style={styles.metaItem}>
                          Supply-Line CAD: {describeSlotSheets(project.files.slDwg)}
                        </span>
                        <span style={styles.metaItem}>
                          Customer-Approved CAD: {describeSlotSheets(project.files.approvedDwg)}
                        </span>
                        <span style={styles.metaItem}>Updated {formatDate(project.updatedAt)}</span>
                      </div>
                    </div>

                    <div style={styles.projectActions}>
                      {isConfirmingDelete ? (
                        <div style={styles.deleteConfirmGroup}>
                          <button
                            type="button"
                            disabled={isDeleting}
                            style={styles.confirmDeleteBtn}
                            onClick={() => void handleConfirmDelete(project.projectId)}
                          >
                            {isDeleting ? 'Deleting...' : 'Confirm Delete'}
                          </button>
                          <button
                            type="button"
                            disabled={isDeleting}
                            style={styles.cancelSmallBtn}
                            onClick={() => setConfirmDeleteId(null)}
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={isDeleting}
                          style={{
                            ...styles.deleteBtn,
                            opacity: isDeleting ? 0.6 : 1,
                            cursor: isDeleting ? 'not-allowed' : 'pointer',
                          }}
                          onClick={() => setConfirmDeleteId(project.projectId)}
                        >
                          Delete
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={isDeleting}
                        style={{
                          ...styles.openBtn,
                          opacity: isDeleting ? 0.6 : 1,
                          cursor: isDeleting ? 'not-allowed' : 'pointer',
                        }}
                        onClick={() => onOpenProject(project.projectId)}
                      >
                        <span>Open Workspace</span>
                        <svg
                          width="15"
                          height="15"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.2"
                        >
                          <line x1="5" y1="12" x2="19" y2="12" />
                          <polyline points="12 5 19 12 12 19" />
                        </svg>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </main>
    </div>
  );
};

const styles: Record<string, React.CSSProperties> = {
  container: {
    display: 'flex',
    flexDirection: 'column',
    minHeight: '100vh',
    width: '100%',
    backgroundColor: '#F8FAFC',
  },
  newProjectBtn: {
    backgroundColor: '#0055D4',
    color: '#FFFFFF',
    border: 'none',
    fontSize: '13px',
    fontWeight: 600,
    padding: '8px 16px',
    borderRadius: '6px',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  },
  main: {
    flex: 1,
    padding: '32px 28px',
  },
  wrap: {
    maxWidth: '980px',
    margin: '0 auto',
  },
  topRow: {
    marginBottom: '22px',
  },
  heading: {
    fontSize: '22px',
    fontWeight: 700,
    color: '#0F172A',
    margin: '0 0 6px 0',
  },
  subheading: {
    fontSize: '14px',
    color: '#64748B',
    margin: 0,
    lineHeight: '1.5',
  },
  errorBanner: {
    backgroundColor: '#FEF2F2',
    border: '1px solid #FECACA',
    color: '#B91C1C',
    padding: '12px 16px',
    borderRadius: '8px',
    fontSize: '13px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '12px',
    marginBottom: '18px',
  },
  retryBtn: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #FCA5A5',
    color: '#B91C1C',
    fontSize: '12px',
    fontWeight: 600,
    padding: '4px 12px',
    borderRadius: '6px',
    cursor: 'pointer',
  },
  createSubmitBtn: {
    backgroundColor: '#0055D4',
    border: 'none',
    color: '#FFFFFF',
    fontSize: '13px',
    fontWeight: 600,
    padding: '9px 18px',
    borderRadius: '6px',
    cursor: 'pointer',
  },
  emptyCard: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #E2E8F0',
    borderRadius: '14px',
    padding: '44px 32px',
    textAlign: 'center',
    boxShadow: '0 2px 8px rgba(15, 23, 42, 0.03)',
  },
  emptyIcon: {
    width: '56px',
    height: '56px',
    borderRadius: '14px',
    backgroundColor: '#EFF6FF',
    border: '1px solid #DBEAFE',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: '16px',
  },
  emptyTitle: {
    fontSize: '18px',
    fontWeight: 700,
    color: '#0F172A',
    margin: '0 0 8px 0',
  },
  emptyText: {
    fontSize: '14px',
    color: '#64748B',
    margin: '0 auto 20px auto',
    maxWidth: '500px',
    lineHeight: '1.5',
  },
  projectList: {
    display: 'flex',
    flexDirection: 'column',
    gap: '12px',
  },
  projectCard: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #E2E8F0',
    borderRadius: '12px',
    padding: '18px 22px',
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '16px',
    boxShadow: '0 1px 4px rgba(15, 23, 42, 0.03)',
  },
  projectMain: {
    flex: 1,
    minWidth: '280px',
  },
  projectTitleRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '10px',
    marginBottom: '8px',
  },
  projectName: {
    fontSize: '16px',
    fontWeight: 700,
    color: '#0F172A',
    margin: 0,
  },
  cadBadge: {
    fontSize: '11px',
    fontWeight: 700,
    color: '#1E3A8A',
    backgroundColor: '#EFF6FF',
    border: '1px solid #BFDBFE',
    padding: '2px 9px',
    borderRadius: '10px',
    letterSpacing: '0.03em',
  },
  stageBadge: {
    fontSize: '11px',
    fontWeight: 600,
    color: '#0055D4',
    backgroundColor: '#EFF6FF',
    border: '1px solid #DBEAFE',
    padding: '2px 9px',
    borderRadius: '10px',
  },
  ms2Badge: {
    fontSize: '11px',
    fontWeight: 600,
    border: '1px solid',
    padding: '2px 9px',
    borderRadius: '10px',
  },
  projectMetaRow: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '8px 16px',
    fontSize: '12px',
    color: '#64748B',
  },
  metaItem: {
    whiteSpace: 'nowrap',
  },
  projectActions: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
  },
  deleteBtn: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #E2E8F0',
    color: '#DC2626',
    fontSize: '12px',
    fontWeight: 600,
    padding: '8px 14px',
    borderRadius: '6px',
    cursor: 'pointer',
  },
  deleteConfirmGroup: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
  },
  confirmDeleteBtn: {
    backgroundColor: '#DC2626',
    border: 'none',
    color: '#FFFFFF',
    fontSize: '12px',
    fontWeight: 600,
    padding: '8px 12px',
    borderRadius: '6px',
    cursor: 'pointer',
  },
  cancelSmallBtn: {
    backgroundColor: '#F1F5F9',
    border: '1px solid #CBD5E1',
    color: '#334155',
    fontSize: '12px',
    fontWeight: 600,
    padding: '7px 10px',
    borderRadius: '6px',
    cursor: 'pointer',
  },
  openBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    backgroundColor: '#0055D4',
    border: 'none',
    color: '#FFFFFF',
    fontSize: '13px',
    fontWeight: 600,
    padding: '8px 16px',
    borderRadius: '6px',
    cursor: 'pointer',
  },
};
