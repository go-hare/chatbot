package router_test

import (
	"encoding/json"
	"net/http"
	"testing"

	imhandler "chatbot/backend/gateway/handlers/im"
	"chatbot/backend/gateway/router"
	"chatbot/backend/gateway/sse"
	"chatbot/backend/pkg/response"
	"github.com/cloudwego/hertz/pkg/app/server"
	"github.com/cloudwego/hertz/pkg/common/ut"
)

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
}
