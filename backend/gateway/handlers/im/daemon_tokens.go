package im

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"errors"
	"net/http"
	"strings"
	"time"

	"chatbot/backend/gateway/cluster"
	"chatbot/backend/gateway/daemonws"
	"chatbot/backend/pkg/errno"
	"chatbot/backend/pkg/response"
	imdao "chatbot/backend/services/im/dao"
	"github.com/cloudwego/hertz/pkg/app"
	"github.com/golang-jwt/jwt/v5"
	"gorm.io/gorm"
)

const (
	TaskTokenPrefix     = "mtt_"
	defaultTaskTokenTTL = 4 * time.Hour
	AuthKindUser        = "user"
	AuthKindPAT         = "pat"
	AuthKindDaemon      = "daemon"
	AuthKindTask        = "task"
)

// TaskTokenClaims encodes a short-lived per-task credential strictly bound to
// one task_id, runtime_id, and owner user_id.
type TaskTokenClaims struct {
	TaskID    string `json:"tid"`
	RuntimeID string `json:"rid"`
	ClaimGen  int64  `json:"cg,omitempty"`
	Kind      string `json:"kind"`
	jwt.RegisteredClaims
}

// deriveTaskTokenSecret derives an isolated HMAC key for `mtt_` per-task JWTs
// so stripping the "mtt_" prefix can NEVER verify as a user session JWT.
func deriveTaskTokenSecret(baseSecret []byte) []byte {
	mac := hmac.New(sha256.New, baseSecret)
	_, _ = mac.Write([]byte("chatbot:mtt:v1"))
	return mac.Sum(nil)
}

// MintTaskToken signs a short-lived `mtt_` token scoped to a single claimed task.
func MintTaskToken(secret []byte, ownerUserID, taskID, runtimeID string, ttl time.Duration) (string, error) {
	return MintTaskTokenWithClaimGen(secret, ownerUserID, taskID, runtimeID, 0, ttl)
}

// MintTaskTokenWithClaimGen signs a short-lived `mtt_` token pinned to taskID, runtimeID, and claimGen.
func MintTaskTokenWithClaimGen(secret []byte, ownerUserID, taskID, runtimeID string, claimGen int64, ttl time.Duration) (string, error) {
	if len(secret) == 0 || strings.TrimSpace(taskID) == "" {
		return "", errors.New("secret and taskID are required")
	}
	if ttl <= 0 {
		ttl = defaultTaskTokenTTL
	}
	now := time.Now().UTC()
	claims := TaskTokenClaims{
		TaskID:    strings.TrimSpace(taskID),
		RuntimeID: strings.TrimSpace(runtimeID),
		ClaimGen:  claimGen,
		Kind:      AuthKindTask,
		RegisteredClaims: jwt.RegisteredClaims{
			Subject:   strings.TrimSpace(ownerUserID),
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(now.Add(ttl)),
		},
	}
	tok := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	signed, err := tok.SignedString(deriveTaskTokenSecret(secret))
	if err != nil {
		return "", err
	}
	return TaskTokenPrefix + signed, nil
}

// VerifyTaskToken parses and validates a `mtt_` per-task credential.
func VerifyTaskToken(secret []byte, rawToken string) (TaskTokenClaims, error) {
	if len(secret) == 0 || !strings.HasPrefix(rawToken, TaskTokenPrefix) {
		return TaskTokenClaims{}, errors.New("invalid task token")
	}
	taskKey := deriveTaskTokenSecret(secret)
	parser := jwt.NewParser(jwt.WithValidMethods([]string{"HS256"}), jwt.WithExpirationRequired())
	var claims TaskTokenClaims
	token, err := parser.ParseWithClaims(strings.TrimPrefix(rawToken, TaskTokenPrefix), &claims, func(*jwt.Token) (any, error) {
		return taskKey, nil
	})
	if err != nil || !token.Valid || claims.Kind != AuthKindTask || strings.TrimSpace(claims.TaskID) == "" || strings.TrimSpace(claims.Subject) == "" {
		return TaskTokenClaims{}, errors.New("invalid task token")
	}
	return claims, nil
}

// ResolvedDaemonToken carries authenticated scope from an `mdt_` token.
type ResolvedDaemonToken struct {
	TokenID     string
	OwnerUserID string
	DaemonID    string
	WorkspaceID string
}

// ResolveDaemonToken resolves a hashed `mdt_` token for gateway auth middleware.
func (h *Handler) ResolveDaemonToken(ctx context.Context, tokenHash string) (ResolvedDaemonToken, error) {
	if h == nil {
		return ResolvedDaemonToken{}, errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "无效的 Daemon Token")
	}
	if h.tokenCache != nil {
		if cached, hit := h.tokenCache.GetDaemonToken(ctx, tokenHash); hit {
			return ResolvedDaemonToken{
				TokenID:     cached.TokenID,
				OwnerUserID: cached.OwnerUserID,
				DaemonID:    cached.DaemonID,
				WorkspaceID: cached.WorkspaceID,
			}, nil
		}
	}
	rec, ok, err := h.getDaemonTokenStore().ResolveDaemonToken(ctx, tokenHash)
	if err != nil {
		return ResolvedDaemonToken{}, errno.New(http.StatusInternalServerError, "INTERNAL", "校验 Daemon Token 失败")
	}
	if !ok {
		return ResolvedDaemonToken{}, errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "Daemon Token 无效或已吊销")
	}
	if h.tokenCache != nil {
		h.tokenCache.SetDaemonToken(ctx, tokenHash, cluster.CachedDaemonToken{
			TokenID:     rec.ID,
			OwnerUserID: rec.OwnerUserID,
			DaemonID:    rec.DaemonID,
			WorkspaceID: rec.WorkspaceID,
		}, rec.ExpiresAt)
	}
	return ResolvedDaemonToken{
		TokenID:     rec.ID,
		OwnerUserID: rec.OwnerUserID,
		DaemonID:    rec.DaemonID,
		WorkspaceID: rec.WorkspaceID,
	}, nil
}

// VerifyTaskToken validates a per-task `mtt_` token using this gateway's signing secret.
func (h *Handler) VerifyTaskToken(rawToken string) (TaskTokenClaims, error) {
	if h == nil {
		return TaskTokenClaims{}, errors.New("handler nil")
	}
	return VerifyTaskToken(h.jwtSecret, rawToken)
}

func (h *Handler) mintDaemonTaskToken(active *daemonws.ActiveTask) string {
	if h == nil || active == nil || len(h.jwtSecret) == 0 {
		return ""
	}
	owner := strings.TrimSpace(active.OwnerUserID)
	if owner == "" {
		owner = strings.TrimSpace(active.ActorID)
	}
	tok, err := MintTaskTokenWithClaimGen(h.jwtSecret, owner, active.Task.TaskID, active.Task.RuntimeID, active.ClaimGen, defaultTaskTokenTTL)
	if err != nil {
		return ""
	}
	return tok
}

func requestAuthKind(c *app.RequestContext) string {
	if v, ok := c.Get("auth_kind"); ok {
		if s, ok := v.(string); ok && s != "" {
			return s
		}
	}
	return AuthKindUser
}

func requestAuthTokenHash(c *app.RequestContext) string {
	if v, ok := c.Get("auth_token_hash"); ok {
		if s, ok := v.(string); ok {
			return strings.TrimSpace(s)
		}
	}
	return ""
}

func requestDaemonTokenID(c *app.RequestContext) string {
	if v, ok := c.Get("daemon_token_id"); ok {
		if s, ok := v.(string); ok {
			return strings.TrimSpace(s)
		}
	}
	return ""
}

func requestDaemonTokenDaemonID(c *app.RequestContext) string {
	if v, ok := c.Get("daemon_token_daemon_id"); ok {
		if s, ok := v.(string); ok {
			return strings.TrimSpace(s)
		}
	}
	return ""
}

func requestDaemonTokenWorkspaceID(c *app.RequestContext) string {
	if v, ok := c.Get("daemon_token_workspace_id"); ok {
		if s, ok := v.(string); ok {
			return strings.TrimSpace(s)
		}
	}
	return ""
}

func requestTaskTokenTaskID(c *app.RequestContext) string {
	if v, ok := c.Get("task_token_task_id"); ok {
		if s, ok := v.(string); ok {
			return strings.TrimSpace(s)
		}
	}
	return ""
}

func requestTaskTokenRuntimeID(c *app.RequestContext) string {
	if v, ok := c.Get("task_token_runtime_id"); ok {
		if s, ok := v.(string); ok {
			return strings.TrimSpace(s)
		}
	}
	return ""
}

func requestTaskTokenClaimGen(c *app.RequestContext) int64 {
	if v, ok := c.Get("task_token_claim_gen"); ok {
		if n, ok := v.(int64); ok {
			return n
		}
	}
	return 0
}

// checkDaemonBinding enforces that an `mdt_` daemon token can only act for its bound
// daemonId / runtime prefix and (when configured) its bound workspaceId.
func (h *Handler) checkDaemonBinding(c *app.RequestContext, daemonID, runtimeID, wsID string) error {
	if requestAuthKind(c) != AuthKindDaemon {
		return nil
	}
	boundDaemonID := requestDaemonTokenDaemonID(c)
	if boundDaemonID == "" {
		return errno.New(http.StatusForbidden, "FORBIDDEN", "Daemon Token 缺少绑定的 daemonId")
	}
	if d := strings.TrimSpace(daemonID); d != "" && d != boundDaemonID {
		return errno.New(http.StatusForbidden, "FORBIDDEN", "Daemon Token 与目标 daemonId 不匹配")
	}
	if rt := strings.TrimSpace(runtimeID); rt != "" && rt != boundDaemonID && !strings.HasPrefix(rt, boundDaemonID+":") {
		return errno.New(http.StatusForbidden, "FORBIDDEN", "Daemon Token 与目标 runtimeId 不匹配")
	}
	if boundWS := requestDaemonTokenWorkspaceID(c); boundWS != "" {
		if targetWS := strings.TrimSpace(wsID); targetWS != "" && targetWS != boundWS {
			return errno.New(http.StatusForbidden, "FORBIDDEN", "Daemon Token 与目标工作空间不匹配")
		}
	}
	return nil
}

// checkTaskTokenScope enforces that an `mtt_` task token can only access its own taskId
// and (when bound) its own runtimeId.
func (h *Handler) checkTaskTokenScope(c *app.RequestContext, taskID string, runtimeID ...string) error {
	if requestAuthKind(c) != AuthKindTask {
		return nil
	}
	boundTaskID := requestTaskTokenTaskID(c)
	if boundTaskID == "" || boundTaskID != strings.TrimSpace(taskID) {
		return errno.New(http.StatusForbidden, "FORBIDDEN", "Task Token 仅限访问所属任务")
	}
	if len(runtimeID) > 0 {
		targetRT := strings.TrimSpace(runtimeID[0])
		boundRT := requestTaskTokenRuntimeID(c)
		if boundRT != "" && targetRT != "" && boundRT != targetRT {
			return errno.New(http.StatusForbidden, "FORBIDDEN", "Task Token 与目标 runtimeId 不匹配")
		}
	}
	return nil
}

type daemonTokenDTO struct {
	ID          string  `json:"id"`
	DaemonID    string  `json:"daemonId"`
	WorkspaceID string  `json:"workspaceId,omitempty"`
	Name        string  `json:"name"`
	TokenPrefix string  `json:"tokenPrefix"`
	LastUsedAt  *string `json:"lastUsedAt,omitempty"`
	ExpiresAt   *string `json:"expiresAt,omitempty"`
	RevokedAt   *string `json:"revokedAt,omitempty"`
	CreatedAt   string  `json:"createdAt"`
}

func toDaemonTokenDTO(rec imdao.DaemonTokenRecord) daemonTokenDTO {
	out := daemonTokenDTO{
		ID:          rec.ID,
		DaemonID:    rec.DaemonID,
		WorkspaceID: rec.WorkspaceID,
		Name:        rec.Name,
		TokenPrefix: rec.TokenPrefix,
		CreatedAt:   rec.CreatedAt.UTC().Format(time.RFC3339),
	}
	if rec.LastUsedAt != nil {
		s := rec.LastUsedAt.UTC().Format(time.RFC3339)
		out.LastUsedAt = &s
	}
	if rec.ExpiresAt != nil {
		s := rec.ExpiresAt.UTC().Format(time.RFC3339)
		out.ExpiresAt = &s
	}
	if rec.RevokedAt != nil {
		s := rec.RevokedAt.UTC().Format(time.RFC3339)
		out.RevokedAt = &s
	}
	return out
}

type createDaemonTokenBody struct {
	DaemonID      string `json:"daemonId"`
	WorkspaceID   string `json:"workspaceId"`
	Name          string `json:"name"`
	ExpiresInDays int    `json:"expiresInDays"`
}

func (h *Handler) ListDaemonTokens(ctx context.Context, c *app.RequestContext) {
	if kind := requestAuthKind(c); kind == AuthKindDaemon || kind == AuthKindTask {
		response.Reply(c, nil, errno.New(http.StatusForbidden, "FORBIDDEN", "仅用户凭据可管理 Daemon Token"))
		return
	}
	rows, err := h.getDaemonTokenStore().ListDaemonTokens(ctx, actorID(c))
	if err != nil {
		response.Reply(c, nil, errno.New(http.StatusInternalServerError, "INTERNAL", "查询 Daemon Token 失败"))
		return
	}
	out := make([]daemonTokenDTO, 0, len(rows))
	for _, r := range rows {
		out = append(out, toDaemonTokenDTO(r))
	}
	response.Success(c, out)
}

func (h *Handler) CreateDaemonToken(ctx context.Context, c *app.RequestContext) {
	if kind := requestAuthKind(c); kind == AuthKindDaemon || kind == AuthKindTask {
		response.Reply(c, nil, errno.New(http.StatusForbidden, "FORBIDDEN", "仅用户凭据可签发 Daemon Token"))
		return
	}
	var body createDaemonTokenBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	daemonID := strings.TrimSpace(body.DaemonID)
	if daemonID == "" {
		response.Reply(c, nil, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "daemonId 不能为空"))
		return
	}
	var expiresAt *time.Time
	if body.ExpiresInDays > 0 {
		t := time.Now().UTC().Add(time.Duration(body.ExpiresInDays) * 24 * time.Hour)
		expiresAt = &t
	}
	rec, plain, err := h.getDaemonTokenStore().CreateDaemonToken(ctx, actorID(c), daemonID, strings.TrimSpace(body.WorkspaceID), strings.TrimSpace(body.Name), expiresAt)
	if err != nil {
		response.Reply(c, nil, errno.New(http.StatusInternalServerError, "INTERNAL", "创建 Daemon Token 失败"))
		return
	}
	response.Success(c, map[string]any{
		"token":      toDaemonTokenDTO(rec),
		"plainToken": plain,
	})
}

func (h *Handler) RevokeDaemonToken(ctx context.Context, c *app.RequestContext) {
	if kind := requestAuthKind(c); kind == AuthKindDaemon || kind == AuthKindTask {
		response.Reply(c, nil, errno.New(http.StatusForbidden, "FORBIDDEN", "仅用户凭据可吊销 Daemon Token"))
		return
	}
	tokenID := strings.TrimSpace(c.Param("id"))
	if tokenID == "" {
		response.Reply(c, nil, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "tokenId 不能为空"))
		return
	}
	uid := actorID(c)
	revokedHash, err := h.getDaemonTokenStore().RevokeDaemonTokenReturningHash(ctx, uid, tokenID)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		response.Reply(c, nil, errno.New(http.StatusNotFound, "NOT_FOUND", "Daemon Token 不存在或已吊销"))
		return
	}
	if err != nil {
		response.Reply(c, nil, errno.New(http.StatusInternalServerError, "INTERNAL", "吊销 Daemon Token 失败"))
		return
	}
	if h.tokenCache != nil && revokedHash != "" {
		h.tokenCache.InvalidateDaemonToken(ctx, revokedHash)
	}
	if h.daemonHub != nil {
		h.daemonHub.DisconnectByDaemonToken(uid, tokenID, "")
	}
	response.Success(c, map[string]any{"revoked": true, "id": tokenID})
}
