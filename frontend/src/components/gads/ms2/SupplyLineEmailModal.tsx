import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { GadProjectActionSummary } from '../../../types/gad.js';
import {
  ActionSummaryFilterOptions,
  buildSupplyLineEmailDraft,
} from '../../../utils/actionSummaryEmail.js';
import type { GadMs2ProjectLike } from './ActionSummaryView.js';

export interface SupplyLineEmailModalProps {
  project: GadMs2ProjectLike;
  actionSummary: GadProjectActionSummary;
  initialOptions?: Partial<ActionSummaryFilterOptions>;
  initialElevatorFilter?: string;
  onClose: () => void;
}

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  'a[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

type CopyTarget = 'subject' | 'body' | 'all' | null;

async function copyTextWithFallback(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }
  if (typeof document === 'undefined') return false;
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.top = '-9999px';
  ta.style.left = '-9999px';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    document.body.removeChild(ta);
  }
  return ok;
}

function toProjectSlug(projectName: string): string {
  const cleaned = projectName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'gad-project';
}

export const SupplyLineEmailModal: React.FC<SupplyLineEmailModalProps> = ({
  project,
  actionSummary,
  initialOptions,
  initialElevatorFilter,
  onClose,
}) => {
  const hasScopedElevator = Boolean(
    initialElevatorFilter && initialElevatorFilter !== 'ALL'
  );
  const [includeMissing, setIncludeMissing] = useState<boolean>(
    initialOptions?.includeMissing ?? false
  );
  const [includeVerification, setIncludeVerification] = useState<boolean>(
    initialOptions?.includeVerification ?? false
  );
  const [includeLocalNotes, setIncludeLocalNotes] = useState<boolean>(
    initialOptions?.includeLocalNotes ?? false
  );
  const [groupIdenticalLifts, setGroupIdenticalLifts] = useState<boolean>(
    initialOptions?.groupIdenticalLifts ?? true
  );
  const [includeSheetRefs, setIncludeSheetRefs] = useState<boolean>(
    initialOptions?.includeSheetRefs ?? false
  );
  const [selectedElevatorOnly, setSelectedElevatorOnly] = useState<boolean>(
    hasScopedElevator
  );

  const options: ActionSummaryFilterOptions = useMemo(
    () => ({
      includeMissing,
      includeVerification,
      includeLocalNotes,
      groupIdenticalLifts,
      includeSheetRefs,
      selectedElevatorId:
        hasScopedElevator && selectedElevatorOnly ? initialElevatorFilter : 'ALL',
    }),
    [
      includeMissing,
      includeVerification,
      includeLocalNotes,
      groupIdenticalLifts,
      includeSheetRefs,
      hasScopedElevator,
      selectedElevatorOnly,
      initialElevatorFilter,
    ]
  );

  const generatedDraft = useMemo(
    () => buildSupplyLineEmailDraft(project, actionSummary, options),
    [project, actionSummary, options]
  );

  const [subject, setSubject] = useState<string>(generatedDraft.subject);
  const [body, setBody] = useState<string>(generatedDraft.body);
  const [hasManualEdits, setHasManualEdits] = useState<boolean>(false);
  const [copiedTarget, setCopiedTarget] = useState<CopyTarget>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const modalCardRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!hasManualEdits) {
      setSubject(generatedDraft.subject);
      setBody(generatedDraft.body);
    }
  }, [generatedDraft, hasManualEdits]);

  useEffect(() => {
    const previouslyFocused =
      typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const container = modalCardRef.current;
    if (container) {
      const focusables = Array.from(
        container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
      ).filter((el) => el.offsetParent !== null || el.getClientRects().length > 0);
      if (focusables.length > 0) {
        focusables[0]!.focus();
      } else {
        container.focus();
      }
    }
    return () => {
      if (previouslyFocused && typeof previouslyFocused.focus === 'function') {
        previouslyFocused.focus();
      }
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Tab') {
        const container = modalCardRef.current;
        if (!container) return;
        const focusables = Array.from(
          container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
        ).filter((el) => el.offsetParent !== null || el.getClientRects().length > 0);
        if (focusables.length === 0) {
          e.preventDefault();
          container.focus();
          return;
        }
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        const active = document.activeElement;
        if (e.shiftKey) {
          if (active === first || !container.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (active === last || !container.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      } else if (e.key === 'Escape') {
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const handleResetToGenerated = () => {
    setSubject(generatedDraft.subject);
    setBody(generatedDraft.body);
    setHasManualEdits(false);
    setCopyError(null);
  };

  const handleCopy = async (target: Exclude<CopyTarget, null>) => {
    setCopyError(null);
    const payload =
      target === 'subject'
        ? subject
        : target === 'body'
          ? body
          : `Subject: ${subject}\n\n${body}`;

    const ok = await copyTextWithFallback(payload);
    if (!ok) {
      setCopyError('Clipboard access was blocked by the browser. Select the text and copy manually.');
      return;
    }

    setCopiedTarget(target);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedTarget(null);
      copyTimerRef.current = null;
    }, 2500);
  };

  const handleDownloadTxt = () => {
    const content = `Subject: ${subject}\n\n${body}\n`;
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${toProjectSlug(project.projectName)}-supply-line-summary.txt`;
    document.body.appendChild(a);
    try {
      a.click();
    } finally {
      if (a.parentNode) {
        a.parentNode.removeChild(a);
      }
      window.setTimeout(() => {
        URL.revokeObjectURL(url);
      }, 1000);
    }
  };

  const handleDownloadEml = () => {
    const safeSubject = subject.replace(/[\r\n]+/g, ' ').trim();
    const crlfBody = body.replace(/\r?\n/g, '\r\n');
    const eml = [
      'X-Unsent: 1',
      `Subject: ${safeSubject}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: 8bit',
      '',
      crlfBody,
      '',
    ].join('\r\n');
    const blob = new Blob([eml], { type: 'message/rfc822;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${toProjectSlug(project.projectName)}-supply-line-changes.eml`;
    document.body.appendChild(a);
    try {
      a.click();
    } finally {
      if (a.parentNode) {
        a.parentNode.removeChild(a);
      }
      window.setTimeout(() => {
        URL.revokeObjectURL(url);
      }, 1000);
    }
  };

  return (
    <div
      style={styles.backdrop}
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Preview & Copy Supply Line Email"
    >
      <div
        ref={modalCardRef}
        tabIndex={-1}
        style={styles.modalCard}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={styles.header}>
          <div>
            <h2 style={styles.title}>Supply-Line Email Draft</h2>
            <p style={styles.subtitle}>
              100% deterministic offline draft ready for Outlook or Gmail — customize filters or edit text directly.
            </p>
          </div>
          <button type="button" onClick={onClose} style={styles.closeBtn} aria-label="Close modal">
            Close ✕
          </button>
        </div>

        {/* Filter & Grouping Toggles */}
        <div style={styles.toggleBar}>
          <label style={styles.toggleLabel}>
            <input
              type="checkbox"
              checked={includeMissing}
              onChange={(e) => setIncludeMissing(e.target.checked)}
            />
            <span>Include Missing / Not Detected Values ({actionSummary.totals.missingValues})</span>
          </label>

          <label style={styles.toggleLabel}>
            <input
              type="checkbox"
              checked={includeVerification}
              onChange={(e) => setIncludeVerification(e.target.checked)}
            />
            <span>Include Needs Verification ({actionSummary.totals.needsVerification})</span>
          </label>

          <label style={styles.toggleLabel}>
            <input
              type="checkbox"
              checked={includeLocalNotes}
              onChange={(e) => setIncludeLocalNotes(e.target.checked)}
            />
            <span>Include Local Construction Notes ({actionSummary.totals.localNotes})</span>
          </label>

          <label style={styles.toggleLabel}>
            <input
              type="checkbox"
              checked={groupIdenticalLifts}
              onChange={(e) => setGroupIdenticalLifts(e.target.checked)}
            />
            <span>Group identical lifts</span>
          </label>

          <label style={styles.toggleLabel}>
            <input
              type="checkbox"
              checked={includeSheetRefs}
              onChange={(e) => setIncludeSheetRefs(e.target.checked)}
            />
            <span>Include sheet/page refs</span>
          </label>

          {hasScopedElevator && (
            <label style={styles.toggleLabel}>
              <input
                type="checkbox"
                checked={selectedElevatorOnly}
                onChange={(e) => setSelectedElevatorOnly(e.target.checked)}
              />
              <span>Selected lift only ({initialElevatorFilter})</span>
            </label>
          )}
        </div>

        {hasManualEdits && (
          <div style={styles.manualEditBanner}>
            <span>
              Manual edits active — toggles will not overwrite your text unless you reset.
            </span>
            <button type="button" onClick={handleResetToGenerated} style={styles.resetBtn}>
              Reset to Generated
            </button>
          </div>
        )}

        {copyError && (
          <div style={styles.errorBox} role="alert">
            {copyError}
          </div>
        )}

        {/* Subject Line */}
        <div style={styles.fieldGroup}>
          <label htmlFor="sl-email-subject" style={styles.fieldLabel}>
            Email Subject
          </label>
          <div style={styles.subjectRow}>
            <input
              id="sl-email-subject"
              type="text"
              value={subject}
              onChange={(e) => {
                setSubject(e.target.value);
                setHasManualEdits(true);
              }}
              style={styles.subjectInput}
            />
            <button
              type="button"
              onClick={() => void handleCopy('subject')}
              style={styles.secondaryBtn}
            >
              {copiedTarget === 'subject' ? 'Copied!' : 'Copy Subject'}
            </button>
          </div>
        </div>

        {/* Email Body */}
        <div style={styles.fieldGroup}>
          <div style={styles.bodyLabelRow}>
            <label htmlFor="sl-email-body" style={styles.fieldLabel}>
              Email Body
            </label>
            {hasManualEdits && (
              <button type="button" onClick={handleResetToGenerated} style={styles.linkBtn}>
                Reset to Generated
              </button>
            )}
          </div>
          <textarea
            id="sl-email-body"
            value={body}
            onChange={(e) => {
              setBody(e.target.value);
              setHasManualEdits(true);
            }}
            style={styles.bodyTextarea}
          />
        </div>

        {/* Footer Actions */}
        <div style={styles.footer}>
          <div style={styles.footerLeft}>
            <button
              type="button"
              onClick={() => void handleCopy('body')}
              style={styles.primaryBtn}
            >
              {copiedTarget === 'body' ? 'Copied!' : 'Copy Email Body'}
            </button>
            <button
              type="button"
              onClick={() => void handleCopy('all')}
              style={styles.secondaryBtn}
            >
              {copiedTarget === 'all' ? 'Copied!' : 'Copy Subject + Body'}
            </button>
            <button type="button" onClick={handleDownloadTxt} style={styles.secondaryBtn}>
              Download .txt
            </button>
            <button type="button" onClick={handleDownloadEml} style={styles.secondaryBtn}>
              Download .eml (Outlook)
            </button>
          </div>
          <button type="button" onClick={onClose} style={styles.closeFooterBtn}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
};

const styles: Record<string, React.CSSProperties> = {
  backdrop: {
    position: 'fixed',
    inset: 0,
    zIndex: 1100,
    backgroundColor: 'rgba(15, 23, 42, 0.6)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '20px',
  },
  modalCard: {
    width: '100%',
    maxWidth: '860px',
    maxHeight: '90vh',
    overflowY: 'auto',
    backgroundColor: '#FFFFFF',
    borderRadius: '14px',
    border: '1px solid #CBD5E1',
    boxShadow: '0 20px 50px rgba(15, 23, 42, 0.25)',
    padding: '20px 22px',
    display: 'flex',
    flexDirection: 'column',
    gap: '14px',
  },
  header: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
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
    fontSize: '12px',
    color: '#475569',
  },
  closeBtn: {
    padding: '6px 10px',
    borderRadius: '8px',
    border: '1px solid #CBD5E1',
    backgroundColor: '#F8FAFC',
    color: '#334155',
    fontSize: '12px',
    fontWeight: 600,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  },
  toggleBar: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '12px',
    backgroundColor: '#F8FAFC',
    border: '1px solid #E2E8F0',
    borderRadius: '10px',
    padding: '10px 12px',
  },
  toggleLabel: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    fontSize: '12px',
    fontWeight: 600,
    color: '#1E293B',
    cursor: 'pointer',
  },
  manualEditBanner: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '10px',
    flexWrap: 'wrap',
    padding: '8px 12px',
    borderRadius: '8px',
    backgroundColor: '#EFF6FF',
    border: '1px solid #BFDBFE',
    color: '#1E40AF',
    fontSize: '12px',
    fontWeight: 600,
  },
  resetBtn: {
    padding: '4px 10px',
    borderRadius: '6px',
    border: '1px solid #93C5FD',
    backgroundColor: '#FFFFFF',
    color: '#1D4ED8',
    fontSize: '12px',
    fontWeight: 600,
    cursor: 'pointer',
  },
  errorBox: {
    padding: '8px 12px',
    borderRadius: '8px',
    backgroundColor: '#FEF2F2',
    border: '1px solid #FECACA',
    color: '#B91C1C',
    fontSize: '12px',
    fontWeight: 600,
  },
  fieldGroup: {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
  },
  bodyLabelRow: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  fieldLabel: {
    fontSize: '12px',
    fontWeight: 700,
    color: '#334155',
  },
  linkBtn: {
    backgroundColor: 'transparent',
    border: 'none',
    color: '#1D4ED8',
    fontSize: '12px',
    fontWeight: 600,
    cursor: 'pointer',
    padding: 0,
  },
  subjectRow: {
    display: 'flex',
    gap: '8px',
    flexWrap: 'wrap',
  },
  subjectInput: {
    flex: '1 1 320px',
    padding: '8px 10px',
    borderRadius: '8px',
    border: '1px solid #CBD5E1',
    fontSize: '13px',
    fontWeight: 600,
    color: '#0F172A',
  },
  bodyTextarea: {
    width: '100%',
    minHeight: '320px',
    boxSizing: 'border-box',
    padding: '12px',
    borderRadius: '8px',
    border: '1px solid #CBD5E1',
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
    fontSize: '12px',
    lineHeight: 1.55,
    color: '#0F172A',
    resize: 'vertical',
  },
  footer: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: '10px',
    paddingTop: '4px',
  },
  footerLeft: {
    display: 'flex',
    gap: '8px',
    flexWrap: 'wrap',
  },
  primaryBtn: {
    backgroundColor: '#0055D4',
    color: '#FFFFFF',
    border: '1px solid #0055D4',
    padding: '8px 14px',
    borderRadius: '8px',
    fontSize: '13px',
    fontWeight: 600,
    cursor: 'pointer',
  },
  secondaryBtn: {
    backgroundColor: '#FFFFFF',
    color: '#0F172A',
    border: '1px solid #CBD5E1',
    padding: '8px 14px',
    borderRadius: '8px',
    fontSize: '13px',
    fontWeight: 600,
    cursor: 'pointer',
  },
  closeFooterBtn: {
    backgroundColor: '#F8FAFC',
    color: '#475569',
    border: '1px solid #CBD5E1',
    padding: '8px 14px',
    borderRadius: '8px',
    fontSize: '13px',
    fontWeight: 600,
    cursor: 'pointer',
  },
};
