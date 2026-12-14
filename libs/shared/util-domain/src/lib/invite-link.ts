import type { ChatGroup } from './models';

export type InviteIntent =
  | { readonly kind: 'workspace-invite'; readonly code: string }
  | { readonly kind: 'group-invite'; readonly code: string }
  | { readonly kind: 'card'; readonly cardCode: string };

export interface InvitePreview {
  readonly kind: 'workspace' | 'group';
  readonly code: string;
  readonly valid: boolean;
  readonly expired: boolean;
  readonly expiresAt?: string;
  readonly workspaceId?: string;
  readonly groupId?: string;
  readonly name?: string;
  readonly description?: string;
  readonly avatar?: string;
  readonly memberCount?: number;
}

export interface CardPreview {
  readonly cardCode: string;
  readonly valid: boolean;
  readonly kind?: 'human' | 'agent';
  readonly name?: string;
  readonly avatar?: string;
  readonly badge?: string;
  readonly platform?: string;
}

export interface GroupInvite {
  readonly code: string;
  readonly groupId: string;
  readonly expiresAt: string;
}

export interface JoinGroupByInviteResult {
  readonly group: ChatGroup;
  readonly alreadyMember: boolean;
}

const DEFAULT_CHATBOT_SITE_ORIGIN = 'http://localhost:3000';
const SAFE_TOKEN_RE = /^[A-Za-z0-9_-]{2,64}$/;
const CONTROL_OR_SPACE_RE = /[\s\u0000-\u001f\u007f]/;
const TRAILING_PUNCTUATION_RE = /[。，、.,;!?)}\]>》】」』'"`]+$/;
const WORKSPACE_INVITE_CODE_RE = /^INV-[A-Z0-9_-]{2,60}$/i;
const GROUP_INVITE_CODE_RE = /^GRP-[A-Z0-9_-]{2,60}$/i;
const RAW_CARD_CODE_RE = /^(?:u|user|ag|agent)-[A-Z0-9_-]{2,58}$/i;
const PATH_CARD_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{1,63}$/;
const SCHEME_URL_RE = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/i;
const HOST_PATH_RE =
  /^(?:localhost|\d{1,3}(?:\.\d{1,3}){3}|[a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::\d+)?(?:\/|\?)/i;

interface ParsedUrlParts {
  readonly protocol: string;
  readonly host: string;
  readonly pathname: string;
  readonly query: Readonly<Record<string, string>>;
}

function stripTrailingCopyPunctuation(value: string): string {
  let current = value.trim();
  while (current.length > 0) {
    if (
      current.endsWith('/.') ||
      current.endsWith('/..') ||
      current.endsWith('..')
    ) {
      break;
    }
    const next = current.replace(TRAILING_PUNCTUATION_RE, '');
    if (next === current) {
      break;
    }
    current = next.trim();
  }
  return current;
}

function safeDecodeURIComponent(value: string): string {
  let current = value;
  for (let i = 0; i < 3; i += 1) {
    try {
      const next = decodeURIComponent(current);
      if (next === current) {
        break;
      }
      current = next;
    } catch {
      break;
    }
  }
  return current;
}

function decodeAndValidateToken(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const decoded = safeDecodeURIComponent(trimmed).trim();
  if (
    !decoded ||
    decoded === '.' ||
    decoded === '..' ||
    decoded.length > 64 ||
    decoded.includes('%') ||
    decoded.includes('/') ||
    decoded.includes('\\') ||
    CONTROL_OR_SPACE_RE.test(decoded) ||
    !SAFE_TOKEN_RE.test(decoded)
  ) {
    return null;
  }
  return decoded;
}

function parseQueryString(search: string): Record<string, string> {
  const result: Record<string, string> = {};
  const trimmed = search.startsWith('?') ? search.slice(1) : search;
  if (!trimmed) {
    return result;
  }
  for (const entry of trimmed.split('&')) {
    if (!entry) {
      continue;
    }
    const eqIndex = entry.indexOf('=');
    const rawKey = eqIndex >= 0 ? entry.slice(0, eqIndex) : entry;
    const rawValue = eqIndex >= 0 ? entry.slice(eqIndex + 1) : '';
    const key = safeDecodeURIComponent(rawKey.replace(/\+/g, ' '))
      .trim()
      .toLowerCase();
    if (!key || key in result) {
      continue;
    }
    result[key] = rawValue.replace(/\+/g, ' ');
  }
  return result;
}

function parseUrlParts(input: string): ParsedUrlParts | null {
  const withoutHash = input.split('#', 1)[0] ?? '';
  if (!withoutHash) {
    return null;
  }

  const schemeMatch = SCHEME_URL_RE.exec(withoutHash);
  if (schemeMatch) {
    const protocol = `${(schemeMatch[1] ?? '').toLowerCase()}:`;
    const rest = schemeMatch[2] ?? '';
    const queryIdx = rest.indexOf('?');
    const authorityAndPath = queryIdx >= 0 ? rest.slice(0, queryIdx) : rest;
    const search = queryIdx >= 0 ? rest.slice(queryIdx + 1) : '';
    const slashIdx = authorityAndPath.indexOf('/');
    const host =
      slashIdx >= 0
        ? authorityAndPath.slice(0, slashIdx)
        : authorityAndPath;
    const pathname = slashIdx >= 0 ? authorityAndPath.slice(slashIdx) : '/';
    return {
      protocol,
      host,
      pathname,
      query: parseQueryString(search),
    };
  }

  if (withoutHash.startsWith('/') || withoutHash.startsWith('?')) {
    const queryIdx = withoutHash.indexOf('?');
    const pathname =
      queryIdx >= 0 ? withoutHash.slice(0, queryIdx) || '/' : withoutHash;
    const search = queryIdx >= 0 ? withoutHash.slice(queryIdx + 1) : '';
    return {
      protocol: 'https:',
      host: 'chatbot.invalid',
      pathname,
      query: parseQueryString(search),
    };
  }

  if (HOST_PATH_RE.test(withoutHash)) {
    const queryIdx = withoutHash.indexOf('?');
    const authorityAndPath =
      queryIdx >= 0 ? withoutHash.slice(0, queryIdx) : withoutHash;
    const search = queryIdx >= 0 ? withoutHash.slice(queryIdx + 1) : '';
    const slashIdx = authorityAndPath.indexOf('/');
    const host =
      slashIdx >= 0
        ? authorityAndPath.slice(0, slashIdx)
        : authorityAndPath;
    const pathname = slashIdx >= 0 ? authorityAndPath.slice(slashIdx) : '/';
    return {
      protocol: 'https:',
      host,
      pathname,
      query: parseQueryString(search),
    };
  }

  return null;
}

function classifyInviteCode(raw: string): InviteIntent | null {
  const token = decodeAndValidateToken(raw);
  if (!token) {
    return null;
  }
  if (WORKSPACE_INVITE_CODE_RE.test(token)) {
    return { kind: 'workspace-invite', code: token.toUpperCase() };
  }
  if (GROUP_INVITE_CODE_RE.test(token)) {
    return { kind: 'group-invite', code: token.toUpperCase() };
  }
  return null;
}

function classifyRawCode(raw: string): InviteIntent | null {
  const invite = classifyInviteCode(raw);
  if (invite) {
    return invite;
  }
  const token = decodeAndValidateToken(raw);
  if (token && RAW_CARD_CODE_RE.test(token)) {
    return { kind: 'card', cardCode: token };
  }
  return null;
}

function normalizeCardToken(raw: string): string | null {
  const token = decodeAndValidateToken(raw);
  if (!token || !PATH_CARD_CODE_RE.test(token)) {
    return null;
  }
  return token;
}

declare global {
  interface ImportMetaEnv {
    readonly VITE_CHATBOT_SITE_URL?: string;
  }

  interface ImportMeta {
    readonly env: ImportMetaEnv;
  }
}

const HTTP_ORIGIN_HOST_RE = /^https?:\/\/(\[[^\]]+\]|[^/:?#\s]+)(?::\d+)?(?:\/.*)?$/i;

function extractHttpHostname(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || CONTROL_OR_SPACE_RE.test(trimmed)) {
    return null;
  }
  const match = HTTP_ORIGIN_HOST_RE.exec(trimmed);
  return match?.[1] ?? null;
}

function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  return (
    lower === '' ||
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '::1' ||
    lower === '[::1]'
  );
}

interface RuntimeWindowLike {
  readonly location?: { readonly origin?: string };
  readonly chatbotDesktop?: {
    readonly getCapabilities?: () => {
      readonly isDesktop?: boolean;
      readonly backendOrigin?: string;
    };
  };
}

function getRuntimeWindow(): RuntimeWindowLike | undefined {
  const win = (globalThis as { readonly window?: RuntimeWindowLike }).window;
  return typeof win === 'object' && win !== null ? win : undefined;
}

function readDesktopBackendOrigin(): string {
  const win = getRuntimeWindow();
  const caps =
    typeof win?.chatbotDesktop?.getCapabilities === 'function'
      ? win.chatbotDesktop.getCapabilities()
      : undefined;
  const candidate =
    caps?.isDesktop && typeof caps.backendOrigin === 'string'
      ? caps.backendOrigin.trim()
      : '';
  return extractHttpHostname(candidate) ? candidate : '';
}

function readBrowserProductionOrigin(): string {
  const origin = getRuntimeWindow()?.location?.origin?.trim() ?? '';
  const hostname = extractHttpHostname(origin);
  if (!hostname || isLoopbackHostname(hostname)) {
    return '';
  }
  return origin;
}

export function getChatBotSiteOrigin(): string {
  const raw =
    import.meta.env?.VITE_CHATBOT_SITE_URL ??
    (
      globalThis as {
        readonly process?: { readonly env?: Record<string, string | undefined> };
      }
    ).process?.env?.VITE_CHATBOT_SITE_URL;
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  const origin =
    trimmed ||
    readDesktopBackendOrigin() ||
    readBrowserProductionOrigin() ||
    DEFAULT_CHATBOT_SITE_ORIGIN;
  return origin.replace(/\/+$/, '');
}

export function buildWorkspaceInviteUrl(code: string): string {
  return `${getChatBotSiteOrigin()}/join/${encodeURIComponent(code.trim().toUpperCase())}`;
}

export function buildGroupInviteUrl(code: string): string {
  return `${getChatBotSiteOrigin()}/join/${encodeURIComponent(code.trim().toUpperCase())}`;
}

export function buildCardShareUrl(cardCode: string): string {
  return `${getChatBotSiteOrigin()}/c/${encodeURIComponent(cardCode.trim())}`;
}

export function formatShareUrlDisplay(url: string): string {
  return url.replace(/^https?:\/\//i, '');
}

function parseFromStructuredUrl(parsed: ParsedUrlParts): InviteIntent | null {
  const protocol = parsed.protocol.toLowerCase();
  const isDeepLink = protocol === 'chatbot:';
  const isHttp = protocol === 'http:' || protocol === 'https:';
  if (!isDeepLink && !isHttp) {
    return null;
  }

  const hostSegment = isDeepLink ? parsed.host.toLowerCase() : '';
  const pathSegments = parsed.pathname
    .split('/')
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
  const rawSegments = hostSegment
    ? [hostSegment, ...pathSegments]
    : pathSegments;

  for (const segment of rawSegments) {
    const decodedSegment = safeDecodeURIComponent(segment).trim();
    if (decodedSegment === '.' || decodedSegment === '..') {
      return null;
    }
  }

  const allSegments =
    isHttp && rawSegments[0]?.toLowerCase() === 'app' && rawSegments.length >= 2
      ? rawSegments.slice(1)
      : rawSegments;

  const first = allSegments[0]?.toLowerCase() ?? '';
  const second = allSegments[1];

  // Route-first precedence: explicit card routes (/c/:code, /card/:code, /cards/:code, chatbot://c/:code)
  // must never be hijacked by conflicting ?code=INV-... or ?invite=... query params.
  if (first === 'c' || first === 'card' || first === 'cards') {
    if (allSegments.length > 2) {
      return null;
    }
    const candidate =
      second !== undefined
        ? second
        : (parsed.query['card'] ?? parsed.query['code'] ?? '');
    const cardCode = normalizeCardToken(candidate);
    if (cardCode) {
      return { kind: 'card', cardCode };
    }
    return null;
  }

  const queryCode = parsed.query['invite'] ?? parsed.query['code'];

  // Invite routes: /join/<code>, /invite/<code>, chatbot://join/<code>, chatbot://invite/<code>
  if (first === 'join' || first === 'invite') {
    if (allSegments.length > 2) {
      return null;
    }
    if (queryCode && queryCode.trim().length > 0) {
      const fromQuery = classifyInviteCode(queryCode);
      if (fromQuery) {
        return fromQuery;
      }
    }
    if (second) {
      return classifyInviteCode(second);
    }
    return null;
  }

  // Root / non-card HTTP query fallback (?invite=INV-... or ?code=GRP-...)
  if (queryCode && queryCode.trim().length > 0 && (!isDeepLink || first === '')) {
    return classifyInviteCode(queryCode);
  }

  return null;
}

export function parseInviteLink(input: string): InviteIntent | null {
  const cleaned = stripTrailingCopyPunctuation(input);
  if (!cleaned) {
    return null;
  }

  // Try raw code first (INV-*, GRP-*, u-*, ag-*), stripping any #fragment
  if (
    !cleaned.includes('://') &&
    !cleaned.includes('/') &&
    !cleaned.includes('?')
  ) {
    const withoutHash = stripTrailingCopyPunctuation(
      cleaned.split('#', 1)[0] ?? ''
    );
    if (!withoutHash) {
      return null;
    }
    return classifyRawCode(withoutHash);
  }

  const parsed = parseUrlParts(cleaned);
  if (!parsed) {
    return null;
  }

  return parseFromStructuredUrl(parsed);
}

export function extractInviteCode(input: string): string {
  const parsed = parseInviteLink(input);
  if (
    parsed &&
    (parsed.kind === 'workspace-invite' || parsed.kind === 'group-invite')
  ) {
    return parsed.code;
  }
  return input.trim();
}
