import { create } from 'zustand';
import {
  domainEventBus,
  getChatTransport,
} from '@chatbot/shared-data-access-api';
import {
  MAX_MESSAGE_ATTACHMENTS,
  applyRealtimeEventToMessages,
  formatMessagePreview,
  isSelfSender,
  pickPreferredMessage,
  type AgentSender,
  type ChatMessage,
  type HumanSender,
  type MessageAttachment,
  type MessageReaction,
  type RealtimeEvent,
  type Sender,
  type UploadedFileResult,
} from '@chatbot/shared-util-domain';

export interface UnreadBoundarySnapshot {
  readonly readSeq: number;
  readonly count: number;
}

export const DEFAULT_MESSAGE_PAGE_LIMIT = 50;

export interface MessagePageMeta {
  readonly hasMore: boolean;
  readonly nextBeforeSeq: number | null;
}

export interface HydrateMessagesInput {
  readonly messagesByGroup: Readonly<Record<string, readonly ChatMessage[]>>;
  readonly activeGroupId?: string | null;
  readonly pageMetaByGroup?: Readonly<
    Record<string, MessagePageMeta | undefined>
  >;
  readonly unreadBoundaryByGroup?: Readonly<
    Record<string, UnreadBoundarySnapshot | undefined>
  >;
  readonly selfUser?: HumanSender | null;
  readonly agents?: readonly AgentSender[];
}

interface PendingUploadEntry {
  readonly promise: Promise<UploadedFileResult>;
  readonly previewUrl: string;
}

let attachmentCounter = 1;
let systemMessageCounter = 1;
const loadedHistoryGroupIds = new Set<string>();
const loadingHistoryGroupIds = new Set<string>();
let activeHistoryGroupId: string | null = null;
let knownSelfUser: HumanSender | null = null;
const knownAgentsById = new Map<string, AgentSender>();
const pendingUploadsById = new Map<string, PendingUploadEntry>();
const resolvedUploadsById = new Map<string, UploadedFileResult>();
const probedDimensionsById = new Map<
  string,
  { readonly width: number; readonly height: number }
>();
const cancelledAttachmentIds = new Set<string>();

function revokeBlobUrl(url?: string): void {
  if (
    url &&
    url.startsWith('blob:') &&
    typeof URL !== 'undefined' &&
    typeof URL.revokeObjectURL === 'function'
  ) {
    URL.revokeObjectURL(url);
  }
}

function probeImageDimensions(
  previewUrl: string,
  onLoaded: (width: number, height: number) => void
): void {
  if (
    !previewUrl ||
    typeof Image === 'undefined' ||
    typeof window === 'undefined'
  ) {
    return;
  }
  const img = new Image();
  img.onload = () => {
    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
      onLoaded(img.naturalWidth, img.naturalHeight);
    }
  };
  img.src = previewUrl;
}

function cleanupPendingAttachmentMeta(id: string): void {
  const pending = pendingUploadsById.get(id);
  if (pending) {
    revokeBlobUrl(pending.previewUrl);
    pendingUploadsById.delete(id);
  }
  resolvedUploadsById.delete(id);
  probedDimensionsById.delete(id);
}

function isMatchingSelfSender(sender: Sender, selfUser: HumanSender): boolean {
  return sender.kind === 'human' && sender.id === selfUser.id;
}

function isResolvedSelfSender(sender: Sender): boolean {
  if (knownSelfUser) {
    return isMatchingSelfSender(sender, knownSelfUser);
  }
  return isSelfSender(sender);
}

function normalizeSender(sender: Sender): Sender {
  if (knownSelfUser) {
    if (isMatchingSelfSender(sender, knownSelfUser)) {
      return knownSelfUser;
    }
    if (sender.kind === 'human' && sender.isSelf) {
      return { ...sender, isSelf: false };
    }
  }
  if (sender.kind === 'agent') {
    const latest = knownAgentsById.get(sender.id);
    if (latest) {
      return {
        ...latest,
        wakeState: sender.wakeState,
      };
    }
  }
  return sender;
}

function normalizeMessages(
  messages: readonly ChatMessage[]
): readonly ChatMessage[] {
  return messages.map((message) => {
    const nextSender = normalizeSender(message.sender);
    return nextSender === message.sender
      ? message
      : { ...message, sender: nextSender };
  });
}

function isSameMessage(a: ChatMessage, b: ChatMessage): boolean {
  return (
    a.id === b.id ||
    (Boolean(a.opKey) && a.opKey === b.opKey) ||
    (a.seq > 0 && a.seq === b.seq)
  );
}

export function mergeNormalizedMessages(
  base: readonly ChatMessage[],
  extra: readonly ChatMessage[]
): readonly ChatMessage[] {
  if (extra.length === 0) {
    return base.length <= 1 ? base : [...base].sort((a, b) => a.seq - b.seq);
  }
  const merged: ChatMessage[] = [...base];
  for (const candidate of extra) {
    const existingIndex = merged.findIndex((item) =>
      isSameMessage(item, candidate)
    );
    if (existingIndex < 0) {
      merged.push(candidate);
      continue;
    }
    const existing = merged[existingIndex];
    if (existing) {
      merged[existingIndex] = pickPreferredMessage(existing, candidate);
    }
  }
  merged.sort((a, b) => a.seq - b.seq);
  return merged;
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

export function applyReadReceiptToMessages(
  messages: readonly ChatMessage[],
  readSeq: number,
  readerId: string
): readonly ChatMessage[] {
  if (!readerId || messages.length === 0) {
    return messages;
  }
  let changed = false;
  const next = messages.map((message) => {
    if (message.seq > readSeq) {
      return message;
    }
    if (message.readByIds !== undefined) {
      if (message.readByIds.includes(readerId)) {
        return message;
      }
      changed = true;
      return {
        ...message,
        readByIds: [...message.readByIds, readerId],
      };
    }
    changed = true;
    const nextReadByIds =
      message.sender.id !== readerId
        ? [message.sender.id, readerId]
        : [readerId];
    return {
      ...message,
      readByIds: nextReadByIds,
    };
  });
  return changed ? next : messages;
}

const FALLBACK_SYSTEM_SENDER: HumanSender = {
  kind: 'human',
  id: 'system',
  name: '系统',
  isSelf: false,
};

export function appendSystemMessageToMap(
  messagesByGroup: Readonly<Record<string, readonly ChatMessage[]>>,
  groupId: string,
  text: string,
  actor?: Sender | null
): Readonly<Record<string, readonly ChatMessage[]>> {
  const existing = messagesByGroup[groupId];
  const resolvedActor = actor ?? knownSelfUser ?? FALLBACK_SYSTEM_SENDER;
  if (!existing) {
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
    sender: resolvedActor,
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

export function toggleMessageReactionList(
  reactions: readonly MessageReaction[] | undefined,
  emoji: string,
  actorId: string
): readonly MessageReaction[] {
  const current = reactions ?? [];
  const existing = current.find((item) => item.emoji === emoji);
  if (!existing) {
    return [...current, { emoji, memberIds: [actorId] }];
  }
  const hasActor = existing.memberIds.includes(actorId);
  const nextMemberIds = hasActor
    ? existing.memberIds.filter((id) => id !== actorId)
    : [...existing.memberIds, actorId];
  if (nextMemberIds.length === 0) {
    return current.filter((item) => item.emoji !== emoji);
  }
  return current.map((item) =>
    item.emoji === emoji ? { ...item, memberIds: nextMemberIds } : item
  );
}

export interface SendMessageOptions {
  readonly replyToSeq?: number;
  readonly includePendingAttachments?: boolean;
}

export interface MessageStoreState {
  readonly messagesByGroup: Readonly<Record<string, readonly ChatMessage[]>>;
  readonly hasMoreByGroup: Readonly<Record<string, boolean>>;
  readonly nextBeforeSeqByGroup: Readonly<Record<string, number | null>>;
  readonly loadingOlderByGroup: Readonly<Record<string, boolean>>;
  readonly unreadBoundaryByGroup: Readonly<
    Record<string, UnreadBoundarySnapshot | undefined>
  >;
  readonly replyTargetByGroup: Readonly<Record<string, ChatMessage | null>>;
  readonly composerDraftByGroup: Readonly<Record<string, string>>;
  readonly pendingAttachmentsByGroup: Readonly<
    Record<string, readonly MessageAttachment[]>
  >;
  readonly attachmentErrorByGroup: Readonly<Record<string, string | null>>;
  readonly thinkingAgentIdsByGroup: Readonly<Record<string, readonly string[]>>;
  readonly hydrateMessages: (input: HydrateMessagesInput) => void;
  readonly loadGroupMessages: (groupId: string) => Promise<void>;
  readonly loadOlderMessages: (groupId: string) => Promise<void>;
  readonly sendMessage: (
    groupId: string,
    text: string,
    options?: SendMessageOptions
  ) => Promise<void>;
  readonly recallMessage: (groupId: string, seq: number) => Promise<void>;
  readonly toggleReaction: (
    groupId: string,
    messageId: string,
    emoji: string,
    actorId: string
  ) => Promise<void>;
  readonly cancelResponse: (groupId: string) => Promise<void>;
  readonly resetGroupContext: (groupId: string) => Promise<ChatMessage | null>;
  readonly setReplyTarget: (
    groupId: string,
    message: ChatMessage | null
  ) => void;
  readonly setComposerDraft: (groupId: string, text: string) => void;
  readonly addPendingAttachments: (
    groupId: string,
    files: FileList | readonly File[]
  ) => string | null;
  readonly removePendingAttachment: (groupId: string, id: string) => void;
  readonly appendSystemMessage: (
    groupId: string,
    text: string,
    actor?: Sender | null
  ) => void;
  readonly invalidateHistoryForReconnect: (
    activeGroupId?: string | null
  ) => void;
  readonly clearStaleThinkingAgents: (groupId?: string) => void;
  readonly applyRealtimeEvent: (event: RealtimeEvent) => void;
  readonly resetMessageStore: () => void;
}

const INITIAL_STATE = {
  messagesByGroup: {} as Readonly<Record<string, readonly ChatMessage[]>>,
  hasMoreByGroup: {} as Readonly<Record<string, boolean>>,
  nextBeforeSeqByGroup: {} as Readonly<Record<string, number | null>>,
  loadingOlderByGroup: {} as Readonly<Record<string, boolean>>,
  unreadBoundaryByGroup: {} as Readonly<
    Record<string, UnreadBoundarySnapshot | undefined>
  >,
  replyTargetByGroup: {} as Readonly<Record<string, ChatMessage | null>>,
  composerDraftByGroup: {} as Readonly<Record<string, string>>,
  pendingAttachmentsByGroup: {} as Readonly<
    Record<string, readonly MessageAttachment[]>
  >,
  attachmentErrorByGroup: {} as Readonly<Record<string, string | null>>,
  thinkingAgentIdsByGroup: {} as Readonly<Record<string, readonly string[]>>,
};

export const useMessageStore = create<MessageStoreState>()((set, get) => ({
  ...INITIAL_STATE,

  hydrateMessages(input: HydrateMessagesInput) {
    ensureMessageStoreSubscriptions();
    if (input.selfUser !== undefined) {
      knownSelfUser = input.selfUser;
    }
    if (input.agents) {
      knownAgentsById.clear();
      for (const agent of input.agents) {
        knownAgentsById.set(agent.id, agent);
      }
    }

    loadedHistoryGroupIds.clear();
    loadingHistoryGroupIds.clear();
    const hydratedGroupIds = Object.keys(input.messagesByGroup);
    activeHistoryGroupId =
      input.activeGroupId !== undefined
        ? input.activeGroupId
        : (hydratedGroupIds[0] ?? null);
    const normalizedByGroup: Record<string, readonly ChatMessage[]> = {};
    const hasMoreByGroup: Record<string, boolean> = {};
    const nextBeforeSeqByGroup: Record<string, number | null> = {};
    for (const [groupId, messages] of Object.entries(input.messagesByGroup)) {
      normalizedByGroup[groupId] = normalizeMessages(messages);
      loadedHistoryGroupIds.add(groupId);
      const meta = input.pageMetaByGroup?.[groupId];
      hasMoreByGroup[groupId] = meta?.hasMore ?? false;
      nextBeforeSeqByGroup[groupId] = meta?.nextBeforeSeq ?? null;
    }

    set({
      messagesByGroup: normalizedByGroup,
      hasMoreByGroup,
      nextBeforeSeqByGroup,
      loadingOlderByGroup: {},
      unreadBoundaryByGroup: input.unreadBoundaryByGroup ?? {},
      replyTargetByGroup: {},
      composerDraftByGroup: {},
      pendingAttachmentsByGroup: {},
      attachmentErrorByGroup: {},
      thinkingAgentIdsByGroup: {},
    });
  },

  async loadGroupMessages(groupId: string) {
    if (
      loadedHistoryGroupIds.has(groupId) ||
      loadingHistoryGroupIds.has(groupId)
    ) {
      return;
    }
    loadingHistoryGroupIds.add(groupId);
    try {
      const transport = getChatTransport();
      let fetched: readonly ChatMessage[];
      let hasMore = false;
      let nextBeforeSeq: number | null = null;
      if (typeof transport.listMessagesPage === 'function') {
        const page = await transport.listMessagesPage(groupId, {
          limit: DEFAULT_MESSAGE_PAGE_LIMIT,
        });
        fetched = page.messages;
        hasMore = page.hasMore;
        nextBeforeSeq = page.nextBeforeSeq;
      } else {
        fetched = await transport.listMessages(groupId);
      }
      loadedHistoryGroupIds.add(groupId);
      set((state) => {
        const normalizedFetched = normalizeMessages(fetched);
        const existing = state.messagesByGroup[groupId] ?? [];
        return {
          messagesByGroup: {
            ...state.messagesByGroup,
            [groupId]: mergeNormalizedMessages(normalizedFetched, existing),
          },
          hasMoreByGroup: {
            ...state.hasMoreByGroup,
            [groupId]: hasMore,
          },
          nextBeforeSeqByGroup: {
            ...state.nextBeforeSeqByGroup,
            [groupId]: nextBeforeSeq,
          },
        };
      });
      get().clearStaleThinkingAgents(groupId);
    } finally {
      loadingHistoryGroupIds.delete(groupId);
    }
  },

  async loadOlderMessages(groupId: string) {
    const state = get();
    if (state.loadingOlderByGroup[groupId] || !state.hasMoreByGroup[groupId]) {
      return;
    }
    const transport = getChatTransport();
    if (typeof transport.listMessagesPage !== 'function') {
      return;
    }
    const existing = state.messagesByGroup[groupId] ?? [];
    const fallbackOldestSeq =
      existing.length > 0 && existing[0].seq > 0 ? existing[0].seq : null;
    const beforeSeq = state.nextBeforeSeqByGroup[groupId] ?? fallbackOldestSeq;
    if (!beforeSeq || beforeSeq <= 1) {
      set((prev) => ({
        hasMoreByGroup: { ...prev.hasMoreByGroup, [groupId]: false },
        nextBeforeSeqByGroup: { ...prev.nextBeforeSeqByGroup, [groupId]: null },
      }));
      return;
    }
    set((prev) => ({
      loadingOlderByGroup: { ...prev.loadingOlderByGroup, [groupId]: true },
    }));
    try {
      const page = await transport.listMessagesPage(groupId, {
        limit: DEFAULT_MESSAGE_PAGE_LIMIT,
        beforeSeq,
      });
      set((prev) => {
        const normalizedOlder = normalizeMessages(page.messages);
        const current = prev.messagesByGroup[groupId] ?? [];
        return {
          messagesByGroup: {
            ...prev.messagesByGroup,
            [groupId]: mergeNormalizedMessages(normalizedOlder, current),
          },
          hasMoreByGroup: {
            ...prev.hasMoreByGroup,
            [groupId]: page.hasMore,
          },
          nextBeforeSeqByGroup: {
            ...prev.nextBeforeSeqByGroup,
            [groupId]: page.nextBeforeSeq,
          },
          loadingOlderByGroup: {
            ...prev.loadingOlderByGroup,
            [groupId]: false,
          },
        };
      });
    } catch (error) {
      set((prev) => ({
        loadingOlderByGroup: { ...prev.loadingOlderByGroup, [groupId]: false },
      }));
      throw error;
    }
  },

  async sendMessage(
    groupId: string,
    text: string,
    options?: SendMessageOptions
  ) {
    const trimmed = text.trim();
    const includePendingAttachments =
      options?.includePendingAttachments ?? true;
    const hasExplicitReplyToSeq = options?.replyToSeq !== undefined;
    const pendingAttachments = includePendingAttachments
      ? (get().pendingAttachmentsByGroup[groupId] ?? [])
      : [];
    if (!trimmed && pendingAttachments.length === 0) {
      return;
    }

    if (
      pendingAttachments.length === 0 &&
      /^\/(?:new|reset)$/i.test(trimmed) &&
      getChatTransport().resetGroupContext
    ) {
      await get().resetGroupContext(groupId);
      return;
    }

    const replyTarget = hasExplicitReplyToSeq
      ? null
      : (get().replyTargetByGroup[groupId] ?? null);
    const replyToSeq = hasExplicitReplyToSeq
      ? options.replyToSeq
      : replyTarget?.seq;

    const resolvedAttachments: MessageAttachment[] = includePendingAttachments
      ? await Promise.all(
          pendingAttachments.map(async (att) => {
            const pendingUpload = pendingUploadsById.get(att.id);
            const alreadyResolved = resolvedUploadsById.get(att.id);
            const uploaded =
              alreadyResolved ??
              (pendingUpload ? await pendingUpload.promise : undefined);
            const dims = probedDimensionsById.get(att.id);
            const width = dims?.width ?? att.width;
            const height = dims?.height ?? att.height;

            if (!uploaded) {
              return width !== undefined && height !== undefined
                ? { ...att, width, height }
                : att;
            }

            if (
              pendingUpload?.previewUrl &&
              pendingUpload.previewUrl !== uploaded.url
            ) {
              revokeBlobUrl(pendingUpload.previewUrl);
            }

            return {
              id: uploaded.id || att.id,
              name: uploaded.name || att.name,
              mimeType: uploaded.mimeType || att.mimeType,
              size: uploaded.size,
              url: uploaded.url,
              ...(width !== undefined && height !== undefined
                ? { width, height }
                : {}),
            };
          })
        )
      : [];

    const sentAttachmentIds = new Set(pendingAttachments.map((att) => att.id));
    if (includePendingAttachments) {
      for (const att of pendingAttachments) {
        pendingUploadsById.delete(att.id);
        resolvedUploadsById.delete(att.id);
        probedDimensionsById.delete(att.id);
      }
    }

    set((state) => {
      const nextDrafts = { ...state.composerDraftByGroup };
      delete nextDrafts[groupId];
      return {
        composerDraftByGroup: nextDrafts,
        ...(hasExplicitReplyToSeq
          ? {}
          : {
              replyTargetByGroup: {
                ...state.replyTargetByGroup,
                [groupId]: null,
              },
            }),
        unreadBoundaryByGroup: {
          ...state.unreadBoundaryByGroup,
          [groupId]: undefined,
        },
        ...(includePendingAttachments
          ? {
              pendingAttachmentsByGroup: {
                ...state.pendingAttachmentsByGroup,
                [groupId]: (state.pendingAttachmentsByGroup[groupId] ?? []).filter(
                  (att) => !sentAttachmentIds.has(att.id)
                ),
              },
              attachmentErrorByGroup: {
                ...state.attachmentErrorByGroup,
                [groupId]: null,
              },
            }
          : {}),
      };
    });

    let sent: ChatMessage;
    try {
      sent = await getChatTransport().sendMessage({
        groupId,
        text: trimmed,
        attachments: resolvedAttachments,
        replyToSeq,
      });
    } catch (error) {
      set((state) => {
        const currentPending = state.pendingAttachmentsByGroup[groupId] ?? [];
        const currentIds = new Set(currentPending.map((att) => att.id));
        const restoredAttachments = includePendingAttachments
          ? [
              ...resolvedAttachments.filter((att) => !currentIds.has(att.id)),
              ...currentPending,
            ]
          : currentPending;
        return {
          ...(includePendingAttachments
            ? {
                pendingAttachmentsByGroup: {
                  ...state.pendingAttachmentsByGroup,
                  [groupId]: restoredAttachments,
                },
              }
            : {}),
          ...(!hasExplicitReplyToSeq &&
          replyTarget &&
          !state.replyTargetByGroup[groupId]
            ? {
                replyTargetByGroup: {
                  ...state.replyTargetByGroup,
                  [groupId]: replyTarget,
                },
              }
            : {}),
        };
      });
      throw error;
    }

    const alreadyRecorded = (get().messagesByGroup[groupId] ?? []).some(
      (message) => message.id === sent.id || message.opKey === sent.opKey
    );
    if (!alreadyRecorded) {
      get().applyRealtimeEvent({ type: 'message.created', message: sent });
    } else if (sent.seq > 1 && sent.kind !== 'system') {
      const normalizedSender = normalizeSender(sent.sender);
      if (isResolvedSelfSender(normalizedSender)) {
        set((state) => {
          const currentMessages = state.messagesByGroup[groupId];
          if (!currentMessages) {
            return state;
          }
          const updated = applyReadReceiptToMessages(
            currentMessages,
            sent.seq - 1,
            normalizedSender.id
          );
          if (updated === currentMessages) {
            return state;
          }
          return {
            messagesByGroup: {
              ...state.messagesByGroup,
              [groupId]: updated,
            },
          };
        });
      }
    }
  },

  async recallMessage(groupId: string, seq: number) {
    await getChatTransport().recallMessage(groupId, seq);
  },

  async toggleReaction(
    groupId: string,
    messageId: string,
    emoji: string,
    actorId: string
  ) {
    const currentList = get().messagesByGroup[groupId] ?? [];
    const target = currentList.find((message) => message.id === messageId);
    if (!target) {
      return;
    }

    const previousReactions = target.reactions;
    const optimisticReactions = toggleMessageReactionList(
      previousReactions,
      emoji,
      actorId
    );
    set((state) => {
      const list = state.messagesByGroup[groupId];
      if (!list) {
        return state;
      }
      return {
        messagesByGroup: {
          ...state.messagesByGroup,
          [groupId]: list.map((message) =>
            message.id === messageId
              ? { ...message, reactions: optimisticReactions }
              : message
          ),
        },
      };
    });

    try {
      const updated = await getChatTransport().toggleReaction(
        groupId,
        target.seq,
        emoji
      );
      if (updated.reactions !== undefined) {
        set((state) => {
          const list = state.messagesByGroup[groupId];
          if (!list) {
            return state;
          }
          return {
            messagesByGroup: {
              ...state.messagesByGroup,
              [groupId]: list.map((message) =>
                message.id === messageId || message.seq === target.seq
                  ? { ...message, reactions: updated.reactions }
                  : message
              ),
            },
          };
        });
      }
    } catch (error) {
      console.error('[message-store] toggleReaction failed:', error);
      set((state) => {
        const list = state.messagesByGroup[groupId];
        if (!list) {
          return state;
        }
        return {
          messagesByGroup: {
            ...state.messagesByGroup,
            [groupId]: list.map((message) =>
              message.id === messageId
                ? { ...message, reactions: previousReactions }
                : message
            ),
          },
        };
      });
    }
  },

  async cancelResponse(groupId: string) {
    try {
      await getChatTransport().cancelActiveResponse(groupId);
    } catch (error) {
      console.error('[message-store] cancelResponse failed:', error);
      const currentThinking = get().thinkingAgentIdsByGroup[groupId] ?? [];
      const currentMessages = get().messagesByGroup[groupId] ?? [];
      const streamingAgentIds = currentMessages
        .filter(
          (message) =>
            message.status === 'streaming' && message.sender.kind === 'agent'
        )
        .map((message) => message.sender.id);
      const agentIdsToClear = Array.from(
        new Set([...currentThinking, ...streamingAgentIds])
      );

      set((state) => {
        const list = state.messagesByGroup[groupId];
        const hasStreaming = list?.some(
          (message) => message.status === 'streaming'
        );
        const nextThinking = { ...state.thinkingAgentIdsByGroup };
        delete nextThinking[groupId];
        return {
          thinkingAgentIdsByGroup: nextThinking,
          ...(hasStreaming && list
            ? {
                messagesByGroup: {
                  ...state.messagesByGroup,
                  [groupId]: list.map((message) =>
                    message.status === 'streaming'
                      ? { ...message, status: 'cancelled' as const }
                      : message
                  ),
                },
              }
            : {}),
        };
      });

      for (const agentId of agentIdsToClear) {
        domainEventBus.emit({
          type: 'group.thinking',
          groupId,
          agentId,
          thinking: false,
        });
      }
    }
  },

  async resetGroupContext(groupId: string): Promise<ChatMessage | null> {
    const transport = getChatTransport();
    if (!transport.resetGroupContext) {
      return null;
    }
    const createdRaw = await transport.resetGroupContext(groupId);
    const created = normalizeMessages([createdRaw])[0] ?? createdRaw;
    set((state) => {
      const current = state.messagesByGroup[groupId] ?? [];
      const nextThinking = { ...state.thinkingAgentIdsByGroup };
      delete nextThinking[groupId];
      return {
        messagesByGroup: {
          ...state.messagesByGroup,
          [groupId]: mergeNormalizedMessages(current, [created]),
        },
        thinkingAgentIdsByGroup: nextThinking,
        replyTargetByGroup: {
          ...state.replyTargetByGroup,
          [groupId]: null,
        },
      };
    });
    return created;
  },

  setReplyTarget(groupId: string, message: ChatMessage | null) {
    set((state) => ({
      replyTargetByGroup: {
        ...state.replyTargetByGroup,
        [groupId]: message,
      },
    }));
  },

  setComposerDraft(groupId: string, text: string) {
    if (!groupId) {
      return;
    }
    set((state) => {
      const current = state.composerDraftByGroup[groupId] ?? '';
      if (current === text) {
        return state;
      }
      const next = { ...state.composerDraftByGroup };
      if (text.length === 0) {
        delete next[groupId];
      } else {
        next[groupId] = text;
      }
      return { composerDraftByGroup: next };
    });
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

    const acceptedEntries = accepted.map((file) => {
      const localId = `att-local-${++attachmentCounter}-${Date.now()}`;
      const previewUrl =
        typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
          ? URL.createObjectURL(file)
          : '';
      const item: MessageAttachment = {
        id: localId,
        name: file.name,
        mimeType: file.type || 'application/octet-stream',
        size: file.size,
        url: previewUrl,
      };
      return { file, item };
    });

    const nextItems: MessageAttachment[] = acceptedEntries.map((e) => e.item);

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

    const transport = getChatTransport();
    for (const { file, item } of acceptedEntries) {
      if (item.mimeType.startsWith('image/') && item.url) {
        probeImageDimensions(item.url, (width, height) => {
          if (cancelledAttachmentIds.has(item.id)) {
            return;
          }
          probedDimensionsById.set(item.id, { width, height });
          set((state) => {
            const list = state.pendingAttachmentsByGroup[groupId];
            if (!list || !list.some((att) => att.id === item.id)) {
              return state;
            }
            return {
              pendingAttachmentsByGroup: {
                ...state.pendingAttachmentsByGroup,
                [groupId]: list.map((att) =>
                  att.id === item.id ? { ...att, width, height } : att
                ),
              },
            };
          });
        });
      }

      const uploadPromise = transport.uploadFile(file).then(
        (uploaded) => {
          if (cancelledAttachmentIds.has(item.id)) {
            if (item.url && item.url !== uploaded.url) {
              revokeBlobUrl(item.url);
            }
            pendingUploadsById.delete(item.id);
            return uploaded;
          }
          resolvedUploadsById.set(item.id, uploaded);
          pendingUploadsById.delete(item.id);
          set((state) => {
            const list = state.pendingAttachmentsByGroup[groupId];
            if (!list || !list.some((att) => att.id === item.id)) {
              if (item.url && item.url !== uploaded.url) {
                revokeBlobUrl(item.url);
              }
              return state;
            }
            const dims = probedDimensionsById.get(item.id);
            return {
              pendingAttachmentsByGroup: {
                ...state.pendingAttachmentsByGroup,
                [groupId]: list.map((att) => {
                  if (att.id !== item.id) {
                    return att;
                  }
                  if (att.url && att.url !== uploaded.url) {
                    revokeBlobUrl(att.url);
                  }
                  return {
                    ...att,
                    name: uploaded.name || att.name,
                    mimeType: uploaded.mimeType || att.mimeType,
                    size: uploaded.size,
                    url: uploaded.url,
                    ...(dims ? { width: dims.width, height: dims.height } : {}),
                  };
                }),
              },
            };
          });
          return uploaded;
        },
        (error: unknown) => {
          cleanupPendingAttachmentMeta(item.id);
          if (!cancelledAttachmentIds.has(item.id)) {
            const detail =
              error instanceof Error && error.message
                ? `：${error.message}`
                : '，请稍后重试。';
            set((state) => {
              const current = state.pendingAttachmentsByGroup[groupId] ?? [];
              const failed = current.find((att) => att.id === item.id);
              if (failed) {
                revokeBlobUrl(failed.url);
              }
              return {
                pendingAttachmentsByGroup: {
                  ...state.pendingAttachmentsByGroup,
                  [groupId]: current.filter((att) => att.id !== item.id),
                },
                attachmentErrorByGroup: {
                  ...state.attachmentErrorByGroup,
                  [groupId]: `附件「${file.name}」上传失败${detail}`,
                },
              };
            });
          }
          throw error;
        }
      );

      void uploadPromise.catch(() => undefined);
      pendingUploadsById.set(item.id, {
        promise: uploadPromise,
        previewUrl: item.url,
      });
    }

    return errorMessage;
  },

  removePendingAttachment(groupId: string, id: string) {
    cancelledAttachmentIds.add(id);
    cleanupPendingAttachmentMeta(id);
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

  appendSystemMessage(groupId: string, text: string, actor?: Sender | null) {
    set((state) => ({
      messagesByGroup: appendSystemMessageToMap(
        state.messagesByGroup,
        groupId,
        text,
        actor
      ),
    }));
  },

  invalidateHistoryForReconnect(activeGroupId?: string | null) {
    const keepGroupId =
      activeGroupId !== undefined ? activeGroupId : activeHistoryGroupId;
    if (activeGroupId !== undefined) {
      activeHistoryGroupId = activeGroupId;
    }
    for (const groupId of [...loadedHistoryGroupIds]) {
      if (groupId !== keepGroupId) {
        loadedHistoryGroupIds.delete(groupId);
      }
    }
  },

  clearStaleThinkingAgents(targetGroupId?: string) {
    const cleared: Array<{
      readonly groupId: string;
      readonly agentId: string;
    }> = [];
    set((state) => {
      const groupIds =
        targetGroupId !== undefined
          ? [targetGroupId]
          : Object.keys(state.thinkingAgentIdsByGroup);
      let changed = false;
      const nextThinking = { ...state.thinkingAgentIdsByGroup };
      for (const groupId of groupIds) {
        const thinkingIds = state.thinkingAgentIdsByGroup[groupId];
        if (!thinkingIds || thinkingIds.length === 0) {
          continue;
        }
        const messages = state.messagesByGroup[groupId] ?? [];
        const activeStreamingAgentIds = new Set<string>();
        for (const message of messages) {
          if (
            message.status === 'streaming' &&
            message.sender.kind === 'agent'
          ) {
            activeStreamingAgentIds.add(message.sender.id);
          }
        }
        const remainingIds = thinkingIds.filter((agentId) => {
          if (activeStreamingAgentIds.has(agentId)) {
            return true;
          }
          cleared.push({ groupId, agentId });
          return false;
        });
        if (remainingIds.length !== thinkingIds.length) {
          changed = true;
          if (remainingIds.length === 0) {
            delete nextThinking[groupId];
          } else {
            nextThinking[groupId] = remainingIds;
          }
        }
      }
      return changed ? { thinkingAgentIdsByGroup: nextThinking } : state;
    });
    for (const entry of cleared) {
      domainEventBus.emit({
        type: 'group.thinking',
        groupId: entry.groupId,
        agentId: entry.agentId,
        thinking: false,
      });
    }
  },

  applyRealtimeEvent(event: RealtimeEvent) {
    if (event.type === 'stream.reconnected') {
      get().invalidateHistoryForReconnect();
      get().clearStaleThinkingAgents();
      return;
    }
    let normalizedEvent: RealtimeEvent = event;
    if (event.type === 'message.created') {
      const nextSender = normalizeSender(event.message.sender);
      if (nextSender !== event.message.sender) {
        normalizedEvent = {
          ...event,
          message: {
            ...event.message,
            sender: nextSender,
          },
        };
      }
    } else if (event.type === 'message.completed' && event.message) {
      const nextSender = normalizeSender(event.message.sender);
      if (nextSender !== event.message.sender) {
        normalizedEvent = {
          ...event,
          message: {
            ...event.message,
            sender: nextSender,
          },
        };
      }
    }

    if (
      normalizedEvent.type === 'message.created' ||
      normalizedEvent.type === 'message.delta' ||
      normalizedEvent.type === 'message.part.delta' ||
      normalizedEvent.type === 'message.completed' ||
      normalizedEvent.type === 'message.recalled' ||
      normalizedEvent.type === 'message.reaction'
    ) {
      const groupId =
        normalizedEvent.type === 'message.created'
          ? normalizedEvent.message.groupId
          : normalizedEvent.groupId;

      let updatedMessages: readonly ChatMessage[] = [];
      set((state) => {
        const currentMessages = state.messagesByGroup[groupId] ?? [];
        let eventToApply: RealtimeEvent = normalizedEvent;
        if (normalizedEvent.type === 'message.created') {
          const existing = currentMessages.find(
            (m) =>
              m.id === normalizedEvent.message.id ||
              m.opKey === normalizedEvent.message.opKey
          );
          if (existing?.readByIds) {
            const mergedReadByIds = mergeReadByIds(
              existing.readByIds,
              normalizedEvent.message.readByIds
            );
            eventToApply = {
              ...normalizedEvent,
              message: {
                ...normalizedEvent.message,
                readByIds: mergedReadByIds,
              },
            };
          }
        } else if (
          normalizedEvent.type === 'message.completed' &&
          normalizedEvent.message
        ) {
          const existing = currentMessages.find(
            (m) => m.id === normalizedEvent.messageId
          );
          if (existing?.readByIds) {
            const mergedReadByIds = mergeReadByIds(
              existing.readByIds,
              normalizedEvent.message.readByIds
            );
            eventToApply = {
              ...normalizedEvent,
              message: {
                ...normalizedEvent.message,
                readByIds: mergedReadByIds,
              },
            };
          }
        }
        updatedMessages = applyRealtimeEventToMessages(
          currentMessages,
          eventToApply
        );
        if (
          normalizedEvent.type === 'message.created' &&
          normalizedEvent.message.kind !== 'system' &&
          normalizedEvent.message.seq > 1 &&
          isResolvedSelfSender(normalizedEvent.message.sender)
        ) {
          updatedMessages = applyReadReceiptToMessages(
            updatedMessages,
            normalizedEvent.message.seq - 1,
            normalizedEvent.message.sender.id
          );
        }
        return {
          messagesByGroup: {
            ...state.messagesByGroup,
            [groupId]: updatedMessages,
          },
        };
      });

      if (normalizedEvent.type === 'message.created') {
        const msg = normalizedEvent.message;
        const isSelfAuthor = isResolvedSelfSender(msg.sender);
        const isSystem = msg.kind === 'system';
        const isStreaming = msg.status === 'streaming';
        domainEventBus.emit({
          type: 'group.activity',
          groupId: msg.groupId,
          preview: formatMessagePreview(msg),
          updatedAt: msg.createdAt,
          ...(isStreaming ? {} : { seq: msg.seq }),
          incrementUnread: !isSelfAuthor && !isSystem && !isStreaming,
          markRead: isSelfAuthor && !isSystem,
        });
      } else if (normalizedEvent.type === 'message.completed') {
        const targetMsg =
          updatedMessages.find((m) => m.id === normalizedEvent.messageId) ??
          normalizedEvent.message;
        if (targetMsg) {
          const isSelfAuthor = isResolvedSelfSender(targetMsg.sender);
          const isSystem = targetMsg.kind === 'system';
          const isEmptyCancelled =
            (normalizedEvent.status === 'cancelled' ||
              targetMsg.status === 'cancelled') &&
            targetMsg.text.trim().length === 0 &&
            (targetMsg.attachments?.length ?? 0) === 0;
          domainEventBus.emit({
            type: 'group.activity',
            groupId,
            preview: formatMessagePreview(targetMsg),
            updatedAt: targetMsg.createdAt,
            seq: targetMsg.seq,
            incrementUnread: !isSelfAuthor && !isSystem && !isEmptyCancelled,
            markRead: false,
            completed: true,
          });
        }
      } else if (
        normalizedEvent.type === 'message.delta' ||
        normalizedEvent.type === 'message.part.delta'
      ) {
        const targetMsg = updatedMessages.find(
          (m) => m.id === normalizedEvent.messageId
        );
        if (targetMsg) {
          domainEventBus.emit({
            type: 'group.activity',
            groupId,
            preview: formatMessagePreview(targetMsg),
            updatedAt: targetMsg.createdAt,
            ...(targetMsg.status === 'streaming' ? {} : { seq: targetMsg.seq }),
            incrementUnread: false,
            markRead: false,
          });
        }
      } else if (normalizedEvent.type === 'message.recalled') {
        const targetMsg = updatedMessages.find(
          (m) => m.seq === normalizedEvent.seq
        );
        if (
          targetMsg &&
          updatedMessages.every((m) => m.seq <= targetMsg.seq)
        ) {
          domainEventBus.emit({
            type: 'group.activity',
            groupId,
            preview: formatMessagePreview(targetMsg),
            updatedAt: targetMsg.createdAt,
            seq: targetMsg.seq,
            incrementUnread: false,
            markRead: false,
          });
        }
      }
      return;
    }

    if (normalizedEvent.type === 'agent.thinking') {
      set((state) => {
        const current =
          state.thinkingAgentIdsByGroup[normalizedEvent.groupId] ?? [];
        const nextIds = normalizedEvent.thinking
          ? current.includes(normalizedEvent.agentId)
            ? current
            : [...current, normalizedEvent.agentId]
          : current.filter((id) => id !== normalizedEvent.agentId);
        if (nextIds === current) {
          return state;
        }
        const nextThinking = { ...state.thinkingAgentIdsByGroup };
        if (nextIds.length === 0) {
          delete nextThinking[normalizedEvent.groupId];
        } else {
          nextThinking[normalizedEvent.groupId] = nextIds;
        }
        return { thinkingAgentIdsByGroup: nextThinking };
      });
      domainEventBus.emit({
        type: 'group.thinking',
        groupId: normalizedEvent.groupId,
        agentId: normalizedEvent.agentId,
        thinking: normalizedEvent.thinking,
      });
      return;
    }

    if (normalizedEvent.type === 'group.read') {
      const effectiveReaderId = normalizedEvent.readerId ?? knownSelfUser?.id;
      if (effectiveReaderId) {
        set((state) => {
          const currentMessages = state.messagesByGroup[normalizedEvent.groupId];
          if (!currentMessages) {
            return state;
          }
          const updatedMessages = applyReadReceiptToMessages(
            currentMessages,
            normalizedEvent.readSeq,
            effectiveReaderId
          );
          if (updatedMessages === currentMessages) {
            return state;
          }
          return {
            messagesByGroup: {
              ...state.messagesByGroup,
              [normalizedEvent.groupId]: updatedMessages,
            },
          };
        });
      }

      const isSelfRead =
        !normalizedEvent.readerId ||
        !knownSelfUser ||
        normalizedEvent.readerId === knownSelfUser.id;
      if (isSelfRead) {
        domainEventBus.emit({
          type: 'message.read-sync',
          groupId: normalizedEvent.groupId,
          readSeq: normalizedEvent.readSeq,
        });
      }
    }
  },

  resetMessageStore() {
    knownSelfUser = null;
    knownAgentsById.clear();
    for (const entry of pendingUploadsById.values()) {
      revokeBlobUrl(entry.previewUrl);
    }
    loadedHistoryGroupIds.clear();
    loadingHistoryGroupIds.clear();
    activeHistoryGroupId = null;
    pendingUploadsById.clear();
    resolvedUploadsById.clear();
    probedDimensionsById.clear();
    cancelledAttachmentIds.clear();
    set({ ...INITIAL_STATE });
  },
}));

let unsubscribeMessageBus: (() => void) | null = null;

export function ensureMessageStoreSubscriptions(): void {
  if (unsubscribeMessageBus) {
    return;
  }
  unsubscribeMessageBus = domainEventBus.subscribe((event) => {
    switch (event.type) {
      case 'system.notice': {
        if (event.message) {
          useMessageStore.getState().applyRealtimeEvent({
            type: 'message.created',
            message: event.message,
          });
        } else {
          useMessageStore
            .getState()
            .appendSystemMessage(event.groupId, event.text, event.actor);
        }
        break;
      }

      case 'group.selected': {
        activeHistoryGroupId = event.groupId;
        if (event.unreadCount > 0) {
          useMessageStore.setState((state) => ({
            unreadBoundaryByGroup: {
              ...state.unreadBoundaryByGroup,
              [event.groupId]: {
                readSeq: event.prevReadSeq,
                count: event.unreadCount,
              },
            },
          }));
        }
        if (!loadedHistoryGroupIds.has(event.groupId)) {
          void useMessageStore.getState().loadGroupMessages(event.groupId);
        }
        break;
      }

      case 'group.created': {
        loadedHistoryGroupIds.add(event.group.id);
        useMessageStore.setState((state) => ({
          messagesByGroup: {
            ...state.messagesByGroup,
            [event.group.id]: mergeNormalizedMessages(
              normalizeMessages(event.initialMessages ?? []),
              state.messagesByGroup[event.group.id] ?? []
            ),
          },
        }));
        break;
      }

      case 'group.joined': {
        loadedHistoryGroupIds.add(event.group.id);
        useMessageStore.setState((state) => ({
          messagesByGroup: {
            ...state.messagesByGroup,
            [event.group.id]: mergeNormalizedMessages(
              normalizeMessages(event.messages),
              state.messagesByGroup[event.group.id] ?? []
            ),
          },
        }));
        break;
      }

      case 'group.removed': {
        loadedHistoryGroupIds.delete(event.groupId);
        loadingHistoryGroupIds.delete(event.groupId);
        if (activeHistoryGroupId === event.groupId) {
          activeHistoryGroupId = null;
        }
        useMessageStore.setState((state) => {
          const nextMessages = { ...state.messagesByGroup };
          const nextUnread = { ...state.unreadBoundaryByGroup };
          const nextReply = { ...state.replyTargetByGroup };
          const nextDrafts = { ...state.composerDraftByGroup };
          const nextPending = { ...state.pendingAttachmentsByGroup };
          const nextErrors = { ...state.attachmentErrorByGroup };
          const nextThinking = { ...state.thinkingAgentIdsByGroup };

          for (const att of nextPending[event.groupId] ?? []) {
            cancelledAttachmentIds.add(att.id);
            cleanupPendingAttachmentMeta(att.id);
            revokeBlobUrl(att.url);
          }

          delete nextMessages[event.groupId];
          delete nextUnread[event.groupId];
          delete nextReply[event.groupId];
          delete nextDrafts[event.groupId];
          delete nextPending[event.groupId];
          delete nextErrors[event.groupId];
          delete nextThinking[event.groupId];

          return {
            messagesByGroup: nextMessages,
            unreadBoundaryByGroup: nextUnread,
            replyTargetByGroup: nextReply,
            composerDraftByGroup: nextDrafts,
            pendingAttachmentsByGroup: nextPending,
            attachmentErrorByGroup: nextErrors,
            thinkingAgentIdsByGroup: nextThinking,
          };
        });
        break;
      }

      case 'user.updated': {
        knownSelfUser = event.user;
        useMessageStore.setState((state) => {
          const nextMessagesByGroup: Record<string, readonly ChatMessage[]> = {};
          for (const [groupId, messages] of Object.entries(
            state.messagesByGroup
          )) {
            nextMessagesByGroup[groupId] = messages.map((message) =>
              isMatchingSelfSender(message.sender, event.user)
                ? { ...message, sender: event.user }
                : message
            );
          }
          return { messagesByGroup: nextMessagesByGroup };
        });
        break;
      }

      case 'agent.updated': {
        knownAgentsById.set(event.agent.id, event.agent);
        useMessageStore.setState((state) => {
          const nextMessagesByGroup: Record<string, readonly ChatMessage[]> = {};
          for (const [groupId, messages] of Object.entries(
            state.messagesByGroup
          )) {
            nextMessagesByGroup[groupId] = messages.map((message) =>
              message.sender.kind === 'agent' &&
              message.sender.id === event.agent.id
                ? {
                    ...message,
                    sender: {
                      ...event.agent,
                      wakeState: message.sender.wakeState,
                    },
                  }
                : message
            );
          }
          return { messagesByGroup: nextMessagesByGroup };
        });
        break;
      }

      default:
        break;
    }
  });
}

domainEventBus.onReset(() => {
  unsubscribeMessageBus = null;
});

ensureMessageStoreSubscriptions();

export function resetMessageStore(): void {
  useMessageStore.getState().resetMessageStore();
}
