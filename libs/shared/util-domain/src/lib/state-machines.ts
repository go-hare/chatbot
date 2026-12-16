import type {
  AgentSender,
  AgentWakeState,
  ChatGroup,
  ChatMessage,
  GroupCollabConfig,
  HumanSender,
  MessageContentPart,
  MessageStatus,
  RealtimeEvent,
  Sender,
  WakeMode,
} from './models';

export function isTerminalMessageStatus(status: MessageStatus): boolean {
  return (
    status === 'sent' ||
    status === 'cancelled' ||
    status === 'error' ||
    status === 'recalled'
  );
}

export function messageStatusProgressRank(status: MessageStatus): number {
  switch (status) {
    case 'recalled':
      return 3;
    case 'sent':
    case 'cancelled':
    case 'error':
      return 2;
    case 'streaming':
      return 1;
    case 'sending':
      return 0;
  }
}

export function streamingMessageRichness(message: ChatMessage): number {
  const partsWeight =
    message.parts?.reduce((sum, part) => {
      if (part.type === 'tool-call') {
        return (
          sum +
          (typeof part.argsText === 'string' ? part.argsText.length : 0) +
          (part.result?.length ?? 0) +
          (part.result !== undefined ? 4 : 0) +
          1
        );
      }
      return sum + (typeof part.text === 'string' ? part.text.length : 0) + 1;
    }, 0) ?? 0;
  return (
    message.text.length + (message.reasoning?.length ?? 0) + partsWeight
  );
}

function mergeReadByIds(
  existing?: readonly string[],
  incoming?: readonly string[]
): readonly string[] | undefined {
  if (!existing || existing.length === 0) {
    return incoming;
  }
  if (!incoming || incoming.length === 0) {
    return existing;
  }
  const merged = [...existing];
  for (const id of incoming) {
    if (!merged.includes(id)) {
      merged.push(id);
    }
  }
  return merged;
}

export function pickPreferredMessage(
  base: ChatMessage,
  extra: ChatMessage
): ChatMessage {
  const baseRank = messageStatusProgressRank(base.status);
  const extraRank = messageStatusProgressRank(extra.status);

  let winner: ChatMessage;
  let loser: ChatMessage;
  if (extraRank > baseRank) {
    winner = extra;
    loser = base;
  } else if (baseRank > extraRank) {
    winner = base;
    loser = extra;
  } else if (
    base.status !== 'recalled' &&
    extra.status !== 'recalled' &&
    streamingMessageRichness(extra) > streamingMessageRichness(base)
  ) {
    winner = extra;
    loser = base;
  } else {
    winner = base;
    loser = extra;
  }

  if (
    loser.readByIds &&
    loser.readByIds.some((id) => !winner.readByIds?.includes(id))
  ) {
    return {
      ...winner,
      readByIds: mergeReadByIds(winner.readByIds, loser.readByIds),
    };
  }
  return winner;
}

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

function applyMessagePartDelta(
  message: ChatMessage,
  event: Extract<RealtimeEvent, { readonly type: 'message.part.delta' }>
): ChatMessage {
  if (isTerminalMessageStatus(message.status)) {
    return message;
  }

  const existingParts: MessageContentPart[] = message.parts
    ? [...message.parts]
    : [];
  const parentCallId = event.parentCallId?.trim() || undefined;

  switch (event.partType) {
    case 'reasoning': {
      const chunk = event.delta ?? '';
      if (!chunk && message.status === 'streaming') {
        return message;
      }
      const last = existingParts[existingParts.length - 1];
      if (
        last &&
        last.type === 'reasoning' &&
        last.parentCallId === parentCallId
      ) {
        existingParts[existingParts.length - 1] = {
          type: 'reasoning',
          text: last.text + chunk,
          ...(parentCallId ? { parentCallId } : {}),
        };
      } else {
        existingParts.push({
          type: 'reasoning',
          text: chunk,
          ...(parentCallId ? { parentCallId } : {}),
        });
      }
      return {
        ...message,
        parts: existingParts,
        ...(!parentCallId
          ? { reasoning: (message.reasoning ?? '') + chunk }
          : {}),
        status: 'streaming',
      };
    }

    case 'text': {
      const chunk = event.delta ?? '';
      if (!chunk && message.status === 'streaming') {
        return message;
      }
      const last = existingParts[existingParts.length - 1];
      if (last && last.type === 'text' && last.parentCallId === parentCallId) {
        existingParts[existingParts.length - 1] = {
          type: 'text',
          text: last.text + chunk,
          ...(parentCallId ? { parentCallId } : {}),
        };
      } else {
        existingParts.push({
          type: 'text',
          text: chunk,
          ...(parentCallId ? { parentCallId } : {}),
        });
      }
      return {
        ...message,
        parts: existingParts,
        ...(!parentCallId ? { text: message.text + chunk } : {}),
        status: 'streaming',
      };
    }

    case 'tool-call-start': {
      const toolCallId = event.toolCallId ?? `tc-${existingParts.length + 1}`;
      const toolName = event.toolName ?? 'tool';
      const argsText = event.argsText ?? event.delta ?? '';
      const existingIndex = existingParts.findIndex(
        (part) => part.type === 'tool-call' && part.toolCallId === toolCallId
      );
      const existingPart =
        existingIndex >= 0 ? existingParts[existingIndex] : undefined;
      const effectiveParentCallId =
        parentCallId ??
        (existingPart?.type === 'tool-call'
          ? existingPart.parentCallId
          : undefined);
      if (existingIndex >= 0 && existingPart?.type === 'tool-call') {
        const nextArgsText =
          argsText.length > existingPart.argsText.length
            ? argsText
            : existingPart.argsText;
        const nextToolName =
          event.toolName && event.toolName.trim().length > 0
            ? event.toolName
            : existingPart.toolName;
        existingParts[existingIndex] = {
          ...existingPart,
          toolName: nextToolName,
          argsText: nextArgsText,
          ...(effectiveParentCallId
            ? { parentCallId: effectiveParentCallId }
            : {}),
        };
      } else {
        existingParts.push({
          type: 'tool-call',
          toolCallId,
          toolName,
          argsText,
          ...(effectiveParentCallId
            ? { parentCallId: effectiveParentCallId }
            : {}),
        });
      }
      return {
        ...message,
        parts: existingParts,
        status: 'streaming',
      };
    }

    case 'tool-call-delta': {
      const toolCallId = event.toolCallId ?? '';
      const chunk = event.delta ?? event.argsText ?? '';
      const existingIndex = existingParts.findIndex(
        (part) => part.type === 'tool-call' && part.toolCallId === toolCallId
      );
      if (existingIndex >= 0) {
        const current = existingParts[existingIndex];
        if (current && current.type === 'tool-call') {
          const effectiveParentCallId = current.parentCallId ?? parentCallId;
          if (
            !chunk &&
            effectiveParentCallId === current.parentCallId &&
            message.status === 'streaming'
          ) {
            return message;
          }
          existingParts[existingIndex] = {
            ...current,
            argsText: current.argsText + chunk,
            ...(effectiveParentCallId
              ? { parentCallId: effectiveParentCallId }
              : {}),
          };
        }
      } else if (toolCallId) {
        existingParts.push({
          type: 'tool-call',
          toolCallId,
          toolName: event.toolName ?? 'tool',
          argsText: chunk,
          ...(parentCallId ? { parentCallId } : {}),
        });
      }
      return {
        ...message,
        parts: existingParts,
        status: 'streaming',
      };
    }

    case 'tool-call-result': {
      const toolCallId = event.toolCallId ?? '';
      const resolvedResult = event.result ?? '';
      const existingIndex = existingParts.findIndex(
        (part) => part.type === 'tool-call' && part.toolCallId === toolCallId
      );
      if (existingIndex >= 0) {
        const current = existingParts[existingIndex];
        if (current && current.type === 'tool-call') {
          const effectiveParentCallId = current.parentCallId ?? parentCallId;
          existingParts[existingIndex] = {
            ...current,
            result: resolvedResult,
            isError: event.isError,
            ...(effectiveParentCallId
              ? { parentCallId: effectiveParentCallId }
              : {}),
          };
        }
      } else if (toolCallId) {
        existingParts.push({
          type: 'tool-call',
          toolCallId,
          toolName: event.toolName ?? 'tool',
          argsText: event.argsText ?? '',
          result: resolvedResult,
          isError: event.isError,
          ...(parentCallId ? { parentCallId } : {}),
        });
      }
      return {
        ...message,
        parts: existingParts,
        status: 'streaming',
      };
    }
  }
}

export function applyRealtimeEventToMessages(
  messages: readonly ChatMessage[],
  event: RealtimeEvent
): readonly ChatMessage[] {
  switch (event.type) {
    case 'message.created': {
      const existingIndex = messages.findIndex(
        (m) =>
          m.id === event.message.id ||
          (Boolean(event.message.opKey) && m.opKey === event.message.opKey)
      );
      if (existingIndex >= 0) {
        const existing = messages[existingIndex];
        if (!existing) {
          return messages;
        }
        const preferred = pickPreferredMessage(existing, event.message);
        if (preferred === existing) {
          return messages;
        }
        const next = messages.slice();
        next[existingIndex] = preferred;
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
        if (isTerminalMessageStatus(message.status)) {
          return message;
        }
        if (
          !event.textDelta &&
          !event.reasoningDelta &&
          message.status === 'streaming'
        ) {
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

    case 'message.part.delta': {
      let changed = false;
      const next = messages.map((message) => {
        if (message.id !== event.messageId) {
          return message;
        }
        const updated = applyMessagePartDelta(message, event);
        if (updated !== message) {
          changed = true;
        }
        return updated;
      });
      return changed ? next : messages;
    }

    case 'message.completed': {
      let changed = false;
      const next = messages.map((message) => {
        if (message.id !== event.messageId) {
          return message;
        }
        if (message.status === 'recalled') {
          return message;
        }
        const finalStatus = event.status ?? event.message?.status ?? 'sent';
        if (event.message) {
          changed = true;
          return {
            ...message,
            ...event.message,
            status: finalStatus,
          };
        }
        if (message.status === finalStatus) {
          return message;
        }
        changed = true;
        return {
          ...message,
          status: finalStatus,
        };
      });
      if (changed) {
        return next;
      }
      if (!event.message) {
        return messages;
      }
      const completedMessage: ChatMessage = {
        ...event.message,
        status: event.status ?? event.message.status ?? 'sent',
      };
      const matchIndex = messages.findIndex(
        (m) =>
          m.id === completedMessage.id ||
          (Boolean(completedMessage.opKey) &&
            m.opKey === completedMessage.opKey) ||
          (completedMessage.seq > 0 && m.seq === completedMessage.seq)
      );
      if (matchIndex >= 0) {
        const existing = messages[matchIndex];
        if (existing?.status === 'recalled') {
          return messages;
        }
        const replaced = messages.slice();
        replaced[matchIndex] = existing
          ? { ...existing, ...completedMessage }
          : completedMessage;
        return replaced.sort((a, b) => a.seq - b.seq);
      }
      return [...messages, completedMessage].sort((a, b) => a.seq - b.seq);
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
          parts: undefined,
          reasoning: undefined,
          attachments: [],
          status: 'recalled' as const,
        };
      });
      return changed ? next : messages;
    }

    case 'message.reaction': {
      let changed = false;
      const next = messages.map((message) => {
        if (message.seq !== event.seq) {
          return message;
        }
        changed = true;
        return {
          ...message,
          reactions: event.reactions,
        };
      });
      return changed ? next : messages;
    }

    case 'agent.thinking':
    case 'group.read':
    case 'group.updated':
    case 'group.dissolved':
    case 'agent.updated':
    case 'issue.created':
    case 'issue.updated':
    case 'issue.deleted':
    case 'issue.statuses.updated':
    case 'schedule.updated':
    case 'schedule.deleted':
    case 'contacts.updated':
    case 'workspace.member.joined':
    case 'workspace.member.removed':
    case 'stream.reconnected':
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

    case 'group.updated': {
      const exists = groups.some((group) => group.id === event.group.id);
      if (exists) {
        return groups.map((group) =>
          group.id === event.group.id ? event.group : group
        );
      }
      return [event.group, ...groups];
    }

    case 'group.dissolved': {
      return groups.filter((group) => group.id !== event.groupId);
    }

    case 'message.recalled': {
      let changed = false;
      const next = groups.map((group) => {
        if (group.id !== event.groupId || event.seq !== group.lastSeq) {
          return group;
        }
        changed = true;
        return {
          ...group,
          lastMessagePreview: '消息已撤回',
        };
      });
      return changed ? next : groups;
    }

    case 'issue.deleted': {
      return groups.filter(
        (group) =>
          (event.groupId ? group.id !== event.groupId : true) &&
          group.issueId !== event.issueId
      );
    }

    case 'message.delta':
    case 'message.part.delta':
    case 'message.completed':
    case 'message.reaction':
    case 'agent.updated':
    case 'issue.created':
    case 'issue.updated':
    case 'issue.statuses.updated':
    case 'schedule.updated':
    case 'schedule.deleted':
    case 'contacts.updated':
    case 'workspace.member.joined':
    case 'workspace.member.removed':
    case 'stream.reconnected':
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
