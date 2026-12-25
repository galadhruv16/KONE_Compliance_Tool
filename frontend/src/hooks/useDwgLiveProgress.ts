import { useEffect, useRef, useState } from 'react';
import { getDwgProgress, getDwgProgressStreamUrl } from '../services/dwgApi.js';
import type { GadProgressEvent, GadProgressOperation } from '../types/gad.js';
import { shouldAcceptProgressEvent } from './gadProgressEventFilter.js';

export { shouldAcceptProgressEvent };

export interface UseDwgLiveProgressResult {
  progress: GadProgressEvent | null;
  elapsedSeconds: number;
  connectionMode: 'IDLE' | 'SSE' | 'POLL';
}

export function useDwgLiveProgress(
  projectId: string | null,
  isActive: boolean,
  expectedOperations?: GadProgressOperation[]
): UseDwgLiveProgressResult {
  const [progress, setProgress] = useState<GadProgressEvent | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [connectionMode, setConnectionMode] = useState<'IDLE' | 'SSE' | 'POLL'>('IDLE');
  const startMsRef = useRef<number | null>(null);
  const opsKey = expectedOperations?.join(',') ?? '';

  useEffect(() => {
    if (!isActive || !projectId) {
      setProgress(null);
      setConnectionMode('IDLE');
      startMsRef.current = null;
      return;
    }

    let disposed = false;
    let terminalReached = false;
    let pollTimer: number | null = null;
    let pollAbortController: AbortController | null = null;
    let eventSource: EventSource | null = null;
    let sawRunning = false;
    let lastUpdatedAtMs = 0;
    const allowedOps = opsKey ? new Set(opsKey.split(',') as GadProgressOperation[]) : null;
    const startMs = Date.now();
    startMsRef.current = startMs;
    setProgress(null);
    setElapsedSeconds(0);

    const acceptEvent = (evt: GadProgressEvent): boolean => {
      const evtMs = Date.parse(evt.updatedAt);
      if (Number.isFinite(evtMs) && evtMs < lastUpdatedAtMs) {
        return false;
      }
      const accepted = shouldAcceptProgressEvent(evt, { allowedOps, sawRunning, startMs });
      if (accepted) {
        if (Number.isFinite(evtMs)) {
          lastUpdatedAtMs = evtMs;
        }
        if (evt.status === 'RUNNING') {
          sawRunning = true;
        }
        if (evt.status === 'COMPLETED' || evt.status === 'FAILED') {
          terminalReached = true;
        }
      }
      return accepted;
    };

    const timerHandle = window.setInterval(() => {
      if (disposed || startMsRef.current === null) return;
      setElapsedSeconds(Math.floor((Date.now() - startMsRef.current) / 1000));
    }, 1000);

    const stopPolling = () => {
      if (pollTimer !== null) {
        window.clearTimeout(pollTimer);
        pollTimer = null;
      }
      if (pollAbortController) {
        pollAbortController.abort();
        pollAbortController = null;
      }
    };

    const startPolling = () => {
      if (disposed || terminalReached || pollTimer !== null || pollAbortController !== null) return;
      setConnectionMode('POLL');
      const tick = async () => {
        pollTimer = null;
        if (disposed || terminalReached) return;
        const controller = new AbortController();
        pollAbortController = controller;
        try {
          const snap = await getDwgProgress(projectId, controller.signal);
          if (!disposed && acceptEvent(snap)) {
            setProgress(snap);
          }
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') {
            return;
          }
          // Keep polling quietly while server finishes
        } finally {
          if (pollAbortController === controller) {
            pollAbortController = null;
          }
          if (!disposed && !terminalReached) {
            pollTimer = window.setTimeout(() => {
              void tick();
            }, 650);
          }
        }
      };
      void tick();
    };

    if (typeof window.EventSource !== 'undefined') {
      try {
        eventSource = new EventSource(getDwgProgressStreamUrl(projectId));
        setConnectionMode('SSE');
        eventSource.onmessage = (evt) => {
          if (disposed) return;
          try {
            const parsed = JSON.parse(evt.data) as GadProgressEvent;
            if (acceptEvent(parsed)) {
              setProgress(parsed);
            }
          } catch {
            // Ignore malformed SSE frame
          }
        };
        eventSource.onerror = () => {
          if (disposed) return;
          if (eventSource) {
            eventSource.close();
            eventSource = null;
          }
          startPolling();
        };
      } catch {
        startPolling();
      }
    } else {
      startPolling();
    }

    return () => {
      disposed = true;
      window.clearInterval(timerHandle);
      stopPolling();
      if (eventSource) {
        eventSource.close();
        eventSource = null;
      }
    };
  }, [projectId, isActive, opsKey]);

  return { progress, elapsedSeconds, connectionMode };
}
