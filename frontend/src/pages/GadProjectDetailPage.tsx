import React, { useEffect, useRef, useState } from 'react';
import { AppHeader } from '../components/AppHeader.js';
import {
  GadDocumentSlotMetadata,
  GadPageEncodingKind,
  GadPdfSlot,
  GadPdfSlotKey,
  GadProjectWorkspace,
  getGadProject,
  getGadThumbnailUrl,
  uploadGadProjectFiles,
} from '../services/gadApi.js';

interface GadProjectDetailPageProps {
  projectId: string;
  onBackToWorkspaces: () => void;
  onSwitchMode: () => void;
}

const WORKFLOW_STEPS = [
  { id: 1, title: '1. Upload Compiled PDFs', desc: 'Supply-Line VariPDM + Customer-Approved' },
  { id: 2, title: '2. Clean & Skip Admin Pages', desc: 'Fix scan rotation, separate SDS/emails' },
  { id: 3, title: '3. Map Elevators & Sheets', desc: 'Confirm paired sheets & Similar To rules' },
  { id: 4, title: '4. Red-Pen Checklist & MS2', desc: 'Inspect crops and MS2 impacts' },
];

const ENCODING_LABELS: Record<GadPageEncodingKind, string> = {
  VARIPDM_VECTOR_STROKES: 'VariPDM Vector Sheet',
  AUTOCAD_SHX: 'AutoCAD SHX Drawing',
  ADOBE_ANNOTATED_TEXT: 'Adobe Annotated PDF',
  PURE_SCAN_NO_TEXT: 'Scanned Drawing',
  MIXED_OR_VECTOR_TEXT: 'Text / Vector PDF',
  UNKNOWN: 'PDF Document',
};

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

interface UploadBayProps {
  projectId: string;
  slot: GadPdfSlot;
  slotKey: GadPdfSlotKey;
  stepTag: string;
  title: string;
  description: string;
  metadata: GadDocumentSlotMetadata | null;
  isUploading: boolean;
  errorText: string | null;
  onSelectFile: (slot: GadPdfSlot, file: File) => void;
  onPreviewPage: (slotKey: GadPdfSlotKey, pageNumber: number, cacheVersion: string) => void;
}

const CompiledPdfUploadBay: React.FC<UploadBayProps> = ({
  projectId,
  slot,
  slotKey,
  stepTag,
  title,
  description,
  metadata,
  isUploading,
  errorText,
  onSelectFile,
  onPreviewPage,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  const handleFiles = (fileList: FileList | null) => {
    const file = fileList?.[0];
    if (!file) return;
    onSelectFile(slot, file);
  };

  return (
    <div
      style={{
        ...styles.slotCard,
        borderColor: isDragging ? '#0055D4' : '#E2E8F0',
        backgroundColor: isDragging ? '#F0F6FF' : '#FFFFFF',
      }}
      onDragOver={(e) => {
        e.preventDefault();
        if (!isUploading) setIsDragging(true);
      }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragging(false);
        if (!isUploading) handleFiles(e.dataTransfer.files);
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
            disabled={isUploading}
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
                {metadata.documentEncodingSummary && (
                  <>
                    <span>•</span>
                    <span style={styles.encodingPill}>
                      {ENCODING_LABELS[metadata.documentEncodingSummary] || metadata.documentEncodingSummary}
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>

          {metadata.pages && metadata.pages.length > 0 && (
            <div style={styles.thumbSection}>
              <div style={styles.thumbSectionLabel}>
                Page Previews ({metadata.pages.length}) — Click a page to inspect
              </div>
              <div style={styles.thumbGrid}>
                {metadata.pages.map((page) => (
                  <button
                    key={page.pageNumber}
                    type="button"
                    style={styles.thumbCard}
                    onClick={() => onPreviewPage(slotKey, page.pageNumber, metadata.uploadedAt)}
                  >
                    <div style={styles.thumbImgWrap}>
                      <img
                        src={getGadThumbnailUrl(
                          projectId,
                          slotKey,
                          page.pageNumber,
                          metadata.uploadedAt
                        )}
                        alt={`${title} Page ${page.pageNumber}`}
                        style={styles.thumbImg}
                        loading="lazy"
                      />
                    </div>
                    <div style={styles.thumbCaption}>
                      <span style={styles.thumbPageNum}>Page {page.pageNumber}</span>
                      {page.pdfRotationDeg !== 0 && (
                        <span style={styles.rotationTag}>{page.pdfRotationDeg}°</span>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : (
        <button
          type="button"
          disabled={isUploading}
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

export const GadProjectDetailPage: React.FC<GadProjectDetailPageProps> = ({
  projectId,
  onBackToWorkspaces,
  onSwitchMode,
}) => {
  const [project, setProject] = useState<GadProjectWorkspace | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [pageError, setPageError] = useState<string | null>(null);

  const [uploadingSlot, setUploadingSlot] = useState<GadPdfSlot | null>(null);
  const [slotErrors, setSlotErrors] = useState<Record<GadPdfSlot, string | null>>({
    slPdf: null,
    approvedPdf: null,
  });

  const [previewModal, setPreviewModal] = useState<{
    slotKey: GadPdfSlotKey;
    pageNumber: number;
    cacheVersion: string;
  } | null>(null);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setIsLoading(true);
      setPageError(null);
      try {
        const fetched = await getGadProject(projectId);
        if (active) setProject(fetched);
      } catch (err) {
        if (active) {
          setPageError(err instanceof Error ? err.message : 'Unable to load project workspace.');
        }
      } finally {
        if (active) setIsLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [projectId]);

  const handleUploadSlotFile = async (slot: GadPdfSlot, file: File) => {
    if (!file.name.toLowerCase().endsWith('.pdf')) {
      setSlotErrors((prev) => ({
        ...prev,
        [slot]: 'Please select a compiled PDF document (.pdf).',
      }));
      return;
    }

    setUploadingSlot(slot);
    setSlotErrors((prev) => ({ ...prev, [slot]: null }));

    try {
      const updated = await uploadGadProjectFiles(
        projectId,
        slot === 'slPdf' ? { slPdf: file } : { approvedPdf: file }
      );
      setProject(updated);
    } catch (err) {
      setSlotErrors((prev) => ({
        ...prev,
        [slot]: err instanceof Error ? err.message : 'Failed to upload PDF file.',
      }));
    } finally {
      setUploadingSlot(null);
    }
  };

  const subtitle = project
    ? [project.towerOrScope, project.referenceNo].filter(Boolean).join(' • ') ||
      'Individual GAD Project Workspace'
    : 'Individual GAD Project Workspace';

  const bothUploaded = Boolean(project?.files.slPdf && project?.files.approvedPdf);

  return (
    <div style={styles.container}>
      <AppHeader
        title={project ? project.projectName : 'GAD Project Workspace'}
        subtitle={subtitle}
        onSwitchMode={onSwitchMode}
        rightContent={
          <button type="button" style={styles.backBtn} onClick={onBackToWorkspaces}>
            ← All Projects
          </button>
        }
      />

      <main style={styles.main}>
        <div style={styles.wrap}>
          {isLoading ? (
            <div style={styles.stateCard}>
              <p style={styles.stateText}>Loading project workspace...</p>
            </div>
          ) : pageError || !project ? (
            <div style={styles.stateCard}>
              <h2 style={styles.stateTitle}>Workspace Unavailable</h2>
              <p style={styles.stateText}>{pageError || 'Project workspace not found.'}</p>
              <button type="button" style={styles.primaryBtn} onClick={onBackToWorkspaces}>
                Back to Project Workspaces
              </button>
            </div>
          ) : (
            <>
              <div style={styles.stepperGrid}>
                {WORKFLOW_STEPS.map((step, idx) => {
                  const isActive = idx === 0;
                  const isCompleted = idx === 0 && bothUploaded;
                  return (
                    <div
                      key={step.id}
                      style={{
                        ...styles.stepCard,
                        borderColor: isCompleted
                          ? '#059669'
                          : isActive
                            ? '#0055D4'
                            : '#E2E8F0',
                        backgroundColor: isActive || isCompleted ? '#FFFFFF' : '#F8FAFC',
                      }}
                    >
                      <div
                        style={{
                          ...styles.stepTitle,
                          color: isCompleted ? '#059669' : isActive ? '#0055D4' : '#334155',
                        }}
                      >
                        {step.title}
                      </div>
                      <div style={styles.stepDesc}>{step.desc}</div>
                    </div>
                  );
                })}
              </div>

              <div style={styles.uploadSlotsGrid}>
                <CompiledPdfUploadBay
                  projectId={project.projectId}
                  slot="slPdf"
                  slotKey="sl"
                  stepTag="DOCUMENT 01 • VARI-PDM BASELINE"
                  title="Supply-Line Compiled GAD PDF"
                  description="Compiled VariPDM drawing package (G-sheets, A/B layouts, I-sheets, Floor Charts)."
                  metadata={project.files.slPdf}
                  isUploading={uploadingSlot === 'slPdf'}
                  errorText={slotErrors.slPdf}
                  onSelectFile={handleUploadSlotFile}
                  onPreviewPage={(slotKey, pageNumber, cacheVersion) =>
                    setPreviewModal({ slotKey, pageNumber, cacheVersion })
                  }
                />

                <CompiledPdfUploadBay
                  projectId={project.projectId}
                  slot="approvedPdf"
                  slotKey="approved"
                  stepTag="DOCUMENT 02 • CUSTOMER RETURN"
                  title="Customer-Approved Compiled PDF"
                  description="Scanned or Adobe-annotated customer package containing written markups and requested changes."
                  metadata={project.files.approvedPdf}
                  isUploading={uploadingSlot === 'approvedPdf'}
                  errorText={slotErrors.approvedPdf}
                  onSelectFile={handleUploadSlotFile}
                  onPreviewPage={(slotKey, pageNumber, cacheVersion) =>
                    setPreviewModal({ slotKey, pageNumber, cacheVersion })
                  }
                />
              </div>

              <div style={styles.bottomBar}>
                <div style={styles.bottomStatus}>
                  {bothUploaded ? (
                    <span style={styles.statusReadyText}>
                      <span style={styles.dotGreen} />
                      Both PDFs staged ({project.files.slPdf?.pageCount} SL pages,{' '}
                      {project.files.approvedPdf?.pageCount} Approved pages)
                    </span>
                  ) : (
                    <span style={styles.statusPendingText}>
                      <span style={styles.dotAmber} />
                      Upload both compiled PDFs to proceed to page cleanup and elevator mapping
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  disabled
                  title="Next step: Feature GAD-F4 (Scan Orientation & Admin Page Filter)"
                  style={{
                    ...styles.nextStageBtn,
                    backgroundColor: bothUploaded ? '#CBD5E1' : '#E2E8F0',
                    color: bothUploaded ? '#334155' : '#94A3B8',
                  }}
                >
                  {bothUploaded
                    ? 'Ready for Page Cleanup & Admin Filter (Next: GAD-F4)'
                    : 'Upload Both PDFs to Continue'}
                </button>
              </div>
            </>
          )}
        </div>
      </main>

      {previewModal && (
        <div
          style={styles.modalBackdrop}
          onClick={() => setPreviewModal(null)}
          role="dialog"
          aria-modal="true"
        >
          <div style={styles.modalCard} onClick={(e) => e.stopPropagation()}>
            <div style={styles.modalHeader}>
              <span style={styles.modalTitle}>
                {previewModal.slotKey === 'sl' ? 'Supply-Line PDF' : 'Customer-Approved PDF'} —
                Page {previewModal.pageNumber}
              </span>
              <button
                type="button"
                style={styles.modalCloseBtn}
                onClick={() => setPreviewModal(null)}
              >
                Close
              </button>
            </div>
            <div style={styles.modalImgContainer}>
              <img
                src={getGadThumbnailUrl(
                  projectId,
                  previewModal.slotKey,
                  previewModal.pageNumber,
                  previewModal.cacheVersion
                )}
                alt={`Page ${previewModal.pageNumber} Preview`}
                style={styles.modalImg}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

const styles: Record<string, React.CSSProperties> = {
  container: {
    display: 'flex',
    flexDirection: 'column',
    minHeight: '100vh',
    width: '100vw',
    backgroundColor: '#F8FAFC',
  },
  backBtn: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #CBD5E1',
    color: '#0F172A',
    fontSize: '12px',
    fontWeight: 600,
    padding: '7px 14px',
    borderRadius: '6px',
    cursor: 'pointer',
  },
  main: {
    flex: 1,
    padding: '28px',
  },
  wrap: {
    maxWidth: '1120px',
    margin: '0 auto',
  },
  stateCard: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #E2E8F0',
    borderRadius: '12px',
    padding: '40px 28px',
    textAlign: 'center',
  },
  stateTitle: {
    fontSize: '18px',
    fontWeight: 700,
    color: '#0F172A',
    margin: '0 0 8px 0',
  },
  stateText: {
    fontSize: '14px',
    color: '#64748B',
    margin: '0 0 18px 0',
  },
  primaryBtn: {
    backgroundColor: '#0055D4',
    border: 'none',
    color: '#FFFFFF',
    fontSize: '13px',
    fontWeight: 600,
    padding: '9px 18px',
    borderRadius: '6px',
    cursor: 'pointer',
  },
  stepperGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
    gap: '12px',
    marginBottom: '20px',
  },
  stepCard: {
    border: '1px solid',
    borderRadius: '10px',
    padding: '13px 16px',
  },
  stepTitle: {
    fontSize: '13px',
    fontWeight: 700,
    marginBottom: '4px',
  },
  stepDesc: {
    fontSize: '12px',
    color: '#64748B',
  },
  uploadSlotsGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(380px, 1fr))',
    gap: '20px',
    marginBottom: '20px',
  },
  slotCard: {
    border: '1px solid #E2E8F0',
    borderRadius: '14px',
    padding: '22px',
    display: 'flex',
    flexDirection: 'column',
    gap: '14px',
    transition: 'all 0.15s ease',
  },
  slotHeaderRow: {
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: '12px',
  },
  slotBadge: {
    fontSize: '11px',
    fontWeight: 700,
    color: '#0055D4',
    letterSpacing: '0.05em',
    display: 'block',
    marginBottom: '4px',
  },
  slotTitle: {
    fontSize: '17px',
    fontWeight: 700,
    color: '#0F172A',
    margin: '0 0 4px 0',
  },
  slotDesc: {
    fontSize: '13px',
    color: '#64748B',
    margin: 0,
    lineHeight: '1.45',
  },
  replaceBtn: {
    backgroundColor: '#F1F5F9',
    border: '1px solid #CBD5E1',
    color: '#334155',
    fontSize: '12px',
    fontWeight: 600,
    padding: '6px 12px',
    borderRadius: '6px',
    cursor: 'pointer',
    flexShrink: 0,
  },
  dropZoneBtn: {
    border: '2px dashed #CBD5E1',
    borderRadius: '12px',
    padding: '38px 20px',
    backgroundColor: '#F8FAFC',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    cursor: 'pointer',
    textAlign: 'center',
  },
  dropZoneIcon: {
    marginBottom: '10px',
  },
  dropZoneMain: {
    fontSize: '14px',
    fontWeight: 500,
    color: '#1E293B',
    marginBottom: '6px',
  },
  browseLink: {
    color: '#0055D4',
    fontWeight: 600,
    textDecoration: 'underline',
  },
  dropZoneSub: {
    fontSize: '12px',
    color: '#64748B',
  },
  uploadedBody: {
    display: 'flex',
    flexDirection: 'column',
    gap: '14px',
  },
  fileSummaryCard: {
    display: 'flex',
    alignItems: 'center',
    gap: '12px',
    padding: '14px 16px',
    borderRadius: '10px',
    backgroundColor: '#F8FAFC',
    border: '1px solid #E2E8F0',
  },
  fileSummaryIcon: {
    flexShrink: 0,
    display: 'flex',
  },
  fileSummaryText: {
    flex: 1,
    minWidth: 0,
  },
  fileName: {
    fontSize: '14px',
    fontWeight: 600,
    color: '#0F172A',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    marginBottom: '4px',
  },
  fileMetaRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '8px',
    fontSize: '12px',
    color: '#475569',
  },
  encodingPill: {
    fontSize: '11px',
    fontWeight: 600,
    color: '#0055D4',
    backgroundColor: '#EFF6FF',
    border: '1px solid #DBEAFE',
    padding: '2px 8px',
    borderRadius: '10px',
  },
  thumbSection: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
  },
  thumbSectionLabel: {
    fontSize: '12px',
    fontWeight: 600,
    color: '#475569',
  },
  thumbGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(112px, 1fr))',
    gap: '10px',
    maxHeight: '280px',
    overflowY: 'auto',
    padding: '2px',
  },
  thumbCard: {
    border: '1px solid #E2E8F0',
    borderRadius: '8px',
    backgroundColor: '#FFFFFF',
    padding: '6px',
    cursor: 'pointer',
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    textAlign: 'left',
  },
  thumbImgWrap: {
    height: '82px',
    backgroundColor: '#F1F5F9',
    borderRadius: '4px',
    overflow: 'hidden',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  },
  thumbImg: {
    maxWidth: '100%',
    maxHeight: '100%',
    objectFit: 'contain',
    display: 'block',
  },
  thumbCaption: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '4px',
  },
  thumbPageNum: {
    fontSize: '11px',
    fontWeight: 600,
    color: '#334155',
  },
  rotationTag: {
    fontSize: '10px',
    fontWeight: 700,
    color: '#D97706',
    backgroundColor: '#FFFBEB',
    border: '1px solid #FDE68A',
    padding: '1px 5px',
    borderRadius: '4px',
  },
  slotError: {
    fontSize: '12px',
    color: '#DC2626',
    backgroundColor: '#FEF2F2',
    border: '1px solid #FECACA',
    borderRadius: '8px',
    padding: '8px 12px',
  },
  bottomBar: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #E2E8F0',
    borderRadius: '12px',
    padding: '14px 20px',
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '12px',
  },
  bottomStatus: {
    fontSize: '13px',
    fontWeight: 500,
  },
  statusReadyText: {
    color: '#059669',
    display: 'inline-flex',
    alignItems: 'center',
    gap: '8px',
  },
  statusPendingText: {
    color: '#64748B',
    display: 'inline-flex',
    alignItems: 'center',
    gap: '8px',
  },
  dotGreen: {
    width: '8px',
    height: '8px',
    borderRadius: '50%',
    backgroundColor: '#10B981',
    display: 'inline-block',
  },
  dotAmber: {
    width: '8px',
    height: '8px',
    borderRadius: '50%',
    backgroundColor: '#F59E0B',
    display: 'inline-block',
  },
  nextStageBtn: {
    border: 'none',
    fontSize: '13px',
    fontWeight: 600,
    padding: '10px 18px',
    borderRadius: '8px',
    cursor: 'not-allowed',
  },
  modalBackdrop: {
    position: 'fixed',
    inset: 0,
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '24px',
    zIndex: 50,
  },
  modalCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: '12px',
    maxWidth: '760px',
    width: '100%',
    overflow: 'hidden',
    boxShadow: '0 20px 50px rgba(0,0,0,0.2)',
  },
  modalHeader: {
    padding: '14px 20px',
    borderBottom: '1px solid #E2E8F0',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  modalTitle: {
    fontSize: '14px',
    fontWeight: 700,
    color: '#0F172A',
  },
  modalCloseBtn: {
    backgroundColor: '#F1F5F9',
    border: '1px solid #CBD5E1',
    color: '#334155',
    fontSize: '12px',
    fontWeight: 600,
    padding: '5px 12px',
    borderRadius: '6px',
    cursor: 'pointer',
  },
  modalImgContainer: {
    padding: '20px',
    backgroundColor: '#F8FAFC',
    display: 'flex',
    justifyContent: 'center',
    maxHeight: '75vh',
    overflow: 'auto',
  },
  modalImg: {
    maxWidth: '100%',
    height: 'auto',
    border: '1px solid #CBD5E1',
    borderRadius: '6px',
    backgroundColor: '#FFFFFF',
  },
};
