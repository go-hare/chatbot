import { afterEach, describe, expect, it } from 'vitest';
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

  it('handles friend requests and emits group.joined when accepting a group invitation', async () => {
    setChatTransport(new MockChatTransport());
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
    useContactsStore.getState().respondFriendRequest(firstRequest.id, 'accept');

    const afterFriend = useContactsStore.getState();
    expect(afterFriend.friendRequests).toHaveLength(0);
    expect(
      afterFriend.friendsByMemberId[firstRequest.to.id]?.some(
        (friend) => friend.id === firstRequest.from.id
      )
    ).toBe(true);

    const [firstInvitation] = afterFriend.groupInvitations;
    await useContactsStore
      .getState()
      .respondGroupInvitation(firstInvitation.id, 'accept');

    expect(useContactsStore.getState().groupInvitations).toHaveLength(0);
    const joinedEvent = emitted.find((e) => e.type === 'group.joined');
    expect(joinedEvent?.type).toBe('group.joined');
    if (joinedEvent?.type === 'group.joined') {
      expect(joinedEvent.group.name).toBe(firstInvitation.groupName);
      expect(joinedEvent.select).toBe(true);
      expect(joinedEvent.messages.length).toBeGreaterThanOrEqual(1);
    }
  });
});
