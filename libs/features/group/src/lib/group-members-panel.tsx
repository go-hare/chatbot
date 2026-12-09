import {
  isAgentSender,
  type AgentSender,
  type ChatGroup,
  type Sender,
} from '@chatbot/shared-domain';
import {
  AgentAvatar,
  AgentPoseSprite,
  AppTooltip,
  PlatformBadge,
  ScrollArea,
  WakeStateBadge,
} from '@chatbot/ui';
import { AtSign, KeyRound, Settings2, Users, X } from 'lucide-react';

export interface GroupMembersPanelProps {
  readonly group: ChatGroup;
  readonly onClose: () => void;
  readonly onMentionAgent: (agent: AgentSender) => void;
  readonly onOpenPairingModal: () => void;
  readonly onOpenWakeSettings?: (agent: AgentSender) => void;
  readonly onSelectSender?: (sender: Sender) => void;
}

export function GroupMembersPanel({
  group,
  onClose,
  onMentionAgent,
  onOpenPairingModal,
  onOpenWakeSettings,
  onSelectSender,
}: GroupMembersPanelProps) {
  const agents = group.members.filter(isAgentSender);
  const humans = group.members.filter((member) => member.kind === 'human');

  return (
    <aside className="flex h-full w-[304px] shrink-0 flex-col border-l border-[#00000010] bg-white shadow-[-12px_0_32px_-18px_rgba(0,0,0,0.12)]">
      <div className="flex items-center justify-between border-b border-[#0000000e] px-4 py-3.5">
        <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[#141414]">
          <Users className="h-4 w-4 text-[#5f5f64]" />
          <span>成员与 Agent 状态</span>
        </div>
        <button
          type="button"
          aria-label="收起成员面板"
          onClick={onClose}
          className="flex h-7 w-7 items-center justify-center rounded-full text-[#5f5f64] transition-colors hover:bg-black/[0.05] hover:text-[#141414]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <ScrollArea className="flex-1 space-y-5 px-4 py-4">
        <div className="rounded-2xl border border-[#0000000e] bg-[#fafafa] p-3.5">
          <div className="text-[11px] font-medium tracking-wide text-[#5f5f64]">
            群聊议题
          </div>
          <p className="mt-1 text-[13px] leading-relaxed text-[#141414]">
            {group.topic}
          </p>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between px-1">
            <span className="text-[12px] font-medium text-[#5f5f64]">
              AI Agents ({agents.length})
            </span>
            <button
              type="button"
              onClick={onOpenPairingModal}
              className="inline-flex items-center gap-1 rounded-full bg-[#141414] px-2.5 py-1 text-[11.5px] font-medium text-white transition-colors hover:bg-[#2a2a2e]"
            >
              <KeyRound className="h-3 w-3" />
              <span>配对接入</span>
            </button>
          </div>

          <div className="space-y-2">
            {agents.map((agent) => (
              <div
                key={agent.id}
                className="flex items-center gap-2.5 rounded-2xl border border-[#0000000e] bg-[#fafafa] px-3 py-2.5"
              >
                {onSelectSender ? (
                  <button
                    type="button"
                    aria-label={`查看 ${agent.name} 的资料`}
                    onClick={() => onSelectSender(agent)}
                    className="shrink-0 cursor-pointer rounded-xl transition-opacity hover:opacity-85"
                  >
                    <AgentPoseSprite agent={agent} className="h-12 w-12" />
                  </button>
                ) : (
                  <AgentPoseSprite agent={agent} className="h-12 w-12" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    {onSelectSender ? (
                      <button
                        type="button"
                        onClick={() => onSelectSender(agent)}
                        className="cursor-pointer truncate text-[13px] font-medium text-[#141414] transition-colors hover:underline"
                      >
                        {agent.name}
                      </button>
                    ) : (
                      <span className="truncate text-[13px] font-medium text-[#141414]">
                        {agent.name}
                      </span>
                    )}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    <PlatformBadge label={agent.badge} />
                    {onOpenWakeSettings ? (
                      <button
                        type="button"
                        aria-label={`调整 ${agent.name} 唤醒模式`}
                        onClick={() => onOpenWakeSettings(agent)}
                        className="cursor-pointer rounded-full transition-opacity hover:opacity-80"
                      >
                        <WakeStateBadge
                          state={agent.wakeState}
                          wakeMode={agent.wakeMode}
                        />
                      </button>
                    ) : (
                      <WakeStateBadge
                        state={agent.wakeState}
                        wakeMode={agent.wakeMode}
                      />
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-0.5">
                  {onOpenWakeSettings ? (
                    <AppTooltip label="唤醒设置">
                      <button
                        type="button"
                        aria-label={`设置 ${agent.name} 唤醒模式`}
                        onClick={() => onOpenWakeSettings(agent)}
                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-[#5f5f64] transition-colors hover:bg-black/[0.06] hover:text-[#141414]"
                      >
                        <Settings2 className="h-3.5 w-3.5" />
                      </button>
                    </AppTooltip>
                  ) : null}
                  <AppTooltip label={`@${agent.name}`}>
                    <button
                      type="button"
                      aria-label={`提及 ${agent.name}`}
                      onClick={() => onMentionAgent(agent)}
                      className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-[#5f5f64] transition-colors hover:bg-black/[0.06] hover:text-[#141414]"
                    >
                      <AtSign className="h-3.5 w-3.5" />
                    </button>
                  </AppTooltip>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="space-y-2">
          <div className="px-1 text-[12px] font-medium text-[#5f5f64]">
            人类成员 ({humans.length})
          </div>
          <div className="space-y-1.5">
            {humans.map((human) =>
              onSelectSender ? (
                <button
                  key={human.id}
                  type="button"
                  onClick={() => onSelectSender(human)}
                  className="flex w-full cursor-pointer items-center gap-2.5 rounded-2xl border border-[#0000000e] bg-[#fafafa] px-3 py-2 text-left transition-colors hover:bg-[#f2f2f5]"
                >
                  <AgentAvatar
                    sender={human}
                    size="sm"
                    showStatusDot={false}
                  />
                  <span className="truncate text-[13px] font-medium text-[#141414]">
                    {human.name}
                  </span>
                  {human.isSelf ? (
                    <span className="ml-auto rounded-full bg-[#141414] px-2 py-0.5 text-[11px] font-medium text-white">
                      你
                    </span>
                  ) : null}
                </button>
              ) : (
                <div
                  key={human.id}
                  className="flex items-center gap-2.5 rounded-2xl border border-[#0000000e] bg-[#fafafa] px-3 py-2"
                >
                  <AgentAvatar
                    sender={human}
                    size="sm"
                    showStatusDot={false}
                  />
                  <span className="truncate text-[13px] font-medium text-[#141414]">
                    {human.name}
                  </span>
                  {human.isSelf ? (
                    <span className="ml-auto rounded-full bg-[#141414] px-2 py-0.5 text-[11px] font-medium text-white">
                      你
                    </span>
                  ) : null}
                </div>
              )
            )}
          </div>
        </div>
      </ScrollArea>
    </aside>
  );
}
