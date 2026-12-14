import { StrictMode } from 'react';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { useGroupStore } from '@chatbot/group-data-access';
import { useSettingsStore } from '@chatbot/settings-data-access';
import {
  MockChatTransport,
  setChatTransport,
} from '@chatbot/shared-data-access-api';
import type { DesktopBridge } from '@chatbot/shared-util-desktop';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './app';
import { resetWorkspaceStores } from './bootstrap-workspace';
import { InviteIntentModal } from './invite-intent-modal';

const PENDING_INVITE_STORAGE_KEY = 'chatbot:pending-invite-intent';

function createDesktopBridgeStub(options?: {
  readonly pendingDeepLink?: string | null;
  readonly onRegisterDeepLink?: (listener: (url: string) => void) => void;
}): DesktopBridge {
  return {
    getCapabilities: () => ({
      isDesktop: true,
      platform: 'electron-mac',
      supportsNativeNotifications: false,
      supportsLocalAgentFallback: false,
      supportsGlobalShortcut: false,
      supportsNativeWebView: false,
      supportsDaemonManager: false,
      supportsTrafficLightInset: false,
      isFullscreen: false,
    }),
    showNotification: vi.fn().mockResolvedValue(undefined),
    setBadgeCount: vi.fn().mockResolvedValue(undefined),
    copyText: vi.fn().mockResolvedValue(true),
    requestLocalAgentConsent: vi.fn().mockResolvedValue({ granted: false }),
    openExternal: vi.fn().mockResolvedValue(true),
    consumePendingDeepLink: vi
      .fn()
      .mockResolvedValue(options?.pendingDeepLink ?? null),
    onDeepLink: vi.fn((listener: (url: string) => void) => {
      options?.onRegisterDeepLink?.(listener);
      return () => undefined;
    }),
  };
}

describe('Invite link & profile card recognition flows', () => {
  beforeEach(() => {
    resetWorkspaceStores();
    window.sessionStorage.clear();
    window.history.replaceState(null, '', '/');
    delete window.chatbotDesktop;
  });

  afterEach(() => {
    delete window.chatbotDesktop;
    window.sessionStorage.clear();
    window.history.replaceState(null, '', '/');
    resetWorkspaceStores();
  });

  it('recognizes startup /join/INV-* URL, normalizes URL back to /, previews workspace, and joins on confirmation', async () => {
    const transport = new MockChatTransport();
    const wsInvite = await transport.createWorkspaceInvite('ws-design');
    setChatTransport(transport);

    window.history.replaceState(null, '', `/join/${wsInvite.code.toLowerCase()}`);

    render(<App />);

    expect(window.location.pathname).toBe('/');

    await waitFor(() => {
      const dialog = screen.getByRole('dialog');
      expect(
        within(dialog).getByRole('heading', { name: '加入组织空间' })
      ).toBeInTheDocument();
      expect(within(dialog).getByText('产品体验实验室')).toBeInTheDocument();
      expect(within(dialog).getByText(wsInvite.code)).toBeInTheDocument();
    });

    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: '加入组织空间',
      })
    );

    await waitFor(() => {
      expect(useSettingsStore.getState().activeWorkspaceId).toBe('ws-design');
      expect(
        screen.queryByRole('heading', { name: '加入组织空间' })
      ).toBeNull();
    });
    expect(
      window.sessionStorage.getItem(PENDING_INVITE_STORAGE_KEY)
    ).toBeNull();
  });

  it('recognizes startup /join/GRP-* URL, previews group, and joins & selects the group on confirmation', async () => {
    const transport = new MockChatTransport();
    const targetGroup = await transport.createGroup({
      name: '深水区架构讨论组',
      topic: '一起讨论跨端深链与邀请架构',
      agentIds: ['agent-claude'],
    });
    const grpInvite = await transport.createGroupInvite(targetGroup.id);
    setChatTransport(transport);

    window.history.replaceState(null, '', `/join/${grpInvite.code}`);

    render(<App />);

    await waitFor(() => {
      const dialog = screen.getByRole('dialog');
      expect(
        within(dialog).getByRole('heading', { name: '加入群聊' })
      ).toBeInTheDocument();
      expect(within(dialog).getByText('深水区架构讨论组')).toBeInTheDocument();
      expect(
        within(dialog).getByText('一起讨论跨端深链与邀请架构')
      ).toBeInTheDocument();
    });

    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: '加入群聊',
      })
    );

    await waitFor(() => {
      expect(useGroupStore.getState().activeGroupId).toBe(targetGroup.id);
      expect(screen.queryByRole('heading', { name: '加入群聊' })).toBeNull();
    });
  });

  it('consumes pending desktop deep link on mount and handles live onDeepLink card handoff', async () => {
    const transport = new MockChatTransport();
    const grpInvite = await transport.createGroupInvite('grp-arch');
    setChatTransport(transport);

    let emitDeepLink: ((url: string) => void) | null = null;
    window.chatbotDesktop = createDesktopBridgeStub({
      pendingDeepLink: `chatbot://join/${grpInvite.code}`,
      onRegisterDeepLink: (listener) => {
        emitDeepLink = listener;
      },
    });

    render(<App />);

    // 1. consumePendingDeepLink opens group join confirmation modal
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '加入群聊' })
      ).toBeInTheDocument();
      expect(screen.getByText(grpInvite.code)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: '加入群聊' })).toBeNull();
    });

    // 2. Live onDeepLink with profile card opens card modal and sends friend request
    expect(emitDeepLink).not.toBeNull();
    act(() => {
      emitDeepLink?.('chatbot://c/sh7n2p');
    });

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '苏杭' })
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: '发送好友申请' })
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: '发送好友申请' }));

    await waitFor(() => {
      expect(
        screen.getByText(/好友申请已发送/)
      ).toBeInTheDocument();
    });
  });

  it('preserves pending invite across unauthenticated -> authenticated transition and opens confirmation automatically after login', async () => {
    const transport = new MockChatTransport();
    const wsInvite = await transport.createWorkspaceInvite('ws-design');
    await transport.logout();
    setChatTransport(transport);

    useSettingsStore.getState().setAuthStatus('unauthenticated');
    window.history.replaceState(null, '', `/join/${wsInvite.code}`);

    render(<App />);

    // Unauthenticated banner appears above AuthView and intent is persisted in sessionStorage
    const banner = await screen.findByTestId('pending-invite-auth-banner');
    expect(banner).toHaveTextContent(wsInvite.code);
    expect(banner).toHaveTextContent('登录后将自动为你打开加入确认');
    expect(
      window.sessionStorage.getItem(PENDING_INVITE_STORAGE_KEY)
    ).toContain(wsInvite.code);

    // Log in via AuthView email/password form
    fireEvent.change(screen.getByLabelText('邮箱或用户名'), {
      target: { value: 'lin@chatbot.local' },
    });
    fireEvent.change(screen.getByLabelText('密码'), {
      target: { value: 'password123' },
    });
    fireEvent.click(screen.getByRole('button', { name: '登录' }));

    // After authentication completes, confirmation modal opens automatically and storage is cleared
    await waitFor(() => {
      const dialog = screen.getByRole('dialog');
      expect(
        within(dialog).getByRole('heading', { name: '加入组织空间' })
      ).toBeInTheDocument();
      expect(within(dialog).getByText('产品体验实验室')).toBeInTheDocument();
    });
    expect(
      window.sessionStorage.getItem(PENDING_INVITE_STORAGE_KEY)
    ).toBeNull();
  });

  it('shows clear inline error banners for expired invites and failed join attempts', async () => {
    const onPreviewInvite = vi.fn().mockResolvedValueOnce({
      kind: 'workspace',
      code: 'INV-EXP123',
      valid: false,
      expired: true,
      name: '已过期空间',
    });

    const { rerender } = render(
      <InviteIntentModal
        intent={{ kind: 'workspace-invite', code: 'INV-EXP123' }}
        onClose={vi.fn()}
        onPreviewInvite={onPreviewInvite}
        onPreviewCard={vi.fn()}
        onConfirmJoinWorkspace={vi.fn()}
        onConfirmJoinGroup={vi.fn()}
        onConfirmSendFriendRequest={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        '该组织邀请链接已过期'
      );
    });
    expect(
      screen.queryByRole('button', { name: '加入组织空间' })
    ).toBeNull();

    // Valid invite where confirm throws surfaces inline error without closing
    const onPreviewValid = vi.fn().mockResolvedValueOnce({
      kind: 'group',
      code: 'GRP-ERR999',
      valid: true,
      expired: false,
      name: '研发核心群',
      memberCount: 5,
    });
    const onConfirmJoinGroup = vi
      .fn()
      .mockRejectedValueOnce(new Error('群成员已达上限'));

    rerender(
      <InviteIntentModal
        intent={{ kind: 'group-invite', code: 'GRP-ERR999' }}
        onClose={vi.fn()}
        onPreviewInvite={onPreviewValid}
        onPreviewCard={vi.fn()}
        onConfirmJoinWorkspace={vi.fn()}
        onConfirmJoinGroup={onConfirmJoinGroup}
        onConfirmSendFriendRequest={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: '加入群聊' })
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: '加入群聊' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('群成员已达上限');
    });
  });

  it('clears pendingInviteIntent and sessionStorage on involuntary authenticated -> unauthenticated (401) transition', async () => {
    const transport = new MockChatTransport();
    const wsInvite = await transport.createWorkspaceInvite('ws-design');
    setChatTransport(transport);

    window.history.replaceState(null, '', `/join/${wsInvite.code}`);
    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '加入组织空间' })
      ).toBeInTheDocument();
    });

    // Simulate involuntary 401 session expiry while invite modal is open
    act(() => {
      useSettingsStore.getState().setAuthStatus('unauthenticated');
    });

    await waitFor(() => {
      expect(screen.queryByTestId('pending-invite-auth-banner')).toBeNull();
      expect(
        screen.queryByRole('heading', { name: '加入组织空间' })
      ).toBeNull();
    });
    expect(
      window.sessionStorage.getItem(PENDING_INVITE_STORAGE_KEY)
    ).toBeNull();
  });

  it('allows dismissing the unauthenticated pending-invite banner and clears sessionStorage', async () => {
    const transport = new MockChatTransport();
    const wsInvite = await transport.createWorkspaceInvite('ws-design');
    await transport.logout();
    setChatTransport(transport);

    useSettingsStore.getState().setAuthStatus('unauthenticated');
    window.history.replaceState(null, '', `/join/${wsInvite.code}`);

    render(<App />);

    const banner = await screen.findByTestId('pending-invite-auth-banner');
    expect(banner).toHaveTextContent(wsInvite.code);

    fireEvent.click(
      within(banner).getByRole('button', { name: '取消待处理邀请' })
    );

    await waitFor(() => {
      expect(screen.queryByTestId('pending-invite-auth-banner')).toBeNull();
    });
    expect(
      window.sessionStorage.getItem(PENDING_INVITE_STORAGE_KEY)
    ).toBeNull();
  });

  it('shows 已成为好友 copy when friend request is autoAccepted and blocks unsafe avatar schemes', async () => {
    const onPreviewCard = vi.fn().mockResolvedValueOnce({
      cardCode: 'ag-sh-glm',
      valid: true,
      kind: 'agent' as const,
      name: '苏杭的 GLM',
      badge: 'GLM',
      platform: 'glm',
      avatar: 'javascript:alert(1)',
    });
    const onConfirmSendFriendRequest = vi
      .fn()
      .mockResolvedValueOnce({ autoAccepted: true });

    render(
      <InviteIntentModal
        intent={{ kind: 'card', cardCode: 'ag-sh-glm' }}
        onClose={vi.fn()}
        onPreviewInvite={vi.fn()}
        onPreviewCard={onPreviewCard}
        onConfirmJoinWorkspace={vi.fn()}
        onConfirmJoinGroup={vi.fn()}
        onConfirmSendFriendRequest={onConfirmSendFriendRequest}
      />
    );

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '苏杭的 GLM' })
      ).toBeInTheDocument();
    });
    // Unsafe javascript: avatar URL must not render an <img> tag
    expect(document.querySelector('img[src^="javascript:"]')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '发送好友申请' }));

    await waitFor(() => {
      expect(
        screen.getByText('已成为好友，现在可以开始聊天。')
      ).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '完成' })).toBeInTheDocument();
    });
  });

  it('handles alreadyMember: true group join cleanly with appropriate toast and group selection', async () => {
    const transport = new MockChatTransport();
    const grpInvite = await transport.createGroupInvite('grp-arch');
    setChatTransport(transport);

    window.history.replaceState(null, '', `/join/${grpInvite.code}`);
    render(<App />);

    await waitFor(() => {
      expect(
        within(screen.getByRole('dialog')).getByRole('heading', {
          name: '加入群聊',
        })
      ).toBeInTheDocument();
    });

    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: '加入群聊',
      })
    );

    await waitFor(() => {
      expect(useGroupStore.getState().activeGroupId).toBe('grp-arch');
      expect(screen.queryByRole('heading', { name: '加入群聊' })).toBeNull();
      expect(screen.getByText(/已在群聊「.*」中/)).toBeInTheDocument();
    });
  });

  it('preserves startup URL invite under React StrictMode even when sessionStorage throws', async () => {
    const transport = new MockChatTransport();
    const wsInvite = await transport.createWorkspaceInvite('ws-design');
    setChatTransport(transport);

    const getItemSpy = vi
      .spyOn(Storage.prototype, 'getItem')
      .mockImplementation(() => {
        throw new Error('SecurityError: storage blocked');
      });
    const setItemSpy = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new Error('SecurityError: storage blocked');
      });
    const removeItemSpy = vi
      .spyOn(Storage.prototype, 'removeItem')
      .mockImplementation(() => {
        throw new Error('SecurityError: storage blocked');
      });

    try {
      window.history.replaceState(null, '', `/join/${wsInvite.code}`);
      render(
        <StrictMode>
          <App />
        </StrictMode>
      );

      expect(window.location.pathname).toBe('/');
      await waitFor(() => {
        const dialog = screen.getByRole('dialog');
        expect(
          within(dialog).getByRole('heading', { name: '加入组织空间' })
        ).toBeInTheDocument();
        expect(within(dialog).getByText(wsInvite.code)).toBeInTheDocument();
      });
    } finally {
      getItemSpy.mockRestore();
      setItemSpy.mockRestore();
      removeItemSpy.mockRestore();
    }
  });
});
