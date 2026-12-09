import { fireEvent, render, screen, within } from '@testing-library/react';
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
});
