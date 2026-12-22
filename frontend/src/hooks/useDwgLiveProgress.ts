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
    let pollTimer: number | null = null;
    let eventSource: EventSource | null = null;
    let sawRunning = false;
    const allowedOps = opsKey ? new Set(opsKey.split(',') as GadProgressOperation[]) : null;
    const startMs = Date.now();
    startMsRef.current = startMs;
    setProgress(null);
    setElapsedSeconds(0);

    const acceptEvent = (evt: GadProgressEvent): boolean => {
      const accepted = shouldAcceptProgressEvent(evt, { allowedOps, sawRunning, startMs });
      if (accepted && evt.status === 'RUNNING') {
        sawRunning = true;
      }
      return accepted;
    };

    const timerHandle = window.setInterval(() => {
      if (disposed || startMsRef.current === null) return;
      setElapsedSeconds(Math.floor((Date.now() - startMsRef.current) / 1000));
    }, 1000);

    const stopPolling = () => {
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    const startPolling = () => {
      if (disposed || pollTimer !== null) return;
      setConnectionMode('POLL');
      const tick = async () => {
        if (disposed) return;
        try {
          const snap = await getDwgProgress(projectId);
          if (!disposed && acceptEvent(snap)) {
            setProgress(snap);
          }
        } catch {
          // Keep polling quietly while server finishes
        }
      };
      void tick();
      pollTimer = window.setInterval(() => {
        void tick();
      }, 650);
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
