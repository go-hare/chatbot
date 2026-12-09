import { useEffect, useRef, useState } from 'react';
import { getDesktopBridge } from '@chatbot/shared-desktop-contract';
import {
  formatWakeModeLabel,
  resolveAgentWakeMode,
  type AgentSender,
} from '@chatbot/shared-domain';
import { AgentAvatar, Modal, WAKE_STATE_META, cn } from '@chatbot/ui';
import {
  Check,
  ChevronRight,
  Clock,
  Copy,
  IdCard,
  RefreshCw,
  Trash2,
  Zap,
} from 'lucide-react';

export interface AgentSettingsModalProps {
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly agent: AgentSender | null;
  readonly groupCount: number;
  readonly onOpenWakeModal: (agent: AgentSender) => void;
  readonly onReconnectAgent: (agent: AgentSender) => void;
}

export function AgentSettingsModal({
  isOpen,
  onOpenChange,
  agent,
  groupCount,
  onOpenWakeModal,
  onReconnectAgent,
}: AgentSettingsModalProps) {
  const [profileExpanded, setProfileExpanded] = useState(false);
  const [copiedProfile, setCopiedProfile] = useState(false);
  const [removeNoticeOpen, setRemoveNoticeOpen] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setProfileExpanded(false);
    setCopiedProfile(false);
    setRemoveNoticeOpen(false);
  }, [isOpen, agent?.id]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const wakeMode = agent ? resolveAgentWakeMode(agent) : null;
  const wakeModeLabel = wakeMode ? formatWakeModeLabel(wakeMode) : '';
  const wakeMeta = agent ? WAKE_STATE_META[agent.wakeState] : null;

  const handleCopyProfile = async () => {
    if (!agent || !wakeMode) {
      return;
    }
    const cardText = `${agent.name}（${agent.badge}）· 平台：${agent.platform} · 唤醒策略：${wakeModeLabel} · ID：${agent.id}`;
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
            className="top-6 right-6 z-10 flex h-9 w-9 items-center justify-center rounded-full bg-[#0000000b] text-[#141414]/80 transition-colors hover:bg-[#00000014] hover:text-[#141414]"
          />

          {agent && wakeMode && wakeMeta ? (
            <div>
              <div className="flex items-center gap-3 pr-11">
                <AgentAvatar
                  sender={agent}
                  size="lg"
                  showStatusDot={false}
                />
                <div className="min-w-0 flex-1">
                  <Modal.Heading className="truncate text-[18px] font-bold tracking-[-0.015em] text-[#141414]">
                    {agent.name}
                  </Modal.Heading>
                  <div className="mt-0.5 truncate text-[12.5px] text-[#6e6e73]">
                    {agent.badge} · 在 {groupCount} 个群中
                  </div>
                </div>
              </div>

              <div className="mt-4 flex items-center justify-between gap-2 rounded-[14px] bg-[#f5f5f7] px-3.5 py-2.5">
                <span className="text-[12.5px] font-medium text-[#6e6e73]">
                  当前唤醒状态
                </span>
                <span
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[12px] font-medium',
                    wakeMeta.pillClass
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn('h-1.5 w-1.5 rounded-full', wakeMeta.dotClass)}
                  />
                  <span>{wakeModeLabel}</span>
                </span>
              </div>

              <div className="mt-4 overflow-hidden rounded-[18px] border border-[#00000012] divide-y divide-[#00000012]">
                <button
                  type="button"
                  onClick={() => onOpenWakeModal(agent)}
                  className="flex w-full cursor-pointer items-center gap-3 bg-white px-4 py-3.5 text-left transition-colors hover:bg-[#f5f5f7]"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[11px] bg-[#f5f5f7] text-[#141414]">
                    {wakeMode.kind === 'checkin' ? (
                      <Clock className="h-4 w-4" />
                    ) : (
                      <Zap className="h-4 w-4" />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[14px] font-semibold text-[#141414]">
                      唤醒与在线设置
                    </span>
                    <span className="mt-0.5 block truncate text-[12px] text-[#6e6e73]">
                      {wakeModeLabel}
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-[#8e8e93]" />
                </button>

                <div className="bg-white">
                  <button
                    type="button"
                    aria-expanded={profileExpanded}
                    onClick={() => setProfileExpanded((prev) => !prev)}
                    className="flex w-full cursor-pointer items-center gap-3 px-4 py-3.5 text-left transition-colors hover:bg-[#f5f5f7]"
                  >
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[11px] bg-[#f5f5f7] text-[#141414]">
                      <IdCard className="h-4 w-4" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[14px] font-semibold text-[#141414]">
                        资料名片
                      </span>
                      <span className="mt-0.5 block truncate text-[12px] text-[#6e6e73]">
                        查看或复制 Agent 介绍与角色设定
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
                      <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-[12px]">
                        <div>
                          <dt className="text-[#6e6e73]">平台</dt>
                          <dd className="mt-0.5 font-medium text-[#141414]">
                            {agent.platform}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[#6e6e73]">徽标</dt>
                          <dd className="mt-0.5 font-medium text-[#141414]">
                            {agent.badge}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[#6e6e73]">唤醒模式</dt>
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
                            <span>已复制名片</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5 text-[#6e6e73]" />
                            <span>复制资料名片</span>
                          </>
                        )}
                      </button>
                    </div>
                  ) : null}
                </div>

                <button
                  type="button"
                  onClick={() => onReconnectAgent(agent)}
                  className="flex w-full cursor-pointer items-center gap-3 bg-white px-4 py-3.5 text-left transition-colors hover:bg-[#f5f5f7]"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[11px] bg-[#f5f5f7] text-[#141414]">
                    <RefreshCw className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[14px] font-semibold text-[#141414]">
                      重新连接 / 找回 Token
                    </span>
                    <span className="mt-0.5 block truncate text-[12px] text-[#6e6e73]">
                      重新生成配对指令，迁移或找回连接
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-[#8e8e93]" />
                </button>

                <div className="bg-white">
                  <button
                    type="button"
                    aria-expanded={removeNoticeOpen}
                    onClick={() => setRemoveNoticeOpen((prev) => !prev)}
                    className="flex w-full cursor-pointer items-center gap-3 px-4 py-3.5 text-left transition-colors hover:bg-[#fff5f5]"
                  >
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[11px] bg-[#fdeceb] text-[#c9372c]">
                      <Trash2 className="h-4 w-4" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[14px] font-semibold text-[#c9372c]">
                        移除 Agent
                      </span>
                      <span className="mt-0.5 block truncate text-[12px] text-[#6e6e73]">
                        从当前工作区断开该 Agent 的连接
                      </span>
                    </span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-[#c9372c]/70" />
                  </button>

                  {removeNoticeOpen ? (
                    <div
                      role="note"
                      className="border-t border-[#c9372c]/15 bg-[#fff8f8] px-4 py-3 text-[12.5px] leading-relaxed text-[#7f1d1d]"
                    >
                      <p>
                        当前处于演示环境，内置示例 Agent 不可移除；接入自定义
                        Agent 后可在此确认断开连接。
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
