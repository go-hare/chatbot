import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { resetSettingsStore, useSettingsStore } from '@chatbot/settings-data-access';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthView } from './auth-view';

describe('AuthView', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetSettingsStore();
  });

  it('logs in with email/password and invokes onAuthenticated', async () => {
    const onAuthenticated = vi.fn();
    render(<AuthView onAuthenticated={onAuthenticated} />);

    expect(screen.getByRole('heading', { name: 'ChatBot' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: '登录' })).toHaveAttribute(
      'aria-selected',
      'true'
    );

    fireEvent.change(screen.getByLabelText('邮箱或用户名'), {
      target: { value: 'lin@chatbot.local' },
    });
    fireEvent.change(screen.getByLabelText('密码'), {
      target: { value: 'password123' },
    });
    fireEvent.click(screen.getByRole('button', { name: '登录' }));

    await waitFor(() => {
      expect(onAuthenticated).toHaveBeenCalledTimes(1);
    });
    expect(onAuthenticated.mock.calls[0]?.[0]?.account.email).toBe(
      'lin@chatbot.local'
    );
  });

  it('shows inline error alert when credentials are rejected', async () => {
    const onAuthenticated = vi.fn();
    render(<AuthView onAuthenticated={onAuthenticated} />);

    fireEvent.change(screen.getByLabelText('邮箱或用户名'), {
      target: { value: 'lin@chatbot.local' },
    });
    fireEvent.change(screen.getByLabelText('密码'), {
      target: { value: 'wrong-pass' },
    });
    fireEvent.click(screen.getByRole('button', { name: '登录' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('账号或密码不正确');
    expect(onAuthenticated).not.toHaveBeenCalled();
  });

  it('does not render demo account quick login controls or demo credential placeholders', () => {
    render(<AuthView onAuthenticated={vi.fn()} />);

    expect(screen.queryByText(/演示账号快捷登录/)).toBeNull();
    expect(screen.queryByText(/一键填入并登录/)).toBeNull();
    expect(screen.queryByRole('button', { name: /lin@chatbot\.local/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /zhou@chatbot\.local/i })).toBeNull();
    expect(screen.getByLabelText('邮箱或用户名')).toHaveAttribute(
      'placeholder',
      '输入邮箱或用户名'
    );

    fireEvent.click(screen.getByRole('tab', { name: '注册' }));
    expect(screen.getByLabelText('昵称（可选）')).toHaveAttribute(
      'placeholder',
      '输入你的昵称'
    );
    expect(screen.getByLabelText('邮箱')).toHaveAttribute(
      'placeholder',
      'name@example.com'
    );
  });

  it('switches to register tab, validates inputs, and registers a new account', async () => {
    const onAuthenticated = vi.fn();
    const registerSpy = vi.spyOn(
      useSettingsStore.getState(),
      'registerAccount'
    );
    render(<AuthView onAuthenticated={onAuthenticated} />);

    fireEvent.click(screen.getByRole('tab', { name: '注册' }));
    expect(screen.getByRole('tab', { name: '注册' })).toHaveAttribute(
      'aria-selected',
      'true'
    );

    // Client-side validation for short password
    fireEvent.change(screen.getByLabelText('昵称（可选）'), {
      target: { value: '新同学' },
    });
    fireEvent.change(screen.getByLabelText('用户名'), {
      target: { value: 'new_user' },
    });
    fireEvent.change(screen.getByLabelText('邮箱'), {
      target: { value: 'new@chatbot.local' },
    });
    fireEvent.change(screen.getByLabelText('密码'), {
      target: { value: '123' },
    });
    fireEvent.click(screen.getByRole('button', { name: '注册并进入' }));
    expect(screen.getByRole('alert').textContent).toContain('密码至少需要 6 位');
    expect(registerSpy).not.toHaveBeenCalled();

    // Valid password submits successfully
    fireEvent.change(screen.getByLabelText('密码'), {
      target: { value: 'secret123' },
    });
    fireEvent.click(screen.getByRole('button', { name: '注册并进入' }));

    await waitFor(() => {
      expect(onAuthenticated).toHaveBeenCalledTimes(1);
    });
    expect(onAuthenticated.mock.calls[0]?.[0]?.account.username).toBe(
      'new_user'
    );
  });
});
