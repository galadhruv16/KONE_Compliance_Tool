import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { shouldAcceptProgressEvent } from '../../frontend/src/hooks/gadProgressEventFilter.js';
import type {
  GadProgressEvent,
  GadProgressOperation,
} from '../../frontend/src/types/gad.js';

const START_MS = Date.parse('2026-12-21T10:00:00.000Z');

function makeEvent(
  overrides: Partial<GadProgressEvent> & { updatedAtMs?: number }
): GadProgressEvent {
  const { updatedAtMs, ...rest } = overrides;
  return {
    projectId: 'proj-1',
    operation: 'EXTRACT_AND_COMPARE',
    status: 'RUNNING',
    phase: 'EXTRACT',
    percent: 10,
    current: 1,
    total: 10,
    message: 'Working',
    updatedAt: new Date(updatedAtMs ?? START_MS + 1_000).toISOString(),
    ...rest,
  };
}

describe('Phase N4 — useGadLiveProgress pure event filter', () => {
  it('suppresses stale COMPLETED/FAILED snapshots, then accepts fresh RUNNING and subsequent terminal events', () => {
    const allowedOps = new Set<GadProgressOperation>(['EXTRACT_AND_COMPARE']);
    const staleCompleted = makeEvent({
      status: 'COMPLETED',
      updatedAtMs: START_MS - 51,
    });
    const staleFailed = makeEvent({
      status: 'FAILED',
      updatedAtMs: START_MS - 51,
    });

    assert.strictEqual(
      shouldAcceptProgressEvent(staleCompleted, {
        allowedOps,
        sawRunning: false,
        startMs: START_MS,
      }),
      false
    );
    assert.strictEqual(
      shouldAcceptProgressEvent(staleFailed, {
        allowedOps,
        sawRunning: false,
        startMs: START_MS,
      }),
      false
    );

    const freshRunning = makeEvent({ status: 'RUNNING' });
    assert.strictEqual(
      shouldAcceptProgressEvent(freshRunning, {
        allowedOps,
        sawRunning: false,
        startMs: START_MS,
      }),
      true
    );

    assert.strictEqual(
      shouldAcceptProgressEvent(
        makeEvent({ status: 'COMPLETED', updatedAtMs: START_MS - 51 }),
        { allowedOps, sawRunning: true, startMs: START_MS }
      ),
      true
    );
    assert.strictEqual(
      shouldAcceptProgressEvent(
        makeEvent({ status: 'FAILED', updatedAtMs: START_MS - 51 }),
        { allowedOps, sawRunning: true, startMs: START_MS }
      ),
      true
    );
  });

  it('rejects mismatched operations and keeps the 50ms freshness boundary', () => {
    const allowedOps = new Set<GadProgressOperation>(['EXTRACT_AND_COMPARE']);
    assert.strictEqual(
      shouldAcceptProgressEvent(
        makeEvent({ operation: 'TRIAGE', status: 'RUNNING' }),
        { allowedOps, sawRunning: false, startMs: START_MS }
      ),
      false
    );
    assert.strictEqual(
      shouldAcceptProgressEvent(
        makeEvent({ status: 'FAILED', updatedAtMs: START_MS - 50 }),
        { allowedOps, sawRunning: false, startMs: START_MS }
      ),
      true
    );
    assert.strictEqual(
      shouldAcceptProgressEvent(
        makeEvent({ status: 'COMPLETED', updatedAtMs: START_MS - 51 }),
        { allowedOps, sawRunning: false, startMs: START_MS }
      ),
      false
    );
    assert.strictEqual(
      shouldAcceptProgressEvent(
        makeEvent({ status: 'RUNNING', operation: 'TRIAGE' }),
        { allowedOps: null, sawRunning: false, startMs: START_MS }
      ),
      true
    );
  });
});
