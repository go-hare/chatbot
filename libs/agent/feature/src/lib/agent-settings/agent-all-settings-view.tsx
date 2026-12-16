import { useEffect, useMemo, useRef, useState } from 'react';
import { useAgentStore } from '@chatbot/agent-data-access';
import { getDesktopBridge } from '@chatbot/shared-util-desktop';
import type {
  AgentPermissionMode,
  AgentSender,
  AgentToolDetailsVisibility,
  ConversationStarter,
  DaemonRuntimeStatus,
} from '@chatbot/shared-util-domain';
import { AgentAvatar, Modal, cn } from '@chatbot/shared-ui';
import {
  Archive,
  ArrowLeft,
  Check,
  ChevronDown,
  Cpu,
  FolderOpen,
  Loader2,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';

const THINKING_LEVEL_OPTIONS: readonly {
  readonly value: string;
  readonly label: string;
}[] = [
  { value: '', label: '默认' },
  { value: 'low', label: 'low' },
  { value: 'medium', label: 'medium' },
  { value: 'high', label: 'high' },
  { value: 'xhigh', label: 'xhigh' },
  { value: 'max', label: 'max' },
];

interface EnvRow {
  readonly id: number;
  readonly key: string;
  readonly value: string;
}

interface StatusNotice {
  readonly kind: 'success' | 'error';
  readonly message: string;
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

export function parseCustomArgsInput(raw: string): string[] {
  const args: string[] = [];
  let current = '';
  let inToken = false;
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
        continue;
      }
      if (quote === '"' && ch === '\\' && i + 1 < raw.length) {
        const next = raw[i + 1];
        if (next === '"' || next === '\\') {
          current += next;
          i += 1;
          continue;
        }
      }
      current += ch;
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
      continue;
    }

    if (ch === '\\' && i + 1 < raw.length) {
      current += raw[i + 1];
      inToken = true;
      i += 1;
      continue;
    }

    if (/\s/.test(ch)) {
      if (inToken) {
        args.push(current);
        current = '';
        inToken = false;
      }
      continue;
    }

    current += ch;
    inToken = true;
  }

  if (inToken) {
    args.push(current);
  }
  return args;
}

export function formatCustomArgsInput(args?: readonly string[]): string {
  if (!args || args.length === 0) {
    return '';
  }
  return args
    .map((arg) => {
      if (/[\s"']/.test(arg)) {
        return `"${arg.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
      }
      return arg;
    })
    .join(' ');
}

export interface AgentAllSettingsViewProps {
  readonly initialAgent: AgentSender;
  readonly ownAgents: readonly AgentSender[];
  readonly onBack: () => void;
  readonly onOpenRuntimes?: () => void;
}

export function AgentAllSettingsView({
  initialAgent,
  ownAgents,
  onBack,
  onOpenRuntimes,
}: AgentAllSettingsViewProps) {
  const updateAgentConfig = useAgentStore((s) => s.updateAgentConfig);
  const getAgentEnv = useAgentStore((s) => s.getAgentEnv);
  const putAgentEnv = useAgentStore((s) => s.putAgentEnv);
  const loadAvailableRuntimes = useAgentStore((s) => s.loadAvailableRuntimes);

  const switcherAgents = useMemo(() => {
    if (ownAgents.some((a) => a.id === initialAgent.id)) {
      return ownAgents;
    }
    return [initialAgent, ...ownAgents];
  }, [ownAgents, initialAgent]);

  const [selectedAgentId, setSelectedAgentId] = useState(initialAgent.id);

  useEffect(() => {
    setSelectedAgentId(initialAgent.id);
  }, [initialAgent.id]);

  const activeAgent =
    switcherAgents.find((a) => a.id === selectedAgentId) ?? initialAgent;
  const activeAgentRef = useRef(activeAgent);
  activeAgentRef.current = activeAgent;

  const [instructions, setInstructions] = useState(
    () => activeAgent.instructions ?? ''
  );
  const [starters, setStarters] = useState<ConversationStarter[]>(() =>
    (activeAgent.conversationStarters ?? [])
      .slice(0, 3)
      .map((s) => ({ ...s }))
  );
  const [model, setModel] = useState(() => activeAgent.model ?? '');
  const [runtimeId, setRuntimeId] = useState(() => activeAgent.runtimeId ?? '');
  const [availableRuntimes, setAvailableRuntimes] = useState<
    readonly DaemonRuntimeStatus[]
  >([]);
  const [runtimesLoading, setRuntimesLoading] = useState(false);
  const [thinkingLevel, setThinkingLevel] = useState(
    () => activeAgent.thinkingLevel ?? ''
  );
  const [workdir, setWorkdir] = useState(() => activeAgent.workdir ?? '');
  const [defaultDaemonWorkdir, setDefaultDaemonWorkdir] = useState<
    string | null
  >(null);
  const [pickingWorkdir, setPickingWorkdir] = useState(false);
  const [workdirError, setWorkdirError] = useState<string | null>(null);
  const [maxConcurrentTasks, setMaxConcurrentTasks] = useState<number>(
    () => activeAgent.maxConcurrentTasks ?? 20
  );
  const [customArgsText, setCustomArgsText] = useState(() =>
    formatCustomArgsInput(activeAgent.customArgs)
  );
  const [mcpConfigJson, setMcpConfigJson] = useState(
    () => activeAgent.mcpConfigJson ?? ''
  );
  const [mcpConfigDirty, setMcpConfigDirty] = useState(false);
  const isMcpConfigRedacted = Boolean(
    activeAgent.mcpConfigRedacted && !activeAgent.mcpConfigJson
  );
  const [permissionMode, setPermissionMode] = useState<AgentPermissionMode>(
    () => activeAgent.permissionMode ?? 'public_to'
  );
  const [toolDetailsVisibility, setToolDetailsVisibility] =
    useState<AgentToolDetailsVisibility>(
      () => activeAgent.toolDetailsVisibility ?? 'everyone'
    );
  const [isArchived, setIsArchived] = useState(() =>
    Boolean(activeAgent.archivedAt)
  );

  const [envRows, setEnvRows] = useState<EnvRow[]>([]);
  const [envCounter, setEnvCounter] = useState(1);
  const [envSaving, setEnvSaving] = useState(false);
  const [envStatus, setEnvStatus] = useState<StatusNotice | null>(null);

  const [saving, setSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState<StatusNotice | null>(null);

  const daemonBridge = getDesktopBridge().daemon;
  const canPickWorkdir = Boolean(daemonBridge?.pickWorkdir);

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
    let active = true;
    setRuntimesLoading(true);
    void loadAvailableRuntimes()
      .then((list) => {
        if (active) {
          setAvailableRuntimes(list);
        }
      })
      .catch(() => {
        if (active) {
          setAvailableRuntimes([]);
        }
      })
      .finally(() => {
        if (active) {
          setRuntimesLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [loadAvailableRuntimes]);

  const matchingOnlineRuntimes = useMemo(() => {
    const targetPlatform = activeAgent.platform.trim().toLowerCase();
    return availableRuntimes.filter((rt) => {
      if (!rt.online) {
        return false;
      }
      if (!targetPlatform || targetPlatform === 'custom' || targetPlatform === 'other') {
        return true;
      }
      return rt.platform.trim().toLowerCase() === targetPlatform;
    });
  }, [availableRuntimes, activeAgent.platform]);

  useEffect(() => {
    const target = activeAgentRef.current;
    setInstructions(target.instructions ?? '');
    setStarters(
      (target.conversationStarters ?? []).slice(0, 3).map((s) => ({ ...s }))
    );
    setModel(target.model ?? '');
    setRuntimeId(target.runtimeId ?? '');
    setThinkingLevel(target.thinkingLevel ?? '');
    setWorkdir(target.workdir ?? '');
    setWorkdirError(null);
    setMaxConcurrentTasks(target.maxConcurrentTasks ?? 20);
    setCustomArgsText(formatCustomArgsInput(target.customArgs));
    setMcpConfigJson(target.mcpConfigJson ?? '');
    setMcpConfigDirty(false);
    setPermissionMode(target.permissionMode ?? 'public_to');
    setToolDetailsVisibility(target.toolDetailsVisibility ?? 'everyone');
    setIsArchived(Boolean(target.archivedAt));
    setSaveStatus(null);
    setEnvStatus(null);

    let cancelled = false;
    void getAgentEnv(activeAgent.id)
      .then((envMap) => {
        if (cancelled) {
          return;
        }
        const entries = Object.entries(envMap);
        setEnvRows(
          entries.map(([key, value], idx) => ({
            id: idx + 1,
            key,
            value,
          }))
        );
        setEnvCounter(entries.length + 1);
      })
      .catch(() => {
        if (!cancelled) {
          setEnvRows([]);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeAgent.id, getAgentEnv]);

  const handleAddStarter = () => {
    if (starters.length >= 3) {
      return;
    }
    setStarters((prev) => [...prev, { label: '', prompt: '' }]);
  };

  const handleUpdateStarter = (
    index: number,
    field: 'label' | 'prompt',
    value: string
  ) => {
    setStarters((prev) =>
      prev.map((item, idx) =>
        idx === index ? { ...item, [field]: value } : item
      )
    );
  };

  const handleRemoveStarter = (index: number) => {
    setStarters((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleAddEnvRow = () => {
    setEnvRows((prev) => [...prev, { id: envCounter, key: '', value: '' }]);
    setEnvCounter((prev) => prev + 1);
  };

  const handleSaveEnv = async () => {
    if (envSaving) {
      return;
    }
    setEnvSaving(true);
    setEnvStatus(null);
    try {
      const payload: Record<string, string> = {};
      for (const row of envRows) {
        const key = row.key.trim();
        if (key) {
          payload[key] = row.value;
        }
      }
      await putAgentEnv(activeAgent.id, payload);
      setEnvStatus({
        kind: 'success',
        message: `已保存 ${Object.keys(payload).length} 项环境变量`,
      });
    } catch (err) {
      setEnvStatus({
        kind: 'error',
        message:
          err instanceof Error && err.message
            ? err.message
            : '环境变量保存失败',
      });
    } finally {
      setEnvSaving(false);
    }
  };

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

  const handleSaveConfig = async () => {
    if (saving) {
      return;
    }
    setSaving(true);
    setSaveStatus(null);
    setWorkdirError(null);
    try {
      const cleanedStarters = starters
        .map((s) => ({ label: s.label.trim(), prompt: s.prompt.trim() }))
        .filter((s) => s.label.length > 0 || s.prompt.length > 0);
      const parsedArgs = parseCustomArgsInput(customArgsText);
      const shouldOmitMcpConfig = isMcpConfigRedacted && !mcpConfigDirty;

      await updateAgentConfig(activeAgent.id, {
        instructions: instructions.trim(),
        conversationStarters: cleanedStarters,
        runtimeId: runtimeId.trim(),
        model: model.trim(),
        thinkingLevel,
        workdir: workdir.trim(),
        maxConcurrentTasks: Math.max(1, Math.min(20, maxConcurrentTasks || 1)),
        customArgs: parsedArgs,
        ...(shouldOmitMcpConfig ? {} : { mcpConfigJson: mcpConfigJson.trim() }),
        permissionMode,
        toolDetailsVisibility,
        archived: isArchived,
      });
      setSaveStatus({
        kind: 'success',
        message: `已保存 ${activeAgent.name} 的配置`,
      });
    } catch (err) {
      setSaveStatus({
        kind: 'error',
        message:
          err instanceof Error && err.message
            ? err.message
            : '保存配置失败，请重试',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleToggleArchive = async () => {
    const nextArchived = !isArchived;
    setIsArchived(nextArchived);
    try {
      await updateAgentConfig(activeAgent.id, { archived: nextArchived });
      setSaveStatus({
        kind: 'success',
        message: nextArchived
          ? `已归档 ${activeAgent.name}`
          : `已恢复 ${activeAgent.name}`,
      });
    } catch (err) {
      setIsArchived(!nextArchived);
      setSaveStatus({
        kind: 'error',
        message:
          err instanceof Error && err.message
            ? err.message
            : '更新归档状态失败',
      });
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 pr-9">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-surface-subtle px-2.5 py-1 text-ui-xs font-semibold text-ink transition-colors hover:bg-surface-hover"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>返回</span>
        </button>
        <Modal.Heading className="truncate text-[17px] font-bold tracking-[-0.015em] text-ink">
          我的全部 Agent 设置
        </Modal.Heading>
      </div>

      <div
        role="tablist"
        aria-label="选择要配置的 Agent"
        className="flex items-center gap-1.5 overflow-x-auto pb-1"
      >
        {switcherAgents.map((item) => {
          const isSelected = item.id === activeAgent.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-label={item.name}
              aria-selected={isSelected}
              onClick={() => setSelectedAgentId(item.id)}
              className={cn(
                'inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1.5 text-ui-xs font-semibold transition-colors',
                isSelected
                  ? 'border-line-ink bg-surface-inverse text-surface'
                  : 'border-line bg-surface-muted text-ink-secondary hover:bg-surface-hover hover:text-ink'
              )}
            >
              <span aria-hidden="true" className="inline-flex">
                <AgentAvatar sender={item} size="xs" showStatusDot={false} />
              </span>
              <span>{item.name}</span>
            </button>
          );
        })}
      </div>

      {/* 1. 指令与开场白 */}
      <section className="space-y-2.5 rounded-bubble border border-line bg-surface p-4">
        <h3 className="text-ui-md font-bold text-ink">指令与开场白</h3>

        <div>
          <label
            htmlFor="agent-cfg-instructions"
            className="mb-1 block text-ui-xs font-semibold text-ink-secondary"
          >
            系统指令
          </label>
          <textarea
            id="agent-cfg-instructions"
            rows={3}
            value={instructions}
            onChange={(event) => setInstructions(event.target.value)}
            placeholder="为该 Agent 编写默认职责、输出风格与边界约束…"
            className="ui-input w-full px-3 py-2 text-ui-sm leading-relaxed"
          />
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-ui-xs font-semibold text-ink-secondary">
              开场白建议（最多 3 条）
            </span>
            {starters.length < 3 ? (
              <button
                type="button"
                onClick={handleAddStarter}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-surface-subtle px-2.5 py-1 text-2xs font-semibold text-ink hover:bg-surface-hover"
              >
                <Plus className="h-3 w-3" />
                <span>添加开场白</span>
              </button>
            ) : null}
          </div>

          {starters.length === 0 ? (
            <p className="text-ui-xs text-ink-subtle">
              暂无开场白，添加后可在新会话中一键引导触发。
            </p>
          ) : (
            <div className="space-y-2">
              {starters.map((starter, index) => (
                <div
                  key={index}
                  className="flex items-start gap-2 rounded-item bg-surface-muted p-2"
                >
                  <div className="flex-1 space-y-1.5">
                    <input
                      type="text"
                      aria-label={`开场白标题 ${index + 1}`}
                      placeholder="短标签（如 架构审查）"
                      value={starter.label}
                      onChange={(event) =>
                        handleUpdateStarter(index, 'label', event.target.value)
                      }
                      className="ui-input h-8 w-full px-2.5 text-ui-xs"
                    />
                    <input
                      type="text"
                      aria-label={`开场白提示词 ${index + 1}`}
                      placeholder="完整提示词内容…"
                      value={starter.prompt}
                      onChange={(event) =>
                        handleUpdateStarter(index, 'prompt', event.target.value)
                      }
                      className="ui-input h-8 w-full px-2.5 text-ui-xs"
                    />
                  </div>
                  <button
                    type="button"
                    aria-label={`删除开场白 ${index + 1}`}
                    onClick={() => handleRemoveStarter(index)}
                    className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-ink-muted hover:bg-danger-bg hover:text-danger"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* 2. 模型与执行 */}
      <section className="space-y-3 rounded-bubble border border-line bg-surface p-4">
        <h3 className="text-ui-md font-bold text-ink">模型与执行</h3>

        <div className="space-y-1.5">
          <label
            htmlFor="agent-cfg-runtime"
            className="block text-ui-xs font-semibold text-ink-secondary"
          >
            绑定运行时
          </label>
          {runtimesLoading ? (
            <div className="ui-card-muted flex items-center gap-2 px-3 py-2 text-ui-xs text-ink-muted">
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              <span>正在检测在线运行时…</span>
            </div>
          ) : (
            <>
              <div className="relative">
                <select
                  id="agent-cfg-runtime"
                  value={runtimeId}
                  onChange={(event) => setRuntimeId(event.target.value)}
                  className="ui-input h-9 w-full cursor-pointer appearance-none truncate pr-8 pl-3 text-ui-sm"
                >
                  {matchingOnlineRuntimes.map((runtime) => (
                    <option key={runtime.runtimeId} value={runtime.runtimeId}>
                      {formatRuntimeOptionLabel(runtime)}
                    </option>
                  ))}
                  {runtimeId &&
                  !matchingOnlineRuntimes.some(
                    (rt) => rt.runtimeId === runtimeId
                  ) ? (
                    <option value={runtimeId}>
                      {`当前已绑定 (${runtimeId}) · 离线`}
                    </option>
                  ) : null}
                  <option value="">暂不绑定（离线）</option>
                </select>
                <ChevronDown
                  className="pointer-events-none absolute top-1/2 right-2.5 h-4 w-4 -translate-y-1/2 text-ink-muted"
                  aria-hidden="true"
                />
              </div>
              {matchingOnlineRuntimes.length === 0 ? (
                <div
                  role="note"
                  className="ui-card-muted flex flex-wrap items-center justify-between gap-2 border border-line px-3 py-2"
                >
                  <div className="flex items-center gap-2 text-2xs text-ink-secondary">
                    <Cpu className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
                    <span>
                      当前没有在线的 {activeAgent.platform} 运行时，请先启动本地守护进程。
                    </span>
                  </div>
                  {onOpenRuntimes ? (
                    <button
                      type="button"
                      onClick={onOpenRuntimes}
                      className="inline-flex shrink-0 cursor-pointer items-center rounded-chip bg-surface px-2.5 py-1 text-2xs font-semibold text-ink ring-1 ring-line transition-colors hover:bg-surface-hover"
                    >
                      去偏好设置 → 运行时 接入
                    </button>
                  ) : null}
                </div>
              ) : null}
            </>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label
              htmlFor="agent-cfg-model"
              className="mb-1 block text-ui-xs font-semibold text-ink-secondary"
            >
              模型
            </label>
            <input
              id="agent-cfg-model"
              type="text"
              value={model}
              onChange={(event) => setModel(event.target.value)}
              placeholder="如 claude-opus-4-6"
              className="ui-input h-9 w-full px-3 text-ui-sm"
            />
          </div>

          <div>
            <label
              htmlFor="agent-cfg-thinking"
              className="mb-1 block text-ui-xs font-semibold text-ink-secondary"
            >
              思考深度
            </label>
            <div className="relative">
              <select
                id="agent-cfg-thinking"
                value={thinkingLevel}
                onChange={(event) => setThinkingLevel(event.target.value)}
                className="ui-input h-9 w-full cursor-pointer appearance-none truncate pr-8 pl-3 text-ui-sm"
              >
                {THINKING_LEVEL_OPTIONS.map((opt) => (
                  <option key={opt.value || 'default'} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <ChevronDown
                className="pointer-events-none absolute top-1/2 right-2.5 h-4 w-4 -translate-y-1/2 text-ink-muted"
                aria-hidden="true"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="agent-cfg-concurrency"
              className="mb-1 block text-ui-xs font-semibold text-ink-secondary"
            >
              最大并发任务
            </label>
            <input
              id="agent-cfg-concurrency"
              type="number"
              min={1}
              max={20}
              value={maxConcurrentTasks}
              onChange={(event) =>
                setMaxConcurrentTasks(Number(event.target.value) || 1)
              }
              className="ui-input h-9 w-full px-3 text-ui-sm"
            />
          </div>

          <div>
            <label
              htmlFor="agent-cfg-args"
              className="mb-1 block text-ui-xs font-semibold text-ink-secondary"
            >
              自定义参数
            </label>
            <input
              id="agent-cfg-args"
              type="text"
              value={customArgsText}
              onChange={(event) => setCustomArgsText(event.target.value)}
              placeholder="--verbose --max-turns=8"
              className="ui-input h-9 w-full px-3 font-mono text-ui-xs"
            />
          </div>

          <div className="space-y-1.5 sm:col-span-2">
            <label
              htmlFor="agent-cfg-workdir"
              className="block text-ui-xs font-semibold text-ink-secondary"
            >
              执行目录（可选）
            </label>
            <div className="flex items-center gap-2">
              <div className="relative min-w-0 flex-1">
                <input
                  id="agent-cfg-workdir"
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
                    'ui-input h-9 w-full pl-3 font-mono text-ui-xs placeholder:font-sans placeholder:text-ink-subtle',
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
                  className="ui-btn-secondary inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-control px-3 text-ui-xs font-medium disabled:cursor-not-allowed disabled:opacity-60"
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
      </section>

      {/* 3. 环境变量（仅归属人） */}
      <section className="space-y-2.5 rounded-bubble border border-line bg-surface p-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-ui-md font-bold text-ink">
              环境变量（仅归属人）
            </h3>
            <p className="text-2xs text-ink-muted">
              仅归属人可见并注入该 Agent 运行时，不向其他成员展示。
            </p>
          </div>
          <button
            type="button"
            onClick={handleAddEnvRow}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full bg-surface-subtle px-2.5 py-1 text-2xs font-semibold text-ink hover:bg-surface-hover"
          >
            <Plus className="h-3 w-3" />
            <span>新增变量</span>
          </button>
        </div>

        {envRows.length === 0 ? (
          <p className="text-ui-xs text-ink-subtle">暂无自定义环境变量</p>
        ) : (
          <div className="space-y-1.5">
            {envRows.map((row) => (
              <div key={row.id} className="flex items-center gap-1.5">
                <input
                  type="text"
                  aria-label="环境变量名"
                  placeholder="KEY"
                  value={row.key}
                  onChange={(event) =>
                    setEnvRows((prev) =>
                      prev.map((item) =>
                        item.id === row.id
                          ? { ...item, key: event.target.value }
                          : item
                      )
                    )
                  }
                  className="ui-input h-8 w-[42%] px-2.5 font-mono text-ui-xs"
                />
                <input
                  type="text"
                  aria-label="环境变量值"
                  placeholder="VALUE"
                  value={row.value}
                  onChange={(event) =>
                    setEnvRows((prev) =>
                      prev.map((item) =>
                        item.id === row.id
                          ? { ...item, value: event.target.value }
                          : item
                      )
                    )
                  }
                  className="ui-input h-8 flex-1 px-2.5 font-mono text-ui-xs"
                />
                <button
                  type="button"
                  aria-label={`删除环境变量 ${row.key || row.id}`}
                  onClick={() =>
                    setEnvRows((prev) =>
                      prev.filter((item) => item.id !== row.id)
                    )
                  }
                  className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-ink-muted hover:bg-danger-bg hover:text-danger"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="flex items-center justify-between gap-2 pt-1">
          {envStatus ? (
            <span
              role={envStatus.kind === 'error' ? 'alert' : 'status'}
              className={cn(
                'rounded-chip px-2 py-0.5 text-2xs font-medium',
                envStatus.kind === 'error'
                  ? 'bg-danger-bg text-danger'
                  : 'bg-status-online-bg text-status-online-ink'
              )}
            >
              {envStatus.message}
            </span>
          ) : (
            <span />
          )}
          <button
            type="button"
            disabled={envSaving}
            onClick={() => void handleSaveEnv()}
            className="ui-btn-secondary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-3.5 text-ui-xs font-semibold disabled:opacity-60"
          >
            {envSaving ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
            <span>保存环境变量</span>
          </button>
        </div>
      </section>

      {/* 4. MCP 配置 */}
      <section className="space-y-2 rounded-bubble border border-line bg-surface p-4">
        <label
          htmlFor="agent-cfg-mcp"
          className="block text-ui-md font-bold text-ink"
        >
          MCP 配置
        </label>
        <textarea
          id="agent-cfg-mcp"
          rows={3}
          value={mcpConfigJson}
          onChange={(event) => {
            setMcpConfigJson(event.target.value);
            setMcpConfigDirty(true);
          }}
          placeholder={
            isMcpConfigRedacted
              ? '已保存 MCP 配置（脱敏隐藏）；不修改将保持原配置，输入新 JSON 将覆盖'
              : '{"mcpServers": {"github": {"command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"]}}}'
          }
          className="ui-input w-full px-3 py-2 font-mono text-ui-xs leading-relaxed"
        />
        {isMcpConfigRedacted && !mcpConfigDirty ? (
          <p className="text-2xs text-ink-muted">
            已保存 MCP 配置（脱敏隐藏）；不修改将保持原配置，输入新 JSON 将覆盖
          </p>
        ) : null}
      </section>

      {/* 5. 权限与隐私 */}
      <section className="space-y-3 rounded-bubble border border-line bg-surface p-4">
        <h3 className="text-ui-md font-bold text-ink">权限与隐私</h3>

        <div>
          <div className="mb-1.5 text-ui-xs font-semibold text-ink-secondary">
            谁可以触发此 Agent
          </div>
          <div className="grid grid-cols-2 gap-1.5 rounded-item bg-surface-muted p-1">
            <button
              type="button"
              aria-pressed={permissionMode === 'private'}
              onClick={() => setPermissionMode('private')}
              className={cn(
                'cursor-pointer rounded-chip px-3 py-1.5 text-ui-xs font-semibold transition-colors',
                permissionMode === 'private'
                  ? 'bg-surface text-ink shadow-card'
                  : 'text-ink-muted hover:text-ink'
              )}
            >
              仅自己可触发
            </button>
            <button
              type="button"
              aria-pressed={permissionMode === 'public_to'}
              onClick={() => setPermissionMode('public_to')}
              className={cn(
                'cursor-pointer rounded-chip px-3 py-1.5 text-ui-xs font-semibold transition-colors',
                permissionMode === 'public_to'
                  ? 'bg-surface text-ink shadow-card'
                  : 'text-ink-muted hover:text-ink'
              )}
            >
              全组织可触发
            </button>
          </div>
        </div>

        <div>
          <div className="mb-1.5 text-ui-xs font-semibold text-ink-secondary">
            工具调用明细可见性
          </div>
          <div className="grid grid-cols-2 gap-1.5 rounded-item bg-surface-muted p-1">
            <button
              type="button"
              aria-pressed={toolDetailsVisibility === 'everyone'}
              onClick={() => setToolDetailsVisibility('everyone')}
              className={cn(
                'cursor-pointer rounded-chip px-3 py-1.5 text-ui-xs font-semibold transition-colors',
                toolDetailsVisibility === 'everyone'
                  ? 'bg-surface text-ink shadow-card'
                  : 'text-ink-muted hover:text-ink'
              )}
            >
              所有人可见工具明细
            </button>
            <button
              type="button"
              aria-pressed={toolDetailsVisibility === 'restricted'}
              onClick={() => setToolDetailsVisibility('restricted')}
              className={cn(
                'cursor-pointer rounded-chip px-3 py-1.5 text-ui-xs font-semibold transition-colors',
                toolDetailsVisibility === 'restricted'
                  ? 'bg-surface text-ink shadow-card'
                  : 'text-ink-muted hover:text-ink'
              )}
            >
              仅归属人可见
            </button>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-line pt-3">
          <div className="text-ui-xs text-ink-muted">
            {isArchived
              ? '当前已归档，不会在组织列表中被新群组选择'
              : '归档后可随时恢复，历史消息记录保持完整'}
          </div>
          <button
            type="button"
            onClick={() => void handleToggleArchive()}
            className={cn(
              'inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 text-ui-xs font-semibold transition-colors',
              isArchived
                ? 'bg-status-online-bg text-status-online-ink hover:opacity-90'
                : 'bg-danger-bg text-danger hover:opacity-90'
            )}
          >
            {isArchived ? (
              <>
                <RotateCcw className="h-3.5 w-3.5" />
                <span>恢复</span>
              </>
            ) : (
              <>
                <Archive className="h-3.5 w-3.5" />
                <span>归档</span>
              </>
            )}
          </button>
        </div>
      </section>

      <div className="flex items-center justify-between gap-3 pt-1">
        {saveStatus ? (
          <span
            role={saveStatus.kind === 'error' ? 'alert' : 'status'}
            className={cn(
              'rounded-chip px-2.5 py-1 text-ui-xs font-medium',
              saveStatus.kind === 'error'
                ? 'bg-danger-bg text-danger'
                : 'bg-status-online-bg text-status-online-ink'
            )}
          >
            {saveStatus.message}
          </span>
        ) : (
          <span />
        )}
        <button
          type="button"
          disabled={saving}
          onClick={() => void handleSaveConfig()}
          className="ui-btn-primary inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-full px-5 text-ui-md font-semibold disabled:opacity-60"
        >
          {saving ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Check className="h-4 w-4" />
          )}
          <span>保存配置</span>
        </button>
      </div>
    </div>
  );
}
