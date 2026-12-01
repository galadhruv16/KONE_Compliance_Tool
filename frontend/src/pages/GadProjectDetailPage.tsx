import React, { useEffect, useState } from 'react';
import { AppHeader } from '../components/AppHeader.js';
import { GadProjectWorkspace, getGadProject } from '../services/gadApi.js';

interface GadProjectDetailPageProps {
  projectId: string;
  onBackToWorkspaces: () => void;
  onSwitchMode: () => void;
}

const WORKFLOW_STEPS = [
  { id: 1, title: '1. Upload Compiled PDFs', desc: 'Supply-Line VariPDM + Customer-Approved' },
  { id: 2, title: '2. Clean & Skip Admin Pages', desc: 'Fix scan rotation, separate SDS/emails' },
  { id: 3, title: '3. Map Elevators & Sheets', desc: 'Confirm paired sheets & Similar To rules' },
  { id: 4, title: '4. Red-Pen Checklist & MS2', desc: 'Inspect crops and MS2 impacts' },
];

export const GadProjectDetailPage: React.FC<GadProjectDetailPageProps> = ({
  projectId,
  onBackToWorkspaces,
  onSwitchMode,
}) => {
  const [project, setProject] = useState<GadProjectWorkspace | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setIsLoading(true);
      setErrorMessage(null);
      try {
        const fetched = await getGadProject(projectId);
        if (active) setProject(fetched);
      } catch (err) {
        if (active) {
          setErrorMessage(err instanceof Error ? err.message : 'Unable to load project workspace.');
        }
      } finally {
        if (active) setIsLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [projectId]);

  const subtitle = project
    ? [project.towerOrScope, project.referenceNo].filter(Boolean).join(' • ') ||
      'Individual GAD Project Workspace'
    : 'Individual GAD Project Workspace';

  return (
    <div style={styles.container}>
      <AppHeader
        title={project ? project.projectName : 'GAD Project Workspace'}
        subtitle={subtitle}
        onSwitchMode={onSwitchMode}
        rightContent={
          <button type="button" style={styles.backBtn} onClick={onBackToWorkspaces}>
            ← All Projects
          </button>
        }
      />

      <main style={styles.main}>
        <div style={styles.wrap}>
          {isLoading ? (
            <div style={styles.stateCard}>
              <p style={styles.stateText}>Loading project workspace...</p>
            </div>
          ) : errorMessage || !project ? (
            <div style={styles.stateCard}>
              <h2 style={styles.stateTitle}>Workspace Unavailable</h2>
              <p style={styles.stateText}>{errorMessage || 'Project workspace not found.'}</p>
              <button type="button" style={styles.primaryBtn} onClick={onBackToWorkspaces}>
                Back to Project Workspaces
              </button>
            </div>
          ) : (
            <>
              <div style={styles.stepperGrid}>
                {WORKFLOW_STEPS.map((step, idx) => {
                  const isActive = idx === 0;
                  return (
                    <div
                      key={step.id}
                      style={{
                        ...styles.stepCard,
                        borderColor: isActive ? '#0055D4' : '#E2E8F0',
                        backgroundColor: isActive ? '#FFFFFF' : '#F8FAFC',
                      }}
                    >
                      <div
                        style={{
                          ...styles.stepTitle,
                          color: isActive ? '#0055D4' : '#334155',
                        }}
                      >
                        {step.title}
                      </div>
                      <div style={styles.stepDesc}>{step.desc}</div>
                    </div>
                  );
                })}
              </div>

              <div style={styles.uploadSlotsGrid}>
                <div style={styles.slotCard}>
                  <span style={styles.slotBadge}>DOCUMENT 01 • VARI-PDM BASELINE</span>
                  <h2 style={styles.slotTitle}>Supply-Line Compiled GAD PDF</h2>
                  <p style={styles.slotDesc}>
                    Full compiled package exported from VariPDM (G-sheets, A/B layouts, I-sheets, Floor Charts).
                  </p>
                  <div style={styles.slotPlaceholder}>
                    {project.files.slPdf
                      ? `${project.files.slPdf.originalName}`
                      : 'Upload slot ready for Feature GAD-F3'}
                  </div>
                </div>

                <div style={styles.slotCard}>
                  <span style={styles.slotBadge}>DOCUMENT 02 • CUSTOMER RETURN</span>
                  <h2 style={styles.slotTitle}>Customer-Approved Compiled PDF</h2>
                  <p style={styles.slotDesc}>
                    Scanned or digitally annotated customer return containing red-pen changes and notes.
                  </p>
                  <div style={styles.slotPlaceholder}>
                    {project.files.approvedPdf
                      ? `${project.files.approvedPdf.originalName}`
                      : 'Upload slot ready for Feature GAD-F3'}
                  </div>
                </div>
              </div>
            </>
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
    width: '100vw',
    backgroundColor: '#F8FAFC',
  },
  backBtn: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #CBD5E1',
    color: '#0F172A',
    fontSize: '12px',
    fontWeight: 600,
    padding: '7px 14px',
    borderRadius: '6px',
    cursor: 'pointer',
  },
  main: {
    flex: 1,
    padding: '32px 28px',
  },
  wrap: {
    maxWidth: '1040px',
    margin: '0 auto',
  },
  stateCard: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #E2E8F0',
    borderRadius: '12px',
    padding: '40px 28px',
    textAlign: 'center',
  },
  stateTitle: {
    fontSize: '18px',
    fontWeight: 700,
    color: '#0F172A',
    margin: '0 0 8px 0',
  },
  stateText: {
    fontSize: '14px',
    color: '#64748B',
    margin: '0 0 18px 0',
  },
  primaryBtn: {
    backgroundColor: '#0055D4',
    border: 'none',
    color: '#FFFFFF',
    fontSize: '13px',
    fontWeight: 600,
    padding: '9px 18px',
    borderRadius: '6px',
    cursor: 'pointer',
  },
  stepperGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
    gap: '12px',
    marginBottom: '24px',
  },
  stepCard: {
    border: '1px solid',
    borderRadius: '10px',
    padding: '14px 16px',
  },
  stepTitle: {
    fontSize: '13px',
    fontWeight: 700,
    marginBottom: '4px',
  },
  stepDesc: {
    fontSize: '12px',
    color: '#64748B',
  },
  uploadSlotsGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))',
    gap: '20px',
  },
  slotCard: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #E2E8F0',
    borderRadius: '14px',
    padding: '24px',
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
  },
  slotBadge: {
    fontSize: '11px',
    fontWeight: 700,
    color: '#0055D4',
    letterSpacing: '0.05em',
  },
  slotTitle: {
    fontSize: '17px',
    fontWeight: 700,
    color: '#0F172A',
    margin: 0,
  },
  slotDesc: {
    fontSize: '13px',
    color: '#64748B',
    margin: 0,
    lineHeight: '1.5',
  },
  slotPlaceholder: {
    marginTop: '10px',
    border: '2px dashed #CBD5E1',
    borderRadius: '10px',
    padding: '32px 20px',
    textAlign: 'center',
    fontSize: '13px',
    color: '#64748B',
    backgroundColor: '#F8FAFC',
  },
};
