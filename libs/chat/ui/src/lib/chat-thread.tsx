import {
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { ThreadPrimitive } from '@assistant-ui/react';
import {
  MAX_MESSAGE_ATTACHMENTS,
  type AgentSender,
  type ChatMessage,
  type ConversationStarter,
  type GroupCollabConfig,
  type HumanSender,
  type MessageAttachment,
  type Sender,
} from '@chatbot/shared-util-domain';
import { AgentAvatar, cn } from '@chatbot/shared-ui';
import { ArrowDown, Loader2, Sparkles } from 'lucide-react';
import { ChatComposer, type ComposerCaretRequest } from './chat-composer';
import {
  ChatMessageContextProvider,
  ChatMessageItem,
  type OptionSelectionSubmitPayload,
} from './chat-message-item';
import { MentionDirectoryProvider } from './markdown-text';
import {
  PREVIEW_TAB_DRAG_MIME,
  getActiveDraggedPreviewTab,
  parsePreviewTabDragPayload,
  setActiveDraggedPreviewTab,
  type PreviewTabDragPayload,
} from './preview/preview-context';

const THREAD_MESSAGE_COMPONENTS = {
  UserMessage: ChatMessageItem,
  AssistantMessage: ChatMessageItem,
};

export interface ChatThreadProps {
  readonly groupName: string;
  readonly groupTopic?: string;
  readonly groupCollab?: GroupCollabConfig;
  readonly groupWorkdir?: string;
  readonly autoExpandLongMessages?: boolean;
  readonly currentUser?: HumanSender | null;
  readonly viewingAgent?: AgentSender | null;
  readonly onSwitchToSelf?: () => void;
  readonly members?: readonly Sender[];
  readonly thinkingAgents: readonly AgentSender[];
  readonly isRunning: boolean;
  readonly hasMoreOlderMessages?: boolean;
  readonly isLoadingOlderMessages?: boolean;
  readonly onLoadOlderMessages?: () => void | Promise<void>;
  readonly replyTarget: ChatMessage | null;
  readonly onClearReply: () => void;
  readonly onReplyMessage: (message: ChatMessage) => void;
  readonly onRecallMessage: (message: ChatMessage) => void;
  readonly onToggleReaction?: (messageId: string, emoji: string) => void;
  readonly onSelectSender?: (sender: Sender) => void;
  readonly onSubmitOptionSelection?: (
    payload: OptionSelectionSubmitPayload
  ) => Promise<void>;
  readonly findReplyMessageForSeq?: (seq: number) => ChatMessage | undefined;
  readonly pendingAttachments: readonly MessageAttachment[];
  readonly onAddFiles: (files: FileList | readonly File[]) => void;
  readonly onRemoveAttachment: (id: string) => void;
  readonly attachmentError?: string | null;
  readonly onSendAttachmentsOnly?: () => void;
  readonly topBannerSlot?: ReactNode;
  readonly mentionPopoverSlot?: ReactNode;
  readonly mentionMenuOpen?: boolean;
  readonly onComposerInputChange?: (value: string, caretPos?: number) => void;
  readonly onComposerKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  readonly onToggleMentionMenu?: () => void;
  readonly composerCaretRequest?: ComposerCaretRequest | null;
  readonly conversationStarters?: readonly ConversationStarter[];
  readonly onSelectConversationStarter?: (starter: ConversationStarter) => void;
  readonly voiceEnabled?: boolean;
  readonly isRecordingVoice?: boolean;
  readonly onToggleVoice?: () => void;
  readonly onResetContext?: () => void | Promise<void>;
  readonly isResettingContext?: boolean;
  readonly density?: 'comfortable' | 'compact';
  readonly onDropPreviewTab?: (tab: PreviewTabDragPayload) => void;
}

export function ChatThread({
  groupName,
  groupTopic,
  groupCollab,
  groupWorkdir,
  autoExpandLongMessages = true,
  currentUser,
  viewingAgent = null,
  onSwitchToSelf,
  members = [],
  thinkingAgents,
  isRunning,
  hasMoreOlderMessages = false,
  isLoadingOlderMessages = false,
  onLoadOlderMessages,
  replyTarget,
  onClearReply,
  onReplyMessage,
  onRecallMessage,
  onToggleReaction,
  onSelectSender,
  onSubmitOptionSelection,
  findReplyMessageForSeq,
  pendingAttachments,
  onAddFiles,
  onRemoveAttachment,
  attachmentError = null,
  onSendAttachmentsOnly,
  topBannerSlot,
  mentionPopoverSlot,
  mentionMenuOpen,
  onComposerInputChange,
  onComposerKeyDown,
  onToggleMentionMenu,
  composerCaretRequest = null,
  conversationStarters = [],
  onSelectConversationStarter,
  voiceEnabled,
  isRecordingVoice,
  onToggleVoice,
  onResetContext,
  isResettingContext = false,
  density = 'comfortable',
  onDropPreviewTab,
}: ChatThreadProps) {
  const messageContextValue = useMemo(
    () => ({
      currentUser,
      viewingAgent,
      members,
      groupCollab,
      groupWorkdir,
      autoExpandLongMessages,
      onReply: onReplyMessage,
      onRecall: onRecallMessage,
      onToggleReaction,
      onSelectSender,
      onSubmitOptionSelection,
      findReplyMessageForSeq,
    }),
    [
      currentUser,
      viewingAgent,
      members,
      groupCollab,
      groupWorkdir,
      autoExpandLongMessages,
      onReplyMessage,
      onRecallMessage,
      onToggleReaction,
      onSelectSender,
      onSubmitOptionSelection,
      findReplyMessageForSeq,
    ]
  );

  const viewportRef = useRef<HTMLDivElement>(null);
  const handleLoadOlderClick = async () => {
    if (!onLoadOlderMessages || isLoadingOlderMessages) {
      return;
    }
    const viewport = viewportRef.current;
    const prevHeight = viewport?.scrollHeight ?? 0;
    const prevTop = viewport?.scrollTop ?? 0;
    await onLoadOlderMessages();
    if (viewport && typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        const delta = viewport.scrollHeight - prevHeight;
        if (delta > 0) {
          viewport.scrollTop = prevTop + delta;
        }
      });
    }
  };

  const dragCounterRef = useRef(0);
  const [dragKind, setDragKind] = useState<'files' | 'preview-tab' | null>(null);

  const detectDragKind = (
    event: DragEvent<HTMLDivElement>
  ): 'files' | 'preview-tab' | null => {
    const types = Array.from(event.dataTransfer?.types ?? []);
    if (types.includes('Files') || (event.dataTransfer?.files?.length ?? 0) > 0) {
      return 'files';
    }
    if (
      onDropPreviewTab &&
      (types.includes(PREVIEW_TAB_DRAG_MIME) ||
        getActiveDraggedPreviewTab() !== null)
    ) {
      return 'preview-tab';
    }
    return null;
  };

  const handleDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (viewingAgent) {
      return;
    }
    const nextKind = detectDragKind(event);
    if (!nextKind) {
      return;
    }
    event.preventDefault();
    dragCounterRef.current += 1;
    setDragKind(nextKind);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (viewingAgent) {
      return;
    }
    const nextKind = detectDragKind(event);
    if (!nextKind) {
      return;
    }
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'copy';
    }
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (viewingAgent || dragCounterRef.current === 0) {
      return;
    }
    event.preventDefault();
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    if (dragCounterRef.current === 0) {
      setDragKind(null);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    if (viewingAgent) {
      return;
    }
    const droppedFiles = event.dataTransfer?.files;
    const rawPreviewTab =
      typeof event.dataTransfer?.getData === 'function'
        ? event.dataTransfer.getData(PREVIEW_TAB_DRAG_MIME)
        : '';
    const droppedPreviewTab =
      parsePreviewTabDragPayload(rawPreviewTab) ?? getActiveDraggedPreviewTab();
    if (
      (!droppedFiles || droppedFiles.length === 0) &&
      (!droppedPreviewTab || !onDropPreviewTab)
    ) {
      return;
    }
    event.preventDefault();
    dragCounterRef.current = 0;
    setDragKind(null);
    setActiveDraggedPreviewTab(null);
    if (droppedFiles && droppedFiles.length > 0) {
      onAddFiles(droppedFiles);
      return;
    }
    if (droppedPreviewTab && onDropPreviewTab) {
      onDropPreviewTab(droppedPreviewTab);
    }
  };

  return (
    <MentionDirectoryProvider members={members}>
      <ChatMessageContextProvider value={messageContextValue}>
        <ThreadPrimitive.Root
          onDragEnter={handleDragEnter}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className="ui-page-gradient relative flex h-full min-h-0 flex-1 flex-col bg-surface"
        >
        {!viewingAgent && dragKind ? (
          <div
            role="status"
            data-native-overlay="true"
            aria-label={
              dragKind === 'preview-tab' ? '拖拽引用区域' : '拖拽上传区域'
            }
            className="pointer-events-none absolute inset-3 z-40 flex items-center justify-center rounded-panel border-2 border-dashed border-line-ink/30 bg-surface/88 backdrop-blur-sm"
          >
            <div className="px-4 text-center text-[14.5px] font-medium text-ink">
              {dragKind === 'preview-tab'
                ? '释放以在对话中引用该标签页'
                : `释放以添加图片或文件（最多 ${MAX_MESSAGE_ATTACHMENTS} 个）`}
            </div>
          </div>
        ) : null}
        {topBannerSlot ? (
          <div className="shrink-0 px-6 pt-3 pb-1">
            <div className="mx-auto w-full max-w-[772px]">{topBannerSlot}</div>
          </div>
        ) : null}

        <ThreadPrimitive.Viewport
          ref={viewportRef}
          className={cn(
            'flex min-h-0 flex-1 flex-col overflow-y-auto pt-4 [mask-image:linear-gradient(transparent_0,#000_22px_100%)]',
            density === 'compact' ? 'space-y-0.5' : 'space-y-1'
          )}
        >
          {hasMoreOlderMessages && onLoadOlderMessages ? (
            <div className="mx-auto flex w-full max-w-[820px] justify-center px-6 pt-1 pb-2">
              <button
                type="button"
                disabled={isLoadingOlderMessages}
                onClick={handleLoadOlderClick}
                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-line bg-surface/90 px-3.5 text-ui-xs font-medium text-ink-secondary shadow-xs transition-colors hover:border-line-strong hover:bg-surface-muted hover:text-ink disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isLoadingOlderMessages ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : null}
                <span>
                  {isLoadingOlderMessages ? '正在加载更早消息…' : '加载更早消息'}
                </span>
              </button>
            </div>
          ) : null}
          <ThreadPrimitive.Empty>
            <div className="mx-auto flex max-w-md flex-1 flex-col items-center justify-center px-6 py-16 text-center">
              <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-surface-muted text-ink">
                <Sparkles className="h-5 w-5" />
              </div>
              <h2 className="text-[17px] font-medium tracking-tight text-ink">
                {groupName}
              </h2>
              {groupTopic ? (
                <p className="mt-1.5 text-ui-md leading-relaxed text-ink-muted">
                  {groupTopic}
                </p>
              ) : null}
            </div>
          </ThreadPrimitive.Empty>

          <ThreadPrimitive.Messages components={THREAD_MESSAGE_COMPONENTS} />

          {thinkingAgents.length > 0 ? (
            <div
              role="status"
              aria-live="polite"
              className="mx-auto flex w-full max-w-[820px] items-center gap-2 px-6 py-2 text-ui font-medium text-ink-secondary"
            >
              <div className="flex shrink-0 items-center -space-x-1.5">
                {thinkingAgents.slice(0, 3).map((agent) => (
                  <span
                    key={agent.id}
                    className="inline-flex rounded-full ring-2 ring-surface"
                  >
                    <AgentAvatar
                      sender={agent}
                      size="xs"
                      showStatusDot={false}
                    />
                  </span>
                ))}
              </div>
              <div className="min-w-0 leading-[18px] break-words">
                {thinkingAgents.length === 1 ? (
                  <>
                    <b className="font-semibold text-ink">
                      {thinkingAgents[0].name}
                    </b>{' '}
                    正在思考
                  </>
                ) : thinkingAgents.length === 2 ? (
                  <>
                    <b className="font-semibold text-ink">
                      {thinkingAgents[0].name}
                    </b>{' '}
                    和{' '}
                    <b className="font-semibold text-ink">
                      {thinkingAgents[1].name}
                    </b>{' '}
                    正在思考
                  </>
                ) : (
                  <>
                    <b className="font-semibold text-ink">
                      {thinkingAgents[0].name}
                    </b>{' '}
                    和另外 {thinkingAgents.length - 1} 个 agent 正在思考
                  </>
                )}
                <span
                  className="ml-1 inline-flex items-center gap-0.5 align-middle"
                  aria-hidden="true"
                >
                  <span className="h-1 w-1 animate-pulse rounded-full bg-ink-secondary [animation-delay:-0.24s]" />
                  <span className="h-1 w-1 animate-pulse rounded-full bg-ink-secondary [animation-delay:-0.12s]" />
                  <span className="h-1 w-1 animate-pulse rounded-full bg-ink-secondary" />
                </span>
              </div>
            </div>
          ) : null}

          <div className="h-6 shrink-0" />
        </ThreadPrimitive.Viewport>

        <div className="relative shrink-0 px-6 pt-3.5 pb-5">
          <div className="pointer-events-none absolute right-0 bottom-full left-0 mb-2 flex flex-col items-center gap-1.5">
            <ThreadPrimitive.ScrollToBottom asChild>
              <button
                type="button"
                aria-label="滚动到最新消息"
                className="pointer-events-auto inline-flex h-8 w-8 items-center justify-center rounded-full border border-line bg-surface/95 text-ink shadow-sm backdrop-blur-md transition-all hover:bg-surface-muted disabled:pointer-events-none disabled:opacity-0"
              >
                <ArrowDown className="h-4 w-4" />
              </button>
            </ThreadPrimitive.ScrollToBottom>
          </div>

          {viewingAgent ? (
            <div
              role="status"
              aria-label={`正在以 ${viewingAgent.name} 的视角查看`}
              className="mx-auto flex w-full max-w-[780px] items-center justify-between gap-3 rounded-card border border-dashed border-line-strong bg-surface/90 py-[9px] pr-[9px] pl-4 text-ui-base text-ink-secondary backdrop-blur-sm"
            >
              <span className="min-w-0">
                你看到的是{' '}
                <b className="font-semibold text-ink">
                  {viewingAgent.name}
                </b>{' '}
                看到的内容。
              </span>
              {onSwitchToSelf ? (
                <button
                  type="button"
                  onClick={onSwitchToSelf}
                  className="ui-btn-primary h-9 shrink-0 cursor-pointer rounded-full px-4 text-ui-base font-semibold"
                >
                  到「我」里亲自发言
                </button>
              ) : null}
            </div>
          ) : (
            <>
              {!isRunning && conversationStarters.length > 0 ? (
                <div
                  role="group"
                  aria-label="开场白建议"
                  data-conversation-starters="true"
                  className="mx-auto mb-2.5 flex w-full max-w-[820px] flex-wrap items-center gap-2"
                >
                  <span className="inline-flex items-center gap-1 text-ui-xs font-medium text-ink-faint">
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>你可以这样开始</span>
                  </span>
                  {conversationStarters.map((starter, index) => {
                    const displayLabel =
                      starter.label.trim() || starter.prompt.trim();
                    const promptText =
                      starter.prompt.trim() || starter.label.trim();
                    return (
                      <button
                        key={`${displayLabel}-${index}`}
                        type="button"
                        title={
                          promptText !== displayLabel ? promptText : undefined
                        }
                        onClick={() => onSelectConversationStarter?.(starter)}
                        className="inline-flex max-w-full cursor-pointer items-center rounded-full border border-line bg-surface/90 px-3 py-1.5 text-left text-ui-xs font-medium text-ink-secondary shadow-sm transition-colors hover:border-line-strong hover:bg-surface-muted hover:text-ink"
                      >
                        <span className="truncate">{displayLabel}</span>
                      </button>
                    );
                  })}
                </div>
              ) : null}

              <ChatComposer
                currentUser={currentUser}
                members={members}
                isRunning={isRunning}
                replyTarget={replyTarget}
                onClearReply={onClearReply}
                pendingAttachments={pendingAttachments}
                onAddFiles={onAddFiles}
                onRemoveAttachment={onRemoveAttachment}
                attachmentError={attachmentError}
                onSendAttachmentsOnly={onSendAttachmentsOnly}
                mentionPopoverSlot={mentionPopoverSlot}
                mentionMenuOpen={mentionMenuOpen}
                onInputChange={onComposerInputChange}
                onInputKeyDown={onComposerKeyDown}
                onToggleMentionMenu={onToggleMentionMenu}
                caretRequest={composerCaretRequest}
                voiceEnabled={voiceEnabled}
                isRecordingVoice={isRecordingVoice}
                onToggleVoice={onToggleVoice}
                onResetContext={onResetContext}
                isResettingContext={isResettingContext}
              />
            </>
          )}
        </div>
      </ThreadPrimitive.Root>
      </ChatMessageContextProvider>
    </MentionDirectoryProvider>
  );
}
