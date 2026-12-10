import {
  isSafeExternalHttpUrl,
  type DesktopWebViewBounds,
  type DesktopWebViewState,
} from '@chatbot/shared-util-desktop';
import type { BrowserWindow, WebContentsView } from 'electron';

export const WEBVIEW_PARTITION = 'persist:pachat-browser-preview';

const ERR_ABORTED = -3;

export function sanitizeWebViewBounds(
  bounds: DesktopWebViewBounds
): DesktopWebViewBounds {
  const clamp = (value: number): number => {
    if (!Number.isFinite(value)) {
      return 0;
    }
    return Math.max(0, Math.round(value));
  };

  return {
    x: clamp(bounds.x),
    y: clamp(bounds.y),
    width: clamp(bounds.width),
    height: clamp(bounds.height),
  };
}

export function resolveWebViewUrl(url: string): string {
  const trimmed = url.trim();
  if (!isSafeExternalHttpUrl(trimmed)) {
    throw new Error(
      `Unsupported WebView URL: only http:// and https:// URLs are allowed.`
    );
  }
  return new URL(trimmed).toString();
}

export interface WebViewControllerDeps {
  readonly mainWindow: BrowserWindow;
  readonly createView: () => WebContentsView;
  readonly openExternal: (url: string) => Promise<void>;
  readonly onStateChange: (state: DesktopWebViewState) => void;
}

const INITIAL_STATE: DesktopWebViewState = {
  url: '',
  title: '',
  isLoading: false,
  canGoBack: false,
  canGoForward: false,
  error: null,
};

export class WebViewController {
  private view: WebContentsView | null = null;
  private attached = false;
  private bounds: DesktopWebViewBounds = { x: 0, y: 0, width: 0, height: 0 };
  private state: DesktopWebViewState = { ...INITIAL_STATE };
  private readonly deps: WebViewControllerDeps;

  constructor(deps: WebViewControllerDeps) {
    this.deps = deps;
  }

  getState(): DesktopWebViewState {
    return { ...this.state };
  }

  async show(options: {
    readonly url: string;
    readonly bounds: DesktopWebViewBounds;
  }): Promise<DesktopWebViewState> {
    const safeUrl = resolveWebViewUrl(options.url);
    const sanitizedBounds = sanitizeWebViewBounds(options.bounds);
    const view = this.ensureView();

    this.bounds = sanitizedBounds;
    view.setBounds(sanitizedBounds);
    view.setVisible(true);

    if (this.state.url !== safeUrl) {
      await this.loadUrlIntoView(view, safeUrl);
    } else {
      this.broadcastState();
    }

    return this.getState();
  }

  setBounds(bounds: DesktopWebViewBounds): void {
    const sanitized = sanitizeWebViewBounds(bounds);
    this.bounds = sanitized;
    if (this.view) {
      this.view.setBounds(sanitized);
    }
  }

  setVisible(visible: boolean): void {
    if (!this.view) {
      return;
    }
    if (visible) {
      this.view.setBounds(this.bounds);
    }
    this.view.setVisible(visible);
  }

  async navigate(url: string): Promise<DesktopWebViewState> {
    const safeUrl = resolveWebViewUrl(url);
    const view = this.ensureView();
    await this.loadUrlIntoView(view, safeUrl);
    return this.getState();
  }

  goBack(): void {
    if (!this.view || this.view.webContents.isDestroyed()) {
      return;
    }
    if (this.view.webContents.navigationHistory.canGoBack()) {
      this.view.webContents.navigationHistory.goBack();
    }
  }

  goForward(): void {
    if (!this.view || this.view.webContents.isDestroyed()) {
      return;
    }
    if (this.view.webContents.navigationHistory.canGoForward()) {
      this.view.webContents.navigationHistory.goForward();
    }
  }

  reload(): void {
    if (!this.view || this.view.webContents.isDestroyed()) {
      return;
    }
    this.view.webContents.reload();
  }

  destroy(): void {
    const current = this.view;
    this.view = null;

    if (current) {
      if (this.attached && !this.deps.mainWindow.isDestroyed()) {
        try {
          this.deps.mainWindow.contentView.removeChildView(current);
        } catch {
          // Ignore teardown races when window is already closing.
        }
      }
      if (!current.webContents.isDestroyed()) {
        current.webContents.close();
      }
    }

    this.attached = false;
    this.state = { ...INITIAL_STATE };
  }

  private ensureView(): WebContentsView {
    if (this.view && !this.view.webContents.isDestroyed()) {
      if (!this.attached && !this.deps.mainWindow.isDestroyed()) {
        this.deps.mainWindow.contentView.addChildView(this.view);
        this.attached = true;
      }
      return this.view;
    }

    const view = this.deps.createView();
    this.view = view;
    if (!this.deps.mainWindow.isDestroyed()) {
      this.deps.mainWindow.contentView.addChildView(view);
      this.attached = true;
    }
    view.setBounds(this.bounds);
    this.attachWebContentsListeners(view);
    return view;
  }

  private attachWebContentsListeners(view: WebContentsView): void {
    const wc = view.webContents;

    wc.setWindowOpenHandler(({ url }) => {
      if (!isSafeExternalHttpUrl(url)) {
        return { action: 'deny' };
      }
      const safeTarget = new URL(url.trim()).toString();
      if (!wc.isDestroyed()) {
        void wc.loadURL(safeTarget).catch(() => {
          void this.deps.openExternal(safeTarget);
        });
      } else {
        void this.deps.openExternal(safeTarget);
      }
      return { action: 'deny' };
    });

    wc.on('did-start-loading', () => {
      this.updateState({
        isLoading: true,
        error: null,
      });
    });

    wc.on('did-stop-loading', () => {
      this.syncFromWebContents(view, { isLoading: false });
    });

    wc.on('did-navigate', (_event, navigatedUrl) => {
      this.syncFromWebContents(view, {
        url: navigatedUrl,
        error: null,
      });
    });

    wc.on('did-navigate-in-page', (_event, navigatedUrl) => {
      this.syncFromWebContents(view, {
        url: navigatedUrl,
        error: null,
      });
    });

    wc.on('page-title-updated', (_event, title) => {
      this.updateState({ title });
    });

    wc.on(
      'did-fail-load',
      (_event, errorCode, errorDescription, _validatedURL, isMainFrame) => {
        if (!isMainFrame || errorCode === ERR_ABORTED) {
          return;
        }
        this.syncFromWebContents(view, {
          isLoading: false,
          error: `${errorDescription} (${errorCode})`,
        });
      }
    );
  }

  private async loadUrlIntoView(
    view: WebContentsView,
    safeUrl: string
  ): Promise<void> {
    this.updateState({
      url: safeUrl,
      isLoading: true,
      error: null,
    });
    try {
      await view.webContents.loadURL(safeUrl);
    } catch (error) {
      const code =
        typeof error === 'object' &&
        error !== null &&
        'errno' in error &&
        typeof (error as { readonly errno: unknown }).errno === 'number'
          ? (error as { readonly errno: number }).errno
          : null;
      if (code === ERR_ABORTED) {
        return;
      }
      const message =
        error instanceof Error ? error.message : 'Failed to load page';
      this.updateState({
        isLoading: false,
        error: message,
      });
    }
  }

  private syncFromWebContents(
    view: WebContentsView,
    patch: Partial<DesktopWebViewState>
  ): void {
    const wc = view.webContents;
    if (wc.isDestroyed()) {
      return;
    }
    this.updateState({
      url: wc.getURL() || this.state.url,
      title: wc.getTitle() || this.state.title,
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
      ...patch,
    });
  }

  private updateState(patch: Partial<DesktopWebViewState>): void {
    this.state = {
      ...this.state,
      ...patch,
    };
    this.broadcastState();
  }

  private broadcastState(): void {
    this.deps.onStateChange(this.getState());
  }
}
