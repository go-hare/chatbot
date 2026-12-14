import { useState } from 'react';
import {
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from '@assistant-ui/react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type {
  AgentSender,
  ConversationStarter,
  HumanSender,
} from '@chatbot/shared-util-domain';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ComposerCaretRequest } from './chat-composer';
import { ChatThread, type ChatThreadProps } from './chat-thread';

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {
        // noop
      }
      unobserve() {
        // noop
      }
      disconnect() {
        // noop
      }
    };
  }
});

const SELF_USER: HumanSender = {
  kind: 'human',
  id: 'user-self',
  name: '林深',
  isSelf: true,
};

const AGENT_CLAUDE: AgentSender = {
  kind: 'agent',
  id: 'agent-claude',
  name: 'Claude Code',
  platform: 'claude',
  badge: 'Claude',
  wakeState: 'online',
};

const STARTERS: readonly ConversationStarter[] = [
  { label: '审查架构', prompt: '帮我审查当前架构并给出重构建议' },
  { label: '解释代码', prompt: '逐行解释这段代码的核心逻辑' },
];

function ThreadHarness(
  props: Partial<ChatThreadProps> & {
    readonly isRunning?: boolean;
  }
) {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    isRunning: props.isRunning ?? false,
    messages: [],
    convertMessage: (m) => m,
    onNew: async () => undefined,
  });

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ChatThread
        groupName="测试会话"
        groupTopic="测试主题"
        currentUser={SELF_USER}
        members={[SELF_USER, AGENT_CLAUDE]}
        thinkingAgents={[]}
        isRunning={props.isRunning ?? false}
        replyTarget={null}
        onClearReply={vi.fn()}
        onReplyMessage={vi.fn()}
        onRecallMessage={vi.fn()}
        pendingAttachments={[]}
        onAddFiles={vi.fn()}
        onRemoveAttachment={vi.fn()}
        {...props}
      />
    </AssistantRuntimeProvider>
  );
}

describe('ChatThread conversation starters and caret-aware composer events', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders conversationStarters above the composer, invokes callback on click, and hides them when running or in agent perspective', () => {
    const onSelect = vi.fn();

    const { rerender } = render(
      <ThreadHarness
        conversationStarters={STARTERS}
        onSelectConversationStarter={onSelect}
      />
    );

    const group = screen.getByRole('group', { name: '开场白建议' });
    expect(group.textContent).toContain('你可以这样开始');
    const reviewButton = screen.getByRole('button', { name: '审查架构' });
    expect(reviewButton.getAttribute('title')).toBe(
      '帮我审查当前架构并给出重构建议'
    );

    fireEvent.click(reviewButton);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(STARTERS[0]);

    rerender(
      <ThreadHarness
        isRunning
        conversationStarters={STARTERS}
        onSelectConversationStarter={onSelect}
      />
    );
    expect(screen.queryByRole('group', { name: '开场白建议' })).toBeNull();

    rerender(
      <ThreadHarness
        viewingAgent={AGENT_CLAUDE}
        conversationStarters={STARTERS}
        onSelectConversationStarter={onSelect}
      />
    );
    expect(screen.queryByRole('group', { name: '开场白建议' })).toBeNull();
  });

  it('reports selectionStart on change, click, and caret navigation keyUp without firing on Escape keyUp', () => {
    const onComposerInputChange = vi.fn();

    render(
      <ThreadHarness
        mentionMenuOpen
        onComposerInputChange={onComposerInputChange}
      />
    );

    const input = screen.getByPlaceholderText(
      '以你自己的身份说点什么'
    ) as HTMLTextAreaElement;

    fireEvent.change(input, {
      target: {
        value: '帮我看看 @ 再总结',
        selectionStart: 6,
        selectionEnd: 6,
      },
    });
    expect(onComposerInputChange).toHaveBeenLastCalledWith('帮我看看 @ 再总结', 6);

    input.setSelectionRange(2, 2);
    fireEvent.click(input);
    expect(onComposerInputChange).toHaveBeenLastCalledWith('帮我看看 @ 再总结', 2);

    input.setSelectionRange(6, 6);
    fireEvent.keyUp(input, { key: 'ArrowRight' });
    expect(onComposerInputChange).toHaveBeenLastCalledWith('帮我看看 @ 再总结', 6);

    const callsBeforeIgnoredKeys = onComposerInputChange.mock.calls.length;
    fireEvent.keyUp(input, { key: 'Escape' });
    fireEvent.keyUp(input, { key: 'ArrowDown' });
    expect(onComposerInputChange).toHaveBeenCalledTimes(callsBeforeIgnoredKeys);
  });

  it('restores textarea selection range when composerCaretRequest matches the committed text', () => {
    function CaretHarness() {
      const [caretRequest, setCaretRequest] =
        useState<ComposerCaretRequest | null>(null);
      return (
        <>
          <button
            type="button"
            onClick={() =>
              setCaretRequest({
                position: 18,
                text: '帮我看看 @Claude Code  再总结',
                nonce: 1,
              })
            }
          >
            restore
          </button>
          <ThreadHarness composerCaretRequest={caretRequest} />
        </>
      );
    }

    render(<CaretHarness />);
    const input = screen.getByPlaceholderText(
      '以你自己的身份说点什么'
    ) as HTMLTextAreaElement;

    fireEvent.change(input, {
      target: { value: '帮我看看 @Claude Code  再总结' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'restore' }));

    expect(input.selectionStart).toBe(18);
    expect(input.selectionEnd).toBe(18);
  });
});
