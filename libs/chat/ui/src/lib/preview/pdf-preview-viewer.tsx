import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { cn } from '@chatbot/shared-ui';
import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  Loader2,
  RotateCcw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  RenderTask,
} from 'pdfjs-dist';

const MIN_PDF_ZOOM = 0.5;
const MAX_PDF_ZOOM = 2.5;
const PDF_ZOOM_STEP = 0.25;
const DEFAULT_CONTAINER_WIDTH = 640;
const HORIZONTAL_VIEWPORT_PADDING = 32;
const DEFAULT_PAGE_WIDTH = 595;
const DEFAULT_PAGE_HEIGHT = 842;

type PdfJsModule = typeof import('pdfjs-dist');

let pdfjsModulePromise: Promise<PdfJsModule> | null = null;

function loadPdfJs(): Promise<PdfJsModule> {
  if (!pdfjsModulePromise) {
    pdfjsModulePromise = import('pdfjs-dist')
      .then((pdfjs) => {
        if (!pdfjs.GlobalWorkerOptions.workerSrc) {
          pdfjs.GlobalWorkerOptions.workerSrc = new URL(
            'pdfjs-dist/build/pdf.worker.min.mjs',
            import.meta.url
          ).toString();
        }
        return pdfjs;
      })
      .catch((error: unknown) => {
        pdfjsModulePromise = null;
        throw error;
      });
  }
  return pdfjsModulePromise;
}

export function decodeDataUrlToBytes(dataUrl: string): Uint8Array | null {
  const match = /^data:([^;,]*)(;base64)?,([\s\S]*)$/i.exec(dataUrl);
  if (!match) {
    return null;
  }
  const isBase64 = Boolean(match[2]);
  const payload = match[3] ?? '';
  try {
    if (isBase64) {
      if (typeof atob !== 'function') {
        return null;
      }
      const binary = atob(payload.replace(/\s+/g, ''));
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
      return bytes;
    }
    const decoded = decodeURIComponent(payload);
    return new Uint8Array(new TextEncoder().encode(decoded));
  } catch {
    return null;
  }
}

function isRenderingCancelledError(error: unknown): boolean {
  return (
    error instanceof Error && error.name === 'RenderingCancelledException'
  );
}

function clampZoom(nextZoom: number): number {
  return Math.min(
    MAX_PDF_ZOOM,
    Math.max(MIN_PDF_ZOOM, Math.round(nextZoom * 100) / 100)
  );
}

interface LoadedPdfDocument {
  readonly doc: PDFDocumentProxy;
  readonly numPages: number;
  readonly defaultPageWidth: number;
  readonly defaultPageHeight: number;
}

type PdfLoadState =
  | {
      readonly key: string;
      readonly status: 'ready';
      readonly pdf: LoadedPdfDocument;
    }
  | {
      readonly key: string;
      readonly status: 'error';
      readonly message: string;
    };

interface PdfPageCanvasProps {
  readonly pdfDoc: PDFDocumentProxy;
  readonly pageNumber: number;
  readonly title: string;
  readonly scale: number;
  readonly defaultWidth: number;
  readonly defaultHeight: number;
  readonly scrollContainerRef: RefObject<HTMLDivElement | null>;
  readonly onRegisterElement: (
    pageNumber: number,
    element: HTMLDivElement | null
  ) => void;
}

function PdfPageCanvas({
  pdfDoc,
  pageNumber,
  title,
  scale,
  defaultWidth,
  defaultHeight,
  scrollContainerRef,
  onRegisterElement,
}: PdfPageCanvasProps) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [shouldRender, setShouldRender] = useState<boolean>(
    () => typeof IntersectionObserver === 'undefined' || pageNumber === 1
  );
  const [intrinsicSize, setIntrinsicSize] = useState<{
    readonly width: number;
    readonly height: number;
  } | null>(null);

  const setWrapperElement = useCallback(
    (element: HTMLDivElement | null) => {
      wrapperRef.current = element;
      onRegisterElement(pageNumber, element);
    },
    [onRegisterElement, pageNumber]
  );

  useEffect(() => {
    if (shouldRender || typeof IntersectionObserver === 'undefined') {
      return;
    }
    const target = wrapperRef.current;
    if (!target) {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setShouldRender(true);
          observer.disconnect();
        }
      },
      {
        root: scrollContainerRef.current,
        rootMargin: '400px 0px',
      }
    );
    observer.observe(target);
    return () => {
      observer.disconnect();
    };
  }, [shouldRender, scrollContainerRef]);

  useEffect(() => {
    if (!shouldRender) {
      return;
    }
    let cancelled = false;
    let renderTask: RenderTask | null = null;

    void (async () => {
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) {
          return;
        }
        const canvas = canvasRef.current;
        if (!canvas) {
          return;
        }
        const viewport = page.getViewport({ scale });
        if (scale > 0 && viewport.width > 0 && viewport.height > 0) {
          const nextIntrinsicWidth = viewport.width / scale;
          const nextIntrinsicHeight = viewport.height / scale;
          setIntrinsicSize((prev) =>
            prev &&
            Math.abs(prev.width - nextIntrinsicWidth) < 0.5 &&
            Math.abs(prev.height - nextIntrinsicHeight) < 0.5
              ? prev
              : { width: nextIntrinsicWidth, height: nextIntrinsicHeight }
          );
        }

        const outputScale = Math.min(
          typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
          2
        );
        canvas.width = Math.max(1, Math.floor(viewport.width * outputScale));
        canvas.height = Math.max(1, Math.floor(viewport.height * outputScale));
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;

        renderTask = page.render({
          canvas,
          viewport,
          ...(outputScale !== 1
            ? { transform: [outputScale, 0, 0, outputScale, 0, 0] }
            : {}),
        });
        await renderTask.promise;
      } catch (error: unknown) {
        if (cancelled || isRenderingCancelledError(error)) {
          return;
        }
      }
    })();

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [pdfDoc, pageNumber, scale, shouldRender]);

  const displayWidth = Math.max(
    1,
    Math.round((intrinsicSize?.width ?? defaultWidth) * scale)
  );
  const displayHeight = Math.max(
    1,
    Math.round((intrinsicSize?.height ?? defaultHeight) * scale)
  );

  return (
    <div
      ref={setWrapperElement}
      data-slot="preview-pdf-page"
      data-page-number={pageNumber}
      className="flex flex-col items-center gap-1.5"
    >
      <div
        className="overflow-hidden rounded-sm bg-white shadow-card ring-1 ring-line"
        style={{ width: displayWidth, height: displayHeight }}
      >
        {shouldRender ? (
          <canvas
            ref={canvasRef}
            aria-label={`${title} 第 ${pageNumber} 页`}
            className="block"
          />
        ) : null}
      </div>
      <span className="text-2xs text-ink-muted tabular-nums">
        第 {pageNumber} 页
      </span>
    </div>
  );
}

export interface PdfPreviewViewerProps {
  readonly src: string;
  readonly title: string;
  readonly className?: string;
}

export function PdfPreviewViewer({
  src,
  title,
  className,
}: PdfPreviewViewerProps) {
  const [retryToken, setRetryToken] = useState(0);
  const [loadState, setLoadState] = useState<PdfLoadState | null>(null);
  const [containerWidth, setContainerWidth] = useState(DEFAULT_CONTAINER_WIDTH);
  const [zoomState, setZoomState] = useState<{
    readonly src: string;
    readonly zoom: number;
  }>({ src, zoom: 1 });
  const [pageState, setPageState] = useState<{
    readonly src: string;
    readonly page: number;
  }>({ src, page: 1 });

  const containerRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const pageElementsRef = useRef<Map<number, HTMLDivElement>>(new Map());

  const loadKey = `${src}:${retryToken}`;
  const activeLoad = loadState?.key === loadKey ? loadState : null;
  const zoomScale = zoomState.src === src ? zoomState.zoom : 1;
  const currentPage = pageState.src === src ? pageState.page : 1;

  useEffect(() => {
    const element = containerRef.current;
    if (!element || typeof ResizeObserver === 'undefined') {
      return;
    }
    const updateWidth = (nextWidth: number) => {
      if (nextWidth > 0) {
        setContainerWidth((prev) =>
          Math.abs(prev - nextWidth) >= 1 ? nextWidth : prev
        );
      }
    };
    updateWidth(element.clientWidth);
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) {
        updateWidth(entry.contentRect.width);
      }
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    let loadingTask: PDFDocumentLoadingTask | null = null;

    void (async () => {
      try {
        let bytes: Uint8Array;
        if (src.startsWith('data:')) {
          const decoded = decodeDataUrlToBytes(src);
          if (!decoded) {
            throw new Error('无效的 PDF 数据地址');
          }
          bytes = decoded;
        } else {
          const response = await fetch(src, {
            credentials: 'include',
            signal: controller.signal,
          });
          if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
          }
          bytes = new Uint8Array(await response.arrayBuffer());
        }

        if (cancelled) {
          return;
        }

        const pdfjs = await loadPdfJs();
        if (cancelled) {
          return;
        }

        loadingTask = pdfjs.getDocument({ data: bytes });
        const doc = await loadingTask.promise;
        if (cancelled) {
          return;
        }

        let defaultPageWidth = DEFAULT_PAGE_WIDTH;
        let defaultPageHeight = DEFAULT_PAGE_HEIGHT;
        if (doc.numPages >= 1) {
          const firstPage = await doc.getPage(1);
          if (cancelled) {
            return;
          }
          const viewport = firstPage.getViewport({ scale: 1 });
          if (viewport.width > 0 && viewport.height > 0) {
            defaultPageWidth = viewport.width;
            defaultPageHeight = viewport.height;
          }
        }

        if (cancelled) {
          return;
        }

        setLoadState({
          key: loadKey,
          status: 'ready',
          pdf: {
            doc,
            numPages: doc.numPages,
            defaultPageWidth,
            defaultPageHeight,
          },
        });
      } catch (error: unknown) {
        if (cancelled || controller.signal.aborted) {
          return;
        }
        const message =
          error instanceof Error && error.message
            ? error.message
            : 'PDF 文档加载失败';
        setLoadState({
          key: loadKey,
          status: 'error',
          message,
        });
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
      if (loadingTask) {
        void Promise.resolve(loadingTask.destroy()).catch(() => undefined);
      }
    };
  }, [src, loadKey]);

  const handleRegisterPageElement = useCallback(
    (pageNumber: number, element: HTMLDivElement | null) => {
      if (element) {
        pageElementsRef.current.set(pageNumber, element);
      } else {
        pageElementsRef.current.delete(pageNumber);
      }
    },
    []
  );

  const setZoom = useCallback(
    (nextZoom: number) => {
      setZoomState({ src, zoom: clampZoom(nextZoom) });
    },
    [src]
  );

  const goToPage = useCallback(
    (targetPage: number, totalPages: number) => {
      if (totalPages < 1) {
        return;
      }
      const clamped = Math.min(totalPages, Math.max(1, targetPage));
      setPageState({ src, page: clamped });
      const targetElement = pageElementsRef.current.get(clamped);
      if (targetElement && typeof targetElement.scrollIntoView === 'function') {
        targetElement.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    },
    [src]
  );

  const handleScroll = useCallback(() => {
    const scrollContainer = scrollContainerRef.current;
    if (!scrollContainer || pageElementsRef.current.size === 0) {
      return;
    }
    const containerRect = scrollContainer.getBoundingClientRect();
    const focusY =
      containerRect.top + Math.min(containerRect.height * 0.3, 160);
    let bestPage = 1;
    let bestDistance = Number.POSITIVE_INFINITY;

    for (const [pageNumber, element] of pageElementsRef.current.entries()) {
      const rect = element.getBoundingClientRect();
      if (rect.top <= focusY && rect.bottom >= focusY) {
        bestPage = pageNumber;
        break;
      }
      const distance = Math.min(
        Math.abs(rect.top - focusY),
        Math.abs(rect.bottom - focusY)
      );
      if (distance < bestDistance) {
        bestDistance = distance;
        bestPage = pageNumber;
      }
    }

    setPageState((prev) =>
      prev.src === src && prev.page === bestPage
        ? prev
        : { src, page: bestPage }
    );
  }, [src]);

  const renderContent = () => {
    if (!activeLoad) {
      return (
        <div
          data-slot="preview-pdf-loading"
          role="status"
          aria-label="正在加载 PDF 文档..."
          className="flex h-full flex-col items-center justify-center gap-2.5 p-6 text-ink-muted"
        >
          <Loader2 className="h-5 w-5 animate-spin text-ink-secondary" />
          <span className="text-ui-xs">正在加载 PDF 文档...</span>
        </div>
      );
    }

    if (activeLoad.status === 'error') {
      return (
        <div
          data-slot="preview-pdf-error"
          className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center"
        >
          <span className="flex h-10 w-10 items-center justify-center rounded-full bg-danger-bg text-danger">
            <AlertCircle className="h-5 w-5" />
          </span>
          <div className="space-y-1">
            <p className="text-ui font-medium text-ink">PDF 文档加载失败</p>
            <p className="text-ui-xs text-ink-muted">{activeLoad.message}</p>
          </div>
          <button
            type="button"
            onClick={() => setRetryToken((prev) => prev + 1)}
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-chip border border-line bg-surface px-3 text-ui-xs font-medium text-ink transition-colors hover:bg-surface-muted"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>重试</span>
          </button>
        </div>
      );
    }

    const { doc, numPages, defaultPageWidth, defaultPageHeight } =
      activeLoad.pdf;
    const clampedCurrentPage = Math.min(Math.max(1, currentPage), Math.max(1, numPages));
    const availableWidth = Math.max(
      240,
      containerWidth - HORIZONTAL_VIEWPORT_PADDING
    );
    const fitBaseScale = Math.max(
      0.25,
      Math.min(3, availableWidth / defaultPageWidth)
    );
    const renderScale = fitBaseScale * zoomScale;
    const pageNumbers = Array.from({ length: numPages }, (_, idx) => idx + 1);

    return (
      <>
        <div
          data-slot="preview-pdf-toolbar"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-line-subtle bg-surface/85 px-3 py-1.5 backdrop-blur-sm"
        >
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="上一页"
              title="上一页"
              disabled={clampedCurrentPage <= 1}
              onClick={() => goToPage(clampedCurrentPage - 1, numPages)}
              className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="下一页"
              title="下一页"
              disabled={clampedCurrentPage >= numPages}
              onClick={() => goToPage(clampedCurrentPage + 1, numPages)}
              className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <span
              data-slot="preview-pdf-page-indicator"
              className="min-w-16 text-center font-mono text-2xs text-ink-secondary tabular-nums"
            >
              {clampedCurrentPage} / {numPages} 页
            </span>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="缩小"
              title="缩小"
              disabled={zoomScale <= MIN_PDF_ZOOM}
              onClick={() => setZoom(zoomScale - PDF_ZOOM_STEP)}
              className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ZoomOut className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <span
              data-slot="preview-pdf-zoom-value"
              className="min-w-11 text-center font-mono text-2xs text-ink-secondary tabular-nums"
            >
              {Math.round(zoomScale * 100)}%
            </span>
            <button
              type="button"
              aria-label="放大"
              title="放大"
              disabled={zoomScale >= MAX_PDF_ZOOM}
              onClick={() => setZoom(zoomScale + PDF_ZOOM_STEP)}
              className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="重置 100%"
              title="重置 100%"
              onClick={() => setZoom(1)}
              className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 text-2xs text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink"
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              <span>重置</span>
            </button>
          </div>
        </div>

        <div
          ref={scrollContainerRef}
          onScroll={handleScroll}
          className="ui-page-gradient min-h-0 flex-1 overflow-auto px-4 py-4"
        >
          <div className="mx-auto flex flex-col items-center gap-4">
            {pageNumbers.map((pageNumber) => (
              <PdfPageCanvas
                key={`${loadKey}-${pageNumber}`}
                pdfDoc={doc}
                pageNumber={pageNumber}
                title={title}
                scale={renderScale}
                defaultWidth={defaultPageWidth}
                defaultHeight={defaultPageHeight}
                scrollContainerRef={scrollContainerRef}
                onRegisterElement={handleRegisterPageElement}
              />
            ))}
          </div>
        </div>
      </>
    );
  };

  return (
    <div
      ref={containerRef}
      data-slot="preview-pdf-viewer"
      data-pdf-src={src}
      className={cn(
        'ui-page-gradient flex h-full flex-col overflow-hidden',
        className
      )}
    >
      {renderContent()}
    </div>
  );
}
