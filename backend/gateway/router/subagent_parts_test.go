package router_test

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"testing"
	"time"

	"chatbot/backend/gateway/daemonws"
	"chatbot/backend/gateway/dto"
)

func TestDaemonSubagentParentCallIDStreamingAndPersistence(t *testing.T) {
	addr, sseHub, daemonHub := startGatewayForDaemonTest(t)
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

	regBody := `{
		"daemonId":"subagent-mbp",
		"agents":[{"platform":"claude","name":"Claude Local"}]
	}`
	code, regEnv := doReq(http.MethodPost, "/api/v1/daemon/register", regBody, selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("daemon register failed: %d %+v", code, regEnv)
	}

	wsConn, wsStatus := dialDaemonWS(t, base+"/api/v1/daemon/ws?daemonId=subagent-mbp&runtimeIds=subagent-mbp:claude&token="+selfLogin.Token, "")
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

	sseCh, unsubscribe := sseHub.SubscribeMany([]string{"ws-default", "user:user-self"})
	defer unsubscribe()

	code, _ = doReq(http.MethodPost, "/api/v1/groups/grp-arch/messages", `{"text":"@Claude run subagent test","opKey":"subagent-e2e-1"}`, selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("send message failed: %d", code)
	}

	availFrame := readDaemonWS(t, wsConn)
	if availFrame.Type != daemonws.EventDaemonTaskAvailable {
		t.Fatalf("expected daemon:task_available, got %s", availFrame.Type)
	}

	code, claimEnv := doReq(http.MethodPost, "/api/v1/daemon/tasks/claim", `{"runtimeId":"subagent-mbp:claude"}`, selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("claim failed: %d %+v", code, claimEnv)
	}
	var claimData struct {
		Task *daemonws.DaemonTask `json:"task"`
	}
	if err := json.Unmarshal(claimEnv.Data, &claimData); err != nil || claimData.Task == nil {
		t.Fatalf("unexpected claim data: %s", claimEnv.Data)
	}
	task := claimData.Task

	code, _ = doReq(http.MethodPost, "/api/v1/daemon/tasks/"+task.TaskID+"/start", `{"sessionId":"sess-sub-1"}`, selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("start failed: %d", code)
	}

	eventsPayload := `{"events":[
		{"seq":1,"type":"thinking","content":"Planning delegation..."},
		{"seq":2,"type":"tool_use","callId":"tc-task-1","tool":"Task","input":{"description":"inspect readme"}},
		{"seq":3,"type":"thinking","parentCallId":"tc-task-1","content":"Subagent thinking part 1. "},
		{"seq":4,"type":"thinking","parentCallId":"tc-task-1","content":"Subagent thinking part 2."},
		{"seq":5,"type":"tool_use","callId":"tc-read-1","parentCallId":"tc-task-1","tool":"Read","input":{"path":"README.md"}},
		{"seq":6,"type":"tool_result","callId":"tc-read-1","output":"# Project README","isError":false},
		{"seq":7,"type":"text","parentCallId":"tc-task-1","content":"Subagent draft "},
		{"seq":8,"type":"text","parentCallId":"tc-task-1","content":"findings."},
		{"seq":9,"type":"tool_result","callId":"tc-task-1","tool":"Task","output":"Subagent completed task","isError":false},
		{"seq":10,"type":"text","content":"Final top-level answer."}
	]}`
	code, _ = doReq(http.MethodPost, "/api/v1/daemon/tasks/"+task.TaskID+"/events", eventsPayload, selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("push events failed: %d", code)
	}

	code, compEnv := doReq(http.MethodPost, "/api/v1/daemon/tasks/"+task.TaskID+"/complete", `{"output":"fallback should not override"}`, selfLogin.Token, "")
	if code != http.StatusOK {
		t.Fatalf("complete failed: %d %+v", code, compEnv)
	}

	// Collect all message.part.delta SSE events until message.completed arrives.
	var deltas []map[string]any
	gotCompleted := false
	drainDeadline := time.After(3 * time.Second)
	for !gotCompleted {
		select {
		case ev := <-sseCh:
			var m map[string]any
			_ = json.Unmarshal(ev.Data, &m)
			if m["messageId"] != task.MessageID {
				continue
			}
			switch ev.Type {
			case "message.part.delta":
				deltas = append(deltas, m)
			case "message.completed":
				if m["status"] == "sent" {
					gotCompleted = true
				}
			}
		case <-drainDeadline:
			t.Fatalf("timed out waiting for message.completed (got %d deltas)", len(deltas))
		}
	}

	if len(deltas) != 10 {
		t.Fatalf("got %d message.part.delta SSE events, want 10: %+v", len(deltas), deltas)
	}

	// Top-level events must omit parentCallId; child events (including tool_result omitting it in input) must carry tc-task-1.
	wantParents := []string{
		"",          // seq 1: top-level thinking
		"",          // seq 2: top-level Task tool_use
		"tc-task-1", // seq 3: child thinking 1
		"tc-task-1", // seq 4: child thinking 2
		"tc-task-1", // seq 5: child Read tool_use
		"tc-task-1", // seq 6: child Read tool_result (preserved from tool_use)
		"tc-task-1", // seq 7: child text 1
		"tc-task-1", // seq 8: child text 2
		"",          // seq 9: top-level Task tool_result
		"",          // seq 10: top-level final text
	}
	for i, wantParent := range wantParents {
		gotVal, exists := deltas[i]["parentCallId"]
		if wantParent == "" {
			if exists {
				t.Fatalf("delta[%d] (%v) unexpectedly carried parentCallId=%v", i, deltas[i]["partType"], gotVal)
			}
		} else {
			if !exists || gotVal != wantParent {
				t.Fatalf("delta[%d] (%v) parentCallId = %v (exists=%v), want %q", i, deltas[i]["partType"], gotVal, exists, wantParent)
			}
		}
	}
	if deltas[5]["toolName"] != "Read" || deltas[5]["result"] != "# Project README" {
		t.Fatalf("child tool-call-result SSE delta mismatch: %+v", deltas[5])
	}

	// Verify persisted message via GET /api/v1/groups/grp-arch/messages.
	code, listEnv := doReq(http.MethodGet, "/api/v1/groups/grp-arch/messages", "", selfLogin.Token, "ws-default")
	if code != http.StatusOK {
		t.Fatalf("list messages failed: %d %+v", code, listEnv)
	}
	var messages []dto.ChatMessage
	if err := json.Unmarshal(listEnv.Data, &messages); err != nil {
		t.Fatalf("unmarshal messages failed: %v (%s)", err, listEnv.Data)
	}

	var persisted *dto.ChatMessage
	for i := range messages {
		if messages[i].ID == task.MessageID {
			persisted = &messages[i]
			break
		}
	}
	if persisted == nil {
		t.Fatalf("persisted message %s not found in group messages", task.MessageID)
	}
	if persisted.Text != "Final top-level answer." {
		t.Fatalf("persisted.Text = %q, want %q (must not be polluted by subagent child text)", persisted.Text, "Final top-level answer.")
	}
	if persisted.Reasoning != "Planning delegation..." {
		t.Fatalf("persisted.Reasoning = %q, want %q (must not be polluted by subagent child thinking)", persisted.Reasoning, "Planning delegation...")
	}

	wantParts := []dto.ContentPart{
		{Type: "reasoning", Text: "Planning delegation..."},
		{Type: "tool-call", ToolCallID: "tc-task-1", ToolName: "Task", ArgsText: `{"description":"inspect readme"}`, Result: "Subagent completed task"},
		{Type: "reasoning", Text: "Subagent thinking part 1. Subagent thinking part 2.", ParentCallID: "tc-task-1"},
		{Type: "tool-call", ToolCallID: "tc-read-1", ToolName: "Read", ArgsText: `{"path":"README.md"}`, Result: "# Project README", ParentCallID: "tc-task-1"},
		{Type: "text", Text: "Subagent draft findings.", ParentCallID: "tc-task-1"},
		{Type: "text", Text: "Final top-level answer."},
	}
	if len(persisted.Parts) != len(wantParts) {
		t.Fatalf("len(persisted.Parts) = %d, want %d\ngot: %+v", len(persisted.Parts), len(wantParts), persisted.Parts)
	}
	for i, want := range wantParts {
		if persisted.Parts[i] != want {
			t.Fatalf("persisted.Parts[%d] =\n  %+v\nwant:\n  %+v", i, persisted.Parts[i], want)
		}
	}
}
