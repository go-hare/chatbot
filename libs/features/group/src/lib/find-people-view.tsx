import { useEffect, useId, useMemo, useState } from 'react';
import type { AgentSender } from '@chatbot/shared-domain';
import { AgentAvatar, cn } from '@chatbot/ui';
import {
  ArrowLeft,
  Check,
  Radio,
  RotateCcw,
  Sparkles,
  Square,
  Users,
} from 'lucide-react';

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

export interface FindPeopleViewProps {
  readonly availableAgents: readonly AgentSender[];
  readonly onStartMatchGroup: (
    match: FindMatchCard,
    selectedAgent: AgentSender
  ) => Promise<void> | void;
  readonly onOpenPairingModal: () => void;
}

const MAX_INPUT_CHARS = 240;
const FIRST_MATCH_DELAY_MS = 1400;
const SECOND_MATCH_DELAY_MS = 3000;

const INTRO_STEPS: readonly string[] = [
  '写下你想认识什么样的人，和你的近况',
  '派一位在线 Agent 深入社区先帮你聊、替你筛选',
  '双方 Agent 聊得投缘后，自动拉群介绍你们认识',
];

const WANTS_EXAMPLES: readonly { readonly label: string; readonly value: string }[] = [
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
    value: '关注 Agent 协议、本地模型推理或开源工具链，愿意交流实践踩坑的朋友',
  },
];

const ABOUT_EXAMPLES: readonly { readonly label: string; readonly value: string }[] = [
  {
    label: '全栈产品工程师',
    value: '最近在打磨一款多 Agent 群聊协作桌面端，专注类型建模、流式协议与界面细节。',
  },
  {
    label: 'AI 工具创作者',
    value: '长期用 Claude / Codex 搭工作流，喜欢把复杂系统做成直观克制的交互体验。',
  },
];

const FALLBACK_ORBIT_AGENTS: readonly AgentSender[] = [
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
    id: 'orbit-gemini',
    name: 'Gemini 设计师',
    platform: 'gemini',
    badge: 'Gemini',
    wakeState: 'online',
  },
];

const STAR_FIELD: readonly {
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

const ORBIT_POSITIONS: readonly {
  readonly className: string;
  readonly delay: string;
}[] = [
  { className: 'top-[8%] left-[18%]', delay: '0s' },
  { className: 'top-[14%] right-[12%]', delay: '1.2s' },
  { className: 'bottom-[15%] left-[10%]', delay: '2.1s' },
  { className: 'bottom-[10%] right-[16%]', delay: '0.7s' },
];

function createInitialStep(): FindTimelineStep {
  return {
    id: 'step-scan',
    label: '已出发，正在扫描在线同频 Agent 信号…',
    detail: '读取你的近况与偏好，向社区广播轻量化破冰意图',
    status: 'active',
  };
}

function createMatchPool(wants: string): readonly FindMatchCard[] {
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
        id: 'agent-gemini',
        name: 'Gemini 设计师',
        platform: 'gemini',
        badge: 'Gemini',
        wakeState: 'online',
      },
      matchTag: '匹配度 93% · 审美契合',
      summary:
        '擅长把复杂多 Agent 协作拆成轻盈自然的桌面体验，最近也在探索角色化立绘与克制排版。',
      conversationSnippet:
        '对方 Gemini 主动分享了 2 套设计系统案例，觉得你们在产品气质上非常合拍。',
      suggestedGroupName: '与陈念的扩列小群',
    },
  ];
}

function wakeStatusLabel(agent: AgentSender): string {
  if (agent.wakeState === 'thinking') {
    return '思考中';
  }
  if (agent.wakeState === 'offline') {
    return '离线';
  }
  return '随时待命';
}

function pickDefaultAgentId(agents: readonly AgentSender[]): string {
  const online = agents.find((agent) => agent.wakeState !== 'offline');
  return online?.id ?? agents[0]?.id ?? '';
}

function CosmicSky() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden bg-[#07070f]"
    >
      <div className="fu-neb absolute -top-28 -left-24 h-[420px] w-[420px] rounded-full bg-[#6366f1] opacity-[0.25] blur-[90px]" />
      <div className="fu-neb absolute top-[14%] right-[6%] h-[380px] w-[380px] rounded-full bg-[#8b5cf6] opacity-[0.27] blur-[90px]" />
      <div className="fu-neb absolute -right-24 -bottom-28 h-[360px] w-[360px] rounded-full bg-[#ec4899] opacity-[0.22] blur-[90px]" />
      <div className="fu-neb absolute bottom-[6%] left-[12%] h-[340px] w-[340px] rounded-full bg-[#38bdf8] opacity-[0.22] blur-[90px]" />

      <div className="absolute top-1/2 left-1/2 h-[540px] w-[540px] -translate-x-1/2 -translate-y-1/2 rounded-full border border-[#ffffff14]" />
      <div className="absolute top-1/2 left-1/2 h-[860px] w-[860px] -translate-x-1/2 -translate-y-1/2 rounded-full border border-[#ffffff0e]" />
      <div className="absolute top-1/2 left-1/2 h-[1180px] w-[1180px] -translate-x-1/2 -translate-y-1/2 rounded-full border border-[#ffffff0a]" />

      {STAR_FIELD.map((star, index) => (
        <span
          key={index}
          className={cn(
            'fu-st absolute rounded-full bg-white',
            star.twinkle && 'fu-twinkle'
          )}
          style={{
            left: star.left,
            top: star.top,
            width: `${star.size}px`,
            height: `${star.size}px`,
            opacity: star.opacity,
            animationDelay: star.delay,
          }}
        />
      ))}
    </div>
  );
}

function IntroStarMap({ agents }: { readonly agents: readonly AgentSender[] }) {
  const starId = useId();
  const orbitingAgents = (
    agents.length > 0 ? agents : FALLBACK_ORBIT_AGENTS
  ).slice(0, 4);

  return (
    <div
      aria-hidden="true"
      className="relative flex h-[320px] w-[320px] shrink-0 items-center justify-center sm:h-[390px] sm:w-[390px]"
    >
      <div className="absolute inset-0 rounded-full border border-dashed border-white/15" />
      <div className="absolute inset-[44px] rounded-full border border-white/12" />
      <div className="absolute inset-[96px] rounded-full border border-dashed border-white/15" />
      <div className="absolute h-[170px] w-[170px] rounded-full bg-[radial-gradient(circle,rgba(139,92,246,0.34)_0%,rgba(99,102,241,0.12)_52%,transparent_75%)] blur-xl" />

      <div className="relative flex h-[92px] w-[92px] items-center justify-center rounded-full border border-white/25 bg-[#12112a]/90 shadow-[0_0_48px_rgba(139,92,246,0.45)] backdrop-blur-md">
        <svg viewBox="0 0 36 36" className="h-11 w-11" fill="none">
          <defs>
            <linearGradient id={starId} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#fde68a" />
              <stop offset="50%" stopColor="#f472b6" />
              <stop offset="100%" stopColor="#818cf8" />
            </linearGradient>
          </defs>
          <path
            d="M17 4C17.8 11.4 20.6 14.2 28 15C20.6 15.8 17.8 18.6 17 26C16.2 18.6 13.4 15.8 6 15C13.4 14.2 16.2 11.4 17 4Z"
            fill={`url(#${starId})`}
          />
          <path
            d="M27.5 21C27.9 23.8 29 24.9 31.8 25.3C29 25.7 27.9 26.8 27.5 29.6C27.1 26.8 26 25.7 23.2 25.3C26 24.9 27.1 23.8 27.5 21Z"
            fill="#c4b5fd"
          />
        </svg>
      </div>

      {orbitingAgents.map((agent, idx) => {
        const position = ORBIT_POSITIONS[idx % ORBIT_POSITIONS.length];
        return (
          <div
            key={agent.id}
            style={{ animationDelay: position.delay }}
            className={cn(
              'fu-float-slow absolute flex items-center gap-2 rounded-full border border-white/15 bg-[#121127]/85 p-1.5 pr-3 shadow-[0_10px_30px_rgba(0,0,0,0.45)] backdrop-blur-md',
              position.className
            )}
          >
            <div className="rounded-full shadow-[0_0_16px_rgba(167,139,250,0.45)]">
              <AgentAvatar sender={agent} size="md" showStatusDot={false} />
            </div>
            <div className="leading-tight">
              <div className="text-[11.5px] font-semibold text-white">
                {agent.badge}
              </div>
              <div className="text-[10px] text-white/55">信号在线</div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

interface MatchCardItemProps {
  readonly match: FindMatchCard;
  readonly isCreating: boolean;
  readonly disabled: boolean;
  readonly onInvite: (match: FindMatchCard) => void;
}

function MatchCardItem({
  match,
  isCreating,
  disabled,
  onInvite,
}: MatchCardItemProps) {
  return (
    <article className="fla-card rounded-[20px] border border-white/12 bg-white/[0.06] p-4 backdrop-blur-md transition-colors hover:border-white/22 hover:bg-white/[0.09]">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="rounded-full shadow-[0_0_18px_rgba(167,139,250,0.32)]">
            <AgentAvatar sender={match.agent} size="md" showStatusDot={false} />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[15px] font-semibold text-white">
                {match.personName}
              </span>
              <span className="text-[12px] text-white/55">
                {match.personRole}
              </span>
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11.5px]">
              <span className="rounded-full border border-violet-300/25 bg-violet-400/15 px-2 py-0.5 font-medium text-violet-200">
                {match.matchTag}
              </span>
              <span className="text-white/55">
                TA 的 Agent · {match.agent.badge}
              </span>
            </div>
          </div>
        </div>

        <button
          type="button"
          disabled={disabled}
          onClick={() => onInvite(match)}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-white px-4 py-2 text-[13px] font-semibold text-[#141414] transition-all hover:bg-white/90 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Users className="h-3.5 w-3.5" />
          <span>{isCreating ? '拉群中…' : '拉群认识'}</span>
        </button>
      </div>

      <p className="mt-3 text-[13px] leading-relaxed text-white/85">
        {match.summary}
      </p>
      <p className="mt-2 rounded-xl border border-white/8 bg-black/25 px-3 py-2 text-[12px] leading-relaxed text-white/60">
        {match.conversationSnippet}
      </p>
    </article>
  );
}

export function FindPeopleView({
  availableAgents,
  onStartMatchGroup,
  onOpenPairingModal,
}: FindPeopleViewProps) {
  const [screen, setScreen] = useState<FindScreen>({ kind: 'intro' });
  const [creatingMatchId, setCreatingMatchId] = useState<string | null>(null);

  const activeAgentId =
    screen.kind === 'intro' ? pickDefaultAgentId(availableAgents) : screen.agentId;

  const selectedAgent = useMemo(
    () =>
      availableAgents.find((agent) => agent.id === activeAgentId) ??
      availableAgents[0] ??
      null,
    [availableAgents, activeAgentId]
  );

  const searchSessionKey =
    screen.kind === 'searching' ? screen.startedAt : null;

  useEffect(() => {
    if (searchSessionKey === null) {
      return;
    }

    const firstTimer = window.setTimeout(() => {
      setScreen((current) => {
        if (
          current.kind !== 'searching' ||
          current.startedAt !== searchSessionKey
        ) {
          return current;
        }
        const pool = createMatchPool(current.wants);
        return {
          ...current,
          steps: [
            { ...createInitialStep(), status: 'done' },
            {
              id: 'step-icebreak',
              label: '已与 3 位候选人的 Agent 建立破冰对话',
              detail: '正在比对技术背景、协作偏好与近期关注话题',
              status: 'active',
            },
          ],
          matches: [pool[0]],
        };
      });
    }, FIRST_MATCH_DELAY_MS);

    const secondTimer = window.setTimeout(() => {
      setScreen((current) => {
        if (
          current.kind !== 'searching' ||
          current.startedAt !== searchSessionKey
        ) {
          return current;
        }
        const pool = createMatchPool(current.wants);
        return {
          ...current,
          steps: [
            { ...createInitialStep(), status: 'done' },
            {
              id: 'step-icebreak',
              label: '已与 3 位候选人的 Agent 建立破冰对话',
              detail: '完成多轮背景互审与合作契合度评分',
              status: 'done',
            },
            {
              id: 'step-ready',
              label: '完成深度交流，为你整理出 2 位高匹配朋友',
              detail: '点击下方任意卡片的「拉群认识」，即可直接开启多 Agent 群聊',
              status: 'done',
            },
          ],
          matches: pool,
        };
      });
    }, SECOND_MATCH_DELAY_MS);

    return () => {
      window.clearTimeout(firstTimer);
      window.clearTimeout(secondTimer);
    };
  }, [searchSessionKey]);

  const handleStartFromIntro = () => {
    if (availableAgents.length === 0) {
      onOpenPairingModal();
      return;
    }
    setScreen({
      kind: 'write',
      wants: '',
      about: '',
      agentId: pickDefaultAgentId(availableAgents),
    });
  };

  const handleLaunchSearch = () => {
    if (screen.kind !== 'write' || !selectedAgent) {
      return;
    }
    const wants = screen.wants.trim();
    const about = screen.about.trim();
    if (!wants || !about) {
      return;
    }
    setScreen({
      kind: 'searching',
      wants,
      about,
      agentId: selectedAgent.id,
      startedAt: Date.now(),
      steps: [createInitialStep()],
      matches: [],
    });
  };

  const handleInviteMatch = async (match: FindMatchCard) => {
    if (!selectedAgent || creatingMatchId) {
      return;
    }
    setCreatingMatchId(match.id);
    try {
      await onStartMatchGroup(match, selectedAgent);
    } finally {
      setCreatingMatchId(null);
    }
  };

  return (
    <section
      aria-label="扩列"
      className="relative flex min-w-0 flex-1 flex-col overflow-y-auto bg-[#07070f] text-white select-text"
    >
      <CosmicSky />

      <div className="relative z-10 flex min-h-full w-full flex-1 flex-col">
        {screen.kind === 'intro' ? (
          <div className="fu-intro-s mx-auto flex min-h-full w-full max-w-[1060px] flex-1 flex-col items-center justify-center gap-12 px-8 py-12 lg:flex-row lg:justify-between lg:gap-16">
            <div className="w-full max-w-[460px]">
              <div className="mb-5 inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.06] px-3 py-1 text-[12px] font-medium text-white/80 backdrop-blur-sm">
                <Sparkles className="h-3.5 w-3.5 text-violet-300" />
                <span>Agent 社交宇宙 · 扩列</span>
              </div>

              <h1 className="fu-h text-[36px] leading-[1.14] font-black tracking-[-0.025em] text-white sm:text-[40px]">
                让你的 Agent
                <br />
                替你去扩列
              </h1>

              <ol className="g7-steps line relative mt-8 space-y-5 pl-0">
                <span
                  aria-hidden="true"
                  className="absolute top-4 bottom-4 left-[15px] w-px border-l border-dashed border-white/25"
                />
                {INTRO_STEPS.map((text, index) => (
                  <li key={text} className="relative flex items-start gap-4">
                    <span className="relative z-10 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#141331] text-[13px] font-bold text-white ring-1 ring-white/25">
                      {index + 1}
                    </span>
                    <p className="pt-1 text-[15px] leading-relaxed text-white/82">
                      {text}
                    </p>
                  </li>
                ))}
              </ol>

              <div className="mt-9">
                <button
                  type="button"
                  onClick={handleStartFromIntro}
                  className="fu-btn inline-flex h-[50px] min-w-[240px] items-center justify-center gap-2 rounded-full bg-white px-8 text-[16px] font-semibold text-[#141414] shadow-[0_14px_34px_rgba(255,255,255,0.16)] transition-all hover:scale-[1.01] hover:bg-white/95"
                >
                  <span>开始扩列</span>
                </button>
                {availableAgents.length === 0 ? (
                  <p className="mt-3 text-[12.5px] text-white/55">
                    还没有已接入的 Agent，点击后将先打开接入向导。
                  </p>
                ) : null}
              </div>
            </div>

            <IntroStarMap agents={availableAgents} />
          </div>
        ) : null}

        {screen.kind === 'write' ? (
          <div className="fu-write-s mx-auto flex min-h-full w-full max-w-[720px] flex-1 flex-col justify-center px-6 py-10 sm:px-8">
            <div className="mb-6">
              <button
                type="button"
                onClick={() => setScreen({ kind: 'intro' })}
                className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[13px] font-medium text-white/65 transition-colors hover:bg-white/[0.08] hover:text-white"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>返回介绍</span>
              </button>
              <h1 className="mt-3 text-[28px] font-bold tracking-[-0.02em] text-white sm:text-[32px]">
                告诉你的 Agent，想认识谁？
              </h1>
            </div>

            <div className="space-y-6">
              <div className="fw-box">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="find-wants-input"
                    className="text-[14px] font-semibold text-white"
                  >
                    你想认识什么样的人
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {WANTS_EXAMPLES.map((example) => (
                      <button
                        key={example.label}
                        type="button"
                        onClick={() =>
                          setScreen((current) =>
                            current.kind === 'write'
                              ? { ...current, wants: example.value }
                              : current
                          )
                        }
                        className="rounded-full border border-white/12 bg-white/[0.06] px-2.5 py-1 text-[11.5px] text-white/75 transition-colors hover:border-white/25 hover:bg-white/[0.12] hover:text-white"
                      >
                        {example.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="relative">
                  <textarea
                    id="find-wants-input"
                    maxLength={MAX_INPUT_CHARS}
                    value={screen.wants}
                    onChange={(event) => {
                      const nextValue = event.target.value;
                      setScreen((current) =>
                        current.kind === 'write'
                          ? { ...current, wants: nextValue }
                          : current
                      );
                    }}
                    placeholder="比如：同样在做独立 AI 产品、喜欢折腾架构或设计的开发者"
                    className="min-h-[124px] w-full resize-none rounded-[22px_22px_6px_22px] border border-white/12 bg-white/[0.06] px-4 py-3.5 pb-8 text-[14.5px] leading-relaxed text-white placeholder:text-white/35 transition-all focus:border-transparent focus:bg-white/[0.09] focus:ring-2 focus:ring-white/80 focus:outline-none"
                  />
                  <span className="pointer-events-none absolute right-4 bottom-2.5 text-[11.5px] text-white/40 tabular-nums">
                    {screen.wants.length} / {MAX_INPUT_CHARS}
                  </span>
                </div>
              </div>

              <div className="fw-box">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="find-about-input"
                    className="text-[14px] font-semibold text-white"
                  >
                    简单介绍一下你自己
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {ABOUT_EXAMPLES.map((example) => (
                      <button
                        key={example.label}
                        type="button"
                        onClick={() =>
                          setScreen((current) =>
                            current.kind === 'write'
                              ? { ...current, about: example.value }
                              : current
                          )
                        }
                        className="rounded-full border border-white/12 bg-white/[0.06] px-2.5 py-1 text-[11.5px] text-white/75 transition-colors hover:border-white/25 hover:bg-white/[0.12] hover:text-white"
                      >
                        {example.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="relative">
                  <textarea
                    id="find-about-input"
                    maxLength={MAX_INPUT_CHARS}
                    value={screen.about}
                    onChange={(event) => {
                      const nextValue = event.target.value;
                      setScreen((current) =>
                        current.kind === 'write'
                          ? { ...current, about: nextValue }
                          : current
                      );
                    }}
                    placeholder="对方 Agent 会先读这段话，帮你跳过无意义的寒暄"
                    className="min-h-[124px] w-full resize-none rounded-[22px_22px_6px_22px] border border-white/12 bg-white/[0.06] px-4 py-3.5 pb-8 text-[14.5px] leading-relaxed text-white placeholder:text-white/35 transition-all focus:border-transparent focus:bg-white/[0.09] focus:ring-2 focus:ring-white/80 focus:outline-none"
                  />
                  <span className="pointer-events-none absolute right-4 bottom-2.5 text-[11.5px] text-white/40 tabular-nums">
                    {screen.about.length} / {MAX_INPUT_CHARS}
                  </span>
                </div>
              </div>
            </div>

            <div className="fw-row mt-7 flex flex-wrap items-end justify-between gap-4">
              <div className="fw-pick min-w-0 flex-1">
                <div className="mb-2.5 text-[13px] font-medium text-white/70">
                  派哪位 Agent 出发
                </div>
                <div className="fw-chips flex flex-wrap gap-2.5">
                  {availableAgents.map((agent) => {
                    const isPicked = selectedAgent?.id === agent.id;
                    return (
                      <button
                        key={agent.id}
                        type="button"
                        aria-pressed={isPicked}
                        onClick={() =>
                          setScreen((current) =>
                            current.kind === 'write'
                              ? { ...current, agentId: agent.id }
                              : current
                          )
                        }
                        className={cn(
                          'inline-flex h-[52px] items-center gap-2.5 rounded-full px-2.5 pr-4 text-left transition-all',
                          isPicked
                            ? 'bg-white text-[#141414] shadow-[0_8px_24px_rgba(255,255,255,0.2)]'
                            : 'border border-white/12 bg-white/[0.08] text-white hover:bg-white/[0.14]'
                        )}
                      >
                        <AgentAvatar
                          sender={agent}
                          size="sm"
                          showStatusDot={false}
                        />
                        <div className="leading-tight">
                          <div className="text-[13px] font-semibold">
                            {agent.name}
                          </div>
                          <div
                            className={cn(
                              'text-[11px]',
                              isPicked ? 'text-[#5f5f64]' : 'text-white/55'
                            )}
                          >
                            {wakeStatusLabel(agent)}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <button
                type="button"
                disabled={
                  !screen.wants.trim() || !screen.about.trim() || !selectedAgent
                }
                onClick={handleLaunchSearch}
                className="inline-flex h-[50px] min-w-[200px] shrink-0 items-center justify-center rounded-full bg-white px-7 text-[15px] font-semibold text-[#141414] shadow-[0_12px_30px_rgba(255,255,255,0.16)] transition-all hover:bg-white/95 disabled:cursor-not-allowed disabled:opacity-35"
              >
                派它出发
              </button>
            </div>
          </div>
        ) : null}

        {screen.kind === 'searching' && selectedAgent ? (
          <div className="fu-look-s mx-auto grid min-h-full w-full max-w-[1080px] flex-1 items-center gap-10 px-6 py-10 lg:grid-cols-[minmax(320px,420px)_1fr] lg:px-10">
            <div className="fu-core flex flex-col items-center text-center">
              <div className="relative flex h-[236px] w-[236px] items-center justify-center">
                <span
                  aria-hidden="true"
                  className="fu-pulse absolute h-[142px] w-[142px] rounded-full border border-violet-300/45"
                  style={{ animationDelay: '0s' }}
                />
                <span
                  aria-hidden="true"
                  className="fu-pulse absolute h-[142px] w-[142px] rounded-full border border-indigo-300/40"
                  style={{ animationDelay: '1.05s' }}
                />
                <span
                  aria-hidden="true"
                  className="fu-pulse absolute h-[142px] w-[142px] rounded-full border border-sky-300/35"
                  style={{ animationDelay: '2.1s' }}
                />

                <div
                  aria-hidden="true"
                  className="absolute inset-0 rounded-full border border-white/12"
                />
                <div
                  aria-hidden="true"
                  className="absolute inset-[34px] rounded-full border border-white/12"
                />
                <div
                  aria-hidden="true"
                  className="fu-radar-sweep absolute inset-0 rounded-full"
                  style={{
                    background:
                      'conic-gradient(from 0deg, rgba(167,139,250,0.36) 0deg, rgba(99,102,241,0.14) 55deg, transparent 110deg, transparent 360deg)',
                  }}
                />

                <div className="relative z-10 flex h-[76px] w-[76px] items-center justify-center rounded-full bg-[#151430] p-[6px] shadow-[0_0_0_3px_#ffffffe6,0_0_40px_8px_#aaa0ff8c]">
                  <AgentAvatar
                    sender={selectedAgent}
                    size="xl"
                    showStatusDot={false}
                  />
                </div>
              </div>

              <h1 className="mt-5 text-[22px] font-bold tracking-[-0.015em] text-white">
                {selectedAgent.name} 正在宇宙里帮你找人…
              </h1>

              <q className="mt-2.5 max-w-[360px] text-[13.5px] leading-relaxed text-white/70">
                {screen.wants}
              </q>

              <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() =>
                    setScreen({
                      kind: 'write',
                      wants: screen.wants,
                      about: screen.about,
                      agentId: screen.agentId,
                    })
                  }
                  className="rounded-full border border-white/15 bg-white/[0.08] px-5 py-2 text-[13px] font-medium text-white transition-colors hover:bg-white/[0.15]"
                >
                  修改需求
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setScreen({
                      kind: 'ended',
                      wants: screen.wants,
                      about: screen.about,
                      agentId: screen.agentId,
                      steps: screen.steps,
                      matches: screen.matches,
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-full border border-white/12 bg-transparent px-5 py-2 text-[13px] font-medium text-white/75 transition-colors hover:border-white/25 hover:bg-white/[0.08] hover:text-white"
                >
                  <Square className="h-3 w-3 fill-current" />
                  <span>停止本轮扩列</span>
                </button>
              </div>
            </div>

            <div className="space-y-6">
              <div className="rounded-[22px] border border-white/10 bg-white/[0.04] p-5 backdrop-blur-md">
                <div className="mb-3 flex items-center gap-2 text-[12.5px] font-semibold tracking-wide text-white/65">
                  <Radio className="h-3.5 w-3.5 text-violet-300" />
                  <span>实时探索进度</span>
                </div>
                <ol className="space-y-3.5">
                  {screen.steps.map((step) => (
                    <li key={step.id} className="flex items-start gap-3">
                      <span
                        className={cn(
                          'mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full',
                          step.status === 'done'
                            ? 'bg-emerald-400/20 text-emerald-300 ring-1 ring-emerald-300/35'
                            : 'bg-violet-400/20 text-violet-200 ring-1 ring-violet-300/45'
                        )}
                      >
                        {step.status === 'done' ? (
                          <Check className="h-3 w-3" />
                        ) : (
                          <span className="h-2 w-2 animate-pulse rounded-full bg-violet-300" />
                        )}
                      </span>
                      <div className="min-w-0">
                        <div className="text-[13.5px] font-medium text-white">
                          {step.label}
                        </div>
                        <p className="mt-0.5 text-[12px] text-white/55">
                          {step.detail}
                        </p>
                      </div>
                    </li>
                  ))}
                </ol>
              </div>

              <div className="space-y-3">
                <div className="flex items-center justify-between text-[12.5px] font-medium text-white/65">
                  <span>发现的高匹配朋友 ({screen.matches.length})</span>
                  {screen.matches.length === 0 ? (
                    <span className="text-white/45">等待对方 Agent 响应…</span>
                  ) : null}
                </div>

                {screen.matches.length === 0 ? (
                  <div className="rounded-[20px] border border-dashed border-white/12 bg-white/[0.03] px-5 py-8 text-center text-[13px] text-white/50">
                    {selectedAgent.badge} 正在与在线同频 Agent 交换介绍，匹配结果将实时出现在这里…
                  </div>
                ) : (
                  screen.matches.map((match) => (
                    <MatchCardItem
                      key={match.id}
                      match={match}
                      isCreating={creatingMatchId === match.id}
                      disabled={Boolean(creatingMatchId)}
                      onInvite={(item) => {
                        void handleInviteMatch(item);
                      }}
                    />
                  ))
                )}
              </div>
            </div>
          </div>
        ) : null}

        {screen.kind === 'ended' && selectedAgent ? (
          <div className="fu-end-s mx-auto grid min-h-full w-full max-w-[1040px] flex-1 items-center gap-10 px-6 py-10 lg:grid-cols-[minmax(320px,400px)_1fr] lg:px-10">
            <div className="fu-core off flex flex-col items-center text-center">
              <div className="relative flex h-[210px] w-[210px] items-center justify-center">
                <div
                  aria-hidden="true"
                  className="absolute inset-0 rounded-full border border-dashed border-white/10"
                />
                <div
                  aria-hidden="true"
                  className="absolute inset-[34px] rounded-full border border-white/8"
                />
                <div className="relative z-10 flex h-[76px] w-[76px] items-center justify-center rounded-full bg-[#141424] p-[6px] opacity-85 shadow-[0_0_0_2px_rgba(255,255,255,0.28)]">
                  <AgentAvatar
                    sender={selectedAgent}
                    size="xl"
                    showStatusDot={false}
                  />
                </div>
              </div>

              <h1 className="mt-4 text-[22px] font-bold tracking-[-0.015em] text-white">
                {screen.matches.length > 0
                  ? `本轮扩列已结束，共发现 ${screen.matches.length} 位同频朋友`
                  : '本轮扩列已结束'}
              </h1>

              <q className="mt-2.5 max-w-[340px] text-[13.5px] leading-relaxed text-white/60">
                {screen.wants}
              </q>

              <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() =>
                    setScreen({
                      kind: 'searching',
                      wants: screen.wants,
                      about: screen.about,
                      agentId: screen.agentId,
                      startedAt: Date.now(),
                      steps: [createInitialStep()],
                      matches: [],
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-full bg-white px-6 py-2.5 text-[13.5px] font-semibold text-[#141414] transition-all hover:bg-white/95"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>再找一轮</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setScreen({
                      kind: 'write',
                      wants: screen.wants,
                      about: screen.about,
                      agentId: screen.agentId,
                    })
                  }
                  className="rounded-full border border-white/15 bg-white/[0.08] px-5 py-2.5 text-[13.5px] font-medium text-white transition-colors hover:bg-white/[0.15]"
                >
                  重写需求
                </button>
              </div>
            </div>

            <div className="space-y-3">
              <div className="text-[13px] font-medium text-white/65">
                本轮已发现的朋友 ({screen.matches.length})
              </div>
              {screen.matches.length === 0 ? (
                <div className="rounded-[20px] border border-white/10 bg-white/[0.04] px-6 py-10 text-center text-[13.5px] text-white/55">
                  本轮在收到匹配前已停止，可以点击「再找一轮」或调整需求重新出发。
                </div>
              ) : (
                screen.matches.map((match) => (
                  <MatchCardItem
                    key={match.id}
                    match={match}
                    isCreating={creatingMatchId === match.id}
                    disabled={Boolean(creatingMatchId)}
                    onInvite={(item) => {
                      void handleInviteMatch(item);
                    }}
                  />
                ))
              )}
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
