import React from 'react';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'An unexpected UI error occurred.',
    };
  }

  componentDidCatch(error: Error): void {
    console.error('Unhandled React UI error:', error?.name, error?.message);
  }

  private handleReload = () => {
    window.location.reload();
  };

  private handleGoHome = () => {
    window.location.href = '/';
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div style={styles.container}>
        <div style={styles.card}>
          <div style={styles.badge}>Unexpected Display Error</div>
          <h1 style={styles.title}>Something went wrong while displaying this page</h1>
          <p style={styles.message}>{this.state.errorMessage}</p>
          <p style={styles.hint}>
            Your saved project workspaces and uploaded drawings on disk are unaffected.
          </p>
          <div style={styles.actions}>
            <button type="button" style={styles.secondaryBtn} onClick={this.handleGoHome}>
              Return to Home
            </button>
            <button type="button" style={styles.primaryBtn} onClick={this.handleReload}>
              Reload Application
            </button>
          </div>
        </div>
      </div>
    );
  }
}

const styles: Record<string, React.CSSProperties> = {
  container: {
    minHeight: '100vh',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#F8FAFC',
    padding: '24px',
  },
  card: {
    maxWidth: '520px',
    width: '100%',
    backgroundColor: '#FFFFFF',
    border: '1px solid #E2E8F0',
    borderRadius: '14px',
    padding: '32px 28px',
    textAlign: 'center',
    boxShadow: '0 6px 20px rgba(15, 23, 42, 0.06)',
  },
  badge: {
    display: 'inline-block',
    fontSize: '11px',
    fontWeight: 700,
    textTransform: 'uppercase',
    letterSpacing: '0.04em',
    color: '#B91C1C',
    backgroundColor: '#FEF2F2',
    border: '1px solid #FECACA',
    borderRadius: '12px',
    padding: '4px 10px',
    marginBottom: '14px',
  },
  title: {
    margin: '0 0 10px 0',
    fontSize: '20px',
    fontWeight: 700,
    color: '#0F172A',
  },
  message: {
    margin: '0 0 10px 0',
    fontSize: '13.5px',
    color: '#475569',
    lineHeight: 1.5,
    wordBreak: 'break-word',
  },
  hint: {
    margin: '0 0 22px 0',
    fontSize: '12.5px',
    color: '#64748B',
  },
  actions: {
    display: 'flex',
    justifyContent: 'center',
    gap: '10px',
    flexWrap: 'wrap',
  },
  primaryBtn: {
    backgroundColor: '#0055D4',
    color: '#FFFFFF',
    border: 'none',
    borderRadius: '7px',
    fontSize: '13px',
    fontWeight: 700,
    padding: '9px 18px',
    cursor: 'pointer',
  },
  secondaryBtn: {
    backgroundColor: '#FFFFFF',
    color: '#334155',
    border: '1px solid #CBD5E1',
    borderRadius: '7px',
    fontSize: '13px',
    fontWeight: 600,
    padding: '9px 16px',
    cursor: 'pointer',
  },
};
