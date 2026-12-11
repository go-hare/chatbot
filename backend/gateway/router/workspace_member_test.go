package router_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"testing"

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

func (c *localIMClient) ListWorkspaceMembers(ctx context.Context, req *im.ListWorkspaceMembersRequest, _ ...callopt.Option) (*im.ListWorkspaceMembersResponse, error) {
	return c.srv.ListWorkspaceMembers(ctx, req)
}

func TestRemoveWorkspaceMemberHTTPRouter(t *testing.T) {
	type apiEnv struct {
		Code   int             `json:"code"`
		Reason string          `json:"reason"`
		Msg    string          `json:"msg"`
		Data   json.RawMessage `json:"data"`
	}

	newServer := func(wireRemover bool) (*server.Hertz, func(method, path, body string, headers ...ut.Header) (*ut.ResponseRecorder, apiEnv)) {
		t.Helper()
		secret := []byte("workspace-member-test-secret")
		h := server.New(server.WithHandleMethodNotAllowed(true))
		hub := sse.NewEventHub()
		t.Cleanup(func() { hub.Close() })
		store := dao.NewMemoryStore()
		cli := &localIMClient{srv: imsvc.New(logic.New(store))}
		handler := imhandler.New(cli, hub, sse.NewAgentResponder(cli, hub), secret)
		if wireRemover {
			handler.SetWorkspaceMemberRemover(store)
		}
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
		return h, doJSON
	}

	loginToken := func(doJSON func(method, path, body string, headers ...ut.Header) (*ut.ResponseRecorder, apiEnv), identifier string) string {
		t.Helper()
		w, env := doJSON(http.MethodPost, "/api/v1/auth/login", `{"identifier":"`+identifier+`","password":"password123"}`)
		if w.Code != http.StatusOK {
			t.Fatalf("login(%s) failed: %d %s", identifier, w.Code, w.Body.String())
		}
		var data struct {
			Token string `json:"token"`
		}
		if err := json.Unmarshal(env.Data, &data); err != nil || data.Token == "" {
			t.Fatalf("login(%s) invalid token payload: %s", identifier, env.Data)
		}
		return data.Token
	}

	t.Run("owner removes teammate and unmounts teammate agent", func(t *testing.T) {
		_, doJSON := newServer(true)
		ownerTok := loginToken(doJSON, "lin@chatbot.local")
		zhouTok := loginToken(doJSON, "zhou@chatbot.local")
		ownerAuth := ut.Header{Key: "Authorization", Value: "Bearer " + ownerTok}
		zhouAuth := ut.Header{Key: "Authorization", Value: "Bearer " + zhouTok}

		// Non-owner (user-zhou) trying to remove owner (user-self) -> 400 or 403
		wBad, _ := doJSON(http.MethodDelete, "/api/v1/workspaces/ws-default/members/user-self", "", zhouAuth)
		if wBad.Code != http.StatusBadRequest && wBad.Code != http.StatusForbidden {
			t.Fatalf("non-owner removing owner status = %d, want 400 or 403 (%s)", wBad.Code, wBad.Body.String())
		}

		// Owner trying to remove self -> 400
		wOwnerSelf, _ := doJSON(http.MethodDelete, "/api/v1/workspaces/ws-default/members/user-self", "", ownerAuth)
		if wOwnerSelf.Code != http.StatusBadRequest {
			t.Fatalf("owner removing self status = %d, want 400 (%s)", wOwnerSelf.Code, wOwnerSelf.Body.String())
		}

		// Owner removes teammate (user-zhou) from ws-default -> 200 OK + unmountedAgentIds contains agent-kimi
		wDel, delEnv := doJSON(http.MethodDelete, "/api/v1/workspaces/ws-default/members/user-zhou", "", ownerAuth)
		if wDel.Code != http.StatusOK || delEnv.Code != http.StatusOK {
			t.Fatalf("owner removing user-zhou failed: %d %s", wDel.Code, wDel.Body.String())
		}
		var delData struct {
			WorkspaceID       string   `json:"workspaceId"`
			RemovedUserID     string   `json:"removedUserId"`
			UnmountedAgentIDs []string `json:"unmountedAgentIds"`
		}
		if err := json.Unmarshal(delEnv.Data, &delData); err != nil {
			t.Fatalf("unmarshal delete response failed: %v (%s)", err, delEnv.Data)
		}
		if delData.WorkspaceID != "ws-default" || delData.RemovedUserID != "user-zhou" || !slices.Contains(delData.UnmountedAgentIDs, "agent-kimi") {
			t.Fatalf("unexpected delete payload: %+v", delData)
		}

		// Subsequent GET /api/v1/workspaces/ws-default/members no longer contains user-zhou
		wMembers, membersEnv := doJSON(http.MethodGet, "/api/v1/workspaces/ws-default/members", "", ownerAuth)
		if wMembers.Code != http.StatusOK {
			t.Fatalf("list members failed: %d %s", wMembers.Code, wMembers.Body.String())
		}
		var members []struct {
			UserID string `json:"userId"`
		}
		if err := json.Unmarshal(membersEnv.Data, &members); err != nil {
			t.Fatalf("unmarshal members failed: %v", err)
		}
		for _, m := range members {
			if m.UserID == "user-zhou" {
				t.Fatalf("user-zhou should no longer appear in ws-default members: %+v", members)
			}
		}

		// Subsequent GET /api/v1/agents in ws-default no longer contains agent-kimi
		wAgents, agentsEnv := doJSON(http.MethodGet, "/api/v1/agents", "", ownerAuth, ut.Header{Key: "X-Workspace-ID", Value: "ws-default"})
		if wAgents.Code != http.StatusOK {
			t.Fatalf("list agents failed: %d %s", wAgents.Code, wAgents.Body.String())
		}
		var agents []struct {
			ID string `json:"id"`
		}
		if err := json.Unmarshal(agentsEnv.Data, &agents); err != nil {
			t.Fatalf("unmarshal agents failed: %v", err)
		}
		for _, ag := range agents {
			if ag.ID == "agent-kimi" {
				t.Fatalf("agent-kimi should no longer appear in ws-default agents: %+v", agents)
			}
		}
	})

	t.Run("teammate voluntarily leaves workspace", func(t *testing.T) {
		_, doJSON := newServer(true)
		zhouTok := loginToken(doJSON, "zhou@chatbot.local")
		ownerTok := loginToken(doJSON, "lin@chatbot.local")
		zhouAuth := ut.Header{Key: "Authorization", Value: "Bearer " + zhouTok}
		ownerAuth := ut.Header{Key: "Authorization", Value: "Bearer " + ownerTok}

		wLeave, leaveEnv := doJSON(http.MethodDelete, "/api/v1/workspaces/ws-default/members/user-zhou", "", zhouAuth)
		if wLeave.Code != http.StatusOK || leaveEnv.Code != http.StatusOK {
			t.Fatalf("self leave failed: %d %s", wLeave.Code, wLeave.Body.String())
		}
		var leaveData struct {
			WorkspaceID       string   `json:"workspaceId"`
			RemovedUserID     string   `json:"removedUserId"`
			UnmountedAgentIDs []string `json:"unmountedAgentIds"`
		}
		if err := json.Unmarshal(leaveEnv.Data, &leaveData); err != nil {
			t.Fatalf("unmarshal leave response failed: %v", err)
		}
		if leaveData.WorkspaceID != "ws-default" || leaveData.RemovedUserID != "user-zhou" || !slices.Contains(leaveData.UnmountedAgentIDs, "agent-kimi") {
			t.Fatalf("unexpected leave payload: %+v", leaveData)
		}

		// Leaving ws-lab where user-zhou has no mounted agents encodes [] not null.
		wLab, labEnv := doJSON(http.MethodDelete, "/api/v1/workspaces/ws-lab/members/user-zhou", "", zhouAuth)
		if wLab.Code != http.StatusOK {
			t.Fatalf("self leave ws-lab failed: %d %s", wLab.Code, wLab.Body.String())
		}
		if !strings.Contains(string(labEnv.Data), `"unmountedAgentIds":[]`) {
			t.Fatalf("expected empty JSON array for unmountedAgentIds, got %s", labEnv.Data)
		}

		wMembers, membersEnv := doJSON(http.MethodGet, "/api/v1/workspaces/ws-default/members", "", ownerAuth)
		if wMembers.Code != http.StatusOK {
			t.Fatalf("list members after self leave failed: %d %s", wMembers.Code, wMembers.Body.String())
		}
		if strings.Contains(string(membersEnv.Data), `"user-zhou"`) {
			t.Fatalf("user-zhou still in ws-default members after self leave: %s", membersEnv.Data)
		}
	})

	t.Run("returns 501 when remover is not wired", func(t *testing.T) {
		_, doJSON := newServer(false)
		ownerTok := loginToken(doJSON, "lin@chatbot.local")
		ownerAuth := ut.Header{Key: "Authorization", Value: "Bearer " + ownerTok}

		w, env := doJSON(http.MethodDelete, "/api/v1/workspaces/ws-default/members/user-zhou", "", ownerAuth)
		if w.Code != http.StatusNotImplemented || env.Reason != "NOT_IMPLEMENTED" {
			t.Fatalf("unwired remover status=%d body=%s, want 501 NOT_IMPLEMENTED", w.Code, w.Body.String())
		}
	})
}
