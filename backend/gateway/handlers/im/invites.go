package im

import (
	"context"
	"net/http"
	"strings"
	"unicode/utf8"

	"chatbot/backend/gateway/dto"
	"chatbot/backend/kitex_gen/im"
	"chatbot/backend/pkg/errno"
	"chatbot/backend/pkg/response"
	"github.com/cloudwego/hertz/pkg/app"
)

const maxInviteCodeRunes = 64

type createGroupInviteBody struct {
	Reset bool `json:"reset"`
}

type joinGroupInviteBody struct {
	Code string `json:"code"`
}

// PreviewInvite returns safe public preview metadata for workspace (INV-*) and group (GRP-*) invites.
func (h *Handler) PreviewInvite(ctx context.Context, c *app.RequestContext) {
	code := strings.TrimSpace(c.Param("code"))
	if utf8.RuneCountInString(code) > maxInviteCodeRunes {
		response.Reply(c, nil, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "邀请码长度超出限制"))
		return
	}
	preview, err := h.getInviteStore().PreviewInvite(ctx, code)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	response.Success(c, preview)
}

// PreviewCard returns safe public profile card metadata for a human or agent cardCode.
func (h *Handler) PreviewCard(ctx context.Context, c *app.RequestContext) {
	code := strings.TrimSpace(c.Param("code"))
	if utf8.RuneCountInString(code) > maxInviteCodeRunes {
		response.Reply(c, nil, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "名片码长度超出限制"))
		return
	}
	preview, err := h.getInviteStore().PreviewCard(ctx, code)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	response.Success(c, preview)
}

// CreateGroupInvite creates (or idempotently returns) an invite link for a non-DM group.
func (h *Handler) CreateGroupInvite(ctx context.Context, c *app.RequestContext) {
	var body createGroupInviteBody
	if err := bindOptionalJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	groupID := strings.TrimSpace(c.Param("id"))
	inv, err := h.getInviteStore().CreateGroupInvite(ctx, actorID(c), groupID, body.Reset)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	response.Success(c, inv)
}

// JoinGroupByInvite redeems a group invite code, returns the group, and broadcasts SSE if newly joined.
func (h *Handler) JoinGroupByInvite(ctx context.Context, c *app.RequestContext) {
	var body joinGroupInviteBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	code := strings.ToUpper(strings.TrimSpace(body.Code))
	if code == "" {
		response.Reply(c, nil, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "邀请码不能为空"))
		return
	}
	if utf8.RuneCountInString(code) > maxInviteCodeRunes {
		response.Reply(c, nil, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "邀请码长度超出限制"))
		return
	}
	groupID, alreadyMember, err := h.getInviteStore().JoinGroupByInvite(ctx, actorID(c), code)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	if h.client == nil {
		response.Reply(c, nil, errno.New(http.StatusInternalServerError, "INTERNAL_SERVER_ERROR", "IM 服务未初始化"))
		return
	}
	resp, err := h.client.GetGroup(ctx, &im.GetGroupRequest{
		WorkspaceId: "all",
		GroupId:     groupID,
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	g := dto.FromGroup(resp)
	h.applyLivePresenceToGroup(&g)
	if !alreadyMember {
		h.publishGroupEvent(&g, g.WorkspaceID, "group.updated", map[string]any{
			"type":        "group.updated",
			"workspaceId": g.WorkspaceID,
			"group":       sanitizeGroupForBroadcast(g),
		})
	}
	response.Success(c, map[string]any{
		"group":         g,
		"alreadyMember": alreadyMember,
	})
}
