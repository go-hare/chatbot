package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path"
	"strings"
	"time"

	"chatbot/daemon/pkg/protocol"
)

const (
	attachmentUploadsPrefix = "/api/v1/uploads/"
	maxAttachmentSizeBytes  = 20 << 20 // 20 MiB
)

// APIError captures a non-2xx HTTP response or gateway envelope error.
type APIError struct {
	Status int
	Code   int
	Reason string
	Msg    string
}

// EffectiveStatus returns the effective HTTP status code for this error,
// preferring a non-2xx HTTP status and falling back to an envelope-level
// 4xx/5xx error code returned inside an HTTP 200 JSON body.
func (e *APIError) EffectiveStatus() int {
	if e == nil {
		return 0
	}
	if e.Status >= 400 {
		return e.Status
	}
	if e.Code >= 400 && e.Code < 600 {
		return e.Code
	}
	return e.Status
}

func (e *APIError) Error() string {
	status := e.EffectiveStatus()
	if e.Reason != "" && e.Msg != "" {
		return fmt.Sprintf("api error %d (%s): %s", status, e.Reason, e.Msg)
	}
	if e.Msg != "" {
		return fmt.Sprintf("api error %d: %s", status, e.Msg)
	}
	return fmt.Sprintf("api error %d", status)
}

type responseDecodeError struct {
	err error
}

func (e *responseDecodeError) Error() string { return e.err.Error() }
func (e *responseDecodeError) Unwrap() error { return e.err }

// TaskStatusResponse captures the gateway task status returned by
// GET /api/v1/daemon/tasks/{taskID}/status.
type TaskStatusResponse struct {
	TaskID    string `json:"taskId"`
	Status    string `json:"status"`
	Cancelled bool   `json:"cancelled,omitempty"`
	Terminal  bool   `json:"terminal,omitempty"`
}

// Client speaks the ChatBot gateway REST API (/api/v1/auth/me and /api/v1/daemon/*).
type Client struct {
	baseURL      string
	token        string
	http         *http.Client
	downloadHTTP *http.Client
}

// NewClient constructs a gateway REST client with a dedicated HTTP/2-hardened
// transport and a separate download client bounded by caller context rather
// than a fixed 30s timeout.
func NewClient(baseURL, token string) *Client {
	transport := newDaemonHTTPTransport()
	return &Client{
		baseURL: strings.TrimRight(strings.TrimSpace(baseURL), "/"),
		token:   strings.TrimSpace(token),
		http: &http.Client{
			Timeout:   30 * time.Second,
			Transport: transport,
		},
		downloadHTTP: &http.Client{
			Transport: transport,
		},
	}
}

// CloseIdleConnections drops pooled idle HTTP connections after transport errors
// so stale keep-alive sockets cannot delay recovery.
func (c *Client) CloseIdleConnections() {
	if c == nil {
		return
	}
	if c.http != nil {
		c.http.CloseIdleConnections()
	}
	if c.downloadHTTP != nil {
		c.downloadHTTP.CloseIdleConnections()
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

// WithToken returns a shallow copy of Client authenticated with token (for per-task `mtt_` tokens).
// If token is empty, c is returned unchanged.
func (c *Client) WithToken(token string) *Client {
	if c == nil {
		return nil
	}
	trimmed := strings.TrimSpace(token)
	if trimmed == "" || trimmed == c.token {
		return c
	}
	return &Client{
		baseURL:      c.baseURL,
		token:        trimmed,
		http:         c.http,
		downloadHTTP: c.downloadHTTP,
	}
}

// GetAuthMe calls GET /api/v1/auth/me to verify credentials during `chatbot-daemon login`.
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

// Deregister calls POST /api/v1/daemon/deregister during clean shutdown so the gateway
// immediately marks runtimes offline in Postgres and Redis.
func (c *Client) Deregister(ctx context.Context, daemonID string, runtimeIDs []string) error {
	return c.doJSON(ctx, http.MethodPost, "/api/v1/daemon/deregister", protocol.DeregisterRequest{
		DaemonID:   strings.TrimSpace(daemonID),
		RuntimeIDs: runtimeIDs,
	}, nil)
}

// ClaimTask calls POST /api/v1/daemon/tasks/claim (HTTP fallback for WS RPC).
func (c *Client) ClaimTask(ctx context.Context, runtimeID string) (*protocol.DaemonTask, error) {
	tasks, err := c.ClaimTasksBatch(ctx, protocol.ClaimTaskRequest{RuntimeID: runtimeID, RuntimeIDs: []string{runtimeID}, MaxTasks: 1})
	if err != nil || len(tasks) == 0 {
		return nil, err
	}
	t := tasks[0]
	return &t, nil
}

// ClaimTasksBatch calls POST /api/v1/daemon/tasks/claim with batch runtimeIds and optional held_task_ids recovery.
func (c *Client) ClaimTasksBatch(ctx context.Context, req protocol.ClaimTaskRequest) ([]protocol.DaemonTask, error) {
	var out protocol.ClaimTaskResponse
	if err := c.doJSON(ctx, http.MethodPost, "/api/v1/daemon/tasks/claim", req, &out); err != nil {
		return nil, err
	}
	if len(out.Tasks) > 0 {
		return out.Tasks, nil
	}
	if out.Task != nil {
		return []protocol.DaemonTask{*out.Task}, nil
	}
	return nil, nil
}

// ExtendTaskPrepareLease calls POST /api/v1/daemon/tasks/:id/prepare-lease while staging
// workdir/attachments/KB before StartTask.
func (c *Client) ExtendTaskPrepareLease(ctx context.Context, taskID string) error {
	path := fmt.Sprintf("/api/v1/daemon/tasks/%s/prepare-lease", url.PathEscape(taskID))
	return c.doJSON(ctx, http.MethodPost, path, map[string]any{}, nil)
}

// PinTaskSession calls POST /api/v1/daemon/tasks/:id/session as soon as the CLI emits a session ID.
func (c *Client) PinTaskSession(ctx context.Context, taskID, sessionID string) error {
	path := fmt.Sprintf("/api/v1/daemon/tasks/%s/session", url.PathEscape(taskID))
	return c.doJSON(ctx, http.MethodPost, path, protocol.PinTaskSessionRequest{SessionID: sessionID}, nil)
}

// StartTask calls POST /api/v1/daemon/tasks/:id/start with short transient retry.
func (c *Client) StartTask(ctx context.Context, taskID string, req protocol.TaskStartRequest) error {
	path := fmt.Sprintf("/api/v1/daemon/tasks/%s/start", url.PathEscape(taskID))
	return c.doJSONWithRetry(ctx, http.MethodPost, path, req, nil, []time.Duration{500 * time.Millisecond, time.Second})
}

func isAPIStatusError(err error, status int) bool {
	var apiErr *APIError
	return errors.As(err, &apiErr) && apiErr.EffectiveStatus() == status
}

func isExplicitTaskNotFoundAPIError(err error) bool {
	var apiErr *APIError
	if !errors.As(err, &apiErr) || apiErr.EffectiveStatus() != http.StatusNotFound {
		return false
	}
	reason := strings.ToUpper(strings.TrimSpace(apiErr.Reason))
	msgLower := strings.ToLower(strings.TrimSpace(apiErr.Msg))
	if strings.Contains(msgLower, "route not found") || strings.Contains(apiErr.Msg, "路由不存在") {
		return false
	}
	return reason == "TASK_NOT_FOUND" || strings.Contains(msgLower, "task not found") || strings.Contains(apiErr.Msg, "任务不存在")
}

func isRouteNotFoundAPIError(err error) bool {
	var apiErr *APIError
	if !errors.As(err, &apiErr) || apiErr.EffectiveStatus() != http.StatusNotFound {
		return false
	}
	return !isExplicitTaskNotFoundAPIError(err)
}

// GetTaskStatus calls GET /api/v1/daemon/tasks/{taskID}/status to reconcile
// whether an active task was cancelled while WebSocket was disconnected.
// Older gateways lacking this endpoint return 404 route-not-found, which is
// ignored gracefully by returning (nil, nil).
func (c *Client) GetTaskStatus(ctx context.Context, taskID string) (*TaskStatusResponse, error) {
	tid := strings.TrimSpace(taskID)
	if tid == "" {
		return nil, errors.New("taskID is required")
	}
	endpoint := fmt.Sprintf("/api/v1/daemon/tasks/%s/status", url.PathEscape(tid))
	var out TaskStatusResponse
	if err := c.doJSON(ctx, http.MethodGet, endpoint, nil, &out); err != nil {
		if isRouteNotFoundAPIError(err) {
			return nil, nil
		}
		return nil, err
	}
	return &out, nil
}

// PostTaskEvents calls POST /api/v1/daemon/tasks/:id/events.
func (c *Client) PostTaskEvents(ctx context.Context, taskID string, events []protocol.TaskEvent) error {
	if len(events) == 0 {
		return nil
	}
	path := fmt.Sprintf("/api/v1/daemon/tasks/%s/events", url.PathEscape(taskID))
	return c.doJSON(ctx, http.MethodPost, path, protocol.TaskEventsRequest{Events: events}, nil)
}

// ClaimTaskSupplements calls POST /api/v1/daemon/tasks/:id/supplements/claim.
func (c *Client) ClaimTaskSupplements(ctx context.Context, taskID string) ([]protocol.TaskSupplement, error) {
	path := fmt.Sprintf("/api/v1/daemon/tasks/%s/supplements/claim", url.PathEscape(taskID))
	var out protocol.ClaimSupplementsResponse
	if err := c.doJSON(ctx, http.MethodPost, path, map[string]any{}, &out); err != nil {
		return nil, err
	}
	return out.Supplements, nil
}

// defaultTerminalRetrySchedule mirrors team's bounded exponential backoff for
// terminal task callbacks (CompleteTask / FailTask): 1 initial + 5 retries
// totalling ~124s so transient network/proxy/gateway restarts never drop results.
var defaultTerminalRetrySchedule = []time.Duration{
	4 * time.Second,
	8 * time.Second,
	16 * time.Second,
	32 * time.Second,
	64 * time.Second,
}

func isTransientTerminalError(ctx context.Context, err error) bool {
	if err == nil {
		return false
	}
	// Stop retrying only when the caller's overall context (e.g. 150s budget) is done,
	// NOT when a single attempt hits http.Client.Timeout (which wraps context.DeadlineExceeded).
	if ctx != nil && ctx.Err() != nil {
		return false
	}
	var decErr *responseDecodeError
	if errors.As(err, &decErr) {
		return false
	}
	var apiErr *APIError
	if errors.As(err, &apiErr) {
		status := apiErr.EffectiveStatus()
		if status == http.StatusRequestTimeout || status == http.StatusTooManyRequests {
			return true
		}
		return status >= 500
	}
	return true
}

func (c *Client) doJSONWithRetry(ctx context.Context, method, path string, reqBody, respOut any, schedule []time.Duration) error {
	lastErr := c.doJSON(ctx, method, path, reqBody, respOut)
	if lastErr == nil || !isTransientTerminalError(ctx, lastErr) {
		return lastErr
	}
	for _, wait := range schedule {
		timer := time.NewTimer(wait)
		select {
		case <-ctx.Done():
			timer.Stop()
			if lastErr != nil {
				return lastErr
			}
			return ctx.Err()
		case <-timer.C:
		}
		lastErr = c.doJSON(ctx, method, path, reqBody, respOut)
		if lastErr == nil || !isTransientTerminalError(ctx, lastErr) {
			return lastErr
		}
	}
	return lastErr
}

// SendCompleteTaskOnce performs a single POST /api/v1/daemon/tasks/:id/complete attempt
// (used by the disk-backed terminal report replay loop which owns outer backoff).
func (c *Client) SendCompleteTaskOnce(ctx context.Context, taskID string, req protocol.TaskCompleteRequest) error {
	path := fmt.Sprintf("/api/v1/daemon/tasks/%s/complete", url.PathEscape(taskID))
	return c.doJSON(ctx, http.MethodPost, path, req, nil)
}

// SendFailTaskOnce performs a single POST /api/v1/daemon/tasks/:id/fail attempt
// (used by the disk-backed terminal report replay loop which owns outer backoff).
func (c *Client) SendFailTaskOnce(ctx context.Context, taskID string, req protocol.TaskFailRequest) error {
	path := fmt.Sprintf("/api/v1/daemon/tasks/%s/fail", url.PathEscape(taskID))
	return c.doJSON(ctx, http.MethodPost, path, req, nil)
}

// CompleteTask calls POST /api/v1/daemon/tasks/:id/complete with bounded
// exponential backoff on transient failures.
func (c *Client) CompleteTask(ctx context.Context, taskID string, req protocol.TaskCompleteRequest) error {
	path := fmt.Sprintf("/api/v1/daemon/tasks/%s/complete", url.PathEscape(taskID))
	return c.doJSONWithRetry(ctx, http.MethodPost, path, req, nil, defaultTerminalRetrySchedule)
}

// FailTask calls POST /api/v1/daemon/tasks/:id/fail with bounded exponential
// backoff on transient failures.
func (c *Client) FailTask(ctx context.Context, taskID string, req protocol.TaskFailRequest) error {
	path := fmt.Sprintf("/api/v1/daemon/tasks/%s/fail", url.PathEscape(taskID))
	return c.doJSONWithRetry(ctx, http.MethodPost, path, req, nil, defaultTerminalRetrySchedule)
}

// SyncAgentSkills calls POST /api/v1/daemon/agents/:id/skills.
func (c *Client) SyncAgentSkills(ctx context.Context, agentID string, skills []protocol.SkillEntry) error {
	path := fmt.Sprintf("/api/v1/daemon/agents/%s/skills", url.PathEscape(agentID))
	return c.doJSON(ctx, http.MethodPost, path, protocol.SyncAgentSkillsRequest{Skills: skills}, nil)
}

// ListGroupSchedules calls GET /api/v1/groups/{groupID}/schedules.
func (c *Client) ListGroupSchedules(ctx context.Context, groupID string) ([]protocol.ScheduledJob, error) {
	gid := strings.TrimSpace(groupID)
	if gid == "" {
		return nil, errors.New("groupID is required")
	}
	var out protocol.ListGroupSchedulesResponse
	endpoint := fmt.Sprintf("/api/v1/groups/%s/schedules", url.PathEscape(gid))
	if err := c.doJSON(ctx, http.MethodGet, endpoint, nil, &out); err != nil {
		return nil, err
	}
	if out.Jobs == nil {
		return []protocol.ScheduledJob{}, nil
	}
	return out.Jobs, nil
}

// CreateGroupSchedule calls POST /api/v1/groups/{groupID}/schedules.
func (c *Client) CreateGroupSchedule(ctx context.Context, groupID string, req protocol.CreateScheduledJobRequest) (*protocol.ScheduledJob, error) {
	gid := strings.TrimSpace(groupID)
	if gid == "" {
		return nil, errors.New("groupID is required")
	}
	var raw json.RawMessage
	endpoint := fmt.Sprintf("/api/v1/groups/%s/schedules", url.PathEscape(gid))
	if err := c.doJSON(ctx, http.MethodPost, endpoint, req, &raw); err != nil {
		return nil, err
	}
	return decodeScheduledJobPayload(raw)
}

// UpdateGroupSchedule calls PATCH /api/v1/groups/{groupID}/schedules/{jobID}.
func (c *Client) UpdateGroupSchedule(ctx context.Context, groupID, jobID string, req protocol.UpdateScheduledJobRequest) (*protocol.ScheduledJob, error) {
	gid := strings.TrimSpace(groupID)
	if gid == "" {
		return nil, errors.New("groupID is required")
	}
	jid := strings.TrimSpace(jobID)
	if jid == "" {
		return nil, errors.New("jobID is required")
	}
	var raw json.RawMessage
	endpoint := fmt.Sprintf("/api/v1/groups/%s/schedules/%s", url.PathEscape(gid), url.PathEscape(jid))
	if err := c.doJSON(ctx, http.MethodPatch, endpoint, req, &raw); err != nil {
		return nil, err
	}
	return decodeScheduledJobPayload(raw)
}

// DeleteGroupSchedule calls DELETE /api/v1/groups/{groupID}/schedules/{jobID}.
func (c *Client) DeleteGroupSchedule(ctx context.Context, groupID, jobID string) error {
	gid := strings.TrimSpace(groupID)
	if gid == "" {
		return errors.New("groupID is required")
	}
	jid := strings.TrimSpace(jobID)
	if jid == "" {
		return errors.New("jobID is required")
	}
	endpoint := fmt.Sprintf("/api/v1/groups/%s/schedules/%s", url.PathEscape(gid), url.PathEscape(jid))
	return c.doJSON(ctx, http.MethodDelete, endpoint, nil, nil)
}

func decodeScheduledJobPayload(raw json.RawMessage) (*protocol.ScheduledJob, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return &protocol.ScheduledJob{}, nil
	}
	var wrapped struct {
		Job *protocol.ScheduledJob `json:"job"`
	}
	if err := json.Unmarshal(trimmed, &wrapped); err == nil && wrapped.Job != nil {
		return wrapped.Job, nil
	}
	var job protocol.ScheduledJob
	if err := json.Unmarshal(trimmed, &job); err != nil {
		return nil, fmt.Errorf("decode scheduled job: %w", err)
	}
	return &job, nil
}

// DownloadAttachment safely downloads an uploaded attachment from the gateway
// into destPath (mode 0600), enforcing same-origin /api/v1/uploads/ SSRF bounds
// and a 20 MiB response cap. Partial files are removed on any error.
func (c *Client) DownloadAttachment(ctx context.Context, rawURL, destPath string) error {
	targetURL, err := resolveAttachmentDownloadURL(c.baseURL, rawURL)
	if err != nil {
		return err
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		return fmt.Errorf("build attachment request: %w", err)
	}
	if c.token != "" {
		req.Header.Set("Authorization", "Bearer "+c.token)
	}

	var downloadClient http.Client
	if c.downloadHTTP != nil {
		downloadClient = *c.downloadHTTP
	} else if c.http != nil {
		downloadClient = *c.http
		downloadClient.Timeout = 0
	}
	downloadClient.CheckRedirect = func(r *http.Request, via []*http.Request) error {
		if len(via) >= 3 {
			return errors.New("too many redirects downloading attachment")
		}
		if _, err := resolveAttachmentDownloadURL(c.baseURL, r.URL.String()); err != nil {
			return fmt.Errorf("blocked attachment redirect: %w", err)
		}
		if c.token != "" {
			r.Header.Set("Authorization", "Bearer "+c.token)
		}
		return nil
	}

	resp, err := downloadClient.Do(req)
	if err != nil {
		if ctx.Err() == nil {
			c.CloseIdleConnections()
		}
		return fmt.Errorf("download attachment %s: %w", rawURL, err)
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msgBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return &APIError{
			Status: resp.StatusCode,
			Msg:    strings.TrimSpace(string(msgBytes)),
		}
	}

	f, err := os.OpenFile(destPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return fmt.Errorf("create attachment file %s: %w", destPath, err)
	}

	success := false
	defer func() {
		if !success {
			_ = f.Close()
			_ = os.Remove(destPath)
		}
	}()

	written, err := io.Copy(f, io.LimitReader(resp.Body, maxAttachmentSizeBytes+1))
	if err != nil {
		return fmt.Errorf("write attachment %s: %w", rawURL, err)
	}
	if written > maxAttachmentSizeBytes {
		return fmt.Errorf("attachment %s exceeds maximum size of %d bytes", rawURL, maxAttachmentSizeBytes)
	}
	if err := f.Close(); err != nil {
		return fmt.Errorf("close attachment file %s: %w", destPath, err)
	}
	success = true
	return nil
}

func resolveAttachmentDownloadURL(baseURL, rawURL string) (string, error) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return "", errors.New("attachment URL is empty")
	}
	if strings.ContainsAny(trimmed, "\\\r\n\x00") {
		return "", fmt.Errorf("attachment URL contains invalid characters: %q", rawURL)
	}
	lowerRaw := strings.ToLower(trimmed)
	if strings.Contains(lowerRaw, "%2f") || strings.Contains(lowerRaw, "%5c") {
		return "", fmt.Errorf("attachment URL contains encoded path separator: %q", rawURL)
	}
	if strings.HasPrefix(trimmed, "//") {
		return "", fmt.Errorf("scheme-relative attachment URL rejected: %q", rawURL)
	}

	parsed, err := url.Parse(trimmed)
	if err != nil {
		return "", fmt.Errorf("parse attachment URL %q: %w", rawURL, err)
	}
	if parsed.User != nil {
		return "", fmt.Errorf("attachment URL with userinfo rejected: %q", rawURL)
	}

	baseParsed, err := url.Parse(strings.TrimSpace(baseURL))
	if err != nil || baseParsed.Scheme == "" || baseParsed.Host == "" {
		return "", fmt.Errorf("invalid client base URL %q", baseURL)
	}
	basePath := strings.TrimRight(baseParsed.Path, "/")
	escapedBasePath := strings.TrimRight(baseParsed.EscapedPath(), "/")

	var relPath string
	var relEscapedPath string
	if parsed.Scheme != "" || parsed.Host != "" {
		if !strings.EqualFold(parsed.Scheme, baseParsed.Scheme) || !strings.EqualFold(parsed.Host, baseParsed.Host) {
			return "", fmt.Errorf("external attachment URL rejected: %q", rawURL)
		}
		if basePath != "" {
			if !strings.HasPrefix(parsed.Path, basePath+"/") {
				return "", fmt.Errorf("attachment URL outside base path rejected: %q", rawURL)
			}
			relPath = strings.TrimPrefix(parsed.Path, basePath)
			relEscapedPath = strings.TrimPrefix(parsed.EscapedPath(), escapedBasePath)
		} else {
			relPath = parsed.Path
			relEscapedPath = parsed.EscapedPath()
		}
	} else {
		relPath = parsed.Path
		relEscapedPath = parsed.EscapedPath()
	}

	if !strings.HasPrefix(relPath, attachmentUploadsPrefix) || len(relPath) <= len(attachmentUploadsPrefix) {
		return "", fmt.Errorf("attachment URL path must start with %s: %q", attachmentUploadsPrefix, rawURL)
	}
	if strings.Contains(relPath, "..") || strings.Contains(relEscapedPath, "..") {
		return "", fmt.Errorf("attachment URL path traversal rejected: %q", rawURL)
	}
	for _, seg := range strings.Split(relPath, "/") {
		if seg == "." || seg == ".." {
			return "", fmt.Errorf("attachment URL path traversal rejected: %q", rawURL)
		}
	}
	if cleaned := path.Clean(relPath); cleaned != relPath || !strings.HasPrefix(cleaned, attachmentUploadsPrefix) {
		return "", fmt.Errorf("non-canonical attachment URL path rejected: %q", rawURL)
	}

	target := strings.TrimRight(baseURL, "/") + relEscapedPath
	if parsed.RawQuery != "" {
		target += "?" + parsed.RawQuery
	}
	return target, nil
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
		if ctx.Err() == nil {
			c.CloseIdleConnections()
		}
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
			return &responseDecodeError{err: fmt.Errorf("decode %s %s data: %w", method, path, err)}
		}
		return nil
	}
	if !envParsed {
		if err := json.Unmarshal(rawResp, respOut); err != nil {
			return &responseDecodeError{err: fmt.Errorf("decode %s %s body: %w", method, path, err)}
		}
	}
	return nil
}
