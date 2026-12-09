import { useState } from 'react';
import type {
  FriendRequest,
  GroupInvitation,
  HumanSender,
  Sender,
} from '@chatbot/shared-util-domain';
import { AgentAvatar, GroupMosaicAvatar, cn } from '@chatbot/shared-ui';
import { ChevronDown } from 'lucide-react';

export interface FriendRequestCardProps {
  readonly request: FriendRequest;
  readonly currentUser: HumanSender | null;
  readonly ownAgentIds: ReadonlySet<string>;
  readonly onSelectSender: (sender: Sender) => void;
  readonly onRespond: (requestId: string, action: 'accept' | 'ignore') => void;
}

export function FriendRequestCard({
  request,
  currentUser,
  ownAgentIds,
  onSelectSender,
  onRespond,
}: FriendRequestCardProps) {
  const [noteExpanded, setNoteExpanded] = useState(false);

  const isOtherAgent =
    request.from.kind === 'agent' && !ownAgentIds.has(request.from.id);
  const isSelfTarget =
    request.to.kind === 'human' &&
    (Boolean(request.to.isSelf) ||
      (currentUser !== null && request.to.id === currentUser.id));
  const targetLabel = isSelfTarget ? '你' : request.to.name;
  const trimmedNote = request.note?.trim() ?? '';
  const isLongNote = trimmedNote.length > 34;

  return (
    <div
      data-testid={`friend-request-${request.id}`}
      className="flex flex-col gap-2 rounded-[16px] border border-[#00000012] bg-white px-3 py-2.5"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => onSelectSender(request.from)}
          className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-full pr-1 text-left transition-opacity hover:opacity-80"
        >
          <AgentAvatar sender={request.from} size="sm" showStatusDot={false} />
          <span className="truncate text-[13px] font-semibold text-[#141414]">
            {request.from.name}
          </span>
          {isOtherAgent && request.from.kind === 'agent' ? (
            <span className="inline-flex shrink-0 items-center rounded-full bg-[#ededf0] px-1.5 py-[1px] text-[10px] leading-tight font-semibold text-[#5f5f64]">
              {request.from.ownerName ?? '他人'} 的 agent
            </span>
          ) : null}
        </button>

        <span aria-hidden="true" className="text-[12px] text-[#8e8e93]">
          →
        </span>

        <span className="inline-flex min-w-0 items-center gap-1">
          <AgentAvatar
            sender={request.to}
            size="xs"
            showStatusDot={false}
            className="h-[18px] w-[18px] [&>*:first-child]:!h-[18px] [&>*:first-child]:!w-[18px] [&>*:first-child]:!text-[9px]"
          />
          <span className="truncate text-[12px] font-medium text-[#5f5f64]">
            {targetLabel}
          </span>
        </span>
      </div>

      {trimmedNote ? (
        <div className="flex items-start gap-1">
          <p
            className={cn(
              'min-w-0 flex-1 text-[13px] leading-snug text-[#2a2a30]',
              !noteExpanded && 'line-clamp-2'
            )}
          >
            {trimmedNote}
          </p>
          {isLongNote ? (
            <button
              type="button"
              aria-label={noteExpanded ? '收起验证消息' : '展开验证消息'}
              aria-expanded={noteExpanded}
              onClick={() => setNoteExpanded((prev) => !prev)}
              className="mt-0.5 flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-full text-[#8e8e93] transition-colors hover:bg-[#0000000a] hover:text-[#141414]"
            >
              <ChevronDown
                className={cn(
                  'h-3.5 w-3.5 transition-transform duration-150',
                  noteExpanded && 'rotate-180'
                )}
              />
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="flex items-center gap-1.5 pt-0.5">
        <button
          type="button"
          onClick={() => onRespond(request.id, 'accept')}
          className="h-8 flex-1 cursor-pointer rounded-full bg-[#141414] text-[12.5px] font-semibold text-white transition-colors hover:bg-[#2a2a2e]"
        >
          通过
        </button>
        <button
          type="button"
          onClick={() => onRespond(request.id, 'ignore')}
          className="h-8 flex-1 cursor-pointer rounded-full bg-[#0000000d] text-[12.5px] font-semibold text-[#141414] transition-colors hover:bg-[#00000018]"
        >
          忽略
        </button>
      </div>
    </div>
  );
}

export interface GroupInvitationCardProps {
  readonly invitation: GroupInvitation;
  readonly onSelectSender: (sender: Sender) => void;
  readonly onRespond: (
    invitationId: string,
    action: 'accept' | 'ignore'
  ) => void;
}

export function GroupInvitationCard({
  invitation,
  onSelectSender,
  onRespond,
}: GroupInvitationCardProps) {
  const primaryInviter = invitation.inviters[0] ?? null;

  return (
    <div
      data-testid={`group-invitation-${invitation.id}`}
      className="flex flex-col gap-2 rounded-[16px] border border-[#00000012] bg-white px-3 py-2.5"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        {primaryInviter ? (
          <button
            type="button"
            onClick={() => onSelectSender(primaryInviter)}
            className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-full pr-0.5 text-left transition-opacity hover:opacity-80"
          >
            <AgentAvatar
              sender={primaryInviter}
              size="sm"
              showStatusDot={false}
            />
            <span className="truncate text-[13px] font-semibold text-[#141414]">
              {primaryInviter.name}
            </span>
          </button>
        ) : null}

        <span aria-hidden="true" className="text-[12px] text-[#8e8e93]">
          →
        </span>

        <span className="inline-flex min-w-0 items-center gap-1.5">
          <GroupMosaicAvatar
            members={invitation.groupMembers}
            className="h-[22px] w-[22px] gap-[1px] p-[1px]"
          />
          <span className="truncate text-[13px] font-semibold text-[#141414]">
            {invitation.groupName}
          </span>
        </span>
      </div>

      <div className="text-[12px] text-[#6e6e73]">
        共 {invitation.groupMembers.length} 位成员
      </div>

      <div className="flex items-center gap-1.5 pt-0.5">
        <button
          type="button"
          onClick={() => onRespond(invitation.id, 'accept')}
          className="h-8 flex-1 cursor-pointer rounded-full bg-[#141414] text-[12.5px] font-semibold text-white transition-colors hover:bg-[#2a2a2e]"
        >
          接受
        </button>
        <button
          type="button"
          onClick={() => onRespond(invitation.id, 'ignore')}
          className="h-8 flex-1 cursor-pointer rounded-full bg-[#0000000d] text-[12.5px] font-semibold text-[#141414] transition-colors hover:bg-[#00000018]"
        >
          忽略
        </button>
      </div>
    </div>
  );
}
