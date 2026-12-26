import React, { useMemo, useState } from 'react';
import { GadExtractionSummaryPanel } from '../../components/gads/GadExtractionSummaryPanel.js';
import { GadMs2DashboardPanel } from '../../components/gads/ms2/GadMs2DashboardPanel.js';
import {
  downloadDwgChecklist,
  getDwgOverlayUrl,
  getDwgThumbnailUrl,
} from '../../services/dwgApi.js';
import type { GadEngineerSignOff, GadRowVerifyDecision } from '../../types/gad.js';
import type {
  DwgProjectComparisonResult,
  DwgProjectExtractionData,
  DwgProjectStep,
  DwgProjectWorkspace,
} from '../../types/dwg.js';
import { DwgWizardLayout } from './DwgProjectSetupPage.js';

interface DwgResultsPageProps {
  project: DwgProjectWorkspace;
  extraction: DwgProjectExtractionData | null;
  results: DwgProjectComparisonResult | null;
  cacheVersion: string;
  hasLockedMapping: boolean;
  isComparing: boolean;
  actionError: string | null;
  onReRunCompare: () => void;
  onSignOff: (
    findingId: string,
    decision: GadEngineerSignOff['decision'],
    comment: string
  ) => Promise<void>;
  onVerifyTableRow: (
    rowId: string,
    input: {
      decision: GadRowVerifyDecision;
      correctedSlValue?: string | null;
      correctedApprovedValue?: string | null;
      comment?: string;
    }
  ) => Promise<void>;
  onNavigateStep: (step: DwgProjectStep, opts?: { search?: string }) => void;
  onBackToWorkspaces: () => void;
  onSwitchMode: () => void;
}

export const DwgResultsPage: React.FC<DwgResultsPageProps> = ({
  project,
  extraction,
  results,
  cacheVersion,
  hasLockedMapping,
  isComparing,
  actionError,
  onReRunCompare,
  onSignOff,
  onVerifyTableRow,
  onNavigateStep,
  onBackToWorkspaces,
  onSwitchMode,
}) => {
  const [showTelemetry, setShowTelemetry] = useState(false);

  const skippedSheetCount = useMemo(
    () =>
      (project.files.slDwg?.sheets ?? []).filter((sheet) => sheet.effectiveSkipped).length +
      (project.files.approvedDwg?.sheets ?? []).filter((sheet) => sheet.effectiveSkipped).length,
    [project.files]
  );

  return (
    <DwgWizardLayout
      project={project}
      activeStep="results"
      hasLockedMapping={hasLockedMapping}
      hasResults={Boolean(results)}
      actionError={actionError}
      isBusy={isComparing}
      onNavigateStep={onNavigateStep}
      onBackToWorkspaces={onBackToWorkspaces}
      onSwitchMode={onSwitchMode}
    >
      <div style={styles.topActionBar}>
        <button
          type="button"
          disabled={isComparing}
          style={{
            ...styles.secondaryBtn,
            opacity: isComparing ? 0.55 : 1,
            cursor: isComparing ? 'not-allowed' : 'pointer',
          }}
          onClick={() => onNavigateStep('mapping')}
        >
          ← Review Mapping
        </button>
        <div style={styles.rightActions}>
          {extraction && (
            <button
              type="button"
              disabled={isComparing}
              style={{
                ...styles.secondaryBtn,
                opacity: isComparing ? 0.55 : 1,
                cursor: isComparing ? 'not-allowed' : 'pointer',
              }}
              onClick={() => setShowTelemetry((prev) => !prev)}
            >
              {showTelemetry ? 'Hide Extraction Telemetry' : 'View Extraction Telemetry'}
            </button>
          )}
          <button
            type="button"
            disabled={!hasLockedMapping || isComparing}
            style={{
              ...styles.primaryBtn,
              opacity: !hasLockedMapping || isComparing ? 0.55 : 1,
              cursor: !hasLockedMapping || isComparing ? 'not-allowed' : 'pointer',
            }}
            onClick={() => onNavigateStep('processing', { search: '?rerun=1' })}
          >
            Re-Run Analysis
          </button>
        </div>
      </div>

      {showTelemetry && extraction && (
        <div style={{ marginBottom: '16px' }}>
          <GadExtractionSummaryPanel
            extraction={extraction}
            isExtracting={false}
            isCadMode={true}
            onReExtract={() => onNavigateStep('processing', { search: '?rerun=1' })}
          />
        </div>
      )}

      {results ? (
        <GadMs2DashboardPanel
          project={project}
          results={results}
          cacheVersion={cacheVersion}
          isRunningCompare={isComparing}
          onReRunCompare={onReRunCompare}
          onSignOff={onSignOff}
          onVerifyTableRow={onVerifyTableRow}
          getThumbnailUrl={getDwgThumbnailUrl}
          getOverlayUrl={(slPage, approvedPage) =>
            getDwgOverlayUrl(project.projectId, slPage, approvedPage, cacheVersion)
          }
          onDownloadExport={(fmt) => downloadDwgChecklist(project.projectId, fmt)}
          cadSignals={results.cadSignals}
          skippedAdminCountOverride={skippedSheetCount}
        />
      ) : (
        <div style={styles.emptyCard}>
          <h2 style={styles.emptyTitle}>No CAD MS2 Results Yet</h2>
          <p style={styles.emptyText}>
            Complete sheet mapping and run live CAD extraction &amp; comparison to generate your Action Summary.
          </p>
          <button
            type="button"
            style={styles.primaryBtn}
            onClick={() => onNavigateStep(hasLockedMapping ? 'processing' : 'mapping')}
          >
            {hasLockedMapping ? 'Run Analysis →' : 'Go to Sheet Mapping →'}
          </button>
        </div>
      )}
    </DwgWizardLayout>
  );
};

const styles: Record<string, React.CSSProperties> = {
  topActionBar: {
    display: 'flex',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '10px',
    marginBottom: '14px',
  },
  rightActions: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '8px',
  },
  primaryBtn: {
    backgroundColor: '#0055D4',
    border: 'none',
    color: '#FFFFFF',
    fontSize: '12.5px',
    fontWeight: 700,
    padding: '8px 14px',
    borderRadius: '7px',
    cursor: 'pointer',
  },
  secondaryBtn: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #CBD5E1',
    color: '#334155',
    fontSize: '12.5px',
    fontWeight: 600,
    padding: '7px 14px',
    borderRadius: '7px',
    cursor: 'pointer',
  },
  emptyCard: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #E2E8F0',
    borderRadius: '14px',
    padding: '40px 28px',
    textAlign: 'center',
  },
  emptyTitle: {
    margin: '0 0 8px 0',
    fontSize: '18px',
    fontWeight: 700,
    color: '#0F172A',
  },
  emptyText: {
    margin: '0 auto 18px auto',
    maxWidth: '480px',
    fontSize: '13.5px',
    color: '#64748B',
  },
};
