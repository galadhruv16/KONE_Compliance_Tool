import React, { useState } from 'react';
import { AppHeader } from '../../components/common/AppHeader.js';
import { createProject } from '../../services/projectApi.js';
import type { UnifiedProjectWorkspace } from '../../types/project.js';

interface CreateProjectPageProps {
  onCancel: () => void;
  onCreated: (project: UnifiedProjectWorkspace) => void;
}

export const CreateProjectPage: React.FC<CreateProjectPageProps> = ({
  onCancel,
  onCreated,
}) => {
  const [projectName, setProjectName] = useState('');
  const [towerOrScope, setTowerOrScope] = useState('');
  const [referenceNo, setReferenceNo] = useState('');
  const [showRoster, setShowRoster] = useState(false);
  const [expectedCount, setExpectedCount] = useState(1);
  const [rosterNamesText, setRosterNamesText] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const cleanName = projectName.trim();
    if (cleanName.length < 2) {
      setError('Project name must be at least 2 characters.');
      return;
    }

    let declaredRoster: { expectedCount: number; declaredNames: string[] } | undefined;
    if (showRoster && rosterNamesText.trim()) {
      const names = rosterNamesText
        .split(/[\n,]+/)
        .map((n) => n.trim())
        .filter(Boolean);
      if (names.length === 0) {
        setError('Enter at least one elevator name or collapse the optional roster section.');
        return;
      }
      declaredRoster = {
        expectedCount: Math.max(1, Math.round(expectedCount), names.length),
        declaredNames: names,
      };
    }

    setIsSubmitting(true);
    try {
      const project = await createProject({
        projectName: cleanName,
        towerOrScope: towerOrScope.trim(),
        referenceNo: referenceNo.trim(),
        ...(declaredRoster ? { declaredRoster } : {}),
      });
      onCreated(project);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create project.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div style={styles.page}>
      <AppHeader
        title="New Project Workspace"
        subtitle="Unified GAD Comparison & Elevator Specifications"
        onSwitchMode={onCancel}
        switchModeLabel="All Projects"
      />

      <main style={styles.main}>
        <div style={styles.wrap}>
          <form onSubmit={(e) => void handleSubmit(e)} style={styles.card}>
            <h1 style={styles.title}>Create Project</h1>
            <p style={styles.subtitle}>
              Each project provides its own isolated workspace for Compare GADs (CAD or PDF),
              progressive Elevator Specifications, and the reserved TDS &amp; KTOC slot.
            </p>

            {error && (
              <div style={styles.errorBanner} role="alert">
                {error}
              </div>
            )}

            <label style={styles.field}>
              <span style={styles.label}>Project Name *</span>
              <input
                type="text"
                required
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                placeholder="e.g. Manora Residences Tower A"
                style={styles.input}
              />
            </label>

            <div style={styles.twoCol}>
              <label style={styles.field}>
                <span style={styles.label}>Tower / Scope (Optional)</span>
                <input
                  type="text"
                  value={towerOrScope}
                  onChange={(e) => setTowerOrScope(e.target.value)}
                  placeholder="e.g. Tower A & Podium"
                  style={styles.input}
                />
              </label>

              <label style={styles.field}>
                <span style={styles.label}>Reference No. (Optional)</span>
                <input
                  type="text"
                  value={referenceNo}
                  onChange={(e) => setReferenceNo(e.target.value)}
                  placeholder="e.g. KONE-2027-042"
                  style={styles.input}
                />
              </label>
            </div>

            <div style={styles.rosterBox}>
              <button
                type="button"
                onClick={() => setShowRoster((prev) => !prev)}
                style={styles.toggleRosterBtn}
              >
                {showRoster ? '▾' : '▸'} Optional: Pre-declare Expected Elevators
              </button>
              {showRoster && (
                <div style={styles.rosterBody}>
                  <p style={styles.hint}>
                    Enter comma- or newline-separated lift IDs (e.g. <code>FL1, FL2, PL1</code>).
                    These are cross-checked against G-sheets during Compare GADs.
                  </p>
                  <label style={styles.field}>
                    <span style={styles.label}>Expected Count</span>
                    <input
                      type="number"
                      min={1}
                      max={150}
                      value={expectedCount}
                      onChange={(e) => setExpectedCount(Number(e.target.value) || 1)}
                      style={{ ...styles.input, maxWidth: '140px' }}
                    />
                  </label>
                  <label style={styles.field}>
                    <span style={styles.label}>Elevator Names</span>
                    <textarea
                      rows={3}
                      value={rosterNamesText}
                      onChange={(e) => setRosterNamesText(e.target.value)}
                      placeholder="FL1, FL2, PL1"
                      style={styles.textarea}
                    />
                  </label>
                </div>
              )}
            </div>

            <div style={styles.actions}>
              <button type="button" style={styles.cancelBtn} onClick={onCancel} disabled={isSubmitting}>
                Cancel
              </button>
              <button type="submit" style={styles.submitBtn} disabled={isSubmitting}>
                {isSubmitting ? 'Creating...' : 'Create Project Workspace →'}
              </button>
            </div>
          </form>
        </div>
      </main>
    </div>
  );
};

const styles: Record<string, React.CSSProperties> = {
  page: { minHeight: '100vh', display: 'flex', flexDirection: 'column', backgroundColor: '#F8FAFC' },
  main: { flex: 1, padding: '32px 28px' },
  wrap: { maxWidth: '680px', margin: '0 auto' },
  card: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #E2E8F0',
    borderRadius: '12px',
    padding: '28px 32px',
    boxShadow: '0 1px 3px rgba(15, 23, 42, 0.05)',
  },
  title: { fontSize: '22px', fontWeight: 800, color: '#0F172A', margin: '0 0 6px' },
  subtitle: { fontSize: '13px', color: '#475569', margin: '0 0 22px', lineHeight: 1.55 },
  errorBanner: {
    backgroundColor: '#FEF2F2',
    border: '1px solid #FECACA',
    color: '#991B1B',
    padding: '10px 14px',
    borderRadius: '6px',
    fontSize: '13px',
    marginBottom: '16px',
  },
  field: { display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: '16px' },
  label: { fontSize: '12px', fontWeight: 700, color: '#334155' },
  input: {
    padding: '9px 12px',
    borderRadius: '6px',
    border: '1px solid #CBD5E1',
    fontSize: '14px',
    color: '#0F172A',
    backgroundColor: '#FFFFFF',
  },
  textarea: {
    padding: '9px 12px',
    borderRadius: '6px',
    border: '1px solid #CBD5E1',
    fontSize: '13px',
    color: '#0F172A',
    fontFamily: 'inherit',
  },
  twoCol: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '14px' },
  rosterBox: { backgroundColor: '#F8FAFC', border: '1px solid #E2E8F0', borderRadius: '8px', padding: '12px 14px', marginBottom: '22px' },
  toggleRosterBtn: { background: 'none', border: 'none', color: '#00509E', fontSize: '13px', fontWeight: 700, cursor: 'pointer', padding: 0 },
  rosterBody: { marginTop: '12px' },
  hint: { fontSize: '12px', color: '#64748B', margin: '0 0 10px' },
  actions: { display: 'flex', justifyContent: 'flex-end', gap: '10px' },
  cancelBtn: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #CBD5E1',
    color: '#334155',
    borderRadius: '6px',
    padding: '9px 16px',
    fontSize: '13px',
    fontWeight: 600,
    cursor: 'pointer',
  },
  submitBtn: {
    backgroundColor: '#00509E',
    border: 'none',
    color: '#FFFFFF',
    borderRadius: '6px',
    padding: '9px 18px',
    fontSize: '13px',
    fontWeight: 600,
    cursor: 'pointer',
  },
};
