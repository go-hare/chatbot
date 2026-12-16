package im

import (
	"context"
	"net/http"
	"strings"
	"time"

	"chatbot/backend/gateway/dto"
	"chatbot/backend/kitex_gen/im"
	"chatbot/backend/pkg/errno"
	"chatbot/backend/pkg/response"
	"github.com/bytedance/gopkg/cloud/metainfo"
	"github.com/cloudwego/hertz/pkg/app"
	"github.com/cloudwego/hertz/pkg/protocol"
	"github.com/golang-jwt/jwt/v5"
)

const (
	SessionCookieName   = "chatbot_session"
	SessionCookieMaxAge = 7 * 24 * 3600
)

func isSecureRequest(c *app.RequestContext) bool {
	if strings.EqualFold(string(c.Request.URI().Scheme()), "https") {
		return true
	}
	return strings.EqualFold(string(c.GetHeader("X-Forwarded-Proto")), "https")
}

func setSessionCookie(c *app.RequestContext, token string) {
	c.SetCookie(SessionCookieName, token, SessionCookieMaxAge, "/", "", protocol.CookieSameSiteLaxMode, isSecureRequest(c), true)
}

func clearSessionCookie(c *app.RequestContext) {
	c.SetCookie(SessionCookieName, "", -1, "/", "", protocol.CookieSameSiteLaxMode, isSecureRequest(c), true)
}

func (h *Handler) signSessionToken(uid string) (string, error) {
	token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.RegisteredClaims{
		Subject:   uid,
		IssuedAt:  jwt.NewNumericDate(time.Now()),
		ExpiresAt: jwt.NewNumericDate(time.Now().Add(time.Duration(SessionCookieMaxAge) * time.Second)),
	}).SignedString(h.jwtSecret)
	if err != nil {
		return "", errno.New(http.StatusInternalServerError, "INTERNAL_SERVER_ERROR", "签发会话令牌失败").WithCause(err)
	}
	return token, nil
}

func (h *Handler) ResolvePAT(ctx context.Context, tokenHash string) (string, error) {
	var revEpoch int64
	if h.tokenCache != nil {
		if uid, hit := h.tokenCache.GetPAT(ctx, tokenHash); hit && uid != "" {
			return uid, nil
		}
		revEpoch = h.tokenCache.PATRevocationEpoch(ctx)
	}
	if h.client == nil {
		return "", errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "需要有效的 Bearer token")
	}
	acct, err := h.client.ResolvePersonalAccessToken(ctx, tokenHash)
	if err != nil {
		return "", err
	}
	if acct == nil || strings.TrimSpace(acct.UserId) == "" {
		return "", errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "无效或已吊销的访问令牌")
	}
	if h.tokenCache != nil {
		var expiresAt *time.Time
		cacheAllowed := true
		if rawExp := strings.TrimSpace(acct.GetTokenExpiresAt()); rawExp != "" {
			parsed, pErr := time.Parse(time.RFC3339Nano, rawExp)
			if pErr != nil {
				parsed, pErr = time.Parse(time.RFC3339, rawExp)
			}
			if pErr != nil || parsed.IsZero() {
				// Fail closed: do not cache a PAT with an unparseable expiry timestamp.
				cacheAllowed = false
			} else {
				expUTC := parsed.UTC()
				expiresAt = &expUTC
			}
		}
		if cacheAllowed {
			h.tokenCache.SetPATIfEpoch(ctx, tokenHash, acct.UserId, expiresAt, revEpoch)
		}
	}
	return acct.UserId, nil
}

type registerBody struct {
	Username    string  `json:"username"`
	Email       string  `json:"email"`
	Password    string  `json:"password"`
	DisplayName *string `json:"displayName"`
}

func (h *Handler) Register(ctx context.Context, c *app.RequestContext) {
	var body registerBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	acct, err := h.client.RegisterUser(ctx, &im.RegisterUserReq{
		Username:    body.Username,
		Email:       body.Email,
		Password:    body.Password,
		DisplayName: body.DisplayName,
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	token, err := h.signSessionToken(acct.UserId)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	rpcCtx := metainfo.WithPersistentValue(ctx, "user_id", acct.UserId)
	wsResp, err := h.client.ListWorkspaces(rpcCtx)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	setSessionCookie(c, token)
	response.Success(c, map[string]any{
		"token":      token,
		"account":    dto.FromAuthAccount(acct),
		"workspaces": dto.FromWorkspaces(wsResp.GetWorkspaces()),
	})
}

type loginBody struct {
	Identifier string `json:"identifier"`
	Password   string `json:"password"`
}

func (h *Handler) Login(ctx context.Context, c *app.RequestContext) {
	var body loginBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	acct, err := h.client.AuthenticateUser(ctx, &im.AuthenticateUserReq{
		Identifier: body.Identifier,
		Password:   body.Password,
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	token, err := h.signSessionToken(acct.UserId)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	rpcCtx := metainfo.WithPersistentValue(ctx, "user_id", acct.UserId)
	wsResp, err := h.client.ListWorkspaces(rpcCtx)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	setSessionCookie(c, token)
	response.Success(c, map[string]any{
		"token":      token,
		"account":    dto.FromAuthAccount(acct),
		"workspaces": dto.FromWorkspaces(wsResp.GetWorkspaces()),
	})
}

func (h *Handler) Logout(_ context.Context, c *app.RequestContext) {
	clearSessionCookie(c)
	response.Success(c, map[string]any{"ok": true})
}

func (h *Handler) GetAuthMe(ctx context.Context, c *app.RequestContext) {
	uid := actorID(c)
	acct, err := h.client.GetAuthAccount(ctx, uid)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	wsResp, err := h.client.ListWorkspaces(ctx)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	response.Success(c, map[string]any{
		"account":    dto.FromAuthAccount(acct),
		"workspaces": dto.FromWorkspaces(wsResp.GetWorkspaces()),
	})
}

type changePasswordBody struct {
	OldPassword string `json:"oldPassword"`
	NewPassword string `json:"newPassword"`
}

func (h *Handler) ChangePassword(ctx context.Context, c *app.RequestContext) {
	var body changePasswordBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	if _, err := h.client.ChangePassword(ctx, &im.ChangePasswordReq{
		OldPassword:  body.OldPassword,
		NewPassword_: body.NewPassword,
	}); err != nil {
		response.Reply(c, nil, err)
		return
	}
	response.Success(c, map[string]any{"ok": true})
}

func (h *Handler) ListPersonalAccessTokens(ctx context.Context, c *app.RequestContext) {
	resp, err := h.client.ListPersonalAccessTokens(ctx)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	response.Success(c, map[string]any{
		"tokens": dto.FromPATs(resp.GetTokens()),
	})
}

type createPATBody struct {
	Name          string `json:"name"`
	ExpiresInDays *int32 `json:"expiresInDays"`
}

func (h *Handler) CreatePersonalAccessToken(ctx context.Context, c *app.RequestContext) {
	var body createPATBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	resp, err := h.client.CreatePersonalAccessToken(ctx, &im.CreatePATReq{
		Name:          body.Name,
		ExpiresInDays: body.ExpiresInDays,
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	response.Success(c, map[string]any{
		"token":      dto.FromPAT(resp.GetToken()),
		"plainToken": resp.GetPlainToken(),
	})
}

func (h *Handler) RevokePersonalAccessToken(ctx context.Context, c *app.RequestContext) {
	if _, err := h.client.RevokePersonalAccessToken(ctx, c.Param("id")); err != nil {
		response.Reply(c, nil, err)
		return
	}
	uid := actorID(c)
	if h.tokenCache != nil {
		h.tokenCache.InvalidateUserPATs(ctx, uid)
	}
	if h.daemonHub != nil {
		h.daemonHub.RevokePATConnections(uid)
	}
	response.Success(c, map[string]any{"ok": true})
}
