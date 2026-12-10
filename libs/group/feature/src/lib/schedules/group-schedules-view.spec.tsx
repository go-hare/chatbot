import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetScheduleStore, useScheduleStore } from '@chatbot/group-data-access';
import { AvatarThemeProvider } from '@chatbot/shared-ui';
import type {
  AgentSender,
  ChatGroup,
  HumanSender,
} from '@chatbot/shared-util-domain';
import { GroupSchedulesView } from './group-schedules-view';
import {
  formatScheduleSpecSummary,
  formatScheduleStatusMeta,
} from './schedule-format';

const SELF_USER: HumanSender = {
  kind: 'human',
  id: 'human-self',
  name: '林深',
  isSelf: true,
};

const OTHER_USER: HumanSender = {
  kind: 'human',
  id: 'human-yun',
  name: '周云',
};

const OWN_AGENT: AgentSender = {
  kind: 'agent',
  id: 'agent-claude',
  name: 'Claude 架构师',
  platform: 'claude',
  badge: 'Claude',
  wakeState: 'online',
  ownerId: 'human-self',
};

const OTHER_AGENT: AgentSender = {
  kind: 'agent',
  id: 'agent-other',
  name: '周云的助手',
  platform: 'codex',
  badge: 'Codex',
  wakeState: 'online',
  ownerId: 'human-yun',
};

function makeGroup(id: string): ChatGroup {
  return {
    id,
    name: '架构评审群',
    topic: '定时任务联调',
    unreadCount: 0,
    lastSeq: 1,
    readSeq: 1,
    members: [SELF_USER, OTHER_USER, OWN_AGENT, OTHER_AGENT],
    pinned: false,
    muted: false,
    ownerId: SELF_USER.id,
    updatedAt: '2026-12-10T09:00:00.000Z',
  };
}

describe('GroupSchedulesView', () => {
  afterEach(() => {
    resetScheduleStore();
  });

  it('renders empty state, creates a job via modal, toggles switch, runs now, expands runs, and jumps to messages', async () => {
    const onJumpToMessages = vi.fn();
    const group = makeGroup('grp-sched-e2e-flow');

    render(
      <AvatarThemeProvider value="crosspet">
        <GroupSchedulesView
          group={group}
          currentUser={SELF_USER}
          onJumpToMessages={onJumpToMessages}
        />
      </AvatarThemeProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('还没有定时任务')).toBeInTheDocument();
    });
    expect(
      screen.getByText(
        /也可以在「消息」里直接对你的 Agent 说：「每天早上 9 点帮我巡检仓库状态」/
      )
    ).toBeInTheDocument();

    // Open create modal from empty state CTA
    fireEvent.click(screen.getByRole('button', { name: '创建第一个定时任务' }));

    expect(
      screen.getByRole('heading', { name: '新建定时任务' })
    ).toBeInTheDocument();
    // Other user's agent note is shown
    expect(
      screen.getByText(/仅可调度你自己的 Agent（群内另有 1 个他人 Agent 不可选）/)
    ).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('任务名称'), {
      target: { value: '工作日仓库巡检' },
    });
    fireEvent.change(screen.getByLabelText('执行指令 (Prompt)'), {
      target: { value: '检查仓库 CI 与待合入 PR，输出简明巡检摘要' },
    });
    fireEvent.click(screen.getByRole('button', { name: '工作日 09:00' }));
    fireEvent.click(screen.getByRole('button', { name: '创建任务' }));

    await waitFor(() => {
      expect(screen.getAllByTestId('schedule-job-card')).toHaveLength(1);
    });

    const card = screen.getByTestId('schedule-job-card');
    expect(within(card).getByText('工作日仓库巡检')).toBeInTheDocument();
    expect(within(card).getByText('Claude 架构师')).toBeInTheDocument();
    expect(within(card).getByText('工作日 09:00')).toBeInTheDocument();
    expect(screen.getByText('启用中 1 / 共 1')).toBeInTheDocument();

    // Toggle enabled switch off
    const toggle = within(card).getByRole('switch', {
      name: '暂停定时任务 工作日仓库巡检',
    });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(toggle);

    await waitFor(() => {
      expect(
        within(card).getByRole('switch', {
          name: '启用定时任务 工作日仓库巡检',
        })
      ).toHaveAttribute('aria-checked', 'false');
    });
    expect(within(card).getByText('已暂停')).toBeInTheDocument();
    expect(screen.getByText('启用中 0 / 共 1')).toBeInTheDocument();

    // Trigger manual run
    fireEvent.click(within(card).getByRole('button', { name: '立即运行' }));
    await waitFor(() => {
      expect(within(card).getByText('上次成功')).toBeInTheDocument();
    });

    // Expand run history and jump back to messages
    fireEvent.click(within(card).getByRole('button', { name: '运行记录' }));
    const runsPanel = await within(card).findByTestId('schedule-runs-panel');
    await waitFor(() => {
      expect(within(runsPanel).getByText('手动')).toBeInTheDocument();
      expect(within(runsPanel).getByText('成功')).toBeInTheDocument();
    });

    fireEvent.click(
      within(runsPanel).getByRole('button', { name: '查看消息' })
    );
    expect(onJumpToMessages).toHaveBeenCalledTimes(1);

    // Delete job via inline confirm
    fireEvent.click(within(card).getByRole('button', { name: '删除' }));
    fireEvent.click(within(card).getByRole('button', { name: '确认删除' }));
    await waitFor(() => {
      expect(screen.queryByTestId('schedule-job-card')).toBeNull();
      expect(screen.getByText('还没有定时任务')).toBeInTheDocument();
    });
  });

  it('formats schedule specs and status labels cleanly', () => {
    expect(
      formatScheduleSpecSummary({
        scheduleType: 'cron',
        cronExpr: '0 9 * * *',
        timezone: 'Asia/Shanghai',
      })
    ).toBe('每天 09:00');
    expect(
      formatScheduleSpecSummary({
        scheduleType: 'cron',
        cronExpr: '0 9 * * 1-5',
        timezone: 'Asia/Shanghai',
      })
    ).toBe('工作日 09:00');
    expect(
      formatScheduleSpecSummary({
        scheduleType: 'cron',
        cronExpr: '0 10 * * 1',
        timezone: 'Asia/Shanghai',
      })
    ).toBe('每周一 10:00');
    expect(
      formatScheduleSpecSummary({
        scheduleType: 'interval',
        intervalMinutes: 30,
        timezone: 'Asia/Shanghai',
      })
    ).toBe('每 30 分钟');
    expect(
      formatScheduleSpecSummary({
        scheduleType: 'interval',
        intervalMinutes: 120,
        timezone: 'Asia/Shanghai',
      })
    ).toBe('每 2 小时');
    expect(
      formatScheduleSpecSummary({
        scheduleType: 'cron',
        cronExpr: '15 */3 * * *',
        timezone: 'Asia/Shanghai',
      })
    ).toBe('15 */3 * * *');

    expect(formatScheduleStatusMeta('running')?.label).toBe('运行中');
    expect(formatScheduleStatusMeta('succeeded')?.label).toBe('上次成功');
    expect(formatScheduleStatusMeta('failed')?.label).toBe('上次失败');
    expect(formatScheduleStatusMeta('skipped_offline')?.label).toBe('离线跳过');
    expect(formatScheduleStatusMeta('skipped_overlap')?.label).toBe(
      '防重叠跳过'
    );
    expect(formatScheduleStatusMeta(null)).toBeNull();
  });

  it('pins the header above an independently scrollable list body and shows an alert when delete fails', async () => {
    const group = makeGroup('grp-sched-delete-err');
    await useScheduleStore.getState().createSchedule(group.id, {
      name: '每日同步',
      agentId: OWN_AGENT.id,
      prompt: '输出日报',
      scheduleType: 'cron',
      cronExpr: '0 9 * * *',
      timezone: 'Asia/Shanghai',
    });

    const deleteSpy = vi
      .spyOn(useScheduleStore.getState(), 'deleteSchedule')
      .mockRejectedValueOnce(new Error('定时任务删除失败'));

    const { container } = render(
      <AvatarThemeProvider value="crosspet">
        <GroupSchedulesView
          group={group}
          currentUser={SELF_USER}
          onJumpToMessages={vi.fn()}
        />
      </AvatarThemeProvider>
    );

    const root = container.querySelector(`[data-schedules-group="${group.id}"]`);
    expect(root).toHaveClass('h-full', 'overflow-hidden');
    expect(root?.querySelector('.flex-none')).not.toBeNull();
    expect(root?.querySelector('.min-h-0.flex-1.overflow-y-auto')).not.toBeNull();

    const card = await screen.findByTestId('schedule-job-card');
    fireEvent.click(within(card).getByRole('button', { name: '删除' }));
    fireEvent.click(within(card).getByRole('button', { name: '确认删除' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('定时任务删除失败');
    });
    expect(deleteSpy).toHaveBeenCalledTimes(1);
  });
});
