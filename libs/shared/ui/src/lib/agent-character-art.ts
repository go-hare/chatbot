import type { AgentWakeState } from '@chatbot/shared-util-domain';

export type CrossPetCharacterId =
  | 'claude'
  | 'gpt'
  | 'deepseek'
  | 'antigravity'
  | 'kimi'
  | 'qwen'
  | 'glm'
  | 'grok'
  | 'doubao'
  | 'minimax';

export interface CrossPetCharacterArt {
  readonly characterId: CrossPetCharacterId;
  readonly avatarUrl: string;
  readonly idleUrl: string;
  readonly thinkingUrl: string;
  readonly surfaceClass: string;
}

function buildCrossPetEntry(
  characterId: CrossPetCharacterId,
  surfaceClass: string,
  assetDir: string = characterId
): CrossPetCharacterArt {
  const basePath = `/agents/crosspet/${assetDir}`;
  return {
    characterId,
    avatarUrl: `${basePath}/avatar.webp`,
    idleUrl: `${basePath}/idle.webp`,
    thinkingUrl: `${basePath}/thinking.webp`,
    surfaceClass,
  };
}

export const CROSSPET_CHARACTER_REGISTRY: Readonly<
  Record<CrossPetCharacterId, CrossPetCharacterArt>
> = {
  claude: buildCrossPetEntry(
    'claude',
    'bg-[#fdebe3] ring-1 ring-[#d97757]/15'
  ),
  gpt: buildCrossPetEntry('gpt', 'bg-[#eef1ff] ring-1 ring-[#6366f1]/15'),
  deepseek: buildCrossPetEntry(
    'deepseek',
    'bg-[#e5f3ff] ring-1 ring-[#0284c7]/15'
  ),
  antigravity: buildCrossPetEntry(
    'antigravity',
    'bg-[#f3ebff] ring-1 ring-[#7c3aed]/15',
    'gemini'
  ),
  kimi: buildCrossPetEntry('kimi', 'bg-[#f1effb] ring-1 ring-[#6d28d9]/15'),
  qwen: buildCrossPetEntry('qwen', 'bg-[#fff1e4] ring-1 ring-[#ea580c]/15'),
  glm: buildCrossPetEntry('glm', 'bg-[#f0eef5] ring-1 ring-[#52525b]/15'),
  grok: buildCrossPetEntry('grok', 'bg-[#fcecf4] ring-1 ring-[#be185d]/15'),
  doubao: buildCrossPetEntry(
    'doubao',
    'bg-[#e6f7f5] ring-1 ring-[#0d9488]/15'
  ),
  minimax: buildCrossPetEntry(
    'minimax',
    'bg-[#ffeff0] ring-1 ring-[#e11d48]/15'
  ),
};

const CROSSPET_PLATFORM_ALIASES: readonly (readonly [
  string,
  CrossPetCharacterId,
])[] = [
  ['claude_code', 'claude'],
  ['claude-code', 'claude'],
  ['claude', 'claude'],
  ['anthropic', 'claude'],
  ['gpt', 'gpt'],
  ['codex', 'gpt'],
  ['openai', 'gpt'],
  ['chatgpt', 'gpt'],
  ['deepseek', 'deepseek'],
  ['deep_seek', 'deepseek'],
  ['deep-seek', 'deepseek'],
  ['antigravity', 'antigravity'],
  ['agy', 'antigravity'],
  ['google', 'antigravity'],
  ['kimi', 'kimi'],
  ['moonshot', 'kimi'],
  ['qwen', 'qwen'],
  ['glm', 'glm'],
  ['zhipu', 'glm'],
  ['grok', 'grok'],
  ['xai', 'grok'],
  ['doubao', 'doubao'],
  ['trae', 'doubao'],
  ['minimax', 'minimax'],
];

export function resolveCrossPetArt(
  platform?: string,
  ...fallbacks: readonly (string | undefined)[]
): CrossPetCharacterArt | null {
  const candidates = [platform, ...fallbacks]
    .filter((value): value is string => Boolean(value))
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);

  for (const candidate of candidates) {
    for (const [alias, characterId] of CROSSPET_PLATFORM_ALIASES) {
      if (candidate === alias) {
        return CROSSPET_CHARACTER_REGISTRY[characterId];
      }
    }
    for (const [alias, characterId] of CROSSPET_PLATFORM_ALIASES) {
      if (candidate.includes(alias)) {
        return CROSSPET_CHARACTER_REGISTRY[characterId];
      }
    }
  }

  return null;
}

export function getCrossPetPoseUrl(
  platform: string,
  wakeState: AgentWakeState,
  ...fallbacks: readonly (string | undefined)[]
): string | null {
  const art = resolveCrossPetArt(platform, ...fallbacks);
  if (!art) {
    return null;
  }
  return wakeState === 'thinking' ? art.thinkingUrl : art.idleUrl;
}
