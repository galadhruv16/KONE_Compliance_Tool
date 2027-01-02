import React, { useEffect, useMemo, useState } from 'react';
import { EmbeddedShellContext } from '../../components/common/EmbeddedShellContext.js';
import { HighResProofViewerModal } from '../../components/common/HighResProofViewerModal.js';
import { GadMappingWorkbench } from '../../components/gads/mapping/GadMappingWorkbench.js';
import { GadMs2DashboardPanel } from '../../components/gads/ms2/GadMs2DashboardPanel.js';
import { GadWorkflowStepper } from '../../components/gads/project/GadWorkflowStepper.js';
import { GadLiveProgressPanel } from '../../components/gads/wizard/GadLiveProgressPanel.js';
import { useBeforeUnloadGuard } from '../../hooks/useBeforeUnloadGuard.js';
import { useProjectLiveProgress } from '../../hooks/useProjectLiveProgress.js';
import { useUnifiedProjectGad } from '../../hooks/useUnifiedProjectGad.js';
import {
  downloadUnifiedChecklist,
  getUnifiedOverlayUrl,
  getUnifiedThumbnailUrl,
} from '../../services/projectApi.js';
import type {
  GadProjectStep,
  GadRosterDecisionInput,
  GadRosterReconciliationItem,
  GadRosterUserDecision,
} from '../../types/gad.js';
import type { ProjectOrigin, UnifiedProjectWorkspace } from '../../types/project.js';
import { DwgProjectDetailPage } from '../dwg/DwgProjectDetailPage.js';
import { GadProjectDetailPage } from '../GadProjectDetailPage.js';
import { UnifiedGadUploadPage } from './UnifiedGadUploadPage.js';

interface ProjectGadWorkspaceViewProps {
  projectId: string;
  origin: ProjectOrigin;
  step: GadProjectStep | null;
  search: string;
  onNavigateStep: (step: GadProjectStep, opts?: { replace?: boolean; search?: string }) => void;
  onBackToProjects: () => void;
  onProjectMutated?: () => void;
  onBusyChange?: (busy: boolean) => void;
  onOpenElevatorSpecs?: (elevatorId: string) => void;
}

function resolveDefaultUnifiedStep(
  project: UnifiedProjectWorkspace,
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
  return 'upload';
}

export const ProjectGadWorkspaceView: React.FC<ProjectGadWorkspaceViewProps> = ({
  projectId,
  origin,
  step,
  search,
  onNavigateStep,
  onBackToProjects,
  onProjectMutated,
  onBusyChange,
}) => {
  // Adopted legacy projects delegate seamlessly inside EmbeddedShellContext (zero mutation!)
  if (origin === 'LEGACY_PDF') {
    return (
      <EmbeddedShellContext.Provider value={true}>
        <GadProjectDetailPage
          key={projectId}
          projectId={projectId}
          step={step}
          search={search}
          onNavigateStep={onNavigateStep}
          onBackToWorkspaces={onBackToProjects}
          onSwitchMode={onBackToProjects}
          onWorkspaceMutated={onProjectMutated}
        />
      </EmbeddedShellContext.Provider>
    );
  }

  if (origin === 'LEGACY_DWG') {
    return (
      <EmbeddedShellContext.Provider value={true}>
        <DwgProjectDetailPage
          key={projectId}
          projectId={projectId}
          step={step}
          search={search}
          onNavigateStep={onNavigateStep}
          onBackToWorkspaces={onBackToProjects}
          onSwitchMode={onBackToProjects}
          onWorkspaceMutated={onProjectMutated}
        />
      </EmbeddedShellContext.Provider>
    );
  }

  return (
    <UnifiedGadWizardInner
      projectId={projectId}
      step={step}
      onNavigateStep={onNavigateStep}
      onProjectMutated={onProjectMutated}
      onBusyChange={onBusyChange}
    />
  );
};

interface UnifiedGadWizardInnerProps {
  projectId: string;
  step: GadProjectStep | null;
  onNavigateStep: (step: GadProjectStep, opts?: { replace?: boolean; search?: string }) => void;
  onProjectMutated?: () => void;
  onBusyChange?: (busy: boolean) => void;
}

const UnifiedGadWizardInner: React.FC<UnifiedGadWizardInnerProps> = ({
  projectId,
  step,
  onNavigateStep,
  onProjectMutated,
  onBusyChange,
}) => {
  const gad = useUnifiedProjectGad(projectId, onProjectMutated);
  const { project, mapping, results } = gad;
  const [rosterNamesText, setRosterNamesText] = useState('');
  type RosterDraft = {
    decision: GadRosterUserDecision;
    customName: string;
    linkedScannedName: string;
    editingCustom: boolean;
  };
  const [rosterDrafts, setRosterDrafts] = useState<Record<string, RosterDraft>>({});

  useBeforeUnloadGuard(gad.isAnyActionRunning);

  useEffect(() => {
    onBusyChange?.(gad.isAnyActionRunning);
    return () => onBusyChange?.(false);
  }, [gad.isAnyActionRunning, onBusyChange]);

  const liveProgress = useProjectLiveProgress(
    projectId,
    gad.isAnyActionRunning
  );

  useEffect(() => {
    if (project?.declaredRoster?.declaredNames) {
      setRosterNamesText(project.declaredRoster.declaredNames.join(', '));
    }
  }, [project?.declaredRoster?.declaredNames]);

  useEffect(() => {
    const verification = project?.rosterVerification;
    if (!verification) {
      setRosterDrafts({});
      return;
    }
    const next: Record<string, RosterDraft> = {};
    for (const item of verification.items) {
      const initialLinked =
        item.userDecision === 'MANUAL_LINK' &&
        item.resolvedCanonicalId &&
        (item.candidateOptions.length === 0 ||
          item.candidateOptions.includes(item.resolvedCanonicalId))
          ? item.resolvedCanonicalId
          : (item.candidateOptions[0] ?? '');
      next[item.itemId] = {
        decision: item.userDecision,
        customName: item.resolvedCanonicalId ?? item.suggestedCanonicalId ?? item.declaredName ?? '',
        linkedScannedName: initialLinked,
        editingCustom: false,
      };
    }
    setRosterDrafts(next);
  }, [
    project?.projectId,
    project?.rosterVerification?.scannedAt,
    project?.rosterVerification?.confirmedAt,
    project?.rosterVerification?.items.length,
  ]);

  useEffect(() => {
    if (!project || step !== null) return;
    onNavigateStep(resolveDefaultUnifiedStep(project, Boolean(mapping?.locked)), { replace: true });
  }, [project, step, mapping?.locked, onNavigateStep]);

  const mappingProjectAdapter = useMemo(() => {
    if (!project) return null;
    return {
      projectId: project.projectId,
      files: {
        slPdf: project.files.sl?.format === 'PDF' ? project.files.sl.pdf : null,
        approvedPdf: project.files.approved?.format === 'PDF' ? project.files.approved.pdf : null,
        slDwg: project.files.sl?.format === 'CAD' ? project.files.sl.cad : null,
        approvedDwg: project.files.approved?.format === 'CAD' ? project.files.approved.cad : null,
      },
    };
  }, [project]);

  const ms2ProjectAdapter = useMemo(() => {
    if (!project) return null;
    return {
      projectId: project.projectId,
      projectName: project.projectName,
      towerOrScope: project.towerOrScope,
      referenceNo: project.referenceNo,
      stage: project.stage,
      ms2Verdict: project.ms2Verdict,
      findingCounts: project.findingCounts,
      files: {
        slPdf: project.files.sl?.format === 'PDF' ? project.files.sl.pdf : null,
        approvedPdf: project.files.approved?.format === 'PDF' ? project.files.approved.pdf : null,
        slDwg: project.files.sl?.format === 'CAD' ? { sourceLabel: project.files.sl.cad.sourceLabel } : null,
        approvedDwg: project.files.approved?.format === 'CAD' ? { sourceLabel: project.files.approved.cad.sourceLabel } : null,
      },
    };
  }, [project]);

  if (gad.isLoading) {
    return (
      <main style={styles.main}>
        <div style={styles.wrap}>
          <div style={styles.card}>Loading Compare GADs workspace...</div>
        </div>
      </main>
    );
  }

  if (gad.pageError || !project) {
    return (
      <main style={styles.main}>
        <div style={styles.wrap}>
          <div style={{ ...styles.card, color: '#991B1B' }}>
            {gad.pageError ?? 'Project workspace not found.'}
          </div>
        </div>
      </main>
    );
  }

  const activeStep: GadProjectStep =
    step ?? resolveDefaultUnifiedStep(project, Boolean(mapping?.locked));
  const hasActivePages = (slot: UnifiedProjectWorkspace['files']['sl']): boolean => {
    if (!slot) return false;
    if (slot.format === 'CAD') {
      return slot.cad.sheets.some(
        (s) => !s.effectiveSkipped && s.healthStatus !== 'CONVERSION_FAILED'
      );
    }
    const triage = slot.pdf.triage ?? [];
    if (triage.length > 0) return triage.some((t) => !t.effectiveSkipped);
    return (slot.pdf.pageCount ?? 0) > 0;
  };
  const bothUploaded =
    hasActivePages(project.files.sl) && hasActivePages(project.files.approved);
  const isRosterConfirmed = project.rosterVerification?.status === 'CONFIRMED';
  const isDiscovered = Boolean(project.discoverySummary);
  const hasLockedMapping = Boolean(mapping?.locked);
  const hasResults = Boolean(results);
  const isCadPair = project.files.sl?.format === 'CAD' && project.files.approved?.format === 'CAD';

  const handleSaveRosterSetup = async () => {
    const names = rosterNamesText
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (names.length === 0) {
      onNavigateStep('upload');
      return;
    }
    const updated = await gad.saveDeclaredRoster({
      expectedCount: names.length,
      declaredNames: names,
    });
    if (updated) onNavigateStep('upload');
  };

  const verificationItems = project.rosterVerification?.items ?? [];
  const unresolvedRosterCount = verificationItems.filter((item) => {
    const d = rosterDrafts[item.itemId];
    const dec = d?.decision ?? item.userDecision;
    if (dec === 'PENDING') return true;
    if (dec === 'CUSTOM_NAME' && !d?.customName.trim()) return true;
    if (dec === 'MANUAL_LINK' && !d?.linkedScannedName.trim()) return true;
    return false;
  }).length;
  const minorDiffItems = verificationItems.filter((item) => item.matchStatus === 'MINOR_DIFF_MATCH');

  const setRosterRowDraft = (itemId: string, patch: Partial<RosterDraft>) => {
    setRosterDrafts((prev) => ({
      ...prev,
      [itemId]: {
        decision: prev[itemId]?.decision ?? 'PENDING',
        customName: prev[itemId]?.customName ?? '',
        linkedScannedName: prev[itemId]?.linkedScannedName ?? '',
        editingCustom: prev[itemId]?.editingCustom ?? false,
        ...patch,
      },
    }));
  };

  const handleApproveAllMinorDiffs = () => {
    setRosterDrafts((prev) => {
      const next = { ...prev };
      for (const item of minorDiffItems) {
        if (item.suggestedCanonicalId) {
          next[item.itemId] = {
            ...(next[item.itemId] ?? { customName: '', linkedScannedName: '', editingCustom: false }),
            decision: 'APPROVED_SCANNED',
            editingCustom: false,
          };
        }
      }
      return next;
    });
  };

  const handleConfirmRoster = async () => {
    if (unresolvedRosterCount > 0) return;
    const decisions: GadRosterDecisionInput[] = verificationItems.map((item) => {
      const d = rosterDrafts[item.itemId];
      const decision = (
        d?.decision && d.decision !== 'PENDING' ? d.decision : item.userDecision
      ) as Exclude<GadRosterUserDecision, 'PENDING'>;
      return {
        itemId: item.itemId,
        decision,
        ...(decision === 'CUSTOM_NAME' ? { customName: d?.customName.trim() } : {}),
        ...(decision === 'MANUAL_LINK' ? { linkedScannedName: d?.linkedScannedName.trim() } : {}),
      };
    });
    const updated = await gad.confirmRoster(decisions);
    if (updated) {
      const mapped = await gad.discoverAndProposeMapping();
      if (mapped) onNavigateStep('mapping');
    }
  };

  const renderRosterActionCell = (item: GadRosterReconciliationItem) => {
    const draft = rosterDrafts[item.itemId] ?? {
      decision: item.userDecision,
      customName: item.suggestedCanonicalId ?? item.declaredName ?? '',
      linkedScannedName: item.candidateOptions[0] ?? '',
      editingCustom: false,
    };
    const dec = draft.decision;
    if (item.matchStatus === 'EXACT_MATCH') {
      return (
        <span style={{ color: '#059669', fontWeight: 700, fontSize: '12px' }}>
          Matched ({item.resolvedCanonicalId || item.suggestedCanonicalId})
        </span>
      );
    }
    if (item.matchStatus === 'MINOR_DIFF_MATCH' || item.matchStatus === 'PARTIAL_PDF_MATCH') {
      return (
        <div style={styles.btnStack}>
          <div style={styles.btnGroup}>
            {item.suggestedCanonicalId && (
              <button
                type="button"
                disabled={gad.isAnyActionRunning}
                style={dec === 'APPROVED_SCANNED' ? styles.choiceActive : styles.choiceBtn}
                onClick={() => setRosterRowDraft(item.itemId, { decision: 'APPROVED_SCANNED', editingCustom: false })}
              >
                Approve {item.suggestedCanonicalId}
              </button>
            )}
            {item.declaredName && (
              <button
                type="button"
                disabled={gad.isAnyActionRunning}
                style={dec === 'KEEP_DECLARED' ? styles.choiceActive : styles.choiceBtn}
                onClick={() => setRosterRowDraft(item.itemId, { decision: 'KEEP_DECLARED', editingCustom: false })}
              >
                Keep &ldquo;{item.declaredName}&rdquo;
              </button>
            )}
            <button
              type="button"
              disabled={gad.isAnyActionRunning}
              style={dec === 'CUSTOM_NAME' ? styles.choiceActive : styles.choiceBtn}
              onClick={() => setRosterRowDraft(item.itemId, { decision: 'CUSTOM_NAME', editingCustom: true })}
            >
              Custom
            </button>
            <button
              type="button"
              disabled={gad.isAnyActionRunning}
              style={dec === 'EXCLUDED' ? styles.choiceExclude : styles.choiceBtn}
              onClick={() => setRosterRowDraft(item.itemId, { decision: 'EXCLUDED', editingCustom: false })}
            >
              Exclude
            </button>
          </div>
          {(draft.editingCustom || dec === 'CUSTOM_NAME') && (
            <input
              type="text"
              maxLength={32}
              disabled={gad.isAnyActionRunning}
              value={draft.customName}
              placeholder="Canonical lift ID"
              onChange={(e) => setRosterRowDraft(item.itemId, { decision: 'CUSTOM_NAME', customName: e.target.value })}
              style={styles.inlineInput}
            />
          )}
        </div>
      );
    }
    if (item.matchStatus === 'AMBIGUOUS_CONFLICT' || item.matchStatus === 'MISSING_IN_GSHEET') {
      return (
        <div style={styles.btnStack}>
          {item.candidateOptions.length > 0 && (
            <select
              disabled={gad.isAnyActionRunning}
              value={dec === 'MANUAL_LINK' ? draft.linkedScannedName : ''}
              onChange={(e) => {
                const val = e.target.value;
                setRosterRowDraft(item.itemId, {
                  decision: val ? 'MANUAL_LINK' : 'PENDING',
                  linkedScannedName: val,
                  editingCustom: false,
                });
              }}
              style={styles.select}
            >
              <option value="">Link to detected lift…</option>
              {item.candidateOptions.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
          )}
          <div style={styles.btnGroup}>
            {item.declaredName && (
              <button
                type="button"
                disabled={gad.isAnyActionRunning}
                style={dec === 'KEEP_DECLARED' ? styles.choiceActive : styles.choiceBtn}
                onClick={() => setRosterRowDraft(item.itemId, { decision: 'KEEP_DECLARED', editingCustom: false })}
              >
                Keep &ldquo;{item.declaredName}&rdquo;
              </button>
            )}
            <button
              type="button"
              disabled={gad.isAnyActionRunning}
              style={dec === 'CUSTOM_NAME' ? styles.choiceActive : styles.choiceBtn}
              onClick={() => setRosterRowDraft(item.itemId, { decision: 'CUSTOM_NAME', editingCustom: true })}
            >
              Custom
            </button>
            <button
              type="button"
              disabled={gad.isAnyActionRunning}
              style={dec === 'EXCLUDED' ? styles.choiceExclude : styles.choiceBtn}
              onClick={() => setRosterRowDraft(item.itemId, { decision: 'EXCLUDED', editingCustom: false })}
            >
              Exclude
            </button>
          </div>
          {(draft.editingCustom || dec === 'CUSTOM_NAME') && (
            <input
              type="text"
              maxLength={32}
              disabled={gad.isAnyActionRunning}
              value={draft.customName}
              placeholder="Canonical lift ID"
              onChange={(e) => setRosterRowDraft(item.itemId, { decision: 'CUSTOM_NAME', customName: e.target.value })}
              style={styles.inlineInput}
            />
          )}
        </div>
      );
    }
    // EXTRA_IN_GSHEET: NEVER offer KEEP_DECLARED (backend returns HTTP 400).
    return (
      <div style={styles.btnStack}>
        <div style={styles.btnGroup}>
          <button
            type="button"
            disabled={gad.isAnyActionRunning}
            style={dec === 'APPROVED_SCANNED' ? styles.choiceActive : styles.choiceBtn}
            onClick={() => setRosterRowDraft(item.itemId, { decision: 'APPROVED_SCANNED', editingCustom: false })}
          >
            Approve Scanned
          </button>
          <button
            type="button"
            disabled={gad.isAnyActionRunning}
            style={dec === 'CUSTOM_NAME' ? styles.choiceActive : styles.choiceBtn}
            onClick={() => setRosterRowDraft(item.itemId, { decision: 'CUSTOM_NAME', editingCustom: true })}
          >
            Custom
          </button>
          <button
            type="button"
            disabled={gad.isAnyActionRunning}
            style={dec === 'EXCLUDED' ? styles.choiceExclude : styles.choiceBtn}
            onClick={() => setRosterRowDraft(item.itemId, { decision: 'EXCLUDED', editingCustom: false })}
          >
            Exclude
          </button>
        </div>
        {(draft.editingCustom || dec === 'CUSTOM_NAME') && (
          <input
            type="text"
            maxLength={32}
            disabled={gad.isAnyActionRunning}
            value={draft.customName}
            placeholder="Canonical lift ID"
            onChange={(e) => setRosterRowDraft(item.itemId, { decision: 'CUSTOM_NAME', customName: e.target.value })}
            style={styles.inlineInput}
          />
        )}
      </div>
    );
  };

  return (
    <main style={styles.main}>
      <div style={styles.wrap}>
        <GadWorkflowStepper
          activeStep={activeStep}
          hasRosterSetup={Boolean(project.declaredRoster)}
          bothUploaded={bothUploaded}
          isRosterConfirmed={isRosterConfirmed}
          isDiscovered={isDiscovered}
          isMapped={hasLockedMapping}
          isCompared={hasResults}
          isBusy={gad.isAnyActionRunning}
          onSelectStep={(next) => {
            gad.clearTransientErrors();
            onNavigateStep(next);
          }}
        />

        {(gad.actionError || gad.analyzeError) && (
          <div style={styles.errorBanner} role="alert">
            {gad.actionError ?? gad.analyzeError}
          </div>
        )}

        {activeStep === 'setup' && (
          <div style={styles.card}>
            <h2 style={styles.stepTitle}>1. Optional Declared Elevator Roster</h2>
            <p style={styles.stepSub}>
              Enter expected elevator names (comma- or newline-separated, e.g.{' '}
              <code>FL1, FL2, PL1</code>) to cross-check against G-sheets, or skip straight to
              drawing upload.
            </p>
            <textarea
              rows={3}
              value={rosterNamesText}
              onChange={(e) => setRosterNamesText(e.target.value)}
              placeholder="FL1, FL2, PL1"
              style={styles.textarea}
            />
            <div style={styles.actions}>
              <button type="button" style={styles.primaryBtn} onClick={() => void handleSaveRosterSetup()}>
                Save &amp; Continue to Upload →
              </button>
            </div>
          </div>
        )}

        {activeStep === 'upload' && (
          <UnifiedGadUploadPage
            project={project}
            uploadingSlot={gad.uploadingSlot}
            uploadPercent={gad.uploadPercent}
            isUpdatingPage={gad.isUpdatingPage}
            onUpload={gad.uploadSlotBundle}
            onOverridePage={gad.updatePageOverride}
            onPreviewPage={(slotKey, pageNumber, variant = 'hires') =>
              gad.setPreviewModal({ slotKey, pageNumber, variant })
            }
            onNext={() => onNavigateStep('roster')}
          />
        )}

        {activeStep === 'roster' && (
          <div style={styles.card}>
            <h2 style={styles.stepTitle}>3. Verify Elevators from G-Sheets</h2>
            <p style={styles.stepSub}>
              Scan Supply-Line ({project.files.sl?.format ?? '—'}) and Customer-Approved (
              {project.files.approved?.format ?? '—'}) G-sheets to reconcile detected elevators.
            </p>

            <div style={styles.actions}>
              <button
                type="button"
                disabled={!bothUploaded || gad.isScanningGSheets}
                style={styles.secondaryBtn}
                onClick={() => void gad.scanGSheets()}
              >
                {gad.isScanningGSheets ? 'Scanning G-Sheets...' : 'Scan G-Sheets'}
              </button>
              <button
                type="button"
                disabled={!bothUploaded || gad.isDiscoveringAndProposing}
                style={styles.primaryBtn}
                onClick={() => {
                  void gad.discoverAndProposeMapping().then((out) => {
                    if (out) onNavigateStep('mapping');
                  });
                }}
              >
                {gad.isDiscoveringAndProposing ? 'Discovering Sheets...' : 'Skip to Discovery & Mapping →'}
              </button>
            </div>

            {gad.isScanningGSheets && (
              <div style={{ marginTop: '14px' }}>
                <GadLiveProgressPanel
                  title="Scanning G-Sheets"
                  progress={liveProgress.progress}
                  elapsedSeconds={liveProgress.elapsedSeconds}
                  compact
                />
              </div>
            )}

            {project.rosterVerification && (
              <div style={styles.rosterList}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', flexWrap: 'wrap', gap: '8px' }}>
                  <div style={{ fontSize: '12.5px', fontWeight: 700, color: '#334155' }}>
                    Detected / Reconciled Elevators ({project.rosterVerification.items.length})
                    {unresolvedRosterCount > 0 && (
                      <span style={{ color: '#B45309', marginLeft: '8px', fontWeight: 600 }}>
                        • {unresolvedRosterCount} unresolved
                      </span>
                    )}
                  </div>
                  {minorDiffItems.length > 0 && (
                    <button
                      type="button"
                      disabled={gad.isAnyActionRunning}
                      style={styles.choiceBtn}
                      onClick={handleApproveAllMinorDiffs}
                    >
                      Approve All Suggested Naming Diffs ({minorDiffItems.length})
                    </button>
                  )}
                </div>
                <div style={{ overflowX: 'auto' }}>
                <table style={styles.table}>
                  <thead>
                    <tr>
                      <th style={styles.th}>Declared / Suggested</th>
                      <th style={styles.th}>SL</th>
                      <th style={styles.th}>Approved</th>
                      <th style={styles.th}>Status</th>
                      <th style={styles.th}>Decision</th>
                    </tr>
                  </thead>
                  <tbody>
                    {project.rosterVerification.items.map((item) => (
                      <tr key={item.itemId} style={styles.tr}>
                        <td style={{ ...styles.td, fontWeight: 700 }}>
                          {item.resolvedCanonicalId ?? item.suggestedCanonicalId ?? item.declaredName ?? item.slDetectedName ?? item.approvedDetectedName ?? item.itemId}
                        </td>
                        <td style={styles.td}>{item.slDetectedName ?? '—'}</td>
                        <td style={styles.td}>{item.approvedDetectedName ?? '—'}</td>
                        <td style={styles.td}>{item.matchStatus}</td>
                        <td style={styles.td}>{renderRosterActionCell(item)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                </div>
                <div style={{ ...styles.actions, marginTop: '14px' }}>
                  <button
                    type="button"
                    disabled={
                      unresolvedRosterCount > 0 ||
                      gad.isConfirmingRoster ||
                      gad.isDiscoveringAndProposing
                    }
                    style={{
                      ...styles.primaryBtn,
                      opacity: unresolvedRosterCount > 0 ? 0.55 : 1,
                    }}
                    onClick={() => void handleConfirmRoster()}
                  >
                    {gad.isConfirmingRoster
                      ? 'Confirming...'
                      : 'Confirm Roster & Run Discovery →'}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {activeStep === 'mapping' && !mapping && (
          <div style={styles.card}>
            <h2 style={styles.stepTitle}>4. Sheet Pairing &amp; Mapping Not Ready</h2>
            <p style={styles.stepSub}>
              {bothUploaded
                ? 'Run discovery & mapping proposal to pair Supply-Line and Customer-Approved sheets.'
                : 'Upload both Supply-Line and Customer-Approved drawing packages before running discovery.'}
            </p>
            <div style={styles.actions}>
              {bothUploaded ? (
                <button
                  type="button"
                  disabled={gad.isDiscoveringAndProposing}
                  style={styles.primaryBtn}
                  onClick={() => void gad.discoverAndProposeMapping()}
                >
                  {gad.isDiscoveringAndProposing ? 'Discovering Sheets...' : 'Discover & Propose Mapping'}
                </button>
              ) : (
                <button
                  type="button"
                  style={styles.primaryBtn}
                  onClick={() => onNavigateStep('upload')}
                >
                  ← Go to Upload
                </button>
              )}
              <button
                type="button"
                style={styles.secondaryBtn}
                onClick={() => onNavigateStep('roster')}
              >
                ← Back to Roster Verification
              </button>
            </div>
          </div>
        )}

        {activeStep === 'mapping' && mappingProjectAdapter && mapping && (
          <GadMappingWorkbench
            project={mappingProjectAdapter}
            mapping={mapping}
            cacheVersion={project.updatedAt}
            isSaving={gad.isSavingMapping}
            isProposing={gad.isDiscoveringAndProposing}
            getThumbnailUrl={(pid, slotKey, pageNumber, cv, variant) =>
              getUnifiedThumbnailUrl(
                pid,
                slotKey,
                pageNumber,
                variant === 'raw' || variant === 'hires' ? variant : 'normalized',
                cv
              )
            }
            onPreviewPage={(slotKey, pageNumber, variant = 'normalized') =>
              gad.setPreviewModal({ slotKey, pageNumber, variant })
            }
            onPropose={() => void gad.discoverAndProposeMapping()}
            onSave={(elevators, sheetPairs, lock) => {
              void gad.saveMapping(elevators, sheetPairs, lock).then((out) => {
                if (out && lock) onNavigateStep('processing');
              });
            }}
          />
        )}

        {activeStep === 'processing' && (
          <div style={styles.card}>
            <h2 style={styles.stepTitle}>5. Extract &amp; Run MS2 Comparison</h2>
            <p style={styles.stepSub}>
              Running{' '}
              <strong>
                SL {project.files.sl?.format ?? '—'} ↔ Approved {project.files.approved?.format ?? '—'}
              </strong>{' '}
              extraction and deterministic MS2 comparison.
            </p>
            <div style={styles.actions}>
              <button
                type="button"
                disabled={!hasLockedMapping || gad.isAnalyzing}
                style={styles.primaryBtn}
                onClick={() => {
                  void gad.analyzeProject().then((out) => {
                    if (out) onNavigateStep('results');
                  });
                }}
              >
                {gad.isAnalyzing ? 'Analyzing Drawings...' : 'Run Extraction & Comparison →'}
              </button>
              <button
                type="button"
                disabled={gad.isAnalyzing}
                style={styles.secondaryBtn}
                onClick={() => onNavigateStep('mapping')}
              >
                ← Back to Mapping
              </button>
            </div>
            {gad.isAnalyzing && (
              <div style={{ marginTop: '16px' }}>
                <GadLiveProgressPanel
                  title="Running Hybrid GAD Analysis"
                  progress={liveProgress.progress}
                  elapsedSeconds={liveProgress.elapsedSeconds}
                />
              </div>
            )}
          </div>
        )}

        {activeStep === 'results' && !results && (
          <div style={styles.card}>
            <h2 style={styles.stepTitle}>6. Comparison Results Not Generated Yet</h2>
            <p style={styles.stepSub}>
              Complete sheet mapping and run extraction &amp; MS2 comparison to view results.
            </p>
            <div style={styles.actions}>
              <button
                type="button"
                style={styles.primaryBtn}
                onClick={() => onNavigateStep(hasLockedMapping ? 'processing' : 'mapping')}
              >
                {hasLockedMapping ? 'Go to Extract & Compare →' : 'Go to Sheet Mapping →'}
              </button>
            </div>
          </div>
        )}

        {activeStep === 'results' && ms2ProjectAdapter && results && (
          <GadMs2DashboardPanel
            project={ms2ProjectAdapter}
            results={results}
            cacheVersion={project.updatedAt}
            isRunningCompare={gad.isAnalyzing}
            onReRunCompare={() => {
              void gad.analyzeProject();
            }}
            onSignOff={gad.signOffFinding}
            onVerifyTableRow={gad.verifyTableRow}
            getThumbnailUrl={(pid, slotKey, pageNumber, cv, variant) =>
              getUnifiedThumbnailUrl(
                pid,
                slotKey,
                pageNumber,
                variant === 'raw' || variant === 'hires' ? variant : 'normalized',
                cv
              )
            }
            getOverlayUrl={
              isCadPair
                ? (slPage, appPage) =>
                    getUnifiedOverlayUrl(project.projectId, slPage, appPage, project.updatedAt)
                : undefined
            }
            onDownloadExport={(fmt) => downloadUnifiedChecklist(project.projectId, fmt)}
            cadSignals={
              project.files.sl?.format === 'CAD' || project.files.approved?.format === 'CAD'
                ? results.cadSignals
                : null
            }
          />
        )}
      </div>

      {gad.previewModal && (
        <HighResProofViewerModal
          title={`${gad.previewModal.slotKey === 'sl' ? 'Supply-Line' : 'Customer-Approved'} — Page ${gad.previewModal.pageNumber}`}
          leftPane={{
            label: `${gad.previewModal.slotKey === 'sl' ? 'Supply-Line' : 'Customer-Approved'} p.${gad.previewModal.pageNumber}`,
            src: getUnifiedThumbnailUrl(
              project.projectId,
              gad.previewModal.slotKey,
              gad.previewModal.pageNumber,
              'hires',
              project.updatedAt
            ),
            altSrc: getUnifiedThumbnailUrl(
              project.projectId,
              gad.previewModal.slotKey,
              gad.previewModal.pageNumber,
              'normalized',
              project.updatedAt
            ),
            altLabel: 'Standard Preview',
          }}
          initialFocusPane="left"
          onClose={() => gad.setPreviewModal(null)}
        />
      )}
    </main>
  );
};

const styles: Record<string, React.CSSProperties> = {
  main: { flex: 1, padding: '22px 28px', backgroundColor: '#F8FAFC' },
  wrap: { maxWidth: '1320px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '16px' },
  card: { backgroundColor: '#FFFFFF', border: '1px solid #E2E8F0', borderRadius: '10px', padding: '22px 24px' },
  stepTitle: { fontSize: '18px', fontWeight: 700, color: '#0F172A', margin: '0 0 6px' },
  stepSub: { fontSize: '13px', color: '#475569', margin: '0 0 16px' },
  textarea: { width: '100%', maxWidth: '560px', padding: '10px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '13px', marginBottom: '14px', fontFamily: 'inherit' },
  actions: { display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' },
  primaryBtn: { backgroundColor: '#00509E', color: '#FFFFFF', border: 'none', borderRadius: '6px', padding: '9px 16px', fontSize: '13px', fontWeight: 600, cursor: 'pointer' },
  secondaryBtn: { backgroundColor: '#FFFFFF', color: '#334155', border: '1px solid #CBD5E1', borderRadius: '6px', padding: '9px 16px', fontSize: '13px', fontWeight: 600, cursor: 'pointer' },
  errorBanner: { backgroundColor: '#FEF2F2', border: '1px solid #FECACA', color: '#991B1B', padding: '10px 14px', borderRadius: '8px', fontSize: '13px' },
  rosterList: { marginTop: '18px' },
  table: { width: '100%', borderCollapse: 'collapse', fontSize: '12.5px' },
  th: { textAlign: 'left', padding: '8px 10px', backgroundColor: '#F8FAFC', borderBottom: '1px solid #E2E8F0', color: '#475569', fontWeight: 700 },
  tr: { borderBottom: '1px solid #F1F5F9' },
  td: { padding: '8px 10px', color: '#0F172A' },
  select: { padding: '4px 8px', borderRadius: '5px', border: '1px solid #CBD5E1', fontSize: '12px' },
  btnStack: { display: 'flex', flexDirection: 'column', gap: '6px' },
  btnGroup: { display: 'flex', gap: '5px', flexWrap: 'wrap' },
  choiceBtn: { padding: '4px 8px', borderRadius: '5px', border: '1px solid #CBD5E1', backgroundColor: '#FFFFFF', color: '#334155', fontSize: '11.5px', fontWeight: 600, cursor: 'pointer' },
  choiceActive: { padding: '4px 8px', borderRadius: '5px', border: '1px solid #00509E', backgroundColor: '#00509E', color: '#FFFFFF', fontSize: '11.5px', fontWeight: 600, cursor: 'pointer' },
  choiceExclude: { padding: '4px 8px', borderRadius: '5px', border: '1px solid #DC2626', backgroundColor: '#DC2626', color: '#FFFFFF', fontSize: '11.5px', fontWeight: 600, cursor: 'pointer' },
  inlineInput: { padding: '4px 8px', borderRadius: '5px', border: '1px solid #CBD5E1', fontSize: '12px', maxWidth: '180px' },
};
