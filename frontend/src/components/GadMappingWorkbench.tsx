import React, { useEffect, useMemo, useState } from 'react';
import {
  GadElevatorMappingEntry,
  GadElevatorMatchStatus,
  GadPageDiscovery,
  GadPairResolutionStatus,
  GadPdfSlotKey,
  GadProjectMapping,
  GadProjectWorkspace,
  GadSheetCategory,
  GadSheetPairKind,
  GadSheetPairMapping,
  getGadThumbnailUrl,
} from '../services/gadApi.js';

export interface GadMappingWorkbenchProps {
  project: GadProjectWorkspace;
  mapping: GadProjectMapping;
  cacheVersion: string;
  isSaving: boolean;
  isProposing: boolean;
  onPreviewPage: (
    slotKey: GadPdfSlotKey,
    pageNumber: number,
    variant: 'raw' | 'normalized'
  ) => void;
  onPropose: () => void;
  onSave: (
    elevators: GadElevatorMappingEntry[],
    sheetPairs: GadSheetPairMapping[],
    lock: boolean
  ) => void;
}

type PairFilterMode = 'ALL' | 'PAIRED' | 'UNMATCHED' | 'SPECIAL_LINKS';

const ELEVATOR_STATUS_STYLE: Record<
  GadElevatorMatchStatus,
  { label: string; bg: string; color: string; border: string }
> = {
  MATCHED: { label: 'Matched', bg: '#ECFDF5', color: '#047857', border: '#A7F3D0' },
  SL_ONLY: { label: 'SL Only', bg: '#FEF2F2', color: '#B91C1C', border: '#FECACA' },
  APPROVED_ONLY: {
    label: 'Approved Only',
    bg: '#EFF6FF',
    color: '#1D4ED8',
    border: '#BFDBFE',
  },
};

const PAIR_KIND_BADGE: Record<
  GadSheetPairKind,
  { label: string; bg: string; color: string; border: string }
> = {
  EXACT_MATCH: { label: 'Exact Match', bg: '#ECFDF5', color: '#047857', border: '#A7F3D0' },
  SIMILAR_TO_LINK: {
    label: 'Similar-To Link',
    bg: '#EFF6FF',
    color: '#1D4ED8',
    border: '#BFDBFE',
  },
  FLOOR_CHART_LINK: {
    label: 'Floor Chart Link',
    bg: '#F5F3FF',
    color: '#6D28D9',
    border: '#DDD6FE',
  },
  UNMATCHED_SL_SHEET: {
    label: 'Unmatched SL',
    bg: '#FEF2F2',
    color: '#B91C1C',
    border: '#FECACA',
  },
  UNMATCHED_APPROVED_SHEET: {
    label: 'Approved Only',
    bg: '#FFFBEB',
    color: '#B45309',
    border: '#FDE68A',
  },
  MANUAL_LINK: {
    label: 'Manual Link',
    bg: '#ECFEFF',
    color: '#0E7490',
    border: '#A5F3FC',
  },
};

const SHEET_CATEGORY_OPTIONS: Array<{ value: GadSheetCategory; label: string }> = [
  { value: 'G_SHEET', label: 'G-Sheet' },
  { value: 'I_SHEET', label: 'I-Sheet' },
  { value: 'LAYOUT_A_SHEET', label: 'A-Layout' },
  { value: 'LAYOUT_B_SHEET', label: 'B-Layout' },
  { value: 'FLOOR_CHART', label: 'Floor Chart' },
  { value: 'LANDING_DRAWING', label: 'L-Landing' },
  { value: 'CAR_INTERIOR_DRAWING', label: 'M-Car Interior' },
  { value: 'COP_DRAWING', label: 'S-COP' },
  { value: 'UNKNOWN_NEEDS_REVIEW', label: 'Needs Review' },
];

const RESOLUTION_OPTIONS: Array<{ value: GadPairResolutionStatus; label: string }> = [
  { value: 'PROPOSED', label: 'Proposed Pair' },
  { value: 'CONFIRMED', label: 'Confirmed Match' },
  { value: 'FLAGGED_MISSING', label: 'Flag Missing Coverage' },
  { value: 'INTENTIONALLY_OMITTED', label: 'Intentionally Omitted' },
];

function formatPageOptionLabel(disc: GadPageDiscovery): string {
  const codePart = disc.sheetCode ? `${disc.sheetCode} • ` : '';
  const liftPart = disc.elevatorIds.length > 0 ? disc.elevatorIds.join(', ') : disc.sheetCategory;
  return `Page ${disc.pageNumber} (${codePart}${liftPart})`;
}

interface SheetSideColumnProps {
  projectId: string;
  slotKey: GadPdfSlotKey;
  sideLabel: string;
  cacheVersion: string;
  selectedPages: number[];
  discoveryMap: Map<number, GadPageDiscovery>;
  availablePages: GadPageDiscovery[];
  fallbackMaxPage: number;
  locked: boolean;
  onPreviewPage: (
    slotKey: GadPdfSlotKey,
    pageNumber: number,
    variant: 'raw' | 'normalized'
  ) => void;
  onAddPage: (pageNumber: number) => void;
  onRemovePage: (pageNumber: number) => void;
}

const SheetSideColumn: React.FC<SheetSideColumnProps> = ({
  projectId,
  slotKey,
  sideLabel,
  cacheVersion,
  selectedPages,
  discoveryMap,
  availablePages,
  fallbackMaxPage,
  locked,
  onPreviewPage,
  onAddPage,
  onRemovePage,
}) => {
  const selectablePages = useMemo(() => {
    const selectedSet = new Set(selectedPages);
    if (availablePages.length > 0) {
      return availablePages
        .filter((d) => !selectedSet.has(d.pageNumber))
        .map((d) => ({ pageNumber: d.pageNumber, label: formatPageOptionLabel(d) }));
    }
    const items: Array<{ pageNumber: number; label: string }> = [];
    for (let p = 1; p <= fallbackMaxPage; p += 1) {
      if (!selectedSet.has(p)) {
        items.push({ pageNumber: p, label: `Page ${p}` });
      }
    }
    return items;
  }, [availablePages, fallbackMaxPage, selectedPages]);

  return (
    <div style={styles.sideCol}>
      <div style={styles.sideHeader}>{sideLabel}</div>

      {selectedPages.length === 0 ? (
        <div style={styles.emptySideBox}>No {sideLabel.toLowerCase()} page linked</div>
      ) : (
        <div style={styles.thumbStrip}>
          {selectedPages.map((pageNum) => {
            const disc = discoveryMap.get(pageNum);
            return (
              <div key={pageNum} style={styles.pageTile}>
                <button
                  type="button"
                  style={styles.pageThumbBtn}
                  onClick={() => onPreviewPage(slotKey, pageNum, 'normalized')}
                  title={`Click to inspect ${sideLabel} Page ${pageNum} full screen`}
                >
                  <img
                    src={getGadThumbnailUrl(projectId, slotKey, pageNum, cacheVersion, 'normalized')}
                    alt={`${sideLabel} Page ${pageNum}`}
                    style={styles.pageThumbImg}
                    loading="lazy"
                  />
                </button>
                <div style={styles.pageTileMeta}>
                  <span style={styles.pageNumTag}>
                    p{pageNum}
                    {disc?.sheetCode ? ` • ${disc.sheetCode}` : ''}
                  </span>
                  {disc?.elevatorIds && disc.elevatorIds.length > 0 && (
                    <span style={styles.pageLiftTag}>{disc.elevatorIds.join(', ')}</span>
                  )}
                  {!locked && (
                    <button
                      type="button"
                      style={styles.removePageBtn}
                      onClick={() => onRemovePage(pageNum)}
                      aria-label={`Remove ${sideLabel} page ${pageNum}`}
                    >
                      Remove
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {!locked && selectablePages.length > 0 && (
        <select
          aria-label={`Link ${sideLabel} page`}
          value=""
          onChange={(e) => {
            const num = Number(e.target.value);
            if (Number.isInteger(num) && num > 0) {
              onAddPage(num);
            }
          }}
          style={styles.selectInput}
        >
          <option value="">+ Link {sideLabel} page...</option>
          {selectablePages.map((opt) => (
            <option key={opt.pageNumber} value={opt.pageNumber}>
              {opt.label}
            </option>
          ))}
        </select>
      )}
    </div>
  );
};

export const GadMappingWorkbench: React.FC<GadMappingWorkbenchProps> = ({
  project,
  mapping,
  cacheVersion,
  isSaving,
  isProposing,
  onPreviewPage,
  onPropose,
  onSave,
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

  const slDiscovery = project.files.slPdf?.discovery ?? [];
  const approvedDiscovery = project.files.approvedPdf?.discovery ?? [];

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

      return {
        ...pair,
        slPageNumbers: nextSl,
        approvedPageNumbers: nextApp,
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

      return {
        ...pair,
        slPageNumbers: nextSl,
        approvedPageNumbers: nextApp,
        pairKind: nextKind,
        resolutionStatus: nextResolution,
      };
    });
  };

  const handleAddCustomPair = () => {
    const newId = `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const firstSl = slDiscovery[0]?.pageNumber ?? 1;
    const newPair: GadSheetPairMapping = {
      pairId: newId,
      pairKind: 'MANUAL_LINK',
      sheetCategory: 'LAYOUT_A_SHEET',
      label: `Custom Sheet Link ${draftPairs.length + 1}`,
      slPageNumbers: firstSl ? [firstSl] : [],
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
            <h2 style={styles.heading}>Interactive Elevator & Sheet Mapping Gate (GAD-F6)</h2>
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
            onClick={onPropose}
            style={styles.secondaryBtn}
          >
            {isProposing ? 'Re-Proposing...' : 'Re-Propose Mapping'}
          </button>

          {locked ? (
            <button
              type="button"
              disabled={isSaving || isProposing}
              onClick={() => onSave(draftElevators, draftPairs, false)}
              style={styles.unlockBtn}
            >
              {isSaving ? 'Unlocking...' : 'Unlock Mapping to Edit'}
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={isSaving}
                onClick={handleAddCustomPair}
                style={styles.secondaryBtn}
              >
                + Add Custom Pair
              </button>
              <button
                type="button"
                disabled={isSaving}
                onClick={() => onSave(draftElevators, draftPairs, false)}
                style={styles.secondaryBtn}
              >
                {isSaving ? 'Saving...' : 'Save Draft'}
              </button>
              <button
                type="button"
                disabled={isSaving}
                onClick={() => onSave(draftElevators, draftPairs, true)}
                style={styles.primaryLockBtn}
              >
                {isSaving ? 'Locking...' : 'Confirm & Lock Mapping →'}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Section A: Elevator Inventory Matrix */}
      <div style={styles.subPanel}>
        <div style={styles.subPanelHeader}>
          <h3 style={styles.subHeading}>
            1. Elevator Inventory & &quot;Similar To&quot; Matrix ({draftElevators.length} Lifts)
          </h3>
          <span style={styles.subHint}>
            Cross-check elevator presence between Supply-Line and Approved PDFs.
          </span>
        </div>

        {draftElevators.length === 0 ? (
          <div style={styles.emptyNotice}>
            No elevator IDs were detected automatically. Sheets can still be paired manually below.
          </div>
        ) : (
          <div style={styles.tableWrap}>
            <table style={styles.table}>
              <thead>
                <tr>
                  <th style={styles.th}>Elevator ID</th>
                  <th style={styles.th}>Supply-Line</th>
                  <th style={styles.th}>Customer-Approved</th>
                  <th style={styles.th}>Match Status</th>
                  <th style={styles.th}>Similar To Lift</th>
                  <th style={styles.th}>Notes</th>
                </tr>
              </thead>
              <tbody>
                {draftElevators.map((elev) => {
                  const badge = ELEVATOR_STATUS_STYLE[elev.status];
                  const otherLifts = draftElevators.filter(
                    (o) => o.elevatorId !== elev.elevatorId
                  );
                  return (
                    <tr key={elev.elevatorId} style={styles.tr}>
                      <td style={styles.tdBold}>{elev.elevatorId}</td>
                      <td style={styles.td}>
                        {elev.inSl ? '✓ Present' : '— Missing'}
                      </td>
                      <td style={styles.td}>
                        {elev.inApproved ? '✓ Present' : '— Missing'}
                      </td>
                      <td style={styles.td}>
                        <span
                          style={{
                            ...styles.inlinePill,
                            backgroundColor: badge.bg,
                            color: badge.color,
                            borderColor: badge.border,
                          }}
                        >
                          {badge.label}
                        </span>
                      </td>
                      <td style={styles.td}>
                        <select
                          aria-label={`Similar To lift for ${elev.elevatorId}`}
                          disabled={locked}
                          value={elev.similarToElevatorId ?? ''}
                          onChange={(e) =>
                            updateElevator(elev.elevatorId, {
                              similarToElevatorId: e.target.value || null,
                            })
                          }
                          style={styles.selectInput}
                        >
                          <option value="">Independent / Own Sheet</option>
                          {otherLifts.map((other) => (
                            <option key={other.elevatorId} value={other.elevatorId}>
                              Similar to {other.elevatorId}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td style={styles.td}>
                        <input
                          type="text"
                          disabled={locked}
                          value={elev.notes}
                          placeholder="Optional engineering note..."
                          onChange={(e) =>
                            updateElevator(elev.elevatorId, { notes: e.target.value })
                          }
                          style={styles.textInput}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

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
          {filteredPairs.map((pair) => {
            const kindStyle = PAIR_KIND_BADGE[pair.pairKind];
            const isFlaggedMissing = pair.resolutionStatus === 'FLAGGED_MISSING';
            return (
              <div
                key={pair.pairId}
                style={{
                  ...styles.pairCard,
                  borderColor: isFlaggedMissing ? '#FCA5A5' : '#E2E8F0',
                  backgroundColor: isFlaggedMissing ? '#FFFDFD' : '#FFFFFF',
                }}
              >
                <div style={styles.pairControlsCol}>
                  <div style={styles.pairBadgeRow}>
                    <span
                      style={{
                        ...styles.inlinePill,
                        backgroundColor: kindStyle.bg,
                        color: kindStyle.color,
                        borderColor: kindStyle.border,
                      }}
                    >
                      {kindStyle.label}
                    </span>
                    {!locked && (
                      <button
                        type="button"
                        onClick={() => handleDeletePair(pair.pairId)}
                        style={styles.deletePairBtn}
                      >
                        Remove Row
                      </button>
                    )}
                  </div>

                  <input
                    type="text"
                    disabled={locked}
                    aria-label={`Pair label for ${pair.pairId}`}
                    value={pair.label}
                    onChange={(e) =>
                      updatePair(pair.pairId, (p) => ({ ...p, label: e.target.value }))
                    }
                    style={styles.pairLabelInput}
                  />

                  <div style={styles.pairFieldRow}>
                    <label style={styles.fieldLabel}>
                      Category
                      <select
                        disabled={locked}
                        value={pair.sheetCategory}
                        onChange={(e) =>
                          updatePair(pair.pairId, (p) => ({
                            ...p,
                            sheetCategory: e.target.value as GadSheetCategory,
                          }))
                        }
                        style={styles.selectInput}
                      >
                        {SHEET_CATEGORY_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label style={styles.fieldLabel}>
                      Resolution
                      <select
                        aria-label={`Resolution for ${pair.label}`}
                        disabled={locked}
                        value={pair.resolutionStatus}
                        onChange={(e) =>
                          updatePair(pair.pairId, (p) => ({
                            ...p,
                            resolutionStatus: e.target.value as GadPairResolutionStatus,
                          }))
                        }
                        style={styles.selectInput}
                      >
                        {RESOLUTION_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <input
                    type="text"
                    disabled={locked}
                    value={pair.notes}
                    placeholder="Mapping rationale or missing-sheet note..."
                    onChange={(e) =>
                      updatePair(pair.pairId, (p) => ({ ...p, notes: e.target.value }))
                    }
                    style={styles.textInput}
                  />

                  {isFlaggedMissing && (
                    <div style={styles.missingWarningBox}>
                      <span>
                        No Customer-Approved sheet linked. Link an Approved page or mark Omitted.
                      </span>
                      {!locked && (
                        <button
                          type="button"
                          onClick={() =>
                            updatePair(pair.pairId, (p) => ({
                              ...p,
                              resolutionStatus: 'INTENTIONALLY_OMITTED',
                            }))
                          }
                          style={styles.markOmittedBtn}
                        >
                          Mark Intentionally Omitted
                        </button>
                      )}
                    </div>
                  )}
                </div>

                <SheetSideColumn
                  projectId={project.projectId}
                  slotKey="sl"
                  sideLabel="Supply-Line"
                  cacheVersion={cacheVersion}
                  selectedPages={pair.slPageNumbers}
                  discoveryMap={slDiscoveryMap}
                  availablePages={slDiscovery}
                  fallbackMaxPage={project.files.slPdf?.pageCount ?? 0}
                  locked={locked}
                  onPreviewPage={onPreviewPage}
                  onAddPage={(pageNum) => handleLinkPage(pair.pairId, 'sl', pageNum)}
                  onRemovePage={(pageNum) => handleUnlinkPage(pair.pairId, 'sl', pageNum)}
                />

                <SheetSideColumn
                  projectId={project.projectId}
                  slotKey="approved"
                  sideLabel="Customer-Approved"
                  cacheVersion={cacheVersion}
                  selectedPages={pair.approvedPageNumbers}
                  discoveryMap={approvedDiscoveryMap}
                  availablePages={approvedDiscovery}
                  fallbackMaxPage={project.files.approvedPdf?.pageCount ?? 0}
                  locked={locked}
                  onPreviewPage={onPreviewPage}
                  onAddPage={(pageNum) => handleLinkPage(pair.pairId, 'approved', pageNum)}
                  onRemovePage={(pageNum) => handleUnlinkPage(pair.pairId, 'approved', pageNum)}
                />
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
};

const styles: Record<string, React.CSSProperties> = {
  workbenchCard: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #CBD5E1',
    borderRadius: 12,
    padding: 20,
    marginBottom: 20,
    boxShadow: '0 2px 10px rgba(15, 23, 42, 0.04)',
  },
  headerRow: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 16,
    flexWrap: 'wrap',
    paddingBottom: 16,
    borderBottom: '1px solid #E2E8F0',
    marginBottom: 16,
  },
  titleLine: {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    flexWrap: 'wrap',
    marginBottom: 6,
  },
  heading: {
    margin: 0,
    fontSize: 18,
    fontWeight: 700,
    color: '#0F172A',
  },
  lockedBadge: {
    fontSize: 11,
    fontWeight: 700,
    padding: '3px 10px',
    borderRadius: 999,
    backgroundColor: '#ECFDF5',
    color: '#047857',
    border: '1px solid #A7F3D0',
  },
  draftBadge: {
    fontSize: 11,
    fontWeight: 700,
    padding: '3px 10px',
    borderRadius: 999,
    backgroundColor: '#FFFBEB',
    color: '#B45309',
    border: '1px solid #FDE68A',
  },
  subtext: {
    margin: 0,
    fontSize: 13,
    color: '#475569',
    maxWidth: 760,
  },
  headerActions: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },
  secondaryBtn: {
    padding: '8px 14px',
    borderRadius: 8,
    border: '1px solid #CBD5E1',
    backgroundColor: '#FFFFFF',
    color: '#1E293B',
    fontSize: 13,
    fontWeight: 600,
    cursor: 'pointer',
  },
  unlockBtn: {
    padding: '8px 14px',
    borderRadius: 8,
    border: '1px solid #F59E0B',
    backgroundColor: '#FFFBEB',
    color: '#92400E',
    fontSize: 13,
    fontWeight: 600,
    cursor: 'pointer',
  },
  primaryLockBtn: {
    padding: '8px 16px',
    borderRadius: 8,
    border: 'none',
    backgroundColor: '#059669',
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: 700,
    cursor: 'pointer',
  },
  subPanel: {
    marginTop: 16,
  },
  subPanelHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 10,
  },
  subHeading: {
    margin: 0,
    fontSize: 14,
    fontWeight: 700,
    color: '#1E293B',
  },
  subHint: {
    fontSize: 12,
    color: '#64748B',
  },
  emptyNotice: {
    padding: 12,
    borderRadius: 8,
    backgroundColor: '#F8FAFC',
    border: '1px dashed #CBD5E1',
    fontSize: 13,
    color: '#475569',
  },
  tableWrap: {
    overflowX: 'auto',
    border: '1px solid #E2E8F0',
    borderRadius: 8,
  },
  table: {
    width: '100%',
    borderCollapse: 'collapse',
    fontSize: 13,
  },
  th: {
    textAlign: 'left',
    padding: '8px 10px',
    backgroundColor: '#F8FAFC',
    color: '#475569',
    fontWeight: 600,
    fontSize: 12,
    borderBottom: '1px solid #E2E8F0',
  },
  tr: {
    borderBottom: '1px solid #F1F5F9',
  },
  td: {
    padding: '8px 10px',
    color: '#334155',
    verticalAlign: 'middle',
  },
  tdBold: {
    padding: '8px 10px',
    fontWeight: 700,
    color: '#0F172A',
    verticalAlign: 'middle',
  },
  inlinePill: {
    display: 'inline-block',
    fontSize: 11,
    fontWeight: 700,
    padding: '2px 8px',
    borderRadius: 999,
    border: '1px solid transparent',
  },
  pairsTopBar: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 10,
    marginBottom: 12,
    marginTop: 18,
  },
  kpiStrip: {
    display: 'flex',
    gap: 14,
    marginTop: 4,
    fontSize: 12,
    color: '#475569',
  },
  kpiItem: {
    display: 'inline-block',
  },
  filterTabs: {
    display: 'flex',
    gap: 6,
    flexWrap: 'wrap',
  },
  filterTabBtn: {
    padding: '6px 11px',
    borderRadius: 8,
    border: '1px solid #CBD5E1',
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
  },
  pairsList: {
    display: 'flex',
    flexDirection: 'column',
    gap: 12,
  },
  pairCard: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
    gap: 14,
    padding: 14,
    borderRadius: 10,
    border: '1px solid #E2E8F0',
  },
  pairControlsCol: {
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
  },
  pairBadgeRow: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  deletePairBtn: {
    border: 'none',
    background: 'none',
    color: '#DC2626',
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
    padding: 0,
  },
  pairLabelInput: {
    width: '100%',
    padding: '6px 9px',
    borderRadius: 6,
    border: '1px solid #CBD5E1',
    fontSize: 13,
    fontWeight: 600,
    color: '#0F172A',
    boxSizing: 'border-box',
  },
  pairFieldRow: {
    display: 'grid',
    gridTemplateColumns: '1fr 1fr',
    gap: 8,
  },
  fieldLabel: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    fontSize: 11,
    fontWeight: 600,
    color: '#475569',
  },
  selectInput: {
    width: '100%',
    padding: '6px 8px',
    borderRadius: 6,
    border: '1px solid #CBD5E1',
    fontSize: 12,
    backgroundColor: '#FFFFFF',
    color: '#0F172A',
    boxSizing: 'border-box',
  },
  textInput: {
    width: '100%',
    padding: '6px 8px',
    borderRadius: 6,
    border: '1px solid #CBD5E1',
    fontSize: 12,
    color: '#334155',
    boxSizing: 'border-box',
  },
  missingWarningBox: {
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    padding: 8,
    borderRadius: 6,
    backgroundColor: '#FEF2F2',
    border: '1px solid #FECACA',
    fontSize: 11,
    color: '#991B1B',
  },
  markOmittedBtn: {
    alignSelf: 'flex-start',
    padding: '4px 9px',
    borderRadius: 6,
    border: '1px solid #F59E0B',
    backgroundColor: '#FFFBEB',
    color: '#92400E',
    fontSize: 11,
    fontWeight: 700,
    cursor: 'pointer',
  },
  sideCol: {
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    backgroundColor: '#F8FAFC',
    border: '1px solid #E2E8F0',
    borderRadius: 8,
    padding: 10,
  },
  sideHeader: {
    fontSize: 11,
    fontWeight: 700,
    textTransform: 'uppercase',
    letterSpacing: '0.04em',
    color: '#475569',
  },
  emptySideBox: {
    padding: 14,
    borderRadius: 6,
    border: '1px dashed #CBD5E1',
    fontSize: 12,
    color: '#64748B',
    textAlign: 'center',
  },
  thumbStrip: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 8,
  },
  pageTile: {
    display: 'flex',
    flexDirection: 'column',
    width: 118,
    borderRadius: 6,
    border: '1px solid #CBD5E1',
    backgroundColor: '#FFFFFF',
    overflow: 'hidden',
  },
  pageThumbBtn: {
    border: 'none',
    padding: 0,
    backgroundColor: '#F1F5F9',
    cursor: 'pointer',
    height: 82,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pageThumbImg: {
    width: '100%',
    height: '100%',
    objectFit: 'contain',
  },
  pageTileMeta: {
    display: 'flex',
    flexDirection: 'column',
    gap: 3,
    padding: '5px 6px',
    borderTop: '1px solid #E2E8F0',
  },
  pageNumTag: {
    fontSize: 11,
    fontWeight: 700,
    color: '#0F172A',
  },
  pageLiftTag: {
    fontSize: 10,
    color: '#475569',
  },
  removePageBtn: {
    marginTop: 2,
    border: '1px solid #FECACA',
    backgroundColor: '#FEF2F2',
    color: '#B91C1C',
    borderRadius: 4,
    fontSize: 10,
    fontWeight: 600,
    padding: '2px 5px',
    cursor: 'pointer',
  },
};
