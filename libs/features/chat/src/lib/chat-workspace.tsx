import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  AssistantRuntimeProvider,
  useAui,
  useExternalStoreRuntime,
  type AppendMessage,
} from '@assistant-ui/react';
import { ChatThread } from '@chatbot/chat-ui';
import {
  isAgentSender,
  type AgentSender,
  type ChatMessage,
  type Sender,
} from '@chatbot/shared-domain';
import { useChatStore } from './chat-store';
import { MentionPopover } from './mention-popover';
import { convertChatMessageToThreadMessageLike } from './message-adapter';

interface ChatWorkspaceInnerProps {
  readonly groupId: string;
  readonly groupName: string;
  readonly groupTopic: string;
  readonly viewingAgent?: AgentSender | null;
  readonly onSwitchToSelf?: () => void;
  readonly topBannerSlot?: ReactNode;
  readonly pendingMentionRequest?: { readonly name: string; readonly nonce: number } | null;
  readonly onConsumeMentionRequest?: () => void;
  readonly onSelectSender?: (sender: Sender) => void;
}

function ChatWorkspaceInner({
  groupId,
  groupName,
  groupTopic,
  viewingAgent = null,
  onSwitchToSelf,
  topBannerSlot,
  pendingMentionRequest,
  onConsumeMentionRequest,
  onSelectSender,
}: ChatWorkspaceInnerProps) {
  const aui = useAui();
  const currentUser = useChatStore((s) => s.currentUser);
  const groups = useChatStore((s) => s.groups);
  const messagesByGroup = useChatStore((s) => s.messagesByGroup);
  const replyTargetByGroup = useChatStore((s) => s.replyTargetByGroup);
  const pendingAttachmentsByGroup = useChatStore(
    (s) => s.pendingAttachmentsByGroup
  );
  const attachmentErrorByGroup = useChatStore((s) => s.attachmentErrorByGroup);
  const settings = useChatStore((s) => s.settings);
  const setReplyTarget = useChatStore((s) => s.setReplyTarget);
  const sendMessage = useChatStore((s) => s.sendMessage);
  const recallMessage = useChatStore((s) => s.recallMessage);
  const addPendingAttachments = useChatStore((s) => s.addPendingAttachments);
  const removePendingAttachment = useChatStore(
    (s) => s.removePendingAttachment
  );

  const [mentionState, setMentionState] = useState<{
    open: boolean;
    query: string;
  }>({ open: false, query: '' });
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);

  const activeGroup = useMemo(
    () => groups.find((g) => g.id === groupId) ?? null,
    [groups, groupId]
  );

  const groupAgents = useMemo(
    () => (activeGroup?.members ?? []).filter(isAgentSender),
    [activeGroup]
  );

  const thinkingAgents = useMemo(
    () => groupAgents.filter((agent) => agent.wakeState === 'thinking'),
    [groupAgents]
  );

  const messages = useMemo(
    () => messagesByGroup[groupId] ?? [],
    [messagesByGroup, groupId]
  );

  const isRunning = useMemo(
    () =>
      thinkingAgents.length > 0 ||
      messages.some((message) => message.status === 'streaming'),
    [thinkingAgents, messages]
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

  const handleSendAttachmentsOnly = useCallback(() => {
    void sendMessage(groupId, '');
  }, [groupId, sendMessage]);

  return (
    <ChatThread
      groupName={groupName}
      groupTopic={groupTopic}
      groupCollab={activeGroup?.collab}
      autoExpandLongMessages={settings.expandLongMessages ?? true}
      currentUser={currentUser}
      viewingAgent={viewingAgent}
      onSwitchToSelf={onSwitchToSelf}
      members={activeGroup?.members ?? []}
      thinkingAgents={thinkingAgents}
      isRunning={isRunning}
      replyTarget={replyTargetByGroup[groupId] ?? null}
      onClearReply={() => setReplyTarget(groupId, null)}
      onReplyMessage={handleReplyMessage}
      onRecallMessage={handleRecallMessage}
      onSelectSender={onSelectSender}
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
  readonly viewingAgent?: AgentSender | null;
  readonly onSwitchToSelf?: () => void;
  readonly topBannerSlot?: ReactNode;
  readonly pendingMentionRequest?: { readonly name: string; readonly nonce: number } | null;
  readonly onConsumeMentionRequest?: () => void;
  readonly onSelectSender?: (sender: Sender) => void;
}

export function ChatWorkspace({
  viewingAgent = null,
  onSwitchToSelf,
  topBannerSlot,
  pendingMentionRequest,
  onConsumeMentionRequest,
  onSelectSender,
}: ChatWorkspaceProps) {
  const currentUser = useChatStore((s) => s.currentUser);
  const activeGroupId = useChatStore((s) => s.activeGroupId);
  const groups = useChatStore((s) => s.groups);
  const messagesByGroup = useChatStore((s) => s.messagesByGroup);
  const unreadBoundaryByGroup = useChatStore((s) => s.unreadBoundaryByGroup);
  const sendMessage = useChatStore((s) => s.sendMessage);
  const cancelResponse = useChatStore((s) => s.cancelResponse);

  const activeGroup = useMemo(
    () => groups.find((group) => group.id === activeGroupId) ?? null,
    [groups, activeGroupId]
  );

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
      <div className="flex flex-1 items-center justify-center bg-[#fbfbfd] text-[14px] text-[#00000066]">
        请选择或创建一个多 Agent 群聊
      </div>
    );
  }

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ChatWorkspaceInner
        groupId={activeGroup.id}
        groupName={activeGroup.name}
        groupTopic={activeGroup.topic}
        viewingAgent={viewingAgent}
        onSwitchToSelf={onSwitchToSelf}
        topBannerSlot={topBannerSlot}
        pendingMentionRequest={pendingMentionRequest}
        onConsumeMentionRequest={onConsumeMentionRequest}
        onSelectSender={onSelectSender}
      />
    </AssistantRuntimeProvider>
  );
}
