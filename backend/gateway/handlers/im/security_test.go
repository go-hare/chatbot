package im

import (
	"encoding/json"
	"testing"
	"time"

	"chatbot/backend/gateway/dto"
	"chatbot/backend/gateway/sse"
)

func TestPublishAgentUpdatedRedactsOwnerSecrets(t *testing.T) {
	hub := sse.NewEventHub()
	defer hub.Close()

	h := New(nil, hub, nil, []byte("test-secret"))
	ch, unsub := hub.Subscribe("ws-default")
	defer unsub()

	ag := dto.AgentSender{
		Kind:                "agent",
		ID:                  "agent-claude",
		WorkspaceID:         "ws-personal",
		OwnerID:             "user-self",
		Name:                "Claude",
		Platform:            "claude",
		MCPConfigJSON:       `{"mcpServers":{"secret":{"env":{"TOKEN":"sk-secret-123"}}}}`,
		MCPConfigRedacted:   false,
		CustomArgs:          []string{"--api-key=secret"},
		MountedWorkspaceIDs: []string{"ws-default"},
		Skills: []dto.SkillEntry{
			{ID: "s1", Key: "public-skill", Name: "Public Skill", Root: "provider", Enabled: true},
			{ID: "s2", Key: "private-disabled", Name: "Private Disabled", Root: "provider", Enabled: false},
		},
		RuntimeSkills: []dto.SkillEntry{
			{ID: "r1", Key: "rt-enabled", Name: "RT Enabled", Root: "universal", Enabled: true},
			{ID: "r2", Key: "rt-disabled", Name: "RT Disabled", Root: "universal", Enabled: false},
		},
	}

	h.publishAgentUpdated(ag)

	select {
	case ev := <-ch:
		if ev.Type != "agent.updated" {
			t.Fatalf("event type = %q, want agent.updated", ev.Type)
		}
		var payload struct {
			Type  string          `json:"type"`
			Agent dto.AgentSender `json:"agent"`
		}
		if err := json.Unmarshal(ev.Data, &payload); err != nil {
			t.Fatalf("unmarshal agent.updated payload failed: %v", err)
		}
		got := payload.Agent
		if got.MCPConfigJSON != "" {
			t.Fatalf("SSE agent.updated leaked mcpConfigJson: %q", got.MCPConfigJSON)
		}
		if !got.MCPConfigRedacted {
			t.Fatal("SSE agent.updated should set mcpConfigRedacted=true")
		}
		if len(got.CustomArgs) != 0 {
			t.Fatalf("SSE agent.updated leaked customArgs: %v", got.CustomArgs)
		}
		if len(got.Skills) != 1 || got.Skills[0].Key != "public-skill" {
			t.Fatalf("SSE agent.updated skills = %+v, want only enabled public-skill", got.Skills)
		}
		if len(got.RuntimeSkills) != 1 || got.RuntimeSkills[0].Key != "rt-enabled" {
			t.Fatalf("SSE agent.updated runtimeSkills = %+v, want only enabled rt-enabled", got.RuntimeSkills)
		}
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for agent.updated SSE event")
	}
}

func TestIsAllowedDaemonWSOrigin(t *testing.T) {
	cases := []struct {
		origin string
		want   bool
	}{
		{"", true},
		{"   ", true},
		{"http://localhost:4200", true},
		{"https://localhost:8443", true},
		{"http://127.0.0.1:4200", true},
		{"http://[::1]:4200", true},
		{"https://evil.example.com", false},
		{"http://localhost.evil.com", false},
		{"http://127.0.0.1.evil.com", false},
		{"ws://localhost:4200", false},
		{"javascript:alert(1)", false},
	}
	for _, tc := range cases {
		if got := isAllowedDaemonWSOrigin(tc.origin); got != tc.want {
			t.Errorf("isAllowedDaemonWSOrigin(%q) = %v, want %v", tc.origin, got, tc.want)
		}
	}
}
