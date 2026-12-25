import React, { useCallback, useEffect, useRef, useState } from 'react';
import { proofViewerStyles as styles } from './HighResProofViewerModal.styles.js';

export interface ProofPaneSource {
  label: string;
  src: string;
  altSrc?: string;
  altLabel?: string;
}

export interface ProofOverlayPaneSource {
  label: string;
  src: string;
  legendText?: string;
}

type ProofViewMode = 'split' | 'left' | 'right' | 'overlay';

interface HighResProofViewerModalProps {
  title: string;
  subtitle?: string;
  leftPane?: ProofPaneSource | null;
  rightPane?: ProofPaneSource | null;
  overlayPane?: ProofOverlayPaneSource | null;
  initialFocusPane?: ProofViewMode;
  primaryToggleLabel?: string;
  altToggleLabel?: string;
  onClose: () => void;
}

const ZOOM_PRESETS = [100, 150, 200, 300, 400];

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  'a[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function appendRetryParam(url: string, nonce: number): string {
  if (nonce <= 0) return url;
  return `${url}${url.includes('?') ? '&' : '?'}retry=${nonce}`;
}

export const HighResProofViewerModal: React.FC<HighResProofViewerModalProps> = ({
  title,
  subtitle,
  leftPane,
  rightPane,
  overlayPane = null,
  initialFocusPane = 'split',
  primaryToggleLabel,
  altToggleLabel,
  onClose,
}) => {
  const hasBothPanes = Boolean(leftPane && rightPane);
  const hasOverlayPane = Boolean(overlayPane?.src);
  const resolvedDefaultMode: ProofViewMode =
    initialFocusPane === 'overlay' && hasOverlayPane
      ? 'overlay'
      : hasBothPanes
        ? initialFocusPane === 'overlay'
          ? 'split'
          : initialFocusPane
        : leftPane
          ? 'left'
          : rightPane
            ? 'right'
            : hasOverlayPane
              ? 'overlay'
              : 'split';

  const primaryLabel = primaryToggleLabel ?? 'Hi-Res Sheet';
  const altLabel = altToggleLabel ?? 'Standard Preview';

  const [viewMode, setViewMode] = useState<ProofViewMode>(resolvedDefaultMode);
  const [zoomPct, setZoomPct] = useState<number>(100);
  const [syncPan, setSyncPan] = useState<boolean>(true);
  const [useAltSource, setUseAltSource] = useState<boolean>(false);
  const [loadingLeft, setLoadingLeft] = useState<boolean>(Boolean(leftPane));
  const [loadingRight, setLoadingRight] = useState<boolean>(Boolean(rightPane));
  const [loadingOverlay, setLoadingOverlay] = useState<boolean>(hasOverlayPane);
  const [errorLeft, setErrorLeft] = useState<string | null>(null);
  const [errorRight, setErrorRight] = useState<string | null>(null);
  const [errorOverlay, setErrorOverlay] = useState<string | null>(null);
  const [retryNonces, setRetryNonces] = useState<{ left: number; right: number; overlay: number }>({
    left: 0,
    right: 0,
    overlay: 0,
  });

  useEffect(() => {
    setRetryNonces({ left: 0, right: 0, overlay: 0 });
  }, [leftPane?.src, rightPane?.src, overlayPane?.src]);

  const activeLeftBaseSrc =
    useAltSource && leftPane?.altSrc ? leftPane.altSrc : leftPane?.src ?? null;
  const activeRightBaseSrc =
    useAltSource && rightPane?.altSrc ? rightPane.altSrc : rightPane?.src ?? null;

  useEffect(() => {
    if (!hasOverlayPane && viewMode === 'overlay') {
      setViewMode(resolvedDefaultMode);
    }
  }, [hasOverlayPane, viewMode, resolvedDefaultMode]);

  useEffect(() => {
    setLoadingLeft(Boolean(activeLeftBaseSrc));
    setErrorLeft(null);
  }, [activeLeftBaseSrc, retryNonces.left]);

  useEffect(() => {
    setLoadingRight(Boolean(activeRightBaseSrc));
    setErrorRight(null);
  }, [activeRightBaseSrc, retryNonces.right]);

  useEffect(() => {
    setLoadingOverlay(Boolean(overlayPane?.src));
    setErrorOverlay(null);
  }, [overlayPane?.src, retryNonces.overlay]);

  const modalCardRef = useRef<HTMLDivElement | null>(null);
  const leftScrollRef = useRef<HTMLDivElement | null>(null);
  const rightScrollRef = useRef<HTMLDivElement | null>(null);
  const overlayScrollRef = useRef<HTMLDivElement | null>(null);
  const zoomPctRef = useRef<number>(zoomPct);
  zoomPctRef.current = zoomPct;
  const syncingRef = useRef<boolean>(false);
  const dragRef = useRef<{
    pane: 'left' | 'right' | 'overlay';
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  } | null>(null);

  const hasAltSources = Boolean(leftPane?.altSrc || rightPane?.altSrc);

  useEffect(() => {
    const previouslyFocused =
      typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const container = modalCardRef.current;
    if (container) {
      const focusables = Array.from(
        container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
      ).filter((el) => el.offsetParent !== null || el.getClientRects().length > 0);
      if (focusables.length > 0) {
        focusables[0]!.focus();
      } else {
        container.focus();
      }
    }
    return () => {
      if (previouslyFocused && typeof previouslyFocused.focus === 'function') {
        previouslyFocused.focus();
      }
    };
  }, []);

  const applyZoomKeepingCenter = useCallback((nextZoom: number) => {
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
    const overlayRatio = captureRatio(overlayScrollRef.current);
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
      restoreRatio(overlayScrollRef.current, overlayRatio);
    });
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Tab') {
        const container = modalCardRef.current;
        if (!container) return;
        const focusables = Array.from(
          container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
        ).filter((el) => el.offsetParent !== null || el.getClientRects().length > 0);
        if (focusables.length === 0) {
          e.preventDefault();
          container.focus();
          return;
        }
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        const active = document.activeElement;
        if (e.shiftKey) {
          if (active === first || !container.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (active === last || !container.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      } else if (e.key === 'Escape') {
        onClose();
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        applyZoomKeepingCenter(zoomPctRef.current + 50);
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        applyZoomKeepingCenter(zoomPctRef.current - 50);
      } else if (e.key === '0') {
        e.preventDefault();
        applyZoomKeepingCenter(100);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, applyZoomKeepingCenter]);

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

  const handleMouseDown = (
    pane: 'left' | 'right' | 'overlay',
    e: React.MouseEvent<HTMLDivElement>
  ) => {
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
    const el =
      drag.pane === 'left'
        ? leftScrollRef.current
        : drag.pane === 'right'
          ? rightScrollRef.current
          : overlayScrollRef.current;
    if (!el) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    el.scrollLeft = drag.scrollLeft - dx;
    el.scrollTop = drag.scrollTop - dy;
    if (drag.pane === 'left' || drag.pane === 'right') {
      mirrorScroll(drag.pane);
    }
  };

  const stopDragging = () => {
    dragRef.current = null;
  };

  useEffect(() => {
    const onNativeWheel = (e: WheelEvent) => {
      if (e.deltaY !== 0) {
        e.preventDefault();
        const step = e.deltaY < 0 ? 35 : -35;
        applyZoomKeepingCenter(zoomPctRef.current + step);
      }
    };
    const els = [leftScrollRef.current, rightScrollRef.current, overlayScrollRef.current].filter(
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

  const activeLeftSrc = activeLeftBaseSrc
    ? appendRetryParam(activeLeftBaseSrc, retryNonces.left)
    : null;
  const activeRightSrc = activeRightBaseSrc
    ? appendRetryParam(activeRightBaseSrc, retryNonces.right)
    : null;
  const activeOverlaySrc = overlayPane?.src
    ? appendRetryParam(overlayPane.src, retryNonces.overlay)
    : null;

  const handleToggleAltSource = () => {
    const nextAlt = !useAltSource;
    const nextLeftSrc = nextAlt && leftPane?.altSrc ? leftPane.altSrc : leftPane?.src ?? null;
    const nextRightSrc = nextAlt && rightPane?.altSrc ? rightPane.altSrc : rightPane?.src ?? null;
    const showLeft = viewMode === 'split' || viewMode === 'left';
    const showRight = viewMode === 'split' || viewMode === 'right';
    if (showLeft && nextLeftSrc && nextLeftSrc !== activeLeftBaseSrc) {
      setLoadingLeft(true);
      setErrorLeft(null);
    } else if (!nextLeftSrc) {
      setLoadingLeft(false);
    }
    if (showRight && nextRightSrc && nextRightSrc !== activeRightBaseSrc) {
      setLoadingRight(true);
      setErrorRight(null);
    } else if (!nextRightSrc) {
      setLoadingRight(false);
    }
    setUseAltSource(nextAlt);
  };

  const handleRetryPane = (paneKey: 'left' | 'right' | 'overlay') => {
    if (paneKey === 'left') {
      setErrorLeft(null);
      setLoadingLeft(true);
    } else if (paneKey === 'right') {
      setErrorRight(null);
      setLoadingRight(true);
    } else {
      setErrorOverlay(null);
      setLoadingOverlay(true);
    }
    setRetryNonces((prev) => ({ ...prev, [paneKey]: prev[paneKey] + 1 }));
  };

  const renderPane = (
    paneKey: 'left' | 'right',
    pane: ProofPaneSource,
    src: string,
    isLoading: boolean,
    setIsLoading: React.Dispatch<React.SetStateAction<boolean>>,
    errorMessage: string | null,
    setErrorMessage: React.Dispatch<React.SetStateAction<string | null>>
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
            cursor: errorMessage ? 'default' : zoomPct > 100 ? 'grab' : 'zoom-in',
          }}
          onMouseDown={(e) => {
            if (!errorMessage) handleMouseDown(paneKey, e);
          }}
          onMouseMove={handleMouseMove}
          onMouseUp={stopDragging}
          onMouseLeave={stopDragging}
          onScroll={() => mirrorScroll(paneKey)}
          title={
            errorMessage
              ? undefined
              : zoomPct > 100
                ? 'Drag to pan • Mouse wheel to zoom'
                : 'Click or scroll to zoom to high resolution'
          }
        >
          {errorMessage ? (
            <div style={errorFallbackStyles.container}>
              <span style={errorFallbackStyles.message}>{errorMessage}</span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleRetryPane(paneKey);
                }}
                style={errorFallbackStyles.retryBtn}
              >
                Retry
              </button>
            </div>
          ) : (
            <img
              src={src}
              alt={pane.label}
              draggable={false}
              onLoad={() => {
                setIsLoading(false);
                setErrorMessage(null);
              }}
              onError={() => {
                setIsLoading(false);
                setErrorMessage(`Could not load image for ${pane.label}.`);
              }}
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
          )}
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
      <div
        ref={modalCardRef}
        tabIndex={-1}
        style={styles.modalCard}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={styles.topBar}>
          <div style={styles.titleBlock}>
            <strong style={styles.titleText}>{title}</strong>
            {subtitle && <span style={styles.subtitleText}>{subtitle}</span>}
          </div>

          <div style={styles.toolbar}>
            {(hasBothPanes || hasOverlayPane) && (
              <div style={styles.groupBox}>
                {hasBothPanes && (
                  <>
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
                  </>
                )}
                {!hasBothPanes && leftPane && (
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
                )}
                {!hasBothPanes && rightPane && (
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
                )}
                {hasOverlayPane && (
                  <button
                    type="button"
                    onClick={() => setViewMode('overlay')}
                    style={{
                      ...styles.toolBtn,
                      ...(viewMode === 'overlay' ? styles.toolBtnActive : {}),
                    }}
                  >
                    CAD Diff Overlay
                  </button>
                )}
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

            {hasAltSources && viewMode !== 'overlay' && (
              <button
                type="button"
                onClick={handleToggleAltSource}
                style={{
                  ...styles.toolBtn,
                  ...(useAltSource ? styles.toolBtnActive : {}),
                }}
              >
                {useAltSource ? `Show ${primaryLabel}` : `Show ${altLabel}`}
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
            renderPane(
              'left',
              leftPane,
              activeLeftSrc,
              loadingLeft,
              setLoadingLeft,
              errorLeft,
              setErrorLeft
            )}

          {(viewMode === 'split' || viewMode === 'right') &&
            rightPane &&
            activeRightSrc &&
            renderPane(
              'right',
              rightPane,
              activeRightSrc,
              loadingRight,
              setLoadingRight,
              errorRight,
              setErrorRight
            )}

          {viewMode === 'overlay' && overlayPane && activeOverlaySrc && (
            <div style={styles.paneShell}>
              <div style={styles.paneHeader}>
                <span style={styles.paneLabel}>{overlayPane.label}</span>
                {loadingOverlay && (
                  <span style={styles.loadingPill}>Rendering CAD Diff Overlay…</span>
                )}
              </div>
              <div
                style={{
                  position: 'relative',
                  flex: 1,
                  minHeight: 0,
                  display: 'flex',
                  flexDirection: 'column',
                }}
              >
                <div
                  style={{
                    position: 'absolute',
                    top: '10px',
                    left: '10px',
                    zIndex: 2,
                    pointerEvents: 'none',
                    padding: '4px 10px',
                    borderRadius: '999px',
                    backgroundColor: 'rgba(255, 255, 255, 0.92)',
                    border: '1px solid #CBD5E1',
                    boxShadow: '0 2px 6px rgba(15, 23, 42, 0.12)',
                    fontSize: '11px',
                    fontWeight: 700,
                    color: '#1E293B',
                  }}
                >
                  {overlayPane.legendText ??
                    'Gray: Unchanged · Red: SL Only · Blue: Approved Only'}
                </div>
                <div
                  ref={overlayScrollRef}
                  style={{
                    ...styles.viewport,
                    cursor: zoomPct > 100 ? 'grab' : 'zoom-in',
                  }}
                  onMouseDown={(e) => {
                    if (!errorOverlay) handleMouseDown('overlay', e);
                  }}
                  onMouseMove={handleMouseMove}
                  onMouseUp={stopDragging}
                  onMouseLeave={stopDragging}
                  title={
                    zoomPct > 100
                      ? 'Drag to pan • Mouse wheel to zoom'
                      : 'Click or scroll to zoom to high resolution'
                  }
                >
                  {errorOverlay ? (
                    <div style={errorFallbackStyles.container}>
                      <span style={errorFallbackStyles.message}>{errorOverlay}</span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleRetryPane('overlay');
                        }}
                        style={errorFallbackStyles.retryBtn}
                      >
                        Retry
                      </button>
                    </div>
                  ) : (
                    <img
                      src={activeOverlaySrc}
                      alt={overlayPane.label}
                      draggable={false}
                      onLoad={() => {
                        setLoadingOverlay(false);
                        setErrorOverlay(null);
                      }}
                      onError={() => {
                        setLoadingOverlay(false);
                        setErrorOverlay('Could not render CAD Diff Overlay for this sheet pair.');
                      }}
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
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        <div style={styles.hintFooter}>
          <span>Tip: Click a drawing or scroll wheel inside the viewer to zoom in up to 500%, then drag to inspect fine CAD dimensions and text.</span>
        </div>
      </div>
    </div>
  );
};

const errorFallbackStyles: Record<string, React.CSSProperties> = {
  container: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '12px',
    height: '100%',
    minHeight: '200px',
    color: '#FCA5A5',
    fontSize: '13px',
    fontWeight: 600,
    padding: '24px',
    textAlign: 'center',
  },
  message: {
    maxWidth: '420px',
  },
  retryBtn: {
    padding: '6px 14px',
    borderRadius: '6px',
    border: '1px solid #94A3B8',
    backgroundColor: '#1E293B',
    color: '#F8FAFC',
    fontSize: '12px',
    fontWeight: 600,
    cursor: 'pointer',
  },
};
