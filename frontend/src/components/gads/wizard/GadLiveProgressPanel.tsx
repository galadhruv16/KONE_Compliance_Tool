import React from 'react';
import type { GadProgressEvent } from '../../../types/gad.js';

export interface GadProgressPhaseItem {
  label: string;
  done: boolean;
  active: boolean;
}

interface GadLiveProgressPanelProps {
  title: string;
  subtitle?: string;
  progress: GadProgressEvent | null;
  elapsedSeconds: number;
  phases?: GadProgressPhaseItem[];
  compact?: boolean;
  fallbackPercent?: number;
  fallbackMessage?: string;
}

function formatElapsed(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const mm = String(Math.floor(safe / 60)).padStart(2, '0');
  const ss = String(safe % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

export const GadLiveProgressPanel: React.FC<GadLiveProgressPanelProps> = ({
  title,
  subtitle,
  progress,
  elapsedSeconds,
  phases,
  compact = false,
  fallbackPercent = 4,
  fallbackMessage = 'Processing locally on CPU...',
}) => {
  const percent = Math.max(
    0,
    Math.min(100, Math.round(progress?.status === 'RUNNING' || progress?.status === 'COMPLETED' ? progress.percent : fallbackPercent))
  );
  const message =
    (progress?.status === 'RUNNING' || progress?.status === 'COMPLETED'
      ? progress.message
      : null) || fallbackMessage;
  const isCompleted = progress?.status === 'COMPLETED';
  const isFailed = progress?.status === 'FAILED';

  return (
    <div
      style={{
        ...styles.card,
        padding: compact ? '16px 20px' : '28px 32px',
        borderColor: isFailed ? '#FECACA' : isCompleted ? '#A7F3D0' : '#BFDBFE',
        backgroundColor: isFailed ? '#FEF2F2' : '#FFFFFF',
      }}
      role="status"
      aria-live="polite"
    >
      <div style={styles.headerRow}>
        <div>
          <h3 style={{ ...styles.title, fontSize: compact ? '14px' : '18px' }}>{title}</h3>
          {subtitle && <p style={styles.subtitle}>{subtitle}</p>}
        </div>
        <div style={styles.readoutCol}>
          <span
            style={{
              ...styles.percentText,
              fontSize: compact ? '18px' : '26px',
              color: isFailed ? '#DC2626' : isCompleted ? '#059669' : '#0055D4',
            }}
          >
            {percent}%
          </span>
          <span style={styles.timerText}>{formatElapsed(elapsedSeconds)}</span>
        </div>
      </div>

      <div style={{ ...styles.track, height: compact ? '10px' : '14px' }}>
        <div
          style={{
            ...styles.fill,
            width: `${percent}%`,
            backgroundColor: isFailed ? '#DC2626' : isCompleted ? '#059669' : '#0055D4',
          }}
        />
      </div>

      <div style={styles.statusRow}>
        <span style={styles.messageText}>{message}</span>
        {progress?.sheetCode && (
          <span style={styles.sheetBadge}>{progress.sheetCode}</span>
        )}
      </div>

      {phases && phases.length > 0 && (
        <div style={styles.phaseList}>
          {phases.map((p, idx) => (
            <div key={idx} style={styles.phaseRow}>
              <span
                style={{
                  ...styles.phaseDot,
                  backgroundColor: p.done ? '#059669' : p.active ? '#0055D4' : '#E2E8F0',
                  color: p.done || p.active ? '#FFFFFF' : '#64748B',
                }}
              >
                {p.done ? '✓' : idx + 1}
              </span>
              <span
                style={{
                  ...styles.phaseLabel,
                  color: p.done ? '#065F46' : p.active ? '#0F172A' : '#64748B',
                  fontWeight: p.active || p.done ? 600 : 400,
                }}
              >
                {p.label}
              </span>
            </div>
          ))}
        </div>
      )}

      {!compact && (
        <div style={styles.privacyNote}>
          Processed 100% offline on local CPU — confidential engineering drawings never leave your machine.
        </div>
      )}
    </div>
  );
};

const styles: Record<string, React.CSSProperties> = {
  card: {
    border: '1px solid #BFDBFE',
    borderRadius: '14px',
    boxShadow: '0 4px 16px rgba(0, 85, 212, 0.08)',
  },
  headerRow: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: '16px',
    marginBottom: '14px',
  },
  title: {
    margin: 0,
    fontWeight: 700,
    color: '#0F172A',
  },
  subtitle: {
    margin: '4px 0 0 0',
    fontSize: '13px',
    color: '#64748B',
  },
  readoutCol: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-end',
    flexShrink: 0,
  },
  percentText: {
    fontWeight: 800,
    lineHeight: 1.1,
    fontVariantNumeric: 'tabular-nums',
  },
  timerText: {
    fontSize: '12px',
    color: '#64748B',
    fontVariantNumeric: 'tabular-nums',
    marginTop: '2px',
  },
  track: {
    width: '100%',
    borderRadius: '999px',
    backgroundColor: '#E2E8F0',
    overflow: 'hidden',
  },
  fill: {
    height: '100%',
    borderRadius: '999px',
    transition: 'width 260ms ease-out',
  },
  statusRow: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '12px',
    marginTop: '10px',
  },
  messageText: {
    fontSize: '13px',
    color: '#334155',
    fontWeight: 500,
  },
  sheetBadge: {
    fontSize: '11px',
    fontWeight: 700,
    color: '#0055D4',
    backgroundColor: '#EFF6FF',
    border: '1px solid #BFDBFE',
    padding: '2px 8px',
    borderRadius: '999px',
    whiteSpace: 'nowrap',
  },
  phaseList: {
    marginTop: '20px',
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
    borderTop: '1px solid #F1F5F9',
    paddingTop: '16px',
  },
  phaseRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
  },
  phaseDot: {
    width: '22px',
    height: '22px',
    borderRadius: '50%',
    fontSize: '11px',
    fontWeight: 700,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  phaseLabel: {
    fontSize: '13px',
  },
  privacyNote: {
    marginTop: '18px',
    paddingTop: '12px',
    borderTop: '1px solid #F1F5F9',
    fontSize: '12px',
    color: '#64748B',
    textAlign: 'center',
  },
};
