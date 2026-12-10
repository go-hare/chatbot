import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import type { PreviewItem } from '@chatbot/shared-util-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArtifactCard } from './artifact-card';
import { CanvasPreviewSidebar } from './canvas-preview-sidebar';
import { PreviewProvider, usePreview } from './preview-context';

vi.mock('mermaid', () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn().mockResolvedValue({
      svg: '<svg data-testid="sidebar-mermaid-svg"><rect width="10" height="10" /></svg>',
    }),
  },
}));

describe('CanvasPreviewSidebar', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders code, html, mermaid, markdown, and file-tree items cleanly', async () => {
    const onClose = vi.fn();

    const codeItem: PreviewItem = {
      kind: 'code',
      id: 'item-code',
      title: 'server.ts',
      language: 'typescript',
      code: 'export const answer = 42;',
    };

    const { rerender } = render(
      <CanvasPreviewSidebar item={codeItem} onClose={onClose} />
    );

    expect(screen.getByText('server.ts')).toBeTruthy();
    expect(screen.getByText('export const answer = 42;')).toBeTruthy();

    const htmlItem: PreviewItem = {
      kind: 'html',
      id: 'item-html',
      title: 'widget.html',
      html: '<main>Interactive</main>',
    };
    rerender(<CanvasPreviewSidebar item={htmlItem} onClose={onClose} />);
    const iframe = document.querySelector('iframe[title="widget.html"]');
    expect(iframe).toBeTruthy();
    expect(iframe?.getAttribute('sandbox')).toBe('allow-scripts');

    const mermaidItem: PreviewItem = {
      kind: 'mermaid',
      id: 'item-mermaid',
      title: 'architecture.mmd',
      code: 'graph TD; A-->B;',
    };
    rerender(<CanvasPreviewSidebar item={mermaidItem} onClose={onClose} />);
    await waitFor(() => {
      expect(screen.getByTestId('sidebar-mermaid-svg')).toBeTruthy();
    });

    const markdownItem: PreviewItem = {
      kind: 'markdown',
      id: 'item-md',
      title: 'RFC.md',
      markdown: '# 设计文档\n\n包含 **核心** 规格。',
      meta: 'v1.0',
    };
    rerender(<CanvasPreviewSidebar item={markdownItem} onClose={onClose} />);
    expect(screen.getByRole('heading', { name: '设计文档' })).toBeTruthy();
    expect(screen.getByText('v1.0')).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: '源码' }));
    expect(document.querySelector('[data-slot="shiki-code-block"]')).toBeTruthy();

    const fileTreeItem: PreviewItem = {
      kind: 'file-tree',
      id: 'item-tree',
      title: '本轮修改',
      files: [
        {
          path: 'src/index.ts',
          additions: 10,
          deletions: 2,
          status: 'modified',
        },
      ],
      summary: '修改入口导出',
    };
    rerender(<CanvasPreviewSidebar item={fileTreeItem} onClose={onClose} />);
    expect(screen.getByText('1 个文件变更')).toBeTruthy();
    expect(screen.getByText('index.ts')).toBeTruthy();
  });

  it('renders raster image, fetched text file with include credentials, and pdf iframe', async () => {
    const onClose = vi.fn();

    const imageItem: PreviewItem = {
      kind: 'file',
      id: 'file-img',
      title: 'preview.png',
      url: 'https://cdn.example.test/preview.png',
      mimeType: 'image/png',
      size: 2048,
      width: 800,
      height: 600,
    };

    const { rerender } = render(
      <CanvasPreviewSidebar item={imageItem} onClose={onClose} />
    );

    const img = screen.getByRole('img', { name: 'preview.png' });
    expect(img.getAttribute('src')).toBe('https://cdn.example.test/preview.png');
    expect(screen.getByText('800 × 600')).toBeTruthy();

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('const greeting = "hello";', {
        status: 200,
        headers: { 'Content-Type': 'text/plain' },
      })
    );

    const textFileItem: PreviewItem = {
      kind: 'file',
      id: 'file-ts',
      title: 'hello.ts',
      url: '/api/files/hello.ts',
      mimeType: 'text/plain',
    };

    rerender(<CanvasPreviewSidebar item={textFileItem} onClose={onClose} />);

    await waitFor(() => {
      expect(screen.getByText('const greeting = "hello";')).toBeTruthy();
    });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/files/hello.ts',
      expect.objectContaining({
        credentials: 'include',
        signal: expect.any(AbortSignal),
      })
    );

    const pdfItem: PreviewItem = {
      kind: 'file',
      id: 'file-pdf',
      title: 'spec.pdf',
      url: '/api/files/spec.pdf',
      mimeType: 'application/pdf',
    };

    rerender(<CanvasPreviewSidebar item={pdfItem} onClose={onClose} />);
    const pdfIframe = document.querySelector('iframe[title="spec.pdf"]');
    expect(pdfIframe).toBeTruthy();
    expect(pdfIframe?.getAttribute('src')).toBe('/api/files/spec.pdf');
  });

  it('calls onClose on Escape key and close button click', () => {
    const onClose = vi.fn();
    const item: PreviewItem = {
      kind: 'code',
      id: 'close-test',
      title: 'close.ts',
      language: 'ts',
      code: 'export {};',
    };

    render(<CanvasPreviewSidebar item={item} onClose={onClose} />);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '关闭预览' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('opens preview sidebar and activates card when clicking ArtifactCard inside PreviewProvider', () => {
    const artifactItem: PreviewItem = {
      kind: 'markdown',
      id: 'artifact-1',
      title: '接口变更说明',
      markdown: '## 变更概要\n\n新增预览侧栏。',
    };

    function DemoWorkspace() {
      const { activeItem, openPreview, closePreview } = usePreview();
      return (
        <div>
          <ArtifactCard
            title={artifactItem.title}
            kindLabel="Markdown"
            meta="点击在右侧栏查看"
            active={activeItem?.id === artifactItem.id}
            onOpen={() => openPreview(artifactItem)}
          />
          <CanvasPreviewSidebar item={activeItem} onClose={closePreview} />
        </div>
      );
    }

    render(
      <PreviewProvider>
        <DemoWorkspace />
      </PreviewProvider>
    );

    const card = screen.getByRole('button', { name: /接口变更说明/ });
    expect(card.getAttribute('aria-pressed')).toBe('false');
    expect(
      document.querySelector('[data-slot="canvas-preview-sidebar"]')
    ).toBeNull();

    fireEvent.click(card);

    expect(card.getAttribute('aria-pressed')).toBe('true');
    expect(
      document.querySelector('[data-slot="canvas-preview-sidebar"]')
    ).toBeTruthy();
    expect(screen.getByRole('heading', { name: '变更概要' })).toBeTruthy();
  });

  it('renders BrowserWebView with WEBVIEW badge and fallback title for kind: webview', () => {
    const onClose = vi.fn();

    const emptyTitleItem: PreviewItem = {
      kind: 'webview',
      id: 'web-1',
      title: '',
      url: 'https://www.assistant-ui.com',
    };

    render(<CanvasPreviewSidebar item={emptyTitleItem} onClose={onClose} />);

    const aside = screen.getByRole('complementary', { name: '内容预览' });
    expect(aside.getAttribute('data-kind')).toBe('webview');
    const sidebarHeader = aside.querySelector('header');
    expect(sidebarHeader).toBeTruthy();
    expect(sidebarHeader?.className).toContain('h-[56px]');
    expect(screen.getByRole('heading', { name: '网页预览' })).toBeTruthy();
    expect(screen.getByText('WEBVIEW')).toBeTruthy();

    const iframe = document.querySelector(
      '[data-slot="browser-webview-iframe"]'
    ) as HTMLIFrameElement;
    expect(iframe).toBeTruthy();
    expect(iframe.getAttribute('src')).toBe('https://www.assistant-ui.com/');
  });
});
