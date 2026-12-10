package daemon

import "context"

// taskSlotLease belongs to one task goroutine. A parked task keeps its task
// ownership but returns execution capacity, then may resume on a different index.
type taskSlotLease struct {
	slots  chan int
	wakeup chan struct{}
	index  int
	held   bool
}

func newTaskSlotLease(slots chan int, index int, wakeup chan struct{}) *taskSlotLease {
	return &taskSlotLease{slots: slots, wakeup: wakeup, index: index, held: true}
}

func signalPollerWakeup(ch chan struct{}) {
	if ch == nil {
		return
	}
	select {
	case ch <- struct{}{}:
	default:
	}
}

func (s *taskSlotLease) release() {
	if !s.held {
		return
	}
	s.held = false
	s.slots <- s.index
	signalPollerWakeup(s.wakeup)
}

// releaseUnused returns an unallocated slot lease to the semaphore without
// signalling pollWakeup, avoiding a tight self-waking poll loop when no task
// was claimed for the slot.
func (s *taskSlotLease) releaseUnused() {
	if !s.held {
		return
	}
	s.held = false
	s.slots <- s.index
}

func (s *taskSlotLease) acquire(ctx context.Context) error {
	if acquired, err := s.tryAcquire(ctx); acquired || err != nil {
		return err
	}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case index := <-s.slots:
		return s.adopt(ctx, index)
	}
}

func (s *taskSlotLease) tryAcquire(ctx context.Context) (bool, error) {
	if err := ctx.Err(); err != nil {
		return false, err
	}
	if s.held {
		return true, nil
	}
	select {
	case index := <-s.slots:
		err := s.adopt(ctx, index)
		return err == nil, err
	default:
		return false, nil
	}
}

func (s *taskSlotLease) adopt(ctx context.Context, index int) error {
	s.index = index
	s.held = true
	if err := ctx.Err(); err != nil {
		s.release()
		return err
	}
	return nil
}
