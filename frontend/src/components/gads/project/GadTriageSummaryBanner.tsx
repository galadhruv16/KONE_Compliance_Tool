import React from 'react';
import { GadTriageSummary } from '../../../types/gad.js';
import { gadProjectDetailStyles as styles } from './GadProjectDetail.styles.js';

interface GadTriageSummaryBannerProps {
  triageSummary: GadTriageSummary;
  skippedCount: number;
  showSkippedTray: boolean;
  isTriaging: boolean;
  isBusy: boolean;
  onToggleSkippedTray: () => void;
  onReRunTriage: () => void;
}

export const GadTriageSummaryBanner: React.FC<GadTriageSummaryBannerProps> = ({
  triageSummary,
  skippedCount,
  showSkippedTray,
  isTriaging,
  isBusy,
  onToggleSkippedTray,
  onReRunTriage,
}) => (
  <div style={styles.triageBanner}>
    <div style={styles.triageStatsRow}>
      <div style={styles.triageStatPill}>
        <span style={styles.triageStatNum}>{triageSummary.activeDrawingPages}</span>
        <span style={styles.triageStatLabel}>Active Drawing Sheets</span>
      </div>
      <div style={styles.triageStatPill}>
        <span style={{ ...styles.triageStatNum, color: '#D97706' }}>
          {triageSummary.skippedAdminPages}
        </span>
        <span style={styles.triageStatLabel}>Skipped Admin Pages</span>
      </div>
      <div style={styles.triageStatPill}>
        <span style={{ ...styles.triageStatNum, color: '#0055D4' }}>
          {triageSummary.rotatedPagesAdjusted}
        </span>
        <span style={styles.triageStatLabel}>Orientation / Skew Fixed</span>
      </div>
    </div>

    <div style={styles.triageBannerActions}>
      <button type="button" style={styles.trayToggleBtn} onClick={onToggleSkippedTray}>
        {showSkippedTray
          ? `Hide Skipped Admin Pages (${skippedCount})`
          : `Show Skipped Admin Pages (${skippedCount})`}
      </button>
      <button
        type="button"
        disabled={isBusy}
        style={styles.reRunBtn}
        onClick={onReRunTriage}
      >
        {isTriaging ? 'Cleaning...' : 'Re-run Cleanup'}
      </button>
    </div>
  </div>
);
