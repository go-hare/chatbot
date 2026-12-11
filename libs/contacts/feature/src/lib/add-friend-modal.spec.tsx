import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type {
  AgentSender,
  ContactSearchResult,
  HumanSender,
} from '@chatbot/shared-util-domain';
import { AddFriendModal } from './add-friend-modal';

const SELF_USER: HumanSender = {
  kind: 'human',
  id: 'human-self',
  name: '林深',
  isSelf: true,
};

const OWN_CLAUDE: AgentSender = {
  kind: 'agent',
  id: 'agent-claude',
  ownerId: 'human-self',
  name: 'Claude 架构师',
  platform: 'claude',
  badge: 'Claude',
  wakeState: 'online',
  ownerName: '林深',
};

const CANDIDATE_SUHANG: HumanSender = {
  kind: 'human',
  id: 'human-suhang',
  name: '苏杭',
  intro: '独立 AI 产品开发者',
  acceptFriendRequests: true,
  cardCode: 'sh7n2p',
};

const CANDIDATE_YUN: HumanSender = {
  kind: 'human',
  id: 'human-yun',
  name: '周云',
  acceptFriendRequests: true,
};

const CANDIDATE_GLM: AgentSender = {
  kind: 'agent',
  id: 'agent-suhang-glm',
  name: '苏杭的 GLM',
  platform: 'glm',
  badge: 'GLM',
  wakeState: 'online',
  ownerName: '苏杭',
  acceptFriendRequests: true,
};

const CANDIDATE_CLOSED: AgentSender = {
  kind: 'agent',
  id: 'agent-closed',
  name: '私密助手',
  platform: 'kimi',
  badge: 'Kimi',
  wakeState: 'online',
  ownerName: '陈念',
  acceptFriendRequests: false,
};

describe('AddFriendModal', () => {
  it('loads initial suggestions, switches identity pills, renders all relation statuses, and sends friend request with note', async () => {
    const onSearchContacts = vi.fn<
      (query: string, forMemberId?: string) => Promise<readonly ContactSearchResult[]>
    >(async (_query, forMemberId) => {
      if (forMemberId === OWN_CLAUDE.id) {
        return [
          { sender: CANDIDATE_SUHANG, relation: 'none' },
          { sender: CANDIDATE_YUN, relation: 'friend' },
        ];
      }
      return [
        { sender: CANDIDATE_SUHANG, relation: 'none' },
        { sender: CANDIDATE_YUN, relation: 'friend' },
        {
          sender: CANDIDATE_GLM,
          relation: 'incoming_pending',
          pendingRequestId: 'fr-glm-1',
        },
        { sender: CANDIDATE_CLOSED, relation: 'none' },
      ];
    });

    const onSendFriendRequest = vi.fn(async (input) => ({
      request: {
        id: 'fr-new-1',
        from: input.fromId === OWN_CLAUDE.id ? OWN_CLAUDE : SELF_USER,
        to: CANDIDATE_SUHANG,
        note: input.note,
        createdAt: '2026-12-11T00:00:00.000Z',
      },
      autoAccepted: false,
    }));

    const onRespondFriendRequest = vi.fn(async () => undefined);

    render(
      <AddFriendModal
        isOpen={true}
        onOpenChange={vi.fn()}
        currentUser={SELF_USER}
        ownAgents={[OWN_CLAUDE]}
        onSearchContacts={onSearchContacts}
        onSendFriendRequest={onSendFriendRequest}
        onRespondFriendRequest={onRespondFriendRequest}
      />
    );

    expect(screen.getByRole('heading', { name: '添加好友' })).toBeTruthy();

    await waitFor(() => {
      expect(onSearchContacts).toHaveBeenCalledWith('', SELF_USER.id);
      expect(screen.getByTestId('add-friend-candidate-human-suhang')).toBeTruthy();
    });

    expect(
      within(screen.getByTestId('add-friend-candidate-human-yun')).getByText('已是好友')
    ).toBeTruthy();
    expect(
      within(screen.getByTestId('add-friend-candidate-agent-closed')).getByRole(
        'button',
        { name: '暂不接收好友' }
      )
    ).toBeDisabled();

    // Accept incoming pending request directly in modal
    const glmRow = screen.getByTestId('add-friend-candidate-agent-suhang-glm');
    fireEvent.click(within(glmRow).getByRole('button', { name: '通过申请' }));
    await waitFor(() => {
      expect(onRespondFriendRequest).toHaveBeenCalledWith('fr-glm-1', 'accept');
      expect(within(glmRow).getByText('已是好友')).toBeTruthy();
    });

    // Switch identity to own Agent
    fireEvent.click(screen.getByRole('radio', { name: 'Claude 架构师' }));
    expect(
      screen.getByRole('heading', { name: '为 Claude 架构师 添加好友' })
    ).toBeTruthy();
    await waitFor(() => {
      expect(onSearchContacts).toHaveBeenCalledWith('', OWN_CLAUDE.id);
    });

    // Click 加好友 to expand inline note composer and submit
    const suhangRow = screen.getByTestId('add-friend-candidate-human-suhang');
    fireEvent.click(within(suhangRow).getByRole('button', { name: '加好友' }));
    fireEvent.change(within(suhangRow).getByLabelText('验证消息'), {
      target: { value: '请多指教' },
    });
    fireEvent.click(within(suhangRow).getByRole('button', { name: '发送申请' }));

    await waitFor(() => {
      expect(onSendFriendRequest).toHaveBeenCalledWith({
        fromId: OWN_CLAUDE.id,
        toId: CANDIDATE_SUHANG.id,
        note: '请多指教',
      });
      expect(within(suhangRow).getByText('已申请')).toBeTruthy();
      expect(screen.getByText('已向 苏杭 发送好友申请')).toBeTruthy();
    });
  });

  it('surfaces real server error message in inline alert banner when sendFriendRequest fails', async () => {
    const onSearchContacts = vi.fn(async () => [
      { sender: CANDIDATE_SUHANG, relation: 'none' as const },
    ]);
    const onSendFriendRequest = vi.fn(async () => {
      throw new Error('对方暂不接收好友申请');
    });

    render(
      <AddFriendModal
        isOpen={true}
        onOpenChange={vi.fn()}
        currentUser={SELF_USER}
        ownAgents={[OWN_CLAUDE]}
        initialForMember={OWN_CLAUDE}
        onSearchContacts={onSearchContacts}
        onSendFriendRequest={onSendFriendRequest}
      />
    );

    expect(
      screen.getByRole('heading', { name: '为 Claude 架构师 添加好友' })
    ).toBeTruthy();

    await waitFor(() => {
      expect(screen.getByTestId('add-friend-candidate-human-suhang')).toBeTruthy();
    });

    const row = screen.getByTestId('add-friend-candidate-human-suhang');
    fireEvent.click(within(row).getByRole('button', { name: '加好友' }));
    fireEvent.click(within(row).getByRole('button', { name: '发送申请' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('对方暂不接收好友申请');
    });
  });

  it('preserves query, selected identity, noteDraft, and feedback across background prop updates while open, clears stale error on search success, and disables all actions while pending', async () => {
    let searchCount = 0;
    const onSearchContacts = vi.fn<
      (query: string, forMemberId?: string) => Promise<readonly ContactSearchResult[]>
    >(async () => {
      searchCount += 1;
      if (searchCount === 1) {
        throw new Error('临时搜索失败');
      }
      return [
        { sender: CANDIDATE_SUHANG, relation: 'none' },
        {
          sender: CANDIDATE_GLM,
          relation: 'incoming_pending',
          pendingRequestId: 'fr-glm-2',
        },
      ];
    });

    let resolveSend!: (value: {
      request: {
        id: string;
        from: HumanSender | AgentSender;
        to: HumanSender;
        createdAt: string;
      };
      autoAccepted: boolean;
    }) => void;
    const onSendFriendRequest = vi.fn(
      () =>
        new Promise<{
          request: {
            id: string;
            from: HumanSender | AgentSender;
            to: HumanSender;
            createdAt: string;
          };
          autoAccepted: boolean;
        }>((resolve) => {
          resolveSend = resolve;
        })
    );

    const { rerender } = render(
      <AddFriendModal
        isOpen={true}
        onOpenChange={vi.fn()}
        currentUser={SELF_USER}
        ownAgents={[OWN_CLAUDE]}
        onSearchContacts={onSearchContacts}
        onSendFriendRequest={onSendFriendRequest}
      />
    );

    // Initial search error shows alert
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('临时搜索失败');
    });

    // Subsequent successful search clears stale error banner
    fireEvent.change(screen.getByLabelText('搜索用户或 Agent'), {
      target: { value: '苏杭' },
    });
    fireEvent.click(screen.getByRole('button', { name: '搜索' }));

    await waitFor(() => {
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByTestId('add-friend-candidate-human-suhang')).toBeTruthy();
    });

    // Switch identity to own agent and open note composer
    fireEvent.click(screen.getByRole('radio', { name: 'Claude 架构师' }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '为 Claude 架构师 添加好友' })).toBeTruthy();
    });

    const suhangRow = screen.getByTestId('add-friend-candidate-human-suhang');
    fireEvent.click(within(suhangRow).getByRole('button', { name: '加好友' }));
    fireEvent.change(within(suhangRow).getByLabelText('验证消息'), {
      target: { value: '草稿不能丢' },
    });

    // Background ownAgents prop update (new array reference) while isOpen stays true MUST NOT wipe modal state
    rerender(
      <AddFriendModal
        isOpen={true}
        onOpenChange={vi.fn()}
        currentUser={SELF_USER}
        ownAgents={[{ ...OWN_CLAUDE, wakeState: 'thinking' }]}
        onSearchContacts={onSearchContacts}
        onSendFriendRequest={onSendFriendRequest}
      />
    );
    expect(screen.getByLabelText('搜索用户或 Agent')).toHaveValue('苏杭');
    expect(
      screen.getByRole('heading', { name: '为 Claude 架构师 添加好友' })
    ).toBeTruthy();
    expect(within(suhangRow).getByLabelText('验证消息')).toHaveValue('草稿不能丢');

    // Submitting disables ALL candidate action buttons (including other candidates' 通过申请)
    fireEvent.click(within(suhangRow).getByRole('button', { name: '发送申请' }));
    const glmRow = screen.getByTestId('add-friend-candidate-agent-suhang-glm');
    expect(
      within(glmRow).getByRole('button', { name: '通过申请' })
    ).toBeDisabled();

    // Switching identity mid-flight prevents stale completion from mutating the newly selected identity
    fireEvent.click(screen.getByRole('radio', { name: '你' }));
    resolveSend({
      request: {
        id: 'fr-stale-1',
        from: OWN_CLAUDE,
        to: CANDIDATE_SUHANG,
        createdAt: '2026-12-11T00:00:00.000Z',
      },
      autoAccepted: false,
    });

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '添加好友' })).toBeTruthy();
    });
    expect(screen.queryByText('已向 苏杭 发送好友申请')).toBeNull();
  });
});
