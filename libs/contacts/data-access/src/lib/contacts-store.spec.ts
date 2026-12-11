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

  it('ignores out-of-order refreshContacts responses, rolls back respondFriendRequest on failure, and scopes removeFriend without ownerId to knownCurrentUserId', async () => {
    const transport = new MockChatTransport();
    setChatTransport(transport);

    const initialRequests = createInitialFriendRequests();
    const initialFriends = createInitialFriendsByMemberId();
    useContactsStore.getState().hydrateContacts({
      friendRequests: initialRequests,
      groupInvitations: [],
      friendsByMemberId: initialFriends,
      currentUserId: 'human-self',
    });

    // 1. Out-of-order concurrent refreshContacts: slower earlier call must NOT overwrite fresher later call
    const baseBundle = await transport.listContacts();
    let resolveFirst!: (val: typeof baseBundle) => void;
    let resolveSecond!: (val: typeof baseBundle) => void;
    const firstPromise = new Promise<typeof baseBundle>((resolve) => {
      resolveFirst = resolve;
    });
    const secondPromise = new Promise<typeof baseBundle>((resolve) => {
      resolveSecond = resolve;
    });
    const listSpy = vi
      .spyOn(transport, 'listContacts')
      .mockImplementationOnce(() => firstPromise)
      .mockImplementationOnce(() => secondPromise);

    const firstRefresh = useContactsStore.getState().refreshContacts();
    const secondRefresh = useContactsStore.getState().refreshContacts();

    resolveSecond({
      ...baseBundle,
      friendRequests: [],
    });
    await secondRefresh;
    expect(useContactsStore.getState().friendRequests).toHaveLength(0);

    resolveFirst({
      ...baseBundle,
      friendRequests: initialRequests,
    });
    await firstRefresh;
    expect(useContactsStore.getState().friendRequests).toHaveLength(0);
    listSpy.mockRestore();

    // 2. respondFriendRequest restores snapshot and rethrows on transport failure
    useContactsStore.getState().hydrateContacts({
      friendRequests: initialRequests,
      groupInvitations: [],
      friendsByMemberId: initialFriends,
      currentUserId: 'human-self',
    });
    vi.spyOn(transport, 'respondFriendRequest').mockRejectedValueOnce(
      new Error('处理失败')
    );
    await expect(
      useContactsStore
        .getState()
        .respondFriendRequest(initialRequests[0].id, 'accept')
    ).rejects.toThrow('处理失败');
    expect(useContactsStore.getState().friendRequests).toEqual(initialRequests);
    expect(useContactsStore.getState().friendsByMemberId).toEqual(
      initialFriends
    );

    // 3. removeFriend(friendId) without ownerId defaults to knownCurrentUserId and preserves own agents' friend lists
    const sharedFriend = initialFriends['human-self'].find((f) =>
      initialFriends['agent-claude'].some((af) => af.id === f.id)
    );
    expect(sharedFriend).toBeDefined();
    if (!sharedFriend) {
      return;
    }
    vi.spyOn(transport, 'removeFriend').mockResolvedValueOnce(undefined);
    vi.spyOn(transport, 'listContacts').mockRejectedValueOnce(
      new Error('offline refresh')
    );
    await useContactsStore.getState().removeFriend(sharedFriend.id);
    expect(
      useContactsStore
        .getState()
        .friendsByMemberId['human-self']?.some((f) => f.id === sharedFriend.id)
    ).toBe(false);
    expect(
      useContactsStore
        .getState()
        .friendsByMemberId['agent-claude']?.some(
          (f) => f.id === sharedFriend.id
        )
    ).toBe(true);
  });
});
