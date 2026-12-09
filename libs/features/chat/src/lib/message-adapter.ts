import type {
  MessageStatus as AssistantMessageStatus,
  ThreadMessageLike,
} from '@assistant-ui/react';
import {
  buildMessageCustomMetadata,
  type ReplyQuoteMetadata,
} from '@chatbot/chat-ui';
import { isSelfSender, type ChatMessage } from '@chatbot/shared-domain';

function mapMessageStatus(
  status: ChatMessage['status']
): AssistantMessageStatus {
  switch (status) {
    case 'streaming':
    case 'sending':
      return { type: 'running' };
    case 'error':
      return { type: 'incomplete', reason: 'error' };
    case 'sent':
    case 'recalled':
      return { type: 'complete', reason: 'stop' };
  }
}

function buildReplyQuote(
  message: ChatMessage,
  allMessages: readonly ChatMessage[]
): ReplyQuoteMetadata | undefined {
  if (message.replyToSeq === undefined) {
    return undefined;
  }
  const target = allMessages.find((item) => item.seq === message.replyToSeq);
  if (!target) {
    return undefined;
  }
  const excerpt =
    target.status === 'recalled'
      ? '原消息已撤回'
      : target.text.replace(/\s+/g, ' ').trim().slice(0, 72);
  return {
    seq: target.seq,
    senderName: target.sender.name,
    excerpt,
  };
}

export function convertChatMessageToThreadMessageLike(
  message: ChatMessage,
  allMessages: readonly ChatMessage[]
): ThreadMessageLike {
  const role: ThreadMessageLike['role'] = isSelfSender(message.sender)
    ? 'user'
    : 'assistant';

  const parts: Array<
    | { readonly type: 'reasoning'; readonly text: string }
    | { readonly type: 'text'; readonly text: string }
  > = [];

  if (role === 'assistant' && message.reasoning && message.status !== 'recalled') {
    parts.push({ type: 'reasoning', text: message.reasoning });
  }

  parts.push({
    type: 'text',
    text: message.status === 'recalled' ? '' : message.text,
  });

  const replyTo = buildReplyQuote(message, allMessages);

  return {
    id: message.id,
    role,
    content: parts,
    createdAt: new Date(message.createdAt),
    status: role === 'assistant' ? mapMessageStatus(message.status) : undefined,
    metadata: {
      custom: buildMessageCustomMetadata(message, replyTo),
    },
  };
}
