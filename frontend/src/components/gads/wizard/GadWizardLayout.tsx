import React from 'react';
import { AppHeader } from '../../common/AppHeader.js';
import type { GadProjectStep, GadProjectWorkspace } from '../../../types/gad.js';
import { gadProjectDetailStyles as styles } from '../project/GadProjectDetail.styles.js';
import { GadWorkflowStepper } from '../project/GadWorkflowStepper.js';

interface GadWizardLayoutProps {
  project: GadProjectWorkspace;
  activeStep: GadProjectStep;
  hasLockedMapping?: boolean;
  hasResults?: boolean;
  isBusy?: boolean;
  actionError?: string | null;
  onNavigateStep: (step: GadProjectStep) => void;
  onBackToWorkspaces: () => void;
  onSwitchMode: () => void;
  children: React.ReactNode;
}

export const GadWizardLayout: React.FC<GadWizardLayoutProps> = ({
  project,
  activeStep,
  hasLockedMapping = false,
  hasResults = false,
  isBusy = false,
  actionError,
  onNavigateStep,
  onBackToWorkspaces,
  onSwitchMode,
  children,
}) => {
  const headerRight = (
    <button
      type="button"
      disabled={isBusy}
      onClick={onBackToWorkspaces}
      style={{
        ...styles.backBtn,
        opacity: isBusy ? 0.55 : 1,
        cursor: isBusy ? 'not-allowed' : 'pointer',
      }}
    >
      ← All GAD Projects
    </button>
  );

  const hasRosterSetup = Boolean(project.declaredRoster);
  const bothUploaded = Boolean(project.files.slPdf && project.files.approvedPdf);
  const isRosterConfirmed = project.rosterVerification?.status === 'CONFIRMED';
  const isDiscovered = Boolean(project.discoverySummary);

  return (
    <div style={styles.container}>
      <AppHeader
        title={project.projectName}
        subtitle={
          [project.towerOrScope, project.referenceNo].filter(Boolean).join(' • ') ||
          'Isolated GAD Project Workspace'
        }
        disabled={isBusy}
        onSwitchMode={onSwitchMode}
        rightContent={headerRight}
      />

      <main style={styles.main}>
        <div style={styles.wrap}>
          <GadWorkflowStepper
            activeStep={activeStep}
            hasRosterSetup={hasRosterSetup}
            bothUploaded={bothUploaded}
            isRosterConfirmed={isRosterConfirmed}
            isDiscovered={isDiscovered}
            isMapped={hasLockedMapping}
            isCompared={hasResults}
            isBusy={isBusy}
            onSelectStep={onNavigateStep}
          />

          {actionError && (
            <div style={styles.actionErrorBanner} role="alert">
              {actionError}
            </div>
          )}

          {children}
        </div>
      </main>
    </div>
  );
};
