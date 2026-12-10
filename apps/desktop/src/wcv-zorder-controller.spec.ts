import type { BaseWindow, View, WebContentsView } from 'electron';
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
  NON_ELEVATED_POPUP_SUPPRESSION_CSS,
  OPAQUE_SURFACE_COLOR,
  TRANSPARENT_SURFACE_COLOR,
  WcvZOrderController,
} from './wcv-zorder-controller';

interface MockGuestViewHarness {
  readonly view: WebContentsView;
  readonly wcEmitter: EventEmitter;
  readonly insertCSS: ReturnType<typeof vi.fn>;
  readonly removeInsertedCSS: ReturnType<typeof vi.fn>;
}

function createMockParentWindow() {
  const children: View[] = [];
  const win = {
    isDestroyed: vi.fn(() => false),
    contentView: {
      children,
      addChildView: vi.fn((view: View, index?: number) => {
        if (typeof index === 'number') {
          children.splice(Math.max(0, Math.min(index, children.length)), 0, view);
        } else {
          children.push(view);
        }
      }),
      removeChildView: vi.fn((view: View) => {
        const idx = children.indexOf(view);
        if (idx >= 0) {
          children.splice(idx, 1);
        }
      }),
    },
  };
  return {
    win: win as unknown as BaseWindow,
    children,
  };
}

function createMockHubView() {
  const setBackgroundColor = vi.fn();
  const hubView = {
    setBackgroundColor,
    webContents: {
      isDestroyed: vi.fn(() => false),
    },
  };
  return {
    hubView: hubView as unknown as WebContentsView,
    setBackgroundColor,
  };
}

function createMockGuestView(): MockGuestViewHarness {
  const wcEmitter = new EventEmitter();
  const insertCSS = vi.fn().mockResolvedValue('css-key-1');
  const removeInsertedCSS = vi.fn().mockResolvedValue(undefined);
  const view = {
    setVisible: vi.fn(),
    webContents: Object.assign(wcEmitter, {
      isDestroyed: vi.fn(() => false),
      insertCSS,
      removeInsertedCSS,
    }),
  };
  return {
    view: view as unknown as WebContentsView,
    wcEmitter,
    insertCSS,
    removeInsertedCSS,
  };
}

describe('WcvZOrderController', () => {
  it('places visible elevated guest above hubView and toggles hub surface transparency', () => {
    const { win, children } = createMockParentWindow();
    const { hubView, setBackgroundColor } = createMockHubView();
    const clipView = {} as unknown as View;
    const catcherView = {} as unknown as WebContentsView;
    const onZOrderChange = vi.fn();

    const controller = new WcvZOrderController({
      parentWindow: win,
      hubView,
      clipView,
      catcherView,
      onZOrderChange,
    });

    const guest = createMockGuestView();
    const zOrder = controller.registerOrSyncGuest({
      tabKey: 'g1:t1',
      view: guest.view,
      visible: true,
      attached: true,
    });

    expect(zOrder).toBe(1);
    expect(children).toEqual([clipView, hubView, guest.view, catcherView]);
    expect(setBackgroundColor).toHaveBeenLastCalledWith(
      TRANSPARENT_SURFACE_COLOR
    );
    expect(guest.insertCSS).not.toHaveBeenCalled();

    controller.unregisterGuest('g1:t1');
    expect(setBackgroundColor).toHaveBeenLastCalledWith(OPAQUE_SURFACE_COLOR);
  });

  it('demotes guest beneath hubView without hiding view and injects popup suppression CSS during overlay', async () => {
    const { win, children } = createMockParentWindow();
    const { hubView } = createMockHubView();
    const clipView = {} as unknown as View;
    const catcherView = {} as unknown as WebContentsView;
    const onZOrderChange = vi.fn();

    const controller = new WcvZOrderController({
      parentWindow: win,
      hubView,
      clipView,
      catcherView,
      onZOrderChange,
    });

    const guest = createMockGuestView();
    controller.registerOrSyncGuest({
      tabKey: 'g1:t1',
      view: guest.view,
      visible: true,
      attached: true,
    });

    const demotedZ = controller.setOverlayActive('g1:t1', true);
    expect(demotedZ).toBe(0);
    expect(children).toEqual([clipView, guest.view, hubView, catcherView]);
    expect(guest.view.setVisible).not.toHaveBeenCalledWith(false);
    expect(onZOrderChange).toHaveBeenLastCalledWith('g1:t1', 0);

    await Promise.resolve();
    expect(guest.insertCSS).toHaveBeenCalledWith(
      NON_ELEVATED_POPUP_SUPPRESSION_CSS,
      { cssOrigin: 'user' }
    );

    // Re-injects CSS when navigation occurs while demoted
    guest.insertCSS.mockClear();
    guest.wcEmitter.emit('did-navigate');
    await Promise.resolve();
    expect(guest.insertCSS).toHaveBeenCalledTimes(1);

    // Elevates back above hubView and removes CSS when overlay closes
    const elevatedZ = controller.setOverlayActive('g1:t1', false);
    expect(elevatedZ).toBe(1);
    expect(children).toEqual([clipView, hubView, guest.view, catcherView]);
    await Promise.resolve();
    expect(guest.removeInsertedCSS).toHaveBeenCalledWith('css-key-1');
  });

  it('blocks elevation while native prompt or chooser is open without clobbering distinct sources', () => {
    const { win, children } = createMockParentWindow();
    const { hubView } = createMockHubView();
    const clipView = {} as unknown as View;
    const controller = new WcvZOrderController({
      parentWindow: win,
      hubView,
      clipView,
    });

    const guest = createMockGuestView();
    controller.registerOrSyncGuest({
      tabKey: 'g1:t2',
      view: guest.view,
      visible: true,
      attached: true,
    });

    expect(controller.setPromptOpen('g1:t2', 'dialog', true)).toBe(0);
    expect(children).toEqual([clipView, guest.view, hubView]);

    expect(controller.setPromptOpen('g1:t2', 'device', true)).toBe(0);
    // Closing dialog must NOT elevate while device chooser is still open
    expect(controller.setPromptOpen('g1:t2', 'dialog', false)).toBe(0);
    expect(children).toEqual([clipView, guest.view, hubView]);

    // Closing device chooser elevates back to z=1
    expect(controller.setPromptOpen('g1:t2', 'device', false)).toBe(1);
    expect(children).toEqual([clipView, hubView, guest.view]);

    expect(controller.setAgentControlled('g1:t2', true)).toBe(0);
    expect(children).toEqual([clipView, guest.view, hubView]);

    expect(controller.setAgentControlled('g1:t2', false)).toBe(1);
    expect(children).toEqual([clipView, hubView, guest.view]);
  });

  it('preserves setOverlayActive(true) and setAgentControlled(true) called before guest registration', async () => {
    const { win, children } = createMockParentWindow();
    const { hubView } = createMockHubView();
    const clipView = {} as unknown as View;
    const controller = new WcvZOrderController({
      parentWindow: win,
      hubView,
      clipView,
    });

    // Overlay arrives before the tab's WebContentsView is registered
    expect(controller.setOverlayActive('g1:early-overlay', true)).toBe(0);
    expect(controller.getZOrder('g1:early-overlay')).toBe(0);

    const guest1 = createMockGuestView();
    const initialZ = controller.registerOrSyncGuest({
      tabKey: 'g1:early-overlay',
      view: guest1.view,
      visible: true,
      attached: true,
    });
    expect(initialZ).toBe(0);
    expect(children).toEqual([clipView, guest1.view, hubView]);
    await Promise.resolve();
    expect(guest1.insertCSS).toHaveBeenCalledTimes(1);

    // Clearing overlay elevates to z=1
    expect(controller.setOverlayActive('g1:early-overlay', false)).toBe(1);
    expect(children).toEqual([clipView, hubView, guest1.view]);

    // Agent control arriving before registration also starts demoted at z=0
    expect(controller.setAgentControlled('g1:early-agent', true)).toBe(0);
    const guest2 = createMockGuestView();
    expect(
      controller.registerOrSyncGuest({
        tabKey: 'g1:early-agent',
        view: guest2.view,
        visible: true,
        attached: true,
      })
    ).toBe(0);
    expect(children).toEqual([clipView, guest2.view, hubView, guest1.view]);

    expect(controller.setAgentControlled('g1:early-agent', false)).toBe(1);
    expect(children).toEqual([clipView, hubView, guest1.view, guest2.view]);
  });
});
