import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AgentSender, HumanSender } from '@chatbot/shared-util-domain';
import { IdentityRail } from './identity-rail';

const selfUser: HumanSender = {
  kind: 'human',
  id: 'human-self',
  name: '林深',
  isSelf: true,
};

const claudeAgent: AgentSender = {
  kind: 'agent',
  id: 'agent-claude',
  name: 'Claude 架构师',
  platform: 'claude',
  badge: 'Claude',
  wakeState: 'online',
  wakeMode: { kind: 'oncall' },
};

describe('IdentityRail', () => {
  it('opens bottom-left account menu, triggers profile/settings callbacks, and dismisses on Escape or outside click', () => {
    const onOpenProfile = vi.fn();
    const onOpenSettings = vi.fn();

    render(
      <div>
        <button type="button">外部区域</button>
        <IdentityRail
          currentUser={selfUser}
          agents={[claudeAgent]}
          selectedIdentityId="self"
          onSelectIdentity={vi.fn()}
          onOpenPairingModal={vi.fn()}
          onOpenFindPeople={vi.fn()}
          onOpenProfile={onOpenProfile}
          onOpenSettings={onOpenSettings}
        />
      </div>
    );

    const accountBtn = screen.getByRole('button', { name: '账号与设置' });
    expect(accountBtn).toHaveAttribute('aria-haspopup', 'menu');
    expect(accountBtn).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('menu', { name: '账号与设置' })).toBeNull();

    // Open menu
    fireEvent.click(accountBtn);
    expect(accountBtn).toHaveAttribute('aria-expanded', 'true');
    const menu = screen.getByRole('menu', { name: '账号与设置' });
    expect(within(menu).getByText('林深')).toBeTruthy();
    expect(
      within(menu).getByRole('menuitem', { name: '个人资料' })
    ).toBeTruthy();
    expect(
      within(menu).getByRole('menuitem', { name: /偏好设置/ })
    ).toBeTruthy();
    expect(
      within(menu).queryByRole('menuitem', { name: '退出登录' })
    ).toBeNull();
    expect(within(menu).queryByRole('separator')).toBeNull();

    // Dismiss on Escape
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: '账号与设置' })).toBeNull();
    expect(accountBtn).toHaveAttribute('aria-expanded', 'false');

    // Reopen and dismiss on outside pointerdown
    fireEvent.click(accountBtn);
    expect(screen.getByRole('menu', { name: '账号与设置' })).toBeTruthy();
    fireEvent.pointerDown(screen.getByRole('button', { name: '外部区域' }));
    expect(screen.queryByRole('menu', { name: '账号与设置' })).toBeNull();

    // Open -> click 个人资料 closes menu and invokes onOpenProfile
    fireEvent.click(accountBtn);
    fireEvent.click(screen.getByRole('menuitem', { name: '个人资料' }));
    expect(screen.queryByRole('menu', { name: '账号与设置' })).toBeNull();
    expect(onOpenProfile).toHaveBeenCalledTimes(1);

    // Open -> click 偏好设置 closes menu and invokes onOpenSettings
    fireEvent.click(accountBtn);
    fireEvent.click(screen.getByRole('menuitem', { name: /偏好设置/ }));
    expect(screen.queryByRole('menu', { name: '账号与设置' })).toBeNull();
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it('renders 退出登录 below 偏好设置 when onLogout is provided, closes menu and invokes onLogout on click', () => {
    const onLogout = vi.fn();

    render(
      <IdentityRail
        currentUser={selfUser}
        agents={[claudeAgent]}
        selectedIdentityId="self"
        onSelectIdentity={vi.fn()}
        onOpenPairingModal={vi.fn()}
        onOpenFindPeople={vi.fn()}
        onLogout={onLogout}
      />
    );

    const accountBtn = screen.getByRole('button', { name: '账号与设置' });
    fireEvent.click(accountBtn);

    const menu = screen.getByRole('menu', { name: '账号与设置' });
    const settingsItem = within(menu).getByRole('menuitem', {
      name: /偏好设置/,
    });
    const separator = within(menu).getByRole('separator');
    const logoutItem = within(menu).getByRole('menuitem', { name: '退出登录' });

    expect(
      settingsItem.compareDocumentPosition(separator) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      separator.compareDocumentPosition(logoutItem) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    fireEvent.click(logoutItem);
    expect(screen.queryByRole('menu', { name: '账号与设置' })).toBeNull();
    expect(accountBtn).toHaveAttribute('aria-expanded', 'false');
    expect(onLogout).toHaveBeenCalledTimes(1);
  });

  it('renders 看板 entry above 扩列 with active indicator and open issues count', () => {
    const onOpenIssues = vi.fn();

    render(
      <IdentityRail
        currentUser={selfUser}
        agents={[claudeAgent]}
        selectedIdentityId="self"
        isIssuesActive={true}
        openIssuesCount={4}
        onSelectIdentity={vi.fn()}
        onOpenPairingModal={vi.fn()}
        onOpenIssues={onOpenIssues}
        onOpenFindPeople={vi.fn()}
      />
    );

    const issuesBtn = screen.getByRole('button', { name: '看板' });
    const findBtn = screen.getByRole('button', { name: '扩列' });
    expect(issuesBtn).toHaveAttribute('aria-current', 'true');
    expect(screen.getByTestId('rail-issues-count')).toHaveTextContent('4');
    // 看板 appears before 扩列 in DOM order
    expect(
      issuesBtn.compareDocumentPosition(findBtn) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    fireEvent.click(issuesBtn);
    expect(onOpenIssues).toHaveBeenCalledTimes(1);
  });

  it('renders 组织 entry below 看板 and above 扩列 with active indicator and workspace tooltip', () => {
    const onOpenWorkspace = vi.fn();

    render(
      <IdentityRail
        currentUser={selfUser}
        agents={[claudeAgent]}
        selectedIdentityId="self"
        isWorkspaceActive={true}
        activeWorkspaceName="核心研发空间"
        onSelectIdentity={vi.fn()}
        onOpenPairingModal={vi.fn()}
        onOpenWorkspace={onOpenWorkspace}
        onOpenFindPeople={vi.fn()}
      />
    );

    const issuesBtn = screen.getByRole('button', { name: '看板' });
    const workspaceBtn = screen.getByRole('button', { name: '组织' });
    const findBtn = screen.getByRole('button', { name: '扩列' });
    const selfBtn = screen.getByRole('button', { name: /切换到 林深（我）/ });

    expect(workspaceBtn).toHaveAttribute('aria-current', 'true');
    expect(workspaceBtn).toHaveAttribute('title', '当前组织：核心研发空间');
    expect(selfBtn).not.toHaveAttribute('aria-current', 'true');

    // DOM order: 看板 -> 组织 -> 扩列
    expect(
      issuesBtn.compareDocumentPosition(workspaceBtn) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      workspaceBtn.compareDocumentPosition(findBtn) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    fireEvent.click(workspaceBtn);
    expect(onOpenWorkspace).toHaveBeenCalledTimes(1);
  });

  it('keeps only agent buttons and 接入 agent inside the scrollable agents region while pinning 我 and bottom nav outside', () => {
    const codexAgent: AgentSender = {
      kind: 'agent',
      id: 'agent-codex',
      name: 'Codex 工程师',
      platform: 'codex',
      badge: 'Codex',
      wakeState: 'online',
      wakeMode: { kind: 'oncall' },
    };

    const { container } = render(
      <IdentityRail
        currentUser={selfUser}
        agents={[claudeAgent, codexAgent]}
        selectedIdentityId="self"
        onSelectIdentity={vi.fn()}
        onOpenPairingModal={vi.fn()}
        onOpenIssues={vi.fn()}
        onOpenWorkspace={vi.fn()}
        onOpenFindPeople={vi.fn()}
      />
    );

    const scrollRegion = container.querySelector<HTMLElement>(
      '[data-slot="identity-rail-agents-scroll"]'
    );
    expect(scrollRegion).not.toBeNull();
    if (!scrollRegion) {
      return;
    }

    const selfBtn = screen.getByRole('button', { name: /切换到 林深（我）/ });
    const claudeBtn = screen.getByRole('button', {
      name: '查看 Claude 参与的群',
    });
    const codexBtn = screen.getByRole('button', {
      name: '查看 Codex 参与的群',
    });
    const pairBtn = screen.getByRole('button', { name: '接入 agent' });
    const issuesBtn = screen.getByRole('button', { name: '看板' });
    const workspaceBtn = screen.getByRole('button', { name: '组织' });
    const findBtn = screen.getByRole('button', { name: '扩列' });
    const accountBtn = screen.getByRole('button', { name: '账号与设置' });

    expect(scrollRegion.contains(claudeBtn)).toBe(true);
    expect(scrollRegion.contains(codexBtn)).toBe(true);
    expect(scrollRegion.contains(pairBtn)).toBe(true);

    expect(scrollRegion.contains(selfBtn)).toBe(false);
    expect(scrollRegion.contains(issuesBtn)).toBe(false);
    expect(scrollRegion.contains(workspaceBtn)).toBe(false);
    expect(scrollRegion.contains(findBtn)).toBe(false);
    expect(scrollRegion.contains(accountBtn)).toBe(false);

    expect(
      selfBtn.compareDocumentPosition(scrollRegion) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      scrollRegion.compareDocumentPosition(issuesBtn) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('opens agent context menu on right-click, invokes direct chat and agent settings callbacks, and closes the menu', async () => {
    const onStartDirectChat = vi.fn();
    const onOpenAgentSettings = vi.fn();

    render(
      <IdentityRail
        currentUser={selfUser}
        agents={[claudeAgent]}
        selectedIdentityId="self"
        onSelectIdentity={vi.fn()}
        onOpenPairingModal={vi.fn()}
        onOpenFindPeople={vi.fn()}
        onStartDirectChat={onStartDirectChat}
        onOpenAgentSettings={onOpenAgentSettings}
      />
    );

    const claudeBtn = screen.getByRole('button', {
      name: '查看 Claude 参与的群',
    });

    fireEvent.contextMenu(claudeBtn, { clientX: 60, clientY: 140 });
    expect(
      screen.getByRole('menuitem', { name: '发起单聊' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('menuitem', { name: 'Agent 设置' })
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('menuitem', { name: '发起单聊' }));
    expect(onStartDirectChat).toHaveBeenCalledTimes(1);
    expect(onStartDirectChat).toHaveBeenCalledWith(claudeAgent);
    await waitFor(() => {
      expect(screen.queryByRole('menuitem', { name: '发起单聊' })).toBeNull();
    });

    fireEvent.contextMenu(claudeBtn, { clientX: 60, clientY: 140 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Agent 设置' }));
    expect(onOpenAgentSettings).toHaveBeenCalledTimes(1);
    expect(onOpenAgentSettings).toHaveBeenCalledWith(claudeAgent);
    await waitFor(() => {
      expect(screen.queryByRole('menuitem', { name: 'Agent 设置' })).toBeNull();
    });
  });

  it('does not open an agent context menu when neither action callback is provided', () => {
    render(
      <IdentityRail
        currentUser={selfUser}
        agents={[claudeAgent]}
        selectedIdentityId="self"
        onSelectIdentity={vi.fn()}
        onOpenPairingModal={vi.fn()}
        onOpenFindPeople={vi.fn()}
      />
    );

    const claudeBtn = screen.getByRole('button', {
      name: '查看 Claude 参与的群',
    });
    fireEvent.contextMenu(claudeBtn, { clientX: 60, clientY: 140 });

    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.queryByRole('menuitem', { name: '发起单聊' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Agent 设置' })).toBeNull();
  });
});
