import { sanitizeWorkerText } from '../pythonWorker.js';

export type GadProgressStatus = 'IDLE' | 'RUNNING' | 'COMPLETED' | 'FAILED';

export type GadProgressOperation =
  | 'IDLE'
  | 'UPLOAD_INSPECT'
  | 'TRIAGE'
  | 'GSHEET_SCAN'
  | 'DISCOVERY_AND_PROPOSE'
  | 'EXTRACT_AND_COMPARE';

export interface GadProgressEvent {
  projectId: string;
  operation: GadProgressOperation;
  status: GadProgressStatus;
  phase: string;
  percent: number;
  current: number;
  total: number;
  message: string;
  pageNumber?: number;
  sheetCode?: string;
  updatedAt: string;
  error?: { code: string; message: string };
}

type ProgressListener = (event: GadProgressEvent) => void;

export class GadProgressTracker {
  private readonly snapshots = new Map<string, GadProgressEvent>();
  private readonly listeners = new Map<string, Set<ProgressListener>>();

  private emit(projectId: string, event: GadProgressEvent): void {
    this.snapshots.delete(projectId);
    this.snapshots.set(projectId, event);
    if (this.snapshots.size > 200) {
      for (const [k, snap] of this.snapshots.entries()) {
        if (k !== projectId && snap.status !== 'RUNNING') {
          this.snapshots.delete(k);
          if (this.snapshots.size <= 200) break;
        }
      }
    }
    const set = this.listeners.get(projectId);
    if (!set || set.size === 0) return;
    for (const listener of set) {
      try {
        listener(event);
      } catch {
        // Never let a disconnected subscriber break progress emission
      }
    }
  }

  start(
    projectId: string,
    operation: GadProgressOperation,
    stepTotal: number,
    initialMessage: string,
    phase = 'STARTING'
  ): GadProgressEvent {
    const evt: GadProgressEvent = {
      projectId,
      operation,
      status: 'RUNNING',
      phase,
      percent: 2,
      current: 0,
      total: Math.max(1, stepTotal),
      message: initialMessage,
      updatedAt: new Date().toISOString(),
    };
    this.emit(projectId, evt);
    return evt;
  }

  update(
    projectId: string,
    patch: {
      phase?: string;
      percent: number;
      current?: number;
      total?: number;
      message: string;
      pageNumber?: number;
      sheetCode?: string;
    }
  ): GadProgressEvent {
    const prev = this.getSnapshot(projectId);
    const rawPct = Number.isFinite(patch.percent) ? patch.percent : prev.percent;
    const boundedRaw = Math.max(0, Math.min(99, Math.round(rawPct)));
    const nextPercent =
      prev.status === 'RUNNING' ? Math.max(prev.percent, boundedRaw) : boundedRaw;
    const evt: GadProgressEvent = {
      ...prev,
      projectId,
      status: 'RUNNING',
      phase: patch.phase ?? prev.phase,
      percent: nextPercent,
      current: patch.current ?? prev.current,
      total: patch.total !== undefined ? Math.max(1, patch.total) : prev.total,
      message: patch.message,
      ...(patch.pageNumber !== undefined ? { pageNumber: patch.pageNumber } : { pageNumber: undefined }),
      ...(patch.sheetCode !== undefined ? { sheetCode: patch.sheetCode } : { sheetCode: undefined }),
      updatedAt: new Date().toISOString(),
      error: undefined,
    };
    this.emit(projectId, evt);
    return evt;
  }

  complete(projectId: string, message: string): GadProgressEvent {
    const prev = this.getSnapshot(projectId);
    const evt: GadProgressEvent = {
      ...prev,
      projectId,
      status: 'COMPLETED',
      phase: 'DONE',
      percent: 100,
      current: prev.total,
      message,
      updatedAt: new Date().toISOString(),
      error: undefined,
    };
    this.emit(projectId, evt);
    return evt;
  }

  fail(projectId: string, code: string, message: string): GadProgressEvent {
    const prev = this.getSnapshot(projectId);
    const safeMessage = sanitizeWorkerText(message) || 'Operation failed.';
    const evt: GadProgressEvent = {
      ...prev,
      projectId,
      status: 'FAILED',
      phase: 'ERROR',
      message: safeMessage,
      error: { code, message: safeMessage },
      updatedAt: new Date().toISOString(),
    };
    this.emit(projectId, evt);
    return evt;
  }

  delete(projectId: string): void {
    const set = this.listeners.get(projectId);
    if (set && set.size > 0) {
      const terminalEvt: GadProgressEvent = {
        projectId,
        operation: 'IDLE',
        status: 'FAILED',
        phase: 'DELETED',
        percent: 0,
        current: 0,
        total: 1,
        message: 'Project workspace was deleted.',
        updatedAt: new Date().toISOString(),
        error: { code: 'PROJECT_DELETED', message: 'Project workspace was deleted.' },
      };
      for (const listener of set) {
        try {
          listener(terminalEvt);
        } catch {
          // Ignore disconnected subscribers
        }
      }
    }
    this.snapshots.delete(projectId);
    this.listeners.delete(projectId);
  }

  getSnapshot(projectId: string): GadProgressEvent {
    const existing = this.snapshots.get(projectId);
    if (existing) return existing;
    return {
      projectId,
      operation: 'IDLE',
      status: 'IDLE',
      phase: 'IDLE',
      percent: 0,
      current: 0,
      total: 1,
      message: 'Idle',
      updatedAt: new Date().toISOString(),
    };
  }

  subscribe(projectId: string, listener: ProgressListener): () => void {
    let set = this.listeners.get(projectId);
    if (!set) {
      set = new Set<ProgressListener>();
      this.listeners.set(projectId, set);
    }
    set.add(listener);
    return () => {
      const current = this.listeners.get(projectId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.listeners.delete(projectId);
      }
    };
  }
}

export function mapRangePercent(
  current: number,
  total: number,
  startPct: number,
  endPct: number
): number {
  const safeCurrent = Number.isFinite(current) ? current : 0;
  const safeTotal = Number.isFinite(total) ? Math.max(1, total) : 1;
  const ratio = Math.max(0, Math.min(1, safeCurrent / safeTotal));
  return startPct + ratio * (endPct - startPct);
}
