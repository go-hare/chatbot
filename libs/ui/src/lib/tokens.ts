import type { AgentWakeState } from '@chatbot/shared-domain';

export const PACHAT_TOKENS = {
  surfaceCanvas: '#ffffff',
  surfaceMuted: '#f5f5f7',
  surfaceElevated: 'rgba(255, 255, 255, 0.84)',
  inkPrimary: '#000000db',
  inkSecondary: '#00000080',
  inkTertiary: '#00000052',
  borderSubtle: '#00000012',
  borderHover: '#00000024',
  modalRadius: '26px',
  easing: [0.22, 1, 0.36, 1] as const,
} as const;

export const WAKE_STATE_META: Record<
  AgentWakeState,
  {
    readonly label: string;
    readonly dotClass: string;
    readonly pillClass: string;
  }
> = {
  online: {
    label: '在线',
    dotClass: 'bg-emerald-500',
    pillClass: 'bg-emerald-500/10 text-emerald-700',
  },
  thinking: {
    label: '思考中',
    dotClass: 'bg-sky-500 animate-pulse',
    pillClass: 'bg-sky-500/10 text-sky-700',
  },
  fallback: {
    label: '本地待命',
    dotClass: 'bg-violet-500',
    pillClass: 'bg-violet-500/10 text-violet-700',
  },
  yielded: {
    label: '已让权',
    dotClass: 'bg-amber-400',
    pillClass: 'bg-amber-500/10 text-amber-700',
  },
  offline: {
    label: '离线',
    dotClass: 'bg-neutral-300',
    pillClass: 'bg-neutral-200/70 text-neutral-500',
  },
};

const AVATAR_TONES = [
  'bg-neutral-900 text-white',
  'bg-sky-600 text-white',
  'bg-indigo-600 text-white',
  'bg-emerald-600 text-white',
  'bg-amber-600 text-white',
  'bg-rose-600 text-white',
] as const;

export function pickAvatarTone(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) % AVATAR_TONES.length;
  }
  return AVATAR_TONES[Math.abs(hash) % AVATAR_TONES.length];
}
