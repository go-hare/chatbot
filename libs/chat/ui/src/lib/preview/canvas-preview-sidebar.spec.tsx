import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { DesktopBridge } from '@chatbot/shared-util-desktop';
import type {
  AgentSender,
  PreviewItem,
  PreviewTab,
} from '@chatbot/shared-util-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArtifactCard } from './artifact-card';
import { CanvasPreviewSidebar } from './canvas-preview-sidebar';
import { buildLocalFilePreviewItem } from './local-file-preview';
import {
  DEFAULT_SIDE_PANEL_WIDTH,
  PreviewProvider,
  usePreview,
} from './preview-context';

vi.mock('mermaid', () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn().mockResolvedValue({
      svg: '<svg data-testid="sidebar-mermaid-svg"><rect width="10" height="10" /></svg>',
    }),
  },
}));

vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: vi.fn(() => ({
    promise: Promise.resolve({
      numPages: 1,
      getPage: vi.fn().mockResolvedValue({
        getViewport: vi.fn(({ scale }: { scale: number }) => ({
          width: 600 * scale,
          height: 800 * scale,
        })),
        render: vi.fn(() => ({
          promise: Promise.resolve(),
          cancel: vi.fn(),
        })),
      }),
      destroy: vi.fn().mockResolvedValue(undefined),
    }),
    destroy: vi.fn().mockResolvedValue(undefined),
  })),
}));

describe('CanvasPreviewSidebar', () => {
  afterEach(() => {
    cleanup();
    delete window.chatbotDesktop;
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

  it('renders raster image, fetched text file with include credentials, and inline pdf viewer without iframe', async () => {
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

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response('const greeting = "hello";', {
          status: 200,
          headers: { 'Content-Type': 'text/plain' },
        })
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52]), {
          status: 200,
          headers: { 'Content-Type': 'application/pdf' },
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
    await waitFor(() => {
      const pdfViewer = document.querySelector(
        '[data-slot="preview-pdf-viewer"]'
      );
      expect(pdfViewer).toBeTruthy();
      expect(pdfViewer?.getAttribute('data-pdf-src')).toBe('/api/files/spec.pdf');
    });
    expect(document.querySelector('iframe')).toBeNull();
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

  it('renders multi-tab TabStrip, switches tabs, handles new/close/expand/resize reset/drag-shield, and keeps webviews alive when inactive or collapsed', () => {
    const onSelectTab = vi.fn();
    const onCloseTab = vi.fn();
    const onOpenNewBrowserTab = vi.fn();
    const onWidthChange = vi.fn();
    const onClose = vi.fn();

    const tabs: readonly PreviewTab[] = [
      {
        id: 'tab-web-1',
        scopeId: 'group-1',
        item: {
          kind: 'webview',
          id: 'tab-web-1',
          title: 'Local App',
          url: 'http://localhost:3000',
        },
        faviconUrl: 'http://localhost:3000/favicon.ico',
        createdAt: 1,
      },
      {
        id: 'tab-web-2',
        scopeId: 'group-1',
        item: {
          kind: 'webview',
          id: 'tab-web-2',
          title: 'Docs Site',
          url: 'https://docs.example.test',
        },
        faviconUrl: null,
        createdAt: 2,
      },
      {
        id: 'tab-code-1',
        scopeId: 'group-1',
        item: {
          kind: 'code',
          id: 'tab-code-1',
          title: 'router.ts',
          language: 'typescript',
          code: 'export const route = "/home";',
        },
        createdAt: 3,
      },
    ];

    const { rerender } = render(
      <CanvasPreviewSidebar
        isOpen={true}
        scopeId="group-1"
        tabs={tabs}
        activeTabId="tab-web-1"
        width={520}
        onWidthChange={onWidthChange}
        onSelectTab={onSelectTab}
        onCloseTab={onCloseTab}
        onOpenNewBrowserTab={onOpenNewBrowserTab}
        onClose={onClose}
      />
    );

    const aside = screen.getByRole('complementary', { name: '内容预览' });
    expect(aside.style.width).toBe('520px');
    expect(aside.querySelector('header')?.className).toContain('h-[56px]');

    // Webview active tab does NOT render the contextual Row 2 sub-toolbar
    expect(
      document.querySelector('[data-slot="canvas-preview-subtoolbar"]')
    ).toBeNull();

    // TabStrip renders all tabs with active indicator
    const tablist = screen.getByRole('tablist', { name: '预览标签页' });
    const tabButtons = within(tablist).getAllByRole('tab');
    expect(tabButtons).toHaveLength(3);
    expect(tabButtons[0].getAttribute('aria-selected')).toBe('true');
    expect(tabButtons[1].getAttribute('aria-selected')).toBe('false');

    // Both webview iframes stay mounted; inactive one is hidden via CSS
    const webPane1 = document.querySelector(
      '[data-slot="canvas-preview-webview-pane"][data-tab-id="tab-web-1"]'
    ) as HTMLElement;
    const webPane2 = document.querySelector(
      '[data-slot="canvas-preview-webview-pane"][data-tab-id="tab-web-2"]'
    ) as HTMLElement;
    expect(webPane1.className).not.toContain('hidden');
    expect(webPane2.className).toContain('hidden');
    const iframe1BeforeSwitch = webPane1.querySelector(
      '[data-slot="browser-webview-iframe"]'
    );
    expect(iframe1BeforeSwitch).toBeTruthy();

    // Clicking tab selects it
    fireEvent.click(within(tablist).getByRole('tab', { name: 'router.ts' }));
    expect(onSelectTab).toHaveBeenCalledWith('tab-code-1');

    // Clicking + opens new browser tab
    fireEvent.click(screen.getByRole('button', { name: '新建网页标签' }));
    expect(onOpenNewBrowserTab).toHaveBeenCalledTimes(1);

    // Clicking × closes only that tab without triggering onSelectTab
    onSelectTab.mockClear();
    fireEvent.click(screen.getByRole('button', { name: '关闭标签 Docs Site' }));
    expect(onCloseTab).toHaveBeenCalledWith('tab-web-2');
    expect(onSelectTab).not.toHaveBeenCalled();

    // Expand / Restore toggles sidebar width
    fireEvent.click(screen.getByRole('button', { name: '展开预览' }));
    expect(aside.getAttribute('data-expanded')).toBe('true');
    expect(aside.className).toContain('w-[min(68vw,920px)]');
    expect(aside.style.width).toBe('');
    expect(
      screen.getByRole('button', { name: '还原侧边栏宽度' })
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '还原侧边栏宽度' }));
    expect(aside.getAttribute('data-expanded')).toBe('false');
    expect(aside.style.width).toBe('520px');

    // Double-clicking resize handle resets width to DEFAULT_SIDE_PANEL_WIDTH (480)
    const resizeHandle = screen.getByRole('separator', {
      name: '调整预览宽度',
    });
    fireEvent.doubleClick(resizeHandle);
    expect(onWidthChange).toHaveBeenCalledWith(DEFAULT_SIDE_PANEL_WIDTH);

    // Drag-shield adds pointer-events-none on sidebar body during pointer resize
    const body = document.querySelector(
      '[data-slot="canvas-preview-sidebar-body"]'
    ) as HTMLElement;
    expect(body.className).not.toContain('pointer-events-none');
    fireEvent.pointerDown(resizeHandle, { clientX: 600 });
    expect(body.className).toContain('pointer-events-none');
    fireEvent.pointerUp(window);
    expect(body.className).not.toContain('pointer-events-none');

    // Switching active tab to code keeps single-row header (no Row 2 sub-toolbar) and moves 复制/下载 into header while preserving webview iframe DOM node hidden
    rerender(
      <CanvasPreviewSidebar
        isOpen={true}
        scopeId="group-1"
        tabs={tabs}
        activeTabId="tab-code-1"
        width={520}
        onWidthChange={onWidthChange}
        onSelectTab={onSelectTab}
        onCloseTab={onCloseTab}
        onOpenNewBrowserTab={onOpenNewBrowserTab}
        onClose={onClose}
      />
    );
    expect(
      document.querySelector('[data-slot="canvas-preview-subtoolbar"]')
    ).toBeNull();
    const headerAfterSwitch = aside.querySelector('header') as HTMLElement;
    expect(
      within(headerAfterSwitch).getByRole('button', { name: '复制内容' })
    ).toBeTruthy();
    expect(
      within(headerAfterSwitch).getByRole('button', { name: '下载' })
    ).toBeTruthy();
    expect(screen.getByText('export const route = "/home";')).toBeTruthy();
    const webPane1AfterSwitch = document.querySelector(
      '[data-slot="canvas-preview-webview-pane"][data-tab-id="tab-web-1"]'
    ) as HTMLElement;
    expect(webPane1AfterSwitch.className).toContain('hidden');
    expect(
      webPane1AfterSwitch.querySelector('[data-slot="browser-webview-iframe"]')
    ).toBe(iframe1BeforeSwitch);

    // Collapsing panel (isOpen={false}) keeps open webviews mounted inside one stable aside without unmounting iframes
    rerender(
      <CanvasPreviewSidebar
        isOpen={false}
        scopeId="group-1"
        tabs={tabs}
        activeTabId="tab-web-1"
        width={520}
        onWidthChange={onWidthChange}
        onSelectTab={onSelectTab}
        onCloseTab={onCloseTab}
        onOpenNewBrowserTab={onOpenNewBrowserTab}
        onClose={onClose}
      />
    );
    expect(
      screen.queryByRole('complementary', { name: '内容预览' })
    ).toBeNull();
    const keepalive = document.querySelector(
      '[data-slot="canvas-preview-sidebar-keepalive"]'
    ) as HTMLElement;
    expect(keepalive).toBeTruthy();
    expect(keepalive).toBe(aside);
    expect(keepalive.hidden).toBe(true);
    expect(keepalive.getAttribute('aria-hidden')).toBe('true');
    expect(
      keepalive.querySelectorAll('[data-slot="browser-webview"]')
    ).toHaveLength(2);
    expect(
      keepalive.querySelector(
        '[data-slot="canvas-preview-webview-pane"][data-tab-id="tab-web-1"] [data-slot="browser-webview-iframe"]'
      )
    ).toBe(iframe1BeforeSwitch);

    // Re-expanding panel preserves the exact same webview iframe DOM node
    rerender(
      <CanvasPreviewSidebar
        isOpen={true}
        scopeId="group-1"
        tabs={tabs}
        activeTabId="tab-web-1"
        width={520}
        onWidthChange={onWidthChange}
        onSelectTab={onSelectTab}
        onCloseTab={onCloseTab}
        onOpenNewBrowserTab={onOpenNewBrowserTab}
        onClose={onClose}
      />
    );
    expect(
      document.querySelector(
        '[data-slot="canvas-preview-webview-pane"][data-tab-id="tab-web-1"] [data-slot="browser-webview-iframe"]'
      )
    ).toBe(iframe1BeforeSwitch);
  });

  it('renders semantic file icons per tab subtype and restricts the webview globe icon to webview tabs only', () => {
    const onClose = vi.fn();

    const tabs: readonly PreviewTab[] = [
      {
        id: 'tab-html',
        scopeId: 'scope-icons',
        item: {
          kind: 'html',
          id: 'tab-html',
          title: 'widget.html',
          html: '<main>Hello</main>',
        },
        createdAt: 1,
      },
      {
        id: 'tab-svg',
        scopeId: 'scope-icons',
        item: {
          kind: 'html',
          id: 'tab-svg',
          title: 'diagram.svg',
          html: '<svg></svg>',
          language: 'svg',
        },
        createdAt: 2,
      },
      {
        id: 'tab-file-md',
        scopeId: 'scope-icons',
        item: {
          kind: 'file',
          id: 'tab-file-md',
          title: 'notes.md',
          url: '/api/files/notes.md',
          mimeType: 'text/markdown',
        },
        createdAt: 3,
      },
      {
        id: 'tab-file-pdf',
        scopeId: 'scope-icons',
        item: {
          kind: 'file',
          id: 'tab-file-pdf',
          title: 'spec.pdf',
          url: '/api/files/spec.pdf',
          mimeType: 'application/pdf',
        },
        createdAt: 4,
      },
      {
        id: 'tab-file-ts',
        scopeId: 'scope-icons',
        item: {
          kind: 'file',
          id: 'tab-file-ts',
          title: 'index.ts',
          url: '/api/files/index.ts',
          mimeType: 'text/plain',
        },
        createdAt: 5,
      },
      {
        id: 'tab-file-png',
        scopeId: 'scope-icons',
        item: {
          kind: 'file',
          id: 'tab-file-png',
          title: 'photo.png',
          url: '/api/files/photo.png',
          mimeType: 'image/png',
        },
        createdAt: 6,
      },
      {
        id: 'tab-file-bin',
        scopeId: 'scope-icons',
        item: {
          kind: 'file',
          id: 'tab-file-bin',
          title: 'archive.bin',
          url: '/api/files/archive.bin',
          mimeType: 'application/octet-stream',
        },
        createdAt: 7,
      },
      {
        id: 'tab-file-audio',
        scopeId: 'scope-icons',
        item: {
          kind: 'file',
          id: 'tab-file-audio',
          title: 'clip.mp3',
          url: '/api/files/clip.mp3',
          mimeType: 'audio/mpeg',
        },
        createdAt: 8,
      },
      {
        id: 'tab-file-video',
        scopeId: 'scope-icons',
        item: {
          kind: 'file',
          id: 'tab-file-video',
          title: 'demo.mp4',
          url: '/api/files/demo.mp4',
          mimeType: 'video/mp4',
        },
        createdAt: 9,
      },
      {
        id: 'tab-file-mmd',
        scopeId: 'scope-icons',
        item: {
          kind: 'file',
          id: 'tab-file-mmd',
          title: 'flow.mmd',
          url: '/api/files/flow.mmd',
          mimeType: 'text/plain',
        },
        createdAt: 10,
      },
      {
        id: 'tab-code',
        scopeId: 'scope-icons',
        item: {
          kind: 'code',
          id: 'tab-code',
          title: 'app.ts',
          language: 'typescript',
          code: 'export const ok = true;',
        },
        createdAt: 11,
      },
      {
        id: 'tab-webview',
        scopeId: 'scope-icons',
        item: {
          kind: 'webview',
          id: 'tab-webview',
          title: 'Docs',
          url: 'https://docs.example.test',
        },
        faviconUrl: null,
        createdAt: 12,
      },
    ];

    render(
      <CanvasPreviewSidebar
        isOpen={true}
        scopeId="scope-icons"
        tabs={tabs}
        activeTabId="tab-code"
        onClose={onClose}
      />
    );

    const tablist = screen.getByRole('tablist', { name: '预览标签页' });

    const expectedIcons: ReadonlyArray<readonly [string, string]> = [
      ['widget.html', 'code'],
      ['diagram.svg', 'image'],
      ['notes.md', 'document'],
      ['spec.pdf', 'document'],
      ['index.ts', 'code'],
      ['photo.png', 'image'],
      ['archive.bin', 'file'],
      ['clip.mp3', 'audio'],
      ['demo.mp4', 'video'],
      ['flow.mmd', 'diagram'],
      ['app.ts', 'code'],
      ['Docs', 'webview'],
    ];

    for (const [tabName, expectedIconKind] of expectedIcons) {
      const tabButton = within(tablist).getByRole('tab', { name: tabName });
      const icon = tabButton.querySelector('[data-icon-kind]');
      expect(icon?.getAttribute('data-icon-kind')).toBe(expectedIconKind);
      if (expectedIconKind !== 'webview') {
        expect(icon?.getAttribute('data-icon-kind')).not.toBe('webview');
        expect(tabButton.querySelector('.lucide-globe')).toBeNull();
      } else {
        expect(tabButton.querySelector('.lucide-globe')).toBeTruthy();
      }
    }

    expect(tablist.querySelectorAll('[data-icon-kind="webview"]')).toHaveLength(
      1
    );
    expect(tablist.querySelectorAll('.lucide-globe')).toHaveLength(1);
  });

  it('supports italic preview tabs, double-click keep-open, middle-click close, pin button, context menu, and drag reorder', async () => {
    const onSelectTab = vi.fn();
    const onCloseTab = vi.fn();
    const onKeepTabOpen = vi.fn();
    const onTogglePinTab = vi.fn();
    const onReorderTabs = vi.fn();
    const onCloseOtherTabs = vi.fn();
    const onClose = vi.fn();

    const tabs: PreviewTab[] = [
      {
        id: 'tab-pinned',
        scopeId: 'scope-int',
        isPinned: true,
        item: {
          kind: 'code',
          id: 'tab-pinned',
          title: 'pinned.ts',
          language: 'typescript',
          code: 'export const p = 1;',
        },
        createdAt: 1,
      },
      {
        id: 'tab-regular',
        scopeId: 'scope-int',
        item: {
          kind: 'markdown',
          id: 'tab-regular',
          title: 'notes.md',
          markdown: '# Notes',
        },
        createdAt: 2,
      },
      {
        id: 'tab-preview',
        scopeId: 'scope-int',
        isPreview: true,
        item: {
          kind: 'code',
          id: 'tab-preview',
          title: 'temp.ts',
          language: 'typescript',
          code: 'export const t = 2;',
        },
        createdAt: 3,
      },
    ];

    render(
      <CanvasPreviewSidebar
        isOpen={true}
        scopeId="scope-int"
        tabs={tabs}
        activeTabId="tab-preview"
        onSelectTab={onSelectTab}
        onCloseTab={onCloseTab}
        onKeepTabOpen={onKeepTabOpen}
        onTogglePinTab={onTogglePinTab}
        onReorderTabs={onReorderTabs}
        onCloseOtherTabs={onCloseOtherTabs}
        onClose={onClose}
      />
    );

    const previewTabButton = screen.getByRole('tab', { name: 'temp.ts' });
    const previewTitleSpan = previewTabButton.querySelector('span');
    expect(previewTitleSpan?.className).toContain('italic');

    // Double-click promotes temporary preview tab
    fireEvent.doubleClick(previewTabButton);
    expect(onKeepTabOpen).toHaveBeenCalledWith('tab-preview');

    // Pinned tab shows unpin button instead of close button and ignores middle-click
    const pinnedWrapper = document.querySelector(
      '[data-tab-id="tab-pinned"]'
    ) as HTMLElement;
    expect(pinnedWrapper).toBeTruthy();
    const unpinBtn = screen.getByRole('button', { name: '取消固定 pinned.ts' });
    fireEvent.click(unpinBtn);
    expect(onTogglePinTab).toHaveBeenCalledWith('tab-pinned');

    fireEvent(
      pinnedWrapper,
      new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 })
    );
    expect(onCloseTab).not.toHaveBeenCalled();

    // Middle-click on unpinned regular tab closes it
    const regularWrapper = document.querySelector(
      '[data-tab-id="tab-regular"]'
    ) as HTMLElement;
    fireEvent(
      regularWrapper,
      new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 })
    );
    expect(onCloseTab).toHaveBeenCalledWith('tab-regular');

    // Right-click on preview tab opens ContextMenu with Antigravity-style actions
    const previewWrapper = document.querySelector(
      '[data-tab-id="tab-preview"]'
    ) as HTMLElement;
    fireEvent.contextMenu(previewWrapper, { clientX: 200, clientY: 32 });

    const menu = screen.getByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: '保持打开' })).toBeTruthy();
    expect(within(menu).getByRole('menuitem', { name: '固定标签' })).toBeTruthy();
    expect(within(menu).getByRole('menuitem', { name: '关闭标签' })).toBeTruthy();
    expect(
      within(menu).getByRole('menuitem', { name: '关闭其他标签' })
    ).toBeTruthy();
    const closeRightItem = within(menu).getByRole('menuitem', {
      name: '关闭右侧标签',
    }) as HTMLButtonElement;
    expect(closeRightItem.disabled).toBe(true);

    fireEvent.click(
      within(menu).getByRole('menuitem', { name: '关闭左侧标签' })
    );
    expect(onCloseOtherTabs).toHaveBeenCalledWith('tab-preview', 'left');

    // Right-click opens ContextMenu, and pressing Escape closes only the menu without closing the sidebar
    fireEvent.contextMenu(previewWrapper, { clientX: 200, clientY: 32 });
    expect(screen.getByRole('menu')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('menu')).toBeNull();
    });
    expect(onClose).not.toHaveBeenCalled();

    // Dragging tab-preview over tab-regular sets ring and dragLeave clears it
    fireEvent.dragStart(previewWrapper);
    fireEvent.dragOver(regularWrapper);
    expect(regularWrapper.className).toContain('ring-brand-violet');
    fireEvent.dragLeave(regularWrapper);
    expect(regularWrapper.className).not.toContain('ring-brand-violet');

    // Dragging tab-preview onto tab-regular triggers onReorderTabs
    fireEvent.dragStart(previewWrapper);
    fireEvent.dragOver(regularWrapper);
    fireEvent.drop(regularWrapper);
    expect(onReorderTabs).toHaveBeenCalledWith([
      'tab-pinned',
      'tab-preview',
      'tab-regular',
    ]);
  });

  it('previews image/x-icon as a raster image and renders local PDF dataUrl inline with PdfPreviewViewer without iframe', async () => {
    const onClose = vi.fn();

    const readLocalFile = vi.fn().mockResolvedValue({
      ok: true,
      path: '/Users/demo/manual.pdf',
      name: 'manual.pdf',
      mimeType: 'application/pdf',
      size: 128,
      dataUrl: 'data:application/pdf;base64,JVBERi0xLjQ=',
    });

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
      }),
      showNotification: vi.fn(),
      setBadgeCount: vi.fn(),
      copyText: vi.fn().mockResolvedValue(true),
      requestLocalAgentConsent: vi.fn(),
      openExternal: vi.fn(),
      readLocalFile,
    } satisfies DesktopBridge;

    const icoItem: PreviewItem = {
      kind: 'file',
      id: 'file-ico',
      title: 'favicon.ico',
      url: 'https://cdn.example.test/favicon.ico',
      mimeType: 'image/x-icon',
    };

    const { rerender } = render(
      <CanvasPreviewSidebar item={icoItem} onClose={onClose} />
    );

    const icoImg = screen.getByRole('img', { name: 'favicon.ico' });
    expect(icoImg.getAttribute('src')).toBe(
      'https://cdn.example.test/favicon.ico'
    );

    const localPdfItem = buildLocalFilePreviewItem(
      'file:///Users/demo/manual.pdf'
    );
    rerender(<CanvasPreviewSidebar item={localPdfItem} onClose={onClose} />);

    await waitFor(() => {
      const pdfViewer = document.querySelector(
        '[data-slot="preview-pdf-viewer"]'
      );
      expect(pdfViewer).toBeTruthy();
      expect(pdfViewer?.getAttribute('data-pdf-src')).toBe(
        'data:application/pdf;base64,JVBERi0xLjQ='
      );
    });
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('renders kind: subagent tab icon, SubagentPreviewPanel details, and live updates via resolveLivePreviewItem', () => {
    const onClose = vi.fn();

    const initialSubagentItem: Extract<PreviewItem, { kind: 'subagent' }> = {
      kind: 'subagent',
      id: 'subagent-m1-tc1',
      title: '重构预览侧栏',
      messageId: 'm-1',
      groupId: 'grp-1',
      toolCallId: 'tc-1',
      role: 'Implementer',
      model: 'claude-sonnet-4-6',
      prompt: '实现子代理右侧详情面板并同步实时进度。',
      status: 'running',
      steps: [
        {
          type: 'tool-call',
          toolCallId: 'child-read-1',
          toolName: 'Read',
          argsText: JSON.stringify({
            file_path: 'libs/chat/ui/src/lib/preview/canvas-preview-sidebar.tsx',
          }),
          result: 'export function CanvasPreviewSidebar() {}',
          parentCallId: 'tc-1',
        },
      ],
    };

    const tabs: readonly PreviewTab[] = [
      {
        id: initialSubagentItem.id,
        scopeId: 'grp-1',
        item: initialSubagentItem,
        createdAt: 1,
      },
    ];

    const { rerender } = render(
      <CanvasPreviewSidebar
        isOpen={true}
        scopeId="grp-1"
        tabs={tabs}
        activeTabId={initialSubagentItem.id}
        onClose={onClose}
        resolveLivePreviewItem={(item) => item}
      />
    );

    const aside = screen.getByRole('complementary', { name: '内容预览' });
    expect(aside.getAttribute('data-kind')).toBe('subagent');

    // Without agent, tab strip and header cleanly fall back to Bot icon
    const tablist = screen.getByRole('tablist', { name: '预览标签页' });
    const subagentTab = within(tablist).getByRole('tab', {
      name: '重构预览侧栏',
    });
    expect(
      subagentTab.querySelector('[data-icon-kind="subagent"]')
    ).toBeTruthy();
    expect(subagentTab.querySelector('.lucide-bot')).toBeTruthy();
    expect(
      within(subagentTab).queryByTestId('subagent-parent-avatar')
    ).toBeNull();

    // Panel shows metadata, prompt, timeline, and running placeholder (no FileTree yet)
    const panel = document.querySelector(
      '[data-slot="subagent-preview-panel"]'
    ) as HTMLElement;
    expect(panel).toBeTruthy();
    const initialHeader = panel.querySelector(
      '[data-slot="subagent-preview-header"]'
    ) as HTMLElement;
    expect(initialHeader.querySelector('.lucide-bot')).toBeTruthy();
    expect(
      within(initialHeader).queryByTestId('subagent-parent-avatar')
    ).toBeNull();
    expect(panel.getAttribute('data-subagent-status')).toBe('running');
    expect(panel.textContent).toContain('Implementer');
    expect(panel.textContent).toContain('claude-sonnet-4-6');
    expect(panel.textContent).toContain('执行中');
    expect(panel.textContent).toContain('Read ×1');
    expect(panel.textContent).toContain('实现子代理右侧详情面板并同步实时进度。');
    expect(panel.textContent).toContain('1 步');
    expect(panel.textContent).toContain(
      '子代理正在执行中，完成后将在此展示最终汇报…'
    );
    expect(
      panel.querySelector('[data-slot="subagent-preview-files"]')
    ).toBeNull();

    // Stream live updates via resolveLivePreviewItem: adds parent agent + Edit step + completed status + markdown report
    const parentAgent: AgentSender = {
      kind: 'agent',
      id: 'agent-claude',
      name: 'Claude 架构师',
      platform: 'claude',
      badge: 'Claude',
      wakeState: 'online',
    };
    const completedLiveItem: Extract<PreviewItem, { kind: 'subagent' }> = {
      ...initialSubagentItem,
      agent: parentAgent,
      status: 'completed',
      steps: [
        ...initialSubagentItem.steps,
        {
          type: 'tool-call',
          toolCallId: 'child-edit-2',
          toolName: 'Edit',
          argsText: JSON.stringify({
            file_path: 'libs/chat/ui/src/lib/preview/subagent-preview-panel.tsx',
            old_string: 'old',
            new_string: 'export function SubagentPreviewPanel() {}',
          }),
          result: 'updated',
          parentCallId: 'tc-1',
        },
      ],
      result: '## 交付总结\n\n已完成 `SubagentPreviewPanel` 接入。',
    };

    rerender(
      <CanvasPreviewSidebar
        isOpen={true}
        scopeId="grp-1"
        tabs={tabs}
        activeTabId={initialSubagentItem.id}
        onClose={onClose}
        resolveLivePreviewItem={(item) =>
          item.kind === 'subagent' && item.toolCallId === 'tc-1'
            ? completedLiveItem
            : item
        }
      />
    );

    // With parent agent available, both tab strip and panel header render AgentAvatar instead of Bot icon
    const updatedTab = within(tablist).getByRole('tab', {
      name: '重构预览侧栏',
    });
    expect(
      updatedTab.querySelector('[data-icon-kind="subagent"]')
    ).toBeTruthy();
    expect(
      within(updatedTab).getByTestId('subagent-parent-avatar')
    ).toBeTruthy();
    expect(updatedTab.querySelector('.lucide-bot')).toBeNull();

    const updatedPanel = document.querySelector(
      '[data-slot="subagent-preview-panel"]'
    ) as HTMLElement;
    const updatedHeader = updatedPanel.querySelector(
      '[data-slot="subagent-preview-header"]'
    ) as HTMLElement;
    expect(
      within(updatedHeader).getByTestId('subagent-parent-avatar')
    ).toBeTruthy();
    expect(updatedHeader.querySelector('.lucide-bot')).toBeNull();
    expect(updatedPanel.getAttribute('data-subagent-status')).toBe('completed');
    expect(updatedPanel.textContent).toContain('已完成');
    expect(updatedPanel.textContent).toContain('2 步');
    expect(updatedPanel.textContent).toContain('Edit ×1');

    // Touched FileTree appears once the subagent edits a file
    const filesSection = updatedPanel.querySelector(
      '[data-slot="subagent-preview-files"]'
    );
    expect(filesSection).toBeTruthy();
    expect(filesSection?.textContent).toContain('subagent-preview-panel.tsx');
    expect(filesSection?.textContent).toContain('1 个文件变更');

    // Final report renders via StandaloneMarkdown
    expect(screen.getByRole('heading', { name: '交付总结' })).toBeTruthy();
    expect(
      updatedPanel.querySelector('[data-slot="standalone-markdown"]')
    ).toBeTruthy();

    // Copy button is enabled in header
    expect(screen.getByRole('button', { name: '复制内容' })).toBeTruthy();
  });

  it('displays the last child text step instead of async launch boilerplate in SubagentPreviewPanel final report', () => {
    const onClose = vi.fn();
    const parentAgent: AgentSender = {
      kind: 'agent',
      id: 'agent-claude-bg',
      name: 'Claude',
      platform: 'claude',
      badge: 'Claude',
      wakeState: 'online',
    };
    const asyncItem: Extract<PreviewItem, { kind: 'subagent' }> = {
      kind: 'subagent',
      id: 'subagent-m2-tc-bg',
      title: '计算 1 加 5',
      messageId: 'm-2',
      groupId: 'grp-1',
      toolCallId: 'tc-bg',
      role: 'general-purpose',
      agent: parentAgent,
      status: 'completed',
      steps: [
        {
          type: 'text',
          text: '1 + 5 = 6',
          parentCallId: 'tc-bg',
        },
      ],
      result:
        'Async agent launched successfully.\nagentId: bg-999\nThe agent is working in the background.',
    };

    render(<CanvasPreviewSidebar item={asyncItem} onClose={onClose} />);

    const reportSection = document.querySelector(
      '[data-slot="subagent-preview-report"]'
    ) as HTMLElement;
    expect(reportSection).toBeTruthy();
    expect(reportSection.textContent).toContain('1 + 5 = 6');
    expect(reportSection.textContent).not.toContain(
      'Async agent launched successfully'
    );
  });

  it('loads local file:// SVG and PNG items via desktopBridge.readLocalFile and shows desktop-only hint in Web mode', async () => {
    const onClose = vi.fn();
    const readLocalFile = vi.fn().mockImplementation(async (filePath: string) => {
      if (filePath.endsWith('kitten.svg')) {
        return {
          ok: true,
          path: filePath,
          name: 'kitten.svg',
          mimeType: 'image/svg+xml',
          size: 64,
          textContent: '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" /></svg>',
          dataUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
        };
      }
      if (filePath.endsWith('kitten.png')) {
        return {
          ok: true,
          path: filePath,
          name: 'kitten.png',
          mimeType: 'image/png',
          size: 4096,
          dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
        };
      }
      return {
        ok: false,
        path: filePath,
        name: '',
        mimeType: '',
        size: 0,
        error: '文件不存在',
      };
    });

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
      }),
      showNotification: vi.fn(),
      setBadgeCount: vi.fn(),
      copyText: vi.fn().mockResolvedValue(true),
      requestLocalAgentConsent: vi.fn(),
      openExternal: vi.fn(),
      readLocalFile,
    } satisfies DesktopBridge;

    const svgItem = buildLocalFilePreviewItem('file:///Users/demo/kitten.svg');
    const { rerender } = render(
      <CanvasPreviewSidebar item={svgItem} onClose={onClose} />
    );

    await waitFor(() => {
      const iframe = document.querySelector(
        '[data-slot="web-preview-iframe"]'
      ) as HTMLIFrameElement | null;
      expect(iframe).toBeTruthy();
      expect(iframe?.getAttribute('srcdoc')).toContain('<circle cx="50" cy="50" r="40" />');
    });
    expect(readLocalFile).toHaveBeenCalledWith('/Users/demo/kitten.svg');
    expect(screen.getByRole('button', { name: '复制内容' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '下载' })).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: '源码' }));
    expect(document.querySelector('[data-slot="shiki-code-block"]')).toBeTruthy();

    const pngItem = buildLocalFilePreviewItem('file:///Users/demo/kitten.png');
    rerender(<CanvasPreviewSidebar item={pngItem} onClose={onClose} />);

    await waitFor(() => {
      const img = screen.getByRole('img', { name: 'kitten.png' });
      expect(img.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=');
    });
    expect(readLocalFile).toHaveBeenCalledWith('/Users/demo/kitten.png');

    delete window.chatbotDesktop;
    const browserFallbackItem = buildLocalFilePreviewItem(
      'file:///Users/demo/web-only.png'
    );
    rerender(
      <CanvasPreviewSidebar item={browserFallbackItem} onClose={onClose} />
    );

    await waitFor(() => {
      expect(screen.getByText('本地文件预览仅支持在桌面端打开')).toBeTruthy();
    });
  });

  it('opens a local file preview tab when clicking a file inside kind: file-tree or SubagentPreviewPanel', async () => {
    const readLocalFile = vi.fn().mockResolvedValue({
      ok: true,
      path: '/Users/demo/kitten.svg',
      name: 'kitten.svg',
      mimeType: 'image/svg+xml',
      size: 48,
      textContent: '<svg><rect width="20" height="20" /></svg>',
      dataUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
    });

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
      }),
      showNotification: vi.fn(),
      setBadgeCount: vi.fn(),
      copyText: vi.fn().mockResolvedValue(true),
      requestLocalAgentConsent: vi.fn(),
      openExternal: vi.fn(),
      readLocalFile,
    } satisfies DesktopBridge;

    const fileTreeItem: PreviewItem = {
      kind: 'file-tree',
      id: 'tree-local-1',
      title: '生成文件',
      files: [
        {
          path: '/Users/demo/kitten.svg',
          additions: 15,
          deletions: 0,
          status: 'added',
        },
      ],
    };

    const subagentItem: PreviewItem = {
      kind: 'subagent',
      id: 'subagent-local-1',
      title: '生成图标',
      messageId: 'm-sub-1',
      groupId: 'grp-1',
      toolCallId: 'tc-sub-1',
      role: 'Designer',
      status: 'completed',
      steps: [
        {
          type: 'tool-call',
          toolCallId: 'child-write-1',
          toolName: 'Write',
          argsText: JSON.stringify({
            file_path: '/Users/demo/kitten.svg',
            content: '<svg><rect width="20" height="20" /></svg>',
          }),
          result: 'ok',
          parentCallId: 'tc-sub-1',
        },
      ],
      result: '已生成图标文件。',
    };

    function SidebarWorkspace() {
      const preview = usePreview();
      return (
        <div>
          <button
            type="button"
            onClick={() => preview.openPreview(fileTreeItem, { preview: false })}
          >
            打开文件树
          </button>
          <button
            type="button"
            onClick={() => preview.openPreview(subagentItem, { preview: false })}
          >
            打开子代理
          </button>
          <CanvasPreviewSidebar
            isOpen={preview.isOpen}
            scopeId={preview.scopeId}
            tabs={preview.tabs}
            activeTabId={preview.activeTabId}
            onSelectTab={preview.selectTab}
            onCloseTab={preview.closeTab}
            onClose={preview.closePanel}
          />
        </div>
      );
    }

    render(
      <PreviewProvider>
        <SidebarWorkspace />
      </PreviewProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: '打开文件树' }));
    const fileBtn = screen.getByRole('button', { name: /kitten\.svg/ });
    fireEvent.click(fileBtn);

    const tablist = screen.getByRole('tablist', { name: '预览标签页' });
    expect(within(tablist).getByRole('tab', { name: 'kitten.svg' })).toBeTruthy();

    await waitFor(() => {
      const iframe = document.querySelector(
        '[data-slot="web-preview-iframe"]'
      ) as HTMLIFrameElement | null;
      expect(iframe).toBeTruthy();
      expect(iframe?.getAttribute('srcdoc')).toContain(
        '<rect width="20" height="20" />'
      );
    });

    // Switch to SubagentPreviewPanel, close kitten.svg tab, then click kitten.svg inside SubagentPreviewPanel FileTree
    fireEvent.click(screen.getByRole('button', { name: '关闭标签 kitten.svg' }));
    fireEvent.click(screen.getByRole('button', { name: '打开子代理' }));
    const subagentFiles = document.querySelector(
      '[data-slot="subagent-preview-files"]'
    ) as HTMLElement;
    expect(subagentFiles).toBeTruthy();
    fireEvent.click(
      within(subagentFiles).getByRole('button', { name: /kitten\.svg/ })
    );
    expect(within(tablist).getByRole('tab', { name: 'kitten.svg' })).toBeTruthy();
    await waitFor(() => {
      const iframe = document.querySelector(
        '[data-slot="web-preview-iframe"]'
      ) as HTMLIFrameElement | null;
      expect(iframe).toBeTruthy();
      expect(iframe?.getAttribute('srcdoc')).toContain(
        '<rect width="20" height="20" />'
      );
    });
  });

  it('resolves relative local file preview items via daemon workdir (including repeated-basename fallback) without calling fetch', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const readLocalFile = vi.fn(async (targetPath: string) => {
      if (targetPath === '/Users/apple/work/mofang-server/docs/crm-backend-design.md') {
        return {
          ok: true,
          path: targetPath,
          name: 'crm-backend-design.md',
          mimeType: 'text/markdown',
          size: 42,
          textContent: '# CRM 后端设计方案 v1.1\n\n独立 task 服务设计。',
        };
      }
      return {
        ok: false,
        path: targetPath,
        name: 'crm-backend-design.md',
        mimeType: '',
        size: 0,
        error: '文件不存在',
      };
    });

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
      }),
      showNotification: vi.fn(),
      setBadgeCount: vi.fn(),
      copyText: vi.fn().mockResolvedValue(true),
      requestLocalAgentConsent: vi.fn(),
      openExternal: vi.fn(),
      readLocalFile,
      daemon: {
        getStatus: vi.fn().mockResolvedValue({
          state: 'running',
          binaryPath: '/usr/local/bin/chatbot-daemon',
          binaryFound: true,
          configPath: '/Users/apple/.chatbot-daemon/config.json',
          configured: true,
          serverUrl: 'https://bot.550max.com',
          ownerUserId: 'u-1',
          pid: 123,
          workdir: '/Users/apple/work/mofang-server',
          lastError: null,
          recentLogs: [],
          detectedClis: ['claude'],
        }),
        configureAndStart: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
        restart: vi.fn(),
        probe: vi.fn(),
        syncAccount: vi.fn(),
        onStatusChange: vi.fn(() => () => undefined),
      },
    } satisfies DesktopBridge;

    const relativeItem: PreviewItem = {
      kind: 'file',
      id: 'local-file-crm',
      title: 'CRM 后端设计方案 v1.1',
      url: 'mofang-server/docs/crm-backend-design.md',
      mimeType: 'text/markdown',
    };

    const { unmount } = render(
      <CanvasPreviewSidebar item={relativeItem} onClose={vi.fn()} />
    );

    await waitFor(() => {
      expect(screen.getByText('独立 task 服务设计。')).toBeTruthy();
    });
    expect(readLocalFile).toHaveBeenNthCalledWith(
      1,
      '/Users/apple/work/mofang-server/mofang-server/docs/crm-backend-design.md'
    );
    expect(readLocalFile).toHaveBeenNthCalledWith(
      2,
      '/Users/apple/work/mofang-server/docs/crm-backend-design.md'
    );
    expect(fetchSpy).not.toHaveBeenCalled();

    // Without daemon workdir, shows actionable error and never calls fetch()
    unmount();
    window.chatbotDesktop = {
      ...window.chatbotDesktop,
      daemon: undefined,
    };
    render(<CanvasPreviewSidebar item={relativeItem} onClose={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getByText(/无法定位相对路径本地文件/)).toBeTruthy();
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
