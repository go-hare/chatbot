import type {
  AgentProfilePatch,
  ChatMessage,
  WakeMode,
} from '@chatbot/shared-domain';
import {
  applyAgentProfilePatch,
  mapKnowledgeFileUploaders,
} from './store-helpers';
import type { AgentSlice, ChatStoreSlice } from './store-types';

export const createAgentSlice: ChatStoreSlice<AgentSlice> = (set, get) => ({
  availableAgents: [],

  async updateAgentWakeMode(agentId: string, mode: WakeMode) {
    const updatedAgent = await get().transport.updateAgentWakeMode(
      agentId,
      mode
    );

    set((state) => ({
      availableAgents: state.availableAgents.map((agent) =>
        agent.id === agentId ? updatedAgent : agent
      ),
      groups: state.groups.map((group) => ({
        ...group,
        members: group.members.map((member) =>
          member.kind === 'agent' && member.id === agentId
            ? updatedAgent
            : member
        ),
      })),
    }));
  },

  updateAgentPlatform(agentId: string, platform: string, badge: string) {
    const nextPlatform = platform.trim();
    const nextBadge = badge.trim();
    if (!nextPlatform || !nextBadge) {
      return;
    }

    set((state) => {
      const nextAvailableAgents = state.availableAgents.map((agent) =>
        agent.id === agentId
          ? { ...agent, platform: nextPlatform, badge: nextBadge }
          : agent
      );
      const nextGroups = state.groups.map((group) => ({
        ...group,
        members: group.members.map((member) =>
          member.kind === 'agent' && member.id === agentId
            ? { ...member, platform: nextPlatform, badge: nextBadge }
            : member
        ),
      }));
      const nextMessagesByGroup: Record<string, readonly ChatMessage[]> = {};
      for (const [groupId, messages] of Object.entries(state.messagesByGroup)) {
        nextMessagesByGroup[groupId] = messages.map((message) =>
          message.sender.kind === 'agent' && message.sender.id === agentId
            ? {
                ...message,
                sender: {
                  ...message.sender,
                  platform: nextPlatform,
                  badge: nextBadge,
                },
              }
            : message
        );
      }

      const nextKnowledgeFilesByGroup = mapKnowledgeFileUploaders(
        state.knowledgeFilesByGroup,
        (sender) =>
          sender.kind === 'agent' && sender.id === agentId
            ? { ...sender, platform: nextPlatform, badge: nextBadge }
            : sender
      );

      return {
        availableAgents: nextAvailableAgents,
        groups: nextGroups,
        messagesByGroup: nextMessagesByGroup,
        knowledgeFilesByGroup: nextKnowledgeFilesByGroup,
      };
    });
  },

  updateAgentProfile(agentId: string, patch: AgentProfilePatch) {
    set((state) => {
      const nextAvailableAgents = state.availableAgents.map((agent) =>
        agent.id === agentId ? applyAgentProfilePatch(agent, patch) : agent
      );

      const nextGroups = state.groups.map((group) => ({
        ...group,
        members: group.members.map((member) =>
          member.kind === 'agent' && member.id === agentId
            ? applyAgentProfilePatch(member, patch)
            : member
        ),
      }));

      const nextMessagesByGroup: Record<string, readonly ChatMessage[]> = {};
      for (const [groupId, messages] of Object.entries(state.messagesByGroup)) {
        nextMessagesByGroup[groupId] = messages.map((message) =>
          message.sender.kind === 'agent' && message.sender.id === agentId
            ? {
                ...message,
                sender: applyAgentProfilePatch(message.sender, patch),
              }
            : message
        );
      }

      const nextKnowledgeFilesByGroup = mapKnowledgeFileUploaders(
        state.knowledgeFilesByGroup,
        (sender) =>
          sender.kind === 'agent' && sender.id === agentId
            ? applyAgentProfilePatch(sender, patch)
            : sender
      );

      return {
        availableAgents: nextAvailableAgents,
        groups: nextGroups,
        messagesByGroup: nextMessagesByGroup,
        knowledgeFilesByGroup: nextKnowledgeFilesByGroup,
      };
    });
  },

  async createPairingCode(groupId: string) {
    return get().transport.createPairingCode(groupId);
  },
});
