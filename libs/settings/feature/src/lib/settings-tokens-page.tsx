import { useEffect, useState, type FormEvent } from 'react';
import { useSettingsStore } from '@chatbot/settings-data-access';
import { Check, Copy, KeyRound, Loader2 } from 'lucide-react';

type ExpiryChoice = '' | '30' | '90';

function formatShortDate(iso?: string): string {
  if (!iso) {
    return '';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleDateString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
}

function resolveErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return fallback;
}

export function SettingsTokensPage() {
  const tokens = useSettingsStore((s) => s.personalAccessTokens);
  const loadPersonalAccessTokens = useSettingsStore(
    (s) => s.loadPersonalAccessTokens
  );
  const createPersonalAccessToken = useSettingsStore(
    (s) => s.createPersonalAccessToken
  );
  const revokePersonalAccessToken = useSettingsStore(
    (s) => s.revokePersonalAccessToken
  );

  const [name, setName] = useState('');
  const [expiry, setExpiry] = useState<ExpiryChoice>('');
  const [isLoadingList, setIsLoadingList] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [createdPlainToken, setCreatedPlainToken] = useState<string | null>(
    null
  );
  const [copied, setCopied] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setIsLoadingList(true);
    setErrorMessage(null);
    void loadPersonalAccessTokens()
      .catch((error) => {
        if (active) {
          setErrorMessage(
            resolveErrorMessage(error, '加载访问令牌列表失败，请稍后重试')
          );
        }
      })
      .finally(() => {
        if (active) {
          setIsLoadingList(false);
        }
      });
    return () => {
      active = false;
    };
  }, [loadPersonalAccessTokens]);

  const handleCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setErrorMessage('请先填写令牌名称');
      return;
    }

    setIsCreating(true);
    setErrorMessage(null);
    setCopied(false);
    try {
      const expiresInDays = expiry ? Number(expiry) : undefined;
      const created = await createPersonalAccessToken(trimmed, expiresInDays);
      setCreatedPlainToken(created.plainToken);
      setName('');
      setExpiry('');
    } catch (error) {
      setErrorMessage(resolveErrorMessage(error, '生成令牌失败，请稍后重试'));
    } finally {
      setIsCreating(false);
    }
  };

  const handleCopy = async () => {
    if (!createdPlainToken) {
      return;
    }
    try {
      await navigator.clipboard?.writeText(createdPlainToken);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const handleRevoke = async (tokenId: string) => {
    setRevokingId(tokenId);
    setErrorMessage(null);
    try {
      await revokePersonalAccessToken(tokenId);
    } catch (error) {
      setErrorMessage(resolveErrorMessage(error, '吊销令牌失败，请稍后重试'));
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <div className="space-y-4">
      <p className="px-1 text-ui-xs leading-relaxed text-ink-muted">
        个人访问令牌（PAT）用于本地 Daemon 与 CLI 长期鉴权，请妥善保管并定期吊销不再使用的令牌。
      </p>

      {errorMessage ? (
        <div
          role="alert"
          className="rounded-item bg-danger-bg px-3.5 py-2.5 text-ui-sm font-medium text-danger"
        >
          {errorMessage}
        </div>
      ) : null}

      {createdPlainToken ? (
        <div
          role="status"
          aria-label="新生成的访问令牌"
          className="space-y-2.5 rounded-card border border-line-strong bg-status-warn-bg p-3.5 text-status-warn-ink"
        >
          <p className="text-ui-xs font-semibold">
            令牌仅展示这一次，请立即保存用于本地 Daemon 登录
          </p>
          <div className="flex items-center gap-2 rounded-item bg-surface px-3 py-2 text-ink">
            <code className="min-w-0 flex-1 break-all font-mono text-ui-xs">
              {createdPlainToken}
            </code>
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="ui-btn-secondary inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-chip px-2.5 py-1 text-ui-xs font-medium"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5 text-status-online" aria-hidden="true" />
                  <span>已复制</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>复制</span>
                </>
              )}
            </button>
          </div>
        </div>
      ) : null}

      <form
        onSubmit={(event) => void handleCreate(event)}
        className="ui-card-muted space-y-3 p-3.5"
      >
        <div className="space-y-1.5">
          <label
            htmlFor="pat-name-input"
            className="block text-ui-xs font-medium text-ink-secondary"
          >
            令牌名称
          </label>
          <input
            id="pat-name-input"
            type="text"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="例如：MacBook Pro Daemon"
            disabled={isCreating}
            className="ui-input w-full bg-surface px-3 py-2 text-ui placeholder:text-ink-subtle"
          />
        </div>

        <div className="flex items-end gap-2.5">
          <div className="min-w-0 flex-1 space-y-1.5">
            <label
              htmlFor="pat-expiry-select"
              className="block text-ui-xs font-medium text-ink-secondary"
            >
              有效期
            </label>
            <select
              id="pat-expiry-select"
              value={expiry}
              onChange={(event) =>
                setExpiry(event.target.value as ExpiryChoice)
              }
              disabled={isCreating}
              className="ui-input w-full bg-surface px-3 py-2 text-ui"
            >
              <option value="">永不过期</option>
              <option value="30">30 天</option>
              <option value="90">90 天</option>
            </select>
          </div>

          <button
            type="submit"
            disabled={isCreating}
            className="ui-btn-primary inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-control px-4 py-2 text-ui font-semibold disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isCreating ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>生成令牌</span>
          </button>
        </div>
      </form>

      <div className="space-y-2">
        <div className="flex items-center justify-between px-1">
          <h3 className="text-ui font-medium text-ink-muted">已有令牌</h3>
          <span className="text-ui-xs text-ink-subtle">
            {tokens.length} 个
          </span>
        </div>

        {isLoadingList && tokens.length === 0 ? (
          <div className="ui-card-muted flex items-center justify-center gap-2 py-6 text-ui-sm text-ink-muted">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            <span>正在加载令牌...</span>
          </div>
        ) : tokens.length === 0 ? (
          <div className="ui-card-muted px-4 py-6 text-center text-ui-sm text-ink-muted">
            暂无访问令牌，生成一个用于本地 Daemon 连接
          </div>
        ) : (
          <div className="space-y-2">
            {tokens.map((token) => {
              const isRevoked = Boolean(token.revokedAt);
              return (
                <div
                  key={token.id}
                  className="ui-card-muted flex items-start justify-between gap-3 px-3.5 py-3"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-ui-base font-medium text-ink">
                        {token.name}
                      </span>
                      <span
                        className={`inline-flex items-center rounded-full px-2 py-0.5 text-2xs font-medium ${
                          isRevoked
                            ? 'bg-surface-hover text-ink-muted'
                            : 'bg-status-online-bg text-status-online-ink'
                        }`}
                      >
                        {isRevoked ? '已吊销' : '生效中'}
                      </span>
                    </div>

                    <div className="font-mono text-ui-xs text-ink-secondary">
                      {token.tokenPrefix}...
                    </div>

                    <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-2xs text-ink-muted">
                      <span>创建于 {formatShortDate(token.createdAt)}</span>
                      {token.lastUsedAt ? (
                        <span>最近使用 {formatShortDate(token.lastUsedAt)}</span>
                      ) : (
                        <span>尚未使用</span>
                      )}
                      {token.expiresAt ? (
                        <span>到期 {formatShortDate(token.expiresAt)}</span>
                      ) : null}
                    </div>
                  </div>

                  {!isRevoked ? (
                    <button
                      type="button"
                      disabled={revokingId === token.id}
                      onClick={() => void handleRevoke(token.id)}
                      className="ui-btn-danger shrink-0 cursor-pointer rounded-chip px-2.5 py-1 text-ui-xs font-medium disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {revokingId === token.id ? '吊销中...' : '吊销'}
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
