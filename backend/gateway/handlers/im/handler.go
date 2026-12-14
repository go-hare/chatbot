package im

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"chatbot/backend/gateway/cluster"
	"chatbot/backend/gateway/daemonws"
	"chatbot/backend/gateway/dto"
	"chatbot/backend/gateway/scheduler"
	"chatbot/backend/gateway/sse"
	"chatbot/backend/kitex_gen/im/imservice"
	"chatbot/backend/pkg/errno"
	"chatbot/backend/pkg/request"
	"chatbot/backend/pkg/response"
	imdao "chatbot/backend/services/im/dao"
	"github.com/cloudwego/hertz/pkg/app"
)

type WorkspaceMemberRemover interface {
	RemoveWorkspaceMember(ctx context.Context, workspaceID, actorID, targetUserID string) ([]string, error)
}

type ContactsGraphStore = imdao.ContactsGraphStore
type InviteStore = imdao.InviteStore
type IssueWorkdirStore = imdao.IssueWorkdirStore
type AgentWorkdirStore = imdao.AgentWorkdirStore
type DaemonTaskStore = imdao.DaemonTaskStore
type DaemonTokenStore = imdao.DaemonTokenStore
type DaemonRuntimeStore = imdao.DaemonRuntimeStore
type RateLimitBackend = cluster.RateLimitBackend

type Handler struct {
	client                 imservice.Client
	hub                    *sse.EventHub
	responder              *sse.AgentResponder
	daemonHub              *daemonws.Hub
	scheduler              *scheduler.Engine
	workspaceMemberRemover WorkspaceMemberRemover
	contactsStore          ContactsGraphStore
	inviteMu               sync.Mutex
	inviteStore            InviteStore
	workdirMu              sync.Mutex
	workdirStore           IssueWorkdirStore
	agentWorkdirMu         sync.Mutex
	agentWorkdirStore      AgentWorkdirStore
	daemonTaskMu           sync.Mutex
	daemonTaskStore        DaemonTaskStore
	daemonTokenMu          sync.Mutex
	daemonTokenStore       DaemonTokenStore
	daemonRuntimeMu        sync.Mutex
	daemonRuntimeStore     DaemonRuntimeStore
	rateLimitBackend       RateLimitBackend
	jwtSecret              []byte
	uploadsDir             string
}

func New(client imservice.Client, hub *sse.EventHub, responder *sse.AgentResponder, jwtSecret []byte) *Handler {
	h := &Handler{
		client:    client,
		hub:       hub,
		responder: responder,
		jwtSecret: jwtSecret,
	}
	dh := daemonws.NewHub()
	h.SetDaemonHub(dh)
	if responder != nil {
		responder.SetDaemonHub(dh)
		responder.SetWorkdirResolver(h.resolveGroupWorkdir)
		responder.SetAgentWorkdirResolver(h.resolveAgentWorkdir)
		responder.SetSupplementAppender(func(ctx context.Context, active *daemonws.ActiveTask, actorID, senderName, prompt string) bool {
			_, ok := h.appendMidFlightSupplement(ctx, active, actorID, senderName, prompt)
			return ok
		})
	}
	return h
}

func (h *Handler) SetDaemonHub(dh *daemonws.Hub) {
	if h == nil {
		return
	}
	h.daemonHub = dh
	if h.responder != nil {
		h.responder.SetDaemonHub(dh)
	}
	if dh != nil {
		dh.SetOnTaskEnqueued(h.handleDaemonTaskEnqueued)
		dh.SetOnTaskClaimed(h.handleDaemonTaskClaimed)
		dh.SetOnRunningCancel(h.handleDaemonRunningCancel)
		dh.SetQueuedTaskLoader(h.loadQueuedDaemonTasks)
		dh.SetPersistedTaskClaimer(h.claimPersistedDaemonTask)
		dh.SetDBTaskClaimer(h.claimNextDBDaemonTask)
		dh.SetDBRuntimeResolver(h.resolveDBRuntime)
		dh.SetDBRuntimeHeartbeat(h.touchDBRuntimeHeartbeat)
		dh.SetDBGroupCanceller(h.cancelDBGroupTasks)
		dh.SetDBActiveTaskFinder(h.findDBActiveTaskByGroupAgent)
		dh.SetTaskTokenMinter(h.mintDaemonTaskToken)
		dh.SetOnDisconnect(h.handleDaemonDisconnect)
		dh.SetOnPendingCancel(h.handleDaemonPendingCancel)
		dh.SetOnRuntimeOnline(h.handleDaemonRuntimeOnline)
		dh.SetOnRuntimeOffline(h.handleDaemonRuntimeOffline)
	}
}

func (h *Handler) liveWakeState(agentID string) string {
	if h != nil && h.daemonHub != nil {
		if _, online := h.daemonHub.OnlineRuntimeForAgent(agentID); online {
			return "online"
		}
	}
	return "offline"
}

func (h *Handler) applyLivePresenceToAgent(ag *dto.AgentSender) {
	if h == nil || h.daemonHub == nil || ag == nil {
		return
	}
	ag.WakeState = h.liveWakeState(ag.ID)
}

func (h *Handler) applyLivePresenceToSender(s *dto.Sender) {
	if h == nil || h.daemonHub == nil || s == nil || s.Kind != "agent" {
		return
	}
	s.WakeState = h.liveWakeState(s.ID)
}

func (h *Handler) applyLivePresenceToGroup(g *dto.ChatGroup) {
	if h == nil || h.daemonHub == nil || g == nil {
		return
	}
	for i := range g.Members {
		h.applyLivePresenceToSender(&g.Members[i])
	}
}

func (h *Handler) SetUploadsDir(dir string) {
	if h == nil {
		return
	}
	h.uploadsDir = strings.TrimSpace(dir)
}

func (h *Handler) DaemonHub() *daemonws.Hub {
	if h == nil {
		return nil
	}
	return h.daemonHub
}

func (h *Handler) SetScheduler(eng *scheduler.Engine) {
	if h == nil {
		return
	}
	h.scheduler = eng
}

func (h *Handler) Scheduler() *scheduler.Engine {
	if h == nil {
		return nil
	}
	return h.scheduler
}

func (h *Handler) SetWorkspaceMemberRemover(r WorkspaceMemberRemover) {
	if h == nil {
		return
	}
	h.workspaceMemberRemover = r
}

func (h *Handler) SetContactsGraphStore(s ContactsGraphStore) {
	if h == nil {
		return
	}
	h.contactsStore = s
}

func (h *Handler) SetInviteStore(s InviteStore) {
	if h == nil {
		return
	}
	h.inviteMu.Lock()
	defer h.inviteMu.Unlock()
	h.inviteStore = s
}

func (h *Handler) getInviteStore() InviteStore {
	h.inviteMu.Lock()
	defer h.inviteMu.Unlock()
	if h.inviteStore == nil {
		h.inviteStore = imdao.NewMemoryInviteStore()
	}
	return h.inviteStore
}

func (h *Handler) SetIssueWorkdirStore(s IssueWorkdirStore) {
	if h == nil {
		return
	}
	h.workdirMu.Lock()
	h.workdirStore = s
	h.workdirMu.Unlock()
	if h.responder != nil {
		h.responder.SetWorkdirResolver(h.resolveGroupWorkdir)
	}
}

func (h *Handler) getIssueWorkdirStore() IssueWorkdirStore {
	h.workdirMu.Lock()
	defer h.workdirMu.Unlock()
	if h.workdirStore == nil {
		h.workdirStore = imdao.NewMemoryIssueWorkdirStore()
	}
	return h.workdirStore
}

func (h *Handler) resolveGroupWorkdir(ctx context.Context, groupID string) string {
	if h == nil {
		return ""
	}
	store := h.getIssueWorkdirStore()
	if store == nil {
		return ""
	}
	dir, err := store.GetWorkdirByGroupID(ctx, groupID)
	if err != nil {
		slog.Warn("查询任务执行目录失败", "group_id", groupID, "error", err)
		return ""
	}
	return dir
}

func (h *Handler) SetAgentWorkdirStore(s AgentWorkdirStore) {
	if h == nil {
		return
	}
	h.agentWorkdirMu.Lock()
	h.agentWorkdirStore = s
	h.agentWorkdirMu.Unlock()
	if h.responder != nil {
		h.responder.SetAgentWorkdirResolver(h.resolveAgentWorkdir)
	}
}

func (h *Handler) SetDaemonTaskStore(s DaemonTaskStore) {
	if h == nil {
		return
	}
	h.daemonTaskMu.Lock()
	h.daemonTaskStore = s
	h.daemonTaskMu.Unlock()
}

func (h *Handler) getDaemonTaskStore() DaemonTaskStore {
	h.daemonTaskMu.Lock()
	defer h.daemonTaskMu.Unlock()
	if h.daemonTaskStore == nil {
		h.daemonTaskStore = imdao.NewMemoryDaemonTaskStore()
	}
	return h.daemonTaskStore
}

func (h *Handler) SetDaemonTokenStore(s DaemonTokenStore) {
	if h == nil {
		return
	}
	h.daemonTokenMu.Lock()
	h.daemonTokenStore = s
	h.daemonTokenMu.Unlock()
}

func (h *Handler) getDaemonTokenStore() DaemonTokenStore {
	h.daemonTokenMu.Lock()
	defer h.daemonTokenMu.Unlock()
	if h.daemonTokenStore == nil {
		h.daemonTokenStore = imdao.NewMemoryDaemonTokenStore()
	}
	return h.daemonTokenStore
}

func (h *Handler) SetDaemonRuntimeStore(s DaemonRuntimeStore) {
	if h == nil {
		return
	}
	h.daemonRuntimeMu.Lock()
	h.daemonRuntimeStore = s
	h.daemonRuntimeMu.Unlock()
}

func (h *Handler) getDaemonRuntimeStore() DaemonRuntimeStore {
	h.daemonRuntimeMu.Lock()
	defer h.daemonRuntimeMu.Unlock()
	if h.daemonRuntimeStore == nil {
		h.daemonRuntimeStore = imdao.NewMemoryDaemonRuntimeStore()
	}
	return h.daemonRuntimeStore
}

func (h *Handler) SetRateLimitBackend(b RateLimitBackend) {
	if h == nil {
		return
	}
	h.rateLimitBackend = b
}

func (h *Handler) GetRateLimitBackend() RateLimitBackend {
	if h == nil {
		return nil
	}
	return h.rateLimitBackend
}

func (h *Handler) GetMetrics(_ context.Context, c *app.RequestContext) {
	c.Header("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
	c.String(http.StatusOK, daemonws.DefaultMetrics.RenderPrometheus())
}

func (h *Handler) getAgentWorkdirStore() AgentWorkdirStore {
	h.agentWorkdirMu.Lock()
	defer h.agentWorkdirMu.Unlock()
	if h.agentWorkdirStore == nil {
		h.agentWorkdirStore = imdao.NewMemoryAgentWorkdirStore()
	}
	return h.agentWorkdirStore
}

func (h *Handler) resolveAgentWorkdir(ctx context.Context, agentID string) string {
	if h == nil {
		return ""
	}
	store := h.getAgentWorkdirStore()
	if store == nil {
		return ""
	}
	dir, err := store.GetWorkdirByAgentID(ctx, agentID)
	if err != nil {
		slog.Warn("查询 Agent 执行目录失败", "agent_id", agentID, "error", err)
		return ""
	}
	return dir
}

func workspaceID(c *app.RequestContext) string {
	if ws := strings.TrimSpace(string(c.GetHeader("X-Workspace-ID"))); ws != "" {
		return ws
	}
	if ws := strings.TrimSpace(c.Query("workspaceId")); ws != "" {
		return ws
	}
	return "ws-default"
}

func scopedWorkspaceID(c *app.RequestContext) string {
	if strings.EqualFold(strings.TrimSpace(c.Query("scope")), "all") {
		return "all"
	}
	if ws := strings.TrimSpace(c.Query("workspaceId")); ws != "" {
		return ws
	}
	if ws := strings.TrimSpace(string(c.GetHeader("X-Workspace-ID"))); ws != "" {
		return ws
	}
	return "all"
}

func isGlobalScopeParam(ws string) bool {
	trimmed := strings.TrimSpace(ws)
	return trimmed == "" || strings.EqualFold(trimmed, "all") || trimmed == "*"
}

func actorID(c *app.RequestContext) string {
	if v, ok := c.Get("authenticated_subject"); ok {
		if s, ok := v.(string); ok && s != "" {
			return s
		}
	}
	return "user-self"
}

func bindJSON(c *app.RequestContext, dst any) error {
	if len(c.Request.Body()) == 0 {
		return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "请求体不能为空")
	}
	return request.BindAndValidate(c, dst)
}

func bindOptionalJSON(c *app.RequestContext, dst any) error {
	if len(strings.TrimSpace(string(c.Request.Body()))) == 0 {
		return nil
	}
	return request.BindAndValidate(c, dst)
}

func (h *Handler) Ping(ctx context.Context, c *app.RequestContext) {
	resp, err := h.client.Ping(ctx)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	response.Success(c, dto.PingResponse{
		Message:   resp.Message,
		RequestID: resp.RequestId,
	})
}

const sseHeartbeatInterval = 20 * time.Second

var ssePingFrame = []byte("data: {\"type\":\"ping\"}\n\n")

func (h *Handler) StreamEvents(ctx context.Context, c *app.RequestContext) {
	scope := scopedWorkspaceID(c)
	uid := actorID(c)
	userTopic := "user:" + uid
	var ch <-chan sse.Event
	var unsubscribe func()
	if isGlobalScopeParam(scope) {
		if h.client != nil {
			wsResp, err := h.client.ListWorkspaces(ctx)
			if err != nil {
				response.Reply(c, nil, err)
				return
			}
			ids := make([]string, 0, len(wsResp.GetWorkspaces())+1)
			for _, w := range wsResp.GetWorkspaces() {
				if w != nil && w.Id != "" {
					ids = append(ids, w.Id)
				}
			}
			ids = append(ids, userTopic)
			ch, unsubscribe = h.hub.SubscribeMany(ids)
		} else {
			ch, unsubscribe = h.hub.Subscribe(sse.GlobalScope)
		}
	} else {
		if h.client != nil {
			wsResp, err := h.client.ListWorkspaces(ctx)
			if err != nil {
				response.Reply(c, nil, err)
				return
			}
			allowed := false
			for _, w := range wsResp.GetWorkspaces() {
				if w != nil && w.Id == scope {
					allowed = true
					break
				}
			}
			if !allowed {
				response.Reply(c, nil, errno.New(http.StatusForbidden, "FORBIDDEN", "您不是该工作空间成员"))
				return
			}
		}
		ch, unsubscribe = h.hub.SubscribeMany([]string{scope, userTopic})
	}

	c.Response.Header.Set("Content-Type", "text/event-stream; charset=utf-8")
	c.Response.Header.Set("Cache-Control", "no-cache")
	c.Response.Header.Set("Connection", "keep-alive")
	c.Response.Header.Set("X-Accel-Buffering", "no")

	pr, pw := io.Pipe()
	c.SetBodyStream(pr, -1)

	go func() {
		defer unsubscribe()
		defer pw.Close()
		if _, err := pw.Write([]byte(": connected\n\n")); err != nil {
			return
		}
		if _, err := pw.Write(ssePingFrame); err != nil {
			return
		}
		ticker := time.NewTicker(sseHeartbeatInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case ev, ok := <-ch:
				if !ok {
					return
				}
				if _, err := pw.Write([]byte("data: ")); err != nil {
					return
				}
				if _, err := pw.Write(ev.Data); err != nil {
					return
				}
				if _, err := pw.Write([]byte("\n\n")); err != nil {
					return
				}
			case <-ticker.C:
				if _, err := pw.Write(ssePingFrame); err != nil {
					return
				}
			}
		}
	}()
}
