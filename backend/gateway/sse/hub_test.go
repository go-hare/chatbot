package sse_test

import (
	"slices"
	"testing"
	"time"

	"chatbot/backend/gateway/dto"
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

func TestEventHubPublishPrivateAndGroupEventTopics(t *testing.T) {
	hub := sse.NewEventHub()
	defer hub.Close()

	chGlobal, unsubGlobal := hub.Subscribe(sse.GlobalScope)
	defer unsubGlobal()
	chWS, unsubWS := hub.Subscribe("ws-default")
	defer unsubWS()
	chA, unsubA := hub.Subscribe("user:user-a")
	defer unsubA()
	chB, unsubB := hub.Subscribe("user:user-b")
	defer unsubB()

	// PublishPrivate must deliver ONLY to listed topics and skip GlobalScope.
	hub.PublishPrivate([]string{"user:user-a", "user:user-b"}, "contacts.updated", map[string]any{"type": "contacts.updated"})
	for name, ch := range map[string]<-chan sse.Event{"user-a": chA, "user-b": chB} {
		select {
		case ev := <-ch:
			if ev.Type != "contacts.updated" {
				t.Fatalf("%s got unexpected event: %+v", name, ev)
			}
		case <-time.After(time.Second):
			t.Fatalf("%s timed out waiting for private event", name)
		}
	}
	for name, ch := range map[string]<-chan sse.Event{"global": chGlobal, "ws-default": chWS} {
		select {
		case ev := <-ch:
			t.Fatalf("%s unexpectedly received private event: %+v", name, ev)
		case <-time.After(30 * time.Millisecond):
		}
	}

	// GroupEventTopics: direct or private group emits ONLY human user:<id> topics (never workspaceID).
	dm := &dto.ChatGroup{
		ID:          "grp-dm",
		WorkspaceID: "ws-default",
		IsDirect:    true,
		Visibility:  "public",
		Members: []dto.Sender{
			{Kind: "human", ID: "user-a"},
			{Kind: "human", ID: "user-b"},
			{Kind: "agent", ID: "agent-claude"},
		},
	}
	dmTopics, dmPriv := sse.GroupEventTopics(dm, "ws-default")
	if !dmPriv || !slices.Equal(dmTopics, []string{"user:user-a", "user:user-b"}) {
		t.Fatalf("DM GroupEventTopics = (%v, %v), want ([user:user-a user:user-b], true)", dmTopics, dmPriv)
	}

	privGrp := &dto.ChatGroup{
		ID:          "grp-priv",
		WorkspaceID: "ws-default",
		Visibility:  "private",
		Members:     []dto.Sender{{Kind: "human", ID: "user-a"}},
	}
	privTopics, isPriv := sse.GroupEventTopics(privGrp, "ws-default")
	if !isPriv || !slices.Equal(privTopics, []string{"user:user-a"}) {
		t.Fatalf("private GroupEventTopics = (%v, %v), want ([user:user-a], true)", privTopics, isPriv)
	}

	pubGrp := &dto.ChatGroup{
		ID:          "grp-pub",
		WorkspaceID: "ws-default",
		Visibility:  "public",
		Members:     []dto.Sender{{Kind: "human", ID: "user-a"}},
	}
	pubTopics, pubPriv := sse.GroupEventTopics(pubGrp, "ws-default")
	if pubPriv || !slices.Equal(pubTopics, []string{"ws-default", "user:user-a"}) {
		t.Fatalf("public GroupEventTopics = (%v, %v), want ([ws-default user:user-a], false)", pubTopics, pubPriv)
	}
}

func TestEventHubSlowSubscriberEvictedOnBufferOverflow(t *testing.T) {
	hub := sse.NewEventHub()
	defer hub.Close()

	slowCh, unsubSlow := hub.Subscribe("ws-overflow")
	defer unsubSlow()
	fastCh, unsubFast := hub.Subscribe("ws-overflow")
	defer unsubFast()

	// Drain fastCh concurrently while letting slowCh fill past its 64-slot buffer.
	fastDone := make(chan int, 1)
	go func() {
		count := 0
		for range fastCh {
			count++
			if count == 70 {
				break
			}
		}
		fastDone <- count
	}()

	for i := 0; i < 70; i++ {
		hub.Publish("ws-overflow", "message.part.delta", map[string]any{"seq": i})
	}

	// slowCh must have been evicted and closed once its 64-slot buffer overflowed.
	drained := 0
	closed := false
	timeout := time.After(time.Second)
	for {
		select {
		case _, ok := <-slowCh:
			if !ok {
				closed = true
				goto doneDrain
			}
			drained++
		case <-timeout:
			t.Fatalf("timed out waiting for overflowed slow subscriber channel to close (drained=%d)", drained)
		}
	}
doneDrain:
	if !closed {
		t.Fatal("expected overflowed slow subscriber channel to be closed")
	}
	select {
	case n := <-fastDone:
		if n != 70 {
			t.Fatalf("fast subscriber received %d events, want 70", n)
		}
	case <-time.After(time.Second):
		t.Fatal("fast subscriber timed out")
	}
}
