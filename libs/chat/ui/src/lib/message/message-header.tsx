import { useEffect, useRef, useState, type RefObject } from 'react';
import { ActionBarPrimitive } from '@assistant-ui/react';
import type { AgentSender, ChatMessage, Sender } from '@chatbot/shared-util-domain';
import { Check, Copy, CornerUpLeft, RotateCcw, SmilePlus } from 'lucide-react';
import { formatMessageTime } from './system-message-row';

const QUICK_REACTIONS = ['👍', '❤️', '🎉', '👀'] as const;

const ACTION_BTN_CLASS =
  'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] text-ink-faint transition-colors hover:bg-line-subtle hover:text-ink';

export interface MessageHeaderProps {
  readonly chatMessage: ChatMessage;
  readonly isRightAligned: boolean;
  readonly isAgent: boolean;
  readonly isOwnAgent?: boolean;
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
  onClose,
  triggerRef,
  align = 'right',
}: {
  readonly onSelect: (emoji: string) => void;
  readonly onClose: () => void;
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  readonly align?: 'left' | 'right';
}) {
  const pickerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (
        target &&
        (pickerRef.current?.contains(target) ||
          triggerRef.current?.contains(target))
      ) {
        return;
      }
      onClose();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [onClose, triggerRef]);

  return (
    <div
      ref={pickerRef}
      data-native-overlay="true"
      className={`absolute top-full ${align === 'left' ? 'left-0' : 'right-0'} z-20 mt-1 flex items-center gap-1 rounded-full border border-line bg-surface px-2 py-1 shadow-md`}
    >
      {QUICK_REACTIONS.map((emoji) => (
        <button
          key={emoji}
          type="button"
          onClick={() => onSelect(emoji)}
          className="flex h-6 w-6 items-center justify-center rounded-full text-ui transition-transform hover:scale-110 hover:bg-line-subtle"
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
  readonly pickerTriggerRef: RefObject<HTMLButtonElement | null>;
};

function MessageActionBar({
  chatMessage,
  isRightAligned,
  isViewingAgentPerspective,
  canRecall,
  copied,
  onCopyFeedback,
  onTogglePicker,
  pickerTriggerRef,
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
          ref={pickerTriggerRef}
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
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] text-ink-faint transition-colors hover:bg-rose-50 hover:text-rose-600"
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
  isOwnAgent = true,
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
  const pickerTriggerRef = useRef<HTMLButtonElement | null>(null);

  const handleClosePicker = () => {
    setPickerOpen(false);
  };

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
      pickerTriggerRef={pickerTriggerRef}
      onReply={onReply}
      onRecall={onRecall}
    />
  );

  if (isRightAligned) {
    return (
      <div className="relative mb-1 flex items-center justify-end gap-2">
        {actionBar}
        {!isViewingAgentPerspective && pickerOpen ? (
          <QuickReactionPicker
            onSelect={handleSelectReaction}
            onClose={handleClosePicker}
            triggerRef={pickerTriggerRef}
            align="right"
          />
        ) : null}
        <span className="text-ui-sm font-medium text-ink">
          {chatMessage.sender.name}
        </span>
        {collabRoleLabel ? (
          <span className="inline-flex shrink-0 items-center rounded-full bg-surface-hover px-[7px] py-[1px] text-2xs font-semibold text-ink-secondary">
            {collabRoleLabel}
          </span>
        ) : null}
        {!isViewingAgentPerspective ? (
          <span className="inline-flex items-center rounded-full bg-surface-inverse px-[7px] py-[1px] text-[11.5px] font-semibold text-white">
            你
          </span>
        ) : null}
        <span className="text-[11.5px] text-ink-faint tabular-nums">
          {formatMessageTime(chatMessage.createdAt)}
        </span>
      </div>
    );
  }

  return (
    <div className="mb-1.5 flex max-w-full flex-wrap items-center gap-x-2 gap-y-1">
      <div className="flex min-w-0 items-center gap-1.5">
        {onSelectSender ? (
          <button
            type="button"
            onClick={() => onSelectSender(chatMessage.sender)}
            className="cursor-pointer truncate text-ui font-medium text-ink transition-colors hover:underline"
          >
            {chatMessage.sender.name}
          </button>
        ) : (
          <span className="truncate text-ui font-medium text-ink">
            {chatMessage.sender.name}
          </span>
        )}
        {chatMessage.sender.kind === 'human' ? (
          <span className="inline-flex shrink-0 items-center rounded-full bg-brand-human px-2 py-[1px] text-2xs font-semibold text-white">
            真人
          </span>
        ) : isAgent ? (
          isOwnAgent ? (
            <span className="inline-flex shrink-0 items-center rounded-full bg-brand-violet-soft px-2 py-[1px] text-2xs font-medium text-brand-violet">
              你的 agent
            </span>
          ) : (
            <span className="inline-flex shrink-0 items-center rounded-full bg-surface-hover px-2 py-[1px] text-2xs font-medium text-ink-secondary">
              {chatMessage.sender.kind === 'agent' && chatMessage.sender.ownerName
                ? `${chatMessage.sender.ownerName}的 agent`
                : 'agent'}
            </span>
          )
        ) : null}
        {collabRoleLabel ? (
          <span className="inline-flex shrink-0 items-center rounded-full bg-surface-hover px-[7px] py-[1px] text-2xs font-semibold text-ink-secondary">
            {collabRoleLabel}
          </span>
        ) : null}
        <span className="shrink-0 text-[11.5px] text-ink-faint tabular-nums">
          {formatMessageTime(chatMessage.createdAt)}
        </span>
        {isNewMessage ? (
          <span className="inline-flex shrink-0 items-center rounded-full bg-blue-600 px-1.5 py-[1px] text-[10.5px] font-semibold text-white">
            新
          </span>
        ) : null}
        {mentionsSelf ? (
          <span className="inline-flex shrink-0 items-center rounded-full bg-status-warn-bg px-2 py-0.5 text-2xs font-medium text-status-warn-ink">
            {viewingAgent ? `@了 ${viewingAgent.name}` : '@了你'}
          </span>
        ) : null}
      </div>

      <div className="relative flex shrink-0 items-center gap-1.5">
        {actionBar}
        {!isViewingAgentPerspective && pickerOpen ? (
          <QuickReactionPicker
            onSelect={handleSelectReaction}
            onClose={handleClosePicker}
            triggerRef={pickerTriggerRef}
            align="left"
          />
        ) : null}
      </div>
    </div>
  );
}
