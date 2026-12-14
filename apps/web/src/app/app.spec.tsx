import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useAgentStore } from '@chatbot/agent-data-access';
import { useMessageStore } from '@chatbot/chat-data-access';
import { useGroupStore } from '@chatbot/group-data-access';
import { useIssueStore } from '@chatbot/issue-data-access';
import { useSettingsStore } from '@chatbot/settings-data-access';
import { MockChatTransport } from '@chatbot/shared-data-access-api';
import type {
  DesktopBridge,
  DesktopDaemonBridge,
  DesktopWebViewAgentTabOpenedEvent,
  DesktopWebViewBridge,
  DesktopWebViewContextMenuAction,
  DesktopWindowState,
  ManagedDaemonStatus,
} from '@chatbot/shared-util-desktop';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App, parseScopeIdFromTabKey } from './app';
import { bootstrapWorkspace, resetWorkspaceStores } from './bootstrap-workspace';

describe('App', () => {
  afterEach(() => {
    delete window.chatbotDesktop;
    window.localStorage.clear();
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

    // Onboarding banner is auto-hidden when the current user already owns >= 2 active agents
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

    // Clicking "+ 添加成员" opens the anchored ChatBot .am-menu popover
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

    // Picking "添加其他人或他们的 agent" opens InviteOthersModal with official ChatBot cards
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
    expect(pinSwitch).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(pinSwitch);
    expect(pinSwitch).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(pinSwitch);
    expect(pinSwitch).toHaveAttribute('aria-checked', 'false');

    // Opening "编辑" updates group name & topic immediately in header and drawer
    fireEvent.click(screen.getByRole('button', { name: '编辑' }));
    fireEvent.change(screen.getByLabelText('群名称'), {
      target: { value: '产品设计与架构评审 · 终版' },
    });
    fireEvent.change(screen.getByLabelText('群议题'), {
      target: { value: '对齐 ChatBot 群信息抽屉与弹框交互' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '产品设计与架构评审 · 终版' })
      ).toBeInTheDocument();
      expect(
        screen.getByText('对齐 ChatBot 群信息抽屉与弹框交互')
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
      screen.getByRole('button', {
        name: /产品设计与架构评审 · 终版.*Antigravity:/,
      })
    );
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '产品设计与架构评审 · 终版' })
      ).toBeInTheDocument();
    });

    // Switching to "知识库" renders the group's ChatBot knowledge base view
    fireEvent.click(screen.getByRole('tab', { name: '知识库' }));
    expect(screen.getByText('3 个文件')).toBeInTheDocument();
    expect(screen.getByText('chatbot-tokens-v1.json')).toBeInTheDocument();
    expect(screen.getByText('cloudwego-gateway-spec.md')).toBeInTheDocument();
    expect(screen.getByText('multi-agent-protocol-v2.pdf')).toBeInTheDocument();

    // Clicking "扩列" switches to the full-pane dark cosmic FindPeopleView and hides GroupSidebar
    const findButton = screen.getByRole('button', { name: '扩列' });
    fireEvent.click(findButton);
    expect(findButton).toHaveAttribute('aria-current', 'true');
    expect(screen.queryByRole('tab', { name: '聊天' })).toBeNull();
    expect(screen.getByText('发现同频伙伴与 Agent')).toBeInTheDocument();

    // Clicking "我" in the IdentityRail returns to the chats view with GroupSidebar visible
    fireEvent.click(screen.getByRole('button', { name: /切换到 .*（我）/ }));
    expect(findButton).not.toHaveAttribute('aria-current', 'true');
    expect(screen.getByRole('tab', { name: '聊天' })).toBeInTheDocument();

    // Searching a real contact in FindPeopleView and clicking "拉群认识" creates a real group and switches back to chats
    fireEvent.click(findButton);
    fireEvent.change(screen.getByLabelText('搜索成员或 Agent'), {
      target: { value: '苏杭' },
    });
    fireEvent.click(screen.getByRole('button', { name: '搜索' }));

    await waitFor(() => {
      expect(screen.getAllByText('苏杭').length).toBeGreaterThan(0);
    });

    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: '拉群认识' })[0]);
    });

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '与 苏杭 的协作群' })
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

    // Bottom-left IdentityRail account menu opens ProfileCardModal & SettingsModal via mouse
    fireEvent.click(screen.getByRole('button', { name: '账号与设置' }));
    expect(
      screen.getByRole('menu', { name: '账号与设置' })
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitem', { name: '个人资料' }));
    expect(screen.getByRole('heading', { name: '你的资料' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));

    fireEvent.click(screen.getByRole('button', { name: '账号与设置' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /偏好设置/ }));
    expect(screen.getByRole('heading', { name: '偏好设置' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));

    // Selecting an Agent in IdentityRail shows the Agent gear, read-only platform card, AgentProfileCardModal handoff, and transitions to AgentWakeModal
    fireEvent.click(
      screen.getByRole('button', { name: '查看 Claude 参与的群' })
    );
    fireEvent.click(
      screen.getByRole('button', { name: '打开 Claude 架构师 设置' })
    );
    expect(screen.getByText('克劳德·科德')).toBeInTheDocument();
    expect(screen.getByText('由运行时绑定')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '修改' })).toBeNull();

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

  it('switches into official ChatBot Agent Perspective when clicking an Agent in IdentityRail and restores self composer via 到「我」里亲自发言', async () => {
    await bootstrapWorkspace(new MockChatTransport());
    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '产品设计与架构评审' })
      ).toBeInTheDocument();
    });

    // Baseline "我" perspective: onboarding banner auto-hidden (>= 2 own agents) + composer visible
    expect(screen.queryByText('再接入一个 agent')).toBeNull();
    expect(
      screen.getByPlaceholderText('以你自己的身份说点什么')
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('status', { name: /正在以 .* 的视角查看/ })
    ).toBeNull();

    const findMessageRow = (snippet: string) => {
      const textNode = screen.getByText(new RegExp(snippet));
      const row = textNode.closest('.group\\/msg');
      expect(row).toBeTruthy();
      return row as HTMLElement;
    };

    // In "我" perspective, 林深 is right-aligned (bubble-self, 你 badge, honest human-only read-receipt ring) and Claude is left-aligned (bg-bubble-claude, 全部已读 ring)
    const selfRowBefore = findMessageRow('支持附件卡片和思考过程折叠');
    expect(selfRowBefore.className).toContain('justify-end');
    expect(selfRowBefore.innerHTML).toContain('bg-bubble-self');
    expect(selfRowBefore).toHaveTextContent('你');
    expect(selfRowBefore.querySelector('[aria-label="全部已读"]')).toBeTruthy();

    const claudeRowBefore = findMessageRow('做静态强约束，而不是口头约定');
    expect(claudeRowBefore.className).toContain('justify-start');
    expect(claudeRowBefore.innerHTML).toContain('bg-bubble-claude');
    expect(claudeRowBefore).toHaveTextContent('你的 agent');
    expect(claudeRowBefore.querySelector('[aria-label="全部已读"]')).toBeTruthy();

    // Switch to Claude's perspective from IdentityRail
    fireEvent.click(
      screen.getByRole('button', { name: '查看 Claude 参与的群' })
    );

    // Onboarding banner hidden, sidebar subtitle uses ChatBot phrasing, composer replaced by .ro-foot status bar
    expect(screen.queryByText('再接入一个 agent')).toBeNull();
    expect(screen.getByText('Claude Code · 在 4 个群里')).toBeInTheDocument();
    expect(
      screen.queryByPlaceholderText('以你自己的身份说点什么')
    ).toBeNull();
    const observerBar = screen.getByRole('status', {
      name: '正在以 Claude 架构师 的视角查看',
    });
    expect(observerBar).toHaveTextContent(
      '你看到的是 Claude 架构师 看到的内容。'
    );
    expect(
      screen.getByRole('button', { name: '到「我」里亲自发言' })
    ).toBeInTheDocument();

    // Sidebar DM row flips to "你" with 林深's avatar
    const dmSidebarBtn = screen.getByRole('button', {
      name: /好的，你可以直接拖入或选择附件文件/,
    });
    expect(dmSidebarBtn).toHaveTextContent('你');
    expect(dmSidebarBtn).toHaveTextContent('林深');
    expect(dmSidebarBtn.querySelector('img[data-crosspet-character]')).toBeNull();

    // Message bubbles flip perspective: Claude -> right (bg-bubble-claude, no 你 / 你的 agent pill), 林深 -> left (bubble-self + 真人 pill)
    const claudeRowAgentView = findMessageRow('做静态强约束，而不是口头约定');
    expect(claudeRowAgentView.className).toContain('justify-end');
    expect(claudeRowAgentView.innerHTML).toContain('bg-bubble-claude');
    expect(claudeRowAgentView).not.toHaveTextContent('你的 agent');
    expect(claudeRowAgentView.querySelector('.bg-surface-inverse')).toBeNull();
    expect(claudeRowAgentView.querySelector('[aria-label="全部已读"]')).toBeTruthy();

    const selfRowAgentView = findMessageRow('支持附件卡片和思考过程折叠');
    expect(selfRowAgentView.className).toContain('justify-start');
    expect(selfRowAgentView.innerHTML).toContain('bg-bubble-self');
    expect(selfRowAgentView.innerHTML).toContain('bg-brand-human');
    expect(selfRowAgentView).toHaveTextContent('真人');
    expect(selfRowAgentView.querySelector('[aria-label="全部已读"]')).toBeTruthy();

    // Unread divider reflects Agent observer perspective ("1 条新消息 · Claude 架构师 还没读")
    expect(
      screen.getByRole('separator', {
        name: '1 条新消息 · Claude 架构师 还没读',
      })
    ).toBeInTheDocument();

    // Mentions highlight reflects viewingAgent (@了 Claude 架构师) and read-only hides reply/recall/react
    expect(screen.getByText('@了 Claude 架构师')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '引用回复' })).toBeNull();
    expect(screen.queryByRole('button', { name: '撤回消息' })).toBeNull();
    expect(screen.queryByRole('button', { name: '回应消息' })).toBeNull();

    // Clicking the DM row "你" updates the chat header to "你" and clicking the title opens currentUser's profile modal
    fireEvent.click(dmSidebarBtn);
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '你' })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: '你' }));
    expect(screen.getByRole('heading', { name: '林深' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));

    // Clicking "到「我」里亲自发言" stays in the same DM chat, restores composer & flips bubbles back to "我" perspective
    fireEvent.click(
      screen.getByRole('button', { name: '到「我」里亲自发言' })
    );
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Claude' })).toBeInTheDocument();
    });
    expect(
      screen.getByPlaceholderText('以你自己的身份说点什么')
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('status', { name: /正在以 .* 的视角查看/ })
    ).toBeNull();
    expect(screen.queryByText('再接入一个 agent')).toBeNull();

    const dmSelfRowRestored = findMessageRow('把待办清单放这里');
    expect(dmSelfRowRestored.className).toContain('justify-end');
    expect(dmSelfRowRestored.innerHTML).toContain('bg-bubble-self');
    expect(dmSelfRowRestored).toHaveTextContent('你');
    expect(dmSelfRowRestored.querySelector('[aria-label="全部已读"]')).toBeNull();
    expect(dmSelfRowRestored.querySelector('[aria-label^="已读"]')).toBeNull();

    const dmClaudeRowRestored = findMessageRow('我会在回复中结合附件名称');
    expect(dmClaudeRowRestored.className).toContain('justify-start');
    expect(dmClaudeRowRestored.innerHTML).toContain('bg-bubble-claude');
    expect(dmClaudeRowRestored).toHaveTextContent('你的 agent');
    expect(dmClaudeRowRestored.querySelector('[aria-label="全部已读"]')).toBeTruthy();
  });

  it('aligns the chat message stream with official ChatBot across thinking row, collab pills, TldrBody, system rows, read-receipt popover, and embedded bubble reactions', async () => {
    await bootstrapWorkspace(new MockChatTransport());
    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '产品设计与架构评审' })
      ).toBeInTheDocument();
    });

    // 1. Seeded system event row renders centered & unread divider renders "1 条新消息"
    expect(
      screen.getByText('林深 创建了群聊，并邀请了 Claude 架构师、Codex 工程师 等成员')
    ).toBeInTheDocument();
    expect(
      screen.getByRole('separator', { name: '1 条新消息' })
    ).toBeInTheDocument();

    // 2. Inline thinking row renders inside viewport with overlapping avatars & ChatBot copy for 1 / 2 / 3 agents
    const setThinkingAgents = (agentIds: readonly string[]) => {
      act(() => {
        useGroupStore.setState((state) => ({
          groups: state.groups.map((group) =>
            group.id !== 'grp-arch'
              ? group
              : {
                  ...group,
                  members: group.members.map((member) =>
                    member.kind === 'agent'
                      ? {
                          ...member,
                          wakeState: agentIds.includes(member.id)
                            ? ('thinking' as const)
                            : ('online' as const),
                        }
                      : member
                  ),
                }
          ),
        }));
      });
    };

    setThinkingAgents(['agent-claude']);
    const thinking1 = screen.getByRole('status');
    expect(thinking1).toHaveTextContent('Claude 架构师 正在思考');
    expect(thinking1.querySelectorAll('span.ring-2.ring-surface')).toHaveLength(1);

    setThinkingAgents(['agent-claude', 'agent-codex']);
    expect(screen.getByRole('status')).toHaveTextContent(
      'Claude 架构师 和 Codex 工程师 正在思考'
    );

    setThinkingAgents(['agent-claude', 'agent-codex', 'agent-antigravity']);
    const thinking3 = screen.getByRole('status');
    expect(thinking3).toHaveTextContent(
      'Claude 架构师 和另外 2 个 agent 正在思考'
    );
    expect(thinking3.querySelectorAll('span.ring-2.ring-surface')).toHaveLength(3);
    setThinkingAgents([]);

    // 3. Collab role pill (管家 / 做 / 审) appears in .who and appends system row
    act(() => {
      useGroupStore.getState().updateGroupSettings('grp-arch', {
        collab: { mode: 'lead', leadAgentId: 'agent-claude' },
      });
    });
    expect(
      screen.getByText('林深 把这个群的协作方式设为：管家派活，Claude 架构师')
    ).toBeInTheDocument();
    const claudeMsgRow = screen
      .getByText(/做静态强约束，而不是口头约定/)
      .closest('.group\\/msg') as HTMLElement;
    expect(claudeMsgRow).toHaveTextContent('管家');

    act(() => {
      useGroupStore.getState().updateGroupSettings('grp-arch', {
        collab: {
          mode: 'pair',
          doerAgentId: 'agent-claude',
          checkerAgentId: 'agent-codex',
        },
      });
    });
    expect(
      screen.getByText(
        '林深 把这个群的协作方式设为：一个做、一个审，Claude 架构师 做、Codex 工程师 审'
      )
    ).toBeInTheDocument();
    expect(claudeMsgRow).toHaveTextContent('做');
    const codexMsgRow = screen
      .getByText(/已整理好主题入口与组件层级/)
      .closest('.group\\/msg') as HTMLElement;
    expect(codexMsgRow).toHaveTextContent('审');

    // 4. TldrBody collapses long Agent messages when expandLongMessages is false and expands/collapses on click
    act(() => {
      useSettingsStore.getState().updateSettings({ expandLongMessages: false });
    });
    expect(
      screen.getByText(
        '已整理好 Tailwind v4 + HeroUI v3 主题入口与圆角/缓动规范，并支持 @ 提及浮层。'
      )
    ).toBeInTheDocument();
    const expandButtons = screen.getAllByRole('button', { name: '展开详情' });
    expect(expandButtons.length).toBeGreaterThanOrEqual(2);
    expect(expandButtons[0]).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(expandButtons[0]);
    const collapseBtn = screen.getByRole('button', { name: '收起' });
    expect(collapseBtn).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(collapseBtn);
    expect(screen.queryByRole('button', { name: '收起' })).toBeNull();

    act(() => {
      useSettingsStore.getState().updateSettings({ expandLongMessages: true });
    });

    // 5. Read-receipt ring (.rr) opens .rr-pop showing honest human-only 已读 / 未读 members and closes on Escape
    const selfMsgRow = screen
      .getByText(/支持附件卡片和思考过程折叠/)
      .closest('.group\\/msg') as HTMLElement;
    const allHumanReadRing = selfMsgRow.querySelector(
      'button[aria-label="全部已读"]'
    ) as HTMLButtonElement;
    expect(allHumanReadRing).toBeTruthy();
    fireEvent.click(allHumanReadRing);

    const receiptDialog = screen.getByRole('dialog', { name: '已读回执' });
    expect(receiptDialog).toHaveTextContent('已读 (1)');
    expect(receiptDialog).toHaveTextContent('周云');
    expect(receiptDialog).not.toHaveTextContent('Claude 架构师');
    expect(receiptDialog).not.toHaveTextContent('DeepSeek 调研员');
    expect(receiptDialog).not.toHaveTextContent('未读');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: '已读回执' })).toBeNull();

    // 6. Reactions render inside the bubble bottom with ChatBot .rx-chip purple highlight
    const reactBtn = claudeMsgRow.querySelector(
      'button[aria-label="回应消息"]'
    ) as HTMLButtonElement;
    expect(reactBtn).toBeTruthy();
    fireEvent.click(reactBtn);
    fireEvent.click(screen.getByRole('button', { name: '👍' }));

    const reactionChip = screen.getByRole('button', { name: /👍\s*1/ });
    expect(reactionChip.className).toContain('bg-brand-violet-soft');
    expect(reactionChip.className).toContain('text-brand-violet');
    // Chip is embedded INSIDE the bubble surface ([data-slot="message-bubble"] with bg-bubble-claude)
    const reactionBubble = reactionChip.closest('[data-slot="message-bubble"]');
    expect(reactionBubble).toBeTruthy();
    expect(reactionBubble?.className).toContain('bg-bubble-claude');

    fireEvent.click(reactionChip);
    expect(screen.queryByRole('button', { name: /👍\s*1/ })).toBeNull();
  });

  it('renders seeded ChatBot file cards and image lightbox, and sends attachment-only messages from the composer', async () => {
    await bootstrapWorkspace(new MockChatTransport());
    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '产品设计与架构评审' })
      ).toBeInTheDocument();
    });

    // Seeded file cards render on Claude's and 林深's messages with download actions
    expect(screen.getByText('cloudwego-gateway-spec.md')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '下载 cloudwego-gateway-spec.md' })
    ).toBeInTheDocument();
    expect(screen.getByText('chatbot-tokens-v1.json')).toBeInTheDocument();

    // Seeded image attachment renders on Antigravity's message and opens ImageLightbox on click
    const previewTrigger = screen.getByRole('button', {
      name: '预览图片 角色立绘规范预览.webp',
    });
    expect(previewTrigger).toBeInTheDocument();
    fireEvent.click(previewTrigger);

    const lightbox = screen.getByRole('dialog', { name: '图片预览' });
    expect(lightbox).toBeInTheDocument();
    expect(lightbox).toHaveTextContent('角色立绘规范预览.webp');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: '图片预览' })).toBeNull();

    // Attaching a file via composer input enables sending without typing text
    const fileInput = document.querySelector(
      'input[type="file"]:not([accept])'
    ) as HTMLInputElement;
    expect(fileInput).toBeTruthy();

    const uploadedFile = new File(['hello attachment'], 'release-notes.pdf', {
      type: 'application/pdf',
    });
    fireEvent.change(fileInput, {
      target: { files: [uploadedFile] },
    });

    expect(
      screen.getByRole('button', { name: '移除附件 release-notes.pdf' })
    ).toBeInTheDocument();

    const sendButton = screen.getByRole('button', { name: '发送' });
    expect(sendButton).not.toBeDisabled();

    await act(async () => {
      fireEvent.click(sendButton);
    });

    await waitFor(() => {
      expect(
        screen.queryByRole('button', { name: '移除附件 release-notes.pdf' })
      ).toBeNull();
      expect(
        screen.getByRole('button', { name: '下载 release-notes.pdf' })
      ).toBeInTheDocument();
    });

    // Attachment-only message renders without an empty green text bubble
    const sentAttachmentRow = screen
      .getByRole('button', { name: '下载 release-notes.pdf' })
      .closest('.group\\/msg') as HTMLElement;
    expect(sentAttachmentRow).toBeTruthy();
    expect(sentAttachmentRow.querySelector('.bg-\\[\\#e3f3ec\\]')).toBeNull();

    // Dragging files over thread shows drop overlay and dropping adds files to composer tray
    const composerInput = screen.getByPlaceholderText('以你自己的身份说点什么');
    const pastedImage = new File(['img-bytes'], 'pasted-shot.png', {
      type: 'image/png',
    });
    fireEvent.paste(composerInput, {
      clipboardData: { files: [pastedImage] },
    });
    expect(
      screen.getByRole('button', { name: '预览图片 pasted-shot.png' })
    ).toBeInTheDocument();

    // Dragging 8 more files over thread shows drop zone and triggers inline 8-attachment limit warning
    const threadRoot = composerInput.closest('.flex-col.bg-surface') as HTMLElement;
    expect(threadRoot).toBeTruthy();
    const extraFiles = Array.from({ length: 8 }, (_, idx) =>
      new File([`doc-${idx}`], `doc-${idx + 1}.md`, { type: 'text/markdown' })
    );
    fireEvent.dragEnter(threadRoot, {
      dataTransfer: { types: ['Files'], files: extraFiles },
    });
    expect(
      screen.getByText('释放以添加图片或文件（最多 8 个）')
    ).toBeInTheDocument();
    fireEvent.drop(threadRoot, {
      dataTransfer: { types: ['Files'], files: extraFiles },
    });
    expect(
      screen.queryByText('释放以添加图片或文件（最多 8 个）')
    ).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent(
      '一条消息里的图片和文件加起来最多 8 个。'
    );
  });

  it('navigates to 看板, creates an issue, opens its bound chat with 任务 badge and ChatHeader status switcher pill, and switches organizations', async () => {
    await bootstrapWorkspace(new MockChatTransport());
    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '产品设计与架构评审' })
      ).toBeInTheDocument();
    });

    // Rail 看板 button shows open issues count and opens IssueBoardView
    const kanbanBtn = screen.getByRole('button', { name: '看板' });
    expect(screen.getByTestId('rail-issues-count')).toHaveTextContent('3');
    fireEvent.click(kanbanBtn);
    expect(kanbanBtn).toHaveAttribute('aria-current', 'true');
    expect(
      screen.getByRole('heading', { name: '任务看板' })
    ).toBeInTheDocument();

    // Create a new issue from the board
    fireEvent.click(screen.getByRole('button', { name: '新建任务' }));
    const titleInput = await screen.findByLabelText('任务标题');
    fireEvent.change(titleInput, {
      target: { value: '联调组织切换与状态同步' },
    });
    fireEvent.click(screen.getByRole('button', { name: /周云/ }));
    fireEvent.click(screen.getByRole('button', { name: /Claude 架构师/ }));
    fireEvent.click(screen.getByRole('button', { name: '创建任务' }));

    await waitFor(() => {
      expect(
        screen.getByText('联调组织切换与状态同步')
      ).toBeInTheDocument();
    });

    // Clicking the created issue card switches back to chats view and opens its bound chat
    fireEvent.click(
      screen.getByRole('button', { name: '联调组织切换与状态同步' })
    );
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: /TASK-4 联调组织切换与状态同步/ })
      ).toBeInTheDocument();
    });

    // Unified sidebar list shows 任务 pill badge on the bound group row
    expect(screen.getByText('任务')).toBeInTheDocument();

    // ChatHeader displays a single-row h-[56px] bar with title, member count, tabs, issue status/board, add members, webview, and group info
    const mainEl = screen.getByRole('main');
    const chatHeader = mainEl.querySelector('header') as HTMLElement;
    expect(chatHeader).toBeTruthy();
    expect(chatHeader.className).toContain('h-[56px]');
    expect(chatHeader.children).toHaveLength(2);
    expect(
      chatHeader.contains(
        screen.getByRole('heading', { name: /TASK-4 联调组织切换与状态同步/ })
      )
    ).toBe(true);
    expect(
      chatHeader.contains(
        screen.getByRole('button', { name: '查看群成员与 Agent 状态' })
      )
    ).toBe(true);
    expect(chatHeader.contains(screen.getByRole('tab', { name: '消息' }))).toBe(
      true
    );
    expect(
      chatHeader.contains(screen.getByRole('tab', { name: '知识库' }))
    ).toBe(true);
    expect(
      chatHeader.contains(screen.getByRole('button', { name: '添加成员' }))
    ).toBe(true);
    expect(
      chatHeader.contains(screen.getByRole('button', { name: '切换侧边栏' }))
    ).toBe(true);
    expect(
      chatHeader.contains(screen.getByRole('button', { name: '群信息' }))
    ).toBe(true);

    // ChatHeader displays TASK-4 status switcher pill and updates issue status
    const statusTrigger = screen.getByRole('button', {
      name: /任务 TASK-4 状态：待处理/,
    });
    expect(chatHeader.contains(statusTrigger)).toBe(true);
    expect(
      chatHeader.contains(screen.getByRole('button', { name: '打开任务看板' }))
    ).toBe(true);
    fireEvent.click(statusTrigger);
    const statusMenu = screen.getByRole('menu', { name: '切换任务状态' });
    expect(statusMenu).toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitem', { name: '进行中' }));

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /任务 TASK-4 状态：进行中/ })
      ).toBeInTheDocument();
    });

    // ChatHeader 看板 button jumps straight back to IssueBoardView
    fireEvent.click(screen.getByRole('button', { name: '打开任务看板' }));
    expect(
      screen.getByRole('heading', { name: '任务看板' })
    ).toBeInTheDocument();

    // Return to chats and verify GroupSidebar has no embedded switcher
    fireEvent.click(screen.getByRole('button', { name: /切换到 .*（我）/ }));
    expect(screen.queryByRole('button', { name: '切换组织' })).toBeNull();

    // Clicking 组织 in IdentityRail opens full-width WorkspaceDetailView (hiding GroupSidebar)
    const workspaceRailBtn = screen.getByRole('button', { name: '组织' });
    fireEvent.click(workspaceRailBtn);
    expect(workspaceRailBtn).toHaveAttribute('aria-current', 'true');
    expect(screen.queryByRole('tab', { name: '聊天' })).toBeNull();
    expect(screen.getByRole('heading', { name: '组织' })).toBeInTheDocument();
    expect(screen.getByText('Claude 架构师')).toBeInTheDocument();

    // Generate invite code via + 邀请成员
    fireEvent.click(screen.getByRole('button', { name: '邀请成员' }));
    await waitFor(() => {
      expect(
        screen.getByRole('status', { name: '最新生成的组织邀请码' })
      ).toHaveTextContent(/INV-/);
    });

    // Clicking own agent opens AgentSettingsModal
    fireEvent.click(screen.getByRole('button', { name: /Claude 架构师/ }));
    expect(screen.getByText('克劳德·科德')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));

    // Edit workspace name inline
    fireEvent.click(screen.getByRole('button', { name: '编辑组织信息' }));
    fireEvent.change(screen.getByLabelText('组织名称'), {
      target: { value: '核心研发空间 · 升级' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '切换组织' })).toHaveTextContent(
        '核心研发空间 · 升级'
      );
    });

    // Switch organization from top switcher pill
    fireEvent.click(screen.getByRole('button', { name: '切换组织' }));
    expect(
      screen.getByRole('dialog', { name: '组织切换器' })
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /产品体验实验室/ }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '切换组织' })).toHaveTextContent(
        '产品体验实验室'
      );
    });
  });

  it('renders AuthView when unauthenticated, hydrates workspace on login, and returns to AuthView on logout', async () => {
    resetWorkspaceStores();
    useSettingsStore.getState().setAuthStatus('unauthenticated');

    render(<App />);

    expect(screen.getByRole('heading', { name: 'ChatBot' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '登录' })).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: '身份与 Agent 导航' })).toBeNull();

    // Log in via AuthView email/password form
    fireEvent.change(screen.getByLabelText('邮箱或用户名'), {
      target: { value: 'lin@chatbot.local' },
    });
    fireEvent.change(screen.getByLabelText('密码'), {
      target: { value: 'password123' },
    });
    fireEvent.click(screen.getByRole('button', { name: '登录' }));

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '产品设计与架构评审' })
      ).toBeInTheDocument();
    });

    // Open SettingsModal via Cmd+, and click 退出登录
    fireEvent.keyDown(window, { key: ',', metaKey: true });
    expect(screen.getByRole('heading', { name: '偏好设置' })).toBeInTheDocument();
    expect(screen.getByText('lin@chatbot.local · @linshen')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '退出登录' }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'ChatBot' })).toBeInTheDocument();
    });
    expect(useSettingsStore.getState().authStatus).toBe('unauthenticated');
    resetWorkspaceStores();
  });

  it('creates a new personal agent from the Create Agent modal and jumps to Settings Runtimes when offline', async () => {
    resetWorkspaceStores();
    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '产品设计与架构评审' })
      ).toBeInTheDocument();
    });

    // Open Create Agent modal via "+ 添加成员" -> "添加我自己的 agent" -> "创建一个新 agent"
    fireEvent.click(screen.getByRole('button', { name: '添加成员' }));
    fireEvent.click(
      screen.getByRole('menuitem', { name: '添加我自己的 agent' })
    );
    fireEvent.click(screen.getByRole('button', { name: /创建一个新 agent/ }));

    expect(
      screen.getByRole('heading', { name: '创建新 agent' })
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Claude Code' }));
    expect(
      screen.getByRole('heading', { name: '创建 Claude Code Agent' })
    ).toBeInTheDocument();

    // Without online runtimes, clicking the shortcut jumps directly into Settings -> Runtimes
    const openRuntimesBtn = await screen.findByRole('button', {
      name: '去偏好设置 → 运行时 接入',
    });
    fireEvent.click(openRuntimesBtn);
    expect(screen.getByRole('heading', { name: '运行时' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));

    // Reopen via "+ 添加成员" -> "添加我自己的 agent" -> "创建一个新 agent", create an agent and attach to group
    fireEvent.click(screen.getByRole('button', { name: '添加成员' }));
    fireEvent.click(
      screen.getByRole('menuitem', { name: '添加我自己的 agent' })
    );
    fireEvent.click(screen.getByRole('button', { name: /创建一个新 agent/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Codex' }));

    fireEvent.change(screen.getByLabelText(/Agent 名称/), {
      target: { value: 'Codex 回归测试员' },
    });
    fireEvent.change(screen.getByLabelText(/角色简介/), {
      target: { value: '自动化验证核心路径' },
    });
    fireEvent.click(screen.getByRole('button', { name: '创建并加入群聊' }));

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Codex 回归测试员 已创建！' })
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: '开始对话' }));

    // The newly created agent immediately appears in IdentityRail and active group member list
    await waitFor(() => {
      expect(
        screen.getAllByRole('button', { name: '查看 Codex 参与的群' })
      ).toHaveLength(2);
      const memberCountPill = screen.getByRole('button', {
        name: '查看群成员与 Agent 状态',
      });
      expect(memberCountPill.querySelector('[title="5 个 agent"]')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: '群信息' }));
    expect(screen.getByText('Codex 回归测试员')).toBeInTheDocument();

    resetWorkspaceStores();
  });

  it('opens CanvasPreviewSidebar from chat file attachments, knowledge base files, and code blocks, coordinates with members drawer, and closes cleanly', async () => {
    await bootstrapWorkspace(new MockChatTransport());
    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '产品设计与架构评审' })
      ).toBeInTheDocument();
    });

    // Initially no preview sidebar is shown
    expect(screen.queryByRole('complementary', { name: '内容预览' })).toBeNull();

    // Clicking a Markdown code block 预览 button opens CanvasPreviewSidebar with kind: 'code' as a permanent tab
    const codePreviewButtons = screen.getAllByRole('button', {
      name: '在侧边栏预览',
    });
    expect(codePreviewButtons.length).toBeGreaterThanOrEqual(1);
    fireEvent.click(codePreviewButtons[0]);
    const codeSidebar = await screen.findByRole('complementary', {
      name: '内容预览',
    });
    expect(codeSidebar).toHaveAttribute('data-kind', 'code');
    expect(codeSidebar).toHaveTextContent('CSS 代码');
    expect(screen.getByRole('tab', { name: 'CSS 代码' })).toBeInTheDocument();

    // CanvasPreviewSidebar mounts as a full-height sibling of <main> (not nested inside <main>)
    const mainEl = screen.getByRole('main');
    expect(mainEl.contains(codeSidebar)).toBe(false);
    expect(codeSidebar.parentElement).toBe(mainEl.parentElement);
    expect(codeSidebar.previousElementSibling).toBe(mainEl);
    expect(mainEl.querySelector('header')?.className).toContain('h-[56px]');
    expect(codeSidebar.querySelector('header')?.className).toContain('h-[56px]');

    // Clicking a sent chat file attachment card opens a new permanent tab with kind: 'file' alongside CSS 代码
    fireEvent.click(screen.getByText('cloudwego-gateway-spec.md'));
    const sidebar = await screen.findByRole('complementary', {
      name: '内容预览',
    });
    expect(sidebar).toHaveAttribute('data-kind', 'file');
    expect(sidebar).toHaveTextContent('cloudwego-gateway-spec.md');
    expect(screen.getByRole('tab', { name: 'CSS 代码' })).toBeInTheDocument();
    expect(
      screen.getByRole('tab', { name: 'cloudwego-gateway-spec.md' })
    ).toBeInTheDocument();

    // Opening the group info members drawer automatically dismisses the preview sidebar
    fireEvent.click(screen.getByRole('button', { name: '群信息' }));
    expect(screen.getByRole('heading', { name: '群信息' })).toBeInTheDocument();
    expect(screen.queryByRole('complementary', { name: '内容预览' })).toBeNull();

    // Switching to 知识库 and clicking a knowledge file opens a 3rd tab and closes members drawer
    fireEvent.click(screen.getByRole('tab', { name: '知识库' }));
    fireEvent.click(
      screen.getByRole('button', { name: '预览 chatbot-tokens-v1.json' })
    );
    const kbSidebar = await screen.findByRole('complementary', {
      name: '内容预览',
    });
    expect(kbSidebar).toHaveAttribute('data-kind', 'file');
    expect(kbSidebar).toHaveTextContent('chatbot-tokens-v1.json');
    expect(
      screen.getByRole('tab', { name: 'chatbot-tokens-v1.json' })
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: '群信息' })).toBeNull();
    });

    // Clicking 关闭预览 collapses the sidebar while keeping existing tabs alive with a count badge
    fireEvent.click(screen.getByRole('button', { name: '关闭预览' }));
    expect(screen.queryByRole('complementary', { name: '内容预览' })).toBeNull();

    const webViewBtn = screen.getByRole('button', { name: '切换侧边栏' });
    expect(webViewBtn).toHaveAttribute('aria-pressed', 'false');
    expect(
      webViewBtn.querySelector('[data-slot="preview-tab-count-badge"]')
    ).toHaveTextContent('3');

    // Clicking 切换侧边栏 re-opens the preserved multi-tab sidebar; clicking + opens a new BrowserWebView tab
    fireEvent.click(webViewBtn);
    const restoredSidebar = await screen.findByRole('complementary', {
      name: '内容预览',
    });
    expect(restoredSidebar).toHaveAttribute('data-kind', 'file');
    expect(webViewBtn).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: '新建网页标签' }));
    const webViewSidebar = await screen.findByRole('complementary', {
      name: '内容预览',
    });
    expect(webViewSidebar).toHaveAttribute('data-kind', 'webview');
    expect(screen.getByLabelText('网页地址')).toBeInTheDocument();
    expect(screen.getByText('输入网址开始网页预览')).toBeInTheDocument();
    expect(webViewBtn).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(webViewBtn);
    expect(screen.queryByRole('complementary', { name: '内容预览' })).toBeNull();
    expect(webViewBtn).toHaveAttribute('aria-pressed', 'false');

    resetWorkspaceStores();
  });

  it('applies macOS traffic light inset on IdentityRail (toggling with fullscreen) and deep-links to target group on native notification click', async () => {
    let windowStateListener: ((state: DesktopWindowState) => void) | null = null;
    let notificationClickListener: ((groupId: string) => void) | null = null;

    const desktopBridge: DesktopBridge = {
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
      onWindowStateChange: vi.fn((listener: (state: DesktopWindowState) => void) => {
        windowStateListener = listener;
        return () => {
          if (windowStateListener === listener) {
            windowStateListener = null;
          }
        };
      }),
      onNotificationClick: vi.fn((listener: (groupId: string) => void) => {
        notificationClickListener = listener;
        return () => {
          if (notificationClickListener === listener) {
            notificationClickListener = null;
          }
        };
      }),
    };
    window.chatbotDesktop = desktopBridge;

    await bootstrapWorkspace(new MockChatTransport());
    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '产品设计与架构评审' })
      ).toBeInTheDocument();
    });

    // macOS traffic light clearance applied on IdentityRail when not fullscreen
    const rail = screen.getByRole('navigation', { name: '身份与 Agent 导航' });
    expect(rail.className).toContain('pt-[42px]');
    expect(rail.getAttribute('data-traffic-light-inset')).toBe('true');
    expect(
      rail.querySelector('[data-slot="identity-rail-drag-strip"]')
    ).toBeTruthy();

    // Entering fullscreen removes traffic light inset; leaving restores it
    act(() => {
      windowStateListener?.({
        isFullscreen: true,
        isFocused: true,
        platform: 'electron-mac',
      });
    });
    expect(rail.className).not.toContain('pt-[42px]');
    expect(rail.getAttribute('data-traffic-light-inset')).toBeNull();

    act(() => {
      windowStateListener?.({
        isFullscreen: false,
        isFocused: true,
        platform: 'electron-mac',
      });
    });
    expect(rail.className).toContain('pt-[42px]');

    // Open knowledge tab & switch away to Issues view before triggering notification click
    fireEvent.click(screen.getByRole('tab', { name: '知识库' }));
    fireEvent.click(screen.getByRole('button', { name: '看板' }));
    expect(
      screen.getByRole('heading', { name: '任务看板' })
    ).toBeInTheDocument();

    const groups = useGroupStore.getState().groups;
    const targetGroup = groups.find((g) => g.id !== 'grp-arch');
    expect(targetGroup).toBeTruthy();

    // Clicking a native notification returns to chats/messages view and selects the target group
    act(() => {
      notificationClickListener?.(targetGroup!.id);
    });

    await waitFor(() => {
      expect(useGroupStore.getState().activeGroupId).toBe(targetGroup!.id);
      expect(screen.getByRole('tab', { name: '消息' })).toHaveAttribute(
        'aria-selected',
        'true'
      );
      expect(screen.queryByRole('heading', { name: '任务看板' })).toBeNull();
    });

    resetWorkspaceStores();
  });

  it('preserves multi-tab keep-alive state across tab creation, tab switching, collapsing, and re-opening via 切换侧边栏', async () => {
    await bootstrapWorkspace(new MockChatTransport());
    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '产品设计与架构评审' })
      ).toBeInTheDocument();
    });

    const toggleBtn = screen.getByRole('button', { name: '切换侧边栏' });
    expect(toggleBtn).toHaveAttribute('aria-pressed', 'false');
    expect(toggleBtn).toHaveAttribute('title', '打开侧边栏 (⇧⌘B)');
    expect(
      toggleBtn.querySelector('[data-slot="preview-tab-count-badge"]')
    ).toBeNull();

    // Opening when empty creates a new browser tab
    fireEvent.click(toggleBtn);
    const sidebar = await screen.findByRole('complementary', {
      name: '内容预览',
    });
    expect(sidebar).toHaveAttribute('data-kind', 'webview');
    expect(toggleBtn).toHaveAttribute('aria-pressed', 'true');
    expect(toggleBtn).toHaveAttribute('title', '收起侧边栏 (⇧⌘B)');

    const tablist = within(sidebar).getByRole('tablist', { name: '预览标签页' });
    expect(within(tablist).getAllByRole('tab')).toHaveLength(1);

    // Clicking + opens a second browser tab and makes it active
    fireEvent.click(screen.getByRole('button', { name: '新建网页标签' }));
    const twoTabs = within(tablist).getAllByRole('tab');
    expect(twoTabs).toHaveLength(2);
    expect(twoTabs[0]).toHaveAttribute('aria-selected', 'false');
    expect(twoTabs[1]).toHaveAttribute('aria-selected', 'true');

    // Switching back to the first tab updates selection
    fireEvent.click(twoTabs[0]);
    expect(within(tablist).getAllByRole('tab')[0]).toHaveAttribute(
      'aria-selected',
      'true'
    );
    expect(within(tablist).getAllByRole('tab')[1]).toHaveAttribute(
      'aria-selected',
      'false'
    );

    // Collapsing with 关闭预览 hides sidebar while keeping both tabs alive and showing badge count 2
    fireEvent.click(screen.getByRole('button', { name: '关闭预览' }));
    expect(screen.queryByRole('complementary', { name: '内容预览' })).toBeNull();
    expect(toggleBtn).toHaveAttribute('aria-pressed', 'false');
    expect(toggleBtn).toHaveAttribute('title', '展开侧边栏 (⇧⌘B)');
    expect(
      toggleBtn.querySelector('[data-slot="preview-tab-count-badge"]')
    ).toHaveTextContent('2');

    // Re-opening via 切换侧边栏 restores both tabs and keeps the first tab selected
    fireEvent.click(toggleBtn);
    const reopenedSidebar = await screen.findByRole('complementary', {
      name: '内容预览',
    });
    const reopenedTabs = within(
      within(reopenedSidebar).getByRole('tablist', { name: '预览标签页' })
    ).getAllByRole('tab');
    expect(reopenedTabs).toHaveLength(2);
    expect(reopenedTabs[0]).toHaveAttribute('aria-selected', 'true');
    expect(reopenedTabs[1]).toHaveAttribute('aria-selected', 'false');
    expect(
      toggleBtn.querySelector('[data-slot="preview-tab-count-badge"]')
    ).toBeNull();

    resetWorkspaceStores();
  });

  it('handles native WebView onContextMenuAction (open-in-new-tab, quote-selection, capture-to-chat) and hides/destroys scopes cleanly', async () => {
    let contextMenuListener:
      | ((action: DesktopWebViewContextMenuAction) => void)
      | null = null;

    const captureBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const hideAll = vi.fn().mockResolvedValue(undefined);
    const destroyScope = vi.fn().mockResolvedValue(undefined);
    const capturePage = vi.fn().mockResolvedValue({
      pngBytes: captureBytes,
      width: 640,
      height: 480,
    });

    const webViewBridge: DesktopWebViewBridge = {
      show: vi.fn(async ({ tabKey, url }) => ({
        tabKey,
        url,
        title: 'Example Guide Docs',
        faviconUrl: null,
        isLoading: false,
        canGoBack: false,
        canGoForward: false,
        error: null,
      })),
      setBounds: vi.fn().mockResolvedValue(undefined),
      setVisible: vi.fn().mockResolvedValue(undefined),
      hideAll,
      navigate: vi.fn(async ({ tabKey, url }) => ({
        tabKey,
        url,
        title: url,
        faviconUrl: null,
        isLoading: false,
        canGoBack: false,
        canGoForward: false,
        error: null,
      })),
      goBack: vi.fn().mockResolvedValue(undefined),
      goForward: vi.fn().mockResolvedValue(undefined),
      reload: vi.fn().mockResolvedValue(undefined),
      destroy: vi.fn().mockResolvedValue(undefined),
      destroyScope,
      findInPage: vi.fn().mockResolvedValue(1),
      stopFindInPage: vi.fn().mockResolvedValue(undefined),
      capturePage,
      onStateChange: vi.fn(() => () => undefined),
      onFoundInPage: vi.fn(() => () => undefined),
      onContextMenuAction: vi.fn((listener) => {
        contextMenuListener = listener;
        return () => {
          if (contextMenuListener === listener) {
            contextMenuListener = null;
          }
        };
      }),
    };

    window.chatbotDesktop = {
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
      webView: webViewBridge,
    };

    await bootstrapWorkspace(new MockChatTransport());
    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '产品设计与架构评审' })
      ).toBeInTheDocument();
    });

    const activeGroupId = useGroupStore.getState().activeGroupId;
    expect(activeGroupId).toBe('grp-arch');
    expect(contextMenuListener).toBeTruthy();

    // 1. open-in-new-tab opens a new browser tab scoped to grp-arch
    act(() => {
      contextMenuListener?.({
        type: 'open-in-new-tab',
        tabKey: 'grp-arch:tab-web-1',
        url: 'https://docs.example.com/guide',
      });
    });

    const sidebar = await screen.findByRole('complementary', {
      name: '内容预览',
    });
    expect(sidebar).toHaveAttribute('data-kind', 'webview');
    const tablist = within(sidebar).getByRole('tablist', { name: '预览标签页' });
    await waitFor(() => {
      expect(
        within(tablist).getByRole('tab', { name: 'Example Guide Docs' })
      ).toHaveAttribute('aria-selected', 'true');
    });

    // 2. quote-selection populates composer with formatted blockquote + source URL
    act(() => {
      contextMenuListener?.({
        type: 'quote-selection',
        tabKey: 'grp-arch:tab-web-1',
        text: 'Keep-alive side panel\nLine two',
        url: 'https://docs.example.com/guide',
      });
    });

    const composer = screen.getByPlaceholderText(
      '以你自己的身份说点什么'
    ) as HTMLTextAreaElement;
    await waitFor(() => {
      expect(composer.value).toBe(
        '> 来源：https://docs.example.com/guide\n> Keep-alive side panel\n> Line two\n\n'
      );
    });

    // 3. capture-to-chat invokes capturePage(tabKey), adds PNG attachment to pendingAttachmentsByGroup, and shows role="status" toast
    await act(async () => {
      contextMenuListener?.({
        type: 'capture-to-chat',
        tabKey: 'grp-arch:tab-web-1',
      });
    });

    await waitFor(() => {
      expect(capturePage).toHaveBeenCalledWith('grp-arch:tab-web-1');
      const pending =
        useMessageStore.getState().pendingAttachmentsByGroup['grp-arch'] ?? [];
      expect(pending).toHaveLength(1);
      expect(pending[0]?.name).toMatch(/^browser-capture-\d+\.png$/);
      expect(pending[0]?.mimeType).toBe('image/png');
    });

    const toast = screen.getByRole('status');
    expect(toast).toHaveTextContent('已将网页截图加入待发附件');
    expect(toast).toHaveAttribute('data-native-overlay', 'true');
    expect(toast).not.toHaveAttribute('role', 'dialog');

    // 4. Switching group scope calls hideAll while keeping grp-arch tabs alive
    hideAll.mockClear();
    const otherGroup = useGroupStore
      .getState()
      .groups.find((g) => g.id !== 'grp-arch');
    if (!otherGroup) {
      throw new Error('Expected a second group for scope-switch verification');
    }

    await act(async () => {
      await useGroupStore.getState().selectGroup(otherGroup.id);
    });
    await waitFor(() => {
      expect(hideAll).toHaveBeenCalled();
    });

    // 5. Logging out destroys active scopes cleanly
    fireEvent.keyDown(window, { key: ',', metaKey: true });
    fireEvent.click(screen.getByRole('button', { name: '退出登录' }));
    await waitFor(() => {
      expect(destroyScope).toHaveBeenCalledWith('grp-arch');
    });

    resetWorkspaceStores();
  });

  it('switches from 知识库 tab to 消息 tab on quote-selection and parses colon-containing scopeIds via lastIndexOf', async () => {
    expect(parseScopeIdFromTabKey('org:grp-1:tab-1')).toBe('org:grp-1');
    expect(parseScopeIdFromTabKey('grp-arch:tab-web-1')).toBe('grp-arch');
    expect(parseScopeIdFromTabKey(':tab-1')).toBeUndefined();
    expect(parseScopeIdFromTabKey('no-colon')).toBeUndefined();

    let contextMenuListener:
      | ((action: DesktopWebViewContextMenuAction) => void)
      | null = null;

    const showSpy = vi.fn(async ({ tabKey, url }: { readonly tabKey: string; readonly url: string }) => ({
      tabKey,
      url,
      title: 'Colon Scope Docs',
      faviconUrl: null,
      isLoading: false,
      canGoBack: false,
      canGoForward: false,
      error: null,
    }));

    const webViewBridge: DesktopWebViewBridge = {
      show: showSpy,
      setBounds: vi.fn().mockResolvedValue(undefined),
      setVisible: vi.fn().mockResolvedValue(undefined),
      hideAll: vi.fn().mockResolvedValue(undefined),
      navigate: vi.fn(async ({ tabKey, url }) => ({
        tabKey,
        url,
        title: url,
        faviconUrl: null,
        isLoading: false,
        canGoBack: false,
        canGoForward: false,
        error: null,
      })),
      goBack: vi.fn().mockResolvedValue(undefined),
      goForward: vi.fn().mockResolvedValue(undefined),
      reload: vi.fn().mockResolvedValue(undefined),
      destroy: vi.fn().mockResolvedValue(undefined),
      destroyScope: vi.fn().mockResolvedValue(undefined),
      findInPage: vi.fn().mockResolvedValue(1),
      stopFindInPage: vi.fn().mockResolvedValue(undefined),
      capturePage: vi.fn().mockResolvedValue({
        pngBytes: new Uint8Array([1, 2, 3]),
        width: 640,
        height: 480,
      }),
      onStateChange: vi.fn(() => () => undefined),
      onFoundInPage: vi.fn(() => () => undefined),
      onContextMenuAction: vi.fn((listener) => {
        contextMenuListener = listener;
        return () => {
          if (contextMenuListener === listener) {
            contextMenuListener = null;
          }
        };
      }),
    };

    window.chatbotDesktop = {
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
      webView: webViewBridge,
    };

    await bootstrapWorkspace(new MockChatTransport());
    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '产品设计与架构评审' })
      ).toBeInTheDocument();
    });

    // Switch to 知识库 tab so the message composer is unmounted
    fireEvent.click(screen.getByRole('tab', { name: '知识库' }));
    expect(screen.getByRole('tab', { name: '知识库' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    expect(screen.queryByPlaceholderText('以你自己的身份说点什么')).toBeNull();

    // quote-selection from WebView switches back to 消息 tab and populates the composer
    act(() => {
      contextMenuListener?.({
        type: 'quote-selection',
        tabKey: 'grp-arch:tab-web-1',
        text: 'Quoted from knowledge view',
        url: 'https://docs.example.com/kb',
      });
    });

    await waitFor(() => {
      expect(screen.getByRole('tab', { name: '消息' })).toHaveAttribute(
        'aria-selected',
        'true'
      );
      const composer = screen.getByPlaceholderText(
        '以你自己的身份说点什么'
      ) as HTMLTextAreaElement;
      expect(composer.value).toBe(
        '> 来源：https://docs.example.com/kb\n> Quoted from knowledge view\n\n'
      );
    });

    // open-in-new-tab with a colon-containing scopeId (org:grp-1:tab-1) routes into scope org:grp-1
    const baseGroup = useGroupStore.getState().groups[0];
    if (!baseGroup) {
      throw new Error('Expected at least one seeded group');
    }
    const colonScopeId = 'org:grp-1';
    act(() => {
      useGroupStore.setState((state) => ({
        groups: [
          ...state.groups,
          {
            ...baseGroup,
            id: colonScopeId,
            name: '跨组织协作群',
          },
        ],
        activeGroupId: colonScopeId,
      }));
    });

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { level: 1, name: '跨组织协作群' })
      ).toBeInTheDocument();
    });

    showSpy.mockClear();
    act(() => {
      contextMenuListener?.({
        type: 'open-in-new-tab',
        tabKey: `${colonScopeId}:tab-1`,
        url: 'https://colon-scope.example.com/docs',
      });
    });

    const sidebar = await screen.findByRole('complementary', {
      name: '内容预览',
    });
    expect(sidebar).toHaveAttribute('data-kind', 'webview');
    await waitFor(() => {
      expect(showSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          tabKey: expect.stringMatching(/^org:grp-1:/),
          url: 'https://colon-scope.example.com/docs',
        })
      );
    });

    resetWorkspaceStores();
  });

  it('renders single-row header for non-webview tabs, supports dragging tabs into chat composer, and keeps sidebar open across issues/workspace views', async () => {
    await bootstrapWorkspace(new MockChatTransport());
    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '产品设计与架构评审' })
      ).toBeInTheDocument();
    });

    // Open a non-webview file tab and verify single-row header (no Row 2 subtoolbar)
    fireEvent.click(screen.getByText('cloudwego-gateway-spec.md'));
    const sidebar = await screen.findByRole('complementary', {
      name: '内容预览',
    });
    expect(sidebar).toHaveAttribute('data-kind', 'file');
    expect(
      document.querySelector('[data-slot="canvas-preview-subtoolbar"]')
    ).toBeNull();
    const header = sidebar.querySelector('header') as HTMLElement;
    expect(within(header).getByRole('button', { name: '下载' })).toBeInTheDocument();

    // Drag the file tab from CanvasPreviewSidebar into ChatThread to insert a reference into composer
    const fileTabWrapper = screen
      .getByRole('tab', { name: 'cloudwego-gateway-spec.md' })
      .closest('[data-tab-id]') as HTMLElement;
    expect(fileTabWrapper.getAttribute('draggable')).toBe('true');

    const threadRoot = document.querySelector('[data-aui-thread-root]') as HTMLElement;
    fireEvent.dragStart(fileTabWrapper);
    fireEvent.dragEnter(threadRoot);
    expect(screen.getByRole('status', { name: '拖拽引用区域' })).toBeInTheDocument();
    fireEvent.drop(threadRoot);

    const composer = screen.getByPlaceholderText(
      '以你自己的身份说点什么'
    ) as HTMLTextAreaElement;
    expect(composer.value).toBe('`cloudwego-gateway-spec.md` ');

    // Open a browser tab too and switch to issues & workspace views: sidebar stays mounted and visible!
    fireEvent.click(screen.getByRole('button', { name: '新建网页标签' }));
    expect(sidebar).toHaveAttribute('data-kind', 'webview');

    fireEvent.click(screen.getByRole('button', { name: '看板' }));
    expect(screen.getByRole('region', { name: '团队任务看板' })).toBeInTheDocument();
    expect(
      screen.getByRole('complementary', { name: '内容预览' })
    ).toHaveAttribute('data-kind', 'webview');

    fireEvent.click(screen.getByRole('button', { name: '组织' }));
    expect(
      screen.getByRole('complementary', { name: '内容预览' })
    ).toHaveAttribute('data-kind', 'webview');

    resetWorkspaceStores();
  });

  it('syncs onAgentTabOpened tabs with exact tabId in background without stealing active tab and focuses when background is false', async () => {
    let agentTabOpenedListener:
      | ((event: DesktopWebViewAgentTabOpenedEvent) => void)
      | null = null;

    const showSpy = vi.fn(
      async ({ tabKey, url }: { readonly tabKey: string; readonly url: string }) => ({
        tabKey,
        url,
        title: url,
        faviconUrl: null,
        isLoading: false,
        canGoBack: false,
        canGoForward: false,
        error: null,
      })
    );

    const webViewBridge: DesktopWebViewBridge = {
      show: showSpy,
      setBounds: vi.fn().mockResolvedValue(undefined),
      setVisible: vi.fn().mockResolvedValue(undefined),
      hideAll: vi.fn().mockResolvedValue(undefined),
      navigate: vi.fn(async ({ tabKey, url }) => ({
        tabKey,
        url,
        title: url,
        faviconUrl: null,
        isLoading: false,
        canGoBack: false,
        canGoForward: false,
        error: null,
      })),
      goBack: vi.fn().mockResolvedValue(undefined),
      goForward: vi.fn().mockResolvedValue(undefined),
      reload: vi.fn().mockResolvedValue(undefined),
      destroy: vi.fn().mockResolvedValue(undefined),
      destroyScope: vi.fn().mockResolvedValue(undefined),
      findInPage: vi.fn().mockResolvedValue(1),
      stopFindInPage: vi.fn().mockResolvedValue(undefined),
      capturePage: vi.fn().mockResolvedValue({
        pngBytes: new Uint8Array([1, 2, 3]),
        width: 640,
        height: 480,
      }),
      onStateChange: vi.fn(() => () => undefined),
      onFoundInPage: vi.fn(() => () => undefined),
      onContextMenuAction: vi.fn(() => () => undefined),
      onAgentTabOpened: vi.fn((listener) => {
        agentTabOpenedListener = listener;
        return () => {
          if (agentTabOpenedListener === listener) {
            agentTabOpenedListener = null;
          }
        };
      }),
    };

    window.chatbotDesktop = {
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
      webView: webViewBridge,
    };

    await bootstrapWorkspace(new MockChatTransport());
    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '产品设计与架构评审' })
      ).toBeInTheDocument();
    });
    expect(agentTabOpenedListener).toBeTruthy();

    // Open an existing file preview tab as user's active tab in grp-arch
    fireEvent.click(screen.getByText('cloudwego-gateway-spec.md'));
    const sidebar = await screen.findByRole('complementary', {
      name: '内容预览',
    });
    const tablist = within(sidebar).getByRole('tablist', { name: '预览标签页' });
    expect(
      within(tablist).getByRole('tab', { name: 'cloudwego-gateway-spec.md' })
    ).toHaveAttribute('aria-selected', 'true');

    // Agent opens a background tab with exact tabId -> appears in TabStrip without stealing active tab
    act(() => {
      agentTabOpenedListener?.({
        scopeId: 'grp-arch',
        tabId: 'tab-agent-bg-1',
        tabKey: 'grp-arch:tab-agent-bg-1',
        url: 'https://agent-bg.example.com/docs',
        title: 'Agent Background Tab',
        background: true,
        agentId: 'agent-codex',
        agentName: 'Codex 工程师',
      });
    });

    const bgTab = within(tablist).getByRole('tab', {
      name: 'Agent Background Tab',
    });
    expect(bgTab).toHaveAttribute('aria-selected', 'false');
    expect(
      within(tablist).getByRole('tab', { name: 'cloudwego-gateway-spec.md' })
    ).toHaveAttribute('aria-selected', 'true');

    // Selecting the background tab mounts BrowserWebView with exact tabKey = grp-arch:tab-agent-bg-1
    showSpy.mockClear();
    fireEvent.click(bgTab);
    await waitFor(() => {
      expect(showSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          tabKey: 'grp-arch:tab-agent-bg-1',
          url: 'https://agent-bg.example.com/docs',
        })
      );
    });

    // Agent opens a foreground tab (background: false) -> switches immediately to exact tabId
    showSpy.mockClear();
    act(() => {
      agentTabOpenedListener?.({
        scopeId: 'grp-arch',
        tabId: 'tab-agent-fg-2',
        tabKey: 'grp-arch:tab-agent-fg-2',
        url: 'https://agent-fg.example.com/live',
        title: 'Agent Foreground Tab',
        background: false,
        agentId: 'agent-claude',
        agentName: 'Claude 架构师',
      });
    });

    await waitFor(() => {
      expect(
        within(tablist).getByRole('tab', { name: 'Agent Foreground Tab' })
      ).toHaveAttribute('aria-selected', 'true');
      expect(showSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          tabKey: 'grp-arch:tab-agent-fg-2',
          url: 'https://agent-fg.example.com/live',
        })
      );
    });

    resetWorkspaceStores();
  });

  it('suppresses the bottom thinking banner for an agent that already has a streaming bubble while keeping isRunning true and still showing other thinking agents', async () => {
    await bootstrapWorkspace(new MockChatTransport());
    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '产品设计与架构评审' })
      ).toBeInTheDocument();
    });

    const archGroup = useGroupStore
      .getState()
      .groups.find((group) => group.id === 'grp-arch');
    const claudeMember = archGroup?.members.find(
      (member) => member.kind === 'agent' && member.id === 'agent-claude'
    );
    expect(claudeMember?.kind).toBe('agent');
    if (!claudeMember || claudeMember.kind !== 'agent') {
      throw new Error('Expected agent-claude member in grp-arch');
    }

    const setThinkingAgents = (agentIds: readonly string[]) => {
      act(() => {
        useGroupStore.setState((state) => ({
          groups: state.groups.map((group) =>
            group.id !== 'grp-arch'
              ? group
              : {
                  ...group,
                  members: group.members.map((member) =>
                    member.kind === 'agent'
                      ? {
                          ...member,
                          wakeState: agentIds.includes(member.id)
                            ? ('thinking' as const)
                            : ('online' as const),
                        }
                      : member
                  ),
                }
          ),
        }));
      });
    };

    // Before a streaming bubble exists, thinking agent appears in the bottom status row
    setThinkingAgents(['agent-claude']);
    expect(screen.getByRole('status')).toHaveTextContent(
      'Claude 架构师 正在思考'
    );

    // Once agent-claude has an active streaming bubble, the duplicate bottom status row disappears
    // while the composer stays in running state (send button replaced by cancel button)
    act(() => {
      useMessageStore.setState((state) => {
        const existing = state.messagesByGroup['grp-arch'] ?? [];
        const maxSeq = existing.reduce((max, msg) => Math.max(max, msg.seq), 0);
        return {
          messagesByGroup: {
            ...state.messagesByGroup,
            'grp-arch': [
              ...existing,
              {
                id: 'msg-claude-streaming-regression',
                groupId: 'grp-arch',
                seq: maxSeq + 1,
                opKey: 'op-claude-streaming-regression',
                sender: { ...claudeMember, wakeState: 'thinking' },
                text: '正在输出流式架构建议…',
                parts: [{ type: 'text', text: '正在输出流式架构建议…' }],
                attachments: [],
                createdAt: '2026-12-10T11:00:00.000Z',
                status: 'streaming',
              },
            ],
          },
        };
      });
    });

    await waitFor(() => {
      expect(screen.getByText(/正在输出流式架构建议/)).toBeInTheDocument();
    });
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('button', { name: '发送' })).toBeNull();

    // If another agent (agent-codex) is also thinking without a streaming bubble yet,
    // only that non-streaming agent renders in the bottom status row
    setThinkingAgents(['agent-claude', 'agent-codex']);
    const statusRow = screen.getByRole('status');
    expect(statusRow).toHaveTextContent('Codex 工程师 正在思考');
    expect(statusRow).not.toHaveTextContent('Claude 架构师');

    resetWorkspaceStores();
  });

  it('switches to the 定时任务 tab in ChatHeader to render GroupSchedulesView and restores chat when switching back to 消息', async () => {
    await bootstrapWorkspace(new MockChatTransport());
    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '产品设计与架构评审' })
      ).toBeInTheDocument();
    });

    const schedulesTab = screen.getByRole('tab', { name: '定时任务' });
    expect(schedulesTab).toHaveAttribute('aria-selected', 'false');

    fireEvent.click(schedulesTab);
    expect(schedulesTab).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '定时任务' })
      ).toBeInTheDocument();
      expect(screen.getByText('还没有定时任务')).toBeInTheDocument();
    });

    const messagesTab = screen.getByRole('tab', { name: '消息' });
    fireEvent.click(messagesTab);
    expect(messagesTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('heading', { name: '定时任务' })).toBeNull();

    resetWorkspaceStores();
  });

  it('resets observer identity to self when opening an issue chat or quoting/capturing from WebView, and refreshes inbox after leaving an org', async () => {
    let contextMenuListener:
      | ((action: DesktopWebViewContextMenuAction) => void)
      | null = null;
    const capturePage = vi.fn().mockResolvedValue({
      pngBytes: new Uint8Array([137, 80, 78, 71]),
      width: 100,
      height: 100,
    });
    const webViewBridge: DesktopWebViewBridge = {
      show: vi.fn(async ({ tabKey, url }) => ({
        tabKey,
        url,
        title: url,
        faviconUrl: null,
        isLoading: false,
        canGoBack: false,
        canGoForward: false,
        error: null,
      })),
      setBounds: vi.fn().mockResolvedValue(undefined),
      setVisible: vi.fn().mockResolvedValue(undefined),
      hideAll: vi.fn().mockResolvedValue(undefined),
      destroy: vi.fn().mockResolvedValue(undefined),
      destroyScope: vi.fn().mockResolvedValue(undefined),
      navigate: vi.fn(async ({ tabKey, url }) => ({
        tabKey,
        url,
        title: url,
        faviconUrl: null,
        isLoading: false,
        canGoBack: false,
        canGoForward: false,
        error: null,
      })),
      goBack: vi.fn().mockResolvedValue(undefined),
      goForward: vi.fn().mockResolvedValue(undefined),
      reload: vi.fn().mockResolvedValue(undefined),
      findInPage: vi.fn().mockResolvedValue(1),
      stopFindInPage: vi.fn().mockResolvedValue(undefined),
      capturePage,
      onStateChange: vi.fn(() => () => undefined),
      onFoundInPage: vi.fn(() => () => undefined),
      onContextMenuAction: vi.fn((cb) => {
        contextMenuListener = cb;
        return () => {
          contextMenuListener = null;
        };
      }),
    };
    const desktopBridge: DesktopBridge = {
      getCapabilities: () => ({
        isDesktop: true,
        platform: 'electron-mac',
        isFullscreen: false,
        supportsTrafficLightInset: true,
        supportsNativeNotifications: false,
        supportsLocalAgentFallback: false,
        supportsGlobalShortcut: false,
        supportsNativeWebView: true,
        supportsDaemonManager: false,
      }),
      showNotification: vi.fn().mockResolvedValue(undefined),
      setBadgeCount: vi.fn().mockResolvedValue(undefined),
      copyText: vi.fn().mockResolvedValue(true),
      requestLocalAgentConsent: vi.fn().mockResolvedValue({ granted: true }),
      openExternal: vi.fn().mockResolvedValue(true),
      webView: webViewBridge,
    };
    window.chatbotDesktop = desktopBridge;

    const transport = new MockChatTransport();
    const listGroupsSpy = vi.spyOn(transport, 'listGroups');
    await bootstrapWorkspace(transport);
    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '产品设计与架构评审' })
      ).toBeInTheDocument();
    });

    // Switch into Agent observer mode (Claude 架构师)
    const rail = screen.getByRole('navigation', { name: '身份与 Agent 导航' });
    fireEvent.click(within(rail).getByRole('button', { name: '查看 Claude 参与的群' }));
    expect(screen.queryByPlaceholderText('以你自己的身份说点什么')).toBeNull();

    // 1. Open issue board and jump to an issue chat -> restores 'self' composer
    fireEvent.click(within(rail).getByRole('button', { name: '看板' }));
    const firstCard = await screen.findByTestId('issue-card-TASK-1');
    fireEvent.click(
      within(firstCard).getByRole('button', {
        name: /完成 HttpChatTransport 与 SSE 事件流联调/,
      })
    );
    await waitFor(() => {
      expect(
        screen.getByPlaceholderText('以你自己的身份说点什么')
      ).toBeInTheDocument();
    });

    // 2. Re-enter Agent observer mode, trigger quote-selection -> restores 'self' and fills composer
    fireEvent.click(within(rail).getByRole('button', { name: '查看 Claude 参与的群' }));
    expect(screen.queryByPlaceholderText('以你自己的身份说点什么')).toBeNull();
    act(() => {
      contextMenuListener?.({
        type: 'quote-selection',
        tabKey: 'grp-arch:tab-web-1',
        text: 'Observer mode quote',
        url: 'https://example.com',
      });
    });
    const composer = (await screen.findByPlaceholderText(
      '以你自己的身份说点什么'
    )) as HTMLTextAreaElement;
    await waitFor(() => {
      expect(composer.value).toContain('Observer mode quote');
    });

    // 3. Re-enter Agent observer mode, trigger capture-to-chat -> restores 'self' and shows overlay toast
    fireEvent.click(within(rail).getByRole('button', { name: '查看 Claude 参与的群' }));
    expect(screen.queryByPlaceholderText('以你自己的身份说点什么')).toBeNull();
    await act(async () => {
      contextMenuListener?.({
        type: 'capture-to-chat',
        tabKey: 'grp-arch:tab-web-1',
      });
    });
    await waitFor(() => {
      expect(
        screen.getByPlaceholderText('以你自己的身份说点什么')
      ).toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveAttribute(
        'data-native-overlay',
        'true'
      );
    });

    // 4. Self leaving an organization refreshes global inbox groups/agents
    const designWs = useSettingsStore
      .getState()
      .workspaces.find((ws) => ws.id === 'ws-design');
    expect(designWs).toBeTruthy();
    const removeSpy = vi
      .spyOn(useSettingsStore.getState(), 'removeWorkspaceMember')
      .mockResolvedValueOnce({
        workspaceId: 'ws-design',
        removedUserId: 'human-self',
        unmountedAgentIds: [],
      });
    // Temporarily mark self as regular member in ws-design so 退出组织 button renders
    act(() => {
      useSettingsStore.setState((state) => ({
        activeWorkspaceId: 'ws-design',
        workspaceMembers: state.workspaceMembers.map((member) =>
          member.userId === 'human-self'
            ? { ...member, role: 'member' }
            : member
        ),
      }));
    });
    fireEvent.click(within(rail).getByRole('button', { name: '组织' }));
    const selfRow = await screen.findByTestId('org-member-row-human-self');
    listGroupsSpy.mockClear();
    fireEvent.click(within(selfRow).getByRole('button', { name: '退出组织' }));
    fireEvent.click(within(selfRow).getByRole('button', { name: '确认退出' }));

    await waitFor(() => {
      expect(removeSpy).toHaveBeenCalledWith('ws-design', 'human-self');
      expect(listGroupsSpy).toHaveBeenCalledWith('all');
    });

    resetWorkspaceStores();
  });

  it('hides archived agents from IdentityRail, + 建群, + 添加成员, and 扩列 while preserving raw store lookup for Agent settings', async () => {
    await bootstrapWorkspace(new MockChatTransport());
    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '产品设计与架构评审' })
      ).toBeInTheDocument();
    });

    act(() => {
      useAgentStore.setState((state) => ({
        availableAgents: [
          ...state.availableAgents.map((agent) =>
            agent.id === 'agent-deepseek'
              ? { ...agent, archivedAt: '2026-12-10T12:00:00.000Z' }
              : agent
          ),
          {
            kind: 'agent',
            id: 'agent-active-extra',
            ownerId: 'human-self',
            ownerName: '林深',
            name: '活跃小助手',
            platform: 'kimi',
            badge: 'ActiveExtra',
            wakeState: 'online',
            mountedWorkspaceIds: ['ws-default'],
          },
          {
            kind: 'agent',
            id: 'agent-archived-extra',
            ownerId: 'human-self',
            ownerName: '林深',
            name: '已归档小助手',
            platform: 'glm',
            badge: 'ArchivedExtra',
            wakeState: 'online',
            mountedWorkspaceIds: ['ws-default'],
            archivedAt: '2026-12-10T12:30:00.000Z',
          },
        ],
      }));
    });

    // IdentityRail hides archived agents (DeepSeek & 已归档小助手) while keeping active ones
    const rail = screen.getByRole('navigation', { name: '身份与 Agent 导航' });
    expect(
      within(rail).getByRole('button', { name: '查看 Claude 参与的群' })
    ).toBeInTheDocument();
    expect(
      within(rail).getByRole('button', { name: '查看 ActiveExtra 参与的群' })
    ).toBeInTheDocument();
    expect(
      within(rail).queryByRole('button', { name: /DeepSeek/ })
    ).toBeNull();
    expect(
      within(rail).queryByRole('button', { name: /ArchivedExtra/ })
    ).toBeNull();

    // + 建群 hides archived agents while showing active own agents
    fireEvent.click(screen.getByRole('button', { name: /建群/ }));
    const createGroupDialog = screen.getByRole('dialog');
    expect(within(createGroupDialog).getByText('活跃小助手')).toBeInTheDocument();
    expect(within(createGroupDialog).queryByText('已归档小助手')).toBeNull();
    expect(within(createGroupDialog).queryByText('DeepSeek 调研员')).toBeNull();
    fireEvent.click(within(createGroupDialog).getByRole('button', { name: '关闭' }));

    // + 添加成员 -> 添加我自己的 agent excludes archived own agents
    fireEvent.click(screen.getByRole('button', { name: '添加成员' }));
    fireEvent.click(
      screen.getByRole('menuitem', { name: '添加我自己的 agent' })
    );
    const ownAgentsDialog = screen.getByRole('dialog');
    expect(within(ownAgentsDialog).getByText('活跃小助手')).toBeInTheDocument();
    expect(within(ownAgentsDialog).queryByText('已归档小助手')).toBeNull();
    fireEvent.click(within(ownAgentsDialog).getByRole('button', { name: '关闭' }));

    // + 添加成员 -> 添加其他人或他们的 agent -> 从通讯录添加 excludes archived agents
    fireEvent.click(screen.getByRole('button', { name: '添加成员' }));
    fireEvent.click(
      screen.getByRole('menuitem', { name: '添加其他人或他们的 agent' })
    );
    fireEvent.click(screen.getByRole('button', { name: /从通讯录添加/ }));
    const inviteDialog = screen.getByRole('dialog');
    expect(within(inviteDialog).getByText('活跃小助手')).toBeInTheDocument();
    expect(within(inviteDialog).queryByText('已归档小助手')).toBeNull();
    fireEvent.click(within(inviteDialog).getByRole('button', { name: '关闭' }));

    // 扩列 hides archived agents
    fireEvent.click(within(rail).getByRole('button', { name: '扩列' }));
    expect(screen.queryByText('已归档小助手')).toBeNull();
    expect(screen.queryByText('DeepSeek 调研员')).toBeNull();
    fireEvent.click(within(rail).getByRole('button', { name: /切换到 .*（我）/ }));

    // Raw store lookup still resolves an archived agent by ID when opening Agent settings from group members
    fireEvent.click(screen.getByRole('button', { name: '群信息' }));
    fireEvent.click(screen.getByRole('button', { name: /^DeepSeek 调研员/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Agent 设置' }));
    expect(screen.getByText('深度求索')).toBeInTheDocument();

    resetWorkspaceStores();
  });

  it('syncs desktop managed daemon account on authenticated boot, explicit logout, re-login, and session expiry', async () => {
    resetWorkspaceStores();

    const makeDaemonStatus = (
      overrides: Partial<ManagedDaemonStatus> = {}
    ): ManagedDaemonStatus => ({
      state: 'stopped',
      binaryPath: '/Applications/ChatBot.app/Contents/Resources/bin/chatbot-daemon',
      binaryFound: true,
      configPath: '/Users/demo/.chatbot/daemon.json',
      configured: true,
      serverUrl: 'http://127.0.0.1:7900',
      ownerUserId: 'human-self',
      pid: null,
      workdir: '/Users/demo',
      lastError: null,
      recentLogs: [],
      detectedClis: ['claude'],
      ...overrides,
    });

    const syncAccount = vi.fn(async (userId: string | null) =>
      makeDaemonStatus({
        state: userId ? 'running' : 'stopped',
        ownerUserId: userId,
        pid: userId ? 5151 : null,
      })
    );

    const daemonBridge: DesktopDaemonBridge = {
      getStatus: vi.fn().mockResolvedValue(makeDaemonStatus()),
      configureAndStart: vi.fn().mockResolvedValue(makeDaemonStatus({ state: 'running', pid: 5151 })),
      start: vi.fn().mockResolvedValue(makeDaemonStatus({ state: 'running', pid: 5151 })),
      stop: vi.fn().mockResolvedValue(makeDaemonStatus({ state: 'stopped', pid: null })),
      restart: vi.fn().mockResolvedValue(makeDaemonStatus({ state: 'running', pid: 5151 })),
      probe: vi.fn().mockResolvedValue(['claude']),
      syncAccount,
      onStatusChange: vi.fn(() => () => undefined),
    };

    const desktopBridge: DesktopBridge = {
      getCapabilities: () => ({
        isDesktop: true,
        platform: 'electron-mac',
        isFullscreen: false,
        supportsTrafficLightInset: true,
        supportsNativeNotifications: false,
        supportsLocalAgentFallback: false,
        supportsGlobalShortcut: false,
        supportsNativeWebView: false,
        supportsDaemonManager: true,
      }),
      showNotification: vi.fn().mockResolvedValue(undefined),
      setBadgeCount: vi.fn().mockResolvedValue(undefined),
      copyText: vi.fn().mockResolvedValue(true),
      requestLocalAgentConsent: vi.fn().mockResolvedValue({ granted: true }),
      openExternal: vi.fn().mockResolvedValue(true),
      daemon: daemonBridge,
    };
    window.chatbotDesktop = desktopBridge;

    render(<App />);

    // Booting authenticated syncs the authenticated user ID once
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '产品设计与架构评审' })
      ).toBeInTheDocument();
      expect(syncAccount).toHaveBeenCalledWith('human-self');
    });
    expect(syncAccount).toHaveBeenCalledTimes(1);

    // Explicit logout invokes syncAccount(null) once (without double-calling in the auth effect)
    fireEvent.keyDown(window, { key: ',', metaKey: true });
    expect(screen.getByRole('heading', { name: '偏好设置' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '退出登录' }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'ChatBot' })).toBeInTheDocument();
    });
    expect(syncAccount.mock.calls).toEqual([['human-self'], [null]]);

    // Logging back in syncs the authenticated user ID again
    fireEvent.change(screen.getByLabelText('邮箱或用户名'), {
      target: { value: 'lin@chatbot.local' },
    });
    fireEvent.change(screen.getByLabelText('密码'), {
      target: { value: 'password123' },
    });
    fireEvent.click(screen.getByRole('button', { name: '登录' }));

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '产品设计与架构评审' })
      ).toBeInTheDocument();
      expect(syncAccount.mock.calls).toEqual([
        ['human-self'],
        [null],
        ['human-self'],
      ]);
    });

    // Involuntary 401 session expiry transitions authStatus to unauthenticated and stops daemon
    act(() => {
      useSettingsStore.getState().setAuthStatus('unauthenticated');
    });

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'ChatBot' })).toBeInTheDocument();
      expect(syncAccount.mock.calls).toEqual([
        ['human-self'],
        [null],
        ['human-self'],
        [null],
      ]);
    });

    resetWorkspaceStores();
  });

  it('shows the onboarding banner only when the user owns < 2 active agents, persists dismissal per user across remounts, and auto-hides once a 2nd agent is added', async () => {
    await bootstrapWorkspace(new MockChatTransport());
    const allAgents = useAgentStore.getState().availableAgents;
    const firstAgent = allAgents[0];
    const secondAgent = allAgents[1];
    expect(firstAgent).toBeTruthy();
    expect(secondAgent).toBeTruthy();
    if (!firstAgent || !secondAgent) {
      return;
    }

    useAgentStore.setState({ availableAgents: [firstAgent] });

    const { unmount } = render(<App />);
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '产品设计与架构评审' })
      ).toBeInTheDocument();
    });

    // 1. Shown when user has < 2 own agents
    expect(screen.getByText('再接入一个 agent')).toBeInTheDocument();

    // 2. Dismissing hides it and persists per currentUserId in localStorage
    fireEvent.click(screen.getByLabelText('关闭引导提示'));
    expect(screen.queryByText('再接入一个 agent')).toBeNull();
    expect(
      window.localStorage.getItem('chatbot:onboarding-banner-dismissed:human-self')
    ).toBe('1');

    // 3. Unmounting and re-rendering keeps it hidden
    unmount();
    render(<App />);
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '产品设计与架构评审' })
      ).toBeInTheDocument();
    });
    expect(screen.queryByText('再接入一个 agent')).toBeNull();

    // 4. Switching to another account without dismissal shows the banner when < 2 own agents exist,
    // and adding a 2nd own agent hides it automatically without needing dismissal
    act(() => {
      useSettingsStore.setState((state) => ({
        currentUser: state.currentUser
          ? { ...state.currentUser, id: 'human-fresh' }
          : state.currentUser,
      }));
      useAgentStore.setState({
        availableAgents: [{ ...firstAgent, ownerId: 'human-fresh' }],
      });
    });
    expect(screen.getByText('再接入一个 agent')).toBeInTheDocument();

    act(() => {
      useAgentStore.setState({
        availableAgents: [
          { ...firstAgent, ownerId: 'human-fresh' },
          { ...secondAgent, ownerId: 'human-fresh' },
        ],
      });
    });
    expect(screen.queryByText('再接入一个 agent')).toBeNull();

    resetWorkspaceStores();
  });

  it('shows 无法连接到服务器 screen instead of silently falling back to MockChatTransport in real mode and retries on 重试连接', async () => {
    resetWorkspaceStores();
    vi.stubEnv('MODE', 'production');
    vi.stubEnv('VITE_API_MODE', 'http');

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new Error('Network unavailable'));

    try {
      render(<App />);

      await waitFor(() => {
        expect(
          screen.getByRole('heading', { name: '无法连接到服务器' })
        ).toBeInTheDocument();
      });
      expect(screen.queryByRole('heading', { name: '产品设计与架构评审' })).toBeNull();

      // Backend recovers -> clicking 重试连接 retries bootstrapAppTransport and shows AuthView
      fetchSpy
        .mockResolvedValueOnce(new Response('ok', { status: 200 }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ code: 'UNAUTHORIZED' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          })
        );

      fireEvent.click(screen.getByRole('button', { name: '重试连接' }));

      await waitFor(() => {
        expect(
          screen.queryByRole('heading', { name: '无法连接到服务器' })
        ).toBeNull();
        expect(useSettingsStore.getState().authStatus).toBe('unauthenticated');
      });
    } finally {
      fetchSpy.mockRestore();
      vi.unstubAllEnvs();
      resetWorkspaceStores();
    }
  });

  it('shows archived agents in WorkspaceDetailView and restores them back to the rail and active list on 恢复启用', async () => {
    resetWorkspaceStores();
    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: '查看 Claude 参与的群' })
      ).toBeInTheDocument();
    });

    // Archive own Claude agent
    await act(async () => {
      await useAgentStore
        .getState()
        .updateAgentConfig('agent-claude', { archived: true });
    });

    await waitFor(() => {
      expect(
        screen.queryByRole('button', { name: '查看 Claude 参与的群' })
      ).toBeNull();
    });

    // Open WorkspaceDetailView -> expand 已归档 Agent -> restore
    fireEvent.click(screen.getByRole('button', { name: '组织' }));
    const archivedSection = await screen.findByTestId('archived-agents-section');
    fireEvent.click(
      within(archivedSection).getByRole('button', { name: /已归档 Agent \(1\)/ })
    );
    const archivedRow = within(archivedSection).getByTestId(
      'archived-agent-row-agent-claude'
    );
    fireEvent.click(within(archivedRow).getByRole('button', { name: '恢复启用' }));

    await waitFor(() => {
      expect(screen.queryByTestId('archived-agents-section')).toBeNull();
      expect(
        screen.getByRole('button', { name: '查看 Claude 参与的群' })
      ).toBeInTheDocument();
      expect(
        screen.getByTestId('org-agent-row-agent-claude')
      ).toBeInTheDocument();
    });

    resetWorkspaceStores();
  });

  it('removes bound group from useGroupStore when deleting an issue from the Kanban board', async () => {
    resetWorkspaceStores();
    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '产品设计与架构评审' })
      ).toBeInTheDocument();
    });

    const created = await act(async () =>
      useIssueStore.getState().createIssue({
        title: '验证删除任务联动清理会话',
        status: 'todo',
        priority: 'high',
        assigneeIds: ['agent-claude'],
      })
    );

    expect(
      useGroupStore.getState().groups.some((g) => g.id === created.group.id)
    ).toBe(true);

    const rail = screen.getByRole('navigation', { name: '身份与 Agent 导航' });
    fireEvent.click(within(rail).getByRole('button', { name: '看板' }));
    const editBtn = await screen.findByRole('button', {
      name: `编辑任务 ${created.issue.identifier}`,
    });
    fireEvent.click(editBtn);

    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '删除任务' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '确认删除' }));

    await waitFor(() => {
      expect(
        useIssueStore.getState().issues.some((i) => i.id === created.issue.id)
      ).toBe(false);
      expect(
        useGroupStore.getState().groups.some((g) => g.id === created.group.id)
      ).toBe(false);
    });

    resetWorkspaceStores();
  });
});
