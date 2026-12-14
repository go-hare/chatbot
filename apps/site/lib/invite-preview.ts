import { desktopProtocol, gatewayApiBaseUrl, webAppBaseUrl } from './shared';

export type InviteKind = 'workspace' | 'group';
export type InferredInviteKind = InviteKind | 'unknown';
export type CardKind = 'human' | 'agent';
export type InferredCardKind = CardKind | 'unknown';

export interface InvitePreview {
  readonly kind: InviteKind;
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

export type InvitePreviewResult =
  | { readonly status: 'ok'; readonly preview: InvitePreview }
  | { readonly status: 'not_found'; readonly code: string }
  | {
      readonly status: 'unavailable';
      readonly code: string;
      readonly inferredKind: InferredInviteKind;
    };

export interface CardPreview {
  readonly cardCode: string;
  readonly valid: boolean;
  readonly kind?: CardKind;
  readonly name?: string;
  readonly avatar?: string;
  readonly badge?: string;
  readonly platform?: string;
}

export type CardPreviewResult =
  | { readonly status: 'ok'; readonly preview: CardPreview }
  | { readonly status: 'not_found'; readonly code: string }
  | {
      readonly status: 'unavailable';
      readonly code: string;
      readonly inferredKind: InferredCardKind;
    };

const WORKSPACE_INVITE_RE = /^INV-[A-Z0-9_-]{3,48}$/i;
const GROUP_INVITE_RE = /^GRP-[A-Z0-9_-]{3,48}$/i;
const AGENT_CARD_RE = /^(?:ag|agent)-[A-Z0-9_-]{2,64}$/i;
const HUMAN_CARD_RE = /^(?:u|user)-[A-Z0-9_-]{2,64}$/i;
const LEGACY_SEED_CARD_RE = /^(?!inv|grp)[a-z0-9]{6}$/;
const SAFE_CODE_RE = /^[A-Za-z0-9_-]{2,64}$/;
const TRAILING_COPY_PUNCTUATION_RE = /[。，、.,;!?)}\]>》】」』'"`]+$/;
const SCHEME_PREFIX_RE = /^[a-z][a-z0-9+.-]*:/i;
const RAW_DOT_SEGMENT_RE = /(?:^|\/)\.\.?(?:\/|$)/;
const ALLOWED_URL_SCHEMES = new Set(['http:', 'https:', 'chatbot:']);
const INVITE_ROUTE_MARKERS = ['join', 'invite'] as const;
const CARD_ROUTE_MARKERS = ['c', 'card', 'cards'] as const;
const MAX_DECODE_PASSES = 3;
const MAX_CODE_LENGTH = 64;
const FETCH_TIMEOUT_MS = 2500;

type ParsedUrlResult =
  | { readonly kind: 'valid'; readonly url: URL }
  | { readonly kind: 'rejected' }
  | { readonly kind: 'not_url' };

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const charCode = value.charCodeAt(i);
    if (charCode <= 0x1f || charCode === 0x7f) {
      return true;
    }
  }
  return false;
}

function safeDecode(value: string): string {
  let current = value;
  for (let i = 0; i < MAX_DECODE_PASSES; i += 1) {
    try {
      const next = decodeURIComponent(current);
      if (next === current) break;
      current = next;
    } catch {
      break;
    }
  }
  return current;
}

export function sanitizeSafeCode(raw: string): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';

  const hashIndex = trimmed.indexOf('#');
  const withoutFragment = hashIndex >= 0 ? trimmed.slice(0, hashIndex) : trimmed;
  if (!withoutFragment) return '';

  const decoded = safeDecode(withoutFragment).trim();
  if (!decoded || decoded === '.' || decoded === '..') return '';

  const cleaned = decoded.replace(TRAILING_COPY_PUNCTUATION_RE, '').trim();
  if (
    !cleaned ||
    cleaned === '.' ||
    cleaned === '..' ||
    cleaned.length > MAX_CODE_LENGTH ||
    hasControlChars(cleaned)
  ) {
    return '';
  }

  return SAFE_CODE_RE.test(cleaned) ? cleaned : '';
}

function formatCanonicalInviteCode(code: string): string {
  if (!code) return '';
  if (WORKSPACE_INVITE_RE.test(code) || GROUP_INVITE_RE.test(code)) {
    return code.toUpperCase();
  }
  return code;
}

function hasRawDotSegment(rawUrl: string): boolean {
  const schemeEnd = rawUrl.indexOf('://');
  const afterScheme = schemeEnd >= 0 ? rawUrl.slice(schemeEnd + 3) : rawUrl;
  const queryOrHashIndex = afterScheme.search(/[?#]/);
  const authorityAndPath =
    queryOrHashIndex >= 0 ? afterScheme.slice(0, queryOrHashIndex) : afterScheme;
  const pathStart = schemeEnd >= 0 ? authorityAndPath.indexOf('/') : 0;
  if (pathStart < 0) {
    return false;
  }
  const rawPath = authorityAndPath.slice(pathStart);
  return RAW_DOT_SEGMENT_RE.test(rawPath);
}

function parseUrlLike(raw: string): ParsedUrlResult {
  if (SCHEME_PREFIX_RE.test(raw)) {
    try {
      const url = new URL(raw);
      if (!ALLOWED_URL_SCHEMES.has(url.protocol)) {
        return { kind: 'rejected' };
      }
      if (hasRawDotSegment(raw)) {
        return { kind: 'rejected' };
      }
      return { kind: 'valid', url };
    } catch {
      return { kind: 'rejected' };
    }
  }

  if (raw.startsWith('/') || raw.startsWith('?') || raw.includes('/') || raw.includes('?')) {
    try {
      const relative = raw.startsWith('/') || raw.startsWith('?') ? raw : `/${raw}`;
      if (hasRawDotSegment(relative)) {
        return { kind: 'rejected' };
      }
      return { kind: 'valid', url: new URL(relative, 'https://chatbot.local') };
    } catch {
      return { kind: 'rejected' };
    }
  }

  return { kind: 'not_url' };
}

function parseInputAsUrl(raw: string): ParsedUrlResult {
  const direct = parseUrlLike(raw);
  if (direct.kind !== 'not_url') {
    return direct;
  }
  if (raw.includes('%')) {
    const decoded = safeDecode(raw).trim();
    if (decoded && decoded !== raw) {
      return parseUrlLike(decoded);
    }
  }
  return { kind: 'not_url' };
}

function getUrlSegments(url: URL): string[] {
  const hostSegment = url.protocol === 'chatbot:' ? url.host : '';
  const pathSegments = url.pathname.split('/').filter(Boolean);
  return hostSegment ? [hostSegment, ...pathSegments] : pathSegments;
}

function hasAnyMarker(segments: readonly string[], markers: readonly string[]): boolean {
  return segments.some((segment) => markers.includes(segment.toLowerCase()));
}

function extractSegmentAfter(segments: readonly string[], markers: readonly string[]): string | null {
  for (let i = 0; i < segments.length - 1; i += 1) {
    if (markers.includes(segments[i].toLowerCase())) {
      return segments[i + 1];
    }
  }
  return null;
}

export function normalizeInviteCode(raw: string): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';

  const urlResult = parseInputAsUrl(trimmed);
  if (urlResult.kind === 'rejected') return '';

  if (urlResult.kind === 'valid') {
    const { url } = urlResult;
    const allSegments = getUrlSegments(url);

    if (hasAnyMarker(allSegments, CARD_ROUTE_MARKERS)) {
      return '';
    }

    const afterMarker = extractSegmentAfter(allSegments, INVITE_ROUTE_MARKERS);
    if (afterMarker !== null) {
      return formatCanonicalInviteCode(sanitizeSafeCode(afterMarker));
    }

    const queryInvite = url.searchParams.get('invite') ?? url.searchParams.get('code');
    if (queryInvite && queryInvite.trim()) {
      return formatCanonicalInviteCode(sanitizeSafeCode(queryInvite));
    }

    return '';
  }

  return formatCanonicalInviteCode(sanitizeSafeCode(trimmed));
}

export function normalizeCardCode(raw: string): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';

  const urlResult = parseInputAsUrl(trimmed);
  if (urlResult.kind === 'rejected') return '';

  if (urlResult.kind === 'valid') {
    const { url } = urlResult;
    const allSegments = getUrlSegments(url);

    if (hasAnyMarker(allSegments, INVITE_ROUTE_MARKERS)) {
      return '';
    }

    const afterMarker = extractSegmentAfter(allSegments, CARD_ROUTE_MARKERS);
    if (afterMarker !== null) {
      return sanitizeSafeCode(afterMarker);
    }

    const queryCode = url.searchParams.get('code') ?? url.searchParams.get('card');
    if (queryCode && queryCode.trim()) {
      return sanitizeSafeCode(queryCode);
    }

    return '';
  }

  return sanitizeSafeCode(trimmed);
}

export function resolveInviteTarget(
  routeCode: string,
  queryInvite?: string,
  queryCode?: string,
): string {
  const fromInvite = queryInvite ? normalizeInviteCode(queryInvite) : '';
  if (fromInvite) return fromInvite;

  const fromCode = queryCode ? normalizeInviteCode(queryCode) : '';
  if (fromCode) return fromCode;

  return normalizeInviteCode(routeCode);
}

export function classifyInviteCode(code: string): InferredInviteKind {
  const trimmed = code.trim();
  if (WORKSPACE_INVITE_RE.test(trimmed)) return 'workspace';
  if (GROUP_INVITE_RE.test(trimmed)) return 'group';
  return 'unknown';
}

export function classifyCardCode(code: string): InferredCardKind {
  const trimmed = code.trim();
  if (AGENT_CARD_RE.test(trimmed)) return 'agent';
  if (HUMAN_CARD_RE.test(trimmed)) return 'human';
  return 'unknown';
}

function isLegacySeedCardCode(code: string): boolean {
  return LEGACY_SEED_CARD_RE.test(code);
}

function classifyTokenTarget(
  rawToken: string,
): { readonly target: 'invite' | 'card'; readonly code: string } | null {
  const safe = sanitizeSafeCode(rawToken);
  if (!safe) return null;

  if (classifyInviteCode(safe) !== 'unknown') {
    return { target: 'invite', code: safe.toUpperCase() };
  }

  if (classifyCardCode(safe) !== 'unknown' || isLegacySeedCardCode(safe)) {
    return { target: 'card', code: safe };
  }

  return { target: 'invite', code: safe };
}

function parseInviteInputInternal(
  raw: string,
  depth: number,
): { readonly target: 'invite' | 'card'; readonly code: string } | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const urlResult = parseInputAsUrl(trimmed);
  if (urlResult.kind === 'rejected') return null;

  if (urlResult.kind === 'valid') {
    const { url } = urlResult;
    const allSegments = getUrlSegments(url);

    if (hasAnyMarker(allSegments, CARD_ROUTE_MARKERS)) {
      const afterCard = extractSegmentAfter(allSegments, CARD_ROUTE_MARKERS);
      if (afterCard !== null) {
        const cardCode = sanitizeSafeCode(afterCard);
        return cardCode ? { target: 'card', code: cardCode } : null;
      }
      const queryCard = url.searchParams.get('code') ?? url.searchParams.get('card');
      if (queryCard && queryCard.trim()) {
        const cardCode = sanitizeSafeCode(queryCard);
        return cardCode ? { target: 'card', code: cardCode } : null;
      }
      return null;
    }

    const afterInvite = extractSegmentAfter(allSegments, INVITE_ROUTE_MARKERS);
    if (afterInvite !== null) {
      const inviteCode = formatCanonicalInviteCode(sanitizeSafeCode(afterInvite));
      return inviteCode ? { target: 'invite', code: inviteCode } : null;
    }

    const queryCard = url.searchParams.get('card');
    if (queryCard && queryCard.trim()) {
      const cardCode = sanitizeSafeCode(queryCard);
      return cardCode ? { target: 'card', code: cardCode } : null;
    }

    const queryToken = url.searchParams.get('invite') ?? url.searchParams.get('code');
    if (queryToken && queryToken.trim()) {
      if (depth < 1 && parseInputAsUrl(queryToken.trim()).kind !== 'not_url') {
        return parseInviteInputInternal(queryToken, depth + 1);
      }
      return classifyTokenTarget(queryToken);
    }

    return null;
  }

  return classifyTokenTarget(trimmed);
}

export function parseInviteInput(
  raw: string,
): { readonly target: 'invite' | 'card'; readonly code: string } | null {
  return parseInviteInputInternal(raw, 0);
}

export function buildDesktopInviteUrl(code: string): string {
  return `${desktopProtocol}://join/${encodeURIComponent(code)}`;
}

export function buildWebInviteUrl(code: string): string {
  return `${webAppBaseUrl}/join/${encodeURIComponent(code)}`;
}

export function buildDesktopCardUrl(code: string): string {
  return `${desktopProtocol}://c/${encodeURIComponent(code)}`;
}

export function buildWebCardUrl(code: string): string {
  return `${webAppBaseUrl}/c/${encodeURIComponent(code)}`;
}

export function formatExpiryHint(expiresAt?: string): string | null {
  if (!expiresAt) return null;
  const date = new Date(expiresAt);
  if (Number.isNaN(date.getTime())) return null;

  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readOptionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readOptionalNumber(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function isSafeAvatarUrl(value?: string): string | undefined {
  if (!value) return undefined;
  if (value.startsWith('/') && !value.startsWith('//')) return value;
  try {
    const parsed = new URL(value);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function unwrapEnvelope(payload: unknown): Record<string, unknown> | null {
  if (!isRecord(payload)) return null;
  if ('data' in payload && isRecord(payload.data)) {
    return payload.data;
  }
  return payload;
}

function parseInvitePreviewPayload(
  payload: unknown,
  fallbackCode: string,
): InvitePreview | null {
  const data = unwrapEnvelope(payload);
  if (!data) return null;

  const code = readOptionalString(data, 'code') ?? fallbackCode;
  const rawKind = readOptionalString(data, 'kind');
  const inferred = classifyInviteCode(code);
  const kind: InviteKind | null =
    rawKind === 'workspace' || rawKind === 'group'
      ? rawKind
      : inferred === 'workspace' || inferred === 'group'
        ? inferred
        : null;

  if (!kind || typeof data.valid !== 'boolean') {
    return null;
  }

  return {
    kind,
    code,
    valid: data.valid,
    expired: typeof data.expired === 'boolean' ? data.expired : false,
    expiresAt: readOptionalString(data, 'expiresAt'),
    workspaceId: readOptionalString(data, 'workspaceId'),
    groupId: readOptionalString(data, 'groupId'),
    name: readOptionalString(data, 'name'),
    description: readOptionalString(data, 'description'),
    avatar: isSafeAvatarUrl(readOptionalString(data, 'avatar')),
    memberCount: readOptionalNumber(data, 'memberCount'),
  };
}

function parseCardPreviewPayload(
  payload: unknown,
  fallbackCode: string,
): CardPreview | null {
  const data = unwrapEnvelope(payload);
  if (!data) return null;

  if (typeof data.valid !== 'boolean') {
    return null;
  }

  const cardCode = readOptionalString(data, 'cardCode') ?? fallbackCode;
  const rawKind = readOptionalString(data, 'kind');
  const kind: CardKind | undefined =
    rawKind === 'human' || rawKind === 'agent' ? rawKind : undefined;

  return {
    cardCode,
    valid: data.valid,
    kind,
    name: readOptionalString(data, 'name'),
    avatar: isSafeAvatarUrl(readOptionalString(data, 'avatar')),
    badge: readOptionalString(data, 'badge'),
    platform: readOptionalString(data, 'platform'),
  };
}

function getEnvelopeErrorStatus(payload: unknown): 'not_found' | 'unavailable' | null {
  if (!isRecord(payload)) return null;
  if (typeof payload.code === 'number' && payload.code !== 200 && payload.code !== 0) {
    if (payload.code === 400 || payload.code === 404 || payload.code === 410) {
      return 'not_found';
    }
    return 'unavailable';
  }
  return null;
}

export async function fetchInvitePreview(rawCode: string): Promise<InvitePreviewResult> {
  const code = normalizeInviteCode(rawCode);
  if (!code) {
    return { status: 'not_found', code: '' };
  }

  const inferredKind = classifyInviteCode(code);

  try {
    const response = await fetch(
      `${gatewayApiBaseUrl}/api/v1/invites/${encodeURIComponent(code)}`,
      {
        cache: 'no-store',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      },
    );

    if (response.status === 404 || response.status === 410 || response.status === 400) {
      return { status: 'not_found', code };
    }

    if (!response.ok) {
      return { status: 'unavailable', code, inferredKind };
    }

    const payload: unknown = await response.json();
    const envelopeError = getEnvelopeErrorStatus(payload);
    if (envelopeError === 'not_found') {
      return { status: 'not_found', code };
    }
    if (envelopeError === 'unavailable') {
      return { status: 'unavailable', code, inferredKind };
    }

    const preview = parseInvitePreviewPayload(payload, code);
    if (!preview) {
      return { status: 'unavailable', code, inferredKind };
    }

    return { status: 'ok', preview };
  } catch {
    return { status: 'unavailable', code, inferredKind };
  }
}

export async function fetchCardPreview(rawCode: string): Promise<CardPreviewResult> {
  const code = normalizeCardCode(rawCode);
  if (!code) {
    return { status: 'not_found', code: '' };
  }

  const inferredKind = classifyCardCode(code);

  try {
    const response = await fetch(
      `${gatewayApiBaseUrl}/api/v1/cards/${encodeURIComponent(code)}`,
      {
        cache: 'no-store',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      },
    );

    if (response.status === 404 || response.status === 410 || response.status === 400) {
      return { status: 'not_found', code };
    }

    if (!response.ok) {
      return { status: 'unavailable', code, inferredKind };
    }

    const payload: unknown = await response.json();
    const envelopeError = getEnvelopeErrorStatus(payload);
    if (envelopeError === 'not_found') {
      return { status: 'not_found', code };
    }
    if (envelopeError === 'unavailable') {
      return { status: 'unavailable', code, inferredKind };
    }

    const preview = parseCardPreviewPayload(payload, code);
    if (!preview) {
      return { status: 'unavailable', code, inferredKind };
    }

    return { status: 'ok', preview };
  } catch {
    return { status: 'unavailable', code, inferredKind };
  }
}
