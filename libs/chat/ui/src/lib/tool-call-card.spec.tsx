import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from '@assistant-ui/react';
import type {
  ChatMessage,
  HumanSender,
  PreviewItem,
} from '@chatbot/shared-util-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatThread } from './chat-thread';
import { buildCodePreviewItem } from './markdown-text';
import { buildMessageCustomMetadata } from './message-metadata';
import { PreviewProvider } from './preview';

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
  onOpenPreview,
}: {
  readonly message: ChatMessage;
  readonly currentUser?: HumanSender;
  readonly onOpenPreview?: (item: PreviewItem) => void;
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

  const thread = (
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

    expect(screen.getAllByTestId('tool-call-card')).toHaveLength(2);
    expect(screen.queryByText('文件变更')).toBeNull();
    expect(screen.queryByText(/个文件变更/)).toBeNull();
    expect(document.querySelector('[data-slot="file-tree"]')).toBeNull();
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
});
