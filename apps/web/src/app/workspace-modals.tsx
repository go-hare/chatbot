import { useCallback, useMemo } from 'react';
import { useAgentStore } from '@chatbot/agent-data-access';
import {
  AgentPairingModal,
  AgentProfileCardModal,
  AgentSettingsModal,
  AgentWakeModal,
} from '@chatbot/agent-feature';
import { InviteOthersModal, MemberProfileModal } from '@chatbot/contacts-feature';
import { useGroupStore } from '@chatbot/group-data-access';
import { AddMembersPopover, CreateGroupModal } from '@chatbot/group-feature';
import { useSettingsStore } from '@chatbot/settings-data-access';
import { ProfileCardModal, SettingsModal } from '@chatbot/settings-feature';
import { SEED_HUMAN_CONTACTS } from '@chatbot/shared-data-access-api';
import type {
  AgentSender,
  ChatGroup,
  CreateGroupInput,
  Sender,
} from '@chatbot/shared-util-domain';
import type { ActiveModal, WorkspaceUiState } from './use-workspace-ui-state';

export interface WorkspaceModalsProps {
  readonly ui: WorkspaceUiState;
  readonly activeGroup: ChatGroup | null;
  readonly railAgents: readonly AgentSender[];
  readonly activeAgents: readonly AgentSender[];
}

export function WorkspaceModals({
  ui,
  activeGroup,
  railAgents,
  activeAgents,
}: WorkspaceModalsProps) {
  const currentUser = useSettingsStore((s) => s.currentUser);
  const settings = useSettingsStore((s) => s.settings);
  const availableAgents = useAgentStore((s) => s.availableAgents);
  const groups = useGroupStore((s) => s.groups);
  const { activeModal } = ui;

  const findAgent = useCallback(
    (agentId: string | null) =>
      agentId
        ? (railAgents.find((a) => a.id === agentId) ??
          activeAgents.find((a) => a.id === agentId) ??
          null)
        : null,
    [railAgents, activeAgents]
  );

  const ownAgentsNotInGroup = useMemo(() => {
    if (!activeGroup) return [];
    const memberIds = new Set(activeGroup.members.map((m) => m.id));
    return availableAgents.filter((agent) => !memberIds.has(agent.id));
  }, [activeGroup, availableAgents]);

  const inviteCandidates = useMemo<readonly Sender[]>(() => {
    if (!activeGroup) return [];
    const memberIds = new Set(activeGroup.members.map((m) => m.id));
    return [...SEED_HUMAN_CONTACTS, ...availableAgents].filter(
      (candidate) => !memberIds.has(candidate.id)
    );
  }, [activeGroup, availableAgents]);

  const agentSettingsAgent = findAgent(
    activeModal.kind === 'agent-settings' ? activeModal.agentId : null
  );
  const agentCardAgent = findAgent(
    activeModal.kind === 'agent-card' ? activeModal.agentId : null
  );
  const wakeModalAgent = findAgent(
    activeModal.kind === 'agent-wake' ? activeModal.agentId : null
  );

  const agentSettingsGroupCount = useMemo(
    () =>
      agentSettingsAgent
        ? groups.filter((g) => g.members.some((m) => m.id === agentSettingsAgent.id)).length
        : 0,
    [agentSettingsAgent, groups]
  );

  const resolvedViewingMember = useMemo<Sender | null>(() => {
    if (activeModal.kind !== 'member-profile') return null;
    const { member } = activeModal;
    if (member.kind === 'human' && currentUser && (member.id === currentUser.id || member.isSelf)) {
      return currentUser;
    }
    if (member.kind === 'agent') {
      return findAgent(member.id) ?? member;
    }
    for (const group of groups) {
      const match = group.members.find((m) => m.id === member.id);
      if (match) return match;
    }
    return member;
  }, [activeModal, currentUser, findAgent, groups]);

  const viewingMemberIsOwnAgent = Boolean(
    resolvedViewingMember?.kind === 'agent' &&
      availableAgents.some((a) => a.id === resolvedViewingMember.id)
  );

  const handleAddMember = useCallback(
    async (member: Sender) => {
      if (activeGroup) {
        await useGroupStore.getState().addMemberToGroup(activeGroup.id, member);
      }
    },
    [activeGroup]
  );

  const handleCreateGroup = useCallback(
    async (input: CreateGroupInput) => {
      await useGroupStore
        .getState()
        .createGroup(
          input,
          useSettingsStore.getState().currentUser,
          useAgentStore.getState().availableAgents
        );
      ui.setSelectedIdentityId('self');
      ui.setActivePaneTab('messages');
    },
    [ui]
  );

  const handleMessageSender = useCallback(
    async (sender: Sender) => {
      ui.closeModal();
      ui.resetToSelfChat();
      await useGroupStore
        .getState()
        .openDirectChatWith(
          sender,
          useSettingsStore.getState().currentUser,
          useAgentStore.getState().availableAgents
        );
    },
    [ui]
  );

  const closeWhen = (kind: ActiveModal['kind']) => (isOpen: boolean) => {
    if (!isOpen && activeModal.kind === kind) {
      ui.closeModal();
    }
  };

  return (
    <>
      <AddMembersPopover
        isOpen={ui.addMembersAnchor !== null}
        anchorRect={ui.addMembersAnchor}
        onClose={ui.closeAddMembersAnchor}
        onPickOwn={ui.openPairingOwnList}
        onPickOther={ui.openInviteOthers}
      />

      <CreateGroupModal
        isOpen={activeModal.kind === 'create-group'}
        onOpenChange={closeWhen('create-group')}
        availableAgents={railAgents}
        onCreateGroup={handleCreateGroup}
      />

      <AgentPairingModal
        isOpen={activeModal.kind === 'pairing'}
        onOpenChange={closeWhen('pairing')}
        groupId={activeGroup?.id ?? null}
        groupName={activeGroup?.name ?? ''}
        initialMode={activeModal.kind === 'pairing' ? activeModal.initialMode : 'pick'}
        initialPlatformId={activeModal.kind === 'pairing' ? activeModal.initialPlatformId : null}
        ownAgentsNotInGroup={ownAgentsNotInGroup}
        onAddOwnAgent={handleAddMember}
        onGenerateCode={(groupId) => useAgentStore.getState().createPairingCode(groupId)}
      />

      <InviteOthersModal
        isOpen={activeModal.kind === 'invite-others'}
        onOpenChange={closeWhen('invite-others')}
        groupId={activeGroup?.id ?? null}
        groupName={activeGroup?.name ?? ''}
        candidates={inviteCandidates}
        onAddMember={handleAddMember}
      />

      <AgentSettingsModal
        isOpen={agentSettingsAgent !== null}
        onOpenChange={closeWhen('agent-settings')}
        agent={agentSettingsAgent}
        groupCount={agentSettingsGroupCount}
        onOpenWakeModal={(agent) => ui.openAgentWake(agent.id)}
        onOpenProfileCard={(agent) => ui.openAgentCard(agent.id)}
        onReconnectAgent={ui.openPairingForAgent}
        onUpdateAgentPlatform={(id, platform, badge) =>
          useAgentStore.getState().updateAgentPlatform(id, platform, badge)
        }
      />

      <AgentProfileCardModal
        isOpen={agentCardAgent !== null}
        onOpenChange={closeWhen('agent-card')}
        agent={agentCardAgent}
        onSaveAgentProfile={(id, patch) => useAgentStore.getState().updateAgentProfile(id, patch)}
      />

      <MemberProfileModal
        isOpen={resolvedViewingMember !== null}
        onOpenChange={closeWhen('member-profile')}
        member={resolvedViewingMember}
        isOwnAgent={viewingMemberIsOwnAgent}
        onMessageSender={(sender) => void handleMessageSender(sender)}
        onEditSelf={ui.openProfile}
        onEditAgentCard={(agent) => ui.openAgentCard(agent.id)}
        onOpenAgentSettings={(agent) => ui.openAgentSettings(agent.id)}
      />

      <AgentWakeModal
        isOpen={wakeModalAgent !== null}
        onOpenChange={closeWhen('agent-wake')}
        agent={wakeModalAgent}
        onSaveWakeMode={(id, wakeMode) => useAgentStore.getState().updateAgentWakeMode(id, wakeMode)}
      />

      <ProfileCardModal
        isOpen={activeModal.kind === 'profile'}
        onOpenChange={closeWhen('profile')}
        user={currentUser}
        onSaveProfile={(patch) => useSettingsStore.getState().updateUserProfile(patch)}
      />

      <SettingsModal
        isOpen={activeModal.kind === 'settings'}
        onOpenChange={closeWhen('settings')}
        settings={settings}
        onUpdateSettings={(patch) => useSettingsStore.getState().updateSettings(patch)}
        currentUser={currentUser}
      />
    </>
  );
}
