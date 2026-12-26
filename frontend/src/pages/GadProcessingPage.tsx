import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  GadLiveProgressPanel,
  GadProgressPhaseItem,
} from '../components/gads/wizard/GadLiveProgressPanel.js';
import { GadWizardLayout } from '../components/gads/wizard/GadWizardLayout.js';
import { useGadLiveProgress } from '../hooks/useGadLiveProgress.js';
import type { GadProjectStep, GadProjectWorkspace } from '../types/gad.js';

// Module-level StrictMode guard so dev double-mount never triggers duplicate POST /analyze runs
const activeAnalyzeRequests = new Set<string>();

interface GadProcessingPageProps {
  project: GadProjectWorkspace;
  hasLockedMapping: boolean;
  hasResults: boolean;
  rerunRequested: boolean;
  isAnalyzing: boolean;
  analyzeError: string | null;
  onRunAnalyze: () => Promise<unknown>;
  onNavigateStep: (step: GadProjectStep, opts?: { replace?: boolean }) => void;
  onBackToWorkspaces: () => void;
  onSwitchMode: () => void;
}

export const GadProcessingPage: React.FC<GadProcessingPageProps> = ({
  project,
  hasLockedMapping,
  hasResults,
  rerunRequested,
  isAnalyzing,
  analyzeError,
  onRunAnalyze,
  onNavigateStep,
  onBackToWorkspaces,
  onSwitchMode,
}) => {
  const autoTriggeredRef = useRef(false);
  const sawAnalyzingRef = useRef(isAnalyzing);
  const mountedRef = useRef(true);
  const redirectTimerRef = useRef<number | null>(null);
  const onNavigateStepRef = useRef(onNavigateStep);
  const [runAttemptedNoResult, setRunAttemptedNoResult] = useState(false);
  const { progress, elapsedSeconds } = useGadLiveProgress(
    project.projectId,
    isAnalyzing,
    ['EXTRACT_AND_COMPARE']
  );

  useEffect(() => {
    onNavigateStepRef.current = onNavigateStep;
  }, [onNavigateStep]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (redirectTimerRef.current !== null) {
        window.clearTimeout(redirectTimerRef.current);
        redirectTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    autoTriggeredRef.current = false;
    sawAnalyzingRef.current = isAnalyzing;
  }, [project.projectId, rerunRequested]);

  const scheduleResultsRedirect = () => {
    if (redirectTimerRef.current !== null) return;
    redirectTimerRef.current = window.setTimeout(() => {
      redirectTimerRef.current = null;
      if (mountedRef.current) {
        onNavigateStepRef.current('results', { replace: true });
      }
    }, 550);
  };

  useEffect(() => {
    if (isAnalyzing) {
      sawAnalyzingRef.current = true;
      return;
    }
    if (sawAnalyzingRef.current && !isAnalyzing && hasResults && !analyzeError) {
      sawAnalyzingRef.current = false;
      scheduleResultsRedirect();
    }
  }, [isAnalyzing, hasResults, analyzeError, project.projectId]);

  const shouldAutoStart =
    hasLockedMapping && (rerunRequested || !hasResults || project.stage === 'MAPPED' || project.stage === 'EXTRACTED' || project.stage === 'REDLINES_HUNTED');

  const triggerOnce = async () => {
    const key = project.projectId;
    if (activeAnalyzeRequests.has(key)) return;
    activeAnalyzeRequests.add(key);
    try {
      setRunAttemptedNoResult(false);
      const res = await onRunAnalyze();
      if (res && mountedRef.current) {
        sawAnalyzingRef.current = false;
        scheduleResultsRedirect();
      } else if (!res && mountedRef.current) {
        setRunAttemptedNoResult(true);
      }
    } finally {
      activeAnalyzeRequests.delete(key);
    }
  };

  useEffect(() => {
    if (!shouldAutoStart || autoTriggeredRef.current || analyzeError) return;
    autoTriggeredRef.current = true;
    void triggerOnce();
  }, [project.projectId, rerunRequested, shouldAutoStart, analyzeError]);

  const phases = useMemo<GadProgressPhaseItem[]>(() => {
    const pct = progress?.status === 'COMPLETED' ? 100 : (progress?.percent ?? 0);
    const phase = progress?.phase ?? '';
    return [
      {
        label: 'Supply-Line CAD Spec & Dimension Extraction',
        done: pct >= 45 || phase === 'EXTRACT_APPROVED_PAGE' || phase === 'COMPARE_FLEET' || phase === 'BUILD_SUMMARY' || phase === 'DONE',
        active: pct < 45 && (phase === 'EXTRACT_SL_PAGE' || phase === 'STARTING' || isAnalyzing),
      },
      {
        label: 'Customer-Approved CAD Spec & Dimension Extraction',
        done: pct >= 85 || phase === 'COMPARE_FLEET' || phase === 'BUILD_SUMMARY' || phase === 'DONE',
        active: (pct >= 45 && pct < 85) || phase === 'EXTRACT_APPROVED_PAGE',
      },
      {
        label: 'Floor-Chart & Fleet Comparison',
        done: pct >= 95 || phase === 'BUILD_SUMMARY' || phase === 'DONE',
        active: (pct >= 85 && pct < 95) || phase === 'COMPARE_FLEET',
      },
      {
        label: 'MS2 Gate Verdict & Action Summary',
        done: pct >= 100 || phase === 'DONE',
        active: (pct >= 95 && pct < 100) || phase === 'BUILD_SUMMARY',
      },
    ];
  }, [progress, isAnalyzing]);

  return (
    <GadWizardLayout
      project={project}
      activeStep="processing"
      hasLockedMapping={hasLockedMapping}
      hasResults={hasResults}
      isBusy={isAnalyzing}
      onNavigateStep={onNavigateStep}
      onBackToWorkspaces={onBackToWorkspaces}
      onSwitchMode={onSwitchMode}
    >
      <div style={styles.centerWrap}>
        {!hasLockedMapping ? (
          <div style={styles.card}>
            <h2 style={styles.title}>Mapping Gate Must Be Locked First</h2>
            <p style={styles.text}>
              Confirm and lock your Supply-Line ↔ Customer-Approved sheet pairs before running extraction and MS2 comparison.
            </p>
            <button
              type="button"
              style={styles.primaryBtn}
              onClick={() => onNavigateStep('mapping')}
            >
              ← Go to Sheet Mapping
            </button>
          </div>
        ) : analyzeError ? (
          <div style={styles.errorCard}>
            <h2 style={styles.errorTitle}>Analysis Failed</h2>
            <p style={styles.errorText}>{analyzeError}</p>
            <div style={styles.btnRow}>
              <button
                type="button"
                style={styles.secondaryBtn}
                onClick={() => onNavigateStep('mapping')}
              >
                ← Back to Mapping
              </button>
              <button
                type="button"
                style={styles.primaryBtn}
                onClick={() => {
                  autoTriggeredRef.current = true;
                  void triggerOnce();
                }}
              >
                Retry Analysis
              </button>
            </div>
          </div>
        ) : !isAnalyzing && hasResults && (!rerunRequested || runAttemptedNoResult) ? (
          <div style={styles.card}>
            <h2 style={styles.title}>Analysis Already Complete</h2>
            <p style={styles.text}>
              Your MS2 comparison results and per-elevator Action Summary are saved and ready to review.
            </p>
            <div style={styles.btnRow}>
              <button
                type="button"
                disabled={isAnalyzing}
                style={{
                  ...styles.secondaryBtn,
                  opacity: isAnalyzing ? 0.6 : 1,
                  cursor: isAnalyzing ? 'not-allowed' : 'pointer',
                }}
                onClick={() => void triggerOnce()}
              >
                Re-Run Analysis
              </button>
              <button
                type="button"
                style={styles.primaryBtn}
                onClick={() => onNavigateStep('results')}
              >
                View MS2 Results →
              </button>
            </div>
          </div>
        ) : (
          <GadLiveProgressPanel
            title="Analyzing Drawings & Computing MS2 Verdict"
            subtitle="Extracting specs, structural dimensions, and floor charts offline on local CPU."
            progress={progress}
            elapsedSeconds={elapsedSeconds}
            phases={phases}
            fallbackPercent={5}
            fallbackMessage="Preparing Supply-Line & Customer-Approved CAD sheets..."
          />
        )}
      </div>
    </GadWizardLayout>
  );
};

const styles: Record<string, React.CSSProperties> = {
  centerWrap: {
    maxWidth: '760px',
    margin: '16px auto 0 auto',
  },
  card: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #E2E8F0',
    borderRadius: '14px',
    padding: '36px 28px',
    textAlign: 'center',
  },
  title: {
    margin: '0 0 8px 0',
    fontSize: '19px',
    fontWeight: 700,
    color: '#0F172A',
  },
  text: {
    margin: '0 auto 20px auto',
    maxWidth: '480px',
    fontSize: '13.5px',
    color: '#64748B',
    lineHeight: 1.5,
  },
  errorCard: {
    backgroundColor: '#FEF2F2',
    border: '1px solid #FECACA',
    borderRadius: '14px',
    padding: '30px 28px',
    textAlign: 'center',
  },
  errorTitle: {
    margin: '0 0 8px 0',
    fontSize: '18px',
    fontWeight: 700,
    color: '#B91C1C',
  },
  errorText: {
    margin: '0 auto 20px auto',
    maxWidth: '520px',
    fontSize: '13.5px',
    color: '#7F1D1D',
    lineHeight: 1.5,
  },
  btnRow: {
    display: 'flex',
    justifyContent: 'center',
    gap: '10px',
    flexWrap: 'wrap',
  },
  primaryBtn: {
    backgroundColor: '#0055D4',
    border: 'none',
    color: '#FFFFFF',
    fontSize: '13.5px',
    fontWeight: 700,
    padding: '10px 20px',
    borderRadius: '8px',
    cursor: 'pointer',
  },
  secondaryBtn: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #CBD5E1',
    color: '#334155',
    fontSize: '13px',
    fontWeight: 600,
    padding: '9px 16px',
    borderRadius: '8px',
    cursor: 'pointer',
  },
};
