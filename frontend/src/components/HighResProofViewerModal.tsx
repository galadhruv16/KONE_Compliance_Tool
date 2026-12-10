import React, { useCallback, useEffect, useRef, useState } from 'react';

export interface ProofPaneSource {
  label: string;
  src: string;
  altSrc?: string;
  altLabel?: string;
}

interface HighResProofViewerModalProps {
  title: string;
  subtitle?: string;
  leftPane?: ProofPaneSource | null;
  rightPane?: ProofPaneSource | null;
  initialFocusPane?: 'split' | 'left' | 'right';
  onClose: () => void;
}

const ZOOM_PRESETS = [100, 150, 200, 300, 400];

export const HighResProofViewerModal: React.FC<HighResProofViewerModalProps> = ({
  title,
  subtitle,
  leftPane,
  rightPane,
  initialFocusPane = 'split',
  onClose,
}) => {
  const hasBothPanes = Boolean(leftPane && rightPane);
  const resolvedDefaultMode: 'split' | 'left' | 'right' = hasBothPanes
    ? initialFocusPane
    : leftPane
      ? 'left'
      : 'right';

  const [viewMode, setViewMode] = useState<'split' | 'left' | 'right'>(resolvedDefaultMode);
  const [zoomPct, setZoomPct] = useState<number>(100);
  const [syncPan, setSyncPan] = useState<boolean>(true);
  const [useAltSource, setUseAltSource] = useState<boolean>(false);
  const [loadingLeft, setLoadingLeft] = useState<boolean>(Boolean(leftPane));
  const [loadingRight, setLoadingRight] = useState<boolean>(Boolean(rightPane));

  const leftScrollRef = useRef<HTMLDivElement | null>(null);
  const rightScrollRef = useRef<HTMLDivElement | null>(null);
  const zoomPctRef = useRef<number>(zoomPct);
  zoomPctRef.current = zoomPct;
  const syncingRef = useRef<boolean>(false);
  const dragRef = useRef<{
    pane: 'left' | 'right';
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  } | null>(null);

  const hasAltSources = Boolean(leftPane?.altSrc || rightPane?.altSrc);

  const applyZoomKeepingCenter = useCallback(
    (nextZoom: number) => {
      const clamped = Math.max(100, Math.min(500, Math.round(nextZoom)));
      const leftEl = leftScrollRef.current;
      const rightEl = rightScrollRef.current;

      const captureRatio = (el: HTMLDivElement | null) => {
        if (!el || el.scrollWidth <= el.clientWidth || el.scrollHeight <= el.clientHeight) {
          return { rx: 0.5, ry: 0.5 };
        }
        return {
          rx: (el.scrollLeft + el.clientWidth * 0.5) / el.scrollWidth,
          ry: (el.scrollTop + el.clientHeight * 0.5) / el.scrollHeight,
        };
      };

      const leftRatio = captureRatio(leftEl);
      const rightRatio = captureRatio(rightEl);
      setZoomPct(clamped);

      requestAnimationFrame(() => {
        const restoreRatio = (el: HTMLDivElement | null, r: { rx: number; ry: number }) => {
          if (!el) return;
          if (clamped <= 100) {
            el.scrollLeft = 0;
            el.scrollTop = 0;
            return;
          }
          el.scrollLeft = Math.max(0, r.rx * el.scrollWidth - el.clientWidth * 0.5);
          el.scrollTop = Math.max(0, r.ry * el.scrollHeight - el.clientHeight * 0.5);
        };
        restoreRatio(leftScrollRef.current, leftRatio);
        restoreRatio(rightScrollRef.current, rightRatio);
      });
    },
    []
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        applyZoomKeepingCenter(zoomPct + 50);
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        applyZoomKeepingCenter(zoomPct - 50);
      } else if (e.key === '0') {
        e.preventDefault();
        applyZoomKeepingCenter(100);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, applyZoomKeepingCenter, zoomPct]);

  const mirrorScroll = useCallback(
    (sourcePane: 'left' | 'right') => {
      if (!syncPan || syncingRef.current) return;
      const srcEl = sourcePane === 'left' ? leftScrollRef.current : rightScrollRef.current;
      const dstEl = sourcePane === 'left' ? rightScrollRef.current : leftScrollRef.current;
      if (!srcEl || !dstEl) return;

      const srcMaxX = Math.max(1, srcEl.scrollWidth - srcEl.clientWidth);
      const srcMaxY = Math.max(1, srcEl.scrollHeight - srcEl.clientHeight);
      const dstMaxX = Math.max(1, dstEl.scrollWidth - dstEl.clientWidth);
      const dstMaxY = Math.max(1, dstEl.scrollHeight - dstEl.clientHeight);

      syncingRef.current = true;
      dstEl.scrollLeft = (srcEl.scrollLeft / srcMaxX) * dstMaxX;
      dstEl.scrollTop = (srcEl.scrollTop / srcMaxY) * dstMaxY;
      requestAnimationFrame(() => {
        syncingRef.current = false;
      });
    },
    [syncPan]
  );

  const handleMouseDown = (pane: 'left' | 'right', e: React.MouseEvent<HTMLDivElement>) => {
    if (zoomPct <= 100) {
      applyZoomKeepingCenter(200);
      return;
    }
    const el = e.currentTarget;
    dragRef.current = {
      pane,
      startX: e.clientX,
      startY: e.clientY,
      scrollLeft: el.scrollLeft,
      scrollTop: el.scrollTop,
    };
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const el = drag.pane === 'left' ? leftScrollRef.current : rightScrollRef.current;
    if (!el) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    el.scrollLeft = drag.scrollLeft - dx;
    el.scrollTop = drag.scrollTop - dy;
    mirrorScroll(drag.pane);
  };

  const stopDragging = () => {
    dragRef.current = null;
  };

  useEffect(() => {
    const onNativeWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey || zoomPctRef.current === 100 || e.deltaY !== 0) {
        e.preventDefault();
        const step = e.deltaY < 0 ? 35 : -35;
        applyZoomKeepingCenter(zoomPctRef.current + step);
      }
    };
    const els = [leftScrollRef.current, rightScrollRef.current].filter(
      (el): el is HTMLDivElement => Boolean(el)
    );
    for (const el of els) {
      el.addEventListener('wheel', onNativeWheel, { passive: false });
    }
    return () => {
      for (const el of els) {
        el.removeEventListener('wheel', onNativeWheel);
      }
    };
  }, [applyZoomKeepingCenter, viewMode]);

  const activeLeftSrc =
    useAltSource && leftPane?.altSrc ? leftPane.altSrc : leftPane?.src ?? null;
  const activeRightSrc =
    useAltSource && rightPane?.altSrc ? rightPane.altSrc : rightPane?.src ?? null;

  const renderPane = (
    paneKey: 'left' | 'right',
    pane: ProofPaneSource,
    src: string,
    isLoading: boolean,
    setIsLoading: React.Dispatch<React.SetStateAction<boolean>>
  ) => {
    const ref = paneKey === 'left' ? leftScrollRef : rightScrollRef;
    return (
      <div style={styles.paneShell}>
        <div style={styles.paneHeader}>
          <span style={styles.paneLabel}>
            {useAltSource && pane.altLabel ? pane.altLabel : pane.label}
          </span>
          {isLoading && <span style={styles.loadingPill}>Rendering Hi-Res Sheet…</span>}
        </div>
        <div
          ref={ref}
          style={{
            ...styles.viewport,
            cursor: zoomPct > 100 ? 'grab' : 'zoom-in',
          }}
          onMouseDown={(e) => handleMouseDown(paneKey, e)}
          onMouseMove={handleMouseMove}
          onMouseUp={stopDragging}
          onMouseLeave={stopDragging}
          onScroll={() => mirrorScroll(paneKey)}
          title={
            zoomPct > 100
              ? 'Drag to pan • Mouse wheel to zoom'
              : 'Click or scroll to zoom to high resolution'
          }
        >
          <img
            src={src}
            alt={pane.label}
            draggable={false}
            onLoad={() => setIsLoading(false)}
            onError={() => setIsLoading(false)}
            style={
              zoomPct === 100
                ? styles.imgFit
                : {
                    width: `${zoomPct}%`,
                    height: 'auto',
                    maxWidth: 'none',
                    maxHeight: 'none',
                    display: 'block',
                    userSelect: 'none',
                  }
            }
          />
        </div>
      </div>
    );
  };

  return (
    <div
      style={styles.backdrop}
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="High-Resolution CAD Comparison Viewer"
    >
      <div style={styles.modalCard} onClick={(e) => e.stopPropagation()}>
        <div style={styles.topBar}>
          <div style={styles.titleBlock}>
            <strong style={styles.titleText}>{title}</strong>
            {subtitle && <span style={styles.subtitleText}>{subtitle}</span>}
          </div>

          <div style={styles.toolbar}>
            {hasBothPanes && (
              <div style={styles.groupBox}>
                <button
                  type="button"
                  onClick={() => setViewMode('split')}
                  style={{
                    ...styles.toolBtn,
                    ...(viewMode === 'split' ? styles.toolBtnActive : {}),
                  }}
                >
                  Side-by-Side
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('left')}
                  style={{
                    ...styles.toolBtn,
                    ...(viewMode === 'left' ? styles.toolBtnActive : {}),
                  }}
                >
                  SL Only
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('right')}
                  style={{
                    ...styles.toolBtn,
                    ...(viewMode === 'right' ? styles.toolBtnActive : {}),
                  }}
                >
                  Approved Only
                </button>
              </div>
            )}

            {hasBothPanes && viewMode === 'split' && (
              <label style={styles.syncToggle}>
                <input
                  type="checkbox"
                  checked={syncPan}
                  onChange={(e) => setSyncPan(e.target.checked)}
                />
                Sync Pan/Zoom
              </label>
            )}

            {hasAltSources && (
              <button
                type="button"
                onClick={() => {
                  setLoadingLeft(Boolean(leftPane));
                  setLoadingRight(Boolean(rightPane));
                  setUseAltSource((v) => !v);
                }}
                style={{
                  ...styles.toolBtn,
                  ...(useAltSource ? styles.toolBtnActive : {}),
                }}
              >
                {useAltSource ? 'Show Redline Crops' : 'Full Hi-Res Sheets'}
              </button>
            )}

            <div style={styles.groupBox}>
              <button
                type="button"
                aria-label="Zoom out"
                onClick={() => applyZoomKeepingCenter(zoomPct - 50)}
                disabled={zoomPct <= 100}
                style={styles.toolBtn}
              >
                −
              </button>
              {ZOOM_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => applyZoomKeepingCenter(preset)}
                  style={{
                    ...styles.toolBtn,
                    ...(zoomPct === preset ? styles.toolBtnActive : {}),
                  }}
                >
                  {preset === 100 ? 'Fit' : `${preset}%`}
                </button>
              ))}
              <button
                type="button"
                aria-label="Zoom in"
                onClick={() => applyZoomKeepingCenter(zoomPct + 50)}
                disabled={zoomPct >= 500}
                style={styles.toolBtn}
              >
                +
              </button>
              <span style={styles.zoomReadout}>{zoomPct}%</span>
            </div>

            <button type="button" style={styles.closeBtn} onClick={onClose}>
              Close ✕
            </button>
          </div>
        </div>

        <div
          style={{
            ...styles.panesContainer,
            gridTemplateColumns:
              hasBothPanes && viewMode === 'split' ? 'minmax(0, 1fr) minmax(0, 1fr)' : 'minmax(0, 1fr)',
          }}
        >
          {(viewMode === 'split' || viewMode === 'left') &&
            leftPane &&
            activeLeftSrc &&
            renderPane('left', leftPane, activeLeftSrc, loadingLeft, setLoadingLeft)}

          {(viewMode === 'split' || viewMode === 'right') &&
            rightPane &&
            activeRightSrc &&
            renderPane('right', rightPane, activeRightSrc, loadingRight, setLoadingRight)}
        </div>

        <div style={styles.hintFooter}>
          <span>Tip: Click a drawing or scroll wheel inside the viewer to zoom in up to 500%, then drag to inspect fine CAD dimensions and text.</span>
        </div>
      </div>
    </div>
  );
};

const styles: Record<string, React.CSSProperties> = {
  backdrop: {
    position: 'fixed',
    inset: 0,
    backgroundColor: 'rgba(15, 23, 42, 0.82)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '16px',
    zIndex: 1100,
  },
  modalCard: {
    width: '96vw',
    height: '92vh',
    backgroundColor: '#FFFFFF',
    borderRadius: '12px',
    border: '1px solid #CBD5E1',
    boxShadow: '0 24px 60px rgba(0, 0, 0, 0.35)',
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
  },
  topBar: {
    padding: '12px 16px',
    borderBottom: '1px solid #E2E8F0',
    backgroundColor: '#F8FAFC',
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '10px',
  },
  titleBlock: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    minWidth: 0,
  },
  titleText: {
    fontSize: '14px',
    color: '#0F172A',
  },
  subtitleText: {
    fontSize: '12px',
    color: '#64748B',
  },
  toolbar: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '8px',
  },
  groupBox: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    backgroundColor: '#FFFFFF',
    border: '1px solid #CBD5E1',
    borderRadius: '8px',
    padding: '3px',
  },
  toolBtn: {
    border: 'none',
    backgroundColor: 'transparent',
    color: '#334155',
    borderRadius: '6px',
    padding: '4px 9px',
    fontSize: '12px',
    fontWeight: 600,
    cursor: 'pointer',
  },
  toolBtnActive: {
    backgroundColor: '#0055D4',
    color: '#FFFFFF',
  },
  syncToggle: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    fontSize: '12px',
    fontWeight: 600,
    color: '#334155',
    padding: '5px 10px',
    backgroundColor: '#FFFFFF',
    border: '1px solid #CBD5E1',
    borderRadius: '8px',
    cursor: 'pointer',
  },
  zoomReadout: {
    fontSize: '11px',
    fontWeight: 700,
    color: '#475569',
    padding: '0 6px',
  },
  closeBtn: {
    border: '1px solid #CBD5E1',
    backgroundColor: '#FFFFFF',
    color: '#0F172A',
    borderRadius: '8px',
    padding: '6px 12px',
    fontSize: '12px',
    fontWeight: 700,
    cursor: 'pointer',
  },
  panesContainer: {
    flex: 1,
    minHeight: 0,
    display: 'grid',
    gap: '12px',
    padding: '12px',
    backgroundColor: '#E2E8F0',
  },
  paneShell: {
    display: 'flex',
    flexDirection: 'column',
    minHeight: 0,
    backgroundColor: '#FFFFFF',
    borderRadius: '8px',
    border: '1px solid #CBD5E1',
    overflow: 'hidden',
  },
  paneHeader: {
    padding: '8px 12px',
    backgroundColor: '#F8FAFC',
    borderBottom: '1px solid #E2E8F0',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '8px',
  },
  paneLabel: {
    fontSize: '12px',
    fontWeight: 700,
    color: '#1E293B',
  },
  loadingPill: {
    fontSize: '11px',
    fontWeight: 600,
    color: '#0055D4',
    backgroundColor: '#EFF6FF',
    padding: '2px 8px',
    borderRadius: '999px',
  },
  viewport: {
    flex: 1,
    minHeight: 0,
    overflow: 'auto',
    backgroundColor: '#FFFFFF',
    position: 'relative',
  },
  imgFit: {
    width: '100%',
    height: '100%',
    maxWidth: '100%',
    maxHeight: '100%',
    objectFit: 'contain',
    display: 'block',
    userSelect: 'none',
  },
  hintFooter: {
    padding: '6px 16px',
    backgroundColor: '#F8FAFC',
    borderTop: '1px solid #E2E8F0',
    fontSize: '11px',
    color: '#64748B',
    textAlign: 'center',
  },
};
