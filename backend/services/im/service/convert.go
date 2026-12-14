package service

import (
	"chatbot/backend/kitex_gen/im"
	"chatbot/backend/services/im/model"
)

func toThriftWorkspace(w model.Workspace) *im.Workspace {
	return &im.Workspace{
		Id:          w.ID,
		Name:        w.Name,
		Slug:        w.Slug,
		Description: w.Description,
		IssuePrefix: w.IssuePrefix,
		AvatarUrl:   w.AvatarURL,
		CreatedAt:   w.CreatedAt,
		Kind:        w.Kind,
	}
}

func toThriftWorkspaceMember(m model.WorkspaceMember) *im.WorkspaceMember {
	return &im.WorkspaceMember{
		Id:          m.ID,
		WorkspaceId: m.WorkspaceID,
		UserId:      m.UserID,
		Name:        m.Name,
		Avatar:      m.Avatar,
		Role:        m.Role,
		CreatedAt:   m.CreatedAt,
	}
}

func toThriftHuman(u model.HumanSender) *im.HumanSender {
	return &im.HumanSender{
		Id:                   u.ID,
		Name:                 u.Name,
		Avatar:               u.Avatar,
		IsSelf:               u.IsSelf,
		Intro:                u.Intro,
		AcceptFriendRequests: u.AcceptFriendRequests,
		CardCode:             u.CardCode,
	}
}

func toThriftAuthAccount(a model.AuthAccount) *im.AuthAccount {
	out := &im.AuthAccount{
		UserId:   a.UserID,
		Username: a.Username,
		Email:    a.Email,
		User:     toThriftHuman(a.User),
	}
	if a.TokenExpiresAt != "" {
		exp := a.TokenExpiresAt
		out.TokenExpiresAt = &exp
	}
	return out
}

func toThriftPAT(t model.PersonalAccessToken) *im.PersonalAccessToken {
	return &im.PersonalAccessToken{
		Id:          t.ID,
		UserId:      t.UserID,
		Name:        t.Name,
		TokenPrefix: t.TokenPrefix,
		LastUsedAt:  t.LastUsedAt,
		ExpiresAt:   t.ExpiresAt,
		RevokedAt:   t.RevokedAt,
		CreatedAt:   t.CreatedAt,
	}
}

func toThriftPATs(list []model.PersonalAccessToken) []*im.PersonalAccessToken {
	out := make([]*im.PersonalAccessToken, len(list))
	for i, t := range list {
		out[i] = toThriftPAT(t)
	}
	return out
}

func toThriftUserSettings(s model.UserSettings) *im.UserSettings {
	return &im.UserSettings{
		NotificationsEnabled:      s.NotificationsEnabled,
		SoundEnabled:              s.SoundEnabled,
		VoiceDictationEnabled:     s.VoiceDictationEnabled,
		Density:                   s.Density,
		Theme:                     s.Theme,
		AvatarTheme:               s.AvatarTheme,
		LocalAgentFallbackConsent: s.LocalAgentFallbackConsent,
		Locale:                    s.Locale,
		ExpandLongMessages:        s.ExpandLongMessages,
	}
}

func toThriftSkill(sk model.SkillEntry) *im.SkillEntry {
	return &im.SkillEntry{
		Id:          sk.ID,
		Key:         sk.Key,
		Name:        sk.Name,
		Description: sk.Description,
		Root:        sk.Root,
		Plugin:      sk.Plugin,
		Enabled:     sk.Enabled,
		SourcePath:  sk.SourcePath,
	}
}

func toThriftSkills(list []model.SkillEntry) []*im.SkillEntry {
	out := make([]*im.SkillEntry, len(list))
	for i, sk := range list {
		out[i] = toThriftSkill(sk)
	}
	return out
}

func fromThriftSkills(list []*im.SkillEntry) []model.SkillEntry {
	out := make([]model.SkillEntry, 0, len(list))
	for _, sk := range list {
		if sk == nil {
			continue
		}
		out = append(out, model.SkillEntry{
			ID:          sk.Id,
			Key:         sk.Key,
			Name:        sk.Name,
			Description: sk.Description,
			Root:        sk.Root,
			Plugin:      sk.Plugin,
			Enabled:     sk.Enabled,
			SourcePath:  sk.SourcePath,
		})
	}
	return out
}

func toThriftAgent(a model.AgentSender) *im.AgentSender {
	starters := make([]*im.ConversationStarter, len(a.ConversationStarters))
	for i, s := range a.ConversationStarters {
		starters[i] = &im.ConversationStarter{Label: s.Label, Prompt: s.Prompt}
	}
	targets := make([]*im.InvocationTarget, len(a.InvocationTargets))
	for i, t := range a.InvocationTargets {
		targets[i] = &im.InvocationTarget{TargetType: t.TargetType, TargetId: t.TargetID}
	}
	return &im.AgentSender{
		Id:                    a.ID,
		WorkspaceId:           a.WorkspaceID,
		OwnerId:               a.OwnerID,
		OwnerName:             a.OwnerName,
		Name:                  a.Name,
		Avatar:                a.Avatar,
		Platform:              a.Platform,
		Badge:                 a.Badge,
		WakeState:             a.WakeState,
		WakeModeKind:          a.WakeModeKind,
		WakeIntervalMinutes:   a.WakeIntervalMinutes,
		Intro:                 a.Intro,
		Instructions:          a.Instructions,
		ConversationStarters:  starters,
		RuntimeId:             a.RuntimeID,
		Model:                 a.Model,
		ThinkingLevel:         a.ThinkingLevel,
		MaxConcurrentTasks:    a.MaxConcurrentTasks,
		CustomArgs_:           a.CustomArgs,
		HasCustomEnv:          a.HasCustomEnv,
		CustomEnvKeyCount:     a.CustomEnvKeyCount,
		McpConfigJson:         a.MCPConfigJSON,
		McpConfigRedacted:     a.MCPConfigRedacted,
		PermissionMode:        a.PermissionMode,
		InvocationTargets:     targets,
		ToolDetailsVisibility: a.ToolDetailsVisibility,
		ArchivedAt:            a.ArchivedAt,
		AcceptFriendRequests:  a.AcceptFriendRequests,
		CardCode:              a.CardCode,
		Skills:                toThriftSkills(a.Skills),
		RuntimeSkills:         toThriftSkills(a.RuntimeSkills),
		MountedWorkspaceIds:   a.MountedWorkspaceIDs,
	}
}

func toThriftSender(s model.Sender) *im.Sender {
	return &im.Sender{
		Kind:                 s.Kind,
		Id:                   s.ID,
		Name:                 s.Name,
		Avatar:               s.Avatar,
		IsSelf:               s.IsSelf,
		Intro:                s.Intro,
		AcceptFriendRequests: s.AcceptFriendRequests,
		CardCode:             s.CardCode,
		Platform:             s.Platform,
		Badge:                s.Badge,
		WakeState:            s.WakeState,
		WakeModeKind:         s.WakeModeKind,
		WakeIntervalMinutes:  s.WakeIntervalMinutes,
		OwnerId:              s.OwnerID,
		OwnerName:            s.OwnerName,
	}
}

func toThriftSenders(list []model.Sender) []*im.Sender {
	out := make([]*im.Sender, len(list))
	for i, s := range list {
		out[i] = toThriftSender(s)
	}
	return out
}

func fromThriftCollab(c *im.GroupCollabConfig) *model.GroupCollabConfig {
	if c == nil {
		return nil
	}
	return &model.GroupCollabConfig{
		Mode:           c.Mode,
		LeadAgentID:    c.LeadAgentId,
		DoerAgentID:    c.DoerAgentId,
		CheckerAgentID: c.CheckerAgentId,
		Rules:          c.Rules,
	}
}

func toThriftCollab(c *model.GroupCollabConfig) *im.GroupCollabConfig {
	if c == nil {
		return nil
	}
	return &im.GroupCollabConfig{
		Mode:           c.Mode,
		LeadAgentId:    c.LeadAgentID,
		DoerAgentId:    c.DoerAgentID,
		CheckerAgentId: c.CheckerAgentID,
		Rules:          c.Rules,
	}
}

func toThriftGroup(g model.ChatGroup) *im.ChatGroup {
	return &im.ChatGroup{
		Id:                 g.ID,
		WorkspaceId:        g.WorkspaceID,
		Name:               g.Name,
		Topic:              g.Topic,
		Category:           g.Category,
		UnreadCount:        g.UnreadCount,
		LastSeq:            g.LastSeq,
		ReadSeq:            g.ReadSeq,
		Members:            toThriftSenders(g.Members),
		Pinned:             g.Pinned,
		Muted:              g.Muted,
		JoinEmails:         g.JoinEmails,
		Visibility:         g.Visibility,
		Rules:              g.Rules,
		CreatedAt:          g.CreatedAt,
		OwnerId:            g.OwnerID,
		IsDirect:           g.IsDirect,
		Collab:             toThriftCollab(g.Collab),
		IsSample:           g.IsSample,
		LastMessagePreview: g.LastMessagePreview,
		UpdatedAt:          g.UpdatedAt,
		IssueId:            g.IssueID,
		IssueIdentifier:    g.IssueIdentifier,
	}
}

func fromThriftAttachments(list []*im.MessageAttachment) []model.MessageAttachment {
	out := make([]model.MessageAttachment, len(list))
	for i, a := range list {
		if a == nil {
			continue
		}
		out[i] = model.MessageAttachment{
			ID:       a.Id,
			Name:     a.Name,
			MimeType: a.MimeType,
			Size:     a.Size,
			URL:      a.Url,
			Width:    a.Width,
			Height:   a.Height,
		}
	}
	return out
}

func fromThriftParts(list []*im.ContentPart) []model.ContentPart {
	out := make([]model.ContentPart, len(list))
	for i, p := range list {
		if p == nil {
			continue
		}
		out[i] = model.ContentPart{
			Type:       p.Type,
			Text:       p.Text,
			ToolCallID: p.ToolCallId,
			ToolName:   p.ToolName,
			ArgsText:   p.ArgsText,
			Result:     p.Result_,
			IsError:    p.IsError,
		}
	}
	return out
}

func toThriftMessage(m model.ChatMessage) *im.ChatMessage {
	parts := make([]*im.ContentPart, len(m.Parts))
	for i, p := range m.Parts {
		parts[i] = &im.ContentPart{
			Type:       p.Type,
			Text:       p.Text,
			ToolCallId: p.ToolCallID,
			ToolName:   p.ToolName,
			ArgsText:   p.ArgsText,
			Result_:    p.Result,
			IsError:    p.IsError,
		}
	}
	atts := make([]*im.MessageAttachment, len(m.Attachments))
	for i, a := range m.Attachments {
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
	reactions := make([]*im.MessageReaction, len(m.Reactions))
	for i, r := range m.Reactions {
		reactions[i] = &im.MessageReaction{Emoji: r.Emoji, MemberIds: r.MemberIDs}
	}
	return &im.ChatMessage{
		Id:          m.ID,
		GroupId:     m.GroupID,
		Seq:         m.Seq,
		OpKey:       m.OpKey,
		Kind:        m.Kind,
		Sender:      toThriftSender(m.Sender),
		Text:        m.Text,
		Parts:       parts,
		Summary:     m.Summary,
		Reasoning:   m.Reasoning,
		Attachments: atts,
		ReplyToSeq:  m.ReplyToSeq,
		ReadByIds:   m.ReadByIDs,
		Reactions:   reactions,
		CreatedAt:   m.CreatedAt,
		Status:      m.Status,
	}
}

func toThriftIssueStatus(st model.IssueStatusEntry) *im.IssueStatusEntry {
	return &im.IssueStatusEntry{
		Id:          st.ID,
		WorkspaceId: st.WorkspaceID,
		Key:         st.Key,
		Name:        st.Name,
		Description: st.Description,
		Category:    st.Category,
		Color:       st.Color,
		Icon:        st.Icon,
		IsSystem:    st.IsSystem,
		Position:    st.Position,
		ArchivedAt:  st.ArchivedAt,
		CreatedAt:   st.CreatedAt,
		UpdatedAt:   st.UpdatedAt,
	}
}

func toThriftIssue(issue model.TeamIssue) *im.TeamIssue {
	return &im.TeamIssue{
		Id:          issue.ID,
		WorkspaceId: issue.WorkspaceID,
		Identifier:  issue.Identifier,
		Title:       issue.Title,
		Description: issue.Description,
		Status:      issue.Status,
		Priority:    issue.Priority,
		AssigneeIds: issue.AssigneeIDs,
		GroupId:     issue.GroupID,
		ChatMode:    issue.ChatMode,
		CreatedAt:   issue.CreatedAt,
		UpdatedAt:   issue.UpdatedAt,
	}
}

func toThriftKnowledgeFile(f model.KnowledgeFile) *im.KnowledgeFile {
	return &im.KnowledgeFile{
		Id:         f.ID,
		GroupId:    f.GroupID,
		Name:       f.Name,
		Bytes:      f.Bytes,
		MimeType:   f.MimeType,
		UploadedBy: toThriftSender(f.UploadedBy),
		UploadedAt: f.UploadedAt,
		Url:        f.URL,
	}
}
