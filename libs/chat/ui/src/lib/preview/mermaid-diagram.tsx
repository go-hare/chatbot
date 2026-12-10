import { useEffect, useId, useState } from 'react';
import { cn } from '@chatbot/shared-ui';
import {
  AlertCircle,
  PanelRightOpen,
  RotateCcw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 2.5;
const ZOOM_STEP = 0.25;

let mermaidInitialized = false;
let mermaidRenderSequence = 0;

type MermaidRenderOutcome =
  | { readonly key: string; readonly status: 'ready'; readonly svg: string }
  | { readonly key: string; readonly status: 'error' };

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
        const { default: mermaid } = await import('mermaid');
        if (cancelled) {
          return;
        }
        if (!mermaidInitialized) {
          mermaid.initialize({
            startOnLoad: false,
            securityLevel: 'strict',
            theme: 'neutral',
          });
          mermaidInitialized = true;
        }

        const rendered = await mermaid.render(diagramId, trimmedCode);
        if (cancelled) {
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

  const handleZoomOut = () => {
    setZoom((prev) =>
      Math.max(MIN_ZOOM, Math.round((prev - ZOOM_STEP) * 100) / 100)
    );
  };

  const handleZoomIn = () => {
    setZoom((prev) =>
      Math.min(MAX_ZOOM, Math.round((prev + ZOOM_STEP) * 100) / 100)
    );
  };

  const handleResetZoom = () => {
    setZoom(1);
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

  const activeOutcome = outcome?.key === trimmedCode ? outcome : null;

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

  return (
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
            disabled={zoom <= MIN_ZOOM}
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
            disabled={zoom >= MAX_ZOOM}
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

      <div
        className={cn(
          'flex flex-1 items-start justify-center overflow-auto bg-surface p-4',
          compact && 'max-h-72'
        )}
      >
        <div
          style={{
            transform: `scale(${zoom})`,
            transformOrigin: 'top center',
          }}
          className="transition-transform duration-150"
          dangerouslySetInnerHTML={{ __html: activeOutcome.svg }}
        />
      </div>
    </div>
  );
}
