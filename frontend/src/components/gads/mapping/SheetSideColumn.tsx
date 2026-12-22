import React, { useMemo } from 'react';
import { GAD_SUB_VIEW_LABELS } from '../../../constants/gadLabels.js';
import { getGadThumbnailUrl } from '../../../services/gadApi.js';
import type { GadPageDiscovery, GadPdfSlotKey } from '../../../types/gad.js';
import { gadMappingWorkbenchStyles as styles } from './GadMappingWorkbench.styles.js';

function formatPageOptionLabel(disc: GadPageDiscovery): string {
  const codePart = disc.sheetCode ? `${disc.sheetCode} • ` : '';
  const viewPart =
    disc.subViews && disc.subViews.length > 0
      ? ` [${disc.subViews.slice(0, 2).map((sv) => GAD_SUB_VIEW_LABELS[sv] ?? sv).join(', ')}]`
      : '';
  const liftPart = disc.elevatorIds.length > 0 ? disc.elevatorIds.join(', ') : disc.sheetCategory;
  return `Page ${disc.pageNumber} (${codePart}${liftPart}${viewPart})`;
}

export interface SheetSideColumnProps {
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
    variant?: 'raw' | 'normalized'
  ) => void;
  onAddPage: (pageNumber: number) => void;
  onRemovePage: (pageNumber: number) => void;
  getThumbnailUrl?: typeof getGadThumbnailUrl;
}

export const SheetSideColumn: React.FC<SheetSideColumnProps> = ({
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
  getThumbnailUrl = getGadThumbnailUrl,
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
                    src={getThumbnailUrl(projectId, slotKey, pageNum, cacheVersion, 'normalized')}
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
                    <span
                      style={styles.pageLiftTag}
                      title={
                        disc.contractElevatorIds &&
                        disc.contractElevatorIds.length > disc.elevatorIds.length
                          ? `View lifts: ${disc.elevatorIds.join(', ')} | Contract title block: ${disc.contractElevatorIds.join(', ')}`
                          : disc.elevatorIds.join(', ')
                      }
                    >
                      {disc.elevatorIds.join(', ')}
                    </span>
                  )}
                  {disc?.subViews && disc.subViews.length > 0 && (
                    <div
                      style={styles.pageSubViewWrap}
                      title={disc.subViews
                        .map((sv) => GAD_SUB_VIEW_LABELS[sv] ?? sv)
                        .join(', ')}
                    >
                      {disc.subViews.slice(0, 2).map((sv) => (
                        <span key={sv} style={styles.pageSubViewPill}>
                          {GAD_SUB_VIEW_LABELS[sv] ?? sv}
                        </span>
                      ))}
                      {disc.subViews.length > 2 && (
                        <span style={styles.pageSubViewPill}>+{disc.subViews.length - 2}</span>
                      )}
                    </div>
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
