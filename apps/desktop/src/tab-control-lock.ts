export const DEFAULT_TAB_LOCK_IDLE_TTL_MS = 15_000;
export const DEFAULT_ANONYMOUS_AGENT_ID = 'default-agent';

export interface TabControlLease {
  readonly tabKey: string;
  readonly scopeId: string;
  readonly agentId: string;
  readonly agentName?: string;
  readonly busy: boolean;
  readonly acquiredAt: number;
  readonly expiresAt: number;
}

export type TabControlAcquireResult =
  | { readonly ok: true; readonly lease: TabControlLease }
  | {
      readonly ok: false;
      readonly errorCode: 'TAB_LOCKED' | 'AGENT_BUSY';
      readonly error: string;
      readonly lockedByAgentId: string;
      readonly lockedByAgentName?: string;
    };

export interface TabControlAcquireRequest {
  readonly tabKey: string;
  readonly agentId?: string;
  readonly agentName?: string;
}

export interface TabControlLockManagerOptions {
  readonly idleTtlMs?: number;
  readonly now?: () => number;
  readonly onLeaseReleased?: (tabKey: string, lease: TabControlLease) => void;
}

interface InternalLeaseEntry {
  lease: TabControlLease;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

export function parseScopeFromTabKey(tabKey: string): string {
  const trimmed = tabKey.trim();
  const sepIndex = trimmed.lastIndexOf(':');
  if (sepIndex <= 0) {
    return 'global';
  }
  return trimmed.slice(0, sepIndex);
}

export function normalizeAgentId(agentId?: string): string {
  const trimmed = typeof agentId === 'string' ? agentId.trim() : '';
  return trimmed.length > 0 ? trimmed : DEFAULT_ANONYMOUS_AGENT_ID;
}

function normalizeAgentName(agentName?: string): string | undefined {
  const trimmed = typeof agentName === 'string' ? agentName.trim() : '';
  return trimmed.length > 0 ? trimmed : undefined;
}

export class TabControlLockManager {
  private readonly leasesByTabKey = new Map<string, InternalLeaseEntry>();
  private readonly idleTtlMs: number;
  private readonly nowFn: () => number;
  private readonly onLeaseReleased?: (
    tabKey: string,
    lease: TabControlLease
  ) => void;

  constructor(options: TabControlLockManagerOptions = {}) {
    this.idleTtlMs =
      typeof options.idleTtlMs === 'number' &&
      Number.isFinite(options.idleTtlMs) &&
      options.idleTtlMs >= 0
        ? options.idleTtlMs
        : DEFAULT_TAB_LOCK_IDLE_TTL_MS;
    this.nowFn = options.now ?? (() => Date.now());
    this.onLeaseReleased = options.onLeaseReleased;
  }

  acquire(request: TabControlAcquireRequest): TabControlAcquireResult {
    const now = this.nowFn();
    this.pruneExpired(now);

    const tabKey = request.tabKey.trim();
    const scopeId = parseScopeFromTabKey(tabKey);
    const normalizedAgentId = normalizeAgentId(request.agentId);
    const normalizedAgentName = normalizeAgentName(request.agentName);

    const existing = this.leasesByTabKey.get(tabKey);
    if (existing) {
      if (existing.lease.agentId !== normalizedAgentId) {
        const holder = existing.lease.agentName || existing.lease.agentId;
        return {
          ok: false,
          errorCode: 'TAB_LOCKED',
          lockedByAgentId: existing.lease.agentId,
          ...(existing.lease.agentName
            ? { lockedByAgentName: existing.lease.agentName }
            : {}),
          error: `当前标签页正由 ${holder} 占用，禁止并发操作同一标签页；请新建或切换到其他标签页执行`,
        };
      }
      if (existing.lease.busy) {
        return {
          ok: false,
          errorCode: 'TAB_LOCKED',
          lockedByAgentId: existing.lease.agentId,
          ...(existing.lease.agentName
            ? { lockedByAgentName: existing.lease.agentName }
            : {}),
          error: '当前标签页已有进行中的浏览器操作，禁止同一标签并发执行',
        };
      }
    }

    for (const entry of this.leasesByTabKey.values()) {
      if (
        entry.lease.scopeId === scopeId &&
        entry.lease.agentId === normalizedAgentId &&
        entry.lease.busy
      ) {
        return {
          ok: false,
          errorCode: 'AGENT_BUSY',
          lockedByAgentId: entry.lease.agentId,
          ...(entry.lease.agentName
            ? { lockedByAgentName: entry.lease.agentName }
            : {}),
          error: '同一 Agent 在当前对话内已有进行中的浏览器操作，禁止并发执行',
        };
      }
    }

    if (existing) {
      this.clearTimer(existing);
    }

    const agentName = normalizedAgentName ?? existing?.lease.agentName;
    const lease: TabControlLease = {
      tabKey,
      scopeId,
      agentId: normalizedAgentId,
      ...(agentName ? { agentName } : {}),
      busy: true,
      acquiredAt: existing?.lease.acquiredAt ?? now,
      expiresAt: Number.POSITIVE_INFINITY,
    };

    this.leasesByTabKey.set(tabKey, { lease, idleTimer: null });
    return { ok: true, lease: { ...lease } };
  }

  reserveIdle(request: TabControlAcquireRequest): TabControlAcquireResult {
    const now = this.nowFn();
    this.pruneExpired(now);

    const tabKey = request.tabKey.trim();
    const scopeId = parseScopeFromTabKey(tabKey);
    const normalizedAgentId = normalizeAgentId(request.agentId);
    const normalizedAgentName = normalizeAgentName(request.agentName);

    const existing = this.leasesByTabKey.get(tabKey);
    if (existing) {
      if (existing.lease.agentId !== normalizedAgentId) {
        const holder = existing.lease.agentName || existing.lease.agentId;
        return {
          ok: false,
          errorCode: 'TAB_LOCKED',
          lockedByAgentId: existing.lease.agentId,
          ...(existing.lease.agentName
            ? { lockedByAgentName: existing.lease.agentName }
            : {}),
          error: `当前标签页正由 ${holder} 占用，禁止并发操作同一标签页；请新建或切换到其他标签页执行`,
        };
      }
      if (existing.lease.busy) {
        return {
          ok: false,
          errorCode: 'TAB_LOCKED',
          lockedByAgentId: existing.lease.agentId,
          ...(existing.lease.agentName
            ? { lockedByAgentName: existing.lease.agentName }
            : {}),
          error: '当前标签页已有进行中的浏览器操作，禁止同一标签并发执行',
        };
      }
      this.clearTimer(existing);
    }

    const agentName = normalizedAgentName ?? existing?.lease.agentName;
    const lease: TabControlLease = {
      tabKey,
      scopeId,
      agentId: normalizedAgentId,
      ...(agentName ? { agentName } : {}),
      busy: false,
      acquiredAt: now,
      expiresAt: now + this.idleTtlMs,
    };

    const entry: InternalLeaseEntry = { lease, idleTimer: null };
    this.leasesByTabKey.set(tabKey, entry);
    this.scheduleIdleExpiry(tabKey, entry);
    return { ok: true, lease: { ...lease } };
  }

  finish(tabKey: string, agentId?: string): void {
    const normalizedKey = tabKey.trim();
    const entry = this.leasesByTabKey.get(normalizedKey);
    if (!entry) {
      return;
    }
    const normalizedAgentId = normalizeAgentId(agentId);
    if (entry.lease.agentId !== normalizedAgentId) {
      return;
    }

    const now = this.nowFn();
    this.clearTimer(entry);

    if (this.idleTtlMs <= 0) {
      this.leasesByTabKey.delete(normalizedKey);
      this.onLeaseReleased?.(normalizedKey, { ...entry.lease, busy: false });
      return;
    }

    entry.lease = {
      ...entry.lease,
      busy: false,
      expiresAt: now + this.idleTtlMs,
    };
    this.scheduleIdleExpiry(normalizedKey, entry);
  }

  release(tabKey: string, agentId?: string): boolean {
    const normalizedKey = tabKey.trim();
    const entry = this.leasesByTabKey.get(normalizedKey);
    if (!entry) {
      return false;
    }
    const requestedAgentId =
      typeof agentId === 'string' && agentId.trim().length > 0
        ? normalizeAgentId(agentId)
        : undefined;
    if (requestedAgentId && entry.lease.agentId !== requestedAgentId) {
      return false;
    }
    this.clearTimer(entry);
    this.leasesByTabKey.delete(normalizedKey);
    this.onLeaseReleased?.(normalizedKey, { ...entry.lease });
    return true;
  }

  forceRelease(tabKey: string): boolean {
    const normalizedKey = tabKey.trim();
    const entry = this.leasesByTabKey.get(normalizedKey);
    if (!entry) {
      return false;
    }
    this.clearTimer(entry);
    this.leasesByTabKey.delete(normalizedKey);
    this.onLeaseReleased?.(normalizedKey, { ...entry.lease });
    return true;
  }

  forceReleaseScope(scopeId: string): void {
    const trimmedScope = scopeId.trim();
    if (!trimmedScope) {
      return;
    }
    const prefix = `${trimmedScope}:`;
    for (const [tabKey, entry] of [...this.leasesByTabKey.entries()]) {
      if (
        entry.lease.scopeId === trimmedScope ||
        tabKey.startsWith(prefix)
      ) {
        this.forceRelease(tabKey);
      }
    }
  }

  getLease(tabKey: string): TabControlLease | null {
    this.pruneExpired(this.nowFn());
    const entry = this.leasesByTabKey.get(tabKey.trim());
    return entry ? { ...entry.lease } : null;
  }

  dispose(): void {
    for (const entry of this.leasesByTabKey.values()) {
      this.clearTimer(entry);
    }
    this.leasesByTabKey.clear();
  }

  private scheduleIdleExpiry(
    tabKey: string,
    entry: InternalLeaseEntry
  ): void {
    this.clearTimer(entry);
    if (this.idleTtlMs <= 0) {
      this.leasesByTabKey.delete(tabKey);
      this.onLeaseReleased?.(tabKey, { ...entry.lease });
      return;
    }
    const timer = setTimeout(() => {
      const current = this.leasesByTabKey.get(tabKey);
      if (current !== entry || current.lease.busy) {
        return;
      }
      current.idleTimer = null;
      this.leasesByTabKey.delete(tabKey);
      this.onLeaseReleased?.(tabKey, { ...current.lease });
    }, this.idleTtlMs);
    timer.unref?.();
    entry.idleTimer = timer;
  }

  private pruneExpired(now: number): void {
    for (const [tabKey, entry] of [...this.leasesByTabKey.entries()]) {
      if (!entry.lease.busy && now >= entry.lease.expiresAt) {
        this.clearTimer(entry);
        this.leasesByTabKey.delete(tabKey);
        this.onLeaseReleased?.(tabKey, { ...entry.lease });
      }
    }
  }

  private clearTimer(entry: InternalLeaseEntry): void {
    if (entry.idleTimer !== null) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
  }
}
