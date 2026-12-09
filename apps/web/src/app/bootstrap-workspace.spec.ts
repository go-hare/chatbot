import { afterEach, describe, expect, it } from 'vitest';
import { useAgentStore } from '@chatbot/agent-data-access';
import { useMessageStore } from '@chatbot/chat-data-access';
import { useContactsStore } from '@chatbot/contacts-data-access';
import { useGroupStore } from '@chatbot/group-data-access';
import { useKnowledgeStore } from '@chatbot/knowledge-data-access';
import { useSettingsStore } from '@chatbot/settings-data-access';
import { MockChatTransport } from '@chatbot/shared-data-access-api';
import { bootstrapWorkspace, resetWorkspaceStores } from './bootstrap-workspace';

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
    useKnowledgeStore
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
});
