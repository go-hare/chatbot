import { useRef, type ChangeEvent, type ReactNode } from 'react';
import { ComposerPrimitive, useAui } from '@assistant-ui/react';
import type { ChatMessage, MessageAttachment } from '@chatbot/shared-domain';
import { AppTooltip, cn } from '@chatbot/ui';
import {
  ArrowUp,
  AtSign,
  CornerUpLeft,
  Mic,
  MicOff,
  Paperclip,
  Square,
  X,
} from 'lucide-react';
import { AttachmentCards } from './attachment-cards';

export interface ChatComposerProps {
  readonly placeholder?: string;
  readonly isRunning: boolean;
  readonly replyTarget: ChatMessage | null;
  readonly onClearReply: () => void;
  readonly pendingAttachments: readonly MessageAttachment[];
  readonly onAddFiles: (files: FileList) => void;
  readonly onRemoveAttachment: (id: string) => void;
  readonly mentionPopoverSlot?: ReactNode;
  readonly onInputChange?: (value: string) => void;
  readonly onToggleMentionMenu?: () => void;
  readonly voiceEnabled?: boolean;
  readonly isRecordingVoice?: boolean;
  readonly onToggleVoice?: () => void;
}

export function ChatComposer({
  placeholder = '发消息，输入 @ 指定 Agent 回复…',
  isRunning,
  replyTarget,
  onClearReply,
  pendingAttachments,
  onAddFiles,
  onRemoveAttachment,
  mentionPopoverSlot,
  onInputChange,
  onToggleMentionMenu,
  voiceEnabled = true,
  isRecordingVoice = false,
  onToggleVoice,
}: ChatComposerProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const aui = useAui();

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    if (event.target.files && event.target.files.length > 0) {
      onAddFiles(event.target.files);
      event.target.value = '';
    }
  };

  return (
    <div className="relative mx-auto w-full max-w-[780px] px-5 pt-2 pb-5">
      {mentionPopoverSlot}

      <ComposerPrimitive.Root className="rounded-[24px] border border-[#00000014] bg-white/95 shadow-[0_12px_36px_-14px_rgba(0,0,0,0.12)] backdrop-blur-xl transition-colors focus-within:border-[#0000002e]">
        {replyTarget ? (
          <div className="flex items-center justify-between gap-2 border-b border-[#0000000c] bg-[#f5f5f7]/70 px-4 py-2 first:rounded-t-[23px]">
            <div className="flex min-w-0 items-center gap-2 text-[12px] text-[#00000080]">
              <CornerUpLeft className="h-3.5 w-3.5 shrink-0 text-[#00000066]" />
              <span className="shrink-0 font-medium text-[#000000c2]">
                回复 {replyTarget.sender.name}
              </span>
              <span className="truncate">{replyTarget.text}</span>
            </div>
            <button
              type="button"
              aria-label="取消引用回复"
              onClick={onClearReply}
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[#00000066] hover:bg-black/[0.06] hover:text-[#000000db]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : null}

        {pendingAttachments.length > 0 ? (
          <div className="border-b border-[#0000000c] px-4 pt-3 pb-2.5">
            <AttachmentCards
              attachments={pendingAttachments}
              onRemove={onRemoveAttachment}
            />
          </div>
        ) : null}

        <div className="px-4 pt-3 pb-2">
          <ComposerPrimitive.Input
            rows={1}
            autoFocus
            placeholder={placeholder}
            onChange={(event) => {
              onInputChange?.(event.target.value);
            }}
            className="max-h-40 min-h-[26px] w-full resize-none bg-transparent text-[14.5px] leading-relaxed text-[#000000db] placeholder:text-[#00000050] focus:outline-none"
          />
        </div>

        <div className="flex items-center justify-between px-3 pb-2.5">
          <div className="flex items-center gap-1">
            <input
              ref={fileInputRef}
              type="file"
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
                className="flex h-8 w-8 items-center justify-center rounded-full text-[#00000078] transition-colors hover:bg-black/[0.05] hover:text-[#000000db]"
              >
                <Paperclip className="h-4 w-4" />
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
                      aui.composer().setText(`${current}${current && !current.endsWith(' ') ? ' ' : ''}@`);
                    }
                  }}
                  className="flex h-8 w-8 items-center justify-center rounded-full text-[#00000078] transition-colors hover:bg-black/[0.05] hover:text-[#000000db]"
                >
                  <AtSign className="h-4 w-4" />
                </button>
              </AppTooltip>
            ) : null}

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
                      : 'text-[#00000078] hover:bg-black/[0.05] hover:text-[#000000db]'
                  )}
                >
                  {isRecordingVoice ? (
                    <MicOff className="h-4 w-4 animate-pulse" />
                  ) : (
                    <Mic className="h-4 w-4" />
                  )}
                </button>
              </AppTooltip>
            ) : null}
          </div>

          <div className="flex items-center gap-2">
            {isRunning ? (
              <AppTooltip label="停止生成">
                <ComposerPrimitive.Cancel className="flex h-8 w-8 items-center justify-center rounded-full bg-[#1d1d1f] text-white transition-transform hover:scale-[1.03] active:scale-[0.97]">
                  <Square className="h-3 w-3 fill-current" />
                </ComposerPrimitive.Cancel>
              </AppTooltip>
            ) : (
              <AppTooltip label="发送 (Enter)">
                <ComposerPrimitive.Send className="flex h-8 w-8 items-center justify-center rounded-full bg-[#1d1d1f] text-white transition-all hover:bg-black disabled:cursor-not-allowed disabled:opacity-30">
                  <ArrowUp className="h-4 w-4" />
                </ComposerPrimitive.Send>
              </AppTooltip>
            )}
          </div>
        </div>
      </ComposerPrimitive.Root>
    </div>
  );
}
