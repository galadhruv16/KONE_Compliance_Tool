import React from 'react';

interface AppHeaderProps {
  title: string;
  subtitle: string;
  onSwitchMode?: () => void;
  switchModeLabel?: string;
  switchModeTitle?: string;
  rightContent?: React.ReactNode;
  disabled?: boolean;
}

export const AppHeader: React.FC<AppHeaderProps> = ({
  title,
  subtitle,
  onSwitchMode,
  switchModeLabel = 'All Workflows',
  switchModeTitle = 'Back to workflow selection',
  rightContent,
  disabled = false,
}) => {
  return (
    <header style={styles.header}>
      <div style={styles.headerInner}>
        <div style={styles.brandRow}>
          {onSwitchMode ? (
            <button
              type="button"
              disabled={disabled}
              onClick={disabled ? undefined : onSwitchMode}
              title={switchModeTitle}
              style={{
                ...styles.logoBtn,
                opacity: disabled ? 0.55 : 1,
                cursor: disabled ? 'not-allowed' : 'pointer',
              }}
            >
              <img src="/assets/kone-logo.png" alt="KONE" style={styles.logo} />
            </button>
          ) : (
            <img src="/assets/kone-logo.png" alt="KONE" style={styles.logo} />
          )}
          <div style={styles.divider} />
          <div>
            <span style={styles.appTitle}>{title}</span>
            <span style={styles.appSubtitle}>{subtitle}</span>
          </div>
        </div>

        <div style={styles.headerRight}>
          {rightContent}
          {onSwitchMode && (
            <button
              type="button"
              disabled={disabled}
              onClick={disabled ? undefined : onSwitchMode}
              style={{
                ...styles.switchModeBtn,
                opacity: disabled ? 0.55 : 1,
                cursor: disabled ? 'not-allowed' : 'pointer',
              }}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
              >
                <polyline points="15 18 9 12 15 6" />
              </svg>
              <span>{switchModeLabel}</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
};

const styles: Record<string, React.CSSProperties> = {
  header: {
    height: '64px',
    borderBottom: '1px solid #E2E8F0',
    backgroundColor: '#FFFFFF',
    flexShrink: 0,
    zIndex: 10,
  },
  headerInner: {
    height: '100%',
    padding: '0 28px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  brandRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '16px',
  },
  logoBtn: {
    border: 'none',
    background: 'transparent',
    padding: 0,
    margin: 0,
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
  },
  logo: {
    height: '32px',
    width: 'auto',
    display: 'block',
  },
  divider: {
    width: '1px',
    height: '24px',
    backgroundColor: '#E2E8F0',
  },
  appTitle: {
    fontSize: '15px',
    fontWeight: 700,
    color: '#0F172A',
    display: 'block',
    lineHeight: '1.2',
  },
  appSubtitle: {
    fontSize: '12px',
    color: '#64748B',
    display: 'block',
  },
  headerRight: {
    display: 'flex',
    alignItems: 'center',
    gap: '12px',
  },
  switchModeBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    backgroundColor: '#F8FAFC',
    border: '1px solid #CBD5E1',
    color: '#334155',
    fontSize: '12px',
    fontWeight: 600,
    padding: '7px 14px',
    borderRadius: '6px',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  },
};
