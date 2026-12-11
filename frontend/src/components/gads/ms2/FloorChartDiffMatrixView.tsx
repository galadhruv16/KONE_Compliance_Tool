import React from 'react';
import type { GadElevatorFloorDiffMatrix } from '../../../types/gad.js';
import { gadMs2DashboardStyles as styles } from './GadMs2Dashboard.styles.js';

export interface FloorChartDiffMatrixViewProps {
  matrices: GadElevatorFloorDiffMatrix[];
  selectedElevatorId: string;
  onSelectElevator: (elevatorId: string) => void;
}

export const FloorChartDiffMatrixView: React.FC<FloorChartDiffMatrixViewProps> = ({
  matrices,
  selectedElevatorId,
  onSelectElevator,
}) => {
  if (matrices.length === 0) {
    return (
      <div style={styles.emptyState}>
        No floor-chart matrices were extracted for this project.
      </div>
    );
  }

  const activeMatrix =
    matrices.find((m) => m.elevatorId === selectedElevatorId) ?? matrices[0] ?? null;

  return (
    <div>
      <div style={styles.matrixElevatorBar}>
        {matrices.map((m) => (
          <button
            key={m.elevatorId}
            type="button"
            onClick={() => onSelectElevator(m.elevatorId)}
            style={{
              ...styles.matrixElBtn,
              ...(activeMatrix?.elevatorId === m.elevatorId ? styles.matrixElBtnActive : {}),
            }}
          >
            {m.elevatorId} ({m.diffCount} diffs)
          </button>
        ))}
      </div>

      {activeMatrix && (
        <div style={styles.matrixWrapper}>
          <div style={styles.matrixHeaderInfo}>
            <strong>Elevator {activeMatrix.elevatorId}</strong> — SL Stops:{' '}
            {activeMatrix.totalStopsSl} (p.{activeMatrix.slSourcePage ?? '—'}) vs Approved Stops:{' '}
            {activeMatrix.totalStopsApproved} (p.{activeMatrix.approvedSourcePage ?? '—'}) • Diff
            Rows: <strong>{activeMatrix.diffCount}</strong>
          </div>
          <div style={styles.tableScroll}>
            <table style={styles.matrixTable}>
              <thead>
                <tr>
                  <th style={styles.th}>Floor #</th>
                  <th style={styles.th}>Mark (SL / App)</th>
                  <th style={styles.th}>Side A (SL / App)</th>
                  <th style={styles.th}>Side C (SL / App)</th>
                  <th style={styles.th}>Floor-to-Floor mm</th>
                  <th style={styles.th}>Devices (SL / App)</th>
                  <th style={styles.th}>Diff Status</th>
                </tr>
              </thead>
              <tbody>
                {activeMatrix.rows.map((row, idx) => (
                  <tr
                    key={`${activeMatrix.elevatorId}-${idx}-${row.floorNo ?? 'na'}`}
                    style={row.hasDifference ? styles.diffRow : undefined}
                  >
                    <td style={styles.td}>{row.floorNo ?? '—'}</td>
                    <td style={styles.td}>
                      {row.floorMarkSl ?? '—'} / {row.floorMarkApproved ?? '—'}
                    </td>
                    <td style={styles.td}>
                      {row.serviceSideASl ?? '—'} / {row.serviceSideAApproved ?? '—'}
                    </td>
                    <td style={styles.td}>
                      {row.serviceSideCSl ?? '—'} / {row.serviceSideCApproved ?? '—'}
                    </td>
                    <td style={styles.td}>
                      {row.distanceMmSl ?? '—'} / {row.distanceMmApproved ?? '—'}
                    </td>
                    <td style={styles.td}>
                      {(row.devicesSl ?? []).join(', ') || '—'} /{' '}
                      {(row.devicesApproved ?? []).join(', ') || '—'}
                    </td>
                    <td style={styles.td}>
                      {row.hasDifference ? (
                        <span style={styles.diffReasonBadge}>
                          {row.diffReasons.join('; ') || 'Changed'}
                        </span>
                      ) : (
                        <span style={styles.matchText}>Match</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
