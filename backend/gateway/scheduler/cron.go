package scheduler

import (
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"chatbot/backend/pkg/errno"
)

// CronSchedule holds a parsed 5-field standard Cron expression.
type CronSchedule struct {
	minutes     [60]bool
	hours       [24]bool
	dom         [32]bool // 1..31
	months      [13]bool // 1..12
	dow         [7]bool  // 0=Sun..6=Sat
	domWildcard bool
	dowWildcard bool
}

// ParseCron parses a standard 5-field Cron expression:
// minute (0-59) hour (0-23) day-of-month (1-31) month (1-12) day-of-week (0-7, 0 & 7 = Sunday).
func ParseCron(expr string) (*CronSchedule, error) {
	fields := strings.Fields(strings.TrimSpace(expr))
	if len(fields) != 5 {
		return nil, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "Cron 表达式必须包含 5 个字段（分 时 日 月 周）")
	}
	s := &CronSchedule{
		domWildcard: strings.TrimSpace(fields[2]) == "*",
		dowWildcard: strings.TrimSpace(fields[4]) == "*",
	}
	if err := parseCronField(fields[0], 0, 59, func(v int) { s.minutes[v] = true }); err != nil {
		return nil, errno.Newf(http.StatusBadRequest, "INVALID_ARGUMENT", "Cron 分钟字段无效: %v", err)
	}
	if err := parseCronField(fields[1], 0, 23, func(v int) { s.hours[v] = true }); err != nil {
		return nil, errno.Newf(http.StatusBadRequest, "INVALID_ARGUMENT", "Cron 小时字段无效: %v", err)
	}
	if err := parseCronField(fields[2], 1, 31, func(v int) { s.dom[v] = true }); err != nil {
		return nil, errno.Newf(http.StatusBadRequest, "INVALID_ARGUMENT", "Cron 日期字段无效: %v", err)
	}
	if err := parseCronField(fields[3], 1, 12, func(v int) { s.months[v] = true }); err != nil {
		return nil, errno.Newf(http.StatusBadRequest, "INVALID_ARGUMENT", "Cron 月份字段无效: %v", err)
	}
	if err := parseCronField(fields[4], 0, 7, func(v int) {
		if v == 7 {
			v = 0
		}
		s.dow[v] = true
	}); err != nil {
		return nil, errno.Newf(http.StatusBadRequest, "INVALID_ARGUMENT", "Cron 星期字段无效: %v", err)
	}
	return s, nil
}

func parseCronField(raw string, minVal, maxVal int, set func(int)) error {
	if raw == "" {
		return fmt.Errorf("字段为空")
	}
	parts := strings.Split(raw, ",")
	for _, part := range parts {
		if part == "" {
			return fmt.Errorf("包含空项 %q", raw)
		}
		step := 1
		rangePart := part
		if strings.Contains(part, "/") {
			slashParts := strings.Split(part, "/")
			if len(slashParts) != 2 || slashParts[0] == "" || slashParts[1] == "" {
				return fmt.Errorf("步长语法无效 %q", part)
			}
			n, err := strconv.Atoi(slashParts[1])
			if err != nil || n <= 0 {
				return fmt.Errorf("步长必须为正整数 %q", part)
			}
			step = n
			rangePart = slashParts[0]
		}

		var start, end int
		switch {
		case rangePart == "*":
			start, end = minVal, maxVal
		case strings.Contains(rangePart, "-"):
			bounds := strings.Split(rangePart, "-")
			if len(bounds) != 2 || bounds[0] == "" || bounds[1] == "" {
				return fmt.Errorf("范围语法无效 %q", part)
			}
			a, errA := strconv.Atoi(bounds[0])
			b, errB := strconv.Atoi(bounds[1])
			if errA != nil || errB != nil {
				return fmt.Errorf("范围数值无效 %q", part)
			}
			if a < minVal || a > maxVal || b < minVal || b > maxVal || a > b {
				return fmt.Errorf("范围越界 %q（允许 %d-%d）", part, minVal, maxVal)
			}
			start, end = a, b
		default:
			v, err := strconv.Atoi(rangePart)
			if err != nil {
				return fmt.Errorf("数值无效 %q", part)
			}
			if v < minVal || v > maxVal {
				return fmt.Errorf("数值越界 %d（允许 %d-%d）", v, minVal, maxVal)
			}
			if strings.Contains(part, "/") {
				start, end = v, maxVal
			} else {
				start, end = v, v
			}
		}

		for v := start; v <= end; v += step {
			set(v)
		}
	}
	return nil
}

func (s *CronSchedule) matchesDay(t time.Time) bool {
	domMatch := s.dom[t.Day()]
	dowMatch := s.dow[int(t.Weekday())]
	switch {
	case s.domWildcard && s.dowWildcard:
		return true
	case s.domWildcard:
		return dowMatch
	case s.dowWildcard:
		return domMatch
	default:
		// Standard Vixie cron: if both DOM and DOW are restricted, match either.
		return domMatch || dowMatch
	}
}

// Next returns the next time strictly after `after` matching the cron schedule, searching up to 1 year ahead.
func (s *CronSchedule) Next(after time.Time, loc *time.Location) (*time.Time, error) {
	if loc == nil {
		loc = time.UTC
	}
	base := after.In(loc)
	cur := time.Date(base.Year(), base.Month(), base.Day(), base.Hour(), base.Minute(), 0, 0, loc).Add(time.Minute)
	limit := base.AddDate(1, 0, 0)

	for !cur.After(limit) {
		if !s.months[int(cur.Month())] {
			nextMonth := time.Date(cur.Year(), cur.Month()+1, 1, 0, 0, 0, 0, loc)
			if !nextMonth.After(cur) {
				cur = cur.Add(24 * time.Hour)
			} else {
				cur = nextMonth
			}
			continue
		}
		if !s.matchesDay(cur) {
			nextDay := time.Date(cur.Year(), cur.Month(), cur.Day()+1, 0, 0, 0, 0, loc)
			if !nextDay.After(cur) {
				cur = cur.Add(time.Hour)
			} else {
				cur = nextDay
			}
			continue
		}
		if !s.hours[cur.Hour()] {
			nextHour := time.Date(cur.Year(), cur.Month(), cur.Day(), cur.Hour()+1, 0, 0, 0, loc)
			if !nextHour.After(cur) {
				cur = cur.Add(time.Minute)
			} else {
				cur = nextHour
			}
			continue
		}
		if !s.minutes[cur.Minute()] {
			cur = cur.Add(time.Minute)
			continue
		}
		utc := cur.UTC()
		return &utc, nil
	}
	return nil, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "未来一年内没有匹配的 Cron 执行时间")
}

// NormalizeTimezone returns DefaultTimezone when empty, and validates that tz is a loadable IANA timezone.
func NormalizeTimezone(tz string) (string, *time.Location, error) {
	trimmed := strings.TrimSpace(tz)
	if trimmed == "" {
		trimmed = DefaultTimezone
	}
	loc, err := time.LoadLocation(trimmed)
	if err != nil {
		return "", nil, errno.Newf(http.StatusBadRequest, "INVALID_ARGUMENT", "时区无效: %s", trimmed)
	}
	return trimmed, loc, nil
}

// ParseRunAt parses an RFC3339 or RFC3339Nano timestamp string.
func ParseRunAt(raw string) (time.Time, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return time.Time{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "单次定时任务必须指定 runAt（RFC3339）")
	}
	if t, err := time.Parse(time.RFC3339Nano, trimmed); err == nil {
		return t.UTC(), nil
	}
	t, err := time.Parse(time.RFC3339, trimmed)
	if err != nil {
		return time.Time{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "runAt 必须为合法的 RFC3339 时间格式")
	}
	return t.UTC(), nil
}

// ComputeNextRun validates spec and computes the next run time strictly after `after`.
// For scheduleType "once", returns &t if t.After(after), or (nil, nil) if t is not after `after`.
func ComputeNextRun(spec ScheduleSpec, after time.Time) (*time.Time, error) {
	_, loc, err := NormalizeTimezone(spec.Timezone)
	if err != nil {
		return nil, err
	}

	switch strings.TrimSpace(spec.ScheduleType) {
	case ScheduleTypeCron:
		cron, err := ParseCron(spec.CronExpr)
		if err != nil {
			return nil, err
		}
		return cron.Next(after, loc)

	case ScheduleTypeInterval:
		if spec.IntervalMinutes < MinIntervalMinutes || spec.IntervalMinutes > MaxIntervalMinutes {
			return nil, errno.Newf(http.StatusBadRequest, "INVALID_ARGUMENT", "intervalMinutes 必须在 %d 到 %d 之间", MinIntervalMinutes, MaxIntervalMinutes)
		}
		next := after.UTC().Add(time.Duration(spec.IntervalMinutes) * time.Minute)
		return &next, nil

	case ScheduleTypeOnce:
		t, err := ParseRunAt(spec.RunAt)
		if err != nil {
			return nil, err
		}
		if t.After(after) {
			utc := t.UTC()
			return &utc, nil
		}
		return nil, nil

	default:
		return nil, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "scheduleType 必须为 cron、interval 或 once")
	}
}

// ValidateJobSpec validates non-empty name, prompt, agentID, timezone, and schedule parameters.
func ValidateJobSpec(name, prompt, agentID string, spec ScheduleSpec) (ScheduleSpec, error) {
	if strings.TrimSpace(name) == "" {
		return ScheduleSpec{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "定时任务名称不能为空")
	}
	if strings.TrimSpace(prompt) == "" {
		return ScheduleSpec{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "定时任务提示词不能为空")
	}
	if strings.TrimSpace(agentID) == "" {
		return ScheduleSpec{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "必须指定执行 Agent")
	}

	tz, _, err := NormalizeTimezone(spec.Timezone)
	if err != nil {
		return ScheduleSpec{}, err
	}
	clean := ScheduleSpec{
		ScheduleType: strings.TrimSpace(spec.ScheduleType),
		Timezone:     tz,
	}

	switch clean.ScheduleType {
	case ScheduleTypeCron:
		expr := strings.TrimSpace(spec.CronExpr)
		if _, err := ParseCron(expr); err != nil {
			return ScheduleSpec{}, err
		}
		clean.CronExpr = expr
	case ScheduleTypeInterval:
		if spec.IntervalMinutes < MinIntervalMinutes || spec.IntervalMinutes > MaxIntervalMinutes {
			return ScheduleSpec{}, errno.Newf(http.StatusBadRequest, "INVALID_ARGUMENT", "intervalMinutes 必须在 %d 到 %d 之间", MinIntervalMinutes, MaxIntervalMinutes)
		}
		clean.IntervalMinutes = spec.IntervalMinutes
	case ScheduleTypeOnce:
		t, err := ParseRunAt(spec.RunAt)
		if err != nil {
			return ScheduleSpec{}, err
		}
		clean.RunAt = t.UTC().Format(time.RFC3339)
	default:
		return ScheduleSpec{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "scheduleType 必须为 cron、interval 或 once")
	}

	return clean, nil
}
