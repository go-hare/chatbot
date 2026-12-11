import {
  getDesktopBridge,
  type DesktopBridge,
  type DesktopNotificationPayload,
} from '@chatbot/shared-util-desktop';
import {
  isSelfSender,
  type ChatGroup,
  type ChatMessage,
  type RealtimeEvent,
  type Sender,
} from '@chatbot/shared-util-domain';

const MAX_NOTIFIED_MESSAGE_IDS = 256;
const MAX_NOTIFICATION_BODY_LENGTH = 140;

let chatTimelineVisible = true;

export function setChatTimelineVisible(visible: boolean): void {
  chatTimelineVisible = visible;
}

export function isChatTimelineVisible(): boolean {
  return chatTimelineVisible;
}

function isContextSelfSender(
  sender: Sender,
  currentUserId: string | null | undefined
): boolean {
  if (currentUserId) {
    return sender.kind === 'human' && sender.id === currentUserId;
  }
  return isSelfSender(sender);
}

function safeShowNotification(
  showNotification: NotificationDispatchContext['showNotification'],
  payload: DesktopNotificationPayload
): void {
  try {
    void Promise.resolve(showNotification(payload)).catch(() => undefined);
  } catch {
    // Ignore synchronous notification errors
  }
}

export interface NotificationDispatchContext {
  readonly notificationsEnabled: boolean;
  readonly soundEnabled: boolean;
  readonly activeGroupId: string | null;
  readonly currentUserId?: string | null;
  readonly ownAgentIds?: readonly string[];
  readonly findGroup: (groupId: string) => ChatGroup | undefined;
  readonly findMessage: (
    groupId: string,
    messageId: string
  ) => ChatMessage | undefined;
  readonly showNotification: (
    payload: DesktopNotificationPayload
  ) => Promise<void> | void;
  readonly isWindowBackgrounded?: () => boolean;
  readonly isChatTimelineVisible?: () => boolean;
}

export interface NotificationDispatcher {
  attachWindowFocusListener(onWindowFocusRegained?: () => void): void;
  detachWindowFocusListener(): void;
  reset(): void;
  isWindowBackgrounded(): boolean;
  handleRealtimeNotificationEvent(
    event: RealtimeEvent,
    ctx: NotificationDispatchContext
  ): void;
}

export function formatNotificationBody(message: ChatMessage): string {
  const normalized = message.text.replace(/\s+/g, ' ').trim();
  if (normalized.length > 0) {
    if (normalized.length <= MAX_NOTIFICATION_BODY_LENGTH) {
      return normalized;
    }
    return `${normalized.slice(0, MAX_NOTIFICATION_BODY_LENGTH - 1).trimEnd()}…`;
  }
  if (message.attachments && message.attachments.length > 0) {
    return '发送了附件';
  }
  return '发来一条新消息';
}

function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && Boolean(document.hidden);
}

function isDocumentBackgrounded(): boolean {
  if (typeof document === 'undefined') {
    return false;
  }
  if (document.hidden) {
    return true;
  }
  return typeof document.hasFocus === 'function' && !document.hasFocus();
}

export function createNotificationDispatcher(
  getBridge: () => DesktopBridge = getDesktopBridge
): NotificationDispatcher {
  let desktopWindowFocused: boolean | null = null;
  let unsubscribeWindowState: (() => void) | null = null;
  let unsubscribeBrowserListeners: (() => void) | null = null;
  const notifiedMessageIds = new Set<string>();

  const rememberNotified = (messageId: string): boolean => {
    if (notifiedMessageIds.has(messageId)) {
      return false;
    }
    if (notifiedMessageIds.size >= MAX_NOTIFIED_MESSAGE_IDS) {
      const oldest = notifiedMessageIds.values().next().value;
      if (oldest !== undefined) {
        notifiedMessageIds.delete(oldest);
      }
    }
    notifiedMessageIds.add(messageId);
    return true;
  };

  const isWindowBackgrounded = (): boolean => {
    const documentHidden = isDocumentHidden();
    if (desktopWindowFocused !== null) {
      return !desktopWindowFocused || documentHidden;
    }
    return isDocumentBackgrounded();
  };

  const detachWindowFocusListener = (): void => {
    unsubscribeWindowState?.();
    unsubscribeWindowState = null;
    unsubscribeBrowserListeners?.();
    unsubscribeBrowserListeners = null;
    desktopWindowFocused = null;
  };

  const attachWindowFocusListener = (
    onWindowFocusRegained?: () => void
  ): void => {
    detachWindowFocusListener();

    const bridge = getBridge();
    if (typeof bridge.onWindowStateChange === 'function') {
      unsubscribeWindowState = bridge.onWindowStateChange((state) => {
        const prevFocused = desktopWindowFocused;
        desktopWindowFocused = state.isFocused;
        if (prevFocused === false && state.isFocused && !isDocumentHidden()) {
          onWindowFocusRegained?.();
        }
      });
    }

    const cleanups: Array<() => void> = [];
    if (
      typeof window !== 'undefined' &&
      typeof window.addEventListener === 'function'
    ) {
      const handleWindowFocus = () => {
        if (desktopWindowFocused === null && !isDocumentHidden()) {
          onWindowFocusRegained?.();
        }
      };
      window.addEventListener('focus', handleWindowFocus);
      cleanups.push(() =>
        window.removeEventListener('focus', handleWindowFocus)
      );
    }
    if (
      typeof document !== 'undefined' &&
      typeof document.addEventListener === 'function'
    ) {
      const handleVisibilityChange = () => {
        if (
          !document.hidden &&
          (desktopWindowFocused === null || desktopWindowFocused)
        ) {
          onWindowFocusRegained?.();
        }
      };
      document.addEventListener('visibilitychange', handleVisibilityChange);
      cleanups.push(() =>
        document.removeEventListener('visibilitychange', handleVisibilityChange)
      );
    }
    if (cleanups.length > 0) {
      unsubscribeBrowserListeners = () => {
        for (const cleanup of cleanups) {
          cleanup();
        }
      };
    }
  };

  const reset = (): void => {
    detachWindowFocusListener();
    notifiedMessageIds.clear();
  };

  const dispatchMessage = (
    message: ChatMessage,
    ctx: NotificationDispatchContext
  ): void => {
    if (
      isContextSelfSender(message.sender, ctx.currentUserId) ||
      message.kind === 'system' ||
      message.status === 'recalled'
    ) {
      return;
    }

    const targetGroup = ctx.findGroup(message.groupId);
    if (targetGroup?.muted) {
      return;
    }

    const backgrounded = ctx.isWindowBackgrounded
      ? ctx.isWindowBackgrounded()
      : isWindowBackgrounded();
    const timelineVisible = ctx.isChatTimelineVisible
      ? ctx.isChatTimelineVisible()
      : isChatTimelineVisible();
    if (
      message.groupId === ctx.activeGroupId &&
      !backgrounded &&
      timelineVisible
    ) {
      return;
    }

    if (!rememberNotified(message.id)) {
      return;
    }

    const subtitle =
      targetGroup && targetGroup.name !== message.sender.name
        ? targetGroup.name
        : undefined;

    safeShowNotification(ctx.showNotification, {
      title: message.sender.name,
      ...(subtitle ? { subtitle } : {}),
      body: formatNotificationBody(message),
      groupId: message.groupId,
      silent: !ctx.soundEnabled,
    });
  };

  const handleRealtimeNotificationEvent = (
    event: RealtimeEvent,
    ctx: NotificationDispatchContext
  ): void => {
    if (!ctx.notificationsEnabled) {
      return;
    }

    if (event.type === 'message.created') {
      const { message } = event;
      if (
        isContextSelfSender(message.sender, ctx.currentUserId) ||
        message.kind === 'system'
      ) {
        return;
      }
      if (message.status === 'streaming') {
        return;
      }
      if (
        message.status === 'cancelled' &&
        message.text.trim().length === 0 &&
        (message.attachments?.length ?? 0) === 0
      ) {
        return;
      }
      dispatchMessage(message, ctx);
      return;
    }

    if (event.type === 'message.completed') {
      const message =
        ctx.findMessage(event.groupId, event.messageId) ?? event.message;
      if (
        !message ||
        isContextSelfSender(message.sender, ctx.currentUserId) ||
        message.kind === 'system'
      ) {
        return;
      }
      const isCancelled =
        event.status === 'cancelled' || message.status === 'cancelled';
      if (
        isCancelled &&
        message.text.trim().length === 0 &&
        (message.attachments?.length ?? 0) === 0
      ) {
        return;
      }
      dispatchMessage(message, ctx);
      return;
    }

    if (
      event.type === 'contacts.updated' &&
      event.reason === 'friend_request_created' &&
      event.request
    ) {
      const { request } = event;
      if (isContextSelfSender(request.from, ctx.currentUserId)) {
        return;
      }
      const ownedTargetIds = new Set<string>(
        ctx.currentUserId
          ? [ctx.currentUserId, ...(ctx.ownAgentIds ?? [])]
          : []
      );
      if (ownedTargetIds.has(request.from.id)) {
        return;
      }
      const isTargetedToSelfOrOwnAgent = ctx.currentUserId
        ? ownedTargetIds.has(request.to.id)
        : isSelfSender(request.to);
      if (!isTargetedToSelfOrOwnAgent) {
        return;
      }
      if (!rememberNotified(`friend-request:${request.id}`)) {
        return;
      }
      const normalizedNote = request.note?.replace(/\s+/g, ' ').trim();
      const body = normalizedNote
        ? normalizedNote.length <= MAX_NOTIFICATION_BODY_LENGTH
          ? normalizedNote
          : `${normalizedNote.slice(0, MAX_NOTIFICATION_BODY_LENGTH - 1).trimEnd()}…`
        : '请求添加你为好友';
      safeShowNotification(ctx.showNotification, {
        title: request.from.name,
        subtitle: '新的好友申请',
        body,
        silent: !ctx.soundEnabled,
      });
    }
  };

  return {
    attachWindowFocusListener,
    detachWindowFocusListener,
    reset,
    isWindowBackgrounded,
    handleRealtimeNotificationEvent,
  };
}

const defaultDispatcher = createNotificationDispatcher();

export function attachWindowFocusListener(
  onWindowFocusRegained?: () => void
): void {
  defaultDispatcher.attachWindowFocusListener(onWindowFocusRegained);
}

export function detachWindowFocusListener(): void {
  defaultDispatcher.detachWindowFocusListener();
}

export function resetNotificationState(): void {
  chatTimelineVisible = true;
  defaultDispatcher.reset();
}

export function isNotificationWindowBackgrounded(): boolean {
  return defaultDispatcher.isWindowBackgrounded();
}

export function handleRealtimeNotificationEvent(
  event: RealtimeEvent,
  ctx: NotificationDispatchContext
): void {
  defaultDispatcher.handleRealtimeNotificationEvent(event, ctx);
}
