import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetAgentStore, useAgentStore } from '@chatbot/agent-data-access';
import type { AgentSender } from '@chatbot/shared-util-domain';
import { AgentSettingsModal } from './agent-settings-modal';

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

describe('AgentSettingsModal', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    resetAgentStore();
  });

  it('renders centered header, standalone platform card, and switches primary platform inline', () => {
    const onUpdateAgentPlatform = vi.fn();
    const { rerender } = render(
      <AgentSettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={CLAUDE_AGENT}
        groupCount={1}
        onOpenWakeModal={vi.fn()}
        onReconnectAgent={vi.fn()}
        onUpdateAgentPlatform={onUpdateAgentPlatform}
      />
    );

    expect(screen.getByRole('heading', { name: 'Claude' })).toBeTruthy();
    expect(screen.getByText('Claude Code · 在 1 个群里')).toBeTruthy();
    expect(screen.getByText('平台')).toBeTruthy();
    expect(screen.getByText('Claude Code')).toBeTruthy();
    expect(screen.getByText('克劳德·科德')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '修改' }));
    expect(screen.getByRole('group', { name: '选择 Agent 平台' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'DeepSeek' }));
    expect(onUpdateAgentPlatform).toHaveBeenCalledWith(
      'agent-claude',
      'deepseek',
      'DeepSeek'
    );
    expect(screen.queryByRole('group', { name: '选择 Agent 平台' })).toBeNull();

    rerender(
      <AgentSettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={{ ...CLAUDE_AGENT, platform: 'deepseek', badge: 'DeepSeek' }}
        groupCount={1}
        onOpenWakeModal={vi.fn()}
        onReconnectAgent={vi.fn()}
        onUpdateAgentPlatform={onUpdateAgentPlatform}
      />
    );

    expect(screen.getByText('DeepSeek · 在 1 个群里')).toBeTruthy();
    expect(screen.getByText('深度求索')).toBeTruthy();
  });

  it('expands 更多平台 drawer, selects secondary and 未列出 / 其他平台 options, auto-expands for secondary platforms, and cancels without changing', () => {
    const onUpdateAgentPlatform = vi.fn();
    const { rerender } = render(
      <AgentSettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={CLAUDE_AGENT}
        groupCount={2}
        onOpenWakeModal={vi.fn()}
        onReconnectAgent={vi.fn()}
        onUpdateAgentPlatform={onUpdateAgentPlatform}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '修改' }));
    expect(screen.queryByRole('button', { name: 'GLM' })).toBeNull();

    // Cancel closes without invoking callback
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('group', { name: '选择 Agent 平台' })).toBeNull();
    expect(onUpdateAgentPlatform).not.toHaveBeenCalled();

    // Expand 更多平台 drawer and pick GLM
    fireEvent.click(screen.getByRole('button', { name: '修改' }));
    fireEvent.click(screen.getByRole('button', { name: '更多平台' }));
    expect(screen.getByRole('button', { name: 'GLM' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Grok' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '豆包' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'MiniMax' })).toBeTruthy();
    expect(
      screen.getByRole('button', { name: '未列出 / 其他平台' })
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '未列出 / 其他平台' }));
    expect(onUpdateAgentPlatform).toHaveBeenCalledWith(
      'agent-claude',
      'other',
      'Agent'
    );

    // Secondary platform agent auto-expands 更多平台 when picker opens
    rerender(
      <AgentSettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={GLM_AGENT}
        groupCount={2}
        onOpenWakeModal={vi.fn()}
        onReconnectAgent={vi.fn()}
        onUpdateAgentPlatform={onUpdateAgentPlatform}
      />
    );

    expect(screen.getByText('智谱清言')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '修改' }));
    expect(screen.getByRole('button', { name: 'GLM' })).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'GLM' }).getAttribute('aria-pressed')
    ).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: '豆包' }));
    expect(onUpdateAgentPlatform).toHaveBeenCalledWith(
      'agent-glm',
      'doubao',
      '豆包'
    );
  });

  it('reports honest runtime status on 测试叫醒 for online and offline/paused agents without opening wake modal', () => {
    const onOpenWakeModal = vi.fn();

    const { rerender } = render(
      <AgentSettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={CLAUDE_AGENT}
        groupCount={3}
        onOpenWakeModal={onOpenWakeModal}
        onReconnectAgent={vi.fn()}
      />
    );

    expect(screen.getByText('随时待命')).toBeTruthy();
    expect(screen.getByText('刚刚来过')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '测试叫醒' }));
    expect(onOpenWakeModal).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent(
      '运行时当前在线，随时待命'
    );
    expect(screen.queryByText(/280ms/)).toBeNull();

    // Offline + paused agent must honestly report unavailable with role="alert"
    rerender(
      <AgentSettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={PAUSED_AGENT}
        groupCount={1}
        onOpenWakeModal={onOpenWakeModal}
        onReconnectAgent={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '测试叫醒' }));
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/离线|暂停/);
    expect(alert).toHaveTextContent(/本地守护进程/);
    expect(alert.className).toContain('text-danger');
    expect(screen.queryByText(/280ms/)).toBeNull();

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
        onReconnectAgent={vi.fn()}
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
        onReconnectAgent={vi.fn()}
      />
    );

    expect(screen.getByText('已暂停')).toBeTruthy();
    expect(screen.getByText('月之暗面')).toBeTruthy();
  });

  it('hands off 身份卡 row to onOpenProfileCard, triggers reconnect, and toggles delete notice', () => {
    const onOpenProfileCard = vi.fn();
    const onReconnectAgent = vi.fn();

    render(
      <AgentSettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        agent={CLAUDE_AGENT}
        groupCount={2}
        onOpenWakeModal={vi.fn()}
        onOpenProfileCard={onOpenProfileCard}
        onReconnectAgent={onReconnectAgent}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /身份卡/ }));
    expect(onOpenProfileCard).toHaveBeenCalledWith(CLAUDE_AGENT);

    fireEvent.click(screen.getByRole('button', { name: /重新接入/ }));
    expect(onReconnectAgent).toHaveBeenCalledWith(CLAUDE_AGENT);

    fireEvent.click(screen.getByRole('button', { name: /删除 agent/ }));
    expect(screen.getByText(/当前处于演示环境/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '知道了' }));
    expect(screen.queryByText(/当前处于演示环境/)).toBeNull();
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
        onReconnectAgent={vi.fn()}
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
        onReconnectAgent={vi.fn()}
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
        onReconnectAgent={vi.fn()}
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
});
