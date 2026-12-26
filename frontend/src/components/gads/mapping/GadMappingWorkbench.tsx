import React, { useEffect, useMemo, useState } from 'react';
import type { getGadThumbnailUrl } from '../../../services/gadApi.js';
import type {
  GadElevatorMappingEntry,
  GadPageDiscovery,
  GadPdfSlotKey,
  GadProjectMapping,
  GadProjectWorkspace,
  GadSheetPairMapping,
} from '../../../types/gad.js';
import { ElevatorInventoryTable } from './ElevatorInventoryTable.js';
import { gadMappingWorkbenchStyles as styles } from './GadMappingWorkbench.styles.js';
import { SheetPairCard } from './SheetPairCard.js';

export interface GadMappingWorkbenchProject {
  projectId: string;
  files: {
    slPdf?: GadProjectWorkspace['files']['slPdf'];
    approvedPdf?: GadProjectWorkspace['files']['approvedPdf'];
    slDwg?: {
      sheets: Array<{ effectiveSkipped: boolean }>;
      discovery?: GadPageDiscovery[];
    } | null;
    approvedDwg?: {
      sheets: Array<{ effectiveSkipped: boolean }>;
      discovery?: GadPageDiscovery[];
    } | null;
  };
}

export interface GadMappingWorkbenchProps {
  project: GadMappingWorkbenchProject;
  mapping: GadProjectMapping;
  cacheVersion: string;
  isSaving: boolean;
  isProposing: boolean;
  onPreviewPage: (
    slotKey: GadPdfSlotKey,
    pageNumber: number,
    variant?: 'raw' | 'normalized'
  ) => void;
  onPropose: () => void;
  onSave: (
    elevators: GadElevatorMappingEntry[],
    sheetPairs: GadSheetPairMapping[],
    lock: boolean
  ) => void;
  getThumbnailUrl?: typeof getGadThumbnailUrl;
}

type PairFilterMode = 'ALL' | 'PAIRED' | 'UNMATCHED' | 'SPECIAL_LINKS';

export const GadMappingWorkbench: React.FC<GadMappingWorkbenchProps> = ({
  project,
  mapping,
  cacheVersion,
  isSaving,
  isProposing,
  onPreviewPage,
  onPropose,
  onSave,
  getThumbnailUrl,
}) => {
  const [draftElevators, setDraftElevators] = useState<GadElevatorMappingEntry[]>(
    mapping.elevators
  );
  const [draftPairs, setDraftPairs] = useState<GadSheetPairMapping[]>(mapping.sheetPairs);
  const [filterMode, setFilterMode] = useState<PairFilterMode>('ALL');
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    setDraftElevators(mapping.elevators);
    setDraftPairs(mapping.sheetPairs);
    setDirty(false);
  }, [mapping]);

  const slDiscovery = project.files.slPdf?.discovery ?? project.files.slDwg?.discovery ?? [];
  const approvedDiscovery =
    project.files.approvedPdf?.discovery ?? project.files.approvedDwg?.discovery ?? [];

  const slDiscoveryMap = useMemo(() => {
    const map = new Map<number, GadPageDiscovery>();
    for (const d of slDiscovery) map.set(d.pageNumber, d);
    return map;
  }, [slDiscovery]);

  const approvedDiscoveryMap = useMemo(() => {
    const map = new Map<number, GadPageDiscovery>();
    for (const d of approvedDiscovery) map.set(d.pageNumber, d);
    return map;
  }, [approvedDiscovery]);

  const liveCounts = useMemo(() => {
    let paired = 0;
    let unmatched = 0;
    let special = 0;
    let flaggedMissing = 0;
    for (const p of draftPairs) {
      const hasBoth = p.slPageNumbers.length > 0 && p.approvedPageNumbers.length > 0;
      if (hasBoth) paired += 1;
      else unmatched += 1;
      if (p.pairKind === 'SIMILAR_TO_LINK' || p.pairKind === 'FLOOR_CHART_LINK') {
        special += 1;
      }
      if (p.resolutionStatus === 'FLAGGED_MISSING') {
        flaggedMissing += 1;
      }
    }
    return { paired, unmatched, special, flaggedMissing };
  }, [draftPairs]);

  const filteredPairs = useMemo(() => {
    return draftPairs.filter((pair) => {
      if (filterMode === 'PAIRED') {
        return pair.slPageNumbers.length > 0 && pair.approvedPageNumbers.length > 0;
      }
      if (filterMode === 'UNMATCHED') {
        return pair.slPageNumbers.length === 0 || pair.approvedPageNumbers.length === 0;
      }
      if (filterMode === 'SPECIAL_LINKS') {
        return pair.pairKind === 'SIMILAR_TO_LINK' || pair.pairKind === 'FLOOR_CHART_LINK';
      }
      return true;
    });
  }, [draftPairs, filterMode]);

  const locked = mapping.locked;

  const updateElevator = (
    elevatorId: string,
    patch: Partial<GadElevatorMappingEntry>
  ) => {
    setDraftElevators((prev) =>
      prev.map((item) => (item.elevatorId === elevatorId ? { ...item, ...patch } : item))
    );
    setDirty(true);
  };

  const updatePair = (pairId: string, updater: (pair: GadSheetPairMapping) => GadSheetPairMapping) => {
    setDraftPairs((prev) => prev.map((p) => (p.pairId === pairId ? updater(p) : p)));
    setDirty(true);
  };

  const handleLinkPage = (pairId: string, side: 'sl' | 'approved', pageNumber: number) => {
    updatePair(pairId, (pair) => {
      const nextSl =
        side === 'sl'
          ? Array.from(new Set([...pair.slPageNumbers, pageNumber])).sort((a, b) => a - b)
          : pair.slPageNumbers;
      const nextApp =
        side === 'approved'
          ? Array.from(new Set([...pair.approvedPageNumbers, pageNumber])).sort((a, b) => a - b)
          : pair.approvedPageNumbers;

      const hasBoth = nextSl.length > 0 && nextApp.length > 0;
      let nextKind = pair.pairKind;
      let nextResolution = pair.resolutionStatus;

      if (hasBoth) {
        if (nextKind === 'UNMATCHED_SL_SHEET' || nextKind === 'UNMATCHED_APPROVED_SHEET') {
          nextKind = 'MANUAL_LINK';
        }
        if (nextResolution === 'FLAGGED_MISSING' || nextResolution === 'PROPOSED') {
          nextResolution = 'CONFIRMED';
        }
      }

      const linkedDisc =
        side === 'sl' ? slDiscoveryMap.get(pageNumber) : approvedDiscoveryMap.get(pageNumber);
      const nextCovered =
        linkedDisc && linkedDisc.elevatorIds.length > 0
          ? Array.from(new Set([...pair.coveredElevators, ...linkedDisc.elevatorIds])).sort()
          : pair.coveredElevators;

      return {
        ...pair,
        slPageNumbers: nextSl,
        approvedPageNumbers: nextApp,
        coveredElevators: nextCovered,
        pairKind: nextKind,
        resolutionStatus: nextResolution,
      };
    });
  };

  const handleUnlinkPage = (pairId: string, side: 'sl' | 'approved', pageNumber: number) => {
    updatePair(pairId, (pair) => {
      const nextSl =
        side === 'sl' ? pair.slPageNumbers.filter((p) => p !== pageNumber) : pair.slPageNumbers;
      const nextApp =
        side === 'approved'
          ? pair.approvedPageNumbers.filter((p) => p !== pageNumber)
          : pair.approvedPageNumbers;

      let nextKind = pair.pairKind;
      let nextResolution = pair.resolutionStatus;
      if (nextSl.length > 0 && nextApp.length === 0) {
        nextKind = 'UNMATCHED_SL_SHEET';
        if (nextResolution === 'CONFIRMED' || nextResolution === 'PROPOSED') {
          nextResolution = 'FLAGGED_MISSING';
        }
      } else if (nextApp.length > 0 && nextSl.length === 0) {
        nextKind = 'UNMATCHED_APPROVED_SHEET';
      }

      const linkedDisc =
        side === 'sl' ? slDiscoveryMap.get(pageNumber) : approvedDiscoveryMap.get(pageNumber);
      const nextCovered =
        linkedDisc && linkedDisc.elevatorIds.length > 0
          ? Array.from(new Set([...pair.coveredElevators, ...linkedDisc.elevatorIds])).sort()
          : pair.coveredElevators;

      return {
        ...pair,
        slPageNumbers: nextSl,
        approvedPageNumbers: nextApp,
        coveredElevators: nextCovered,
        pairKind: nextKind,
        resolutionStatus: nextResolution,
      };
    });
  };

  const handleAddCustomPair = () => {
    const newId = `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const firstSl = slDiscovery[0]?.pageNumber ?? null;
    const newPair: GadSheetPairMapping = {
      pairId: newId,
      pairKind: 'MANUAL_LINK',
      sheetCategory: 'LAYOUT_A_SHEET',
      label: `Custom Sheet Link ${draftPairs.length + 1}`,
      slPageNumbers: firstSl !== null ? [firstSl] : [],
      approvedPageNumbers: [],
      coveredElevators: [],
      resolutionStatus: 'PROPOSED',
      notes: '',
    };
    setDraftPairs((prev) => [...prev, newPair]);
    setFilterMode('ALL');
    setDirty(true);
  };

  const handleDeletePair = (pairId: string) => {
    setDraftPairs((prev) => prev.filter((p) => p.pairId !== pairId));
    setDirty(true);
  };

  return (
    <section style={styles.workbenchCard} aria-label="Interactive Elevator & Sheet Mapping Gate">
      <div style={styles.headerRow}>
        <div>
          <div style={styles.titleLine}>
            <h2 style={styles.heading}>Interactive Elevator &amp; Sheet Mapping Gate (GAD-F6)</h2>
            <span style={locked ? styles.lockedBadge : styles.draftBadge}>
              {locked
                ? `LOCKED v${mapping.version} • READY FOR COMPARISON`
                : `DRAFT PROPOSAL v${mapping.version}${dirty ? ' • UNSAVED EDITS' : ''}`}
            </span>
          </div>
          <p style={styles.subtext}>
            Verify which Supply-Line pages pair against Customer-Approved pages, confirm combined vs.
            split Floor Charts and &quot;Similar To&quot; lifts, and resolve any missing coverage
            before locking the comparison map.
          </p>
        </div>

        <div style={styles.headerActions}>
          <button
            type="button"
            disabled={isSaving || isProposing}
            onClick={() => {
              if (dirty && typeof window !== 'undefined') {
                const confirmed = window.confirm(
                  'Re-proposing mapping will discard your unsaved edits. Continue?'
                );
                if (!confirmed) return;
              }
              onPropose();
            }}
            style={{
              ...styles.secondaryBtn,
              ...(isSaving || isProposing ? { opacity: 0.55, cursor: 'not-allowed' } : {}),
            }}
          >
            {isProposing ? 'Re-Proposing...' : 'Re-Propose Mapping'}
          </button>

          {locked ? (
            <button
              type="button"
              disabled={isSaving || isProposing}
              onClick={() => onSave(draftElevators, draftPairs, false)}
              style={{
                ...styles.unlockBtn,
                ...(isSaving || isProposing ? { opacity: 0.55, cursor: 'not-allowed' } : {}),
              }}
            >
              {isSaving ? 'Unlocking...' : 'Unlock Mapping to Edit'}
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={isSaving || isProposing}
                onClick={handleAddCustomPair}
                style={{
                  ...styles.secondaryBtn,
                  ...(isSaving || isProposing ? { opacity: 0.55, cursor: 'not-allowed' } : {}),
                }}
              >
                + Add Custom Pair
              </button>
              <button
                type="button"
                disabled={isSaving || isProposing}
                onClick={() => onSave(draftElevators, draftPairs, false)}
                style={{
                  ...styles.secondaryBtn,
                  ...(isSaving || isProposing ? { opacity: 0.55, cursor: 'not-allowed' } : {}),
                }}
              >
                {isSaving ? 'Saving...' : 'Save Draft'}
              </button>
              <button
                type="button"
                disabled={isSaving || isProposing}
                onClick={() => onSave(draftElevators, draftPairs, true)}
                style={{
                  ...styles.primaryLockBtn,
                  ...(isSaving || isProposing ? { opacity: 0.55, cursor: 'not-allowed' } : {}),
                }}
              >
                {isSaving ? 'Locking...' : 'Confirm & Lock Mapping →'}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Section A: Elevator Inventory Matrix */}
      <ElevatorInventoryTable
        elevators={draftElevators}
        locked={locked}
        isCadMode={Boolean(project.files.slDwg || project.files.approvedDwg)}
        onUpdateElevator={updateElevator}
      />

      {/* Section B: Sheet-to-Sheet Pairing Cards */}
      <div style={styles.subPanel}>
        <div style={styles.pairsTopBar}>
          <div>
            <h3 style={styles.subHeading}>
              2. Sheet-to-Sheet Pairing Matrix ({draftPairs.length} Entries)
            </h3>
            <div style={styles.kpiStrip}>
              <span style={styles.kpiItem}>{liveCounts.paired} Paired</span>
              <span style={styles.kpiItem}>{liveCounts.special} Similar-To / Floor Charts</span>
              <span
                style={{
                  ...styles.kpiItem,
                  color: liveCounts.flaggedMissing > 0 ? '#B91C1C' : '#047857',
                  fontWeight: 600,
                }}
              >
                {liveCounts.flaggedMissing} Flagged Missing
              </span>
            </div>
          </div>

          <div style={styles.filterTabs}>
            {(
              [
                { id: 'ALL', label: `All (${draftPairs.length})` },
                { id: 'PAIRED', label: `Paired (${liveCounts.paired})` },
                { id: 'UNMATCHED', label: `Unmatched (${liveCounts.unmatched})` },
                { id: 'SPECIAL_LINKS', label: `Floor Charts & Similar (${liveCounts.special})` },
              ] as Array<{ id: PairFilterMode; label: string }>
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilterMode(tab.id)}
                style={{
                  ...styles.filterTabBtn,
                  backgroundColor: filterMode === tab.id ? '#0055D4' : '#F8FAFC',
                  color: filterMode === tab.id ? '#FFFFFF' : '#334155',
                  borderColor: filterMode === tab.id ? '#0055D4' : '#CBD5E1',
                }}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div style={styles.pairsList}>
          {filteredPairs.length === 0 ? (
            <div style={styles.emptyNotice}>
              {draftPairs.length === 0
                ? 'No sheet pair entries exist yet. Click "+ Add Custom Pair" or "Re-Propose Mapping" to build pairs.'
                : 'No sheet pairs match the selected filter tab.'}
            </div>
          ) : (
            filteredPairs.map((pair) => (
              <SheetPairCard
                key={pair.pairId}
                projectId={project.projectId}
                cacheVersion={cacheVersion}
                pair={pair}
                locked={locked}
                slDiscovery={slDiscovery}
                approvedDiscovery={approvedDiscovery}
                slDiscoveryMap={slDiscoveryMap}
                approvedDiscoveryMap={approvedDiscoveryMap}
                slPageCount={project.files.slPdf?.pageCount ?? project.files.slDwg?.sheets?.length ?? 0}
                approvedPageCount={
                  project.files.approvedPdf?.pageCount ??
                  project.files.approvedDwg?.sheets?.length ??
                  0
                }
                availableElevators={draftElevators.map((e) => e.elevatorId)}
                onUpdatePair={updatePair}
                onDeletePair={handleDeletePair}
                onLinkPage={handleLinkPage}
                onUnlinkPage={handleUnlinkPage}
                onPreviewPage={onPreviewPage}
                getThumbnailUrl={getThumbnailUrl}
              />
            ))
          )}
        </div>
      </div>
    </section>
  );
};
