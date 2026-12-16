package im

import (
	"context"
	"log/slog"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"chatbot/backend/gateway/dto"
	"chatbot/backend/gateway/sse"
	"chatbot/backend/kitex_gen/im"
	"chatbot/backend/pkg/errno"
	applog "chatbot/backend/pkg/log"
	"chatbot/backend/pkg/response"
	"github.com/bytedance/gopkg/cloud/metainfo"
	"github.com/cloudwego/hertz/pkg/app"
	"github.com/google/uuid"
)

func groupEventTopics(g *dto.ChatGroup, fallbackWS string) []string {
	topics, _ := sse.GroupEventTopics(g, fallbackWS)
	return topics
}

func sanitizeMessageForBroadcast(m dto.ChatMessage) dto.ChatMessage {
	m.Sender.IsSelf = false
	return m
}

func sanitizeGroupForBroadcast(g dto.ChatGroup) dto.ChatGroup {
	g.Pinned = false
	g.Muted = false
	if len(g.Members) > 0 {
		members := slices.Clone(g.Members)
		for i := range members {
			members[i].IsSelf = false
		}
		g.Members = members
	}
	return g
}

func (h *Handler) publishGroupEvent(g *dto.ChatGroup, fallbackWS, eventType string, payload any) {
	if h == nil || h.hub == nil {
		return
	}
	h.hub.PublishGroupEvent(g, fallbackWS, eventType, payload)
}

// ============================================================================
// Groups & Collaboration
// ============================================================================

func (h *Handler) ListGroups(ctx context.Context, c *app.RequestContext) {
	resp, err := h.client.ListGroups(ctx, &im.ListGroupsRequest{WorkspaceId: scopedWorkspaceID(c)})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	out := make([]dto.ChatGroup, len(resp.GetGroups()))
	for i, g := range resp.GetGroups() {
		item := dto.FromGroup(g)
		h.applyLivePresenceToGroup(&item)
		out[i] = item
	}
	response.Success(c, out)
}

func (h *Handler) GetGroup(ctx context.Context, c *app.RequestContext) {
	resp, err := h.client.GetGroup(ctx, &im.GetGroupRequest{
		WorkspaceId: "all",
		GroupId:     c.Param("id"),
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	g := dto.FromGroup(resp)
	h.applyLivePresenceToGroup(&g)
	response.Success(c, g)
}

type createGroupBody struct {
	Name      string                 `json:"name"`
	Topic     string                 `json:"topic"`
	Category  string                 `json:"category"`
	AgentIDs  []string               `json:"agentIds"`
	MemberIDs []string               `json:"memberIds"`
	IsDirect  bool                   `json:"isDirect"`
	Collab    *dto.GroupCollabConfig `json:"collab"`
}

func (h *Handler) CreateGroup(ctx context.Context, c *app.RequestContext) {
	var body createGroupBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	wsID := workspaceID(c)
	resp, err := h.client.CreateGroup(ctx, &im.CreateGroupRequest{
		WorkspaceId: wsID,
		Name:        body.Name,
		Topic:       body.Topic,
		Category:    body.Category,
		AgentIds:    body.AgentIDs,
		MemberIds:   body.MemberIDs,
		IsDirect:    body.IsDirect,
		Collab:      dto.ToThriftCollab(body.Collab),
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	g := dto.FromGroup(resp)
	h.applyLivePresenceToGroup(&g)
	h.publishGroupEvent(&g, wsID, "group.updated", map[string]any{
		"type":        "group.updated",
		"workspaceId": g.WorkspaceID,
		"group":       sanitizeGroupForBroadcast(g),
	})
	response.Success(c, g)
}

type updateGroupBody struct {
	Name       *string                `json:"name"`
	Topic      *string                `json:"topic"`
	Rules      *string                `json:"rules"`
	Category   *string                `json:"category"`
	Visibility *string                `json:"visibility"`
	Pinned     *bool                  `json:"pinned"`
	Muted      *bool                  `json:"muted"`
	JoinEmails *bool                  `json:"joinEmails"`
	Collab     *dto.GroupCollabConfig `json:"collab"`
}

func (b updateGroupBody) hasSharedChanges() bool {
	return b.Name != nil ||
		b.Topic != nil ||
		b.Rules != nil ||
		b.Category != nil ||
		b.Visibility != nil ||
		b.JoinEmails != nil ||
		b.Collab != nil
}

func (h *Handler) UpdateGroup(ctx context.Context, c *app.RequestContext) {
	var body updateGroupBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	resp, err := h.client.UpdateGroup(ctx, &im.UpdateGroupRequest{
		WorkspaceId: "all",
		GroupId:     c.Param("id"),
		Name:        body.Name,
		Topic:       body.Topic,
		Rules:       body.Rules,
		Category:    body.Category,
		Visibility:  body.Visibility,
		Pinned:      body.Pinned,
		Muted:       body.Muted,
		JoinEmails:  body.JoinEmails,
		Collab:      dto.ToThriftCollab(body.Collab),
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	g := dto.FromGroup(resp)
	h.applyLivePresenceToGroup(&g)
	if body.hasSharedChanges() {
		h.publishGroupEvent(&g, g.WorkspaceID, "group.updated", map[string]any{
			"type":        "group.updated",
			"workspaceId": g.WorkspaceID,
			"group":       sanitizeGroupForBroadcast(g),
		})
	} else if (body.Pinned != nil || body.Muted != nil) && h.hub != nil {
		if uid := strings.TrimSpace(actorID(c)); uid != "" {
			h.hub.PublishPrivate([]string{"user:" + uid}, "group.updated", map[string]any{
				"type":        "group.updated",
				"workspaceId": g.WorkspaceID,
				"group":       g,
			})
		}
	}
	response.Success(c, g)
}

type addMemberBody struct {
	MemberID string `json:"memberId"`
}

func (h *Handler) AddGroupMember(ctx context.Context, c *app.RequestContext) {
	var body addMemberBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	resp, err := h.client.AddGroupMember(ctx, &im.AddGroupMemberRequest{
		WorkspaceId: "all",
		GroupId:     c.Param("id"),
		MemberId:    body.MemberID,
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	g := dto.FromGroup(resp)
	h.applyLivePresenceToGroup(&g)
	h.publishGroupEvent(&g, g.WorkspaceID, "group.updated", map[string]any{
		"type":        "group.updated",
		"workspaceId": g.WorkspaceID,
		"group":       sanitizeGroupForBroadcast(g),
	})
	response.Success(c, g)
}

func (h *Handler) RemoveGroupMember(ctx context.Context, c *app.RequestContext) {
	resp, err := h.client.RemoveGroupMember(ctx, &im.RemoveGroupMemberRequest{
		WorkspaceId: "all",
		GroupId:     c.Param("id"),
		MemberId:    c.Param("memberId"),
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	g := dto.FromGroup(resp)
	h.applyLivePresenceToGroup(&g)
	h.publishGroupEvent(&g, g.WorkspaceID, "group.updated", map[string]any{
		"type":        "group.updated",
		"workspaceId": g.WorkspaceID,
		"group":       sanitizeGroupForBroadcast(g),
	})
	response.Success(c, g)
}

func (h *Handler) DissolveGroup(ctx context.Context, c *app.RequestContext) {
	groupID := c.Param("id")
	wsID := "all"
	pubWS := workspaceID(c)
	var groupDTO *dto.ChatGroup
	if groupResp, gErr := h.client.GetGroup(ctx, &im.GetGroupRequest{
		WorkspaceId: wsID,
		GroupId:     groupID,
	}); gErr == nil && groupResp != nil {
		g := dto.FromGroup(groupResp)
		groupDTO = &g
		if g.WorkspaceID != "" {
			pubWS = g.WorkspaceID
		}
	}
	if err := h.client.DissolveGroup(ctx, &im.DissolveGroupRequest{
		WorkspaceId: wsID,
		GroupId:     groupID,
	}); err != nil {
		response.Reply(c, nil, err)
		return
	}
	if h.responder != nil {
		h.responder.CancelByActor(groupID, actorID(c))
	}
	if h.scheduler != nil {
		if sErr := h.scheduler.DeleteJobsByGroup(ctx, groupID); sErr != nil {
			slog.Warn("解散群聊后清理定时任务失败", "group_id", groupID, "error", sErr)
		}
	}
	if err := h.getIssueWorkdirStore().DeleteByGroupID(ctx, groupID); err != nil {
		slog.Warn("解散群聊后清理任务执行目录失败", "group_id", groupID, "error", err)
	}
	if groupDTO != nil {
		h.publishGroupEvent(groupDTO, pubWS, "group.dissolved", map[string]any{
			"type":        "group.dissolved",
			"workspaceId": pubWS,
			"groupId":     groupID,
		})
	}
	response.Success(c, map[string]any{"dissolved": true})
}

type markReadBody struct {
	ReadSeq int64 `json:"readSeq"`
}

func (h *Handler) MarkGroupRead(ctx context.Context, c *app.RequestContext) {
	var body markReadBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	resp, err := h.client.MarkGroupRead(ctx, &im.MarkGroupReadRequest{
		WorkspaceId: "all",
		GroupId:     c.Param("id"),
		ReadSeq:     body.ReadSeq,
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	g := dto.FromGroup(resp)
	h.applyLivePresenceToGroup(&g)
	h.publishGroupEvent(&g, g.WorkspaceID, "group.read", map[string]any{
		"type":        "group.read",
		"workspaceId": g.WorkspaceID,
		"groupId":     g.ID,
		"readSeq":     g.ReadSeq,
		"readerId":    actorID(c),
	})
	response.Success(c, g)
}

// ============================================================================
// Messages & Streaming Cancel
// ============================================================================

func (h *Handler) ListMessages(ctx context.Context, c *app.RequestContext) {
	resp, err := h.client.ListMessages(ctx, &im.ListMessagesRequest{
		WorkspaceId: "all",
		GroupId:     c.Param("id"),
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	out := make([]dto.ChatMessage, len(resp.GetMessages()))
	for i, m := range resp.GetMessages() {
		out[i] = dto.FromMessage(m)
	}
	response.Success(c, out)
}

const (
	defaultMessagesPageLimit = 50
	maxMessagesPageLimit     = 100
)

func (h *Handler) ListMessagesPage(ctx context.Context, c *app.RequestContext) {
	groupID := c.Param("id")
	limit := defaultMessagesPageLimit
	if rawLimit := strings.TrimSpace(c.Query("limit")); rawLimit != "" {
		parsed, err := strconv.Atoi(rawLimit)
		if err != nil || parsed <= 0 {
			response.Reply(c, nil, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "limit 必须为正整数"))
			return
		}
		if parsed > maxMessagesPageLimit {
			parsed = maxMessagesPageLimit
		}
		limit = parsed
	}
	var beforeSeq int64
	if rawBefore := strings.TrimSpace(c.Query("beforeSeq")); rawBefore != "" {
		parsed, err := strconv.ParseInt(rawBefore, 10, 64)
		if err != nil || parsed <= 0 {
			response.Reply(c, nil, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "beforeSeq 必须为正整数"))
			return
		}
		beforeSeq = parsed
	}

	if store := h.getMessagePageStore(); store != nil {
		if _, err := h.client.GetGroup(ctx, &im.GetGroupRequest{
			WorkspaceId: "all",
			GroupId:     groupID,
		}); err != nil {
			response.Reply(c, nil, err)
			return
		}
		models, hasMore, err := store.ListMessagesPage(ctx, groupID, actorID(c), beforeSeq, limit)
		if err != nil {
			response.Reply(c, nil, err)
			return
		}
		out := make([]dto.ChatMessage, len(models))
		for i, m := range models {
			out[i] = dto.FromModelMessage(m)
		}
		var nextBeforeSeq *int64
		if hasMore && len(out) > 0 {
			oldest := out[0].Seq
			nextBeforeSeq = &oldest
		}
		response.Success(c, dto.ChatMessagesPage{
			Messages:      out,
			Limit:         limit,
			HasMore:       hasMore,
			NextBeforeSeq: nextBeforeSeq,
		})
		return
	}

	resp, err := h.client.ListMessages(ctx, &im.ListMessagesRequest{
		WorkspaceId: "all",
		GroupId:     groupID,
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	all := resp.GetMessages()
	filtered := make([]*im.ChatMessage, 0, len(all))
	for _, m := range all {
		if m == nil {
			continue
		}
		if beforeSeq > 0 && m.Seq >= beforeSeq {
			continue
		}
		filtered = append(filtered, m)
	}
	hasMore := len(filtered) > limit
	if hasMore {
		filtered = filtered[len(filtered)-limit:]
	}
	out := make([]dto.ChatMessage, len(filtered))
	for i, m := range filtered {
		out[i] = dto.FromMessage(m)
	}
	var nextBeforeSeq *int64
	if hasMore && len(out) > 0 {
		oldest := out[0].Seq
		nextBeforeSeq = &oldest
	}
	response.Success(c, dto.ChatMessagesPage{
		Messages:      out,
		Limit:         limit,
		HasMore:       hasMore,
		NextBeforeSeq: nextBeforeSeq,
	})
}

type sendMessageBody struct {
	Text        string                  `json:"text"`
	Attachments []dto.MessageAttachment `json:"attachments"`
	ReplyToSeq  *int64                  `json:"replyToSeq"`
	OpKey       string                  `json:"opKey"`
}

func isContextResetCommand(text string) bool {
	trimmed := strings.ToLower(strings.TrimSpace(text))
	return trimmed == "/new" || trimmed == "/reset"
}

func sanitizeClientOpKey(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if strings.HasPrefix(strings.ToLower(trimmed), "sys:") {
		return ""
	}
	return trimmed
}

func (h *Handler) SendMessage(ctx context.Context, c *app.RequestContext) {
	var body sendMessageBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	wsID := "all"
	groupID := c.Param("id")
	clientOpKey := sanitizeClientOpKey(body.OpKey)
	if len(body.Attachments) == 0 && isContextResetCommand(body.Text) {
		h.resetGroupContext(ctx, c, wsID, groupID, clientOpKey)
		return
	}
	atts := make([]*im.MessageAttachment, len(body.Attachments))
	for i, a := range body.Attachments {
		atts[i] = &im.MessageAttachment{
			Id:       a.ID,
			Name:     a.Name,
			MimeType: a.MimeType,
			Size:     a.Size,
			Url:      a.URL,
			Width:    a.Width,
			Height:   a.Height,
		}
	}
	sendCtx := metainfo.WithBackwardValues(ctx)
	resp, err := h.client.SendMessage(sendCtx, &im.SendMessageRequest{
		WorkspaceId: wsID,
		GroupId:     groupID,
		Text:        body.Text,
		Attachments: atts,
		ReplyToSeq:  body.ReplyToSeq,
		OpKey:       clientOpKey,
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	dedupVal, hasDedup := metainfo.RecvBackwardValue(sendCtx, "im_opkey_dedup")
	isDuplicate := hasDedup && dedupVal == "1"
	msgDTO := dto.FromMessage(resp)
	if !isDuplicate {
		pubWS := wsID
		var groupDTO *dto.ChatGroup
		if groupResp, gErr := h.client.GetGroup(ctx, &im.GetGroupRequest{WorkspaceId: wsID, GroupId: groupID}); gErr == nil {
			g := dto.FromGroup(groupResp)
			h.applyLivePresenceToGroup(&g)
			groupDTO = &g
			pubWS = g.WorkspaceID
		}
		if groupDTO != nil {
			broadcastMsg := sanitizeMessageForBroadcast(msgDTO)
			h.publishGroupEvent(groupDTO, pubWS, "message.created", map[string]any{
				"type":        "message.created",
				"workspaceId": pubWS,
				"groupId":     groupID,
				"message":     broadcastMsg,
			})
			if msgDTO.Seq > 1 {
				h.publishGroupEvent(groupDTO, pubWS, "group.read", map[string]any{
					"type":        "group.read",
					"workspaceId": pubWS,
					"groupId":     groupID,
					"readSeq":     msgDTO.Seq - 1,
					"readerId":    actorID(c),
				})
			}
			// Trigger async daemon agent responder if eligible.
			h.responder.TriggerForMessage(pubWS, actorID(c), applog.RequestID(ctx), *groupDTO, msgDTO)
		}
	}
	response.Success(c, msgDTO)
}

func (h *Handler) CancelStreaming(ctx context.Context, c *app.RequestContext) {
	groupID := c.Param("id")
	if h.client != nil {
		if _, err := h.client.GetGroup(ctx, &im.GetGroupRequest{
			WorkspaceId: "all",
			GroupId:     groupID,
		}); err != nil {
			response.Reply(c, nil, err)
			return
		}
	}
	cancelled := h.responder.CancelByActor(groupID, actorID(c))
	response.Success(c, map[string]any{"cancelled": cancelled})
}

type resetContextBody struct {
	OpKey string `json:"opKey"`
}

func (h *Handler) ResetGroupContext(ctx context.Context, c *app.RequestContext) {
	var body resetContextBody
	if len(c.Request.Body()) > 0 {
		_ = bindJSON(c, &body)
	}
	h.resetGroupContext(ctx, c, "all", c.Param("id"), sanitizeClientOpKey(body.OpKey))
}

func (h *Handler) resetGroupContext(ctx context.Context, c *app.RequestContext, wsID, groupID, clientOpKey string) {
	opSuffix := clientOpKey
	if opSuffix == "" {
		opSuffix = strings.ReplaceAll(uuid.NewString(), "-", "")[:12]
	}
	sendCtx := metainfo.WithBackwardValues(ctx)
	resp, err := h.client.SendMessage(sendCtx, &im.SendMessageRequest{
		WorkspaceId: wsID,
		GroupId:     groupID,
		Text:        "开启了新会话，以上上下文已清空",
		OpKey:       sse.ContextResetOpKeyPrefix + opSuffix,
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	dedupVal, hasDedup := metainfo.RecvBackwardValue(sendCtx, "im_opkey_dedup")
	isDuplicate := hasDedup && dedupVal == "1"
	msgDTO := dto.FromMessage(resp)
	if !isDuplicate {
		if h.responder != nil {
			h.responder.CancelByActor(groupID, actorID(c))
		}
		pubWS := wsID
		var groupDTO *dto.ChatGroup
		if groupResp, gErr := h.client.GetGroup(ctx, &im.GetGroupRequest{WorkspaceId: wsID, GroupId: groupID}); gErr == nil {
			g := dto.FromGroup(groupResp)
			h.applyLivePresenceToGroup(&g)
			groupDTO = &g
			pubWS = g.WorkspaceID
		}
		if groupDTO != nil {
			broadcastMsg := sanitizeMessageForBroadcast(msgDTO)
			h.publishGroupEvent(groupDTO, pubWS, "message.created", map[string]any{
				"type":        "message.created",
				"workspaceId": pubWS,
				"groupId":     groupID,
				"message":     broadcastMsg,
			})
		}
	}
	response.Success(c, msgDTO)
}

func parseSeqParam(c *app.RequestContext) (int64, error) {
	seq, err := strconv.ParseInt(c.Param("seq"), 10, 64)
	if err != nil || seq <= 0 {
		return 0, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "消息序号无效")
	}
	return seq, nil
}

func (h *Handler) RecallMessage(ctx context.Context, c *app.RequestContext) {
	seq, err := parseSeqParam(c)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	wsID := "all"
	groupID := c.Param("id")
	resp, err := h.client.RecallMessage(ctx, &im.RecallMessageRequest{
		WorkspaceId: wsID,
		GroupId:     groupID,
		Seq:         seq,
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	pubWS := wsID
	var groupDTO *dto.ChatGroup
	if groupResp, gErr := h.client.GetGroup(ctx, &im.GetGroupRequest{WorkspaceId: wsID, GroupId: groupID}); gErr == nil {
		g := dto.FromGroup(groupResp)
		h.applyLivePresenceToGroup(&g)
		groupDTO = &g
		pubWS = g.WorkspaceID
	}
	msgDTO := dto.FromMessage(resp)
	if groupDTO != nil {
		h.publishGroupEvent(groupDTO, pubWS, "message.recalled", map[string]any{
			"type":        "message.recalled",
			"workspaceId": pubWS,
			"groupId":     groupID,
			"seq":         seq,
		})
		h.publishGroupEvent(groupDTO, pubWS, "group.updated", map[string]any{
			"type":        "group.updated",
			"workspaceId": pubWS,
			"group":       sanitizeGroupForBroadcast(*groupDTO),
		})
	}
	response.Success(c, msgDTO)
}

type toggleReactionBody struct {
	Emoji string `json:"emoji"`
}

func (h *Handler) ToggleReaction(ctx context.Context, c *app.RequestContext) {
	seq, err := parseSeqParam(c)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	var body toggleReactionBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	wsID := "all"
	groupID := c.Param("id")
	resp, err := h.client.ToggleReaction(ctx, &im.ToggleReactionRequest{
		WorkspaceId: wsID,
		GroupId:     groupID,
		Seq:         seq,
		Emoji:       body.Emoji,
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	pubWS := wsID
	var groupDTO *dto.ChatGroup
	if groupResp, gErr := h.client.GetGroup(ctx, &im.GetGroupRequest{WorkspaceId: wsID, GroupId: groupID}); gErr == nil {
		g := dto.FromGroup(groupResp)
		groupDTO = &g
		pubWS = g.WorkspaceID
	}
	msgDTO := dto.FromMessage(resp)
	if groupDTO != nil {
		h.publishGroupEvent(groupDTO, pubWS, "message.reaction", map[string]any{
			"type":        "message.reaction",
			"workspaceId": pubWS,
			"groupId":     groupID,
			"seq":         seq,
			"reactions":   msgDTO.Reactions,
		})
	}
	response.Success(c, msgDTO)
}
