package protocol

import (
	"encoding/json"
	"reflect"
	"testing"
)

func TestDaemonTaskJSONRoundTrip(t *testing.T) {
	t.Parallel()

	orig := DaemonTask{
		TaskID:      "task-1",
		RuntimeID:   "rt-1",
		AgentID:     "agent-1",
		Platform:    "claude",
		WorkspaceID: "ws-1",
		GroupID:     "grp-1",
		GroupName:  "Engineering",
		GroupTopic: "Backend architecture",
		GroupRules: "Always answer in Chinese and cite file paths.",
		MessageID:  "msg-42",
		Prompt:     "Review the API contract",
		SessionKey: "grp-1:agent-1",
		IsOwnerTurn: true,
		SenderName:  "Alice",
		History: []HistoryMessage{
			{SenderName: "Bob", SenderKind: "human", Text: "Hey team"},
		},
		Attachments: []TaskAttachment{
			{
				ID:       "att-1",
				Name:     "report.png",
				MimeType: "image/png",
				Size:     12345,
				URL:      "/api/v1/uploads/upl-1/report.png",
				Width:    800,
				Height:   600,
			},
			{
				ID:       "att-2",
				Name:     "notes.txt",
				MimeType: "text/plain",
				Size:     420,
				URL:      "/api/v1/uploads/upl-2/notes.txt",
			},
		},
		KnowledgeFiles: []TaskKnowledgeFile{
			{
				ID:          "kb-1",
				Name:        "architecture.md",
				MimeType:    "text/markdown",
				Size:        2048,
				URL:         "/api/v1/uploads/kb-1/architecture.md",
				AddedByName: "Alice",
			},
			{
				ID:   "kb-2",
				Name: "index-only.pdf",
			},
		},
		AgentConfig: TaskAgentConfig{
			Instructions:       "Be concise",
			Model:              "claude-sonnet-4-6",
			ThinkingLevel:      "high",
			MCPConfigJSON:      `{"mcpServers":{}}`,
			CustomArgs:         []string{"--max-turns", "3"},
			CustomEnv:          map[string]string{"FOO": "bar"},
			MaxConcurrentTasks: 2,
		},
	}

	raw, err := json.Marshal(orig)
	if err != nil {
		t.Fatalf("marshal DaemonTask: %v", err)
	}

	// Verify exact camelCase wire keys.
	var wire map[string]any
	if err := json.Unmarshal(raw, &wire); err != nil {
		t.Fatalf("unmarshal raw map: %v", err)
	}
	for _, key := range []string{
		"taskId", "runtimeId", "agentId", "platform", "workspaceId",
		"groupId", "groupName", "groupTopic", "groupRules", "messageId", "prompt",
		"sessionKey", "isOwnerTurn", "senderName", "history", "attachments", "knowledgeFiles", "agentConfig",
	} {
		if _, ok := wire[key]; !ok {
			t.Errorf("missing expected wire key %q in %s", key, string(raw))
		}
	}

	rawAgentCfg, _ := wire["agentConfig"].(map[string]any)
	if rawAgentCfg["maxConcurrentTasks"] != float64(2) {
		t.Errorf("agentConfig.maxConcurrentTasks = %#v, want 2", rawAgentCfg["maxConcurrentTasks"])
	}

	rawKB, ok := wire["knowledgeFiles"].([]any)
	if !ok || len(rawKB) != 2 {
		t.Fatalf("expected 2 wire knowledgeFiles, got %#v", wire["knowledgeFiles"])
	}
	firstKB, _ := rawKB[0].(map[string]any)
	for _, key := range []string{"id", "name", "mimeType", "size", "url", "addedByName"} {
		if _, ok := firstKB[key]; !ok {
			t.Errorf("first knowledge file missing wire key %q in %s", key, string(raw))
		}
	}
	secondKB, _ := rawKB[1].(map[string]any)
	for _, omitted := range []string{"mimeType", "size", "url", "addedByName"} {
		if _, exists := secondKB[omitted]; exists {
			t.Errorf("index-only knowledge file should omit %q: %#v", omitted, secondKB)
		}
	}

	rawAtts, ok := wire["attachments"].([]any)
	if !ok || len(rawAtts) != 2 {
		t.Fatalf("expected 2 wire attachments, got %#v", wire["attachments"])
	}
	firstAtt, _ := rawAtts[0].(map[string]any)
	for _, key := range []string{"id", "name", "mimeType", "size", "url", "width", "height"} {
		if _, ok := firstAtt[key]; !ok {
			t.Errorf("first attachment missing wire key %q in %s", key, string(raw))
		}
	}
	secondAtt, _ := rawAtts[1].(map[string]any)
	if _, hasWidth := secondAtt["width"]; hasWidth {
		t.Errorf("non-image attachment should omit zero width: %#v", secondAtt)
	}
	if _, hasHeight := secondAtt["height"]; hasHeight {
		t.Errorf("non-image attachment should omit zero height: %#v", secondAtt)
	}

	var decoded DaemonTask
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatalf("unmarshal DaemonTask: %v", err)
	}
	if !reflect.DeepEqual(decoded, orig) {
		t.Fatalf("round-trip mismatch:\ngot:  %+v\nwant: %+v", decoded, orig)
	}

	// Verify optional fields are omitted when empty.
	noAttTask := DaemonTask{TaskID: "task-2"}
	noAttRaw, err := json.Marshal(noAttTask)
	if err != nil {
		t.Fatalf("marshal empty-attachment DaemonTask: %v", err)
	}
	var noAttWire map[string]any
	if err := json.Unmarshal(noAttRaw, &noAttWire); err != nil {
		t.Fatalf("unmarshal empty-attachment wire: %v", err)
	}
	for _, omitted := range []string{"attachments", "groupRules", "knowledgeFiles"} {
		if _, exists := noAttWire[omitted]; exists {
			t.Errorf("expected %s to be omitted when empty, got %s", omitted, string(noAttRaw))
		}
	}
}

func TestAPIEnvelopeDecode(t *testing.T) {
	t.Parallel()

	raw := `{"code":200,"msg":"OK","data":{"daemonId":"d-1","runtimes":[{"runtimeId":"rt-1","agentId":"ag-1","platform":"claude","name":"Claude Code"}]}}`
	var env APIEnvelope[RegisterResponse]
	if err := json.Unmarshal([]byte(raw), &env); err != nil {
		t.Fatalf("unmarshal APIEnvelope: %v", err)
	}
	if env.Code != 200 || env.Msg != "OK" {
		t.Fatalf("envelope header = (%d, %q), want (200, OK)", env.Code, env.Msg)
	}
	if env.Data.DaemonID != "d-1" || len(env.Data.Runtimes) != 1 || env.Data.Runtimes[0].RuntimeID != "rt-1" {
		t.Fatalf("unexpected decoded data: %+v", env.Data)
	}
}

func TestWSMessageAndTaskEventRoundTrip(t *testing.T) {
	t.Parallel()

	hbBytes, err := json.Marshal(HeartbeatPayload{
		DaemonID:   "d-9",
		RuntimeIDs: []string{"rt-1", "rt-2"},
	})
	if err != nil {
		t.Fatalf("marshal heartbeat: %v", err)
	}
	msgBytes, err := json.Marshal(WSMessage{
		Type:    EventDaemonHeartbeat,
		Payload: hbBytes,
	})
	if err != nil {
		t.Fatalf("marshal WSMessage: %v", err)
	}

	var decodedMsg WSMessage
	if err := json.Unmarshal(msgBytes, &decodedMsg); err != nil {
		t.Fatalf("unmarshal WSMessage: %v", err)
	}
	if decodedMsg.Type != EventDaemonHeartbeat {
		t.Fatalf("type = %q, want %q", decodedMsg.Type, EventDaemonHeartbeat)
	}
	var hb HeartbeatPayload
	if err := json.Unmarshal(decodedMsg.Payload, &hb); err != nil {
		t.Fatalf("unmarshal payload: %v", err)
	}
	if hb.DaemonID != "d-9" || len(hb.RuntimeIDs) != 2 {
		t.Fatalf("unexpected heartbeat: %+v", hb)
	}

	ev := TaskEvent{
		Seq:     3,
		Type:    TaskEventToolResult,
		CallID:  "call-1",
		Tool:    "bash",
		Output:  "ok",
		IsError: false,
	}
	evRaw, err := json.Marshal(ev)
	if err != nil {
		t.Fatalf("marshal TaskEvent: %v", err)
	}
	var evOut TaskEvent
	if err := json.Unmarshal(evRaw, &evOut); err != nil {
		t.Fatalf("unmarshal TaskEvent: %v", err)
	}
	if !reflect.DeepEqual(evOut, ev) {
		t.Fatalf("TaskEvent mismatch: got %+v want %+v", evOut, ev)
	}
}

func TestScheduledJobDTOJSONRoundTrip(t *testing.T) {
	t.Parallel()

	enabledTrue := true
	createReq := CreateScheduledJobRequest{
		Name:         "Daily Standup Digest",
		Prompt:       "Summarize open PRs and blockers.",
		AgentID:      "agent-claude",
		ScheduleType: "cron",
		CronExpr:     "0 9 * * 1-5",
		Timezone:     "Asia/Shanghai",
		Enabled:      &enabledTrue,
	}
	createRaw, err := json.Marshal(createReq)
	if err != nil {
		t.Fatalf("marshal CreateScheduledJobRequest: %v", err)
	}
	var createWire map[string]any
	if err := json.Unmarshal(createRaw, &createWire); err != nil {
		t.Fatalf("unmarshal createWire: %v", err)
	}
	for _, key := range []string{"name", "prompt", "agentId", "scheduleType", "cronExpr", "timezone", "enabled"} {
		if _, ok := createWire[key]; !ok {
			t.Errorf("CreateScheduledJobRequest missing wire key %q in %s", key, string(createRaw))
		}
	}
	if _, ok := createWire["intervalMinutes"]; ok {
		t.Errorf("CreateScheduledJobRequest should omit zero intervalMinutes: %s", string(createRaw))
	}

	enabledFalse := false
	newName := "Paused Digest"
	updateReq := UpdateScheduledJobRequest{
		Name:    &newName,
		Enabled: &enabledFalse,
	}
	updateRaw, err := json.Marshal(updateReq)
	if err != nil {
		t.Fatalf("marshal UpdateScheduledJobRequest: %v", err)
	}
	var updateWire map[string]any
	if err := json.Unmarshal(updateRaw, &updateWire); err != nil {
		t.Fatalf("unmarshal updateWire: %v", err)
	}
	if len(updateWire) != 2 || updateWire["name"] != "Paused Digest" || updateWire["enabled"] != false {
		t.Fatalf("unexpected partial UpdateScheduledJobRequest wire payload: %s", string(updateRaw))
	}

	listResp := ListGroupSchedulesResponse{
		Jobs: []ScheduledJob{
			{
				ID:           "job-1",
				WorkspaceID:  "ws-1",
				GroupID:      "grp-1",
				Name:         "Daily Standup Digest",
				Prompt:       "Summarize open PRs and blockers.",
				AgentID:      "agent-claude",
				AgentName:    "Claude Code",
				OwnerID:      "user-1",
				ScheduleType: "cron",
				CronExpr:     "0 9 * * 1-5",
				Timezone:     "Asia/Shanghai",
				Enabled:      true,
				NextRunAt:    "2026-12-11T09:00:00+08:00",
				LastRunAt:    "2026-12-10T09:00:00+08:00",
				LastStatus:   "succeeded",
				CreatedAt:    "2026-12-01T09:00:00+08:00",
				UpdatedAt:    "2026-12-10T09:00:00+08:00",
			},
		},
	}
	listRaw, err := json.Marshal(listResp)
	if err != nil {
		t.Fatalf("marshal ListGroupSchedulesResponse: %v", err)
	}
	var decodedList ListGroupSchedulesResponse
	if err := json.Unmarshal(listRaw, &decodedList); err != nil {
		t.Fatalf("unmarshal ListGroupSchedulesResponse: %v", err)
	}
	if !reflect.DeepEqual(decodedList, listResp) {
		t.Fatalf("ListGroupSchedulesResponse round-trip mismatch:\ngot:  %+v\nwant: %+v", decodedList, listResp)
	}
}
