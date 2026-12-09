import type {
  AgentSender,
  AgentWakeState,
  ChatGroup,
  ChatMessage,
  GroupCollabConfig,
  HumanSender,
  RealtimeEvent,
  Sender,
  WakeMode,
} from './models';

export function isAgentSender(sender: Sender): sender is AgentSender {
  return sender.kind === 'agent';
}

export function isSelfSender(sender: Sender): boolean {
  return sender.kind === 'human' && sender.isSelf === true;
}

export function doesMessageMentionHuman(
  text: string,
  human: HumanSender | null
): boolean {
  if (!human || !text) {
    return false;
  }
  const normalizedText = text.toLowerCase();
  const normalizedName = human.name.trim().toLowerCase();
  if (!normalizedName) {
    return false;
  }
  return normalizedText.includes(`@${normalizedName}`);
}

export function doesMessageMentionAgent(
  text: string,
  agent: AgentSender | null
): boolean {
  if (!agent || !text) {
    return false;
  }
  const normalizedText = text.toLowerCase();
  const aliases = [
    `@${agent.name.toLowerCase()}`,
    `@${agent.id.toLowerCase()}`,
    `@${agent.badge.toLowerCase()}`,
    `@${agent.name.split(/\s+/)[0]?.toLowerCase() ?? ''}`,
  ].filter((alias) => alias.length > 1);

  return aliases.some((alias) => normalizedText.includes(alias));
}

export function formatMessagePreview(message: ChatMessage): string {
  if (message.kind === 'system') {
    return message.text;
  }
  if (message.status === 'recalled') {
    return `${message.sender.name} 撤回了一条消息`;
  }
  const compact = message.text.replace(/\s+/g, ' ').trim();
  const firstAttachment = message.attachments[0];
  const content =
    compact ||
    (firstAttachment
      ? firstAttachment.mimeType.startsWith('image/')
        ? '[图片]'
        : `[文件] ${firstAttachment.name}`
      : '正在输入…');
  const shortName =
    message.sender.kind === 'agent'
      ? message.sender.badge
      : message.sender.name;
  return `${shortName}: ${content}`;
}

export function canRecallMessage(message: ChatMessage): boolean {
  return (
    message.kind !== 'system' &&
    isSelfSender(message.sender) &&
    message.status !== 'recalled' &&
    message.status !== 'streaming'
  );
}

export type CollabRoleLabel = '管家' | '做' | '审';

export function resolveCollabRoleLabel(
  senderId: string,
  collab?: GroupCollabConfig
): CollabRoleLabel | null {
  if (!collab) {
    return null;
  }
  if (collab.mode === 'lead' && collab.leadAgentId === senderId) {
    return '管家';
  }
  if (collab.mode === 'pair') {
    if (collab.doerAgentId === senderId) {
      return '做';
    }
    if (collab.checkerAgentId === senderId) {
      return '审';
    }
  }
  return null;
}

export function wakeStateForMode(mode: WakeMode): AgentWakeState {
  switch (mode.kind) {
    case 'oncall':
      return 'online';
    case 'checkin':
      return 'fallback';
    case 'paused':
      return 'offline';
  }
}

export function formatWakeModeLabel(mode: WakeMode): string {
  switch (mode.kind) {
    case 'oncall':
      return '随时待命';
    case 'checkin':
      return `每 ${mode.intervalMinutes} 分钟巡检`;
    case 'paused':
      return '已暂停';
  }
}

export function resolveAgentWakeMode(
  agent: Pick<AgentSender, 'wakeMode' | 'wakeState'>
): WakeMode {
  if (agent.wakeMode) {
    return agent.wakeMode;
  }
  if (agent.wakeState === 'offline') {
    return { kind: 'paused' };
  }
  if (agent.wakeState === 'fallback') {
    return { kind: 'checkin', intervalMinutes: 15 };
  }
  return { kind: 'oncall' };
}

export function transitionAgentWakeState(
  current: AgentWakeState,
  thinking: boolean
): AgentWakeState {
  if (current === 'offline') {
    return 'offline';
  }
  if (thinking) {
    return 'thinking';
  }
  return current === 'thinking' ? 'online' : current;
}

export function extractMentionedAgentIds(
  text: string,
  members: readonly Sender[]
): string[] {
  const agents = members.filter(isAgentSender);
  if (agents.length === 0) {
    return [];
  }

  return agents
    .filter((agent) => doesMessageMentionAgent(text, agent))
    .map((agent) => agent.id);
}

export function applyRealtimeEventToMessages(
  messages: readonly ChatMessage[],
  event: RealtimeEvent
): readonly ChatMessage[] {
  switch (event.type) {
    case 'message.created': {
      const existingIndex = messages.findIndex(
        (m) => m.id === event.message.id || m.opKey === event.message.opKey
      );
      if (existingIndex >= 0) {
        const next = messages.slice();
        next[existingIndex] = event.message;
        return next;
      }
      return [...messages, event.message].sort((a, b) => a.seq - b.seq);
    }

    case 'message.delta': {
      let changed = false;
      const next = messages.map((message) => {
        if (message.id !== event.messageId) {
          return message;
        }
        changed = true;
        return {
          ...message,
          text: event.textDelta ? message.text + event.textDelta : message.text,
          reasoning: event.reasoningDelta
            ? (message.reasoning ?? '') + event.reasoningDelta
            : message.reasoning,
          status: 'streaming' as const,
        };
      });
      return changed ? next : messages;
    }

    case 'message.completed': {
      let changed = false;
      const next = messages.map((message) => {
        if (message.id !== event.messageId) {
          return message;
        }
        changed = true;
        return {
          ...message,
          status:
            message.status === 'recalled'
              ? ('recalled' as const)
              : ('sent' as const),
        };
      });
      return changed ? next : messages;
    }

    case 'message.recalled': {
      let changed = false;
      const next = messages.map((message) => {
        if (message.seq !== event.seq) {
          return message;
        }
        changed = true;
        return {
          ...message,
          text: '',
          reasoning: undefined,
          attachments: [],
          status: 'recalled' as const,
        };
      });
      return changed ? next : messages;
    }

    case 'agent.thinking':
    case 'group.read':
      return messages;
  }
}

export function applyRealtimeEventToGroups(
  groups: readonly ChatGroup[],
  event: RealtimeEvent,
  activeGroupId: string | null
): readonly ChatGroup[] {
  switch (event.type) {
    case 'message.created': {
      const { message } = event;
      return groups.map((group) => {
        if (group.id !== message.groupId) {
          return group;
        }
        const nextLastSeq = Math.max(group.lastSeq, message.seq);
        const isActiveOrSelf =
          group.id === activeGroupId || isSelfSender(message.sender);
        const nextReadSeq = isActiveOrSelf
          ? Math.max(group.readSeq, nextLastSeq)
          : group.readSeq;
        return {
          ...group,
          lastSeq: nextLastSeq,
          readSeq: nextReadSeq,
          unreadCount: Math.max(0, nextLastSeq - nextReadSeq),
          lastMessagePreview: formatMessagePreview(message),
          updatedAt: message.createdAt,
        };
      });
    }

    case 'agent.thinking': {
      return groups.map((group) => {
        if (group.id !== event.groupId) {
          return group;
        }
        return {
          ...group,
          members: group.members.map((member) => {
            if (member.kind !== 'agent' || member.id !== event.agentId) {
              return member;
            }
            return {
              ...member,
              wakeState: transitionAgentWakeState(
                member.wakeState,
                event.thinking
              ),
            };
          }),
        };
      });
    }

    case 'group.read': {
      return groups.map((group) => {
        if (group.id !== event.groupId) {
          return group;
        }
        const nextReadSeq = Math.max(group.readSeq, event.readSeq);
        return {
          ...group,
          readSeq: nextReadSeq,
          unreadCount: Math.max(0, group.lastSeq - nextReadSeq),
        };
      });
    }

    case 'message.delta':
    case 'message.completed':
    case 'message.recalled':
      return groups;
  }
}

export function formatByteSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
