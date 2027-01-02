import React, { useRef, useState } from 'react';
import { getUnifiedThumbnailUrl } from '../../services/projectApi.js';
import type { UnifiedUploadBundlePayload } from '../../services/projectApi.js';
import type {
  UnifiedGadSlotData,
  UnifiedProjectWorkspace,
  UnifiedSlotFormat,
  UnifiedSlotKey,
} from '../../types/project.js';

interface UnifiedGadUploadPageProps {
  project: UnifiedProjectWorkspace;
  uploadingSlot: UnifiedSlotKey | 'BOTH' | null;
  uploadPercent: number;
  isUpdatingPage: boolean;
  onUpload: (payload: UnifiedUploadBundlePayload, slotTag: UnifiedSlotKey | 'BOTH') => Promise<unknown>;
  onOverridePage: (input: {
    slot: UnifiedSlotKey;
    pageNumber: number;
    manualOverride?: 'INCLUDE' | 'SKIP' | null;
    rotationDeg?: 0 | 90 | 180 | 270;
  }) => Promise<void>;
  onPreviewPage: (slot: UnifiedSlotKey, pageNumber: number, variant?: 'raw' | 'normalized' | 'hires') => void;
  onNext: () => void;
}

type FormatChoice = 'AUTO' | UnifiedSlotFormat;

function extractRelativePaths(files: File[]): string[] {
  return files.map((f) => {
    const anyFile = f as File & { webkitRelativePath?: string };
    return anyFile.webkitRelativePath && anyFile.webkitRelativePath.trim()
      ? anyFile.webkitRelativePath.replace(/\\/g, '/')
      : f.name;
  });
}

function filterUploadFiles(
  files: File[],
  formatChoice: FormatChoice
): { kept: File[]; skippedCount: number; error: string | null } {
  const kept: File[] = [];
  let skippedCount = 0;
  let hasCad = false;
  let hasPdf = false;
  for (const f of files) {
    const lower = f.name.toLowerCase();
    const isCad = lower.endsWith('.dwg') || lower.endsWith('.dxf');
    const isPdf = lower.endsWith('.pdf');
    const isZip = lower.endsWith('.zip');
    if (isZip) {
      kept.push(f);
      continue;
    }
    if (formatChoice === 'CAD' && isCad) {
      kept.push(f);
      hasCad = true;
    } else if (formatChoice === 'PDF' && isPdf) {
      kept.push(f);
      hasPdf = true;
    } else if (formatChoice === 'AUTO' && (isCad || isPdf)) {
      kept.push(f);
      if (isCad) hasCad = true;
      if (isPdf) hasPdf = true;
    } else {
      skippedCount += 1;
    }
  }
  if (hasCad && hasPdf) {
    return {
      kept: [],
      skippedCount,
      error: 'Cannot mix CAD (.dwg/.dxf) and PDF files in the same slot. Upload either CAD or PDF.',
    };
  }
  if (kept.length === 0) {
    return {
      kept: [],
      skippedCount,
      error:
        formatChoice === 'CAD'
          ? 'No supported CAD (.dwg/.dxf/.zip) files found.'
          : formatChoice === 'PDF'
            ? 'No supported PDF (.pdf/.zip) files found.'
            : 'No supported drawing files (.dwg/.dxf/.pdf/.zip) found.',
    };
  }
  return { kept, skippedCount, error: null };
}

export const UnifiedGadUploadPage: React.FC<UnifiedGadUploadPageProps> = ({
  project,
  uploadingSlot,
  uploadPercent,
  isUpdatingPage,
  onUpload,
  onOverridePage,
  onPreviewPage,
  onNext,
}) => {
  const [formats, setFormats] = useState<Record<UnifiedSlotKey, FormatChoice>>({
    sl: 'AUTO',
    approved: 'AUTO',
  });
  const [bayErrors, setBayErrors] = useState<Record<UnifiedSlotKey, string | null>>({
    sl: null,
    approved: null,
  });
  const [bayNotices, setBayNotices] = useState<Record<UnifiedSlotKey, string | null>>({
    sl: null,
    approved: null,
  });
  const [dragOverSlot, setDragOverSlot] = useState<UnifiedSlotKey | null>(null);
  const [showSkipped, setShowSkipped] = useState<Record<UnifiedSlotKey, boolean>>({
    sl: false,
    approved: false,
  });

  const fileInputRefs = {
    slFiles: useRef<HTMLInputElement>(null),
    slFolder: useRef<HTMLInputElement>(null),
    appFiles: useRef<HTMLInputElement>(null),
    appFolder: useRef<HTMLInputElement>(null),
  };

  const anyUploading = uploadingSlot !== null;

  const handleSelectedFileArray = async (slot: UnifiedSlotKey, rawFiles: File[]) => {
    if (anyUploading || rawFiles.length === 0) return;
    const { kept, skippedCount, error } = filterUploadFiles(rawFiles, formats[slot]);
    if (error) {
      setBayErrors((prev) => ({ ...prev, [slot]: error }));
      setBayNotices((prev) => ({ ...prev, [slot]: null }));
      return;
    }
    setBayErrors((prev) => ({ ...prev, [slot]: null }));
    setBayNotices((prev) => ({
      ...prev,
      [slot]:
        skippedCount > 0
          ? `Skipped ${skippedCount} non-drawing/unsupported file(s) before upload.`
          : null,
    }));
    const relPaths = extractRelativePaths(kept);
    const payload: UnifiedUploadBundlePayload =
      slot === 'sl'
        ? { slFiles: kept, slFormat: formats.sl, slRelativePaths: relPaths }
        : { approvedFiles: kept, approvedFormat: formats.approved, approvedRelativePaths: relPaths };
    await onUpload(payload, slot);
  };

  const handleSelectedFiles = async (slot: UnifiedSlotKey, fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    await handleSelectedFileArray(slot, Array.from(fileList));
  };

  const renderSlotInventory = (slot: UnifiedSlotKey, data: UnifiedGadSlotData) => {
    if (data.format === 'CAD') {
      const sheets = data.cad.sheets;
      const activeCount = sheets.filter((s) => !s.effectiveSkipped && s.healthStatus !== 'CONVERSION_FAILED').length;
      return (
        <div style={styles.inventoryBox}>
          <div style={styles.invSummary}>
            <span style={styles.formatBadgeCad}>CAD ({data.cad.uploadKind})</span>
            <span>{data.cad.sourceLabel}</span>
            <span style={{ color: '#64748B' }}>• {activeCount} active / {sheets.length} total sheet(s)</span>
          </div>
          <div style={styles.thumbGrid}>
            {sheets.map((s) => (
              <div
                key={s.pageNumber}
                style={{
                  ...styles.thumbCard,
                  opacity: s.effectiveSkipped ? 0.55 : 1,
                }}
              >
                {s.healthStatus === 'CONVERSION_FAILED' ? (
                  <div style={styles.thumbFailBox} title="DWG conversion failed">
                    Conversion Failed
                  </div>
                ) : (
                  <button
                    type="button"
                    style={styles.thumbImgBtn}
                    onClick={() => onPreviewPage(slot, s.pageNumber, 'hires')}
                  >
                    <img
                      src={getUnifiedThumbnailUrl(project.projectId, slot, s.pageNumber, 'normalized', project.updatedAt)}
                      alt={s.originalFilename}
                      style={styles.thumbImg}
                    />
                  </button>
                )}
                <div style={styles.thumbMeta}>
                  <div style={styles.thumbTitle} title={s.originalFilename}>
                    #{s.pageNumber} {s.originalFilename}
                  </div>
                  <div style={styles.healthTag}>{s.healthStatus}</div>
                  {s.healthStatus !== 'CONVERSION_FAILED' && (
                    <button
                      type="button"
                      disabled={isUpdatingPage}
                      style={styles.miniBtn}
                      onClick={() =>
                        void onOverridePage({
                          slot,
                          pageNumber: s.pageNumber,
                          manualOverride: s.effectiveSkipped ? 'INCLUDE' : 'SKIP',
                        })
                      }
                    >
                      {s.effectiveSkipped ? 'Include' : 'Skip'}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      );
    }

    // PDF slot
    const triage = data.pdf.triage ?? [];
    const activePages = triage.filter((t) => !t.effectiveSkipped);
    const skippedPages = triage.filter((t) => t.effectiveSkipped);
    return (
      <div style={styles.inventoryBox}>
        <div style={styles.invSummary}>
          <span style={styles.formatBadgePdf}>PDF ({data.uploadKind})</span>
          <span>{data.sourceLabel}</span>
          <span style={{ color: '#64748B' }}>
            • {activePages.length} active / {data.pdf.pageCount} total page(s)
          </span>
        </div>

        {data.sourceFiles.length > 1 && (
          <div style={styles.sourceFilesBox}>
            <strong>Merged PDF Provenance ({data.sourceFiles.length} files):</strong>{' '}
            {data.sourceFiles.map((sf) => `${sf.originalFilename} (p.${sf.startPage}-${sf.endPage})`).join(', ')}
          </div>
        )}

        <div style={styles.thumbGrid}>
          {activePages.map((t) => (
            <div key={t.pageNumber} style={styles.thumbCard}>
              <button
                type="button"
                style={styles.thumbImgBtn}
                onClick={() => onPreviewPage(slot, t.pageNumber, 'hires')}
              >
                <img
                  src={getUnifiedThumbnailUrl(project.projectId, slot, t.pageNumber, 'normalized', project.updatedAt)}
                  alt={`Page ${t.pageNumber}`}
                  style={styles.thumbImg}
                />
              </button>
              <div style={styles.thumbMeta}>
                <div style={styles.thumbTitle}>Page {t.pageNumber} ({t.effectiveRotationDeg}°)</div>
                <div style={styles.thumbBtnRow}>
                  <button
                    type="button"
                    disabled={isUpdatingPage}
                    style={styles.miniBtn}
                    onClick={() =>
                      void onOverridePage({
                        slot,
                        pageNumber: t.pageNumber,
                        rotationDeg: (((t.effectiveRotationDeg + 90) % 360) as 0 | 90 | 180 | 270),
                      })
                    }
                  >
                    Rotate 90°
                  </button>
                  <button
                    type="button"
                    disabled={isUpdatingPage}
                    style={styles.miniBtn}
                    onClick={() =>
                      void onOverridePage({
                        slot,
                        pageNumber: t.pageNumber,
                        manualOverride: 'SKIP',
                      })
                    }
                  >
                    Skip
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>

        {skippedPages.length > 0 && (
          <div style={styles.skippedBox}>
            <button
              type="button"
              style={styles.toggleSkippedBtn}
              onClick={() => setShowSkipped((prev) => ({ ...prev, [slot]: !prev[slot] }))}
            >
              {showSkipped[slot] ? '▾' : '▸'} {skippedPages.length} Auto-Skipped / Admin Page(s)
            </button>
            {showSkipped[slot] && (
              <div style={{ ...styles.thumbGrid, marginTop: '10px' }}>
                {skippedPages.map((t) => (
                  <div key={t.pageNumber} style={{ ...styles.thumbCard, opacity: 0.7 }}>
                    <div style={styles.thumbMeta}>
                      <div style={styles.thumbTitle}>Page {t.pageNumber}</div>
                      <div style={{ fontSize: '10.5px', color: '#64748B' }}>
                        {t.reasons[0] ?? 'Admin / non-drawing'}
                      </div>
                      <button
                        type="button"
                        disabled={isUpdatingPage}
                        style={styles.miniBtn}
                        onClick={() =>
                          void onOverridePage({
                            slot,
                            pageNumber: t.pageNumber,
                            manualOverride: 'INCLUDE',
                          })
                        }
                      >
                        Include
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  const renderBay = (slot: UnifiedSlotKey, title: string, subtitle: string) => {
    const slotData = project.files[slot];
    const isUploading = uploadingSlot === slot || uploadingSlot === 'BOTH';
    const fileRef = slot === 'sl' ? fileInputRefs.slFiles : fileInputRefs.appFiles;
    const folderRef = slot === 'sl' ? fileInputRefs.slFolder : fileInputRefs.appFolder;
    const accept =
      formats[slot] === 'CAD'
        ? '.dwg,.dxf,.zip'
        : formats[slot] === 'PDF'
          ? '.pdf,.zip'
          : '.dwg,.dxf,.pdf,.zip';

    return (
      <section style={styles.bayCard}>
        <div style={styles.bayHeader}>
          <div>
            <h2 style={styles.bayTitle}>{title}</h2>
            <p style={styles.baySub}>{subtitle}</p>
          </div>
          <div style={styles.formatToggle} role="group" aria-label={`${title} format`}>
            {(['AUTO', 'CAD', 'PDF'] as FormatChoice[]).map((fmt) => (
              <button
                key={fmt}
                type="button"
                disabled={anyUploading}
                onClick={() => setFormats((prev) => ({ ...prev, [slot]: fmt }))}
                style={{
                  ...styles.fmtBtn,
                  ...(formats[slot] === fmt ? styles.fmtBtnActive : {}),
                }}
              >
                {fmt === 'AUTO' ? 'Auto' : fmt === 'CAD' ? 'CAD (DWG/DXF)' : 'PDF'}
              </button>
            ))}
          </div>
        </div>

        <div
          style={{
            ...styles.dropZone,
            ...(dragOverSlot === slot ? styles.dropZoneActive : {}),
          }}
          onDragOver={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (!anyUploading && dragOverSlot !== slot) setDragOverSlot(slot);
          }}
          onDragLeave={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (dragOverSlot === slot) setDragOverSlot(null);
          }}
          onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setDragOverSlot(null);
            if (!anyUploading && e.dataTransfer?.files?.length) {
              void handleSelectedFiles(slot, e.dataTransfer.files);
            }
          }}
        >
          <div style={{ fontSize: '13px', fontWeight: 600, color: '#334155', marginBottom: '10px' }}>
            Drag &amp; drop or upload files, folder, or ZIP archive ({formats[slot] === 'AUTO' ? 'CAD or PDF — no mixing inside one slot' : formats[slot]})
          </div>
          <div style={styles.uploadBtnRow}>
            <button
              type="button"
              disabled={anyUploading}
              style={styles.uploadBtn}
              onClick={() => fileRef.current?.click()}
            >
              Select Files / ZIP
            </button>
            <button
              type="button"
              disabled={anyUploading}
              style={styles.uploadBtnAlt}
              onClick={() => folderRef.current?.click()}
            >
              Select Folder
            </button>
          </div>

          <input
            ref={fileRef}
            type="file"
            multiple
            accept={accept}
            style={{ display: 'none' }}
            onChange={(e) => {
              void handleSelectedFiles(slot, e.target.files);
              e.target.value = '';
            }}
          />
          <input
            ref={folderRef}
            type="file"
            multiple
            {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
            style={{ display: 'none' }}
            onChange={(e) => {
              void handleSelectedFiles(slot, e.target.files);
              e.target.value = '';
            }}
          />

          {isUploading && (
            <div style={styles.uploadProgress}>
              Uploading &amp; processing... {uploadPercent}%
            </div>
          )}
        </div>

        {bayNotices[slot] && (
          <div style={styles.bayNotice}>{bayNotices[slot]}</div>
        )}

        {bayErrors[slot] && (
          <div style={styles.bayError} role="alert">
            {bayErrors[slot]}
          </div>
        )}

        {slotData && renderSlotInventory(slot, slotData)}
      </section>
    );
  };

  const hasActiveSlotData = (slot: UnifiedGadSlotData | null): boolean => {
    if (!slot) return false;
    if (slot.format === 'CAD') {
      return slot.cad.sheets.some(
        (s) => !s.effectiveSkipped && s.healthStatus !== 'CONVERSION_FAILED'
      );
    }
    const triage = slot.pdf.triage ?? [];
    if (triage.length > 0) return triage.some((t) => !t.effectiveSkipped);
    return (slot.pdf.pageCount ?? 0) > 0;
  };
  const canProceed =
    hasActiveSlotData(project.files.sl) &&
    hasActiveSlotData(project.files.approved) &&
    !uploadingSlot;

  return (
    <div style={styles.wrap}>
      <div style={styles.baysGrid}>
        {renderBay(
          'sl',
          'Supply-Line Drawings (SL)',
          'Source of truth for latest elevator specifications. Upload CAD or PDF.'
        )}
        {renderBay(
          'approved',
          'Customer-Approved Drawings',
          'Compare against SL. Supports CAD (DWG/DXF) or PDF (single/multi-PDF/folder/ZIP).'
        )}
      </div>

      <div style={styles.footerBar}>
        <div style={{ fontSize: '12.5px', color: '#475569' }}>
          {project.files.sl && project.files.approved ? (
            <>
              Pair Mode:{' '}
              <strong>
                SL {project.files.sl.format} ↔ Approved {project.files.approved.format}
              </strong>
              {project.files.sl.format === 'CAD' && project.files.approved.format === 'CAD'
                ? ' (Vector CAD Overlay enabled)'
                : ' (Hybrid/PDF visual proof side-by-side)'}
            </>
          ) : (
            'Upload both Supply-Line and Customer-Approved slots to continue.'
          )}
        </div>
        <button
          type="button"
          disabled={!canProceed}
          onClick={onNext}
          style={{
            ...styles.nextBtn,
            opacity: canProceed ? 1 : 0.5,
            cursor: canProceed ? 'pointer' : 'not-allowed',
          }}
        >
          Next: Verify Elevators →
        </button>
      </div>
    </div>
  );
};

const styles: Record<string, React.CSSProperties> = {
  wrap: { display: 'flex', flexDirection: 'column', gap: '18px' },
  baysGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(420px, 1fr))', gap: '18px' },
  bayCard: { backgroundColor: '#FFFFFF', border: '1px solid #E2E8F0', borderRadius: '10px', padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: '14px' },
  bayHeader: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px', flexWrap: 'wrap' },
  bayTitle: { fontSize: '16px', fontWeight: 700, color: '#0F172A', margin: '0 0 2px' },
  baySub: { fontSize: '12px', color: '#64748B', margin: 0 },
  formatToggle: { display: 'flex', border: '1px solid #CBD5E1', borderRadius: '6px', overflow: 'hidden' },
  fmtBtn: { border: 'none', backgroundColor: '#FFFFFF', color: '#475569', padding: '5px 10px', fontSize: '11px', fontWeight: 700, cursor: 'pointer' },
  fmtBtnActive: { backgroundColor: '#00509E', color: '#FFFFFF' },
  dropZone: { border: '1.5px dashed #CBD5E1', backgroundColor: '#F8FAFC', borderRadius: '8px', padding: '20px', textAlign: 'center', transition: 'border-color 0.15s, background-color 0.15s' },
  dropZoneActive: { border: '1.5px dashed #00509E', backgroundColor: '#EFF6FF' },
  bayNotice: { backgroundColor: '#F0F9FF', border: '1px solid #BAE6FD', color: '#0369A1', padding: '8px 12px', borderRadius: '6px', fontSize: '12px' },
  thumbFailBox: { height: '86px', backgroundColor: '#FEF2F2', color: '#991B1B', fontSize: '11px', fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '6px', textAlign: 'center' },
  uploadBtnRow: { display: 'flex', justifyContent: 'center', gap: '10px', flexWrap: 'wrap' },
  uploadBtn: { backgroundColor: '#00509E', color: '#FFFFFF', border: 'none', borderRadius: '6px', padding: '8px 14px', fontSize: '12.5px', fontWeight: 600, cursor: 'pointer' },
  uploadBtnAlt: { backgroundColor: '#FFFFFF', color: '#334155', border: '1px solid #CBD5E1', borderRadius: '6px', padding: '8px 14px', fontSize: '12.5px', fontWeight: 600, cursor: 'pointer' },
  uploadProgress: { marginTop: '10px', fontSize: '12px', fontWeight: 600, color: '#00509E' },
  bayError: { backgroundColor: '#FEF2F2', border: '1px solid #FECACA', color: '#991B1B', padding: '10px 12px', borderRadius: '6px', fontSize: '12.5px' },
  inventoryBox: { display: 'flex', flexDirection: 'column', gap: '10px' },
  invSummary: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', fontSize: '12px', color: '#0F172A' },
  formatBadgeCad: { fontSize: '10.5px', fontWeight: 700, color: '#0369A1', backgroundColor: '#E0F2FE', padding: '2px 7px', borderRadius: '5px' },
  formatBadgePdf: { fontSize: '10.5px', fontWeight: 700, color: '#6B21A8', backgroundColor: '#F3E8FF', padding: '2px 7px', borderRadius: '5px' },
  sourceFilesBox: { fontSize: '11.5px', color: '#475569', backgroundColor: '#F1F5F9', padding: '8px 10px', borderRadius: '6px' },
  thumbGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(125px, 1fr))', gap: '10px' },
  thumbCard: { border: '1px solid #E2E8F0', borderRadius: '6px', overflow: 'hidden', backgroundColor: '#FFFFFF', display: 'flex', flexDirection: 'column' },
  thumbImgBtn: { border: 'none', padding: 0, backgroundColor: '#F1F5F9', cursor: 'pointer', display: 'block' },
  thumbImg: { width: '100%', height: '86px', objectFit: 'contain', display: 'block' },
  thumbMeta: { padding: '6px 8px', display: 'flex', flexDirection: 'column', gap: '4px' },
  thumbTitle: { fontSize: '11px', fontWeight: 600, color: '#0F172A', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  healthTag: { fontSize: '10px', color: '#64748B' },
  thumbBtnRow: { display: 'flex', gap: '4px', flexWrap: 'wrap' },
  miniBtn: { border: '1px solid #CBD5E1', backgroundColor: '#F8FAFC', color: '#334155', fontSize: '10px', fontWeight: 600, padding: '2px 6px', borderRadius: '4px', cursor: 'pointer' },
  skippedBox: { borderTop: '1px solid #E2E8F0', paddingTop: '8px' },
  toggleSkippedBtn: { background: 'none', border: 'none', color: '#475569', fontSize: '12px', fontWeight: 600, cursor: 'pointer', padding: 0 },
  footerBar: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', backgroundColor: '#FFFFFF', border: '1px solid #E2E8F0', borderRadius: '10px', padding: '14px 18px', gap: '12px', flexWrap: 'wrap' },
  nextBtn: { backgroundColor: '#00509E', color: '#FFFFFF', border: 'none', borderRadius: '6px', padding: '9px 18px', fontSize: '13px', fontWeight: 600 },
};
