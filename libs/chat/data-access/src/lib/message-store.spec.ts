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
});
