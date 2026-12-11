import React, { useEffect, useRef, useState } from 'react';
import { ProcessingModal, ProgressStep } from './components/common/ProcessingModal.js';
import { LandingPage } from './pages/LandingPage.js';
import { ModeSelectorPage } from './pages/ModeSelectorPage.js';
import { GadWorkspacesPage } from './pages/GadWorkspacesPage.js';
import { GadProjectDetailPage } from './pages/GadProjectDetailPage.js';
import { ResultsDashboard } from './pages/ResultsDashboard.js';
import { API_BASE_URL } from './services/apiClient.js';
import type { ComplianceSummary, ElevatorReportData } from './types/ktocTds.js';

type AppRouteState =
  | { view: 'HOME' }
  | { view: 'GAD_HUB' }
  | { view: 'GAD_PROJECT'; projectId: string }
  | { view: 'KTOC_TDS' };

interface ApiCompareEvidence {
  rawValue: string;
  sourceLocation: {
    sheetOrPage: string;
    cellOrSection?: string;
  };
}

interface ApiCompareParameter {
  canonicalKey: string;
  displayName: string;
  category: string;
  status: ElevatorReportData['parameters'][number]['status'];
  tdsEvidence: ApiCompareEvidence | null;
  ktocEvidence: ApiCompareEvidence | null;
  normalizedTdsValue: number | null;
  normalizedKtocValue: number | null;
  unit: string;
  mappingSource: string;
  reviewReason?: string;
}

interface ApiCompareElevator {
  tdsElevatorId: string;
  ktocElevatorId: string;
  parameters: ApiCompareParameter[];
}

interface ApiCompareReport {
  overallSummary: {
    totalElevators: number;
    totalParameters: number;
    totalMatches: number;
    totalMismatches: number;
    totalReviewRequired: number;
  };
  metadata: {
    tdsDocumentDate?: string;
    ktocDocumentDate?: string;
  };
  elevators: ApiCompareElevator[];
}

function resolveRouteFromPath(pathname: string): AppRouteState {
  const cleaned = pathname.replace(/\/+$/, '') || '/';
  const gadProjectMatch = cleaned.match(/^\/gads\/projects\/([^/]+)$/);
  if (gadProjectMatch?.[1]) {
    try {
      return { view: 'GAD_PROJECT', projectId: decodeURIComponent(gadProjectMatch[1]) };
    } catch {
      return { view: 'GAD_HUB' };
    }
  }
  if (cleaned === '/gads' || cleaned.startsWith('/gads/')) {
    return { view: 'GAD_HUB' };
  }
  if (cleaned === '/ktoc-tds' || cleaned.startsWith('/ktoc-tds/')) {
    return { view: 'KTOC_TDS' };
  }
  return { view: 'HOME' };
}

function buildPathFromRoute(route: AppRouteState): string {
  switch (route.view) {
    case 'GAD_HUB':
      return '/gads';
    case 'GAD_PROJECT':
      return `/gads/projects/${encodeURIComponent(route.projectId)}`;
    case 'KTOC_TDS':
      return '/ktoc-tds';
    default:
      return '/';
  }
}

export const App: React.FC = () => {
  const [routeState, setRouteState] = useState<AppRouteState>(() =>
    resolveRouteFromPath(window.location.pathname)
  );
  const [viewState, setViewState] = useState<'LANDING' | 'RESULTS'>('LANDING');
  const [isProcessing, setIsProcessing] = useState(false);
  const [processingStepIndex, setProcessingStepIndex] = useState(0);
  const [tdsName, setTdsName] = useState('');
  const [ktocName, setKtocName] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [reportData, setReportData] = useState<{
    summary: ComplianceSummary;
    elevators: ElevatorReportData[];
  } | null>(null);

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
    const handlePopState = () => {
      const next = resolveRouteFromPath(window.location.pathname);
      setRouteState(next);
      if (next.view !== 'KTOC_TDS') {
        clearPendingCompare();
        setIsProcessing(false);
        setViewState('LANDING');
        setErrorMessage(null);
        setReportData(null);
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
      clearPendingCompare();
    };
  }, []);

  const navigateTo = (nextRoute: AppRouteState) => {
    const targetPath = buildPathFromRoute(nextRoute);
    if (window.location.pathname !== targetPath) {
      window.history.pushState({}, '', targetPath);
    }
    if (nextRoute.view !== 'KTOC_TDS') {
      clearPendingCompare();
      setIsProcessing(false);
      setViewState('LANDING');
      setErrorMessage(null);
      setReportData(null);
    }
    setRouteState(nextRoute);
  };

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

  const handleStartComparison = async (tdsFile: File, ktocFile: File) => {
    clearPendingCompare();
    setTdsName(tdsFile.name);
    setKtocName(ktocFile.name);
    setIsProcessing(true);
    setProcessingStepIndex(0);
    setErrorMessage(null);

    const controller = new AbortController();
    compareAbortRef.current = controller;

    stepIntervalRef.current = setInterval(() => {
      setProcessingStepIndex((prev) => Math.min(prev + 1, 3));
    }, 600);

    try {
      const formData = new FormData();
      formData.append('tdsFile', tdsFile);
      formData.append('ktocFile', ktocFile);

      const response = await fetch(`${API_BASE_URL}/compliance/compare`, {
        method: 'POST',
        body: formData,
        signal: controller.signal,
      });

      if (stepIntervalRef.current !== null) {
        clearInterval(stepIntervalRef.current);
        stepIntervalRef.current = null;
      }
      setProcessingStepIndex(3);

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData?.error?.message || `Server responded with ${response.status}`);
      }

      const resJson = (await response.json()) as { data: ApiCompareReport };
      if (controller.signal.aborted) return;
      const report = resJson.data;

      // Transform backend API report to frontend format
      const summary: ComplianceSummary = {
        totalElevators: report.overallSummary.totalElevators,
        totalParameters: report.overallSummary.totalParameters,
        matches: report.overallSummary.totalMatches,
        mismatches: report.overallSummary.totalMismatches,
        reviewRequired: report.overallSummary.totalReviewRequired,
        tdsDate: report.metadata.tdsDocumentDate || 'N/A',
        ktocDate: report.metadata.ktocDocumentDate || 'N/A',
      };

      const elevators: ElevatorReportData[] = report.elevators.map((el) => ({
        tdsId: el.tdsElevatorId,
        ktocId: el.ktocElevatorId,
        parameters: el.parameters.map((p) => ({
          canonicalKey: p.canonicalKey,
          displayName: p.displayName,
          category: p.category,
          tdsValue: p.tdsEvidence ? `${p.normalizedTdsValue ?? p.tdsEvidence.rawValue} ${p.unit || ''}`.trim() : 'Missing',
          tdsSource: p.tdsEvidence ? `${p.tdsEvidence.sourceLocation.sheetOrPage}!${p.tdsEvidence.sourceLocation.cellOrSection || ''}` : 'N/A',
          ktocValue: p.ktocEvidence ? `${p.normalizedKtocValue ?? p.ktocEvidence.rawValue} ${p.unit || ''}`.trim() : 'Missing',
          ktocSource: p.ktocEvidence ? `${p.ktocEvidence.sourceLocation.sheetOrPage} (${p.ktocEvidence.sourceLocation.cellOrSection || ''})` : 'N/A',
          status: p.status,
          mappingSource: p.mappingSource,
          reviewReason: p.reviewReason,
        })),
      }));

      setReportData({ summary, elevators });
      setIsProcessing(false);
      setViewState('RESULTS');
    } catch (err) {
      if (stepIntervalRef.current !== null) {
        clearInterval(stepIntervalRef.current);
        stepIntervalRef.current = null;
      }
      if (controller.signal.aborted) return;
      setIsProcessing(false);
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      if (compareAbortRef.current === controller) {
        compareAbortRef.current = null;
      }
    }
  };

  if (routeState.view === 'HOME') {
    return (
      <ModeSelectorPage
        onSelectCompareGads={() => navigateTo({ view: 'GAD_HUB' })}
        onSelectCompareKtocTds={() => navigateTo({ view: 'KTOC_TDS' })}
      />
    );
  }

  if (routeState.view === 'GAD_HUB') {
    return (
      <GadWorkspacesPage
        onSwitchMode={() => navigateTo({ view: 'HOME' })}
        onOpenProject={(projectId) => navigateTo({ view: 'GAD_PROJECT', projectId })}
      />
    );
  }

  if (routeState.view === 'GAD_PROJECT') {
    return (
      <GadProjectDetailPage
        projectId={routeState.projectId}
        onBackToWorkspaces={() => navigateTo({ view: 'GAD_HUB' })}
        onSwitchMode={() => navigateTo({ view: 'HOME' })}
      />
    );
  }

  return (
    <div>
      {errorMessage && (
        <div
          role="alert"
          style={errorToastStyles.container}
        >
          <span style={errorToastStyles.message}>Comparison failed: {errorMessage}</span>
          <button
            type="button"
            onClick={() => setErrorMessage(null)}
            style={errorToastStyles.dismissBtn}
            aria-label="Dismiss error"
          >
            ✕
          </button>
        </div>
      )}
      {viewState === 'LANDING' && (
        <LandingPage
          onStartComparison={handleStartComparison}
          onSwitchMode={() => navigateTo({ view: 'HOME' })}
        />
      )}

      {viewState === 'RESULTS' && reportData && (
        <ResultsDashboard
          summary={reportData.summary}
          elevators={reportData.elevators}
          onNewComparison={() => setViewState('LANDING')}
          onSwitchMode={() => navigateTo({ view: 'HOME' })}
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
