package sse

import (
	"context"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"chatbot/backend/gateway/daemonws"
	"chatbot/backend/gateway/dto"
	"chatbot/backend/kitex_gen/im"
	"chatbot/backend/kitex_gen/im/imservice"
	"github.com/bytedance/gopkg/cloud/metainfo"
	"github.com/google/uuid"
)

// AgentResponder dispatches real local-daemon agent turns and broadcasts SSE lifecycle events.
type AgentResponder struct {
	client    imservice.Client
	hub       *EventHub
	daemonHub *daemonws.Hub

	mu     sync.Mutex
	closed bool
}

func NewAgentResponder(client imservice.Client, hub *EventHub) *AgentResponder {
	return &AgentResponder{
		client: client,
		hub:    hub,
	}
}

func (r *AgentResponder) SetDaemonHub(daemonHub *daemonws.Hub) {
	if r == nil {
		return
	}
	r.mu.Lock()
	r.daemonHub = daemonHub
	r.mu.Unlock()
}

func (r *AgentResponder) getDaemonHub() *daemonws.Hub {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.daemonHub
}

// Cancel cancels any in-flight daemon streaming task for the group.
func (r *AgentResponder) Cancel(groupID string) bool {
	if r == nil {
		return false
	}
	if dh := r.getDaemonHub(); dh != nil {
		_, cancelled := dh.CancelGroupTask(groupID)
		return cancelled
	}
	return false
}

// Shutdown stops accepting new asynchronous dispatches on server exit.
func (r *AgentResponder) Shutdown() {
	if r == nil {
		return
	}
	r.mu.Lock()
	r.closed = true
	r.mu.Unlock()
}

func (r *AgentResponder) isClosed() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.closed
}

func groupAgents(group dto.ChatGroup) []dto.Sender {
	var agents []dto.Sender
	for _, m := range group.Members {
		if m.Kind == "agent" {
			agents = append(agents, m)
		}
	}
	return agents
}

func findMentionedAgent(agents []dto.Sender, prompt string) *dto.Sender {
	lower := strings.ToLower(prompt)
	var bestNameMatch *dto.Sender
	bestNameLen := 0
	for i := range agents {
		nameLower := strings.ToLower(strings.TrimSpace(agents[i].Name))
		if nameLower != "" && strings.Contains(lower, "@"+nameLower) && len(nameLower) > bestNameLen {
			bestNameMatch = &agents[i]
			bestNameLen = len(nameLower)
		}
	}
	if bestNameMatch != nil {
		return bestNameMatch
	}
	for i := range agents {
		badgeLower := strings.ToLower(strings.TrimSpace(agents[i].Badge))
		platformLower := strings.ToLower(strings.TrimSpace(agents[i].Platform))
		if (badgeLower != "" && strings.Contains(lower, "@"+badgeLower)) ||
			(platformLower != "" && strings.Contains(lower, "@"+platformLower)) {
			return &agents[i]
		}
	}
	return nil
}

func senderWakeModeKind(s dto.Sender) string {
	if s.WakeMode == nil {
		return "oncall"
	}
	kind := strings.ToLower(strings.TrimSpace(s.WakeMode.Kind))
	if kind == "" {
		return "oncall"
	}
	return kind
}

func selectOnlineAgent(group dto.ChatGroup, prompt string, dh *daemonws.Hub) (*dto.Sender, string) {
	if dh == nil {
		return nil, ""
	}
	var onlineAgents []dto.Sender
	runtimes := make(map[string]string)
	for _, m := range group.Members {
		if m.Kind != "agent" {
			continue
		}
		if senderWakeModeKind(m) != "oncall" {
			continue
		}
		if rt, online := dh.OnlineRuntimeForAgent(m.ID); online {
			onlineAgents = append(onlineAgents, m)
			runtimes[m.ID] = rt
		}
	}
	if len(onlineAgents) == 0 {
		return nil, ""
	}
	if prompt != "" {
		if mentioned := findMentionedAgent(onlineAgents, prompt); mentioned != nil {
			return mentioned, runtimes[mentioned.ID]
		}
	}
	if group.Collab != nil && group.Collab.LeadAgentID != "" {
		for i := range onlineAgents {
			if onlineAgents[i].ID == group.Collab.LeadAgentID {
				return &onlineAgents[i], runtimes[onlineAgents[i].ID]
			}
		}
	}
	return &onlineAgents[0], runtimes[onlineAgents[0].ID]
}

func offlineReplyText(agentName string) string {
	return fmt.Sprintf("「%s」当前未连接本地 Daemon（离线），无法执行回复。请先在终端运行 `chatbot-daemon start` 接入本机 CLI 后重试。", agentName)
}

func toTaskAttachments(atts []dto.MessageAttachment) []daemonws.TaskAttachment {
	if len(atts) == 0 {
		return nil
	}
	out := make([]daemonws.TaskAttachment, len(atts))
	for i, a := range atts {
		out[i] = daemonws.TaskAttachment{
			ID:       a.ID,
			Name:     a.Name,
			MimeType: a.MimeType,
			Size:     a.Size,
			URL:      a.URL,
			Width:    a.Width,
			Height:   a.Height,
		}
	}
	return out
}

// TriggerForMessage dispatches a real daemon task for an online agent, or posts an honest
// offline notice when an explicit @mention or 1-on-1 DM targets an offline agent.
func (r *AgentResponder) TriggerForMessage(workspaceID, actorID, requestID string, group dto.ChatGroup, userMsg dto.ChatMessage) {
	if r == nil || r.client == nil || r.hub == nil {
		return
	}
	agents := groupAgents(group)
	if len(agents) == 0 {
		return
	}

	explicitTarget := findMentionedAgent(agents, userMsg.Text)
	if explicitTarget == nil && group.IsDirect {
		explicitTarget = &agents[0]
	}

	dh := r.getDaemonHub()
	if explicitTarget != nil {
		if senderWakeModeKind(*explicitTarget) == "paused" {
			return
		}
		if dh != nil {
			if runtimeID, online := dh.OnlineRuntimeForAgent(explicitTarget.ID); online {
				r.startDaemonStream(dh, runtimeID, workspaceID, actorID, requestID, group, *explicitTarget, userMsg.Sender.Name, userMsg.Text, userMsg.Attachments, &userMsg.Seq, true, nil)
				return
			}
		}
		r.sendOfflineNotice(workspaceID, actorID, requestID, group, *explicitTarget, &userMsg.Seq)
		return
	}

	agent, runtimeID := selectOnlineAgent(group, "", dh)
	if agent == nil {
		return
	}
	r.startDaemonStream(dh, runtimeID, workspaceID, actorID, requestID, group, *agent, userMsg.Sender.Name, userMsg.Text, userMsg.Attachments, &userMsg.Seq, true, nil)
}

// TriggerForIssue dispatches a real daemon task only when at least one agent in the issue group is online.
func (r *AgentResponder) TriggerForIssue(workspaceID, actorID, requestID string, group dto.ChatGroup, issue dto.TeamIssue, openingMsg dto.ChatMessage) {
	if r == nil || r.client == nil || r.hub == nil {
		return
	}
	dh := r.getDaemonHub()
	agent, runtimeID := selectOnlineAgent(group, issue.Title+" "+issue.Description, dh)
	if agent == nil {
		return
	}
	prompt := fmt.Sprintf("任务 %s：%s。%s", issue.Identifier, issue.Title, issue.Description)
	r.startDaemonStream(dh, runtimeID, workspaceID, actorID, requestID, group, *agent, openingMsg.Sender.Name, prompt, openingMsg.Attachments, &openingMsg.Seq, true, nil)
}

// TriggerForScheduledJob dispatches a daemon task directly targeting agent and wires onTerminal
// onto the registered ActiveTask (and invokes onTerminal with "failed" if setup fails early).
func (r *AgentResponder) TriggerForScheduledJob(
	workspaceID, ownerID, requestID string,
	group dto.ChatGroup,
	agent dto.Sender,
	triggerMsg dto.ChatMessage,
	onTerminal func(status, messageID, errMsg string),
) {
	notifyFail := func(errMsg string) {
		if onTerminal != nil {
			onTerminal("failed", "", errMsg)
		}
	}
	if r == nil || r.client == nil || r.hub == nil {
		notifyFail("Agent Responder 未就绪")
		return
	}
	if r.isClosed() {
		notifyFail("网关正在关闭")
		return
	}
	dh := r.getDaemonHub()
	if dh == nil {
		notifyFail("Daemon Hub 未就绪")
		return
	}
	runtimeID, online := dh.OnlineRuntimeForAgent(agent.ID)
	if !online {
		notifyFail("Agent 当前离线")
		return
	}
	r.startDaemonStream(
		dh,
		runtimeID,
		workspaceID,
		ownerID,
		requestID,
		group,
		agent,
		triggerMsg.Sender.Name,
		triggerMsg.Text,
		triggerMsg.Attachments,
		&triggerMsg.Seq,
		true,
		onTerminal,
	)
}

const checkinBusyErrMsg = "群聊当前有进行中的回复，跳过本次巡检"

// TriggerForCheckin dispatches a non-preemptive periodic check-in turn directly targeting agent.
// If the group already has an active daemon task, it invokes onTerminal with "skipped_busy"
// without cancelling the active task or creating a streaming message shell.
func (r *AgentResponder) TriggerForCheckin(
	workspaceID, ownerID, requestID string,
	group dto.ChatGroup,
	agent dto.Sender,
	prompt string,
	replyToSeq *int64,
	onTerminal func(status, messageID, errMsg string),
) {
	notifyFail := func(errMsg string) {
		if onTerminal != nil {
			onTerminal("failed", "", errMsg)
		}
	}
	if r == nil || r.client == nil || r.hub == nil {
		notifyFail("Agent Responder 未就绪")
		return
	}
	if r.isClosed() {
		notifyFail("网关正在关闭")
		return
	}
	dh := r.getDaemonHub()
	if dh == nil {
		notifyFail("Daemon Hub 未就绪")
		return
	}
	runtimeID, online := dh.OnlineRuntimeForAgent(agent.ID)
	if !online {
		notifyFail("Agent 当前离线")
		return
	}
	if dh.HasActiveGroupTask(group.ID) {
		if onTerminal != nil {
			onTerminal("skipped_busy", "", checkinBusyErrMsg)
		}
		return
	}
	r.startDaemonStream(
		dh,
		runtimeID,
		workspaceID,
		ownerID,
		requestID,
		group,
		agent,
		"定时巡检",
		prompt,
		nil,
		replyToSeq,
		false,
		onTerminal,
	)
}

func (r *AgentResponder) sendOfflineNotice(
	workspaceID, actorID, requestID string,
	group dto.ChatGroup,
	agent dto.Sender,
	replyToSeq *int64,
) {
	if r.isClosed() {
		return
	}
	go func() {
		rpcBase := context.Background()
		if actorID != "" {
			rpcBase = metainfo.WithPersistentValue(rpcBase, "user_id", actorID)
		}
		if requestID != "" {
			rpcBase = metainfo.WithPersistentValue(rpcBase, "request_id", requestID)
		}
		rpcBase = metainfo.WithPersistentValue(rpcBase, "skip_sender_read", "1")

		createCtx, createCancel := context.WithTimeout(rpcBase, 3*time.Second)
		shell, err := r.client.CreateStreamingMessage(createCtx, &im.CreateStreamingMessageRequest{
			WorkspaceId: workspaceID,
			GroupId:     group.ID,
			SenderId:    agent.ID,
			ReplyToSeq:  replyToSeq,
		})
		createCancel()
		if err != nil {
			slog.Warn("创建离线提示消息占位失败", "group_id", group.ID, "agent_id", agent.ID, "error", err)
			return
		}
		r.hub.PublishGroupEvent(&group, workspaceID, "message.created", map[string]any{
			"type":        "message.created",
			"workspaceId": workspaceID,
			"groupId":     group.ID,
			"message":     dto.FromMessage(shell),
		})

		errText := offlineReplyText(agent.Name)
		finCtx, finCancel := context.WithTimeout(rpcBase, 3*time.Second)
		finalMsg, err := r.client.FinalizeStreamingMessage(finCtx, &im.FinalizeStreamingMessageRequest{
			WorkspaceId: workspaceID,
			GroupId:     group.ID,
			MessageId:   shell.Id,
			Text:        errText,
			Parts:       []*im.ContentPart{{Type: "text", Text: errText}},
			Status:      "error",
		})
		finCancel()
		if err != nil {
			slog.Warn("写入离线提示消息失败", "group_id", group.ID, "message_id", shell.Id, "error", err)
			return
		}
		r.hub.PublishGroupEvent(&group, workspaceID, "message.completed", map[string]any{
			"type":        "message.completed",
			"workspaceId": workspaceID,
			"groupId":     group.ID,
			"messageId":   shell.Id,
			"status":      "error",
			"message":     dto.FromMessage(finalMsg),
		})
	}()
}

func (r *AgentResponder) fetchDaemonTaskContext(
	rpcBase context.Context,
	workspaceID, actorID, groupID, skipMessageID string,
	agent dto.Sender,
) ([]daemonws.HistoryMessage, daemonws.TaskAgentConfig, string, bool) {
	// Fetch recent group messages (last 10 non-empty messages) for history.
	var history []daemonws.HistoryMessage
	listCtx, listCancel := context.WithTimeout(rpcBase, 3*time.Second)
	msgResp, msgErr := r.client.ListMessages(listCtx, &im.ListMessagesRequest{
		WorkspaceId: workspaceID,
		GroupId:     groupID,
	})
	listCancel()
	if msgErr == nil && msgResp != nil {
		for _, m := range msgResp.GetMessages() {
			if m == nil || (skipMessageID != "" && m.Id == skipMessageID) || m.Status == "recalled" {
				continue
			}
			text := strings.TrimSpace(m.Text)
			if text == "" {
				continue
			}
			sName := ""
			sKind := ""
			if m.Sender != nil {
				sName = m.Sender.Name
				sKind = m.Sender.Kind
			}
			history = append(history, daemonws.HistoryMessage{
				SenderName: sName,
				SenderKind: sKind,
				Text:       text,
			})
		}
		if len(history) > 10 {
			history = history[len(history)-10:]
		}
	}

	// Fetch full agent details and owner-only custom env.
	ownerID := agent.OwnerID
	agentCfg := daemonws.TaskAgentConfig{}
	agentCtx, agentCancel := context.WithTimeout(rpcBase, 3*time.Second)
	agResp, agErr := r.client.ListAgents(agentCtx, &im.ListAgentsRequest{WorkspaceId: "all"})
	agentCancel()
	if agErr == nil && agResp != nil {
		for _, ag := range agResp.GetAgents() {
			if ag != nil && ag.Id == agent.ID {
				if ag.OwnerId != "" {
					ownerID = ag.OwnerId
				}
				agentCfg = daemonws.TaskAgentConfig{
					Instructions:  ag.Instructions,
					Model:         ag.Model,
					ThinkingLevel: ag.ThinkingLevel,
					CustomArgs:    ag.CustomArgs_,
					MCPConfigJSON: ag.McpConfigJson,
				}
				break
			}
		}
	}

	isOwnerTurn := ownerID != "" && ownerID == actorID
	if isOwnerTurn {
		envCtx, envCancel := context.WithTimeout(rpcBase, 3*time.Second)
		envResp, envErr := r.client.GetAgentEnv(envCtx, &im.GetAgentEnvRequest{
			WorkspaceId: workspaceID,
			AgentId:     agent.ID,
		})
		envCancel()
		if envErr == nil && envResp != nil && len(envResp.GetEnv()) > 0 {
			agentCfg.CustomEnv = envResp.GetEnv()
		}
	} else {
		agentCfg.CustomEnv = nil
		agentCfg.MCPConfigJSON = ""
	}
	return history, agentCfg, ownerID, isOwnerTurn
}

func (r *AgentResponder) createStreamingShell(
	rpcBase context.Context,
	workspaceID string,
	group dto.ChatGroup,
	agent dto.Sender,
	replyToSeq *int64,
) (*im.ChatMessage, error) {
	r.hub.PublishGroupEvent(&group, workspaceID, "agent.thinking", map[string]any{
		"type":     "agent.thinking",
		"groupId":  group.ID,
		"agentId":  agent.ID,
		"thinking": true,
	})

	createCtx, createCancel := context.WithTimeout(rpcBase, 3*time.Second)
	shell, err := r.client.CreateStreamingMessage(createCtx, &im.CreateStreamingMessageRequest{
		WorkspaceId: workspaceID,
		GroupId:     group.ID,
		SenderId:    agent.ID,
		ReplyToSeq:  replyToSeq,
	})
	createCancel()
	if err != nil {
		slog.Warn("创建 Daemon 流式消息占位失败", "group_id", group.ID, "agent_id", agent.ID, "error", err)
		r.hub.PublishGroupEvent(&group, workspaceID, "agent.thinking", map[string]any{
			"type":     "agent.thinking",
			"groupId":  group.ID,
			"agentId":  agent.ID,
			"thinking": false,
		})
		return nil, err
	}
	shellDTO := dto.FromMessage(shell)
	r.hub.PublishGroupEvent(&group, workspaceID, "message.created", map[string]any{
		"type":        "message.created",
		"workspaceId": workspaceID,
		"groupId":     group.ID,
		"message":     shellDTO,
	})
	if shell.Seq > 1 {
		r.hub.PublishGroupEvent(&group, workspaceID, "group.read", map[string]any{
			"type":        "group.read",
			"workspaceId": workspaceID,
			"groupId":     group.ID,
			"readSeq":     shell.Seq - 1,
			"readerId":    agent.ID,
		})
	}
	return shell, nil
}

func (r *AgentResponder) startDaemonStream(
	dh *daemonws.Hub,
	runtimeID, workspaceID, actorID, requestID string,
	group dto.ChatGroup,
	agent dto.Sender,
	senderName, prompt string,
	attachments []dto.MessageAttachment,
	replyToSeq *int64,
	cancelExisting bool,
	onTerminal func(status, messageID, errMsg string),
) {
	if r.isClosed() {
		if onTerminal != nil {
			onTerminal("failed", "", "网关正在关闭")
		}
		return
	}
	if cancelExisting {
		dh.CancelGroupTask(group.ID)
	} else if dh.HasActiveGroupTask(group.ID) {
		if onTerminal != nil {
			onTerminal("skipped_busy", "", checkinBusyErrMsg)
		}
		return
	}

	taskAttachments := toTaskAttachments(attachments)

	go func() {
		rpcBase := context.Background()
		if actorID != "" {
			rpcBase = metainfo.WithPersistentValue(rpcBase, "user_id", actorID)
		}
		if requestID != "" {
			rpcBase = metainfo.WithPersistentValue(rpcBase, "request_id", requestID)
		}

		var (
			shell       *im.ChatMessage
			history     []daemonws.HistoryMessage
			agentCfg    daemonws.TaskAgentConfig
			ownerID     string
			isOwnerTurn bool
			err         error
		)

		if cancelExisting {
			shell, err = r.createStreamingShell(rpcBase, workspaceID, group, agent, replyToSeq)
			if err != nil {
				if onTerminal != nil {
					onTerminal("failed", "", "创建流式消息失败: "+err.Error())
				}
				return
			}
			history, agentCfg, ownerID, isOwnerTurn = r.fetchDaemonTaskContext(rpcBase, workspaceID, actorID, group.ID, shell.Id, agent)
		} else {
			if dh.HasActiveGroupTask(group.ID) {
				if onTerminal != nil {
					onTerminal("skipped_busy", "", checkinBusyErrMsg)
				}
				return
			}
			history, agentCfg, ownerID, isOwnerTurn = r.fetchDaemonTaskContext(rpcBase, workspaceID, actorID, group.ID, "", agent)
			if dh.HasActiveGroupTask(group.ID) {
				if onTerminal != nil {
					onTerminal("skipped_busy", "", checkinBusyErrMsg)
				}
				return
			}
			currentRuntimeID, stillOnline := dh.OnlineRuntimeForAgent(agent.ID)
			if !stillOnline {
				if onTerminal != nil {
					onTerminal("failed", "", offlineReplyText(agent.Name))
				}
				return
			}
			runtimeID = currentRuntimeID
			shell, err = r.createStreamingShell(rpcBase, workspaceID, group, agent, replyToSeq)
			if err != nil {
				if onTerminal != nil {
					onTerminal("failed", "", "创建流式消息失败: "+err.Error())
				}
				return
			}
		}

		sessionKey := "sandbox:" + group.ID + ":" + agent.ID
		if isOwnerTurn {
			sessionKey = group.ID + ":" + agent.ID
		}
		if strings.TrimSpace(senderName) == "" {
			senderName = actorID
		}
		ownerUserID := ownerID
		if ownerUserID == "" {
			ownerUserID, _ = dh.RuntimeOwner(runtimeID)
		}

		// Re-check busy state right before enqueueing for non-preemptive turns.
		if !cancelExisting && dh.HasActiveGroupTask(group.ID) {
			r.hub.PublishGroupEvent(&group, workspaceID, "agent.thinking", map[string]any{
				"type":     "agent.thinking",
				"groupId":  group.ID,
				"agentId":  agent.ID,
				"thinking": false,
			})
			if onTerminal != nil {
				onTerminal("skipped_busy", "", checkinBusyErrMsg)
			}
			return
		}

		// Re-check runtime liveness right before enqueueing so we fail cleanly if WS just dropped.
		if currentRuntimeID, stillOnline := dh.OnlineRuntimeForAgent(agent.ID); !stillOnline {
			errText := offlineReplyText(agent.Name)
			finCtx, finCancel := context.WithTimeout(rpcBase, 3*time.Second)
			finalMsg, fErr := r.client.FinalizeStreamingMessage(finCtx, &im.FinalizeStreamingMessageRequest{
				WorkspaceId: workspaceID,
				GroupId:     group.ID,
				MessageId:   shell.Id,
				Text:        errText,
				Parts:       []*im.ContentPart{{Type: "text", Text: errText}},
				Status:      "error",
			})
			finCancel()
			if fErr == nil {
				r.hub.PublishGroupEvent(&group, workspaceID, "message.completed", map[string]any{
					"type":        "message.completed",
					"workspaceId": workspaceID,
					"groupId":     group.ID,
					"messageId":   shell.Id,
					"status":      "error",
					"message":     dto.FromMessage(finalMsg),
				})
			}
			r.hub.PublishGroupEvent(&group, workspaceID, "agent.thinking", map[string]any{
				"type":     "agent.thinking",
				"groupId":  group.ID,
				"agentId":  agent.ID,
				"thinking": false,
			})
			if onTerminal != nil {
				onTerminal("failed", shell.Id, errText)
			}
			return
		} else {
			runtimeID = currentRuntimeID
		}

		eventTopics, isPrivateEvent := GroupEventTopics(&group, workspaceID)
		taskID := "task-" + strings.ReplaceAll(uuid.NewString(), "-", "")[:12]
		active := &daemonws.ActiveTask{
			Task: daemonws.DaemonTask{
				TaskID:      taskID,
				RuntimeID:   runtimeID,
				AgentID:     agent.ID,
				Platform:    agent.Platform,
				WorkspaceID: workspaceID,
				GroupID:     group.ID,
				GroupName:   group.Name,
				GroupTopic:  group.Topic,
				MessageID:   shell.Id,
				Prompt:      prompt,
				Attachments: taskAttachments,
				SessionKey:  sessionKey,
				IsOwnerTurn: isOwnerTurn,
				SenderName:  senderName,
				History:     history,
				AgentConfig: agentCfg,
			},
			OwnerUserID:    ownerUserID,
			ActorID:        actorID,
			RequestID:      requestID,
			AgentName:      agent.Name,
			EventTopics:    eventTopics,
			IsPrivateEvent: isPrivateEvent,
			ToolCalls:      make(map[string]*dto.ContentPart),
			OnTerminal:     onTerminal,
		}
		dh.EnqueueTask(active)
	}()
}
