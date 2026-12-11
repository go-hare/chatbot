import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PdfPreviewViewer,
  decodeDataUrlToBytes,
} from './pdf-preview-viewer';

const { getDocumentMock, globalWorkerOptions } = vi.hoisted(() => ({
  getDocumentMock: vi.fn(),
  globalWorkerOptions: { workerSrc: '' },
}));

vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: globalWorkerOptions,
  getDocument: getDocumentMock,
}));

interface MockPage {
  readonly getViewport: ReturnType<typeof vi.fn>;
  readonly render: ReturnType<typeof vi.fn>;
  readonly cancelRender: ReturnType<typeof vi.fn>;
}

function createMockPdfDocument(numPages = 2) {
  const pages: MockPage[] = Array.from({ length: numPages }, () => {
    const cancelRender = vi.fn();
    return {
      cancelRender,
      getViewport: vi.fn(({ scale }: { scale: number }) => ({
        width: 600 * scale,
        height: 800 * scale,
      })),
      render: vi.fn(() => ({
        promise: Promise.resolve(),
        cancel: cancelRender,
      })),
    };
  });

  const destroy = vi.fn().mockResolvedValue(undefined);
  const doc = {
    numPages,
    getPage: vi.fn((pageNumber: number) =>
      Promise.resolve(pages[pageNumber - 1])
    ),
    destroy,
  };

  const loadingTask = {
    promise: Promise.resolve(doc),
    destroy: vi.fn().mockResolvedValue(undefined),
  };

  return { doc, pages, loadingTask, destroy };
}

describe('decodeDataUrlToBytes', () => {
  it('decodes base64 PDF data URLs into Uint8Array bytes', () => {
    const bytes = decodeDataUrlToBytes('data:application/pdf;base64,JVBERi0xLjQ=');
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(new TextDecoder().decode(bytes ?? undefined)).toBe('%PDF-1.4');
  });

  it('decodes URL-encoded non-base64 data URLs into bytes', () => {
    const bytes = decodeDataUrlToBytes('data:application/pdf,%25PDF-1.4');
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(new TextDecoder().decode(bytes ?? undefined)).toBe('%PDF-1.4');
  });

  it('returns null for non-data URLs and invalid base64 payloads', () => {
    expect(decodeDataUrlToBytes('https://example.test/manual.pdf')).toBeNull();
    expect(decodeDataUrlToBytes('/api/files/manual.pdf')).toBeNull();
    expect(
      decodeDataUrlToBytes('data:application/pdf;base64,%%%invalid%%%')
    ).toBeNull();
  });
});

describe('PdfPreviewViewer', () => {
  beforeEach(() => {
    getDocumentMock.mockReset();
    globalWorkerOptions.workerSrc = '';
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('fetches PDF with include credentials, renders canvas pages without iframe, and supports zoom and page controls', async () => {
    const { pages, loadingTask } = createMockPdfDocument(2);
    getDocumentMock.mockReturnValue(loadingTask);

    const pdfBytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52]);
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(pdfBytes, {
        status: 200,
        headers: { 'Content-Type': 'application/pdf' },
      })
    );

    const { unmount } = render(
      <PdfPreviewViewer src="/api/files/manual.pdf" title="manual.pdf" />
    );

    expect(screen.getByText('正在加载 PDF 文档...')).toBeTruthy();

    await waitFor(() => {
      expect(screen.getByText('1 / 2 页')).toBeTruthy();
    });

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/files/manual.pdf',
      expect.objectContaining({
        credentials: 'include',
        signal: expect.any(AbortSignal),
      })
    );
    expect(globalWorkerOptions.workerSrc).toContain('pdf.worker.min.mjs');
    expect(getDocumentMock).toHaveBeenCalledWith({
      data: expect.any(Uint8Array),
    });

    const viewer = document.querySelector('[data-slot="preview-pdf-viewer"]');
    expect(viewer?.getAttribute('data-pdf-src')).toBe('/api/files/manual.pdf');
    expect(document.querySelector('iframe')).toBeNull();

    await waitFor(() => {
      const canvases = document.querySelectorAll('canvas');
      expect(canvases.length).toBe(2);
      expect(pages[0].render).toHaveBeenCalled();
      expect(pages[1].render).toHaveBeenCalled();
    });

    expect(screen.getByText('100%')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '放大' }));
    expect(screen.getByText('125%')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '缩小' }));
    expect(screen.getByText('100%')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '缩小' }));
    expect(screen.getByText('75%')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '重置 100%' }));
    expect(screen.getByText('100%')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    expect(screen.getByText('2 / 2 页')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '上一页' }));
    expect(screen.getByText('1 / 2 页')).toBeTruthy();

    unmount();
    expect(loadingTask.destroy).toHaveBeenCalledTimes(1);
  });

  it('decodes local data URL PDFs directly without calling fetch', async () => {
    const { loadingTask } = createMockPdfDocument(1);
    getDocumentMock.mockReturnValue(loadingTask);

    const fetchMock = vi.spyOn(globalThis, 'fetch');

    render(
      <PdfPreviewViewer
        src="data:application/pdf;base64,JVBERi0xLjQ="
        title="local.pdf"
      />
    );

    await waitFor(() => {
      expect(screen.getByText('1 / 1 页')).toBeTruthy();
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(document.querySelector('iframe')).toBeNull();
    expect(document.querySelectorAll('canvas').length).toBe(1);
  });

  it('shows friendly error state and retries loading when fetch fails', async () => {
    const { loadingTask } = createMockPdfDocument(2);
    getDocumentMock.mockReturnValue(loadingTask);

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response('Server Error', { status: 500 })
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array([37, 80, 68, 70]), {
          status: 200,
          headers: { 'Content-Type': 'application/pdf' },
        })
      );

    render(<PdfPreviewViewer src="/api/files/broken.pdf" title="broken.pdf" />);

    await waitFor(() => {
      expect(screen.getByText('PDF 文档加载失败')).toBeTruthy();
      expect(screen.getByText('HTTP 500')).toBeTruthy();
    });
    expect(document.querySelector('iframe')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '重试' }));

    await waitFor(() => {
      expect(screen.getByText('1 / 2 页')).toBeTruthy();
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
