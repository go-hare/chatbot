import { useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@chatbot/shared-ui';
import { Check, Code2, Copy, Eye, RotateCw } from 'lucide-react';
import {
  PREVIEW_VIEWPORT_WIDTHS,
  ViewportSwitcher,
  type PreviewViewport,
} from './browser-webview';
import { ShikiCodeBlock } from './shiki-code-block';

export function buildWebPreviewDocument(
  html: string,
  language: 'html' | 'svg'
): string {
  if (language === 'svg') {
    return [
      '<!doctype html>',
      '<html>',
      '<head>',
      '<meta charset="utf-8" />',
      '<meta name="viewport" content="width=device-width, initial-scale=1" />',
      '<style>',
      'html, body { margin: 0; padding: 16px; min-height: 100vh; box-sizing: border-box; display: flex; align-items: center; justify-content: center; background: transparent; }',
      'svg { max-width: 100%; max-height: 100%; height: auto; display: block; }',
      '</style>',
      '</head>',
      `<body>${html}</body>`,
      '</html>',
    ].join('');
  }
  return html;
}

export interface WebPreviewProps {
  readonly html: string;
  readonly title?: string;
  readonly language?: 'html' | 'svg';
  readonly className?: string;
}

export function WebPreview({
  html,
  title,
  language = 'html',
  className,
}: WebPreviewProps) {
  const [mode, setMode] = useState<'preview' | 'source'>('preview');
  const [viewport, setViewport] = useState<PreviewViewport>('desktop');
  const [reloadKey, setReloadKey] = useState(0);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const preparedDoc = useMemo(
    () => buildWebPreviewDocument(html, language),
    [html, language]
  );

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(html);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1600);
    } catch {
      // Clipboard unavailable in restricted contexts.
    }
  };

  return (
    <div
      data-slot="web-preview"
      className={cn(
        'flex h-full min-h-[320px] flex-col overflow-hidden rounded-item border border-line bg-surface',
        className
      )}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line-subtle bg-surface-muted/80 px-3 py-1.5">
        <div
          role="tablist"
          aria-label="预览模式"
          className="inline-flex items-center rounded-chip bg-surface-subtle p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'preview'}
            onClick={() => setMode('preview')}
            className={cn(
              'inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-2xs font-medium transition-colors',
              mode === 'preview'
                ? 'bg-surface text-ink shadow-card'
                : 'text-ink-muted hover:text-ink'
            )}
          >
            <Eye className="h-3 w-3" />
            <span>预览</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'source'}
            onClick={() => setMode('source')}
            className={cn(
              'inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-2xs font-medium transition-colors',
              mode === 'source'
                ? 'bg-surface text-ink shadow-card'
                : 'text-ink-muted hover:text-ink'
            )}
          >
            <Code2 className="h-3 w-3" />
            <span>源码</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          {mode === 'preview' ? (
            <>
              <ViewportSwitcher value={viewport} onChange={setViewport} />
              <button
                type="button"
                aria-label="刷新预览"
                onClick={() => setReloadKey((prev) => prev + 1)}
                className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-2 text-2xs font-medium text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink"
              >
                <RotateCw className="h-3 w-3" />
                <span>刷新</span>
              </button>
            </>
          ) : null}

          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-2 text-2xs font-medium text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink"
          >
            {copied ? (
              <>
                <Check className="h-3 w-3 text-status-online" />
                <span>已复制</span>
              </>
            ) : (
              <>
                <Copy className="h-3 w-3" />
                <span>复制源码</span>
              </>
            )}
          </button>
        </div>
      </div>

      {mode === 'preview' ? (
        <div
          className={cn(
            'flex min-h-0 flex-1 justify-center overflow-auto bg-surface-tint',
            viewport !== 'desktop' && 'p-3'
          )}
        >
          <div
            data-slot="web-preview-viewport"
            data-viewport={viewport}
            style={{ width: PREVIEW_VIEWPORT_WIDTHS[viewport] }}
            className={cn(
              'h-full max-w-full bg-surface transition-[width] duration-150',
              viewport !== 'desktop' &&
                'overflow-hidden rounded-item border border-line shadow-card'
            )}
          >
            <iframe
              key={reloadKey}
              data-slot="web-preview-iframe"
              data-reload-key={reloadKey}
              title={title ?? (language === 'svg' ? 'SVG 预览' : 'HTML 预览')}
              sandbox={language === 'svg' ? '' : 'allow-scripts'}
              srcDoc={preparedDoc}
              className="h-full min-h-[260px] w-full border-0 bg-surface"
            />
          </div>
        </div>
      ) : (
        <ShikiCodeBlock
          code={html}
          language={language === 'svg' ? 'xml' : 'html'}
          showHeader={false}
          className="flex-1 rounded-none border-0"
        />
      )}
    </div>
  );
}
