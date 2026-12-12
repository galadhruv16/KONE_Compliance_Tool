import React, { useMemo, useState } from 'react';
import { getGadRedlineCropUrl, getGadThumbnailUrl } from '../../services/gadApi.js';
import type { GadProjectRedlineData, GadRedlineFindingCandidate } from '../../types/gad.js';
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

type RedlineFilter = 'ALL' | 'DIGITAL' | 'COLOR_INK' | 'BLACK_HW';

function isDigitalCand(c: GadRedlineFindingCandidate): boolean {
  return c.detectorKind === 'DIGITAL_ANNOTATION' || c.detectorKind === 'ADOBE_DIGITAL_MARKUP';
}

function isBlackHwCand(c: GadRedlineFindingCandidate): boolean {
  return c.detectorKind === 'BLACK_HANDWRITING' || c.detectorKind === 'BLACK_CROSSOUT_DIFF';
}

export const GadRedlineGalleryPanel: React.FC<GadRedlineGalleryPanelProps> = ({
  projectId,
  cacheVersion,
  redlines,
  isHunting,
  onReHunt,
}) => {
  const [filter, setFilter] = useState<RedlineFilter>('ALL');
  const [showIgnoredStamps, setShowIgnoredStamps] = useState(false);
  const [zoomViewer, setZoomViewer] = useState<{
    title: string;
    subtitle?: string;
    leftPane?: ProofPaneSource | null;
    rightPane?: ProofPaneSource | null;
    initialFocusPane?: 'split' | 'left' | 'right';
  } | null>(null);

  const digitalCount = useMemo(
    () => redlines.summary.digitalAnnotationCount ?? redlines.candidates.filter(isDigitalCand).length,
    [redlines]
  );
  const blackHwCount = useMemo(
    () => redlines.summary.blackHandwritingCount ?? redlines.candidates.filter(isBlackHwCand).length,
    [redlines]
  );

  const ignoredStamps = useMemo(
    () => redlines.filteredNoise.filter((n) => n.category === 'APPROVAL_STAMP'),
    [redlines.filteredNoise]
  );
  const ignoredGridBorderCount = useMemo(
    () => redlines.filteredNoise.length - ignoredStamps.length,
    [redlines.filteredNoise.length, ignoredStamps.length]
  );

  const visibleCandidates = useMemo(() => {
    if (filter === 'DIGITAL') return redlines.candidates.filter(isDigitalCand);
    if (filter === 'COLOR_INK') {
      return redlines.candidates.filter((c) => c.detectorKind === 'COLOR_INK_HSV');
    }
    if (filter === 'BLACK_HW') return redlines.candidates.filter(isBlackHwCand);
    return redlines.candidates;
  }, [filter, redlines.candidates]);

  const { summary } = redlines;

  return (
    <section
      id="gad-redline-panel"
      style={styles.card}
      aria-label="Visual Comment & Annotation Locator (GAD-F8)"
    >
      <div style={styles.headerRow}>
        <div>
          <div style={styles.titleLine}>
            <h2 style={styles.heading}>
              Visual Comment &amp; Annotation Locator (GAD-F8)
            </h2>
            <span style={styles.modeBadge}>
              {summary.visionReaderMode === 'POC_VISION_API'
                ? 'POC VISION API'
                : 'OFFLINE VISUAL LOCATOR'}{' '}
              • v{redlines.version}
            </span>
          </div>
          <p style={styles.subtext}>
            Locates digital PDF annotations, colored-ink markups, and black-ink handwriting directly
            as visual crop previews with page &amp; sheet-location tags and 1-click Hi-Res full-sheet
            zoom. Repeating approval seals &amp; signatures are separated into the verification dropdown.
          </p>
        </div>

        <button
          type="button"
          disabled={isHunting}
          onClick={onReHunt}
          style={styles.reHuntBtn}
        >
          {isHunting ? 'Scanning Comments...' : 'Re-Scan Comments'}
        </button>
      </div>

      <div style={styles.kpiGrid}>
        <div style={styles.kpiBox}>
          <span style={styles.kpiValue}>{summary.pagesScanned}</span>
          <span style={styles.kpiLabel}>Approved Pages Scanned</span>
        </div>
        <div style={styles.kpiBox}>
          <span style={styles.kpiValue}>{summary.totalCandidates}</span>
          <span style={styles.kpiLabel}>Comments &amp; Markups</span>
        </div>
        <div style={styles.kpiBox}>
          <span style={styles.kpiValue}>{digitalCount}</span>
          <span style={styles.kpiLabel}>Digital Annotations</span>
        </div>
        <div style={styles.kpiBox}>
          <span style={styles.kpiValue}>{summary.colorInkCount}</span>
          <span style={styles.kpiLabel}>Color Ink</span>
        </div>
        <div style={styles.kpiBox}>
          <span style={styles.kpiValue}>{blackHwCount}</span>
          <span style={styles.kpiLabel}>Black Handwriting</span>
        </div>
        <div style={styles.kpiBox}>
          <span style={{ ...styles.kpiValue, color: '#475569' }}>
            {summary.ignoredStampCount ?? ignoredStamps.length}
          </span>
          <span style={styles.kpiLabel}>Ignored Stamps</span>
        </div>
      </div>

      {/* Collapsible Ignored Signatures & Stamps Verification Dropdown */}
      <div style={styles.stampsAccordion}>
        <button
          type="button"
          onClick={() => setShowIgnoredStamps((prev) => !prev)}
          style={styles.stampsToggleBtn}
          aria-expanded={showIgnoredStamps}
        >
          <span>
            {showIgnoredStamps ? '▾' : '▸'} Ignored Signatures &amp; Stamps ({ignoredStamps.length})
          </span>
          <span style={styles.stampsHint}>
            {ignoredGridBorderCount > 0
              ? `Also masked ${ignoredGridBorderCount} border/grid regions • `
              : ''}
            Click to visually verify nothing engineering-critical was suppressed
          </span>
        </button>

        {showIgnoredStamps && (
          <div style={styles.stampsDrawer}>
            {ignoredStamps.length === 0 ? (
              <div style={styles.emptyNotice}>No signatures or approval stamps were filtered.</div>
            ) : (
              <div style={styles.stampsGrid}>
                {ignoredStamps.map((stamp, idx) => {
                  const cropUrl = stamp.cropFilename
                    ? getGadRedlineCropUrl(projectId, stamp.cropFilename, cacheVersion)
                    : null;
                  const fullAppUrl = getGadThumbnailUrl(
                    projectId,
                    'approved',
                    stamp.sourcePage,
                    cacheVersion,
                    'hires'
                  );
                  return (
                    <div
                      key={`${stamp.sourcePage}-${stamp.cropFilename ?? idx}`}
                      style={styles.stampCard}
                    >
                      <div style={styles.stampMetaRow}>
                        <span style={styles.locationPill}>
                          Page {stamp.sourcePage}
                          {stamp.locationLabel ? ` · ${stamp.locationLabel}` : ''}
                        </span>
                        {stamp.inkColor && <span style={styles.inkPill}>{stamp.inkColor}</span>}
                      </div>
                      {cropUrl ? (
                        <button
                          type="button"
                          style={styles.stampImgBtn}
                          onClick={() =>
                            setZoomViewer({
                              title: `Ignored Stamp Verification — Page ${stamp.sourcePage}`,
                              subtitle: `${stamp.locationLabel ?? 'Approval Zone'} • ${stamp.reason ?? stamp.label}`,
                              leftPane: null,
                              rightPane: {
                                label: `Ignored Stamp Crop (p.${stamp.sourcePage})`,
                                src: cropUrl,
                                altSrc: fullAppUrl,
                                altLabel: `Customer-Approved Full Hi-Res Sheet (p.${stamp.sourcePage})`,
                              },
                              initialFocusPane: 'right',
                            })
                          }
                        >
                          <img
                            src={cropUrl}
                            alt={`Ignored stamp page ${stamp.sourcePage}`}
                            loading="lazy"
                            style={styles.stampImg}
                          />
                        </button>
                      ) : (
                        <div style={styles.noStampCrop}>No crop preview</div>
                      )}
                      <div style={styles.stampReason}>{stamp.reason ?? stamp.label}</div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      <div style={styles.tabsRow}>
        {(
          [
            { id: 'ALL', label: `All Comments (${redlines.candidates.length})` },
            { id: 'DIGITAL', label: `Digital Annotations (${digitalCount})` },
            { id: 'COLOR_INK', label: `Color Ink (${summary.colorInkCount})` },
            { id: 'BLACK_HW', label: `Black Handwriting (${blackHwCount})` },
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

      {visibleCandidates.length === 0 ? (
        <div style={styles.emptyNotice}>
          No comments or markups detected under this filter. Clean pages remain eligible for
          deterministic spec/floor-chart diffing in GAD-F9.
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

            const digital = isDigitalCand(cand);
            const blackHw = isBlackHwCand(cand);
            const typeLabel = digital
              ? 'Digital Annotation'
              : blackHw
                ? 'Black Handwriting / Cross-Out'
                : `Color Ink (${cand.inkColor ?? 'INK'})`;

            const openCandViewer = (focusPane: 'split' | 'left' | 'right') => {
              setZoomViewer({
                title: `${cand.findingId.toUpperCase()} — ${typeLabel}`,
                subtitle: `Page ${cand.approvedPageNumber}${
                  cand.locationLabel ? ` · ${cand.locationLabel}` : ''
                }${cand.slPageNumber ? ` ↔ SL p${cand.slPageNumber}` : ''}${
                  cand.sheetCode ? ` • ${cand.sheetCode}` : ''
                }`,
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

            const showTypedDigital = digital && cand.ocrText.trim().length > 0;
            const showOptionalOcrHint =
              !digital && cand.ocrText.trim().length >= 3 && cand.ocrConfidence >= 0.70;

            return (
              <div key={cand.findingId} style={styles.findingCard}>
                <div style={styles.findingHeader}>
                  <div style={styles.badgeGroup}>
                    <span style={styles.idPill}>{cand.findingId.toUpperCase()}</span>
                    <span style={styles.locationPill}>
                      Page {cand.approvedPageNumber}
                      {cand.locationLabel ? ` · ${cand.locationLabel}` : ''}
                    </span>
                    <span
                      style={{
                        ...styles.detectorPill,
                        backgroundColor: digital
                          ? '#EFF6FF'
                          : blackHw
                            ? '#F1F5F9'
                            : '#FEF2F2',
                        color: digital ? '#1D4ED8' : blackHw ? '#1E293B' : '#B91C1C',
                      }}
                    >
                      {typeLabel}
                    </span>
                    {cand.requiresHumanReview && (
                      <span style={styles.reviewPill}>Needs Engineer Review</span>
                    )}
                  </div>
                  <div style={styles.headerActions}>
                    <span style={styles.pageTrace}>
                      {cand.sheetCode ? `${cand.sheetCode} • ` : ''}
                      {cand.slPageNumber ? `SL p${cand.slPageNumber}` : 'Approved only'}
                    </span>
                    <button
                      type="button"
                      style={styles.hiResBtn}
                      onClick={() => openCandViewer(slUrl ? 'split' : 'right')}
                    >
                      Open Hi-Res Full Sheet
                    </button>
                  </div>
                </div>

                <div style={styles.cropPairRow}>
                  {slUrl && (
                    <div style={styles.cropCol}>
                      <div style={styles.cropColTitle}>
                        Supply-Line Reference (p.{cand.slPageNumber ?? '—'})
                      </div>
                      <button
                        type="button"
                        style={styles.cropBtn}
                        onClick={() => openCandViewer('split')}
                      >
                        <img
                          src={slUrl}
                          alt={`SL Crop ${cand.findingId}`}
                          loading="lazy"
                          style={styles.cropImg}
                        />
                      </button>
                    </div>
                  )}

                  <div style={styles.cropCol}>
                    <div style={styles.cropColTitle}>
                      Customer-Approved Visual Comment Preview (p.{cand.approvedPageNumber}
                      {cand.locationLabel ? ` · ${cand.locationLabel}` : ''})
                    </div>
                    <button
                      type="button"
                      style={styles.cropBtn}
                      onClick={() => openCandViewer(slUrl ? 'split' : 'right')}
                    >
                      <img
                        src={appUrl}
                        alt={`Approved Crop ${cand.findingId}`}
                        loading="lazy"
                        style={styles.cropImg}
                      />
                    </button>
                  </div>
                </div>

                <div style={styles.ocrBox}>
                  <div style={styles.ocrMeta}>
                    <span>
                      {showTypedDigital
                        ? 'Digital Annotation Content:'
                        : 'Visual Comment Inspection:'}
                    </span>
                    {cand.elevatorIds.length > 0 && (
                      <span>Lifts: {cand.elevatorIds.join(', ')}</span>
                    )}
                  </div>
                  {showTypedDigital ? (
                    <div style={styles.ocrText}>{cand.ocrText}</div>
                  ) : showOptionalOcrHint ? (
                    <div style={styles.ocrHintText}>
                      OCR snippet ({Math.round(cand.ocrConfidence * 100)}%): {cand.ocrText}
                    </div>
                  ) : (
                    <div style={styles.ocrHintText}>
                      Handwritten comment preview — click the image or &ldquo;Open Hi-Res Full
                      Sheet&rdquo; to inspect in full clarity.
                    </div>
                  )}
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
    gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))',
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
  stampsAccordion: {
    marginBottom: 14,
    border: '1px solid #E2E8F0',
    borderRadius: 10,
    backgroundColor: '#F8FAFC',
    overflow: 'hidden',
  },
  stampsToggleBtn: {
    width: '100%',
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
    padding: '10px 14px',
    border: 'none',
    backgroundColor: '#F8FAFC',
    color: '#1E293B',
    fontSize: 13,
    fontWeight: 700,
    cursor: 'pointer',
    textAlign: 'left',
  },
  stampsHint: {
    fontSize: 11,
    fontWeight: 500,
    color: '#64748B',
  },
  stampsDrawer: {
    padding: '12px 14px',
    borderTop: '1px solid #E2E8F0',
    backgroundColor: '#FFFFFF',
  },
  stampsGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))',
    gap: 10,
  },
  stampCard: {
    border: '1px solid #E2E8F0',
    borderRadius: 8,
    padding: 8,
    backgroundColor: '#F8FAFC',
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
  },
  stampMetaRow: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 4,
    flexWrap: 'wrap',
  },
  inkPill: {
    fontSize: 10,
    fontWeight: 700,
    padding: '2px 6px',
    borderRadius: 999,
    backgroundColor: '#E2E8F0',
    color: '#334155',
  },
  stampImgBtn: {
    border: '1px solid #E2E8F0',
    borderRadius: 6,
    padding: 4,
    backgroundColor: '#FFFFFF',
    cursor: 'zoom-in',
    display: 'flex',
    justifyContent: 'center',
    alignItems: 'center',
    height: 110,
  },
  stampImg: { maxWidth: '100%', maxHeight: 100, objectFit: 'contain' },
  noStampCrop: {
    padding: 16,
    textAlign: 'center',
    fontSize: 11,
    color: '#94A3B8',
    backgroundColor: '#FFFFFF',
    borderRadius: 6,
  },
  stampReason: { fontSize: 11, color: '#475569' },
  tabsRow: { display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 14 },
  tabBtn: {
    padding: '7px 12px',
    borderRadius: 8,
    border: '1px solid #CBD5E1',
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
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
  locationPill: {
    fontSize: 11,
    fontWeight: 700,
    padding: '2px 8px',
    borderRadius: 999,
    backgroundColor: '#EEF2FF',
    color: '#3730A3',
    border: '1px solid #C7D2FE',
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
  headerActions: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  pageTrace: { fontSize: 12, color: '#64748B', fontWeight: 600 },
  hiResBtn: {
    padding: '4px 10px',
    borderRadius: 6,
    border: '1px solid #BFDBFE',
    backgroundColor: '#EFF6FF',
    color: '#0055D4',
    fontSize: 11,
    fontWeight: 700,
    cursor: 'pointer',
  },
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
    maxHeight: 230,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cropImg: { maxWidth: '100%', maxHeight: 225, objectFit: 'contain' },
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
    fontWeight: 600,
    color: '#475569',
    marginBottom: 4,
  },
  ocrText: { fontSize: 13, fontWeight: 600, color: '#0F172A' },
  ocrHintText: { fontSize: 12, color: '#475569' },
  reviewNote: { marginTop: 4, fontSize: 11, color: '#B45309' },
};
