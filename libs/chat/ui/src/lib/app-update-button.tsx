import { useEffect, useRef, useState } from 'react';
import { cn } from '@chatbot/shared-ui';
import type { AppUpdateState } from '@chatbot/shared-util-desktop';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpCircle,
  Download,
  ExternalLink,
  Loader2,
  RotateCw,
} from 'lucide-react';

export interface AppUpdateButtonProps {
  readonly state: AppUpdateState | null;
  readonly isDismissed?: boolean;
  readonly hasActiveAgentTask?: boolean;
  readonly onCheckForUpdates?: () => Promise<void> | void;
  readonly onDownload: () => void | Promise<void>;
  readonly onInstall: () => void | Promise<void>;
  readonly onDismiss?: (version: string) => void;
}

function normalizeVersion(version: string): string {
  const trimmed = version.trim().replace(/^[vV]+/, '');
  return trimmed || version.trim();
}

function clampProgressPercent(percent: number): number {
  if (!Number.isFinite(percent)) {
    return 0;
  }
  return Math.max(0, Math.min(100, Math.round(percent)));
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  const units = ['B', 'KB', 'MB', 'GB'] as const;
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const digits = unitIndex >= 2 ? 1 : 0;
  return `${value.toFixed(digits)} ${units[unitIndex]}`;
}

function formatPublishedDate(raw?: string): string | null {
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const dateMatch = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed);
  if (dateMatch) {
    return dateMatch[1];
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return trimmed;
  }
  const year = parsed.getUTCFullYear();
  const month = String(parsed.getUTCMonth() + 1).padStart(2, '0');
  const day = String(parsed.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function shouldRenderUpdatePill(
  state: AppUpdateState | null,
  isDismissed: boolean
): state is AppUpdateState {
  if (!state) {
    return false;
  }
  switch (state.status) {
    case 'idle':
    case 'up-to-date':
      return false;
    case 'checking':
    case 'available':
      if (!state.available) {
        return false;
      }
      if (isDismissed && !state.available.mandatory) {
        return false;
      }
      return true;
    case 'downloading':
    case 'ready':
      return true;
    case 'error':
      return state.available !== null;
  }
}

export function AppUpdateButton({
  state,
  isDismissed = false,
  hasActiveAgentTask = false,
  onCheckForUpdates,
  onDownload,
  onInstall,
  onDismiss,
}: AppUpdateButtonProps) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const visible = shouldRenderUpdatePill(state, isDismissed);

  useEffect(() => {
    if (!visible) {
      setPopoverOpen(false);
    }
  }, [visible]);

  useEffect(() => {
    if (!popoverOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setPopoverOpen(false);
      }
    };
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) {
        return;
      }
      if (containerRef.current?.contains(target)) {
        return;
      }
      setPopoverOpen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('pointerdown', handlePointerDown, true);
    };
  }, [popoverOpen]);

  if (!visible) {
    return null;
  }

  const available = state.available;
  const targetVersion = available ? normalizeVersion(available.version) : null;
  const currentVersion = normalizeVersion(state.currentVersion);
  const progressPercent = clampProgressPercent(state.progressPercent);
  const publishedDate = formatPublishedDate(available?.publishedAt);
  const hasDirectDownload = Boolean(available?.downloadUrl);
  const hasReleasePage = Boolean(available?.releasePageUrl);
  const isMandatory = Boolean(available?.mandatory);

  const handlePillClick = () => {
    if (state.status === 'ready' && !hasActiveAgentTask) {
      setPopoverOpen(false);
      void onInstall();
      return;
    }
    const nextOpen = !popoverOpen;
    setPopoverOpen(nextOpen);
    if (
      nextOpen &&
      (state.status === 'available' ||
        state.status === 'ready' ||
        state.status === 'error')
    ) {
      void onCheckForUpdates?.();
    }
  };

  const handleAvailablePrimaryAction = () => {
    if (hasDirectDownload) {
      void onDownload();
      return;
    }
    setPopoverOpen(false);
    void onInstall();
  };

  const handleDismissClick = () => {
    if (available && onDismiss) {
      onDismiss(available.version);
    }
    setPopoverOpen(false);
  };

  const handleConfirmInstall = () => {
    setPopoverOpen(false);
    void onInstall();
  };

  const readyLabel = state.supportsAutoInstall ? '重启更新' : '安装新版';
  const availablePrimaryLabel = hasDirectDownload
    ? '立即下载更新'
    : hasReleasePage
      ? '前往下载页'
      : '立即更新';

  return (
    <div ref={containerRef} className="desktop-no-drag relative shrink-0">
      <button
        type="button"
        data-slot="app-update-pill"
        aria-haspopup={
          state.status === 'ready' && !hasActiveAgentTask ? undefined : 'dialog'
        }
        aria-expanded={
          state.status === 'ready' && !hasActiveAgentTask
            ? undefined
            : popoverOpen
        }
        onClick={handlePillClick}
        className={cn(
          'desktop-no-drag relative inline-flex h-[32px] cursor-pointer items-center gap-1.5 overflow-hidden rounded-full px-3 text-ui-sm font-semibold whitespace-nowrap transition-colors active:scale-[0.97]',
          (state.status === 'available' || state.status === 'checking') &&
            'bg-surface-subtle text-ink hover:bg-surface-hover',
          state.status === 'downloading' &&
            'bg-surface-subtle text-ink hover:bg-surface-hover',
          state.status === 'ready' && 'ui-btn-primary',
          state.status === 'error' &&
            'bg-danger-bg text-danger hover:opacity-90'
        )}
      >
        {state.status === 'downloading' ? (
          <span
            aria-hidden="true"
            data-slot="app-update-pill-progress"
            className="pointer-events-none absolute inset-y-0 left-0 bg-ink/[0.07] transition-[width] duration-200"
            style={{ width: `${progressPercent}%` }}
          />
        ) : null}

        <span className="relative z-10 inline-flex items-center gap-1.5">
          {state.status === 'checking' ? (
            <>
              <Loader2
                className="h-3.5 w-3.5 shrink-0 animate-spin text-ink-secondary"
                aria-hidden="true"
              />
              <span>{targetVersion ? `更新 v${targetVersion}` : '检查更新中'}</span>
            </>
          ) : null}

          {state.status === 'available' ? (
            <>
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-status-online"
              />
              <span>{targetVersion ? `更新 v${targetVersion}` : '发现更新'}</span>
            </>
          ) : null}

          {state.status === 'downloading' ? (
            <>
              <Loader2
                className="h-3.5 w-3.5 shrink-0 animate-spin text-ink-secondary"
                aria-hidden="true"
              />
              <span className="tabular-nums">下载中 {progressPercent}%</span>
            </>
          ) : null}

          {state.status === 'ready' ? (
            <>
              {state.supportsAutoInstall ? (
                <RotateCw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <ArrowUpCircle
                  className="h-3.5 w-3.5 shrink-0"
                  aria-hidden="true"
                />
              )}
              <span>{readyLabel}</span>
            </>
          ) : null}

          {state.status === 'error' ? (
            <>
              <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>更新失败</span>
            </>
          ) : null}
        </span>
      </button>

      {popoverOpen ? (
        <div
          role="dialog"
          aria-label="版本更新"
          data-native-overlay="true"
          className="absolute top-[calc(100%+8px)] right-0 z-50 w-[320px] max-w-[calc(100vw-24px)] rounded-card bg-surface p-4 text-left text-ink shadow-popover ring-1 ring-line-subtle"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <h2 className="text-ui-base font-semibold text-ink">
                  {state.status === 'downloading'
                    ? targetVersion
                      ? `正在下载 v${targetVersion}`
                      : '正在下载更新'
                    : state.status === 'ready'
                      ? targetVersion
                        ? `新版本 v${targetVersion} 已就绪`
                        : '新版本已就绪'
                      : state.status === 'error'
                        ? targetVersion
                          ? `更新 v${targetVersion} 失败`
                          : '更新下载失败'
                        : targetVersion
                          ? `发现新版本 v${targetVersion}`
                          : '发现新版本'}
                </h2>
                {isMandatory ? (
                  <span className="inline-flex items-center rounded-full bg-status-warn-bg px-2 py-0.5 text-2xs font-semibold text-status-warn-ink">
                    必选更新
                  </span>
                ) : null}
              </div>
              <p className="mt-0.5 text-ui-xs text-ink-muted tabular-nums">
                当前 v{currentVersion}
                {state.status === 'checking'
                  ? ' · 正在检查最新版本...'
                  : publishedDate
                    ? ` · ${publishedDate}`
                    : ''}
              </p>
            </div>
          </div>

          {available?.notes ? (
            <div className="mt-3 max-h-[160px] overflow-y-auto rounded-item border border-line-subtle bg-surface-muted px-3 py-2 text-ui-xs leading-relaxed whitespace-pre-wrap text-ink-secondary">
              {available.notes}
            </div>
          ) : null}

          {state.status === 'downloading' ? (
            <div className="mt-3 space-y-1.5">
              <div
                role="progressbar"
                aria-label="更新下载进度"
                aria-valuenow={progressPercent}
                aria-valuemin={0}
                aria-valuemax={100}
                className="h-2 w-full overflow-hidden rounded-full bg-surface-subtle"
              >
                <div
                  className="h-full rounded-full bg-brand-violet transition-[width] duration-200"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
              <div className="flex items-center justify-between text-ui-xs text-ink-muted tabular-nums">
                <span>
                  {state.totalBytes > 0
                    ? `${formatBytes(state.transferredBytes)} / ${formatBytes(state.totalBytes)}`
                    : state.transferredBytes > 0
                      ? formatBytes(state.transferredBytes)
                      : '正在准备下载...'}
                </span>
                <span className="font-medium text-ink">{progressPercent}%</span>
              </div>
            </div>
          ) : null}

          {state.status === 'ready' && hasActiveAgentTask ? (
            <div
              role="alert"
              className="mt-3 flex items-start gap-2 rounded-item border border-status-warn/30 bg-status-warn-bg px-3 py-2 text-ui-xs leading-relaxed text-status-warn-ink"
            >
              <AlertTriangle
                className="mt-0.5 h-3.5 w-3.5 shrink-0"
                aria-hidden="true"
              />
              <span>
                当前有 Agent 正在执行任务，建议等待完成或确认后安装
              </span>
            </div>
          ) : null}

          {state.status === 'error' ? (
            <p
              role="alert"
              className="mt-3 rounded-item border border-danger/25 bg-danger-bg px-3 py-2 text-ui-xs leading-relaxed text-danger"
            >
              {state.error || '下载更新失败，请检查网络后重试'}
            </p>
          ) : null}

          {state.status === 'checking' ? (
            <div className="mt-4 flex items-center justify-end">
              <button
                type="button"
                disabled={true}
                className="inline-flex cursor-not-allowed items-center gap-1.5 rounded-item px-2 py-1 text-ui-xs font-medium text-ink-muted opacity-60"
              >
                <Loader2
                  className="h-3 w-3 shrink-0 animate-spin"
                  aria-hidden="true"
                />
                <span>正在检查更新...</span>
              </button>
            </div>
          ) : null}

          {state.status === 'available' ? (
            <div className="mt-4 space-y-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleAvailablePrimaryAction}
                  className="ui-btn-primary inline-flex h-[34px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-item px-3 text-ui-xs font-semibold"
                >
                  {hasDirectDownload ? (
                    <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  ) : hasReleasePage ? (
                    <ExternalLink
                      className="h-3.5 w-3.5 shrink-0"
                      aria-hidden="true"
                    />
                  ) : (
                    <ArrowUpCircle
                      className="h-3.5 w-3.5 shrink-0"
                      aria-hidden="true"
                    />
                  )}
                  <span>{availablePrimaryLabel}</span>
                </button>
                {!isMandatory ? (
                  <button
                    type="button"
                    onClick={handleDismissClick}
                    className="ui-btn-secondary inline-flex h-[34px] shrink-0 cursor-pointer items-center justify-center rounded-item px-3 text-ui-xs font-medium"
                  >
                    稍后提醒
                  </button>
                ) : null}
              </div>
              {onCheckForUpdates ? (
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => void onCheckForUpdates()}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-item px-2 py-1 text-ui-xs font-medium text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink"
                  >
                    <RotateCw className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span>重新检查</span>
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          {state.status === 'ready' ? (
            <div className="mt-4 space-y-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleConfirmInstall}
                  className="ui-btn-primary inline-flex h-[34px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-item px-3 text-ui-xs font-semibold"
                >
                  <RotateCw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{hasActiveAgentTask ? '仍要安装' : '立即安装'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPopoverOpen(false)}
                  className="ui-btn-secondary inline-flex h-[34px] shrink-0 cursor-pointer items-center justify-center rounded-item px-3 text-ui-xs font-medium"
                >
                  稍后
                </button>
              </div>
              {onCheckForUpdates ? (
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => void onCheckForUpdates()}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-item px-2 py-1 text-ui-xs font-medium text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink"
                  >
                    <RotateCw className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span>重新检查</span>
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          {state.status === 'error' ? (
            <div className="mt-4 space-y-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void onDownload()}
                  className="ui-btn-primary inline-flex h-[34px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-item px-3 text-ui-xs font-semibold"
                >
                  <RotateCw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>重试下载</span>
                </button>
                {!isMandatory && onDismiss ? (
                  <button
                    type="button"
                    onClick={handleDismissClick}
                    className="ui-btn-secondary inline-flex h-[34px] shrink-0 cursor-pointer items-center justify-center rounded-item px-3 text-ui-xs font-medium"
                  >
                    稍后提醒
                  </button>
                ) : null}
              </div>
              {onCheckForUpdates ? (
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => void onCheckForUpdates()}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-item px-2 py-1 text-ui-xs font-medium text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink"
                  >
                    <RotateCw className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span>重新检查</span>
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
