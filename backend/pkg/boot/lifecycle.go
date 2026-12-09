package boot

import (
	"context"
	"errors"
	"fmt"
	"github.com/cloudwego/hertz/pkg/app/server"
	"github.com/cloudwego/hertz/pkg/app/server/registry"
	"net"
	"os"
	"os/signal"
	"syscall"
	"time"
)

func SignalContext() (context.Context, context.CancelFunc) {
	return signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
}

func ContextExitSignal(ctx context.Context) func() <-chan error {
	exit := make(chan error)
	go func() { <-ctx.Done(); close(exit) }()
	return func() <-chan error { return exit }
}

func closeHertz(h *server.Hertz) error {
	err := h.Close()
	if opts := h.GetOptions(); opts != nil && opts.Listener != nil {
		if closeErr := opts.Listener.Close(); closeErr != nil && !errors.Is(closeErr, net.ErrClosed) {
			err = errors.Join(err, closeErr)
		}
	}
	return err
}

func waitHertzExit(h *server.Hertz, done <-chan error, closeImmediately bool) error {
	var closeErr error
	if closeImmediately {
		closeErr = closeHertz(h)
	}
	select {
	case err := <-done:
		return errors.Join(closeErr, err)
	default:
	}
	ticker := time.NewTicker(time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case err := <-done:
			return errors.Join(closeErr, err)
		case <-ticker.C:
			_ = closeHertz(h)
		}
	}
}

func RunHertz(ctx context.Context, h *server.Hertz) (result error) {
	defer func() { _ = closeHertz(h) }()
	if ctx.Err() != nil {
		return nil
	}
	if opts := h.GetOptions(); opts.Registry != nil {
		defer func() { result = errors.Join(result, opts.Registry.Deregister(opts.RegistryInfo)) }()
	}
	done := make(chan error, 1)
	go func() {
		var runErr error
		defer func() {
			if r := recover(); r != nil {
				if err, ok := r.(error); ok {
					runErr = err
				} else {
					runErr = fmt.Errorf("hertz run panic: %v", r)
				}
			}
			done <- runErr
		}()
		runErr = h.Run()
	}()
	startup := time.NewTicker(time.Millisecond)
	defer startup.Stop()
	for !h.IsRunning() {
		select {
		case err := <-done:
			return err
		case <-startup.C:
		}
	}
	if opts := h.GetOptions(); ctx.Err() == nil && opts.Registry != nil {
		var err error
		if contextual, ok := opts.Registry.(interface {
			RegisterContext(context.Context, *registry.Info) error
		}); ok {
			err = contextual.RegisterContext(ctx, opts.RegistryInfo)
		} else {
			err = opts.Registry.Register(opts.RegistryInfo)
		}
		if err != nil {
			return errors.Join(err, waitHertzExit(h, done, true))
		}
	}
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := h.Shutdown(shutdown); err != nil {
			return errors.Join(err, waitHertzExit(h, done, true))
		}
		return waitHertzExit(h, done, false)
	}
}
