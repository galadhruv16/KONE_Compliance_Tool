import React, { useContext, useEffect } from 'react';
import { AppHeader } from '../components/common/AppHeader.js';
import { EmbeddedShellContext } from '../components/common/EmbeddedShellContext.js';
import { HighResProofViewerModal } from '../components/common/HighResProofViewerModal.js';
import { gadProjectDetailStyles as styles } from '../components/gads/project/GadProjectDetail.styles.js';
import { useBeforeUnloadGuard } from '../hooks/useBeforeUnloadGuard.js';
import { useGadProjectWorkspace } from '../hooks/useGadProjectWorkspace.js';
import { getGadThumbnailUrl } from '../services/gadApi.js';
import type { GadProjectStep, GadProjectWorkspace } from '../types/gad.js';
import { GadMappingPage } from './GadMappingPage.js';
import { GadProcessingPage } from './GadProcessingPage.js';
import { GadProjectSetupPage } from './GadProjectSetupPage.js';
import { GadResultsPage } from './GadResultsPage.js';
import { GadRosterVerificationPage } from './GadRosterVerificationPage.js';
import { GadUploadAndTriagePage } from './GadUploadAndTriagePage.js';

interface GadProjectDetailPageProps {
  projectId: string;
  step?: GadProjectStep | null;
  search?: string;
  onNavigateStep?: (step: GadProjectStep, opts?: { replace?: boolean; search?: string }) => void;
  onBackToWorkspaces: () => void;
  onSwitchMode: () => void;
  embeddedShell?: boolean;
  onWorkspaceMutated?: () => void;
}

export function resolveDefaultStepForProject(
  project: GadProjectWorkspace,
  mappingLocked: boolean
): GadProjectStep {
  if (project.stage === 'COMPARED') return 'results';
  if (
    project.stage === 'EXTRACTED' ||
    project.stage === 'REDLINES_HUNTED' ||
    (project.stage === 'MAPPED' && mappingLocked)
  ) {
    return 'processing';
  }
  if (project.stage === 'DISCOVERED' || project.stage === 'MAPPED') return 'mapping';
  if (project.stage === 'ROSTER_CONFIRMED' || project.stage === 'ROSTER_PENDING') return 'roster';
  if (project.stage === 'TRIAGED') {
    return project.rosterVerification ? 'roster' : 'upload';
  }
  return 'upload';
}

export const GadProjectDetailPage: React.FC<GadProjectDetailPageProps> = ({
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
    isTriaging,
    isScanningGSheets,
    isConfirmingRoster,
    isDiscoveringAndProposing,
    isUpdatingPage,
    mapping,
    isProposingMapping,
    isSavingMapping,
    extraction,
    results,
    isComparing,
    isAnalyzing,
    analyzeError,
    isAnyActionRunning,
    actionError,
    showSkippedTray,
    setShowSkippedTray,
    slotErrors,
    previewModal,
    setPreviewModal,
    handleUploadSlotFile,
    handleRunTriage,
    handleScanGSheets,
    handleConfirmRoster,
    handleDiscoverAndPropose,
    handleProposeMapping,
    handleSaveMapping,
    handleAnalyzeProject,
    clearTransientErrors,
    handleRunComparison,
    handleSignOffFinding,
    handleVerifyTableRow,
    handleToggleSkip,
    handleRotatePage,
  } = useGadProjectWorkspace(projectId, onWorkspaceMutated);

  const rerunRequested = new URLSearchParams(search).get('rerun') === '1';
  useBeforeUnloadGuard(isAnyActionRunning || isAnalyzing);

  const navigateStep = (nextStep: GadProjectStep, opts?: { replace?: boolean; search?: string }) => {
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
    const defaultStep = resolveDefaultStepForProject(project, Boolean(mapping?.locked));
    onNavigateStep(defaultStep, { replace: true });
  }, [project, step, mapping?.locked, onNavigateStep]);

  const headerRight = (
    <button type="button" onClick={onBackToWorkspaces} style={styles.backBtn}>
      ← All GAD Projects
    </button>
  );

  if (isLoading) {
    return (
      <div style={isEmbedded ? { ...styles.container, minHeight: 'auto', backgroundColor: 'transparent' } : styles.container}>
        {!isEmbedded && (
          <AppHeader
            title="GAD Comparison"
            subtitle="Loading Project Workspace..."
            onSwitchMode={onSwitchMode}
            rightContent={headerRight}
          />
        )}
        <main style={styles.main}>
          <div style={styles.wrap}>
            <div style={styles.stateCard}>
              <h2 style={styles.stateTitle}>Loading GAD workspace...</h2>
              <p style={styles.stateText}>Fetching project metadata, triage, and sheets.</p>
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
            title="GAD Comparison"
            subtitle="Workspace Unavailable"
            onSwitchMode={onSwitchMode}
            rightContent={headerRight}
          />
        )}
        <main style={styles.main}>
          <div style={styles.wrap}>
            <div style={styles.stateCard}>
              <h2 style={styles.stateTitle}>Could not open GAD workspace</h2>
              <p style={styles.stateText}>{pageError ?? 'Project was not found.'}</p>
              <button type="button" style={styles.primaryBtn} onClick={onBackToWorkspaces}>
                Back to GAD Projects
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
  const activeStep: GadProjectStep =
    step ?? resolveDefaultStepForProject(project, hasLockedMapping);

  const previewTitle = previewModal
    ? `${previewModal.slotKey === 'sl' ? 'Supply-Line' : 'Customer-Approved'} — Page ${previewModal.pageNumber}`
    : '';

  const previewPane = previewModal
    ? {
        label: `${previewModal.slotKey === 'sl' ? 'Supply-Line' : 'Customer-Approved'} Hi-Res (p.${previewModal.pageNumber})`,
        src: getGadThumbnailUrl(
          project.projectId,
          previewModal.slotKey,
          previewModal.pageNumber,
          cacheVersion,
          'hires'
        ),
        altSrc: getGadThumbnailUrl(
          project.projectId,
          previewModal.slotKey,
          previewModal.pageNumber,
          cacheVersion,
          'raw'
        ),
        altLabel: 'Original Unrotated Scan',
      }
    : null;

  const renderStepPage = () => {
    switch (activeStep) {
      case 'setup':
        return (
          <GadProjectSetupPage
            mode="edit"
            project={project}
            hasLockedMapping={hasLockedMapping}
            hasResults={hasResults}
            onBackToWorkspaces={onBackToWorkspaces}
            onSwitchMode={onSwitchMode}
            onNavigateStep={navigateStep}
            onCreatedOrSaved={(updated) => {
              handleProjectRosterUpdated(updated);
              navigateStep('upload');
            }}
          />
        );
      case 'upload':
        return (
          <GadUploadAndTriagePage
            project={project}
            cacheVersion={cacheVersion}
            hasLockedMapping={hasLockedMapping}
            hasResults={hasResults}
            uploadingSlot={uploadingSlot}
            uploadPercent={uploadPercent}
            isTriaging={isTriaging}
            isScanningGSheets={isScanningGSheets}
            isUpdatingPage={isUpdatingPage}
            isAnyActionRunning={isAnyActionRunning}
            actionError={actionError}
            slotErrors={slotErrors}
            showSkippedTray={showSkippedTray}
            onToggleSkippedTray={() => setShowSkippedTray((prev) => !prev)}
            onUploadSlotFile={(slot, file) => void handleUploadSlotFile(slot, file)}
            onPreviewPage={(slotKey, pageNumber) => setPreviewModal({ slotKey, pageNumber })}
            onToggleSkip={(slot, pageNumber, skip) => void handleToggleSkip(slot, pageNumber, skip)}
            onRotatePage={(slot, pageNumber, deg) => void handleRotatePage(slot, pageNumber, deg)}
            onReRunTriage={() => void handleRunTriage()}
            onCheckGSheets={() => {
              void handleScanGSheets().then((updated) => {
                if (updated) navigateStep('roster');
              });
            }}
            onNavigateStep={navigateStep}
            onBackToWorkspaces={onBackToWorkspaces}
            onSwitchMode={onSwitchMode}
          />
        );
      case 'roster':
        return (
          <GadRosterVerificationPage
            project={project}
            cacheVersion={cacheVersion}
            hasLockedMapping={hasLockedMapping}
            hasResults={hasResults}
            isScanningGSheets={isScanningGSheets}
            isConfirmingRoster={isConfirmingRoster}
            isDiscoveringAndProposing={isDiscoveringAndProposing}
            isAnyActionRunning={isAnyActionRunning}
            actionError={actionError}
            onScanGSheets={() => void handleScanGSheets()}
            onConfirmRoster={async (decisions) => {
              const res = await handleConfirmRoster(decisions);
              if (res) navigateStep('mapping');
              return res;
            }}
            onSkipToLegacyDiscovery={() => {
              void handleDiscoverAndPropose().then((res) => {
                if (res) navigateStep('mapping');
              });
            }}
            onPreviewPage={(slotKey, pageNumber) => setPreviewModal({ slotKey, pageNumber })}
            onNavigateStep={navigateStep}
            onBackToWorkspaces={onBackToWorkspaces}
            onSwitchMode={onSwitchMode}
          />
        );
      case 'mapping':
        return (
          <GadMappingPage
            project={project}
            mapping={mapping}
            cacheVersion={cacheVersion}
            hasResults={hasResults}
            isProposing={isProposingMapping}
            isSaving={isSavingMapping}
            isDiscoveringAndProposing={isDiscoveringAndProposing}
            actionError={actionError}
            onPreviewPage={(slotKey, pageNumber) => setPreviewModal({ slotKey, pageNumber })}
            onPropose={() => void handleProposeMapping()}
            onDiscoverAndPropose={() => void handleDiscoverAndPropose()}
            onSaveMapping={handleSaveMapping}
            onNavigateStep={navigateStep}
            onBackToWorkspaces={onBackToWorkspaces}
            onSwitchMode={onSwitchMode}
          />
        );
      case 'processing':
        return (
          <GadProcessingPage
            project={project}
            hasLockedMapping={hasLockedMapping}
            hasResults={hasResults}
            rerunRequested={rerunRequested}
            isAnalyzing={isAnalyzing}
            analyzeError={analyzeError}
            onRunAnalyze={handleAnalyzeProject}
            onNavigateStep={navigateStep}
            onBackToWorkspaces={onBackToWorkspaces}
            onSwitchMode={onSwitchMode}
          />
        );
      case 'results':
      default:
        return (
          <GadResultsPage
            project={project}
            extraction={extraction}
            results={results}
            cacheVersion={cacheVersion}
            hasLockedMapping={hasLockedMapping}
            isComparing={isComparing}
            actionError={actionError}
            onReRunCompare={() => void handleRunComparison()}
            onSignOff={handleSignOffFinding}
            onVerifyTableRow={handleVerifyTableRow}
            onNavigateStep={navigateStep}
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
          subtitle={`${project.projectName} • 2600px Hi-Res Inspection`}
          leftPane={previewModal.slotKey === 'sl' ? previewPane : null}
          rightPane={previewModal.slotKey === 'approved' ? previewPane : null}
          initialFocusPane={previewModal.slotKey === 'sl' ? 'left' : 'right'}
          onClose={() => setPreviewModal(null)}
        />
      )}
    </>
  );
};
