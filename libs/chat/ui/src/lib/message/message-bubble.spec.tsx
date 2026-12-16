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
import { resolveReadReceipts } from './message-bubble';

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

const PEER_HUMAN: HumanSender = {
  kind: 'human',
  id: 'human-lin',
  name: '林深',
  isSelf: false,
};

const AGENT_CLAUDE: AgentSender = {
  kind: 'agent',
  id: 'agent-claude',
  ownerId: 'human-yun',
  name: 'Claude 架构师',
  platform: 'claude',
  badge: 'Claude',
  wakeState: 'online',
};

const AGENT_CODEX: AgentSender = {
  kind: 'agent',
  id: 'agent-codex',
  ownerId: 'human-yun',
  name: 'Codex 工程师',
  platform: 'codex',
  badge: 'Codex',
  wakeState: 'online',
};

function MessageSurfaceHarness({
  messages,
  viewingAgent = null,
}: {
  readonly messages: readonly ChatMessage[];
  readonly viewingAgent?: AgentSender | null;
}) {
  const runtime = useExternalStoreRuntime<ChatMessage>({
    isRunning: false,
    messages,
    convertMessage: (msg): ThreadMessageLike => {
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
    },
    onNew: async () => undefined,
  });

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ChatThread
        groupName="人机协作群"
        currentUser={SELF_HUMAN}
        viewingAgent={viewingAgent}
        members={[SELF_HUMAN, PEER_HUMAN, AGENT_CLAUDE]}
        thinkingAgents={[]}
        isRunning={false}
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

function getBubbleForText(text: string): HTMLElement {
  const bubble = screen.getByText(text).closest('[data-slot="message-bubble"]');
  expect(bubble).toBeTruthy();
  return bubble as HTMLElement;
}

describe('MessageBubble surface differentiation', () => {
  afterEach(() => {
    cleanup();
  });

  it('uses distinct neutral surface for peer humans, mint surface for self, and agent pastel surface for agents', () => {
    const messages: readonly ChatMessage[] = [
      {
        id: 'msg-peer-human',
        groupId: 'grp-h2h',
        seq: 1,
        opKey: 'op-1',
        sender: PEER_HUMAN,
        text: '这是另一位真人成员发的消息',
        attachments: [],
        createdAt: '2026-12-11T05:00:00.000Z',
        status: 'sent',
      },
      {
        id: 'msg-self-human',
        groupId: 'grp-h2h',
        seq: 2,
        opKey: 'op-2',
        sender: SELF_HUMAN,
        text: '这是我自己发的消息',
        attachments: [],
        createdAt: '2026-12-11T05:01:00.000Z',
        status: 'sent',
      },
      {
        id: 'msg-agent-claude',
        groupId: 'grp-h2h',
        seq: 3,
        opKey: 'op-3',
        sender: AGENT_CLAUDE,
        text: '这是 Claude 发的消息',
        attachments: [],
        createdAt: '2026-12-11T05:02:00.000Z',
        status: 'sent',
      },
    ];

    render(<MessageSurfaceHarness messages={messages} />);

    const peerBubble = getBubbleForText('这是另一位真人成员发的消息');
    expect(peerBubble.className).toContain('bg-bubble-peer');
    expect(peerBubble.className).toContain('border');
    expect(peerBubble.className).toContain('border-line-subtle');
    expect(peerBubble.className).not.toContain('bg-bubble-self');

    const selfBubble = getBubbleForText('这是我自己发的消息');
    expect(selfBubble.className).toContain('bg-bubble-self');
    expect(selfBubble.className).not.toContain('bg-bubble-peer');

    const agentBubble = getBubbleForText('这是 Claude 发的消息');
    expect(agentBubble.className).toContain('bg-bubble-claude');
    expect(agentBubble.className).not.toContain('bg-bubble-self');
    expect(agentBubble.className).not.toContain('bg-bubble-peer');
  });

  it('preserves agent surface on right-aligned agent bubbles and self surface on left-aligned self bubbles in agent perspective', () => {
    const messages: readonly ChatMessage[] = [
      {
        id: 'msg-self-agent-view',
        groupId: 'grp-h2h',
        seq: 1,
        opKey: 'op-1',
        sender: SELF_HUMAN,
        text: '本人消息在 Agent 视角下在左侧',
        attachments: [],
        createdAt: '2026-12-11T05:00:00.000Z',
        status: 'sent',
      },
      {
        id: 'msg-peer-agent-view',
        groupId: 'grp-h2h',
        seq: 2,
        opKey: 'op-2',
        sender: PEER_HUMAN,
        text: '其他真人消息在 Agent 视角下也在左侧',
        attachments: [],
        createdAt: '2026-12-11T05:01:00.000Z',
        status: 'sent',
      },
      {
        id: 'msg-claude-agent-view',
        groupId: 'grp-h2h',
        seq: 3,
        opKey: 'op-3',
        sender: AGENT_CLAUDE,
        text: 'Claude 消息在 Agent 视角下在右侧',
        attachments: [],
        createdAt: '2026-12-11T05:02:00.000Z',
        status: 'sent',
      },
    ];

    render(
      <MessageSurfaceHarness messages={messages} viewingAgent={AGENT_CLAUDE} />
    );

    const selfBubble = getBubbleForText('本人消息在 Agent 视角下在左侧');
    expect(selfBubble.className).toContain('bg-bubble-self');

    const peerBubble = getBubbleForText('其他真人消息在 Agent 视角下也在左侧');
    expect(peerBubble.className).toContain('bg-bubble-peer');
    expect(peerBubble.className).not.toContain('bg-bubble-self');

    const claudeBubble = getBubbleForText('Claude 消息在 Agent 视角下在右侧');
    expect(claudeBubble.className).toContain('bg-bubble-claude');
    expect(claudeBubble.className).not.toContain('bg-bubble-self');
  });

  it('renders subtle status footers for cancelled (已停止生成) and error (生成失败) messages even when body is empty', () => {
    const messages: readonly ChatMessage[] = [
      {
        id: 'msg-cancelled-partial',
        groupId: 'grp-h2h',
        seq: 1,
        opKey: 'op-c1',
        sender: AGENT_CLAUDE,
        text: '这是被中途停止的内容',
        attachments: [],
        createdAt: '2026-12-16T05:00:00.000Z',
        status: 'cancelled',
      },
      {
        id: 'msg-error-empty',
        groupId: 'grp-h2h',
        seq: 2,
        opKey: 'op-e1',
        sender: AGENT_CLAUDE,
        text: '',
        attachments: [],
        createdAt: '2026-12-16T05:01:00.000Z',
        status: 'error',
      },
    ];

    render(<MessageSurfaceHarness messages={messages} />);

    const footers = screen.getAllByTestId('message-status-footer');
    expect(footers).toHaveLength(2);
    expect(footers[0]?.getAttribute('data-message-status')).toBe('cancelled');
    expect(footers[0]?.textContent).toContain('已停止生成');
    expect(footers[1]?.getAttribute('data-message-status')).toBe('error');
    expect(footers[1]?.textContent).toContain('生成失败');
  });
});

describe('resolveReadReceipts', () => {
  const buildMessage = (overrides: Partial<ChatMessage>): ChatMessage => ({
    id: 'msg-rr',
    groupId: 'grp-rr',
    seq: 1,
    opKey: 'op-rr',
    sender: SELF_HUMAN,
    text: 'hello',
    attachments: [],
    createdAt: '2026-12-11T05:00:00.000Z',
    status: 'sent',
    ...overrides,
  });

  it('excludes idle agents in a 1-human + 2-agents group and reports accurate human receipts on agent replies', () => {
    const members = [SELF_HUMAN, AGENT_CLAUDE, AGENT_CODEX] as const;

    expect(
      resolveReadReceipts(
        buildMessage({
          sender: SELF_HUMAN,
          readByIds: [AGENT_CLAUDE.id],
        }),
        members
      )
    ).toEqual({ readMembers: [], unreadMembers: [] });

    expect(
      resolveReadReceipts(
        buildMessage({
          sender: SELF_HUMAN,
          readByIds: undefined,
        }),
        members
      )
    ).toEqual({ readMembers: [], unreadMembers: [] });

    expect(
      resolveReadReceipts(
        buildMessage({
          sender: AGENT_CLAUDE,
          readByIds: [SELF_HUMAN.id, AGENT_CODEX.id],
        }),
        members
      )
    ).toEqual({ readMembers: [SELF_HUMAN], unreadMembers: [] });

    expect(
      resolveReadReceipts(
        buildMessage({
          sender: AGENT_CLAUDE,
          readByIds: [AGENT_CODEX.id],
        }),
        members
      )
    ).toEqual({ readMembers: [], unreadMembers: [SELF_HUMAN] });

    expect(
      resolveReadReceipts(
        buildMessage({
          sender: AGENT_CLAUDE,
          readByIds: undefined,
        }),
        members
      )
    ).toEqual({ readMembers: [SELF_HUMAN], unreadMembers: [] });
  });

  it('counts only peer humans in a 2-humans + 2-agents group without letting agents pollute the denominator', () => {
    const members = [SELF_HUMAN, PEER_HUMAN, AGENT_CLAUDE, AGENT_CODEX] as const;

    expect(
      resolveReadReceipts(
        buildMessage({
          sender: SELF_HUMAN,
          readByIds: [AGENT_CLAUDE.id, AGENT_CODEX.id],
        }),
        members
      )
    ).toEqual({ readMembers: [], unreadMembers: [PEER_HUMAN] });

    expect(
      resolveReadReceipts(
        buildMessage({
          sender: SELF_HUMAN,
          readByIds: [PEER_HUMAN.id, AGENT_CLAUDE.id],
        }),
        members
      )
    ).toEqual({ readMembers: [PEER_HUMAN], unreadMembers: [] });

    expect(
      resolveReadReceipts(
        buildMessage({
          sender: SELF_HUMAN,
          readByIds: undefined,
        }),
        members
      )
    ).toEqual({ readMembers: [], unreadMembers: [PEER_HUMAN] });

    expect(
      resolveReadReceipts(
        buildMessage({
          sender: AGENT_CLAUDE,
          readByIds: [SELF_HUMAN.id, AGENT_CODEX.id],
        }),
        members
      )
    ).toEqual({ readMembers: [SELF_HUMAN], unreadMembers: [PEER_HUMAN] });
  });
});
