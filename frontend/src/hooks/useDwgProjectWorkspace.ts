import { useCallback, useEffect, useRef, useState } from 'react';
import {
  analyzeDwgProject,
  confirmDwgRoster,
  discoverAndProposeDwgMapping,
  getDwgMapping,
  getDwgProject,
  getDwgProjectExtraction,
  getDwgProjectResults,
  getDwgProgress,
  isOdaConverterUnavailable,
  ODA_UNAVAILABLE_PLAIN_MESSAGE,
  saveDwgMapping,
  scanDwgGSheetsForRoster,
  signOffDwgFinding,
  updateDwgSheetOverride,
  uploadDwgSlotFilesWithProgress,
  verifyDwgTableRow,
} from '../services/dwgApi.js';
import type {
  DwgProjectComparisonResult,
  DwgProjectExtractionData,
  DwgProjectWorkspace,
  DwgSlot,
  DwgSlotKey,
} from '../types/dwg.js';
import type {
  GadElevatorMappingEntry,
  GadProjectMapping,
  GadRosterDecisionInput,
  GadRowVerifyDecision,
  GadSheetPairMapping,
} from '../types/gad.js';

export interface DwgPreviewModalState {
  slotKey: DwgSlotKey;
  pageNumber: number;
}

export function useDwgProjectWorkspace(
  projectId: string,
  onWorkspaceMutated?: () => void
) {
  const onWorkspaceMutatedRef = useRef(onWorkspaceMutated);
  onWorkspaceMutatedRef.current = onWorkspaceMutated;
  const [project, setProject] = useState<DwgProjectWorkspace | null>(null);
  const applyMutatedProject = (updated: DwgProjectWorkspace) => {
    setProject(updated);
    onWorkspaceMutatedRef.current?.();
  };
  const [isLoading, setIsLoading] = useState(true);
  const [pageError, setPageError] = useState<string | null>(null);

  const [uploadingSlot, setUploadingSlot] = useState<DwgSlot | null>(null);
  const [uploadPercent, setUploadPercent] = useState<number | null>(null);
  const [isScanningGSheets, setIsScanningGSheets] = useState(false);
  const [isConfirmingRoster, setIsConfirmingRoster] = useState(false);
  const [isDiscoveringAndProposing, setIsDiscoveringAndProposing] = useState(false);
  const [isUpdatingPage, setIsUpdatingPage] = useState(false);
  const [mapping, setMapping] = useState<GadProjectMapping | null>(null);
  const [isSavingMapping, setIsSavingMapping] = useState(false);
  const [extraction, setExtraction] = useState<DwgProjectExtractionData | null>(null);
  const [results, setResults] = useState<DwgProjectComparisonResult | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [slotErrors, setSlotErrors] = useState<Record<DwgSlot, string | null>>({
    slDwg: null,
    approvedDwg: null,
  });

  const [previewModal, setPreviewModal] = useState<DwgPreviewModalState | null>(null);

  const activeProjectIdRef = useRef(projectId);
  useEffect(() => {
    activeProjectIdRef.current = projectId;
    return () => {
      activeProjectIdRef.current = '';
    };
  }, [projectId]);

  const clearTransientErrors = useCallback(() => {
    setActionError(null);
    setAnalyzeError(null);
  }, []);

  const handleProjectRosterUpdated = (updated: DwgProjectWorkspace) => {
    applyMutatedProject(updated);
    setMapping(null);
    setExtraction(null);
    setResults(null);
    setActionError(null);
    setAnalyzeError(null);
  };

  const isAnyActionRunning = Boolean(
    uploadingSlot ||
      isScanningGSheets ||
      isConfirmingRoster ||
      isDiscoveringAndProposing ||
      isUpdatingPage ||
      isSavingMapping ||
      isAnalyzing
  );

  useEffect(() => {
    let active = true;
    setIsLoading(true);
    setPageError(null);
    setActionError(null);
    setAnalyzeError(null);
    setProject(null);
    setMapping(null);
    setExtraction(null);
    setResults(null);
    setPreviewModal(null);
    setUploadingSlot(null);
    setUploadPercent(null);
    setIsScanningGSheets(false);
    setIsConfirmingRoster(false);
    setIsDiscoveringAndProposing(false);
    setIsUpdatingPage(false);
    setIsSavingMapping(false);
    setIsAnalyzing(false);
    setSlotErrors({ slDwg: null, approvedDwg: null });

    const load = async () => {
      try {
        const fetched = await getDwgProject(projectId);
        const [fetchedMapping, fetchedExtraction, fetchedResults] = await Promise.all([
          fetched.discoverySummary || fetched.mappingSummary
            ? getDwgMapping(projectId)
            : Promise.resolve(null),
          fetched.extractionSummary ? getDwgProjectExtraction(projectId) : Promise.resolve(null),
          fetched.stage === 'COMPARED' ? getDwgProjectResults(projectId) : Promise.resolve(null),
        ]);
        if (active && activeProjectIdRef.current === projectId) {
          setProject(fetched);
          setMapping(fetchedMapping);
          setExtraction(fetchedExtraction);
          setResults(fetchedResults);
        }
      } catch (err) {
        if (active && activeProjectIdRef.current === projectId) {
          setPageError(err instanceof Error ? err.message : 'Unable to load project workspace.');
        }
      } finally {
        if (active && activeProjectIdRef.current === projectId) {
          setIsLoading(false);
        }
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [projectId]);

  const isCurrent = (targetId: string) => activeProjectIdRef.current === targetId;

  const uploadSlotBundle = async (
    slot: DwgSlot,
    files: File[],
    relativePaths?: string[]
  ): Promise<DwgProjectWorkspace | null> => {
    if (isAnyActionRunning) return null;
    const rawSelected = files.filter(Boolean);
    if (rawSelected.length === 0) {
      setSlotErrors((prev) => ({
        ...prev,
        [slot]: 'Select a .zip archive, a CAD folder, or one or more .dwg/.dxf files.',
      }));
      return null;
    }

    // Automatically filter out non-CAD files (.bak, .dwl, .pdf, Thumbs.db, etc.) so real engineering folders upload cleanly.
    const selectedFiles: File[] = [];
    const selectedRelPaths: string[] = [];
    let ignoredCount = 0;
    rawSelected.forEach((file, idx) => {
      if (/\.(dwg|dxf|zip)$/i.test(file.name)) {
        selectedFiles.push(file);
        const webkitRel = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
        selectedRelPaths.push(relativePaths?.[idx] || webkitRel || file.name);
      } else {
        ignoredCount += 1;
      }
    });

    if (selectedFiles.length === 0) {
      setSlotErrors((prev) => ({
        ...prev,
        [slot]:
          'No .dwg, .dxf, or .zip files were found in the selection. Choose a CAD folder, .zip archive, or .dwg/.dxf files.',
      }));
      return null;
    }
    if (selectedFiles.length > 500) {
      setSlotErrors((prev) => ({
        ...prev,
        [slot]:
          `Too many CAD files selected (${selectedFiles.length}; maximum 500 per slot). Archive them into a single .zip file instead.`,
      }));
      return null;
    }

    const targetId = projectId;
    const uploadStartedAt = Date.now();
    setUploadingSlot(slot);
    setUploadPercent(0);
    setSlotErrors((prev) => ({
      ...prev,
      [slot]:
        ignoredCount > 0
          ? `Uploading ${selectedFiles.length} CAD/ZIP file(s); automatically skipped ${ignoredCount} non-drawing file(s).`
          : null,
    }));
    setActionError(null);
    setAnalyzeError(null);

    try {
      const updated = await uploadDwgSlotFilesWithProgress(
        targetId,
        slot,
        selectedFiles,
        (pct) => {
          if (isCurrent(targetId)) setUploadPercent(pct);
        },
        selectedRelPaths
      );
      if (!isCurrent(targetId)) return null;
      setSlotErrors((prev) => ({ ...prev, [slot]: null }));
      applyMutatedProject(updated);
      setMapping(null);
      setExtraction(null);
      setResults(null);
      setPreviewModal(null);
      return updated;
    } catch (err) {
      if (!isCurrent(targetId)) return null;
      let message = err instanceof Error ? err.message : 'Failed to upload CAD files.';
      const errorCode = (err as { code?: string } | null)?.code;
      if (isOdaConverterUnavailable(errorCode, message)) {
        message = message.trim() || ODA_UNAVAILABLE_PLAIN_MESSAGE;
      } else {
        try {
          const snap = await getDwgProgress(targetId);
          if (
            snap?.status === 'FAILED' &&
            snap.operation === 'UPLOAD_INSPECT' &&
            snap.error &&
            Date.parse(snap.updatedAt) >= uploadStartedAt - 1000
          ) {
            message = isOdaConverterUnavailable(snap.error.code, snap.error.message)
              ? snap.error.message?.trim() || ODA_UNAVAILABLE_PLAIN_MESSAGE
              : snap.error.message || message;
          }
        } catch {
          // Keep the original upload error when a progress snapshot cannot be read
        }
      }
      setSlotErrors((prev) => ({ ...prev, [slot]: message }));
      return null;
    } finally {
      if (isCurrent(targetId)) {
        setUploadingSlot(null);
        setUploadPercent(null);
      }
    }
  };

  const toggleSheetSkip = async (slot: DwgSlot, pageNumber: number, skip: boolean) => {
    if (isAnyActionRunning) return;
    const targetId = projectId;
    setIsUpdatingPage(true);
    setActionError(null);
    setAnalyzeError(null);
    try {
      const updated = await updateDwgSheetOverride(targetId, {
        slot,
        pageNumber,
        manualOverride: skip ? 'SKIP' : 'INCLUDE',
      });
      if (!isCurrent(targetId)) return;
      applyMutatedProject(updated);
      if (!updated.discoverySummary) {
        setMapping(null);
        setExtraction(null);
        setResults(null);
      }
    } catch (err) {
      if (!isCurrent(targetId)) return;
      setActionError(err instanceof Error ? err.message : 'Could not update sheet filter.');
    } finally {
      if (isCurrent(targetId)) setIsUpdatingPage(false);
    }
  };

  const scanGSheets = async (): Promise<DwgProjectWorkspace | null> => {
    if (isAnyActionRunning) return null;
    const targetId = projectId;
    setIsScanningGSheets(true);
    setActionError(null);
    setAnalyzeError(null);
    try {
      const updated = await scanDwgGSheetsForRoster(targetId);
      if (!isCurrent(targetId)) return null;
      applyMutatedProject(updated);
      setMapping(null);
      setExtraction(null);
      setResults(null);
      return updated;
    } catch (err) {
      if (!isCurrent(targetId)) return null;
      setActionError(
        err instanceof Error ? err.message : 'G-Sheet elevator roster pre-scan failed.'
      );
      return null;
    } finally {
      if (isCurrent(targetId)) setIsScanningGSheets(false);
    }
  };

  const confirmRoster = async (
    decisions: GadRosterDecisionInput[]
  ): Promise<{ project: DwgProjectWorkspace; mapping: GadProjectMapping } | null> => {
    if (isAnyActionRunning) return null;
    const targetId = projectId;
    setIsConfirmingRoster(true);
    setActionError(null);
    setAnalyzeError(null);
    try {
      const confirmed = await confirmDwgRoster(targetId, decisions);
      if (!isCurrent(targetId)) return null;
      setProject(confirmed);
      setIsConfirmingRoster(false);
      setIsDiscoveringAndProposing(true);
      const res = await discoverAndProposeDwgMapping(targetId);
      if (!isCurrent(targetId)) return null;
      applyMutatedProject(res.project);
      setMapping(res.mapping);
      setExtraction(null);
      setResults(null);
      return res;
    } catch (err) {
      if (!isCurrent(targetId)) return null;
      setActionError(
        err instanceof Error
          ? err.message
          : 'Failed to confirm elevator roster and propose sheet mapping.'
      );
      return null;
    } finally {
      if (isCurrent(targetId)) {
        setIsConfirmingRoster(false);
        setIsDiscoveringAndProposing(false);
      }
    }
  };

  const discoverAndProposeMapping = async (): Promise<{
    project: DwgProjectWorkspace;
    mapping: GadProjectMapping;
  } | null> => {
    if (isAnyActionRunning) return null;
    const targetId = projectId;
    setIsDiscoveringAndProposing(true);
    setActionError(null);
    setAnalyzeError(null);
    try {
      const res = await discoverAndProposeDwgMapping(targetId);
      if (!isCurrent(targetId)) return null;
      applyMutatedProject(res.project);
      setMapping(res.mapping);
      setExtraction(null);
      setResults(null);
      return res;
    } catch (err) {
      if (!isCurrent(targetId)) return null;
      setActionError(
        err instanceof Error ? err.message : 'CAD sheet discovery & mapping proposal failed.'
      );
      return null;
    } finally {
      if (isCurrent(targetId)) setIsDiscoveringAndProposing(false);
    }
  };

  const saveMapping = async (
    elevators: GadElevatorMappingEntry[],
    sheetPairs: GadSheetPairMapping[],
    lock: boolean
  ): Promise<{ project: DwgProjectWorkspace; mapping: GadProjectMapping } | null> => {
    if (isAnyActionRunning) return null;
    const targetId = projectId;
    setIsSavingMapping(true);
    setActionError(null);
    setAnalyzeError(null);
    try {
      const res = await saveDwgMapping(targetId, { elevators, sheetPairs, lock });
      if (!isCurrent(targetId)) return null;
      applyMutatedProject(res.project);
      setMapping(res.mapping);
      if (!res.project.extractionSummary) setExtraction(null);
      if (res.project.stage !== 'COMPARED') setResults(null);
      return res;
    } catch (err) {
      if (!isCurrent(targetId)) return null;
      setActionError(err instanceof Error ? err.message : 'Failed to save mapping edits.');
      return null;
    } finally {
      if (isCurrent(targetId)) setIsSavingMapping(false);
    }
  };

  const analyzeProject = async (): Promise<DwgProjectComparisonResult | null> => {
    if (isAnyActionRunning) return null;
    const targetId = projectId;
    setIsAnalyzing(true);
    setAnalyzeError(null);
    setActionError(null);
    try {
      const res = await analyzeDwgProject(targetId);
      if (!isCurrent(targetId)) return null;
      applyMutatedProject(res.project);
      setExtraction(res.extraction);
      setResults(res.results);
      return res.results;
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'CAD extraction and deterministic MS2 comparison failed.';
      if (isCurrent(targetId)) {
        setAnalyzeError(message);
        setActionError(message);
      }
      return null;
    } finally {
      if (isCurrent(targetId)) setIsAnalyzing(false);
    }
  };

  const signOffFinding = async (
    findingId: string,
    decision: 'CONFIRMED_SL_IMPACT' | 'CONFIRMED_LOCAL_ONLY' | 'FLAGGED_CUSTOMER_CLARIFICATION',
    comment: string
  ) => {
    const targetId = projectId;
    setActionError(null);
    try {
      const res = await signOffDwgFinding(targetId, findingId, { decision, comment });
      if (!isCurrent(targetId)) return;
      applyMutatedProject(res.project);
      setResults(res.results);
    } catch (err) {
      if (isCurrent(targetId)) {
        setActionError(err instanceof Error ? err.message : 'Failed to save engineer sign-off.');
      }
      throw err;
    }
  };

  const verifyTableRow = async (
    rowId: string,
    input: {
      decision: GadRowVerifyDecision;
      correctedSlValue?: string | null;
      correctedApprovedValue?: string | null;
      comment?: string;
    }
  ) => {
    const targetId = projectId;
    setActionError(null);
    try {
      const res = await verifyDwgTableRow(targetId, rowId, input);
      if (!isCurrent(targetId)) return;
      applyMutatedProject(res.project);
      setResults(res.results);
    } catch (err) {
      if (isCurrent(targetId)) {
        setActionError(
          err instanceof Error ? err.message : 'Failed to save inline table row verification.'
        );
      }
      throw err;
    }
  };

  return {
    project,
    setProject,
    isLoading,
    pageError,
    uploadingSlot,
    uploadPercent,
    isScanningGSheets,
    isConfirmingRoster,
    isDiscoveringAndProposing,
    isUpdatingPage,
    mapping,
    isSavingMapping,
    extraction,
    results,
    isAnalyzing,
    analyzeError,
    isAnyActionRunning,
    actionError,
    slotErrors,
    previewModal,
    setPreviewModal,
    uploadSlotBundle,
    toggleSheetSkip,
    scanGSheets,
    confirmRoster,
    discoverAndProposeMapping,
    saveMapping,
    analyzeProject,
    clearTransientErrors,
    signOffFinding,
    verifyTableRow,
    handleProjectRosterUpdated,
  };
}
