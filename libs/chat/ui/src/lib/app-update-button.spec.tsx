import { fireEvent, render, screen } from '@testing-library/react';
import type { AppUpdateState } from '@chatbot/shared-util-desktop';
import type { ChatGroup } from '@chatbot/shared-util-domain';
import { describe, expect, it, vi } from 'vitest';
import { AppUpdateButton } from './app-update-button';
import { ChatHeader } from './chat-header';

function makeUpdateState(
  overrides: Partial<AppUpdateState> = {}
): AppUpdateState {
  return {
    currentVersion: '0.1.0',
    status: 'idle',
    available: null,
    progressPercent: 0,
    transferredBytes: 0,
    totalBytes: 0,
    downloadedFilePath: null,
    checkedAt: null,
    error: null,
    supportsAutoInstall: false,
    ...overrides,
  };
}

describe('AppUpdateButton', () => {
  it('renders nothing for null, idle, checking, up-to-date, dismissed non-mandatory available, and startup check error without available info', () => {
    const cases: Array<{
      readonly state: AppUpdateState | null;
      readonly isDismissed?: boolean;
    }> = [
      { state: null },
      { state: makeUpdateState({ status: 'idle' }) },
      { state: makeUpdateState({ status: 'checking' }) },
      { state: makeUpdateState({ status: 'up-to-date' }) },
      {
        state: makeUpdateState({
          status: 'available',
          available: { version: '0.2.0', downloadUrl: 'https://example.com/app.dmg' },
        }),
        isDismissed: true,
      },
      {
        state: makeUpdateState({
          status: 'error',
          available: null,
          error: '检查更新失败：offline',
        }),
      },
    ];

    for (const testCase of cases) {
      const { container, unmount } = render(
        <AppUpdateButton
          state={testCase.state}
          isDismissed={testCase.isDismissed}
          onDownload={vi.fn()}
          onInstall={vi.fn()}
        />
      );
      expect(container.firstChild).toBeNull();
      unmount();
    }
  });

  it('shows available pill, opens release-notes popover, triggers download/dismiss, and closes on Escape or outside click', () => {
    const onDownload = vi.fn();
    const onInstall = vi.fn();
    const onDismiss = vi.fn();

    render(
      <div>
        <AppUpdateButton
          state={makeUpdateState({
            status: 'available',
            available: {
              version: '0.2.0',
              publishedAt: '2026-12-11T08:00:00Z',
              notes: '- 新增应用内更新\n- 修复若干问题',
              downloadUrl: 'https://example.com/ChatBot-0.2.0.dmg',
            },
          })}
          onDownload={onDownload}
          onInstall={onInstall}
          onDismiss={onDismiss}
        />
        <button type="button">outside</button>
      </div>
    );

    const pill = screen.getByRole('button', { name: '更新 v0.2.0' });
    expect(pill.className).toContain('desktop-no-drag');

    fireEvent.click(pill);
    const dialog = screen.getByRole('dialog', { name: '版本更新' });
    expect(dialog.getAttribute('data-native-overlay')).toBe('true');
    expect(dialog.textContent).toContain('发现新版本 v0.2.0');
    expect(dialog.textContent).toContain('当前 v0.1.0');
    expect(dialog.textContent).toContain('2026-12-11');
    expect(dialog.textContent).toContain('新增应用内更新');

    fireEvent.click(screen.getByRole('button', { name: '立即下载更新' }));
    expect(onDownload).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: '版本更新' })).toBeNull();

    fireEvent.click(pill);
    expect(screen.getByRole('dialog', { name: '版本更新' })).toBeTruthy();
    fireEvent.pointerDown(screen.getByRole('button', { name: 'outside' }));
    expect(screen.queryByRole('dialog', { name: '版本更新' })).toBeNull();

    fireEvent.click(pill);
    fireEvent.click(screen.getByRole('button', { name: '稍后提醒' }));
    expect(onDismiss).toHaveBeenCalledWith('0.2.0');
    expect(screen.queryByRole('dialog', { name: '版本更新' })).toBeNull();
  });

  it('keeps mandatory update visible even when dismissed, hides remind-later, and routes releasePageUrl / fallback CTAs to onInstall', () => {
    const onInstall = vi.fn();

    const { rerender } = render(
      <AppUpdateButton
        state={makeUpdateState({
          status: 'available',
          available: {
            version: '0.3.0',
            mandatory: true,
            releasePageUrl: 'https://example.com/releases/v0.3.0',
          },
        })}
        isDismissed={true}
        onDownload={vi.fn()}
        onInstall={onInstall}
        onDismiss={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '更新 v0.3.0' }));
    expect(screen.getByText('必选更新')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '稍后提醒' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '前往下载页' }));
    expect(onInstall).toHaveBeenCalledTimes(1);

    rerender(
      <AppUpdateButton
        state={makeUpdateState({
          status: 'available',
          available: {
            version: '0.3.1',
          },
        })}
        onDownload={vi.fn()}
        onInstall={onInstall}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '更新 v0.3.1' }));
    fireEvent.click(screen.getByRole('button', { name: '立即更新' }));
    expect(onInstall).toHaveBeenCalledTimes(2);
  });

  it('shows inline download progress in pill and byte transfer details in popover while downloading', () => {
    render(
      <AppUpdateButton
        state={makeUpdateState({
          status: 'downloading',
          available: { version: '0.2.0', downloadUrl: 'https://example.com/a.dmg' },
          progressPercent: 42,
          transferredBytes: 20 * 1024 * 1024,
          totalBytes: 48 * 1024 * 1024,
        })}
        onDownload={vi.fn()}
        onInstall={vi.fn()}
      />
    );

    const pill = screen.getByRole('button', { name: '下载中 42%' });
    const pillProgress = pill.querySelector('[data-slot="app-update-pill-progress"]');
    expect(pillProgress?.getAttribute('style')).toContain('42%');

    fireEvent.click(pill);
    const progressBar = screen.getByRole('progressbar', { name: '更新下载进度' });
    expect(progressBar.getAttribute('aria-valuenow')).toBe('42');
    expect(screen.getByText('20.0 MB / 48.0 MB')).toBeTruthy();
  });

  it('installs directly when ready and idle, or warns first when an agent task is active', () => {
    const onInstall = vi.fn();

    const { rerender } = render(
      <AppUpdateButton
        state={makeUpdateState({
          status: 'ready',
          supportsAutoInstall: true,
          available: { version: '0.2.0' },
        })}
        hasActiveAgentTask={false}
        onDownload={vi.fn()}
        onInstall={onInstall}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '重启更新' }));
    expect(onInstall).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: '版本更新' })).toBeNull();

    rerender(
      <AppUpdateButton
        state={makeUpdateState({
          status: 'ready',
          supportsAutoInstall: false,
          available: { version: '0.2.0' },
        })}
        hasActiveAgentTask={true}
        onDownload={vi.fn()}
        onInstall={onInstall}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '安装新版' }));
    expect(onInstall).toHaveBeenCalledTimes(1);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain(
      '当前有 Agent 正在执行任务，建议等待完成或确认后安装'
    );

    fireEvent.click(screen.getByRole('button', { name: '仍要安装' }));
    expect(onInstall).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('dialog', { name: '版本更新' })).toBeNull();
  });

  it('shows download-failed pill when status is error with available release and lets user retry download', () => {
    const onDownload = vi.fn();

    render(
      <AppUpdateButton
        state={makeUpdateState({
          status: 'error',
          available: {
            version: '0.2.0',
            downloadUrl: 'https://example.com/ChatBot-0.2.0.dmg',
          },
          error: '校验失败：SHA-256 不匹配',
        })}
        onDownload={onDownload}
        onInstall={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '更新失败' }));
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('校验失败：SHA-256 不匹配');

    fireEvent.click(screen.getByRole('button', { name: '重试下载' }));
    expect(onDownload).toHaveBeenCalledTimes(1);
  });

  it('renders inside ChatHeader immediately to the left of + 添加成员', () => {
    const group: ChatGroup = {
      id: 'group-1',
      name: '核心研发群',
      topic: '核心研发讨论',
      members: [],
      unreadCount: 0,
      lastSeq: 0,
      readSeq: 0,
      createdAt: '2026-12-11T00:00:00Z',
      updatedAt: '2026-12-11T00:00:00Z',
    };

    render(
      <ChatHeader
        activeGroup={group}
        title="核心研发群"
        directPartner={null}
        humansCount={2}
        agentsCount={1}
        activePaneTab="messages"
        addMembersOpen={false}
        membersDrawerOpen={false}
        onSelectDirectPartner={vi.fn()}
        onToggleMembersDrawer={vi.fn()}
        onToggleAddMembers={vi.fn()}
        onSelectPaneTab={vi.fn()}
        updateSlot={
          <AppUpdateButton
            state={makeUpdateState({
              status: 'available',
              available: { version: '0.2.0' },
            })}
            onDownload={vi.fn()}
            onInstall={vi.fn()}
          />
        }
      />
    );

    const updateButton = screen.getByRole('button', { name: '更新 v0.2.0' });
    const addMembersButton = screen.getByRole('button', { name: '添加成员' });
    expect(
      updateButton.compareDocumentPosition(addMembersButton) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('triggers onCheckForUpdates when opening popover and exposes 重新检查 in available, ready, and error states', () => {
    const onCheckForUpdates = vi.fn();

    const { rerender } = render(
      <AppUpdateButton
        state={makeUpdateState({
          status: 'available',
          available: {
            version: '0.2.0',
            downloadUrl: 'https://example.com/ChatBot-0.2.0.dmg',
          },
        })}
        onCheckForUpdates={onCheckForUpdates}
        onDownload={vi.fn()}
        onInstall={vi.fn()}
      />
    );

    const pill = screen.getByRole('button', { name: '更新 v0.2.0' });
    fireEvent.click(pill);
    expect(onCheckForUpdates).toHaveBeenCalledTimes(1);

    // Popover stays open while re-check transitions transiently to checking with available preserved
    rerender(
      <AppUpdateButton
        state={makeUpdateState({
          status: 'checking',
          available: {
            version: '0.2.0',
            downloadUrl: 'https://example.com/ChatBot-0.2.0.dmg',
          },
        })}
        onCheckForUpdates={onCheckForUpdates}
        onDownload={vi.fn()}
        onInstall={vi.fn()}
      />
    );
    expect(screen.getByRole('dialog', { name: '版本更新' })).toBeTruthy();
    expect(
      (
        screen.getByRole('button', {
          name: '正在检查更新...',
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);

    // Back to available -> 重新检查 button is clickable
    rerender(
      <AppUpdateButton
        state={makeUpdateState({
          status: 'available',
          available: {
            version: '0.2.1',
            downloadUrl: 'https://example.com/ChatBot-0.2.1.dmg',
          },
        })}
        onCheckForUpdates={onCheckForUpdates}
        onDownload={vi.fn()}
        onInstall={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '重新检查' }));
    expect(onCheckForUpdates).toHaveBeenCalledTimes(2);

    // Closing popover via pill does NOT trigger another check
    fireEvent.click(screen.getByRole('button', { name: '更新 v0.2.1' }));
    expect(screen.queryByRole('dialog', { name: '版本更新' })).toBeNull();
    expect(onCheckForUpdates).toHaveBeenCalledTimes(2);

    // Ready state with active agent task opens popover -> auto checks + exposes 重新检查
    rerender(
      <AppUpdateButton
        state={makeUpdateState({
          status: 'ready',
          supportsAutoInstall: false,
          available: { version: '0.2.1' },
        })}
        hasActiveAgentTask={true}
        onCheckForUpdates={onCheckForUpdates}
        onDownload={vi.fn()}
        onInstall={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '安装新版' }));
    expect(onCheckForUpdates).toHaveBeenCalledTimes(3);
    fireEvent.click(screen.getByRole('button', { name: '重新检查' }));
    expect(onCheckForUpdates).toHaveBeenCalledTimes(4);

    // Close popover, switch to error state -> opening popover auto checks + exposes 重新检查
    fireEvent.click(screen.getByRole('button', { name: '稍后' }));
    rerender(
      <AppUpdateButton
        state={makeUpdateState({
          status: 'error',
          available: { version: '0.2.1' },
          error: '下载失败',
        })}
        onCheckForUpdates={onCheckForUpdates}
        onDownload={vi.fn()}
        onInstall={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '更新失败' }));
    expect(onCheckForUpdates).toHaveBeenCalledTimes(5);
    fireEvent.click(screen.getByRole('button', { name: '重新检查' }));
    expect(onCheckForUpdates).toHaveBeenCalledTimes(6);
  });
});
