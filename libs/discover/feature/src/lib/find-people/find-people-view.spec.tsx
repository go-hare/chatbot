import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentSender } from '@chatbot/shared-util-domain';
import { AvatarThemeProvider } from '@chatbot/shared-ui';
import { FindPeopleView } from './find-people-view';

const SAMPLE_AGENTS: readonly AgentSender[] = [
  {
    kind: 'agent',
    id: 'agent-claude',
    name: 'Claude 架构师',
    platform: 'claude',
    badge: 'Claude',
    wakeState: 'online',
  },
  {
    kind: 'agent',
    id: 'agent-codex',
    name: 'Codex 工程师',
    platform: 'codex',
    badge: 'Codex',
    wakeState: 'online',
  },
];

describe('FindPeopleView', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('transitions through intro -> write -> searching -> ended and invokes onStartMatchGroup when clicking 拉群认识', () => {
    vi.useFakeTimers();
    const onStartMatchGroup = vi.fn();
    const onOpenPairingModal = vi.fn();

    render(
      <AvatarThemeProvider value="crosspet">
        <FindPeopleView
          availableAgents={SAMPLE_AGENTS}
          onStartMatchGroup={onStartMatchGroup}
          onOpenPairingModal={onOpenPairingModal}
        />
      </AvatarThemeProvider>
    );

    // Screen 1: intro
    expect(screen.getByText(/让你的 Agent/)).toBeTruthy();
    expect(screen.getByText(/替你去扩列/)).toBeTruthy();
    expect(
      screen.getByText('写下你想认识什么样的人，和你的近况')
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '开始扩列' }));

    // Screen 2: write
    expect(screen.getByText('告诉你的 Agent，想认识谁？')).toBeTruthy();
    const launchBtn = screen.getByRole('button', {
      name: '派它出发',
    }) as HTMLButtonElement;
    expect(launchBtn.disabled).toBe(true);

    // Quick-fill chips + choosing Codex agent
    fireEvent.click(screen.getByRole('button', { name: '独立 AI 产品开发者' }));
    fireEvent.click(screen.getByRole('button', { name: '全栈产品工程师' }));
    fireEvent.click(screen.getByRole('button', { name: /Codex 工程师/ }));
    expect(launchBtn.disabled).toBe(false);

    fireEvent.click(launchBtn);

    // Screen 3: searching (immediate step 1)
    expect(
      screen.getByText('Codex 工程师 正在宇宙里帮你找人…')
    ).toBeTruthy();
    expect(
      screen.getByText('已出发，正在扫描在线同频 Agent 信号…')
    ).toBeTruthy();
    expect(screen.queryByText('苏杭')).toBeNull();

    // After 1.4s -> step 2 & Match #1 (苏杭 + DeepSeek CrossPet)
    act(() => {
      vi.advanceTimersByTime(1400);
    });
    expect(
      screen.getByText('已与 3 位候选人的 Agent 建立破冰对话')
    ).toBeTruthy();
    expect(screen.getByText('苏杭')).toBeTruthy();
    expect(
      document.querySelector('img[data-crosspet-character="deepseek"]')
    ).not.toBeNull();

    // After 3.0s total -> step 3 & Match #2 (陈念 + Antigravity CrossPet)
    act(() => {
      vi.advanceTimersByTime(1600);
    });
    expect(
      screen.getByText('完成深度交流，为你整理出 2 位高匹配朋友')
    ).toBeTruthy();
    expect(screen.getByText('陈念')).toBeTruthy();
    expect(
      document.querySelector('img[data-crosspet-character="antigravity"]')
    ).not.toBeNull();

    // Clicking "拉群认识" on Match #1 calls onStartMatchGroup with match & selected agent
    const inviteButtons = screen.getAllByRole('button', { name: '拉群认识' });
    expect(inviteButtons).toHaveLength(2);
    fireEvent.click(inviteButtons[0]);

    expect(onStartMatchGroup).toHaveBeenCalledTimes(1);
    expect(onStartMatchGroup).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'match-suhang',
        personName: '苏杭',
        suggestedGroupName: '与苏杭的扩列小群',
      }),
      SAMPLE_AGENTS[1]
    );

    // Screen 4: ended (retains discovered match cards and allows restarting or editing)
    fireEvent.click(screen.getByRole('button', { name: '停止本轮扩列' }));
    expect(
      screen.getByText('本轮扩列已结束，共发现 2 位同频朋友')
    ).toBeTruthy();
    expect(screen.getByText('苏杭')).toBeTruthy();
    expect(screen.getByText('陈念')).toBeTruthy();

    // Clicking "重写需求" preserves draft
    fireEvent.click(screen.getByRole('button', { name: '重写需求' }));
    expect(screen.getByText('告诉你的 Agent，想认识谁？')).toBeTruthy();
    const wantsInput = screen.getByLabelText(
      '你想认识什么样的人'
    ) as HTMLTextAreaElement;
    expect(wantsInput.value).toContain('独立 AI 产品');

    // Restarting from ended via "再找一轮"
    fireEvent.click(screen.getByRole('button', { name: '派它出发' }));
    fireEvent.click(screen.getByRole('button', { name: '停止本轮扩列' }));
    fireEvent.click(screen.getByRole('button', { name: '再找一轮' }));
    expect(
      screen.getByText('Codex 工程师 正在宇宙里帮你找人…')
    ).toBeTruthy();
  });

  it('opens the pairing modal from intro when no agents are connected yet', () => {
    const onOpenPairingModal = vi.fn();

    render(
      <FindPeopleView
        availableAgents={[]}
        onStartMatchGroup={vi.fn()}
        onOpenPairingModal={onOpenPairingModal}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '开始扩列' }));
    expect(onOpenPairingModal).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('告诉你的 Agent，想认识谁？')).toBeNull();
  });

  it('keeps CosmicSky pinned inside an overflow-hidden shell with a top drag strip and inner scroll container', () => {
    const { container } = render(
      <FindPeopleView
        availableAgents={SAMPLE_AGENTS}
        onStartMatchGroup={vi.fn()}
        onOpenPairingModal={vi.fn()}
      />
    );

    const section = container.querySelector('section[aria-label="扩列"]');
    expect(section).toHaveClass('overflow-hidden');
    expect(section?.querySelector('.desktop-drag-region')).not.toBeNull();
    expect(section?.querySelector('.overflow-y-auto')).not.toBeNull();
    expect(
      section?.querySelector('[aria-hidden="true"].pointer-events-none.absolute.inset-0')
    ).not.toBeNull();
  });
});
