package im

import (
	"context"
	"io"
	"net/http"
	"strings"
	"time"

	"chatbot/backend/gateway/dto"
	"chatbot/backend/gateway/sse"
	"chatbot/backend/kitex_gen/im/imservice"
	"chatbot/backend/pkg/errno"
	"chatbot/backend/pkg/request"
	"chatbot/backend/pkg/response"
	"github.com/bytedance/gopkg/cloud/metainfo"
	"github.com/cloudwego/hertz/pkg/app"
	"github.com/golang-jwt/jwt/v5"
)

type Handler struct {
	client    imservice.Client
	hub       *sse.EventHub
	responder *sse.AgentResponder
	jwtSecret []byte
}

func New(client imservice.Client, hub *sse.EventHub, responder *sse.AgentResponder, jwtSecret []byte) *Handler {
	return &Handler{
		client:    client,
		hub:       hub,
		responder: responder,
		jwtSecret: jwtSecret,
	}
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

type devSessionRequest struct {
	UserID string `json:"userId"`
}

func (h *Handler) DevSession(ctx context.Context, c *app.RequestContext) {
	var req devSessionRequest
	if err := bindOptionalJSON(c, &req); err != nil {
		response.Reply(c, nil, err)
		return
	}
	uid := strings.TrimSpace(req.UserID)
	if uid == "" {
		uid = "user-self"
	}
	if uid != "user-self" && uid != "user-zhou" {
		response.Reply(c, nil, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "开发会话仅支持 user-self 或 user-zhou"))
		return
	}
	token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.RegisteredClaims{
		Subject:   uid,
		IssuedAt:  jwt.NewNumericDate(time.Now()),
		ExpiresAt: jwt.NewNumericDate(time.Now().Add(24 * time.Hour)),
	}).SignedString(h.jwtSecret)
	if err != nil {
		response.Reply(c, nil, errno.New(http.StatusInternalServerError, "INTERNAL_SERVER_ERROR", "签发会话令牌失败").WithCause(err))
		return
	}
	rpcCtx := metainfo.WithPersistentValue(ctx, "user_id", uid)
	userResp, err := h.client.GetCurrentUser(rpcCtx)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	wsResp, err := h.client.ListWorkspaces(rpcCtx)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	response.Success(c, map[string]any{
		"token":      token,
		"user":       dto.FromHuman(userResp),
		"workspaces": dto.FromWorkspaces(wsResp.GetWorkspaces()),
	})
}

func (h *Handler) StreamEvents(ctx context.Context, c *app.RequestContext) {
	scope := scopedWorkspaceID(c)
	var ch <-chan sse.Event
	var unsubscribe func()
	if isGlobalScopeParam(scope) {
		if h.client != nil {
			wsResp, err := h.client.ListWorkspaces(ctx)
			if err != nil {
				response.Reply(c, nil, err)
				return
			}
			ids := make([]string, 0, len(wsResp.GetWorkspaces()))
			for _, w := range wsResp.GetWorkspaces() {
				if w != nil && w.Id != "" {
					ids = append(ids, w.Id)
				}
			}
			ch, unsubscribe = h.hub.SubscribeMany(ids)
		} else {
			ch, unsubscribe = h.hub.Subscribe(sse.GlobalScope)
		}
	} else {
		ch, unsubscribe = h.hub.Subscribe(scope)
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
		ticker := time.NewTicker(25 * time.Second)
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
				if _, err := pw.Write([]byte(": ping\n\n")); err != nil {
					return
				}
			}
		}
	}()
}
