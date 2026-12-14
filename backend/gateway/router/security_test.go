package router_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"chatbot/backend/gateway/daemonws"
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

func (c *localIMClient) UpdateGroup(ctx context.Context, req *im.UpdateGroupRequest, _ ...callopt.Option) (*im.ChatGroup, error) {
	return c.srv.UpdateGroup(ctx, req)
}

func (c *localIMClient) AddGroupMember(ctx context.Context, req *im.AddGroupMemberRequest, _ ...callopt.Option) (*im.ChatGroup, error) {
	return c.srv.AddGroupMember(ctx, req)
}

func (c *localIMClient) RemoveGroupMember(ctx context.Context, req *im.RemoveGroupMemberRequest, _ ...callopt.Option) (*im.ChatGroup, error) {
	return c.srv.RemoveGroupMember(ctx, req)
}

func (c *localIMClient) ToggleReaction(ctx context.Context, req *im.ToggleReactionRequest, _ ...callopt.Option) (*im.ChatMessage, error) {
	return c.srv.ToggleReaction(ctx, req)
}

func (c *localIMClient) ListKnowledgeFiles(ctx context.Context, req *im.ListKnowledgeFilesRequest, _ ...callopt.Option) (*im.ListKnowledgeFilesResponse, error) {
	return c.srv.ListKnowledgeFiles(ctx, req)
}

func (c *localIMClient) AddKnowledgeFile(ctx context.Context, req *im.AddKnowledgeFileRequest, _ ...callopt.Option) (*im.KnowledgeFile, error) {
	return c.srv.AddKnowledgeFile(ctx, req)
}

func (c *localIMClient) DeleteKnowledgeFile(ctx context.Context, req *im.DeleteKnowledgeFileRequest, _ ...callopt.Option) error {
	return c.srv.DeleteKnowledgeFile(ctx, req)
}

func (c *localIMClient) ListIssueStatuses(ctx context.Context, req *im.ListIssueStatusesRequest, _ ...callopt.Option) (*im.ListIssueStatusesResponse, error) {
	return c.srv.ListIssueStatuses(ctx, req)
}

func (c *localIMClient) CreateIssueStatus(ctx context.Context, req *im.CreateIssueStatusRequest, _ ...callopt.Option) (*im.IssueStatusEntry, error) {
	return c.srv.CreateIssueStatus(ctx, req)
}

func (c *localIMClient) UpdateIssueStatus(ctx context.Context, req *im.UpdateIssueStatusRequest, _ ...callopt.Option) (*im.IssueStatusEntry, error) {
	return c.srv.UpdateIssueStatus(ctx, req)
}

func (c *localIMClient) ReorderIssueStatuses(ctx context.Context, req *im.ReorderIssueStatusesRequest, _ ...callopt.Option) (*im.ListIssueStatusesResponse, error) {
	return c.srv.ReorderIssueStatuses(ctx, req)
}

func (c *localIMClient) DeleteIssueStatus(ctx context.Context, req *im.DeleteIssueStatusRequest, _ ...callopt.Option) error {
	return c.srv.DeleteIssueStatus(ctx, req)
}

func (c *localIMClient) ListWorkspaceSkills(ctx context.Context, req *im.ListWorkspaceSkillsRequest, _ ...callopt.Option) (*im.ListSkillsResponse, error) {
	return c.srv.ListWorkspaceSkills(ctx, req)
}

func (c *localIMClient) SyncAgentSkills(ctx context.Context, req *im.SyncAgentSkillsRequest, _ ...callopt.Option) (*im.ListSkillsResponse, error) {
	return c.srv.SyncAgentSkills(ctx, req)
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

		// Personal workspace rejects invite creation even for its owner (400), while team workspace succeeds (200).
		wPersonalInv, personalInvEnv := doJSON(http.MethodPost, "/api/v1/workspaces/ws-personal/invites", "", selfAuth)
		if wPersonalInv.Code != http.StatusBadRequest || personalInvEnv.Reason != "INVALID_ARGUMENT" {
			t.Fatalf("personal workspace create invite = %d %s, want 400 INVALID_ARGUMENT", wPersonalInv.Code, wPersonalInv.Body.String())
		}
		wInv, _ := doJSON(http.MethodPost, "/api/v1/workspaces/ws-default/invites", "", selfAuth)
		if wInv.Code != http.StatusOK {
			t.Fatalf("member create invite on team workspace failed: %d %s", wInv.Code, wInv.Body.String())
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

func TestSecurityBatch1IDORSkillsRuntimeRebindAndUploads(t *testing.T) {
	uploadsDir := t.TempDir()
	t.Setenv("UPLOADS_DIR", uploadsDir)

	addr, _, daemonHub := startGatewayForDaemonTest(t)
	base := "http://" + addr
	httpClient := &http.Client{Timeout: 5 * time.Second}

	type apiEnv struct {
		Code   int             `json:"code"`
		Reason string          `json:"reason"`
		Msg    string          `json:"msg"`
		Data   json.RawMessage `json:"data"`
	}

	doJSON := func(method, path, body, token, wsID string) (int, apiEnv) {
		t.Helper()
		var reader io.Reader
		if body != "" {
			reader = bytes.NewBufferString(body)
		}
		req, err := http.NewRequest(method, base+path, reader)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		if wsID != "" {
			req.Header.Set("X-Workspace-ID", wsID)
		}
		resp, err := httpClient.Do(req)
		if err != nil {
			t.Fatalf("%s %s failed: %v", method, path, err)
		}
		defer resp.Body.Close()
		raw, _ := io.ReadAll(resp.Body)
		var env apiEnv
		if err := json.Unmarshal(raw, &env); err != nil {
			t.Fatalf("%s %s invalid json (%d): %v (%s)", method, path, resp.StatusCode, err, raw)
		}
		return resp.StatusCode, env
	}

	login := func(identifier string) string {
		t.Helper()
		code, env := doJSON(http.MethodPost, "/api/v1/auth/login", `{"identifier":"`+identifier+`","password":"password123"}`, "", "")
		if code != http.StatusOK {
			t.Fatalf("login(%s) failed: %d %+v", identifier, code, env)
		}
		var data struct {
			Token string `json:"token"`
		}
		if err := json.Unmarshal(env.Data, &data); err != nil || data.Token == "" {
			t.Fatalf("login(%s) invalid token: %s", identifier, env.Data)
		}
		return data.Token
	}

	selfToken := login("lin@chatbot.local")
	zhouToken := login("zhou@chatbot.local")

	// Register an outsider not in ws-default or ws-personal.
	code, regEnv := doJSON(http.MethodPost, "/api/v1/auth/register", `{"username":"outsider.sec","email":"outsider@chatbot.local","password":"password123","displayName":"Outsider"}`, "", "")
	if code != http.StatusOK {
		t.Fatalf("register outsider failed: %d %+v", code, regEnv)
	}
	var outsiderReg struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(regEnv.Data, &outsiderReg)
	outsiderToken := outsiderReg.Token

	t.Run("private group IDOR blocks non-member reads, mutations, knowledge, dissolve, and CancelStreaming", func(t *testing.T) {
		code, grpEnv := doJSON(http.MethodPost, "/api/v1/groups", `{"name":"User A 私有群","agentIds":["agent-claude"]}`, selfToken, "ws-default")
		if code != http.StatusOK {
			t.Fatalf("CreateGroup failed: %d %+v", code, grpEnv)
		}
		var grp struct {
			ID string `json:"id"`
		}
		_ = json.Unmarshal(grpEnv.Data, &grp)

		code, msgEnv := doJSON(http.MethodPost, "/api/v1/groups/"+grp.ID+"/messages", `{"text":"机密内容","opKey":"sec-priv-msg-1"}`, selfToken, "ws-default")
		if code != http.StatusOK {
			t.Fatalf("SendMessage failed: %d %+v", code, msgEnv)
		}
		code, kbEnv := doJSON(http.MethodPost, "/api/v1/groups/"+grp.ID+"/knowledge", `{"name":"secret.md","bytes":128,"mimeType":"text/markdown","url":"/api/v1/uploads/upl-sec/secret.md"}`, selfToken, "ws-default")
		if code != http.StatusOK {
			t.Fatalf("AddKnowledgeFile failed: %d %+v", code, kbEnv)
		}
		var kb struct {
			ID string `json:"id"`
		}
		_ = json.Unmarshal(kbEnv.Data, &kb)

		// Enqueue a pending daemon task on grp.ID so we can prove CancelStreaming does NOT cancel on 403.
		daemonHub.BindAgentRuntime("agent-claude", "user-self", "sec-rt:claude", "claude")
		daemonHub.EnqueueTask(&daemonws.ActiveTask{
			Task: daemonws.DaemonTask{
				TaskID:      "task-sec-cancel-1",
				RuntimeID:   "sec-rt:claude",
				AgentID:     "agent-claude",
				WorkspaceID: "ws-default",
				GroupID:     grp.ID,
				MessageID:   "msg-sec-cancel-1",
			},
			OwnerUserID: "user-self",
			ActorID:     "user-self",
		})
		if !daemonHub.HasActiveGroupTask(grp.ID) {
			t.Fatal("expected active daemon task before CancelStreaming check")
		}

		for _, tc := range []struct {
			name   string
			method string
			path   string
			body   string
		}{
			{"GetGroup", http.MethodGet, "/api/v1/groups/" + grp.ID, ""},
			{"ListMessages", http.MethodGet, "/api/v1/groups/" + grp.ID + "/messages", ""},
			{"SendMessage", http.MethodPost, "/api/v1/groups/" + grp.ID + "/messages", `{"text":"hijack","opKey":"sec-hijack-1"}`},
			{"UpdateGroup", http.MethodPatch, "/api/v1/groups/" + grp.ID, `{"name":"Hijacked"}`},
			{"AddGroupMember", http.MethodPost, "/api/v1/groups/" + grp.ID + "/members", `{"memberId":"user-zhou"}`},
			{"RemoveGroupMember", http.MethodDelete, "/api/v1/groups/" + grp.ID + "/members/agent-claude", ""},
			{"DissolveGroup", http.MethodDelete, "/api/v1/groups/" + grp.ID, ""},
			{"MarkGroupRead", http.MethodPost, "/api/v1/groups/" + grp.ID + "/read", `{"readSeq":1}`},
			{"ToggleReaction", http.MethodPost, "/api/v1/groups/" + grp.ID + "/messages/1/reactions", `{"emoji":"👍"}`},
			{"ListKnowledgeFiles", http.MethodGet, "/api/v1/groups/" + grp.ID + "/knowledge", ""},
			{"AddKnowledgeFile", http.MethodPost, "/api/v1/groups/" + grp.ID + "/knowledge", `{"name":"evil.md","bytes":10,"mimeType":"text/markdown","url":"/api/v1/uploads/upl-evil/evil.md"}`},
			{"DeleteKnowledgeFile", http.MethodDelete, "/api/v1/groups/" + grp.ID + "/knowledge/" + kb.ID, ""},
			{"CancelStreaming", http.MethodPost, "/api/v1/groups/" + grp.ID + "/cancel", ""},
		} {
			t.Run(tc.name, func(t *testing.T) {
				c, env := doJSON(tc.method, tc.path, tc.body, zhouToken, "ws-default")
				if c != http.StatusForbidden || env.Reason != "FORBIDDEN" {
					t.Fatalf("%s by non-member = %d %+v, want 403 FORBIDDEN", tc.name, c, env)
				}
			})
		}

		// Active daemon task MUST still be pending after rejected CancelStreaming!
		if !daemonHub.HasActiveGroupTask(grp.ID) {
			t.Fatal("unauthorized CancelStreaming cancelled user A's active task")
		}

		// Owner CAN cancel streaming, delete knowledge file, and dissolve group.
		cCancel, cancelEnv := doJSON(http.MethodPost, "/api/v1/groups/"+grp.ID+"/cancel", "", selfToken, "ws-default")
		if cCancel != http.StatusOK || !strings.Contains(string(cancelEnv.Data), `"cancelled":true`) {
			t.Fatalf("owner CancelStreaming failed: %d %+v", cCancel, cancelEnv)
		}
		if cDelKB, _ := doJSON(http.MethodDelete, "/api/v1/groups/"+grp.ID+"/knowledge/"+kb.ID, "", selfToken, "ws-default"); cDelKB != http.StatusOK {
			t.Fatalf("owner DeleteKnowledgeFile failed: %d", cDelKB)
		}
		if cDis, _ := doJSON(http.MethodDelete, "/api/v1/groups/"+grp.ID, "", selfToken, "ws-default"); cDis != http.StatusOK {
			t.Fatalf("owner DissolveGroup failed: %d", cDis)
		}
	})

	t.Run("workspace-scoped IDOR on issues, issue-statuses, workspace skills, CreateGroup, and ListAgents", func(t *testing.T) {
		for _, tc := range []struct {
			name   string
			method string
			path   string
			body   string
		}{
			{"ListIssues", http.MethodGet, "/api/v1/issues", ""},
			{"CreateIssue", http.MethodPost, "/api/v1/issues", `{"title":"IDOR Issue","priority":"high"}`},
			{"UpdateIssue", http.MethodPatch, "/api/v1/issues/issue-my-1", `{"title":"Hijacked"}`},
			{"DeleteIssue", http.MethodDelete, "/api/v1/issues/issue-my-1", ""},
			{"ListIssueStatuses", http.MethodGet, "/api/v1/issue-statuses", ""},
			{"CreateIssueStatus", http.MethodPost, "/api/v1/issue-statuses", `{"name":"Injected","category":"started","color":"#2563eb","icon":"circle"}`},
			{"UpdateIssueStatus", http.MethodPatch, "/api/v1/issue-statuses/ws-personal-st-todo", `{"name":"Hijacked"}`},
			{"ReorderIssueStatuses", http.MethodPost, "/api/v1/issue-statuses/reorder", `{"statusIds":["ws-personal-st-done","ws-personal-st-todo"]}`},
			{"DeleteIssueStatus", http.MethodDelete, "/api/v1/issue-statuses/ws-personal-st-in-progress", `{"fallbackStatusKey":"todo"}`},
			{"ListWorkspaceSkills", http.MethodGet, "/api/v1/skills", ""},
			{"CreateGroup", http.MethodPost, "/api/v1/groups", `{"name":"Injected Personal Group"}`},
			{"ListAgents", http.MethodGet, "/api/v1/agents?workspaceId=ws-personal", ""},
		} {
			t.Run(tc.name, func(t *testing.T) {
				c, env := doJSON(tc.method, tc.path, tc.body, zhouToken, "ws-personal")
				if c != http.StatusForbidden || env.Reason != "FORBIDDEN" {
					t.Fatalf("%s on ws-personal by non-member = %d %+v, want 403 FORBIDDEN", tc.name, c, env)
				}
			})
		}

		// Control: owner succeeds on ws-personal, member succeeds on ws-default.
		if c, _ := doJSON(http.MethodGet, "/api/v1/issues", "", selfToken, "ws-personal"); c != http.StatusOK {
			t.Fatalf("owner ListIssues(ws-personal) = %d, want 200", c)
		}
		if c, _ := doJSON(http.MethodGet, "/api/v1/issues", "", zhouToken, "ws-default"); c != http.StatusOK {
			t.Fatalf("member ListIssues(ws-default) = %d, want 200", c)
		}
	})

	t.Run("SyncAgentSkills returns real daemon skills without fake mock skills", func(t *testing.T) {
		cCreate, createEnv := doJSON(http.MethodPost, "/api/v1/agents", `{"name":"NoMockBot","platform":"claude"}`, selfToken, "ws-personal")
		if cCreate != http.StatusOK {
			t.Fatalf("CreateAgent failed: %d %+v", cCreate, createEnv)
		}
		var created struct {
			ID string `json:"id"`
		}
		_ = json.Unmarshal(createEnv.Data, &created)

		// Non-owner sync -> 403.
		if cForb, forbEnv := doJSON(http.MethodPost, "/api/v1/agents/"+created.ID+"/skills/sync", "", zhouToken, "all"); cForb != http.StatusForbidden || forbEnv.Reason != "FORBIDDEN" {
			t.Fatalf("non-owner SyncAgentSkills = %d %+v, want 403 FORBIDDEN", cForb, forbEnv)
		}

		// Before daemon push -> empty runtimeSkills (zero fake mocks).
		cSync1, sync1Env := doJSON(http.MethodPost, "/api/v1/agents/"+created.ID+"/skills/sync", "", selfToken, "all")
		if cSync1 != http.StatusOK {
			t.Fatalf("SyncAgentSkills(1) failed: %d %+v", cSync1, sync1Env)
		}
		var sync1 struct {
			RuntimeSkills []struct {
				Key string `json:"key"`
			} `json:"runtimeSkills"`
		}
		_ = json.Unmarshal(sync1Env.Data, &sync1)
		if len(sync1.RuntimeSkills) != 0 {
			t.Fatalf("SyncAgentSkills injected fake skills before daemon push: %+v", sync1.RuntimeSkills)
		}

		// Push real skill from daemon, then sync -> returns ONLY that real skill.
		cPush, pushEnv := doJSON(http.MethodPost, "/api/v1/daemon/agents/"+created.ID+"/skills", `{"skills":[{"id":"rsk-real-1","key":"real-repo-check","name":"Real Repo Check","root":"universal","enabled":true}]}`, selfToken, "all")
		if cPush != http.StatusOK {
			t.Fatalf("UpdateDaemonAgentSkills failed: %d %+v", cPush, pushEnv)
		}
		cSync2, sync2Env := doJSON(http.MethodPost, "/api/v1/agents/"+created.ID+"/skills/sync", "", selfToken, "all")
		if cSync2 != http.StatusOK {
			t.Fatalf("SyncAgentSkills(2) failed: %d %+v", cSync2, sync2Env)
		}
		var sync2 struct {
			RuntimeSkills []struct {
				Key string `json:"key"`
			} `json:"runtimeSkills"`
		}
		_ = json.Unmarshal(sync2Env.Data, &sync2)
		if len(sync2.RuntimeSkills) != 1 || sync2.RuntimeSkills[0].Key != "real-repo-check" {
			t.Fatalf("SyncAgentSkills(2) = %+v, want only real-repo-check", sync2.RuntimeSkills)
		}
		for _, sk := range sync2.RuntimeSkills {
			if sk.Key == "universal-git-diff" || sk.Key == "pstack-verify" || strings.HasSuffix(sk.Key, "-local-runner") {
				t.Fatalf("SyncAgentSkills returned forbidden fake mock skill: %q", sk.Key)
			}
		}
	})

	t.Run("UpdateAgentConfig rejects foreign runtimeId and immediately rebinds live daemonHub for owner", func(t *testing.T) {
		// Connect user-self's new runtime and user-zhou's runtime over real Daemon WS.
		_, stSelf := dialDaemonWS(t, base+"/api/v1/daemon/ws?daemonId=rebind-self&runtimeIds=rebind-self:claude&token="+selfToken, "")
		if stSelf != http.StatusSwitchingProtocols {
			t.Fatalf("self daemon ws upgrade = %d, want 101", stSelf)
		}
		_, stZhou := dialDaemonWS(t, base+"/api/v1/daemon/ws?daemonId=rebind-zhou&runtimeIds=rebind-zhou:claude&token="+zhouToken, "")
		if stZhou != http.StatusSwitchingProtocols {
			t.Fatalf("zhou daemon ws upgrade = %d, want 101", stZhou)
		}
		deadline := time.Now().Add(2 * time.Second)
		for time.Now().Before(deadline) {
			if daemonHub.RuntimeConnectionCount("rebind-self:claude") > 0 && daemonHub.RuntimeConnectionCount("rebind-zhou:claude") > 0 {
				break
			}
			time.Sleep(10 * time.Millisecond)
		}

		// User-self cannot rebind agent-claude to user-zhou's runtime -> 403 FORBIDDEN.
		cForb, forbEnv := doJSON(http.MethodPatch, "/api/v1/agents/agent-claude/config", `{"runtimeId":"rebind-zhou:claude"}`, selfToken, "ws-default")
		if cForb != http.StatusForbidden || forbEnv.Reason != "FORBIDDEN" {
			t.Fatalf("rebind foreign runtime = %d %+v, want 403 FORBIDDEN", cForb, forbEnv)
		}

		// User-self rebinds agent-claude to own online runtime -> 200 and live daemonHub binding updates immediately!
		cOK, okEnv := doJSON(http.MethodPatch, "/api/v1/agents/agent-claude/config", `{"runtimeId":"rebind-self:claude"}`, selfToken, "ws-default")
		if cOK != http.StatusOK {
			t.Fatalf("owner runtime rebind failed: %d %+v", cOK, okEnv)
		}
		var agResp struct {
			RuntimeID string `json:"runtimeId"`
			WakeState string `json:"wakeState"`
		}
		_ = json.Unmarshal(okEnv.Data, &agResp)
		if agResp.RuntimeID != "rebind-self:claude" || agResp.WakeState != "online" {
			t.Fatalf("rebound agent response = %+v, want runtimeId=rebind-self:claude wakeState=online", agResp)
		}
		if rt, online := daemonHub.OnlineRuntimeForAgent("agent-claude"); !online || rt != "rebind-self:claude" {
			t.Fatalf("daemonHub.OnlineRuntimeForAgent(agent-claude) = (%q, %v), want (rebind-self:claude, true)", rt, online)
		}
	})

	t.Run("upload download enforces uploader and workspace membership authorization", func(t *testing.T) {
		uploadFile := func(token, wsID, name string, data []byte) (int, apiEnv) {
			t.Helper()
			var buf bytes.Buffer
			mw := multipart.NewWriter(&buf)
			part, err := mw.CreateFormFile("file", name)
			if err != nil {
				t.Fatal(err)
			}
			_, _ = part.Write(data)
			_ = mw.Close()
			req, _ := http.NewRequest(http.MethodPost, base+"/api/v1/uploads", &buf)
			req.Header.Set("Content-Type", mw.FormDataContentType())
			req.Header.Set("Authorization", "Bearer "+token)
			if wsID != "" {
				req.Header.Set("X-Workspace-ID", wsID)
			}
			resp, err := httpClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()
			raw, _ := io.ReadAll(resp.Body)
			var env apiEnv
			_ = json.Unmarshal(raw, &env)
			return resp.StatusCode, env
		}
		getStatus := func(token, urlPath string) int {
			t.Helper()
			req, _ := http.NewRequest(http.MethodGet, base+urlPath, nil)
			req.Header.Set("Authorization", "Bearer "+token)
			resp, err := httpClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			resp.Body.Close()
			return resp.StatusCode
		}

		// Non-member cannot upload into ws-personal.
		if c, env := uploadFile(zhouToken, "ws-personal", "forbid.png", samplePNGBytes); c != http.StatusForbidden || env.Reason != "FORBIDDEN" {
			t.Fatalf("non-member upload to ws-personal = %d %+v, want 403 FORBIDDEN", c, env)
		}

		// Upload in ws-personal: owner can download (200), user-zhou cannot (403).
		cPers, persEnv := uploadFile(selfToken, "ws-personal", "private.png", samplePNGBytes)
		if cPers != http.StatusOK {
			t.Fatalf("personal upload failed: %d %+v", cPers, persEnv)
		}
		var persUpload struct {
			URL string `json:"url"`
		}
		_ = json.Unmarshal(persEnv.Data, &persUpload)
		if st := getStatus(selfToken, persUpload.URL); st != http.StatusOK {
			t.Fatalf("owner GET personal upload = %d, want 200", st)
		}
		if st := getStatus(zhouToken, persUpload.URL); st != http.StatusForbidden {
			t.Fatalf("non-member GET personal upload = %d, want 403", st)
		}

		// Upload in ws-default: teammate user-zhou can download (200), outsider cannot (403).
		cTeam, teamEnv := uploadFile(selfToken, "ws-default", "team.png", samplePNGBytes)
		if cTeam != http.StatusOK {
			t.Fatalf("team upload failed: %d %+v", cTeam, teamEnv)
		}
		var teamUpload struct {
			URL string `json:"url"`
		}
		_ = json.Unmarshal(teamEnv.Data, &teamUpload)
		if st := getStatus(zhouToken, teamUpload.URL); st != http.StatusOK {
			t.Fatalf("workspace member GET team upload = %d, want 200", st)
		}
		if st := getStatus(outsiderToken, teamUpload.URL); st != http.StatusForbidden {
			t.Fatalf("outsider GET team upload = %d, want 403", st)
		}
	})
}
