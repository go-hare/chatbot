import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MermaidDiagram,
  extractSvgIntrinsicSize,
} from './mermaid-diagram';

const { mockInitialize, mockRender } = vi.hoisted(() => ({
  mockInitialize: vi.fn(),
  mockRender: vi.fn(),
}));

vi.mock('mermaid', () => ({
  default: {
    initialize: mockInitialize,
    render: mockRender,
  },
}));

describe('MermaidDiagram', () => {
  beforeEach(() => {
    mockInitialize.mockReset();
    mockRender.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it('renders a skeleton while streaming', () => {
    render(<MermaidDiagram code="graph TD; A-->B;" streaming />);

    const skeleton = screen.getByRole('status', { name: '正在生成图表' });
    expect(skeleton.getAttribute('data-slot')).toBe('mermaid-skeleton');
    expect(mockRender).not.toHaveBeenCalled();
  });

  it('falls back to raw mermaid source when rendering fails', async () => {
    mockRender.mockRejectedValueOnce(new Error('Syntax error in text'));

    render(<MermaidDiagram code="invalid >>> mermaid" />);

    await waitFor(() => {
      expect(screen.getByText('图表无法渲染，已显示源码')).toBeTruthy();
    });

    const fallback = document.querySelector('[data-slot="mermaid-fallback"]');
    expect(fallback).toBeTruthy();
    expect(fallback?.textContent).toContain('invalid >>> mermaid');
  });

  it('renders SVG diagram with working zoom controls and compact expand trigger', async () => {
    mockRender.mockResolvedValueOnce({
      svg: '<svg data-testid="rendered-mermaid"><g><text>Flow</text></g></svg>',
    });
    const onExpand = vi.fn();

    render(
      <MermaidDiagram
        code="flowchart LR; A[Start] --> B[End];"
        compact
        onExpand={onExpand}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('rendered-mermaid')).toBeTruthy();
    });

    const diagram = document.querySelector('[data-slot="mermaid-diagram"]');
    expect(diagram).toBeTruthy();
    expect(screen.getByText('100%')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '放大图表' }));
    expect(screen.getByText('125%')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '缩小图表' }));
    expect(screen.getByText('100%')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '放大图表' }));
    fireEvent.click(screen.getByRole('button', { name: '重置缩放' }));
    expect(screen.getByText('100%')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '侧栏展开' }));
    expect(onExpand).toHaveBeenCalledTimes(1);
  });

  it('extracts SVG intrinsic dimensions and supports fullscreen lightbox with wheel zoom, drag pan, and Escape close', async () => {
    expect(
      extractSvgIntrinsicSize('<svg viewBox="0 0 640 480"></svg>')
    ).toEqual({ width: 640, height: 480 });
    expect(
      extractSvgIntrinsicSize('<svg width="320px" height="200px"></svg>')
    ).toEqual({ width: 320, height: 200 });
    expect(extractSvgIntrinsicSize('<svg></svg>')).toBeNull();

    mockRender.mockResolvedValueOnce({
      svg: '<svg viewBox="0 0 600 400" data-testid="rendered-mermaid"><g><text>Architecture</text></g></svg>',
    });

    render(<MermaidDiagram code="flowchart TD; A-->B;" compact />);

    await waitFor(() => {
      expect(screen.getByTestId('rendered-mermaid')).toBeTruthy();
    });

    // Floating fullscreen trigger opens portal modal
    fireEvent.click(screen.getByRole('button', { name: '全屏查看图表' }));
    const dialog = screen.getByRole('dialog', { name: 'Mermaid 图表全屏预览' });
    expect(dialog).toBeTruthy();

    // Zoom in via button and wheel
    fireEvent.click(screen.getByRole('button', { name: '全屏放大图表' }));
    expect(
      dialog.querySelector('[data-slot="mermaid-fullscreen-zoom-label"]')
        ?.textContent
    ).toBe('125%');

    const viewport = dialog.querySelector(
      '[data-slot="mermaid-fullscreen-viewport"]'
    ) as HTMLElement;
    expect(viewport).toBeTruthy();
    fireEvent.wheel(viewport, { deltaY: -100 });
    expect(
      dialog.querySelector('[data-slot="mermaid-fullscreen-zoom-label"]')
        ?.textContent
    ).toBe('140%');

    // Drag to pan updates canvas translate3d (use MouseEvent because jsdom lacks PointerEvent clientX/Y)
    fireEvent(
      viewport,
      new MouseEvent('pointerdown', {
        bubbles: true,
        button: 0,
        clientX: 100,
        clientY: 100,
      })
    );
    fireEvent(
      viewport,
      new MouseEvent('pointermove', {
        bubbles: true,
        clientX: 145,
        clientY: 130,
      })
    );
    fireEvent(
      viewport,
      new MouseEvent('pointerup', {
        bubbles: true,
        clientX: 145,
        clientY: 130,
      })
    );

    const canvas = dialog.querySelector(
      '[data-slot="mermaid-fullscreen-canvas"]'
    ) as HTMLElement;
    expect(canvas.style.transform).toContain('translate3d(45px, 30px, 0)');

    // Reset restores 100% and origin pan
    fireEvent.click(screen.getByRole('button', { name: '全屏重置缩放' }));
    expect(
      dialog.querySelector('[data-slot="mermaid-fullscreen-zoom-label"]')
        ?.textContent
    ).toBe('100%');
    expect(canvas.style.transform).toContain('translate3d(0px, 0px, 0)');

    // Escape closes fullscreen modal
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(
      screen.queryByRole('dialog', { name: 'Mermaid 图表全屏预览' })
    ).toBeNull();
  });

  it('adds top clearance for macOS traffic lights in fullscreen modal when desktop inset is active', async () => {
    window.chatbotDesktop = {
      getCapabilities: () => ({
        isDesktop: true,
        platform: 'electron-mac',
        supportsNativeNotifications: true,
        supportsLocalAgentFallback: true,
        supportsGlobalShortcut: false,
        supportsNativeWebView: true,
        supportsDaemonManager: true,
        supportsTrafficLightInset: true,
        isFullscreen: false,
      }),
      showNotification: vi.fn(),
      setBadgeCount: vi.fn(),
      copyText: vi.fn().mockResolvedValue(true),
      requestLocalAgentConsent: vi.fn(),
      openExternal: vi.fn(),
    };

    try {
      mockRender.mockResolvedValueOnce({
        svg: '<svg viewBox="0 0 400 300" data-testid="mac-mermaid"></svg>',
      });
      render(<MermaidDiagram code="flowchart LR; A-->B;" />);
      await waitFor(() => {
        expect(screen.getByTestId('mac-mermaid')).toBeTruthy();
      });

      fireEvent.click(screen.getByRole('button', { name: '全屏查看图表' }));
      const dialog = screen.getByRole('dialog', {
        name: 'Mermaid 图表全屏预览',
      });
      expect(dialog.getAttribute('data-traffic-light-inset')).toBe('true');
      expect(dialog.className).toContain('pt-12');
    } finally {
      delete window.chatbotDesktop;
    }
  });

  it('renders Mermaid inside an isolated hidden offscreen sandbox container and always removes it from document.body', async () => {
    let seenHost: HTMLElement | undefined;
    mockRender.mockImplementationOnce(
      async (_id: string, _code: string, host?: HTMLElement) => {
        seenHost = host;
        expect(host).toBeTruthy();
        expect(host?.style.position).toBe('fixed');
        expect(host?.style.visibility).toBe('hidden');
        expect(host?.style.overflow).toBe('hidden');
        expect(document.body.contains(host as Node)).toBe(true);
        return {
          svg: '<svg viewBox="0 0 200 100" data-testid="sandbox-mermaid"></svg>',
        };
      }
    );

    render(<MermaidDiagram code="flowchart TD; X-->Y;" />);
    await waitFor(() => {
      expect(screen.getByTestId('sandbox-mermaid')).toBeTruthy();
    });

    expect(seenHost).toBeTruthy();
    expect(document.body.contains(seenHost as Node)).toBe(false);
    expect(
      document.querySelector('[data-slot="mermaid-render-sandbox"]')
    ).toBeNull();
  });
});
