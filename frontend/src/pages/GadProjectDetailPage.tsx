import React, { useEffect, useRef, useState } from 'react';
import { AppHeader } from '../components/AppHeader.js';
import { GadExtractionSummaryPanel } from '../components/GadExtractionSummaryPanel.js';
import { GadMappingWorkbench } from '../components/GadMappingWorkbench.js';
import { GadMs2DashboardPanel } from '../components/GadMs2DashboardPanel.js';
import { GadRedlineGalleryPanel } from '../components/GadRedlineGalleryPanel.js';
import {
  discoverGadSheets,
  extractGadProjectSpecs,
  GadDocumentSlotMetadata,
  GadElevatorMappingEntry,
  GadEngineerSignOff,
  GadPageDiscovery,
  GadPageEncodingKind,
  GadPageTriageState,
  GadPdfSlot,
  GadPdfSlotKey,
  GadProjectExtractionData,
  GadProjectMapping,
  GadProjectComparisonResult,
  GadProjectRedlineData,
  GadProjectWorkspace,
  GadSheetCategory,
  GadSheetPairMapping,
  getGadMapping,
  getGadProject,
  getGadProjectExtraction,
  getGadProjectRedlines,
  getGadProjectResults,
  getGadThumbnailUrl,
  huntGadProjectRedlines,
  proposeGadMapping,
  signOffGadFinding,
  runGadPageTriage,
  runGadProjectComparison,
  saveGadMapping,
  updateGadPageTriageOverride,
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
  { id: 3, title: '3. Discover & Map Elevators', desc: 'Sheet types, lifts & Similar To rules' },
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

const SHEET_CATEGORY_LABELS: Record<GadSheetCategory, string> = {
  G_SHEET: 'G-Sheet',
  I_SHEET: 'I-Sheet',
  LAYOUT_A_SHEET: 'A-Layout',
  LAYOUT_B_SHEET: 'B-Layout',
  FLOOR_CHART: 'Floor Chart',
  UNKNOWN_NEEDS_REVIEW: 'Check Sheet',
};

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

interface UploadBayProps {
  projectId: string;
  cacheVersion: string;
  slot: GadPdfSlot;
  slotKey: GadPdfSlotKey;
  stepTag: string;
  title: string;
  description: string;
  metadata: GadDocumentSlotMetadata | null;
  isUploading: boolean;
  isUpdatingPage: boolean;
  errorText: string | null;
  onSelectFile: (slot: GadPdfSlot, file: File) => void;
  onPreviewPage: (
    slotKey: GadPdfSlotKey,
    pageNumber: number,
    variant: 'raw' | 'normalized'
  ) => void;
  onToggleSkip: (slot: GadPdfSlot, pageNumber: number, skip: boolean) => void;
  onRotatePage: (slot: GadPdfSlot, pageNumber: number, nextDeg: 0 | 90 | 180 | 270) => void;
}

const CompiledPdfUploadBay: React.FC<UploadBayProps> = ({
  projectId,
  cacheVersion,
  slot,
  slotKey,
  stepTag,
  title,
  description,
  metadata,
  isUploading,
  isUpdatingPage,
  errorText,
  onSelectFile,
  onPreviewPage,
  onToggleSkip,
  onRotatePage,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  const handleFiles = (fileList: FileList | null) => {
    const file = fileList?.[0];
    if (!file) return;
    onSelectFile(slot, file);
  };

  const triageMap = new Map<number, GadPageTriageState>();
  if (metadata?.triage) {
    for (const item of metadata.triage) {
      triageMap.set(item.pageNumber, item);
    }
  }

  const discoveryMap = new Map<number, GadPageDiscovery>();
  if (metadata?.discovery) {
    for (const item of metadata.discovery) {
      discoveryMap.set(item.pageNumber, item);
    }
  }

  const hasTriage = Boolean(metadata?.triage && metadata.triage.length > 0);
  const visiblePages = (metadata?.pages || []).filter((page) => {
    if (!hasTriage) return true;
    const t = triageMap.get(page.pageNumber);
    return !t?.effectiveSkipped;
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
                        onClick={() => onPreviewPage(slotKey, page.pageNumber, thumbVariant)}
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
                            <span style={styles.liftTag} title={disc.elevatorIds.join(', ')}>
                              {disc.elevatorIds.slice(0, 2).join(', ')}
                              {disc.elevatorIds.length > 2
                                ? ` +${disc.elevatorIds.length - 2}`
                                : ''}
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
                            disabled={isUpdatingPage}
                            title="Rotate 90° clockwise"
                            style={styles.miniBtn}
                            onClick={() => onRotatePage(slot, page.pageNumber, nextRotation)}
                          >
                            ↻ 90°
                          </button>
                          <button
                            type="button"
                            disabled={isUpdatingPage}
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
  const [isTriaging, setIsTriaging] = useState(false);
  const [isDiscovering, setIsDiscovering] = useState(false);
  const [isUpdatingPage, setIsUpdatingPage] = useState(false);
  const [mapping, setMapping] = useState<GadProjectMapping | null>(null);
  const [isProposingMapping, setIsProposingMapping] = useState(false);
  const [isSavingMapping, setIsSavingMapping] = useState(false);
  const [extraction, setExtraction] = useState<GadProjectExtractionData | null>(null);
  const [isExtractingSpecs, setIsExtractingSpecs] = useState(false);
  const [redlines, setRedlines] = useState<GadProjectRedlineData | null>(null);
  const [isHuntingRedlines, setIsHuntingRedlines] = useState(false);
  const [results, setResults] = useState<GadProjectComparisonResult | null>(null);
  const [isComparing, setIsComparing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [showSkippedTray, setShowSkippedTray] = useState(true);

  const [slotErrors, setSlotErrors] = useState<Record<GadPdfSlot, string | null>>({
    slPdf: null,
    approvedPdf: null,
  });

  const [previewModal, setPreviewModal] = useState<{
    slotKey: GadPdfSlotKey;
    pageNumber: number;
    variant: 'raw' | 'normalized';
  } | null>(null);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setIsLoading(true);
      setPageError(null);
      try {
        const fetched = await getGadProject(projectId);
        let fetchedMapping: GadProjectMapping | null = null;
        let fetchedExtraction: GadProjectExtractionData | null = null;
        let fetchedRedlines: GadProjectRedlineData | null = null;
        let fetchedResults: GadProjectComparisonResult | null = null;
        if (fetched.discoverySummary) {
          fetchedMapping = await getGadMapping(projectId);
        }
        if (fetched.extractionSummary) {
          fetchedExtraction = await getGadProjectExtraction(projectId);
        }
        if (fetched.redlineSummary) {
          fetchedRedlines = await getGadProjectRedlines(projectId);
        }
        if (fetched.stage === 'COMPARED') {
          fetchedResults = await getGadProjectResults(projectId);
        }
        if (active) {
          setProject(fetched);
          setMapping(fetchedMapping);
          setExtraction(fetchedExtraction);
          setRedlines(fetchedRedlines);
          setResults(fetchedResults);
        }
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
    setActionError(null);

    try {
      const updated = await uploadGadProjectFiles(
        projectId,
        slot === 'slPdf' ? { slPdf: file } : { approvedPdf: file }
      );
      setProject(updated);
      setMapping(null);
      setExtraction(null);
      setRedlines(null);
      setResults(null);
    } catch (err) {
      setSlotErrors((prev) => ({
        ...prev,
        [slot]: err instanceof Error ? err.message : 'Failed to upload PDF file.',
      }));
    } finally {
      setUploadingSlot(null);
    }
  };

  const handleRunTriage = async () => {
    setIsTriaging(true);
    setActionError(null);
    try {
      const updated = await runGadPageTriage(projectId);
      setProject(updated);
      setMapping(null);
      setExtraction(null);
      setRedlines(null);
      setResults(null);
      setShowSkippedTray(true);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Page cleanup and triage failed.');
    } finally {
      setIsTriaging(false);
    }
  };

  const handleRunDiscovery = async () => {
    setIsDiscovering(true);
    setActionError(null);
    try {
      const updated = await discoverGadSheets(projectId);
      setProject(updated);
      setMapping(null);
      setExtraction(null);
      setRedlines(null);
      setResults(null);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Sheet classification and elevator discovery failed.'
      );
    } finally {
      setIsDiscovering(false);
    }
  };

  const handleProposeMapping = async () => {
    setIsProposingMapping(true);
    setActionError(null);
    try {
      const res = await proposeGadMapping(projectId);
      setProject(res.project);
      setMapping(res.mapping);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Failed to generate elevator and sheet mapping.'
      );
    } finally {
      setIsProposingMapping(false);
    }
  };

  const handleSaveMapping = async (
    elevators: GadElevatorMappingEntry[],
    sheetPairs: GadSheetPairMapping[],
    lock: boolean
  ) => {
    setIsSavingMapping(true);
    setActionError(null);
    try {
      const res = await saveGadMapping(projectId, { elevators, sheetPairs, lock });
      setProject(res.project);
      setMapping(res.mapping);
      if (!res.project.extractionSummary) {
        setExtraction(null);
      }
      if (!res.project.redlineSummary) {
        setRedlines(null);
      }
      if (res.project.stage !== 'COMPARED') {
        setResults(null);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to save mapping edits.');
    } finally {
      setIsSavingMapping(false);
    }
  };

  const handleRunSpecExtraction = async () => {
    setIsExtractingSpecs(true);
    setActionError(null);
    try {
      const res = await extractGadProjectSpecs(projectId);
      setProject(res.project);
      setExtraction(res.extraction);
      setRedlines(null);
      setResults(null);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Structured spec and floor-chart extraction failed.'
      );
    } finally {
      setIsExtractingSpecs(false);
    }
  };

  const handleRunRedlineHunt = async () => {
    setIsHuntingRedlines(true);
    setActionError(null);
    try {
      const res = await huntGadProjectRedlines(projectId);
      setProject(res.project);
      setRedlines(res.redlines);
      setResults(null);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Scanned red-pen markup hunting failed.'
      );
    } finally {
      setIsHuntingRedlines(false);
    }
  };

  const handleRunComparison = async () => {
    setIsComparing(true);
    setActionError(null);
    try {
      const res = await runGadProjectComparison(projectId);
      setProject(res.project);
      setResults(res.results);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Fleet diff and MS2 gate evaluation failed.'
      );
    } finally {
      setIsComparing(false);
    }
  };

  const handleSignOffFinding = async (
    findingId: string,
    decision: GadEngineerSignOff['decision'],
    comment: string
  ) => {
    setActionError(null);
    try {
      const res = await signOffGadFinding(projectId, findingId, { decision, comment });
      setProject(res.project);
      setResults(res.results);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to save engineer sign-off.');
      throw err;
    }
  };

  const handleToggleSkip = async (slot: GadPdfSlot, pageNumber: number, skip: boolean) => {
    setIsUpdatingPage(true);
    setActionError(null);
    try {
      const updated = await updateGadPageTriageOverride(projectId, {
        slot,
        pageNumber,
        manualOverride: skip ? 'SKIP' : 'INCLUDE',
      });
      setProject(updated);
      if (!updated.discoverySummary) {
        setMapping(null);
        setExtraction(null);
        setRedlines(null);
        setResults(null);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not update page filter.');
    } finally {
      setIsUpdatingPage(false);
    }
  };

  const handleRotatePage = async (
    slot: GadPdfSlot,
    pageNumber: number,
    rotationDeg: 0 | 90 | 180 | 270
  ) => {
    setIsUpdatingPage(true);
    setActionError(null);
    try {
      const updated = await updateGadPageTriageOverride(projectId, {
        slot,
        pageNumber,
        rotationDeg,
      });
      setProject(updated);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not rotate page preview.');
    } finally {
      setIsUpdatingPage(false);
    }
  };

  const subtitle = project
    ? [project.towerOrScope, project.referenceNo].filter(Boolean).join(' • ') ||
      'Individual GAD Project Workspace'
    : 'Individual GAD Project Workspace';

  const bothUploaded = Boolean(project?.files.slPdf && project?.files.approvedPdf);
  const isTriaged = Boolean(project?.triageSummary);
  const isDiscovered = Boolean(project?.discoverySummary);
  const isMapped =
    project?.stage === 'MAPPED' ||
    project?.stage === 'EXTRACTED' ||
    project?.stage === 'REDLINES_HUNTED' ||
    project?.stage === 'COMPARED';
  const isExtracted = Boolean(project?.extractionSummary);
  const isRedlinesHunted = Boolean(project?.redlineSummary);
  const isCompared = project?.stage === 'COMPARED' && Boolean(results);
  const cacheVersion = project?.updatedAt || '';

  const skippedEntries: Array<{
    slot: GadPdfSlot;
    slotKey: GadPdfSlotKey;
    slotLabel: string;
    triage: GadPageTriageState;
  }> = [];

  if (project?.files.slPdf?.triage) {
    for (const t of project.files.slPdf.triage) {
      if (t.effectiveSkipped) {
        skippedEntries.push({
          slot: 'slPdf',
          slotKey: 'sl',
          slotLabel: 'Supply-Line PDF',
          triage: t,
        });
      }
    }
  }
  if (project?.files.approvedPdf?.triage) {
    for (const t of project.files.approvedPdf.triage) {
      if (t.effectiveSkipped) {
        skippedEntries.push({
          slot: 'approvedPdf',
          slotKey: 'approved',
          slotLabel: 'Customer-Approved PDF',
          triage: t,
        });
      }
    }
  }

  const allSimilarRules: Array<{ slotLabel: string; pageNumber: number; rawText: string }> = [];
  if (project?.files.slPdf?.discovery) {
    for (const d of project.files.slPdf.discovery) {
      for (const r of d.similarToRules) {
        allSimilarRules.push({
          slotLabel: 'Supply-Line',
          pageNumber: d.pageNumber,
          rawText: r.rawText,
        });
      }
    }
  }
  if (project?.files.approvedPdf?.discovery) {
    for (const d of project.files.approvedPdf.discovery) {
      for (const r of d.similarToRules) {
        allSimilarRules.push({
          slotLabel: 'Customer-Approved',
          pageNumber: d.pageNumber,
          rawText: r.rawText,
        });
      }
    }
  }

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
                  const isStep1Done = bothUploaded;
                  const isStep2Done = isTriaged;
                  const isStep3Done = isMapped;
                  const isCompleted =
                    (idx === 0 && isStep1Done) ||
                    (idx === 1 && isStep2Done) ||
                    (idx === 2 && isStep3Done);
                  const isActive =
                    (idx === 0 && !isStep1Done) ||
                    (idx === 1 && isStep1Done && !isStep2Done) ||
                    (idx === 2 && isStep2Done && !isStep3Done) ||
                    (idx === 3 && isStep3Done);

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

              {actionError && <div style={styles.actionErrorBanner}>{actionError}</div>}

              {project.triageSummary && (
                <div style={styles.triageBanner}>
                  <div style={styles.triageStatsRow}>
                    <div style={styles.triageStatPill}>
                      <span style={styles.triageStatNum}>
                        {project.triageSummary.activeDrawingPages}
                      </span>
                      <span style={styles.triageStatLabel}>Active Drawing Sheets</span>
                    </div>
                    <div style={styles.triageStatPill}>
                      <span style={{ ...styles.triageStatNum, color: '#D97706' }}>
                        {project.triageSummary.skippedAdminPages}
                      </span>
                      <span style={styles.triageStatLabel}>Skipped Admin Pages</span>
                    </div>
                    <div style={styles.triageStatPill}>
                      <span style={{ ...styles.triageStatNum, color: '#0055D4' }}>
                        {project.triageSummary.rotatedPagesAdjusted}
                      </span>
                      <span style={styles.triageStatLabel}>Orientation / Skew Fixed</span>
                    </div>
                  </div>

                  <div style={styles.triageBannerActions}>
                    <button
                      type="button"
                      style={styles.trayToggleBtn}
                      onClick={() => setShowSkippedTray((prev) => !prev)}
                    >
                      {showSkippedTray
                        ? `Hide Skipped Admin Pages (${skippedEntries.length})`
                        : `Show Skipped Admin Pages (${skippedEntries.length})`}
                    </button>
                    <button
                      type="button"
                      disabled={isTriaging || isDiscovering}
                      style={styles.reRunBtn}
                      onClick={() => void handleRunTriage()}
                    >
                      {isTriaging ? 'Cleaning...' : 'Re-run Cleanup'}
                    </button>
                  </div>
                </div>
              )}

              {project.discoverySummary && (
                <section style={styles.discoveryBanner}>
                  <div style={styles.discoveryHeaderRow}>
                    <div>
                      <h3 style={styles.discoveryTitle}>
                        Discovered Elevators & Sheet Structure
                      </h3>
                      <p style={styles.discoverySubtitle}>
                        {project.discoverySummary.mergedElevators.length} elevators discovered across{' '}
                        {project.files.slPdf?.discovery?.length ?? 0} SL sheets and{' '}
                        {project.files.approvedPdf?.discovery?.length ?? 0} Customer-Approved sheets
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={isDiscovering}
                      style={styles.reRunBtn}
                      onClick={() => void handleRunDiscovery()}
                    >
                      {isDiscovering ? 'Scanning...' : 'Re-scan Sheets'}
                    </button>
                  </div>

                  <div style={styles.liftChipsRow}>
                    <span style={styles.liftChipsLabel}>Elevators:</span>
                    {project.discoverySummary.mergedElevators.length > 0 ? (
                      project.discoverySummary.mergedElevators.map((lift) => (
                        <span key={lift} style={styles.liftChip}>
                          {lift}
                        </span>
                      ))
                    ) : (
                      <span style={styles.emptyNoticeText}>
                        No equipment IDs read automatically — assign manually in Mapping Gate (GAD-F6)
                      </span>
                    )}
                  </div>

                  {allSimilarRules.length > 0 && (
                    <div style={styles.similarRulesBox}>
                      <div style={styles.similarRulesTitle}>
                        Detected Similarity / Mirror Notes ({allSimilarRules.length}):
                      </div>
                      {allSimilarRules.map((rule, i) => (
                        <div key={i} style={styles.similarRuleLine}>
                          • <strong>{rule.slotLabel} Page {rule.pageNumber}:</strong> {rule.rawText}
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              )}

              {project.discoverySummary && mapping && (
                <div id="gad-mapping-gate">
                  <GadMappingWorkbench
                    project={project}
                    mapping={mapping}
                    cacheVersion={cacheVersion}
                    isSaving={isSavingMapping}
                    isProposing={isProposingMapping}
                    onPreviewPage={(slotKey, pageNumber, variant) =>
                      setPreviewModal({ slotKey, pageNumber, variant })
                    }
                    onPropose={() => void handleProposeMapping()}
                    onSave={(elevators, sheetPairs, lock) =>
                      void handleSaveMapping(elevators, sheetPairs, lock)
                    }
                  />
                </div>
              )}

              {project.extractionSummary && extraction && (
                <GadExtractionSummaryPanel
                  extraction={extraction}
                  isExtracting={isExtractingSpecs}
                  hasRedlines={Boolean(project.redlineSummary && redlines)}
                  onReExtract={() => void handleRunSpecExtraction()}
                />
              )}

              {isCompared && results && (
                <GadMs2DashboardPanel
                  project={project}
                  results={results}
                  cacheVersion={cacheVersion}
                  isRunningCompare={isComparing}
                  onReRunCompare={() => void handleRunComparison()}
                  onSignOff={handleSignOffFinding}
                />
              )}

              {project.redlineSummary && redlines && (
                <GadRedlineGalleryPanel
                  projectId={project.projectId}
                  cacheVersion={cacheVersion}
                  redlines={redlines}
                  isHunting={isHuntingRedlines}
                  onReHunt={() => void handleRunRedlineHunt()}
                />
              )}

              <div style={styles.uploadSlotsGrid}>
                <CompiledPdfUploadBay
                  projectId={project.projectId}
                  cacheVersion={cacheVersion}
                  slot="slPdf"
                  slotKey="sl"
                  stepTag="DOCUMENT 01 • VARI-PDM BASELINE"
                  title="Supply-Line Compiled GAD PDF"
                  description="Compiled VariPDM drawing package (G-sheets, A/B layouts, I-sheets, Floor Charts)."
                  metadata={project.files.slPdf}
                  isUploading={uploadingSlot === 'slPdf'}
                  isUpdatingPage={isUpdatingPage || isDiscovering}
                  errorText={slotErrors.slPdf}
                  onSelectFile={handleUploadSlotFile}
                  onPreviewPage={(slotKey, pageNumber, variant) =>
                    setPreviewModal({ slotKey, pageNumber, variant })
                  }
                  onToggleSkip={handleToggleSkip}
                  onRotatePage={handleRotatePage}
                />

                <CompiledPdfUploadBay
                  projectId={project.projectId}
                  cacheVersion={cacheVersion}
                  slot="approvedPdf"
                  slotKey="approved"
                  stepTag="DOCUMENT 02 • CUSTOMER RETURN"
                  title="Customer-Approved Compiled PDF"
                  description="Scanned or Adobe-annotated customer package containing written markups and requested changes."
                  metadata={project.files.approvedPdf}
                  isUploading={uploadingSlot === 'approvedPdf'}
                  isUpdatingPage={isUpdatingPage || isDiscovering}
                  errorText={slotErrors.approvedPdf}
                  onSelectFile={handleUploadSlotFile}
                  onPreviewPage={(slotKey, pageNumber, variant) =>
                    setPreviewModal({ slotKey, pageNumber, variant })
                  }
                  onToggleSkip={handleToggleSkip}
                  onRotatePage={handleRotatePage}
                />
              </div>

              {project.triageSummary && showSkippedTray && (
                <section style={styles.skippedDrawer}>
                  <div style={styles.skippedHeader}>
                    <div>
                      <h3 style={styles.skippedTitle}>
                        Skipped Non-Drawing & Admin Pages ({skippedEntries.length})
                      </h3>
                      <p style={styles.skippedDesc}>
                        Excluded cover letters, Shop Drawing Submittal (SDS) forms, and emails. You can restore any page if it actually contains drawing details.
                      </p>
                    </div>
                  </div>

                  {skippedEntries.length === 0 ? (
                    <div style={styles.noSkippedText}>
                      No non-drawing pages skipped — every page is included as an active drawing sheet.
                    </div>
                  ) : (
                    <div style={styles.skippedGrid}>
                      {skippedEntries.map(({ slot, slotKey, slotLabel, triage }) => (
                        <div
                          key={`${slot}-${triage.pageNumber}`}
                          style={styles.skippedItemCard}
                        >
                          <button
                            type="button"
                            style={styles.skippedThumbBtn}
                            onClick={() =>
                              setPreviewModal({
                                slotKey,
                                pageNumber: triage.pageNumber,
                                variant: 'normalized',
                              })
                            }
                          >
                            <img
                              src={getGadThumbnailUrl(
                                project.projectId,
                                slotKey,
                                triage.pageNumber,
                                cacheVersion,
                                'normalized'
                              )}
                              alt={`${slotLabel} Skipped Page ${triage.pageNumber}`}
                              style={styles.skippedThumbImg}
                            />
                          </button>

                          <div style={styles.skippedMeta}>
                            <div style={styles.skippedItemTitle}>
                              {slotLabel} • Page {triage.pageNumber}
                            </div>
                            <div style={styles.skippedReason}>
                              {triage.reasons[triage.reasons.length - 1] ||
                                'Classified as administrative page'}
                            </div>
                            <button
                              type="button"
                              disabled={isUpdatingPage}
                              style={styles.restoreBtn}
                              onClick={() =>
                                void handleToggleSkip(slot, triage.pageNumber, false)
                              }
                            >
                              Include as Drawing
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              )}

              <div style={styles.bottomBar}>
                <div style={styles.bottomStatus}>
                  {isCompared ? (
                    <span style={styles.statusReadyText}>
                      <span style={styles.dotGreen} />
                      MS2 Gate Verdict: <strong>{results?.ms2Verdict}</strong> (
                      {results?.findingCounts.supplyLineImpact ?? 0} SL Impact,{' '}
                      {results?.findingCounts.requiresReview ?? 0} Review Required,{' '}
                      {results?.findingCounts.localConstructionOnly ?? 0} Local Only)
                    </span>
                  ) : isRedlinesHunted ? (
                    <span style={styles.statusReadyText}>
                      <span style={styles.dotGreen} />
                      Redlines Hunted ({project.redlineSummary?.totalCandidates ?? 0} crops,{' '}
                      {project.redlineSummary?.noiseFilteredCount ?? 0} stamps/grid masked) — Ready
                      for MS2 Gate &amp; Fleet Diff
                    </span>
                  ) : isExtracted ? (
                    <span style={styles.statusReadyText}>
                      <span style={styles.dotGreen} />
                      Specs Extracted ({project.extractionSummary?.specParamCount ?? 0} spec rows,{' '}
                      {project.extractionSummary?.dimensionCalloutCount ?? 0} dimensions,{' '}
                      {project.extractionSummary?.floorChartCount ?? 0} floor charts,{' '}
                      {project.extractionSummary?.digitalAnnotationCount ?? 0} digital markups) —
                      Ready for scanned redline hunt
                    </span>
                  ) : isMapped ? (
                    <span style={styles.statusReadyText}>
                      <span style={styles.dotGreen} />
                      Mapping Locked ({project.mappingSummary?.pairedCount ?? 0} paired sheets,{' '}
                      {project.mappingSummary?.matchedElevators ?? 0}/
                      {project.mappingSummary?.totalElevators ?? 0} elevators matched) — Ready to
                      extract CAD specs &amp; floor charts
                    </span>
                  ) : isDiscovered && mapping ? (
                    <span style={styles.statusPendingText}>
                      <span style={styles.dotAmber} />
                      Mapping proposed ({project.mappingSummary?.pairedCount ?? 0} pairs,{' '}
                      {project.mappingSummary?.unmatchedSlCount ?? 0} unmatched SL) — Review &amp;
                      confirm &quot;Confirm &amp; Lock Mapping&quot; above
                    </span>
                  ) : isDiscovered ? (
                    <span style={styles.statusReadyText}>
                      <span style={styles.dotGreen} />
                      Discovered {project.discoverySummary?.mergedElevators.length} elevators &amp;{' '}
                      {(project.files.slPdf?.discovery?.length ?? 0) +
                        (project.files.approvedPdf?.discovery?.length ?? 0)}{' '}
                      sheets — Ready to propose &amp; lock Elevator Mapping
                    </span>
                  ) : isTriaged ? (
                    <span style={styles.statusReadyText}>
                      <span style={styles.dotGreen} />
                      {project.triageSummary?.activeDrawingPages} active drawing sheets cleaned — Ready to discover sheet types & elevators
                    </span>
                  ) : bothUploaded ? (
                    <span style={styles.statusReadyText}>
                      <span style={styles.dotGreen} />
                      Both PDFs uploaded ({project.files.slPdf?.pageCount} SL pages,{' '}
                      {project.files.approvedPdf?.pageCount} Approved pages) — Ready for page cleanup
                    </span>
                  ) : (
                    <span style={styles.statusPendingText}>
                      <span style={styles.dotAmber} />
                      Upload both compiled PDFs to proceed to page cleanup and elevator mapping
                    </span>
                  )}
                </div>

                {!isTriaged ? (
                  <button
                    type="button"
                    disabled={!bothUploaded || isTriaging}
                    onClick={() => void handleRunTriage()}
                    style={{
                      ...styles.nextStageBtn,
                      backgroundColor: bothUploaded ? '#0055D4' : '#E2E8F0',
                      color: bothUploaded ? '#FFFFFF' : '#94A3B8',
                      cursor: bothUploaded && !isTriaging ? 'pointer' : 'not-allowed',
                    }}
                  >
                    {isTriaging
                      ? 'Cleaning Scans & Filtering Admin Pages...'
                      : bothUploaded
                        ? 'Clean Scans & Filter Admin Pages →'
                        : 'Upload Both PDFs to Continue'}
                  </button>
                ) : !isDiscovered ? (
                  <button
                    type="button"
                    disabled={isDiscovering}
                    onClick={() => void handleRunDiscovery()}
                    style={{
                      ...styles.nextStageBtn,
                      backgroundColor: '#0055D4',
                      color: '#FFFFFF',
                      cursor: isDiscovering ? 'wait' : 'pointer',
                    }}
                  >
                    {isDiscovering
                      ? 'Reading Title Blocks & Elevators...'
                      : 'Discover Sheets & Elevators →'}
                  </button>
                ) : !mapping ? (
                  <button
                    type="button"
                    disabled={isProposingMapping}
                    onClick={() => void handleProposeMapping()}
                    style={{
                      ...styles.nextStageBtn,
                      backgroundColor: '#0055D4',
                      color: '#FFFFFF',
                      cursor: isProposingMapping ? 'wait' : 'pointer',
                    }}
                  >
                    {isProposingMapping
                      ? 'Building Elevator & Sheet Proposal...'
                      : 'Propose & Open Mapping Gate →'}
                  </button>
                ) : !isMapped ? (
                  <button
                    type="button"
                    onClick={() => {
                      document
                        .getElementById('gad-mapping-gate')
                        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                    }}
                    style={{
                      ...styles.nextStageBtn,
                      backgroundColor: '#0055D4',
                      color: '#FFFFFF',
                      cursor: 'pointer',
                    }}
                  >
                    Review &amp; Lock in Mapping Gate ↑
                  </button>
                ) : !isExtracted ? (
                  <button
                    type="button"
                    disabled={isExtractingSpecs}
                    onClick={() => void handleRunSpecExtraction()}
                    style={{
                      ...styles.nextStageBtn,
                      backgroundColor: '#0055D4',
                      color: '#FFFFFF',
                      cursor: isExtractingSpecs ? 'wait' : 'pointer',
                    }}
                  >
                    {isExtractingSpecs
                      ? 'Extracting Specs & Floor Charts...'
                      : 'Extract Specs & Floor Charts →'}
                  </button>
                ) : !isRedlinesHunted ? (
                  <button
                    type="button"
                    disabled={isHuntingRedlines}
                    onClick={() => void handleRunRedlineHunt()}
                    style={{
                      ...styles.nextStageBtn,
                      backgroundColor: '#0055D4',
                      color: '#FFFFFF',
                      cursor: isHuntingRedlines ? 'wait' : 'pointer',
                    }}
                  >
                    {isHuntingRedlines
                      ? 'Hunting Ink & Cross-Out Markups...'
                      : 'Hunt Scanned Redlines & Cross-Outs →'}
                  </button>
                ) : !isCompared ? (
                  <button
                    type="button"
                    disabled={isComparing}
                    onClick={() => void handleRunComparison()}
                    style={{
                      ...styles.nextStageBtn,
                      backgroundColor: '#0055D4',
                      color: '#FFFFFF',
                      cursor: isComparing ? 'wait' : 'pointer',
                    }}
                  >
                    {isComparing
                      ? 'Evaluating Fleet Diff & MS2 Gate...'
                      : 'Run Fleet Diff & MS2 Gate →'}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={isComparing}
                    onClick={() => void handleRunComparison()}
                    style={{
                      ...styles.nextStageBtn,
                      backgroundColor: '#0F172A',
                      color: '#FFFFFF',
                      cursor: isComparing ? 'wait' : 'pointer',
                    }}
                  >
                    {isComparing ? 'Re-Evaluating...' : 'Re-Run MS2 Comparison'}
                  </button>
                )}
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
                {previewModal.variant === 'normalized' ? ' (Normalized View)' : ''}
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
                  cacheVersion,
                  previewModal.variant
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
    width: '100%',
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
    marginBottom: '18px',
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
  actionErrorBanner: {
    backgroundColor: '#FEF2F2',
    border: '1px solid #FECACA',
    color: '#B91C1C',
    padding: '10px 14px',
    borderRadius: '8px',
    fontSize: '13px',
    marginBottom: '16px',
  },
  triageBanner: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #DBEAFE',
    borderRadius: '12px',
    padding: '14px 18px',
    marginBottom: '14px',
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '14px',
  },
  triageStatsRow: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '18px',
    alignItems: 'center',
  },
  triageStatPill: {
    display: 'flex',
    alignItems: 'baseline',
    gap: '6px',
  },
  triageStatNum: {
    fontSize: '17px',
    fontWeight: 700,
    color: '#059669',
  },
  triageStatLabel: {
    fontSize: '12px',
    fontWeight: 600,
    color: '#475569',
  },
  triageBannerActions: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
  },
  trayToggleBtn: {
    backgroundColor: '#FFFBEB',
    border: '1px solid #FDE68A',
    color: '#B45309',
    fontSize: '12px',
    fontWeight: 600,
    padding: '6px 12px',
    borderRadius: '6px',
    cursor: 'pointer',
  },
  reRunBtn: {
    backgroundColor: '#F8FAFC',
    border: '1px solid #CBD5E1',
    color: '#334155',
    fontSize: '12px',
    fontWeight: 600,
    padding: '6px 12px',
    borderRadius: '6px',
    cursor: 'pointer',
  },
  discoveryBanner: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #A7F3D0',
    borderRadius: '12px',
    padding: '16px 20px',
    marginBottom: '18px',
  },
  discoveryHeaderRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '12px',
    marginBottom: '12px',
  },
  discoveryTitle: {
    fontSize: '15px',
    fontWeight: 700,
    color: '#0F172A',
    margin: '0 0 3px 0',
  },
  discoverySubtitle: {
    fontSize: '12px',
    color: '#475569',
    margin: 0,
  },
  liftChipsRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '8px',
  },
  liftChipsLabel: {
    fontSize: '12px',
    fontWeight: 600,
    color: '#334155',
  },
  liftChip: {
    fontSize: '12px',
    fontWeight: 700,
    color: '#065F46',
    backgroundColor: '#ECFDF5',
    border: '1px solid #A7F3D0',
    padding: '3px 10px',
    borderRadius: '12px',
  },
  emptyNoticeText: {
    fontSize: '12px',
    color: '#B45309',
  },
  similarRulesBox: {
    marginTop: '12px',
    backgroundColor: '#EFF6FF',
    border: '1px solid #DBEAFE',
    borderRadius: '8px',
    padding: '10px 14px',
  },
  similarRulesTitle: {
    fontSize: '12px',
    fontWeight: 700,
    color: '#1E40AF',
    marginBottom: '4px',
  },
  similarRuleLine: {
    fontSize: '12px',
    color: '#1E3A8A',
    lineHeight: '1.4',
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
  activePagesText: {
    fontWeight: 600,
    color: '#059669',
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
    gridTemplateColumns: 'repeat(auto-fill, minmax(134px, 1fr))',
    gap: '10px',
    maxHeight: '340px',
    overflowY: 'auto',
    padding: '2px',
  },
  thumbCard: {
    border: '1px solid #E2E8F0',
    borderRadius: '8px',
    backgroundColor: '#FFFFFF',
    padding: '6px',
    display: 'flex',
    flexDirection: 'column',
    gap: '5px',
  },
  thumbImgBtn: {
    border: 'none',
    background: 'transparent',
    padding: 0,
    cursor: 'pointer',
    width: '100%',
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
  fixedTag: {
    fontSize: '10px',
    fontWeight: 700,
    color: '#0055D4',
    backgroundColor: '#EFF6FF',
    border: '1px solid #DBEAFE',
    padding: '1px 5px',
    borderRadius: '4px',
  },
  discMetaBox: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '4px',
    alignItems: 'center',
  },
  sheetTagBlue: {
    fontSize: '10px',
    fontWeight: 700,
    color: '#0055D4',
    backgroundColor: '#EFF6FF',
    border: '1px solid #DBEAFE',
    padding: '1px 6px',
    borderRadius: '4px',
  },
  sheetTagWarn: {
    fontSize: '10px',
    fontWeight: 700,
    color: '#B45309',
    backgroundColor: '#FFFBEB',
    border: '1px solid #FDE68A',
    padding: '1px 6px',
    borderRadius: '4px',
  },
  liftTag: {
    fontSize: '10px',
    fontWeight: 600,
    color: '#065F46',
    backgroundColor: '#ECFDF5',
    border: '1px solid #A7F3D0',
    padding: '1px 5px',
    borderRadius: '4px',
    maxWidth: '100%',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  similarTag: {
    fontSize: '10px',
    fontWeight: 700,
    color: '#6D28D9',
    backgroundColor: '#F5F3FF',
    border: '1px solid #DDD6FE',
    padding: '1px 5px',
    borderRadius: '4px',
  },
  thumbActionsRow: {
    display: 'flex',
    gap: '4px',
  },
  miniBtn: {
    flex: 1,
    fontSize: '10px',
    fontWeight: 600,
    padding: '3px 4px',
    borderRadius: '4px',
    border: '1px solid #CBD5E1',
    backgroundColor: '#F8FAFC',
    color: '#334155',
    cursor: 'pointer',
  },
  miniBtnSkip: {
    fontSize: '10px',
    fontWeight: 600,
    padding: '3px 6px',
    borderRadius: '4px',
    border: '1px solid #FDE68A',
    backgroundColor: '#FFFBEB',
    color: '#B45309',
    cursor: 'pointer',
  },
  slotError: {
    fontSize: '12px',
    color: '#DC2626',
    backgroundColor: '#FEF2F2',
    border: '1px solid #FECACA',
    borderRadius: '8px',
    padding: '8px 12px',
  },
  skippedDrawer: {
    backgroundColor: '#FFFBEB',
    border: '1px solid #FDE68A',
    borderRadius: '12px',
    padding: '18px 20px',
    marginBottom: '20px',
  },
  skippedHeader: {
    marginBottom: '12px',
  },
  skippedTitle: {
    fontSize: '15px',
    fontWeight: 700,
    color: '#92400E',
    margin: '0 0 4px 0',
  },
  skippedDesc: {
    fontSize: '12px',
    color: '#B45309',
    margin: 0,
  },
  noSkippedText: {
    fontSize: '13px',
    color: '#92400E',
    backgroundColor: '#FFFFFF',
    borderRadius: '8px',
    padding: '12px',
    border: '1px solid #FDE68A',
  },
  skippedGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))',
    gap: '12px',
  },
  skippedItemCard: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #FDE68A',
    borderRadius: '8px',
    padding: '10px',
    display: 'flex',
    gap: '12px',
    alignItems: 'center',
  },
  skippedThumbBtn: {
    width: '74px',
    height: '74px',
    border: '1px solid #E2E8F0',
    borderRadius: '6px',
    backgroundColor: '#F8FAFC',
    padding: '4px',
    cursor: 'pointer',
    flexShrink: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  },
  skippedThumbImg: {
    maxWidth: '100%',
    maxHeight: '100%',
    objectFit: 'contain',
  },
  skippedMeta: {
    flex: 1,
    minWidth: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
  },
  skippedItemTitle: {
    fontSize: '13px',
    fontWeight: 700,
    color: '#0F172A',
  },
  skippedReason: {
    fontSize: '11px',
    color: '#64748B',
    lineHeight: '1.35',
  },
  restoreBtn: {
    alignSelf: 'flex-start',
    backgroundColor: '#EFF6FF',
    border: '1px solid #BFDBFE',
    color: '#0055D4',
    fontSize: '11px',
    fontWeight: 600,
    padding: '4px 10px',
    borderRadius: '6px',
    cursor: 'pointer',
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
