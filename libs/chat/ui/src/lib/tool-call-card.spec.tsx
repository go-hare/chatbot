import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import {
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from '@assistant-ui/react';
import type { DesktopBridge } from '@chatbot/shared-util-desktop';
import type {
  ChatMessage,
  HumanSender,
  PreviewItem,
} from '@chatbot/shared-util-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatThread } from './chat-thread';
import { buildCodePreviewItem } from './markdown-text';
import {
  buildMessageCustomMetadata,
  type ReplyQuoteMetadata,
} from './message-metadata';
import { PreviewProvider, type OpenPreviewOptions } from './preview';
import { ReasoningBlock } from './reasoning-block';
import {
  MAX_PRETTY_PRINT_PAYLOAD_CHARS,
  formatStructuredPayload,
} from './tool-call-card';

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
  replyTo,
  groupWorkdir,
  currentUser = SELF_USER,
  onOpenPreview,
}: {
  readonly message: ChatMessage;
  readonly replyTo?: ReplyQuoteMetadata;
  readonly groupWorkdir?: string;
  readonly currentUser?: HumanSender;
  readonly onOpenPreview?: (
    item: PreviewItem,
    options?: OpenPreviewOptions
  ) => void;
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
        custom: buildMessageCustomMetadata(msg, replyTo),
      },
    }),
    onNew: async () => undefined,
  });

  const thread = (
    <AssistantRuntimeProvider runtime={runtime}>
      <ChatThread
        groupName="测试群聊"
        groupWorkdir={groupWorkdir}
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

  if (!onOpenPreview) {
    return thread;
  }

  return (
    <PreviewProvider activeItem={null} openPreview={onOpenPreview}>
      {thread}
    </PreviewProvider>
  );
}

describe('ToolCallCard inside @assistant-ui/react MessagePrimitive.Parts', () => {
  afterEach(() => {
    cleanup();
    delete window.chatbotDesktop;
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

  it('renders compact FileTree for assistant file tool calls, opens file-tree preview, and triggers markdown code preview', () => {
    const onOpenPreview = vi.fn<(item: PreviewItem) => void>();
    const message: ChatMessage = {
      id: 'm-tool-files-1',
      groupId: 'grp-1',
      seq: 3,
      opKey: 'op-3',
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
      text: '已完成预览组件接入：\n\n```html\n<h1>Preview</h1>\n```',
      parts: [
        {
          type: 'tool-call',
          toolCallId: 'tc-edit-1',
          toolName: 'Edit',
          argsText: JSON.stringify({
            file_path: 'apps/web/src/app/app.tsx',
            old_string: 'return <Old />;',
            new_string: 'return <PreviewProvider><New /></PreviewProvider>;',
          }),
          result: 'ok',
        },
        {
          type: 'text',
          text: '已完成预览组件接入：\n\n```html\n<h1>Preview</h1>\n```',
        },
      ],
      attachments: [],
      createdAt: '2026-12-09T10:02:00.000Z',
      status: 'sent',
    };

    render(<ThreadHarness message={message} onOpenPreview={onOpenPreview} />);

    // Compact FileTree card appears for the touched file
    expect(screen.getByText('1 个文件变更')).toBeTruthy();
    expect(screen.getByText('app.tsx')).toBeTruthy();

    // Expanding FileTree opens kind: 'file-tree' in PreviewProvider
    fireEvent.click(screen.getByRole('button', { name: '侧栏展开' }));
    expect(onOpenPreview).toHaveBeenCalledWith({
      kind: 'file-tree',
      id: 'ft-m-tool-files-1',
      title: 'Claude 架构师 的文件变更',
      files: [
        {
          path: 'apps/web/src/app/app.tsx',
          additions: 1,
          deletions: 1,
          status: 'modified',
        },
      ],
    });

    // Clicking an individual file inside FileTree opens kind: 'file' directly
    const fileTree = document.querySelector(
      '[data-slot="file-tree"]'
    ) as HTMLElement;
    expect(fileTree).toBeTruthy();
    fireEvent.click(within(fileTree).getByRole('button', { name: /app\.tsx/ }));
    expect(onOpenPreview).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: 'file',
        title: 'app.tsx',
        url: 'apps/web/src/app/app.tsx',
        mimeType: 'text/plain',
      }),
      { preview: false }
    );

    // Clicking CodeHeader 预览 button opens kind: 'html'
    fireEvent.click(screen.getByRole('button', { name: '在侧边栏预览' }));
    expect(onOpenPreview).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: 'html',
        title: 'HTML 预览',
        language: 'html',
        html: '<h1>Preview</h1>\n',
      })
    );

    // Pure language mapping covers svg, mermaid, markdown, and fallback code
    expect(buildCodePreviewItem('svg', '<svg />')).toMatchObject({
      kind: 'html',
      title: 'SVG 预览',
      language: 'svg',
    });
    expect(buildCodePreviewItem('mermaid', 'graph TD; A-->B;')).toMatchObject({
      kind: 'mermaid',
      title: 'Mermaid 图表',
    });
    expect(buildCodePreviewItem('md', '# Title')).toMatchObject({
      kind: 'markdown',
      title: 'Markdown 预览',
    });
    expect(buildCodePreviewItem('ts', 'const x = 1;')).toMatchObject({
      kind: 'code',
      title: 'TS 代码',
      language: 'ts',
    });
  });

  it('does not expose FileTree for restricted agents viewed by non-owners', () => {
    const message: ChatMessage = {
      id: 'm-tool-restricted-files',
      groupId: 'grp-1',
      seq: 4,
      opKey: 'op-4',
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
      text: '已更新内部配置',
      parts: [
        {
          type: 'tool-call',
          toolCallId: 'tc-secret-edit',
          toolName: 'Edit',
          argsText: JSON.stringify({
            file_path: 'secrets/prod.env',
            old_string: 'A=1',
            new_string: 'A=2',
          }),
          result: 'ok',
        },
        { type: 'text', text: '已更新内部配置' },
      ],
      attachments: [],
      createdAt: '2026-12-09T10:03:00.000Z',
      status: 'sent',
    };

    render(<ThreadHarness message={message} />);
    expect(screen.queryByText('prod.env')).toBeNull();
    expect(screen.queryByText('1 个文件变更')).toBeNull();
  });

  it('does not render the 文件变更 FileTree card when a message only has Read tool calls', () => {
    const message: ChatMessage = {
      id: 'm-tool-read-only',
      groupId: 'grp-1',
      seq: 7,
      opKey: 'op-7',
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
      text: '已读取相关源码文件。',
      parts: [
        {
          type: 'tool-call',
          toolCallId: 'tc-read-only-1',
          toolName: 'Read',
          argsText: JSON.stringify({ file_path: 'apps/web/src/app/app.tsx' }),
          result: 'export function App() {}',
        },
        {
          type: 'tool-call',
          toolCallId: 'tc-read-only-2',
          toolName: 'read_file',
          argsText: JSON.stringify({ path: 'README.md' }),
          result: '# README',
        },
        { type: 'text', text: '已读取相关源码文件。' },
      ],
      attachments: [],
      createdAt: '2026-12-09T10:06:00.000Z',
      status: 'sent',
    };

    render(<ThreadHarness message={message} />);

    const group = screen.getByTestId('process-group');
    expect(group.textContent).toContain('已完成 2 步操作');
    expect(screen.queryAllByTestId('tool-call-card')).toHaveLength(0);

    fireEvent.click(group.querySelector('button') as HTMLButtonElement);
    expect(document.querySelector('[data-slot="process-timeline"]')).toBeTruthy();
    expect(screen.getAllByTestId('tool-call-card')).toHaveLength(2);
    expect(screen.queryByText('文件变更')).toBeNull();
    expect(screen.queryByText(/个文件变更/)).toBeNull();
    expect(document.querySelector('[data-slot="file-tree"]')).toBeNull();
  });

  it('collapses multi-step reasoning and tool runs into a vertical tool timeline ProcessGroup while keeping final text visible', () => {
    const message: ChatMessage = {
      id: 'm-multi-step-1',
      groupId: 'grp-1',
      seq: 8,
      opKey: 'op-8',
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
      text: '已完成所有检查，测试全部通过。',
      parts: [
        {
          type: 'reasoning',
          text: '先检查 git 状态和 package.json，再执行测试套件。',
        },
        {
          type: 'tool-call',
          toolCallId: 'tc-b1',
          toolName: 'Bash',
          argsText: JSON.stringify({ command: 'git status -s' }),
          result: 'M libs/chat/ui/src/lib/tool-call-card.tsx',
        },
        {
          type: 'tool-call',
          toolCallId: 'tc-r1',
          toolName: 'Read',
          argsText: JSON.stringify({ file_path: 'package.json' }),
          result: '{"name":"chatbot"}',
        },
        {
          type: 'tool-call',
          toolCallId: 'tc-r2',
          toolName: 'Read',
          argsText: JSON.stringify({
            file_path: 'libs/chat/ui/src/lib/tool-call-card.tsx',
          }),
          result: 'export function ToolCallCard() {}',
        },
        {
          type: 'tool-call',
          toolCallId: 'tc-b2',
          toolName: 'Bash',
          argsText: JSON.stringify({ command: 'pnpm nx run chat-ui:typecheck' }),
          result: 'Done',
        },
        {
          type: 'tool-call',
          toolCallId: 'tc-b3',
          toolName: 'Bash',
          argsText: JSON.stringify({ command: 'pnpm nx run chat-ui:test' }),
          result: 'All tests passed',
        },
        {
          type: 'text',
          text: '已完成所有检查，测试全部通过。',
        },
      ],
      attachments: [],
      createdAt: '2026-12-09T10:07:00.000Z',
      status: 'sent',
    };

    render(<ThreadHarness message={message} />);

    // Final answer text stays visible immediately while process group is collapsed
    expect(screen.getByText('已完成所有检查，测试全部通过。')).toBeTruthy();

    const group = screen.getByTestId('process-group');
    expect(group.textContent).toContain('已完成 6 步操作');
    expect(group.textContent).toContain('Bash ×3');
    expect(group.textContent).toContain('Read ×2');
    expect(group.textContent).toContain('思考 ×1');
    expect(screen.queryAllByTestId('tool-call-card')).toHaveLength(0);

    // Expanding opens the scrollable vertical tool timeline
    fireEvent.click(group.querySelector('button') as HTMLButtonElement);
    const timeline = document.querySelector('[data-slot="process-timeline"]');
    expect(timeline).toBeTruthy();

    const toolCards = screen.getAllByTestId('tool-call-card');
    expect(toolCards).toHaveLength(5);
    expect(
      document.querySelectorAll('[data-slot="reasoning-block"]')
    ).toHaveLength(1);
    expect(timeline?.textContent).toContain('git status -s');
    expect(timeline?.textContent).toContain('package.json');
    expect(timeline?.textContent).toContain('pnpm nx run chat-ui:test');

    // Expanding an individual timeline tool step reveals args and result
    fireEvent.click(toolCards[0].querySelector('button') as HTMLButtonElement);
    expect(screen.getByText('输入参数')).toBeTruthy();
    expect(screen.getByText('执行结果')).toBeTruthy();
    expect(toolCards[0].textContent).toContain('git status -s');
    expect(toolCards[0].textContent).toContain(
      'M libs/chat/ui/src/lib/tool-call-card.tsx'
    );
  });

  it('keeps restricted tool arguments and summary hints hidden inside an expanded ProcessGroup timeline', () => {
    const message: ChatMessage = {
      id: 'm-restricted-group-1',
      groupId: 'grp-1',
      seq: 9,
      opKey: 'op-9',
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
      text: '内部巡检已完成',
      parts: [
        {
          type: 'tool-call',
          toolCallId: 'tc-sec-1',
          toolName: 'Bash',
          argsText: JSON.stringify({ command: 'cat /etc/top-secret-token' }),
          result: 'SECRET=xyz',
        },
        {
          type: 'tool-call',
          toolCallId: 'tc-sec-2',
          toolName: 'Read',
          argsText: JSON.stringify({ file_path: 'secrets/api.key' }),
          result: 'KEY=999',
        },
        { type: 'text', text: '内部巡检已完成' },
      ],
      attachments: [],
      createdAt: '2026-12-09T10:08:00.000Z',
      status: 'sent',
    };

    render(<ThreadHarness message={message} />);

    const group = screen.getByTestId('process-group');
    fireEvent.click(group.querySelector('button') as HTMLButtonElement);

    const restrictedCards = screen.getAllByTestId('tool-call-card-restricted');
    expect(restrictedCards).toHaveLength(2);
    expect(group.textContent).not.toContain('top-secret-token');
    expect(group.textContent).not.toContain('api.key');
    expect(group.textContent).not.toContain('SECRET=xyz');
    expect(group.textContent).not.toContain('KEY=999');
  });

  it('omits bottom margin on reply quote while streaming with empty body and adds mb-2 once body text arrives', () => {
    const replyTo: ReplyQuoteMetadata = {
      seq: 1,
      senderName: '林深',
      excerpt: '帮我看一下这里的气泡对齐问题',
    };
    const baseMessage: ChatMessage = {
      id: 'm-reply-align-1',
      groupId: 'grp-1',
      seq: 10,
      opKey: 'op-10',
      replyToSeq: 1,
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
      text: '',
      parts: [],
      attachments: [],
      createdAt: '2026-12-09T10:09:00.000Z',
      status: 'streaming',
    };

    const { rerender } = render(
      <ThreadHarness message={baseMessage} replyTo={replyTo} />
    );

    const streamingQuote = screen.getByTestId('reply-quote');
    expect(streamingQuote.className).not.toContain('mb-2');
    expect(screen.getByTestId('bubble-streaming-dots')).toBeTruthy();

    const populatedMessage: ChatMessage = {
      ...baseMessage,
      text: '好的，我马上核查并修复。',
      parts: [{ type: 'text', text: '好的，我马上核查并修复。' }],
      status: 'sent',
    };

    rerender(<ThreadHarness message={populatedMessage} replyTo={replyTo} />);

    const populatedQuote = screen.getByTestId('reply-quote');
    expect(populatedQuote.className).toContain('mb-2');
    expect(screen.queryByTestId('bubble-streaming-dots')).toBeNull();
    expect(screen.getByText('好的，我马上核查并修复。')).toBeTruthy();
  });

  it('renders fenced mermaid blocks via MermaidMarkdownBlock and triggers sidebar preview', async () => {
    const onOpenPreview = vi.fn<(item: PreviewItem) => void>();
    const message: ChatMessage = {
      id: 'm-mermaid-sent',
      groupId: 'grp-1',
      seq: 5,
      opKey: 'op-5',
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
      text: '```mermaid\ngraph TD;\n  A-->B;\n```',
      parts: [
        {
          type: 'text',
          text: '```mermaid\ngraph TD;\n  A-->B;\n```',
        },
      ],
      attachments: [],
      createdAt: '2026-12-09T10:04:00.000Z',
      status: 'sent',
    };

    render(<ThreadHarness message={message} onOpenPreview={onOpenPreview} />);

    // MermaidMarkdownBlock mounts MermaidDiagram inline inside the markdown block
    const mermaidSlot = document.querySelector(
      '[data-slot="mermaid-skeleton"], [data-slot="mermaid-diagram"], [data-slot="mermaid-fallback"]'
    );
    expect(mermaidSlot).toBeTruthy();

    // MermaidDiagram 侧栏展开 button opens mermaid PreviewItem (without duplicate CodeHeader)
    const expandBtn = await screen.findByRole(
      'button',
      { name: '侧栏展开' },
      { timeout: 4000 }
    );
    fireEvent.click(expandBtn);
    expect(onOpenPreview).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'mermaid',
        title: 'Mermaid 图表',
      })
    );
  });

  it('opens http(s) links in MarkdownText inside PreviewProvider on plain click and leaves Cmd/Ctrl+Click native', () => {
    const onOpenPreview = vi.fn<(item: PreviewItem) => void>();
    const message: ChatMessage = {
      id: 'm-link-1',
      groupId: 'grp-1',
      seq: 6,
      opKey: 'op-6',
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
      text: '请参考 [assistant-ui 文档](https://www.assistant-ui.com/docs) 与本地服务。',
      parts: [
        {
          type: 'text',
          text: '请参考 [assistant-ui 文档](https://www.assistant-ui.com/docs) 与本地服务。',
        },
      ],
      attachments: [],
      createdAt: '2026-12-09T10:05:00.000Z',
      status: 'sent',
    };

    render(<ThreadHarness message={message} onOpenPreview={onOpenPreview} />);

    const link = screen.getByRole('link', { name: 'assistant-ui 文档' });
    expect(link.getAttribute('href')).toBe('https://www.assistant-ui.com/docs');
    expect(link.getAttribute('target')).toBe('_blank');

    // Cmd+Click and Ctrl+Click do not intercept into sidebar WebView
    const metaClickAllowed = fireEvent.click(link, { metaKey: true });
    const ctrlClickAllowed = fireEvent.click(link, { ctrlKey: true });
    expect(metaClickAllowed).toBe(true);
    expect(ctrlClickAllowed).toBe(true);
    expect(onOpenPreview).not.toHaveBeenCalled();

    // Plain left-click prevents default navigation and opens kind: 'webview'
    const plainClickAllowed = fireEvent.click(link);
    expect(plainClickAllowed).toBe(false);
    expect(onOpenPreview).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'webview',
        title: 'assistant-ui 文档',
        url: 'https://www.assistant-ui.com/docs',
      })
    );
  });

  it('opens local file:// links in PreviewProvider and renders inline file:// images via desktopBridge.readLocalFile with click-to-preview and Web fallback', async () => {
    const onOpenPreview = vi.fn<
      (item: PreviewItem, options?: OpenPreviewOptions) => void
    >();
    const readLocalFile = vi.fn().mockResolvedValue({
      ok: true,
      path: '/Users/demo/kitten.png',
      name: 'kitten.png',
      mimeType: 'image/png',
      size: 2048,
      dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    });

    window.chatbotDesktop = {
      getCapabilities: () => ({
        isDesktop: true,
        platform: 'electron-mac',
        supportsNativeNotifications: true,
        supportsLocalAgentFallback: true,
        supportsGlobalShortcut: false,
        supportsNativeWebView: true,
        supportsDaemonManager: true,
        supportsTrafficLightInset: true,
      }),
      showNotification: vi.fn(),
      setBadgeCount: vi.fn(),
      copyText: vi.fn().mockResolvedValue(true),
      requestLocalAgentConsent: vi.fn(),
      openExternal: vi.fn(),
      readLocalFile,
    } satisfies DesktopBridge;

    const message: ChatMessage = {
      id: 'm-local-file-md',
      groupId: 'grp-1',
      seq: 11,
      opKey: 'op-11',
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
      text: '已生成 [kitten.svg](file:///Users/demo/kitten.svg)\n\n![小猫预览](file:///Users/demo/kitten.png)',
      parts: [
        {
          type: 'text',
          text: '已生成 [kitten.svg](file:///Users/demo/kitten.svg)\n\n![小猫预览](file:///Users/demo/kitten.png)',
        },
      ],
      attachments: [],
      createdAt: '2026-12-09T10:10:00.000Z',
      status: 'sent',
    };

    const { unmount } = render(
      <ThreadHarness message={message} onOpenPreview={onOpenPreview} />
    );

    const fileLink = screen.getByRole('link', { name: 'kitten.svg' });
    expect(fileLink.getAttribute('href')).toBe('file:///Users/demo/kitten.svg');

    const linkClickAllowed = fireEvent.click(fileLink);
    expect(linkClickAllowed).toBe(false);
    expect(onOpenPreview).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'file',
        title: 'kitten.svg',
        url: 'file:///Users/demo/kitten.svg',
        mimeType: 'image/svg+xml',
      }),
      { preview: false }
    );

    await waitFor(() => {
      const img = screen.getByRole('img', { name: '小猫预览' });
      expect(img.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=');
    });
    expect(readLocalFile).toHaveBeenCalledWith('/Users/demo/kitten.png');

    fireEvent.click(screen.getByRole('button', { name: '预览图片 小猫预览' }));
    expect(onOpenPreview).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: 'file',
        title: '小猫预览',
        url: 'file:///Users/demo/kitten.png',
        mimeType: 'image/png',
      }),
      { preview: false }
    );

    // Without desktop bridge (Web mode), renders fallback pill instead of broken <img>
    unmount();
    delete window.chatbotDesktop;

    render(<ThreadHarness message={message} onOpenPreview={onOpenPreview} />);
    await waitFor(() => {
      const fallback = document.querySelector(
        '[data-slot="markdown-local-image-fallback"]'
      );
      expect(fallback).toBeTruthy();
      expect(fallback?.textContent).toContain('小猫预览');
    });
    expect(screen.queryByRole('img', { name: '小猫预览' })).toBeNull();
  });

  it('opens relative, bare POSIX/Windows, home-relative, and upload markdown links in PreviewProvider sidebar instead of external browser', () => {
    const onOpenPreview = vi.fn<
      (item: PreviewItem, options?: OpenPreviewOptions) => void
    >();

    // 1. Relative link resolved via groupWorkdir (exact user bug report case)
    const relMessage: ChatMessage = {
      id: 'm-rel-link',
      groupId: 'grp-1',
      seq: 12,
      opKey: 'op-12',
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
      text: '已更新到 [CRM 后端设计方案 v1.1](./mofang-server/docs/crm-backend-design.md)。',
      parts: [
        {
          type: 'text',
          text: '已更新到 [CRM 后端设计方案 v1.1](./mofang-server/docs/crm-backend-design.md)。',
        },
      ],
      attachments: [],
      createdAt: '2026-12-14T12:50:00.000Z',
      status: 'sent',
    };

    const { unmount } = render(
      <ThreadHarness
        message={relMessage}
        groupWorkdir="/Users/apple/work"
        onOpenPreview={onOpenPreview}
      />
    );

    const crmLink = screen.getByRole('link', { name: 'CRM 后端设计方案 v1.1' });
    expect(fireEvent.click(crmLink)).toBe(false);
    expect(onOpenPreview).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: 'file',
        title: 'CRM 后端设计方案 v1.1',
        url: 'file:///Users/apple/work/mofang-server/docs/crm-backend-design.md',
        mimeType: 'text/markdown',
      }),
      { preview: false }
    );
    unmount();

    // 2. Relative link matched against tool-call absolute path when groupWorkdir is unset
    const toolMatchedMessage: ChatMessage = {
      ...relMessage,
      id: 'm-rel-tool-match',
      seq: 13,
      opKey: 'op-13',
      parts: [
        {
          type: 'tool-call',
          toolCallId: 'tc-edit-1',
          toolName: 'Edit',
          argsText: JSON.stringify({
            file_path: '/Users/apple/repo/mofang-server/docs/crm-backend-design.md',
          }),
          result: 'ok',
        },
        {
          type: 'text',
          text: '详见 [CRM 后端设计方案 v1.1](./mofang-server/docs/crm-backend-design.md)',
        },
      ],
    };

    const { unmount: unmount2 } = render(
      <ThreadHarness
        message={toolMatchedMessage}
        onOpenPreview={onOpenPreview}
      />
    );
    expect(
      fireEvent.click(
        screen.getByRole('link', { name: 'CRM 后端设计方案 v1.1' })
      )
    ).toBe(false);
    expect(onOpenPreview).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: 'file',
        title: 'CRM 后端设计方案 v1.1',
        url: 'file:///Users/apple/repo/mofang-server/docs/crm-backend-design.md',
        mimeType: 'text/markdown',
      }),
      { preview: false }
    );
    unmount2();

    // 3. Bare POSIX, Windows drive, ~/, upload URL, and unresolved relative links
    const multiLinksMessage: ChatMessage = {
      ...relMessage,
      id: 'm-multi-links',
      seq: 14,
      opKey: 'op-14',
      text: [
        '[POSIX 文档](/Users/apple/notes.md)',
        '[Windows 文档](D:\\work\\docs\\spec.md)',
        '[桌面文档](~/Desktop/crm.md)',
        '[上传附件](/api/v1/uploads/upl-1/report.pdf)',
        '[无目录相对路径](./docs/fallback.md)',
      ].join(' '),
      parts: [
        {
          type: 'text',
          text: [
            '[POSIX 文档](/Users/apple/notes.md)',
            '[Windows 文档](D:\\work\\docs\\spec.md)',
            '[桌面文档](~/Desktop/crm.md)',
            '[上传附件](/api/v1/uploads/upl-1/report.pdf)',
            '[无目录相对路径](./docs/fallback.md)',
          ].join(' '),
        },
      ],
    };

    render(
      <ThreadHarness
        message={multiLinksMessage}
        onOpenPreview={onOpenPreview}
      />
    );

    expect(fireEvent.click(screen.getByRole('link', { name: 'POSIX 文档' }))).toBe(false);
    expect(onOpenPreview).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: 'file',
        title: 'POSIX 文档',
        url: 'file:///Users/apple/notes.md',
        mimeType: 'text/markdown',
      }),
      { preview: false }
    );

    expect(fireEvent.click(screen.getByRole('link', { name: 'Windows 文档' }))).toBe(false);
    expect(onOpenPreview).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: 'file',
        title: 'Windows 文档',
        url: 'file:///D:/work/docs/spec.md',
        mimeType: 'text/markdown',
      }),
      { preview: false }
    );

    expect(fireEvent.click(screen.getByRole('link', { name: '桌面文档' }))).toBe(false);
    expect(onOpenPreview).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: 'file',
        title: '桌面文档',
        url: 'file:///~/Desktop/crm.md',
        mimeType: 'text/markdown',
      }),
      { preview: false }
    );

    expect(fireEvent.click(screen.getByRole('link', { name: '上传附件' }))).toBe(false);
    expect(onOpenPreview).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: 'file',
        title: '上传附件',
        url: '/api/v1/uploads/upl-1/report.pdf',
        mimeType: 'application/pdf',
      }),
      { preview: false }
    );

    expect(
      fireEvent.click(screen.getByRole('link', { name: '无目录相对路径' }))
    ).toBe(false);
    expect(onOpenPreview).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: 'file',
        title: '无目录相对路径',
        url: 'docs/fallback.md',
        mimeType: 'text/markdown',
      }),
      { preview: false }
    );
  });

  it('skips JSON.parse on payloads > 128 KB and clips display to 16,000 chars', () => {
    const hugeJson = JSON.stringify({
      data: 'x'.repeat(MAX_PRETTY_PRINT_PAYLOAD_CHARS + 1000),
    });
    const parseSpy = vi.spyOn(JSON, 'parse');
    try {
      const formatted = formatStructuredPayload(hugeJson);
      expect(parseSpy).not.toHaveBeenCalled();
      expect(formatted.length).toBeLessThan(16_100);
      expect(formatted).toContain('已截断显示');
    } finally {
      parseSpy.mockRestore();
    }
  });

  it('renders interrupted tool badge (已中断) instead of green 已完成 on cancelled messages', () => {
    const cancelledMessage: ChatMessage = {
      id: 'm-tool-cancelled',
      groupId: 'grp-1',
      seq: 20,
      opKey: 'op-20',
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
      text: '',
      parts: [
        {
          type: 'tool-call',
          toolCallId: 'tc-aborted',
          toolName: 'Bash',
          argsText: '{"command":"pnpm test"}',
          result: '已中断',
          isError: true,
        },
      ],
      attachments: [],
      createdAt: '2026-12-16T10:00:00.000Z',
      status: 'cancelled',
    };

    render(<ThreadHarness message={cancelledMessage} />);

    const card = screen.getByTestId('tool-call-card');
    expect(card.textContent).toContain('已中断');
    expect(card.textContent).not.toContain('已完成');
  });

  it('auto-collapses ReasoningBlock when status transitions from running to complete unless user toggled it', () => {
    const { rerender } = render(
      <ReasoningBlock
        type="reasoning"
        text="正在分析依赖图"
        status={{ type: 'running' }}
      />
    );
    const toggleBtn = screen.getByRole('button');
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');

    rerender(
      <ReasoningBlock
        type="reasoning"
        text="正在分析依赖图"
        status={{ type: 'complete' }}
      />
    );
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');

    // If user explicitly toggled open during running, preserve user choice on completion
    cleanup();
    const { rerender: rerenderManual } = render(
      <ReasoningBlock
        type="reasoning"
        text="手动展开的推理"
        status={{ type: 'running' }}
      />
    );
    const manualBtn = screen.getByRole('button');
    fireEvent.click(manualBtn); // collapse
    fireEvent.click(manualBtn); // explicitly re-open
    expect(manualBtn.getAttribute('aria-expanded')).toBe('true');

    rerenderManual(
      <ReasoningBlock
        type="reasoning"
        text="手动展开的推理"
        status={{ type: 'complete' }}
      />
    );
    expect(manualBtn.getAttribute('aria-expanded')).toBe('true');
  });
});
