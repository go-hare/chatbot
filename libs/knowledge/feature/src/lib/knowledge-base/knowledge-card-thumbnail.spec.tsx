import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useKnowledgeStore } from '@chatbot/knowledge-data-access';
import type { HumanSender, KnowledgeFile } from '@chatbot/shared-util-domain';
import {
  classifyKnowledgePreviewKind,
  clearKnowledgeThumbnailCaches,
  KnowledgeCardThumbnail,
} from './knowledge-card-thumbnail';

const { getDocumentMock, globalWorkerOptions } = vi.hoisted(() => ({
  getDocumentMock: vi.fn(),
  globalWorkerOptions: { workerSrc: '' },
}));

vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: globalWorkerOptions,
  getDocument: getDocumentMock,
}));

const UPLOADER: HumanSender = {
  kind: 'human',
  id: 'human-self',
  name: '林深',
  isSelf: true,
};

function makeFile(
  overrides: Partial<KnowledgeFile> & { readonly name: string }
): KnowledgeFile {
  return {
    id: `kb-${overrides.name}`,
    groupId: 'grp-test',
    bytes: 1024,
    mimeType: 'application/octet-stream',
    uploadedBy: UPLOADER,
    uploadedAt: '2026-12-09T09:00:00.000Z',
    ...overrides,
  };
}

function createMockPdfTask(options?: {
  readonly numPages?: number;
  readonly pageWidth?: number;
  readonly pageHeight?: number;
}) {
  const numPages = options?.numPages ?? 2;
  const pageWidth = options?.pageWidth ?? 600;
  const pageHeight = options?.pageHeight ?? 800;

  const page = {
    getViewport: vi.fn(({ scale }: { scale: number }) => ({
      width: pageWidth * scale,
      height: pageHeight * scale,
    })),
    render: vi.fn(() => ({
      promise: Promise.resolve(),
      cancel: vi.fn(),
    })),
  };

  const doc = {
    numPages,
    getPage: vi.fn().mockResolvedValue(page),
  };

  const loadingTask = {
    promise: Promise.resolve(doc),
    destroy: vi.fn().mockResolvedValue(undefined),
  };

  return { page, doc, loadingTask };
}

function mockCanvasForPdf(dataUrl = 'data:image/png;base64,MOCK_PDF_THUMB') {
  const fillRect = vi.fn();
  const context = {
    fillStyle: '',
    fillRect,
  } as unknown as CanvasRenderingContext2D;

  const getContextSpy = vi
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue(context);
  const toDataUrlSpy = vi
    .spyOn(HTMLCanvasElement.prototype, 'toDataURL')
    .mockReturnValue(dataUrl);

  return { context, fillRect, getContextSpy, toDataUrlSpy };
}

describe('classifyKnowledgePreviewKind', () => {
  it('returns fallback when file has no url', () => {
    expect(
      classifyKnowledgePreviewKind(
        makeFile({ name: 'diagram.png', mimeType: 'image/png' })
      )
    ).toBe('fallback');
    expect(
      classifyKnowledgePreviewKind(
        makeFile({ name: 'spec.pdf', mimeType: 'application/pdf' })
      )
    ).toBe('fallback');
    expect(
      classifyKnowledgePreviewKind(
        makeFile({ name: 'readme.md', mimeType: 'text/markdown' })
      )
    ).toBe('fallback');
  });

  it('classifies images, pdfs, text/code, videos, and binaries accurately', () => {
    expect(
      classifyKnowledgePreviewKind(
        makeFile({
          name: 'photo.webp',
          mimeType: 'application/octet-stream',
          url: '/api/files/photo.webp',
        })
      )
    ).toBe('image');
    expect(
      classifyKnowledgePreviewKind(
        makeFile({
          name: 'avatar',
          mimeType: 'image/png',
          url: '/api/files/avatar',
        })
      )
    ).toBe('image');

    expect(
      classifyKnowledgePreviewKind(
        makeFile({
          name: 'protocol.pdf',
          mimeType: 'application/octet-stream',
          url: '/api/files/protocol.pdf',
        })
      )
    ).toBe('pdf');
    expect(
      classifyKnowledgePreviewKind(
        makeFile({
          name: 'report',
          mimeType: 'application/pdf',
          url: '/api/files/report',
        })
      )
    ).toBe('pdf');

    expect(
      classifyKnowledgePreviewKind(
        makeFile({
          name: 'notes.md',
          mimeType: 'text/markdown; charset=utf-8',
          url: '/api/files/notes.md',
        })
      )
    ).toBe('text');
    expect(
      classifyKnowledgePreviewKind(
        makeFile({
          name: 'tokens.json',
          mimeType: 'application/json',
          url: '/api/files/tokens.json',
        })
      )
    ).toBe('text');
    expect(
      classifyKnowledgePreviewKind(
        makeFile({
          name: 'server.go',
          mimeType: 'application/octet-stream',
          url: '/api/files/server.go',
        })
      )
    ).toBe('text');
    expect(
      classifyKnowledgePreviewKind(
        makeFile({
          name: 'schema',
          mimeType: 'application/sql',
          url: '/api/files/schema',
        })
      )
    ).toBe('text');

    expect(
      classifyKnowledgePreviewKind(
        makeFile({
          name: 'demo.mp4',
          mimeType: 'video/mp4',
          url: '/api/files/demo.mp4',
        })
      )
    ).toBe('video');
    expect(
      classifyKnowledgePreviewKind(
        makeFile({
          name: 'clip.mov',
          mimeType: 'application/octet-stream',
          url: '/api/files/clip.mov',
        })
      )
    ).toBe('video');

    expect(
      classifyKnowledgePreviewKind(
        makeFile({
          name: 'archive.zip',
          mimeType: 'application/zip',
          url: '/api/files/archive.zip',
        })
      )
    ).toBe('fallback');
    expect(
      classifyKnowledgePreviewKind(
        makeFile({
          name: 'proposal.docx',
          mimeType:
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          url: '/api/files/proposal.docx',
        })
      )
    ).toBe('fallback');
  });
});

describe('KnowledgeCardThumbnail', () => {
  beforeEach(() => {
    clearKnowledgeThumbnailCaches();
    getDocumentMock.mockReset();
    globalWorkerOptions.workerSrc = '';
  });

  afterEach(() => {
    cleanup();
    clearKnowledgeThumbnailCaches();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('renders image thumbnail and falls back to FileTypeBadge on load error', () => {
    const file = makeFile({
      name: 'diagram.png',
      mimeType: 'image/png',
      url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    });

    render(<KnowledgeCardThumbnail file={file} />);

    const img = screen.getByRole('img', { name: 'diagram.png' });
    expect(img).toHaveAttribute('src', file.url);

    fireEvent.error(img);
    expect(screen.queryByRole('img', { name: 'diagram.png' })).toBeNull();
    expect(screen.getByText('IMG')).toBeTruthy();
  });

  it('renders PDF page 1 thumbnail via pdfjs-dist, destroys loadingTask, and shows PDF corner badge', async () => {
    const { page, loadingTask } = createMockPdfTask();
    getDocumentMock.mockReturnValue(loadingTask);
    const { fillRect } = mockCanvasForPdf();

    const pdfBytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52]);
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(pdfBytes, {
        status: 200,
        headers: { 'Content-Type': 'application/pdf' },
      })
    );

    const file = makeFile({
      name: 'protocol-v2.pdf',
      mimeType: 'application/pdf',
      url: '/api/files/protocol-v2.pdf',
    });

    render(<KnowledgeCardThumbnail file={file} />);

    const thumb = await screen.findByRole('img', {
      name: 'protocol-v2.pdf 首页预览',
    });
    expect(thumb).toHaveAttribute('src', 'data:image/png;base64,MOCK_PDF_THUMB');
    expect(thumb).toHaveAttribute('data-slot', 'kb-pdf-thumbnail');

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/files/protocol-v2.pdf',
      expect.objectContaining({
        credentials: 'include',
        signal: expect.any(AbortSignal),
      })
    );
    expect(globalWorkerOptions.workerSrc).toContain('pdf.worker.min.mjs');
    expect(page.render).toHaveBeenCalledWith(
      expect.objectContaining({
        canvas: expect.any(HTMLCanvasElement),
        viewport: expect.objectContaining({ width: 360 }),
      })
    );
    expect(fillRect).toHaveBeenCalled();
    expect(loadingTask.destroy).toHaveBeenCalledTimes(1);

    const badge = screen.getByText('PDF');
    expect(badge).toHaveAttribute('data-file-ext-badge', 'PDF');
  });

  it('decodes local PDF data URL directly without fetch and falls back cleanly on PDF error', async () => {
    const { loadingTask } = createMockPdfTask();
    getDocumentMock.mockReturnValueOnce(loadingTask);
    mockCanvasForPdf('data:image/png;base64,LOCAL_PDF_THUMB');

    const fetchMock = vi.spyOn(globalThis, 'fetch');

    const localPdf = makeFile({
      name: 'local.pdf',
      mimeType: 'application/pdf',
      url: 'data:application/pdf;base64,JVBERi0xLjQ=',
    });

    const { unmount } = render(<KnowledgeCardThumbnail file={localPdf} />);

    const thumb = await screen.findByRole('img', { name: 'local.pdf 首页预览' });
    expect(thumb).toHaveAttribute('src', 'data:image/png;base64,LOCAL_PDF_THUMB');
    expect(fetchMock).not.toHaveBeenCalled();
    unmount();

    const failingDestroy = vi.fn().mockResolvedValue(undefined);
    getDocumentMock.mockImplementationOnce(() => ({
      promise: Promise.reject(new Error('corrupt pdf')),
      destroy: failingDestroy,
    }));

    const brokenPdf = makeFile({
      name: 'broken.pdf',
      mimeType: 'application/pdf',
      url: `data:application/pdf;base64,${btoa('%PDF-1.4\nbroken')}`,
    });

    render(<KnowledgeCardThumbnail file={brokenPdf} />);

    await waitFor(() => {
      expect(failingDestroy).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByRole('img', { name: 'broken.pdf 首页预览' })).toBeNull();
    expect(screen.getByText('PDF')).toBeTruthy();
  });

  it('renders pretty-printed JSON and UTF-8 Markdown data URLs as miniature document sheets', async () => {
    const jsonFile = makeFile({
      name: 'tokens.json',
      mimeType: 'application/json',
      url: 'data:application/json;charset=utf-8,%7B%22surface%22%3A%22%23f5f5f7%22%2C%22ink%22%3A%22%23111%22%7D',
    });

    const { container, unmount } = render(
      <KnowledgeCardThumbnail file={jsonFile} />
    );

    await waitFor(() => {
      expect(container.querySelector('[data-slot="kb-text-thumbnail"]')).not.toBeNull();
    });
    const jsonPre = container.querySelector('[data-slot="kb-text-thumbnail"] pre');
    expect(jsonPre?.textContent).toContain('"surface": "#f5f5f7"');
    expect(jsonPre?.textContent).toContain('\n  "ink": "#111"');
    expect(jsonPre?.className).toContain('font-mono');
    expect(screen.getByText('JSON')).toHaveAttribute('data-file-ext-badge', 'JSON');
    unmount();

    const utf8Base64 = btoa(
      String.fromCharCode(...new TextEncoder().encode('# 架构规范\n\n多 Agent 协议'))
    );
    const mdFile = makeFile({
      name: 'spec.md',
      mimeType: 'text/markdown',
      url: `data:text/markdown;base64,${utf8Base64}`,
    });

    const mdRender = render(<KnowledgeCardThumbnail file={mdFile} />);
    await waitFor(() => {
      expect(
        mdRender.container.querySelector('[data-slot="kb-text-thumbnail"]')
      ).not.toBeNull();
    });
    const mdPre = mdRender.container.querySelector(
      '[data-slot="kb-text-thumbnail"] pre'
    );
    expect(mdPre?.textContent).toContain('# 架构规范');
    expect(mdPre?.textContent).toContain('多 Agent 协议');
    expect(mdPre?.className).toContain('font-sans');
    expect(screen.getByText('MD')).toHaveAttribute('data-file-ext-badge', 'MD');
  });

  it('streams at most 8 KB for remote text files and clamps preview to 12 lines', async () => {
    const lines = Array.from({ length: 20 }, (_, i) => `line-${i + 1}`);
    const bodyText = lines.join('\n');
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(bodyText, {
        status: 200,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      })
    );

    const file = makeFile({
      name: 'server.ts',
      mimeType: 'application/typescript',
      url: '/api/files/server.ts',
    });

    const { container } = render(<KnowledgeCardThumbnail file={file} />);

    await waitFor(() => {
      expect(
        container.querySelector('[data-slot="kb-text-thumbnail"]')
      ).not.toBeNull();
    });

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/files/server.ts',
      expect.objectContaining({
        credentials: 'include',
        signal: expect.any(AbortSignal),
      })
    );

    const pre = container.querySelector('[data-slot="kb-text-thumbnail"] pre');
    expect(pre?.textContent).toContain('line-1');
    expect(pre?.textContent).toContain('line-12');
    expect(pre?.textContent).not.toContain('line-13');
    expect(pre?.className).toContain('font-mono');
    expect(screen.getByText('TS')).toHaveAttribute('data-file-ext-badge', 'TS');
  });

  it('renders video preview with corner badge and falls back to FileTypeBadge on error', () => {
    const file = makeFile({
      name: 'walkthrough.mp4',
      mimeType: 'video/mp4',
      url: '/api/files/walkthrough.mp4',
    });

    const { container } = render(<KnowledgeCardThumbnail file={file} />);

    const video = container.querySelector(
      'video[data-slot="kb-video-thumbnail"]'
    ) as HTMLVideoElement | null;
    expect(video).not.toBeNull();
    expect(video).toHaveAttribute('src', '/api/files/walkthrough.mp4');
    expect(video).toHaveAttribute('preload', 'metadata');
    expect(video?.muted).toBe(true);
    expect(screen.getByText('MP4')).toHaveAttribute('data-file-ext-badge', 'MP4');

    if (video) {
      fireEvent.error(video);
    }
    expect(
      container.querySelector('video[data-slot="kb-video-thumbnail"]')
    ).toBeNull();
    expect(screen.getByText('MP4')).toBeTruthy();
  });

  it('renders centered FileTypeBadge for binary files without fetching', () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    const file = makeFile({
      name: 'release-bundle.zip',
      mimeType: 'application/zip',
      url: '/api/files/release-bundle.zip',
    });

    render(<KnowledgeCardThumbnail file={file} />);

    expect(screen.getByText('ZIP')).toHaveAttribute('data-file-ext-badge', 'ZIP');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('waits for IntersectionObserver before fetching and aborts in-flight fetch on unmount', async () => {
    let observerCallback: IntersectionObserverCallback | null = null;
    const disconnectSpy = vi.fn();
    class MockIntersectionObserver {
      constructor(cb: IntersectionObserverCallback) {
        observerCallback = cb;
      }
      observe() {
        // tracked via callback trigger
      }
      unobserve() {
        // no-op
      }
      disconnect = disconnectSpy;
    }
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);

    let capturedSignal: AbortSignal | undefined;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(
      (_input, init) => {
        capturedSignal = init?.signal ?? undefined;
        return new Promise<Response>(() => {
          // intentionally pending to test abort on unmount
        });
      }
    );

    const file = makeFile({
      name: 'lazy-doc.txt',
      mimeType: 'text/plain',
      url: '/api/files/lazy-doc.txt',
    });

    const { unmount } = render(<KnowledgeCardThumbnail file={file} />);
    expect(fetchMock).not.toHaveBeenCalled();

    act(() => {
      observerCallback?.(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver
      );
    });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
    expect(disconnectSpy).toHaveBeenCalled();
    expect(capturedSignal?.aborted).toBe(false);

    unmount();
    expect(capturedSignal?.aborted).toBe(true);
  });

  it('deduplicates concurrent loads and serves cached previews on remount', async () => {
    const { loadingTask } = createMockPdfTask();
    getDocumentMock.mockReturnValue(loadingTask);
    mockCanvasForPdf('data:image/png;base64,CACHED_PDF_THUMB');

    const pdfBytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52]);
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(pdfBytes, {
        status: 200,
        headers: { 'Content-Type': 'application/pdf' },
      })
    );

    const sharedPdf = makeFile({
      name: 'shared.pdf',
      mimeType: 'application/pdf',
      url: '/api/files/shared.pdf',
    });

    const firstRender = render(
      <>
        <KnowledgeCardThumbnail file={sharedPdf} />
        <KnowledgeCardThumbnail file={sharedPdf} />
      </>
    );

    await waitFor(() => {
      expect(
        screen.getAllByRole('img', { name: 'shared.pdf 首页预览' })
      ).toHaveLength(2);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    firstRender.unmount();

    // Remount serves synchronously from cache without any new fetch.
    render(<KnowledgeCardThumbnail file={sharedPdf} />);
    expect(
      screen.getByRole('img', { name: 'shared.pdf 首页预览' })
    ).toHaveAttribute('src', 'data:image/png;base64,CACHED_PDF_THUMB');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('falls back to FileTypeBadge when canvas export returns empty data URL or remote text fails', async () => {
    const { loadingTask } = createMockPdfTask();
    getDocumentMock.mockReturnValueOnce(loadingTask);
    mockCanvasForPdf('data:,');

    const emptyCanvasPdf = makeFile({
      name: 'empty-canvas.pdf',
      mimeType: 'application/pdf',
      url: `data:application/pdf;base64,${btoa('%PDF-1.4\nempty')}`,
    });

    const { unmount } = render(<KnowledgeCardThumbnail file={emptyCanvasPdf} />);
    await waitFor(() => {
      expect(loadingTask.destroy).toHaveBeenCalledTimes(1);
    });
    expect(
      screen.queryByRole('img', { name: 'empty-canvas.pdf 首页预览' })
    ).toBeNull();
    expect(screen.getByText('PDF')).toBeTruthy();
    unmount();

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('Server Error', { status: 500 })
    );

    const failedTextFile = makeFile({
      name: 'failed-notes.md',
      mimeType: 'text/markdown',
      url: '/api/files/failed-notes.md',
    });

    const { container } = render(<KnowledgeCardThumbnail file={failedTextFile} />);
    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    });
    expect(
      container.querySelector('[data-slot="kb-text-thumbnail"]')
    ).toBeNull();
    expect(screen.getByText('MD')).toBeTruthy();
  });

  it('clears cached thumbnails when useKnowledgeStore resets for cross-account isolation', async () => {
    const accountAPdfTask = createMockPdfTask();
    const accountBPdfTask = createMockPdfTask();
    getDocumentMock
      .mockReturnValueOnce(accountAPdfTask.loadingTask)
      .mockReturnValueOnce(accountBPdfTask.loadingTask);
    const { toDataUrlSpy } = mockCanvasForPdf(
      'data:image/png;base64,ACCOUNT_A_THUMB'
    );

    const pdfBytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52]);
    const pdfFile = makeFile({
      name: 'confidential.pdf',
      mimeType: 'application/pdf',
      url: '/api/files/confidential.pdf',
    });
    const textFile = makeFile({
      name: 'notes.txt',
      mimeType: 'text/plain',
      url: '/api/files/notes.txt',
    });

    useKnowledgeStore.getState().hydrateKnowledge({
      'grp-test': [pdfFile, textFile],
    });

    let currentAccount: 'A' | 'B' = 'A';
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) => {
        const requestUrl = String(input);
        if (requestUrl === '/api/files/confidential.pdf') {
          return new Response(pdfBytes, {
            status: 200,
            headers: { 'Content-Type': 'application/pdf' },
          });
        }
        return new Response(
          currentAccount === 'A' ? 'account-a-secret' : 'account-b-public',
          {
            status: 200,
            headers: { 'Content-Type': 'text/plain' },
          }
        );
      });

    const firstRender = render(
      <>
        <KnowledgeCardThumbnail file={pdfFile} />
        <KnowledgeCardThumbnail file={textFile} />
      </>
    );

    expect(
      await screen.findByRole('img', { name: 'confidential.pdf 首页预览' })
    ).toHaveAttribute('src', 'data:image/png;base64,ACCOUNT_A_THUMB');
    await waitFor(() => {
      expect(
        firstRender.container.querySelector('[data-slot="kb-text-thumbnail"] pre')
          ?.textContent
      ).toContain('account-a-secret');
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    firstRender.unmount();

    act(() => {
      useKnowledgeStore.getState().resetKnowledgeStore();
    });
    currentAccount = 'B';
    toDataUrlSpy.mockReturnValue('data:image/png;base64,ACCOUNT_B_THUMB');

    const secondRender = render(
      <>
        <KnowledgeCardThumbnail file={pdfFile} />
        <KnowledgeCardThumbnail file={textFile} />
      </>
    );

    expect(
      screen.queryByRole('img', { name: 'confidential.pdf 首页预览' })
    ).toBeNull();
    expect(
      secondRender.container.querySelector('[data-slot="kb-text-thumbnail"]')
    ).toBeNull();

    expect(
      await screen.findByRole('img', { name: 'confidential.pdf 首页预览' })
    ).toHaveAttribute('src', 'data:image/png;base64,ACCOUNT_B_THUMB');
    await waitFor(() => {
      expect(
        secondRender.container.querySelector('[data-slot="kb-text-thumbnail"] pre')
          ?.textContent
      ).toContain('account-b-public');
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('bounds concurrent PDF renders to at most 2 simultaneous tasks', async () => {
    mockCanvasForPdf('data:image/png;base64,CONCURRENT_PDF_THUMB');

    let activeRenders = 0;
    let maxConcurrentRenders = 0;
    let startedCount = 0;
    const renderResolvers: Array<() => void> = [];

    getDocumentMock.mockImplementation(() => {
      const page = {
        getViewport: vi.fn(({ scale }: { scale: number }) => ({
          width: 600 * scale,
          height: 800 * scale,
        })),
        render: vi.fn(() => {
          startedCount += 1;
          activeRenders += 1;
          maxConcurrentRenders = Math.max(maxConcurrentRenders, activeRenders);
          const promise = new Promise<void>((resolve) => {
            renderResolvers.push(() => {
              activeRenders -= 1;
              resolve();
            });
          });
          return {
            promise,
            cancel: vi.fn(),
          };
        }),
        cleanup: vi.fn(),
      };
      const doc = {
        numPages: 1,
        getPage: vi.fn().mockResolvedValue(page),
      };
      return {
        promise: Promise.resolve(doc),
        destroy: vi.fn().mockResolvedValue(undefined),
      };
    });

    const files = [1, 2, 3, 4].map((index) =>
      makeFile({
        name: `doc-${index}.pdf`,
        mimeType: 'application/pdf',
        url: `data:application/pdf;base64,${btoa(`%PDF-1.4\ndoc-${index}`)}`,
      })
    );

    render(
      <>
        {files.map((file) => (
          <KnowledgeCardThumbnail key={file.id} file={file} />
        ))}
      </>
    );

    await waitFor(() => {
      expect(startedCount).toBe(2);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(startedCount).toBe(2);
    expect(activeRenders).toBe(2);
    expect(maxConcurrentRenders).toBe(2);

    act(() => {
      renderResolvers[0]?.();
    });
    await waitFor(() => {
      expect(startedCount).toBe(3);
    });
    expect(maxConcurrentRenders).toBe(2);

    act(() => {
      renderResolvers[1]?.();
    });
    await waitFor(() => {
      expect(startedCount).toBe(4);
    });
    expect(maxConcurrentRenders).toBe(2);

    act(() => {
      renderResolvers[2]?.();
      renderResolvers[3]?.();
    });

    await waitFor(() => {
      expect(screen.getAllByRole('img')).toHaveLength(4);
    });
    expect(maxConcurrentRenders).toBe(2);
    expect(activeRenders).toBe(0);
  });

  it('cancels active PDF renderTask and destroys loadingTask when aborted mid-render', async () => {
    mockCanvasForPdf('data:image/png;base64,ABORTED_PDF_THUMB');

    const cancelSpy = vi.fn();
    const cleanupSpy = vi.fn();
    const destroySpy = vi.fn().mockResolvedValue(undefined);
    const renderSpy = vi.fn(() => ({
      promise: new Promise<void>(() => {
        // intentionally pending to test mid-render abort
      }),
      cancel: cancelSpy,
    }));

    const page = {
      getViewport: vi.fn(({ scale }: { scale: number }) => ({
        width: 600 * scale,
        height: 800 * scale,
      })),
      render: renderSpy,
      cleanup: cleanupSpy,
    };
    const doc = {
      numPages: 1,
      getPage: vi.fn().mockResolvedValue(page),
    };
    getDocumentMock.mockReturnValueOnce({
      promise: Promise.resolve(doc),
      destroy: destroySpy,
    });

    const pdfFile = makeFile({
      name: 'slow-render.pdf',
      mimeType: 'application/pdf',
      url: `data:application/pdf;base64,${btoa('%PDF-1.4\nslow-render')}`,
    });

    const { unmount } = render(<KnowledgeCardThumbnail file={pdfFile} />);

    await waitFor(() => {
      expect(renderSpy).toHaveBeenCalledTimes(1);
    });
    expect(cancelSpy).not.toHaveBeenCalled();
    expect(destroySpy).not.toHaveBeenCalled();

    unmount();

    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(destroySpy).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(cleanupSpy).toHaveBeenCalledTimes(1);
    });
  });

  it('gates video element mounting behind IntersectionObserver', () => {
    let observerCallback: IntersectionObserverCallback | null = null;
    const disconnectSpy = vi.fn();
    class MockIntersectionObserver {
      constructor(cb: IntersectionObserverCallback) {
        observerCallback = cb;
      }
      observe() {
        // tracked via callback trigger
      }
      unobserve() {
        // no-op
      }
      disconnect = disconnectSpy;
    }
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);

    const videoFile = makeFile({
      name: 'lazy-clip.mp4',
      mimeType: 'video/mp4',
      url: '/api/files/lazy-clip.mp4',
    });

    const { container } = render(<KnowledgeCardThumbnail file={videoFile} />);

    expect(
      container.querySelector('video[data-slot="kb-video-thumbnail"]')
    ).toBeNull();
    expect(screen.getByText('MP4')).toBeTruthy();

    act(() => {
      observerCallback?.(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver
      );
    });

    const video = container.querySelector(
      'video[data-slot="kb-video-thumbnail"]'
    ) as HTMLVideoElement | null;
    expect(video).not.toBeNull();
    expect(video).toHaveAttribute('src', '/api/files/lazy-clip.mp4');
    expect(disconnectSpy).toHaveBeenCalled();
  });
});
