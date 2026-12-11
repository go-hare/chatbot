package router_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"

	"chatbot/backend/gateway/daemonws"
	imhandler "chatbot/backend/gateway/handlers/im"
	"chatbot/backend/gateway/router"
	"chatbot/backend/gateway/scheduler"
	"chatbot/backend/gateway/sse"
	"chatbot/backend/pkg/boot"
	"chatbot/backend/services/im/dao"
	"chatbot/backend/services/im/logic"
	imsvc "chatbot/backend/services/im/service"
)

func startGatewayForScheduleTest(t *testing.T) (addr string, sseHub *sse.EventHub, daemonHub *daemonws.Hub, schedEngine *scheduler.Engine) {
	t.Helper()
	secret := []byte("schedule-e2e-test-secret")
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen failed: %v", err)
	}
	addr = ln.Addr().String()
	h, err := boot.NewHertz(boot.HertzOptions{
		Listener: ln,
		Addr:     addr,
	})
	if err != nil {
		t.Fatalf("boot.NewHertz failed: %v", err)
	}
	sseHub = sse.NewEventHub()
	daemonHub = daemonws.NewHub()
	cli := &localIMClient{srv: imsvc.New(logic.New(dao.NewMemoryStore()))}
	responder := sse.NewAgentResponder(cli, sseHub)
	responder.SetDaemonHub(daemonHub)
	schedStore := scheduler.NewMemoryStore()
	schedEngine = scheduler.NewEngine(schedStore, cli, sseHub, daemonHub, responder)
	schedEngine.SetTickInterval(25 * time.Millisecond)

	handler := imhandler.New(cli, sseHub, responder, secret)
	handler.SetDaemonHub(daemonHub)
	handler.SetScheduler(schedEngine)
	router.Register(h, handler, secret)

	runCtx, runCancel := context.WithCancel(context.Background())
	schedEngine.Start(runCtx)

	go func() {
		_ = h.Run()
	}()
	t.Cleanup(func() {
		runCancel()
		schedEngine.Stop()
		daemonHub.Close()
		responder.Shutdown()
		sseHub.Close()
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = h.Shutdown(ctx)
	})

	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		conn, dialErr := net.DialTimeout("tcp", addr, 100*time.Millisecond)
		if dialErr == nil {
			_ = conn.Close()
			return addr, sseHub, daemonHub, schedEngine
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatalf("gateway schedule test server did not become ready at %s", addr)
	return addr, sseHub, daemonHub, schedEngine
}

func TestScheduledJobsEndToEndCRUDOwnerBoundaryRunAndSSE(t *testing.T) {
	addr, sseHub, daemonHub, _ := startGatewayForScheduleTest(t)
	base := "http://" + addr
	httpClient := &http.Client{Timeout: 5 * time.Second}

	type apiEnv struct {
		Code   int             `json:"code"`
		Reason string          `json:"reason"`
		Msg    string          `json:"msg"`
		Data   json.RawMessage `json:"data"`
	}
	doReq := func(method, path, body, token string) (int, apiEnv) {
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

	// 1. Login as user-self (owner of agent-claude) and user-zhou (also member of grp-arch, NOT owner of agent-claude).
	code, envSelf := doReq(http.MethodPost, "/api/v1/auth/login", `{"identifier":"lin@chatbot.local","password":"password123"}`, "")
	if code != http.StatusOK {
		t.Fatalf("login self failed: %d %+v", code, envSelf)
	}
	var selfLogin struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(envSelf.Data, &selfLogin)

	code, envZhou := doReq(http.MethodPost, "/api/v1/auth/login", `{"identifier":"zhouyun","password":"password123"}`, "")
	if code != http.StatusOK {
		t.Fatalf("login zhou failed: %d %+v", code, envZhou)
	}
	var zhouLogin struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(envZhou.Data, &zhouLogin)

	// 2. Non-owner attempting to schedule user-self's agent-claude -> 403 FORBIDDEN!
	code, envForbid := doReq(http.MethodPost, "/api/v1/groups/grp-arch/schedules", `{
		"name":"越权定时任务",
		"prompt":"请总结今天的工作",
		"agentId":"agent-claude",
		"scheduleType":"cron",
		"cronExpr":"0 9 * * 1-5",
		"timezone":"Asia/Shanghai"
	}`, zhouLogin.Token)
	if code != http.StatusForbidden || envForbid.Reason != "FORBIDDEN" {
		t.Fatalf("non-owner schedule create should return 403 FORBIDDEN, got %d %+v", code, envForbid)
	}

	// 3. Past "once" schedule -> 400 INVALID_ARGUMENT!
	pastISO := time.Now().UTC().Add(-10 * time.Minute).Format(time.RFC3339)
	code, envPast := doReq(http.MethodPost, "/api/v1/groups/grp-arch/schedules", `{
		"name":"过去的单次任务",
		"prompt":"测试过期时间",
		"agentId":"agent-claude",
		"scheduleType":"once",
		"runAt":"`+pastISO+`"
	}`, selfLogin.Token)
	if code != http.StatusBadRequest || envPast.Reason != "INVALID_ARGUMENT" {
		t.Fatalf("past once schedule should return 400 INVALID_ARGUMENT, got %d %+v", code, envPast)
	}

	// Subscribe to SSE before CRUD so we verify schedule.updated and schedule.deleted events!
	sseCh, unsubSSE := sseHub.Subscribe("ws-default")
	defer unsubSSE()

	// 4. Owner creates cron schedule -> 200 + schedule.updated SSE
	code, createEnv := doReq(http.MethodPost, "/api/v1/groups/grp-arch/schedules", `{
		"name":"工作日晨报",
		"prompt":"总结昨晚告警与待办事项",
		"agentId":"agent-claude",
		"scheduleType":"cron",
		"cronExpr":"30 9 * * 1-5",
		"timezone":"Asia/Shanghai"
	}`, selfLogin.Token)
	if code != http.StatusOK {
		t.Fatalf("create schedule failed: %d %+v", code, createEnv)
	}
	var job scheduler.ScheduledJob
	if err := json.Unmarshal(createEnv.Data, &job); err != nil || job.ID == "" || !job.Enabled || job.NextRunAt == nil {
		t.Fatalf("unexpected created job: %s", createEnv.Data)
	}
	if job.OwnerID != "user-self" || job.AgentID != "agent-claude" || job.GroupID != "grp-arch" {
		t.Fatalf("unexpected job metadata: %+v", job)
	}

	waitForSSE := func(wantType string, match func(map[string]any) bool) {
		t.Helper()
		deadline := time.After(3 * time.Second)
		for {
			select {
			case ev := <-sseCh:
				if ev.Type != wantType {
					continue
				}
				var m map[string]any
				_ = json.Unmarshal(ev.Data, &m)
				if match == nil || match(m) {
					return
				}
			case <-deadline:
				t.Fatalf("timed out waiting for SSE event %s", wantType)
			}
		}
	}
	waitForSSE("schedule.updated", func(m map[string]any) bool {
		j, _ := m["job"].(map[string]any)
		return j != nil && j["id"] == job.ID
	})

	// 5. List schedules (both owner and fellow group member can view).
	code, listEnv := doReq(http.MethodGet, "/api/v1/groups/grp-arch/schedules", "", zhouLogin.Token)
	if code != http.StatusOK {
		t.Fatalf("list schedules as group member failed: %d %+v", code, listEnv)
	}
	var listResp struct {
		Jobs []scheduler.ScheduledJob `json:"jobs"`
	}
	if err := json.Unmarshal(listEnv.Data, &listResp); err != nil || len(listResp.Jobs) != 1 || listResp.Jobs[0].ID != job.ID {
		t.Fatalf("unexpected list schedules payload: %s", listEnv.Data)
	}

	// 6. Non-owner cannot PATCH, RUN, or DELETE owner's job -> 403 FORBIDDEN.
	code, _ = doReq(http.MethodPatch, "/api/v1/groups/grp-arch/schedules/"+job.ID, `{"name":"篡改"}`, zhouLogin.Token)
	if code != http.StatusForbidden {
		t.Fatalf("non-owner PATCH should return 403, got %d", code)
	}
	code, _ = doReq(http.MethodPost, "/api/v1/groups/grp-arch/schedules/"+job.ID+"/run", "", zhouLogin.Token)
	if code != http.StatusForbidden {
		t.Fatalf("non-owner RUN should return 403, got %d", code)
	}
	code, _ = doReq(http.MethodDelete, "/api/v1/groups/grp-arch/schedules/"+job.ID, "", zhouLogin.Token)
	if code != http.StatusForbidden {
		t.Fatalf("non-owner DELETE should return 403, got %d", code)
	}

	// 7. Owner PATCH disable -> nextRunAt becomes null; PATCH re-enable + switch to interval -> nextRunAt recomputed!
	code, patchDisEnv := doReq(http.MethodPatch, "/api/v1/groups/grp-arch/schedules/"+job.ID, `{"enabled":false}`, selfLogin.Token)
	if code != http.StatusOK {
		t.Fatalf("disable schedule failed: %d %+v", code, patchDisEnv)
	}
	var disabledJob scheduler.ScheduledJob
	_ = json.Unmarshal(patchDisEnv.Data, &disabledJob)
	if disabledJob.Enabled || disabledJob.NextRunAt != nil {
		t.Fatalf("disabled job should have enabled=false and nextRunAt=nil: %+v", disabledJob)
	}

	code, patchEnEnv := doReq(http.MethodPatch, "/api/v1/groups/grp-arch/schedules/"+job.ID, `{
		"enabled":true,
		"scheduleType":"interval",
		"intervalMinutes":30
	}`, selfLogin.Token)
	if code != http.StatusOK {
		t.Fatalf("re-enable schedule failed: %d %+v", code, patchEnEnv)
	}
	var enabledJob scheduler.ScheduledJob
	_ = json.Unmarshal(patchEnEnv.Data, &enabledJob)
	if !enabledJob.Enabled || enabledJob.ScheduleType != "interval" || enabledJob.IntervalMinutes != 30 || enabledJob.NextRunAt == nil {
		t.Fatalf("re-enabled interval job invalid: %+v", enabledJob)
	}

	// 8. Manual run while agent-claude is OFFLINE -> skipped_offline run recorded!
	code, offRunEnv := doReq(http.MethodPost, "/api/v1/groups/grp-arch/schedules/"+job.ID+"/run", "", selfLogin.Token)
	if code != http.StatusOK {
		t.Fatalf("manual run (offline) failed: %d %+v", code, offRunEnv)
	}
	var offRun scheduler.ScheduledJobRun
	_ = json.Unmarshal(offRunEnv.Data, &offRun)
	if offRun.Status != scheduler.RunStatusSkippedOffline || offRun.TriggerType != scheduler.TriggerManual {
		t.Fatalf("expected skipped_offline manual run, got %+v", offRun)
	}

	// 9. Register & connect real local daemon WS for agent-claude, then trigger manual run -> real async completion!
	code, _ = doReq(http.MethodPost, "/api/v1/daemon/register", `{
		"daemonId":"sched-mbp",
		"agents":[{"platform":"claude","name":"Claude"}]
	}`, selfLogin.Token)
	if code != http.StatusOK {
		t.Fatalf("daemon register failed: %d", code)
	}
	wsConn, wsStatus := dialDaemonWS(t, base+"/api/v1/daemon/ws?daemonId=sched-mbp&runtimeIds=sched-mbp:claude&token="+selfLogin.Token, "")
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

	code, runEnv := doReq(http.MethodPost, "/api/v1/groups/grp-arch/schedules/"+job.ID+"/run", "", selfLogin.Token)
	if code != http.StatusOK {
		t.Fatalf("manual run (online) failed: %d %+v", code, runEnv)
	}
	var liveRun scheduler.ScheduledJobRun
	_ = json.Unmarshal(runEnv.Data, &liveRun)
	if liveRun.Status != scheduler.RunStatusRunning || liveRun.MessageID == "" {
		t.Fatalf("expected running manual run, got %+v", liveRun)
	}

	// Daemon receives task_available -> claim -> complete!
	availFrame := readDaemonWS(t, wsConn)
	if availFrame.Type != daemonws.EventDaemonTaskAvailable {
		t.Fatalf("expected daemon:task_available, got %s", availFrame.Type)
	}
	code, claimEnv := doReq(http.MethodPost, "/api/v1/daemon/tasks/claim", `{"runtimeId":"sched-mbp:claude"}`, selfLogin.Token)
	if code != http.StatusOK {
		t.Fatalf("claim task failed: %d %+v", code, claimEnv)
	}
	var claimData struct {
		Task *daemonws.DaemonTask `json:"task"`
	}
	_ = json.Unmarshal(claimEnv.Data, &claimData)
	if claimData.Task == nil || !strings.Contains(claimData.Task.Prompt, "⏰ 定时任务「工作日晨报」") {
		t.Fatalf("unexpected claimed scheduled task: %+v", claimData.Task)
	}

	code, compEnv := doReq(http.MethodPost, "/api/v1/daemon/tasks/"+claimData.Task.TaskID+"/complete", `{"output":"晨报已完成：系统运行正常。"}`, selfLogin.Token)
	if code != http.StatusOK {
		t.Fatalf("complete task failed: %d %+v", code, compEnv)
	}

	// Wait for schedule.updated SSE with lastStatus == "succeeded".
	waitForSSE("schedule.updated", func(m map[string]any) bool {
		j, _ := m["job"].(map[string]any)
		return j != nil && j["id"] == job.ID && j["lastStatus"] == "succeeded"
	})

	// Verify GET .../runs shows both runs, with the latest run succeeded & linked to reply messageId!
	code, runsEnv := doReq(http.MethodGet, "/api/v1/groups/grp-arch/schedules/"+job.ID+"/runs", "", selfLogin.Token)
	if code != http.StatusOK {
		t.Fatalf("list runs failed: %d %+v", code, runsEnv)
	}
	var runsResp struct {
		Runs []scheduler.ScheduledJobRun `json:"runs"`
	}
	if err := json.Unmarshal(runsEnv.Data, &runsResp); err != nil || len(runsResp.Runs) != 2 {
		t.Fatalf("expected 2 runs, got %s", runsEnv.Data)
	}
	if runsResp.Runs[0].ID != liveRun.ID || runsResp.Runs[0].Status != scheduler.RunStatusSucceeded || runsResp.Runs[0].MessageID != claimData.Task.MessageID || runsResp.Runs[0].FinishedAt == nil {
		t.Fatalf("latest run not succeeded properly: %+v", runsResp.Runs[0])
	}

	// 10. Trigger another run and fail it -> verify status="failed" recorded!
	code, run2Env := doReq(http.MethodPost, "/api/v1/groups/grp-arch/schedules/"+job.ID+"/run", "", selfLogin.Token)
	if code != http.StatusOK {
		t.Fatalf("second manual run failed: %d %+v", code, run2Env)
	}
	_ = readDaemonWS(t, wsConn) // task_available
	code, claim2Env := doReq(http.MethodPost, "/api/v1/daemon/tasks/claim", `{"runtimeId":"sched-mbp:claude"}`, selfLogin.Token)
	if code != http.StatusOK {
		t.Fatalf("second claim failed: %d", code)
	}
	var claim2 struct {
		Task *daemonws.DaemonTask `json:"task"`
	}
	_ = json.Unmarshal(claim2Env.Data, &claim2)
	code, _ = doReq(http.MethodPost, "/api/v1/daemon/tasks/"+claim2.Task.TaskID+"/fail", `{"error":"模型请求限流"}`, selfLogin.Token)
	if code != http.StatusOK {
		t.Fatalf("fail task failed: %d", code)
	}
	waitForSSE("schedule.updated", func(m map[string]any) bool {
		j, _ := m["job"].(map[string]any)
		return j != nil && j["id"] == job.ID && j["lastStatus"] == "failed" && j["lastError"] == "模型请求限流"
	})

	// 11. Delete schedule -> returns {"deleted":true} + publishes schedule.deleted SSE!
	code, delEnv := doReq(http.MethodDelete, "/api/v1/groups/grp-arch/schedules/"+job.ID, "", selfLogin.Token)
	if code != http.StatusOK || !strings.Contains(string(delEnv.Data), `"deleted":true`) {
		t.Fatalf("delete schedule failed: %d %s", code, delEnv.Data)
	}
	waitForSSE("schedule.deleted", func(m map[string]any) bool {
		return m["groupId"] == "grp-arch" && m["jobId"] == job.ID
	})
}
