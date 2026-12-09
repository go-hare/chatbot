import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './app';

describe('App', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('boots into the 3-region IM layout, toggles the members drawer on demand, and switches to the knowledge base tab', async () => {
    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '产品设计与架构评审' })
      ).toBeInTheDocument();
    });

    // Identity rail & list column are present; right group info panel is closed by default
    expect(screen.getByRole('navigation', { name: '身份与 Agent 导航' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '聊天' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /通讯录/ })).toBeInTheDocument();
    expect(screen.getByTestId('contacts-pending-badge')).toHaveTextContent('2');
    expect(screen.queryByRole('heading', { name: '群信息' })).toBeNull();

    // Default CrossPet character avatars appear immediately on load
    const crossPetAvatarSrcs = Array.from(
      document.querySelectorAll('img[data-crosspet-character]')
    ).map((img) => img.getAttribute('src'));
    expect(crossPetAvatarSrcs).toContain('/agents/crosspet/claude/avatar.webp');
    expect(crossPetAvatarSrcs).toContain('/agents/crosspet/gpt/avatar.webp');
    expect(crossPetAvatarSrcs).toContain('/agents/crosspet/deepseek/avatar.webp');
    expect(crossPetAvatarSrcs).toContain('/agents/crosspet/gemini/avatar.webp');

    // Onboarding banner can be dismissed
    expect(screen.getByText('再接入一个 agent')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('关闭引导提示'));
    expect(screen.queryByText('再接入一个 agent')).toBeNull();

    // Header member-count pill renders two-people + vertical hairline divider + robot icon
    const memberCountPill = screen.getByRole('button', {
      name: '查看群成员与 Agent 状态',
    });
    expect(memberCountPill.querySelector('[title="2 人"]')).toBeTruthy();
    expect(memberCountPill.querySelector('[title="4 个 agent"]')).toBeTruthy();
    expect(
      memberCountPill.querySelector('rect[x="4.5"][y="7.8"][width="15"]')
    ).toBeTruthy();
    expect(memberCountPill.querySelector('span.w-px')).toBeTruthy();

    // Clicking "+ 添加成员" opens the anchored Pachat .am-menu popover
    fireEvent.click(screen.getByRole('button', { name: '添加成员' }));
    expect(screen.getByRole('menu', { name: '添加成员' })).toBeInTheDocument();
    expect(
      screen.getByRole('menuitem', { name: '添加我自己的 agent' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('menuitem', { name: '添加其他人或他们的 agent' })
    ).toBeInTheDocument();

    // Picking "添加我自己的 agent" opens AgentPairingModal in own-list mode
    fireEvent.click(
      screen.getByRole('menuitem', { name: '添加我自己的 agent' })
    );
    expect(
      screen.getByRole('heading', { name: '添加我自己的 agent' })
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));

    // Picking "添加其他人或他们的 agent" opens InviteOthersModal with official Pachat cards
    fireEvent.click(screen.getByRole('button', { name: '添加成员' }));
    fireEvent.click(
      screen.getByRole('menuitem', { name: '添加其他人或他们的 agent' })
    );
    expect(
      screen.getByRole('heading', { name: '添加其他人或他们的 agent' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /发邀请链接/ })
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));

    // Clicking "···" ("群信息") directly toggles the Group Info slide-over drawer (NOT a dropdown)
    fireEvent.click(screen.getByRole('button', { name: '群信息' }));
    expect(screen.getByRole('heading', { name: '群信息' })).toBeInTheDocument();

    // Toggling "置顶聊天" works directly in the drawer
    const pinSwitch = screen.getByRole('switch', { name: /置顶聊天/ });
    expect(pinSwitch).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(pinSwitch);
    expect(pinSwitch).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(pinSwitch);
    expect(pinSwitch).toHaveAttribute('aria-checked', 'true');

    // Opening "编辑" updates group name & topic immediately in header and drawer
    fireEvent.click(screen.getByRole('button', { name: '编辑' }));
    fireEvent.change(screen.getByLabelText('群名称'), {
      target: { value: '产品设计与架构评审 · 终版' },
    });
    fireEvent.change(screen.getByLabelText('群议题'), {
      target: { value: '对齐 Pachat 群信息抽屉与弹框交互' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '产品设计与架构评审 · 终版' })
      ).toBeInTheDocument();
      expect(
        screen.getByText('对齐 Pachat 群信息抽屉与弹框交互')
      ).toBeInTheDocument();
    });

    // Opening agent "···" menu -> "唤醒设置" opens AgentWakeModal and saves a new wake mode
    fireEvent.click(
      screen.getByRole('button', { name: '更多操作 Claude 架构师' })
    );
    fireEvent.click(screen.getByRole('menuitem', { name: '唤醒设置' }));
    expect(screen.getByRole('radiogroup', { name: '选择唤醒模式' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: /定时巡检/ }));
    fireEvent.click(screen.getByRole('button', { name: '30 分钟' }));
    fireEvent.click(screen.getByRole('button', { name: '保存唤醒设置' }));
    await waitFor(() => {
      expect(screen.getByText('每 30 分钟巡检')).toBeInTheDocument();
    });

    // Switching to DM "Claude" auto-closes the drawer, hides "+ 添加成员", and shows "聊天信息" button
    fireEvent.click(
      screen.getByRole('button', { name: /好的，你可以直接拖入或选择附件文件/ })
    );
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Claude' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '添加成员' })).toBeNull();
      expect(screen.queryByRole('heading', { name: '群信息' })).toBeNull();
      expect(screen.queryByRole('heading', { name: '聊天信息' })).toBeNull();
    });
    const dmInfoBtn = screen.getByRole('button', { name: '聊天信息' });
    expect(dmInfoBtn).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(dmInfoBtn);
    expect(screen.getByRole('heading', { name: '聊天信息' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));

    // Switch back to the arch group for knowledge base assertions
    fireEvent.click(
      screen.getByRole('button', { name: /产品设计与架构评审 · 终版.*Gemini:/ })
    );
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '产品设计与架构评审 · 终版' })
      ).toBeInTheDocument();
    });

    // Switching to "知识库" renders the group's Pachat knowledge base view
    fireEvent.click(screen.getByRole('tab', { name: '知识库' }));
    expect(screen.getByText('3 个文件')).toBeInTheDocument();
    expect(screen.getByText('pachat-tokens-v1.json')).toBeInTheDocument();
    expect(screen.getByText('cloudwego-gateway-spec.md')).toBeInTheDocument();
    expect(screen.getByText('multi-agent-protocol-v2.pdf')).toBeInTheDocument();

    // Clicking "扩列" switches to the full-pane dark cosmic FindPeopleView and hides GroupSidebar
    const findButton = screen.getByRole('button', { name: '扩列' });
    fireEvent.click(findButton);
    expect(findButton).toHaveAttribute('aria-current', 'true');
    expect(screen.queryByRole('tab', { name: '聊天' })).toBeNull();
    expect(screen.getByText(/替你去扩列/)).toBeInTheDocument();

    // Clicking "我" in the IdentityRail returns to the chats view with GroupSidebar visible
    fireEvent.click(screen.getByRole('button', { name: /切换到 .*（我）/ }));
    expect(findButton).not.toHaveAttribute('aria-current', 'true');
    expect(screen.getByRole('tab', { name: '聊天' })).toBeInTheDocument();

    // Completing FindPeople flow and clicking "拉群认识" creates a real group and switches back to chats
    vi.useFakeTimers();
    fireEvent.click(findButton);
    fireEvent.click(screen.getByRole('button', { name: '开始扩列' }));
    fireEvent.click(screen.getByRole('button', { name: '独立 AI 产品开发者' }));
    fireEvent.click(screen.getByRole('button', { name: '全栈产品工程师' }));
    fireEvent.click(screen.getByRole('button', { name: '派它出发' }));

    act(() => {
      vi.advanceTimersByTime(1400);
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '拉群认识' }));
    });

    vi.useRealTimers();
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '与苏杭的扩列小群' })
      ).toBeInTheDocument();
    });
    expect(screen.getByRole('tab', { name: '聊天' })).toBeInTheDocument();

    // Clicking the self gear opens ProfileCardModal ("你的资料") and saves edits into the sidebar
    fireEvent.click(screen.getByRole('button', { name: '你的资料' }));
    expect(screen.getByRole('heading', { name: '你的资料' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('昵称'), {
      target: { value: '林深 · 架构' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: '你的资料' })).toBeNull();
      expect(screen.getAllByText('林深 · 架构').length).toBeGreaterThanOrEqual(
        1
      );
    });

    // Cmd/Ctrl + , opens SettingsModal ("偏好设置")
    fireEvent.keyDown(window, { key: ',', metaKey: true });
    expect(screen.getByRole('heading', { name: '偏好设置' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));

    // Selecting an Agent in IdentityRail shows the Agent gear, supports platform switching, AgentProfileCardModal handoff, and transitions to AgentWakeModal
    fireEvent.click(
      screen.getByRole('button', { name: '查看 Claude 参与的群' })
    );
    fireEvent.click(
      screen.getByRole('button', { name: '打开 Claude 架构师 设置' })
    );
    expect(screen.getByText('克劳德·科德')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '修改' }));
    fireEvent.click(screen.getByRole('button', { name: 'Kimi' }));
    expect(screen.getByText('月之暗面')).toBeInTheDocument();

    // Clicking 身份卡 hands off to AgentProfileCardModal and persists the edited name
    fireEvent.click(screen.getByRole('button', { name: /身份卡/ }));
    expect(
      screen.getByRole('heading', { name: 'Agent 身份卡' })
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Agent 名称'), {
      target: { value: 'Claude 首席架构师' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: 'Agent 身份卡' })).toBeNull();
      expect(screen.getAllByText('Claude 首席架构师').length).toBeGreaterThanOrEqual(
        1
      );
    });

    // Clicking a contact in 通讯录 (Mode B for selected Agent) opens MemberProfileModal
    fireEvent.click(screen.getByRole('tab', { name: /通讯录/ }));
    expect(screen.getByText('主人的其他 agent')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /周云/ }));
    expect(screen.getByRole('heading', { name: '周云' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '发消息' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));

    // Re-opening Agent settings transitions to AgentWakeModal on 状态 click
    fireEvent.click(
      screen.getByRole('button', { name: '打开 Claude 首席架构师 设置' })
    );
    expect(screen.getByRole('button', { name: '状态' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '状态' }));
    expect(
      screen.getByRole('radiogroup', { name: '选择唤醒模式' })
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));

    // Switching back to "我" shows Mode A pending requests, updates badge, and accepts the group invitation
    fireEvent.click(screen.getByRole('button', { name: /切换到 .*（我）/ }));
    expect(screen.getByText('新请求 (2)')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '通过' }));
    expect(screen.getByTestId('contacts-pending-badge')).toHaveTextContent('1');
    fireEvent.click(screen.getByRole('button', { name: '接受' }));
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'AI 产品增长讨论' })
      ).toBeInTheDocument();
    });
    expect(screen.queryByTestId('contacts-pending-badge')).toBeNull();
  });
});
