import type { GadProgressEvent, GadProgressOperation } from '../types/gad.js';

export interface GadProgressEventFilterOptions {
  allowedOps: Set<GadProgressOperation> | null;
  sawRunning: boolean;
  startMs: number;
}

export function shouldAcceptProgressEvent(
  evt: GadProgressEvent,
  { allowedOps, sawRunning, startMs }: GadProgressEventFilterOptions
): boolean {
  if (allowedOps && !allowedOps.has(evt.operation)) return false;
  if (evt.status === 'RUNNING') return true;
  if ((evt.status === 'COMPLETED' || evt.status === 'FAILED') && !sawRunning) {
    const ts = Date.parse(evt.updatedAt);
    if (Number.isFinite(ts) && ts < startMs - 50) return false;
  }
  return true;
}
