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

func TestEventHubGlobalAndMultiWorkspaceFanout(t *testing.T) {
	hub := sse.NewEventHub()
	defer hub.Close()

	chWildcard, unsubWildcard := hub.Subscribe("*")
	defer unsubWildcard()
	chMulti, unsubMulti := hub.SubscribeMany([]string{"ws-personal", "ws-default"})
	defer unsubMulti()
	chLabOnly, unsubLab := hub.Subscribe("ws-lab")
	defer unsubLab()

	// Publish to ws-personal -> wildcard and multi receive it; ws-lab does not
	hub.Publish("ws-personal", "message.created", map[string]any{"type": "message.created", "workspaceId": "ws-personal"})
	for name, ch := range map[string]<-chan sse.Event{"wildcard": chWildcard, "multi": chMulti} {
		select {
		case ev := <-ch:
			if ev.Type != "message.created" {
				t.Fatalf("%s unexpected event type: %q", name, ev.Type)
			}
		case <-time.After(time.Second):
			t.Fatalf("%s timed out waiting for ws-personal event", name)
		}
	}
	select {
	case ev := <-chLabOnly:
		t.Fatalf("ws-lab subscriber unexpectedly received ws-personal event: %+v", ev)
	case <-time.After(25 * time.Millisecond):
	}

	// Publish to ws-lab -> wildcard and ws-lab receive it; multi(personal+default) does not
	hub.Publish("ws-lab", "group.updated", map[string]any{"type": "group.updated", "workspaceId": "ws-lab"})
	for name, ch := range map[string]<-chan sse.Event{"wildcard": chWildcard, "lab": chLabOnly} {
		select {
		case ev := <-ch:
			if ev.Type != "group.updated" {
				t.Fatalf("%s unexpected event type: %q", name, ev.Type)
			}
		case <-time.After(time.Second):
			t.Fatalf("%s timed out waiting for ws-lab event", name)
		}
	}
	select {
	case ev := <-chMulti:
		t.Fatalf("multi(personal+default) unexpectedly received ws-lab event: %+v", ev)
	case <-time.After(25 * time.Millisecond):
	}

	// PublishMany across [ws-personal, ws-default, ws-lab] delivers at most ONCE to multi & wildcard
	hub.PublishMany([]string{"ws-personal", "ws-default", "ws-lab"}, "agent.updated", map[string]any{"type": "agent.updated", "id": "agent-claude"})
	for name, ch := range map[string]<-chan sse.Event{"wildcard": chWildcard, "multi": chMulti, "lab": chLabOnly} {
		select {
		case ev := <-ch:
			if ev.Type != "agent.updated" {
				t.Fatalf("%s unexpected event type: %q", name, ev.Type)
			}
		case <-time.After(time.Second):
			t.Fatalf("%s timed out waiting for PublishMany event", name)
		}
		select {
		case dup := <-ch:
			t.Fatalf("%s received duplicate event from PublishMany: %+v", name, dup)
		case <-time.After(25 * time.Millisecond):
		}
	}

	// Unsubscribing multi-workspace channel closes cleanly without panic
	unsubMulti()
	unsubMulti()
	if _, open := <-chMulti; open {
		t.Fatal("multi-workspace channel should be closed after unsubscribe")
	}
}

func TestEventHubSubscribeManyEmptyReceivesZeroEvents(t *testing.T) {
	hub := sse.NewEventHub()

	chNil, unsubNil := hub.SubscribeMany(nil)
	defer unsubNil()
	chEmpty, unsubEmpty := hub.SubscribeMany([]string{})
	defer unsubEmpty()

	hub.Publish("ws-default", "message.created", map[string]any{"type": "message.created", "id": "m1"})
	hub.Publish("ws-lab", "group.updated", map[string]any{"type": "group.updated", "id": "g1"})
	hub.PublishMany([]string{"ws-personal", "ws-default", "ws-lab"}, "agent.updated", map[string]any{"type": "agent.updated"})

	for name, ch := range map[string]<-chan sse.Event{"nil": chNil, "empty": chEmpty} {
		select {
		case ev := <-ch:
			t.Fatalf("SubscribeMany(%s) unexpectedly received cross-tenant event: %+v", name, ev)
		case <-time.After(40 * time.Millisecond):
		}
	}

	unsubNil()
	if _, open := <-chNil; open {
		t.Fatal("SubscribeMany(nil) channel should close after unsubscribe")
	}

	hub.Close()
	if _, open := <-chEmpty; open {
		t.Fatal("SubscribeMany([]) channel should close after hub.Close()")
	}
}
