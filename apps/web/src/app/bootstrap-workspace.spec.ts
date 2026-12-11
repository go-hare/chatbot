import { afterEach, describe, expect, it, vi } from 'vitest';
import { useAgentStore } from '@chatbot/agent-data-access';
import { useMessageStore } from '@chatbot/chat-data-access';
import { useContactsStore } from '@chatbot/contacts-data-access';
import { useGroupStore } from '@chatbot/group-data-access';
import { useIssueStore } from '@chatbot/issue-data-access';
import { useKnowledgeStore } from '@chatbot/knowledge-data-access';
import { useSettingsStore } from '@chatbot/settings-data-access';
import {
  MockChatTransport,
  PERSONAL_WORKSPACE_ID,
  getChatTransport,
} from '@chatbot/shared-data-access-api';
import {
  bootstrapWorkspace,
  completeAuthentication,
  logoutCurrentUser,
  resetWorkspaceStores,
  switchWorkspace,
} from './bootstrap-workspace';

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
});
