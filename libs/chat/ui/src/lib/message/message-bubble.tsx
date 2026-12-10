import { useMemo } from 'react';
import {
  MessagePrimitive,
  type ToolCallMessagePartProps,
} from '@assistant-ui/react';
import {
  isSelfSender,
  type ChatMessage,
  type Sender,
} from '@chatbot/shared-util-domain';
import { cn, pickAgentBubbleSurface } from '@chatbot/shared-ui';
import { AttachmentCards } from '../attachment-cards';
import { MarkdownText } from '../markdown-text';
import type { ReplyQuoteMetadata } from '../message-metadata';
import { MessageReadReceipt } from '../message-read-receipt';
import {
  FileTree,
  buildLocalFilePreviewItem,
  extractTouchedFilesFromParts,
  usePreview,
} from '../preview';
import { ReasoningBlock } from '../reasoning-block';
import { ToolCallCard } from '../tool-call-card';
import { useChatMessageContext } from './message-context';
import { MessageReactions, type ReactionEntry } from './message-reactions';
import { MessageTldrCard } from './message-tldr-card';
import { OptionListCard, isOptionListToolName } from './option-list-card';
import { ProcessGroup } from './process-group';
import {
  SubagentCard,
  SubagentParallelGroup,
  isSubagentToolName,
} from './subagent-card';

const MESSAGE_PARTS_GROUP_BY: MessagePrimitive.GroupedParts.Props<
  'group-process' | 'group-subagent'
>['groupBy'] = (part) => {
  if (part.type === 'reasoning') {
    return ['group-process'];
  }
  if (part.type === 'tool-call') {
    if (isOptionListToolName(part.toolName)) {
      return null;
    }
    return isSubagentToolName(part.toolName)
      ? ['group-subagent']
      : ['group-process'];
  }
  return null;
};

function BubbleMarkdown() {
  return <MarkdownText />;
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
  const otherMembers = members.filter((m) => m.id !== message.sender.id);
  if (otherMembers.length === 0) {
    return { readMembers: [], unreadMembers: [] };
  }
  if (message.readByIds !== undefined) {
    const readSet = new Set(message.readByIds);
    return {
      readMembers: otherMembers.filter((m) => readSet.has(m.id)),
      unreadMembers: otherMembers.filter((m) => !readSet.has(m.id)),
    };
  }
  const readMembers: Sender[] = [];
  const unreadMembers: Sender[] = [];
  const senderIsSelf = isSelfSender(message.sender);
  for (const member of otherMembers) {
    const assumedRead =
      (member.kind === 'agent' && member.wakeState !== 'offline') ||
      (!senderIsSelf && isSelfSender(member));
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
  const hasTextBody = hasPrimaryBody || Boolean(replyTo) || isEmptyStreaming;

  const bubbleCornerClass = isRightAligned
    ? 'rounded-card rounded-tr-[6px]'
    : 'rounded-card rounded-tl-[6px]';
  const sender = chatMessage?.sender;
  const bubbleSurfaceClass = isHumanSender
    ? 'bg-bubble-self'
    : sender && sender.kind === 'agent'
      ? pickAgentBubbleSurface(sender.platform, sender.badge, sender.id)
      : 'bg-bubble-peer';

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
                  isHumanSender ? 'border-emerald-500/40' : 'border-line-strong'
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
              isCollapsibleLongMessage && chatMessage ? (
                <MessageTldrCard
                  message={chatMessage}
                  isRightAligned={isRightAligned}
                />
              ) : (
                <MessagePrimitive.GroupedParts
                  groupBy={MESSAGE_PARTS_GROUP_BY}
                  indicator="never"
                >
                  {({ part, children }) => {
                    switch (part.type) {
                      case 'group-process':
                        if (part.indices.length <= 1) {
                          return <>{children}</>;
                        }
                        return (
                          <ProcessGroup
                            part={
                              part as MessagePrimitive.GroupedParts.GroupPart<'group-process'>
                            }
                          >
                            {children}
                          </ProcessGroup>
                        );
                      case 'group-subagent':
                        if (part.indices.length <= 1) {
                          return <>{children}</>;
                        }
                        return (
                          <SubagentParallelGroup
                            part={
                              part as MessagePrimitive.GroupedParts.GroupPart<'group-subagent'>
                            }
                          >
                            {children}
                          </SubagentParallelGroup>
                        );
                      case 'text':
                        return <BubbleMarkdown />;
                      case 'reasoning':
                        return <ReasoningBlock {...part} />;
                      case 'tool-call': {
                        const toolProps = part as ToolCallMessagePartProps<
                          Record<string, unknown>,
                          unknown
                        >;
                        if (isOptionListToolName(toolProps.toolName)) {
                          return <OptionListCard {...toolProps} />;
                        }
                        return isSubagentToolName(toolProps.toolName) ? (
                          <SubagentCard {...toolProps} />
                        ) : (
                          <ToolCallCard {...toolProps} />
                        );
                      }
                      default:
                        return null;
                    }
                  }}
                </MessagePrimitive.GroupedParts>
              )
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
