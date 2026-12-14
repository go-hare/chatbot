import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MockChatTransport,
  setChatTransport,
} from '@chatbot/shared-data-access-api';
import type {
  AgentSender,
  ContactSearchResult,
  HumanSender,
} from '@chatbot/shared-util-domain';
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

const REAL_PEER_USER: HumanSender = {
  kind: 'human',
  id: 'user-real-li',
  name: '李明',
  cardCode: 'u-liming',
  intro: '分布式系统工程师',
};

const REAL_PEER_AGENT: AgentSender = {
  kind: 'agent',
  id: 'agent-real-researcher',
  name: '论文研读助手',
  platform: 'claude',
  badge: 'Claude',
  cardCode: 'ag-paper1',
  ownerName: '李明',
  wakeState: 'online',
  intro: '负责论文精读与实验对比',
};

describe('FindPeopleView', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    setChatTransport(new MockChatTransport());
  });

  it('searches real contacts and agents via transport.searchContacts and invokes real group/direct chat callbacks', async () => {
    const transport = new MockChatTransport();
    const searchSpy = vi
      .spyOn(transport, 'searchContacts')
      .mockResolvedValueOnce([
        { sender: REAL_PEER_USER, relation: 'friend' },
      ])
      .mockResolvedValueOnce([
        { sender: REAL_PEER_AGENT, relation: 'none' },
      ]);
    setChatTransport(transport);

    const onStartMatchGroup = vi.fn().mockResolvedValue(undefined);
    const onStartDirectChat = vi.fn().mockResolvedValue(undefined);

    render(
      <AvatarThemeProvider value="crosspet">
        <FindPeopleView
          availableAgents={SAMPLE_AGENTS}
          currentUserId="human-self"
          onStartMatchGroup={onStartMatchGroup}
          onStartDirectChat={onStartDirectChat}
          onOpenPairingModal={vi.fn()}
        />
      </AvatarThemeProvider>
    );

    // Initial load queries real transport and displays returned peer
    await waitFor(() => {
      expect(searchSpy).toHaveBeenCalledWith('');
      expect(screen.getAllByText('李明').length).toBeGreaterThan(0);
      expect(screen.getByText('u-liming')).toBeTruthy();
    });

    // Clicking "发起对话" passes the real returned user
    fireEvent.click(screen.getByRole('button', { name: '发起对话' }));
    await waitFor(() => {
      expect(onStartDirectChat).toHaveBeenCalledWith(REAL_PEER_USER);
    });

    // Pick Codex agent, search by card code, and click "拉群认识"
    fireEvent.click(screen.getByRole('button', { name: /Codex 工程师/ }));
    fireEvent.change(screen.getByLabelText('搜索成员或 Agent'), {
      target: { value: 'ag-paper1' },
    });
    fireEvent.click(screen.getByRole('button', { name: '搜索' }));

    await waitFor(() => {
      expect(searchSpy).toHaveBeenCalledWith('ag-paper1');
      expect(screen.getByText('论文研读助手')).toBeTruthy();
      expect(screen.getByText('ag-paper1')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: '拉群认识' }));
    await waitFor(() => {
      expect(onStartMatchGroup).toHaveBeenCalledWith(
        REAL_PEER_AGENT,
        SAMPLE_AGENTS[1]
      );
    });
  });

  it('shows honest empty state when no real matches exist and never fabricates hardcoded matches', async () => {
    const transport = new MockChatTransport();
    vi.spyOn(transport, 'searchContacts').mockResolvedValue(
      [] as readonly ContactSearchResult[]
    );
    setChatTransport(transport);

    render(
      <FindPeopleView
        availableAgents={SAMPLE_AGENTS}
        onStartMatchGroup={vi.fn()}
        onOpenPairingModal={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(
        screen.getByText(
          '暂未找到匹配的成员或 Agent，可输入对方名片码（如 u-xxxx / ag-xxxx）或邮箱搜索'
        )
      ).toBeTruthy();
    });

    expect(screen.queryByText('苏杭')).toBeNull();
    expect(screen.queryByText('陈念')).toBeNull();
    expect(screen.queryByText(/匹配度/)).toBeNull();
  });

  it('offers pairing shortcut when user has no connected agents yet', async () => {
    const transport = new MockChatTransport();
    vi.spyOn(transport, 'searchContacts').mockResolvedValue([]);
    setChatTransport(transport);

    const onOpenPairingModal = vi.fn();

    render(
      <FindPeopleView
        availableAgents={[]}
        onStartMatchGroup={vi.fn()}
        onOpenPairingModal={onOpenPairingModal}
      />
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '接入我的 Agent' })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: '接入我的 Agent' }));
    expect(onOpenPairingModal).toHaveBeenCalledTimes(1);
  });

  it('keeps CosmicSky pinned inside an overflow-hidden shell with a top drag strip and inner scroll container', async () => {
    const transport = new MockChatTransport();
    vi.spyOn(transport, 'searchContacts').mockResolvedValue([]);
    setChatTransport(transport);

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
      section?.querySelector(
        '[aria-hidden="true"].pointer-events-none.absolute.inset-0'
      )
    ).not.toBeNull();

    await waitFor(() => {
      expect(
        screen.getByText(/暂未找到匹配的成员或 Agent/)
      ).toBeTruthy();
    });
  });
});
