import React, { useEffect, useMemo, useRef, useState } from 'react';
import { getGadThumbnailUrl } from '../../../services/gadApi.js';
import type {
  GadActionSummaryBucket,
  GadActionSummaryItem,
  GadElevatorComparisonRow,
  GadProjectActionSummary,
  GadProjectComparisonResult,
  GadProjectWorkspace,
  GadRowVerifyDecision,
} from '../../../types/gad.js';
import {
  ActionSummaryFilterOptions,
  groupElevatorSummaries,
} from '../../../utils/actionSummaryEmail.js';
import { gadMs2DashboardStyles as baseStyles } from './GadMs2Dashboard.styles.js';
import type { ProofViewerRequest } from './Ms2FindingCard.js';

export type GadMs2ProjectLike = Pick<
  GadProjectWorkspace,
  | 'projectId'
  | 'projectName'
  | 'towerOrScope'
  | 'referenceNo'
  | 'stage'
  | 'ms2Verdict'
  | 'findingCounts'
> & {
  files?: {
    slPdf?: GadProjectWorkspace['files']['slPdf'];
    approvedPdf?: GadProjectWorkspace['files']['approvedPdf'];
    slDwg?: { sourceLabel?: string } | null;
    approvedDwg?: { sourceLabel?: string } | null;
  };
};

export interface ActionSummaryViewProps {
  project: GadMs2ProjectLike;
  results: GadProjectComparisonResult;
  actionSummary: GadProjectActionSummary;
  cacheVersion: string;
  onOpenProofViewer: (request: ProofViewerRequest) => void;
  onVerifyRow: (
    rowId: string,
    input: {
      decision: GadRowVerifyDecision;
      correctedSlValue?: string | null;
      correctedApprovedValue?: string | null;
      comment?: string;
    }
  ) => Promise<void>;
  onSignOffFinding?: (
    findingId: string,
    input: {
      decision: 'CONFIRMED_SL_IMPACT' | 'CONFIRMED_LOCAL_ONLY' | 'FLAGGED_CUSTOMER_CLARIFICATION';
      comment?: string;
    }
  ) => Promise<void>;
  onOpenEmailModal: (initialOptions: ActionSummaryFilterOptions) => void;
  getThumbnailUrl?: typeof getGadThumbnailUrl;
  getOverlayUrl?: (slPageNumber: number, approvedPageNumber: number) => string;
  isCadMode?: boolean;
}

const SUBSECTION_META: Array<{
  bucket: GadActionSummaryBucket;
  heading: string;
  dotColor: string;
  pillBg: string;
  pillBorder: string;
  pillColor: string;
}> = [
  {
    bucket: 'SL_CHANGE',
    heading: 'Changes Required in SL Drawings',
    dotColor: '#DC2626',
    pillBg: '#FEF2F2',
    pillBorder: '#FECACA',
    pillColor: '#B91C1C',
  },
  {
    bucket: 'MISSING_VALUE',
    heading: 'Missing / Not Detected Values',
    dotColor: '#64748B',
    pillBg: '#F1F5F9',
    pillBorder: '#CBD5E1',
    pillColor: '#475569',
  },
  {
    bucket: 'NEEDS_VERIFICATION',
    heading: 'Drawing Alerts',
    dotColor: '#D97706',
    pillBg: '#FFFBEB',
    pillBorder: '#FDE68A',
    pillColor: '#B45309',
  },
  {
    bucket: 'LOCAL_NOTE',
    heading: 'Local Construction Notes',
    dotColor: '#2563EB',
    pillBg: '#EFF6FF',
    pillBorder: '#BFDBFE',
    pillColor: '#1E40AF',
  },
];

export const ActionSummaryView: React.FC<ActionSummaryViewProps> = ({
  project,
  results,
  actionSummary,
  cacheVersion,
  onOpenProofViewer,
  onVerifyRow,
  onSignOffFinding,
  onOpenEmailModal,
  getThumbnailUrl = getGadThumbnailUrl,
  getOverlayUrl,
  isCadMode,
}) => {
  const resolvedCadMode = isCadMode ?? Boolean(getOverlayUrl);
  const [includeMissing, setIncludeMissing] = useState<boolean>(true);
  const [includeVerification, setIncludeVerification] = useState<boolean>(false);
  const [includeLocalNotes, setIncludeLocalNotes] = useState<boolean>(false);
  const [groupIdenticalLifts, setGroupIdenticalLifts] = useState<boolean>(true);
  const [selectedElevator, setSelectedElevator] = useState<string>('ALL');
  const [expandedVerificationGroups, setExpandedVerificationGroups] = useState<
    Record<string, boolean>
  >({});

  useEffect(() => {
    if (
      selectedElevator !== 'ALL' &&
      !actionSummary.elevators.some((elev) => elev.elevatorId === selectedElevator)
    ) {
      setSelectedElevator('ALL');
    }
  }, [actionSummary.elevators, selectedElevator]);

  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [draftSlVal, setDraftSlVal] = useState<string>('');
  const [draftAppVal, setDraftAppVal] = useState<string>('');
  const [draftComment, setDraftComment] = useState<string>('');
  const [savingItemId, setSavingItemId] = useState<string | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const editingItemIdRef = useRef<string | null>(null);
  editingItemIdRef.current = editingItemId;

  const filterOptions: ActionSummaryFilterOptions = useMemo(
    () => ({
      includeMissing,
      includeVerification,
      includeLocalNotes,
      groupIdenticalLifts,
      selectedElevatorId: selectedElevator,
    }),
    [includeMissing, includeVerification, includeLocalNotes, groupIdenticalLifts, selectedElevator]
  );

  const rowLookup = useMemo(() => {
    const map = new Map<string, GadElevatorComparisonRow>();
    for (const tbl of results.elevatorTables ?? []) {
      for (const row of tbl.rows) {
        map.set(row.rowId, row);
      }
    }
    return map;
  }, [results.elevatorTables]);

  const grouped = useMemo(
    () => groupElevatorSummaries(actionSummary, filterOptions),
    [actionSummary, filterOptions]
  );

  const visibleGroups = useMemo(() => {
    if (selectedElevator === 'ALL') return grouped.groups;
    return grouped.groups.filter((g) => g.elevatorIds.includes(selectedElevator));
  }, [grouped.groups, selectedElevator]);

  const visibleCleanIds = useMemo(() => {
    if (selectedElevator === 'ALL') return grouped.cleanElevatorIds;
    return grouped.cleanElevatorIds.filter((id) => id === selectedElevator);
  }, [grouped.cleanElevatorIds, selectedElevator]);

  const visibleProjectWideItems = useMemo(() => {
    return selectedElevator === 'ALL' ? grouped.projectWideItems : [];
  }, [grouped.projectWideItems, selectedElevator]);

  const handleOpenProof = (item: GadActionSummaryItem) => {
    const leftPane = item.slPageNumber
      ? {
          label: `Supply-Line ${item.slSheetCode ?? ''} (p.${item.slPageNumber})`,
          src: getThumbnailUrl(
            project.projectId,
            'sl',
            item.slPageNumber,
            cacheVersion,
            'hires'
          ),
          altSrc: getThumbnailUrl(
            project.projectId,
            'sl',
            item.slPageNumber,
            cacheVersion,
            'normalized'
          ),
          altLabel: resolvedCadMode
            ? `Standard CAD Preview (p.${item.slPageNumber})`
            : `Normalized Scan (p.${item.slPageNumber})`,
        }
      : null;

    const rightPane = item.approvedPageNumber
      ? {
          label: `Customer-Approved ${item.approvedSheetCode ?? ''} (p.${item.approvedPageNumber})`,
          src: getThumbnailUrl(
            project.projectId,
            'approved',
            item.approvedPageNumber,
            cacheVersion,
            'hires'
          ),
          altSrc: getThumbnailUrl(
            project.projectId,
            'approved',
            item.approvedPageNumber,
            cacheVersion,
            'normalized'
          ),
          altLabel: resolvedCadMode
            ? `Standard CAD Preview (p.${item.approvedPageNumber})`
            : `Normalized Scan (p.${item.approvedPageNumber})`,
        }
      : null;

    if (!leftPane && !rightPane) return;

    const overlayPane =
      item.slPageNumber !== null && item.approvedPageNumber !== null && getOverlayUrl
        ? {
            label: 'CAD Diff Overlay',
            src: getOverlayUrl(item.slPageNumber, item.approvedPageNumber),
          }
        : null;

    const liftLabel = item.elevatorId === 'PROJECT_WIDE' ? 'Project-Wide' : item.elevatorId;
    onOpenProofViewer({
      title: `${liftLabel} — ${item.parameterLabel}`,
      subtitle: `SL: ${item.slValue ?? '—'} vs Approved: ${item.approvedValue ?? '—'}`,
      leftPane,
      rightPane,
      overlayPane,
      initialFocusPane: leftPane && rightPane ? 'split' : leftPane ? 'left' : 'right',
    });
  };

  const openInlineEditor = (item: GadActionSummaryItem) => {
    if (!item.linkedRowId || savingItemId !== null) return;
    if (editingItemId === item.itemId) {
      setEditingItemId(null);
      setVerifyError(null);
      return;
    }
    const backingRow = rowLookup.get(item.linkedRowId);
    setEditingItemId(item.itemId);
    setDraftSlVal(backingRow?.override?.correctedSlValue ?? backingRow?.slValue ?? item.slValue ?? '');
    setDraftAppVal(
      backingRow?.override?.correctedApprovedValue ??
        backingRow?.approvedValue ??
        item.approvedValue ??
        ''
    );
    setDraftComment(backingRow?.override?.comment ?? '');
    setVerifyError(null);
  };

  const handleSaveVerification = async (
    item: GadActionSummaryItem,
    decision: GadRowVerifyDecision
  ) => {
    if (!item.linkedRowId) return;
    const backingRow = rowLookup.get(item.linkedRowId);
    const origSl = (backingRow?.slValue ?? item.slValue ?? '').trim();
    const origApp = (backingRow?.approvedValue ?? item.approvedValue ?? '').trim();

    const nextSl =
      draftSlVal.trim() && draftSlVal.trim() !== origSl ? draftSlVal.trim() : null;
    const nextApp =
      draftAppVal.trim() && draftAppVal.trim() !== origApp ? draftAppVal.trim() : null;

    setVerifyError(null);
    setSavingItemId(item.itemId);
    const settlingId = item.itemId;
    try {
      await onVerifyRow(item.linkedRowId, {
        decision,
        correctedSlValue: nextSl,
        correctedApprovedValue: nextApp,
        comment: draftComment.trim(),
      });
      if (editingItemIdRef.current === settlingId) {
        setEditingItemId(null);
      }
    } catch (err) {
      if (editingItemIdRef.current === settlingId) {
        setVerifyError(err instanceof Error ? err.message : 'Failed to save verification.');
      }
    } finally {
      setSavingItemId((prev) => (prev === settlingId ? null : prev));
    }
  };

  const renderItemList = (
    items: GadActionSummaryItem[],
    isGroupedCard: boolean,
    scopeKey: string
  ) => {
    return SUBSECTION_META.map((sub) => {
      const subItems = items.filter((item) => item.bucket === sub.bucket);
      if (subItems.length === 0) return null;

      const isCollapsibleVerification = sub.bucket === 'NEEDS_VERIFICATION';
      const isExpanded = !isCollapsibleVerification || Boolean(expandedVerificationGroups[scopeKey]);

      return (
        <div key={sub.bucket} style={localStyles.subsectionBlock}>
          {isCollapsibleVerification ? (
            <div style={localStyles.collapsedVerifyRow}>
              <div style={localStyles.collapsedVerifyLeft}>
                <span
                  style={{
                    ...localStyles.accentDot,
                    backgroundColor: sub.dotColor,
                  }}
                />
                <span style={localStyles.collapsedVerifyText}>
                  <strong>
                    {subItems.length}{' '}
                    {subItems.length === 1 ? 'drawing alert' : 'drawing alerts'}
                  </strong>
                </span>
              </div>
              <button
                type="button"
                onClick={() =>
                  setExpandedVerificationGroups((prev) => ({
                    ...prev,
                    [scopeKey]: !prev[scopeKey],
                  }))
                }
                style={localStyles.toggleDetailsBtn}
              >
                {isExpanded ? 'Hide details' : 'Show details'}
              </button>
            </div>
          ) : (
            <div style={localStyles.subsectionHeader}>
              <span
                style={{
                  ...localStyles.accentDot,
                  backgroundColor: sub.dotColor,
                }}
              />
              <span
                style={{
                  ...localStyles.subsectionHeadingPill,
                  backgroundColor: sub.pillBg,
                  borderColor: sub.pillBorder,
                  color: sub.pillColor,
                }}
              >
                {sub.heading} ({subItems.length})
              </span>
            </div>
          )}

          {isExpanded && (
            <ol style={localStyles.sentenceList}>
              {subItems.map((item) => {
                const hasProof = item.slPageNumber !== null || item.approvedPageNumber !== null;
                const isEditing = editingItemId === item.itemId;
                const isSaving = savingItemId === item.itemId;
                const sheetBadge = item.approvedSheetCode ?? item.slSheetCode;
                const hasValuePair = Boolean(item.slValue || item.approvedValue);
                const appChipStyle =
                  item.bucket === 'SL_CHANGE'
                    ? localStyles.diffChipSl
                    : item.bucket === 'LOCAL_NOTE'
                      ? localStyles.diffChipLocal
                      : item.bucket === 'NEEDS_VERIFICATION'
                        ? localStyles.diffChipVerify
                        : localStyles.diffChipNeutral;

                return (
                  <li key={item.itemId} style={localStyles.sentenceListItem}>
                    <div style={localStyles.sentenceRow}>
                      <div style={localStyles.itemContentCol}>
                        <div style={localStyles.itemHeaderLine}>
                          <strong style={localStyles.itemParamLabel}>{item.parameterLabel}</strong>
                          {sheetBadge && (
                            <span style={localStyles.sheetTagBadge}>{sheetBadge}</span>
                          )}
                        </div>
                        {hasValuePair && (
                          <div style={localStyles.diffChipsRow}>
                            <span style={localStyles.diffChipNeutral}>
                              SL: {item.slValue ?? '—'}
                            </span>
                            <span style={localStyles.diffArrow}>→</span>
                            <span style={appChipStyle}>
                              Approved: {item.approvedValue ?? '—'}
                            </span>
                          </div>
                        )}
                        <span style={localStyles.sentenceTextSecondary}>{item.sentence}</span>
                      </div>

                      <div style={localStyles.itemActions}>
                        {hasProof && (
                          <button
                            type="button"
                            onClick={() => handleOpenProof(item)}
                            style={localStyles.proofBtn}
                          >
                            View Proof
                          </button>
                        )}
                        {item.linkedRowId !== null ? (
                          <button
                            type="button"
                            disabled={savingItemId !== null}
                            onClick={() => openInlineEditor(item)}
                            style={{
                              ...localStyles.verifyBtn,
                              ...(isEditing ? localStyles.verifyBtnActive : {}),
                              ...(savingItemId !== null
                                ? { opacity: 0.55, cursor: 'not-allowed' }
                                : {}),
                            }}
                          >
                            {isEditing ? 'Close' : 'Verify / Edit'}
                          </button>
                        ) : (
                          item.linkedFindingId !== null &&
                          onSignOffFinding && (
                            <>
                              <button
                                type="button"
                                disabled={savingItemId !== null}
                                onClick={() => {
                                  const fid = item.linkedFindingId!;
                                  setSavingItemId(item.itemId);
                                  setVerifyError(null);
                                  void onSignOffFinding(fid, {
                                    decision: 'CONFIRMED_SL_IMPACT',
                                    comment: 'Confirmed from Action Summary',
                                  })
                                    .catch((err) => {
                                      setVerifyError(
                                        err instanceof Error ? err.message : 'Failed to save sign-off.'
                                      );
                                    })
                                    .finally(() => {
                                      setSavingItemId((prev) => (prev === item.itemId ? null : prev));
                                    });
                                }}
                                style={{
                                  ...localStyles.verifyBtn,
                                  ...(savingItemId !== null
                                    ? { opacity: 0.55, cursor: 'not-allowed' }
                                    : {}),
                                }}
                              >
                                {savingItemId === item.itemId ? 'Saving...' : 'Confirm SL Impact'}
                              </button>
                              <button
                                type="button"
                                disabled={savingItemId !== null}
                                onClick={() => {
                                  const fid = item.linkedFindingId!;
                                  setSavingItemId(item.itemId);
                                  setVerifyError(null);
                                  void onSignOffFinding(fid, {
                                    decision: 'CONFIRMED_LOCAL_ONLY',
                                    comment: 'Marked local/non-blocking from Action Summary',
                                  })
                                    .catch((err) => {
                                      setVerifyError(
                                        err instanceof Error ? err.message : 'Failed to save sign-off.'
                                      );
                                    })
                                    .finally(() => {
                                      setSavingItemId((prev) => (prev === item.itemId ? null : prev));
                                    });
                                }}
                                style={{
                                  ...localStyles.proofBtn,
                                  ...(savingItemId !== null
                                    ? { opacity: 0.55, cursor: 'not-allowed' }
                                    : {}),
                                }}
                              >
                                Mark Local Note
                              </button>
                            </>
                          )
                        )}
                      </div>
                    </div>

                    {isEditing && item.linkedRowId !== null && (
                      <div style={localStyles.inlineEditor}>
                        <div style={localStyles.editorTitle}>
                          {resolvedCadMode
                            ? 'Inline Verification & Value Correction — '
                            : 'Inline Verification & OCR Correction — '}
                          <strong>
                            {item.elevatorId} · {item.parameterLabel}
                          </strong>
                          {isGroupedCard && (
                            <span style={localStyles.groupedEditHint}>
                              {' '}
                              (Applies to primary row {item.elevatorId})
                            </span>
                          )}
                        </div>

                        {verifyError && (
                          <div style={baseStyles.exportErrorBox} role="alert">
                            <span>{verifyError}</span>
                          </div>
                        )}

                        <div style={localStyles.editorInputsRow}>
                          <label style={localStyles.inputGroup}>
                            <span style={localStyles.inputLabel}>
                              Corrected SL Value (optional)
                            </span>
                            <input
                              type="text"
                              value={draftSlVal}
                              onChange={(e) => setDraftSlVal(e.target.value)}
                              style={localStyles.textInput}
                              placeholder={item.slValue ?? 'Enter corrected SL value'}
                            />
                          </label>
                          <label style={localStyles.inputGroup}>
                            <span style={localStyles.inputLabel}>
                              Corrected Approved Value (optional)
                            </span>
                            <input
                              type="text"
                              value={draftAppVal}
                              onChange={(e) => setDraftAppVal(e.target.value)}
                              style={localStyles.textInput}
                              placeholder={item.approvedValue ?? 'Enter corrected Approved value'}
                            />
                          </label>
                          <label style={{ ...localStyles.inputGroup, flex: '2 1 220px' }}>
                            <span style={localStyles.inputLabel}>Engineer Note</span>
                            <input
                              type="text"
                              value={draftComment}
                              onChange={(e) => setDraftComment(e.target.value)}
                              style={localStyles.textInput}
                              placeholder="e.g., Confirmed on hi-res sheet crop"
                            />
                          </label>
                        </div>

                        <div style={localStyles.editorActionsRow}>
                          <button
                            type="button"
                            disabled={isSaving}
                            onClick={() =>
                              void handleSaveVerification(item, 'CONFIRMED_MATCH_OCR_CORRECTED')
                            }
                            style={localStyles.confirmMatchBtn}
                          >
                            {isSaving
                              ? 'Saving...'
                              : resolvedCadMode
                                ? 'Confirm Match'
                                : 'Confirm Match (OCR Corrected)'}
                          </button>
                          <button
                            type="button"
                            disabled={isSaving}
                            onClick={() => void handleSaveVerification(item, 'CONFIRMED_SL_IMPACT')}
                            style={localStyles.confirmSlBtn}
                          >
                            Confirm SL Impact
                          </button>
                          <button
                            type="button"
                            disabled={isSaving}
                            onClick={() => void handleSaveVerification(item, 'CONFIRMED_LOCAL_ONLY')}
                            style={localStyles.confirmLocalBtn}
                          >
                            Confirm Local Only
                          </button>
                          <button
                            type="button"
                            disabled={isSaving}
                            onClick={() => {
                              setEditingItemId(null);
                              setVerifyError(null);
                            }}
                            style={localStyles.cancelBtn}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      );
    });
  };

  const hiddenVerifyNotice =
    !includeVerification && actionSummary.totals.needsVerification > 0
      ? `${actionSummary.totals.needsVerification} drawing alert(s)`
      : null;

  return (
    <div style={localStyles.container}>
      {/* Top Controls Bar */}
      <div style={localStyles.controlsBar}>
        <div style={localStyles.togglesCluster}>
          <label style={localStyles.toggleLabel}>
            <input
              type="checkbox"
              checked={includeMissing}
              onChange={(e) => setIncludeMissing(e.target.checked)}
            />
            <span>Include Missing Values</span>
            <span style={localStyles.neutralBadge}>{actionSummary.totals.missingValues}</span>
          </label>

          <label style={localStyles.toggleLabel}>
            <input
              type="checkbox"
              checked={includeVerification}
              onChange={(e) => setIncludeVerification(e.target.checked)}
            />
            <span>Include Needs Verification</span>
            <span
              style={
                actionSummary.totals.needsVerification > 0
                  ? localStyles.amberBadge
                  : localStyles.neutralBadge
              }
            >
              {actionSummary.totals.needsVerification}
            </span>
          </label>

          <label style={localStyles.toggleLabel}>
            <input
              type="checkbox"
              checked={includeLocalNotes}
              onChange={(e) => setIncludeLocalNotes(e.target.checked)}
            />
            <span>Include Local Construction Notes</span>
            <span style={localStyles.neutralBadge}>{actionSummary.totals.localNotes}</span>
          </label>

          <label style={localStyles.toggleLabel}>
            <input
              type="checkbox"
              checked={groupIdenticalLifts}
              onChange={(e) => setGroupIdenticalLifts(e.target.checked)}
            />
            <span>Group identical lifts</span>
          </label>
        </div>

        <div style={localStyles.rightControls}>
          {hiddenVerifyNotice && (
            <span style={localStyles.headerStatusPill} role="status">
              {actionSummary.totals.needsVerification} pending verification
            </span>
          )}
          <select
            aria-label="Filter Action Summary by Elevator"
            value={selectedElevator}
            onChange={(e) => setSelectedElevator(e.target.value)}
            style={baseStyles.select}
          >
            <option value="ALL">All Elevators ({actionSummary.elevators.length})</option>
            {actionSummary.elevators.map((elev) => (
              <option key={elev.elevatorId} value={elev.elevatorId}>
                {elev.elevatorId}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => onOpenEmailModal(filterOptions)}
            style={baseStyles.exportPrimaryBtn}
          >
            Preview &amp; Copy Supply Line Email
          </button>
        </div>
      </div>

      {/* Clean Elevators Strip */}
      {visibleCleanIds.length > 0 && (
        <div style={localStyles.cleanStrip} role="status">
          <span style={localStyles.cleanIcon}>✓</span>
          <span>
            <strong>
              No changes required ({visibleCleanIds.length}{' '}
              {visibleCleanIds.length === 1 ? 'lift' : 'lifts'}):
            </strong>{' '}
            {visibleCleanIds.join(', ')}
          </span>
        </div>
      )}

      {/* Alerts-only Elevators Strip (never mislabeled as clean) */}
      {grouped.verificationOnlyElevatorIds.length > 0 && (
        <div
          style={{
            ...localStyles.cleanStrip,
            backgroundColor: '#FFFBEB',
            borderColor: '#FDE68A',
            color: '#92400E',
          }}
          role="status"
        >
          <span>⚠</span>
          <span>
            <strong>
              Drawing alerts only ({grouped.verificationOnlyElevatorIds.length}{' '}
              {grouped.verificationOnlyElevatorIds.length === 1 ? 'lift' : 'lifts'}):
            </strong>{' '}
            {grouped.verificationOnlyElevatorIds.join(', ')} — enable &quot;Include Needs
            Verification&quot; to inspect alerts.
          </span>
        </div>
      )}

      {/* Per-Elevator / Grouped Summary Cards */}
      {visibleGroups.length === 0 && visibleProjectWideItems.length === 0 ? (
        <div style={baseStyles.emptyState}>
          <div>No Supply-Line changes or missing values remain under the active filters.</div>
        </div>
      ) : (
        <div style={localStyles.cardsList}>
          {visibleGroups.map((group) => (
            <article key={group.groupKey} style={localStyles.elevatorCard}>
              <div style={localStyles.cardHeader}>
                <div style={localStyles.cardTitleCluster}>
                  <h3 style={localStyles.cardTitle}>{group.headerLabel}</h3>
                  {group.elevatorIds.length === 1 && group.inheritedFrom && (
                    <span style={baseStyles.similarBadge}>
                      Similar To {group.inheritedFrom}
                    </span>
                  )}
                </div>

                <div style={localStyles.countPills}>
                  {group.counts.slChanges > 0 && (
                    <span style={localStyles.slPill}>
                      {group.counts.slChanges} SL {group.counts.slChanges === 1 ? 'Change' : 'Changes'}
                    </span>
                  )}
                  {group.counts.missingValues > 0 && (
                    <span style={localStyles.missingPill}>
                      {group.counts.missingValues} Missing
                    </span>
                  )}
                  {group.counts.needsVerification > 0 && (
                    <span style={localStyles.verifyPill}>
                      {group.counts.needsVerification} Needs Verification
                    </span>
                  )}
                  {group.counts.localNotes > 0 && (
                    <span style={localStyles.localPill}>
                      {group.counts.localNotes} Local {group.counts.localNotes === 1 ? 'Note' : 'Notes'}
                    </span>
                  )}
                </div>
              </div>

              {renderItemList(group.items, group.elevatorIds.length > 1, group.groupKey)}
            </article>
          ))}

          {visibleProjectWideItems.length > 0 && (
            <article style={localStyles.elevatorCard}>
              <div style={localStyles.cardHeader}>
                <div style={localStyles.cardTitleCluster}>
                  <h3 style={localStyles.cardTitle}>Project-Wide Drawing Notes</h3>
                  <span style={baseStyles.layerBadge}>Unmatched Sheets &amp; Fleet Notes</span>
                </div>
              </div>
              {renderItemList(visibleProjectWideItems, false, 'PROJECT_WIDE')}
            </article>
          )}
        </div>
      )}
    </div>
  );
};

const localStyles: Record<string, React.CSSProperties> = {
  container: {
    display: 'flex',
    flexDirection: 'column',
    gap: '14px',
  },
  controlsBar: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: '12px',
    backgroundColor: '#FFFFFF',
    border: '1px solid #E2E8F0',
    borderRadius: '10px',
    padding: '12px 14px',
  },
  togglesCluster: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '14px',
    alignItems: 'center',
  },
  toggleLabel: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    fontSize: '13px',
    fontWeight: 600,
    color: '#1E293B',
    cursor: 'pointer',
  },
  neutralBadge: {
    fontSize: '11px',
    fontWeight: 700,
    padding: '1px 7px',
    borderRadius: '999px',
    backgroundColor: '#F1F5F9',
    color: '#475569',
    border: '1px solid #CBD5E1',
  },
  amberBadge: {
    fontSize: '11px',
    fontWeight: 700,
    padding: '1px 7px',
    borderRadius: '999px',
    backgroundColor: '#FFFBEB',
    color: '#B45309',
    border: '1px solid #FCD34D',
  },
  rightControls: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    flexWrap: 'wrap',
  },
  cleanStrip: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    padding: '10px 14px',
    borderRadius: '10px',
    backgroundColor: '#ECFDF5',
    border: '1px solid #A7F3D0',
    color: '#065F46',
    fontSize: '13px',
  },
  cleanIcon: {
    fontWeight: 800,
    fontSize: '14px',
  },
  hiddenVerifyHint: {
    marginTop: '8px',
    fontSize: '13px',
    fontWeight: 600,
    color: '#B45309',
  },
  cardsList: {
    display: 'flex',
    flexDirection: 'column',
    gap: '14px',
  },
  elevatorCard: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #E2E8F0',
    borderRadius: '12px',
    padding: '16px',
    display: 'flex',
    flexDirection: 'column',
    gap: '14px',
  },
  cardHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: '10px',
    borderBottom: '1px solid #F1F5F9',
    paddingBottom: '10px',
  },
  cardTitleCluster: {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: '8px',
  },
  cardTitle: {
    margin: 0,
    fontSize: '16px',
    fontWeight: 700,
    color: '#0F172A',
  },
  countPills: {
    display: 'flex',
    gap: '6px',
    flexWrap: 'wrap',
  },
  slPill: {
    fontSize: '11px',
    fontWeight: 700,
    padding: '2px 9px',
    borderRadius: '999px',
    backgroundColor: '#FEF2F2',
    border: '1px solid #FECACA',
    color: '#B91C1C',
  },
  missingPill: {
    fontSize: '11px',
    fontWeight: 700,
    padding: '2px 9px',
    borderRadius: '999px',
    backgroundColor: '#F1F5F9',
    border: '1px solid #CBD5E1',
    color: '#475569',
  },
  verifyPill: {
    fontSize: '11px',
    fontWeight: 700,
    padding: '2px 9px',
    borderRadius: '999px',
    backgroundColor: '#FFFBEB',
    border: '1px solid #FDE68A',
    color: '#B45309',
  },
  localPill: {
    fontSize: '11px',
    fontWeight: 700,
    padding: '2px 9px',
    borderRadius: '999px',
    backgroundColor: '#EFF6FF',
    border: '1px solid #BFDBFE',
    color: '#1E40AF',
  },
  subsectionBlock: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
  },
  subsectionHeader: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
  },
  accentDot: {
    width: '8px',
    height: '8px',
    borderRadius: '999px',
    display: 'inline-block',
    flexShrink: 0,
  },
  subsectionHeadingPill: {
    fontSize: '12px',
    fontWeight: 700,
    padding: '2px 10px',
    borderRadius: '999px',
    borderWidth: '1px',
    borderStyle: 'solid',
  },
  sentenceList: {
    margin: 0,
    paddingLeft: '22px',
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
  },
  sentenceListItem: {
    fontSize: '13px',
    color: '#0F172A',
    lineHeight: 1.5,
  },
  sentenceRow: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: '12px',
    flexWrap: 'wrap',
  },
  sentenceText: {
    flex: '1 1 380px',
    color: '#1E293B',
  },
  headerStatusPill: {
    fontSize: '11.5px',
    fontWeight: 700,
    padding: '4px 10px',
    borderRadius: '999px',
    backgroundColor: '#FFFBEB',
    border: '1px solid #FDE68A',
    color: '#B45309',
    whiteSpace: 'nowrap',
  },
  collapsedVerifyRow: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '10px',
    padding: '8px 12px',
    borderRadius: '8px',
    backgroundColor: '#FFFBEB',
    border: '1px solid #FDE68A',
  },
  collapsedVerifyLeft: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
  },
  collapsedVerifyText: {
    fontSize: '12.5px',
    color: '#92400E',
  },
  toggleDetailsBtn: {
    padding: '4px 10px',
    borderRadius: '6px',
    border: '1px solid #F59E0B',
    backgroundColor: '#FFFFFF',
    color: '#B45309',
    fontSize: '12px',
    fontWeight: 600,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  },
  itemContentCol: {
    flex: '1 1 380px',
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
  },
  itemHeaderLine: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    flexWrap: 'wrap',
  },
  itemParamLabel: {
    fontSize: '13.5px',
    fontWeight: 700,
    color: '#0F172A',
  },
  sheetTagBadge: {
    fontSize: '11px',
    fontWeight: 700,
    padding: '1px 7px',
    borderRadius: '999px',
    backgroundColor: '#F1F5F9',
    border: '1px solid #CBD5E1',
    color: '#475569',
  },
  diffChipsRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    flexWrap: 'wrap',
  },
  diffArrow: {
    fontSize: '12px',
    fontWeight: 700,
    color: '#64748B',
  },
  diffChipNeutral: {
    fontSize: '12px',
    fontWeight: 600,
    padding: '2px 8px',
    borderRadius: '6px',
    backgroundColor: '#F8FAFC',
    border: '1px solid #CBD5E1',
    color: '#334155',
  },
  diffChipSl: {
    fontSize: '12px',
    fontWeight: 700,
    padding: '2px 8px',
    borderRadius: '6px',
    backgroundColor: '#FEF2F2',
    border: '1px solid #FECACA',
    color: '#B91C1C',
  },
  diffChipLocal: {
    fontSize: '12px',
    fontWeight: 700,
    padding: '2px 8px',
    borderRadius: '6px',
    backgroundColor: '#EFF6FF',
    border: '1px solid #BFDBFE',
    color: '#1E40AF',
  },
  diffChipVerify: {
    fontSize: '12px',
    fontWeight: 700,
    padding: '2px 8px',
    borderRadius: '6px',
    backgroundColor: '#FFFBEB',
    border: '1px solid #FDE68A',
    color: '#B45309',
  },
  sentenceTextSecondary: {
    fontSize: '12px',
    color: '#64748B',
    lineHeight: 1.4,
  },
  itemActions: {
    display: 'flex',
    gap: '6px',
    flexShrink: 0,
  },
  proofBtn: {
    padding: '4px 9px',
    borderRadius: '6px',
    border: '1px solid #BFDBFE',
    backgroundColor: '#EFF6FF',
    color: '#1D4ED8',
    fontSize: '12px',
    fontWeight: 600,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  },
  verifyBtn: {
    padding: '4px 9px',
    borderRadius: '6px',
    border: '1px solid #CBD5E1',
    backgroundColor: '#FFFFFF',
    color: '#0F172A',
    fontSize: '12px',
    fontWeight: 600,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  },
  verifyBtnActive: {
    backgroundColor: '#0F172A',
    borderColor: '#0F172A',
    color: '#FFFFFF',
  },
  inlineEditor: {
    marginTop: '8px',
    padding: '10px 12px',
    borderRadius: '8px',
    backgroundColor: '#F8FAFC',
    border: '1px solid #CBD5E1',
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
  },
  editorTitle: {
    fontSize: '12px',
    color: '#1E293B',
  },
  groupedEditHint: {
    color: '#64748B',
    fontWeight: 500,
  },
  editorInputsRow: {
    display: 'flex',
    gap: '10px',
    flexWrap: 'wrap',
  },
  inputGroup: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    flex: '1 1 160px',
  },
  inputLabel: {
    fontSize: '11px',
    fontWeight: 600,
    color: '#475569',
  },
  textInput: {
    padding: '6px 9px',
    borderRadius: '6px',
    border: '1px solid #CBD5E1',
    fontSize: '12px',
    backgroundColor: '#FFFFFF',
    color: '#0F172A',
  },
  editorActionsRow: {
    display: 'flex',
    gap: '8px',
    flexWrap: 'wrap',
  },
  confirmMatchBtn: {
    padding: '6px 12px',
    borderRadius: '6px',
    border: 'none',
    backgroundColor: '#059669',
    color: '#FFFFFF',
    fontSize: '12px',
    fontWeight: 600,
    cursor: 'pointer',
  },
  confirmSlBtn: {
    padding: '6px 12px',
    borderRadius: '6px',
    border: 'none',
    backgroundColor: '#DC2626',
    color: '#FFFFFF',
    fontSize: '12px',
    fontWeight: 600,
    cursor: 'pointer',
  },
  confirmLocalBtn: {
    padding: '6px 12px',
    borderRadius: '6px',
    border: '1px solid #94A3B8',
    backgroundColor: '#FFFFFF',
    color: '#1E293B',
    fontSize: '12px',
    fontWeight: 600,
    cursor: 'pointer',
  },
  cancelBtn: {
    padding: '6px 10px',
    borderRadius: '6px',
    border: 'none',
    backgroundColor: 'transparent',
    color: '#64748B',
    fontSize: '12px',
    fontWeight: 600,
    cursor: 'pointer',
  },
};
