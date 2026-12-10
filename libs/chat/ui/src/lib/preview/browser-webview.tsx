import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import {
  getDesktopBridge,
  type DesktopWebViewBounds,
  type DesktopWebViewState,
} from '@chatbot/shared-util-desktop';
import { cn } from '@chatbot/shared-ui';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  ExternalLink,
  Globe,
  Info,
  Monitor,
  RotateCw,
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
  '[role="dialog"], [role="alertdialog"], [role="menu"]';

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

export interface BrowserWebViewProps {
  readonly initialUrl?: string;
  readonly title?: string;
  readonly className?: string;
}

export function BrowserWebView({
  initialUrl = '',
  title,
  className,
}: BrowserWebViewProps) {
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
  const [viewport, setViewport] = useState<PreviewViewport>('desktop');
  const [copied, setCopied] = useState(false);
  const [hintDismissed, setHintDismissed] = useState(false);
  const [nativeState, setNativeState] = useState<DesktopWebViewState | null>(
    null
  );
  const copyTimerRef = useRef<number | null>(null);
  const addressInputRef = useRef<HTMLInputElement | null>(null);
  const nativeHostRef = useRef<HTMLDivElement | null>(null);
  const nativeMountedRef = useRef(false);
  const lastSentUrlRef = useRef<string | null>(null);
  const isHiddenByOverlayRef = useRef(false);
  const prevViewportRef = useRef<PreviewViewport>(viewport);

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
      setAddressInput(nextNormalized);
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
    };
  }, []);

  const activeUrl =
    nav.index >= 0 ? (nav.history[nav.index] ?? null) : null;
  const effectiveUrl = (nativeWebView && nativeState?.url) || activeUrl;
  const isLoading = nativeWebView
    ? nativeState
      ? nativeState.isLoading
      : Boolean(activeUrl)
    : nav.isLoading;
  const canGoBack = nativeWebView
    ? Boolean(nativeState?.canGoBack)
    : nav.index > 0;
  const canGoForward = nativeWebView
    ? Boolean(nativeState?.canGoForward)
    : nav.index >= 0 && nav.index < nav.history.length - 1;
  const nativeError = nativeWebView ? (nativeState?.error ?? null) : null;

  const applyNativeState = useCallback((state: DesktopWebViewState) => {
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
  }, []);

  useEffect(() => {
    if (!nativeWebView) {
      return;
    }
    const unsubscribe = nativeWebView.onStateChange(applyNativeState);
    return () => {
      unsubscribe();
    };
  }, [nativeWebView, applyNativeState]);

  useEffect(() => {
    if (!nativeWebView) {
      return;
    }
    return () => {
      if (nativeMountedRef.current) {
        nativeMountedRef.current = false;
        lastSentUrlRef.current = null;
        isHiddenByOverlayRef.current = false;
        void nativeWebView.destroy();
      }
    };
  }, [nativeWebView]);

  useEffect(() => {
    if (!nativeWebView) {
      return;
    }
    if (!activeUrl) {
      if (nativeMountedRef.current) {
        nativeMountedRef.current = false;
        lastSentUrlRef.current = null;
        isHiddenByOverlayRef.current = false;
        setNativeState(null);
        void nativeWebView.destroy();
      }
      return;
    }

    let cancelled = false;
    if (!nativeMountedRef.current) {
      nativeMountedRef.current = true;
      lastSentUrlRef.current = activeUrl;
      const bounds = readHostBounds(nativeHostRef.current) ?? {
        x: 0,
        y: 0,
        width: 0,
        height: 0,
      };
      void nativeWebView
        .show({ url: activeUrl, bounds })
        .then((state) => {
          if (!cancelled && state) {
            applyNativeState(state);
          }
        })
        .catch(() => {
          // Native errors are surfaced through onStateChange.
        });
      if (hasBlockingOverlay()) {
        isHiddenByOverlayRef.current = true;
        void nativeWebView.setVisible(false);
      }
    } else if (lastSentUrlRef.current !== activeUrl) {
      lastSentUrlRef.current = activeUrl;
      void nativeWebView
        .navigate(activeUrl)
        .then((state) => {
          if (!cancelled && state) {
            applyNativeState(state);
          }
        })
        .catch(() => {
          // Native errors are surfaced through onStateChange.
        });
    }

    return () => {
      cancelled = true;
    };
  }, [nativeWebView, activeUrl, applyNativeState]);

  useEffect(() => {
    if (!nativeWebView || !activeUrl) {
      return;
    }

    const syncBounds = () => {
      if (!nativeMountedRef.current) {
        return;
      }
      const bounds = readHostBounds(nativeHostRef.current);
      if (bounds) {
        void nativeWebView.setBounds(bounds);
      }
    };

    const syncOverlayVisibility = () => {
      if (!nativeMountedRef.current) {
        return;
      }
      const blocked = hasBlockingOverlay();
      if (blocked === isHiddenByOverlayRef.current) {
        return;
      }
      isHiddenByOverlayRef.current = blocked;
      if (blocked) {
        void nativeWebView.setVisible(false);
      } else {
        void nativeWebView.setVisible(true);
        syncBounds();
      }
    };

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && nativeHostRef.current) {
      resizeObserver = new ResizeObserver(() => {
        syncBounds();
      });
      resizeObserver.observe(nativeHostRef.current);
    }

    window.addEventListener('resize', syncBounds);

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
        attributeFilter: ['role'],
      });
    }

    syncOverlayVisibility();

    return () => {
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      window.removeEventListener('resize', syncBounds);
    };
  }, [nativeWebView, activeUrl]);

  useEffect(() => {
    if (prevViewportRef.current === viewport) {
      return;
    }
    prevViewportRef.current = viewport;
    if (!nativeWebView || !activeUrl || !nativeMountedRef.current) {
      return;
    }
    const bounds = readHostBounds(nativeHostRef.current);
    if (bounds) {
      void nativeWebView.setBounds(bounds);
    }
  }, [nativeWebView, activeUrl, viewport]);

  const navigateTo = (rawUrl: string) => {
    const normalized = normalizeWebViewUrl(rawUrl);
    if (!normalized) {
      setAddressError('请输入有效的 http:// 或 https:// 网址');
      return;
    }
    setAddressError(null);
    setAddressInput(normalized);

    if (nativeWebView && nativeMountedRef.current) {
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
        .navigate(normalized)
        .then((state) => {
          if (state) {
            applyNativeState(state);
          }
        })
        .catch(() => {
          // Native errors are surfaced through onStateChange.
        });
      return;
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
      void nativeWebView.goBack();
      return;
    }
    const nextIndex = nav.index - 1;
    const targetUrl = nav.history[nextIndex] ?? '';
    setAddressError(null);
    setAddressInput(targetUrl);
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
      void nativeWebView.goForward();
      return;
    }
    const nextIndex = nav.index + 1;
    const targetUrl = nav.history[nextIndex] ?? '';
    setAddressError(null);
    setAddressInput(targetUrl);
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
      void nativeWebView.reload();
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

  const iframeTitle = title?.trim() || effectiveUrl || '网页预览';

  return (
    <div
      data-slot="browser-webview"
      className={cn(
        'flex h-full min-h-[320px] flex-col overflow-hidden rounded-item border border-line bg-surface',
        className
      )}
    >
      {/* Row 1: Navigation + URL bar + External actions */}
      <div className="flex shrink-0 items-center gap-1.5 border-b border-line-subtle bg-surface-muted/80 px-2.5 py-2">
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

      {/* Row 2: Viewport switcher & status */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line-subtle bg-surface px-2.5 py-1.5">
        <ViewportSwitcher value={viewport} onChange={setViewport} />
        <div className="flex items-center gap-2">
          {nativeWebView ? (
            <span
              data-slot="native-webview-badge"
              title="桌面端原生 Chromium 视图，不受 X-Frame-Options 限制"
              className="rounded-full bg-brand-violet-soft px-2 py-0.5 text-2xs font-medium text-brand-violet"
            >
              原生视图
            </span>
          ) : null}
          <span className="font-mono text-2xs text-ink-muted tabular-nums">
            {PREVIEW_VIEWPORT_WIDTHS[viewport]}
          </span>
        </div>
      </div>

      {/* Main viewport / empty start panel */}
      {activeUrl ? (
        <div className="relative flex min-h-0 flex-1 flex-col bg-surface-tint">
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

          <div
            className={cn(
              'flex min-h-0 flex-1 justify-center overflow-auto',
              viewport !== 'desktop' && 'p-3'
            )}
          >
            <div
              data-slot="browser-webview-viewport"
              data-viewport={viewport}
              style={{ width: PREVIEW_VIEWPORT_WIDTHS[viewport] }}
              className={cn(
                'h-full max-w-full bg-surface',
                !nativeWebView && 'transition-[width] duration-150',
                viewport !== 'desktop' &&
                  'overflow-hidden rounded-item border border-line shadow-card'
              )}
            >
              {nativeWebView ? (
                <div
                  ref={nativeHostRef}
                  data-slot="native-webview-host"
                  aria-label={iframeTitle}
                  className="h-full min-h-[260px] w-full bg-surface"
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
                  className="h-full min-h-[260px] w-full border-0 bg-surface"
                />
              )}
            </div>
          </div>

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
          className="flex min-h-0 flex-1 flex-col items-center justify-center gap-5 overflow-auto bg-surface-tint p-6 text-center"
        >
          <div className="flex h-11 w-11 items-center justify-center rounded-card border border-line bg-surface text-ink-secondary shadow-card">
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
                className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-item border border-line bg-surface px-3 py-2 text-left transition-colors hover:border-line-strong hover:bg-surface-hover"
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
