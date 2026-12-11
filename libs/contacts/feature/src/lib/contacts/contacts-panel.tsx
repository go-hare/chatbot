import { useCallback, useMemo, useState } from 'react';
import { useContactsStore } from '@chatbot/contacts-data-access';
import type {
  AgentSender,
  FriendRequest,
  GroupInvitation,
  HumanSender,
  Sender,
} from '@chatbot/shared-util-domain';
import { AgentAvatar, cn, pickPlatformBadgeTone } from '@chatbot/shared-ui';
import { ChevronDown, Plus } from 'lucide-react';
import { ContactRow } from './contact-rows';
import { FriendRequestCard, GroupInvitationCard } from './request-cards';

export interface ContactsPanelProps {
  readonly currentUser: HumanSender | null;
  readonly selectedAgent: AgentSender | null;
  readonly ownAgents: readonly AgentSender[];
  readonly friendRequests?: readonly FriendRequest[];
  readonly groupInvitations?: readonly GroupInvitation[];
  readonly friendsByMemberId?: Readonly<Record<string, readonly Sender[]>>;
  readonly onAddFriend: (forMember: Sender) => void;
  readonly onRespondFriendRequest?: (
    requestId: string,
    action: 'accept' | 'ignore'
  ) => void;
  readonly onRespondGroupInvitation?: (
    invitationId: string,
    action: 'accept' | 'ignore'
  ) => void | Promise<void>;
  readonly onGroupInvitationAccepted?: () => void;
  readonly onSelectSender: (sender: Sender) => void;
}

export function ContactsPanel({
  currentUser,
  selectedAgent,
  ownAgents,
  friendRequests: friendRequestsProp,
  groupInvitations: groupInvitationsProp,
  friendsByMemberId: friendsByMemberIdProp,
  onAddFriend,
  onRespondFriendRequest,
  onRespondGroupInvitation,
  onGroupInvitationAccepted,
  onSelectSender,
}: ContactsPanelProps) {
  const storeFriendRequests = useContactsStore((s) => s.friendRequests);
  const storeGroupInvitations = useContactsStore((s) => s.groupInvitations);
  const storeFriendsByMemberId = useContactsStore((s) => s.friendsByMemberId);
  const storeRespondFriendRequest = useContactsStore(
    (s) => s.respondFriendRequest
  );
  const storeRespondGroupInvitation = useContactsStore(
    (s) => s.respondGroupInvitation
  );

  const friendRequests = friendRequestsProp ?? storeFriendRequests;
  const groupInvitations = groupInvitationsProp ?? storeGroupInvitations;
  const friendsByMemberId = friendsByMemberIdProp ?? storeFriendsByMemberId;
  const handleRespondFriendRequest =
    onRespondFriendRequest ?? storeRespondFriendRequest;

  const handleRespondGroupInvitation = useCallback(
    (invitationId: string, action: 'accept' | 'ignore') => {
      if (onRespondGroupInvitation) {
        void onRespondGroupInvitation(invitationId, action);
        return;
      }
      void storeRespondGroupInvitation(invitationId, action).then(() => {
        if (action === 'accept') {
          onGroupInvitationAccepted?.();
        }
      });
    },
    [
      onGroupInvitationAccepted,
      onRespondGroupInvitation,
      storeRespondGroupInvitation,
    ]
  );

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
    const agentIncomingRequests = friendRequests.filter(
      (request) => request.to.id === selectedAgent.id
    );
    const otherOwnAgents = ownAgents.filter(
      (agent) => agent.id !== selectedAgent.id
    );

    return (
      <div className="flex flex-col gap-3 pb-4">
        <button
          type="button"
          onClick={() => onAddFriend(selectedAgent)}
          className="flex h-[38px] w-full cursor-pointer items-center justify-center gap-1.5 rounded-full border-[1.5px] border-line-ink bg-surface px-3 text-ui-md font-semibold text-ink transition-colors hover:bg-line-subtle"
        >
          <Plus className="h-4 w-4 shrink-0" />
          <span className="truncate">为 {selectedAgent.name} 添加好友</span>
        </button>

        {agentIncomingRequests.length > 0 ? (
          <section className="flex flex-col">
            <div className="px-1.5 pt-1 pb-1 text-ui-xs font-semibold text-ink-muted">
              新请求 ({agentIncomingRequests.length})
            </div>
            <div className="flex flex-col gap-2">
              {agentIncomingRequests.map((request) => (
                <FriendRequestCard
                  key={request.id}
                  request={request}
                  currentUser={currentUser}
                  ownAgentIds={ownAgentIds}
                  onSelectSender={onSelectSender}
                  onRespond={handleRespondFriendRequest}
                />
              ))}
            </div>
          </section>
        ) : null}

        <section className="flex flex-col">
          <div className="px-1.5 pt-1 pb-1 text-ui-xs font-semibold text-ink-muted">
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
            <div className="px-2 py-2 text-ui text-ink-muted">
              还没有好友
            </div>
          )}
        </section>

        <section className="flex flex-col border-t border-line pt-1">
          <div className="px-1.5 pt-2 pb-1 text-ui-xs font-semibold text-ink-muted">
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
            <div className="px-2 py-2 text-ui text-ink-muted">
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
        className="flex h-[38px] w-full cursor-pointer items-center justify-center gap-1.5 rounded-full border-[1.5px] border-line-ink bg-surface text-ui-md font-semibold text-ink transition-colors hover:bg-line-subtle"
      >
        <Plus className="h-4 w-4" />
        <span>添加好友</span>
      </button>

      {totalPending > 0 ? (
        <section className="flex flex-col">
          <div className="px-1.5 pt-2.5 pb-1 text-ui-xs font-semibold text-ink-muted">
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
                onRespond={handleRespondFriendRequest}
              />
            ))}
            {groupInvitations.map((invitation) => (
              <GroupInvitationCard
                key={invitation.id}
                invitation={invitation}
                onSelectSender={onSelectSender}
                onRespond={handleRespondGroupInvitation}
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
              className="border-t border-line pt-1"
            >
              <div className="flex items-center gap-1 py-1">
                <button
                  type="button"
                  aria-expanded={!isFolded}
                  onClick={() => toggleGroupFold(member.id, isFolded)}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-chip px-1 py-1 text-left transition-colors hover:bg-line-subtle"
                >
                  <ChevronDown
                    className={cn(
                      'h-3.5 w-3.5 shrink-0 text-ink-subtle transition-transform duration-150',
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
                      <span className="truncate text-ui font-semibold text-ink">
                        {label}
                      </span>
                      <span className="shrink-0 text-[11.5px] font-medium text-ink-subtle tabular-nums">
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
                  className="flex h-[30px] w-[30px] shrink-0 cursor-pointer items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-line-subtle hover:text-ink"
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
                  <div className="py-1.5 pl-10 text-ui text-ink-muted">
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
