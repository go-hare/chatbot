package im

import (
	"context"
	"log/slog"
	"net/http"
	"strings"
	"unicode/utf8"

	"chatbot/backend/gateway/dto"
	"chatbot/backend/kitex_gen/im"
	"chatbot/backend/pkg/errno"
	"chatbot/backend/pkg/response"
	"github.com/cloudwego/hertz/pkg/app"
)

// ============================================================================
// Workspaces
// ============================================================================

func (h *Handler) ListWorkspaces(ctx context.Context, c *app.RequestContext) {
	resp, err := h.client.ListWorkspaces(ctx)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	response.Success(c, dto.FromWorkspaces(resp.GetWorkspaces()))
}

type createWorkspaceBody struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	IssuePrefix string `json:"issuePrefix"`
}

func (h *Handler) CreateWorkspace(ctx context.Context, c *app.RequestContext) {
	var body createWorkspaceBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	resp, err := h.client.CreateWorkspace(ctx, &im.CreateWorkspaceRequest{
		Name:        body.Name,
		Description: body.Description,
		IssuePrefix: body.IssuePrefix,
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	response.Success(c, dto.FromWorkspace(resp))
}

type updateWorkspaceBody struct {
	Name        *string `json:"name"`
	Description *string `json:"description"`
	IssuePrefix *string `json:"issuePrefix"`
}

func (h *Handler) UpdateWorkspace(ctx context.Context, c *app.RequestContext) {
	var body updateWorkspaceBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	resp, err := h.client.UpdateWorkspace(ctx, &im.UpdateWorkspaceRequest{
		WorkspaceId: c.Param("id"),
		Name:        body.Name,
		Description: body.Description,
		IssuePrefix: body.IssuePrefix,
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	response.Success(c, dto.FromWorkspace(resp))
}

func (h *Handler) ListWorkspaceMembers(ctx context.Context, c *app.RequestContext) {
	resp, err := h.client.ListWorkspaceMembers(ctx, &im.ListWorkspaceMembersRequest{
		WorkspaceId: c.Param("id"),
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	members := make([]dto.WorkspaceMember, len(resp.GetMembers()))
	for i, m := range resp.GetMembers() {
		members[i] = dto.FromWorkspaceMember(m)
	}
	response.Success(c, members)
}

func (h *Handler) RemoveWorkspaceMember(ctx context.Context, c *app.RequestContext) {
	wsID := strings.TrimSpace(c.Param("id"))
	targetUserID := strings.TrimSpace(c.Param("userId"))
	uid := actorID(c)
	if wsID == "" || targetUserID == "" {
		response.Reply(c, nil, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "工作空间 ID 和成员 ID 不能为空"))
		return
	}
	if h.workspaceMemberRemover == nil {
		response.Reply(c, nil, errno.New(http.StatusNotImplemented, "NOT_IMPLEMENTED", "当前网关未启用移出组织成员能力"))
		return
	}
	unmountedAgentIDs, err := h.workspaceMemberRemover.RemoveWorkspaceMember(ctx, wsID, uid, targetUserID)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	if unmountedAgentIDs == nil {
		unmountedAgentIDs = []string{}
	}
	if h.scheduler != nil {
		if cErr := h.scheduler.CleanupJobsForRemovedMember(ctx, wsID, targetUserID, unmountedAgentIDs); cErr != nil {
			slog.Warn("移出成员后清理定时任务失败", "workspace_id", wsID, "removed_user_id", targetUserID, "error", cErr)
		}
	}
	if h.hub != nil {
		h.hub.Publish(wsID, "workspace.member.removed", map[string]any{
			"type":              "workspace.member.removed",
			"workspaceId":       wsID,
			"removedUserId":     targetUserID,
			"unmountedAgentIds": unmountedAgentIDs,
		})
	}
	response.Success(c, map[string]any{
		"workspaceId":       wsID,
		"removedUserId":     targetUserID,
		"unmountedAgentIds": unmountedAgentIDs,
	})
}

func (h *Handler) CreateWorkspaceInvite(ctx context.Context, c *app.RequestContext) {
	resp, err := h.client.CreateWorkspaceInvite(ctx, &im.CreateWorkspaceInviteRequest{
		WorkspaceId: c.Param("id"),
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	response.Success(c, dto.WorkspaceInvite{
		Code:        resp.Code,
		WorkspaceID: resp.WorkspaceId,
		ExpiresAt:   resp.ExpiresAt,
	})
}

type joinWorkspaceBody struct {
	Code string `json:"code"`
}

func (h *Handler) JoinWorkspace(ctx context.Context, c *app.RequestContext) {
	var body joinWorkspaceBody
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
	resp, err := h.client.JoinWorkspace(ctx, &im.JoinWorkspaceRequest{Code: code})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	wsDTO := dto.FromWorkspace(resp.Workspace)
	memberDTO := dto.FromWorkspaceMember(resp.Member)
	if h.hub != nil && wsDTO.ID != "" {
		h.hub.Publish(wsDTO.ID, "workspace.member.joined", map[string]any{
			"type":        "workspace.member.joined",
			"workspaceId": wsDTO.ID,
			"member":      memberDTO,
		})
	}
	response.Success(c, dto.JoinWorkspaceResponse{
		Workspace: wsDTO,
		Member:    memberDTO,
	})
}

// ============================================================================
// User & Settings
// ============================================================================

func (h *Handler) GetCurrentUser(ctx context.Context, c *app.RequestContext) {
	resp, err := h.client.GetCurrentUser(ctx)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	response.Success(c, dto.FromHuman(resp))
}

type updateProfileBody struct {
	Name                 *string `json:"name"`
	Avatar               *string `json:"avatar"`
	Intro                *string `json:"intro"`
	AcceptFriendRequests *bool   `json:"acceptFriendRequests"`
}

func (h *Handler) UpdateUserProfile(ctx context.Context, c *app.RequestContext) {
	var body updateProfileBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	resp, err := h.client.UpdateUserProfile(ctx, &im.UpdateUserProfileRequest{
		Name:                 body.Name,
		Avatar:               body.Avatar,
		Intro:                body.Intro,
		AcceptFriendRequests: body.AcceptFriendRequests,
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	response.Success(c, dto.FromHuman(resp))
}

func (h *Handler) GetUserSettings(ctx context.Context, c *app.RequestContext) {
	resp, err := h.client.GetUserSettings(ctx)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	response.Success(c, dto.FromUserSettings(resp))
}

type updateSettingsBody struct {
	NotificationsEnabled      *bool   `json:"notificationsEnabled"`
	SoundEnabled              *bool   `json:"soundEnabled"`
	VoiceDictationEnabled     *bool   `json:"voiceDictationEnabled"`
	Density                   *string `json:"density"`
	Theme                     *string `json:"theme"`
	AvatarTheme               *string `json:"avatarTheme"`
	LocalAgentFallbackConsent *bool   `json:"localAgentFallbackConsent"`
	Locale                    *string `json:"locale"`
	ExpandLongMessages        *bool   `json:"expandLongMessages"`
}

func (h *Handler) UpdateUserSettings(ctx context.Context, c *app.RequestContext) {
	var body updateSettingsBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	resp, err := h.client.UpdateUserSettings(ctx, &im.UpdateUserSettingsRequest{
		NotificationsEnabled:      body.NotificationsEnabled,
		SoundEnabled:              body.SoundEnabled,
		VoiceDictationEnabled:     body.VoiceDictationEnabled,
		Density:                   body.Density,
		Theme:                     body.Theme,
		AvatarTheme:               body.AvatarTheme,
		LocalAgentFallbackConsent: body.LocalAgentFallbackConsent,
		Locale:                    body.Locale,
		ExpandLongMessages:        body.ExpandLongMessages,
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	response.Success(c, dto.FromUserSettings(resp))
}
