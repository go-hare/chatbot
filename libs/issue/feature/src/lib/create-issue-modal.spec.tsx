import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type {
  DesktopBridge,
  DesktopDaemonBridge,
  ManagedDaemonStatus,
  SelectDaemonWorkdirResult,
} from '@chatbot/shared-util-desktop';
import type {
  AgentSender,
  IssueStatusEntry,
  WorkspaceMember,
} from '@chatbot/shared-util-domain';
import { CreateIssueModal } from './create-issue-modal';

const FIXTURE_TIMESTAMP = '2026-12-12T00:00:00.000Z';

const FIXTURE_STATUSES: readonly IssueStatusEntry[] = [
  {
    id: 'st-todo',
    workspaceId: 'ws-core',
    key: 'todo',
    name: '待处理',
    category: 'unstarted',
    color: '#5b47c9',
    icon: 'circle',
    isSystem: true,
    position: 0,
    createdAt: FIXTURE_TIMESTAMP,
    updatedAt: FIXTURE_TIMESTAMP,
  },
];

const FIXTURE_MEMBERS: readonly WorkspaceMember[] = [
  {
    id: 'wm-self',
    workspaceId: 'ws-core',
    userId: 'human-self',
    name: '林远',
    role: 'owner',
    createdAt: FIXTURE_TIMESTAMP,
  },
];

const FIXTURE_AGENTS: readonly AgentSender[] = [
  {
    kind: 'agent',
    id: 'agent-claude',
    workspaceId: 'ws-core',
    ownerId: 'human-self',
    name: 'Claude 架构师',
    platform: 'claude',
    badge: 'Claude',
    wakeState: 'online',
  },
  {
    kind: 'agent',
    id: 'agent-codex',
    workspaceId: 'ws-core',
    ownerId: 'human-self',
    name: 'Codex 工程师',
    platform: 'codex',
    badge: 'Codex',
    wakeState: 'online',
  },
  {
    kind: 'agent',
    id: 'agent-gemini',
    workspaceId: 'ws-core',
    ownerId: 'human-self',
    name: 'Gemini 审校',
    platform: 'gemini',
    badge: 'Gemini',
    wakeState: 'online',
  },
];

function createDaemonStatus(
  overrides: Partial<ManagedDaemonStatus> = {}
): ManagedDaemonStatus {
  return {
    state: 'running',
    binaryPath: '/Applications/ChatBot.app/Contents/Resources/bin/chatbot-daemon',
    binaryFound: true,
    configPath: '/Users/demo/.chatbot/daemon.json',
    configured: true,
    serverUrl: 'http://127.0.0.1:7900',
    ownerUserId: 'human-self',
    pid: 1234,
    workdir: '/Users/demo/ChatBotWorkspace',
    lastError: null,
    recentLogs: [],
    detectedClis: ['claude'],
    ...overrides,
  };
}

function installDesktopBridge(options?: {
  readonly workdir?: string;
  readonly pickWorkdir?: (
    defaultPath?: string
  ) => Promise<SelectDaemonWorkdirResult>;
}) {
  const status = createDaemonStatus(
    options?.workdir !== undefined ? { workdir: options.workdir } : {}
  );
  const pickWorkdirMock = vi.fn(
    options?.pickWorkdir ??
      (async () => ({
        canceled: true,
        workdir: null,
      }))
  );
  const daemon: DesktopDaemonBridge = {
    getStatus: vi.fn().mockResolvedValue(status),
    configureAndStart: vi.fn().mockResolvedValue(status),
    start: vi.fn().mockResolvedValue(status),
    stop: vi.fn().mockResolvedValue(status),
    restart: vi.fn().mockResolvedValue(status),
    probe: vi.fn().mockResolvedValue(['claude']),
    syncAccount: vi.fn().mockResolvedValue(status),
    pickWorkdir: pickWorkdirMock,
    onStatusChange: vi.fn(() => () => undefined),
  };

  const bridge: DesktopBridge = {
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
    copyText: vi.fn().mockResolvedValue(true),
    requestLocalAgentConsent: vi.fn().mockResolvedValue({ granted: true }),
    openExternal: vi.fn().mockResolvedValue(true),
    daemon,
  };

  window.chatbotDesktop = bridge;
  return { daemon, pickWorkdirMock };
}

describe('CreateIssueModal', () => {
  afterEach(() => {
    cleanup();
    delete window.chatbotDesktop;
    vi.restoreAllMocks();
  });

  it('submits typed custom workdir via onCreateIssue, supports clearing it, and hides desktop folder picker on web', async () => {
    const onCreateIssue = vi.fn().mockResolvedValue(undefined);
    const onOpenChange = vi.fn();

    render(
      <CreateIssueModal
        isOpen
        onOpenChange={onOpenChange}
        statuses={FIXTURE_STATUSES}
        members={FIXTURE_MEMBERS}
        availableAgents={FIXTURE_AGENTS}
        onCreateIssue={onCreateIssue}
      />
    );

    const workdirInput = screen.getByLabelText('执行目录（可选）');
    expect(workdirInput).toHaveAttribute(
      'placeholder',
      '留空则使用本机 Daemon 默认工作目录'
    );
    expect(screen.queryByRole('button', { name: '选择目录' })).toBeNull();

    fireEvent.change(screen.getByLabelText('任务标题'), {
      target: { value: '自定义目录任务' },
    });
    fireEvent.change(workdirInput, {
      target: { value: '  /Users/dev/repos/chatbot  ' },
    });

    const clearButton = screen.getByRole('button', { name: '清除执行目录' });
    fireEvent.click(clearButton);
    expect(workdirInput).toHaveValue('');

    fireEvent.change(workdirInput, {
      target: { value: '  /Users/dev/repos/chatbot  ' },
    });
    fireEvent.click(screen.getByRole('button', { name: '创建任务' }));

    await waitFor(() => {
      expect(onCreateIssue).toHaveBeenCalledWith({
        title: '自定义目录任务',
        description: '',
        status: 'todo',
        priority: 'medium',
        assigneeIds: [],
        workdir: '/Users/dev/repos/chatbot',
      });
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(workdirInput).toHaveValue('');
  });

  it('populates default daemon workdir hint, fills workdir via desktop pickWorkdir, and surfaces unsafe-path errors without overwriting input', async () => {
    const onCreateIssue = vi.fn().mockResolvedValue(undefined);
    const onOpenChange = vi.fn();

    const { pickWorkdirMock } = installDesktopBridge({
      workdir: '/Users/demo/default-workspace',
      pickWorkdir: async () => ({
        canceled: false,
        workdir: '/Users/demo/repos/frontend-app',
      }),
    });

    render(
      <CreateIssueModal
        isOpen
        onOpenChange={onOpenChange}
        statuses={FIXTURE_STATUSES}
        members={FIXTURE_MEMBERS}
        availableAgents={FIXTURE_AGENTS}
        onCreateIssue={onCreateIssue}
      />
    );

    const workdirInput = screen.getByLabelText('执行目录（可选）');
    await waitFor(() => {
      expect(workdirInput).toHaveAttribute(
        'placeholder',
        '默认：/Users/demo/default-workspace'
      );
    });

    const pickButton = screen.getByRole('button', { name: '选择目录' });
    fireEvent.click(pickButton);

    await waitFor(() => {
      expect(workdirInput).toHaveValue('/Users/demo/repos/frontend-app');
    });
    expect(pickWorkdirMock).toHaveBeenCalledWith(
      '/Users/demo/default-workspace'
    );

    pickWorkdirMock.mockResolvedValueOnce({
      canceled: false,
      workdir: null,
      error: '不能选择系统根目录或敏感目录作为工作目录',
    });

    fireEvent.click(pickButton);

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        '不能选择系统根目录或敏感目录作为工作目录'
      );
    });
    expect(pickWorkdirMock).toHaveBeenLastCalledWith(
      '/Users/demo/repos/frontend-app'
    );
    expect(workdirInput).toHaveValue('/Users/demo/repos/frontend-app');

    fireEvent.change(screen.getByLabelText('任务标题'), {
      target: { value: '桌面目录选择任务' },
    });
    fireEvent.click(screen.getByRole('button', { name: '创建任务' }));

    await waitFor(() => {
      expect(onCreateIssue).toHaveBeenCalledWith({
        title: '桌面目录选择任务',
        description: '',
        status: 'todo',
        priority: 'medium',
        assigneeIds: [],
        workdir: '/Users/demo/repos/frontend-app',
      });
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('defaults 2+ selected agents to pair mode in selection order, shows role badges, and swaps doer/checker cleanly', async () => {
    const onCreateIssue = vi.fn().mockResolvedValue(undefined);

    render(
      <CreateIssueModal
        isOpen
        onOpenChange={vi.fn()}
        statuses={FIXTURE_STATUSES}
        members={FIXTURE_MEMBERS}
        availableAgents={FIXTURE_AGENTS}
        onCreateIssue={onCreateIssue}
      />
    );

    fireEvent.change(screen.getByLabelText('任务标题'), {
      target: { value: '双 Agent 做审联调' },
    });

    // Click Codex first, then Claude, to verify selection order (not list order) drives Doer -> Checker
    fireEvent.click(screen.getByRole('button', { name: /Codex 工程师/ }));
    expect(screen.queryByTestId('issue-collab-summary')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Claude 架构师/ }));

    expect(
      screen.getByRole('button', { name: /做审配合/ })
    ).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('agent-role-badge-agent-codex')).toHaveTextContent(
      '执行'
    );
    expect(
      screen.getByTestId('agent-role-badge-agent-claude')
    ).toHaveTextContent('审查');
    expect(screen.getByTestId('issue-collab-summary')).toHaveTextContent(
      '由 Codex 工程师 执行，完成后自动交由 Claude 架构师 审查'
    );

    // Adding a 3rd agent shows 待命 badge on it without changing Doer/Checker
    fireEvent.click(screen.getByRole('button', { name: /Gemini 审校/ }));
    expect(
      screen.getByTestId('agent-role-badge-agent-gemini')
    ).toHaveTextContent('待命');

    // Swapping Doer and Checker flips badges, summary, and submitted payload
    fireEvent.click(screen.getByRole('button', { name: '互换执行/审查' }));
    expect(
      screen.getByTestId('agent-role-badge-agent-claude')
    ).toHaveTextContent('执行');
    expect(screen.getByTestId('agent-role-badge-agent-codex')).toHaveTextContent(
      '审查'
    );
    expect(screen.getByTestId('issue-collab-summary')).toHaveTextContent(
      '由 Claude 架构师 执行，完成后自动交由 Codex 工程师 审查'
    );

    fireEvent.click(screen.getByRole('button', { name: '创建任务' }));

    await waitFor(() => {
      expect(onCreateIssue).toHaveBeenCalledWith({
        title: '双 Agent 做审联调',
        description: '',
        status: 'todo',
        priority: 'medium',
        assigneeIds: ['agent-claude', 'agent-codex', 'agent-gemini'],
        collab: {
          mode: 'pair',
          doerAgentId: 'agent-claude',
          checkerAgentId: 'agent-codex',
        },
      });
    });
  });

  it('preserves explicit collab mode switching (lead, none, only) and resets untouched auto-pair when dropping below 2 agents', async () => {
    const onCreateIssue = vi.fn().mockResolvedValue(undefined);

    render(
      <CreateIssueModal
        isOpen
        onOpenChange={vi.fn()}
        statuses={FIXTURE_STATUSES}
        members={FIXTURE_MEMBERS}
        availableAgents={FIXTURE_AGENTS}
        onCreateIssue={onCreateIssue}
      />
    );

    fireEvent.change(screen.getByLabelText('任务标题'), {
      target: { value: '显式协作模式切换' },
    });

    // Select human + 2 agents -> auto defaults to pair
    fireEvent.click(screen.getByRole('button', { name: /林远/ }));
    fireEvent.click(screen.getByRole('button', { name: /Claude 架构师/ }));
    fireEvent.click(screen.getByRole('button', { name: /Codex 工程师/ }));
    expect(
      screen.getByRole('button', { name: /做审配合/ })
    ).toHaveAttribute('aria-pressed', 'true');

    // Dropping back to 1 agent while untouched resets to none
    fireEvent.click(screen.getByRole('button', { name: /Codex 工程师/ }));
    expect(
      screen.getByRole('button', { name: /自由协作/ })
    ).toHaveAttribute('aria-pressed', 'true');

    // Selecting 2nd agent again auto-defaults back to pair
    fireEvent.click(screen.getByRole('button', { name: /Codex 工程师/ }));
    expect(
      screen.getByRole('button', { name: /做审配合/ })
    ).toHaveAttribute('aria-pressed', 'true');

    // Switch explicitly to lead -> shows 主责 / 协作 badges
    fireEvent.click(screen.getByRole('button', { name: /管家派活/ }));
    expect(
      screen.getByTestId('agent-role-badge-agent-claude')
    ).toHaveTextContent('主责');
    expect(screen.getByTestId('agent-role-badge-agent-codex')).toHaveTextContent(
      '协作'
    );
    expect(screen.queryByRole('button', { name: '互换执行/审查' })).toBeNull();

    // Switch explicitly to none -> shows 默认响应 on 1st agent only
    fireEvent.click(screen.getByRole('button', { name: /自由协作/ }));
    expect(
      screen.getByTestId('agent-role-badge-agent-claude')
    ).toHaveTextContent('默认响应');
    expect(screen.queryByTestId('agent-role-badge-agent-codex')).toBeNull();

    // Switch explicitly to only -> hides auto-trigger badges and preserves across agent toggles
    fireEvent.click(screen.getByRole('button', { name: /点名触发/ }));
    expect(screen.queryByTestId('agent-role-badge-agent-claude')).toBeNull();
    expect(screen.queryByTestId('agent-role-badge-agent-codex')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Gemini 审校/ }));
    expect(
      screen.getByRole('button', { name: /点名触发/ })
    ).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: '创建任务' }));

    await waitFor(() => {
      expect(onCreateIssue).toHaveBeenCalledWith({
        title: '显式协作模式切换',
        description: '',
        status: 'todo',
        priority: 'medium',
        assigneeIds: ['human-self', 'agent-claude', 'agent-codex', 'agent-gemini'],
        collab: {
          mode: 'only',
        },
      });
    });
  });

  it('submits leadAgentId matching the first selected agent in lead mode', async () => {
    const onCreateIssue = vi.fn().mockResolvedValue(undefined);

    render(
      <CreateIssueModal
        isOpen
        onOpenChange={vi.fn()}
        statuses={FIXTURE_STATUSES}
        members={FIXTURE_MEMBERS}
        availableAgents={FIXTURE_AGENTS}
        onCreateIssue={onCreateIssue}
      />
    );

    fireEvent.change(screen.getByLabelText('任务标题'), {
      target: { value: '管家派活提交验证' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Codex 工程师/ }));
    fireEvent.click(screen.getByRole('button', { name: /Claude 架构师/ }));
    fireEvent.click(screen.getByRole('button', { name: /管家派活/ }));
    fireEvent.click(screen.getByRole('button', { name: '创建任务' }));

    await waitFor(() => {
      expect(onCreateIssue).toHaveBeenCalledWith({
        title: '管家派活提交验证',
        description: '',
        status: 'todo',
        priority: 'medium',
        assigneeIds: ['agent-codex', 'agent-claude'],
        collab: {
          mode: 'lead',
          leadAgentId: 'agent-codex',
        },
      });
    });
  });

  it('disables pair/lead with 1 human + 1 agent and hides agent collab section entirely for 2 humans + 0 agents', async () => {
    const onCreateIssue = vi.fn().mockResolvedValue(undefined);
    const twoHumans: readonly WorkspaceMember[] = [
      ...FIXTURE_MEMBERS,
      {
        id: 'wm-peer',
        workspaceId: 'ws-core',
        userId: 'human-peer',
        name: '苏明',
        role: 'member',
        createdAt: FIXTURE_TIMESTAMP,
      },
    ];

    render(
      <CreateIssueModal
        isOpen
        onOpenChange={vi.fn()}
        statuses={FIXTURE_STATUSES}
        members={twoHumans}
        availableAgents={FIXTURE_AGENTS}
        onCreateIssue={onCreateIssue}
      />
    );

    // 1 human + 1 agent: collab panel visible, pair & lead disabled with hint
    fireEvent.click(screen.getByRole('button', { name: /林远/ }));
    fireEvent.click(screen.getByRole('button', { name: /Claude 架构师/ }));

    expect(screen.getByText('任务群聊协作模式')).toBeInTheDocument();
    const pairButton = screen.getByRole('button', { name: /做审配合/ });
    const leadButton = screen.getByRole('button', { name: /管家派活/ });
    const freeButton = screen.getByRole('button', { name: /自由协作/ });
    const onlyButton = screen.getByRole('button', { name: /点名触发/ });

    expect(pairButton).toBeDisabled();
    expect(leadButton).toBeDisabled();
    expect(pairButton).toHaveTextContent('需至少选 2 位 Agent');
    expect(leadButton).toHaveTextContent('需至少选 2 位 Agent');
    expect(freeButton).toBeEnabled();
    expect(onlyButton).toBeEnabled();

    fireEvent.click(pairButton);
    fireEvent.click(leadButton);
    expect(freeButton).toHaveAttribute('aria-pressed', 'true');

    fireEvent.change(screen.getByLabelText('任务标题'), {
      target: { value: '一人一机任务' },
    });
    fireEvent.click(screen.getByRole('button', { name: '创建任务' }));

    await waitFor(() => {
      expect(onCreateIssue).toHaveBeenCalledWith({
        title: '一人一机任务',
        description: '',
        status: 'todo',
        priority: 'medium',
        assigneeIds: ['human-self', 'agent-claude'],
        collab: {
          mode: 'none',
        },
      });
    });

    // 2 humans + 0 agents: collab panel hidden and collab omitted on submit
    onCreateIssue.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /林远/ }));
    fireEvent.click(screen.getByRole('button', { name: /苏明/ }));

    expect(screen.queryByText('任务群聊协作模式')).toBeNull();

    fireEvent.change(screen.getByLabelText('任务标题'), {
      target: { value: '双人协作无 Agent' },
    });
    fireEvent.click(screen.getByRole('button', { name: '创建任务' }));

    await waitFor(() => {
      expect(onCreateIssue).toHaveBeenCalledWith({
        title: '双人协作无 Agent',
        description: '',
        status: 'todo',
        priority: 'medium',
        assigneeIds: ['human-self', 'human-peer'],
      });
    });
    expect(onCreateIssue.mock.calls[0]?.[0]).not.toHaveProperty('collab');
  });

  it('coerces explicitly touched pair or lead mode back to none when unselecting below 2 agents', async () => {
    const onCreateIssue = vi.fn().mockResolvedValue(undefined);

    render(
      <CreateIssueModal
        isOpen
        onOpenChange={vi.fn()}
        statuses={FIXTURE_STATUSES}
        members={FIXTURE_MEMBERS}
        availableAgents={FIXTURE_AGENTS}
        onCreateIssue={onCreateIssue}
      />
    );

    fireEvent.change(screen.getByLabelText('任务标题'), {
      target: { value: '降回单 Agent 强制回退' },
    });

    fireEvent.click(screen.getByRole('button', { name: /林远/ }));
    fireEvent.click(screen.getByRole('button', { name: /Claude 架构师/ }));
    fireEvent.click(screen.getByRole('button', { name: /Codex 工程师/ }));

    // Explicitly touch pair mode
    fireEvent.click(screen.getByRole('button', { name: /做审配合/ }));
    expect(screen.getByRole('button', { name: /做审配合/ })).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    // Unselect one agent -> drops to 1 human + 1 agent -> must coerce to none even though touched
    fireEvent.click(screen.getByRole('button', { name: /Codex 工程师/ }));
    expect(screen.getByRole('button', { name: /自由协作/ })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByRole('button', { name: /做审配合/ })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: '创建任务' }));

    await waitFor(() => {
      expect(onCreateIssue).toHaveBeenCalledWith({
        title: '降回单 Agent 强制回退',
        description: '',
        status: 'todo',
        priority: 'medium',
        assigneeIds: ['human-self', 'agent-claude'],
        collab: {
          mode: 'none',
        },
      });
    });
  });

  it('preserves in-progress status, selections, and collabMode when availableAgents changes while open, and prunes only disappeared agents', async () => {
    const onCreateIssue = vi.fn().mockResolvedValue(undefined);
    const multiStatuses: readonly IssueStatusEntry[] = [
      ...FIXTURE_STATUSES,
      {
        id: 'st-in-progress',
        workspaceId: 'ws-core',
        key: 'in_progress',
        name: '进行中',
        category: 'started',
        color: '#2563eb',
        icon: 'half',
        isSystem: true,
        position: 1,
        createdAt: FIXTURE_TIMESTAMP,
        updatedAt: FIXTURE_TIMESTAMP,
      },
    ];
    const extraAgent: AgentSender = {
      kind: 'agent',
      id: 'agent-extra',
      workspaceId: 'ws-core',
      ownerId: 'human-self',
      name: '新加入 Agent',
      platform: 'claude',
      badge: 'Claude',
      wakeState: 'online',
    };

    const { rerender } = render(
      <CreateIssueModal
        isOpen
        onOpenChange={vi.fn()}
        statuses={multiStatuses}
        members={FIXTURE_MEMBERS}
        availableAgents={FIXTURE_AGENTS}
        onCreateIssue={onCreateIssue}
      />
    );

    fireEvent.change(screen.getByLabelText('任务标题'), {
      target: { value: 'SSE 变更保留表单' },
    });
    fireEvent.change(screen.getByLabelText('初始状态'), {
      target: { value: 'in_progress' },
    });
    fireEvent.click(screen.getByRole('button', { name: /林远/ }));
    fireEvent.click(screen.getByRole('button', { name: /Claude 架构师/ }));
    fireEvent.click(screen.getByRole('button', { name: /Codex 工程师/ }));
    fireEvent.click(screen.getByRole('button', { name: /管家派活/ }));

    // Simulate live SSE agent.updated adding another agent while modal stays open
    rerender(
      <CreateIssueModal
        isOpen
        onOpenChange={vi.fn()}
        statuses={multiStatuses}
        members={FIXTURE_MEMBERS}
        availableAgents={[...FIXTURE_AGENTS, extraAgent]}
        onCreateIssue={onCreateIssue}
      />
    );

    expect(screen.getByLabelText('初始状态')).toHaveValue('in_progress');
    expect(screen.getByRole('button', { name: /林远/ })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByRole('button', { name: /Claude 架构师/ })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByRole('button', { name: /Codex 工程师/ })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByRole('button', { name: /管家派活/ })).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    // Simulate SSE archiving one of the selected agents (agent-codex) while modal stays open:
    // prune only agent-codex, keep status & remaining selections, and coerce lead -> none
    rerender(
      <CreateIssueModal
        isOpen
        onOpenChange={vi.fn()}
        statuses={multiStatuses}
        members={FIXTURE_MEMBERS}
        availableAgents={FIXTURE_AGENTS.filter(
          (agent) => agent.id !== 'agent-codex'
        )}
        onCreateIssue={onCreateIssue}
      />
    );

    expect(screen.getByLabelText('初始状态')).toHaveValue('in_progress');
    expect(screen.getByRole('button', { name: /林远/ })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByRole('button', { name: /Claude 架构师/ })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByRole('button', { name: /自由协作/ })).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    fireEvent.click(screen.getByRole('button', { name: '创建任务' }));

    await waitFor(() => {
      expect(onCreateIssue).toHaveBeenCalledWith({
        title: 'SSE 变更保留表单',
        description: '',
        status: 'in_progress',
        priority: 'medium',
        assigneeIds: ['human-self', 'agent-claude'],
        collab: {
          mode: 'none',
        },
      });
    });
  });

  it('filters stale/unknown IDs and deduplicates defaultAssigneeIds on open without falsely enabling pair mode', async () => {
    const onCreateIssue = vi.fn().mockResolvedValue(undefined);

    render(
      <CreateIssueModal
        isOpen
        onOpenChange={vi.fn()}
        statuses={FIXTURE_STATUSES}
        members={FIXTURE_MEMBERS}
        availableAgents={FIXTURE_AGENTS}
        defaultAssigneeIds={[
          'ghost-deleted-agent',
          'agent-claude',
          'agent-claude',
          'unknown-member',
        ]}
        onCreateIssue={onCreateIssue}
      />
    );

    // Only 1 valid unique agent remains -> single-assignee chat, no pair mode
    expect(screen.getByTestId('issue-chat-mode-badge')).toHaveTextContent(
      '1 位成员 → 自动创建任务单聊'
    );
    expect(screen.queryByText('任务群聊协作模式')).toBeNull();
    expect(screen.getByRole('button', { name: /Claude 架构师/ })).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    fireEvent.change(screen.getByLabelText('任务标题'), {
      target: { value: '去重与过滤默认指派' },
    });
    fireEvent.click(screen.getByRole('button', { name: '创建任务' }));

    await waitFor(() => {
      expect(onCreateIssue).toHaveBeenCalledWith({
        title: '去重与过滤默认指派',
        description: '',
        status: 'todo',
        priority: 'medium',
        assigneeIds: ['agent-claude'],
      });
    });
    expect(onCreateIssue.mock.calls[0]?.[0]).not.toHaveProperty('collab');
  });

  it('expands the description editor with synced text, updates live counts, and submits the edited description', async () => {
    const onCreateIssue = vi.fn().mockResolvedValue(undefined);
    const onOpenChange = vi.fn();

    render(
      <CreateIssueModal
        isOpen
        onOpenChange={onOpenChange}
        statuses={FIXTURE_STATUSES}
        members={FIXTURE_MEMBERS}
        availableAgents={FIXTURE_AGENTS}
        onCreateIssue={onCreateIssue}
      />
    );

    const inlineDescription = screen.getByLabelText('任务描述（可选）');
    fireEvent.change(inlineDescription, {
      target: { value: '第一行目标' },
    });

    fireEvent.click(screen.getByRole('button', { name: '放大编辑任务描述' }));

    const expandedDialog = screen.getByRole('dialog', {
      name: '放大编辑任务描述',
    });
    expect(within(expandedDialog).getByText('5 字 · 1 行')).toBeInTheDocument();

    const expandedTextarea = within(expandedDialog).getByRole('textbox', {
      name: '任务描述',
    }) as HTMLTextAreaElement;
    expect(expandedTextarea).toHaveValue('第一行目标');
    expect(document.activeElement).toBe(expandedTextarea);
    expect(expandedTextarea.selectionStart).toBe(5);
    expect(expandedTextarea.selectionEnd).toBe(5);

    fireEvent.change(expandedTextarea, {
      target: { value: '第一行目标\n第二行验收标准' },
    });
    expect(within(expandedDialog).getByText('13 字 · 2 行')).toBeInTheDocument();

    fireEvent.click(within(expandedDialog).getByRole('button', { name: '完成' }));

    expect(
      screen.queryByRole('dialog', { name: '放大编辑任务描述' })
    ).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(screen.getByLabelText('任务描述（可选）')).toHaveValue(
      '第一行目标\n第二行验收标准'
    );

    fireEvent.change(screen.getByLabelText('任务标题'), {
      target: { value: '放大编辑描述提交' },
    });
    fireEvent.click(screen.getByRole('button', { name: '创建任务' }));

    await waitFor(() => {
      expect(onCreateIssue).toHaveBeenCalledWith({
        title: '放大编辑描述提交',
        description: '第一行目标\n第二行验收标准',
        status: 'todo',
        priority: 'medium',
        assigneeIds: [],
      });
    });
  });

  it('closes only the expanded description editor on Escape, Ctrl+Enter, Meta+Enter, and backdrop click while keeping CreateIssueModal open', () => {
    const onOpenChange = vi.fn();

    render(
      <CreateIssueModal
        isOpen
        onOpenChange={onOpenChange}
        statuses={FIXTURE_STATUSES}
        members={FIXTURE_MEMBERS}
        availableAgents={FIXTURE_AGENTS}
        onCreateIssue={vi.fn().mockResolvedValue(undefined)}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '放大编辑任务描述' }));
    let expandedDialog = screen.getByRole('dialog', {
      name: '放大编辑任务描述',
    });
    let expandedTextarea = within(expandedDialog).getByRole('textbox', {
      name: '任务描述',
    });
    fireEvent.change(expandedTextarea, {
      target: { value: '按 Esc 收起保留文本' },
    });

    fireEvent.keyDown(expandedTextarea, { key: 'Escape' });
    expect(
      screen.queryByRole('dialog', { name: '放大编辑任务描述' })
    ).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(screen.getByLabelText('任务描述（可选）')).toHaveValue(
      '按 Esc 收起保留文本'
    );

    fireEvent.click(screen.getByRole('button', { name: '放大编辑任务描述' }));
    expandedDialog = screen.getByRole('dialog', { name: '放大编辑任务描述' });
    expandedTextarea = within(expandedDialog).getByRole('textbox', {
      name: '任务描述',
    });
    fireEvent.change(expandedTextarea, {
      target: { value: '按 Ctrl+Enter 收起保留文本' },
    });

    fireEvent.keyDown(expandedTextarea, { key: 'Enter', ctrlKey: true });
    expect(
      screen.queryByRole('dialog', { name: '放大编辑任务描述' })
    ).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(screen.getByLabelText('任务描述（可选）')).toHaveValue(
      '按 Ctrl+Enter 收起保留文本'
    );

    fireEvent.click(screen.getByRole('button', { name: '放大编辑任务描述' }));
    expandedDialog = screen.getByRole('dialog', { name: '放大编辑任务描述' });
    expandedTextarea = within(expandedDialog).getByRole('textbox', {
      name: '任务描述',
    });
    fireEvent.change(expandedTextarea, {
      target: { value: '按 Cmd+Enter 收起保留文本' },
    });

    fireEvent.keyDown(expandedTextarea, { key: 'Enter', metaKey: true });
    expect(
      screen.queryByRole('dialog', { name: '放大编辑任务描述' })
    ).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(screen.getByLabelText('任务描述（可选）')).toHaveValue(
      '按 Cmd+Enter 收起保留文本'
    );

    fireEvent.click(screen.getByRole('button', { name: '放大编辑任务描述' }));
    expandedDialog = screen.getByRole('dialog', { name: '放大编辑任务描述' });
    const expandedBackdrop = expandedDialog.closest(
      '[data-slot="modal-backdrop"]'
    );
    expect(expandedBackdrop).not.toBeNull();
    fireEvent.mouseDown(expandedBackdrop as HTMLElement);
    fireEvent.mouseUp(expandedBackdrop as HTMLElement);
    fireEvent.click(expandedBackdrop as HTMLElement);

    expect(
      screen.queryByRole('dialog', { name: '放大编辑任务描述' })
    ).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(screen.getByLabelText('任务标题')).toBeInTheDocument();
  });
});
