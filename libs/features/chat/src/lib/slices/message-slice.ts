import {
  MAX_MESSAGE_ATTACHMENTS,
  applyRealtimeEventToGroups,
  applyRealtimeEventToMessages,
  type ChatGroup,
  type ChatMessage,
  type MessageAttachment,
  type RealtimeEvent,
  type Sender,
} from '@chatbot/shared-domain';
import { isMatchingSelfSender, revokeBlobUrl } from './store-helpers';
import type {
  ChatStoreSlice,
  ChatStoreState,
  MessageSlice,
} from './store-types';

let attachmentCounter = 1;
let systemMessageCounter = 1;

export function appendSystemMessage(
  messagesByGroup: Readonly<Record<string, readonly ChatMessage[]>>,
  groupId: string,
  text: string,
  actor: Sender | null
): Readonly<Record<string, readonly ChatMessage[]>> {
  const existing = messagesByGroup[groupId];
  if (!existing || !actor) {
    return messagesByGroup;
  }

  const maxSeq = existing.reduce(
    (max, item) => (item.seq > max ? item.seq : max),
    0
  );
  const nextSeq = Number((maxSeq + 0.001).toFixed(4));
  const id = `sys-${groupId}-${++systemMessageCounter}-${Date.now()}`;
  const systemMessage: ChatMessage = {
    id,
    groupId,
    seq: nextSeq,
    opKey: id,
    kind: 'system',
    sender: actor,
    text,
    attachments: [],
    createdAt: new Date().toISOString(),
    status: 'sent',
  };

  return {
    ...messagesByGroup,
    [groupId]: [...existing, systemMessage],
  };
}

export function applyRealtimeEvent(
  state: Pick<
    ChatStoreState,
    'currentUser' | 'availableAgents' | 'groups' | 'activeGroupId' | 'messagesByGroup'
  >,
  event: RealtimeEvent
): {
  readonly groups: readonly ChatGroup[];
  readonly messagesByGroup: Readonly<Record<string, readonly ChatMessage[]>>;
} {
  let normalizedEvent: RealtimeEvent = event;
  if (event.type === 'message.created') {
    if (
      state.currentUser &&
      isMatchingSelfSender(event.message.sender, state.currentUser)
    ) {
      normalizedEvent = {
        ...event,
        message: {
          ...event.message,
          sender: state.currentUser,
        },
      };
    } else if (event.message.sender.kind === 'agent') {
      const latestAgent = state.availableAgents.find(
        (agent) => agent.id === event.message.sender.id
      );
      if (latestAgent) {
        normalizedEvent = {
          ...event,
          message: {
            ...event.message,
            sender: {
              ...latestAgent,
              wakeState: event.message.sender.wakeState,
            },
          },
        };
      }
    }
  }

  const nextGroups = applyRealtimeEventToGroups(
    state.groups,
    normalizedEvent,
    state.activeGroupId
  );

  let nextMessagesByGroup = state.messagesByGroup;
  if (
    normalizedEvent.type === 'message.created' ||
    normalizedEvent.type === 'message.delta' ||
    normalizedEvent.type === 'message.completed' ||
    normalizedEvent.type === 'message.recalled'
  ) {
    const groupId =
      normalizedEvent.type === 'message.created'
        ? normalizedEvent.message.groupId
        : normalizedEvent.groupId;
    const currentMessages = state.messagesByGroup[groupId] ?? [];
    nextMessagesByGroup = {
      ...state.messagesByGroup,
      [groupId]: applyRealtimeEventToMessages(
        currentMessages,
        normalizedEvent
      ),
    };
  }

  return {
    groups: nextGroups,
    messagesByGroup: nextMessagesByGroup,
  };
}

export const createMessageSlice: ChatStoreSlice<MessageSlice> = (set, get) => ({
  messagesByGroup: {},
  unreadBoundaryByGroup: {},
  replyTargetByGroup: {},
  pendingAttachmentsByGroup: {},
  attachmentErrorByGroup: {},

  async sendMessage(groupId: string, text: string) {
    const trimmed = text.trim();
    const pendingAttachments = get().pendingAttachmentsByGroup[groupId] ?? [];
    if (!trimmed && pendingAttachments.length === 0) {
      return;
    }

    const replyTarget = get().replyTargetByGroup[groupId] ?? null;

    set((state) => ({
      replyTargetByGroup: {
        ...state.replyTargetByGroup,
        [groupId]: null,
      },
      unreadBoundaryByGroup: {
        ...state.unreadBoundaryByGroup,
        [groupId]: undefined,
      },
      pendingAttachmentsByGroup: {
        ...state.pendingAttachmentsByGroup,
        [groupId]: [],
      },
      attachmentErrorByGroup: {
        ...state.attachmentErrorByGroup,
        [groupId]: null,
      },
    }));

    await get().transport.sendMessage({
      groupId,
      text: trimmed,
      attachments: pendingAttachments,
      replyToSeq: replyTarget?.seq,
    });
  },

  async recallMessage(groupId: string, seq: number) {
    await get().transport.recallMessage(groupId, seq);
  },

  async cancelResponse(groupId: string) {
    await get().transport.cancelActiveResponse(groupId);
  },

  setReplyTarget(groupId: string, message: ChatMessage | null) {
    set((state) => ({
      replyTargetByGroup: {
        ...state.replyTargetByGroup,
        [groupId]: message,
      },
    }));
  },

  addPendingAttachments(
    groupId: string,
    files: FileList | readonly File[]
  ): string | null {
    const incoming = Array.from(files);
    if (incoming.length === 0) {
      return null;
    }

    const existing = get().pendingAttachmentsByGroup[groupId] ?? [];
    const remaining = Math.max(0, MAX_MESSAGE_ATTACHMENTS - existing.length);
    const exceeded = incoming.length > remaining;
    const accepted = incoming.slice(0, remaining);
    const errorMessage = exceeded
      ? `一条消息里的图片和文件加起来最多 ${MAX_MESSAGE_ATTACHMENTS} 个。`
      : null;

    const nextItems: MessageAttachment[] = accepted.map((file) => ({
      id: `att-local-${++attachmentCounter}-${Date.now()}`,
      name: file.name,
      mimeType: file.type || 'application/octet-stream',
      size: file.size,
      url:
        typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
          ? URL.createObjectURL(file)
          : '',
    }));

    set((state) => ({
      pendingAttachmentsByGroup: {
        ...state.pendingAttachmentsByGroup,
        [groupId]: [
          ...(state.pendingAttachmentsByGroup[groupId] ?? []),
          ...nextItems,
        ],
      },
      attachmentErrorByGroup: {
        ...state.attachmentErrorByGroup,
        [groupId]: errorMessage,
      },
    }));

    return errorMessage;
  },

  removePendingAttachment(groupId: string, id: string) {
    set((state) => {
      const current = state.pendingAttachmentsByGroup[groupId] ?? [];
      const removed = current.find((item) => item.id === id);
      if (removed) {
        revokeBlobUrl(removed.url);
      }
      return {
        pendingAttachmentsByGroup: {
          ...state.pendingAttachmentsByGroup,
          [groupId]: current.filter((item) => item.id !== id),
        },
        attachmentErrorByGroup: {
          ...state.attachmentErrorByGroup,
          [groupId]: null,
        },
      };
    });
  },
});
