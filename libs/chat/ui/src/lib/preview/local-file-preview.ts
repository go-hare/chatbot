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
const WINDOWS_DRIVE_ENCODED_PATH_RE = /^[A-Za-z]:(?:[\\/]|%5[cC]|%2[fF])/;
const HOME_RELATIVE_PATH_RE = /^~(?:[\\/]|$)/;
const URL_SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/;

function stripQueryAndFragment(raw: string): string {
  const hashIdx = raw.indexOf('#');
  const queryIdx = raw.indexOf('?');
  let end = raw.length;
  if (hashIdx >= 0 && hashIdx < end) {
    end = hashIdx;
  }
  if (queryIdx >= 0 && queryIdx < end) {
    end = queryIdx;
  }
  return raw.slice(0, end);
}

function safeDecodeURIComponent(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function normalizePosixSegments(rawSegments: readonly string[]): string[] {
  const stack: string[] = [];
  for (const seg of rawSegments) {
    if (!seg || seg === '.') {
      continue;
    }
    if (seg === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop();
      }
      continue;
    }
    stack.push(seg);
  }
  return stack;
}

export function joinLocalPath(baseDir: string, relativePath: string): string {
  const cleanBase = baseDir.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  const cleanRel = relativePath.trim().replace(/\\/g, '/');
  if (!cleanBase) {
    return cleanRel;
  }
  if (!cleanRel) {
    return cleanBase;
  }
  if (WINDOWS_DRIVE_PATH_RE.test(cleanBase)) {
    const drive = cleanBase.slice(0, 2);
    const baseParts = cleanBase.slice(2).split('/').filter(Boolean);
    const relParts = cleanRel.split('/').filter(Boolean);
    const resolved = normalizePosixSegments([...baseParts, ...relParts]);
    return `${drive}/${resolved.join('/')}`;
  }
  if (cleanBase.startsWith('/')) {
    const baseParts = cleanBase.split('/').filter(Boolean);
    const relParts = cleanRel.split('/').filter(Boolean);
    const resolved = normalizePosixSegments([...baseParts, ...relParts]);
    return `/${resolved.join('/')}`;
  }
  if (HOME_RELATIVE_PATH_RE.test(cleanBase)) {
    const baseParts = cleanBase.slice(1).split('/').filter(Boolean);
    const relParts = cleanRel.split('/').filter(Boolean);
    const resolved = normalizePosixSegments([...baseParts, ...relParts]);
    return `~/${resolved.join('/')}`;
  }
  const combined = normalizePosixSegments([
    ...cleanBase.split('/').filter(Boolean),
    ...cleanRel.split('/').filter(Boolean),
  ]);
  return combined.join('/');
}

export interface ResolveMarkdownLocalFileOptions {
  readonly baseWorkdir?: string;
  readonly candidatePaths?: readonly string[];
}

/**
 * Resolves a Markdown link href representing a local file (file:// URL, bare
 * absolute POSIX/Windows path, ~/ path, or workspace-relative path such as
 * `./mofang-server/docs/crm-backend-design.md`) to a concrete local file path.
 * Returns null for http(s), mailto/tel, pure #hash anchors, and app upload URLs.
 */
export function resolveMarkdownLocalFilePath(
  href: string | undefined,
  options?: ResolveMarkdownLocalFileOptions
): string | null {
  if (!href) {
    return null;
  }
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('?')) {
    return null;
  }
  if (trimmed.startsWith('//')) {
    return null;
  }

  // 1. Explicit file:// URL
  const fromFileUrl = parseLocalFileUrl(trimmed);
  if (fromFileUrl !== null) {
    return stripQueryAndFragment(fromFileUrl);
  }

  // 2. Bare Windows drive path (e.g. D:\work\doc.md, D:/work/doc.md, or D:%5Cwork%5Cdoc.md from remark)
  if (WINDOWS_DRIVE_ENCODED_PATH_RE.test(trimmed)) {
    const clean = safeDecodeURIComponent(stripQueryAndFragment(trimmed));
    return clean.replace(/\\/g, '/');
  }

  // 3. Reject any other URL scheme (http:, https:, mailto:, tel:, javascript:, data:, etc.)
  if (URL_SCHEME_RE.test(trimmed)) {
    return null;
  }

  const clean = safeDecodeURIComponent(stripQueryAndFragment(trimmed)).replace(
    /\\/g,
    '/'
  );
  if (!clean) {
    return null;
  }

  // Never treat gateway upload endpoints or app routes as local filesystem paths.
  if (clean.startsWith('/api/v1/uploads/')) {
    return null;
  }

  // 4. Home-relative path (~/...)
  if (HOME_RELATIVE_PATH_RE.test(clean)) {
    return clean;
  }

  // 5. Bare absolute POSIX path (/Users/..., /home/..., /opt/...)
  if (clean.startsWith('/')) {
    return clean;
  }

  // 6. Relative path (./..., ../..., or path/to/file.md)
  const strippedRel = clean.replace(/^\.\/+/, '');
  const normalizedRel = normalizePosixSegments(strippedRel.split('/')).join('/');
  const matchSuffix = normalizedRel ? `/${normalizedRel}` : '';

  // 6a. Exact suffix match against absolute paths touched by tools in the same message
  if (matchSuffix && options?.candidatePaths && options.candidatePaths.length > 0) {
    const lowerSuffix = matchSuffix.toLowerCase();
    for (const rawCand of options.candidatePaths) {
      const cand = rawCand.trim().replace(/\\/g, '/');
      if (!cand) {
        continue;
      }
      const isWin = WINDOWS_DRIVE_PATH_RE.test(cand);
      if (isWin) {
        if (cand.toLowerCase().endsWith(lowerSuffix)) {
          return cand;
        }
      } else if (cand.startsWith('/') && cand.endsWith(matchSuffix)) {
        return cand;
      }
    }
  }

  // 6b. Join with group/agent baseWorkdir when available
  const baseWorkdir = options?.baseWorkdir?.trim();
  if (baseWorkdir) {
    return joinLocalPath(baseWorkdir, clean);
  }

  // 6c. Infer base directory from tool-call absolute paths if the first segment matches
  if (options?.candidatePaths && options.candidatePaths.length > 0) {
    const firstSeg = strippedRel.split('/')[0];
    if (firstSeg && firstSeg !== '..') {
      const needle = `/${firstSeg}/`;
      for (const rawCand of options.candidatePaths) {
        const cand = rawCand.trim().replace(/\\/g, '/');
        const idx = cand.indexOf(needle);
        if (idx > 0) {
          const inferredRoot = cand.slice(0, idx);
          if (inferredRoot.startsWith('/') || WINDOWS_DRIVE_PATH_RE.test(inferredRoot)) {
            return joinLocalPath(inferredRoot, clean);
          }
        }
      }
    }
  }

  // 6d. Still return relative path so MarkdownLink opens sidebar preview instead of launching Chrome
  return strippedRel || clean;
}

const TOOL_FILE_PATH_KEYS = [
  'file_path',
  'filePath',
  'path',
  'target_file',
  'targetFile',
  'filename',
  'cwd',
  'workdir',
] as const;

export function extractToolCallFilePaths(
  parts: readonly unknown[] | undefined
): string[] {
  if (!Array.isArray(parts) || parts.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (val: unknown) => {
    if (typeof val !== 'string') {
      return;
    }
    const trimmed = val.trim();
    if (!trimmed || seen.has(trimmed)) {
      return;
    }
    if (trimmed.startsWith('/') || WINDOWS_DRIVE_PATH_RE.test(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  };
  for (const part of parts) {
    if (!part || typeof part !== 'object') {
      continue;
    }
    const rec = part as Record<string, unknown>;
    if (rec.type !== 'tool-call') {
      continue;
    }
    const inspectArgs = (argsObj: Record<string, unknown>) => {
      for (const key of TOOL_FILE_PATH_KEYS) {
        push(argsObj[key]);
      }
    };
    if (rec.args && typeof rec.args === 'object' && !Array.isArray(rec.args)) {
      inspectArgs(rec.args as Record<string, unknown>);
    }
    if (typeof rec.argsText === 'string' && rec.argsText.trim()) {
      try {
        const parsed: unknown = JSON.parse(rec.argsText.trim());
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          inspectArgs(parsed as Record<string, unknown>);
        }
      } catch {
        // Ignore partial streaming JSON
      }
    }
  }
  return out;
}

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
  const trimmed = stripQueryAndFragment((fromUrl ?? pathOrUrl).trim());
  if (!trimmed) {
    return '';
  }
  const slashed = trimmed.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  if (
    WINDOWS_DRIVE_PATH_RE.test(slashed) ||
    HOME_RELATIVE_PATH_RE.test(slashed) ||
    slashed.startsWith('/')
  ) {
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
  const previewUrl =
    normalizedPath.startsWith('/') ||
    WINDOWS_DRIVE_PATH_RE.test(normalizedPath) ||
    HOME_RELATIVE_PATH_RE.test(normalizedPath)
      ? toLocalFileUrl(normalizedPath)
      : normalizedPath;

  return {
    kind: 'file',
    id: `local-file-${fnv1aHex(normalizedPath)}`,
    title,
    url: previewUrl,
    mimeType: inferLocalFileMimeType(normalizedPath),
  };
}
