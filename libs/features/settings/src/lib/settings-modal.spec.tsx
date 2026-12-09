import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_USER_SETTINGS } from '@chatbot/shared-domain';
import { SettingsModal } from './settings-modal';

describe('SettingsModal', () => {
  it('renders settings tabs and updates preference toggles', () => {
    const onUpdateSettings = vi.fn();
    render(
      <SettingsModal
        isOpen={true}
        onOpenChange={vi.fn()}
        settings={DEFAULT_USER_SETTINGS}
        onUpdateSettings={onUpdateSettings}
      />
    );

    expect(screen.getByText('偏好设置')).toBeTruthy();
    expect(screen.getByText('后台群聊消息通知')).toBeTruthy();

    const appearanceTab = screen.getByRole('tab', { name: '外观与密度' });
    fireEvent.click(appearanceTab);

    const compactOption = screen.getByText('紧凑信息流');
    fireEvent.click(compactOption);
    expect(onUpdateSettings).toHaveBeenCalledWith({ density: 'compact' });

    expect(screen.getByText('CrossPet 立绘')).toBeTruthy();
    expect(screen.getByText(/CC BY-NC-SA 4\.0/)).toBeTruthy();

    const minimalAvatarOption = screen.getByText('极简图标');
    fireEvent.click(minimalAvatarOption);
    expect(onUpdateSettings).toHaveBeenCalledWith({ avatarTheme: 'minimal' });
  });
});
