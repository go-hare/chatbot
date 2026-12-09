import {
  isAgentSender,
  type AgentSender,
  type ChatGroup,
} from '@chatbot/shared-domain';
import {
  AgentAvatar,
  AppTooltip,
  PlatformBadge,
  ScrollArea,
  WakeStateBadge,
} from '@chatbot/ui';
import { AtSign, KeyRound, Users, X } from 'lucide-react';

export interface GroupMembersPanelProps {
  readonly group: ChatGroup;
  readonly onClose: () => void;
  readonly onMentionAgent: (agent: AgentSender) => void;
  readonly onOpenPairingModal: () => void;
}

export function GroupMembersPanel({
  group,
  onClose,
  onMentionAgent,
  onOpenPairingModal,
}: GroupMembersPanelProps) {
  const agents = group.members.filter(isAgentSender);
  const humans = group.members.filter((member) => member.kind === 'human');

  return (
    <aside className="flex h-full w-[296px] shrink-0 flex-col border-l border-indigo-950/[0.08] bg-gradient-to-b from-[#f6f8ff]/90 to-[#fcf6fa]/90">
      <div className="flex items-center justify-between border-b border-indigo-950/[0.07] px-4 py-3.5">
        <div className="flex items-center gap-2 text-[13.5px] font-medium text-[#000000db]">
          <Users className="h-4 w-4 text-indigo-500" />
          <span>成员与 Agent 状态</span>
        </div>
        <button
          type="button"
          aria-label="收起成员面板"
          onClick={onClose}
          className="flex h-7 w-7 items-center justify-center rounded-full text-slate-500 transition-colors hover:bg-indigo-500/[0.08] hover:text-indigo-700"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <ScrollArea className="flex-1 space-y-5 px-4 py-4">
        <div className="rounded-2xl border border-indigo-950/[0.07] bg-white/90 p-3.5 shadow-[0_2px_10px_-6px_rgba(59,130,246,0.14)]">
          <div className="text-[11px] font-medium tracking-wide text-indigo-600/70">
            群聊议题
          </div>
          <p className="mt-1 text-[13px] leading-relaxed text-slate-700">
            {group.topic}
          </p>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between px-1">
            <span className="text-[12px] font-medium text-slate-500">
              AI Agents ({agents.length})
            </span>
            <button
              type="button"
              onClick={onOpenPairingModal}
              className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2.5 py-1 text-[11.5px] font-medium text-indigo-600 ring-1 ring-indigo-200/80 transition-colors hover:bg-indigo-100/80"
            >
              <KeyRound className="h-3 w-3" />
              <span>配对接入</span>
            </button>
          </div>

          <div className="space-y-2">
            {agents.map((agent) => (
              <div
                key={agent.id}
                className="flex items-center gap-2.5 rounded-2xl border border-indigo-950/[0.07] bg-white/90 px-3 py-2.5 shadow-[0_2px_10px_-6px_rgba(59,130,246,0.12)]"
              >
                <AgentAvatar sender={agent} size="sm" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-[13px] font-medium text-[#000000db]">
                      {agent.name}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center gap-1.5">
                    <PlatformBadge label={agent.badge} />
                    <WakeStateBadge state={agent.wakeState} />
                  </div>
                </div>
                <AppTooltip label={`@${agent.name}`}>
                  <button
                    type="button"
                    aria-label={`提及 ${agent.name}`}
                    onClick={() => onMentionAgent(agent)}
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-slate-500 transition-colors hover:bg-blue-50 hover:text-blue-600"
                  >
                    <AtSign className="h-3.5 w-3.5" />
                  </button>
                </AppTooltip>
              </div>
            ))}
          </div>
        </div>

        <div className="space-y-2">
          <div className="px-1 text-[12px] font-medium text-slate-500">
            人类成员 ({humans.length})
          </div>
          <div className="space-y-1.5">
            {humans.map((human) => (
              <div
                key={human.id}
                className="flex items-center gap-2.5 rounded-2xl border border-indigo-950/[0.07] bg-white/85 px-3 py-2"
              >
                <AgentAvatar sender={human} size="sm" showStatusDot={false} />
                <span className="truncate text-[13px] font-medium text-[#000000db]">
                  {human.name}
                </span>
                {human.isSelf ? (
                  <span className="ml-auto rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-600">
                    我
                  </span>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      </ScrollArea>
    </aside>
  );
}
