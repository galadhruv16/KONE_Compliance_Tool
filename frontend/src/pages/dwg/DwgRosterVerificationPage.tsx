import React, { useEffect, useMemo, useState } from 'react';
import { GadLiveProgressPanel } from '../../components/gads/wizard/GadLiveProgressPanel.js';
import { useDwgLiveProgress } from '../../hooks/useDwgLiveProgress.js';
import { getDwgThumbnailUrl } from '../../services/dwgApi.js';
import type {
  GadRosterDecisionInput,
  GadRosterReconciliationItem,
  GadRosterUserDecision,
} from '../../types/gad.js';
import type {
  DwgProjectStep,
  DwgProjectWorkspace,
  DwgSlotKey,
} from '../../types/dwg.js';
import { DwgWizardLayout, hasActiveConvertibleSheets } from './DwgProjectSetupPage.js';

interface DwgRosterVerificationPageProps {
  project: DwgProjectWorkspace;
  cacheVersion: string;
  hasLockedMapping: boolean;
  hasResults: boolean;
  isScanningGSheets: boolean;
  isConfirmingRoster: boolean;
  isDiscoveringAndProposing: boolean;
  isAnyActionRunning: boolean;
  actionError: string | null;
  onScanGSheets: () => void;
  onConfirmRoster: (decisions: GadRosterDecisionInput[]) => Promise<unknown>;
  onSkipToLegacyDiscovery: () => void;
  onPreviewPage: (slotKey: DwgSlotKey, pageNumber: number) => void;
  onNavigateStep: (step: DwgProjectStep) => void;
  onBackToWorkspaces: () => void;
  onSwitchMode: () => void;
}

type LocalRowDraft = {
  decision: GadRosterUserDecision;
  customName: string;
  linkedScannedName: string;
  editingCustom: boolean;
};

export const DwgRosterVerificationPage: React.FC<DwgRosterVerificationPageProps> = ({
  project,
  cacheVersion,
  hasLockedMapping,
  hasResults,
  isScanningGSheets,
  isConfirmingRoster,
  isDiscoveringAndProposing,
  isAnyActionRunning,
  actionError,
  onScanGSheets,
  onConfirmRoster,
  onSkipToLegacyDiscovery,
  onPreviewPage,
  onNavigateStep,
  onBackToWorkspaces,
  onSwitchMode,
}) => {
  const verification = project.rosterVerification;
  const bothSlotsReady =
    hasActiveConvertibleSheets(project.files.slDwg) &&
    hasActiveConvertibleSheets(project.files.approvedDwg);
  const showProgress = isScanningGSheets || isConfirmingRoster || isDiscoveringAndProposing;
  const { progress, elapsedSeconds } = useDwgLiveProgress(
    project.projectId,
    showProgress,
    isDiscoveringAndProposing ? ['DISCOVERY_AND_PROPOSE'] : ['GSHEET_SCAN']
  );

  const [drafts, setDrafts] = useState<Record<string, LocalRowDraft>>({});

  useEffect(() => {
    if (!verification) {
      setDrafts({});
      return;
    }
    const next: Record<string, LocalRowDraft> = {};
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
    setDrafts(next);
  }, [project.projectId, verification?.scannedAt, verification?.confirmedAt, verification?.items.length]);

  const minorDiffItems = useMemo(
    () =>
      (verification?.items ?? []).filter((item) => item.matchStatus === 'MINOR_DIFF_MATCH'),
    [verification?.items]
  );

  const unresolvedCount = useMemo(() => {
    if (!verification) return 0;
    return verification.items.filter((item) => {
      const d = drafts[item.itemId]?.decision ?? item.userDecision;
      if (d === 'PENDING') return true;
      if (d === 'CUSTOM_NAME' && !drafts[item.itemId]?.customName.trim()) return true;
      if (d === 'MANUAL_LINK' && !drafts[item.itemId]?.linkedScannedName.trim()) return true;
      return false;
    }).length;
  }, [verification, drafts]);

  const setRowDraft = (itemId: string, patch: Partial<LocalRowDraft>) => {
    setDrafts((prev) => ({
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

  const handleApproveAllSuggested = () => {
    if (!verification) return;
    setDrafts((prev) => {
      const next = { ...prev };
      for (const item of verification.items) {
        if (item.matchStatus === 'MINOR_DIFF_MATCH' && item.suggestedCanonicalId) {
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

  const handleSubmitConfirm = async () => {
    if (!verification || unresolvedCount > 0) return;
    const decisions: GadRosterDecisionInput[] = verification.items.map((item) => {
      const d = drafts[item.itemId];
      const decision = (d?.decision && d.decision !== 'PENDING'
        ? d.decision
        : item.userDecision) as Exclude<GadRosterUserDecision, 'PENDING'>;
      return {
        itemId: item.itemId,
        decision,
        ...(decision === 'CUSTOM_NAME' ? { customName: d?.customName.trim() } : {}),
        ...(decision === 'MANUAL_LINK'
          ? { linkedScannedName: d?.linkedScannedName.trim() }
          : {}),
      };
    });
    await onConfirmRoster(decisions);
  };

  const renderStatusPill = (item: GadRosterReconciliationItem) => {
    const map: Record<
      GadRosterReconciliationItem['matchStatus'],
      { label: string; bg: string; border: string; color: string }
    > = {
      EXACT_MATCH: { label: 'Matched', bg: '#ECFDF5', border: '#A7F3D0', color: '#059669' },
      MINOR_DIFF_MATCH: { label: 'Naming Diff', bg: '#FFFBEB', border: '#FDE68A', color: '#B45309' },
      PARTIAL_PDF_MATCH: { label: 'One Bundle Only', bg: '#FFF7ED', border: '#FDBA74', color: '#C2410C' },
      AMBIGUOUS_CONFLICT: { label: 'Ambiguous Conflict', bg: '#FEF2F2', border: '#FECACA', color: '#DC2626' },
      MISSING_IN_GSHEET: { label: 'Missing in G-Sheet', bg: '#FEF2F2', border: '#FECACA', color: '#DC2626' },
      EXTRA_IN_GSHEET: { label: 'Extra in G-Sheet', bg: '#EFF6FF', border: '#BFDBFE', color: '#1D4ED8' },
    };
    const style = map[item.matchStatus];
    return (
      <span
        style={{
          display: 'inline-block',
          fontSize: '11px',
          fontWeight: 700,
          padding: '2px 9px',
          borderRadius: '999px',
          border: `1px solid ${style.border}`,
          backgroundColor: style.bg,
          color: style.color,
          whiteSpace: 'nowrap',
        }}
      >
        {style.label}
      </span>
    );
  };

  return (
    <DwgWizardLayout
      project={project}
      activeStep="roster"
      hasLockedMapping={hasLockedMapping}
      hasResults={hasResults}
      actionError={actionError}
      isBusy={isAnyActionRunning}
      onNavigateStep={onNavigateStep}
      onBackToWorkspaces={onBackToWorkspaces}
      onSwitchMode={onSwitchMode}
    >
      {showProgress && (
        <div style={{ marginBottom: '18px' }}>
          <GadLiveProgressPanel
            compact
            title={
              isDiscoveringAndProposing
                ? 'Running Roster-Anchored Discovery & Sheet Pairing...'
                : isScanningGSheets
                  ? 'Scanning G-Sheets for Elevators...'
                  : 'Confirming Elevator Roster...'
            }
            progress={progress}
            elapsedSeconds={elapsedSeconds}
            fallbackMessage="Running locally on CPU..."
          />
        </div>
      )}

      {!verification ? (
        <div style={styles.emptyCard}>
          <h2 style={styles.emptyTitle}>G-Sheet Elevator Check Not Run Yet</h2>
          <p style={styles.emptyText}>
            Scan the G-Sheet pages in both CAD bundles to verify declared elevators before full discovery, or skip directly to legacy full discovery.
          </p>
          <div style={styles.emptyActions}>
            <button
              type="button"
              disabled={isAnyActionRunning || !bothSlotsReady}
              style={{
                ...styles.primaryBtn,
                opacity: isAnyActionRunning || !bothSlotsReady ? 0.55 : 1,
                cursor: isAnyActionRunning || !bothSlotsReady ? 'not-allowed' : 'pointer',
              }}
              onClick={onScanGSheets}
            >
              Scan G-Sheets Now
            </button>
            {!project.declaredRoster && (
              <button
                type="button"
                disabled={isAnyActionRunning}
                style={styles.secondaryBtn}
                onClick={() => onNavigateStep('setup')}
              >
                Enter Expected Elevators
              </button>
            )}
            <button
              type="button"
              disabled={isAnyActionRunning || !bothSlotsReady}
              style={{
                ...styles.ghostBtn,
                opacity: isAnyActionRunning || !bothSlotsReady ? 0.55 : 1,
                cursor: isAnyActionRunning || !bothSlotsReady ? 'not-allowed' : 'pointer',
              }}
              onClick={onSkipToLegacyDiscovery}
            >
              Skip Roster Check (Legacy Full Discovery)
            </button>
          </div>
        </div>
      ) : (
        <>
          <div
            style={{
              ...styles.banner,
              backgroundColor: verification.hasConflicts ? '#FFFBEB' : '#ECFDF5',
              borderColor: verification.hasConflicts ? '#FDE68A' : '#A7F3D0',
              color: verification.hasConflicts ? '#92400E' : '#065F46',
            }}
          >
            <div>
              <strong>
                {verification.hasConflicts
                  ? 'Conflict / naming difference found — please review and approve each highlighted elevator before sheet pairing.'
                  : `All ${verification.detectedUniqueCount}/${verification.expectedCount} declared elevators matched cleanly on Supply-Line and Customer-Approved G-Sheets.`}
              </strong>
              {verification.countMismatch && (
                <div style={{ marginTop: '4px', fontSize: '12.5px' }}>
                  Count mismatch: expected <strong>{verification.expectedCount}</strong>, detected{' '}
                  <strong>{verification.detectedUniqueCount}</strong> unique elevator(s) on G-Sheets.
                </div>
              )}
            </div>
            {minorDiffItems.length > 0 && (
              <button
                type="button"
                disabled={isAnyActionRunning}
                style={styles.approveAllBtn}
                onClick={handleApproveAllSuggested}
              >
                Approve All Suggested G-Sheet Names ({minorDiffItems.length})
              </button>
            )}
          </div>

          <div style={styles.evidenceRow}>
            {(
              [
                { label: 'Supply-Line G-Sheet Evidence', slotKey: 'sl' as const, scan: verification.slScan },
                {
                  label: 'Customer-Approved G-Sheet Evidence',
                  slotKey: 'approved' as const,
                  scan: verification.approvedScan,
                },
              ]
            ).map(({ label, slotKey, scan }) => (
              <div key={slotKey} style={styles.evidenceBox}>
                <div style={styles.evidenceLabel}>{label}</div>
                {scan && scan.gSheetPages.length > 0 ? (
                  <div style={styles.evidenceChips}>
                    {scan.gSheetPages.map((pg) => (
                      <button
                        key={pg.pageNumber}
                        type="button"
                        style={styles.evidenceCardBtn}
                        onClick={() => onPreviewPage(slotKey, pg.pageNumber)}
                      >
                        <img
                          src={getDwgThumbnailUrl(
                            project.projectId,
                            slotKey,
                            pg.pageNumber,
                            cacheVersion,
                            'normalized'
                          )}
                          alt={`${label} Page ${pg.pageNumber}`}
                          style={styles.evidenceThumb}
                        />
                        <div style={styles.evidenceMeta}>
                          <div style={{ fontWeight: 700, fontSize: '12px', color: '#0F172A' }}>
                            p.{pg.pageNumber} — {pg.sheetCode || 'G-Sheet'}
                          </div>
                          <div style={{ fontSize: '11px', color: '#475569' }}>
                            {pg.detectedElevators.length > 0
                              ? pg.detectedElevators
                                  .map((id) =>
                                    pg.sapByElevator[id]
                                      ? `${id} (${pg.sapByElevator[id]})`
                                      : id
                                  )
                                  .join(', ')
                              : 'No lifts read'}
                          </div>
                        </div>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div style={{ fontSize: '12px', color: '#B45309' }}>
                    {scan?.warnings?.[0] || 'No G-Sheet detected in this CAD bundle.'}
                  </div>
                )}
              </div>
            ))}
          </div>

          <div style={styles.tableCard}>
            <table style={styles.table}>
              <thead>
                <tr>
                  <th style={styles.th}>Your Entered Name</th>
                  <th style={styles.th}>SL G-Sheet Detected</th>
                  <th style={styles.th}>Approved G-Sheet Detected</th>
                  <th style={styles.th}>Status</th>
                  <th style={styles.th}>Action / Approval</th>
                </tr>
              </thead>
              <tbody>
                {verification.items.map((item) => {
                  const draft = drafts[item.itemId] ?? {
                    decision: item.userDecision,
                    customName: item.suggestedCanonicalId ?? item.declaredName ?? '',
                    linkedScannedName: item.candidateOptions[0] ?? '',
                    editingCustom: false,
                  };
                  const dec = draft.decision;
                  return (
                    <tr key={item.itemId} style={styles.tr}>
                      <td style={styles.td}>
                        <strong>{item.declaredName ?? '—'}</strong>
                        <div style={styles.reasonText}>{item.diffReason}</div>
                      </td>
                      <td style={styles.td}>
                        {item.slDetectedName ? (
                          <div>
                            <strong>{item.slDetectedName}</strong>
                            <div style={styles.metaChip}>
                              {item.slPageNumbers.length > 0
                                ? `p.${item.slPageNumbers.join(', ')}`
                                : ''}
                              {item.slSapNumber ? ` • SAP ${item.slSapNumber}` : ''}
                            </div>
                          </div>
                        ) : (
                          <span style={{ color: '#94A3B8' }}>Not detected</span>
                        )}
                      </td>
                      <td style={styles.td}>
                        {item.approvedDetectedName ? (
                          <div>
                            <strong>{item.approvedDetectedName}</strong>
                            <div style={styles.metaChip}>
                              {item.approvedPageNumbers.length > 0
                                ? `p.${item.approvedPageNumbers.join(', ')}`
                                : ''}
                              {item.approvedSapNumber ? ` • SAP ${item.approvedSapNumber}` : ''}
                            </div>
                          </div>
                        ) : (
                          <span style={{ color: '#94A3B8' }}>Not detected</span>
                        )}
                      </td>
                      <td style={styles.td}>{renderStatusPill(item)}</td>
                      <td style={styles.td}>
                        {item.matchStatus === 'EXACT_MATCH' ? (
                          <span style={{ color: '#059669', fontWeight: 700, fontSize: '12.5px' }}>
                            ✓ Matched ({item.resolvedCanonicalId || item.suggestedCanonicalId})
                          </span>
                        ) : item.matchStatus === 'MINOR_DIFF_MATCH' ||
                          item.matchStatus === 'PARTIAL_PDF_MATCH' ? (
                          <div style={styles.btnStack}>
                            <div style={styles.btnGroup}>
                              {item.suggestedCanonicalId && (
                                <button
                                  type="button"
                                  disabled={isAnyActionRunning}
                                  style={
                                    dec === 'APPROVED_SCANNED'
                                      ? styles.choiceActive
                                      : styles.choiceBtn
                                  }
                                  onClick={() =>
                                    setRowDraft(item.itemId, {
                                      decision: 'APPROVED_SCANNED',
                                      editingCustom: false,
                                    })
                                  }
                                >
                                  ✓ Approve {item.suggestedCanonicalId}
                                </button>
                              )}
                              {item.declaredName && (
                                <button
                                  type="button"
                                  disabled={isAnyActionRunning}
                                  style={
                                    dec === 'KEEP_DECLARED'
                                      ? styles.choiceActive
                                      : styles.choiceBtn
                                  }
                                  onClick={() =>
                                    setRowDraft(item.itemId, {
                                      decision: 'KEEP_DECLARED',
                                      editingCustom: false,
                                    })
                                  }
                                >
                                  Keep &ldquo;{item.declaredName}&rdquo;
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={isAnyActionRunning}
                                style={
                                  dec === 'CUSTOM_NAME' ? styles.choiceActive : styles.choiceBtn
                                }
                                onClick={() =>
                                  setRowDraft(item.itemId, {
                                    decision: 'CUSTOM_NAME',
                                    editingCustom: true,
                                  })
                                }
                              >
                                Custom
                              </button>
                              <button
                                type="button"
                                disabled={isAnyActionRunning}
                                style={
                                  dec === 'EXCLUDED' ? styles.choiceExclude : styles.choiceBtn
                                }
                                onClick={() =>
                                  setRowDraft(item.itemId, {
                                    decision: 'EXCLUDED',
                                    editingCustom: false,
                                  })
                                }
                              >
                                Exclude
                              </button>
                            </div>
                            {(draft.editingCustom || dec === 'CUSTOM_NAME') && (
                              <input
                                type="text"
                                maxLength={32}
                                disabled={isAnyActionRunning}
                                value={draft.customName}
                                placeholder="Enter canonical lift ID"
                                onChange={(e) =>
                                  setRowDraft(item.itemId, {
                                    decision: 'CUSTOM_NAME',
                                    customName: e.target.value,
                                  })
                                }
                                style={styles.inlineInput}
                              />
                            )}
                          </div>
                        ) : item.matchStatus === 'AMBIGUOUS_CONFLICT' ||
                          item.matchStatus === 'MISSING_IN_GSHEET' ? (
                          <div style={styles.btnStack}>
                            {item.candidateOptions.length > 0 && (
                              <select
                                disabled={isAnyActionRunning}
                                value={dec === 'MANUAL_LINK' ? draft.linkedScannedName : ''}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setDrafts((prev) => {
                                    const prevLinked = prev[item.itemId]?.linkedScannedName ?? '';
                                    const next: Record<string, LocalRowDraft> = {
                                      ...prev,
                                      [item.itemId]: {
                                        decision: val ? 'MANUAL_LINK' : 'KEEP_DECLARED',
                                        customName: prev[item.itemId]?.customName ?? '',
                                        linkedScannedName: val,
                                        editingCustom: false,
                                      },
                                    };
                                    for (const other of verification.items) {
                                      if (other.matchStatus !== 'EXTRA_IN_GSHEET') continue;
                                      const otherId = other.suggestedCanonicalId?.toUpperCase() ?? '';
                                      if (prevLinked && otherId === prevLinked.toUpperCase() && (!val || otherId !== val.toUpperCase())) {
                                        next[other.itemId] = {
                                          decision: 'APPROVED_SCANNED',
                                          customName: prev[other.itemId]?.customName ?? other.suggestedCanonicalId ?? '',
                                          linkedScannedName: prev[other.itemId]?.linkedScannedName ?? '',
                                          editingCustom: false,
                                        };
                                      }
                                      if (val && otherId === val.toUpperCase()) {
                                        next[other.itemId] = {
                                          decision: 'EXCLUDED',
                                          customName:
                                            prev[other.itemId]?.customName ??
                                            other.suggestedCanonicalId ??
                                            '',
                                          linkedScannedName:
                                            prev[other.itemId]?.linkedScannedName ?? '',
                                          editingCustom: false,
                                        };
                                      }
                                    }
                                    return next;
                                  });
                                }}
                                style={styles.inlineInput}
                              >
                                <option value="">Link to scanned lift...</option>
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
                                  disabled={isAnyActionRunning}
                                  style={
                                    dec === 'KEEP_DECLARED'
                                      ? styles.choiceActive
                                      : styles.choiceBtn
                                  }
                                  onClick={() =>
                                    setRowDraft(item.itemId, { decision: 'KEEP_DECLARED' })
                                  }
                                >
                                  Keep Declared
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={isAnyActionRunning}
                                style={
                                  dec === 'EXCLUDED' ? styles.choiceExclude : styles.choiceBtn
                                }
                                onClick={() =>
                                  setRowDraft(item.itemId, { decision: 'EXCLUDED' })
                                }
                              >
                                Exclude
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div style={styles.btnGroup}>
                            <button
                              type="button"
                              disabled={isAnyActionRunning}
                              style={
                                dec === 'APPROVED_SCANNED'
                                  ? styles.choiceActive
                                  : styles.choiceBtn
                              }
                              onClick={() =>
                                setRowDraft(item.itemId, { decision: 'APPROVED_SCANNED' })
                              }
                            >
                              Include &ldquo;{item.suggestedCanonicalId}&rdquo;
                            </button>
                            <button
                              type="button"
                              disabled={isAnyActionRunning}
                              style={
                                dec === 'EXCLUDED' ? styles.choiceExclude : styles.choiceBtn
                              }
                              onClick={() =>
                                setRowDraft(item.itemId, { decision: 'EXCLUDED' })
                              }
                            >
                              Ignore / Exclude
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div style={styles.footerBar}>
            <button
              type="button"
              disabled={isAnyActionRunning}
              style={styles.secondaryBtn}
              onClick={onScanGSheets}
            >
              Re-Scan G-Sheets
            </button>
            <button
              type="button"
              disabled={isAnyActionRunning || unresolvedCount > 0}
              style={{
                ...styles.primaryBtn,
                opacity: isAnyActionRunning || unresolvedCount > 0 ? 0.55 : 1,
                cursor:
                  isAnyActionRunning || unresolvedCount > 0 ? 'not-allowed' : 'pointer',
              }}
              onClick={() => void handleSubmitConfirm()}
            >
              {isConfirmingRoster || isDiscoveringAndProposing
                ? 'Confirming & Mapping Sheets...'
                : unresolvedCount > 0
                  ? `Resolve ${unresolvedCount} remaining conflict(s)`
                  : 'Confirm Elevators & Map All Sheets →'}
            </button>
          </div>
        </>
      )}
    </DwgWizardLayout>
  );
};

const styles: Record<string, React.CSSProperties> = {
  emptyCard: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #E2E8F0',
    borderRadius: '14px',
    padding: '36px 28px',
    textAlign: 'center',
  },
  emptyTitle: {
    margin: '0 0 8px 0',
    fontSize: '18px',
    fontWeight: 700,
    color: '#0F172A',
  },
  emptyText: {
    margin: '0 auto 20px auto',
    maxWidth: '520px',
    fontSize: '13.5px',
    color: '#64748B',
    lineHeight: 1.5,
  },
  emptyActions: {
    display: 'flex',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: '10px',
  },
  banner: {
    border: '1px solid',
    borderRadius: '10px',
    padding: '14px 18px',
    fontSize: '13px',
    display: 'flex',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '12px',
    marginBottom: '16px',
  },
  approveAllBtn: {
    backgroundColor: '#059669',
    border: 'none',
    color: '#FFFFFF',
    fontSize: '12px',
    fontWeight: 700,
    padding: '7px 14px',
    borderRadius: '7px',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  },
  evidenceRow: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
    gap: '12px',
    marginBottom: '16px',
  },
  evidenceBox: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #E2E8F0',
    borderRadius: '10px',
    padding: '12px 14px',
  },
  evidenceLabel: {
    fontSize: '11.5px',
    fontWeight: 700,
    color: '#475569',
    textTransform: 'uppercase',
    letterSpacing: '0.03em',
    marginBottom: '8px',
  },
  evidenceChips: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '8px',
  },
  evidenceCardBtn: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    backgroundColor: '#F8FAFC',
    border: '1px solid #CBD5E1',
    borderRadius: '8px',
    padding: '6px 10px 6px 6px',
    cursor: 'pointer',
    textAlign: 'left',
  },
  evidenceThumb: {
    width: '52px',
    height: '38px',
    objectFit: 'cover',
    borderRadius: '4px',
    border: '1px solid #E2E8F0',
  },
  evidenceMeta: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
  },
  tableCard: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #E2E8F0',
    borderRadius: '12px',
    overflowX: 'auto',
  },
  table: {
    width: '100%',
    borderCollapse: 'collapse',
    fontSize: '13px',
  },
  th: {
    textAlign: 'left',
    padding: '11px 14px',
    fontSize: '11.5px',
    fontWeight: 700,
    color: '#475569',
    backgroundColor: '#F8FAFC',
    borderBottom: '1px solid #E2E8F0',
    whiteSpace: 'nowrap',
  },
  tr: {
    borderBottom: '1px solid #F1F5F9',
  },
  td: {
    padding: '12px 14px',
    verticalAlign: 'top',
    color: '#0F172A',
  },
  reasonText: {
    fontSize: '11.5px',
    color: '#64748B',
    marginTop: '3px',
    maxWidth: '280px',
    lineHeight: 1.4,
  },
  metaChip: {
    fontSize: '11px',
    color: '#64748B',
    marginTop: '2px',
  },
  btnStack: {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
  },
  btnGroup: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '6px',
  },
  choiceBtn: {
    backgroundColor: '#F8FAFC',
    border: '1px solid #CBD5E1',
    color: '#334155',
    fontSize: '11.5px',
    fontWeight: 600,
    padding: '5px 10px',
    borderRadius: '6px',
    cursor: 'pointer',
  },
  choiceActive: {
    backgroundColor: '#0055D4',
    border: '1px solid #0055D4',
    color: '#FFFFFF',
    fontSize: '11.5px',
    fontWeight: 700,
    padding: '5px 10px',
    borderRadius: '6px',
    cursor: 'pointer',
  },
  choiceExclude: {
    backgroundColor: '#DC2626',
    border: '1px solid #DC2626',
    color: '#FFFFFF',
    fontSize: '11.5px',
    fontWeight: 700,
    padding: '5px 10px',
    borderRadius: '6px',
    cursor: 'pointer',
  },
  inlineInput: {
    height: '30px',
    padding: '0 8px',
    fontSize: '12px',
    borderRadius: '6px',
    border: '1px solid #CBD5E1',
    maxWidth: '210px',
  },
  footerBar: {
    marginTop: '18px',
    backgroundColor: '#FFFFFF',
    border: '1px solid #E2E8F0',
    borderRadius: '12px',
    padding: '14px 18px',
    display: 'flex',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '12px',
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
  ghostBtn: {
    backgroundColor: '#F8FAFC',
    border: '1px dashed #94A3B8',
    color: '#475569',
    fontSize: '12.5px',
    fontWeight: 600,
    padding: '9px 14px',
    borderRadius: '8px',
    cursor: 'pointer',
  },
};
