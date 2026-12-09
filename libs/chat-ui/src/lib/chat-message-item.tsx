import { useState, type MouseEvent } from 'react';
import {
  ActionBarPrimitive,
  MessagePrimitive,
  useAuiState,
} from '@assistant-ui/react';
import {
  canRecallMessage,
  isAgentSender,
  type ChatMessage,
} from '@chatbot/shared-domain';
import {
  AgentAvatar,
  AppTooltip,
  ContextMenu,
  PlatformBadge,
  cn,
  type ContextMenuItem,
} from '@chatbot/ui';
import { Check, Copy, CornerUpLeft, RotateCcw } from 'lucide-react';
import { AttachmentCards } from './attachment-cards';
import { MarkdownText } from './markdown-text';
import { parseMessageCustomMetadata } from './message-metadata';
import { ReasoningBlock } from './reasoning-block';

export interface ChatMessageActionsProps {
  readonly onReply?: (message: ChatMessage) => void;
  readonly onRecall?: (message: ChatMessage) => void;
}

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

function AssistantMarkdown() {
  return <MarkdownText inverted={false} />;
}

function UserMarkdown() {
  return <MarkdownText inverted={true} />;
}

export function createChatMessageItem({
  onReply,
  onRecall,
}: ChatMessageActionsProps) {
  return function ChatMessageItem() {
    const messageState = useAuiState((s) => s.message);
    const parsed = parseMessageCustomMetadata(
      messageState.metadata?.custom as Record<string, unknown> | undefined
    );

    const [copied, setCopied] = useState(false);
    const [contextMenu, setContextMenu] = useState<{
      open: boolean;
      x: number;
      y: number;
    }>({ open: false, x: 0, y: 0 });

    const chatMessage = parsed?.chatMessage;
    const replyTo = parsed?.replyTo;
    const isSelf = messageState.role === 'user';
    const isRecalled = chatMessage?.status === 'recalled';
    const canRecall = chatMessage ? canRecallMessage(chatMessage) : false;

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
          ...(onReply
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
        <MessagePrimitive.Root className="mx-auto my-2 flex w-full max-w-[780px] justify-center px-4">
          <span className="rounded-full bg-black/[0.04] px-3 py-1 text-[12px] text-[#00000066]">
            {chatMessage?.sender.name ?? '成员'} 撤回了一条消息
          </span>
        </MessagePrimitive.Root>
      );
    }

    return (
      <MessagePrimitive.Root
        onContextMenu={handleContextMenu}
        className={cn(
          'group/msg mx-auto flex w-full max-w-[780px] gap-3 px-5 py-2.5',
          isSelf ? 'justify-end' : 'justify-start'
        )}
      >
        {!isSelf && chatMessage ? (
          <div className="pt-0.5">
            <AgentAvatar sender={chatMessage.sender} size="md" />
          </div>
        ) : null}

        <div
          className={cn(
            'flex max-w-[82%] min-w-0 flex-col',
            isSelf ? 'items-end' : 'items-start'
          )}
        >
          {!isSelf && chatMessage ? (
            <div className="mb-1.5 flex items-center gap-2">
              <span className="text-[13px] font-medium text-[#000000db]">
                {chatMessage.sender.name}
              </span>
              {isAgentSender(chatMessage.sender) ? (
                <PlatformBadge label={chatMessage.sender.badge} />
              ) : null}
              <span className="text-[11px] text-[#00000052] tabular-nums">
                {formatMessageTime(chatMessage.createdAt)}
              </span>
            </div>
          ) : null}

          {replyTo ? (
            <div
              className={cn(
                'mb-1.5 flex max-w-full items-center gap-1.5 rounded-xl border border-blue-200/60 border-l-2 border-l-blue-500 bg-blue-50/70 px-2.5 py-1 text-[12px] text-slate-600',
                isSelf && 'self-end'
              )}
            >
              <CornerUpLeft className="h-3 w-3 shrink-0 text-blue-500/80" />
              <span className="shrink-0 font-medium text-slate-700">
                {replyTo.senderName}
              </span>
              <span className="truncate">{replyTo.excerpt}</span>
            </div>
          ) : null}

          <div
            className={cn(
              'relative rounded-[22px] px-4 py-3 transition-shadow',
              isSelf
                ? 'rounded-tr-[8px] bg-gradient-to-br from-[#2563eb] via-[#3b82f6] to-[#6366f1] text-white shadow-[0_10px_28px_-10px_rgba(59,130,246,0.55)]'
                : 'rounded-tl-[8px] border border-indigo-950/[0.08] bg-white/95 text-[#000000db] shadow-[0_6px_22px_-12px_rgba(59,130,246,0.16)]'
            )}
          >
            <MessagePrimitive.Parts
              components={{
                Text: isSelf ? UserMarkdown : AssistantMarkdown,
                Reasoning: ReasoningBlock,
              }}
            />

            {chatMessage && chatMessage.attachments.length > 0 ? (
              <AttachmentCards
                attachments={chatMessage.attachments}
                inverted={isSelf}
                className="mt-2.5"
              />
            ) : null}
          </div>

          <div
            className={cn(
              'mt-1 flex items-center gap-1 opacity-0 transition-opacity duration-150 group-hover/msg:opacity-100 focus-within:opacity-100',
              isSelf ? 'flex-row-reverse' : 'flex-row'
            )}
          >
            {isSelf && chatMessage ? (
              <span className="px-1 text-[11px] text-[#00000048] tabular-nums">
                {formatMessageTime(chatMessage.createdAt)}
              </span>
            ) : null}

            <ActionBarPrimitive.Root
              hideWhenRunning
              className="inline-flex items-center gap-0.5 rounded-full border border-indigo-950/[0.08] bg-white/95 px-1 py-0.5 shadow-xs backdrop-blur-md"
            >
              <AppTooltip label="复制">
                <ActionBarPrimitive.Copy
                  onClick={() => {
                    setCopied(true);
                    window.setTimeout(() => setCopied(false), 1500);
                  }}
                  className="flex h-6 w-6 items-center justify-center rounded-full text-slate-500 transition-colors hover:bg-blue-50 hover:text-blue-600"
                >
                  {copied ? (
                    <Check className="h-3.5 w-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </ActionBarPrimitive.Copy>
              </AppTooltip>

              {chatMessage && onReply ? (
                <AppTooltip label="回复">
                  <button
                    type="button"
                    aria-label="引用回复"
                    onClick={() => onReply(chatMessage)}
                    className="flex h-6 w-6 items-center justify-center rounded-full text-slate-500 transition-colors hover:bg-blue-50 hover:text-blue-600"
                  >
                    <CornerUpLeft className="h-3.5 w-3.5" />
                  </button>
                </AppTooltip>
              ) : null}

              {chatMessage && canRecall && onRecall ? (
                <AppTooltip label="撤回">
                  <button
                    type="button"
                    aria-label="撤回消息"
                    onClick={() => onRecall(chatMessage)}
                    className="flex h-6 w-6 items-center justify-center rounded-full text-slate-500 transition-colors hover:bg-rose-50 hover:text-rose-600"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                  </button>
                </AppTooltip>
              ) : null}
            </ActionBarPrimitive.Root>
          </div>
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
