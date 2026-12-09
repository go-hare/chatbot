import type { AgentSender, PairingCode } from '@chatbot/shared-util-domain';

export interface AgentPlatformOption {
  readonly id: string;
  readonly label: string;
  readonly platform: string;
  readonly badge: string;
}

export type ConnectStep =
  | { readonly kind: 'list' }
  | { readonly kind: 'pick' }
  | { readonly kind: 'picked'; readonly platform: AgentPlatformOption }
  | { readonly kind: 'done'; readonly platform: AgentPlatformOption };

export const PRIMARY_PLATFORMS: readonly AgentPlatformOption[] = [
  { id: 'claude', label: 'Claude Code', platform: 'claude', badge: 'Claude' },
  { id: 'codex', label: 'Codex', platform: 'codex', badge: 'Codex' },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    platform: 'deepseek',
    badge: 'DeepSeek',
  },
  { id: 'gemini', label: 'Gemini', platform: 'gemini', badge: 'Gemini' },
  { id: 'cursor', label: 'Cursor', platform: 'cursor', badge: 'Cursor' },
  { id: 'kimi', label: 'Kimi', platform: 'kimi', badge: 'Kimi' },
  { id: 'qwen', label: 'Qwen', platform: 'qwen', badge: 'Qwen' },
  {
    id: 'openclaw',
    label: 'OpenClaw',
    platform: 'openclaw',
    badge: 'OpenClaw',
  },
];

export const MORE_PLATFORMS: readonly AgentPlatformOption[] = [
  { id: 'glm', label: 'GLM', platform: 'glm', badge: 'GLM' },
  { id: 'grok', label: 'Grok', platform: 'grok', badge: 'Grok' },
  { id: 'doubao', label: '豆包', platform: 'doubao', badge: '豆包' },
  { id: 'minimax', label: 'MiniMax', platform: 'minimax', badge: 'MiniMax' },
];

export const CUSTOM_PLATFORM: AgentPlatformOption = {
  id: 'custom',
  label: '自定义 Agent',
  platform: 'custom',
  badge: 'CLI',
};

const ALL_PLATFORMS: readonly AgentPlatformOption[] = [
  ...PRIMARY_PLATFORMS,
  ...MORE_PLATFORMS,
  CUSTOM_PLATFORM,
];

export function findPlatformOption(
  platformKey: string | null | undefined
): AgentPlatformOption | null {
  if (!platformKey) {
    return null;
  }
  const normalized = platformKey.trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  return (
    ALL_PLATFORMS.find(
      (option) =>
        option.id.toLowerCase() === normalized ||
        option.platform.toLowerCase() === normalized ||
        option.badge.toLowerCase() === normalized ||
        normalized.includes(option.id.toLowerCase())
    ) ?? null
  );
}

export function toPlatformSender(option: AgentPlatformOption): AgentSender {
  return {
    kind: 'agent',
    id: `platform-${option.id}`,
    name: option.label,
    platform: option.platform,
    badge: option.badge,
    wakeState: 'online',
  };
}

export function buildPairingPrompt(
  platform: AgentPlatformOption,
  pairing: PairingCode | null,
  groupName: string
): string {
  const code = pairing?.code ?? '•••-•••';
  const groupSegment = groupName ? `群聊「${groupName}」` : '当前群聊';
  return `请帮我接入 Chatbot ${groupSegment}，执行：chatbot pair ${code} --platform ${platform.id} --name "${platform.label}"`;
}
