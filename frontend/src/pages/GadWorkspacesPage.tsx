import React, { useEffect, useState } from 'react';
import { AppHeader } from '../components/AppHeader.js';
import {
  GadProjectWorkspace,
  GadProjectStage,
  GadMs2Verdict,
  listGadProjects,
  createGadProject,
  deleteGadProject,
} from '../services/gadApi.js';

interface GadWorkspacesPageProps {
  onSwitchMode: () => void;
  onOpenProject: (projectId: string) => void;
}

const STAGE_LABELS: Record<GadProjectStage, string> = {
  CREATED: 'New Project',
  FILES_UPLOADED: 'PDFs Uploaded',
  TRIAGED: 'Pages Ready',
  DISCOVERED: 'Sheets Discovered',
  MAPPED: 'Mapped',
  EXTRACTED: 'Specs Extracted',
  REDLINES_HUNTED: 'Redlines Hunted',
  COMPARED: 'Compared',
};

const MS2_BADGE_MAP: Record<
  GadMs2Verdict,
  { label: string; color: string; bg: string; border: string }
> = {
  PENDING: {
    label: 'Awaiting Check',
    color: '#475569',
    bg: '#F1F5F9',
    border: '#CBD5E1',
  },
  BLOCKED: {
    label: 'MS2 Blocked',
    color: '#DC2626',
    bg: '#FEF2F2',
    border: '#FECACA',
  },
  CLEAR_WITH_LOCAL_NOTES: {
    label: 'MS2 Clear',
    color: '#059669',
    bg: '#ECFDF5',
    border: '#A7F3D0',
  },
  REQUIRES_REVIEW: {
    label: 'Needs Review',
    color: '#D97706',
    bg: '#FFFBEB',
    border: '#FDE68A',
  },
};

function formatDate(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString(undefined, {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const GadWorkspacesPage: React.FC<GadWorkspacesPageProps> = ({
  onSwitchMode,
  onOpenProject,
}) => {
  const [projects, setProjects] = useState<GadProjectWorkspace[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [isCreating, setIsCreating] = useState(false);
  const [projectName, setProjectName] = useState('');
  const [towerOrScope, setTowerOrScope] = useState('');
  const [referenceNo, setReferenceNo] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const loadProjects = async () => {
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const items = await listGadProjects();
      setProjects(items);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to load project workspaces.');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void loadProjects();
  }, []);

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = projectName.trim();
    if (trimmedName.length < 2) {
      setFormError('Please enter a project name (at least 2 characters).');
      return;
    }

    setIsSubmitting(true);
    setFormError(null);
    try {
      const created = await createGadProject({
        projectName: trimmedName,
        towerOrScope: towerOrScope.trim(),
        referenceNo: referenceNo.trim(),
      });
      setProjectName('');
      setTowerOrScope('');
      setReferenceNo('');
      setIsCreating(false);
      onOpenProject(created.projectId);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Could not create project workspace.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirmDelete = async (projectId: string) => {
    setDeletingId(projectId);
    setErrorMessage(null);
    try {
      await deleteGadProject(projectId);
      setProjects((prev) => prev.filter((item) => item.projectId !== projectId));
      setConfirmDeleteId(null);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not delete project workspace.');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div style={styles.container}>
      <AppHeader
        title="GAD Project Workspaces"
        subtitle="Compare Supply-Line VariPDM & Customer-Approved Drawings"
        onSwitchMode={onSwitchMode}
        rightContent={
          <button
            type="button"
            style={styles.newProjectBtn}
            onClick={() => {
              setIsCreating((prev) => !prev);
              setFormError(null);
            }}
          >
            {isCreating ? 'Close Form' : '+ New Project'}
          </button>
        }
      />

      <main style={styles.main}>
        <div style={styles.wrap}>
          <div style={styles.topRow}>
            <div>
              <h1 style={styles.heading}>Project Workspaces</h1>
              <p style={styles.subheading}>
                Create a separate workspace for each building or order to upload PDFs, map elevators, and check red-pen changes.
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

          {isCreating && (
            <form onSubmit={handleCreateSubmit} style={styles.createCard}>
              <div style={styles.createHeader}>
                <h2 style={styles.createTitle}>Create New GAD Project</h2>
                <p style={styles.createDesc}>
                  Starts a fresh isolated workspace where you can upload your compiled Supply-Line and Customer-Approved PDFs.
                </p>
              </div>

              <div style={styles.formGrid}>
                <div style={styles.fieldGroup}>
                  <label htmlFor="gad-project-name" style={styles.label}>
                    Project Name *
                  </label>
                  <input
                    id="gad-project-name"
                    type="text"
                    value={projectName}
                    onChange={(e) => setProjectName(e.target.value)}
                    placeholder="e.g., Godrej Reserve - Tower 3"
                    style={styles.input}
                    autoFocus
                  />
                </div>

                <div style={styles.fieldGroup}>
                  <label htmlFor="gad-project-scope" style={styles.label}>
                    Tower / Lift Group (Optional)
                  </label>
                  <input
                    id="gad-project-scope"
                    type="text"
                    value={towerOrScope}
                    onChange={(e) => setTowerOrScope(e.target.value)}
                    placeholder="e.g., PE1-PE6, FE01"
                    style={styles.input}
                  />
                </div>

                <div style={styles.fieldGroup}>
                  <label htmlFor="gad-project-ref" style={styles.label}>
                    Order / Reference No. (Optional)
                  </label>
                  <input
                    id="gad-project-ref"
                    type="text"
                    value={referenceNo}
                    onChange={(e) => setReferenceNo(e.target.value)}
                    placeholder="e.g., T-0009440925"
                    style={styles.input}
                  />
                </div>
              </div>

              {formError && <p style={styles.formError}>{formError}</p>}

              <div style={styles.formActions}>
                <button
                  type="button"
                  style={styles.cancelBtn}
                  onClick={() => {
                    setIsCreating(false);
                    setFormError(null);
                  }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  style={{
                    ...styles.createSubmitBtn,
                    opacity: isSubmitting ? 0.7 : 1,
                    cursor: isSubmitting ? 'wait' : 'pointer',
                  }}
                >
                  {isSubmitting ? 'Creating...' : 'Create Workspace'}
                </button>
              </div>
            </form>
          )}

          {isLoading ? (
            <div style={styles.emptyCard}>
              <p style={styles.emptyText}>Loading project workspaces...</p>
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
              <h2 style={styles.emptyTitle}>No GAD projects yet</h2>
              <p style={styles.emptyText}>
                Create a project workspace to upload your Supply-Line VariPDM PDF and Customer-Approved PDF.
              </p>
              {!isCreating && (
                <button
                  type="button"
                  style={styles.createSubmitBtn}
                  onClick={() => setIsCreating(true)}
                >
                  + Create First Project
                </button>
              )}
            </div>
          ) : (
            <div style={styles.projectList}>
              {projects.map((project) => {
                const ms2 = MS2_BADGE_MAP[project.ms2Verdict];
                const isConfirmingDelete = confirmDeleteId === project.projectId;
                const isDeleting = deletingId === project.projectId;

                return (
                  <div key={project.projectId} style={styles.projectCard}>
                    <div style={styles.projectMain}>
                      <div style={styles.projectTitleRow}>
                        <h2 style={styles.projectName}>{project.projectName}</h2>
                        <span style={styles.stageBadge}>{STAGE_LABELS[project.stage]}</span>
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
                          Files: {project.files.slPdf ? 'SL ready' : 'SL missing'} /{' '}
                          {project.files.approvedPdf ? 'Approved ready' : 'Approved missing'}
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
                          style={styles.deleteBtn}
                          onClick={() => setConfirmDeleteId(project.projectId)}
                        >
                          Delete
                        </button>
                      )}

                      <button
                        type="button"
                        style={styles.openBtn}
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
  createCard: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #DBEAFE',
    borderRadius: '12px',
    padding: '24px',
    marginBottom: '24px',
    boxShadow: '0 4px 12px rgba(0, 85, 212, 0.06)',
  },
  createHeader: {
    marginBottom: '18px',
  },
  createTitle: {
    fontSize: '17px',
    fontWeight: 700,
    color: '#0F172A',
    margin: '0 0 4px 0',
  },
  createDesc: {
    fontSize: '13px',
    color: '#64748B',
    margin: 0,
  },
  formGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
    gap: '16px',
    marginBottom: '16px',
  },
  fieldGroup: {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
  },
  label: {
    fontSize: '12px',
    fontWeight: 600,
    color: '#334155',
  },
  input: {
    height: '38px',
    padding: '0 12px',
    borderRadius: '8px',
    border: '1px solid #CBD5E1',
    fontSize: '13px',
    color: '#0F172A',
    backgroundColor: '#FFFFFF',
    outline: 'none',
  },
  formError: {
    fontSize: '12px',
    color: '#DC2626',
    margin: '0 0 12px 0',
  },
  formActions: {
    display: 'flex',
    justifyContent: 'flex-end',
    gap: '10px',
  },
  cancelBtn: {
    backgroundColor: '#F8FAFC',
    border: '1px solid #CBD5E1',
    color: '#334155',
    fontSize: '13px',
    fontWeight: 600,
    padding: '8px 16px',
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
    maxWidth: '480px',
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
    gap: '16px',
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
