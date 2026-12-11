import { useEffect, useMemo, useRef, useState } from 'react';
import { useKnowledgeStore } from '@chatbot/knowledge-data-access';
import type { KnowledgeFile } from '@chatbot/shared-util-domain';
import {
  cn,
  FileTypeBadge,
  resolveFileTypeBadge,
} from '@chatbot/shared-ui';
import type {
  PDFDocumentLoadingTask,
  PDFPageProxy,
  RenderTask,
} from 'pdfjs-dist';

export type KnowledgePreviewKind =
  | 'image'
  | 'pdf'
  | 'text'
  | 'video'
  | 'fallback';

const IMAGE_EXTENSION_RE = /\.(png|jpe?g|webp|gif|bmp|avif|svg)$/i;
const PDF_EXTENSION_RE = /\.pdf$/i;
const TEXT_EXTENSION_RE =
  /\.(md|markdown|txt|json|ts|tsx|js|jsx|mjs|cjs|go|py|rs|java|kt|swift|c|cpp|h|hpp|css|scss|less|html?|xml|ya?ml|toml|ini|sql|csv|sh|bash|zsh|log)$/i;
const PROSE_TEXT_EXTENSION_RE = /\.(md|markdown|txt)$/i;
const JSON_EXTENSION_RE = /\.json$/i;
const VIDEO_EXTENSION_RE = /\.(mp4|webm|mov|m4v|ogv)$/i;

const TEXT_MIME_TYPES = new Set<string>([
  'application/json',
  'application/xml',
  'application/javascript',
  'application/typescript',
  'application/yaml',
  'application/x-yaml',
  'application/sql',
]);

const MAX_CACHE_ENTRIES = 64;
const MAX_CONCURRENT_PDF_RENDERS = 2;
const MAX_TEXT_FETCH_BYTES = 8 * 1024;
const MAX_TEXT_PREVIEW_LINES = 12;
const MAX_TEXT_PREVIEW_CHARS = 900;
const PDF_TARGET_THUMB_WIDTH = 360;
const PDF_DEFAULT_PAGE_WIDTH = 595;

interface InFlightTask<T> {
  readonly promise: Promise<T>;
  readonly controller: AbortController;
  subscribers: number;
}

interface PdfRenderWaiter {
  readonly resolve: () => void;
  readonly reject: (reason: Error) => void;
  readonly onAbort: () => void;
  readonly signal: AbortSignal;
}

const pdfThumbnailCache = new Map<string, string>();
const textSnippetCache = new Map<string, string>();
const pdfInFlight = new Map<string, InFlightTask<string | null>>();
const textInFlight = new Map<string, InFlightTask<string | null>>();

let activePdfRenders = 0;
const pdfRenderQueue: PdfRenderWaiter[] = [];

type PdfJsModule = typeof import('pdfjs-dist');
let pdfjsModulePromise: Promise<PdfJsModule> | null = null;

function createAbortError(): Error {
  const error = new Error('PDF thumbnail render aborted');
  error.name = 'AbortError';
  return error;
}

function acquirePdfRenderSlot(signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(createAbortError());
  }
  if (activePdfRenders < MAX_CONCURRENT_PDF_RENDERS) {
    activePdfRenders += 1;
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    const waiter: PdfRenderWaiter = {
      resolve: () => {
        signal.removeEventListener('abort', waiter.onAbort);
        resolve();
      },
      reject: (reason: Error) => {
        signal.removeEventListener('abort', waiter.onAbort);
        reject(reason);
      },
      onAbort: () => {
        const index = pdfRenderQueue.indexOf(waiter);
        if (index !== -1) {
          pdfRenderQueue.splice(index, 1);
        }
        waiter.reject(createAbortError());
      },
      signal,
    };
    pdfRenderQueue.push(waiter);
    signal.addEventListener('abort', waiter.onAbort, { once: true });
  });
}

function releasePdfRenderSlot(): void {
  while (pdfRenderQueue.length > 0) {
    const next = pdfRenderQueue.shift();
    if (!next) {
      break;
    }
    if (next.signal.aborted) {
      next.reject(createAbortError());
      continue;
    }
    next.resolve();
    return;
  }
  activePdfRenders = Math.max(0, activePdfRenders - 1);
}

function raceWithAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal
): Promise<T> {
  if (signal.aborted) {
    void promise.catch(() => undefined);
    return Promise.reject(createAbortError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(createAbortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      }
    );
  });
}

function normalizeMimeType(mimeType: string): string {
  return mimeType.trim().toLowerCase().split(';')[0]?.trim() ?? '';
}

export function classifyKnowledgePreviewKind(
  file: KnowledgeFile
): KnowledgePreviewKind {
  if (!file.url) {
    return 'fallback';
  }

  const mime = normalizeMimeType(file.mimeType);
  const name = file.name.trim();

  if (mime.startsWith('image/') || IMAGE_EXTENSION_RE.test(name)) {
    return 'image';
  }
  if (mime === 'application/pdf' || PDF_EXTENSION_RE.test(name)) {
    return 'pdf';
  }
  if (
    mime.startsWith('text/') ||
    TEXT_MIME_TYPES.has(mime) ||
    TEXT_EXTENSION_RE.test(name)
  ) {
    return 'text';
  }
  if (mime.startsWith('video/') || VIDEO_EXTENSION_RE.test(name)) {
    return 'video';
  }
  return 'fallback';
}

export function clearKnowledgeThumbnailCaches(): void {
  pdfThumbnailCache.clear();
  textSnippetCache.clear();
  for (const task of pdfInFlight.values()) {
    task.controller.abort();
  }
  pdfInFlight.clear();
  for (const task of textInFlight.values()) {
    task.controller.abort();
  }
  textInFlight.clear();
}

useKnowledgeStore.subscribe((state, prevState) => {
  if (
    state.knowledgeFilesByGroup !== prevState.knowledgeFilesByGroup &&
    Object.keys(state.knowledgeFilesByGroup).length === 0
  ) {
    clearKnowledgeThumbnailCaches();
  }
});

function setBoundedCacheEntry(
  cache: Map<string, string>,
  key: string,
  value: string
): void {
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      cache.delete(oldestKey);
    }
  }
  cache.set(key, value);
}

function touchCachedEntry(cache: Map<string, string>, key: string): void {
  const value = cache.get(key);
  if (value !== undefined) {
    cache.delete(key);
    cache.set(key, value);
  }
}

function subscribeInFlight<T>(
  map: Map<string, InFlightTask<T>>,
  key: string,
  factory: (signal: AbortSignal) => Promise<T>
): { readonly promise: Promise<T>; readonly release: () => void } {
  let task = map.get(key);
  if (!task) {
    const controller = new AbortController();
    const promise = factory(controller.signal);
    const createdTask: InFlightTask<T> = {
      promise,
      controller,
      subscribers: 0,
    };
    map.set(key, createdTask);
    void promise.finally(() => {
      if (map.get(key) === createdTask) {
        map.delete(key);
      }
    });
    task = createdTask;
  }

  task.subscribers += 1;
  let released = false;
  const activeTask = task;

  return {
    promise: activeTask.promise,
    release: () => {
      if (released) {
        return;
      }
      released = true;
      activeTask.subscribers -= 1;
      if (activeTask.subscribers <= 0) {
        activeTask.controller.abort();
        if (map.get(key) === activeTask) {
          map.delete(key);
        }
      }
    },
  };
}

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

function decodeDataUrlToBytes(dataUrl: string): Uint8Array | null {
  if (!dataUrl.startsWith('data:')) {
    return null;
  }
  const commaIndex = dataUrl.indexOf(',');
  if (commaIndex === -1) {
    return null;
  }
  const meta = dataUrl.slice(5, commaIndex).trim();
  const payload = dataUrl.slice(commaIndex + 1);
  const isBase64 = /(?:^|;)base64$/i.test(meta);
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

function decodeDataUrlToText(dataUrl: string): string | null {
  const bytes = decodeDataUrlToBytes(dataUrl);
  if (!bytes) {
    return null;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

function formatSyncDataTextPreview(
  url: string,
  filename: string,
  mimeType: string
): string | null {
  if (!url.startsWith('data:')) {
    return null;
  }
  const raw = decodeDataUrlToText(url);
  if (raw === null) {
    return null;
  }
  const formatted = formatTextPreview(raw, filename, mimeType);
  return formatted || null;
}

function canRenderCanvasThumbnail(): boolean {
  if (
    typeof document === 'undefined' ||
    typeof HTMLCanvasElement === 'undefined' ||
    typeof HTMLCanvasElement.prototype.toDataURL !== 'function'
  ) {
    return false;
  }
  if (
    typeof navigator !== 'undefined' &&
    /jsdom/i.test(navigator.userAgent)
  ) {
    return !Function.prototype.toString
      .call(HTMLCanvasElement.prototype.toDataURL)
      .includes('implSymbol');
  }
  return true;
}

function isJsonFile(filename: string, mimeType: string): boolean {
  return (
    normalizeMimeType(mimeType) === 'application/json' ||
    JSON_EXTENSION_RE.test(filename.trim())
  );
}

function isProseTextFile(filename: string, mimeType: string): boolean {
  const trimmed = filename.trim();
  if (PROSE_TEXT_EXTENSION_RE.test(trimmed)) {
    return true;
  }
  const lastDot = trimmed.lastIndexOf('.');
  if (lastDot > 0 && lastDot < trimmed.length - 1) {
    return false;
  }
  const mime = normalizeMimeType(mimeType);
  return mime === 'text/markdown' || mime === 'text/plain';
}

function formatTextPreview(
  raw: string,
  filename: string,
  mimeType: string
): string {
  let normalized = raw.replace(/\r\n?/g, '\n');
  if (isJsonFile(filename, mimeType)) {
    try {
      const parsed: unknown = JSON.parse(normalized);
      normalized = JSON.stringify(parsed, null, 2);
    } catch {
      // Keep original text when JSON is truncated or malformed.
    }
  }

  const trimmed = normalized.trim();
  if (!trimmed) {
    return '';
  }

  const clampedLines = trimmed
    .split('\n')
    .slice(0, MAX_TEXT_PREVIEW_LINES)
    .join('\n');

  return clampedLines.length > MAX_TEXT_PREVIEW_CHARS
    ? clampedLines.slice(0, MAX_TEXT_PREVIEW_CHARS)
    : clampedLines;
}

async function readResponseTextPrefix(
  response: Response,
  maxBytes: number
): Promise<string> {
  const body = response.body;
  if (!body || typeof body.getReader !== 'function') {
    const fullText = await response.text();
    return fullText.slice(0, maxBytes);
  }

  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let totalBytes = 0;
  let result = '';

  try {
    while (totalBytes < maxBytes) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!value || value.byteLength === 0) {
        continue;
      }
      const remaining = maxBytes - totalBytes;
      const chunk =
        value.byteLength > remaining ? value.subarray(0, remaining) : value;
      result += decoder.decode(chunk, { stream: true });
      totalBytes += chunk.byteLength;
      if (totalBytes >= maxBytes) {
        await reader.cancel().catch(() => undefined);
        break;
      }
    }
    result += decoder.decode();
    return result;
  } finally {
    reader.releaseLock();
  }
}

async function loadTextPreview(
  url: string,
  filename: string,
  mimeType: string,
  signal: AbortSignal
): Promise<string | null> {
  try {
    let rawText: string | null;
    if (url.startsWith('data:')) {
      rawText = decodeDataUrlToText(url);
    } else {
      const response = await fetch(url, {
        credentials: 'include',
        signal,
      });
      if (!response.ok) {
        return null;
      }
      rawText = await readResponseTextPrefix(response, MAX_TEXT_FETCH_BYTES);
    }

    if (signal.aborted || rawText === null) {
      return null;
    }

    const formatted = formatTextPreview(rawText, filename, mimeType);
    if (!formatted) {
      return null;
    }

    setBoundedCacheEntry(textSnippetCache, url, formatted);
    return formatted;
  } catch {
    return null;
  }
}

async function renderPdfFirstPageThumbnail(
  url: string,
  signal: AbortSignal
): Promise<string | null> {
  let slotAcquired = false;
  let loadingTask: PDFDocumentLoadingTask | null = null;
  let page: PDFPageProxy | null = null;
  let renderTask: RenderTask | null = null;
  let canvas: HTMLCanvasElement | null = null;
  let loadingTaskDestroyed = false;

  const destroyLoadingTaskOnce = (): void => {
    if (!loadingTask || loadingTaskDestroyed) {
      return;
    }
    loadingTaskDestroyed = true;
    void Promise.resolve(loadingTask.destroy()).catch(() => undefined);
  };

  const onAbort = (): void => {
    try {
      renderTask?.cancel();
    } catch {
      // Ignore cancellation errors during teardown.
    }
    destroyLoadingTaskOnce();
  };

  signal.addEventListener('abort', onAbort, { once: true });

  try {
    await acquirePdfRenderSlot(signal);
    slotAcquired = true;
    if (signal.aborted) {
      return null;
    }

    let bytes: Uint8Array;
    if (url.startsWith('data:')) {
      const decoded = decodeDataUrlToBytes(url);
      if (!decoded) {
        return null;
      }
      bytes = decoded;
    } else {
      const response = await fetch(url, {
        credentials: 'include',
        signal,
      });
      if (!response.ok) {
        return null;
      }
      bytes = new Uint8Array(await response.arrayBuffer());
    }

    if (signal.aborted) {
      return null;
    }

    const pdfjs = await loadPdfJs();
    if (signal.aborted) {
      return null;
    }

    loadingTask = pdfjs.getDocument({ data: bytes });
    const doc = await raceWithAbort(loadingTask.promise, signal);
    if (signal.aborted || doc.numPages < 1) {
      return null;
    }

    page = await raceWithAbort(doc.getPage(1), signal);
    if (signal.aborted) {
      return null;
    }

    const baseViewport = page.getViewport({ scale: 1 });
    const baseWidth =
      baseViewport.width > 0 ? baseViewport.width : PDF_DEFAULT_PAGE_WIDTH;
    const scale = Math.min(
      1.6,
      Math.max(0.35, PDF_TARGET_THUMB_WIDTH / baseWidth)
    );
    const viewport = page.getViewport({ scale });

    if (typeof document === 'undefined') {
      return null;
    }

    canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));

    let context: CanvasRenderingContext2D | null = null;
    try {
      context = canvas.getContext('2d');
    } catch {
      context = null;
    }
    if (context) {
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
    }

    renderTask = page.render({ canvas, viewport });
    await raceWithAbort(renderTask.promise, signal);
    if (signal.aborted) {
      return null;
    }

    let dataUrl = '';
    try {
      dataUrl = canvas.toDataURL('image/png');
    } catch {
      return null;
    }

    if (!dataUrl || dataUrl === 'data:,') {
      return null;
    }

    setBoundedCacheEntry(pdfThumbnailCache, url, dataUrl);
    return dataUrl;
  } catch {
    return null;
  } finally {
    signal.removeEventListener('abort', onAbort);
    try {
      page?.cleanup?.();
    } catch {
      // Ignore page cleanup errors during teardown.
    }
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
    destroyLoadingTaskOnce();
    if (slotAcquired) {
      releasePdfRenderSlot();
    }
  }
}

type AsyncPreviewState =
  | { readonly key: string; readonly status: 'loading' }
  | { readonly key: string; readonly status: 'ready'; readonly content: string }
  | { readonly key: string; readonly status: 'error' };

function CornerTypeBadge({
  filename,
  mimeType,
}: {
  readonly filename: string;
  readonly mimeType: string;
}) {
  const badge = resolveFileTypeBadge(filename, mimeType);
  return (
    <span
      data-file-ext-badge={badge.label}
      className={cn(
        'pointer-events-none absolute bottom-1.5 left-2 z-[2] inline-flex items-center rounded-[5px] border border-line-subtle/80 px-1.5 py-0.5 font-mono text-[9.5px] leading-none font-bold tracking-tight uppercase shadow-xs backdrop-blur-sm select-none',
        badge.softClassName
      )}
    >
      {badge.label}
    </span>
  );
}

function FallbackBadgeStage({
  filename,
  mimeType,
  pulsing = false,
}: {
  readonly filename: string;
  readonly mimeType: string;
  readonly pulsing?: boolean;
}) {
  return (
    <div
      className={cn(
        'flex h-full w-full items-center justify-center',
        pulsing && 'animate-pulse'
      )}
    >
      <div className="scale-125">
        <FileTypeBadge
          filename={filename}
          mimeType={mimeType}
          variant="soft"
        />
      </div>
    </div>
  );
}

export interface KnowledgeCardThumbnailProps {
  readonly file: KnowledgeFile;
}

export function KnowledgeCardThumbnail({ file }: KnowledgeCardThumbnailProps) {
  const kind = classifyKnowledgePreviewKind(file);
  const url = file.url ?? '';
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [inView, setInView] = useState<boolean>(
    () => typeof IntersectionObserver === 'undefined'
  );
  const [failedMediaUrl, setFailedMediaUrl] = useState<string | null>(null);
  const [asyncState, setAsyncState] = useState<AsyncPreviewState | null>(null);

  const cachedContent =
    kind === 'pdf' && url
      ? pdfThumbnailCache.get(url)
      : kind === 'text' && url
        ? textSnippetCache.get(url)
        : undefined;

  const syncDataTextContent = useMemo(
    () =>
      kind === 'text' &&
      cachedContent === undefined &&
      inView &&
      url.startsWith('data:')
        ? formatSyncDataTextPreview(url, file.name, file.mimeType)
        : null,
    [cachedContent, file.mimeType, file.name, inView, kind, url]
  );

  const isLocalDataText = kind === 'text' && url.startsWith('data:');
  const pdfCanvasSupported =
    kind !== 'pdf' || cachedContent !== undefined || canRenderCanvasThumbnail();
  const needsAsyncPreview =
    Boolean(url) &&
    ((kind === 'pdf' && pdfCanvasSupported) ||
      (kind === 'text' && !isLocalDataText));
  const needsViewportGate =
    Boolean(url) &&
    ((kind === 'pdf' && pdfCanvasSupported) ||
      kind === 'text' ||
      kind === 'video');
  const previewKey = needsAsyncPreview ? `${kind}:${url}` : '';

  useEffect(() => {
    if (!url) {
      return;
    }
    if (kind === 'pdf' && cachedContent !== undefined) {
      touchCachedEntry(pdfThumbnailCache, url);
      return;
    }
    if (kind === 'text') {
      if (cachedContent !== undefined) {
        touchCachedEntry(textSnippetCache, url);
      } else if (syncDataTextContent !== null) {
        setBoundedCacheEntry(textSnippetCache, url, syncDataTextContent);
      }
    }
  }, [cachedContent, kind, syncDataTextContent, url]);

  useEffect(() => {
    if (
      !needsViewportGate ||
      cachedContent !== undefined ||
      inView ||
      typeof IntersectionObserver === 'undefined'
    ) {
      return;
    }

    const target = stageRef.current;
    if (!target) {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setInView(true);
          observer.disconnect();
        }
      },
      { rootMargin: '200px 0px' }
    );
    observer.observe(target);
    return () => {
      observer.disconnect();
    };
  }, [needsViewportGate, cachedContent, inView]);

  useEffect(() => {
    if (!needsAsyncPreview || cachedContent !== undefined || !inView) {
      return;
    }

    let cancelled = false;
    setAsyncState({ key: previewKey, status: 'loading' });

    const subscription =
      kind === 'pdf'
        ? subscribeInFlight(pdfInFlight, url, (signal) =>
            renderPdfFirstPageThumbnail(url, signal)
          )
        : subscribeInFlight(textInFlight, url, (signal) =>
            loadTextPreview(url, file.name, file.mimeType, signal)
          );

    void subscription.promise.then((content) => {
      if (cancelled) {
        return;
      }
      if (content) {
        setAsyncState({ key: previewKey, status: 'ready', content });
      } else {
        setAsyncState({ key: previewKey, status: 'error' });
      }
    });

    return () => {
      cancelled = true;
      subscription.release();
    };
  }, [
    cachedContent,
    file.mimeType,
    file.name,
    inView,
    kind,
    needsAsyncPreview,
    previewKey,
    url,
  ]);

  const activeAsyncState =
    asyncState?.key === previewKey ? asyncState : null;
  const resolvedContent =
    cachedContent ??
    syncDataTextContent ??
    (activeAsyncState?.status === 'ready' ? activeAsyncState.content : null);
  const isPdfLoading =
    kind === 'pdf' &&
    resolvedContent === null &&
    activeAsyncState?.status === 'loading';

  const renderStageContent = () => {
    if (kind === 'image' && url && failedMediaUrl !== url) {
      return (
        <img
          src={url}
          alt={file.name}
          loading="lazy"
          onError={() => setFailedMediaUrl(url)}
          className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
        />
      );
    }

    if (kind === 'pdf' && resolvedContent) {
      return (
        <>
          <img
            src={resolvedContent}
            alt={`${file.name} 首页预览`}
            data-slot="kb-pdf-thumbnail"
            className="h-full w-full bg-white object-cover object-top transition-transform duration-200 group-hover:scale-[1.02]"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-surface/90 via-surface/35 to-transparent"
          />
          <CornerTypeBadge filename={file.name} mimeType={file.mimeType} />
        </>
      );
    }

    if (kind === 'text' && resolvedContent) {
      return (
        <>
          <div
            data-slot="kb-text-thumbnail"
            className="relative mx-2.5 mt-2.5 h-[calc(100%-10px)] overflow-hidden rounded-t-[8px] border border-b-0 border-line-subtle bg-surface px-2.5 py-2 shadow-[0_1px_4px_rgba(0,0,0,0.04)] transition-transform duration-200 group-hover:translate-y-[-1px]"
          >
            <pre
              className={cn(
                'm-0 text-[9.5px] leading-[1.45] whitespace-pre-wrap break-all text-ink-secondary',
                isProseTextFile(file.name, file.mimeType)
                  ? 'font-sans'
                  : 'font-mono'
              )}
            >
              {resolvedContent}
            </pre>
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-surface via-surface/75 to-transparent"
            />
          </div>
          <CornerTypeBadge filename={file.name} mimeType={file.mimeType} />
        </>
      );
    }

    if (kind === 'video' && url && inView && failedMediaUrl !== url) {
      return (
        <>
          <video
            src={url}
            muted
            preload="metadata"
            playsInline
            data-slot="kb-video-thumbnail"
            onError={() => setFailedMediaUrl(url)}
            className="h-full w-full object-cover"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-black/35 via-black/10 to-transparent"
          />
          <CornerTypeBadge filename={file.name} mimeType={file.mimeType} />
        </>
      );
    }

    return (
      <FallbackBadgeStage
        filename={file.name}
        mimeType={file.mimeType}
        pulsing={isPdfLoading}
      />
    );
  };

  return (
    <div
      ref={stageRef}
      data-slot="kb-card-stage"
      data-preview-kind={kind}
      className="relative h-[124px] w-full overflow-hidden border-b border-line-subtle bg-surface-muted/60"
    >
      {renderStageContent()}
    </div>
  );
}
