package router_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"chatbot/backend/gateway/daemonws"
	"chatbot/backend/gateway/dto"
	"chatbot/backend/kitex_gen/im"
	"github.com/cloudwego/kitex/client/callopt"
)

func (c *localIMClient) ListIssues(ctx context.Context, req *im.ListIssuesRequest, _ ...callopt.Option) (*im.ListIssuesResponse, error) {
	return c.srv.ListIssues(ctx, req)
}

func (c *localIMClient) CreateIssue(ctx context.Context, req *im.CreateIssueRequest, _ ...callopt.Option) (*im.CreateIssueResponse, error) {
	return c.srv.CreateIssue(ctx, req)
}

func (c *localIMClient) UpdateIssue(ctx context.Context, req *im.UpdateIssueRequest, _ ...callopt.Option) (*im.UpdateIssueResponse, error) {
	return c.srv.UpdateIssue(ctx, req)
}

func (c *localIMClient) DeleteIssue(ctx context.Context, req *im.DeleteIssueRequest, _ ...callopt.Option) error {
	return c.srv.DeleteIssue(ctx, req)
}

func TestIssueWorkdirPersistenceAndOwnerOnlyDaemonForwarding(t *testing.T) {
	addr, _, daemonHub := startGatewayForDaemonTest(t)
	base := "http://" + addr
	httpClient := &http.Client{Timeout: 5 * time.Second}

	type apiEnv struct {
		Code   int             `json:"code"`
		Reason string          `json:"reason"`
		Msg    string          `json:"msg"`
		Data   json.RawMessage `json:"data"`
	}
	doReq := func(method, path, body, token, wsID string) (int, apiEnv) {
		t.Helper()
		var bodyReader io.Reader
		if body != "" {
			bodyReader = bytes.NewBufferString(body)
		}
		req, err := http.NewRequest(method, base+path, bodyReader)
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
		var out apiEnv
		if err := json.Unmarshal(raw, &out); err != nil {
			t.Fatalf("%s %s non-json response (%d): %s", method, path, resp.StatusCode, raw)
		}
		return resp.StatusCode, out
	}

	// 1. Login as owner (user-self) and workspace teammate (user-zhou).
	code, envSelf := doReq(http.MethodPost, "/api/v1/auth/login", `{"identifier":"lin@chatbot.local","password":"password123"}`, "", "")
	if code != http.StatusOK {
		t.Fatalf("login self failed: %d %+v", code, envSelf)
	}
	var selfLogin struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(envSelf.Data, &selfLogin)

	code, envZhou := doReq(http.MethodPost, "/api/v1/auth/login", `{"identifier":"zhouyun","password":"password123"}`, "", "")
	if code != http.StatusOK {
		t.Fatalf("login zhou failed: %d %+v", code, envZhou)
	}
	var zhouLogin struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(envZhou.Data, &zhouLogin)

	// Allow workspace members (user-zhou) to invoke agent-claude in ws-default.
	cfgBody := `{
		"permissionMode":"public_to",
		"invocationTargets":[{"targetType":"workspace","targetId":"ws-default"}]
	}`
	code, _ = doReq(http.MethodPatch, "/api/v1/agents/agent-claude/config", cfgBody, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("update agent-claude config failed: %d", code)
	}

	// 2. Register daemon for user-self and connect WS so agent-claude is online.
	regBody := `{
		"daemonId":"workdir-mbp",
		"hostname":"apples-mbp",
		"version":"0.1.0",
		"agents":[{"platform":"claude","name":"Claude Local","cliPath":"/usr/local/bin/claude"}]
	}`
	code, regEnv := doReq(http.MethodPost, "/api/v1/daemon/register", regBody, selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("daemon register failed: %d %+v", code, regEnv)
	}
	wsConn, wsStatus := dialDaemonWS(t, base+"/api/v1/daemon/ws?daemonId=workdir-mbp&runtimeIds=workdir-mbp:claude&token="+selfLogin.Token, "")
	if wsStatus != http.StatusSwitchingProtocols {
		t.Fatalf("daemon ws upgrade failed: %d", wsStatus)
	}
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if _, online := daemonHub.OnlineRuntimeForAgent("agent-claude"); online {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if _, online := daemonHub.OnlineRuntimeForAgent("agent-claude"); !online {
		t.Fatal("agent-claude should be online after WS connect")
	}

	claimAndComplete := func() *daemonws.DaemonTask {
		t.Helper()
		avail := readDaemonWS(t, wsConn)
		if avail.Type != daemonws.EventDaemonTaskAvailable {
			t.Fatalf("expected daemon:task_available, got %s", avail.Type)
		}
		c, claimEnv := doReq(http.MethodPost, "/api/v1/daemon/tasks/claim", `{"runtimeId":"workdir-mbp:claude"}`, selfLogin.Token, "")
		if c != http.StatusOK {
			t.Fatalf("claim failed: %d %+v", c, claimEnv)
		}
		var claimed struct {
			Task *daemonws.DaemonTask `json:"task"`
		}
		if err := json.Unmarshal(claimEnv.Data, &claimed); err != nil || claimed.Task == nil {
			t.Fatalf("expected claimed task, got %s", claimEnv.Data)
		}
		c, _ = doReq(http.MethodPost, "/api/v1/daemon/tasks/"+claimed.Task.TaskID+"/complete", `{"output":"done"}`, selfLogin.Token, "")
		if c != http.StatusOK {
			t.Fatalf("complete failed: %d", c)
		}
		return claimed.Task
	}

	// 3. Invalid workdir fails fast with 400 before creating issue.
	code, listBefore := doReq(http.MethodGet, "/api/v1/issues", "", selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("initial ListIssues failed: %d", code)
	}
	var issuesBefore []dto.TeamIssue
	_ = json.Unmarshal(listBefore.Data, &issuesBefore)

	for _, badBody := range []string{
		`{"title":"Bad Newline","workdir":"/tmp/bad\npath"}`,
		`{"title":"Bad Oversized","workdir":"` + strings.Repeat("a", 1025) + `"}`,
	} {
		c, errEnv := doReq(http.MethodPost, "/api/v1/issues", badBody, selfLogin.Token, "ws-default")
		if c != http.StatusBadRequest || errEnv.Reason != "INVALID_ARGUMENT" {
			t.Fatalf("invalid workdir CreateIssue = (%d, %+v), want 400 INVALID_ARGUMENT", c, errEnv)
		}
	}
	code, listAfterBad := doReq(http.MethodGet, "/api/v1/issues", "", selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("ListIssues after bad create failed: %d", code)
	}
	var issuesAfterBad []dto.TeamIssue
	_ = json.Unmarshal(listAfterBad.Data, &issuesAfterBad)
	if len(issuesAfterBad) != len(issuesBefore) {
		t.Fatalf("invalid workdir still created an issue: before=%d after=%d", len(issuesBefore), len(issuesAfterBad))
	}

	// 4. POST /api/v1/issues with status=in_progress and workdir persists & returns workdir on POST and GET /api/v1/issues,
	//    and dispatches owner task with DaemonTask.Workdir == "/tmp/demo-project".
	createBody := `{
		"title":"Per-issue workdir test",
		"description":"Verify owner-only workdir forwarding",
		"status":"in_progress",
		"priority":"high",
		"assigneeIds":["user-self","user-zhou","agent-claude"],
		"workdir":"  /tmp/demo-project  "
	}`
	code, createEnv := doReq(http.MethodPost, "/api/v1/issues", createBody, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("CreateIssue failed: %d %+v", code, createEnv)
	}
	var created dto.CreateIssueResponse
	if err := json.Unmarshal(createEnv.Data, &created); err != nil {
		t.Fatalf("unmarshal CreateIssueResponse failed: %v", err)
	}
	if created.Issue.Workdir != "/tmp/demo-project" {
		t.Fatalf("POST issue workdir = %q, want /tmp/demo-project", created.Issue.Workdir)
	}

	// Owner task triggered by CreateIssue must receive Workdir.
	ownerTask := claimAndComplete()
	if !ownerTask.IsOwnerTurn {
		t.Fatalf("expected owner turn for CreateIssue, got %+v", ownerTask)
	}
	if ownerTask.GroupID != created.Group.ID {
		t.Fatalf("owner task groupId = %q, want %q", ownerTask.GroupID, created.Group.ID)
	}
	if ownerTask.Workdir != "/tmp/demo-project" {
		t.Fatalf("owner DaemonTask.Workdir = %q, want /tmp/demo-project", ownerTask.Workdir)
	}

	// GET /api/v1/issues returns persisted workdir.
	findIssueWorkdir := func(issueID string) (string, bool) {
		t.Helper()
		c, env := doReq(http.MethodGet, "/api/v1/issues", "", selfLogin.Token, "ws-default")
		if c != http.StatusOK {
			t.Fatalf("GET /api/v1/issues failed: %d", c)
		}
		var list []dto.TeamIssue
		if err := json.Unmarshal(env.Data, &list); err != nil {
			t.Fatalf("unmarshal issues failed: %v", err)
		}
		for _, iss := range list {
			if iss.ID == issueID {
				return iss.Workdir, true
			}
		}
		return "", false
	}
	if gotDir, ok := findIssueWorkdir(created.Issue.ID); !ok || gotDir != "/tmp/demo-project" {
		t.Fatalf("GET /api/v1/issues workdir = (%q, %v), want (/tmp/demo-project, true)", gotDir, ok)
	}

	// 5. Non-owner (user-zhou) message on the SAME group MUST NOT receive Workdir!
	code, _ = doReq(http.MethodPost, "/api/v1/groups/"+created.Group.ID+"/messages", `{"text":"@Claude 帮我看一下任务进度","opKey":"workdir-non-owner-1"}`, zhouLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("zhou send message failed: %d", code)
	}
	nonOwnerTask := claimAndComplete()
	if nonOwnerTask.IsOwnerTurn {
		t.Fatalf("expected non-owner turn for user-zhou, got %+v", nonOwnerTask)
	}
	if nonOwnerTask.Workdir != "" {
		t.Fatalf("non-owner DaemonTask.Workdir leaked owner path: %q", nonOwnerTask.Workdir)
	}

	// 6. PATCH without workdir preserves existing workdir; invalid workdir rejected with 400.
	code, patchKeepEnv := doReq(http.MethodPatch, "/api/v1/issues/"+created.Issue.ID, `{"title":"Updated title"}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("PATCH title failed: %d %+v", code, patchKeepEnv)
	}
	var patchKeep dto.UpdateIssueResponse
	_ = json.Unmarshal(patchKeepEnv.Data, &patchKeep)
	if patchKeep.Issue.Workdir != "/tmp/demo-project" {
		t.Fatalf("PATCH without workdir returned %q, want /tmp/demo-project", patchKeep.Issue.Workdir)
	}

	code, badPatchEnv := doReq(http.MethodPatch, "/api/v1/issues/"+created.Issue.ID, `{"workdir":"/tmp/bad\u0000dir"}`, selfLogin.Token, "ws-default")
	if code != http.StatusBadRequest || badPatchEnv.Reason != "INVALID_ARGUMENT" {
		t.Fatalf("invalid PATCH workdir = (%d, %+v), want 400 INVALID_ARGUMENT", code, badPatchEnv)
	}

	// 7. PATCH updates workdir -> GET and next owner task see updated workdir.
	code, patchUpdEnv := doReq(http.MethodPatch, "/api/v1/issues/"+created.Issue.ID, `{"workdir":"/tmp/updated-project"}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("PATCH workdir update failed: %d %+v", code, patchUpdEnv)
	}
	var patchUpd dto.UpdateIssueResponse
	_ = json.Unmarshal(patchUpdEnv.Data, &patchUpd)
	if patchUpd.Issue.Workdir != "/tmp/updated-project" {
		t.Fatalf("PATCH updated workdir = %q, want /tmp/updated-project", patchUpd.Issue.Workdir)
	}
	if gotDir, ok := findIssueWorkdir(created.Issue.ID); !ok || gotDir != "/tmp/updated-project" {
		t.Fatalf("GET after PATCH update = (%q, %v), want (/tmp/updated-project, true)", gotDir, ok)
	}

	code, _ = doReq(http.MethodPost, "/api/v1/groups/"+created.Group.ID+"/messages", `{"text":"@Claude 检查新目录","opKey":"workdir-owner-2"}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("owner send message after PATCH failed: %d", code)
	}
	updatedOwnerTask := claimAndComplete()
	if !updatedOwnerTask.IsOwnerTurn || updatedOwnerTask.Workdir != "/tmp/updated-project" {
		t.Fatalf("owner task after PATCH update: isOwner=%v workdir=%q, want (true, /tmp/updated-project)", updatedOwnerTask.IsOwnerTurn, updatedOwnerTask.Workdir)
	}

	// 8. PATCH with empty workdir clears binding -> GET and next owner task see "".
	code, patchClearEnv := doReq(http.MethodPatch, "/api/v1/issues/"+created.Issue.ID, `{"workdir":"   "}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("PATCH workdir clear failed: %d %+v", code, patchClearEnv)
	}
	var patchClear dto.UpdateIssueResponse
	_ = json.Unmarshal(patchClearEnv.Data, &patchClear)
	if patchClear.Issue.Workdir != "" {
		t.Fatalf("PATCH clear workdir = %q, want empty", patchClear.Issue.Workdir)
	}
	if gotDir, ok := findIssueWorkdir(created.Issue.ID); !ok || gotDir != "" {
		t.Fatalf("GET after PATCH clear = (%q, %v), want ('', true)", gotDir, ok)
	}

	code, _ = doReq(http.MethodPost, "/api/v1/groups/"+created.Group.ID+"/messages", `{"text":"@Claude 目录已清空","opKey":"workdir-owner-3"}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("owner send message after clear failed: %d", code)
	}
	clearedOwnerTask := claimAndComplete()
	if !clearedOwnerTask.IsOwnerTurn || clearedOwnerTask.Workdir != "" {
		t.Fatalf("owner task after clear: isOwner=%v workdir=%q, want (true, '')", clearedOwnerTask.IsOwnerTurn, clearedOwnerTask.Workdir)
	}

	// 9. Re-bind workdir, then DELETE /api/v1/issues/:id removes the binding.
	code, _ = doReq(http.MethodPatch, "/api/v1/issues/"+created.Issue.ID, `{"workdir":"/tmp/before-delete"}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("re-bind workdir before delete failed: %d", code)
	}
	code, delEnv := doReq(http.MethodDelete, "/api/v1/issues/"+created.Issue.ID, "", selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("DELETE issue failed: %d %+v", code, delEnv)
	}
	if _, ok := findIssueWorkdir(created.Issue.ID); ok {
		t.Fatalf("deleted issue %s still present in GET /api/v1/issues", created.Issue.ID)
	}

	// Bound group is deleted together with the issue -> posting to it returns 404 NOT_FOUND.
	code, delGroupEnv := doReq(http.MethodPost, "/api/v1/groups/"+created.Group.ID+"/messages", `{"text":"@Claude 删除后测试","opKey":"workdir-owner-4"}`, selfLogin.Token, "ws-default")
	if code != http.StatusNotFound || delGroupEnv.Reason != "NOT_FOUND" {
		t.Fatalf("expected 404 NOT_FOUND for deleted bound group, got %d %+v", code, delGroupEnv)
	}
}

func TestIssueUpdateAndDeleteSyncsBoundGroupAndBroadcastsSSE(t *testing.T) {
	addr, sseHub, _ := startGatewayForDaemonTest(t)
	base := "http://" + addr
	httpClient := &http.Client{Timeout: 5 * time.Second}

	type apiEnv struct {
		Code   int             `json:"code"`
		Reason string          `json:"reason"`
		Msg    string          `json:"msg"`
		Data   json.RawMessage `json:"data"`
	}
	doReq := func(method, path, body, token, wsID string) (int, apiEnv) {
		t.Helper()
		var bodyReader io.Reader
		if body != "" {
			bodyReader = bytes.NewBufferString(body)
		}
		req, err := http.NewRequest(method, base+path, bodyReader)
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
		var out apiEnv
		if err := json.Unmarshal(raw, &out); err != nil {
			t.Fatalf("%s %s non-json response (%d): %s", method, path, resp.StatusCode, raw)
		}
		return resp.StatusCode, out
	}

	code, envSelf := doReq(http.MethodPost, "/api/v1/auth/login", `{"identifier":"lin@chatbot.local","password":"password123"}`, "", "")
	if code != http.StatusOK {
		t.Fatalf("login failed: %d %+v", code, envSelf)
	}
	var selfLogin struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(envSelf.Data, &selfLogin)

	// 1. Create issue with two assignees (agent-claude + user-zhou) -> bound group is group chat.
	createBody := `{
		"title":"任务同步初始标题",
		"description":"任务同步初始说明",
		"priority":"high",
		"assigneeIds":["agent-claude","user-zhou"],
		"workdir":"/tmp/issue-sync-dir"
	}`
	code, createEnv := doReq(http.MethodPost, "/api/v1/issues", createBody, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("create issue failed: %d %+v", code, createEnv)
	}
	var created dto.CreateIssueResponse
	if err := json.Unmarshal(createEnv.Data, &created); err != nil {
		t.Fatal(err)
	}
	if created.Issue.GroupID == "" || created.Issue.ChatMode != "group" || created.Group.IsDirect {
		t.Fatalf("unexpected created issue/group: issue=%+v group=%+v", created.Issue, created.Group)
	}

	// Subscribe to workspace + owner SSE topics (bound issue groups are private -> user:user-self).
	sseCh, unsub := sseHub.SubscribeMany([]string{"ws-default", "user:user-self"})
	defer unsub()

	// 2. PATCH issue title, description, and assignees (removing user-zhou -> direct mode).
	patchBody := `{
		"title":"任务同步新标题",
		"description":"任务同步新说明",
		"assigneeIds":["agent-claude"]
	}`
	code, patchEnv := doReq(http.MethodPatch, "/api/v1/issues/"+created.Issue.ID, patchBody, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("PATCH issue failed: %d %+v", code, patchEnv)
	}
	var patched dto.UpdateIssueResponse
	if err := json.Unmarshal(patchEnv.Data, &patched); err != nil {
		t.Fatal(err)
	}
	if patched.Issue.ChatMode != "direct" {
		t.Fatalf("expected updated issue ChatMode=direct, got %q", patched.Issue.ChatMode)
	}

	// Verify GET /api/v1/groups shows synced bound group name, topic, isDirect, and removed assignee.
	code, listGroupsEnv := doReq(http.MethodGet, "/api/v1/groups", "", selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("GET /api/v1/groups failed: %d", code)
	}
	var groups []dto.ChatGroup
	_ = json.Unmarshal(listGroupsEnv.Data, &groups)
	var syncedGroup *dto.ChatGroup
	for i := range groups {
		if groups[i].ID == created.Group.ID {
			syncedGroup = &groups[i]
			break
		}
	}
	if syncedGroup == nil {
		t.Fatalf("bound group %s missing after UpdateIssue", created.Group.ID)
	}
	if syncedGroup.Name != "任务同步新标题" || syncedGroup.Topic != "任务同步新说明" || !syncedGroup.IsDirect {
		t.Fatalf("bound group not synced: name=%q topic=%q isDirect=%v", syncedGroup.Name, syncedGroup.Topic, syncedGroup.IsDirect)
	}
	hasSelf, hasClaude, hasZhou := false, false, false
	for _, m := range syncedGroup.Members {
		switch m.ID {
		case "user-self":
			hasSelf = true
		case "agent-claude":
			hasClaude = true
		case "user-zhou":
			hasZhou = true
		}
	}
	if !hasSelf || !hasClaude || hasZhou {
		t.Fatalf("bound group members mismatch: self=%v claude=%v zhou=%v", hasSelf, hasClaude, hasZhou)
	}

	// Verify SSE received group.updated with the synced group payload.
	var sawGroupUpdated bool
	deadline := time.After(2 * time.Second)
	for !sawGroupUpdated {
		select {
		case ev := <-sseCh:
			if ev.Type == "group.updated" {
				var payload struct {
					Group dto.ChatGroup `json:"group"`
				}
				_ = json.Unmarshal(ev.Data, &payload)
				if payload.Group.ID == created.Group.ID && payload.Group.Name == "任务同步新标题" && payload.Group.Topic == "任务同步新说明" {
					sawGroupUpdated = true
				}
			}
		case <-deadline:
			t.Fatal("timed out waiting for group.updated SSE after UpdateIssue")
		}
	}

	// 3. DELETE issue -> bound group removed + issue.deleted SSE broadcast with workspaceId, issueId, groupId.
	code, delEnv := doReq(http.MethodDelete, "/api/v1/issues/"+created.Issue.ID, "", selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("DELETE issue failed: %d %+v", code, delEnv)
	}

	// Bound group must no longer appear in GET /api/v1/groups.
	code, listAfterDelEnv := doReq(http.MethodGet, "/api/v1/groups", "", selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("GET /api/v1/groups after delete failed: %d", code)
	}
	var groupsAfter []dto.ChatGroup
	_ = json.Unmarshal(listAfterDelEnv.Data, &groupsAfter)
	for _, g := range groupsAfter {
		if g.ID == created.Group.ID {
			t.Fatalf("deleted issue bound group %s still returned by GET /api/v1/groups", created.Group.ID)
		}
	}

	var sawIssueDeleted bool
	deadline = time.After(2 * time.Second)
	for !sawIssueDeleted {
		select {
		case ev := <-sseCh:
			if ev.Type == "issue.deleted" {
				var payload struct {
					Type        string `json:"type"`
					WorkspaceID string `json:"workspaceId"`
					IssueID     string `json:"issueId"`
					GroupID     string `json:"groupId"`
				}
				_ = json.Unmarshal(ev.Data, &payload)
				if payload.Type == "issue.deleted" &&
					payload.WorkspaceID == "ws-default" &&
					payload.IssueID == created.Issue.ID &&
					payload.GroupID == created.Group.ID {
					sawIssueDeleted = true
				}
			}
		case <-deadline:
			t.Fatal("timed out waiting for issue.deleted SSE after DeleteIssue")
		}
	}
}

func TestIssueStatusTransitionAutoStartAndCancel(t *testing.T) {
	addr, _, daemonHub := startGatewayForDaemonTest(t)
	base := "http://" + addr
	httpClient := &http.Client{Timeout: 5 * time.Second}

	type apiEnv struct {
		Code   int             `json:"code"`
		Reason string          `json:"reason"`
		Msg    string          `json:"msg"`
		Data   json.RawMessage `json:"data"`
	}
	doReq := func(method, path, body, token, wsID string) (int, apiEnv) {
		t.Helper()
		var bodyReader io.Reader
		if body != "" {
			bodyReader = bytes.NewBufferString(body)
		}
		req, err := http.NewRequest(method, base+path, bodyReader)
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
		var out apiEnv
		if err := json.Unmarshal(raw, &out); err != nil {
			t.Fatalf("%s %s non-json response (%d): %s", method, path, resp.StatusCode, raw)
		}
		return resp.StatusCode, out
	}

	code, envSelf := doReq(http.MethodPost, "/api/v1/auth/login", `{"identifier":"lin@chatbot.local","password":"password123"}`, "", "")
	if code != http.StatusOK {
		t.Fatalf("login self failed: %d %+v", code, envSelf)
	}
	var selfLogin struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(envSelf.Data, &selfLogin)

	regBody := `{
		"daemonId":"status-mbp",
		"hostname":"status-mbp",
		"version":"0.1.0",
		"agents":[{"platform":"claude","name":"Claude Local","cliPath":"/usr/local/bin/claude"}]
	}`
	code, regEnv := doReq(http.MethodPost, "/api/v1/daemon/register", regBody, selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("daemon register failed: %d %+v", code, regEnv)
	}
	wsConn, wsStatus := dialDaemonWS(t, base+"/api/v1/daemon/ws?daemonId=status-mbp&runtimeIds=status-mbp:claude&token="+selfLogin.Token, "")
	if wsStatus != http.StatusSwitchingProtocols {
		t.Fatalf("daemon ws upgrade failed: %d", wsStatus)
	}
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if _, online := daemonHub.OnlineRuntimeForAgent("agent-claude"); online {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if _, online := daemonHub.OnlineRuntimeForAgent("agent-claude"); !online {
		t.Fatal("agent-claude should be online after WS connect")
	}

	wsFrames := make(chan daemonws.WSMessage, 16)
	go func() {
		for {
			_, raw, err := wsConn.ReadMessage()
			if err != nil {
				return
			}
			var msg daemonws.WSMessage
			if err := json.Unmarshal(raw, &msg); err == nil {
				wsFrames <- msg
			}
		}
	}()

	expectNoWSFrame := func(wait time.Duration) {
		t.Helper()
		select {
		case msg := <-wsFrames:
			t.Fatalf("expected no WS frame within %v, got type=%s", wait, msg.Type)
		case <-time.After(wait):
		}
	}
	readNextFrame := func() daemonws.WSMessage {
		t.Helper()
		select {
		case msg := <-wsFrames:
			return msg
		case <-time.After(3 * time.Second):
			t.Fatal("timed out waiting for daemon WS frame")
			return daemonws.WSMessage{}
		}
	}

	// 1. Create issue in "todo" status -> must NOT auto-start agent.
	code, createEnv := doReq(http.MethodPost, "/api/v1/issues", `{
		"title":"待办任务暂不启动",
		"description":"拖入进行中再执行",
		"status":"todo",
		"priority":"high",
		"assigneeIds":["agent-claude"],
		"workdir":"/tmp/todo-issue-dir"
	}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("CreateIssue(todo) failed: %d %+v", code, createEnv)
	}
	var todoCreated dto.CreateIssueResponse
	if err := json.Unmarshal(createEnv.Data, &todoCreated); err != nil {
		t.Fatalf("unmarshal todoCreated failed: %v", err)
	}
	expectNoWSFrame(200 * time.Millisecond)

	// 2. Drag issue into "in_progress" -> must auto-dispatch task with issue workdir.
	code, patchInProgEnv := doReq(http.MethodPatch, "/api/v1/issues/"+todoCreated.Issue.ID, `{"status":"in_progress"}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("PATCH issue -> in_progress failed: %d %+v", code, patchInProgEnv)
	}
	avail := readNextFrame()
	if avail.Type != daemonws.EventDaemonTaskAvailable {
		t.Fatalf("expected daemon:task_available, got %s", avail.Type)
	}
	code, claimEnv := doReq(http.MethodPost, "/api/v1/daemon/tasks/claim", `{"runtimeId":"status-mbp:claude"}`, selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("claim failed: %d %+v", code, claimEnv)
	}
	var claimed struct {
		Task *daemonws.DaemonTask `json:"task"`
	}
	if err := json.Unmarshal(claimEnv.Data, &claimed); err != nil || claimed.Task == nil {
		t.Fatalf("expected claimed task, got %s", claimEnv.Data)
	}
	if claimed.Task.GroupID != todoCreated.Group.ID {
		t.Fatalf("claimed task groupId = %q, want %q", claimed.Task.GroupID, todoCreated.Group.ID)
	}
	if claimed.Task.Workdir != "/tmp/todo-issue-dir" {
		t.Fatalf("claimed task workdir = %q, want /tmp/todo-issue-dir", claimed.Task.Workdir)
	}

	// 3. While running, drag issue back to "todo" -> must send daemon:task_cancel.
	code, patchBackEnv := doReq(http.MethodPatch, "/api/v1/issues/"+todoCreated.Issue.ID, `{"status":"todo"}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("PATCH issue -> todo failed: %d %+v", code, patchBackEnv)
	}
	cancelFrame := readNextFrame()
	if cancelFrame.Type != daemonws.EventDaemonTaskCancel {
		t.Fatalf("expected daemon:task_cancel when moving back to todo, got %s", cancelFrame.Type)
	}
	code, _ = doReq(http.MethodPost, "/api/v1/daemon/tasks/"+claimed.Task.TaskID+"/complete", `{"output":"stopped"}`, selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("complete cancelled task failed: %d", code)
	}

	// 4. Moving back into "in_progress" after prior agent history must NOT re-trigger initial run.
	code, patchAgainEnv := doReq(http.MethodPatch, "/api/v1/issues/"+todoCreated.Issue.ID, `{"status":"in_progress"}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("PATCH issue -> in_progress again failed: %d %+v", code, patchAgainEnv)
	}
	expectNoWSFrame(200 * time.Millisecond)

	// 5. Creating directly in "in_progress" must auto-start immediately.
	code, directInProgEnv := doReq(http.MethodPost, "/api/v1/issues", `{
		"title":"直接建在进行中",
		"description":"创建即执行",
		"status":"in_progress",
		"priority":"medium",
		"assigneeIds":["agent-claude"]
	}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("CreateIssue(in_progress) failed: %d %+v", code, directInProgEnv)
	}
	directAvail := readNextFrame()
	if directAvail.Type != daemonws.EventDaemonTaskAvailable {
		t.Fatalf("expected immediate daemon:task_available for in_progress create, got %s", directAvail.Type)
	}
	code, claimDirectEnv := doReq(http.MethodPost, "/api/v1/daemon/tasks/claim", `{"runtimeId":"status-mbp:claude"}`, selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("claim direct task failed: %d", code)
	}
	var directClaim struct {
		Task *daemonws.DaemonTask `json:"task"`
	}
	if err := json.Unmarshal(claimDirectEnv.Data, &directClaim); err != nil || directClaim.Task == nil {
		t.Fatalf("expected claimed direct task, got %s", claimDirectEnv.Data)
	}
	code, _ = doReq(http.MethodPost, "/api/v1/daemon/tasks/"+directClaim.Task.TaskID+"/complete", `{"output":"done"}`, selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("complete direct task failed: %d", code)
	}

	// 6. Collab mode "only" must NOT auto-start on create or transition to "in_progress".
	code, onlyEnv := doReq(http.MethodPost, "/api/v1/issues", `{
		"title":"点名模式任务",
		"description":"拖入进行中也不自动唤醒",
		"status":"todo",
		"priority":"low",
		"assigneeIds":["agent-claude","user-zhou"],
		"collab":{"mode":"only"}
	}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("CreateIssue(only) failed: %d %+v", code, onlyEnv)
	}
	var onlyCreated dto.CreateIssueResponse
	_ = json.Unmarshal(onlyEnv.Data, &onlyCreated)
	code, _ = doReq(http.MethodPatch, "/api/v1/issues/"+onlyCreated.Issue.ID, `{"status":"in_progress"}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("PATCH only issue -> in_progress failed: %d", code)
	}
	expectNoWSFrame(200 * time.Millisecond)
}
