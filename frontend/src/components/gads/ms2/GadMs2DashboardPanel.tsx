import React, { useEffect, useMemo, useState } from 'react';
import { downloadGadChecklist, getGadThumbnailUrl } from '../../../services/gadApi.js';
import type { DwgCadSignalsPayload } from '../../../types/dwg.js';
import type {
  GadComparisonFinding,
  GadEngineerSignOff,
  GadFindingLayer,
  GadMs2Classification,
  GadProjectComparisonResult,
  GadRowVerifyDecision,
} from '../../../types/gad.js';
import type { ActionSummaryFilterOptions } from '../../../utils/actionSummaryEmail.js';
import { HighResProofViewerModal } from '../../common/HighResProofViewerModal.js';
import { ActionSummaryView, type GadMs2ProjectLike } from './ActionSummaryView.js';
import { ElevatorComparisonTableView } from './ElevatorComparisonTableView.js';
import { FloorChartDiffMatrixView } from './FloorChartDiffMatrixView.js';
import { gadMs2DashboardStyles as styles } from './GadMs2Dashboard.styles.js';
import { Ms2FindingCard, ProofViewerRequest } from './Ms2FindingCard.js';
import { Ms2VerdictBanner } from './Ms2VerdictBanner.js';
import { SupplyLineEmailModal } from './SupplyLineEmailModal.js';

export type { GadMs2ProjectLike };

export interface GadMs2DashboardPanelProps {
  project: GadMs2ProjectLike;
  results: GadProjectComparisonResult;
  cacheVersion: string;
  isRunningCompare: boolean;
  onReRunCompare: () => void;
  onSignOff: (
    findingId: string,
    decision: GadEngineerSignOff['decision'],
    comment: string
  ) => Promise<void>;
  onVerifyTableRow: (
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
  onDownloadExport?: (format: 'xlsx' | 'csv') => Promise<void>;
  cadSignals?: DwgCadSignalsPayload | null;
  skippedAdminCountOverride?: number;
}

function effectiveClassOf(f: GadComparisonFinding): GadMs2Classification {
  return f.signOff?.effectiveClassification ?? f.classification;
}

type DashboardTab =
  | 'summary'
  | 'table'
  | 'matrix'
  | 'annotations'
  | 'coverage'
  | 'cadSignals'
  | 'findings';

const NOTE_DIFF_META: Record<
  'ADDED_IN_APPROVED' | 'REMOVED_FROM_SL' | 'MODIFIED',
  { label: string; bg: string; border: string; color: string }
> = {
  ADDED_IN_APPROVED: { label: 'Added in Approved', bg: '#EFF6FF', border: '#BFDBFE', color: '#1D4ED8' },
  REMOVED_FROM_SL: { label: 'Removed from SL', bg: '#FEF2F2', border: '#FECACA', color: '#B91C1C' },
  MODIFIED: { label: 'Modified Note', bg: '#FFFBEB', border: '#FDE68A', color: '#B45309' },
};

const MS2_CLASS_BADGE: Record<
  GadMs2Classification,
  { label: string; bg: string; border: string; color: string }
> = {
  SUPPLY_LINE_IMPACT: { label: 'SL Impact', bg: '#FEF2F2', border: '#FECACA', color: '#B91C1C' },
  REQUIRES_ENGINEERING_REVIEW: { label: 'Needs Review', bg: '#FFFBEB', border: '#FDE68A', color: '#B45309' },
  LOCAL_CONSTRUCTION_ONLY: { label: 'Local Only', bg: '#ECFDF5', border: '#A7F3D0', color: '#047857' },
};

export const GadMs2DashboardPanel: React.FC<GadMs2DashboardPanelProps> = ({
  project,
  results,
  cacheVersion,
  isRunningCompare,
  onReRunCompare,
  onSignOff,
  onVerifyTableRow,
  getThumbnailUrl = getGadThumbnailUrl,
  getOverlayUrl,
  onDownloadExport,
  cadSignals = null,
  skippedAdminCountOverride,
}) => {
  const elevatorTables = results.elevatorTables ?? [];
  const hasElevatorTables = elevatorTables.length > 0;
  const actionSummary = results.actionSummary ?? null;
  const supportsActionSummary = Boolean(actionSummary) || hasElevatorTables;

  const [activeTab, setActiveTab] = useState<DashboardTab>(
    supportsActionSummary ? 'summary' : 'findings'
  );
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
  const [signOffError, setSignOffError] = useState<string | null>(null);
  const [downloadingFormat, setDownloadingFormat] = useState<'xlsx' | 'csv' | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [proofViewer, setProofViewer] = useState<ProofViewerRequest | null>(null);
  const [emailModalOptions, setEmailModalOptions] =
    useState<ActionSummaryFilterOptions | null>(null);

  const floorDiffMatrices = results.floorDiffMatrices;

  useEffect(() => {
    setDraftDecisions({});
    setDraftComments({});
    setSignOffError(null);
    setExportError(null);
    setProofViewer(null);
    setEmailModalOptions(null);
  }, [project.projectId, results.version]);

  useEffect(() => {
    setSelectedMatrixElevator((prev) => {
      if (prev && floorDiffMatrices.some((m) => m.elevatorId === prev)) {
        return prev;
      }
      return floorDiffMatrices[0]?.elevatorId ?? '';
    });
  }, [floorDiffMatrices]);

  useEffect(() => {
    setActiveTab(supportsActionSummary ? 'summary' : 'findings');
    // Reset to default tab when switching between projects
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.projectId]);

  const skippedAdminCount = useMemo(() => {
    if (typeof skippedAdminCountOverride === 'number') {
      return skippedAdminCountOverride;
    }
    const slSkipped = project.files?.slPdf?.triage?.filter((t) => t.effectiveSkipped).length ?? 0;
    const appSkipped =
      project.files?.approvedPdf?.triage?.filter((t) => t.effectiveSkipped).length ?? 0;
    return slSkipped + appSkipped;
  }, [project.files, skippedAdminCountOverride]);

  const cadSignalsCount = cadSignals
    ? cadSignals.dimensionOverrides.length +
      cadSignals.revClouds.length +
      cadSignals.noteDiffs.length +
      cadSignals.healthAlerts.length
    : 0;

  const pairedSheetLookup = useMemo(() => {
    const slToApp = new Map<number, number>();
    const appToSl = new Map<number, number>();
    for (const f of results.findings) {
      if (f.slPageNumber !== null && f.approvedPageNumber !== null) {
        if (!slToApp.has(f.slPageNumber)) slToApp.set(f.slPageNumber, f.approvedPageNumber);
        if (!appToSl.has(f.approvedPageNumber)) appToSl.set(f.approvedPageNumber, f.slPageNumber);
      }
    }
    for (const tbl of results.elevatorTables ?? []) {
      for (const row of tbl.rows) {
        if (row.slPageNumber !== null && row.approvedPageNumber !== null) {
          if (!slToApp.has(row.slPageNumber)) slToApp.set(row.slPageNumber, row.approvedPageNumber);
          if (!appToSl.has(row.approvedPageNumber)) appToSl.set(row.approvedPageNumber, row.slPageNumber);
        }
      }
    }
    return { slToApp, appToSl };
  }, [results.findings, results.elevatorTables]);

  const openCadProof = (
    title: string,
    subtitle: string,
    slPage: number | null,
    appPage: number | null,
    focus: 'split' | 'left' | 'right' | 'overlay' = slPage && appPage ? 'split' : slPage ? 'left' : 'right'
  ) => {
    const leftPane = slPage
      ? {
          label: `Supply-Line (p.${slPage})`,
          src: getThumbnailUrl(project.projectId, 'sl', slPage, cacheVersion, 'hires'),
          altSrc: getThumbnailUrl(project.projectId, 'sl', slPage, cacheVersion, 'normalized'),
          altLabel: `Normalized Sheet (p.${slPage})`,
        }
      : null;
    const rightPane = appPage
      ? {
          label: `Customer-Approved (p.${appPage})`,
          src: getThumbnailUrl(project.projectId, 'approved', appPage, cacheVersion, 'hires'),
          altSrc: getThumbnailUrl(project.projectId, 'approved', appPage, cacheVersion, 'normalized'),
          altLabel: `Normalized Sheet (p.${appPage})`,
        }
      : null;
    if (!leftPane && !rightPane) return;
    const overlayPane =
      slPage !== null && appPage !== null && getOverlayUrl
        ? {
            label: 'CAD Diff Overlay',
            src: getOverlayUrl(slPage, appPage),
          }
        : null;
    setProofViewer({
      title,
      subtitle,
      leftPane,
      rightPane,
      overlayPane,
      initialFocusPane: focus === 'overlay' && !overlayPane ? (leftPane && rightPane ? 'split' : leftPane ? 'left' : 'right') : focus,
    });
  };

  const nativeAnnotationFindings = useMemo(
    () => results.findings.filter((f) => f.parameterKey === 'adobe_digital_annotation'),
    [results.findings]
  );

  const coverageFindings = useMemo(
    () =>
      results.findings.filter(
        (f) => f.layer === 'MARKUP_OR_COVERAGE' && f.parameterKey !== 'adobe_digital_annotation'
      ),
    [results.findings]
  );

  useEffect(() => {
    setActiveTab((prev) => {
      const isRendered =
        (prev === 'summary' && supportsActionSummary) ||
        (prev === 'table' && supportsActionSummary && hasElevatorTables) ||
        prev === 'matrix' ||
        (prev === 'annotations' && supportsActionSummary && nativeAnnotationFindings.length > 0) ||
        (prev === 'coverage' && supportsActionSummary && coverageFindings.length > 0) ||
        (prev === 'cadSignals' && Boolean(cadSignals)) ||
        (prev === 'findings' && !supportsActionSummary);
      if (isRendered) return prev;
      return supportsActionSummary ? 'summary' : 'findings';
    });
  }, [
    supportsActionSummary,
    hasElevatorTables,
    nativeAnnotationFindings.length,
    coverageFindings.length,
    cadSignals,
  ]);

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
    setSignOffError(null);
    setSavingFindingId(finding.findingId);
    try {
      await onSignOff(finding.findingId, decision, comment);
      setDraftDecisions((prev) => {
        const next = { ...prev };
        delete next[finding.findingId];
        return next;
      });
      setDraftComments((prev) => {
        const next = { ...prev };
        delete next[finding.findingId];
        return next;
      });
    } catch (err) {
      setSignOffError(
        err instanceof Error ? err.message : `Failed to save sign-off for ${finding.findingId}.`
      );
    } finally {
      setSavingFindingId(null);
    }
  };

  const handleExport = async (format: 'xlsx' | 'csv') => {
    setExportError(null);
    setDownloadingFormat(format);
    try {
      if (onDownloadExport) {
        await onDownloadExport(format);
      } else {
        await downloadGadChecklist(project.projectId, format);
      }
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
      <Ms2VerdictBanner
        results={results}
        signedOffCount={signedOffCount}
        skippedAdminCount={skippedAdminCount}
        downloadingFormat={downloadingFormat}
        exportError={exportError}
        isRunningCompare={isRunningCompare}
        isCadMode={Boolean(cadSignals || getOverlayUrl)}
        onExport={(format) => void handleExport(format)}
        onDismissExportError={() => setExportError(null)}
        onReRunCompare={onReRunCompare}
      />

      {signOffError && (
        <div style={styles.exportErrorBox} role="alert">
          <span>{signOffError}</span>
          <button
            type="button"
            onClick={() => setSignOffError(null)}
            style={styles.exportErrorDismiss}
            aria-label="Dismiss sign-off error"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* View Switcher Tabs */}
      <div style={styles.tabsRow}>
        {supportsActionSummary ? (
          <>
            <button
              type="button"
              onClick={() => setActiveTab('summary')}
              style={{
                ...styles.tabBtn,
                ...(activeTab === 'summary' ? styles.tabBtnActive : {}),
              }}
            >
              Action Summary
              {actionSummary
                ? ` (${actionSummary.totals.slChanges + actionSummary.totals.missingValues})`
                : ''}
            </button>
            {hasElevatorTables && (
              <button
                type="button"
                onClick={() => setActiveTab('table')}
                style={{
                  ...styles.tabBtn,
                  ...(activeTab === 'table' ? styles.tabBtnActive : {}),
                }}
              >
                Elevator Parameter &amp; Dimension Table ({elevatorTables.length} lifts)
              </button>
            )}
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
            {nativeAnnotationFindings.length > 0 && (
              <button
                type="button"
                onClick={() => setActiveTab('annotations')}
                style={{
                  ...styles.tabBtn,
                  ...(activeTab === 'annotations' ? styles.tabBtnActive : {}),
                }}
              >
                Native PDF Annotations ({nativeAnnotationFindings.length})
              </button>
            )}
            {coverageFindings.length > 0 && (
              <button
                type="button"
                onClick={() => setActiveTab('coverage')}
                style={{
                  ...styles.tabBtn,
                  ...(activeTab === 'coverage' ? styles.tabBtnActive : {}),
                }}
              >
                Coverage &amp; Sheet Alerts ({coverageFindings.length})
              </button>
            )}
            {cadSignals && (
              <button
                type="button"
                onClick={() => setActiveTab('cadSignals')}
                style={{
                  ...styles.tabBtn,
                  ...(activeTab === 'cadSignals' ? styles.tabBtnActive : {}),
                }}
              >
                CAD Signals ({cadSignalsCount})
              </button>
            )}
          </>
        ) : (
          <>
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
            {cadSignals && (
              <button
                type="button"
                onClick={() => setActiveTab('cadSignals')}
                style={{
                  ...styles.tabBtn,
                  ...(activeTab === 'cadSignals' ? styles.tabBtnActive : {}),
                }}
              >
                CAD Signals ({cadSignalsCount})
              </button>
            )}
          </>
        )}
      </div>

      {activeTab === 'summary' && supportsActionSummary ? (
        actionSummary ? (
          <ActionSummaryView
            project={project}
            results={results}
            actionSummary={actionSummary}
            cacheVersion={cacheVersion}
            onOpenProofViewer={setProofViewer}
            onVerifyRow={onVerifyTableRow}
            onOpenEmailModal={(initialOptions) => setEmailModalOptions(initialOptions)}
            getThumbnailUrl={getThumbnailUrl}
            getOverlayUrl={getOverlayUrl}
          />
        ) : (
          <div style={styles.emptyState}>
            Action Summary is not available yet — re-run MS2 comparison or inspect the Elevator Parameter &amp; Dimension Table.
          </div>
        )
      ) : activeTab === 'table' && hasElevatorTables ? (
        <ElevatorComparisonTableView
          projectId={project.projectId}
          cacheVersion={cacheVersion}
          tables={elevatorTables}
          onOpenProofViewer={setProofViewer}
          onVerifyRow={onVerifyTableRow}
          getThumbnailUrl={getThumbnailUrl}
          getOverlayUrl={getOverlayUrl}
        />
      ) : activeTab === 'matrix' ? (
        <FloorChartDiffMatrixView
          matrices={results.floorDiffMatrices}
          selectedElevatorId={selectedMatrixElevator}
          onSelectElevator={setSelectedMatrixElevator}
        />
      ) : activeTab === 'cadSignals' && cadSignals ? (
        <div style={styles.cardsGrid}>
          {/* 1. Manual Dimension Text Overrides */}
          <div style={styles.matrixWrapper}>
            <div style={styles.matrixHeaderInfo}>
              <strong>1. Manual Dimension Text Overrides ({cadSignals.dimensionOverrides.length})</strong>
            </div>
            {cadSignals.dimensionOverrides.length === 0 ? (
              <div style={styles.emptyState}>No manual CAD dimension text overrides detected.</div>
            ) : (
              <div style={styles.tableScroll}>
                <table style={styles.matrixTable}>
                  <thead>
                    <tr>
                      <th style={styles.th}>Slot / Sheet</th>
                      <th style={styles.th}>Dim Text</th>
                      <th style={styles.th}>Displayed</th>
                      <th style={styles.th}>Measured CAD</th>
                      <th style={styles.th}>Delta (mm)</th>
                      <th style={styles.th}>Layer</th>
                      <th style={styles.th}>Proof</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cadSignals.dimensionOverrides.map((ov) => {
                      const slPage =
                        ov.slot === 'sl'
                          ? ov.pageNumber
                          : pairedSheetLookup.appToSl.get(ov.pageNumber) ?? null;
                      const appPage =
                        ov.slot === 'approved'
                          ? ov.pageNumber
                          : pairedSheetLookup.slToApp.get(ov.pageNumber) ?? null;
                      const canOverlay = Boolean(getOverlayUrl && slPage !== null && appPage !== null);
                      return (
                        <tr key={ov.signalId} style={styles.diffRow}>
                          <td style={styles.td}>
                            {ov.slot === 'sl' ? 'SL' : 'Approved'} {ov.sheetCode ?? ''} p.{ov.pageNumber}
                          </td>
                          <td style={{ ...styles.td, fontWeight: 700 }}>{ov.rawText}</td>
                          <td style={styles.td}>{ov.displayedValue}</td>
                          <td style={styles.td}>{ov.measuredValue}</td>
                          <td style={{ ...styles.td, ...styles.diffReasonBadge }}>
                            {ov.deltaMm > 0 ? `+${ov.deltaMm}` : ov.deltaMm} mm
                          </td>
                          <td style={styles.td}>{ov.layer}</td>
                          <td style={styles.td}>
                            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                style={styles.compareZoomBtn}
                                onClick={() =>
                                  openCadProof(
                                    `Dimension Override — ${ov.rawText}`,
                                    `Displayed ${ov.displayedValue} vs Measured ${ov.measuredValue} (Δ ${ov.deltaMm} mm) · ${ov.sheetCode ?? `p.${ov.pageNumber}`}`,
                                    slPage,
                                    appPage,
                                    ov.slot === 'sl' ? 'left' : 'right'
                                  )
                                }
                              >
                                View Proof
                              </button>
                              {canOverlay && (
                                <button
                                  type="button"
                                  style={styles.rerunBtn}
                                  onClick={() =>
                                    openCadProof(
                                      `Dimension Override Overlay — ${ov.rawText}`,
                                      `SL p.${slPage} vs Approved p.${appPage}`,
                                      slPage,
                                      appPage,
                                      'overlay'
                                    )
                                  }
                                >
                                  Overlay
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* 2. Revision Clouds (REVCLOUD) */}
          <div style={styles.matrixWrapper}>
            <div style={styles.matrixHeaderInfo}>
              <strong>2. Revision Clouds (REVCLOUD) ({cadSignals.revClouds.length})</strong>
            </div>
            {cadSignals.revClouds.length === 0 ? (
              <div style={styles.emptyState}>No revision clouds detected.</div>
            ) : (
              <div style={styles.tableScroll}>
                <table style={styles.matrixTable}>
                  <thead>
                    <tr>
                      <th style={styles.th}>Slot / Sheet</th>
                      <th style={styles.th}>Zone Location</th>
                      <th style={styles.th}>Enclosed Texts</th>
                      <th style={styles.th}>Layer</th>
                      <th style={styles.th}>Proof</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cadSignals.revClouds.map((rc) => {
                      const slPage =
                        rc.slot === 'sl'
                          ? rc.pageNumber
                          : pairedSheetLookup.appToSl.get(rc.pageNumber) ?? null;
                      const appPage =
                        rc.slot === 'approved'
                          ? rc.pageNumber
                          : pairedSheetLookup.slToApp.get(rc.pageNumber) ?? null;
                      const canOverlay = Boolean(getOverlayUrl && slPage !== null && appPage !== null);
                      return (
                        <tr key={rc.signalId}>
                          <td style={styles.td}>
                            {rc.slot === 'sl' ? 'SL' : 'Approved'} {rc.sheetCode ?? ''} p.{rc.pageNumber}
                          </td>
                          <td style={styles.td}>
                            <span style={styles.similarBadge}>{rc.locationLabel}</span>
                          </td>
                          <td style={styles.td}>
                            {rc.enclosedTexts.length > 0 ? rc.enclosedTexts.join(' · ') : '—'}
                          </td>
                          <td style={styles.td}>{rc.layer}</td>
                          <td style={styles.td}>
                            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                style={styles.compareZoomBtn}
                                onClick={() =>
                                  openCadProof(
                                    `REVCLOUD — ${rc.sheetCode ?? `p.${rc.pageNumber}`}`,
                                    `${rc.slot === 'sl' ? 'SL' : 'Approved'} p.${rc.pageNumber} · ${rc.locationLabel}`,
                                    slPage,
                                    appPage,
                                    rc.slot === 'sl' ? 'left' : 'right'
                                  )
                                }
                              >
                                View Proof
                              </button>
                              {canOverlay && (
                                <button
                                  type="button"
                                  style={styles.rerunBtn}
                                  onClick={() =>
                                    openCadProof(
                                      `REVCLOUD Overlay — ${rc.sheetCode ?? `p.${rc.pageNumber}`}`,
                                      `SL p.${slPage} vs Approved p.${appPage}`,
                                      slPage,
                                      appPage,
                                      'overlay'
                                    )
                                  }
                                >
                                  Overlay
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* 3. Free-Text Engineering Note Diffs */}
          <div style={styles.matrixWrapper}>
            <div style={styles.matrixHeaderInfo}>
              <strong>3. Free-Text Engineering Note Diffs ({cadSignals.noteDiffs.length})</strong>
            </div>
            {cadSignals.noteDiffs.length === 0 ? (
              <div style={styles.emptyState}>No free-text engineering note differences detected.</div>
            ) : (
              <div style={styles.tableScroll}>
                <table style={styles.matrixTable}>
                  <thead>
                    <tr>
                      <th style={styles.th}>Change</th>
                      <th style={styles.th}>MS2</th>
                      <th style={styles.th}>Sheet / Zone</th>
                      <th style={styles.th}>SL Text</th>
                      <th style={styles.th}>Approved Text</th>
                      <th style={styles.th}>Proof</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cadSignals.noteDiffs.map((nd) => {
                      const changeMeta = NOTE_DIFF_META[nd.changeKind];
                      const classMeta = MS2_CLASS_BADGE[nd.classification];
                      const canOverlay = Boolean(
                        getOverlayUrl && nd.slPageNumber !== null && nd.approvedPageNumber !== null
                      );
                      return (
                        <tr key={nd.signalId}>
                          <td style={styles.td}>
                            <span
                              style={{
                                ...styles.classBadge,
                                backgroundColor: changeMeta.bg,
                                borderColor: changeMeta.border,
                                color: changeMeta.color,
                              }}
                            >
                              {changeMeta.label}
                            </span>
                          </td>
                          <td style={styles.td}>
                            <span
                              style={{
                                ...styles.classBadge,
                                backgroundColor: classMeta.bg,
                                borderColor: classMeta.border,
                                color: classMeta.color,
                              }}
                            >
                              {classMeta.label}
                            </span>
                          </td>
                          <td style={styles.td}>
                            <div>{nd.sheetCode ?? nd.sheetCategory}</div>
                            {nd.locationLabel && (
                              <div style={{ fontSize: '11px', color: '#64748B' }}>
                                {nd.locationLabel}
                              </div>
                            )}
                          </td>
                          <td style={styles.td}>{nd.slText ?? '—'}</td>
                          <td style={styles.td}>{nd.approvedText ?? '—'}</td>
                          <td style={styles.td}>
                            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                              {(nd.slPageNumber !== null || nd.approvedPageNumber !== null) && (
                                <button
                                  type="button"
                                  style={styles.compareZoomBtn}
                                  onClick={() =>
                                    openCadProof(
                                      `Note Diff — ${nd.sheetCode ?? nd.sheetCategory}`,
                                      `${changeMeta.label} · SL p.${nd.slPageNumber ?? '—'} vs Approved p.${nd.approvedPageNumber ?? '—'}`,
                                      nd.slPageNumber,
                                      nd.approvedPageNumber
                                    )
                                  }
                                >
                                  View Proof
                                </button>
                              )}
                              {canOverlay && (
                                <button
                                  type="button"
                                  style={styles.rerunBtn}
                                  onClick={() =>
                                    openCadProof(
                                      `Note Diff Overlay — ${nd.sheetCode ?? nd.sheetCategory}`,
                                      `SL p.${nd.slPageNumber} vs Approved p.${nd.approvedPageNumber}`,
                                      nd.slPageNumber,
                                      nd.approvedPageNumber,
                                      'overlay'
                                    )
                                  }
                                >
                                  Overlay
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* 4. CAD Sheet Health Alerts */}
          <div style={styles.matrixWrapper}>
            <div style={styles.matrixHeaderInfo}>
              <strong>4. CAD Sheet Health Alerts ({cadSignals.healthAlerts.length})</strong>
            </div>
            {cadSignals.healthAlerts.length === 0 ? (
              <div style={styles.emptyState}>All CAD sheets passed health checks cleanly.</div>
            ) : (
              <div style={styles.tableScroll}>
                <table style={styles.matrixTable}>
                  <thead>
                    <tr>
                      <th style={styles.th}>Slot / Page</th>
                      <th style={styles.th}>Filename</th>
                      <th style={styles.th}>Status</th>
                      <th style={styles.th}>Message</th>
                      <th style={styles.th}>Proof</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cadSignals.healthAlerts.map((alert, idx) => (
                      <tr key={`${alert.slot}-${alert.pageNumber}-${idx}`}>
                        <td style={styles.td}>
                          {alert.slot === 'sl' ? 'SL' : 'Approved'} p.{alert.pageNumber}
                        </td>
                        <td style={{ ...styles.td, fontWeight: 600 }}>{alert.filename}</td>
                        <td style={styles.td}>
                          <span style={styles.coverageExtraBadge}>{alert.healthStatus}</span>
                        </td>
                        <td style={styles.td}>{alert.message}</td>
                        <td style={styles.td}>
                          {alert.healthStatus === 'CONVERSION_FAILED' ? (
                            <span
                              style={{
                                fontSize: '11.5px',
                                fontWeight: 600,
                                color: '#64748B',
                              }}
                              title="Sheets that failed CAD conversion have no preview."
                            >
                              Preview unavailable
                            </span>
                          ) : (
                            <button
                              type="button"
                              style={styles.compareZoomBtn}
                              onClick={() =>
                                openCadProof(
                                  `CAD Health Alert — ${alert.filename}`,
                                  `${alert.healthStatus} · ${alert.slot === 'sl' ? 'SL' : 'Approved'} p.${alert.pageNumber}`,
                                  alert.slot === 'sl' ? alert.pageNumber : null,
                                  alert.slot === 'approved' ? alert.pageNumber : null,
                                  alert.slot === 'sl' ? 'left' : 'right'
                                )
                              }
                            >
                              View Proof
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : activeTab === 'annotations' ? (
        <div style={styles.cardsGrid}>
          {nativeAnnotationFindings.map((finding) => (
            <Ms2FindingCard
              key={finding.findingId}
              projectId={project.projectId}
              cacheVersion={cacheVersion}
              finding={finding}
              draftDecision={draftDecisions[finding.findingId]}
              draftComment={draftComments[finding.findingId]}
              isSaving={savingFindingId === finding.findingId}
              onChangeDecision={(findingId, decision) =>
                setDraftDecisions((prev) => ({ ...prev, [findingId]: decision }))
              }
              onChangeComment={(findingId, comment) =>
                setDraftComments((prev) => ({ ...prev, [findingId]: comment }))
              }
              onSaveSignOff={(item) => void handleSaveSignOff(item)}
              onOpenProofViewer={setProofViewer}
              getThumbnailUrl={getThumbnailUrl}
              getOverlayUrl={getOverlayUrl}
            />
          ))}
        </div>
      ) : activeTab === 'coverage' ? (
        <div style={styles.cardsGrid}>
          {coverageFindings.map((finding) => (
            <Ms2FindingCard
              key={finding.findingId}
              projectId={project.projectId}
              cacheVersion={cacheVersion}
              finding={finding}
              draftDecision={draftDecisions[finding.findingId]}
              draftComment={draftComments[finding.findingId]}
              isSaving={savingFindingId === finding.findingId}
              onChangeDecision={(findingId, decision) =>
                setDraftDecisions((prev) => ({ ...prev, [findingId]: decision }))
              }
              onChangeComment={(findingId, comment) =>
                setDraftComments((prev) => ({ ...prev, [findingId]: comment }))
              }
              onSaveSignOff={(item) => void handleSaveSignOff(item)}
              onOpenProofViewer={setProofViewer}
              getThumbnailUrl={getThumbnailUrl}
              getOverlayUrl={getOverlayUrl}
            />
          ))}
        </div>
      ) : (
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
            <div style={styles.emptyState}>No findings match the selected filters.</div>
          ) : (
            <div style={styles.cardsGrid}>
              {filteredFindings.map((finding) => (
                <Ms2FindingCard
                  key={finding.findingId}
                  projectId={project.projectId}
                  cacheVersion={cacheVersion}
                  finding={finding}
                  draftDecision={draftDecisions[finding.findingId]}
                  draftComment={draftComments[finding.findingId]}
                  isSaving={savingFindingId === finding.findingId}
                  onChangeDecision={(findingId, decision) =>
                    setDraftDecisions((prev) => ({ ...prev, [findingId]: decision }))
                  }
                  onChangeComment={(findingId, comment) =>
                    setDraftComments((prev) => ({ ...prev, [findingId]: comment }))
                  }
                  onSaveSignOff={(item) => void handleSaveSignOff(item)}
                  onOpenProofViewer={setProofViewer}
                  getThumbnailUrl={getThumbnailUrl}
                  getOverlayUrl={getOverlayUrl}
                />
              ))}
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
          overlayPane={proofViewer.overlayPane}
          initialFocusPane={proofViewer.initialFocusPane}
          primaryToggleLabel={proofViewer.primaryToggleLabel}
          altToggleLabel={proofViewer.altToggleLabel}
          onClose={() => setProofViewer(null)}
        />
      )}

      {/* Supply-Line Email Preview & Copy Modal */}
      {emailModalOptions && actionSummary && (
        <SupplyLineEmailModal
          project={project}
          actionSummary={actionSummary}
          initialOptions={emailModalOptions}
          onClose={() => setEmailModalOptions(null)}
        />
      )}
    </section>
  );
};
