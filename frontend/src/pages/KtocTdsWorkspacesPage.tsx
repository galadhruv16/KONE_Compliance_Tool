import React, { useEffect, useRef, useState } from 'react';
import { AppHeader } from '../components/common/AppHeader.js';
import {
  createComplianceProject,
  deleteComplianceProject,
  listComplianceProjects,
} from '../services/complianceApi.js';
import type {
  ComplianceAssessmentStatus,
  ComplianceProjectWorkspace,
  ComplianceWorkspaceStage,
} from '../types/ktocTds.js';
import { formatDate } from '../utils/formatters.js';

interface KtocTdsWorkspacesPageProps {
  onSwitchMode: () => void;
  onOpenProject: (projectId: string) => void;
}

const STAGE_BADGE_MAP: Record<ComplianceWorkspaceStage, string> = {
  CREATED: 'Created',
  FILES_UPLOADED: 'Files Ready',
  COMPARED: 'Results Ready',
};

const ASSESSMENT_BADGE_MAP: Record<
  ComplianceAssessmentStatus,
  { label: string; color: string; bg: string; border: string }
> = {
  PENDING: {
    label: 'Not Compared',
    color: '#475569',
    bg: '#F1F5F9',
    border: '#E2E8F0',
  },
  COMPLIANT: {
    label: 'Fully Compliant',
    color: '#059669',
    bg: '#ECFDF5',
    border: '#D1FAE5',
  },
  REVIEW_REQUIRED: {
    label: 'Compliant with Notes',
    color: '#D97706',
    bg: '#FEF3C7',
    border: '#FDE68A',
  },
  DISCREPANCIES_DETECTED: {
    label: 'Discrepancies Detected',
    color: '#DC2626',
    bg: '#FEE2E2',
    border: '#FECACA',
  },
};

export const KtocTdsWorkspacesPage: React.FC<KtocTdsWorkspacesPageProps> = ({
  onSwitchMode,
  onOpenProject,
}) => {
  const [projects, setProjects] = useState<ComplianceProjectWorkspace[]>([]);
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
      const items = await listComplianceProjects();
      if (!mountedRef.current) return;
      setProjects(items);
    } catch (err) {
      if (!mountedRef.current) return;
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to load KTOC–TDS project workspaces.'
      );
    } finally {
      if (mountedRef.current) setIsLoading(false);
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
      const created = await createComplianceProject({
        projectName: trimmedName,
        towerOrScope: towerOrScope.trim(),
        referenceNo: referenceNo.trim(),
      });
      if (!mountedRef.current) return;
      setProjectName('');
      setTowerOrScope('');
      setReferenceNo('');
      setIsCreating(false);
      onOpenProject(created.projectId);
    } catch (err) {
      if (!mountedRef.current) return;
      setFormError(err instanceof Error ? err.message : 'Could not create project workspace.');
    } finally {
      if (mountedRef.current) setIsSubmitting(false);
    }
  };

  const handleConfirmDelete = async (projectId: string) => {
    setDeletingId(projectId);
    setErrorMessage(null);
    try {
      await deleteComplianceProject(projectId);
      if (!mountedRef.current) return;
      setProjects((prev) => prev.filter((item) => item.projectId !== projectId));
      setConfirmDeleteId(null);
    } catch (err) {
      if (!mountedRef.current) return;
      setErrorMessage(err instanceof Error ? err.message : 'Could not delete project workspace.');
    } finally {
      if (mountedRef.current) setDeletingId(null);
    }
  };

  return (
    <div style={styles.container}>
      <AppHeader
        title="KTOC ↔ TDS Project Workspaces"
        subtitle="Compare Customer Technical Data Sheets & KONE KTOC Order Forms"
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
                Create a workspace for each tender or order to upload Excel TDS and KTOC PDF files and keep compliance results saved.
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
                <h2 style={styles.createTitle}>Create New KTOC–TDS Project</h2>
                <p style={styles.createDesc}>
                  Starts an isolated workspace where you can upload a Customer TDS (.xlsx/.xls) and KTOC Order PDF (.pdf) and save the report.
                </p>
              </div>

              <div style={styles.formGrid}>
                <div style={styles.fieldGroup}>
                  <label htmlFor="ktoc-project-name" style={styles.label}>
                    Project Name *
                  </label>
                  <input
                    id="ktoc-project-name"
                    type="text"
                    value={projectName}
                    onChange={(e) => setProjectName(e.target.value)}
                    placeholder="e.g., Sample Tender Demo"
                    style={styles.input}
                    autoFocus
                  />
                </div>

                <div style={styles.fieldGroup}>
                  <label htmlFor="ktoc-project-scope" style={styles.label}>
                    Tower / Lift Group (Optional)
                  </label>
                  <input
                    id="ktoc-project-scope"
                    type="text"
                    value={towerOrScope}
                    onChange={(e) => setTowerOrScope(e.target.value)}
                    placeholder="e.g., PL-FL-01, PL-02, SHL-01"
                    style={styles.input}
                  />
                </div>

                <div style={styles.fieldGroup}>
                  <label htmlFor="ktoc-project-ref" style={styles.label}>
                    Order / Reference No. (Optional)
                  </label>
                  <input
                    id="ktoc-project-ref"
                    type="text"
                    value={referenceNo}
                    onChange={(e) => setReferenceNo(e.target.value)}
                    placeholder="e.g., 6900946 / T-0008789768"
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
              <h2 style={styles.emptyTitle}>No KTOC–TDS projects yet</h2>
              <p style={styles.emptyText}>
                Create a project workspace to upload your Customer Excel TDS and KONE KTOC Order Form PDF and save comparison results.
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
                const assessment =
                  ASSESSMENT_BADGE_MAP[project.assessmentStatus] ?? ASSESSMENT_BADGE_MAP.PENDING;
                const stageLabel = STAGE_BADGE_MAP[project.stage] ?? project.stage;
                const isConfirmingDelete = confirmDeleteId === project.projectId;
                const isDeleting = deletingId === project.projectId;

                return (
                  <div key={project.projectId} style={styles.projectCard}>
                    <div style={styles.projectMain}>
                      <div style={styles.projectTitleRow}>
                        <h2 style={styles.projectName}>{project.projectName}</h2>
                        <span style={styles.stageBadge}>{stageLabel}</span>
                        <span
                          style={{
                            ...styles.assessmentBadge,
                            color: assessment.color,
                            backgroundColor: assessment.bg,
                            borderColor: assessment.border,
                          }}
                        >
                          {assessment.label}
                        </span>
                      </div>

                      <div style={styles.projectMetaRow}>
                        {project.towerOrScope && (
                          <span style={styles.metaItem}>Scope: {project.towerOrScope}</span>
                        )}
                        {project.referenceNo && (
                          <span style={styles.metaItem}>Ref: {project.referenceNo}</span>
                        )}
                        {project.summary && (
                          <span style={styles.metaItem}>
                            {project.summary.totalElevators} Elevators • {project.summary.totalMatches} Match /{' '}
                            {project.summary.totalMismatches} Diff / {project.summary.totalReviewRequired} Review
                          </span>
                        )}
                        <span style={styles.metaItem}>
                          Files:{' '}
                          {project.files.tdsFile ? project.files.tdsFile.originalName : 'TDS missing'} /{' '}
                          {project.files.ktocFile ? project.files.ktocFile.originalName : 'KTOC missing'}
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
                        disabled={isDeleting}
                        style={{
                          ...styles.openBtn,
                          opacity: isDeleting ? 0.6 : 1,
                          cursor: isDeleting ? 'not-allowed' : 'pointer',
                        }}
                        onClick={() => onOpenProject(project.projectId)}
                      >
                        <span>{project.stage === 'COMPARED' ? 'View Results' : 'Open Workspace'}</span>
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
  assessmentBadge: {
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
