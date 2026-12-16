import {
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import {
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from '@assistant-ui/react';
import type { DesktopBridge } from '@chatbot/shared-util-desktop';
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

describe('ChatMessageItem context menu copy behavior', () => {
  const originalExecCommand = document.execCommand;
  const originalClipboard = navigator.clipboard;
  const originalDesktopBridge = window.chatbotDesktop;

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      writable: true,
      value: originalExecCommand,
    });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      writable: true,
      value: originalClipboard,
    });
    window.chatbotDesktop = originalDesktopBridge;
  });

  it('prevents mousedown from clearing selection and copies highlighted text via execCommand fallback when clipboard API rejects', async () => {
    const writeText = vi
      .fn()
      .mockRejectedValue(new DOMException('NotAllowedError'));
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      writable: true,
      value: { writeText },
    });

    let copiedViaExecCommand = '';
    const execCommand = vi.fn((command: string) => {
      if (command === 'copy') {
        const active = document.activeElement;
        if (active instanceof HTMLTextAreaElement) {
          copiedViaExecCommand = active.value;
        }
        return true;
      }
      return false;
    });
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      writable: true,
      value: execCommand,
    });

    vi.spyOn(window, 'getSelection').mockReturnValue({
      toString: () => '  关键片段  ',
    } as Selection);

    const message: ChatMessage = {
      id: 'msg-copy-selected',
      groupId: 'grp-issue-1',
      seq: 2,
      opKey: 'op-copy-selected',
      sender: AGENT_ANTIGRAVITY,
      text: '这是一整段包含关键片段的回复内容',
      attachments: [],
      createdAt: '2026-12-14T03:01:00.000Z',
      status: 'sent',
    };

    render(<ThreadHarness entries={[toThreadMessage(message)]} />);

    fireEvent.contextMenu(screen.getByText('这是一整段包含关键片段的回复内容'));

    const copySelectedBtn = screen.getByRole('menuitem', { name: '复制内容' });
    const copyFullBtn = screen.getByRole('menuitem', { name: '复制整条消息' });
    expect(copySelectedBtn).toBeTruthy();
    expect(copyFullBtn).toBeTruthy();

    // ContextMenu menuitem prevents mousedown default so browser text selection stays intact
    const mouseDownEvent = createEvent.mouseDown(copySelectedBtn);
    fireEvent(copySelectedBtn, mouseDownEvent);
    expect(mouseDownEvent.defaultPrevented).toBe(true);

    fireEvent.click(copySelectedBtn);

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('关键片段');
      expect(execCommand).toHaveBeenCalledWith('copy');
      expect(copiedViaExecCommand).toBe('关键片段');
    });

    // Re-open context menu and choose 复制整条消息
    fireEvent.contextMenu(screen.getByText('这是一整段包含关键片段的回复内容'));
    fireEvent.click(screen.getByRole('menuitem', { name: '复制整条消息' }));

    await waitFor(() => {
      expect(copiedViaExecCommand).toBe('这是一整段包含关键片段的回复内容');
    });
  });

  it('copies full joined text for parts-only assistant messages when nothing is selected', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      writable: true,
      value: { writeText },
    });
    vi.spyOn(window, 'getSelection').mockReturnValue({
      toString: () => '',
    } as Selection);

    const partsOnlyMessage: ChatMessage = {
      id: 'msg-parts-only',
      groupId: 'grp-issue-1',
      seq: 3,
      opKey: 'op-parts-only',
      sender: AGENT_ANTIGRAVITY,
      text: '',
      parts: [
        {
          type: 'tool-call',
          toolCallId: 'tc-1',
          toolName: 'search',
          argsText: '{}',
          result: 'ok',
        },
        { type: 'text', text: '第一段分析结论' },
        {
          type: 'text',
          text: '子代理内部文本',
          parentCallId: 'tc-1',
        },
        { type: 'text', text: '第二段修复建议' },
      ],
      attachments: [],
      createdAt: '2026-12-14T03:02:00.000Z',
      status: 'sent',
    };

    const threadEntry: ThreadMessageLike = {
      id: partsOnlyMessage.id,
      role: 'assistant',
      content: [{ type: 'text', text: '第一段分析结论' }],
      createdAt: new Date(partsOnlyMessage.createdAt),
      status: { type: 'complete', reason: 'stop' },
      metadata: {
        custom: buildMessageCustomMetadata(partsOnlyMessage),
      },
    };

    render(<ThreadHarness entries={[threadEntry]} />);

    fireEvent.contextMenu(screen.getByText('第一段分析结论'));

    expect(screen.queryByRole('menuitem', { name: '复制整条消息' })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: '复制内容' }));

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('第一段分析结论\n\n第二段修复建议');
    });
  });

  it('prefers desktop bridge copyText in Electron mode before browser clipboard APIs', async () => {
    const desktopCopyText = vi.fn().mockResolvedValue(true);
    const navigatorWriteText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      writable: true,
      value: { writeText: navigatorWriteText },
    });
    vi.spyOn(window, 'getSelection').mockReturnValue({
      toString: () => '',
    } as Selection);

    window.chatbotDesktop = {
      getCapabilities: () => ({
        isDesktop: true,
        platform: 'electron-mac',
        supportsNativeNotifications: true,
        supportsLocalAgentFallback: true,
        supportsGlobalShortcut: true,
        supportsNativeWebView: true,
        supportsDaemonManager: true,
        supportsTrafficLightInset: true,
        isFullscreen: false,
      }),
      showNotification: vi.fn().mockResolvedValue(undefined),
      setBadgeCount: vi.fn().mockResolvedValue(undefined),
      copyText: desktopCopyText,
      requestLocalAgentConsent: vi.fn().mockResolvedValue({ granted: false }),
      openExternal: vi.fn().mockResolvedValue(true),
    } satisfies DesktopBridge;

    const message: ChatMessage = {
      id: 'msg-desktop-copy',
      groupId: 'grp-issue-1',
      seq: 4,
      opKey: 'op-desktop-copy',
      sender: SELF_HUMAN,
      text: '桌面端直连剪贴板',
      attachments: [],
      createdAt: '2026-12-14T03:03:00.000Z',
      status: 'sent',
    };

    render(<ThreadHarness entries={[toThreadMessage(message)]} />);

    fireEvent.contextMenu(screen.getByText('桌面端直连剪贴板'));
    fireEvent.click(screen.getByRole('menuitem', { name: '复制内容' }));

    await waitFor(() => {
      expect(desktopCopyText).toHaveBeenCalledWith('桌面端直连剪贴板');
    });
    expect(navigatorWriteText).not.toHaveBeenCalled();
  });
});
