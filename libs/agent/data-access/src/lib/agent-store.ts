import { create } from 'zustand';
import {
  domainEventBus,
  getChatTransport,
} from '@chatbot/shared-data-access-api';
import type {
  AgentConfigPatch,
  AgentProfilePatch,
  AgentSender,
  AgentSkillsBundle,
  CreateAgentInput,
  DaemonRuntimeStatus,
  SkillRoot,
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
  readonly upsertAgent: (agent: AgentSender) => void;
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
  ) => Promise<void>;
  readonly updateAgentConfig: (
    agentId: string,
    patch: AgentConfigPatch
  ) => Promise<AgentSender>;
  readonly mountAgentToWorkspace: (
    workspaceId: string,
    agentId: string
  ) => Promise<AgentSender>;
  readonly unmountAgentFromWorkspace: (
    workspaceId: string,
    agentId: string
  ) => Promise<AgentSender>;
  readonly getAgentEnv: (agentId: string) => Promise<Record<string, string>>;
  readonly putAgentEnv: (
    agentId: string,
    env: Record<string, string>
  ) => Promise<Record<string, string>>;
  readonly listAgentSkills: (agentId: string) => Promise<AgentSkillsBundle>;
  readonly syncAgentSkills: (agentId: string) => Promise<AgentSkillsBundle>;
  readonly toggleAgentSkill: (
    agentId: string,
    skillKey: string,
    root: SkillRoot,
    enabled: boolean
  ) => Promise<AgentSkillsBundle>;
  readonly importAgentSkill: (
    agentId: string,
    skillKey: string,
    root: SkillRoot
  ) => Promise<AgentSkillsBundle>;
  readonly createAgent: (input: CreateAgentInput) => Promise<AgentSender>;
  readonly loadAvailableRuntimes: () => Promise<DaemonRuntimeStatus[]>;
  readonly resetAgentStore: () => void;
}

export const useAgentStore = create<AgentStoreState>()((set, get) => ({
  availableAgents: [],

  hydrateAgents(agents: readonly AgentSender[]) {
    set({ availableAgents: agents });
  },

  upsertAgent(agent: AgentSender) {
    let nextAgent = agent;
    set((state) => {
      const existing = state.availableAgents.find((a) => a.id === agent.id);
      if (existing && agent.mcpConfigRedacted) {
        nextAgent = {
          ...agent,
          ...(agent.workdir === undefined && existing.workdir !== undefined
            ? { workdir: existing.workdir }
            : {}),
          ...(agent.runtimeId === undefined && existing.runtimeId !== undefined
            ? { runtimeId: existing.runtimeId }
            : {}),
          ...(agent.customArgs === undefined && existing.customArgs !== undefined
            ? { customArgs: existing.customArgs }
            : {}),
          ...(agent.mcpConfigJson === undefined &&
          existing.mcpConfigJson !== undefined
            ? { mcpConfigJson: existing.mcpConfigJson }
            : {}),
        };
      }
      return {
        availableAgents: existing
          ? state.availableAgents.map((item) =>
              item.id === agent.id ? nextAgent : item
            )
          : [...state.availableAgents, nextAgent],
      };
    });
    domainEventBus.emit({ type: 'agent.updated', agent: nextAgent });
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

  async updateAgentProfile(agentId: string, patch: AgentProfilePatch) {
    const trimmedName =
      patch.name !== undefined ? patch.name.trim() : undefined;
    const normalizedPatch: AgentProfilePatch = {
      ...(trimmedName && trimmedName.length > 0 ? { name: trimmedName } : {}),
      ...('avatar' in patch ? { avatar: patch.avatar } : {}),
      ...(patch.intro !== undefined ? { intro: patch.intro.trim() } : {}),
      ...(patch.acceptFriendRequests !== undefined
        ? { acceptFriendRequests: patch.acceptFriendRequests }
        : {}),
    };

    const currentAgent = get().availableAgents.find((a) => a.id === agentId);
    const optimisticAgent: AgentSender | null = currentAgent
      ? applyAgentProfilePatch(currentAgent, patch)
      : null;

    if (optimisticAgent) {
      set((state) => ({
        availableAgents: state.availableAgents.map((agent) =>
          agent.id === agentId ? optimisticAgent : agent
        ),
      }));
      domainEventBus.emit({ type: 'agent.updated', agent: optimisticAgent });
    }

    try {
      const persisted = await getChatTransport().updateAgent(
        agentId,
        normalizedPatch
      );
      const existing = get().availableAgents.find((a) => a.id === agentId);
      const merged: AgentSender = existing
        ? {
            ...existing,
            name: persisted.name || existing.name,
            avatar: 'avatar' in persisted ? persisted.avatar : existing.avatar,
            intro: 'intro' in persisted ? persisted.intro : existing.intro,
            acceptFriendRequests:
              persisted.acceptFriendRequests !== undefined
                ? persisted.acceptFriendRequests
                : existing.acceptFriendRequests,
          }
        : persisted;

      set((state) => ({
        availableAgents: state.availableAgents.some((a) => a.id === agentId)
          ? state.availableAgents.map((agent) =>
              agent.id === agentId ? merged : agent
            )
          : [...state.availableAgents, merged],
      }));

      const differsFromOptimistic =
        !optimisticAgent ||
        merged.name !== optimisticAgent.name ||
        merged.avatar !== optimisticAgent.avatar ||
        merged.intro !== optimisticAgent.intro ||
        merged.acceptFriendRequests !== optimisticAgent.acceptFriendRequests;
      if (differsFromOptimistic) {
        domainEventBus.emit({ type: 'agent.updated', agent: merged });
      }
    } catch (error) {
      console.error('[agent-store] updateAgentProfile failed:', error);
      if (currentAgent) {
        set((state) => ({
          availableAgents: state.availableAgents.map((agent) =>
            agent.id === agentId ? currentAgent : agent
          ),
        }));
        domainEventBus.emit({ type: 'agent.updated', agent: currentAgent });
      }
    }
  },

  async updateAgentConfig(agentId: string, patch: AgentConfigPatch) {
    const updated = await getChatTransport().updateAgentConfig(agentId, patch);
    get().upsertAgent(updated);
    return updated;
  },

  async mountAgentToWorkspace(workspaceId: string, agentId: string) {
    const updated = await getChatTransport().mountAgentToWorkspace(
      workspaceId,
      agentId
    );
    get().upsertAgent(updated);
    return updated;
  },

  async unmountAgentFromWorkspace(workspaceId: string, agentId: string) {
    const updated = await getChatTransport().unmountAgentFromWorkspace(
      workspaceId,
      agentId
    );
    get().upsertAgent(updated);
    return updated;
  },

  async getAgentEnv(agentId: string) {
    return getChatTransport().getAgentEnv(agentId);
  },

  async putAgentEnv(agentId: string, env: Record<string, string>) {
    const saved = await getChatTransport().putAgentEnv(agentId, env);
    const keyCount = Object.keys(saved).length;
    const existing = get().availableAgents.find((a) => a.id === agentId);
    if (existing) {
      get().upsertAgent({
        ...existing,
        hasCustomEnv: keyCount > 0,
        customEnvKeyCount: keyCount,
      });
    }
    return saved;
  },

  async listAgentSkills(agentId: string) {
    return getChatTransport().listAgentSkills(agentId);
  },

  async syncAgentSkills(agentId: string) {
    const bundle = await getChatTransport().syncAgentSkills(agentId);
    const existing = get().availableAgents.find((a) => a.id === agentId);
    if (existing) {
      get().upsertAgent({
        ...existing,
        skills: bundle.skills,
        runtimeSkills: bundle.runtimeSkills,
      });
    }
    return bundle;
  },

  async toggleAgentSkill(
    agentId: string,
    skillKey: string,
    root: SkillRoot,
    enabled: boolean
  ) {
    const bundle = await getChatTransport().toggleAgentSkill(
      agentId,
      skillKey,
      root,
      enabled
    );
    const existing = get().availableAgents.find((a) => a.id === agentId);
    if (existing) {
      get().upsertAgent({
        ...existing,
        skills: bundle.skills,
        runtimeSkills: bundle.runtimeSkills,
      });
    }
    return bundle;
  },

  async importAgentSkill(agentId: string, skillKey: string, root: SkillRoot) {
    const bundle = await getChatTransport().importAgentSkill(
      agentId,
      skillKey,
      root
    );
    const existing = get().availableAgents.find((a) => a.id === agentId);
    if (existing) {
      get().upsertAgent({
        ...existing,
        skills: bundle.skills,
        runtimeSkills: bundle.runtimeSkills,
      });
    }
    return bundle;
  },

  async createAgent(input: CreateAgentInput) {
    const created = await getChatTransport().createAgent(input);
    get().upsertAgent(created);
    return created;
  },

  async loadAvailableRuntimes() {
    return getChatTransport().listDaemonStatus();
  },

  resetAgentStore() {
    set({ availableAgents: [] });
  },
}));

export function resetAgentStore(): void {
  useAgentStore.getState().resetAgentStore();
}
