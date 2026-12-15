import { describe, expect, it } from 'vitest';
import { parseMessageCustomMetadata } from '@chatbot/chat-ui';
import type { ChatMessage } from '@chatbot/shared-util-domain';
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

    const indexedLike = convertChatMessageToThreadMessageLike(
      agentStreamingMessage,
      [],
      {
        messagesBySeq: new Map([[selfMessage.seq, selfMessage]]),
      }
    );
    expect(parseMessageCustomMetadata(indexedLike.metadata?.custom)?.replyTo).toEqual({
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

  it('evaluates mention and unread flags from viewingAgent perspective when observing an agent', () => {
    const viewingAgent =
      agentStreamingMessage.sender.kind === 'agent'
        ? agentStreamingMessage.sender
        : null;
    const mentionAgentMsg: ChatMessage = {
      ...teammateMessage,
      text: '麻烦 @Claude 架构师 看一下模块边界',
    };
    const mentionHumanMsg: ChatMessage = {
      ...teammateMessage,
      id: 'm-4',
      seq: 4,
      text: '@林深 下午过一下设计稿',
    };
    const agentSelfMentionMsg: ChatMessage = {
      ...agentStreamingMessage,
      status: 'sent',
      text: '@Claude 正在整理边界',
    };
    const all = [
      selfMessage,
      mentionAgentMsg,
      agentSelfMentionMsg,
      mentionHumanMsg,
    ];

    const mentionAgentLike = convertChatMessageToThreadMessageLike(
      mentionAgentMsg,
      all,
      {
        currentUser:
          selfMessage.sender.kind === 'human' ? selfMessage.sender : null,
        viewingAgent,
        unreadBoundarySeq: 1,
        unreadCount: 3,
      }
    );
    const mentionAgentMeta = parseMessageCustomMetadata(
      mentionAgentLike.metadata?.custom
    );
    expect(mentionAgentMeta?.mentionsSelf).toBe(true);
    expect(mentionAgentMeta?.isNewMessage).toBe(true);

    const mentionHumanLike = convertChatMessageToThreadMessageLike(
      mentionHumanMsg,
      all,
      {
        currentUser:
          selfMessage.sender.kind === 'human' ? selfMessage.sender : null,
        viewingAgent,
      }
    );
    expect(
      parseMessageCustomMetadata(mentionHumanLike.metadata?.custom)
        ?.mentionsSelf
    ).toBeUndefined();

    const agentOwnLike = convertChatMessageToThreadMessageLike(
      agentSelfMentionMsg,
      all,
      {
        currentUser:
          selfMessage.sender.kind === 'human' ? selfMessage.sender : null,
        viewingAgent,
        unreadBoundarySeq: 1,
        unreadCount: 3,
      }
    );
    const agentOwnMeta = parseMessageCustomMetadata(
      agentOwnLike.metadata?.custom
    );
    expect(agentOwnMeta?.mentionsSelf).toBeUndefined();
    expect(agentOwnMeta?.isNewMessage).toBeUndefined();
  });

  it('excludes system event rows from mention highlights and unread divider placement', () => {
    const sysEvent: ChatMessage = {
      id: 'sys-2',
      groupId: 'grp-1',
      seq: 1.5,
      opKey: 'sys-2',
      kind: 'system',
      sender: selfMessage.sender,
      text: '@林深 把这个群的协作方式设为：我来点名',
      attachments: [],
      createdAt: '2026-12-09T09:00:30.000Z',
      status: 'sent',
    };
    const all = [selfMessage, sysEvent, teammateMessage];

    const sysLike = convertChatMessageToThreadMessageLike(sysEvent, all, {
      currentUser:
        selfMessage.sender.kind === 'human' ? selfMessage.sender : null,
      unreadBoundarySeq: 1,
      unreadCount: 1,
    });
    const sysMeta = parseMessageCustomMetadata(sysLike.metadata?.custom);
    expect(sysMeta?.mentionsSelf).toBeUndefined();
    expect(sysMeta?.isNewMessage).toBeUndefined();
    expect(sysMeta?.unreadDividerCount).toBeUndefined();

    const realUnreadLike = convertChatMessageToThreadMessageLike(
      teammateMessage,
      all,
      {
        currentUser:
          selfMessage.sender.kind === 'human' ? selfMessage.sender : null,
        unreadBoundarySeq: 1,
        unreadCount: 1,
      }
    );
    const realUnreadMeta = parseMessageCustomMetadata(
      realUnreadLike.metadata?.custom
    );
    expect(realUnreadMeta?.unreadDividerCount).toBe(1);
  });

  it('maps structured message.parts (reasoning, tool-call with parsed args, text) and cancelled status accurately', () => {
    const structuredMsg: ChatMessage = {
      ...agentStreamingMessage,
      id: 'm-parts',
      seq: 12,
      status: 'cancelled',
      text: '部分结论已输出',
      reasoning: '核对工作空间上下文',
      parts: [
        { type: 'reasoning', text: '核对工作空间上下文' },
        {
          type: 'tool-call',
          toolCallId: 'tc-42',
          toolName: 'inspect_workspace_context',
          argsText: '{"workspaceId":"ws-default","groupId":"grp-1"}',
          result: '{"status":"ok","memberCount":4}',
          isError: false,
        },
        {
          type: 'tool-call',
          toolCallId: 'tc-43',
          toolName: 'run_check',
          argsText: '{"partial":',
          result: 'cancelled',
          isError: true,
        },
        { type: 'text', text: '部分结论已输出' },
      ],
    };

    const like = convertChatMessageToThreadMessageLike(structuredMsg, [
      selfMessage,
      structuredMsg,
    ]);

    expect(like.status).toEqual({ type: 'incomplete', reason: 'cancelled' });
    expect(like.content).toEqual([
      { type: 'reasoning', text: '核对工作空间上下文' },
      {
        type: 'tool-call',
        toolCallId: 'tc-42',
        toolName: 'inspect_workspace_context',
        argsText: '{"workspaceId":"ws-default","groupId":"grp-1"}',
        args: { workspaceId: 'ws-default', groupId: 'grp-1' },
        result: '{"status":"ok","memberCount":4}',
        isError: false,
      },
      {
        type: 'tool-call',
        toolCallId: 'tc-43',
        toolName: 'run_check',
        argsText: '{"partial":',
        args: {},
        result: 'cancelled',
        isError: true,
      },
      { type: 'text', text: '部分结论已输出' },
    ]);
  });

  it('excludes subagent child parts with parentCallId from assistant-ui content while preserving them on metadata.custom.chatMessage.parts', () => {
    const subagentMsg: ChatMessage = {
      ...agentStreamingMessage,
      id: 'm-subagent',
      seq: 13,
      status: 'sent',
      text: '主代理最终总结',
      reasoning: '主代理思考',
      parts: [
        { type: 'reasoning', text: '主代理思考' },
        {
          type: 'tool-call',
          toolCallId: 'tc-task-1',
          toolName: 'Task',
          argsText: '{"description":"explore codebase"}',
          result: 'done',
          isError: false,
        },
        {
          type: 'reasoning',
          text: '子代理内部思考',
          parentCallId: 'tc-task-1',
        },
        {
          type: 'tool-call',
          toolCallId: 'tc-child-read',
          toolName: 'Read',
          argsText: '{"path":"index.ts"}',
          result: 'export {}',
          isError: false,
          parentCallId: 'tc-task-1',
        },
        {
          type: 'text',
          text: '子代理中间输出',
          parentCallId: 'tc-task-1',
        },
        { type: 'text', text: '主代理最终总结' },
      ],
    };

    const like = convertChatMessageToThreadMessageLike(subagentMsg, [
      selfMessage,
      subagentMsg,
    ]);

    expect(like.content).toEqual([
      { type: 'reasoning', text: '主代理思考' },
      {
        type: 'tool-call',
        toolCallId: 'tc-task-1',
        toolName: 'Task',
        argsText: '{"description":"explore codebase"}',
        args: { description: 'explore codebase' },
        result: 'done',
        isError: false,
      },
      { type: 'text', text: '主代理最终总结' },
    ]);

    const parsedMeta = parseMessageCustomMetadata(like.metadata?.custom);
    expect(parsedMeta?.chatMessage.parts).toEqual(subagentMsg.parts);

    // When all parts are child parts: fallback to message.text if non-empty, or empty array while streaming
    const onlyChildStreaming: ChatMessage = {
      ...agentStreamingMessage,
      id: 'm-subagent-only-child-streaming',
      seq: 14,
      status: 'streaming',
      text: '',
      reasoning: undefined,
      parts: [
        { type: 'reasoning', text: '仅子代理思考', parentCallId: 'tc-task-1' },
      ],
    };
    const streamingLike = convertChatMessageToThreadMessageLike(
      onlyChildStreaming,
      [onlyChildStreaming]
    );
    expect(streamingLike.content).toEqual([]);

    const onlyChildWithText: ChatMessage = {
      ...onlyChildStreaming,
      id: 'm-subagent-only-child-text',
      seq: 15,
      status: 'sent',
      text: '兜底文本',
    };
    const fallbackLike = convertChatMessageToThreadMessageLike(
      onlyChildWithText,
      [onlyChildWithText]
    );
    expect(fallbackLike.content).toEqual([{ type: 'text', text: '兜底文本' }]);
  });

  it('defaults omitted tool-call results to empty string on terminal messages while keeping streaming tool calls pending', () => {
    const sentWithOmittedResult: ChatMessage = {
      ...agentStreamingMessage,
      id: 'm-sent-empty-tool',
      seq: 16,
      status: 'sent',
      text: '已写入文件',
      parts: [
        {
          type: 'tool-call',
          toolCallId: 'tc-write-1',
          toolName: 'write_file',
          argsText: '{"path":"notes.md"}',
        },
        { type: 'text', text: '已写入文件' },
      ],
    };

    const sentLike = convertChatMessageToThreadMessageLike(
      sentWithOmittedResult,
      [sentWithOmittedResult]
    );
    expect(sentLike.content).toEqual([
      {
        type: 'tool-call',
        toolCallId: 'tc-write-1',
        toolName: 'write_file',
        argsText: '{"path":"notes.md"}',
        args: { path: 'notes.md' },
        result: '',
      },
      { type: 'text', text: '已写入文件' },
    ]);

    const streamingWithPendingTool: ChatMessage = {
      ...agentStreamingMessage,
      id: 'm-streaming-pending-tool',
      seq: 17,
      status: 'streaming',
      text: '',
      parts: [
        {
          type: 'tool-call',
          toolCallId: 'tc-running-1',
          toolName: 'write_file',
          argsText: '{"path":"notes.md"}',
        },
      ],
    };

    const streamingLike = convertChatMessageToThreadMessageLike(
      streamingWithPendingTool,
      [streamingWithPendingTool]
    );
    expect(streamingLike.content).toEqual([
      {
        type: 'tool-call',
        toolCallId: 'tc-running-1',
        toolName: 'write_file',
        argsText: '{"path":"notes.md"}',
        args: { path: 'notes.md' },
      },
    ]);
    if (Array.isArray(streamingLike.content)) {
      expect(streamingLike.content[0]).not.toHaveProperty('result');
    }
  });

  it('handles orphan tool-call parts whose argsText or toolName were omitted in JSON', () => {
    const malformedMessage = {
      ...agentStreamingMessage,
      id: 'm-orphan-tool-result',
      seq: 118,
      status: 'sent' as const,
      text: 'done',
      parts: [
        {
          type: 'tool-call',
          toolCallId: 'call_orphan_1',
          result: 'ok',
        },
        {
          type: 'text',
        },
      ],
    } as unknown as ChatMessage;

    const converted = convertChatMessageToThreadMessageLike(malformedMessage, [
      malformedMessage,
    ]);
    expect(converted.content).toEqual([
      {
        type: 'tool-call',
        toolCallId: 'call_orphan_1',
        toolName: 'Tool',
        argsText: '',
        args: {},
        result: 'ok',
      },
      {
        type: 'text',
        text: '',
      },
    ]);
  });
});
