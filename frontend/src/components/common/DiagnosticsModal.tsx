import React, { useEffect, useState } from 'react';
import { API_BASE_URL, parseApiJson } from '../../services/apiClient.js';

interface DiagnosticsPayload {
  appVersion: string;
  rulePackVersion: string;
  nodeVersion: string;
  platform: string;
  arch: string;
  uptimeSec: number;
  offlineStrict: boolean;
  visionMode?: 'hybrid' | 'offline_only';
  visionProvider?: string;
  visionFallbackProvider?: string | null;
  checks: {
    pythonReady: boolean;
    rapidOcrReady: boolean;
    odaReady: boolean;
    autocadReady?: boolean;
    progecadReady?: boolean;
    dwgConverterReady?: boolean;
    dwgConverterBackend?: 'oda' | 'autocad' | 'progecad' | 'none';
    modelCached: boolean;
    missingModules: string[];
    pythonVersion: string | null;
    diskFreeMb: number | null;
    diskOk: boolean;
    probedAt: string;
  };
  issues: string[];
  logFileConfigured: boolean;
  recentLogs: Array<Record<string, unknown>>;
}

interface DiagnosticsModalProps {
  open: boolean;
  onClose: () => void;
}

function formatDwgConverterLabel(checks: DiagnosticsPayload['checks']): string {
  const backend =
    checks.dwgConverterBackend ??
    (checks.odaReady
      ? 'oda'
      : checks.autocadReady
        ? 'autocad'
        : checks.progecadReady
          ? 'progecad'
          : 'none');
  if (backend === 'autocad') return 'AutoCAD (accoreconsole)';
  if (backend === 'progecad') return 'progeCAD (OdCopyEx)';
  if (backend === 'oda') return 'ODA File Converter';
  return 'Not Detected (.dxf OK)';
}

function formatSupportReport(diag: DiagnosticsPayload): string {
  const dwgLabel = formatDwgConverterLabel(diag.checks);
  const lines = [
    '=== KONE Compliance Tool — Support Diagnostics ===',
    `App Version      : ${diag.appVersion}`,
    `Rule Pack        : ${diag.rulePackVersion}`,
    `Runtime          : Node ${diag.nodeVersion} (${diag.platform}/${diag.arch})`,
    `Offline Strict   : ${diag.offlineStrict ? 'true' : 'false'}`,
    `Vision Engine    : ${
      diag.visionMode === 'hybrid'
        ? `Hybrid (${diag.visionProvider ?? 'configured'}${diag.visionFallbackProvider ? `, fallback: ${diag.visionFallbackProvider}` : ''})`
        : 'Offline CPU Only'
    }`,
    `Uptime           : ${diag.uptimeSec}s`,
    `Python Ready     : ${diag.checks.pythonReady ? `YES (${diag.checks.pythonVersion ?? 'unknown'})` : 'NO'}`,
    `RapidOCR Ready   : ${diag.checks.rapidOcrReady ? 'YES (model cached)' : 'NO'}`,
    `Missing Modules  : ${diag.checks.missingModules.length ? diag.checks.missingModules.join(', ') : 'None'}`,
    `DWG Converter    : ${dwgLabel}`,
    `Disk Free        : ${diag.checks.diskFreeMb !== null ? `${diag.checks.diskFreeMb} MB` : 'Unknown'} (${diag.checks.diskOk ? 'OK' : 'LOW'})`,
    `Log File Active  : ${diag.logFileConfigured ? 'YES' : 'Console only'}`,
    `Probed At        : ${diag.checks.probedAt}`,
    '',
    'Issues:',
    ...(diag.issues.length ? diag.issues.map((i) => `  - ${i}`) : ['  - None']),
    '',
    `Recent Redacted Logs (${diag.recentLogs.length}):`,
    ...diag.recentLogs.slice(-40).map((entry) => `  ${JSON.stringify(entry)}`),
  ];
  return lines.join('\n');
}

export const DiagnosticsModal: React.FC<DiagnosticsModalProps> = ({ open, onClose }) => {
  const [diag, setDiag] = useState<DiagnosticsPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const abortRef = React.useRef<AbortController | null>(null);
  const copyTimerRef = React.useRef<number | null>(null);

  const loadDiagnostics = async (refresh = false) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`${API_BASE_URL}/diagnostics${refresh ? '?refresh=1' : ''}`, {
        signal: controller.signal,
      });
      const data = await parseApiJson<DiagnosticsPayload>(res);
      if (controller.signal.aborted) return;
      setDiag(data);
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(err instanceof Error ? err.message : 'Unable to load diagnostics.');
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setCopied(false);
    void loadDiagnostics(false);
    return () => {
      abortRef.current?.abort();
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleCopyReport = async () => {
    if (!diag) return;
    const text = formatSupportReport(diag);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 2500);
    } catch {
      setError('Clipboard access was denied. Try copying manually.');
    }
  };

  return (
    <div style={styles.backdrop} role="dialog" aria-modal="true" aria-label="System Diagnostics">
      <div style={styles.modal}>
        <div style={styles.header}>
          <div>
            <h2 style={styles.title}>System Diagnostics</h2>
            <p style={styles.subtitle}>
              Offline engine status &amp; redacted support details (zero drawing data included).
            </p>
          </div>
          <button type="button" style={styles.closeBtn} onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>

        <div style={styles.body}>
          {loading && !diag ? (
            <p style={styles.muted}>Checking local engine components...</p>
          ) : error && !diag ? (
            <div style={styles.errorBox}>{error}</div>
          ) : diag ? (
            <>
              <div style={styles.grid}>
                <StatusTile label="App Version" value={`v${diag.appVersion}`} ok />
                <StatusTile label="Rule Pack" value={diag.rulePackVersion} ok />
                <StatusTile
                  label="Python Runtime"
                  value={
                    diag.checks.pythonReady
                      ? `Ready (${diag.checks.pythonVersion ?? 'ok'})`
                      : 'Missing'
                  }
                  ok={diag.checks.pythonReady}
                />
                <StatusTile
                  label="RapidOCR (PP-OCRv5)"
                  value={diag.checks.rapidOcrReady ? 'Ready (Offline)' : 'Missing / Incomplete'}
                  ok={diag.checks.rapidOcrReady}
                />
                <StatusTile
                  label="PDF Vision Engine"
                  value={
                    diag.visionMode === 'hybrid'
                      ? `Hybrid (${diag.visionProvider ?? 'configured'})`
                      : 'Offline CPU Only'
                  }
                  ok
                />
                <StatusTile
                  label="DWG Converter (.dwg)"
                  value={formatDwgConverterLabel(diag.checks)}
                  ok={Boolean(diag.checks.dwgConverterReady ?? diag.checks.odaReady)}
                  warnOnly
                />
                <StatusTile
                  label="Free Disk Space"
                  value={
                    diag.checks.diskFreeMb !== null
                      ? `${diag.checks.diskFreeMb.toLocaleString()} MB`
                      : 'Unknown'
                  }
                  ok={diag.checks.diskOk}
                />
              </div>

              {diag.issues.length > 0 && (
                <div style={styles.issuesBox}>
                  <strong style={styles.issuesTitle}>Notes &amp; Warnings</strong>
                  <ul style={styles.issuesList}>
                    {diag.issues.map((issue, idx) => (
                      <li key={idx}>{issue}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div style={styles.metaRow}>
                <span>Node {diag.nodeVersion} ({diag.platform}/{diag.arch})</span>
                <span>•</span>
                <span>Offline Strict: {diag.offlineStrict ? 'ON' : 'OFF'}</span>
                <span>•</span>
                <span>Disk Log: {diag.logFileConfigured ? 'Active' : 'Console only'}</span>
              </div>

              {error && <div style={styles.errorBox}>{error}</div>}
            </>
          ) : null}
        </div>

        <div style={styles.footer}>
          <button
            type="button"
            style={styles.secondaryBtn}
            disabled={loading}
            onClick={() => void loadDiagnostics(true)}
          >
            {loading ? 'Refreshing...' : 'Re-run Checks'}
          </button>
          <div style={styles.footerRight}>
            <button
              type="button"
              style={styles.secondaryBtn}
              disabled={!diag}
              onClick={() => void handleCopyReport()}
            >
              {copied ? 'Copied!' : 'Copy Support Report'}
            </button>
            <button type="button" style={styles.primaryBtn} onClick={onClose}>
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

const StatusTile: React.FC<{
  label: string;
  value: string;
  ok: boolean;
  warnOnly?: boolean;
}> = ({ label, value, ok, warnOnly = false }) => {
  const color = ok ? '#059669' : warnOnly ? '#B45309' : '#B91C1C';
  const bg = ok ? '#ECFDF5' : warnOnly ? '#FFFBEB' : '#FEF2F2';
  const border = ok ? '#D1FAE5' : warnOnly ? '#FDE68A' : '#FECACA';
  return (
    <div style={{ ...styles.tile, backgroundColor: bg, borderColor: border }}>
      <span style={styles.tileLabel}>{label}</span>
      <span style={{ ...styles.tileValue, color }}>{value}</span>
    </div>
  );
};

const styles: Record<string, React.CSSProperties> = {
  backdrop: {
    position: 'fixed',
    inset: 0,
    backgroundColor: 'rgba(15, 23, 42, 0.45)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 1000,
    padding: '20px',
  },
  modal: {
    width: '100%',
    maxWidth: '640px',
    backgroundColor: '#FFFFFF',
    borderRadius: '14px',
    border: '1px solid #E2E8F0',
    boxShadow: '0 20px 50px rgba(15, 23, 42, 0.18)',
    overflow: 'hidden',
  },
  header: {
    padding: '18px 22px',
    borderBottom: '1px solid #E2E8F0',
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: '12px',
  },
  title: {
    margin: 0,
    fontSize: '18px',
    fontWeight: 700,
    color: '#0F172A',
  },
  subtitle: {
    margin: '4px 0 0 0',
    fontSize: '12.5px',
    color: '#64748B',
  },
  closeBtn: {
    border: 'none',
    background: 'transparent',
    fontSize: '22px',
    lineHeight: 1,
    color: '#64748B',
    cursor: 'pointer',
    padding: '2px 6px',
  },
  body: {
    padding: '20px 22px',
    display: 'flex',
    flexDirection: 'column',
    gap: '14px',
  },
  grid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
    gap: '10px',
  },
  tile: {
    border: '1px solid',
    borderRadius: '9px',
    padding: '10px 12px',
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
  },
  tileLabel: {
    fontSize: '11px',
    fontWeight: 600,
    color: '#475569',
    textTransform: 'uppercase',
    letterSpacing: '0.03em',
  },
  tileValue: {
    fontSize: '13px',
    fontWeight: 700,
  },
  issuesBox: {
    backgroundColor: '#FFFBEB',
    border: '1px solid #FDE68A',
    borderRadius: '9px',
    padding: '10px 14px',
    fontSize: '12.5px',
    color: '#92400E',
  },
  issuesTitle: {
    display: 'block',
    marginBottom: '4px',
  },
  issuesList: {
    margin: 0,
    paddingLeft: '18px',
  },
  metaRow: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '8px',
    fontSize: '11.5px',
    color: '#64748B',
  },
  errorBox: {
    backgroundColor: '#FEF2F2',
    border: '1px solid #FECACA',
    color: '#B91C1C',
    padding: '10px 12px',
    borderRadius: '8px',
    fontSize: '12.5px',
  },
  muted: {
    margin: 0,
    fontSize: '13px',
    color: '#64748B',
  },
  footer: {
    padding: '14px 22px',
    borderTop: '1px solid #E2E8F0',
    backgroundColor: '#F8FAFC',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '10px',
    flexWrap: 'wrap',
  },
  footerRight: {
    display: 'flex',
    gap: '8px',
  },
  primaryBtn: {
    backgroundColor: '#0055D4',
    color: '#FFFFFF',
    border: 'none',
    borderRadius: '7px',
    fontSize: '12.5px',
    fontWeight: 700,
    padding: '8px 16px',
    cursor: 'pointer',
  },
  secondaryBtn: {
    backgroundColor: '#FFFFFF',
    color: '#334155',
    border: '1px solid #CBD5E1',
    borderRadius: '7px',
    fontSize: '12.5px',
    fontWeight: 600,
    padding: '7px 14px',
    cursor: 'pointer',
  },
};
