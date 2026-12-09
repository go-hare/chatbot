package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"chatbot/daemon/pkg/protocol"
)

// APIError captures a non-2xx HTTP response or gateway envelope error.
type APIError struct {
	Status int
	Code   int
	Reason string
	Msg    string
}

func (e *APIError) Error() string {
	if e.Reason != "" && e.Msg != "" {
		return fmt.Sprintf("api error %d (%s): %s", e.Status, e.Reason, e.Msg)
	}
	if e.Msg != "" {
		return fmt.Sprintf("api error %d: %s", e.Status, e.Msg)
	}
	return fmt.Sprintf("api error %d", e.Status)
}

// Client speaks the PaChat gateway REST API (/api/v1/auth/me and /api/v1/daemon/*).
type Client struct {
	baseURL string
	token   string
	http    *http.Client
}

// NewClient constructs a gateway REST client.
func NewClient(baseURL, token string) *Client {
	return &Client{
		baseURL: strings.TrimRight(strings.TrimSpace(baseURL), "/"),
		token:   strings.TrimSpace(token),
		http: &http.Client{
			Timeout: 30 * time.Second,
		},
	}
}

// BaseURL returns the normalized gateway base URL.
func (c *Client) BaseURL() string {
	return c.baseURL
}

// Token returns the configured Bearer token.
func (c *Client) Token() string {
	return c.token
}

// GetAuthMe calls GET /api/v1/auth/me to verify credentials during `pachat-daemon login`.
func (c *Client) GetAuthMe(ctx context.Context) (*protocol.AuthMeResponse, error) {
	var out protocol.AuthMeResponse
	if err := c.doJSON(ctx, http.MethodGet, "/api/v1/auth/me", nil, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// Register calls POST /api/v1/daemon/register.
func (c *Client) Register(ctx context.Context, req protocol.RegisterRequest) (*protocol.RegisterResponse, error) {
	var out protocol.RegisterResponse
	if err := c.doJSON(ctx, http.MethodPost, "/api/v1/daemon/register", req, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// ClaimTask calls POST /api/v1/daemon/tasks/claim (HTTP fallback for WS RPC).
func (c *Client) ClaimTask(ctx context.Context, runtimeID string) (*protocol.DaemonTask, error) {
	var out protocol.ClaimTaskResponse
	if err := c.doJSON(ctx, http.MethodPost, "/api/v1/daemon/tasks/claim", protocol.ClaimTaskRequest{RuntimeID: runtimeID}, &out); err != nil {
		return nil, err
	}
	return out.Task, nil
}

// StartTask calls POST /api/v1/daemon/tasks/:id/start.
func (c *Client) StartTask(ctx context.Context, taskID string, req protocol.TaskStartRequest) error {
	path := fmt.Sprintf("/api/v1/daemon/tasks/%s/start", url.PathEscape(taskID))
	return c.doJSON(ctx, http.MethodPost, path, req, nil)
}

// PostTaskEvents calls POST /api/v1/daemon/tasks/:id/events.
func (c *Client) PostTaskEvents(ctx context.Context, taskID string, events []protocol.TaskEvent) error {
	if len(events) == 0 {
		return nil
	}
	path := fmt.Sprintf("/api/v1/daemon/tasks/%s/events", url.PathEscape(taskID))
	return c.doJSON(ctx, http.MethodPost, path, protocol.TaskEventsRequest{Events: events}, nil)
}

// CompleteTask calls POST /api/v1/daemon/tasks/:id/complete.
func (c *Client) CompleteTask(ctx context.Context, taskID string, req protocol.TaskCompleteRequest) error {
	path := fmt.Sprintf("/api/v1/daemon/tasks/%s/complete", url.PathEscape(taskID))
	return c.doJSON(ctx, http.MethodPost, path, req, nil)
}

// FailTask calls POST /api/v1/daemon/tasks/:id/fail.
func (c *Client) FailTask(ctx context.Context, taskID string, req protocol.TaskFailRequest) error {
	path := fmt.Sprintf("/api/v1/daemon/tasks/%s/fail", url.PathEscape(taskID))
	return c.doJSON(ctx, http.MethodPost, path, req, nil)
}

// SyncAgentSkills calls POST /api/v1/daemon/agents/:id/skills.
func (c *Client) SyncAgentSkills(ctx context.Context, agentID string, skills []protocol.SkillEntry) error {
	path := fmt.Sprintf("/api/v1/daemon/agents/%s/skills", url.PathEscape(agentID))
	return c.doJSON(ctx, http.MethodPost, path, protocol.SyncAgentSkillsRequest{Skills: skills}, nil)
}

func (c *Client) doJSON(ctx context.Context, method, path string, reqBody, respOut any) error {
	var bodyReader io.Reader
	if reqBody != nil {
		raw, err := json.Marshal(reqBody)
		if err != nil {
			return fmt.Errorf("marshal %s %s: %w", method, path, err)
		}
		bodyReader = bytes.NewReader(raw)
	}

	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, bodyReader)
	if err != nil {
		return fmt.Errorf("build request %s %s: %w", method, path, err)
	}
	req.Header.Set("Accept", "application/json")
	if reqBody != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if c.token != "" {
		req.Header.Set("Authorization", "Bearer "+c.token)
	}

	resp, err := c.http.Do(req)
	if err != nil {
		return fmt.Errorf("%s %s: %w", method, path, err)
	}
	defer resp.Body.Close()

	rawResp, err := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
	if err != nil {
		return fmt.Errorf("read %s %s response: %w", method, path, err)
	}

	var env protocol.APIEnvelope[json.RawMessage]
	envParsed := len(rawResp) > 0 && json.Unmarshal(rawResp, &env) == nil && (env.Code != 0 || env.Msg != "" || len(env.Data) > 0)

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		apiErr := &APIError{Status: resp.StatusCode}
		if envParsed {
			apiErr.Code = env.Code
			apiErr.Reason = env.Reason
			apiErr.Msg = env.Msg
		} else {
			apiErr.Msg = strings.TrimSpace(string(rawResp))
		}
		return apiErr
	}

	if envParsed && env.Code >= 400 {
		return &APIError{
			Status: resp.StatusCode,
			Code:   env.Code,
			Reason: env.Reason,
			Msg:    env.Msg,
		}
	}

	if respOut == nil || len(rawResp) == 0 {
		return nil
	}
	if envParsed && len(env.Data) > 0 && string(env.Data) != "null" {
		if err := json.Unmarshal(env.Data, respOut); err != nil {
			return fmt.Errorf("decode %s %s data: %w", method, path, err)
		}
		return nil
	}
	if !envParsed {
		if err := json.Unmarshal(rawResp, respOut); err != nil {
			return fmt.Errorf("decode %s %s body: %w", method, path, err)
		}
	}
	return nil
}
