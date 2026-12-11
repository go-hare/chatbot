import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Sender } from '@chatbot/shared-util-domain';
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

  it('supports contacts search & one-click invite, email lookup & send, and invite link copy & reset', async () => {
    const onAddMember = vi.fn().mockResolvedValue(undefined);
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
        candidates={CANDIDATES}
        onAddMember={onAddMember}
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

    // Back to ways -> Email flow
    fireEvent.click(screen.getByRole('button', { name: '返回邀请方式' }));
    fireEvent.click(screen.getByRole('button', { name: /用邮箱添加/ }));

    fireEvent.change(screen.getByLabelText('邮箱地址'), {
      target: { value: 'alex.chen@company.dev' },
    });
    fireEvent.click(screen.getByRole('button', { name: '查找' }));

    expect(screen.getByText('Alex Chen')).toBeTruthy();
    expect(screen.getByText('alex.chen@company.dev')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '发送邀请' }));
    await waitFor(() => {
      expect(onAddMember).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'human', name: 'Alex Chen' })
      );
      expect(screen.getByText('已发送邀请')).toBeTruthy();
    });

    // Back to ways -> Link flow: copy + reset
    fireEvent.click(screen.getByRole('button', { name: '返回邀请方式' }));
    fireEvent.click(screen.getByRole('button', { name: /发邀请链接/ }));

    const initialLink = screen.getByTestId('group-invite-link').textContent ?? '';
    expect(initialLink).toMatch(
      /^https:\/\/chatbot\.local\/join\/grp-arch\?invite=/
    );

    fireEvent.click(screen.getByRole('button', { name: /复制邀请链接/ }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(initialLink);
      expect(screen.getByText('已复制邀请链接')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /重置链接/ }));
    const resetLink = screen.getByTestId('group-invite-link').textContent ?? '';
    expect(resetLink).not.toBe(initialLink);
    expect(resetLink).toContain('https://chatbot.local/join/grp-arch?invite=');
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
