import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_ANONYMOUS_AGENT_ID,
  DEFAULT_TAB_LOCK_IDLE_TTL_MS,
  TabControlLockManager,
  parseScopeFromTabKey,
} from './tab-control-lock';

describe('parseScopeFromTabKey', () => {
  it('extracts scope prefix before the last colon and falls back to global', () => {
    expect(parseScopeFromTabKey('grp-1:tab-1')).toBe('grp-1');
    expect(parseScopeFromTabKey('org:grp-1:tab-2')).toBe('org:grp-1');
    expect(parseScopeFromTabKey('tab-without-scope')).toBe('global');
    expect(parseScopeFromTabKey(':leading-colon')).toBe('global');
    expect(parseScopeFromTabKey('   ')).toBe('global');
  });
});

describe('TabControlLockManager', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('defaults idle TTL to 15 seconds', () => {
    expect(DEFAULT_TAB_LOCK_IDLE_TTL_MS).toBe(15_000);
  });

  it('allows different agents in the same group to operate separate tabs in parallel', () => {
    const manager = new TabControlLockManager();

    const claude = manager.acquire({
      tabKey: 'grp-1:tab-1',
      agentId: 'agent-claude',
      agentName: 'Claude',
    });
    const codex = manager.acquire({
      tabKey: 'grp-1:tab-2',
      agentId: 'agent-codex',
      agentName: 'Codex',
    });

    expect(claude.ok).toBe(true);
    expect(codex.ok).toBe(true);
    expect(manager.getLease('grp-1:tab-1')).toMatchObject({
      tabKey: 'grp-1:tab-1',
      scopeId: 'grp-1',
      agentId: 'agent-claude',
      agentName: 'Claude',
      busy: true,
    });
    expect(manager.getLease('grp-1:tab-2')).toMatchObject({
      tabKey: 'grp-1:tab-2',
      scopeId: 'grp-1',
      agentId: 'agent-codex',
      agentName: 'Codex',
      busy: true,
    });

    manager.dispose();
  });

  it('rejects another agent on the same tab while busy or holding an idle lease with TAB_LOCKED', () => {
    const manager = new TabControlLockManager();

    const first = manager.acquire({
      tabKey: 'grp-1:tab-1',
      agentId: 'agent-claude',
      agentName: 'Claude',
    });
    expect(first.ok).toBe(true);

    // Competing agent while busy
    const whileBusy = manager.acquire({
      tabKey: 'grp-1:tab-1',
      agentId: 'agent-codex',
      agentName: 'Codex',
    });
    expect(whileBusy).toMatchObject({
      ok: false,
      errorCode: 'TAB_LOCKED',
      lockedByAgentId: 'agent-claude',
      lockedByAgentName: 'Claude',
    });
    if (!whileBusy.ok) {
      expect(whileBusy.error).toContain('Claude');
    }

    // Competing agent while idle lease is still active
    manager.finish('grp-1:tab-1', 'agent-claude');
    expect(manager.getLease('grp-1:tab-1')?.busy).toBe(false);

    const whileIdle = manager.acquire({
      tabKey: 'grp-1:tab-1',
      agentId: 'agent-codex',
      agentName: 'Codex',
    });
    expect(whileIdle).toMatchObject({
      ok: false,
      errorCode: 'TAB_LOCKED',
      lockedByAgentId: 'agent-claude',
      lockedByAgentName: 'Claude',
    });

    manager.dispose();
  });

  it('rejects same-agent overlapping calls on same tab (TAB_LOCKED) and another tab in same group (AGENT_BUSY)', () => {
    const manager = new TabControlLockManager();

    const first = manager.acquire({
      tabKey: 'grp-1:tab-1',
      agentId: 'agent-claude',
      agentName: 'Claude',
    });
    expect(first.ok).toBe(true);

    const overlapSameTab = manager.acquire({
      tabKey: 'grp-1:tab-1',
      agentId: 'agent-claude',
      agentName: 'Claude',
    });
    expect(overlapSameTab).toMatchObject({
      ok: false,
      errorCode: 'TAB_LOCKED',
      lockedByAgentId: 'agent-claude',
    });

    const overlapOtherTabSameGroup = manager.acquire({
      tabKey: 'grp-1:tab-2',
      agentId: 'agent-claude',
      agentName: 'Claude',
    });
    expect(overlapOtherTabSameGroup).toMatchObject({
      ok: false,
      errorCode: 'AGENT_BUSY',
      lockedByAgentId: 'agent-claude',
    });

    // Different conversation scope is independent
    const otherGroup = manager.acquire({
      tabKey: 'grp-2:tab-1',
      agentId: 'agent-claude',
      agentName: 'Claude',
    });
    expect(otherGroup.ok).toBe(true);

    manager.dispose();
  });

  it('allows sequential steps by the same agent after finish() and protects anonymous callers via default-agent', () => {
    const manager = new TabControlLockManager();

    const step1 = manager.acquire({
      tabKey: 'grp-1:tab-1',
      agentId: 'agent-claude',
      agentName: 'Claude',
    });
    expect(step1.ok).toBe(true);

    manager.finish('grp-1:tab-1', 'agent-claude');

    const step2 = manager.acquire({
      tabKey: 'grp-1:tab-1',
      agentId: 'agent-claude',
    });
    expect(step2.ok).toBe(true);
    if (step2.ok) {
      expect(step2.lease.busy).toBe(true);
      expect(step2.lease.agentName).toBe('Claude');
    }

    // Anonymous callers normalize to default-agent and still get strict overlap locking
    const anon1 = manager.acquire({ tabKey: 'grp-1:tab-anon' });
    expect(anon1.ok).toBe(true);
    if (anon1.ok) {
      expect(anon1.lease.agentId).toBe(DEFAULT_ANONYMOUS_AGENT_ID);
    }
    const anon2 = manager.acquire({ tabKey: 'grp-1:tab-anon', agentId: '   ' });
    expect(anon2).toMatchObject({
      ok: false,
      errorCode: 'TAB_LOCKED',
      lockedByAgentId: DEFAULT_ANONYMOUS_AGENT_ID,
    });

    manager.dispose();
  });

  it('supports reserveIdle, ownership-checked release, forceRelease, and forceReleaseScope', () => {
    const releasedTabs: string[] = [];
    const manager = new TabControlLockManager({
      onLeaseReleased: (tabKey) => releasedTabs.push(tabKey),
    });

    const reserved = manager.reserveIdle({
      tabKey: 'grp-1:tab-new',
      agentId: 'agent-claude',
      agentName: 'Claude',
    });
    expect(reserved.ok).toBe(true);
    expect(manager.getLease('grp-1:tab-new')?.busy).toBe(false);

    // Another agent cannot steal the reserved tab or release Claude's lease
    expect(
      manager.acquire({ tabKey: 'grp-1:tab-new', agentId: 'agent-codex' })
    ).toMatchObject({
      ok: false,
      errorCode: 'TAB_LOCKED',
      lockedByAgentId: 'agent-claude',
    });
    expect(manager.release('grp-1:tab-new', 'agent-codex')).toBe(false);
    expect(manager.getLease('grp-1:tab-new')?.agentId).toBe('agent-claude');

    // Owning agent can explicitly release, allowing Codex to immediately acquire
    expect(manager.release('grp-1:tab-new', 'agent-claude')).toBe(true);
    expect(manager.getLease('grp-1:tab-new')).toBeNull();
    expect(releasedTabs).toContain('grp-1:tab-new');

    const codexAcquired = manager.acquire({
      tabKey: 'grp-1:tab-new',
      agentId: 'agent-codex',
    });
    expect(codexAcquired.ok).toBe(true);

    // forceRelease clears unconditionally even when busy
    expect(manager.forceRelease('grp-1:tab-new')).toBe(true);
    expect(manager.getLease('grp-1:tab-new')).toBeNull();

    // forceReleaseScope only clears tabs within that scope
    manager.acquire({ tabKey: 'grp-1:a', agentId: 'agent-a' });
    manager.acquire({ tabKey: 'grp-1:b', agentId: 'agent-b' });
    manager.acquire({ tabKey: 'grp-2:a', agentId: 'agent-a' });
    manager.forceReleaseScope('grp-1');
    expect(manager.getLease('grp-1:a')).toBeNull();
    expect(manager.getLease('grp-1:b')).toBeNull();
    expect(manager.getLease('grp-2:a')?.agentId).toBe('agent-a');

    manager.dispose();
  });

  it('automatically releases idle leases when TTL expires', () => {
    vi.useFakeTimers();
    const onLeaseReleased = vi.fn();
    const manager = new TabControlLockManager({
      idleTtlMs: 15_000,
      onLeaseReleased,
    });

    manager.acquire({
      tabKey: 'grp-1:tab-ttl',
      agentId: 'agent-claude',
      agentName: 'Claude',
    });
    manager.finish('grp-1:tab-ttl', 'agent-claude');

    vi.advanceTimersByTime(14_999);
    expect(manager.getLease('grp-1:tab-ttl')?.agentId).toBe('agent-claude');
    expect(
      manager.acquire({ tabKey: 'grp-1:tab-ttl', agentId: 'agent-codex' }).ok
    ).toBe(false);

    vi.advanceTimersByTime(1);
    expect(manager.getLease('grp-1:tab-ttl')).toBeNull();
    expect(onLeaseReleased).toHaveBeenCalledWith(
      'grp-1:tab-ttl',
      expect.objectContaining({ agentId: 'agent-claude' })
    );

    const codex = manager.acquire({
      tabKey: 'grp-1:tab-ttl',
      agentId: 'agent-codex',
    });
    expect(codex.ok).toBe(true);

    manager.dispose();
  });
});
