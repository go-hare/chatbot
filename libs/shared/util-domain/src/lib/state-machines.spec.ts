import { describe, expect, it } from 'vitest';
import { resolveAgentPlatformMeta } from './agent-platform-catalog';
import type { ChatGroup, ChatMessage, Sender } from './models';
import {
  applyRealtimeEventToGroups,
  applyRealtimeEventToMessages,
  canRecallMessage,
  doesMessageMentionAgent,
  extractMentionedAgentIds,
  formatByteSize,
  formatMessagePreview,
  formatWakeModeLabel,
  resolveAgentWakeMode,
  resolveCollabRoleLabel,
  transitionAgentWakeState,
  wakeStateForMode,
} from './state-machines';

const selfUser: Sender = {
  kind: 'human',
  id: 'u-self',
  name: '林深',
  isSelf: true,
};

const claudeAgent: Sender = {
  kind: 'agent',
  id: 'agent-claude',
  name: 'Claude 架构师',
  platform: 'Anthropic',
  badge: 'Claude',
  wakeState: 'online',
};

const cursorAgent: Sender = {
  kind: 'agent',
  id: 'agent-cursor',
  name: 'Cursor 工程师',
  platform: 'Cursor',
  badge: 'Cursor',
  wakeState: 'online',
};

const sampleGroup: ChatGroup = {
  id: 'grp-1',
  name: '产品评审',
  topic: '讨论架构',
  unreadCount: 0,
  lastSeq: 1,
  readSeq: 1,
  members: [selfUser, claudeAgent, cursorAgent],
  updatedAt: '2026-12-09T09:00:00.000Z',
};

describe('domain state machines', () => {
  it('extracts mentioned agent IDs by display name, first token, or badge', () => {
    expect(
      extractMentionedAgentIds('请 @Claude 看一下边界，顺便 @Cursor 评估构建', [
        selfUser,
        claudeAgent,
        cursorAgent,
      ])
    ).toEqual(['agent-claude', 'agent-cursor']);

    expect(
      extractMentionedAgentIds('没有任何人被提及', [selfUser, claudeAgent])
    ).toEqual([]);

    expect(
      doesMessageMentionAgent('请 @Claude 架构师 检查下', claudeAgent)
    ).toBe(true);
    expect(doesMessageMentionAgent('请 @claude 检查下', claudeAgent)).toBe(
      true
    );
    expect(doesMessageMentionAgent('请 @Cursor 检查下', claudeAgent)).toBe(
      false
    );
    expect(doesMessageMentionAgent('请 @Claude 检查下', null)).toBe(false);
  });

  it('applies streaming message deltas, completion, and recall idempotently', () => {
    const initial: ChatMessage = {
      id: 'msg-1',
      groupId: 'grp-1',
      seq: 2,
      opKey: 'op-2',
      sender: claudeAgent,
      text: '',
      attachments: [],
      createdAt: '2026-12-09T09:05:00.000Z',
      status: 'streaming',
    };

    const created = applyRealtimeEventToMessages([], {
      type: 'message.created',
      message: initial,
    });
    expect(created).toHaveLength(1);

    // Duplicate opKey replaces instead of duplicating
    const deduplicated = applyRealtimeEventToMessages(created, {
      type: 'message.created',
      message: { ...initial, text: '首段' },
    });
    expect(deduplicated).toHaveLength(1);
    expect(deduplicated[0]?.text).toBe('首段');

    const withDelta = applyRealtimeEventToMessages(deduplicated, {
      type: 'message.delta',
      groupId: 'grp-1',
      messageId: 'msg-1',
      reasoningDelta: '分析边界中...',
      textDelta: '结论如下',
    });
    expect(withDelta[0]?.reasoning).toBe('分析边界中...');
    expect(withDelta[0]?.text).toBe('首段结论如下');
    expect(withDelta[0]?.status).toBe('streaming');

    const completed = applyRealtimeEventToMessages(withDelta, {
      type: 'message.completed',
      groupId: 'grp-1',
      messageId: 'msg-1',
    });
    expect(completed[0]?.status).toBe('sent');

    const recalled = applyRealtimeEventToMessages(completed, {
      type: 'message.recalled',
      groupId: 'grp-1',
      seq: 2,
    });
    expect(recalled[0]?.status).toBe('recalled');
    expect(recalled[0]?.text).toBe('');
    expect(recalled[0]?.attachments).toEqual([]);
  });

  it('tracks group unread counts and agent wake state transitions', () => {
    const incomingMsg: ChatMessage = {
      id: 'msg-2',
      groupId: 'grp-1',
      seq: 2,
      opKey: 'op-2',
      sender: claudeAgent,
      text: '收到',
      attachments: [],
      createdAt: '2026-12-09T09:10:00.000Z',
      status: 'sent',
    };

    const afterBackgroundMsg = applyRealtimeEventToGroups(
      [sampleGroup],
      { type: 'message.created', message: incomingMsg },
      'grp-other'
    );
    expect(afterBackgroundMsg[0]?.unreadCount).toBe(1);
    expect(afterBackgroundMsg[0]?.lastSeq).toBe(2);

    const afterRead = applyRealtimeEventToGroups(
      afterBackgroundMsg,
      { type: 'group.read', groupId: 'grp-1', readSeq: 2 },
      'grp-1'
    );
    expect(afterRead[0]?.unreadCount).toBe(0);

    const afterThinking = applyRealtimeEventToGroups(
      afterRead,
      {
        type: 'agent.thinking',
        groupId: 'grp-1',
        agentId: 'agent-claude',
        thinking: true,
      },
      'grp-1'
    );
    const updatedClaude = afterThinking[0]?.members.find(
      (m) => m.id === 'agent-claude'
    );
    expect(updatedClaude?.kind === 'agent' && updatedClaude.wakeState).toBe(
      'thinking'
    );
  });

  it('enforces recall permission and wake state invariants', () => {
    const selfMsg: ChatMessage = {
      id: 'm-self',
      groupId: 'grp-1',
      seq: 3,
      opKey: 'op-3',
      sender: selfUser,
      text: 'hello',
      attachments: [],
      createdAt: '2026-12-09T09:10:00.000Z',
      status: 'sent',
    };
    const agentMsg: ChatMessage = {
      ...selfMsg,
      id: 'm-agent',
      sender: claudeAgent,
    };

    expect(canRecallMessage(selfMsg)).toBe(true);
    expect(canRecallMessage({ ...selfMsg, status: 'recalled' })).toBe(false);
    expect(canRecallMessage(agentMsg)).toBe(false);
    expect(transitionAgentWakeState('offline', true)).toBe('offline');
    expect(transitionAgentWakeState('online', true)).toBe('thinking');
    expect(transitionAgentWakeState('thinking', false)).toBe('online');
    expect(wakeStateForMode({ kind: 'oncall' })).toBe('online');
    expect(wakeStateForMode({ kind: 'checkin', intervalMinutes: 30 })).toBe(
      'fallback'
    );
    expect(wakeStateForMode({ kind: 'paused' })).toBe('offline');
    expect(formatWakeModeLabel({ kind: 'oncall' })).toBe('随时待命');
    expect(formatWakeModeLabel({ kind: 'checkin', intervalMinutes: 15 })).toBe(
      '每 15 分钟巡检'
    );
    expect(formatWakeModeLabel({ kind: 'paused' })).toBe('已暂停');
    expect(resolveAgentWakeMode({ wakeState: 'fallback' })).toEqual({
      kind: 'checkin',
      intervalMinutes: 15,
    });
    expect(formatByteSize(512)).toBe('512 B');
    expect(formatByteSize(2048)).toBe('2.0 KB');
  });

  it('resolves collab role labels and treats system rows as non-recallable raw previews', () => {
    expect(
      resolveCollabRoleLabel('agent-claude', {
        mode: 'lead',
        leadAgentId: 'agent-claude',
      })
    ).toBe('管家');
    expect(
      resolveCollabRoleLabel('agent-cursor', {
        mode: 'lead',
        leadAgentId: 'agent-claude',
      })
    ).toBeNull();
    expect(
      resolveCollabRoleLabel('agent-claude', {
        mode: 'pair',
        doerAgentId: 'agent-claude',
        checkerAgentId: 'agent-cursor',
      })
    ).toBe('做');
    expect(
      resolveCollabRoleLabel('agent-cursor', {
        mode: 'pair',
        doerAgentId: 'agent-claude',
        checkerAgentId: 'agent-cursor',
      })
    ).toBe('审');
    expect(
      resolveCollabRoleLabel('agent-claude', { mode: 'only' })
    ).toBeNull();

    const sysMsg: ChatMessage = {
      id: 'sys-1',
      groupId: 'grp-1',
      seq: 0,
      opKey: 'sys-1',
      kind: 'system',
      sender: selfUser,
      text: '林深 创建了群聊',
      attachments: [],
      createdAt: '2026-12-09T09:00:00.000Z',
      status: 'sent',
    };
    expect(canRecallMessage(sysMsg)).toBe(false);
    expect(formatMessagePreview(sysMsg)).toBe('林深 创建了群聊');
  });

  it('streams structured message.part.delta events and preserves cancelled completion status', () => {
    const shell: ChatMessage = {
      id: 'msg-parts-1',
      groupId: 'grp-1',
      seq: 10,
      opKey: 'op-10',
      sender: claudeAgent,
      text: '',
      attachments: [],
      createdAt: '2026-12-09T10:00:00.000Z',
      status: 'streaming',
    };

    let msgs = applyRealtimeEventToMessages([], {
      type: 'message.created',
      message: shell,
    });
    msgs = applyRealtimeEventToMessages(msgs, {
      type: 'message.part.delta',
      groupId: 'grp-1',
      messageId: 'msg-parts-1',
      partType: 'reasoning',
      delta: '先检查上下文，',
    });
    msgs = applyRealtimeEventToMessages(msgs, {
      type: 'message.part.delta',
      groupId: 'grp-1',
      messageId: 'msg-parts-1',
      partType: 'reasoning',
      delta: '再调用工具。',
    });
    msgs = applyRealtimeEventToMessages(msgs, {
      type: 'message.part.delta',
      groupId: 'grp-1',
      messageId: 'msg-parts-1',
      partType: 'tool-call-start',
      toolCallId: 'tc-1',
      toolName: 'inspect_workspace_context',
      argsText: '{"groupId":',
    });
    msgs = applyRealtimeEventToMessages(msgs, {
      type: 'message.part.delta',
      groupId: 'grp-1',
      messageId: 'msg-parts-1',
      partType: 'tool-call-delta',
      toolCallId: 'tc-1',
      delta: '"grp-1"}',
    });
    msgs = applyRealtimeEventToMessages(msgs, {
      type: 'message.part.delta',
      groupId: 'grp-1',
      messageId: 'msg-parts-1',
      partType: 'tool-call-result',
      toolCallId: 'tc-1',
      result: '{"status":"ok"}',
      isError: false,
    });
    msgs = applyRealtimeEventToMessages(msgs, {
      type: 'message.part.delta',
      groupId: 'grp-1',
      messageId: 'msg-parts-1',
      partType: 'text',
      delta: '已完成核查。',
    });

    expect(msgs[0]?.reasoning).toBe('先检查上下文，再调用工具。');
    expect(msgs[0]?.text).toBe('已完成核查。');
    expect(msgs[0]?.parts).toEqual([
      { type: 'reasoning', text: '先检查上下文，再调用工具。' },
      {
        type: 'tool-call',
        toolCallId: 'tc-1',
        toolName: 'inspect_workspace_context',
        argsText: '{"groupId":"grp-1"}',
        result: '{"status":"ok"}',
        isError: false,
      },
      { type: 'text', text: '已完成核查。' },
    ]);

    const cancelled = applyRealtimeEventToMessages(msgs, {
      type: 'message.completed',
      groupId: 'grp-1',
      messageId: 'msg-parts-1',
      status: 'cancelled',
    });
    expect(cancelled[0]?.status).toBe('cancelled');
  });

  it('isolates subagent parentCallId deltas from top-level text/reasoning and preserves parentCallId on tool results', () => {
    const shell: ChatMessage = {
      id: 'msg-sub-1',
      groupId: 'grp-1',
      seq: 11,
      opKey: 'op-11',
      sender: claudeAgent,
      text: '',
      attachments: [],
      createdAt: '2026-12-09T10:05:00.000Z',
      status: 'streaming',
    };

    let msgs = applyRealtimeEventToMessages([], {
      type: 'message.created',
      message: shell,
    });
    msgs = applyRealtimeEventToMessages(msgs, {
      type: 'message.part.delta',
      groupId: 'grp-1',
      messageId: 'msg-sub-1',
      partType: 'reasoning',
      delta: '主线程思考',
    });
    msgs = applyRealtimeEventToMessages(msgs, {
      type: 'message.part.delta',
      groupId: 'grp-1',
      messageId: 'msg-sub-1',
      partType: 'reasoning',
      delta: '子代理A思考1',
      parentCallId: 'tc-sub-a',
    });
    msgs = applyRealtimeEventToMessages(msgs, {
      type: 'message.part.delta',
      groupId: 'grp-1',
      messageId: 'msg-sub-1',
      partType: 'reasoning',
      delta: '子代理A思考2',
      parentCallId: 'tc-sub-a',
    });
    msgs = applyRealtimeEventToMessages(msgs, {
      type: 'message.part.delta',
      groupId: 'grp-1',
      messageId: 'msg-sub-1',
      partType: 'reasoning',
      delta: '子代理B思考',
      parentCallId: 'tc-sub-b',
    });
    msgs = applyRealtimeEventToMessages(msgs, {
      type: 'message.part.delta',
      groupId: 'grp-1',
      messageId: 'msg-sub-1',
      partType: 'tool-call-start',
      toolCallId: 'tc-child-1',
      toolName: 'read_file',
      argsText: '{"path":',
      parentCallId: 'tc-sub-a',
    });
    msgs = applyRealtimeEventToMessages(msgs, {
      type: 'message.part.delta',
      groupId: 'grp-1',
      messageId: 'msg-sub-1',
      partType: 'tool-call-delta',
      toolCallId: 'tc-child-1',
      delta: '"foo.ts"}',
    });
    msgs = applyRealtimeEventToMessages(msgs, {
      type: 'message.part.delta',
      groupId: 'grp-1',
      messageId: 'msg-sub-1',
      partType: 'tool-call-result',
      toolCallId: 'tc-child-1',
      result: 'file-contents',
      isError: false,
    });
    msgs = applyRealtimeEventToMessages(msgs, {
      type: 'message.part.delta',
      groupId: 'grp-1',
      messageId: 'msg-sub-1',
      partType: 'text',
      delta: '子代理A输出',
      parentCallId: 'tc-sub-a',
    });
    msgs = applyRealtimeEventToMessages(msgs, {
      type: 'message.part.delta',
      groupId: 'grp-1',
      messageId: 'msg-sub-1',
      partType: 'text',
      delta: '主线程结论',
    });

    expect(msgs[0]?.reasoning).toBe('主线程思考');
    expect(msgs[0]?.text).toBe('主线程结论');
    expect(msgs[0]?.parts).toEqual([
      { type: 'reasoning', text: '主线程思考' },
      {
        type: 'reasoning',
        text: '子代理A思考1子代理A思考2',
        parentCallId: 'tc-sub-a',
      },
      { type: 'reasoning', text: '子代理B思考', parentCallId: 'tc-sub-b' },
      {
        type: 'tool-call',
        toolCallId: 'tc-child-1',
        toolName: 'read_file',
        argsText: '{"path":"foo.ts"}',
        result: 'file-contents',
        isError: false,
        parentCallId: 'tc-sub-a',
      },
      { type: 'text', text: '子代理A输出', parentCallId: 'tc-sub-a' },
      { type: 'text', text: '主线程结论' },
    ]);
  });

  it('normalizes omitted tool-call-result payloads to empty string so completed tools do not remain pending', () => {
    const shell: ChatMessage = {
      id: 'msg-empty-result',
      groupId: 'grp-1',
      seq: 12,
      opKey: 'op-12',
      sender: claudeAgent,
      text: '',
      attachments: [],
      createdAt: '2026-12-09T10:10:00.000Z',
      status: 'streaming',
    };

    let msgs = applyRealtimeEventToMessages([], {
      type: 'message.created',
      message: shell,
    });
    msgs = applyRealtimeEventToMessages(msgs, {
      type: 'message.part.delta',
      groupId: 'grp-1',
      messageId: 'msg-empty-result',
      partType: 'tool-call-start',
      toolCallId: 'tc-write',
      toolName: 'write_file',
      argsText: '{"path":"a.txt"}',
    });
    msgs = applyRealtimeEventToMessages(msgs, {
      type: 'message.part.delta',
      groupId: 'grp-1',
      messageId: 'msg-empty-result',
      partType: 'tool-call-result',
      toolCallId: 'tc-write',
      result: undefined,
      isError: false,
    });
    msgs = applyRealtimeEventToMessages(msgs, {
      type: 'message.part.delta',
      groupId: 'grp-1',
      messageId: 'msg-empty-result',
      partType: 'tool-call-result',
      toolCallId: 'tc-orphan',
      toolName: 'edit_file',
      result: undefined,
      isError: false,
    });

    expect(msgs[0]?.parts).toEqual([
      {
        type: 'tool-call',
        toolCallId: 'tc-write',
        toolName: 'write_file',
        argsText: '{"path":"a.txt"}',
        result: '',
        isError: false,
      },
      {
        type: 'tool-call',
        toolCallId: 'tc-orphan',
        toolName: 'edit_file',
        argsText: '',
        result: '',
        isError: false,
      },
    ]);
  });

  it('removes dissolved group on group.dissolved and updates lastMessagePreview when latest message is recalled', () => {
    const otherGroup: ChatGroup = {
      ...sampleGroup,
      id: 'grp-2',
      name: '保留群',
      lastSeq: 5,
      readSeq: 5,
      lastMessagePreview: 'Claude: 最新回复',
    };

    const afterDissolve = applyRealtimeEventToGroups(
      [sampleGroup, otherGroup],
      { type: 'group.dissolved', workspaceId: 'ws-1', groupId: 'grp-1' },
      'grp-1'
    );
    expect(afterDissolve.map((g) => g.id)).toEqual(['grp-2']);

    // Recalling an older seq leaves lastMessagePreview untouched
    const afterOlderRecall = applyRealtimeEventToGroups(
      afterDissolve,
      { type: 'message.recalled', groupId: 'grp-2', seq: 3 },
      'grp-2'
    );
    expect(afterOlderRecall[0]?.lastMessagePreview).toBe('Claude: 最新回复');

    // Recalling the latest seq updates lastMessagePreview to 消息已撤回
    const afterLatestRecall = applyRealtimeEventToGroups(
      afterDissolve,
      { type: 'message.recalled', groupId: 'grp-2', seq: 5 },
      'grp-2'
    );
    expect(afterLatestRecall[0]?.lastMessagePreview).toBe('消息已撤回');

    // group.dissolved is a no-op for message lists
    expect(
      applyRealtimeEventToMessages([], {
        type: 'group.dissolved',
        groupId: 'grp-1',
      })
    ).toEqual([]);
  });

  it('upserts event.message on message.completed when message.created was missed or overwritten', () => {
    const opening: ChatMessage = {
      id: 'msg-open-1',
      groupId: 'grp-1',
      seq: 1,
      opKey: 'op-open-1',
      sender: selfUser,
      text: '任务开场消息',
      attachments: [],
      createdAt: '2026-12-14T03:00:00.000Z',
      status: 'sent',
    };
    const completedReply: ChatMessage = {
      id: 'msg-reply-2',
      groupId: 'grp-1',
      seq: 2,
      opKey: 'op-reply-2',
      sender: claudeAgent,
      text: '已完成分析。',
      attachments: [],
      createdAt: '2026-12-14T03:00:05.000Z',
      status: 'streaming',
    };

    const afterUpsert = applyRealtimeEventToMessages([opening], {
      type: 'message.completed',
      groupId: 'grp-1',
      messageId: 'msg-reply-2',
      status: 'sent',
      message: completedReply,
    });
    expect(afterUpsert.map((m) => m.seq)).toEqual([1, 2]);
    expect(afterUpsert[1]?.id).toBe('msg-reply-2');
    expect(afterUpsert[1]?.text).toBe('已完成分析。');
    expect(afterUpsert[1]?.status).toBe('sent');

    // Without event.message, missing messageId remains a no-op
    const unchanged = applyRealtimeEventToMessages([opening], {
      type: 'message.completed',
      groupId: 'grp-1',
      messageId: 'msg-nonexistent',
    });
    expect(unchanged).toEqual([opening]);

    // Deduplicates by opKey/seq when upserting a message whose id differs
    const deduped = applyRealtimeEventToMessages(afterUpsert, {
      type: 'message.completed',
      groupId: 'grp-1',
      messageId: 'msg-reply-2-alt',
      status: 'cancelled',
      message: {
        ...completedReply,
        id: 'msg-reply-2-alt',
        text: '已更新内容',
      },
    });
    expect(deduped).toHaveLength(2);
    expect(deduped[1]?.status).toBe('cancelled');
    expect(deduped[1]?.text).toBe('已更新内容');
  });

  it('prevents late message.delta and message.part.delta from resurrecting terminal messages', () => {
    const terminalStatuses = ['sent', 'cancelled', 'error', 'recalled'] as const;

    for (const status of terminalStatuses) {
      const terminalMsg: ChatMessage = {
        id: `msg-term-${status}`,
        groupId: 'grp-1',
        seq: 20,
        opKey: `op-term-${status}`,
        sender: claudeAgent,
        text: status === 'recalled' ? '' : '最终文本',
        reasoning: status === 'recalled' ? undefined : '最终思考',
        parts:
          status === 'recalled'
            ? undefined
            : [{ type: 'text', text: '最终文本' }],
        attachments: [],
        createdAt: '2026-12-16T00:00:00.000Z',
        status,
      };

      const afterDelta = applyRealtimeEventToMessages([terminalMsg], {
        type: 'message.delta',
        groupId: 'grp-1',
        messageId: terminalMsg.id,
        textDelta: '迟到文本',
        reasoningDelta: '迟到思考',
      });
      expect(afterDelta).toBe(afterDelta);
      expect(afterDelta[0]).toEqual(terminalMsg);
      expect(afterDelta[0]?.status).toBe(status);

      const afterPartDelta = applyRealtimeEventToMessages([terminalMsg], {
        type: 'message.part.delta',
        groupId: 'grp-1',
        messageId: terminalMsg.id,
        partType: 'text',
        delta: '迟到片段',
      });
      expect(afterPartDelta[0]).toEqual(terminalMsg);
      expect(afterPartDelta[0]?.status).toBe(status);

      const afterToolStart = applyRealtimeEventToMessages([terminalMsg], {
        type: 'message.part.delta',
        groupId: 'grp-1',
        messageId: terminalMsg.id,
        partType: 'tool-call-start',
        toolCallId: 'tc-late',
        toolName: 'Bash',
        argsText: '{"command":"ls"}',
      });
      expect(afterToolStart[0]).toEqual(terminalMsg);
      expect(afterToolStart[0]?.status).toBe(status);
    }
  });

  it('preserves recorded result, isError, and richer argsText on duplicate tool-call-start', () => {
    const initial: ChatMessage = {
      id: 'msg-dup-tool',
      groupId: 'grp-1',
      seq: 21,
      opKey: 'op-dup-tool',
      sender: claudeAgent,
      text: '',
      parts: [
        {
          type: 'tool-call',
          toolCallId: 'tc-1',
          toolName: 'Bash',
          argsText: '{"command":"pnpm test"}',
          result: 'PASS 10 tests',
          isError: false,
          parentCallId: 'tc-sub-1',
        },
      ],
      attachments: [],
      createdAt: '2026-12-16T00:01:00.000Z',
      status: 'streaming',
    };

    const afterDuplicateStart = applyRealtimeEventToMessages([initial], {
      type: 'message.part.delta',
      groupId: 'grp-1',
      messageId: 'msg-dup-tool',
      partType: 'tool-call-start',
      toolCallId: 'tc-1',
      toolName: 'Bash',
      argsText: '',
    });

    expect(afterDuplicateStart[0]?.parts).toEqual([
      {
        type: 'tool-call',
        toolCallId: 'tc-1',
        toolName: 'Bash',
        argsText: '{"command":"pnpm test"}',
        result: 'PASS 10 tests',
        isError: false,
        parentCallId: 'tc-sub-1',
      },
    ]);
  });

  it('merges duplicate message.created via pickPreferredMessage without wiping streamed parts or terminal status', () => {
    const richStreaming: ChatMessage = {
      id: 'msg-dup-create',
      groupId: 'grp-1',
      seq: 22,
      opKey: 'op-dup-create',
      sender: claudeAgent,
      text: '已经流式输出很长一段内容',
      parts: [
        { type: 'reasoning', text: '详细推理过程' },
        { type: 'text', text: '已经流式输出很长一段内容' },
      ],
      readByIds: ['u-self'],
      attachments: [],
      createdAt: '2026-12-16T00:02:00.000Z',
      status: 'streaming',
    };

    const staleShell: ChatMessage = {
      id: 'msg-dup-create',
      groupId: 'grp-1',
      seq: 22,
      opKey: 'op-dup-create',
      sender: claudeAgent,
      text: '',
      readByIds: ['u-peer'],
      attachments: [],
      createdAt: '2026-12-16T00:02:00.000Z',
      status: 'streaming',
    };

    const afterStaleDuplicate = applyRealtimeEventToMessages([richStreaming], {
      type: 'message.created',
      message: staleShell,
    });
    expect(afterStaleDuplicate).toHaveLength(1);
    expect(afterStaleDuplicate[0]?.text).toBe('已经流式输出很长一段内容');
    expect(afterStaleDuplicate[0]?.parts).toEqual(richStreaming.parts);
    expect(afterStaleDuplicate[0]?.readByIds).toEqual(['u-self', 'u-peer']);

    const completedMsg: ChatMessage = {
      ...richStreaming,
      status: 'sent',
    };
    const afterStaleOverCompleted = applyRealtimeEventToMessages(
      [completedMsg],
      {
        type: 'message.created',
        message: staleShell,
      }
    );
    expect(afterStaleOverCompleted[0]?.status).toBe('sent');
    expect(afterStaleOverCompleted[0]?.text).toBe('已经流式输出很长一段内容');
  });

  it('resolves Tier-1 daemon platforms opencode, copilot, and pi in agent-platform-catalog', () => {
    expect(
      resolveAgentPlatformMeta({
        ...claudeAgent,
        platform: 'opencode',
        badge: 'OpenCode',
      }).displayName
    ).toBe('OpenCode');
    expect(
      resolveAgentPlatformMeta({
        ...claudeAgent,
        platform: 'copilot',
        badge: 'Copilot',
      }).displayName
    ).toBe('GitHub Copilot');
    expect(
      resolveAgentPlatformMeta({
        ...claudeAgent,
        platform: 'pi',
        badge: 'Pi',
      }).displayName
    ).toBe('Pi');
  });
});
