import type { DesktopWebViewZOrder } from '@chatbot/shared-util-desktop';
import type { BaseWindow, View, WebContents, WebContentsView } from 'electron';

/**
 * User-origin stylesheet injected while a visible guest `WebContentsView` is
 * demoted to `z=0` beneath `hubView`. Keeps single-select menus inside the
 * guest's own compositor surface (`appearance: base-select`) and blocks native
 * OS date/color pickers from punching through Hub overlays and menus.
 */
export const NON_ELEVATED_POPUP_SUPPRESSION_CSS = [
  'select:not([multiple]):not([size]),',
  'select:not([multiple])[size="1"] { appearance: base-select !important; }',
  'select:not([multiple]):not([size])::picker(select),',
  'select:not([multiple])[size="1"]::picker(select) { appearance: base-select !important; background-color: Canvas; color: CanvasText; }',
  'input::-webkit-calendar-picker-indicator { display: none !important; pointer-events: none !important; }',
  'input[type="color" i] { pointer-events: none !important; }',
].join('\n');

export const OPAQUE_SURFACE_COLOR = '#ffffff';
export const TRANSPARENT_SURFACE_COLOR = '#00000000';

export interface ZOrderGuestRecord {
  readonly tabKey: string;
  readonly view: WebContentsView;
  readonly visible: boolean;
  readonly attached: boolean;
}

export interface WcvZOrderControllerDeps {
  readonly parentWindow: BaseWindow;
  readonly hubView: WebContentsView;
  readonly clipView?: View;
  readonly catcherView?: WebContentsView;
  readonly onZOrderChange?: (
    tabKey: string,
    zOrder: DesktopWebViewZOrder
  ) => void;
}

interface ManagedTabRecord {
  readonly tabKey: string;
  view: WebContentsView;
  visible: boolean;
  overlayActive: boolean;
  readonly promptSources: Set<string>;
  agentControlled: boolean;
  zOrder: DesktopWebViewZOrder;
  popupSuppressionCssKey?: string;
  popupSuppressionDesired?: boolean;
  popupGeneration: number;
  cleanupNavListeners: () => void;
}

function moveChildViewToIndex(
  parentWindow: BaseWindow,
  view: View,
  targetIndex: number
): void {
  const cv = parentWindow.contentView;
  if (!cv || typeof cv.addChildView !== 'function') {
    return;
  }
  const children = Array.isArray(cv.children) ? cv.children : [];
  const currentIdx = children.indexOf(view);
  if (currentIdx === targetIndex) {
    return;
  }
  if (currentIdx >= 0 && typeof cv.removeChildView === 'function') {
    try {
      cv.removeChildView(view);
    } catch {
      // Ignore teardown races on closing windows.
    }
  }
  const updatedLength = Array.isArray(cv.children) ? cv.children.length : 0;
  const clampedIdx = Math.max(0, Math.min(targetIndex, updatedLength));
  try {
    cv.addChildView(view, clampedIdx);
  } catch {
    // Fallback for mocks expecting a single argument.
    cv.addChildView(view);
  }
}

export class WcvZOrderController {
  private readonly deps: WcvZOrderControllerDeps;
  private readonly tabs = new Map<string, ManagedTabRecord>();
  private readonly pendingOverlayActive = new Set<string>();
  private readonly pendingAgentControlled = new Set<string>();
  private hubTransparent = false;
  private disposed = false;

  constructor(deps: WcvZOrderControllerDeps) {
    this.deps = deps;
  }

  getZOrder(tabKey: string): DesktopWebViewZOrder {
    const rec = this.tabs.get(tabKey);
    if (rec) {
      return rec.zOrder;
    }
    if (
      this.pendingOverlayActive.has(tabKey) ||
      this.pendingAgentControlled.has(tabKey)
    ) {
      return 0;
    }
    return 1;
  }

  isNonElevated(tabKey: string): boolean {
    return this.getZOrder(tabKey) === 0;
  }

  registerOrSyncGuest(guest: ZOrderGuestRecord): DesktopWebViewZOrder {
    if (this.disposed) {
      return 1;
    }
    let rec = this.tabs.get(guest.tabKey);
    if (!rec || rec.view !== guest.view) {
      rec?.cleanupNavListeners();
      const preservedPromptSources = new Set(rec?.promptSources);
      const initialOverlayActive =
        rec?.overlayActive ?? this.pendingOverlayActive.has(guest.tabKey);
      this.pendingOverlayActive.delete(guest.tabKey);
      const initialAgentControlled =
        rec?.agentControlled ?? this.pendingAgentControlled.has(guest.tabKey);
      this.pendingAgentControlled.delete(guest.tabKey);
      rec = {
        tabKey: guest.tabKey,
        view: guest.view,
        visible: guest.visible,
        overlayActive: initialOverlayActive,
        promptSources: preservedPromptSources,
        agentControlled: initialAgentControlled,
        zOrder:
          guest.visible &&
          !(
            initialOverlayActive ||
            preservedPromptSources.size > 0 ||
            initialAgentControlled
          )
            ? 1
            : 0,
        popupGeneration: 0,
        cleanupNavListeners: () => undefined,
      };
      this.tabs.set(guest.tabKey, rec);
      rec.cleanupNavListeners = this.attachGuestNavigationHooks(rec);
    } else {
      rec.visible = guest.visible;
    }

    this.reconcileWindow();
    return rec.zOrder;
  }

  setOverlayActive(tabKey: string, overlayActive: boolean): DesktopWebViewZOrder {
    const rec = this.tabs.get(tabKey);
    if (!rec) {
      if (overlayActive) {
        this.pendingOverlayActive.add(tabKey);
        return 0;
      }
      this.pendingOverlayActive.delete(tabKey);
      return 1;
    }
    if (rec.overlayActive !== overlayActive) {
      rec.overlayActive = overlayActive;
      this.reconcileWindow();
    }
    return rec.zOrder;
  }

  setPromptOpen(
    tabKey: string,
    source: string,
    open: boolean
  ): DesktopWebViewZOrder {
    const rec = this.tabs.get(tabKey);
    if (!rec) {
      return 1;
    }
    const hadSource = rec.promptSources.has(source);
    if (open && !hadSource) {
      rec.promptSources.add(source);
      this.reconcileWindow();
    } else if (!open && hadSource) {
      rec.promptSources.delete(source);
      this.reconcileWindow();
    }
    return rec.zOrder;
  }

  setAgentControlled(
    tabKey: string,
    agentControlled: boolean
  ): DesktopWebViewZOrder {
    const rec = this.tabs.get(tabKey);
    if (!rec) {
      if (agentControlled) {
        this.pendingAgentControlled.add(tabKey);
        return 0;
      }
      this.pendingAgentControlled.delete(tabKey);
      return 1;
    }
    if (rec.agentControlled !== agentControlled) {
      rec.agentControlled = agentControlled;
      this.reconcileWindow();
    }
    return rec.zOrder;
  }

  unregisterGuest(tabKey: string): void {
    this.pendingOverlayActive.delete(tabKey);
    this.pendingAgentControlled.delete(tabKey);
    const rec = this.tabs.get(tabKey);
    if (!rec) {
      return;
    }
    rec.cleanupNavListeners();
    this.tabs.delete(tabKey);
    this.reconcileWindow();
  }

  reconcileWindow(): void {
    if (this.disposed || this.deps.parentWindow.isDestroyed()) {
      return;
    }

    let anyVisible = false;
    const demotedViews: WebContentsView[] = [];
    const elevatedViews: WebContentsView[] = [];

    for (const rec of this.tabs.values()) {
      if (rec.view.webContents?.isDestroyed?.()) {
        continue;
      }
      const blocked =
        !rec.visible ||
        rec.overlayActive ||
        rec.promptSources.size > 0 ||
        rec.agentControlled;
      const desired: DesktopWebViewZOrder = blocked ? 0 : 1;
      const changed = rec.zOrder !== desired;
      rec.zOrder = desired;

      if (rec.visible) {
        anyVisible = true;
        if (desired === 0) {
          demotedViews.push(rec.view);
        } else {
          elevatedViews.push(rec.view);
        }
      }

      void this.syncPopupSuppression(rec, desired === 0);

      if (changed) {
        this.deps.onZOrderChange?.(rec.tabKey, desired);
      }
    }

    this.syncHubSurfaceTransparency(anyVisible);

    let nextIdx = 0;
    if (this.deps.clipView) {
      moveChildViewToIndex(this.deps.parentWindow, this.deps.clipView, nextIdx);
      nextIdx += 1;
    }

    for (const view of demotedViews) {
      moveChildViewToIndex(this.deps.parentWindow, view, nextIdx);
      nextIdx += 1;
    }

    moveChildViewToIndex(this.deps.parentWindow, this.deps.hubView, nextIdx);
    nextIdx += 1;

    for (const view of elevatedViews) {
      moveChildViewToIndex(this.deps.parentWindow, view, nextIdx);
      nextIdx += 1;
    }

    if (this.deps.catcherView) {
      moveChildViewToIndex(
        this.deps.parentWindow,
        this.deps.catcherView,
        nextIdx
      );
    }
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    for (const rec of this.tabs.values()) {
      rec.cleanupNavListeners();
    }
    this.tabs.clear();
    this.pendingOverlayActive.clear();
    this.pendingAgentControlled.clear();
    this.syncHubSurfaceTransparency(false);
  }

  private syncHubSurfaceTransparency(transparent: boolean): void {
    if (this.hubTransparent === transparent) {
      return;
    }
    this.hubTransparent = transparent;
    const hubWc = this.deps.hubView.webContents;
    if (hubWc?.isDestroyed?.()) {
      return;
    }
    this.deps.hubView.setBackgroundColor?.(
      transparent ? TRANSPARENT_SURFACE_COLOR : OPAQUE_SURFACE_COLOR
    );
  }

  private attachGuestNavigationHooks(rec: ManagedTabRecord): () => void {
    const wc: WebContents | undefined = rec.view.webContents;
    if (!wc || typeof wc.on !== 'function') {
      return () => undefined;
    }
    const onNav = (): void => {
      // Main-frame navigation clears document-scoped CSS in Chromium.
      rec.popupSuppressionCssKey = undefined;
      rec.popupSuppressionDesired = undefined;
      void this.syncPopupSuppression(rec, rec.zOrder === 0);
    };
    wc.on('did-navigate', onNav);
    wc.on('did-finish-load', onNav);
    return () => {
      if (wc.isDestroyed?.() || typeof wc.removeListener !== 'function') {
        return;
      }
      wc.removeListener('did-navigate', onNav);
      wc.removeListener('did-finish-load', onNav);
    };
  }

  private async syncPopupSuppression(
    rec: ManagedTabRecord,
    shouldSuppress: boolean
  ): Promise<void> {
    const wc = rec.view.webContents;
    if (!wc || wc.isDestroyed?.()) {
      return;
    }
    if (rec.popupSuppressionDesired === shouldSuppress) {
      return;
    }
    rec.popupSuppressionDesired = shouldSuppress;
    const gen = ++rec.popupGeneration;

    if (shouldSuppress) {
      if (
        !rec.popupSuppressionCssKey &&
        typeof wc.insertCSS === 'function'
      ) {
        try {
          const cssKey = await wc.insertCSS(NON_ELEVATED_POPUP_SUPPRESSION_CSS, {
            cssOrigin: 'user',
          });
          if (
            this.disposed ||
            rec.popupGeneration !== gen ||
            rec.popupSuppressionDesired !== true ||
            wc.isDestroyed?.()
          ) {
            if (cssKey && typeof wc.removeInsertedCSS === 'function') {
              await wc.removeInsertedCSS(cssKey).catch(() => undefined);
            }
            return;
          }
          rec.popupSuppressionCssKey = cssKey;
        } catch {
          // Guest page may be unloading or blank; retry on next nav/reconcile.
        }
      }
      return;
    }

    const existingKey = rec.popupSuppressionCssKey;
    rec.popupSuppressionCssKey = undefined;
    if (existingKey && typeof wc.removeInsertedCSS === 'function') {
      await wc.removeInsertedCSS(existingKey).catch(() => undefined);
    }
  }
}
