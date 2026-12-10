import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type {
  AgentSender,
  CreateScheduledJobInput,
  HumanSender,
  ScheduledJob,
  ScheduledJobType,
} from '@chatbot/shared-util-domain';
import { AppModal, cn } from '@chatbot/shared-ui';
import { AlertCircle, Clock, Loader2 } from 'lucide-react';
import {
  CRON_QUICK_PRESETS,
  DEFAULT_SCHEDULE_TIMEZONE,
  INTERVAL_QUICK_CHIPS,
  datetimeLocalValueToIso,
  defaultOnceDatetimeLocalValue,
  isoToDatetimeLocalValue,
} from './schedule-format';

export interface ScheduleFormModalProps {
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly mode: 'create' | 'edit';
  readonly initialJob?: ScheduledJob | null;
  readonly groupAgents: readonly AgentSender[];
  readonly currentUser: HumanSender | null;
  readonly onSubmit: (input: CreateScheduledJobInput) => Promise<void>;
}

const SCHEDULE_TYPE_OPTIONS: ReadonlyArray<{
  readonly value: ScheduledJobType;
  readonly label: string;
}> = [
  { value: 'cron', label: '周期 (Cron)' },
  { value: 'interval', label: '固定间隔' },
  { value: 'once', label: '单次定时' },
] as const;

function isOwnedAgent(
  agent: AgentSender,
  currentUser: HumanSender | null
): boolean {
  if (!currentUser) {
    return !agent.ownerId;
  }
  return !agent.ownerId || agent.ownerId === currentUser.id;
}

export function ScheduleFormModal({
  isOpen,
  onOpenChange,
  mode,
  initialJob = null,
  groupAgents,
  currentUser,
  onSubmit,
}: ScheduleFormModalProps) {
  const ownedAgents = useMemo(
    () => groupAgents.filter((agent) => isOwnedAgent(agent, currentUser)),
    [groupAgents, currentUser]
  );
  const otherUsersAgentsCount = groupAgents.length - ownedAgents.length;

  const [name, setName] = useState('');
  const [agentId, setAgentId] = useState('');
  const [prompt, setPrompt] = useState('');
  const [scheduleType, setScheduleType] = useState<ScheduledJobType>('cron');
  const [cronExpr, setCronExpr] = useState('0 9 * * *');
  const [timezone, setTimezone] = useState(DEFAULT_SCHEDULE_TIMEZONE);
  const [intervalMinutesText, setIntervalMinutesText] = useState('30');
  const [runAtLocal, setRunAtLocal] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    setValidationError(null);
    if (mode === 'edit' && initialJob) {
      setName(initialJob.name);
      setAgentId(initialJob.agentId);
      setPrompt(initialJob.prompt);
      setScheduleType(initialJob.scheduleType);
      setCronExpr(initialJob.cronExpr ?? '0 9 * * *');
      setTimezone(initialJob.timezone || DEFAULT_SCHEDULE_TIMEZONE);
      setIntervalMinutesText(String(initialJob.intervalMinutes ?? 30));
      setRunAtLocal(
        isoToDatetimeLocalValue(initialJob.runAt) ||
          defaultOnceDatetimeLocalValue()
      );
      return;
    }
    setName('');
    setAgentId(ownedAgents[0]?.id ?? '');
    setPrompt('');
    setScheduleType('cron');
    setCronExpr('0 9 * * *');
    setTimezone(DEFAULT_SCHEDULE_TIMEZONE);
    setIntervalMinutesText('30');
    setRunAtLocal(defaultOnceDatetimeLocalValue());
  }, [isOpen, mode, initialJob, ownedAgents]);

  const selectableAgents = useMemo(() => {
    if (
      mode === 'edit' &&
      initialJob &&
      !ownedAgents.some((agent) => agent.id === initialJob.agentId)
    ) {
      const existingInGroup = groupAgents.find(
        (agent) => agent.id === initialJob.agentId
      );
      if (existingInGroup) {
        return [existingInGroup, ...ownedAgents];
      }
    }
    return ownedAgents;
  }, [groupAgents, initialJob, mode, ownedAgents]);

  const handleFormSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) {
      return;
    }

    const trimmedName = name.trim();
    const trimmedPrompt = prompt.trim();
    const trimmedAgentId = agentId.trim();

    if (!trimmedName) {
      setValidationError('请填写任务名称。');
      return;
    }
    if (!trimmedAgentId) {
      setValidationError('请选择执行 Agent。');
      return;
    }
    if (!trimmedPrompt) {
      setValidationError('请填写执行指令 (Prompt)。');
      return;
    }

    let payload: CreateScheduledJobInput;

    if (scheduleType === 'cron') {
      const trimmedCron = cronExpr.trim();
      const cronFields = trimmedCron.split(/\s+/).filter(Boolean);
      if (cronFields.length !== 5) {
        setValidationError(
          'Cron 表达式需为标准 5 段格式（分 时 日 月 周），例如 0 9 * * *。'
        );
        return;
      }
      payload = {
        name: trimmedName,
        prompt: trimmedPrompt,
        agentId: trimmedAgentId,
        scheduleType: 'cron',
        cronExpr: cronFields.join(' '),
        timezone: timezone.trim() || DEFAULT_SCHEDULE_TIMEZONE,
      };
    } else if (scheduleType === 'interval') {
      const parsedMinutes = Number(intervalMinutesText.trim());
      if (
        !Number.isInteger(parsedMinutes) ||
        parsedMinutes < 1 ||
        parsedMinutes > 43200
      ) {
        setValidationError('固定间隔需为 1 到 43200 之间的整数分钟。');
        return;
      }
      payload = {
        name: trimmedName,
        prompt: trimmedPrompt,
        agentId: trimmedAgentId,
        scheduleType: 'interval',
        intervalMinutes: parsedMinutes,
        timezone: timezone.trim() || DEFAULT_SCHEDULE_TIMEZONE,
      };
    } else {
      const isoRunAt = datetimeLocalValueToIso(runAtLocal);
      if (!isoRunAt) {
        setValidationError('请选择有效的单次执行时间。');
        return;
      }
      payload = {
        name: trimmedName,
        prompt: trimmedPrompt,
        agentId: trimmedAgentId,
        scheduleType: 'once',
        runAt: isoRunAt,
        timezone: timezone.trim() || DEFAULT_SCHEDULE_TIMEZONE,
      };
    }

    setValidationError(null);
    setSubmitting(true);
    try {
      await onSubmit(payload);
      onOpenChange(false);
    } catch (error) {
      setValidationError(
        error instanceof Error && error.message.trim().length > 0
          ? error.message
          : '保存定时任务失败，请稍后重试。'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const formId = 'schedule-job-form';
  const canSubmit = !submitting && selectableAgents.length > 0;

  return (
    <AppModal
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      title={mode === 'edit' ? '编辑定时任务' : '新建定时任务'}
      description="按设定时间自动唤醒你自己的 Agent，并将执行结果发送到当前群聊。"
      size="md"
      footer={
        <>
          <button
            type="button"
            disabled={submitting}
            onClick={() => onOpenChange(false)}
            className="ui-btn-secondary inline-flex h-[36px] cursor-pointer items-center justify-center rounded-full px-4 text-ui font-medium disabled:cursor-not-allowed disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="submit"
            form={formId}
            disabled={!canSubmit}
            className="ui-btn-primary inline-flex h-[36px] cursor-pointer items-center justify-center gap-1.5 rounded-full px-4 text-ui font-semibold disabled:cursor-not-allowed disabled:opacity-50"
          >
            {submitting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : null}
            <span>{mode === 'edit' ? '保存修改' : '创建任务'}</span>
          </button>
        </>
      }
    >
      <form
        id={formId}
        onSubmit={handleFormSubmit}
        noValidate
        className="space-y-4"
      >
        {validationError ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-item border border-danger/25 bg-danger-bg px-3.5 py-2.5 text-ui-sm text-danger"
          >
            <AlertCircle
              className="mt-0.5 h-4 w-4 shrink-0"
              aria-hidden="true"
            />
            <span>{validationError}</span>
          </div>
        ) : null}

        <div className="space-y-1.5">
          <label
            htmlFor="schedule-name-input"
            className="block text-ui font-semibold text-ink"
          >
            任务名称
          </label>
          <input
            id="schedule-name-input"
            type="text"
            required
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="例如：每日仓库巡检"
            className="ui-input w-full px-3.5 py-2.5 text-ui-base placeholder:text-ink-subtle"
          />
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="schedule-agent-select"
            className="block text-ui font-semibold text-ink"
          >
            执行 Agent
          </label>
          {selectableAgents.length > 0 ? (
            <select
              id="schedule-agent-select"
              value={agentId}
              onChange={(event) => setAgentId(event.target.value)}
              className="ui-input w-full px-3.5 py-2.5 text-ui-base"
            >
              {selectableAgents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.name}
                </option>
              ))}
            </select>
          ) : (
            <div className="rounded-item border border-status-warn/25 bg-status-warn-bg px-3.5 py-2.5 text-ui-sm leading-relaxed text-status-warn-ink">
              当前群内还没有属于你的 Agent。请先在群顶部点击「添加成员」接入你的
              Agent，再创建定时任务。
            </div>
          )}

          {otherUsersAgentsCount > 0 ? (
            <p className="text-ui-xs text-ink-muted">
              仅可调度你自己的 Agent（群内另有 {otherUsersAgentsCount} 个他人
              Agent 不可选）。
            </p>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="schedule-prompt-input"
            className="block text-ui font-semibold text-ink"
          >
            执行指令 (Prompt)
          </label>
          <textarea
            id="schedule-prompt-input"
            rows={4}
            required
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            placeholder="例如：检查主分支最近 24 小时的构建和报错日志，汇总成 3 条要点发到群里。"
            className="ui-input w-full resize-y px-3.5 py-2.5 text-ui-base leading-relaxed placeholder:text-ink-subtle"
          />
        </div>

        <div className="space-y-2">
          <div className="text-ui font-semibold text-ink">触发方式</div>
          <div
            role="radiogroup"
            aria-label="触发方式"
            className="grid grid-cols-3 gap-1 rounded-control bg-surface-subtle p-1"
          >
            {SCHEDULE_TYPE_OPTIONS.map((option) => {
              const active = scheduleType === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => {
                    setScheduleType(option.value);
                    setValidationError(null);
                  }}
                  className={cn(
                    'cursor-pointer rounded-chip px-2.5 py-1.5 text-ui-xs font-medium transition-colors',
                    active
                      ? 'bg-surface text-ink shadow-card'
                      : 'text-ink-muted hover:text-ink'
                  )}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>

        {scheduleType === 'cron' ? (
          <div className="space-y-3 rounded-card border border-line bg-surface-tint p-3.5">
            <div className="space-y-1.5">
              <div className="text-ui-xs font-medium text-ink-muted">
                快捷周期
              </div>
              <div className="flex flex-wrap gap-1.5">
                {CRON_QUICK_PRESETS.map((preset) => {
                  const selected = cronExpr.trim() === preset.cronExpr;
                  return (
                    <button
                      key={preset.cronExpr}
                      type="button"
                      onClick={() => setCronExpr(preset.cronExpr)}
                      className={cn(
                        'cursor-pointer rounded-full px-3 py-1 text-ui-xs font-medium transition-colors',
                        selected
                          ? 'bg-brand-violet-soft text-brand-violet'
                          : 'bg-surface text-ink-secondary hover:bg-surface-hover hover:text-ink'
                      )}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label
                  htmlFor="schedule-cron-input"
                  className="block text-ui-xs font-semibold text-ink"
                >
                  Cron 表达式
                </label>
                <input
                  id="schedule-cron-input"
                  type="text"
                  value={cronExpr}
                  onChange={(event) => setCronExpr(event.target.value)}
                  placeholder="0 9 * * *"
                  className="ui-input w-full px-3 py-2 font-mono text-ui placeholder:text-ink-subtle"
                />
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="schedule-timezone-input"
                  className="block text-ui-xs font-semibold text-ink"
                >
                  时区
                </label>
                <input
                  id="schedule-timezone-input"
                  type="text"
                  value={timezone}
                  onChange={(event) => setTimezone(event.target.value)}
                  placeholder="Asia/Shanghai"
                  className="ui-input w-full px-3 py-2 text-ui placeholder:text-ink-subtle"
                />
              </div>
            </div>
          </div>
        ) : scheduleType === 'interval' ? (
          <div className="space-y-3 rounded-card border border-line bg-surface-tint p-3.5">
            <div className="space-y-1.5">
              <div className="text-ui-xs font-medium text-ink-muted">
                常用间隔
              </div>
              <div className="flex flex-wrap gap-1.5">
                {INTERVAL_QUICK_CHIPS.map((chip) => {
                  const selected =
                    Number(intervalMinutesText.trim()) === chip.minutes;
                  return (
                    <button
                      key={chip.minutes}
                      type="button"
                      onClick={() =>
                        setIntervalMinutesText(String(chip.minutes))
                      }
                      className={cn(
                        'cursor-pointer rounded-full px-3 py-1 text-ui-xs font-medium transition-colors',
                        selected
                          ? 'bg-brand-violet-soft text-brand-violet'
                          : 'bg-surface text-ink-secondary hover:bg-surface-hover hover:text-ink'
                      )}
                    >
                      {chip.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1">
              <label
                htmlFor="schedule-interval-input"
                className="block text-ui-xs font-semibold text-ink"
              >
                间隔分钟数
              </label>
              <input
                id="schedule-interval-input"
                type="number"
                min={1}
                max={43200}
                value={intervalMinutesText}
                onChange={(event) => setIntervalMinutesText(event.target.value)}
                className="ui-input w-full px-3 py-2 text-ui tabular-nums"
              />
            </div>
          </div>
        ) : (
          <div className="space-y-2 rounded-card border border-line bg-surface-tint p-3.5">
            <label
              htmlFor="schedule-runat-input"
              className="flex items-center gap-1.5 text-ui-xs font-semibold text-ink"
            >
              <Clock className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
              <span>执行时间</span>
            </label>
            <input
              id="schedule-runat-input"
              type="datetime-local"
              value={runAtLocal}
              onChange={(event) => setRunAtLocal(event.target.value)}
              className="ui-input w-full px-3 py-2 text-ui"
            />
          </div>
        )}
      </form>
    </AppModal>
  );
}
