import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { HumanSender } from '@chatbot/shared-util-domain';
import { ProfileCardModal } from './profile-card-modal';

const SAMPLE_USER: HumanSender = {
  kind: 'human',
  id: 'human-self',
  name: '林深',
  isSelf: true,
  intro: '全栈架构师，专注多 Agent 协作工具与桌面端交互设计。',
  acceptFriendRequests: true,
  cardCode: 'ls8x2k',
};

describe('ProfileCardModal', () => {
  it('disables save until dirty, saves edited name/intro/friend-request toggle, and closes', () => {
    const onSaveProfile = vi.fn();
    const onOpenChange = vi.fn();

    render(
      <ProfileCardModal
        isOpen={true}
        onOpenChange={onOpenChange}
        user={SAMPLE_USER}
        onSaveProfile={onSaveProfile}
      />
    );

    expect(screen.getByRole('heading', { name: '你的资料' })).toBeTruthy();
    expect(screen.getByText('展示在群聊和个人名片上的样子')).toBeTruthy();
    expect(screen.getByText('真人')).toBeTruthy();
    expect(screen.getByText('localhost:3000/c/ls8x2k')).toBeTruthy();

    const saveButton = screen.getByRole('button', { name: '保存' });
    expect(saveButton).toBeDisabled();

    // Blank name cannot be saved
    const nameInput = screen.getByLabelText('昵称');
    fireEvent.change(nameInput, { target: { value: '   ' } });
    expect(saveButton).toBeDisabled();

    // Editing name, intro, and friend request switch enables save
    fireEvent.change(nameInput, { target: { value: ' 林晚 ' } });
    const introInput = screen.getByLabelText('个人简介');
    fireEvent.change(introInput, {
      target: { value: '打造安静克制的多 Agent 工作台。' },
    });
    const friendSwitch = screen.getByRole('switch', { name: '接收好友申请' });
    expect(friendSwitch.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(friendSwitch);
    expect(friendSwitch.getAttribute('aria-checked')).toBe('false');

    expect(saveButton).not.toBeDisabled();
    fireEvent.click(saveButton);

    expect(onSaveProfile).toHaveBeenCalledTimes(1);
    expect(onSaveProfile).toHaveBeenCalledWith({
      name: '林晚',
      avatar: undefined,
      intro: '打造安静克制的多 Agent 工作台。',
      acceptFriendRequests: false,
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('switches to share view, copies the card link, navigates back, and resets on close/reopen', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const { rerender } = render(
      <ProfileCardModal
        isOpen={true}
        onOpenChange={vi.fn()}
        user={SAMPLE_USER}
        onSaveProfile={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '分享' }));
    expect(screen.getByRole('heading', { name: '分享名片' })).toBeTruthy();
    expect(screen.getByText('真人')).toBeTruthy();
    expect(screen.getByText('已开启通过名片接收好友申请')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '复制链接' }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('http://localhost:3000/c/ls8x2k');
    });
    expect(screen.getByText('已复制')).toBeTruthy();

    // Navigate back to edit view
    fireEvent.click(screen.getByRole('button', { name: '返回你的资料' }));
    expect(screen.getByRole('heading', { name: '你的资料' })).toBeTruthy();

    // Switch to share again, then close & reopen -> resets to edit view
    fireEvent.click(screen.getByRole('button', { name: '分享' }));
    expect(screen.getByRole('heading', { name: '分享名片' })).toBeTruthy();

    rerender(
      <ProfileCardModal
        isOpen={false}
        onOpenChange={vi.fn()}
        user={SAMPLE_USER}
        onSaveProfile={vi.fn()}
      />
    );
    rerender(
      <ProfileCardModal
        isOpen={true}
        onOpenChange={vi.fn()}
        user={SAMPLE_USER}
        onSaveProfile={vi.fn()}
      />
    );

    expect(screen.getByRole('heading', { name: '你的资料' })).toBeTruthy();
  });

  it('shows replace/remove menu when a custom photo exists and saves avatar removal', () => {
    const onSaveProfile = vi.fn();
    const userWithPhoto: HumanSender = {
      ...SAMPLE_USER,
      avatar: 'data:image/png;base64,AAAA',
    };

    render(
      <ProfileCardModal
        isOpen={true}
        onOpenChange={vi.fn()}
        user={userWithPhoto}
        onSaveProfile={onSaveProfile}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '编辑头像照片' }));
    expect(screen.getByRole('menuitem', { name: '更换照片' })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: '移除照片' }));

    const saveButton = screen.getByRole('button', { name: '保存' });
    expect(saveButton).not.toBeDisabled();
    fireEvent.click(saveButton);

    expect(onSaveProfile).toHaveBeenCalledWith(
      expect.objectContaining({ avatar: undefined })
    );
  });

  it('disables share action and shows unavailable notice when user has no cardCode instead of falling back to seed cardCode', () => {
    const userWithoutCardCode: HumanSender = {
      kind: 'human',
      id: 'human-new',
      name: '新成员',
      isSelf: true,
      intro: '刚注册的用户',
      acceptFriendRequests: true,
    };

    render(
      <ProfileCardModal
        isOpen={true}
        onOpenChange={vi.fn()}
        user={userWithoutCardCode}
        onSaveProfile={vi.fn()}
      />
    );

    expect(screen.getByText('名片码暂不可用')).toBeTruthy();
    expect(screen.queryByText(/ls8x2k/)).toBeNull();
    expect(screen.getByRole('button', { name: '分享' })).toBeDisabled();
  });
});
