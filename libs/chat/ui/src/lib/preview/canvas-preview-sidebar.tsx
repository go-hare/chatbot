import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  formatByteSize,
  type PreviewItem,
} from '@chatbot/shared-util-domain';
import { FileTypeBadge, cn } from '@chatbot/shared-ui';
import {
  AlertCircle,
  Check,
  Code2,
  Copy,
  Download,
  Eye,
  FileCode2,
  FileText,
  FolderGit2,
  GitBranch,
  Globe,
  Image as ImageIcon,
  Paperclip,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { BrowserWebView } from './browser-webview';
import { FileTree } from './file-tree';
import { MermaidDiagram } from './mermaid-diagram';
import { ShikiCodeBlock } from './shiki-code-block';
import { StandaloneMarkdown } from './standalone-markdown';
import { WebPreview } from './web-preview';

const DEFAULT_SIDEBAR_WIDTH = 480;
const MIN_SIDEBAR_WIDTH = 340;
const MAX_SIDEBAR_WIDTH = 720;

const MIN_IMAGE_ZOOM = 0.5;
const MAX_IMAGE_ZOOM = 3;
const IMAGE_ZOOM_STEP = 0.25;

const SAFE_RASTER_IMAGE_MIMES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/avif',
]);

const EXTENSION_LANGUAGE_MAP: Readonly<Record<string, string>> = {
  md: 'markdown',
  markdown: 'markdown',
  txt: 'text',
  log: 'text',
  ts: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  jsx: 'jsx',
  mjs: 'javascript',
  cjs: 'javascript',
  go: 'go',
  py: 'python',
  json: 'json',
  yaml: 'yaml',
  yml: 'yaml',
  css: 'css',
  html: 'html',
  htm: 'html',
  sql: 'sql',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  mmd: 'mermaid',
  mermaid: 'mermaid',
  csv: 'csv',
  rs: 'rust',
  java: 'java',
  xml: 'xml',
  c: 'c',
  cpp: 'cpp',
  diff: 'diff',
  patch: 'diff',
};

const TEXT_MIME_LANGUAGE_MAP: Readonly<Record<string, string>> = {
  'text/plain': 'text',
  'text/markdown': 'markdown',
  'text/html': 'html',
  'text/css': 'css',
  'text/csv': 'csv',
  'text/javascript': 'javascript',
  'text/typescript': 'typescript',
  'text/xml': 'xml',
  'text/x-python': 'python',
  'text/x-go': 'go',
  'application/json': 'json',
  'application/xml': 'xml',
  'application/javascript': 'javascript',
  'application/typescript': 'typescript',
  'application/x-yaml': 'yaml',
  'application/yaml': 'yaml',
  'application/sql': 'sql',
};

export type FilePreviewRoute =
  | { readonly kind: 'raster-image' }
  | { readonly kind: 'svg' }
  | { readonly kind: 'audio' }
  | { readonly kind: 'video' }
  | { readonly kind: 'pdf' }
  | {
      readonly kind: 'text';
      readonly subkind: 'markdown' | 'mermaid' | 'html' | 'code';
      readonly language: string;
    }
  | { readonly kind: 'binary' };

function extractExtension(filename: string): string {
  const clean = filename.split('?')[0]?.split('#')[0] ?? filename;
  const lastDot = clean.lastIndexOf('.');
  if (lastDot === -1 || lastDot === clean.length - 1) {
    return '';
  }
  return clean.slice(lastDot + 1).toLowerCase();
}

export function classifyFilePreview(
  mimeType: string,
  title: string
): FilePreviewRoute {
  const normalizedMime = mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  const ext = extractExtension(title);

  if (SAFE_RASTER_IMAGE_MIMES.has(normalizedMime)) {
    return { kind: 'raster-image' };
  }
  if (normalizedMime === 'image/svg+xml' || ext === 'svg') {
    return { kind: 'svg' };
  }
  if (normalizedMime.startsWith('audio/')) {
    return { kind: 'audio' };
  }
  if (normalizedMime.startsWith('video/')) {
    return { kind: 'video' };
  }
  if (normalizedMime === 'application/pdf' || ext === 'pdf') {
    return { kind: 'pdf' };
  }

  const extLang = EXTENSION_LANGUAGE_MAP[ext];
  const mimeLang =
    TEXT_MIME_LANGUAGE_MAP[normalizedMime] ??
    (normalizedMime.startsWith('text/') ? 'text' : undefined);
  const resolvedLang = extLang ?? mimeLang;

  if (resolvedLang) {
    if (resolvedLang === 'markdown') {
      return { kind: 'text', subkind: 'markdown', language: 'markdown' };
    }
    if (resolvedLang === 'mermaid') {
      return { kind: 'text', subkind: 'mermaid', language: 'text' };
    }
    if (resolvedLang === 'html') {
      return { kind: 'text', subkind: 'html', language: 'html' };
    }
    return { kind: 'text', subkind: 'code', language: resolvedLang };
  }

  return { kind: 'binary' };
}

function clampSidebarWidth(width: number): number {
  return Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, width));
}

function triggerUrlDownload(url: string, filename: string): void {
  if (!url || typeof document === 'undefined') {
    return;
  }
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener noreferrer';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

function triggerTextDownload(text: string, filename: string): void {
  if (typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return;
  }
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const blobUrl = URL.createObjectURL(blob);
  try {
    triggerUrlDownload(blobUrl, filename);
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

function resolveTypePill(
  item: PreviewItem,
  fileRoute: FilePreviewRoute | null
): string {
  switch (item.kind) {
    case 'code':
      return item.language.toUpperCase() || 'CODE';
    case 'html':
      return item.language === 'svg' ? 'SVG' : 'HTML';
    case 'markdown':
      return 'Markdown';
    case 'mermaid':
      return 'Mermaid';
    case 'file-tree':
      return '文件树';
    case 'webview':
      return 'WEBVIEW';
    case 'file': {
      if (!fileRoute) {
        return '文件';
      }
      switch (fileRoute.kind) {
        case 'raster-image':
          return '图片';
        case 'svg':
          return 'SVG';
        case 'audio':
          return '音频';
        case 'video':
          return '视频';
        case 'pdf':
          return 'PDF';
        case 'text':
          return fileRoute.subkind === 'markdown'
            ? 'Markdown'
            : fileRoute.subkind === 'mermaid'
              ? 'Mermaid'
              : fileRoute.subkind === 'html'
                ? 'HTML'
                : fileRoute.language.toUpperCase();
        case 'binary':
          return '文件';
      }
    }
  }
}

function renderKindIcon(
  item: PreviewItem,
  fileRoute: FilePreviewRoute | null
) {
  switch (item.kind) {
    case 'code':
      return <FileCode2 className="h-4 w-4 shrink-0 text-ink-secondary" />;
    case 'html':
      return <Globe className="h-4 w-4 shrink-0 text-ink-secondary" />;
    case 'markdown':
      return <FileText className="h-4 w-4 shrink-0 text-ink-secondary" />;
    case 'mermaid':
      return <GitBranch className="h-4 w-4 shrink-0 text-ink-secondary" />;
    case 'file-tree':
      return <FolderGit2 className="h-4 w-4 shrink-0 text-ink-secondary" />;
    case 'webview':
      return <Globe className="h-4 w-4 shrink-0 text-ink-secondary" />;
    case 'file':
      if (fileRoute?.kind === 'raster-image' || fileRoute?.kind === 'svg') {
        return <ImageIcon className="h-4 w-4 shrink-0 text-ink-secondary" />;
      }
      if (fileRoute?.kind === 'text') {
        return <FileCode2 className="h-4 w-4 shrink-0 text-ink-secondary" />;
      }
      return <Paperclip className="h-4 w-4 shrink-0 text-ink-secondary" />;
  }
}

type FetchOutcome =
  | { readonly key: string; readonly status: 'ready'; readonly text: string }
  | { readonly key: string; readonly status: 'error'; readonly message: string };

export interface CanvasPreviewSidebarProps {
  readonly item: PreviewItem | null;
  readonly onClose: () => void;
  readonly className?: string;
}

export function CanvasPreviewSidebar({
  item,
  onClose,
  className,
}: CanvasPreviewSidebarProps) {
  const [width, setWidth] = useState(DEFAULT_SIDEBAR_WIDTH);
  const [isResizing, setIsResizing] = useState(false);
  const [viewModeState, setViewModeState] = useState<{
    readonly itemId: string;
    readonly mode: 'preview' | 'source';
  }>({ itemId: '', mode: 'preview' });
  const [imageZoomState, setImageZoomState] = useState<{
    readonly itemId: string;
    readonly zoom: number;
  }>({ itemId: '', zoom: 1 });
  const [copied, setCopied] = useState(false);
  const [fetchOutcome, setFetchOutcome] = useState<FetchOutcome | null>(null);
  const [retryToken, setRetryToken] = useState(0);

  const copyTimerRef = useRef<number | null>(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);

  const fileRoute = useMemo<FilePreviewRoute | null>(() => {
    if (!item || item.kind !== 'file') {
      return null;
    }
    return classifyFilePreview(item.mimeType, item.title);
  }, [item]);

  const needsTextFetch = Boolean(
    item &&
      item.kind === 'file' &&
      item.url &&
      fileRoute &&
      (fileRoute.kind === 'text' || fileRoute.kind === 'svg')
  );

  const fetchKey =
    item && item.kind === 'file' && needsTextFetch
      ? `${item.id}:${item.url}:${retryToken}`
      : null;

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      resizeCleanupRef.current?.();
    };
  }, []);

  useEffect(() => {
    if (!item) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [item, onClose]);

  useEffect(() => {
    if (!fetchKey || !item || item.kind !== 'file') {
      return;
    }

    const controller = new AbortController();
    const targetUrl = item.url;

    void (async () => {
      try {
        const response = await fetch(targetUrl, {
          credentials: 'include',
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        const text = await response.text();
        if (!controller.signal.aborted) {
          setFetchOutcome({ key: fetchKey, status: 'ready', text });
        }
      } catch (error) {
        if (controller.signal.aborted) {
          return;
        }
        const message =
          error instanceof Error ? error.message : '无法加载文件内容';
        setFetchOutcome({ key: fetchKey, status: 'error', message });
      }
    })();

    return () => {
      controller.abort();
    };
  }, [fetchKey, item]);

  const handleResizeStart = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      resizeCleanupRef.current?.();

      const startX = event.clientX;
      const startWidth = width;
      setIsResizing(true);

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const delta = startX - moveEvent.clientX;
        setWidth(clampSidebarWidth(startWidth + delta));
      };

      const handlePointerUp = () => {
        setIsResizing(false);
        cleanup();
      };

      const cleanup = () => {
        window.removeEventListener('pointermove', handlePointerMove);
        window.removeEventListener('pointerup', handlePointerUp);
        window.removeEventListener('pointercancel', handlePointerUp);
        resizeCleanupRef.current = null;
      };

      window.addEventListener('pointermove', handlePointerMove);
      window.addEventListener('pointerup', handlePointerUp);
      window.addEventListener('pointercancel', handlePointerUp);
      resizeCleanupRef.current = cleanup;
    },
    [width]
  );

  if (!item) {
    return null;
  }

  const activeFetch =
    fetchKey && fetchOutcome?.key === fetchKey ? fetchOutcome : null;

  const viewMode: 'preview' | 'source' =
    viewModeState.itemId === item.id ? viewModeState.mode : 'preview';

  const setViewMode = (mode: 'preview' | 'source') => {
    setViewModeState({ itemId: item.id, mode });
  };

  const imageZoom =
    imageZoomState.itemId === item.id ? imageZoomState.zoom : 1;

  const setImageZoom = (nextZoom: number) => {
    setImageZoomState({
      itemId: item.id,
      zoom: Math.min(
        MAX_IMAGE_ZOOM,
        Math.max(MIN_IMAGE_ZOOM, Math.round(nextZoom * 100) / 100)
      ),
    });
  };

  const supportsSourceToggle =
    item.kind === 'markdown' ||
    item.kind === 'mermaid' ||
    (item.kind === 'file' &&
      fileRoute?.kind === 'text' &&
      (fileRoute.subkind === 'markdown' || fileRoute.subkind === 'mermaid') &&
      activeFetch?.status === 'ready');

  const copyableText: string | null = (() => {
    switch (item.kind) {
      case 'code':
        return item.code;
      case 'html':
        return item.html;
      case 'markdown':
        return item.markdown;
      case 'mermaid':
        return item.code;
      case 'file':
        return activeFetch?.status === 'ready' ? activeFetch.text : null;
      case 'file-tree':
      case 'webview':
        return null;
    }
  })();

  const canDownload =
    (item.kind === 'file' && Boolean(item.url)) || copyableText !== null;

  const handleCopy = async () => {
    if (copyableText === null) {
      return;
    }
    try {
      await navigator.clipboard.writeText(copyableText);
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

  const handleDownload = () => {
    if (item.kind === 'file' && item.url) {
      triggerUrlDownload(item.url, item.title);
      return;
    }
    if (copyableText !== null) {
      triggerTextDownload(copyableText, item.title);
    }
  };

  const typePill = resolveTypePill(item, fileRoute);
  const headerTitle =
    item.kind === 'webview' ? item.title || '网页预览' : item.title;

  const renderFileBody = () => {
    if (item.kind !== 'file' || !fileRoute) {
      return null;
    }

    switch (fileRoute.kind) {
      case 'raster-image':
        return (
          <div
            data-slot="preview-image-viewer"
            className="flex h-full flex-col bg-surface-tint"
          >
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line-subtle bg-surface px-3.5 py-2">
              <div className="flex items-center gap-2 text-2xs text-ink-muted tabular-nums">
                {item.width && item.height ? (
                  <span>
                    {item.width} × {item.height}
                  </span>
                ) : null}
                {item.size !== undefined ? (
                  <span>{formatByteSize(item.size)}</span>
                ) : null}
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  aria-label="缩小图片"
                  disabled={imageZoom <= MIN_IMAGE_ZOOM}
                  onClick={() => setImageZoom(imageZoom - IMAGE_ZOOM_STEP)}
                  className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ZoomOut className="h-3.5 w-3.5" />
                </button>
                <span className="min-w-11 text-center font-mono text-2xs text-ink-secondary tabular-nums">
                  {Math.round(imageZoom * 100)}%
                </span>
                <button
                  type="button"
                  aria-label="放大图片"
                  disabled={imageZoom >= MAX_IMAGE_ZOOM}
                  onClick={() => setImageZoom(imageZoom + IMAGE_ZOOM_STEP)}
                  className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="重置图片缩放"
                  onClick={() => setImageZoom(1)}
                  className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 text-2xs text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>重置</span>
                </button>
              </div>
            </div>

            <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6">
              <img
                src={item.url}
                alt={item.title}
                style={{ transform: `scale(${imageZoom})` }}
                className="max-h-full max-w-full rounded-item object-contain shadow-card transition-transform duration-150 select-none"
              />
            </div>
          </div>
        );

      case 'audio':
        return (
          <div className="flex h-full flex-col items-center justify-center gap-4 p-6">
            <FileTypeBadge filename={item.title} mimeType={item.mimeType} />
            <div className="text-ui font-medium text-ink">{item.title}</div>
            <audio
              controls
              src={item.url}
              className="w-full max-w-sm"
            />
          </div>
        );

      case 'video':
        return (
          <div className="flex h-full items-center justify-center bg-surface-tint p-4">
            <video
              controls
              src={item.url}
              className="max-h-full max-w-full rounded-item shadow-card"
            />
          </div>
        );

      case 'pdf':
        return (
          <iframe
            data-slot="preview-pdf-iframe"
            src={item.url}
            title={item.title}
            className="h-full w-full border-0 bg-surface"
          />
        );

      case 'svg':
      case 'text': {
        if (!activeFetch) {
          return (
            <div
              data-slot="preview-file-loading"
              role="status"
              aria-label="正在加载文件内容"
              className="space-y-3 p-5"
            >
              <div className="h-4 w-1/3 animate-pulse rounded bg-surface-hover" />
              <div className="h-3 w-full animate-pulse rounded bg-surface-muted" />
              <div className="h-3 w-5/6 animate-pulse rounded bg-surface-muted" />
              <div className="h-3 w-4/6 animate-pulse rounded bg-surface-muted" />
            </div>
          );
        }

        if (activeFetch.status === 'error') {
          return (
            <div
              data-slot="preview-file-error"
              className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center"
            >
              <span className="flex h-10 w-10 items-center justify-center rounded-full bg-danger-bg text-danger">
                <AlertCircle className="h-5 w-5" />
              </span>
              <div className="space-y-1">
                <p className="text-ui font-medium text-ink">文件内容加载失败</p>
                <p className="text-ui-xs text-ink-muted">
                  {activeFetch.message}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setRetryToken((prev) => prev + 1)}
                  className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-chip border border-line bg-surface px-3 text-ui-xs font-medium text-ink transition-colors hover:bg-surface-muted"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>重试</span>
                </button>
                <a
                  href={item.url}
                  download={item.title}
                  rel="noopener noreferrer"
                  className="inline-flex h-8 items-center gap-1.5 rounded-chip bg-surface-inverse px-3 text-ui-xs font-medium text-surface transition-colors hover:bg-surface-inverse-hover"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>下载原文件</span>
                </a>
              </div>
            </div>
          );
        }

        if (fileRoute.kind === 'svg') {
          return (
            <WebPreview
              html={activeFetch.text}
              title={item.title}
              language="svg"
              className="h-full rounded-none border-0"
            />
          );
        }

        switch (fileRoute.subkind) {
          case 'html':
            return (
              <WebPreview
                html={activeFetch.text}
                title={item.title}
                language="html"
                className="h-full rounded-none border-0"
              />
            );
          case 'markdown':
            return viewMode === 'source' ? (
              <ShikiCodeBlock
                code={activeFetch.text}
                language="markdown"
                showHeader={false}
                className="h-full rounded-none border-0"
              />
            ) : (
              <div className="h-full overflow-auto p-5">
                <StandaloneMarkdown content={activeFetch.text} />
              </div>
            );
          case 'mermaid':
            return viewMode === 'source' ? (
              <ShikiCodeBlock
                code={activeFetch.text}
                language="text"
                showHeader={false}
                className="h-full rounded-none border-0"
              />
            ) : (
              <div className="h-full overflow-auto p-4">
                <MermaidDiagram code={activeFetch.text} />
              </div>
            );
          case 'code':
            return (
              <ShikiCodeBlock
                code={activeFetch.text}
                language={fileRoute.language}
                showHeader={false}
                className="h-full rounded-none border-0"
              />
            );
          default:
            return null;
        }
      }

      case 'binary':
        return (
          <div
            data-slot="preview-binary-card"
            className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center"
          >
            <FileTypeBadge filename={item.title} mimeType={item.mimeType} />
            <div className="space-y-1">
              <div className="max-w-xs truncate text-ui-base font-medium text-ink">
                {item.title}
              </div>
              <div className="text-ui-xs text-ink-muted tabular-nums">
                {item.mimeType || 'application/octet-stream'}
                {item.size !== undefined
                  ? ` · ${formatByteSize(item.size)}`
                  : ''}
              </div>
            </div>
            {item.url ? (
              <a
                href={item.url}
                download={item.title}
                rel="noopener noreferrer"
                className="inline-flex h-9 items-center gap-1.5 rounded-chip bg-surface-inverse px-4 text-ui-sm font-medium text-surface transition-colors hover:bg-surface-inverse-hover"
              >
                <Download className="h-4 w-4" />
                <span>下载文件</span>
              </a>
            ) : null}
          </div>
        );
    }
  };

  const renderBody = () => {
    switch (item.kind) {
      case 'code':
        return (
          <ShikiCodeBlock
            code={item.code}
            language={item.language}
            showHeader={false}
            className="h-full rounded-none border-0"
          />
        );
      case 'html':
        return (
          <WebPreview
            html={item.html}
            title={item.title}
            language={item.language ?? 'html'}
            className="h-full rounded-none border-0"
          />
        );
      case 'markdown':
        return viewMode === 'source' ? (
          <ShikiCodeBlock
            code={item.markdown}
            language="markdown"
            showHeader={false}
            className="h-full rounded-none border-0"
          />
        ) : (
          <div className="h-full overflow-auto p-5">
            {item.meta ? (
              <div className="mb-3 rounded-chip border border-line-subtle bg-surface-tint px-3 py-1.5 text-ui-xs text-ink-muted">
                {item.meta}
              </div>
            ) : null}
            <StandaloneMarkdown content={item.markdown} />
          </div>
        );
      case 'mermaid':
        return viewMode === 'source' ? (
          <ShikiCodeBlock
            code={item.code}
            language="text"
            showHeader={false}
            className="h-full rounded-none border-0"
          />
        ) : (
          <div className="h-full overflow-auto p-4">
            <MermaidDiagram code={item.code} />
          </div>
        );
      case 'file-tree':
        return (
          <div className="h-full overflow-auto p-4">
            <FileTree
              files={item.files}
              title={item.title}
              summary={item.summary}
            />
          </div>
        );
      case 'webview':
        return (
          <BrowserWebView
            initialUrl={item.url}
            title={item.title}
            className="h-full rounded-none border-0"
          />
        );
      case 'file':
        return renderFileBody();
    }
  };

  return (
    <aside
      role="complementary"
      aria-label="内容预览"
      data-slot="canvas-preview-sidebar"
      data-kind={item.kind}
      style={{ width }}
      className={cn(
        'relative flex h-full shrink-0 flex-col border-l border-line bg-surface',
        isResizing ? 'select-none' : 'select-text',
        className
      )}
    >
      {/* Pointer-resizable left border handle */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="调整预览宽度"
        aria-valuenow={width}
        aria-valuemin={MIN_SIDEBAR_WIDTH}
        aria-valuemax={MAX_SIDEBAR_WIDTH}
        tabIndex={0}
        onPointerDown={handleResizeStart}
        onKeyDown={(event) => {
          if (event.key === 'ArrowLeft') {
            event.preventDefault();
            setWidth((prev) => clampSidebarWidth(prev + 24));
          } else if (event.key === 'ArrowRight') {
            event.preventDefault();
            setWidth((prev) => clampSidebarWidth(prev - 24));
          }
        }}
        className="desktop-no-drag group/resize absolute inset-y-0 -left-1 z-20 flex w-2 cursor-col-resize items-center justify-center focus:outline-none"
      >
        <span
          className={cn(
            'h-12 w-0.5 rounded-full transition-colors',
            isResizing
              ? 'bg-brand-violet'
              : 'bg-transparent group-hover/resize:bg-line-strong'
          )}
        />
      </div>

      {/* Header */}
      <header className="desktop-drag-region flex h-[56px] shrink-0 items-center justify-between gap-2 border-b border-line bg-surface px-4">
        <div className="flex min-w-0 items-center gap-2">
          {renderKindIcon(item, fileRoute)}
          <h2
            title={headerTitle}
            className="truncate text-ui-md font-semibold text-ink"
          >
            {headerTitle}
          </h2>
          <span className="shrink-0 rounded-full bg-surface-subtle px-2 py-0.5 font-mono text-2xs font-medium text-ink-secondary">
            {typePill}
          </span>
        </div>

        <div className="desktop-no-drag flex shrink-0 items-center gap-1">
          {supportsSourceToggle ? (
            <div
              role="tablist"
              aria-label="切换预览与源码"
              className="mr-1 inline-flex items-center rounded-chip bg-surface-subtle p-0.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'preview'}
                onClick={() => setViewMode('preview')}
                className={cn(
                  'inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 text-2xs font-medium transition-colors',
                  viewMode === 'preview'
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
                aria-selected={viewMode === 'source'}
                onClick={() => setViewMode('source')}
                className={cn(
                  'inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 text-2xs font-medium transition-colors',
                  viewMode === 'source'
                    ? 'bg-surface text-ink shadow-card'
                    : 'text-ink-muted hover:text-ink'
                )}
              >
                <Code2 className="h-3 w-3" />
                <span>源码</span>
              </button>
            </div>
          ) : null}

          {copyableText !== null ? (
            <button
              type="button"
              aria-label="复制内容"
              onClick={handleCopy}
              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-2xs font-medium text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5 text-status-online" />
                  <span>已复制</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  <span>复制</span>
                </>
              )}
            </button>
          ) : null}

          {canDownload ? (
            <button
              type="button"
              aria-label="下载"
              onClick={handleDownload}
              className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink"
            >
              <Download className="h-3.5 w-3.5" />
            </button>
          ) : null}

          <button
            type="button"
            aria-label="关闭预览"
            onClick={onClose}
            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Body */}
      <div className="min-h-0 flex-1 overflow-hidden">{renderBody()}</div>
    </aside>
  );
}
