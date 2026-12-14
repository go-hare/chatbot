package cluster

import (
	"context"
	"sync/atomic"
	"testing"
	"time"
)

func TestInMemoryRelayBroadcastsToPeersWithoutSelfEcho(t *testing.T) {
	bus := NewInMemoryRelayBus()
	nodeA := bus.NewNode("node-a")
	nodeB := bus.NewNode("node-b")
	defer nodeA.Close()
	defer nodeB.Close()

	var nodeASelfCount atomic.Int32
	var nodeBSSE atomic.Value
	var nodeBDaemon atomic.Value

	nodeA.Start(context.Background(), func(ev SSERelayMessage) {
		nodeASelfCount.Add(1)
	}, func(sig DaemonSignal) {
		nodeASelfCount.Add(1)
	})
	nodeB.Start(context.Background(), func(ev SSERelayMessage) {
		nodeBSSE.Store(ev)
	}, func(sig DaemonSignal) {
		nodeBDaemon.Store(sig)
	})

	nodeA.PublishSSE([]string{"ws-1"}, true, "message.created", []byte(`{"id":"m1"}`))
	nodeA.PublishDaemonSignal(DaemonSignal{
		Kind:      SignalTaskAvailable,
		RuntimeID: "win:claude",
		TaskID:    "task-1",
	})

	if nodeASelfCount.Load() != 0 {
		t.Fatalf("nodeA must not receive its own relayed messages, got %d", nodeASelfCount.Load())
	}
	gotSSE, ok := nodeBSSE.Load().(SSERelayMessage)
	if !ok || gotSSE.EventType != "message.created" || string(gotSSE.Data) != `{"id":"m1"}` {
		t.Fatalf("unexpected SSE relay on nodeB: %+v", gotSSE)
	}
	gotSig, ok := nodeBDaemon.Load().(DaemonSignal)
	if !ok || gotSig.Kind != SignalTaskAvailable || gotSig.RuntimeID != "win:claude" || gotSig.TaskID != "task-1" {
		t.Fatalf("unexpected daemon signal on nodeB: %+v", gotSig)
	}
}

func TestMemoryLivenessStoreTTLAndOffline(t *testing.T) {
	ctx := context.Background()
	store := NewMemoryLivenessStore()
	now := time.Date(2026, 12, 14, 10, 0, 0, 0, time.UTC)
	store.nowFunc = func() time.Time { return now }

	if err := store.MarkAlive(ctx, RuntimeLiveness{
		RuntimeID: "win:claude",
		OwnerID:   "user-1",
		DaemonID:  "win",
		BootID:    "boot-1",
	}, 45*time.Second); err != nil {
		t.Fatalf("MarkAlive failed: %v", err)
	}
	info, alive, err := store.IsAlive(ctx, "win:claude")
	if err != nil || !alive || info.DaemonID != "win" {
		t.Fatalf("IsAlive = (%+v, %v, %v)", info, alive, err)
	}
	list, err := store.ListAliveForOwner(ctx, "user-1")
	if err != nil || len(list) != 1 {
		t.Fatalf("ListAliveForOwner = (%+v, %v)", list, err)
	}

	// Expire TTL
	now = now.Add(46 * time.Second)
	if _, alive, _ := store.IsAlive(ctx, "win:claude"); alive {
		t.Fatal("expected liveness to expire after TTL")
	}
}
