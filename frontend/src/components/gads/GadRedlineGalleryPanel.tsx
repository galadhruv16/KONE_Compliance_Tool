import React, { useMemo, useState } from 'react';
import { getGadRedlineCropUrl, getGadThumbnailUrl } from '../../services/gadApi.js';
import type { GadProjectRedlineData } from '../../types/gad.js';
import {
  HighResProofViewerModal,
  ProofPaneSource,
} from '../common/HighResProofViewerModal.js';

export interface GadRedlineGalleryPanelProps {
  projectId: string;
  cacheVersion: string;
  redlines: GadProjectRedlineData;
  isHunting: boolean;
  onReHunt: () => void;
}

type RedlineFilter = 'ALL' | 'COLOR_INK' | 'CROSSOUT_DIFF' | 'NOISE';

export const GadRedlineGalleryPanel: React.FC<GadRedlineGalleryPanelProps> = ({
  projectId,
  cacheVersion,
  redlines,
  isHunting,
  onReHunt,
}) => {
  const [filter, setFilter] = useState<RedlineFilter>('ALL');
  const [zoomViewer, setZoomViewer] = useState<{
    title: string;
    subtitle?: string;
    leftPane?: ProofPaneSource | null;
    rightPane?: ProofPaneSource | null;
    initialFocusPane?: 'split' | 'left' | 'right';
  } | null>(null);

  const visibleCandidates = useMemo(() => {
    if (filter === 'COLOR_INK') {
      return redlines.candidates.filter((c) => c.detectorKind === 'COLOR_INK_HSV');
    }
    if (filter === 'CROSSOUT_DIFF') {
      return redlines.candidates.filter((c) => c.detectorKind === 'BLACK_CROSSOUT_DIFF');
    }
    if (filter === 'NOISE') return [];
    return redlines.candidates;
  }, [filter, redlines.candidates]);

  const { summary } = redlines;

  return (
    <section
      id="gad-redline-panel"
      style={styles.card}
      aria-label="Scanned Red-Pen & Cross-Out Markup Hunter (GAD-F8)"
    >
      <div style={styles.headerRow}>
        <div>
          <div style={styles.titleLine}>
            <h2 style={styles.heading}>
              Scanned Red-Pen Markup &amp; Cross-Out Hunter (GAD-F8)
            </h2>
            <span style={styles.modeBadge}>
              {summary.visionReaderMode === 'POC_VISION_API'
                ? 'POC VISION API'
                : 'OFFLINE CPU OCR'}{' '}
              • v{redlines.version}
            </span>
          </div>
          <p style={styles.subtext}>
            Detects handwritten color ink and aligned black-ink cross-outs while filtering outer
            grid bubbles and approval seals. Every scanned markup stays flagged for MS2 review until
            confirmed.
          </p>
        </div>

        <button
          type="button"
          disabled={isHunting}
          onClick={onReHunt}
          style={styles.reHuntBtn}
        >
          {isHunting ? 'Scanning Redlines...' : 'Re-Scan Redlines'}
        </button>
      </div>

      <div style={styles.kpiGrid}>
        <div style={styles.kpiBox}>
          <span style={styles.kpiValue}>{summary.pagesScanned}</span>
          <span style={styles.kpiLabel}>Approved Pages Scanned</span>
        </div>
        <div style={styles.kpiBox}>
          <span style={styles.kpiValue}>{summary.totalCandidates}</span>
          <span style={styles.kpiLabel}>Markup Crops Captured</span>
        </div>
        <div style={styles.kpiBox}>
          <span style={styles.kpiValue}>{summary.colorInkCount}</span>
          <span style={styles.kpiLabel}>Color Ink (HSV)</span>
        </div>
        <div style={styles.kpiBox}>
          <span style={styles.kpiValue}>{summary.crossOutDiffCount}</span>
          <span style={styles.kpiLabel}>Cross-Outs / Structural</span>
        </div>
        <div style={styles.kpiBox}>
          <span style={styles.kpiValue}>{summary.noiseFilteredCount}</span>
          <span style={styles.kpiLabel}>Grid / Stamps Masked</span>
        </div>
        <div style={styles.kpiBox}>
          <span style={{ ...styles.kpiValue, color: summary.requiresReviewCount > 0 ? '#B45309' : '#059669' }}>
            {summary.requiresReviewCount}
          </span>
          <span style={styles.kpiLabel}>Flagged for Review</span>
        </div>
      </div>

      <div style={styles.tabsRow}>
        {(
          [
            { id: 'ALL', label: `All Crops (${redlines.candidates.length})` },
            { id: 'COLOR_INK', label: `Color Ink (${summary.colorInkCount})` },
            { id: 'CROSSOUT_DIFF', label: `Black Cross-Outs (${summary.crossOutDiffCount})` },
            { id: 'NOISE', label: `Masked Stamps & Grid (${redlines.filteredNoise.length})` },
          ] as Array<{ id: RedlineFilter; label: string }>
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setFilter(tab.id)}
            style={{
              ...styles.tabBtn,
              backgroundColor: filter === tab.id ? '#0055D4' : '#F8FAFC',
              color: filter === tab.id ? '#FFFFFF' : '#334155',
              borderColor: filter === tab.id ? '#0055D4' : '#CBD5E1',
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {filter === 'NOISE' ? (
        <div style={styles.listCol}>
          {redlines.filteredNoise.length === 0 ? (
            <div style={styles.emptyNotice}>No noise/stamp regions logged.</div>
          ) : (
            <>
              {redlines.filteredNoise.slice(0, 60).map((item, idx) => (
                <div key={`${item.sourcePage}-${item.category}-${idx}`} style={styles.noiseRow}>
                  <span style={styles.noiseBadge}>{item.category}</span>
                  <span>
                    Page {item.sourcePage} — {item.label}
                  </span>
                </div>
              ))}
              {redlines.filteredNoise.length > 60 && (
                <div style={styles.truncatedNote}>
                  Showing first 60 of {redlines.filteredNoise.length} masked grid/stamp regions.
                </div>
              )}
            </>
          )}
        </div>
      ) : visibleCandidates.length === 0 ? (
        <div style={styles.emptyNotice}>
          No redline markups detected under this filter. Clean pages remain eligible for deterministic
          spec/floor-chart diffing in GAD-F9.
        </div>
      ) : (
        <div style={styles.cardsGrid}>
          {visibleCandidates.map((cand) => {
            const appUrl = getGadRedlineCropUrl(projectId, cand.approvedCropFilename, cacheVersion);
            const slUrl = cand.slCropFilename
              ? getGadRedlineCropUrl(projectId, cand.slCropFilename, cacheVersion)
              : null;
            const appFullHiRes = getGadThumbnailUrl(
              projectId,
              'approved',
              cand.approvedPageNumber,
              cacheVersion,
              'hires'
            );
            const slFullHiRes = cand.slPageNumber
              ? getGadThumbnailUrl(projectId, 'sl', cand.slPageNumber, cacheVersion, 'hires')
              : null;

            const openCandViewer = (focusPane: 'split' | 'left' | 'right') => {
              setZoomViewer({
                title: `${cand.findingId.toUpperCase()} — ${
                  cand.detectorKind === 'COLOR_INK_HSV'
                    ? `Color Ink (${cand.inkColor ?? 'INK'})`
                    : 'Black Cross-Out / Structural'
                }`,
                subtitle: `Approved p${cand.approvedPageNumber}${
                  cand.slPageNumber ? ` ↔ SL p${cand.slPageNumber}` : ''
                }${cand.sheetCode ? ` • ${cand.sheetCode}` : ''}`,
                leftPane: slUrl
                  ? {
                      label: `Supply-Line Crop (p.${cand.slPageNumber ?? '—'})`,
                      src: slUrl,
                      ...(slFullHiRes
                        ? {
                            altSrc: slFullHiRes,
                            altLabel: `Supply-Line Full Hi-Res Sheet (p.${cand.slPageNumber})`,
                          }
                        : {}),
                    }
                  : slFullHiRes
                    ? {
                        label: `Supply-Line Full Hi-Res Sheet (p.${cand.slPageNumber})`,
                        src: slFullHiRes,
                      }
                    : null,
                rightPane: {
                  label: `Customer-Approved Crop (p.${cand.approvedPageNumber})`,
                  src: appUrl,
                  altSrc: appFullHiRes,
                  altLabel: `Customer-Approved Full Hi-Res Sheet (p.${cand.approvedPageNumber})`,
                },
                initialFocusPane: focusPane,
              });
            };

            return (
              <div key={cand.findingId} style={styles.findingCard}>
                <div style={styles.findingHeader}>
                  <div style={styles.badgeGroup}>
                    <span style={styles.idPill}>{cand.findingId.toUpperCase()}</span>
                    <span
                      style={{
                        ...styles.detectorPill,
                        backgroundColor:
                          cand.detectorKind === 'COLOR_INK_HSV' ? '#FEF2F2' : '#F1F5F9',
                        color:
                          cand.detectorKind === 'COLOR_INK_HSV' ? '#B91C1C' : '#1E293B',
                      }}
                    >
                      {cand.detectorKind === 'COLOR_INK_HSV'
                        ? `Color Ink (${cand.inkColor ?? 'INK'})`
                        : 'Black Cross-Out / Structural'}
                    </span>
                    {cand.requiresHumanReview && (
                      <span style={styles.reviewPill}>Needs Engineer Review</span>
                    )}
                  </div>
                  <span style={styles.pageTrace}>
                    Approved p{cand.approvedPageNumber}
                    {cand.slPageNumber ? ` ↔ SL p${cand.slPageNumber}` : ''}
                    {cand.sheetCode ? ` • ${cand.sheetCode}` : ''}
                  </span>
                </div>

                <div style={styles.cropPairRow}>
                  <div style={styles.cropCol}>
                    <div style={styles.cropColTitle}>Supply-Line Reference Crop</div>
                    {slUrl ? (
                      <button
                        type="button"
                        style={styles.cropBtn}
                        onClick={() => openCandViewer('split')}
                      >
                        <img src={slUrl} alt={`SL Crop ${cand.findingId}`} style={styles.cropImg} />
                      </button>
                    ) : (
                      <div style={styles.noSlCrop}>No linked SL page crop</div>
                    )}
                  </div>

                  <div style={styles.cropCol}>
                    <div style={styles.cropColTitle}>Customer-Approved Redline Crop</div>
                    <button
                      type="button"
                      style={styles.cropBtn}
                      onClick={() => openCandViewer('split')}
                    >
                      <img src={appUrl} alt={`Approved Crop ${cand.findingId}`} style={styles.cropImg} />
                    </button>
                  </div>
                </div>

                <div style={styles.ocrBox}>
                  <div style={styles.ocrMeta}>
                    <span>
                      <strong>OCR / VisionReader ({Math.round(cand.ocrConfidence * 100)}%):</strong>
                    </span>
                    {cand.elevatorIds.length > 0 && (
                      <span>Lifts: {cand.elevatorIds.join(', ')}</span>
                    )}
                  </div>
                  <div style={styles.ocrText}>
                    {cand.ocrText || '(Unreadable handwriting / non-text ink stroke)'}
                  </div>
                  {cand.reviewReason && (
                    <div style={styles.reviewNote}>{cand.reviewReason}</div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {zoomViewer && (
        <HighResProofViewerModal
          title={zoomViewer.title}
          subtitle={zoomViewer.subtitle}
          leftPane={zoomViewer.leftPane}
          rightPane={zoomViewer.rightPane}
          initialFocusPane={zoomViewer.initialFocusPane}
          onClose={() => setZoomViewer(null)}
        />
      )}
    </section>
  );
};

const styles: Record<string, React.CSSProperties> = {
  card: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #CBD5E1',
    borderRadius: 12,
    padding: 20,
    marginBottom: 20,
    boxShadow: '0 2px 10px rgba(15, 23, 42, 0.04)',
  },
  headerRow: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 12,
    flexWrap: 'wrap',
    marginBottom: 14,
  },
  titleLine: {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    flexWrap: 'wrap',
    marginBottom: 6,
  },
  heading: { margin: 0, fontSize: 18, fontWeight: 700, color: '#0F172A' },
  modeBadge: {
    fontSize: 11,
    fontWeight: 700,
    padding: '3px 10px',
    borderRadius: 999,
    backgroundColor: '#FFFBEB',
    color: '#92400E',
    border: '1px solid #FDE68A',
  },
  subtext: { margin: 0, fontSize: 13, color: '#475569' },
  reHuntBtn: {
    padding: '8px 14px',
    borderRadius: 8,
    border: '1px solid #CBD5E1',
    backgroundColor: '#FFFFFF',
    color: '#1E293B',
    fontSize: 13,
    fontWeight: 600,
    cursor: 'pointer',
  },
  kpiGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
    gap: 10,
    marginBottom: 14,
  },
  kpiBox: {
    padding: '10px 12px',
    borderRadius: 8,
    backgroundColor: '#F8FAFC',
    border: '1px solid #E2E8F0',
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
  },
  kpiValue: { fontSize: 20, fontWeight: 800, color: '#0F172A' },
  kpiLabel: { fontSize: 11, color: '#64748B', fontWeight: 600 },
  tabsRow: { display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 14 },
  tabBtn: {
    padding: '7px 12px',
    borderRadius: 8,
    border: '1px solid #CBD5E1',
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
  },
  listCol: { display: 'flex', flexDirection: 'column', gap: 6 },
  noiseRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    padding: '6px 10px',
    borderRadius: 6,
    backgroundColor: '#F8FAFC',
    fontSize: 12,
    color: '#334155',
  },
  noiseBadge: {
    fontSize: 10,
    fontWeight: 700,
    padding: '2px 7px',
    borderRadius: 999,
    backgroundColor: '#E2E8F0',
    color: '#334155',
  },
  truncatedNote: {
    padding: '8px 10px',
    fontSize: 11,
    color: '#64748B',
    backgroundColor: '#F8FAFC',
    borderRadius: 6,
    border: '1px solid #E2E8F0',
  },
  emptyNotice: {
    padding: 14,
    borderRadius: 8,
    backgroundColor: '#F8FAFC',
    border: '1px dashed #CBD5E1',
    fontSize: 13,
    color: '#475569',
  },
  cardsGrid: { display: 'flex', flexDirection: 'column', gap: 14 },
  findingCard: {
    padding: 14,
    borderRadius: 10,
    border: '1px solid #E2E8F0',
    backgroundColor: '#FFFFFF',
  },
  findingHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 10,
  },
  badgeGroup: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  idPill: {
    fontSize: 11,
    fontWeight: 800,
    padding: '2px 8px',
    borderRadius: 6,
    backgroundColor: '#0F172A',
    color: '#FFFFFF',
  },
  detectorPill: {
    fontSize: 11,
    fontWeight: 700,
    padding: '2px 8px',
    borderRadius: 999,
  },
  reviewPill: {
    fontSize: 11,
    fontWeight: 700,
    padding: '2px 8px',
    borderRadius: 999,
    backgroundColor: '#FFFBEB',
    color: '#B45309',
    border: '1px solid #FDE68A',
  },
  pageTrace: { fontSize: 12, color: '#64748B', fontWeight: 600 },
  cropPairRow: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
    gap: 12,
    marginBottom: 10,
  },
  cropCol: {
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    padding: 8,
    borderRadius: 8,
    backgroundColor: '#F8FAFC',
    border: '1px solid #E2E8F0',
  },
  cropColTitle: {
    fontSize: 11,
    fontWeight: 700,
    color: '#475569',
    textTransform: 'uppercase',
  },
  cropBtn: {
    border: 'none',
    padding: 0,
    backgroundColor: '#FFFFFF',
    cursor: 'zoom-in',
    borderRadius: 6,
    overflow: 'hidden',
    maxHeight: 210,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cropImg: { maxWidth: '100%', maxHeight: 205, objectFit: 'contain' },
  noSlCrop: { padding: 20, fontSize: 12, color: '#64748B', textAlign: 'center' },
  ocrBox: {
    padding: 10,
    borderRadius: 8,
    backgroundColor: '#F8FAFC',
    border: '1px solid #E2E8F0',
  },
  ocrMeta: {
    display: 'flex',
    justifyContent: 'space-between',
    fontSize: 11,
    color: '#475569',
    marginBottom: 4,
  },
  ocrText: { fontSize: 13, fontWeight: 600, color: '#0F172A' },
  reviewNote: { marginTop: 4, fontSize: 11, color: '#B45309' },
};
