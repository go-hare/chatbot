import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AGENT_CLAUDE,
  AVAILABLE_AGENTS,
  MockChatTransport,
  SELF_USER,
  domainEventBus,
  resetDomainEventBus,
  setChatTransport,
  type DomainEvent,
} from '@chatbot/shared-data-access-api';
import { resetMessageStore, useMessageStore } from './message-store';

describe('useMessageStore', () => {
  afterEach(() => {
    resetMessageStore();
    resetDomainEventBus();
    setChatTransport(new MockChatTransport());
  });

  async function hydrateArchGroup() {
    const transport = new MockChatTransport();
    setChatTransport(transport);
    const archMessages = await transport.listMessages('grp-arch');
    useMessageStore.getState().hydrateMessages({
      messagesByGroup: { 'grp-arch': archMessages },
      selfUser: SELF_USER,
      agents: AVAILABLE_AGENTS,
    });
    return transport;
  }

  it('caps pending attachments at 8, accepts File[] input, and sends attachment-only messages while emitting group.activity', async () => {
    await hydrateArchGroup();
    const emitted: DomainEvent[] = [];
    domainEventBus.subscribe((event) => emitted.push(event));

    const nineFiles = Array.from({ length: 9 }, (_, index) =>
      new File([`payload-${index}`], `spec-${index + 1}.md`, {
        type: 'text/markdown',
      })
    );

    const err = useMessageStore
      .getState()
      .addPendingAttachments('grp-arch', nineFiles);
    expect(err).toBe('一条消息里的图片和文件加起来最多 8 个。');
    expect(
      useMessageStore.getState().pendingAttachmentsByGroup['grp-arch']
    ).toHaveLength(8);
    expect(useMessageStore.getState().attachmentErrorByGroup['grp-arch']).toBe(
      '一条消息里的图片和文件加起来最多 8 个。'
    );

    const firstId =
      useMessageStore.getState().pendingAttachmentsByGroup['grp-arch']?.[0]
        ?.id ?? '';
    useMessageStore.getState().removePendingAttachment('grp-arch', firstId);
    expect(
      useMessageStore.getState().pendingAttachmentsByGroup['grp-arch']
    ).toHaveLength(7);
    expect(
      useMessageStore.getState().attachmentErrorByGroup['grp-arch']
    ).toBeNull();

    // Send file-only message
    await useMessageStore.getState().sendMessage('grp-arch', '   ');
    expect(
      useMessageStore.getState().pendingAttachmentsByGroup['grp-arch']
    ).toEqual([]);
    const sentFileMsg =
      useMessageStore.getState().messagesByGroup['grp-arch']?.at(-1);
    expect(sentFileMsg?.text).toBe('');
    expect(sentFileMsg?.attachments).toHaveLength(7);
    const fileActivity = [...emitted]
      .reverse()
      .find((e) => e.type === 'group.activity');
    expect(fileActivity?.type === 'group.activity' && fileActivity.preview).toBe(
      '林深: [文件] spec-2.md'
    );

    // Send image-only message
    const imageFile = new File(['png-bytes'], 'diagram.png', {
      type: 'image/png',
    });
    useMessageStore.getState().addPendingAttachments('grp-arch', [imageFile]);
    await useMessageStore.getState().sendMessage('grp-arch', '');
    const sentImgMsg =
      useMessageStore.getState().messagesByGroup['grp-arch']?.at(-1);
    expect(sentImgMsg?.text).toBe('');
    expect(sentImgMsg?.attachments).toHaveLength(1);
    expect(sentImgMsg?.attachments[0]?.mimeType).toBe('image/png');
    const imgActivity = [...emitted]
      .reverse()
      .find((e) => e.type === 'group.activity');
    expect(imgActivity?.type === 'group.activity' && imgActivity.preview).toBe(
      '林深: [图片]'
    );
  });

  it('reacts to system.notice, agent.updated, user.updated, group.selected, and group.removed via domainEventBus', async () => {
    await hydrateArchGroup();

    // system.notice appends centered system message row
    domainEventBus.emit({
      type: 'system.notice',
      groupId: 'grp-arch',
      text: 'Kimi 助手 加入了群聊',
      actor: SELF_USER,
    });
    const lastAfterNotice =
      useMessageStore.getState().messagesByGroup['grp-arch']?.at(-1);
    expect(lastAfterNotice?.kind).toBe('system');
    expect(lastAfterNotice?.text).toBe('Kimi 助手 加入了群聊');

    // agent.updated syncs sender metadata in existing messages
    domainEventBus.emit({
      type: 'agent.updated',
      agent: {
        ...AGENT_CLAUDE,
        name: 'Claude 首席架构师',
        intro: '新的架构简介',
      },
    });
    const claudeMsg = useMessageStore
      .getState()
      .messagesByGroup['grp-arch']?.find((m) => m.sender.id === 'agent-claude');
    expect(claudeMsg?.sender.name).toBe('Claude 首席架构师');
    expect(claudeMsg?.sender.intro).toBe('新的架构简介');

    // group.selected records unread boundary and loads missing group messages
    domainEventBus.emit({
      type: 'group.selected',
      groupId: 'grp-workbench',
      prevReadSeq: 1,
      unreadCount: 2,
      lastSeq: 3,
    });
    expect(
      useMessageStore.getState().unreadBoundaryByGroup['grp-workbench']
    ).toEqual({ readSeq: 1, count: 2 });

    // group.removed cleans up maps
    domainEventBus.emit({ type: 'group.removed', groupId: 'grp-arch' });
    expect(useMessageStore.getState().messagesByGroup['grp-arch']).toBeUndefined();
  });

  it('streams message.part.delta into parts[], text, reasoning, and sets final completion status', async () => {
    await hydrateArchGroup();

    const store = useMessageStore.getState();
    store.applyRealtimeEvent({
      type: 'message.created',
      message: {
        id: 'msg-stream-1',
        groupId: 'grp-arch',
        seq: 99,
        opKey: 'op-stream-1',
        sender: AGENT_CLAUDE,
        text: '',
        attachments: [],
        createdAt: '2026-12-09T10:15:00.000Z',
        status: 'streaming',
      },
    });

    store.applyRealtimeEvent({
      type: 'message.part.delta',
      groupId: 'grp-arch',
      messageId: 'msg-stream-1',
      partType: 'reasoning',
      delta: '正在检查任务状态',
    });
    store.applyRealtimeEvent({
      type: 'message.part.delta',
      groupId: 'grp-arch',
      messageId: 'msg-stream-1',
      partType: 'tool-call-start',
      toolCallId: 'tc-1',
      toolName: 'inspect_workspace_context',
      argsText: '{"groupId":"grp-arch"}',
    });
    store.applyRealtimeEvent({
      type: 'message.part.delta',
      groupId: 'grp-arch',
      messageId: 'msg-stream-1',
      partType: 'tool-call-result',
      toolCallId: 'tc-1',
      result: '{"status":"ok"}',
      isError: false,
    });
    store.applyRealtimeEvent({
      type: 'message.part.delta',
      groupId: 'grp-arch',
      messageId: 'msg-stream-1',
      partType: 'text',
      delta: '核查完成。',
    });
    store.applyRealtimeEvent({
      type: 'message.completed',
      groupId: 'grp-arch',
      messageId: 'msg-stream-1',
      status: 'cancelled',
    });

    const streamed = useMessageStore
      .getState()
      .messagesByGroup['grp-arch']?.find((m) => m.id === 'msg-stream-1');
    expect(streamed?.status).toBe('cancelled');
    expect(streamed?.reasoning).toBe('正在检查任务状态');
    expect(streamed?.text).toBe('核查完成。');
    expect(streamed?.parts).toEqual([
      { type: 'reasoning', text: '正在检查任务状态' },
      {
        type: 'tool-call',
        toolCallId: 'tc-1',
        toolName: 'inspect_workspace_context',
        argsText: '{"groupId":"grp-arch"}',
        result: '{"status":"ok"}',
        isError: false,
      },
      { type: 'text', text: '核查完成。' },
    ]);
  });

  it('streams subagent message.part.delta with parentCallId without polluting top-level text/reasoning or coalescing across owners', async () => {
    await hydrateArchGroup();

    const store = useMessageStore.getState();
    store.applyRealtimeEvent({
      type: 'message.created',
      message: {
        id: 'msg-subagent-stream',
        groupId: 'grp-arch',
        seq: 100,
        opKey: 'op-subagent-stream',
        sender: AGENT_CLAUDE,
        text: '',
        attachments: [],
        createdAt: '2026-12-09T10:16:00.000Z',
        status: 'streaming',
      },
    });

    // Top-level reasoning + parent Task tool-call
    store.applyRealtimeEvent({
      type: 'message.part.delta',
      groupId: 'grp-arch',
      messageId: 'msg-subagent-stream',
      partType: 'reasoning',
      delta: '主线程规划',
    });
    store.applyRealtimeEvent({
      type: 'message.part.delta',
      groupId: 'grp-arch',
      messageId: 'msg-subagent-stream',
      partType: 'tool-call-start',
      toolCallId: 'tc-task-1',
      toolName: 'Task',
      argsText: '{"description":"inspect"}',
    });

    // Subagent 1 reasoning (two consecutive chunks coalesce)
    store.applyRealtimeEvent({
      type: 'message.part.delta',
      groupId: 'grp-arch',
      messageId: 'msg-subagent-stream',
      partType: 'reasoning',
      delta: '子代理1思考',
      parentCallId: 'tc-task-1',
    });
    store.applyRealtimeEvent({
      type: 'message.part.delta',
      groupId: 'grp-arch',
      messageId: 'msg-subagent-stream',
      partType: 'reasoning',
      delta: '继续分析',
      parentCallId: 'tc-task-1',
    });

    // Subagent 2 reasoning (must NOT coalesce into subagent 1)
    store.applyRealtimeEvent({
      type: 'message.part.delta',
      groupId: 'grp-arch',
      messageId: 'msg-subagent-stream',
      partType: 'reasoning',
      delta: '子代理2思考',
      parentCallId: 'tc-task-2',
    });

    // Top-level reasoning immediately after child reasoning (must NOT coalesce into child)
    store.applyRealtimeEvent({
      type: 'message.part.delta',
      groupId: 'grp-arch',
      messageId: 'msg-subagent-stream',
      partType: 'reasoning',
      delta: '·主线程汇总',
    });

    // Subagent 1 tool-call-start + tool-call-result (result omits parentCallId, must preserve it)
    store.applyRealtimeEvent({
      type: 'message.part.delta',
      groupId: 'grp-arch',
      messageId: 'msg-subagent-stream',
      partType: 'tool-call-start',
      toolCallId: 'tc-child-read',
      toolName: 'Read',
      argsText: '{"path":"models.ts"}',
      parentCallId: 'tc-task-1',
    });
    store.applyRealtimeEvent({
      type: 'message.part.delta',
      groupId: 'grp-arch',
      messageId: 'msg-subagent-stream',
      partType: 'tool-call-result',
      toolCallId: 'tc-child-read',
      result: 'ok',
      isError: false,
    });

    // Subagent 1 text + Subagent 2 text + Top-level text (none coalesce across owners)
    store.applyRealtimeEvent({
      type: 'message.part.delta',
      groupId: 'grp-arch',
      messageId: 'msg-subagent-stream',
      partType: 'text',
      delta: '子代理1回答',
      parentCallId: 'tc-task-1',
    });
    store.applyRealtimeEvent({
      type: 'message.part.delta',
      groupId: 'grp-arch',
      messageId: 'msg-subagent-stream',
      partType: 'text',
      delta: '子代理2回答',
      parentCallId: 'tc-task-2',
    });
    store.applyRealtimeEvent({
      type: 'message.part.delta',
      groupId: 'grp-arch',
      messageId: 'msg-subagent-stream',
      partType: 'text',
      delta: '最终主回答',
    });

    const msg = useMessageStore
      .getState()
      .messagesByGroup['grp-arch']?.find((m) => m.id === 'msg-subagent-stream');

    expect(msg?.reasoning).toBe('主线程规划·主线程汇总');
    expect(msg?.text).toBe('最终主回答');
    expect(msg?.parts).toEqual([
      { type: 'reasoning', text: '主线程规划' },
      {
        type: 'tool-call',
        toolCallId: 'tc-task-1',
        toolName: 'Task',
        argsText: '{"description":"inspect"}',
      },
      {
        type: 'reasoning',
        text: '子代理1思考继续分析',
        parentCallId: 'tc-task-1',
      },
      {
        type: 'reasoning',
        text: '子代理2思考',
        parentCallId: 'tc-task-2',
      },
      { type: 'reasoning', text: '·主线程汇总' },
      {
        type: 'tool-call',
        toolCallId: 'tc-child-read',
        toolName: 'Read',
        argsText: '{"path":"models.ts"}',
        result: 'ok',
        isError: false,
        parentCallId: 'tc-task-1',
      },
      { type: 'text', text: '子代理1回答', parentCallId: 'tc-task-1' },
      { type: 'text', text: '子代理2回答', parentCallId: 'tc-task-2' },
      { type: 'text', text: '最终主回答' },
    ]);
  });

  it('uploads pending attachments via transport.uploadFile and sends persisted /api/v1/uploads URLs', async () => {
    const transport = await hydrateArchGroup();
    const uploadSpy = vi.spyOn(transport, 'uploadFile').mockResolvedValue({
      id: 'upl-photo-99',
      name: 'photo.png',
      mimeType: 'image/png',
      size: 1024,
      url: '/api/v1/uploads/upl-photo-99/photo.png',
    });
    const sendSpy = vi.spyOn(transport, 'sendMessage');

    const file = new File(['png-bytes'], 'photo.png', { type: 'image/png' });
    const err = useMessageStore
      .getState()
      .addPendingAttachments('grp-arch', [file]);
    expect(err).toBeNull();
    expect(uploadSpy).toHaveBeenCalledTimes(1);
    expect(uploadSpy).toHaveBeenCalledWith(file);

    await useMessageStore.getState().sendMessage('grp-arch', '看看这张图');

    expect(sendSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        groupId: 'grp-arch',
        text: '看看这张图',
        attachments: [
          expect.objectContaining({
            id: 'upl-photo-99',
            name: 'photo.png',
            mimeType: 'image/png',
            size: 1024,
            url: '/api/v1/uploads/upl-photo-99/photo.png',
          }),
        ],
      })
    );
    const lastMsg =
      useMessageStore.getState().messagesByGroup['grp-arch']?.at(-1);
    expect(lastMsg?.attachments[0]?.url).toBe(
      '/api/v1/uploads/upl-photo-99/photo.png'
    );
  });

  it('deduplicates persisted system.notice against SSE message.created and still loads full history for unopened groups', async () => {
    const transport = await hydrateArchGroup();
    const groups = await transport.listGroups();
    const unopened = groups.find((g) => g.id !== 'grp-arch');
    expect(unopened).toBeDefined();
    const targetGroupId = unopened?.id ?? 'grp-dm-claude';
    const user = await transport.getCurrentUser();

    const persistedSysMsg = {
      id: 'msg-sys-status-1',
      groupId: targetGroupId,
      seq: 99,
      opKey: 'op-sys-status-1',
      kind: 'system' as const,
      sender: user,
      text: '林深 将 TASK-1 状态更新为「评审中」',
      attachments: [],
      createdAt: new Date().toISOString(),
      status: 'sent' as const,
    };

    useMessageStore.getState().applyRealtimeEvent({
      type: 'message.created',
      message: persistedSysMsg,
    });
    domainEventBus.emit({
      type: 'system.notice',
      groupId: targetGroupId,
      text: persistedSysMsg.text,
      actor: user,
      message: persistedSysMsg,
    });

    const beforeSelect =
      useMessageStore.getState().messagesByGroup[targetGroupId] ?? [];
    expect(
      beforeSelect.filter((m) => m.text === persistedSysMsg.text)
    ).toHaveLength(1);

    const listSpy = vi.spyOn(transport, 'listMessages');
    domainEventBus.emit({
      type: 'group.selected',
      groupId: targetGroupId,
      prevReadSeq: 0,
      unreadCount: 0,
      lastSeq: 99,
    });
    await vi.waitFor(() => {
      expect(listSpy).toHaveBeenCalledWith(targetGroupId);
    });
    await vi.waitFor(() => {
      const msgs =
        useMessageStore.getState().messagesByGroup[targetGroupId] ?? [];
      expect(msgs.length).toBeGreaterThan(1);
      expect(
        msgs.filter((m) => m.text === persistedSysMsg.text)
      ).toHaveLength(1);
    });
  });

  it('applies group.read with another readerId to message readByIds idempotently without emitting message.read-sync', async () => {
    await hydrateArchGroup();
    const emitted: DomainEvent[] = [];
    domainEventBus.subscribe((event) => emitted.push(event));

    const store = useMessageStore.getState();
    store.applyRealtimeEvent({
      type: 'message.created',
      message: {
        id: 'msg-self-read-1',
        groupId: 'grp-arch',
        seq: 50,
        opKey: 'op-self-read-1',
        sender: SELF_USER,
        text: '请评审这份方案',
        attachments: [],
        readByIds: [SELF_USER.id],
        createdAt: '2026-12-09T11:00:00.000Z',
        status: 'sent',
      },
    });
    store.applyRealtimeEvent({
      type: 'message.created',
      message: {
        id: 'msg-self-read-2',
        groupId: 'grp-arch',
        seq: 51,
        opKey: 'op-self-read-2',
        sender: SELF_USER,
        text: '补充一条后续问题',
        attachments: [],
        createdAt: '2026-12-09T11:01:00.000Z',
        status: 'sent',
      },
    });

    emitted.length = 0;

    store.applyRealtimeEvent({
      type: 'group.read',
      groupId: 'grp-arch',
      readSeq: 50,
      readerId: AGENT_CLAUDE.id,
    });

    const afterFirstRead =
      useMessageStore.getState().messagesByGroup['grp-arch'] ?? [];
    const msg50 = afterFirstRead.find((m) => m.id === 'msg-self-read-1');
    const msg51 = afterFirstRead.find((m) => m.id === 'msg-self-read-2');
    expect(msg50?.readByIds).toEqual([SELF_USER.id, AGENT_CLAUDE.id]);
    expect(msg51?.readByIds).toBeUndefined();
    expect(emitted.some((e) => e.type === 'message.read-sync')).toBe(false);

    // Re-applying the same receipt is idempotent and preserves array reference
    store.applyRealtimeEvent({
      type: 'group.read',
      groupId: 'grp-arch',
      readSeq: 50,
      readerId: AGENT_CLAUDE.id,
    });
    expect(useMessageStore.getState().messagesByGroup['grp-arch']).toBe(
      afterFirstRead
    );

    // Receipt on a message with undefined readByIds initializes [sender.id, readerId]
    store.applyRealtimeEvent({
      type: 'group.read',
      groupId: 'grp-arch',
      readSeq: 51,
      readerId: AGENT_CLAUDE.id,
    });
    const msg51After = useMessageStore
      .getState()
      .messagesByGroup['grp-arch']?.find((m) => m.id === 'msg-self-read-2');
    expect(msg51After?.readByIds).toEqual([SELF_USER.id, AGENT_CLAUDE.id]);
    expect(emitted.some((e) => e.type === 'message.read-sync')).toBe(false);

    // Duplicate message.created does not wipe out already recorded readByIds
    store.applyRealtimeEvent({
      type: 'message.created',
      message: {
        id: 'msg-self-read-1',
        groupId: 'grp-arch',
        seq: 50,
        opKey: 'op-self-read-1',
        sender: SELF_USER,
        text: '请评审这份方案',
        attachments: [],
        readByIds: [SELF_USER.id],
        createdAt: '2026-12-09T11:00:00.000Z',
        status: 'sent',
      },
    });
    const msg50AfterDuplicate = useMessageStore
      .getState()
      .messagesByGroup['grp-arch']?.find((m) => m.id === 'msg-self-read-1');
    expect(msg50AfterDuplicate?.readByIds).toEqual([
      SELF_USER.id,
      AGENT_CLAUDE.id,
    ]);
  });

  it('emits message.read-sync and updates readByIds when group.read is from self or omits readerId', async () => {
    await hydrateArchGroup();
    const emitted: DomainEvent[] = [];
    domainEventBus.subscribe((event) => emitted.push(event));

    const store = useMessageStore.getState();
    store.applyRealtimeEvent({
      type: 'message.created',
      message: {
        id: 'msg-agent-incoming-1',
        groupId: 'grp-arch',
        seq: 60,
        opKey: 'op-agent-incoming-1',
        sender: AGENT_CLAUDE,
        text: '已完成检查',
        attachments: [],
        readByIds: [AGENT_CLAUDE.id],
        createdAt: '2026-12-09T11:10:00.000Z',
        status: 'sent',
      },
    });
    store.applyRealtimeEvent({
      type: 'message.created',
      message: {
        id: 'msg-agent-incoming-2',
        groupId: 'grp-arch',
        seq: 61,
        opKey: 'op-agent-incoming-2',
        sender: AGENT_CLAUDE,
        text: '第二条通知',
        attachments: [],
        readByIds: [AGENT_CLAUDE.id],
        createdAt: '2026-12-09T11:11:00.000Z',
        status: 'sent',
      },
    });

    emitted.length = 0;

    // Self readerId updates readByIds and emits message.read-sync
    store.applyRealtimeEvent({
      type: 'group.read',
      groupId: 'grp-arch',
      readSeq: 60,
      readerId: SELF_USER.id,
    });
    const msg60 = useMessageStore
      .getState()
      .messagesByGroup['grp-arch']?.find((m) => m.id === 'msg-agent-incoming-1');
    expect(msg60?.readByIds).toEqual([AGENT_CLAUDE.id, SELF_USER.id]);
    expect(emitted).toContainEqual({
      type: 'message.read-sync',
      groupId: 'grp-arch',
      readSeq: 60,
    });

    emitted.length = 0;

    // Omitted readerId falls back to self and emits message.read-sync
    store.applyRealtimeEvent({
      type: 'group.read',
      groupId: 'grp-arch',
      readSeq: 61,
    });
    const msg61 = useMessageStore
      .getState()
      .messagesByGroup['grp-arch']?.find((m) => m.id === 'msg-agent-incoming-2');
    expect(msg61?.readByIds).toEqual([AGENT_CLAUDE.id, SELF_USER.id]);
    expect(emitted).toContainEqual({
      type: 'message.read-sync',
      groupId: 'grp-arch',
      readSeq: 61,
    });
  });

  it('preserves pending attachments and composer replyTarget when sendMessage receives explicit replyToSeq and includePendingAttachments: false', async () => {
    const transport = await hydrateArchGroup();
    const sendSpy = vi.spyOn(transport, 'sendMessage');

    const existingMessages =
      useMessageStore.getState().messagesByGroup['grp-arch'] ?? [];
    const composerReplyTarget = existingMessages[0];
    expect(composerReplyTarget).toBeDefined();
    if (!composerReplyTarget) {
      return;
    }

    const draftFile = new File(['draft-notes'], 'draft.md', {
      type: 'text/markdown',
    });
    useMessageStore
      .getState()
      .addPendingAttachments('grp-arch', [draftFile]);
    useMessageStore
      .getState()
      .setReplyTarget('grp-arch', composerReplyTarget);

    await useMessageStore
      .getState()
      .sendMessage('grp-arch', '@Claude 架构师 我选择：**Redis 集中缓存**', {
        replyToSeq: 999,
        includePendingAttachments: false,
      });

    expect(sendSpy).toHaveBeenCalledWith({
      groupId: 'grp-arch',
      text: '@Claude 架构师 我选择：**Redis 集中缓存**',
      attachments: [],
      replyToSeq: 999,
    });

    // Composer replyTarget and pending attachments remain intact
    expect(useMessageStore.getState().replyTargetByGroup['grp-arch']).toEqual(
      composerReplyTarget
    );
    expect(
      useMessageStore.getState().pendingAttachmentsByGroup['grp-arch']
    ).toHaveLength(1);
    expect(
      useMessageStore.getState().pendingAttachmentsByGroup['grp-arch']?.[0]
        ?.name
    ).toBe('draft.md');

    // Subsequent standard sendMessage still uses and clears the preserved draft state
    await useMessageStore.getState().sendMessage('grp-arch', '附上草稿文档');
    expect(sendSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        groupId: 'grp-arch',
        text: '附上草稿文档',
        replyToSeq: composerReplyTarget.seq,
        attachments: [expect.objectContaining({ name: 'draft.md' })],
      })
    );
    expect(useMessageStore.getState().replyTargetByGroup['grp-arch']).toBeNull();
    expect(
      useMessageStore.getState().pendingAttachmentsByGroup['grp-arch']
    ).toEqual([]);
  });

  it('optimistically toggles message reactions and persists them via transport.toggleReaction', async () => {
    const transport = await hydrateArchGroup();
    const toggleSpy = vi.spyOn(transport, 'toggleReaction');

    const targetMessage =
      useMessageStore.getState().messagesByGroup['grp-arch']?.[0];
    expect(targetMessage).toBeDefined();
    if (!targetMessage) {
      return;
    }

    await useMessageStore
      .getState()
      .toggleReaction('grp-arch', targetMessage.id, '👍', SELF_USER.id);

    expect(toggleSpy).toHaveBeenCalledWith('grp-arch', targetMessage.seq, '👍');
    const afterAdd = useMessageStore
      .getState()
      .messagesByGroup['grp-arch']?.find((m) => m.id === targetMessage.id);
    expect(afterAdd?.reactions).toEqual([
      { emoji: '👍', memberIds: [SELF_USER.id] },
    ]);

    // Persisted in transport across reload
    const reloaded = (await transport.listMessages('grp-arch')).find(
      (m) => m.id === targetMessage.id
    );
    expect(reloaded?.reactions).toEqual([
      { emoji: '👍', memberIds: [SELF_USER.id] },
    ]);

    // Toggling the same emoji removes the reaction
    await useMessageStore
      .getState()
      .toggleReaction('grp-arch', targetMessage.id, '👍', SELF_USER.id);
    const afterRemove = useMessageStore
      .getState()
      .messagesByGroup['grp-arch']?.find((m) => m.id === targetMessage.id);
    expect(afterRemove?.reactions).toEqual([]);
  });

  it('cleans up failed attachment uploads cleanly so subsequent sendMessage calls are never wedged', async () => {
    const transport = await hydrateArchGroup();
    vi.spyOn(transport, 'uploadFile').mockRejectedValueOnce(
      new Error('文件超过大小限制')
    );
    const sendSpy = vi.spyOn(transport, 'sendMessage');

    const badFile = new File(['huge'], 'huge.bin', {
      type: 'application/octet-stream',
    });
    useMessageStore.getState().addPendingAttachments('grp-arch', [badFile]);

    await vi.waitFor(() => {
      expect(
        useMessageStore.getState().attachmentErrorByGroup['grp-arch']
      ).toContain('附件「huge.bin」上传失败：文件超过大小限制');
    });

    // Failed attachment is removed so sendMessage is not permanently wedged
    expect(
      useMessageStore.getState().pendingAttachmentsByGroup['grp-arch']
    ).toEqual([]);

    await useMessageStore.getState().sendMessage('grp-arch', '改发纯文本消息');
    expect(sendSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        groupId: 'grp-arch',
        text: '改发纯文本消息',
        attachments: [],
      })
    );
  });

  it('preserves attachments added concurrently while an earlier batch is still uploading during sendMessage', async () => {
    const transport = await hydrateArchGroup();
    let resolveFirstUpload!: (value: {
      id: string;
      name: string;
      mimeType: string;
      size: number;
      url: string;
    }) => void;
    const firstUploadPromise = new Promise<{
      id: string;
      name: string;
      mimeType: string;
      size: number;
      url: string;
    }>((resolve) => {
      resolveFirstUpload = resolve;
    });

    const uploadSpy = vi
      .spyOn(transport, 'uploadFile')
      .mockImplementationOnce(() => firstUploadPromise)
      .mockResolvedValueOnce({
        id: 'upl-second',
        name: 'second.txt',
        mimeType: 'text/plain',
        size: 6,
        url: '/api/v1/uploads/upl-second/second.txt',
      });
    const sendSpy = vi.spyOn(transport, 'sendMessage');

    const firstFile = new File(['first'], 'first.txt', { type: 'text/plain' });
    useMessageStore.getState().addPendingAttachments('grp-arch', [firstFile]);

    // Start sending first batch while its upload is still in flight
    const sendPromise = useMessageStore
      .getState()
      .sendMessage('grp-arch', '第一批附件');

    // Add a second attachment concurrently before the first upload completes
    const secondFile = new File(['second'], 'second.txt', {
      type: 'text/plain',
    });
    useMessageStore.getState().addPendingAttachments('grp-arch', [secondFile]);
    expect(uploadSpy).toHaveBeenCalledTimes(2);

    resolveFirstUpload({
      id: 'upl-first',
      name: 'first.txt',
      mimeType: 'text/plain',
      size: 5,
      url: '/api/v1/uploads/upl-first/first.txt',
    });
    await sendPromise;

    expect(sendSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        text: '第一批附件',
        attachments: [expect.objectContaining({ id: 'upl-first' })],
      })
    );

    // Second attachment must remain pending instead of being wiped to []
    const remaining =
      useMessageStore.getState().pendingAttachmentsByGroup['grp-arch'] ?? [];
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.name).toBe('second.txt');
  });

  it('immediately marks prior peer messages as read by self when self replies via sendMessage or message.created', async () => {
    const transport = await hydrateArchGroup();
    const peerHuman = {
      kind: 'human' as const,
      id: 'human-peer',
      name: '周云',
      isSelf: false,
    };

    const existing = useMessageStore.getState().messagesByGroup['grp-arch'] ?? [];
    const baseSeq = existing.reduce((max, item) => Math.max(max, item.seq), 0);
    const peerSeq = baseSeq + 1;

    // Peer sends a message that self has not read yet
    useMessageStore.getState().applyRealtimeEvent({
      type: 'message.created',
      message: {
        id: 'msg-peer-unread-1',
        groupId: 'grp-arch',
        seq: peerSeq,
        opKey: 'op-peer-unread-1',
        sender: peerHuman,
        text: '你看到这份更新了吗？',
        attachments: [],
        readByIds: [peerHuman.id],
        createdAt: '2026-12-11T06:00:00.000Z',
        status: 'sent',
      },
    });

    const beforeReply = useMessageStore
      .getState()
      .messagesByGroup['grp-arch']?.find((m) => m.id === 'msg-peer-unread-1');
    expect(beforeReply?.readByIds).toEqual([peerHuman.id]);

    // Self replies via sendMessage -> peer message immediately includes SELF_USER.id
    const sendSpy = vi.spyOn(transport, 'sendMessage').mockResolvedValueOnce({
      id: 'msg-self-reply-1',
      groupId: 'grp-arch',
      seq: peerSeq + 1,
      opKey: 'op-self-reply-1',
      sender: SELF_USER,
      text: '看到了，这就处理',
      attachments: [],
      readByIds: [SELF_USER.id],
      createdAt: '2026-12-11T06:01:00.000Z',
      status: 'sent',
    });

    await useMessageStore.getState().sendMessage('grp-arch', '看到了，这就处理');
    expect(sendSpy).toHaveBeenCalledTimes(1);

    const afterReply = useMessageStore
      .getState()
      .messagesByGroup['grp-arch']?.find((m) => m.id === 'msg-peer-unread-1');
    expect(afterReply?.readByIds).toContain(SELF_USER.id);

    // Another peer message arrives, then self message.created arrives via SSE
    const peerSeq2 = peerSeq + 2;
    useMessageStore.getState().applyRealtimeEvent({
      type: 'message.created',
      message: {
        id: 'msg-peer-unread-2',
        groupId: 'grp-arch',
        seq: peerSeq2,
        opKey: 'op-peer-unread-2',
        sender: peerHuman,
        text: '还有一条补充',
        attachments: [],
        readByIds: [peerHuman.id],
        createdAt: '2026-12-11T06:02:00.000Z',
        status: 'sent',
      },
    });

    useMessageStore.getState().applyRealtimeEvent({
      type: 'message.created',
      message: {
        id: 'msg-self-sse-reply',
        groupId: 'grp-arch',
        seq: peerSeq2 + 1,
        opKey: 'op-self-sse-reply',
        sender: SELF_USER,
        text: '收到补充',
        attachments: [],
        readByIds: [SELF_USER.id],
        createdAt: '2026-12-11T06:03:00.000Z',
        status: 'sent',
      },
    });

    const afterSseSelfReply = useMessageStore
      .getState()
      .messagesByGroup['grp-arch']?.find((m) => m.id === 'msg-peer-unread-2');
    expect(afterSseSelfReply?.readByIds).toContain(SELF_USER.id);
  });

  it('never trusts incoming SSE sender.isSelf for peer humans and sets markRead explicitly on group.activity', async () => {
    await hydrateArchGroup();
    const emitted: DomainEvent[] = [];
    domainEventBus.subscribe((event) => emitted.push(event));

    const existing = useMessageStore.getState().messagesByGroup['grp-arch'] ?? [];
    const baseSeq = existing.reduce((max, item) => Math.max(max, item.seq), 0);

    // Peer human arrives with spoofed isSelf: true -> rewritten to isSelf: false, NOT replaced with SELF_USER
    useMessageStore.getState().applyRealtimeEvent({
      type: 'message.created',
      message: {
        id: 'msg-peer-spoofed-self',
        groupId: 'grp-arch',
        seq: baseSeq + 1,
        opKey: 'op-peer-spoofed-self',
        sender: {
          kind: 'human',
          id: 'human-peer-2',
          name: '周云',
          isSelf: true,
        },
        text: '来自另一端的消息',
        attachments: [],
        readByIds: ['human-peer-2'],
        createdAt: '2026-12-11T06:20:00.000Z',
        status: 'sent',
      },
    });

    const storedPeer = useMessageStore
      .getState()
      .messagesByGroup['grp-arch']?.find(
        (m) => m.id === 'msg-peer-spoofed-self'
      );
    expect(storedPeer?.sender.id).toBe('human-peer-2');
    expect(storedPeer?.sender.name).toBe('周云');
    expect(
      storedPeer?.sender.kind === 'human' ? storedPeer.sender.isSelf : undefined
    ).toBe(false);

    const lastActivity = () =>
      emitted.filter((e) => e.type === 'group.activity').at(-1);

    const peerActivity = lastActivity();
    expect(peerActivity).toMatchObject({
      type: 'group.activity',
      incrementUnread: true,
      markRead: false,
    });

    // System message emits incrementUnread: false and markRead: false
    emitted.length = 0;
    useMessageStore.getState().applyRealtimeEvent({
      type: 'message.created',
      message: {
        id: 'msg-sys-1',
        groupId: 'grp-arch',
        seq: baseSeq + 2,
        opKey: 'op-sys-1',
        kind: 'system',
        sender: SELF_USER,
        text: '系统提示',
        attachments: [],
        createdAt: '2026-12-11T06:21:00.000Z',
        status: 'sent',
      },
    });
    expect(lastActivity()).toMatchObject({
      type: 'group.activity',
      incrementUnread: false,
      markRead: false,
    });

    // Streaming delta & completed emit markRead: false
    emitted.length = 0;
    useMessageStore.getState().applyRealtimeEvent({
      type: 'message.created',
      message: {
        id: 'msg-stream-markread',
        groupId: 'grp-arch',
        seq: baseSeq + 3,
        opKey: 'op-stream-markread',
        sender: AGENT_CLAUDE,
        text: '',
        attachments: [],
        createdAt: '2026-12-11T06:22:00.000Z',
        status: 'streaming',
      },
    });
    expect(lastActivity()).toMatchObject({
      type: 'group.activity',
      incrementUnread: false,
      markRead: false,
    });
    expect(lastActivity()?.seq).toBeUndefined();

    emitted.length = 0;
    useMessageStore.getState().applyRealtimeEvent({
      type: 'message.delta',
      groupId: 'grp-arch',
      messageId: 'msg-stream-markread',
      textDelta: '正在输出',
    });
    expect(lastActivity()).toMatchObject({
      type: 'group.activity',
      incrementUnread: false,
      markRead: false,
    });
    expect(lastActivity()?.seq).toBeUndefined();

    emitted.length = 0;
    useMessageStore.getState().applyRealtimeEvent({
      type: 'message.completed',
      groupId: 'grp-arch',
      messageId: 'msg-stream-markread',
      status: 'sent',
    });
    expect(lastActivity()).toMatchObject({
      type: 'group.activity',
      seq: baseSeq + 3,
      incrementUnread: true,
      markRead: false,
      completed: true,
    });

    // Self human message (even if incoming payload had isSelf: false) emits markRead: true
    emitted.length = 0;
    useMessageStore.getState().applyRealtimeEvent({
      type: 'message.created',
      message: {
        id: 'msg-self-markread',
        groupId: 'grp-arch',
        seq: baseSeq + 4,
        opKey: 'op-self-markread',
        sender: { ...SELF_USER, isSelf: false },
        text: '我回复了',
        attachments: [],
        createdAt: '2026-12-11T06:23:00.000Z',
        status: 'sent',
      },
    });
    expect(lastActivity()).toMatchObject({
      type: 'group.activity',
      incrementUnread: false,
      markRead: true,
    });
  });

  it('restores pending attachments and reply target when sendMessage transport fails', async () => {
    const transport = await hydrateArchGroup();
    const targetMsg =
      useMessageStore.getState().messagesByGroup['grp-arch']?.[0];
    expect(targetMsg).toBeDefined();
    if (!targetMsg) {
      return;
    }

    vi.spyOn(transport, 'uploadFile').mockResolvedValueOnce({
      id: 'upl-keep-1',
      name: 'spec.pdf',
      mimeType: 'application/pdf',
      size: 2048,
      url: '/api/v1/uploads/upl-keep-1/spec.pdf',
    });
    const sendSpy = vi
      .spyOn(transport, 'sendMessage')
      .mockRejectedValueOnce(new Error('网络中断'));

    const file = new File(['pdf-bytes'], 'spec.pdf', {
      type: 'application/pdf',
    });
    useMessageStore.getState().addPendingAttachments('grp-arch', [file]);
    useMessageStore.getState().setReplyTarget('grp-arch', targetMsg);

    await expect(
      useMessageStore.getState().sendMessage('grp-arch', '发送会失败的消息')
    ).rejects.toThrow('网络中断');

    expect(
      useMessageStore.getState().pendingAttachmentsByGroup['grp-arch']
    ).toEqual([
      expect.objectContaining({
        id: 'upl-keep-1',
        name: 'spec.pdf',
        url: '/api/v1/uploads/upl-keep-1/spec.pdf',
      }),
    ]);
    expect(useMessageStore.getState().replyTargetByGroup['grp-arch']).toEqual(
      targetMsg
    );

    // Retrying succeeds with the restored attachment and replyToSeq
    sendSpy.mockRestore();
    const retrySpy = vi.spyOn(transport, 'sendMessage');
    await useMessageStore.getState().sendMessage('grp-arch', '重试发送');
    expect(retrySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        groupId: 'grp-arch',
        text: '重试发送',
        replyToSeq: targetMsg.seq,
        attachments: [
          expect.objectContaining({
            id: 'upl-keep-1',
            url: '/api/v1/uploads/upl-keep-1/spec.pdf',
          }),
        ],
      })
    );
    expect(
      useMessageStore.getState().pendingAttachmentsByGroup['grp-arch']
    ).toEqual([]);
    expect(useMessageStore.getState().replyTargetByGroup['grp-arch']).toBeNull();
  });

  it('rolls back optimistic toggleReaction when transport rejects and cleans local streaming/thinking state on cancelResponse failure', async () => {
    const transport = await hydrateArchGroup();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const emitted: DomainEvent[] = [];
    domainEventBus.subscribe((event) => emitted.push(event));

    try {
      const targetMsg =
        useMessageStore.getState().messagesByGroup['grp-arch']?.[0];
      expect(targetMsg).toBeDefined();
      if (!targetMsg) {
        return;
      }
      const initialReactions = targetMsg.reactions;

      vi.spyOn(transport, 'toggleReaction').mockRejectedValueOnce(
        new Error('reaction denied')
      );

      await useMessageStore
        .getState()
        .toggleReaction('grp-arch', targetMsg.id, '🔥', SELF_USER.id);

      const afterRollback = useMessageStore
        .getState()
        .messagesByGroup['grp-arch']?.find((m) => m.id === targetMsg.id);
      expect(afterRollback?.reactions).toEqual(initialReactions);

      // Set up stuck streaming message + thinking agent, then fail cancelActiveResponse
      useMessageStore.getState().applyRealtimeEvent({
        type: 'agent.thinking',
        groupId: 'grp-arch',
        agentId: AGENT_CLAUDE.id,
        thinking: true,
      });
      useMessageStore.getState().applyRealtimeEvent({
        type: 'message.created',
        message: {
          id: 'msg-stuck-stream',
          groupId: 'grp-arch',
          seq: 200,
          opKey: 'op-stuck-stream',
          sender: AGENT_CLAUDE,
          text: '部分内容',
          attachments: [],
          createdAt: '2026-12-13T10:00:00.000Z',
          status: 'streaming',
        },
      });
      expect(
        useMessageStore.getState().thinkingAgentIdsByGroup['grp-arch']
      ).toEqual([AGENT_CLAUDE.id]);

      emitted.length = 0;
      vi.spyOn(transport, 'cancelActiveResponse').mockRejectedValueOnce(
        new Error('daemon unreachable')
      );

      await useMessageStore.getState().cancelResponse('grp-arch');

      expect(
        useMessageStore.getState().thinkingAgentIdsByGroup['grp-arch']
      ).toBeUndefined();
      const afterCancel = useMessageStore
        .getState()
        .messagesByGroup['grp-arch']?.find((m) => m.id === 'msg-stuck-stream');
      expect(afterCancel?.status).toBe('cancelled');
      expect(emitted).toContainEqual({
        type: 'group.thinking',
        groupId: 'grp-arch',
        agentId: AGENT_CLAUDE.id,
        thinking: false,
      });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('preserves early SSE streaming message (seq 2) when group.created arrives later with only openingMessage (seq 1) and applies subsequent deltas/completion', async () => {
    await hydrateArchGroup();

    const issueGroupId = 'grp-issue-race';
    const openingMessage = {
      id: 'msg-issue-1',
      groupId: issueGroupId,
      seq: 1,
      opKey: 'op-issue-1',
      sender: SELF_USER,
      text: '新建任务：排查启动白屏问题',
      attachments: [],
      createdAt: '2026-12-14T03:00:00.000Z',
      status: 'sent' as const,
    };
    const streamingReply = {
      id: 'msg-issue-2',
      groupId: issueGroupId,
      seq: 2,
      opKey: 'op-issue-2',
      sender: AGENT_CLAUDE,
      text: '',
      attachments: [],
      createdAt: '2026-12-14T03:00:01.000Z',
      status: 'streaming' as const,
    };

    // 1. SSE message.created for seq 2 arrives BEFORE POST /api/v1/issues finishes
    useMessageStore.getState().applyRealtimeEvent({
      type: 'message.created',
      message: streamingReply,
    });
    expect(
      useMessageStore.getState().messagesByGroup[issueGroupId]?.map((m) => m.seq)
    ).toEqual([2]);

    // 2. HTTP response emits group.created with only openingMessage (seq 1)
    domainEventBus.emit({
      type: 'group.created',
      group: {
        id: issueGroupId,
        name: 'ISS-42 排查启动白屏问题',
        topic: '',
        unreadCount: 0,
        lastSeq: 1,
        readSeq: 1,
        members: [SELF_USER, AGENT_CLAUDE],
        updatedAt: '2026-12-14T03:00:00.000Z',
      },
      initialMessages: [openingMessage],
    });

    const afterGroupCreated =
      useMessageStore.getState().messagesByGroup[issueGroupId] ?? [];
    expect(afterGroupCreated.map((m) => m.seq)).toEqual([1, 2]);
    expect(afterGroupCreated[0]?.id).toBe('msg-issue-1');
    expect(afterGroupCreated[1]?.id).toBe('msg-issue-2');
    expect(afterGroupCreated[1]?.status).toBe('streaming');

    // 3. Subsequent message.delta and message.completed update seq 2 cleanly
    useMessageStore.getState().applyRealtimeEvent({
      type: 'message.delta',
      groupId: issueGroupId,
      messageId: 'msg-issue-2',
      textDelta: '已完成日志排查，根因是',
    });
    useMessageStore.getState().applyRealtimeEvent({
      type: 'message.completed',
      groupId: issueGroupId,
      messageId: 'msg-issue-2',
      status: 'sent',
      message: {
        ...streamingReply,
        text: '已完成日志排查，根因是配置缺失。',
        status: 'sent',
      },
    });

    const finalMessages =
      useMessageStore.getState().messagesByGroup[issueGroupId] ?? [];
    expect(finalMessages.map((m) => m.seq)).toEqual([1, 2]);
    expect(finalMessages[1]?.status).toBe('sent');
    expect(finalMessages[1]?.text).toBe('已完成日志排查，根因是配置缺失。');
  });

  it('merges group.joined and loadGroupMessages without regressing more-progressed realtime messages', async () => {
    const transport = await hydrateArchGroup();

    const joinedGroupId = 'grp-join-race';
    const realtimeCompleted = {
      id: 'msg-join-2',
      groupId: joinedGroupId,
      seq: 2,
      opKey: 'op-join-2',
      sender: AGENT_CLAUDE,
      text: '完整回复内容',
      attachments: [],
      createdAt: '2026-12-14T03:05:01.000Z',
      status: 'sent' as const,
    };

    useMessageStore.getState().applyRealtimeEvent({
      type: 'message.created',
      message: realtimeCompleted,
    });

    domainEventBus.emit({
      type: 'group.joined',
      group: {
        id: joinedGroupId,
        name: '加入群聊',
        topic: '',
        unreadCount: 0,
        lastSeq: 2,
        readSeq: 2,
        members: [SELF_USER, AGENT_CLAUDE],
        updatedAt: '2026-12-14T03:05:00.000Z',
      },
      messages: [
        {
          id: 'msg-join-1',
          groupId: joinedGroupId,
          seq: 1,
          opKey: 'op-join-1',
          sender: SELF_USER,
          text: '欢迎加入',
          attachments: [],
          createdAt: '2026-12-14T03:05:00.000Z',
          status: 'sent',
        },
        {
          ...realtimeCompleted,
          text: '',
          status: 'streaming',
        },
      ],
    });

    const joinedMessages =
      useMessageStore.getState().messagesByGroup[joinedGroupId] ?? [];
    expect(joinedMessages.map((m) => m.seq)).toEqual([1, 2]);
    expect(joinedMessages[1]?.status).toBe('sent');
    expect(joinedMessages[1]?.text).toBe('完整回复内容');

    // loadGroupMessages also preserves richer streaming realtime message over stale fetched shell
    const loadGroupId = 'grp-load-race';
    useMessageStore.getState().applyRealtimeEvent({
      type: 'message.created',
      message: {
        id: 'msg-load-2',
        groupId: loadGroupId,
        seq: 2,
        opKey: 'op-load-2',
        sender: AGENT_CLAUDE,
        text: '已经流式输出了一段较长内容',
        attachments: [],
        createdAt: '2026-12-14T03:06:01.000Z',
        status: 'streaming',
      },
    });
    vi.spyOn(transport, 'listMessages').mockResolvedValueOnce([
      {
        id: 'msg-load-1',
        groupId: loadGroupId,
        seq: 1,
        opKey: 'op-load-1',
        sender: SELF_USER,
        text: '第一条消息',
        attachments: [],
        createdAt: '2026-12-14T03:06:00.000Z',
        status: 'sent',
      },
      {
        id: 'msg-load-2',
        groupId: loadGroupId,
        seq: 2,
        opKey: 'op-load-2',
        sender: AGENT_CLAUDE,
        text: '',
        attachments: [],
        createdAt: '2026-12-14T03:06:01.000Z',
        status: 'streaming',
      },
    ]);

    await useMessageStore.getState().loadGroupMessages(loadGroupId);
    const loadedMessages =
      useMessageStore.getState().messagesByGroup[loadGroupId] ?? [];
    expect(loadedMessages.map((m) => m.seq)).toEqual([1, 2]);
    expect(loadedMessages[1]?.text).toBe('已经流式输出了一段较长内容');
  });

  it('delegates /new to resetGroupContext and appends a system context-reset divider without sending a human /new bubble', async () => {
    const transport = await hydrateArchGroup();
    const sendSpy = vi.spyOn(transport, 'sendMessage');
    const resetSpy = vi.spyOn(transport, 'resetGroupContext');

    await useMessageStore.getState().sendMessage('grp-arch', ' /new ');

    expect(resetSpy).toHaveBeenCalledWith('grp-arch');
    expect(sendSpy).not.toHaveBeenCalled();

    const list = useMessageStore.getState().messagesByGroup['grp-arch'] ?? [];
    const last = list[list.length - 1];
    expect(last?.kind).toBe('system');
    expect(last?.opKey?.startsWith('sys:context_reset:')).toBe(true);
    expect(last?.text).toContain('开启了新会话');
  });

  it('invalidates non-active loadedHistoryGroupIds and clears stale thinking agents on stream.reconnected', async () => {
    const transport = await hydrateArchGroup();
    const emitted: DomainEvent[] = [];
    domainEventBus.subscribe((event) => emitted.push(event));

    // Load a second group so both grp-arch (active) and grp-workbench (non-active) are marked loaded
    const listMessagesSpy = vi.spyOn(transport, 'listMessages');
    await useMessageStore.getState().loadGroupMessages('grp-workbench');
    expect(listMessagesSpy).toHaveBeenCalledTimes(1);

    // Selecting grp-arch keeps grp-arch active
    domainEventBus.emit({
      type: 'group.selected',
      groupId: 'grp-arch',
      prevReadSeq: 0,
      unreadCount: 0,
      lastSeq: 1,
    });

    // Mark agent-claude thinking in grp-workbench (stale, no streaming msg) and agent-codex thinking in grp-arch (has active streaming msg)
    useMessageStore.getState().applyRealtimeEvent({
      type: 'agent.thinking',
      groupId: 'grp-workbench',
      agentId: 'agent-claude',
      thinking: true,
    });
    useMessageStore.getState().applyRealtimeEvent({
      type: 'message.created',
      message: {
        id: 'msg-active-stream',
        groupId: 'grp-arch',
        seq: 999,
        opKey: 'op-active-stream',
        sender: {
          ...AGENT_CLAUDE,
          id: 'agent-codex',
          name: 'Codex',
        },
        text: '流式输出中',
        attachments: [],
        createdAt: '2026-12-16T00:00:00.000Z',
        status: 'streaming',
      },
    });
    useMessageStore.getState().applyRealtimeEvent({
      type: 'agent.thinking',
      groupId: 'grp-arch',
      agentId: 'agent-codex',
      thinking: true,
    });
    useMessageStore.getState().applyRealtimeEvent({
      type: 'agent.thinking',
      groupId: 'grp-arch',
      agentId: 'agent-claude',
      thinking: true,
    });

    // Trigger stream.reconnected
    useMessageStore.getState().applyRealtimeEvent({ type: 'stream.reconnected' });

    // Stale thinking agents without active streaming messages are cleared and emit group.thinking: false
    expect(
      useMessageStore.getState().thinkingAgentIdsByGroup['grp-workbench']
    ).toBeUndefined();
    expect(
      useMessageStore.getState().thinkingAgentIdsByGroup['grp-arch']
    ).toEqual(['agent-codex']);
    expect(emitted).toContainEqual({
      type: 'group.thinking',
      groupId: 'grp-workbench',
      agentId: 'agent-claude',
      thinking: false,
    });
    expect(emitted).toContainEqual({
      type: 'group.thinking',
      groupId: 'grp-arch',
      agentId: 'agent-claude',
      thinking: false,
    });

    // Non-active grp-workbench was invalidated from loadedHistoryGroupIds -> re-loading fetches again
    await useMessageStore.getState().loadGroupMessages('grp-workbench');
    expect(listMessagesSpy).toHaveBeenCalledTimes(2);
    expect(listMessagesSpy).toHaveBeenLastCalledWith('grp-workbench');

    // Active grp-arch remained loaded -> does not redundantly re-fetch via loadGroupMessages
    await useMessageStore.getState().loadGroupMessages('grp-arch');
    expect(listMessagesSpy).toHaveBeenCalledTimes(2);
  });
});
