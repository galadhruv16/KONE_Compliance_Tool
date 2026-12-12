import { useEffect, useRef, useState } from 'react';
import {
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
  signOffGadFinding,
  updateGadPageTriageOverride,
  uploadGadProjectFiles,
  verifyGadTableRow,
} from '../services/gadApi.js';

export interface PreviewModalState {
  slotKey: GadPdfSlotKey;
  pageNumber: number;
}

export function useGadProjectWorkspace(projectId: string) {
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

  const [previewModal, setPreviewModal] = useState<PreviewModalState | null>(null);

  const activeProjectIdRef = useRef(projectId);
  activeProjectIdRef.current = projectId;

  const isAnyActionRunning = Boolean(
    uploadingSlot ||
      isTriaging ||
      isDiscovering ||
      isUpdatingPage ||
      isProposingMapping ||
      isSavingMapping ||
      isExtractingSpecs ||
      isHuntingRedlines ||
      isComparing
  );

  useEffect(() => {
    let active = true;
    setIsLoading(true);
    setPageError(null);
    setActionError(null);
    setProject(null);
    setMapping(null);
    setExtraction(null);
    setRedlines(null);
    setResults(null);
    setPreviewModal(null);
    setSlotErrors({ slPdf: null, approvedPdf: null });

    const load = async () => {
      try {
        const fetched = await getGadProject(projectId);
        const [fetchedMapping, fetchedExtraction, fetchedRedlines, fetchedResults] =
          await Promise.all([
            fetched.discoverySummary ? getGadMapping(projectId) : Promise.resolve(null),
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
    setSlotErrors((prev) => ({ ...prev, [slot]: null }));
    setActionError(null);

    try {
      const updated = await uploadGadProjectFiles(
        targetId,
        slot === 'slPdf' ? { slPdf: file } : { approvedPdf: file }
      );
      if (!isCurrent(targetId)) return;
      setProject(updated);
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
      if (isCurrent(targetId)) setUploadingSlot(null);
    }
  };

  const handleRunTriage = async () => {
    if (isAnyActionRunning) return;
    const targetId = projectId;
    setIsTriaging(true);
    setActionError(null);
    try {
      const updated = await runGadPageTriage(targetId);
      if (!isCurrent(targetId)) return;
      setProject(updated);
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

  const handleRunDiscovery = async () => {
    if (isAnyActionRunning) return;
    const targetId = projectId;
    setIsDiscovering(true);
    setActionError(null);
    try {
      const updated = await discoverGadSheets(targetId);
      if (!isCurrent(targetId)) return;
      setProject(updated);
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
    try {
      const res = await proposeGadMapping(targetId);
      if (!isCurrent(targetId)) return;
      setProject(res.project);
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
  ) => {
    if (isAnyActionRunning) return;
    const targetId = projectId;
    setIsSavingMapping(true);
    setActionError(null);
    try {
      const res = await saveGadMapping(targetId, { elevators, sheetPairs, lock });
      if (!isCurrent(targetId)) return;
      setProject(res.project);
      setMapping(res.mapping);
      if (!res.project.extractionSummary) setExtraction(null);
      if (!res.project.redlineSummary) setRedlines(null);
      if (res.project.stage !== 'COMPARED') setResults(null);
    } catch (err) {
      if (!isCurrent(targetId)) return;
      setActionError(err instanceof Error ? err.message : 'Failed to save mapping edits.');
    } finally {
      if (isCurrent(targetId)) setIsSavingMapping(false);
    }
  };

  const handleRunSpecExtraction = async () => {
    if (isAnyActionRunning) return;
    const targetId = projectId;
    setIsExtractingSpecs(true);
    setActionError(null);
    try {
      const res = await extractGadProjectSpecs(targetId);
      if (!isCurrent(targetId)) return;
      setProject(res.project);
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
    try {
      const res = await huntGadProjectRedlines(targetId);
      if (!isCurrent(targetId)) return;
      setProject(res.project);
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
    try {
      const res = await runGadProjectComparison(targetId);
      if (!isCurrent(targetId)) return;
      setProject(res.project);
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
      setProject(res.project);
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
      setProject(res.project);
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
    try {
      const updated = await updateGadPageTriageOverride(targetId, {
        slot,
        pageNumber,
        manualOverride: skip ? 'SKIP' : 'INCLUDE',
      });
      if (!isCurrent(targetId)) return;
      setProject(updated);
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
    try {
      const updated = await updateGadPageTriageOverride(targetId, {
        slot,
        pageNumber,
        rotationDeg,
      });
      if (!isCurrent(targetId)) return;
      setProject(updated);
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

  return {
    project,
    isLoading,
    pageError,
    uploadingSlot,
    isTriaging,
    isDiscovering,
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
    isAnyActionRunning,
    actionError,
    showSkippedTray,
    setShowSkippedTray,
    slotErrors,
    previewModal,
    setPreviewModal,
    handleUploadSlotFile,
    handleRunTriage,
    handleRunDiscovery,
    handleProposeMapping,
    handleSaveMapping,
    handleRunSpecExtraction,
    handleRunRedlineHunt,
    handleRunComparison,
    handleSignOffFinding,
    handleVerifyTableRow,
    handleToggleSkip,
    handleRotatePage,
  };
}
