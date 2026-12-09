package sse

import (
	"encoding/json"
	"sync"
)

// Event represents a JSON-encoded real-time SSE payload.
type Event struct {
	Type string
	Data []byte
}

// EventHub fans out workspace-scoped SSE events to connected clients without blocking publishers.
type EventHub struct {
	mu     sync.RWMutex
	closed bool
	subs   map[string]map[chan Event]struct{}
}

func NewEventHub() *EventHub {
	return &EventHub{
		subs: make(map[string]map[chan Event]struct{}),
	}
}

func (h *EventHub) Subscribe(workspaceID string) (<-chan Event, func()) {
	if workspaceID == "" {
		workspaceID = "ws-default"
	}
	ch := make(chan Event, 64)
	h.mu.Lock()
	if h.closed {
		close(ch)
		h.mu.Unlock()
		return ch, func() {}
	}
	if h.subs[workspaceID] == nil {
		h.subs[workspaceID] = make(map[chan Event]struct{})
	}
	h.subs[workspaceID][ch] = struct{}{}
	h.mu.Unlock()

	var once sync.Once
	unsubscribe := func() {
		once.Do(func() {
			h.mu.Lock()
			if set, ok := h.subs[workspaceID]; ok {
				if _, exists := set[ch]; exists {
					delete(set, ch)
					close(ch)
				}
				if len(set) == 0 {
					delete(h.subs, workspaceID)
				}
			}
			h.mu.Unlock()
		})
	}
	return ch, unsubscribe
}

func (h *EventHub) Publish(workspaceID, eventType string, payload any) {
	if workspaceID == "" {
		workspaceID = "ws-default"
	}
	data, err := json.Marshal(payload)
	if err != nil {
		return
	}
	ev := Event{Type: eventType, Data: data}
	h.mu.RLock()
	defer h.mu.RUnlock()
	if h.closed {
		return
	}
	for ch := range h.subs[workspaceID] {
		select {
		case ch <- ev:
		default:
			// Drop if a slow client buffer is full so publishers never block.
		}
	}
}

func (h *EventHub) Close() {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closed {
		return
	}
	h.closed = true
	for ws, set := range h.subs {
		for ch := range set {
			close(ch)
		}
		delete(h.subs, ws)
	}
}
