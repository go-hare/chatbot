import { memo, useEffect, useRef, useState, type MouseEvent } from 'react';
import { MessagePrimitive, useAuiState } from '@assistant-ui/react';
import { getDesktopBridge } from '@chatbot/shared-util-desktop';
import {
  canRecallMessage,
  isAgentSender,
  resolveCollabRoleLabel,
  type ChatMessage,
  type MessageContentPart,
  type Sender,
} from '@chatbot/shared-util-domain';
import {
  AgentAvatar,
  ContextMenu,
  cn,
  type ContextMenuItem,
} from '@chatbot/shared-ui';
import { Copy, CornerUpLeft, RotateCcw } from 'lucide-react';
import { parseMessageCustomMetadata } from '../message-metadata';
import { MessageBubble } from './message-bubble';
import {
  ChatMessageContextProvider,
  useChatMessageContext,
  type ChatMessageActionsProps,
  type OptionSelectionSubmitPayload,
} from './message-context';
import { MessageHeader } from './message-header';
import {
  toReactionEntries,
  toggleReactionEntry,
  type ReactionEntry,
} from './message-reactions';
import {
  RecalledMessageRow,
  SystemMessageRow,
  UnreadDivider,
} from './system-message-row';

export {
  ChatMessageContextProvider,
  useChatMessageContext,
  type ChatMessageActionsProps,
  type OptionSelectionSubmitPayload,
};

function SenderAvatarSlot({
  sender,
  clickable,
  showStatusDot,
  onSelect,
}: {
  readonly sender: Sender;
  readonly clickable: boolean;
  readonly showStatusDot: boolean;
  readonly onSelect?: (sender: Sender) => void;
}) {
  return (
    <div className="shrink-0 pt-0.5">
      {clickable && onSelect ? (
        <button
          type="button"
          aria-label={`查看 ${sender.name} 的资料`}
          onClick={() => onSelect(sender)}
          className="cursor-pointer rounded-full transition-opacity hover:opacity-85"
        >
          <AgentAvatar sender={sender} size="md" showStatusDot={showStatusDot} />
        </button>
      ) : (
        <AgentAvatar sender={sender} size="md" showStatusDot={showStatusDot} />
      )}
    </div>
  );
}

const EMPTY_MEMBERS: readonly Sender[] = [];

export function resolveMessageCopyText(msg: ChatMessage): string {
  if (msg.text?.trim()) {
    return msg.text;
  }
  if (!msg.parts || msg.parts.length === 0) {
    return '';
  }
  const topLevelTextParts = msg.parts
    .filter(
      (part): part is Extract<MessageContentPart, { readonly type: 'text' }> =>
        part.type === 'text' && !part.parentCallId && part.text.trim().length > 0
    )
    .map((part) => part.text.trim());
  if (topLevelTextParts.length > 0) {
    return topLevelTextParts.join('\n\n');
  }
  return msg.parts
    .filter(
      (part): part is Extract<MessageContentPart, { readonly type: 'text' }> =>
        part.type === 'text' && part.text.trim().length > 0
    )
    .map((part) => part.text.trim())
    .join('\n\n');
}

export async function copyTextReliably(text: string): Promise<boolean> {
  if (!text) {
    return false;
  }

  try {
    const bridge = getDesktopBridge();
    const clipboardWriter = (
      bridge as {
        readonly clipboard?: {
          readonly writeText?: (value: string) => Promise<boolean> | boolean;
        };
      }
    ).clipboard?.writeText;
    if (typeof clipboardWriter === 'function') {
      const result = await clipboardWriter(text);
      if (result !== false) {
        return true;
      }
    }
    if (
      bridge.getCapabilities().isDesktop &&
      typeof bridge.copyText === 'function'
    ) {
      const ok = await bridge.copyText(text);
      if (ok) {
        return true;
      }
    }
  } catch {
    // Fall through to browser clipboard APIs
  }

  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to temporary textarea execCommand fallback
    }
  }

  if (typeof document !== 'undefined' && document.body) {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    textarea.style.top = '0';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    try {
      textarea.focus({ preventScroll: true });
      textarea.select();
      textarea.setSelectionRange(0, text.length);
      return typeof document.execCommand === 'function'
        ? Boolean(document.execCommand('copy'))
        : false;
    } catch {
      return false;
    } finally {
      document.body.removeChild(textarea);
    }
  }

  return false;
}

const ChatMessageItemBody = memo(function ChatMessageItemBody({
  currentUser = null,
  viewingAgent = null,
  members = EMPTY_MEMBERS,
  groupCollab,
  autoExpandLongMessages = true,
  onReply,
  onRecall,
  onToggleReaction,
  onSelectSender,
}: ChatMessageActionsProps) {
  const messageState = useAuiState((s) => s.message);
  const parsed = parseMessageCustomMetadata(
    messageState.metadata?.custom as Record<string, unknown> | undefined
  );

  const selfHuman = members.find((m) => m.kind === 'human' && m.isSelf);
  const selfId = currentUser?.id ?? selfHuman?.id ?? '';

  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const [localReactions, setLocalReactions] = useState<
    readonly ReactionEntry[]
  >(() => toReactionEntries(parsed?.chatMessage?.reactions, selfId));
  const [contextMenu, setContextMenu] = useState<{
    readonly open: boolean;
    readonly x: number;
    readonly y: number;
    readonly selectedText: string;
  }>({ open: false, x: 0, y: 0, selectedText: '' });

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const chatMessage = parsed?.chatMessage;
  if (!chatMessage && messageState.content.length === 0) {
    return null;
  }
  const replyTo = parsed?.replyTo;
  const mentionsSelf = Boolean(parsed?.mentionsSelf);
  const isNewMessage = Boolean(parsed?.isNewMessage);
  const unreadDividerCount = parsed?.unreadDividerCount ?? 0;

  if (chatMessage?.kind === 'system') {
    const isContextReset = Boolean(
      chatMessage.opKey?.startsWith('sys:context_reset:')
    );
    return (
      <SystemMessageRow
        text={chatMessage.text}
        createdAt={chatMessage.createdAt}
        variant={isContextReset ? 'context-reset' : 'default'}
      />
    );
  }

  const isViewingAgentPerspective = viewingAgent != null;
  const isRightAligned = chatMessage
    ? isViewingAgentPerspective
      ? chatMessage.sender.id === viewingAgent.id
      : chatMessage.sender.kind === 'human' && Boolean(chatMessage.sender.isSelf)
    : messageState.role === 'user';
  const isHumanSender = chatMessage
    ? chatMessage.sender.kind === 'human'
    : messageState.role === 'user';
  const isAgent = Boolean(chatMessage && isAgentSender(chatMessage.sender));
  const isOwnAgent =
    chatMessage && isAgentSender(chatMessage.sender)
      ? !chatMessage.sender.ownerId || !selfHuman
        ? true
        : chatMessage.sender.ownerId === selfHuman.id
      : false;

  if (chatMessage?.status === 'recalled') {
    return (
      <RecalledMessageRow senderName={chatMessage.sender.name ?? '成员'} />
    );
  }

  const canRecall =
    !isViewingAgentPerspective &&
    (chatMessage ? canRecallMessage(chatMessage) : false);
  const collabRoleLabel =
    isAgent && chatMessage
      ? resolveCollabRoleLabel(chatMessage.sender.id, groupCollab)
      : null;

  const reactions = onToggleReaction
    ? toReactionEntries(chatMessage?.reactions, selfId)
    : localReactions;

  const triggerCopyFeedback = () => {
    setCopied(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopied(false);
      copyTimerRef.current = null;
    }, 1500);
  };

  const handleToggleReaction = (emoji: string) => {
    if (isViewingAgentPerspective) {
      return;
    }
    if (onToggleReaction) {
      if (chatMessage) {
        onToggleReaction(chatMessage.id, emoji);
      }
      return;
    }
    setLocalReactions((prev) => toggleReactionEntry(prev, emoji));
  };

  const fullCopyText = chatMessage ? resolveMessageCopyText(chatMessage) : '';

  const handleContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    if (!chatMessage) {
      return;
    }
    event.preventDefault();
    const selectedText = window.getSelection()?.toString().trim() ?? '';
    setContextMenu({
      open: true,
      x: event.clientX,
      y: event.clientY,
      selectedText,
    });
  };

  const handleCopyText = async (overrideText?: string) => {
    const textToCopy = overrideText ?? fullCopyText;
    if (!textToCopy) {
      return;
    }
    const ok = await copyTextReliably(textToCopy);
    if (ok) {
      triggerCopyFeedback();
    }
  };

  const hasSelectedText = contextMenu.selectedText.length > 0;
  const showCopyFullMessage =
    hasSelectedText &&
    fullCopyText.trim().length > 0 &&
    fullCopyText.trim() !== contextMenu.selectedText;

  const menuItems: ContextMenuItem[] = chatMessage
    ? [
        {
          id: 'copy',
          label: '复制内容',
          icon: <Copy className="h-3.5 w-3.5" />,
          disabled: !hasSelectedText && !fullCopyText,
          onSelect: () => {
            void handleCopyText(
              hasSelectedText ? contextMenu.selectedText : fullCopyText
            );
          },
        },
        ...(showCopyFullMessage
          ? [
              {
                id: 'copy-full',
                label: '复制整条消息',
                icon: <Copy className="h-3.5 w-3.5" />,
                onSelect: () => {
                  void handleCopyText(fullCopyText);
                },
              },
            ]
          : []),
        ...(!isViewingAgentPerspective && onReply
          ? [
              {
                id: 'reply',
                label: '引用回复',
                icon: <CornerUpLeft className="h-3.5 w-3.5" />,
                onSelect: () => onReply(chatMessage),
              },
            ]
          : []),
        ...(canRecall && onRecall
          ? [
              {
                id: 'recall',
                label: '撤回消息',
                icon: <RotateCcw className="h-3.5 w-3.5" />,
                destructive: true,
                onSelect: () => onRecall(chatMessage),
              },
            ]
          : []),
      ]
    : [];

  const unreadDividerLabel = viewingAgent
    ? `${unreadDividerCount} 条新消息 · ${viewingAgent.name} 还没读`
    : `${unreadDividerCount} 条新消息`;

  return (
    <MessagePrimitive.Root
      onContextMenu={handleContextMenu}
      className="mx-auto w-full max-w-[820px] px-6"
    >
      {unreadDividerCount > 0 ? <UnreadDivider label={unreadDividerLabel} /> : null}

      <div
        className={cn(
          'group/msg flex w-full gap-3 py-2.5',
          isRightAligned ? 'justify-end' : 'justify-start'
        )}
      >
        {!isRightAligned && chatMessage ? (
          <SenderAvatarSlot
            sender={chatMessage.sender}
            clickable={Boolean(onSelectSender)}
            showStatusDot={isAgent}
            onSelect={onSelectSender}
          />
        ) : null}

        <div
          className={cn(
            'flex min-w-0 flex-col',
            isRightAligned
              ? 'max-w-[78%] items-end'
              : 'max-w-[82%] flex-1 items-start'
          )}
        >
          {chatMessage ? (
            <MessageHeader
              chatMessage={chatMessage}
              isRightAligned={isRightAligned}
              isAgent={isAgent}
              isOwnAgent={isOwnAgent}
              isViewingAgentPerspective={isViewingAgentPerspective}
              viewingAgent={viewingAgent}
              collabRoleLabel={collabRoleLabel}
              isNewMessage={isNewMessage}
              mentionsSelf={mentionsSelf}
              canRecall={canRecall}
              copied={copied}
              onCopyFeedback={() => {
                void handleCopyText(fullCopyText);
              }}
              onReply={onReply}
              onRecall={onRecall}
              onSelectSender={onSelectSender}
              onToggleReaction={handleToggleReaction}
            />
          ) : null}

          <MessageBubble
            chatMessage={chatMessage}
            replyTo={replyTo}
            members={members}
            isRightAligned={isRightAligned}
            isHumanSender={isHumanSender}
            isViewingAgentPerspective={isViewingAgentPerspective}
            autoExpandLongMessages={autoExpandLongMessages}
            reactions={reactions}
            onToggleReaction={handleToggleReaction}
          />
        </div>

        {isRightAligned && chatMessage ? (
          <SenderAvatarSlot
            sender={chatMessage.sender}
            clickable={Boolean(onSelectSender && isAgent)}
            showStatusDot={isAgent}
            onSelect={onSelectSender}
          />
        ) : null}
      </div>

      <ContextMenu
        open={contextMenu.open}
        x={contextMenu.x}
        y={contextMenu.y}
        items={menuItems}
        onClose={() => setContextMenu((prev) => ({ ...prev, open: false }))}
      />
    </MessagePrimitive.Root>
  );
});

export const ChatMessageItem = memo(function ChatMessageItem() {
  const ctx = useChatMessageContext();
  return (
    <ChatMessageItemBody
      currentUser={ctx?.currentUser}
      viewingAgent={ctx?.viewingAgent}
      members={ctx?.members}
      groupCollab={ctx?.groupCollab}
      autoExpandLongMessages={ctx?.autoExpandLongMessages}
      onReply={ctx?.onReply}
      onRecall={ctx?.onRecall}
      onToggleReaction={ctx?.onToggleReaction}
      onSelectSender={ctx?.onSelectSender}
    />
  );
});

export function createChatMessageItem(props: ChatMessageActionsProps) {
  return memo(function BoundChatMessageItem() {
    const ctx = useChatMessageContext();
    const merged = ctx ? { ...props, ...ctx } : props;
    return (
      <ChatMessageItemBody
        currentUser={merged.currentUser}
        viewingAgent={merged.viewingAgent}
        members={merged.members}
        groupCollab={merged.groupCollab}
        autoExpandLongMessages={merged.autoExpandLongMessages}
        onReply={merged.onReply}
        onRecall={merged.onRecall}
        onToggleReaction={merged.onToggleReaction}
        onSelectSender={merged.onSelectSender}
      />
    );
  });
}
