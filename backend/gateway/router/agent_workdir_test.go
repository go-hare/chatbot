package router_test

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"chatbot/backend/gateway/daemonws"
	"chatbot/backend/gateway/dto"
)

func TestAgentWorkdirPersistenceAndThreeLevelCascade(t *testing.T) {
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

	// 2. Register daemon for user-self and connect WS so runtime is online.
	regBody := `{
		"daemonId":"agent-wd-mbp",
		"hostname":"apples-mbp",
		"version":"0.1.0",
		"agents":[{"platform":"claude","name":"Claude Local","cliPath":"/usr/local/bin/claude"}]
	}`
	code, regEnv := doReq(http.MethodPost, "/api/v1/daemon/register", regBody, selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("daemon register failed: %d %+v", code, regEnv)
	}
	wsConn, wsStatus := dialDaemonWS(t, base+"/api/v1/daemon/ws?daemonId=agent-wd-mbp&runtimeIds=agent-wd-mbp:claude&token="+selfLogin.Token, "")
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
		c, claimEnv := doReq(http.MethodPost, "/api/v1/daemon/tasks/claim", `{"runtimeId":"agent-wd-mbp:claude"}`, selfLogin.Token, "")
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

	findAgentWorkdir := func(agentID string) (string, bool) {
		t.Helper()
		c, env := doReq(http.MethodGet, "/api/v1/agents?scope=all", "", selfLogin.Token, "ws-default")
		if c != http.StatusOK {
			t.Fatalf("GET /api/v1/agents failed: %d", c)
		}
		var list []dto.AgentSender
		if err := json.Unmarshal(env.Data, &list); err != nil {
			t.Fatalf("unmarshal agents failed: %v", err)
		}
		for _, ag := range list {
			if ag.ID == agentID {
				return ag.Workdir, true
			}
		}
		return "", false
	}

	// 3. Invalid workdir on POST /api/v1/agents fails fast with 400 before creating agent.
	code, listBefore := doReq(http.MethodGet, "/api/v1/agents?scope=all", "", selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("initial ListAgents failed: %d", code)
	}
	var agentsBefore []dto.AgentSender
	_ = json.Unmarshal(listBefore.Data, &agentsBefore)

	for _, badBody := range []string{
		`{"name":"Bad Agent","platform":"claude","workdir":"/tmp/bad\npath"}`,
		`{"name":"Bad Oversized","platform":"claude","workdir":"` + strings.Repeat("a", 1025) + `"}`,
	} {
		c, errEnv := doReq(http.MethodPost, "/api/v1/agents", badBody, selfLogin.Token, "ws-default")
		if c != http.StatusBadRequest || errEnv.Reason != "INVALID_ARGUMENT" {
			t.Fatalf("invalid workdir CreateAgent = (%d, %+v), want 400 INVALID_ARGUMENT", c, errEnv)
		}
	}
	code, listAfterBad := doReq(http.MethodGet, "/api/v1/agents?scope=all", "", selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("ListAgents after bad create failed: %d", code)
	}
	var agentsAfterBad []dto.AgentSender
	_ = json.Unmarshal(listAfterBad.Data, &agentsAfterBad)
	if len(agentsAfterBad) != len(agentsBefore) {
		t.Fatalf("invalid workdir still created an agent: before=%d after=%d", len(agentsBefore), len(agentsAfterBad))
	}

	// 4. POST /api/v1/agents with workdir persists & returns workdir on POST and GET /api/v1/agents.
	createAgentBody := `{
		"name":"Repo Bot",
		"platform":"claude",
		"runtimeId":"agent-wd-mbp:claude",
		"workdir":"  /tmp/agent-repo-v1  "
	}`
	code, createEnv := doReq(http.MethodPost, "/api/v1/agents", createAgentBody, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("CreateAgent failed: %d %+v", code, createEnv)
	}
	var createdAgent dto.AgentSender
	if err := json.Unmarshal(createEnv.Data, &createdAgent); err != nil {
		t.Fatalf("unmarshal created agent failed: %v", err)
	}
	if createdAgent.ID == "" {
		t.Fatalf("expected non-empty created agent ID, got %+v", createdAgent)
	}
	if createdAgent.Workdir != "/tmp/agent-repo-v1" {
		t.Fatalf("POST /api/v1/agents workdir = %q, want /tmp/agent-repo-v1", createdAgent.Workdir)
	}
	if gotDir, ok := findAgentWorkdir(createdAgent.ID); !ok || gotDir != "/tmp/agent-repo-v1" {
		t.Fatalf("GET /api/v1/agents workdir = (%q, %v), want (/tmp/agent-repo-v1, true)", gotDir, ok)
	}

	// 5. UpdateAgent and UpdateAgentWakeMode preserve workdir in response.
	code, updAgentEnv := doReq(http.MethodPatch, "/api/v1/agents/"+createdAgent.ID, `{"intro":"updated intro"}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("UpdateAgent failed: %d %+v", code, updAgentEnv)
	}
	var updAgent dto.AgentSender
	_ = json.Unmarshal(updAgentEnv.Data, &updAgent)
	if updAgent.Workdir != "/tmp/agent-repo-v1" {
		t.Fatalf("UpdateAgent response wiped workdir: got %q, want /tmp/agent-repo-v1", updAgent.Workdir)
	}

	code, wakeEnv := doReq(http.MethodPatch, "/api/v1/agents/"+createdAgent.ID+"/wake-mode", `{"kind":"oncall","intervalMinutes":0}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("UpdateAgentWakeMode failed: %d %+v", code, wakeEnv)
	}
	var wakeAgent dto.AgentSender
	_ = json.Unmarshal(wakeEnv.Data, &wakeAgent)
	if wakeAgent.Workdir != "/tmp/agent-repo-v1" {
		t.Fatalf("UpdateAgentWakeMode response wiped workdir: got %q, want /tmp/agent-repo-v1", wakeAgent.Workdir)
	}

	// 6. PATCH /api/v1/agents/:id/config preserves workdir when omitted, rejects invalid workdir, updates workdir, and clears workdir.
	code, cfgKeepEnv := doReq(http.MethodPatch, "/api/v1/agents/"+createdAgent.ID+"/config", `{
		"permissionMode":"public_to",
		"invocationTargets":[{"targetType":"workspace","targetId":"ws-default"}]
	}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("PATCH config without workdir failed: %d %+v", code, cfgKeepEnv)
	}
	var cfgKeep dto.AgentSender
	_ = json.Unmarshal(cfgKeepEnv.Data, &cfgKeep)
	if cfgKeep.Workdir != "/tmp/agent-repo-v1" {
		t.Fatalf("PATCH config without workdir = %q, want /tmp/agent-repo-v1", cfgKeep.Workdir)
	}

	code, badCfgEnv := doReq(http.MethodPatch, "/api/v1/agents/"+createdAgent.ID+"/config", `{"workdir":"/tmp/bad\u0000agent"}`, selfLogin.Token, "ws-default")
	if code != http.StatusBadRequest || badCfgEnv.Reason != "INVALID_ARGUMENT" {
		t.Fatalf("invalid PATCH config workdir = (%d, %+v), want 400 INVALID_ARGUMENT", code, badCfgEnv)
	}

	code, cfgUpdEnv := doReq(http.MethodPatch, "/api/v1/agents/"+createdAgent.ID+"/config", `{"workdir":"  /tmp/agent-repo-v2  "}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("PATCH config update workdir failed: %d %+v", code, cfgUpdEnv)
	}
	var cfgUpd dto.AgentSender
	_ = json.Unmarshal(cfgUpdEnv.Data, &cfgUpd)
	if cfgUpd.Workdir != "/tmp/agent-repo-v2" {
		t.Fatalf("PATCH config updated workdir = %q, want /tmp/agent-repo-v2", cfgUpd.Workdir)
	}
	if gotDir, ok := findAgentWorkdir(createdAgent.ID); !ok || gotDir != "/tmp/agent-repo-v2" {
		t.Fatalf("GET after PATCH config update = (%q, %v), want (/tmp/agent-repo-v2, true)", gotDir, ok)
	}

	// Non-owner workspace teammate MUST NOT see owner's agent workdir or runtimeId in GET /api/v1/agents.
	code, zhouAgentsEnv := doReq(http.MethodGet, "/api/v1/agents", "", zhouLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("non-owner GET /api/v1/agents failed: %d", code)
	}
	var zhouAgents []dto.AgentSender
	_ = json.Unmarshal(zhouAgentsEnv.Data, &zhouAgents)
	for _, ag := range zhouAgents {
		if ag.ID == createdAgent.ID {
			if ag.Workdir != "" || ag.RuntimeID != "" {
				t.Fatalf("non-owner leaked agent workdir/runtimeId: workdir=%q runtimeId=%q", ag.Workdir, ag.RuntimeID)
			}
		}
	}

	// 7. Level 2 (agent.workdir): Owner message in a regular group without issue.workdir forwards agent.workdir.
	createGrpBody := `{"name":"Agent Workdir Group","memberIds":["user-self","user-zhou","` + createdAgent.ID + `"]}`
	code, grpEnv := doReq(http.MethodPost, "/api/v1/groups", createGrpBody, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("CreateGroup failed: %d %+v", code, grpEnv)
	}
	var regularGroup dto.ChatGroup
	if err := json.Unmarshal(grpEnv.Data, &regularGroup); err != nil {
		t.Fatalf("unmarshal group failed: %v", err)
	}

	code, _ = doReq(http.MethodPost, "/api/v1/groups/"+regularGroup.ID+"/messages", `{"text":"@Repo Bot 检查目录","opKey":"agent-wd-owner-1"}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("owner send message in regular group failed: %d", code)
	}
	agentLevelTask := claimAndComplete()
	if !agentLevelTask.IsOwnerTurn {
		t.Fatalf("expected owner turn, got %+v", agentLevelTask)
	}
	if agentLevelTask.AgentID != createdAgent.ID {
		t.Fatalf("expected task for %s, got %s", createdAgent.ID, agentLevelTask.AgentID)
	}
	if agentLevelTask.Workdir != "/tmp/agent-repo-v2" {
		t.Fatalf("owner turn DaemonTask.Workdir = %q, want /tmp/agent-repo-v2", agentLevelTask.Workdir)
	}

	// Non-owner turn in regular group MUST ALWAYS receive Workdir == "" even when agent.workdir is set!
	code, _ = doReq(http.MethodPost, "/api/v1/groups/"+regularGroup.ID+"/messages", `{"text":"@Repo Bot 帮我看一下","opKey":"agent-wd-non-owner-1"}`, zhouLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("non-owner send message failed: %d", code)
	}
	nonOwnerRegularTask := claimAndComplete()
	if nonOwnerRegularTask.IsOwnerTurn {
		t.Fatalf("expected non-owner turn for user-zhou, got %+v", nonOwnerRegularTask)
	}
	if nonOwnerRegularTask.Workdir != "" {
		t.Fatalf("non-owner turn leaked agent.workdir: %q", nonOwnerRegularTask.Workdir)
	}

	// 8. Level 1 (issue.workdir > agent.workdir): Issue with its own workdir overrides agent.workdir for owner turns.
	createIssueBody := `{
		"title":"Issue overrides agent workdir",
		"description":"Verify 3-level cascade",
		"status":"in_progress",
		"priority":"high",
		"assigneeIds":["user-self","user-zhou","` + createdAgent.ID + `"],
		"workdir":"/tmp/issue-override-dir"
	}`
	code, issueEnv := doReq(http.MethodPost, "/api/v1/issues", createIssueBody, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("CreateIssue failed: %d %+v", code, issueEnv)
	}
	var createdIssue dto.CreateIssueResponse
	if err := json.Unmarshal(issueEnv.Data, &createdIssue); err != nil {
		t.Fatalf("unmarshal CreateIssueResponse failed: %v", err)
	}

	issueOverrideTask := claimAndComplete()
	if !issueOverrideTask.IsOwnerTurn {
		t.Fatalf("expected owner turn for CreateIssue, got %+v", issueOverrideTask)
	}
	if issueOverrideTask.Workdir != "/tmp/issue-override-dir" {
		t.Fatalf("owner turn issue override Workdir = %q, want /tmp/issue-override-dir", issueOverrideTask.Workdir)
	}

	// Non-owner turn in the issue group (where BOTH issue.workdir and agent.workdir are set) MUST still get "".
	code, _ = doReq(http.MethodPost, "/api/v1/groups/"+createdIssue.Group.ID+"/messages", `{"text":"@Repo Bot 查看任务","opKey":"agent-wd-non-owner-issue-1"}`, zhouLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("non-owner send message in issue group failed: %d", code)
	}
	nonOwnerIssueTask := claimAndComplete()
	if nonOwnerIssueTask.IsOwnerTurn {
		t.Fatalf("expected non-owner turn, got %+v", nonOwnerIssueTask)
	}
	if nonOwnerIssueTask.Workdir != "" {
		t.Fatalf("non-owner turn in issue group leaked workdir: %q", nonOwnerIssueTask.Workdir)
	}

	// Clearing issue.workdir falls back to agent.workdir for owner turns on the same issue group.
	code, clearIssEnv := doReq(http.MethodPatch, "/api/v1/issues/"+createdIssue.Issue.ID, `{"workdir":""}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("clear issue workdir failed: %d %+v", code, clearIssEnv)
	}
	code, _ = doReq(http.MethodPost, "/api/v1/groups/"+createdIssue.Group.ID+"/messages", `{"text":"@Repo Bot 回退到 agent 目录","opKey":"agent-wd-owner-fallback-1"}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("owner message after clearing issue workdir failed: %d", code)
	}
	fallbackTask := claimAndComplete()
	if !fallbackTask.IsOwnerTurn || fallbackTask.Workdir != "/tmp/agent-repo-v2" {
		t.Fatalf("owner turn fallback after clearing issue workdir: isOwner=%v workdir=%q, want (true, /tmp/agent-repo-v2)", fallbackTask.IsOwnerTurn, fallbackTask.Workdir)
	}

	// 9. Level 3 (daemon default): Clearing agent.workdir via PATCH config -> GET returns "" and next owner turn gets "".
	code, cfgClearEnv := doReq(http.MethodPatch, "/api/v1/agents/"+createdAgent.ID+"/config", `{"workdir":"   "}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("PATCH config clear workdir failed: %d %+v", code, cfgClearEnv)
	}
	var cfgClear dto.AgentSender
	_ = json.Unmarshal(cfgClearEnv.Data, &cfgClear)
	if cfgClear.Workdir != "" {
		t.Fatalf("PATCH config clear workdir = %q, want empty", cfgClear.Workdir)
	}
	if gotDir, ok := findAgentWorkdir(createdAgent.ID); !ok || gotDir != "" {
		t.Fatalf("GET after PATCH config clear = (%q, %v), want ('', true)", gotDir, ok)
	}

	code, _ = doReq(http.MethodPost, "/api/v1/groups/"+regularGroup.ID+"/messages", `{"text":"@Repo Bot 默认目录测试","opKey":"agent-wd-owner-default-1"}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("owner message after clearing agent workdir failed: %d", code)
	}
	defaultTask := claimAndComplete()
	if !defaultTask.IsOwnerTurn || defaultTask.Workdir != "" {
		t.Fatalf("owner turn after clearing agent workdir: isOwner=%v workdir=%q, want (true, '')", defaultTask.IsOwnerTurn, defaultTask.Workdir)
	}
}

func TestMultiMachineDaemonRegisterDoesNotHijackPinnedWorkdirAgent(t *testing.T) {
	addr, _, daemonHub := startGatewayForDaemonTest(t)
	base := "http://" + addr
	httpClient := &http.Client{Timeout: 5 * time.Second}

	type apiEnv struct {
		Code int             `json:"code"`
		Data json.RawMessage `json:"data"`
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
			t.Fatal(err)
		}
		defer resp.Body.Close()
		raw, _ := io.ReadAll(resp.Body)
		var env apiEnv
		_ = json.Unmarshal(raw, &env)
		return resp.StatusCode, env
	}

	code, loginEnv := doReq(http.MethodPost, "/api/v1/auth/login", `{"identifier":"lin@chatbot.local","password":"password123"}`, "", "")
	if code != http.StatusOK {
		t.Fatalf("login failed: %d", code)
	}
	var selfLogin struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(loginEnv.Data, &selfLogin)

	// 1. Windows daemon registers & connects online.
	code, _ = doReq(http.MethodPost, "/api/v1/daemon/register", `{"daemonId":"daemon-win-pc","agents":[{"platform":"claude","name":"Claude Win"}]}`, selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("windows daemon register failed: %d", code)
	}
	winWS, wsStatus := dialDaemonWS(t, base+"/api/v1/daemon/ws?daemonId=daemon-win-pc&runtimeIds=daemon-win-pc:claude&token="+selfLogin.Token, "")
	if wsStatus != http.StatusSwitchingProtocols {
		t.Fatalf("windows ws upgrade failed: %d", wsStatus)
	}
	defer winWS.Close()

	// 2. Create a Windows-bound custom Claude agent with a Windows workdir.
	code, createEnv := doReq(http.MethodPost, "/api/v1/agents", `{
		"name":"Win Repo Agent",
		"platform":"claude",
		"runtimeId":"daemon-win-pc:claude",
		"workdir":"D:\\work\\go\\magicclaw-mofang"
	}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("create windows agent failed: %d", code)
	}
	var winAgent dto.AgentSender
	_ = json.Unmarshal(createEnv.Data, &winAgent)

	// 3. Mac daemon registers the same platform ("claude") and connects online.
	code, _ = doReq(http.MethodPost, "/api/v1/daemon/register", `{"daemonId":"daemon-mac-mbp","agents":[{"platform":"claude","name":"Claude Mac"}]}`, selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("mac daemon register failed: %d", code)
	}
	macWS, macStatus := dialDaemonWS(t, base+"/api/v1/daemon/ws?daemonId=daemon-mac-mbp&runtimeIds=daemon-mac-mbp:claude&token="+selfLogin.Token, "")
	if macStatus != http.StatusSwitchingProtocols {
		t.Fatalf("mac ws upgrade failed: %d", macStatus)
	}
	defer macWS.Close()

	// 4. The Windows agent MUST remain bound to daemon-win-pc:claude (never hijacked to Mac!).
	gotRT, online := daemonHub.OnlineRuntimeForAgent(winAgent.ID)
	if !online || gotRT != "daemon-win-pc:claude" {
		t.Fatalf("OnlineRuntimeForAgent(winAgent) = (%q, %v), want (daemon-win-pc:claude, true)", gotRT, online)
	}

	// 5. Even if Windows disconnects temporarily, Mac re-registering MUST NOT hijack a workdir-pinned Windows agent.
	_ = winWS.Close()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if _, on := daemonHub.OnlineRuntimeForAgent(winAgent.ID); !on {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	code, _ = doReq(http.MethodPost, "/api/v1/daemon/register", `{"daemonId":"daemon-mac-mbp","agents":[{"platform":"claude","name":"Claude Mac"}]}`, selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("mac daemon re-register failed: %d", code)
	}
	if rtAfter, onAfter := daemonHub.OnlineRuntimeForAgent(winAgent.ID); onAfter || rtAfter == "daemon-mac-mbp:claude" {
		t.Fatalf("workdir-pinned offline Windows agent was hijacked by Mac: (%q, %v)", rtAfter, onAfter)
	}
}
