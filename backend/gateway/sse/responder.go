package sse

import (
	"context"
	"encoding/json"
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

// AgentResponder orchestrates asynchronous, cancellable agent replies over SSE.
type AgentResponder struct {
	client    imservice.Client
	hub       *EventHub
	daemonHub *daemonws.Hub
	stepDelay time.Duration

	mu     sync.Mutex
	active map[string]context.CancelFunc // groupID -> cancel
	closed bool
}

func NewAgentResponder(client imservice.Client, hub *EventHub) *AgentResponder {
	return &AgentResponder{
		client:    client,
		hub:       hub,
		stepDelay: 45 * time.Millisecond,
		active:    make(map[string]context.CancelFunc),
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

// Cancel cancels any in-flight agent streaming generation for the group.
func (r *AgentResponder) Cancel(groupID string) bool {
	daemonCancelled := false
	if dh := r.getDaemonHub(); dh != nil {
		_, daemonCancelled = dh.CancelGroupTask(groupID)
	}
	r.mu.Lock()
	cancel, ok := r.active[groupID]
	if ok {
		delete(r.active, groupID)
	}
	r.mu.Unlock()
	if ok && cancel != nil {
		cancel()
		return true
	}
	return daemonCancelled
}

// Shutdown cancels all active streaming goroutines on server exit.
func (r *AgentResponder) Shutdown() {
	r.mu.Lock()
	r.closed = true
	cancels := make([]context.CancelFunc, 0, len(r.active))
	for id, cancel := range r.active {
		cancels = append(cancels, cancel)
		delete(r.active, id)
	}
	r.mu.Unlock()
	for _, cancel := range cancels {
		cancel()
	}
}

func selectTargetAgent(group dto.ChatGroup, prompt string) *dto.Sender {
	var agents []dto.Sender
	for _, m := range group.Members {
		if m.Kind == "agent" && (m.WakeState == "online" || m.WakeState == "fallback" || m.WakeState == "") {
			agents = append(agents, m)
		}
	}
	if len(agents) == 0 {
		return nil
	}
	lower := strings.ToLower(prompt)
	for i := range agents {
		nameLower := strings.ToLower(agents[i].Name)
		badgeLower := strings.ToLower(agents[i].Badge)
		platformLower := strings.ToLower(agents[i].Platform)
		if strings.Contains(lower, "@"+nameLower) ||
			(badgeLower != "" && strings.Contains(lower, "@"+badgeLower)) ||
			(platformLower != "" && strings.Contains(lower, "@"+platformLower)) {
			return &agents[i]
		}
	}
	if group.Collab != nil && group.Collab.LeadAgentID != "" {
		for i := range agents {
			if agents[i].ID == group.Collab.LeadAgentID {
				return &agents[i]
			}
		}
	}
	return &agents[0]
}

// TriggerForMessage starts an asynchronous streaming response if the group has an eligible agent.
func (r *AgentResponder) TriggerForMessage(workspaceID, actorID, requestID string, group dto.ChatGroup, userMsg dto.ChatMessage) {
	if r == nil || r.client == nil || r.hub == nil {
		return
	}
	agent := selectTargetAgent(group, userMsg.Text)
	if agent == nil {
		return
	}
	r.startStream(workspaceID, actorID, requestID, group, *agent, userMsg.Sender.Name, userMsg.Text, &userMsg.Seq)
}

// TriggerForIssue starts an asynchronous streaming response for a newly created issue bound to agent(s).
func (r *AgentResponder) TriggerForIssue(workspaceID, actorID, requestID string, group dto.ChatGroup, issue dto.TeamIssue, openingMsg dto.ChatMessage) {
	if r == nil || r.client == nil || r.hub == nil {
		return
	}
	agent := selectTargetAgent(group, issue.Title+" "+issue.Description)
	if agent == nil {
		return
	}
	prompt := fmt.Sprintf("任务 %s：%s。%s", issue.Identifier, issue.Title, issue.Description)
	r.startStream(workspaceID, actorID, requestID, group, *agent, openingMsg.Sender.Name, prompt, &openingMsg.Seq)
}

func (r *AgentResponder) startStream(workspaceID, actorID, requestID string, group dto.ChatGroup, agent dto.Sender, senderName, prompt string, replyToSeq *int64) {
	dh := r.getDaemonHub()
	if dh != nil {
		if runtimeID, online := dh.OnlineRuntimeForAgent(agent.ID); online {
			r.startDaemonStream(dh, runtimeID, workspaceID, actorID, requestID, group, agent, senderName, prompt, replyToSeq)
			return
		}
	}

	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return
	}
	if prev, ok := r.active[group.ID]; ok {
		prev()
	}
	streamCtx, cancel := context.WithCancel(context.Background())
	r.active[group.ID] = cancel
	r.mu.Unlock()

	go func() {
		defer func() {
			cancel()
			r.mu.Lock()
			delete(r.active, group.ID)
			r.mu.Unlock()
		}()

		rpcBase := context.Background()
		if actorID != "" {
			rpcBase = metainfo.WithPersistentValue(rpcBase, "user_id", actorID)
		}
		if requestID != "" {
			rpcBase = metainfo.WithPersistentValue(rpcBase, "request_id", requestID)
		}

		// 1. Broadcast agent.thinking = true
		r.hub.Publish(workspaceID, "agent.thinking", map[string]any{
			"type":     "agent.thinking",
			"groupId":  group.ID,
			"agentId":  agent.ID,
			"thinking": true,
		})
		defer r.hub.Publish(workspaceID, "agent.thinking", map[string]any{
			"type":     "agent.thinking",
			"groupId":  group.ID,
			"agentId":  agent.ID,
			"thinking": false,
		})

		// 2. Create streaming message shell via IMService RPC
		createCtx, createCancel := context.WithTimeout(rpcBase, 3*time.Second)
		shell, err := r.client.CreateStreamingMessage(createCtx, &im.CreateStreamingMessageRequest{
			WorkspaceId: workspaceID,
			GroupId:     group.ID,
			SenderId:    agent.ID,
			ReplyToSeq:  replyToSeq,
		})
		createCancel()
		if err != nil {
			slog.Warn("创建流式消息占位失败", "group_id", group.ID, "agent_id", agent.ID, "error", err)
			return
		}
		shellDTO := dto.FromMessage(shell)
		r.hub.Publish(workspaceID, "message.created", map[string]any{
			"type":    "message.created",
			"groupId": group.ID,
			"message": shellDTO,
		})

		// Build contextual response chunks
		reasoningChunks := []string{
			fmt.Sprintf("正在梳理「%s」的上下文与成员分工，核对关联任务状态与知识库约束。", group.Name),
			fmt.Sprintf("基于消息要点（%s）调用工作空间上下文工具，确认边界与下一步可执行建议。", truncateRunes(prompt, 36)),
		}
		toolCallID := "tc-" + strings.ReplaceAll(uuid.NewString(), "-", "")[:8]
		toolArgsBytes, _ := json.Marshal(map[string]any{
			"workspaceId": workspaceID,
			"groupId":     group.ID,
			"query":       truncateRunes(prompt, 48),
		})
		toolArgs := string(toolArgsBytes)
		toolResultBytes, _ := json.Marshal(map[string]any{
			"status":      "ok",
			"groupName":   group.Name,
			"memberCount": len(group.Members),
			"issueId":     group.IssueIdentifier,
		})
		toolResult := string(toolResultBytes)
		textChunks := []string{
			fmt.Sprintf("收到！我已结合 **%s** 的最新上下文完成分析：\n\n", group.Name),
			fmt.Sprintf("1. **核心结论**：针对「%s」，当前模块边界与状态流转清晰可控。\n", truncateRunes(prompt, 42)),
			"2. **下一步建议**：建议按单职责单元推进验证，并在群聊中同步关键变更记录。",
		}

		var reasoningBuf strings.Builder
		var textBuf strings.Builder
		var parts []*im.ContentPart
		cancelled := false

		sleepOrCancel := func(d time.Duration) bool {
			timer := time.NewTimer(d)
			defer timer.Stop()
			select {
			case <-streamCtx.Done():
				return true
			case <-timer.C:
				return false
			}
		}

		// 3. Stream reasoning chunks
		for _, chunk := range reasoningChunks {
			if sleepOrCancel(r.stepDelay) {
				cancelled = true
				break
			}
			reasoningBuf.WriteString(chunk)
			r.hub.Publish(workspaceID, "message.part.delta", map[string]any{
				"type":      "message.part.delta",
				"groupId":   group.ID,
				"messageId": shell.Id,
				"partType":  "reasoning",
				"textDelta": chunk,
			})
		}
		if reasoningBuf.Len() > 0 {
			parts = append(parts, &im.ContentPart{Type: "reasoning", Text: reasoningBuf.String()})
		}

		// 4. Stream tool-call-start and tool-call-result
		if !cancelled {
			if sleepOrCancel(r.stepDelay) {
				cancelled = true
			} else {
				r.hub.Publish(workspaceID, "message.part.delta", map[string]any{
					"type":       "message.part.delta",
					"groupId":    group.ID,
					"messageId":  shell.Id,
					"partType":   "tool-call-start",
					"toolCallId": toolCallID,
					"toolName":   "inspect_workspace_context",
					"argsText":   toolArgs,
				})
				if sleepOrCancel(r.stepDelay * 2) {
					cancelled = true
					parts = append(parts, &im.ContentPart{
						Type:       "tool-call",
						ToolCallId: toolCallID,
						ToolName:   "inspect_workspace_context",
						ArgsText:   toolArgs,
						Result_:    `{"status":"cancelled"}`,
						IsError:    true,
					})
				} else {
					r.hub.Publish(workspaceID, "message.part.delta", map[string]any{
						"type":       "message.part.delta",
						"groupId":    group.ID,
						"messageId":  shell.Id,
						"partType":   "tool-call-result",
						"toolCallId": toolCallID,
						"toolName":   "inspect_workspace_context",
						"result":     toolResult,
						"isError":    false,
					})
					parts = append(parts, &im.ContentPart{
						Type:       "tool-call",
						ToolCallId: toolCallID,
						ToolName:   "inspect_workspace_context",
						ArgsText:   toolArgs,
						Result_:    toolResult,
						IsError:    false,
					})
				}
			}
		}

		// 5. Stream text chunks
		if !cancelled {
			for _, chunk := range textChunks {
				if sleepOrCancel(r.stepDelay) {
					cancelled = true
					break
				}
				textBuf.WriteString(chunk)
				r.hub.Publish(workspaceID, "message.part.delta", map[string]any{
					"type":      "message.part.delta",
					"groupId":   group.ID,
					"messageId": shell.Id,
					"partType":  "text",
					"textDelta": chunk,
				})
			}
		}
		if textBuf.Len() > 0 {
			parts = append(parts, &im.ContentPart{Type: "text", Text: textBuf.String()})
		}

		// 6. Finalize streaming message via RPC and broadcast message.completed
		finalStatus := "sent"
		if cancelled {
			finalStatus = "cancelled"
		}
		summary := ""
		if !cancelled {
			summary = fmt.Sprintf("%s 已完成上下文核查并给出结构化建议。", agent.Name)
		}
		finCtx, finCancel := context.WithTimeout(rpcBase, 3*time.Second)
		finalMsg, err := r.client.FinalizeStreamingMessage(finCtx, &im.FinalizeStreamingMessageRequest{
			WorkspaceId: workspaceID,
			GroupId:     group.ID,
			MessageId:   shell.Id,
			Text:        textBuf.String(),
			Reasoning:   reasoningBuf.String(),
			Summary:     summary,
			Parts:       parts,
			Status:      finalStatus,
		})
		finCancel()
		if err != nil {
			slog.Warn("完成流式消息落库失败", "group_id", group.ID, "message_id", shell.Id, "error", err)
			return
		}
		r.hub.Publish(workspaceID, "message.completed", map[string]any{
			"type":      "message.completed",
			"groupId":   group.ID,
			"messageId": shell.Id,
			"status":    finalStatus,
			"message":   dto.FromMessage(finalMsg),
		})
	}()
}

func (r *AgentResponder) startDaemonStream(
	dh *daemonws.Hub,
	runtimeID, workspaceID, actorID, requestID string,
	group dto.ChatGroup,
	agent dto.Sender,
	senderName, prompt string,
	replyToSeq *int64,
) {
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return
	}
	if prev, ok := r.active[group.ID]; ok {
		prev()
		delete(r.active, group.ID)
	}
	r.mu.Unlock()
	dh.CancelGroupTask(group.ID)

	go func() {
		rpcBase := context.Background()
		if actorID != "" {
			rpcBase = metainfo.WithPersistentValue(rpcBase, "user_id", actorID)
		}
		if requestID != "" {
			rpcBase = metainfo.WithPersistentValue(rpcBase, "request_id", requestID)
		}

		// 1. Broadcast agent.thinking = true
		r.hub.Publish(workspaceID, "agent.thinking", map[string]any{
			"type":     "agent.thinking",
			"groupId":  group.ID,
			"agentId":  agent.ID,
			"thinking": true,
		})

		// 2. Create streaming message shell via IMService RPC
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
			r.hub.Publish(workspaceID, "agent.thinking", map[string]any{
				"type":     "agent.thinking",
				"groupId":  group.ID,
				"agentId":  agent.ID,
				"thinking": false,
			})
			return
		}
		shellDTO := dto.FromMessage(shell)
		r.hub.Publish(workspaceID, "message.created", map[string]any{
			"type":    "message.created",
			"groupId": group.ID,
			"message": shellDTO,
		})

		// 3. Fetch recent group messages (last 10 non-empty messages) for history
		var history []daemonws.HistoryMessage
		listCtx, listCancel := context.WithTimeout(rpcBase, 3*time.Second)
		msgResp, msgErr := r.client.ListMessages(listCtx, &im.ListMessagesRequest{
			WorkspaceId: workspaceID,
			GroupId:     group.ID,
		})
		listCancel()
		if msgErr == nil && msgResp != nil {
			for _, m := range msgResp.GetMessages() {
				if m == nil || m.Id == shell.Id || m.Status == "recalled" {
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

		// 4. Fetch full agent details and owner-only custom env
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

		sessionKey := "sandbox:" + group.ID + ":" + agent.ID
		if isOwnerTurn {
			sessionKey = group.ID + ":" + agent.ID
		}
		if strings.TrimSpace(senderName) == "" {
			senderName = actorID
		}
		ownerUserID := ownerID
		if ownerUserID == "" {
			ownerUserID = dh.RuntimeOwner(runtimeID)
		}

		// Re-check runtime liveness right before enqueueing so we fail cleanly if WS just dropped.
		if currentRuntimeID, stillOnline := dh.OnlineRuntimeForAgent(agent.ID); !stillOnline {
			errText := "本地 Daemon 已离线，无法执行任务"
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
				r.hub.Publish(workspaceID, "message.completed", map[string]any{
					"type":      "message.completed",
					"groupId":   group.ID,
					"messageId": shell.Id,
					"status":    "error",
					"message":   dto.FromMessage(finalMsg),
				})
			}
			r.hub.Publish(workspaceID, "agent.thinking", map[string]any{
				"type":     "agent.thinking",
				"groupId":  group.ID,
				"agentId":  agent.ID,
				"thinking": false,
			})
			return
		} else {
			runtimeID = currentRuntimeID
		}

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
				SessionKey:  sessionKey,
				IsOwnerTurn: isOwnerTurn,
				SenderName:  senderName,
				History:     history,
				AgentConfig: agentCfg,
			},
			OwnerUserID: ownerUserID,
			ActorID:     actorID,
			RequestID:   requestID,
			AgentName:   agent.Name,
			ToolCalls:   make(map[string]*im.ContentPart),
		}
		dh.EnqueueTask(active)
	}()
}

func truncateRunes(s string, max int) string {
	clean := strings.TrimSpace(strings.ReplaceAll(s, "\n", " "))
	runes := []rune(clean)
	if len(runes) <= max {
		return clean
	}
	return string(runes[:max]) + "…"
}
