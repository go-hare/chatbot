import { useMemo } from 'react';
import { MessagePrimitive } from '@assistant-ui/react';
import {
  isSelfSender,
  type ChatMessage,
  type Sender,
} from '@chatbot/shared-util-domain';
import { cn } from '@chatbot/shared-ui';
import { AttachmentCards } from '../attachment-cards';
import { MarkdownText } from '../markdown-text';
import type { ReplyQuoteMetadata } from '../message-metadata';
import { MessageReadReceipt } from '../message-read-receipt';
import {
  FileTree,
  extractTouchedFilesFromParts,
  usePreview,
} from '../preview';
import { ReasoningBlock } from '../reasoning-block';
import { ToolCallCard } from '../tool-call-card';
import { useChatMessageContext } from './message-context';
import { MessageReactions, type ReactionEntry } from './message-reactions';
import { MessageTldrCard } from './message-tldr-card';

function BubbleMarkdown() {
  return <MarkdownText />;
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
  const isCollapsibleLongMessage = Boolean(
    chatMessage &&
      chatMessage.sender.kind === 'agent' &&
      chatMessage.status !== 'streaming' &&
      (Boolean(chatMessage.summary) || chatMessage.text.length >= 160) &&
      !autoExpandLongMessages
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
  const hasTextBody = chatMessage
    ? Boolean(chatMessage.text.trim()) ||
      Boolean(replyTo) ||
      Boolean(chatMessage.reasoning) ||
      Boolean(chatMessage.parts && chatMessage.parts.length > 0)
    : true;

  const bubbleCornerClass = isRightAligned
    ? 'rounded-card rounded-tr-[6px]'
    : 'rounded-card rounded-tl-[6px]';
  const bubbleSurfaceClass = isHumanSender
    ? 'bg-bubble-self'
    : isRightAligned
      ? 'bg-[#f6f2ec]'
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
            className={cn(
              'relative min-w-0 px-[14px] py-[9px] text-ui-lg leading-[1.45] text-ink',
              isCollapsibleLongMessage && 'pb-[10px]',
              bubbleCornerClass,
              bubbleSurfaceClass
            )}
          >
            {replyTo ? (
              <div
                className={cn(
                  'mb-2 border-l-2 pl-2.5 text-ui-sm leading-snug text-ink-muted',
                  isHumanSender ? 'border-emerald-500/40' : 'border-line-strong'
                )}
              >
                <span className="font-medium text-ink-secondary">
                  {replyTo.senderName}:{' '}
                </span>
                <span className="break-words">{replyTo.excerpt}</span>
              </div>
            ) : null}

            {isCollapsibleLongMessage && chatMessage ? (
              <MessageTldrCard
                message={chatMessage}
                isRightAligned={isRightAligned}
              />
            ) : (
              <MessagePrimitive.Parts
                components={{
                  Text: BubbleMarkdown,
                  Reasoning: ReasoningBlock,
                  tools: { Fallback: ToolCallCard },
                }}
              />
            )}

            {touchedFiles.length > 0 && chatMessage ? (
              <FileTree
                files={touchedFiles}
                compact
                className="mt-2.5"
                onExpand={handleOpenFileTreePreview}
                onSelectFile={handleOpenFileTreePreview}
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
