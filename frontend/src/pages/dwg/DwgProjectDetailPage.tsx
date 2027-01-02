import React, { useContext, useEffect } from 'react';
import { AppHeader } from '../../components/common/AppHeader.js';
import { EmbeddedShellContext } from '../../components/common/EmbeddedShellContext.js';
import { HighResProofViewerModal } from '../../components/common/HighResProofViewerModal.js';
import { gadProjectDetailStyles as styles } from '../../components/gads/project/GadProjectDetail.styles.js';
import { useBeforeUnloadGuard } from '../../hooks/useBeforeUnloadGuard.js';
import { useDwgProjectWorkspace } from '../../hooks/useDwgProjectWorkspace.js';
import { getDwgThumbnailUrl } from '../../services/dwgApi.js';
import type { DwgProjectStep, DwgProjectWorkspace } from '../../types/dwg.js';
import { DwgMappingPage } from './DwgMappingPage.js';
import { DwgProcessingPage } from './DwgProcessingPage.js';
import { DwgProjectSetupPage } from './DwgProjectSetupPage.js';
import { DwgResultsPage } from './DwgResultsPage.js';
import { DwgRosterVerificationPage } from './DwgRosterVerificationPage.js';
import { DwgUploadAndTriagePage } from './DwgUploadAndTriagePage.js';

interface DwgProjectDetailPageProps {
  projectId: string;
  step?: DwgProjectStep | null;
  search?: string;
  onNavigateStep?: (step: DwgProjectStep, opts?: { replace?: boolean; search?: string }) => void;
  onBackToWorkspaces: () => void;
  onSwitchMode: () => void;
  embeddedShell?: boolean;
  onWorkspaceMutated?: () => void;
}

export function resolveDefaultDwgStepForProject(
  project: DwgProjectWorkspace,
  hasLockedMapping = false
): DwgProjectStep {
  if (project.stage === 'COMPARED') return 'results';
  if (project.stage === 'EXTRACTED' || project.stage === 'REDLINES_HUNTED') {
    return 'processing';
  }
  if (project.stage === 'MAPPED') {
    return hasLockedMapping ? 'processing' : 'mapping';
  }
  if (project.stage === 'DISCOVERED' || project.stage === 'ROSTER_CONFIRMED') return 'mapping';
  if (project.stage === 'ROSTER_PENDING') return 'roster';
  if (project.stage === 'TRIAGED') {
    return project.rosterVerification ? 'roster' : 'upload';
  }
  return 'upload';
}

export const DwgProjectDetailPage: React.FC<DwgProjectDetailPageProps> = ({
  projectId,
  step = null,
  search = '',
  onNavigateStep,
  onBackToWorkspaces,
  onSwitchMode,
  embeddedShell,
  onWorkspaceMutated,
}) => {
  const ctxEmbedded = useContext(EmbeddedShellContext);
  const isEmbedded = embeddedShell ?? ctxEmbedded;
  const {
    project,
    handleProjectRosterUpdated,
    isLoading,
    pageError,
    uploadingSlot,
    uploadPercent,
    isScanningGSheets,
    isConfirmingRoster,
    isDiscoveringAndProposing,
    isUpdatingPage,
    mapping,
    isSavingMapping,
    extraction,
    results,
    isAnalyzing,
    analyzeError,
    isAnyActionRunning,
    actionError,
    slotErrors,
    previewModal,
    setPreviewModal,
    uploadSlotBundle,
    toggleSheetSkip,
    scanGSheets,
    confirmRoster,
    discoverAndProposeMapping,
    saveMapping,
    analyzeProject,
    clearTransientErrors,
    signOffFinding,
    verifyTableRow,
  } = useDwgProjectWorkspace(projectId, onWorkspaceMutated);

  const rerunRequested = new URLSearchParams(search).get('rerun') === '1';
  useBeforeUnloadGuard(isAnyActionRunning || isAnalyzing);

  const handleNavigateStep = (
    nextStep: DwgProjectStep,
    opts?: { replace?: boolean; search?: string }
  ) => {
    clearTransientErrors();
    onNavigateStep?.(nextStep, opts);
  };

  useEffect(() => {
    if (step === 'processing' && rerunRequested) {
      clearTransientErrors();
    }
  }, [step, rerunRequested, clearTransientErrors]);

  useEffect(() => {
    if (!project || step !== null || !onNavigateStep) return;
    const defaultStep = resolveDefaultDwgStepForProject(project, Boolean(mapping?.locked));
    onNavigateStep(defaultStep, { replace: true });
  }, [project, step, mapping?.locked, onNavigateStep]);

  const headerRight = (
    <button type="button" onClick={onBackToWorkspaces} style={styles.backBtn}>
      ← All DWG Projects
    </button>
  );

  if (isLoading) {
    return (
      <div style={isEmbedded ? { ...styles.container, minHeight: 'auto', backgroundColor: 'transparent' } : styles.container}>
        {!isEmbedded && (
          <AppHeader
            title="DWG CAD GAD Comparison"
            subtitle="Loading Project Workspace..."
            onSwitchMode={onSwitchMode}
            rightContent={headerRight}
          />
        )}
        <main style={styles.main}>
          <div style={styles.wrap}>
            <div style={styles.stateCard}>
              <h2 style={styles.stateTitle}>Loading DWG workspace...</h2>
              <p style={styles.stateText}>Fetching CAD project metadata, sheets, and mapping.</p>
            </div>
          </div>
        </main>
      </div>
    );
  }

  if (pageError || !project) {
    return (
      <div style={isEmbedded ? { ...styles.container, minHeight: 'auto', backgroundColor: 'transparent' } : styles.container}>
        {!isEmbedded && (
          <AppHeader
            title="DWG CAD GAD Comparison"
            subtitle="Workspace Unavailable"
            onSwitchMode={onSwitchMode}
            rightContent={headerRight}
          />
        )}
        <main style={styles.main}>
          <div style={styles.wrap}>
            <div style={styles.stateCard}>
              <h2 style={styles.stateTitle}>Could not open DWG workspace</h2>
              <p style={styles.stateText}>{pageError ?? 'Project was not found.'}</p>
              <button type="button" style={styles.primaryBtn} onClick={onBackToWorkspaces}>
                Back to DWG Projects
              </button>
            </div>
          </div>
        </main>
      </div>
    );
  }

  const cacheVersion = project.updatedAt ?? '';
  const hasLockedMapping = Boolean(mapping?.locked);
  const hasResults = Boolean(results);
  const activeStep: DwgProjectStep = step ?? resolveDefaultDwgStepForProject(project, hasLockedMapping);

  const previewTitle = previewModal
    ? `${previewModal.slotKey === 'sl' ? 'Supply-Line' : 'Customer-Approved'} — Page ${previewModal.pageNumber}`
    : '';

  const previewPane = previewModal
    ? {
        label: `${previewModal.slotKey === 'sl' ? 'Supply-Line' : 'Customer-Approved'} Hi-Res (p.${previewModal.pageNumber})`,
        src: getDwgThumbnailUrl(
          project.projectId,
          previewModal.slotKey,
          previewModal.pageNumber,
          cacheVersion,
          'hires'
        ),
        altSrc: getDwgThumbnailUrl(
          project.projectId,
          previewModal.slotKey,
          previewModal.pageNumber,
          cacheVersion,
          'raw'
        ),
        altLabel: 'Raw CAD Sheet Render',
      }
    : null;

  const renderStepPage = () => {
    switch (activeStep) {
      case 'setup':
        return (
          <DwgProjectSetupPage
            mode="edit"
            project={project}
            hasLockedMapping={hasLockedMapping}
            hasResults={hasResults}
            onBackToWorkspaces={onBackToWorkspaces}
            onSwitchMode={onSwitchMode}
            onNavigateStep={handleNavigateStep}
            onCreatedOrSaved={(updated) => {
              handleProjectRosterUpdated(updated);
              handleNavigateStep('upload');
            }}
          />
        );
      case 'upload':
        return (
          <DwgUploadAndTriagePage
            project={project}
            cacheVersion={cacheVersion}
            hasLockedMapping={hasLockedMapping}
            hasResults={hasResults}
            uploadingSlot={uploadingSlot}
            uploadPercent={uploadPercent}
            isScanningGSheets={isScanningGSheets}
            isUpdatingPage={isUpdatingPage}
            isAnyActionRunning={isAnyActionRunning}
            actionError={actionError}
            slotErrors={slotErrors}
            onUploadSlotFiles={(slot, files) => void uploadSlotBundle(slot, files)}
            onPreviewPage={(slotKey, pageNumber) => setPreviewModal({ slotKey, pageNumber })}
            onToggleSheetSkip={(slot, pageNumber, skip) =>
              void toggleSheetSkip(slot, pageNumber, skip)
            }
            onCheckGSheets={() => {
              void scanGSheets().then((updated) => {
                if (updated) handleNavigateStep('roster');
              });
            }}
            onNavigateStep={handleNavigateStep}
            onBackToWorkspaces={onBackToWorkspaces}
            onSwitchMode={onSwitchMode}
          />
        );
      case 'roster':
        return (
          <DwgRosterVerificationPage
            project={project}
            cacheVersion={cacheVersion}
            hasLockedMapping={hasLockedMapping}
            hasResults={hasResults}
            isScanningGSheets={isScanningGSheets}
            isConfirmingRoster={isConfirmingRoster}
            isDiscoveringAndProposing={isDiscoveringAndProposing}
            isAnyActionRunning={isAnyActionRunning}
            actionError={actionError}
            onScanGSheets={() => void scanGSheets()}
            onConfirmRoster={async (decisions) => {
              const res = await confirmRoster(decisions);
              if (res) handleNavigateStep('mapping');
              return res;
            }}
            onSkipToLegacyDiscovery={() => {
              void discoverAndProposeMapping().then((res) => {
                if (res) handleNavigateStep('mapping');
              });
            }}
            onPreviewPage={(slotKey, pageNumber) => setPreviewModal({ slotKey, pageNumber })}
            onNavigateStep={handleNavigateStep}
            onBackToWorkspaces={onBackToWorkspaces}
            onSwitchMode={onSwitchMode}
          />
        );
      case 'mapping':
        return (
          <DwgMappingPage
            project={project}
            mapping={mapping}
            cacheVersion={cacheVersion}
            hasResults={hasResults}
            isProposing={isDiscoveringAndProposing}
            isSaving={isSavingMapping}
            isDiscoveringAndProposing={isDiscoveringAndProposing}
            actionError={actionError}
            onPreviewPage={(slotKey, pageNumber) => setPreviewModal({ slotKey, pageNumber })}
            onPropose={() => void discoverAndProposeMapping()}
            onDiscoverAndPropose={() => void discoverAndProposeMapping()}
            onSaveMapping={saveMapping}
            onNavigateStep={handleNavigateStep}
            onBackToWorkspaces={onBackToWorkspaces}
            onSwitchMode={onSwitchMode}
          />
        );
      case 'processing':
        return (
          <DwgProcessingPage
            project={project}
            hasLockedMapping={hasLockedMapping}
            hasResults={hasResults}
            rerunRequested={rerunRequested}
            isAnalyzing={isAnalyzing}
            analyzeError={analyzeError}
            onRunAnalyze={analyzeProject}
            onNavigateStep={handleNavigateStep}
            onBackToWorkspaces={onBackToWorkspaces}
            onSwitchMode={onSwitchMode}
          />
        );
      case 'results':
      default:
        return (
          <DwgResultsPage
            project={project}
            extraction={extraction}
            results={results}
            cacheVersion={cacheVersion}
            hasLockedMapping={hasLockedMapping}
            isComparing={isAnalyzing}
            actionError={actionError}
            onReRunCompare={() => handleNavigateStep('processing', { search: '?rerun=1' })}
            onSignOff={signOffFinding}
            onVerifyTableRow={verifyTableRow}
            onNavigateStep={handleNavigateStep}
            onBackToWorkspaces={onBackToWorkspaces}
            onSwitchMode={onSwitchMode}
          />
        );
    }
  };

  return (
    <>
      {renderStepPage()}
      {previewModal && previewPane && (
        <HighResProofViewerModal
          title={previewTitle}
          subtitle={`${project.projectName} • 2200px Hi-Res CAD Inspection`}
          leftPane={previewModal.slotKey === 'sl' ? previewPane : null}
          rightPane={previewModal.slotKey === 'approved' ? previewPane : null}
          initialFocusPane={previewModal.slotKey === 'sl' ? 'left' : 'right'}
          onClose={() => setPreviewModal(null)}
        />
      )}
    </>
  );
};
