package sse_test

import (
	"testing"
	"time"

	"chatbot/backend/gateway/sse"
)

func TestEventHubWorkspaceIsolationAndClose(t *testing.T) {
	hub := sse.NewEventHub()
	ch1, unsub1 := hub.Subscribe("ws-default")
	defer unsub1()
	ch2, unsub2 := hub.Subscribe("ws-default")
	defer unsub2()
	chLab, unsubLab := hub.Subscribe("ws-lab")
	defer unsubLab()

	hub.Publish("ws-default", "message.created", map[string]any{"type": "message.created", "id": "m1"})

	for i, ch := range []<-chan sse.Event{ch1, ch2} {
		select {
		case ev := <-ch:
			if ev.Type != "message.created" {
				t.Fatalf("sub %d unexpected type: %q", i, ev.Type)
			}
		case <-time.After(time.Second):
			t.Fatalf("sub %d timed out waiting for event", i)
		}
	}

	select {
	case ev := <-chLab:
		t.Fatalf("ws-lab subscriber unexpectedly received ws-default event: %+v", ev)
	case <-time.After(30 * time.Millisecond):
	}

	unsub1()
	if _, open := <-ch1; open {
		t.Fatal("unsubscribed channel should be closed")
	}

	hub.Close()
	if _, open := <-ch2; open {
		t.Fatal("hub.Close() should close remaining subscriber channels")
	}
}
