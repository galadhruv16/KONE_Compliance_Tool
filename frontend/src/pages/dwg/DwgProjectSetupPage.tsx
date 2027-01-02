import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppHeader } from '../../components/common/AppHeader.js';
import { EmbeddedShellContext } from '../../components/common/EmbeddedShellContext.js';
import { gadProjectDetailStyles as detailStyles } from '../../components/gads/project/GadProjectDetail.styles.js';
import { createDwgProject, updateDwgDeclaredRoster } from '../../services/dwgApi.js';
import type { DwgProjectStep, DwgProjectWorkspace, DwgSlotMetadata } from '../../types/dwg.js';

const DWG_WIZARD_STEPS: Array<{
  step: DwgProjectStep;
  num: number;
  title: string;
  desc: string;
}> = [
  { step: 'setup', num: 1, title: 'Project & Roster', desc: 'Count & G-sheet names' },
  { step: 'upload', num: 2, title: 'Upload CAD', desc: 'ZIP, folder or DWG/DXF' },
  { step: 'roster', num: 3, title: 'Verify Elevators', desc: 'G-sheet conflict check' },
  { step: 'mapping', num: 4, title: 'Map Sheets', desc: 'Pair sheets & lock' },
  { step: 'processing', num: 5, title: 'Live Analysis', desc: 'CAD extraction & diff' },
  { step: 'results', num: 6, title: 'MS2 Results', desc: 'Action summary & export' },
];

export function hasActiveConvertibleSheets(slot?: DwgSlotMetadata | null): boolean {
  return Boolean(
    slot?.sheets.some((s) => !s.effectiveSkipped && s.healthStatus !== 'CONVERSION_FAILED')
  );
}

function countActiveSheets(metadata: DwgSlotMetadata | null): number {
  if (!metadata) return 0;
  return metadata.sheets.reduce(
    (count, sheet) =>
      count + (!sheet.effectiveSkipped && sheet.healthStatus !== 'CONVERSION_FAILED' ? 1 : 0),
    0
  );
}

interface DwgWizardLayoutProps {
  project: DwgProjectWorkspace;
  activeStep: DwgProjectStep;
  hasLockedMapping?: boolean;
  hasResults?: boolean;
  actionError?: string | null;
  isBusy?: boolean;
  onNavigateStep?: (step: DwgProjectStep) => void;
  onBackToWorkspaces: () => void;
  onSwitchMode: () => void;
  embeddedShell?: boolean;
  children: React.ReactNode;
}

export const DwgWizardLayout: React.FC<DwgWizardLayoutProps> = ({
  project,
  activeStep,
  hasLockedMapping = false,
  hasResults = false,
  actionError,
  isBusy = false,
  onNavigateStep,
  onBackToWorkspaces,
  onSwitchMode,
  embeddedShell,
  children,
}) => {
  const ctxEmbedded = useContext(EmbeddedShellContext);
  const isEmbedded = embeddedShell ?? ctxEmbedded;
  const errorBannerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (actionError && errorBannerRef.current) {
      errorBannerRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [actionError]);

  const headerRight = (
    <button
      type="button"
      onClick={onBackToWorkspaces}
      disabled={isBusy}
      style={{
        ...detailStyles.backBtn,
        opacity: isBusy ? 0.55 : 1,
        cursor: isBusy ? 'not-allowed' : 'pointer',
      }}
    >
      ← All DWG Projects
    </button>
  );

  const bothUploaded =
    countActiveSheets(project.files.slDwg) >= 1 &&
    countActiveSheets(project.files.approvedDwg) >= 1;
  const hasRosterSetup = Boolean(project.declaredRoster);
  const isRosterConfirmed = project.rosterVerification?.status === 'CONFIRMED';
  const isDiscovered = Boolean(project.discoverySummary);
  const isMapped = Boolean(
    hasLockedMapping ||
      project.mappingSummary?.locked ||
      project.stage === 'EXTRACTED' ||
      project.stage === 'COMPARED'
  );
  const isCompared = Boolean(hasResults || project.stage === 'COMPARED');

  return (
    <div style={isEmbedded ? { ...detailStyles.container, minHeight: 'auto', backgroundColor: 'transparent' } : detailStyles.container}>
      {!isEmbedded && (
        <AppHeader
          title={project.projectName}
          subtitle={
            [project.towerOrScope, project.referenceNo].filter(Boolean).join(' • ') ||
            'Isolated DWG / DXF CAD Project Workspace'
          }
          disabled={isBusy}
          onSwitchMode={() => {
            if (!isBusy) onSwitchMode();
          }}
          rightContent={headerRight}
        />
      )}

      <main style={detailStyles.main}>
        <div style={detailStyles.wrap}>
          <nav aria-label="DWG CAD Workflow Steps" style={layoutStyles.stepperGrid}>
            {DWG_WIZARD_STEPS.map((item) => {
              const isActive = activeStep === item.step;
              const isCompleted =
                (item.step === 'setup' && hasRosterSetup) ||
                (item.step === 'upload' && bothUploaded) ||
                (item.step === 'roster' && isRosterConfirmed) ||
                (item.step === 'mapping' && isMapped) ||
                (item.step === 'processing' && isCompared) ||
                (item.step === 'results' && isCompared);
              const isReachable =
                item.step === 'setup' ||
                item.step === 'upload' ||
                (item.step === 'roster' && bothUploaded) ||
                (item.step === 'mapping' && (isDiscovered || isRosterConfirmed || isMapped)) ||
                (item.step === 'processing' && (isMapped || isCompared)) ||
                (item.step === 'results' && isCompared);
              const canClick = Boolean(onNavigateStep) && isReachable && !isBusy;

              return (
                <button
                  key={item.step}
                  type="button"
                  disabled={!canClick}
                  onClick={() => {
                    if (canClick) onNavigateStep?.(item.step);
                  }}
                  style={{
                    ...layoutStyles.stepButton,
                    border: `1.5px solid ${
                      isActive ? '#0055D4' : isCompleted ? '#059669' : '#E2E8F0'
                    }`,
                    backgroundColor: isActive ? '#EFF6FF' : isCompleted ? '#FFFFFF' : '#F8FAFC',
                    cursor: canClick ? 'pointer' : 'default',
                    opacity: isReachable || isActive ? (isBusy ? 0.8 : 1) : 0.55,
                  }}
                >
                  <div
                    style={{
                      ...layoutStyles.stepTitle,
                      color: isActive ? '#0055D4' : isCompleted ? '#059669' : '#334155',
                    }}
                  >
                    {isCompleted && !isActive ? '✓ ' : ''}
                    {item.num}. {item.title}
                  </div>
                  <div style={layoutStyles.stepDesc}>{item.desc}</div>
                </button>
              );
            })}
          </nav>

          {actionError && (
            <div ref={errorBannerRef} style={detailStyles.actionErrorBanner} role="alert">
              {actionError}
            </div>
          )}

          {children}
        </div>
      </main>
    </div>
  );
};

interface DwgProjectSetupPageProps {
  mode: 'create' | 'edit';
  project?: DwgProjectWorkspace;
  hasLockedMapping?: boolean;
  hasResults?: boolean;
  onBackToWorkspaces: () => void;
  onSwitchMode: () => void;
  onCreatedOrSaved: (project: DwgProjectWorkspace) => void;
  onNavigateStep?: (step: DwgProjectStep) => void;
}

function quickCanonicalKey(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[–—−]/g, '-')
    .replace(/[\s-]+/g, '')
    .replace(/(\D)0+(\d+)$/, '$1$2');
}

export const DwgProjectSetupPage: React.FC<DwgProjectSetupPageProps> = ({
  mode,
  project,
  hasLockedMapping = false,
  hasResults = false,
  onBackToWorkspaces,
  onSwitchMode,
  onCreatedOrSaved,
  onNavigateStep,
}) => {
  const initialCount = project?.declaredRoster?.expectedCount ?? 1;
  const initialNames =
    project?.declaredRoster?.declaredNames && project.declaredRoster.declaredNames.length > 0
      ? [...project.declaredRoster.declaredNames]
      : [''];

  const [projectName, setProjectName] = useState(project?.projectName ?? '');
  const [towerOrScope, setTowerOrScope] = useState(project?.towerOrScope ?? '');
  const [referenceNo, setReferenceNo] = useState(project?.referenceNo ?? '');
  const [expectedCount, setExpectedCount] = useState<number>(initialCount);
  const [countInputText, setCountInputText] = useState<string>(String(initialCount));
  const [declaredNames, setDeclaredNames] = useState<string[]>(initialNames);
  const [pasteInput, setPasteInput] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    const nextCount = project?.declaredRoster?.expectedCount ?? 1;
    const nextNames =
      project?.declaredRoster?.declaredNames && project.declaredRoster.declaredNames.length > 0
        ? [...project.declaredRoster.declaredNames]
        : [''];
    setProjectName(project?.projectName ?? '');
    setTowerOrScope(project?.towerOrScope ?? '');
    setReferenceNo(project?.referenceNo ?? '');
    setExpectedCount(nextCount);
    setCountInputText(String(nextCount));
    setDeclaredNames(nextNames);
    setFormError(null);
  }, [mode, project?.projectId, project?.declaredRoster?.updatedAt]);

  const resizeRoster = (nextRaw: number) => {
    const next = Math.max(1, Math.min(50, Math.round(nextRaw) || 1));
    setExpectedCount(next);
    setCountInputText(String(next));
    setDeclaredNames((prev) => {
      if (next === prev.length) return prev;
      if (next < prev.length) return prev.slice(0, next);
      return [...prev, ...Array<string>(next - prev.length).fill('')];
    });
    setFormError(null);
  };

  const handleApplyPaste = () => {
    const parts = pasteInput
      .split(/[,;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return;
    const capped = parts.slice(0, 50);
    setExpectedCount(capped.length);
    setCountInputText(String(capped.length));
    setDeclaredNames(capped);
    setPasteInput('');
    setFormError(null);
  };

  const duplicateWarning = useMemo(() => {
    const seen = new Map<string, number>();
    for (let i = 0; i < declaredNames.length; i += 1) {
      const val = declaredNames[i]?.trim();
      if (!val) continue;
      const key = quickCanonicalKey(val);
      if (seen.has(key)) {
        return `Elevator ${seen.get(key)! + 1} and Elevator ${i + 1} normalize to the same ID ("${val}").`;
      }
      seen.set(key, i);
    }
    return null;
  }, [declaredNames]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    const trimmedName = projectName.trim();
    if (mode === 'create' && trimmedName.length < 2) {
      setFormError('Please enter a project name (at least 2 characters).');
      return;
    }

    const cleanedNames = declaredNames.map((n) => n.trim());
    if (cleanedNames.length !== expectedCount || cleanedNames.some((n) => n.length === 0)) {
      setFormError('Please enter a G-Sheet elevator name for every elevator slot.');
      return;
    }
    if (duplicateWarning) {
      setFormError(duplicateWarning);
      return;
    }

    setIsSubmitting(true);
    setFormError(null);
    try {
      if (mode === 'create') {
        const created = await createDwgProject({
          projectName: trimmedName,
          towerOrScope: towerOrScope.trim(),
          referenceNo: referenceNo.trim(),
          declaredRoster: {
            expectedCount,
            declaredNames: cleanedNames,
          },
        });
        onCreatedOrSaved(created);
      } else if (project) {
        const updated = await updateDwgDeclaredRoster(project.projectId, {
          expectedCount,
          declaredNames: cleanedNames,
        });
        onCreatedOrSaved(updated);
      }
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Unable to save project and elevator roster.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const formContent = (
    <form onSubmit={handleSubmit} style={styles.card}>
      <div style={styles.cardHeader}>
        <span style={styles.stepPill}>STEP 1 OF 6 • PROJECT &amp; ROSTER</span>
        <h1 style={styles.title}>
          {mode === 'create'
            ? 'Create New DWG CAD Comparison Project'
            : 'Edit Declared Elevator Roster'}
        </h1>
        <p style={styles.subtitle}>
          Enter the exact count and G-Sheet elevator names up front so the CAD scanner can verify
          every uploaded .dwg/.dxf sheet accurately and prevent phantom lift detections.
        </p>
      </div>

      {mode === 'edit' &&
        Boolean(
          project?.rosterVerification ||
            project?.discoverySummary ||
            project?.mappingSummary ||
            hasLockedMapping ||
            hasResults
        ) && (
          <div style={styles.warnBanner}>
            Updating this roster will clear the previous G-Sheet verification scan, sheet mapping,
            and MS2 results so everything stays strictly consistent.
          </div>
        )}

      <section style={styles.section}>
        <h2 style={styles.sectionTitle}>A. Project Information</h2>
        <div style={styles.formGrid}>
          <div style={styles.fieldGroup}>
            <label htmlFor="dwg-setup-project-name" style={styles.label}>
              Project Name {mode === 'create' ? '*' : ''}
            </label>
            <input
              id="dwg-setup-project-name"
              type="text"
              maxLength={120}
              value={projectName}
              disabled={mode === 'edit' || isSubmitting}
              onChange={(e) => setProjectName(e.target.value)}
              placeholder="e.g., Godrej Reserve - Tower 3 (CAD)"
              style={{
                ...styles.input,
                backgroundColor: mode === 'edit' ? '#F1F5F9' : '#FFFFFF',
              }}
              autoFocus={mode === 'create'}
            />
          </div>

          <div style={styles.fieldGroup}>
            <label htmlFor="dwg-setup-scope" style={styles.label}>
              Tower / Lift Group (Optional)
            </label>
            <input
              id="dwg-setup-scope"
              type="text"
              maxLength={120}
              value={towerOrScope}
              disabled={mode === 'edit' || isSubmitting}
              onChange={(e) => setTowerOrScope(e.target.value)}
              placeholder="e.g., Tower 1 PE01-PE06"
              style={{
                ...styles.input,
                backgroundColor: mode === 'edit' ? '#F1F5F9' : '#FFFFFF',
              }}
            />
          </div>

          <div style={styles.fieldGroup}>
            <label htmlFor="dwg-setup-ref" style={styles.label}>
              Order / Reference No. (Optional)
            </label>
            <input
              id="dwg-setup-ref"
              type="text"
              maxLength={80}
              value={referenceNo}
              disabled={mode === 'edit' || isSubmitting}
              onChange={(e) => setReferenceNo(e.target.value)}
              placeholder="e.g., T-0009440925"
              style={{
                ...styles.input,
                backgroundColor: mode === 'edit' ? '#F1F5F9' : '#FFFFFF',
              }}
            />
          </div>
        </div>
      </section>

      <section style={styles.section}>
        <h2 style={styles.sectionTitle}>B. Elevators in This CAD Drawing Package</h2>

        <div style={styles.countRow}>
          <label htmlFor="dwg-setup-elev-count" style={styles.label}>
            Number of Elevators Present in Sheets *
          </label>
          <div style={styles.stepperControls}>
            <button
              type="button"
              style={styles.countBtn}
              disabled={isSubmitting}
              aria-label="Decrease elevator count"
              onClick={() => resizeRoster(expectedCount - 1)}
            >
              −
            </button>
            <input
              id="dwg-setup-elev-count"
              type="number"
              min={1}
              max={50}
              disabled={isSubmitting}
              value={countInputText}
              onChange={(e) => {
                const raw = e.target.value;
                setCountInputText(raw);
                const parsed = Number(raw);
                if (raw.trim() !== '' && Number.isInteger(parsed) && parsed >= 1 && parsed <= 50) {
                  resizeRoster(parsed);
                }
              }}
              onBlur={() => {
                const parsed = Number(countInputText);
                if (
                  countInputText.trim() === '' ||
                  !Number.isInteger(parsed) ||
                  parsed < 1 ||
                  parsed > 50
                ) {
                  setCountInputText(String(expectedCount));
                }
              }}
              style={styles.countInput}
            />
            <button
              type="button"
              style={styles.countBtn}
              disabled={isSubmitting}
              aria-label="Increase elevator count"
              onClick={() => resizeRoster(expectedCount + 1)}
            >
              +
            </button>
          </div>
        </div>

        <div style={styles.pasteRow}>
          <input
            type="text"
            disabled={isSubmitting}
            value={pasteInput}
            onChange={(e) => setPasteInput(e.target.value)}
            placeholder="Quick-fill: paste comma-separated names (e.g. T1-PE01, T1-PE02, T1-PE03)"
            style={styles.pasteInput}
          />
          <button
            type="button"
            style={styles.pasteBtn}
            disabled={isSubmitting}
            onClick={handleApplyPaste}
          >
            Fill Names
          </button>
        </div>

        <div style={styles.nameList}>
          {declaredNames.map((val, idx) => (
            <div key={idx} style={styles.nameRow}>
              <span style={styles.nameIndex}>Elevator {idx + 1}</span>
              <input
                type="text"
                maxLength={32}
                disabled={isSubmitting}
                value={val}
                aria-label={`G-Sheet Elevator Name ${idx + 1}`}
                placeholder="e.g. T1-PE01, B-FL01, FL 01"
                onChange={(e) => {
                  const nextVal = e.target.value;
                  setDeclaredNames((prev) => prev.map((item, i) => (i === idx ? nextVal : item)));
                  setFormError(null);
                }}
                style={styles.nameInput}
              />
            </div>
          ))}
        </div>
      </section>

      {(formError || duplicateWarning) && (
        <div style={styles.errorBox} role="alert">
          {formError || duplicateWarning}
        </div>
      )}

      <div style={styles.actions}>
        <button
          type="button"
          disabled={isSubmitting}
          style={{
            ...styles.cancelBtn,
            opacity: isSubmitting ? 0.6 : 1,
            cursor: isSubmitting ? 'not-allowed' : 'pointer',
          }}
          onClick={
            mode === 'edit' && onNavigateStep
              ? () => {
                  if (!isSubmitting) onNavigateStep('upload');
                }
              : onBackToWorkspaces
          }
        >
          {mode === 'edit' ? '← Back to Upload CAD' : 'Cancel'}
        </button>
        <button
          type="submit"
          disabled={isSubmitting}
          style={{
            ...styles.submitBtn,
            opacity: isSubmitting ? 0.7 : 1,
            cursor: isSubmitting ? 'wait' : 'pointer',
          }}
        >
          {isSubmitting
            ? 'Saving...'
            : mode === 'create'
              ? 'Create Project & Upload CAD Files →'
              : 'Save & Continue to Upload CAD Files →'}
        </button>
      </div>
    </form>
  );

  if (mode === 'edit' && project) {
    return (
      <DwgWizardLayout
        project={project}
        activeStep="setup"
        hasLockedMapping={hasLockedMapping}
        hasResults={hasResults}
        isBusy={isSubmitting}
        onNavigateStep={onNavigateStep}
        onBackToWorkspaces={onBackToWorkspaces}
        onSwitchMode={onSwitchMode}
      >
        <div style={styles.centerWrap}>{formContent}</div>
      </DwgWizardLayout>
    );
  }

  return (
    <div style={styles.page}>
      <AppHeader
        title="New DWG CAD Comparison Project"
        subtitle="Step 1: Project Details & Expected Elevator Roster"
        disabled={isSubmitting}
        onSwitchMode={() => {
          if (!isSubmitting) onSwitchMode();
        }}
        rightContent={
          <button
            type="button"
            style={{
              ...styles.backBtn,
              opacity: isSubmitting ? 0.55 : 1,
              cursor: isSubmitting ? 'not-allowed' : 'pointer',
            }}
            disabled={isSubmitting}
            onClick={onBackToWorkspaces}
          >
            ← All DWG Projects
          </button>
        }
      />
      <main style={styles.main}>
        <div style={styles.centerWrap}>{formContent}</div>
      </main>
    </div>
  );
};

const layoutStyles: Record<string, React.CSSProperties> = {
  stepperGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
    gap: '10px',
    marginBottom: '20px',
  },
  stepButton: {
    textAlign: 'left',
    borderRadius: '10px',
    padding: '10px 12px',
    transition: 'border-color 140ms ease, background-color 140ms ease',
  },
  stepTitle: {
    fontSize: '12px',
    fontWeight: 700,
    marginBottom: '2px',
    whiteSpace: 'nowrap',
  },
  stepDesc: {
    fontSize: '11px',
    color: '#64748B',
    lineHeight: '1.3',
  },
};

const styles: Record<string, React.CSSProperties> = {
  page: {
    display: 'flex',
    flexDirection: 'column',
    minHeight: '100vh',
    backgroundColor: '#F8FAFC',
  },
  main: {
    flex: 1,
    padding: '32px 24px',
  },
  backBtn: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #CBD5E1',
    color: '#334155',
    fontSize: '13px',
    fontWeight: 600,
    padding: '7px 14px',
    borderRadius: '6px',
    cursor: 'pointer',
  },
  centerWrap: {
    maxWidth: '820px',
    margin: '0 auto',
  },
  card: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #E2E8F0',
    borderRadius: '14px',
    padding: '28px 32px',
    boxShadow: '0 4px 16px rgba(15, 23, 42, 0.04)',
  },
  cardHeader: {
    marginBottom: '22px',
  },
  stepPill: {
    display: 'inline-block',
    fontSize: '11px',
    fontWeight: 700,
    color: '#0055D4',
    backgroundColor: '#EFF6FF',
    border: '1px solid #BFDBFE',
    padding: '3px 10px',
    borderRadius: '999px',
    marginBottom: '10px',
    letterSpacing: '0.03em',
  },
  title: {
    fontSize: '22px',
    fontWeight: 700,
    color: '#0F172A',
    margin: '0 0 6px 0',
  },
  subtitle: {
    fontSize: '13.5px',
    color: '#64748B',
    margin: 0,
    lineHeight: '1.5',
  },
  warnBanner: {
    backgroundColor: '#FFFBEB',
    border: '1px solid #FDE68A',
    color: '#92400E',
    borderRadius: '8px',
    padding: '10px 14px',
    fontSize: '12.5px',
    marginBottom: '18px',
  },
  section: {
    borderTop: '1px solid #F1F5F9',
    paddingTop: '18px',
    marginTop: '18px',
  },
  sectionTitle: {
    fontSize: '14px',
    fontWeight: 700,
    color: '#0F172A',
    margin: '0 0 12px 0',
  },
  formGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
    gap: '14px',
  },
  fieldGroup: {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
  },
  label: {
    fontSize: '12.5px',
    fontWeight: 600,
    color: '#334155',
  },
  input: {
    height: '38px',
    padding: '0 12px',
    borderRadius: '8px',
    border: '1px solid #CBD5E1',
    fontSize: '13px',
    color: '#0F172A',
    outline: 'none',
  },
  countRow: {
    display: 'flex',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '12px',
    marginBottom: '14px',
  },
  stepperControls: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
  },
  countBtn: {
    width: '36px',
    height: '36px',
    borderRadius: '8px',
    border: '1px solid #CBD5E1',
    backgroundColor: '#F8FAFC',
    fontSize: '18px',
    fontWeight: 600,
    color: '#0F172A',
    cursor: 'pointer',
  },
  countInput: {
    width: '68px',
    height: '36px',
    textAlign: 'center',
    borderRadius: '8px',
    border: '1px solid #CBD5E1',
    fontSize: '14px',
    fontWeight: 700,
    color: '#0F172A',
  },
  pasteRow: {
    display: 'flex',
    gap: '8px',
    marginBottom: '14px',
  },
  pasteInput: {
    flex: 1,
    height: '36px',
    padding: '0 12px',
    borderRadius: '8px',
    border: '1px dashed #94A3B8',
    fontSize: '12.5px',
    color: '#0F172A',
    backgroundColor: '#F8FAFC',
  },
  pasteBtn: {
    backgroundColor: '#EFF6FF',
    border: '1px solid #BFDBFE',
    color: '#0055D4',
    fontSize: '12.5px',
    fontWeight: 600,
    padding: '0 14px',
    borderRadius: '8px',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  },
  nameList: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
    gap: '10px',
  },
  nameRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    backgroundColor: '#F8FAFC',
    border: '1px solid #E2E8F0',
    borderRadius: '8px',
    padding: '6px 10px',
  },
  nameIndex: {
    fontSize: '12px',
    fontWeight: 600,
    color: '#475569',
    minWidth: '70px',
  },
  nameInput: {
    flex: 1,
    height: '32px',
    padding: '0 10px',
    borderRadius: '6px',
    border: '1px solid #CBD5E1',
    fontSize: '13px',
    fontWeight: 600,
    color: '#0F172A',
    backgroundColor: '#FFFFFF',
  },
  errorBox: {
    marginTop: '16px',
    backgroundColor: '#FEF2F2',
    border: '1px solid #FECACA',
    color: '#B91C1C',
    padding: '10px 14px',
    borderRadius: '8px',
    fontSize: '12.5px',
    fontWeight: 500,
  },
  actions: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '12px',
    marginTop: '24px',
    paddingTop: '18px',
    borderTop: '1px solid #F1F5F9',
  },
  cancelBtn: {
    backgroundColor: '#F8FAFC',
    border: '1px solid #CBD5E1',
    color: '#334155',
    fontSize: '13px',
    fontWeight: 600,
    padding: '9px 16px',
    borderRadius: '8px',
    cursor: 'pointer',
  },
  submitBtn: {
    backgroundColor: '#0055D4',
    border: 'none',
    color: '#FFFFFF',
    fontSize: '13.5px',
    fontWeight: 700,
    padding: '10px 20px',
    borderRadius: '8px',
    cursor: 'pointer',
  },
};
