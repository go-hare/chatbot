import { useState, type FormEvent } from 'react';
import { useSettingsStore } from '@chatbot/settings-data-access';
import { Loader2 } from 'lucide-react';

function resolveErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return fallback;
}

export function SettingsPasswordPage() {
  const changePassword = useSettingsStore((s) => s.changePassword);

  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);

    if (!oldPassword) {
      setErrorMessage('请输入当前密码');
      return;
    }
    if (newPassword.length < 6) {
      setErrorMessage('新密码至少需要 6 位');
      return;
    }
    if (newPassword !== confirmPassword) {
      setErrorMessage('两次输入的新密码不一致');
      return;
    }

    setIsSubmitting(true);
    try {
      await changePassword(oldPassword, newPassword);
      setOldPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setSuccessMessage('密码已更新');
    } catch (error) {
      setErrorMessage(resolveErrorMessage(error, '修改密码失败，请检查当前密码'));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <form
      onSubmit={(event) => void handleSubmit(event)}
      className="space-y-4"
    >
      {errorMessage ? (
        <div
          role="alert"
          className="rounded-item bg-danger-bg px-3.5 py-2.5 text-ui-sm font-medium text-danger"
        >
          {errorMessage}
        </div>
      ) : null}

      {successMessage ? (
        <div
          role="status"
          className="rounded-item bg-status-online-bg px-3.5 py-2.5 text-ui-sm font-medium text-status-online-ink"
        >
          {successMessage}
        </div>
      ) : null}

      <div className="space-y-1.5">
        <label
          htmlFor="settings-old-password"
          className="block text-ui-sm font-medium text-ink-secondary"
        >
          当前密码
        </label>
        <input
          id="settings-old-password"
          type="password"
          autoComplete="current-password"
          value={oldPassword}
          onChange={(event) => setOldPassword(event.target.value)}
          placeholder="请输入当前密码"
          disabled={isSubmitting}
          className="ui-input w-full px-3.5 py-2.5 text-ui-base placeholder:text-ink-subtle"
        />
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor="settings-new-password"
          className="block text-ui-sm font-medium text-ink-secondary"
        >
          新密码
        </label>
        <input
          id="settings-new-password"
          type="password"
          autoComplete="new-password"
          value={newPassword}
          onChange={(event) => setNewPassword(event.target.value)}
          placeholder="至少 6 位"
          disabled={isSubmitting}
          className="ui-input w-full px-3.5 py-2.5 text-ui-base placeholder:text-ink-subtle"
        />
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor="settings-confirm-password"
          className="block text-ui-sm font-medium text-ink-secondary"
        >
          确认新密码
        </label>
        <input
          id="settings-confirm-password"
          type="password"
          autoComplete="new-password"
          value={confirmPassword}
          onChange={(event) => setConfirmPassword(event.target.value)}
          placeholder="再次输入新密码"
          disabled={isSubmitting}
          className="ui-input w-full px-3.5 py-2.5 text-ui-base placeholder:text-ink-subtle"
        />
      </div>

      <button
        type="submit"
        disabled={isSubmitting}
        className="ui-btn-primary flex w-full cursor-pointer items-center justify-center gap-2 rounded-control py-2.5 text-ui-base font-semibold disabled:cursor-not-allowed disabled:opacity-60"
      >
        {isSubmitting ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            <span>提交中...</span>
          </>
        ) : (
          <span>保存新密码</span>
        )}
      </button>
    </form>
  );
}
