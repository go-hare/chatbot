import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MermaidDiagram } from './mermaid-diagram';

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

describe('MermaidDiagram (official assistant-ui beautiful-mermaid)', () => {
  beforeEach(() => {
    mockInitialize.mockReset();
    mockRender.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it('renders a skeleton while streaming without invoking renderers', () => {
    render(<MermaidDiagram code="flowchart TD\n  A-->B" streaming />);

    const skeleton = screen.getByRole('status', { name: '正在生成图表' });
    expect(skeleton.getAttribute('data-slot')).toBe('mermaid-skeleton');
    expect(mockRender).not.toHaveBeenCalled();
  });

  it('synchronously renders flowcharts via beautiful-mermaid on first paint without touching document.body or mermaid fallback', () => {
    const onExpand = vi.fn();

    render(
      <MermaidDiagram
        code={'flowchart LR\n  A[Start] --> B[End]'}
        compact
        onExpand={onExpand}
      />
    );

    const diagram = document.querySelector('[data-slot="mermaid-diagram"]');
    expect(diagram).toBeTruthy();
    expect(diagram?.querySelector('svg')).toBeTruthy();
    expect(diagram?.textContent).toContain('Start');
    expect(diagram?.textContent).toContain('End');
    expect(mockRender).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '侧栏展开' }));
    expect(onExpand).toHaveBeenCalledTimes(1);
  });

  it('opens official MermaidZoom fullscreen dialog with zoom buttons, wheel zoom, drag pan, and Escape close', () => {
    render(<MermaidDiagram code={'flowchart TD\n  A[Gateway] --> B[CRM]'} compact />);

    fireEvent.click(screen.getByRole('button', { name: '全屏查看图表' }));
    const dialog = screen.getByRole('dialog', { name: 'Mermaid 图表全屏预览' });
    expect(dialog).toBeTruthy();

    const content = dialog.querySelector(
      '[data-slot="mermaid-zoom-content"]'
    ) as HTMLElement;
    expect(content).toBeTruthy();
    expect(content.style.transform).toContain('scale(1)');

    // Zoom in button scales up
    fireEvent.click(screen.getByRole('button', { name: '放大图表' }));
    expect(content.style.transform).toContain('scale(1.25)');

    // Zoom out button scales back down
    fireEvent.click(screen.getByRole('button', { name: '缩小图表' }));
    expect(content.style.transform).toContain('scale(1)');

    // Wheel zooms smoothly
    const viewport = dialog.querySelector(
      '[data-slot="mermaid-zoom-viewport"]'
    ) as HTMLElement;
    fireEvent.wheel(viewport, { deltaY: -120 });
    expect(content.style.transform).not.toContain('scale(1)');

    // Reset restores identity transform
    fireEvent.click(screen.getByRole('button', { name: '重置缩放' }));
    expect(content.style.transform).toBe('translate(0px, 0px) scale(1)');

    // Drag pans viewport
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
        clientX: 160,
        clientY: 140,
      })
    );
    fireEvent(
      viewport,
      new MouseEvent('pointerup', {
        bubbles: true,
        clientX: 160,
        clientY: 140,
      })
    );
    expect(content.style.transform).toContain('translate(60px, 40px)');

    // Escape closes dialog
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(
      screen.queryByRole('dialog', { name: 'Mermaid 图表全屏预览' })
    ).toBeNull();
  });

  it('falls back to offscreen-sandboxed mermaid v12 for unsupported diagram syntax and always removes the sandbox', async () => {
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
          svg: '<svg viewBox="0 0 200 100" data-testid="fallback-mermaid"></svg>',
        };
      }
    );

    render(<MermaidDiagram code={'pie\n  "A": 50\n  "B": 50'} />);

    await waitFor(() => {
      expect(screen.getByTestId('fallback-mermaid')).toBeTruthy();
    });
    expect(seenHost).toBeTruthy();
    expect(document.body.contains(seenHost as Node)).toBe(false);
    expect(
      document.querySelector('[data-slot="mermaid-render-sandbox"]')
    ).toBeNull();
  });

  it('falls back to raw source when both beautiful-mermaid and mermaid v12 fail', async () => {
    mockRender.mockRejectedValueOnce(new Error('Syntax error in text'));

    render(<MermaidDiagram code="invalid >>> mermaid" />);

    await waitFor(() => {
      expect(screen.getByText('图表无法渲染，已显示源码')).toBeTruthy();
    });

    const fallback = document.querySelector('[data-slot="mermaid-fallback"]');
    expect(fallback).toBeTruthy();
    expect(fallback?.textContent).toContain('invalid >>> mermaid');
  });
});
