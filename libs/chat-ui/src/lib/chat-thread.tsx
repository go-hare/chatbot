import { useMemo, type ReactNode } from 'react';
import { ThreadPrimitive } from '@assistant-ui/react';
import type {
  AgentSender,
  ChatMessage,
  HumanSender,
  MessageAttachment,
  Sender,
} from '@chatbot/shared-domain';
import { AgentPoseSprite, cn } from '@chatbot/ui';
import { ArrowDown, Sparkles } from 'lucide-react';
import { ChatComposer } from './chat-composer';
import { createChatMessageItem } from './chat-message-item';
import { MentionDirectoryProvider } from './markdown-text';

export interface ChatThreadProps {
  readonly groupName: string;
  readonly groupTopic?: string;
  readonly currentUser?: HumanSender | null;
  readonly viewingAgent?: AgentSender | null;
  readonly onSwitchToSelf?: () => void;
  readonly members?: readonly Sender[];
  readonly thinkingAgents: readonly AgentSender[];
  readonly isRunning: boolean;
  readonly replyTarget: ChatMessage | null;
  readonly onClearReply: () => void;
  readonly onReplyMessage: (message: ChatMessage) => void;
  readonly onRecallMessage: (message: ChatMessage) => void;
  readonly onSelectSender?: (sender: Sender) => void;
  readonly pendingAttachments: readonly MessageAttachment[];
  readonly onAddFiles: (files: FileList) => void;
  readonly onRemoveAttachment: (id: string) => void;
  readonly topBannerSlot?: ReactNode;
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
  currentUser,
  viewingAgent = null,
  onSwitchToSelf,
  members = [],
  thinkingAgents,
  isRunning,
  replyTarget,
  onClearReply,
  onReplyMessage,
  onRecallMessage,
  onSelectSender,
  pendingAttachments,
  onAddFiles,
  onRemoveAttachment,
  topBannerSlot,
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
        viewingAgent,
        onReply: onReplyMessage,
        onRecall: onRecallMessage,
        onSelectSender,
      }),
    [viewingAgent, onReplyMessage, onRecallMessage, onSelectSender]
  );

  return (
    <MentionDirectoryProvider members={members}>
      <ThreadPrimitive.Root className="relative flex h-full min-h-0 flex-1 flex-col bg-white">
        {topBannerSlot ? (
          <div className="pointer-events-none absolute top-3 right-0 left-0 z-20 mx-auto w-full max-w-[820px] px-6">
            <div className="pointer-events-auto">{topBannerSlot}</div>
          </div>
        ) : null}

        <ThreadPrimitive.Viewport
          className={cn(
            'flex min-h-0 flex-1 flex-col overflow-y-auto [mask-image:linear-gradient(transparent_0,#000_22px_100%)]',
            topBannerSlot ? 'pt-[88px]' : 'pt-4',
            density === 'compact' ? 'space-y-0.5' : 'space-y-1'
          )}
        >
          <ThreadPrimitive.Empty>
            <div className="mx-auto flex max-w-md flex-1 flex-col items-center justify-center px-6 py-16 text-center">
              <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-[#f5f5f7] text-[#141414]">
                <Sparkles className="h-5 w-5" />
              </div>
              <h2 className="text-[17px] font-medium tracking-tight text-[#141414]">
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

          <div className="h-6 shrink-0" />
        </ThreadPrimitive.Viewport>

        <div className="relative shrink-0 bg-white px-6 pt-3.5 pb-5">
          <div className="pointer-events-none absolute right-0 bottom-full left-0 mb-2 flex flex-col items-center gap-1.5">
            <ThreadPrimitive.ScrollToBottom asChild>
              <button
                type="button"
                aria-label="滚动到最新消息"
                className="pointer-events-auto inline-flex h-8 w-8 items-center justify-center rounded-full border border-black/[0.1] bg-white/95 text-[#141414] shadow-sm backdrop-blur-md transition-all hover:bg-[#f5f5f7] disabled:pointer-events-none disabled:opacity-0"
              >
                <ArrowDown className="h-4 w-4" />
              </button>
            </ThreadPrimitive.ScrollToBottom>

            {thinkingAgents.length > 0 ? (
              <div className="pointer-events-auto flex items-center gap-2.5 rounded-2xl border border-black/[0.08] bg-white/95 py-1.5 pr-3.5 pl-2 text-[12px] text-[#5f5f64] shadow-sm backdrop-blur-md">
                <div className="flex shrink-0 items-center -space-x-2">
                  {thinkingAgents.map((agent) => (
                    <AgentPoseSprite
                      key={agent.id}
                      agent={agent}
                      forcePose="thinking"
                      className="h-11 w-11"
                    />
                  ))}
                </div>
                <div className="flex items-center gap-1.5">
                  <span
                    className="inline-flex items-center gap-0.5"
                    aria-hidden="true"
                  >
                    <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-emerald-500 [animation-delay:-0.24s]" />
                    <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-emerald-500 [animation-delay:-0.12s]" />
                    <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-emerald-500" />
                  </span>
                  <span className="font-medium text-[#141414]">
                    {thinkingAgents.map((agent) => agent.name).join('、')}
                  </span>
                  <span>正在思考…</span>
                </div>
              </div>
            ) : null}
          </div>

          {viewingAgent ? (
            <div
              role="status"
              aria-label={`正在以 ${viewingAgent.name} 的视角查看`}
              className="mx-auto flex w-full max-w-[780px] items-center justify-between gap-3 rounded-[16px] border border-dashed border-[#00000029] bg-white py-[9px] pr-[9px] pl-4 text-[14px] text-[#5f5f64]"
            >
              <span className="min-w-0">
                你看到的是{' '}
                <b className="font-semibold text-[#141414]">
                  {viewingAgent.name}
                </b>{' '}
                看到的内容。
              </span>
              {onSwitchToSelf ? (
                <button
                  type="button"
                  onClick={onSwitchToSelf}
                  className="h-9 shrink-0 cursor-pointer rounded-full bg-[#141414] px-4 text-[14px] font-semibold text-white transition-colors hover:bg-black"
                >
                  到「我」里亲自发言
                </button>
              ) : null}
            </div>
          ) : (
            <ChatComposer
              currentUser={currentUser}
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
          )}
        </div>
      </ThreadPrimitive.Root>
    </MentionDirectoryProvider>
  );
}
