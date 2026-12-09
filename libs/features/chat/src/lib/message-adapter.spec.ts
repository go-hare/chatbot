import { describe, expect, it } from 'vitest';
import { parseMessageCustomMetadata } from '@chatbot/chat-ui';
import type { ChatMessage } from '@chatbot/shared-domain';
import { convertChatMessageToThreadMessageLike } from './message-adapter';

const selfMessage: ChatMessage = {
  id: 'm-1',
  groupId: 'grp-1',
  seq: 1,
  opKey: 'op-1',
  sender: {
    kind: 'human',
    id: 'human-self',
    name: '林深',
    isSelf: true,
  },
  text: '请评审一下前端模块边界',
  attachments: [],
  createdAt: '2026-12-09T09:00:00.000Z',
  status: 'sent',
};

const teammateMessage: ChatMessage = {
  id: 'm-2',
  groupId: 'grp-1',
  seq: 2,
  opKey: 'op-2',
  sender: {
    kind: 'human',
    id: 'human-yun',
    name: '周云',
  },
  text: '我补充一下交互稿链接',
  attachments: [],
  createdAt: '2026-12-09T09:01:00.000Z',
  status: 'sent',
};

const agentStreamingMessage: ChatMessage = {
  id: 'm-3',
  groupId: 'grp-1',
  seq: 3,
  opKey: 'op-3',
  sender: {
    kind: 'agent',
    id: 'agent-claude',
    name: 'Claude 架构师',
    platform: 'Anthropic',
    badge: 'Claude',
    wakeState: 'thinking',
  },
  reasoning: '核对 Nx depConstraints 配置',
  text: '正在生成架构建议…',
  attachments: [],
  replyToSeq: 1,
  createdAt: '2026-12-09T09:02:00.000Z',
  status: 'streaming',
};

describe('convertChatMessageToThreadMessageLike', () => {
  it('maps self human messages to user role and other humans + agents to assistant role', () => {
    const all = [selfMessage, teammateMessage, agentStreamingMessage];

    const selfLike = convertChatMessageToThreadMessageLike(selfMessage, all);
    expect(selfLike.role).toBe('user');

    const teammateLike = convertChatMessageToThreadMessageLike(
      teammateMessage,
      all
    );
    expect(teammateLike.role).toBe('assistant');

    const agentLike = convertChatMessageToThreadMessageLike(
      agentStreamingMessage,
      all
    );
    expect(agentLike.role).toBe('assistant');
    expect(agentLike.status).toEqual({ type: 'running' });
  });

  it('includes reasoning part and resolves reply quote in metadata.custom', () => {
    const all = [selfMessage, agentStreamingMessage];
    const agentLike = convertChatMessageToThreadMessageLike(
      agentStreamingMessage,
      all
    );

    expect(Array.isArray(agentLike.content)).toBe(true);
    if (Array.isArray(agentLike.content)) {
      expect(agentLike.content).toEqual([
        { type: 'reasoning', text: '核对 Nx depConstraints 配置' },
        { type: 'text', text: '正在生成架构建议…' },
      ]);
    }

    const parsed = parseMessageCustomMetadata(agentLike.metadata?.custom);
    expect(parsed?.chatMessage.sender.id).toBe('agent-claude');
    expect(parsed?.replyTo).toEqual({
      seq: 1,
      senderName: '林深',
      excerpt: '请评审一下前端模块边界',
    });
  });

  it('clears content parts when a message is recalled', () => {
    const recalled: ChatMessage = {
      ...agentStreamingMessage,
      status: 'recalled',
      text: '',
      reasoning: undefined,
    };
    const like = convertChatMessageToThreadMessageLike(recalled, [recalled]);
    expect(like.status).toEqual({ type: 'complete', reason: 'stop' });
    expect(like.content).toEqual([{ type: 'text', text: '' }]);
  });
});
