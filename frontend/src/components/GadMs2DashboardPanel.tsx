import React, { useMemo, useState } from 'react';
import {
  downloadGadChecklist,
  GadComparisonFinding,
  GadEngineerSignOff,
  GadFindingLayer,
  GadMs2Classification,
  GadProjectComparisonResult,
  GadProjectWorkspace,
  getGadRedlineCropUrl,
  getGadThumbnailUrl,
} from '../services/gadApi.js';
import {
  HighResProofViewerModal,
  ProofPaneSource,
} from './HighResProofViewerModal.js';

interface GadMs2DashboardPanelProps {
  project: GadProjectWorkspace;
  results: GadProjectComparisonResult;
  cacheVersion: string;
  isRunningCompare: boolean;
  onReRunCompare: () => void;
  onSignOff: (
    findingId: string,
    decision: GadEngineerSignOff['decision'],
    comment: string
  ) => Promise<void>;
}

const CLASSIFICATION_META: Record<
  GadMs2Classification,
  { label: string; bg: string; border: string; text: string }
> = {
  SUPPLY_LINE_IMPACT: {
    label: 'Supply-Line Impact',
    bg: '#FEF2F2',
    border: '#FECACA',
    text: '#B91C1C',
  },
  REQUIRES_ENGINEERING_REVIEW: {
    label: 'Needs Engineering Review',
    bg: '#FFFBEB',
    border: '#FDE68A',
    text: '#B45309',
  },
  LOCAL_CONSTRUCTION_ONLY: {
    label: 'Local Construction Only',
    bg: '#ECFDF5',
    border: '#A7F3D0',
    text: '#047857',
  },
};

const LAYER_LABELS: Record<GadFindingLayer, string> = {
  SPEC_DIMENSION_DIFF: 'Spec & Dimension Diff',
  FLOOR_CHART_DIFF: 'Floor-Chart Diff',
  MARKUP_OR_COVERAGE: 'Markup / Coverage',
};

const DECISION_LABELS: Record<GadEngineerSignOff['decision'], string> = {
  CONFIRMED_SL_IMPACT: 'Confirm SL Impact',
  CONFIRMED_LOCAL_ONLY: 'Confirm Local Only',
  FLAGGED_CUSTOMER_CLARIFICATION: 'Flag Customer Clarification',
};

function effectiveClassOf(f: GadComparisonFinding): GadMs2Classification {
  return f.signOff?.effectiveClassification ?? f.classification;
}

export const GadMs2DashboardPanel: React.FC<GadMs2DashboardPanelProps> = ({
  project,
  results,
  cacheVersion,
  isRunningCompare,
  onReRunCompare,
  onSignOff,
}) => {
  const [activeTab, setActiveTab] = useState<'findings' | 'matrix'>('findings');
  const [classFilter, setClassFilter] = useState<'ALL' | GadMs2Classification>('ALL');
  const [layerFilter, setLayerFilter] = useState<'ALL' | GadFindingLayer>('ALL');
  const [elevatorFilter, setElevatorFilter] = useState<string>('ALL');
  const [signOffFilter, setSignOffFilter] = useState<'ALL' | 'PENDING' | 'SIGNED_OFF'>('ALL');
  const [selectedMatrixElevator, setSelectedMatrixElevator] = useState<string>(
    results.floorDiffMatrices[0]?.elevatorId ?? ''
  );

  // Per-finding draft sign-off state
  const [draftDecisions, setDraftDecisions] = useState<
    Record<string, GadEngineerSignOff['decision']>
  >({});
  const [draftComments, setDraftComments] = useState<Record<string, string>>({});
  const [savingFindingId, setSavingFindingId] = useState<string | null>(null);
  const [downloadingFormat, setDownloadingFormat] = useState<'xlsx' | 'csv' | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [proofViewer, setProofViewer] = useState<{
    title: string;
    subtitle?: string;
    leftPane?: ProofPaneSource | null;
    rightPane?: ProofPaneSource | null;
    initialFocusPane?: 'split' | 'left' | 'right';
  } | null>(null);

  const skippedAdminCount = useMemo(() => {
    const slSkipped = project.files.slPdf?.triage?.filter((t) => t.effectiveSkipped).length ?? 0;
    const appSkipped =
      project.files.approvedPdf?.triage?.filter((t) => t.effectiveSkipped).length ?? 0;
    return slSkipped + appSkipped;
  }, [project.files]);

  const elevatorOptions = useMemo(() => {
    const set = new Set<string>(results.hydratedElevators);
    for (const f of results.findings) {
      for (const e of f.elevatorIds) set.add(e);
    }
    return Array.from(set).sort();
  }, [results]);

  const filteredFindings = useMemo(() => {
    return results.findings.filter((f) => {
      if (classFilter !== 'ALL' && effectiveClassOf(f) !== classFilter) return false;
      if (layerFilter !== 'ALL' && f.layer !== layerFilter) return false;
      if (elevatorFilter !== 'ALL' && !f.elevatorIds.includes(elevatorFilter)) return false;
      if (signOffFilter === 'PENDING' && f.signOff) return false;
      if (signOffFilter === 'SIGNED_OFF' && !f.signOff) return false;
      return true;
    });
  }, [results.findings, classFilter, layerFilter, elevatorFilter, signOffFilter]);

  const signedOffCount = useMemo(
    () => results.findings.filter((f) => Boolean(f.signOff)).length,
    [results.findings]
  );

  const activeMatrix = useMemo(() => {
    return (
      results.floorDiffMatrices.find((m) => m.elevatorId === selectedMatrixElevator) ??
      results.floorDiffMatrices[0] ??
      null
    );
  }, [results.floorDiffMatrices, selectedMatrixElevator]);

  const bannerTheme =
    results.ms2Verdict === 'BLOCKED'
      ? {
          bg: '#FEF2F2',
          border: '#FCA5A5',
          titleColor: '#991B1B',
          badgeBg: '#DC2626',
          headline: 'MS2 BLOCKED — Supply-Line Impact Detected',
          sub: 'Engineering sign-off or Supply-Line ECO/change order is required before MS2 release.',
        }
      : results.ms2Verdict === 'REQUIRES_REVIEW'
        ? {
            bg: '#FFFBEB',
            border: '#FCD34D',
            titleColor: '#92400E',
            badgeBg: '#D97706',
            headline: 'NEEDS REVIEW — Pending Engineering Verification',
            sub: 'Resolve flagged items or red-pen markups with engineer sign-off to clear MS2.',
          }
        : {
            bg: '#ECFDF5',
            border: '#6EE7B7',
            titleColor: '#065F46',
            badgeBg: '#059669',
            headline: 'READY FOR MS2 (Local Notes Only)',
            sub: 'No active Supply-Line impacts remain. Local construction notes preserved for field handoff.',
          };

  const handleSaveSignOff = async (finding: GadComparisonFinding) => {
    const decision =
      draftDecisions[finding.findingId] ??
      finding.signOff?.decision ??
      (finding.classification === 'SUPPLY_LINE_IMPACT'
        ? 'CONFIRMED_SL_IMPACT'
        : finding.classification === 'LOCAL_CONSTRUCTION_ONLY'
          ? 'CONFIRMED_LOCAL_ONLY'
          : 'FLAGGED_CUSTOMER_CLARIFICATION');
    const comment = draftComments[finding.findingId] ?? finding.signOff?.comment ?? '';
    setSavingFindingId(finding.findingId);
    try {
      await onSignOff(finding.findingId, decision, comment);
    } finally {
      setSavingFindingId(null);
    }
  };

  const handleExport = async (format: 'xlsx' | 'csv') => {
    setExportError(null);
    setDownloadingFormat(format);
    try {
      await downloadGadChecklist(project.projectId, format);
    } catch (err) {
      setExportError(
        err instanceof Error ? err.message : `Failed to download ${format.toUpperCase()} checklist.`
      );
    } finally {
      setDownloadingFormat(null);
    }
  };

  return (
    <section style={styles.panel} aria-label="MS2 Red-Pen Review Dashboard">
      {/* MS2 Readiness Summary Banner */}
      <div
        style={{
          ...styles.banner,
          backgroundColor: bannerTheme.bg,
          borderColor: bannerTheme.border,
        }}
      >
        <div style={styles.bannerTop}>
          <div>
            <div style={styles.bannerTitleRow}>
              <span style={{ ...styles.verdictPill, backgroundColor: bannerTheme.badgeBg }}>
                {results.ms2Verdict}
              </span>
              <h2 style={{ ...styles.bannerTitle, color: bannerTheme.titleColor }}>
                {bannerTheme.headline}
              </h2>
            </div>
            <p style={styles.bannerSub}>{bannerTheme.sub}</p>
          </div>

          <div style={styles.exportActions}>
            <button
              type="button"
              disabled={downloadingFormat !== null}
              onClick={() => handleExport('xlsx')}
              style={styles.exportPrimaryBtn}
            >
              {downloadingFormat === 'xlsx' ? 'Downloading .xlsx...' : 'Download Excel (.xlsx)'}
            </button>
            <button
              type="button"
              disabled={downloadingFormat !== null}
              onClick={() => handleExport('csv')}
              style={styles.exportSecondaryBtn}
            >
              {downloadingFormat === 'csv' ? 'Downloading .csv...' : 'Download CSV (.csv)'}
            </button>
            <button
              type="button"
              disabled={isRunningCompare}
              onClick={onReRunCompare}
              style={styles.rerunBtn}
            >
              {isRunningCompare ? 'Re-running...' : 'Re-run MS2 Diff'}
            </button>
          </div>
        </div>

        {exportError && (
          <div style={styles.exportErrorBox} role="alert">
            <span>{exportError}</span>
            <button
              type="button"
              onClick={() => setExportError(null)}
              style={styles.exportErrorDismiss}
              aria-label="Dismiss export error"
            >
              Dismiss
            </button>
          </div>
        )}

        <div style={styles.kpiRow}>
          <div style={styles.kpiCard}>
            <span style={styles.kpiLabel}>Supply-Line Impact</span>
            <strong style={{ ...styles.kpiValue, color: '#B91C1C' }}>
              {results.findingCounts.supplyLineImpact}
            </strong>
          </div>
          <div style={styles.kpiCard}>
            <span style={styles.kpiLabel}>Needs Review</span>
            <strong style={{ ...styles.kpiValue, color: '#B45309' }}>
              {results.findingCounts.requiresReview}
            </strong>
          </div>
          <div style={styles.kpiCard}>
            <span style={styles.kpiLabel}>Local Construction Only</span>
            <strong style={{ ...styles.kpiValue, color: '#047857' }}>
              {results.findingCounts.localConstructionOnly}
            </strong>
          </div>
          <div style={styles.kpiCard}>
            <span style={styles.kpiLabel}>Signed Off</span>
            <strong style={styles.kpiValue}>
              {signedOffCount} / {results.findings.length}
            </strong>
          </div>
          <div style={styles.kpiCard}>
            <span style={styles.kpiLabel}>Hydrated Lifts</span>
            <strong style={styles.kpiValue}>{results.hydratedElevators.length}</strong>
          </div>
          <div style={styles.kpiCard}>
            <span style={styles.kpiLabel}>Skipped Admin Pages</span>
            <strong style={styles.kpiValue}>{skippedAdminCount}</strong>
          </div>
        </div>

        {results.similarToExpansions.length > 0 && (
          <div style={styles.similarNotice}>
            <strong>Similar-To Inheritance Audit:</strong>{' '}
            {results.similarToExpansions.map((s) => s.note).join(' • ')}
          </div>
        )}
      </div>

      {/* View Switcher Tabs */}
      <div style={styles.tabsRow}>
        <button
          type="button"
          onClick={() => setActiveTab('findings')}
          style={{
            ...styles.tabBtn,
            ...(activeTab === 'findings' ? styles.tabBtnActive : {}),
          }}
        >
          Findings &amp; Visual Proof Cards ({filteredFindings.length})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('matrix')}
          style={{
            ...styles.tabBtn,
            ...(activeTab === 'matrix' ? styles.tabBtnActive : {}),
          }}
        >
          Floor-Chart Diff Matrix ({results.floorDiffMatrices.length} lifts)
        </button>
      </div>

      {activeTab === 'findings' ? (
        <div>
          {/* Filters */}
          <div style={styles.filtersBar}>
            <label style={styles.filterGroup}>
              <span style={styles.filterLabel}>Classification</span>
              <select
                value={classFilter}
                onChange={(e) => setClassFilter(e.target.value as 'ALL' | GadMs2Classification)}
                style={styles.select}
              >
                <option value="ALL">All Classifications</option>
                <option value="SUPPLY_LINE_IMPACT">Supply-Line Impact</option>
                <option value="REQUIRES_ENGINEERING_REVIEW">Needs Engineering Review</option>
                <option value="LOCAL_CONSTRUCTION_ONLY">Local Construction Only</option>
              </select>
            </label>

            <label style={styles.filterGroup}>
              <span style={styles.filterLabel}>Diff Layer</span>
              <select
                value={layerFilter}
                onChange={(e) => setLayerFilter(e.target.value as 'ALL' | GadFindingLayer)}
                style={styles.select}
              >
                <option value="ALL">All Layers</option>
                <option value="SPEC_DIMENSION_DIFF">Spec &amp; Dimension Diff</option>
                <option value="FLOOR_CHART_DIFF">Floor-Chart Diff</option>
                <option value="MARKUP_OR_COVERAGE">Markup / Coverage</option>
              </select>
            </label>

            <label style={styles.filterGroup}>
              <span style={styles.filterLabel}>Elevator</span>
              <select
                value={elevatorFilter}
                onChange={(e) => setElevatorFilter(e.target.value)}
                style={styles.select}
              >
                <option value="ALL">All Elevators ({elevatorOptions.length})</option>
                {elevatorOptions.map((el) => (
                  <option key={el} value={el}>
                    {el}
                  </option>
                ))}
              </select>
            </label>

            <label style={styles.filterGroup}>
              <span style={styles.filterLabel}>Sign-Off Status</span>
              <select
                value={signOffFilter}
                onChange={(e) =>
                  setSignOffFilter(e.target.value as 'ALL' | 'PENDING' | 'SIGNED_OFF')
                }
                style={styles.select}
              >
                <option value="ALL">All Statuses</option>
                <option value="PENDING">Pending Sign-Off</option>
                <option value="SIGNED_OFF">Signed Off</option>
              </select>
            </label>
          </div>

          {filteredFindings.length === 0 ? (
            <div style={styles.emptyState}>
              No findings match the selected filters.
            </div>
          ) : (
            <div style={styles.cardsGrid}>
              {filteredFindings.map((finding) => {
                const effClass = effectiveClassOf(finding);
                const meta = CLASSIFICATION_META[effClass];
                const currentDecision =
                  draftDecisions[finding.findingId] ??
                  finding.signOff?.decision ??
                  (finding.classification === 'SUPPLY_LINE_IMPACT'
                    ? 'CONFIRMED_SL_IMPACT'
                    : finding.classification === 'LOCAL_CONSTRUCTION_ONLY'
                      ? 'CONFIRMED_LOCAL_ONLY'
                      : 'FLAGGED_CUSTOMER_CLARIFICATION');
                const currentComment =
                  draftComments[finding.findingId] ?? finding.signOff?.comment ?? '';
                const isSaving = savingFindingId === finding.findingId;

                const slHiResPageUrl = finding.slPageNumber
                  ? getGadThumbnailUrl(
                      project.projectId,
                      'sl',
                      finding.slPageNumber,
                      cacheVersion,
                      'hires'
                    )
                  : null;
                const appHiResPageUrl = finding.approvedPageNumber
                  ? getGadThumbnailUrl(
                      project.projectId,
                      'approved',
                      finding.approvedPageNumber,
                      cacheVersion,
                      'hires'
                    )
                  : null;

                const slImgSrc = finding.slCropFilename
                  ? getGadRedlineCropUrl(project.projectId, finding.slCropFilename, cacheVersion)
                  : slHiResPageUrl;

                const appImgSrc = finding.approvedCropFilename
                  ? getGadRedlineCropUrl(
                      project.projectId,
                      finding.approvedCropFilename,
                      cacheVersion
                    )
                  : appHiResPageUrl;

                const openFindingProofViewer = (focusPane: 'split' | 'left' | 'right') => {
                  const leftPane: ProofPaneSource | null = slImgSrc
                    ? {
                        label: `Supply-Line${finding.slPageNumber ? ` (p.${finding.slPageNumber})` : ''}`,
                        src: slImgSrc,
                        ...(finding.slCropFilename && slHiResPageUrl
                          ? {
                              altSrc: slHiResPageUrl,
                              altLabel: `Supply-Line Full Hi-Res Sheet (p.${finding.slPageNumber})`,
                            }
                          : {}),
                      }
                    : null;
                  const rightPane: ProofPaneSource | null = appImgSrc
                    ? {
                        label: `Customer-Approved${finding.approvedPageNumber ? ` (p.${finding.approvedPageNumber})` : ''}`,
                        src: appImgSrc,
                        ...(finding.approvedCropFilename && appHiResPageUrl
                          ? {
                              altSrc: appHiResPageUrl,
                              altLabel: `Customer-Approved Full Hi-Res Sheet (p.${finding.approvedPageNumber})`,
                            }
                          : {}),
                      }
                    : null;
                  setProofViewer({
                    title: `${finding.findingId.toUpperCase()} — ${finding.title}`,
                    subtitle: `Sheet ${finding.sheetCode ?? finding.sheetCategory} • SL p.${finding.slPageNumber ?? '—'} vs Approved p.${finding.approvedPageNumber ?? '—'}`,
                    leftPane,
                    rightPane,
                    initialFocusPane: focusPane,
                  });
                };

                return (
                  <article key={finding.findingId} style={styles.findingCard}>
                    <div style={styles.cardHeader}>
                      <div style={styles.cardBadges}>
                        <span
                          style={{
                            ...styles.classBadge,
                            backgroundColor: meta.bg,
                            borderColor: meta.border,
                            color: meta.text,
                          }}
                        >
                          {meta.label}
                        </span>
                        <span style={styles.layerBadge}>{LAYER_LABELS[finding.layer]}</span>
                        {finding.similarToExpanded && (
                          <span style={styles.similarBadge}>Similar-To Inherited</span>
                        )}
                        {finding.signOff && (
                          <span style={styles.signedOffBadge}>
                            Signed Off: {DECISION_LABELS[finding.signOff.decision]}
                          </span>
                        )}
                      </div>
                      <span style={styles.findingIdText}>{finding.findingId}</span>
                    </div>

                    <h3 style={styles.cardTitle}>{finding.title}</h3>
                    <div style={styles.metaLine}>
                      <span>
                        <strong>Elevators:</strong>{' '}
                        {finding.elevatorIds.length > 0 ? finding.elevatorIds.join(', ') : 'Fleet'}
                      </span>
                      <span>
                        <strong>Sheet:</strong> {finding.sheetCode ?? finding.sheetCategory}
                      </span>
                      <span>
                        <strong>Pages:</strong> SL p.{finding.slPageNumber ?? '—'} vs Approved p.
                        {finding.approvedPageNumber ?? '—'}
                      </span>
                    </div>

                    <p style={styles.rationaleText}>{finding.rationale}</p>

                    {/* Side-by-Side Values */}
                    <div style={styles.compareBoxes}>
                      <div style={styles.valueBox}>
                        <span style={styles.boxLabel}>Supply-Line Baseline</span>
                        <div style={styles.boxValue}>{finding.slValue ?? '—'}</div>
                      </div>
                      <div style={styles.valueBox}>
                        <span style={styles.boxLabel}>Customer-Approved</span>
                        <div style={styles.boxValue}>{finding.approvedValue ?? '—'}</div>
                      </div>
                    </div>

                    {/* Side-by-Side Hi-Res Visual Proof */}
                    {(slImgSrc || appImgSrc) && (
                      <div style={styles.proofSection}>
                        <div style={styles.proofTopRow}>
                          <span style={styles.proofSectionHint}>
                            Hi-Res Sheet &amp; Crop Proof — click either image to zoom &amp; compare side-by-side
                          </span>
                          <button
                            type="button"
                            style={styles.compareZoomBtn}
                            onClick={() => openFindingProofViewer('split')}
                          >
                            Compare Hi-Res Side-by-Side
                          </button>
                        </div>
                        <div style={styles.proofGrid}>
                          <div style={styles.proofPane}>
                            <span style={styles.proofLabel}>
                              SL Visual Proof {finding.slPageNumber ? `(p.${finding.slPageNumber})` : ''}
                            </span>
                            {slImgSrc ? (
                              <img
                                src={slImgSrc}
                                alt={`SL proof for ${finding.findingId}`}
                                loading="lazy"
                                decoding="async"
                                style={styles.proofImg}
                                onClick={() => openFindingProofViewer('split')}
                              />
                            ) : (
                              <div style={styles.noImgBox}>No SL page crop</div>
                            )}
                          </div>
                          <div style={styles.proofPane}>
                            <span style={styles.proofLabel}>
                              Approved Visual Proof{' '}
                              {finding.approvedPageNumber ? `(p.${finding.approvedPageNumber})` : ''}
                            </span>
                            {appImgSrc ? (
                              <img
                                src={appImgSrc}
                                alt={`Approved proof for ${finding.findingId}`}
                                loading="lazy"
                                decoding="async"
                                style={styles.proofImg}
                                onClick={() => openFindingProofViewer('split')}
                              />
                            ) : (
                              <div style={styles.noImgBox}>No Approved page crop</div>
                            )}
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Inline Engineer Sign-Off Controls */}
                    <div style={styles.signOffBox}>
                      <div style={styles.signOffButtons}>
                        {(
                          [
                            'CONFIRMED_SL_IMPACT',
                            'CONFIRMED_LOCAL_ONLY',
                            'FLAGGED_CUSTOMER_CLARIFICATION',
                          ] as const
                        ).map((dec) => {
                          const selected = currentDecision === dec;
                          return (
                            <button
                              key={dec}
                              type="button"
                              onClick={() =>
                                setDraftDecisions((prev) => ({
                                  ...prev,
                                  [finding.findingId]: dec,
                                }))
                              }
                              style={{
                                ...styles.decisionBtn,
                                ...(selected ? styles.decisionBtnActive : {}),
                              }}
                            >
                              {DECISION_LABELS[dec]}
                            </button>
                          );
                        })}
                      </div>

                      <div style={styles.signOffActionRow}>
                        <input
                          type="text"
                          value={currentComment}
                          onChange={(e) =>
                            setDraftComments((prev) => ({
                              ...prev,
                              [finding.findingId]: e.target.value,
                            }))
                          }
                          placeholder="Engineer MS2 verification comment (optional)..."
                          style={styles.commentInput}
                        />
                        <button
                          type="button"
                          disabled={isSaving}
                          onClick={() => void handleSaveSignOff(finding)}
                          style={styles.saveSignOffBtn}
                        >
                          {isSaving ? 'Saving...' : 'Save Sign-Off'}
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        /* Floor-Chart Diff Matrix View */
        <div>
          {results.floorDiffMatrices.length === 0 ? (
            <div style={styles.emptyState}>
              No floor-chart matrices were extracted for this project.
            </div>
          ) : (
            <div>
              <div style={styles.matrixElevatorBar}>
                {results.floorDiffMatrices.map((m) => (
                  <button
                    key={m.elevatorId}
                    type="button"
                    onClick={() => setSelectedMatrixElevator(m.elevatorId)}
                    style={{
                      ...styles.matrixElBtn,
                      ...(activeMatrix?.elevatorId === m.elevatorId ? styles.matrixElBtnActive : {}),
                    }}
                  >
                    {m.elevatorId} ({m.diffCount} diffs)
                  </button>
                ))}
              </div>

              {activeMatrix && (
                <div style={styles.matrixWrapper}>
                  <div style={styles.matrixHeaderInfo}>
                    <strong>Elevator {activeMatrix.elevatorId}</strong> — SL Stops:{' '}
                    {activeMatrix.totalStopsSl} (p.{activeMatrix.slSourcePage ?? '—'}) vs Approved
                    Stops: {activeMatrix.totalStopsApproved} (p.
                    {activeMatrix.approvedSourcePage ?? '—'}) • Diff Rows:{' '}
                    <strong>{activeMatrix.diffCount}</strong>
                  </div>
                  <div style={styles.tableScroll}>
                    <table style={styles.matrixTable}>
                      <thead>
                        <tr>
                          <th style={styles.th}>Floor #</th>
                          <th style={styles.th}>Mark (SL / App)</th>
                          <th style={styles.th}>Side A (SL / App)</th>
                          <th style={styles.th}>Side C (SL / App)</th>
                          <th style={styles.th}>Floor-to-Floor mm</th>
                          <th style={styles.th}>Devices (SL / App)</th>
                          <th style={styles.th}>Diff Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {activeMatrix.rows.map((row, idx) => (
                          <tr
                            key={`${activeMatrix.elevatorId}-${row.floorNo ?? idx}`}
                            style={row.hasDifference ? styles.diffRow : undefined}
                          >
                            <td style={styles.td}>{row.floorNo ?? '—'}</td>
                            <td style={styles.td}>
                              {row.floorMarkSl ?? '—'} / {row.floorMarkApproved ?? '—'}
                            </td>
                            <td style={styles.td}>
                              {row.serviceSideASl ?? '—'} / {row.serviceSideAApproved ?? '—'}
                            </td>
                            <td style={styles.td}>
                              {row.serviceSideCSl ?? '—'} / {row.serviceSideCApproved ?? '—'}
                            </td>
                            <td style={styles.td}>
                              {row.distanceMmSl ?? '—'} / {row.distanceMmApproved ?? '—'}
                            </td>
                            <td style={styles.td}>
                              {(row.devicesSl ?? []).join(', ') || '—'} /{' '}
                              {(row.devicesApproved ?? []).join(', ') || '—'}
                            </td>
                            <td style={styles.td}>
                              {row.hasDifference ? (
                                <span style={styles.diffReasonBadge}>
                                  {row.diffReasons.join('; ') || 'Changed'}
                                </span>
                              ) : (
                                <span style={styles.matchText}>Match</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* High-Res Interactive Proof & Comparison Viewer */}
      {proofViewer && (
        <HighResProofViewerModal
          title={proofViewer.title}
          subtitle={proofViewer.subtitle}
          leftPane={proofViewer.leftPane}
          rightPane={proofViewer.rightPane}
          initialFocusPane={proofViewer.initialFocusPane}
          onClose={() => setProofViewer(null)}
        />
      )}
    </section>
  );
};

const styles: Record<string, React.CSSProperties> = {
  panel: {
    marginTop: '24px',
    marginBottom: '24px',
    display: 'flex',
    flexDirection: 'column',
    gap: '16px',
  },
  banner: {
    border: '1px solid',
    borderRadius: '12px',
    padding: '18px 20px',
    display: 'flex',
    flexDirection: 'column',
    gap: '14px',
  },
  bannerTop: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: '16px',
    flexWrap: 'wrap',
  },
  bannerTitleRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    flexWrap: 'wrap',
  },
  verdictPill: {
    color: '#FFFFFF',
    fontSize: '11px',
    fontWeight: 700,
    padding: '4px 10px',
    borderRadius: '999px',
    letterSpacing: '0.04em',
  },
  bannerTitle: {
    margin: 0,
    fontSize: '18px',
    fontWeight: 700,
  },
  bannerSub: {
    margin: '6px 0 0 0',
    fontSize: '13px',
    color: '#334155',
  },
  exportActions: {
    display: 'flex',
    gap: '8px',
    flexWrap: 'wrap',
    alignItems: 'center',
  },
  exportPrimaryBtn: {
    backgroundColor: '#0055D4',
    color: '#FFFFFF',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: '#0055D4',
    padding: '8px 14px',
    borderRadius: '8px',
    fontSize: '13px',
    fontWeight: 600,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  },
  exportSecondaryBtn: {
    backgroundColor: '#FFFFFF',
    color: '#0F172A',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: '#CBD5E1',
    padding: '8px 14px',
    borderRadius: '8px',
    fontSize: '13px',
    fontWeight: 600,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  },
  exportErrorBox: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '12px',
    padding: '8px 12px',
    borderRadius: '8px',
    backgroundColor: '#FEF2F2',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: '#FECACA',
    color: '#B91C1C',
    fontSize: '12px',
    fontWeight: 600,
  },
  exportErrorDismiss: {
    backgroundColor: '#FFFFFF',
    color: '#991B1B',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: '#FCA5A5',
    borderRadius: '6px',
    padding: '4px 8px',
    fontSize: '11px',
    fontWeight: 600,
    cursor: 'pointer',
  },
  rerunBtn: {
    backgroundColor: '#F8FAFC',
    color: '#334155',
    border: '1px solid #CBD5E1',
    padding: '8px 12px',
    borderRadius: '8px',
    fontSize: '13px',
    fontWeight: 600,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  },
  kpiRow: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
    gap: '10px',
  },
  kpiCard: {
    backgroundColor: 'rgba(255, 255, 255, 0.85)',
    border: '1px solid rgba(15, 23, 42, 0.08)',
    borderRadius: '8px',
    padding: '10px 12px',
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
  },
  kpiLabel: {
    fontSize: '11px',
    color: '#475569',
    fontWeight: 600,
    textTransform: 'uppercase',
  },
  kpiValue: {
    fontSize: '20px',
    fontWeight: 700,
    color: '#0F172A',
  },
  similarNotice: {
    fontSize: '12px',
    color: '#1E293B',
    backgroundColor: 'rgba(255, 255, 255, 0.75)',
    padding: '8px 12px',
    borderRadius: '8px',
    border: '1px solid rgba(15, 23, 42, 0.08)',
  },
  tabsRow: {
    display: 'flex',
    gap: '8px',
    borderBottom: '1px solid #E2E8F0',
    paddingBottom: '8px',
  },
  tabBtn: {
    padding: '8px 14px',
    borderRadius: '8px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'transparent',
    backgroundColor: 'transparent',
    color: '#475569',
    fontSize: '13px',
    fontWeight: 600,
    cursor: 'pointer',
  },
  tabBtnActive: {
    backgroundColor: '#EFF6FF',
    borderColor: '#BFDBFE',
    color: '#1D4ED8',
  },
  filtersBar: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
    gap: '12px',
    marginBottom: '16px',
    backgroundColor: '#FFFFFF',
    border: '1px solid #E2E8F0',
    borderRadius: '10px',
    padding: '12px',
  },
  filterGroup: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
  },
  filterLabel: {
    fontSize: '11px',
    fontWeight: 600,
    color: '#64748B',
    textTransform: 'uppercase',
  },
  select: {
    padding: '7px 10px',
    borderRadius: '6px',
    border: '1px solid #CBD5E1',
    fontSize: '13px',
    color: '#0F172A',
    backgroundColor: '#FFFFFF',
  },
  emptyState: {
    backgroundColor: '#FFFFFF',
    border: '1px dashed #CBD5E1',
    borderRadius: '10px',
    padding: '28px',
    textAlign: 'center',
    color: '#64748B',
    fontSize: '14px',
  },
  cardsGrid: {
    display: 'flex',
    flexDirection: 'column',
    gap: '14px',
  },
  findingCard: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #E2E8F0',
    borderRadius: '12px',
    padding: '16px',
    display: 'flex',
    flexDirection: 'column',
    gap: '12px',
  },
  cardHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '8px',
    flexWrap: 'wrap',
  },
  cardBadges: {
    display: 'flex',
    gap: '6px',
    flexWrap: 'wrap',
    alignItems: 'center',
  },
  classBadge: {
    fontSize: '11px',
    fontWeight: 700,
    padding: '3px 9px',
    borderRadius: '999px',
    border: '1px solid',
  },
  layerBadge: {
    fontSize: '11px',
    fontWeight: 600,
    padding: '3px 8px',
    borderRadius: '6px',
    backgroundColor: '#F1F5F9',
    color: '#334155',
  },
  similarBadge: {
    fontSize: '11px',
    fontWeight: 600,
    padding: '3px 8px',
    borderRadius: '6px',
    backgroundColor: '#EEF2FF',
    color: '#4338CA',
  },
  signedOffBadge: {
    fontSize: '11px',
    fontWeight: 600,
    padding: '3px 8px',
    borderRadius: '6px',
    backgroundColor: '#ECFDF5',
    color: '#065F46',
    border: '1px solid #A7F3D0',
  },
  findingIdText: {
    fontSize: '12px',
    fontFamily: 'monospace',
    color: '#64748B',
  },
  cardTitle: {
    margin: 0,
    fontSize: '15px',
    fontWeight: 700,
    color: '#0F172A',
  },
  metaLine: {
    display: 'flex',
    gap: '16px',
    flexWrap: 'wrap',
    fontSize: '12px',
    color: '#475569',
  },
  rationaleText: {
    margin: 0,
    fontSize: '13px',
    color: '#334155',
    lineHeight: 1.5,
  },
  compareBoxes: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
    gap: '10px',
  },
  valueBox: {
    backgroundColor: '#F8FAFC',
    border: '1px solid #E2E8F0',
    borderRadius: '8px',
    padding: '10px 12px',
  },
  boxLabel: {
    fontSize: '11px',
    fontWeight: 600,
    color: '#64748B',
    textTransform: 'uppercase',
  },
  boxValue: {
    marginTop: '4px',
    fontSize: '13px',
    fontWeight: 600,
    color: '#0F172A',
    wordBreak: 'break-word',
  },
  proofSection: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
  },
  proofTopRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: '8px',
  },
  proofSectionHint: {
    fontSize: '11px',
    color: '#64748B',
    fontWeight: 500,
  },
  compareZoomBtn: {
    backgroundColor: '#EFF6FF',
    border: '1px solid #BFDBFE',
    color: '#0055D4',
    fontSize: '12px',
    fontWeight: 600,
    padding: '5px 10px',
    borderRadius: '6px',
    cursor: 'pointer',
  },
  proofGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
    gap: '10px',
  },
  proofPane: {
    border: '1px solid #E2E8F0',
    borderRadius: '8px',
    padding: '8px',
    backgroundColor: '#F8FAFC',
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
  },
  proofLabel: {
    fontSize: '11px',
    fontWeight: 600,
    color: '#475569',
  },
  proofImg: {
    width: '100%',
    height: '240px',
    objectFit: 'contain',
    borderRadius: '6px',
    backgroundColor: '#FFFFFF',
    cursor: 'zoom-in',
  },
  noImgBox: {
    padding: '24px',
    textAlign: 'center',
    fontSize: '12px',
    color: '#94A3B8',
    backgroundColor: '#FFFFFF',
    borderRadius: '6px',
  },
  signOffBox: {
    borderTop: '1px solid #E2E8F0',
    paddingTop: '12px',
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
  },
  signOffButtons: {
    display: 'flex',
    gap: '8px',
    flexWrap: 'wrap',
  },
  decisionBtn: {
    padding: '6px 10px',
    borderRadius: '6px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: '#CBD5E1',
    backgroundColor: '#FFFFFF',
    color: '#334155',
    fontSize: '12px',
    fontWeight: 600,
    cursor: 'pointer',
  },
  decisionBtnActive: {
    backgroundColor: '#0F172A',
    borderColor: '#0F172A',
    color: '#FFFFFF',
  },
  signOffActionRow: {
    display: 'flex',
    gap: '8px',
    flexWrap: 'wrap',
  },
  commentInput: {
    flex: '1 1 260px',
    padding: '7px 10px',
    borderRadius: '6px',
    border: '1px solid #CBD5E1',
    fontSize: '13px',
  },
  saveSignOffBtn: {
    backgroundColor: '#0055D4',
    color: '#FFFFFF',
    border: 'none',
    borderRadius: '6px',
    padding: '7px 14px',
    fontSize: '13px',
    fontWeight: 600,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  },
  matrixElevatorBar: {
    display: 'flex',
    gap: '8px',
    flexWrap: 'wrap',
    marginBottom: '12px',
  },
  matrixElBtn: {
    padding: '7px 12px',
    borderRadius: '8px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: '#CBD5E1',
    backgroundColor: '#FFFFFF',
    color: '#334155',
    fontSize: '13px',
    fontWeight: 600,
    cursor: 'pointer',
  },
  matrixElBtnActive: {
    backgroundColor: '#0055D4',
    borderColor: '#0055D4',
    color: '#FFFFFF',
  },
  matrixWrapper: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #E2E8F0',
    borderRadius: '12px',
    padding: '14px',
  },
  matrixHeaderInfo: {
    fontSize: '13px',
    color: '#334155',
    marginBottom: '12px',
  },
  tableScroll: {
    overflowX: 'auto',
  },
  matrixTable: {
    width: '100%',
    borderCollapse: 'collapse',
    fontSize: '12px',
  },
  th: {
    textAlign: 'left',
    padding: '8px 10px',
    borderBottom: '2px solid #E2E8F0',
    color: '#475569',
    fontWeight: 700,
    whiteSpace: 'nowrap',
  },
  td: {
    padding: '8px 10px',
    borderBottom: '1px solid #F1F5F9',
    color: '#0F172A',
  },
  diffRow: {
    backgroundColor: '#FEF2F2',
  },
  diffReasonBadge: {
    color: '#B91C1C',
    fontWeight: 600,
  },
  matchText: {
    color: '#047857',
    fontWeight: 600,
  },
};
