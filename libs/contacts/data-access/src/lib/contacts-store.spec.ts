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
});
