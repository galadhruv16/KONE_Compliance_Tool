import React, { useEffect, useMemo, useRef, useState } from 'react';
import { getGadThumbnailUrl } from '../../../services/gadApi.js';
import type {
  GadElevatorComparisonRow,
  GadElevatorComparisonTable,
  GadRowVerifyDecision,
  GadTableRowSection,
  GadTableRowStatus,
} from '../../../types/gad.js';
import { gadMs2DashboardStyles as baseStyles } from './GadMs2Dashboard.styles.js';
import type { ProofViewerRequest } from './Ms2FindingCard.js';

export interface ElevatorComparisonTableViewProps {
  projectId: string;
  cacheVersion: string;
  tables: GadElevatorComparisonTable[];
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
  getThumbnailUrl?: typeof getGadThumbnailUrl;
  getOverlayUrl?: (slPageNumber: number, approvedPageNumber: number) => string;
  isCadMode?: boolean;
}

const SECTION_LABELS: Record<GadTableRowSection, string> = {
  G_SHEET_CORE: 'G-Sheet Core Specs',
  STRUCTURAL_DIM: 'Structural & Shaft Dims',
  MSL_ITEMS: 'M/S/L Interior & COP',
};

const STATUS_BADGE: Record<
  GadTableRowStatus,
  { label: string; bg: string; border: string; color: string }
> = {
  MATCH: { label: 'MATCH', bg: '#ECFDF5', border: '#A7F3D0', color: '#047857' },
  MISMATCH: { label: 'MISMATCH', bg: '#FEF2F2', border: '#FECACA', color: '#B91C1C' },
  VERIFY: { label: 'VERIFY', bg: '#FFFBEB', border: '#FDE68A', color: '#B45309' },
  MISSING: { label: 'MISSING', bg: '#F1F5F9', border: '#CBD5E1', color: '#475569' },
};

const DECISION_LABELS: Record<GadRowVerifyDecision, string> = {
  CONFIRMED_MATCH_OCR_CORRECTED: 'Confirmed Match (OCR Corrected)',
  CONFIRMED_SL_IMPACT: 'Confirmed SL Impact',
  CONFIRMED_LOCAL_ONLY: 'Confirmed Local / Non-Blocking',
};

export const ElevatorComparisonTableView: React.FC<ElevatorComparisonTableViewProps> = ({
  projectId,
  cacheVersion,
  tables,
  onOpenProofViewer,
  onVerifyRow,
  getThumbnailUrl = getGadThumbnailUrl,
  getOverlayUrl,
  isCadMode,
}) => {
  const resolvedCadMode = isCadMode ?? Boolean(getOverlayUrl);
  const [selectedElevator, setSelectedElevator] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | GadTableRowStatus>('ALL');
  const [sectionFilter, setSectionFilter] = useState<'ALL' | GadTableRowSection>('ALL');

  useEffect(() => {
    if (
      selectedElevator !== 'ALL' &&
      !tables.some((t) => t.elevatorId === selectedElevator)
    ) {
      setSelectedElevator('ALL');
    }
  }, [tables, selectedElevator]);

  const [editingRowId, setEditingRowId] = useState<string | null>(null);
  const [draftSlVal, setDraftSlVal] = useState<string>('');
  const [draftAppVal, setDraftAppVal] = useState<string>('');
  const [draftComment, setDraftComment] = useState<string>('');
  const [savingRowId, setSavingRowId] = useState<string | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);
  const editingRowIdRef = useRef<string | null>(null);
  editingRowIdRef.current = editingRowId;

  const hasMslRows = useMemo(
    () => tables.some((t) => t.rows.some((r) => r.section === 'MSL_ITEMS')),
    [tables]
  );

  const visibleTables = useMemo(() => {
    if (selectedElevator === 'ALL') return tables;
    return tables.filter((t) => t.elevatorId === selectedElevator);
  }, [tables, selectedElevator]);

  const scopedRows = useMemo(() => {
    return visibleTables.flatMap((t) =>
      t.rows.filter((r) => sectionFilter === 'ALL' || r.section === sectionFilter)
    );
  }, [visibleTables, sectionFilter]);

  const statusCounts = useMemo(() => {
    let match = 0;
    let mismatch = 0;
    let verify = 0;
    let missing = 0;
    for (const r of scopedRows) {
      if (r.status === 'MATCH') match += 1;
      else if (r.status === 'MISMATCH') mismatch += 1;
      else if (r.status === 'VERIFY') verify += 1;
      else missing += 1;
    }
    return { total: scopedRows.length, match, mismatch, verify, missing };
  }, [scopedRows]);

  const filteredRows = useMemo(() => {
    return scopedRows.filter((r) => statusFilter === 'ALL' || r.status === statusFilter);
  }, [scopedRows, statusFilter]);

  const openEditor = (row: GadElevatorComparisonRow) => {
    if (savingRowId !== null) return;
    if (editingRowId === row.rowId) {
      setEditingRowId(null);
      setRowError(null);
      return;
    }
    setEditingRowId(row.rowId);
    setDraftSlVal(row.override?.correctedSlValue ?? row.slValue ?? '');
    setDraftAppVal(row.override?.correctedApprovedValue ?? row.approvedValue ?? '');
    setDraftComment(row.override?.comment ?? '');
    setRowError(null);
  };

  const handleSaveDecision = async (
    row: GadElevatorComparisonRow,
    decision: GadRowVerifyDecision
  ) => {
    setRowError(null);
    setSavingRowId(row.rowId);
    const settlingId = row.rowId;
    try {
      const nextSl =
        draftSlVal.trim() && draftSlVal.trim() !== (row.slValue ?? '').trim()
          ? draftSlVal.trim()
          : null;
      const nextApp =
        draftAppVal.trim() && draftAppVal.trim() !== (row.approvedValue ?? '').trim()
          ? draftAppVal.trim()
          : null;
      await onVerifyRow(row.rowId, {
        decision,
        correctedSlValue: nextSl,
        correctedApprovedValue: nextApp,
        comment: draftComment.trim(),
      });
      if (editingRowIdRef.current === settlingId) {
        setEditingRowId(null);
      }
    } catch (err) {
      if (editingRowIdRef.current === settlingId) {
        setRowError(err instanceof Error ? err.message : 'Failed to save verification.');
      }
    } finally {
      setSavingRowId((prev) => (prev === settlingId ? null : prev));
    }
  };

  const handleOpenProof = (row: GadElevatorComparisonRow) => {
    const leftPane = row.slPageNumber
      ? {
          label: `Supply-Line ${row.slSheetCode ?? ''} (p.${row.slPageNumber})`,
          src: getThumbnailUrl(projectId, 'sl', row.slPageNumber, cacheVersion, 'hires'),
          altSrc: getThumbnailUrl(
            projectId,
            'sl',
            row.slPageNumber,
            cacheVersion,
            'normalized'
          ),
          altLabel: resolvedCadMode
            ? `Standard CAD Preview (p.${row.slPageNumber})`
            : `Normalized Scan (p.${row.slPageNumber})`,
        }
      : null;

    const rightPane = row.approvedPageNumber
      ? {
          label: `Customer-Approved ${row.approvedSheetCode ?? ''} (p.${row.approvedPageNumber})`,
          src: getThumbnailUrl(
            projectId,
            'approved',
            row.approvedPageNumber,
            cacheVersion,
            'hires'
          ),
          altSrc: getThumbnailUrl(
            projectId,
            'approved',
            row.approvedPageNumber,
            cacheVersion,
            'normalized'
          ),
          altLabel: resolvedCadMode
            ? `Standard CAD Preview (p.${row.approvedPageNumber})`
            : `Normalized Scan (p.${row.approvedPageNumber})`,
        }
      : null;

    if (!leftPane && !rightPane) return;

    const overlayPane =
      row.slPageNumber !== null && row.approvedPageNumber !== null && getOverlayUrl
        ? {
            label: 'CAD Diff Overlay',
            src: getOverlayUrl(row.slPageNumber, row.approvedPageNumber),
          }
        : null;

    onOpenProofViewer({
      title: `${row.elevatorId} — ${row.parameterLabel} (${row.component})`,
      subtitle: `SL: ${row.slValue ?? '—'} vs Approved: ${row.approvedValue ?? '—'}`,
      leftPane,
      rightPane,
      overlayPane,
      initialFocusPane: leftPane && rightPane ? 'split' : leftPane ? 'left' : 'right',
    });
  };

  if (tables.length === 0) {
    return (
      <div style={baseStyles.emptyState}>
        No elevator parameter tables were generated for this comparison run.
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      {/* Elevator Selector Pills */}
      <div style={baseStyles.matrixElevatorBar} role="tablist" aria-label="Filter by Elevator">
        <button
          type="button"
          onClick={() => setSelectedElevator('ALL')}
          style={{
            ...baseStyles.matrixElBtn,
            ...(selectedElevator === 'ALL' ? baseStyles.matrixElBtnActive : {}),
          }}
        >
          All Elevators ({tables.length})
        </button>
        {tables.map((t) => {
          const issues = t.counts.mismatch + t.counts.verify;
          const active = selectedElevator === t.elevatorId;
          return (
            <button
              key={t.elevatorId}
              type="button"
              onClick={() => setSelectedElevator(t.elevatorId)}
              style={{
                ...baseStyles.matrixElBtn,
                ...(active ? baseStyles.matrixElBtnActive : {}),
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
              }}
            >
              <span>{t.elevatorId}</span>
              {t.inheritedFrom && (
                <span style={{ fontSize: '11px', opacity: active ? 0.9 : 0.7 }}>
                  (≈{t.inheritedFrom})
                </span>
              )}
              <span
                style={{
                  fontSize: '11px',
                  fontWeight: 700,
                  padding: '1px 6px',
                  borderRadius: '999px',
                  backgroundColor: active
                    ? 'rgba(255,255,255,0.22)'
                    : issues > 0
                      ? '#FEF2F2'
                      : '#ECFDF5',
                  color: active ? '#FFFFFF' : issues > 0 ? '#B91C1C' : '#047857',
                }}
              >
                {issues > 0 ? `${issues} review` : '✓ 0 diffs'}
              </span>
            </button>
          );
        })}
      </div>

      {/* Status + Section Filter Bar */}
      <div style={localStyles.filterToolbar}>
        <div style={localStyles.pillGroup}>
          {(
            [
              { id: 'ALL', label: `All (${statusCounts.total})` },
              { id: 'MISMATCH', label: `Mismatch (${statusCounts.mismatch})` },
              { id: 'VERIFY', label: `Verify (${statusCounts.verify})` },
              { id: 'MATCH', label: `Match (${statusCounts.match})` },
              { id: 'MISSING', label: `Missing (${statusCounts.missing})` },
            ] as Array<{ id: 'ALL' | GadTableRowStatus; label: string }>
          ).map((pill) => {
            const active = statusFilter === pill.id;
            return (
              <button
                key={pill.id}
                type="button"
                onClick={() => setStatusFilter(pill.id)}
                style={{
                  ...localStyles.filterPill,
                  ...(active ? localStyles.filterPillActive : {}),
                }}
              >
                {pill.label}
              </button>
            );
          })}
        </div>

        <label style={localStyles.sectionLabel}>
          <span>Section:</span>
          <select
            value={sectionFilter}
            onChange={(e) => setSectionFilter(e.target.value as 'ALL' | GadTableRowSection)}
            style={baseStyles.select}
          >
            <option value="ALL">All Sections</option>
            <option value="G_SHEET_CORE">G-Sheet Core Specs</option>
            <option value="STRUCTURAL_DIM">Structural &amp; Shaft Dims</option>
            {hasMslRows && <option value="MSL_ITEMS">M/S/L Interior &amp; COP</option>}
          </select>
        </label>
      </div>

      {/* Main Comparison Table */}
      <div style={baseStyles.matrixWrapper}>
        {filteredRows.length === 0 ? (
          <div style={baseStyles.emptyState}>No rows match the selected filters.</div>
        ) : (
          <div style={baseStyles.tableScroll}>
            <table style={baseStyles.matrixTable}>
              <thead>
                <tr>
                  {selectedElevator === 'ALL' && <th style={baseStyles.th}>Elevator</th>}
                  <th style={baseStyles.th}>Parameter</th>
                  <th style={baseStyles.th}>Component</th>
                  <th style={baseStyles.th}>Source Sheet (SL / App)</th>
                  <th style={baseStyles.th}>SL Value</th>
                  <th style={baseStyles.th}>Approved Value</th>
                  <th style={baseStyles.th}>Status</th>
                  <th style={baseStyles.th}>Crop Proof &amp; Action</th>
                </tr>
              </thead>
              <tbody>
                {filteredRows.map((row) => {
                  const badge = STATUS_BADGE[row.status];
                  const isEditing = editingRowId === row.rowId;
                  const canVerify =
                    row.status === 'MISMATCH' ||
                    row.status === 'VERIFY' ||
                    row.status === 'MISSING' ||
                    Boolean(row.override);
                  const colCount = selectedElevator === 'ALL' ? 8 : 7;

                  return (
                    <React.Fragment key={row.rowId}>
                      <tr
                        style={{
                          backgroundColor:
                            row.status === 'MISMATCH'
                              ? '#FEF2F2'
                              : row.status === 'VERIFY'
                                ? '#FFFBEB'
                                : undefined,
                        }}
                      >
                        {selectedElevator === 'ALL' && (
                          <td style={{ ...baseStyles.td, fontWeight: 700, whiteSpace: 'nowrap' }}>
                            {row.elevatorId}
                          </td>
                        )}
                        <td style={baseStyles.td}>
                          <div style={{ fontWeight: 700, color: '#0F172A' }}>
                            {row.parameterLabel}
                          </div>
                          <div style={{ fontSize: '11px', color: '#64748B' }}>
                            {SECTION_LABELS[row.section]}
                          </div>
                          {row.verificationNote && (
                            <div style={{ fontSize: '11px', color: '#B45309', marginTop: '2px' }}>
                              {row.verificationNote}
                            </div>
                          )}
                          {row.override && (
                            <div style={{ fontSize: '11px', color: '#047857', marginTop: '2px' }}>
                              <strong>{DECISION_LABELS[row.override.decision]}</strong>
                              {row.override.comment ? ` — ${row.override.comment}` : ''}
                            </div>
                          )}
                        </td>
                        <td style={baseStyles.td}>
                          <span style={localStyles.componentChip}>{row.component}</span>
                        </td>
                        <td style={{ ...baseStyles.td, whiteSpace: 'nowrap', color: '#475569' }}>
                          {row.slPageNumber ? `${row.slSheetCode ?? 'SL'} p.${row.slPageNumber}` : '—'}
                          {' / '}
                          {row.approvedPageNumber
                            ? `${row.approvedSheetCode ?? 'App'} p.${row.approvedPageNumber}`
                            : '—'}
                        </td>
                        <td style={{ ...baseStyles.td, fontWeight: 600 }}>
                          {row.slValue ?? '—'}
                        </td>
                        <td style={{ ...baseStyles.td, fontWeight: 600 }}>
                          {row.approvedValue ?? '—'}
                        </td>
                        <td style={{ ...baseStyles.td, whiteSpace: 'nowrap' }}>
                          <span
                            style={{
                              ...localStyles.statusPill,
                              backgroundColor: badge.bg,
                              borderColor: badge.border,
                              color: badge.color,
                            }}
                          >
                            {badge.label}
                          </span>
                        </td>
                        <td style={{ ...baseStyles.td, whiteSpace: 'nowrap' }}>
                          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                            {(row.slPageNumber || row.approvedPageNumber) && (
                              <button
                                type="button"
                                onClick={() => handleOpenProof(row)}
                                style={localStyles.proofBtn}
                              >
                                Inspect Proof
                              </button>
                            )}
                            {canVerify && (
                              <button
                                type="button"
                                disabled={savingRowId !== null}
                                onClick={() => openEditor(row)}
                                style={{
                                  ...localStyles.verifyBtn,
                                  ...(isEditing ? localStyles.verifyBtnActive : {}),
                                  ...(savingRowId !== null
                                    ? { opacity: 0.55, cursor: 'not-allowed' }
                                    : {}),
                                }}
                              >
                                {isEditing
                                  ? 'Close'
                                  : row.override
                                    ? 'Edit Verification'
                                    : 'Verify / Correct'}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>

                      {isEditing && (
                        <tr>
                          <td colSpan={colCount} style={localStyles.editorCell}>
                            <div style={localStyles.editorBox}>
                              <div style={localStyles.editorTitle}>
                                Inline Verification &amp; OCR Correction —{' '}
                                <strong>
                                  {row.elevatorId} · {row.parameterLabel}
                                </strong>
                              </div>

                              {rowError && (
                                <div style={baseStyles.exportErrorBox} role="alert">
                                  <span>{rowError}</span>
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
                                    placeholder={row.slValue ?? 'Enter corrected SL value'}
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
                                    placeholder={row.approvedValue ?? 'Enter corrected Approved value'}
                                  />
                                </label>
                                <label style={{ ...localStyles.inputGroup, flex: '2 1 240px' }}>
                                  <span style={localStyles.inputLabel}>Engineer Note</span>
                                  <input
                                    type="text"
                                    value={draftComment}
                                    onChange={(e) => setDraftComment(e.target.value)}
                                    style={localStyles.textInput}
                                    placeholder="e.g., OCR missed leading digit, verified 2400 mm on crop"
                                  />
                                </label>
                              </div>

                              <div style={localStyles.editorActionsRow}>
                                <button
                                  type="button"
                                  disabled={savingRowId === row.rowId}
                                  onClick={() =>
                                    void handleSaveDecision(row, 'CONFIRMED_MATCH_OCR_CORRECTED')
                                  }
                                  style={localStyles.confirmMatchBtn}
                                >
                                  {savingRowId === row.rowId
                                    ? 'Saving...'
                                    : 'Confirm Match (OCR Corrected)'}
                                </button>
                                <button
                                  type="button"
                                  disabled={savingRowId === row.rowId}
                                  onClick={() => void handleSaveDecision(row, 'CONFIRMED_SL_IMPACT')}
                                  style={localStyles.confirmSlBtn}
                                >
                                  Confirm Supply-Line Impact
                                </button>
                                <button
                                  type="button"
                                  disabled={savingRowId === row.rowId}
                                  onClick={() => void handleSaveDecision(row, 'CONFIRMED_LOCAL_ONLY')}
                                  style={localStyles.confirmLocalBtn}
                                >
                                  Confirm Local / Non-Blocking
                                </button>
                                <button
                                  type="button"
                                  disabled={savingRowId === row.rowId}
                                  onClick={() => {
                                    setEditingRowId(null);
                                    setRowError(null);
                                  }}
                                  style={localStyles.cancelBtn}
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

const localStyles: Record<string, React.CSSProperties> = {
  filterToolbar: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: '10px',
    backgroundColor: '#FFFFFF',
    border: '1px solid #E2E8F0',
    borderRadius: '10px',
    padding: '10px 12px',
  },
  pillGroup: {
    display: 'flex',
    gap: '6px',
    flexWrap: 'wrap',
  },
  filterPill: {
    padding: '5px 10px',
    borderRadius: '999px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: '#CBD5E1',
    backgroundColor: '#F8FAFC',
    color: '#334155',
    fontSize: '12px',
    fontWeight: 600,
    cursor: 'pointer',
  },
  filterPillActive: {
    backgroundColor: '#0F172A',
    borderColor: '#0F172A',
    color: '#FFFFFF',
  },
  sectionLabel: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    fontSize: '12px',
    fontWeight: 600,
    color: '#475569',
  },
  componentChip: {
    display: 'inline-block',
    fontSize: '11px',
    fontWeight: 600,
    padding: '2px 8px',
    borderRadius: '6px',
    backgroundColor: '#EFF6FF',
    color: '#1E40AF',
    border: '1px solid #DBEAFE',
    whiteSpace: 'nowrap',
  },
  statusPill: {
    display: 'inline-block',
    fontSize: '11px',
    fontWeight: 700,
    padding: '2px 8px',
    borderRadius: '999px',
    borderWidth: '1px',
    borderStyle: 'solid',
    letterSpacing: '0.03em',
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
  },
  verifyBtnActive: {
    backgroundColor: '#0F172A',
    borderColor: '#0F172A',
    color: '#FFFFFF',
  },
  editorCell: {
    padding: '10px 12px',
    backgroundColor: '#F8FAFC',
    borderBottom: '2px solid #CBD5E1',
  },
  editorBox: {
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
  },
  editorTitle: {
    fontSize: '12px',
    color: '#1E293B',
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
