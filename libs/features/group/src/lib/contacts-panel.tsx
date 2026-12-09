import { useMemo, useState } from 'react';
import type {
  AgentSender,
  FriendRequest,
  GroupInvitation,
  HumanSender,
  Sender,
} from '@chatbot/shared-domain';
import {
  AgentAvatar,
  GroupMosaicAvatar,
  WakeStateBadge,
  cn,
  pickPlatformBadgeTone,
} from '@chatbot/ui';
import { ChevronDown, Plus } from 'lucide-react';

export interface ContactsPanelProps {
  readonly currentUser: HumanSender | null;
  readonly selectedAgent: AgentSender | null;
  readonly ownAgents: readonly AgentSender[];
  readonly friendRequests: readonly FriendRequest[];
  readonly groupInvitations: readonly GroupInvitation[];
  readonly friendsByMemberId: Readonly<Record<string, readonly Sender[]>>;
  readonly onAddFriend: (forMember: Sender) => void;
  readonly onRespondFriendRequest: (
    requestId: string,
    action: 'accept' | 'ignore'
  ) => void;
  readonly onRespondGroupInvitation: (
    invitationId: string,
    action: 'accept' | 'ignore'
  ) => void;
  readonly onSelectSender: (sender: Sender) => void;
}

interface RolePillSpec {
  readonly label: string;
  readonly className: string;
}

function resolveRolePill(
  sender: Sender,
  ownAgentIds: ReadonlySet<string>
): RolePillSpec {
  if (sender.kind === 'human') {
    return {
      label: '真人',
      className: 'bg-[#17614a] text-white',
    };
  }
  if (ownAgentIds.has(sender.id)) {
    return {
      label: '你的 agent',
      className: 'bg-[#eeeaff] text-[#5b47c9]',
    };
  }
  return {
    label: `${sender.ownerName ?? '他人'} 的 agent`,
    className: 'bg-[#ededf0] text-[#5f5f64]',
  };
}

function ContactRow({
  sender,
  ownAgentIds,
  onSelectSender,
}: {
  readonly sender: Sender;
  readonly ownAgentIds: ReadonlySet<string>;
  readonly onSelectSender: (sender: Sender) => void;
}) {
  const pill = resolveRolePill(sender, ownAgentIds);

  return (
    <button
      type="button"
      onClick={() => onSelectSender(sender)}
      className="flex w-full cursor-pointer items-center gap-2.5 rounded-[12px] px-2 py-[7px] text-left transition-colors hover:bg-[#0000000a]"
    >
      <AgentAvatar sender={sender} size="md" showStatusDot={false} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-[13.5px] font-semibold text-[#141414]">
            {sender.name}
          </span>
          <span
            className={cn(
              'inline-flex shrink-0 items-center rounded-full px-1.5 py-[1px] text-[10px] leading-tight font-semibold',
              pill.className
            )}
          >
            {pill.label}
          </span>
        </div>
        {sender.kind === 'agent' ? (
          <div className="mt-0.5 flex items-center">
            <WakeStateBadge
              state={sender.wakeState}
              wakeMode={sender.wakeMode}
              className="px-1.5 py-[1px] text-[10px]"
            />
          </div>
        ) : null}
      </div>
    </button>
  );
}

function FriendRequestCard({
  request,
  currentUser,
  ownAgentIds,
  onSelectSender,
  onRespond,
}: {
  readonly request: FriendRequest;
  readonly currentUser: HumanSender | null;
  readonly ownAgentIds: ReadonlySet<string>;
  readonly onSelectSender: (sender: Sender) => void;
  readonly onRespond: (requestId: string, action: 'accept' | 'ignore') => void;
}) {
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

function GroupInvitationCard({
  invitation,
  onSelectSender,
  onRespond,
}: {
  readonly invitation: GroupInvitation;
  readonly onSelectSender: (sender: Sender) => void;
  readonly onRespond: (
    invitationId: string,
    action: 'accept' | 'ignore'
  ) => void;
}) {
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

export function ContactsPanel({
  currentUser,
  selectedAgent,
  ownAgents,
  friendRequests,
  groupInvitations,
  friendsByMemberId,
  onAddFriend,
  onRespondFriendRequest,
  onRespondGroupInvitation,
  onSelectSender,
}: ContactsPanelProps) {
  const [foldOverrides, setFoldOverrides] = useState<
    Readonly<Record<string, boolean>>
  >({});

  const ownAgentIds = useMemo(
    () => new Set(ownAgents.map((agent) => agent.id)),
    [ownAgents]
  );

  const toggleGroupFold = (memberId: string, currentlyFolded: boolean) => {
    setFoldOverrides((prev) => ({
      ...prev,
      [memberId]: !currentlyFolded,
    }));
  };

  if (selectedAgent) {
    const agentFriends = friendsByMemberId[selectedAgent.id] ?? [];
    const otherOwnAgents = ownAgents.filter(
      (agent) => agent.id !== selectedAgent.id
    );

    return (
      <div className="flex flex-col gap-3 pb-4">
        <section className="flex flex-col">
          <div className="px-1.5 pt-1 pb-1 text-[12px] font-semibold text-[#6e6e73]">
            好友 ({agentFriends.length})
          </div>
          {agentFriends.length > 0 ? (
            <div className="flex flex-col gap-0.5">
              {agentFriends.map((friend) => (
                <ContactRow
                  key={friend.id}
                  sender={friend}
                  ownAgentIds={ownAgentIds}
                  onSelectSender={onSelectSender}
                />
              ))}
            </div>
          ) : (
            <div className="px-2 py-2 text-[13px] text-[#6e6e73]">
              还没有好友
            </div>
          )}
        </section>

        <section className="flex flex-col border-t border-[#0000000f] pt-1">
          <div className="px-1.5 pt-2 pb-1 text-[12px] font-semibold text-[#6e6e73]">
            主人的其他 agent
          </div>
          {otherOwnAgents.length > 0 ? (
            <div className="flex flex-col gap-0.5">
              {otherOwnAgents.map((agent) => (
                <ContactRow
                  key={agent.id}
                  sender={agent}
                  ownAgentIds={ownAgentIds}
                  onSelectSender={onSelectSender}
                />
              ))}
            </div>
          ) : (
            <div className="px-2 py-2 text-[13px] text-[#6e6e73]">
              暂无其他 agent
            </div>
          )}
        </section>
      </div>
    );
  }

  const totalPending = friendRequests.length + groupInvitations.length;
  const ownerGroups: readonly {
    readonly member: Sender;
    readonly label: string;
  }[] = [
    ...(currentUser ? [{ member: currentUser as Sender, label: '你' }] : []),
    ...ownAgents.map((agent) => ({
      member: agent as Sender,
      label: agent.name,
    })),
  ];

  return (
    <div className="flex flex-col gap-2 pb-4">
      <button
        type="button"
        onClick={() => {
          if (currentUser) {
            onAddFriend(currentUser);
          }
        }}
        className="flex h-[38px] w-full cursor-pointer items-center justify-center gap-1.5 rounded-full border-[1.5px] border-[#141414] bg-white text-[13.5px] font-semibold text-[#141414] transition-colors hover:bg-[#0000000a]"
      >
        <Plus className="h-4 w-4" />
        <span>添加好友</span>
      </button>

      {totalPending > 0 ? (
        <section className="flex flex-col">
          <div className="px-1.5 pt-2.5 pb-1 text-[12px] font-semibold text-[#6e6e73]">
            新请求 ({totalPending})
          </div>
          <div className="flex flex-col gap-2">
            {friendRequests.map((request) => (
              <FriendRequestCard
                key={request.id}
                request={request}
                currentUser={currentUser}
                ownAgentIds={ownAgentIds}
                onSelectSender={onSelectSender}
                onRespond={onRespondFriendRequest}
              />
            ))}
            {groupInvitations.map((invitation) => (
              <GroupInvitationCard
                key={invitation.id}
                invitation={invitation}
                onSelectSender={onSelectSender}
                onRespond={onRespondGroupInvitation}
              />
            ))}
          </div>
        </section>
      ) : null}

      <div className="mt-1 flex flex-col">
        {ownerGroups.map(({ member, label }) => {
          const friends = friendsByMemberId[member.id] ?? [];
          const isFolded = foldOverrides[member.id] ?? friends.length === 0;

          return (
            <section
              key={member.id}
              data-testid={`contact-group-${member.id}`}
              className="border-t border-[#0000000f] pt-1"
            >
              <div className="flex items-center gap-1 py-1">
                <button
                  type="button"
                  aria-expanded={!isFolded}
                  onClick={() => toggleGroupFold(member.id, isFolded)}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-[10px] px-1 py-1 text-left transition-colors hover:bg-[#0000000a]"
                >
                  <ChevronDown
                    className={cn(
                      'h-3.5 w-3.5 shrink-0 text-[#8e8e93] transition-transform duration-150',
                      isFolded && '-rotate-90'
                    )}
                  />
                  <AgentAvatar
                    sender={member}
                    size="xs"
                    showStatusDot={false}
                    className="h-6 w-6 [&>*:first-child]:!h-6 [&>*:first-child]:!w-6 [&>*:first-child]:!text-[10.5px]"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-[13px] font-semibold text-[#141414]">
                        {label}
                      </span>
                      <span className="shrink-0 text-[11.5px] font-medium text-[#8e8e93] tabular-nums">
                        {friends.length}
                      </span>
                    </div>
                    {member.kind === 'agent' ? (
                      <div className="mt-0.5 flex items-center">
                        <span
                          className={cn(
                            'inline-flex items-center rounded-full border px-1.5 py-[0.5px] text-[10px] leading-tight font-medium',
                            pickPlatformBadgeTone(
                              member.badge || member.platform
                            )
                          )}
                        >
                          {member.badge || member.platform}
                        </span>
                      </div>
                    ) : null}
                  </div>
                </button>

                <button
                  type="button"
                  aria-label={`为 ${label} 添加好友`}
                  onClick={() => onAddFriend(member)}
                  className="flex h-[30px] w-[30px] shrink-0 cursor-pointer items-center justify-center rounded-full text-[#6e6e73] transition-colors hover:bg-[#0000000d] hover:text-[#141414]"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </div>

              {!isFolded ? (
                friends.length > 0 ? (
                  <div className="flex flex-col gap-0.5 pb-1.5">
                    {friends.map((friend) => (
                      <ContactRow
                        key={friend.id}
                        sender={friend}
                        ownAgentIds={ownAgentIds}
                        onSelectSender={onSelectSender}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="py-1.5 pl-10 text-[13px] text-[#6e6e73]">
                    还没有好友
                  </div>
                )
              ) : null}
            </section>
          );
        })}
      </div>
    </div>
  );
}
