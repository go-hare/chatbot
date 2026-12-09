import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  domainEventBus,
  getChatTransport,
  resetDomainEventBus,
  setChatTransport,
  type DomainEvent,
} from './domain-event-bus';
import { MockChatTransport } from './mock-chat-transport';

describe('domainEventBus & shared transport singleton', () => {
  afterEach(() => {
    resetDomainEventBus();
    setChatTransport(new MockChatTransport());
  });

  it('delivers typed domain events to subscribers and stops after unsubscribe', () => {
    const received: DomainEvent[] = [];
    const unsubscribe = domainEventBus.subscribe((event) => {
      received.push(event);
    });

    domainEventBus.emit({
      type: 'system.notice',
      groupId: 'grp-arch',
      text: '新成员加入',
    });
    expect(received).toHaveLength(1);
    expect(received[0]).toEqual({
      type: 'system.notice',
      groupId: 'grp-arch',
      text: '新成员加入',
    });

    unsubscribe();
    domainEventBus.emit({
      type: 'group.removed',
      groupId: 'grp-arch',
    });
    expect(received).toHaveLength(1);
  });

  it('clears listeners and invokes reset hooks on resetDomainEventBus', () => {
    const listener = vi.fn();
    const resetHook = vi.fn();

    domainEventBus.subscribe(listener);
    const removeHook = domainEventBus.onReset(resetHook);

    resetDomainEventBus();
    expect(resetHook).toHaveBeenCalledTimes(1);

    domainEventBus.emit({ type: 'group.removed', groupId: 'grp-1' });
    expect(listener).not.toHaveBeenCalled();

    removeHook();
  });

  it('exposes a swappable shared ChatTransport singleton', () => {
    const first = getChatTransport();
    const custom = new MockChatTransport({ chunkDelayMs: 1 });
    setChatTransport(custom);
    expect(getChatTransport()).toBe(custom);
    expect(getChatTransport()).not.toBe(first);
  });
});
