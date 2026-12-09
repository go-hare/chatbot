import type {
  AgentProfilePatch,
  AgentSender,
  ChatGroup,
  ChatMessage,
  GroupCollabConfig,
  HumanSender,
  KnowledgeFile,
  Sender,
} from '@chatbot/shared-domain';

export function isCollabEqual(
  a?: GroupCollabConfig,
  b?: GroupCollabConfig
): boolean {
  const modeA = a?.mode ?? 'none';
  const modeB = b?.mode ?? 'none';
  return (
    modeA === modeB &&
    (a?.leadAgentId ?? '') === (b?.leadAgentId ?? '') &&
    (a?.doerAgentId ?? '') === (b?.doerAgentId ?? '') &&
    (a?.checkerAgentId ?? '') === (b?.checkerAgentId ?? '') &&
    (a?.rules ?? '') === (b?.rules ?? '')
  );
}

function resolveMemberDisplayName(
  memberId: string | undefined,
  members: readonly Sender[],
  availableAgents: readonly AgentSender[]
): string | null {
  if (!memberId) {
    return null;
  }
  const inGroup = members.find((member) => member.id === memberId);
  if (inGroup) {
    return inGroup.name;
  }
  const available = availableAgents.find((agent) => agent.id === memberId);
  return available?.name ?? null;
}

export function formatCollabSystemMessage(
  actorName: string,
  collab: GroupCollabConfig,
  members: readonly Sender[],
  availableAgents: readonly AgentSender[]
): string {
  switch (collab.mode) {
    case 'lead': {
      const leadName = resolveMemberDisplayName(
        collab.leadAgentId,
        members,
        availableAgents
      );
      return leadName
        ? `${actorName} 把这个群的协作方式设为：管家派活，${leadName}`
        : `${actorName} 把这个群的协作方式设为：管家派活`;
    }
    case 'pair': {
      const doerName = resolveMemberDisplayName(
        collab.doerAgentId,
        members,
        availableAgents
      );
      const checkerName = resolveMemberDisplayName(
        collab.checkerAgentId,
        members,
        availableAgents
      );
      if (doerName && checkerName) {
        return `${actorName} 把这个群的协作方式设为：一个做、一个审，${doerName} 做、${checkerName} 审`;
      }
      if (doerName) {
        return `${actorName} 把这个群的协作方式设为：一个做、一个审，${doerName} 做`;
      }
      if (checkerName) {
        return `${actorName} 把这个群的协作方式设为：一个做、一个审，${checkerName} 审`;
      }
      return `${actorName} 把这个群的协作方式设为：一个做、一个审`;
    }
    case 'only':
      return `${actorName} 把这个群的协作方式设为：我来点名`;
    case 'own':
      return `${actorName} 把这个群的协作方式设为：自己写`;
    case 'none':
      return `${actorName} 把这个群的协作方式设为：先不设`;
  }
}

export function revokeBlobUrl(url?: string): void {
  if (
    url &&
    url.startsWith('blob:') &&
    typeof URL !== 'undefined' &&
    typeof URL.revokeObjectURL === 'function'
  ) {
    URL.revokeObjectURL(url);
  }
}

export function mapKnowledgeFileUploaders(
  filesByGroup: Readonly<Record<string, readonly KnowledgeFile[]>>,
  updater: (sender: Sender) => Sender
): Record<string, readonly KnowledgeFile[]> {
  const next: Record<string, readonly KnowledgeFile[]> = {};
  for (const [groupId, files] of Object.entries(filesByGroup)) {
    next[groupId] = files.map((file) => {
      const updated = updater(file.uploadedBy);
      return updated === file.uploadedBy
        ? file
        : { ...file, uploadedBy: updated };
    });
  }
  return next;
}

export function computeTotalUnread(groups: readonly ChatGroup[]): number {
  return groups.reduce((acc, group) => acc + group.unreadCount, 0);
}

export function isMatchingSelfSender(
  sender: Sender,
  selfUser: HumanSender
): boolean {
  return (
    sender.kind === 'human' &&
    (sender.id === selfUser.id || Boolean(sender.isSelf))
  );
}

export function syncSelfSenderInMessages(
  messages: readonly ChatMessage[],
  selfUser: HumanSender
): readonly ChatMessage[] {
  return messages.map((message) =>
    isMatchingSelfSender(message.sender, selfUser)
      ? { ...message, sender: selfUser }
      : message
  );
}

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

export function syncSendersInMessages(
  messages: readonly ChatMessage[],
  selfUser: HumanSender | null,
  agents: readonly AgentSender[]
): readonly ChatMessage[] {
  const agentMap = new Map(agents.map((agent) => [agent.id, agent]));
  return messages.map((message) => {
    if (selfUser && isMatchingSelfSender(message.sender, selfUser)) {
      return { ...message, sender: selfUser };
    }
    if (message.sender.kind === 'agent') {
      const latest = agentMap.get(message.sender.id);
      if (latest) {
        return {
          ...message,
          sender: {
            ...latest,
            wakeState: message.sender.wakeState,
          },
        };
      }
    }
    return message;
  });
}
