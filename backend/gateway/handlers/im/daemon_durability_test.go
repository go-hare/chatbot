package im

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"chatbot/backend/gateway/daemonws"
	"chatbot/backend/gateway/sse"
	"chatbot/backend/kitex_gen/im"
	"chatbot/backend/kitex_gen/im/imservice"
	imdao "chatbot/backend/services/im/dao"
	"github.com/cloudwego/hertz/pkg/app"
	"github.com/cloudwego/hertz/pkg/route/param"
	"github.com/cloudwego/kitex/client/callopt"
)

type durabilityMockIMClient struct {
	imservice.Client
	mu            sync.Mutex
	failFinalize  bool
	finalizedReqs []*im.FinalizeStreamingMessageRequest
}

func (c *durabilityMockIMClient) FinalizeStreamingMessage(_ context.Context, req *im.FinalizeStreamingMessageRequest, _ ...callopt.Option) (*im.ChatMessage, error) {
	c.mu.Lock()
	if c.failFinalize {
		c.mu.Unlock()
		return nil, errors.New("imservice temporary unavailable")
	}
	c.finalizedReqs = append(c.finalizedReqs, req)
	c.mu.Unlock()
	return &im.ChatMessage{
		Id:      req.MessageId,
		GroupId: req.GroupId,
		Seq:     11,
		Text:    req.Text,
		Status:  req.Status,
		Sender:  &im.Sender{Kind: "agent", Id: "agent-claude", Name: "Claude"},
	}, nil
}

func (c *durabilityMockIMClient) RegisterDaemonAgent(_ context.Context, req *im.RegisterDaemonAgentRequest, _ ...callopt.Option) (*im.AgentSender, error) {
	return &im.AgentSender{
		Id:        "agent-" + req.RuntimeId,
		OwnerId:   "user-self",
		Name:      req.Name,
		Platform:  req.Platform,
		RuntimeId: req.RuntimeId,
	}, nil
}

func (c *durabilityMockIMClient) ListAgents(_ context.Context, _ *im.ListAgentsRequest, _ ...callopt.Option) (*im.ListAgentsResponse, error) {
	return &im.ListAgentsResponse{}, nil
}

func (c *durabilityMockIMClient) JoinWorkspace(_ context.Context, _ *im.JoinWorkspaceRequest, _ ...callopt.Option) (*im.JoinWorkspaceResponse, error) {
	return &im.JoinWorkspaceResponse{
		Workspace: &im.Workspace{
			Id:          "ws-team-1",
			Name:        "魔方刺头",
			Slug:        "mofang",
			IssuePrefix: "TASK",
		},
		Member: &im.WorkspaceMember{
			Id:          "wm-2",
			WorkspaceId: "ws-team-1",
			UserId:      "user-teammate",
			Name:        "魔方牛马",
			Role:        "member",
			CreatedAt:   "2026-12-14T09:00:49Z",
		},
	}, nil
}

func (c *durabilityMockIMClient) finalizedCount() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.finalizedReqs)
}

func (c *durabilityMockIMClient) lastFinalized() *im.FinalizeStreamingMessageRequest {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.finalizedReqs) == 0 {
		return nil
	}
	return c.finalizedReqs[len(c.finalizedReqs)-1]
}

func TestDaemonTaskSurvivesGatewayRestartAndIdempotentComplete(t *testing.T) {
	sharedStore := imdao.NewMemoryDaemonTaskStore()
	imCli := &durabilityMockIMClient{}
	eventHub1 := sse.NewEventHub()
	defer eventHub1.Close()

	// Gateway instance 1
	h1 := New(imCli, eventHub1, nil, []byte("secret"))
	h1.SetDaemonTaskStore(sharedStore)
	startTestDaemonHubForHandler(t, h1.DaemonHub(), "user-self", "mac:claude")
	h1.DaemonHub().SetRuntimeBootID("mac:claude", "boot-111")

	h1.DaemonHub().EnqueueTask(&daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:      "task-survive-1",
			RuntimeID:   "mac:claude",
			AgentID:     "agent-claude",
			WorkspaceID: "ws-1",
			GroupID:     "grp-1",
			MessageID:   "msg-survive-1",
		},
		OwnerUserID: "user-self",
		ActorID:     "user-self",
		AgentName:   "Claude",
		EventTopics: []string{"ws-1"},
	})
	if _, ok := h1.DaemonHub().ClaimNextTask("user-self", "mac:claude"); !ok {
		t.Fatal("failed to claim task on gateway 1")
	}

	// Push first streaming chunk on gateway 1
	rc1 := app.NewContext(16)
	rc1.Set("authenticated_subject", "user-self")
	rc1.Params = append(rc1.Params, param.Param{Key: "id", Value: "task-survive-1"})
	rc1.Request.Header.SetContentTypeBytes([]byte("application/json"))
	rc1.Request.SetBodyString(`{"events":[{"seq":1,"type":"text","content":"前半段回答。"}]}`)
	h1.PushDaemonTaskEvents(context.Background(), rc1)
	if rc1.Response.StatusCode() != http.StatusOK {
		t.Fatalf("push events on gw1 status=%d body=%s", rc1.Response.StatusCode(), rc1.Response.Body())
	}

	// Simulate Gateway 1 rolling shutdown (Hub.Close must NOT fail running tasks!)
	h1.DaemonHub().Close()
	if imCli.finalizedCount() != 0 {
		t.Fatalf("Hub.Close must not finalize running task as failed, got %d finalizations", imCli.finalizedCount())
	}

	// Gateway instance 2 starts fresh with empty in-memory Hub, backed by the same DaemonTaskStore
	eventHub2 := sse.NewEventHub()
	defer eventHub2.Close()
	h2 := New(imCli, eventHub2, nil, []byte("secret"))
	h2.SetDaemonTaskStore(sharedStore)

	// Daemon posts second chunk to Gateway 2 -> rehydrates from DB
	rc2 := app.NewContext(16)
	rc2.Set("authenticated_subject", "user-self")
	rc2.Params = append(rc2.Params, param.Param{Key: "id", Value: "task-survive-1"})
	rc2.Request.Header.SetContentTypeBytes([]byte("application/json"))
	rc2.Request.SetBodyString(`{"events":[{"seq":2,"type":"text","content":"后半段回答。"}]}`)
	h2.PushDaemonTaskEvents(context.Background(), rc2)
	if rc2.Response.StatusCode() != http.StatusOK {
		t.Fatalf("push events after gateway restart status=%d body=%s", rc2.Response.StatusCode(), rc2.Response.Body())
	}

	// Daemon completes task on Gateway 2
	rcComp := app.NewContext(16)
	rcComp.Set("authenticated_subject", "user-self")
	rcComp.Params = append(rcComp.Params, param.Param{Key: "id", Value: "task-survive-1"})
	rcComp.Request.Header.SetContentTypeBytes([]byte("application/json"))
	rcComp.Request.SetBodyString(`{"output":"前半段回答。后半段回答。"}`)
	h2.CompleteDaemonTask(context.Background(), rcComp)
	if rcComp.Response.StatusCode() != http.StatusOK {
		t.Fatalf("complete after gateway restart status=%d body=%s", rcComp.Response.StatusCode(), rcComp.Response.Body())
	}
	if imCli.finalizedCount() != 1 {
		t.Fatalf("expected 1 finalized message, got %d", imCli.finalizedCount())
	}
	last := imCli.lastFinalized()
	if last == nil || last.Status != "sent" || !strings.Contains(last.Text, "前半段回答。") || !strings.Contains(last.Text, "后半段回答。") {
		t.Fatalf("unexpected finalized message after restart: %+v", last)
	}

	// Duplicate CompleteDaemonTask retry returns idempotent 200 OK without double-finalizing
	rcRetry := app.NewContext(16)
	rcRetry.Set("authenticated_subject", "user-self")
	rcRetry.Params = append(rcRetry.Params, param.Param{Key: "id", Value: "task-survive-1"})
	rcRetry.Request.Header.SetContentTypeBytes([]byte("application/json"))
	rcRetry.Request.SetBodyString(`{"output":"前半段回答。后半段回答。"}`)
	h2.CompleteDaemonTask(context.Background(), rcRetry)
	if rcRetry.Response.StatusCode() != http.StatusOK {
		t.Fatalf("idempotent complete retry status=%d body=%s", rcRetry.Response.StatusCode(), rcRetry.Response.Body())
	}
	if !strings.Contains(string(rcRetry.Response.Body()), `"alreadyTerminal":true`) {
		t.Fatalf("expected alreadyTerminal=true in retry response, got %s", rcRetry.Response.Body())
	}
	if imCli.finalizedCount() != 1 {
		t.Fatalf("idempotent retry must not double-finalize, got %d", imCli.finalizedCount())
	}
}

func TestRegisterDaemonBootIDRecoversOnlyOnProcessRestart(t *testing.T) {
	sharedStore := imdao.NewMemoryDaemonTaskStore()
	imCli := &durabilityMockIMClient{}
	eventHub := sse.NewEventHub()
	defer eventHub.Close()

	h := New(imCli, eventHub, nil, []byte("secret"))
	h.SetDaemonTaskStore(sharedStore)
	startTestDaemonHubForHandler(t, h.DaemonHub(), "user-self", "win:claude")
	h.DaemonHub().SetRuntimeBootID("win:claude", "boot-old")

	h.DaemonHub().EnqueueTask(&daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:      "task-boot-1",
			RuntimeID:   "win:claude",
			AgentID:     "agent-win:claude",
			WorkspaceID: "ws-1",
			GroupID:     "grp-1",
			MessageID:   "msg-boot-1",
		},
		OwnerUserID: "user-self",
		ActorID:     "user-self",
		AgentName:   "Claude",
	})
	if _, ok := h.DaemonHub().ClaimNextTask("user-self", "win:claude"); !ok {
		t.Fatal("failed to claim task")
	}

	// 1. Re-register with the SAME bootId (transient network reconnect) -> running task stays alive
	rcSame := app.NewContext(16)
	rcSame.Set("authenticated_subject", "user-self")
	rcSame.Request.Header.SetContentTypeBytes([]byte("application/json"))
	rcSame.Request.SetBodyString(`{"daemonId":"win","bootId":"boot-old","agents":[{"runtimeId":"win:claude","name":"Claude","platform":"claude"}]}`)
	h.RegisterDaemon(context.Background(), rcSame)
	if rcSame.Response.StatusCode() != http.StatusOK {
		t.Fatalf("same-boot register failed: %d %s", rcSame.Response.StatusCode(), rcSame.Response.Body())
	}
	if _, ok := h.DaemonHub().GetRunningTask("task-boot-1"); !ok {
		t.Fatal("same bootId reconnect must NOT evict running task")
	}
	if imCli.finalizedCount() != 0 {
		t.Fatalf("same bootId must not fail running task, got %d", imCli.finalizedCount())
	}

	// 2. Re-register with a NEW bootId (daemon process restarted) -> orphaned task fails immediately
	rcNew := app.NewContext(16)
	rcNew.Set("authenticated_subject", "user-self")
	rcNew.Request.Header.SetContentTypeBytes([]byte("application/json"))
	rcNew.Request.SetBodyString(`{"daemonId":"win","bootId":"boot-new","agents":[{"runtimeId":"win:claude","name":"Claude","platform":"claude"}]}`)
	h.RegisterDaemon(context.Background(), rcNew)
	if rcNew.Response.StatusCode() != http.StatusOK {
		t.Fatalf("new-boot register failed: %d %s", rcNew.Response.StatusCode(), rcNew.Response.Body())
	}
	if _, ok := h.DaemonHub().GetRunningTask("task-boot-1"); ok {
		t.Fatal("new bootId must evict running task from old process")
	}
	if imCli.finalizedCount() != 1 {
		t.Fatalf("new bootId must finalize orphaned task as error, got %d", imCli.finalizedCount())
	}
	if last := imCli.lastFinalized(); last == nil || last.Status != "error" {
		t.Fatalf("expected error status on boot restart recovery, got %+v", last)
	}
	rec, exists, err := sharedStore.GetTask(context.Background(), "task-boot-1")
	if err != nil || !exists || rec.Status != imdao.DaemonTaskStatusFailed {
		t.Fatalf("expected persisted task failed after boot restart, got rec=%+v exists=%v err=%v", rec, exists, err)
	}
}

func TestJoinWorkspacePublishesMemberJoinedSSE(t *testing.T) {
	imCli := &durabilityMockIMClient{}
	eventHub := sse.NewEventHub()
	defer eventHub.Close()

	h := New(imCli, eventHub, nil, []byte("secret"))
	subCh, unsub := eventHub.Subscribe("ws-team-1")
	defer unsub()

	rc := app.NewContext(16)
	rc.Set("authenticated_subject", "user-teammate")
	rc.Request.Header.SetContentTypeBytes([]byte("application/json"))
	rc.Request.SetBodyString(`{"code":"INV-TEST1234"}`)
	h.JoinWorkspace(context.Background(), rc)
	if rc.Response.StatusCode() != http.StatusOK {
		t.Fatalf("JoinWorkspace status=%d body=%s", rc.Response.StatusCode(), rc.Response.Body())
	}

	select {
	case ev := <-subCh:
		if ev.Type != "workspace.member.joined" {
			t.Fatalf("expected workspace.member.joined SSE event, got %s", ev.Type)
		}
		var payload struct {
			Type        string `json:"type"`
			WorkspaceID string `json:"workspaceId"`
			Member      struct {
				UserID string `json:"userId"`
				Name   string `json:"name"`
				Role   string `json:"role"`
			} `json:"member"`
		}
		if err := json.Unmarshal(ev.Data, &payload); err != nil {
			t.Fatalf("unmarshal SSE payload failed: %v", err)
		}
		if payload.WorkspaceID != "ws-team-1" || payload.Member.UserID != "user-teammate" || payload.Member.Name != "魔方牛马" {
			t.Fatalf("unexpected workspace.member.joined payload: %+v", payload)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for workspace.member.joined SSE event")
	}
}

func TestSweeperAndDisconnectFinalizeBeforeTerminal(t *testing.T) {
	ctx := context.Background()
	sharedStore := imdao.NewMemoryDaemonTaskStore()
	imCli := &durabilityMockIMClient{failFinalize: true}
	eventHub := sse.NewEventHub()
	defer eventHub.Close()

	h := New(imCli, eventHub, nil, []byte("secret"))
	h.SetDaemonTaskStore(sharedStore)

	// 1. Seed a cancelling task past 60s drain grace.
	oldCancelAt := time.Now().UTC().Add(-2 * time.Minute)
	if err := sharedStore.EnqueueTask(ctx, imdao.DaemonTaskRecord{
		TaskID:      "task-sweep-retry",
		RuntimeID:   "pc:claude",
		AgentID:     "agent-claude",
		OwnerUserID: "user-self",
		WorkspaceID: "ws-1",
		GroupID:     "grp-1",
		MessageID:   "msg-sweep-retry",
	}); err != nil {
		t.Fatalf("EnqueueTask: %v", err)
	}
	if _, _, err := sharedStore.ClaimNextQueuedTask(ctx, "user-self", "pc:claude", "boot-1", ""); err != nil {
		t.Fatalf("ClaimNextQueuedTask: %v", err)
	}
	if _, _, err := sharedStore.TransitionTaskCancelling(ctx, "task-sweep-retry", "user-self", oldCancelAt); err != nil {
		t.Fatalf("TransitionTaskCancelling: %v", err)
	}

	// First sweep while IMService fails -> task MUST remain non-terminal (cancelling) for retry!
	h.sweepStaleDaemonTasks(ctx)
	rec, ok, _ := sharedStore.GetTask(ctx, "task-sweep-retry")
	if !ok || rec.Status != imdao.DaemonTaskStatusCancelling {
		t.Fatalf("expected task to stay cancelling on transient finalize failure, got %q", rec.Status)
	}

	// IMService recovers -> second sweep finalizes bubble AND transitions task to cancelled!
	imCli.mu.Lock()
	imCli.failFinalize = false
	imCli.mu.Unlock()
	h.sweepStaleDaemonTasks(ctx)
	rec, ok, _ = sharedStore.GetTask(ctx, "task-sweep-retry")
	if !ok || rec.Status != imdao.DaemonTaskStatusCancelled {
		t.Fatalf("expected task cancelled after retry sweep, got %q", rec.Status)
	}
	if imCli.finalizedCount() != 1 {
		t.Fatalf("expected 1 finalized message after retry, got %d", imCli.finalizedCount())
	}
}
