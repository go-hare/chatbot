import crypto from 'node:crypto';
import {
  isSafeExternalHttpUrl,
  type DesktopWebViewBounds,
  type DesktopWebViewCaptureResult,
  type DesktopWebViewContextMenuAction,
  type DesktopWebViewFindResult,
  type DesktopWebViewShortcutAction,
  type DesktopWebViewState,
  type DesktopWebViewZOrder,
} from '@chatbot/shared-util-desktop';
import type {
  BaseWindow,
  ContextMenuParams,
  Event as ElectronEvent,
  Input,
  MenuItemConstructorOptions,
  Result as FoundInPageResult,
  WebContentsView,
} from 'electron';
import type { DeviceChooserController } from './device-chooser';
import type { GuestDialogController } from './guest-dialog-controller';
import type { GuestFileChooserController } from './guest-file-chooser-controller';
import type { WcvZOrderController } from './wcv-zorder-controller';

export const WEBVIEW_PARTITION = 'persist:chatbot-browser-preview';
export const MAX_ACTIVE_VIEWS = 8;
export const DEFAULT_AGENT_TAB_BOUNDS: DesktopWebViewBounds = {
  x: 0,
  y: 0,
  width: 960,
  height: 720,
};

const ERR_ABORTED = -3;
const DATA_IMAGE_URL_PREFIX = /^data:image\/[a-z0-9.+-]+[;,]/i;

export function sanitizeTabKey(tabKey: string): string {
  const trimmed = tabKey.trim();
  if (!trimmed) {
    throw new Error('WebView tabKey must be a non-empty string.');
  }
  return trimmed;
}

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

function resolveSafeFaviconUrl(favicons: readonly string[]): string | null {
  for (const raw of favicons) {
    const trimmed = raw.trim();
    if (!trimmed) {
      continue;
    }
    if (isSafeExternalHttpUrl(trimmed)) {
      return new URL(trimmed).toString();
    }
    if (DATA_IMAGE_URL_PREFIX.test(trimmed)) {
      return trimmed;
    }
  }
  return null;
}

export interface WebViewContextMenuParams {
  readonly linkURL: string;
  readonly selectionText: string;
  readonly isEditable: boolean;
}

export interface WebViewContextMenuTemplateOptions {
  readonly tabKey: string;
  readonly pageUrl: string;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly params: WebViewContextMenuParams;
  readonly onContextMenuAction: (
    action: DesktopWebViewContextMenuAction
  ) => void;
  readonly openExternal: (url: string) => Promise<void> | void;
  readonly copyText: (text: string) => void;
  readonly goBack: () => void;
  readonly goForward: () => void;
  readonly reload: () => void;
}

export function buildWebViewContextMenuTemplate(
  options: WebViewContextMenuTemplateOptions
): MenuItemConstructorOptions[] {
  const sections: MenuItemConstructorOptions[][] = [];

  const trimmedLinkUrl = options.params.linkURL.trim();
  if (trimmedLinkUrl && isSafeExternalHttpUrl(trimmedLinkUrl)) {
    const safeLinkUrl = new URL(trimmedLinkUrl).toString();
    sections.push([
      {
        label: '在新标签打开链接',
        click: () => {
          options.onContextMenuAction({
            type: 'open-in-new-tab',
            tabKey: options.tabKey,
            url: safeLinkUrl,
          });
        },
      },
      {
        label: '在外部浏览器打开',
        click: () => {
          void options.openExternal(safeLinkUrl);
        },
      },
      {
        label: '复制链接地址',
        click: () => {
          options.copyText(safeLinkUrl);
        },
      },
    ]);
  }

  const trimmedSelection = options.params.selectionText.trim();
  if (trimmedSelection.length > 0) {
    sections.push([
      { label: '复制', role: 'copy' },
      {
        label: '引用到对话',
        click: () => {
          options.onContextMenuAction({
            type: 'quote-selection',
            tabKey: options.tabKey,
            text: trimmedSelection,
            url: options.pageUrl,
          });
        },
      },
    ]);
  }

  if (options.params.isEditable) {
    sections.push([
      { label: '剪切', role: 'cut' },
      { label: '复制', role: 'copy' },
      { label: '粘贴', role: 'paste' },
      { label: '全选', role: 'selectAll' },
    ]);
  }

  sections.push([
    {
      label: '截图发送到对话',
      click: () => {
        options.onContextMenuAction({
          type: 'capture-to-chat',
          tabKey: options.tabKey,
        });
      },
    },
    { type: 'separator' },
    {
      label: '后退',
      enabled: options.canGoBack,
      click: () => {
        options.goBack();
      },
    },
    {
      label: '前进',
      enabled: options.canGoForward,
      click: () => {
        options.goForward();
      },
    },
    {
      label: '刷新',
      click: () => {
        options.reload();
      },
    },
  ]);

  const template: MenuItemConstructorOptions[] = [];
  for (let i = 0; i < sections.length; i += 1) {
    if (i > 0) {
      template.push({ type: 'separator' });
    }
    template.push(...sections[i]);
  }
  return template;
}

export interface WebViewRegistryDeps {
  readonly mainWindow: BaseWindow;
  readonly createView: () => WebContentsView;
  readonly openExternal: (url: string) => Promise<void>;
  readonly copyText: (text: string) => void;
  readonly showContextMenu: (
    template: MenuItemConstructorOptions[],
    mainWindow: BaseWindow
  ) => void;
  readonly onStateChange: (state: DesktopWebViewState) => void;
  readonly onFoundInPage: (result: DesktopWebViewFindResult) => void;
  readonly onContextMenuAction: (
    action: DesktopWebViewContextMenuAction
  ) => void;
  readonly onShortcutAction: (action: DesktopWebViewShortcutAction) => void;
  readonly onTabDestroyed?: (tabKey: string) => void;
  readonly zOrderController?: WcvZOrderController;
  readonly guestDialogController?: GuestDialogController;
  readonly deviceChooserController?: DeviceChooserController;
  readonly guestFileChooserController?: GuestFileChooserController;
  readonly maxActiveViews?: number;
  readonly now?: () => number;
}

export interface OpenAgentTabOptions {
  readonly scopeId: string;
  readonly url?: string;
  readonly background?: boolean;
  readonly defaultBounds?: DesktopWebViewBounds;
}

export interface OpenedAgentTabResult {
  readonly scopeId: string;
  readonly tabId: string;
  readonly tabKey: string;
  readonly url: string;
  readonly title: string;
  readonly background: boolean;
}

interface WebViewEntry {
  readonly tabKey: string;
  readonly view: WebContentsView;
  attached: boolean;
  visible: boolean;
  bounds: DesktopWebViewBounds;
  hasRendererBounds: boolean;
  state: DesktopWebViewState;
  lastActiveAt: number;
  cleanupListeners: () => void;
}

function createInitialState(tabKey: string): DesktopWebViewState {
  return {
    tabKey,
    url: '',
    title: '',
    faviconUrl: null,
    isLoading: false,
    canGoBack: false,
    canGoForward: false,
    error: null,
  };
}

export class WebViewRegistry {
  private readonly entries = new Map<string, WebViewEntry>();
  private readonly evictedLastUrlByTabKey = new Map<string, string>();
  private readonly overlayActiveTabs = new Set<string>();
  private readonly deps: WebViewRegistryDeps;
  private readonly maxActiveViews: number;
  private readonly nowFn: () => number;
  private lastTimestamp = 0;

  constructor(deps: WebViewRegistryDeps) {
    this.deps = deps;
    const configuredMax = deps.maxActiveViews ?? MAX_ACTIVE_VIEWS;
    this.maxActiveViews =
      Number.isInteger(configuredMax) && configuredMax > 0
        ? configuredMax
        : MAX_ACTIVE_VIEWS;
    this.nowFn = deps.now ?? (() => Date.now());
  }

  getState(tabKey: string): DesktopWebViewState | null {
    const entry = this.entries.get(sanitizeTabKey(tabKey));
    return entry ? { ...entry.state } : null;
  }

  getGuestSummaryByWebContentsId(webContentsId: number): {
    readonly tabKey: string;
    readonly url: string;
    readonly visible: boolean;
  } | null {
    for (const entry of this.entries.values()) {
      if (
        !entry.view.webContents.isDestroyed() &&
        entry.view.webContents.id === webContentsId
      ) {
        return {
          tabKey: entry.tabKey,
          url: entry.view.webContents.getURL() || entry.state.url,
          visible: entry.visible,
        };
      }
    }
    return null;
  }

  isTabSuppressed(tabKey: string): boolean {
    const entry = this.entries.get(tabKey);
    if (!entry || !entry.visible) {
      return true;
    }
    return this.deps.zOrderController?.isNonElevated(tabKey) ?? false;
  }

  getAgentTargetByTabKey(tabKey: string): {
    readonly view: WebContentsView;
    readonly visible: boolean;
    readonly url: string;
  } | null {
    const normalized = sanitizeTabKey(tabKey);
    const entry = this.entries.get(normalized);
    if (!entry || entry.view.webContents.isDestroyed()) {
      return null;
    }
    return {
      view: entry.view,
      visible: entry.visible,
      url: entry.view.webContents.getURL() || entry.state.url,
    };
  }

  listTabSummaries(): ReadonlyArray<{
    readonly tabKey: string;
    readonly url: string;
    readonly title: string;
    readonly visible: boolean;
  }> {
    const items: Array<{
      readonly tabKey: string;
      readonly url: string;
      readonly title: string;
      readonly visible: boolean;
    }> = [];
    for (const entry of this.entries.values()) {
      if (entry.view.webContents.isDestroyed()) {
        continue;
      }
      items.push({
        tabKey: entry.tabKey,
        url: entry.view.webContents.getURL() || entry.state.url,
        title: entry.view.webContents.getTitle() || entry.state.title,
        visible: entry.visible,
      });
    }
    return items;
  }

  setOverlayActive(options: {
    readonly tabKey: string;
    readonly overlayActive: boolean;
  }): void {
    const tabKey = sanitizeTabKey(options.tabKey);
    if (options.overlayActive) {
      this.overlayActiveTabs.add(tabKey);
    } else {
      this.overlayActiveTabs.delete(tabKey);
    }

    const entry = this.entries.get(tabKey);
    if (this.deps.zOrderController) {
      const zOrder = this.deps.zOrderController.setOverlayActive(
        tabKey,
        options.overlayActive
      );
      if (entry && !entry.view.webContents.isDestroyed()) {
        this.syncZOrderState(entry, zOrder);
      }
      return;
    }

    if (!entry || entry.view.webContents.isDestroyed()) {
      return;
    }
    // Fallback when running without Z-order stack (for legacy mocks).
    entry.view.setVisible(this.shouldExposeNativeView(entry));
  }

  handleZOrderChange(tabKey: string, zOrder: DesktopWebViewZOrder): void {
    const entry = this.entries.get(tabKey);
    if (!entry || entry.view.webContents.isDestroyed()) {
      return;
    }
    if (entry.state.zOrder === zOrder) {
      return;
    }
    this.updateEntryState(entry, { zOrder });
  }

  async openAgentTab(
    options: OpenAgentTabOptions
  ): Promise<OpenedAgentTabResult> {
    const scopeId = options.scopeId.trim();
    if (!scopeId) {
      throw new Error('WebView scopeId must be a non-empty string.');
    }

    const trimmedUrl = options.url?.trim() ?? '';
    const safeUrl = trimmedUrl.length > 0 ? resolveWebViewUrl(trimmedUrl) : null;
    const background = options.background !== false;

    const tabId = `tab-web-agent-${crypto.randomUUID().slice(0, 8)}`;
    const tabKey = `${scopeId}:${tabId}`;
    const sameScopeVisibleBounds = this.findVisibleSameScopeBounds(scopeId);
    const shouldShowImmediately = !background && sameScopeVisibleBounds !== null;
    const hasRendererBounds = sameScopeVisibleBounds !== null;
    const bounds =
      sameScopeVisibleBounds ??
      this.resolveOffscreenAgentTabBounds(options.defaultBounds);

    if (shouldShowImmediately) {
      this.hideOtherEntries(tabKey);
    }
    if (this.entries.size >= this.maxActiveViews) {
      this.evictLeastRecentlyUsedEntry();
    }

    this.evictedLastUrlByTabKey.delete(tabKey);
    const entry = this.createEntry(tabKey, bounds, hasRendererBounds);
    entry.view.setBounds(bounds);
    entry.visible = shouldShowImmediately;
    entry.lastActiveAt = this.nextTimestamp();
    this.syncGuestZOrder(entry);
    entry.view.setVisible(this.shouldExposeNativeView(entry));

    if (safeUrl) {
      await this.loadUrlIntoEntry(entry, safeUrl);
    }

    const liveUrl = !entry.view.webContents.isDestroyed()
      ? entry.view.webContents.getURL() || entry.state.url
      : entry.state.url;
    const liveTitle = !entry.view.webContents.isDestroyed()
      ? entry.view.webContents.getTitle() || entry.state.title
      : entry.state.title;

    return {
      scopeId,
      tabId,
      tabKey,
      url: liveUrl || safeUrl || '',
      title: liveTitle || '',
      background,
    };
  }

  async show(options: {
    readonly tabKey: string;
    readonly url: string;
    readonly bounds: DesktopWebViewBounds;
  }): Promise<DesktopWebViewState> {
    const tabKey = sanitizeTabKey(options.tabKey);
    const sanitizedBounds = sanitizeWebViewBounds(options.bounds);
    const hasRendererBounds =
      sanitizedBounds.width > 0 && sanitizedBounds.height > 0;
    const trimmedUrl = options.url.trim();
    const validatedUrl =
      trimmedUrl.length > 0 ? resolveWebViewUrl(trimmedUrl) : null;

    let existing = this.entries.get(tabKey);
    if (existing && existing.view.webContents.isDestroyed()) {
      this.teardownEntry(tabKey, true);
      existing = undefined;
    }

    if (existing) {
      this.hideOtherEntries(tabKey);
      this.ensureAttached(existing);
      existing.bounds = sanitizedBounds;
      existing.hasRendererBounds = hasRendererBounds;
      existing.view.setBounds(sanitizedBounds);
      existing.visible = true;
      existing.lastActiveAt = this.nextTimestamp();
      this.syncGuestZOrder(existing);
      existing.view.setVisible(this.shouldExposeNativeView(existing));
      this.broadcastState(existing);
      return { ...existing.state };
    }

    const evictedUrl = this.evictedLastUrlByTabKey.get(tabKey);
    const targetUrl = evictedUrl ?? validatedUrl;
    if (!targetUrl) {
      resolveWebViewUrl(options.url);
      throw new Error(
        `Unsupported WebView URL: only http:// and https:// URLs are allowed.`
      );
    }

    this.hideOtherEntries(tabKey);
    if (this.entries.size >= this.maxActiveViews) {
      this.evictLeastRecentlyUsedEntry();
    }

    this.evictedLastUrlByTabKey.delete(tabKey);
    const entry = this.createEntry(tabKey, sanitizedBounds, hasRendererBounds);
    entry.view.setBounds(sanitizedBounds);
    entry.visible = true;
    entry.lastActiveAt = this.nextTimestamp();
    this.syncGuestZOrder(entry);
    entry.view.setVisible(this.shouldExposeNativeView(entry));

    await this.loadUrlIntoEntry(entry, targetUrl);
    return { ...entry.state };
  }

  setBounds(options: {
    readonly tabKey: string;
    readonly bounds: DesktopWebViewBounds;
  }): void {
    const tabKey = sanitizeTabKey(options.tabKey);
    const sanitized = sanitizeWebViewBounds(options.bounds);
    const entry = this.entries.get(tabKey);
    if (!entry || entry.view.webContents.isDestroyed()) {
      return;
    }
    entry.bounds = sanitized;
    entry.hasRendererBounds = sanitized.width > 0 && sanitized.height > 0;
    entry.view.setBounds(sanitized);
  }

  setVisible(options: {
    readonly tabKey: string;
    readonly visible: boolean;
  }): void {
    const tabKey = sanitizeTabKey(options.tabKey);
    const entry = this.entries.get(tabKey);
    if (!entry || entry.view.webContents.isDestroyed()) {
      return;
    }
    if (options.visible) {
      this.hideOtherEntries(tabKey);
      this.ensureAttached(entry);
      entry.view.setBounds(entry.bounds);
      entry.visible = true;
      entry.lastActiveAt = this.nextTimestamp();
      this.syncGuestZOrder(entry);
      entry.view.setVisible(this.shouldExposeNativeView(entry));
      return;
    }
    entry.view.setVisible(false);
    entry.visible = false;
    this.syncGuestZOrder(entry);
  }

  hideAll(): void {
    for (const entry of this.entries.values()) {
      if (entry.visible) {
        if (!entry.view.webContents.isDestroyed()) {
          entry.view.setVisible(false);
        }
        entry.visible = false;
        this.syncGuestZOrder(entry);
      }
    }
  }

  async navigate(options: {
    readonly tabKey: string;
    readonly url: string;
  }): Promise<DesktopWebViewState> {
    const tabKey = sanitizeTabKey(options.tabKey);
    const safeUrl = resolveWebViewUrl(options.url);

    let entry = this.entries.get(tabKey);
    if (entry && entry.view.webContents.isDestroyed()) {
      this.teardownEntry(tabKey, false);
      entry = undefined;
    }

    if (!entry) {
      this.hideOtherEntries(tabKey);
      if (this.entries.size >= this.maxActiveViews) {
        this.evictLeastRecentlyUsedEntry();
      }
      this.evictedLastUrlByTabKey.delete(tabKey);
      entry = this.createEntry(tabKey, { x: 0, y: 0, width: 0, height: 0 }, false);
      entry.visible = true;
      this.syncGuestZOrder(entry);
      entry.view.setVisible(this.shouldExposeNativeView(entry));
    }

    entry.lastActiveAt = this.nextTimestamp();
    await this.loadUrlIntoEntry(entry, safeUrl);
    return { ...entry.state };
  }

  goBack(tabKey: string): void {
    const entry = this.entries.get(sanitizeTabKey(tabKey));
    if (!entry || entry.view.webContents.isDestroyed()) {
      return;
    }
    if (entry.view.webContents.navigationHistory.canGoBack()) {
      entry.view.webContents.navigationHistory.goBack();
    }
  }

  goForward(tabKey: string): void {
    const entry = this.entries.get(sanitizeTabKey(tabKey));
    if (!entry || entry.view.webContents.isDestroyed()) {
      return;
    }
    if (entry.view.webContents.navigationHistory.canGoForward()) {
      entry.view.webContents.navigationHistory.goForward();
    }
  }

  reload(tabKey: string): void {
    const entry = this.entries.get(sanitizeTabKey(tabKey));
    if (!entry || entry.view.webContents.isDestroyed()) {
      return;
    }
    entry.view.webContents.reload();
  }

  destroy(tabKey: string): void {
    const normalizedKey = sanitizeTabKey(tabKey);
    this.evictedLastUrlByTabKey.delete(normalizedKey);
    this.overlayActiveTabs.delete(normalizedKey);
    this.teardownEntry(normalizedKey, false);
  }

  destroyScope(scopeId: string): void {
    const trimmedScope = scopeId.trim();
    if (!trimmedScope) {
      return;
    }
    const prefix = `${trimmedScope}:`;
    for (const tabKey of [...this.entries.keys()]) {
      if (tabKey.startsWith(prefix)) {
        this.teardownEntry(tabKey, false);
      }
    }
    for (const tabKey of [...this.evictedLastUrlByTabKey.keys()]) {
      if (tabKey.startsWith(prefix)) {
        this.evictedLastUrlByTabKey.delete(tabKey);
      }
    }
    for (const tabKey of [...this.overlayActiveTabs]) {
      if (tabKey.startsWith(prefix)) {
        this.overlayActiveTabs.delete(tabKey);
      }
    }
  }

  destroyAll(): void {
    for (const tabKey of [...this.entries.keys()]) {
      this.teardownEntry(tabKey, false);
    }
    this.evictedLastUrlByTabKey.clear();
    this.overlayActiveTabs.clear();
  }

  findInPage(options: {
    readonly tabKey: string;
    readonly text: string;
    readonly forward?: boolean;
    readonly findNext?: boolean;
  }): number {
    const tabKey = sanitizeTabKey(options.tabKey);
    const entry = this.entries.get(tabKey);
    if (!entry || entry.view.webContents.isDestroyed()) {
      return 0;
    }
    if (!options.text.trim()) {
      entry.view.webContents.stopFindInPage('clearSelection');
      return 0;
    }
    return entry.view.webContents.findInPage(options.text, {
      forward: options.forward ?? true,
      findNext: options.findNext ?? false,
    });
  }

  stopFindInPage(tabKey: string): void {
    const entry = this.entries.get(sanitizeTabKey(tabKey));
    if (!entry || entry.view.webContents.isDestroyed()) {
      return;
    }
    entry.view.webContents.stopFindInPage('clearSelection');
  }

  async capturePage(tabKey: string): Promise<DesktopWebViewCaptureResult> {
    const entry = this.entries.get(sanitizeTabKey(tabKey));
    if (!entry || entry.view.webContents.isDestroyed()) {
      throw new Error('当前网页尚未打开，无法截图');
    }
    const image = await entry.view.webContents.capturePage();
    const { width, height } = image.getSize();
    if (width <= 0 || height <= 0) {
      throw new Error('当前网页尚未渲染完成，无法截图');
    }
    const pngBuffer = image.toPNG();
    return {
      pngBytes: new Uint8Array(pngBuffer),
      width,
      height,
    };
  }

  private findVisibleSameScopeBounds(
    scopeId: string
  ): DesktopWebViewBounds | null {
    const prefix = `${scopeId}:`;
    for (const entry of this.entries.values()) {
      if (
        entry.tabKey.startsWith(prefix) &&
        entry.visible &&
        entry.hasRendererBounds &&
        entry.bounds.width > 0 &&
        entry.bounds.height > 0
      ) {
        return { ...entry.bounds };
      }
    }
    return null;
  }

  private resolveOffscreenAgentTabBounds(
    requested?: DesktopWebViewBounds
  ): DesktopWebViewBounds {
    if (requested) {
      const sanitized = sanitizeWebViewBounds(requested);
      if (sanitized.width > 0 && sanitized.height > 0) {
        return sanitized;
      }
    }
    return { ...DEFAULT_AGENT_TAB_BOUNDS };
  }

  private shouldExposeNativeView(entry: WebViewEntry): boolean {
    if (!entry.visible) {
      return false;
    }
    if (this.deps.zOrderController) {
      return true;
    }
    return !this.overlayActiveTabs.has(entry.tabKey);
  }

  private nextTimestamp(): number {
    const next = Math.max(this.lastTimestamp + 1, this.nowFn());
    this.lastTimestamp = next;
    return next;
  }

  private hideOtherEntries(activeTabKey: string): void {
    for (const [key, entry] of this.entries) {
      if (key === activeTabKey || !entry.visible) {
        continue;
      }
      if (!entry.view.webContents.isDestroyed()) {
        entry.view.setVisible(false);
      }
      entry.visible = false;
      this.syncGuestZOrder(entry);
    }
  }

  private syncGuestZOrder(entry: WebViewEntry): void {
    if (!this.deps.zOrderController) {
      return;
    }
    if (this.overlayActiveTabs.has(entry.tabKey)) {
      this.deps.zOrderController.setOverlayActive(entry.tabKey, true);
    }
    const zOrder = this.deps.zOrderController.registerOrSyncGuest({
      tabKey: entry.tabKey,
      view: entry.view,
      visible: entry.visible,
      attached: entry.attached,
    });
    this.syncZOrderState(entry, zOrder);
  }

  private syncZOrderState(
    entry: WebViewEntry,
    zOrder: 0 | 1
  ): void {
    if (entry.state.zOrder === zOrder) {
      return;
    }
    entry.state = {
      ...entry.state,
      zOrder,
    };
  }

  private evictLeastRecentlyUsedEntry(): void {
    let candidate: WebViewEntry | null = null;
    for (const entry of this.entries.values()) {
      if (!entry.visible) {
        if (!candidate || entry.lastActiveAt < candidate.lastActiveAt) {
          candidate = entry;
        }
      }
    }
    if (!candidate) {
      for (const entry of this.entries.values()) {
        if (!candidate || entry.lastActiveAt < candidate.lastActiveAt) {
          candidate = entry;
        }
      }
    }
    if (candidate) {
      this.teardownEntry(candidate.tabKey, true);
    }
  }

  private createEntry(
    tabKey: string,
    bounds: DesktopWebViewBounds,
    hasRendererBounds: boolean
  ): WebViewEntry {
    const view = this.deps.createView();
    const entry: WebViewEntry = {
      tabKey,
      view,
      attached: false,
      visible: false,
      bounds,
      hasRendererBounds,
      state: createInitialState(tabKey),
      lastActiveAt: this.nextTimestamp(),
      cleanupListeners: () => undefined,
    };
    this.entries.set(tabKey, entry);
    this.ensureAttached(entry);
    view.setBounds(bounds);
    entry.cleanupListeners = this.attachWebContentsListeners(entry);
    return entry;
  }

  private ensureAttached(entry: WebViewEntry): void {
    if (!entry.attached && !this.deps.mainWindow.isDestroyed()) {
      this.deps.mainWindow.contentView.addChildView(entry.view);
      entry.attached = true;
    }
  }

  private teardownEntry(tabKey: string, preserveLastUrl: boolean): void {
    const entry = this.entries.get(tabKey);
    if (!entry) {
      return;
    }
    this.entries.delete(tabKey);

    if (preserveLastUrl) {
      const liveUrl = !entry.view.webContents.isDestroyed()
        ? entry.view.webContents.getURL()
        : '';
      const candidateUrl = (liveUrl || entry.state.url).trim();
      if (candidateUrl && isSafeExternalHttpUrl(candidateUrl)) {
        this.evictedLastUrlByTabKey.set(
          tabKey,
          new URL(candidateUrl).toString()
        );
      }
    }

    entry.cleanupListeners();
    this.deps.zOrderController?.unregisterGuest(tabKey);
    this.deps.onTabDestroyed?.(tabKey);

    if (entry.attached && !this.deps.mainWindow.isDestroyed()) {
      try {
        this.deps.mainWindow.contentView.removeChildView(entry.view);
      } catch {
        // Ignore teardown races when window is already closing.
      }
    }
    entry.attached = false;
    entry.visible = false;

    if (!entry.view.webContents.isDestroyed()) {
      entry.view.webContents.close();
    }
  }

  private attachWebContentsListeners(entry: WebViewEntry): () => void {
    const { tabKey, view } = entry;
    const wc = view.webContents;
    const isActiveEntry = (): boolean => this.entries.get(tabKey) === entry;

    wc.setWindowOpenHandler(({ url }) => {
      if (isActiveEntry() && isSafeExternalHttpUrl(url)) {
        const safeTarget = new URL(url.trim()).toString();
        this.deps.onContextMenuAction({
          type: 'open-in-new-tab',
          tabKey,
          url: safeTarget,
        });
      }
      return { action: 'deny' };
    });

    const onDidStartLoading = (): void => {
      if (!isActiveEntry()) {
        return;
      }
      this.updateEntryState(entry, {
        isLoading: true,
        error: null,
      });
    };

    const onDidStopLoading = (): void => {
      if (!isActiveEntry()) {
        return;
      }
      this.syncEntryFromWebContents(entry, { isLoading: false });
    };

    const onDidNavigate = (
      _event: ElectronEvent,
      navigatedUrl: string
    ): void => {
      if (!isActiveEntry()) {
        return;
      }
      this.syncEntryFromWebContents(entry, {
        url: navigatedUrl,
        error: null,
      });
    };

    const onDidNavigateInPage = (
      _event: ElectronEvent,
      navigatedUrl: string
    ): void => {
      if (!isActiveEntry()) {
        return;
      }
      this.syncEntryFromWebContents(entry, {
        url: navigatedUrl,
        error: null,
      });
    };

    const onPageTitleUpdated = (_event: ElectronEvent, title: string): void => {
      if (!isActiveEntry()) {
        return;
      }
      this.updateEntryState(entry, { title });
    };

    const onPageFaviconUpdated = (
      _event: ElectronEvent,
      favicons: string[]
    ): void => {
      if (!isActiveEntry()) {
        return;
      }
      const faviconUrl = resolveSafeFaviconUrl(favicons);
      if (faviconUrl) {
        this.updateEntryState(entry, { faviconUrl });
      }
    };

    const onDidFailLoad = (
      _event: ElectronEvent,
      errorCode: number,
      errorDescription: string,
      _validatedURL: string,
      isMainFrame: boolean
    ): void => {
      if (!isActiveEntry() || !isMainFrame || errorCode === ERR_ABORTED) {
        return;
      }
      this.syncEntryFromWebContents(entry, {
        isLoading: false,
        error: `${errorDescription} (${errorCode})`,
      });
    };

    const onFoundInPage = (
      _event: ElectronEvent,
      result: FoundInPageResult
    ): void => {
      if (!isActiveEntry()) {
        return;
      }
      this.deps.onFoundInPage({
        tabKey,
        requestId: result.requestId,
        activeMatchOrdinal: result.activeMatchOrdinal,
        matches: result.matches,
        finalUpdate: result.finalUpdate,
      });
    };

    const onContextMenu = (
      _event: ElectronEvent,
      params: ContextMenuParams
    ): void => {
      if (!isActiveEntry() || this.deps.mainWindow.isDestroyed()) {
        return;
      }
      const template = buildWebViewContextMenuTemplate({
        tabKey,
        pageUrl: entry.state.url,
        canGoBack: entry.state.canGoBack,
        canGoForward: entry.state.canGoForward,
        params: {
          linkURL: params.linkURL,
          selectionText: params.selectionText,
          isEditable: params.isEditable,
        },
        onContextMenuAction: this.deps.onContextMenuAction,
        openExternal: this.deps.openExternal,
        copyText: this.deps.copyText,
        goBack: () => this.goBack(tabKey),
        goForward: () => this.goForward(tabKey),
        reload: () => this.reload(tabKey),
      });
      this.deps.showContextMenu(template, this.deps.mainWindow);
    };

    const onBeforeInputEvent = (event: ElectronEvent, input: Input): void => {
      if (!isActiveEntry() || input.type !== 'keyDown') {
        return;
      }
      if (
        (input.meta || input.control) &&
        !input.alt &&
        !input.shift &&
        input.key.toLowerCase() === 'f'
      ) {
        event.preventDefault();
        this.deps.onShortcutAction({ type: 'find', tabKey });
        return;
      }
      if (
        input.control &&
        !input.meta &&
        !input.alt &&
        input.key === 'Tab'
      ) {
        event.preventDefault();
        this.deps.onShortcutAction({
          type: input.shift ? 'prev-tab' : 'next-tab',
          tabKey,
        });
        return;
      }
      if (
        (input.meta || input.control) &&
        input.alt &&
        !input.shift &&
        (input.key === 'ArrowLeft' || input.key === 'ArrowRight')
      ) {
        event.preventDefault();
        this.deps.onShortcutAction({
          type: input.key === 'ArrowRight' ? 'next-tab' : 'prev-tab',
          tabKey,
        });
        return;
      }
      if (
        !input.meta &&
        !input.control &&
        !input.alt &&
        !input.shift &&
        input.key === 'Escape'
      ) {
        this.deps.onShortcutAction({ type: 'escape', tabKey });
      }
    };

    wc.on('did-start-loading', onDidStartLoading);
    wc.on('did-stop-loading', onDidStopLoading);
    wc.on('did-navigate', onDidNavigate);
    wc.on('did-navigate-in-page', onDidNavigateInPage);
    wc.on('page-title-updated', onPageTitleUpdated);
    wc.on('page-favicon-updated', onPageFaviconUpdated);
    wc.on('did-fail-load', onDidFailLoad);
    wc.on('found-in-page', onFoundInPage);
    wc.on('context-menu', onContextMenu);
    wc.on('before-input-event', onBeforeInputEvent);

    const cleanupDialog =
      this.deps.guestDialogController?.attachGuestWebContents(wc, tabKey) ??
      (() => undefined);
    const cleanupDeviceChooser =
      this.deps.deviceChooserController?.attachGuestWebContents(wc, tabKey) ??
      (() => undefined);
    const cleanupFileChooser =
      this.deps.guestFileChooserController?.attachGuestWebContents(
        wc,
        tabKey
      ) ?? (() => undefined);

    return () => {
      cleanupDialog();
      cleanupDeviceChooser();
      cleanupFileChooser();
      if (wc.isDestroyed() || typeof wc.removeListener !== 'function') {
        return;
      }
      wc.removeListener('did-start-loading', onDidStartLoading);
      wc.removeListener('did-stop-loading', onDidStopLoading);
      wc.removeListener('did-navigate', onDidNavigate);
      wc.removeListener('did-navigate-in-page', onDidNavigateInPage);
      wc.removeListener('page-title-updated', onPageTitleUpdated);
      wc.removeListener('page-favicon-updated', onPageFaviconUpdated);
      wc.removeListener('did-fail-load', onDidFailLoad);
      wc.removeListener('found-in-page', onFoundInPage);
      wc.removeListener('context-menu', onContextMenu);
      wc.removeListener('before-input-event', onBeforeInputEvent);
    };
  }

  private async loadUrlIntoEntry(
    entry: WebViewEntry,
    safeUrl: string
  ): Promise<void> {
    this.updateEntryState(entry, {
      url: safeUrl,
      isLoading: true,
      error: null,
    });
    try {
      await entry.view.webContents.loadURL(safeUrl);
    } catch (error) {
      if (this.entries.get(entry.tabKey) !== entry) {
        return;
      }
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
      this.updateEntryState(entry, {
        isLoading: false,
        error: message,
      });
    }
  }

  private syncEntryFromWebContents(
    entry: WebViewEntry,
    patch: Partial<DesktopWebViewState>
  ): void {
    const wc = entry.view.webContents;
    if (wc.isDestroyed()) {
      return;
    }
    this.updateEntryState(entry, {
      url: wc.getURL() || entry.state.url,
      title: wc.getTitle() || entry.state.title,
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
      ...patch,
    });
  }

  private updateEntryState(
    entry: WebViewEntry,
    patch: Partial<DesktopWebViewState>
  ): void {
    entry.state = {
      ...entry.state,
      ...patch,
      tabKey: entry.tabKey,
    };
    this.broadcastState(entry);
  }

  private broadcastState(entry: WebViewEntry): void {
    this.deps.onStateChange({ ...entry.state });
  }
}
