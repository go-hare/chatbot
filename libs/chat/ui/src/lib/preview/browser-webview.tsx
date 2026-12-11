import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  getDesktopBridge,
  type DesktopWebViewAgentState,
  type DesktopWebViewBounds,
  type DesktopWebViewDeviceChooserEvent,
  type DesktopWebViewDialogRequest,
  type DesktopWebViewDownloadItemState,
  type DesktopWebViewState,
  type DesktopWebViewUploadNotice,
} from '@chatbot/shared-util-desktop';
import type { AgentSender } from '@chatbot/shared-util-domain';
import { cn } from '@chatbot/shared-ui';
import {
  NativeAgentControlOverlay,
  NativeDeviceChooserOverlay,
  NativeDownloadBar,
  NativeJsDialogOverlay,
  NativeUploadNoticeBanner,
} from './webview-native-overlays';
import {
  ArrowLeft,
  ArrowRight,
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Globe,
  Info,
  Loader2,
  Monitor,
  RotateCw,
  Search,
  Smartphone,
  Tablet,
  X,
} from 'lucide-react';

export type PreviewViewport = 'desktop' | 'tablet' | 'mobile';

export interface PreviewViewportOption {
  readonly id: PreviewViewport;
  readonly label: string;
  readonly width: string;
}

export const PREVIEW_VIEWPORT_OPTIONS: readonly PreviewViewportOption[] = [
  { id: 'desktop', label: '桌面', width: '100%' },
  { id: 'tablet', label: '平板', width: '768px' },
  { id: 'mobile', label: '手机', width: '390px' },
];

export const PREVIEW_VIEWPORT_WIDTHS: Readonly<Record<PreviewViewport, string>> =
  {
    desktop: '100%',
    tablet: '768px',
    mobile: '390px',
  };

export interface WebViewQuickPreset {
  readonly label: string;
  readonly url: string;
  readonly description: string;
}

export const WEBVIEW_QUICK_PRESETS: readonly WebViewQuickPreset[] = [
  {
    label: '本地前端 · 3000',
    url: 'http://localhost:3000',
    description: '预览本地 Next.js / React 开发服务',
  },
  {
    label: 'Vite 开发服务 · 5173',
    url: 'http://localhost:5173',
    description: '预览本地 Vite 应用页面',
  },
  {
    label: 'assistant-ui 官网',
    url: 'https://www.assistant-ui.com',
    description: '查看 assistant-ui 组件与文档',
  },
];

const DEFAULT_TAB_KEY = 'default:webview';
const FIND_DEBOUNCE_MS = 120;
const activeBrowserHoleTabKeys = new Set<string>();

function syncDocumentBrowserHoleAttribute(): void {
  if (typeof document === 'undefined') {
    return;
  }
  const hasHole = activeBrowserHoleTabKeys.size > 0;
  if (document.documentElement) {
    if (hasHole) {
      document.documentElement.dataset.hasBrowserHole = 'true';
    } else {
      delete document.documentElement.dataset.hasBrowserHole;
    }
  }
  if (document.body) {
    if (hasHole) {
      document.body.dataset.hasBrowserHole = 'true';
    } else {
      delete document.body.dataset.hasBrowserHole;
    }
  }
}

const LOCAL_HOST_PATTERN =
  /^(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?(\/|\?|#|$)/i;
const DOTTED_HOST_PORT_PATTERN =
  /^[a-z0-9-]+(\.[a-z0-9-]+)+:\d+(\/|\?|#|$)/i;
const EXPLICIT_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:/i;

export function normalizeWebViewUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  let candidate: string;
  if (/^https?:\/\//i.test(trimmed)) {
    candidate = trimmed;
  } else if (trimmed.startsWith('//')) {
    candidate = `https:${trimmed}`;
  } else if (LOCAL_HOST_PATTERN.test(trimmed)) {
    candidate = `http://${trimmed}`;
  } else if (DOTTED_HOST_PORT_PATTERN.test(trimmed)) {
    candidate = `https://${trimmed}`;
  } else if (EXPLICIT_SCHEME_PATTERN.test(trimmed)) {
    return null;
  } else {
    candidate = `https://${trimmed}`;
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (!parsed.hostname) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export interface ViewportSwitcherProps {
  readonly value: PreviewViewport;
  readonly onChange: (viewport: PreviewViewport) => void;
  readonly className?: string;
}

export function ViewportSwitcher({
  value,
  onChange,
  className,
}: ViewportSwitcherProps) {
  return (
    <div
      role="group"
      aria-label="视口尺寸"
      className={cn(
        'inline-flex items-center rounded-chip bg-surface-subtle p-0.5',
        className
      )}
    >
      {PREVIEW_VIEWPORT_OPTIONS.map((option) => {
        const active = value === option.id;
        return (
          <button
            key={option.id}
            type="button"
            aria-label={option.label}
            aria-pressed={active}
            title={`${option.label} (${option.width})`}
            onClick={() => onChange(option.id)}
            className={cn(
              'inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 text-2xs font-medium transition-colors',
              active
                ? 'bg-surface text-ink shadow-card'
                : 'text-ink-muted hover:text-ink'
            )}
          >
            {option.id === 'desktop' ? (
              <Monitor className="h-3 w-3" aria-hidden="true" />
            ) : option.id === 'tablet' ? (
              <Tablet className="h-3 w-3" aria-hidden="true" />
            ) : (
              <Smartphone className="h-3 w-3" aria-hidden="true" />
            )}
            <span className="hidden sm:inline">{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}

interface WebViewNavigationState {
  readonly history: readonly string[];
  readonly index: number;
  readonly reloadKey: number;
  readonly isLoading: boolean;
}

interface FindMatchState {
  readonly activeMatchOrdinal: number;
  readonly matches: number;
}

const EMPTY_FIND_MATCH: FindMatchState = {
  activeMatchOrdinal: 0,
  matches: 0,
};

function createInitialNavState(
  normalizedInitial: string | null
): WebViewNavigationState {
  if (!normalizedInitial) {
    return {
      history: [],
      index: -1,
      reloadKey: 0,
      isLoading: false,
    };
  }
  return {
    history: [normalizedInitial],
    index: 0,
    reloadKey: 0,
    isLoading: true,
  };
}

const OVERLAY_SELECTOR =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-native-overlay="true"]';

function readHostBounds(
  element: HTMLElement | null
): DesktopWebViewBounds | null {
  if (!element) {
    return null;
  }
  const rect = element.getBoundingClientRect();
  return {
    x: Math.round(rect.left),
    y: Math.round(rect.top),
    width: Math.max(0, Math.round(rect.width)),
    height: Math.max(0, Math.round(rect.height)),
  };
}

function hasBlockingOverlay(): boolean {
  if (typeof document === 'undefined' || !document.body) {
    return false;
  }
  return document.body.querySelector(OVERLAY_SELECTOR) !== null;
}

export interface BrowserWebViewMetaPatch {
  readonly title?: string;
  readonly url?: string;
  readonly faviconUrl?: string | null;
}

export interface BrowserWebViewProps {
  readonly tabKey?: string;
  readonly initialUrl?: string;
  readonly title?: string;
  readonly isVisible?: boolean;
  readonly availableAgents?: readonly AgentSender[];
  readonly onMetaChange?: (patch: BrowserWebViewMetaPatch) => void;
  readonly onCaptureToChat?: (tabKey: string) => void | Promise<void>;
  readonly className?: string;
}

export function BrowserWebView({
  tabKey = DEFAULT_TAB_KEY,
  initialUrl = '',
  title,
  isVisible = true,
  availableAgents,
  onMetaChange,
  onCaptureToChat,
  className,
}: BrowserWebViewProps) {
  const resolvedTabKey = tabKey.trim() || DEFAULT_TAB_KEY;
  const bridge = getDesktopBridge();
  const nativeWebView = bridge.getCapabilities().supportsNativeWebView
    ? bridge.webView
    : undefined;

  const initialNormalized = normalizeWebViewUrl(initialUrl);
  const [syncedInitialUrl, setSyncedInitialUrl] = useState(initialUrl);
  const [nav, setNav] = useState<WebViewNavigationState>(() =>
    createInitialNavState(initialNormalized)
  );
  const [addressInput, setAddressInput] = useState(
    initialNormalized ?? initialUrl
  );
  const [addressError, setAddressError] = useState<string | null>(() =>
    initialUrl.trim() && !initialNormalized
      ? '仅支持 http:// 或 https:// 网页地址'
      : null
  );
  const [copied, setCopied] = useState(false);
  const [hintDismissed, setHintDismissed] = useState(false);
  const [nativeState, setNativeState] = useState<DesktopWebViewState | null>(
    null
  );
  const [findBarOpen, setFindBarOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findMatch, setFindMatch] = useState<FindMatchState>(EMPTY_FIND_MATCH);
  const [captureStatus, setCaptureStatus] = useState<
    'idle' | 'capturing' | 'done'
  >('idle');
  const [nativeDialog, setNativeDialog] =
    useState<DesktopWebViewDialogRequest | null>(null);
  const [deviceChooser, setDeviceChooser] =
    useState<DesktopWebViewDeviceChooserEvent | null>(null);
  const [downloads, setDownloads] = useState<
    readonly DesktopWebViewDownloadItemState[]
  >([]);
  const [downloadDir, setDownloadDir] = useState<string | null>(null);
  const [uploadNotice, setUploadNotice] =
    useState<DesktopWebViewUploadNotice | null>(null);
  const [agentState, setAgentState] =
    useState<DesktopWebViewAgentState | null>(null);

  const copyTimerRef = useRef<number | null>(null);
  const captureTimerRef = useRef<number | null>(null);
  const findDebounceTimerRef = useRef<number | null>(null);
  const boundsRafRef = useRef<number | null>(null);
  const addressInputRef = useRef<HTMLInputElement | null>(null);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const nativeHostRef = useRef<HTMLDivElement | null>(null);
  const nativeShownKeyRef = useRef<string | null>(null);
  const nativeVisibleRef = useRef(false);
  const lastSentUrlRef = useRef<string | null>(null);
  const isHiddenByOverlayRef = useRef(false);
  const findBarOpenRef = useRef(findBarOpen);
  const prevFindBarOpenRef = useRef(findBarOpen);
  const onMetaChangeRef = useRef(onMetaChange);
  const lastMetaRef = useRef<BrowserWebViewMetaPatch>({});

  useEffect(() => {
    onMetaChangeRef.current = onMetaChange;
  }, [onMetaChange]);

  useEffect(() => {
    findBarOpenRef.current = findBarOpen;
  }, [findBarOpen]);

  if (initialUrl !== syncedInitialUrl) {
    setSyncedInitialUrl(initialUrl);
    const nextNormalized = normalizeWebViewUrl(initialUrl);
    if (nextNormalized) {
      setNav((prev) => {
        const currentUrl = prev.index >= 0 ? prev.history[prev.index] : null;
        if (currentUrl === nextNormalized) {
          return prev;
        }
        const nextHistory = [
          ...prev.history.slice(0, prev.index + 1),
          nextNormalized,
        ];
        return {
          history: nextHistory,
          index: nextHistory.length - 1,
          reloadKey: 0,
          isLoading: true,
        };
      });
      if (
        typeof document === 'undefined' ||
        document.activeElement !== addressInputRef.current
      ) {
        setAddressInput(nextNormalized);
      }
      setAddressError(null);
    } else if (!initialUrl.trim()) {
      setNav(createInitialNavState(null));
      setAddressInput('');
      setAddressError(null);
    } else {
      setAddressInput(initialUrl);
      setAddressError('仅支持 http:// 或 https:// 网页地址');
    }
  }

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      if (captureTimerRef.current !== null) {
        window.clearTimeout(captureTimerRef.current);
      }
      if (findDebounceTimerRef.current !== null) {
        window.clearTimeout(findDebounceTimerRef.current);
      }
      if (boundsRafRef.current !== null) {
        if (typeof window.cancelAnimationFrame === 'function') {
          window.cancelAnimationFrame(boundsRafRef.current);
        }
        boundsRafRef.current = null;
      }
    };
  }, []);

  const activeUrl =
    nav.index >= 0 ? (nav.history[nav.index] ?? null) : null;
  const scopedNativeState =
    nativeState && nativeState.tabKey === resolvedTabKey ? nativeState : null;
  const effectiveUrl = (nativeWebView && scopedNativeState?.url) || activeUrl;
  const isLoading = nativeWebView
    ? scopedNativeState
      ? scopedNativeState.isLoading
      : Boolean(activeUrl)
    : nav.isLoading;
  const canGoBack = nativeWebView
    ? Boolean(scopedNativeState?.canGoBack)
    : nav.index > 0;
  const canGoForward = nativeWebView
    ? Boolean(scopedNativeState?.canGoForward)
    : nav.index >= 0 && nav.index < nav.history.length - 1;
  const nativeError = nativeWebView ? (scopedNativeState?.error ?? null) : null;

  const emitMetaIfChanged = useCallback((candidate: BrowserWebViewMetaPatch) => {
    const prev = lastMetaRef.current;
    const patch: {
      title?: string;
      url?: string;
      faviconUrl?: string | null;
    } = {};
    let changed = false;

    if (
      candidate.title !== undefined &&
      candidate.title.trim().length > 0 &&
      candidate.title !== prev.title
    ) {
      patch.title = candidate.title;
      changed = true;
    }
    if (
      candidate.url !== undefined &&
      candidate.url.trim().length > 0 &&
      candidate.url !== prev.url
    ) {
      patch.url = candidate.url;
      changed = true;
    }
    if (
      candidate.faviconUrl !== undefined &&
      candidate.faviconUrl !== prev.faviconUrl
    ) {
      patch.faviconUrl = candidate.faviconUrl;
      changed = true;
    }

    if (!changed) {
      return;
    }

    lastMetaRef.current = {
      ...prev,
      ...patch,
    };
    onMetaChangeRef.current?.(patch);
  }, []);

  const applyNativeState = useCallback(
    (state: DesktopWebViewState) => {
      if (state.tabKey !== resolvedTabKey) {
        return;
      }
      setNativeState(state);
      if (state.url && state.url.trim().length > 0) {
        lastSentUrlRef.current = state.url;
        if (
          typeof document === 'undefined' ||
          document.activeElement !== addressInputRef.current
        ) {
          setAddressInput(state.url);
        }
      }
      emitMetaIfChanged({
        title: state.title,
        url: state.url,
        faviconUrl: state.faviconUrl,
      });
    },
    [resolvedTabKey, emitMetaIfChanged]
  );

  const openFindBar = useCallback(() => {
    if (!nativeWebView || !activeUrl) {
      return;
    }
    findBarOpenRef.current = true;
    setFindBarOpen(true);
    if (findInputRef.current) {
      findInputRef.current.focus();
      findInputRef.current.select();
    }
  }, [nativeWebView, activeUrl]);

  const closeFindBar = useCallback(() => {
    if (findDebounceTimerRef.current !== null) {
      window.clearTimeout(findDebounceTimerRef.current);
      findDebounceTimerRef.current = null;
    }
    findBarOpenRef.current = false;
    setFindBarOpen(false);
    setFindMatch(EMPTY_FIND_MATCH);
    if (nativeWebView) {
      void nativeWebView.stopFindInPage(resolvedTabKey);
    }
  }, [nativeWebView, resolvedTabKey]);

  const stepFind = useCallback(
    (forward: boolean) => {
      if (!nativeWebView) {
        return;
      }
      if (findDebounceTimerRef.current !== null) {
        window.clearTimeout(findDebounceTimerRef.current);
        findDebounceTimerRef.current = null;
      }
      const trimmed = findQuery.trim();
      if (!trimmed) {
        setFindMatch(EMPTY_FIND_MATCH);
        void nativeWebView.stopFindInPage(resolvedTabKey);
        return;
      }
      void nativeWebView.findInPage({
        tabKey: resolvedTabKey,
        text: findQuery,
        forward,
        findNext: true,
      });
    },
    [nativeWebView, resolvedTabKey, findQuery]
  );

  useEffect(() => {
    if (findBarOpen) {
      findInputRef.current?.focus();
    }
  }, [findBarOpen]);

  useEffect(() => {
    if (!isVisible && findBarOpen) {
      closeFindBar();
    }
  }, [isVisible, findBarOpen, closeFindBar]);

  const supportsThreeLayerStack = Boolean(nativeWebView?.setOverlayActive);

  // Subscribe to per-tabKey native WebView state, find-in-page, shortcuts,
  // and hosted native events (dialogs, device choosers, downloads, uploads).
  useEffect(() => {
    if (!nativeWebView) {
      return;
    }
    const unsubState = nativeWebView.onStateChange((state) => {
      if (state.tabKey !== resolvedTabKey) {
        return;
      }
      applyNativeState(state);
    });
    const unsubFind = nativeWebView.onFoundInPage((result) => {
      if (result.tabKey !== resolvedTabKey) {
        return;
      }
      setFindMatch({
        activeMatchOrdinal: result.activeMatchOrdinal,
        matches: result.matches,
      });
    });
    const unsubShortcut = nativeWebView.onShortcutAction?.((action) => {
      if (action.tabKey !== resolvedTabKey) {
        return;
      }
      if (action.type === 'find') {
        openFindBar();
        return;
      }
      if (action.type === 'escape' && findBarOpenRef.current) {
        closeFindBar();
      }
    });
    const unsubDialog = nativeWebView.onDialogRequest?.((request) => {
      if (request.tabKey !== resolvedTabKey) {
        return;
      }
      setNativeDialog(request);
    });
    const unsubDevice = nativeWebView.onDeviceChooserEvent?.((event) => {
      if (event.tabKey && event.tabKey !== resolvedTabKey) {
        return;
      }
      if (event.type === 'close') {
        setDeviceChooser((prev) =>
          prev && prev.requestId === event.requestId ? null : prev
        );
        return;
      }
      setDeviceChooser(event);
    });
    const unsubDownload = nativeWebView.onDownloadStateChange?.((item) => {
      if (item.tabKey !== resolvedTabKey) {
        return;
      }
      setDownloads((prev) => {
        const idx = prev.findIndex((d) => d.downloadId === item.downloadId);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = item;
          return next;
        }
        return [item, ...prev].slice(0, 3);
      });
    });
    const unsubUpload = nativeWebView.onUploadNotice?.((notice) => {
      if (notice.tabKey !== resolvedTabKey) {
        return;
      }
      setUploadNotice(notice);
    });
    const unsubAgent = nativeWebView.onAgentStateChange?.((nextAgentState) => {
      if (nextAgentState.tabKey !== resolvedTabKey) {
        return;
      }
      setAgentState(nextAgentState.active ? nextAgentState : null);
    });

    void nativeWebView
      .getDownloadDir?.()
      .then((dir) => {
        if (dir) {
          setDownloadDir(dir);
        }
      })
      .catch(() => undefined);

    return () => {
      unsubState();
      unsubFind();
      unsubShortcut?.();
      unsubDialog?.();
      unsubDevice?.();
      unsubDownload?.();
      unsubUpload?.();
      unsubAgent?.();
    };
  }, [nativeWebView, resolvedTabKey, applyNativeState, openFindBar, closeFindBar]);

  // Keep-alive lifecycle (Scheme A): NEVER call nativeWebView.destroy() on unmount.
  // Only hide the native view if this component unmounts while currently visible.
  useEffect(() => {
    if (!nativeWebView) {
      return;
    }
    return () => {
      if (
        nativeShownKeyRef.current === resolvedTabKey &&
        nativeVisibleRef.current
      ) {
        nativeVisibleRef.current = false;
        void nativeWebView.setVisible({
          tabKey: resolvedTabKey,
          visible: false,
        });
      }
    };
  }, [nativeWebView, resolvedTabKey]);

  // Synchronize show / navigate / visibility for this tabKey.
  useEffect(() => {
    if (!nativeWebView) {
      return;
    }

    if (!activeUrl) {
      if (
        nativeShownKeyRef.current === resolvedTabKey &&
        nativeVisibleRef.current
      ) {
        nativeVisibleRef.current = false;
        void nativeWebView.setVisible({
          tabKey: resolvedTabKey,
          visible: false,
        });
      }
      return;
    }

    const blocked = hasBlockingOverlay();
    isHiddenByOverlayRef.current = blocked;

    if (!isVisible || (blocked && !supportsThreeLayerStack)) {
      if (
        nativeShownKeyRef.current === resolvedTabKey &&
        nativeVisibleRef.current
      ) {
        nativeVisibleRef.current = false;
        void nativeWebView.setVisible({
          tabKey: resolvedTabKey,
          visible: false,
        });
      }
      return;
    }

    let cancelled = false;
    const isAlreadyShownForKey = nativeShownKeyRef.current === resolvedTabKey;

    if (!isAlreadyShownForKey || !nativeVisibleRef.current) {
      const targetUrl =
        isAlreadyShownForKey && lastSentUrlRef.current
          ? lastSentUrlRef.current
          : activeUrl;
      nativeShownKeyRef.current = resolvedTabKey;
      nativeVisibleRef.current = true;
      lastSentUrlRef.current = targetUrl;
      const bounds = readHostBounds(nativeHostRef.current) ?? {
        x: 0,
        y: 0,
        width: 0,
        height: 0,
      };
      void nativeWebView
        .show({ tabKey: resolvedTabKey, url: targetUrl, bounds })
        .then((state) => {
          if (!cancelled && state && state.tabKey === resolvedTabKey) {
            applyNativeState(state);
          }
          if (!cancelled && supportsThreeLayerStack) {
            void nativeWebView.setOverlayActive?.({
              tabKey: resolvedTabKey,
              overlayActive: hasBlockingOverlay(),
            });
          }
        })
        .catch(() => {
          // Native errors are surfaced through onStateChange.
        });
    } else if (lastSentUrlRef.current !== activeUrl) {
      lastSentUrlRef.current = activeUrl;
      void nativeWebView
        .navigate({ tabKey: resolvedTabKey, url: activeUrl })
        .then((state) => {
          if (!cancelled && state && state.tabKey === resolvedTabKey) {
            applyNativeState(state);
          }
          if (!cancelled && supportsThreeLayerStack) {
            void nativeWebView.setOverlayActive?.({
              tabKey: resolvedTabKey,
              overlayActive: hasBlockingOverlay(),
            });
          }
        })
        .catch(() => {
          // Native errors are surfaced through onStateChange.
        });
    } else if (supportsThreeLayerStack) {
      void nativeWebView.setOverlayActive?.({
        tabKey: resolvedTabKey,
        overlayActive: blocked,
      });
    }

    return () => {
      cancelled = true;
    };
  }, [nativeWebView, resolvedTabKey, activeUrl, isVisible, applyNativeState]);

  // Synchronize native host bounds and blocking overlay visibility while visible.
  useEffect(() => {
    if (!nativeWebView || !activeUrl || !isVisible) {
      return;
    }

    const cancelPendingBoundsSync = () => {
      if (boundsRafRef.current !== null) {
        if (typeof window.cancelAnimationFrame === 'function') {
          window.cancelAnimationFrame(boundsRafRef.current);
        }
        boundsRafRef.current = null;
      }
    };

    const syncBounds = () => {
      cancelPendingBoundsSync();
      if (
        nativeShownKeyRef.current !== resolvedTabKey ||
        !nativeVisibleRef.current
      ) {
        return;
      }
      const bounds = readHostBounds(nativeHostRef.current);
      if (bounds) {
        void nativeWebView.setBounds({ tabKey: resolvedTabKey, bounds });
      }
    };

    const scheduleBoundsSync = () => {
      if (typeof window.requestAnimationFrame !== 'function') {
        syncBounds();
        return;
      }
      if (boundsRafRef.current !== null) {
        return;
      }
      boundsRafRef.current = window.requestAnimationFrame(() => {
        boundsRafRef.current = null;
        syncBounds();
      });
    };

    const syncOverlayVisibility = () => {
      const blocked = hasBlockingOverlay();
      if (blocked === isHiddenByOverlayRef.current) {
        return;
      }
      isHiddenByOverlayRef.current = blocked;

      if (supportsThreeLayerStack) {
        if (nativeShownKeyRef.current === resolvedTabKey) {
          void nativeWebView.setOverlayActive?.({
            tabKey: resolvedTabKey,
            overlayActive: blocked,
          });
          if (!blocked) {
            syncBounds();
          }
        }
        return;
      }

      if (blocked) {
        if (
          nativeShownKeyRef.current === resolvedTabKey &&
          nativeVisibleRef.current
        ) {
          nativeVisibleRef.current = false;
          void nativeWebView.setVisible({
            tabKey: resolvedTabKey,
            visible: false,
          });
        }
        return;
      }

      if (nativeShownKeyRef.current === resolvedTabKey) {
        nativeVisibleRef.current = true;
        void nativeWebView.setVisible({
          tabKey: resolvedTabKey,
          visible: true,
        });
        syncBounds();
      } else {
        const bounds = readHostBounds(nativeHostRef.current) ?? {
          x: 0,
          y: 0,
          width: 0,
          height: 0,
        };
        nativeShownKeyRef.current = resolvedTabKey;
        nativeVisibleRef.current = true;
        lastSentUrlRef.current = activeUrl;
        void nativeWebView
          .show({ tabKey: resolvedTabKey, url: activeUrl, bounds })
          .then((state) => {
            if (state && state.tabKey === resolvedTabKey) {
              applyNativeState(state);
            }
          })
          .catch(() => {
            // Native errors are surfaced through onStateChange.
          });
      }
    };

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && nativeHostRef.current) {
      resizeObserver = new ResizeObserver(() => {
        scheduleBoundsSync();
      });
      resizeObserver.observe(nativeHostRef.current);
    }

    window.addEventListener('resize', scheduleBoundsSync);

    let mutationObserver: MutationObserver | null = null;
    if (
      typeof MutationObserver !== 'undefined' &&
      typeof document !== 'undefined' &&
      document.body
    ) {
      mutationObserver = new MutationObserver(() => {
        syncOverlayVisibility();
      });
      mutationObserver.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['role', 'data-native-overlay'],
      });
    }

    syncOverlayVisibility();

    return () => {
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      window.removeEventListener('resize', scheduleBoundsSync);
      cancelPendingBoundsSync();
    };
  }, [nativeWebView, resolvedTabKey, activeUrl, isVisible, applyNativeState]);

  // Re-sync bounds when find bar layout changes.
  useEffect(() => {
    const findBarChanged = prevFindBarOpenRef.current !== findBarOpen;
    prevFindBarOpenRef.current = findBarOpen;

    if (!findBarChanged) {
      return;
    }
    if (
      !nativeWebView ||
      !activeUrl ||
      !isVisible ||
      nativeShownKeyRef.current !== resolvedTabKey ||
      !nativeVisibleRef.current
    ) {
      return;
    }
    const bounds = readHostBounds(nativeHostRef.current);
    if (bounds) {
      void nativeWebView.setBounds({ tabKey: resolvedTabKey, bounds });
    }
  }, [nativeWebView, resolvedTabKey, activeUrl, isVisible, findBarOpen]);

  // Global Cmd/Ctrl + F shortcut and Escape to dismiss find bar when visible.
  useEffect(() => {
    if (!isVisible || !nativeWebView || !activeUrl) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'f'
      ) {
        event.preventDefault();
        openFindBar();
        return;
      }
      if (
        findBarOpenRef.current &&
        event.key === 'Escape' &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey
      ) {
        event.preventDefault();
        event.stopPropagation();
        closeFindBar();
      }
    };
    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [isVisible, nativeWebView, activeUrl, openFindBar, closeFindBar]);

  const navigateTo = (rawUrl: string) => {
    const normalized = normalizeWebViewUrl(rawUrl);
    if (!normalized) {
      setAddressError('请输入有效的 http:// 或 https:// 网址');
      return;
    }
    setAddressError(null);
    setAddressInput(normalized);

    if (nativeWebView && nativeShownKeyRef.current === resolvedTabKey) {
      lastSentUrlRef.current = normalized;
      setNav((prev) => {
        const nextHistory = [
          ...prev.history.slice(0, prev.index + 1),
          normalized,
        ];
        return {
          history: nextHistory,
          index: nextHistory.length - 1,
          reloadKey: 0,
          isLoading: true,
        };
      });
      void nativeWebView
        .navigate({ tabKey: resolvedTabKey, url: normalized })
        .then((state) => {
          if (state && state.tabKey === resolvedTabKey) {
            applyNativeState(state);
          }
        })
        .catch(() => {
          // Native errors are surfaced through onStateChange.
        });
      return;
    }

    if (!nativeWebView) {
      emitMetaIfChanged({ url: normalized });
    }

    setNav((prev) => {
      const currentUrl = prev.index >= 0 ? prev.history[prev.index] : null;
      if (currentUrl === normalized) {
        return {
          ...prev,
          reloadKey: prev.reloadKey + 1,
          isLoading: true,
        };
      }
      const nextHistory = [
        ...prev.history.slice(0, prev.index + 1),
        normalized,
      ];
      return {
        history: nextHistory,
        index: nextHistory.length - 1,
        reloadKey: 0,
        isLoading: true,
      };
    });
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    navigateTo(addressInput);
  };

  const handleBack = () => {
    if (!canGoBack) {
      return;
    }
    if (nativeWebView) {
      setAddressError(null);
      void nativeWebView.goBack(resolvedTabKey);
      return;
    }
    const nextIndex = nav.index - 1;
    const targetUrl = nav.history[nextIndex] ?? '';
    setAddressError(null);
    setAddressInput(targetUrl);
    emitMetaIfChanged({ url: targetUrl });
    setNav((prev) => ({
      ...prev,
      index: nextIndex,
      reloadKey: 0,
      isLoading: true,
    }));
  };

  const handleForward = () => {
    if (!canGoForward) {
      return;
    }
    if (nativeWebView) {
      setAddressError(null);
      void nativeWebView.goForward(resolvedTabKey);
      return;
    }
    const nextIndex = nav.index + 1;
    const targetUrl = nav.history[nextIndex] ?? '';
    setAddressError(null);
    setAddressInput(targetUrl);
    emitMetaIfChanged({ url: targetUrl });
    setNav((prev) => ({
      ...prev,
      index: nextIndex,
      reloadKey: 0,
      isLoading: true,
    }));
  };

  const handleReload = () => {
    if (!effectiveUrl) {
      return;
    }
    if (nativeWebView) {
      void nativeWebView.reload(resolvedTabKey);
      return;
    }
    setNav((prev) => ({
      ...prev,
      reloadKey: prev.reloadKey + 1,
      isLoading: true,
    }));
  };

  const handleCopyUrl = async () => {
    if (!effectiveUrl) {
      return;
    }
    try {
      const ok = await bridge.copyText(effectiveUrl);
      if (ok) {
        setCopied(true);
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = window.setTimeout(() => {
          setCopied(false);
          copyTimerRef.current = null;
        }, 1600);
      }
    } catch {
      // Clipboard unavailable in restricted contexts.
    }
  };

  const handleCaptureToChat = async () => {
    if (!onCaptureToChat || captureStatus === 'capturing') {
      return;
    }
    setCaptureStatus('capturing');
    try {
      await onCaptureToChat(resolvedTabKey);
      setCaptureStatus('done');
      if (captureTimerRef.current !== null) {
        window.clearTimeout(captureTimerRef.current);
      }
      captureTimerRef.current = window.setTimeout(() => {
        setCaptureStatus('idle');
        captureTimerRef.current = null;
      }, 1600);
    } catch {
      setCaptureStatus('idle');
    }
  };

  const handleFindInputChange = (nextValue: string) => {
    setFindQuery(nextValue);
    if (findDebounceTimerRef.current !== null) {
      window.clearTimeout(findDebounceTimerRef.current);
      findDebounceTimerRef.current = null;
    }
    if (!nativeWebView) {
      return;
    }
    if (!nextValue.trim()) {
      setFindMatch(EMPTY_FIND_MATCH);
      void nativeWebView.stopFindInPage(resolvedTabKey);
      return;
    }
    findDebounceTimerRef.current = window.setTimeout(() => {
      findDebounceTimerRef.current = null;
      void nativeWebView.findInPage({
        tabKey: resolvedTabKey,
        text: nextValue,
        forward: true,
        findNext: false,
      });
    }, FIND_DEBOUNCE_MS);
  };

  const handleFindInputKeyDown = (
    event: ReactKeyboardEvent<HTMLInputElement>
  ) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      stepFind(!event.shiftKey);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeFindBar();
    }
  };

  const iframeTitle = title?.trim() || effectiveUrl || '网页预览';
  const showFindBar = Boolean(findBarOpen && nativeWebView && activeUrl);
  const hasFindQuery = findQuery.trim().length > 0;
  const hasBrowserHole = Boolean(
    supportsThreeLayerStack && activeUrl && isVisible && !nativeError
  );

  useEffect(() => {
    if (!hasBrowserHole) {
      activeBrowserHoleTabKeys.delete(resolvedTabKey);
      syncDocumentBrowserHoleAttribute();
      return;
    }
    activeBrowserHoleTabKeys.add(resolvedTabKey);
    syncDocumentBrowserHoleAttribute();
    return () => {
      activeBrowserHoleTabKeys.delete(resolvedTabKey);
      syncDocumentBrowserHoleAttribute();
    };
  }, [hasBrowserHole, resolvedTabKey]);

  const handleRespondDialog = useCallback(
    (accepted: boolean, promptValue?: string) => {
      if (!nativeDialog || !nativeWebView?.respondToDialog) {
        setNativeDialog(null);
        return;
      }
      const requestId = nativeDialog.requestId;
      setNativeDialog(null);
      void nativeWebView.respondToDialog({
        requestId,
        accepted,
        promptValue: promptValue ?? null,
      });
    },
    [nativeDialog, nativeWebView]
  );

  const handleRespondDeviceChooser = useCallback(
    (deviceId: string | null) => {
      if (!deviceChooser || !nativeWebView?.respondToDeviceChooser) {
        setDeviceChooser(null);
        return;
      }
      const requestId = deviceChooser.requestId;
      setDeviceChooser(null);
      void nativeWebView.respondToDeviceChooser({
        requestId,
        deviceId,
      });
    },
    [deviceChooser, nativeWebView]
  );

  const handleChooseDownloadDir = useCallback(() => {
    if (!nativeWebView?.chooseDownloadDir) {
      return;
    }
    void nativeWebView
      .chooseDownloadDir()
      .then((dir) => {
        if (dir) {
          setDownloadDir(dir);
        }
      })
      .catch(() => undefined);
  }, [nativeWebView]);

  const handleRespondDownload = useCallback(
    (downloadId: string, action: 'allow' | 'save-as' | 'cancel') => {
      void nativeWebView?.respondToDownload?.({ downloadId, action });
    },
    [nativeWebView]
  );

  const handleShowDownloadedItem = useCallback(
    (savePath: string) => {
      void nativeWebView?.showDownloadedItem?.(savePath);
    },
    [nativeWebView]
  );

  const handleDismissDownloadItem = useCallback((downloadId: string) => {
    setDownloads((prev) => prev.filter((item) => item.downloadId !== downloadId));
  }, []);

  return (
    <div
      data-slot="browser-webview"
      data-tab-key={resolvedTabKey}
      data-browser-hole-transparent={hasBrowserHole ? 'true' : undefined}
      className={cn(
        'flex h-full min-h-[320px] flex-col overflow-hidden rounded-item border border-line bg-surface',
        className
      )}
    >
      {/* Row 1: Navigation + URL bar + Page actions */}
      <div className="ui-header-gradient flex shrink-0 items-center gap-1.5 border-b border-line-subtle px-2.5 py-2">
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            aria-label="后退"
            disabled={!canGoBack}
            onClick={handleBack}
            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-35"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="前进"
            disabled={!canGoForward}
            onClick={handleForward}
            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-35"
          >
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="刷新页面"
            disabled={!effectiveUrl}
            onClick={handleReload}
            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-35"
          >
            <RotateCw
              className={cn(
                'h-3.5 w-3.5',
                isLoading && effectiveUrl && 'animate-spin'
              )}
              aria-hidden="true"
            />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="min-w-0 flex-1">
          <input
            ref={addressInputRef}
            type="text"
            inputMode="url"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            aria-label="网页地址"
            placeholder="输入网址，如 http://localhost:3000"
            value={addressInput}
            onChange={(event) => {
              setAddressInput(event.target.value);
              if (addressError) {
                setAddressError(null);
              }
            }}
            className="h-7 w-full rounded-chip border border-line bg-surface px-2.5 font-mono text-2xs text-ink outline-none transition-colors placeholder:font-sans placeholder:text-ink-subtle focus:border-brand-violet"
          />
        </form>

        <div className="flex shrink-0 items-center gap-0.5">
          {activeUrl && nativeWebView ? (
            <>
              <button
                type="button"
                aria-label="页内查找"
                title="页内查找 (⌘F)"
                aria-pressed={findBarOpen}
                onClick={() => {
                  if (findBarOpen) {
                    closeFindBar();
                  } else {
                    openFindBar();
                  }
                }}
                className={cn(
                  'inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md transition-colors',
                  findBarOpen
                    ? 'bg-brand-violet-soft text-brand-violet'
                    : 'text-ink-secondary hover:bg-surface-hover hover:text-ink'
                )}
              >
                <Search className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              {onCaptureToChat ? (
                <button
                  type="button"
                  aria-label="截图发送到对话"
                  title="截图发送到对话"
                  disabled={captureStatus === 'capturing'}
                  onClick={() => {
                    void handleCaptureToChat();
                  }}
                  className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {captureStatus === 'capturing' ? (
                    <Loader2
                      className="h-3.5 w-3.5 animate-spin"
                      aria-hidden="true"
                    />
                  ) : captureStatus === 'done' ? (
                    <Check
                      className="h-3.5 w-3.5 text-status-online"
                      aria-hidden="true"
                    />
                  ) : (
                    <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                </button>
              ) : null}
            </>
          ) : null}

          <button
            type="button"
            aria-label="复制链接"
            disabled={!effectiveUrl}
            onClick={handleCopyUrl}
            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-35"
          >
            {copied ? (
              <Check className="h-3.5 w-3.5 text-status-online" aria-hidden="true" />
            ) : (
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
          {effectiveUrl ? (
            nativeWebView ? (
              <button
                type="button"
                aria-label="在外部浏览器打开"
                title="在外部浏览器打开"
                onClick={() => {
                  void bridge.openExternal(effectiveUrl);
                }}
                className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink"
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            ) : (
              <a
                href={effectiveUrl}
                target="_blank"
                rel="noopener noreferrer"
                aria-label="在新标签页打开"
                title="在新标签页打开"
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink"
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            )
          ) : (
            <span
              aria-hidden="true"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-ink-secondary opacity-35"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </span>
          )}
        </div>
      </div>

      {/* Inline URL validation error */}
      {addressError ? (
        <div
          role="alert"
          className="shrink-0 border-b border-line-subtle bg-danger-bg px-3 py-1.5 text-2xs text-danger"
        >
          {addressError}
        </div>
      ) : null}

      {/* Native WebContentsView load error */}
      {nativeError ? (
        <div
          role="alert"
          data-slot="native-webview-error"
          className="shrink-0 border-b border-line-subtle bg-danger-bg px-3 py-1.5 text-2xs text-danger"
        >
          {nativeError}
        </div>
      ) : null}

      {/* Upload validation notice */}
      {uploadNotice ? (
        <NativeUploadNoticeBanner
          notice={uploadNotice}
          onDismiss={() => setUploadNotice(null)}
        />
      ) : null}

      {/* Main viewport / empty start panel */}
      {activeUrl ? (
        <div
          data-browser-hole-transparent={hasBrowserHole ? 'true' : undefined}
          className="relative flex min-h-0 flex-1 flex-col bg-surface-tint"
        >
          {isLoading ? (
            <div
              data-slot="browser-webview-loading"
              role="status"
              aria-label="正在加载网页"
              className="pointer-events-none absolute top-0 right-0 left-0 z-10 h-0.5 overflow-hidden bg-surface-subtle"
            >
              <div className="h-full w-2/5 animate-pulse rounded-full bg-brand-violet" />
            </div>
          ) : null}

          {showFindBar ? (
            <div className="flex shrink-0 justify-end border-b border-line-subtle bg-surface-tint px-2.5 py-1.5">
              <div
                data-slot="webview-find-bar"
                className="inline-flex max-w-full items-center gap-1 rounded-item border border-line bg-surface px-2 py-1 shadow-card"
              >
                <Search
                  className="h-3.5 w-3.5 shrink-0 text-ink-subtle"
                  aria-hidden="true"
                />
                <input
                  ref={findInputRef}
                  type="text"
                  aria-label="页内查找内容"
                  placeholder="在页面中查找..."
                  value={findQuery}
                  onChange={(event) => handleFindInputChange(event.target.value)}
                  onKeyDown={handleFindInputKeyDown}
                  className="h-6 w-40 min-w-0 bg-transparent text-ui-xs text-ink outline-none placeholder:text-ink-subtle"
                />
                {hasFindQuery ? (
                  <span
                    data-slot="webview-find-count"
                    className="shrink-0 rounded-full bg-surface-subtle px-1.5 py-0.5 font-mono text-2xs text-ink-muted tabular-nums"
                  >
                    {findMatch.activeMatchOrdinal} / {findMatch.matches}
                  </span>
                ) : null}
                <button
                  type="button"
                  aria-label="上一处"
                  title="上一处 (Shift+Enter)"
                  disabled={!hasFindQuery}
                  onClick={() => stepFind(false)}
                  className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-35"
                >
                  <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label="下一处"
                  title="下一处 (Enter)"
                  disabled={!hasFindQuery}
                  onClick={() => stepFind(true)}
                  className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-35"
                >
                  <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label="关闭页内查找"
                  title="关闭页内查找 (Esc)"
                  onClick={closeFindBar}
                  className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          ) : null}

          <div
            data-browser-hole-transparent={hasBrowserHole ? 'true' : undefined}
            className="relative min-h-0 flex-1 bg-surface"
          >
            {nativeWebView ? (
              <div
                ref={nativeHostRef}
                data-slot="native-webview-host"
                data-browser-hole-transparent={
                  hasBrowserHole ? 'true' : undefined
                }
                aria-label={iframeTitle}
                className="h-full w-full bg-surface"
              />
            ) : (
              <iframe
                key={`${activeUrl}-${nav.reloadKey}`}
                data-slot="browser-webview-iframe"
                data-reload-key={nav.reloadKey}
                src={activeUrl}
                title={iframeTitle}
                sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
                referrerPolicy="no-referrer"
                onLoad={() =>
                  setNav((prev) =>
                    prev.isLoading ? { ...prev, isLoading: false } : prev
                  )
                }
                className="block h-full w-full border-0 bg-surface"
              />
            )}

            {agentState?.active ? (
              <NativeAgentControlOverlay
                agentState={agentState}
                availableAgents={availableAgents}
                onTakeOver={() => {
                  setAgentState(null);
                  void nativeWebView?.takeOverFromAgent?.(resolvedTabKey);
                }}
              />
            ) : null}
          </div>

          <NativeDownloadBar
            downloads={downloads}
            downloadDir={downloadDir}
            onChooseDownloadDir={
              nativeWebView?.chooseDownloadDir
                ? handleChooseDownloadDir
                : undefined
            }
            onRespondDownload={handleRespondDownload}
            onShowDownloadedItem={handleShowDownloadedItem}
            onDismissItem={handleDismissDownloadItem}
          />

          {nativeDialog ? (
            <NativeJsDialogOverlay
              dialog={nativeDialog}
              onRespond={handleRespondDialog}
            />
          ) : null}

          {deviceChooser ? (
            <NativeDeviceChooserOverlay
              chooser={deviceChooser}
              onRespond={handleRespondDeviceChooser}
            />
          ) : null}

          {!nativeWebView && !hintDismissed ? (
            <div
              data-slot="browser-webview-hint"
              className="flex shrink-0 items-center justify-between gap-2 border-t border-line-subtle bg-surface px-3 py-1.5 text-2xs text-ink-muted"
            >
              <div className="flex min-w-0 items-center gap-1.5">
                <Info className="h-3.5 w-3.5 shrink-0 text-ink-subtle" aria-hidden="true" />
                <span className="truncate">
                  部分外部网站可能禁止 iframe 嵌入，如无法加载可点击右上角在新标签页打开。
                </span>
              </div>
              <button
                type="button"
                aria-label="隐藏提示"
                onClick={() => setHintDismissed(true)}
                className="inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-ink-subtle transition-colors hover:bg-surface-hover hover:text-ink"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            </div>
          ) : null}
        </div>
      ) : (
        <div
          data-slot="browser-webview-empty"
          className="ui-page-gradient flex min-h-0 flex-1 flex-col items-center justify-center gap-5 overflow-auto p-6 text-center"
        >
          <div className="flex h-11 w-11 items-center justify-center rounded-card border border-line bg-surface/90 text-ink-secondary shadow-card backdrop-blur-sm">
            <Globe className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="max-w-xs space-y-1">
            <p className="text-ui-md font-semibold text-ink">
              输入网址开始网页预览
            </p>
            <p className="text-ui-xs leading-relaxed text-ink-muted">
              在上方地址栏输入本地服务或 HTTPS 网址，或选择一个快捷入口直接预览。
            </p>
          </div>
          <div className="flex w-full max-w-xs flex-col gap-2">
            {WEBVIEW_QUICK_PRESETS.map((preset) => (
              <button
                key={preset.url}
                type="button"
                onClick={() => navigateTo(preset.url)}
                className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-item border border-line bg-surface/90 px-3 py-2 text-left backdrop-blur-sm transition-colors hover:border-line-strong hover:bg-surface-hover"
              >
                <div className="min-w-0">
                  <div className="truncate text-ui-xs font-medium text-ink">
                    {preset.label}
                  </div>
                  <div className="truncate font-mono text-2xs text-ink-muted">
                    {preset.url}
                  </div>
                </div>
                <ArrowRight
                  className="h-3.5 w-3.5 shrink-0 text-ink-subtle"
                  aria-hidden="true"
                />
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
