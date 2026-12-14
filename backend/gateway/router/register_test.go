package router_test

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	imhandler "chatbot/backend/gateway/handlers/im"
	"chatbot/backend/gateway/router"
	"chatbot/backend/gateway/sse"
	"chatbot/backend/kitex_gen/im"
	"chatbot/backend/kitex_gen/im/imservice"
	"chatbot/backend/pkg/response"
	"chatbot/backend/services/im/dao"
	"chatbot/backend/services/im/logic"
	imsvc "chatbot/backend/services/im/service"
	"github.com/cloudwego/hertz/pkg/app/server"
	"github.com/cloudwego/hertz/pkg/common/ut"
	"github.com/cloudwego/kitex/client/callopt"
)

type localIMClient struct {
	imservice.Client
	srv *imsvc.Handler
}

func (c *localIMClient) RegisterUser(ctx context.Context, req *im.RegisterUserReq, _ ...callopt.Option) (*im.AuthAccount, error) {
	return c.srv.RegisterUser(ctx, req)
}
func (c *localIMClient) AuthenticateUser(ctx context.Context, req *im.AuthenticateUserReq, _ ...callopt.Option) (*im.AuthAccount, error) {
	return c.srv.AuthenticateUser(ctx, req)
}
func (c *localIMClient) GetAuthAccount(ctx context.Context, userID string, _ ...callopt.Option) (*im.AuthAccount, error) {
	return c.srv.GetAuthAccount(ctx, userID)
}
func (c *localIMClient) ChangePassword(ctx context.Context, req *im.ChangePasswordReq, _ ...callopt.Option) (*im.EmptyResp, error) {
	return c.srv.ChangePassword(ctx, req)
}
func (c *localIMClient) CreatePersonalAccessToken(ctx context.Context, req *im.CreatePATReq, _ ...callopt.Option) (*im.CreatePATResp, error) {
	return c.srv.CreatePersonalAccessToken(ctx, req)
}
func (c *localIMClient) ListPersonalAccessTokens(ctx context.Context, _ ...callopt.Option) (*im.ListPATsResp, error) {
	return c.srv.ListPersonalAccessTokens(ctx)
}
func (c *localIMClient) RevokePersonalAccessToken(ctx context.Context, tokenID string, _ ...callopt.Option) (*im.EmptyResp, error) {
	return c.srv.RevokePersonalAccessToken(ctx, tokenID)
}
func (c *localIMClient) ResolvePersonalAccessToken(ctx context.Context, tokenHash string, _ ...callopt.Option) (*im.AuthAccount, error) {
	return c.srv.ResolvePersonalAccessToken(ctx, tokenHash)
}
func (c *localIMClient) ListWorkspaces(ctx context.Context, _ ...callopt.Option) (*im.ListWorkspacesResponse, error) {
	return c.srv.ListWorkspaces(ctx)
}

func TestFallbackResponsesAndCORS(t *testing.T) {
	h := server.New(server.WithHandleMethodNotAllowed(true))
	hub := sse.NewEventHub()
	defer hub.Close()
	handler := imhandler.New(nil, hub, sse.NewAgentResponder(nil, hub), []byte("test-secret"))
	router.Register(h, handler, []byte("test-secret"))

	for _, tc := range []struct {
		name   string
		method string
		path   string
		status int
		reason string
		msg    string
	}{
		{"路由不存在", http.MethodGet, "/not-a-route", http.StatusNotFound, "NOT_FOUND", "路由不存在"},
		{"请求方法不支持", http.MethodPost, "/api/v1/ping", http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "请求方法不支持"},
		{"未认证拒绝访问", http.MethodGet, "/api/v1/groups", http.StatusUnauthorized, "UNAUTHORIZED", "需要有效的 Bearer token"},
		{"SSE未认证拒绝", http.MethodGet, "/api/v1/events/stream", http.StatusUnauthorized, "UNAUTHORIZED", "需要有效的 Bearer token"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := ut.PerformRequest(h.Engine, tc.method, tc.path, nil)
			var body response.Envelope
			if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if w.Code != tc.status || body.Code != int32(tc.status) || body.Reason != tc.reason || body.Msg != tc.msg || body.Data != nil {
				t.Fatalf("路由响应 = %d %s", w.Code, w.Body.String())
			}
		})
	}

	// CORS preflight
	w := ut.PerformRequest(h.Engine, http.MethodOptions, "/api/v1/groups", nil, ut.Header{Key: "Origin", Value: "http://localhost:4200"})
	if w.Code != http.StatusNoContent || w.Header().Get("Access-Control-Allow-Origin") != "http://localhost:4200" {
		t.Fatalf("CORS preflight failed: status=%d allow-origin=%q", w.Code, w.Header().Get("Access-Control-Allow-Origin"))
	}

	// Legacy dev-session route is removed (404)
	wDev := ut.PerformRequest(h.Engine, http.MethodPost, "/api/v1/auth/dev-session", nil)
	if wDev.Code != http.StatusNotFound {
		t.Fatalf("legacy /api/v1/auth/dev-session should return 404, got %d %s", wDev.Code, wDev.Body.String())
	}
	// Legacy fake agent pairing POST routes are removed (405 due to PATCH /api/v1/agents/:id)
	for _, legacyPath := range []string{"/api/v1/agents/pairing-codes", "/api/v1/agents/pair"} {
		wLegacy := ut.PerformRequest(h.Engine, http.MethodPost, legacyPath, nil)
		if wLegacy.Code != http.StatusMethodNotAllowed && wLegacy.Code != http.StatusNotFound {
			t.Fatalf("legacy %s should be removed (404/405), got %d %s", legacyPath, wLegacy.Code, wLegacy.Body.String())
		}
	}
}

func TestAuthCookieJWTAndPATMiddleware(t *testing.T) {
	secret := []byte("router-auth-test-secret")
	h := server.New(server.WithHandleMethodNotAllowed(true))
	hub := sse.NewEventHub()
	defer hub.Close()
	cli := &localIMClient{srv: imsvc.New(logic.New(dao.NewMemoryStore()))}
	handler := imhandler.New(cli, hub, sse.NewAgentResponder(cli, hub), secret)
	router.Register(h, handler, secret)

	type env struct {
		Code   int             `json:"code"`
		Reason string          `json:"reason"`
		Msg    string          `json:"msg"`
		Data   json.RawMessage `json:"data"`
	}
	doJSON := func(method, path, body string, headers ...ut.Header) (*ut.ResponseRecorder, env) {
		var b *ut.Body
		if body != "" {
			b = &ut.Body{Body: bytes.NewBufferString(body), Len: len(body)}
		}
		allHeaders := append([]ut.Header{{Key: "Content-Type", Value: "application/json"}}, headers...)
		w := ut.PerformRequest(h.Engine, method, path, b, allHeaders...)
		var out env
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatalf("%s %s invalid json: %v (%s)", method, path, err, w.Body.String())
		}
		return w, out
	}

	// 1. Login sets HttpOnly SameSite=Lax chatbot_session cookie and returns token + account + workspaces
	w, loginEnv := doJSON(http.MethodPost, "/api/v1/auth/login", `{"identifier":"lin@chatbot.local","password":"password123"}`)
	if w.Code != http.StatusOK || loginEnv.Code != 200 {
		t.Fatalf("login failed: %d %s", w.Code, w.Body.String())
	}
	setCookie := w.Header().Get("Set-Cookie")
	if !strings.Contains(setCookie, "chatbot_session=") || !strings.Contains(strings.ToLower(setCookie), "httponly") || !strings.Contains(strings.ToLower(setCookie), "samesite=lax") {
		t.Fatalf("unexpected Set-Cookie header: %q", setCookie)
	}
	var loginData struct {
		Token   string `json:"token"`
		Account struct {
			UserID   string `json:"userId"`
			Username string `json:"username"`
			Email    string `json:"email"`
		} `json:"account"`
		Workspaces []map[string]any `json:"workspaces"`
	}
	if err := json.Unmarshal(loginEnv.Data, &loginData); err != nil || loginData.Token == "" || loginData.Account.UserID != "user-self" || len(loginData.Workspaces) != 3 {
		t.Fatalf("login payload invalid: %s", loginEnv.Data)
	}

	// 2. Wrong password -> 401
	wBad, badEnv := doJSON(http.MethodPost, "/api/v1/auth/login", `{"identifier":"lin@chatbot.local","password":"wrong"}`)
	if wBad.Code != http.StatusUnauthorized || badEnv.Reason != "UNAUTHORIZED" {
		t.Fatalf("wrong password should be 401, got %d %s", wBad.Code, wBad.Body.String())
	}

	// 3. GET /api/v1/auth/me works with Cookie chatbot_session (without Authorization header)
	wMeCookie, meCookieEnv := doJSON(http.MethodGet, "/api/v1/auth/me", "", ut.Header{Key: "Cookie", Value: "chatbot_session=" + loginData.Token})
	if wMeCookie.Code != http.StatusOK || !strings.Contains(string(meCookieEnv.Data), `"userId":"user-self"`) {
		t.Fatalf("cookie auth on /auth/me failed: %d %s", wMeCookie.Code, wMeCookie.Body.String())
	}

	// 4. Query ?token=<jwt> is REJECTED on normal REST endpoints (SSE only!)
	wQuery, _ := doJSON(http.MethodGet, "/api/v1/auth/me?token="+loginData.Token, "")
	if wQuery.Code != http.StatusUnauthorized {
		t.Fatalf("query token should be rejected on REST endpoint, got %d", wQuery.Code)
	}

	// 5. Register a brand-new user
	wReg, regEnv := doJSON(http.MethodPost, "/api/v1/auth/register", `{"username":"bob.dev","email":"bob@chatbot.local","password":"bobpassword","displayName":"Bob"}`)
	if wReg.Code != http.StatusOK || !strings.Contains(wReg.Header().Get("Set-Cookie"), "chatbot_session=") {
		t.Fatalf("register failed: %d %s", wReg.Code, wReg.Body.String())
	}
	var regData struct {
		Token   string `json:"token"`
		Account struct {
			UserID   string `json:"userId"`
			Username string `json:"username"`
		} `json:"account"`
		Workspaces []map[string]any `json:"workspaces"`
	}
	if err := json.Unmarshal(regEnv.Data, &regData); err != nil || regData.Token == "" || regData.Account.Username != "bob.dev" || len(regData.Workspaces) != 1 {
		t.Fatalf("register payload invalid: %s", regEnv.Data)
	}

	// 6. Create PAT with Bob's Bearer JWT, authenticate with Bearer PAT, list PATs, revoke PAT, confirm 401
	authBob := ut.Header{Key: "Authorization", Value: "Bearer " + regData.Token}
	wPAT, patEnv := doJSON(http.MethodPost, "/api/v1/auth/tokens", `{"name":"MacBook Daemon","expiresInDays":14}`, authBob)
	if wPAT.Code != http.StatusOK {
		t.Fatalf("create PAT failed: %d %s", wPAT.Code, wPAT.Body.String())
	}
	var patData struct {
		Token struct {
			ID          string `json:"id"`
			TokenPrefix string `json:"tokenPrefix"`
		} `json:"token"`
		PlainToken string `json:"plainToken"`
	}
	if err := json.Unmarshal(patEnv.Data, &patData); err != nil || !strings.HasPrefix(patData.PlainToken, "pat_") || patData.Token.ID == "" {
		t.Fatalf("create PAT payload invalid: %s", patEnv.Data)
	}

	wMePAT, mePATEnv := doJSON(http.MethodGet, "/api/v1/auth/me", "", ut.Header{Key: "Authorization", Value: "Bearer " + patData.PlainToken})
	if wMePAT.Code != http.StatusOK || !strings.Contains(string(mePATEnv.Data), `"username":"bob.dev"`) {
		t.Fatalf("PAT auth on /auth/me failed: %d %s", wMePAT.Code, wMePAT.Body.String())
	}

	wListPAT, listPATEnv := doJSON(http.MethodGet, "/api/v1/auth/tokens", "", authBob)
	if wListPAT.Code != http.StatusOK || !strings.Contains(string(listPATEnv.Data), patData.Token.ID) {
		t.Fatalf("list PATs failed: %d %s", wListPAT.Code, wListPAT.Body.String())
	}

	wRevoke, _ := doJSON(http.MethodDelete, "/api/v1/auth/tokens/"+patData.Token.ID, "", authBob)
	if wRevoke.Code != http.StatusOK {
		t.Fatalf("revoke PAT failed: %d %s", wRevoke.Code, wRevoke.Body.String())
	}

	wMeRevoked, _ := doJSON(http.MethodGet, "/api/v1/auth/me", "", ut.Header{Key: "Authorization", Value: "Bearer " + patData.PlainToken})
	if wMeRevoked.Code != http.StatusUnauthorized {
		t.Fatalf("revoked PAT should be rejected with 401, got %d %s", wMeRevoked.Code, wMeRevoked.Body.String())
	}

	// 7. Change password + Logout clears cookie
	wPwd, _ := doJSON(http.MethodPost, "/api/v1/auth/password", `{"oldPassword":"bobpassword","newPassword":"bobnewpassword"}`, authBob)
	if wPwd.Code != http.StatusOK {
		t.Fatalf("change password failed: %d %s", wPwd.Code, wPwd.Body.String())
	}
	wReLogin, _ := doJSON(http.MethodPost, "/api/v1/auth/login", `{"identifier":"bob.dev","password":"bobnewpassword"}`)
	if wReLogin.Code != http.StatusOK {
		t.Fatalf("login with new password failed: %d %s", wReLogin.Code, wReLogin.Body.String())
	}
	wLogout, logoutEnv := doJSON(http.MethodPost, "/api/v1/auth/logout", "")
	if wLogout.Code != http.StatusOK || !strings.Contains(string(logoutEnv.Data), `"ok":true`) {
		t.Fatalf("logout failed: %d %s", wLogout.Code, wLogout.Body.String())
	}
	logoutCookie := wLogout.Header().Get("Set-Cookie")
	if !strings.Contains(logoutCookie, "chatbot_session=;") {
		t.Fatalf("logout should clear chatbot_session cookie, got %q", logoutCookie)
	}
}

func TestSSEStreamInitialPingFrame(t *testing.T) {
	addr, sseHub, _ := startGatewayForDaemonTest(t)

	httpClient := &http.Client{}
	defer httpClient.CloseIdleConnections()

	loginResp, err := httpClient.Post(
		"http://"+addr+"/api/v1/auth/login",
		"application/json",
		strings.NewReader(`{"identifier":"lin@chatbot.local","password":"password123"}`),
	)
	if err != nil {
		t.Fatalf("login request failed: %v", err)
	}
	defer loginResp.Body.Close()
	if loginResp.StatusCode != http.StatusOK {
		t.Fatalf("login status = %d, want 200", loginResp.StatusCode)
	}
	var loginEnv struct {
		Data struct {
			Token string `json:"token"`
		} `json:"data"`
	}
	if err := json.NewDecoder(loginResp.Body).Decode(&loginEnv); err != nil || loginEnv.Data.Token == "" {
		t.Fatalf("decode login token failed: %v", err)
	}

	reqCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, "http://"+addr+"/api/v1/events/stream?workspaceId=ws-default", nil)
	if err != nil {
		t.Fatalf("new SSE request failed: %v", err)
	}
	req.Header.Set("Authorization", "Bearer "+loginEnv.Data.Token)

	resp, err := httpClient.Do(req)
	if err != nil {
		t.Fatalf("SSE stream request failed: %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("SSE status = %d, want 200", resp.StatusCode)
	}
	if ct := resp.Header.Get("Content-Type"); !strings.Contains(ct, "text/event-stream") {
		t.Fatalf("SSE Content-Type = %q, want text/event-stream", ct)
	}

	dataLines := make(chan string, 8)
	scanErr := make(chan error, 1)
	go func() {
		scanner := bufio.NewScanner(resp.Body)
		for scanner.Scan() {
			line := scanner.Text()
			if strings.HasPrefix(line, "data: ") {
				select {
				case dataLines <- line:
				case <-reqCtx.Done():
					return
				}
			}
		}
		scanErr <- scanner.Err()
	}()

	select {
	case first := <-dataLines:
		if first != `data: {"type":"ping"}` {
			t.Fatalf("initial SSE data frame = %q, want %q", first, `data: {"type":"ping"}`)
		}
	case err := <-scanErr:
		t.Fatalf("SSE stream closed before initial ping frame: %v", err)
	case <-time.After(2 * time.Second):
		t.Fatalf("timed out waiting for initial SSE ping frame")
	}

	sseHub.Publish("ws-default", "heartbeat.check", map[string]string{"type": "heartbeat.check", "status": "ok"})
	select {
	case next := <-dataLines:
		var ev struct {
			Type string `json:"type"`
		}
		if err := json.Unmarshal([]byte(strings.TrimPrefix(next, "data: ")), &ev); err != nil {
			t.Fatalf("unmarshal subsequent SSE event %q: %v", next, err)
		}
		if ev.Type != "heartbeat.check" {
			t.Fatalf("subsequent SSE event type = %q, want %q (raw=%q)", ev.Type, "heartbeat.check", next)
		}
	case err := <-scanErr:
		t.Fatalf("SSE stream closed before subsequent event: %v", err)
	case <-time.After(2 * time.Second):
		t.Fatalf("timed out waiting for subsequent SSE event after initial ping")
	}
}
