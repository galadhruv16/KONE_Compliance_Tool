import React from 'react';
import { GadMappingWorkbench } from '../../components/gads/mapping/GadMappingWorkbench.js';
import { GadLiveProgressPanel } from '../../components/gads/wizard/GadLiveProgressPanel.js';
import { useDwgLiveProgress } from '../../hooks/useDwgLiveProgress.js';
import { getDwgThumbnailUrl } from '../../services/dwgApi.js';
import type {
  GadElevatorMappingEntry,
  GadProjectMapping,
  GadSheetPairMapping,
} from '../../types/gad.js';
import type {
  DwgProjectStep,
  DwgProjectWorkspace,
  DwgSlotKey,
} from '../../types/dwg.js';
import { DwgWizardLayout, hasActiveConvertibleSheets } from './DwgProjectSetupPage.js';

interface DwgMappingPageProps {
  project: DwgProjectWorkspace;
  mapping: GadProjectMapping | null;
  cacheVersion: string;
  hasResults: boolean;
  isProposing: boolean;
  isSaving: boolean;
  isDiscoveringAndProposing: boolean;
  actionError: string | null;
  onPreviewPage: (slotKey: DwgSlotKey, pageNumber: number) => void;
  onPropose: () => void;
  onDiscoverAndPropose: () => void;
  onSaveMapping: (
    elevators: GadElevatorMappingEntry[],
    sheetPairs: GadSheetPairMapping[],
    lock: boolean
  ) => Promise<unknown>;
  onNavigateStep: (step: DwgProjectStep, opts?: { search?: string }) => void;
  onBackToWorkspaces: () => void;
  onSwitchMode: () => void;
}

export const DwgMappingPage: React.FC<DwgMappingPageProps> = ({
  project,
  mapping,
  cacheVersion,
  hasResults,
  isProposing,
  isSaving,
  isDiscoveringAndProposing,
  actionError,
  onPreviewPage,
  onPropose,
  onDiscoverAndPropose,
  onSaveMapping,
  onNavigateStep,
  onBackToWorkspaces,
  onSwitchMode,
}) => {
  const isBusy = isDiscoveringAndProposing || isProposing || isSaving;
  const bothSlotsReady =
    hasActiveConvertibleSheets(project.files.slDwg) &&
    hasActiveConvertibleSheets(project.files.approvedDwg);
  const { progress, elapsedSeconds } = useDwgLiveProgress(
    project.projectId,
    isDiscoveringAndProposing,
    ['DISCOVERY_AND_PROPOSE']
  );
  const confirmed = project.rosterVerification?.confirmedRoster ?? [];

  return (
    <DwgWizardLayout
      project={project}
      activeStep="mapping"
      hasLockedMapping={Boolean(mapping?.locked)}
      hasResults={hasResults}
      actionError={actionError}
      isBusy={isBusy}
      onNavigateStep={onNavigateStep}
      onBackToWorkspaces={onBackToWorkspaces}
      onSwitchMode={onSwitchMode}
    >
      {confirmed.length > 0 && (
        <div style={styles.rosterBar}>
          <span>
            <strong style={{ color: '#065F46' }}>Confirmed Elevators ({confirmed.length}):</strong>{' '}
            {confirmed.map((c) => c.canonicalId).join(', ')}
          </span>
          <button
            type="button"
            disabled={isBusy}
            style={styles.smallLinkBtn}
            onClick={() => onNavigateStep('roster')}
          >
            ← Review Roster
          </button>
        </div>
      )}

      {mapping?.locked && (
        <div style={styles.lockedBanner}>
          <span>
            <strong>Mapping is Locked</strong> — ready for CAD extraction and MS2 comparison.
          </span>
          <div style={styles.lockedBtns}>
            {hasResults && (
              <button
                type="button"
                disabled={isBusy}
                style={styles.primaryBtn}
                onClick={() => onNavigateStep('results')}
              >
                View Results →
              </button>
            )}
            <button
              type="button"
              disabled={isBusy}
              style={styles.secondaryBtn}
              onClick={() => onNavigateStep('processing', { search: '?rerun=1' })}
            >
              {hasResults ? 'Re-Run Analysis' : 'Start Analysis →'}
            </button>
          </div>
        </div>
      )}

      {isDiscoveringAndProposing && (
        <div style={{ marginBottom: '16px' }}>
          <GadLiveProgressPanel
            compact
            title="Discovering All Sheets & Proposing Mapping..."
            progress={progress}
            elapsedSeconds={elapsedSeconds}
          />
        </div>
      )}

      {mapping ? (
        <GadMappingWorkbench
          project={project}
          mapping={mapping}
          cacheVersion={cacheVersion}
          isSaving={isSaving}
          isProposing={isProposing}
          onPreviewPage={(slotKey, pageNumber) => onPreviewPage(slotKey, pageNumber)}
          onPropose={onPropose}
          onSave={async (elevators, sheetPairs, lock) => {
            const saved = await onSaveMapping(elevators, sheetPairs, lock);
            if (saved && lock) {
              onNavigateStep('processing');
            }
          }}
          getThumbnailUrl={(pid, slotKey, p, v, var_) =>
            getDwgThumbnailUrl(pid, slotKey, p, v, var_)
          }
        />
      ) : (
        <div style={styles.emptyCard}>
          <h2 style={styles.emptyTitle}>No Sheet Mapping Generated Yet</h2>
          <p style={styles.emptyText}>
            {bothSlotsReady
              ? 'Run full CAD sheet discovery and generate proposed Supply-Line ↔ Customer-Approved sheet pairs.'
              : 'Upload and triage both CAD drawing bundles on Step 2 before running full sheet discovery.'}
          </p>
          {bothSlotsReady ? (
            <button
              type="button"
              disabled={isBusy}
              style={styles.primaryBtn}
              onClick={onDiscoverAndPropose}
            >
              {isDiscoveringAndProposing
                ? 'Discovering Sheets...'
                : 'Discover & Propose Sheet Mapping'}
            </button>
          ) : (
            <button
              type="button"
              style={styles.primaryBtn}
              onClick={() => onNavigateStep('upload')}
            >
              ← Go to Upload &amp; Triage
            </button>
          )}
        </div>
      )}
    </DwgWizardLayout>
  );
};

const styles: Record<string, React.CSSProperties> = {
  rosterBar: {
    display: 'flex',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '10px',
    backgroundColor: '#ECFDF5',
    border: '1px solid #A7F3D0',
    borderRadius: '10px',
    padding: '10px 16px',
    marginBottom: '14px',
    fontSize: '13px',
    color: '#0F172A',
  },
  smallLinkBtn: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #6EE7B7',
    color: '#065F46',
    fontSize: '12px',
    fontWeight: 600,
    padding: '4px 10px',
    borderRadius: '6px',
    cursor: 'pointer',
  },
  lockedBanner: {
    display: 'flex',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '12px',
    backgroundColor: '#EFF6FF',
    border: '1px solid #BFDBFE',
    borderRadius: '10px',
    padding: '12px 16px',
    marginBottom: '16px',
    fontSize: '13px',
    color: '#1E3A8A',
  },
  lockedBtns: {
    display: 'flex',
    gap: '8px',
    flexWrap: 'wrap',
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
    border: '1px solid #93C5FD',
    color: '#0055D4',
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
    padding: '38px 28px',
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
