package router_test

import (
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
	"chatbot/backend/services/im/dao"
	"chatbot/backend/services/im/logic"
	imsvc "chatbot/backend/services/im/service"
	"github.com/cloudwego/hertz/pkg/app/server"
	"github.com/cloudwego/hertz/pkg/common/ut"
	"github.com/cloudwego/kitex/client/callopt"
)

func (c *localIMClient) JoinWorkspace(ctx context.Context, req *im.JoinWorkspaceRequest, _ ...callopt.Option) (*im.JoinWorkspaceResponse, error) {
	return c.srv.JoinWorkspace(ctx, req)
}

func (c *localIMClient) DissolveGroup(ctx context.Context, req *im.DissolveGroupRequest, _ ...callopt.Option) error {
	return c.srv.DissolveGroup(ctx, req)
}

func TestInvitesCardsAndCORSHTTPRouter(t *testing.T) {
	type apiEnv struct {
		Code   int             `json:"code"`
		Reason string          `json:"reason"`
		Msg    string          `json:"msg"`
		Data   json.RawMessage `json:"data"`
	}

	secret := []byte("invites-router-test-secret")
	t.Setenv("CORS_ALLOWED_ORIGINS", "https://app.example.com, https://invite.example.com , *, null, https://trailing.example.com/, https://path.example.com/foo, https://query.example.com?a=1, https://frag.example.com#x, javascript:alert(1)")

	h := server.New(server.WithHandleMethodNotAllowed(true))
	hub := sse.NewEventHub()
	defer hub.Close()

	store := dao.NewMemoryStore()
	now := time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)
	store.SetClock(func() time.Time { return now })

	cli := &localIMClient{srv: imsvc.New(logic.New(store))}
	handler := imhandler.New(cli, hub, sse.NewAgentResponder(cli, hub), secret)
	handler.SetInviteStore(store)
	handler.SetWorkspaceMemberRemover(store)
	router.Register(h, handler, secret)

	doJSON := func(method, path, body string, headers ...ut.Header) (*ut.ResponseRecorder, apiEnv) {
		t.Helper()
		var b *ut.Body
		if body != "" {
			b = &ut.Body{Body: bytes.NewBufferString(body), Len: len(body)}
		}
		allHeaders := append([]ut.Header{{Key: "Content-Type", Value: "application/json"}}, headers...)
		w := ut.PerformRequest(h.Engine, method, path, b, allHeaders...)
		var out apiEnv
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatalf("%s %s invalid json (%d): %v (%s)", method, path, w.Code, err, w.Body.String())
		}
		return w, out
	}

	login := func(identifier string) ut.Header {
		t.Helper()
		w, env := doJSON(http.MethodPost, "/api/v1/auth/login", `{"identifier":"`+identifier+`","password":"password123"}`)
		if w.Code != http.StatusOK {
			t.Fatalf("login(%s) failed: %d %s", identifier, w.Code, w.Body.String())
		}
		var data struct {
			Token string `json:"token"`
		}
		if err := json.Unmarshal(env.Data, &data); err != nil || data.Token == "" {
			t.Fatalf("login(%s) invalid token: %s", identifier, env.Data)
		}
		return ut.Header{Key: "Authorization", Value: "Bearer " + data.Token}
	}

	register := func(username, email, displayName string) (ut.Header, string) {
		t.Helper()
		w, env := doJSON(http.MethodPost, "/api/v1/auth/register",
			`{"username":"`+username+`","email":"`+email+`","password":"password123","displayName":"`+displayName+`"}`)
		if w.Code != http.StatusOK {
			t.Fatalf("register(%s) failed: %d %s", username, w.Code, w.Body.String())
		}
		var data struct {
			Token   string `json:"token"`
			Account struct {
				UserID string `json:"userId"`
			} `json:"account"`
		}
		if err := json.Unmarshal(env.Data, &data); err != nil || data.Token == "" || data.Account.UserID == "" {
			t.Fatalf("register(%s) invalid response: %s", username, env.Data)
		}
		return ut.Header{Key: "Authorization", Value: "Bearer " + data.Token}, data.Account.UserID
	}

	selfAuth := login("lin@chatbot.local")
	aliceAuth, aliceID := register("alice.invite", "alice.invite@chatbot.local", "Alice")
	bobAuth, _ := register("bob.invite", "bob.invite@chatbot.local", "Bob")

	t.Run("CORS allows valid origins and hardens disallowed/malformed origins", func(t *testing.T) {
		for _, origin := range []string{
			"http://localhost:3000",
			"http://127.0.0.1:3000",
			"http://localhost:4200",
			"http://127.0.0.1:4200",
			"https://app.example.com",
			"https://invite.example.com",
		} {
			w := ut.PerformRequest(h.Engine, http.MethodOptions, "/api/v1/invites/INV-000000", nil, ut.Header{Key: "Origin", Value: origin})
			if w.Code != http.StatusNoContent ||
				w.Header().Get("Vary") != "Origin" ||
				w.Header().Get("Access-Control-Allow-Origin") != origin ||
				w.Header().Get("Access-Control-Allow-Credentials") != "true" ||
				w.Header().Get("Access-Control-Allow-Methods") == "" ||
				w.Header().Get("Access-Control-Allow-Headers") == "" ||
				w.Header().Get("Access-Control-Expose-Headers") == "" {
				t.Fatalf("CORS for allowed %q failed: status=%d headers=%v", origin, w.Code, w.Header())
			}
		}

		for _, deniedOrigin := range []string{
			"https://evil.example.com",
			"*",
			"null",
			"https://trailing.example.com/",
			"https://path.example.com/foo",
			"https://query.example.com?a=1",
			"https://frag.example.com#x",
			"javascript:alert(1)",
		} {
			wDenied := ut.PerformRequest(h.Engine, http.MethodOptions, "/api/v1/invites/INV-000000", nil, ut.Header{Key: "Origin", Value: deniedOrigin})
			if wDenied.Header().Get("Vary") != "Origin" {
				t.Fatalf("CORS denied %q missing Vary: Origin (got %q)", deniedOrigin, wDenied.Header().Get("Vary"))
			}
			for _, forbiddenHdr := range []string{
				"Access-Control-Allow-Origin",
				"Access-Control-Allow-Credentials",
				"Access-Control-Allow-Methods",
				"Access-Control-Allow-Headers",
				"Access-Control-Expose-Headers",
			} {
				if v := wDenied.Header().Get(forbiddenHdr); v != "" {
					t.Fatalf("CORS denied %q leaked header %s=%q", deniedOrigin, forbiddenHdr, v)
				}
			}
		}

		// Non-OPTIONS request with disallowed origin also emits Vary: Origin and no ACAO/ACAC.
		wGetDenied := ut.PerformRequest(h.Engine, http.MethodGet, "/api/v1/app/version", nil, ut.Header{Key: "Origin", Value: "https://evil.example.com"})
		if wGetDenied.Header().Get("Vary") != "Origin" ||
			wGetDenied.Header().Get("Access-Control-Allow-Origin") != "" ||
			wGetDenied.Header().Get("Access-Control-Allow-Credentials") != "" {
			t.Fatalf("GET with disallowed origin leaked CORS headers: %v", wGetDenied.Header())
		}
	})

	t.Run("workspace invite preview (public), personal rejection, case-insensitive join, and expiry", func(t *testing.T) {
		// Personal workspace rejects CreateWorkspaceInvite with 400.
		wPers, persEnv := doJSON(http.MethodPost, "/api/v1/workspaces/ws-personal/invites", "", selfAuth)
		if wPers.Code != http.StatusBadRequest || persEnv.Reason != "INVALID_ARGUMENT" {
			t.Fatalf("personal CreateWorkspaceInvite = %d %s, want 400 INVALID_ARGUMENT", wPers.Code, wPers.Body.String())
		}

		wInv, invEnv := doJSON(http.MethodPost, "/api/v1/workspaces/ws-default/invites", "", selfAuth)
		if wInv.Code != http.StatusOK {
			t.Fatalf("CreateWorkspaceInvite failed: %d %s", wInv.Code, wInv.Body.String())
		}
		var inv struct {
			Code        string `json:"code"`
			WorkspaceID string `json:"workspaceId"`
			ExpiresAt   string `json:"expiresAt"`
		}
		if err := json.Unmarshal(invEnv.Data, &inv); err != nil || !strings.HasPrefix(inv.Code, "INV-") || len(inv.Code) != len("INV-")+16 {
			t.Fatalf("invalid workspace invite response: %s", invEnv.Data)
		}

		// Public preview without Authorization header works (lowercase code).
		wPrev, prevEnv := doJSON(http.MethodGet, "/api/v1/invites/"+strings.ToLower(inv.Code), "")
		if wPrev.Code != http.StatusOK {
			t.Fatalf("public PreviewInvite(INV) failed: %d %s", wPrev.Code, wPrev.Body.String())
		}
		var rawMap map[string]any
		if err := json.Unmarshal(prevEnv.Data, &rawMap); err != nil {
			t.Fatalf("unmarshal preview map failed: %v", err)
		}
		allowedKeys := map[string]bool{
			"kind": true, "code": true, "valid": true, "expired": true, "expiresAt": true,
			"workspaceId": true, "groupId": true, "name": true, "description": true, "avatar": true, "memberCount": true,
		}
		for k := range rawMap {
			if !allowedKeys[k] {
				t.Fatalf("PreviewInvite leaked unexpected field %q in %v", k, rawMap)
			}
		}
		if rawMap["kind"] != "workspace" || rawMap["valid"] != true || rawMap["expired"] != false || rawMap["workspaceId"] != "ws-default" {
			t.Fatalf("unexpected workspace invite preview: %v", rawMap)
		}

		// Case-insensitive JoinWorkspace via HTTP handler.
		wJoin, joinEnv := doJSON(http.MethodPost, "/api/v1/workspaces/join", `{"code":"  `+strings.ToLower(inv.Code)+`  "}`, aliceAuth)
		if wJoin.Code != http.StatusOK {
			t.Fatalf("JoinWorkspace lowercase failed: %d %s", wJoin.Code, wJoin.Body.String())
		}
		var joined struct {
			Workspace struct {
				ID string `json:"id"`
			} `json:"workspace"`
			Member struct {
				UserID string `json:"userId"`
			} `json:"member"`
		}
		if err := json.Unmarshal(joinEnv.Data, &joined); err != nil || joined.Workspace.ID != "ws-default" || joined.Member.UserID != aliceID {
			t.Fatalf("unexpected JoinWorkspace payload: %s", joinEnv.Data)
		}

		// Expired workspace invite returns 200 with valid=false, expired=true.
		now = now.Add(25 * time.Hour)
		wExp, expEnv := doJSON(http.MethodGet, "/api/v1/invites/"+inv.Code, "")
		if wExp.Code != http.StatusOK {
			t.Fatalf("expired workspace PreviewInvite status=%d body=%s", wExp.Code, wExp.Body.String())
		}
		var expData struct {
			Valid   bool   `json:"valid"`
			Expired bool   `json:"expired"`
			Name    string `json:"name"`
		}
		if err := json.Unmarshal(expEnv.Data, &expData); err != nil || expData.Valid || !expData.Expired || expData.Name == "" {
			t.Fatalf("expected expired preview with workspace name, got %s", expEnv.Data)
		}
	})

	t.Run("group invite create, idempotent, reset, guards, public preview, join + SSE, dissolve, removal revocation, and expiry", func(t *testing.T) {
		now = time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC)

		// Non-member receives 403 for both reset=false and reset=true.
		wForbidden, fEnv := doJSON(http.MethodPost, "/api/v1/groups/grp-arch/invites", "", aliceAuth)
		if wForbidden.Code != http.StatusForbidden || fEnv.Reason != "FORBIDDEN" {
			t.Fatalf("non-member CreateGroupInvite(reset=false) = %d %s, want 403", wForbidden.Code, wForbidden.Body.String())
		}
		wForbiddenReset, fResetEnv := doJSON(http.MethodPost, "/api/v1/groups/grp-arch/invites", `{"reset":true}`, aliceAuth)
		if wForbiddenReset.Code != http.StatusForbidden || fResetEnv.Reason != "FORBIDDEN" {
			t.Fatalf("non-member CreateGroupInvite(reset=true) = %d %s, want 403", wForbiddenReset.Code, wForbiddenReset.Body.String())
		}

		// Personal workspace group rejects CreateGroupInvite with 400.
		wPersGrp, persGrpEnv := doJSON(http.MethodPost, "/api/v1/groups", `{"name":"个人群邀请拒绝测试"}`, selfAuth, ut.Header{Key: "X-Workspace-ID", Value: "ws-personal"})
		if wPersGrp.Code != http.StatusOK {
			t.Fatalf("CreateGroup(ws-personal) failed: %d %s", wPersGrp.Code, wPersGrp.Body.String())
		}
		var persGrp struct {
			ID string `json:"id"`
		}
		if err := json.Unmarshal(persGrpEnv.Data, &persGrp); err != nil || persGrp.ID == "" {
			t.Fatalf("invalid personal group payload: %s", persGrpEnv.Data)
		}
		wPersGrpInv, persGrpInvEnv := doJSON(http.MethodPost, "/api/v1/groups/"+persGrp.ID+"/invites", "", selfAuth)
		if wPersGrpInv.Code != http.StatusBadRequest || persGrpInvEnv.Reason != "INVALID_ARGUMENT" {
			t.Fatalf("personal group CreateGroupInvite = %d %s, want 400 INVALID_ARGUMENT", wPersGrpInv.Code, wPersGrpInv.Body.String())
		}

		// Member creates invite with empty body.
		wCreate1, env1 := doJSON(http.MethodPost, "/api/v1/groups/grp-arch/invites", "", selfAuth)
		if wCreate1.Code != http.StatusOK {
			t.Fatalf("CreateGroupInvite failed: %d %s", wCreate1.Code, wCreate1.Body.String())
		}
		var inv1 dao.GroupInvite
		if err := json.Unmarshal(env1.Data, &inv1); err != nil || !strings.HasPrefix(inv1.Code, "GRP-") || len(inv1.Code) != len("GRP-")+16 || inv1.GroupID != "grp-arch" {
			t.Fatalf("invalid CreateGroupInvite payload: %s", env1.Data)
		}

		// Repeat without reset returns same code.
		wCreate2, env2 := doJSON(http.MethodPost, "/api/v1/groups/grp-arch/invites", `{"reset":false}`, selfAuth)
		if wCreate2.Code != http.StatusOK {
			t.Fatalf("idempotent CreateGroupInvite failed: %d %s", wCreate2.Code, wCreate2.Body.String())
		}
		var inv2 dao.GroupInvite
		if err := json.Unmarshal(env2.Data, &inv2); err != nil || inv2.Code != inv1.Code {
			t.Fatalf("expected identical code %q, got %s", inv1.Code, env2.Data)
		}

		// Reset rotates and revokes old code.
		now = now.Add(time.Minute)
		wReset, resetEnv := doJSON(http.MethodPost, "/api/v1/groups/grp-arch/invites", `{"reset":true}`, selfAuth)
		if wReset.Code != http.StatusOK {
			t.Fatalf("reset CreateGroupInvite failed: %d %s", wReset.Code, wReset.Body.String())
		}
		var invRotated dao.GroupInvite
		if err := json.Unmarshal(resetEnv.Data, &invRotated); err != nil || invRotated.Code == inv1.Code {
			t.Fatalf("expected rotated code != %q, got %s", inv1.Code, resetEnv.Data)
		}

		// Revoked code returns 404 on public preview and join.
		wRevPrev, _ := doJSON(http.MethodGet, "/api/v1/invites/"+inv1.Code, "")
		if wRevPrev.Code != http.StatusNotFound {
			t.Fatalf("revoked preview status=%d, want 404", wRevPrev.Code)
		}
		wRevJoin, _ := doJSON(http.MethodPost, "/api/v1/groups/join", `{"code":"`+inv1.Code+`"}`, aliceAuth)
		if wRevJoin.Code != http.StatusNotFound {
			t.Fatalf("revoked join status=%d, want 404", wRevJoin.Code)
		}

		// Non-workspace member (Bob) cannot redeem active GRP-* code -> 403 FORBIDDEN.
		wCrossWS, crossWSEnv := doJSON(http.MethodPost, "/api/v1/groups/join", `{"code":"`+invRotated.Code+`"}`, bobAuth)
		if wCrossWS.Code != http.StatusForbidden || crossWSEnv.Reason != "FORBIDDEN" {
			t.Fatalf("non-workspace-member JoinGroupByInvite = %d %s, want 403 FORBIDDEN", wCrossWS.Code, wCrossWS.Body.String())
		}

		// Public preview for active GRP code (lowercase) returns only safe fields.
		wGrpPrev, grpPrevEnv := doJSON(http.MethodGet, "/api/v1/invites/"+strings.ToLower(invRotated.Code), "")
		if wGrpPrev.Code != http.StatusOK {
			t.Fatalf("public PreviewInvite(GRP) failed: %d %s", wGrpPrev.Code, wGrpPrev.Body.String())
		}
		var grpRaw map[string]any
		if err := json.Unmarshal(grpPrevEnv.Data, &grpRaw); err != nil {
			t.Fatalf("unmarshal group preview failed: %v", err)
		}
		allowedKeys := map[string]bool{
			"kind": true, "code": true, "valid": true, "expired": true, "expiresAt": true,
			"groupId": true, "name": true, "description": true, "memberCount": true,
		}
		for k := range grpRaw {
			if !allowedKeys[k] {
				t.Fatalf("group PreviewInvite leaked unexpected field %q in %v", k, grpRaw)
			}
		}
		if grpRaw["kind"] != "group" || grpRaw["valid"] != true || grpRaw["expired"] != false || grpRaw["groupId"] != "grp-arch" {
			t.Fatalf("unexpected group preview: %v", grpRaw)
		}

		// Join group via lowercase code: succeeds, returns {group, alreadyMember: false}, emits SSE group.updated.
		ch, unsub := hub.Subscribe("user:user-self")
		defer unsub()

		wJoin, joinEnv := doJSON(http.MethodPost, "/api/v1/groups/join", `{"code":"`+strings.ToLower(invRotated.Code)+`"}`, aliceAuth)
		if wJoin.Code != http.StatusOK {
			t.Fatalf("JoinGroupByInvite failed: %d %s", wJoin.Code, wJoin.Body.String())
		}
		var joinRes struct {
			Group struct {
				ID      string `json:"id"`
				Members []struct {
					ID string `json:"id"`
				} `json:"members"`
			} `json:"group"`
			AlreadyMember bool `json:"alreadyMember"`
		}
		if err := json.Unmarshal(joinEnv.Data, &joinRes); err != nil || joinRes.Group.ID != "grp-arch" || joinRes.AlreadyMember {
			t.Fatalf("unexpected JoinGroupByInvite response: %s", joinEnv.Data)
		}
		foundAlice := false
		for _, m := range joinRes.Group.Members {
			if m.ID == aliceID {
				foundAlice = true
			}
		}
		if !foundAlice {
			t.Fatalf("joined member missing from returned group: %+v", joinRes.Group.Members)
		}

		select {
		case ev := <-ch:
			if ev.Type != "group.updated" {
				t.Fatalf("expected group.updated SSE event, got %q", ev.Type)
			}
		case <-time.After(time.Second):
			t.Fatal("timed out waiting for group.updated SSE event after JoinGroupByInvite")
		}

		// Repeat join is idempotent: alreadyMember=true and MUST NOT broadcast an extra SSE event.
		wJoinAgain, joinAgainEnv := doJSON(http.MethodPost, "/api/v1/groups/join", `{"code":"`+invRotated.Code+`"}`, aliceAuth)
		if wJoinAgain.Code != http.StatusOK {
			t.Fatalf("repeat JoinGroupByInvite failed: %d %s", wJoinAgain.Code, wJoinAgain.Body.String())
		}
		var joinAgainRes struct {
			Group struct {
				ID string `json:"id"`
			} `json:"group"`
			AlreadyMember bool `json:"alreadyMember"`
		}
		if err := json.Unmarshal(joinAgainEnv.Data, &joinAgainRes); err != nil || joinAgainRes.Group.ID != "grp-arch" || !joinAgainRes.AlreadyMember {
			t.Fatalf("expected alreadyMember=true on repeat join, got %s", joinAgainEnv.Data)
		}
		select {
		case ev := <-ch:
			t.Fatalf("expected no extra SSE event on alreadyMember=true join, got %+v", ev)
		case <-time.After(80 * time.Millisecond):
		}

		// Alice creates a fresh invite on grp-arch, then is removed from ws-default -> her invite is revoked (404).
		wAliceInv, aliceInvEnv := doJSON(http.MethodPost, "/api/v1/groups/grp-arch/invites", `{"reset":true}`, aliceAuth)
		if wAliceInv.Code != http.StatusOK {
			t.Fatalf("alice reset CreateGroupInvite failed: %d %s", wAliceInv.Code, wAliceInv.Body.String())
		}
		var aliceInv dao.GroupInvite
		if err := json.Unmarshal(aliceInvEnv.Data, &aliceInv); err != nil || aliceInv.Code == "" {
			t.Fatalf("invalid alice group invite: %s", aliceInvEnv.Data)
		}
		wKick, _ := doJSON(http.MethodDelete, "/api/v1/workspaces/ws-default/members/"+aliceID, "", selfAuth)
		if wKick.Code != http.StatusOK {
			t.Fatalf("RemoveWorkspaceMember(alice) failed: %d %s", wKick.Code, wKick.Body.String())
		}
		wKickedPrev, _ := doJSON(http.MethodGet, "/api/v1/invites/"+aliceInv.Code, "")
		if wKickedPrev.Code != http.StatusNotFound {
			t.Fatalf("kicked creator's invite preview status=%d, want 404", wKickedPrev.Code)
		}

		// Dissolve group removes its active invites (preview & join -> 404 with unified message).
		wTmpGrp, tmpGrpEnv := doJSON(http.MethodPost, "/api/v1/groups", `{"name":"即将解散HTTP群"}`, selfAuth, ut.Header{Key: "X-Workspace-ID", Value: "ws-default"})
		if wTmpGrp.Code != http.StatusOK {
			t.Fatalf("CreateGroup(ws-default) failed: %d %s", wTmpGrp.Code, wTmpGrp.Body.String())
		}
		var tmpGrp struct {
			ID string `json:"id"`
		}
		if err := json.Unmarshal(tmpGrpEnv.Data, &tmpGrp); err != nil || tmpGrp.ID == "" {
			t.Fatalf("invalid tmp group payload: %s", tmpGrpEnv.Data)
		}
		wTmpInv, tmpInvEnv := doJSON(http.MethodPost, "/api/v1/groups/"+tmpGrp.ID+"/invites", "", selfAuth)
		if wTmpInv.Code != http.StatusOK {
			t.Fatalf("CreateGroupInvite(tmpGrp) failed: %d %s", wTmpInv.Code, wTmpInv.Body.String())
		}
		var tmpInv dao.GroupInvite
		if err := json.Unmarshal(tmpInvEnv.Data, &tmpInv); err != nil || tmpInv.Code == "" {
			t.Fatalf("invalid tmp group invite: %s", tmpInvEnv.Data)
		}
		wDissolve, _ := doJSON(http.MethodDelete, "/api/v1/groups/"+tmpGrp.ID, "", selfAuth, ut.Header{Key: "X-Workspace-ID", Value: "ws-default"})
		if wDissolve.Code != http.StatusOK {
			t.Fatalf("DissolveGroup failed: %d %s", wDissolve.Code, wDissolve.Body.String())
		}
		wDisPrev, disPrevEnv := doJSON(http.MethodGet, "/api/v1/invites/"+tmpInv.Code, "")
		if wDisPrev.Code != http.StatusNotFound || disPrevEnv.Msg != "邀请链接无效或已重置" {
			t.Fatalf("dissolved preview = %d %s, want 404 邀请链接无效或已重置", wDisPrev.Code, wDisPrev.Body.String())
		}
		wDisJoin, disJoinEnv := doJSON(http.MethodPost, "/api/v1/groups/join", `{"code":"`+tmpInv.Code+`"}`, selfAuth)
		if wDisJoin.Code != http.StatusNotFound || disJoinEnv.Msg != "邀请链接无效或已重置" {
			t.Fatalf("dissolved join = %d %s, want 404 邀请链接无效或已重置", wDisJoin.Code, wDisJoin.Body.String())
		}

		// Oversized codes (>64 runes) return 400 on preview, card, and join endpoints.
		longCode := "GRP-" + strings.Repeat("A", 65)
		if w, env := doJSON(http.MethodGet, "/api/v1/invites/"+longCode, ""); w.Code != http.StatusBadRequest || env.Reason != "INVALID_ARGUMENT" {
			t.Fatalf("oversized PreviewInvite = %d %s, want 400", w.Code, w.Body.String())
		}
		if w, env := doJSON(http.MethodGet, "/api/v1/cards/"+strings.Repeat("x", 65), ""); w.Code != http.StatusBadRequest || env.Reason != "INVALID_ARGUMENT" {
			t.Fatalf("oversized PreviewCard = %d %s, want 400", w.Code, w.Body.String())
		}
		if w, env := doJSON(http.MethodPost, "/api/v1/groups/join", `{"code":"`+longCode+`"}`, selfAuth); w.Code != http.StatusBadRequest || env.Reason != "INVALID_ARGUMENT" {
			t.Fatalf("oversized JoinGroupByInvite = %d %s, want 400", w.Code, w.Body.String())
		}
		if w, env := doJSON(http.MethodPost, "/api/v1/workspaces/join", `{"code":"`+longCode+`"}`, selfAuth); w.Code != http.StatusBadRequest || env.Reason != "INVALID_ARGUMENT" {
			t.Fatalf("oversized JoinWorkspace = %d %s, want 400", w.Code, w.Body.String())
		}

		// Re-issue invite on grp-arch and verify expiry (> 7 days).
		wFresh, freshEnv := doJSON(http.MethodPost, "/api/v1/groups/grp-arch/invites", `{"reset":true}`, selfAuth)
		if wFresh.Code != http.StatusOK {
			t.Fatalf("fresh CreateGroupInvite failed: %d %s", wFresh.Code, wFresh.Body.String())
		}
		var invFresh dao.GroupInvite
		if err := json.Unmarshal(freshEnv.Data, &invFresh); err != nil {
			t.Fatalf("unmarshal fresh invite failed: %v", err)
		}
		now = now.Add(8 * 24 * time.Hour)
		wExpPrev, expPrevEnv := doJSON(http.MethodGet, "/api/v1/invites/"+invFresh.Code, "")
		if wExpPrev.Code != http.StatusOK {
			t.Fatalf("expired group preview status=%d body=%s", wExpPrev.Code, wExpPrev.Body.String())
		}
		var expPrev struct {
			Valid   bool `json:"valid"`
			Expired bool `json:"expired"`
		}
		if err := json.Unmarshal(expPrevEnv.Data, &expPrev); err != nil || expPrev.Valid || !expPrev.Expired {
			t.Fatalf("expected valid=false, expired=true, got %s", expPrevEnv.Data)
		}
		wExpJoin, _ := doJSON(http.MethodPost, "/api/v1/groups/join", `{"code":"`+invFresh.Code+`"}`, bobAuth)
		if wExpJoin.Code != http.StatusBadRequest {
			t.Fatalf("expired group join status=%d, want 400", wExpJoin.Code)
		}
	})

	t.Run("public PreviewCard for human and agent (case-insensitive) and 404 for unknown", func(t *testing.T) {
		allowedCardKeys := map[string]bool{
			"cardCode": true, "valid": true, "kind": true, "name": true,
			"avatar": true, "badge": true, "platform": true,
		}

		wHuman, hEnv := doJSON(http.MethodGet, "/api/v1/cards/LS8X2K", "")
		if wHuman.Code != http.StatusOK {
			t.Fatalf("PreviewCard human failed: %d %s", wHuman.Code, wHuman.Body.String())
		}
		var hMap map[string]any
		if err := json.Unmarshal(hEnv.Data, &hMap); err != nil {
			t.Fatalf("unmarshal human card failed: %v", err)
		}
		for k := range hMap {
			if !allowedCardKeys[k] {
				t.Fatalf("PreviewCard human leaked unexpected field %q: %v", k, hMap)
			}
		}
		if hMap["valid"] != true || hMap["kind"] != "human" || hMap["cardCode"] != "ls8x2k" || hMap["name"] != "林深" {
			t.Fatalf("unexpected human card payload: %v", hMap)
		}

		wAgent, aEnv := doJSON(http.MethodGet, "/api/v1/cards/AG-CL9X", "")
		if wAgent.Code != http.StatusOK {
			t.Fatalf("PreviewCard agent failed: %d %s", wAgent.Code, wAgent.Body.String())
		}
		var aMap map[string]any
		if err := json.Unmarshal(aEnv.Data, &aMap); err != nil {
			t.Fatalf("unmarshal agent card failed: %v", err)
		}
		for k := range aMap {
			if !allowedCardKeys[k] {
				t.Fatalf("PreviewCard agent leaked unexpected field %q: %v", k, aMap)
			}
		}
		if aMap["valid"] != true || aMap["kind"] != "agent" || aMap["cardCode"] != "ag-cl9x" || aMap["platform"] != "claude" {
			t.Fatalf("unexpected agent card payload: %v", aMap)
		}

		wUnknown, _ := doJSON(http.MethodGet, "/api/v1/cards/nonexistent-card-code", "")
		if wUnknown.Code != http.StatusNotFound {
			t.Fatalf("PreviewCard unknown status=%d, want 404", wUnknown.Code)
		}
	})

	t.Run("lazy default MemoryInviteStore works without explicit SetInviteStore", func(t *testing.T) {
		hDefault := server.New(server.WithHandleMethodNotAllowed(true))
		hubDefault := sse.NewEventHub()
		defer hubDefault.Close()
		defaultHandler := imhandler.New(nil, hubDefault, sse.NewAgentResponder(nil, hubDefault), secret)
		router.Register(hDefault, defaultHandler, secret)

		w := ut.PerformRequest(hDefault.Engine, http.MethodGet, "/api/v1/cards/ls8x2k", nil)
		if w.Code != http.StatusOK {
			t.Fatalf("lazy default PreviewCard failed: %d %s", w.Code, w.Body.String())
		}
	})

	t.Run("per-IP rate limiter returns 429 TOO_MANY_REQUESTS after burst exhausted", func(t *testing.T) {
		t.Setenv("INVITE_RATE_LIMIT_PER_MIN", "3")

		hLimited := server.New(server.WithHandleMethodNotAllowed(true))
		hubLimited := sse.NewEventHub()
		defer hubLimited.Close()
		stLimited := dao.NewMemoryStore()
		cliLimited := &localIMClient{srv: imsvc.New(logic.New(stLimited))}
		handlerLimited := imhandler.New(cliLimited, hubLimited, sse.NewAgentResponder(cliLimited, hubLimited), secret)
		handlerLimited.SetInviteStore(stLimited)
		router.Register(hLimited, handlerLimited, secret)

		// Obtain auth token for testing authenticated join endpoints under the same IP bucket.
		wLogin := ut.PerformRequest(
			hLimited.Engine,
			http.MethodPost,
			"/api/v1/auth/login",
			&ut.Body{Body: bytes.NewBufferString(`{"identifier":"lin@chatbot.local","password":"password123"}`), Len: len(`{"identifier":"lin@chatbot.local","password":"password123"}`)},
			ut.Header{Key: "Content-Type", Value: "application/json"},
		)
		if wLogin.Code != http.StatusOK {
			t.Fatalf("login failed: %d %s", wLogin.Code, wLogin.Body.String())
		}
		var loginResp struct {
			Data struct {
				Token string `json:"token"`
			} `json:"data"`
		}
		if err := json.Unmarshal(wLogin.Body.Bytes(), &loginResp); err != nil || loginResp.Data.Token == "" {
			t.Fatalf("invalid login response: %s", wLogin.Body.String())
		}
		authHdr := ut.Header{Key: "Authorization", Value: "Bearer " + loginResp.Data.Token}

		// Consume the 3-request burst across the rate-limited endpoints.
		for i, req := range []struct {
			method string
			path   string
			body   string
			auth   bool
		}{
			{http.MethodGet, "/api/v1/cards/ls8x2k", "", false},
			{http.MethodGet, "/api/v1/invites/INV-UNKNOWN00000000", "", false},
			{http.MethodPost, "/api/v1/groups/join", `{"code":"GRP-UNKNOWN00000000"}`, true},
		} {
			var b *ut.Body
			if req.body != "" {
				b = &ut.Body{Body: bytes.NewBufferString(req.body), Len: len(req.body)}
			}
			hdrs := []ut.Header{{Key: "Content-Type", Value: "application/json"}}
			if req.auth {
				hdrs = append(hdrs, authHdr)
			}
			w := ut.PerformRequest(hLimited.Engine, req.method, req.path, b, hdrs...)
			if w.Code == http.StatusTooManyRequests {
				t.Fatalf("request %d (%s %s) unexpectedly rate-limited early", i+1, req.method, req.path)
			}
		}

		// Subsequent requests to all 4 rate-limited endpoints must be rejected with 429 TOO_MANY_REQUESTS.
		for _, req := range []struct {
			method string
			path   string
			body   string
			auth   bool
		}{
			{http.MethodGet, "/api/v1/invites/INV-UNKNOWN00000000", "", false},
			{http.MethodGet, "/api/v1/cards/ls8x2k", "", false},
			{http.MethodPost, "/api/v1/groups/join", `{"code":"GRP-UNKNOWN00000000"}`, true},
			{http.MethodPost, "/api/v1/workspaces/join", `{"code":"INV-UNKNOWN00000000"}`, true},
		} {
			var b *ut.Body
			if req.body != "" {
				b = &ut.Body{Body: bytes.NewBufferString(req.body), Len: len(req.body)}
			}
			hdrs := []ut.Header{{Key: "Content-Type", Value: "application/json"}}
			if req.auth {
				hdrs = append(hdrs, authHdr)
			}
			w := ut.PerformRequest(hLimited.Engine, req.method, req.path, b, hdrs...)
			var env apiEnv
			if err := json.Unmarshal(w.Body.Bytes(), &env); err != nil {
				t.Fatalf("rate-limited %s %s invalid json: %v (%s)", req.method, req.path, err, w.Body.String())
			}
			if w.Code != http.StatusTooManyRequests || env.Reason != "TOO_MANY_REQUESTS" {
				t.Fatalf("expected 429 TOO_MANY_REQUESTS for %s %s, got %d %s", req.method, req.path, w.Code, w.Body.String())
			}
		}

		// Unrelated endpoint (/api/v1/app/version) is NOT blocked by invite rate limiter.
		wVersion := ut.PerformRequest(hLimited.Engine, http.MethodGet, "/api/v1/app/version", nil)
		if wVersion.Code != http.StatusOK {
			t.Fatalf("/api/v1/app/version should not be rate limited, got %d", wVersion.Code)
		}
	})
}
