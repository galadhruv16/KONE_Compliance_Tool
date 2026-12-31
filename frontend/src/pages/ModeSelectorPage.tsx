import React, { useEffect, useState } from 'react';
import { AppHeader } from '../components/common/AppHeader.js';
import { DiagnosticsModal } from '../components/common/DiagnosticsModal.js';
import { API_BASE_URL } from '../services/apiClient.js';

interface ModeSelectorPageProps {
  onSelectCompareGads: () => void;
  onSelectCompareKtocTds: () => void;
  onSelectCompareDwgGads: () => void;
}

const SHOW_FROZEN_KTOC_TDS = import.meta.env.VITE_ENABLE_KTOC_TDS === 'true';

type HealthState =
  | { status: 'checking' }
  | {
      status: 'up';
      pythonReady?: boolean;
      rapidOcrReady?: boolean;
      odaReady?: boolean;
      autocadReady?: boolean;
      progecadReady?: boolean;
      dwgConverterReady?: boolean;
      dwgConverterBackend?: 'oda' | 'autocad' | 'progecad' | 'none';
      diskOk?: boolean;
    }
  | { status: 'down' };

export const ModeSelectorPage: React.FC<ModeSelectorPageProps> = ({
  onSelectCompareGads,
  onSelectCompareKtocTds,
  onSelectCompareDwgGads,
}) => {
  const [hoveredCard, setHoveredCard] = useState<'GADS' | 'KTOC_TDS' | 'DWG' | null>(null);
  const [health, setHealth] = useState<HealthState>({ status: 'checking' });
  const [showDiagnostics, setShowDiagnostics] = useState(false);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    fetch(`${API_BASE_URL}/health`, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((payload) => {
        if (!active) return;
        if (payload?.success && payload?.data?.status === 'UP') {
          const checks = payload.data.checks;
          setHealth({
            status: 'up',
            pythonReady: checks?.pythonReady,
            rapidOcrReady: checks?.rapidOcrReady,
            odaReady: checks?.odaReady,
            autocadReady: checks?.autocadReady,
            progecadReady: checks?.progecadReady,
            dwgConverterReady: checks?.dwgConverterReady ?? checks?.odaReady,
            dwgConverterBackend: checks?.dwgConverterBackend,
            diskOk: checks?.diskOk,
          });
        } else {
          setHealth({ status: 'down' });
        }
      })
      .catch(() => {
        if (active) setHealth({ status: 'down' });
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, []);

  const hasEngineIssue =
    health.status === 'up' &&
    (health.pythonReady === false ||
      health.rapidOcrReady === false ||
      health.diskOk === false);

  const statusBadgeStyle: React.CSSProperties =
    health.status === 'down'
      ? { ...styles.statusBadge, color: '#B91C1C', backgroundColor: '#FEF2F2', borderColor: '#FECACA' }
      : hasEngineIssue
        ? { ...styles.statusBadge, color: '#B45309', backgroundColor: '#FFFBEB', borderColor: '#FDE68A' }
        : styles.statusBadge;

  const statusText =
    health.status === 'checking'
      ? 'Checking Engine...'
      : health.status === 'down'
        ? 'Backend Offline'
        : health.pythonReady === false
          ? 'Python Worker Missing'
          : health.rapidOcrReady === false
            ? 'OCR Model Missing'
            : health.diskOk === false
              ? 'Low Disk Space'
              : health.dwgConverterReady === false
                ? 'Ready (PDF & DXF Mode)'
                : 'Ready — Offline Engine';

  return (
    <div style={styles.container}>
      <AppHeader
        title="KONE Compliance Tool"
        subtitle="Engineering Document Verification"
        rightContent={
          <div style={styles.headerActions}>
            <span style={statusBadgeStyle}>{statusText}</span>
            <button
              type="button"
              style={styles.diagBtn}
              onClick={() => setShowDiagnostics(true)}
            >
              Diagnostics
            </button>
          </div>
        }
      />

      <main style={styles.main}>
        <div style={styles.centerWrap}>
          <div style={styles.headingBlock}>
            <h1 style={styles.title}>What do you want to do?</h1>
            <p style={styles.subtitle}>
              Choose a verification workflow to inspect project documents.
            </p>
          </div>

          <div style={styles.cardGrid}>
            {/* Option 1: Compare GADs */}
            <button
              type="button"
              onClick={onSelectCompareGads}
              onMouseEnter={() => setHoveredCard('GADS')}
              onMouseLeave={() => setHoveredCard(null)}
              style={{
                ...styles.card,
                borderColor: hoveredCard === 'GADS' ? '#0055D4' : '#E2E8F0',
                boxShadow:
                  hoveredCard === 'GADS'
                    ? '0 10px 25px -5px rgba(0, 85, 212, 0.14)'
                    : '0 2px 8px rgba(15, 23, 42, 0.04)',
                transform: hoveredCard === 'GADS' ? 'translateY(-2px)' : 'none',
              }}
            >
              <div style={styles.cardTopRow}>
                <div style={styles.cardIconWrap}>
                  <svg
                    width="24"
                    height="24"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="#0055D4"
                    strokeWidth="2"
                  >
                    <rect x="3" y="3" width="18" height="18" rx="2" />
                    <path d="M3 9h18" />
                    <path d="M9 21V9" />
                  </svg>
                </div>
                <span style={styles.tagBlue}>Project Workspaces</span>
              </div>

              <div style={styles.cardContent}>
                <h2 style={styles.cardTitle}>Compare GADs</h2>
                <p style={styles.cardDesc}>
                  Create a project workspace, upload compiled Supply-Line VariPDM and
                  Customer-Approved PDF drawings, map elevators, and compare specs, dimensions,
                  floor charts, and native Adobe annotations before MS2.
                </p>
              </div>

              <div style={styles.cardFooter}>
                <span style={styles.cardInputHint}>Two Compiled PDFs • Specs, Dims &amp; Adobe Markups</span>
                <span style={styles.cardCta}>
                  <span>Open GADs</span>
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                  >
                    <line x1="5" y1="12" x2="19" y2="12" />
                    <polyline points="12 5 19 12 12 19" />
                  </svg>
                </span>
              </div>
            </button>

            {/* Option 2: Compare KTOC Document with TDS (Hidden while frozen per DEC-021 unless VITE_ENABLE_KTOC_TDS=true) */}
            {SHOW_FROZEN_KTOC_TDS && (
            <button
              type="button"
              onClick={onSelectCompareKtocTds}
              onMouseEnter={() => setHoveredCard('KTOC_TDS')}
              onMouseLeave={() => setHoveredCard(null)}
              style={{
                ...styles.card,
                borderColor: hoveredCard === 'KTOC_TDS' ? '#0055D4' : '#E2E8F0',
                boxShadow:
                  hoveredCard === 'KTOC_TDS'
                    ? '0 10px 25px -5px rgba(0, 85, 212, 0.14)'
                    : '0 2px 8px rgba(15, 23, 42, 0.04)',
                transform: hoveredCard === 'KTOC_TDS' ? 'translateY(-2px)' : 'none',
              }}
            >
              <div style={styles.cardTopRow}>
                <div style={styles.cardIconWrap}>
                  <svg
                    width="24"
                    height="24"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="#0055D4"
                    strokeWidth="2"
                  >
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                    <polyline points="14 2 14 8 20 8" />
                    <line x1="8" y1="13" x2="16" y2="13" />
                    <line x1="8" y1="17" x2="16" y2="17" />
                  </svg>
                </div>
                <span style={styles.tagBlue}>Project Workspaces</span>
              </div>

              <div style={styles.cardContent}>
                <h2 style={styles.cardTitle}>Compare KTOC Document with TDS</h2>
                <p style={styles.cardDesc}>
                  Create a project workspace, upload a customer Excel Technical Data Sheet and KONE
                  KTOC order form PDF, and save specification comparison results per elevator.
                </p>
              </div>

              <div style={styles.cardFooter}>
                <span style={styles.cardInputHint}>Excel TDS + KTOC PDF • Saved Results</span>
                <span style={styles.cardCta}>
                  <span>Open TDS–KTOC</span>
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                  >
                    <line x1="5" y1="12" x2="19" y2="12" />
                    <polyline points="12 5 19 12 12 19" />
                  </svg>
                </span>
              </div>
            </button>
            )}

            {/* Option 3: Compare CAD GADs (DWG) */}
            <button
              type="button"
              onClick={onSelectCompareDwgGads}
              onMouseEnter={() => setHoveredCard('DWG')}
              onMouseLeave={() => setHoveredCard(null)}
              style={{
                ...styles.card,
                borderColor: hoveredCard === 'DWG' ? '#0055D4' : '#E2E8F0',
                boxShadow:
                  hoveredCard === 'DWG'
                    ? '0 10px 25px -5px rgba(0, 85, 212, 0.14)'
                    : '0 2px 8px rgba(15, 23, 42, 0.04)',
                transform: hoveredCard === 'DWG' ? 'translateY(-2px)' : 'none',
              }}
            >
              <div style={styles.cardTopRow}>
                <div style={styles.cardIconWrap}>
                  <svg
                    width="24"
                    height="24"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="#0055D4"
                    strokeWidth="2"
                  >
                    <path d="M12 2 2 7l10 5 10-5-10-5z" />
                    <path d="M2 12l10 5 10-5" />
                    <path d="M2 17l10 5 10-5" />
                  </svg>
                </div>
                <span style={styles.tagNeutral}>CAD Workspaces</span>
              </div>

              <div style={styles.cardContent}>
                <h2 style={styles.cardTitle}>Compare CAD GADs (DWG)</h2>
                <p style={styles.cardDesc}>
                  Upload a ZIP or folder of Supply-Line and Customer-Approved AutoCAD (.dwg/.dxf)
                  sheets for exact geometry, spec, override, and vector-overlay MS2 checks.
                </p>
              </div>

              <div style={styles.cardFooter}>
                <span style={styles.cardInputHint}>ZIP / Folder of .dwg Files • Exact CAD Diff</span>
                <span style={styles.cardCta}>
                  <span>Open DWG GADs</span>
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                  >
                    <line x1="5" y1="12" x2="19" y2="12" />
                    <polyline points="12 5 19 12 12 19" />
                  </svg>
                </span>
              </div>
              {health.status === 'up' && health.dwgConverterReady === false && (
                <div style={styles.odaHint}>
                  No DWG converter detected (AutoCAD, progeCAD, or ODA) — .dxf works immediately;
                  AutoCAD, progeCAD, or ODA is required for .dwg files.
                </div>
              )}
            </button>
          </div>
        </div>
      </main>
      <DiagnosticsModal open={showDiagnostics} onClose={() => setShowDiagnostics(false)} />
    </div>
  );
};

const styles: Record<string, React.CSSProperties> = {
  container: {
    display: 'flex',
    flexDirection: 'column',
    minHeight: '100vh',
    width: '100%',
    backgroundColor: '#F8FAFC',
  },
  headerActions: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
  },
  diagBtn: {
    fontSize: '12px',
    fontWeight: 600,
    color: '#334155',
    backgroundColor: '#F8FAFC',
    border: '1px solid #CBD5E1',
    padding: '4px 10px',
    borderRadius: '6px',
    cursor: 'pointer',
  },
  odaHint: {
    marginTop: '10px',
    padding: '6px 10px',
    borderRadius: '7px',
    backgroundColor: '#FFFBEB',
    border: '1px solid #FDE68A',
    color: '#92400E',
    fontSize: '11.5px',
    fontWeight: 500,
    lineHeight: 1.4,
  },
  statusBadge: {
    fontSize: '12px',
    fontWeight: 600,
    color: '#059669',
    backgroundColor: '#ECFDF5',
    border: '1px solid #D1FAE5',
    padding: '4px 10px',
    borderRadius: '12px',
  },
  main: {
    flex: 1,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '40px 28px',
  },
  centerWrap: {
    width: '100%',
    maxWidth: '1120px',
  },
  headingBlock: {
    textAlign: 'center',
    marginBottom: '36px',
  },
  title: {
    fontSize: '28px',
    fontWeight: 700,
    color: '#0F172A',
    margin: '0 0 8px 0',
    letterSpacing: '-0.02em',
  },
  subtitle: {
    fontSize: '15px',
    color: '#64748B',
    margin: 0,
  },
  cardGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))',
    gap: '24px',
  },
  card: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #E2E8F0',
    borderRadius: '14px',
    padding: '28px',
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'space-between',
    textAlign: 'left',
    cursor: 'pointer',
    minHeight: '250px',
    transition: 'all 0.18s ease',
  },
  cardTopRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: '20px',
  },
  cardIconWrap: {
    width: '48px',
    height: '48px',
    borderRadius: '12px',
    backgroundColor: '#EFF6FF',
    border: '1px solid #DBEAFE',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  },
  tagBlue: {
    fontSize: '11px',
    fontWeight: 700,
    color: '#0055D4',
    backgroundColor: '#EFF6FF',
    border: '1px solid #DBEAFE',
    padding: '4px 10px',
    borderRadius: '12px',
    letterSpacing: '0.03em',
    textTransform: 'uppercase',
  },
  tagNeutral: {
    fontSize: '11px',
    fontWeight: 700,
    color: '#334155',
    backgroundColor: '#F1F5F9',
    border: '1px solid #E2E8F0',
    padding: '4px 10px',
    borderRadius: '12px',
    letterSpacing: '0.03em',
    textTransform: 'uppercase',
  },
  cardContent: {
    flex: 1,
    marginBottom: '24px',
  },
  cardTitle: {
    fontSize: '19px',
    fontWeight: 700,
    color: '#0F172A',
    margin: '0 0 10px 0',
  },
  cardDesc: {
    fontSize: '14px',
    lineHeight: '1.55',
    color: '#475569',
    margin: 0,
  },
  cardFooter: {
    paddingTop: '16px',
    borderTop: '1px solid #F1F5F9',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '12px',
  },
  cardInputHint: {
    fontSize: '12px',
    fontWeight: 500,
    color: '#64748B',
  },
  cardCta: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    fontSize: '13px',
    fontWeight: 700,
    color: '#0055D4',
    flexShrink: 0,
  },
};
