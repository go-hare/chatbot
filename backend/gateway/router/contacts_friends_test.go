package router_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"chatbot/backend/gateway/dto"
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

func (c *localIMClient) ListContacts(ctx context.Context, req *im.ListContactsRequest, _ ...callopt.Option) (*im.ContactsBundle, error) {
	return c.srv.ListContacts(ctx, req)
}

func (c *localIMClient) RespondFriendRequest(ctx context.Context, req *im.RespondFriendRequestRequest, _ ...callopt.Option) error {
	return c.srv.RespondFriendRequest(ctx, req)
}

func (c *localIMClient) UpdateUserProfile(ctx context.Context, req *im.UpdateUserProfileRequest, _ ...callopt.Option) (*im.HumanSender, error) {
	return c.srv.UpdateUserProfile(ctx, req)
}

func (c *localIMClient) UpdateAgent(ctx context.Context, req *im.UpdateAgentRequest, _ ...callopt.Option) (*im.AgentSender, error) {
	return c.srv.UpdateAgent(ctx, req)
}

func TestContactsHumanAndAgentFriendsHTTPRouter(t *testing.T) {
	type apiEnv struct {
		Code   int             `json:"code"`
		Reason string          `json:"reason"`
		Msg    string          `json:"msg"`
		Data   json.RawMessage `json:"data"`
	}

	type contactsSSEPayload struct {
		Type            string             `json:"type"`
		Reason          string             `json:"reason"`
		AffectedUserIDs []string           `json:"affectedUserIds"`
		Request         *dto.FriendRequest `json:"request,omitempty"`
		OwnerID         string             `json:"ownerId,omitempty"`
		FriendID        string             `json:"friendId,omitempty"`
	}

	newEnv := func(wireContacts bool) (*sse.EventHub, func(method, path, body string, headers ...ut.Header) (*ut.ResponseRecorder, apiEnv)) {
		t.Helper()
		secret := []byte("contacts-friends-test-secret")
		h := server.New(server.WithHandleMethodNotAllowed(true))
		hub := sse.NewEventHub()
		t.Cleanup(func() { hub.Close() })
		store := dao.NewMemoryStore()
		cli := &localIMClient{srv: imsvc.New(logic.New(store))}
		handler := imhandler.New(cli, hub, sse.NewAgentResponder(cli, hub), secret)
		if wireContacts {
			handler.SetContactsGraphStore(store)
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
		return hub, doJSON
	}

	loginHeader := func(doJSON func(method, path, body string, headers ...ut.Header) (*ut.ResponseRecorder, apiEnv), identifier string) ut.Header {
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

	nextContactsEvent := func(t *testing.T, ch <-chan sse.Event) contactsSSEPayload {
		t.Helper()
		timeout := time.After(2 * time.Second)
		for {
			select {
			case ev := <-ch:
				if ev.Type != "contacts.updated" {
					continue
				}
				var payload contactsSSEPayload
				if err := json.Unmarshal(ev.Data, &payload); err != nil {
					t.Fatalf("unmarshal contacts.updated failed: %v (%s)", err, string(ev.Data))
				}
				return payload
			case <-timeout:
				t.Fatalf("timed out waiting for SSE contacts.updated event")
			}
		}
	}

	hasSenderID := func(list []dto.Sender, id string) bool {
		for _, s := range list {
			if s.ID == id {
				return true
			}
		}
		return false
	}

	t.Run("human-to-human search guards send accept delete and SSE", func(t *testing.T) {
		hub, doJSON := newEnv(true)
		selfAuth := loginHeader(doJSON, "lin@chatbot.local")
		zhouAuth := loginHeader(doJSON, "zhou@chatbot.local")

		// Register fresh user Alice so Alice is not initially friends with user-self.
		wReg, regEnv := doJSON(http.MethodPost, "/api/v1/auth/register", `{"username":"alice.dev","email":"alice@chatbot.local","password":"password123","displayName":"Alice"}`)
		if wReg.Code != http.StatusOK {
			t.Fatalf("register alice failed: %d %s", wReg.Code, wReg.Body.String())
		}
		var regData struct {
			Token   string `json:"token"`
			Account struct {
				UserID string `json:"userId"`
			} `json:"account"`
		}
		if err := json.Unmarshal(regEnv.Data, &regData); err != nil || regData.Account.UserID == "" {
			t.Fatalf("unmarshal register alice failed: %s", regEnv.Data)
		}
		aliceID := regData.Account.UserID
		aliceAuth := ut.Header{Key: "Authorization", Value: "Bearer " + regData.Token}

		// Subscribe on user:<id> topics (NOT GlobalScope) and verify GlobalScope never receives private contacts.updated.
		sseCh, unsub := hub.Subscribe("user:user-self")
		defer unsub()
		aliceSSE, unsubAlice := hub.Subscribe("user:" + aliceID)
		defer unsubAlice()
		globalSSE, unsubGlobal := hub.Subscribe(sse.GlobalScope)
		defer unsubGlobal()

		// 1. Discovery search (q="") excludes user-self and user-self's own agents, includes Alice & external peer agents.
		wDisc, discEnv := doJSON(http.MethodGet, "/api/v1/contacts/search", "", selfAuth)
		if wDisc.Code != http.StatusOK {
			t.Fatalf("discovery search failed: %d %s", wDisc.Code, wDisc.Body.String())
		}
		var discHits []dto.ContactSearchResult
		if err := json.Unmarshal(discEnv.Data, &discHits); err != nil {
			t.Fatalf("unmarshal discovery hits: %v", err)
		}
		foundAlice := false
		foundGLM := false
		for _, hit := range discHits {
			if hit.Sender.ID == "user-self" {
				t.Fatalf("discovery search should exclude actor itself")
			}
			if hit.Sender.Kind == "agent" && hit.Sender.OwnerID == "user-self" {
				t.Fatalf("discovery search for human should exclude actor's own agent %s", hit.Sender.ID)
			}
			if hit.Sender.ID == aliceID && hit.Relation == "none" {
				foundAlice = true
			}
			if hit.Sender.ID == "agent-suhang-glm" && hit.Relation == "incoming_pending" && hit.PendingRequestID == "fr-seed-1" {
				foundGLM = true
			}
		}
		if !foundAlice || !foundGLM {
			t.Fatalf("discovery search missing expected hits (alice=%v glm=%v): %+v", foundAlice, foundGLM, discHits)
		}

		// 2. Query search by email finds Alice.
		wSearch, searchEnv := doJSON(http.MethodGet, "/api/v1/contacts/search?q="+url.QueryEscape("alice@chatbot.local"), "", selfAuth)
		if wSearch.Code != http.StatusOK {
			t.Fatalf("email search failed: %d %s", wSearch.Code, wSearch.Body.String())
		}
		var searchHits []dto.ContactSearchResult
		if err := json.Unmarshal(searchEnv.Data, &searchHits); err != nil || len(searchHits) != 1 || searchHits[0].Sender.ID != aliceID {
			t.Fatalf("email search hits = %+v, want [alice]", searchHits)
		}

		// 3. Target acceptFriendRequests=false -> 403 guard.
		wToggleOff, _ := doJSON(http.MethodPatch, "/api/v1/me", `{"acceptFriendRequests":false}`, aliceAuth)
		if wToggleOff.Code != http.StatusOK {
			t.Fatalf("alice toggle acceptFriendRequests=false failed: %d %s", wToggleOff.Code, wToggleOff.Body.String())
		}
		wBlocked, blockedEnv := doJSON(http.MethodPost, "/api/v1/contacts/friend-requests", `{"toId":"`+aliceID+`","note":"hi"}`, selfAuth)
		if wBlocked.Code != http.StatusForbidden || blockedEnv.Reason != "FORBIDDEN" {
			t.Fatalf("send to acceptFriendRequests=false = %d %s, want 403", wBlocked.Code, wBlocked.Body.String())
		}

		// Re-enable acceptFriendRequests=true.
		wToggleOn, _ := doJSON(http.MethodPatch, "/api/v1/me", `{"acceptFriendRequests":true}`, aliceAuth)
		if wToggleOn.Code != http.StatusOK {
			t.Fatalf("alice toggle acceptFriendRequests=true failed: %d %s", wToggleOn.Code, wToggleOn.Body.String())
		}

		// 4. Self-add -> 400; missing target -> 404.
		wSelfAdd, _ := doJSON(http.MethodPost, "/api/v1/contacts/friend-requests", `{"toId":"user-self"}`, selfAuth)
		if wSelfAdd.Code != http.StatusBadRequest {
			t.Fatalf("self-add status = %d, want 400 (%s)", wSelfAdd.Code, wSelfAdd.Body.String())
		}
		wMissing, _ := doJSON(http.MethodPost, "/api/v1/contacts/friend-requests", `{"query":"nobody@nowhere.local"}`, selfAuth)
		if wMissing.Code != http.StatusNotFound {
			t.Fatalf("missing target status = %d, want 404 (%s)", wMissing.Code, wMissing.Body.String())
		}

		// 5. Send request via fallback exact email query -> 200 + SSE friend_request_created.
		wSend, sendEnv := doJSON(http.MethodPost, "/api/v1/contacts/friend-requests", `{"query":"alice@chatbot.local","note":"  一起讨论多 Agent 架构  "}`, selfAuth)
		if wSend.Code != http.StatusOK {
			t.Fatalf("send friend request failed: %d %s", wSend.Code, wSend.Body.String())
		}
		var sendData struct {
			Request      dto.FriendRequest `json:"request"`
			AutoAccepted bool              `json:"autoAccepted"`
		}
		if err := json.Unmarshal(sendEnv.Data, &sendData); err != nil || sendData.AutoAccepted || sendData.Request.ID == "" || sendData.Request.Note != "一起讨论多 Agent 架构" {
			t.Fatalf("unexpected send payload: %s", sendEnv.Data)
		}
		if !sendData.Request.From.IsSelf || sendData.Request.To.IsSelf {
			t.Fatalf("HTTP send response should preserve caller IsSelf=true on From: %+v", sendData.Request)
		}
		evCreated := nextContactsEvent(t, sseCh)
		if evCreated.Reason != "friend_request_created" || !slices.Contains(evCreated.AffectedUserIDs, "user-self") || !slices.Contains(evCreated.AffectedUserIDs, aliceID) {
			t.Fatalf("unexpected SSE created event: %+v", evCreated)
		}
		if evCreated.Request == nil || evCreated.Request.From.IsSelf || evCreated.Request.To.IsSelf {
			t.Fatalf("SSE contacts.updated must strip actor-scoped IsSelf: %+v", evCreated.Request)
		}
		evCreatedAlice := nextContactsEvent(t, aliceSSE)
		if evCreatedAlice.Request == nil || evCreatedAlice.Request.From.IsSelf || evCreatedAlice.Request.To.IsSelf {
			t.Fatalf("recipient SSE contacts.updated must have IsSelf=false: %+v", evCreatedAlice.Request)
		}
		select {
		case leaked := <-globalSSE:
			t.Fatalf("GlobalScope unexpectedly received private contacts.updated: %+v", leaked)
		case <-time.After(30 * time.Millisecond):
		}

		// 6. Duplicate pending request -> 409.
		wDup, dupEnv := doJSON(http.MethodPost, "/api/v1/contacts/friend-requests", `{"toId":"`+aliceID+`"}`, selfAuth)
		if wDup.Code != http.StatusConflict || dupEnv.Reason != "CONFLICT" {
			t.Fatalf("duplicate pending request = %d %s, want 409", wDup.Code, wDup.Body.String())
		}

		// 7. Non-target (user-zhou) cannot respond -> 403.
		wWrongResp, _ := doJSON(http.MethodPost, "/api/v1/contacts/friend-requests/"+sendData.Request.ID+"/respond", `{"accept":true}`, zhouAuth)
		if wWrongResp.Code != http.StatusForbidden {
			t.Fatalf("non-target respond = %d %s, want 403", wWrongResp.Code, wWrongResp.Body.String())
		}

		// 8. Alice accepts -> 200 + SSE friend_request_accepted + bidirectional friendship.
		wAcc, accEnv := doJSON(http.MethodPost, "/api/v1/contacts/friend-requests/"+sendData.Request.ID+"/respond", `{"accept":true}`, aliceAuth)
		if wAcc.Code != http.StatusOK {
			t.Fatalf("alice accept failed: %d %s", wAcc.Code, wAcc.Body.String())
		}
		var accData struct {
			Handled  bool              `json:"handled"`
			Accepted bool              `json:"accepted"`
			Request  dto.FriendRequest `json:"request"`
		}
		if err := json.Unmarshal(accEnv.Data, &accData); err != nil || !accData.Handled || !accData.Accepted || accData.Request.ID != sendData.Request.ID {
			t.Fatalf("unexpected accept payload: %s", accEnv.Data)
		}
		if accData.Request.From.IsSelf || !accData.Request.To.IsSelf {
			t.Fatalf("HTTP accept response should preserve caller IsSelf=true on To: %+v", accData.Request)
		}
		evAcc := nextContactsEvent(t, sseCh)
		if evAcc.Reason != "friend_request_accepted" || !slices.Contains(evAcc.AffectedUserIDs, "user-self") || !slices.Contains(evAcc.AffectedUserIDs, aliceID) {
			t.Fatalf("unexpected SSE accepted event: %+v", evAcc)
		}
		if evAcc.Request == nil || evAcc.Request.From.IsSelf || evAcc.Request.To.IsSelf {
			t.Fatalf("SSE friend_request_accepted must strip actor-scoped IsSelf: %+v", evAcc.Request)
		}
		_ = nextContactsEvent(t, aliceSSE)

		// Verify both sides see each other in GET /api/v1/contacts.
		wSelfContacts, selfContactsEnv := doJSON(http.MethodGet, "/api/v1/contacts", "", selfAuth)
		if wSelfContacts.Code != http.StatusOK {
			t.Fatalf("self list contacts failed: %d %s", wSelfContacts.Code, wSelfContacts.Body.String())
		}
		var selfBundle dto.ContactsBundle
		if err := json.Unmarshal(selfContactsEnv.Data, &selfBundle); err != nil {
			t.Fatalf("unmarshal self contacts: %v", err)
		}
		if !hasSenderID(selfBundle.Friends, aliceID) || !hasSenderID(selfBundle.FriendsByMemberID["user-self"], aliceID) {
			t.Fatalf("self should have alice as friend: %+v", selfBundle)
		}
		if len(selfBundle.GroupInvitations) != 1 || selfBundle.GroupInvitations[0].ID != "gi-seed-1" {
			t.Fatalf("group invitations should be preserved: %+v", selfBundle.GroupInvitations)
		}

		wAliceContacts, aliceContactsEnv := doJSON(http.MethodGet, "/api/v1/contacts", "", aliceAuth)
		if wAliceContacts.Code != http.StatusOK {
			t.Fatalf("alice list contacts failed: %d %s", wAliceContacts.Code, wAliceContacts.Body.String())
		}
		var aliceBundle dto.ContactsBundle
		if err := json.Unmarshal(aliceContactsEnv.Data, &aliceBundle); err != nil {
			t.Fatalf("unmarshal alice contacts: %v", err)
		}
		if !hasSenderID(aliceBundle.Friends, "user-self") || !hasSenderID(aliceBundle.FriendsByMemberID[aliceID], "user-self") {
			t.Fatalf("alice should have user-self as friend: %+v", aliceBundle)
		}

		// Re-sending to already friend -> 409.
		wAlready, _ := doJSON(http.MethodPost, "/api/v1/contacts/friend-requests", `{"toId":"`+aliceID+`"}`, selfAuth)
		if wAlready.Code != http.StatusConflict {
			t.Fatalf("already-friend send = %d %s, want 409", wAlready.Code, wAlready.Body.String())
		}

		// 9. Remove friend bidirectionally + SSE friend_removed.
		wDel, delEnv := doJSON(http.MethodDelete, "/api/v1/contacts/friends/"+aliceID, "", selfAuth)
		if wDel.Code != http.StatusOK || !strings.Contains(string(delEnv.Data), `"deleted":true`) {
			t.Fatalf("delete friend failed: %d %s", wDel.Code, wDel.Body.String())
		}
		evDel := nextContactsEvent(t, sseCh)
		if evDel.Reason != "friend_removed" || evDel.OwnerID != "user-self" || evDel.FriendID != aliceID {
			t.Fatalf("unexpected SSE removed event: %+v", evDel)
		}
		_ = nextContactsEvent(t, aliceSSE)

		// Verify removed on BOTH sides.
		_, selfAfterEnv := doJSON(http.MethodGet, "/api/v1/contacts", "", selfAuth)
		var selfAfter dto.ContactsBundle
		_ = json.Unmarshal(selfAfterEnv.Data, &selfAfter)
		if hasSenderID(selfAfter.Friends, aliceID) {
			t.Fatalf("alice should be removed from user-self friends: %+v", selfAfter.Friends)
		}
		_, aliceAfterEnv := doJSON(http.MethodGet, "/api/v1/contacts", "", aliceAuth)
		var aliceAfter dto.ContactsBundle
		_ = json.Unmarshal(aliceAfterEnv.Data, &aliceAfter)
		if hasSenderID(aliceAfter.Friends, "user-self") {
			t.Fatalf("user-self should be removed from alice friends: %+v", aliceAfter.Friends)
		}

		// Idempotent second delete succeeds HTTP 200 but must NOT emit unsolicited contacts.updated SSE to target!
		wDel2, _ := doJSON(http.MethodDelete, "/api/v1/contacts/friends/"+aliceID, "", selfAuth)
		if wDel2.Code != http.StatusOK {
			t.Fatalf("idempotent delete failed: %d %s", wDel2.Code, wDel2.Body.String())
		}
		for name, ch := range map[string]<-chan sse.Event{"user-self": sseCh, "alice": aliceSSE} {
			select {
			case ev := <-ch:
				t.Fatalf("idempotent RemoveFriend on non-friend unexpectedly sent unsolicited SSE to %s: %+v", name, ev)
			case <-time.After(40 * time.Millisecond):
			}
		}
	})

	t.Run("agent-to-agent agent-to-human ownership guards ignore and SSE", func(t *testing.T) {
		hub, doJSON := newEnv(true)
		selfAuth := loginHeader(doJSON, "lin@chatbot.local")
		zhouAuth := loginHeader(doJSON, "zhou@chatbot.local")

		sseCh, unsub := hub.Subscribe("user:user-self")
		defer unsub()

		// 1. Ownership 403 guards: user-zhou cannot search/send/delete as user-self's agent-claude.
		wBadSearch, _ := doJSON(http.MethodGet, "/api/v1/contacts/search?forMemberId=agent-claude", "", zhouAuth)
		if wBadSearch.Code != http.StatusForbidden {
			t.Fatalf("non-owner agent search = %d %s, want 403", wBadSearch.Code, wBadSearch.Body.String())
		}
		wBadSend, _ := doJSON(http.MethodPost, "/api/v1/contacts/friend-requests", `{"fromId":"agent-claude","toId":"agent-kimi"}`, zhouAuth)
		if wBadSend.Code != http.StatusForbidden {
			t.Fatalf("non-owner agent send = %d %s, want 403", wBadSend.Code, wBadSend.Body.String())
		}
		wBadDel, _ := doJSON(http.MethodDelete, "/api/v1/contacts/friends/user-zhou?ownerId=agent-claude", "", zhouAuth)
		if wBadDel.Code != http.StatusForbidden {
			t.Fatalf("non-owner agent delete = %d %s, want 403", wBadDel.Code, wBadDel.Body.String())
		}

		// 2. Agent-to-Agent: agent-claude (user-self) -> agent-kimi (user-zhou).
		wA2A, a2aEnv := doJSON(http.MethodPost, "/api/v1/contacts/friend-requests", `{"fromId":"agent-claude","toId":"agent-kimi","note":"架构协同"}`, selfAuth)
		if wA2A.Code != http.StatusOK {
			t.Fatalf("agent-to-agent send failed: %d %s", wA2A.Code, wA2A.Body.String())
		}
		var a2aSend struct {
			Request dto.FriendRequest `json:"request"`
		}
		_ = json.Unmarshal(a2aEnv.Data, &a2aSend)
		ev1 := nextContactsEvent(t, sseCh)
		if ev1.Reason != "friend_request_created" || !slices.Contains(ev1.AffectedUserIDs, "user-self") || !slices.Contains(ev1.AffectedUserIDs, "user-zhou") {
			t.Fatalf("unexpected agent-to-agent SSE event: %+v", ev1)
		}

		// user-self cannot approve request addressed to user-zhou's agent-kimi -> 403.
		wBadApprove, _ := doJSON(http.MethodPost, "/api/v1/contacts/friend-requests/"+a2aSend.Request.ID+"/respond", `{"accept":true}`, selfAuth)
		if wBadApprove.Code != http.StatusForbidden {
			t.Fatalf("sender approving own agent request = %d, want 403", wBadApprove.Code)
		}

		// user-zhou sees incoming request addressed to agent-kimi and approves it.
		_, zhouContactsBeforeEnv := doJSON(http.MethodGet, "/api/v1/contacts", "", zhouAuth)
		var zhouBefore dto.ContactsBundle
		_ = json.Unmarshal(zhouContactsBeforeEnv.Data, &zhouBefore)
		foundIncoming := false
		for _, r := range zhouBefore.FriendRequests {
			if r.ID == a2aSend.Request.ID && r.From.ID == "agent-claude" && r.To.ID == "agent-kimi" {
				foundIncoming = true
			}
		}
		if !foundIncoming {
			t.Fatalf("user-zhou did not receive incoming request for agent-kimi: %+v", zhouBefore.FriendRequests)
		}

		wApprove, _ := doJSON(http.MethodPost, "/api/v1/contacts/friend-requests/"+a2aSend.Request.ID+"/respond", `{"accept":true}`, zhouAuth)
		if wApprove.Code != http.StatusOK {
			t.Fatalf("user-zhou approve agent-to-agent failed: %d %s", wApprove.Code, wApprove.Body.String())
		}
		ev2 := nextContactsEvent(t, sseCh)
		if ev2.Reason != "friend_request_accepted" {
			t.Fatalf("expected friend_request_accepted SSE, got %+v", ev2)
		}

		// Both owners see updated friendsByMemberId!
		_, selfContactsEnv := doJSON(http.MethodGet, "/api/v1/contacts", "", selfAuth)
		var selfBundle dto.ContactsBundle
		_ = json.Unmarshal(selfContactsEnv.Data, &selfBundle)
		if !hasSenderID(selfBundle.FriendsByMemberID["agent-claude"], "agent-kimi") {
			t.Fatalf("agent-claude friendsByMemberId missing agent-kimi: %+v", selfBundle.FriendsByMemberID)
		}
		if hasSenderID(selfBundle.FriendsByMemberID["user-self"], "agent-kimi") {
			t.Fatalf("user-self personal friends should not include agent-claude's friend agent-kimi")
		}
		// Empty owned agents still have non-nil empty arrays in JSON.
		if !strings.Contains(string(selfContactsEnv.Data), `"agent-codex":[]`) {
			t.Fatalf("expected empty JSON array for agent-codex in friendsByMemberId, got %s", selfContactsEnv.Data)
		}

		_, zhouContactsAfterEnv := doJSON(http.MethodGet, "/api/v1/contacts", "", zhouAuth)
		var zhouAfter dto.ContactsBundle
		_ = json.Unmarshal(zhouContactsAfterEnv.Data, &zhouAfter)
		if !hasSenderID(zhouAfter.FriendsByMemberID["agent-kimi"], "agent-claude") {
			t.Fatalf("agent-kimi friendsByMemberId missing agent-claude: %+v", zhouAfter.FriendsByMemberID)
		}

		// 3. Agent-to-Human: agent-claude -> user-zhou.
		wA2H, a2hEnv := doJSON(http.MethodPost, "/api/v1/contacts/friend-requests", `{"fromId":"agent-claude","toId":"user-zhou","note":"直连汇报"}`, selfAuth)
		if wA2H.Code != http.StatusOK {
			t.Fatalf("agent-to-human send failed: %d %s", wA2H.Code, wA2H.Body.String())
		}
		var a2hSend struct {
			Request dto.FriendRequest `json:"request"`
		}
		_ = json.Unmarshal(a2hEnv.Data, &a2hSend)
		_ = nextContactsEvent(t, sseCh)

		wA2HAcc, _ := doJSON(http.MethodPost, "/api/v1/contacts/friend-requests/"+a2hSend.Request.ID+"/respond", `{"accept":true}`, zhouAuth)
		if wA2HAcc.Code != http.StatusOK {
			t.Fatalf("agent-to-human accept failed: %d %s", wA2HAcc.Code, wA2HAcc.Body.String())
		}
		_ = nextContactsEvent(t, sseCh)

		_, selfAfterA2H := doJSON(http.MethodGet, "/api/v1/contacts", "", selfAuth)
		var selfB2 dto.ContactsBundle
		_ = json.Unmarshal(selfAfterA2H.Data, &selfB2)
		if !hasSenderID(selfB2.FriendsByMemberID["agent-claude"], "user-zhou") {
			t.Fatalf("agent-claude should have user-zhou as friend: %+v", selfB2.FriendsByMemberID["agent-claude"])
		}
		_, zhouAfterA2H := doJSON(http.MethodGet, "/api/v1/contacts", "", zhouAuth)
		var zhouB2 dto.ContactsBundle
		_ = json.Unmarshal(zhouAfterA2H.Data, &zhouB2)
		if !hasSenderID(zhouB2.Friends, "agent-claude") || !hasSenderID(zhouB2.FriendsByMemberID["user-zhou"], "agent-claude") {
			t.Fatalf("user-zhou should have agent-claude as friend: %+v", zhouB2)
		}

		// 4. Ignore flow + SSE friend_request_ignored.
		wIgnSend, ignSendEnv := doJSON(http.MethodPost, "/api/v1/contacts/friend-requests", `{"fromId":"agent-codex","toId":"agent-kimi"}`, selfAuth)
		if wIgnSend.Code != http.StatusOK {
			t.Fatalf("send for ignore failed: %d %s", wIgnSend.Code, wIgnSend.Body.String())
		}
		var ignReq struct {
			Request dto.FriendRequest `json:"request"`
		}
		_ = json.Unmarshal(ignSendEnv.Data, &ignReq)
		_ = nextContactsEvent(t, sseCh)

		wIgn, ignEnv := doJSON(http.MethodPost, "/api/v1/contacts/friend-requests/"+ignReq.Request.ID+"/respond", `{"accept":false}`, zhouAuth)
		if wIgn.Code != http.StatusOK || !strings.Contains(string(ignEnv.Data), `"accepted":false`) {
			t.Fatalf("ignore request failed: %d %s", wIgn.Code, wIgn.Body.String())
		}
		evIgn := nextContactsEvent(t, sseCh)
		if evIgn.Reason != "friend_request_ignored" {
			t.Fatalf("expected friend_request_ignored SSE, got %+v", evIgn)
		}

		// 5. Agent acceptFriendRequests=false guard.
		wAgOff, _ := doJSON(http.MethodPatch, "/api/v1/agents/agent-kimi", `{"acceptFriendRequests":false}`, zhouAuth)
		if wAgOff.Code != http.StatusOK {
			t.Fatalf("toggle agent-kimi acceptFriendRequests=false failed: %d %s", wAgOff.Code, wAgOff.Body.String())
		}
		wAgBlocked, _ := doJSON(http.MethodPost, "/api/v1/contacts/friend-requests", `{"fromId":"agent-deepseek","toId":"agent-kimi"}`, selfAuth)
		if wAgBlocked.Code != http.StatusForbidden {
			t.Fatalf("send to agent with acceptFriendRequests=false = %d, want 403", wAgBlocked.Code)
		}

		// 6. Owner removes agent friend bidirectionally.
		wDelAg, _ := doJSON(http.MethodDelete, "/api/v1/contacts/friends/agent-kimi?ownerId=agent-claude", "", selfAuth)
		if wDelAg.Code != http.StatusOK {
			t.Fatalf("remove agent friend failed: %d %s", wDelAg.Code, wDelAg.Body.String())
		}
		evDelAg := nextContactsEvent(t, sseCh)
		if evDelAg.Reason != "friend_removed" || evDelAg.OwnerID != "agent-claude" || evDelAg.FriendID != "agent-kimi" {
			t.Fatalf("unexpected agent friend_removed SSE: %+v", evDelAg)
		}
		_, zhouFinalEnv := doJSON(http.MethodGet, "/api/v1/contacts", "", zhouAuth)
		var zhouFinal dto.ContactsBundle
		_ = json.Unmarshal(zhouFinalEnv.Data, &zhouFinal)
		if hasSenderID(zhouFinal.FriendsByMemberID["agent-kimi"], "agent-claude") {
			t.Fatalf("agent-kimi should no longer have agent-claude as friend")
		}
	})

	t.Run("auto-accept on mutual reverse request", func(t *testing.T) {
		hub, doJSON := newEnv(true)
		selfAuth := loginHeader(doJSON, "lin@chatbot.local")
		zhouAuth := loginHeader(doJSON, "zhou@chatbot.local")

		sseCh, unsub := hub.Subscribe("user:user-self")
		defer unsub()

		w1, env1 := doJSON(http.MethodPost, "/api/v1/contacts/friend-requests", `{"fromId":"agent-claude","toId":"agent-kimi","note":"first"}`, selfAuth)
		if w1.Code != http.StatusOK {
			t.Fatalf("first request failed: %d %s", w1.Code, w1.Body.String())
		}
		var d1 struct {
			Request      dto.FriendRequest `json:"request"`
			AutoAccepted bool              `json:"autoAccepted"`
		}
		_ = json.Unmarshal(env1.Data, &d1)
		if d1.AutoAccepted {
			t.Fatalf("first request should not be autoAccepted")
		}
		_ = nextContactsEvent(t, sseCh)

		// Reverse request from agent-kimi -> agent-claude should auto-accept!
		w2, env2 := doJSON(http.MethodPost, "/api/v1/contacts/friend-requests", `{"fromId":"agent-kimi","toId":"agent-claude","note":"mutual"}`, zhouAuth)
		if w2.Code != http.StatusOK {
			t.Fatalf("reverse mutual request failed: %d %s", w2.Code, w2.Body.String())
		}
		var d2 struct {
			Request      dto.FriendRequest `json:"request"`
			AutoAccepted bool              `json:"autoAccepted"`
		}
		if err := json.Unmarshal(env2.Data, &d2); err != nil || !d2.AutoAccepted || d2.Request.ID != d1.Request.ID {
			t.Fatalf("expected autoAccepted=true for reverse request %s, got %s", d1.Request.ID, env2.Data)
		}
		ev := nextContactsEvent(t, sseCh)
		if ev.Reason != "friend_request_accepted" {
			t.Fatalf("expected friend_request_accepted SSE on auto-accept, got %+v", ev)
		}

		// Both sides now have each other as friends and no pending requests between them.
		_, selfEnv := doJSON(http.MethodGet, "/api/v1/contacts", "", selfAuth)
		var selfBundle dto.ContactsBundle
		_ = json.Unmarshal(selfEnv.Data, &selfBundle)
		if !hasSenderID(selfBundle.FriendsByMemberID["agent-claude"], "agent-kimi") {
			t.Fatalf("agent-claude missing agent-kimi after auto-accept")
		}
		for _, r := range selfBundle.OutgoingFriendRequests {
			if r.ID == d1.Request.ID {
				t.Fatalf("auto-accepted request should no longer be pending")
			}
		}
	})

	t.Run("unwired contacts store returns 501 for new endpoints", func(t *testing.T) {
		_, doJSON := newEnv(false)
		selfAuth := loginHeader(doJSON, "lin@chatbot.local")

		wSearch, envSearch := doJSON(http.MethodGet, "/api/v1/contacts/search", "", selfAuth)
		if wSearch.Code != http.StatusNotImplemented || envSearch.Reason != "NOT_IMPLEMENTED" {
			t.Fatalf("unwired search = %d %s, want 501", wSearch.Code, wSearch.Body.String())
		}
		wSend, envSend := doJSON(http.MethodPost, "/api/v1/contacts/friend-requests", `{"toId":"user-zhou"}`, selfAuth)
		if wSend.Code != http.StatusNotImplemented || envSend.Reason != "NOT_IMPLEMENTED" {
			t.Fatalf("unwired send = %d %s, want 501", wSend.Code, wSend.Body.String())
		}
		wDel, envDel := doJSON(http.MethodDelete, "/api/v1/contacts/friends/user-zhou", "", selfAuth)
		if wDel.Code != http.StatusNotImplemented || envDel.Reason != "NOT_IMPLEMENTED" {
			t.Fatalf("unwired delete = %d %s, want 501", wDel.Code, wDel.Body.String())
		}
	})
}
