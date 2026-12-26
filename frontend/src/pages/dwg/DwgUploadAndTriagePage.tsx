import React, { useRef, useState } from 'react';
import { gadProjectDetailStyles as styles } from '../../components/gads/project/GadProjectDetail.styles.js';
import { GadLiveProgressPanel } from '../../components/gads/wizard/GadLiveProgressPanel.js';
import { useDwgLiveProgress } from '../../hooks/useDwgLiveProgress.js';
import { getDwgThumbnailUrl } from '../../services/dwgApi.js';
import type {
  DwgProjectStep,
  DwgProjectWorkspace,
  DwgSheetHealthStatus,
  DwgSheetInventoryItem,
  DwgSlot,
  DwgSlotKey,
  DwgSlotMetadata,
} from '../../types/dwg.js';
import type { GadProgressOperation } from '../../types/gad.js';
import { formatDate } from '../../utils/formatters.js';
import { DwgWizardLayout } from './DwgProjectSetupPage.js';

// Non-standard Chromium/WebKit folder-picker attributes. The scoped cast keeps
// global JSX intrinsic element types untouched.
const FOLDER_INPUT_PROPS = {
  webkitdirectory: '',
  directory: '',
} as unknown as React.InputHTMLAttributes<HTMLInputElement>;

const HEALTH_BADGE_MAP: Record<
  DwgSheetHealthStatus,
  { label: string; color: string; bg: string; border: string }
> = {
  HEALTHY: { label: 'Healthy', color: '#059669', bg: '#ECFDF5', border: '#A7F3D0' },
  BORDER_FALLBACK: { label: 'Border Fallback', color: '#B45309', bg: '#FFFBEB', border: '#FDE68A' },
  UNRESOLVED_XREF: { label: 'Unresolved XRef', color: '#DC2626', bg: '#FEF2F2', border: '#FECACA' },
  EXPLODED_OR_RASTER_UNREADABLE: {
    label: 'Raster / Exploded',
    color: '#DC2626',
    bg: '#FEF2F2',
    border: '#FECACA',
  },
  CONVERSION_FAILED: {
    label: 'Conversion Failed',
    color: '#DC2626',
    bg: '#FEF2F2',
    border: '#FECACA',
  },
};

const HEALTH_DESCRIPTIONS: Record<DwgSheetHealthStatus, string> = {
  HEALTHY: 'Geometry and title block parsed cleanly.',
  BORDER_FALLBACK: 'Drawing border detected heuristically — verify sheet framing before relying on dimensions.',
  UNRESOLVED_XREF: 'One or more external references could not be resolved; external geometry may be missing.',
  EXPLODED_OR_RASTER_UNREADABLE: 'Sheet contains exploded vectors or unreadable raster content; text may be incomplete.',
  CONVERSION_FAILED: 'DWG conversion to DXF failed for this sheet; the sheet is excluded by default.',
};

function countActiveSheets(sheets: DwgSheetInventoryItem[]): number {
  return sheets.reduce(
    (count, sheet) =>
      count + (!sheet.effectiveSkipped && sheet.healthStatus !== 'CONVERSION_FAILED' ? 1 : 0),
    0
  );
}

type FileSystemEntryLike = {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath?: string;
  file?: (success: (f: File) => void, error?: (err: unknown) => void) => void;
  createReader?: () => {
    readEntries: (success: (entries: FileSystemEntryLike[]) => void, error?: (err: unknown) => void) => void;
  };
};

async function collectDroppedFilesWithPaths(
  dataTransfer: DataTransfer
): Promise<{ files: File[]; relativePaths: string[] }> {
  const items = dataTransfer.items ? Array.from(dataTransfer.items) : [];
  const entries = items
    .map((item) => {
      const getEntry = (item as DataTransferItem & { webkitGetAsEntry?: () => FileSystemEntryLike | null }).webkitGetAsEntry;
      return typeof getEntry === 'function' ? getEntry.call(item) : null;
    })
    .filter((entry): entry is FileSystemEntryLike => Boolean(entry));

  if (entries.length === 0) {
    const plain = Array.from(dataTransfer.files);
    return { files: plain, relativePaths: plain.map((f) => f.name) };
  }

  const files: File[] = [];
  const relativePaths: string[] = [];

  const readAllEntries = async (
    reader: NonNullable<FileSystemEntryLike['createReader']> extends () => infer R ? R : never
  ): Promise<FileSystemEntryLike[]> => {
    const all: FileSystemEntryLike[] = [];
    while (true) {
      const batch = await new Promise<FileSystemEntryLike[]>((resolve) => {
        reader.readEntries(resolve, () => resolve([]));
      });
      if (batch.length === 0) break;
      all.push(...batch);
    }
    return all;
  };

  const walkEntry = async (entry: FileSystemEntryLike, prefix: string): Promise<void> => {
    if (entry.isFile && entry.file) {
      const file = await new Promise<File | null>((resolve) => {
        entry.file!(resolve, () => resolve(null));
      });
      if (file) {
        const rel = (entry.fullPath || `${prefix}${file.name}`).replace(/^\/+/, '');
        files.push(file);
        relativePaths.push(rel || file.name);
      }
      return;
    }
    if (entry.isDirectory && entry.createReader) {
      const reader = entry.createReader();
      const children = await readAllEntries(reader);
      const nextPrefix = `${prefix}${entry.name}/`;
      for (const child of children) {
        await walkEntry(child, nextPrefix);
      }
    }
  };

  for (const entry of entries) {
    await walkEntry(entry, '');
  }
  return { files, relativePaths };
}

function getFolderBadgeLabel(relativePath?: string | null): string | null {
  if (!relativePath) return null;
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = normalized.split('/');
  if (parts.length < 2) return null;
  const parent = parts.slice(0, -1).join(' / ');
  return parent.length > 32 ? `.../${parts[parts.length - 2]}` : parent;
}

interface DwgUploadBayProps {
  projectId: string;
  cacheVersion: string;
  slot: DwgSlot;
  slotKey: DwgSlotKey;
  stepTag: string;
  title: string;
  description: string;
  metadata: DwgSlotMetadata | null;
  isUploading: boolean;
  uploadPercent: number | null;
  isBusy: boolean;
  errorText: string | null;
  onFilesSelected: (slot: DwgSlot, files: File[], relativePaths?: string[]) => void;
  onPreviewPage: (slotKey: DwgSlotKey, pageNumber: number) => void;
  onToggleSheetSkip: (slot: DwgSlot, pageNumber: number, skip: boolean) => void;
}

const DwgUploadBay: React.FC<DwgUploadBayProps> = ({
  projectId,
  cacheVersion,
  slot,
  slotKey,
  stepTag,
  title,
  description,
  metadata,
  isUploading,
  uploadPercent,
  isBusy,
  errorText,
  onFilesSelected,
  onPreviewPage,
  onToggleSheetSkip,
}) => {
  const zipInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const filesInputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);
  const [isDragging, setIsDragging] = useState(false);
  const [showIgnored, setShowIgnored] = useState(false);

  const handleFileList = (fileList: FileList | null) => {
    if (isBusy) return;
    const files = fileList ? Array.from(fileList) : [];
    if (files.length > 0) {
      const relPaths = files.map((f) => {
        const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath;
        return rel || f.name;
      });
      onFilesSelected(slot, files, relPaths);
    }
  };

  const sheets = metadata?.sheets ?? [];
  const activeCount = countActiveSheets(sheets);
  const skippedCount = sheets.length - activeCount;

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
        if (!isBusy) {
          void collectDroppedFilesWithPaths(e.dataTransfer).then(({ files, relativePaths }) => {
            if (files.length > 0) {
              onFilesSelected(slot, files, relativePaths);
            }
          });
        }
      }}
    >
      <div style={styles.slotHeaderRow}>
        <div>
          <span style={styles.slotBadge}>{stepTag}</span>
          <h2 style={styles.slotTitle}>{title}</h2>
          <p style={styles.slotDesc}>{description}</p>
        </div>
      </div>

      <div style={localStyles.uploadMethodsRow}>
        <button
          type="button"
          disabled={isBusy}
          style={{
            ...localStyles.methodBtn,
            opacity: isBusy ? 0.55 : 1,
            cursor: isBusy ? 'not-allowed' : 'pointer',
          }}
          onClick={() => zipInputRef.current?.click()}
        >
          Upload .zip
        </button>
        <button
          type="button"
          disabled={isBusy}
          style={{
            ...localStyles.methodBtn,
            opacity: isBusy ? 0.55 : 1,
            cursor: isBusy ? 'not-allowed' : 'pointer',
          }}
          onClick={() => folderInputRef.current?.click()}
        >
          Select Folder
        </button>
        <button
          type="button"
          disabled={isBusy}
          style={{
            ...localStyles.methodBtn,
            opacity: isBusy ? 0.55 : 1,
            cursor: isBusy ? 'not-allowed' : 'pointer',
          }}
          onClick={() => filesInputRef.current?.click()}
        >
          Select .dwg / .dxf
        </button>
      </div>
      <div style={localStyles.methodsHint}>
        Upload a .zip archive, pick a folder of drawings, or drag &amp; drop .dwg / .dxf files
        anywhere in this card.
      </div>

      {metadata ? (
        <div style={styles.uploadedBody}>
          <div style={styles.fileSummaryCard}>
            <div style={styles.fileSummaryIcon}>
              <svg
                width="24"
                height="24"
                viewBox="0 0 24 24"
                fill="none"
                stroke={activeCount > 0 ? '#059669' : '#D97706'}
                strokeWidth="2.2"
              >
                <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
                <polyline points="22 4 12 14.01 9 11.01" />
              </svg>
            </div>
            <div style={styles.fileSummaryText}>
              <div style={styles.fileName} title={metadata.sourceLabel}>
                {metadata.sourceLabel}
              </div>
              <div style={styles.fileMetaRow}>
                <span style={styles.encodingPill}>
                  {metadata.uploadKind === 'ZIP' ? 'ZIP Archive' : 'Multi-file CAD'}
                </span>
                <span>{metadata.totalFilesReceived} files received</span>
                <span>•</span>
                <span style={activeCount > 0 ? styles.activePagesText : localStyles.noActiveText}>
                  {activeCount} active / {skippedCount} skipped
                </span>
                <span>•</span>
                <span>Uploaded {formatDate(metadata.uploadedAt)}</span>
              </div>
            </div>
          </div>

          {metadata.ignoredFiles.length > 0 && (
            <div>
              <button
                type="button"
                style={localStyles.ignoredPill}
                aria-expanded={showIgnored}
                onClick={() => setShowIgnored((prev) => !prev)}
              >
                <span>
                  Ignored {metadata.ignoredFiles.length} non-drawing file
                  {metadata.ignoredFiles.length === 1 ? '' : 's'}
                </span>
                <span>{showIgnored ? '▴' : '▾'}</span>
              </button>
              {showIgnored && (
                <ul style={localStyles.ignoredList}>
                  {metadata.ignoredFiles.map((item, idx) => (
                    <li
                      key={`${item.originalName}-${idx}`}
                      style={{
                        ...localStyles.ignoredItem,
                        borderBottom:
                          idx === metadata.ignoredFiles.length - 1
                            ? 'none'
                            : '1px solid #FEF3C7',
                      }}
                    >
                      <span style={localStyles.ignoredName} title={item.originalName}>
                        {item.originalName}
                      </span>
                      <span style={localStyles.ignoredReason}>{item.reason}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div style={styles.thumbSection}>
            <div style={styles.thumbSectionLabel}>
              CAD Sheets ({sheets.length}) — {activeCount} active / {skippedCount} skipped • Click a
              thumbnail to inspect Hi-Res proof
            </div>
            {sheets.length === 0 ? (
              <div style={localStyles.noSheetsText}>
                No readable CAD sheets were extracted from this bundle. Check the upload or replace
                it with valid .dwg / .dxf files.
              </div>
            ) : (
              <div
                style={{
                  ...styles.thumbGrid,
                  gridTemplateColumns: 'repeat(auto-fill, minmax(188px, 1fr))',
                  maxHeight: '460px',
                }}
              >
                {sheets.map((sheet) => {
                  const health = HEALTH_BADGE_MAP[sheet.healthStatus] ?? HEALTH_BADGE_MAP.HEALTHY;
                  const healthDescription =
                    HEALTH_DESCRIPTIONS[sheet.healthStatus] ?? HEALTH_DESCRIPTIONS.HEALTHY;
                  const healthTooltip =
                    sheet.healthWarnings.length > 0
                      ? `${sheet.healthStatus} — ${sheet.healthWarnings.join(' • ')}`
                      : `${sheet.healthStatus} — ${healthDescription}`;
                  const warningText =
                    sheet.healthWarnings.length > 0
                      ? sheet.healthWarnings.join(' • ')
                      : sheet.healthStatus !== 'HEALTHY'
                        ? healthDescription
                        : null;
                  const warningColor =
                    sheet.healthStatus === 'HEALTHY' || sheet.healthStatus === 'BORDER_FALLBACK'
                      ? '#B45309'
                      : '#B91C1C';
                  const duplicateTitle =
                    sheet.duplicateReason || 'Potential duplicate sheet detected during ingest.';
                  const isConversionFailed = sheet.healthStatus === 'CONVERSION_FAILED';
                  const hasPreview = Boolean(sheet.thumbFilename) && !isConversionFailed;
                  const isSkipped = sheet.effectiveSkipped || isConversionFailed;
                  const cardBorderColor = isSkipped
                    ? '#FDE68A'
                    : sheet.healthStatus !== 'HEALTHY'
                      ? '#FECACA'
                      : sheet.suspectedDuplicate
                        ? '#FDE68A'
                        : '#E2E8F0';

                  return (
                    <div
                      key={`${slot}-${sheet.pageNumber}`}
                      style={{
                        ...styles.thumbCard,
                        padding: '8px',
                        gap: '6px',
                        opacity: isSkipped ? 0.72 : 1,
                        backgroundColor: isSkipped ? '#F8FAFC' : '#FFFFFF',
                        borderColor: cardBorderColor,
                      }}
                    >
                      {hasPreview ? (
                        <button
                          type="button"
                          style={styles.thumbImgBtn}
                          title={`Inspect ${sheet.originalFilename || `Page ${sheet.pageNumber}`} in Hi-Res viewer`}
                          onClick={() => onPreviewPage(slotKey, sheet.pageNumber)}
                        >
                          <div style={styles.thumbImgWrap}>
                            <img
                              src={getDwgThumbnailUrl(
                                projectId,
                                slotKey,
                                sheet.pageNumber,
                                cacheVersion,
                                'raw'
                              )}
                              alt={`${title} Page ${sheet.pageNumber} - ${sheet.originalFilename}`}
                              style={styles.thumbImg}
                              loading="lazy"
                            />
                          </div>
                        </button>
                      ) : (
                        <div style={localStyles.previewPlaceholder}>
                          <span style={localStyles.previewPlaceholderText}>
                            {isConversionFailed
                              ? 'Preview unavailable (conversion failed)'
                              : 'Preview unavailable'}
                          </span>
                        </div>
                      )}

                      <div style={styles.thumbCaption}>
                        <span style={styles.thumbPageNum}>Page {sheet.pageNumber}</span>
                        {isSkipped && (
                          <span style={localStyles.skippedTag}>
                            {isConversionFailed ? 'Failed' : 'Skipped'}
                          </span>
                        )}
                      </div>

                      <div
                        style={localStyles.sheetFilename}
                        title={sheet.relativePath || sheet.originalFilename}
                      >
                        {sheet.originalFilename || sheet.relativePath || 'Untitled CAD sheet'}
                      </div>

                      <div style={styles.discMetaBox}>
                        <span style={localStyles.formatPill}>{sheet.sourceFormat}</span>
                        <span style={localStyles.versionPill}>
                          {sheet.dwgVersion || sheet.sourceFormat}
                        </span>
                        {getFolderBadgeLabel(sheet.relativePath) && (
                          <span
                            style={localStyles.versionPill}
                            title={`Folder: ${sheet.relativePath}`}
                          >
                            📁 {getFolderBadgeLabel(sheet.relativePath)}
                          </span>
                        )}
                        {sheet.layoutName && (
                          <span style={localStyles.versionPill} title={`Paper Space layout: ${sheet.layoutName}`}>
                            Layout: {sheet.layoutName}
                          </span>
                        )}
                        <span
                          style={{
                            ...localStyles.healthBadge,
                            color: health.color,
                            backgroundColor: health.bg,
                            borderColor: health.border,
                          }}
                          title={healthTooltip}
                        >
                          {health.label}
                        </span>
                      </div>

                      {sheet.suspectedDuplicate && (
                        <div style={styles.discMetaBox}>
                          <span style={localStyles.duplicateBadge} title={duplicateTitle}>
                            Suspected Duplicate
                          </span>
                        </div>
                      )}

                      {sheet.suspectedDuplicate && sheet.duplicateReason && (
                        <div style={localStyles.duplicateNote} title={sheet.duplicateReason}>
                          Duplicate: {sheet.duplicateReason}
                        </div>
                      )}

                      {warningText && (
                        <div
                          style={{ ...localStyles.warningText, color: warningColor }}
                          title={healthTooltip}
                        >
                          ⚠ {warningText}
                        </div>
                      )}

                      <div style={localStyles.sheetActionRow}>
                        {isConversionFailed ? (
                          <span
                            style={localStyles.excludedFailedPill}
                            title="Sheets that failed CAD conversion cannot be included in comparison."
                          >
                            Excluded (failed)
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={isBusy}
                            title={
                              isSkipped
                                ? 'Include this sheet in CAD extraction and comparison'
                                : 'Skip this sheet from CAD extraction and comparison'
                            }
                            style={{
                              ...(isSkipped
                                ? localStyles.includeBtn
                                : {
                                    ...styles.miniBtnSkip,
                                    width: '100%',
                                    padding: '4px 8px',
                                    fontSize: '11px',
                                    borderRadius: '5px',
                                  }),
                              opacity: isBusy ? 0.55 : 1,
                              cursor: isBusy ? 'not-allowed' : 'pointer',
                            }}
                            onClick={() => onToggleSheetSkip(slot, sheet.pageNumber, !isSkipped)}
                          >
                            {isSkipped ? 'Include' : 'Skip'}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ) : (
        <button
          type="button"
          disabled={isBusy}
          style={{
            ...styles.dropZoneBtn,
            cursor: isBusy ? 'not-allowed' : 'pointer',
            opacity: isBusy && !isUploading ? 0.65 : 1,
          }}
          onClick={() => filesInputRef.current?.click()}
        >
          <div style={styles.dropZoneIcon}>
            <svg
              width="32"
              height="32"
              viewBox="0 0 24 24"
              fill="none"
              stroke="#94A3B8"
              strokeWidth="1.8"
            >
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="17 8 12 3 7 8" />
              <line x1="12" y1="3" x2="12" y2="15" />
            </svg>
          </div>
          <div style={styles.dropZoneMain}>
            {isUploading ? (
              'Uploading & inspecting CAD bundle...'
            ) : (
              <>
                Drop .dwg / .dxf files or a .zip archive here, or{' '}
                <span style={styles.browseLink}>browse</span>
              </>
            )}
          </div>
          <div style={styles.dropZoneSub}>
            AutoCAD .dwg / .dxf • .zip archive • nested folders (non-CAD files auto-skipped, max 500
            CAD files per slot)
          </div>
        </button>
      )}

      {isUploading && typeof uploadPercent === 'number' && (
        <div style={{ marginTop: '4px' }}>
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
            <span>
              {uploadPercent < 100
                ? 'Uploading CAD bundle...'
                : 'Converting & inspecting CAD sheets...'}
            </span>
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

      {errorText && (
        <div style={styles.slotError} role="alert">
          {errorText}
        </div>
      )}

      <input
        ref={zipInputRef}
        type="file"
        accept=".zip"
        disabled={isBusy}
        style={{ display: 'none' }}
        onChange={(e) => {
          handleFileList(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        disabled={isBusy}
        {...FOLDER_INPUT_PROPS}
        style={{ display: 'none' }}
        onChange={(e) => {
          handleFileList(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={filesInputRef}
        type="file"
        multiple
        accept=".dwg,.dxf,.zip"
        disabled={isBusy}
        style={{ display: 'none' }}
        onChange={(e) => {
          handleFileList(e.target.files);
          e.target.value = '';
        }}
      />
    </div>
  );
};

interface DwgUploadAndTriagePageProps {
  project: DwgProjectWorkspace;
  cacheVersion: string;
  hasLockedMapping?: boolean;
  hasResults?: boolean;
  uploadingSlot: DwgSlot | null;
  uploadPercent: number | null;
  isScanningGSheets: boolean;
  isUpdatingPage?: boolean;
  isAnyActionRunning: boolean;
  actionError: string | null;
  slotErrors: Record<DwgSlot, string | null>;
  onUploadSlotFiles: (slot: DwgSlot, files: File[], relativePaths?: string[]) => void;
  onPreviewPage: (slotKey: DwgSlotKey, pageNumber: number) => void;
  onToggleSheetSkip: (slot: DwgSlot, pageNumber: number, skip: boolean) => void;
  onCheckGSheets: () => void;
  onNavigateStep: (step: DwgProjectStep) => void;
  onBackToWorkspaces: () => void;
  onSwitchMode: () => void;
}

export const DwgUploadAndTriagePage: React.FC<DwgUploadAndTriagePageProps> = ({
  project,
  cacheVersion,
  hasLockedMapping = false,
  hasResults = false,
  uploadingSlot,
  uploadPercent,
  isScanningGSheets,
  isUpdatingPage = false,
  isAnyActionRunning,
  actionError,
  slotErrors,
  onUploadSlotFiles,
  onPreviewPage,
  onToggleSheetSkip,
  onCheckGSheets,
  onNavigateStep,
  onBackToWorkspaces,
  onSwitchMode,
}) => {
  const slActive = countActiveSheets(project.files.slDwg?.sheets ?? []);
  const approvedActive = countActiveSheets(project.files.approvedDwg?.sheets ?? []);
  const canScan = slActive >= 1 && approvedActive >= 1;
  const controlsBusy =
    isAnyActionRunning || isUpdatingPage || isScanningGSheets || uploadingSlot !== null;

  const showLiveProgress = isScanningGSheets || uploadingSlot !== null;
  const expectedOps: GadProgressOperation[] = uploadingSlot
    ? ['UPLOAD_INSPECT']
    : ['GSHEET_SCAN'];
  const { progress, elapsedSeconds } = useDwgLiveProgress(
    project.projectId,
    showLiveProgress,
    expectedOps
  );

  const declared = project.declaredRoster;

  return (
    <DwgWizardLayout
      project={project}
      activeStep="upload"
      hasLockedMapping={hasLockedMapping}
      hasResults={hasResults}
      actionError={actionError}
      isBusy={controlsBusy}
      onNavigateStep={onNavigateStep}
      onBackToWorkspaces={onBackToWorkspaces}
      onSwitchMode={onSwitchMode}
    >
      <div style={localStyles.rosterStrip}>
        <div>
          <span style={localStyles.rosterLabel}>
            {declared
              ? `Declared Elevators (${declared.expectedCount}): `
              : 'Declared Elevators: '}
          </span>
          <span style={localStyles.rosterValues}>
            {declared ? declared.declaredNames.join(', ') : 'Not entered (legacy workspace)'}
          </span>
        </div>
        <button
          type="button"
          style={{
            ...localStyles.editSetupBtn,
            opacity: controlsBusy ? 0.55 : 1,
            cursor: controlsBusy ? 'not-allowed' : 'pointer',
          }}
          disabled={controlsBusy}
          onClick={() => onNavigateStep('setup')}
        >
          Edit Setup
        </button>
      </div>

      {showLiveProgress && (
        <div style={{ marginBottom: '18px' }}>
          <GadLiveProgressPanel
            compact
            title={
              isScanningGSheets
                ? 'Scanning G-Sheets & Verifying Roster...'
                : 'Uploading & Inspecting CAD Bundle...'
            }
            progress={progress}
            elapsedSeconds={elapsedSeconds}
            fallbackPercent={
              uploadingSlot ? Math.min(uploadPercent ?? 5, 99) : 8
            }
            fallbackMessage={
              uploadingSlot
                ? 'Transferring CAD bundle, converting DWG to DXF if needed, and rendering sheet previews...'
                : 'Starting local CPU CAD G-Sheet scanner...'
            }
          />
        </div>
      )}

      <div style={styles.uploadSlotsGrid}>
        <DwgUploadBay
          projectId={project.projectId}
          cacheVersion={cacheVersion}
          slot="slDwg"
          slotKey="sl"
          stepTag="DOCUMENT 01 • SUPPLY-LINE BASELINE"
          title="Supply-Line CAD"
          description="ZIP archive, folder, or multiple AutoCAD .dwg / .dxf sheets from the KONE Supply-Line drawing package."
          metadata={project.files.slDwg}
          isUploading={uploadingSlot === 'slDwg'}
          uploadPercent={uploadingSlot === 'slDwg' ? uploadPercent : null}
          isBusy={controlsBusy}
          errorText={slotErrors.slDwg}
          onFilesSelected={onUploadSlotFiles}
          onPreviewPage={onPreviewPage}
          onToggleSheetSkip={onToggleSheetSkip}
        />

        <DwgUploadBay
          projectId={project.projectId}
          cacheVersion={cacheVersion}
          slot="approvedDwg"
          slotKey="approved"
          stepTag="DOCUMENT 02 • CUSTOMER-APPROVED"
          title="Customer-Approved CAD"
          description="ZIP archive, folder, or multiple AutoCAD .dwg / .dxf sheets with customer-approved markups and red-pen revisions."
          metadata={project.files.approvedDwg}
          isUploading={uploadingSlot === 'approvedDwg'}
          uploadPercent={uploadingSlot === 'approvedDwg' ? uploadPercent : null}
          isBusy={controlsBusy}
          errorText={slotErrors.approvedDwg}
          onFilesSelected={onUploadSlotFiles}
          onPreviewPage={onPreviewPage}
          onToggleSheetSkip={onToggleSheetSkip}
        />
      </div>

      <div style={localStyles.footerBar}>
        <div style={localStyles.footerText}>
          <div>
            {canScan
              ? 'Next step: scan G-Sheets in both CAD bundles to verify your declared elevator list before sheet discovery and mapping.'
              : 'Upload Supply-Line CAD and Customer-Approved CAD bundles with at least 1 active sheet in each slot to scan G-Sheets.'}
          </div>
          <div style={localStyles.footerCounts}>
            Supply-Line CAD: {slActive} active sheet{slActive === 1 ? '' : 's'} •
            Customer-Approved CAD: {approvedActive} active sheet
            {approvedActive === 1 ? '' : 's'}
          </div>
        </div>
        <button
          type="button"
          disabled={!canScan || controlsBusy}
          onClick={onCheckGSheets}
          style={{
            ...localStyles.primaryCta,
            opacity: !canScan || controlsBusy ? 0.55 : 1,
            cursor: !canScan || controlsBusy ? 'not-allowed' : 'pointer',
          }}
        >
          {isScanningGSheets ? 'Scanning G-Sheets...' : 'Scan G-Sheets & Verify Roster →'}
        </button>
      </div>
    </DwgWizardLayout>
  );
};

const localStyles: Record<string, React.CSSProperties> = {
  uploadMethodsRow: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '8px',
  },
  methodBtn: {
    backgroundColor: '#F8FAFC',
    border: '1px solid #CBD5E1',
    color: '#334155',
    fontSize: '12px',
    fontWeight: 600,
    padding: '7px 12px',
    borderRadius: '7px',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  },
  methodsHint: {
    fontSize: '11.5px',
    color: '#64748B',
    lineHeight: '1.4',
    marginTop: '-4px',
  },
  noActiveText: {
    fontWeight: 600,
    color: '#DC2626',
  },
  noSheetsText: {
    fontSize: '12.5px',
    color: '#B45309',
    backgroundColor: '#FFFBEB',
    border: '1px solid #FDE68A',
    borderRadius: '8px',
    padding: '10px 12px',
  },
  ignoredPill: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '8px',
    backgroundColor: '#FFFBEB',
    border: '1px solid #FDE68A',
    color: '#92400E',
    fontSize: '11.5px',
    fontWeight: 600,
    padding: '5px 11px',
    borderRadius: '999px',
    cursor: 'pointer',
  },
  ignoredList: {
    margin: '8px 0 0 0',
    padding: '8px 12px',
    listStyle: 'none',
    backgroundColor: '#FFFBEB',
    border: '1px solid #FDE68A',
    borderRadius: '8px',
    maxHeight: '180px',
    overflowY: 'auto',
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
  },
  ignoredItem: {
    display: 'flex',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    gap: '4px 10px',
    fontSize: '11.5px',
    paddingBottom: '5px',
  },
  ignoredName: {
    fontWeight: 600,
    color: '#78350F',
    wordBreak: 'break-all',
  },
  ignoredReason: {
    color: '#92400E',
  },
  sheetFilename: {
    fontSize: '11px',
    fontWeight: 600,
    color: '#0F172A',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  formatPill: {
    fontSize: '10px',
    fontWeight: 700,
    color: '#0055D4',
    backgroundColor: '#EFF6FF',
    border: '1px solid #DBEAFE',
    padding: '1px 6px',
    borderRadius: '4px',
  },
  versionPill: {
    fontSize: '10px',
    fontWeight: 700,
    color: '#475569',
    backgroundColor: '#F1F5F9',
    border: '1px solid #CBD5E1',
    padding: '1px 6px',
    borderRadius: '4px',
  },
  healthBadge: {
    fontSize: '10px',
    fontWeight: 700,
    border: '1px solid',
    padding: '1px 6px',
    borderRadius: '4px',
    cursor: 'help',
  },
  duplicateBadge: {
    fontSize: '10px',
    fontWeight: 700,
    color: '#B45309',
    backgroundColor: '#FFFBEB',
    border: '1px solid #FDE68A',
    padding: '1px 6px',
    borderRadius: '4px',
    cursor: 'help',
  },
  duplicateNote: {
    fontSize: '10.5px',
    color: '#B45309',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  warningText: {
    fontSize: '10.5px',
    lineHeight: '1.3',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  skippedTag: {
    fontSize: '10px',
    fontWeight: 700,
    color: '#B45309',
    backgroundColor: '#FFFBEB',
    border: '1px solid #FDE68A',
    padding: '1px 5px',
    borderRadius: '4px',
  },
  sheetActionRow: {
    display: 'flex',
    gap: '4px',
    marginTop: '2px',
  },
  previewPlaceholder: {
    width: '100%',
    aspectRatio: '4 / 3',
    borderRadius: '6px',
    border: '1px dashed #CBD5E1',
    backgroundColor: '#F1F5F9',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '10px',
    textAlign: 'center',
    boxSizing: 'border-box',
  },
  previewPlaceholderText: {
    fontSize: '11px',
    fontWeight: 600,
    color: '#64748B',
    lineHeight: '1.35',
  },
  excludedFailedPill: {
    width: '100%',
    textAlign: 'center',
    fontSize: '11px',
    fontWeight: 600,
    padding: '4px 8px',
    borderRadius: '5px',
    border: '1px solid #E2E8F0',
    backgroundColor: '#F1F5F9',
    color: '#64748B',
    boxSizing: 'border-box',
  },
  includeBtn: {
    width: '100%',
    fontSize: '11px',
    fontWeight: 700,
    padding: '4px 8px',
    borderRadius: '5px',
    border: '1px solid #BFDBFE',
    backgroundColor: '#EFF6FF',
    color: '#0055D4',
    cursor: 'pointer',
  },
  rosterStrip: {
    display: 'flex',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '10px',
    backgroundColor: '#FFFFFF',
    border: '1px solid #DBEAFE',
    borderRadius: '10px',
    padding: '10px 16px',
    marginBottom: '18px',
    fontSize: '13px',
  },
  rosterLabel: {
    fontWeight: 700,
    color: '#1E3A8A',
  },
  rosterValues: {
    color: '#0F172A',
    fontWeight: 600,
  },
  editSetupBtn: {
    backgroundColor: '#EFF6FF',
    border: '1px solid #BFDBFE',
    color: '#0055D4',
    fontSize: '12px',
    fontWeight: 600,
    padding: '5px 12px',
    borderRadius: '6px',
    cursor: 'pointer',
  },
  footerBar: {
    marginTop: '22px',
    backgroundColor: '#FFFFFF',
    border: '1px solid #E2E8F0',
    borderRadius: '12px',
    padding: '16px 20px',
    display: 'flex',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '14px',
  },
  footerText: {
    fontSize: '13px',
    color: '#475569',
    flex: 1,
    minWidth: '220px',
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
  },
  footerCounts: {
    fontSize: '12px',
    fontWeight: 600,
    color: '#0F172A',
  },
  primaryCta: {
    backgroundColor: '#0055D4',
    border: 'none',
    color: '#FFFFFF',
    fontSize: '13.5px',
    fontWeight: 700,
    padding: '10px 20px',
    borderRadius: '8px',
    whiteSpace: 'nowrap',
  },
};
