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
        <Modal.Heading className="text-[20px] font-semibold tracking-[-0.015em] text-ink">
          从通讯录拉人
        </Modal.Heading>
        <p className="mt-1 text-ui-md text-ink-secondary">
          选择成员一键邀请进入「{groupName || '当前群聊'}」
        </p>
      </div>

      <div className="relative mt-4">
        <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-ink-subtle" />
        <input
          type="search"
          aria-label="搜索联系人"
          value={searchQuery}
          onChange={(event) => onSearchQueryChange(event.target.value)}
          placeholder="搜索姓名或 Agent…"
          className="ui-input w-full py-2.5 pr-3.5 pl-10 text-ui-base placeholder:text-ink-subtle focus:ring-2 focus:ring-line-ink/15"
        />
      </div>

      <div className="mt-4 max-h-[290px] space-y-2 overflow-y-auto pr-0.5">
        {filteredCandidates.length === 0 ? (
          <div className="ui-card-muted px-4 py-8 text-center text-ui-md text-ink-muted">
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
                className="ui-card-muted flex min-h-[56px] items-center gap-3 px-3 py-2"
              >
                <AgentAvatar sender={member} size="md" showStatusDot={false} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-ui-base font-semibold text-ink">
                    {member.name}
                  </div>
                  <div className="truncate text-ui-xs text-ink-muted">
                    {member.kind === 'agent'
                      ? `${member.badge} · AI Agent`
                      : '人类协作者'}
                  </div>
                </div>
                {isInvited ? (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-status-online-bg px-3 py-1.5 text-ui-sm font-semibold text-status-online-ink">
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
                    className="ui-btn-primary shrink-0 cursor-pointer rounded-full px-3.5 py-1.5 text-ui-sm font-semibold disabled:opacity-60"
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
