import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSettingsStore } from '@chatbot/settings-data-access';
import {
  getDesktopBridge,
  isSafeExternalHttpUrl,
  type CuaDriverPermissionKind,
  type CuaDriverRunState,
  type CuaDriverStatus,
  type ManagedDaemonRunState,
  type ManagedDaemonStatus,
} from '@chatbot/shared-util-desktop';
import type {
  CreatedPersonalAccessToken,
  DaemonRuntimeStatus,
} from '@chatbot/shared-util-domain';
import { cn } from '@chatbot/shared-ui';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Cpu,
  FolderOpen,
  KeyRound,
  Loader2,
  Monitor,
  Play,
  RefreshCw,
  RotateCw,
  Server,
  ShieldAlert,
  Square,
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
  copilot: 'GitHub Copilot',
  pi: 'Pi',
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
  const capabilities = getDesktopBridge().getCapabilities();
  const desktopBackendOrigin = capabilities.backendOrigin?.trim();
  if (
    capabilities.isDesktop &&
    desktopBackendOrigin &&
    isSafeExternalHttpUrl(desktopBackendOrigin)
  ) {
    return desktopBackendOrigin.replace(/\/+$/, '');
  }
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
    `chatbot-daemon login --server ${serverOrigin} --token ${plainToken}`,
    'chatbot-daemon start',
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

const DAEMON_STATE_META: Readonly<
  Record<
    ManagedDaemonRunState,
    {
      readonly label: string;
      readonly dotClass: string;
      readonly pillClass: string;
    }
  >
> = {
  running: {
    label: '运行中',
    dotClass: 'bg-status-online',
    pillClass: 'bg-status-online-bg text-status-online-ink',
  },
  external: {
    label: '外部运行中',
    dotClass: 'bg-status-online',
    pillClass: 'bg-status-online-bg text-status-online-ink',
  },
  starting: {
    label: '启动中',
    dotClass: 'bg-status-warn animate-pulse',
    pillClass: 'bg-status-warn-bg text-status-warn-ink',
  },
  stopped: {
    label: '未启动',
    dotClass: 'bg-ink-subtle/60',
    pillClass: 'bg-surface-hover text-ink-muted',
  },
  not_configured: {
    label: '未配置',
    dotClass: 'bg-status-warn',
    pillClass: 'bg-status-warn-bg text-status-warn-ink',
  },
  error: {
    label: '启动失败',
    dotClass: 'bg-danger',
    pillClass: 'bg-danger-bg text-danger',
  },
};

interface DesktopControlBadgeMeta {
  readonly label: string;
  readonly dotClass: string;
  readonly pillClass: string;
}

const CUA_DRIVER_STATE_META: Readonly<
  Record<CuaDriverRunState, DesktopControlBadgeMeta>
> = {
  running: {
    label: '运行中',
    dotClass: 'bg-status-online',
    pillClass: 'bg-status-online-bg text-status-online-ink',
  },
  starting: {
    label: '启动中',
    dotClass: 'bg-status-warn animate-pulse',
    pillClass: 'bg-status-warn-bg text-status-warn-ink',
  },
  stopped: {
    label: '已停用',
    dotClass: 'bg-ink-subtle/60',
    pillClass: 'bg-surface-hover text-ink-muted',
  },
  unavailable: {
    label: '未内置',
    dotClass: 'bg-ink-subtle/60',
    pillClass: 'bg-surface-hover text-ink-muted',
  },
  error: {
    label: '启动失败',
    dotClass: 'bg-danger',
    pillClass: 'bg-danger-bg text-danger',
  },
};

const DESKTOP_CONTROL_NEEDS_PERMISSION_META: DesktopControlBadgeMeta = {
  label: '需授权',
  dotClass: 'bg-status-warn',
  pillClass: 'bg-status-warn-bg text-status-warn-ink',
};

const DESKTOP_CONTROL_CHECK_FAILED_META: DesktopControlBadgeMeta = {
  label: '检测失败',
  dotClass: 'bg-danger',
  pillClass: 'bg-danger-bg text-danger',
};

const DESKTOP_CONTROL_BRAND_RE =
  /desktop:cua-driver:[a-z-]+|(?:chatbot[_-])?cua[-_\s]?driver(?:[_-][a-z]+)?(?:\.exe)?|\bcua\b/gi;

function sanitizeDesktopControlMessage(message: string): string {
  return message.replace(DESKTOP_CONTROL_BRAND_RE, '桌面操控组件');
}

function isMissingDesktopControlPermissions(
  status: CuaDriverStatus | null
): boolean {
  if (!status || !status.permissions.platformNeedsGrant) {
    return false;
  }
  return (
    !status.permissions.accessibility || !status.permissions.screenRecording
  );
}

function resolveDesktopControlBadgeMeta(
  status: CuaDriverStatus | null
): DesktopControlBadgeMeta {
  if (!status) {
    return DESKTOP_CONTROL_CHECK_FAILED_META;
  }
  if (
    status.state === 'running' &&
    isMissingDesktopControlPermissions(status)
  ) {
    return DESKTOP_CONTROL_NEEDS_PERMISSION_META;
  }
  return CUA_DRIVER_STATE_META[status.state];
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
  const desktopBridge = getDesktopBridge();
  const daemonBridge = desktopBridge.getCapabilities().supportsDaemonManager
    ? desktopBridge.daemon
    : undefined;
  const cuaDriverBridge = desktopBridge.cuaDriver;

  const currentUser = useSettingsStore((s) => s.currentUser);
  const daemonRuntimes = useSettingsStore((s) => s.daemonRuntimes);
  const daemonRuntimesLoading = useSettingsStore(
    (s) => s.daemonRuntimesLoading
  );
  const loadDaemonRuntimes = useSettingsStore((s) => s.loadDaemonRuntimes);
  const createPersonalAccessToken = useSettingsStore(
    (s) => s.createPersonalAccessToken
  );

  const [managedStatus, setManagedStatus] =
    useState<ManagedDaemonStatus | null>(null);
  const hasOwnerTracking =
    managedStatus !== null && managedStatus.ownerUserId !== undefined;
  const isOwnerMismatch = Boolean(
    hasOwnerTracking &&
      managedStatus.configured &&
      currentUser?.id &&
      managedStatus.ownerUserId !== currentUser.id
  );
  const [managedLoading, setManagedLoading] = useState(Boolean(daemonBridge));
  const [daemonBusy, setDaemonBusy] = useState(false);
  const [daemonActionError, setDaemonActionError] = useState<string | null>(
    null
  );
  const [logsOpen, setLogsOpen] = useState(false);
  const prevDaemonStateRef = useRef<ManagedDaemonRunState | null>(null);
  const [cuaStatus, setCuaStatus] = useState<CuaDriverStatus | null>(null);
  const [cuaBusy, setCuaBusy] = useState(false);
  const [cuaError, setCuaError] = useState<string | null>(null);
  const prevCuaPermissionsMissingRef = useRef(false);
  const cuaRefreshingPermissionsRef = useRef(false);

  const [createdToken, setCreatedToken] =
    useState<CreatedPersonalAccessToken | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!daemonBridge) {
      return;
    }
    let active = true;
    setManagedLoading(true);
    setDaemonActionError(null);

    void daemonBridge
      .getStatus()
      .then((status) => {
        if (!active) {
          return;
        }
        prevDaemonStateRef.current = status.state;
        setManagedStatus(status);
        setManagedLoading(false);
      })
      .catch((error: unknown) => {
        if (!active) {
          return;
        }
        setDaemonActionError(
          resolveErrorMessage(error, '读取本机 Daemon 状态失败。')
        );
        setManagedLoading(false);
      });

    const unsubscribe = daemonBridge.onStatusChange((nextStatus) => {
      if (!active) {
        return;
      }
      const prevState = prevDaemonStateRef.current;
      prevDaemonStateRef.current = nextStatus.state;
      setManagedStatus(nextStatus);
      setManagedLoading(false);
      if (
        prevState !== nextStatus.state &&
        (nextStatus.state === 'running' || nextStatus.state === 'external')
      ) {
        void loadDaemonRuntimes();
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [daemonBridge, loadDaemonRuntimes]);

  useEffect(() => {
    if (!cuaDriverBridge) {
      return;
    }
    let active = true;
    void cuaDriverBridge
      .getStatus()
      .then((status) => {
        if (active) {
          prevCuaPermissionsMissingRef.current =
            isMissingDesktopControlPermissions(status);
          setCuaStatus(status);
          setCuaError(null);
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setCuaError(
            sanitizeDesktopControlMessage(
              resolveErrorMessage(error, '读取桌面操控服务状态失败。')
            )
          );
        }
      });

    const unsubscribe = cuaDriverBridge.onStatusChange((nextStatus) => {
      if (!active) {
        return;
      }
      const wasMissing = prevCuaPermissionsMissingRef.current;
      const nowMissing = isMissingDesktopControlPermissions(nextStatus);
      prevCuaPermissionsMissingRef.current = nowMissing;
      setCuaStatus(nextStatus);
      setCuaError(null);

      if (
        nextStatus.state === 'running' &&
        wasMissing &&
        !nowMissing &&
        !cuaRefreshingPermissionsRef.current
      ) {
        cuaRefreshingPermissionsRef.current = true;
        void cuaDriverBridge
          .refreshPermissions()
          .then((refreshed) => {
            if (active) {
              prevCuaPermissionsMissingRef.current =
                isMissingDesktopControlPermissions(refreshed);
              setCuaStatus(refreshed);
            }
          })
          .catch(() => {
            // Keep the latest status snapshot if background refresh fails.
          })
          .finally(() => {
            cuaRefreshingPermissionsRef.current = false;
          });
      }
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [cuaDriverBridge]);

  const handleRecheckCuaStatus = useCallback(async () => {
    if (!cuaDriverBridge || cuaBusy) {
      return;
    }
    setCuaBusy(true);
    try {
      const next = await cuaDriverBridge.getStatus();
      prevCuaPermissionsMissingRef.current =
        isMissingDesktopControlPermissions(next);
      setCuaStatus(next);
      setCuaError(null);
    } catch (error: unknown) {
      setCuaError(
        sanitizeDesktopControlMessage(
          resolveErrorMessage(error, '读取桌面操控服务状态失败。')
        )
      );
    } finally {
      setCuaBusy(false);
    }
  }, [cuaDriverBridge, cuaBusy]);

  const handleToggleCuaDriver = useCallback(async () => {
    if (!cuaDriverBridge || !cuaStatus || cuaBusy) {
      return;
    }
    setCuaBusy(true);
    setCuaError(null);
    try {
      const next = await cuaDriverBridge.setEnabled(!cuaStatus.enabled);
      prevCuaPermissionsMissingRef.current =
        isMissingDesktopControlPermissions(next);
      setCuaStatus(next);
    } catch (error: unknown) {
      setCuaError(
        sanitizeDesktopControlMessage(
          resolveErrorMessage(error, '切换桌面操控服务状态失败。')
        )
      );
    } finally {
      setCuaBusy(false);
    }
  }, [cuaDriverBridge, cuaStatus, cuaBusy]);

  const handleRetryStartCuaDriver = useCallback(async () => {
    if (!cuaDriverBridge || cuaBusy) {
      return;
    }
    setCuaBusy(true);
    setCuaError(null);
    try {
      const next = await cuaDriverBridge.setEnabled(true);
      prevCuaPermissionsMissingRef.current =
        isMissingDesktopControlPermissions(next);
      setCuaStatus(next);
    } catch (error: unknown) {
      setCuaError(
        sanitizeDesktopControlMessage(
          resolveErrorMessage(error, '重试启动桌面操控服务失败。')
        )
      );
    } finally {
      setCuaBusy(false);
    }
  }, [cuaDriverBridge, cuaBusy]);

  const handleOpenCuaPermissions = useCallback(
    async (kind: CuaDriverPermissionKind) => {
      if (!cuaDriverBridge) {
        return;
      }
      setCuaError(null);
      try {
        await cuaDriverBridge.openPermissions(kind);
      } catch (error: unknown) {
        setCuaError(
          sanitizeDesktopControlMessage(
            resolveErrorMessage(error, '打开系统权限设置失败。')
          )
        );
      }
    },
    [cuaDriverBridge]
  );

  const handleRefreshCuaPermissions = useCallback(async () => {
    if (!cuaDriverBridge || cuaBusy) {
      return;
    }
    setCuaBusy(true);
    setCuaError(null);
    cuaRefreshingPermissionsRef.current = true;
    try {
      const next = await cuaDriverBridge.refreshPermissions();
      prevCuaPermissionsMissingRef.current =
        isMissingDesktopControlPermissions(next);
      setCuaStatus(next);
    } catch (error: unknown) {
      setCuaError(
        sanitizeDesktopControlMessage(
          resolveErrorMessage(error, '刷新系统权限状态失败。')
        )
      );
    } finally {
      cuaRefreshingPermissionsRef.current = false;
      setCuaBusy(false);
    }
  }, [cuaDriverBridge, cuaBusy]);

  const cuaNeedsPermission = isMissingDesktopControlPermissions(cuaStatus);

  useEffect(() => {
    if (
      !cuaDriverBridge ||
      cuaStatus?.state !== 'running' ||
      !cuaNeedsPermission ||
      typeof window === 'undefined'
    ) {
      return;
    }
    const handleWindowFocus = () => {
      void handleRefreshCuaPermissions();
    };
    window.addEventListener('focus', handleWindowFocus);
    return () => {
      window.removeEventListener('focus', handleWindowFocus);
    };
  }, [
    cuaDriverBridge,
    cuaStatus?.state,
    cuaNeedsPermission,
    handleRefreshCuaPermissions,
  ]);

  const handleConfigureAndStart = async () => {
    if (!daemonBridge || daemonBusy) {
      return;
    }
    setDaemonBusy(true);
    setDaemonActionError(null);
    try {
      const created = await createPersonalAccessToken('desktop-daemon');
      const nextStatus = await daemonBridge.configureAndStart({
        serverUrl: resolveServerOrigin(),
        token: created.plainToken,
        ...(currentUser?.id ? { ownerUserId: currentUser.id } : {}),
      });
      prevDaemonStateRef.current = nextStatus.state;
      setManagedStatus(nextStatus);
      if (nextStatus.state === 'running' || nextStatus.state === 'external') {
        void loadDaemonRuntimes();
      }
    } catch (error: unknown) {
      setDaemonActionError(
        resolveErrorMessage(
          error,
          '一键授权并启动本机 Daemon 失败，请确认已登录后重试。'
        )
      );
    } finally {
      setDaemonBusy(false);
    }
  };

  const handleDaemonLifecycle = async (action: 'start' | 'stop' | 'restart') => {
    if (
      !daemonBridge ||
      daemonBusy ||
      (isOwnerMismatch && (action === 'start' || action === 'restart'))
    ) {
      return;
    }
    setDaemonBusy(true);
    setDaemonActionError(null);
    try {
      const nextStatus = await daemonBridge[action]();
      prevDaemonStateRef.current = nextStatus.state;
      setManagedStatus(nextStatus);
      if (nextStatus.state === 'running' || nextStatus.state === 'external') {
        void loadDaemonRuntimes();
      }
    } catch (error: unknown) {
      const fallbackByAction: Readonly<Record<'start' | 'stop' | 'restart', string>> =
        {
          start: '启动本机 Daemon 失败。',
          stop: '停止本机 Daemon 失败。',
          restart: '重启本机 Daemon 失败。',
        };
      setDaemonActionError(resolveErrorMessage(error, fallbackByAction[action]));
    } finally {
      setDaemonBusy(false);
    }
  };

  const handleSelectWorkdir = async () => {
    if (!daemonBridge?.selectWorkdir || daemonBusy) {
      return;
    }
    setDaemonBusy(true);
    setDaemonActionError(null);
    try {
      const result = await daemonBridge.selectWorkdir();
      if (result.canceled) {
        return;
      }
      if (result.status) {
        prevDaemonStateRef.current = result.status.state;
        setManagedStatus(result.status);
      }
      if (result.error) {
        setDaemonActionError(result.error);
        return;
      }
      if (
        result.status &&
        (result.status.state === 'running' ||
          result.status.state === 'external')
      ) {
        void loadDaemonRuntimes();
      }
    } catch (error: unknown) {
      setDaemonActionError(
        resolveErrorMessage(error, '更改工作目录失败，请重试。')
      );
    } finally {
      setDaemonBusy(false);
    }
  };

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

  const managedStateMeta = managedStatus
    ? DAEMON_STATE_META[managedStatus.state]
    : null;
  const managedErrorText = daemonActionError ?? managedStatus?.lastError ?? null;
  const showCuaPanel = Boolean(cuaDriverBridge && (cuaStatus || cuaError));
  const cuaBadgeMeta = resolveDesktopControlBadgeMeta(cuaStatus);
  const rawCuaErrorText =
    cuaError ??
    (cuaStatus && cuaStatus.state !== 'unavailable'
      ? cuaStatus.lastError
      : null);
  const cuaErrorText = rawCuaErrorText
    ? sanitizeDesktopControlMessage(rawCuaErrorText)
    : null;

  return (
    <div className="space-y-5">
      {daemonBridge ? (
        <section
          aria-label="本机桌面 Daemon 托管"
          data-testid="desktop-daemon-card"
          className="space-y-2.5"
        >
          <div className="flex items-center justify-between px-1">
            <h3 className="text-ui font-medium text-ink-muted">
              本机桌面 Daemon 托管
            </h3>
            {managedStateMeta ? (
              <span
                data-testid="managed-daemon-status-pill"
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-2xs font-medium',
                  managedStateMeta.pillClass
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'h-1.5 w-1.5 rounded-full',
                    managedStateMeta.dotClass
                  )}
                />
                <span>{managedStateMeta.label}</span>
              </span>
            ) : null}
          </div>

          <div className="ui-card-muted space-y-3 border border-line p-3.5">
            {managedLoading && !managedStatus ? (
              <div className="flex items-center justify-center gap-2 py-4 text-ui-sm text-ink-muted">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>正在读取本机 Daemon 状态...</span>
              </div>
            ) : managedStatus ? (
              <>
                <div className="grid grid-cols-1 gap-1.5 rounded-item border border-line-subtle bg-surface px-3 py-2.5 text-2xs text-ink-secondary">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-ink-muted">二进制状态</span>
                    <span
                      title={managedStatus.binaryPath ?? undefined}
                      className={cn(
                        'truncate font-medium',
                        managedStatus.binaryFound
                          ? 'text-status-online-ink'
                          : 'text-danger'
                      )}
                    >
                      {managedStatus.binaryFound
                        ? '已就绪'
                        : '未找到 chatbot-daemon'}
                    </span>
                  </div>

                  {managedStatus.pid !== null ? (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-ink-muted">进程 PID</span>
                      <code className="font-mono text-ink tabular-nums">
                        {managedStatus.pid}
                      </code>
                    </div>
                  ) : null}

                  {managedStatus.serverUrl ? (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-ink-muted">服务地址</span>
                      <code
                        title={managedStatus.serverUrl}
                        className="min-w-0 truncate font-mono text-ink"
                      >
                        {managedStatus.serverUrl}
                      </code>
                    </div>
                  ) : null}

                  <div className="flex items-center justify-between gap-2">
                    <span className="shrink-0 text-ink-muted">工作目录</span>
                    <div className="flex min-w-0 items-center justify-end gap-2">
                      <code
                        data-testid="managed-daemon-workdir"
                        title={managedStatus.workdir}
                        className="min-w-0 truncate font-mono text-ink"
                      >
                        {managedStatus.workdir}
                      </code>
                      {daemonBridge.selectWorkdir ? (
                        <button
                          type="button"
                          disabled={daemonBusy}
                          onClick={() => {
                            void handleSelectWorkdir();
                          }}
                          className="ui-btn-secondary inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-chip border border-line px-2 py-0.5 text-2xs font-medium text-ink transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          <FolderOpen
                            className="h-3 w-3 shrink-0"
                            aria-hidden="true"
                          />
                          <span>更改目录</span>
                        </button>
                      ) : null}
                    </div>
                  </div>

                  {managedStatus.detectedClis.length > 0 ? (
                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <span className="shrink-0 text-ink-muted">检测到的 CLI</span>
                      <div className="flex flex-wrap justify-end gap-1">
                        {managedStatus.detectedClis.map((cli) => (
                          <span
                            key={cli}
                            className="rounded-chip bg-surface-subtle px-1.5 py-0.5 font-medium text-ink"
                          >
                            {formatPlatformLabel(cli)}
                          </span>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>

                {isOwnerMismatch ? (
                  <div
                    role="status"
                    data-testid="managed-daemon-owner-mismatch"
                    className="flex items-start gap-2 rounded-item border border-status-warn/25 bg-status-warn-bg px-3 py-2.5 text-ui-xs leading-relaxed text-status-warn-ink"
                  >
                    <ShieldAlert
                      className="mt-0.5 h-3.5 w-3.5 shrink-0"
                      aria-hidden="true"
                    />
                    <p>
                      {managedStatus.ownerUserId
                        ? '本机 Daemon 当前绑定了其他账号的访问凭据，出于安全考虑已跳过自动启动。请点击下方按钮为当前账号重新授权。'
                        : '本机 Daemon 当前使用旧版未归属账号的凭据配置，出于安全考虑已跳过自动启动。请点击下方按钮为当前账号重新授权。'}
                    </p>
                  </div>
                ) : null}

                {managedErrorText ? (
                  <div
                    role="alert"
                    data-testid="managed-daemon-error"
                    className="rounded-item bg-danger-bg px-3 py-2 text-ui-xs font-medium text-danger"
                  >
                    {managedErrorText}
                  </div>
                ) : null}

                <div className="flex flex-wrap items-center gap-2">
                  {managedStatus.state === 'not_configured' ||
                  !managedStatus.configured ? (
                    <button
                      type="button"
                      disabled={daemonBusy}
                      onClick={() => {
                        void handleConfigureAndStart();
                      }}
                      className="ui-btn-primary inline-flex h-9 flex-1 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-control px-3.5 text-ui-sm font-semibold disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {daemonBusy ? (
                        <Loader2
                          className="h-3.5 w-3.5 shrink-0 animate-spin"
                          aria-hidden="true"
                        />
                      ) : (
                        <KeyRound
                          className="h-3.5 w-3.5 shrink-0"
                          aria-hidden="true"
                        />
                      )}
                      <span>一键授权并启动本机 Daemon</span>
                    </button>
                  ) : managedStatus.state === 'running' ? (
                    <>
                      {isOwnerMismatch ? (
                        <button
                          type="button"
                          disabled={daemonBusy}
                          onClick={() => {
                            void handleConfigureAndStart();
                          }}
                          className="ui-btn-primary inline-flex h-9 w-full shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-control px-3.5 text-ui-sm font-semibold disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {daemonBusy ? (
                            <Loader2
                              className="h-3.5 w-3.5 shrink-0 animate-spin"
                              aria-hidden="true"
                            />
                          ) : (
                            <KeyRound
                              className="h-3.5 w-3.5 shrink-0"
                              aria-hidden="true"
                            />
                          )}
                          <span>为当前账号重新授权并启动</span>
                        </button>
                      ) : null}
                      <button
                        type="button"
                        disabled={daemonBusy || isOwnerMismatch}
                        onClick={() => {
                          void handleDaemonLifecycle('restart');
                        }}
                        className="ui-btn-secondary inline-flex h-9 flex-1 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-control border border-line px-3 text-ui-sm font-medium disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        <RotateCw
                          className="h-3.5 w-3.5 shrink-0"
                          aria-hidden="true"
                        />
                        <span>重启</span>
                      </button>
                      <button
                        type="button"
                        disabled={daemonBusy}
                        onClick={() => {
                          void handleDaemonLifecycle('stop');
                        }}
                        className="ui-btn-danger inline-flex h-9 flex-1 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-control px-3 text-ui-sm font-medium disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        <Square
                          className="h-3 w-3 shrink-0"
                          aria-hidden="true"
                        />
                        <span>停止</span>
                      </button>
                    </>
                  ) : managedStatus.state === 'starting' ? (
                    <button
                      type="button"
                      disabled
                      className="ui-btn-secondary inline-flex h-9 flex-1 cursor-not-allowed items-center justify-center gap-1.5 whitespace-nowrap rounded-control border border-line px-3 text-ui-sm font-medium opacity-70"
                    >
                      <Loader2
                        className="h-3.5 w-3.5 shrink-0 animate-spin"
                        aria-hidden="true"
                      />
                      <span>正在启动 Daemon...</span>
                    </button>
                  ) : managedStatus.state === 'external' ? (
                    isOwnerMismatch ? (
                      <>
                        <button
                          type="button"
                          disabled={daemonBusy}
                          onClick={() => {
                            void handleConfigureAndStart();
                          }}
                          className="ui-btn-primary inline-flex h-9 w-full shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-control px-3.5 text-ui-sm font-semibold disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {daemonBusy ? (
                            <Loader2
                              className="h-3.5 w-3.5 shrink-0 animate-spin"
                              aria-hidden="true"
                            />
                          ) : (
                            <KeyRound
                              className="h-3.5 w-3.5 shrink-0"
                              aria-hidden="true"
                            />
                          )}
                          <span>为当前账号重新授权并启动</span>
                        </button>
                        <button
                          type="button"
                          disabled={daemonBusy}
                          onClick={() => {
                            void handleDaemonLifecycle('stop');
                          }}
                          className="ui-btn-danger inline-flex h-9 flex-1 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-control px-3 text-ui-sm font-medium disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          <Square
                            className="h-3 w-3 shrink-0"
                            aria-hidden="true"
                          />
                          <span>停止</span>
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        disabled={daemonBusy}
                        onClick={() => {
                          void handleConfigureAndStart();
                        }}
                        className="ui-btn-secondary inline-flex h-9 flex-1 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-control border border-line px-3 text-ui-sm font-medium disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        <KeyRound
                          className="h-3.5 w-3.5 shrink-0"
                          aria-hidden="true"
                        />
                        <span>重新授权并接管</span>
                      </button>
                    )
                  ) : isOwnerMismatch ? (
                    <>
                      <button
                        type="button"
                        disabled={daemonBusy}
                        onClick={() => {
                          void handleConfigureAndStart();
                        }}
                        className="ui-btn-primary inline-flex h-9 w-full shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-control px-3.5 text-ui-sm font-semibold disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {daemonBusy ? (
                          <Loader2
                            className="h-3.5 w-3.5 shrink-0 animate-spin"
                            aria-hidden="true"
                          />
                        ) : (
                          <KeyRound
                            className="h-3.5 w-3.5 shrink-0"
                            aria-hidden="true"
                          />
                        )}
                        <span>为当前账号重新授权并启动</span>
                      </button>
                      <button
                        type="button"
                        disabled={daemonBusy || isOwnerMismatch}
                        onClick={() => {
                          void handleDaemonLifecycle('start');
                        }}
                        className="ui-btn-secondary inline-flex h-9 flex-1 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-control border border-line px-3 text-ui-sm font-medium disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        <Play
                          className="h-3.5 w-3.5 shrink-0"
                          aria-hidden="true"
                        />
                        <span>启动 Daemon</span>
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={daemonBusy}
                        onClick={() => {
                          void handleDaemonLifecycle('start');
                        }}
                        className="ui-btn-primary inline-flex h-9 flex-1 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-control px-3.5 text-ui-sm font-semibold disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {daemonBusy ? (
                          <Loader2
                            className="h-3.5 w-3.5 shrink-0 animate-spin"
                            aria-hidden="true"
                          />
                        ) : (
                          <Play
                            className="h-3.5 w-3.5 shrink-0"
                            aria-hidden="true"
                          />
                        )}
                        <span>启动 Daemon</span>
                      </button>
                      <button
                        type="button"
                        disabled={daemonBusy}
                        onClick={() => {
                          void handleConfigureAndStart();
                        }}
                        className="ui-btn-secondary inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-control border border-line px-3 text-ui-xs font-medium disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        <KeyRound
                          className="h-3.5 w-3.5 shrink-0"
                          aria-hidden="true"
                        />
                        <span>重新授权</span>
                      </button>
                    </>
                  )}
                </div>

                <div className="border-t border-line-subtle pt-2">
                  <button
                    type="button"
                    aria-expanded={logsOpen}
                    onClick={() => setLogsOpen((prev) => !prev)}
                    className="inline-flex cursor-pointer items-center gap-1 text-2xs font-medium text-ink-muted transition-colors hover:text-ink"
                  >
                    {logsOpen ? (
                      <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>查看运行日志</span>
                    {managedStatus.recentLogs.length > 0 ? (
                      <span className="tabular-nums text-ink-subtle">
                        ({managedStatus.recentLogs.length})
                      </span>
                    ) : null}
                  </button>

                  {logsOpen ? (
                    <pre
                      data-testid="managed-daemon-logs"
                      className="mt-2 max-h-40 overflow-auto rounded-item border border-line bg-surface p-2.5 font-mono text-2xs leading-relaxed text-ink-secondary whitespace-pre-wrap"
                    >
                      {managedStatus.recentLogs.length > 0
                        ? managedStatus.recentLogs.join('\n')
                        : '暂无运行日志'}
                    </pre>
                  ) : null}
                </div>
              </>
            ) : managedErrorText ? (
              <div
                role="alert"
                data-testid="managed-daemon-error"
                className="rounded-item bg-danger-bg px-3 py-2 text-ui-xs font-medium text-danger"
              >
                {managedErrorText}
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      {showCuaPanel ? (
        <section
          aria-label="桌面操控"
          data-testid="cua-driver-panel"
          className="space-y-2.5"
        >
          <div className="flex items-center justify-between gap-2 px-1">
            <div className="flex items-center gap-2">
              <Monitor className="h-4 w-4 text-ink-muted" aria-hidden="true" />
              <h3 className="text-ui font-medium text-ink-muted">桌面操控</h3>
              <span
                data-testid="cua-driver-state-badge"
                className={cn(
                  'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-2xs font-medium',
                  cuaBadgeMeta.pillClass
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'h-1.5 w-1.5 rounded-full',
                    cuaBadgeMeta.dotClass
                  )}
                />
                <span>{cuaBadgeMeta.label}</span>
              </span>
            </div>

            {!cuaStatus ? (
              <button
                type="button"
                data-testid="cua-driver-recheck"
                disabled={cuaBusy}
                onClick={() => {
                  void handleRecheckCuaStatus();
                }}
                className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border border-line bg-surface px-3 text-ui-xs font-medium text-ink transition-colors hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-50"
              >
                {cuaBusy ? (
                  <Loader2
                    className="h-3 w-3 animate-spin"
                    aria-hidden="true"
                  />
                ) : (
                  <RefreshCw className="h-3 w-3" aria-hidden="true" />
                )}
                <span>重新检查</span>
              </button>
            ) : cuaStatus.state === 'unavailable' ? null : cuaStatus.state ===
              'error' ? (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  data-testid="cua-driver-retry"
                  disabled={cuaBusy}
                  onClick={() => {
                    void handleRetryStartCuaDriver();
                  }}
                  className="ui-btn-primary inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border border-transparent px-3 text-ui-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {cuaBusy ? (
                    <Loader2
                      className="h-3 w-3 animate-spin"
                      aria-hidden="true"
                    />
                  ) : (
                    <RotateCw className="h-3 w-3" aria-hidden="true" />
                  )}
                  <span>重试启动</span>
                </button>
                {cuaStatus.enabled ? (
                  <button
                    type="button"
                    data-testid="cua-driver-toggle"
                    disabled={cuaBusy}
                    onClick={() => {
                      void handleToggleCuaDriver();
                    }}
                    className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border border-line bg-surface px-3 text-ui-xs font-medium text-ink transition-colors hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <span>停用</span>
                  </button>
                ) : null}
              </div>
            ) : (
              <button
                type="button"
                data-testid="cua-driver-toggle"
                disabled={cuaBusy}
                onClick={() => {
                  void handleToggleCuaDriver();
                }}
                className={cn(
                  'inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-ui-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                  cuaStatus.enabled
                    ? 'border-line bg-surface text-ink hover:bg-surface-muted'
                    : 'ui-btn-primary border-transparent'
                )}
              >
                {cuaBusy ? (
                  <Loader2
                    className="h-3 w-3 animate-spin"
                    aria-hidden="true"
                  />
                ) : null}
                <span>{cuaStatus.enabled ? '停用' : '启用'}</span>
              </button>
            )}
          </div>

          <div className="ui-card-muted space-y-3 p-4">
            <p className="text-ui-xs leading-relaxed text-ink-secondary">
              内置独立桌面操控 CLI / MCP，支持跨应用后台操作。仅在你本人对话中向你的 Agent 开放，群聊中其他成员无法调用。
            </p>

            {cuaStatus?.state === 'unavailable' ? (
              <p
                data-testid="cua-driver-unavailable-note"
                className="rounded-item border border-line-subtle bg-surface/70 px-3 py-2 text-ui-xs leading-relaxed text-ink-muted"
              >
                当前桌面端未内置桌面操控组件，请升级或重新安装完整版桌面客户端后再试。
              </p>
            ) : null}

            {cuaStatus?.permissions.platformNeedsGrant ? (
              <div className="space-y-2 rounded-item border border-line-subtle bg-surface/70 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-ui-xs font-medium text-ink">
                    macOS 系统权限
                  </span>
                  {cuaStatus.permissions.screenRecording ? (
                    <button
                      type="button"
                      disabled={cuaBusy}
                      onClick={() => {
                        void handleRefreshCuaPermissions();
                      }}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-chip px-2 py-0.5 text-2xs font-medium text-ink-secondary hover:bg-surface-muted hover:text-ink disabled:opacity-50"
                    >
                      <RefreshCw
                        className={cn('h-3 w-3', cuaBusy && 'animate-spin')}
                        aria-hidden="true"
                      />
                      <span>刷新权限</span>
                    </button>
                  ) : null}
                </div>

                <div className="flex items-center justify-between gap-2 text-ui-xs">
                  <span className="text-ink-secondary">
                    辅助功能（Accessibility）
                  </span>
                  {cuaStatus.permissions.accessibility ? (
                    <span className="inline-flex items-center gap-1 font-medium text-status-online-ink">
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>已授权</span>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        void handleOpenCuaPermissions('accessibility');
                      }}
                      className="cursor-pointer rounded-chip border border-line bg-surface px-2.5 py-0.5 text-2xs font-medium text-ink hover:bg-surface-muted"
                    >
                      去授权
                    </button>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 text-ui-xs">
                  <span className="text-ink-secondary">
                    屏幕录制（Screen Recording）
                  </span>
                  {cuaStatus.permissions.screenRecording ? (
                    <span className="inline-flex items-center gap-1 font-medium text-status-online-ink">
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>已授权</span>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        void handleOpenCuaPermissions('screen');
                      }}
                      className="cursor-pointer rounded-chip border border-line bg-surface px-2.5 py-0.5 text-2xs font-medium text-ink hover:bg-surface-muted"
                    >
                      去授权
                    </button>
                  )}
                </div>

                {!cuaStatus.permissions.screenRecording ? (
                  <div className="flex items-center justify-between gap-2 border-t border-line-subtle pt-2">
                    <p
                      data-testid="cua-driver-screen-restart-hint"
                      className="text-2xs leading-relaxed text-ink-muted"
                    >
                      macOS「屏幕录制」授权后通常需要重启应用才能生效。
                    </p>
                    <button
                      type="button"
                      disabled={cuaBusy}
                      onClick={() => {
                        void handleRefreshCuaPermissions();
                      }}
                      className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-chip px-2 py-0.5 text-2xs font-medium text-ink-secondary hover:bg-surface-muted hover:text-ink disabled:opacity-50"
                    >
                      <RefreshCw
                        className={cn('h-3 w-3', cuaBusy && 'animate-spin')}
                        aria-hidden="true"
                      />
                      <span>刷新权限</span>
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}

            {cuaErrorText ? (
              <div
                role="alert"
                data-testid="cua-driver-error"
                className="rounded-item bg-danger-bg px-3 py-2 text-ui-xs font-medium text-danger"
              >
                {cuaErrorText}
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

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
              在开发机或服务器上启动 chatbot-daemon 后，本机安装的 CLI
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
              在开发机或服务器终端运行 chatbot-daemon，即可托管该设备上的 Claude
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
