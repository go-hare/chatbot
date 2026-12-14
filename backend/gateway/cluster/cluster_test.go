package cluster

import (
	"context"
	"sync/atomic"
	"testing"
	"time"
)

func TestInMemoryRelayBroadcastsToPeersWithoutSelfEchoAndDedups(t *testing.T) {
	bus := NewInMemoryRelayBus()
	nodeA := bus.NewNode("node-a")
	nodeB := bus.NewNode("node-b")
	defer nodeA.Close()
	defer nodeB.Close()

	var nodeASelfCount atomic.Int32
	var nodeBSSE atomic.Value
	var nodeBDaemonCount atomic.Int32

	nodeA.Start(context.Background(), func(ev SSERelayMessage) {
		nodeASelfCount.Add(1)
	}, func(sig DaemonSignal) {
		nodeASelfCount.Add(1)
	})
	nodeB.Start(context.Background(), func(ev SSERelayMessage) {
		nodeBSSE.Store(ev)
	}, func(sig DaemonSignal) {
		nodeBDaemonCount.Add(1)
	})

	nodeA.PublishSSE([]string{"ws-1"}, true, "message.created", []byte(`{"id":"m1"}`))
	// Publish same EventID twice -> dedup ring must deliver only once
	nodeA.PublishDaemonSignal(DaemonSignal{
		EventID:   "evt-dedup-1",
		Kind:      SignalTaskFinished,
		RuntimeID: "win:claude",
		TaskID:    "task-1",
	})
	nodeA.PublishDaemonSignal(DaemonSignal{
		EventID:   "evt-dedup-1",
		Kind:      SignalTaskFinished,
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
	if nodeBDaemonCount.Load() != 1 {
		t.Fatalf("expected deduped daemon signal count = 1, got %d", nodeBDaemonCount.Load())
	}
}

func TestMemoryLivenessStoreCASNodeOwnershipAndCrossUserIsolation(t *testing.T) {
	ctx := context.Background()
	store := NewMemoryLivenessStore()
	now := time.Date(2026, 12, 14, 10, 0, 0, 0, time.UTC)
	store.nowFunc = func() time.Time { return now }

	// User 1 connects on node-a, then reconnects on node-b before node-a closes
	_ = store.MarkAlive(ctx, RuntimeLiveness{RuntimeID: "win:claude", OwnerID: "user-1", DaemonID: "win", NodeID: "node-a", ConnID: "conn-1"}, 45*time.Second)
	_ = store.MarkAlive(ctx, RuntimeLiveness{RuntimeID: "win:claude", OwnerID: "user-1", DaemonID: "win", NodeID: "node-b", ConnID: "conn-2"}, 45*time.Second)

	// Stale disconnect on node-a MUST NOT erase node-b's live registration!
	_ = store.MarkOffline(ctx, "win:claude", "user-1", "node-a", "conn-1")
	info, alive, err := store.IsAlive(ctx, "win:claude")
	if err != nil || !alive || info.NodeID != "node-b" {
		t.Fatalf("stale node-a MarkOffline erased node-b entry: (%+v, %v, %v)", info, alive, err)
	}

	// Same-node rapid reconnect (node-b conn-2 -> node-b conn-3): stale conn-2 disconnect MUST NOT erase conn-3!
	_ = store.MarkAlive(ctx, RuntimeLiveness{RuntimeID: "win:claude", OwnerID: "user-1", DaemonID: "win", NodeID: "node-b", ConnID: "conn-3"}, 45*time.Second)
	_ = store.MarkOffline(ctx, "win:claude", "user-1", "node-b", "conn-2")
	info, alive, _ = store.IsAlive(ctx, "win:claude")
	if !alive || info.ConnID != "conn-3" {
		t.Fatalf("stale same-node conn-2 erased conn-3 liveness: (%+v, %v)", info, alive)
	}

	// User 2 with colliding runtimeID MUST NOT overwrite or delete User 1's liveness
	_ = store.MarkAlive(ctx, RuntimeLiveness{RuntimeID: "win:claude", OwnerID: "user-2", DaemonID: "win", NodeID: "node-c", ConnID: "conn-4"}, 45*time.Second)
	_ = store.MarkOffline(ctx, "win:claude", "user-2", "node-b", "conn-3")
	info, alive, _ = store.IsAlive(ctx, "win:claude")
	if !alive || info.OwnerID != "user-1" || info.NodeID != "node-b" {
		t.Fatalf("cross-user collision mutated liveness: (%+v, %v)", info, alive)
	}

	// Matching node-b + conn-3 + user-1 deletes cleanly
	_ = store.MarkOffline(ctx, "win:claude", "user-1", "node-b", "conn-3")
	if _, alive, _ := store.IsAlive(ctx, "win:claude"); alive {
		t.Fatal("expected matching node-b conn-3 MarkOffline to delete entry")
	}
}
