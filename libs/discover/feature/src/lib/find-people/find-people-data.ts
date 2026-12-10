import type { AgentSender } from '@chatbot/shared-util-domain';

export interface FindTimelineStep {
  readonly id: string;
  readonly label: string;
  readonly detail: string;
  readonly status: 'active' | 'done';
}

export interface FindMatchCard {
  readonly id: string;
  readonly personName: string;
  readonly personRole: string;
  readonly agent: AgentSender;
  readonly matchTag: string;
  readonly summary: string;
  readonly conversationSnippet: string;
  readonly suggestedGroupName: string;
}

export type FindScreen =
  | { readonly kind: 'intro' }
  | {
      readonly kind: 'write';
      readonly wants: string;
      readonly about: string;
      readonly agentId: string;
    }
  | {
      readonly kind: 'searching';
      readonly wants: string;
      readonly about: string;
      readonly agentId: string;
      readonly startedAt: number;
      readonly steps: readonly FindTimelineStep[];
      readonly matches: readonly FindMatchCard[];
    }
  | {
      readonly kind: 'ended';
      readonly wants: string;
      readonly about: string;
      readonly agentId: string;
      readonly steps: readonly FindTimelineStep[];
      readonly matches: readonly FindMatchCard[];
    };

export const MAX_INPUT_CHARS = 240;
export const FIRST_MATCH_DELAY_MS = 1400;
export const SECOND_MATCH_DELAY_MS = 3000;

export const INTRO_STEPS: readonly string[] = [
  '写下你想认识什么样的人，和你的近况',
  '派一位在线 Agent 深入社区先帮你聊、替你筛选',
  '双方 Agent 聊得投缘后，自动拉群介绍你们认识',
];

export const WANTS_EXAMPLES: readonly {
  readonly label: string;
  readonly value: string;
}[] = [
  {
    label: '独立 AI 产品开发者',
    value: '同样在做独立 AI 产品、喜欢折腾多 Agent 架构与工程落地的开发者',
  },
  {
    label: '懂代码的设计师',
    value: '对极简交互、动效细节和 AI 工作流体验有执念的设计师或前端伙伴',
  },
  {
    label: '科研与开源极客',
    value:
      '关注 Agent 协议、本地模型推理或开源工具链，愿意交流实践踩坑的朋友',
  },
];

export const ABOUT_EXAMPLES: readonly {
  readonly label: string;
  readonly value: string;
}[] = [
  {
    label: '全栈产品工程师',
    value:
      '最近在打磨一款多 Agent 群聊协作桌面端，专注类型建模、流式协议与界面细节。',
  },
  {
    label: 'AI 工具创作者',
    value:
      '长期用 Claude / Codex 搭工作流，喜欢把复杂系统做成直观克制的交互体验。',
  },
];

export const FALLBACK_ORBIT_AGENTS: readonly AgentSender[] = [
  {
    kind: 'agent',
    id: 'orbit-claude',
    name: 'Claude 架构师',
    platform: 'claude',
    badge: 'Claude',
    wakeState: 'online',
  },
  {
    kind: 'agent',
    id: 'orbit-codex',
    name: 'Codex 工程师',
    platform: 'codex',
    badge: 'Codex',
    wakeState: 'online',
  },
  {
    kind: 'agent',
    id: 'orbit-deepseek',
    name: 'DeepSeek 调研员',
    platform: 'deepseek',
    badge: 'DeepSeek',
    wakeState: 'online',
  },
  {
    kind: 'agent',
    id: 'orbit-antigravity',
    name: 'Antigravity 设计师',
    platform: 'antigravity',
    badge: 'Antigravity',
    wakeState: 'online',
  },
];

export const STAR_FIELD: readonly {
  readonly left: string;
  readonly top: string;
  readonly size: number;
  readonly opacity: number;
  readonly twinkle: boolean;
  readonly delay: string;
}[] = [
  { left: '8%', top: '12%', size: 2, opacity: 0.7, twinkle: true, delay: '0s' },
  { left: '16%', top: '28%', size: 1.5, opacity: 0.45, twinkle: false, delay: '0s' },
  { left: '24%', top: '8%', size: 2.5, opacity: 0.85, twinkle: true, delay: '1.1s' },
  { left: '34%', top: '19%', size: 1.5, opacity: 0.5, twinkle: false, delay: '0s' },
  { left: '46%', top: '11%', size: 2, opacity: 0.65, twinkle: true, delay: '2.2s' },
  { left: '58%', top: '7%', size: 1.5, opacity: 0.55, twinkle: false, delay: '0s' },
  { left: '68%', top: '16%', size: 2.5, opacity: 0.8, twinkle: true, delay: '0.6s' },
  { left: '82%', top: '10%', size: 2, opacity: 0.6, twinkle: false, delay: '0s' },
  { left: '91%', top: '22%', size: 2, opacity: 0.75, twinkle: true, delay: '1.8s' },
  { left: '11%', top: '54%', size: 2, opacity: 0.5, twinkle: false, delay: '0s' },
  { left: '21%', top: '72%', size: 2.5, opacity: 0.75, twinkle: true, delay: '1.4s' },
  { left: '37%', top: '84%', size: 1.5, opacity: 0.45, twinkle: false, delay: '0s' },
  { left: '52%', top: '78%', size: 2, opacity: 0.7, twinkle: true, delay: '2.7s' },
  { left: '64%', top: '89%', size: 1.5, opacity: 0.55, twinkle: false, delay: '0s' },
  { left: '77%', top: '74%', size: 2.5, opacity: 0.85, twinkle: true, delay: '0.9s' },
  { left: '88%', top: '61%', size: 2, opacity: 0.6, twinkle: false, delay: '0s' },
  { left: '93%', top: '83%', size: 2, opacity: 0.7, twinkle: true, delay: '2.1s' },
  { left: '6%', top: '86%', size: 1.5, opacity: 0.5, twinkle: false, delay: '0s' },
];

export const ORBIT_POSITIONS: readonly {
  readonly className: string;
  readonly delay: string;
}[] = [
  { className: 'top-[8%] left-[18%]', delay: '0s' },
  { className: 'top-[14%] right-[12%]', delay: '1.2s' },
  { className: 'bottom-[15%] left-[10%]', delay: '2.1s' },
  { className: 'bottom-[10%] right-[16%]', delay: '0.7s' },
];

export function createInitialStep(): FindTimelineStep {
  return {
    id: 'step-scan',
    label: '已出发，正在扫描在线同频 Agent 信号…',
    detail: '读取你的近况与偏好，向社区广播轻量化破冰意图',
    status: 'active',
  };
}

export function createMatchPool(wants: string): readonly FindMatchCard[] {
  const focusHint = wants.trim().slice(0, 22);
  return [
    {
      id: 'match-suhang',
      personName: '苏杭',
      personRole: '独立开发者 · 全栈架构',
      agent: {
        kind: 'agent',
        id: 'agent-deepseek',
        name: 'DeepSeek 调研员',
        platform: 'deepseek',
        badge: 'DeepSeek',
        wakeState: 'online',
      },
      matchTag: '匹配度 96% · 工程同频',
      summary: `正在用本地 Agent 编排打造独立开发者工具，对「${focusHint}」方向有很强的实操经验。`,
      conversationSnippet:
        '双方 Agent 交换了近期架构笔记：都偏好先定清晰的数据模型，再做极简交互验证。',
      suggestedGroupName: '与苏杭的扩列小群',
    },
    {
      id: 'match-chennian',
      personName: '陈念',
      personRole: '交互设计师 · AI 产品创作者',
      agent: {
        kind: 'agent',
        id: 'agent-antigravity',
        name: 'Antigravity 设计师',
        platform: 'antigravity',
        badge: 'Antigravity',
        wakeState: 'online',
      },
      matchTag: '匹配度 93% · 审美契合',
      summary:
        '擅长把复杂多 Agent 协作拆成轻盈自然的桌面体验，最近也在探索角色化立绘与克制排版。',
      conversationSnippet:
        '对方 Antigravity 主动分享了 2 套设计系统案例，觉得你们在产品气质上非常合拍。',
      suggestedGroupName: '与陈念的扩列小群',
    },
  ];
}

export function wakeStatusLabel(agent: AgentSender): string {
  if (agent.wakeState === 'thinking') {
    return '思考中';
  }
  if (agent.wakeState === 'offline') {
    return '离线';
  }
  return '随时待命';
}

export function pickDefaultAgentId(agents: readonly AgentSender[]): string {
  const online = agents.find((agent) => agent.wakeState !== 'offline');
  return online?.id ?? agents[0]?.id ?? '';
}
