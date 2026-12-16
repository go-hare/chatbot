package router

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	imhandler "chatbot/backend/gateway/handlers/im"
	"chatbot/backend/pkg/errno"
	applog "chatbot/backend/pkg/log"
	"chatbot/backend/pkg/response"
	"github.com/bytedance/gopkg/cloud/metainfo"
	"github.com/cloudwego/hertz/pkg/app"
	"github.com/cloudwego/hertz/pkg/app/server"
	"github.com/golang-jwt/jwt/v5"
)

func validateCORSOrigin(raw string) (string, bool) {
	origin := strings.TrimSpace(raw)
	if origin == "" || origin == "*" || strings.EqualFold(origin, "null") {
		return "", false
	}
	if strings.HasSuffix(origin, "/") {
		return "", false
	}
	u, err := url.Parse(origin)
	if err != nil {
		return "", false
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", false
	}
	if u.Host == "" || u.User != nil || u.Path != "" || u.RawPath != "" || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" {
		return "", false
	}
	if strings.ContainsAny(u.Host, "* \t\r\n") {
		return "", false
	}
	if origin != u.Scheme+"://"+u.Host {
		return "", false
	}
	return origin, true
}

func corsMiddleware() app.HandlerFunc {
	allowedOrigins := map[string]bool{
		"http://localhost:3000": true,
		"http://127.0.0.1:3000": true,
		"http://localhost:4200": true,
		"http://127.0.0.1:4200": true,
	}
	if extra := strings.TrimSpace(os.Getenv("CORS_ALLOWED_ORIGINS")); extra != "" {
		for _, raw := range strings.Split(extra, ",") {
			if origin, ok := validateCORSOrigin(raw); ok {
				allowedOrigins[origin] = true
			}
		}
	}
	return func(ctx context.Context, c *app.RequestContext) {
		c.Header("Vary", "Origin")
		origin := string(c.GetHeader("Origin"))
		if origin != "" && allowedOrigins[origin] {
			c.Header("Access-Control-Allow-Origin", origin)
			c.Header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
			c.Header("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Workspace-ID, X-Request-ID")
			c.Header("Access-Control-Expose-Headers", "X-Request-ID")
			c.Header("Access-Control-Allow-Credentials", "true")
		}
		if string(c.Method()) == http.MethodOptions {
			c.AbortWithStatus(http.StatusNoContent)
			return
		}
		c.Next(ctx)
	}
}

type patResolver func(ctx context.Context, tokenHash string) (string, error)

type daemonTokenResolver func(ctx context.Context, tokenHash string) (imhandler.ResolvedDaemonToken, error)

type taskTokenVerifier func(rawToken string) (imhandler.TaskTokenClaims, error)

func sha256Hex(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

func isDaemonControlRoute(method, path string) bool {
	if path == "/api/v1/daemon/ws" {
		return true
	}
	if method == http.MethodGet && strings.HasPrefix(path, "/api/v1/uploads/") {
		return true
	}
	if strings.HasPrefix(path, "/api/v1/daemon/") && !strings.HasPrefix(path, "/api/v1/daemon/tokens") {
		if strings.HasSuffix(path, "/supplements") {
			return false
		}
		return true
	}
	return false
}

func isDaemonTaskRoute(method, path string) bool {
	if !strings.HasPrefix(path, "/api/v1/daemon/tasks/") || path == "/api/v1/daemon/tasks/claim" {
		return false
	}
	// Explicitly restrict mtt_ to task execution callbacks only; never allow uploads or appending supplements.
	for _, suffix := range []string{"/status", "/start", "/prepare-lease", "/session", "/events", "/complete", "/fail", "/supplements/claim"} {
		if strings.HasSuffix(path, suffix) {
			return true
		}
	}
	return false
}

// gatewayAuthMiddleware resolves credentials in order:
//  1. Authorization: Bearer <token>
//  2. Cookie chatbot_session
//  3. Query ?token=<token> (only when allowQueryToken is true, e.g. SSE EventSource / WS)
//
// Supported token prefixes:
//   - "pat_": Personal Access Token validated via IMService.ResolvePersonalAccessToken
//   - "mdt_": Dedicated Daemon Token strictly scoped to /api/v1/daemon/* + bound daemonId
//   - "mtt_": Short-lived Per-Task Token strictly scoped to /api/v1/daemon/tasks/:id/*
//   - otherwise: HS256 user session JWT
func gatewayAuthMiddleware(
	secret []byte,
	resolvePAT patResolver,
	resolveDaemon daemonTokenResolver,
	verifyTask taskTokenVerifier,
	allowQueryToken bool,
) app.HandlerFunc {
	parser := jwt.NewParser(jwt.WithValidMethods([]string{"HS256"}), jwt.WithExpirationRequired())
	return func(ctx context.Context, c *app.RequestContext) {
		rawToken := ""
		if parts := strings.Fields(string(c.GetHeader("Authorization"))); len(parts) == 2 && strings.EqualFold(parts[0], "Bearer") {
			rawToken = parts[1]
		}
		if rawToken == "" {
			rawToken = strings.TrimSpace(string(c.Cookie(imhandler.SessionCookieName)))
		}
		if rawToken == "" && allowQueryToken {
			rawToken = strings.TrimSpace(c.Query("token"))
		}
		if rawToken == "" {
			c.Header("WWW-Authenticate", "Bearer")
			response.Abort(c, errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "需要有效的 Bearer token"))
			return
		}

		reqPath := string(c.Request.URI().Path())
		reqMethod := string(c.Method())
		var uid string
		switch {
		case strings.HasPrefix(rawToken, "pat_"):
			if resolvePAT == nil {
				c.Header("WWW-Authenticate", "Bearer")
				response.Abort(c, errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "需要有效的 Bearer token"))
				return
			}
			tokenHash := sha256Hex(rawToken)
			resolved, err := resolvePAT(ctx, tokenHash)
			if err != nil {
				if errno.Code(err) == http.StatusUnauthorized {
					c.Header("WWW-Authenticate", "Bearer")
				}
				response.Abort(c, err)
				return
			}
			uid = strings.TrimSpace(resolved)
			if uid == "" {
				c.Header("WWW-Authenticate", "Bearer")
				response.Abort(c, errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "需要有效的 Bearer token"))
				return
			}
			c.Set("auth_kind", imhandler.AuthKindPAT)
			c.Set("auth_token_hash", tokenHash)

		case strings.HasPrefix(rawToken, "mdt_"):
			if !isDaemonControlRoute(reqMethod, reqPath) {
				response.Abort(c, errno.New(http.StatusForbidden, "FORBIDDEN", "Daemon Token 仅限访问 Daemon 控制面接口"))
				return
			}
			if resolveDaemon == nil {
				c.Header("WWW-Authenticate", "Bearer")
				response.Abort(c, errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "需要有效的 Bearer token"))
				return
			}
			tokenHash := sha256Hex(rawToken)
			resolved, err := resolveDaemon(ctx, tokenHash)
			if err != nil {
				if errno.Code(err) == http.StatusUnauthorized {
					c.Header("WWW-Authenticate", "Bearer")
				}
				response.Abort(c, err)
				return
			}
			uid = strings.TrimSpace(resolved.OwnerUserID)
			if uid == "" {
				c.Header("WWW-Authenticate", "Bearer")
				response.Abort(c, errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "需要有效的 Bearer token"))
				return
			}
			c.Set("auth_kind", imhandler.AuthKindDaemon)
			c.Set("auth_token_hash", tokenHash)
			c.Set("daemon_token_id", resolved.TokenID)
			c.Set("daemon_token_daemon_id", resolved.DaemonID)
			c.Set("daemon_token_workspace_id", resolved.WorkspaceID)

		case strings.HasPrefix(rawToken, imhandler.TaskTokenPrefix):
			if !isDaemonTaskRoute(reqMethod, reqPath) {
				response.Abort(c, errno.New(http.StatusForbidden, "FORBIDDEN", "Task Token 仅限访问所属任务接口"))
				return
			}
			if verifyTask == nil {
				c.Header("WWW-Authenticate", "Bearer")
				response.Abort(c, errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "需要有效的 Bearer token"))
				return
			}
			claims, err := verifyTask(rawToken)
			if err != nil {
				c.Header("WWW-Authenticate", "Bearer")
				response.Abort(c, errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "Task Token 无效或已过期"))
				return
			}
			uid = strings.TrimSpace(claims.Subject)
			c.Set("auth_kind", imhandler.AuthKindTask)
			c.Set("task_token_task_id", claims.TaskID)
			c.Set("task_token_runtime_id", claims.RuntimeID)
			c.Set("task_token_claim_gen", claims.ClaimGen)

		default:
			type userSessionClaims struct {
				Kind string `json:"kind"`
				jwt.RegisteredClaims
			}
			claims := new(userSessionClaims)
			token, err := parser.ParseWithClaims(rawToken, claims, func(*jwt.Token) (any, error) { return secret, nil })
			if err != nil || !token.Valid || strings.TrimSpace(claims.Subject) == "" || strings.TrimSpace(claims.Kind) != "" {
				c.Header("WWW-Authenticate", "Bearer")
				response.Abort(c, errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "需要有效的 Bearer token"))
				return
			}
			uid = strings.TrimSpace(claims.Subject)
			c.Set("auth_kind", imhandler.AuthKindUser)
		}

		c.Set("authenticated_subject", uid)
		ctx = applog.With(ctx, applog.KeyUserID, uid)
		ctx = metainfo.WithPersistentValue(ctx, "user_id", uid)
		c.Next(ctx)
	}
}

func Register(h *server.Hertz, handler *imhandler.Handler, secret []byte) {
	// Prevent Hertz from returning hijacked WebSocket connections to its connection pool.
	h.NoHijackConnPool = true
	h.Use(corsMiddleware())

	rlBackend := handler.GetRateLimitBackend()
	inviteRateLimit := rateLimitMiddleware(newScopedIPRateLimiter("invite", inviteRateLimitPerMinFromEnv(), time.Minute, rlBackend))
	authRateLimit := rateLimitMiddleware(newScopedIPRateLimiter("auth", authRateLimitPerMinFromEnv(), time.Minute, rlBackend))
	daemonRegisterRateLimit := rateLimitMiddleware(newScopedIPRateLimiter("daemon_reg", daemonRateLimitPerMinFromEnv(), time.Minute, rlBackend))

	// Public routes & operational metrics
	h.GET("/metrics", handler.GetMetrics)
	h.GET("/api/v1/ping", handler.Ping)
	h.GET("/api/v1/app/version", handler.GetAppVersion)
	h.GET("/api/v1/invites/:code", inviteRateLimit, handler.PreviewInvite)
	h.GET("/api/v1/cards/:code", inviteRateLimit, handler.PreviewCard)
	h.POST("/api/v1/auth/register", authRateLimit, handler.Register)
	h.POST("/api/v1/auth/login", authRateLimit, handler.Login)
	h.POST("/api/v1/auth/logout", handler.Logout)

	// SSE real-time stream (supports Bearer header, chatbot_session cookie, or ?token=<token>)
	h.GET("/api/v1/events/stream", gatewayAuthMiddleware(secret, handler.ResolvePAT, handler.ResolveDaemonToken, handler.VerifyTaskToken, true), handler.StreamEvents)

	// Local Agent Daemon WebSocket (supports Bearer header, chatbot_session cookie, or ?token=<token>)
	h.GET("/api/v1/daemon/ws", gatewayAuthMiddleware(secret, handler.ResolvePAT, handler.ResolveDaemonToken, handler.VerifyTaskToken, true), handler.DaemonWebSocket)

	// Authenticated REST API (supports Bearer JWT/PAT/MDT/MTT or chatbot_session cookie)
	api := h.Group("/api/v1", gatewayAuthMiddleware(secret, handler.ResolvePAT, handler.ResolveDaemonToken, handler.VerifyTaskToken, false))

	// Auth & Personal Access Tokens
	api.GET("/auth/me", handler.GetAuthMe)
	api.POST("/auth/password", handler.ChangePassword)
	api.GET("/auth/tokens", handler.ListPersonalAccessTokens)
	api.POST("/auth/tokens", handler.CreatePersonalAccessToken)
	api.DELETE("/auth/tokens/:id", handler.RevokePersonalAccessToken)

	// Workspaces
	api.GET("/workspaces", handler.ListWorkspaces)
	api.POST("/workspaces", handler.CreateWorkspace)
	api.PATCH("/workspaces/:id", handler.UpdateWorkspace)
	api.GET("/workspaces/:id/members", handler.ListWorkspaceMembers)
	api.DELETE("/workspaces/:id/members/:userId", handler.RemoveWorkspaceMember)
	api.POST("/workspaces/:id/invites", handler.CreateWorkspaceInvite)
	api.POST("/workspaces/join", inviteRateLimit, handler.JoinWorkspace)
	api.POST("/workspaces/:id/agents/:agentId", handler.MountAgentToWorkspace)
	api.DELETE("/workspaces/:id/agents/:agentId", handler.UnmountAgentFromWorkspace)

	// User & Settings
	api.GET("/me", handler.GetCurrentUser)
	api.PATCH("/me", handler.UpdateUserProfile)
	api.GET("/me/settings", handler.GetUserSettings)
	api.PATCH("/me/settings", handler.UpdateUserSettings)

	// Groups & Messages
	api.GET("/groups", handler.ListGroups)
	api.POST("/groups", handler.CreateGroup)
	api.POST("/groups/join", inviteRateLimit, handler.JoinGroupByInvite)
	api.GET("/groups/:id", handler.GetGroup)
	api.PATCH("/groups/:id", handler.UpdateGroup)
	api.DELETE("/groups/:id", handler.DissolveGroup)
	api.POST("/groups/:id/invites", handler.CreateGroupInvite)
	api.POST("/groups/:id/members", handler.AddGroupMember)
	api.DELETE("/groups/:id/members/:memberId", handler.RemoveGroupMember)
	api.POST("/groups/:id/read", handler.MarkGroupRead)
	api.GET("/groups/:id/messages", handler.ListMessages)
	api.GET("/groups/:id/messages/page", handler.ListMessagesPage)
	api.POST("/groups/:id/messages", handler.SendMessage)
	api.POST("/groups/:id/cancel", handler.CancelStreaming)
	api.POST("/groups/:id/context/reset", handler.ResetGroupContext)
	api.POST("/groups/:id/messages/:seq/recall", handler.RecallMessage)
	api.POST("/groups/:id/messages/:seq/reactions", handler.ToggleReaction)

	// Team Issues & Customizable Status Catalog
	api.GET("/issue-statuses", handler.ListIssueStatuses)
	api.POST("/issue-statuses", handler.CreateIssueStatus)
	api.PATCH("/issue-statuses/:id", handler.UpdateIssueStatus)
	api.POST("/issue-statuses/reorder", handler.ReorderIssueStatuses)
	api.DELETE("/issue-statuses/:id", handler.DeleteIssueStatus)
	api.GET("/issues", handler.ListIssues)
	api.POST("/issues", handler.CreateIssue)
	api.PATCH("/issues/:id", handler.UpdateIssue)
	api.DELETE("/issues/:id", handler.DeleteIssue)

	// Agents, Config & Three-Root Skills
	api.GET("/agents", handler.ListAgents)
	api.POST("/agents", handler.CreateAgent)
	api.PATCH("/agents/:id", handler.UpdateAgent)
	api.PATCH("/agents/:id/config", handler.UpdateAgentConfig)
	api.GET("/agents/:id/env", handler.GetAgentEnv)
	api.PUT("/agents/:id/env", handler.PutAgentEnv)
	api.PATCH("/agents/:id/wake-mode", handler.UpdateAgentWakeMode)
	api.GET("/skills", handler.ListWorkspaceSkills)
	api.GET("/agents/:id/skills", handler.ListAgentSkills)
	api.POST("/agents/:id/skills/sync", handler.SyncAgentSkills)
	api.PATCH("/agents/:id/skills/toggle", handler.ToggleAgentSkill)
	api.POST("/agents/:id/skills/import", handler.ImportAgentSkill)

	// Contacts & Knowledge
	api.GET("/contacts", handler.ListContacts)
	api.GET("/contacts/search", handler.SearchContacts)
	api.POST("/contacts/friend-requests", handler.SendFriendRequest)
	api.POST("/contacts/friend-requests/:id/respond", handler.RespondFriendRequest)
	api.DELETE("/contacts/friends/:friendId", handler.RemoveFriend)
	api.POST("/contacts/group-invitations/:id/respond", handler.RespondGroupInvitation)
	api.GET("/groups/:id/knowledge", handler.ListKnowledgeFiles)
	api.POST("/groups/:id/knowledge", handler.AddKnowledgeFile)
	api.DELETE("/groups/:id/knowledge/:fileId", handler.DeleteKnowledgeFile)

	// Group Scheduled Jobs
	api.GET("/groups/:id/schedules", handler.ListGroupSchedules)
	api.POST("/groups/:id/schedules", handler.CreateGroupSchedule)
	api.PATCH("/groups/:id/schedules/:jobId", handler.UpdateGroupSchedule)
	api.DELETE("/groups/:id/schedules/:jobId", handler.DeleteGroupSchedule)
	api.POST("/groups/:id/schedules/:jobId/run", handler.RunGroupScheduleNow)
	api.GET("/groups/:id/schedules/:jobId/runs", handler.ListScheduledJobRuns)

	// File & Image Uploads (cookie + Bearer authenticated)
	api.POST("/uploads", handler.UploadFile)
	api.GET("/uploads/:id/:filename", handler.GetUpload)

	// Local Agent Daemon control plane & dedicated daemon tokens
	api.GET("/daemon/tokens", handler.ListDaemonTokens)
	api.POST("/daemon/tokens", handler.CreateDaemonToken)
	api.DELETE("/daemon/tokens/:id", handler.RevokeDaemonToken)
	api.GET("/daemon/status", handler.GetDaemonStatus)
	api.POST("/daemon/register", daemonRegisterRateLimit, handler.RegisterDaemon)
	api.POST("/daemon/deregister", handler.DeregisterDaemon)
	api.POST("/daemon/tasks/claim", handler.ClaimDaemonTask)
	api.GET("/daemon/tasks/:id/status", handler.GetDaemonTaskStatus)
	api.POST("/daemon/tasks/:id/prepare-lease", handler.ExtendDaemonTaskPrepareLease)
	api.POST("/daemon/tasks/:id/start", handler.StartDaemonTask)
	api.POST("/daemon/tasks/:id/session", handler.PinDaemonTaskSession)
	api.POST("/daemon/tasks/:id/events", handler.PushDaemonTaskEvents)
	api.POST("/daemon/tasks/:id/supplements", handler.AppendDaemonTaskSupplement)
	api.POST("/daemon/tasks/:id/supplements/claim", handler.ClaimDaemonTaskSupplements)
	api.POST("/daemon/tasks/:id/complete", handler.CompleteDaemonTask)
	api.POST("/daemon/tasks/:id/fail", handler.FailDaemonTask)
	api.POST("/daemon/agents/:id/skills", handler.UpdateDaemonAgentSkills)

	h.NoRoute(func(_ context.Context, c *app.RequestContext) {
		response.Write(c, http.StatusNotFound, response.Envelope{Code: http.StatusNotFound, Reason: "NOT_FOUND", Msg: "路由不存在"})
	})
	h.NoMethod(func(_ context.Context, c *app.RequestContext) {
		response.Write(c, http.StatusMethodNotAllowed, response.Envelope{Code: http.StatusMethodNotAllowed, Reason: "METHOD_NOT_ALLOWED", Msg: "请求方法不支持"})
	})
}
