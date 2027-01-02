import { useCallback, useEffect, useRef, useState } from 'react';
import {
  analyzeUnifiedProject,
  confirmUnifiedRoster,
  discoverAndProposeUnifiedMapping,
  getProject,
  getUnifiedExtraction,
  getUnifiedMapping,
  getUnifiedResults,
  saveUnifiedMapping,
  scanUnifiedGSheets,
  signOffUnifiedFinding,
  updateUnifiedDeclaredRoster,
  updateUnifiedPageOverride,
  uploadUnifiedGadFilesWithProgress,
  verifyUnifiedTableRow,
  type UnifiedUploadBundlePayload,
} from '../services/projectApi.js';
import type {
  GadElevatorMappingEntry,
  GadEngineerSignOff,
  GadProjectMapping,
  GadRosterDecisionInput,
  GadRowVerifyDecision,
  GadSheetPairMapping,
} from '../types/gad.js';
import type {
  DwgProjectComparisonResult,
  DwgProjectExtractionData,
} from '../types/dwg.js';
import type { UnifiedProjectWorkspace, UnifiedSlotKey } from '../types/project.js';

export interface UnifiedPreviewModalState {
  slotKey: UnifiedSlotKey;
  pageNumber: number;
  variant: 'raw' | 'normalized' | 'hires';
}

export function useUnifiedProjectGad(
  projectId: string,
  onProjectMutated?: () => void
) {
  const mountedRef = useRef(true);
  const activeProjectIdRef = useRef(projectId);
  const loadGenRef = useRef(0);
  const busyActionRef = useRef(false);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const onProjectMutatedRef = useRef(onProjectMutated);
  onProjectMutatedRef.current = onProjectMutated;
  const [project, setProject] = useState<UnifiedProjectWorkspace | null>(null);
  const [mapping, setMapping] = useState<GadProjectMapping | null>(null);
  const [extraction, setExtraction] = useState<DwgProjectExtractionData | null>(null);
  const [results, setResults] = useState<DwgProjectComparisonResult | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [pageError, setPageError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);

  const [uploadingSlot, setUploadingSlot] = useState<UnifiedSlotKey | 'BOTH' | null>(null);
  const [uploadPercent, setUploadPercent] = useState(0);
  const [isUpdatingPage, setIsUpdatingPage] = useState(false);
  const [isScanningGSheets, setIsScanningGSheets] = useState(false);
  const [isConfirmingRoster, setIsConfirmingRoster] = useState(false);
  const [isDiscoveringAndProposing, setIsDiscoveringAndProposing] = useState(false);
  const [isSavingMapping, setIsSavingMapping] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [previewModal, setPreviewModal] = useState<UnifiedPreviewModalState | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      uploadAbortRef.current?.abort();
      uploadAbortRef.current = null;
    };
  }, []);

  useEffect(() => {
    activeProjectIdRef.current = projectId;
    busyActionRef.current = false;
    uploadAbortRef.current?.abort();
    uploadAbortRef.current = null;
    setActionError(null);
    setAnalyzeError(null);
    setPreviewModal(null);
  }, [projectId]);

  const isCurrent = (targetId: string) =>
    mountedRef.current && activeProjectIdRef.current === targetId;

  const clearTransientErrors = useCallback(() => {
    setActionError(null);
    setAnalyzeError(null);
  }, []);

  const refreshAll = useCallback(async () => {
    const targetId = projectId;
    const gen = ++loadGenRef.current;
    setIsLoading(true);
    setPageError(null);
    try {
      const [proj, mapData, extData, resData] = await Promise.all([
        getProject(targetId),
        getUnifiedMapping(targetId),
        getUnifiedExtraction(targetId),
        getUnifiedResults(targetId),
      ]);
      if (!isCurrent(targetId) || loadGenRef.current !== gen) return;
      setProject(proj);
      setMapping(mapData);
      setExtraction(extData);
      setResults(resData);
    } catch (err) {
      if (!isCurrent(targetId) || loadGenRef.current !== gen) return;
      setPageError(err instanceof Error ? err.message : 'Failed to load project workspace.');
    } finally {
      if (isCurrent(targetId) && loadGenRef.current === gen) setIsLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  const uploadSlotBundle = useCallback(
    async (payload: UnifiedUploadBundlePayload, slotTag: UnifiedSlotKey | 'BOTH') => {
      if (busyActionRef.current) return null;
      const targetId = projectId;
      busyActionRef.current = true;
      setActionError(null);
      setUploadingSlot(slotTag);
      setUploadPercent(0);
      const controller = new AbortController();
      uploadAbortRef.current = controller;
      try {
        const updated = await uploadUnifiedGadFilesWithProgress(
          targetId,
          payload,
          (pct) => {
            if (isCurrent(targetId)) setUploadPercent(pct);
          },
          controller.signal
        );
        if (!isCurrent(targetId)) return null;
        setProject(updated);
        setMapping(null);
        setExtraction(null);
        setResults(null);
        onProjectMutatedRef.current?.();
        return updated;
      } catch (err) {
        if (isCurrent(targetId)) {
          setActionError(err instanceof Error ? err.message : 'Upload failed.');
        }
        return null;
      } finally {
        if (uploadAbortRef.current === controller) {
          uploadAbortRef.current = null;
        }
        if (activeProjectIdRef.current === targetId) {
          busyActionRef.current = false;
        }
        if (isCurrent(targetId)) {
          setUploadingSlot(null);
          setUploadPercent(0);
        }
      }
    },
    [projectId]
  );

  const updatePageOverride = useCallback(
    async (input: {
      slot: UnifiedSlotKey;
      pageNumber: number;
      manualOverride?: 'INCLUDE' | 'SKIP' | null;
      rotationDeg?: 0 | 90 | 180 | 270;
    }) => {
      if (busyActionRef.current) return;
      const targetId = projectId;
      busyActionRef.current = true;
      setActionError(null);
      setIsUpdatingPage(true);
      try {
        const updated = await updateUnifiedPageOverride(targetId, input);
        if (!isCurrent(targetId)) return;
        setProject(updated);
        setMapping(null);
        setExtraction(null);
        setResults(null);
        onProjectMutatedRef.current?.();
      } catch (err) {
        if (isCurrent(targetId)) {
          setActionError(err instanceof Error ? err.message : 'Could not update page override.');
        }
      } finally {
        if (activeProjectIdRef.current === targetId) {
          busyActionRef.current = false;
        }
        if (isCurrent(targetId)) setIsUpdatingPage(false);
      }
    },
    [projectId]
  );

  const saveDeclaredRoster = useCallback(
    async (input: { expectedCount: number; declaredNames: string[] }) => {
      if (busyActionRef.current) return null;
      const targetId = projectId;
      busyActionRef.current = true;
      setActionError(null);
      try {
        const updated = await updateUnifiedDeclaredRoster(targetId, input);
        if (!isCurrent(targetId)) return null;
        setProject(updated);
        setMapping(null);
        setExtraction(null);
        setResults(null);
        onProjectMutatedRef.current?.();
        return updated;
      } catch (err) {
        if (isCurrent(targetId)) {
          setActionError(err instanceof Error ? err.message : 'Failed to save declared roster.');
        }
        return null;
      } finally {
        if (activeProjectIdRef.current === targetId) {
          busyActionRef.current = false;
        }
      }
    },
    [projectId]
  );

  const scanGSheets = useCallback(async () => {
    if (busyActionRef.current) return null;
    const targetId = projectId;
    busyActionRef.current = true;
    setActionError(null);
    setIsScanningGSheets(true);
    try {
      const updated = await scanUnifiedGSheets(targetId);
      if (!isCurrent(targetId)) return null;
      setProject(updated);
      setMapping(null);
      setExtraction(null);
      setResults(null);
      onProjectMutatedRef.current?.();
      return updated;
    } catch (err) {
      if (isCurrent(targetId)) {
        setActionError(err instanceof Error ? err.message : 'G-sheet scan failed.');
      }
      return null;
    } finally {
      if (activeProjectIdRef.current === targetId) {
        busyActionRef.current = false;
      }
      if (isCurrent(targetId)) setIsScanningGSheets(false);
    }
  }, [projectId]);

  const confirmRoster = useCallback(
    async (decisions: GadRosterDecisionInput[]) => {
      if (busyActionRef.current) return null;
      const targetId = projectId;
      busyActionRef.current = true;
      setActionError(null);
      setIsConfirmingRoster(true);
      try {
        const updated = await confirmUnifiedRoster(targetId, decisions);
        if (!isCurrent(targetId)) return null;
        setProject(updated);
        setMapping(null);
        setExtraction(null);
        setResults(null);
        onProjectMutatedRef.current?.();
        return updated;
      } catch (err) {
        if (isCurrent(targetId)) {
          setActionError(err instanceof Error ? err.message : 'Roster confirmation failed.');
        }
        return null;
      } finally {
        if (activeProjectIdRef.current === targetId) {
          busyActionRef.current = false;
        }
        if (isCurrent(targetId)) setIsConfirmingRoster(false);
      }
    },
    [projectId]
  );

  const discoverAndProposeMapping = useCallback(async () => {
    if (busyActionRef.current) return null;
    const targetId = projectId;
    busyActionRef.current = true;
    setActionError(null);
    setIsDiscoveringAndProposing(true);
    try {
      const out = await discoverAndProposeUnifiedMapping(targetId);
      if (!isCurrent(targetId)) return null;
      setProject(out.project);
      setMapping(out.mapping);
      setExtraction(null);
      setResults(null);
      onProjectMutatedRef.current?.();
      return out;
    } catch (err) {
      if (isCurrent(targetId)) {
        setActionError(err instanceof Error ? err.message : 'Discovery & mapping failed.');
      }
      return null;
    } finally {
      if (activeProjectIdRef.current === targetId) {
        busyActionRef.current = false;
      }
      if (isCurrent(targetId)) setIsDiscoveringAndProposing(false);
    }
  }, [projectId]);

  const saveMapping = useCallback(
    async (
      elevators: GadElevatorMappingEntry[],
      sheetPairs: GadSheetPairMapping[],
      lock: boolean
    ) => {
      if (busyActionRef.current) return null;
      const targetId = projectId;
      busyActionRef.current = true;
      setActionError(null);
      setIsSavingMapping(true);
      try {
        const out = await saveUnifiedMapping(targetId, { elevators, sheetPairs, lock });
        if (!isCurrent(targetId)) return null;
        setProject(out.project);
        setMapping(out.mapping);
        setExtraction(null);
        setResults(null);
        onProjectMutatedRef.current?.();
        return out;
      } catch (err) {
        if (isCurrent(targetId)) {
          setActionError(err instanceof Error ? err.message : 'Failed to save mapping.');
        }
        return null;
      } finally {
        if (activeProjectIdRef.current === targetId) {
          busyActionRef.current = false;
        }
        if (isCurrent(targetId)) setIsSavingMapping(false);
      }
    },
    [projectId]
  );

  const analyzeProject = useCallback(async () => {
    if (busyActionRef.current) return null;
    const targetId = projectId;
    busyActionRef.current = true;
    setActionError(null);
    setAnalyzeError(null);
    setIsAnalyzing(true);
    try {
      const out = await analyzeUnifiedProject(targetId);
      if (!isCurrent(targetId)) return null;
      setProject(out.project);
      setExtraction(out.extraction);
      setResults(out.results);
      onProjectMutatedRef.current?.();
      return out;
    } catch (err) {
      if (isCurrent(targetId)) {
        setAnalyzeError(err instanceof Error ? err.message : 'Analysis failed.');
      }
      return null;
    } finally {
      if (activeProjectIdRef.current === targetId) {
        busyActionRef.current = false;
      }
      if (isCurrent(targetId)) setIsAnalyzing(false);
    }
  }, [projectId]);

  const signOffFinding = useCallback(
    async (findingId: string, decision: GadEngineerSignOff['decision'], comment: string) => {
      const targetId = projectId;
      setActionError(null);
      const out = await signOffUnifiedFinding(targetId, findingId, decision, comment);
      if (!isCurrent(targetId)) return;
      setProject(out.project);
      setResults(out.results);
      onProjectMutatedRef.current?.();
    },
    [projectId]
  );

  const verifyTableRow = useCallback(
    async (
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
      const out = await verifyUnifiedTableRow(targetId, rowId, input);
      if (!isCurrent(targetId)) return;
      setProject(out.project);
      setResults(out.results);
      onProjectMutatedRef.current?.();
    },
    [projectId]
  );

  const isAnyActionRunning =
    uploadingSlot !== null ||
    isUpdatingPage ||
    isScanningGSheets ||
    isConfirmingRoster ||
    isDiscoveringAndProposing ||
    isSavingMapping ||
    isAnalyzing;

  return {
    project,
    mapping,
    extraction,
    results,
    isLoading,
    pageError,
    actionError,
    analyzeError,
    uploadingSlot,
    uploadPercent,
    isUpdatingPage,
    isScanningGSheets,
    isConfirmingRoster,
    isDiscoveringAndProposing,
    isSavingMapping,
    isAnalyzing,
    isAnyActionRunning,
    previewModal,
    setPreviewModal,
    clearTransientErrors,
    refreshAll,
    uploadSlotBundle,
    updatePageOverride,
    saveDeclaredRoster,
    scanGSheets,
    confirmRoster,
    discoverAndProposeMapping,
    saveMapping,
    analyzeProject,
    signOffFinding,
    verifyTableRow,
  };
}
