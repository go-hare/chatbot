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
	client                imservice.Client
	hub                   *EventHub
	daemonHub             *daemonws.Hub
	workdirResolver       func(ctx context.Context, groupID string) string
	agentWorkdirResolver  func(ctx context.Context, agentID string) string
	supplementAppender    func(ctx context.Context, active *daemonws.ActiveTask, actorID, senderName, prompt string) bool
	recentMessagesFetcher func(ctx context.Context, groupID, viewerID string, limit int) ([]dto.ChatMessage, error)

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

func (r *AgentResponder) SetWorkdirResolver(fn func(ctx context.Context, groupID string) string) {
	if r == nil {
		return
	}
	r.mu.Lock()
	r.workdirResolver = fn
	r.mu.Unlock()
}

func (r *AgentResponder) resolveGroupWorkdir(ctx context.Context, groupID string) string {
	if r == nil {
		return ""
	}
	groupID = strings.TrimSpace(groupID)
	if groupID == "" {
		return ""
	}
	r.mu.Lock()
	fn := r.workdirResolver
	r.mu.Unlock()
	if fn == nil {
		return ""
	}
	resolveCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	return strings.TrimSpace(fn(resolveCtx, groupID))
}

func (r *AgentResponder) SetAgentWorkdirResolver(fn func(ctx context.Context, agentID string) string) {
	if r == nil {
		return
	}
	r.mu.Lock()
	r.agentWorkdirResolver = fn
	r.mu.Unlock()
}

func (r *AgentResponder) SetSupplementAppender(fn func(ctx context.Context, active *daemonws.ActiveTask, actorID, senderName, prompt string) bool) {
	if r == nil {
		return
	}
	r.mu.Lock()
	r.supplementAppender = fn
	r.mu.Unlock()
}

func (r *AgentResponder) SetRecentMessagesFetcher(fn func(ctx context.Context, groupID, viewerID string, limit int) ([]dto.ChatMessage, error)) {
	if r == nil {
		return
	}
	r.mu.Lock()
	r.recentMessagesFetcher = fn
	r.mu.Unlock()
}

func (r *AgentResponder) resolveAgentWorkdir(ctx context.Context, agentID string) string {
	if r == nil {
		return ""
	}
	agentID = strings.TrimSpace(agentID)
	if agentID == "" {
		return ""
	}
	r.mu.Lock()
	fn := r.agentWorkdirResolver
	r.mu.Unlock()
	if fn == nil {
		return ""
	}
	resolveCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	return strings.TrimSpace(fn(resolveCtx, agentID))
}

func (r *AgentResponder) getDaemonHub() *daemonws.Hub {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.daemonHub
}

// Cancel cancels any in-flight daemon streaming task for the group.
func (r *AgentResponder) Cancel(groupID string) bool {
	return r.CancelByActor(groupID, "")
}

// CancelByActor cancels any in-flight daemon streaming task for groupID and records actorID in the DB audit trail.
func (r *AgentResponder) CancelByActor(groupID, actorID string) bool {
	if r == nil {
		return false
	}
	if dh := r.getDaemonHub(); dh != nil {
		_, cancelled := dh.CancelGroupTaskByActor(groupID, actorID)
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

const MaxAgentHandoffDepth = 3

var broadcastAgentMentionKeywords = []string{
	"@所有agent",
	"@所有 agent",
	"@全部agent",
	"@全部 agent",
	"@all agents",
	"@全体成员",
	"@所有成员",
}

// stripCodeForMentions replaces fenced code blocks (```...```) and inline code spans (`...`)
// with spaces so code examples do not falsely trigger @mentions.
func stripCodeForMentions(input string) string {
	if !strings.ContainsRune(input, '`') {
		return input
	}
	var b strings.Builder
	b.Grow(len(input))
	n := len(input)
	i := 0
	for i < n {
		if i == 0 || input[i-1] == '\n' {
			spaces := 0
			for spaces < 3 && i+spaces < n && input[i+spaces] == ' ' {
				spaces++
			}
			fenceStart := i + spaces
			if fenceStart < n && input[fenceStart] == '`' {
				fenceLen := 0
				for fenceStart+fenceLen < n && input[fenceStart+fenceLen] == '`' {
					fenceLen++
				}
				if fenceLen >= 3 {
					lineEnd := fenceStart + fenceLen
					hasBacktickInInfo := false
					for lineEnd < n && input[lineEnd] != '\n' {
						if input[lineEnd] == '`' {
							hasBacktickInInfo = true
							break
						}
						lineEnd++
					}
					if !hasBacktickInInfo {
						b.WriteByte(' ')
						if lineEnd >= n {
							break
						}
						j := lineEnd + 1
						for j < n {
							nextNL := strings.IndexByte(input[j:], '\n')
							var line string
							if nextNL < 0 {
								line = input[j:]
								j = n
							} else {
								line = input[j : j+nextNL]
								j += nextNL + 1
							}
							trimmed := strings.TrimRight(line, "\r")
							sp := 0
							for sp < 3 && sp < len(trimmed) && trimmed[sp] == ' ' {
								sp++
							}
							closeLen := 0
							for sp+closeLen < len(trimmed) && trimmed[sp+closeLen] == '`' {
								closeLen++
							}
							if closeLen >= fenceLen && strings.TrimSpace(trimmed[sp+closeLen:]) == "" {
								break
							}
						}
						i = j
						continue
					}
				}
			}
		}

		if input[i] == '`' {
			runLen := 0
			for i+runLen < n && input[i+runLen] == '`' {
				runLen++
			}
			search := i + runLen
			closedAt := -1
			for search < n {
				if input[search] == '`' {
					closeRun := 0
					for search+closeRun < n && input[search+closeRun] == '`' {
						closeRun++
					}
					if closeRun == runLen {
						closedAt = search + closeRun
						break
					}
					search += closeRun
				} else {
					search++
				}
			}
			if closedAt > 0 {
				b.WriteByte(' ')
				i = closedAt
				continue
			}
			b.WriteString(input[i : i+runLen])
			i += runLen
			continue
		}

		b.WriteByte(input[i])
		i++
	}
	return b.String()
}

func isASCIIWordOrHyphen(b byte) bool {
	return (b >= 'a' && b <= 'z') ||
		(b >= 'A' && b <= 'Z') ||
		(b >= '0' && b <= '9') ||
		b == '_' || b == '-'
}

func isMentionLeftDisallowed(b byte) bool {
	return isASCIIWordOrHyphen(b) || b == '.'
}

func isMentionRightDisallowed(b byte) bool {
	return isASCIIWordOrHyphen(b) || b == '.' || b == '/'
}

func hasValidMentionRightBoundary(rest, token string) bool {
	if len(token) == 0 || !strings.HasPrefix(rest, token) {
		return false
	}
	if len(rest) == len(token) {
		return true
	}
	if !isASCIIWordOrHyphen(token[len(token)-1]) {
		return true
	}
	return !isMentionRightDisallowed(rest[len(token)])
}

func hasBroadcastAgentMention(prompt string) bool {
	lower := strings.ToLower(stripCodeForMentions(prompt))
	for _, kw := range broadcastAgentMentionKeywords {
		offset := 0
		for offset < len(lower) {
			rel := strings.Index(lower[offset:], kw)
			if rel < 0 {
				break
			}
			pos := offset + rel
			if (pos == 0 || !isMentionLeftDisallowed(lower[pos-1])) && hasValidMentionRightBoundary(lower[pos:], kw) {
				return true
			}
			offset = pos + 1
		}
	}
	return false
}

func dedupSenders(agents []dto.Sender) []dto.Sender {
	out := make([]dto.Sender, 0, len(agents))
	seen := make(map[string]struct{}, len(agents))
	for _, ag := range agents {
		if ag.ID == "" {
			continue
		}
		if _, dup := seen[ag.ID]; dup {
			continue
		}
		seen[ag.ID] = struct{}{}
		out = append(out, ag)
	}
	return out
}

func findExplicitMentionedAgents(agents []dto.Sender, prompt string) []dto.Sender {
	if len(agents) == 0 || prompt == "" {
		return nil
	}
	lower := strings.ToLower(stripCodeForMentions(prompt))
	type preparedAgent struct {
		sender        dto.Sender
		nameLower     string
		badgeLower    string
		platformLower string
	}
	prepared := make([]preparedAgent, len(agents))
	for i, ag := range agents {
		prepared[i] = preparedAgent{
			sender:        ag,
			nameLower:     strings.ToLower(strings.TrimSpace(ag.Name)),
			badgeLower:    strings.ToLower(strings.TrimSpace(ag.Badge)),
			platformLower: strings.ToLower(strings.TrimSpace(ag.Platform)),
		}
	}

	var targets []dto.Sender
	seen := make(map[string]struct{})
	cursor := 0
	for cursor < len(lower) {
		rel := strings.IndexByte(lower[cursor:], '@')
		if rel < 0 {
			break
		}
		pos := cursor + rel
		if pos > 0 && isMentionLeftDisallowed(lower[pos-1]) {
			cursor = pos + 1
			continue
		}
		rest := lower[pos+1:]

		bestIdx := -1
		bestLen := 0
		for i := range prepared {
			n := prepared[i].nameLower
			if n != "" && len(n) > bestLen && hasValidMentionRightBoundary(rest, n) {
				bestIdx = i
				bestLen = len(n)
			}
		}
		if bestIdx < 0 {
			for i := range prepared {
				b := prepared[i].badgeLower
				if b != "" && len(b) > bestLen && hasValidMentionRightBoundary(rest, b) {
					bestIdx = i
					bestLen = len(b)
				}
				p := prepared[i].platformLower
				if p != "" && len(p) > bestLen && hasValidMentionRightBoundary(rest, p) {
					bestIdx = i
					bestLen = len(p)
				}
			}
		}
		if bestIdx >= 0 {
			ag := prepared[bestIdx].sender
			if _, dup := seen[ag.ID]; !dup {
				seen[ag.ID] = struct{}{}
				targets = append(targets, ag)
			}
			cursor = pos + 1 + bestLen
		} else {
			cursor = pos + 1
		}
	}
	return targets
}

func findMentionedAgents(agents []dto.Sender, prompt string) (targets []dto.Sender, mentionedAllAgents bool) {
	if len(agents) == 0 || prompt == "" {
		return nil, false
	}
	if hasBroadcastAgentMention(prompt) {
		return dedupSenders(agents), true
	}
	return findExplicitMentionedAgents(agents, prompt), false
}

func findMentionedAgent(agents []dto.Sender, prompt string) *dto.Sender {
	targets := findExplicitMentionedAgents(agents, prompt)
	if len(targets) == 0 {
		return nil
	}
	return &targets[0]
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

const permissionDeniedNoticeText = "该 Agent 当前设置为私有或未对当前空间授权，仅所有者可调用。"

func isAgentArchived(ag *im.AgentSender) bool {
	return ag != nil && strings.TrimSpace(ag.ArchivedAt) != ""
}

func canInvokeAgent(actorID, workspaceID string, ag *im.AgentSender, fallbackOwnerID string) bool {
	if isAgentArchived(ag) {
		return false
	}
	actorID = strings.TrimSpace(actorID)
	workspaceID = strings.TrimSpace(workspaceID)
	ownerID := strings.TrimSpace(fallbackOwnerID)
	if ag != nil && strings.TrimSpace(ag.OwnerId) != "" {
		ownerID = strings.TrimSpace(ag.OwnerId)
	}
	if ownerID != "" && actorID == ownerID {
		return true
	}
	if ag == nil {
		return false
	}
	mode := strings.ToLower(strings.TrimSpace(ag.PermissionMode))
	if mode != "public_to" {
		return false
	}
	for _, target := range ag.InvocationTargets {
		if target == nil {
			continue
		}
		targetType := strings.ToLower(strings.TrimSpace(target.TargetType))
		targetID := strings.TrimSpace(target.TargetId)
		if targetID == "" {
			continue
		}
		if (targetType == "workspace" && workspaceID != "" && targetID == workspaceID) ||
			(targetType == "member" && actorID != "" && targetID == actorID) {
			return true
		}
	}
	return false
}

func responderRPCContext(actorID, requestID string) context.Context {
	rpcBase := context.Background()
	if actorID != "" {
		rpcBase = metainfo.WithPersistentValue(rpcBase, "user_id", actorID)
	}
	if requestID != "" {
		rpcBase = metainfo.WithPersistentValue(rpcBase, "request_id", requestID)
	}
	return rpcBase
}

func (r *AgentResponder) fetchAgentByID(rpcBase context.Context, actorID, agentID, fallbackOwnerID string) *im.AgentSender {
	if r == nil || r.client == nil || strings.TrimSpace(agentID) == "" {
		return nil
	}
	queryAs := func(base context.Context) *im.AgentSender {
		agentCtx, agentCancel := context.WithTimeout(base, 3*time.Second)
		agResp, agErr := r.client.ListAgents(agentCtx, &im.ListAgentsRequest{WorkspaceId: "all"})
		agentCancel()
		if agErr != nil || agResp == nil {
			return nil
		}
		for _, ag := range agResp.GetAgents() {
			if ag != nil && ag.Id == agentID {
				return ag
			}
		}
		return nil
	}
	if ag := queryAs(rpcBase); ag != nil {
		return ag
	}
	fallbackOwnerID = strings.TrimSpace(fallbackOwnerID)
	if fallbackOwnerID != "" && fallbackOwnerID != strings.TrimSpace(actorID) {
		ownerCtx := metainfo.WithPersistentValue(rpcBase, "user_id", fallbackOwnerID)
		return queryAs(ownerCtx)
	}
	return nil
}

func (r *AgentResponder) fetchAgentsByIDs(
	rpcBase context.Context,
	actorID string,
	candidates []dto.Sender,
	runtimes map[string]string,
	dh *daemonws.Hub,
) map[string]*im.AgentSender {
	byID := make(map[string]*im.AgentSender, len(candidates))
	if r == nil || r.client == nil || len(candidates) == 0 {
		return byID
	}
	loadInto := func(base context.Context) {
		agentCtx, agentCancel := context.WithTimeout(base, 3*time.Second)
		agResp, agErr := r.client.ListAgents(agentCtx, &im.ListAgentsRequest{WorkspaceId: "all"})
		agentCancel()
		if agErr != nil || agResp == nil {
			return
		}
		for _, ag := range agResp.GetAgents() {
			if ag != nil && ag.Id != "" {
				if _, exists := byID[ag.Id]; !exists {
					byID[ag.Id] = ag
				}
			}
		}
	}
	loadInto(rpcBase)

	queriedOwners := map[string]bool{strings.TrimSpace(actorID): true}
	for _, c := range candidates {
		if _, found := byID[c.ID]; found {
			continue
		}
		ownerID := strings.TrimSpace(c.OwnerID)
		if ownerID == "" && dh != nil {
			if rt := runtimes[c.ID]; rt != "" {
				ownerID, _ = dh.RuntimeOwner(rt)
			}
		}
		if ownerID == "" || queriedOwners[ownerID] {
			continue
		}
		queriedOwners[ownerID] = true
		loadInto(metainfo.WithPersistentValue(rpcBase, "user_id", ownerID))
	}
	return byID
}

func (r *AgentResponder) selectOnlineAgent(
	rpcBase context.Context,
	workspaceID, actorID string,
	group dto.ChatGroup,
	prompt string,
	dh *daemonws.Hub,
) (*dto.Sender, string) {
	if dh == nil {
		return nil, ""
	}
	if group.Collab != nil && strings.EqualFold(strings.TrimSpace(group.Collab.Mode), "only") {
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

	effectiveWS := workspaceID
	if effectiveWS == "" {
		effectiveWS = group.WorkspaceID
	}
	byID := r.fetchAgentsByIDs(rpcBase, actorID, onlineAgents, runtimes, dh)
	authorized := make([]dto.Sender, 0, len(onlineAgents))
	for _, m := range onlineAgents {
		fallbackOwner := m.OwnerID
		if fallbackOwner == "" {
			fallbackOwner, _ = dh.RuntimeOwner(runtimes[m.ID])
		}
		if canInvokeAgent(actorID, effectiveWS, byID[m.ID], fallbackOwner) {
			authorized = append(authorized, m)
		}
	}
	if len(authorized) == 0 {
		return nil, ""
	}
	if prompt != "" {
		if mentioned := findMentionedAgent(authorized, prompt); mentioned != nil {
			return mentioned, runtimes[mentioned.ID]
		}
	}
	if group.Collab != nil {
		switch strings.ToLower(strings.TrimSpace(group.Collab.Mode)) {
		case "pair":
			if doerID := strings.TrimSpace(group.Collab.DoerAgentID); doerID != "" {
				for i := range authorized {
					if authorized[i].ID == doerID {
						return &authorized[i], runtimes[doerID]
					}
				}
				return nil, ""
			}
		case "lead":
			if leadID := strings.TrimSpace(group.Collab.LeadAgentID); leadID != "" {
				for i := range authorized {
					if authorized[i].ID == leadID {
						return &authorized[i], runtimes[leadID]
					}
				}
				return nil, ""
			}
		default:
			if leadID := strings.TrimSpace(group.Collab.LeadAgentID); leadID != "" {
				for i := range authorized {
					if authorized[i].ID == leadID {
						return &authorized[i], runtimes[leadID]
					}
				}
			}
		}
	}
	return &authorized[0], runtimes[authorized[0].ID]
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

func (r *AgentResponder) findRepliedAgent(
	rpcBase context.Context,
	workspaceID, groupID string,
	replyToSeq int64,
	agents []dto.Sender,
) *dto.Sender {
	if r == nil || r.client == nil || groupID == "" || len(agents) == 0 {
		return nil
	}
	listCtx, listCancel := context.WithTimeout(rpcBase, 3*time.Second)
	msgResp, msgErr := r.client.ListMessages(listCtx, &im.ListMessagesRequest{
		WorkspaceId: workspaceID,
		GroupId:     groupID,
	})
	listCancel()
	if msgErr != nil || msgResp == nil {
		return nil
	}
	for _, m := range msgResp.GetMessages() {
		if m == nil || m.Seq != replyToSeq || m.Sender == nil {
			continue
		}
		for i := range agents {
			if agents[i].ID == m.Sender.Id {
				return &agents[i]
			}
		}
		return nil
	}
	return nil
}

func (r *AgentResponder) dispatchSingleExplicitTarget(
	rpcBase context.Context,
	dh *daemonws.Hub,
	workspaceID, effectiveWS, actorID, requestID string,
	group dto.ChatGroup,
	target dto.Sender,
	userMsg dto.ChatMessage,
) {
	if senderWakeModeKind(target) == "paused" {
		return
	}
	var (
		runtimeID string
		online    bool
	)
	fallbackOwner := target.OwnerID
	if dh != nil {
		runtimeID, online = dh.OnlineRuntimeForAgent(target.ID)
		if fallbackOwner == "" && runtimeID != "" {
			fallbackOwner, _ = dh.RuntimeOwner(runtimeID)
		}
	}
	ag := r.fetchAgentByID(rpcBase, actorID, target.ID, fallbackOwner)
	if isAgentArchived(ag) {
		return
	}
	if !canInvokeAgent(actorID, effectiveWS, ag, fallbackOwner) {
		r.sendPermissionDeniedNotice(workspaceID, actorID, requestID, group, target, &userMsg.Seq)
		return
	}
	if online {
		r.startDaemonStreamWithOptions(dh, runtimeID, workspaceID, actorID, requestID, group, target, userMsg.Sender.Name, userMsg.Text, userMsg.Attachments, &userMsg.Seq, daemonStreamOptions{
			cancelExisting:  true,
			allowSupplement: true,
		})
		return
	}
	r.sendOfflineNotice(workspaceID, actorID, requestID, group, target, &userMsg.Seq)
}

// TriggerForMessage dispatches real daemon tasks for explicit @mentions (including multi-mention
// and broadcast agent mentions), 1-on-1 DMs, replies to an agent message, or plain group messages
// honoring the group's collaboration mode.
func (r *AgentResponder) TriggerForMessage(workspaceID, actorID, requestID string, group dto.ChatGroup, userMsg dto.ChatMessage) {
	if r == nil || r.client == nil || r.hub == nil {
		return
	}
	agents := groupAgents(group)
	if len(agents) == 0 {
		return
	}

	effectiveWS := workspaceID
	if effectiveWS == "" {
		effectiveWS = group.WorkspaceID
	}

	dh := r.getDaemonHub()
	rpcBase := responderRPCContext(actorID, requestID)

	// 1. Explicit @mentions (single, multiple, or broadcast @所有agent / @all agents).
	targets, mentionedAllAgents := findMentionedAgents(agents, userMsg.Text)
	if len(targets) > 0 {
		activeTargets := make([]dto.Sender, 0, len(targets))
		targetRuntimes := make(map[string]string, len(targets))
		for _, target := range targets {
			if senderWakeModeKind(target) == "paused" {
				continue
			}
			activeTargets = append(activeTargets, target)
			if dh != nil {
				if rt, online := dh.OnlineRuntimeForAgent(target.ID); online {
					targetRuntimes[target.ID] = rt
				}
			}
		}
		if len(activeTargets) == 0 {
			return
		}
		byID := r.fetchAgentsByIDs(rpcBase, actorID, activeTargets, targetRuntimes, dh)
		dispatchedCount := 0
		var authorizedOffline []dto.Sender
		for _, target := range activeTargets {
			rt := targetRuntimes[target.ID]
			fallbackOwner := target.OwnerID
			if fallbackOwner == "" && dh != nil && rt != "" {
				fallbackOwner, _ = dh.RuntimeOwner(rt)
			}
			if isAgentArchived(byID[target.ID]) {
				continue
			}
			if !canInvokeAgent(actorID, effectiveWS, byID[target.ID], fallbackOwner) {
				if !mentionedAllAgents {
					r.sendPermissionDeniedNotice(workspaceID, actorID, requestID, group, target, &userMsg.Seq)
				}
				continue
			}
			if rt != "" {
				r.startDaemonStreamWithOptions(dh, rt, workspaceID, actorID, requestID, group, target, userMsg.Sender.Name, userMsg.Text, userMsg.Attachments, &userMsg.Seq, daemonStreamOptions{
					cancelExisting:  true,
					allowSupplement: true,
				})
				dispatchedCount++
				continue
			}
			if !mentionedAllAgents {
				r.sendOfflineNotice(workspaceID, actorID, requestID, group, target, &userMsg.Seq)
			} else {
				authorizedOffline = append(authorizedOffline, target)
			}
		}
		if mentionedAllAgents && dispatchedCount == 0 && len(authorizedOffline) > 0 {
			r.sendOfflineNotice(workspaceID, actorID, requestID, group, authorizedOffline[0], &userMsg.Seq)
		}
		return
	}

	// 2. Direct message: always target the peer agent.
	if group.IsDirect {
		r.dispatchSingleExplicitTarget(rpcBase, dh, workspaceID, effectiveWS, actorID, requestID, group, agents[0], userMsg)
		return
	}

	// 3. Reply to a specific message: route to the replied-to agent if it is a group agent member.
	if userMsg.ReplyToSeq != nil {
		if repliedAgent := r.findRepliedAgent(rpcBase, effectiveWS, group.ID, *userMsg.ReplyToSeq, agents); repliedAgent != nil {
			r.dispatchSingleExplicitTarget(rpcBase, dh, workspaceID, effectiveWS, actorID, requestID, group, *repliedAgent, userMsg)
			return
		}
	}

	// 4. Plain group message: honor group.Collab mode (only / pair / lead) and wakeMode.
	agent, runtimeID := r.selectOnlineAgent(rpcBase, effectiveWS, actorID, group, "", dh)
	if agent == nil {
		return
	}
	r.startDaemonStreamWithOptions(dh, runtimeID, workspaceID, actorID, requestID, group, *agent, userMsg.Sender.Name, userMsg.Text, userMsg.Attachments, &userMsg.Seq, daemonStreamOptions{
		cancelExisting:  true,
		allowSupplement: true,
	})
}

const IssueStatusInProgress = "in_progress"

// IsIssueAutoStartStatus reports whether an issue in the given status should auto-dispatch its assigned agent.
func IsIssueAutoStartStatus(status string) bool {
	return strings.EqualFold(strings.TrimSpace(status), IssueStatusInProgress)
}

// TriggerForIssue dispatches a real daemon task only when the issue is in_progress
// and at least one authorized agent in the issue group is online.
func (r *AgentResponder) TriggerForIssue(workspaceID, actorID, requestID string, group dto.ChatGroup, issue dto.TeamIssue, openingMsg dto.ChatMessage) {
	if r == nil || r.client == nil || r.hub == nil {
		return
	}
	if !IsIssueAutoStartStatus(issue.Status) {
		return
	}
	if group.Collab != nil && strings.EqualFold(strings.TrimSpace(group.Collab.Mode), "only") {
		return
	}
	dh := r.getDaemonHub()
	if dh == nil || dh.HasActiveGroupTask(group.ID) {
		return
	}
	effectiveWS := workspaceID
	if effectiveWS == "" {
		effectiveWS = group.WorkspaceID
	}
	mentionPrompt := issue.Title + " " + issue.Description
	if group.Collab != nil {
		mode := strings.ToLower(strings.TrimSpace(group.Collab.Mode))
		if (mode == "pair" && strings.TrimSpace(group.Collab.DoerAgentID) != "") ||
			(mode == "lead" && strings.TrimSpace(group.Collab.LeadAgentID) != "") {
			mentionPrompt = ""
		}
	}
	rpcBase := responderRPCContext(actorID, requestID)
	agent, runtimeID := r.selectOnlineAgent(rpcBase, effectiveWS, actorID, group, mentionPrompt, dh)
	if agent == nil {
		return
	}
	prompt := fmt.Sprintf("任务 %s：%s。%s", issue.Identifier, issue.Title, issue.Description)
	r.startDaemonStream(dh, runtimeID, workspaceID, actorID, requestID, group, *agent, openingMsg.Sender.Name, prompt, openingMsg.Attachments, &openingMsg.Seq, true, nil)
}

// TriggerForIssueStatusChange dispatches the initial issue run when an issue transitions into in_progress,
// skipping groups that already have an active task or prior agent message history.
func (r *AgentResponder) TriggerForIssueStatusChange(workspaceID, actorID, requestID string, group dto.ChatGroup, issue dto.TeamIssue, statusMsg dto.ChatMessage) {
	if r == nil || r.client == nil || r.hub == nil {
		return
	}
	if !IsIssueAutoStartStatus(issue.Status) {
		return
	}
	if group.Collab != nil && strings.EqualFold(strings.TrimSpace(group.Collab.Mode), "only") {
		return
	}
	dh := r.getDaemonHub()
	if dh == nil || dh.HasActiveGroupTask(group.ID) {
		return
	}
	effectiveWS := workspaceID
	if effectiveWS == "" {
		effectiveWS = group.WorkspaceID
	}
	rpcBase := responderRPCContext(actorID, requestID)
	hasHistory, err := r.groupHasAgentMessage(rpcBase, effectiveWS, group.ID)
	if err != nil {
		slog.Warn("检查任务群历史 Agent 消息失败，跳过状态变更自动启动", "group_id", group.ID, "issue_id", issue.ID, "error", err)
		return
	}
	if hasHistory {
		return
	}
	r.TriggerForIssue(workspaceID, actorID, requestID, group, issue, statusMsg)
}

func (r *AgentResponder) groupHasAgentMessage(rpcBase context.Context, workspaceID, groupID string) (bool, error) {
	if r == nil || r.client == nil || strings.TrimSpace(groupID) == "" {
		return false, nil
	}
	listCtx, listCancel := context.WithTimeout(rpcBase, 3*time.Second)
	defer listCancel()
	msgResp, err := r.client.ListMessages(listCtx, &im.ListMessagesRequest{
		WorkspaceId: workspaceID,
		GroupId:     groupID,
	})
	if err != nil {
		return false, err
	}
	if msgResp == nil {
		return false, nil
	}
	for _, m := range msgResp.GetMessages() {
		if m != nil && m.Sender != nil && strings.EqualFold(strings.TrimSpace(m.Sender.Kind), "agent") {
			return true, nil
		}
	}
	return false, nil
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
	if senderWakeModeKind(agent) == "paused" {
		notifyFail("Agent 已归档或已暂停，跳过本次定时任务")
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
	r.sendNotice(workspaceID, actorID, requestID, group, agent, replyToSeq, offlineReplyText(agent.Name))
}

func (r *AgentResponder) sendPermissionDeniedNotice(
	workspaceID, actorID, requestID string,
	group dto.ChatGroup,
	agent dto.Sender,
	replyToSeq *int64,
) {
	r.sendNotice(workspaceID, actorID, requestID, group, agent, replyToSeq, permissionDeniedNoticeText)
}

func (r *AgentResponder) sendNotice(
	workspaceID, actorID, requestID string,
	group dto.ChatGroup,
	agent dto.Sender,
	replyToSeq *int64,
	noticeText string,
) {
	if r.isClosed() {
		return
	}
	go func() {
		rpcBase := responderRPCContext(actorID, requestID)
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
			slog.Warn("创建提示消息占位失败", "group_id", group.ID, "agent_id", agent.ID, "error", err)
			return
		}
		r.hub.PublishGroupEvent(&group, workspaceID, "message.created", map[string]any{
			"type":        "message.created",
			"workspaceId": workspaceID,
			"groupId":     group.ID,
			"message":     dto.FromMessage(shell),
		})

		finCtx, finCancel := context.WithTimeout(rpcBase, 3*time.Second)
		finalMsg, err := r.client.FinalizeStreamingMessage(finCtx, &im.FinalizeStreamingMessageRequest{
			WorkspaceId: workspaceID,
			GroupId:     group.ID,
			MessageId:   shell.Id,
			Text:        noticeText,
			Parts:       []*im.ContentPart{{Type: "text", Text: noticeText}},
			Status:      "error",
		})
		finCancel()
		if err != nil {
			slog.Warn("写入提示消息失败", "group_id", group.ID, "message_id", shell.Id, "error", err)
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

// ContextResetOpKeyPrefix marks server-issued system messages that start a new
// conversation context boundary inside a group.
const ContextResetOpKeyPrefix = "sys:context_reset:"

type daemonTaskContext struct {
	authorized            bool
	history               []daemonws.HistoryMessage
	knowledgeFiles        []daemonws.TaskKnowledgeFile
	agentCfg              daemonws.TaskAgentConfig
	ownerID               string
	isOwnerTurn           bool
	toolDetailsVisibility string
	contextResetSeq       int64
}

const maxTaskKnowledgeFiles = 50

func formatAttachmentOnlyLabel(attachments []*im.MessageAttachment) string {
	if len(attachments) == 0 {
		return ""
	}
	names := make([]string, 0, len(attachments))
	for _, att := range attachments {
		if att == nil {
			continue
		}
		name := strings.TrimSpace(att.Name)
		if name == "" {
			name = "文件"
		}
		names = append(names, name)
	}
	if len(names) == 0 {
		return ""
	}
	return "[附件: " + strings.Join(names, ", ") + "]"
}

func (r *AgentResponder) fetchDaemonTaskContext(
	rpcBase context.Context,
	workspaceID, actorID, groupID, runtimeID, skipMessageID string,
	agent dto.Sender,
	dh *daemonws.Hub,
	forceNonOwnerTurn bool,
	sourceOwnerID string,
) daemonTaskContext {
	fallbackOwner := agent.OwnerID
	if fallbackOwner == "" && dh != nil && runtimeID != "" {
		fallbackOwner, _ = dh.RuntimeOwner(runtimeID)
	}

	// Fetch authoritative agent details first to enforce authorization (TOCTOU defense).
	ownerID := fallbackOwner
	agentCfg := daemonws.TaskAgentConfig{}
	toolDetailsVisibility := ""
	ag := r.fetchAgentByID(rpcBase, actorID, agent.ID, fallbackOwner)
	if ag != nil {
		if ag.OwnerId != "" {
			ownerID = ag.OwnerId
		}
		toolDetailsVisibility = strings.TrimSpace(ag.ToolDetailsVisibility)
		agentCfg = daemonws.TaskAgentConfig{
			Instructions:       ag.Instructions,
			Model:              ag.Model,
			ThinkingLevel:      ag.ThinkingLevel,
			MaxConcurrentTasks: int(ag.MaxConcurrentTasks),
			CustomArgs:         ag.CustomArgs_,
			MCPConfigJSON:      ag.McpConfigJson,
		}
	}

	if !canInvokeAgent(actorID, workspaceID, ag, ownerID) {
		return daemonTaskContext{
			authorized: false,
			ownerID:    ownerID,
		}
	}
	if forceNonOwnerTurn && !canInvokeAgent(sourceOwnerID, workspaceID, ag, ownerID) {
		return daemonTaskContext{
			authorized: false,
			ownerID:    ownerID,
		}
	}

	isOwnerTurn := !forceNonOwnerTurn && ownerID != "" && ownerID == actorID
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
		// Non-owner task config hardening: strip custom env/args and force empty MCP object
		// so Claude Code enforces --strict-mcp-config with zero host MCP inheritance.
		agentCfg.CustomEnv = nil
		agentCfg.CustomArgs = nil
		agentCfg.MCPConfigJSON = "{}"
		if forceNonOwnerTurn {
			toolDetailsVisibility = "restricted"
		}
	}

	// Fetch recent group messages (last 10 non-empty messages after the latest context reset) for history.
	// Prefer bounded indexed pagination (last 200 rows) to avoid unbounded full-group scans.
	const taskHistoryScanLimit = 200
	var history []daemonws.HistoryMessage
	var contextResetSeq int64
	r.mu.Lock()
	recentFetcher := r.recentMessagesFetcher
	r.mu.Unlock()
	if recentFetcher != nil {
		listCtx, listCancel := context.WithTimeout(rpcBase, 3*time.Second)
		recentMsgs, recentErr := recentFetcher(listCtx, groupID, actorID, taskHistoryScanLimit)
		listCancel()
		if recentErr == nil {
			for _, m := range recentMsgs {
				if m.Kind == "system" && strings.HasPrefix(m.OpKey, ContextResetOpKeyPrefix) {
					contextResetSeq = m.Seq
					history = history[:0]
					continue
				}
				if (skipMessageID != "" && m.ID == skipMessageID) || m.Status == "recalled" {
					continue
				}
				text := strings.TrimSpace(m.Text)
				if text == "" {
					if len(m.Attachments) > 0 {
						names := make([]string, 0, len(m.Attachments))
						for _, a := range m.Attachments {
							if n := strings.TrimSpace(a.Name); n != "" {
								names = append(names, n)
							}
						}
						if len(names) > 0 {
							text = "[附件: " + strings.Join(names, ", ") + "]"
						}
					}
					if text == "" {
						continue
					}
				}
				history = append(history, daemonws.HistoryMessage{
					SenderName: m.Sender.Name,
					SenderKind: m.Sender.Kind,
					Text:       text,
				})
			}
			if len(history) > 10 {
				history = history[len(history)-10:]
			}
		} else {
			recentFetcher = nil
		}
	}
	if recentFetcher == nil {
		listCtx, listCancel := context.WithTimeout(rpcBase, 3*time.Second)
		msgResp, msgErr := r.client.ListMessages(listCtx, &im.ListMessagesRequest{
			WorkspaceId: workspaceID,
			GroupId:     groupID,
		})
		listCancel()
		if msgErr == nil && msgResp != nil {
			allMsgs := msgResp.GetMessages()
			if len(allMsgs) > taskHistoryScanLimit {
				allMsgs = allMsgs[len(allMsgs)-taskHistoryScanLimit:]
			}
			for _, m := range allMsgs {
				if m == nil {
					continue
				}
				if m.Kind == "system" && strings.HasPrefix(m.OpKey, ContextResetOpKeyPrefix) {
					contextResetSeq = m.Seq
					history = history[:0]
					continue
				}
				if (skipMessageID != "" && m.Id == skipMessageID) || m.Status == "recalled" {
					continue
				}
				text := strings.TrimSpace(m.Text)
				if text == "" {
					text = formatAttachmentOnlyLabel(m.Attachments)
					if text == "" {
						continue
					}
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
	}

	// Fetch group knowledge files (latest 50) for task context.
	var knowledgeFiles []daemonws.TaskKnowledgeFile
	if groupID != "" {
		kbCtx, kbCancel := context.WithTimeout(rpcBase, 2*time.Second)
		kbResp, kbErr := r.client.ListKnowledgeFiles(kbCtx, &im.ListKnowledgeFilesRequest{
			WorkspaceId: workspaceID,
			GroupId:     groupID,
		})
		kbCancel()
		if kbErr == nil && kbResp != nil {
			rawFiles := make([]*im.KnowledgeFile, 0, len(kbResp.GetFiles()))
			for _, f := range kbResp.GetFiles() {
				if f != nil {
					rawFiles = append(rawFiles, f)
				}
			}
			if len(rawFiles) > maxTaskKnowledgeFiles {
				if rawFiles[0].UploadedAt != "" && rawFiles[len(rawFiles)-1].UploadedAt != "" &&
					rawFiles[0].UploadedAt > rawFiles[len(rawFiles)-1].UploadedAt {
					rawFiles = rawFiles[:maxTaskKnowledgeFiles]
				} else {
					rawFiles = rawFiles[len(rawFiles)-maxTaskKnowledgeFiles:]
				}
			}
			if len(rawFiles) > 0 {
				knowledgeFiles = make([]daemonws.TaskKnowledgeFile, 0, len(rawFiles))
				for _, f := range rawFiles {
					addedByName := ""
					if f.UploadedBy != nil {
						addedByName = strings.TrimSpace(f.UploadedBy.Name)
					}
					knowledgeFiles = append(knowledgeFiles, daemonws.TaskKnowledgeFile{
						ID:          f.Id,
						Name:        f.Name,
						MimeType:    f.MimeType,
						Size:        f.Bytes,
						URL:         f.Url,
						AddedByName: addedByName,
					})
				}
			}
		}
	}

	return daemonTaskContext{
		authorized:            true,
		history:               history,
		knowledgeFiles:        knowledgeFiles,
		agentCfg:              agentCfg,
		ownerID:               ownerID,
		isOwnerTurn:           isOwnerTurn,
		toolDetailsVisibility: toolDetailsVisibility,
		contextResetSeq:       contextResetSeq,
	}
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

func buildCollabRoleContext(group dto.ChatGroup, agent dto.Sender) string {
	if group.Collab == nil {
		return ""
	}
	mode := strings.ToLower(strings.TrimSpace(group.Collab.Mode))
	rules := strings.TrimSpace(group.Collab.Rules)
	if mode == "own" {
		if rules == "" {
			return ""
		}
		return fmt.Sprintf("【群自定义协作规则】\n%s", rules)
	}
	memberName := func(id string) string {
		for _, m := range group.Members {
			if m.ID == id && strings.TrimSpace(m.Name) != "" {
				return strings.TrimSpace(m.Name)
			}
		}
		return id
	}

	var roleText string
	switch mode {
	case "pair":
		doerID := strings.TrimSpace(group.Collab.DoerAgentID)
		checkerID := strings.TrimSpace(group.Collab.CheckerAgentID)
		switch agent.ID {
		case doerID:
			if checkerID != "" && checkerID != agent.ID {
				roleText = fmt.Sprintf("【协作角色：执行者（做审配合）】你负责完成本群任务的实现与产出。你完成后，系统会自动交给审核者「%s」进行评审，请清晰说明改动、结论与验证结果。", memberName(checkerID))
			} else {
				roleText = "【协作角色：执行者（做审配合）】你负责完成本群任务的实现与产出，请清晰说明改动、结论与验证结果。"
			}
		case checkerID:
			if doerID != "" && doerID != agent.ID {
				roleText = fmt.Sprintf("【协作角色：审核者（做审配合）】你负责审阅执行者「%s」的产出，检查正确性、边界条件与风险，给出明确审核结论与可执行的修改建议。", memberName(doerID))
			} else {
				roleText = "【协作角色：审核者（做审配合）】你负责审阅本群产出，检查正确性、边界条件与风险，给出明确审核结论与可执行的修改建议。"
			}
		}
	case "lead":
		leadID := strings.TrimSpace(group.Collab.LeadAgentID)
		if agent.ID == leadID {
			var peerMentions []string
			for _, m := range group.Members {
				if m.Kind == "agent" && m.ID != agent.ID && senderWakeModeKind(m) != "paused" {
					name := strings.TrimSpace(m.Name)
					if name == "" {
						name = m.ID
					}
					peerMentions = append(peerMentions, "@"+name)
				}
			}
			if len(peerMentions) > 0 {
				roleText = fmt.Sprintf("【协作角色：管家（管家派活）】你负责统筹本群任务并协调团队成员（%s）。需要分工时，直接在回复中使用 @成员名 指派任务；成员完成后会向你汇报，由你汇总结果。", strings.Join(peerMentions, "、"))
			} else {
				roleText = "【协作角色：管家（管家派活）】你负责统筹本群任务并推进落地。"
			}
		} else if leadID != "" {
			roleText = fmt.Sprintf("【协作角色：团队成员（管家派活）】本群由管家「%s」统筹协调。请专注完成被分派的子任务，并给出简洁清晰的进展与结果以便管家汇总。", memberName(leadID))
		}
	}
	if rules != "" {
		if roleText != "" {
			roleText += "\n群协作规则：" + rules
		} else {
			roleText = "群协作规则：" + rules
		}
	}
	return roleText
}

// OnAgentReplyCompleted triggers loop-guarded agent-to-agent handoffs after an agent completes a reply:
// Priority 1: explicit @mention targeting another agent (broadcast mentions ignored).
// Priority 2: pair mode Doer -> Checker automatic handoff.
// Priority 3: lead mode Worker -> Lead report-back when handoffDepth > 0.
func (r *AgentResponder) OnAgentReplyCompleted(active *daemonws.ActiveTask, finalMsg dto.ChatMessage) {
	if r == nil || active == nil || r.client == nil || r.hub == nil || r.isClosed() {
		return
	}
	if finalMsg.Status != "sent" || strings.TrimSpace(finalMsg.Text) == "" {
		return
	}
	if active.HandoffDepth >= MaxAgentHandoffDepth {
		return
	}
	dh := r.getDaemonHub()
	if dh == nil {
		return
	}

	workspaceID := active.Task.WorkspaceID
	groupID := active.Task.GroupID
	sourceAgentID := active.Task.AgentID
	sourceAgentName := strings.TrimSpace(active.AgentName)
	if sourceAgentName == "" {
		sourceAgentName = strings.TrimSpace(finalMsg.Sender.Name)
	}
	if sourceAgentName == "" {
		sourceAgentName = sourceAgentID
	}
	actorID := active.ActorID
	requestID := active.RequestID
	sourceOwnerID := strings.TrimSpace(active.OwnerUserID)
	sourceIsOwnerTurn := active.IsOwnerTurn
	currentDepth := active.HandoffDepth
	nextDepth := currentDepth + 1
	replySeq := finalMsg.Seq
	replyToSeq := &replySeq
	replyText := finalMsg.Text

	go func() {
		if r.isClosed() {
			return
		}
		rpcBase := responderRPCContext(actorID, requestID)
		wsReq := workspaceID
		if wsReq == "" {
			wsReq = "all"
		}
		grpCtx, grpCancel := context.WithTimeout(rpcBase, 3*time.Second)
		grpResp, grpErr := r.client.GetGroup(grpCtx, &im.GetGroupRequest{
			WorkspaceId: wsReq,
			GroupId:     groupID,
		})
		grpCancel()
		if grpErr != nil || grpResp == nil {
			return
		}
		group := dto.FromGroup(grpResp)
		effectiveWS := workspaceID
		if effectiveWS == "" {
			effectiveWS = group.WorkspaceID
		}

		allAgents := groupAgents(group)
		otherAgents := make([]dto.Sender, 0, len(allAgents))
		otherByID := make(map[string]dto.Sender, len(allAgents))
		onlineRuntimes := make(map[string]string, len(allAgents))
		for _, m := range allAgents {
			if m.ID == sourceAgentID || senderWakeModeKind(m) == "paused" {
				continue
			}
			otherAgents = append(otherAgents, m)
			otherByID[m.ID] = m
			if rt, online := dh.OnlineRuntimeForAgent(m.ID); online {
				onlineRuntimes[m.ID] = rt
			}
		}
		if len(otherAgents) == 0 {
			return
		}

		byID := r.fetchAgentsByIDs(rpcBase, actorID, otherAgents, onlineRuntimes, dh)
		canDispatchTarget := func(target dto.Sender) (runtimeID string, allowed bool, forceNonOwnerTurn bool) {
			rt, online := onlineRuntimes[target.ID]
			if !online || rt == "" {
				return "", false, false
			}
			fallbackOwner := strings.TrimSpace(target.OwnerID)
			if fallbackOwner == "" {
				fallbackOwner, _ = dh.RuntimeOwner(rt)
			}
			targetAg := byID[target.ID]
			targetOwnerID := fallbackOwner
			if targetAg != nil && strings.TrimSpace(targetAg.OwnerId) != "" {
				targetOwnerID = strings.TrimSpace(targetAg.OwnerId)
			}
			if !canInvokeAgent(actorID, effectiveWS, targetAg, targetOwnerID) {
				return "", false, false
			}
			crossOwnerOrNonOwner := !sourceIsOwnerTurn || sourceOwnerID == "" || sourceOwnerID != targetOwnerID
			if crossOwnerOrNonOwner {
				if !canInvokeAgent(sourceOwnerID, effectiveWS, targetAg, targetOwnerID) {
					return "", false, false
				}
			}
			return rt, true, crossOwnerOrNonOwner
		}

		// Priority 1: Explicit individual agent-to-agent @mentions (broadcast keywords ignored; self-mentions excluded).
		mentioned := findExplicitMentionedAgents(allAgents, replyText)
		dispatched := 0
		for _, candidate := range mentioned {
			target, ok := otherByID[candidate.ID]
			if !ok {
				continue
			}
			rt, allowed, forceNonOwner := canDispatchTarget(target)
			if !allowed {
				continue
			}
			r.startDaemonStreamWithOptions(
				dh, rt, effectiveWS, actorID, requestID, group, target,
				sourceAgentName, replyText, nil, replyToSeq,
				daemonStreamOptions{
					forceNonOwnerTurn: forceNonOwner,
					sourceOwnerID:     sourceOwnerID,
					handoffDepth:      nextDepth,
				},
			)
			dispatched++
		}
		if dispatched > 0 {
			return
		}

		if group.Collab == nil {
			return
		}
		mode := strings.ToLower(strings.TrimSpace(group.Collab.Mode))

		// Priority 2: pair ("做审配合") Doer -> Checker automatic handoff.
		if mode == "pair" && strings.TrimSpace(group.Collab.DoerAgentID) == sourceAgentID {
			checkerID := strings.TrimSpace(group.Collab.CheckerAgentID)
			if checkerID != "" && checkerID != sourceAgentID {
				if checker, ok := otherByID[checkerID]; ok {
					if rt, allowed, forceNonOwner := canDispatchTarget(checker); allowed {
						reviewPrompt := fmt.Sprintf("执行者「%s」已完成本轮输出，请按审核者角色审阅以下内容并给出审核结论与修改建议：\n\n%s", sourceAgentName, replyText)
						r.startDaemonStreamWithOptions(
							dh, rt, effectiveWS, actorID, requestID, group, checker,
							sourceAgentName, reviewPrompt, nil, replyToSeq,
							daemonStreamOptions{
								forceNonOwnerTurn: forceNonOwner,
								sourceOwnerID:     sourceOwnerID,
								handoffDepth:      nextDepth,
							},
						)
						return
					}
				}
			}
		}

		// Priority 3: lead ("管家派活") Worker -> Lead report-back.
		if mode == "lead" && currentDepth > 0 {
			leadID := strings.TrimSpace(group.Collab.LeadAgentID)
			if leadID != "" && leadID != sourceAgentID {
				if lead, ok := otherByID[leadID]; ok {
					if rt, allowed, forceNonOwner := canDispatchTarget(lead); allowed {
						reportPrompt := fmt.Sprintf("成员「%s」已完成分派任务并汇报如下，请按管家角色汇总结果或决定下一步：\n\n%s", sourceAgentName, replyText)
						r.startDaemonStreamWithOptions(
							dh, rt, effectiveWS, actorID, requestID, group, lead,
							sourceAgentName, reportPrompt, nil, replyToSeq,
							daemonStreamOptions{
								forceNonOwnerTurn: forceNonOwner,
								sourceOwnerID:     sourceOwnerID,
								handoffDepth:      nextDepth,
							},
						)
						return
					}
				}
			}
		}
	}()
}

type daemonStreamOptions struct {
	cancelExisting    bool
	allowSupplement   bool
	yieldIfBusy       bool
	forceNonOwnerTurn bool
	sourceOwnerID     string
	handoffDepth      int
	onTerminal        func(status, messageID, errMsg string)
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
	r.startDaemonStreamWithOptions(
		dh,
		runtimeID,
		workspaceID,
		actorID,
		requestID,
		group,
		agent,
		senderName,
		prompt,
		attachments,
		replyToSeq,
		daemonStreamOptions{
			cancelExisting: cancelExisting,
			yieldIfBusy:    !cancelExisting,
			onTerminal:     onTerminal,
		},
	)
}

func (r *AgentResponder) startDaemonStreamWithOptions(
	dh *daemonws.Hub,
	runtimeID, workspaceID, actorID, requestID string,
	group dto.ChatGroup,
	agent dto.Sender,
	senderName, prompt string,
	attachments []dto.MessageAttachment,
	replyToSeq *int64,
	opts daemonStreamOptions,
) {
	if r.isClosed() {
		if opts.onTerminal != nil {
			opts.onTerminal("failed", "", "网关正在关闭")
		}
		return
	}
	if opts.yieldIfBusy && dh.HasActiveGroupTask(group.ID) {
		if opts.onTerminal != nil {
			opts.onTerminal("skipped_busy", "", checkinBusyErrMsg)
		}
		return
	}

	effectiveWS := workspaceID
	if effectiveWS == "" {
		effectiveWS = group.WorkspaceID
	}
	taskAttachments := toTaskAttachments(attachments)

	go func() {
		rpcBase := responderRPCContext(actorID, requestID)

		if opts.yieldIfBusy && dh.HasActiveGroupTask(group.ID) {
			if opts.onTerminal != nil {
				opts.onTerminal("skipped_busy", "", checkinBusyErrMsg)
			}
			return
		}

		// Authoritative authorization + config/history fetch before creating streaming shell (TOCTOU defense).
		taskCtx := r.fetchDaemonTaskContext(rpcBase, effectiveWS, actorID, group.ID, runtimeID, "", agent, dh, opts.forceNonOwnerTurn, opts.sourceOwnerID)
		if !taskCtx.authorized {
			if opts.onTerminal != nil {
				opts.onTerminal("failed", "", permissionDeniedNoticeText)
			}
			return
		}
		if roleCtx := buildCollabRoleContext(group, agent); roleCtx != "" {
			if strings.TrimSpace(taskCtx.agentCfg.Instructions) != "" {
				taskCtx.agentCfg.Instructions = strings.TrimSpace(taskCtx.agentCfg.Instructions) + "\n\n" + roleCtx
			} else {
				taskCtx.agentCfg.Instructions = roleCtx
			}
		}

		taskWorkdir := ""
		if taskCtx.isOwnerTurn {
			taskWorkdir = r.resolveGroupWorkdir(rpcBase, group.ID)
			if taskWorkdir == "" {
				taskWorkdir = r.resolveAgentWorkdir(rpcBase, agent.ID)
			}
		}

		sessionKey := "sandbox:" + group.ID + ":" + agent.ID
		if taskCtx.isOwnerTurn {
			sessionKey = group.ID + ":" + agent.ID
		}
		if taskCtx.contextResetSeq > 0 {
			sessionKey = fmt.Sprintf("%s:r%d", sessionKey, taskCtx.contextResetSeq)
		}

		if opts.allowSupplement && len(attachments) == 0 {
			r.mu.Lock()
			appender := r.supplementAppender
			r.mu.Unlock()
			if appender != nil {
				if running, hasRunning := dh.FindRunningTaskByGroupAgent(group.ID, agent.ID); hasRunning &&
					running.IsOwnerTurn == taskCtx.isOwnerTurn &&
					running.Task.SessionKey == sessionKey &&
					dh.RuntimeSupports(running.Task.RuntimeID, "task_supplement") {
					supSender := strings.TrimSpace(senderName)
					if supSender == "" {
						supSender = actorID
					}
					if appender(rpcBase, running, actorID, supSender, prompt) {
						return
					}
				}
			}
		}

		if opts.cancelExisting {
			dh.CancelGroupAgentTask(group.ID, agent.ID)
		} else if opts.yieldIfBusy && dh.HasActiveGroupTask(group.ID) {
			if opts.onTerminal != nil {
				opts.onTerminal("skipped_busy", "", checkinBusyErrMsg)
			}
			return
		}

		if currentRuntimeID, stillOnline := dh.OnlineRuntimeForAgent(agent.ID); !stillOnline {
			if opts.onTerminal != nil {
				opts.onTerminal("failed", "", offlineReplyText(agent.Name))
			}
			return
		} else {
			runtimeID = currentRuntimeID
		}

		shell, err := r.createStreamingShell(rpcBase, workspaceID, group, agent, replyToSeq)
		if err != nil {
			if opts.onTerminal != nil {
				opts.onTerminal("failed", "", "创建流式消息失败: "+err.Error())
			}
			return
		}
		if strings.TrimSpace(senderName) == "" {
			senderName = actorID
		}
		ownerUserID := taskCtx.ownerID
		if ownerUserID == "" {
			ownerUserID, _ = dh.RuntimeOwner(runtimeID)
		}

		// Re-check busy state right before enqueueing for non-preemptive check-ins, finalizing shell if raced.
		if opts.yieldIfBusy && dh.HasActiveGroupTask(group.ID) {
			finCtx, finCancel := context.WithTimeout(rpcBase, 3*time.Second)
			finalMsg, fErr := r.client.FinalizeStreamingMessage(finCtx, &im.FinalizeStreamingMessageRequest{
				WorkspaceId: workspaceID,
				GroupId:     group.ID,
				MessageId:   shell.Id,
				Text:        "",
				Status:      "cancelled",
			})
			finCancel()
			if fErr == nil {
				r.hub.PublishGroupEvent(&group, workspaceID, "message.completed", map[string]any{
					"type":        "message.completed",
					"workspaceId": workspaceID,
					"groupId":     group.ID,
					"messageId":   shell.Id,
					"status":      "cancelled",
					"message":     dto.FromMessage(finalMsg),
				})
			}
			r.hub.PublishGroupEvent(&group, workspaceID, "agent.thinking", map[string]any{
				"type":     "agent.thinking",
				"groupId":  group.ID,
				"agentId":  agent.ID,
				"thinking": false,
			})
			if opts.onTerminal != nil {
				opts.onTerminal("skipped_busy", "", checkinBusyErrMsg)
			}
			return
		}

		eventTopics, isPrivateEvent := GroupEventTopics(&group, workspaceID)
		taskID := "task-" + strings.ReplaceAll(uuid.NewString(), "-", "")[:12]
		active := &daemonws.ActiveTask{
			Task: daemonws.DaemonTask{
				TaskID:         taskID,
				RuntimeID:      runtimeID,
				AgentID:        agent.ID,
				Platform:       agent.Platform,
				WorkspaceID:    workspaceID,
				GroupID:        group.ID,
				GroupName:      group.Name,
				GroupTopic:     group.Topic,
				GroupRules:     strings.TrimSpace(group.Rules),
				MessageID:      shell.Id,
				Prompt:         prompt,
				Attachments:    taskAttachments,
				KnowledgeFiles: taskCtx.knowledgeFiles,
				SessionKey:     sessionKey,
				IsOwnerTurn:    taskCtx.isOwnerTurn,
				Workdir:        taskWorkdir,
				SenderName:     senderName,
				History:        taskCtx.history,
				AgentConfig:    taskCtx.agentCfg,
			},
			OwnerUserID:           ownerUserID,
			ActorID:               actorID,
			RequestID:             requestID,
			AgentName:             agent.Name,
			ToolDetailsVisibility: taskCtx.toolDetailsVisibility,
			IsOwnerTurn:           taskCtx.isOwnerTurn,
			EventTopics:           eventTopics,
			IsPrivateEvent:        isPrivateEvent,
			ToolCalls:             make(map[string]*dto.ContentPart),
			HandoffDepth:          opts.handoffDepth,
			OnTerminal:            opts.onTerminal,
		}

		enqueued := false
		if currentRuntimeID, stillOnline := dh.OnlineRuntimeForAgent(agent.ID); stillOnline {
			active.Task.RuntimeID = currentRuntimeID
			enqueued = dh.EnqueueTaskIfOnline(active)
		}
		if !enqueued {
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
			if opts.onTerminal != nil {
				opts.onTerminal("failed", shell.Id, errText)
			}
			return
		}
	}()
}
