import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@chatbot/shared-util-domain';
import {
  buildMessageCustomMetadata,
  parseMessageCustomMetadata,
} from './message-metadata';

describe('message metadata boundary parser', () => {
  const sampleMessage: ChatMessage = {
    id: 'm-1',
    groupId: 'grp-1',
    seq: 4,
    opKey: 'op-4',
    sender: {
      kind: 'agent',
      id: 'agent-claude',
      name: 'Claude 架构师',
      platform: 'Anthropic',
      badge: 'Claude',
      wakeState: 'online',
    },
    text: '结构边界已验证',
    attachments: [],
    createdAt: '2026-12-09T09:00:00.000Z',
    status: 'sent',
  };

  it('round-trips message, reply quote, and IM highlight flags safely', () => {
    const encoded = buildMessageCustomMetadata(
      sampleMessage,
      {
        seq: 3,
        senderName: '林深',
        excerpt: '请帮我核对边界',
      },
      {
        mentionsSelf: true,
        isNewMessage: true,
        unreadDividerCount: 2,
      }
    );

    const decoded = parseMessageCustomMetadata(encoded);
    expect(decoded?.chatMessage.id).toBe('m-1');
    expect(decoded?.replyTo).toEqual({
      seq: 3,
      senderName: '林深',
      excerpt: '请帮我核对边界',
    });
    expect(decoded?.mentionsSelf).toBe(true);
    expect(decoded?.isNewMessage).toBe(true);
    expect(decoded?.unreadDividerCount).toBe(2);
  });

  it('rejects malformed or missing custom metadata without throwing', () => {
    expect(parseMessageCustomMetadata(undefined)).toBeNull();
    expect(parseMessageCustomMetadata({ chatMessage: 'invalid' })).toBeNull();
  });
});
