package scheduler_test

import (
	"net/http"
	"testing"
	"time"

	"chatbot/backend/gateway/scheduler"
	"chatbot/backend/pkg/errno"
)

func TestComputeNextRunCronExpressionsAndTimezones(t *testing.T) {
	shanghai, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatal(err)
	}
	ny, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}

	cases := []struct {
		name     string
		spec     scheduler.ScheduleSpec
		after    time.Time
		wantTime time.Time
	}{
		{
			name: "every minute strictly after",
			spec: scheduler.ScheduleSpec{
				ScheduleType: scheduler.ScheduleTypeCron,
				CronExpr:     "* * * * *",
				Timezone:     "UTC",
			},
			after:    time.Date(2026, 6, 1, 10, 15, 0, 0, time.UTC),
			wantTime: time.Date(2026, 6, 1, 10, 16, 0, 0, time.UTC),
		},
		{
			name: "every 15 minutes with seconds truncated",
			spec: scheduler.ScheduleSpec{
				ScheduleType: scheduler.ScheduleTypeCron,
				CronExpr:     "*/15 * * * *",
				Timezone:     "UTC",
			},
			after:    time.Date(2026, 6, 1, 10, 15, 42, 0, time.UTC),
			wantTime: time.Date(2026, 6, 1, 10, 30, 0, 0, time.UTC),
		},
		{
			name: "weekdays 09:30 Asia/Shanghai default timezone skips weekend",
			spec: scheduler.ScheduleSpec{
				ScheduleType: scheduler.ScheduleTypeCron,
				CronExpr:     "30 9 * * 1-5",
				Timezone:     "", // defaults to Asia/Shanghai
			},
			// Friday 2026-06-05 10:00 CST -> Monday 2026-06-08 09:30 CST
			after:    time.Date(2026, 6, 5, 10, 0, 0, 0, shanghai),
			wantTime: time.Date(2026, 6, 8, 9, 30, 0, 0, shanghai).UTC(),
		},
		{
			name: "sunday as 7 matches sunday",
			spec: scheduler.ScheduleSpec{
				ScheduleType: scheduler.ScheduleTypeCron,
				CronExpr:     "0 8 * * 7",
				Timezone:     "UTC",
			},
			// Saturday 2026-06-06 12:00 UTC -> Sunday 2026-06-07 08:00 UTC
			after:    time.Date(2026, 6, 6, 12, 0, 0, 0, time.UTC),
			wantTime: time.Date(2026, 6, 7, 8, 0, 0, 0, time.UTC),
		},
		{
			name: "sunday as 0 matches sunday",
			spec: scheduler.ScheduleSpec{
				ScheduleType: scheduler.ScheduleTypeCron,
				CronExpr:     "5,20,45 10 * * 0",
				Timezone:     "UTC",
			},
			after:    time.Date(2026, 6, 7, 10, 10, 0, 0, time.UTC),
			wantTime: time.Date(2026, 6, 7, 10, 20, 0, 0, time.UTC),
		},
		{
			name: "range with step a-b/n",
			spec: scheduler.ScheduleSpec{
				ScheduleType: scheduler.ScheduleTypeCron,
				CronExpr:     "0 9 1-15/5 * *",
				Timezone:     "UTC",
			},
			// days 1, 6, 11 -> after June 2, next is June 6 09:00
			after:    time.Date(2026, 6, 2, 0, 0, 0, 0, time.UTC),
			wantTime: time.Date(2026, 6, 6, 9, 0, 0, 0, time.UTC),
		},
		{
			name: "America/New_York timezone conversion",
			spec: scheduler.ScheduleSpec{
				ScheduleType: scheduler.ScheduleTypeCron,
				CronExpr:     "0 9 * * *",
				Timezone:     "America/New_York",
			},
			after:    time.Date(2026, 6, 1, 8, 30, 0, 0, ny),
			wantTime: time.Date(2026, 6, 1, 9, 0, 0, 0, ny).UTC(),
		},
		{
			name: "both dom and dow restricted uses OR semantics",
			spec: scheduler.ScheduleSpec{
				ScheduleType: scheduler.ScheduleTypeCron,
				CronExpr:     "0 12 15 * 1", // 15th OR Monday
				Timezone:     "UTC",
			},
			// 2026-06-07 is Sunday -> Monday 2026-06-08 matches before the 15th
			after:    time.Date(2026, 6, 7, 13, 0, 0, 0, time.UTC),
			wantTime: time.Date(2026, 6, 8, 12, 0, 0, 0, time.UTC),
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := scheduler.ComputeNextRun(tc.spec, tc.after)
			if err != nil {
				t.Fatalf("ComputeNextRun failed: %v", err)
			}
			if got == nil {
				t.Fatalf("ComputeNextRun returned nil, want %s", tc.wantTime)
			}
			if !got.Equal(tc.wantTime) {
				t.Fatalf("ComputeNextRun = %s, want %s", got.Format(time.RFC3339), tc.wantTime.Format(time.RFC3339))
			}
		})
	}
}

func TestComputeNextRunIntervalAndOnce(t *testing.T) {
	base := time.Date(2026, 6, 1, 10, 0, 0, 0, time.UTC)

	next, err := scheduler.ComputeNextRun(scheduler.ScheduleSpec{
		ScheduleType:    scheduler.ScheduleTypeInterval,
		IntervalMinutes: 30,
	}, base)
	if err != nil || next == nil || !next.Equal(base.Add(30*time.Minute)) {
		t.Fatalf("interval 30m: got=%v err=%v", next, err)
	}

	nextMax, err := scheduler.ComputeNextRun(scheduler.ScheduleSpec{
		ScheduleType:    scheduler.ScheduleTypeInterval,
		IntervalMinutes: 10080,
	}, base)
	if err != nil || nextMax == nil || !nextMax.Equal(base.Add(10080*time.Minute)) {
		t.Fatalf("interval 10080m: got=%v err=%v", nextMax, err)
	}

	future := base.Add(2 * time.Hour)
	onceNext, err := scheduler.ComputeNextRun(scheduler.ScheduleSpec{
		ScheduleType: scheduler.ScheduleTypeOnce,
		RunAt:        future.Format(time.RFC3339),
	}, base)
	if err != nil || onceNext == nil || !onceNext.Equal(future) {
		t.Fatalf("once future: got=%v err=%v", onceNext, err)
	}

	past := base.Add(-1 * time.Minute)
	oncePast, err := scheduler.ComputeNextRun(scheduler.ScheduleSpec{
		ScheduleType: scheduler.ScheduleTypeOnce,
		RunAt:        past.Format(time.RFC3339),
	}, base)
	if err != nil || oncePast != nil {
		t.Fatalf("once past should return (nil, nil), got=(%v, %v)", oncePast, err)
	}
}

func TestInvalidScheduleSpecsRejected(t *testing.T) {
	base := time.Date(2026, 6, 1, 10, 0, 0, 0, time.UTC)

	invalidSpecs := []struct {
		name string
		spec scheduler.ScheduleSpec
	}{
		{"bad schedule type", scheduler.ScheduleSpec{ScheduleType: "weekly"}},
		{"bad timezone", scheduler.ScheduleSpec{ScheduleType: "interval", IntervalMinutes: 5, Timezone: "Mars/Olympus"}},
		{"cron 4 fields", scheduler.ScheduleSpec{ScheduleType: "cron", CronExpr: "* * * *"}},
		{"cron 6 fields", scheduler.ScheduleSpec{ScheduleType: "cron", CronExpr: "* * * * * *"}},
		{"cron minute out of range", scheduler.ScheduleSpec{ScheduleType: "cron", CronExpr: "60 * * * *"}},
		{"cron hour out of range", scheduler.ScheduleSpec{ScheduleType: "cron", CronExpr: "0 24 * * *"}},
		{"cron dom zero", scheduler.ScheduleSpec{ScheduleType: "cron", CronExpr: "0 0 0 * *"}},
		{"cron month 13", scheduler.ScheduleSpec{ScheduleType: "cron", CronExpr: "0 0 1 13 *"}},
		{"cron dow 8", scheduler.ScheduleSpec{ScheduleType: "cron", CronExpr: "0 0 * * 8"}},
		{"cron reversed range", scheduler.ScheduleSpec{ScheduleType: "cron", CronExpr: "30-10 * * * *"}},
		{"cron zero step", scheduler.ScheduleSpec{ScheduleType: "cron", CronExpr: "*/0 * * * *"}},
		{"cron empty comma part", scheduler.ScheduleSpec{ScheduleType: "cron", CronExpr: "1,,5 * * * *"}},
		{"interval zero", scheduler.ScheduleSpec{ScheduleType: "interval", IntervalMinutes: 0}},
		{"interval negative", scheduler.ScheduleSpec{ScheduleType: "interval", IntervalMinutes: -10}},
		{"interval exceeds max", scheduler.ScheduleSpec{ScheduleType: "interval", IntervalMinutes: 10081}},
		{"once empty runAt", scheduler.ScheduleSpec{ScheduleType: "once", RunAt: ""}},
		{"once invalid format", scheduler.ScheduleSpec{ScheduleType: "once", RunAt: "2026-06-01 10:00:00"}},
	}

	for _, tc := range invalidSpecs {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := scheduler.ComputeNextRun(tc.spec, base); err == nil {
				t.Fatalf("expected error for %s, got nil", tc.name)
			} else if errno.Code(err) != http.StatusBadRequest || errno.Reason(err) != "INVALID_ARGUMENT" {
				t.Fatalf("expected 400 INVALID_ARGUMENT for %s, got code=%d reason=%q err=%v", tc.name, errno.Code(err), errno.Reason(err), err)
			}
		})
	}

	// ValidateJobSpec rejects empty name, prompt, agentId
	validSpec := scheduler.ScheduleSpec{ScheduleType: "interval", IntervalMinutes: 10}
	if _, err := scheduler.ValidateJobSpec("", "prompt", "agent-1", validSpec); errno.Code(err) != http.StatusBadRequest {
		t.Fatalf("empty name should fail 400, got %v", err)
	}
	if _, err := scheduler.ValidateJobSpec("name", "  ", "agent-1", validSpec); errno.Code(err) != http.StatusBadRequest {
		t.Fatalf("empty prompt should fail 400, got %v", err)
	}
	if _, err := scheduler.ValidateJobSpec("name", "prompt", "", validSpec); errno.Code(err) != http.StatusBadRequest {
		t.Fatalf("empty agentId should fail 400, got %v", err)
	}
}
