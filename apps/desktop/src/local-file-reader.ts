import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseLocalFileUrl,
  type DesktopLocalFileResult,
} from '@chatbot/shared-util-desktop';

export const MAX_BINARY_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024;

const SENSITIVE_PATH_ERROR = '安全策略禁止读取该敏感路径';

const BLOCKED_PATH_SEGMENTS = new Set([
  '.ssh',
  '.aws',
  '.gnupg',
  '.npmrc',
  '.netrc',
  '.kube',
  '.docker',
  '.chatbot-daemon',
  '.pachat-daemon',
]);

const BLOCKED_BASENAMES = new Set([
  '.zsh_history',
  '.bash_history',
  'credentials',
  'credentials.json',
  'secrets',
  'secrets.json',
  'secrets.yaml',
  'secrets.yml',
]);

const ALLOWED_ENV_BASENAMES = new Set([
  '.env.example',
  '.env.sample',
  '.env.template',
]);

const BLOCKED_SYSTEM_PREFIXES = [
  '/etc/passwd',
  '/etc/shadow',
  '/etc/sudoers',
  '/etc/sudoers.d',
  '/private/etc/passwd',
  '/private/etc/shadow',
  '/private/etc/sudoers',
  '/private/etc/sudoers.d',
] as const;

type FileFormatSpec =
  | { readonly kind: 'svg'; readonly mimeType: 'image/svg+xml' }
  | { readonly kind: 'binary'; readonly mimeType: string }
  | { readonly kind: 'text'; readonly mimeType: string };

const EXTENSION_SPECS: Readonly<Record<string, FileFormatSpec>> = {
  '.svg': { kind: 'svg', mimeType: 'image/svg+xml' },

  '.png': { kind: 'binary', mimeType: 'image/png' },
  '.jpg': { kind: 'binary', mimeType: 'image/jpeg' },
  '.jpeg': { kind: 'binary', mimeType: 'image/jpeg' },
  '.gif': { kind: 'binary', mimeType: 'image/gif' },
  '.webp': { kind: 'binary', mimeType: 'image/webp' },
  '.ico': { kind: 'binary', mimeType: 'image/x-icon' },
  '.avif': { kind: 'binary', mimeType: 'image/avif' },

  '.pdf': { kind: 'binary', mimeType: 'application/pdf' },

  '.mp3': { kind: 'binary', mimeType: 'audio/mpeg' },
  '.wav': { kind: 'binary', mimeType: 'audio/wav' },
  '.ogg': { kind: 'binary', mimeType: 'audio/ogg' },
  '.m4a': { kind: 'binary', mimeType: 'audio/mp4' },
  '.mp4': { kind: 'binary', mimeType: 'video/mp4' },
  '.webm': { kind: 'binary', mimeType: 'video/webm' },
  '.mov': { kind: 'binary', mimeType: 'video/quicktime' },

  '.html': { kind: 'text', mimeType: 'text/html' },
  '.htm': { kind: 'text', mimeType: 'text/html' },
  '.md': { kind: 'text', mimeType: 'text/markdown' },
  '.mdx': { kind: 'text', mimeType: 'text/markdown' },
  '.markdown': { kind: 'text', mimeType: 'text/markdown' },
  '.json': { kind: 'text', mimeType: 'application/json' },
  '.xml': { kind: 'text', mimeType: 'application/xml' },
  '.css': { kind: 'text', mimeType: 'text/css' },
  '.csv': { kind: 'text', mimeType: 'text/csv' },
  '.mmd': { kind: 'text', mimeType: 'text/plain' },
  '.mermaid': { kind: 'text', mimeType: 'text/plain' },
  '.ts': { kind: 'text', mimeType: 'text/plain' },
  '.tsx': { kind: 'text', mimeType: 'text/plain' },
  '.js': { kind: 'text', mimeType: 'text/plain' },
  '.jsx': { kind: 'text', mimeType: 'text/plain' },
  '.mjs': { kind: 'text', mimeType: 'text/plain' },
  '.cjs': { kind: 'text', mimeType: 'text/plain' },
  '.go': { kind: 'text', mimeType: 'text/plain' },
  '.py': { kind: 'text', mimeType: 'text/plain' },
  '.rs': { kind: 'text', mimeType: 'text/plain' },
  '.java': { kind: 'text', mimeType: 'text/plain' },
  '.sh': { kind: 'text', mimeType: 'text/plain' },
  '.yaml': { kind: 'text', mimeType: 'text/plain' },
  '.yml': { kind: 'text', mimeType: 'text/plain' },
  '.toml': { kind: 'text', mimeType: 'text/plain' },
  '.sql': { kind: 'text', mimeType: 'text/plain' },
  '.txt': { kind: 'text', mimeType: 'text/plain' },
  '.log': { kind: 'text', mimeType: 'text/plain' },
};

function buildFailure(
  filePath: string,
  error: string,
  options?: {
    readonly name?: string;
    readonly mimeType?: string;
    readonly size?: number;
  }
): DesktopLocalFileResult {
  return {
    ok: false,
    path: filePath,
    name: options?.name ?? (filePath ? path.basename(filePath) : ''),
    mimeType: options?.mimeType ?? '',
    size: options?.size ?? 0,
    error,
  };
}

function isSensitiveLocalPath(targetPath: string): boolean {
  const normalized = path.posix
    .normalize(targetPath.replace(/\\/g, '/'))
    .toLowerCase();
  for (const prefix of BLOCKED_SYSTEM_PREFIXES) {
    if (normalized === prefix || normalized.startsWith(`${prefix}/`)) {
      return true;
    }
  }
  const segments = normalized
    .split('/')
    .filter((segment) => segment.length > 0);
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i];
    if (BLOCKED_PATH_SEGMENTS.has(segment) || segment.includes('keychain')) {
      return true;
    }
    if (segment === '.git' && segments[i + 1] === 'config') {
      return true;
    }
  }
  const basename = segments[segments.length - 1] ?? '';
  if (BLOCKED_BASENAMES.has(basename)) {
    return true;
  }
  if (
    (basename === '.env' || basename.startsWith('.env.')) &&
    !ALLOWED_ENV_BASENAMES.has(basename)
  ) {
    return true;
  }
  return false;
}

function resolveFileFormatSpec(fileName: string): FileFormatSpec | null {
  const lowerName = fileName.toLowerCase();
  if (
    ALLOWED_ENV_BASENAMES.has(lowerName) ||
    lowerName.endsWith('.env.example')
  ) {
    return { kind: 'text', mimeType: 'text/plain' };
  }
  const ext = path.extname(lowerName);
  return ext ? (EXTENSION_SPECS[ext] ?? null) : null;
}

function resolveCandidatePath(rawPathOrUrl: string):
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly result: DesktopLocalFileResult } {
  if (typeof rawPathOrUrl !== 'string') {
    return {
      ok: false,
      result: buildFailure('', '无效的本地文件路径', { name: '' }),
    };
  }
  const trimmed = rawPathOrUrl.trim();
  if (!trimmed || trimmed.includes('\0')) {
    return {
      ok: false,
      result: buildFailure('', '无效的本地文件路径', { name: '' }),
    };
  }

  if (/^file:/i.test(trimmed)) {
    const parsedPath = parseLocalFileUrl(trimmed);
    if (!parsedPath) {
      return {
        ok: false,
        result: buildFailure(trimmed, '无效的 file:// URL', { name: '' }),
      };
    }
    const expanded = expandHomePath(parsedPath);
    if (!path.isAbsolute(expanded)) {
      return {
        ok: false,
        result: buildFailure(trimmed, '无效的 file:// URL', { name: '' }),
      };
    }
    return { ok: true, path: expanded };
  }

  const expanded = expandHomePath(trimmed);
  if (!path.isAbsolute(expanded)) {
    return {
      ok: false,
      result: buildFailure(trimmed, '仅支持读取绝对路径或有效的 file:// URL', {
        name: '',
      }),
    };
  }

  return { ok: true, path: expanded };
}

function expandHomePath(raw: string): string {
  if (raw === '~') {
    return os.homedir();
  }
  if (raw.startsWith('~/') || raw.startsWith('~\\')) {
    return path.join(os.homedir(), raw.slice(2));
  }
  return raw;
}

function formatLimitLabel(maxBytes: number): string {
  return `${Math.round(maxBytes / (1024 * 1024))} MiB`;
}

export async function readSafeLocalFile(
  rawPathOrUrl: string
): Promise<DesktopLocalFileResult> {
  const resolvedInput = resolveCandidatePath(rawPathOrUrl);
  if (!resolvedInput.ok) {
    return resolvedInput.result;
  }

  const candidatePath = resolvedInput.path;
  if (isSensitiveLocalPath(candidatePath)) {
    return buildFailure(candidatePath, SENSITIVE_PATH_ERROR);
  }

  let realPath: string;
  try {
    realPath = await fs.promises.realpath(candidatePath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    return buildFailure(
      candidatePath,
      code === 'ENOENT' ? '文件不存在' : '无法访问本地文件'
    );
  }

  if (isSensitiveLocalPath(realPath)) {
    return buildFailure(realPath, SENSITIVE_PATH_ERROR);
  }

  let stats: fs.Stats;
  try {
    stats = await fs.promises.stat(realPath);
  } catch {
    return buildFailure(realPath, '无法读取文件状态');
  }

  if (!stats.isFile()) {
    return buildFailure(realPath, '目标路径不是普通文件');
  }

  const name = path.basename(realPath);
  const spec = resolveFileFormatSpec(name);

  if (spec === null) {
    if (stats.size > MAX_BINARY_FILE_BYTES) {
      return buildFailure(
        realPath,
        `文件大小超出限制（最大 ${formatLimitLabel(MAX_BINARY_FILE_BYTES)}）`,
        {
          name,
          mimeType: 'application/octet-stream',
          size: stats.size,
        }
      );
    }
    if (stats.size > MAX_TEXT_FILE_BYTES) {
      return {
        ok: true,
        path: realPath,
        name,
        mimeType: 'application/octet-stream',
        size: stats.size,
      };
    }

    let buf: Buffer;
    try {
      buf = await fs.promises.readFile(realPath);
    } catch {
      return buildFailure(realPath, '读取本地文件失败', { name });
    }

    if (buf.length > MAX_BINARY_FILE_BYTES) {
      return buildFailure(
        realPath,
        `文件大小超出限制（最大 ${formatLimitLabel(MAX_BINARY_FILE_BYTES)}）`,
        {
          name,
          mimeType: 'application/octet-stream',
          size: buf.length,
        }
      );
    }

    if (buf.length <= MAX_TEXT_FILE_BYTES && !buf.includes(0)) {
      return {
        ok: true,
        path: realPath,
        name,
        mimeType: 'text/plain',
        size: buf.length,
        textContent: buf.toString('utf8'),
      };
    }

    return {
      ok: true,
      path: realPath,
      name,
      mimeType: 'application/octet-stream',
      size: buf.length,
    };
  }

  const maxBytes =
    spec.kind === 'binary' ? MAX_BINARY_FILE_BYTES : MAX_TEXT_FILE_BYTES;
  if (stats.size > maxBytes) {
    return buildFailure(
      realPath,
      `文件大小超出限制（最大 ${formatLimitLabel(maxBytes)}）`,
      {
        name,
        mimeType: spec.mimeType,
        size: stats.size,
      }
    );
  }

  let buf: Buffer;
  try {
    buf = await fs.promises.readFile(realPath);
  } catch {
    return buildFailure(realPath, '读取本地文件失败', {
      name,
      mimeType: spec.mimeType,
    });
  }

  if (buf.length > maxBytes) {
    return buildFailure(
      realPath,
      `文件大小超出限制（最大 ${formatLimitLabel(maxBytes)}）`,
      {
        name,
        mimeType: spec.mimeType,
        size: buf.length,
      }
    );
  }

  if (spec.kind === 'svg') {
    return {
      ok: true,
      path: realPath,
      name,
      mimeType: spec.mimeType,
      size: buf.length,
      textContent: buf.toString('utf8'),
      dataUrl: `data:image/svg+xml;base64,${buf.toString('base64')}`,
    };
  }

  if (spec.kind === 'binary') {
    return {
      ok: true,
      path: realPath,
      name,
      mimeType: spec.mimeType,
      size: buf.length,
      dataUrl: `data:${spec.mimeType};base64,${buf.toString('base64')}`,
    };
  }

  return {
    ok: true,
    path: realPath,
    name,
    mimeType: spec.mimeType,
    size: buf.length,
    textContent: buf.toString('utf8'),
  };
}
