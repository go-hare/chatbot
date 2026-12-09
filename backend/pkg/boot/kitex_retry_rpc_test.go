package boot

import (
	"context"
	"errors"
	"net"
	"sync/atomic"
	"testing"
	"time"

	"github.com/cloudwego/kitex/client"
	"github.com/cloudwego/kitex/server"

	"chatbot/backend/kitex_gen/im"
	"chatbot/backend/kitex_gen/im/imservice"
)

type retryCountingPing struct {
	im.IMService
	calls       atomic.Int64
	release     <-chan struct{}
	lateSuccess bool
}

func (s *retryCountingPing) CreateWorkspace(_ context.Context, req *im.CreateWorkspaceRequest) (*im.Workspace, error) {
	if req.GetName() == "ready" {
		return &im.Workspace{Name: "ready"}, nil
	}
	s.calls.Add(1)
	<-s.release
	if s.lateSuccess {
		return &im.Workspace{Name: "late response"}, nil
	}
	return nil, errors.New("test request ended after client timeout")
}

func TestKitexDisableFailureRetryCountsActualLocalRPCs(t *testing.T) {
	verifyKitexFailureRetryLocalRPCCounts(t, false)
}

func verifyKitexFailureRetryLocalRPCCounts(t *testing.T, lateSuccess bool) {
	for _, tc := range []struct {
		name     string
		disabled bool
		want     int64
	}{{"default", false, 3}, {"disabled", true, 1}} {
		t.Run(tc.name, func(t *testing.T) {
			listener, err := net.Listen("tcp", "127.0.0.1:0")
			if err != nil {
				t.Fatal(err)
			}
			release := make(chan struct{})
			handler := &retryCountingPing{release: release, lateSuccess: lateSuccess}
			srv := imservice.NewServer(handler, server.WithListener(listener), server.WithExitWaitTime(time.Second))
			done := make(chan error, 1)
			go func() { done <- srv.Run() }()
			t.Cleanup(func() {
				close(release)
				if err := srv.Stop(); err != nil {
					t.Errorf("stop test RPC: %v", err)
				}
				select {
				case err := <-done:
					if err != nil {
						t.Errorf("test RPC exited: %v", err)
					}
				case <-time.After(3 * time.Second):
					t.Error("test RPC did not exit")
				}
			})
			opts, err := KitexClientOptionsFrom(KitexClientSpec{DirectAddr: listener.Addr().String(), DisableFailureRetry: tc.disabled})
			if err != nil {
				t.Fatal(err)
			}
			opts = append(opts, client.WithRPCTimeout(50*time.Millisecond))
			c, err := imservice.NewClient("retry-test-"+tc.name, opts...)
			if err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			for {
				if r, err := c.CreateWorkspace(ctx, &im.CreateWorkspaceRequest{Name: "ready"}); err == nil && r.Name == "ready" {
					break
				}
				select {
				case <-ctx.Done():
					t.Fatal("local RPC never became ready")
				case <-time.After(10 * time.Millisecond):
				}
			}
			if _, err := c.CreateWorkspace(ctx, &im.CreateWorkspaceRequest{Name: "timeout"}); err == nil {
				t.Fatal("blocked RPC unexpectedly succeeded")
			}
			if got := handler.calls.Load(); got != tc.want {
				t.Fatalf("actual server calls=%d, want %d (DisableFailureRetry=%v)", got, tc.want, tc.disabled)
			}
		})
	}
}
