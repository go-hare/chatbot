import { useState } from 'react';
import { ActionBarPrimitive } from '@assistant-ui/react';
import type { AgentSender, ChatMessage, Sender } from '@chatbot/shared-util-domain';
import { Check, Copy, CornerUpLeft, RotateCcw, SmilePlus } from 'lucide-react';
import { formatMessageTime } from './system-message-row';

const QUICK_REACTIONS = ['👍', '❤️', '🎉', '👀'] as const;

const ACTION_BTN_CLASS =
  'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] text-[#00000066] transition-colors hover:bg-black/[0.04] hover:text-[#141414]';

export interface MessageHeaderProps {
  readonly chatMessage: ChatMessage;
  readonly isRightAligned: boolean;
  readonly isAgent: boolean;
  readonly isViewingAgentPerspective: boolean;
  readonly viewingAgent?: AgentSender | null;
  readonly collabRoleLabel: string | null;
  readonly isNewMessage: boolean;
  readonly mentionsSelf: boolean;
  readonly canRecall: boolean;
  readonly copied: boolean;
  readonly onCopyFeedback: () => void;
  readonly onReply?: (message: ChatMessage) => void;
  readonly onRecall?: (message: ChatMessage) => void;
  readonly onSelectSender?: (sender: Sender) => void;
  readonly onToggleReaction: (emoji: string) => void;
}

function QuickReactionPicker({
  onSelect,
}: {
  readonly onSelect: (emoji: string) => void;
}) {
  return (
    <div className="absolute top-full right-0 z-20 mt-1 flex items-center gap-1 rounded-full border border-black/[0.08] bg-white px-2 py-1 shadow-md">
      {QUICK_REACTIONS.map((emoji) => (
        <button
          key={emoji}
          type="button"
          onClick={() => onSelect(emoji)}
          className="flex h-6 w-6 items-center justify-center rounded-full text-[13px] transition-transform hover:scale-110 hover:bg-black/[0.05]"
        >
          {emoji}
        </button>
      ))}
    </div>
  );
}

type MessageActionBarProps = Pick<
  MessageHeaderProps,
  | 'chatMessage'
  | 'isRightAligned'
  | 'isViewingAgentPerspective'
  | 'canRecall'
  | 'copied'
  | 'onCopyFeedback'
  | 'onReply'
  | 'onRecall'
> & {
  readonly onTogglePicker: () => void;
};

function MessageActionBar({
  chatMessage,
  isRightAligned,
  isViewingAgentPerspective,
  canRecall,
  copied,
  onCopyFeedback,
  onTogglePicker,
  onReply,
  onRecall,
}: MessageActionBarProps) {
  const copyButton = (
    <ActionBarPrimitive.Copy
      onClick={onCopyFeedback}
      className={ACTION_BTN_CLASS}
    >
      {copied ? (
        <Check className="h-3 w-3 text-emerald-600" />
      ) : (
        <Copy className="h-3 w-3" />
      )}
      {isRightAligned ? <span>{copied ? '已复制' : '复制'}</span> : null}
    </ActionBarPrimitive.Copy>
  );

  const replyButton =
    !isViewingAgentPerspective && onReply ? (
      <button
        type="button"
        aria-label="引用回复"
        onClick={() => onReply(chatMessage)}
        className={ACTION_BTN_CLASS}
      >
        <CornerUpLeft className="h-3 w-3" />
        <span>回复</span>
      </button>
    ) : null;

  return (
    <ActionBarPrimitive.Root
      hideWhenRunning
      className="inline-flex items-center gap-1 opacity-0 transition-opacity duration-150 group-hover/msg:opacity-100 focus-within:opacity-100"
    >
      {!isViewingAgentPerspective ? (
        <button
          type="button"
          aria-label="回应消息"
          onClick={onTogglePicker}
          className={ACTION_BTN_CLASS}
        >
          <SmilePlus className="h-3 w-3" />
          <span>回应</span>
        </button>
      ) : null}

      {isRightAligned ? (
        <>
          {copyButton}
          {replyButton}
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
        </>
      ) : (
        <>
          {replyButton}
          {copyButton}
        </>
      )}
    </ActionBarPrimitive.Root>
  );
}

export function MessageHeader({
  chatMessage,
  isRightAligned,
  isAgent,
  isViewingAgentPerspective,
  viewingAgent,
  collabRoleLabel,
  isNewMessage,
  mentionsSelf,
  canRecall,
  copied,
  onCopyFeedback,
  onReply,
  onRecall,
  onSelectSender,
  onToggleReaction,
}: MessageHeaderProps) {
  const [pickerOpen, setPickerOpen] = useState(false);

  const handleSelectReaction = (emoji: string) => {
    onToggleReaction(emoji);
    setPickerOpen(false);
  };

  const actionBar = (
    <MessageActionBar
      chatMessage={chatMessage}
      isRightAligned={isRightAligned}
      isViewingAgentPerspective={isViewingAgentPerspective}
      canRecall={canRecall}
      copied={copied}
      onCopyFeedback={onCopyFeedback}
      onTogglePicker={() => setPickerOpen((prev) => !prev)}
      onReply={onReply}
      onRecall={onRecall}
    />
  );

  if (isRightAligned) {
    return (
      <div className="relative mb-1 flex items-center justify-end gap-2">
        {actionBar}
        {!isViewingAgentPerspective && pickerOpen ? (
          <QuickReactionPicker onSelect={handleSelectReaction} />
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
    );
  }

  return (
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
        {actionBar}
        {mentionsSelf ? (
          <span className="inline-flex items-center rounded-full bg-[#fef3c7] px-2 py-0.5 text-[11px] font-medium text-[#b45309]">
            {viewingAgent ? `@了 ${viewingAgent.name}` : '@了你'}
          </span>
        ) : null}
        {!isViewingAgentPerspective && pickerOpen ? (
          <QuickReactionPicker onSelect={handleSelectReaction} />
        ) : null}
      </div>
    </div>
  );
}
