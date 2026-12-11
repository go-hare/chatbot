import {
  resolveAgentPlatformMeta,
  type Sender,
} from '@chatbot/shared-util-domain';

export interface MentionDirectory {
  readonly agentTokens: readonly string[];
  readonly humanTokens: readonly string[];
  readonly tokenPlatformMap?: ReadonlyMap<string, string>;
}

export interface MentionSegment {
  readonly kind: 'text' | 'mention';
  readonly text: string;
  readonly mentionKind?: 'agent' | 'human';
  readonly platform?: string;
}

export type MentionPillVariant = 'message' | 'composer' | 'chip';

export interface ComposerMentionChip {
  readonly key: string;
  readonly label: string;
  readonly rawText: string;
  readonly mentionKind: 'agent' | 'human';
  readonly platform?: string;
  readonly sender?: Sender;
}

interface MentionPillPalette {
  readonly message: string;
  readonly composer: string;
  readonly chip: string;
}

const MESSAGE_PILL_BASE_CLASSES =
  'inline-flex items-baseline rounded-[6px] bg-surface/65 px-1.5 py-[0.5px] mx-[1px] font-medium ring-1 ring-inset ring-line-subtle';

const CHIP_BASE_CLASSES =
  'inline-flex items-center gap-1.5 rounded-full border py-0.5 pr-1.5 pl-1 text-ui-xs font-medium transition-colors';

const HUMAN_PILL_PALETTE: MentionPillPalette = {
  message: `${MESSAGE_PILL_BASE_CLASSES} text-brand-human`,
  composer: 'rounded-[4px] bg-status-online-bg text-brand-human',
  chip: `${CHIP_BASE_CLASSES} border-status-online/25 bg-status-online-bg text-brand-human`,
};

const DEFAULT_AGENT_PILL_PALETTE: MentionPillPalette = {
  message: `${MESSAGE_PILL_BASE_CLASSES} text-brand-violet`,
  composer: 'rounded-[4px] bg-brand-violet-soft/85 text-brand-violet',
  chip: `${CHIP_BASE_CLASSES} border-brand-violet/22 bg-brand-violet-soft text-brand-violet`,
};

const AGENT_PLATFORM_PILL_PALETTES: Readonly<Record<string, MentionPillPalette>> =
  {
    claude: {
      message: `${MESSAGE_PILL_BASE_CLASSES} text-[var(--ui-mention-claude-ink)]`,
      composer:
        'rounded-[4px] bg-[var(--ui-mention-claude-bg)] text-[var(--ui-mention-claude-ink)]',
      chip: `${CHIP_BASE_CLASSES} border-[var(--ui-mention-claude-border)] bg-[var(--ui-mention-claude-bg)] text-[var(--ui-mention-claude-ink)]`,
    },
    antigravity: {
      message: `${MESSAGE_PILL_BASE_CLASSES} text-[var(--ui-mention-antigravity-ink)]`,
      composer:
        'rounded-[4px] bg-[var(--ui-mention-antigravity-bg)] text-[var(--ui-mention-antigravity-ink)]',
      chip: `${CHIP_BASE_CLASSES} border-[var(--ui-mention-antigravity-border)] bg-[var(--ui-mention-antigravity-bg)] text-[var(--ui-mention-antigravity-ink)]`,
    },
    codex: {
      message: `${MESSAGE_PILL_BASE_CLASSES} text-[var(--ui-mention-codex-ink)]`,
      composer:
        'rounded-[4px] bg-[var(--ui-mention-codex-bg)] text-[var(--ui-mention-codex-ink)]',
      chip: `${CHIP_BASE_CLASSES} border-[var(--ui-mention-codex-border)] bg-[var(--ui-mention-codex-bg)] text-[var(--ui-mention-codex-ink)]`,
    },
    deepseek: {
      message: `${MESSAGE_PILL_BASE_CLASSES} text-[var(--ui-mention-deepseek-ink)]`,
      composer:
        'rounded-[4px] bg-[var(--ui-mention-deepseek-bg)] text-[var(--ui-mention-deepseek-ink)]',
      chip: `${CHIP_BASE_CLASSES} border-[var(--ui-mention-deepseek-border)] bg-[var(--ui-mention-deepseek-bg)] text-[var(--ui-mention-deepseek-ink)]`,
    },
    kimi: {
      message: `${MESSAGE_PILL_BASE_CLASSES} text-[var(--ui-mention-kimi-ink)]`,
      composer:
        'rounded-[4px] bg-[var(--ui-mention-kimi-bg)] text-[var(--ui-mention-kimi-ink)]',
      chip: `${CHIP_BASE_CLASSES} border-[var(--ui-mention-kimi-border)] bg-[var(--ui-mention-kimi-bg)] text-[var(--ui-mention-kimi-ink)]`,
    },
    qwen: {
      message: `${MESSAGE_PILL_BASE_CLASSES} text-[var(--ui-mention-qwen-ink)]`,
      composer:
        'rounded-[4px] bg-[var(--ui-mention-qwen-bg)] text-[var(--ui-mention-qwen-ink)]',
      chip: `${CHIP_BASE_CLASSES} border-[var(--ui-mention-qwen-border)] bg-[var(--ui-mention-qwen-bg)] text-[var(--ui-mention-qwen-ink)]`,
    },
    grok: {
      message: `${MESSAGE_PILL_BASE_CLASSES} text-[var(--ui-mention-grok-ink)]`,
      composer:
        'rounded-[4px] bg-[var(--ui-mention-grok-bg)] text-[var(--ui-mention-grok-ink)]',
      chip: `${CHIP_BASE_CLASSES} border-[var(--ui-mention-grok-border)] bg-[var(--ui-mention-grok-bg)] text-[var(--ui-mention-grok-ink)]`,
    },
    doubao: {
      message: `${MESSAGE_PILL_BASE_CLASSES} text-[var(--ui-mention-doubao-ink)]`,
      composer:
        'rounded-[4px] bg-[var(--ui-mention-doubao-bg)] text-[var(--ui-mention-doubao-ink)]',
      chip: `${CHIP_BASE_CLASSES} border-[var(--ui-mention-doubao-border)] bg-[var(--ui-mention-doubao-bg)] text-[var(--ui-mention-doubao-ink)]`,
    },
    minimax: {
      message: `${MESSAGE_PILL_BASE_CLASSES} text-[var(--ui-mention-minimax-ink)]`,
      composer:
        'rounded-[4px] bg-[var(--ui-mention-minimax-bg)] text-[var(--ui-mention-minimax-ink)]',
      chip: `${CHIP_BASE_CLASSES} border-[var(--ui-mention-minimax-border)] bg-[var(--ui-mention-minimax-bg)] text-[var(--ui-mention-minimax-ink)]`,
    },
  };

const PLATFORM_ALIAS_MAP: Readonly<Record<string, string>> = {
  claude: 'claude',
  'claude-code': 'claude',
  claude_code: 'claude',
  anthropic: 'claude',
  antigravity: 'antigravity',
  agy: 'antigravity',
  codex: 'codex',
  openai: 'codex',
  gpt: 'codex',
  chatgpt: 'codex',
  deepseek: 'deepseek',
  'deep-seek': 'deepseek',
  deep_seek: 'deepseek',
  kimi: 'kimi',
  moonshot: 'kimi',
  qwen: 'qwen',
  grok: 'grok',
  xai: 'grok',
  doubao: 'doubao',
  豆包: 'doubao',
  trae: 'doubao',
  minimax: 'minimax',
};

const DEFAULT_TOKEN_PLATFORM_ENTRIES: ReadonlyArray<readonly [string, string]> =
  [
    ['claude', 'claude'],
    ['cursor', 'cursor'],
    ['openclaw', 'openclaw'],
    ['antigravity', 'antigravity'],
    ['codex', 'codex'],
  ];

export const DEFAULT_MENTION_DIRECTORY: MentionDirectory = {
  agentTokens: ['antigravity', 'openclaw', 'claude', 'cursor', 'codex'],
  humanTokens: ['林深', '周云'],
  tokenPlatformMap: new Map(DEFAULT_TOKEN_PLATFORM_ENTRIES),
};

const PRECEDING_NON_MENTION_CHAR_RE = /[\p{L}\p{N}._+\-/\\@]/u;
const FOLLOWING_DOMAIN_CONTINUATION_RE = /^\.[\p{L}\p{N}]/u;

const mentionRegexCache = new WeakMap<MentionDirectory, RegExp>();

function normalizePlatformKey(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return undefined;
  }
  return PLATFORM_ALIAS_MAP[normalized] ?? normalized;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function buildMentionDirectory(
  members: readonly Sender[] | undefined
): MentionDirectory {
  if (!members || members.length === 0) {
    return DEFAULT_MENTION_DIRECTORY;
  }

  const agentSet = new Set<string>(DEFAULT_MENTION_DIRECTORY.agentTokens);
  const humanSet = new Set<string>();
  const tokenPlatformMap = new Map<string, string>(
    DEFAULT_TOKEN_PLATFORM_ENTRIES
  );

  for (const member of members) {
    const fullName = member.name.trim().toLowerCase();
    const firstWord = fullName.split(/\s+/)[0] ?? '';

    if (member.kind === 'agent') {
      const resolvedPlatform = normalizePlatformKey(
        resolveAgentPlatformMeta(member).id || member.platform
      );
      const badge = member.badge.trim().toLowerCase();
      const rawPlatform = member.platform.trim().toLowerCase();

      if (fullName) {
        agentSet.add(fullName);
        if (resolvedPlatform) {
          tokenPlatformMap.set(fullName, resolvedPlatform);
        }
      }
      if (firstWord) {
        agentSet.add(firstWord);
        if (resolvedPlatform && !tokenPlatformMap.has(firstWord)) {
          tokenPlatformMap.set(firstWord, resolvedPlatform);
        }
      }
      if (badge) {
        agentSet.add(badge);
        if (resolvedPlatform) {
          tokenPlatformMap.set(badge, resolvedPlatform);
        }
      }
      if (rawPlatform) {
        agentSet.add(rawPlatform);
        if (resolvedPlatform) {
          tokenPlatformMap.set(rawPlatform, resolvedPlatform);
        }
      }
    } else {
      if (fullName) {
        humanSet.add(fullName);
      }
      if (firstWord) {
        humanSet.add(firstWord);
      }
    }
  }

  return {
    agentTokens: Array.from(agentSet).sort((a, b) => b.length - a.length),
    humanTokens: Array.from(humanSet).sort((a, b) => b.length - a.length),
    tokenPlatformMap,
  };
}

function compileMentionRegex(directory: MentionDirectory): RegExp {
  const allTokens = Array.from(
    new Set([...directory.agentTokens, ...directory.humanTokens])
  )
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);

  const tokenPattern =
    allTokens.length > 0
      ? `@(?:(?:${allTokens.map(escapeRegex).join('|')})(?![A-Za-z0-9_-])|[\\p{L}\\p{N}_-]+)`
      : '@[\\p{L}\\p{N}_-]+';

  return new RegExp(tokenPattern, 'giu');
}

export function getMentionRegex(directory: MentionDirectory): RegExp {
  let cached = mentionRegexCache.get(directory);
  if (!cached) {
    cached = compileMentionRegex(directory);
    mentionRegexCache.set(directory, cached);
  }
  return cached;
}

function resolveMentionKind(
  handle: string,
  directory: MentionDirectory
): 'agent' | 'human' {
  if (directory.humanTokens.includes(handle)) {
    return 'human';
  }
  if (directory.agentTokens.includes(handle)) {
    return 'agent';
  }
  const isHumanPrefix = directory.humanTokens.some((token) =>
    handle.startsWith(`${token} `)
  );
  return isHumanPrefix ? 'human' : 'agent';
}

function resolveMentionPlatform(
  handle: string,
  directory: MentionDirectory
): string | undefined {
  const map = directory.tokenPlatformMap;
  if (map) {
    const exact = map.get(handle);
    if (exact) {
      return exact;
    }

    let bestTokenLength = -1;
    let bestPlatform: string | undefined;
    for (const [token, platform] of map.entries()) {
      if (
        token.length > bestTokenLength &&
        handle.startsWith(`${token} `)
      ) {
        bestTokenLength = token.length;
        bestPlatform = platform;
      }
    }
    if (bestPlatform) {
      return bestPlatform;
    }
  }

  const directAlias = PLATFORM_ALIAS_MAP[handle];
  if (directAlias) {
    return directAlias;
  }
  const firstWord = handle.split(/\s+/)[0] ?? '';
  return PLATFORM_ALIAS_MAP[firstWord];
}

export function tokenizeMentions(
  text: string,
  directory: MentionDirectory,
  compiledRegex?: RegExp
): readonly MentionSegment[] {
  if (!text) {
    return [];
  }
  if (!text.includes('@')) {
    return [{ kind: 'text', text }];
  }

  const regex = compiledRegex ?? getMentionRegex(directory);
  regex.lastIndex = 0;

  const segments: MentionSegment[] = [];
  let lastIndex = 0;
  let matchCount = 0;

  for (const match of text.matchAll(regex)) {
    const matched = match[0];
    const start = match.index ?? 0;
    const end = start + matched.length;
    const prevChar = start > 0 ? text[start - 1] : '';
    const afterText = text.slice(end);
    const nextChar = afterText[0] ?? '';

    const invalidBefore =
      prevChar !== '' && PRECEDING_NON_MENTION_CHAR_RE.test(prevChar);
    const invalidAfter =
      nextChar === '/' ||
      nextChar === '\\' ||
      nextChar === '@' ||
      FOLLOWING_DOMAIN_CONTINUATION_RE.test(afterText);

    if (invalidBefore || invalidAfter) {
      continue;
    }

    if (start > lastIndex) {
      segments.push({ kind: 'text', text: text.slice(lastIndex, start) });
    }

    const handle = matched.slice(1).toLowerCase();
    const mentionKind = resolveMentionKind(handle, directory);
    const platform =
      mentionKind === 'agent'
        ? resolveMentionPlatform(handle, directory)
        : undefined;

    segments.push({
      kind: 'mention',
      text: matched,
      mentionKind,
      ...(platform ? { platform } : {}),
    });

    lastIndex = end;
    matchCount += 1;
  }

  if (matchCount === 0) {
    return [{ kind: 'text', text }];
  }

  if (lastIndex < text.length) {
    segments.push({ kind: 'text', text: text.slice(lastIndex) });
  }

  return segments;
}

export function getMentionPillClasses(
  mentionKind: 'agent' | 'human',
  platform: string | undefined,
  variant: MentionPillVariant
): string {
  if (mentionKind === 'human') {
    return HUMAN_PILL_PALETTE[variant];
  }

  const normalizedPlatform = normalizePlatformKey(platform);
  const palette =
    (normalizedPlatform && AGENT_PLATFORM_PILL_PALETTES[normalizedPlatform]) ||
    DEFAULT_AGENT_PILL_PALETTE;
  return palette[variant];
}

function resolveMentionMember(
  handle: string,
  members: readonly Sender[] | undefined
): Sender | undefined {
  if (!members || members.length === 0 || !handle) {
    return undefined;
  }

  const exactName = members.find(
    (member) => member.name.trim().toLowerCase() === handle
  );
  if (exactName) {
    return exactName;
  }

  const byBadge = members.find(
    (member) =>
      member.kind === 'agent' && member.badge.trim().toLowerCase() === handle
  );
  if (byBadge) {
    return byBadge;
  }

  const byPlatform = members.find(
    (member) =>
      member.kind === 'agent' && member.platform.trim().toLowerCase() === handle
  );
  if (byPlatform) {
    return byPlatform;
  }

  return members.find((member) => {
    const firstWord = member.name.trim().toLowerCase().split(/\s+/)[0] ?? '';
    return firstWord === handle;
  });
}

function resolveMentionChipIdentity(
  segment: MentionSegment,
  members: readonly Sender[] | undefined
): { readonly key: string; readonly sender?: Sender } {
  const handle = segment.text.slice(1).trim().toLowerCase();
  const sender = resolveMentionMember(handle, members);
  return {
    key: sender?.id ?? handle,
    ...(sender ? { sender } : {}),
  };
}

export function extractComposerMentionChips(
  segments: readonly MentionSegment[],
  members: readonly Sender[] | undefined
): readonly ComposerMentionChip[] {
  const chips: ComposerMentionChip[] = [];
  const seenKeys = new Set<string>();

  for (const segment of segments) {
    if (segment.kind !== 'mention') {
      continue;
    }

    const { key, sender } = resolveMentionChipIdentity(segment, members);
    if (!key || seenKeys.has(key)) {
      continue;
    }
    seenKeys.add(key);

    const mentionKind = sender?.kind ?? segment.mentionKind ?? 'agent';
    const platform =
      mentionKind === 'agent'
        ? (segment.platform ??
          (sender?.kind === 'agent'
            ? normalizePlatformKey(
                resolveAgentPlatformMeta(sender).id || sender.platform
              )
            : undefined))
        : undefined;

    chips.push({
      key,
      label: sender?.name ?? segment.text.slice(1),
      rawText: segment.text,
      mentionKind,
      ...(platform ? { platform } : {}),
      ...(sender ? { sender } : {}),
    });
  }

  return chips;
}

export function removeMentionFromText(
  text: string,
  directory: MentionDirectory,
  targetKey: string,
  members: readonly Sender[] | undefined
): string {
  if (!text || !targetKey) {
    return text;
  }

  const segments = tokenizeMentions(text, directory);
  const parts: string[] = [];
  let removedAny = false;
  let removedAtStart = false;
  let collapseNextSpace = false;

  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i];
    if (segment.kind === 'mention') {
      const { key } = resolveMentionChipIdentity(segment, members);
      if (key === targetKey) {
        removedAny = true;
        if (i === 0) {
          removedAtStart = true;
        }
        collapseNextSpace = true;
        continue;
      }
    }

    let chunk = segment.text;
    if (collapseNextSpace) {
      collapseNextSpace = false;
      if (segment.kind === 'text' && chunk.startsWith(' ')) {
        chunk = chunk.slice(1);
      }
    }
    parts.push(chunk);
  }

  if (!removedAny) {
    return text;
  }

  let result = parts.join('');
  if (collapseNextSpace && result.endsWith(' ')) {
    result = result.slice(0, -1);
  }
  if (removedAtStart) {
    result = result.trimStart();
  }
  return result;
}
