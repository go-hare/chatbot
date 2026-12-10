import type {
  ScheduledJob,
  ScheduledJobRunStatus,
  ScheduledJobType,
} from '@chatbot/shared-util-domain';

export interface SchedulePreset {
  readonly id: string;
  readonly label: string;
  readonly scheduleType: ScheduledJobType;
  readonly cronExpr?: string;
  readonly intervalMinutes?: number;
}

export const SCHEDULE_PRESETS: readonly SchedulePreset[] = [
  {
    id: 'every-15m',
    label: '每 15 分钟',
    scheduleType: 'interval',
    intervalMinutes: 15,
  },
  {
    id: 'hourly',
    label: '每小时',
    scheduleType: 'cron',
    cronExpr: '0 * * * *',
  },
  {
    id: 'daily-09',
    label: '每天 09:00',
    scheduleType: 'cron',
    cronExpr: '0 9 * * *',
  },
  {
    id: 'weekdays-09',
    label: '工作日 09:00',
    scheduleType: 'cron',
    cronExpr: '0 9 * * 1-5',
  },
  {
    id: 'weekly-mon-10',
    label: '每周一 10:00',
    scheduleType: 'cron',
    cronExpr: '0 10 * * 1',
  },
] as const;

export const CRON_QUICK_PRESETS: ReadonlyArray<{
  readonly label: string;
  readonly cronExpr: string;
}> = [
  { label: '每天 09:00', cronExpr: '0 9 * * *' },
  { label: '工作日 09:00', cronExpr: '0 9 * * 1-5' },
  { label: '每周一 10:00', cronExpr: '0 10 * * 1' },
  { label: '每小时', cronExpr: '0 * * * *' },
] as const;

export const INTERVAL_QUICK_CHIPS: ReadonlyArray<{
  readonly label: string;
  readonly minutes: number;
}> = [
  { label: '15 分钟', minutes: 15 },
  { label: '30 分钟', minutes: 30 },
  { label: '1 小时', minutes: 60 },
  { label: '6 小时', minutes: 360 },
] as const;

export const DEFAULT_SCHEDULE_TIMEZONE = 'Asia/Shanghai';

const WEEKDAY_LABELS: Readonly<Record<string, string>> = {
  '0': '周日',
  '1': '周一',
  '2': '周二',
  '3': '周三',
  '4': '周四',
  '5': '周五',
  '6': '周六',
  '7': '周日',
};

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function parseIntegerInRange(
  raw: string,
  min: number,
  max: number
): number | null {
  if (!/^\d+$/.test(raw)) {
    return null;
  }
  const num = Number(raw);
  if (!Number.isInteger(num) || num < min || num > max) {
    return null;
  }
  return num;
}

export function formatScheduleDateTime(iso: string | null | undefined): string {
  if (!iso) {
    return '—';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const now = new Date();
  const month = pad2(date.getMonth() + 1);
  const day = pad2(date.getDate());
  const hours = pad2(date.getHours());
  const minutes = pad2(date.getMinutes());
  if (date.getFullYear() !== now.getFullYear()) {
    return `${date.getFullYear()}-${month}-${day} ${hours}:${minutes}`;
  }
  return `${month}-${day} ${hours}:${minutes}`;
}

export function formatScheduleSpecSummary(
  job: Pick<
    ScheduledJob,
    'scheduleType' | 'cronExpr' | 'intervalMinutes' | 'runAt' | 'timezone'
  >
): string {
  if (job.scheduleType === 'interval') {
    const minutes = job.intervalMinutes;
    if (!minutes || minutes <= 0) {
      return '固定间隔';
    }
    if (minutes % 1440 === 0) {
      return `每 ${minutes / 1440} 天`;
    }
    if (minutes % 60 === 0) {
      return `每 ${minutes / 60} 小时`;
    }
    return `每 ${minutes} 分钟`;
  }

  if (job.scheduleType === 'once') {
    if (!job.runAt) {
      return '单次定时';
    }
    return `单次 · ${formatScheduleDateTime(job.runAt)}`;
  }

  const rawCron = job.cronExpr?.trim() ?? '';
  if (!rawCron) {
    return '周期任务';
  }
  const fields = rawCron.split(/\s+/);
  if (fields.length !== 5) {
    return rawCron;
  }

  const [minField, hourField, domField, monthField, dowField] = fields;

  if (
    minField === '0' &&
    hourField === '*' &&
    domField === '*' &&
    monthField === '*' &&
    dowField === '*'
  ) {
    return '每小时';
  }

  const everyMinMatch = /^\*\/(\d+)$/.exec(minField);
  if (
    everyMinMatch &&
    hourField === '*' &&
    domField === '*' &&
    monthField === '*' &&
    dowField === '*'
  ) {
    return `每 ${Number(everyMinMatch[1])} 分钟`;
  }

  const minute = parseIntegerInRange(minField, 0, 59);
  const hour = parseIntegerInRange(hourField, 0, 23);

  if (minute !== null && hour !== null && monthField === '*') {
    const timeText = `${pad2(hour)}:${pad2(minute)}`;
    if (domField === '*' && dowField === '*') {
      return `每天 ${timeText}`;
    }
    if (domField === '*' && dowField === '1-5') {
      return `工作日 ${timeText}`;
    }
    if (domField === '*' && (dowField === '0,6' || dowField === '6,0')) {
      return `周末 ${timeText}`;
    }
    if (domField === '*' && dowField in WEEKDAY_LABELS) {
      return `每${WEEKDAY_LABELS[dowField]} ${timeText}`;
    }
    const dayOfMonth = parseIntegerInRange(domField, 1, 31);
    if (dayOfMonth !== null && dowField === '*') {
      return `每月 ${dayOfMonth} 日 ${timeText}`;
    }
  }

  return rawCron;
}

export interface ScheduleStatusMeta {
  readonly label: string;
  readonly toneClass: string;
}

export function formatScheduleStatusMeta(
  status: ScheduledJobRunStatus | null | undefined
): ScheduleStatusMeta | null {
  switch (status) {
    case 'running':
      return {
        label: '运行中',
        toneClass: 'bg-brand-violet-soft text-brand-violet',
      };
    case 'succeeded':
      return {
        label: '上次成功',
        toneClass: 'bg-status-online-bg text-status-online-ink',
      };
    case 'failed':
      return {
        label: '上次失败',
        toneClass: 'bg-danger-bg text-danger',
      };
    case 'skipped_offline':
      return {
        label: '离线跳过',
        toneClass: 'bg-status-warn-bg text-status-warn-ink',
      };
    case 'skipped_overlap':
      return {
        label: '防重叠跳过',
        toneClass: 'bg-status-warn-bg text-status-warn-ink',
      };
    default:
      return null;
  }
}

export function formatRunStatusMeta(
  status: ScheduledJobRunStatus
): ScheduleStatusMeta {
  switch (status) {
    case 'running':
      return {
        label: '运行中',
        toneClass: 'bg-brand-violet-soft text-brand-violet',
      };
    case 'succeeded':
      return {
        label: '成功',
        toneClass: 'bg-status-online-bg text-status-online-ink',
      };
    case 'failed':
      return {
        label: '失败',
        toneClass: 'bg-danger-bg text-danger',
      };
    case 'skipped_offline':
      return {
        label: '离线跳过',
        toneClass: 'bg-status-warn-bg text-status-warn-ink',
      };
    case 'skipped_overlap':
      return {
        label: '防重叠跳过',
        toneClass: 'bg-status-warn-bg text-status-warn-ink',
      };
  }
}

export function formatRunDuration(durationMs: number | undefined): string {
  if (durationMs === undefined || durationMs < 0) {
    return '—';
  }
  if (durationMs < 1000) {
    return `${Math.round(durationMs)} ms`;
  }
  const seconds = durationMs / 1000;
  if (seconds < 60) {
    return `${seconds.toFixed(1).replace(/\.0$/, '')} s`;
  }
  const mins = Math.floor(seconds / 60);
  const remSec = Math.round(seconds % 60);
  return remSec > 0 ? `${mins} 分 ${remSec} 秒` : `${mins} 分钟`;
}

export function isoToDatetimeLocalValue(iso: string | undefined): string {
  if (!iso) {
    return '';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function defaultOnceDatetimeLocalValue(): string {
  const future = new Date(Date.now() + 60 * 60 * 1000);
  future.setSeconds(0, 0);
  return isoToDatetimeLocalValue(future.toISOString());
}

export function datetimeLocalValueToIso(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date.toISOString();
}
