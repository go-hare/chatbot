package sse

import (
	"encoding/json"
	"strings"
	"sync"
)

const GlobalScope = "*"

// Event represents a JSON-encoded real-time SSE payload.
type Event struct {
	Type string
	Data []byte
}

// EventHub fans out workspace-scoped and global SSE events to connected clients without blocking publishers.
type EventHub struct {
	mu       sync.RWMutex
	closed   bool
	subs     map[string]map[chan Event]struct{}
	channels map[chan Event][]string
}

func NewEventHub() *EventHub {
	return &EventHub{
		subs:     make(map[string]map[chan Event]struct{}),
		channels: make(map[chan Event][]string),
	}
}

func normalizeTopic(workspaceID string) string {
	trimmed := strings.TrimSpace(workspaceID)
	if trimmed == "" || trimmed == GlobalScope || strings.EqualFold(trimmed, "all") {
		return GlobalScope
	}
	return trimmed
}

func (h *EventHub) Subscribe(workspaceID string) (<-chan Event, func()) {
	return h.SubscribeMany([]string{normalizeTopic(workspaceID)})
}

func (h *EventHub) SubscribeMany(workspaceIDs []string) (<-chan Event, func()) {
	topics := make([]string, 0, len(workspaceIDs))
	seen := make(map[string]bool, len(workspaceIDs))
	for _, raw := range workspaceIDs {
		t := normalizeTopic(raw)
		if !seen[t] {
			seen[t] = true
			topics = append(topics, t)
		}
	}
	if len(topics) == 0 {
		topics = []string{GlobalScope}
	}

	ch := make(chan Event, 64)
	h.mu.Lock()
	if h.closed {
		close(ch)
		h.mu.Unlock()
		return ch, func() {}
	}
	for _, topic := range topics {
		if h.subs[topic] == nil {
			h.subs[topic] = make(map[chan Event]struct{})
		}
		h.subs[topic][ch] = struct{}{}
	}
	h.channels[ch] = topics
	h.mu.Unlock()

	var once sync.Once
	unsubscribe := func() {
		once.Do(func() {
			h.mu.Lock()
			registeredTopics, exists := h.channels[ch]
			if exists {
				for _, topic := range registeredTopics {
					if set, ok := h.subs[topic]; ok {
						delete(set, ch)
						if len(set) == 0 {
							delete(h.subs, topic)
						}
					}
				}
				delete(h.channels, ch)
				close(ch)
			}
			h.mu.Unlock()
		})
	}
	return ch, unsubscribe
}

func (h *EventHub) Publish(workspaceID, eventType string, payload any) {
	if strings.TrimSpace(workspaceID) == "" {
		workspaceID = "ws-default"
	}
	h.PublishMany([]string{workspaceID}, eventType, payload)
}

func (h *EventHub) PublishMany(workspaceIDs []string, eventType string, payload any) {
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
	delivered := make(map[chan Event]struct{})
	deliver := func(set map[chan Event]struct{}) {
		for ch := range set {
			if _, ok := delivered[ch]; ok {
				continue
			}
			delivered[ch] = struct{}{}
			select {
			case ch <- ev:
			default:
				// Drop if a slow client buffer is full so publishers never block.
			}
		}
	}
	for _, raw := range workspaceIDs {
		wsID := strings.TrimSpace(raw)
		if wsID == "" {
			continue
		}
		deliver(h.subs[wsID])
	}
	deliver(h.subs[GlobalScope])
}

func (h *EventHub) Close() {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closed {
		return
	}
	h.closed = true
	for ch := range h.channels {
		close(ch)
		delete(h.channels, ch)
	}
	for ws := range h.subs {
		delete(h.subs, ws)
	}
}
