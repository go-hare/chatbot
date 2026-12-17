import { afterEach, describe, expect, it, vi } from 'vitest';
import { useAgentStore } from '@chatbot/agent-data-access';
import { useMessageStore } from '@chatbot/chat-data-access';
import { useContactsStore } from '@chatbot/contacts-data-access';
import { useGroupStore } from '@chatbot/group-data-access';
import { useIssueStore } from '@chatbot/issue-data-access';
import { useKnowledgeStore } from '@chatbot/knowledge-data-access';
import { useSettingsStore } from '@chatbot/settings-data-access';
import {
  HttpChatTransport,
  MockChatTransport,
  PERSONAL_WORKSPACE_ID,
  TEAMMATE_YUN,
  getChatTransport,
} from '@chatbot/shared-data-access-api';
import type { ChatMessage, RealtimeEvent } from '@chatbot/shared-util-domain';
import {
  bootstrapAppTransport,
  bootstrapWorkspace,
  completeAuthentication,
  logoutCurrentUser,
  resetWorkspaceStores,
  switchWorkspace,
  syncActiveGroupReadIfVisible,
} from './bootstrap-workspace';
import { setChatTimelineVisible } from './notification-dispatcher';

describe('bootstrapWorkspace cross-domain event bus integration', () => {
  afterEach(() => {
    resetWorkspaceStores();
  });

  it('syncs agent profile updates across agent, group, and chat stores via domainEventBus', async () => {
    await bootstrapWorkspace(new MockChatTransport());

    useAgentStore.getState().updateAgentProfile('agent-claude', {
      name: 'Claude 首席架构师',
      avatar: 'data:image/png;base64,TEST',
      intro: '新的架构简介',
      acceptFriendRequests: false,
    });

    const updatedAgent = useAgentStore
      .getState()
      .availableAgents.find((agent) => agent.id === 'agent-claude');
    expect(updatedAgent?.name).toBe('Claude 首席架构师');

    const archGroup = useGroupStore
      .getState()
      .groups.find((group) => group.id === 'grp-arch');
    expect(
      archGroup?.members.find((member) => member.id === 'agent-claude')?.name
    ).toBe('Claude 首席架构师');

    const claudeMsg = useMessageStore
      .getState()
      .messagesByGroup['grp-arch']?.find(
        (message) => message.sender.id === 'agent-claude'
      );
    expect(claudeMsg?.sender.name).toBe('Claude 首席架构师');
    expect(claudeMsg?.sender.intro).toBe('新的架构简介');
  });

  it('propagates system notices from group settings, knowledge uploads, and member joins into chat messages', async () => {
    await bootstrapWorkspace(new MockChatTransport());

    const currentUser = useSettingsStore.getState().currentUser;
    const availableAgents = useAgentStore.getState().availableAgents;

    useGroupStore.getState().updateGroupSettings(
      'grp-arch',
      { collab: { mode: 'lead', leadAgentId: 'agent-claude' } },
      { actor: currentUser, availableAgents }
    );
    expect(
      useMessageStore.getState().messagesByGroup['grp-arch']?.at(-1)?.text
    ).toBe('林深 把这个群的协作方式设为：管家派活，Claude 架构师');

    const fileA = new File(['hello'], 'arch-spec.md', {
      type: 'text/markdown',
    });
    await useKnowledgeStore
      .getState()
      .uploadKnowledgeFiles('grp-arch', [fileA], currentUser);
    expect(
      useMessageStore.getState().messagesByGroup['grp-arch']?.at(-1)?.text
    ).toBe('林深 上传了资料 arch-spec.md');

    const kimi = availableAgents.find((a) => a.id === 'agent-kimi');
    expect(kimi).toBeTruthy();
    if (kimi) {
      await useGroupStore.getState().addMemberToGroup('grp-arch', kimi);
      expect(
        useMessageStore.getState().messagesByGroup['grp-arch']?.at(-1)?.text
      ).toBe('Kimi 助手 加入了群聊');
    }
  });

  it('joins a group via contacts invitation and activates it in group & message stores', async () => {
    await bootstrapWorkspace(new MockChatTransport());

    const groupCountBefore = useGroupStore.getState().groups.length;
    const [firstInvitation] = useContactsStore.getState().groupInvitations;
    expect(firstInvitation).toBeTruthy();

    await useContactsStore
      .getState()
      .respondGroupInvitation(firstInvitation.id, 'accept');

    expect(useContactsStore.getState().groupInvitations).toHaveLength(0);
    expect(useGroupStore.getState().groups).toHaveLength(groupCountBefore + 1);
    const activeId = useGroupStore.getState().activeGroupId;
    const joinedGroup = useGroupStore
      .getState()
      .groups.find((g) => g.id === activeId);
    expect(joinedGroup?.name).toBe(firstInvitation.groupName);
    expect(
      activeId ? useMessageStore.getState().messagesByGroup[activeId]?.length : 0
    ).toBeGreaterThanOrEqual(1);
  });

  it('switchWorkspace switches Kanban and Organization context without wiping global inbox groups, agents, or contacts', async () => {
    await bootstrapWorkspace(new MockChatTransport());

    const groupsBefore = useGroupStore.getState().groups;
    const activeGroupBefore = useGroupStore.getState().activeGroupId;
    const agentsBefore = useAgentStore.getState().availableAgents;
    const friendReqsBefore = useContactsStore.getState().friendRequests;

    expect(groupsBefore.length).toBeGreaterThan(0);
    expect(agentsBefore.length).toBeGreaterThan(0);
    expect(useIssueStore.getState().issues.length).toBeGreaterThan(0);

    await switchWorkspace(PERSONAL_WORKSPACE_ID);

    expect(useSettingsStore.getState().activeWorkspaceId).toBe(
      PERSONAL_WORKSPACE_ID
    );
    expect(useSettingsStore.getState().workspaceMembers).toHaveLength(1);
    expect(useIssueStore.getState().activeWorkspaceId).toBe(
      PERSONAL_WORKSPACE_ID
    );
    expect(useIssueStore.getState().issues).toHaveLength(0);

    // Global inbox, agents, and contacts remain intact
    expect(useGroupStore.getState().groups).toBe(groupsBefore);
    expect(useGroupStore.getState().activeGroupId).toBe(activeGroupBefore);
    expect(useAgentStore.getState().availableAgents).toBe(agentsBefore);
    expect(useContactsStore.getState().friendRequests).toBe(friendReqsBefore);
  });

  it('logoutCurrentUser resets domain stores while preserving transport, and completeAuthentication re-hydrates workspace', async () => {
    const transport = new MockChatTransport();
    await bootstrapWorkspace(transport);

    expect(useSettingsStore.getState().authStatus).toBe('authenticated');
    expect(useSettingsStore.getState().authAccount?.email).toBe(
      'lin@chatbot.local'
    );
    expect(useGroupStore.getState().groups.length).toBeGreaterThan(0);

    await logoutCurrentUser();

    expect(getChatTransport()).toBe(transport);
    expect(useSettingsStore.getState().authStatus).toBe('unauthenticated');
    expect(useSettingsStore.getState().authAccount).toBeNull();
    expect(useSettingsStore.getState().initialized).toBe(false);
    expect(useGroupStore.getState().groups).toEqual([]);
    expect(useAgentStore.getState().availableAgents).toEqual([]);
    expect(useIssueStore.getState().issues).toEqual([]);
    expect(await transport.getAuthSession()).toBeNull();

    const payload = await transport.login('zhou@chatbot.local', 'password123');
    await completeAuthentication(payload);

    expect(useSettingsStore.getState().authStatus).toBe('authenticated');
    expect(useSettingsStore.getState().authAccount?.email).toBe(
      'zhou@chatbot.local'
    );
    expect(useSettingsStore.getState().currentUser?.name).toBe('周云');
    expect(useGroupStore.getState().groups.length).toBeGreaterThan(0);
  });

  it('completeAuthentication waits for hydration before setting authenticated and rolls back to unauthenticated on failure', async () => {
    const transport = new MockChatTransport();
    await bootstrapWorkspace(transport);
    await logoutCurrentUser();

    const payload = await transport.login('zhou@chatbot.local', 'password123');
    let statusDuringHydration: string | null = null;
    const listWorkspacesSpy = vi
      .spyOn(transport, 'listWorkspaces')
      .mockImplementationOnce(async () => {
        statusDuringHydration = useSettingsStore.getState().authStatus;
        throw new Error('初始化工作空间失败');
      });

    await expect(completeAuthentication(payload)).rejects.toThrow(
      '初始化工作空间失败'
    );
    expect(statusDuringHydration).toBe('unauthenticated');
    expect(useSettingsStore.getState().authStatus).toBe('unauthenticated');
    expect(useSettingsStore.getState().authAccount).toBeNull();
    expect(useSettingsStore.getState().isLoading).toBe(false);

    listWorkspacesSpy.mockRestore();
  });

  it('hydrates friendsByMemberId and outgoingFriendRequests and refreshes contacts on contacts.updated events', async () => {
    const transport = new MockChatTransport();
    await bootstrapWorkspace(transport);

    expect(useContactsStore.getState().friendsByMemberId['human-self']).toHaveLength(2);
    expect(useContactsStore.getState().friendsByMemberId['agent-claude']).toHaveLength(2);
    expect(useContactsStore.getState().outgoingFriendRequests).toEqual([]);

    const refreshSpy = vi.spyOn(useContactsStore.getState(), 'refreshContacts');

    // Sending via transport emits contacts.updated -> bootstrap listener calls refreshContacts
    const sent = await transport.sendFriendRequest({
      fromId: 'human-self',
      toId: 'human-suhang',
      note: 'SSE 同步测试',
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(refreshSpy).toHaveBeenCalledWith('human-self');
    expect(
      useContactsStore
        .getState()
        .outgoingFriendRequests.some((req) => req.id === sent.request.id)
    ).toBe(true);

    refreshSpy.mockRestore();
  });

  it('auto-marks active group read when focused and a peer message arrives, guards duplicates/seq<=0, and skips when backgrounded', async () => {
    const transport = new MockChatTransport();
    const listeners = new Set<(event: RealtimeEvent) => void>();
    const originalSubscribe = transport.subscribe.bind(transport);
    vi.spyOn(transport, 'subscribe').mockImplementation((listener) => {
      listeners.add(listener);
      const unsub = originalSubscribe(listener);
      return () => {
        listeners.delete(listener);
        unsub();
      };
    });
    const emitIncoming = (event: RealtimeEvent) => {
      for (const listener of listeners) {
        listener(event);
      }
    };

    await bootstrapWorkspace(transport);

    const activeGroupId = useGroupStore.getState().activeGroupId;
    const currentUser = useSettingsStore.getState().currentUser;
    expect(activeGroupId).toBeTruthy();
    expect(currentUser).toBeTruthy();
    if (!activeGroupId || !currentUser) {
      return;
    }

    const activeGroupBefore = useGroupStore
      .getState()
      .groups.find((group) => group.id === activeGroupId);
    expect(activeGroupBefore).toBeDefined();
    if (!activeGroupBefore) {
      return;
    }
    const nextSeq = activeGroupBefore.lastSeq + 1;

    const markGroupReadSpy = vi
      .spyOn(transport, 'markGroupRead')
      .mockResolvedValue(undefined);
    const hasFocusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(true);

    const peerMessage: ChatMessage = {
      id: 'msg-peer-focused-1',
      groupId: activeGroupId,
      seq: nextSeq,
      opKey: 'op-peer-focused-1',
      sender: TEAMMATE_YUN,
      text: '在看这个群吗？',
      attachments: [],
      readByIds: [TEAMMATE_YUN.id],
      createdAt: '2026-12-11T06:10:00.000Z',
      status: 'sent',
    };

    // 1. Focused window + active group peer message -> marks read once and updates local stores
    emitIncoming({ type: 'message.created', message: peerMessage });
    expect(markGroupReadSpy).toHaveBeenCalledTimes(1);
    expect(markGroupReadSpy).toHaveBeenCalledWith(activeGroupId, nextSeq);

    const storedFocusedMsg = useMessageStore
      .getState()
      .messagesByGroup[activeGroupId]?.find(
        (msg) => msg.id === peerMessage.id
      );
    expect(storedFocusedMsg?.readByIds).toContain(currentUser.id);
    const updatedActiveGroup = useGroupStore
      .getState()
      .groups.find((group) => group.id === activeGroupId);
    expect(updatedActiveGroup?.readSeq).toBe(nextSeq);
    expect(updatedActiveGroup?.unreadCount).toBe(0);

    // 2. Duplicate seq and non-positive seq do not trigger redundant markGroupRead calls
    emitIncoming({ type: 'message.created', message: peerMessage });
    emitIncoming({
      type: 'message.created',
      message: {
        ...peerMessage,
        id: 'msg-peer-zero-seq',
        opKey: 'op-peer-zero-seq',
        seq: 0,
      },
    });
    expect(markGroupReadSpy).toHaveBeenCalledTimes(1);

    // 3. System message or inactive group message does not auto-mark read
    const inactiveGroup = useGroupStore
      .getState()
      .groups.find((group) => group.id !== activeGroupId);
    expect(inactiveGroup).toBeDefined();
    if (!inactiveGroup) {
      return;
    }
    emitIncoming({
      type: 'message.created',
      message: {
        ...peerMessage,
        id: 'msg-system-active',
        opKey: 'op-system-active',
        kind: 'system',
        seq: nextSeq + 1,
      },
    });
    emitIncoming({
      type: 'message.created',
      message: {
        ...peerMessage,
        id: 'msg-peer-inactive',
        opKey: 'op-peer-inactive',
        groupId: inactiveGroup.id,
        seq: inactiveGroup.lastSeq + 1,
      },
    });
    expect(markGroupReadSpy).toHaveBeenCalledTimes(1);

    // 4. Backgrounded window -> does NOT auto-mark read active group; unreadCount increments
    hasFocusSpy.mockReturnValue(false);
    const bgSeq = nextSeq + 2;
    const bgMessage: ChatMessage = {
      id: 'msg-peer-bg-1',
      groupId: activeGroupId,
      seq: bgSeq,
      opKey: 'op-peer-bg-1',
      sender: TEAMMATE_YUN,
      text: '窗口切走后发的消息',
      attachments: [],
      readByIds: [TEAMMATE_YUN.id],
      createdAt: '2026-12-11T06:12:00.000Z',
      status: 'sent',
    };
    emitIncoming({ type: 'message.created', message: bgMessage });

    expect(markGroupReadSpy).toHaveBeenCalledTimes(1);
    const storedBgMsg = useMessageStore
      .getState()
      .messagesByGroup[activeGroupId]?.find((msg) => msg.id === bgMessage.id);
    expect(storedBgMsg?.readByIds).toEqual([TEAMMATE_YUN.id]);
    const groupAfterBg = useGroupStore
      .getState()
      .groups.find((group) => group.id === activeGroupId);
    expect(groupAfterBg?.unreadCount).toBeGreaterThan(0);

    hasFocusSpy.mockRestore();
    markGroupReadSpy.mockRestore();
  });

  it('normalizes spoofed peer isSelf, skips unrelated contacts.updated, gates auto-read on chat visibility & refocus, syncs initial markGroupRead before badge, and disposes before logout awaits', async () => {
    const transport = new MockChatTransport();
    const listeners = new Set<(event: RealtimeEvent) => void>();
    const originalSubscribe = transport.subscribe.bind(transport);
    vi.spyOn(transport, 'subscribe').mockImplementation((listener) => {
      listeners.add(listener);
      const unsub = originalSubscribe(listener);
      return () => {
        listeners.delete(listener);
        unsub();
      };
    });
    const emitIncoming = (event: RealtimeEvent) => {
      for (const listener of listeners) {
        listener(event);
      }
    };

    // Give first group unread messages to verify initial markGroupRead sync before badge calculation
    const originalListGroups = transport.listGroups.bind(transport);
    vi.spyOn(transport, 'listGroups').mockImplementationOnce(async (scope) => {
      const list = await originalListGroups(scope);
      return list.map((g, idx) =>
        idx === 0
          ? {
              ...g,
              lastSeq: Math.max(g.lastSeq, 5),
              readSeq: 2,
              unreadCount: Math.max(g.lastSeq, 5) - 2,
            }
          : g
      );
    });

    await bootstrapWorkspace(transport);

    const activeGroupId = useGroupStore.getState().activeGroupId;
    const hydratedFirst = useGroupStore
      .getState()
      .groups.find((g) => g.id === activeGroupId);
    expect(activeGroupId).toBeTruthy();
    expect(hydratedFirst).toBeDefined();
    if (!activeGroupId || !hydratedFirst) {
      return;
    }
    expect(hydratedFirst.unreadCount).toBe(0);
    expect(hydratedFirst.readSeq).toBe(hydratedFirst.lastSeq);

    const hasFocusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const markGroupReadSpy = vi
      .spyOn(transport, 'markGroupRead')
      .mockResolvedValue(undefined);

    // 1. contacts.updated for unrelated affectedUserIds skips refreshContacts
    const refreshSpy = vi.spyOn(useContactsStore.getState(), 'refreshContacts');
    emitIncoming({
      type: 'contacts.updated',
      reason: 'friend_request_created',
      affectedUserIds: ['other-user-999'],
    });
    expect(refreshSpy).not.toHaveBeenCalled();
    refreshSpy.mockRestore();

    // 2. Hidden chat timeline (e.g. viewing Knowledge/Issues) does NOT auto-mark active group read,
    //    AND incoming peer with spoofed isSelf: true is normalized to isSelf: false
    setChatTimelineVisible(false);
    const hiddenSeq = hydratedFirst.lastSeq + 1;
    emitIncoming({
      type: 'message.created',
      message: {
        id: 'msg-spoofed-hidden',
        groupId: activeGroupId,
        seq: hiddenSeq,
        opKey: 'op-spoofed-hidden',
        sender: { ...TEAMMATE_YUN, isSelf: true },
        text: '切去知识库时发来的消息',
        attachments: [],
        readByIds: [TEAMMATE_YUN.id],
        createdAt: '2026-12-11T08:00:00.000Z',
        status: 'sent',
      },
    });
    const storedSpoofed = useMessageStore
      .getState()
      .messagesByGroup[activeGroupId]?.find(
        (m) => m.id === 'msg-spoofed-hidden'
      );
    expect(storedSpoofed?.sender.id).toBe(TEAMMATE_YUN.id);
    expect(
      storedSpoofed?.sender.kind === 'human'
        ? storedSpoofed.sender.isSelf
        : undefined
    ).toBe(false);
    expect(markGroupReadSpy).not.toHaveBeenCalled();
    expect(
      useGroupStore
        .getState()
        .groups.find((g) => g.id === activeGroupId)?.unreadCount
    ).toBeGreaterThan(0);

    // 3. Returning to visible chat timeline auto-marks the active group read
    setChatTimelineVisible(true);
    syncActiveGroupReadIfVisible();
    expect(markGroupReadSpy).toHaveBeenCalledTimes(1);
    expect(markGroupReadSpy).toHaveBeenCalledWith(activeGroupId, hiddenSeq);
    expect(
      useGroupStore
        .getState()
        .groups.find((g) => g.id === activeGroupId)?.unreadCount
    ).toBe(0);

    // 4. Message received while window is backgrounded gets auto-marked read on window focus
    hasFocusSpy.mockReturnValue(false);
    const bgSeq = hiddenSeq + 1;
    emitIncoming({
      type: 'message.created',
      message: {
        id: 'msg-bg-refocus',
        groupId: activeGroupId,
        seq: bgSeq,
        opKey: 'op-bg-refocus',
        sender: TEAMMATE_YUN,
        text: '切回窗口时应自动已读',
        attachments: [],
        readByIds: [TEAMMATE_YUN.id],
        createdAt: '2026-12-11T08:01:00.000Z',
        status: 'sent',
      },
    });
    expect(markGroupReadSpy).toHaveBeenCalledTimes(1);

    hasFocusSpy.mockReturnValue(true);
    window.dispatchEvent(new Event('focus'));
    expect(markGroupReadSpy).toHaveBeenCalledTimes(2);
    expect(markGroupReadSpy).toHaveBeenLastCalledWith(activeGroupId, bgSeq);

    // 5. logoutCurrentUser disposes SSE subscription BEFORE awaiting transport.logout()
    let resolveLogout!: () => void;
    vi.spyOn(transport, 'logout').mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveLogout = resolve;
        })
    );
    const logoutPromise = logoutCurrentUser();
    expect(listeners.size).toBe(0);
    resolveLogout();
    await logoutPromise;

    hasFocusSpy.mockRestore();
    markGroupReadSpy.mockRestore();
  });

  it('reloads active group messages and refreshes global inbox when stream.reconnected arrives after a gateway drop', async () => {
    const transport = new MockChatTransport();
    const listeners = new Set<(event: RealtimeEvent) => void>();
    const originalSubscribe = transport.subscribe.bind(transport);
    vi.spyOn(transport, 'subscribe').mockImplementation((listener) => {
      listeners.add(listener);
      const unsub = originalSubscribe(listener);
      return () => {
        listeners.delete(listener);
        unsub();
      };
    });
    const emitIncoming = (event: RealtimeEvent) => {
      for (const listener of listeners) {
        listener(event);
      }
    };

    await bootstrapWorkspace(transport);

    const activeGroupId = useGroupStore.getState().activeGroupId;
    expect(activeGroupId).toBeTruthy();
    if (!activeGroupId) {
      return;
    }

    const existingMessages =
      useMessageStore.getState().messagesByGroup[activeGroupId] ?? [];
    const lastSeq = existingMessages.at(-1)?.seq ?? 0;

    // Simulate a message persisted on the server while SSE was dead/disconnected
    const missedMessage: ChatMessage = {
      id: 'msg-missed-during-restart',
      groupId: activeGroupId,
      seq: lastSeq + 1,
      opKey: 'op-missed-during-restart',
      sender: TEAMMATE_YUN,
      text: '网关重启期间持久化的消息',
      attachments: [],
      readByIds: [TEAMMATE_YUN.id],
      createdAt: '2026-12-12T06:00:00.000Z',
      status: 'sent',
    };

    const listMessagesSpy = vi
      .spyOn(transport, 'listMessages')
      .mockResolvedValue([...existingMessages, missedMessage]);
    const listGroupsSpy = vi.spyOn(transport, 'listGroups');

    // Emit stream.reconnected twice in rapid succession -> guarded against backend storms
    emitIncoming({ type: 'stream.reconnected' });
    emitIncoming({ type: 'stream.reconnected' });

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(listMessagesSpy).toHaveBeenCalledTimes(1);
    expect(listMessagesSpy).toHaveBeenCalledWith(activeGroupId);
    expect(listGroupsSpy).toHaveBeenCalledTimes(1);

    const syncedMessages =
      useMessageStore.getState().messagesByGroup[activeGroupId] ?? [];
    expect(
      syncedMessages.some((msg) => msg.id === 'msg-missed-during-restart')
    ).toBe(true);
    expect(
      syncedMessages.find((msg) => msg.id === 'msg-missed-during-restart')?.text
    ).toBe('网关重启期间持久化的消息');

    listMessagesSpy.mockRestore();
    listGroupsSpy.mockRestore();
  });

  it('does NOT fall back to MockChatTransport in real mode when /api/health fails, and connects cleanly on retry', async () => {
    vi.stubEnv('MODE', 'production');
    vi.stubEnv('VITE_API_MODE', 'http');

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new Error('ECONNREFUSED'));

    try {
      await bootstrapAppTransport();

      const settingsAfterFail = useSettingsStore.getState();
      expect(settingsAfterFail.initialized).toBe(false);
      expect(settingsAfterFail.isLoading).toBe(false);
      expect(settingsAfterFail.authStatus).toBe('checking');
      expect(settingsAfterFail.bootstrapError).toBeTruthy();
      expect(useGroupStore.getState().groups).toEqual([]);
      expect(useAgentStore.getState().availableAgents).toEqual([]);

      // Retry when backend recovers -> transitions to HttpChatTransport and clears bootstrapError
      fetchSpy
        .mockResolvedValueOnce(new Response('ok', { status: 200 }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ code: 'UNAUTHORIZED' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          })
        );

      await bootstrapAppTransport();

      const settingsAfterRetry = useSettingsStore.getState();
      expect(getChatTransport()).toBeInstanceOf(HttpChatTransport);
      expect(settingsAfterRetry.bootstrapError).toBeNull();
      expect(settingsAfterRetry.isLoading).toBe(false);
      expect(settingsAfterRetry.authStatus).toBe('unauthenticated');
    } finally {
      fetchSpy.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('handles group.dissolved SSE by removing group, clearing messages & knowledge, and switching to the next visible group', async () => {
    const transport = new MockChatTransport();
    const listeners = new Set<(event: RealtimeEvent) => void>();
    const originalSubscribe = transport.subscribe.bind(transport);
    vi.spyOn(transport, 'subscribe').mockImplementation((listener) => {
      listeners.add(listener);
      const unsub = originalSubscribe(listener);
      return () => {
        listeners.delete(listener);
        unsub();
      };
    });
    const emitIncoming = (event: RealtimeEvent) => {
      for (const listener of listeners) {
        listener(event);
      }
    };

    await bootstrapWorkspace(transport);

    const groupsBefore = useGroupStore.getState().groups;
    expect(groupsBefore.length).toBeGreaterThanOrEqual(2);
    const activeGroupId = useGroupStore.getState().activeGroupId;
    expect(activeGroupId).toBeTruthy();
    if (!activeGroupId) {
      return;
    }

    expect(useMessageStore.getState().messagesByGroup[activeGroupId]).toBeDefined();
    expect(
      useKnowledgeStore.getState().knowledgeFilesByGroup[activeGroupId]
    ).toBeDefined();

    const expectedNextId =
      groupsBefore.find((group) => group.id !== activeGroupId)?.id ?? null;

    emitIncoming({
      type: 'group.dissolved',
      workspaceId: transport.getWorkspaceId(),
      groupId: activeGroupId,
    });

    expect(
      useGroupStore.getState().groups.some((group) => group.id === activeGroupId)
    ).toBe(false);
    expect(useGroupStore.getState().activeGroupId).toBe(expectedNextId);
    expect(useMessageStore.getState().messagesByGroup[activeGroupId]).toBeUndefined();
    expect(
      useKnowledgeStore.getState().knowledgeFilesByGroup[activeGroupId]
    ).toBeUndefined();

    // Unloaded group message.recalled for lastSeq updates sidebar preview fallback
    const remainingGroup = useGroupStore.getState().groups.at(-1);
    if (remainingGroup) {
      delete (
        useMessageStore.getState().messagesByGroup as Record<string, unknown>
      )[remainingGroup.id];
      emitIncoming({
        type: 'message.recalled',
        groupId: remainingGroup.id,
        seq: remainingGroup.lastSeq,
      });
      expect(
        useGroupStore
          .getState()
          .groups.find((group) => group.id === remainingGroup.id)
          ?.lastMessagePreview
      ).toBe('消息已撤回');
    }
  });

  it('live-updates workspaceMembers and unmounted agents on workspace.member.joined and workspace.member.removed SSE events', async () => {
    const transport = new MockChatTransport();
    const listeners = new Set<(event: RealtimeEvent) => void>();
    const originalSubscribe = transport.subscribe.bind(transport);
    vi.spyOn(transport, 'subscribe').mockImplementation((listener) => {
      listeners.add(listener);
      const unsub = originalSubscribe(listener);
      return () => {
        listeners.delete(listener);
        unsub();
      };
    });
    const emitIncoming = (event: RealtimeEvent) => {
      for (const listener of listeners) {
        listener(event);
      }
    };

    await bootstrapWorkspace(transport);

    const activeWsId = useSettingsStore.getState().activeWorkspaceId;
    const beforeCount = useSettingsStore.getState().workspaceMembers.length;

    emitIncoming({
      type: 'workspace.member.joined',
      workspaceId: activeWsId,
      member: {
        id: 'wm-new-human',
        workspaceId: activeWsId,
        userId: 'user-mofang-niuma',
        name: '魔方牛马',
        role: 'member',
        createdAt: '2026-12-14T09:00:49.000Z',
      },
    });

    expect(useSettingsStore.getState().workspaceMembers).toHaveLength(
      beforeCount + 1
    );
    expect(
      useSettingsStore
        .getState()
        .workspaceMembers.some(
          (m) => m.userId === 'user-mofang-niuma' && m.name === '魔方牛马'
        )
    ).toBe(true);

    // Mount an agent in active workspace so we can verify removal unmounts it too
    const firstAgent = useAgentStore.getState().availableAgents[0];
    if (firstAgent) {
      useAgentStore.setState((state) => ({
        availableAgents: state.availableAgents.map((a) =>
          a.id === firstAgent.id
            ? { ...a, mountedWorkspaceIds: [activeWsId, 'ws-other'] }
            : a
        ),
      }));
    }

    emitIncoming({
      type: 'workspace.member.removed',
      workspaceId: activeWsId,
      removedUserId: 'user-mofang-niuma',
      ...(firstAgent ? { unmountedAgentIds: [firstAgent.id] } : {}),
    });

    expect(useSettingsStore.getState().workspaceMembers).toHaveLength(
      beforeCount
    );
    if (firstAgent) {
      expect(
        useAgentStore
          .getState()
          .availableAgents.find((a) => a.id === firstAgent.id)
          ?.mountedWorkspaceIds
      ).toEqual(['ws-other']);
    }
  });

  it('does not auto-read streaming placeholder in direct chat so completing after switching away shows an unread badge', async () => {
    const transport = new MockChatTransport();
    const listeners = new Set<(event: RealtimeEvent) => void>();
    vi.spyOn(transport, 'subscribe').mockImplementation((listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    });
    const emitIncoming = (event: RealtimeEvent) => {
      for (const listener of listeners) {
        listener(event);
      }
    };

    await bootstrapWorkspace(transport);
    setChatTimelineVisible(true);
    const hasFocusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(true);

    const groups = useGroupStore.getState().groups;
    const directGroup =
      groups.find((g) => g.isDirect) ?? groups[0];
    const otherGroup = groups.find((g) => g.id !== directGroup?.id);
    expect(directGroup).toBeDefined();
    expect(otherGroup).toBeDefined();
    if (!directGroup || !otherGroup) {
      return;
    }

    const agentSender = directGroup.members.find(
      (member) => member.kind === 'agent'
    );
    expect(agentSender).toBeDefined();
    if (!agentSender || agentSender.kind !== 'agent') {
      return;
    }

    await useGroupStore.getState().selectGroup(directGroup.id);
    const markGroupReadSpy = vi
      .spyOn(transport, 'markGroupRead')
      .mockResolvedValue(undefined);
    markGroupReadSpy.mockClear();

    const baseSeq =
      useGroupStore
        .getState()
        .groups.find((g) => g.id === directGroup.id)?.lastSeq ?? 0;

    // 1. Agent creates an empty streaming placeholder while user is still viewing the direct chat
    emitIncoming({
      type: 'message.created',
      message: {
        id: 'msg-direct-stream-1',
        groupId: directGroup.id,
        seq: baseSeq + 1,
        opKey: 'op-direct-stream-1',
        sender: agentSender,
        text: '',
        attachments: [],
        createdAt: '2026-12-17T01:20:00.000Z',
        status: 'streaming',
      },
    });

    // Must NOT prematurely mark the streaming shell read or flash unread while thinking
    expect(markGroupReadSpy).not.toHaveBeenCalled();
    expect(
      useGroupStore
        .getState()
        .groups.find((g) => g.id === directGroup.id)?.unreadCount
    ).toBe(0);

    // 2. User switches to another chat while the direct-chat agent is still running
    await useGroupStore.getState().selectGroup(otherGroup.id);
    markGroupReadSpy.mockClear();

    // 3. Agent finishes the direct-chat reply -> direct chat MUST show unreadCount = 1
    emitIncoming({
      type: 'message.completed',
      groupId: directGroup.id,
      messageId: 'msg-direct-stream-1',
      status: 'sent',
      message: {
        id: 'msg-direct-stream-1',
        groupId: directGroup.id,
        seq: baseSeq + 1,
        opKey: 'op-direct-stream-1',
        sender: agentSender,
        text: '已经排查并修复完成。',
        attachments: [],
        createdAt: '2026-12-17T01:22:00.000Z',
        status: 'sent',
      },
    });

    expect(
      useGroupStore
        .getState()
        .groups.find((g) => g.id === directGroup.id)?.unreadCount
    ).toBe(1);
    expect(markGroupReadSpy).not.toHaveBeenCalledWith(
      directGroup.id,
      baseSeq + 1
    );

    // 4. Selecting the direct chat clears unread and syncs readSeq to baseSeq + 1
    await useGroupStore.getState().selectGroup(directGroup.id);
    expect(markGroupReadSpy).toHaveBeenCalledWith(directGroup.id, baseSeq + 1);
    expect(
      useGroupStore
        .getState()
        .groups.find((g) => g.id === directGroup.id)?.unreadCount
    ).toBe(0);

    // 5. If user stays in the direct chat when a new reply completes, it auto-marks read
    markGroupReadSpy.mockClear();
    emitIncoming({
      type: 'message.created',
      message: {
        id: 'msg-direct-stream-2',
        groupId: directGroup.id,
        seq: baseSeq + 2,
        opKey: 'op-direct-stream-2',
        sender: agentSender,
        text: '',
        attachments: [],
        createdAt: '2026-12-17T01:23:00.000Z',
        status: 'streaming',
      },
    });
    expect(markGroupReadSpy).not.toHaveBeenCalled();

    emitIncoming({
      type: 'message.completed',
      groupId: directGroup.id,
      messageId: 'msg-direct-stream-2',
      status: 'sent',
      message: {
        id: 'msg-direct-stream-2',
        groupId: directGroup.id,
        seq: baseSeq + 2,
        opKey: 'op-direct-stream-2',
        sender: agentSender,
        text: '第二轮回复完成。',
        attachments: [],
        createdAt: '2026-12-17T01:24:00.000Z',
        status: 'sent',
      },
    });

    expect(markGroupReadSpy).toHaveBeenCalledWith(directGroup.id, baseSeq + 2);
    expect(
      useGroupStore
        .getState()
        .groups.find((g) => g.id === directGroup.id)?.unreadCount
    ).toBe(0);

    hasFocusSpy.mockRestore();
  });
});
