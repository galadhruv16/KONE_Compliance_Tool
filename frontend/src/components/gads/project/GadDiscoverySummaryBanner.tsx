import React from 'react';
import { GadProjectWorkspace } from '../../../types/gad.js';
import { gadProjectDetailStyles as styles } from './GadProjectDetail.styles.js';

interface GadDiscoverySummaryBannerProps {
  project: GadProjectWorkspace;
  isDiscovering: boolean;
  isBusy: boolean;
  onReScan: () => void;
}

export const GadDiscoverySummaryBanner: React.FC<GadDiscoverySummaryBannerProps> = ({
  project,
  isDiscovering,
  isBusy,
  onReScan,
}) => {
  const discoverySummary = project.discoverySummary;
  if (!discoverySummary) return null;

  const allSimilarRules: Array<{ slotLabel: string; pageNumber: number; rawText: string }> = [];
  for (const d of project.files.slPdf?.discovery ?? []) {
    for (const r of d.similarToRules) {
      allSimilarRules.push({
        slotLabel: 'Supply-Line',
        pageNumber: d.pageNumber,
        rawText: r.rawText,
      });
    }
  }
  for (const d of project.files.approvedPdf?.discovery ?? []) {
    for (const r of d.similarToRules) {
      allSimilarRules.push({
        slotLabel: 'Customer-Approved',
        pageNumber: d.pageNumber,
        rawText: r.rawText,
      });
    }
  }

  return (
    <section style={styles.discoveryBanner}>
      <div style={styles.discoveryHeaderRow}>
        <div>
          <h3 style={styles.discoveryTitle}>Discovered Elevators &amp; Sheet Structure</h3>
          <p style={styles.discoverySubtitle}>
            {discoverySummary.mergedElevators.length} elevators discovered across{' '}
            {project.files.slPdf?.discovery?.length ?? 0} SL sheets and{' '}
            {project.files.approvedPdf?.discovery?.length ?? 0} Customer-Approved sheets
          </p>
        </div>
        <button
          type="button"
          disabled={isBusy}
          style={styles.reRunBtn}
          onClick={onReScan}
        >
          {isDiscovering ? 'Scanning...' : 'Re-scan Sheets'}
        </button>
      </div>

      <div style={styles.liftChipsRow}>
        <span style={styles.liftChipsLabel}>Elevators:</span>
        {discoverySummary.mergedElevators.length > 0 ? (
          discoverySummary.mergedElevators.map((lift) => (
            <span key={lift} style={styles.liftChip}>
              {lift}
            </span>
          ))
        ) : (
          <span style={styles.emptyNoticeText}>
            No equipment IDs read automatically — assign manually in Mapping Gate (GAD-F6)
          </span>
        )}
      </div>

      {allSimilarRules.length > 0 && (
        <div style={styles.similarRulesBox}>
          <div style={styles.similarRulesTitle}>
            Detected Similarity / Mirror Notes ({allSimilarRules.length}):
          </div>
          {allSimilarRules.map((rule, i) => (
            <div key={i} style={styles.similarRuleLine}>
              • <strong>{rule.slotLabel} Page {rule.pageNumber}:</strong> {rule.rawText}
            </div>
          ))}
        </div>
      )}
    </section>
  );
};
