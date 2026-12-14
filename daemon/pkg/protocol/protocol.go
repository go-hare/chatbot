package protocol

import "encoding/json"

// WebSocket event types exchanged between chatbot-daemon and the gateway.
const (
	EventDaemonHeartbeat               = "daemon:heartbeat"
	EventDaemonHeartbeatAck            = "daemon:heartbeat_ack"
	EventDaemonTaskAvailable           = "daemon:task_available"
	EventDaemonTaskCancel              = "daemon:task_cancel"
	EventDaemonTaskSupplementAvailable = "daemon:task_supplement_available"
	EventDaemonRPCRequest              = "daemon:rpc_request"
	EventDaemonRPCResponse             = "daemon:rpc_response"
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

// TaskSupplementAvailablePayload wakes a running task when mid-flight instructions are appended.
type TaskSupplementAvailablePayload struct {
	RuntimeID    string `json:"runtimeId"`
	TaskID       string `json:"taskId"`
	SupplementID string `json:"supplementId"`
}

// TaskSupplement represents a mid-flight follow-up instruction claimed by the daemon.
type TaskSupplement struct {
	ID         string `json:"id"`
	TaskID     string `json:"taskId"`
	SenderName string `json:"senderName"`
	Prompt     string `json:"prompt"`
	CreatedAt  string `json:"createdAt"`
}

// ClaimSupplementsResponse is returned by POST /api/v1/daemon/tasks/:id/supplements/claim.
type ClaimSupplementsResponse struct {
	Supplements []TaskSupplement `json:"supplements"`
}

// RPCRequestPayload invokes a multiplexed gateway RPC over WebSocket (e.g. "tasks.claim").
type RPCRequestPayload struct {
	RequestID string          `json:"requestId"`
	Method    string          `json:"method"`
	TimeoutMs int             `json:"timeoutMs,omitempty"`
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
	Platform   string       `json:"platform"`
	Name       string       `json:"name,omitempty"`
	CLIPath    string       `json:"cliPath,omitempty"`
	CLIVersion string       `json:"cliVersion,omitempty"`
	Workdir    string       `json:"workdir,omitempty"`
	Skills     []SkillEntry `json:"skills,omitempty"`
}

// RegisterRequest is posted to POST /api/v1/daemon/register.
type RegisterRequest struct {
	DaemonID               string               `json:"daemonId"`
	BootID                 string               `json:"bootId,omitempty"`
	Hostname               string               `json:"hostname,omitempty"`
	Version                string               `json:"version,omitempty"`
	Capabilities           []string             `json:"capabilities,omitempty"`
	PendingTerminalTaskIDs []string             `json:"pendingTerminalTaskIds,omitempty"`
	Agents                 []RegisterAgentEntry `json:"agents"`
}

// DeregisterRequest is posted to POST /api/v1/daemon/deregister during graceful daemon shutdown.
type DeregisterRequest struct {
	DaemonID   string   `json:"daemonId,omitempty"`
	RuntimeIDs []string `json:"runtimeIds,omitempty"`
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
	Instructions       string            `json:"instructions,omitempty"`
	Model              string            `json:"model,omitempty"`
	ThinkingLevel      string            `json:"thinkingLevel,omitempty"`
	MCPConfigJSON      string            `json:"mcpConfigJson,omitempty"`
	CustomArgs         []string          `json:"customArgs,omitempty"`
	CustomEnv          map[string]string `json:"customEnv,omitempty"`
	MaxConcurrentTasks int               `json:"maxConcurrentTasks,omitempty"`
}

// TaskAttachment describes an uploaded chat attachment associated with a DaemonTask.
type TaskAttachment struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	MimeType string `json:"mimeType"`
	Size     int64  `json:"size"`
	URL      string `json:"url"`
	Width    int32  `json:"width,omitempty"`
	Height   int32  `json:"height,omitempty"`
}

// TaskKnowledgeFile describes a group knowledge base file attached to a DaemonTask.
type TaskKnowledgeFile struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	MimeType    string `json:"mimeType,omitempty"`
	Size        int64  `json:"size,omitempty"`
	URL         string `json:"url,omitempty"`
	AddedByName string `json:"addedByName,omitempty"`
}

// DaemonTask is a single execution unit claimed by the daemon.
type DaemonTask struct {
	TaskID         string              `json:"taskId"`
	RuntimeID      string              `json:"runtimeId"`
	AgentID        string              `json:"agentId"`
	Platform       string              `json:"platform"`
	WorkspaceID    string              `json:"workspaceId"`
	GroupID        string              `json:"groupId"`
	GroupName      string              `json:"groupName,omitempty"`
	GroupTopic     string              `json:"groupTopic,omitempty"`
	GroupRules     string              `json:"groupRules,omitempty"`
	MessageID      string              `json:"messageId"`
	Prompt         string              `json:"prompt"`
	Workdir        string              `json:"workdir,omitempty"`
	SessionKey     string              `json:"sessionKey,omitempty"`
	IsOwnerTurn    bool                `json:"isOwnerTurn"`
	SenderName     string              `json:"senderName,omitempty"`
	History        []HistoryMessage    `json:"history,omitempty"`
	Attachments    []TaskAttachment    `json:"attachments,omitempty"`
	KnowledgeFiles []TaskKnowledgeFile `json:"knowledgeFiles,omitempty"`
	AgentConfig    TaskAgentConfig     `json:"agentConfig"`
	TaskToken      string              `json:"taskToken,omitempty"`
}

// TaskEvent is a streaming progress event posted to POST /api/v1/daemon/tasks/:id/events.
type TaskEvent struct {
	Seq          int            `json:"seq"`
	Type         string         `json:"type"`
	Content      string         `json:"content,omitempty"`
	CallID       string         `json:"callId,omitempty"`
	ParentCallID string         `json:"parentCallId,omitempty"`
	Tool         string         `json:"tool,omitempty"`
	Input        map[string]any `json:"input,omitempty"`
	Output       string         `json:"output,omitempty"`
	IsError      bool           `json:"isError,omitempty"`
}

// ClaimTaskRequest is sent via WS RPC ("tasks.claim") or POST /api/v1/daemon/tasks/claim.
// Supports both legacy single runtimeId and batch runtimeIds + held_task_ids recovery.
type ClaimTaskRequest struct {
	RuntimeID          string   `json:"runtimeId,omitempty"`
	RuntimeIDs         []string `json:"runtimeIds,omitempty"`
	MaxTasks           int      `json:"maxTasks,omitempty"`
	HeldTaskIDs        []string `json:"heldTaskIds,omitempty"`
	RecoverUndelivered bool     `json:"recoverUndelivered,omitempty"`
}

// ClaimTaskResponse carries claimed tasks (Task for legacy single-claim callers, Tasks for batch).
type ClaimTaskResponse struct {
	Task  *DaemonTask  `json:"task"`
	Tasks []DaemonTask `json:"tasks,omitempty"`
}

// TaskStartRequest is posted to POST /api/v1/daemon/tasks/:id/start.
type TaskStartRequest struct {
	SessionID string `json:"sessionId,omitempty"`
}

// PinTaskSessionRequest is posted to POST /api/v1/daemon/tasks/:id/session.
type PinTaskSessionRequest struct {
	SessionID string `json:"sessionId"`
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
	Output    string                     `json:"output"`
	Reasoning string                     `json:"reasoning,omitempty"`
	SessionID string                     `json:"sessionId,omitempty"`
	Usage     map[string]TokenUsageEntry `json:"usage,omitempty"`
}

// TaskFailRequest is posted to POST /api/v1/daemon/tasks/:id/fail.
type TaskFailRequest struct {
	Error     string `json:"error"`
	Cancelled bool   `json:"cancelled,omitempty"`
}

// SyncAgentSkillsRequest is posted to POST /api/v1/daemon/agents/:id/skills.
type SyncAgentSkillsRequest struct {
	Skills []SkillEntry `json:"skills"`
}

// AuthUser mirrors gateway dto.HumanSender fields used by `chatbot-daemon login`.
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

// ScheduledJob represents a group-scoped scheduled job managed by the gateway.
type ScheduledJob struct {
	ID              string `json:"id"`
	WorkspaceID     string `json:"workspaceId"`
	GroupID         string `json:"groupId"`
	Name            string `json:"name"`
	Prompt          string `json:"prompt"`
	AgentID         string `json:"agentId"`
	AgentName       string `json:"agentName,omitempty"`
	OwnerID         string `json:"ownerId"`
	ScheduleType    string `json:"scheduleType"`
	CronExpr        string `json:"cronExpr,omitempty"`
	IntervalMinutes int    `json:"intervalMinutes,omitempty"`
	RunAt           string `json:"runAt,omitempty"`
	Timezone        string `json:"timezone"`
	Enabled         bool   `json:"enabled"`
	NextRunAt       string `json:"nextRunAt,omitempty"`
	LastRunAt       string `json:"lastRunAt,omitempty"`
	LastStatus      string `json:"lastStatus,omitempty"`
	LastError       string `json:"lastError,omitempty"`
	CreatedAt       string `json:"createdAt"`
	UpdatedAt       string `json:"updatedAt"`
}

// ListGroupSchedulesResponse is returned by GET /api/v1/groups/{groupId}/schedules.
type ListGroupSchedulesResponse struct {
	Jobs []ScheduledJob `json:"jobs"`
}

// CreateScheduledJobRequest is posted to POST /api/v1/groups/{groupId}/schedules.
type CreateScheduledJobRequest struct {
	Name            string `json:"name"`
	Prompt          string `json:"prompt"`
	AgentID         string `json:"agentId"`
	ScheduleType    string `json:"scheduleType"`
	CronExpr        string `json:"cronExpr,omitempty"`
	IntervalMinutes int    `json:"intervalMinutes,omitempty"`
	RunAt           string `json:"runAt,omitempty"`
	Timezone        string `json:"timezone,omitempty"`
	Enabled         *bool  `json:"enabled,omitempty"`
}

// UpdateScheduledJobRequest is sent to PATCH /api/v1/groups/{groupId}/schedules/{jobId}.
type UpdateScheduledJobRequest struct {
	Name            *string `json:"name,omitempty"`
	Prompt          *string `json:"prompt,omitempty"`
	AgentID         *string `json:"agentId,omitempty"`
	ScheduleType    *string `json:"scheduleType,omitempty"`
	CronExpr        *string `json:"cronExpr,omitempty"`
	IntervalMinutes *int    `json:"intervalMinutes,omitempty"`
	RunAt           *string `json:"runAt,omitempty"`
	Timezone        *string `json:"timezone,omitempty"`
	Enabled         *bool   `json:"enabled,omitempty"`
}
