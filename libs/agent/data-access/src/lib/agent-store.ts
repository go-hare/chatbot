import { create } from 'zustand';
import {
  domainEventBus,
  getChatTransport,
} from '@chatbot/shared-data-access-api';
import type {
  AgentProfilePatch,
  AgentSender,
  PairingCode,
  WakeMode,
} from '@chatbot/shared-util-domain';

export function applyAgentProfilePatch(
  agent: AgentSender,
  patch: AgentProfilePatch
): AgentSender {
  const trimmedName =
    patch.name !== undefined ? patch.name.trim() : undefined;
  return {
    ...agent,
    name: trimmedName && trimmedName.length > 0 ? trimmedName : agent.name,
    avatar: 'avatar' in patch ? patch.avatar : agent.avatar,
    intro: patch.intro !== undefined ? patch.intro.trim() : agent.intro,
    acceptFriendRequests:
      patch.acceptFriendRequests !== undefined
        ? patch.acceptFriendRequests
        : agent.acceptFriendRequests,
  };
}

export interface AgentStoreState {
  readonly availableAgents: readonly AgentSender[];
  readonly hydrateAgents: (agents: readonly AgentSender[]) => void;
  readonly updateAgentWakeMode: (
    agentId: string,
    mode: WakeMode
  ) => Promise<void>;
  readonly updateAgentPlatform: (
    agentId: string,
    platform: string,
    badge: string
  ) => void;
  readonly updateAgentProfile: (
    agentId: string,
    patch: AgentProfilePatch
  ) => void;
  readonly createPairingCode: (groupId: string) => Promise<PairingCode>;
  readonly resetAgentStore: () => void;
}

export const useAgentStore = create<AgentStoreState>()((set, get) => ({
  availableAgents: [],

  hydrateAgents(agents: readonly AgentSender[]) {
    set({ availableAgents: agents });
  },

  async updateAgentWakeMode(agentId: string, mode: WakeMode) {
    const updatedFromTransport = await getChatTransport().updateAgentWakeMode(
      agentId,
      mode
    );

    const existing = get().availableAgents.find((a) => a.id === agentId);
    const mergedAgent: AgentSender = existing
      ? {
          ...existing,
          wakeMode: updatedFromTransport.wakeMode,
          wakeState: updatedFromTransport.wakeState,
        }
      : updatedFromTransport;

    set((state) => ({
      availableAgents: state.availableAgents.some((a) => a.id === agentId)
        ? state.availableAgents.map((agent) =>
            agent.id === agentId ? mergedAgent : agent
          )
        : [...state.availableAgents, mergedAgent],
    }));

    domainEventBus.emit({ type: 'agent.updated', agent: mergedAgent });
  },

  updateAgentPlatform(agentId: string, platform: string, badge: string) {
    const nextPlatform = platform.trim();
    const nextBadge = badge.trim();
    if (!nextPlatform || !nextBadge) {
      return;
    }

    let updatedAgent: AgentSender | null = null;
    set((state) => ({
      availableAgents: state.availableAgents.map((agent) => {
        if (agent.id !== agentId) {
          return agent;
        }
        updatedAgent = {
          ...agent,
          platform: nextPlatform,
          badge: nextBadge,
        };
        return updatedAgent;
      }),
    }));

    if (updatedAgent) {
      domainEventBus.emit({ type: 'agent.updated', agent: updatedAgent });
    }
  },

  updateAgentProfile(agentId: string, patch: AgentProfilePatch) {
    let updatedAgent: AgentSender | null = null;
    set((state) => ({
      availableAgents: state.availableAgents.map((agent) => {
        if (agent.id !== agentId) {
          return agent;
        }
        updatedAgent = applyAgentProfilePatch(agent, patch);
        return updatedAgent;
      }),
    }));

    if (updatedAgent) {
      domainEventBus.emit({ type: 'agent.updated', agent: updatedAgent });
    }
  },

  async createPairingCode(groupId: string) {
    return getChatTransport().createPairingCode(groupId);
  },

  resetAgentStore() {
    set({ availableAgents: [] });
  },
}));

export function resetAgentStore(): void {
  useAgentStore.getState().resetAgentStore();
}
