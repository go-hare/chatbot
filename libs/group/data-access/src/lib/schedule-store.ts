import { create } from 'zustand';
import { getChatTransport } from '@chatbot/shared-data-access-api';
import type {
  CreateScheduledJobInput,
  RealtimeEvent,
  ScheduledJob,
  ScheduledJobRun,
  UpdateScheduledJobInput,
} from '@chatbot/shared-util-domain';

export type ScheduleRealtimeEvent = Extract<
  RealtimeEvent,
  { readonly type: 'schedule.updated' | 'schedule.deleted' }
>;

function extractErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return fallback;
}

function compareIsoDesc(a: string, b: string): number {
  const timeA = Date.parse(a);
  const timeB = Date.parse(b);
  if (!Number.isNaN(timeA) && !Number.isNaN(timeB) && timeA !== timeB) {
    return timeB - timeA;
  }
  return b.localeCompare(a);
}

function sortJobsByCreatedAtDesc(
  jobs: readonly ScheduledJob[]
): readonly ScheduledJob[] {
  const byId = new Map<string, ScheduledJob>();
  for (const job of jobs) {
    byId.set(job.id, job);
  }
  return Array.from(byId.values()).sort(
    (a, b) => compareIsoDesc(a.createdAt, b.createdAt) || b.id.localeCompare(a.id)
  );
}

function upsertJobInList(
  existing: readonly ScheduledJob[],
  job: ScheduledJob
): readonly ScheduledJob[] {
  const exists = existing.some((item) => item.id === job.id);
  const merged = exists
    ? existing.map((item) => (item.id === job.id ? job : item))
    : [job, ...existing];
  return sortJobsByCreatedAtDesc(merged);
}

function sortRunsByStartedAtDesc(
  runs: readonly ScheduledJobRun[]
): readonly ScheduledJobRun[] {
  const byId = new Map<string, ScheduledJobRun>();
  for (const run of runs) {
    byId.set(run.id, run);
  }
  return Array.from(byId.values()).sort(
    (a, b) => compareIsoDesc(a.startedAt, b.startedAt) || b.id.localeCompare(a.id)
  );
}

function omitRecordKey<T>(
  record: Readonly<Record<string, T>>,
  key: string
): Readonly<Record<string, T>> {
  if (!(key in record)) {
    return record;
  }
  const next: Record<string, T> = { ...record };
  delete next[key];
  return next;
}

export interface ScheduleStoreState {
  readonly jobsByGroup: Readonly<Record<string, readonly ScheduledJob[]>>;
  readonly runsByJob: Readonly<Record<string, readonly ScheduledJobRun[]>>;
  readonly loadingByGroup: Readonly<Record<string, boolean>>;
  readonly loadingRunsByJob: Readonly<Record<string, boolean>>;
  readonly runningJobIds: Readonly<Record<string, boolean>>;
  readonly errorByGroup: Readonly<Record<string, string | null>>;
  readonly loadGroupSchedules: (groupId: string) => Promise<void>;
  readonly createSchedule: (
    groupId: string,
    input: CreateScheduledJobInput
  ) => Promise<ScheduledJob>;
  readonly updateSchedule: (
    groupId: string,
    jobId: string,
    patch: UpdateScheduledJobInput
  ) => Promise<ScheduledJob>;
  readonly deleteSchedule: (groupId: string, jobId: string) => Promise<void>;
  readonly runScheduleNow: (
    groupId: string,
    jobId: string
  ) => Promise<ScheduledJobRun>;
  readonly loadJobRuns: (groupId: string, jobId: string) => Promise<void>;
  readonly applyScheduleEvent: (event: ScheduleRealtimeEvent) => void;
  readonly resetScheduleStore: () => void;
}

const INITIAL_SCHEDULE_STATE = {
  jobsByGroup: {} as Readonly<Record<string, readonly ScheduledJob[]>>,
  runsByJob: {} as Readonly<Record<string, readonly ScheduledJobRun[]>>,
  loadingByGroup: {} as Readonly<Record<string, boolean>>,
  loadingRunsByJob: {} as Readonly<Record<string, boolean>>,
  runningJobIds: {} as Readonly<Record<string, boolean>>,
  errorByGroup: {} as Readonly<Record<string, string | null>>,
};

export const useScheduleStore = create<ScheduleStoreState>()((set) => ({
  ...INITIAL_SCHEDULE_STATE,

  async loadGroupSchedules(groupId: string) {
    set((state) => ({
      loadingByGroup: { ...state.loadingByGroup, [groupId]: true },
      errorByGroup: { ...state.errorByGroup, [groupId]: null },
    }));

    try {
      const jobs = await getChatTransport().listGroupSchedules(groupId);
      set((state) => ({
        jobsByGroup: {
          ...state.jobsByGroup,
          [groupId]: sortJobsByCreatedAtDesc(jobs),
        },
        loadingByGroup: { ...state.loadingByGroup, [groupId]: false },
        errorByGroup: { ...state.errorByGroup, [groupId]: null },
      }));
    } catch (error) {
      set((state) => ({
        loadingByGroup: { ...state.loadingByGroup, [groupId]: false },
        errorByGroup: {
          ...state.errorByGroup,
          [groupId]: extractErrorMessage(error, '加载定时任务失败'),
        },
      }));
    }
  },

  async createSchedule(groupId: string, input: CreateScheduledJobInput) {
    const created = await getChatTransport().createGroupSchedule(groupId, input);
    set((state) => ({
      jobsByGroup: {
        ...state.jobsByGroup,
        [groupId]: upsertJobInList(state.jobsByGroup[groupId] ?? [], created),
      },
      errorByGroup: { ...state.errorByGroup, [groupId]: null },
    }));
    return created;
  },

  async updateSchedule(
    groupId: string,
    jobId: string,
    patch: UpdateScheduledJobInput
  ) {
    const updated = await getChatTransport().updateGroupSchedule(
      groupId,
      jobId,
      patch
    );
    set((state) => ({
      jobsByGroup: {
        ...state.jobsByGroup,
        [groupId]: upsertJobInList(state.jobsByGroup[groupId] ?? [], updated),
      },
      errorByGroup: { ...state.errorByGroup, [groupId]: null },
    }));
    return updated;
  },

  async deleteSchedule(groupId: string, jobId: string) {
    await getChatTransport().deleteGroupSchedule(groupId, jobId);
    set((state) => {
      const existing = state.jobsByGroup[groupId] ?? [];
      return {
        jobsByGroup: {
          ...state.jobsByGroup,
          [groupId]: existing.filter((job) => job.id !== jobId),
        },
        runsByJob: omitRecordKey(state.runsByJob, jobId),
        loadingRunsByJob: omitRecordKey(state.loadingRunsByJob, jobId),
        runningJobIds: omitRecordKey(state.runningJobIds, jobId),
      };
    });
  },

  async runScheduleNow(groupId: string, jobId: string) {
    set((state) => ({
      runningJobIds: { ...state.runningJobIds, [jobId]: true },
      errorByGroup: { ...state.errorByGroup, [groupId]: null },
    }));

    try {
      const run = await getChatTransport().runGroupScheduleNow(groupId, jobId);
      set((state) => {
        const existingRuns = state.runsByJob[jobId] ?? [];
        const existingJobs = state.jobsByGroup[groupId];
        const nextJobsByGroup = existingJobs
          ? {
              ...state.jobsByGroup,
              [groupId]: existingJobs.map((job) => {
                if (job.id !== jobId) {
                  return job;
                }
                const runTimestamp = run.finishedAt ?? run.startedAt;
                if (
                  job.lastRunAt &&
                  compareIsoDesc(job.lastRunAt, runTimestamp) <= 0
                ) {
                  return job;
                }
                return {
                  ...job,
                  lastRunAt: runTimestamp,
                  lastStatus: run.status,
                  lastError: run.error ?? null,
                };
              }),
            }
          : state.jobsByGroup;
        return {
          jobsByGroup: nextJobsByGroup,
          runsByJob: {
            ...state.runsByJob,
            [jobId]: sortRunsByStartedAtDesc([run, ...existingRuns]),
          },
        };
      });
      return run;
    } catch (error) {
      set((state) => ({
        errorByGroup: {
          ...state.errorByGroup,
          [groupId]: extractErrorMessage(error, '触发定时任务失败'),
        },
      }));
      throw error;
    } finally {
      set((state) => ({
        runningJobIds: { ...state.runningJobIds, [jobId]: false },
      }));
    }
  },

  async loadJobRuns(groupId: string, jobId: string) {
    set((state) => ({
      loadingRunsByJob: { ...state.loadingRunsByJob, [jobId]: true },
    }));

    try {
      const runs = await getChatTransport().listScheduledJobRuns(groupId, jobId);
      set((state) => ({
        runsByJob: {
          ...state.runsByJob,
          [jobId]: sortRunsByStartedAtDesc(runs),
        },
        loadingRunsByJob: { ...state.loadingRunsByJob, [jobId]: false },
      }));
    } catch (error) {
      set((state) => ({
        loadingRunsByJob: { ...state.loadingRunsByJob, [jobId]: false },
        errorByGroup: {
          ...state.errorByGroup,
          [groupId]: extractErrorMessage(error, '加载运行记录失败'),
        },
      }));
    }
  },

  applyScheduleEvent(event: ScheduleRealtimeEvent) {
    if (event.type === 'schedule.updated') {
      const groupId = event.groupId || event.job.groupId;
      set((state) => ({
        jobsByGroup: {
          ...state.jobsByGroup,
          [groupId]: upsertJobInList(
            state.jobsByGroup[groupId] ?? [],
            event.job
          ),
        },
      }));
      return;
    }

    set((state) => {
      const existing = state.jobsByGroup[event.groupId];
      return {
        jobsByGroup: existing
          ? {
              ...state.jobsByGroup,
              [event.groupId]: existing.filter(
                (job) => job.id !== event.jobId
              ),
            }
          : state.jobsByGroup,
        runsByJob: omitRecordKey(state.runsByJob, event.jobId),
        loadingRunsByJob: omitRecordKey(state.loadingRunsByJob, event.jobId),
        runningJobIds: omitRecordKey(state.runningJobIds, event.jobId),
      };
    });
  },

  resetScheduleStore() {
    set(INITIAL_SCHEDULE_STATE);
  },
}));

export function resetScheduleStore(): void {
  useScheduleStore.getState().resetScheduleStore();
}
