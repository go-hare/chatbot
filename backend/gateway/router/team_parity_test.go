package router_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"chatbot/backend/gateway/cluster"
	"chatbot/backend/gateway/daemonws"
	imhandler "chatbot/backend/gateway/handlers/im"
	"chatbot/backend/gateway/router"
	"chatbot/backend/gateway/sse"
	"chatbot/backend/gateway/storage"
	"chatbot/backend/kitex_gen/im"
	imdao "chatbot/backend/services/im/dao"
	"chatbot/backend/services/im/logic"
	imsvc "chatbot/backend/services/im/service"
	"github.com/cloudwego/hertz/pkg/app/server"
	"github.com/cloudwego/hertz/pkg/common/ut"
	"github.com/cloudwego/kitex/client/callopt"
	"github.com/golang-jwt/jwt/v5"
)

func makeParityTestJWT(t *testing.T, secret []byte, uid string) string {
	t.Helper()
	tok, err := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.RegisteredClaims{
		Subject:   uid,
		ExpiresAt: jwt.NewNumericDate(time.Now().Add(time.Hour)),
	}).SignedString(secret)
	if err != nil {
		t.Fatalf("sign jwt: %v", err)
	}
	return tok
}

func TestBatchClaimHeldTaskIDsRecoveryPrepareLeaseAndSessionPin(t *testing.T) {
	secret := []byte("team-parity-test-secret")
	store := imdao.NewMemoryStore()
	client := &localIMClient{srv: imsvc.New(logic.New(store))}
	hub := sse.NewEventHub()
	defer hub.Close()
	responder := sse.NewAgentResponder(client, hub)
	defer responder.Shutdown()

	h := server.Default()
	handler := imhandler.New(client, hub, responder, secret)
	taskStore := imdao.NewMemoryDaemonTaskStore()
	tokenStore := imdao.NewMemoryDaemonTokenStore()
	runtimeStore := imdao.NewMemoryDaemonRuntimeStore()
	tokenCache := cluster.NewMemoryTokenCache()
	handler.SetDaemonTaskStore(taskStore)
	handler.SetDaemonTokenStore(tokenStore)
	handler.SetDaemonRuntimeStore(runtimeStore)
	handler.SetTokenCache(tokenCache)
	router.Register(h, handler, secret)

	userToken := makeParityTestJWT(t, secret, "user-1")
	ctx := context.Background()

	// Bind 2 runtimes owned by user-1.
	dh := handler.DaemonHub()
	dh.BindAgentRuntime("agent-claude", "user-1", "pc-1:claude", "claude")
	dh.BindAgentRuntime("agent-codex", "user-1", "pc-1:codex", "codex")

	// Enqueue 2 tasks across 2 different runtimes.
	for _, tc := range []struct {
		id, rt, agent, grp string
	}{
		{"task-batch-1", "pc-1:claude", "agent-claude", "grp-1"},
		{"task-batch-2", "pc-1:codex", "agent-codex", "grp-2"},
	} {
		dh.EnqueueTask(&daemonws.ActiveTask{
			Task: daemonws.DaemonTask{
				TaskID:      tc.id,
				RuntimeID:   tc.rt,
				AgentID:     tc.agent,
				WorkspaceID: "ws-1",
				GroupID:     tc.grp,
				MessageID:   "msg-" + tc.id,
			},
			OwnerUserID: "user-1",
		})
	}

	// 1. Single batch claim fetches BOTH tasks across 2 runtimes and mints distinct mtt_ tokens.
	claimBody := `{"runtimeIds":["pc-1:claude","pc-1:codex"],"maxTasks":4}`
	w := ut.PerformRequest(h.Engine, http.MethodPost, "/api/v1/daemon/tasks/claim",
		&ut.Body{Body: strings.NewReader(claimBody), Len: len(claimBody)},
		ut.Header{Key: "Authorization", Value: "Bearer " + userToken},
		ut.Header{Key: "Content-Type", Value: "application/json"},
	)
	if w.Code != http.StatusOK {
		t.Fatalf("batch claim status=%d body=%s", w.Code, w.Body.String())
	}
	var claimResp struct {
		Data struct {
			Task  *daemonws.DaemonTask  `json:"task"`
			Tasks []daemonws.DaemonTask `json:"tasks"`
		} `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &claimResp); err != nil {
		t.Fatalf("unmarshal claimResp: %v", err)
	}
	if len(claimResp.Data.Tasks) != 2 || claimResp.Data.Task == nil {
		t.Fatalf("expected 2 batch-claimed tasks, got %+v", claimResp.Data)
	}
	var t1, t2 daemonws.DaemonTask
	for _, tk := range claimResp.Data.Tasks {
		if tk.TaskID == "task-batch-1" {
			t1 = tk
		} else if tk.TaskID == "task-batch-2" {
			t2 = tk
		}
	}
	if t1.TaskToken == "" || t2.TaskToken == "" {
		t.Fatalf("expected mtt_ task tokens on both batch-claimed tasks")
	}

	// 2. held_task_ids instant recovery: daemon reports holding only task-batch-1 -> gateway immediately re-delivers task-batch-2!
	recBody := `{"runtimeIds":["pc-1:claude","pc-1:codex"],"maxTasks":4,"heldTaskIds":["task-batch-1"],"recoverUndelivered":true}`
	wRec := ut.PerformRequest(h.Engine, http.MethodPost, "/api/v1/daemon/tasks/claim",
		&ut.Body{Body: strings.NewReader(recBody), Len: len(recBody)},
		ut.Header{Key: "Authorization", Value: "Bearer " + userToken},
		ut.Header{Key: "Content-Type", Value: "application/json"},
	)
	if wRec.Code != http.StatusOK {
		t.Fatalf("recovery claim status=%d body=%s", wRec.Code, wRec.Body.String())
	}
	var recResp struct {
		Data struct {
			Tasks []daemonws.DaemonTask `json:"tasks"`
		} `json:"data"`
	}
	_ = json.Unmarshal(wRec.Body.Bytes(), &recResp)
	if len(recResp.Data.Tasks) != 1 || recResp.Data.Tasks[0].TaskID != "task-batch-2" {
		t.Fatalf("expected instant recovery of ONLY task-batch-2, got %+v", recResp.Data.Tasks)
	}

	// 3. prepare-lease extension works with task-batch-1's mtt_ and rejects task-batch-2's mtt_ (403).
	wLease := ut.PerformRequest(h.Engine, http.MethodPost, "/api/v1/daemon/tasks/task-batch-1/prepare-lease",
		nil,
		ut.Header{Key: "Authorization", Value: "Bearer " + t1.TaskToken},
	)
	if wLease.Code != http.StatusOK || !strings.Contains(wLease.Body.String(), `"extended":true`) {
		t.Fatalf("prepare-lease status=%d body=%s", wLease.Code, wLease.Body.String())
	}
	wCrossLease := ut.PerformRequest(h.Engine, http.MethodPost, "/api/v1/daemon/tasks/task-batch-1/prepare-lease",
		nil,
		ut.Header{Key: "Authorization", Value: "Bearer " + t2.TaskToken},
	)
	if wCrossLease.Code != http.StatusForbidden {
		t.Fatalf("cross-task mtt_ on prepare-lease expected 403, got %d body=%s", wCrossLease.Code, wCrossLease.Body.String())
	}

	// 4. Early PinTaskSession works with mtt_ and persists session_id into taskStore.
	pinBody := `{"sessionId":"sess-early-42"}`
	wPin := ut.PerformRequest(h.Engine, http.MethodPost, "/api/v1/daemon/tasks/task-batch-1/session",
		&ut.Body{Body: strings.NewReader(pinBody), Len: len(pinBody)},
		ut.Header{Key: "Authorization", Value: "Bearer " + t1.TaskToken},
		ut.Header{Key: "Content-Type", Value: "application/json"},
	)
	if wPin.Code != http.StatusOK {
		t.Fatalf("pin session status=%d body=%s", wPin.Code, wPin.Body.String())
	}
	rec, ok, _ := taskStore.GetTask(ctx, "task-batch-1")
	if !ok || rec.SessionID != "sess-early-42" {
		t.Fatalf("expected pinned session_id sess-early-42, got (%+v, %v)", rec, ok)
	}

	// 5. Daemon Token cache hit + immediate invalidation upon revoke.
	createDTBody := `{"daemonId":"pc-1","workspaceId":"ws-1","name":"cached-mdt"}`
	wCreateDT := ut.PerformRequest(h.Engine, http.MethodPost, "/api/v1/daemon/tokens",
		&ut.Body{Body: strings.NewReader(createDTBody), Len: len(createDTBody)},
		ut.Header{Key: "Authorization", Value: "Bearer " + userToken},
		ut.Header{Key: "Content-Type", Value: "application/json"},
	)
	if wCreateDT.Code != http.StatusOK {
		t.Fatalf("create mdt status=%d body=%s", wCreateDT.Code, wCreateDT.Body.String())
	}
	var dtResp struct {
		Data struct {
			PlainToken string `json:"plainToken"`
			Token      struct {
				ID string `json:"id"`
			} `json:"token"`
		} `json:"data"`
	}
	_ = json.Unmarshal(wCreateDT.Body.Bytes(), &dtResp)
	if dtResp.Data.PlainToken == "" || dtResp.Data.Token.ID == "" {
		t.Fatalf("unexpected create mdt response: %s", wCreateDT.Body.String())
	}
	for i := 0; i < 2; i++ {
		wSt := ut.PerformRequest(h.Engine, http.MethodGet, "/api/v1/daemon/status", nil,
			ut.Header{Key: "Authorization", Value: "Bearer " + dtResp.Data.PlainToken},
		)
		if wSt.Code != http.StatusOK {
			t.Fatalf("mdt status call %d got %d", i, wSt.Code)
		}
	}
	hits, _, _ := tokenCache.Stats()
	if hits < 1 {
		t.Fatalf("expected at least 1 token cache hit, got %d", hits)
	}
	wRev := ut.PerformRequest(h.Engine, http.MethodDelete, "/api/v1/daemon/tokens/"+dtResp.Data.Token.ID, nil,
		ut.Header{Key: "Authorization", Value: "Bearer " + userToken},
	)
	if wRev.Code != http.StatusOK {
		t.Fatalf("revoke mdt status=%d body=%s", wRev.Code, wRev.Body.String())
	}
	wAfterRev := ut.PerformRequest(h.Engine, http.MethodGet, "/api/v1/daemon/status", nil,
		ut.Header{Key: "Authorization", Value: "Bearer " + dtResp.Data.PlainToken},
	)
	if wAfterRev.Code != http.StatusUnauthorized {
		t.Fatalf("revoked mdt expected 401 immediately, got %d", wAfterRev.Code)
	}
}

func TestS3UploadStorageRoundTripAndSecurityGuards(t *testing.T) {
	var (
		mu      sync.Mutex
		objects = make(map[string][]byte)
	)
	s3Server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodPut:
			body, _ := io.ReadAll(r.Body)
			mu.Lock()
			objects[r.URL.Path] = body
			mu.Unlock()
			w.WriteHeader(http.StatusOK)
		case http.MethodGet:
			mu.Lock()
			data, ok := objects[r.URL.Path]
			mu.Unlock()
			if !ok {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(data)
		case http.MethodDelete:
			mu.Lock()
			delete(objects, r.URL.Path)
			mu.Unlock()
			w.WriteHeader(http.StatusNoContent)
		}
	}))
	defer s3Server.Close()

	blobStore, err := storage.NewS3BlobStore(storage.S3Config{
		Bucket:          "chatbot-test-bucket",
		Region:          "us-west-2",
		Endpoint:        s3Server.URL,
		AccessKeyID:     "AKIA_TEST",
		SecretAccessKey: "SECRET_TEST",
		KeyPrefix:       "uploads",
		UsePathStyle:    true,
	})
	if err != nil {
		t.Fatalf("NewS3BlobStore: %v", err)
	}

	secret := []byte("team-parity-s3-secret")
	store := imdao.NewMemoryStore()
	client := &localIMClient{srv: imsvc.New(logic.New(store))}
	hub := sse.NewEventHub()
	defer hub.Close()
	responder := sse.NewAgentResponder(client, hub)
	defer responder.Shutdown()

	h := server.Default()
	handler := imhandler.New(client, hub, responder, secret)
	handler.SetUploadBlobStore(blobStore)
	tokenStore := imdao.NewMemoryDaemonTokenStore()
	handler.SetDaemonTokenStore(tokenStore)
	router.Register(h, handler, secret)

	// Register user to get real user + default workspace from IMService.
	regBody := `{"username":"s3tester","email":"s3@example.com","password":"Password123!"}`
	wReg := ut.PerformRequest(h.Engine, http.MethodPost, "/api/v1/auth/register",
		&ut.Body{Body: strings.NewReader(regBody), Len: len(regBody)},
		ut.Header{Key: "Content-Type", Value: "application/json"},
	)
	if wReg.Code != http.StatusOK {
		t.Fatalf("register status=%d body=%s", wReg.Code, wReg.Body.String())
	}
	var regResp struct {
		Data struct {
			Token      string `json:"token"`
			Workspaces []struct {
				ID string `json:"id"`
			} `json:"workspaces"`
		} `json:"data"`
	}
	_ = json.Unmarshal(wReg.Body.Bytes(), &regResp)
	userToken := regResp.Data.Token
	if userToken == "" || len(regResp.Data.Workspaces) == 0 {
		t.Fatalf("register missing token/workspace: %s", wReg.Body.String())
	}
	wsID := regResp.Data.Workspaces[0].ID

	// Upload a text file into user's workspace.
	var formBuf bytes.Buffer
	mw := multipart.NewWriter(&formBuf)
	fw, _ := mw.CreateFormFile("file", "notes.txt")
	_, _ = fw.Write([]byte("s3-backed upload body"))
	_ = mw.Close()

	wUp := ut.PerformRequest(h.Engine, http.MethodPost, "/api/v1/uploads",
		&ut.Body{Body: &formBuf, Len: formBuf.Len()},
		ut.Header{Key: "Authorization", Value: "Bearer " + userToken},
		ut.Header{Key: "Content-Type", Value: mw.FormDataContentType()},
		ut.Header{Key: "X-Workspace-ID", Value: wsID},
	)
	if wUp.Code != http.StatusOK {
		t.Fatalf("upload status=%d body=%s", wUp.Code, wUp.Body.String())
	}
	var upResp struct {
		Data struct {
			ID  string `json:"id"`
			URL string `json:"url"`
		} `json:"data"`
	}
	_ = json.Unmarshal(wUp.Body.Bytes(), &upResp)
	if upResp.Data.ID == "" || upResp.Data.URL == "" {
		t.Fatalf("unexpected upload response: %s", wUp.Body.String())
	}

	mu.Lock()
	blobCount := len(objects)
	mu.Unlock()
	if blobCount != 2 {
		t.Fatalf("expected 2 objects in S3 (blob + _meta.json), got %d", blobCount)
	}

	wGet := ut.PerformRequest(h.Engine, http.MethodGet, upResp.Data.URL, nil,
		ut.Header{Key: "Authorization", Value: "Bearer " + userToken},
	)
	if wGet.Code != http.StatusOK || wGet.Body.String() != "s3-backed upload body" {
		t.Fatalf("download status=%d body=%q", wGet.Code, wGet.Body.String())
	}

	// Direct access to _meta.json MUST be rejected (400).
	wMeta := ut.PerformRequest(h.Engine, http.MethodGet, "/api/v1/uploads/"+upResp.Data.ID+"/_meta.json", nil,
		ut.Header{Key: "Authorization", Value: "Bearer " + userToken},
	)
	if wMeta.Code != http.StatusBadRequest {
		t.Fatalf("direct _meta.json fetch expected 400, got %d", wMeta.Code)
	}

	createMDT := func(scopeWS string) string {
		b := `{"daemonId":"pc-s3","workspaceId":"` + scopeWS + `","name":"s3-` + scopeWS + `"}`
		w := ut.PerformRequest(h.Engine, http.MethodPost, "/api/v1/daemon/tokens",
			&ut.Body{Body: strings.NewReader(b), Len: len(b)},
			ut.Header{Key: "Authorization", Value: "Bearer " + userToken},
			ut.Header{Key: "Content-Type", Value: "application/json"},
		)
		var resp struct {
			Data struct {
				PlainToken string `json:"plainToken"`
			} `json:"data"`
		}
		_ = json.Unmarshal(w.Body.Bytes(), &resp)
		if resp.Data.PlainToken == "" {
			t.Fatalf("createMDT(%s) failed: status=%d body=%s", scopeWS, w.Code, w.Body.String())
		}
		return resp.Data.PlainToken
	}

	mdtWrong := createMDT("ws-other")
	wWrong := ut.PerformRequest(h.Engine, http.MethodGet, upResp.Data.URL, nil,
		ut.Header{Key: "Authorization", Value: "Bearer " + mdtWrong},
	)
	if wWrong.Code != http.StatusForbidden {
		t.Fatalf("wrong-workspace mdt_ download expected 403, got %d", wWrong.Code)
	}

	mdtRight := createMDT(wsID)
	wRight := ut.PerformRequest(h.Engine, http.MethodGet, upResp.Data.URL, nil,
		ut.Header{Key: "Authorization", Value: "Bearer " + mdtRight},
	)
	if wRight.Code != http.StatusOK || wRight.Body.String() != "s3-backed upload body" {
		t.Fatalf("matching-workspace mdt_ download expected 200, got %d body=%q", wRight.Code, wRight.Body.String())
	}

	// Uploading a file named "_meta.json" or "._meta.json" must sanitize away from the internal S3 metadata key.
	for _, tricky := range []string{"_meta.json", "._meta.json"} {
		var fb bytes.Buffer
		w2 := multipart.NewWriter(&fb)
		fw2, _ := w2.CreateFormFile("file", tricky)
		_, _ = fw2.Write([]byte("tricky-body-" + tricky))
		_ = w2.Close()

		wT := ut.PerformRequest(h.Engine, http.MethodPost, "/api/v1/uploads",
			&ut.Body{Body: &fb, Len: fb.Len()},
			ut.Header{Key: "Authorization", Value: "Bearer " + userToken},
			ut.Header{Key: "Content-Type", Value: w2.FormDataContentType()},
			ut.Header{Key: "X-Workspace-ID", Value: wsID},
		)
		if wT.Code != http.StatusOK {
			t.Fatalf("upload %s status=%d body=%s", tricky, wT.Code, wT.Body.String())
		}
		var tResp struct {
			Data struct {
				URL string `json:"url"`
			} `json:"data"`
		}
		_ = json.Unmarshal(wT.Body.Bytes(), &tResp)
		if strings.HasSuffix(tResp.Data.URL, "/_meta.json") {
			t.Fatalf("upload %s collided with _meta.json URL: %s", tricky, tResp.Data.URL)
		}
		wDL := ut.PerformRequest(h.Engine, http.MethodGet, tResp.Data.URL, nil,
			ut.Header{Key: "Authorization", Value: "Bearer " + userToken},
		)
		if wDL.Code != http.StatusOK || wDL.Body.String() != "tricky-body-"+tricky {
			t.Fatalf("download sanitized %s status=%d body=%q", tricky, wDL.Code, wDL.Body.String())
		}
	}
}

type expiringPATClient struct {
	*localIMClient
	overrideExpiresAt string
}

func (c *expiringPATClient) ResolvePersonalAccessToken(ctx context.Context, tokenHash string, opts ...callopt.Option) (*im.AuthAccount, error) {
	acct, err := c.localIMClient.ResolvePersonalAccessToken(ctx, tokenHash, opts...)
	if err != nil {
		return nil, err
	}
	if c.overrideExpiresAt != "" {
		exp := c.overrideExpiresAt
		acct.TokenExpiresAt = &exp
	}
	return acct, nil
}

func TestPATCacheClampsTTLToTokenExpiresAt(t *testing.T) {
	secret := []byte("pat-expiry-clamp-secret")
	store := imdao.NewMemoryStore()
	baseClient := &localIMClient{srv: imsvc.New(logic.New(store))}
	now := time.Now().UTC().Truncate(time.Second)
	expAt := now.Add(2 * time.Minute)
	client := &expiringPATClient{
		localIMClient:     baseClient,
		overrideExpiresAt: expAt.Format(time.RFC3339Nano),
	}

	hub := sse.NewEventHub()
	defer hub.Close()
	responder := sse.NewAgentResponder(client, hub)
	defer responder.Shutdown()

	h := server.Default()
	handler := imhandler.New(client, hub, responder, secret)
	tokenCache := cluster.NewMemoryTokenCache()
	curNow := now
	tokenCache.SetNowFunc(func() time.Time { return curNow })
	handler.SetTokenCache(tokenCache)
	router.Register(h, handler, secret)

	// 1. Register user and create a PAT with expiresInDays=1; verify IMService returns TokenExpiresAt.
	regBody := `{"username":"pattester","email":"pat@example.com","password":"Password123!"}`
	wReg := ut.PerformRequest(h.Engine, http.MethodPost, "/api/v1/auth/register",
		&ut.Body{Body: strings.NewReader(regBody), Len: len(regBody)},
		ut.Header{Key: "Content-Type", Value: "application/json"},
	)
	var regResp struct {
		Data struct {
			Token string `json:"token"`
		} `json:"data"`
	}
	_ = json.Unmarshal(wReg.Body.Bytes(), &regResp)

	patBody := `{"name":"short-lived","expiresInDays":1}`
	wPAT := ut.PerformRequest(h.Engine, http.MethodPost, "/api/v1/auth/tokens",
		&ut.Body{Body: strings.NewReader(patBody), Len: len(patBody)},
		ut.Header{Key: "Authorization", Value: "Bearer " + regResp.Data.Token},
		ut.Header{Key: "Content-Type", Value: "application/json"},
	)
	if wPAT.Code != http.StatusOK {
		t.Fatalf("create PAT status=%d body=%s", wPAT.Code, wPAT.Body.String())
	}
	var patResp struct {
		Data struct {
			PlainToken string `json:"plainToken"`
		} `json:"data"`
	}
	_ = json.Unmarshal(wPAT.Body.Bytes(), &patResp)
	patHash := imdao.HashPAT(patResp.Data.PlainToken)

	// Verify base IMService itself populates TokenExpiresAt for a PAT with expiresInDays=1.
	baseAcct, err := baseClient.ResolvePersonalAccessToken(context.Background(), patHash)
	if err != nil || strings.TrimSpace(baseAcct.GetTokenExpiresAt()) == "" {
		t.Fatalf("expected IMService ResolvePersonalAccessToken to populate TokenExpiresAt, got (%+v, %v)", baseAcct, err)
	}

	// 2. Resolve PAT via gateway handler (overrideExpiresAt = now + 2m < 10m AuthCacheTTL).
	uid, err := handler.ResolvePAT(context.Background(), patHash)
	if err != nil || uid == "" {
		t.Fatalf("ResolvePAT failed: uid=%q err=%v", uid, err)
	}
	// At t = now + 1m (before 2m expiry): MUST be a cache HIT.
	curNow = now.Add(1 * time.Minute)
	if cachedUID, hit := tokenCache.GetPAT(context.Background(), patHash); !hit || cachedUID != uid {
		t.Fatalf("expected PAT cache hit at +1m, got (%q, %v)", cachedUID, hit)
	}
	// At t = now + 3m (past 2m PAT expiry, well before 10m AuthCacheTTL): MUST be a cache MISS!
	curNow = now.Add(3 * time.Minute)
	if _, hit := tokenCache.GetPAT(context.Background(), patHash); hit {
		t.Fatalf("PAT cache entry outlived token_expires_at (+3m > +2m expiry)")
	}
}
