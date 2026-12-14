import { cleanup, render, screen } from '@testing-library/react';
import {
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from '@assistant-ui/react';
import type {
  AgentSender,
  ChatMessage,
  HumanSender,
} from '@chatbot/shared-util-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatThread } from '../chat-thread';
import { buildMessageCustomMetadata } from '../message-metadata';

if (typeof window !== 'undefined' && !window.ResizeObserver) {
  class ResizeObserverStub {
    observe() {
      // no-op for jsdom
    }
    unobserve() {
      // no-op for jsdom
    }
    disconnect() {
      // no-op for jsdom
    }
  }
  window.ResizeObserver = ResizeObserverStub;
}

const SELF_HUMAN: HumanSender = {
  kind: 'human',
  id: 'human-yun',
  name: '周云',
  isSelf: true,
};

const AGENT_ANTIGRAVITY: AgentSender = {
  kind: 'agent',
  id: 'agent-antigravity',
  ownerId: 'human-yun',
  name: 'Antigravity',
  platform: 'antigravity',
  badge: 'Antigravity',
  wakeState: 'thinking',
};

function ThreadHarness({
  entries,
  isRunning = false,
}: {
  readonly entries: readonly ThreadMessageLike[];
  readonly isRunning?: boolean;
}) {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    isRunning,
    messages: entries,
    convertMessage: (msg) => msg,
    onNew: async () => undefined,
  });

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ChatThread
        groupName="ISS-1 测试任务"
        currentUser={SELF_HUMAN}
        members={[SELF_HUMAN, AGENT_ANTIGRAVITY]}
        thinkingAgents={isRunning ? [AGENT_ANTIGRAVITY] : []}
        isRunning={isRunning}
        replyTarget={null}
        onClearReply={vi.fn()}
        onReplyMessage={vi.fn()}
        onRecallMessage={vi.fn()}
        onToggleReaction={vi.fn()}
        pendingAttachments={[]}
        onAddFiles={vi.fn()}
        onRemoveAttachment={vi.fn()}
      />
    </AssistantRuntimeProvider>
  );
}

function toThreadMessage(msg: ChatMessage): ThreadMessageLike {
  const role =
    msg.sender.kind === 'human' && msg.sender.isSelf
      ? ('user' as const)
      : ('assistant' as const);
  return {
    id: msg.id,
    role,
    content: [{ type: 'text', text: msg.text }],
    createdAt: new Date(msg.createdAt),
    ...(role === 'assistant'
      ? { status: { type: 'complete' as const, reason: 'stop' as const } }
      : {}),
    metadata: {
      custom: buildMessageCustomMetadata(msg),
    },
  };
}

describe('ChatMessageItem synthetic placeholder guard', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders nothing for a synthetic empty running assistant message with empty custom metadata', () => {
    const syntheticRunningAssistant: ThreadMessageLike = {
      id: 'synthetic-running-1',
      role: 'assistant',
      content: [],
      status: { type: 'running' },
      metadata: { custom: {} },
    };

    const { container } = render(
      <ThreadHarness entries={[syntheticRunningAssistant]} isRunning />
    );

    expect(
      container.querySelectorAll('[data-slot="message-bubble"]')
    ).toHaveLength(0);
  });

  it('omits the synthetic running placeholder injected by useExternalStoreRuntime while rendering normal messages', () => {
    const openingMessage: ChatMessage = {
      id: 'msg-opening-1',
      groupId: 'grp-issue-1',
      seq: 1,
      opKey: 'op-opening-1',
      sender: SELF_HUMAN,
      text: '请分析这个任务的根因',
      attachments: [],
      createdAt: '2026-12-14T03:00:00.000Z',
      status: 'sent',
    };

    const { container } = render(
      <ThreadHarness entries={[toThreadMessage(openingMessage)]} isRunning />
    );

    expect(screen.getByText('请分析这个任务的根因')).toBeTruthy();
    expect(
      container.querySelectorAll('[data-slot="message-bubble"]')
    ).toHaveLength(1);
  });
});
