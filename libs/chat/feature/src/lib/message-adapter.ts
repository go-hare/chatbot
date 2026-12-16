import type {
  MessageStatus as AssistantMessageStatus,
  ThreadMessageLike,
} from '@assistant-ui/react';
import {
  buildMessageCustomMetadata,
  isSubagentToolName,
  type ChatMessageMetadataFlags,
  type ReplyQuoteMetadata,
} from '@chatbot/chat-ui';
import {
  doesMessageMentionAgent,
  doesMessageMentionHuman,
  isSelfSender,
  type AgentSender,
  type ChatMessage,
  type HumanSender,
} from '@chatbot/shared-util-domain';

export interface ConvertMessageOptions {
  readonly currentUser?: HumanSender | null;
  readonly viewingAgent?: AgentSender | null;
  readonly unreadBoundarySeq?: number;
  readonly unreadCount?: number;
  readonly firstUnreadSeq?: number;
  readonly messagesBySeq?: ReadonlyMap<number, ChatMessage>;
}

export function findFirstUnreadSeq(
  messages: readonly ChatMessage[],
  unreadBoundarySeq?: number,
  unreadCount = 0
): number | undefined {
  if (unreadBoundarySeq === undefined || unreadCount <= 0) {
    return undefined;
  }
  return messages.find(
    (item) =>
      item.seq > unreadBoundarySeq &&
      item.status !== 'recalled' &&
      item.kind !== 'system'
  )?.seq;
}

function mapMessageStatus(
  status: ChatMessage['status']
): AssistantMessageStatus {
  switch (status) {
    case 'streaming':
    case 'sending':
      return { type: 'running' };
    case 'cancelled':
      return { type: 'incomplete', reason: 'cancelled' };
    case 'error':
      return { type: 'incomplete', reason: 'error' };
    case 'sent':
    case 'recalled':
      return { type: 'complete', reason: 'stop' };
  }
}

type ReadonlyJsonValue =
  | string
  | number
  | boolean
  | null
  | readonly ReadonlyJsonValue[]
  | { readonly [key: string]: ReadonlyJsonValue };

type ReadonlyJsonObject = { readonly [key: string]: ReadonlyJsonValue };

function parseToolArgsObject(argsText?: string): ReadonlyJsonObject {
  const trimmed = typeof argsText === 'string' ? argsText.trim() : '';
  if (!trimmed) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      !Array.isArray(parsed)
    ) {
      return parsed as ReadonlyJsonObject;
    }
  } catch {
    // Partial JSON while streaming tool args; assistant-ui still receives raw argsText.
  }
  return {};
}

function buildReplyQuote(
  message: ChatMessage,
  allMessages: readonly ChatMessage[],
  messagesBySeq?: ReadonlyMap<number, ChatMessage>
): ReplyQuoteMetadata | undefined {
  if (message.replyToSeq === undefined) {
    return undefined;
  }
  const target = messagesBySeq
    ? messagesBySeq.get(message.replyToSeq)
    : allMessages.find((item) => item.seq === message.replyToSeq);
  if (!target) {
    return undefined;
  }
  const firstAttachment = target.attachments[0];
  const excerpt =
    target.status === 'recalled'
      ? '原消息已撤回'
      : target.text.replace(/\s+/g, ' ').trim().slice(0, 72) ||
        (firstAttachment
          ? firstAttachment.mimeType.startsWith('image/')
            ? '[图片]'
            : `[文件] ${firstAttachment.name}`
          : '');
  return {
    seq: target.seq,
    senderName: target.sender.name,
    excerpt,
  };
}

export function convertChatMessageToThreadMessageLike(
  message: ChatMessage,
  allMessages: readonly ChatMessage[],
  options?: ConvertMessageOptions
): ThreadMessageLike {
  const isSystem = message.kind === 'system';
  const role: ThreadMessageLike['role'] =
    !isSystem && isSelfSender(message.sender) ? 'user' : 'assistant';

  const parts: Array<
    | { readonly type: 'reasoning'; readonly text: string }
    | {
        readonly type: 'tool-call';
        readonly toolCallId: string;
        readonly toolName: string;
        readonly args: ReadonlyJsonObject;
        readonly argsText: string;
        readonly result?: unknown;
        readonly isError?: boolean;
      }
    | { readonly type: 'text'; readonly text: string }
  > = [];

  const isMessageCompleted = message.status === 'sent';
  const isMessageCancelled = message.status === 'cancelled';
  const isMessageError = message.status === 'error';

  if (
    !isSystem &&
    role === 'assistant' &&
    message.status !== 'recalled' &&
    message.parts &&
    message.parts.length > 0
  ) {
    const renderedSubagentParentIds = new Set<string>();
    for (const part of message.parts) {
      if (
        part.type === 'tool-call' &&
        !part.parentCallId &&
        typeof part.toolCallId === 'string' &&
        part.toolCallId.length > 0 &&
        isSubagentToolName(part.toolName)
      ) {
        renderedSubagentParentIds.add(part.toolCallId);
      }
    }

    for (const part of message.parts) {
      if (
        part.parentCallId &&
        renderedSubagentParentIds.has(part.parentCallId)
      ) {
        continue;
      }
      if (part.type === 'reasoning') {
        parts.push({ type: 'reasoning', text: typeof part.text === 'string' ? part.text : '' });
      } else if (part.type === 'tool-call') {
        const safeArgsText = typeof part.argsText === 'string' ? part.argsText : '';
        const safeToolName = typeof part.toolName === 'string' && part.toolName ? part.toolName : 'Tool';
        const safeToolCallId = typeof part.toolCallId === 'string' ? part.toolCallId : '';
        const hasRecordedResult = part.result !== undefined;
        let resolvedResult: string | undefined;
        let resolvedIsError: boolean | undefined = part.isError;

        if (hasRecordedResult) {
          resolvedResult = part.result;
        } else if (isMessageCancelled) {
          resolvedResult = '已中断';
          resolvedIsError = true;
        } else if (isMessageError) {
          resolvedResult = '执行中断';
          resolvedIsError = true;
        } else if (isMessageCompleted) {
          resolvedResult = '';
        }

        parts.push({
          type: 'tool-call',
          toolCallId: safeToolCallId,
          toolName: safeToolName,
          argsText: safeArgsText,
          args: parseToolArgsObject(safeArgsText),
          ...(resolvedResult !== undefined ? { result: resolvedResult } : {}),
          ...(resolvedIsError !== undefined ? { isError: resolvedIsError } : {}),
        });
      } else if (part.type === 'text') {
        parts.push({ type: 'text', text: typeof part.text === 'string' ? part.text : '' });
      }
    }
    if (parts.length === 0 && message.text) {
      parts.push({ type: 'text', text: message.text });
    }
  } else {
    if (
      !isSystem &&
      role === 'assistant' &&
      message.reasoning &&
      message.status !== 'recalled'
    ) {
      parts.push({ type: 'reasoning', text: message.reasoning });
    }

    parts.push({
      type: 'text',
      text: message.status === 'recalled' ? '' : message.text,
    });
  }

  const replyTo = isSystem
    ? undefined
    : buildReplyQuote(message, allMessages, options?.messagesBySeq);
  const unreadBoundarySeq = options?.unreadBoundarySeq;
  const unreadCount = options?.unreadCount ?? 0;

  const firstUnreadSeq =
    options && 'firstUnreadSeq' in options
      ? options.firstUnreadSeq
      : findFirstUnreadSeq(allMessages, unreadBoundarySeq, unreadCount);

  const viewingAgent = options?.viewingAgent ?? null;
  const isViewerSender = viewingAgent
    ? message.sender.id === viewingAgent.id
    : isSelfSender(message.sender);

  const flags: ChatMessageMetadataFlags = isSystem
    ? {}
    : {
        mentionsSelf:
          !isViewerSender &&
          message.status !== 'recalled' &&
          (viewingAgent
            ? doesMessageMentionAgent(message.text, viewingAgent)
            : doesMessageMentionHuman(
                message.text,
                options?.currentUser ?? null
              )),
        isNewMessage:
          unreadBoundarySeq !== undefined &&
          unreadCount > 0 &&
          !isViewerSender &&
          message.seq > unreadBoundarySeq,
        unreadDividerCount:
          firstUnreadSeq !== undefined && message.seq === firstUnreadSeq
            ? unreadCount
            : undefined,
      };

  return {
    id: message.id,
    role,
    content: parts,
    createdAt: new Date(message.createdAt),
    status: role === 'assistant' ? mapMessageStatus(message.status) : undefined,
    metadata: {
      custom: buildMessageCustomMetadata(message, replyTo, flags),
    },
  };
}
