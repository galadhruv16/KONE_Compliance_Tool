import React, { useMemo } from 'react';
import { AppHeader } from '../components/common/AppHeader.js';
import { HighResProofViewerModal } from '../components/common/HighResProofViewerModal.js';
import { GadExtractionSummaryPanel } from '../components/gads/GadExtractionSummaryPanel.js';
import { GadRedlineGalleryPanel } from '../components/gads/GadRedlineGalleryPanel.js';
import { GadMappingWorkbench } from '../components/gads/mapping/GadMappingWorkbench.js';
import { GadMs2DashboardPanel } from '../components/gads/ms2/GadMs2DashboardPanel.js';
import { CompiledPdfUploadBay } from '../components/gads/project/CompiledPdfUploadBay.js';
import { GadDiscoverySummaryBanner } from '../components/gads/project/GadDiscoverySummaryBanner.js';
import { gadProjectDetailStyles as styles } from '../components/gads/project/GadProjectDetail.styles.js';
import {
  GadSkippedPagesDrawer,
  SkippedPageEntry,
} from '../components/gads/project/GadSkippedPagesDrawer.js';
import { GadStageActionFooter } from '../components/gads/project/GadStageActionFooter.js';
import { GadTriageSummaryBanner } from '../components/gads/project/GadTriageSummaryBanner.js';
import { GadWorkflowStepper } from '../components/gads/project/GadWorkflowStepper.js';
import { useGadProjectWorkspace } from '../hooks/useGadProjectWorkspace.js';
import { getGadThumbnailUrl } from '../services/gadApi.js';

interface GadProjectDetailPageProps {
  projectId: string;
  onBackToWorkspaces: () => void;
  onSwitchMode: () => void;
}

export const GadProjectDetailPage: React.FC<GadProjectDetailPageProps> = ({
  projectId,
  onBackToWorkspaces,
  onSwitchMode,
}) => {
  const {
    project,
    isLoading,
    pageError,
    uploadingSlot,
    isTriaging,
    isDiscovering,
    isUpdatingPage,
    mapping,
    isProposingMapping,
    isSavingMapping,
    extraction,
    isExtractingSpecs,
    redlines,
    isHuntingRedlines,
    results,
    isComparing,
    isAnyActionRunning,
    actionError,
    showSkippedTray,
    setShowSkippedTray,
    slotErrors,
    previewModal,
    setPreviewModal,
    handleUploadSlotFile,
    handleRunTriage,
    handleRunDiscovery,
    handleProposeMapping,
    handleSaveMapping,
    handleRunSpecExtraction,
    handleRunRedlineHunt,
    handleRunComparison,
    handleSignOffFinding,
    handleToggleSkip,
    handleRotatePage,
  } = useGadProjectWorkspace(projectId);

  const cacheVersion = project?.updatedAt ?? '';

  const skippedEntries = useMemo<SkippedPageEntry[]>(() => {
    if (!project) return [];
    const out: SkippedPageEntry[] = [];
    for (const triage of project.files.slPdf?.triage ?? []) {
      if (triage.effectiveSkipped) {
        out.push({
          slot: 'slPdf',
          slotKey: 'sl',
          slotLabel: 'Supply-Line',
          triage,
        });
      }
    }
    for (const triage of project.files.approvedPdf?.triage ?? []) {
      if (triage.effectiveSkipped) {
        out.push({
          slot: 'approvedPdf',
          slotKey: 'approved',
          slotLabel: 'Customer-Approved',
          triage,
        });
      }
    }
    return out;
  }, [project]);

  const headerRight = (
    <button type="button" onClick={onBackToWorkspaces} style={styles.backBtn}>
      ← All GAD Projects
    </button>
  );

  if (isLoading) {
    return (
      <div style={styles.container}>
        <AppHeader
          title="GAD Comparison"
          subtitle="Loading Project Workspace..."
          onSwitchMode={onSwitchMode}
          rightContent={headerRight}
        />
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
      <div style={styles.container}>
        <AppHeader
          title="GAD Comparison"
          subtitle="Workspace Unavailable"
          onSwitchMode={onSwitchMode}
          rightContent={headerRight}
        />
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

  const bothUploaded = Boolean(project.files.slPdf && project.files.approvedPdf);
  const isTriaged = Boolean(project.triageSummary);
  const isDiscovered = Boolean(project.discoverySummary);
  const isMapped = Boolean(mapping?.locked);
  const isExtracted = Boolean(extraction);
  const isRedlinesHunted = Boolean(redlines);
  const isCompared = Boolean(results);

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

  return (
    <div style={styles.container}>
      <AppHeader
        title={project.projectName}
        subtitle={
          [project.towerOrScope, project.referenceNo].filter(Boolean).join(' • ') ||
          'Isolated GAD Project Workspace'
        }
        onSwitchMode={onSwitchMode}
        rightContent={headerRight}
      />

      <main style={styles.main}>
        <div style={styles.wrap}>
          <GadWorkflowStepper
            bothUploaded={bothUploaded}
            isTriaged={isTriaged}
            isMapped={isMapped}
            isCompared={isCompared}
          />

          {actionError && (
            <div style={styles.actionErrorBanner} role="alert">
              {actionError}
            </div>
          )}

          {project.triageSummary && (
            <GadTriageSummaryBanner
              triageSummary={project.triageSummary}
              skippedCount={skippedEntries.length}
              showSkippedTray={showSkippedTray}
              isTriaging={isTriaging}
              isBusy={isAnyActionRunning}
              onToggleSkippedTray={() => setShowSkippedTray((prev) => !prev)}
              onReRunTriage={() => void handleRunTriage()}
            />
          )}

          {isTriaged && showSkippedTray && (
            <GadSkippedPagesDrawer
              projectId={project.projectId}
              cacheVersion={cacheVersion}
              skippedEntries={skippedEntries}
              isBusy={isAnyActionRunning || isUpdatingPage}
              onPreviewPage={(slotKey, pageNumber) => setPreviewModal({ slotKey, pageNumber })}
              onRestorePage={(slot, pageNumber) => void handleToggleSkip(slot, pageNumber, false)}
            />
          )}

          {project.discoverySummary && (
            <GadDiscoverySummaryBanner
              project={project}
              isDiscovering={isDiscovering}
              isBusy={isAnyActionRunning}
              onReScan={() => void handleRunDiscovery()}
            />
          )}

          <div style={styles.uploadSlotsGrid}>
            <CompiledPdfUploadBay
              projectId={project.projectId}
              cacheVersion={cacheVersion}
              slot="slPdf"
              slotKey="sl"
              stepTag="DOCUMENT 01 • BASELINE"
              title="Supply-Line VariPDM GAD PDF"
              description="Multi-page KONE Supply-Line compiled GAD drawing package (.pdf)."
              metadata={project.files.slPdf}
              isUploading={uploadingSlot === 'slPdf'}
              isBusy={isAnyActionRunning}
              errorText={slotErrors.slPdf}
              onSelectFile={(slot, file) => void handleUploadSlotFile(slot, file)}
              onPreviewPage={(slotKey, pageNumber) => setPreviewModal({ slotKey, pageNumber })}
              onToggleSkip={(slot, pageNumber, skip) => void handleToggleSkip(slot, pageNumber, skip)}
              onRotatePage={(slot, pageNumber, deg) => void handleRotatePage(slot, pageNumber, deg)}
            />

            <CompiledPdfUploadBay
              projectId={project.projectId}
              cacheVersion={cacheVersion}
              slot="approvedPdf"
              slotKey="approved"
              stepTag="DOCUMENT 02 • CUSTOMER-APPROVED"
              title="Customer-Approved Marked GAD PDF"
              description="Signed/scanned or Adobe red-pen customer-approved GAD package (.pdf)."
              metadata={project.files.approvedPdf}
              isUploading={uploadingSlot === 'approvedPdf'}
              isBusy={isAnyActionRunning}
              errorText={slotErrors.approvedPdf}
              onSelectFile={(slot, file) => void handleUploadSlotFile(slot, file)}
              onPreviewPage={(slotKey, pageNumber) => setPreviewModal({ slotKey, pageNumber })}
              onToggleSkip={(slot, pageNumber, skip) => void handleToggleSkip(slot, pageNumber, skip)}
              onRotatePage={(slot, pageNumber, deg) => void handleRotatePage(slot, pageNumber, deg)}
            />
          </div>

          {mapping && (
            <div id="gad-mapping-workbench">
              <GadMappingWorkbench
                project={project}
                mapping={mapping}
                cacheVersion={cacheVersion}
                isSaving={isSavingMapping}
                isProposing={isProposingMapping}
                onPreviewPage={(slotKey, pageNumber) => setPreviewModal({ slotKey, pageNumber })}
                onPropose={() => void handleProposeMapping()}
                onSave={(elevators, sheetPairs, lock) =>
                  void handleSaveMapping(elevators, sheetPairs, lock)
                }
              />
            </div>
          )}

          {extraction && (
            <GadExtractionSummaryPanel
              extraction={extraction}
              isExtracting={isExtractingSpecs}
              hasRedlines={Boolean(redlines)}
              onReExtract={() => void handleRunSpecExtraction()}
            />
          )}

          {redlines && (
            <GadRedlineGalleryPanel
              projectId={project.projectId}
              cacheVersion={cacheVersion}
              redlines={redlines}
              isHunting={isHuntingRedlines}
              onReHunt={() => void handleRunRedlineHunt()}
            />
          )}

          {results && (
            <div id="gad-ms2-dashboard">
              <GadMs2DashboardPanel
                project={project}
                results={results}
                cacheVersion={cacheVersion}
                isRunningCompare={isComparing}
                onReRunCompare={() => void handleRunComparison()}
                onSignOff={handleSignOffFinding}
              />
            </div>
          )}

          <GadStageActionFooter
            project={project}
            mapping={mapping}
            results={results}
            bothUploaded={bothUploaded}
            isTriaged={isTriaged}
            isDiscovered={isDiscovered}
            isMapped={isMapped}
            isExtracted={isExtracted}
            isRedlinesHunted={isRedlinesHunted}
            isCompared={isCompared}
            isTriaging={isTriaging}
            isDiscovering={isDiscovering}
            isProposingMapping={isProposingMapping}
            isExtractingSpecs={isExtractingSpecs}
            isHuntingRedlines={isHuntingRedlines}
            isComparing={isComparing}
            isBusy={isAnyActionRunning}
            onRunTriage={() => void handleRunTriage()}
            onRunDiscovery={() => void handleRunDiscovery()}
            onProposeMapping={() => void handleProposeMapping()}
            onRunSpecExtraction={() => void handleRunSpecExtraction()}
            onRunRedlineHunt={() => void handleRunRedlineHunt()}
            onRunComparison={() => void handleRunComparison()}
          />
        </div>
      </main>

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
    </div>
  );
};
