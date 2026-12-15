package router_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"testing"

	"chatbot/backend/gateway/dto"
)

func TestListMessagesPageCursorPaginationAndValidation(t *testing.T) {
	addr, _, _, _, _ := startGatewayForGroupPolishTest(t)
	baseURL := "http://" + addr

	doReq := func(method, path, body, token string) (int, struct {
		Code int             `json:"code"`
		Msg  string          `json:"msg"`
		Data json.RawMessage `json:"data"`
	}) {
		var bodyReader io.Reader
		if body != "" {
			bodyReader = bytes.NewBufferString(body)
		}
		req, err := http.NewRequest(method, baseURL+path, bodyReader)
		if err != nil {
			t.Fatalf("new request failed: %v", err)
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Workspace-ID", "ws-default")
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("do request failed: %v", err)
		}
		defer resp.Body.Close()
		raw, _ := io.ReadAll(resp.Body)
		var env struct {
			Code int             `json:"code"`
			Msg  string          `json:"msg"`
			Data json.RawMessage `json:"data"`
		}
		_ = json.Unmarshal(raw, &env)
		return resp.StatusCode, env
	}

	code, loginEnv := doReq(http.MethodPost, "/api/v1/auth/login", `{"identifier":"linshen","password":"password123"}`, "")
	if code != http.StatusOK {
		t.Fatalf("login failed: code=%d msg=%s", code, loginEnv.Msg)
	}
	var loginPayload struct {
		Token string `json:"token"`
	}
	if err := json.Unmarshal(loginEnv.Data, &loginPayload); err != nil {
		t.Fatalf("unmarshal login: %v", err)
	}

	code, grpEnv := doReq(http.MethodPost, "/api/v1/groups", `{"name":"Pagination Test","memberIds":[]}`, loginPayload.Token)
	if code != http.StatusOK {
		t.Fatalf("create group failed: code=%d msg=%s", code, grpEnv.Msg)
	}
	var grp dto.ChatGroup
	if err := json.Unmarshal(grpEnv.Data, &grp); err != nil {
		t.Fatalf("unmarshal group: %v", err)
	}
	for i := 1; i <= 7; i++ {
		payload := fmt.Sprintf(`{"text":"msg-%d","opKey":"page-op-%d"}`, i, i)
		code, env := doReq(http.MethodPost, "/api/v1/groups/"+grp.ID+"/messages", payload, loginPayload.Token)
		if code != http.StatusOK {
			t.Fatalf("send msg %d failed: code=%d msg=%s", i, code, env.Msg)
		}
	}

	// Page 1: newest 3 messages -> seqs [5, 6, 7], hasMore=true, nextBeforeSeq=5
	code, page1Env := doReq(http.MethodGet, "/api/v1/groups/"+grp.ID+"/messages/page?limit=3", "", loginPayload.Token)
	if code != http.StatusOK {
		t.Fatalf("page 1 failed: code=%d msg=%s", code, page1Env.Msg)
	}
	var page1 dto.ChatMessagesPage
	if err := json.Unmarshal(page1Env.Data, &page1); err != nil {
		t.Fatalf("unmarshal page1: %v", err)
	}
	if len(page1.Messages) != 3 || page1.Messages[0].Seq != 5 || page1.Messages[2].Seq != 7 {
		t.Fatalf("page1 unexpected messages: %+v", page1.Messages)
	}
	if !page1.HasMore || page1.NextBeforeSeq == nil || *page1.NextBeforeSeq != 5 {
		t.Fatalf("page1 unexpected cursor: hasMore=%v next=%v", page1.HasMore, page1.NextBeforeSeq)
	}

	// Page 2: beforeSeq=5, limit=3 -> seqs [2, 3, 4], hasMore=true, nextBeforeSeq=2
	code, page2Env := doReq(http.MethodGet, fmt.Sprintf("/api/v1/groups/%s/messages/page?limit=3&beforeSeq=%d", grp.ID, *page1.NextBeforeSeq), "", loginPayload.Token)
	if code != http.StatusOK {
		t.Fatalf("page 2 failed: code=%d msg=%s", code, page2Env.Msg)
	}
	var page2 dto.ChatMessagesPage
	if err := json.Unmarshal(page2Env.Data, &page2); err != nil {
		t.Fatalf("unmarshal page2: %v", err)
	}
	if len(page2.Messages) != 3 || page2.Messages[0].Seq != 2 || page2.Messages[2].Seq != 4 {
		t.Fatalf("page2 unexpected messages: %+v", page2.Messages)
	}
	if !page2.HasMore || page2.NextBeforeSeq == nil || *page2.NextBeforeSeq != 2 {
		t.Fatalf("page2 unexpected cursor: hasMore=%v next=%v", page2.HasMore, page2.NextBeforeSeq)
	}

	// Page 3: beforeSeq=2, limit=3 -> seq [1], hasMore=false, nextBeforeSeq=nil
	code, page3Env := doReq(http.MethodGet, fmt.Sprintf("/api/v1/groups/%s/messages/page?limit=3&beforeSeq=%d", grp.ID, *page2.NextBeforeSeq), "", loginPayload.Token)
	if code != http.StatusOK {
		t.Fatalf("page 3 failed: code=%d msg=%s", code, page3Env.Msg)
	}
	var page3 dto.ChatMessagesPage
	if err := json.Unmarshal(page3Env.Data, &page3); err != nil {
		t.Fatalf("unmarshal page3: %v", err)
	}
	if len(page3.Messages) != 1 || page3.Messages[0].Seq != 1 || page3.HasMore || page3.NextBeforeSeq != nil {
		t.Fatalf("page3 unexpected result: %+v", page3)
	}

	// Invalid params -> 400
	if code, _ := doReq(http.MethodGet, "/api/v1/groups/"+grp.ID+"/messages/page?limit=0", "", loginPayload.Token); code != http.StatusBadRequest {
		t.Fatalf("expected 400 for limit=0, got %d", code)
	}
	if code, _ := doReq(http.MethodGet, "/api/v1/groups/"+grp.ID+"/messages/page?beforeSeq=-1", "", loginPayload.Token); code != http.StatusBadRequest {
		t.Fatalf("expected 400 for beforeSeq=-1, got %d", code)
	}
}
