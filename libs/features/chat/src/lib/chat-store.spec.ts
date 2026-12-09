import { afterEach, describe, expect, it } from 'vitest';
import {
  MockChatTransport,
  TEAMMATE_YUN,
  AGENT_CLAUDE,
  AGENT_CODEX,
} from '@chatbot/shared-api-client';
import { useChatStore } from './chat-store';

describe('useChatStore agent profile & direct chat actions', () => {
  afterEach(() => {
    useChatStore.getState().dispose();
  });

  it('updates agent profile across availableAgents, groups, and messagesByGroup', async () => {
    await useChatStore.getState().initialize(new MockChatTransport());

    useChatStore.getState().updateAgentProfile('agent-claude', {
      name: 'Claude 首席架构师',
      avatar: 'data:image/png;base64,TEST',
      intro: '新的架构简介',
      acceptFriendRequests: false,
    });

    const state = useChatStore.getState();
    const updatedAgent = state.availableAgents.find(
      (agent) => agent.id === 'agent-claude'
    );
    expect(updatedAgent?.name).toBe('Claude 首席架构师');
    expect(updatedAgent?.avatar).toBe('data:image/png;base64,TEST');
    expect(updatedAgent?.intro).toBe('新的架构简介');
    expect(updatedAgent?.acceptFriendRequests).toBe(false);

    const archGroup = state.groups.find((group) => group.id === 'grp-arch');
    const memberInGroup = archGroup?.members.find(
      (member) => member.id === 'agent-claude'
    );
    expect(memberInGroup?.name).toBe('Claude 首席架构师');

    const archMessages = state.messagesByGroup['grp-arch'] ?? [];
    const claudeMessage = archMessages.find(
      (message) => message.sender.id === 'agent-claude'
    );
    expect(claudeMessage?.sender.name).toBe('Claude 首席架构师');
    expect(claudeMessage?.sender.intro).toBe('新的架构简介');
  });

  it('activates an existing 1-on-1 chat or creates a new 1-on-1 chat for agents and humans', async () => {
    await useChatStore.getState().initialize(new MockChatTransport());

    // Claude already has a seeded 1-on-1 workbench group (grp-workbench)
    await useChatStore.getState().openDirectChatWith(AGENT_CLAUDE);
    expect(useChatStore.getState().activeGroupId).toBe('grp-workbench');

    // Codex has no 1-on-1 group yet -> creates one and selects it
    const groupCountBeforeCodex = useChatStore.getState().groups.length;
    await useChatStore.getState().openDirectChatWith(AGENT_CODEX);
    const afterCodex = useChatStore.getState();
    expect(afterCodex.groups.length).toBe(groupCountBeforeCodex + 1);
    const codexDirect = afterCodex.groups.find(
      (group) => group.id === afterCodex.activeGroupId
    );
    expect(codexDirect?.members.map((m) => m.id)).toEqual([
      'human-self',
      'agent-codex',
    ]);

    // Human peer (周云) has no 1-on-1 group yet -> creates one with 周云 and selects it
    const groupCountBeforeHuman = afterCodex.groups.length;
    await useChatStore.getState().openDirectChatWith(TEAMMATE_YUN);
    const afterHuman = useChatStore.getState();
    expect(afterHuman.groups.length).toBe(groupCountBeforeHuman + 1);
    const humanDirect = afterHuman.groups.find(
      (group) => group.id === afterHuman.activeGroupId
    );
    expect(humanDirect?.name).toBe('周云');
    expect(humanDirect?.members.map((m) => m.id)).toEqual([
      'human-self',
      'human-yun',
    ]);

    // Calling openDirectChatWith(TEAMMATE_YUN) again reuses the existing 1-on-1 group
    await useChatStore.getState().openDirectChatWith(TEAMMATE_YUN);
    expect(useChatStore.getState().groups.length).toBe(
      groupCountBeforeHuman + 1
    );
    expect(useChatStore.getState().activeGroupId).toBe(humanDirect?.id);
  });
});
