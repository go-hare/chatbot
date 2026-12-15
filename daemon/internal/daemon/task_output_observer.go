package daemon

import (
	"context"
	"sync"
	"time"

	"chatbot/daemon/pkg/awakeclock"
)

// silentResumeRetireThreshold is how long a RESUMED run must stay completely
// silent before a user cancellation retires its session. Interactive chat users
// typically cancel a wedged resume within 1-2 minutes, so 60s breaks stuck
// resume loops while still keeping instant "oops, wrong message" cancels safe.
const silentResumeRetireThreshold = 60 * time.Second

// taskOutputObserver records when a backend execution started and whether it
// produced any agent output, measured on awakeclock so host suspend does not
// count as silence.
type taskOutputObserver struct {
	clock func() time.Duration

	mu       sync.Mutex
	started  time.Duration
	begun    bool
	observed bool
}

func (o *taskOutputObserver) now() time.Duration {
	if o.clock != nil {
		return o.clock()
	}
	return awakeclock.Now()
}

func (o *taskOutputObserver) begin() {
	if o == nil {
		return
	}
	now := o.now()
	o.mu.Lock()
	o.started = now
	o.begun = true
	o.observed = false
	o.mu.Unlock()
}

func (o *taskOutputObserver) markOutput() {
	if o == nil {
		return
	}
	o.mu.Lock()
	o.observed = true
	o.mu.Unlock()
}

func (o *taskOutputObserver) silentFor() (time.Duration, bool) {
	if o == nil {
		return 0, false
	}
	now := o.now()
	o.mu.Lock()
	defer o.mu.Unlock()
	if !o.begun || o.observed {
		return 0, false
	}
	silent := now - o.started
	if silent < 0 {
		silent = 0
	}
	return silent, true
}

type taskOutputObserverContextKey struct{}

func withTaskOutputObserver(ctx context.Context, o *taskOutputObserver) context.Context {
	return context.WithValue(ctx, taskOutputObserverContextKey{}, o)
}

func taskOutputObserverFromContext(ctx context.Context) *taskOutputObserver {
	o, _ := ctx.Value(taskOutputObserverContextKey{}).(*taskOutputObserver)
	return o
}

func shouldRetireSilentResume(status, priorSessionID string, silent time.Duration, wasSilent bool) bool {
	if priorSessionID == "" || !wasSilent {
		return false
	}
	switch status {
	case "cancelled", "aborted":
	default:
		return false
	}
	return silent >= silentResumeRetireThreshold
}
