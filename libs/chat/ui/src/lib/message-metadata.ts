import type { ChatMessage } from '@chatbot/shared-util-domain';

export interface ReplyQuoteMetadata {
  readonly seq: number;
  readonly senderName: string;
  readonly excerpt: string;
}

export interface ChatMessageCustomMetadata {
  readonly chatMessage: ChatMessage;
  readonly replyTo?: ReplyQuoteMetadata;
  readonly mentionsSelf?: boolean;
  readonly isNewMessage?: boolean;
  readonly unreadDividerCount?: number;
}

export interface ChatMessageMetadataFlags {
  readonly mentionsSelf?: boolean;
  readonly isNewMessage?: boolean;
  readonly unreadDividerCount?: number;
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

  const mentionsSelf =
    typeof custom['mentionsSelf'] === 'boolean'
      ? custom['mentionsSelf']
      : undefined;
  const isNewMessage =
    typeof custom['isNewMessage'] === 'boolean'
      ? custom['isNewMessage']
      : undefined;
  const unreadDividerCount =
    typeof custom['unreadDividerCount'] === 'number' &&
    custom['unreadDividerCount'] > 0
      ? custom['unreadDividerCount']
      : undefined;

  return {
    chatMessage: rawMessage as unknown as ChatMessage,
    replyTo,
    mentionsSelf,
    isNewMessage,
    unreadDividerCount,
  };
}

export function buildMessageCustomMetadata(
  chatMessage: ChatMessage,
  replyTo?: ReplyQuoteMetadata,
  flags?: ChatMessageMetadataFlags
): Record<string, unknown> {
  return {
    chatMessage,
    ...(replyTo ? { replyTo } : {}),
    ...(flags?.mentionsSelf ? { mentionsSelf: true } : {}),
    ...(flags?.isNewMessage ? { isNewMessage: true } : {}),
    ...(flags?.unreadDividerCount && flags.unreadDividerCount > 0
      ? { unreadDividerCount: flags.unreadDividerCount }
      : {}),
  };
}
