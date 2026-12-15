import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type FC,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { renderMermaidSVG } from 'beautiful-mermaid';
import { cn } from '@chatbot/shared-ui';
import {
  AlertCircle,
  Maximize2,
  Minus,
  PanelRightOpen,
  Plus,
  RotateCcw,
  X,
} from 'lucide-react';

export interface MermaidDiagramProps {
  readonly code: string;
  readonly streaming?: boolean;
  readonly compact?: boolean;
  readonly onExpand?: () => void;
  readonly className?: string;
}

const MIN_SCALE = 0.5;
const MAX_SCALE = 4;

const DANGLING_LINK = /(?:--|==|-\.|~~)[-.=~]*[>ox]?\s*(?:\|[^|]*\|)?$/;

const isIncompleteDiagram = (code: string, svg: string): boolean => {
  if (/^<svg\b[^>]*\swidth="0"/.test(svg)) return true;
  const lines = code
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('%%'));
  return (
    /^(?:graph|flowchart)\b/i.test(lines[0] ?? '') &&
    lines.slice(1).some((line) => DANGLING_LINK.test(line))
  );
};

const CSS_IMPORT =
  /@import\s*(?:url\(\s*(?:"[^"]*"|'[^']*'|[^)]*)\s*\)|"[^"]*"|'[^']*')[^;]*(?:;|$)/g;

const SVG_STYLE = /<style\b[^>]*>([\s\S]*?)<\/style>/;

const splitSvgStyles = (svg: string) => {
  let css = '';
  let markup = svg;
  for (
    let match = SVG_STYLE.exec(markup);
    match;
    match = SVG_STYLE.exec(markup)
  ) {
    css += match[1];
    markup =
      markup.slice(0, match.index) +
      markup.slice(match.index + match[0].length);
  }
  return {
    markup: markup.replace(
      /(<[^>]*?)\sstyle="([^"]*)"/g,
      '$1 data-aui-style="$2"'
    ),
    css: css.replace(CSS_IMPORT, '').trim(),
  };
};

type StyleRoot = Document | ShadowRoot;
type AdoptedSheet = { readonly sheet: CSSStyleSheet; count: number };

const adoptedStyles = new WeakMap<StyleRoot, Map<string, AdoptedSheet>>();

const SCOPE = '[data-aui-mermaid-svg]';

const adoptStyles = (root: StyleRoot, css: string) => {
  const sheets = adoptedStyles.get(root) ?? new Map<string, AdoptedSheet>();
  adoptedStyles.set(root, sheets);
  let entry = sheets.get(css);
  if (!entry) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    for (const rule of sheet.cssRules) {
      if (rule instanceof CSSStyleRule) {
        rule.selectorText = `:where(${SCOPE}) :is(${rule.selectorText})`;
      }
    }
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
    entry = { sheet, count: 0 };
    sheets.set(css, entry);
  }
  entry.count++;
  const adopted = entry;
  return () => {
    if (--adopted.count > 0) return;
    root.adoptedStyleSheets = root.adoptedStyleSheets.filter(
      (s) => s !== adopted.sheet
    );
    sheets.delete(css);
  };
};

const subscribeNothing = () => () => undefined;

const supportsAdoptedStyles = () =>
  typeof document !== 'undefined' &&
  typeof CSSStyleSheet === 'function' &&
  'replaceSync' in CSSStyleSheet.prototype &&
  'adoptedStyleSheets' in document;

type MermaidSvgProps = Omit<
  ComponentProps<'div'>,
  'dangerouslySetInnerHTML'
> & {
  readonly svg: string;
};

/**
 * Renders SVG without inline `<style>` or `style=""` when constructable
 * stylesheets are available (official assistant-ui MermaidSvg strategy).
 */
function MermaidSvg({ svg, ...props }: MermaidSvgProps) {
  const ref = useRef<HTMLDivElement>(null);
  const constructable = useSyncExternalStore(
    subscribeNothing,
    supportsAdoptedStyles,
    () => false
  );
  const { markup, css } = useMemo(() => splitSvgStyles(svg), [svg]);

  useLayoutEffect(() => {
    const container = ref.current;
    if (!constructable || !container) return;
    for (const el of container.querySelectorAll<SVGElement>(
      '[data-aui-style]'
    )) {
      for (const declaration of (el.dataset['auiStyle'] ?? '').split(';')) {
        const colon = declaration.indexOf(':');
        if (colon <= 0) continue;
        el.style.setProperty(
          declaration.slice(0, colon).trim(),
          declaration.slice(colon + 1).trim()
        );
      }
    }
    if (!css) return;
    const root = container.getRootNode();
    const styleRoot =
      root instanceof ShadowRoot ? root : container.ownerDocument;
    if (!('adoptedStyleSheets' in styleRoot)) return;
    return adoptStyles(styleRoot, css);
  }, [constructable, markup, css]);

  return (
    <div
      ref={ref}
      {...props}
      data-aui-mermaid-svg=""
      dangerouslySetInnerHTML={{ __html: constructable ? markup : svg }}
    />
  );
}

export interface MermaidZoomProps {
  readonly svg: string;
  readonly children: ReactNode;
}

function MermaidZoom({ svg, children }: MermaidZoomProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [transform, setTransform] = useState({ x: 0, y: 0, scale: 1 });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    readonly startX: number;
    readonly startY: number;
    readonly originX: number;
    readonly originY: number;
  } | null>(null);
  const transformRef = useRef(transform);
  transformRef.current = transform;

  const zoomSvg = useMemo(
    () =>
      svg
        .replace(/id="([^"]+)"/g, 'id="$1-zoom"')
        .replace(/url\(#([^)]+)\)/g, 'url(#$1-zoom)')
        .replace(/(href|xlink:href)="#([^"]+)"/g, '$1="#$2-zoom"'),
    [svg]
  );

  const handleClose = useCallback(() => {
    drag.current = null;
    setIsOpen(false);
    setTransform({ x: 0, y: 0, scale: 1 });
    triggerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        handleClose();
        return;
      }
      if (e.key !== 'Tab') return;
      const focusables = overlayRef.current?.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'
      );
      const first = focusables?.[0];
      const last = focusables?.[focusables.length - 1];
      if (!first || !last) return;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [isOpen, handleClose]);

  useEffect(() => {
    if (!isOpen) return;
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = originalOverflow;
    };
  }, [isOpen]);

  useEffect(() => {
    if (isOpen) closeRef.current?.focus();
  }, [isOpen]);

  const zoomBy = useCallback((factor: number, cx?: number, cy?: number) => {
    setTransform((t) => {
      const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, t.scale * factor));
      const ratio = scale / t.scale;
      if (cx === undefined || cy === undefined) {
        const viewport = viewportRef.current;
        cx = (viewport?.clientWidth ?? 0) / 2;
        cy = (viewport?.clientHeight ?? 0) / 2;
      }
      return {
        scale,
        x: cx - (cx - t.x) * ratio,
        y: cy - (cy - t.y) * ratio,
      };
    });
  }, []);

  // Native non-passive wheel listener avoids passive-listener warnings in Chrome/Electron.
  useEffect(() => {
    if (!isOpen) return;
    const viewport = viewportRef.current;
    if (!viewport) return;
    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = viewport.getBoundingClientRect();
      zoomBy(
        Math.exp(-e.deltaY * 0.0015),
        e.clientX - rect.left,
        e.clientY - rect.top
      );
    };
    viewport.addEventListener('wheel', handleWheel, { passive: false });
    return () => viewport.removeEventListener('wheel', handleWheel);
  }, [isOpen, zoomBy]);

  const onPointerDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const t = transformRef.current;
    drag.current = {
      startX: e.clientX,
      startY: e.clientY,
      originX: t.x,
      originY: t.y,
    };
  }, []);

  const onPointerMove = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
    setTransform((t) => ({
      ...t,
      x: d.originX + e.clientX - d.startX,
      y: d.originY + e.clientY - d.startY,
    }));
  }, []);

  const onPointerUp = useCallback(() => {
    drag.current = null;
  }, []);

  return (
    <div
      data-slot="mermaid-zoom-wrap"
      className="aui-mermaid-zoom-wrap group/mermaid relative"
    >
      {children}
      <button
        ref={triggerRef}
        type="button"
        data-slot="mermaid-zoom-trigger"
        aria-label="全屏查看图表"
        title="全屏查看"
        onClick={() => setIsOpen(true)}
        className="aui-mermaid-zoom-trigger absolute top-2.5 right-2.5 z-10 inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-line bg-surface/95 text-ink-secondary shadow-sm backdrop-blur-sm transition hover:border-line-strong hover:bg-surface hover:text-ink"
      >
        <Maximize2 className="size-3.5" />
      </button>
      {isOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={overlayRef}
            data-slot="mermaid-zoom-overlay"
            role="dialog"
            aria-modal="true"
            aria-label="Mermaid 图表全屏预览"
            className="aui-mermaid-zoom-overlay fixed inset-0 z-50 bg-surface"
          >
            <div
              ref={viewportRef}
              data-slot="mermaid-zoom-viewport"
              className="aui-mermaid-zoom-viewport h-full w-full cursor-grab touch-none overflow-hidden select-none active:cursor-grabbing"
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
            >
              <MermaidSvg
                data-slot="mermaid-zoom-content"
                className="aui-mermaid-zoom-content flex h-full w-full items-center justify-center p-10 [&_svg]:max-h-[82vh] [&_svg]:max-w-[90vw]"
                style={{
                  transform: `translate(${transform.x}px, ${transform.y}px) scale(${transform.scale})`,
                  transformOrigin: '0 0',
                }}
                svg={zoomSvg}
              />
            </div>
            <div
              data-slot="mermaid-zoom-toolbar"
              className="aui-mermaid-zoom-toolbar absolute top-4 right-4 flex items-center gap-1 rounded-lg border border-line bg-surface/95 p-1 shadow-sm backdrop-blur-sm"
            >
              <button
                type="button"
                aria-label="放大图表"
                onClick={() => zoomBy(1.25)}
                className="cursor-pointer rounded-sm p-1.5 text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink"
              >
                <Plus className="size-4" />
              </button>
              <button
                type="button"
                aria-label="缩小图表"
                onClick={() => zoomBy(0.8)}
                className="cursor-pointer rounded-sm p-1.5 text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink"
              >
                <Minus className="size-4" />
              </button>
              <button
                type="button"
                aria-label="重置缩放"
                onClick={() => setTransform({ x: 0, y: 0, scale: 1 })}
                className="cursor-pointer rounded-sm p-1.5 text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink"
              >
                <RotateCcw className="size-4" />
              </button>
              <button
                ref={closeRef}
                type="button"
                aria-label="关闭全屏预览"
                onClick={handleClose}
                className="cursor-pointer rounded-sm p-1.5 text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink"
              >
                <X className="size-4" />
              </button>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}

// Secondary fallback for diagram types not supported by beautiful-mermaid
// (e.g. gantt, pie, mindmap, or legacy semicolon header syntax).
const MAX_FALLBACK_CACHE = 64;
const mermaidFallbackCache = new Map<string, string>();
let mermaidInitialized = false;
let mermaidRenderSequence = 0;
let mermaidRenderQueue: Promise<void> = Promise.resolve();

function enqueueMermaidFallback<T>(task: () => Promise<T>): Promise<T> {
  const next = mermaidRenderQueue.then(task, task);
  mermaidRenderQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function cacheFallbackSvg(key: string, svg: string): void {
  if (mermaidFallbackCache.size >= MAX_FALLBACK_CACHE) {
    const oldest = mermaidFallbackCache.keys().next().value;
    if (oldest !== undefined) {
      mermaidFallbackCache.delete(oldest);
    }
  }
  mermaidFallbackCache.set(key, svg);
}

type FallbackOutcome =
  | { readonly key: string; readonly status: 'ready'; readonly svg: string }
  | { readonly key: string; readonly status: 'error' };

const MermaidDiagramImpl: FC<MermaidDiagramProps> = ({
  code,
  streaming = false,
  compact = false,
  onExpand,
  className,
}) => {
  const reactId = useId();
  const trimmedCode = code.trim();

  // Primary path: synchronous zero-DOM rendering via beautiful-mermaid (official assistant-ui).
  const syncResult = useMemo(() => {
    if (streaming || !trimmedCode) {
      return null;
    }
    try {
      const svg = renderMermaidSVG(trimmedCode, {
        bg: 'var(--ui-surface)',
        fg: 'var(--ui-ink)',
        muted: 'var(--ui-ink-muted)',
        border: 'var(--ui-line-strong)',
        accent: 'var(--ui-ink)',
        transparent: true,
      });
      if (isIncompleteDiagram(trimmedCode, svg)) {
        return { svg: null, error: true as const };
      }
      return { svg, error: false as const };
    } catch {
      return { svg: null, error: true as const };
    }
  }, [streaming, trimmedCode]);

  const cachedFallbackSvg =
    !streaming && syncResult?.error
      ? (mermaidFallbackCache.get(trimmedCode) ?? null)
      : null;

  const [fallbackOutcome, setFallbackOutcome] =
    useState<FallbackOutcome | null>(null);

  const needsAsyncFallback = Boolean(
    !streaming &&
      trimmedCode &&
      syncResult?.error &&
      cachedFallbackSvg === null
  );

  useEffect(() => {
    if (!needsAsyncFallback) {
      return;
    }

    let cancelled = false;
    const safePrefix = reactId.replace(/[^a-zA-Z0-9_-]/g, '');
    const diagramId = `mermaid-${safePrefix}-${++mermaidRenderSequence}`;

    void (async () => {
      try {
        const rendered = await enqueueMermaidFallback(async () => {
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
          setFallbackOutcome({ key: trimmedCode, status: 'error' });
          return;
        }
        cacheFallbackSvg(trimmedCode, svg);
        setFallbackOutcome({ key: trimmedCode, status: 'ready', svg });
      } catch {
        if (typeof document !== 'undefined') {
          document.getElementById(`d${diagramId}`)?.remove();
          document.getElementById(diagramId)?.remove();
        }
        if (!cancelled) {
          setFallbackOutcome({ key: trimmedCode, status: 'error' });
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [needsAsyncFallback, reactId, trimmedCode]);

  if (streaming) {
    return (
      <div
        data-slot="mermaid-skeleton"
        role="status"
        aria-label="正在生成图表"
        className={cn(
          'aui-mermaid-skeleton flex h-32 animate-pulse items-center justify-center gap-3 rounded-item border border-line bg-surface-muted/70 p-4',
          className
        )}
      >
        <div className="h-8 w-20 rounded-md bg-surface-hover" />
        <div className="h-px w-10 bg-line-strong" />
        <div className="h-8 w-20 rounded-md bg-surface-hover" />
        <div className="h-px w-10 bg-line-strong" />
        <div className="h-8 w-20 rounded-md bg-surface-hover" />
      </div>
    );
  }

  const activeFallback =
    fallbackOutcome?.key === trimmedCode ? fallbackOutcome : null;

  const resolvedSvg =
    syncResult?.svg ??
    cachedFallbackSvg ??
    (activeFallback?.status === 'ready' ? activeFallback.svg : null);

  if (needsAsyncFallback && !activeFallback) {
    return (
      <div
        data-slot="mermaid-skeleton"
        role="status"
        aria-label="正在生成图表"
        className={cn(
          'aui-mermaid-skeleton flex h-32 animate-pulse items-center justify-center gap-3 rounded-item border border-line bg-surface-muted/70 p-4',
          className
        )}
      >
        <div className="h-8 w-20 rounded-md bg-surface-hover" />
        <div className="h-px w-10 bg-line-strong" />
        <div className="h-8 w-20 rounded-md bg-surface-hover" />
      </div>
    );
  }

  if (!resolvedSvg) {
    return (
      <div
        data-slot="mermaid-fallback"
        className={cn(
          'aui-mermaid-fallback overflow-hidden rounded-item border border-line bg-surface',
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

  return (
    <div
      data-slot="mermaid-diagram"
      className={cn(
        'flex flex-col overflow-hidden rounded-item border border-line bg-surface-muted/45',
        className
      )}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line-subtle bg-surface-muted/80 px-3 py-1.5">
        <span className="font-mono text-2xs font-medium tracking-tight lowercase text-ink-muted">
          mermaid
        </span>
        {compact && onExpand ? (
          <button
            type="button"
            onClick={onExpand}
            className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-line bg-surface px-2 text-2xs font-medium text-ink transition-colors hover:bg-surface-hover"
          >
            <PanelRightOpen className="h-3 w-3" />
            <span>侧栏展开</span>
          </button>
        ) : null}
      </div>

      <MermaidZoom svg={resolvedSvg}>
        <MermaidSvg
          className={cn(
            'aui-mermaid-diagram overflow-x-auto bg-surface p-3 [&_svg]:mx-auto [&_svg]:h-auto [&_svg]:max-w-full',
            compact && 'max-h-96 overflow-y-auto'
          )}
          svg={resolvedSvg}
        />
      </MermaidZoom>
    </div>
  );
};

const MermaidDiagram = memo(
  MermaidDiagramImpl
) as unknown as FC<MermaidDiagramProps> & {
  Zoom: typeof MermaidZoom;
};

MermaidDiagram.displayName = 'MermaidDiagram';
MermaidDiagram.Zoom = MermaidZoom;

export { MermaidDiagram, MermaidZoom };
