import type { Sender } from '@chatbot/shared-util-domain';
import { AgentAvatar, Modal } from '@chatbot/shared-ui';
import { Check, Search } from 'lucide-react';

export interface InviteContactsStepProps {
  readonly groupName: string;
  readonly searchQuery: string;
  readonly totalCandidatesCount: number;
  readonly filteredCandidates: readonly Sender[];
  readonly invitedIds: ReadonlySet<string>;
  readonly invitingId: string | null;
  readonly onSearchQueryChange: (value: string) => void;
  readonly onInviteCandidate: (member: Sender) => Promise<void>;
}

export function InviteContactsStep({
  groupName,
  searchQuery,
  totalCandidatesCount,
  filteredCandidates,
  invitedIds,
  invitingId,
  onSearchQueryChange,
  onInviteCandidate,
}: InviteContactsStepProps) {
  return (
    <div className="px-[28px] py-[26px]">
      <div className="px-9 text-center">
        <Modal.Heading className="text-[20px] font-semibold tracking-[-0.015em] text-[#141414]">
          从通讯录拉人
        </Modal.Heading>
        <p className="mt-1 text-[13.5px] text-[#5f5f64]">
          选择成员一键邀请进入「{groupName || '当前群聊'}」
        </p>
      </div>

      <div className="relative mt-4">
        <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[#8e8e93]" />
        <input
          type="search"
          aria-label="搜索联系人"
          value={searchQuery}
          onChange={(event) => onSearchQueryChange(event.target.value)}
          placeholder="搜索姓名或 Agent…"
          className="w-full rounded-[14px] bg-[#f5f5f7] py-2.5 pr-3.5 pl-10 text-[14px] text-[#141414] placeholder:text-[#8e8e93] focus:bg-white focus:ring-2 focus:ring-[#141414]/15 focus:outline-none"
        />
      </div>

      <div className="mt-4 max-h-[290px] space-y-2 overflow-y-auto pr-0.5">
        {filteredCandidates.length === 0 ? (
          <div className="rounded-[16px] bg-[#f5f5f7] px-4 py-8 text-center text-[13.5px] text-[#6e6e73]">
            {totalCandidatesCount === 0
              ? '通讯录成员都已在当前群聊中'
              : '未找到匹配的联系人'}
          </div>
        ) : (
          filteredCandidates.map((member) => {
            const isInvited = invitedIds.has(member.id);
            const isInviting = invitingId === member.id;
            return (
              <div
                key={member.id}
                className="flex min-h-[56px] items-center gap-3 rounded-[16px] bg-[#f5f5f7] px-3 py-2"
              >
                <AgentAvatar sender={member} size="md" showStatusDot={false} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[14px] font-semibold text-[#141414]">
                    {member.name}
                  </div>
                  <div className="truncate text-[12px] text-[#6e6e73]">
                    {member.kind === 'agent'
                      ? `${member.badge} · AI Agent`
                      : '人类协作者'}
                  </div>
                </div>
                {isInvited ? (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#e6f9ef] px-3 py-1.5 text-[12.5px] font-semibold text-[#15803d]">
                    <Check className="h-3.5 w-3.5" />
                    <span>已邀请</span>
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={isInviting}
                    onClick={() => {
                      void onInviteCandidate(member);
                    }}
                    className="shrink-0 cursor-pointer rounded-full bg-[#141414] px-3.5 py-1.5 text-[12.5px] font-semibold text-white transition-colors hover:bg-[#2a2a2e] disabled:opacity-60"
                  >
                    {isInviting ? '邀请中…' : '邀请入群'}
                  </button>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
