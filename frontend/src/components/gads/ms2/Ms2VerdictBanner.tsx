import React from 'react';
import type { GadProjectComparisonResult } from '../../../types/gad.js';
import { gadMs2DashboardStyles as styles } from './GadMs2Dashboard.styles.js';

export interface Ms2VerdictBannerProps {
  results: GadProjectComparisonResult;
  signedOffCount: number;
  skippedAdminCount: number;
  downloadingFormat: 'xlsx' | 'csv' | null;
  exportError: string | null;
  isRunningCompare: boolean;
  isCadMode?: boolean;
  onExport: (format: 'xlsx' | 'csv') => void;
  onDismissExportError: () => void;
  onReRunCompare: () => void;
}

function getBannerTheme(verdict: GadProjectComparisonResult['ms2Verdict']) {
  if (verdict === 'BLOCKED') {
    return {
      bg: '#FEF2F2',
      border: '#FCA5A5',
      titleColor: '#991B1B',
      badgeBg: '#DC2626',
      headline: 'MS2 BLOCKED — Supply-Line Impact Detected',
      sub: 'Engineering sign-off or Supply-Line ECO/change order is required before MS2 release.',
    };
  }
  if (verdict === 'REQUIRES_REVIEW') {
    return {
      bg: '#FFFBEB',
      border: '#FCD34D',
      titleColor: '#92400E',
      badgeBg: '#D97706',
      headline: 'NEEDS REVIEW — Pending Engineering Verification',
      sub: 'Resolve flagged items or red-pen markups with engineer sign-off to clear MS2.',
    };
  }
  if (verdict === 'PENDING') {
    return {
      bg: '#F8FAFC',
      border: '#CBD5E1',
      titleColor: '#1E293B',
      badgeBg: '#64748B',
      headline: 'PENDING — Comparison Results Not Finalized',
      sub: 'Run or review the MS2 comparison pipeline to compute final release readiness.',
    };
  }
  return {
    bg: '#ECFDF5',
    border: '#6EE7B7',
    titleColor: '#065F46',
    badgeBg: '#059669',
    headline: 'READY FOR MS2 (Local Notes Only)',
    sub: 'No active Supply-Line impacts remain. Local construction notes preserved for field handoff.',
  };
}

export const Ms2VerdictBanner: React.FC<Ms2VerdictBannerProps> = ({
  results,
  signedOffCount,
  skippedAdminCount,
  downloadingFormat,
  exportError,
  isRunningCompare,
  isCadMode = false,
  onExport,
  onDismissExportError,
  onReRunCompare,
}) => {
  const bannerTheme = getBannerTheme(results.ms2Verdict);

  return (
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
            onClick={() => onExport('xlsx')}
            style={styles.exportPrimaryBtn}
          >
            {downloadingFormat === 'xlsx' ? 'Downloading .xlsx...' : 'Download Excel (.xlsx)'}
          </button>
          <button
            type="button"
            disabled={downloadingFormat !== null}
            onClick={() => onExport('csv')}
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
            onClick={onDismissExportError}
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
          <span style={styles.kpiLabel}>
            {isCadMode ? 'Skipped Sheets' : 'Skipped Admin Pages'}
          </span>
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
  );
};
