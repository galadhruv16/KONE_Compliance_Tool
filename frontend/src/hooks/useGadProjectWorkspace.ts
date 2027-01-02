import { useCallback, useEffect, useRef, useState } from 'react';
import {
  analyzeGadProject,
  confirmGadRoster,
  discoverAndProposeGadMapping,
  discoverGadSheets,
  extractGadProjectSpecs,
  GadElevatorMappingEntry,
  GadEngineerSignOff,
  GadPdfSlot,
  GadPdfSlotKey,
  GadProjectComparisonResult,
  GadProjectExtractionData,
  GadProjectMapping,
  GadProjectRedlineData,
  GadProjectWorkspace,
  GadRosterDecisionInput,
  GadRowVerifyDecision,
  GadSheetPairMapping,
  getGadMapping,
  getGadProject,
  getGadProjectExtraction,
  getGadProjectRedlines,
  getGadProjectResults,
  huntGadProjectRedlines,
  proposeGadMapping,
  runGadPageTriage,
  runGadProjectComparison,
  saveGadMapping,
  scanGadGSheetsForRoster,
  signOffGadFinding,
  updateGadPageTriageOverride,
  uploadGadProjectFilesWithProgress,
  verifyGadTableRow,
} from '../services/gadApi.js';

export interface PreviewModalState {
  slotKey: GadPdfSlotKey;
  pageNumber: number;
}

export function useGadProjectWorkspace(
  projectId: string,
  onWorkspaceMutated?: () => void
) {
  const onWorkspaceMutatedRef = useRef(onWorkspaceMutated);
  onWorkspaceMutatedRef.current = onWorkspaceMutated;
  const [project, setProject] = useState<GadProjectWorkspace | null>(null);
  const applyMutatedProject = (updated: GadProjectWorkspace) => {
    setProject(updated);
    onWorkspaceMutatedRef.current?.();
  };
  const [isLoading, setIsLoading] = useState(true);
  const [pageError, setPageError] = useState<string | null>(null);

  const [uploadingSlot, setUploadingSlot] = useState<GadPdfSlot | null>(null);
  const [uploadPercent, setUploadPercent] = useState<number | null>(null);
  const [isTriaging, setIsTriaging] = useState(false);
  const [isScanningGSheets, setIsScanningGSheets] = useState(false);
  const [isConfirmingRoster, setIsConfirmingRoster] = useState(false);
  const [isDiscovering, setIsDiscovering] = useState(false);
  const [isDiscoveringAndProposing, setIsDiscoveringAndProposing] = useState(false);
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
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [showSkippedTray, setShowSkippedTray] = useState(true);

  const [slotErrors, setSlotErrors] = useState<Record<GadPdfSlot, string | null>>({
    slPdf: null,
    approvedPdf: null,
  });

  const [previewModal, setPreviewModal] = useState<PreviewModalState | null>(null);

  const activeProjectIdRef = useRef(projectId);
  useEffect(() => {
    activeProjectIdRef.current = projectId;
    return () => {
      activeProjectIdRef.current = '';
    };
  }, [projectId]);

  const handleProjectRosterUpdated = (updated: GadProjectWorkspace) => {
    applyMutatedProject(updated);
    setMapping(null);
    setExtraction(null);
    setRedlines(null);
    setResults(null);
    setActionError(null);
    setAnalyzeError(null);
  };

  const isAnyActionRunning = Boolean(
    uploadingSlot ||
      isTriaging ||
      isScanningGSheets ||
      isConfirmingRoster ||
      isDiscovering ||
      isDiscoveringAndProposing ||
      isUpdatingPage ||
      isProposingMapping ||
      isSavingMapping ||
      isExtractingSpecs ||
      isHuntingRedlines ||
      isComparing ||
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
    setRedlines(null);
    setResults(null);
    setPreviewModal(null);
    setUploadingSlot(null);
    setUploadPercent(null);
    setIsTriaging(false);
    setIsScanningGSheets(false);
    setIsConfirmingRoster(false);
    setIsDiscovering(false);
    setIsDiscoveringAndProposing(false);
    setIsUpdatingPage(false);
    setIsProposingMapping(false);
    setIsSavingMapping(false);
    setIsExtractingSpecs(false);
    setIsHuntingRedlines(false);
    setIsComparing(false);
    setIsAnalyzing(false);
    setSlotErrors({ slPdf: null, approvedPdf: null });

    const load = async () => {
      try {
        const fetched = await getGadProject(projectId);
        const [fetchedMapping, fetchedExtraction, fetchedRedlines, fetchedResults] =
          await Promise.all([
            fetched.discoverySummary || fetched.mappingSummary
              ? getGadMapping(projectId)
              : Promise.resolve(null),
            fetched.extractionSummary ? getGadProjectExtraction(projectId) : Promise.resolve(null),
            fetched.redlineSummary ? getGadProjectRedlines(projectId) : Promise.resolve(null),
            fetched.stage === 'COMPARED' ? getGadProjectResults(projectId) : Promise.resolve(null),
          ]);
        if (active && activeProjectIdRef.current === projectId) {
          setProject(fetched);
          setMapping(fetchedMapping);
          setExtraction(fetchedExtraction);
          setRedlines(fetchedRedlines);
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

  const handleUploadSlotFile = async (slot: GadPdfSlot, file: File) => {
    if (isAnyActionRunning) return;
    if (!file.name.toLowerCase().endsWith('.pdf')) {
      setSlotErrors((prev) => ({
        ...prev,
        [slot]: 'Please select a compiled PDF document (.pdf).',
      }));
      return;
    }

    const targetId = projectId;
    setUploadingSlot(slot);
    setUploadPercent(0);
    setSlotErrors((prev) => ({ ...prev, [slot]: null }));
    setActionError(null);
    setAnalyzeError(null);

    try {
      const updated = await uploadGadProjectFilesWithProgress(
        targetId,
        slot === 'slPdf' ? { slPdf: file } : { approvedPdf: file },
        (pct) => {
          if (isCurrent(targetId)) setUploadPercent(pct);
        }
      );
      if (!isCurrent(targetId)) return;
      applyMutatedProject(updated);
      setMapping(null);
      setExtraction(null);
      setRedlines(null);
      setResults(null);
    } catch (err) {
      if (!isCurrent(targetId)) return;
      setSlotErrors((prev) => ({
        ...prev,
        [slot]: err instanceof Error ? err.message : 'Failed to upload PDF file.',
      }));
    } finally {
      if (isCurrent(targetId)) {
        setUploadingSlot(null);
        setUploadPercent(null);
      }
    }
  };

  const handleRunTriage = async () => {
    if (isAnyActionRunning) return;
    const targetId = projectId;
    setIsTriaging(true);
    setActionError(null);
    setAnalyzeError(null);
    try {
      const updated = await runGadPageTriage(targetId);
      if (!isCurrent(targetId)) return;
      applyMutatedProject(updated);
      setMapping(null);
      setExtraction(null);
      setRedlines(null);
      setResults(null);
      setShowSkippedTray(true);
    } catch (err) {
      if (!isCurrent(targetId)) return;
      setActionError(err instanceof Error ? err.message : 'Page cleanup and triage failed.');
    } finally {
      if (isCurrent(targetId)) setIsTriaging(false);
    }
  };

  const handleScanGSheets = async (): Promise<GadProjectWorkspace | null> => {
    if (isAnyActionRunning) return null;
    const targetId = projectId;
    setIsScanningGSheets(true);
    setActionError(null);
    setAnalyzeError(null);
    try {
      const updated = await scanGadGSheetsForRoster(targetId);
      if (!isCurrent(targetId)) return null;
      applyMutatedProject(updated);
      setMapping(null);
      setExtraction(null);
      setRedlines(null);
      setResults(null);
      return updated;
    } catch (err) {
      if (!isCurrent(targetId)) return null;
      setActionError(
        err instanceof Error ? err.message : 'G-Sheet elevator pre-scan failed.'
      );
      return null;
    } finally {
      if (isCurrent(targetId)) setIsScanningGSheets(false);
    }
  };

  const handleConfirmRoster = async (
    decisions: GadRosterDecisionInput[]
  ): Promise<{ project: GadProjectWorkspace; mapping: GadProjectMapping } | null> => {
    if (isAnyActionRunning) return null;
    const targetId = projectId;
    setIsConfirmingRoster(true);
    setActionError(null);
    setAnalyzeError(null);
    try {
      const confirmed = await confirmGadRoster(targetId, decisions);
      if (!isCurrent(targetId)) return null;
      setProject(confirmed);
      setIsConfirmingRoster(false);
      setIsDiscoveringAndProposing(true);
      const res = await discoverAndProposeGadMapping(targetId);
      if (!isCurrent(targetId)) return null;
      applyMutatedProject(res.project);
      setMapping(res.mapping);
      setExtraction(null);
      setRedlines(null);
      setResults(null);
      return res;
    } catch (err) {
      if (!isCurrent(targetId)) return null;
      setActionError(
        err instanceof Error
          ? err.message
          : 'Failed to confirm elevator roster and map sheets.'
      );
      return null;
    } finally {
      if (isCurrent(targetId)) {
        setIsConfirmingRoster(false);
        setIsDiscoveringAndProposing(false);
      }
    }
  };

  const handleDiscoverAndPropose = async (): Promise<{
    project: GadProjectWorkspace;
    mapping: GadProjectMapping;
  } | null> => {
    if (isAnyActionRunning) return null;
    const targetId = projectId;
    setIsDiscoveringAndProposing(true);
    setActionError(null);
    setAnalyzeError(null);
    try {
      const res = await discoverAndProposeGadMapping(targetId);
      if (!isCurrent(targetId)) return null;
      applyMutatedProject(res.project);
      setMapping(res.mapping);
      setExtraction(null);
      setRedlines(null);
      setResults(null);
      return res;
    } catch (err) {
      if (!isCurrent(targetId)) return null;
      setActionError(
        err instanceof Error ? err.message : 'Sheet discovery & mapping proposal failed.'
      );
      return null;
    } finally {
      if (isCurrent(targetId)) setIsDiscoveringAndProposing(false);
    }
  };

  const handleRunDiscovery = async () => {
    if (isAnyActionRunning) return;
    const targetId = projectId;
    setIsDiscovering(true);
    setActionError(null);
    setAnalyzeError(null);
    try {
      const updated = await discoverGadSheets(targetId);
      if (!isCurrent(targetId)) return;
      applyMutatedProject(updated);
      setMapping(null);
      setExtraction(null);
      setRedlines(null);
      setResults(null);
    } catch (err) {
      if (!isCurrent(targetId)) return;
      setActionError(
        err instanceof Error ? err.message : 'Sheet classification and elevator discovery failed.'
      );
    } finally {
      if (isCurrent(targetId)) setIsDiscovering(false);
    }
  };

  const handleProposeMapping = async () => {
    if (isAnyActionRunning) return;
    const targetId = projectId;
    setIsProposingMapping(true);
    setActionError(null);
    setAnalyzeError(null);
    try {
      const res = await proposeGadMapping(targetId);
      if (!isCurrent(targetId)) return;
      applyMutatedProject(res.project);
      setMapping(res.mapping);
      setExtraction(null);
      setRedlines(null);
      setResults(null);
    } catch (err) {
      if (!isCurrent(targetId)) return;
      setActionError(
        err instanceof Error ? err.message : 'Failed to generate elevator and sheet mapping.'
      );
    } finally {
      if (isCurrent(targetId)) setIsProposingMapping(false);
    }
  };

  const handleSaveMapping = async (
    elevators: GadElevatorMappingEntry[],
    sheetPairs: GadSheetPairMapping[],
    lock: boolean
  ): Promise<{ project: GadProjectWorkspace; mapping: GadProjectMapping } | null> => {
    if (isAnyActionRunning) return null;
    const targetId = projectId;
    setIsSavingMapping(true);
    setActionError(null);
    setAnalyzeError(null);
    try {
      const res = await saveGadMapping(targetId, { elevators, sheetPairs, lock });
      if (!isCurrent(targetId)) return null;
      applyMutatedProject(res.project);
      setMapping(res.mapping);
      if (!res.project.extractionSummary) setExtraction(null);
      if (!res.project.redlineSummary) setRedlines(null);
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

  const handleAnalyzeProject = async (): Promise<GadProjectComparisonResult | null> => {
    if (isAnyActionRunning) return null;
    const targetId = projectId;
    setIsAnalyzing(true);
    setAnalyzeError(null);
    setActionError(null);
    try {
      const res = await analyzeGadProject(targetId);
      if (!isCurrent(targetId)) return null;
      applyMutatedProject(res.project);
      setExtraction(res.extraction);
      setResults(res.results);
      setRedlines(null);
      return res.results;
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Structured extraction and MS2 comparison failed.';
      if (isCurrent(targetId)) {
        setAnalyzeError(msg);
        setActionError(msg);
      }
      return null;
    } finally {
      if (isCurrent(targetId)) setIsAnalyzing(false);
    }
  };

  const handleRunSpecExtraction = async () => {
    if (isAnyActionRunning) return;
    const targetId = projectId;
    setIsExtractingSpecs(true);
    setActionError(null);
    setAnalyzeError(null);
    try {
      const res = await extractGadProjectSpecs(targetId);
      if (!isCurrent(targetId)) return;
      applyMutatedProject(res.project);
      setExtraction(res.extraction);
      setRedlines(null);
      setResults(null);
    } catch (err) {
      if (!isCurrent(targetId)) return;
      setActionError(
        err instanceof Error ? err.message : 'Structured spec and floor-chart extraction failed.'
      );
    } finally {
      if (isCurrent(targetId)) setIsExtractingSpecs(false);
    }
  };

  const handleRunRedlineHunt = async () => {
    if (isAnyActionRunning) return;
    const targetId = projectId;
    setIsHuntingRedlines(true);
    setActionError(null);
    setAnalyzeError(null);
    try {
      const res = await huntGadProjectRedlines(targetId);
      if (!isCurrent(targetId)) return;
      applyMutatedProject(res.project);
      setRedlines(res.redlines);
      setResults(null);
    } catch (err) {
      if (!isCurrent(targetId)) return;
      setActionError(
        err instanceof Error ? err.message : 'Scanned red-pen markup hunting failed.'
      );
    } finally {
      if (isCurrent(targetId)) setIsHuntingRedlines(false);
    }
  };

  const handleRunComparison = async () => {
    if (isAnyActionRunning) return;
    const targetId = projectId;
    setIsComparing(true);
    setActionError(null);
    setAnalyzeError(null);
    try {
      const res = await runGadProjectComparison(targetId);
      if (!isCurrent(targetId)) return;
      applyMutatedProject(res.project);
      setResults(res.results);
    } catch (err) {
      if (!isCurrent(targetId)) return;
      setActionError(
        err instanceof Error ? err.message : 'Fleet diff and MS2 gate evaluation failed.'
      );
    } finally {
      if (isCurrent(targetId)) setIsComparing(false);
    }
  };

  const handleSignOffFinding = async (
    findingId: string,
    decision: GadEngineerSignOff['decision'],
    comment: string
  ) => {
    const targetId = projectId;
    setActionError(null);
    try {
      const res = await signOffGadFinding(targetId, findingId, { decision, comment });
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

  const handleVerifyTableRow = async (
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
      const res = await verifyGadTableRow(targetId, rowId, input);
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

  const handleToggleSkip = async (slot: GadPdfSlot, pageNumber: number, skip: boolean) => {
    if (isAnyActionRunning) return;
    const targetId = projectId;
    setIsUpdatingPage(true);
    setActionError(null);
    setAnalyzeError(null);
    try {
      const updated = await updateGadPageTriageOverride(targetId, {
        slot,
        pageNumber,
        manualOverride: skip ? 'SKIP' : 'INCLUDE',
      });
      if (!isCurrent(targetId)) return;
      applyMutatedProject(updated);
      if (!updated.discoverySummary) {
        setMapping(null);
        setExtraction(null);
        setRedlines(null);
        setResults(null);
      }
    } catch (err) {
      if (!isCurrent(targetId)) return;
      setActionError(err instanceof Error ? err.message : 'Could not update page filter.');
    } finally {
      if (isCurrent(targetId)) setIsUpdatingPage(false);
    }
  };

  const handleRotatePage = async (
    slot: GadPdfSlot,
    pageNumber: number,
    rotationDeg: 0 | 90 | 180 | 270
  ) => {
    if (isAnyActionRunning) return;
    const targetId = projectId;
    setIsUpdatingPage(true);
    setActionError(null);
    setAnalyzeError(null);
    try {
      const updated = await updateGadPageTriageOverride(targetId, {
        slot,
        pageNumber,
        rotationDeg,
      });
      if (!isCurrent(targetId)) return;
      applyMutatedProject(updated);
      if (!updated.discoverySummary) {
        setMapping(null);
        setExtraction(null);
        setRedlines(null);
        setResults(null);
      }
    } catch (err) {
      if (!isCurrent(targetId)) return;
      setActionError(err instanceof Error ? err.message : 'Could not rotate page preview.');
    } finally {
      if (isCurrent(targetId)) setIsUpdatingPage(false);
    }
  };

  const clearTransientErrors = useCallback(() => {
    setActionError(null);
    setAnalyzeError(null);
  }, []);

  return {
    project,
    setProject,
    isLoading,
    pageError,
    uploadingSlot,
    uploadPercent,
    isTriaging,
    isScanningGSheets,
    isConfirmingRoster,
    isDiscovering,
    isDiscoveringAndProposing,
    isUpdatingPage,
    mapping,
    isProposingMapping,
    isSavingMapping,
    extraction,
    isExtractingSpecs,
    redlines,
    isHuntingRedlines,
    results,
    isComparing,
    isAnalyzing,
    analyzeError,
    isAnyActionRunning,
    actionError,
    showSkippedTray,
    setShowSkippedTray,
    slotErrors,
    previewModal,
    setPreviewModal,
    handleUploadSlotFile,
    handleRunTriage,
    handleScanGSheets,
    handleConfirmRoster,
    handleDiscoverAndPropose,
    handleRunDiscovery,
    handleProposeMapping,
    handleSaveMapping,
    handleAnalyzeProject,
    clearTransientErrors,
    handleRunSpecExtraction,
    handleRunRedlineHunt,
    handleRunComparison,
    handleSignOffFinding,
    handleVerifyTableRow,
    handleToggleSkip,
    handleRotatePage,
    handleProjectRosterUpdated,
  };
}
