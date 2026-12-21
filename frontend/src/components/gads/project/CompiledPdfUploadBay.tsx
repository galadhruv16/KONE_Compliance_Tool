import React, { useMemo, useRef, useState } from 'react';
import {
  ENCODING_LABELS,
  GAD_SUB_VIEW_LABELS,
  SHEET_CATEGORY_LABELS,
} from '../../../constants/gadLabels.js';
import { getGadThumbnailUrl } from '../../../services/gadApi.js';
import {
  GadDocumentSlotMetadata,
  GadPageDiscovery,
  GadPageTriageState,
  GadPdfSlot,
  GadPdfSlotKey,
} from '../../../types/gad.js';
import { formatFileSize } from '../../../utils/formatters.js';
import { gadProjectDetailStyles as styles } from './GadProjectDetail.styles.js';

interface CompiledPdfUploadBayProps {
  projectId: string;
  cacheVersion: string;
  slot: GadPdfSlot;
  slotKey: GadPdfSlotKey;
  stepTag: string;
  title: string;
  description: string;
  metadata: GadDocumentSlotMetadata | null;
  isUploading: boolean;
  isBusy: boolean;
  errorText: string | null;
  uploadPercent?: number | null;
  onSelectFile: (slot: GadPdfSlot, file: File) => void;
  onPreviewPage: (slotKey: GadPdfSlotKey, pageNumber: number) => void;
  onToggleSkip: (slot: GadPdfSlot, pageNumber: number, skip: boolean) => void;
  onRotatePage: (slot: GadPdfSlot, pageNumber: number, nextDeg: 0 | 90 | 180 | 270) => void;
}

export const CompiledPdfUploadBay: React.FC<CompiledPdfUploadBayProps> = ({
  projectId,
  cacheVersion,
  slot,
  slotKey,
  stepTag,
  title,
  description,
  metadata,
  isUploading,
  isBusy,
  errorText,
  uploadPercent,
  onSelectFile,
  onPreviewPage,
  onToggleSkip,
  onRotatePage,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);
  const [isDragging, setIsDragging] = useState(false);

  const handleFiles = (fileList: FileList | null) => {
    const file = fileList?.[0];
    if (!file) return;
    onSelectFile(slot, file);
  };

  const triageMap = useMemo(() => {
    const map = new Map<number, GadPageTriageState>();
    for (const item of metadata?.triage ?? []) {
      map.set(item.pageNumber, item);
    }
    return map;
  }, [metadata?.triage]);

  const discoveryMap = useMemo(() => {
    const map = new Map<number, GadPageDiscovery>();
    for (const item of metadata?.discovery ?? []) {
      map.set(item.pageNumber, item);
    }
    return map;
  }, [metadata?.discovery]);

  const hasTriage = Boolean(metadata?.triage && metadata.triage.length > 0);
  const visiblePages = (metadata?.pages || []).filter((page) => {
    if (!hasTriage) return true;
    return !triageMap.get(page.pageNumber)?.effectiveSkipped;
  });
  const skippedCount = hasTriage
    ? (metadata?.triage?.filter((t) => t.effectiveSkipped).length ?? 0)
    : 0;

  return (
    <div
      style={{
        ...styles.slotCard,
        borderColor: isDragging ? '#0055D4' : '#E2E8F0',
        backgroundColor: isDragging ? '#F0F6FF' : '#FFFFFF',
      }}
      onDragEnter={(e) => {
        e.preventDefault();
        dragDepthRef.current += 1;
        if (!isBusy) setIsDragging(true);
      }}
      onDragOver={(e) => {
        e.preventDefault();
      }}
      onDragLeave={() => {
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) setIsDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        dragDepthRef.current = 0;
        setIsDragging(false);
        if (!isBusy) handleFiles(e.dataTransfer.files);
      }}
    >
      <div style={styles.slotHeaderRow}>
        <div>
          <span style={styles.slotBadge}>{stepTag}</span>
          <h2 style={styles.slotTitle}>{title}</h2>
          <p style={styles.slotDesc}>{description}</p>
        </div>

        {metadata && (
          <button
            type="button"
            disabled={isBusy}
            style={styles.replaceBtn}
            onClick={() => inputRef.current?.click()}
          >
            {isUploading ? 'Uploading...' : 'Replace PDF'}
          </button>
        )}
      </div>

      {metadata ? (
        <div style={styles.uploadedBody}>
          <div style={styles.fileSummaryCard}>
            <div style={styles.fileSummaryIcon}>
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#059669" strokeWidth="2.2">
                <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
                <polyline points="22 4 12 14.01 9 11.01" />
              </svg>
            </div>
            <div style={styles.fileSummaryText}>
              <div style={styles.fileName} title={metadata.originalName}>
                {metadata.originalName}
              </div>
              <div style={styles.fileMetaRow}>
                <span>{formatFileSize(metadata.sizeBytes)}</span>
                <span>•</span>
                <span>{metadata.pageCount ?? 0} Pages</span>
                {hasTriage && (
                  <>
                    <span>•</span>
                    <span style={styles.activePagesText}>
                      {visiblePages.length} Active / {skippedCount} Skipped
                    </span>
                  </>
                )}
                {metadata.documentEncodingSummary && (
                  <>
                    <span>•</span>
                    <span style={styles.encodingPill}>
                      {ENCODING_LABELS[metadata.documentEncodingSummary] ||
                        metadata.documentEncodingSummary}
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>

          {visiblePages.length > 0 && (
            <div style={styles.thumbSection}>
              <div style={styles.thumbSectionLabel}>
                {hasTriage
                  ? `Active Drawing Pages (${visiblePages.length}) — Click to inspect or adjust`
                  : `Page Previews (${visiblePages.length}) — Click a page to inspect`}
              </div>
              <div style={styles.thumbGrid}>
                {visiblePages.map((page) => {
                  const triage = triageMap.get(page.pageNumber);
                  const disc = discoveryMap.get(page.pageNumber);
                  const thumbVariant = triage ? 'normalized' : 'raw';
                  const hasFix =
                    triage &&
                    (triage.effectiveRotationDeg !== 0 || Math.abs(triage.skewDeg) >= 0.45);
                  const nextRotation = ((((triage?.effectiveRotationDeg ?? 0) + 90) % 360) as
                    | 0
                    | 90
                    | 180
                    | 270);

                  return (
                    <div key={page.pageNumber} style={styles.thumbCard}>
                      <button
                        type="button"
                        style={styles.thumbImgBtn}
                        onClick={() => onPreviewPage(slotKey, page.pageNumber)}
                      >
                        <div style={styles.thumbImgWrap}>
                          <img
                            src={getGadThumbnailUrl(
                              projectId,
                              slotKey,
                              page.pageNumber,
                              cacheVersion,
                              thumbVariant
                            )}
                            alt={`${title} Page ${page.pageNumber}`}
                            style={styles.thumbImg}
                            loading="lazy"
                          />
                        </div>
                      </button>

                      <div style={styles.thumbCaption}>
                        <span style={styles.thumbPageNum}>Page {page.pageNumber}</span>
                        {!triage && page.pdfRotationDeg !== 0 && (
                          <span style={styles.rotationTag}>{page.pdfRotationDeg}°</span>
                        )}
                        {hasFix && (
                          <span style={styles.fixedTag}>
                            {triage.effectiveRotationDeg !== 0
                              ? `${triage.effectiveRotationDeg}° fix`
                              : `${triage.skewDeg.toFixed(1)}°`}
                          </span>
                        )}
                      </div>

                      {disc && (
                        <div style={styles.discMetaBox}>
                          <span
                            style={
                              disc.sheetCategory === 'UNKNOWN_NEEDS_REVIEW'
                                ? styles.sheetTagWarn
                                : styles.sheetTagBlue
                            }
                          >
                            {disc.sheetCode || SHEET_CATEGORY_LABELS[disc.sheetCategory]}
                          </span>
                          {disc.elevatorIds.length > 0 && (
                            <span
                              style={styles.liftTag}
                              title={
                                disc.contractElevatorIds &&
                                disc.contractElevatorIds.length > disc.elevatorIds.length
                                  ? `View lifts: ${disc.elevatorIds.join(', ')} | Contract title block: ${disc.contractElevatorIds.join(', ')}`
                                  : disc.elevatorIds.join(', ')
                              }
                            >
                              {disc.elevatorIds.slice(0, 2).join(', ')}
                              {disc.elevatorIds.length > 2
                                ? ` +${disc.elevatorIds.length - 2}`
                                : ''}
                            </span>
                          )}
                          {disc.elevatorIds.length === 0 &&
                            disc.contractElevatorIds &&
                            disc.contractElevatorIds.length > 0 && (
                              <span
                                style={styles.contractLiftTag}
                                title={disc.contractElevatorIds.join(', ')}
                              >
                                Contract: {disc.contractElevatorIds.length} lifts
                              </span>
                            )}
                          {disc.subViews && disc.subViews.length > 0 && (
                            <span
                              style={styles.subViewTag}
                              title={disc.subViews
                                .map((sv) => GAD_SUB_VIEW_LABELS[sv] ?? sv)
                                .join(', ')}
                            >
                              {disc.subViews
                                .slice(0, 2)
                                .map((sv) => GAD_SUB_VIEW_LABELS[sv] ?? sv)
                                .join(' • ')}
                              {disc.subViews.length > 2 ? ` +${disc.subViews.length - 2}` : ''}
                            </span>
                          )}
                          {disc.similarToRules.length > 0 && (
                            <span style={styles.similarTag}>Similar Rule</span>
                          )}
                        </div>
                      )}

                      {triage && (
                        <div style={styles.thumbActionsRow}>
                          <button
                            type="button"
                            disabled={isBusy}
                            title="Rotate 90° clockwise"
                            style={styles.miniBtn}
                            onClick={() => onRotatePage(slot, page.pageNumber, nextRotation)}
                          >
                            ↻ 90°
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            title="Move to Skipped Admin Pages"
                            style={styles.miniBtnSkip}
                            onClick={() => onToggleSkip(slot, page.pageNumber, true)}
                          >
                            Skip
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      ) : (
        <button
          type="button"
          disabled={isBusy}
          style={styles.dropZoneBtn}
          onClick={() => inputRef.current?.click()}
        >
          <div style={styles.dropZoneIcon}>
            <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="#94A3B8" strokeWidth="1.8">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="17 8 12 3 7 8" />
              <line x1="12" y1="3" x2="12" y2="15" />
            </svg>
          </div>
          <div style={styles.dropZoneMain}>
            {isUploading ? (
              'Inspecting PDF and generating page previews...'
            ) : (
              <>
                Drop compiled PDF here, or <span style={styles.browseLink}>browse</span>
              </>
            )}
          </div>
          <div style={styles.dropZoneSub}>Single compiled PDF file (.pdf, max 100 MB)</div>
        </button>
      )}

      {isUploading && typeof uploadPercent === 'number' && (
        <div style={{ marginTop: '12px' }}>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              fontSize: '12px',
              color: '#0055D4',
              fontWeight: 600,
              marginBottom: '4px',
            }}
          >
            <span>{uploadPercent < 100 ? 'Uploading PDF...' : 'Inspecting pages...'}</span>
            <span>{Math.round(uploadPercent)}%</span>
          </div>
          <div
            style={{
              height: '7px',
              width: '100%',
              backgroundColor: '#E2E8F0',
              borderRadius: '999px',
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                height: '100%',
                width: `${Math.min(100, Math.max(2, uploadPercent))}%`,
                backgroundColor: '#0055D4',
                borderRadius: '999px',
                transition: 'width 180ms ease-out',
              }}
            />
          </div>
        </div>
      )}

      {errorText && <div style={styles.slotError}>{errorText}</div>}

      <input
        ref={inputRef}
        type="file"
        accept=".pdf,application/pdf"
        style={{ display: 'none' }}
        onChange={(e) => {
          handleFiles(e.target.files);
          e.target.value = '';
        }}
      />
    </div>
  );
};
