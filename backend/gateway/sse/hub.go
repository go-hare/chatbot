package sse

import (
	"encoding/json"
	"strings"
	"sync"

	"chatbot/backend/gateway/cluster"
	"chatbot/backend/gateway/dto"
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
	relay    cluster.Relay
}

func (h *EventHub) SetRelay(relay cluster.Relay) {
	if h == nil {
		return
	}
	h.mu.Lock()
	h.relay = relay
	h.mu.Unlock()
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
	h.publishToTopics(workspaceIDs, true, eventType, payload)
}

// PublishPrivate delivers an event ONLY to subscribers of the explicitly listed topics,
// never delivering to GlobalScope wildcard subscribers.
func (h *EventHub) PublishPrivate(topics []string, eventType string, payload any) {
	h.publishToTopics(topics, false, eventType, payload)
}

func (h *EventHub) publishToTopics(topics []string, includeGlobal bool, eventType string, payload any) {
	data, err := json.Marshal(payload)
	if err != nil {
		return
	}
	relay := h.deliverLocal(topics, includeGlobal, eventType, data)
	if relay != nil {
		relay.PublishSSE(topics, includeGlobal, eventType, data)
	}
}

// DeliverRemote delivers an SSE event relayed from a peer gateway node strictly
// to local subscribers without re-publishing to the cluster relay.
func (h *EventHub) DeliverRemote(topics []string, includeGlobal bool, eventType string, data []byte) {
	if h == nil {
		return
	}
	_ = h.deliverLocal(topics, includeGlobal, eventType, data)
}

func (h *EventHub) deliverLocal(topics []string, includeGlobal bool, eventType string, data []byte) cluster.Relay {
	ev := Event{Type: eventType, Data: data}
	var overflowed []chan Event
	h.mu.RLock()
	if h.closed {
		h.mu.RUnlock()
		return nil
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
				// Evict slow subscribers whose 64-slot buffer overflowed so they reconnect and resync
				// instead of silently losing streaming deltas.
				overflowed = append(overflowed, ch)
			}
		}
	}
	for _, raw := range topics {
		topic := strings.TrimSpace(raw)
		if topic == "" {
			continue
		}
		deliver(h.subs[topic])
	}
	if includeGlobal {
		deliver(h.subs[GlobalScope])
	}
	relay := h.relay
	h.mu.RUnlock()

	if len(overflowed) > 0 {
		h.mu.Lock()
		for _, ch := range overflowed {
			registeredTopics, exists := h.channels[ch]
			if !exists {
				continue
			}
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
	}
	return relay
}

// IsPrivateGroup reports whether group events must be restricted strictly to human members.
func IsPrivateGroup(g *dto.ChatGroup) bool {
	if g == nil {
		return false
	}
	return g.IsDirect || strings.EqualFold(strings.TrimSpace(g.Visibility), "private")
}

// GroupEventTopics returns the SSE target topics for a group and whether delivery must stay private.
// For direct or private groups, only "user:<id>" topics of human members are returned (never workspaceID).
func GroupEventTopics(g *dto.ChatGroup, fallbackWS string) ([]string, bool) {
	topics := make([]string, 0, 4)
	seen := make(map[string]bool)
	add := func(topic string) {
		topic = strings.TrimSpace(topic)
		if topic == "" || seen[topic] {
			return
		}
		seen[topic] = true
		topics = append(topics, topic)
	}
	if IsPrivateGroup(g) {
		for _, m := range g.Members {
			if m.Kind == "human" && strings.TrimSpace(m.ID) != "" {
				add("user:" + strings.TrimSpace(m.ID))
			}
		}
		return topics, true
	}
	if g != nil && strings.TrimSpace(g.WorkspaceID) != "" {
		add(g.WorkspaceID)
	} else {
		ws := strings.TrimSpace(fallbackWS)
		if ws != "" && ws != GlobalScope && !strings.EqualFold(ws, "all") {
			add(ws)
		}
	}
	if g != nil {
		for _, m := range g.Members {
			if m.Kind == "human" && strings.TrimSpace(m.ID) != "" {
				add("user:" + strings.TrimSpace(m.ID))
			}
		}
	}
	if len(topics) == 0 {
		add("ws-default")
	}
	return topics, false
}

// PublishGroupEvent routes group-scoped SSE events using GroupEventTopics and enforces private delivery
// for direct or private groups.
func (h *EventHub) PublishGroupEvent(g *dto.ChatGroup, fallbackWS, eventType string, payload any) {
	if h == nil {
		return
	}
	topics, private := GroupEventTopics(g, fallbackWS)
	if len(topics) == 0 {
		return
	}
	if private {
		h.PublishPrivate(topics, eventType, payload)
		return
	}
	h.PublishMany(topics, eventType, payload)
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
