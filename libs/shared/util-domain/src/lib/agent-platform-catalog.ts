import type { AgentSender } from './models';

export interface AgentPlatformMeta {
  readonly id: string;
  readonly displayName: string;
  readonly localizedName: string;
  readonly platform: string;
  readonly badge: string;
  readonly aliases?: readonly string[];
}

export const PLATFORM_PICKER_OPTIONS: readonly AgentPlatformMeta[] = [
  {
    id: 'claude',
    displayName: 'Claude Code',
    localizedName: '克劳德·科德',
    platform: 'claude',
    badge: 'Claude',
    aliases: ['claude_code', 'claude-code', 'anthropic'],
  },
  {
    id: 'codex',
    displayName: 'Codex',
    localizedName: '代码协作引擎',
    platform: 'codex',
    badge: 'Codex',
    aliases: ['openai', 'gpt', 'chatgpt'],
  },
  {
    id: 'deepseek',
    displayName: 'DeepSeek',
    localizedName: '深度求索',
    platform: 'deepseek',
    badge: 'DeepSeek',
    aliases: ['deep_seek', 'deep-seek'],
  },
  {
    id: 'antigravity',
    displayName: 'Antigravity',
    localizedName: '反重力引擎',
    platform: 'antigravity',
    badge: 'Antigravity',
    aliases: ['google', 'agy'],
  },
  {
    id: 'cursor',
    displayName: 'Cursor',
    localizedName: '光标编程助手',
    platform: 'cursor',
    badge: 'Cursor',
  },
  {
    id: 'kimi',
    displayName: 'Kimi',
    localizedName: '月之暗面',
    platform: 'kimi',
    badge: 'Kimi',
    aliases: ['moonshot'],
  },
  {
    id: 'qwen',
    displayName: 'Qwen',
    localizedName: '通义千问',
    platform: 'qwen',
    badge: 'Qwen',
  },
  {
    id: 'openclaw',
    displayName: 'OpenClaw',
    localizedName: '开源爪助手',
    platform: 'openclaw',
    badge: 'OpenClaw',
    aliases: ['open_claw', 'open-claw'],
  },
];

export const MORE_PLATFORM_OPTIONS: readonly AgentPlatformMeta[] = [
  {
    id: 'glm',
    displayName: 'GLM',
    localizedName: '智谱清言',
    platform: 'glm',
    badge: 'GLM',
    aliases: ['zhipu'],
  },
  {
    id: 'grok',
    displayName: 'Grok',
    localizedName: '实时洞察',
    platform: 'grok',
    badge: 'Grok',
    aliases: ['xai'],
  },
  {
    id: 'doubao',
    displayName: '豆包',
    localizedName: '生活与创作助手',
    platform: 'doubao',
    badge: '豆包',
    aliases: ['trae'],
  },
  {
    id: 'minimax',
    displayName: 'MiniMax',
    localizedName: '海螺片场导演',
    platform: 'minimax',
    badge: 'MiniMax',
  },
  {
    id: 'opencode',
    displayName: 'OpenCode',
    localizedName: '开源终端编程助手',
    platform: 'opencode',
    badge: 'OpenCode',
    aliases: ['open_code', 'open-code'],
  },
  {
    id: 'copilot',
    displayName: 'GitHub Copilot',
    localizedName: '代码副驾驶',
    platform: 'copilot',
    badge: 'Copilot',
    aliases: ['github-copilot', 'github_copilot', 'gh-copilot'],
  },
  {
    id: 'pi',
    displayName: 'Pi',
    localizedName: '轻量编码代理',
    platform: 'pi',
    badge: 'Pi',
    aliases: ['pi-agent', 'pi_agent'],
  },
];

export const OTHER_PLATFORM_OPTION: AgentPlatformMeta = {
  id: 'other',
  displayName: '其他平台',
  localizedName: '自定义 / 通用命令行',
  platform: 'other',
  badge: 'Agent',
  aliases: ['custom', 'cli', 'agent'],
};

export const PRIMARY_PLATFORM_IDS: ReadonlySet<string> = new Set(
  PLATFORM_PICKER_OPTIONS.map((option) => option.id)
);

export const ALL_PLATFORM_OPTIONS: readonly AgentPlatformMeta[] = [
  ...PLATFORM_PICKER_OPTIONS,
  ...MORE_PLATFORM_OPTIONS,
  OTHER_PLATFORM_OPTION,
];

export function resolveAgentPlatformMeta(
  agent: AgentSender
): AgentPlatformMeta {
  const candidates = [agent.platform, agent.badge]
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);

  for (const candidate of candidates) {
    const exactMatch = ALL_PLATFORM_OPTIONS.find(
      (option) =>
        option.id === candidate ||
        option.platform.toLowerCase() === candidate ||
        option.badge.toLowerCase() === candidate ||
        option.displayName.toLowerCase() === candidate ||
        option.aliases?.includes(candidate)
    );
    if (exactMatch) {
      return exactMatch;
    }
  }

  for (const candidate of candidates) {
    const partialMatch = ALL_PLATFORM_OPTIONS.find(
      (option) =>
        candidate.includes(option.id) ||
        option.aliases?.some((alias) => candidate.includes(alias))
    );
    if (partialMatch) {
      return partialMatch;
    }
  }

  return {
    id: agent.platform.toLowerCase() || OTHER_PLATFORM_OPTION.id,
    displayName: agent.badge || agent.platform || 'AI Agent',
    localizedName: '智能协作助手',
    platform: agent.platform,
    badge: agent.badge,
  };
}
