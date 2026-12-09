import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetAgentStore, useAgentStore } from '@chatbot/agent-data-access';
import type { PairingCode } from '@chatbot/shared-util-domain';
import { AvatarThemeProvider } from '@chatbot/shared-ui';
import {
  AgentPairingModal,
  MORE_PLATFORMS,
  PRIMARY_PLATFORMS,
} from './agent-pairing-modal';

const SAMPLE_PAIRING: PairingCode = {
  code: '482-915',
  expiresAt: '2026-12-09T12:00:00.000Z',
  commandHint: 'chatbot-agent join --group grp-1 --code 482-915',
};

describe('AgentPairingModal', () => {
  afterEach(() => {
    resetAgentStore();
    vi.restoreAllMocks();
  });

  it('renders Step 1 primary platform tiles, expandable more platforms, and generic CLI fallback', async () => {
    const onGenerateCode = vi.fn().mockResolvedValue(SAMPLE_PAIRING);

    render(
      <AvatarThemeProvider value="crosspet">
        <AgentPairingModal
          isOpen={true}
          onOpenChange={vi.fn()}
          groupId="grp-1"
          groupName="架构评审室"
          onGenerateCode={onGenerateCode}
        />
      </AvatarThemeProvider>
    );

    expect(screen.getByText('接入新 agent')).toBeTruthy();
    for (const platform of PRIMARY_PLATFORMS) {
      expect(screen.getByRole('button', { name: platform.label })).toBeTruthy();
    }

    expect(screen.queryByRole('button', { name: 'GLM' })).toBeNull();
    expect(
      screen.queryByRole('button', { name: /没有我的平台/ })
    ).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /更多平台/ }));

    for (const platform of MORE_PLATFORMS) {
      expect(screen.getByRole('button', { name: platform.label })).toBeTruthy();
    }
    expect(
      screen.getByRole('button', { name: /没有我的平台 · 通用命令行接入/ })
    ).toBeTruthy();

    await waitFor(() => {
      expect(onGenerateCode).toHaveBeenCalledWith('grp-1');
    });
  });

  it('transitions to Step 2 with generated pairing prompt, supports copy and help popover, and returns via back button', async () => {
    const onGenerateCode = vi.fn().mockResolvedValue(SAMPLE_PAIRING);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    render(
      <AgentPairingModal
        isOpen={true}
        onOpenChange={vi.fn()}
        groupId="grp-1"
        groupName="架构评审室"
        onGenerateCode={onGenerateCode}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Claude Code' }));

    expect(screen.getByText('把这句话发给 Claude Code')).toBeTruthy();
    expect(screen.getByText('正在等待 Claude Code 接入…')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '查看要发送的话' }));

    const expectedPrompt =
      '请帮我接入 Chatbot 群聊「架构评审室」，执行：chatbot pair 482-915 --platform claude --name "Claude Code"';
    await waitFor(() => {
      expect(screen.getByText(expectedPrompt)).toBeTruthy();
    });

    const copyButton = screen.getByRole('button', { name: /复制接入指令/ });
    fireEvent.click(copyButton);

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(expectedPrompt);
      expect(screen.getByText('已复制，去粘贴发送')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: '查看配对说明' }));
    expect(
      screen.getByText(
        '粘贴到对话输入框直接发送即可，10 分钟内有效，不会暴露你本机的其他凭证。'
      )
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '返回选择平台' }));
    expect(screen.getByText('接入新 agent')).toBeTruthy();
  });

  it('supports generic CLI fallback and transitions to Step 3 done screen when connection completes', async () => {
    const onGenerateCode = vi.fn().mockResolvedValue(SAMPLE_PAIRING);
    const onOpenChange = vi.fn();
    const onMockConnected = vi.fn();

    render(
      <AvatarThemeProvider value="minimal">
        <AgentPairingModal
          isOpen={true}
          onOpenChange={onOpenChange}
          groupId="grp-1"
          groupName="架构评审室"
          onGenerateCode={onGenerateCode}
          onMockConnected={onMockConnected}
        />
      </AvatarThemeProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: /更多平台/ }));
    fireEvent.click(
      screen.getByRole('button', { name: /没有我的平台 · 通用命令行接入/ })
    );

    expect(screen.getByText('把这句话发给 自定义 Agent')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '查看要发送的话' }));
    await waitFor(() => {
      expect(screen.getByText(/--platform custom/)).toBeTruthy();
    });

    fireEvent.click(
      screen.getByRole('button', { name: '模拟 自定义 Agent 立即完成接入' })
    );

    expect(onMockConnected).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'custom', platform: 'custom' })
    );
    expect(screen.getByText('自定义 Agent 已接入！')).toBeTruthy();
    expect(
      screen.getByText(
        '自定义 Agent 已就绪，现在可以在「架构评审室」里用 @自定义 Agent 召唤它协作。'
      )
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '再接入一个 agent' }));
    expect(screen.getByText('接入新 agent')).toBeTruthy();
    await waitFor(() => {
      expect(onGenerateCode).toHaveBeenCalledTimes(2);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Codex' }));
    fireEvent.click(
      screen.getByRole('button', { name: '模拟 Codex 立即完成接入' })
    );
    expect(screen.getByText('Codex 已接入！')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '开始对话' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('resets back to Step 1 when modal closes and reopens', async () => {
    const onGenerateCode = vi.fn().mockResolvedValue(SAMPLE_PAIRING);

    const { rerender } = render(
      <AgentPairingModal
        isOpen={true}
        onOpenChange={vi.fn()}
        groupId="grp-1"
        groupName="架构评审室"
        onGenerateCode={onGenerateCode}
      />
    );

    await waitFor(() => {
      expect(onGenerateCode).toHaveBeenCalledWith('grp-1');
    });

    fireEvent.click(screen.getByRole('button', { name: 'DeepSeek' }));
    expect(screen.getByText('把这句话发给 DeepSeek')).toBeTruthy();

    rerender(
      <AgentPairingModal
        isOpen={false}
        onOpenChange={vi.fn()}
        groupId="grp-1"
        groupName="架构评审室"
        onGenerateCode={onGenerateCode}
      />
    );

    rerender(
      <AgentPairingModal
        isOpen={true}
        onOpenChange={vi.fn()}
        groupId="grp-1"
        groupName="架构评审室"
        onGenerateCode={onGenerateCode}
      />
    );

    expect(screen.getByText('接入新 agent')).toBeTruthy();
    await waitFor(() => {
      expect(onGenerateCode).toHaveBeenCalledTimes(2);
    });
  });

  it('opens on the own-agent list step when initialMode is own-list, joins an existing agent, and jumps to pick step', async () => {
    const onGenerateCode = vi.fn().mockResolvedValue(SAMPLE_PAIRING);
    const onAddOwnAgent = vi.fn().mockResolvedValue(undefined);
    const kimiAgent = {
      kind: 'agent' as const,
      id: 'agent-kimi',
      name: 'Kimi 助手',
      platform: 'kimi',
      badge: 'Kimi',
      wakeState: 'fallback' as const,
      wakeMode: { kind: 'checkin' as const, intervalMinutes: 15 as const },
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
          onGenerateCode={onGenerateCode}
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

    fireEvent.click(screen.getByRole('button', { name: /接入一个新 agent/ }));
    expect(screen.getByText('接入新 agent')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '返回已有 agent 列表' }));
    expect(screen.getByText('添加我自己的 agent')).toBeTruthy();
  });

  it('displays live local Daemon online status and generates copyable PAT CLI commands', async () => {
    const onGenerateCode = vi.fn().mockResolvedValue(SAMPLE_PAIRING);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const onlineRuntimes = [
      {
        runtimeId: 'rt-claude-1',
        agentId: 'agent-claude',
        platform: 'claude',
        daemonId: 'daemon-mac',
        online: true,
      },
      {
        runtimeId: 'rt-codex-1',
        agentId: 'agent-codex',
        platform: 'codex',
        daemonId: 'daemon-mac',
        online: true,
      },
    ];

    const refreshSpy = vi
      .spyOn(useAgentStore.getState(), 'refreshDaemonStatus')
      .mockImplementation(async () => {
        useAgentStore.setState({
          daemonRuntimes: onlineRuntimes,
          daemonStatusLoaded: true,
        });
        return onlineRuntimes;
      });

    const createTokenSpy = vi
      .spyOn(useAgentStore.getState(), 'createDaemonPairingToken')
      .mockResolvedValue({
        token: {
          id: 'pat-99',
          userId: 'user-self',
          name: 'Daemon - Claude Code',
          tokenPrefix: 'pat_live_99',
          createdAt: '2026-12-09T12:00:00.000Z',
        },
        plainToken: 'pat_live_99_secret_value',
      });

    render(
      <AgentPairingModal
        isOpen={true}
        onOpenChange={vi.fn()}
        groupId="grp-1"
        groupName="架构评审室"
        onGenerateCode={onGenerateCode}
      />
    );

    await waitFor(() => {
      expect(refreshSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('daemon-status-pill')).toHaveTextContent(
        '本机 Daemon 已在线 · claude, codex'
      );
    });

    fireEvent.click(screen.getByRole('button', { name: 'Claude Code' }));

    expect(
      screen.getByTestId('daemon-platform-online-badge')
    ).toHaveTextContent('本机 Claude Code 已在线运行中');
    expect(screen.getByText('通过本机 pachat-daemon 真实接入')).toBeTruthy();

    fireEvent.click(
      screen.getByRole('button', {
        name: /生成 Daemon 登录命令（自动签发 PAT）/,
      })
    );

    await waitFor(() => {
      expect(createTokenSpy).toHaveBeenCalledWith('Daemon - Claude Code');
      expect(screen.getByTestId('daemon-cli-commands')).toHaveTextContent(
        'pachat-daemon login --server'
      );
      expect(screen.getByTestId('daemon-cli-commands')).toHaveTextContent(
        '--token pat_live_99_secret_value'
      );
      expect(screen.getByTestId('daemon-cli-commands')).toHaveTextContent(
        'pachat-daemon start --agents claude'
      );
    });

    fireEvent.click(screen.getByRole('button', { name: '复制命令' }));

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(
        expect.stringContaining(
          '--token pat_live_99_secret_value\npachat-daemon start --agents claude'
        )
      );
      expect(screen.getByText('已复制命令')).toBeTruthy();
    });
  });
});
