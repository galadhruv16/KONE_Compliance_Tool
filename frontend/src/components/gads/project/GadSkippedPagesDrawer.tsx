import React from 'react';
import { getGadThumbnailUrl } from '../../../services/gadApi.js';
import {
  GadPageTriageState,
  GadPdfSlot,
  GadPdfSlotKey,
} from '../../../types/gad.js';
import { gadProjectDetailStyles as styles } from './GadProjectDetail.styles.js';

export interface SkippedPageEntry {
  slot: GadPdfSlot;
  slotKey: GadPdfSlotKey;
  slotLabel: string;
  triage: GadPageTriageState;
}

interface GadSkippedPagesDrawerProps {
  projectId: string;
  cacheVersion: string;
  skippedEntries: SkippedPageEntry[];
  isBusy: boolean;
  onPreviewPage: (slotKey: GadPdfSlotKey, pageNumber: number) => void;
  onRestorePage: (slot: GadPdfSlot, pageNumber: number) => void;
}

export const GadSkippedPagesDrawer: React.FC<GadSkippedPagesDrawerProps> = ({
  projectId,
  cacheVersion,
  skippedEntries,
  isBusy,
  onPreviewPage,
  onRestorePage,
}) => (
  <section style={styles.skippedDrawer}>
    <div style={styles.skippedHeader}>
      <div>
        <h3 style={styles.skippedTitle}>
          Skipped Non-Drawing &amp; Admin Pages ({skippedEntries.length})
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
          <div key={`${slot}-${triage.pageNumber}`} style={styles.skippedItemCard}>
            <button
              type="button"
              style={styles.skippedThumbBtn}
              onClick={() => onPreviewPage(slotKey, triage.pageNumber)}
            >
              <img
                src={getGadThumbnailUrl(
                  projectId,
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
                disabled={isBusy}
                style={styles.restoreBtn}
                onClick={() => onRestorePage(slot, triage.pageNumber)}
              >
                Include as Drawing
              </button>
            </div>
          </div>
        ))}
      </div>
    )}
  </section>
);
