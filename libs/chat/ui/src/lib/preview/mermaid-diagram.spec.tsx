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
});
