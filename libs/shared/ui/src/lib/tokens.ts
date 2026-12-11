import type { AgentWakeState, Sender } from '@chatbot/shared-util-domain';
import { pickAgentAvatarSurface } from './agent-platform-icon';

export const CHATBOT_TOKENS = {
  surfaceCanvas: '#ffffff',
  surfaceMuted: '#f4f7ff',
  surfaceRail: 'linear-gradient(#fff0e7 0%, #feeef2 34%, #f4edfc 64%, #eaedff 100%)',
  surfaceList: 'linear-gradient(#fff7f1 0, #fcfafb 150px, #fafafb 100%)',
  surfaceElevated: 'rgba(255, 255, 255, 0.92)',
  bubbleSelf: '#e3f3ec',
  bubblePeer: '#f5f5f7',
  inkPrimary: '#000000db',
  inkChat: '#141414',
  inkSecondary: '#00000080',
  inkTertiary: '#00000052',
  borderSubtle: '#00000012',
  borderHover: '#00000024',
  modalRadius: '26px',
  easing: [0.22, 1, 0.36, 1] as const,
} as const;

export const PRIMARY_ACTION_BUTTON_CLASS =
  'bg-gradient-to-br from-blue-500 via-indigo-500 to-violet-600 text-white shadow-[0_6px_18px_-4px_rgba(79,70,229,0.5)] hover:brightness-105';

export const WAKE_STATE_META: Record<
  AgentWakeState,
  {
    readonly label: string;
    readonly dotClass: string;
    readonly pillClass: string;
  }
> = {
  online: {
    label: '随时待命',
    dotClass: 'bg-status-online',
    pillClass: 'bg-status-online-bg text-status-online-ink',
  },
  thinking: {
    label: '思考中',
    dotClass: 'bg-sky-500 animate-pulse',
    pillClass: 'bg-sky-500/12 text-sky-700',
  },
  fallback: {
    label: '定时巡检',
    dotClass: 'bg-status-warn',
    pillClass: 'bg-status-warn-bg text-status-warn-ink',
  },
  yielded: {
    label: '已让权',
    dotClass: 'bg-amber-400',
    pillClass: 'bg-amber-500/12 text-amber-700',
  },
  offline: {
    label: '已暂停',
    dotClass: 'bg-ink-subtle',
    pillClass: 'bg-surface-subtle text-ink-muted',
  },
};

export const AVATAR_TONES = [
  'bg-gradient-to-br from-orange-400 via-rose-500 to-pink-500 text-white',
  'bg-gradient-to-br from-blue-500 via-indigo-500 to-violet-500 text-white',
  'bg-gradient-to-br from-sky-400 via-cyan-500 to-teal-500 text-white',
  'bg-gradient-to-br from-emerald-400 via-teal-500 to-cyan-500 text-white',
  'bg-gradient-to-br from-amber-400 via-orange-500 to-rose-500 text-white',
  'bg-gradient-to-br from-fuchsia-500 via-purple-500 to-indigo-500 text-white',
] as const;

export const SELF_AVATAR_TONE =
  'bg-gradient-to-br from-[#b83276] via-[#9f2b68] to-[#831f54] text-white';

export const DEFAULT_PLATFORM_BADGE_TONE =
  'border-fuchsia-300/60 bg-fuchsia-500/12 text-fuchsia-700';

export const PLATFORM_BADGE_TONES: Readonly<Record<string, string>> = {
  claude: 'border-orange-300/60 bg-orange-500/12 text-orange-700',
  cursor: 'border-indigo-300/60 bg-indigo-500/12 text-indigo-700',
  openclaw: 'border-sky-300/60 bg-sky-500/12 text-sky-700',
  deepseek: 'border-sky-300/60 bg-sky-500/12 text-sky-700',
  codex: 'border-emerald-300/60 bg-emerald-500/12 text-emerald-700',
  openai: 'border-emerald-300/60 bg-emerald-500/12 text-emerald-700',
};

export const GROUP_ACCENT_DOTS = [
  'bg-gradient-to-br from-blue-500 to-indigo-500',
  'bg-gradient-to-br from-fuchsia-500 to-pink-500',
  'bg-gradient-to-br from-emerald-400 to-teal-500',
  'bg-gradient-to-br from-amber-400 to-orange-500',
  'bg-gradient-to-br from-sky-400 to-cyan-500',
  'bg-gradient-to-br from-violet-500 to-purple-500',
] as const;

export type AgentBubblePlatformId =
  | 'claude'
  | 'antigravity'
  | 'codex'
  | 'deepseek'
  | 'kimi'
  | 'cursor'
  | 'openclaw'
  | 'qwen'
  | 'grok'
  | 'doubao'
  | 'minimax';

export const DEFAULT_AGENT_BUBBLE_SURFACE = 'bg-bubble-peer';

export const AGENT_BUBBLE_SURFACES: Readonly<
  Record<AgentBubblePlatformId, string>
> = {
  claude: 'bg-bubble-claude ring-1 ring-bubble-claude-border',
  antigravity: 'bg-bubble-antigravity ring-1 ring-bubble-antigravity-border',
  codex: 'bg-bubble-codex ring-1 ring-bubble-codex-border',
  deepseek: 'bg-bubble-deepseek ring-1 ring-bubble-deepseek-border',
  kimi: 'bg-bubble-kimi ring-1 ring-bubble-kimi-border',
  cursor: 'bg-bubble-cursor ring-1 ring-bubble-cursor-border',
  openclaw: 'bg-bubble-openclaw ring-1 ring-bubble-openclaw-border',
  qwen: 'bg-bubble-qwen ring-1 ring-bubble-qwen-border',
  grok: 'bg-bubble-grok ring-1 ring-bubble-grok-border',
  doubao: 'bg-bubble-doubao ring-1 ring-bubble-doubao-border',
  minimax: 'bg-bubble-minimax ring-1 ring-bubble-minimax-border',
};

const AGENT_BUBBLE_PLATFORM_ALIASES: readonly (readonly [
  string,
  AgentBubblePlatformId,
])[] = [
  ['claude_code', 'claude'],
  ['claude-code', 'claude'],
  ['claude', 'claude'],
  ['anthropic', 'claude'],
  ['antigravity', 'antigravity'],
  ['agy', 'antigravity'],
  ['google', 'antigravity'],
  ['codex', 'codex'],
  ['openai', 'codex'],
  ['gpt', 'codex'],
  ['chatgpt', 'codex'],
  ['deepseek', 'deepseek'],
  ['deep_seek', 'deepseek'],
  ['deep-seek', 'deepseek'],
  ['kimi', 'kimi'],
  ['moonshot', 'kimi'],
  ['cursor', 'cursor'],
  ['openclaw', 'openclaw'],
  ['open_claw', 'openclaw'],
  ['open-claw', 'openclaw'],
  ['qwen', 'qwen'],
  ['grok', 'grok'],
  ['xai', 'grok'],
  ['doubao', 'doubao'],
  ['trae', 'doubao'],
  ['minimax', 'minimax'],
];

export function pickAgentBubbleSurface(
  platform?: string,
  ...fallbacks: readonly (string | undefined)[]
): string {
  const candidates = [platform, ...fallbacks]
    .filter((value): value is string => Boolean(value))
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);

  for (const candidate of candidates) {
    for (const [alias, platformId] of AGENT_BUBBLE_PLATFORM_ALIASES) {
      if (candidate === alias) {
        return AGENT_BUBBLE_SURFACES[platformId];
      }
    }
    for (const [alias, platformId] of AGENT_BUBBLE_PLATFORM_ALIASES) {
      if (candidate.includes(alias)) {
        return AGENT_BUBBLE_SURFACES[platformId];
      }
    }
  }

  return DEFAULT_AGENT_BUBBLE_SURFACE;
}

function hashIndex(id: string, modulo: number): number {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) % modulo;
  }
  return Math.abs(hash) % modulo;
}

export function pickAvatarTone(id: string): string {
  return AVATAR_TONES[hashIndex(id, AVATAR_TONES.length)];
}

export function pickSenderAvatarTone(sender: Sender): string {
  if (sender.kind === 'human') {
    return sender.isSelf ? SELF_AVATAR_TONE : pickAvatarTone(sender.id);
  }
  return pickAgentAvatarSurface(sender.platform, sender.badge, sender.id);
}

export function pickPlatformBadgeTone(label: string): string {
  const normalized = label.trim().toLowerCase();
  if (!normalized) {
    return DEFAULT_PLATFORM_BADGE_TONE;
  }
  if (normalized in PLATFORM_BADGE_TONES) {
    return PLATFORM_BADGE_TONES[normalized];
  }
  for (const [key, tone] of Object.entries(PLATFORM_BADGE_TONES)) {
    if (normalized.includes(key)) {
      return tone;
    }
  }
  return DEFAULT_PLATFORM_BADGE_TONE;
}

export function pickGroupDotTone(id: string): string {
  return GROUP_ACCENT_DOTS[hashIndex(id, GROUP_ACCENT_DOTS.length)];
}
