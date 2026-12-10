import { parseLocalFileUrl, toLocalFileUrl } from '@chatbot/shared-util-desktop';
import type { PreviewItem } from '@chatbot/shared-util-domain';

const LOCAL_FILE_MIME_BY_EXT: Readonly<Record<string, string>> = {
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  ico: 'image/x-icon',
  pdf: 'application/pdf',
  html: 'text/html',
  htm: 'text/html',
  md: 'text/markdown',
  mdx: 'text/markdown',
  markdown: 'text/markdown',
  json: 'application/json',
  css: 'text/css',
  csv: 'text/csv',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
};

const WINDOWS_DRIVE_PATH_RE = /^[A-Za-z]:(?:[\\/]|$)/;

function extractFileExtension(fileNameOrPath: string): string {
  const clean = fileNameOrPath.split('?')[0]?.split('#')[0] ?? fileNameOrPath;
  const lastSlash = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
  const basename = lastSlash >= 0 ? clean.slice(lastSlash + 1) : clean;
  const lastDot = basename.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === basename.length - 1) {
    return '';
  }
  return basename.slice(lastDot + 1).toLowerCase();
}

function normalizeLocalFilePath(pathOrUrl: string): string {
  const fromUrl = parseLocalFileUrl(pathOrUrl);
  const trimmed = (fromUrl ?? pathOrUrl).trim();
  if (!trimmed) {
    return '';
  }
  const slashed = trimmed.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  if (WINDOWS_DRIVE_PATH_RE.test(slashed) || slashed.startsWith('/')) {
    return slashed.length > 1 && slashed.endsWith('/') && !/^[A-Za-z]:\/$/.test(slashed)
      ? slashed.slice(0, -1)
      : slashed;
  }
  const withoutDotSlash = slashed.replace(/^\.\/+/, '');
  return withoutDotSlash.length > 1 && withoutDotSlash.endsWith('/')
    ? withoutDotSlash.slice(0, -1)
    : withoutDotSlash;
}

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function extractLocalFileBasename(pathOrUrl: string): string {
  const normalized = normalizeLocalFilePath(pathOrUrl);
  if (!normalized) {
    return '本地文件';
  }
  const segments = normalized.split('/').filter((segment) => segment.length > 0);
  return segments[segments.length - 1] ?? normalized;
}

export function inferLocalFileMimeType(fileNameOrPath: string): string {
  const ext = extractFileExtension(fileNameOrPath);
  if (!ext) {
    return 'text/plain';
  }
  return LOCAL_FILE_MIME_BY_EXT[ext] ?? 'text/plain';
}

export function buildLocalFilePreviewItem(
  pathOrUrl: string,
  displayTitle?: string
): Extract<PreviewItem, { readonly kind: 'file' }> {
  const normalizedPath = normalizeLocalFilePath(pathOrUrl);
  const customTitle = displayTitle?.trim();
  const title = customTitle || extractLocalFileBasename(normalizedPath);

  return {
    kind: 'file',
    id: `local-file-${fnv1aHex(normalizedPath)}`,
    title,
    url: toLocalFileUrl(normalizedPath),
    mimeType: inferLocalFileMimeType(normalizedPath),
  };
}
