import { useState, type FormEvent } from 'react';
import { useSettingsStore } from '@chatbot/settings-data-access';
import type { AuthSessionPayload } from '@chatbot/shared-util-domain';
import { ChatbotLogo } from '@chatbot/shared-ui';
import { Eye, EyeOff, Loader2 } from 'lucide-react';

type AuthMode = 'login' | 'register';

export interface AuthViewProps {
  readonly onAuthenticated: (
    payload: AuthSessionPayload
  ) => Promise<void> | void;
}

const USERNAME_PATTERN = /^[a-zA-Z0-9._-]{3,32}$/;

function resolveErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return fallback;
}

export function AuthView({ onAuthenticated }: AuthViewProps) {
  const [mode, setMode] = useState<AuthMode>('login');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [registerPassword, setRegisterPassword] = useState('');
  const [showRegisterPassword, setShowRegisterPassword] = useState(false);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const switchMode = (nextMode: AuthMode) => {
    setMode(nextMode);
    setErrorMessage(null);
  };

  const handleLoginSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedIdentifier = identifier.trim();
    if (!trimmedIdentifier || !password) {
      setErrorMessage('请输入邮箱或用户名以及密码');
      return;
    }

    setIsSubmitting(true);
    setErrorMessage(null);
    try {
      const payload = await useSettingsStore
        .getState()
        .loginWithPassword(trimmedIdentifier, password);
      await onAuthenticated(payload);
    } catch (error) {
      setErrorMessage(resolveErrorMessage(error, '登录失败，请检查账号或密码'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRegisterSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedUsername = username.trim();
    const trimmedEmail = email.trim();
    const trimmedDisplayName = displayName.trim();

    if (!USERNAME_PATTERN.test(trimmedUsername)) {
      setErrorMessage('用户名需为 3-32 位字母、数字或 . _ -');
      return;
    }
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setErrorMessage('请输入有效的邮箱地址');
      return;
    }
    if (registerPassword.length < 6) {
      setErrorMessage('密码至少需要 6 位');
      return;
    }

    setIsSubmitting(true);
    setErrorMessage(null);
    try {
      const payload = await useSettingsStore.getState().registerAccount({
        username: trimmedUsername,
        email: trimmedEmail,
        password: registerPassword,
        ...(trimmedDisplayName ? { displayName: trimmedDisplayName } : {}),
      });
      await onAuthenticated(payload);
    } catch (error) {
      setErrorMessage(resolveErrorMessage(error, '注册失败，请稍后重试'));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="ui-list-gradient flex min-h-screen w-screen items-center justify-center overflow-y-auto px-4 py-8 text-ink select-text">
      <div className="w-full max-w-[420px] rounded-modal border border-line bg-surface p-7 shadow-modal">
        <div className="mb-6 flex flex-col items-center text-center">
          <ChatbotLogo size={48} className="mb-3 drop-shadow-sm" />
          <h1 className="text-[22px] font-bold tracking-[-0.02em] text-ink">
            ChatBot
          </h1>
          <p className="mt-1 text-ui text-ink-muted">
            真人与多 Agent 协同工作台
          </p>
        </div>

        <div
          role="tablist"
          aria-label="登录或注册"
          className="mb-5 grid grid-cols-2 gap-1 rounded-control bg-surface-muted p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'login'}
            onClick={() => switchMode('login')}
            className={`cursor-pointer rounded-item py-2 text-ui-base transition-all ${
              mode === 'login'
                ? 'bg-surface font-semibold text-ink shadow-card'
                : 'font-medium text-ink-muted hover:text-ink'
            }`}
          >
            登录
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'register'}
            onClick={() => switchMode('register')}
            className={`cursor-pointer rounded-item py-2 text-ui-base transition-all ${
              mode === 'register'
                ? 'bg-surface font-semibold text-ink shadow-card'
                : 'font-medium text-ink-muted hover:text-ink'
            }`}
          >
            注册
          </button>
        </div>

        {errorMessage ? (
          <div
            role="alert"
            className="mb-4 rounded-item bg-danger-bg px-3.5 py-2.5 text-ui-sm font-medium text-danger"
          >
            {errorMessage}
          </div>
        ) : null}

        {mode === 'login' ? (
          <form onSubmit={(e) => void handleLoginSubmit(e)} className="space-y-4">
            <div className="space-y-1.5">
              <label
                htmlFor="auth-identifier"
                className="block text-ui-sm font-medium text-ink-secondary"
              >
                邮箱或用户名
              </label>
              <input
                id="auth-identifier"
                type="text"
                autoComplete="username"
                value={identifier}
                onChange={(event) => setIdentifier(event.target.value)}
                placeholder="输入邮箱或用户名"
                disabled={isSubmitting}
                className="ui-input w-full px-3.5 py-2.5 text-ui-base placeholder:text-ink-subtle"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="auth-password"
                className="block text-ui-sm font-medium text-ink-secondary"
              >
                密码
              </label>
              <div className="relative">
                <input
                  id="auth-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="请输入密码"
                  disabled={isSubmitting}
                  className="ui-input w-full py-2.5 pr-10 pl-3.5 text-ui-base placeholder:text-ink-subtle"
                />
                <button
                  type="button"
                  aria-label={showPassword ? '隐藏密码' : '显示密码'}
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer rounded-chip p-1.5 text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink"
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Eye className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={isSubmitting}
              className="ui-btn-primary flex w-full cursor-pointer items-center justify-center gap-2 rounded-control py-2.5 text-ui-base font-semibold disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>登录中...</span>
                </>
              ) : (
                <span>登录</span>
              )}
            </button>
          </form>
        ) : (
          <form onSubmit={(e) => void handleRegisterSubmit(e)} className="space-y-3.5">
            <div className="space-y-1.5">
              <label
                htmlFor="auth-display-name"
                className="block text-ui-sm font-medium text-ink-secondary"
              >
                昵称（可选）
              </label>
              <input
                id="auth-display-name"
                type="text"
                autoComplete="name"
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
                placeholder="输入你的昵称"
                disabled={isSubmitting}
                className="ui-input w-full px-3.5 py-2.5 text-ui-base placeholder:text-ink-subtle"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="auth-username"
                className="block text-ui-sm font-medium text-ink-secondary"
              >
                用户名
              </label>
              <input
                id="auth-username"
                type="text"
                autoComplete="username"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                placeholder="3-32 位字母/数字/._-"
                disabled={isSubmitting}
                className="ui-input w-full px-3.5 py-2.5 text-ui-base placeholder:text-ink-subtle"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="auth-email"
                className="block text-ui-sm font-medium text-ink-secondary"
              >
                邮箱
              </label>
              <input
                id="auth-email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="name@example.com"
                disabled={isSubmitting}
                className="ui-input w-full px-3.5 py-2.5 text-ui-base placeholder:text-ink-subtle"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="auth-register-password"
                className="block text-ui-sm font-medium text-ink-secondary"
              >
                密码
              </label>
              <div className="relative">
                <input
                  id="auth-register-password"
                  type={showRegisterPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  value={registerPassword}
                  onChange={(event) => setRegisterPassword(event.target.value)}
                  placeholder="至少 6 位"
                  disabled={isSubmitting}
                  className="ui-input w-full py-2.5 pr-10 pl-3.5 text-ui-base placeholder:text-ink-subtle"
                />
                <button
                  type="button"
                  aria-label={showRegisterPassword ? '隐藏密码' : '显示密码'}
                  onClick={() => setShowRegisterPassword((prev) => !prev)}
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer rounded-chip p-1.5 text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink"
                >
                  {showRegisterPassword ? (
                    <EyeOff className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Eye className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={isSubmitting}
              className="ui-btn-primary mt-1 flex w-full cursor-pointer items-center justify-center gap-2 rounded-control py-2.5 text-ui-base font-semibold disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>注册中...</span>
                </>
              ) : (
                <span>注册并进入</span>
              )}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
