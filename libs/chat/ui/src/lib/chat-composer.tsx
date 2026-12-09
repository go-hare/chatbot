import {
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
} from '@chatbot/shared-util-domain';
import { AgentAvatar, AppTooltip, cn } from '@chatbot/shared-ui';
import {
  ArrowUp,
  AtSign,
  CornerUpLeft,
  Image as ImageIcon,
  Mic,
  MicOff,
  Paperclip,
  Smile,
  Square,
  X,
} from 'lucide-react';
import { AttachmentCards } from './attachment-cards';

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

export interface ChatComposerProps {
  readonly currentUser?: HumanSender | null;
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
  readonly onInputChange?: (value: string) => void;
  readonly onToggleMentionMenu?: () => void;
  readonly voiceEnabled?: boolean;
  readonly isRecordingVoice?: boolean;
  readonly onToggleVoice?: () => void;
}

export function ChatComposer({
  currentUser,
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
  onInputChange,
  onToggleMentionMenu,
  voiceEnabled = true,
  isRecordingVoice = false,
  onToggleVoice,
}: ChatComposerProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);

  const aui = useAui();
  const composerText = useAuiState((s) => s.composer.text);
  const isAttachmentOnlySend =
    composerText.trim().length === 0 && pendingAttachments.length > 0;
  const hasContent =
    composerText.trim().length > 0 || pendingAttachments.length > 0;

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
    onInputChange?.(next);
    setEmojiPickerOpen(false);
  };

  return (
    <div className="relative mx-auto flex w-full max-w-[820px] flex-col gap-2">
      {mentionPopoverSlot}

      {currentUser ? (
        <div className="flex items-center gap-[7px] pl-1 text-[12.5px] text-[#5f5f64]">
          <AgentAvatar sender={currentUser} size="xs" showStatusDot={false} />
          <span>
            以 <b className="font-semibold text-[#141414]">{currentUser.name}</b>{' '}
            的身份发言
          </span>
        </div>
      ) : null}

      <ComposerPrimitive.Root className="rounded-[20px] border border-[#00000021] bg-white transition-all focus-within:border-[#141414] focus-within:shadow-[0_0_0_4px_#0000000f]">
        {replyTarget ? (
          <div className="flex items-center justify-between gap-2 border-b border-black/[0.07] bg-[#f7f7f9] px-4 py-2 first:rounded-t-[19px]">
            <div className="flex min-w-0 items-center gap-2 text-[12px] text-[#00000080]">
              <CornerUpLeft className="h-3.5 w-3.5 shrink-0 text-[#00000066]" />
              <span className="shrink-0 font-medium text-[#141414]">
                回复 {replyTarget.sender.name}
              </span>
              <span className="truncate">{replyTarget.text}</span>
            </div>
            <button
              type="button"
              aria-label="取消引用回复"
              onClick={onClearReply}
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[#00000066] transition-colors hover:bg-black/[0.07] hover:text-[#141414]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : null}

        {pendingAttachments.length > 0 ? (
          <div className="border-b border-black/[0.07] px-4 pt-3 pb-2.5">
            <AttachmentCards
              variant="composer"
              attachments={pendingAttachments}
              onRemove={onRemoveAttachment}
            />
          </div>
        ) : null}

        <div className="pt-[10px] pr-[10px] pb-[8px] pl-[16px]">
          <ComposerPrimitive.Input
            rows={1}
            autoFocus
            placeholder={placeholder}
            onPaste={handlePaste}
            onKeyDown={handleKeyDown}
            onChange={(event) => {
              onInputChange?.(event.target.value);
            }}
            className="max-h-40 min-h-[28px] w-full resize-none bg-transparent pr-2 text-[14.5px] leading-relaxed text-[#141414] placeholder:text-[#0000004d] focus:outline-none"
          />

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
                  className="flex h-8 w-8 items-center justify-center rounded-full text-[#00000073] transition-colors hover:bg-black/[0.05] hover:text-[#141414]"
                >
                  <Paperclip className="h-[17px] w-[17px]" />
                </button>
              </AppTooltip>

              <AppTooltip label="上传图片">
                <button
                  type="button"
                  aria-label="上传图片"
                  onClick={() => imageInputRef.current?.click()}
                  className="flex h-8 w-8 items-center justify-center rounded-full text-[#00000073] transition-colors hover:bg-black/[0.05] hover:text-[#141414]"
                >
                  <ImageIcon className="h-[17px] w-[17px]" />
                </button>
              </AppTooltip>

              {onToggleMentionMenu ? (
                <AppTooltip label="提及 Agent (@)">
                  <button
                    type="button"
                    aria-label="提及 Agent"
                    onClick={() => {
                      onToggleMentionMenu();
                      const current = aui.composer().getState().text;
                      if (!current.endsWith('@')) {
                        aui
                          .composer()
                          .setText(
                            `${current}${current && !current.endsWith(' ') ? ' ' : ''}@`
                          );
                      }
                    }}
                    className="flex h-8 w-8 items-center justify-center rounded-full text-[#00000073] transition-colors hover:bg-black/[0.05] hover:text-[#141414]"
                  >
                    <AtSign className="h-[17px] w-[17px]" />
                  </button>
                </AppTooltip>
              ) : null}

              <AppTooltip label="插入表情">
                <button
                  type="button"
                  aria-label="插入表情"
                  aria-expanded={emojiPickerOpen}
                  onClick={() => setEmojiPickerOpen((prev) => !prev)}
                  className={cn(
                    'flex h-8 w-8 items-center justify-center rounded-full transition-colors',
                    emojiPickerOpen
                      ? 'bg-black/[0.07] text-[#141414]'
                      : 'text-[#00000073] hover:bg-black/[0.05] hover:text-[#141414]'
                  )}
                >
                  <Smile className="h-[17px] w-[17px]" />
                </button>
              </AppTooltip>

              {emojiPickerOpen ? (
                <div
                  role="dialog"
                  aria-label="常用表情"
                  className="absolute bottom-full left-0 z-30 mb-2 grid w-[224px] grid-cols-8 gap-1 rounded-2xl border border-black/[0.08] bg-white p-2 shadow-[0_12px_32px_-8px_rgba(0,0,0,0.16)]"
                >
                  {COMMON_EMOJIS.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      onClick={() => handleInsertEmoji(emoji)}
                      className="flex h-7 w-7 items-center justify-center rounded-lg text-[15px] transition-transform hover:scale-110 hover:bg-black/[0.05]"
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
                        : 'text-[#00000073] hover:bg-black/[0.05] hover:text-[#141414]'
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
                    className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-[#141414] text-white transition-all hover:bg-[#2a2a2e]"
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
                        ? 'bg-[#141414] text-white hover:bg-[#2a2a2e]'
                        : 'bg-[#d8dae0] text-white disabled:cursor-not-allowed'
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
        <p role="alert" className="pl-1 text-[12px] text-[#c9372c]">
          {attachmentError}
        </p>
      ) : null}
    </div>
  );
}
