import React, { useMemo } from 'react';
import { CompiledPdfUploadBay } from '../components/gads/project/CompiledPdfUploadBay.js';
import { gadProjectDetailStyles as styles } from '../components/gads/project/GadProjectDetail.styles.js';
import {
  GadSkippedPagesDrawer,
  SkippedPageEntry,
} from '../components/gads/project/GadSkippedPagesDrawer.js';
import { GadTriageSummaryBanner } from '../components/gads/project/GadTriageSummaryBanner.js';
import { GadLiveProgressPanel } from '../components/gads/wizard/GadLiveProgressPanel.js';
import { GadWizardLayout } from '../components/gads/wizard/GadWizardLayout.js';
import { useGadLiveProgress } from '../hooks/useGadLiveProgress.js';
import type {
  GadPdfSlot,
  GadPdfSlotKey,
  GadProjectStep,
  GadProjectWorkspace,
} from '../types/gad.js';

interface GadUploadAndTriagePageProps {
  project: GadProjectWorkspace;
  cacheVersion: string;
  hasLockedMapping: boolean;
  hasResults: boolean;
  uploadingSlot: GadPdfSlot | null;
  uploadPercent: number | null;
  isTriaging: boolean;
  isScanningGSheets: boolean;
  isUpdatingPage: boolean;
  isAnyActionRunning: boolean;
  actionError: string | null;
  slotErrors: { slPdf: string | null; approvedPdf: string | null };
  showSkippedTray: boolean;
  onToggleSkippedTray: () => void;
  onUploadSlotFile: (slot: GadPdfSlot, file: File) => void;
  onPreviewPage: (slotKey: GadPdfSlotKey, pageNumber: number) => void;
  onToggleSkip: (slot: GadPdfSlot, pageNumber: number, skip: boolean) => void;
  onRotatePage: (slot: GadPdfSlot, pageNumber: number, deg: 0 | 90 | 180 | 270) => void;
  onReRunTriage: () => void;
  onCheckGSheets: () => void;
  onNavigateStep: (step: GadProjectStep) => void;
  onBackToWorkspaces: () => void;
  onSwitchMode: () => void;
}

export const GadUploadAndTriagePage: React.FC<GadUploadAndTriagePageProps> = ({
  project,
  cacheVersion,
  hasLockedMapping,
  hasResults,
  uploadingSlot,
  uploadPercent,
  isTriaging,
  isScanningGSheets,
  isUpdatingPage,
  isAnyActionRunning,
  actionError,
  slotErrors,
  showSkippedTray,
  onToggleSkippedTray,
  onUploadSlotFile,
  onPreviewPage,
  onToggleSkip,
  onRotatePage,
  onReRunTriage,
  onCheckGSheets,
  onNavigateStep,
  onBackToWorkspaces,
  onSwitchMode,
}) => {
  const showLiveProgress = isTriaging || isScanningGSheets || uploadingSlot !== null;
  const expectedOps = uploadingSlot
    ? (['UPLOAD_INSPECT'] as const)
    : isTriaging
      ? (['TRIAGE'] as const)
      : (['GSHEET_SCAN'] as const);
  const { progress, elapsedSeconds } = useGadLiveProgress(project.projectId, showLiveProgress, [
    ...expectedOps,
  ]);

  const skippedEntries = useMemo<SkippedPageEntry[]>(() => {
    const out: SkippedPageEntry[] = [];
    for (const triage of project.files.slPdf?.triage ?? []) {
      if (triage.effectiveSkipped) {
        out.push({ slot: 'slPdf', slotKey: 'sl', slotLabel: 'Supply-Line', triage });
      }
    }
    for (const triage of project.files.approvedPdf?.triage ?? []) {
      if (triage.effectiveSkipped) {
        out.push({ slot: 'approvedPdf', slotKey: 'approved', slotLabel: 'Customer-Approved', triage });
      }
    }
    return out;
  }, [project]);

  const bothUploaded = Boolean(project.files.slPdf && project.files.approvedPdf);
  const hasScannedPdf = [project.files.slPdf, project.files.approvedPdf].some(
    (doc) =>
      doc?.documentEncodingSummary === 'PURE_SCAN_NO_TEXT' ||
      (doc?.pages ?? []).some((p) => p.encodingKind === 'PURE_SCAN_NO_TEXT')
  );
  const declared = project.declaredRoster;

  return (
    <GadWizardLayout
      project={project}
      activeStep="upload"
      hasLockedMapping={hasLockedMapping}
      hasResults={hasResults}
      isBusy={isAnyActionRunning}
      actionError={actionError}
      onNavigateStep={onNavigateStep}
      onBackToWorkspaces={onBackToWorkspaces}
      onSwitchMode={onSwitchMode}
    >
      <div style={localStyles.rosterStrip}>
        <div>
          <span style={localStyles.rosterLabel}>
            {declared
              ? `Declared Elevators (${declared.expectedCount}): `
              : 'Declared Elevators: '}
          </span>
          <span style={localStyles.rosterValues}>
            {declared ? declared.declaredNames.join(', ') : 'Not entered (legacy workspace)'}
          </span>
        </div>
        <button
          type="button"
          style={localStyles.editSetupBtn}
          disabled={isAnyActionRunning}
          onClick={() => onNavigateStep('setup')}
        >
          Edit Setup
        </button>
      </div>

      {hasScannedPdf && (
        <div style={localStyles.scanNotice}>
          <strong>Scanned PDF detected:</strong> Printed specs, structural dimensions, floor charts,
          and digital PDF annotations are verified automatically. Handwritten margin red-pen comments
          are not auto-read in v1.0; inspect scanned sheets visually in the Proof Viewer.
        </div>
      )}

      {showLiveProgress && (
        <div style={{ marginBottom: '18px' }}>
          <GadLiveProgressPanel
            compact
            title={
              isScanningGSheets
                ? 'Checking Elevators on G-Sheets...'
                : isTriaging
                  ? 'Cleaning & Checking Page Orientation...'
                  : 'Inspecting Uploaded PDF...'
            }
            progress={progress}
            elapsedSeconds={elapsedSeconds}
            fallbackPercent={uploadPercent ?? 8}
            fallbackMessage={
              uploadingSlot
                ? 'Transferring PDF and generating page previews...'
                : 'Starting local CPU worker...'
            }
          />
        </div>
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
          uploadPercent={uploadingSlot === 'slPdf' ? uploadPercent : null}
          isBusy={isAnyActionRunning}
          errorText={slotErrors.slPdf}
          onSelectFile={onUploadSlotFile}
          onPreviewPage={onPreviewPage}
          onToggleSkip={onToggleSkip}
          onRotatePage={onRotatePage}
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
          uploadPercent={uploadingSlot === 'approvedPdf' ? uploadPercent : null}
          isBusy={isAnyActionRunning}
          errorText={slotErrors.approvedPdf}
          onSelectFile={onUploadSlotFile}
          onPreviewPage={onPreviewPage}
          onToggleSkip={onToggleSkip}
          onRotatePage={onRotatePage}
        />
      </div>

      {project.triageSummary && (
        <div style={{ marginTop: '18px' }}>
          <GadTriageSummaryBanner
            triageSummary={project.triageSummary}
            skippedCount={skippedEntries.length}
            showSkippedTray={showSkippedTray}
            isTriaging={isTriaging}
            isBusy={isAnyActionRunning}
            onToggleSkippedTray={onToggleSkippedTray}
            onReRunTriage={onReRunTriage}
          />
          {showSkippedTray && (
            <GadSkippedPagesDrawer
              projectId={project.projectId}
              cacheVersion={cacheVersion}
              skippedEntries={skippedEntries}
              isBusy={isAnyActionRunning || isUpdatingPage}
              onPreviewPage={onPreviewPage}
              onRestorePage={(slot, pageNumber) => onToggleSkip(slot, pageNumber, false)}
            />
          )}
        </div>
      )}

      <div style={localStyles.footerBar}>
        <div style={localStyles.footerText}>
          {bothUploaded
            ? 'Next step: scan G-Sheets in both PDFs to verify your declared elevator list before full sheet discovery.'
            : 'Upload both compiled PDFs to continue to G-Sheet elevator verification.'}
        </div>
        <button
          type="button"
          disabled={!bothUploaded || isAnyActionRunning}
          onClick={onCheckGSheets}
          style={{
            ...localStyles.primaryCta,
            opacity: !bothUploaded || isAnyActionRunning ? 0.55 : 1,
            cursor: !bothUploaded || isAnyActionRunning ? 'not-allowed' : 'pointer',
          }}
        >
          {isScanningGSheets
            ? 'Scanning G-Sheets...'
            : bothUploaded
              ? 'Check Elevators on G-Sheets →'
              : 'Upload Both PDFs to Continue'}
        </button>
      </div>
    </GadWizardLayout>
  );
};

const localStyles: Record<string, React.CSSProperties> = {
  rosterStrip: {
    display: 'flex',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '10px',
    backgroundColor: '#FFFFFF',
    border: '1px solid #DBEAFE',
    borderRadius: '10px',
    padding: '10px 16px',
    marginBottom: '18px',
    fontSize: '13px',
  },
  rosterLabel: {
    fontWeight: 700,
    color: '#1E3A8A',
  },
  rosterValues: {
    color: '#0F172A',
    fontWeight: 600,
  },
  scanNotice: {
    backgroundColor: '#EFF6FF',
    border: '1px solid #BFDBFE',
    color: '#1E3A8A',
    borderRadius: '10px',
    padding: '10px 14px',
    marginBottom: '16px',
    fontSize: '12.5px',
    lineHeight: 1.5,
  },
  editSetupBtn: {
    backgroundColor: '#EFF6FF',
    border: '1px solid #BFDBFE',
    color: '#0055D4',
    fontSize: '12px',
    fontWeight: 600,
    padding: '5px 12px',
    borderRadius: '6px',
    cursor: 'pointer',
  },
  footerBar: {
    marginTop: '22px',
    backgroundColor: '#FFFFFF',
    border: '1px solid #E2E8F0',
    borderRadius: '12px',
    padding: '16px 20px',
    display: 'flex',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '14px',
  },
  footerText: {
    fontSize: '13px',
    color: '#475569',
    flex: 1,
    minWidth: '220px',
  },
  primaryCta: {
    backgroundColor: '#0055D4',
    border: 'none',
    color: '#FFFFFF',
    fontSize: '13.5px',
    fontWeight: 700,
    padding: '10px 20px',
    borderRadius: '8px',
    whiteSpace: 'nowrap',
  },
};
