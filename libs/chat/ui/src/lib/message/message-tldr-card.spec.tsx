import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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

const SELF_USER: HumanSender = {
  kind: 'human',
  id: 'human-self',
  name: '林深',
  isSelf: true,
};

const AGENT_CLAUDE: AgentSender = {
  kind: 'agent',
  id: 'agent-claude',
  ownerId: 'human-self',
  name: 'Claude 架构师',
  platform: 'claude',
  badge: 'Claude',
  wakeState: 'online',
  toolDetailsVisibility: 'everyone',
};

function ThreadHarness({
  message,
  autoExpandLongMessages = false,
  onToggleReaction,
}: {
  readonly message: ChatMessage;
  readonly autoExpandLongMessages?: boolean;
  readonly onToggleReaction?: (messageId: string, emoji: string) => void;
}) {
  const runtime = useExternalStoreRuntime<ChatMessage>({
    isRunning: false,
    messages: [message],
    convertMessage: (msg): ThreadMessageLike => ({
      id: msg.id,
      role: 'assistant',
      content: (msg.parts ?? [])
        .filter((part) => !part.parentCallId)
        .map((part) =>
          part.type === 'tool-call'
            ? {
                type: 'tool-call' as const,
                toolCallId: part.toolCallId,
                toolName: part.toolName,
                argsText: part.argsText,
                args: {},
                result: part.result,
                isError: part.isError,
              }
            : part
        ),
      createdAt: new Date(msg.createdAt),
      status: { type: 'complete', reason: 'stop' },
      metadata: {
        custom: buildMessageCustomMetadata(msg),
      },
    }),
    onNew: async () => undefined,
  });

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ChatThread
        groupName="架构讨论群"
        autoExpandLongMessages={autoExpandLongMessages}
        currentUser={SELF_USER}
        members={[SELF_USER, AGENT_CLAUDE]}
        thinkingAgents={[]}
        isRunning={false}
        replyTarget={null}
        onClearReply={vi.fn()}
        onReplyMessage={vi.fn()}
        onRecallMessage={vi.fn()}
        onToggleReaction={onToggleReaction}
        pendingAttachments={[]}
        onAddFiles={vi.fn()}
        onRemoveAttachment={vi.fn()}
      />
    </AssistantRuntimeProvider>
  );
}

describe('MessageTldrCard expanded parts & persisted reactions', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders ProcessGroup, ToolCallCard, and SubagentCard when expanding a collapsed long agent message', () => {
    const longText =
      '已完成全量排查并定位了状态同步根因：群组设置、成员移出与解散均需直接调用传输层持久化接口，同时消息表态应统一收敛到 messageStore 中。'.repeat(
        3
      );

    const message: ChatMessage = {
      id: 'msg-tldr-tools',
      groupId: 'grp-arch',
      seq: 12,
      opKey: 'op-tldr-12',
      sender: AGENT_CLAUDE,
      summary: '已完成状态持久化排查并给出修复方案',
      text: longText,
      parts: [
        { type: 'reasoning', text: '先检查 group-store 与 transport 契约。' },
        {
          type: 'tool-call',
          toolCallId: 'tc-read-store',
          toolName: 'Read',
          argsText: JSON.stringify({
            file_path: 'libs/group/data-access/src/lib/group-store.ts',
          }),
          result: 'export const useGroupStore = ...',
        },
        {
          type: 'tool-call',
          toolCallId: 'tc-subagent-audit',
          toolName: 'Task',
          argsText: JSON.stringify({
            subagent_type: 'Explore',
            description: '核查所有前端持久化缺口',
            prompt: '检查各 store 是否调用了 ChatTransport',
          }),
          result: '已列出全部未持久化 mutation。',
        },
        { type: 'text', text: longText },
      ],
      attachments: [],
      createdAt: '2026-12-10T11:00:00.000Z',
      status: 'sent',
    };

    render(<ThreadHarness message={message} autoExpandLongMessages={false} />);

    // Collapsed state shows summary and expand button, not tool/subagent cards
    expect(
      screen.getByText('已完成状态持久化排查并给出修复方案')
    ).toBeTruthy();
    expect(screen.queryByTestId('process-group')).toBeNull();
    expect(screen.queryByTestId('subagent-card')).toBeNull();

    // Expanding renders ProcessGroup (reasoning + Read tool call) AND SubagentCard
    fireEvent.click(screen.getByRole('button', { name: '展开详情' }));

    expect(screen.getByRole('button', { name: '收起' })).toBeTruthy();
    expect(screen.getByTestId('process-group')).toBeTruthy();
    expect(screen.getByTestId('subagent-card')).toBeTruthy();
    expect(screen.getByTestId('subagent-card').textContent).toContain(
      '核查所有前端持久化缺口'
    );
  });

  it('renders persisted chatMessage.reactions and delegates toggles to onToggleReaction', () => {
    const onToggleReaction = vi.fn<(messageId: string, emoji: string) => void>();
    const message: ChatMessage = {
      id: 'msg-rx-1',
      groupId: 'grp-arch',
      seq: 20,
      opKey: 'op-rx-20',
      sender: AGENT_CLAUDE,
      text: '已提交变更。',
      parts: [{ type: 'text', text: '已提交变更。' }],
      reactions: [
        { emoji: '👍', memberIds: [SELF_USER.id, AGENT_CLAUDE.id] },
        { emoji: '🎉', memberIds: [AGENT_CLAUDE.id] },
      ],
      attachments: [],
      createdAt: '2026-12-10T11:05:00.000Z',
      status: 'sent',
    };

    render(
      <ThreadHarness
        message={message}
        autoExpandLongMessages={true}
        onToggleReaction={onToggleReaction}
      />
    );

    const thumbsUp = screen.getByRole('button', { name: /👍\s*2/ });
    expect(thumbsUp.className).toContain('bg-brand-violet-soft');
    const party = screen.getByRole('button', { name: /🎉\s*1/ });
    expect(party.className).not.toContain('bg-brand-violet-soft');

    fireEvent.click(thumbsUp);
    expect(onToggleReaction).toHaveBeenCalledWith('msg-rx-1', '👍');

    fireEvent.click(party);
    expect(onToggleReaction).toHaveBeenCalledWith('msg-rx-1', '🎉');
  });

  it('marks QuickReactionPicker and ChatThread drag overlay with data-native-overlay and dismisses picker on Escape/outside click', () => {
    const outerEscapeSpy = vi.fn();
    const handleOuterEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        outerEscapeSpy();
      }
    };
    window.addEventListener('keydown', handleOuterEscape);

    const message: ChatMessage = {
      id: 'msg-rx-overlay',
      groupId: 'grp-arch',
      seq: 21,
      opKey: 'op-rx-21',
      sender: AGENT_CLAUDE,
      text: '请确认交互细节。',
      parts: [{ type: 'text', text: '请确认交互细节。' }],
      attachments: [],
      createdAt: '2026-12-10T11:10:00.000Z',
      status: 'sent',
    };

    try {
      const { container } = render(
        <ThreadHarness message={message} autoExpandLongMessages={true} />
      );

      const reactBtn = screen.getByRole('button', { name: '回应消息' });
      fireEvent.click(reactBtn);

      const picker = container.querySelector('[data-native-overlay="true"]');
      expect(picker).toBeTruthy();

      fireEvent.keyDown(window, { key: 'Escape' });
      expect(container.querySelector('[data-native-overlay="true"]')).toBeNull();
      expect(outerEscapeSpy).not.toHaveBeenCalled();

      fireEvent.click(reactBtn);
      expect(container.querySelector('[data-native-overlay="true"]')).toBeTruthy();
      fireEvent.mouseDown(document.body);
      expect(container.querySelector('[data-native-overlay="true"]')).toBeNull();

      // Drag-drop overlay also carries data-native-overlay="true"
      const root = container.firstElementChild as HTMLElement;
      fireEvent.dragEnter(root, {
        dataTransfer: { types: ['Files'], files: [] },
      });
      const dropOverlay = screen.getByRole('status', { name: '拖拽上传区域' });
      expect(dropOverlay.getAttribute('data-native-overlay')).toBe('true');
    } finally {
      window.removeEventListener('keydown', handleOuterEscape);
    }
  });
});
