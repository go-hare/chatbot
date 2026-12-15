import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { getDesktopBridge } from '@chatbot/shared-util-desktop';
import { cn } from '@chatbot/shared-ui';
import {
  AlertCircle,
  Maximize2,
  Minimize2,
  PanelRightOpen,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

const INLINE_MIN_ZOOM = 0.5;
const INLINE_MAX_ZOOM = 2.5;
const FULLSCREEN_MIN_ZOOM = 0.25;
const FULLSCREEN_MAX_ZOOM = 4;
const ZOOM_STEP = 0.25;
const WHEEL_ZOOM_STEP = 0.15;

let mermaidInitialized = false;
let mermaidRenderSequence = 0;
let mermaidRenderQueue: Promise<void> = Promise.resolve();

function enqueueMermaidRender<T>(task: () => Promise<T>): Promise<T> {
  const next = mermaidRenderQueue.then(task, task);
  mermaidRenderQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

type MermaidRenderOutcome =
  | { readonly key: string; readonly status: 'ready'; readonly svg: string }
  | { readonly key: string; readonly status: 'error' };

interface SvgIntrinsicSize {
  readonly width: number;
  readonly height: number;
}

export function extractSvgIntrinsicSize(svg: string): SvgIntrinsicSize | null {
  const openTagMatch = /<svg\b[^>]*>/i.exec(svg);
  if (!openTagMatch) {
    return null;
  }
  const tag = openTagMatch[0];

  const viewBoxMatch = /\bviewBox\s*=\s*["']([^"']+)["']/i.exec(tag);
  if (viewBoxMatch) {
    const nums = viewBoxMatch[1]
      .trim()
      .split(/[\s,]+/)
      .map((part) => Number.parseFloat(part));
    if (
      nums.length === 4 &&
      Number.isFinite(nums[2]) &&
      Number.isFinite(nums[3]) &&
      nums[2] > 0 &&
      nums[3] > 0
    ) {
      return { width: nums[2], height: nums[3] };
    }
  }

  const widthMatch = /\bwidth\s*=\s*["'](\d+(?:\.\d+)?)(?:px)?["']/i.exec(tag);
  const heightMatch = /\bheight\s*=\s*["'](\d+(?:\.\d+)?)(?:px)?["']/i.exec(
    tag
  );
  if (widthMatch && heightMatch) {
    const width = Number.parseFloat(widthMatch[1]);
    const height = Number.parseFloat(heightMatch[1]);
    if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
      return { width, height };
    }
  }

  return null;
}

function clampZoom(value: number, min: number, max: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Math.min(max, Math.max(min, rounded));
}

export interface MermaidDiagramProps {
  readonly code: string;
  readonly streaming?: boolean;
  readonly compact?: boolean;
  readonly onExpand?: () => void;
  readonly className?: string;
}

export function MermaidDiagram({
  code,
  streaming = false,
  compact = false,
  onExpand,
  className,
}: MermaidDiagramProps) {
  const reactId = useId();
  const [zoom, setZoom] = useState(1);
  const [outcome, setOutcome] = useState<MermaidRenderOutcome | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [needsTrafficLightInset, setNeedsTrafficLightInset] = useState(() => {
    const caps = getDesktopBridge().getCapabilities();
    return Boolean(caps.supportsTrafficLightInset && !caps.isFullscreen);
  });
  const [fsZoom, setFsZoom] = useState(1);
  const [fsPan, setFsPan] = useState<{ readonly x: number; readonly y: number }>(
    { x: 0, y: 0 }
  );
  const [isDragging, setIsDragging] = useState(false);

  const fsViewportRef = useRef<HTMLDivElement | null>(null);
  const dragOriginRef = useRef<{
    readonly pointerId: number;
    readonly startX: number;
    readonly startY: number;
    readonly originX: number;
    readonly originY: number;
  } | null>(null);

  const trimmedCode = code.trim();

  useEffect(() => {
    if (streaming) {
      return;
    }

    let cancelled = false;

    void (async () => {
      if (!trimmedCode) {
        if (!cancelled) {
          setOutcome({ key: trimmedCode, status: 'error' });
        }
        return;
      }

      const safePrefix = reactId.replace(/[^a-zA-Z0-9_-]/g, '');
      const diagramId = `mermaid-${safePrefix}-${++mermaidRenderSequence}`;

      try {
        const rendered = await enqueueMermaidRender(async () => {
          if (cancelled) {
            return null;
          }
          const { default: mermaid } = await import('mermaid');
          if (cancelled) {
            return null;
          }
          if (!mermaidInitialized) {
            mermaid.initialize({
              startOnLoad: false,
              securityLevel: 'strict',
              theme: 'neutral',
              suppressErrorRendering: true,
            });
            mermaidInitialized = true;
          }

          let sandboxHost: HTMLDivElement | null = null;
          if (typeof document !== 'undefined' && document.body) {
            sandboxHost = document.createElement('div');
            sandboxHost.setAttribute('aria-hidden', 'true');
            sandboxHost.setAttribute('data-slot', 'mermaid-render-sandbox');
            sandboxHost.style.cssText =
              'position:fixed;left:-100000px;top:-100000px;width:2000px;height:2000px;overflow:hidden;pointer-events:none;visibility:hidden;z-index:-1;';
            document.body.appendChild(sandboxHost);
          }

          try {
            return await mermaid.render(
              diagramId,
              trimmedCode,
              sandboxHost ?? undefined
            );
          } finally {
            sandboxHost?.remove();
            if (typeof document !== 'undefined') {
              document.getElementById(`d${diagramId}`)?.remove();
              document.getElementById(diagramId)?.remove();
            }
          }
        });

        if (cancelled || !rendered) {
          return;
        }

        const svg = rendered?.svg?.trim() ?? '';
        if (!svg || !svg.includes('<svg')) {
          setOutcome({ key: trimmedCode, status: 'error' });
          return;
        }

        setOutcome({ key: trimmedCode, status: 'ready', svg });
      } catch {
        // Clean up any detached temporary error container mermaid may leave behind.
        if (typeof document !== 'undefined') {
          document.getElementById(`d${diagramId}`)?.remove();
          document.getElementById(diagramId)?.remove();
        }
        if (!cancelled) {
          setOutcome({ key: trimmedCode, status: 'error' });
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [reactId, streaming, trimmedCode]);

  const activeOutcome = outcome?.key === trimmedCode ? outcome : null;
  const readySvg =
    activeOutcome && activeOutcome.status === 'ready'
      ? activeOutcome.svg
      : null;

  const intrinsicSize = useMemo(
    () => (readySvg ? extractSvgIntrinsicSize(readySvg) : null),
    [readySvg]
  );

  const computeFitZoom = useCallback((): number => {
    const viewport = fsViewportRef.current;
    if (!viewport || !intrinsicSize) {
      return 1;
    }
    const padding = 64;
    const availableW = Math.max(200, viewport.clientWidth - padding);
    const availableH = Math.max(200, viewport.clientHeight - padding);
    const ratio = Math.min(
      availableW / intrinsicSize.width,
      availableH / intrinsicSize.height
    );
    return clampZoom(ratio, FULLSCREEN_MIN_ZOOM, 2);
  }, [intrinsicSize]);

  const handleOpenFullscreen = () => {
    setFsPan({ x: 0, y: 0 });
    setFsZoom(1);
    setIsFullscreen(true);
  };

  const handleCloseFullscreen = useCallback(() => {
    dragOriginRef.current = null;
    setIsDragging(false);
    setIsFullscreen(false);
  }, []);

  const handleFitFullscreen = useCallback(() => {
    setFsPan({ x: 0, y: 0 });
    setFsZoom(computeFitZoom());
  }, [computeFitZoom]);

  const handleResetFullscreen = useCallback(() => {
    setFsPan({ x: 0, y: 0 });
    setFsZoom(1);
  }, []);

  useEffect(() => {
    const bridge = getDesktopBridge();
    const caps = bridge.getCapabilities();
    setNeedsTrafficLightInset(
      Boolean(caps.supportsTrafficLightInset && !caps.isFullscreen)
    );
    if (!caps.supportsTrafficLightInset || !bridge.onWindowStateChange) {
      return;
    }
    return bridge.onWindowStateChange((state) => {
      setNeedsTrafficLightInset(!state.isFullscreen);
    });
  }, []);

  // Auto-fit once fullscreen mounts if diagram is larger than viewport
  useEffect(() => {
    if (!isFullscreen || !intrinsicSize) {
      return;
    }
    const viewport = fsViewportRef.current;
    if (!viewport || viewport.clientWidth <= 0 || viewport.clientHeight <= 0) {
      return;
    }
    const padding = 64;
    if (
      intrinsicSize.width > viewport.clientWidth - padding ||
      intrinsicSize.height > viewport.clientHeight - padding
    ) {
      setFsZoom(computeFitZoom());
    }
  }, [isFullscreen, intrinsicSize, computeFitZoom]);

  useEffect(() => {
    if (!isFullscreen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        handleCloseFullscreen();
        return;
      }
      if (event.key === '+' || event.key === '=') {
        event.preventDefault();
        setFsZoom((prev) =>
          clampZoom(prev + ZOOM_STEP, FULLSCREEN_MIN_ZOOM, FULLSCREEN_MAX_ZOOM)
        );
        return;
      }
      if (event.key === '-') {
        event.preventDefault();
        setFsZoom((prev) =>
          clampZoom(prev - ZOOM_STEP, FULLSCREEN_MIN_ZOOM, FULLSCREEN_MAX_ZOOM)
        );
        return;
      }
      if (event.key === '0') {
        event.preventDefault();
        handleResetFullscreen();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [isFullscreen, handleCloseFullscreen, handleResetFullscreen]);

  const handleZoomOut = () => {
    setZoom((prev) =>
      clampZoom(prev - ZOOM_STEP, INLINE_MIN_ZOOM, INLINE_MAX_ZOOM)
    );
  };

  const handleZoomIn = () => {
    setZoom((prev) =>
      clampZoom(prev + ZOOM_STEP, INLINE_MIN_ZOOM, INLINE_MAX_ZOOM)
    );
  };

  const handleResetZoom = () => {
    setZoom(1);
  };

  useEffect(() => {
    if (!isFullscreen) {
      return;
    }
    const viewport = fsViewportRef.current;
    if (!viewport) {
      return;
    }
    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      const delta = event.deltaY < 0 ? WHEEL_ZOOM_STEP : -WHEEL_ZOOM_STEP;
      setFsZoom((prev) =>
        clampZoom(prev + delta, FULLSCREEN_MIN_ZOOM, FULLSCREEN_MAX_ZOOM)
      );
    };
    viewport.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      viewport.removeEventListener('wheel', handleWheel);
    };
  }, [isFullscreen]);

  const handleFsPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }
    if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) {
      return;
    }
    dragOriginRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: fsPan.x,
      originY: fsPan.y,
    };
    setIsDragging(true);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const handleFsPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragOriginRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) {
      return;
    }
    setFsPan({
      x: drag.originX + (event.clientX - drag.startX),
      y: drag.originY + (event.clientY - drag.startY),
    });
  };

  const handleFsPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragOriginRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    dragOriginRef.current = null;
    setIsDragging(false);
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  };

  if (streaming) {
    return (
      <div
        data-slot="mermaid-skeleton"
        role="status"
        aria-label="正在生成图表"
        className={cn(
          'flex flex-col gap-3 rounded-item border border-line bg-surface-muted/70 p-4',
          className
        )}
      >
        <div className="flex items-center justify-between">
          <span className="text-ui-xs font-medium text-ink-muted">
            正在生成图表…
          </span>
          <span className="h-2 w-14 animate-pulse rounded-full bg-surface-active" />
        </div>
        <div className="flex h-36 items-center justify-center rounded-chip border border-dashed border-line-strong bg-surface/60">
          <div className="flex items-center gap-3">
            <span className="h-10 w-20 animate-pulse rounded-chip bg-surface-hover" />
            <span className="h-0.5 w-8 animate-pulse bg-line-strong" />
            <span className="h-10 w-20 animate-pulse rounded-chip bg-surface-hover" />
          </div>
        </div>
      </div>
    );
  }

  if (!activeOutcome) {
    return (
      <div
        data-slot="mermaid-skeleton"
        role="status"
        aria-label="正在生成图表"
        className={cn(
          'flex flex-col gap-3 rounded-item border border-line bg-surface-muted/70 p-4',
          className
        )}
      >
        <div className="flex items-center justify-between">
          <span className="text-ui-xs font-medium text-ink-muted">
            正在渲染图表…
          </span>
          <span className="h-2 w-14 animate-pulse rounded-full bg-surface-active" />
        </div>
        <div className="h-32 animate-pulse rounded-chip bg-surface-hover/70" />
      </div>
    );
  }

  if (activeOutcome.status === 'error') {
    return (
      <div
        data-slot="mermaid-fallback"
        className={cn(
          'overflow-hidden rounded-item border border-line bg-surface',
          className
        )}
      >
        <div className="flex items-center justify-between gap-2 border-b border-line-subtle bg-status-warn-bg/60 px-3 py-1.5 text-2xs text-status-warn-ink">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span>图表无法渲染，已显示源码</span>
          </span>
          {compact && onExpand ? (
            <button
              type="button"
              onClick={onExpand}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 text-2xs font-medium text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink"
            >
              <PanelRightOpen className="h-3 w-3" />
              <span>侧栏展开</span>
            </button>
          ) : null}
        </div>
        <pre className="m-0 overflow-auto bg-surface p-3 font-mono text-ui-xs leading-relaxed text-ink">
          <code>{code}</code>
        </pre>
      </div>
    );
  }

  const zoomPercent = `${Math.round(zoom * 100)}%`;
  const fsZoomPercent = `${Math.round(fsZoom * 100)}%`;

  const fullscreenModal =
    isFullscreen && typeof document !== 'undefined'
      ? createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Mermaid 图表全屏预览"
            data-slot="mermaid-fullscreen-modal"
            data-traffic-light-inset={needsTrafficLightInset ? 'true' : undefined}
            onClick={(event) => {
              if (event.target === event.currentTarget) {
                handleCloseFullscreen();
              }
            }}
            className={cn(
              'fixed inset-0 z-50 flex items-center justify-center bg-black/75 px-4 pb-4 backdrop-blur-md sm:px-6 sm:pb-6',
              needsTrafficLightInset ? 'pt-12' : 'pt-4 sm:pt-6'
            )}
          >
            <div className="flex h-full w-full flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl">
              <div className="flex shrink-0 items-center justify-between gap-3 border-b border-line-subtle bg-surface-muted/85 px-4 py-2.5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="font-mono text-ui-xs font-semibold tracking-tight uppercase text-ink">
                    Mermaid
                  </span>
                  <span className="hidden text-2xs text-ink-muted sm:inline">
                    滚轮缩放 · 拖拽平移 · ESC 关闭
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    aria-label="全屏缩小图表"
                    disabled={fsZoom <= FULLSCREEN_MIN_ZOOM}
                    onClick={() =>
                      setFsZoom((prev) =>
                        clampZoom(
                          prev - ZOOM_STEP,
                          FULLSCREEN_MIN_ZOOM,
                          FULLSCREEN_MAX_ZOOM
                        )
                      )
                    }
                    className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <ZoomOut className="h-3.5 w-3.5" />
                  </button>
                  <span
                    data-slot="mermaid-fullscreen-zoom-label"
                    className="min-w-12 text-center font-mono text-ui-xs text-ink-secondary tabular-nums"
                  >
                    {fsZoomPercent}
                  </span>
                  <button
                    type="button"
                    aria-label="全屏放大图表"
                    disabled={fsZoom >= FULLSCREEN_MAX_ZOOM}
                    onClick={() =>
                      setFsZoom((prev) =>
                        clampZoom(
                          prev + ZOOM_STEP,
                          FULLSCREEN_MIN_ZOOM,
                          FULLSCREEN_MAX_ZOOM
                        )
                      )
                    }
                    className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <ZoomIn className="h-3.5 w-3.5" />
                  </button>
                  {intrinsicSize ? (
                    <button
                      type="button"
                      aria-label="适应屏幕"
                      onClick={handleFitFullscreen}
                      className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-2xs text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink"
                    >
                      <Minimize2 className="h-3 w-3" />
                      <span>适应屏幕</span>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    aria-label="全屏重置缩放"
                    onClick={handleResetFullscreen}
                    className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-2xs text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>重置</span>
                  </button>
                  <button
                    type="button"
                    aria-label="关闭全屏预览"
                    onClick={handleCloseFullscreen}
                    className="ml-1 inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border border-line bg-surface text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div
                ref={fsViewportRef}
                data-slot="mermaid-fullscreen-viewport"
                onPointerDown={handleFsPointerDown}
                onPointerMove={handleFsPointerMove}
                onPointerUp={handleFsPointerUp}
                onPointerCancel={handleFsPointerUp}
                className={cn(
                  'relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-surface select-none',
                  isDragging ? 'cursor-grabbing' : 'cursor-grab'
                )}
              >
                <div
                  data-slot="mermaid-fullscreen-canvas"
                  style={{
                    ...(intrinsicSize
                      ? {
                          width: intrinsicSize.width,
                          height: intrinsicSize.height,
                        }
                      : {}),
                    transform: `translate3d(${fsPan.x}px, ${fsPan.y}px, 0) scale(${fsZoom})`,
                    transformOrigin: 'center center',
                  }}
                  className={cn(
                    'shrink-0 p-6',
                    !isDragging && 'transition-transform duration-150'
                  )}
                  dangerouslySetInnerHTML={{ __html: activeOutcome.svg }}
                />
              </div>
            </div>
          </div>,
          document.body
        )
      : null;

  return (
    <>
      <div
        data-slot="mermaid-diagram"
        className={cn(
          'flex flex-col overflow-hidden rounded-item border border-line bg-surface',
          className
        )}
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line-subtle bg-surface-muted/80 px-3 py-1.5">
          <span className="font-mono text-2xs font-medium tracking-tight uppercase text-ink-muted">
            Mermaid
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="缩小图表"
              disabled={zoom <= INLINE_MIN_ZOOM}
              onClick={handleZoomOut}
              className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <span
              data-slot="mermaid-zoom-label"
              className="min-w-11 text-center font-mono text-2xs text-ink-secondary tabular-nums"
            >
              {zoomPercent}
            </span>
            <button
              type="button"
              aria-label="放大图表"
              disabled={zoom >= INLINE_MAX_ZOOM}
              onClick={handleZoomIn}
              className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label="重置缩放"
              onClick={handleResetZoom}
              className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 text-2xs text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink"
            >
              <RotateCcw className="h-3 w-3" />
              <span>重置</span>
            </button>
            {compact && onExpand ? (
              <button
                type="button"
                onClick={onExpand}
                className="ml-1 inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-line bg-surface px-2 text-2xs font-medium text-ink transition-colors hover:bg-surface-hover"
              >
                <PanelRightOpen className="h-3 w-3" />
                <span>侧栏展开</span>
              </button>
            ) : null}
          </div>
        </div>

        <div className="group/mermaid relative flex min-h-0 flex-1 flex-col">
          <button
            type="button"
            aria-label="全屏查看图表"
            title="全屏查看"
            data-slot="mermaid-fullscreen-trigger"
            onClick={handleOpenFullscreen}
            className="absolute top-2.5 right-2.5 z-10 inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-line bg-surface/95 text-ink-secondary shadow-sm backdrop-blur-sm transition-all hover:bg-surface hover:text-ink hover:shadow"
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </button>

          <div
            className={cn(
              'flex-1 overflow-auto bg-surface p-4',
              compact && 'max-h-72'
            )}
          >
            {intrinsicSize ? (
              <div
                style={{
                  width: Math.round(intrinsicSize.width * zoom),
                  height: Math.round(intrinsicSize.height * zoom),
                  margin: '0 auto',
                }}
                className="relative shrink-0"
              >
                <div
                  style={{
                    width: intrinsicSize.width,
                    height: intrinsicSize.height,
                    transform: `scale(${zoom})`,
                    transformOrigin: 'top left',
                  }}
                  className="transition-transform duration-150"
                  dangerouslySetInnerHTML={{ __html: activeOutcome.svg }}
                />
              </div>
            ) : (
              <div
                className={cn(
                  'flex min-w-full items-start',
                  zoom > 1 ? 'justify-start' : 'justify-center'
                )}
              >
                <div
                  style={{
                    transform: `scale(${zoom})`,
                    transformOrigin: zoom > 1 ? 'top left' : 'top center',
                  }}
                  className="transition-transform duration-150"
                  dangerouslySetInnerHTML={{ __html: activeOutcome.svg }}
                />
              </div>
            )}
          </div>
        </div>
      </div>
      {fullscreenModal}
    </>
  );
}
