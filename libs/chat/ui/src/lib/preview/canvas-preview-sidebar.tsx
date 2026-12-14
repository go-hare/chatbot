import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import {
  getDesktopBridge,
  parseLocalFileUrl,
} from '@chatbot/shared-util-desktop';
import {
  formatByteSize,
  type AgentSender,
  type PreviewItem,
  type PreviewTab,
} from '@chatbot/shared-util-domain';
import {
  AgentAvatar,
  ContextMenu,
  FileTypeBadge,
  cn,
  type ContextMenuItem,
} from '@chatbot/shared-ui';
import {
  AlertCircle,
  Bot,
  Check,
  Code2,
  Copy,
  Download,
  Eye,
  File,
  FileAudio,
  FileCode2,
  FileText,
  FileVideo,
  FolderGit2,
  GitBranch,
  Globe,
  Image as ImageIcon,
  Maximize2,
  Minimize2,
  PanelRightClose,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { BrowserWebView } from './browser-webview';
import { FileTree } from './file-tree';
import { buildLocalFilePreviewItem, joinLocalPath } from './local-file-preview';
import { MermaidDiagram } from './mermaid-diagram';
import { PdfPreviewViewer } from './pdf-preview-viewer';
import {
  DEFAULT_SIDE_PANEL_WIDTH,
  MAX_SIDE_PANEL_WIDTH,
  MIN_SIDE_PANEL_WIDTH,
  PREVIEW_TAB_DRAG_MIME,
  buildPreviewTabKey,
  clampSidePanelWidth,
  getClosableOtherTabsState,
  parsePreviewTabDragPayload,
  serializePreviewTabDragPayload,
  setActiveDraggedPreviewTab,
  useHasPreviewProvider,
  usePreview,
  type CloseOtherTabsDirection,
  type PreviewTabDragPayload,
  type PreviewTabMetaPatch,
} from './preview-context';
import { ShikiCodeBlock } from './shiki-code-block';
import { StandaloneMarkdown } from './standalone-markdown';
import { resolveSubagentFinalReport } from '../message/subagent-card';
import { SubagentPreviewPanel } from './subagent-preview-panel';
import { WebPreview } from './web-preview';

const MIN_IMAGE_ZOOM = 0.5;
const MAX_IMAGE_ZOOM = 3;
const IMAGE_ZOOM_STEP = 0.25;

const SAFE_RASTER_IMAGE_MIMES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/avif',
  'image/x-icon',
  'image/vnd.microsoft.icon',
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

type WebViewPreviewTab = PreviewTab & {
  readonly item: Extract<PreviewItem, { readonly kind: 'webview' }>;
};

function isWebViewTab(tab: PreviewTab): tab is WebViewPreviewTab {
  return tab.item.kind === 'webview';
}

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
  title: string,
  url?: string
): FilePreviewRoute {
  const normalizedMime = mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  const ext = extractExtension(title) || (url ? extractExtension(url) : '');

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
  if (
    typeof document === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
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
    case 'subagent':
      return '子代理';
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
  fileRoute: FilePreviewRoute | null,
  sizeClass = 'h-4 w-4'
) {
  const iconClass = cn(sizeClass, 'shrink-0 text-ink-secondary');
  switch (item.kind) {
    case 'code':
      return (
        <FileCode2
          className={iconClass}
          aria-hidden="true"
          data-icon-kind="code"
        />
      );
    case 'html':
      return item.language === 'svg' ? (
        <ImageIcon
          className={iconClass}
          aria-hidden="true"
          data-icon-kind="image"
        />
      ) : (
        <FileCode2
          className={iconClass}
          aria-hidden="true"
          data-icon-kind="code"
        />
      );
    case 'markdown':
      return (
        <FileText
          className={iconClass}
          aria-hidden="true"
          data-icon-kind="document"
        />
      );
    case 'mermaid':
      return (
        <GitBranch
          className={iconClass}
          aria-hidden="true"
          data-icon-kind="diagram"
        />
      );
    case 'file-tree':
      return (
        <FolderGit2
          className={iconClass}
          aria-hidden="true"
          data-icon-kind="file-tree"
        />
      );
    case 'subagent':
      if (item.agent) {
        return (
          <span
            data-icon-kind="subagent"
            aria-hidden="true"
            className="inline-flex shrink-0 items-center"
          >
            <AgentAvatar
              sender={item.agent}
              size="2xs"
              showStatusDot={false}
              data-testid="subagent-parent-avatar"
            />
          </span>
        );
      }
      return (
        <Bot
          className={cn(sizeClass, 'shrink-0 text-brand-violet')}
          aria-hidden="true"
          data-icon-kind="subagent"
        />
      );
    case 'webview':
      return (
        <Globe
          className={iconClass}
          aria-hidden="true"
          data-icon-kind="webview"
        />
      );
    case 'file': {
      switch (fileRoute?.kind) {
        case 'raster-image':
        case 'svg':
          return (
            <ImageIcon
              className={iconClass}
              aria-hidden="true"
              data-icon-kind="image"
            />
          );
        case 'pdf':
          return (
            <FileText
              className={iconClass}
              aria-hidden="true"
              data-icon-kind="document"
            />
          );
        case 'audio':
          return (
            <FileAudio
              className={iconClass}
              aria-hidden="true"
              data-icon-kind="audio"
            />
          );
        case 'video':
          return (
            <FileVideo
              className={iconClass}
              aria-hidden="true"
              data-icon-kind="video"
            />
          );
        case 'text':
          if (fileRoute.subkind === 'markdown') {
            return (
              <FileText
                className={iconClass}
                aria-hidden="true"
                data-icon-kind="document"
              />
            );
          }
          if (fileRoute.subkind === 'mermaid') {
            return (
              <GitBranch
                className={iconClass}
                aria-hidden="true"
                data-icon-kind="diagram"
              />
            );
          }
          return (
            <FileCode2
              className={iconClass}
              aria-hidden="true"
              data-icon-kind="code"
            />
          );
        case 'binary':
        default:
          return (
            <File
              className={iconClass}
              aria-hidden="true"
              data-icon-kind="file"
            />
          );
      }
    }
  }
}

function resolveTabTitle(item: PreviewItem): string {
  if (item.kind === 'webview') {
    return item.title.trim() || '网页预览';
  }
  return item.title;
}

function TabLeadingIcon({
  tab,
  item = tab.item,
}: {
  readonly tab: PreviewTab;
  readonly item?: PreviewItem;
}) {
  const [failedFaviconUrl, setFailedFaviconUrl] = useState<string | null>(null);
  const tabFileRoute = useMemo<FilePreviewRoute | null>(
    () =>
      item.kind === 'file'
        ? classifyFilePreview(item.mimeType, item.title, item.url)
        : null,
    [item]
  );

  const faviconUrl = tab.faviconUrl?.trim() || null;
  if (faviconUrl && failedFaviconUrl !== faviconUrl) {
    return (
      <img
        src={faviconUrl}
        alt=""
        aria-hidden="true"
        onError={() => setFailedFaviconUrl(faviconUrl)}
        className="h-3.5 w-3.5 shrink-0 rounded-[3px] object-contain"
      />
    );
  }

  return renderKindIcon(item, tabFileRoute, 'h-3.5 w-3.5');
}

type FetchOutcome =
  | {
      readonly key: string;
      readonly status: 'ready';
      readonly text?: string;
      readonly dataUrl?: string;
      readonly size?: number;
    }
  | { readonly key: string; readonly status: 'error'; readonly message: string };

export interface CanvasPreviewSidebarProps {
  readonly item?: PreviewItem | null;
  readonly isOpen?: boolean;
  readonly scopeId?: string;
  readonly tabs?: readonly PreviewTab[];
  readonly activeTabId?: string | null;
  readonly width?: number;
  readonly availableAgents?: readonly AgentSender[];
  readonly onWidthChange?: (width: number) => void;
  readonly onWidthReset?: () => void;
  readonly onSelectTab?: (tabId: string) => void;
  readonly onCloseTab?: (tabId: string) => void;
  readonly onKeepTabOpen?: (tabId: string) => void;
  readonly onTogglePinTab?: (tabId: string) => void;
  readonly onReorderTabs?: (orderedTabIds: readonly string[]) => void;
  readonly onCloseOtherTabs?: (
    anchorTabId: string,
    direction: CloseOtherTabsDirection
  ) => void;
  readonly onOpenNewBrowserTab?: () => void;
  readonly onClose: () => void;
  readonly onUpdateTabMeta?: (
    tabId: string,
    patch: PreviewTabMetaPatch
  ) => void;
  readonly onCaptureToChat?: (tabKey: string) => void | Promise<void>;
  readonly resolveLivePreviewItem?: (item: PreviewItem) => PreviewItem;
  readonly className?: string;
}

interface TabContextMenuState {
  readonly tabId: string;
  readonly x: number;
  readonly y: number;
}

export function CanvasPreviewSidebar({
  item = null,
  isOpen: isOpenProp,
  scopeId,
  tabs: tabsProp,
  activeTabId: activeTabIdProp,
  width: widthProp,
  availableAgents,
  onWidthChange,
  onWidthReset,
  onSelectTab,
  onCloseTab,
  onKeepTabOpen,
  onTogglePinTab,
  onReorderTabs,
  onCloseOtherTabs,
  onOpenNewBrowserTab,
  onClose,
  onUpdateTabMeta,
  onCaptureToChat,
  resolveLivePreviewItem,
  className,
}: CanvasPreviewSidebarProps) {
  const isMultiTabMode = tabsProp !== undefined;
  const effectiveScopeId = scopeId?.trim() || 'global';

  const effectiveTabs = useMemo<readonly PreviewTab[]>(() => {
    if (tabsProp !== undefined) {
      return tabsProp;
    }
    if (!item) {
      return [];
    }
    return [
      {
        id: item.id || 'preview-single',
        scopeId: effectiveScopeId,
        item,
        createdAt: 0,
      },
    ];
  }, [tabsProp, item, effectiveScopeId]);

  const activeTab = useMemo<PreviewTab | null>(() => {
    if (effectiveTabs.length === 0) {
      return null;
    }
    if (tabsProp !== undefined) {
      return (
        effectiveTabs.find((tab) => tab.id === activeTabIdProp) ??
        effectiveTabs[0] ??
        null
      );
    }
    return effectiveTabs[0] ?? null;
  }, [effectiveTabs, tabsProp, activeTabIdProp]);

  const effectiveIsOpen =
    isOpenProp !== undefined ? isOpenProp : activeTab !== null;
  const rawActiveItem = effectiveIsOpen ? (activeTab?.item ?? null) : null;
  const activeItem = useMemo(
    () =>
      rawActiveItem && resolveLivePreviewItem
        ? resolveLivePreviewItem(rawActiveItem)
        : rawActiveItem,
    [rawActiveItem, resolveLivePreviewItem]
  );
  const webviewTabs = useMemo(
    () => effectiveTabs.filter(isWebViewTab),
    [effectiveTabs]
  );

  const [internalWidth, setInternalWidth] = useState(DEFAULT_SIDE_PANEL_WIDTH);
  const [isExpanded, setIsExpanded] = useState(false);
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
  const [tabContextMenu, setTabContextMenu] =
    useState<TabContextMenuState | null>(null);
  const [draggedTabId, setDraggedTabId] = useState<string | null>(null);
  const [dragOverTabId, setDragOverTabId] = useState<string | null>(null);

  const asideRef = useRef<HTMLElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const draggedTabIdRef = useRef<string | null>(null);

  const baseWidth =
    widthProp !== undefined ? clampSidePanelWidth(widthProp) : internalWidth;

  const updateWidth = useCallback(
    (nextWidth: number) => {
      const clamped = clampSidePanelWidth(nextWidth);
      if (onWidthChange) {
        onWidthChange(clamped);
      } else {
        setInternalWidth(clamped);
      }
    },
    [onWidthChange]
  );

  const hasPreviewProvider = useHasPreviewProvider();
  const { openPreview } = usePreview();

  const fileRoute = useMemo<FilePreviewRoute | null>(() => {
    if (!activeItem || activeItem.kind !== 'file') {
      return null;
    }
    return classifyFilePreview(
      activeItem.mimeType,
      activeItem.title,
      activeItem.url
    );
  }, [activeItem]);

  const localFilePath = useMemo<string | null>(() => {
    if (!activeItem || activeItem.kind !== 'file') {
      return null;
    }
    return parseLocalFileUrl(activeItem.url);
  }, [activeItem]);

  const isRelativeLocalPath = useMemo<boolean>(() => {
    if (!activeItem || activeItem.kind !== 'file' || localFilePath !== null) {
      return false;
    }
    const trimmed = activeItem.url.trim();
    if (!trimmed) {
      return false;
    }
    return !(
      trimmed.startsWith('/') ||
      trimmed.startsWith('http://') ||
      trimmed.startsWith('https://') ||
      trimmed.startsWith('data:') ||
      trimmed.startsWith('blob:') ||
      /^file:/i.test(trimmed)
    );
  }, [activeItem, localFilePath]);

  const isLocalFile = localFilePath !== null || isRelativeLocalPath;

  const needsFileLoad = Boolean(
    activeItem &&
      activeItem.kind === 'file' &&
      activeItem.url &&
      fileRoute &&
      (isLocalFile ||
        fileRoute.kind === 'text' ||
        fileRoute.kind === 'svg')
  );

  const fetchKey =
    activeItem && activeItem.kind === 'file' && needsFileLoad
      ? `${activeItem.id}:${activeItem.url}:${retryToken}`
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
    if (!effectiveIsOpen || !activeTab) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        if (tabContextMenu) {
          event.preventDefault();
          setTabContextMenu(null);
          return;
        }
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [effectiveIsOpen, activeTab, tabContextMenu, onClose]);

  useEffect(() => {
    if (!fetchKey || !activeItem || activeItem.kind !== 'file') {
      return;
    }

    if (isLocalFile) {
      let cancelled = false;
      const bridge = getDesktopBridge();
      const readLocalFile = bridge.readLocalFile;

      if (typeof readLocalFile !== 'function') {
        setFetchOutcome({
          key: fetchKey,
          status: 'error',
          message: '本地文件预览仅支持在桌面端打开',
        });
        return;
      }

      void (async () => {
        try {
          let targetPath = localFilePath;
          let fallbackWorkdir: string | undefined;

          if (targetPath === null) {
            try {
              const status = await bridge.daemon?.getStatus();
              const workdir = status?.workdir?.trim();
              if (workdir) {
                fallbackWorkdir = workdir;
                targetPath = joinLocalPath(workdir, activeItem.url);
              }
            } catch {
              // Ignore daemon status errors and surface actionable message below.
            }
          }

          if (cancelled) {
            return;
          }

          if (!targetPath) {
            setFetchOutcome({
              key: fetchKey,
              status: 'error',
              message: `无法定位相对路径本地文件「${activeItem.url}」，请为当前任务或 Agent 配置工作目录`,
            });
            return;
          }

          let result = await readLocalFile(targetPath);
          if (
            !result.ok &&
            result.error === '文件不存在' &&
            fallbackWorkdir &&
            isRelativeLocalPath
          ) {
            const cleanWorkdir = fallbackWorkdir
              .replace(/\\/g, '/')
              .replace(/\/+$/, '');
            const workdirBase = cleanWorkdir.split('/').pop();
            const firstRelSeg = activeItem.url
              .trim()
              .replace(/\\/g, '/')
              .replace(/^\.\/+/, '')
              .split('/')[0];
            if (
              workdirBase &&
              firstRelSeg &&
              workdirBase.toLowerCase() === firstRelSeg.toLowerCase()
            ) {
              const parentCandidate = joinLocalPath(
                cleanWorkdir,
                `../${activeItem.url}`
              );
              const retry = await readLocalFile(parentCandidate);
              if (retry.ok) {
                result = retry;
              }
            }
          }

          if (cancelled) {
            return;
          }
          if (!result.ok) {
            setFetchOutcome({
              key: fetchKey,
              status: 'error',
              message: result.error || '无法读取本地文件',
            });
            return;
          }
          setFetchOutcome({
            key: fetchKey,
            status: 'ready',
            text: result.textContent,
            dataUrl: result.dataUrl,
            size: result.size,
          });
        } catch (error) {
          if (cancelled) {
            return;
          }
          const message =
            error instanceof Error ? error.message : '无法读取本地文件';
          setFetchOutcome({ key: fetchKey, status: 'error', message });
        }
      })();

      return () => {
        cancelled = true;
      };
    }

    const controller = new AbortController();
    const targetUrl = activeItem.url;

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
  }, [fetchKey, activeItem, isLocalFile, isRelativeLocalPath, localFilePath]);

  const activeFetch =
    fetchKey && fetchOutcome?.key === fetchKey ? fetchOutcome : null;

  const handleResizeStart = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      resizeCleanupRef.current?.();

      const startX = event.clientX;
      const measuredWidth = asideRef.current?.getBoundingClientRect().width;
      const startWidth =
        isExpanded && measuredWidth && measuredWidth > 0
          ? clampSidePanelWidth(measuredWidth)
          : baseWidth;
      if (isExpanded) {
        setIsExpanded(false);
      }
      setIsResizing(true);

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const delta = startX - moveEvent.clientX;
        updateWidth(startWidth + delta);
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
    [baseWidth, isExpanded, updateWidth]
  );

  const handleResizeDoubleClick = useCallback(() => {
    setIsExpanded(false);
    if (onWidthReset) {
      onWidthReset();
    } else {
      updateWidth(DEFAULT_SIDE_PANEL_WIDTH);
    }
  }, [onWidthReset, updateWidth]);

  const closeTabOrPanel = useCallback(
    (tabId: string) => {
      if (onCloseTab) {
        onCloseTab(tabId);
      } else {
        onClose();
      }
    },
    [onCloseTab, onClose]
  );

  const handleTabDragStart = useCallback(
    (tabId: string, event: ReactDragEvent<HTMLDivElement>) => {
      const targetTab = effectiveTabs.find((tab) => tab.id === tabId);
      if (!targetTab || !isMultiTabMode) {
        return;
      }
      const tabTitle = resolveTabTitle(targetTab.item);
      const tabUrl =
        targetTab.item.kind === 'webview'
          ? targetTab.item.url.trim() || undefined
          : targetTab.item.kind === 'file'
            ? targetTab.item.url.trim() || undefined
            : undefined;
      const payload: PreviewTabDragPayload = {
        tabId: targetTab.id,
        kind: targetTab.item.kind,
        title: tabTitle,
        ...(tabUrl ? { url: tabUrl } : {}),
      };
      draggedTabIdRef.current = tabId;
      setDraggedTabId(tabId);
      setActiveDraggedPreviewTab(payload);
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'copyMove';
        if (typeof event.dataTransfer.setData === 'function') {
          event.dataTransfer.setData(
            PREVIEW_TAB_DRAG_MIME,
            serializePreviewTabDragPayload(payload)
          );
          event.dataTransfer.setData('text/plain', tabUrl || tabTitle);
        }
      }
    },
    [effectiveTabs, isMultiTabMode]
  );

  const handleTabDragOver = useCallback(
    (targetTabId: string, event: ReactDragEvent<HTMLDivElement>) => {
      const sourceId = draggedTabIdRef.current;
      if (!sourceId || sourceId === targetTabId || !onReorderTabs) {
        return;
      }
      event.preventDefault();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = 'move';
      }
      if (dragOverTabId !== targetTabId) {
        setDragOverTabId(targetTabId);
      }
    },
    [dragOverTabId, onReorderTabs]
  );

  const handleTabDragLeave = useCallback(
    (targetTabId: string, event: ReactDragEvent<HTMLDivElement>) => {
      const related = event.relatedTarget as Node | null;
      if (related && event.currentTarget.contains(related)) {
        return;
      }
      setDragOverTabId((prev) => (prev === targetTabId ? null : prev));
    },
    []
  );

  const handleTabDrop = useCallback(
    (targetTabId: string, event: ReactDragEvent<HTMLDivElement>) => {
      event.preventDefault();
      const hasGetData = typeof event.dataTransfer?.getData === 'function';
      const rawPayload = hasGetData
        ? event.dataTransfer.getData(PREVIEW_TAB_DRAG_MIME)
        : '';
      const parsedPayload = parsePreviewTabDragPayload(rawPayload);
      const sourceId =
        draggedTabIdRef.current ||
        parsedPayload?.tabId ||
        (hasGetData ? event.dataTransfer.getData('text/plain') : '') ||
        '';
      draggedTabIdRef.current = null;
      setDraggedTabId(null);
      setDragOverTabId(null);
      setActiveDraggedPreviewTab(null);
      if (!sourceId || sourceId === targetTabId || !onReorderTabs) {
        return;
      }
      const ids = effectiveTabs.map((t) => t.id);
      const fromIndex = ids.indexOf(sourceId);
      const toIndex = ids.indexOf(targetTabId);
      if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) {
        return;
      }
      const reordered = [...ids];
      const [moved] = reordered.splice(fromIndex, 1);
      reordered.splice(toIndex, 0, moved);
      onReorderTabs(reordered);
    },
    [effectiveTabs, onReorderTabs]
  );

  const handleTabDragEnd = useCallback(() => {
    draggedTabIdRef.current = null;
    setDraggedTabId(null);
    setDragOverTabId(null);
    setActiveDraggedPreviewTab(null);
  }, []);

  const handleTabContextMenu = useCallback(
    (tabId: string, event: ReactMouseEvent<HTMLDivElement>) => {
      if (!isMultiTabMode) {
        return;
      }
      event.preventDefault();
      const maxX =
        typeof window !== 'undefined' && Number.isFinite(window.innerWidth)
          ? Math.max(8, window.innerWidth - 196)
          : event.clientX;
      const maxY =
        typeof window !== 'undefined' && Number.isFinite(window.innerHeight)
          ? Math.max(8, window.innerHeight - 260)
          : event.clientY;
      setTabContextMenu({
        tabId,
        x: Math.min(Math.max(8, event.clientX), maxX),
        y: Math.min(Math.max(8, event.clientY), maxY),
      });
    },
    [isMultiTabMode]
  );

  const contextMenuItems = useMemo<readonly ContextMenuItem[]>(() => {
    if (!tabContextMenu) {
      return [];
    }
    const targetIndex = effectiveTabs.findIndex(
      (t) => t.id === tabContextMenu.tabId
    );
    if (targetIndex < 0) {
      return [];
    }
    const targetTab = effectiveTabs[targetIndex];
    const closable = getClosableOtherTabsState(effectiveTabs, targetIndex);
    const items: ContextMenuItem[] = [];

    if (targetTab.isPreview && onKeepTabOpen) {
      items.push({
        id: 'keep-open',
        label: '保持打开',
        icon: <Eye className="h-3.5 w-3.5" aria-hidden="true" />,
        onSelect: () => onKeepTabOpen(targetTab.id),
      });
    }

    if (onTogglePinTab) {
      items.push({
        id: targetTab.isPinned ? 'unpin-tab' : 'pin-tab',
        label: targetTab.isPinned ? '取消固定' : '固定标签',
        icon: targetTab.isPinned ? (
          <PinOff className="h-3.5 w-3.5" aria-hidden="true" />
        ) : (
          <Pin className="h-3.5 w-3.5" aria-hidden="true" />
        ),
        onSelect: () => onTogglePinTab(targetTab.id),
      });
    }

    items.push({
      id: 'close-tab',
      label: '关闭标签',
      icon: <X className="h-3.5 w-3.5" aria-hidden="true" />,
      disabled: Boolean(targetTab.isPinned),
      onSelect: () => closeTabOrPanel(targetTab.id),
    });

    if (onCloseOtherTabs) {
      items.push(
        {
          id: 'close-other-tabs',
          label: '关闭其他标签',
          disabled: !closable.all,
          onSelect: () => onCloseOtherTabs(targetTab.id, 'all'),
        },
        {
          id: 'close-tabs-left',
          label: '关闭左侧标签',
          disabled: !closable.left,
          onSelect: () => onCloseOtherTabs(targetTab.id, 'left'),
        },
        {
          id: 'close-tabs-right',
          label: '关闭右侧标签',
          disabled: !closable.right,
          onSelect: () => onCloseOtherTabs(targetTab.id, 'right'),
        }
      );
    }

    return items;
  }, [
    tabContextMenu,
    effectiveTabs,
    onKeepTabOpen,
    onTogglePinTab,
    onCloseOtherTabs,
    closeTabOrPanel,
  ]);

  const contextMenuOpen = Boolean(
    tabContextMenu &&
      effectiveTabs.some((tab) => tab.id === tabContextMenu.tabId) &&
      contextMenuItems.length > 0
  );

  const isCollapsedKeepAlive = !effectiveIsOpen || !activeTab || !activeItem;

  // Scheme A keep-alive: return null only when collapsed with no mounted webviews;
  // otherwise keep one stable <aside> so mounted BrowserWebView children preserve state.
  if (isCollapsedKeepAlive && webviewTabs.length === 0) {
    return null;
  }

  const viewMode: 'preview' | 'source' =
    activeItem && viewModeState.itemId === activeItem.id
      ? viewModeState.mode
      : 'preview';

  const setViewMode = (mode: 'preview' | 'source') => {
    if (!activeItem) {
      return;
    }
    setViewModeState({ itemId: activeItem.id, mode });
  };

  const imageZoom =
    activeItem && imageZoomState.itemId === activeItem.id
      ? imageZoomState.zoom
      : 1;

  const setImageZoom = (nextZoom: number) => {
    if (!activeItem) {
      return;
    }
    setImageZoomState({
      itemId: activeItem.id,
      zoom: Math.min(
        MAX_IMAGE_ZOOM,
        Math.max(MIN_IMAGE_ZOOM, Math.round(nextZoom * 100) / 100)
      ),
    });
  };

  const supportsSourceToggle = Boolean(
    activeItem &&
      (activeItem.kind === 'markdown' ||
        activeItem.kind === 'mermaid' ||
        (activeItem.kind === 'file' &&
          fileRoute?.kind === 'text' &&
          (fileRoute.subkind === 'markdown' ||
            fileRoute.subkind === 'mermaid') &&
          activeFetch?.status === 'ready' &&
          activeFetch.text !== undefined))
  );

  const copyableText: string | null = (() => {
    if (!activeItem) {
      return null;
    }
    switch (activeItem.kind) {
      case 'code':
        return activeItem.code;
      case 'html':
        return activeItem.html;
      case 'markdown':
        return activeItem.markdown;
      case 'mermaid':
        return activeItem.code;
      case 'file':
        return activeFetch?.status === 'ready' && activeFetch.text !== undefined
          ? activeFetch.text
          : null;
      case 'subagent':
        return (
          resolveSubagentFinalReport(activeItem.steps, activeItem.result) ||
          activeItem.prompt ||
          activeItem.title
        );
      case 'file-tree':
      case 'webview':
        return null;
    }
  })();

  const canDownload = activeItem
    ? activeItem.kind === 'file'
      ? isLocalFile
        ? activeFetch?.status === 'ready' &&
          (Boolean(activeFetch.dataUrl) || activeFetch.text !== undefined)
        : Boolean(activeItem.url)
      : copyableText !== null
    : false;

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
    if (!activeItem) {
      return;
    }
    if (activeItem.kind === 'file') {
      if (isLocalFile) {
        if (activeFetch?.status === 'ready') {
          if (activeFetch.dataUrl) {
            triggerUrlDownload(activeFetch.dataUrl, activeItem.title);
            return;
          }
          if (activeFetch.text !== undefined) {
            triggerTextDownload(activeFetch.text, activeItem.title);
            return;
          }
        }
        return;
      }
      if (activeItem.url) {
        triggerUrlDownload(activeItem.url, activeItem.title);
        return;
      }
    }
    if (copyableText !== null) {
      triggerTextDownload(copyableText, activeItem.title);
    }
  };

  const typePill = activeItem ? resolveTypePill(activeItem, fileRoute) : '';
  const headerTitle = activeItem ? resolveTabTitle(activeItem) : '';

  const renderContentActionControls = () => (
    <>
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
            <Eye className="h-3 w-3" aria-hidden="true" />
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
            <Code2 className="h-3 w-3" aria-hidden="true" />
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
              <Check
                className="h-3.5 w-3.5 text-status-online"
                aria-hidden="true"
              />
              <span>已复制</span>
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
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
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      ) : null}
    </>
  );

  const renderPanelControls = () => (
    <>
      <button
        type="button"
        aria-label={isExpanded ? '还原侧边栏宽度' : '展开预览'}
        aria-pressed={isExpanded}
        title={isExpanded ? '还原侧边栏宽度' : '展开预览'}
        onClick={() => setIsExpanded((prev) => !prev)}
        className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink"
      >
        {isExpanded ? (
          <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
        ) : (
          <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
        )}
      </button>

      <button
        type="button"
        aria-label="关闭预览"
        title="收起侧边栏 (⇧⌘B)"
        onClick={onClose}
        className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink"
      >
        <PanelRightClose className="h-4 w-4" aria-hidden="true" />
      </button>
    </>
  );

  const renderFileBody = () => {
    if (!activeItem || activeItem.kind !== 'file' || !fileRoute) {
      return null;
    }

    const renderFileLoading = () => (
      <div
        data-slot="preview-file-loading"
        role="status"
        aria-label="正在加载文件内容"
        className="ui-page-gradient h-full space-y-3 p-5"
      >
        <div className="h-4 w-1/3 animate-pulse rounded bg-surface-hover" />
        <div className="h-3 w-full animate-pulse rounded bg-surface-muted" />
        <div className="h-3 w-5/6 animate-pulse rounded bg-surface-muted" />
        <div className="h-3 w-4/6 animate-pulse rounded bg-surface-muted" />
      </div>
    );

    const renderFileError = (message: string) => (
      <div
        data-slot="preview-file-error"
        className="ui-page-gradient flex h-full flex-col items-center justify-center gap-3 p-6 text-center"
      >
        <span className="flex h-10 w-10 items-center justify-center rounded-full bg-danger-bg text-danger">
          <AlertCircle className="h-5 w-5" />
        </span>
        <div className="space-y-1">
          <p className="text-ui font-medium text-ink">文件内容加载失败</p>
          <p className="text-ui-xs text-ink-muted">{message}</p>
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
          {!isLocalFile && activeItem.url ? (
            <a
              href={activeItem.url}
              download={activeItem.title}
              rel="noopener noreferrer"
              className="inline-flex h-8 items-center gap-1.5 rounded-chip bg-surface-inverse px-3 text-ui-xs font-medium text-surface transition-colors hover:bg-surface-inverse-hover"
            >
              <Download className="h-3.5 w-3.5" />
              <span>下载原文件</span>
            </a>
          ) : null}
        </div>
      </div>
    );

    const resolveMediaSource = ():
      | { readonly kind: 'ready'; readonly src: string }
      | { readonly kind: 'fallback'; readonly node: ReactNode } => {
      if (!isLocalFile) {
        return { kind: 'ready', src: activeItem.url };
      }
      if (!activeFetch) {
        return { kind: 'fallback', node: renderFileLoading() };
      }
      if (activeFetch.status === 'error') {
        return { kind: 'fallback', node: renderFileError(activeFetch.message) };
      }
      if (!activeFetch.dataUrl) {
        return {
          kind: 'fallback',
          node: renderFileError('无法生成本地文件预览数据'),
        };
      }
      return { kind: 'ready', src: activeFetch.dataUrl };
    };

    const resolvedSize =
      activeItem.size ??
      (activeFetch?.status === 'ready' ? activeFetch.size : undefined);

    switch (fileRoute.kind) {
      case 'raster-image': {
        const media = resolveMediaSource();
        if (media.kind === 'fallback') {
          return media.node;
        }
        return (
          <div
            data-slot="preview-image-viewer"
            className="ui-page-gradient flex h-full flex-col"
          >
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line-subtle bg-surface/85 px-3.5 py-2 backdrop-blur-sm">
              <div className="flex items-center gap-2 text-2xs text-ink-muted tabular-nums">
                {activeItem.width && activeItem.height ? (
                  <span>
                    {activeItem.width} × {activeItem.height}
                  </span>
                ) : null}
                {resolvedSize !== undefined ? (
                  <span>{formatByteSize(resolvedSize)}</span>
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
                src={media.src}
                alt={activeItem.title}
                style={{ transform: `scale(${imageZoom})` }}
                className="max-h-full max-w-full rounded-item object-contain shadow-card transition-transform duration-150 select-none"
              />
            </div>
          </div>
        );
      }

      case 'audio': {
        const media = resolveMediaSource();
        if (media.kind === 'fallback') {
          return media.node;
        }
        return (
          <div className="ui-page-gradient flex h-full flex-col items-center justify-center gap-4 p-6">
            <FileTypeBadge
              filename={activeItem.title}
              mimeType={activeItem.mimeType}
            />
            <div className="text-ui font-medium text-ink">
              {activeItem.title}
            </div>
            <audio controls src={media.src} className="w-full max-w-sm" />
          </div>
        );
      }

      case 'video': {
        const media = resolveMediaSource();
        if (media.kind === 'fallback') {
          return media.node;
        }
        return (
          <div className="ui-page-gradient flex h-full items-center justify-center p-4">
            <video
              controls
              src={media.src}
              className="max-h-full max-w-full rounded-item shadow-card"
            />
          </div>
        );
      }

      case 'pdf': {
        const media = resolveMediaSource();
        if (media.kind === 'fallback') {
          return media.node;
        }
        return (
          <PdfPreviewViewer
            src={media.src}
            title={activeItem.title}
            className="h-full"
          />
        );
      }

      case 'svg':
      case 'text': {
        if (!activeFetch) {
          return renderFileLoading();
        }

        if (activeFetch.status === 'error') {
          return renderFileError(activeFetch.message);
        }

        const resolvedText = activeFetch.text;
        if (resolvedText === undefined) {
          return renderFileError('文件不包含可预览的文本内容');
        }

        if (fileRoute.kind === 'svg') {
          return (
            <WebPreview
              html={resolvedText}
              title={activeItem.title}
              language="svg"
              className="h-full rounded-none border-0"
            />
          );
        }

        switch (fileRoute.subkind) {
          case 'html':
            return (
              <WebPreview
                html={resolvedText}
                title={activeItem.title}
                language="html"
                className="h-full rounded-none border-0"
              />
            );
          case 'markdown':
            return viewMode === 'source' ? (
              <ShikiCodeBlock
                code={resolvedText}
                language="markdown"
                showHeader={false}
                className="h-full rounded-none border-0"
              />
            ) : (
              <div className="ui-page-gradient h-full overflow-auto p-5">
                <StandaloneMarkdown content={resolvedText} />
              </div>
            );
          case 'mermaid':
            return viewMode === 'source' ? (
              <ShikiCodeBlock
                code={resolvedText}
                language="text"
                showHeader={false}
                className="h-full rounded-none border-0"
              />
            ) : (
              <div className="ui-page-gradient h-full overflow-auto p-4">
                <MermaidDiagram code={resolvedText} />
              </div>
            );
          case 'code':
            return (
              <ShikiCodeBlock
                code={resolvedText}
                language={fileRoute.language}
                showHeader={false}
                className="h-full rounded-none border-0"
              />
            );
          default:
            return null;
        }
      }

      case 'binary': {
        if (isLocalFile) {
          if (!activeFetch) {
            return renderFileLoading();
          }
          if (activeFetch.status === 'error') {
            return renderFileError(activeFetch.message);
          }
        }
        const downloadHref = isLocalFile
          ? activeFetch?.status === 'ready'
            ? activeFetch.dataUrl
            : undefined
          : activeItem.url;
        return (
          <div
            data-slot="preview-binary-card"
            className="ui-page-gradient flex h-full flex-col items-center justify-center gap-4 p-6 text-center"
          >
            <FileTypeBadge
              filename={activeItem.title}
              mimeType={activeItem.mimeType}
            />
            <div className="space-y-1">
              <div className="max-w-xs truncate text-ui-base font-medium text-ink">
                {activeItem.title}
              </div>
              <div className="text-ui-xs text-ink-muted tabular-nums">
                {activeItem.mimeType || 'application/octet-stream'}
                {resolvedSize !== undefined
                  ? ` · ${formatByteSize(resolvedSize)}`
                  : ''}
              </div>
            </div>
            {downloadHref ? (
              <a
                href={downloadHref}
                download={activeItem.title}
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
    }
  };

  const renderNonWebViewBody = () => {
    if (!activeItem) {
      return null;
    }
    switch (activeItem.kind) {
      case 'code':
        return (
          <ShikiCodeBlock
            code={activeItem.code}
            language={activeItem.language}
            showHeader={false}
            className="h-full rounded-none border-0"
          />
        );
      case 'html':
        return (
          <WebPreview
            html={activeItem.html}
            title={activeItem.title}
            language={activeItem.language ?? 'html'}
            className="h-full rounded-none border-0"
          />
        );
      case 'markdown':
        return viewMode === 'source' ? (
          <ShikiCodeBlock
            code={activeItem.markdown}
            language="markdown"
            showHeader={false}
            className="h-full rounded-none border-0"
          />
        ) : (
          <div className="ui-page-gradient h-full overflow-auto p-5">
            {activeItem.meta ? (
              <div className="mb-3 rounded-chip border border-line-subtle bg-surface/85 px-3 py-1.5 text-ui-xs text-ink-muted backdrop-blur-sm">
                {activeItem.meta}
              </div>
            ) : null}
            <StandaloneMarkdown content={activeItem.markdown} />
          </div>
        );
      case 'mermaid':
        return viewMode === 'source' ? (
          <ShikiCodeBlock
            code={activeItem.code}
            language="text"
            showHeader={false}
            className="h-full rounded-none border-0"
          />
        ) : (
          <div className="ui-page-gradient h-full overflow-auto p-4">
            <MermaidDiagram code={activeItem.code} />
          </div>
        );
      case 'file-tree':
        return (
          <div className="ui-page-gradient h-full overflow-auto p-4">
            <FileTree
              files={activeItem.files}
              title={activeItem.title}
              summary={activeItem.summary}
              onSelectFile={
                hasPreviewProvider
                  ? (file) =>
                      openPreview(buildLocalFilePreviewItem(file.path), {
                        preview: false,
                      })
                  : undefined
              }
            />
          </div>
        );
      case 'subagent':
        return <SubagentPreviewPanel item={activeItem} />;
      case 'file':
        return renderFileBody();
      case 'webview':
        return null;
    }
  };

  return (
    <aside
      ref={asideRef}
      role={isCollapsedKeepAlive ? undefined : 'complementary'}
      aria-label={isCollapsedKeepAlive ? undefined : '内容预览'}
      hidden={isCollapsedKeepAlive}
      aria-hidden={isCollapsedKeepAlive ? 'true' : undefined}
      data-slot={
        isCollapsedKeepAlive
          ? 'canvas-preview-sidebar-keepalive'
          : 'canvas-preview-sidebar'
      }
      data-kind={activeItem?.kind}
      data-expanded={isExpanded ? 'true' : 'false'}
      data-browser-hole-transparent={
        !isCollapsedKeepAlive && activeItem?.kind === 'webview'
          ? 'true'
          : undefined
      }
      style={isExpanded ? undefined : { width: baseWidth }}
      className={cn(
        'relative flex h-full shrink-0 flex-col border-l border-line bg-surface',
        isExpanded && 'w-[min(68vw,920px)]',
        isResizing ? 'select-none' : 'select-text',
        isCollapsedKeepAlive && 'hidden',
        className
      )}
    >
      {/* Pointer-resizable left border handle */}
      {!isCollapsedKeepAlive ? (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="调整预览宽度"
          aria-valuenow={baseWidth}
          aria-valuemin={MIN_SIDE_PANEL_WIDTH}
          aria-valuemax={MAX_SIDE_PANEL_WIDTH}
          tabIndex={0}
          onPointerDown={handleResizeStart}
          onDoubleClick={handleResizeDoubleClick}
          onKeyDown={(event) => {
            if (event.key === 'ArrowLeft') {
              event.preventDefault();
              if (isExpanded) {
                setIsExpanded(false);
              }
              updateWidth(baseWidth + 24);
            } else if (event.key === 'ArrowRight') {
              event.preventDefault();
              if (isExpanded) {
                setIsExpanded(false);
              }
              updateWidth(baseWidth - 24);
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
      ) : null}

      {/* Row 1: 56px Header aligned with ChatHeader */}
      {!isCollapsedKeepAlive && activeTab && activeItem ? (
        isMultiTabMode ? (
          <header className="desktop-drag-region ui-header-gradient flex h-[56px] shrink-0 items-center justify-between gap-2 border-b border-line px-2.5">
            <div className="desktop-no-drag flex min-w-0 flex-1 items-center gap-1">
              <div
                role="tablist"
                aria-label="预览标签页"
                className="flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              >
                {effectiveTabs.map((tab) => {
                  const isTabActive = tab.id === activeTab.id;
                  const resolvedTabItem = resolveLivePreviewItem
                    ? resolveLivePreviewItem(tab.item)
                    : tab.item;
                  const tabTitle = resolveTabTitle(resolvedTabItem);
                  const isPinned = Boolean(tab.isPinned);
                  const isPreview = Boolean(tab.isPreview) && !isPinned;
                  const isDragged = draggedTabId === tab.id;
                  const isDragOver = dragOverTabId === tab.id;
                  return (
                    <div
                      key={tab.id}
                      data-tab-id={tab.id}
                      data-preview-tab={isPreview ? 'true' : undefined}
                      data-pinned-tab={isPinned ? 'true' : undefined}
                      draggable={isMultiTabMode}
                      onDragStart={(event) => handleTabDragStart(tab.id, event)}
                      onDragOver={(event) => handleTabDragOver(tab.id, event)}
                      onDragLeave={(event) => handleTabDragLeave(tab.id, event)}
                      onDrop={(event) => handleTabDrop(tab.id, event)}
                      onDragEnd={handleTabDragEnd}
                      onContextMenu={(event) =>
                        handleTabContextMenu(tab.id, event)
                      }
                      onAuxClick={(event) => {
                        if (event.button === 1 && !isPinned) {
                          event.preventDefault();
                          closeTabOrPanel(tab.id);
                        }
                      }}
                      className={cn(
                        'group/tab relative flex shrink-0 items-center rounded-[10px] transition-colors',
                        isDragged && 'opacity-50',
                        isDragOver && 'ring-1 ring-brand-violet',
                        isTabActive
                          ? 'bg-surface-subtle text-ink shadow-2xs'
                          : 'text-ink-muted hover:bg-surface-hover/70 hover:text-ink'
                      )}
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={isTabActive}
                        title={tabTitle}
                        onClick={() => onSelectTab?.(tab.id)}
                        onDoubleClick={() => {
                          if (isPreview) {
                            onKeepTabOpen?.(tab.id);
                          }
                        }}
                        className="flex h-8 cursor-pointer items-center gap-1.5 rounded-[10px] py-1 pr-1.5 pl-2.5 text-left focus:outline-none"
                      >
                        <TabLeadingIcon tab={tab} item={resolvedTabItem} />
                        <span
                          className={cn(
                            'max-w-[148px] truncate text-ui-xs font-medium',
                            isPreview && 'italic'
                          )}
                        >
                          {tabTitle}
                        </span>
                      </button>
                      {isPinned ? (
                        <button
                          type="button"
                          aria-label={`取消固定 ${tabTitle}`}
                          title={`取消固定 ${tabTitle}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            onTogglePinTab?.(tab.id);
                          }}
                          className="mr-1 inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-ink-muted opacity-80 transition-opacity hover:bg-surface-hover hover:text-ink hover:opacity-100"
                        >
                          <Pin className="h-3 w-3" aria-hidden="true" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          aria-label={`关闭标签 ${tabTitle}`}
                          title={`关闭标签 ${tabTitle}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            closeTabOrPanel(tab.id);
                          }}
                          className={cn(
                            'mr-1 inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-ink-muted transition-opacity hover:bg-surface-hover hover:text-ink',
                            isTabActive
                              ? 'opacity-80 hover:opacity-100'
                              : 'opacity-0 group-hover/tab:opacity-80 focus:opacity-100 hover:opacity-100'
                          )}
                        >
                          <X className="h-3 w-3" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>

              {onOpenNewBrowserTab ? (
                <button
                  type="button"
                  aria-label="新建网页标签"
                  title="新建网页标签"
                  onClick={onOpenNewBrowserTab}
                  className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              ) : null}
            </div>

            <div className="desktop-no-drag flex shrink-0 items-center gap-1">
              {activeItem.kind !== 'webview'
                ? renderContentActionControls()
                : null}
              {renderPanelControls()}
            </div>
          </header>
        ) : (
          <header className="desktop-drag-region ui-header-gradient flex h-[56px] shrink-0 items-center justify-between gap-2 border-b border-line px-4">
            <div className="flex min-w-0 items-center gap-2">
              {renderKindIcon(activeItem, fileRoute)}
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
              {renderContentActionControls()}
              {renderPanelControls()}
            </div>
          </header>
        )
      ) : null}

      {/* Body with drag-shield during pointer resize and Scheme A keep-alive for webview tabs */}
      <div
        data-slot="canvas-preview-sidebar-body"
        className={cn(
          'min-h-0 flex-1 overflow-hidden',
          !isCollapsedKeepAlive &&
            activeItem &&
            activeItem.kind !== 'webview' &&
            'ui-page-gradient',
          isResizing && 'pointer-events-none'
        )}
      >
        {webviewTabs.map((tab) => {
          const tabKey = buildPreviewTabKey(
            tab.scopeId || effectiveScopeId,
            tab.id
          );
          const isTabActive = activeTab?.id === tab.id;
          return (
            <div
              key={tabKey}
              data-slot="canvas-preview-webview-pane"
              data-tab-id={tab.id}
              className={cn(
                'h-full w-full',
                (!effectiveIsOpen || !isTabActive) && 'hidden'
              )}
            >
              <BrowserWebView
                tabKey={tabKey}
                initialUrl={tab.item.url}
                title={tab.item.title}
                isVisible={effectiveIsOpen && isTabActive}
                availableAgents={availableAgents}
                onMetaChange={(patch) => onUpdateTabMeta?.(tab.id, patch)}
                onCaptureToChat={onCaptureToChat}
                className="h-full rounded-none border-0"
              />
            </div>
          );
        })}
        {!isCollapsedKeepAlive && activeItem && activeItem.kind !== 'webview'
          ? renderNonWebViewBody()
          : null}
      </div>

      {!isCollapsedKeepAlive ? (
        <ContextMenu
          open={contextMenuOpen}
          x={tabContextMenu?.x ?? 0}
          y={tabContextMenu?.y ?? 0}
          items={contextMenuItems}
          onClose={() => setTabContextMenu(null)}
        />
      ) : null}
    </aside>
  );
}
