import type { ChatMessage } from '@chatbot/shared-domain';

export interface ReplyQuoteMetadata {
  readonly seq: number;
  readonly senderName: string;
  readonly excerpt: string;
}

export interface ChatMessageCustomMetadata {
  readonly chatMessage: ChatMessage;
  readonly replyTo?: ReplyQuoteMetadata;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function parseMessageCustomMetadata(
  custom: Record<string, unknown> | undefined
): ChatMessageCustomMetadata | null {
  if (!custom || !isRecord(custom['chatMessage'])) {
    return null;
  }

  const rawMessage = custom['chatMessage'];
  if (
    typeof rawMessage['id'] !== 'string' ||
    typeof rawMessage['groupId'] !== 'string' ||
    typeof rawMessage['seq'] !== 'number' ||
    !isRecord(rawMessage['sender'])
  ) {
    return null;
  }

  const rawReply = custom['replyTo'];
  let replyTo: ReplyQuoteMetadata | undefined;
  if (
    isRecord(rawReply) &&
    typeof rawReply['seq'] === 'number' &&
    typeof rawReply['senderName'] === 'string' &&
    typeof rawReply['excerpt'] === 'string'
  ) {
    replyTo = {
      seq: rawReply['seq'],
      senderName: rawReply['senderName'],
      excerpt: rawReply['excerpt'],
    };
  }

  return {
    chatMessage: rawMessage as unknown as ChatMessage,
    replyTo,
  };
}

export function buildMessageCustomMetadata(
  chatMessage: ChatMessage,
  replyTo?: ReplyQuoteMetadata
): Record<string, unknown> {
  return {
    chatMessage,
    ...(replyTo ? { replyTo } : {}),
  };
}
