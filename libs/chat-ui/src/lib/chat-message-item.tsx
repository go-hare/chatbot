import { createContext, useContext, useState, type MouseEvent } from 'react';
import {
  ActionBarPrimitive,
  MessagePrimitive,
  useAuiState,
} from '@assistant-ui/react';
import {
  canRecallMessage,
  isAgentSender,
  isSelfSender,
  resolveCollabRoleLabel,
  type AgentSender,
  type ChatMessage,
  type GroupCollabConfig,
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
  Copy,
  CornerUpLeft,
  RotateCcw,
  SmilePlus,
} from 'lucide-react';
import { AttachmentCards } from './attachment-cards';
import { MarkdownText } from './markdown-text';
import { parseMessageCustomMetadata } from './message-metadata';
import { MessageReadReceipt } from './message-read-receipt';
import { ReasoningBlock } from './reasoning-block';

export interface ChatMessageActionsProps {
  readonly viewingAgent?: AgentSender | null;
  readonly members?: readonly Sender[];
  readonly groupCollab?: GroupCollabConfig;
  readonly autoExpandLongMessages?: boolean;
  readonly onReply?: (message: ChatMessage) => void;
  readonly onRecall?: (message: ChatMessage) => void;
  readonly onSelectSender?: (sender: Sender) => void;
}

interface ReactionEntry {
  readonly emoji: string;
  readonly count: number;
  readonly mine: boolean;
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

function deriveMessageSummary(message: ChatMessage): string {
  const explicit = message.summary?.trim();
  if (explicit) {
    return explicit;
  }
  const plain = message.text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#*_`>|]/g, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  const candidate = (plain ?? message.text).replace(/\s+/g, ' ').trim();
  if (candidate.length <= 72) {
    return candidate;
  }
  return `${candidate.slice(0, 72)}…`;
}

function resolveReadReceipts(
  message: ChatMessage,
  members: readonly Sender[]
): {
  readonly readMembers: readonly Sender[];
  readonly unreadMembers: readonly Sender[];
} {
  const otherMembers = members.filter((member) => member.id !== message.sender.id);
  if (otherMembers.length === 0) {
    return { readMembers: [], unreadMembers: [] };
  }

  if (message.readByIds !== undefined) {
    const readSet = new Set(message.readByIds);
    return {
      readMembers: otherMembers.filter((member) => readSet.has(member.id)),
      unreadMembers: otherMembers.filter((member) => !readSet.has(member.id)),
    };
  }

  const readMembers: Sender[] = [];
  const unreadMembers: Sender[] = [];
  const senderIsSelf = isSelfSender(message.sender);
  for (const member of otherMembers) {
    const assumedRead =
      (member.kind === 'agent' && member.wakeState !== 'offline') ||
      (!senderIsSelf && isSelfSender(member));
    if (assumedRead) {
      readMembers.push(member);
    } else {
      unreadMembers.push(member);
    }
  }
  return { readMembers, unreadMembers };
}

function BubbleMarkdown() {
  return <MarkdownText />;
}

const ChatMessageContext = createContext<ChatMessageActionsProps | null>(null);

export const ChatMessageContextProvider = ChatMessageContext.Provider;

function ChatMessageItemBody({
  viewingAgent = null,
  members = [],
  groupCollab,
  autoExpandLongMessages = true,
  onReply,
  onRecall,
  onSelectSender,
}: ChatMessageActionsProps) {
  const messageState = useAuiState((s) => s.message);
  const parsed = parseMessageCustomMetadata(
    messageState.metadata?.custom as Record<string, unknown> | undefined
  );

  const [copied, setCopied] = useState(false);
  const [reactionPickerOpen, setReactionPickerOpen] = useState(false);
  const [reactions, setReactions] = useState<readonly ReactionEntry[]>([]);
  const [tldrOpen, setTldrOpen] = useState(false);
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

    if (chatMessage?.kind === 'system') {
      return (
        <MessagePrimitive.Root className="mx-auto my-2 flex w-full max-w-[820px] flex-wrap items-baseline justify-center gap-x-2 gap-y-0.5 px-6 text-center text-[13px] text-[#5f5f64]">
          <span>{chatMessage.text}</span>
          <time className="text-[12.5px] text-[#8e8e93] tabular-nums">
            {formatMessageTime(chatMessage.createdAt)}
          </time>
        </MessagePrimitive.Root>
      );
    }

    const isViewingAgentPerspective = viewingAgent != null;
    const isRightAligned = chatMessage
      ? isViewingAgentPerspective
        ? chatMessage.sender.id === viewingAgent.id
        : chatMessage.sender.kind === 'human' &&
          Boolean(chatMessage.sender.isSelf)
      : messageState.role === 'user';
    const isHumanSender = chatMessage
      ? chatMessage.sender.kind === 'human'
      : messageState.role === 'user';
    const isAgent = Boolean(chatMessage && isAgentSender(chatMessage.sender));
    const isRecalled = chatMessage?.status === 'recalled';
    const canRecall =
      !isViewingAgentPerspective &&
      (chatMessage ? canRecallMessage(chatMessage) : false);
    const collabRoleLabel =
      isAgent && chatMessage
        ? resolveCollabRoleLabel(chatMessage.sender.id, groupCollab)
        : null;

    const isCollapsibleLongMessage = Boolean(
      chatMessage &&
        chatMessage.sender.kind === 'agent' &&
        chatMessage.status !== 'streaming' &&
        (Boolean(chatMessage.summary) || chatMessage.text.length >= 160) &&
        !autoExpandLongMessages
    );
    const summaryText =
      isCollapsibleLongMessage && chatMessage
        ? deriveMessageSummary(chatMessage)
        : '';

    const showReadReceipt = Boolean(
      chatMessage && chatMessage.status === 'sent' && members.length > 1
    );
    const { readMembers, unreadMembers } =
      showReadReceipt && chatMessage
        ? resolveReadReceipts(chatMessage, members)
        : { readMembers: [], unreadMembers: [] };
    const hasReadReceiptPeers =
      readMembers.length + unreadMembers.length > 0;

    const hasAttachments = Boolean(
      chatMessage && chatMessage.attachments.length > 0
    );
    const hasTextBody = chatMessage
      ? Boolean(chatMessage.text.trim()) ||
        Boolean(replyTo) ||
        Boolean(chatMessage.reasoning)
      : true;

    const bubbleCornerClass = isRightAligned
      ? 'rounded-[16px] rounded-tr-[6px]'
      : 'rounded-[16px] rounded-tl-[6px]';
    const bubbleSurfaceClass = isHumanSender
      ? 'bg-[#e3f3ec]'
      : isRightAligned
        ? 'bg-[#f6f2ec]'
        : 'bg-[#f5f5f7]';

    const unreadDividerLabel = viewingAgent
      ? `${unreadDividerCount} 条新消息 · ${viewingAgent.name} 还没读`
      : `${unreadDividerCount} 条新消息`;

    const toggleReaction = (emoji: string) => {
      if (isViewingAgentPerspective) {
        return;
      }
      setReactions((prev) => {
        const existing = prev.find((item) => item.emoji === emoji);
        if (!existing) {
          return [...prev, { emoji, count: 1, mine: true }];
        }
        if (existing.mine) {
          return existing.count <= 1
            ? prev.filter((item) => item.emoji !== emoji)
            : prev.map((item) =>
                item.emoji === emoji
                  ? { ...item, count: item.count - 1, mine: false }
                  : item
              );
        }
        return prev.map((item) =>
          item.emoji === emoji
            ? { ...item, count: item.count + 1, mine: true }
            : item
        );
      });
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
            aria-label={unreadDividerLabel}
            className="my-4 flex items-center gap-3 text-[12.5px] font-bold text-[#2457d6]"
          >
            <div className="h-px flex-1 bg-[#2457d647]" />
            <span className="shrink-0">{unreadDividerLabel}</span>
            <div className="h-px flex-1 bg-[#2457d647]" />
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
              <div className="relative mb-1 flex items-center justify-end gap-2">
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

                <span className="text-[12.5px] font-medium text-[#141414]">
                  {chatMessage.sender.name}
                </span>
                {collabRoleLabel ? (
                  <span className="inline-flex shrink-0 items-center rounded-full bg-[#ededf0] px-[7px] py-[1px] text-[11px] font-semibold text-[#5f5f64]">
                    {collabRoleLabel}
                  </span>
                ) : null}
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
                  {collabRoleLabel ? (
                    <span className="inline-flex shrink-0 items-center rounded-full bg-[#ededf0] px-[7px] py-[1px] text-[11px] font-semibold text-[#5f5f64]">
                      {collabRoleLabel}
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
                'flex max-w-full flex-col',
                isRightAligned ? 'items-end' : 'items-start'
              )}
            >
              {hasTextBody ? (
                <div
                  className={cn(
                    'flex max-w-full items-end gap-[5px]',
                    isRightAligned ? 'justify-end' : 'justify-start'
                  )}
                >
                  {isRightAligned && hasReadReceiptPeers ? (
                    <MessageReadReceipt
                      readMembers={readMembers}
                      unreadMembers={unreadMembers}
                      align="right"
                    />
                  ) : null}

                  <div
                    className={cn(
                      'relative min-w-0 px-[14px] py-[9px] text-[15px] leading-[1.45] text-[#141414]',
                      isCollapsibleLongMessage && 'pb-[10px]',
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

                    {isCollapsibleLongMessage ? (
                      <div>
                        <p className="text-[15px] leading-[1.45] text-[#141414]">
                          <span className="mr-[7px] inline-flex h-5 items-center rounded-[6px] bg-[linear-gradient(120deg,#ffd9c4,#e6dcff,#cfe2ff)] px-[7px] align-[1px] text-[11.5px] font-semibold leading-none text-[#141414]">
                            总结
                          </span>
                          <span>{summaryText}</span>
                        </p>

                        {tldrOpen ? (
                          <div
                            className={cn(
                              'mt-2.5 rounded-[11px] border border-[#0000000d] px-3 py-2',
                              isRightAligned ? 'bg-[#fffdf9]' : 'bg-white'
                            )}
                          >
                            <MessagePrimitive.Parts
                              components={{
                                Text: BubbleMarkdown,
                                Reasoning: ReasoningBlock,
                              }}
                            />
                            <button
                              type="button"
                              aria-expanded={true}
                              onClick={() => setTldrOpen(false)}
                              className="mt-2 inline-flex cursor-pointer items-center gap-1 text-[13.5px] font-semibold text-[#141414] hover:underline"
                            >
                              收起
                            </button>
                          </div>
                        ) : (
                          <div
                            onClick={() => setTldrOpen(true)}
                            className={cn(
                              'mt-2.5 cursor-pointer rounded-[11px] border border-[#0000000d] px-3 py-2',
                              isRightAligned ? 'bg-[#fffdf9]' : 'bg-white'
                            )}
                          >
                            <div className="max-h-[62px] overflow-hidden text-[14.5px] text-[#2a2a30] [mask-image:linear-gradient(#0000009e,#0000)]">
                              <MessagePrimitive.Parts
                                components={{
                                  Text: BubbleMarkdown,
                                }}
                              />
                            </div>
                            <button
                              type="button"
                              aria-expanded={false}
                              onClick={(event) => {
                                event.stopPropagation();
                                setTldrOpen(true);
                              }}
                              className="mt-1 inline-flex cursor-pointer items-center gap-1 text-[13.5px] font-semibold text-[#141414] hover:underline"
                            >
                              展开详情
                            </button>
                          </div>
                        )}
                      </div>
                    ) : (
                      <MessagePrimitive.Parts
                        components={{
                          Text: BubbleMarkdown,
                          Reasoning: ReasoningBlock,
                        }}
                      />
                    )}

                    {reactions.length > 0 ? (
                      <div
                        className={cn(
                          'mt-2 flex flex-wrap gap-1.5',
                          isRightAligned && 'justify-end'
                        )}
                      >
                        {reactions.map((item) => (
                          <button
                            key={item.emoji}
                            type="button"
                            disabled={isViewingAgentPerspective}
                            onClick={() => toggleReaction(item.emoji)}
                            className={cn(
                              'inline-flex h-7 cursor-pointer items-center gap-1 rounded-full px-2.5 text-[13px] font-medium transition-colors disabled:cursor-default',
                              item.mine
                                ? 'bg-[#e4e0fb] text-[#4a39b8] hover:bg-[#d9d3f8] disabled:hover:bg-[#e4e0fb]'
                                : 'bg-[#0000000e] text-[#000000b8] hover:bg-[#00000017] disabled:hover:bg-[#0000000e]'
                            )}
                          >
                            <span>{item.emoji}</span>
                            <span>{item.count}</span>
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>

                  {!isRightAligned && hasReadReceiptPeers ? (
                    <MessageReadReceipt
                      readMembers={readMembers}
                      unreadMembers={unreadMembers}
                      align="left"
                    />
                  ) : null}
                </div>
              ) : null}

              {hasAttachments && chatMessage ? (
                hasTextBody ? (
                  <AttachmentCards
                    variant="message"
                    align={isRightAligned ? 'end' : 'start'}
                    attachments={chatMessage.attachments}
                    className="mt-1.5"
                  />
                ) : (
                  <div
                    className={cn(
                      'flex max-w-full items-end gap-[5px]',
                      isRightAligned ? 'justify-end' : 'justify-start'
                    )}
                  >
                    {isRightAligned && hasReadReceiptPeers ? (
                      <MessageReadReceipt
                        readMembers={readMembers}
                        unreadMembers={unreadMembers}
                        align="right"
                      />
                    ) : null}
                    <AttachmentCards
                      variant="message"
                      align={isRightAligned ? 'end' : 'start'}
                      attachments={chatMessage.attachments}
                    />
                    {!isRightAligned && hasReadReceiptPeers ? (
                      <MessageReadReceipt
                        readMembers={readMembers}
                        unreadMembers={unreadMembers}
                        align="left"
                      />
                    ) : null}
                  </div>
                )
              ) : null}

              {!hasTextBody && reactions.length > 0 ? (
                <div
                  className={cn(
                    'mt-1.5 flex flex-wrap gap-1.5',
                    isRightAligned && 'justify-end'
                  )}
                >
                  {reactions.map((item) => (
                    <button
                      key={item.emoji}
                      type="button"
                      disabled={isViewingAgentPerspective}
                      onClick={() => toggleReaction(item.emoji)}
                      className={cn(
                        'inline-flex h-7 cursor-pointer items-center gap-1 rounded-full px-2.5 text-[13px] font-medium transition-colors disabled:cursor-default',
                        item.mine
                          ? 'bg-[#e4e0fb] text-[#4a39b8] hover:bg-[#d9d3f8] disabled:hover:bg-[#e4e0fb]'
                          : 'bg-[#0000000e] text-[#000000b8] hover:bg-[#00000017] disabled:hover:bg-[#0000000e]'
                      )}
                    >
                      <span>{item.emoji}</span>
                      <span>{item.count}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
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
}

export function ChatMessageItem() {
  const ctx = useContext(ChatMessageContext);
  return <ChatMessageItemBody {...ctx} />;
}

export function createChatMessageItem(props: ChatMessageActionsProps) {
  return function BoundChatMessageItem() {
    const ctx = useContext(ChatMessageContext);
    return <ChatMessageItemBody {...props} {...ctx} />;
  };
}
