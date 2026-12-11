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

export type MentionPillVariant = 'message' | 'composer';

interface MentionPillPalette {
  readonly message: string;
  readonly composer: string;
}

const HUMAN_PILL_PALETTE: MentionPillPalette = {
  message:
    'inline-flex items-baseline rounded-[6px] bg-status-online-bg px-1.5 py-[0.5px] mx-[1px] font-medium text-brand-human ring-1 ring-inset ring-status-online/25',
  composer:
    'rounded-[5px] bg-status-online-bg text-brand-human shadow-[0_0_0_2px_var(--ui-status-online-bg),0_0_0_3px_rgba(34,162,90,0.22)]',
};

const DEFAULT_AGENT_PILL_PALETTE: MentionPillPalette = {
  message:
    'inline-flex items-baseline rounded-[6px] bg-brand-violet-soft px-1.5 py-[0.5px] mx-[1px] font-medium text-brand-violet ring-1 ring-inset ring-brand-violet/22',
  composer:
    'rounded-[5px] bg-brand-violet-soft text-brand-violet shadow-[0_0_0_2px_var(--ui-brand-violet-soft),0_0_0_3px_rgba(91,71,201,0.22)]',
};

const AGENT_PLATFORM_PILL_PALETTES: Readonly<Record<string, MentionPillPalette>> =
  {
    claude: {
      message:
        'inline-flex items-baseline rounded-[6px] bg-[#fae6d8] px-1.5 py-[0.5px] mx-[1px] font-medium text-[#b44b24] ring-1 ring-inset ring-[#d97757]/25',
      composer:
        'rounded-[5px] bg-[#fae6d8] text-[#b44b24] shadow-[0_0_0_2px_#fae6d8,0_0_0_3px_rgba(217,119,87,0.24)]',
    },
    antigravity: {
      message:
        'inline-flex items-baseline rounded-[6px] bg-[#eee6ff] px-1.5 py-[0.5px] mx-[1px] font-medium text-[#6d28d9] ring-1 ring-inset ring-[#7c3aed]/25',
      composer:
        'rounded-[5px] bg-[#eee6ff] text-[#6d28d9] shadow-[0_0_0_2px_#eee6ff,0_0_0_3px_rgba(124,58,237,0.22)]',
    },
    codex: {
      message:
        'inline-flex items-baseline rounded-[6px] bg-[#e6ecff] px-1.5 py-[0.5px] mx-[1px] font-medium text-[#3730a3] ring-1 ring-inset ring-[#6366f1]/25',
      composer:
        'rounded-[5px] bg-[#e6ecff] text-[#3730a3] shadow-[0_0_0_2px_#e6ecff,0_0_0_3px_rgba(99,102,241,0.22)]',
    },
    deepseek: {
      message:
        'inline-flex items-baseline rounded-[6px] bg-[#dff2fe] px-1.5 py-[0.5px] mx-[1px] font-medium text-[#0369a1] ring-1 ring-inset ring-[#0284c7]/25',
      composer:
        'rounded-[5px] bg-[#dff2fe] text-[#0369a1] shadow-[0_0_0_2px_#dff2fe,0_0_0_3px_rgba(2,132,199,0.22)]',
    },
    kimi: {
      message:
        'inline-flex items-baseline rounded-[6px] bg-[#ede9fe] px-1.5 py-[0.5px] mx-[1px] font-medium text-[#5b21b6] ring-1 ring-inset ring-[#6d28d9]/22',
      composer:
        'rounded-[5px] bg-[#ede9fe] text-[#5b21b6] shadow-[0_0_0_2px_#ede9fe,0_0_0_3px_rgba(109,40,217,0.2)]',
    },
    qwen: {
      message:
        'inline-flex items-baseline rounded-[6px] bg-[#ffedd5] px-1.5 py-[0.5px] mx-[1px] font-medium text-[#c2410c] ring-1 ring-inset ring-[#ea580c]/25',
      composer:
        'rounded-[5px] bg-[#ffedd5] text-[#c2410c] shadow-[0_0_0_2px_#ffedd5,0_0_0_3px_rgba(234,88,12,0.22)]',
    },
    grok: {
      message:
        'inline-flex items-baseline rounded-[6px] bg-[#fce7f3] px-1.5 py-[0.5px] mx-[1px] font-medium text-[#be185d] ring-1 ring-inset ring-[#be185d]/22',
      composer:
        'rounded-[5px] bg-[#fce7f3] text-[#be185d] shadow-[0_0_0_2px_#fce7f3,0_0_0_3px_rgba(190,24,93,0.2)]',
    },
    doubao: {
      message:
        'inline-flex items-baseline rounded-[6px] bg-[#ccfbf1] px-1.5 py-[0.5px] mx-[1px] font-medium text-[#0f766e] ring-1 ring-inset ring-[#0d9488]/25',
      composer:
        'rounded-[5px] bg-[#ccfbf1] text-[#0f766e] shadow-[0_0_0_2px_#ccfbf1,0_0_0_3px_rgba(13,148,136,0.22)]',
    },
    minimax: {
      message:
        'inline-flex items-baseline rounded-[6px] bg-[#ffe4e6] px-1.5 py-[0.5px] mx-[1px] font-medium text-[#be123c] ring-1 ring-inset ring-[#e11d48]/22',
      composer:
        'rounded-[5px] bg-[#ffe4e6] text-[#be123c] shadow-[0_0_0_2px_#ffe4e6,0_0_0_3px_rgba(225,29,72,0.2)]',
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
