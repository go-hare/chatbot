import { useEffect, useId, useMemo, useState, type FormEvent } from 'react';
import { getDesktopBridge } from '@chatbot/shared-util-desktop';
import type {
  AgentSender,
  CreateAgentInput,
  DaemonRuntimeStatus,
} from '@chatbot/shared-util-domain';
import { AgentAvatar, Modal, cn } from '@chatbot/shared-ui';
import { Check, ChevronDown, Cpu, FolderOpen, Loader2, X } from 'lucide-react';
import { toPlatformSender, type AgentPlatformOption } from './platforms';

export interface PlatformPickedStepProps {
  readonly platform: AgentPlatformOption;
  readonly groupId: string | null;
  readonly groupName: string;
  readonly runtimes: readonly DaemonRuntimeStatus[];
  readonly runtimesLoading: boolean;
  readonly submitting: boolean;
  readonly submitError: string | null;
  readonly onSubmit: (input: CreateAgentInput) => Promise<void>;
  readonly onOpenRuntimes?: () => void;
  readonly onBackToPick: () => void;
}

function formatRuntimeHostLabel(daemonId: string): string {
  const trimmed = daemonId.trim();
  if (!trimmed) {
    return '本机运行时';
  }
  if (/^daemon-/i.test(trimmed) && trimmed.length > 24) {
    const withoutPrefix = trimmed.replace(/^daemon-/i, '');
    const withoutHexSuffix = withoutPrefix.replace(/-[0-9a-f]{8,}$/i, '');
    const cleanHost = withoutHexSuffix || withoutPrefix;
    if (cleanHost.length <= 24) {
      return cleanHost;
    }
    const suffixMatch = /-([0-9a-f]{4,})$/i.exec(trimmed);
    return suffixMatch
      ? `本机运行时 (${suffixMatch[1].slice(-4)})`
      : `${cleanHost.slice(0, 21)}…`;
  }
  return trimmed;
}

function formatRuntimeOptionLabel(runtime: DaemonRuntimeStatus): string {
  const host = formatRuntimeHostLabel(runtime.daemonId);
  return `${host} · ${runtime.platform} (在线)`;
}

export function PlatformPickedStep({
  platform,
  groupId,
  groupName,
  runtimes,
  runtimesLoading,
  submitting,
  submitError,
  onSubmit,
  onOpenRuntimes,
  onBackToPick,
}: PlatformPickedStepProps) {
  const nameId = useId();
  const runtimeId = useId();
  const introId = useId();
  const instructionsId = useId();
  const modelId = useId();
  const workdirId = useId();

  const matchingOnlineRuntimes = useMemo(() => {
    const targetPlatform = platform.id.toLowerCase();
    return runtimes.filter((rt) => {
      if (!rt.online) {
        return false;
      }
      if (targetPlatform === 'custom') {
        return true;
      }
      return rt.platform.trim().toLowerCase() === targetPlatform;
    });
  }, [runtimes, platform.id]);

  const [name, setName] = useState(`${platform.badge} 助手`);
  const [selectedRuntimeId, setSelectedRuntimeId] = useState(
    () => matchingOnlineRuntimes[0]?.runtimeId ?? ''
  );
  const [runtimeTouched, setRuntimeTouched] = useState(false);
  const [intro, setIntro] = useState('');
  const [instructions, setInstructions] = useState('');
  const [model, setModel] = useState('');
  const [workdir, setWorkdir] = useState('');
  const [defaultDaemonWorkdir, setDefaultDaemonWorkdir] = useState<
    string | null
  >(null);
  const [pickingWorkdir, setPickingWorkdir] = useState(false);
  const [workdirError, setWorkdirError] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);

  const daemonBridge = getDesktopBridge().daemon;
  const canPickWorkdir = Boolean(daemonBridge?.pickWorkdir);

  useEffect(() => {
    setName(`${platform.badge} 助手`);
    setIntro('');
    setInstructions('');
    setModel('');
    setWorkdir('');
    setWorkdirError(null);
    setRuntimeTouched(false);
    setValidationError(null);
  }, [platform.id, platform.badge]);

  useEffect(() => {
    const daemon = getDesktopBridge().daemon;
    if (!daemon?.getStatus) {
      setDefaultDaemonWorkdir(null);
      return;
    }

    let active = true;
    void Promise.resolve()
      .then(() => daemon.getStatus())
      .then((daemonStatus) => {
        if (!active) {
          return;
        }
        const trimmed = daemonStatus?.workdir?.trim();
        setDefaultDaemonWorkdir(trimmed ? trimmed : null);
      })
      .catch(() => {
        if (active) {
          setDefaultDaemonWorkdir(null);
        }
      });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (runtimeTouched) {
      return;
    }
    setSelectedRuntimeId(matchingOnlineRuntimes[0]?.runtimeId ?? '');
  }, [matchingOnlineRuntimes, runtimeTouched]);

  const attachToGroup = Boolean(groupId && groupName);
  const displayError = validationError ?? submitError;

  const handlePickWorkdir = async () => {
    const daemon = getDesktopBridge().daemon;
    if (!daemon?.pickWorkdir || pickingWorkdir) {
      return;
    }
    setPickingWorkdir(true);
    setWorkdirError(null);
    try {
      const result = await daemon.pickWorkdir(
        workdir.trim() || defaultDaemonWorkdir || undefined
      );
      if (result.canceled) {
        return;
      }
      if (result.error) {
        setWorkdirError(result.error);
        return;
      }
      if (result.workdir) {
        setWorkdir(result.workdir);
        setWorkdirError(null);
      }
    } catch (err) {
      setWorkdirError(
        err instanceof Error && err.message
          ? err.message
          : '选择目录失败，请稍后重试'
      );
    } finally {
      setPickingWorkdir(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) {
      return;
    }
    const trimmedName = name.trim();
    if (!trimmedName) {
      setValidationError('请填写 Agent 名称');
      return;
    }
    setValidationError(null);
    setWorkdirError(null);

    const trimmedWorkdir = workdir.trim();
    const payload: CreateAgentInput = {
      name: trimmedName,
      platform: platform.platform,
      ...(selectedRuntimeId ? { runtimeId: selectedRuntimeId } : {}),
      ...(intro.trim() ? { intro: intro.trim() } : {}),
      ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
      ...(model.trim() ? { model: model.trim() } : {}),
      ...(trimmedWorkdir ? { workdir: trimmedWorkdir } : {}),
      ...(attachToGroup && groupId ? { groupId } : {}),
    };
    void onSubmit(payload);
  };

  return (
    <form onSubmit={handleSubmit} className="pt-2">
      <div className="flex flex-col items-center px-2 text-center">
        <AgentAvatar
          sender={toPlatformSender(platform)}
          size="lg"
          showStatusDot={false}
        />

        <Modal.Heading className="mt-3 text-[21px] font-bold leading-[1.25] tracking-[-0.015em] text-ink">
          创建 {platform.label} Agent
        </Modal.Heading>

        <p className="mt-1.5 max-w-[400px] text-balance text-ui-sm leading-relaxed text-ink-secondary">
          绑定到在线运行时后，即可在任意群聊或单聊中直接 @ 它执行任务
        </p>
      </div>

      <div className="mt-5 space-y-3.5 text-left">
        <div className="flex flex-col gap-1.5">
          <label
            htmlFor={nameId}
            className="text-ui-sm font-semibold text-ink"
          >
            Agent 名称 <span className="text-danger">*</span>
          </label>
          <input
            id={nameId}
            type="text"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              if (validationError) {
                setValidationError(null);
              }
            }}
            placeholder={`例如：${platform.badge} 前端评审`}
            className="ui-input w-full px-3.5 py-2.5 text-ui-base placeholder:text-ink-subtle"
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <label
            htmlFor={runtimeId}
            className="text-ui-sm font-semibold text-ink"
          >
            绑定运行时
          </label>
          {runtimesLoading ? (
            <div className="ui-card-muted flex items-center gap-2 px-3.5 py-2.5 text-ui-sm text-ink-muted">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>正在检测在线运行时…</span>
            </div>
          ) : matchingOnlineRuntimes.length > 0 ? (
            <div className="relative">
              <select
                id={runtimeId}
                value={selectedRuntimeId}
                onChange={(event) => {
                  setRuntimeTouched(true);
                  setSelectedRuntimeId(event.target.value);
                }}
                className="ui-input w-full cursor-pointer appearance-none truncate py-2.5 pr-9 pl-3.5 text-ui-base text-ink"
              >
                {matchingOnlineRuntimes.map((runtime) => (
                  <option key={runtime.runtimeId} value={runtime.runtimeId}>
                    {formatRuntimeOptionLabel(runtime)}
                  </option>
                ))}
                <option value="">暂不绑定（离线创建）</option>
              </select>
              <ChevronDown
                className="pointer-events-none absolute top-1/2 right-3 h-4 w-4 -translate-y-1/2 text-ink-muted"
                aria-hidden="true"
              />
            </div>
          ) : (
            <div
              role="note"
              className="ui-card-muted space-y-2.5 border border-line px-3.5 py-3"
            >
              <div className="flex items-start gap-2.5">
                <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-surface text-ink-muted">
                  <Cpu className="h-3.5 w-3.5" aria-hidden="true" />
                </span>
                <p className="text-ui-xs leading-relaxed text-ink-secondary">
                  当前没有在线的 {platform.label}{' '}
                  运行时，可先创建稍后绑定，或前往接入运行时。
                </p>
              </div>
              {onOpenRuntimes ? (
                <button
                  type="button"
                  onClick={onOpenRuntimes}
                  className="inline-flex cursor-pointer items-center rounded-chip bg-surface px-3 py-1.5 text-ui-xs font-semibold text-ink ring-1 ring-line transition-colors hover:bg-surface-hover"
                >
                  去偏好设置 → 运行时 接入
                </button>
              ) : null}
            </div>
          )}
        </div>

        <div className="flex flex-col gap-1.5">
          <label
            htmlFor={introId}
            className="text-ui-sm font-semibold text-ink"
          >
            角色简介{' '}
            <span className="font-normal text-ink-muted">（可选）</span>
          </label>
          <input
            id={introId}
            type="text"
            value={intro}
            onChange={(event) => setIntro(event.target.value)}
            placeholder="例如：专注前端性能优化与代码审查"
            className="ui-input w-full px-3.5 py-2.5 text-ui-base placeholder:text-ink-subtle"
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <label
            htmlFor={instructionsId}
            className="text-ui-sm font-semibold text-ink"
          >
            系统指令（Instructions）{' '}
            <span className="font-normal text-ink-muted">（可选）</span>
          </label>
          <textarea
            id={instructionsId}
            rows={3}
            value={instructions}
            onChange={(event) => setInstructions(event.target.value)}
            placeholder="给这个 Agent 设定专属角色、风格或工作流约束（留空则使用默认行为）"
            className="ui-input w-full resize-none px-3.5 py-2.5 text-ui-base placeholder:text-ink-subtle"
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <label
            htmlFor={modelId}
            className="text-ui-sm font-semibold text-ink"
          >
            模型覆写{' '}
            <span className="font-normal text-ink-muted">（可选）</span>
          </label>
          <input
            id={modelId}
            type="text"
            value={model}
            onChange={(event) => setModel(event.target.value)}
            placeholder="留空则使用本机 CLI 默认模型"
            className="ui-input w-full px-3.5 py-2.5 text-ui-base placeholder:text-ink-subtle"
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <label
            htmlFor={workdirId}
            className="text-ui-sm font-semibold text-ink"
          >
            执行目录
            <span className="font-normal text-ink-muted">（可选）</span>
          </label>
          <div className="flex items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <input
                id={workdirId}
                type="text"
                value={workdir}
                onChange={(event) => {
                  setWorkdir(event.target.value);
                  if (workdirError) {
                    setWorkdirError(null);
                  }
                }}
                placeholder={
                  defaultDaemonWorkdir
                    ? `默认：${defaultDaemonWorkdir}`
                    : '留空则使用本机 Daemon 默认工作目录'
                }
                className={cn(
                  'ui-input w-full py-2.5 pl-3 font-mono text-ui-xs placeholder:font-sans placeholder:text-ink-subtle',
                  workdir ? 'pr-8' : 'pr-3'
                )}
              />
              {workdir ? (
                <button
                  type="button"
                  aria-label="清除执行目录"
                  onClick={() => {
                    setWorkdir('');
                    setWorkdirError(null);
                  }}
                  className="absolute top-1/2 right-2 inline-flex h-5 w-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              ) : null}
            </div>
            {canPickWorkdir ? (
              <button
                type="button"
                disabled={pickingWorkdir}
                onClick={() => {
                  void handlePickWorkdir();
                }}
                className="ui-btn-secondary inline-flex h-[38px] shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-control px-3 text-ui-xs font-medium disabled:cursor-not-allowed disabled:opacity-60"
              >
                <FolderOpen
                  className="h-3.5 w-3.5 shrink-0"
                  aria-hidden="true"
                />
                <span>{pickingWorkdir ? '选择中…' : '选择目录'}</span>
              </button>
            ) : null}
          </div>
          {workdirError ? (
            <p
              role="alert"
              className="rounded-item border border-danger/20 bg-danger-bg px-3 py-1.5 text-ui-xs font-medium text-danger"
            >
              {workdirError}
            </p>
          ) : null}
          <p className="text-2xs text-ink-muted">
            绑定后，该 Agent 在单聊/群聊为你执行时默认进入此目录（看板任务可单独覆盖）。
          </p>
        </div>
      </div>

      {displayError ? (
        <div
          role="alert"
          className="mt-3.5 rounded-item bg-danger-bg px-3.5 py-2.5 text-ui-sm font-medium text-danger"
        >
          {displayError}
        </div>
      ) : null}

      <button
        type="submit"
        disabled={submitting}
        className="ui-btn-primary mt-5 flex h-[48px] w-full cursor-pointer items-center justify-center gap-2 rounded-full px-5 text-[15px] font-semibold disabled:cursor-not-allowed disabled:opacity-60"
      >
        {submitting ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            <span>创建中…</span>
          </>
        ) : (
          <span>{attachToGroup ? '创建并加入群聊' : '创建 Agent'}</span>
        )}
      </button>

      <div className="mt-3.5 text-center text-ui text-ink-subtle">
        <span>选错了？</span>
        <button
          type="button"
          onClick={onBackToPick}
          className="ml-1 cursor-pointer font-medium text-ink-secondary underline underline-offset-4 transition-colors hover:text-ink"
        >
          换一个平台
        </button>
      </div>
    </form>
  );
}

export interface PlatformDoneStepProps {
  readonly agent: AgentSender;
  readonly groupName: string;
  readonly joinedGroup: boolean;
  readonly onClose: () => void;
  readonly onConnectAnother: () => void;
}

export function PlatformDoneStep({
  agent,
  groupName,
  joinedGroup,
  onClose,
  onConnectAnother,
}: PlatformDoneStepProps) {
  const isOnline = agent.wakeState === 'online';

  return (
    <div className="flex flex-col items-center pt-5 text-center">
      <div className="relative inline-flex">
        <AgentAvatar sender={agent} size="xl" showStatusDot={false} />
        <span
          aria-hidden="true"
          className={cn(
            'absolute -right-1 -bottom-1 flex h-6 w-6 items-center justify-center rounded-full text-white ring-2 ring-surface',
            isOnline ? 'bg-status-online' : 'bg-ink-subtle'
          )}
        >
          <Check className="h-3.5 w-3.5 stroke-[2.75]" />
        </span>
      </div>

      <Modal.Heading className="mt-4 text-[22px] font-bold tracking-[-0.015em] text-ink">
        {agent.name} 已创建！
      </Modal.Heading>

      <span
        data-testid="created-agent-status-pill"
        className={cn(
          'mt-2 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-ui-xs font-semibold',
          isOnline
            ? 'bg-status-online-bg text-status-online-ink'
            : 'bg-surface-muted text-ink-muted'
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            'h-2 w-2 rounded-full',
            isOnline ? 'bg-status-online' : 'bg-ink-subtle/60'
          )}
        />
        <span>{isOnline ? '在线' : '离线'}</span>
      </span>

      <p className="mt-2.5 max-w-[340px] text-ui-base leading-relaxed text-ink-secondary">
        {joinedGroup && groupName
          ? isOnline
            ? `已绑定在线运行时并加入「${groupName}」，现在可以直接用 @${agent.name} 召唤它协作。`
            : `已加入「${groupName}」，当前为离线状态。前往「偏好设置 → 运行时」连接后即可唤醒。`
          : isOnline
            ? `已绑定在线运行时，现在可以在任意群聊或单聊中用 @${agent.name} 召唤它协作。`
            : `当前为离线状态，前往「偏好设置 → 运行时」连接本机运行时后即可绑定启用。`}
      </p>

      <button
        type="button"
        onClick={onClose}
        className="ui-btn-primary mt-6 flex h-[50px] w-full cursor-pointer items-center justify-center rounded-full text-[16px] font-semibold"
      >
        开始对话
      </button>

      <button
        type="button"
        onClick={onConnectAnother}
        className="mt-3.5 cursor-pointer text-ui-md font-medium text-ink-secondary underline underline-offset-4 transition-colors hover:text-ink"
      >
        再创建一个 Agent
      </button>
    </div>
  );
}
