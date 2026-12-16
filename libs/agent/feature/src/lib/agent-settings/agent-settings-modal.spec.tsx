import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetAgentStore, useAgentStore } from '@chatbot/agent-data-access';
import type {
  DesktopBridge,
  DesktopDaemonBridge,
  ManagedDaemonStatus,
  SelectDaemonWorkdirResult,
} from '@chatbot/shared-util-desktop';
import type { AgentSender } from '@chatbot/shared-util-domain';
import { parseCustomArgsInput } from './agent-all-settings-view';
import { AgentSettingsModal } from './agent-settings-modal';

function createDaemonStatus(
  overrides: Partial<ManagedDaemonStatus> = {}
): ManagedDaemonStatus {
  return {
    state: 'running',
    binaryPath: '/usr/local/bin/chatbot-daemon',
    binaryFound: true,
    configPath: '/Users/demo/.chatbot/daemon.json',
    configured: true,
    serverUrl: 'http://127.0.0.1:7900',
    ownerUserId: 'human-self',
    pid: 12345,
    workdir: '/Users/demo/default-workspace',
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

const CLAUDE_AGENT: AgentSender = {
  kind: 'agent',
  id: 'agent-claude',
  name: 'Claude',
  platform: 'claude',
  badge: 'Claude',
  wakeState: 'online',
  wakeMode: { kind: 'oncall' },
};

const DEEPSEEK_CHECKIN_AGENT: AgentSender = {
  kind: 'agent',
  id: 'agent-deepseek',
  name: 'DeepSeek 调研员',
  platform: 'deepseek',
  badge: 'DeepSeek',
  wakeState: 'fallback',
  wakeMode: { kind: 'checkin', intervalMinutes: 15 },
};

const PAUSED_AGENT: AgentSender = {
  kind: 'agent',
  id: 'agent-kimi',
  name: 'Kimi 助手',
  platform: 'kimi',
  badge: 'Kimi',
  wakeState: 'offline',
  wakeMode: { kind: 'paused' },
};

const GLM_AGENT: AgentSender = {
  kind: 'agent',
  id: 'agent-glm',
  name: 'GLM 助手',
  platform: 'glm',
  badge: 'GLM',
  wakeState: 'online',
  wakeMode: { kind: 'oncall' },
};

const INITIAL_AGENT_STORE_ACTIONS = {
  updateAgentConfig: useAgentStore.getState().updateAgentConfig,
  putAgentEnv: useAgentStore.getState().putAgentEnv,
  toggleAgentSkill: useAgentStore.getState().toggleAgentSkill,
  importAgentSkill: useAgentStore.getState().importAgentSkill,
  loadAvailableRuntimes: useAgentStore.getState().loadAvailableRuntimes,
};

describe('AgentSettingsModal', () => {
  afterEach(() => {
    delete window.chatbotDesktop;
    vi.useRealTimers();
    vi.restoreAllMocks();
    useAgentStore.setState(INITIAL_AGENT_STORE_ACTIONS);
    resetAgentStore();
  });

  it('renders centered header and read-only platform card without fake local platform switcher', () => {
    const { rerender } = render(
      <AgentSettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={CLAUDE_AGENT}
        groupCount={1}
        onOpenWakeModal={vi.fn()}
      />
    );

    expect(screen.getByRole('heading', { name: 'Claude' })).toBeTruthy();
    expect(screen.getByText('Claude Code · 在 1 个群里')).toBeTruthy();
    expect(screen.getByText('平台')).toBeTruthy();
    expect(screen.getByText('Claude Code')).toBeTruthy();
    expect(screen.getByText('克劳德·科德')).toBeTruthy();
    expect(screen.getByText('由运行时绑定')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '修改' })).toBeNull();

    rerender(
      <AgentSettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={GLM_AGENT}
        groupCount={2}
        onOpenWakeModal={vi.fn()}
      />
    );

    expect(screen.getByText('GLM · 在 2 个群里')).toBeTruthy();
    expect(screen.getByText('智谱清言')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '修改' })).toBeNull();
  });

  it('performs live daemon status probe on 测试叫醒 for online, stale-offline, paused, and error states without opening wake modal', async () => {
    const onOpenWakeModal = vi.fn();
    const loadRuntimesSpy = vi.fn().mockResolvedValue([
      {
        runtimeId: 'rt-claude-live',
        agentId: 'agent-claude',
        platform: 'claude',
        daemonId: 'daemon-macbook',
        online: true,
      },
    ]);
    useAgentStore.setState({ loadAvailableRuntimes: loadRuntimesSpy });

    const { rerender } = render(
      <AgentSettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={{ ...CLAUDE_AGENT, runtimeId: 'rt-claude-live' }}
        groupCount={3}
        onOpenWakeModal={onOpenWakeModal}
      />
    );

    expect(screen.getByText('随时待命')).toBeTruthy();
    expect(screen.getByText('刚刚来过')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '测试叫醒' }));
    expect(onOpenWakeModal).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(loadRuntimesSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('status')).toHaveTextContent(
        '运行时当前在线，随时待命'
      );
    });
    expect(screen.queryByText(/280ms/)).toBeNull();

    // Even if local wakeState says online, empty live daemon status must report offline alert
    loadRuntimesSpy.mockResolvedValueOnce([]);
    fireEvent.click(screen.getByRole('button', { name: '测试叫醒' }));
    await waitFor(() => {
      expect(loadRuntimesSpy).toHaveBeenCalledTimes(2);
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent(/离线/);
      expect(alert).toHaveTextContent(/本地守护进程/);
      expect(alert.className).toContain('text-danger');
    });

    // Offline + paused agent must honestly report unavailable with role="alert"
    loadRuntimesSpy.mockResolvedValueOnce([]);
    rerender(
      <AgentSettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={PAUSED_AGENT}
        groupCount={1}
        onOpenWakeModal={onOpenWakeModal}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '测试叫醒' }));
    await waitFor(() => {
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent(/离线|暂停/);
      expect(alert).toHaveTextContent(/本地守护进程/);
      expect(alert.className).toContain('text-danger');
    });
    expect(screen.queryByText(/280ms/)).toBeNull();

    // Network error during live probe reports failure alert
    loadRuntimesSpy.mockRejectedValueOnce(new Error('network down'));
    fireEvent.click(screen.getByRole('button', { name: '测试叫醒' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/检测运行时状态失败/);
    });

    fireEvent.click(screen.getByRole('button', { name: '状态' }));
    expect(onOpenWakeModal).toHaveBeenCalledWith(PAUSED_AGENT);
  });

  it('renders checkin and paused status pills for non-oncall agents', () => {
    const { rerender } = render(
      <AgentSettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={DEEPSEEK_CHECKIN_AGENT}
        groupCount={2}
        onOpenWakeModal={vi.fn()}
      />
    );

    expect(screen.getByText('定时巡检')).toBeTruthy();

    rerender(
      <AgentSettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={PAUSED_AGENT}
        groupCount={1}
        onOpenWakeModal={vi.fn()}
      />
    );

    expect(screen.getByText('已暂停')).toBeTruthy();
    expect(screen.getByText('月之暗面')).toBeTruthy();
  });

  it('hands off 身份卡 row, rebinds runtime on existing agent via 重新接入, and archives agent via 归档停用 Agent', async () => {
    const onOpenProfileCard = vi.fn();
    const onOpenChange = vi.fn();
    const onOpenRuntimes = vi.fn();

    const updateAgentConfigSpy = vi.fn().mockResolvedValue({
      ...CLAUDE_AGENT,
      runtimeId: 'rt-claude-2',
    });
    useAgentStore.getState().hydrateAgents([CLAUDE_AGENT]);
    useAgentStore.setState({
      updateAgentConfig: updateAgentConfigSpy,
      loadAvailableRuntimes: vi.fn().mockResolvedValue([
        {
          runtimeId: 'rt-claude-2',
          daemonId: 'macbook-pro',
          platform: 'claude',
          online: true,
        },
        {
          runtimeId: 'rt-codex-1',
          daemonId: 'macbook-pro',
          platform: 'codex',
          online: true,
        },
      ]),
    });

    render(
      <AgentSettingsModal
        isOpen={true}
        onOpenChange={onOpenChange}
        agent={CLAUDE_AGENT}
        groupCount={2}
        onOpenWakeModal={vi.fn()}
        onOpenProfileCard={onOpenProfileCard}
        onOpenRuntimes={onOpenRuntimes}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /身份卡/ }));
    expect(onOpenProfileCard).toHaveBeenCalledWith(CLAUDE_AGENT);

    // Clicking "重新接入" switches to AgentAllSettingsView to rebind runtimeId on the EXISTING agent
    fireEvent.click(screen.getByRole('button', { name: /重新接入/ }));
    expect(
      screen.getByRole('heading', { name: '我的全部 Agent 设置' })
    ).toBeTruthy();

    const runtimeSelect = await screen.findByLabelText('绑定运行时');
    expect(runtimeSelect).toBeTruthy();
    fireEvent.change(runtimeSelect, { target: { value: 'rt-claude-2' } });
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));

    await waitFor(() => {
      expect(updateAgentConfigSpy).toHaveBeenCalledWith(
        'agent-claude',
        expect.objectContaining({ runtimeId: 'rt-claude-2' })
      );
    });

    // Return to main screen and archive via 归档停用 Agent (no fake demo text!)
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    fireEvent.click(screen.getByRole('button', { name: /归档停用 Agent/ }));
    expect(
      screen.getByText(
        '归档后该 Agent 将从侧栏隐藏且不再响应群消息，可随时在空间设置中恢复'
      )
    ).toBeTruthy();
    expect(screen.queryByText(/当前处于演示环境/)).toBeNull();

    updateAgentConfigSpy.mockResolvedValueOnce({
      ...CLAUDE_AGENT,
      archivedAt: '2026-12-13T00:00:00.000Z',
    });
    fireEvent.click(screen.getByRole('button', { name: '确认归档' }));
    await waitFor(() => {
      expect(updateAgentConfigSpy).toHaveBeenCalledWith('agent-claude', {
        archived: true,
      });
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });
  });

  it('shows 去偏好设置 → 运行时 接入 action in AgentAllSettingsView when no matching online runtime exists', async () => {
    const onOpenRuntimes = vi.fn();
    useAgentStore.getState().hydrateAgents([CLAUDE_AGENT]);
    useAgentStore.setState({
      loadAvailableRuntimes: vi.fn().mockResolvedValue([]),
    });

    render(
      <AgentSettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={CLAUDE_AGENT}
        groupCount={1}
        onOpenWakeModal={vi.fn()}
        onOpenRuntimes={onOpenRuntimes}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /重新接入/ }));
    const openRuntimesBtn = await screen.findByRole('button', {
      name: '去偏好设置 → 运行时 接入',
    });
    fireEvent.click(openRuntimesBtn);
    expect(onOpenRuntimes).toHaveBeenCalledTimes(1);
  });

  it('drills into 技能与插件 view, syncs local skills, toggles enablement, and imports to workspace', async () => {
    const richClaude: AgentSender = {
      ...CLAUDE_AGENT,
      ownerId: 'human-self',
      skills: [
        {
          id: 'sk-1',
          key: 'nx-boundary-audit',
          name: 'Nx 模块边界审查',
          description: '扫描 Monorepo 依赖图',
          root: 'workspace',
          enabled: true,
        },
        {
          id: 'sk-2',
          key: 'pstack-verify',
          name: 'pstack 工程验证闭环',
          description: '核验功能交付状态',
          root: 'plugin',
          plugin: 'pstack',
          enabled: true,
        },
      ],
      runtimeSkills: [
        {
          id: 'sk-3',
          key: 'git-release-notes',
          name: '变更日志生成',
          description: '汇总发布说明',
          root: 'universal',
          enabled: true,
        },
      ],
      mcpConfigJson: '{"mcpServers":{"github":{"command":"npx"}}}',
    };

    useAgentStore.getState().hydrateAgents([richClaude]);

    render(
      <AgentSettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={richClaude}
        groupCount={2}
        currentUserId="human-self"
        onOpenWakeModal={vi.fn()}
      />
    );

    expect(screen.getByText('技能与插件')).toBeTruthy();
    expect(screen.getByText('2 个技能 · 1 个插件')).toBeTruthy();

    // Open secondary skills view
    fireEvent.click(screen.getByRole('button', { name: '技能与插件' }));
    expect(screen.getByRole('heading', { name: '技能与插件' })).toBeTruthy();
    expect(screen.getByText('Nx 模块边界审查')).toBeTruthy();
    expect(screen.getByText('pstack 工程验证闭环')).toBeTruthy();
    expect(screen.getByText('变更日志生成')).toBeTruthy();
    expect(screen.getByText(/已配置 1 个 MCP 服务：github/)).toBeTruthy();

    // Sync local skills
    fireEvent.click(screen.getByRole('button', { name: '同步本机技能' }));
    await waitFor(() => {
      expect(screen.getByText('已同步本机技能与插件清单')).toBeTruthy();
    });

    // Toggle a skill switch
    const toggleBtn = screen.getByRole('switch', {
      name: '切换技能 Nx 模块边界审查',
    });
    expect(toggleBtn).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(toggleBtn);
    await waitFor(() => {
      expect(toggleBtn).toHaveAttribute('aria-checked', 'false');
    });

    // Import non-workspace skill into workspace
    const importButtons = screen.getAllByRole('button', { name: '导入工作区' });
    fireEvent.click(importButtons[0]);
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(/已将「.*」导入工作区/);
    });

    // Back returns to main screen
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    expect(screen.getByRole('heading', { name: 'Claude' })).toBeTruthy();
  });

  it('opens secondary 我的全部 Agent 设置 hub via 设置 pill, switches between own agents, edits config & env, and persists to store', async () => {
    const ownClaude: AgentSender = {
      ...CLAUDE_AGENT,
      ownerId: 'human-self',
      instructions: '旧指令',
      model: 'claude-opus-4-6',
      thinkingLevel: 'high',
      maxConcurrentTasks: 3,
      permissionMode: 'public_to',
      toolDetailsVisibility: 'everyone',
    };
    const ownDeepSeek: AgentSender = {
      ...DEEPSEEK_CHECKIN_AGENT,
      ownerId: 'human-self',
      instructions: '调研助手指令',
      model: 'deepseek-r1',
      thinkingLevel: 'medium',
      maxConcurrentTasks: 2,
      permissionMode: 'private',
      toolDetailsVisibility: 'restricted',
    };
    const otherOwnerAgent: AgentSender = {
      kind: 'agent',
      id: 'agent-peer-other',
      ownerId: 'human-other',
      ownerName: '苏杭',
      name: '苏杭的外部 Agent',
      platform: 'glm',
      badge: 'GLM',
      wakeState: 'online',
    };

    useAgentStore
      .getState()
      .hydrateAgents([ownClaude, ownDeepSeek, otherOwnerAgent]);

    render(
      <AgentSettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={ownClaude}
        groupCount={2}
        currentUserId="human-self"
        onOpenWakeModal={vi.fn()}
      />
    );

    // Clicking the right 设置 button opens the multi-agent config hub without opening skills view
    fireEvent.click(screen.getByRole('button', { name: '设置' }));
    expect(
      screen.getByRole('heading', { name: '我的全部 Agent 设置' })
    ).toBeTruthy();

    // Own agents appear in switcher; other owner's agent is excluded
    expect(screen.getByRole('tab', { name: 'Claude' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'DeepSeek 调研员' })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: '苏杭的外部 Agent' })).toBeNull();

    // Edit instructions, model, thinking level, MCP, and permissions for Claude
    fireEvent.change(screen.getByLabelText('系统指令'), {
      target: { value: '严格执行模块边界与行为测试' },
    });
    fireEvent.change(screen.getByLabelText('模型'), {
      target: { value: 'claude-sonnet-4-6' },
    });
    fireEvent.change(screen.getByLabelText('思考深度'), {
      target: { value: 'xhigh' },
    });
    fireEvent.change(screen.getByLabelText('MCP 配置'), {
      target: { value: '{"mcpServers":{"fs":{"command":"npx"}}}' },
    });
    fireEvent.click(screen.getByRole('button', { name: '仅自己可触发' }));
    fireEvent.click(screen.getByRole('button', { name: '仅归属人可见' }));

    // Add and save env variable
    fireEvent.click(screen.getByRole('button', { name: '新增变量' }));
    fireEvent.change(screen.getByLabelText('环境变量名'), {
      target: { value: 'ANTHROPIC_API_KEY' },
    });
    fireEvent.change(screen.getByLabelText('环境变量值'), {
      target: { value: 'sk-test-123' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存环境变量' }));
    await waitFor(() => {
      expect(screen.getByText('已保存 1 项环境变量')).toBeTruthy();
    });

    // Save main config
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => {
      expect(screen.getByText('已保存 Claude 的配置')).toBeTruthy();
    });

    const updated = useAgentStore
      .getState()
      .availableAgents.find((a) => a.id === 'agent-claude');
    expect(updated?.instructions).toBe('严格执行模块边界与行为测试');
    expect(updated?.model).toBe('claude-sonnet-4-6');
    expect(updated?.thinkingLevel).toBe('xhigh');
    expect(updated?.permissionMode).toBe('private');
    expect(updated?.toolDetailsVisibility).toBe('restricted');

    // Switch to another own agent inside the same modal
    fireEvent.click(screen.getByRole('tab', { name: 'DeepSeek 调研员' }));
    await waitFor(() => {
      expect(screen.getByLabelText('系统指令')).toHaveValue('调研助手指令');
      expect(screen.getByLabelText('模型')).toHaveValue('deepseek-r1');
    });

    // Clearing thinkingLevel back to 默认 ("") clears previously saved thinkingLevel
    fireEvent.change(screen.getByLabelText('思考深度'), {
      target: { value: '' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(
        '已保存 DeepSeek 调研员 的配置'
      );
    });
    const cleared = useAgentStore
      .getState()
      .availableAgents.find((a) => a.id === 'agent-deepseek');
    expect(cleared?.thinkingLevel).toBe('');
  });

  it('renders error notices with danger alert styling in AgentAllSettingsView and AgentSkillsView when actions fail', async () => {
    const richClaude: AgentSender = {
      ...CLAUDE_AGENT,
      ownerId: 'human-self',
      skills: [
        {
          id: 'sk-1',
          key: 'nx-boundary-audit',
          name: 'Nx 模块边界审查',
          description: '扫描 Monorepo 依赖图',
          root: 'workspace',
          enabled: true,
        },
        {
          id: 'sk-2',
          key: 'pstack-verify',
          name: 'pstack 工程验证闭环',
          description: '核验功能交付状态',
          root: 'plugin',
          plugin: 'pstack',
          enabled: true,
        },
      ],
    };

    useAgentStore.getState().hydrateAgents([richClaude]);
    useAgentStore.setState({
      updateAgentConfig: vi
        .fn()
        .mockRejectedValue(new Error('后端保存配置失败')),
      putAgentEnv: vi.fn().mockRejectedValue(new Error('环境变量写入拒绝')),
      toggleAgentSkill: vi.fn().mockRejectedValue(new Error('切换技能失败')),
      importAgentSkill: vi.fn().mockRejectedValue(new Error('导入技能失败')),
    });

    render(
      <AgentSettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={richClaude}
        groupCount={2}
        currentUserId="human-self"
        onOpenWakeModal={vi.fn()}
      />
    );

    // 1. AgentAllSettingsView error styling
    fireEvent.click(screen.getByRole('button', { name: '设置' }));
    fireEvent.click(screen.getByRole('button', { name: '保存环境变量' }));
    await waitFor(() => {
      const envAlert = screen.getByRole('alert');
      expect(envAlert).toHaveTextContent('环境变量写入拒绝');
      expect(envAlert.className).toContain('bg-danger-bg');
      expect(envAlert.className).toContain('text-danger');
    });

    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => {
      const alerts = screen.getAllByRole('alert');
      const saveAlert = alerts.find((el) =>
        el.textContent?.includes('后端保存配置失败')
      );
      expect(saveAlert).toBeTruthy();
      expect(saveAlert?.className).toContain('bg-danger-bg');
      expect(saveAlert?.className).toContain('text-danger');
    });

    // 2. AgentSkillsView toggle & import error alerts
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    fireEvent.click(screen.getByRole('button', { name: '技能与插件' }));

    fireEvent.click(
      screen.getByRole('switch', { name: '切换技能 Nx 模块边界审查' })
    );
    await waitFor(() => {
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent('切换技能失败');
      expect(alert.className).toContain('bg-danger-bg');
      expect(alert.className).toContain('text-danger');
    });

    const importButtons = screen.getAllByRole('button', { name: '导入工作区' });
    fireEvent.click(importButtons[0]);
    await waitFor(() => {
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent('导入技能失败');
      expect(alert.className).toContain('bg-danger-bg');
      expect(alert.className).toContain('text-danger');
    });
  });

  it('views, picks via desktop pickWorkdir, updates, and clears agent workdir in AgentAllSettingsView', async () => {
    const ownClaude: AgentSender = {
      ...CLAUDE_AGENT,
      ownerId: 'human-self',
      workdir: '/Users/demo/repos/existing-app',
    };
    const ownDeepSeek: AgentSender = {
      ...DEEPSEEK_CHECKIN_AGENT,
      ownerId: 'human-self',
    };

    const { pickWorkdirMock } = installDesktopBridge({
      workdir: '/Users/demo/default-workspace',
      pickWorkdir: async () => ({
        canceled: false,
        workdir: '/Users/demo/repos/next-app',
      }),
    });

    useAgentStore.getState().hydrateAgents([ownClaude, ownDeepSeek]);

    render(
      <AgentSettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={ownClaude}
        groupCount={2}
        currentUserId="human-self"
        onOpenWakeModal={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '设置' }));

    const workdirInput = screen.getByLabelText('执行目录（可选）');
    expect(workdirInput).toHaveValue('/Users/demo/repos/existing-app');
    await waitFor(() => {
      expect(workdirInput).toHaveAttribute(
        'placeholder',
        '默认：/Users/demo/default-workspace'
      );
    });

    // Desktop pickWorkdir updates input and preserves value on unsafe-path error
    const pickButton = screen.getByRole('button', { name: '选择目录' });
    fireEvent.click(pickButton);
    await waitFor(() => {
      expect(workdirInput).toHaveValue('/Users/demo/repos/next-app');
    });
    expect(pickWorkdirMock).toHaveBeenCalledWith(
      '/Users/demo/repos/existing-app'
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
    expect(workdirInput).toHaveValue('/Users/demo/repos/next-app');

    // Save persists the updated workdir
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(
        '已保存 Claude 的配置'
      );
    });
    expect(
      useAgentStore
        .getState()
        .availableAgents.find((a) => a.id === 'agent-claude')?.workdir
    ).toBe('/Users/demo/repos/next-app');

    // Switching agents syncs workdir state to the selected agent
    fireEvent.click(screen.getByRole('tab', { name: 'DeepSeek 调研员' }));
    await waitFor(() => {
      expect(workdirInput).toHaveValue('');
    });

    // Switch back to Claude, clear workdir, and save to persist clearing
    fireEvent.click(screen.getByRole('tab', { name: /Claude/ }));
    await waitFor(() => {
      expect(workdirInput).toHaveValue('/Users/demo/repos/next-app');
    });
    fireEvent.click(screen.getByRole('button', { name: '清除执行目录' }));
    expect(workdirInput).toHaveValue('');

    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(
        /已保存 Claude.* 的配置/
      );
    });
    expect(
      useAgentStore
        .getState()
        .availableAgents.find((a) => a.id === 'agent-claude')?.workdir
    ).toBeUndefined();
  });

  it('displays and edits agent workdir directly on the main AgentSettingsModal panel', async () => {
    const agentWithWorkdir: AgentSender = {
      ...CLAUDE_AGENT,
      runtimeId: 'daemon-win-pc:claude',
      workdir: 'D:\\work\\go\\magicclaw-mofang',
    };
    useAgentStore.setState({
      availableAgents: [agentWithWorkdir],
      updateAgentConfig: vi.fn().mockImplementation(async (agentId, patch) => {
        const nextWorkdir =
          patch.workdir && patch.workdir.trim().length > 0
            ? patch.workdir.trim()
            : undefined;
        const updated: AgentSender = {
          ...agentWithWorkdir,
          workdir: nextWorkdir,
        };
        useAgentStore.setState({ availableAgents: [updated] });
        return updated;
      }),
    });

    const { pickWorkdirMock } = installDesktopBridge({
      workdir: '/Users/demo/default-workspace',
      pickWorkdir: async () => ({
        canceled: false,
        workdir: 'D:\\work\\go\\next-project',
      }),
    });

    render(
      <AgentSettingsModal
        isOpen
        onOpenChange={vi.fn()}
        agent={agentWithWorkdir}
        groupCount={1}
        onOpenWakeModal={vi.fn()}
      />
    );

    expect(screen.getByText('daemon-win-pc:claude')).toBeInTheDocument();
    expect(screen.getByTestId('agent-main-workdir')).toHaveTextContent(
      'D:\\work\\go\\magicclaw-mofang'
    );

    fireEvent.click(screen.getByRole('button', { name: '更改目录' }));
    const input = screen.getByLabelText('Agent 执行目录');
    expect(input).toHaveValue('D:\\work\\go\\magicclaw-mofang');

    fireEvent.click(screen.getByRole('button', { name: '选择目录' }));
    await waitFor(() => {
      expect(pickWorkdirMock).toHaveBeenCalledWith(
        'D:\\work\\go\\magicclaw-mofang'
      );
      expect(input).toHaveValue('D:\\work\\go\\next-project');
    });

    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => {
      expect(screen.getByTestId('agent-main-workdir')).toHaveTextContent(
        'D:\\work\\go\\next-project'
      );
    });
  });

  it('hides agent workdir and runtimeId when viewed by a non-owner user', () => {
    const foreignAgent: AgentSender = {
      ...CLAUDE_AGENT,
      ownerId: 'human-other',
      runtimeId: 'daemon-other-pc:claude',
      workdir: '/Users/other/secret-project',
    };
    useAgentStore.setState({ availableAgents: [foreignAgent] });

    render(
      <AgentSettingsModal
        isOpen
        onOpenChange={vi.fn()}
        agent={foreignAgent}
        groupCount={1}
        currentUserId="human-self"
        onOpenWakeModal={vi.fn()}
      />
    );

    expect(screen.queryByTestId('agent-main-workdir')).toBeNull();
    expect(screen.queryByText('daemon-other-pc:claude')).toBeNull();
    expect(screen.queryByText('/Users/other/secret-project')).toBeNull();
    expect(screen.queryByRole('button', { name: '更改目录' })).toBeNull();
  });

  it('omits mcpConfigJson on save when mcpConfigRedacted is true and untouched, and preserves comma-delimited customArgs flags', async () => {
    const redactedClaude: AgentSender = {
      ...CLAUDE_AGENT,
      ownerId: 'human-self',
      instructions: '原指令',
      mcpConfigRedacted: true,
      customArgs: ['--allowedTools', 'Bash,Read'],
    };
    const updateAgentConfigSpy = vi
      .fn()
      .mockImplementation(async (_agentId, patch) => ({
        ...redactedClaude,
        ...patch,
      }));
    useAgentStore.getState().hydrateAgents([redactedClaude]);
    useAgentStore.setState({
      updateAgentConfig: updateAgentConfigSpy,
      loadAvailableRuntimes: vi.fn().mockResolvedValue([]),
    });

    render(
      <AgentSettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={redactedClaude}
        groupCount={1}
        currentUserId="human-self"
        onOpenWakeModal={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '设置' }));

    const mcpTextarea = screen.getByLabelText('MCP 配置');
    expect(mcpTextarea).toHaveValue('');
    expect(mcpTextarea).toHaveAttribute(
      'placeholder',
      '已保存 MCP 配置（脱敏隐藏）；不修改将保持原配置，输入新 JSON 将覆盖'
    );
    expect(
      screen.getByText(
        '已保存 MCP 配置（脱敏隐藏）；不修改将保持原配置，输入新 JSON 将覆盖'
      )
    ).toBeTruthy();

    // Verify customArgs input preserves comma-delimited flags and quoted tokens
    const customArgsInput = screen.getByLabelText('自定义参数');
    expect(customArgsInput).toHaveValue('--allowedTools Bash,Read');
    fireEvent.change(customArgsInput, {
      target: { value: '--allowedTools Bash,Read --prompt "hello world"' },
    });

    // Edit instructions and save WITHOUT touching MCP textarea -> mcpConfigJson MUST be omitted
    fireEvent.change(screen.getByLabelText('系统指令'), {
      target: { value: '更新后的指令' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));

    await waitFor(() => {
      expect(updateAgentConfigSpy).toHaveBeenCalledTimes(1);
    });
    const firstPatch = updateAgentConfigSpy.mock.calls[0]?.[1] as Record<
      string,
      unknown
    >;
    expect('mcpConfigJson' in firstPatch).toBe(false);
    expect(firstPatch['customArgs']).toEqual([
      '--allowedTools',
      'Bash,Read',
      '--prompt',
      'hello world',
    ]);

    // Explicitly editing MCP textarea marks it dirty and includes mcpConfigJson in payload
    fireEvent.change(mcpTextarea, {
      target: { value: '{"mcpServers":{"github":{"command":"npx"}}}' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));

    await waitFor(() => {
      expect(updateAgentConfigSpy).toHaveBeenCalledTimes(2);
    });
    const secondPatch = updateAgentConfigSpy.mock.calls[1]?.[1] as Record<
      string,
      unknown
    >;
    expect(secondPatch['mcpConfigJson']).toBe(
      '{"mcpServers":{"github":{"command":"npx"}}}'
    );

    // Unit-check parseCustomArgsInput edge cases directly
    expect(parseCustomArgsInput('--allowedTools Bash,Read,Edit')).toEqual([
      '--allowedTools',
      'Bash,Read,Edit',
    ]);
    expect(
      parseCustomArgsInput(`--tag='a, b' --msg "hello \\"world\\""`)
    ).toEqual(['--tag=a, b', '--msg', 'hello "world"']);
  });

  it('defaults maxConcurrentTasks fallback to 20 when unset on initial and switched agents', async () => {
    const claudeUnset: AgentSender = {
      ...CLAUDE_AGENT,
      ownerId: 'human-self',
    };
    const deepSeekUnset: AgentSender = {
      ...DEEPSEEK_CHECKIN_AGENT,
      ownerId: 'human-self',
    };

    useAgentStore.getState().hydrateAgents([claudeUnset, deepSeekUnset]);

    render(
      <AgentSettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={claudeUnset}
        groupCount={1}
        currentUserId="human-self"
        onOpenWakeModal={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '设置' }));
    const concurrencyInput = screen.getByLabelText('最大并发任务');
    expect(concurrencyInput).toHaveValue(20);

    fireEvent.click(screen.getByRole('tab', { name: 'DeepSeek 调研员' }));
    await waitFor(() => {
      expect(concurrencyInput).toHaveValue(20);
    });
  });
});
