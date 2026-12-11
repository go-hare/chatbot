package router_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"testing"
	"time"

	imhandler "chatbot/backend/gateway/handlers/im"
	"chatbot/backend/gateway/router"
	"chatbot/backend/gateway/scheduler"
	"chatbot/backend/gateway/sse"
	"chatbot/backend/kitex_gen/im"
	"chatbot/backend/services/im/dao"
	"chatbot/backend/services/im/logic"
	imsvc "chatbot/backend/services/im/service"
	"github.com/cloudwego/hertz/pkg/app/server"
	"github.com/cloudwego/hertz/pkg/common/ut"
	"github.com/cloudwego/kitex/client/callopt"
)

func (c *localIMClient) UpdateWorkspace(ctx context.Context, req *im.UpdateWorkspaceRequest, _ ...callopt.Option) (*im.Workspace, error) {
	return c.srv.UpdateWorkspace(ctx, req)
}

func (c *localIMClient) CreateWorkspaceInvite(ctx context.Context, req *im.CreateWorkspaceInviteRequest, _ ...callopt.Option) (*im.WorkspaceInvite, error) {
	return c.srv.CreateWorkspaceInvite(ctx, req)
}

func (c *localIMClient) UpdateAgentConfig(ctx context.Context, req *im.UpdateAgentConfigRequest, _ ...callopt.Option) (*im.AgentSender, error) {
	return c.srv.UpdateAgentConfig(ctx, req)
}

func (c *localIMClient) RecallMessage(ctx context.Context, req *im.RecallMessageRequest, _ ...callopt.Option) (*im.ChatMessage, error) {
	return c.srv.RecallMessage(ctx, req)
}

func TestSecurityWorkspaceMembershipSSEAndCleanup(t *testing.T) {
	type apiEnv struct {
		Code   int             `json:"code"`
		Reason string          `json:"reason"`
		Msg    string          `json:"msg"`
		Data   json.RawMessage `json:"data"`
	}

	secret := []byte("security-router-test-secret")
	h := server.New(server.WithHandleMethodNotAllowed(true))
	hub := sse.NewEventHub()
	defer hub.Close()
	store := dao.NewMemoryStore()
	cli := &localIMClient{srv: imsvc.New(logic.New(store))}
	responder := sse.NewAgentResponder(cli, hub)
	handler := imhandler.New(cli, hub, responder, secret)
	handler.SetWorkspaceMemberRemover(store)

	schedStore := scheduler.NewMemoryStore()
	schedEng := scheduler.NewEngine(schedStore, cli, hub, handler.DaemonHub(), responder)
	handler.SetScheduler(schedEng)
	router.Register(h, handler, secret)

	doJSON := func(method, path, body string, headers ...ut.Header) (*ut.ResponseRecorder, apiEnv) {
		t.Helper()
		var b *ut.Body
		if body != "" {
			b = &ut.Body{Body: bytes.NewBufferString(body), Len: len(body)}
		}
		allHeaders := append([]ut.Header{{Key: "Content-Type", Value: "application/json"}}, headers...)
		w := ut.PerformRequest(h.Engine, method, path, b, allHeaders...)
		var out apiEnv
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatalf("%s %s invalid json (%d): %v (%s)", method, path, w.Code, err, w.Body.String())
		}
		return w, out
	}

	login := func(identifier string) ut.Header {
		t.Helper()
		w, env := doJSON(http.MethodPost, "/api/v1/auth/login", `{"identifier":"`+identifier+`","password":"password123"}`)
		if w.Code != http.StatusOK {
			t.Fatalf("login(%s) failed: %d %s", identifier, w.Code, w.Body.String())
		}
		var data struct {
			Token string `json:"token"`
		}
		if err := json.Unmarshal(env.Data, &data); err != nil || data.Token == "" {
			t.Fatalf("login(%s) invalid token: %s", identifier, env.Data)
		}
		return ut.Header{Key: "Authorization", Value: "Bearer " + data.Token}
	}

	selfAuth := login("lin@chatbot.local")
	zhouAuth := login("zhou@chatbot.local")

	t.Run("non-member workspace invites members update and SSE stream return 403", func(t *testing.T) {
		// user-zhou is NOT a member of ws-personal.
		for _, tc := range []struct {
			name   string
			method string
			path   string
			body   string
		}{
			{"create invite", http.MethodPost, "/api/v1/workspaces/ws-personal/invites", ""},
			{"list members", http.MethodGet, "/api/v1/workspaces/ws-personal/members", ""},
			{"update workspace", http.MethodPatch, "/api/v1/workspaces/ws-personal", `{"name":"Hijacked"}`},
			{"sse stream specific workspace", http.MethodGet, "/api/v1/events/stream?workspaceId=ws-personal", ""},
		} {
			t.Run(tc.name, func(t *testing.T) {
				w, env := doJSON(tc.method, tc.path, tc.body, zhouAuth)
				if w.Code != http.StatusForbidden || env.Reason != "FORBIDDEN" {
					t.Fatalf("%s as non-member = %d %s, want 403 FORBIDDEN", tc.name, w.Code, w.Body.String())
				}
			})
		}

		// Member (user-self) succeeds on ws-personal.
		wInv, _ := doJSON(http.MethodPost, "/api/v1/workspaces/ws-personal/invites", "", selfAuth)
		if wInv.Code != http.StatusOK {
			t.Fatalf("member create invite failed: %d %s", wInv.Code, wInv.Body.String())
		}
		wMem, _ := doJSON(http.MethodGet, "/api/v1/workspaces/ws-personal/members", "", selfAuth)
		if wMem.Code != http.StatusOK {
			t.Fatalf("member list members failed: %d %s", wMem.Code, wMem.Body.String())
		}
	})

	t.Run("UpdateAgentConfig returns full config to owner but redacts SSE broadcast", func(t *testing.T) {
		ch, unsub := hub.Subscribe("ws-default")
		defer unsub()

		secretMCP := `{"mcpServers":{"internal":{"token":"super-secret-token"}}}`
		body := `{"mcpConfigJson":` + mustQuoteJSON(secretMCP) + `,"customArgs":["--secret-flag"]}`
		w, env := doJSON(http.MethodPatch, "/api/v1/agents/agent-claude/config", body, selfAuth, ut.Header{Key: "X-Workspace-ID", Value: "ws-default"})
		if w.Code != http.StatusOK {
			t.Fatalf("UpdateAgentConfig failed: %d %s", w.Code, w.Body.String())
		}
		var respAgent struct {
			MCPConfigJSON string   `json:"mcpConfigJson"`
			CustomArgs    []string `json:"customArgs"`
		}
		if err := json.Unmarshal(env.Data, &respAgent); err != nil {
			t.Fatalf("unmarshal response agent failed: %v", err)
		}
		if respAgent.MCPConfigJSON != secretMCP {
			t.Fatalf("owner HTTP response mcpConfigJson = %q, want %q", respAgent.MCPConfigJSON, secretMCP)
		}

		select {
		case ev := <-ch:
			if ev.Type != "agent.updated" {
				t.Fatalf("unexpected SSE event type: %q", ev.Type)
			}
			var payload struct {
				Agent struct {
					MCPConfigJSON     string   `json:"mcpConfigJson"`
					MCPConfigRedacted bool     `json:"mcpConfigRedacted"`
					CustomArgs        []string `json:"customArgs"`
					Skills            []struct {
						Enabled bool `json:"enabled"`
					} `json:"skills"`
				} `json:"agent"`
			}
			if err := json.Unmarshal(ev.Data, &payload); err != nil {
				t.Fatalf("unmarshal SSE payload failed: %v", err)
			}
			if payload.Agent.MCPConfigJSON != "" || !payload.Agent.MCPConfigRedacted || len(payload.Agent.CustomArgs) != 0 {
				t.Fatalf("SSE agent.updated leaked secrets: %+v", payload.Agent)
			}
			for _, sk := range payload.Agent.Skills {
				if !sk.Enabled {
					t.Fatalf("SSE agent.updated leaked disabled skill: %+v", payload.Agent.Skills)
				}
			}
		case <-time.After(time.Second):
			t.Fatal("timed out waiting for agent.updated SSE event")
		}
	})

	t.Run("RecallMessage rejects non-sender with 403", func(t *testing.T) {
		wSend, sendEnv := doJSON(http.MethodPost, "/api/v1/groups/grp-arch/messages", `{"text":"我的消息","opKey":"op-router-recall-1"}`, selfAuth, ut.Header{Key: "X-Workspace-ID", Value: "ws-default"})
		if wSend.Code != http.StatusOK {
			t.Fatalf("SendMessage failed: %d %s", wSend.Code, wSend.Body.String())
		}
		var sent struct {
			Seq int64 `json:"seq"`
		}
		if err := json.Unmarshal(sendEnv.Data, &sent); err != nil || sent.Seq <= 0 {
			t.Fatalf("invalid sent message: %s", sendEnv.Data)
		}

		recallPath := "/api/v1/groups/grp-arch/messages/" + itoa64(sent.Seq) + "/recall"
		wForbidden, fEnv := doJSON(http.MethodPost, recallPath, "", zhouAuth, ut.Header{Key: "X-Workspace-ID", Value: "ws-default"})
		if wForbidden.Code != http.StatusForbidden || fEnv.Reason != "FORBIDDEN" {
			t.Fatalf("non-sender recall = %d %s, want 403 FORBIDDEN", wForbidden.Code, wForbidden.Body.String())
		}

		wOK, _ := doJSON(http.MethodPost, recallPath, "", selfAuth, ut.Header{Key: "X-Workspace-ID", Value: "ws-default"})
		if wOK.Code != http.StatusOK {
			t.Fatalf("sender recall failed: %d %s", wOK.Code, wOK.Body.String())
		}
	})

	t.Run("RemoveWorkspaceMember cleans groups, deletes scheduled jobs, and broadcasts SSE", func(t *testing.T) {
		now := time.Now().UTC()
		next := now.Add(time.Hour)
		// Create 3 scheduled jobs:
		// 1) owned by user-zhou in ws-default -> MUST be deleted
		// 2) owned by user-self in ws-default targeting agent-claude -> MUST remain
		// 3) owned by user-zhou in ws-lab -> MUST remain
		for _, job := range []scheduler.ScheduledJob{
			{
				ID: "sjob-zhou-def", WorkspaceID: "ws-default", GroupID: "grp-arch",
				Name: "Zhou Job", Prompt: "ping", AgentID: "agent-kimi", OwnerID: "user-zhou",
				ScheduleType: scheduler.ScheduleTypeInterval, IntervalMinutes: 60, Timezone: scheduler.DefaultTimezone,
				Enabled: true, NextRunAt: &next, CreatedAt: now, UpdatedAt: now,
			},
			{
				ID: "sjob-self-def", WorkspaceID: "ws-default", GroupID: "grp-arch",
				Name: "Self Job", Prompt: "ping", AgentID: "agent-claude", OwnerID: "user-self",
				ScheduleType: scheduler.ScheduleTypeInterval, IntervalMinutes: 60, Timezone: scheduler.DefaultTimezone,
				Enabled: true, NextRunAt: &next, CreatedAt: now, UpdatedAt: now,
			},
			{
				ID: "sjob-zhou-lab", WorkspaceID: "ws-lab", GroupID: "grp-lab",
				Name: "Zhou Lab Job", Prompt: "ping", AgentID: "agent-kimi", OwnerID: "user-zhou",
				ScheduleType: scheduler.ScheduleTypeInterval, IntervalMinutes: 60, Timezone: scheduler.DefaultTimezone,
				Enabled: true, NextRunAt: &next, CreatedAt: now, UpdatedAt: now,
			},
		} {
			if _, err := schedStore.Create(context.Background(), job); err != nil {
				t.Fatalf("seed scheduled job %s failed: %v", job.ID, err)
			}
		}

		ch, unsub := hub.Subscribe("ws-default")
		defer unsub()

		wDel, _ := doJSON(http.MethodDelete, "/api/v1/workspaces/ws-default/members/user-zhou", "", selfAuth)
		if wDel.Code != http.StatusOK {
			t.Fatalf("RemoveWorkspaceMember failed: %d %s", wDel.Code, wDel.Body.String())
		}

		// Expect schedule.deleted and workspace.member.removed SSE events on ws-default.
		sawRemovedEvent := false
		sawScheduleDeleted := false
		deadline := time.After(time.Second)
		for !sawRemovedEvent || !sawScheduleDeleted {
			select {
			case ev := <-ch:
				switch ev.Type {
				case "workspace.member.removed":
					var p struct {
						WorkspaceID       string   `json:"workspaceId"`
						RemovedUserID     string   `json:"removedUserId"`
						UnmountedAgentIDs []string `json:"unmountedAgentIds"`
					}
					if err := json.Unmarshal(ev.Data, &p); err != nil {
						t.Fatalf("unmarshal workspace.member.removed failed: %v", err)
					}
					if p.WorkspaceID != "ws-default" || p.RemovedUserID != "user-zhou" || !slices.Contains(p.UnmountedAgentIDs, "agent-kimi") {
						t.Fatalf("unexpected workspace.member.removed payload: %+v", p)
					}
					sawRemovedEvent = true
				case "schedule.deleted":
					var p struct {
						JobID string `json:"jobId"`
					}
					if err := json.Unmarshal(ev.Data, &p); err == nil && p.JobID == "sjob-zhou-def" {
						sawScheduleDeleted = true
					}
				}
			case <-deadline:
				t.Fatalf("timed out waiting for SSE events: sawRemovedEvent=%v sawScheduleDeleted=%v", sawRemovedEvent, sawScheduleDeleted)
			}
		}

		// Verify scheduled job cleanup state.
		if _, err := schedStore.Get(context.Background(), "sjob-zhou-def"); err == nil {
			t.Fatal("sjob-zhou-def should have been deleted on member removal")
		}
		if _, err := schedStore.Get(context.Background(), "sjob-self-def"); err != nil {
			t.Fatalf("sjob-self-def should remain intact: %v", err)
		}
		if _, err := schedStore.Get(context.Background(), "sjob-zhou-lab"); err != nil {
			t.Fatalf("sjob-zhou-lab in ws-lab should remain intact: %v", err)
		}

		// Verify grp-arch in ws-default no longer contains user-zhou or agent-kimi.
		wGrp, grpEnv := doJSON(http.MethodGet, "/api/v1/groups/grp-arch", "", selfAuth, ut.Header{Key: "X-Workspace-ID", Value: "ws-default"})
		if wGrp.Code != http.StatusOK {
			t.Fatalf("GetGroup failed: %d %s", wGrp.Code, wGrp.Body.String())
		}
		var grp struct {
			Members []struct {
				ID string `json:"id"`
			} `json:"members"`
		}
		if err := json.Unmarshal(grpEnv.Data, &grp); err != nil {
			t.Fatalf("unmarshal group failed: %v", err)
		}
		for _, m := range grp.Members {
			if m.ID == "user-zhou" || m.ID == "agent-kimi" {
				t.Fatalf("grp-arch still contains removed member/agent %s", m.ID)
			}
		}
	})
}

func mustQuoteJSON(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}

func itoa64(v int64) string {
	b, _ := json.Marshal(v)
	return string(b)
}
