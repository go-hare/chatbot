export const CHATBOT_PROTOCOL = 'chatbot';
export const MAX_DEEP_LINK_LENGTH = 2048;

const SAFE_CODE_RE = /^[A-Za-z0-9_-]{2,64}$/;
const RAW_DOT_SEGMENT_RE = /(?:^|\/)\.\.?(?:\/|$)/;
const MAX_DECODE_PASSES = 3;

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function isValidCodeValue(raw: string | null): boolean {
  if (typeof raw !== 'string') {
    return false;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return false;
  }

  let decoded = trimmed;
  for (let i = 0; i < MAX_DECODE_PASSES; i += 1) {
    try {
      const next = decodeURIComponent(decoded);
      if (next === decoded) {
        break;
      }
      decoded = next;
    } catch {
      return false;
    }
  }

  if (
    !decoded ||
    decoded === '.' ||
    decoded === '..' ||
    hasControlChars(decoded)
  ) {
    return false;
  }
  return SAFE_CODE_RE.test(decoded);
}

function validateRouteAndQueryCodes(
  segments: readonly string[],
  searchParams: URLSearchParams,
  codeParamKeys: readonly string[]
): boolean {
  if (segments.length > 1) {
    return false;
  }

  const hasPathSegment = segments.length === 1;
  if (hasPathSegment && !isValidCodeValue(segments[0])) {
    return false;
  }

  let hasQueryParam = false;
  for (const key of codeParamKeys) {
    const values = searchParams.getAll(key);
    for (const value of values) {
      hasQueryParam = true;
      if (!isValidCodeValue(value)) {
        return false;
      }
    }
  }

  return hasPathSegment || hasQueryParam;
}

function hasRawDotSegment(rawUrl: string): boolean {
  const schemeEnd = rawUrl.indexOf('://');
  if (schemeEnd < 0) {
    return false;
  }
  const afterScheme = rawUrl.slice(schemeEnd + 3);
  const queryOrHashIndex = afterScheme.search(/[?#]/);
  const authorityAndPath =
    queryOrHashIndex >= 0
      ? afterScheme.slice(0, queryOrHashIndex)
      : afterScheme;
  const pathStart = authorityAndPath.indexOf('/');
  if (pathStart < 0) {
    return false;
  }
  const rawPath = authorityAndPath.slice(pathStart);
  return RAW_DOT_SEGMENT_RE.test(rawPath);
}

export function isValidChatbotDeepLink(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string') {
    return false;
  }
  const trimmed = rawUrl.trim();
  if (
    !trimmed ||
    trimmed.length > MAX_DEEP_LINK_LENGTH ||
    hasControlChars(trimmed)
  ) {
    return false;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol !== `${CHATBOT_PROTOCOL}:`) {
    return false;
  }
  if (parsed.username || parsed.password || parsed.port) {
    return false;
  }
  if (hasRawDotSegment(trimmed)) {
    return false;
  }

  const host = parsed.hostname.toLowerCase();
  const segments = parsed.pathname
    .split('/')
    .filter((segment) => segment.length > 0);

  switch (host) {
    case 'join':
    case 'invite':
      return validateRouteAndQueryCodes(segments, parsed.searchParams, [
        'invite',
        'code',
      ]);
    case 'c':
    case 'card':
    case 'cards':
      return validateRouteAndQueryCodes(segments, parsed.searchParams, [
        'code',
        'card',
      ]);
    default:
      return false;
  }
}

export function extractDeepLinkFromArgv(
  argv: readonly string[]
): string | null {
  for (const arg of argv) {
    if (typeof arg === 'string' && isValidChatbotDeepLink(arg)) {
      return arg.trim();
    }
  }
  return null;
}

export interface DeepLinkReceiveResult {
  readonly accepted: boolean;
  readonly delivered: boolean;
  readonly url: string | null;
}

export interface DeepLinkCoordinatorOptions {
  readonly initialArgv?: readonly string[];
  readonly canDeliver: () => boolean;
  readonly deliver: (url: string) => void;
}

export class DeepLinkCoordinator {
  private pendingDeepLink: string | null;
  private rendererReady = false;
  private readonly canDeliver: () => boolean;
  private readonly deliver: (url: string) => void;

  constructor(options: DeepLinkCoordinatorOptions) {
    this.pendingDeepLink = options.initialArgv
      ? extractDeepLinkFromArgv(options.initialArgv)
      : null;
    this.canDeliver = options.canDeliver;
    this.deliver = options.deliver;
  }

  receive(rawUrl: string): DeepLinkReceiveResult {
    if (!isValidChatbotDeepLink(rawUrl)) {
      return { accepted: false, delivered: false, url: null };
    }
    const normalized = rawUrl.trim();
    if (this.rendererReady && this.canDeliver()) {
      this.deliver(normalized);
      return { accepted: true, delivered: true, url: normalized };
    }
    this.pendingDeepLink = normalized;
    return { accepted: true, delivered: false, url: normalized };
  }

  consumePending(): string | null {
    this.rendererReady = true;
    const next = this.pendingDeepLink;
    this.pendingDeepLink = null;
    return next;
  }

  markRendererUnready(): void {
    this.rendererReady = false;
  }
}
