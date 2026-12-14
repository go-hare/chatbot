package scheduler

import (
	"cmp"
	"context"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"chatbot/backend/gateway/dto"
	"chatbot/backend/kitex_gen/im"
	"github.com/bytedance/gopkg/cloud/metainfo"
)

const (
	maxCheckinUnreadMessages = 30
	maxCheckinMessageRunes   = 600
)

func (e *Engine) releaseRunningCheckin(key string) {
	e.mu.Lock()
	delete(e.runningCheckins, key)
	e.mu.Unlock()
}

func findGroupAgentMember(group dto.ChatGroup, agentID string) (dto.Sender, bool) {
	for _, m := range group.Members {
		if m.ID == agentID && (m.Kind == "" || m.Kind == "agent") {
			return m, true
		}
	}
	return dto.Sender{}, false
}

// SyncAgentCheckinBaseline initializes or clears per-group check-in cursors when an agent's wakeMode changes.
func (e *Engine) SyncAgentCheckinBaseline(ctx context.Context, ownerID, agentID, wakeModeKind string) {
	if e == nil || e.store == nil {
		return
	}
	agentID = strings.TrimSpace(agentID)
	if agentID == "" {
		return
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if strings.ToLower(strings.TrimSpace(wakeModeKind)) != "checkin" {
		if err := e.store.DeleteCheckinCursorsForAgent(ctx, agentID); err != nil {
			slog.Warn("清理 Agent 定时巡检游标失败", "agent_id", agentID, "error", err)
		}
		return
	}
	ownerID = strings.TrimSpace(ownerID)
	if e.imClient == nil || ownerID == "" {
		return
	}

	rpcCtx := metainfo.WithPersistentValue(ctx, "user_id", ownerID)
	grpResp, err := e.imClient.ListGroups(rpcCtx, &im.ListGroupsRequest{WorkspaceId: "all"})
	if err != nil {
		slog.Warn("初始化定时巡检基线时拉取群聊失败", "owner_id", ownerID, "agent_id", agentID, "error", err)
		return
	}
	now := e.now()
	for _, rawGrp := range grpResp.GetGroups() {
		if rawGrp == nil {
			continue
		}
		grp := dto.FromGroup(rawGrp)
		if _, ok := findGroupAgentMember(grp, agentID); !ok {
			continue
		}
		if _, err := e.store.UpsertCheckinCursor(ctx, AgentCheckinCursor{
			AgentID:        agentID,
			GroupID:        grp.ID,
			WorkspaceID:    grp.WorkspaceID,
			LastCheckedSeq: grp.LastSeq,
			LastCheckinAt:  now,
			LastStatus:     CheckinStatusBaseline,
			UpdatedAt:      now,
		}); err != nil {
			slog.Warn("写入定时巡检基线游标失败", "agent_id", agentID, "group_id", grp.ID, "error", err)
		}
	}
}

// TickCheckins evaluates all online agents configured with wakeMode.kind == "checkin".
func (e *Engine) TickCheckins(ctx context.Context) {
	if e == nil || e.store == nil || e.imClient == nil {
		return
	}
	if ctx == nil {
		ctx = context.Background()
	}
	lister, ok := e.presence.(OnlineAgentLister)
	if !ok {
		return
	}
	checkinResponder, ok := e.responder.(CheckinResponder)
	if !ok {
		return
	}

	online := lister.ListOnlineAgents()
	if len(online) == 0 {
		return
	}

	byOwner := make(map[string]map[string]struct{})
	for _, ref := range online {
		ownerID := strings.TrimSpace(ref.OwnerID)
		agentID := strings.TrimSpace(ref.AgentID)
		if ownerID == "" || agentID == "" {
			continue
		}
		set := byOwner[ownerID]
		if set == nil {
			set = make(map[string]struct{})
			byOwner[ownerID] = set
		}
		set[agentID] = struct{}{}
	}
	if len(byOwner) == 0 {
		return
	}

	ownerIDs := make([]string, 0, len(byOwner))
	for ownerID := range byOwner {
		ownerIDs = append(ownerIDs, ownerID)
	}
	slices.Sort(ownerIDs)

	for _, ownerID := range ownerIDs {
		if ctx.Err() != nil {
			return
		}
		rpcCtx := metainfo.WithPersistentValue(ctx, "user_id", ownerID)
		agResp, err := e.imClient.ListAgents(rpcCtx, &im.ListAgentsRequest{WorkspaceId: "all"})
		if err != nil {
			slog.Warn("定时巡检拉取 Agent 列表失败", "owner_id", ownerID, "error", err)
			continue
		}
		onlineSet := byOwner[ownerID]
		qualifying := make([]*im.AgentSender, 0)
		for _, ag := range agResp.GetAgents() {
			if ag == nil {
				continue
			}
			if _, isOnline := onlineSet[ag.Id]; !isOnline {
				continue
			}
			if !strings.EqualFold(strings.TrimSpace(ag.WakeModeKind), "checkin") {
				continue
			}
			if ag.WakeIntervalMinutes <= 0 {
				continue
			}
			if strings.TrimSpace(ag.ArchivedAt) != "" {
				continue
			}
			qualifying = append(qualifying, ag)
		}
		if len(qualifying) == 0 {
			continue
		}
		slices.SortFunc(qualifying, func(a, b *im.AgentSender) int {
			return cmp.Compare(a.Id, b.Id)
		})

		grpResp, err := e.imClient.ListGroups(rpcCtx, &im.ListGroupsRequest{WorkspaceId: "all"})
		if err != nil {
			slog.Warn("定时巡检拉取群聊列表失败", "owner_id", ownerID, "error", err)
			continue
		}
		groups := make([]dto.ChatGroup, 0, len(grpResp.GetGroups()))
		for _, rawGrp := range grpResp.GetGroups() {
			if rawGrp == nil {
				continue
			}
			groups = append(groups, dto.FromGroup(rawGrp))
		}

		for _, ag := range qualifying {
			for _, group := range groups {
				if ctx.Err() != nil {
					return
				}
				agentSender, isMember := findGroupAgentMember(group, ag.Id)
				if !isMember {
					continue
				}
				e.evaluateAgentGroupCheckin(ctx, rpcCtx, checkinResponder, ownerID, ag, group, agentSender)
			}
		}
	}
}

func (e *Engine) evaluateAgentGroupCheckin(
	ctx context.Context,
	rpcCtx context.Context,
	checkinResponder CheckinResponder,
	fallbackOwnerID string,
	ag *im.AgentSender,
	group dto.ChatGroup,
	agentSender dto.Sender,
) {
	now := e.now()
	cursor, exists, err := e.store.GetCheckinCursor(ctx, ag.Id, group.ID)
	if err != nil {
		slog.Warn("查询定时巡检游标失败", "agent_id", ag.Id, "group_id", group.ID, "error", err)
		return
	}
	if !exists {
		if _, err := e.store.UpsertCheckinCursor(ctx, AgentCheckinCursor{
			AgentID:        ag.Id,
			GroupID:        group.ID,
			WorkspaceID:    group.WorkspaceID,
			LastCheckedSeq: group.LastSeq,
			LastCheckinAt:  now,
			LastStatus:     CheckinStatusBaseline,
			UpdatedAt:      now,
		}); err != nil {
			slog.Warn("初始化定时巡检基线失败", "agent_id", ag.Id, "group_id", group.ID, "error", err)
		}
		return
	}

	interval := time.Duration(ag.WakeIntervalMinutes) * time.Minute
	if now.Sub(cursor.LastCheckinAt) < interval {
		return
	}

	// Fast-path idle check when no new messages arrived since LastCheckedSeq.
	if group.LastSeq <= cursor.LastCheckedSeq {
		cursor.WorkspaceID = group.WorkspaceID
		cursor.LastCheckinAt = now
		cursor.LastStatus = CheckinStatusIdle
		cursor.LastError = ""
		cursor.UpdatedAt = now
		if _, err := e.store.UpsertCheckinCursor(ctx, cursor); err != nil {
			slog.Warn("更新定时巡检空闲游标失败", "agent_id", ag.Id, "group_id", group.ID, "error", err)
		}
		return
	}

	key := checkinCursorKey(ag.Id, group.ID)
	e.mu.Lock()
	_, alreadyRunning := e.runningCheckins[key]
	e.mu.Unlock()
	if alreadyRunning {
		return
	}

	if checker, ok := e.presence.(GroupTaskChecker); ok && checker.HasActiveGroupTask(group.ID) {
		return
	}

	msgResp, err := e.imClient.ListMessages(rpcCtx, &im.ListMessagesRequest{
		WorkspaceId: group.WorkspaceID,
		GroupId:     group.ID,
	})
	if err != nil {
		slog.Warn("定时巡检拉取群聊消息失败", "agent_id", ag.Id, "group_id", group.ID, "error", err)
		return
	}

	maxNonStreamingSeq := cursor.LastCheckedSeq
	unread := make([]*im.ChatMessage, 0)
	for _, m := range msgResp.GetMessages() {
		if m == nil {
			continue
		}
		if m.Status != "streaming" && m.Seq > maxNonStreamingSeq {
			maxNonStreamingSeq = m.Seq
		}
		if m.Seq <= cursor.LastCheckedSeq {
			continue
		}
		if m.Status == "recalled" || m.Status == "streaming" {
			continue
		}
		if m.Kind == "system" {
			continue
		}
		if m.Sender != nil && m.Sender.Id == ag.Id {
			continue
		}
		if slices.Contains(m.ReadByIds, ag.Id) {
			continue
		}
		if strings.TrimSpace(m.Text) == "" && len(m.Attachments) == 0 {
			continue
		}
		unread = append(unread, m)
	}

	if len(unread) == 0 {
		cursor.WorkspaceID = group.WorkspaceID
		cursor.LastCheckedSeq = maxNonStreamingSeq
		cursor.LastCheckinAt = now
		cursor.LastStatus = CheckinStatusIdle
		cursor.LastError = ""
		cursor.UpdatedAt = now
		if _, err := e.store.UpsertCheckinCursor(ctx, cursor); err != nil {
			slog.Warn("更新定时巡检无未读游标失败", "agent_id", ag.Id, "group_id", group.ID, "error", err)
		}
		return
	}

	slices.SortFunc(unread, func(a, b *im.ChatMessage) int {
		return cmp.Compare(a.Seq, b.Seq)
	})

	e.mu.Lock()
	if _, running := e.runningCheckins[key]; running {
		e.mu.Unlock()
		return
	}
	e.runningCheckins[key] = struct{}{}
	runTimeout := e.runTimeout
	e.mu.Unlock()

	handedOff := false
	defer func() {
		if !handedOff {
			e.releaseRunningCheckin(key)
		}
	}()

	if checker, ok := e.presence.(GroupTaskChecker); ok && checker.HasActiveGroupTask(group.ID) {
		return
	}

	if ls, ok := e.store.(LeaseStore); ok {
		claimed, leaseErr := ls.TryClaimCheckinLease(ctx, ag.Id, group.ID, group.WorkspaceID, e.runnerID, now, runTimeout)
		if leaseErr != nil || !claimed {
			return
		}
	}

	prevCursor := cloneCheckinCursor(cursor)
	latestUnreadSeq := unread[len(unread)-1].Seq
	nextSeq := maxNonStreamingSeq
	if latestUnreadSeq > nextSeq {
		nextSeq = latestUnreadSeq
	}

	dispatchedCursor := AgentCheckinCursor{
		AgentID:        ag.Id,
		GroupID:        group.ID,
		WorkspaceID:    group.WorkspaceID,
		LastCheckedSeq: nextSeq,
		LastCheckinAt:  now,
		LastStatus:     CheckinStatusRunning,
		LastError:      "",
		UpdatedAt:      now,
	}
	if _, err := e.store.UpsertCheckinCursor(ctx, dispatchedCursor); err != nil {
		slog.Warn("更新定时巡检执行中游标失败", "agent_id", ag.Id, "group_id", group.ID, "error", err)
		return
	}

	prompt := buildCheckinPrompt(ag.Name, group.Name, int(ag.WakeIntervalMinutes), unread)
	dispatchOwnerID := strings.TrimSpace(ag.OwnerId)
	if dispatchOwnerID == "" {
		dispatchOwnerID = fallbackOwnerID
	}

	doneCh := make(chan struct{})
	var finishOnce sync.Once
	onTerminal := func(status, _ string, errMsg string) {
		finishOnce.Do(func() {
			close(doneCh)
			defer e.releaseRunningCheckin(key)

			bgCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()

			cur, ok, gErr := e.store.GetCheckinCursor(bgCtx, ag.Id, group.ID)
			if gErr != nil || !ok {
				return
			}

			if status == CheckinStatusSkippedBusy {
				if cur.LastStatus == CheckinStatusRunning && cur.LastCheckinAt.Equal(dispatchedCursor.LastCheckinAt) {
					restored := prevCursor
					restored.LastStatus = CheckinStatusSkippedBusy
					restored.LastError = strings.TrimSpace(errMsg)
					restored.UpdatedAt = e.now()
					if _, uErr := e.store.UpsertCheckinCursor(bgCtx, restored); uErr != nil {
						slog.Warn("恢复定时巡检游标失败", "agent_id", ag.Id, "group_id", group.ID, "error", uErr)
					}
				}
				return
			}

			finalStatus := CheckinStatusSucceeded
			cleanErr := strings.TrimSpace(errMsg)
			if status != CheckinStatusSucceeded {
				finalStatus = CheckinStatusFailed
				if cleanErr == "" {
					cleanErr = "定时巡检执行失败"
				}
			}
			cur.LastStatus = finalStatus
			cur.LastError = cleanErr
			cur.UpdatedAt = e.now()
			if _, uErr := e.store.UpsertCheckinCursor(bgCtx, cur); uErr != nil {
				slog.Warn("更新定时巡检终态游标失败", "agent_id", ag.Id, "group_id", group.ID, "error", uErr)
			}
		})
	}

	if runTimeout > 0 {
		go func() {
			t := time.NewTimer(runTimeout)
			defer t.Stop()
			select {
			case <-doneCh:
			case <-t.C:
				onTerminal(CheckinStatusFailed, "", "定时巡检执行超时")
			}
		}()
	}

	handedOff = true
	replySeq := latestUnreadSeq
	checkinResponder.TriggerForCheckin(
		group.WorkspaceID,
		dispatchOwnerID,
		"checkin-"+newRunID(),
		group,
		agentSender,
		prompt,
		&replySeq,
		onTerminal,
	)
}

func truncateRunes(s string, maxRunes int) string {
	if maxRunes <= 0 || utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	runes := []rune(s)
	return string(runes[:maxRunes]) + "…"
}

func buildCheckinPrompt(agentName, groupName string, intervalMinutes int, unread []*im.ChatMessage) string {
	total := len(unread)
	omitted := 0
	display := unread
	if total > maxCheckinUnreadMessages {
		omitted = total - maxCheckinUnreadMessages
		display = unread[omitted:]
	}

	var b strings.Builder
	fmt.Fprintf(&b, "定时巡检提醒（每 %d 分钟）：你是「%s」，请查看群聊「%s」中最近 %d 条未读消息并给出简洁清晰的巡检总结。\n",
		intervalMinutes, strings.TrimSpace(agentName), strings.TrimSpace(groupName), total)
	if omitted > 0 {
		fmt.Fprintf(&b, "（以下仅展示最新 %d 条未读消息，已省略更早的 %d 条。）\n", len(display), omitted)
	}
	b.WriteString("\n未读消息列表：\n")
	for _, m := range display {
		senderName := "成员"
		if m.Sender != nil && strings.TrimSpace(m.Sender.Name) != "" {
			senderName = strings.TrimSpace(m.Sender.Name)
		}
		text := truncateRunes(strings.TrimSpace(m.Text), maxCheckinMessageRunes)
		attHint := ""
		if n := len(m.Attachments); n > 0 {
			attHint = fmt.Sprintf("[附件 x%d]", n)
		}
		switch {
		case text != "" && attHint != "":
			fmt.Fprintf(&b, "- [#%d] %s：%s %s\n", m.Seq, senderName, text, attHint)
		case text != "":
			fmt.Fprintf(&b, "- [#%d] %s：%s\n", m.Seq, senderName, text)
		default:
			fmt.Fprintf(&b, "- [#%d] %s：%s\n", m.Seq, senderName, attHint)
		}
	}
	b.WriteString("\n请按以下结构输出：\n")
	b.WriteString("1. 核心进展 / 结论\n")
	b.WriteString("2. 待办事项或潜在风险\n")
	b.WriteString("3. 需要由你直接处理的事项与回复（如有）\n")
	return b.String()
}
