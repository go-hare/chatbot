import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type {
  AgentSender,
  HumanSender,
  JoinWorkspaceResponse,
  Workspace,
  WorkspaceInvite,
  WorkspaceMember,
} from '@chatbot/shared-util-domain';
import { WorkspaceDetailView } from './workspace-detail-view';

const currentUser: HumanSender = {
  kind: 'human',
  id: 'human-self',
  name: '林深',
  isSelf: true,
};

const sampleWorkspaces: Workspace[] = [
  {
    id: 'ws-default',
    name: '核心研发空间',
    slug: 'core-eng',
    description: '多 Agent 协作研发主空间',
    issuePrefix: 'TASK',
    createdAt: '2026-12-01T09:00:00.000Z',
  },
  {
    id: 'ws-design',
    name: '产品体验实验室',
    slug: 'design-lab',
    description: '设计规范与交互走查',
    issuePrefix: 'UX',
    createdAt: '2026-12-04T09:00:00.000Z',
  },
];

const sampleMembers: WorkspaceMember[] = [
  {
    id: 'wm-1',
    workspaceId: 'ws-default',
    userId: 'human-self',
    name: '林深',
    role: 'owner',
    createdAt: '2026-12-01T09:00:00.000Z',
  },
  {
    id: 'wm-2',
    workspaceId: 'ws-default',
    userId: 'human-yun',
    name: '周云',
    role: 'admin',
    createdAt: '2026-12-02T09:00:00.000Z',
  },
  {
    id: 'wm-3',
    workspaceId: 'ws-default',
    userId: 'human-suhang',
    name: '苏杭',
    role: 'member',
    createdAt: '2026-12-03T10:00:00.000Z',
  },
];

const ownClaude: AgentSender = {
  kind: 'agent',
  id: 'agent-claude',
  ownerId: 'human-self',
  ownerName: '林深',
  name: 'Claude 架构师',
  platform: 'claude',
  badge: 'Claude',
  wakeState: 'online',
  wakeMode: { kind: 'oncall' },
  intro: '专注系统架构与模块边界审查',
};

const peerGlm: AgentSender = {
  kind: 'agent',
  id: 'agent-suhang-glm',
  ownerId: 'human-suhang',
  ownerName: '苏杭',
  name: '苏杭的 GLM',
  platform: 'glm',
  badge: 'GLM',
  wakeState: 'fallback',
  wakeMode: { kind: 'checkin', intervalMinutes: 15 },
  intro: '负责产品增长拆解',
};

describe('WorkspaceDetailView', () => {
  it('renders members and org agents, filters by segmented tabs and search query, and triggers onSelectAgent', () => {
    const onSelectAgent = vi.fn();

    render(
      <WorkspaceDetailView
        currentUser={currentUser}
        workspaces={sampleWorkspaces}
        activeWorkspaceId="ws-default"
        members={sampleMembers}
        agents={[ownClaude, peerGlm]}
        onSwitchWorkspace={vi.fn()}
        onCreateWorkspace={vi.fn()}
        onUpdateWorkspace={vi.fn()}
        onCreateInvite={vi.fn()}
        onJoinWorkspace={vi.fn()}
        onSelectAgent={onSelectAgent}
      />
    );

    expect(screen.getByRole('heading', { name: '组织' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /全部\s*5/ })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    expect(screen.getByRole('tab', { name: /成员\s*3/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Agent\s*2/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /分享链接\s*0/ })).toBeInTheDocument();

    // Human rows show 你 pill, joined date, and role pills
    expect(screen.getByText('你')).toBeInTheDocument();
    expect(screen.getByText('2026/12/01 加入')).toBeInTheDocument();
    expect(screen.getByText('所有者')).toBeInTheDocument();
    expect(screen.getByText('管理员')).toBeInTheDocument();
    expect(screen.getAllByText('成员').length).toBeGreaterThanOrEqual(2);

    // Agent rows show owner badges and wake state, and invoke onSelectAgent
    expect(screen.getByText('你的 agent')).toBeInTheDocument();
    expect(screen.getByText('苏杭 的 agent')).toBeInTheDocument();
    expect(screen.getByText('随时待命')).toBeInTheDocument();
    expect(screen.getByText('每 15 分钟巡检')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Claude 架构师/ }));
    expect(onSelectAgent).toHaveBeenCalledWith(ownClaude);

    fireEvent.click(screen.getByRole('button', { name: /苏杭的 GLM/ }));
    expect(onSelectAgent).toHaveBeenCalledWith(peerGlm);

    // Filter tabs: 成员 hides agents; Agent hides human members
    fireEvent.click(screen.getByRole('tab', { name: /成员\s*3/ }));
    expect(screen.getAllByText('周云').length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText('Claude 架构师')).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: /Agent\s*2/ }));
    expect(screen.getByText('Claude 架构师')).toBeInTheDocument();
    expect(screen.queryAllByText('周云')).toHaveLength(0);

    // Search by owner name filters across 全部
    fireEvent.click(screen.getByRole('tab', { name: /全部\s*5/ }));
    fireEvent.change(screen.getByLabelText('搜索成员或 Agent'), {
      target: { value: '苏杭' },
    });
    expect(screen.getByText('苏杭的 GLM')).toBeInTheDocument();
    expect(screen.getAllByText('苏杭').length).toBeGreaterThanOrEqual(1);
    expect(screen.queryAllByText('周云')).toHaveLength(0);
    expect(screen.queryByText('Claude 架构师')).toBeNull();
  });

  it('switches, creates, joins, and edits workspaces from header controls', async () => {
    const onSwitchWorkspace = vi.fn();
    const onCreateWorkspace = vi.fn().mockResolvedValue(undefined);
    const onUpdateWorkspace = vi.fn().mockResolvedValue(undefined);
    const joinResponse: JoinWorkspaceResponse = {
      workspace: sampleWorkspaces[1],
      member: sampleMembers[0],
    };
    const onJoinWorkspace = vi.fn().mockResolvedValue(joinResponse);

    render(
      <WorkspaceDetailView
        currentUser={currentUser}
        workspaces={sampleWorkspaces}
        activeWorkspaceId="ws-default"
        members={sampleMembers}
        agents={[ownClaude]}
        onSwitchWorkspace={onSwitchWorkspace}
        onCreateWorkspace={onCreateWorkspace}
        onUpdateWorkspace={onUpdateWorkspace}
        onCreateInvite={vi.fn()}
        onJoinWorkspace={onJoinWorkspace}
      />
    );

    // Switch workspace from top switcher pill
    fireEvent.click(screen.getByRole('button', { name: '切换组织' }));
    const switcherDialog = screen.getByRole('dialog', { name: '组织切换器' });
    fireEvent.click(within(switcherDialog).getByRole('button', { name: /产品体验实验室/ }));
    expect(onSwitchWorkspace).toHaveBeenCalledWith('ws-design');

    // Create a new workspace inline inside switcher popover
    fireEvent.click(screen.getByRole('button', { name: '切换组织' }));
    fireEvent.click(screen.getByRole('button', { name: '新建组织' }));
    fireEvent.change(screen.getByLabelText('新组织名称'), {
      target: { value: 'AI 增长组' },
    });
    fireEvent.change(screen.getByLabelText('任务前缀（可选）'), {
      target: { value: 'grow' },
    });
    fireEvent.click(screen.getByRole('button', { name: '创建' }));
    await waitFor(() => {
      expect(onCreateWorkspace).toHaveBeenCalledWith('AI 增长组', 'GROW');
    });

    // Join workspace inline inside switcher popover
    fireEvent.click(screen.getByRole('button', { name: '切换组织' }));
    fireEvent.click(screen.getByRole('button', { name: '加入组织' }));
    fireEvent.change(screen.getByLabelText('组织邀请码'), {
      target: { value: 'INV-202' },
    });
    fireEvent.click(screen.getByRole('button', { name: '确认加入' }));
    await waitFor(() => {
      expect(onJoinWorkspace).toHaveBeenCalledWith('INV-202');
    });

    // Edit workspace metadata via pencil popover
    fireEvent.click(screen.getByRole('button', { name: '编辑组织信息' }));
    const editDialog = screen.getByRole('dialog', { name: '编辑组织' });
    fireEvent.change(within(editDialog).getByLabelText('组织名称'), {
      target: { value: '核心研发空间 · v2' },
    });
    fireEvent.change(within(editDialog).getByLabelText('组织简介'), {
      target: { value: '新版研发协作空间' },
    });
    fireEvent.change(within(editDialog).getByLabelText('任务前缀'), {
      target: { value: 'CORE' },
    });
    fireEvent.click(within(editDialog).getByRole('button', { name: '保存' }));

    await waitFor(() => {
      expect(onUpdateWorkspace).toHaveBeenCalledWith('ws-default', {
        name: '核心研发空间 · v2',
        description: '新版研发协作空间',
        issuePrefix: 'CORE',
      });
    });
  });

  it('generates invite codes via + 邀请成员, copies code, lists invites in 分享链接 tab, and supports joining another workspace', async () => {
    const invite: WorkspaceInvite = {
      code: 'INV-888',
      workspaceId: 'ws-default',
      expiresAt: '2026-12-10T09:00:00.000Z',
    };
    const onCreateInvite = vi.fn().mockResolvedValue(invite);
    const onJoinWorkspace = vi.fn().mockResolvedValue({
      workspace: sampleWorkspaces[1],
      member: sampleMembers[0],
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    render(
      <WorkspaceDetailView
        currentUser={currentUser}
        workspaces={sampleWorkspaces}
        activeWorkspaceId="ws-default"
        members={sampleMembers}
        agents={[ownClaude]}
        onSwitchWorkspace={vi.fn()}
        onCreateWorkspace={vi.fn()}
        onUpdateWorkspace={vi.fn()}
        onCreateInvite={onCreateInvite}
        onJoinWorkspace={onJoinWorkspace}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '邀请成员' }));

    await waitFor(() => {
      expect(onCreateInvite).toHaveBeenCalledWith('ws-default');
      expect(
        screen.getByRole('status', { name: '最新生成的组织邀请码' })
      ).toHaveTextContent('INV-888');
    });

    // 分享链接 tab count increments to 1
    const invitesTab = screen.getByRole('tab', { name: /分享链接\s*1/ });
    expect(invitesTab).toBeInTheDocument();

    // Copy invite link and invite code from banner
    expect(
      screen.getByRole('status', { name: '最新生成的组织邀请码' })
    ).toHaveTextContent('http://localhost:3000/join/INV-888');

    fireEvent.click(screen.getByRole('button', { name: '复制邀请链接' }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('http://localhost:3000/join/INV-888');
      expect(screen.getByRole('button', { name: '已复制链接' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: '复制邀请码' }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('INV-888');
      expect(screen.getByRole('button', { name: '已复制' })).toBeInTheDocument();
    });

    // Open 分享链接 tab and join another workspace by pasting a full invite URL
    fireEvent.click(invitesTab);
    expect(screen.getAllByText('INV-888').length).toBeGreaterThanOrEqual(1);

    fireEvent.change(screen.getByLabelText('输入组织邀请码'), {
      target: { value: 'http://localhost:3000/join/inv-999' },
    });
    fireEvent.click(screen.getByRole('button', { name: '加入组织' }));

    await waitFor(() => {
      expect(onJoinWorkspace).toHaveBeenCalledWith('INV-999');
      expect(
        screen.getByText('已加入组织「产品体验实验室」')
      ).toBeInTheDocument();
    });
  });

  it('filters personal space from switcher, defaults to first team org, shows only mounted org agents, and mounts/unmounts own personal agents', async () => {
    const onSwitchWorkspace = vi.fn();
    const onMountAgent = vi.fn().mockResolvedValue(undefined);
    const onUnmountAgent = vi.fn().mockResolvedValue(undefined);

    const workspacesWithPersonal: Workspace[] = [
      {
        id: 'ws-personal',
        name: '个人空间',
        slug: 'personal',
        description: '个人空间',
        issuePrefix: 'MY',
        kind: 'personal',
        createdAt: '2026-12-01T08:00:00.000Z',
      },
      { ...sampleWorkspaces[0], kind: 'team' },
      { ...sampleWorkspaces[1], kind: 'team' },
    ];

    const mountedClaude: AgentSender = {
      ...ownClaude,
      mountedWorkspaceIds: ['ws-default'],
    };
    const unmountedKimi: AgentSender = {
      kind: 'agent',
      id: 'agent-kimi',
      ownerId: 'human-self',
      ownerName: '林深',
      name: 'Kimi 助手',
      platform: 'kimi',
      badge: 'Kimi',
      wakeState: 'online',
      mountedWorkspaceIds: [],
    };
    const mountedPeerGlm: AgentSender = {
      ...peerGlm,
      mountedWorkspaceIds: ['ws-default'],
    };

    render(
      <WorkspaceDetailView
        currentUser={currentUser}
        workspaces={workspacesWithPersonal}
        activeWorkspaceId="ws-personal"
        members={sampleMembers}
        agents={[mountedClaude, unmountedKimi, mountedPeerGlm]}
        onSwitchWorkspace={onSwitchWorkspace}
        onCreateWorkspace={vi.fn()}
        onUpdateWorkspace={vi.fn()}
        onCreateInvite={vi.fn()}
        onJoinWorkspace={vi.fn()}
        onMountAgent={onMountAgent}
        onUnmountAgent={onUnmountAgent}
      />
    );

    // Defaults from ws-personal to first team workspace
    await waitFor(() => {
      expect(onSwitchWorkspace).toHaveBeenCalledWith('ws-default');
    });
    expect(screen.getByRole('button', { name: '切换组织' })).toHaveTextContent(
      '核心研发空间'
    );

    // Switcher omits personal workspace
    fireEvent.click(screen.getByRole('button', { name: '切换组织' }));
    const switcherDialog = screen.getByRole('dialog', { name: '组织切换器' });
    expect(within(switcherDialog).queryByText('个人空间')).toBeNull();
    expect(within(switcherDialog).getByText('核心研发空间')).toBeInTheDocument();
    expect(within(switcherDialog).getByText('产品体验实验室')).toBeInTheDocument();

    // Directory shows only agents mounted in ws-default (not unmounted Kimi)
    expect(screen.getByTestId('org-agent-row-agent-claude')).toBeInTheDocument();
    expect(screen.getByTestId('org-agent-row-agent-suhang-glm')).toBeInTheDocument();
    expect(screen.queryByTestId('org-agent-row-agent-kimi')).toBeNull();

    // Own mounted agent row has subtle 移出组织 action; peer agent row does not
    const ownRow = screen.getByTestId('org-agent-row-agent-claude');
    const peerRow = screen.getByTestId('org-agent-row-agent-suhang-glm');
    expect(within(peerRow).queryByRole('button', { name: '移出组织' })).toBeNull();
    fireEvent.click(within(ownRow).getByRole('button', { name: '移出组织' }));
    await waitFor(() => {
      expect(onUnmountAgent).toHaveBeenCalledWith('ws-default', 'agent-claude');
    });

    // Open + 挂载我的 Agent popover to mount Kimi
    fireEvent.click(screen.getByRole('button', { name: /挂载我的 Agent/ }));
    const mountDialog = screen.getByRole('dialog', { name: '挂载我的 Agent' });
    const kimiRow = within(mountDialog).getByTestId('mount-agent-row-agent-kimi');
    expect(within(mountDialog).queryByTestId('mount-agent-row-agent-suhang-glm')).toBeNull();
    fireEvent.click(within(kimiRow).getByRole('button', { name: '挂载到本组织' }));
    await waitFor(() => {
      expect(onMountAgent).toHaveBeenCalledWith('ws-default', 'agent-kimi');
    });
  });

  it('excludes archived agents from both the org agent list and the + 挂载我的 Agent popover', () => {
    const mountedActive: AgentSender = {
      ...ownClaude,
      mountedWorkspaceIds: ['ws-default'],
    };
    const activeUnmounted: AgentSender = {
      kind: 'agent',
      id: 'agent-active-unmounted',
      ownerId: 'human-self',
      ownerName: '林深',
      name: 'Kimi 助手',
      platform: 'kimi',
      badge: 'Kimi',
      wakeState: 'online',
      mountedWorkspaceIds: [],
    };
    const archivedMounted: AgentSender = {
      kind: 'agent',
      id: 'agent-archived-mounted',
      ownerId: 'human-self',
      ownerName: '林深',
      name: '已归档架构师',
      platform: 'codex',
      badge: 'Codex',
      wakeState: 'online',
      mountedWorkspaceIds: ['ws-default'],
      archivedAt: '2026-12-10T12:00:00.000Z',
    };
    const archivedUnmounted: AgentSender = {
      kind: 'agent',
      id: 'agent-archived-unmounted',
      ownerId: 'human-self',
      ownerName: '林深',
      name: '已归档助手',
      platform: 'glm',
      badge: 'GLM',
      wakeState: 'online',
      mountedWorkspaceIds: [],
      archivedAt: '2026-12-10T12:30:00.000Z',
    };

    render(
      <WorkspaceDetailView
        currentUser={currentUser}
        workspaces={sampleWorkspaces}
        activeWorkspaceId="ws-default"
        members={sampleMembers}
        agents={[mountedActive, activeUnmounted, archivedMounted, archivedUnmounted]}
        onSwitchWorkspace={vi.fn()}
        onCreateWorkspace={vi.fn()}
        onUpdateWorkspace={vi.fn()}
        onCreateInvite={vi.fn()}
        onJoinWorkspace={vi.fn()}
        onMountAgent={vi.fn()}
        onUnmountAgent={vi.fn()}
      />
    );

    expect(screen.getByRole('tab', { name: /全部\s*4/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Agent\s*1/ })).toBeInTheDocument();
    expect(screen.getByTestId('org-agent-row-agent-claude')).toBeInTheDocument();
    expect(screen.queryByTestId('org-agent-row-agent-archived-mounted')).toBeNull();
    expect(screen.queryByTestId('org-agent-row-agent-archived-unmounted')).toBeNull();
    expect(screen.queryByText('已归档架构师')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /挂载我的 Agent/ }));
    const mountDialog = screen.getByRole('dialog', { name: '挂载我的 Agent' });
    expect(within(mountDialog).getByTestId('mount-agent-row-agent-claude')).toBeInTheDocument();
    expect(
      within(mountDialog).getByTestId('mount-agent-row-agent-active-unmounted')
    ).toBeInTheDocument();
    expect(
      within(mountDialog).queryByTestId('mount-agent-row-agent-archived-mounted')
    ).toBeNull();
    expect(
      within(mountDialog).queryByTestId('mount-agent-row-agent-archived-unmounted')
    ).toBeNull();
    expect(within(mountDialog).queryByText('已归档架构师')).toBeNull();
    expect(within(mountDialog).queryByText('已归档助手')).toBeNull();
  });

  it('lets owner remove a teammate via two-step inline confirmation without blocking onSelectMember and surfaces errors', async () => {
    const onRemoveMember = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('后端拒绝移出该成员'));
    const onSelectMember = vi.fn();

    const membersWithZhou: WorkspaceMember[] = [
      sampleMembers[0],
      {
        id: 'wm-zhou',
        workspaceId: 'ws-default',
        userId: 'user-zhou',
        name: '周云',
        role: 'admin',
        createdAt: '2026-12-02T09:00:00.000Z',
      },
      sampleMembers[2],
    ];

    render(
      <WorkspaceDetailView
        currentUser={currentUser}
        workspaces={sampleWorkspaces}
        activeWorkspaceId="ws-default"
        members={membersWithZhou}
        agents={[]}
        onSwitchWorkspace={vi.fn()}
        onCreateWorkspace={vi.fn()}
        onUpdateWorkspace={vi.fn()}
        onCreateInvite={vi.fn()}
        onJoinWorkspace={vi.fn()}
        onRemoveMember={onRemoveMember}
        onSelectMember={onSelectMember}
      />
    );

    const selfRow = screen.getByTestId('org-member-row-human-self');
    const zhouRow = screen.getByTestId('org-member-row-user-zhou');
    const suhangRow = screen.getByTestId('org-member-row-human-suhang');

    // Owner cannot remove/leave self
    expect(within(selfRow).queryByRole('button', { name: '移出组织' })).toBeNull();
    expect(within(selfRow).queryByRole('button', { name: '退出组织' })).toBeNull();

    // Clicking member info still triggers onSelectMember
    fireEvent.click(within(zhouRow).getByRole('button', { name: /周云/ }));
    expect(onSelectMember).toHaveBeenCalledWith({
      kind: 'human',
      id: 'user-zhou',
      name: '周云',
      avatar: undefined,
      isSelf: false,
    });

    // Two-step confirmation: first click reveals 确认移出 + 取消 without calling handler
    fireEvent.click(within(zhouRow).getByRole('button', { name: '移出组织' }));
    expect(onRemoveMember).not.toHaveBeenCalled();
    expect(within(zhouRow).getByRole('button', { name: '确认移出' })).toBeInTheDocument();
    expect(within(zhouRow).getByRole('button', { name: '取消' })).toBeInTheDocument();

    // Cancel returns to initial state
    fireEvent.click(within(zhouRow).getByRole('button', { name: '取消' }));
    expect(within(zhouRow).queryByRole('button', { name: '确认移出' })).toBeNull();
    expect(within(zhouRow).getByRole('button', { name: '移出组织' })).toBeInTheDocument();

    // Confirm invokes onRemoveMember
    fireEvent.click(within(zhouRow).getByRole('button', { name: '移出组织' }));
    fireEvent.click(within(zhouRow).getByRole('button', { name: '确认移出' }));
    await waitFor(() => {
      expect(onRemoveMember).toHaveBeenCalledWith('ws-default', 'user-zhou');
    });

    // Error from onRemoveMember clears confirm state and displays inline alert
    fireEvent.click(within(suhangRow).getByRole('button', { name: '移出组织' }));
    fireEvent.click(within(suhangRow).getByRole('button', { name: '确认移出' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('后端拒绝移出该成员');
    });
    expect(within(suhangRow).queryByRole('button', { name: '确认移出' })).toBeNull();
  });

  it('lets non-owner members leave via 退出组织 and enforces admin vs member permissions', async () => {
    const onRemoveMember = vi.fn().mockResolvedValue(undefined);
    const suhangUser: HumanSender = {
      kind: 'human',
      id: 'human-suhang',
      name: '苏杭',
      isSelf: true,
    };

    const { rerender } = render(
      <WorkspaceDetailView
        currentUser={suhangUser}
        workspaces={sampleWorkspaces}
        activeWorkspaceId="ws-default"
        members={sampleMembers}
        agents={[]}
        onSwitchWorkspace={vi.fn()}
        onCreateWorkspace={vi.fn()}
        onUpdateWorkspace={vi.fn()}
        onCreateInvite={vi.fn()}
        onJoinWorkspace={vi.fn()}
        onRemoveMember={onRemoveMember}
      />
    );

    const ownerRow = screen.getByTestId('org-member-row-human-self');
    const adminRow = screen.getByTestId('org-member-row-human-yun');
    const selfMemberRow = screen.getByTestId('org-member-row-human-suhang');

    // Regular member does NOT see 移出组织 on owner or other members
    expect(within(ownerRow).queryByRole('button', { name: '移出组织' })).toBeNull();
    expect(within(adminRow).queryByRole('button', { name: '移出组织' })).toBeNull();

    // Regular member sees 退出组织 on self and confirms with 确认退出
    fireEvent.click(within(selfMemberRow).getByRole('button', { name: '退出组织' }));
    expect(onRemoveMember).not.toHaveBeenCalled();
    fireEvent.click(within(selfMemberRow).getByRole('button', { name: '确认退出' }));
    await waitFor(() => {
      expect(onRemoveMember).toHaveBeenCalledWith('ws-default', 'human-suhang');
    });

    // Admin can leave self and remove member, but cannot remove owner
    const yunUser: HumanSender = {
      kind: 'human',
      id: 'human-yun',
      name: '周云',
      isSelf: true,
    };
    rerender(
      <WorkspaceDetailView
        currentUser={yunUser}
        workspaces={sampleWorkspaces}
        activeWorkspaceId="ws-default"
        members={sampleMembers}
        agents={[]}
        onSwitchWorkspace={vi.fn()}
        onCreateWorkspace={vi.fn()}
        onUpdateWorkspace={vi.fn()}
        onCreateInvite={vi.fn()}
        onJoinWorkspace={vi.fn()}
        onRemoveMember={onRemoveMember}
      />
    );

    expect(
      within(screen.getByTestId('org-member-row-human-self')).queryByRole(
        'button',
        { name: '移出组织' }
      )
    ).toBeNull();
    expect(
      within(screen.getByTestId('org-member-row-human-yun')).getByRole(
        'button',
        { name: '退出组织' }
      )
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId('org-member-row-human-suhang')).getByRole(
        'button',
        { name: '移出组织' }
      )
    ).toBeInTheDocument();
  });

  it('renders empty-organization onboarding card when no team workspaces exist, hides header org actions, and allows creating or joining an org inline', async () => {
    const onCreateWorkspace = vi.fn().mockResolvedValue(undefined);
    const onJoinWorkspace = vi.fn().mockResolvedValue({
      workspace: sampleWorkspaces[0],
      member: sampleMembers[0],
    });

    const personalOnly: Workspace[] = [
      {
        id: 'ws-personal',
        name: '个人空间',
        slug: 'personal',
        description: '仅个人可见',
        issuePrefix: 'MY',
        kind: 'personal',
        createdAt: '2026-12-01T08:00:00.000Z',
      },
    ];

    render(
      <WorkspaceDetailView
        currentUser={currentUser}
        workspaces={personalOnly}
        activeWorkspaceId="ws-personal"
        members={[]}
        agents={[ownClaude]}
        onSwitchWorkspace={vi.fn()}
        onCreateWorkspace={onCreateWorkspace}
        onUpdateWorkspace={vi.fn()}
        onCreateInvite={vi.fn()}
        onJoinWorkspace={onJoinWorkspace}
        onMountAgent={vi.fn()}
      />
    );

    // Header actions that require an active team workspace are hidden
    expect(screen.queryByRole('button', { name: '邀请成员' })).toBeNull();
    expect(screen.queryByRole('button', { name: /挂载我的 Agent/ })).toBeNull();
    expect(screen.queryByRole('button', { name: '切换组织' })).toBeNull();

    // Empty state exposes prominent 新建组织 and 加入组织 actions
    expect(screen.getByRole('button', { name: '新建组织' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '加入组织' })).toBeInTheDocument();

    // Create a new org inline
    fireEvent.click(screen.getByRole('button', { name: '新建组织' }));
    fireEvent.change(screen.getByLabelText('新组织名称'), {
      target: { value: '全栈协作组' },
    });
    fireEvent.change(screen.getByLabelText('任务前缀（可选）'), {
      target: { value: 'fs' },
    });
    fireEvent.click(screen.getByRole('button', { name: '创建' }));

    await waitFor(() => {
      expect(onCreateWorkspace).toHaveBeenCalledWith('全栈协作组', 'FS');
    });

    // Join an org inline
    fireEvent.click(screen.getByRole('button', { name: '加入组织' }));
    fireEvent.change(screen.getByLabelText('组织邀请码'), {
      target: { value: 'INV-777' },
    });
    fireEvent.click(screen.getByRole('button', { name: '确认加入' }));

    await waitFor(() => {
      expect(onJoinWorkspace).toHaveBeenCalledWith('INV-777');
    });
  });

  it('displays accessible error alerts when invite generation or workspace edit fails', async () => {
    const onCreateInvite = vi
      .fn()
      .mockRejectedValue(new Error('生成邀请码服务暂时不可用'));
    const onUpdateWorkspace = vi
      .fn()
      .mockRejectedValue(new Error('组织前缀已被占用'));

    render(
      <WorkspaceDetailView
        currentUser={currentUser}
        workspaces={sampleWorkspaces}
        activeWorkspaceId="ws-default"
        members={sampleMembers}
        agents={[ownClaude]}
        onSwitchWorkspace={vi.fn()}
        onCreateWorkspace={vi.fn()}
        onUpdateWorkspace={onUpdateWorkspace}
        onCreateInvite={onCreateInvite}
        onJoinWorkspace={vi.fn()}
      />
    );

    // Failed invite generation surfaces role="alert" without unhandled rejection
    fireEvent.click(screen.getByRole('button', { name: '邀请成员' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        '生成邀请码服务暂时不可用'
      );
    });

    // Failed workspace edit surfaces role="alert" inside edit dialog and keeps it open
    fireEvent.click(screen.getByRole('button', { name: '编辑组织信息' }));
    const editDialog = screen.getByRole('dialog', { name: '编辑组织' });
    fireEvent.change(within(editDialog).getByLabelText('任务前缀'), {
      target: { value: 'DUP' },
    });
    fireEvent.click(within(editDialog).getByRole('button', { name: '保存' }));

    await waitFor(() => {
      expect(within(editDialog).getByRole('alert')).toHaveTextContent(
        '组织前缀已被占用'
      );
    });
  });

  it('marks the top header as desktop-drag-region with desktop-no-drag on interactive controls', () => {
    render(
      <WorkspaceDetailView
        currentUser={currentUser}
        workspaces={sampleWorkspaces}
        activeWorkspaceId="ws-default"
        members={sampleMembers}
        agents={[ownClaude]}
        onSwitchWorkspace={vi.fn()}
        onCreateWorkspace={vi.fn()}
        onUpdateWorkspace={vi.fn()}
        onCreateInvite={vi.fn()}
        onJoinWorkspace={vi.fn()}
        onMountAgent={vi.fn()}
      />
    );

    const header = screen.getByRole('banner');
    expect(header).toHaveClass('desktop-drag-region');
    expect(
      within(header).getByRole('button', { name: '切换组织' })
    ).toHaveClass('desktop-no-drag');
    expect(
      within(header).getByRole('button', { name: '编辑组织信息' })
    ).toHaveClass('desktop-no-drag');
    expect(
      within(header).getByRole('button', { name: '挂载我的 Agent' })
    ).toHaveClass('desktop-no-drag');
    expect(
      within(header).getByRole('button', { name: '邀请成员' })
    ).toHaveClass('desktop-no-drag');
  });

  it('does not show 已复制 feedback when navigator.clipboard is unavailable', async () => {
    const invite: WorkspaceInvite = {
      code: 'INV-NOCLIP',
      workspaceId: 'ws-default',
      expiresAt: '2026-12-10T09:00:00.000Z',
    };
    const originalDescriptor = Object.getOwnPropertyDescriptor(
      navigator,
      'clipboard'
    );
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: undefined,
    });

    try {
      render(
        <WorkspaceDetailView
          currentUser={currentUser}
          workspaces={sampleWorkspaces}
          activeWorkspaceId="ws-default"
          members={sampleMembers}
          agents={[ownClaude]}
          onSwitchWorkspace={vi.fn()}
          onCreateWorkspace={vi.fn()}
          onUpdateWorkspace={vi.fn()}
          onCreateInvite={vi.fn().mockResolvedValue(invite)}
          onJoinWorkspace={vi.fn()}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: '邀请成员' }));
      await waitFor(() => {
        expect(
          screen.getByRole('status', { name: '最新生成的组织邀请码' })
        ).toHaveTextContent('INV-NOCLIP');
      });

      fireEvent.click(screen.getByRole('button', { name: '复制邀请链接' }));
      fireEvent.click(screen.getByRole('button', { name: '复制邀请码' }));
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(screen.queryByRole('button', { name: '已复制链接' })).toBeNull();
      expect(screen.queryByRole('button', { name: '已复制' })).toBeNull();
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(navigator, 'clipboard', originalDescriptor);
      }
    }
  });

  it('renders a collapsible 已归档 Agent section and restores archived agents on 恢复启用', async () => {
    const onRestoreAgent = vi.fn().mockResolvedValue(undefined);
    const archivedCodex: AgentSender = {
      kind: 'agent',
      id: 'agent-archived-codex',
      ownerId: 'human-self',
      ownerName: '林深',
      name: '已归档 Codex',
      platform: 'codex',
      badge: 'Codex',
      wakeState: 'offline',
      intro: '旧版代码执行助手',
      archivedAt: '2026-12-10T12:00:00.000Z',
    };

    render(
      <WorkspaceDetailView
        currentUser={currentUser}
        workspaces={sampleWorkspaces}
        activeWorkspaceId="ws-default"
        members={sampleMembers}
        agents={[ownClaude]}
        archivedAgents={[archivedCodex]}
        onRestoreAgent={onRestoreAgent}
        onSwitchWorkspace={vi.fn()}
        onCreateWorkspace={vi.fn()}
        onUpdateWorkspace={vi.fn()}
        onCreateInvite={vi.fn()}
        onJoinWorkspace={vi.fn()}
      />
    );

    const section = screen.getByTestId('archived-agents-section');
    const toggleBtn = within(section).getByRole('button', {
      name: /已归档 Agent \(1\)/,
    });
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');
    expect(
      within(section).queryByTestId('archived-agent-row-agent-archived-codex')
    ).toBeNull();

    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'true');
    const row = within(section).getByTestId(
      'archived-agent-row-agent-archived-codex'
    );
    expect(row).toHaveTextContent('已归档 Codex');

    fireEvent.click(within(row).getByRole('button', { name: '恢复启用' }));
    await waitFor(() => {
      expect(onRestoreAgent).toHaveBeenCalledWith('agent-archived-codex');
    });
  });
});
