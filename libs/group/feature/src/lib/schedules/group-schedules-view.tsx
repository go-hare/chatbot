import { useCallback, useEffect, useMemo, useState } from 'react';
import { useScheduleStore } from '@chatbot/group-data-access';
import { AgentAvatar, ToggleSwitch, cn } from '@chatbot/shared-ui';
import {
  isAgentSender,
  type ChatGroup,
  type CreateScheduledJobInput,
  type HumanSender,
  type ScheduledJob,
  type ScheduledJobRun,
} from '@chatbot/shared-util-domain';
import {
  AlertCircle,
  CalendarClock,
  ChevronDown,
  ChevronUp,
  Clock,
  History,
  Loader2,
  MessageSquare,
  Pencil,
  Play,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  formatRunDuration,
  formatRunStatusMeta,
  formatScheduleDateTime,
  formatScheduleSpecSummary,
  formatScheduleStatusMeta,
} from './schedule-format';
import { ScheduleFormModal } from './schedule-form-modal';

const EMPTY_JOBS: readonly ScheduledJob[] = [];
const EMPTY_RUNS: readonly ScheduledJobRun[] = [];

type ScheduleModalState =
  | { readonly kind: 'closed' }
  | { readonly kind: 'create' }
  | { readonly kind: 'edit'; readonly job: ScheduledJob };

export interface GroupSchedulesViewProps {
  readonly group: ChatGroup;
  readonly currentUser: HumanSender | null;
  readonly onJumpToMessages: () => void;
}

export function GroupSchedulesView({
  group,
  currentUser,
  onJumpToMessages,
}: GroupSchedulesViewProps) {
  const jobs = useScheduleStore((s) => s.jobsByGroup[group.id]) ?? EMPTY_JOBS;
  const loading = useScheduleStore((s) => s.loadingByGroup[group.id] ?? false);
  const error = useScheduleStore((s) => s.errorByGroup[group.id] ?? null);
  const runsByJob = useScheduleStore((s) => s.runsByJob);
  const loadingRunsByJob = useScheduleStore((s) => s.loadingRunsByJob);
  const runningJobIds = useScheduleStore((s) => s.runningJobIds);
  const loadGroupSchedules = useScheduleStore((s) => s.loadGroupSchedules);
  const createSchedule = useScheduleStore((s) => s.createSchedule);
  const updateSchedule = useScheduleStore((s) => s.updateSchedule);
  const deleteSchedule = useScheduleStore((s) => s.deleteSchedule);
  const runScheduleNow = useScheduleStore((s) => s.runScheduleNow);
  const loadJobRuns = useScheduleStore((s) => s.loadJobRuns);

  const [modalState, setModalState] = useState<ScheduleModalState>({
    kind: 'closed',
  });
  const [expandedRunJobIds, setExpandedRunJobIds] = useState<
    Readonly<Record<string, boolean>>
  >({});
  const [confirmDeleteJobId, setConfirmDeleteJobId] = useState<string | null>(
    null
  );
  const [busyJobId, setBusyJobId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    setExpandedRunJobIds({});
    setConfirmDeleteJobId(null);
    setActionError(null);
    setModalState({ kind: 'closed' });
    void loadGroupSchedules(group.id);
  }, [group.id, loadGroupSchedules]);

  const groupAgents = useMemo(
    () => group.members.filter(isAgentSender),
    [group.members]
  );

  const memberById = useMemo(
    () => new Map(group.members.map((member) => [member.id, member])),
    [group.members]
  );

  const enabledCount = useMemo(
    () => jobs.filter((job) => job.enabled).length,
    [jobs]
  );

  const handleToggleEnabled = useCallback(
    async (job: ScheduledJob, nextEnabled: boolean) => {
      setBusyJobId(job.id);
      try {
        await updateSchedule(group.id, job.id, { enabled: nextEnabled });
      } catch {
        // Error state is handled cleanly by caller/store
      } finally {
        setBusyJobId((current) => (current === job.id ? null : current));
      }
    },
    [group.id, updateSchedule]
  );

  const handleRunNow = useCallback(
    async (job: ScheduledJob) => {
      try {
        await runScheduleNow(group.id, job.id);
      } catch {
        // Store records group-level error banner
      }
    },
    [group.id, runScheduleNow]
  );

  const handleToggleRuns = useCallback(
    (jobId: string) => {
      setExpandedRunJobIds((prev) => {
        const nextOpen = !prev[jobId];
        if (nextOpen) {
          void loadJobRuns(group.id, jobId);
        }
        return { ...prev, [jobId]: nextOpen };
      });
    },
    [group.id, loadJobRuns]
  );

  const handleConfirmDelete = useCallback(
    async (jobId: string) => {
      setBusyJobId(jobId);
      setActionError(null);
      try {
        await deleteSchedule(group.id, jobId);
        setConfirmDeleteJobId(null);
      } catch (err) {
        setActionError(
          err instanceof Error && err.message
            ? err.message
            : '删除定时任务失败，请稍后重试'
        );
      } finally {
        setBusyJobId((current) => (current === jobId ? null : current));
      }
    },
    [deleteSchedule, group.id]
  );

  const handleModalSubmit = useCallback(
    async (input: CreateScheduledJobInput) => {
      if (modalState.kind === 'edit') {
        await updateSchedule(group.id, modalState.job.id, input);
        return;
      }
      await createSchedule(group.id, input);
    },
    [createSchedule, group.id, modalState, updateSchedule]
  );

  const visibleError = actionError ?? error;

  return (
    <div
      data-schedules-group={group.id}
      className="ui-page-gradient flex h-full min-h-0 flex-1 flex-col overflow-hidden"
    >
      <div className="ui-header-gradient flex-none border-b border-line-subtle px-6 pt-5 pb-4">
        <div className="mx-auto flex w-full max-w-[820px] flex-wrap items-center justify-between gap-3">
          <div className="flex items-baseline gap-2.5">
            <h2 className="text-[17px] font-semibold tracking-[-0.015em] text-ink">
              定时任务
            </h2>
            <span className="text-ui-sm text-ink-muted tabular-nums">
              启用中 {enabledCount} / 共 {jobs.length}
            </span>
          </div>

          <button
            type="button"
            onClick={() => setModalState({ kind: 'create' })}
            className="ui-btn-primary inline-flex h-[36px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-4 text-ui-base font-semibold"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>新建定时任务</span>
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-4 pb-7">
        <div className="mx-auto flex min-h-full w-full max-w-[820px] flex-col">
        {visibleError ? (
          <div
            role="alert"
            className="mb-4 flex items-center justify-between gap-3 rounded-item border border-danger/25 bg-danger-bg px-3.5 py-2.5 text-ui-sm text-danger"
          >
            <span className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{visibleError}</span>
            </span>
            <button
              type="button"
              onClick={() => {
                setActionError(null);
                void loadGroupSchedules(group.id);
              }}
              className="shrink-0 cursor-pointer rounded-full bg-surface px-3 py-1 text-ui-xs font-medium text-danger transition-colors hover:bg-surface-muted"
            >
              重试
            </button>
          </div>
        ) : null}

        {loading && jobs.length === 0 ? (
          <div className="flex flex-1 items-center justify-center py-12 text-ui text-ink-muted">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
            <span>正在加载定时任务...</span>
          </div>
        ) : jobs.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center px-4 py-8">
            <div className="flex w-full max-w-[440px] flex-col items-center text-center">
              <div className="relative flex h-20 w-20 items-center justify-center rounded-full bg-brand-violet-soft text-brand-violet">
                <Clock className="h-9 w-9" aria-hidden="true" />
                <span className="absolute -right-0.5 -bottom-0.5 flex h-7 w-7 items-center justify-center rounded-full border-2 border-surface bg-surface-inverse text-surface">
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                </span>
              </div>

              <h3 className="mt-4 text-[19px] font-semibold tracking-[-0.015em] text-ink">
                还没有定时任务
              </h3>
              <p className="mt-1.5 text-ui-base leading-relaxed text-ink-secondary">
                设定固定周期或单次时间，让你的 Agent
                自动在群里汇报巡检结果、日报或提醒。
              </p>

              <button
                type="button"
                onClick={() => setModalState({ kind: 'create' })}
                className="ui-btn-primary mt-5 inline-flex h-[40px] cursor-pointer items-center gap-1.5 rounded-full px-5 text-ui-base font-semibold"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>创建第一个定时任务</span>
              </button>

              <div className="ui-banner-gradient mt-5 w-full rounded-card border border-line px-4 py-3 text-left text-ui-xs leading-relaxed text-ink-muted">
                也可以在「消息」里直接对你的 Agent
                说：「每天早上 9 点帮我巡检仓库状态」
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {jobs.map((job) => {
              const isOwner = Boolean(
                currentUser && job.ownerId === currentUser.id
              );
              const agentMember = memberById.get(job.agentId);
              const ownerMember = memberById.get(job.ownerId);
              const isRunning = Boolean(runningJobIds[job.id]);
              const isBusy = busyJobId === job.id;
              const statusMeta = formatScheduleStatusMeta(
                isRunning ? 'running' : job.lastStatus
              );
              const runsExpanded = Boolean(expandedRunJobIds[job.id]);
              const runs = runsByJob[job.id] ?? EMPTY_RUNS;
              const loadingRuns = Boolean(loadingRunsByJob[job.id]);
              const confirmingDelete = confirmDeleteJobId === job.id;

              return (
                <article
                  key={job.id}
                  data-testid="schedule-job-card"
                  className={cn(
                    'rounded-card border border-line bg-surface/90 p-4 shadow-card backdrop-blur-sm transition-colors',
                    !job.enabled && 'bg-surface-tint/70'
                  )}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="truncate text-ui-lg font-semibold text-ink">
                          {job.name}
                        </h3>

                        {statusMeta ? (
                          <span
                            className={cn(
                              'inline-flex items-center rounded-full px-2 py-0.5 text-2xs font-medium',
                              statusMeta.toneClass
                            )}
                          >
                            {statusMeta.label}
                          </span>
                        ) : null}

                        {!job.enabled ? (
                          <span className="inline-flex items-center rounded-full bg-surface-subtle px-2 py-0.5 text-2xs font-medium text-ink-muted">
                            已暂停
                          </span>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-ui-xs text-ink-muted">
                        <span className="inline-flex items-center gap-1.5 rounded-full bg-surface-muted px-2 py-0.5 text-ink-strong">
                          {agentMember ? (
                            <AgentAvatar
                              sender={agentMember}
                              size="2xs"
                              showStatusDot={false}
                            />
                          ) : null}
                          <span>
                            {agentMember?.name ?? job.agentName ?? job.agentId}
                          </span>
                        </span>

                        <span className="rounded-full bg-surface-subtle px-2 py-0.5 text-2xs text-ink-muted">
                          {isOwner
                            ? '我的任务'
                            : `由 ${ownerMember?.name ?? '其他成员'} 创建`}
                        </span>
                      </div>
                    </div>

                    <ToggleSwitch
                      checked={job.enabled}
                      disabled={!isOwner || isBusy}
                      ariaLabel={
                        job.enabled
                          ? `暂停定时任务 ${job.name}`
                          : `启用定时任务 ${job.name}`
                      }
                      onChange={(checked) =>
                        void handleToggleEnabled(job, checked)
                      }
                    />
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-ui-xs text-ink-muted tabular-nums">
                    <span className="inline-flex items-center gap-1 text-ink-secondary">
                      <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>{formatScheduleSpecSummary(job)}</span>
                    </span>

                    <span className="inline-flex items-center gap-1">
                      <CalendarClock
                        className="h-3.5 w-3.5 shrink-0"
                        aria-hidden="true"
                      />
                      <span>
                        下次执行：
                        {job.enabled && job.nextRunAt
                          ? formatScheduleDateTime(job.nextRunAt)
                          : '已暂停'}
                      </span>
                    </span>

                    {job.lastRunAt ? (
                      <span>
                        上次执行：{formatScheduleDateTime(job.lastRunAt)}
                      </span>
                    ) : null}
                  </div>

                  <p className="mt-2.5 line-clamp-2 text-ui leading-relaxed text-ink-secondary">
                    {job.prompt}
                  </p>

                  {job.lastError ? (
                    <div className="mt-2 rounded-chip bg-danger-bg px-2.5 py-1.5 text-ui-xs text-danger">
                      最近错误：{job.lastError}
                    </div>
                  ) : null}

                  <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-t border-line-subtle pt-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={isRunning || !isOwner}
                        onClick={() => void handleRunNow(job)}
                        className="ui-btn-secondary inline-flex h-[30px] cursor-pointer items-center gap-1.5 rounded-full px-3 text-ui-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {isRunning ? (
                          <Loader2
                            className="h-3.5 w-3.5 animate-spin"
                            aria-hidden="true"
                          />
                        ) : (
                          <Play className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        <span>立即运行</span>
                      </button>

                      <button
                        type="button"
                        aria-expanded={runsExpanded}
                        onClick={() => handleToggleRuns(job.id)}
                        className="ui-btn-secondary inline-flex h-[30px] cursor-pointer items-center gap-1 rounded-full px-3 text-ui-xs font-medium"
                      >
                        <History className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>运行记录</span>
                        {runsExpanded ? (
                          <ChevronUp
                            className="h-3.5 w-3.5 text-ink-muted"
                            aria-hidden="true"
                          />
                        ) : (
                          <ChevronDown
                            className="h-3.5 w-3.5 text-ink-muted"
                            aria-hidden="true"
                          />
                        )}
                      </button>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {confirmingDelete ? (
                        <>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleConfirmDelete(job.id)}
                            className="ui-btn-danger inline-flex h-[30px] cursor-pointer items-center rounded-full px-3 text-ui-xs font-semibold disabled:opacity-50"
                          >
                            确认删除
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setConfirmDeleteJobId(null)}
                            className="ui-btn-secondary inline-flex h-[30px] cursor-pointer items-center rounded-full px-3 text-ui-xs font-medium"
                          >
                            取消
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={!isOwner}
                            onClick={() =>
                              setModalState({ kind: 'edit', job })
                            }
                            className="inline-flex h-[30px] cursor-pointer items-center gap-1 rounded-full px-2.5 text-ui-xs font-medium text-ink-secondary transition-colors hover:bg-surface-muted hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
                          >
                            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>编辑</span>
                          </button>

                          <button
                            type="button"
                            disabled={!isOwner}
                            onClick={() => setConfirmDeleteJobId(job.id)}
                            className="inline-flex h-[30px] cursor-pointer items-center gap-1 rounded-full px-2.5 text-ui-xs font-medium text-ink-secondary transition-colors hover:bg-danger-bg hover:text-danger disabled:cursor-not-allowed disabled:opacity-45"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>删除</span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {runsExpanded ? (
                    <div
                      data-testid="schedule-runs-panel"
                      className="mt-3 rounded-item border border-line bg-surface-tint p-3"
                    >
                      {loadingRuns && runs.length === 0 ? (
                        <div className="flex items-center gap-2 py-2 text-ui-xs text-ink-muted">
                          <Loader2
                            className="h-3.5 w-3.5 animate-spin"
                            aria-hidden="true"
                          />
                          <span>正在加载运行记录...</span>
                        </div>
                      ) : runs.length === 0 ? (
                        <div className="py-2 text-ui-xs text-ink-muted">
                          暂无运行记录
                        </div>
                      ) : (
                        <ul className="divide-y divide-line-subtle">
                          {runs.map((run) => {
                            const runStatusMeta = formatRunStatusMeta(
                              run.status
                            );
                            return (
                              <li
                                key={run.id}
                                className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0"
                              >
                                <div className="min-w-0 flex-1 space-y-1">
                                  <div className="flex flex-wrap items-center gap-2 text-ui-xs tabular-nums">
                                    <span
                                      className={cn(
                                        'inline-flex items-center rounded-full px-2 py-0.5 text-2xs font-medium',
                                        runStatusMeta.toneClass
                                      )}
                                    >
                                      {runStatusMeta.label}
                                    </span>
                                    <span className="rounded-full bg-surface-subtle px-2 py-0.5 text-2xs text-ink-muted">
                                      {run.triggerType === 'manual'
                                        ? '手动'
                                        : '定时'}
                                    </span>
                                    <span className="text-ink-secondary">
                                      {formatScheduleDateTime(run.startedAt)}
                                    </span>
                                    <span className="text-ink-muted">
                                      耗时 {formatRunDuration(run.durationMs)}
                                    </span>
                                  </div>
                                  {run.error ? (
                                    <p className="text-ui-xs text-danger">
                                      {run.error}
                                    </p>
                                  ) : null}
                                </div>

                                <button
                                  type="button"
                                  onClick={onJumpToMessages}
                                  className="inline-flex h-[26px] shrink-0 cursor-pointer items-center gap-1 rounded-full border border-line bg-surface px-2.5 text-2xs font-medium text-ink transition-colors hover:bg-surface-hover"
                                >
                                  <MessageSquare
                                    className="h-3 w-3 text-ink-muted"
                                    aria-hidden="true"
                                  />
                                  <span>查看消息</span>
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        )}
        </div>
      </div>

      <ScheduleFormModal
        isOpen={modalState.kind !== 'closed'}
        onOpenChange={(open) => {
          if (!open) {
            setModalState({ kind: 'closed' });
          }
        }}
        mode={modalState.kind === 'edit' ? 'edit' : 'create'}
        initialJob={modalState.kind === 'edit' ? modalState.job : null}
        groupAgents={groupAgents}
        currentUser={currentUser}
        onSubmit={handleModalSubmit}
      />
    </div>
  );
}
