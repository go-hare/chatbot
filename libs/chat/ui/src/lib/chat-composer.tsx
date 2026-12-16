import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { ComposerPrimitive, useAui, useAuiState } from '@assistant-ui/react';
import type {
  ChatMessage,
  HumanSender,
  MessageAttachment,
  Sender,
} from '@chatbot/shared-util-domain';
import { AgentAvatar, AppTooltip, cn } from '@chatbot/shared-ui';
import {
  ArrowUp,
  AtSign,
  CornerUpLeft,
  Image as ImageIcon,
  MessageSquarePlus,
  Mic,
  MicOff,
  Paperclip,
  Smile,
  Square,
  X,
} from 'lucide-react';
import { AttachmentCards } from './attachment-cards';
import {
  buildMentionDirectory,
  extractComposerMentionChips,
  getMentionPillClasses,
  removeMentionFromText,
  tokenizeMentions,
} from './mention-highlight';

const COMMON_EMOJIS = [
  '😀',
  '😂',
  '🙂',
  '😉',
  '🤔',
  '👍',
  '👏',
  '🎉',
  '🚀',
  '🔥',
  '❤️',
  '✨',
  '💡',
  '✅',
  '👀',
  '🙏',
] as const;

const CARET_NAVIGATION_KEYS = new Set([
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
  'PageUp',
  'PageDown',
]);

export interface ComposerCaretRequest {
  readonly position: number;
  readonly text: string;
  readonly nonce: number;
}

export interface ChatComposerProps {
  readonly currentUser?: HumanSender | null;
  readonly members?: readonly Sender[];
  readonly placeholder?: string;
  readonly isRunning: boolean;
  readonly replyTarget: ChatMessage | null;
  readonly onClearReply: () => void;
  readonly pendingAttachments: readonly MessageAttachment[];
  readonly onAddFiles: (files: FileList | readonly File[]) => void;
  readonly onRemoveAttachment: (id: string) => void;
  readonly attachmentError?: string | null;
  readonly onSendAttachmentsOnly?: () => void;
  readonly mentionPopoverSlot?: ReactNode;
  readonly mentionMenuOpen?: boolean;
  readonly onInputChange?: (value: string, caretPos?: number) => void;
  readonly onInputKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  readonly onToggleMentionMenu?: () => void;
  readonly caretRequest?: ComposerCaretRequest | null;
  readonly voiceEnabled?: boolean;
  readonly isRecordingVoice?: boolean;
  readonly onToggleVoice?: () => void;
  readonly onResetContext?: () => void | Promise<void>;
  readonly isResettingContext?: boolean;
}

export function ChatComposer({
  members,
  placeholder = '以你自己的身份说点什么',
  isRunning,
  replyTarget,
  onClearReply,
  pendingAttachments,
  onAddFiles,
  onRemoveAttachment,
  attachmentError = null,
  onSendAttachmentsOnly,
  mentionPopoverSlot,
  mentionMenuOpen = false,
  onInputChange,
  onInputKeyDown,
  onToggleMentionMenu,
  caretRequest = null,
  voiceEnabled = true,
  isRecordingVoice = false,
  onToggleVoice,
  onResetContext,
  isResettingContext = false,
}: ChatComposerProps) {
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const emojiPickerRef = useRef<HTMLDivElement | null>(null);
  const emojiTriggerRef = useRef<HTMLButtonElement | null>(null);
  const lastAppliedCaretNonceRef = useRef<number | null>(null);
  const localCaretTargetRef = useRef<{
    readonly position: number;
    readonly text: string;
  } | null>(null);
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
  const [isComposing, setIsComposing] = useState(false);

  const aui = useAui();
  const composerText = useAuiState((s) => s.composer.text);
  const mentionDirectory = useMemo(
    () => buildMentionDirectory(members),
    [members]
  );
  const mentionSegments = useMemo(
    () => tokenizeMentions(composerText, mentionDirectory),
    [composerText, mentionDirectory]
  );
  const mentionChips = useMemo(
    () => extractComposerMentionChips(mentionSegments, members),
    [mentionSegments, members]
  );
  const hasMentionHighlight =
    !isComposing &&
    mentionSegments.some((segment) => segment.kind === 'mention');
  const isAttachmentOnlySend =
    composerText.trim().length === 0 && pendingAttachments.length > 0;
  const hasContent =
    composerText.trim().length > 0 || pendingAttachments.length > 0;

  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) {
      return;
    }
    if (
      caretRequest &&
      lastAppliedCaretNonceRef.current !== caretRequest.nonce &&
      el.value === caretRequest.text
    ) {
      lastAppliedCaretNonceRef.current = caretRequest.nonce;
      const pos = Math.max(0, Math.min(caretRequest.position, el.value.length));
      el.focus();
      el.setSelectionRange(pos, pos);
      return;
    }
    const localTarget = localCaretTargetRef.current;
    if (localTarget && el.value === localTarget.text) {
      localCaretTargetRef.current = null;
      const pos = Math.max(0, Math.min(localTarget.position, el.value.length));
      el.focus();
      el.setSelectionRange(pos, pos);
    }
  }, [caretRequest, composerText]);

  useEffect(() => {
    if (backdropRef.current && inputRef.current) {
      backdropRef.current.scrollTop = inputRef.current.scrollTop;
      backdropRef.current.scrollLeft = inputRef.current.scrollLeft;
    }
  }, [composerText, hasMentionHighlight]);

  useEffect(() => {
    if (!emojiPickerOpen) {
      return;
    }
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (
        target &&
        (emojiPickerRef.current?.contains(target) ||
          emojiTriggerRef.current?.contains(target))
      ) {
        return;
      }
      setEmojiPickerOpen(false);
    };
    const handleEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setEmojiPickerOpen(false);
      }
    };
    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleEscape, true);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleEscape, true);
    };
  }, [emojiPickerOpen]);

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    if (event.target.files && event.target.files.length > 0) {
      onAddFiles(event.target.files);
      event.target.value = '';
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const pastedFiles = event.clipboardData?.files;
    if (pastedFiles && pastedFiles.length > 0) {
      event.preventDefault();
      onAddFiles(pastedFiles);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    onInputKeyDown?.(event);
    if (event.defaultPrevented) {
      return;
    }
    if (
      event.key === 'Enter' &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing &&
      isAttachmentOnlySend &&
      !isRunning &&
      onSendAttachmentsOnly
    ) {
      event.preventDefault();
      onSendAttachmentsOnly();
    }
  };

  const handleInsertEmoji = (emoji: string) => {
    const current = aui.composer().getState().text;
    const next = `${current}${emoji}`;
    aui.composer().setText(next);
    onInputChange?.(next, next.length);
    setEmojiPickerOpen(false);
  };

  const handleRemoveMentionChip = (chipKey: string) => {
    const current = aui.composer().getState().text;
    const next = removeMentionFromText(
      current,
      mentionDirectory,
      chipKey,
      members
    );
    aui.composer().setText(next);
    onInputChange?.(next, next.length);
    inputRef.current?.focus();
  };

  const replyPreviewText = replyTarget
    ? replyTarget.text.trim()
      ? replyTarget.text
      : replyTarget.attachments.length > 0
        ? '[附件]'
        : ''
    : '';

  const backdropNodes = useMemo(() => {
    if (!hasMentionHighlight) {
      return null;
    }
    let offset = 0;
    return mentionSegments.map((segment) => {
      const keyOffset = offset;
      offset += segment.text.length;
      if (segment.kind === 'mention') {
        const mentionKind = segment.mentionKind ?? 'agent';
        return (
          <span
            key={`cm-${keyOffset}`}
            data-composer-mention={mentionKind}
            data-composer-mention-platform={segment.platform}
            className={getMentionPillClasses(
              mentionKind,
              segment.platform,
              'composer'
            )}
          >
            {segment.text}
          </span>
        );
      }
      return <Fragment key={`ct-${keyOffset}`}>{segment.text}</Fragment>;
    });
  }, [hasMentionHighlight, mentionSegments]);

  return (
    <div className="relative mx-auto flex w-full max-w-[820px] flex-col gap-2">
      {mentionPopoverSlot}

      <ComposerPrimitive.Root className="rounded-panel border border-line-strong bg-surface/92 shadow-card backdrop-blur-md transition-all focus-within:border-line-ink focus-within:ring-4 focus-within:ring-line">
        {replyTarget ? (
          <div className="flex items-center justify-between gap-2 border-b border-line bg-surface-muted px-4 py-2 first:rounded-t-[19px]">
            <div className="flex min-w-0 items-center gap-2 text-ui-xs text-ink-muted">
              <CornerUpLeft className="h-3.5 w-3.5 shrink-0 text-ink-faint" />
              <span className="shrink-0 font-medium text-ink">
                回复 {replyTarget.sender.name}
              </span>
              <span className="truncate">{replyPreviewText}</span>
            </div>
            <button
              type="button"
              aria-label="取消引用回复"
              onClick={onClearReply}
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-ink-faint transition-colors hover:bg-line hover:text-ink"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : null}

        {pendingAttachments.length > 0 ? (
          <div className="border-b border-line px-4 pt-3 pb-2.5">
            <AttachmentCards
              variant="composer"
              attachments={pendingAttachments}
              onRemove={onRemoveAttachment}
            />
          </div>
        ) : null}

        <div className="pt-[10px] pr-[10px] pb-[8px] pl-[16px]">
          {mentionChips.length > 0 ? (
            <div
              data-composer-mention-chips="true"
              className="mb-2 flex flex-wrap items-center gap-1.5 pr-2"
            >
              {mentionChips.map((chip) => (
                <span
                  key={chip.key}
                  className={getMentionPillClasses(
                    chip.mentionKind,
                    chip.platform,
                    'chip'
                  )}
                >
                  {chip.sender ? (
                    <AgentAvatar
                      sender={chip.sender}
                      size="2xs"
                      showStatusDot={false}
                    />
                  ) : (
                    <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-current/12 text-[10px] font-semibold">
                      @
                    </span>
                  )}
                  <span className="max-w-[140px] truncate">{chip.label}</span>
                  <button
                    type="button"
                    aria-label={`移除提及 ${chip.label}`}
                    onClick={() => handleRemoveMentionChip(chip.key)}
                    className="inline-flex h-3.5 w-3.5 cursor-pointer items-center justify-center rounded-full opacity-60 transition-opacity hover:bg-current/12 hover:opacity-100"
                  >
                    <X className="h-2.5 w-2.5" aria-hidden="true" />
                  </button>
                </span>
              ))}
            </div>
          ) : null}

          <div className="relative">
            {hasMentionHighlight ? (
              <div
                ref={backdropRef}
                aria-hidden="true"
                data-composer-mention-backdrop="true"
                className="pointer-events-none absolute inset-0 overflow-hidden pr-2 text-[14.5px] leading-relaxed font-normal whitespace-pre-wrap break-words text-ink"
              >
                {backdropNodes}
                {composerText.endsWith('\n') ? '\u200b' : null}
              </div>
            ) : null}

            <ComposerPrimitive.Input
              ref={inputRef}
              rows={1}
              autoFocus
              placeholder={placeholder}
              onPaste={handlePaste}
              onKeyDown={handleKeyDown}
              onCompositionStart={() => setIsComposing(true)}
              onCompositionEnd={() => setIsComposing(false)}
              onScroll={(event) => {
                if (backdropRef.current) {
                  backdropRef.current.scrollTop = event.currentTarget.scrollTop;
                  backdropRef.current.scrollLeft =
                    event.currentTarget.scrollLeft;
                }
              }}
              onChange={(event) => {
                const el = event.currentTarget;
                onInputChange?.(el.value, el.selectionStart ?? el.value.length);
              }}
              onClick={(event) => {
                const el = event.currentTarget;
                onInputChange?.(el.value, el.selectionStart ?? el.value.length);
              }}
              onKeyUp={(event) => {
                if (!CARET_NAVIGATION_KEYS.has(event.key)) {
                  return;
                }
                if (
                  mentionMenuOpen &&
                  (event.key === 'ArrowUp' || event.key === 'ArrowDown')
                ) {
                  return;
                }
                const el = event.currentTarget;
                onInputChange?.(el.value, el.selectionStart ?? el.value.length);
              }}
              className={cn(
                'relative z-10 block max-h-40 min-h-[28px] w-full resize-none bg-transparent pr-2 text-[14.5px] leading-relaxed font-normal placeholder:text-ink-faint focus:outline-none',
                hasMentionHighlight
                  ? 'text-transparent caret-ink selection:bg-brand-violet/20'
                  : 'text-ink'
              )}
            />
          </div>

          <div className="mt-2 flex items-center justify-between">
            <div className="relative flex items-center gap-0.5">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                onChange={handleFileChange}
                className="hidden"
                aria-hidden="true"
              />
              <input
                ref={imageInputRef}
                type="file"
                accept="image/*"
                multiple
                onChange={handleFileChange}
                className="hidden"
                aria-hidden="true"
              />

              <AppTooltip label="添加附件">
                <button
                  type="button"
                  aria-label="添加附件"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex h-8 w-8 items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-line-subtle hover:text-ink"
                >
                  <Paperclip className="h-[17px] w-[17px]" />
                </button>
              </AppTooltip>

              <AppTooltip label="上传图片">
                <button
                  type="button"
                  aria-label="上传图片"
                  onClick={() => imageInputRef.current?.click()}
                  className="flex h-8 w-8 items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-line-subtle hover:text-ink"
                >
                  <ImageIcon className="h-[17px] w-[17px]" />
                </button>
              </AppTooltip>

              {onToggleMentionMenu ? (
                <AppTooltip label="提及成员 (@)">
                  <button
                    type="button"
                    data-mention-trigger="true"
                    aria-label="提及 Agent"
                    aria-expanded={mentionMenuOpen}
                    onClick={() => {
                      const willOpen = !mentionMenuOpen;
                      onToggleMentionMenu();
                      if (willOpen) {
                        const current = aui.composer().getState().text;
                        const caret =
                          inputRef.current?.selectionStart ?? current.length;
                        const clampedCaret = Math.max(
                          0,
                          Math.min(caret, current.length)
                        );
                        const before = current.slice(0, clampedCaret);
                        const after = current.slice(clampedCaret);
                        if (!/(?:^|\s)@$/.test(before)) {
                          const insertion =
                            before.length > 0 && !/\s$/.test(before)
                              ? ' @'
                              : '@';
                          const nextText = `${before}${insertion}${after}`;
                          const nextCaret = before.length + insertion.length;
                          localCaretTargetRef.current = {
                            position: nextCaret,
                            text: nextText,
                          };
                          aui.composer().setText(nextText);
                          onInputChange?.(nextText, nextCaret);
                        } else {
                          onInputChange?.(current, clampedCaret);
                        }
                      }
                      inputRef.current?.focus();
                    }}
                    className="flex h-8 w-8 items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-line-subtle hover:text-ink"
                  >
                    <AtSign className="h-[17px] w-[17px]" />
                  </button>
                </AppTooltip>
              ) : null}

              <AppTooltip label="插入表情">
                <button
                  ref={emojiTriggerRef}
                  type="button"
                  aria-label="插入表情"
                  aria-expanded={emojiPickerOpen}
                  onClick={() => setEmojiPickerOpen((prev) => !prev)}
                  className={cn(
                    'flex h-8 w-8 items-center justify-center rounded-full transition-colors',
                    emojiPickerOpen
                      ? 'bg-line text-ink'
                      : 'text-ink-muted hover:bg-line-subtle hover:text-ink'
                  )}
                >
                  <Smile className="h-[17px] w-[17px]" />
                </button>
              </AppTooltip>

              {onResetContext ? (
                <AppTooltip label="开启新会话（清空上下文 /new）">
                  <button
                    type="button"
                    aria-label="开启新会话"
                    data-testid="reset-context-button"
                    disabled={isResettingContext}
                    onClick={() => {
                      void onResetContext();
                    }}
                    className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-line-subtle hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <MessageSquarePlus className="h-[17px] w-[17px]" />
                  </button>
                </AppTooltip>
              ) : null}

              {emojiPickerOpen ? (
                <div
                  ref={emojiPickerRef}
                  role="dialog"
                  data-native-overlay="true"
                  aria-label="常用表情"
                  className="absolute bottom-full left-0 z-30 mb-2 grid w-[224px] grid-cols-8 gap-1 rounded-2xl border border-line bg-surface p-2 shadow-popover"
                >
                  {COMMON_EMOJIS.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      onClick={() => handleInsertEmoji(emoji)}
                      className="flex h-7 w-7 items-center justify-center rounded-lg text-ui-lg transition-transform hover:scale-110 hover:bg-line-subtle"
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>

            <div className="flex items-center gap-1.5">
              {voiceEnabled && onToggleVoice ? (
                <AppTooltip label={isRecordingVoice ? '停止语音输入' : '语音输入'}>
                  <button
                    type="button"
                    aria-label={isRecordingVoice ? '停止语音输入' : '语音输入'}
                    onClick={onToggleVoice}
                    className={cn(
                      'flex h-8 w-8 items-center justify-center rounded-full transition-colors',
                      isRecordingVoice
                        ? 'bg-rose-500/12 text-rose-600'
                        : 'text-ink-muted hover:bg-line-subtle hover:text-ink'
                    )}
                  >
                    {isRecordingVoice ? (
                      <MicOff className="h-[17px] w-[17px] animate-pulse" />
                    ) : (
                      <Mic className="h-[17px] w-[17px]" />
                    )}
                  </button>
                </AppTooltip>
              ) : null}

              {isRunning ? (
                <AppTooltip label="停止生成">
                  <ComposerPrimitive.Cancel className="flex h-8 w-8 items-center justify-center rounded-full bg-rose-500 text-white transition-transform hover:scale-[1.03] active:scale-[0.97]">
                    <Square className="h-3 w-3 fill-current" />
                  </ComposerPrimitive.Cancel>
                </AppTooltip>
              ) : isAttachmentOnlySend && onSendAttachmentsOnly ? (
                <AppTooltip label="发送 (Enter)">
                  <button
                    type="button"
                    aria-label="发送"
                    onClick={onSendAttachmentsOnly}
                    className="ui-btn-primary flex h-8 w-8 cursor-pointer items-center justify-center rounded-full"
                  >
                    <ArrowUp className="h-4 w-4" />
                  </button>
                </AppTooltip>
              ) : (
                <AppTooltip label="发送 (Enter)">
                  <ComposerPrimitive.Send
                    aria-label="发送"
                    className={cn(
                      'flex h-8 w-8 items-center justify-center rounded-full transition-all',
                      hasContent
                        ? 'bg-surface-inverse text-white hover:bg-surface-inverse-hover'
                        : 'bg-surface-active text-white disabled:cursor-not-allowed'
                    )}
                  >
                    <ArrowUp className="h-4 w-4" />
                  </ComposerPrimitive.Send>
                </AppTooltip>
              )}
            </div>
          </div>
        </div>
      </ComposerPrimitive.Root>

      {attachmentError ? (
        <p role="alert" className="pl-1 text-ui-xs text-danger">
          {attachmentError}
        </p>
      ) : null}
    </div>
  );
}
