import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  DesktopBridge,
  DesktopCapabilities,
  DesktopNotificationPayload,
  DesktopWindowState,
} from '@chatbot/shared-util-desktop';
import type {
  AgentSender,
  ChatGroup,
  ChatMessage,
  HumanSender,
} from '@chatbot/shared-util-domain';
import {
  createNotificationDispatcher,
  formatNotificationBody,
  resetNotificationState,
  setChatTimelineVisible,
  type NotificationDispatchContext,
} from './notification-dispatcher';

const SELF_USER: HumanSender = {
  kind: 'human',
  id: 'user-self',
  name: '林深',
  isSelf: true,
};

const OTHER_HUMAN: HumanSender = {
  kind: 'human',
  id: 'user-zhou',
  name: '周云',
  isSelf: false,
};

const AGENT_CLAUDE: AgentSender = {
  kind: 'agent',
  id: 'agent-claude',
  name: 'Claude 架构师',
  platform: 'claude',
  badge: 'Claude',
  wakeState: 'online',
};

const ACTIVE_GROUP: ChatGroup = {
  id: 'grp-active',
  name: '核心架构群',
  topic: '系统设计',
  unreadCount: 0,
  lastSeq: 10,
  readSeq: 10,
  members: [SELF_USER, OTHER_HUMAN, AGENT_CLAUDE],
  updatedAt: '2026-12-11T00:00:00.000Z',
};

const OTHER_GROUP: ChatGroup = {
  id: 'grp-other',
  name: '发布协作群',
  topic: '发布清单',
  unreadCount: 1,
  lastSeq: 5,
  readSeq: 4,
  members: [SELF_USER, AGENT_CLAUDE],
  updatedAt: '2026-12-11T00:00:00.000Z',
};

const DIRECT_GROUP: ChatGroup = {
  id: 'grp-direct',
  name: 'Claude 架构师',
  topic: '私聊',
  unreadCount: 0,
  lastSeq: 2,
  readSeq: 2,
  isDirect: true,
  members: [SELF_USER, AGENT_CLAUDE],
  updatedAt: '2026-12-11T00:00:00.000Z',
};

const MUTED_GROUP: ChatGroup = {
  ...OTHER_GROUP,
  id: 'grp-muted',
  name: '静音群',
  muted: true,
};

function makeMessage(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'msg-1',
    groupId: ACTIVE_GROUP.id,
    seq: 11,
    opKey: 'op-1',
    sender: AGENT_CLAUDE,
    text: '构建已经通过验证。',
    attachments: [],
    createdAt: '2026-12-11T00:01:00.000Z',
    status: 'sent',
    ...overrides,
  };
}

function createStubBridge(
  onSubscribe?: (listener: (state: DesktopWindowState) => void) => () => void
): DesktopBridge {
  const capabilities: DesktopCapabilities = {
    isDesktop: true,
    platform: 'electron-mac',
    supportsNativeNotifications: true,
    supportsLocalAgentFallback: true,
    supportsGlobalShortcut: false,
    supportsNativeWebView: true,
    supportsDaemonManager: true,
    supportsTrafficLightInset: true,
    isFullscreen: false,
  };
  return {
    getCapabilities: () => capabilities,
    showNotification: vi.fn(async () => undefined),
    setBadgeCount: vi.fn(async () => undefined),
    copyText: vi.fn(async () => true),
    requestLocalAgentConsent: vi.fn(async () => ({ granted: false })),
    openExternal: vi.fn(async () => true),
    onWindowStateChange: onSubscribe,
  };
}

describe('notification-dispatcher', () => {
  afterEach(() => {
    resetNotificationState();
    vi.restoreAllMocks();
  });

  function createContext(
    overrides: Partial<NotificationDispatchContext> & {
      readonly messages?: readonly ChatMessage[];
      readonly groups?: readonly ChatGroup[];
    } = {}
  ): {
    readonly ctx: NotificationDispatchContext;
    readonly showNotification: ReturnType<
      typeof vi.fn<(payload: DesktopNotificationPayload) => void>
    >;
  } {
    const groups = overrides.groups ?? [
      ACTIVE_GROUP,
      OTHER_GROUP,
      DIRECT_GROUP,
      MUTED_GROUP,
    ];
    const messages = overrides.messages ?? [];
    const showNotification = vi.fn<(payload: DesktopNotificationPayload) => void>();

    const ctx: NotificationDispatchContext = {
      notificationsEnabled: overrides.notificationsEnabled ?? true,
      soundEnabled: overrides.soundEnabled ?? false,
      activeGroupId:
        overrides.activeGroupId !== undefined
          ? overrides.activeGroupId
          : ACTIVE_GROUP.id,
      findGroup:
        overrides.findGroup ??
        ((groupId) => groups.find((group) => group.id === groupId)),
      findMessage:
        overrides.findMessage ??
        ((groupId, messageId) =>
          messages.find(
            (message) =>
              message.groupId === groupId && message.id === messageId
          )),
      showNotification: overrides.showNotification ?? showNotification,
      ...(overrides.currentUserId !== undefined
        ? { currentUserId: overrides.currentUserId }
        : {}),
      ...(overrides.ownAgentIds !== undefined
        ? { ownAgentIds: overrides.ownAgentIds }
        : {}),
      ...(overrides.isWindowBackgrounded
        ? { isWindowBackgrounded: overrides.isWindowBackgrounded }
        : {}),
    };

    return { ctx, showNotification };
  }

  it('suppresses active group when focused, but notifies active group when backgrounded via Electron window state', () => {
    const windowStateListeners: Array<(state: DesktopWindowState) => void> = [];
    const emitWindowState = (state: DesktopWindowState): void => {
      for (const listener of windowStateListeners) {
        listener(state);
      }
    };
    const unsubscribe = vi.fn();
    const bridge = createStubBridge((listener) => {
      windowStateListeners.push(listener);
      return unsubscribe;
    });
    const dispatcher = createNotificationDispatcher(() => bridge);
    dispatcher.attachWindowFocusListener();

    // Window focused -> active group is suppressed
    emitWindowState({
      isFullscreen: false,
      isFocused: true,
      platform: 'electron-mac',
    });

    const { ctx: focusedCtx, showNotification } = createContext({
      soundEnabled: true,
    });
    dispatcher.handleRealtimeNotificationEvent(
      {
        type: 'message.created',
        message: makeMessage({ id: 'msg-focused', groupId: ACTIVE_GROUP.id }),
      },
      focusedCtx
    );
    expect(showNotification).not.toHaveBeenCalled();

    // Window blurred / hidden -> active group notifies with subtitle and silent: false
    emitWindowState({
      isFullscreen: false,
      isFocused: false,
      platform: 'electron-mac',
    });

    dispatcher.handleRealtimeNotificationEvent(
      {
        type: 'message.created',
        message: makeMessage({
          id: 'msg-bg',
          groupId: ACTIVE_GROUP.id,
          text: '后台收到了新的回复',
        }),
      },
      focusedCtx
    );
    expect(showNotification).toHaveBeenCalledTimes(1);
    expect(showNotification).toHaveBeenCalledWith({
      title: 'Claude 架构师',
      subtitle: '核心架构群',
      body: '后台收到了新的回复',
      groupId: ACTIVE_GROUP.id,
      silent: false,
    });

    dispatcher.reset();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('notifies non-active group even when focused, and suppresses muted groups or disabled notifications', () => {
    const dispatcher = createNotificationDispatcher();
    const { ctx, showNotification } = createContext({
      soundEnabled: false,
      isWindowBackgrounded: () => false,
    });

    // Non-active group notifies even while window is focused
    dispatcher.handleRealtimeNotificationEvent(
      {
        type: 'message.created',
        message: makeMessage({
          id: 'msg-other',
          groupId: OTHER_GROUP.id,
          sender: OTHER_HUMAN,
          text: '发版窗口已经打开',
        }),
      },
      ctx
    );
    expect(showNotification).toHaveBeenCalledTimes(1);
    expect(showNotification).toHaveBeenCalledWith({
      title: '周云',
      subtitle: '发布协作群',
      body: '发版窗口已经打开',
      groupId: OTHER_GROUP.id,
      silent: true,
    });

    // Direct group with same name as sender omits subtitle
    dispatcher.handleRealtimeNotificationEvent(
      {
        type: 'message.created',
        message: makeMessage({
          id: 'msg-direct',
          groupId: DIRECT_GROUP.id,
          sender: AGENT_CLAUDE,
          text: '私聊测试',
        }),
      },
      ctx
    );
    expect(showNotification).toHaveBeenCalledTimes(2);
    expect(showNotification).toHaveBeenLastCalledWith({
      title: 'Claude 架构师',
      body: '私聊测试',
      groupId: DIRECT_GROUP.id,
      silent: true,
    });

    // Muted group suppressed
    dispatcher.handleRealtimeNotificationEvent(
      {
        type: 'message.created',
        message: makeMessage({
          id: 'msg-muted',
          groupId: MUTED_GROUP.id,
          text: '静音群消息',
        }),
      },
      ctx
    );
    expect(showNotification).toHaveBeenCalledTimes(2);

    // notificationsEnabled = false suppresses everything
    const { ctx: disabledCtx, showNotification: disabledNotify } =
      createContext({
        notificationsEnabled: false,
        isWindowBackgrounded: () => true,
      });
    dispatcher.handleRealtimeNotificationEvent(
      {
        type: 'message.created',
        message: makeMessage({
          id: 'msg-disabled',
          groupId: OTHER_GROUP.id,
          text: '不会触发',
        }),
      },
      disabledCtx
    );
    expect(disabledNotify).not.toHaveBeenCalled();
  });

  it('defers streaming Agent replies until message.completed and carries final normalized snippet', () => {
    const dispatcher = createNotificationDispatcher();
    const streamingMsg = makeMessage({
      id: 'msg-stream-1',
      groupId: ACTIVE_GROUP.id,
      sender: AGENT_CLAUDE,
      text: '',
      status: 'streaming',
    });
    const completedText = `已完成分析：\n\n${'核心结论很长 '.repeat(30)}`;
    const completedMsg: ChatMessage = {
      ...streamingMsg,
      text: completedText,
      status: 'sent',
    };

    let storedMessages: readonly ChatMessage[] = [streamingMsg];
    const { ctx, showNotification } = createContext({
      soundEnabled: true,
      isWindowBackgrounded: () => true,
      findMessage: (groupId, messageId) =>
        storedMessages.find(
          (m) => m.groupId === groupId && m.id === messageId
        ),
    });

    // message.created with status streaming does NOT notify early
    dispatcher.handleRealtimeNotificationEvent(
      { type: 'message.created', message: streamingMsg },
      ctx
    );
    expect(showNotification).not.toHaveBeenCalled();

    // Once completed, message.completed notifies once with truncated snippet
    storedMessages = [completedMsg];
    dispatcher.handleRealtimeNotificationEvent(
      {
        type: 'message.completed',
        groupId: ACTIVE_GROUP.id,
        messageId: streamingMsg.id,
        status: 'sent',
      },
      ctx
    );

    expect(showNotification).toHaveBeenCalledTimes(1);
    const payload = showNotification.mock.calls[0]?.[0];
    expect(payload).toBeDefined();
    expect(payload?.title).toBe('Claude 架构师');
    expect(payload?.subtitle).toBe('核心架构群');
    expect(payload?.silent).toBe(false);
    expect(payload?.body.endsWith('…')).toBe(true);
    expect(payload?.body.length).toBeLessThanOrEqual(140);
    expect(payload?.body.includes('\n')).toBe(false);

    // Duplicate message.completed never notifies twice
    dispatcher.handleRealtimeNotificationEvent(
      {
        type: 'message.completed',
        groupId: ACTIVE_GROUP.id,
        messageId: streamingMsg.id,
        status: 'sent',
      },
      ctx
    );
    expect(showNotification).toHaveBeenCalledTimes(1);
  });

  it('deduplicates repeated events and ignores self messages, system notices, and cancelled empty replies', () => {
    const dispatcher = createNotificationDispatcher();
    const cancelledEmpty = makeMessage({
      id: 'msg-cancelled-empty',
      groupId: OTHER_GROUP.id,
      text: '   ',
      status: 'cancelled',
    });
    const cancelledWithPartialText = makeMessage({
      id: 'msg-cancelled-partial',
      groupId: OTHER_GROUP.id,
      text: '已经输出了一半的结果',
      status: 'cancelled',
    });
    const { ctx, showNotification } = createContext({
      isWindowBackgrounded: () => true,
      messages: [cancelledEmpty, cancelledWithPartialText],
    });

    // Self message ignored
    dispatcher.handleRealtimeNotificationEvent(
      {
        type: 'message.created',
        message: makeMessage({
          id: 'msg-self',
          groupId: OTHER_GROUP.id,
          sender: SELF_USER,
          text: '我自己发的消息',
        }),
      },
      ctx
    );

    // System message ignored
    dispatcher.handleRealtimeNotificationEvent(
      {
        type: 'message.created',
        message: makeMessage({
          id: 'msg-system',
          groupId: OTHER_GROUP.id,
          kind: 'system',
          sender: OTHER_HUMAN,
          text: '周云 加入了群聊',
        }),
      },
      ctx
    );

    // Cancelled empty streaming reply ignored
    dispatcher.handleRealtimeNotificationEvent(
      {
        type: 'message.completed',
        groupId: OTHER_GROUP.id,
        messageId: cancelledEmpty.id,
        status: 'cancelled',
      },
      ctx
    );

    expect(showNotification).not.toHaveBeenCalled();

    // Cancelled reply with partial text still notifies once
    dispatcher.handleRealtimeNotificationEvent(
      {
        type: 'message.completed',
        groupId: OTHER_GROUP.id,
        messageId: cancelledWithPartialText.id,
        status: 'cancelled',
      },
      ctx
    );
    expect(showNotification).toHaveBeenCalledTimes(1);
    expect(showNotification).toHaveBeenLastCalledWith(
      expect.objectContaining({
        body: '已经输出了一半的结果',
      })
    );

    // Duplicate message.created for same ID ignored
    const normalMsg = makeMessage({
      id: 'msg-dup',
      groupId: OTHER_GROUP.id,
      text: '只提醒一次',
    });
    dispatcher.handleRealtimeNotificationEvent(
      { type: 'message.created', message: normalMsg },
      ctx
    );
    dispatcher.handleRealtimeNotificationEvent(
      { type: 'message.created', message: normalMsg },
      ctx
    );
    expect(showNotification).toHaveBeenCalledTimes(2);
  });

  it('formats attachment-only and empty message fallbacks cleanly', () => {
    expect(
      formatNotificationBody(
        makeMessage({
          text: '   ',
          attachments: [
            {
              id: 'att-1',
              name: 'spec.pdf',
              mimeType: 'application/pdf',
              size: 1024,
              url: '/files/spec.pdf',
            },
          ],
        })
      )
    ).toBe('发送了附件');

    expect(
      formatNotificationBody(
        makeMessage({
          text: '',
          attachments: [],
        })
      )
    ).toBe('发来一条新消息');
  });

  it('dispatches desktop notification for incoming friend_request_created addressed to self or own Agent and ignores self-originated or unrelated requests', () => {
    const dispatcher = createNotificationDispatcher();
    const { ctx, showNotification } = createContext({
      soundEnabled: true,
      currentUserId: SELF_USER.id,
      ownAgentIds: [AGENT_CLAUDE.id],
    });

    // Incoming friend request to self -> notifies once with note
    dispatcher.handleRealtimeNotificationEvent(
      {
        type: 'contacts.updated',
        reason: 'friend_request_created',
        request: {
          id: 'fr-notify-1',
          from: OTHER_HUMAN,
          to: SELF_USER,
          note: '一起讨论新架构',
          createdAt: '2026-12-11T00:00:00.000Z',
        },
      },
      ctx
    );
    expect(showNotification).toHaveBeenCalledTimes(1);
    expect(showNotification).toHaveBeenLastCalledWith({
      title: '周云',
      subtitle: '新的好友申请',
      body: '一起讨论新架构',
      silent: false,
    });

    // Duplicate friend_request_created is deduplicated
    dispatcher.handleRealtimeNotificationEvent(
      {
        type: 'contacts.updated',
        reason: 'friend_request_created',
        request: {
          id: 'fr-notify-1',
          from: OTHER_HUMAN,
          to: SELF_USER,
          note: '一起讨论新架构',
          createdAt: '2026-12-11T00:00:00.000Z',
        },
      },
      ctx
    );
    expect(showNotification).toHaveBeenCalledTimes(1);

    // Incoming friend request to own Agent without note -> falls back to default body
    dispatcher.handleRealtimeNotificationEvent(
      {
        type: 'contacts.updated',
        reason: 'friend_request_created',
        request: {
          id: 'fr-notify-2',
          from: OTHER_HUMAN,
          to: AGENT_CLAUDE,
          createdAt: '2026-12-11T00:00:00.000Z',
        },
      },
      ctx
    );
    expect(showNotification).toHaveBeenCalledTimes(2);
    expect(showNotification).toHaveBeenLastCalledWith({
      title: '周云',
      subtitle: '新的好友申请',
      body: '请求添加你为好友',
      silent: false,
    });

    // Outgoing friend request from self to someone else -> suppressed
    dispatcher.handleRealtimeNotificationEvent(
      {
        type: 'contacts.updated',
        reason: 'friend_request_created',
        request: {
          id: 'fr-notify-3',
          from: SELF_USER,
          to: OTHER_HUMAN,
          note: '我发出的',
          createdAt: '2026-12-11T00:00:00.000Z',
        },
      },
      ctx
    );
    expect(showNotification).toHaveBeenCalledTimes(2);

    // Own-agent-to-self friend request -> suppressed
    dispatcher.handleRealtimeNotificationEvent(
      {
        type: 'contacts.updated',
        reason: 'friend_request_created',
        request: {
          id: 'fr-notify-own-agent',
          from: AGENT_CLAUDE,
          to: SELF_USER,
          createdAt: '2026-12-11T00:00:00.000Z',
        },
      },
      ctx
    );
    expect(showNotification).toHaveBeenCalledTimes(2);

    // Without currentUserId, agents in ownAgentIds are NOT treated as owned
    const { ctx: noUserCtx, showNotification: noUserNotify } = createContext({
      currentUserId: null,
      ownAgentIds: [AGENT_CLAUDE.id],
    });
    dispatcher.handleRealtimeNotificationEvent(
      {
        type: 'contacts.updated',
        reason: 'friend_request_created',
        request: {
          id: 'fr-notify-no-user',
          from: OTHER_HUMAN,
          to: AGENT_CLAUDE,
          createdAt: '2026-12-11T00:00:00.000Z',
        },
      },
      noUserCtx
    );
    expect(noUserNotify).not.toHaveBeenCalled();
  });

  it('resolves self strictly against currentUserId, gates on chat timeline visibility, safely catches rejected showNotification, and invokes onWindowFocusRegained', async () => {
    const windowStateListeners: Array<(state: DesktopWindowState) => void> = [];
    const bridge = createStubBridge((listener) => {
      windowStateListeners.push(listener);
      return () => undefined;
    });
    const dispatcher = createNotificationDispatcher(() => bridge);
    const onFocusRegained = vi.fn();
    dispatcher.attachWindowFocusListener(onFocusRegained);

    // Electron focus flip false -> true triggers onWindowFocusRegained
    windowStateListeners[0]?.({
      isFullscreen: false,
      isFocused: false,
      platform: 'electron-mac',
    });
    expect(onFocusRegained).not.toHaveBeenCalled();
    windowStateListeners[0]?.({
      isFullscreen: false,
      isFocused: true,
      platform: 'electron-mac',
    });
    expect(onFocusRegained).toHaveBeenCalledTimes(1);

    // Peer human with spoofed isSelf: true STILL notifies when currentUserId differs
    const rejectingShow = vi
      .fn<(payload: DesktopNotificationPayload) => Promise<void>>()
      .mockRejectedValue(new Error('UNErrorDomain'));
    const { ctx } = createContext({
      currentUserId: SELF_USER.id,
      isWindowBackgrounded: () => false,
      showNotification: rejectingShow,
    });

    // When chat timeline is NOT visible (e.g. Knowledge/Issues view), active group STILL notifies while window is focused
    setChatTimelineVisible(false);
    dispatcher.handleRealtimeNotificationEvent(
      {
        type: 'message.created',
        message: makeMessage({
          id: 'msg-spoofed-peer-hidden-chat',
          groupId: ACTIVE_GROUP.id,
          sender: { ...OTHER_HUMAN, isSelf: true },
          text: '切到知识库时发来的消息',
        }),
      },
      ctx
    );
    expect(rejectingShow).toHaveBeenCalledTimes(1);
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Self user with isSelf: false is STILL suppressed when sender.id === currentUserId
    dispatcher.handleRealtimeNotificationEvent(
      {
        type: 'message.created',
        message: makeMessage({
          id: 'msg-self-false-flag',
          groupId: OTHER_GROUP.id,
          sender: { ...SELF_USER, isSelf: false },
          text: '我在其他设备发的消息',
        }),
      },
      ctx
    );
    expect(rejectingShow).toHaveBeenCalledTimes(1);

    dispatcher.reset();

    // Browser mode (no onWindowStateChange) triggers onWindowFocusRegained on window focus & visibilitychange
    const browserDispatcher = createNotificationDispatcher(() => ({
      ...createStubBridge(),
      onWindowStateChange: undefined,
    }));
    const browserFocusSpy = vi.fn();
    browserDispatcher.attachWindowFocusListener(browserFocusSpy);
    window.dispatchEvent(new Event('focus'));
    expect(browserFocusSpy).toHaveBeenCalledTimes(1);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(browserFocusSpy).toHaveBeenCalledTimes(2);
    browserDispatcher.reset();
  });
});
