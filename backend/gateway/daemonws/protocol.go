package daemonws

import "encoding/json"

const (
	EventDaemonHeartbeat               = "daemon:heartbeat"
	EventDaemonHeartbeatAck            = "daemon:heartbeat_ack"
	EventDaemonTaskAvailable           = "daemon:task_available"
	EventDaemonTaskCancel              = "daemon:task_cancel"
	EventDaemonTaskSupplementAvailable = "daemon:task_supplement_available"
	EventDaemonRPCRequest              = "daemon:rpc_request"
	EventDaemonRPCResponse             = "daemon:rpc_response"
)

type WSMessage struct {
	Type    string          `json:"type"`
	Payload json.RawMessage `json:"payload"`
}

type HeartbeatPayload struct {
	DaemonID   string   `json:"daemonId"`
	RuntimeIDs []string `json:"runtimeIds"`
}

type HeartbeatAckPayload struct {
	DaemonID   string   `json:"daemonId"`
	Status     string   `json:"status"`
	RuntimeIDs []string `json:"runtimeIds"`
}

type TaskAvailablePayload struct {
	RuntimeID string `json:"runtimeId"`
	TaskID    string `json:"taskId"`
}

type TaskCancelPayload struct {
	RuntimeID string `json:"runtimeId"`
	TaskID    string `json:"taskId"`
}

type TaskSupplementAvailablePayload struct {
	RuntimeID    string `json:"runtimeId"`
	TaskID       string `json:"taskId"`
	SupplementID string `json:"supplementId"`
}

type RPCRequestPayload struct {
	RequestID string          `json:"requestId"`
	Method    string          `json:"method"`
	Body      json.RawMessage `json:"body"`
	TimeoutMs int             `json:"timeoutMs,omitempty"`
}

type RPCResponsePayload struct {
	RequestID string `json:"requestId"`
	Status    int    `json:"status"`
	Body      any    `json:"body,omitempty"`
	Error     string `json:"error,omitempty"`
}

type HistoryMessage struct {
	SenderName string `json:"senderName"`
	SenderKind string `json:"senderKind"`
	Text       string `json:"text"`
}

type TaskAgentConfig struct {
	Instructions       string            `json:"instructions,omitempty"`
	Model              string            `json:"model,omitempty"`
	ThinkingLevel      string            `json:"thinkingLevel,omitempty"`
	MaxConcurrentTasks int               `json:"maxConcurrentTasks,omitempty"`
	CustomArgs         []string          `json:"customArgs,omitempty"`
	CustomEnv          map[string]string `json:"customEnv,omitempty"`
	MCPConfigJSON      string            `json:"mcpConfigJson,omitempty"`
}

type TaskKnowledgeFile struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	MimeType    string `json:"mimeType,omitempty"`
	Size        int64  `json:"size,omitempty"`
	URL         string `json:"url,omitempty"`
	AddedByName string `json:"addedByName,omitempty"`
}

type TaskAttachment struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	MimeType string `json:"mimeType"`
	Size     int64  `json:"size"`
	URL      string `json:"url"`
	Width    int32  `json:"width,omitempty"`
	Height   int32  `json:"height,omitempty"`
}

type DaemonTask struct {
	TaskID         string              `json:"taskId"`
	RuntimeID      string              `json:"runtimeId"`
	AgentID        string              `json:"agentId"`
	Platform       string              `json:"platform"`
	WorkspaceID    string              `json:"workspaceId"`
	GroupID        string              `json:"groupId"`
	GroupName      string              `json:"groupName"`
	GroupTopic     string              `json:"groupTopic,omitempty"`
	GroupRules     string              `json:"groupRules,omitempty"`
	MessageID      string              `json:"messageId"`
	Prompt         string              `json:"prompt"`
	Attachments    []TaskAttachment    `json:"attachments,omitempty"`
	KnowledgeFiles []TaskKnowledgeFile `json:"knowledgeFiles,omitempty"`
	SessionKey     string              `json:"sessionKey"`
	IsOwnerTurn    bool                `json:"isOwnerTurn"`
	Workdir        string              `json:"workdir,omitempty"`
	SenderName     string              `json:"senderName"`
	History        []HistoryMessage    `json:"history,omitempty"`
	AgentConfig    TaskAgentConfig     `json:"agentConfig"`
	TaskToken      string              `json:"taskToken,omitempty"`
}

type TaskEvent struct {
	Seq          int            `json:"seq"`
	Type         string         `json:"type"` // thinking | text | tool_use | tool_result | error
	Content      string         `json:"content,omitempty"`
	CallID       string         `json:"callId,omitempty"`
	ParentCallID string         `json:"parentCallId,omitempty"`
	Tool         string         `json:"tool,omitempty"`
	Input        map[string]any `json:"input,omitempty"`
	Output       string         `json:"output,omitempty"`
	IsError      bool           `json:"isError,omitempty"`
}
