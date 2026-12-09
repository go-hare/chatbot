import { useMemo, type ReactNode } from 'react';
import { ThreadPrimitive } from '@assistant-ui/react';
import type {
  AgentSender,
  ChatMessage,
  MessageAttachment,
} from '@chatbot/shared-domain';
import { cn } from '@chatbot/ui';
import { ArrowDown, Sparkles } from 'lucide-react';
import { ChatComposer } from './chat-composer';
import { createChatMessageItem } from './chat-message-item';

export interface ChatThreadProps {
  readonly groupName: string;
  readonly groupTopic?: string;
  readonly thinkingAgents: readonly AgentSender[];
  readonly isRunning: boolean;
  readonly replyTarget: ChatMessage | null;
  readonly onClearReply: () => void;
  readonly onReplyMessage: (message: ChatMessage) => void;
  readonly onRecallMessage: (message: ChatMessage) => void;
  readonly pendingAttachments: readonly MessageAttachment[];
  readonly onAddFiles: (files: FileList) => void;
  readonly onRemoveAttachment: (id: string) => void;
  readonly mentionPopoverSlot?: ReactNode;
  readonly onComposerInputChange?: (value: string) => void;
  readonly onToggleMentionMenu?: () => void;
  readonly voiceEnabled?: boolean;
  readonly isRecordingVoice?: boolean;
  readonly onToggleVoice?: () => void;
  readonly density?: 'comfortable' | 'compact';
}

export function ChatThread({
  groupName,
  groupTopic,
  thinkingAgents,
  isRunning,
  replyTarget,
  onClearReply,
  onReplyMessage,
  onRecallMessage,
  pendingAttachments,
  onAddFiles,
  onRemoveAttachment,
  mentionPopoverSlot,
  onComposerInputChange,
  onToggleMentionMenu,
  voiceEnabled,
  isRecordingVoice,
  onToggleVoice,
  density = 'comfortable',
}: ChatThreadProps) {
  const MessageComponent = useMemo(
    () =>
      createChatMessageItem({
        onReply: onReplyMessage,
        onRecall: onRecallMessage,
      }),
    [onReplyMessage, onRecallMessage]
  );

  return (
    <ThreadPrimitive.Root className="relative flex h-full min-h-0 flex-1 flex-col bg-transparent">
      <ThreadPrimitive.Viewport
        className={cn(
          'flex min-h-0 flex-1 flex-col overflow-y-auto pt-4',
          density === 'compact' ? 'space-y-0.5' : 'space-y-1.5'
        )}
      >
        <ThreadPrimitive.Empty>
          <div className="mx-auto flex max-w-md flex-1 flex-col items-center justify-center px-6 py-16 text-center">
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-blue-500 via-indigo-500 to-pink-500 text-white shadow-[0_8px_22px_-6px_rgba(99,102,241,0.5)]">
              <Sparkles className="h-5 w-5" />
            </div>
            <h2 className="text-[17px] font-medium tracking-tight text-[#000000db]">
              {groupName}
            </h2>
            {groupTopic ? (
              <p className="mt-1.5 text-[13.5px] leading-relaxed text-[#00000075]">
                {groupTopic}
              </p>
            ) : null}
          </div>
        </ThreadPrimitive.Empty>

        <ThreadPrimitive.Messages
          components={{
            UserMessage: MessageComponent,
            AssistantMessage: MessageComponent,
          }}
        />

        <div className="h-4 shrink-0" />

        <ThreadPrimitive.ViewportFooter className="sticky bottom-0 mt-auto flex flex-col items-center bg-gradient-to-t from-[#fcfdff] via-[#fcfdff]/85 to-transparent pt-2">
          <ThreadPrimitive.ScrollToBottom asChild>
            <button
              type="button"
              aria-label="滚动到最新消息"
              className="mb-2 inline-flex h-8 w-8 items-center justify-center rounded-full border border-indigo-950/[0.1] bg-white/95 text-indigo-600 shadow-sm backdrop-blur-md transition-all hover:bg-indigo-50 hover:text-indigo-700 disabled:pointer-events-none disabled:opacity-0"
            >
              <ArrowDown className="h-4 w-4" />
            </button>
          </ThreadPrimitive.ScrollToBottom>

          {thinkingAgents.length > 0 ? (
            <div className="mb-1.5 flex items-center gap-2 rounded-full border border-sky-200/70 bg-white/95 px-3 py-1 text-[12px] text-slate-600 shadow-xs backdrop-blur-md">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-sky-500" />
              <span>
                {thinkingAgents.map((agent) => agent.name).join('、')} 正在思考…
              </span>
            </div>
          ) : null}

          <ChatComposer
            isRunning={isRunning}
            replyTarget={replyTarget}
            onClearReply={onClearReply}
            pendingAttachments={pendingAttachments}
            onAddFiles={onAddFiles}
            onRemoveAttachment={onRemoveAttachment}
            mentionPopoverSlot={mentionPopoverSlot}
            onInputChange={onComposerInputChange}
            onToggleMentionMenu={onToggleMentionMenu}
            voiceEnabled={voiceEnabled}
            isRecordingVoice={isRecordingVoice}
            onToggleVoice={onToggleVoice}
          />
        </ThreadPrimitive.ViewportFooter>
      </ThreadPrimitive.Viewport>
    </ThreadPrimitive.Root>
  );
}
