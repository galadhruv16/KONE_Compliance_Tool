import React, { useEffect, useRef, useState } from 'react';
import { AppHeader } from '../components/common/AppHeader.js';
import { ProcessingModal, ProgressStep } from '../components/common/ProcessingModal.js';
import {
  getComplianceProject,
  runComplianceProjectComparison,
  transformApiReportToUi,
} from '../services/complianceApi.js';
import type {
  ComplianceProjectWorkspace,
  ComplianceSummary,
  ElevatorReportData,
} from '../types/ktocTds.js';
import { LandingPage } from './LandingPage.js';
import { ResultsDashboard } from './ResultsDashboard.js';

interface KtocTdsProjectDetailPageProps {
  projectId: string;
  onBackToWorkspaces: () => void;
  onSwitchMode: () => void;
}

export const KtocTdsProjectDetailPage: React.FC<KtocTdsProjectDetailPageProps> = ({
  projectId,
  onBackToWorkspaces,
  onSwitchMode,
}) => {
  const [project, setProject] = useState<ComplianceProjectWorkspace | null>(null);
  const [reportData, setReportData] = useState<{
    summary: ComplianceSummary;
    elevators: ElevatorReportData[];
  } | null>(null);
  const [viewState, setViewState] = useState<'UPLOAD' | 'RESULTS'>('UPLOAD');
  const [isLoading, setIsLoading] = useState(true);
  const [pageError, setPageError] = useState<string | null>(null);

  const [isProcessing, setIsProcessing] = useState(false);
  const [processingStepIndex, setProcessingStepIndex] = useState(0);
  const [tdsName, setTdsName] = useState('');
  const [ktocName, setKtocName] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);

  const stepIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const compareAbortRef = useRef<AbortController | null>(null);

  const clearPendingCompare = () => {
    if (stepIntervalRef.current !== null) {
      clearInterval(stepIntervalRef.current);
      stepIntervalRef.current = null;
    }
    if (compareAbortRef.current) {
      compareAbortRef.current.abort();
      compareAbortRef.current = null;
    }
  };

  useEffect(() => {
    let active = true;
    clearPendingCompare();
    setIsLoading(true);
    setPageError(null);
    setActionError(null);
    setIsProcessing(false);

    (async () => {
      try {
        const data = await getComplianceProject(projectId);
        if (!active) return;
        setProject(data.project);
        if (data.report) {
          setReportData(transformApiReportToUi(data.report));
          setViewState('RESULTS');
        } else {
          setReportData(null);
          setViewState('UPLOAD');
        }
      } catch (err) {
        if (!active) return;
        setPageError(
          err instanceof Error ? err.message : 'Unable to load KTOC–TDS project workspace.'
        );
      } finally {
        if (active) setIsLoading(false);
      }
    })();

    return () => {
      active = false;
      clearPendingCompare();
    };
  }, [projectId]);

  const steps: ProgressStep[] = [
    {
      label: 'Reading Customer TDS (Excel)',
      detail: 'Extracting elevator requirements and parameters',
      status: processingStepIndex > 0 ? 'COMPLETED' : processingStepIndex === 0 ? 'ACTIVE' : 'PENDING',
    },
    {
      label: 'Reading KTOC Order Form (PDF)',
      detail: 'Extracting supply line specifications and dimensions',
      status: processingStepIndex > 1 ? 'COMPLETED' : processingStepIndex === 1 ? 'ACTIVE' : 'PENDING',
    },
    {
      label: 'Matching Elevators & Units',
      detail: 'Aligning customer elevator tags with KONE order positions',
      status: processingStepIndex > 2 ? 'COMPLETED' : processingStepIndex === 2 ? 'ACTIVE' : 'PENDING',
    },
    {
      label: 'Comparing Specifications',
      detail: 'Checking capacities, dimensions, and engineering tolerances',
      status:
        processingStepIndex > 3
          ? 'COMPLETED'
          : processingStepIndex === 3
            ? isProcessing
              ? 'ACTIVE'
              : 'COMPLETED'
            : 'PENDING',
    },
  ];

  const handleStartComparison = async (tdsFile: File | null, ktocFile: File | null) => {
    clearPendingCompare();
    setTdsName(tdsFile?.name || project?.files.tdsFile?.originalName || 'Customer TDS');
    setKtocName(ktocFile?.name || project?.files.ktocFile?.originalName || 'KTOC PDF');
    setIsProcessing(true);
    setProcessingStepIndex(0);
    setActionError(null);

    const controller = new AbortController();
    compareAbortRef.current = controller;

    stepIntervalRef.current = setInterval(() => {
      setProcessingStepIndex((prev) => Math.min(prev + 1, 3));
    }, 600);

    try {
      const result = await runComplianceProjectComparison(
        projectId,
        {
          tdsFile: tdsFile ?? undefined,
          ktocFile: ktocFile ?? undefined,
        },
        controller.signal
      );

      if (stepIntervalRef.current !== null) {
        clearInterval(stepIntervalRef.current);
        stepIntervalRef.current = null;
      }
      setProcessingStepIndex(3);
      if (controller.signal.aborted) return;

      setProject(result.project);
      setReportData(transformApiReportToUi(result.report));
      setIsProcessing(false);
      setViewState('RESULTS');
    } catch (err) {
      if (stepIntervalRef.current !== null) {
        clearInterval(stepIntervalRef.current);
        stepIntervalRef.current = null;
      }
      if (controller.signal.aborted) return;
      setIsProcessing(false);
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      if (compareAbortRef.current === controller) {
        compareAbortRef.current = null;
      }
    }
  };

  if (isLoading) {
    return (
      <div style={styles.container}>
        <AppHeader
          title="KTOC ↔ TDS Comparison"
          subtitle="Loading Project Workspace..."
          onSwitchMode={onSwitchMode}
          rightContent={
            <button type="button" onClick={onBackToWorkspaces} style={styles.backBtn}>
              ← All KTOC–TDS Projects
            </button>
          }
        />
        <main style={styles.main}>
          <div style={styles.stateCard}>
            <h2 style={styles.stateTitle}>Loading workspace...</h2>
            <p style={styles.stateText}>Fetching saved files and compliance comparison results.</p>
          </div>
        </main>
      </div>
    );
  }

  if (pageError || !project) {
    return (
      <div style={styles.container}>
        <AppHeader
          title="KTOC ↔ TDS Comparison"
          subtitle="Workspace Error"
          onSwitchMode={onSwitchMode}
          rightContent={
            <button type="button" onClick={onBackToWorkspaces} style={styles.backBtn}>
              ← All KTOC–TDS Projects
            </button>
          }
        />
        <main style={styles.main}>
          <div style={styles.stateCard}>
            <h2 style={styles.stateTitle}>Unable to open workspace</h2>
            <p style={styles.stateText}>{pageError || 'Workspace not found.'}</p>
            <button type="button" onClick={onBackToWorkspaces} style={styles.primaryBtn}>
              Back to Project Workspaces
            </button>
          </div>
        </main>
      </div>
    );
  }

  const projectSubtitle =
    [project.towerOrScope, project.referenceNo].filter(Boolean).join(' • ') ||
    'Saved KTOC ↔ TDS Workspace';

  return (
    <div>
      {actionError && (
        <div role="alert" style={errorToastStyles.container}>
          <span style={errorToastStyles.message}>Comparison failed: {actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            style={errorToastStyles.dismissBtn}
            aria-label="Dismiss error"
          >
            ✕
          </button>
        </div>
      )}

      {viewState === 'RESULTS' && reportData ? (
        <ResultsDashboard
          key={project.projectId}
          summary={reportData.summary}
          elevators={reportData.elevators}
          projectName={project.projectName}
          projectSubtitle={projectSubtitle}
          onBackToWorkspaces={onBackToWorkspaces}
          recheckLabel="Update Documents"
          onNewComparison={() => setViewState('UPLOAD')}
          onSwitchMode={onSwitchMode}
        />
      ) : (
        <LandingPage
          projectName={project.projectName}
          projectSubtitle={projectSubtitle}
          existingFiles={project.files}
          hasSavedResults={Boolean(reportData)}
          onBackToWorkspaces={onBackToWorkspaces}
          onViewSavedResults={reportData ? () => setViewState('RESULTS') : undefined}
          onStartComparison={handleStartComparison}
          onSwitchMode={onSwitchMode}
        />
      )}

      <ProcessingModal
        isOpen={isProcessing}
        steps={steps}
        currentStepIndex={processingStepIndex}
        tdsName={tdsName}
        ktocName={ktocName}
      />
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
  main: {
    flex: 1,
    padding: '32px 28px',
    display: 'flex',
    justifyContent: 'center',
    alignItems: 'flex-start',
  },
  stateCard: {
    width: '100%',
    maxWidth: '560px',
    backgroundColor: '#FFFFFF',
    border: '1px solid #E2E8F0',
    borderRadius: '14px',
    padding: '36px 28px',
    textAlign: 'center',
    boxShadow: '0 2px 8px rgba(15, 23, 42, 0.03)',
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
    margin: '0 0 20px 0',
  },
  backBtn: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #CBD5E1',
    color: '#334155',
    fontSize: '12px',
    fontWeight: 600,
    padding: '7px 14px',
    borderRadius: '6px',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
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
};

const errorToastStyles: Record<string, React.CSSProperties> = {
  container: {
    position: 'fixed',
    bottom: '16px',
    right: '16px',
    zIndex: 1000,
    maxWidth: '448px',
    borderRadius: '8px',
    border: '1px solid #FCA5A5',
    backgroundColor: '#FEF2F2',
    padding: '12px 16px',
    fontSize: '14px',
    color: '#991B1B',
    boxShadow: '0 10px 15px -3px rgba(0, 0, 0, 0.1), 0 4px 6px -2px rgba(0, 0, 0, 0.05)',
    display: 'flex',
    alignItems: 'flex-start',
    gap: '12px',
  },
  message: {
    flex: 1,
    lineHeight: '1.4',
  },
  dismissBtn: {
    background: 'transparent',
    border: 'none',
    padding: 0,
    fontWeight: 600,
    color: '#B91C1C',
    cursor: 'pointer',
    fontSize: '14px',
    lineHeight: '1.4',
  },
};
