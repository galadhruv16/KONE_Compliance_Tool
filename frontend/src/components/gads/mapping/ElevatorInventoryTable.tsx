import React from 'react';
import type { GadElevatorMappingEntry, GadElevatorMatchStatus } from '../../../types/gad.js';
import { gadMappingWorkbenchStyles as styles } from './GadMappingWorkbench.styles.js';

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

const MISSING_IN_BOTH_STYLE = {
  label: 'Missing in Both',
  bg: '#FFFBEB',
  color: '#B45309',
  border: '#FDE68A',
};

export interface ElevatorInventoryTableProps {
  elevators: GadElevatorMappingEntry[];
  locked: boolean;
  isCadMode?: boolean;
  onUpdateElevator: (elevatorId: string, patch: Partial<GadElevatorMappingEntry>) => void;
}

export const ElevatorInventoryTable: React.FC<ElevatorInventoryTableProps> = ({
  elevators,
  locked,
  isCadMode = false,
  onUpdateElevator,
}) => (
  <div style={styles.subPanel}>
    <div style={styles.subPanelHeader}>
      <h3 style={styles.subHeading}>
        1. Elevator Inventory &amp; &quot;Similar To&quot; Matrix ({elevators.length} Lifts)
      </h3>
      <span style={styles.subHint}>
        {isCadMode
          ? 'Cross-check elevator presence between Supply-Line and Approved CAD sheets.'
          : 'Cross-check elevator presence between Supply-Line and Approved PDFs.'}
      </span>
    </div>

    {elevators.length === 0 ? (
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
            {elevators.map((elev) => {
              const badge =
                !elev.inSl && !elev.inApproved
                  ? MISSING_IN_BOTH_STYLE
                  : ELEVATOR_STATUS_STYLE[elev.status];
              const otherLifts = elevators.filter((o) => o.elevatorId !== elev.elevatorId);
              return (
                <tr key={elev.elevatorId} style={styles.tr}>
                  <td style={styles.tdBold}>{elev.elevatorId}</td>
                  <td style={styles.td}>{elev.inSl ? '✓ Present' : '— Missing'}</td>
                  <td style={styles.td}>{elev.inApproved ? '✓ Present' : '— Missing'}</td>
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
                        onUpdateElevator(elev.elevatorId, {
                          similarToElevatorId: e.target.value || null,
                        })
                      }
                      style={styles.selectInput}
                    >
                      <option value="">Independent / Own Sheet</option>
                      {otherLifts
                        .filter((other) => {
                          // Prevent circular Similar-To chains (e.g. L1 -> L2 -> L1).
                          const seen = new Set<string>([elev.elevatorId]);
                          let curr: string | null = other.elevatorId;
                          while (curr) {
                            if (seen.has(curr)) return false;
                            seen.add(curr);
                            const node = elevators.find((e) => e.elevatorId === curr);
                            curr = node?.similarToElevatorId ?? null;
                          }
                          return true;
                        })
                        .map((other) => (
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
                      onChange={(e) => onUpdateElevator(elev.elevatorId, { notes: e.target.value })}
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
);
