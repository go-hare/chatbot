import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ContactSearchResult, Sender } from '@chatbot/shared-util-domain';
import { InviteOthersModal } from './invite-others-modal';

const CANDIDATES: readonly Sender[] = [
  { kind: 'human', id: 'human-suhang', name: '苏杭' },
  { kind: 'human', id: 'human-chennian', name: '陈念' },
  {
    kind: 'agent',
    id: 'agent-kimi',
    name: 'Kimi 助手',
    platform: 'kimi',
    badge: 'Kimi',
    wakeState: 'fallback',
    wakeMode: { kind: 'checkin', intervalMinutes: 15 },
  },
];

describe('InviteOthersModal', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('supports contacts search & one-click invite, real email/card lookup & add, and invite link copy & reset', async () => {
    const onAddMember = vi.fn().mockResolvedValue(undefined);
    const matchedRealUser: Sender = {
      kind: 'human',
      id: 'user-real-alex',
      name: 'Alex Chen',
      cardCode: 'u-alex01',
    };
    const onSearchContacts = vi
      .fn<(query: string) => Promise<readonly ContactSearchResult[]>>()
      .mockResolvedValue([{ sender: matchedRealUser, relation: 'none' }]);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    render(
      <InviteOthersModal
        isOpen={true}
        onOpenChange={vi.fn()}
        groupId="grp-arch"
        groupName="产品设计与架构评审"
        currentUserId="human-self"
        candidates={CANDIDATES}
        onAddMember={onAddMember}
        onSearchContacts={onSearchContacts}
      />
    );

    // 1. Ways landing step shows 3 invite methods in official ChatBot order
    expect(screen.getByText('添加其他人或他们的 agent')).toBeTruthy();
    const linkBtn = screen.getByRole('button', { name: /发邀请链接/ });
    const emailBtn = screen.getByRole('button', { name: /用邮箱添加/ });
    const contactsBtn = screen.getByRole('button', { name: /从通讯录添加/ });
    expect(linkBtn).toBeTruthy();
    expect(emailBtn).toBeTruthy();
    expect(contactsBtn).toBeTruthy();

    // 2. Contacts flow: search + invite
    fireEvent.click(contactsBtn);
    const searchInput = screen.getByLabelText('搜索联系人');
    fireEvent.change(searchInput, { target: { value: '苏杭' } });
    expect(screen.getAllByText('苏杭').length).toBeGreaterThan(0);
    expect(screen.queryByText('陈念')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '邀请入群' }));
    await waitFor(() => {
      expect(onAddMember).toHaveBeenCalledWith(CANDIDATES[0]);
      expect(screen.getByText('已邀请')).toBeTruthy();
    });

    // Back to ways -> Real searchContacts lookup flow
    fireEvent.click(screen.getByRole('button', { name: '返回邀请方式' }));
    fireEvent.click(screen.getByRole('button', { name: /用邮箱添加/ }));

    fireEvent.change(screen.getByLabelText('邮箱地址'), {
      target: { value: 'alex.chen@company.dev' },
    });
    fireEvent.click(screen.getByRole('button', { name: '查找' }));

    await waitFor(() => {
      expect(onSearchContacts).toHaveBeenCalledWith('alex.chen@company.dev');
      expect(screen.getByText('Alex Chen')).toBeTruthy();
      expect(screen.getByText('u-alex01')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: '添加到群聊' }));
    await waitFor(() => {
      expect(onAddMember).toHaveBeenCalledWith(matchedRealUser);
      expect(screen.getByText('已添加到群聊')).toBeTruthy();
    });

    // Back to ways -> Link flow: copy + reset (fallback without onCreateGroupInvite)
    fireEvent.click(screen.getByRole('button', { name: '返回邀请方式' }));
    fireEvent.click(screen.getByRole('button', { name: /发邀请链接/ }));

    const initialLink = screen.getByTestId('group-invite-link').textContent ?? '';
    expect(initialLink).toMatch(/^http:\/\/localhost:3000\/join\/GRP-/);

    fireEvent.click(screen.getByRole('button', { name: /复制邀请链接/ }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(initialLink);
      expect(screen.getByText('已复制邀请链接')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /重置链接/ }));
    const resetLink = screen.getByTestId('group-invite-link').textContent ?? '';
    expect(resetLink).not.toBe(initialLink);
    expect(resetLink).toMatch(/^http:\/\/localhost:3000\/join\/GRP-/);
  });

  it('shows honest empty message and never fabricates fake human-email IDs when no matching user exists or only self matches', async () => {
    const onAddMember = vi.fn().mockResolvedValue(undefined);
    const onSearchContacts = vi
      .fn<(query: string) => Promise<readonly ContactSearchResult[]>>()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          sender: { kind: 'human', id: 'human-self', name: '林深', isSelf: true },
          relation: 'none',
        },
      ]);

    render(
      <InviteOthersModal
        isOpen={true}
        onOpenChange={vi.fn()}
        groupId="grp-arch"
        groupName="产品设计与架构评审"
        currentUserId="human-self"
        candidates={CANDIDATES}
        onAddMember={onAddMember}
        onSearchContacts={onSearchContacts}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /用邮箱添加/ }));
    fireEvent.change(screen.getByLabelText('邮箱地址'), {
      target: { value: 'nobody@unknown.example' },
    });
    fireEvent.click(screen.getByRole('button', { name: '查找' }));

    await waitFor(() => {
      expect(
        screen.getByText('未找到该账号，可复制上方邀请链接发给对方注册并加入')
      ).toBeTruthy();
    });
    expect(screen.queryByRole('button', { name: '添加到群聊' })).toBeNull();
    expect(onAddMember).not.toHaveBeenCalled();

    // Only self returned -> excluded and treated as not found
    fireEvent.change(screen.getByLabelText('邮箱地址'), {
      target: { value: 'lin@chatbot.local' },
    });
    fireEvent.click(screen.getByRole('button', { name: '查找' }));

    await waitFor(() => {
      expect(onSearchContacts).toHaveBeenCalledWith('lin@chatbot.local');
      expect(
        screen.getByText('未找到该账号，可复制上方邀请链接发给对方注册并加入')
      ).toBeTruthy();
    });
    expect(screen.queryByText('林深')).toBeNull();
    expect(onAddMember).not.toHaveBeenCalled();
  });

  it('calls onCreateGroupInvite on entering link step, supports reset, and surfaces errors', async () => {
    const onCreateGroupInvite = vi
      .fn()
      .mockResolvedValueOnce({
        code: 'GRP-AA11BB',
        groupId: 'grp-arch',
        expiresAt: '2026-12-18T00:00:00.000Z',
      })
      .mockResolvedValueOnce({
        code: 'GRP-CC22DD',
        groupId: 'grp-arch',
        expiresAt: '2026-12-18T00:00:00.000Z',
      })
      .mockRejectedValueOnce(new Error('仅群成员可生成邀请链接'));

    render(
      <InviteOthersModal
        isOpen={true}
        onOpenChange={vi.fn()}
        groupId="grp-arch"
        groupName="产品设计与架构评审"
        candidates={CANDIDATES}
        onAddMember={vi.fn().mockResolvedValue(undefined)}
        onCreateGroupInvite={onCreateGroupInvite}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /发邀请链接/ }));

    await waitFor(() => {
      expect(onCreateGroupInvite).toHaveBeenCalledWith('grp-arch', false);
      expect(screen.getByTestId('group-invite-link')).toHaveTextContent(
        'http://localhost:3000/join/GRP-AA11BB'
      );
    });

    fireEvent.click(screen.getByRole('button', { name: /重置链接/ }));
    await waitFor(() => {
      expect(onCreateGroupInvite).toHaveBeenCalledWith('grp-arch', true);
      expect(screen.getByTestId('group-invite-link')).toHaveTextContent(
        'http://localhost:3000/join/GRP-CC22DD'
      );
    });

    fireEvent.click(screen.getByRole('button', { name: /重置链接/ }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('仅群成员可生成邀请链接');
    });
  });

  it('recovers cleanly when clicking 重试生成 after a failure and ignores stale responses after groupId changes', async () => {
    const onCreateGroupInvite = vi
      .fn()
      .mockRejectedValueOnce(new Error('服务暂时不可用'))
      .mockResolvedValueOnce({
        code: 'GRP-RETRY1',
        groupId: 'grp-arch',
        expiresAt: '2026-12-18T00:00:00.000Z',
      });

    const { rerender } = render(
      <InviteOthersModal
        isOpen={true}
        onOpenChange={vi.fn()}
        groupId="grp-arch"
        groupName="产品设计与架构评审"
        candidates={CANDIDATES}
        onAddMember={vi.fn().mockResolvedValue(undefined)}
        onCreateGroupInvite={onCreateGroupInvite}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /发邀请链接/ }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('服务暂时不可用');
    });

    fireEvent.click(screen.getByRole('button', { name: '重试生成' }));
    await waitFor(() => {
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByTestId('group-invite-link')).toHaveTextContent(
        'http://localhost:3000/join/GRP-RETRY1'
      );
    });

    // Stale groupId response mid-flight must be ignored after switching to another group
    let resolveStale!: (value: {
      readonly code: string;
      readonly groupId: string;
      readonly expiresAt: string;
    }) => void;
    const staleAwareCreate = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveStale = resolve;
          })
      )
      .mockResolvedValueOnce({
        code: 'GRP-NEWGRP',
        groupId: 'grp-second',
        expiresAt: '2026-12-18T00:00:00.000Z',
      });

    rerender(
      <InviteOthersModal
        isOpen={true}
        onOpenChange={vi.fn()}
        groupId="grp-first"
        groupName="第一个群"
        candidates={CANDIDATES}
        onAddMember={vi.fn().mockResolvedValue(undefined)}
        onCreateGroupInvite={staleAwareCreate}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /发邀请链接/ }));
    await waitFor(() => {
      expect(staleAwareCreate).toHaveBeenCalledWith('grp-first', false);
    });

    // Switch groupId before the first request resolves
    rerender(
      <InviteOthersModal
        isOpen={true}
        onOpenChange={vi.fn()}
        groupId="grp-second"
        groupName="第二个群"
        candidates={CANDIDATES}
        onAddMember={vi.fn().mockResolvedValue(undefined)}
        onCreateGroupInvite={staleAwareCreate}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /发邀请链接/ }));
    await waitFor(() => {
      expect(screen.getByTestId('group-invite-link')).toHaveTextContent(
        'http://localhost:3000/join/GRP-NEWGRP'
      );
    });

    // Now resolve the stale request from grp-first; UI must still display grp-second's link
    resolveStale({
      code: 'GRP-STALE0',
      groupId: 'grp-first',
      expiresAt: '2026-12-18T00:00:00.000Z',
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.getByTestId('group-invite-link')).toHaveTextContent(
      'http://localhost:3000/join/GRP-NEWGRP'
    );
    expect(screen.getByTestId('group-invite-link')).not.toHaveTextContent(
      'GRP-STALE0'
    );
  });

  it('hides the contacts option when no candidates remain', () => {
    render(
      <InviteOthersModal
        isOpen={true}
        onOpenChange={vi.fn()}
        groupId="grp-arch"
        groupName="产品设计与架构评审"
        candidates={[]}
        onAddMember={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(screen.getByRole('button', { name: /发邀请链接/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /用邮箱添加/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /从通讯录添加/ })).toBeNull();
  });
});
