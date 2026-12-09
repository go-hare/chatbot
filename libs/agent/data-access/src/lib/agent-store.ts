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
  CreatedPersonalAccessToken,
  DaemonRuntimeStatus,
  PairingCode,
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
  readonly daemonRuntimes: readonly DaemonRuntimeStatus[];
  readonly daemonStatusLoaded: boolean;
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
  ) => void;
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
  readonly createPairingCode: (groupId: string) => Promise<PairingCode>;
  readonly refreshDaemonStatus: () => Promise<DaemonRuntimeStatus[]>;
  readonly createDaemonPairingToken: (
    name: string
  ) => Promise<CreatedPersonalAccessToken>;
  readonly resetAgentStore: () => void;
}

export const useAgentStore = create<AgentStoreState>()((set, get) => ({
  availableAgents: [],
  daemonRuntimes: [],
  daemonStatusLoaded: false,

  hydrateAgents(agents: readonly AgentSender[]) {
    set({ availableAgents: agents });
  },

  upsertAgent(agent: AgentSender) {
    set((state) => ({
      availableAgents: state.availableAgents.some((a) => a.id === agent.id)
        ? state.availableAgents.map((item) =>
            item.id === agent.id ? agent : item
          )
        : [...state.availableAgents, agent],
    }));
    domainEventBus.emit({ type: 'agent.updated', agent });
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

  async createPairingCode(groupId: string) {
    return getChatTransport().createPairingCode(groupId);
  },

  async refreshDaemonStatus() {
    try {
      const runtimes = await getChatTransport().listDaemonStatus();
      set({ daemonRuntimes: runtimes, daemonStatusLoaded: true });
      return runtimes;
    } catch {
      set({ daemonRuntimes: [], daemonStatusLoaded: true });
      return [];
    }
  },

  async createDaemonPairingToken(name: string) {
    return getChatTransport().createPersonalAccessToken(name);
  },

  resetAgentStore() {
    set({
      availableAgents: [],
      daemonRuntimes: [],
      daemonStatusLoaded: false,
    });
  },
}));

export function resetAgentStore(): void {
  useAgentStore.getState().resetAgentStore();
}
