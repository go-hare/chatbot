import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSettingsStore } from '@chatbot/settings-data-access';
import { getDesktopBridge } from '@chatbot/shared-util-desktop';
import type {
  CreatedPersonalAccessToken,
  DaemonRuntimeStatus,
} from '@chatbot/shared-util-domain';
import { cn } from '@chatbot/shared-ui';
import {
  Check,
  Copy,
  Cpu,
  KeyRound,
  Loader2,
  RefreshCw,
  Server,
  ShieldAlert,
  Terminal,
} from 'lucide-react';

export interface SettingsRuntimesPageProps {
  readonly onManageTokens?: () => void;
}

interface DaemonHostGroup {
  readonly daemonId: string;
  readonly hostLabel: string;
  readonly hasOnlineRuntime: boolean;
  readonly runtimes: readonly DaemonRuntimeStatus[];
}

const PLATFORM_LABELS: Readonly<Record<string, string>> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity',
  opencode: 'OpenCode',
  gemini: 'Gemini',
  cursor: 'Cursor',
  kimi: 'Kimi',
  deepseek: 'DeepSeek',
  openclaw: 'OpenClaw',
};

function formatPlatformLabel(platform: string): string {
  const trimmed = platform.trim();
  if (!trimmed) {
    return 'Unknown';
  }
  const known = PLATFORM_LABELS[trimmed.toLowerCase()];
  if (known) {
    return known;
  }
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

export function formatDaemonHostLabel(daemonId: string): string {
  const trimmed = daemonId.trim();
  if (!trimmed) {
    return '未命名设备';
  }
  const withoutPrefix = trimmed.replace(/^daemon-/i, '');
  const withoutHexSuffix = withoutPrefix.replace(/-[0-9a-f]{8,}$/i, '');
  return withoutHexSuffix || withoutPrefix || trimmed;
}

function resolveServerOrigin(): string {
  if (
    typeof window !== 'undefined' &&
    window.location?.origin &&
    window.location.origin !== 'null'
  ) {
    return window.location.origin;
  }
  return 'http://127.0.0.1:7900';
}

export function buildRuntimeConnectCommands(
  plainToken: string,
  serverOrigin = resolveServerOrigin()
): string {
  return [
    `pachat-daemon login --server ${serverOrigin} --token ${plainToken}`,
    'pachat-daemon start',
  ].join('\n');
}

function groupRuntimesByDaemon(
  runtimes: readonly DaemonRuntimeStatus[]
): readonly DaemonHostGroup[] {
  const grouped = new Map<string, DaemonRuntimeStatus[]>();
  for (const runtime of runtimes) {
    const key = runtime.daemonId || 'unknown-daemon';
    const existing = grouped.get(key);
    if (existing) {
      existing.push(runtime);
    } else {
      grouped.set(key, [runtime]);
    }
  }

  return Array.from(grouped.entries()).map(([daemonId, items]) => ({
    daemonId,
    hostLabel: formatDaemonHostLabel(daemonId),
    hasOnlineRuntime: items.some((item) => item.online),
    runtimes: items,
  }));
}

function resolveErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return fallback;
}

export function SettingsRuntimesPage({
  onManageTokens,
}: SettingsRuntimesPageProps) {
  const daemonRuntimes = useSettingsStore((s) => s.daemonRuntimes);
  const daemonRuntimesLoading = useSettingsStore(
    (s) => s.daemonRuntimesLoading
  );
  const loadDaemonRuntimes = useSettingsStore((s) => s.loadDaemonRuntimes);
  const createPersonalAccessToken = useSettingsStore(
    (s) => s.createPersonalAccessToken
  );

  const [createdToken, setCreatedToken] =
    useState<CreatedPersonalAccessToken | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  const clearCopyState = useCallback(() => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    setCopied(false);
  }, []);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const onlineCount = useMemo(
    () => daemonRuntimes.filter((runtime) => runtime.online).length,
    [daemonRuntimes]
  );

  const hostGroups = useMemo(
    () => groupRuntimesByDaemon(daemonRuntimes),
    [daemonRuntimes]
  );

  const connectCommands = createdToken
    ? buildRuntimeConnectCommands(createdToken.plainToken)
    : '';

  const handleRefresh = () => {
    void loadDaemonRuntimes();
  };

  const handleGenerateCommands = async () => {
    if (isGenerating) {
      return;
    }
    setIsGenerating(true);
    setGenerateError(null);
    clearCopyState();
    try {
      const created = await createPersonalAccessToken('Runtime Daemon');
      setCreatedToken(created);
    } catch (error: unknown) {
      setGenerateError(
        resolveErrorMessage(error, '签发访问令牌失败，请确认已登录后重试。')
      );
    } finally {
      setIsGenerating(false);
    }
  };

  const handleCopyCommands = async () => {
    if (!connectCommands) {
      return;
    }
    const ok = await getDesktopBridge().copyText(connectCommands);
    if (ok) {
      clearCopyState();
      setCopied(true);
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 2000);
    }
  };

  return (
    <div className="space-y-5">
      <section aria-label="已连接的运行环境" className="space-y-2.5">
        <div className="flex items-center justify-between px-1">
          <div className="flex items-center gap-2">
            <h3 className="text-ui font-medium text-ink-muted">
              已连接的运行环境
            </h3>
            <span
              data-testid="runtimes-online-count"
              className={cn(
                'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-2xs font-medium',
                onlineCount > 0
                  ? 'bg-status-online-bg text-status-online-ink'
                  : 'bg-surface-muted text-ink-muted'
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  'h-1.5 w-1.5 rounded-full',
                  onlineCount > 0 ? 'bg-status-online' : 'bg-ink-subtle/60'
                )}
              />
              <span>{onlineCount} 个在线</span>
            </span>
          </div>

          <button
            type="button"
            disabled={daemonRuntimesLoading}
            onClick={handleRefresh}
            className="inline-flex cursor-pointer items-center gap-1 rounded-chip px-2 py-1 text-ui-xs font-medium text-ink-secondary transition-colors hover:bg-surface-muted hover:text-ink disabled:cursor-not-allowed disabled:opacity-60"
          >
            <RefreshCw
              aria-hidden="true"
              className={cn(
                'h-3.5 w-3.5',
                daemonRuntimesLoading && 'animate-spin'
              )}
            />
            <span>刷新</span>
          </button>
        </div>

        {daemonRuntimesLoading && daemonRuntimes.length === 0 ? (
          <div className="ui-card-muted flex items-center justify-center gap-2 px-4 py-7 text-ui-sm text-ink-muted">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            <span>正在检测运行环境...</span>
          </div>
        ) : hostGroups.length === 0 ? (
          <div
            data-testid="runtimes-empty-state"
            className="ui-card-muted flex flex-col items-center px-4 py-7 text-center"
          >
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-surface text-ink-subtle shadow-card">
              <Cpu className="h-4 w-4" aria-hidden="true" />
            </span>
            <p className="mt-3 text-ui-base font-semibold text-ink">
              暂未检测到在线运行环境
            </p>
            <p className="mt-1 max-w-[300px] text-ui-xs leading-relaxed text-ink-muted">
              在开发机或服务器上启动 pachat-daemon 后，本机安装的 CLI
              运行时会自动注册并展示在这里。
            </p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {hostGroups.map((group) => (
              <div
                key={group.daemonId}
                data-testid={`runtime-host-${group.daemonId}`}
                className="ui-card-muted space-y-3 border border-line p-3.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-item bg-surface text-ink-secondary shadow-card">
                      <Server className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <div className="truncate text-ui-base font-semibold text-ink">
                        {group.hostLabel}
                      </div>
                      {group.hostLabel !== group.daemonId ? (
                        <div className="truncate font-mono text-2xs text-ink-subtle">
                          {group.daemonId}
                        </div>
                      ) : null}
                    </div>
                  </div>

                  <span
                    className={cn(
                      'inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-2xs font-medium',
                      group.hasOnlineRuntime
                        ? 'bg-status-online-bg text-status-online-ink'
                        : 'bg-surface-hover text-ink-muted'
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        'h-1.5 w-1.5 rounded-full',
                        group.hasOnlineRuntime
                          ? 'bg-status-online'
                          : 'bg-ink-subtle/60'
                      )}
                    />
                    <span>{group.hasOnlineRuntime ? '在线' : '离线'}</span>
                  </span>
                </div>

                <div className="space-y-1.5">
                  {group.runtimes.map((runtime) => (
                    <div
                      key={runtime.runtimeId}
                      className="flex min-w-0 items-center justify-between gap-3 rounded-item border border-line-subtle bg-surface px-3 py-2"
                    >
                      <span className="flex shrink-0 items-center gap-2">
                        <span
                          aria-hidden="true"
                          className={cn(
                            'h-2 w-2 shrink-0 rounded-full',
                            runtime.online
                              ? 'bg-status-online'
                              : 'bg-ink-subtle/50'
                          )}
                        />
                        <span className="text-ui font-medium text-ink">
                          {formatPlatformLabel(runtime.platform)}
                        </span>
                      </span>
                      <code
                        title={runtime.runtimeId}
                        className="min-w-0 truncate text-right font-mono text-2xs text-ink-subtle"
                      >
                        {runtime.runtimeId}
                      </code>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section aria-label="接入新运行环境" className="space-y-2.5">
        <h3 className="px-1 text-ui font-medium text-ink-muted">
          接入新运行环境
        </h3>

        <div className="ui-card-muted space-y-3 border border-line p-3.5">
          <div className="flex items-start gap-2.5">
            <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-chip bg-brand-violet-soft text-brand-violet">
              <Terminal className="h-3.5 w-3.5" aria-hidden="true" />
            </span>
            <p className="text-ui-xs leading-relaxed text-ink-secondary">
              在开发机或服务器终端运行 pachat-daemon，即可托管该设备上的 Claude
              / Codex / Antigravity / OpenCode 等本地 CLI。
            </p>
          </div>

          {generateError ? (
            <div
              role="alert"
              className="rounded-item bg-danger-bg px-3 py-2 text-ui-xs font-medium text-danger"
            >
              {generateError}
            </div>
          ) : null}

          {createdToken ? (
            <div className="space-y-2.5">
              <pre
                data-testid="runtime-cli-commands"
                className="overflow-x-auto rounded-item border border-line bg-surface p-3 font-mono text-2xs leading-relaxed text-ink-strong select-all"
              >
                {connectCommands}
              </pre>

              <button
                type="button"
                onClick={() => {
                  void handleCopyCommands();
                }}
                className="ui-btn-primary inline-flex h-10 w-full cursor-pointer items-center justify-center gap-1.5 rounded-control px-4 text-ui font-semibold"
              >
                {copied ? (
                  <>
                    <Check
                      className="h-4 w-4 text-status-online"
                      aria-hidden="true"
                    />
                    <span>已复制命令</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-4 w-4" aria-hidden="true" />
                    <span>复制命令</span>
                  </>
                )}
              </button>

              <div
                role="status"
                className="flex items-start gap-2 rounded-item border border-status-warn/25 bg-status-warn-bg px-3 py-2.5 text-2xs leading-relaxed text-status-warn-ink"
              >
                <ShieldAlert
                  className="mt-0.5 h-3.5 w-3.5 shrink-0"
                  aria-hidden="true"
                />
                <div className="space-y-1">
                  <p>
                    此个人访问令牌（PAT）仅展示这一次，请立即在终端执行登录命令。
                  </p>
                  {onManageTokens ? (
                    <button
                      type="button"
                      onClick={onManageTokens}
                      className="cursor-pointer font-semibold underline underline-offset-2 transition-opacity hover:opacity-80"
                    >
                      前往「访问令牌（Daemon PAT）」管理或吊销
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          ) : (
            <button
              type="button"
              disabled={isGenerating}
              onClick={() => {
                void handleGenerateCommands();
              }}
              className="ui-btn-primary inline-flex h-10 w-full cursor-pointer items-center justify-center gap-2 rounded-control px-4 text-ui font-semibold disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isGenerating ? (
                <Loader2
                  className="h-4 w-4 animate-spin"
                  aria-hidden="true"
                />
              ) : (
                <KeyRound className="h-4 w-4" aria-hidden="true" />
              )}
              <span>
                {isGenerating
                  ? '正在签发 PAT 并生成命令...'
                  : '生成接入命令（自动签发 PAT）'}
              </span>
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
