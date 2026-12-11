import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MockChatTransport,
  createInitialFriendRequests,
  createInitialFriendsByMemberId,
  createInitialGroupInvitations,
  domainEventBus,
  resetDomainEventBus,
  setChatTransport,
  type DomainEvent,
} from '@chatbot/shared-data-access-api';
import { resetContactsStore, useContactsStore } from './contacts-store';

describe('useContactsStore', () => {
  afterEach(() => {
    resetContactsStore();
    resetDomainEventBus();
    setChatTransport(new MockChatTransport());
  });

  it('persists friend requests and group invitations via transport and emits group.joined on accept', async () => {
    const transport = new MockChatTransport();
    setChatTransport(transport);
    const friendSpy = vi.spyOn(transport, 'respondFriendRequest');
    const inviteSpy = vi.spyOn(transport, 'respondGroupInvitation');
    const emitted: DomainEvent[] = [];
    domainEventBus.subscribe((event) => emitted.push(event));

    useContactsStore.getState().hydrateContacts({
      friendRequests: createInitialFriendRequests(),
      groupInvitations: createInitialGroupInvitations(),
      friendsByMemberId: createInitialFriendsByMemberId(),
    });

    const initial = useContactsStore.getState();
    expect(initial.friendRequests).toHaveLength(1);
    expect(initial.groupInvitations).toHaveLength(1);
    expect(initial.friendsByMemberId['human-self']).toHaveLength(2);
    expect(initial.friendsByMemberId['agent-deepseek']).toEqual([]);

    const [firstRequest] = initial.friendRequests;
    await useContactsStore
      .getState()
      .respondFriendRequest(firstRequest.id, 'accept');

    expect(friendSpy).toHaveBeenCalledWith(firstRequest.id, true);
    const afterFriend = useContactsStore.getState();
    expect(afterFriend.friendRequests).toHaveLength(0);
    expect(
      afterFriend.friendsByMemberId[firstRequest.to.id]?.some(
        (friend) => friend.id === firstRequest.from.id
      )
    ).toBe(true);
    const persistedContactsAfterFriend = await transport.listContacts();
    expect(persistedContactsAfterFriend.friendRequests).toHaveLength(0);
    expect(
      persistedContactsAfterFriend.friends.some(
        (friend) => friend.id === firstRequest.from.id
      )
    ).toBe(true);

    const [firstInvitation] = afterFriend.groupInvitations;
    await useContactsStore
      .getState()
      .respondGroupInvitation(firstInvitation.id, 'accept');

    expect(inviteSpy).toHaveBeenCalledWith(firstInvitation.id, true);
    expect(useContactsStore.getState().groupInvitations).toHaveLength(0);
    const joinedEvent = emitted.find((e) => e.type === 'group.joined');
    expect(joinedEvent?.type === 'group.joined').toBe(true);
    if (joinedEvent?.type === 'group.joined') {
      expect(joinedEvent.group.name).toBe(firstInvitation.groupName);
      expect(joinedEvent.select).toBe(true);
      expect(joinedEvent.messages.length).toBeGreaterThanOrEqual(1);
    }
  });

  it('persists ignored group invitations via transport without emitting group.joined', async () => {
    const transport = new MockChatTransport();
    setChatTransport(transport);
    const inviteSpy = vi.spyOn(transport, 'respondGroupInvitation');
    const emitted: DomainEvent[] = [];
    domainEventBus.subscribe((event) => emitted.push(event));

    const invitations = createInitialGroupInvitations();
    useContactsStore.getState().hydrateContacts({
      friendRequests: [],
      groupInvitations: invitations,
      friendsByMemberId: createInitialFriendsByMemberId(),
    });

    await useContactsStore
      .getState()
      .respondGroupInvitation(invitations[0].id, 'ignore');

    expect(inviteSpy).toHaveBeenCalledWith(invitations[0].id, false);
    expect(useContactsStore.getState().groupInvitations).toHaveLength(0);
    expect(emitted.some((e) => e.type === 'group.joined')).toBe(false);
    expect((await transport.listContacts()).groupInvitations).toHaveLength(0);
  });

  it('refreshes contacts, searches candidates, sends friend requests (including autoAccepted and error propagation), and removes friends', async () => {
    const transport = new MockChatTransport();
    setChatTransport(transport);

    await useContactsStore.getState().refreshContacts('human-self');
    const refreshed = useContactsStore.getState();
    expect(refreshed.friendRequests).toHaveLength(1);
    expect(refreshed.friendsByMemberId['human-self']).toHaveLength(2);
    expect(refreshed.friendsByMemberId['agent-claude']).toHaveLength(2);

    const searchResults = await useContactsStore
      .getState()
      .searchContacts('苏杭');
    expect(searchResults.some((item) => item.sender.id === 'human-suhang')).toBe(
      true
    );

    const sent = await useContactsStore.getState().sendFriendRequest({
      fromId: 'human-self',
      toId: 'human-suhang',
      note: '交个朋友',
    });
    expect(sent.autoAccepted).toBe(false);
    expect(
      useContactsStore
        .getState()
        .outgoingFriendRequests.some((req) => req.id === sent.request.id)
    ).toBe(true);

    // Sending to incoming requester auto-accepts and updates friendsByMemberId
    const autoAccepted = await useContactsStore.getState().sendFriendRequest({
      fromId: 'human-self',
      toId: 'agent-suhang-glm',
    });
    expect(autoAccepted.autoAccepted).toBe(true);
    expect(
      useContactsStore
        .getState()
        .friendsByMemberId['human-self']?.some(
          (friend) => friend.id === 'agent-suhang-glm'
        )
    ).toBe(true);
    expect(useContactsStore.getState().friendRequests).toHaveLength(0);

    // Remove friend updates friendsByMemberId
    await useContactsStore
      .getState()
      .removeFriend('agent-suhang-glm', 'human-self');
    expect(
      useContactsStore
        .getState()
        .friendsByMemberId['human-self']?.some(
          (friend) => friend.id === 'agent-suhang-glm'
        )
    ).toBe(false);

    // Server errors propagate to callers instead of being swallowed
    vi.spyOn(transport, 'sendFriendRequest').mockRejectedValueOnce(
      new Error('对方暂不接收好友申请')
    );
    await expect(
      useContactsStore.getState().sendFriendRequest({
        fromId: 'human-self',
        toId: 'human-suhang',
      })
    ).rejects.toThrow('对方暂不接收好友申请');
  });
});
