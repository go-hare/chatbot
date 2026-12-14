package dao

import (
	"time"

	"chatbot/backend/services/im/model"
)

type onboardingSeed struct {
	Group    model.ChatGroup
	Messages []model.ChatMessage
}

func buildNewUserOnboarding(wsID string, user model.HumanSender, now string) []onboardingSeed {
	selfSender := model.SenderFromHuman(user, user.ID)
	guideSender := model.Sender{
		Kind: "human",
		ID:   "chatbot-guide",
		Name: "ChatBot 助手",
	}

	tGuideMsg := now
	tGuideSys := now
	tMemoSys := now
	tSampleMsg := now
	tSampleSys := now
	if base := parseTimestamp(now); !base.IsZero() {
		tGuideSys = base.Add(-1 * time.Second).UTC().Format(time.RFC3339Nano)
		tMemoSys = base.Add(-2 * time.Second).UTC().Format(time.RFC3339Nano)
		tSampleMsg = base.Add(-3 * time.Second).UTC().Format(time.RFC3339Nano)
		tSampleSys = base.Add(-4 * time.Second).UTC().Format(time.RFC3339Nano)
	}

	guideID := "grp-guide-" + shortID()
	guideWelcome := "欢迎加入 ChatBot！已为你准备好专属个人工作台。"
	guideBody := "欢迎使用 **ChatBot 多 Agent 协同工作台**，只需三步即可开始高效协作：\n\n" +
		"1. **接入本地 Agent**：点击左侧「+ 接入 agent」，绑定你本机的 Claude Code、Codex、Antigravity 或 OpenCode。\n" +
		"2. **多 Agent 同群协作**：点击「+ 建群」把同事与多位 Agent 拉进同一个群，用 `@Agent` 分工实现与互相评审。\n" +
		"3. **邀请协作与知识沉淀**：通过组织或群聊邀请链接拉同事加入，点击消息附件或右上角图标打开侧边工作区。"

	guideGroup := model.ChatGroup{
		ID:                 guideID,
		WorkspaceID:        wsID,
		Name:               "ChatBot 新手指南",
		Topic:              "三步开启多 Agent 协同工作台",
		Category:           "新手引导",
		UnreadCount:        0,
		LastSeq:            2,
		ReadSeq:            2,
		Members:            []model.Sender{selfSender},
		Pinned:             true,
		Visibility:         "private",
		CreatedAt:          tGuideSys,
		OwnerID:            user.ID,
		IsDirect:           false,
		Collab:             &model.GroupCollabConfig{Mode: "none"},
		LastMessagePreview: "ChatBot 助手: 三步开启多 Agent 协同：接入本地 Agent、多 Agent 同群协作、邀请协作与知识沉淀。",
		UpdatedAt:          tGuideMsg,
	}
	guideMessages := []model.ChatMessage{
		{
			ID:        "msg-guide-" + shortID(),
			GroupID:   guideID,
			Seq:       1,
			OpKey:     "onboarding-guide-1-" + shortID(),
			Kind:      "system",
			Sender:    selfSender,
			Text:      guideWelcome,
			ReadByIDs: []string{user.ID},
			CreatedAt: tGuideSys,
			Status:    "sent",
		},
		{
			ID:        "msg-guide-" + shortID(),
			GroupID:   guideID,
			Seq:       2,
			OpKey:     "onboarding-guide-2-" + shortID(),
			Kind:      "message",
			Sender:    guideSender,
			Text:      guideBody,
			ReadByIDs: []string{user.ID},
			CreatedAt: tGuideMsg,
			Status:    "sent",
		},
	}

	memoID := "grp-memo-" + shortID()
	memoText := "这里是你的个人备忘录，随手记录想法、待办或粘贴文件链接；接入本地 Agent 后也可以随时拉它进来帮你整理。"
	memoGroup := model.ChatGroup{
		ID:                 memoID,
		WorkspaceID:        wsID,
		Name:               "个人备忘录",
		Topic:              "个人笔记、灵感记录与日常备忘",
		Category:           "个人工作台",
		UnreadCount:        0,
		LastSeq:            1,
		ReadSeq:            1,
		Members:            []model.Sender{selfSender},
		Pinned:             false,
		Visibility:         "private",
		CreatedAt:          tMemoSys,
		OwnerID:            user.ID,
		IsDirect:           true,
		LastMessagePreview: previewOf("", memoText),
		UpdatedAt:          tMemoSys,
	}
	memoMessages := []model.ChatMessage{
		{
			ID:        "msg-memo-" + shortID(),
			GroupID:   memoID,
			Seq:       1,
			OpKey:     "onboarding-memo-1-" + shortID(),
			Kind:      "system",
			Sender:    selfSender,
			Text:      memoText,
			ReadByIDs: []string{user.ID},
			CreatedAt: tMemoSys,
			Status:    "sent",
		},
	}

	sampleID := "grp-sample-" + shortID()
	sampleIntro := "示例会话：接入你的本地 Agent 后，点击右上角「+ 添加成员」把它们拉进群里即可开始协同工作。"
	sampleTemplate := "接入本地 Agent 并拉入本群后，你可以直接按以下分工模板发起协作：\n\n" +
		"- **拆解边界**：`@Claude` 梳理需求边界、数据模型与模块接口契约\n" +
		"- **实现与单测**：`@Codex` 按契约落地核心代码并补齐自动化单元测试\n" +
		"- **走查与回归**：`@Antigravity` 核查视觉一致性、交互细节与端到端回归\n\n" +
		"> 群内沉淀的规范文档和附件会自动汇总到右侧知识库，方便后续任务随时复用。"

	sampleGroup := model.ChatGroup{
		ID:                 sampleID,
		WorkspaceID:        wsID,
		Name:               "多 Agent 协作示例",
		Topic:              "体验多 Agent 分工、互相评审与知识沉淀",
		Category:           "使用示例",
		UnreadCount:        0,
		LastSeq:            2,
		ReadSeq:            2,
		Members:            []model.Sender{selfSender},
		Pinned:             false,
		Visibility:         "private",
		CreatedAt:          tSampleSys,
		OwnerID:            user.ID,
		IsDirect:           false,
		Collab:             &model.GroupCollabConfig{Mode: "none"},
		IsSample:           true,
		LastMessagePreview: "ChatBot 助手: 多 Agent 协同模板：@Claude 拆边界 -> @Codex 写实现与单测 -> @Antigravity 走查回归。",
		UpdatedAt:          tSampleMsg,
	}
	sampleMessages := []model.ChatMessage{
		{
			ID:        "msg-sample-" + shortID(),
			GroupID:   sampleID,
			Seq:       1,
			OpKey:     "onboarding-sample-1-" + shortID(),
			Kind:      "system",
			Sender:    selfSender,
			Text:      sampleIntro,
			ReadByIDs: []string{user.ID},
			CreatedAt: tSampleSys,
			Status:    "sent",
		},
		{
			ID:        "msg-sample-" + shortID(),
			GroupID:   sampleID,
			Seq:       2,
			OpKey:     "onboarding-sample-2-" + shortID(),
			Kind:      "message",
			Sender:    guideSender,
			Text:      sampleTemplate,
			ReadByIDs: []string{user.ID},
			CreatedAt: tSampleMsg,
			Status:    "sent",
		},
	}

	return []onboardingSeed{
		{Group: guideGroup, Messages: guideMessages},
		{Group: memoGroup, Messages: memoMessages},
		{Group: sampleGroup, Messages: sampleMessages},
	}
}
