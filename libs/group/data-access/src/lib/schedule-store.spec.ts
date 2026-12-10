import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AGENT_CLAUDE,
  MockChatTransport,
  setChatTransport,
} from '@chatbot/shared-data-access-api';
import type { ScheduledJob } from '@chatbot/shared-util-domain';
import { resetScheduleStore, useScheduleStore } from './schedule-store';

const GROUP_ID = 'grp-arch';

function makeJob(overrides: Partial<ScheduledJob> = {}): ScheduledJob {
  return {
    id: 'sched-custom-1',
    workspaceId: 'ws-default',
    groupId: GROUP_ID,
    name: '每日巡检',
    prompt: '检查 CI 状态并汇总结果',
    agentId: AGENT_CLAUDE.id,
    agentName: AGENT_CLAUDE.name,
    ownerId: 'human-self',
    scheduleType: 'cron',
    cronExpr: '0 9 * * *',
    timezone: 'Asia/Shanghai',
    enabled: true,
    nextRunAt: '2026-12-11T01:00:00.000Z',
    lastRunAt: null,
    lastStatus: null,
    lastError: null,
    createdAt: '2026-12-10T01:00:00.000Z',
    updatedAt: '2026-12-10T01:00:00.000Z',
    ...overrides,
  };
}

describe('useScheduleStore', () => {
  afterEach(() => {
    resetScheduleStore();
    setChatTransport(new MockChatTransport());
  });

  it('loads, creates, updates, runs, loads runs, and deletes group schedules', async () => {
    const transport = new MockChatTransport();
    setChatTransport(transport);

    await useScheduleStore.getState().loadGroupSchedules(GROUP_ID);
    expect(useScheduleStore.getState().jobsByGroup[GROUP_ID]).toEqual([]);
    expect(useScheduleStore.getState().loadingByGroup[GROUP_ID]).toBe(false);
    expect(useScheduleStore.getState().errorByGroup[GROUP_ID]).toBeNull();

    const created = await useScheduleStore.getState().createSchedule(GROUP_ID, {
      name: '工作日早报',
      prompt: '总结昨日提交与待处理 PR',
      agentId: AGENT_CLAUDE.id,
      scheduleType: 'cron',
      cronExpr: '0 9 * * 1-5',
      timezone: 'Asia/Shanghai',
    });

    expect(useScheduleStore.getState().jobsByGroup[GROUP_ID]).toHaveLength(1);
    expect(useScheduleStore.getState().jobsByGroup[GROUP_ID]?.[0]?.id).toBe(
      created.id
    );

    const updated = await useScheduleStore
      .getState()
      .updateSchedule(GROUP_ID, created.id, {
        name: '工作日早报（精简版）',
        enabled: false,
      });

    expect(updated.name).toBe('工作日早报（精简版）');
    expect(updated.enabled).toBe(false);
    expect(useScheduleStore.getState().jobsByGroup[GROUP_ID]?.[0]?.enabled).toBe(
      false
    );

    const run = await useScheduleStore
      .getState()
      .runScheduleNow(GROUP_ID, created.id);
    expect(run.jobId).toBe(created.id);
    expect(run.status).toBe('succeeded');
    expect(useScheduleStore.getState().runningJobIds[created.id]).toBe(false);
    expect(useScheduleStore.getState().runsByJob[created.id]).toHaveLength(1);
    expect(
      useScheduleStore.getState().jobsByGroup[GROUP_ID]?.[0]?.lastStatus
    ).toBe('succeeded');

    await useScheduleStore.getState().loadJobRuns(GROUP_ID, created.id);
    expect(useScheduleStore.getState().loadingRunsByJob[created.id]).toBe(false);
    expect(useScheduleStore.getState().runsByJob[created.id]?.[0]?.id).toBe(
      run.id
    );

    await useScheduleStore.getState().deleteSchedule(GROUP_ID, created.id);
    expect(useScheduleStore.getState().jobsByGroup[GROUP_ID]).toEqual([]);
    expect(useScheduleStore.getState().runsByJob[created.id]).toBeUndefined();
  });

  it('applies realtime schedule.updated and schedule.deleted idempotently and sorts by createdAt DESC', () => {
    const older = makeJob({
      id: 'sched-older',
      name: '较早任务',
      createdAt: '2026-12-09T08:00:00.000Z',
    });
    const newer = makeJob({
      id: 'sched-newer',
      name: '较新任务',
      createdAt: '2026-12-10T08:00:00.000Z',
    });

    useScheduleStore.getState().applyScheduleEvent({
      type: 'schedule.updated',
      groupId: GROUP_ID,
      job: older,
    });
    useScheduleStore.getState().applyScheduleEvent({
      type: 'schedule.updated',
      groupId: GROUP_ID,
      job: newer,
    });
    // Duplicate delivery of newer with updated name should replace, not duplicate
    useScheduleStore.getState().applyScheduleEvent({
      type: 'schedule.updated',
      groupId: GROUP_ID,
      job: { ...newer, name: '较新任务 v2' },
    });

    const jobs = useScheduleStore.getState().jobsByGroup[GROUP_ID] ?? [];
    expect(jobs.map((j) => j.id)).toEqual(['sched-newer', 'sched-older']);
    expect(jobs[0]?.name).toBe('较新任务 v2');

    // Delete event removes target and is idempotent if delivered twice
    useScheduleStore.getState().applyScheduleEvent({
      type: 'schedule.deleted',
      groupId: GROUP_ID,
      jobId: 'sched-newer',
    });
    useScheduleStore.getState().applyScheduleEvent({
      type: 'schedule.deleted',
      groupId: GROUP_ID,
      jobId: 'sched-newer',
    });

    expect(
      (useScheduleStore.getState().jobsByGroup[GROUP_ID] ?? []).map((j) => j.id)
    ).toEqual(['sched-older']);
  });

  it('captures errors when loadGroupSchedules fails', async () => {
    const transport = new MockChatTransport();
    vi.spyOn(transport, 'listGroupSchedules').mockRejectedValue(
      new Error('网络超时')
    );
    setChatTransport(transport);

    await useScheduleStore.getState().loadGroupSchedules(GROUP_ID);
    expect(useScheduleStore.getState().loadingByGroup[GROUP_ID]).toBe(false);
    expect(useScheduleStore.getState().errorByGroup[GROUP_ID]).toBe('网络超时');
  });
});
