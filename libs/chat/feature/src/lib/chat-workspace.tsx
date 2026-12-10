import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  AssistantRuntimeProvider,
  useAui,
  useExternalStoreRuntime,
  type AppendMessage,
} from '@assistant-ui/react';
import { useMessageStore } from '@chatbot/chat-data-access';
import {
  ChatThread,
  type OptionSelectionSubmitPayload,
  type PreviewTabDragPayload,
} from '@chatbot/chat-ui';
import {
  isAgentSender,
  type AgentSender,
  type ChatGroup,
  type ChatMessage,
  type HumanSender,
  type PendingQuoteRequest,
  type Sender,
  type UserSettings,
} from '@chatbot/shared-util-domain';
import { MentionPopover } from './mention-popover';
import { convertChatMessageToThreadMessageLike } from './message-adapter';

export function formatQuotedComposerText(
  currentText: string,
  request: PendingQuoteRequest
): string {
  const trimmedText = request.text.trim();
  if (!trimmedText) {
    return currentText;
  }
  const quotedLines = trimmedText
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join('\n');
  const trimmedUrl = request.url?.trim();
  const sourceLine = trimmedUrl ? `> 来源：${trimmedUrl}\n` : '';
  const quoteBlock = `${sourceLine}${quotedLines}\n\n`;
  return currentText.trim().length > 0
    ? `${currentText.trimEnd()}\n\n${quoteBlock}`
    : quoteBlock;
}

export function formatPreviewTabReferenceText(
  currentText: string,
  tab: PreviewTabDragPayload
): string {
  const title = tab.title.trim();
  const url = tab.url?.trim() ?? '';
  let refToken = '';
  if (tab.kind === 'webview' && url) {
    const label = title || url;
    refToken = `[${label}](${url})`;
  } else if (title) {
    refToken = `\`${title}\``;
  } else if (url) {
    refToken = url;
  }
  if (!refToken) {
    return currentText;
  }
  if (currentText.length === 0) {
    return `${refToken} `;
  }
  const needsSpace = !/\s$/.test(currentText);
  return `${currentText}${needsSpace ? ' ' : ''}${refToken} `;
}

interface ChatWorkspaceInnerProps {
  readonly activeGroup: ChatGroup;
  readonly currentUser: HumanSender | null;
  readonly settings: UserSettings;
  readonly viewingAgent?: AgentSender | null;
  readonly onSwitchToSelf?: () => void;
  readonly topBannerSlot?: ReactNode;
  readonly pendingMentionRequest?: { readonly name: string; readonly nonce: number } | null;
  readonly onConsumeMentionRequest?: () => void;
  readonly pendingQuoteRequest?: PendingQuoteRequest | null;
  readonly onConsumeQuoteRequest?: () => void;
  readonly onSelectSender?: (sender: Sender) => void;
}

function ChatWorkspaceInner({
  activeGroup,
  currentUser,
  settings,
  viewingAgent = null,
  onSwitchToSelf,
  topBannerSlot,
  pendingMentionRequest,
  onConsumeMentionRequest,
  pendingQuoteRequest,
  onConsumeQuoteRequest,
  onSelectSender,
}: ChatWorkspaceInnerProps) {
  const aui = useAui();
  const groupId = activeGroup.id;
  const messagesByGroup = useMessageStore((s) => s.messagesByGroup);
  const replyTargetByGroup = useMessageStore((s) => s.replyTargetByGroup);
  const pendingAttachmentsByGroup = useMessageStore(
    (s) => s.pendingAttachmentsByGroup
  );
  const attachmentErrorByGroup = useMessageStore((s) => s.attachmentErrorByGroup);
  const setReplyTarget = useMessageStore((s) => s.setReplyTarget);
  const sendMessage = useMessageStore((s) => s.sendMessage);
  const recallMessage = useMessageStore((s) => s.recallMessage);
  const toggleReaction = useMessageStore((s) => s.toggleReaction);
  const addPendingAttachments = useMessageStore((s) => s.addPendingAttachments);
  const removePendingAttachment = useMessageStore(
    (s) => s.removePendingAttachment
  );

  const [mentionState, setMentionState] = useState<{
    open: boolean;
    query: string;
  }>({ open: false, query: '' });
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);

  const groupAgents = useMemo(
    () => activeGroup.members.filter(isAgentSender),
    [activeGroup]
  );

  const messages = useMemo(
    () => messagesByGroup[groupId] ?? [],
    [messagesByGroup, groupId]
  );

  const streamingAgentIds = useMemo(() => {
    const ids = new Set<string>();
    for (const message of messages) {
      if (message.status === 'streaming' && message.sender.kind === 'agent') {
        ids.add(message.sender.id);
      }
    }
    return ids;
  }, [messages]);

  const thinkingAgents = useMemo(
    () =>
      groupAgents.filter(
        (agent) =>
          agent.wakeState === 'thinking' && !streamingAgentIds.has(agent.id)
      ),
    [groupAgents, streamingAgentIds]
  );

  const isRunning = useMemo(
    () =>
      groupAgents.some((agent) => agent.wakeState === 'thinking') ||
      messages.some((message) => message.status === 'streaming'),
    [groupAgents, messages]
  );

  useEffect(() => {
    if (!pendingMentionRequest) {
      return;
    }
    const current = aui.composer().getState().text;
    const prefix = current && !current.endsWith(' ') ? `${current} ` : current;
    aui.composer().setText(`${prefix}@${pendingMentionRequest.name} `);
    onConsumeMentionRequest?.();
  }, [aui, onConsumeMentionRequest, pendingMentionRequest]);

  useEffect(() => {
    if (!pendingQuoteRequest) {
      return;
    }
    const current = aui.composer().getState().text;
    const next = formatQuotedComposerText(current, pendingQuoteRequest);
    if (next !== current) {
      aui.composer().setText(next);
    }
    onConsumeQuoteRequest?.();
  }, [aui, onConsumeQuoteRequest, pendingQuoteRequest]);

  const handleComposerInputChange = useCallback((value: string) => {
    const match = /(?:^|\s)@([^\s@]*)$/.exec(value);
    if (match) {
      setMentionState({ open: true, query: match[1] ?? '' });
    } else {
      setMentionState((prev) =>
        prev.open ? { open: false, query: '' } : prev
      );
    }
  }, []);

  const handleToggleMentionMenu = useCallback(() => {
    setMentionState((prev) => ({ open: !prev.open, query: '' }));
  }, []);

  const handleToggleVoice = useCallback(() => {
    setIsRecordingVoice((prev) => {
      const next = !prev;
      if (prev) {
        const current = aui.composer().getState().text;
        const dictationSample = '请各位 Agent 汇总今天的模块边界检查结果。';
        aui
          .composer()
          .setText(current ? `${current} ${dictationSample}` : dictationSample);
      }
      return next;
    });
  }, [aui]);

  const handleReplyMessage = useCallback(
    (message: ChatMessage) => {
      setReplyTarget(groupId, message);
    },
    [groupId, setReplyTarget]
  );

  const handleRecallMessage = useCallback(
    (message: ChatMessage) => {
      void recallMessage(groupId, message.seq);
    },
    [groupId, recallMessage]
  );

  const handleToggleReaction = useCallback(
    (messageId: string, emoji: string) => {
      if (!currentUser) {
        return;
      }
      void toggleReaction(groupId, messageId, emoji, currentUser.id);
    },
    [currentUser, groupId, toggleReaction]
  );

  const handleSendAttachmentsOnly = useCallback(() => {
    void sendMessage(groupId, '');
  }, [groupId, sendMessage]);

  const handleSubmitOptionSelection = useCallback(
    async (payload: OptionSelectionSubmitPayload) => {
      await sendMessage(groupId, payload.formattedText, {
        replyToSeq: payload.message.seq,
        includePendingAttachments: false,
      });
    },
    [groupId, sendMessage]
  );

  const findReplyMessageForSeq = useCallback(
    (seq: number) =>
      messages.find(
        (msg) =>
          msg.seq > seq &&
          msg.replyToSeq === seq &&
          msg.status !== 'recalled' &&
          msg.sender.kind === 'human'
      ),
    [messages]
  );

  const handleDropPreviewTab = useCallback(
    (tab: PreviewTabDragPayload) => {
      const current = aui.composer().getState().text;
      const next = formatPreviewTabReferenceText(current, tab);
      if (next !== current) {
        aui.composer().setText(next);
      }
    },
    [aui]
  );

  return (
    <ChatThread
      groupName={activeGroup.name}
      groupTopic={activeGroup.topic}
      groupCollab={activeGroup.collab}
      autoExpandLongMessages={settings.expandLongMessages ?? true}
      currentUser={currentUser}
      viewingAgent={viewingAgent}
      onSwitchToSelf={onSwitchToSelf}
      members={activeGroup.members}
      thinkingAgents={thinkingAgents}
      isRunning={isRunning}
      replyTarget={replyTargetByGroup[groupId] ?? null}
      onClearReply={() => setReplyTarget(groupId, null)}
      onReplyMessage={handleReplyMessage}
      onRecallMessage={handleRecallMessage}
      onToggleReaction={handleToggleReaction}
      onSelectSender={onSelectSender}
      onSubmitOptionSelection={handleSubmitOptionSelection}
      findReplyMessageForSeq={findReplyMessageForSeq}
      pendingAttachments={pendingAttachmentsByGroup[groupId] ?? []}
      onAddFiles={(files) => {
        addPendingAttachments(groupId, files);
      }}
      onRemoveAttachment={(id) => removePendingAttachment(groupId, id)}
      attachmentError={attachmentErrorByGroup[groupId] ?? null}
      onSendAttachmentsOnly={handleSendAttachmentsOnly}
      topBannerSlot={topBannerSlot}
      onComposerInputChange={handleComposerInputChange}
      onToggleMentionMenu={handleToggleMentionMenu}
      voiceEnabled={settings.voiceDictationEnabled}
      isRecordingVoice={isRecordingVoice}
      onToggleVoice={handleToggleVoice}
      density={settings.density}
      onDropPreviewTab={handleDropPreviewTab}
      mentionPopoverSlot={
        <MentionPopover
          open={mentionState.open}
          query={mentionState.query}
          agents={groupAgents}
          onClose={() => setMentionState({ open: false, query: '' })}
        />
      }
    />
  );
}

export interface ChatWorkspaceProps {
  readonly activeGroup: ChatGroup | null;
  readonly currentUser: HumanSender | null;
  readonly settings: UserSettings;
  readonly viewingAgent?: AgentSender | null;
  readonly onSwitchToSelf?: () => void;
  readonly topBannerSlot?: ReactNode;
  readonly pendingMentionRequest?: { readonly name: string; readonly nonce: number } | null;
  readonly onConsumeMentionRequest?: () => void;
  readonly pendingQuoteRequest?: PendingQuoteRequest | null;
  readonly onConsumeQuoteRequest?: () => void;
  readonly onSelectSender?: (sender: Sender) => void;
}

export function ChatWorkspace({
  activeGroup,
  currentUser,
  settings,
  viewingAgent = null,
  onSwitchToSelf,
  topBannerSlot,
  pendingMentionRequest,
  onConsumeMentionRequest,
  pendingQuoteRequest,
  onConsumeQuoteRequest,
  onSelectSender,
}: ChatWorkspaceProps) {
  const activeGroupId = activeGroup?.id ?? null;
  const messagesByGroup = useMessageStore((s) => s.messagesByGroup);
  const unreadBoundaryByGroup = useMessageStore((s) => s.unreadBoundaryByGroup);
  const sendMessage = useMessageStore((s) => s.sendMessage);
  const cancelResponse = useMessageStore((s) => s.cancelResponse);

  const messages = useMemo(
    () => (activeGroupId ? (messagesByGroup[activeGroupId] ?? []) : []),
    [activeGroupId, messagesByGroup]
  );

  const unreadBoundary = activeGroupId
    ? unreadBoundaryByGroup[activeGroupId]
    : undefined;

  const isRunning = useMemo(() => {
    const anyThinking = (activeGroup?.members ?? []).some(
      (member) => member.kind === 'agent' && member.wakeState === 'thinking'
    );
    return (
      anyThinking || messages.some((message) => message.status === 'streaming')
    );
  }, [activeGroup, messages]);

  const convertMessage = useCallback(
    (message: ChatMessage) =>
      convertChatMessageToThreadMessageLike(message, messages, {
        currentUser,
        viewingAgent,
        unreadBoundarySeq: unreadBoundary?.readSeq,
        unreadCount: unreadBoundary?.count,
      }),
    [messages, currentUser, viewingAgent, unreadBoundary]
  );

  const onNew = useCallback(
    async (appendMessage: AppendMessage) => {
      if (!activeGroupId) {
        return;
      }
      const text = appendMessage.content
        .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
        .map((part) => part.text)
        .join('\n');
      await sendMessage(activeGroupId, text);
    },
    [activeGroupId, sendMessage]
  );

  const onCancel = useCallback(async () => {
    if (!activeGroupId) {
      return;
    }
    await cancelResponse(activeGroupId);
  }, [activeGroupId, cancelResponse]);

  const runtime = useExternalStoreRuntime<ChatMessage>({
    isRunning,
    messages,
    convertMessage,
    onNew,
    onCancel,
  });

  if (!activeGroup) {
    return (
      <div className="flex flex-1 items-center justify-center bg-surface-tint text-ui-base text-ink-faint">
        请选择或创建一个多 Agent 群聊
      </div>
    );
  }

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ChatWorkspaceInner
        activeGroup={activeGroup}
        currentUser={currentUser}
        settings={settings}
        viewingAgent={viewingAgent}
        onSwitchToSelf={onSwitchToSelf}
        topBannerSlot={topBannerSlot}
        pendingMentionRequest={pendingMentionRequest}
        onConsumeMentionRequest={onConsumeMentionRequest}
        pendingQuoteRequest={pendingQuoteRequest}
        onConsumeQuoteRequest={onConsumeQuoteRequest}
        onSelectSender={onSelectSender}
      />
    </AssistantRuntimeProvider>
  );
}
