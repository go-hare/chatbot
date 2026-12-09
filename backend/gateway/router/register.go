package router

import (
	"context"
	"net/http"
	"strings"

	imhandler "chatbot/backend/gateway/handlers/im"
	"chatbot/backend/pkg/errno"
	applog "chatbot/backend/pkg/log"
	"chatbot/backend/pkg/middleware"
	"chatbot/backend/pkg/response"
	"github.com/bytedance/gopkg/cloud/metainfo"
	"github.com/cloudwego/hertz/pkg/app"
	"github.com/cloudwego/hertz/pkg/app/server"
	"github.com/golang-jwt/jwt/v5"
)

func corsMiddleware() app.HandlerFunc {
	allowedOrigins := map[string]bool{
		"http://localhost:4200": true,
		"http://127.0.0.1:4200": true,
	}
	return func(ctx context.Context, c *app.RequestContext) {
		origin := string(c.GetHeader("Origin"))
		if allowedOrigins[origin] {
			c.Header("Access-Control-Allow-Origin", origin)
			c.Header("Vary", "Origin")
		}
		c.Header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
		c.Header("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Workspace-ID, X-Request-ID")
		c.Header("Access-Control-Expose-Headers", "X-Request-ID")
		c.Header("Access-Control-Allow-Credentials", "true")
		if string(c.Method()) == http.MethodOptions {
			c.AbortWithStatus(http.StatusNoContent)
			return
		}
		c.Next(ctx)
	}
}

// sseJWTMiddleware accepts Authorization: Bearer <jwt> OR ?token=<jwt> for browser EventSource.
func sseJWTMiddleware(secret []byte) app.HandlerFunc {
	parser := jwt.NewParser(jwt.WithValidMethods([]string{"HS256"}), jwt.WithExpirationRequired())
	return func(ctx context.Context, c *app.RequestContext) {
		rawToken := ""
		if parts := strings.Fields(string(c.GetHeader("Authorization"))); len(parts) == 2 && strings.EqualFold(parts[0], "Bearer") {
			rawToken = parts[1]
		}
		if rawToken == "" {
			rawToken = strings.TrimSpace(c.Query("token"))
		}
		if rawToken == "" {
			c.Header("WWW-Authenticate", "Bearer")
			response.Abort(c, errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "需要有效的 Bearer token"))
			return
		}
		claims := new(jwt.RegisteredClaims)
		token, err := parser.ParseWithClaims(rawToken, claims, func(*jwt.Token) (any, error) { return secret, nil })
		if err != nil || !token.Valid || strings.TrimSpace(claims.Subject) == "" {
			c.Header("WWW-Authenticate", "Bearer")
			response.Abort(c, errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "需要有效的 Bearer token"))
			return
		}
		c.Set("authenticated_subject", claims.Subject)
		ctx = applog.With(ctx, applog.KeyUserID, claims.Subject)
		ctx = metainfo.WithPersistentValue(ctx, "user_id", claims.Subject)
		c.Next(ctx)
	}
}

func Register(h *server.Hertz, handler *imhandler.Handler, secret []byte) {
	h.Use(corsMiddleware())

	// Public routes
	h.GET("/api/v1/ping", handler.Ping)
	h.POST("/api/v1/auth/dev-session", handler.DevSession)

	// SSE real-time stream (supports Bearer header or ?token=<jwt>)
	h.GET("/api/v1/events/stream", sseJWTMiddleware(secret), handler.StreamEvents)

	// Authenticated REST API
	api := h.Group("/api/v1", middleware.JWT(secret))

	// Workspaces
	api.GET("/workspaces", handler.ListWorkspaces)
	api.POST("/workspaces", handler.CreateWorkspace)
	api.PATCH("/workspaces/:id", handler.UpdateWorkspace)
	api.GET("/workspaces/:id/members", handler.ListWorkspaceMembers)
	api.POST("/workspaces/:id/invites", handler.CreateWorkspaceInvite)
	api.POST("/workspaces/join", handler.JoinWorkspace)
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
	api.GET("/groups/:id", handler.GetGroup)
	api.PATCH("/groups/:id", handler.UpdateGroup)
	api.DELETE("/groups/:id", handler.DissolveGroup)
	api.POST("/groups/:id/members", handler.AddGroupMember)
	api.DELETE("/groups/:id/members/:memberId", handler.RemoveGroupMember)
	api.POST("/groups/:id/read", handler.MarkGroupRead)
	api.GET("/groups/:id/messages", handler.ListMessages)
	api.POST("/groups/:id/messages", handler.SendMessage)
	api.POST("/groups/:id/cancel", handler.CancelStreaming)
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
	api.PATCH("/agents/:id", handler.UpdateAgent)
	api.PATCH("/agents/:id/config", handler.UpdateAgentConfig)
	api.GET("/agents/:id/env", handler.GetAgentEnv)
	api.PUT("/agents/:id/env", handler.PutAgentEnv)
	api.PATCH("/agents/:id/wake-mode", handler.UpdateAgentWakeMode)
	api.POST("/agents/pairing-codes", handler.CreatePairingCode)
	api.POST("/agents/pair", handler.PairAgent)
	api.GET("/skills", handler.ListWorkspaceSkills)
	api.GET("/agents/:id/skills", handler.ListAgentSkills)
	api.POST("/agents/:id/skills/sync", handler.SyncAgentSkills)
	api.PATCH("/agents/:id/skills/toggle", handler.ToggleAgentSkill)
	api.POST("/agents/:id/skills/import", handler.ImportAgentSkill)

	// Contacts & Knowledge
	api.GET("/contacts", handler.ListContacts)
	api.POST("/contacts/friend-requests/:id/respond", handler.RespondFriendRequest)
	api.POST("/contacts/group-invitations/:id/respond", handler.RespondGroupInvitation)
	api.GET("/groups/:id/knowledge", handler.ListKnowledgeFiles)
	api.POST("/groups/:id/knowledge", handler.AddKnowledgeFile)
	api.DELETE("/groups/:id/knowledge/:fileId", handler.DeleteKnowledgeFile)

	h.NoRoute(func(_ context.Context, c *app.RequestContext) {
		response.Write(c, http.StatusNotFound, response.Envelope{Code: http.StatusNotFound, Reason: "NOT_FOUND", Msg: "路由不存在"})
	})
	h.NoMethod(func(_ context.Context, c *app.RequestContext) {
		response.Write(c, http.StatusMethodNotAllowed, response.Envelope{Code: http.StatusMethodNotAllowed, Reason: "METHOD_NOT_ALLOWED", Msg: "请求方法不支持"})
	})
}
