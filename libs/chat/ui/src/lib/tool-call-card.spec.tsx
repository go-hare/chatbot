import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from '@assistant-ui/react';
import type { ChatMessage, HumanSender } from '@chatbot/shared-util-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatThread } from './chat-thread';
import { buildMessageCustomMetadata } from './message-metadata';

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

function ThreadHarness({
  message,
  currentUser = SELF_USER,
}: {
  readonly message: ChatMessage;
  readonly currentUser?: HumanSender;
}) {
  const runtime = useExternalStoreRuntime<ChatMessage>({
    isRunning: message.status === 'streaming',
    messages: [message],
    convertMessage: (msg): ThreadMessageLike => ({
      id: msg.id,
      role: 'assistant',
      content: (msg.parts ?? []).map((part) =>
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
      status:
        msg.status === 'streaming'
          ? { type: 'running' }
          : { type: 'complete', reason: 'stop' },
      metadata: {
        custom: buildMessageCustomMetadata(msg),
      },
    }),
    onNew: async () => undefined,
  });

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ChatThread
        groupName="测试群聊"
        currentUser={currentUser}
        members={[currentUser, message.sender]}
        thinkingAgents={[]}
        isRunning={message.status === 'streaming'}
        replyTarget={null}
        onClearReply={vi.fn()}
        onReplyMessage={vi.fn()}
        onRecallMessage={vi.fn()}
        pendingAttachments={[]}
        onAddFiles={vi.fn()}
        onRemoveAttachment={vi.fn()}
      />
    </AssistantRuntimeProvider>
  );
}

describe('ToolCallCard inside @assistant-ui/react MessagePrimitive.Parts', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders tool name, completion badge, and expands args/result for visible agents', () => {
    const message: ChatMessage = {
      id: 'm-tool-1',
      groupId: 'grp-1',
      seq: 1,
      opKey: 'op-1',
      sender: {
        kind: 'agent',
        id: 'agent-claude',
        ownerId: 'human-self',
        name: 'Claude 架构师',
        platform: 'claude',
        badge: 'Claude',
        wakeState: 'online',
        toolDetailsVisibility: 'everyone',
      },
      text: '核查完成',
      parts: [
        {
          type: 'tool-call',
          toolCallId: 'tc-1',
          toolName: 'inspect_workspace_context',
          argsText: '{"groupId":"grp-1"}',
          result: '{"status":"ok"}',
          isError: false,
        },
        { type: 'text', text: '核查完成' },
      ],
      attachments: [],
      createdAt: '2026-12-09T10:00:00.000Z',
      status: 'sent',
    };

    render(<ThreadHarness message={message} />);

    const card = screen.getByTestId('tool-call-card');
    expect(card.textContent).toContain('inspect_workspace_context');
    expect(card.textContent).toContain('已完成');

    fireEvent.click(card.querySelector('button') as HTMLButtonElement);
    expect(screen.getByText('输入参数')).toBeTruthy();
    expect(screen.getByText('执行结果')).toBeTruthy();
    expect(card.textContent).toContain('"groupId": "grp-1"');
    expect(card.textContent).toContain('"status": "ok"');
  });

  it('hides args and result when viewing another user restricted agent', () => {
    const message: ChatMessage = {
      id: 'm-tool-2',
      groupId: 'grp-1',
      seq: 2,
      opKey: 'op-2',
      sender: {
        kind: 'agent',
        id: 'agent-suhang-glm',
        ownerId: 'human-suhang',
        name: '苏杭的 GLM',
        platform: 'glm',
        badge: 'GLM',
        wakeState: 'online',
        toolDetailsVisibility: 'restricted',
      },
      text: '已完成检查',
      parts: [
        {
          type: 'tool-call',
          toolCallId: 'tc-2',
          toolName: 'secret_internal_query',
          argsText: '{"secret":"token-xyz"}',
          result: '{"privateData":123}',
          isError: false,
        },
        { type: 'text', text: '已完成检查' },
      ],
      attachments: [],
      createdAt: '2026-12-09T10:01:00.000Z',
      status: 'sent',
    };

    render(<ThreadHarness message={message} />);

    const restricted = screen.getByTestId('tool-call-card-restricted');
    expect(restricted.textContent).toContain('secret_internal_query');
    expect(restricted.textContent).toContain('已完成');
    expect(restricted.textContent).toContain('工具明细仅归属人可见');
    expect(restricted.textContent).not.toContain('token-xyz');
    expect(restricted.textContent).not.toContain('privateData');
  });
});
