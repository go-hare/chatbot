import { useState, type MouseEvent } from 'react';
import {
  ActionBarPrimitive,
  MessagePrimitive,
  useAuiState,
} from '@assistant-ui/react';
import {
  canRecallMessage,
  isAgentSender,
  type AgentSender,
  type ChatMessage,
  type Sender,
} from '@chatbot/shared-domain';
import {
  AgentAvatar,
  ContextMenu,
  cn,
  type ContextMenuItem,
} from '@chatbot/ui';
import {
  Check,
  CheckCircle2,
  Copy,
  CornerUpLeft,
  RotateCcw,
  SmilePlus,
} from 'lucide-react';
import { AttachmentCards } from './attachment-cards';
import { MarkdownText } from './markdown-text';
import { parseMessageCustomMetadata } from './message-metadata';
import { ReasoningBlock } from './reasoning-block';

export interface ChatMessageActionsProps {
  readonly viewingAgent?: AgentSender | null;
  readonly onReply?: (message: ChatMessage) => void;
  readonly onRecall?: (message: ChatMessage) => void;
  readonly onSelectSender?: (sender: Sender) => void;
}

const QUICK_REACTIONS = ['👍', '❤️', '🎉', '👀'] as const;

function formatMessageTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return date.toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function BubbleMarkdown() {
  return <MarkdownText />;
}

export function createChatMessageItem({
  viewingAgent = null,
  onReply,
  onRecall,
  onSelectSender,
}: ChatMessageActionsProps) {
  return function ChatMessageItem() {
    const messageState = useAuiState((s) => s.message);
    const parsed = parseMessageCustomMetadata(
      messageState.metadata?.custom as Record<string, unknown> | undefined
    );

    const [copied, setCopied] = useState(false);
    const [reactionPickerOpen, setReactionPickerOpen] = useState(false);
    const [reactions, setReactions] = useState<readonly string[]>([]);
    const [contextMenu, setContextMenu] = useState<{
      open: boolean;
      x: number;
      y: number;
    }>({ open: false, x: 0, y: 0 });

    const chatMessage = parsed?.chatMessage;
    const replyTo = parsed?.replyTo;
    const mentionsSelf = Boolean(parsed?.mentionsSelf);
    const isNewMessage = Boolean(parsed?.isNewMessage);
    const unreadDividerCount = parsed?.unreadDividerCount ?? 0;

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
    const isRecalled = chatMessage?.status === 'recalled';
    const canRecall =
      !isViewingAgentPerspective &&
      (chatMessage ? canRecallMessage(chatMessage) : false);
    const isSelfOutgoing =
      !isViewingAgentPerspective &&
      (chatMessage
        ? chatMessage.sender.kind === 'human' &&
          Boolean(chatMessage.sender.isSelf)
        : messageState.role === 'user');
    const showDeliveredCheckmark =
      isSelfOutgoing && chatMessage?.status === 'sent';

    const bubbleCornerClass = isRightAligned
      ? 'rounded-[16px] rounded-tr-[6px]'
      : 'rounded-[16px] rounded-tl-[6px]';
    const bubbleSurfaceClass = isHumanSender
      ? 'bg-[#e3f3ec]'
      : isRightAligned
        ? 'bg-[#f6f2ec]'
        : 'bg-[#f5f5f7]';

    const toggleReaction = (emoji: string) => {
      if (isViewingAgentPerspective) {
        return;
      }
      setReactions((prev) =>
        prev.includes(emoji)
          ? prev.filter((item) => item !== emoji)
          : [...prev, emoji]
      );
      setReactionPickerOpen(false);
    };

    const handleContextMenu = (event: MouseEvent<HTMLDivElement>) => {
      if (!chatMessage || isRecalled) {
        return;
      }
      event.preventDefault();
      setContextMenu({ open: true, x: event.clientX, y: event.clientY });
    };

    const handleCopyText = async () => {
      if (!chatMessage?.text) {
        return;
      }
      try {
        await navigator.clipboard.writeText(chatMessage.text);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      } catch {
        // Ignore clipboard errors in restricted frames
      }
    };

    const menuItems: ContextMenuItem[] = chatMessage
      ? [
          {
            id: 'copy',
            label: '复制内容',
            icon: <Copy className="h-3.5 w-3.5" />,
            onSelect: () => {
              void handleCopyText();
            },
          },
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

    if (isRecalled) {
      return (
        <MessagePrimitive.Root className="mx-auto my-2 flex w-full max-w-[820px] justify-center px-6">
          <span className="rounded-full bg-black/[0.04] px-3 py-1 text-[12px] text-[#00000066]">
            {chatMessage?.sender.name ?? '成员'} 撤回了一条消息
          </span>
        </MessagePrimitive.Root>
      );
    }

    return (
      <MessagePrimitive.Root
        onContextMenu={handleContextMenu}
        className="mx-auto w-full max-w-[820px] px-6"
      >
        {unreadDividerCount > 0 ? (
          <div
            role="separator"
            aria-label={`${unreadDividerCount} 条新消息`}
            className="my-4 flex items-center gap-3"
          >
            <div className="h-px flex-1 bg-[#dbeafe]" />
            <span className="shrink-0 text-[12px] font-medium text-[#3b82f6]">
              {unreadDividerCount} 条新消息
            </span>
            <div className="h-px flex-1 bg-[#dbeafe]" />
          </div>
        ) : null}

        <div
          className={cn(
            'group/msg flex w-full gap-3 py-2.5',
            isRightAligned ? 'justify-end' : 'justify-start'
          )}
        >
          {!isRightAligned && chatMessage ? (
            <div className="shrink-0 pt-0.5">
              {onSelectSender ? (
                <button
                  type="button"
                  aria-label={`查看 ${chatMessage.sender.name} 的资料`}
                  onClick={() => onSelectSender(chatMessage.sender)}
                  className="cursor-pointer rounded-full transition-opacity hover:opacity-85"
                >
                  <AgentAvatar
                    sender={chatMessage.sender}
                    size="md"
                    showStatusDot={isAgent}
                  />
                </button>
              ) : (
                <AgentAvatar
                  sender={chatMessage.sender}
                  size="md"
                  showStatusDot={isAgent}
                />
              )}
            </div>
          ) : null}

          <div
            className={cn(
              'flex min-w-0 flex-col',
              isRightAligned
                ? 'max-w-[78%] items-end'
                : 'max-w-[82%] flex-1 items-start'
            )}
          >
            {isRightAligned && chatMessage ? (
              <div className="mb-1 flex items-center justify-end gap-2">
                <ActionBarPrimitive.Root
                  hideWhenRunning
                  className="inline-flex items-center gap-1 opacity-0 transition-opacity duration-150 group-hover/msg:opacity-100 focus-within:opacity-100"
                >
                  <ActionBarPrimitive.Copy
                    onClick={() => {
                      setCopied(true);
                      window.setTimeout(() => setCopied(false), 1500);
                    }}
                    className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] text-[#00000066] transition-colors hover:bg-black/[0.04] hover:text-[#141414]"
                  >
                    {copied ? (
                      <Check className="h-3 w-3 text-emerald-600" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    <span>{copied ? '已复制' : '复制'}</span>
                  </ActionBarPrimitive.Copy>

                  {!isViewingAgentPerspective && onReply ? (
                    <button
                      type="button"
                      aria-label="引用回复"
                      onClick={() => onReply(chatMessage)}
                      className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] text-[#00000066] transition-colors hover:bg-black/[0.04] hover:text-[#141414]"
                    >
                      <CornerUpLeft className="h-3 w-3" />
                      <span>回复</span>
                    </button>
                  ) : null}

                  {canRecall && onRecall ? (
                    <button
                      type="button"
                      aria-label="撤回消息"
                      onClick={() => onRecall(chatMessage)}
                      className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] text-[#00000066] transition-colors hover:bg-rose-50 hover:text-rose-600"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>撤回</span>
                    </button>
                  ) : null}
                </ActionBarPrimitive.Root>

                <span className="text-[12.5px] font-medium text-[#141414]">
                  {chatMessage.sender.name}
                </span>
                {!isViewingAgentPerspective ? (
                  <span className="inline-flex items-center rounded-full bg-[#141414] px-[7px] py-[1px] text-[11.5px] font-semibold text-white">
                    你
                  </span>
                ) : null}
                <span className="text-[11.5px] text-[#0000004d] tabular-nums">
                  {formatMessageTime(chatMessage.createdAt)}
                </span>
              </div>
            ) : null}

            {!isRightAligned && chatMessage ? (
              <div className="mb-1.5 flex w-full items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-1.5">
                  {onSelectSender ? (
                    <button
                      type="button"
                      onClick={() => onSelectSender(chatMessage.sender)}
                      className="cursor-pointer truncate text-[13px] font-medium text-[#141414] transition-colors hover:underline"
                    >
                      {chatMessage.sender.name}
                    </button>
                  ) : (
                    <span className="truncate text-[13px] font-medium text-[#141414]">
                      {chatMessage.sender.name}
                    </span>
                  )}
                  {chatMessage.sender.kind === 'human' ? (
                    <span className="inline-flex shrink-0 items-center rounded-full bg-[#17614a] px-2 py-[1px] text-[11px] font-semibold text-white">
                      真人
                    </span>
                  ) : isAgent ? (
                    <span className="inline-flex shrink-0 items-center rounded-full bg-[#ebe9fe] px-2 py-[1px] text-[11px] font-medium text-[#5b4ce6]">
                      你的 agent
                    </span>
                  ) : null}
                  <span className="shrink-0 text-[11.5px] text-[#0000004d] tabular-nums">
                    {formatMessageTime(chatMessage.createdAt)}
                  </span>
                  {isNewMessage ? (
                    <span className="inline-flex shrink-0 items-center rounded-full bg-[#2563eb] px-1.5 py-[1px] text-[10.5px] font-semibold text-white">
                      新
                    </span>
                  ) : null}
                </div>

                <div className="relative flex shrink-0 items-center gap-1.5">
                  <ActionBarPrimitive.Root
                    hideWhenRunning
                    className="inline-flex items-center gap-1 opacity-0 transition-opacity duration-150 group-hover/msg:opacity-100 focus-within:opacity-100"
                  >
                    {!isViewingAgentPerspective ? (
                      <button
                        type="button"
                        aria-label="回应消息"
                        onClick={() => setReactionPickerOpen((prev) => !prev)}
                        className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] text-[#00000066] transition-colors hover:bg-black/[0.04] hover:text-[#141414]"
                      >
                        <SmilePlus className="h-3 w-3" />
                        <span>回应</span>
                      </button>
                    ) : null}

                    {!isViewingAgentPerspective && onReply ? (
                      <button
                        type="button"
                        aria-label="引用回复"
                        onClick={() => onReply(chatMessage)}
                        className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] text-[#00000066] transition-colors hover:bg-black/[0.04] hover:text-[#141414]"
                      >
                        <CornerUpLeft className="h-3 w-3" />
                        <span>回复</span>
                      </button>
                    ) : null}

                    <ActionBarPrimitive.Copy
                      onClick={() => {
                        setCopied(true);
                        window.setTimeout(() => setCopied(false), 1500);
                      }}
                      className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] text-[#00000066] transition-colors hover:bg-black/[0.04] hover:text-[#141414]"
                    >
                      {copied ? (
                        <Check className="h-3 w-3 text-emerald-600" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                    </ActionBarPrimitive.Copy>
                  </ActionBarPrimitive.Root>

                  {mentionsSelf ? (
                    <span className="inline-flex items-center rounded-full bg-[#fef3c7] px-2 py-0.5 text-[11px] font-medium text-[#b45309]">
                      {viewingAgent ? `@了 ${viewingAgent.name}` : '@了你'}
                    </span>
                  ) : null}

                  {!isViewingAgentPerspective && reactionPickerOpen ? (
                    <div className="absolute top-full right-0 z-20 mt-1 flex items-center gap-1 rounded-full border border-black/[0.08] bg-white px-2 py-1 shadow-md">
                      {QUICK_REACTIONS.map((emoji) => (
                        <button
                          key={emoji}
                          type="button"
                          onClick={() => toggleReaction(emoji)}
                          className="flex h-6 w-6 items-center justify-center rounded-full text-[13px] transition-transform hover:scale-110 hover:bg-black/[0.05]"
                        >
                          {emoji}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}

            <div
              className={cn(
                'flex max-w-full items-end gap-1.5',
                isRightAligned
                  ? 'flex-row justify-end'
                  : 'flex-row justify-start'
              )}
            >
              {showDeliveredCheckmark ? (
                <CheckCircle2
                  aria-label="已送达"
                  className="mb-1 h-3.5 w-3.5 shrink-0 text-emerald-500/80"
                />
              ) : null}

              <div
                className={cn(
                  'relative min-w-0 px-[14px] py-[9px] text-[15px] leading-[1.45] text-[#141414]',
                  bubbleCornerClass,
                  bubbleSurfaceClass
                )}
              >
                {replyTo ? (
                  <div
                    className={cn(
                      'mb-2 border-l-2 pl-2.5 text-[12.5px] leading-snug text-[#00000073]',
                      isHumanSender ? 'border-emerald-500/40' : 'border-black/15'
                    )}
                  >
                    <span className="font-medium text-[#0000008c]">
                      {replyTo.senderName}:{' '}
                    </span>
                    <span className="break-words">{replyTo.excerpt}</span>
                  </div>
                ) : null}

                <MessagePrimitive.Parts
                  components={{
                    Text: BubbleMarkdown,
                    Reasoning: ReasoningBlock,
                  }}
                />

                {chatMessage && chatMessage.attachments.length > 0 ? (
                  <AttachmentCards
                    attachments={chatMessage.attachments}
                    inverted={false}
                    className="mt-2.5"
                  />
                ) : null}
              </div>
            </div>

            {reactions.length > 0 ? (
              <div className="mt-1.5 flex flex-wrap items-center gap-1">
                {reactions.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    disabled={isViewingAgentPerspective}
                    onClick={() => toggleReaction(emoji)}
                    className="inline-flex items-center gap-1 rounded-full border border-black/[0.08] bg-[#f5f5f7] px-2 py-0.5 text-[11.5px] text-[#141414] transition-colors hover:bg-black/[0.06] disabled:cursor-default disabled:hover:bg-[#f5f5f7]"
                  >
                    <span>{emoji}</span>
                    <span className="text-[10.5px] text-[#00000066]">1</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          {isRightAligned && chatMessage ? (
            <div className="shrink-0 pt-0.5">
              {onSelectSender && isAgent ? (
                <button
                  type="button"
                  aria-label={`查看 ${chatMessage.sender.name} 的资料`}
                  onClick={() => onSelectSender(chatMessage.sender)}
                  className="cursor-pointer rounded-full transition-opacity hover:opacity-85"
                >
                  <AgentAvatar
                    sender={chatMessage.sender}
                    size="md"
                    showStatusDot
                  />
                </button>
              ) : (
                <AgentAvatar
                  sender={chatMessage.sender}
                  size="md"
                  showStatusDot={isAgent}
                />
              )}
            </div>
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
  };
}
