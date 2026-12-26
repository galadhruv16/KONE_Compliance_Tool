import React from 'react';
import { SHEET_CATEGORY_OPTIONS } from '../../../constants/gadLabels.js';
import type { getGadThumbnailUrl } from '../../../services/gadApi.js';
import type {
  GadPageDiscovery,
  GadPairResolutionStatus,
  GadPdfSlotKey,
  GadSheetCategory,
  GadSheetPairKind,
  GadSheetPairMapping,
} from '../../../types/gad.js';
import { gadMappingWorkbenchStyles as styles } from './GadMappingWorkbench.styles.js';
import { SheetSideColumn } from './SheetSideColumn.js';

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

const RESOLUTION_OPTIONS: Array<{ value: GadPairResolutionStatus; label: string }> = [
  { value: 'PROPOSED', label: 'Proposed Pair' },
  { value: 'CONFIRMED', label: 'Confirmed Match' },
  { value: 'FLAGGED_MISSING', label: 'Flag Missing Coverage' },
  { value: 'INTENTIONALLY_OMITTED', label: 'Intentionally Omitted' },
];

export interface SheetPairCardProps {
  projectId: string;
  cacheVersion: string;
  pair: GadSheetPairMapping;
  locked: boolean;
  slDiscovery: GadPageDiscovery[];
  approvedDiscovery: GadPageDiscovery[];
  slDiscoveryMap: Map<number, GadPageDiscovery>;
  approvedDiscoveryMap: Map<number, GadPageDiscovery>;
  slPageCount: number;
  approvedPageCount: number;
  availableElevators?: string[];
  onUpdatePair: (pairId: string, updater: (pair: GadSheetPairMapping) => GadSheetPairMapping) => void;
  onDeletePair: (pairId: string) => void;
  onLinkPage: (pairId: string, side: 'sl' | 'approved', pageNumber: number) => void;
  onUnlinkPage: (pairId: string, side: 'sl' | 'approved', pageNumber: number) => void;
  onPreviewPage: (
    slotKey: GadPdfSlotKey,
    pageNumber: number,
    variant?: 'raw' | 'normalized'
  ) => void;
  getThumbnailUrl?: typeof getGadThumbnailUrl;
}

export const SheetPairCard: React.FC<SheetPairCardProps> = ({
  projectId,
  cacheVersion,
  pair,
  locked,
  slDiscovery,
  approvedDiscovery,
  slDiscoveryMap,
  approvedDiscoveryMap,
  slPageCount,
  approvedPageCount,
  availableElevators = [],
  onUpdatePair,
  onDeletePair,
  onLinkPage,
  onUnlinkPage,
  onPreviewPage,
  getThumbnailUrl,
}) => {
  const kindStyle = PAIR_KIND_BADGE[pair.pairKind];
  const isFlaggedMissing = pair.resolutionStatus === 'FLAGGED_MISSING';

  return (
    <div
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
              onClick={() => onDeletePair(pair.pairId)}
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
          onChange={(e) => onUpdatePair(pair.pairId, (p) => ({ ...p, label: e.target.value }))}
          style={styles.pairLabelInput}
        />

        <div style={styles.pairFieldRow}>
          <label style={styles.fieldLabel}>
            Category
            <select
              disabled={locked}
              value={pair.sheetCategory}
              onChange={(e) =>
                onUpdatePair(pair.pairId, (p) => ({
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
                onUpdatePair(pair.pairId, (p) => ({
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
          onChange={(e) => onUpdatePair(pair.pairId, (p) => ({ ...p, notes: e.target.value }))}
          style={styles.textInput}
        />

        {availableElevators.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', alignItems: 'center' }}>
            <span style={{ fontSize: '11px', fontWeight: 600, color: '#64748B', marginRight: '4px' }}>
              Elevators:
            </span>
            {availableElevators.map((elevId) => {
              const checked = pair.coveredElevators.includes(elevId);
              return (
                <button
                  key={elevId}
                  type="button"
                  disabled={locked}
                  aria-pressed={checked}
                  onClick={() =>
                    onUpdatePair(pair.pairId, (p) => ({
                      ...p,
                      coveredElevators: checked
                        ? p.coveredElevators.filter((id) => id !== elevId)
                        : Array.from(new Set([...p.coveredElevators, elevId])).sort(),
                    }))
                  }
                  style={{
                    fontSize: '11px',
                    fontWeight: 600,
                    padding: '2px 7px',
                    borderRadius: '999px',
                    border: checked ? '1px solid #0055D4' : '1px solid #CBD5E1',
                    backgroundColor: checked ? '#EFF6FF' : '#F8FAFC',
                    color: checked ? '#1D4ED8' : '#475569',
                    cursor: locked ? 'not-allowed' : 'pointer',
                  }}
                >
                  {elevId}
                </button>
              );
            })}
          </div>
        )}

        {isFlaggedMissing && (
          <div style={styles.missingWarningBox}>
            <span>
              {pair.slPageNumbers.length === 0 && pair.approvedPageNumbers.length > 0
                ? 'No Supply-Line sheet linked. Link an SL page or mark Omitted.'
                : pair.approvedPageNumbers.length === 0 && pair.slPageNumbers.length > 0
                  ? 'No Customer-Approved sheet linked. Link an Approved page or mark Omitted.'
                  : 'Missing sheet coverage flagged. Link the missing page or mark Omitted.'}
            </span>
            {!locked && (
              <button
                type="button"
                onClick={() =>
                  onUpdatePair(pair.pairId, (p) => ({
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
        projectId={projectId}
        slotKey="sl"
        sideLabel="Supply-Line"
        cacheVersion={cacheVersion}
        selectedPages={pair.slPageNumbers}
        discoveryMap={slDiscoveryMap}
        availablePages={slDiscovery}
        fallbackMaxPage={slPageCount}
        locked={locked}
        onPreviewPage={onPreviewPage}
        onAddPage={(pageNum) => onLinkPage(pair.pairId, 'sl', pageNum)}
        onRemovePage={(pageNum) => onUnlinkPage(pair.pairId, 'sl', pageNum)}
        getThumbnailUrl={getThumbnailUrl}
      />

      <SheetSideColumn
        projectId={projectId}
        slotKey="approved"
        sideLabel="Customer-Approved"
        cacheVersion={cacheVersion}
        selectedPages={pair.approvedPageNumbers}
        discoveryMap={approvedDiscoveryMap}
        availablePages={approvedDiscovery}
        fallbackMaxPage={approvedPageCount}
        locked={locked}
        onPreviewPage={onPreviewPage}
        onAddPage={(pageNum) => onLinkPage(pair.pairId, 'approved', pageNum)}
        onRemovePage={(pageNum) => onUnlinkPage(pair.pairId, 'approved', pageNum)}
        getThumbnailUrl={getThumbnailUrl}
      />
    </div>
  );
};
