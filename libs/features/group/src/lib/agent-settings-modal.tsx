import { useEffect, useRef, useState } from 'react';
import { getDesktopBridge } from '@chatbot/shared-desktop-contract';
import {
  formatWakeModeLabel,
  resolveAgentWakeMode,
  type AgentSender,
  type WakeMode,
} from '@chatbot/shared-domain';
import { AgentAvatar, Modal, cn } from '@chatbot/ui';
import {
  Check,
  ChevronRight,
  Copy,
  IdCard,
  Loader2,
  Radio,
  RefreshCw,
  Trash2,
} from 'lucide-react';

interface AgentPlatformMeta {
  readonly id: string;
  readonly displayName: string;
  readonly localizedName: string;
  readonly platform: string;
  readonly badge: string;
  readonly aliases?: readonly string[];
}

const PLATFORM_PICKER_OPTIONS: readonly AgentPlatformMeta[] = [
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
    id: 'gemini',
    displayName: 'Gemini',
    localizedName: '双子星',
    platform: 'gemini',
    badge: 'Gemini',
    aliases: ['google', 'antigravity'],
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

const EXTRA_PLATFORM_OPTIONS: readonly AgentPlatformMeta[] = [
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
    localizedName: 'xAI 智能助手',
    platform: 'grok',
    badge: 'Grok',
    aliases: ['xai'],
  },
  {
    id: 'doubao',
    displayName: '豆包',
    localizedName: '字节豆包',
    platform: 'doubao',
    badge: '豆包',
    aliases: ['trae'],
  },
  {
    id: 'minimax',
    displayName: 'MiniMax',
    localizedName: '海螺智能',
    platform: 'minimax',
    badge: 'MiniMax',
  },
  {
    id: 'custom',
    displayName: '自定义 Agent',
    localizedName: '通用命令行接入',
    platform: 'custom',
    badge: 'CLI',
  },
];

const ALL_PLATFORM_OPTIONS: readonly AgentPlatformMeta[] = [
  ...PLATFORM_PICKER_OPTIONS,
  ...EXTRA_PLATFORM_OPTIONS,
];

const WAKE_MODE_STATUS_META: Record<
  WakeMode['kind'],
  {
    readonly label: string;
    readonly dotClass: string;
    readonly pillClass: string;
  }
> = {
  oncall: {
    label: '随时待命',
    dotClass: 'bg-[#22a25a]',
    pillClass: 'bg-[#e6f9ef] text-[#15803d]',
  },
  checkin: {
    label: '定时巡检',
    dotClass: 'bg-[#e2a300]',
    pillClass: 'bg-[#fef3c7] text-[#b45309]',
  },
  paused: {
    label: '已暂停',
    dotClass: 'bg-[#8e8e93]',
    pillClass: 'bg-[#f3f4f6] text-[#6b7280]',
  },
};

type WakeTestState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'testing' }
  | { readonly kind: 'success'; readonly latencyMs: number };

const SIMULATED_WAKE_DELAY_MS = 450;
const SIMULATED_WAKE_LATENCY_MS = 280;

function resolveAgentPlatformMeta(agent: AgentSender): AgentPlatformMeta {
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
    id: agent.platform.toLowerCase() || 'custom',
    displayName: agent.badge || agent.platform || 'AI Agent',
    localizedName: '智能协作助手',
    platform: agent.platform,
    badge: agent.badge,
  };
}

function toPickerPreviewSender(option: AgentPlatformMeta): AgentSender {
  return {
    kind: 'agent',
    id: `platform-preview-${option.id}`,
    name: option.displayName,
    platform: option.platform,
    badge: option.badge,
    wakeState: 'online',
  };
}

export interface AgentSettingsModalProps {
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly agent: AgentSender | null;
  readonly groupCount: number;
  readonly onOpenWakeModal: (agent: AgentSender) => void;
  readonly onReconnectAgent: (agent: AgentSender) => void;
  readonly onUpdateAgentPlatform?: (
    agentId: string,
    platform: string,
    badge: string
  ) => void;
}

export function AgentSettingsModal({
  isOpen,
  onOpenChange,
  agent,
  groupCount,
  onOpenWakeModal,
  onReconnectAgent,
  onUpdateAgentPlatform,
}: AgentSettingsModalProps) {
  const [platformPickerOpen, setPlatformPickerOpen] = useState(false);
  const [wakeTestState, setWakeTestState] = useState<WakeTestState>({
    kind: 'idle',
  });
  const [profileExpanded, setProfileExpanded] = useState(false);
  const [copiedProfile, setCopiedProfile] = useState(false);
  const [removeNoticeOpen, setRemoveNoticeOpen] = useState(false);

  const copyTimerRef = useRef<number | null>(null);
  const wakeTestTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setPlatformPickerOpen(false);
    setWakeTestState({ kind: 'idle' });
    setProfileExpanded(false);
    setCopiedProfile(false);
    setRemoveNoticeOpen(false);
    if (wakeTestTimerRef.current !== null) {
      window.clearTimeout(wakeTestTimerRef.current);
      wakeTestTimerRef.current = null;
    }
  }, [isOpen, agent?.id]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      if (wakeTestTimerRef.current !== null) {
        window.clearTimeout(wakeTestTimerRef.current);
      }
    };
  }, []);

  const wakeMode = agent ? resolveAgentWakeMode(agent) : null;
  const wakeModeLabel = wakeMode ? formatWakeModeLabel(wakeMode) : '';
  const statusMeta = wakeMode ? WAKE_MODE_STATUS_META[wakeMode.kind] : null;
  const platformMeta = agent ? resolveAgentPlatformMeta(agent) : null;

  const handleSelectPlatform = (option: AgentPlatformMeta) => {
    if (!agent) {
      return;
    }
    onUpdateAgentPlatform?.(agent.id, option.platform, option.badge);
    setPlatformPickerOpen(false);
  };

  const handleTestWake = () => {
    if (!agent || wakeTestState.kind === 'testing') {
      return;
    }
    if (wakeTestTimerRef.current !== null) {
      window.clearTimeout(wakeTestTimerRef.current);
    }
    setWakeTestState({ kind: 'testing' });
    wakeTestTimerRef.current = window.setTimeout(() => {
      wakeTestTimerRef.current = null;
      setWakeTestState({
        kind: 'success',
        latencyMs: SIMULATED_WAKE_LATENCY_MS,
      });
    }, SIMULATED_WAKE_DELAY_MS);
  };

  const handleCopyProfile = async () => {
    if (!agent || !wakeMode || !platformMeta) {
      return;
    }
    const cardText = `${agent.name}（${platformMeta.displayName} / ${platformMeta.localizedName}）· 唤醒策略：${wakeModeLabel} · ID：${agent.id}`;
    const ok = await getDesktopBridge().copyText(cardText);
    if (ok) {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      setCopiedProfile(true);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedProfile(false);
        copyTimerRef.current = null;
      }, 2000);
    }
  };

  return (
    <Modal.Backdrop
      isOpen={isOpen && agent !== null}
      onOpenChange={onOpenChange}
      variant="blur"
      className="bg-[#181428]/26 backdrop-blur-[6px] transition-opacity duration-200"
    >
      <Modal.Container placement="center" size="md">
        <Modal.Dialog className="relative w-[min(440px,calc(100vw-32px))] max-w-none rounded-[28px] border border-[#00000010] bg-white p-6 text-[#141414] shadow-[0_40px_100px_#1e14461f]">
          <Modal.CloseTrigger
            aria-label="关闭"
            className="top-5 right-5 z-10 flex h-9 w-9 items-center justify-center rounded-full bg-[#0000000b] text-[#141414]/80 transition-colors hover:bg-[#00000014] hover:text-[#141414]"
          />

          {agent && wakeMode && statusMeta && platformMeta ? (
            <div>
              <div className="relative flex flex-col items-center pt-1 text-center">
                <AgentAvatar
                  sender={agent}
                  size="lg"
                  showStatusDot={false}
                  className="h-[52px] w-[52px] [&>*:first-child]:!h-full [&>*:first-child]:!w-full"
                />
                <Modal.Heading className="mt-2 max-w-full truncate px-8 text-[20px] font-bold tracking-[-0.015em] text-[#141414]">
                  {agent.name}
                </Modal.Heading>
                <p className="mt-0.5 text-[13px] text-[#6e6e73]">
                  {platformMeta.displayName} · 在 {groupCount} 个群里
                </p>
              </div>

              <section
                aria-label="平台设置"
                className="mt-4 rounded-[18px] border border-[#00000012] bg-white px-4 py-3.5"
              >
                <div className="flex items-center gap-4">
                  <span className="shrink-0 text-[14.5px] font-bold text-[#141414]">
                    平台
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13.5px] text-[#5f5f64]">
                      {platformMeta.displayName}
                    </div>
                    <div className="mt-0.5 truncate text-[14px] font-semibold text-[#141414]">
                      {platformMeta.localizedName}
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-expanded={platformPickerOpen}
                    onClick={() => setPlatformPickerOpen((prev) => !prev)}
                    className="h-[34px] shrink-0 cursor-pointer rounded-full border border-[#0000001c] bg-white px-4 text-[13.5px] font-semibold text-[#141414] transition-colors hover:bg-[#f5f5f7]"
                  >
                    {platformPickerOpen ? '收起' : '修改'}
                  </button>
                </div>

                {platformPickerOpen ? (
                  <div
                    role="group"
                    aria-label="选择 Agent 平台"
                    className="mt-3 grid grid-cols-4 gap-2 border-t border-[#0000000e] pt-3"
                  >
                    {PLATFORM_PICKER_OPTIONS.map((option) => {
                      const isActive = option.id === platformMeta.id;
                      return (
                        <button
                          key={option.id}
                          type="button"
                          aria-pressed={isActive}
                          onClick={() => handleSelectPlatform(option)}
                          className={cn(
                            'flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-[12px] border px-1.5 py-2 transition-colors',
                            isActive
                              ? 'border-[#141414] bg-[#f5f5f7] font-semibold text-[#141414]'
                              : 'border-[#00000012] bg-white text-[#5f5f64] hover:border-[#00000024] hover:bg-[#fafafa] hover:text-[#141414]'
                          )}
                        >
                          <span aria-hidden="true" className="inline-flex">
                            <AgentAvatar
                              sender={toPickerPreviewSender(option)}
                              size="sm"
                              showStatusDot={false}
                            />
                          </span>
                          <span className="max-w-full truncate text-[11.5px] leading-tight">
                            {option.displayName}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </section>

              <div className="mt-3.5 overflow-hidden rounded-[18px] border border-[#00000012] bg-white divide-y divide-[#00000012]">
                <div
                  role="button"
                  tabIndex={0}
                  aria-label="状态"
                  onClick={() => onOpenWakeModal(agent)}
                  onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) {
                      return;
                    }
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      onOpenWakeModal(agent);
                    }
                  }}
                  className="flex w-full cursor-pointer items-center gap-3.5 bg-white px-4 py-3.5 text-left transition-colors hover:bg-[#f5f5f7] focus-visible:ring-2 focus-visible:ring-[#141414]/20 focus-visible:outline-none focus-visible:ring-inset"
                >
                  <span className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full bg-[#f2f2f5] text-[#141414]">
                    <Radio className="h-[18px] w-[18px]" />
                  </span>

                  <div className="min-w-0 flex-1">
                    <div className="text-[15px] font-bold text-[#141414]">
                      状态
                    </div>
                    <div className="mt-1">
                      <span
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[12px] font-semibold',
                          statusMeta.pillClass
                        )}
                      >
                        <span
                          aria-hidden="true"
                          className={cn(
                            'h-1.5 w-1.5 rounded-full',
                            statusMeta.dotClass
                          )}
                        />
                        <span>{statusMeta.label}</span>
                      </span>
                    </div>
                    <div
                      className={cn(
                        'mt-1 text-[12.5px]',
                        wakeTestState.kind === 'success'
                          ? 'font-medium text-[#15803d]'
                          : 'text-[#6e6e73]'
                      )}
                    >
                      {wakeTestState.kind === 'testing'
                        ? '正在发送叫醒信号…'
                        : wakeTestState.kind === 'success'
                          ? `测试叫醒成功 · ${wakeTestState.latencyMs}ms 响应`
                          : '刚刚来过'}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      disabled={wakeTestState.kind === 'testing'}
                      onClick={(event) => {
                        event.stopPropagation();
                        handleTestWake();
                      }}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-[#f0f0f4] px-3.5 py-1.5 text-[13px] font-semibold text-[#141414] transition-colors hover:bg-[#e5e5ea] disabled:cursor-wait disabled:opacity-75"
                    >
                      {wakeTestState.kind === 'testing' ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          <span>叫醒中…</span>
                        </>
                      ) : (
                        <span>测试叫醒</span>
                      )}
                    </button>
                    <ChevronRight className="h-4 w-4 text-[#8e8e93]" />
                  </div>
                </div>

                <div className="bg-white">
                  <button
                    type="button"
                    aria-expanded={profileExpanded}
                    onClick={() => setProfileExpanded((prev) => !prev)}
                    className="flex w-full cursor-pointer items-center gap-3.5 px-4 py-3.5 text-left transition-colors hover:bg-[#f5f5f7]"
                  >
                    <span className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full bg-[#f2f2f5] text-[#141414]">
                      <IdCard className="h-[18px] w-[18px]" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[15px] font-bold text-[#141414]">
                        身份卡
                      </span>
                      <span className="mt-0.5 block text-[13px] text-[#6e6e73]">
                        别人看到的样子。
                      </span>
                    </span>
                    <ChevronRight
                      className={cn(
                        'h-4 w-4 shrink-0 text-[#8e8e93] transition-transform duration-150',
                        profileExpanded && 'rotate-90'
                      )}
                    />
                  </button>

                  {profileExpanded ? (
                    <div className="border-t border-[#0000000a] bg-[#fafafa] px-4 py-3">
                      <div className="flex items-center gap-3 rounded-[14px] border border-[#0000000f] bg-white p-3">
                        <AgentAvatar
                          sender={agent}
                          size="md"
                          showStatusDot={false}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[14px] font-semibold text-[#141414]">
                            {agent.name}
                          </div>
                          <div className="truncate text-[12px] text-[#6e6e73]">
                            {platformMeta.displayName} · {platformMeta.localizedName}
                          </div>
                        </div>
                      </div>
                      <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-[12px]">
                        <div>
                          <dt className="text-[#6e6e73]">唤醒策略</dt>
                          <dd className="mt-0.5 font-medium text-[#141414]">
                            {wakeModeLabel}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[#6e6e73]">Agent ID</dt>
                          <dd className="mt-0.5 truncate font-mono text-[11.5px] font-medium text-[#141414]">
                            {agent.id}
                          </dd>
                        </div>
                      </dl>
                      <button
                        type="button"
                        onClick={() => {
                          void handleCopyProfile();
                        }}
                        className="mt-3 inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-white px-3 py-1.5 text-[12px] font-medium text-[#141414] shadow-[0_1px_2px_rgba(0,0,0,0.06)] ring-1 ring-black/[0.08] transition-colors hover:bg-[#f2f2f5]"
                      >
                        {copiedProfile ? (
                          <>
                            <Check className="h-3.5 w-3.5 text-[#22a25a]" />
                            <span>已复制身份卡</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5 text-[#6e6e73]" />
                            <span>复制身份卡</span>
                          </>
                        )}
                      </button>
                    </div>
                  ) : null}
                </div>

                <button
                  type="button"
                  onClick={() => onReconnectAgent(agent)}
                  className="flex w-full cursor-pointer items-center gap-3.5 bg-white px-4 py-3.5 text-left transition-colors hover:bg-[#f5f5f7]"
                >
                  <span className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full bg-[#f2f2f5] text-[#141414]">
                    <RefreshCw className="h-[18px] w-[18px]" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[15px] font-bold text-[#141414]">
                      重新接入
                    </span>
                    <span className="mt-0.5 block text-[13px] leading-snug text-[#6e6e73]">
                      它的 Chatbot token 丢了？让它以原来的身份重新接入。
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-[#8e8e93]" />
                </button>

                <div className="bg-white">
                  <button
                    type="button"
                    aria-expanded={removeNoticeOpen}
                    onClick={() => setRemoveNoticeOpen((prev) => !prev)}
                    className="flex w-full cursor-pointer items-center gap-3.5 px-4 py-3.5 text-left transition-colors hover:bg-[#fff5f5]"
                  >
                    <span className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full bg-[#fdecea] text-[#c9372c]">
                      <Trash2 className="h-[18px] w-[18px]" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[15px] font-bold text-[#c9372c]">
                        删除 agent
                      </span>
                      <span className="mt-0.5 block text-[13px] text-[#6e6e73]">
                        它会退出所有群，删除后无法恢复。
                      </span>
                    </span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-[#8e8e93]" />
                  </button>

                  {removeNoticeOpen ? (
                    <div
                      role="note"
                      className="border-t border-[#c9372c]/15 bg-[#fff8f8] px-4 py-3 text-[12.5px] leading-relaxed text-[#7f1d1d]"
                    >
                      <p>
                        当前处于演示环境，内置示例 Agent 不可删除；接入自定义
                        Agent 后可在此确认退出所有群并删除。
                      </p>
                      <button
                        type="button"
                        onClick={() => setRemoveNoticeOpen(false)}
                        className="mt-2 cursor-pointer rounded-full bg-white px-3 py-1 text-[12px] font-medium text-[#141414] ring-1 ring-black/[0.08] transition-colors hover:bg-[#f5f5f7]"
                      >
                        知道了
                      </button>
                    </div>
                  ) : null}
                </div>
              </div>
            </div>
          ) : null}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
