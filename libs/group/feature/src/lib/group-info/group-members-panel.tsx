import { useCallback, useEffect, useMemo, useState } from 'react';
import { useGroupStore } from '@chatbot/group-data-access';
import {
  isAgentSender,
  type AgentSender,
  type ChatGroup,
  type GroupSettingsPatch,
  type HumanSender,
  type Sender,
} from '@chatbot/shared-util-domain';
import { CollabModeModal } from './collab-mode-modal';
import { DirectInfoView } from './direct-info-view';
import { DissolveGroupModal } from './dissolve-group-modal';
import { EditGroupModal } from './edit-group-modal';
import {
  GROUP_CATEGORIES,
  resolveCollabSummary,
  type ActivePanelModal,
} from './group-info-helpers';
import { GroupInfoView } from './group-info-view';
import { MakePublicModal } from './make-public-modal';

export interface GroupMembersPanelProps {
  readonly group: ChatGroup;
  readonly ownAgentIds?: readonly string[];
  readonly onClose: () => void;
  readonly onMentionAgent: (agent: AgentSender) => void;
  readonly onOpenAddMembers: (anchorRect: DOMRect) => void;
  readonly onOpenWakeSettings?: (agent: AgentSender) => void;
  readonly onSelectSender?: (sender: Sender) => void;
  readonly onUpdateGroupSettings?: (patch: GroupSettingsPatch) => void;
  readonly onRemoveMember?: (memberId: string) => void;
  readonly onTransferOwner?: (memberId: string) => void;
  readonly onLeaveGroup?: () => void;
  readonly onDissolveGroup?: () => void;
  readonly onGroupClosed?: () => void;
}

export function GroupMembersPanel({
  group,
  ownAgentIds,
  onClose,
  onMentionAgent,
  onOpenAddMembers,
  onOpenWakeSettings,
  onSelectSender,
  onUpdateGroupSettings,
  onRemoveMember,
  onTransferOwner,
  onLeaveGroup,
  onDissolveGroup,
  onGroupClosed,
}: GroupMembersPanelProps) {
  const storeUpdateGroupSettings = useGroupStore((s) => s.updateGroupSettings);
  const storeRemoveMemberFromGroup = useGroupStore(
    (s) => s.removeMemberFromGroup
  );
  const storeTransferGroupOwner = useGroupStore((s) => s.transferGroupOwner);
  const storeLeaveGroup = useGroupStore((s) => s.leaveGroup);
  const storeDissolveGroup = useGroupStore((s) => s.dissolveGroup);

  const handleUpdateGroupSettings = useCallback(
    (patch: GroupSettingsPatch) => {
      if (onUpdateGroupSettings) {
        onUpdateGroupSettings(patch);
        return;
      }
      storeUpdateGroupSettings(group.id, patch);
    },
    [group.id, onUpdateGroupSettings, storeUpdateGroupSettings]
  );

  const handleRemoveMember = useCallback(
    (memberId: string) => {
      if (onRemoveMember) {
        onRemoveMember(memberId);
        return;
      }
      storeRemoveMemberFromGroup(group.id, memberId);
    },
    [group.id, onRemoveMember, storeRemoveMemberFromGroup]
  );

  const handleTransferOwner = useCallback(
    (memberId: string) => {
      if (onTransferOwner) {
        onTransferOwner(memberId);
        return;
      }
      storeTransferGroupOwner(group.id, memberId);
    },
    [group.id, onTransferOwner, storeTransferGroupOwner]
  );

  const handleLeaveGroup = useCallback(() => {
    if (onLeaveGroup) {
      onLeaveGroup();
      return;
    }
    onGroupClosed?.();
    storeLeaveGroup(group.id);
  }, [group.id, onGroupClosed, onLeaveGroup, storeLeaveGroup]);

  const handleDissolveGroup = useCallback(() => {
    if (onDissolveGroup) {
      onDissolveGroup();
      return;
    }
    onGroupClosed?.();
    storeDissolveGroup(group.id);
  }, [group.id, onDissolveGroup, onGroupClosed, storeDissolveGroup]);

  const agents = useMemo(
    () => group.members.filter(isAgentSender),
    [group.members]
  );
  const humans = useMemo(
    () =>
      group.members.filter(
        (member): member is HumanSender => member.kind === 'human'
      ),
    [group.members]
  );
  const ownAgentIdSet = useMemo(
    () => new Set(ownAgentIds ?? []),
    [ownAgentIds]
  );
  const ownerId = group.ownerId ?? 'human-self';

  const [activeModal, setActiveModal] = useState<ActivePanelModal>(null);

  useEffect(() => {
    setActiveModal(null);
  }, [group.id]);

  const collabSummary = useMemo(
    () => resolveCollabSummary(group.collab, agents),
    [group.collab, agents]
  );

  const closeModal = () => setActiveModal(null);

  const handleTogglePublic = () => {
    if (group.visibility === 'public') {
      handleUpdateGroupSettings({ visibility: 'private' });
      return;
    }
    setActiveModal('make-public');
  };

  if (group.isDirect) {
    return (
      <DirectInfoView
        group={group}
        onClose={onClose}
        onSelectSender={onSelectSender}
        onUpdateGroupSettings={handleUpdateGroupSettings}
        onLeaveGroup={handleLeaveGroup}
      />
    );
  }

  return (
    <>
      <GroupInfoView
        group={group}
        humans={humans}
        agents={agents}
        ownerId={ownerId}
        ownAgentIdSet={ownAgentIdSet}
        collabSummary={collabSummary}
        onClose={onClose}
        onOpenEditInfo={() => setActiveModal('edit-info')}
        onOpenCollab={() => setActiveModal('collab')}
        onTogglePublic={handleTogglePublic}
        onOpenDissolve={() => setActiveModal('dissolve')}
        onOpenAddMembers={onOpenAddMembers}
        onSelectSender={onSelectSender}
        onMentionAgent={onMentionAgent}
        onOpenWakeSettings={onOpenWakeSettings}
        onUpdateGroupSettings={handleUpdateGroupSettings}
        onRemoveMember={handleRemoveMember}
        onTransferOwner={handleTransferOwner}
        onLeaveGroup={handleLeaveGroup}
      />

      <EditGroupModal
        isOpen={activeModal === 'edit-info'}
        group={group}
        onClose={closeModal}
        onSave={handleUpdateGroupSettings}
      />

      <CollabModeModal
        isOpen={activeModal === 'collab'}
        group={group}
        agents={agents}
        onClose={closeModal}
        onSave={(collab) => handleUpdateGroupSettings({ collab })}
      />

      <MakePublicModal
        isOpen={activeModal === 'make-public'}
        initialCategory={group.category ?? GROUP_CATEGORIES[0]}
        onClose={closeModal}
        onConfirm={(category) =>
          handleUpdateGroupSettings({ visibility: 'public', category })
        }
      />

      <DissolveGroupModal
        isOpen={activeModal === 'dissolve'}
        groupName={group.name}
        onClose={closeModal}
        onConfirm={handleDissolveGroup}
      />
    </>
  );
}
