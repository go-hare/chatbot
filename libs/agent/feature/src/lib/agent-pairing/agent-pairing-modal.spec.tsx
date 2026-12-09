import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetAgentStore, useAgentStore } from '@chatbot/agent-data-access';
import type {
  AgentSender,
  CreateAgentInput,
  DaemonRuntimeStatus,
} from '@chatbot/shared-util-domain';
import { AvatarThemeProvider } from '@chatbot/shared-ui';
import {
  AgentPairingModal,
  MORE_PLATFORMS,
  PRIMARY_PLATFORMS,
} from './agent-pairing-modal';

const ONLINE_CLAUDE_RUNTIME: DaemonRuntimeStatus = {
  runtimeId: 'rt-claude-local-1',
  agentId: 'agent-claude',
  platform: 'claude',
  daemonId: 'appledemacbook-pro-local',
  online: true,
};

const OFFLINE_CODEX_RUNTIME: DaemonRuntimeStatus = {
  runtimeId: 'rt-codex-offline-1',
  agentId: 'agent-codex',
  platform: 'codex',
  daemonId: 'appledemacbook-pro-local',
  online: false,
};

describe('AgentPairingModal', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetAgentStore();
  });

  it('renders Step 1 real CLI platform tiles and expandable more platforms without legacy pairing copy', async () => {
    vi.spyOn(
      useAgentStore.getState(),
      'loadAvailableRuntimes'
    ).mockResolvedValue([]);

    render(
      <AvatarThemeProvider value="crosspet">
        <AgentPairingModal
          isOpen={true}
          onOpenChange={vi.fn()}
          groupId="grp-1"
          groupName="架构评审室"
        />
      </AvatarThemeProvider>
    );

    expect(screen.getByText('创建新 agent')).toBeTruthy();
    expect(
      screen.getByText('选择要使用的 CLI 平台，自定义角色并绑定到在线运行时。')
    ).toBeTruthy();
    expect(PRIMARY_PLATFORMS).toHaveLength(8);
    expect(MORE_PLATFORMS).toHaveLength(2);

    for (const platform of PRIMARY_PLATFORMS) {
      expect(screen.getByRole('button', { name: platform.label })).toBeTruthy();
    }

    expect(screen.queryByRole('button', { name: 'Grok' })).toBeNull();
    expect(screen.queryByRole('button', { name: '自定义 CLI Agent' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /更多平台/ }));

    for (const platform of MORE_PLATFORMS) {
      expect(screen.getByRole('button', { name: platform.label })).toBeTruthy();
    }
    expect(
      screen.getByRole('button', { name: /自定义 CLI Agent/ })
    ).toBeTruthy();
  });

  it('picks a platform, preselects an online runtime, submits createAgent with groupId, and renders online done screen', async () => {
    const loadRuntimesSpy = vi
      .spyOn(useAgentStore.getState(), 'loadAvailableRuntimes')
      .mockResolvedValue([ONLINE_CLAUDE_RUNTIME, OFFLINE_CODEX_RUNTIME]);

    const createdAgent: AgentSender = {
      kind: 'agent',
      id: 'agent-fe-review',
      name: 'Claude 前端评审',
      platform: 'claude',
      badge: 'Claude',
      wakeState: 'online',
      runtimeId: ONLINE_CLAUDE_RUNTIME.runtimeId,
      intro: '专注前端性能优化与代码审查',
      instructions: '先给结论，再给最小复现补丁',
      model: 'claude-sonnet-4-6',
    };

    const createAgentSpy = vi
      .spyOn(useAgentStore.getState(), 'createAgent')
      .mockResolvedValue(createdAgent);
    const onAgentCreated = vi.fn();
    const onOpenChange = vi.fn();

    render(
      <AvatarThemeProvider value="crosspet">
        <AgentPairingModal
          isOpen={true}
          onOpenChange={onOpenChange}
          groupId="grp-1"
          groupName="架构评审室"
          onAgentCreated={onAgentCreated}
        />
      </AvatarThemeProvider>
    );

    await waitFor(() => {
      expect(loadRuntimesSpy).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Claude Code' }));

    expect(screen.getByText('创建 Claude Code Agent')).toBeTruthy();
    expect(document.body.textContent).not.toContain('模拟');
    expect(document.body.textContent).not.toContain(
      ['chatbot', 'pair'].join(' ')
    );
    expect(document.body.textContent).not.toContain('把这句话发给');

    const nameInput = screen.getByLabelText(/Agent 名称/) as HTMLInputElement;
    expect(nameInput.value).toBe('Claude 助手');

    const runtimeSelect = (await screen.findByLabelText(
      '绑定运行时'
    )) as HTMLSelectElement;
    expect(runtimeSelect.value).toBe(ONLINE_CLAUDE_RUNTIME.runtimeId);
    expect(
      screen.getByRole('option', {
        name: 'appledemacbook-pro-local · claude (在线)',
      })
    ).toBeTruthy();
    expect(
      screen.getByRole('option', { name: '暂不绑定（离线创建）' })
    ).toBeTruthy();

    fireEvent.change(nameInput, { target: { value: 'Claude 前端评审' } });
    fireEvent.change(screen.getByLabelText(/角色简介/), {
      target: { value: '专注前端性能优化与代码审查' },
    });
    fireEvent.change(screen.getByLabelText(/系统指令/), {
      target: { value: '先给结论，再给最小复现补丁' },
    });
    fireEvent.change(screen.getByLabelText(/模型覆写/), {
      target: { value: 'claude-sonnet-4-6' },
    });

    fireEvent.click(screen.getByRole('button', { name: '创建并加入群聊' }));

    const expectedInput: CreateAgentInput = {
      name: 'Claude 前端评审',
      platform: 'claude',
      runtimeId: 'rt-claude-local-1',
      intro: '专注前端性能优化与代码审查',
      instructions: '先给结论，再给最小复现补丁',
      model: 'claude-sonnet-4-6',
      groupId: 'grp-1',
    };

    await waitFor(() => {
      expect(createAgentSpy).toHaveBeenCalledWith(expectedInput);
      expect(onAgentCreated).toHaveBeenCalledWith(createdAgent);
      expect(screen.getByText('Claude 前端评审 已创建！')).toBeTruthy();
    });

    expect(
      screen.getByTestId('created-agent-status-pill').textContent
    ).toContain('在线');
    expect(
      screen.getByText(/已绑定在线运行时并加入「架构评审室」/)
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '再创建一个 Agent' }));
    expect(screen.getByText('创建新 agent')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Claude Code' }));
    fireEvent.click(screen.getByRole('button', { name: '返回选择平台' }));
    expect(screen.getByText('创建新 agent')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Claude Code' }));
    fireEvent.click(screen.getByRole('button', { name: '创建并加入群聊' }));
    await waitFor(() => {
      expect(screen.getByText('Claude 前端评审 已创建！')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: '开始对话' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('shows offline runtime notice with shortcut to Runtimes settings and supports creating an offline global agent', async () => {
    vi.spyOn(
      useAgentStore.getState(),
      'loadAvailableRuntimes'
    ).mockResolvedValue([OFFLINE_CODEX_RUNTIME]);

    const offlineCreated: AgentSender = {
      kind: 'agent',
      id: 'agent-codex-offline',
      name: 'Codex 助手',
      platform: 'codex',
      badge: 'Codex',
      wakeState: 'offline',
    };

    const createAgentSpy = vi
      .spyOn(useAgentStore.getState(), 'createAgent')
      .mockResolvedValue(offlineCreated);
    const onOpenRuntimes = vi.fn();

    render(
      <AvatarThemeProvider value="minimal">
        <AgentPairingModal
          isOpen={true}
          onOpenChange={vi.fn()}
          groupId={null}
          groupName=""
          onOpenRuntimes={onOpenRuntimes}
        />
      </AvatarThemeProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Codex' }));

    await waitFor(() => {
      expect(
        screen.getByText(
          /当前没有在线的 Codex 运行时，可先创建稍后绑定，或前往接入运行时。/
        )
      ).toBeTruthy();
    });

    expect(document.body.textContent).not.toContain('模拟');
    expect(document.body.textContent).not.toContain(
      ['chatbot', 'pair'].join(' ')
    );

    fireEvent.click(
      screen.getByRole('button', { name: '去偏好设置 → 运行时 接入' })
    );
    expect(onOpenRuntimes).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '创建 Agent' }));

    await waitFor(() => {
      expect(createAgentSpy).toHaveBeenCalledWith({
        name: 'Codex 助手',
        platform: 'codex',
      });
      expect(screen.getByText('Codex 助手 已创建！')).toBeTruthy();
    });

    expect(
      screen.getByTestId('created-agent-status-pill').textContent
    ).toContain('离线');
  });

  it('validates empty agent name and displays server creation errors inline', async () => {
    vi.spyOn(
      useAgentStore.getState(),
      'loadAvailableRuntimes'
    ).mockResolvedValue([]);
    const createAgentSpy = vi
      .spyOn(useAgentStore.getState(), 'createAgent')
      .mockRejectedValue(new Error('后端暂不可用'));

    render(
      <AgentPairingModal
        isOpen={true}
        onOpenChange={vi.fn()}
        groupId={null}
        groupName=""
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Antigravity' }));

    const nameInput = screen.getByLabelText(/Agent 名称/);
    fireEvent.change(nameInput, { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: '创建 Agent' }));

    expect(screen.getByRole('alert').textContent).toContain('请填写 Agent 名称');
    expect(createAgentSpy).not.toHaveBeenCalled();

    fireEvent.change(nameInput, { target: { value: 'Antigravity 架构师' } });
    fireEvent.click(screen.getByRole('button', { name: '创建 Agent' }));

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('后端暂不可用');
    });
  });

  it('resets back to Step 1 when modal closes and reopens', async () => {
    const loadRuntimesSpy = vi
      .spyOn(useAgentStore.getState(), 'loadAvailableRuntimes')
      .mockResolvedValue([]);

    const { rerender } = render(
      <AgentPairingModal
        isOpen={true}
        onOpenChange={vi.fn()}
        groupId="grp-1"
        groupName="架构评审室"
      />
    );

    await waitFor(() => {
      expect(loadRuntimesSpy).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByRole('button', { name: 'OpenCode' }));
    expect(screen.getByText('创建 OpenCode Agent')).toBeTruthy();

    rerender(
      <AgentPairingModal
        isOpen={false}
        onOpenChange={vi.fn()}
        groupId="grp-1"
        groupName="架构评审室"
      />
    );

    rerender(
      <AgentPairingModal
        isOpen={true}
        onOpenChange={vi.fn()}
        groupId="grp-1"
        groupName="架构评审室"
      />
    );

    expect(screen.getByText('创建新 agent')).toBeTruthy();
    await waitFor(() => {
      expect(loadRuntimesSpy).toHaveBeenCalledTimes(2);
    });
  });

  it('opens on the own-agent list step when initialMode is own-list, joins an existing agent, and jumps to pick step', async () => {
    vi.spyOn(
      useAgentStore.getState(),
      'loadAvailableRuntimes'
    ).mockResolvedValue([]);
    const onAddOwnAgent = vi.fn().mockResolvedValue(undefined);
    const kimiAgent: AgentSender = {
      kind: 'agent',
      id: 'agent-kimi',
      name: 'Kimi 助手',
      platform: 'kimi',
      badge: 'Kimi',
      wakeState: 'fallback',
      wakeMode: { kind: 'checkin', intervalMinutes: 15 },
    };

    render(
      <AvatarThemeProvider value="crosspet">
        <AgentPairingModal
          isOpen={true}
          onOpenChange={vi.fn()}
          groupId="grp-1"
          groupName="架构评审室"
          initialMode="own-list"
          ownAgentsNotInGroup={[kimiAgent]}
          onAddOwnAgent={onAddOwnAgent}
        />
      </AvatarThemeProvider>
    );

    expect(screen.getByText('添加我自己的 agent')).toBeTruthy();
    expect(
      screen.getByText(
        '把还不在这个群里的 agent 加进来，它们进群后会先打个招呼。'
      )
    ).toBeTruthy();
    expect(screen.getByText('Kimi 助手')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '加入群聊' }));
    await waitFor(() => {
      expect(onAddOwnAgent).toHaveBeenCalledWith(kimiAgent);
      expect(screen.getByText('已加入')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /创建一个新 agent/ }));
    expect(screen.getByText('创建新 agent')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '返回已有 agent 列表' }));
    expect(screen.getByText('添加我自己的 agent')).toBeTruthy();
  });
});
