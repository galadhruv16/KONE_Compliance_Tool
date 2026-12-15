import React, { useEffect, useMemo, useState } from 'react';
import { downloadGadChecklist } from '../../../services/gadApi.js';
import type {
  GadComparisonFinding,
  GadEngineerSignOff,
  GadFindingLayer,
  GadMs2Classification,
  GadProjectComparisonResult,
  GadProjectWorkspace,
  GadRowVerifyDecision,
} from '../../../types/gad.js';
import type { ActionSummaryFilterOptions } from '../../../utils/actionSummaryEmail.js';
import { HighResProofViewerModal } from '../../common/HighResProofViewerModal.js';
import { ActionSummaryView } from './ActionSummaryView.js';
import { ElevatorComparisonTableView } from './ElevatorComparisonTableView.js';
import { FloorChartDiffMatrixView } from './FloorChartDiffMatrixView.js';
import { gadMs2DashboardStyles as styles } from './GadMs2Dashboard.styles.js';
import { Ms2FindingCard, ProofViewerRequest } from './Ms2FindingCard.js';
import { Ms2VerdictBanner } from './Ms2VerdictBanner.js';
import { SupplyLineEmailModal } from './SupplyLineEmailModal.js';

export interface GadMs2DashboardPanelProps {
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
  onVerifyTableRow: (
    rowId: string,
    input: {
      decision: GadRowVerifyDecision;
      correctedSlValue?: string | null;
      correctedApprovedValue?: string | null;
      comment?: string;
    }
  ) => Promise<void>;
}

function effectiveClassOf(f: GadComparisonFinding): GadMs2Classification {
  return f.signOff?.effectiveClassification ?? f.classification;
}

type DashboardTab = 'summary' | 'table' | 'matrix' | 'annotations' | 'coverage' | 'findings';

export const GadMs2DashboardPanel: React.FC<GadMs2DashboardPanelProps> = ({
  project,
  results,
  cacheVersion,
  isRunningCompare,
  onReRunCompare,
  onSignOff,
  onVerifyTableRow,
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

  useEffect(() => {
    setDraftDecisions({});
    setDraftComments({});
    setSignOffError(null);
    setExportError(null);
    setProofViewer(null);
    setEmailModalOptions(null);
    setSelectedMatrixElevator(results.floorDiffMatrices[0]?.elevatorId ?? '');
  }, [project.projectId, results.version, results.floorDiffMatrices]);

  useEffect(() => {
    setActiveTab(supportsActionSummary ? 'summary' : 'findings');
    // Reset to default tab when switching between projects
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.projectId]);

  useEffect(() => {
    setActiveTab((prev) => {
      if (supportsActionSummary && prev === 'findings') return 'summary';
      if (!supportsActionSummary && prev !== 'findings' && prev !== 'matrix') return 'findings';
      return prev;
    });
  }, [supportsActionSummary]);

  const skippedAdminCount = useMemo(() => {
    const slSkipped = project.files.slPdf?.triage?.filter((t) => t.effectiveSkipped).length ?? 0;
    const appSkipped =
      project.files.approvedPdf?.triage?.filter((t) => t.effectiveSkipped).length ?? 0;
    return slSkipped + appSkipped;
  }, [project.files]);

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
      <Ms2VerdictBanner
        results={results}
        signedOffCount={signedOffCount}
        skippedAdminCount={skippedAdminCount}
        downloadingFormat={downloadingFormat}
        exportError={exportError}
        isRunningCompare={isRunningCompare}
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
        />
      ) : activeTab === 'matrix' ? (
        <FloorChartDiffMatrixView
          matrices={results.floorDiffMatrices}
          selectedElevatorId={selectedMatrixElevator}
          onSelectElevator={setSelectedMatrixElevator}
        />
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
          initialFocusPane={proofViewer.initialFocusPane}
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
