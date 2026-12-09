import type { AgentSender } from '@chatbot/shared-util-domain';
import { AgentAvatar, Modal } from '@chatbot/shared-ui';
import { Check, ChevronRight, Plus } from 'lucide-react';

export interface OwnAgentsStepProps {
  readonly agents: readonly AgentSender[];
  readonly joinedIds: ReadonlySet<string>;
  readonly joiningId: string | null;
  readonly onJoinAgent: (agent: AgentSender) => Promise<void>;
  readonly onConnectNew: () => void;
}

export function OwnAgentsStep({
  agents,
  joinedIds,
  joiningId,
  onJoinAgent,
  onConnectNew,
}: OwnAgentsStepProps) {
  return (
    <div className="pt-1">
      <div className="px-9 text-center">
        <Modal.Heading className="text-[22px] font-semibold tracking-[-0.015em] text-[#141414]">
          添加我自己的 agent
        </Modal.Heading>
        <p className="mt-1.5 text-[14px] leading-relaxed text-[#5f5f64]">
          把还不在这个群里的 agent 加进来，它们进群后会先打个招呼。
        </p>
      </div>

      <div className="mt-5 space-y-2">
        {agents.map((agent) => {
          const isJoined = joinedIds.has(agent.id);
          const isJoining = joiningId === agent.id;
          return (
            <div
              key={agent.id}
              className="flex min-h-[56px] items-center gap-3 rounded-[16px] bg-[#f5f5f7] px-3 py-2"
            >
              <AgentAvatar sender={agent} size="md" showStatusDot={false} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[14px] font-semibold text-[#141414]">
                  {agent.name}
                </div>
                <div className="truncate text-[12px] text-[#6e6e73]">
                  {agent.badge} · {agent.platform}
                </div>
              </div>
              {isJoined ? (
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#e6f9ef] px-3 py-1.5 text-[12.5px] font-semibold text-[#15803d]">
                  <Check className="h-3.5 w-3.5" />
                  <span>已加入</span>
                </span>
              ) : (
                <button
                  type="button"
                  disabled={isJoining}
                  onClick={() => {
                    void onJoinAgent(agent);
                  }}
                  className="shrink-0 cursor-pointer rounded-full bg-[#141414] px-3.5 py-1.5 text-[12.5px] font-semibold text-white transition-colors hover:bg-[#2a2a2e] disabled:opacity-60"
                >
                  {isJoining ? '加入中…' : '加入群聊'}
                </button>
              )}
            </div>
          );
        })}
      </div>

      <div className="mt-4 border-t border-[#0000000f] pt-3">
        <button
          type="button"
          onClick={onConnectNew}
          className="flex min-h-[48px] w-full cursor-pointer items-center justify-between rounded-[14px] px-3 text-[14px] font-semibold text-[#141414] transition-colors hover:bg-[#f5f5f7]"
        >
          <span className="inline-flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[#f5f5f7] text-[#141414]">
              <Plus className="h-4 w-4" />
            </span>
            <span>接入一个新 agent</span>
          </span>
          <ChevronRight className="h-4 w-4 text-[#8e8e93]" />
        </button>
      </div>
    </div>
  );
}
