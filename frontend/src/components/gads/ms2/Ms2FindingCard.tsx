import React from 'react';
import { getGadRedlineCropUrl, getGadThumbnailUrl } from '../../../services/gadApi.js';
import type {
  GadComparisonFinding,
  GadEngineerSignOff,
  GadFindingLayer,
  GadMs2Classification,
} from '../../../types/gad.js';
import type {
  ProofOverlayPaneSource,
  ProofPaneSource,
} from '../../common/HighResProofViewerModal.js';
import { gadMs2DashboardStyles as styles } from './GadMs2Dashboard.styles.js';

const CLASSIFICATION_META: Record<
  GadMs2Classification,
  { label: string; bg: string; border: string; text: string }
> = {
  SUPPLY_LINE_IMPACT: {
    label: 'Supply-Line Impact',
    bg: '#FEF2F2',
    border: '#FECACA',
    text: '#B91C1C',
  },
  REQUIRES_ENGINEERING_REVIEW: {
    label: 'Needs Engineering Review',
    bg: '#FFFBEB',
    border: '#FDE68A',
    text: '#B45309',
  },
  LOCAL_CONSTRUCTION_ONLY: {
    label: 'Local Construction Only',
    bg: '#ECFDF5',
    border: '#A7F3D0',
    text: '#047857',
  },
};

const LAYER_LABELS: Record<GadFindingLayer, string> = {
  SPEC_DIMENSION_DIFF: 'Spec & Dimension Diff',
  FLOOR_CHART_DIFF: 'Floor-Chart Diff',
  MARKUP_OR_COVERAGE: 'Markup / Coverage',
};

const DECISION_LABELS: Record<GadEngineerSignOff['decision'], string> = {
  CONFIRMED_SL_IMPACT: 'Confirm SL Impact',
  CONFIRMED_LOCAL_ONLY: 'Confirm Local Only',
  FLAGGED_CUSTOMER_CLARIFICATION: 'Flag Customer Clarification',
};

export interface ProofViewerRequest {
  title: string;
  subtitle?: string;
  leftPane?: ProofPaneSource | null;
  rightPane?: ProofPaneSource | null;
  overlayPane?: ProofOverlayPaneSource | null;
  initialFocusPane?: 'split' | 'left' | 'right' | 'overlay';
  primaryToggleLabel?: string;
  altToggleLabel?: string;
}

export interface Ms2FindingCardProps {
  projectId: string;
  cacheVersion: string;
  finding: GadComparisonFinding;
  draftDecision?: GadEngineerSignOff['decision'];
  draftComment?: string;
  isSaving: boolean;
  onChangeDecision: (findingId: string, decision: GadEngineerSignOff['decision']) => void;
  onChangeComment: (findingId: string, comment: string) => void;
  onSaveSignOff: (finding: GadComparisonFinding) => void;
  onOpenProofViewer: (request: ProofViewerRequest) => void;
  getThumbnailUrl?: typeof getGadThumbnailUrl;
  getRedlineCropUrl?: typeof getGadRedlineCropUrl;
  getOverlayUrl?: (slPageNumber: number, approvedPageNumber: number) => string;
}

export const Ms2FindingCard: React.FC<Ms2FindingCardProps> = ({
  projectId,
  cacheVersion,
  finding,
  draftDecision,
  draftComment,
  isSaving,
  onChangeDecision,
  onChangeComment,
  onSaveSignOff,
  onOpenProofViewer,
  getThumbnailUrl = getGadThumbnailUrl,
  getRedlineCropUrl = getGadRedlineCropUrl,
  getOverlayUrl,
}) => {
  const effClass = finding.signOff?.effectiveClassification ?? finding.classification;
  const meta = CLASSIFICATION_META[effClass];
  const currentDecision =
    draftDecision ??
    finding.signOff?.decision ??
    (finding.classification === 'SUPPLY_LINE_IMPACT'
      ? 'CONFIRMED_SL_IMPACT'
      : finding.classification === 'LOCAL_CONSTRUCTION_ONLY'
        ? 'CONFIRMED_LOCAL_ONLY'
        : 'FLAGGED_CUSTOMER_CLARIFICATION');
  const currentComment = draftComment ?? finding.signOff?.comment ?? '';

  // Keep inline card thumbnails lightweight ('normalized'); load 2600px 'hires' only in the proof modal.
  const slNormalizedPageUrl = finding.slPageNumber
    ? getThumbnailUrl(projectId, 'sl', finding.slPageNumber, cacheVersion, 'normalized')
    : null;
  const appNormalizedPageUrl = finding.approvedPageNumber
    ? getThumbnailUrl(projectId, 'approved', finding.approvedPageNumber, cacheVersion, 'normalized')
    : null;

  const slHiResPageUrl = finding.slPageNumber
    ? getThumbnailUrl(projectId, 'sl', finding.slPageNumber, cacheVersion, 'hires')
    : null;
  const appHiResPageUrl = finding.approvedPageNumber
    ? getThumbnailUrl(projectId, 'approved', finding.approvedPageNumber, cacheVersion, 'hires')
    : null;

  const slInlineImgSrc = finding.slCropFilename
    ? getRedlineCropUrl(projectId, finding.slCropFilename, cacheVersion)
    : slNormalizedPageUrl;
  const appInlineImgSrc = finding.approvedCropFilename
    ? getRedlineCropUrl(projectId, finding.approvedCropFilename, cacheVersion)
    : appNormalizedPageUrl;

  const slModalSrc = finding.slCropFilename
    ? getRedlineCropUrl(projectId, finding.slCropFilename, cacheVersion)
    : slHiResPageUrl;
  const appModalSrc = finding.approvedCropFilename
    ? getRedlineCropUrl(projectId, finding.approvedCropFilename, cacheVersion)
    : appHiResPageUrl;

  const isRelocatedTable = Boolean(finding.sheetCode?.includes('↔'));
  const isUnmatchedApproved = finding.parameterKey === 'unmatched_approved_sheet';
  const isUnmatchedSl = finding.parameterKey === 'unmatched_sl_sheet';
  const isScannedVisualComment =
    finding.parameterKey === 'scanned_redline_ink' ||
    finding.parameterKey === 'scanned_black_handwriting' ||
    finding.parameterKey === 'scanned_crossout';
  const defaultProofFocus: 'split' | 'left' | 'right' =
    slInlineImgSrc && appInlineImgSrc ? 'split' : appInlineImgSrc ? 'right' : 'left';
  const zoomBtnLabel =
    slInlineImgSrc && appInlineImgSrc
      ? 'Compare Hi-Res Side-by-Side'
      : appInlineImgSrc
        ? 'Inspect Hi-Res Approved Sheet'
        : 'Inspect Hi-Res SL Sheet';

  const handleOpenProof = (focusPane: 'split' | 'left' | 'right') => {
    const leftPane: ProofPaneSource | null = slModalSrc
      ? {
          label: `Supply-Line${finding.slPageNumber ? ` (p.${finding.slPageNumber})` : ''}`,
          src: slModalSrc,
          ...(finding.slCropFilename && slHiResPageUrl
            ? {
                altSrc: slHiResPageUrl,
                altLabel: `Supply-Line Full Hi-Res Sheet (p.${finding.slPageNumber})`,
              }
            : {}),
        }
      : null;
    const rightPane: ProofPaneSource | null = appModalSrc
      ? {
          label: `Customer-Approved${finding.approvedPageNumber ? ` (p.${finding.approvedPageNumber})` : ''}`,
          src: appModalSrc,
          ...(finding.approvedCropFilename && appHiResPageUrl
            ? {
                altSrc: appHiResPageUrl,
                altLabel: `Customer-Approved Full Hi-Res Sheet (p.${finding.approvedPageNumber})`,
              }
            : {}),
        }
      : null;

    const overlayPane: ProofOverlayPaneSource | null =
      finding.slPageNumber !== null && finding.approvedPageNumber !== null && getOverlayUrl
        ? {
            label: 'CAD Diff Overlay',
            src: getOverlayUrl(finding.slPageNumber, finding.approvedPageNumber),
          }
        : null;

    const hasCropAlt = Boolean(
      (finding.slCropFilename && slHiResPageUrl) ||
        (finding.approvedCropFilename && appHiResPageUrl)
    );

    onOpenProofViewer({
      title: `${finding.findingId.toUpperCase()} — ${finding.title}`,
      subtitle: `Sheet ${finding.sheetCode ?? finding.sheetCategory} • SL p.${finding.slPageNumber ?? '—'} vs Approved p.${finding.approvedPageNumber ?? '—'}`,
      leftPane,
      rightPane,
      overlayPane,
      initialFocusPane: focusPane,
      ...(hasCropAlt
        ? {
            primaryToggleLabel: 'Redline Crops',
            altToggleLabel: 'Full Hi-Res Sheets',
          }
        : {}),
    });
  };

  return (
    <article style={styles.findingCard}>
      <div style={styles.cardHeader}>
        <div style={styles.cardBadges}>
          <span
            style={{
              ...styles.classBadge,
              backgroundColor: meta.bg,
              borderColor: meta.border,
              color: meta.text,
            }}
          >
            {meta.label}
          </span>
          <span style={styles.layerBadge}>{LAYER_LABELS[finding.layer]}</span>
          {finding.locationLabel && finding.approvedPageNumber && (
            <span style={styles.similarBadge}>
              Page {finding.approvedPageNumber} · {finding.locationLabel}
            </span>
          )}
          {isRelocatedTable && <span style={styles.relocatedBadge}>Relocated Table</span>}
          {isUnmatchedApproved && (
            <span style={styles.coverageExtraBadge}>Approved Extra Sheet</span>
          )}
          {isUnmatchedSl && <span style={styles.coverageMissingBadge}>Missing From Approved</span>}
          {finding.similarToExpanded && (
            <span style={styles.similarBadge}>Similar-To Inherited</span>
          )}
          {finding.signOff && (
            <span style={styles.signedOffBadge}>
              Signed Off: {DECISION_LABELS[finding.signOff.decision]}
            </span>
          )}
        </div>
        <span style={styles.findingIdText}>{finding.findingId}</span>
      </div>

      <h3 style={styles.cardTitle}>{finding.title}</h3>
      <div style={styles.metaLine}>
        <span>
          <strong>Elevators:</strong>{' '}
          {finding.elevatorIds.length > 0 ? finding.elevatorIds.join(', ') : 'Fleet'}
        </span>
        <span>
          <strong>Sheet:</strong> {finding.sheetCode ?? finding.sheetCategory}
        </span>
        <span>
          <strong>Pages:</strong> SL p.{finding.slPageNumber ?? '—'} vs Approved p.
          {finding.approvedPageNumber ?? '—'}
        </span>
      </div>

      <p style={styles.rationaleText}>{finding.rationale}</p>

      {/* Side-by-Side Values */}
      <div style={styles.compareBoxes}>
        <div style={styles.valueBox}>
          <span style={styles.boxLabel}>Supply-Line Baseline</span>
          <div style={styles.boxValue}>{finding.slValue ?? '—'}</div>
        </div>
        <div style={styles.valueBox}>
          <span style={styles.boxLabel}>Customer-Approved</span>
          <div style={styles.boxValue}>
            {isScannedVisualComment
              ? 'Visual comment preview — inspect crop / Hi-Res sheet below'
              : finding.approvedValue ?? '—'}
          </div>
        </div>
      </div>

      {/* Side-by-Side Visual Proof */}
      {(slInlineImgSrc || appInlineImgSrc) && (
        <div style={styles.proofSection}>
          <div style={styles.proofTopRow}>
            <span style={styles.proofSectionHint}>
              Visual Proof Preview — click either image to open{' '}
              {getOverlayUrl ? '2200px Hi-Res CAD' : '2600px Hi-Res'} side-by-side zoom
            </span>
            <button
              type="button"
              style={styles.compareZoomBtn}
              onClick={() => handleOpenProof(defaultProofFocus)}
            >
              {zoomBtnLabel}
            </button>
          </div>
          <div style={styles.proofGrid}>
            <div style={styles.proofPane}>
              <span style={styles.proofLabel}>
                SL Visual Proof {finding.slPageNumber ? `(p.${finding.slPageNumber})` : ''}
              </span>
              {slInlineImgSrc ? (
                <img
                  src={slInlineImgSrc}
                  alt={`SL proof for ${finding.findingId}`}
                  loading="lazy"
                  decoding="async"
                  style={styles.proofImg}
                  onClick={() => handleOpenProof(defaultProofFocus)}
                />
              ) : (
                <div style={styles.noImgBox}>No SL page crop</div>
              )}
            </div>
            <div style={styles.proofPane}>
              <span style={styles.proofLabel}>
                Approved Visual Proof{' '}
                {finding.approvedPageNumber ? `(p.${finding.approvedPageNumber})` : ''}
              </span>
              {appInlineImgSrc ? (
                <img
                  src={appInlineImgSrc}
                  alt={`Approved proof for ${finding.findingId}`}
                  loading="lazy"
                  decoding="async"
                  style={styles.proofImg}
                  onClick={() => handleOpenProof(defaultProofFocus)}
                />
              ) : (
                <div style={styles.noImgBox}>No Approved page crop</div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Inline Engineer Sign-Off Controls */}
      <div style={styles.signOffBox}>
        <div style={styles.signOffButtons}>
          {(
            [
              'CONFIRMED_SL_IMPACT',
              'CONFIRMED_LOCAL_ONLY',
              'FLAGGED_CUSTOMER_CLARIFICATION',
            ] as const
          ).map((dec) => {
            const selected = currentDecision === dec;
            return (
              <button
                key={dec}
                type="button"
                onClick={() => onChangeDecision(finding.findingId, dec)}
                style={{
                  ...styles.decisionBtn,
                  ...(selected ? styles.decisionBtnActive : {}),
                }}
              >
                {DECISION_LABELS[dec]}
              </button>
            );
          })}
        </div>

        <div style={styles.signOffActionRow}>
          <input
            type="text"
            value={currentComment}
            onChange={(e) => onChangeComment(finding.findingId, e.target.value)}
            placeholder="Engineer MS2 verification comment (optional)..."
            style={styles.commentInput}
          />
          <button
            type="button"
            disabled={isSaving}
            onClick={() => onSaveSignOff(finding)}
            style={styles.saveSignOffBtn}
          >
            {isSaving ? 'Saving...' : 'Save Sign-Off'}
          </button>
        </div>
      </div>
    </article>
  );
};
