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
import type {
  ChatMessage,
  HumanSender,
  MessageContentPart,
  PreviewItem,
} from '@chatbot/shared-util-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatThread } from '../chat-thread';
import { buildMessageCustomMetadata } from '../message-metadata';
import { PreviewProvider, type OpenPreviewOptions } from '../preview';
import {
  extractSubagentChildParts,
  formatSubagentResultText,
  isSubagentToolName,
  parseSubagentMeta,
  resolveSubagentFinalReport,
} from './subagent-card';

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

describe('SubagentCard and SubagentParallelGroup', () => {
  afterEach(() => {
    cleanup();
  });

  it('recognizes subagent tool names, parses metadata, and formats Anthropic block results', () => {
    expect(isSubagentToolName('Task')).toBe(true);
    expect(isSubagentToolName('Agent')).toBe(true);
    expect(isSubagentToolName('invoke_subagent')).toBe(true);
    expect(isSubagentToolName('subagent')).toBe(true);
    expect(isSubagentToolName('spawn_agent')).toBe(true);
    expect(isSubagentToolName('delegate')).toBe(true);
    expect(isSubagentToolName('mcp__pstack__invoke_subagent')).toBe(true);
    expect(isSubagentToolName('Read')).toBe(false);
    expect(isSubagentToolName('TaskCreate')).toBe(false);
    expect(isSubagentToolName('TaskList')).toBe(false);

    const parsedFromPrompt = parseSubagentMeta(
      'Task',
      undefined,
      JSON.stringify({
        subagent_type: 'Explore',
        model: 'claude-sonnet-4-6',
        prompt:
          '\nInspect the entire routing pipeline and summarize all authentication middleware entrypoints in detail\nSecond line',
      })
    );
    expect(parsedFromPrompt.role).toBe('Explore');
    expect(parsedFromPrompt.model).toBe('claude-sonnet-4-6');
    expect(parsedFromPrompt.title.length).toBeLessThanOrEqual(56);
    expect(parsedFromPrompt.title.endsWith('…')).toBe(true);

    expect(
      formatSubagentResultText(
        JSON.stringify([
          { type: 'text', text: '## 扫描完成' },
          { type: 'text', text: '共找到 3 处入口。' },
        ])
      )
    ).toBe('## 扫描完成\n\n共找到 3 处入口。');

    expect(formatSubagentResultText([{ type: 'text', text: 'OK' }])).toBe('OK');
    expect(formatSubagentResultText('"简单结果"')).toBe('简单结果');

    // resolveSubagentFinalReport replaces async launcher boilerplate with child text output
    const asyncSteps: readonly MessageContentPart[] = [
      { type: 'text', text: '开始计算…', parentCallId: 'tc-bg' },
      { type: 'text', text: '1 + 5 = 6', parentCallId: 'tc-bg' },
    ];
    expect(
      resolveSubagentFinalReport(
        asyncSteps,
        'Async agent launched successfully.\nagentId: bg-123'
      )
    ).toBe('1 + 5 = 6');
    expect(resolveSubagentFinalReport(asyncSteps, '')).toBe('1 + 5 = 6');
    expect(
      resolveSubagentFinalReport(
        [],
        'Async agent launched successfully.\nagentId: bg-123'
      )
    ).toBe('Async agent launched successfully.\nagentId: bg-123');
    expect(resolveSubagentFinalReport(asyncSteps, '常规最终汇报')).toBe(
      '常规最终汇报'
    );
  });

  it('renders a single Task subagent card, expands nested vertical timeline, and opens sidebar preview with steps and result', () => {
    const onOpenPreview =
      vi.fn<(item: PreviewItem, options?: OpenPreviewOptions) => void>();

    const childSteps: readonly MessageContentPart[] = [
      {
        type: 'reasoning',
        text: '先定位路由入口，再检查鉴权中间件。',
        parentCallId: 'tc-sub-1',
      },
      {
        type: 'tool-call',
        toolCallId: 'tc-child-read',
        toolName: 'Read',
        argsText: JSON.stringify({ file_path: 'apps/web/src/app/app.tsx' }),
        result: 'export function App() {}',
        parentCallId: 'tc-sub-1',
      },
      {
        type: 'tool-call',
        toolCallId: 'tc-child-grep',
        toolName: 'Grep',
        argsText: JSON.stringify({ pattern: 'CanvasPreviewSidebar' }),
        result: 'apps/web/src/app/app.tsx:563',
        parentCallId: 'tc-sub-1',
      },
    ];

    const message: ChatMessage = {
      id: 'm-sub-single',
      groupId: 'grp-sub',
      seq: 1,
      opKey: 'op-sub-1',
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
      text: '子代理已经完成核查。',
      parts: [
        {
          type: 'tool-call',
          toolCallId: 'tc-sub-1',
          toolName: 'Task',
          argsText: JSON.stringify({
            subagent_type: 'Explore',
            description: '核查侧边栏入口与挂载位置',
            model: 'claude-sonnet-4-6',
            prompt: '查找 CanvasPreviewSidebar 的挂载位置并汇总依赖。',
          }),
          result: JSON.stringify([
            {
              type: 'text',
              text: '已确认 `CanvasPreviewSidebar` 挂载于 `apps/web/src/app/app.tsx`。',
            },
          ]),
        },
        ...childSteps,
        { type: 'text', text: '子代理已经完成核查。' },
      ],
      attachments: [],
      createdAt: '2026-12-10T10:00:00.000Z',
      status: 'sent',
    };

    render(<ThreadHarness message={message} onOpenPreview={onOpenPreview} />);

    expect(screen.queryByTestId('subagent-parallel-group')).toBeNull();
    const card = screen.getByTestId('subagent-card');
    expect(card.textContent).toContain('Explore');
    expect(card.textContent).toContain('核查侧边栏入口与挂载位置');
    expect(card.textContent).toContain('3 步');
    expect(within(card).getByTestId('subagent-parent-avatar')).toBeTruthy();
    expect(card.querySelector('.lucide-bot')).toBeNull();

    // Expand inline nested vertical timeline
    const expandButton = card.querySelector('button') as HTMLButtonElement;
    fireEvent.click(expandButton);

    const timeline = card.querySelector('[data-slot="subagent-timeline"]');
    expect(timeline).toBeTruthy();
    expect(timeline?.textContent).toContain('Read');
    expect(timeline?.textContent).toContain('app.tsx');
    expect(timeline?.textContent).toContain('Grep');
    expect(timeline?.textContent).toContain('CanvasPreviewSidebar');
    expect(card.textContent).toContain(
      '已确认 `CanvasPreviewSidebar` 挂载于 `apps/web/src/app/app.tsx`。'
    );

    // Click 侧栏展开 button to open kind: 'subagent'
    const sidebarButton = within(card).getByRole('button', {
      name: '侧栏展开子代理',
    });
    fireEvent.click(sidebarButton);

    expect(onOpenPreview).toHaveBeenCalledWith(
      {
        kind: 'subagent',
        id: 'subagent-m-sub-single-tc-sub-1',
        title: '核查侧边栏入口与挂载位置',
        messageId: 'm-sub-single',
        groupId: 'grp-sub',
        toolCallId: 'tc-sub-1',
        role: 'Explore',
        agent: message.sender,
        model: 'claude-sonnet-4-6',
        prompt: '查找 CanvasPreviewSidebar 的挂载位置并汇总依赖。',
        status: 'completed',
        steps: extractSubagentChildParts(message.parts, 'tc-sub-1'),
        result: '已确认 `CanvasPreviewSidebar` 挂载于 `apps/web/src/app/app.tsx`。',
      },
      { preview: false }
    );
  });

  it('groups adjacent subagent calls in SubagentParallelGroup with live completion and running counts', async () => {
    const message: ChatMessage = {
      id: 'm-sub-parallel',
      groupId: 'grp-sub',
      seq: 2,
      opKey: 'op-sub-2',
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
          toolCallId: 'tc-par-1',
          toolName: 'Task',
          argsText: JSON.stringify({
            subagent_type: 'Explore',
            description: '分析后端协议',
            prompt: '检查后端协议字段',
          }),
          result: '后端字段已确认',
        },
        {
          type: 'tool-call',
          toolCallId: 'tc-par-1-read',
          toolName: 'Read',
          argsText: JSON.stringify({ file_path: 'backend/main.go' }),
          result: 'package main',
          parentCallId: 'tc-par-1',
        },
        {
          type: 'tool-call',
          toolCallId: 'tc-par-2',
          toolName: 'Agent',
          argsText: JSON.stringify({
            role: 'CodeReviewer',
            description: '审查前端状态同步',
            prompt: '审查前端 store 更新逻辑',
          }),
        },
        {
          type: 'tool-call',
          toolCallId: 'tc-par-2-grep',
          toolName: 'Grep',
          argsText: JSON.stringify({ pattern: 'messagesByGroup' }),
          parentCallId: 'tc-par-2',
        },
      ],
      attachments: [],
      createdAt: '2026-12-10T10:01:00.000Z',
      status: 'streaming',
    };

    render(<ThreadHarness message={message} />);

    const group = screen.getByTestId('subagent-parallel-group');
    expect(group.textContent).toContain('并行子代理 · 已完成 1/2');
    expect(group.textContent).toContain('正在运行 1/2');

    // Expanded by default so both subagent cards are visible immediately
    const cards = within(group).getAllByTestId('subagent-card');
    expect(cards).toHaveLength(2);
    expect(cards[0].textContent).toContain('分析后端协议');
    expect(cards[0].textContent).toContain('1 步');
    expect(cards[1].textContent).toContain('审查前端状态同步');
    expect(cards[1].textContent).toContain('正在执行 Grep · 第 1 步');

    // Collapsing the group hides the cards; clicking again restores them
    const groupToggle = group.querySelector('button') as HTMLButtonElement;
    expect(groupToggle.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(groupToggle);
    expect(groupToggle.getAttribute('aria-expanded')).toBe('false');
    await waitFor(() => {
      expect(within(group).queryAllByTestId('subagent-card')).toHaveLength(0);
    });
    fireEvent.click(groupToggle);
    expect(groupToggle.getAttribute('aria-expanded')).toBe('true');
    expect(within(group).getAllByTestId('subagent-card')).toHaveLength(2);
  });

  it('hides prompt, steps, result, and sidebar button when viewing a restricted agent as non-owner', () => {
    const onOpenPreview = vi.fn<(item: PreviewItem) => void>();

    const message: ChatMessage = {
      id: 'm-sub-restricted',
      groupId: 'grp-sub',
      seq: 3,
      opKey: 'op-sub-3',
      sender: {
        kind: 'agent',
        id: 'agent-other',
        ownerId: 'human-other',
        name: '他人的 Agent',
        platform: 'claude',
        badge: 'Claude',
        wakeState: 'online',
        toolDetailsVisibility: 'restricted',
      },
      text: '内部审计完成',
      parts: [
        {
          type: 'tool-call',
          toolCallId: 'tc-sec-sub',
          toolName: 'Task',
          argsText: JSON.stringify({
            subagent_type: 'Auditor',
            description: '内部权限审计',
            prompt: 'TOP_SECRET_PROMPT_TOKEN',
          }),
          result: 'SECRET_AUDIT_FINDING_999',
        },
        {
          type: 'tool-call',
          toolCallId: 'tc-sec-child',
          toolName: 'Read',
          argsText: JSON.stringify({ file_path: 'secrets/vault.key' }),
          result: 'PRIVATE_KEY_DATA',
          parentCallId: 'tc-sec-sub',
        },
        { type: 'text', text: '内部审计完成' },
      ],
      attachments: [],
      createdAt: '2026-12-10T10:02:00.000Z',
      status: 'sent',
    };

    render(<ThreadHarness message={message} onOpenPreview={onOpenPreview} />);

    const restricted = screen.getByTestId('subagent-card-restricted');
    expect(restricted.textContent).toContain('Auditor');
    expect(restricted.textContent).toContain('内部权限审计');
    expect(restricted.textContent).toContain('子代理明细仅归属人可见');
    expect(
      within(restricted).getByTestId('subagent-parent-avatar')
    ).toBeTruthy();
    expect(restricted.querySelector('.lucide-bot')).toBeNull();

    expect(restricted.textContent).not.toContain('TOP_SECRET_PROMPT_TOKEN');
    expect(restricted.textContent).not.toContain('SECRET_AUDIT_FINDING_999');
    expect(restricted.textContent).not.toContain('vault.key');
    expect(restricted.textContent).not.toContain('PRIVATE_KEY_DATA');
    expect(
      screen.queryByRole('button', { name: '侧栏展开子代理' })
    ).toBeNull();
    expect(screen.queryByTestId('subagent-card')).toBeNull();
  });

  it('falls back to Bot icon and omits agent from openPreview when sender is not an AgentSender', () => {
    const onOpenPreview =
      vi.fn<(item: PreviewItem, options?: OpenPreviewOptions) => void>();

    const message: ChatMessage = {
      id: 'm-sub-human-fallback',
      groupId: 'grp-sub',
      seq: 4,
      opKey: 'op-sub-4',
      sender: SELF_USER,
      text: '完成',
      parts: [
        {
          type: 'tool-call',
          toolCallId: 'tc-fallback-1',
          toolName: 'Task',
          argsText: JSON.stringify({
            subagent_type: 'Helper',
            description: '无 AgentSender 兜底检查',
          }),
          result: 'done',
        },
      ],
      attachments: [],
      createdAt: '2026-12-10T10:03:00.000Z',
      status: 'sent',
    };

    render(<ThreadHarness message={message} onOpenPreview={onOpenPreview} />);

    const card = screen.getByTestId('subagent-card');
    expect(within(card).queryByTestId('subagent-parent-avatar')).toBeNull();
    expect(card.querySelector('.lucide-bot')).toBeTruthy();

    fireEvent.click(
      within(card).getByRole('button', { name: '侧栏展开子代理' })
    );
    expect(onOpenPreview).toHaveBeenCalledWith(
      expect.not.objectContaining({ agent: expect.anything() }),
      { preview: false }
    );
  });
});
