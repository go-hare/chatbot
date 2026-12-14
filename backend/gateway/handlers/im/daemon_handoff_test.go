package im

import (
	"context"
	"net"
	"net/http"
	"testing"
	"time"

	"chatbot/backend/gateway/daemonws"
	"chatbot/backend/gateway/sse"
	"chatbot/backend/kitex_gen/im"
	"chatbot/backend/kitex_gen/im/imservice"
	"github.com/cloudwego/hertz/pkg/app"
	"github.com/cloudwego/hertz/pkg/app/client"
	"github.com/cloudwego/hertz/pkg/app/server"
	"github.com/cloudwego/hertz/pkg/network/standard"
	"github.com/cloudwego/hertz/pkg/protocol"
	"github.com/cloudwego/hertz/pkg/route/param"
	"github.com/cloudwego/kitex/client/callopt"
	"github.com/hertz-contrib/websocket"
)

type daemonHandoffIMClient struct {
	imservice.Client
	group *im.ChatGroup
}

func (c *daemonHandoffIMClient) GetGroup(_ context.Context, _ *im.GetGroupRequest, _ ...callopt.Option) (*im.ChatGroup, error) {
	return c.group, nil
}

func (c *daemonHandoffIMClient) ListAgents(_ context.Context, _ *im.ListAgentsRequest, _ ...callopt.Option) (*im.ListAgentsResponse, error) {
	return &im.ListAgentsResponse{}, nil
}

func (c *daemonHandoffIMClient) ListMessages(_ context.Context, _ *im.ListMessagesRequest, _ ...callopt.Option) (*im.ListMessagesResponse, error) {
	return &im.ListMessagesResponse{}, nil
}

func (c *daemonHandoffIMClient) ListKnowledgeFiles(_ context.Context, _ *im.ListKnowledgeFilesRequest, _ ...callopt.Option) (*im.ListKnowledgeFilesResponse, error) {
	return &im.ListKnowledgeFilesResponse{}, nil
}

func (c *daemonHandoffIMClient) GetAgentEnv(_ context.Context, _ *im.GetAgentEnvRequest, _ ...callopt.Option) (*im.AgentEnvResponse, error) {
	return &im.AgentEnvResponse{}, nil
}

func (c *daemonHandoffIMClient) CreateStreamingMessage(_ context.Context, req *im.CreateStreamingMessageRequest, _ ...callopt.Option) (*im.ChatMessage, error) {
	return &im.ChatMessage{
		Id:      "shell-" + req.SenderId,
		GroupId: req.GroupId,
		Seq:     20,
		Status:  "streaming",
		Sender:  &im.Sender{Kind: "agent", Id: req.SenderId, Name: req.SenderId},
	}, nil
}

func (c *daemonHandoffIMClient) FinalizeStreamingMessage(_ context.Context, req *im.FinalizeStreamingMessageRequest, _ ...callopt.Option) (*im.ChatMessage, error) {
	return &im.ChatMessage{
		Id:      req.MessageId,
		GroupId: req.GroupId,
		Seq:     10,
		Text:    req.Text,
		Status:  req.Status,
		Sender:  &im.Sender{Kind: "agent", Id: "agent-doer", Name: "Builder"},
	}, nil
}

func startTestDaemonHubForHandler(t *testing.T, dh *daemonws.Hub, userID string, runtimeIDs ...string) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen failed: %v", err)
	}
	addr := ln.Addr().String()
	srv := server.New(server.WithListener(ln))
	srv.NoHijackConnPool = true
	upgrader := websocket.HertzUpgrader{
		CheckOrigin: func(*app.RequestContext) bool { return true },
	}
	srv.GET("/ws", func(_ context.Context, c *app.RequestContext) {
		_ = upgrader.Upgrade(c, func(conn *websocket.Conn) {
			dh.RegisterConn(userID, "d1", runtimeIDs, conn)
		})
	})
	go func() {
		_ = srv.Run()
	}()
	t.Cleanup(func() {
		dh.Close()
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = srv.Shutdown(ctx)
	})

	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		conn, dialErr := net.DialTimeout("tcp", addr, 100*time.Millisecond)
		if dialErr == nil {
			_ = conn.Close()
			break
		}
		time.Sleep(10 * time.Millisecond)
	}

	cli, err := client.NewClient(client.WithDialer(standard.NewDialer()))
	if err != nil {
		t.Fatalf("hertz client failed: %v", err)
	}
	req, resp := protocol.AcquireRequest(), protocol.AcquireResponse()
	req.SetRequestURI("http://" + addr + "/ws")
	req.SetMethod(http.MethodGet)
	u := &websocket.ClientUpgrader{}
	u.PrepareRequest(req)
	if err := cli.Do(context.Background(), req, resp); err != nil {
		t.Fatalf("ws dial failed: %v", err)
	}
	conn, err := u.UpgradeResponse(req, resp)
	if err != nil {
		t.Fatalf("ws upgrade failed: %v", err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	go func() {
		for {
			if _, _, err := conn.ReadMessage(); err != nil {
				return
			}
		}
	}()

	deadline = time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		ready := true
		for _, rt := range runtimeIDs {
			if dh.RuntimeConnectionCount(rt) == 0 {
				ready = false
				break
			}
		}
		if ready {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("runtimes %v did not become online", runtimeIDs)
}

func TestDaemonCompleteTriggersAgentHandoff(t *testing.T) {
	eventHub := sse.NewEventHub()
	defer eventHub.Close()

	imCli := &daemonHandoffIMClient{
		group: &im.ChatGroup{
			Id:          "grp-pair-handler",
			WorkspaceId: "ws-1",
			Name:        "Pair Handler Group",
			Members: []*im.Sender{
				{Kind: "agent", Id: "agent-doer", Name: "Builder", OwnerId: "user-self"},
				{Kind: "agent", Id: "agent-checker", Name: "Reviewer", OwnerId: "user-self"},
			},
			Collab: &im.GroupCollabConfig{
				Mode:           "pair",
				DoerAgentId:    "agent-doer",
				CheckerAgentId: "agent-checker",
			},
		},
	}

	responder := sse.NewAgentResponder(imCli, eventHub)
	defer responder.Shutdown()
	h := New(imCli, eventHub, responder, []byte("test-secret"))
	dh := h.DaemonHub()
	startTestDaemonHubForHandler(t, dh, "user-self", "d1:doer", "d1:checker")
	dh.BindAgentRuntime("agent-doer", "user-self", "d1:doer", "codex")
	dh.BindAgentRuntime("agent-checker", "user-self", "d1:checker", "claude")

	// Enqueue & claim Doer's task so CompleteDaemonTask can finish it.
	dh.EnqueueTask(&daemonws.ActiveTask{
		Task: daemonws.DaemonTask{
			TaskID:      "task-doer-1",
			RuntimeID:   "d1:doer",
			AgentID:     "agent-doer",
			WorkspaceID: "ws-1",
			GroupID:     "grp-pair-handler",
			MessageID:   "msg-doer-1",
		},
		OwnerUserID:  "user-self",
		ActorID:      "user-self",
		AgentName:    "Builder",
		HandoffDepth: 0,
	})
	if _, ok := dh.ClaimNextTask("user-self", "d1:doer"); !ok {
		t.Fatal("failed to claim doer task")
	}

	rc := app.NewContext(16)
	rc.Set("authenticated_subject", "user-self")
	rc.Params = append(rc.Params, param.Param{Key: "id", Value: "task-doer-1"})
	rc.Request.Header.SetContentTypeBytes([]byte("application/json"))
	rc.Request.SetBodyString(`{"output":"实现已完成，请审核。"}`)

	h.CompleteDaemonTask(context.Background(), rc)
	if rc.Response.StatusCode() != http.StatusOK {
		t.Fatalf("CompleteDaemonTask status = %d, body = %s", rc.Response.StatusCode(), rc.Response.Body())
	}

	// Verify CompleteDaemonTask triggered OnAgentReplyCompleted and queued Checker's review task.
	deadline := time.Now().Add(2 * time.Second)
	var checkerTask *daemonws.DaemonTask
	for time.Now().Before(deadline) {
		if task, ok := dh.ClaimNextTask("user-self", "d1:checker"); ok {
			checkerTask = task
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if checkerTask == nil || checkerTask.AgentID != "agent-checker" {
		t.Fatalf("expected CompleteDaemonTask to trigger Checker handoff, got %+v", checkerTask)
	}
	active, ok := dh.GetRunningTask(checkerTask.TaskID)
	if !ok || active.HandoffDepth != 1 {
		t.Fatalf("expected Checker task HandoffDepth=1, got active=%+v ok=%v", active, ok)
	}
	dh.FinishTask(checkerTask.TaskID)
}
