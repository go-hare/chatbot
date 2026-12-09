package protocol

import "encoding/json"

// WebSocket event types exchanged between pachat-daemon and the gateway.
const (
	EventDaemonHeartbeat     = "daemon:heartbeat"
	EventDaemonHeartbeatAck  = "daemon:heartbeat_ack"
	EventDaemonTaskAvailable = "daemon:task_available"
	EventDaemonTaskCancel    = "daemon:task_cancel"
	EventDaemonRPCRequest    = "daemon:rpc_request"
	EventDaemonRPCResponse   = "daemon:rpc_response"
)

// TaskEventType values emitted in TaskEvent.Type.
const (
	TaskEventThinking   = "thinking"
	TaskEventText       = "text"
	TaskEventToolUse    = "tool_use"
	TaskEventToolResult = "tool_result"
	TaskEventError      = "error"
)

// WSMessage is the top-level WebSocket frame envelope.
type WSMessage struct {
	Type    string          `json:"type"`
	Payload json.RawMessage `json:"payload"`
}

// HeartbeatPayload is sent periodically by the daemon over WebSocket.
type HeartbeatPayload struct {
	DaemonID   string   `json:"daemonId"`
	RuntimeIDs []string `json:"runtimeIds"`
}

// HeartbeatAckPayload acknowledges a daemon heartbeat from the gateway.
type HeartbeatAckPayload struct {
	DaemonID   string   `json:"daemonId"`
	Status     string   `json:"status"`
	RuntimeIDs []string `json:"runtimeIds"`
}

// TaskAvailablePayload wakes the daemon when a task is ready to be claimed.
type TaskAvailablePayload struct {
	RuntimeID string `json:"runtimeId"`
	TaskID    string `json:"taskId"`
}

// TaskCancelPayload requests cancellation of an in-flight task.
type TaskCancelPayload struct {
	RuntimeID string `json:"runtimeId"`
	TaskID    string `json:"taskId"`
}

// RPCRequestPayload invokes a multiplexed gateway RPC over WebSocket (e.g. "tasks.claim").
type RPCRequestPayload struct {
	RequestID string          `json:"requestId"`
	Method    string          `json:"method"`
	Body      json.RawMessage `json:"body"`
}

// RPCResponsePayload carries the gateway's reply to an RPCRequestPayload.
type RPCResponsePayload struct {
	RequestID string          `json:"requestId"`
	Status    int             `json:"status"`
	Body      json.RawMessage `json:"body,omitempty"`
	Error     string          `json:"error,omitempty"`
}

// SkillEntry describes a local skill discovered under a provider, universal, or plugin root.
type SkillEntry struct {
	Key         string `json:"key"`
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	Root        string `json:"root"`
	Plugin      string `json:"plugin,omitempty"`
	SourcePath  string `json:"sourcePath,omitempty"`
	Enabled     bool   `json:"enabled"`
}

// RegisterAgentEntry describes a locally probed CLI agent to register with the server.
type RegisterAgentEntry struct {
	Platform       string       `json:"platform"`
	Name           string       `json:"name,omitempty"`
	Version        string       `json:"version,omitempty"`
	ExecutablePath string       `json:"executablePath,omitempty"`
	Skills         []SkillEntry `json:"skills,omitempty"`
}

// RegisterRequest is posted to POST /api/v1/daemon/register.
type RegisterRequest struct {
	DaemonID      string               `json:"daemonId"`
	Hostname      string               `json:"hostname,omitempty"`
	OS            string               `json:"os,omitempty"`
	Arch          string               `json:"arch,omitempty"`
	DaemonVersion string               `json:"daemonVersion,omitempty"`
	Workdir       string               `json:"workdir,omitempty"`
	Agents        []RegisterAgentEntry `json:"agents"`
}

// RegisteredRuntime maps a locally probed platform to server-assigned runtime and agent IDs.
type RegisteredRuntime struct {
	RuntimeID string `json:"runtimeId"`
	AgentID   string `json:"agentId"`
	Platform  string `json:"platform"`
	Name      string `json:"name,omitempty"`
}

// RegisterResponse is returned by POST /api/v1/daemon/register.
type RegisterResponse struct {
	DaemonID string              `json:"daemonId"`
	Runtimes []RegisteredRuntime `json:"runtimes"`
}

// HistoryMessage represents a prior IM message included for chat context.
type HistoryMessage struct {
	SenderName string `json:"senderName"`
	SenderKind string `json:"senderKind"`
	Text       string `json:"text"`
}

// TaskAgentConfig carries per-agent runtime settings attached to a claimed task.
type TaskAgentConfig struct {
	Instructions  string            `json:"instructions,omitempty"`
	Model         string            `json:"model,omitempty"`
	ThinkingLevel string            `json:"thinkingLevel,omitempty"`
	MCPConfigJSON string            `json:"mcpConfigJson,omitempty"`
	CustomArgs    []string          `json:"customArgs,omitempty"`
	CustomEnv     map[string]string `json:"customEnv,omitempty"`
}

// DaemonTask is a single execution unit claimed by the daemon.
type DaemonTask struct {
	TaskID      string           `json:"taskId"`
	RuntimeID   string           `json:"runtimeId"`
	AgentID     string           `json:"agentId"`
	Platform    string           `json:"platform"`
	WorkspaceID string           `json:"workspaceId"`
	GroupID     string           `json:"groupId"`
	GroupName   string           `json:"groupName,omitempty"`
	GroupTopic  string           `json:"groupTopic,omitempty"`
	MessageID   string           `json:"messageId"`
	Prompt      string           `json:"prompt"`
	SessionKey  string           `json:"sessionKey,omitempty"`
	IsOwnerTurn bool             `json:"isOwnerTurn"`
	SenderName  string           `json:"senderName,omitempty"`
	History     []HistoryMessage `json:"history,omitempty"`
	AgentConfig TaskAgentConfig  `json:"agentConfig"`
}

// TaskEvent is a streaming progress event posted to POST /api/v1/daemon/tasks/:id/events.
type TaskEvent struct {
	Seq     int            `json:"seq"`
	Type    string         `json:"type"`
	Content string         `json:"content,omitempty"`
	CallID  string         `json:"callId,omitempty"`
	Tool    string         `json:"tool,omitempty"`
	Input   map[string]any `json:"input,omitempty"`
	Output  string         `json:"output,omitempty"`
	IsError bool           `json:"isError,omitempty"`
}

// ClaimTasksRequest is sent via WS RPC ("tasks.claim") or POST /api/v1/daemon/tasks/claim.
type ClaimTasksRequest struct {
	DaemonID   string   `json:"daemonId"`
	RuntimeIDs []string `json:"runtimeIds"`
	MaxTasks   int      `json:"maxTasks,omitempty"`
}

// ClaimTasksResponse carries the batch of tasks assigned to the daemon.
type ClaimTasksResponse struct {
	Tasks []DaemonTask `json:"tasks"`
}

// TaskStartRequest is posted to POST /api/v1/daemon/tasks/:id/start.
type TaskStartRequest struct {
	DaemonID  string `json:"daemonId"`
	RuntimeID string `json:"runtimeId,omitempty"`
}

// TaskEventsRequest is posted to POST /api/v1/daemon/tasks/:id/events.
type TaskEventsRequest struct {
	Events []TaskEvent `json:"events"`
}

// TokenUsageEntry summarizes token usage for one model.
type TokenUsageEntry struct {
	InputTokens      int64 `json:"inputTokens"`
	OutputTokens     int64 `json:"outputTokens"`
	CacheReadTokens  int64 `json:"cacheReadTokens,omitempty"`
	CacheWriteTokens int64 `json:"cacheWriteTokens,omitempty"`
}

// TaskCompleteRequest is posted to POST /api/v1/daemon/tasks/:id/complete.
type TaskCompleteRequest struct {
	Output     string                     `json:"output"`
	Reasoning  string                     `json:"reasoning,omitempty"`
	SessionID  string                     `json:"sessionId,omitempty"`
	DurationMs int64                      `json:"durationMs,omitempty"`
	Usage      map[string]TokenUsageEntry `json:"usage,omitempty"`
}

// TaskFailRequest is posted to POST /api/v1/daemon/tasks/:id/fail.
type TaskFailRequest struct {
	Error         string `json:"error"`
	FailureReason string `json:"failureReason,omitempty"`
	Cancelled     bool   `json:"cancelled,omitempty"`
	SessionID     string `json:"sessionId,omitempty"`
	DurationMs    int64  `json:"durationMs,omitempty"`
}

// SyncAgentSkillsRequest is posted to POST /api/v1/daemon/agents/:id/skills.
type SyncAgentSkillsRequest struct {
	Skills []SkillEntry `json:"skills"`
}

// AuthUser mirrors gateway dto.HumanSender fields used by `pachat-daemon login`.
type AuthUser struct {
	Kind string `json:"kind"`
	ID   string `json:"id"`
	Name string `json:"name"`
}

// AuthAccount mirrors gateway dto.AuthAccount returned by GET /api/v1/auth/me.
type AuthAccount struct {
	UserID   string   `json:"userId"`
	Username string   `json:"username"`
	Email    string   `json:"email"`
	User     AuthUser `json:"user"`
}

// AuthMeResponse is the data payload returned by GET /api/v1/auth/me.
type AuthMeResponse struct {
	Account AuthAccount `json:"account"`
}

// APIEnvelope is the standard gateway REST JSON response wrapper.
type APIEnvelope[T any] struct {
	Code   int    `json:"code"`
	Msg    string `json:"msg"`
	Reason string `json:"reason,omitempty"`
	Data   T      `json:"data,omitempty"`
}
