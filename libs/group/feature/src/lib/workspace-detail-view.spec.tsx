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

    // Copy invite code from banner
    fireEvent.click(screen.getByRole('button', { name: '复制邀请码' }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('INV-888');
      expect(screen.getByRole('button', { name: '已复制' })).toBeInTheDocument();
    });

    // Open 分享链接 tab and join another workspace by invite code
    fireEvent.click(invitesTab);
    expect(screen.getAllByText('INV-888').length).toBeGreaterThanOrEqual(1);

    fireEvent.change(screen.getByLabelText('输入组织邀请码'), {
      target: { value: 'INV-999' },
    });
    fireEvent.click(screen.getByRole('button', { name: '加入组织' }));

    await waitFor(() => {
      expect(onJoinWorkspace).toHaveBeenCalledWith('INV-999');
      expect(
        screen.getByText('已加入组织「产品体验实验室」')
      ).toBeInTheDocument();
    });
  });
});
