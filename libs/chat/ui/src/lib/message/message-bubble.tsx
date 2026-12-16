import { Component, useMemo, type ReactNode } from 'react';
import {
  isSelfSender,
  type ChatMessage,
  type Sender,
} from '@chatbot/shared-util-domain';
import { cn, pickAgentBubbleSurface } from '@chatbot/shared-ui';
import { AttachmentCards } from '../attachment-cards';
import type { ReplyQuoteMetadata } from '../message-metadata';
import { MessageReadReceipt } from '../message-read-receipt';
import {
  FileTree,
  buildLocalFilePreviewItem,
  extractTouchedFilesFromParts,
  usePreview,
} from '../preview';
import { useChatMessageContext } from './message-context';
import { MessageGroupedParts } from './message-grouped-parts';
import { MessageReactions, type ReactionEntry } from './message-reactions';
import { MessageTldrCard } from './message-tldr-card';
import { isOptionListToolName } from './option-list-card';

interface MessageContentErrorBoundaryProps {
  readonly resetKey: string;
  readonly fallbackText: string;
  readonly children: ReactNode;
}

interface MessageContentErrorBoundaryState {
  readonly hasError: boolean;
}

class MessageContentErrorBoundary extends Component<
  MessageContentErrorBoundaryProps,
  MessageContentErrorBoundaryState
> {
  override state: MessageContentErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): MessageContentErrorBoundaryState {
    return { hasError: true };
  }

  override componentDidUpdate(
    prevProps: MessageContentErrorBoundaryProps
  ): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false });
    }
  }

  override render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div
          data-testid="message-render-fallback"
          className="space-y-1.5 text-ui-md leading-relaxed text-ink-secondary"
        >
          {this.props.fallbackText ? (
            <div className="whitespace-pre-wrap break-words">
              {this.props.fallbackText}
            </div>
          ) : null}
          <div className="text-2xs text-ink-subtle">
            内容渲染异常，已切换为纯文本显示
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function BubbleStreamingDots() {
  return (
    <span
      data-testid="bubble-streaming-dots"
      aria-label="正在生成回复"
      className="inline-flex shrink-0 items-center gap-1 py-0.5"
    >
      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-ink-subtle/70" />
      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-ink-subtle/70 [animation-delay:150ms]" />
      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-ink-subtle/70 [animation-delay:300ms]" />
    </span>
  );
}

export function resolveReadReceipts(
  message: ChatMessage,
  members: readonly Sender[]
): {
  readonly readMembers: readonly Sender[];
  readonly unreadMembers: readonly Sender[];
} {
  const otherHumans = members.filter(
    (m) => m.id !== message.sender.id && m.kind === 'human'
  );
  if (otherHumans.length === 0) {
    return { readMembers: [], unreadMembers: [] };
  }
  if (message.readByIds !== undefined) {
    const readSet = new Set(message.readByIds);
    return {
      readMembers: otherHumans.filter((m) => readSet.has(m.id)),
      unreadMembers: otherHumans.filter((m) => !readSet.has(m.id)),
    };
  }
  const readMembers: Sender[] = [];
  const unreadMembers: Sender[] = [];
  const senderIsSelf = isSelfSender(message.sender);
  for (const member of otherHumans) {
    const assumedRead = !senderIsSelf && isSelfSender(member);
    (assumedRead ? readMembers : unreadMembers).push(member);
  }
  return { readMembers, unreadMembers };
}

export interface MessageBubbleProps {
  readonly chatMessage?: ChatMessage;
  readonly replyTo?: ReplyQuoteMetadata;
  readonly members: readonly Sender[];
  readonly isRightAligned: boolean;
  readonly isHumanSender: boolean;
  readonly isViewingAgentPerspective: boolean;
  readonly autoExpandLongMessages: boolean;
  readonly reactions: readonly ReactionEntry[];
  readonly onToggleReaction: (emoji: string) => void;
}

export function MessageBubble({
  chatMessage,
  replyTo,
  members,
  isRightAligned,
  isHumanSender,
  isViewingAgentPerspective,
  autoExpandLongMessages,
  reactions,
  onToggleReaction,
}: MessageBubbleProps) {
  const { openPreview } = usePreview();
  const msgCtx = useChatMessageContext();

  const isRestrictedToolDetails = Boolean(
    chatMessage &&
      chatMessage.sender.kind === 'agent' &&
      chatMessage.sender.toolDetailsVisibility === 'restricted' &&
      chatMessage.sender.ownerId &&
      chatMessage.sender.ownerId !== msgCtx?.currentUser?.id &&
      msgCtx?.viewingAgent?.id !== chatMessage.sender.id
  );

  const touchedFiles = useMemo(
    () =>
      !isRestrictedToolDetails &&
      chatMessage &&
      chatMessage.sender.kind === 'agent' &&
      chatMessage.parts
        ? extractTouchedFilesFromParts(chatMessage.parts)
        : [],
    [chatMessage, isRestrictedToolDetails]
  );

  const handleOpenFileTreePreview = () => {
    if (!chatMessage || touchedFiles.length === 0) {
      return;
    }
    openPreview({
      kind: 'file-tree',
      id: `ft-${chatMessage.id}`,
      title: `${chatMessage.sender.name} 的文件变更`,
      files: touchedFiles,
    });
  };
  const hasOptionListPart = Boolean(
    chatMessage?.parts?.some(
      (p) => p.type === 'tool-call' && isOptionListToolName(p.toolName)
    )
  );
  const isCollapsibleLongMessage = Boolean(
    chatMessage &&
      chatMessage.sender.kind === 'agent' &&
      chatMessage.status !== 'streaming' &&
      (Boolean(chatMessage.summary) || chatMessage.text.length >= 160) &&
      !autoExpandLongMessages &&
      !hasOptionListPart
  );

  const showReadReceipt = Boolean(
    chatMessage && chatMessage.status === 'sent' && members.length > 1
  );
  const { readMembers, unreadMembers } =
    showReadReceipt && chatMessage
      ? resolveReadReceipts(chatMessage, members)
      : { readMembers: [], unreadMembers: [] };
  const hasReadReceiptPeers = readMembers.length + unreadMembers.length > 0;

  const hasAttachments = Boolean(chatMessage && chatMessage.attachments.length > 0);
  const hasPrimaryBody = !chatMessage
    ? true
    : Boolean(chatMessage.text.trim()) ||
      Boolean(chatMessage.reasoning?.trim()) ||
      Boolean(
        chatMessage.parts?.some(
          (p) =>
            p.type === 'tool-call' ||
            (p.type === 'reasoning' && p.text.trim().length > 0) ||
            (p.type === 'text' && p.text.trim().length > 0)
        )
      ) ||
      touchedFiles.length > 0;
  const isEmptyStreaming =
    chatMessage?.status === 'streaming' && !hasPrimaryBody;
  const isCancelledOrError =
    chatMessage?.status === 'cancelled' || chatMessage?.status === 'error';
  const hasTextBody =
    hasPrimaryBody || Boolean(replyTo) || isEmptyStreaming || isCancelledOrError;

  const bubbleCornerClass = isRightAligned
    ? 'rounded-card rounded-tr-[6px]'
    : 'rounded-card rounded-tl-[6px]';
  const sender = chatMessage?.sender;
  const isSelfHuman = sender
    ? isSelfSender(sender)
    : isHumanSender && isRightAligned;
  const bubbleSurfaceClass = isSelfHuman
    ? 'bg-bubble-self'
    : sender && sender.kind === 'agent'
      ? pickAgentBubbleSurface(sender.platform, sender.badge, sender.id)
      : 'bg-bubble-peer border border-line-subtle';

  const renderReadReceipt = (side: 'left' | 'right') =>
    hasReadReceiptPeers && (side === 'right' ? isRightAligned : !isRightAligned) ? (
      <MessageReadReceipt
        readMembers={readMembers}
        unreadMembers={unreadMembers}
        align={side}
      />
    ) : null;

  return (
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
          {renderReadReceipt('right')}
          <div
            data-slot="message-bubble"
            className={cn(
              'relative min-w-0 px-[14px] py-[9px] text-ui-lg leading-[1.45] text-ink',
              isCollapsibleLongMessage && 'pb-[10px]',
              bubbleCornerClass,
              bubbleSurfaceClass
            )}
          >
            {replyTo ? (
              <div
                data-testid="reply-quote"
                className={cn(
                  'border-l-2 pl-2.5 text-ui-sm leading-snug text-ink-muted',
                  hasPrimaryBody && 'mb-2',
                  isEmptyStreaming && 'flex items-center gap-2',
                  isSelfHuman ? 'border-emerald-500/40' : 'border-line-strong'
                )}
              >
                <div className={cn(isEmptyStreaming && 'min-w-0 flex-1')}>
                  <span className="font-medium text-ink-secondary">
                    {replyTo.senderName}:{' '}
                  </span>
                  <span className="break-words">{replyTo.excerpt}</span>
                </div>
                {isEmptyStreaming ? <BubbleStreamingDots /> : null}
              </div>
            ) : isEmptyStreaming ? (
              <div className="flex items-center">
                <BubbleStreamingDots />
              </div>
            ) : null}

            {hasPrimaryBody ? (
              <MessageContentErrorBoundary
                resetKey={`${chatMessage?.id ?? 'unknown'}:${chatMessage?.text ?? ''}`}
                fallbackText={chatMessage?.text ?? ''}
              >
                {isCollapsibleLongMessage && chatMessage ? (
                  <MessageTldrCard
                    message={chatMessage}
                    isRightAligned={isRightAligned}
                  />
                ) : (
                  <MessageGroupedParts />
                )}
              </MessageContentErrorBoundary>
            ) : null}

            {chatMessage?.status === 'cancelled' ? (
              <div
                data-testid="message-status-footer"
                data-message-status="cancelled"
                className={cn(
                  'flex items-center gap-1.5 text-2xs font-medium text-ink-subtle',
                  hasPrimaryBody && 'mt-2 border-t border-line-subtle pt-1.5'
                )}
              >
                <span
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-ink-faint"
                  aria-hidden="true"
                />
                <span>已停止生成</span>
              </div>
            ) : chatMessage?.status === 'error' ? (
              <div
                data-testid="message-status-footer"
                data-message-status="error"
                className={cn(
                  'flex items-center gap-1.5 text-2xs font-medium text-danger',
                  hasPrimaryBody && 'mt-2 border-t border-danger/15 pt-1.5'
                )}
              >
                <span
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-danger"
                  aria-hidden="true"
                />
                <span>生成失败</span>
              </div>
            ) : null}

            {touchedFiles.length > 0 && chatMessage ? (
              <FileTree
                files={touchedFiles}
                compact
                className="mt-2.5"
                onExpand={handleOpenFileTreePreview}
                onSelectFile={(file) =>
                  openPreview(buildLocalFilePreviewItem(file.path), {
                    preview: false,
                  })
                }
              />
            ) : null}

            <MessageReactions
              reactions={reactions}
              isRightAligned={isRightAligned}
              disabled={isViewingAgentPerspective}
              onToggle={onToggleReaction}
            />
          </div>
          {renderReadReceipt('left')}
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
            {renderReadReceipt('right')}
            <AttachmentCards
              variant="message"
              align={isRightAligned ? 'end' : 'start'}
              attachments={chatMessage.attachments}
            />
            {renderReadReceipt('left')}
          </div>
        )
      ) : null}

      {!hasTextBody ? (
        <MessageReactions
          reactions={reactions}
          isRightAligned={isRightAligned}
          disabled={isViewingAgentPerspective}
          onToggle={onToggleReaction}
          className="mt-1.5"
        />
      ) : null}
    </div>
  );
}
