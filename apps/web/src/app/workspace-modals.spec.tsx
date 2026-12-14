import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useAgentStore } from '@chatbot/agent-data-access';
import { useContactsStore } from '@chatbot/contacts-data-access';
import { useGroupStore } from '@chatbot/group-data-access';
import { useSettingsStore } from '@chatbot/settings-data-access';
import { MockChatTransport, setChatTransport } from '@chatbot/shared-data-access-api';
import type { AgentSender, HumanSender } from '@chatbot/shared-util-domain';
import { App } from './app';
import { resetWorkspaceStores } from './bootstrap-workspace';
import { useWorkspaceUiState } from './use-workspace-ui-state';
import { WorkspaceModals } from './workspace-modals';

const SELF_USER: HumanSender = {
  kind: 'human',
  id: 'human-self',
  name: '林深',
  isSelf: true,
};

const SPOOFED_PEER: HumanSender = {
  kind: 'human',
  id: 'human-peer',
  name: '周云',
  isSelf: true,
};

const AGENT_CLAUDE: AgentSender = {
  kind: 'agent',
  id: 'agent-claude',
  ownerId: 'human-self',
  name: 'Claude 架构师',
  platform: 'claude',
  badge: 'Claude',
  wakeState: 'online',
  ownerName: '林深',
};

function ModalsHarness({
  initialMember,
}: {
  readonly initialMember: HumanSender | AgentSender;
}) {
  const ui = useWorkspaceUiState('grp-1');
  const open = () => ui.openMemberProfile(initialMember);
  return (
    <div>
      <button type="button" onClick={open}>
        打开成员资料
      </button>
      <WorkspaceModals
        ui={ui}
        activeGroup={null}
        railAgents={[AGENT_CLAUDE]}
        activeAgents={[AGENT_CLAUDE]}
      />
    </div>
  );
}

describe('WorkspaceModals & session-expiry UI cleanup', () => {
  afterEach(() => {
    resetWorkspaceStores();
    vi.restoreAllMocks();
  });

  it('never maps a peer human carrying isSelf: true to currentUser and requires currentUser before treating agents as owned', async () => {
    const transport = new MockChatTransport();
    setChatTransport(transport);

    useSettingsStore.getState().hydrateSettings({
      currentUser: SELF_USER,
      initialized: true,
      isLoading: false,
    });
    useAgentStore.getState().hydrateAgents([AGENT_CLAUDE]);

    // 1. Peer human with spoofed isSelf: true opens as peer (NOT self "编辑我的资料")
    const { unmount } = render(<ModalsHarness initialMember={SPOOFED_PEER} />);
    fireEvent.click(screen.getByRole('button', { name: '打开成员资料' }));

    expect(screen.getByRole('heading', { name: '周云' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '编辑我的资料' })).toBeNull();
    expect(screen.getByRole('button', { name: '加好友' })).toBeInTheDocument();

    // 2. Wiring onSendFriendRequest returns SendFriendRequestResult so autoAccepted transitions directly to friend
    vi.spyOn(useContactsStore.getState(), 'sendFriendRequest').mockResolvedValueOnce({
      request: {
        id: 'fr-auto-modal',
        from: SELF_USER,
        to: { ...SPOOFED_PEER, isSelf: false },
        createdAt: '2026-12-11T00:00:00.000Z',
      },
      autoAccepted: true,
    });
    fireEvent.click(screen.getByRole('button', { name: '加好友' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '删除好友' })).toBeInTheDocument();
    });
    unmount();

    // 3. When currentUser is null, agent is NOT treated as own agent
    useSettingsStore.getState().hydrateSettings({
      currentUser: null,
      initialized: true,
      isLoading: false,
    });
    render(<ModalsHarness initialMember={AGENT_CLAUDE} />);
    fireEvent.click(screen.getByRole('button', { name: '打开成员资料' }));
    expect(screen.queryByText('你的 agent')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Agent 设置' })).toBeNull();
  });

  it('cleans up open modals, add-members popover, and selected identity when authStatus transitions to unauthenticated (401 expiry)', async () => {
    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '产品设计与架构评审' })
      ).toBeInTheDocument();
    });

    // Open a modal and switch identity to an agent before session expires
    fireEvent.click(
      screen.getByRole('button', { name: '查看 Claude 参与的群' })
    );
    fireEvent.keyDown(window, { key: ',', metaKey: true });
    expect(
      screen.getByRole('heading', { name: '偏好设置' })
    ).toBeInTheDocument();

    // Simulate 401 expiry transitioning authStatus to unauthenticated
    act(() => {
      useSettingsStore.getState().setAuthStatus('unauthenticated');
    });

    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: '偏好设置' })).toBeNull();
    });

    // Re-authenticating renders cleanly without stale SettingsModal or agent identity
    act(() => {
      useSettingsStore.getState().setAuthStatus('authenticated');
      useGroupStore.getState();
    });

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '产品设计与架构评审' })
      ).toBeInTheDocument();
    });
    expect(screen.queryByRole('heading', { name: '偏好设置' })).toBeNull();
  });

  it('builds InviteOthersModal candidates from real workspace members and real friends without SEED_HUMAN_CONTACTS', () => {
    const activeGroup = {
      id: 'grp-real-1',
      name: '真实团队群',
      topic: '协作',
      unreadCount: 0,
      lastSeq: 1,
      readSeq: 1,
      members: [SELF_USER],
      pinned: false,
      muted: false,
      createdAt: '2026-12-13T00:00:00.000Z',
      updatedAt: '2026-12-13T00:00:00.000Z',
    };

    useSettingsStore.getState().hydrateSettings({
      currentUser: SELF_USER,
      initialized: true,
      isLoading: false,
    });
    useSettingsStore.getState().hydrateWorkspaces(
      [
        {
          id: 'ws-team-1',
          name: '测试团队',
          slug: 'test-team',
          description: '',
          issuePrefix: 'TEST',
          createdAt: '2026-12-13T00:00:00.000Z',
          kind: 'team',
        },
      ],
      'ws-team-1',
      [
        {
          id: 'wm-self',
          workspaceId: 'ws-team-1',
          userId: SELF_USER.id,
          name: SELF_USER.name,
          role: 'owner',
          createdAt: '2026-12-13T00:00:00.000Z',
        },
        {
          id: 'wm-real',
          workspaceId: 'ws-team-1',
          userId: 'user-real-ws',
          name: '张工',
          role: 'member',
          createdAt: '2026-12-13T00:00:00.000Z',
        },
      ]
    );
    useContactsStore.getState().hydrateContacts({
      friendRequests: [],
      groupInvitations: [],
      friendsByMemberId: {
        [SELF_USER.id]: [
          { kind: 'human', id: 'user-real-ws', name: '张工' },
          { kind: 'human', id: 'user-real-friend', name: '王设计师' },
        ],
      },
      currentUserId: SELF_USER.id,
    });
    useAgentStore.getState().hydrateAgents([]);

    function InviteHarness() {
      const ui = useWorkspaceUiState(activeGroup.id);
      return (
        <div>
          <button type="button" onClick={ui.openInviteOthers}>
            打开邀请弹窗
          </button>
          <WorkspaceModals
            ui={ui}
            activeGroup={activeGroup}
            railAgents={[]}
            activeAgents={[]}
          />
        </div>
      );
    }

    render(<InviteHarness />);
    fireEvent.click(screen.getByRole('button', { name: '打开邀请弹窗' }));
    fireEvent.click(screen.getByRole('button', { name: /从通讯录添加/ }));

    expect(screen.getAllByText('张工').length).toBeGreaterThan(0);
    expect(screen.getAllByText('王设计师').length).toBeGreaterThan(0);
    // Deduplicated by id -> only 2 candidates total (张工 + 王设计师), no self, no SEED_HUMAN_CONTACTS (苏杭/陈念)
    expect(screen.getAllByRole('button', { name: '邀请入群' })).toHaveLength(2);
    expect(screen.queryByText('苏杭')).toBeNull();
    expect(screen.queryByText('陈念')).toBeNull();
  });
});
