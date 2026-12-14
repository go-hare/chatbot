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
  AgentSender,
  ChatMessage,
  HumanSender,
} from '@chatbot/shared-util-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OptionSelectionSubmitPayload } from '../chat-message-item';
import { ChatThread } from '../chat-thread';
import { buildMessageCustomMetadata } from '../message-metadata';
import {
  formatOptionListReplyText,
  inferReceiptFromReplyMessage,
  isOptionListToolName,
  isQuestionDraftValid,
  parseOptionListSchema,
} from './option-list-card';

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
  currentUser = SELF_USER,
  viewingAgent = null,
  onSubmitOptionSelection,
  findReplyMessageForSeq,
}: {
  readonly message: ChatMessage;
  readonly currentUser?: HumanSender;
  readonly viewingAgent?: AgentSender | null;
  readonly onSubmitOptionSelection?: (
    payload: OptionSelectionSubmitPayload
  ) => Promise<void>;
  readonly findReplyMessageForSeq?: (seq: number) => ChatMessage | undefined;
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

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ChatThread
        groupName="架构讨论群"
        currentUser={currentUser}
        viewingAgent={viewingAgent}
        members={[currentUser, message.sender]}
        thinkingAgents={[]}
        isRunning={message.status === 'streaming'}
        replyTarget={null}
        onClearReply={vi.fn()}
        onReplyMessage={vi.fn()}
        onRecallMessage={vi.fn()}
        onSubmitOptionSelection={onSubmitOptionSelection}
        findReplyMessageForSeq={findReplyMessageForSeq}
        pendingAttachments={[]}
        onAddFiles={vi.fn()}
        onRemoveAttachment={vi.fn()}
      />
    </AssistantRuntimeProvider>
  );
}

describe('OptionListCard and helpers', () => {
  afterEach(() => {
    cleanup();
  });

  it('matches option-list tool names, parses single/multi schemas, formats replies, and infers receipts', () => {
    expect(isOptionListToolName('chatbot_ask_options')).toBe(true);
    expect(isOptionListToolName('mcp__chatbot__chatbot_ask_options')).toBe(true);
    expect(isOptionListToolName('option_list')).toBe(true);
    expect(isOptionListToolName('tools:ask_options')).toBe(true);
    expect(isOptionListToolName('agent.ask_user_question')).toBe(true);
    expect(isOptionListToolName('AskUserQuestion')).toBe(true);
    expect(isOptionListToolName('ns/ask_question')).toBe(true);
    expect(isOptionListToolName('Read')).toBe(false);
    expect(isOptionListToolName('Task')).toBe(false);

    // Malformed or fewer than 2 options returns null
    expect(parseOptionListSchema(undefined, '{bad json')).toBeNull();
    expect(
      parseOptionListSchema(
        { question: '只有一个选项', options: [{ id: 'a', label: 'A' }] },
        ''
      )
    ).toBeNull();

    // Single-question schema with defaults
    const singleSchema = parseOptionListSchema(
      {
        question: '选择缓存方案',
        options: [
          {
            id: 'redis',
            label: 'Redis 集中缓存',
            description: '支持多实例共享',
            recommended: true,
          },
          { id: 'mem', label: '进程内 LRU' },
        ],
      },
      ''
    );
    expect(singleSchema).not.toBeNull();
    expect(singleSchema?.questions).toHaveLength(1);
    expect(singleSchema?.questions[0]?.selectionMode).toBe('single');
    expect(singleSchema?.questions[0]?.allowCustom).toBe(true);
    expect(singleSchema?.questions[0]?.minSelections).toBe(1);

    if (singleSchema) {
      expect(
        formatOptionListReplyText(
          singleSchema,
          [{ questionId: 'q-1', selectedIds: ['redis'], customText: '' }],
          'Claude 架构师'
        )
      ).toBe('@Claude 架构师 我选择：**Redis 集中缓存**');

      expect(
        formatOptionListReplyText(
          singleSchema,
          [
            {
              questionId: 'q-1',
              selectedIds: ['redis'],
              customText: 'TTL 设为 5 分钟',
            },
          ],
          'Claude 架构师'
        )
      ).toBe(
        '@Claude 架构师 我选择：**Redis 集中缓存**（补充：TTL 设为 5 分钟）'
      );

      expect(
        formatOptionListReplyText(
          singleSchema,
          [
            {
              questionId: 'q-1',
              selectedIds: [],
              customText: '使用 SQLite 缓存表',
            },
          ],
          'Claude 架构师'
        )
      ).toBe('@Claude 架构师 我的回答：使用 SQLite 缓存表');

      const receipt = inferReceiptFromReplyMessage(singleSchema, {
        id: 'm-reply',
        groupId: 'grp-1',
        seq: 11,
        opKey: 'op-11',
        sender: SELF_USER,
        text: '@Claude 架构师 我选择：**Redis 集中缓存**',
        replyToSeq: 10,
        attachments: [],
        createdAt: '2026-12-10T10:05:00.000Z',
        status: 'sent',
      });
      expect(receipt).toEqual({
        replyText: '@Claude 架构师 我选择：**Redis 集中缓存**',
        matchedOptionLabels: ['Redis 集中缓存'],
      });
    }
  });

  it('renders single-select card outside ProcessGroup, submits formatted @Agent reply, and transitions to receipt', async () => {
    const onSubmitOptionSelection = vi
      .fn<(payload: OptionSelectionSubmitPayload) => Promise<void>>()
      .mockResolvedValue(undefined);

    const message: ChatMessage = {
      id: 'msg-opt-single',
      groupId: 'grp-arch',
      seq: 10,
      opKey: 'op-opt-10',
      sender: AGENT_CLAUDE,
      text: '请确认缓存方案。',
      parts: [
        { type: 'reasoning', text: '正在对比两个缓存方案。' },
        {
          type: 'tool-call',
          toolCallId: 'tc-read-1',
          toolName: 'Read',
          argsText: JSON.stringify({ file_path: 'libs/cache/config.ts' }),
          result: 'export const ttl = 300;',
        },
        {
          type: 'tool-call',
          toolCallId: 'tc-opt-1',
          toolName: 'chatbot_ask_options',
          argsText: JSON.stringify({
            question: '选择缓存方案',
            options: [
              {
                id: 'redis',
                label: 'Redis 集中缓存',
                description: '支持多节点共享和持久化',
                recommended: true,
              },
              {
                id: 'lru',
                label: '本地内存 LRU',
                description: '零网络开销，适合单实例',
              },
            ],
          }),
          result: '{"status":"presented"}',
        },
        { type: 'text', text: '请确认缓存方案。' },
      ],
      attachments: [],
      createdAt: '2026-12-10T10:00:00.000Z',
      status: 'sent',
    };

    render(
      <ThreadHarness
        message={message}
        onSubmitOptionSelection={onSubmitOptionSelection}
      />
    );

    // Must render outside ProcessGroup
    const processGroup = screen.getByTestId('process-group');
    expect(within(processGroup).queryByTestId('option-list-card')).toBeNull();

    const card = screen.getByTestId('option-list-card');
    expect(card.textContent).toContain('选择缓存方案');
    expect(card.textContent).toContain('单选');
    expect(card.textContent).toContain('推荐');
    expect(card.textContent).toContain('支持多节点共享和持久化');

    const submitButton = within(card).getByRole('button', {
      name: '确认提交',
    }) as HTMLButtonElement;
    expect(submitButton.disabled).toBe(true);

    // Select recommended option and submit
    fireEvent.click(
      within(card).getByRole('radio', { name: /Redis 集中缓存/ })
    );
    expect(submitButton.disabled).toBe(false);

    fireEvent.click(submitButton);

    await waitFor(() => {
      expect(onSubmitOptionSelection).toHaveBeenCalledWith({
        message,
        toolCallId: 'tc-opt-1',
        formattedText: '@Claude 架构师 我选择：**Redis 集中缓存**',
      });
    });

    const receipt = await screen.findByTestId('option-list-receipt');
    expect(receipt.textContent).toContain('已选择');
    expect(receipt.textContent).toContain('Redis 集中缓存');
    expect(screen.queryByTestId('option-list-card')).toBeNull();
    expect(
      within(receipt).queryByRole('button', { name: /确认提交/ })
    ).toBeNull();
  });

  it('enforces minSelections and maxSelections in multi-select mode and supports custom input', async () => {
    const onSubmitOptionSelection = vi
      .fn<(payload: OptionSelectionSubmitPayload) => Promise<void>>()
      .mockResolvedValue(undefined);

    const message: ChatMessage = {
      id: 'msg-opt-multi',
      groupId: 'grp-arch',
      seq: 20,
      opKey: 'op-opt-20',
      sender: AGENT_CLAUDE,
      text: '',
      parts: [
        {
          type: 'tool-call',
          toolCallId: 'tc-opt-multi',
          toolName: 'option_list',
          argsText: JSON.stringify({
            question: '需要启用哪些监控能力？',
            selectionMode: 'multi',
            minSelections: 2,
            maxSelections: 2,
            allowCustom: true,
            options: [
              { id: 'metrics', label: '指标采集' },
              { id: 'tracing', label: '链路追踪' },
              { id: 'logs', label: '日志聚合' },
            ],
          }),
          result: '{"status":"presented"}',
        },
      ],
      attachments: [],
      createdAt: '2026-12-10T10:10:00.000Z',
      status: 'sent',
    };

    render(
      <ThreadHarness
        message={message}
        onSubmitOptionSelection={onSubmitOptionSelection}
      />
    );

    const card = screen.getByTestId('option-list-card');
    const metricsBox = within(card).getByRole('checkbox', {
      name: /指标采集/,
    }) as HTMLButtonElement;
    const tracingBox = within(card).getByRole('checkbox', {
      name: /链路追踪/,
    }) as HTMLButtonElement;
    const logsBox = within(card).getByRole('checkbox', {
      name: /日志聚合/,
    }) as HTMLButtonElement;
    const customBox = within(card).getByRole('checkbox', {
      name: /其他…/,
    }) as HTMLButtonElement;

    // 1 selection is below minSelections (2)
    fireEvent.click(metricsBox);
    const submitAfterOne = within(card).getByRole('button', {
      name: /确认提交/,
    }) as HTMLButtonElement;
    expect(submitAfterOne.disabled).toBe(true);

    // 2 selections meets minSelections and hits maxSelections (2)
    fireEvent.click(tracingBox);
    const submitAfterTwo = within(card).getByRole('button', {
      name: '确认提交 (2)',
    }) as HTMLButtonElement;
    expect(submitAfterTwo.disabled).toBe(false);

    // 3rd regular option AND custom option are blocked by maxSelections (2)
    expect(logsBox.disabled).toBe(true);
    expect(customBox.disabled).toBe(true);
    fireEvent.click(logsBox);
    expect(logsBox.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(customBox);
    expect(customBox.getAttribute('aria-checked')).toBe('false');

    // Direct validator rejects selectedIds + customSelected exceeding maxSelections
    expect(
      isQuestionDraftValid(
        {
          id: 'q-max',
          question: '最多选 2 项',
          selectionMode: 'multi',
          allowCustom: true,
          minSelections: 1,
          maxSelections: 2,
          options: [
            { id: 'metrics', label: '指标采集' },
            { id: 'tracing', label: '链路追踪' },
            { id: 'logs', label: '日志聚合' },
          ],
        },
        {
          selectedIds: ['metrics', 'tracing'],
          customSelected: true,
          customText: '优先接入 Prometheus',
        }
      )
    ).toBe(false);

    // Unselect 1 regular option so custom option counts as the 2nd selection within maxSelections
    fireEvent.click(tracingBox);
    expect(customBox.disabled).toBe(false);
    fireEvent.click(customBox);

    // With 1 regular + customSelected = 2 (maxSelections), other regular options are blocked
    expect(tracingBox.disabled).toBe(true);
    expect(logsBox.disabled).toBe(true);

    // Empty custom text does not yet satisfy minSelections (2)
    expect(
      (within(card).getByRole('button', { name: /确认提交/ }) as HTMLButtonElement)
        .disabled
    ).toBe(true);

    const customInput = within(card).getByPlaceholderText(
      '输入你的补充或自定义想法…'
    );
    fireEvent.change(customInput, { target: { value: '优先接入 Prometheus' } });

    fireEvent.click(
      within(card).getByRole('button', { name: '确认提交 (2)' })
    );

    await waitFor(() => {
      expect(onSubmitOptionSelection).toHaveBeenCalledWith({
        message,
        toolCallId: 'tc-opt-multi',
        formattedText:
          '@Claude 架构师 我选择：**指标采集**（补充：优先接入 Prometheus）',
      });
    });

    const receipt = await screen.findByTestId('option-list-receipt');
    expect(receipt.textContent).toContain('指标采集');
    expect(receipt.textContent).toContain('优先接入 Prometheus');
  });

  it('steps through a multi-question wizard and submits consolidated numbered answers', async () => {
    const onSubmitOptionSelection = vi
      .fn<(payload: OptionSelectionSubmitPayload) => Promise<void>>()
      .mockResolvedValue(undefined);

    const message: ChatMessage = {
      id: 'msg-opt-wizard',
      groupId: 'grp-arch',
      seq: 30,
      opKey: 'op-opt-30',
      sender: AGENT_CLAUDE,
      text: '',
      parts: [
        {
          type: 'tool-call',
          toolCallId: 'tc-opt-wizard',
          toolName: 'ask_user_question',
          argsText: JSON.stringify({
            questions: [
              {
                id: 'q-db',
                question: '主数据库选型',
                selectionMode: 'single',
                options: [
                  { id: 'pg', label: 'PostgreSQL', recommended: true },
                  { id: 'mysql', label: 'MySQL' },
                ],
              },
              {
                id: 'q-deploy',
                question: '部署环境',
                selectionMode: 'multi',
                options: [
                  { id: 'k8s', label: 'Kubernetes' },
                  { id: 'docker', label: 'Docker Compose' },
                  { id: 'bare', label: '裸机部署' },
                ],
              },
            ],
          }),
          result: '{"status":"presented"}',
        },
      ],
      attachments: [],
      createdAt: '2026-12-10T10:20:00.000Z',
      status: 'sent',
    };

    render(
      <ThreadHarness
        message={message}
        onSubmitOptionSelection={onSubmitOptionSelection}
      />
    );

    const card = screen.getByTestId('option-list-card');
    expect(card.textContent).toContain('主数据库选型');
    expect(within(card).getByRole('tab', { name: '1/2' })).toBeTruthy();
    expect(within(card).getByRole('tab', { name: '2/2' })).toBeTruthy();

    const nextButton = within(card).getByRole('button', {
      name: '下一题',
    }) as HTMLButtonElement;
    expect(nextButton.disabled).toBe(true);

    fireEvent.click(within(card).getByRole('radio', { name: /PostgreSQL/ }));
    expect(nextButton.disabled).toBe(false);
    fireEvent.click(nextButton);

    // Step 2
    expect(card.textContent).toContain('部署环境');
    const submitAllButton = within(card).getByRole('button', {
      name: '提交全部选择',
    }) as HTMLButtonElement;
    expect(submitAllButton.disabled).toBe(true);

    fireEvent.click(within(card).getByRole('checkbox', { name: /Kubernetes/ }));
    fireEvent.click(
      within(card).getByRole('checkbox', { name: /Docker Compose/ })
    );
    expect(submitAllButton.disabled).toBe(false);

    // Navigate back and forth via 上一题 / step tab
    fireEvent.click(within(card).getByRole('button', { name: '上一题' }));
    expect(card.textContent).toContain('主数据库选型');
    fireEvent.click(within(card).getByRole('tab', { name: '2/2' }));
    expect(card.textContent).toContain('部署环境');

    fireEvent.click(
      within(card).getByRole('button', { name: '提交全部选择' })
    );

    await waitFor(() => {
      expect(onSubmitOptionSelection).toHaveBeenCalledWith({
        message,
        toolCallId: 'tc-opt-wizard',
        formattedText:
          '@Claude 架构师 我的选择如下：\n1. 主数据库选型：**PostgreSQL**\n2. 部署环境：**Kubernetes**、**Docker Compose**',
      });
    });

    const receipt = await screen.findByTestId('option-list-receipt');
    expect(receipt.textContent).toContain('PostgreSQL');
    expect(receipt.textContent).toContain('Kubernetes');
    expect(receipt.textContent).toContain('Docker Compose');
  });

  it('renders directly in receipt state after reload when findReplyMessageForSeq matches a human reply', () => {
    const message: ChatMessage = {
      id: 'msg-opt-reload',
      groupId: 'grp-arch',
      seq: 40,
      opKey: 'op-opt-40',
      sender: AGENT_CLAUDE,
      text: '',
      parts: [
        {
          type: 'tool-call',
          toolCallId: 'tc-opt-reload',
          toolName: 'chatbot_ask_options',
          argsText: JSON.stringify({
            question: '选择前端打包方案',
            options: [
              { id: 'vite', label: 'Vite 6' },
              { id: 'rspack', label: 'Rspack' },
            ],
          }),
          result: '{"status":"presented"}',
        },
      ],
      attachments: [],
      createdAt: '2026-12-10T10:30:00.000Z',
      status: 'sent',
    };

    const existingReply: ChatMessage = {
      id: 'msg-opt-reload-reply',
      groupId: 'grp-arch',
      seq: 41,
      opKey: 'op-opt-41',
      sender: SELF_USER,
      text: '@Claude 架构师 我选择：**Vite 6**',
      replyToSeq: 40,
      attachments: [],
      createdAt: '2026-12-10T10:31:00.000Z',
      status: 'sent',
    };

    render(
      <ThreadHarness
        message={message}
        findReplyMessageForSeq={(seq) => (seq === 40 ? existingReply : undefined)}
      />
    );

    expect(screen.queryByTestId('option-list-card')).toBeNull();
    const receipt = screen.getByTestId('option-list-receipt');
    expect(receipt.textContent).toContain('已选择');
    expect(receipt.textContent).toContain('选择前端打包方案');
    expect(receipt.textContent).toContain('Vite 6');
    expect(within(receipt).queryByRole('button')).toBeNull();
  });

  it('renders read-only with hint when viewing from an agent perspective', () => {
    const onSubmitOptionSelection = vi.fn<
      (payload: OptionSelectionSubmitPayload) => Promise<void>
    >();

    const message: ChatMessage = {
      id: 'msg-opt-readonly',
      groupId: 'grp-arch',
      seq: 50,
      opKey: 'op-opt-50',
      sender: AGENT_CLAUDE,
      text: '',
      parts: [
        {
          type: 'tool-call',
          toolCallId: 'tc-opt-readonly',
          toolName: 'chatbot_ask_options',
          argsText: JSON.stringify({
            question: '选择发布窗口',
            options: [
              { id: 'am', label: '上午 10:00' },
              { id: 'pm', label: '下午 15:00' },
            ],
          }),
          result: '{"status":"presented"}',
        },
      ],
      attachments: [],
      createdAt: '2026-12-10T10:40:00.000Z',
      status: 'sent',
    };

    render(
      <ThreadHarness
        message={message}
        viewingAgent={AGENT_CLAUDE}
        onSubmitOptionSelection={onSubmitOptionSelection}
      />
    );

    const card = screen.getByTestId('option-list-card');
    expect(card.textContent).toContain('切换到「我」后可作答');

    const radio = within(card).getByRole('radio', {
      name: /上午 10:00/,
    }) as HTMLButtonElement;
    const submitButton = within(card).getByRole('button', {
      name: '确认提交',
    }) as HTMLButtonElement;
    expect(radio.disabled).toBe(true);
    expect(submitButton.disabled).toBe(true);

    fireEvent.click(radio);
    fireEvent.click(submitButton);
    expect(onSubmitOptionSelection).not.toHaveBeenCalled();
  });

  it('hides options when toolDetailsVisibility is restricted for non-owners and falls back safely on malformed args', () => {
    const restrictedMessage: ChatMessage = {
      id: 'msg-opt-restricted',
      groupId: 'grp-arch',
      seq: 60,
      opKey: 'op-opt-60',
      sender: {
        ...AGENT_CLAUDE,
        id: 'agent-other',
        ownerId: 'human-other',
        toolDetailsVisibility: 'restricted',
      },
      text: '',
      parts: [
        {
          type: 'tool-call',
          toolCallId: 'tc-opt-secret',
          toolName: 'chatbot_ask_options',
          argsText: JSON.stringify({
            question: 'SECRET_QUESTION_TITLE',
            options: [
              { id: 'a', label: 'SECRET_OPTION_A' },
              { id: 'b', label: 'SECRET_OPTION_B' },
            ],
          }),
          result: '{"status":"presented"}',
        },
      ],
      attachments: [],
      createdAt: '2026-12-10T10:50:00.000Z',
      status: 'sent',
    };

    render(<ThreadHarness message={restrictedMessage} />);

    const restricted = screen.getByTestId('option-list-card-restricted');
    expect(restricted.textContent).toContain('选项明细仅归属人可见');
    expect(restricted.textContent).not.toContain('SECRET_QUESTION_TITLE');
    expect(restricted.textContent).not.toContain('SECRET_OPTION_A');

    cleanup();

    // Malformed args when complete falls back to ToolCallCard
    const malformedMessage: ChatMessage = {
      id: 'msg-opt-malformed',
      groupId: 'grp-arch',
      seq: 61,
      opKey: 'op-opt-61',
      sender: AGENT_CLAUDE,
      text: '',
      parts: [
        {
          type: 'tool-call',
          toolCallId: 'tc-opt-bad',
          toolName: 'chatbot_ask_options',
          argsText: '{"invalid": true}',
          result: 'error',
        },
      ],
      attachments: [],
      createdAt: '2026-12-10T10:51:00.000Z',
      status: 'sent',
    };

    render(<ThreadHarness message={malformedMessage} />);
    expect(screen.queryByTestId('option-list-card')).toBeNull();
    expect(screen.getByTestId('tool-call-card')).toBeTruthy();
  });
});
