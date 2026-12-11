import { useEffect, useMemo, useRef, useState } from 'react';
import { AgentAvatar } from '@chatbot/shared-ui';
import type { AgentSender } from '@chatbot/shared-util-domain';
import type {
  DesktopWebViewAgentState,
  DesktopWebViewDeviceChooserEvent,
  DesktopWebViewDeviceKind,
  DesktopWebViewDialogRequest,
  DesktopWebViewDownloadItemState,
  DesktopWebViewUploadNotice,
} from '@chatbot/shared-util-desktop';
import {
  AlertTriangle,
  Bot,
  Download,
  FolderOpen,
  MousePointer2,
  Usb,
  X,
} from 'lucide-react';

const DEVICE_KIND_LABELS: Readonly<Record<DesktopWebViewDeviceKind, string>> = {
  bluetooth: '蓝牙设备',
  hid: 'HID 外设',
  serial: '串口设备',
  usb: 'USB 设备',
};

function formatByteCount(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export interface NativeJsDialogOverlayProps {
  readonly dialog: DesktopWebViewDialogRequest;
  readonly onRespond: (accepted: boolean, promptValue?: string) => void;
}

export function NativeJsDialogOverlay({
  dialog,
  onRespond,
}: NativeJsDialogOverlayProps) {
  const [promptValue, setPromptValue] = useState(dialog.defaultValue);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const isAlertOnly = dialog.kind === 'alert';

  useEffect(() => {
    setPromptValue(dialog.defaultValue);
  }, [dialog.requestId, dialog.defaultValue]);

  useEffect(() => {
    if (dialog.kind === 'prompt') {
      inputRef.current?.focus();
      inputRef.current?.select();
    } else {
      dialogRef.current?.focus();
    }
  }, [dialog.requestId, dialog.kind]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.isComposing ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey
      ) {
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onRespond(isAlertOnly);
        return;
      }
      if (event.key === 'Enter') {
        const target = event.target;
        if (target instanceof Element && target.closest('button') !== null) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        onRespond(true, dialog.kind === 'prompt' ? promptValue : undefined);
      }
    };
    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [dialog.kind, isAlertOnly, onRespond, promptValue]);

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="alertdialog"
      aria-modal="true"
      aria-label={`来自 ${dialog.origin} 的网页提示`}
      data-slot="webview-native-dialog"
      className="ui-modal-backdrop absolute inset-0 z-30 flex items-center justify-center p-4 outline-none"
    >
      <div className="w-full max-w-sm rounded-card border border-line bg-surface p-4 text-left shadow-modal">
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <span className="truncate font-mono text-2xs text-ink-muted">
            {dialog.origin || '网页提示'}
          </span>
        </div>
        <p className="mb-3 max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-ui-sm text-ink">
          {dialog.message || '此网页请求确认操作'}
        </p>

        {dialog.kind === 'prompt' ? (
          <input
            ref={inputRef}
            type="text"
            aria-label="网页输入内容"
            value={promptValue}
            onChange={(event) => setPromptValue(event.target.value)}
            className="ui-input mb-3 h-8 w-full px-2.5 text-ui-xs"
          />
        ) : null}

        <div className="flex items-center justify-end gap-2">
          {!isAlertOnly ? (
            <button
              type="button"
              onClick={() => onRespond(false)}
              className="ui-btn-secondary inline-flex h-8 cursor-pointer items-center rounded-item px-3 text-ui-xs font-medium"
            >
              取消
            </button>
          ) : null}
          <button
            type="button"
            onClick={() =>
              onRespond(true, dialog.kind === 'prompt' ? promptValue : undefined)
            }
            className="ui-btn-primary inline-flex h-8 cursor-pointer items-center rounded-item px-3.5 text-ui-xs font-medium"
          >
            确定
          </button>
        </div>
      </div>
    </div>
  );
}

export interface NativeDeviceChooserOverlayProps {
  readonly chooser: DesktopWebViewDeviceChooserEvent;
  readonly onRespond: (deviceId: string | null) => void;
}

export function NativeDeviceChooserOverlay({
  chooser,
  onRespond,
}: NativeDeviceChooserOverlayProps) {
  const [selectedId, setSelectedId] = useState<string>('');
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const devices = useMemo(() => chooser.devices ?? [], [chooser.devices]);
  const kindLabel = chooser.kind ? DEVICE_KIND_LABELS[chooser.kind] : '外设';

  useEffect(() => {
    setSelectedId((prev) =>
      devices.some((device) => device.id === prev)
        ? prev
        : (devices[0]?.id ?? '')
    );
  }, [chooser.requestId, devices]);

  useEffect(() => {
    dialogRef.current?.focus();
  }, [chooser.requestId]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.isComposing ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey
      ) {
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onRespond(null);
        return;
      }
      if (event.key === 'Enter') {
        const target = event.target;
        if (
          target instanceof Element &&
          target.closest('[data-dialog-action="true"]') !== null
        ) {
          return;
        }
        if (!selectedId) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        onRespond(selectedId);
      }
    };
    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [onRespond, selectedId]);

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={`选择要连接的${kindLabel}`}
      data-slot="webview-device-chooser"
      className="ui-modal-backdrop absolute inset-0 z-30 flex items-center justify-center p-4 outline-none"
    >
      <div className="w-full max-w-sm rounded-card border border-line bg-surface p-4 text-left shadow-modal">
        <div className="mb-2 flex items-center gap-2">
          <Usb className="h-4 w-4 text-brand-violet" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-ui-sm font-semibold text-ink">
              连接{kindLabel}
            </h3>
            <p className="truncate font-mono text-2xs text-ink-muted">
              {chooser.origin || '当前网页'} 请求访问设备
            </p>
          </div>
        </div>

        <div className="mb-3 max-h-44 space-y-1 overflow-y-auto rounded-item border border-line bg-surface-muted p-1.5">
          {devices.length === 0 ? (
            <p className="px-2 py-4 text-center text-ui-xs text-ink-muted">
              暂未发现兼容的{kindLabel}
            </p>
          ) : (
            devices.map((device) => {
              const active = device.id === selectedId;
              return (
                <button
                  key={device.id}
                  type="button"
                  onClick={() => setSelectedId(device.id)}
                  className={`flex w-full cursor-pointer items-center justify-between rounded-md px-2.5 py-1.5 text-left text-ui-xs transition-colors ${
                    active
                      ? 'bg-brand-violet-soft font-medium text-brand-violet'
                      : 'text-ink hover:bg-surface-hover'
                  }`}
                >
                  <span className="truncate">{device.label}</span>
                </button>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            data-dialog-action="true"
            onClick={() => onRespond(null)}
            className="ui-btn-secondary inline-flex h-8 cursor-pointer items-center rounded-item px-3 text-ui-xs font-medium"
          >
            取消
          </button>
          <button
            type="button"
            data-dialog-action="true"
            disabled={!selectedId}
            onClick={() => onRespond(selectedId)}
            className="ui-btn-primary inline-flex h-8 cursor-pointer items-center rounded-item px-3.5 text-ui-xs font-medium disabled:cursor-not-allowed disabled:opacity-40"
          >
            配对连接
          </button>
        </div>
      </div>
    </div>
  );
}

export interface NativeUploadNoticeBannerProps {
  readonly notice: DesktopWebViewUploadNotice;
  readonly onDismiss: () => void;
}

export function NativeUploadNoticeBanner({
  notice,
  onDismiss,
}: NativeUploadNoticeBannerProps) {
  return (
    <div
      role="alert"
      data-slot="webview-upload-notice"
      className="flex shrink-0 items-center justify-between gap-2 border-b border-line-subtle bg-danger-bg px-3 py-1.5 text-2xs text-danger"
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className="truncate">{notice.reason}</span>
      </div>
      <button
        type="button"
        aria-label="关闭上传拦截提示"
        onClick={onDismiss}
        className="inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-danger/80 hover:bg-danger/10"
      >
        <X className="h-3 w-3" aria-hidden="true" />
      </button>
    </div>
  );
}

export interface NativeDownloadBarProps {
  readonly downloads: readonly DesktopWebViewDownloadItemState[];
  readonly downloadDir?: string | null;
  readonly onChooseDownloadDir?: () => void;
  readonly onRespondDownload?: (
    downloadId: string,
    action: 'allow' | 'save-as' | 'cancel'
  ) => void;
  readonly onShowDownloadedItem?: (savePath: string) => void;
  readonly onDismissItem?: (downloadId: string) => void;
}

export function NativeDownloadBar({
  downloads,
  downloadDir,
  onChooseDownloadDir,
  onRespondDownload,
  onShowDownloadedItem,
  onDismissItem,
}: NativeDownloadBarProps) {
  if (downloads.length === 0) {
    return null;
  }

  return (
    <div
      data-slot="webview-download-bar"
      className="flex shrink-0 flex-col gap-1.5 border-t border-line-subtle bg-surface px-3 py-2 text-2xs"
    >
      {downloads.map((item) => {
        const pct =
          item.totalBytes > 0
            ? Math.min(
                100,
                Math.round((item.receivedBytes / item.totalBytes) * 100)
              )
            : null;
        const awaiting = item.state === 'awaiting-approval';
        const completed = item.state === 'completed';
        const terminated =
          item.state === 'cancelled' || item.state === 'interrupted';

        return (
          <div
            key={item.downloadId}
            data-slot="webview-download-item"
            className="flex items-center justify-between gap-2 rounded-md border border-line bg-surface-muted/80 px-2.5 py-1.5"
          >
            <div className="flex min-w-0 items-center gap-2">
              {item.isExecutable && awaiting ? (
                <AlertTriangle
                  className="h-3.5 w-3.5 shrink-0 text-status-warn"
                  aria-hidden="true"
                />
              ) : (
                <Download
                  className="h-3.5 w-3.5 shrink-0 text-ink-secondary"
                  aria-hidden="true"
                />
              )}
              <div className="min-w-0">
                <div className="truncate font-medium text-ink">
                  {item.filename}
                </div>
                <div className="truncate text-ink-muted">
                  {awaiting
                    ? '可执行文件存在安全风险，是否允许下载？'
                    : completed
                      ? `已下载 · ${formatByteCount(item.receivedBytes)}`
                      : terminated
                        ? item.state === 'cancelled'
                          ? '已取消下载'
                          : '下载中断'
                        : pct !== null
                          ? `下载中 ${pct}% · ${formatByteCount(item.receivedBytes)}`
                          : `下载中 · ${formatByteCount(item.receivedBytes)}`}
                </div>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {awaiting ? (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      onRespondDownload?.(item.downloadId, 'allow')
                    }
                    className="ui-btn-primary cursor-pointer rounded px-2 py-0.5 text-2xs font-medium"
                  >
                    允许
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onRespondDownload?.(item.downloadId, 'save-as')
                    }
                    className="ui-btn-secondary cursor-pointer rounded px-2 py-0.5 text-2xs font-medium"
                  >
                    另存为
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onRespondDownload?.(item.downloadId, 'cancel')
                    }
                    className="ui-btn-danger cursor-pointer rounded px-2 py-0.5 text-2xs font-medium"
                  >
                    拒绝
                  </button>
                </>
              ) : completed ? (
                <button
                  type="button"
                  onClick={() => onShowDownloadedItem?.(item.savePath)}
                  className="ui-btn-secondary inline-flex cursor-pointer items-center gap-1 rounded px-2 py-0.5 text-2xs font-medium"
                >
                  <FolderOpen className="h-3 w-3" aria-hidden="true" />
                  打开位置
                </button>
              ) : item.state === 'progressing' ? (
                <button
                  type="button"
                  onClick={() => onRespondDownload?.(item.downloadId, 'cancel')}
                  className="ui-btn-secondary cursor-pointer rounded px-2 py-0.5 text-2xs font-medium"
                >
                  取消
                </button>
              ) : null}

              {onChooseDownloadDir ? (
                <button
                  type="button"
                  title={
                    downloadDir
                      ? `当前下载目录: ${downloadDir}`
                      : '更改下载目录'
                  }
                  onClick={onChooseDownloadDir}
                  className="cursor-pointer rounded px-1.5 py-0.5 text-2xs text-ink-muted hover:bg-surface-hover hover:text-ink"
                >
                  目录
                </button>
              ) : null}

              {!awaiting && item.state !== 'progressing' ? (
                <button
                  type="button"
                  aria-label="隐藏下载记录"
                  onClick={() => onDismissItem?.(item.downloadId)}
                  className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded text-ink-subtle hover:bg-surface-hover hover:text-ink"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export interface NativeAgentControlOverlayProps {
  readonly agentState: DesktopWebViewAgentState;
  readonly availableAgents?: readonly AgentSender[];
  readonly onTakeOver: () => void;
}

export function resolveControlAgentSender(
  agentState: DesktopWebViewAgentState,
  availableAgents?: readonly AgentSender[]
): AgentSender | null {
  const agentId = agentState.agentId?.trim() ?? '';
  const agentName = agentState.agentName?.trim() ?? '';
  if (!agentId && !agentName) {
    return null;
  }

  if (availableAgents?.length) {
    if (agentId) {
      const matchedById = availableAgents.find((agent) => agent.id === agentId);
      if (matchedById) {
        return matchedById;
      }
    }
    if (agentName) {
      const matchedByName = availableAgents.find(
        (agent) => agent.name === agentName
      );
      if (matchedByName) {
        return matchedByName;
      }
    }
  }

  return {
    kind: 'agent',
    id: agentId || 'agent-control',
    name: agentName || 'Agent',
    platform: '',
    badge: agentName || agentId || 'Agent',
    wakeState: 'thinking',
  };
}

function formatAgentControlLabel(agentState: DesktopWebViewAgentState): string {
  const owner = agentState.agentName?.trim() ?? '';
  const action = agentState.actionLabel?.trim() ?? '';
  if (owner && action) {
    return action.startsWith(owner) ? action : `${owner} · ${action}`;
  }
  if (owner) {
    return `${owner} 正在操作此页面`;
  }
  if (action) {
    return action;
  }
  return 'Agent 正在操作此页面';
}

export function NativeAgentControlOverlay({
  agentState,
  availableAgents,
  onTakeOver,
}: NativeAgentControlOverlayProps) {
  if (!agentState.active) {
    return null;
  }

  const hasCursor =
    typeof agentState.cursorX === 'number' &&
    typeof agentState.cursorY === 'number';
  const statusLabel = formatAgentControlLabel(agentState);
  const controlAgent = resolveControlAgentSender(agentState, availableAgents);

  return (
    <div
      data-slot="webview-agent-control"
      className="pointer-events-auto absolute inset-0 z-20 overflow-hidden ring-2 ring-inset ring-brand-violet/80"
    >
      {/* Top interactive status capsule + User Takeover action */}
      <div className="pointer-events-none flex justify-center p-2.5">
        <div className="pointer-events-auto inline-flex max-w-full items-center gap-2 rounded-full border border-brand-violet/30 bg-surface/95 px-3 py-1.5 text-2xs shadow-popover backdrop-blur-md">
          {controlAgent ? (
            <AgentAvatar
              sender={controlAgent}
              size="xs"
              showStatusDot={false}
            />
          ) : (
            <Bot
              className="h-3.5 w-3.5 shrink-0 animate-pulse text-brand-violet"
              aria-hidden="true"
            />
          )}
          <span className="truncate font-medium text-ink">
            {statusLabel}
          </span>
          <button
            type="button"
            onClick={onTakeOver}
            className="ui-btn-primary shrink-0 cursor-pointer rounded-full px-2.5 py-0.5 text-2xs font-medium"
          >
            暂停并接管
          </button>
        </div>
      </div>

      {/* Animated Agent cursor indicator */}
      {hasCursor ? (
        <div
          data-slot="webview-agent-cursor"
          className="pointer-events-none absolute -translate-x-1 -translate-y-1 transition-all duration-200"
          style={{
            left: `${agentState.cursorX}px`,
            top: `${agentState.cursorY}px`,
          }}
        >
          <MousePointer2
            className="h-4 w-4 fill-brand-violet text-white drop-shadow"
            aria-hidden="true"
          />
        </div>
      ) : null}
    </div>
  );
}
