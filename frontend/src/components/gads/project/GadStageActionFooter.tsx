import React from 'react';
import {
  GadProjectComparisonResult,
  GadProjectMapping,
  GadProjectWorkspace,
} from '../../../types/gad.js';
import { gadProjectDetailStyles as styles } from './GadProjectDetail.styles.js';

interface GadStageActionFooterProps {
  project: GadProjectWorkspace;
  mapping: GadProjectMapping | null;
  results: GadProjectComparisonResult | null;
  bothUploaded: boolean;
  isTriaged: boolean;
  isDiscovered: boolean;
  isMapped: boolean;
  isExtracted: boolean;
  isRedlinesHunted: boolean;
  isCompared: boolean;
  isTriaging: boolean;
  isDiscovering: boolean;
  isProposingMapping: boolean;
  isExtractingSpecs: boolean;
  isHuntingRedlines: boolean;
  isComparing: boolean;
  isBusy: boolean;
  onRunTriage: () => void;
  onRunDiscovery: () => void;
  onProposeMapping: () => void;
  onRunSpecExtraction: () => void;
  onRunRedlineHunt: () => void;
  onRunComparison: () => void;
}

export const GadStageActionFooter: React.FC<GadStageActionFooterProps> = ({
  project,
  mapping,
  results,
  bothUploaded,
  isTriaged,
  isDiscovered,
  isMapped,
  isExtracted,
  isRedlinesHunted,
  isCompared,
  isTriaging,
  isDiscovering,
  isProposingMapping,
  isExtractingSpecs,
  isHuntingRedlines,
  isComparing,
  isBusy,
  onRunTriage,
  onRunDiscovery,
  onProposeMapping,
  onRunSpecExtraction,
  onRunRedlineHunt,
  onRunComparison,
}) => (
  <div style={styles.bottomBar}>
    <div style={styles.bottomStatus}>
      {isCompared ? (
        <span style={styles.statusReadyText}>
          <span style={styles.dotGreen} />
          MS2 Gate Verdict: <strong>{results?.ms2Verdict}</strong> (
          {results?.findingCounts.supplyLineImpact ?? 0} SL Impact,{' '}
          {results?.findingCounts.requiresReview ?? 0} Review Required,{' '}
          {results?.findingCounts.localConstructionOnly ?? 0} Local Only)
        </span>
      ) : isRedlinesHunted ? (
        <span style={styles.statusReadyText}>
          <span style={styles.dotGreen} />
          Redlines Hunted ({project.redlineSummary?.totalCandidates ?? 0} crops,{' '}
          {project.redlineSummary?.noiseFilteredCount ?? 0} stamps/grid masked) — Ready for MS2 Gate
          &amp; Fleet Diff
        </span>
      ) : isExtracted ? (
        <span style={styles.statusReadyText}>
          <span style={styles.dotGreen} />
          Specs Extracted ({project.extractionSummary?.specParamCount ?? 0} spec rows,{' '}
          {project.extractionSummary?.dimensionCalloutCount ?? 0} dimensions,{' '}
          {project.extractionSummary?.floorChartCount ?? 0} floor charts,{' '}
          {project.extractionSummary?.digitalAnnotationCount ?? 0} digital markups) — Ready for
          scanned redline hunt
        </span>
      ) : isMapped ? (
        <span style={styles.statusReadyText}>
          <span style={styles.dotGreen} />
          Mapping Locked ({project.mappingSummary?.pairedCount ?? 0} paired sheets,{' '}
          {project.mappingSummary?.matchedElevators ?? 0}/
          {project.mappingSummary?.totalElevators ?? 0} elevators matched) — Ready to extract CAD
          specs &amp; floor charts
        </span>
      ) : isDiscovered && mapping ? (
        <span style={styles.statusPendingText}>
          <span style={styles.dotAmber} />
          Mapping proposed ({project.mappingSummary?.pairedCount ?? 0} pairs,{' '}
          {project.mappingSummary?.unmatchedSlCount ?? 0} unmatched SL) — Review &amp; confirm
          &quot;Confirm &amp; Lock Mapping&quot; above
        </span>
      ) : isDiscovered ? (
        <span style={styles.statusReadyText}>
          <span style={styles.dotGreen} />
          Discovered {project.discoverySummary?.mergedElevators.length} elevators &amp;{' '}
          {(project.files.slPdf?.discovery?.length ?? 0) +
            (project.files.approvedPdf?.discovery?.length ?? 0)}{' '}
          sheets — Ready to propose &amp; lock Elevator Mapping
        </span>
      ) : isTriaged ? (
        <span style={styles.statusReadyText}>
          <span style={styles.dotGreen} />
          {project.triageSummary?.activeDrawingPages} active drawing sheets cleaned — Ready to
          discover sheet types &amp; elevators
        </span>
      ) : bothUploaded ? (
        <span style={styles.statusReadyText}>
          <span style={styles.dotGreen} />
          Both PDFs uploaded ({project.files.slPdf?.pageCount} SL pages,{' '}
          {project.files.approvedPdf?.pageCount} Approved pages) — Ready for page cleanup
        </span>
      ) : (
        <span style={styles.statusPendingText}>
          <span style={styles.dotAmber} />
          Upload both compiled PDFs to proceed to page cleanup and elevator mapping
        </span>
      )}
    </div>

    {!isTriaged ? (
      <button
        type="button"
        disabled={!bothUploaded || isBusy}
        onClick={onRunTriage}
        style={{
          ...styles.nextStageBtn,
          backgroundColor: bothUploaded ? '#0055D4' : '#E2E8F0',
          color: bothUploaded ? '#FFFFFF' : '#94A3B8',
          cursor: bothUploaded && !isBusy ? 'pointer' : 'not-allowed',
        }}
      >
        {isTriaging
          ? 'Cleaning Scans & Filtering Admin Pages...'
          : bothUploaded
            ? 'Clean Scans & Filter Admin Pages →'
            : 'Upload Both PDFs to Continue'}
      </button>
    ) : !isDiscovered ? (
      <button
        type="button"
        disabled={isBusy}
        onClick={onRunDiscovery}
        style={{
          ...styles.nextStageBtn,
          backgroundColor: '#0055D4',
          color: '#FFFFFF',
          cursor: isDiscovering ? 'wait' : 'pointer',
        }}
      >
        {isDiscovering ? 'Reading Title Blocks & Elevators...' : 'Discover Sheets & Elevators →'}
      </button>
    ) : !mapping ? (
      <button
        type="button"
        disabled={isBusy}
        onClick={onProposeMapping}
        style={{
          ...styles.nextStageBtn,
          backgroundColor: '#0055D4',
          color: '#FFFFFF',
          cursor: isProposingMapping ? 'wait' : 'pointer',
        }}
      >
        {isProposingMapping
          ? 'Building Elevator & Sheet Proposal...'
          : 'Propose & Open Mapping Gate →'}
      </button>
    ) : !isMapped ? (
      <button
        type="button"
        onClick={() => {
          document
            .getElementById('gad-mapping-gate')
            ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }}
        style={{
          ...styles.nextStageBtn,
          backgroundColor: '#0055D4',
          color: '#FFFFFF',
          cursor: 'pointer',
        }}
      >
        Review &amp; Lock in Mapping Gate ↑
      </button>
    ) : !isExtracted ? (
      <button
        type="button"
        disabled={isBusy}
        onClick={onRunSpecExtraction}
        style={{
          ...styles.nextStageBtn,
          backgroundColor: '#0055D4',
          color: '#FFFFFF',
          cursor: isExtractingSpecs ? 'wait' : 'pointer',
        }}
      >
        {isExtractingSpecs ? 'Extracting Specs & Floor Charts...' : 'Extract Specs & Floor Charts →'}
      </button>
    ) : !isRedlinesHunted ? (
      <button
        type="button"
        disabled={isBusy}
        onClick={onRunRedlineHunt}
        style={{
          ...styles.nextStageBtn,
          backgroundColor: '#0055D4',
          color: '#FFFFFF',
          cursor: isHuntingRedlines ? 'wait' : 'pointer',
        }}
      >
        {isHuntingRedlines
          ? 'Hunting Ink & Cross-Out Markups...'
          : 'Hunt Scanned Redlines & Cross-Outs →'}
      </button>
    ) : !isCompared ? (
      <button
        type="button"
        disabled={isBusy}
        onClick={onRunComparison}
        style={{
          ...styles.nextStageBtn,
          backgroundColor: '#0055D4',
          color: '#FFFFFF',
          cursor: isComparing ? 'wait' : 'pointer',
        }}
      >
        {isComparing ? 'Evaluating Fleet Diff & MS2 Gate...' : 'Run Fleet Diff & MS2 Gate →'}
      </button>
    ) : (
      <button
        type="button"
        disabled={isBusy}
        onClick={onRunComparison}
        style={{
          ...styles.nextStageBtn,
          backgroundColor: '#0F172A',
          color: '#FFFFFF',
          cursor: isComparing ? 'wait' : 'pointer',
        }}
      >
        {isComparing ? 'Re-Evaluating...' : 'Re-Run MS2 Comparison'}
      </button>
    )}
  </div>
);
