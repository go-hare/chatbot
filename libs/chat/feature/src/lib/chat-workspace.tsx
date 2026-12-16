import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import {
  AssistantRuntimeProvider,
  useAui,
  useExternalStoreRuntime,
  type AppendMessage,
} from '@assistant-ui/react';
import { useMessageStore } from '@chatbot/chat-data-access';
import {
  ChatThread,
  type ComposerCaretRequest,
  type OptionSelectionSubmitPayload,
  type PreviewTabDragPayload,
} from '@chatbot/chat-ui';
import {
  isAgentSender,
  type AgentSender,
  type ChatGroup,
  type ChatMessage,
  type ConversationStarter,
  type HumanSender,
  type MessageAttachment,
  type PendingQuoteRequest,
  type Sender,
  type UserSettings,
} from '@chatbot/shared-util-domain';
import {
  MentionPopover,
  buildMentionCandidates,
  filterMentionCandidates,
  findActiveMentionToken,
  insertMentionAtSpan,
  type MentionCandidate,
  type MentionTokenSpan,
} from './mention-popover';
import {
  convertChatMessageToThreadMessageLike,
  findFirstUnreadSeq,
} from './message-adapter';

const EMPTY_MESSAGES: readonly ChatMessage[] = [];
const EMPTY_ATTACHMENTS: readonly MessageAttachment[] = [];
const MAX_CONVERSATION_STARTERS = 3;

export function resolveActiveConversationStarters(params: {
  readonly groupAgents: readonly AgentSender[];
  readonly messages: readonly ChatMessage[];
  readonly viewingAgent: AgentSender | null;
}): readonly ConversationStarter[] {
  const { groupAgents, messages, viewingAgent } = params;
  if (viewingAgent !== null || groupAgents.length !== 1) {
    return [];
  }
  const hasHumanMessage = messages.some(
    (message) =>
      message.status !== 'recalled' && message.sender.kind === 'human'
  );
  if (hasHumanMessage) {
    return [];
  }
  const rawStarters = groupAgents[0]?.conversationStarters;
  if (!rawStarters || rawStarters.length === 0) {
    return [];
  }
  const normalized: ConversationStarter[] = [];
  const seenPrompts = new Set<string>();
  for (const starter of rawStarters) {
    const trimmedLabel = starter.label.trim();
    const trimmedPrompt = starter.prompt.trim();
    if (!trimmedLabel && !trimmedPrompt) {
      continue;
    }
    const label = trimmedLabel || trimmedPrompt;
    const prompt = trimmedPrompt || trimmedLabel;
    const dedupeKey = prompt.toLowerCase();
    if (seenPrompts.has(dedupeKey)) {
      continue;
    }
    seenPrompts.add(dedupeKey);
    normalized.push({ label, prompt });
    if (normalized.length >= MAX_CONVERSATION_STARTERS) {
      break;
    }
  }
  return normalized;
}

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
  readonly groupWorkdir?: string;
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
  groupWorkdir,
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
  const messages = useMessageStore(
    (s) => s.messagesByGroup[groupId] ?? EMPTY_MESSAGES
  );
  const hasMoreOlderMessages = useMessageStore(
    (s) => s.hasMoreByGroup[groupId] ?? false
  );
  const isLoadingOlderMessages = useMessageStore(
    (s) => s.loadingOlderByGroup[groupId] ?? false
  );
  const loadOlderMessages = useMessageStore((s) => s.loadOlderMessages);
  const replyTarget = useMessageStore(
    (s) => s.replyTargetByGroup[groupId] ?? null
  );
  const pendingAttachments = useMessageStore(
    (s) => s.pendingAttachmentsByGroup[groupId] ?? EMPTY_ATTACHMENTS
  );
  const attachmentError = useMessageStore(
    (s) => s.attachmentErrorByGroup[groupId] ?? null
  );
  const setReplyTarget = useMessageStore((s) => s.setReplyTarget);
  const setComposerDraft = useMessageStore((s) => s.setComposerDraft);
  const sendMessage = useMessageStore((s) => s.sendMessage);
  const resetGroupContext = useMessageStore((s) => s.resetGroupContext);
  const recallMessage = useMessageStore((s) => s.recallMessage);
  const toggleReaction = useMessageStore((s) => s.toggleReaction);
  const addPendingAttachments = useMessageStore((s) => s.addPendingAttachments);
  const removePendingAttachment = useMessageStore(
    (s) => s.removePendingAttachment
  );

  const [mentionState, setMentionState] = useState<{
    open: boolean;
    query: string;
    activeIndex: number;
    tokenSpan: MentionTokenSpan | null;
  }>({ open: false, query: '', activeIndex: 0, tokenSpan: null });
  const [composerCaretRequest, setComposerCaretRequest] =
    useState<ComposerCaretRequest | null>(null);
  const [isResettingContext, setIsResettingContext] = useState(false);
  const lastDraftGroupIdRef = useRef<string | null>(null);
  const auiRef = useRef(aui);
  auiRef.current = aui;

  const groupAgents = useMemo(
    () => activeGroup.members.filter(isAgentSender),
    [activeGroup]
  );

  const mentionCandidates = useMemo<readonly MentionCandidate[]>(() => {
    const otherHumans = activeGroup.members.filter(
      (member) =>
        member.kind === 'human' &&
        (currentUser ? member.id !== currentUser.id : !member.isSelf)
    );
    return buildMentionCandidates([...groupAgents, ...otherHumans]);
  }, [activeGroup.members, currentUser, groupAgents]);

  const filteredMentionCandidates = useMemo(
    () =>
      mentionState.open
        ? filterMentionCandidates(mentionCandidates, mentionState.query)
        : [],
    [mentionCandidates, mentionState.open, mentionState.query]
  );

  const conversationStarters = useMemo(
    () =>
      resolveActiveConversationStarters({
        groupAgents,
        messages,
        viewingAgent,
      }),
    [groupAgents, messages, viewingAgent]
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

  useLayoutEffect(() => {
    const prevGroupId = lastDraftGroupIdRef.current;
    if (prevGroupId && prevGroupId !== groupId) {
      setComposerDraft(prevGroupId, aui.composer().getState().text);
    }
    const nextDraft =
      useMessageStore.getState().composerDraftByGroup[groupId] ?? '';
    if (aui.composer().getState().text !== nextDraft) {
      aui.composer().setText(nextDraft);
    }
    lastDraftGroupIdRef.current = groupId;
    setMentionState({ open: false, query: '', activeIndex: 0, tokenSpan: null });
    setComposerCaretRequest(null);
  }, [aui, groupId, setComposerDraft]);

  useLayoutEffect(() => {
    return () => {
      const currentGroupId = lastDraftGroupIdRef.current;
      if (currentGroupId) {
        useMessageStore
          .getState()
          .setComposerDraft(
            currentGroupId,
            auiRef.current.composer().getState().text
          );
      }
    };
  }, []);

  useEffect(() => {
    if (!pendingMentionRequest) {
      return;
    }
    const current = aui.composer().getState().text;
    const prefix = current && !current.endsWith(' ') ? `${current} ` : current;
    const next = `${prefix}@${pendingMentionRequest.name} `;
    aui.composer().setText(next);
    setComposerDraft(groupId, next);
    onConsumeMentionRequest?.();
  }, [aui, groupId, onConsumeMentionRequest, pendingMentionRequest, setComposerDraft]);

  useEffect(() => {
    if (!pendingQuoteRequest) {
      return;
    }
    const current = aui.composer().getState().text;
    const next = formatQuotedComposerText(current, pendingQuoteRequest);
    if (next !== current) {
      aui.composer().setText(next);
      setComposerDraft(groupId, next);
    }
    onConsumeQuoteRequest?.();
  }, [aui, groupId, onConsumeQuoteRequest, pendingQuoteRequest, setComposerDraft]);

  const closeMentionMenu = useCallback(() => {
    setMentionState({ open: false, query: '', activeIndex: 0, tokenSpan: null });
  }, []);

  const handleSelectMentionCandidate = useCallback(
    (candidate: MentionCandidate) => {
      const currentText = aui.composer().getState().text;
      const { text: nextText, caretPos } = insertMentionAtSpan(
        currentText,
        candidate.name,
        mentionState.tokenSpan
      );
      aui.composer().setText(nextText);
      setComposerDraft(groupId, nextText);
      setComposerCaretRequest((prev) => ({
        position: caretPos,
        text: nextText,
        nonce: (prev?.nonce ?? 0) + 1,
      }));
      setMentionState({ open: false, query: '', activeIndex: 0, tokenSpan: null });
    },
    [aui, groupId, mentionState.tokenSpan, setComposerDraft]
  );

  const handleComposerInputChange = useCallback(
    (value: string, caretPos?: number) => {
      setComposerDraft(groupId, value);
      const tokenSpan = findActiveMentionToken(value, caretPos ?? value.length);
      if (tokenSpan) {
        setMentionState((prev) => ({
          open: true,
          query: tokenSpan.query,
          activeIndex:
            prev.open &&
            prev.query === tokenSpan.query &&
            prev.tokenSpan?.start === tokenSpan.start
              ? prev.activeIndex
              : 0,
          tokenSpan,
        }));
      } else {
        setMentionState((prev) =>
          prev.open
            ? { open: false, query: '', activeIndex: 0, tokenSpan: null }
            : prev
        );
      }
    },
    [groupId, setComposerDraft]
  );

  const handleComposerKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
      if (!mentionState.open) {
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeMentionMenu();
        return;
      }
      if (filteredMentionCandidates.length === 0) {
        return;
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setMentionState((prev) => ({
          ...prev,
          activeIndex: (prev.activeIndex + 1) % filteredMentionCandidates.length,
        }));
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setMentionState((prev) => ({
          ...prev,
          activeIndex:
            (prev.activeIndex - 1 + filteredMentionCandidates.length) %
            filteredMentionCandidates.length,
        }));
        return;
      }
      if (
        (event.key === 'Enter' &&
          !event.shiftKey &&
          !event.nativeEvent.isComposing) ||
        event.key === 'Tab'
      ) {
        const clampedIndex = Math.min(
          Math.max(mentionState.activeIndex, 0),
          filteredMentionCandidates.length - 1
        );
        const targetCandidate = filteredMentionCandidates[clampedIndex];
        if (targetCandidate) {
          event.preventDefault();
          handleSelectMentionCandidate(targetCandidate);
        }
      }
    },
    [
      closeMentionMenu,
      filteredMentionCandidates,
      handleSelectMentionCandidate,
      mentionState.activeIndex,
      mentionState.open,
    ]
  );

  const handleToggleMentionMenu = useCallback(() => {
    setMentionState((prev) => ({
      open: !prev.open,
      query: '',
      activeIndex: 0,
      tokenSpan: null,
    }));
  }, []);

  const handleSelectConversationStarter = useCallback(
    (starter: ConversationStarter) => {
      const text = starter.prompt.trim() || starter.label.trim();
      if (!text || isRunning) {
        return;
      }
      void sendMessage(groupId, text, { includePendingAttachments: false });
    },
    [groupId, isRunning, sendMessage]
  );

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

  const replyLookup = useMemo(() => {
    const map = new Map<number, ChatMessage>();
    const signatureParts: string[] = [];
    for (const msg of messages) {
      if (
        msg.replyToSeq !== undefined &&
        msg.seq > msg.replyToSeq &&
        msg.status !== 'recalled' &&
        msg.sender.kind === 'human' &&
        !map.has(msg.replyToSeq)
      ) {
        map.set(msg.replyToSeq, msg);
        signatureParts.push(`${msg.replyToSeq}:${msg.id}`);
      }
    }
    return { map, signature: signatureParts.join(',') };
  }, [messages]);

  const firstReplyByTargetSeqRef = useRef(replyLookup.map);
  firstReplyByTargetSeqRef.current = replyLookup.map;

  const findReplyMessageForSeq = useCallback(
    (seq: number) => firstReplyByTargetSeqRef.current.get(seq),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keep context callback stable across agent streaming deltas unless human replies change
    [replyLookup.signature]
  );

  const handleResetContext = useCallback(async () => {
    if (isResettingContext) {
      return;
    }
    setIsResettingContext(true);
    try {
      await resetGroupContext(groupId);
    } catch (error) {
      console.error('[chat-workspace] resetGroupContext failed:', error);
    } finally {
      setIsResettingContext(false);
    }
  }, [groupId, isResettingContext, resetGroupContext]);

  const handleDropPreviewTab = useCallback(
    (tab: PreviewTabDragPayload) => {
      const current = aui.composer().getState().text;
      const next = formatPreviewTabReferenceText(current, tab);
      if (next !== current) {
        aui.composer().setText(next);
        setComposerDraft(groupId, next);
      }
    },
    [aui, groupId, setComposerDraft]
  );

  return (
    <ChatThread
      groupName={activeGroup.name}
      groupTopic={activeGroup.topic}
      groupCollab={activeGroup.collab}
      groupWorkdir={groupWorkdir}
      autoExpandLongMessages={settings.expandLongMessages ?? true}
      currentUser={currentUser}
      viewingAgent={viewingAgent}
      onSwitchToSelf={onSwitchToSelf}
      members={activeGroup.members}
      thinkingAgents={thinkingAgents}
      isRunning={isRunning}
      replyTarget={replyTarget}
      hasMoreOlderMessages={hasMoreOlderMessages}
      isLoadingOlderMessages={isLoadingOlderMessages}
      onLoadOlderMessages={() => loadOlderMessages(groupId)}
      onClearReply={() => setReplyTarget(groupId, null)}
      onReplyMessage={handleReplyMessage}
      onRecallMessage={handleRecallMessage}
      onToggleReaction={handleToggleReaction}
      onSelectSender={onSelectSender}
      onSubmitOptionSelection={handleSubmitOptionSelection}
      findReplyMessageForSeq={findReplyMessageForSeq}
      pendingAttachments={pendingAttachments}
      onAddFiles={(files) => {
        addPendingAttachments(groupId, files);
      }}
      onRemoveAttachment={(id) => removePendingAttachment(groupId, id)}
      attachmentError={attachmentError}
      onSendAttachmentsOnly={handleSendAttachmentsOnly}
      topBannerSlot={topBannerSlot}
      mentionMenuOpen={mentionState.open}
      onComposerInputChange={handleComposerInputChange}
      onComposerKeyDown={handleComposerKeyDown}
      onToggleMentionMenu={handleToggleMentionMenu}
      composerCaretRequest={composerCaretRequest}
      conversationStarters={conversationStarters}
      onSelectConversationStarter={handleSelectConversationStarter}
      voiceEnabled={false}
      onResetContext={
        groupAgents.length > 0 && !viewingAgent ? handleResetContext : undefined
      }
      isResettingContext={isResettingContext}
      density={settings.density}
      onDropPreviewTab={handleDropPreviewTab}
      mentionPopoverSlot={
        <MentionPopover
          open={mentionState.open}
          query={mentionState.query}
          candidates={mentionCandidates}
          activeIndex={mentionState.activeIndex}
          onActiveIndexChange={(nextIndex) =>
            setMentionState((prev) => ({ ...prev, activeIndex: nextIndex }))
          }
          onSelectCandidate={handleSelectMentionCandidate}
          onClose={closeMentionMenu}
        />
      }
    />
  );
}

export interface ChatWorkspaceProps {
  readonly activeGroup: ChatGroup | null;
  readonly groupWorkdir?: string;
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
  groupWorkdir,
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
  const messages = useMessageStore((s) =>
    activeGroupId
      ? (s.messagesByGroup[activeGroupId] ?? EMPTY_MESSAGES)
      : EMPTY_MESSAGES
  );
  const unreadBoundary = useMessageStore((s) =>
    activeGroupId ? s.unreadBoundaryByGroup[activeGroupId] : undefined
  );
  const sendMessage = useMessageStore((s) => s.sendMessage);
  const cancelResponse = useMessageStore((s) => s.cancelResponse);
  const setComposerDraft = useMessageStore((s) => s.setComposerDraft);

  const messagesBySeq = useMemo(() => {
    const map = new Map<number, ChatMessage>();
    for (const msg of messages) {
      if (!map.has(msg.seq)) {
        map.set(msg.seq, msg);
      }
    }
    return map;
  }, [messages]);

  const firstUnreadSeq = useMemo(
    () =>
      findFirstUnreadSeq(
        messages,
        unreadBoundary?.readSeq,
        unreadBoundary?.count
      ),
    [messages, unreadBoundary]
  );

  const firstMessageSeq = messages[0]?.seq;
  const recalledCount = useMemo(() => {
    let count = 0;
    for (const msg of messages) {
      if (msg.status === 'recalled') {
        count += 1;
      }
    }
    return count;
  }, [messages]);

  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const messagesBySeqRef = useRef(messagesBySeq);
  messagesBySeqRef.current = messagesBySeq;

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
      convertChatMessageToThreadMessageLike(message, messagesRef.current, {
        currentUser,
        viewingAgent,
        unreadBoundarySeq: unreadBoundary?.readSeq,
        unreadCount: unreadBoundary?.count,
        firstUnreadSeq,
        messagesBySeq: messagesBySeqRef.current,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read latest messages via ref so streaming deltas do not invalidate conversion cache for older messages
    [
      currentUser,
      viewingAgent,
      unreadBoundary,
      firstUnreadSeq,
      firstMessageSeq,
      recalledCount,
    ]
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
      setComposerDraft(activeGroupId, '');
      await sendMessage(activeGroupId, text);
    },
    [activeGroupId, sendMessage, setComposerDraft]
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
        groupWorkdir={groupWorkdir}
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
