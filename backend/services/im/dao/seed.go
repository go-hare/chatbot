package dao

import (
	"chatbot/backend/services/im/model"
)

func defaultStatusesForWorkspace(workspaceID string) []model.IssueStatusEntry {
	const created = "2026-12-01T09:00:00Z"
	return []model.IssueStatusEntry{
		{
			ID:          workspaceID + "-st-todo",
			WorkspaceID: workspaceID,
			Key:         "todo",
			Name:        "待办",
			Description: "已规划待启动的任务",
			Category:    "unstarted",
			Color:       "#64748b",
			Icon:        "circle",
			IsSystem:    true,
			Position:    0,
			CreatedAt:   created,
			UpdatedAt:   created,
		},
		{
			ID:          workspaceID + "-st-in-progress",
			WorkspaceID: workspaceID,
			Key:         "in_progress",
			Name:        "进行中",
			Description: "成员或 Agent 正在推进执行",
			Category:    "started",
			Color:       "#2563eb",
			Icon:        "half",
			IsSystem:    false,
			Position:    1,
			CreatedAt:   created,
			UpdatedAt:   created,
		},
		{
			ID:          workspaceID + "-st-in-review",
			WorkspaceID: workspaceID,
			Key:         "in_review",
			Name:        "评审中",
			Description: "等待架构或视觉走查确认",
			Category:    "started",
			Color:       "#7c3aed",
			Icon:        "three_quarters",
			IsSystem:    false,
			Position:    2,
			CreatedAt:   created,
			UpdatedAt:   created,
		},
		{
			ID:          workspaceID + "-st-done",
			WorkspaceID: workspaceID,
			Key:         "done",
			Name:        "已完成",
			Description: "已验证并交付的任务",
			Category:    "done",
			Color:       "#16a34a",
			Icon:        "check",
			IsSystem:    true,
			Position:    3,
			CreatedAt:   created,
			UpdatedAt:   created,
		},
		{
			ID:          workspaceID + "-st-cancelled",
			WorkspaceID: workspaceID,
			Key:         "cancelled",
			Name:        "已取消",
			Description: "不再执行的任务",
			Category:    "closed",
			Color:       "#94a3b8",
			Icon:        "cross",
			IsSystem:    true,
			Position:    4,
			CreatedAt:   created,
			UpdatedAt:   created,
		},
	}
}

func defaultUserSettings() model.UserSettings {
	return model.UserSettings{
		NotificationsEnabled:      true,
		SoundEnabled:              false,
		VoiceDictationEnabled:     true,
		Density:                   "comfortable",
		Theme:                     "light",
		AvatarTheme:               "crosspet",
		LocalAgentFallbackConsent: false,
		Locale:                    "zh-CN",
		ExpandLongMessages:        true,
	}
}

func defaultWorkspaceSkills(workspaceID string) []model.SkillEntry {
	return []model.SkillEntry{
		{
			ID:          workspaceID + "-sk-arch",
			Key:         "architecture-review",
			Name:        "架构边界审查",
			Description: "检查前后端分层、API 契约一致性与模块依赖边界",
			Root:        "workspace",
			Enabled:     true,
			SourcePath:  ".agents/skills/architecture-review/SKILL.md",
		},
		{
			ID:          workspaceID + "-sk-release",
			Key:         "release-notes",
			Name:        "发布说明生成",
			Description: "根据 Issue 与提交记录整理结构化中文变更日志",
			Root:        "workspace",
			Enabled:     true,
			SourcePath:  ".agents/skills/release-notes/SKILL.md",
		},
		{
			ID:          workspaceID + "-sk-spec",
			Key:         "product-spec-sync",
			Name:        "需求文档同步",
			Description: "同步产品规格说明与群聊知识库文件",
			Root:        "workspace",
			Enabled:     true,
			SourcePath:  ".agents/skills/product-spec-sync/SKILL.md",
		},
	}
}

type seedDataset struct {
	users            []model.HumanSender
	settings         map[string]model.UserSettings
	workspaces       []model.Workspace
	workspaceMembers map[string][]model.WorkspaceMember
	issueStatuses    map[string][]model.IssueStatusEntry
	workspaceSkills  map[string][]model.SkillEntry
	agents           []model.AgentSender
	agentEnvs        map[string]map[string]string
	groups           []model.ChatGroup
	issues           []model.TeamIssue
	issueSeq         map[string]int
	messages         map[string][]model.ChatMessage
	friendsByUser    map[string][]model.Sender
	friendRequests   map[string][]model.FriendRequest
	groupInvitations map[string][]model.GroupInvitation
	knowledgeFiles   map[string][]model.KnowledgeFile
}

func buildSeedDataset() seedDataset {
	ds := seedDataset{
		settings:         make(map[string]model.UserSettings),
		workspaceMembers: make(map[string][]model.WorkspaceMember),
		issueStatuses:    make(map[string][]model.IssueStatusEntry),
		workspaceSkills:  make(map[string][]model.SkillEntry),
		agentEnvs:        make(map[string]map[string]string),
		issueSeq:         make(map[string]int),
		messages:         make(map[string][]model.ChatMessage),
		friendsByUser:    make(map[string][]model.Sender),
		friendRequests:   make(map[string][]model.FriendRequest),
		groupInvitations: make(map[string][]model.GroupInvitation),
		knowledgeFiles:   make(map[string][]model.KnowledgeFile),
	}

	// Users
	userSelf := model.HumanSender{
		ID:                   "user-self",
		Name:                 "林深",
		IsSelf:               true,
		Intro:                "全栈架构师，专注多 Agent 协作工具与桌面端交互设计。",
		AcceptFriendRequests: true,
		CardCode:             "ls8x2k",
	}
	userZhou := model.HumanSender{
		ID:                   "user-zhou",
		Name:                 "周云",
		Intro:                "前端基础设施负责人，偏爱类型安全与克制的工程架构。",
		AcceptFriendRequests: true,
		CardCode:             "zy4k9m",
	}
	userSuhang := model.HumanSender{
		ID:                   "user-suhang",
		Name:                 "苏杭",
		Intro:                "独立 AI 产品开发者，探索多 Agent 协作工作流与知识沉淀。",
		AcceptFriendRequests: true,
		CardCode:             "sh7n2p",
	}
	userChennian := model.HumanSender{
		ID:                   "user-chennian",
		Name:                 "陈念",
		Intro:                "交互与视觉设计师，专注桌面端即时通讯与细腻动效体验。",
		AcceptFriendRequests: true,
		CardCode:             "cn5w8q",
	}
	ds.users = []model.HumanSender{userSelf, userZhou, userSuhang, userChennian}

	ds.settings[userSelf.ID] = defaultUserSettings()
	ds.settings[userZhou.ID] = defaultUserSettings()
	ds.settings[userSuhang.ID] = defaultUserSettings()
	ds.settings[userChennian.ID] = defaultUserSettings()

	// Workspaces (1 personal + 2 team)
	wsPersonal := model.Workspace{
		ID:          "ws-personal",
		Name:        "个人空间",
		Slug:        "personal",
		Description: "个人私密工作台、1 对 1 Agent 对话与个人效率任务",
		IssuePrefix: "MY",
		CreatedAt:   "2026-12-01T08:00:00Z",
		Kind:        "personal",
	}
	wsDefault := model.Workspace{
		ID:          "ws-default",
		Name:        "ChatBot",
		Slug:        "chatbot-product",
		Description: "多 Agent 即时协作、任务编排与产品研发默认工作空间",
		IssuePrefix: "TASK",
		CreatedAt:   "2026-12-01T09:00:00Z",
		Kind:        "team",
	}
	wsLab := model.Workspace{
		ID:          "ws-lab",
		Name:        "AI 研发实验室",
		Slug:        "ai-research-lab",
		Description: "流式协议实验、Agent Runtime 评测与插件沙箱",
		IssuePrefix: "LAB",
		CreatedAt:   "2026-12-03T10:00:00Z",
		Kind:        "team",
	}
	ds.workspaces = []model.Workspace{wsPersonal, wsDefault, wsLab}

	ds.workspaceMembers[wsPersonal.ID] = []model.WorkspaceMember{
		{ID: "wm-per-1", WorkspaceID: wsPersonal.ID, UserID: userSelf.ID, Name: userSelf.Name, Role: "owner", CreatedAt: "2026-12-01T08:00:00Z"},
	}
	ds.workspaceMembers[wsDefault.ID] = []model.WorkspaceMember{
		{ID: "wm-def-1", WorkspaceID: wsDefault.ID, UserID: userSelf.ID, Name: userSelf.Name, Role: "owner", CreatedAt: "2026-12-01T09:00:00Z"},
		{ID: "wm-def-2", WorkspaceID: wsDefault.ID, UserID: userZhou.ID, Name: userZhou.Name, Role: "member", CreatedAt: "2026-12-01T09:05:00Z"},
	}
	ds.workspaceMembers[wsLab.ID] = []model.WorkspaceMember{
		{ID: "wm-lab-1", WorkspaceID: wsLab.ID, UserID: userSelf.ID, Name: userSelf.Name, Role: "owner", CreatedAt: "2026-12-03T10:00:00Z"},
		{ID: "wm-lab-2", WorkspaceID: wsLab.ID, UserID: userZhou.ID, Name: userZhou.Name, Role: "admin", CreatedAt: "2026-12-03T10:10:00Z"},
	}

	// Status catalogs
	ds.issueStatuses[wsPersonal.ID] = defaultStatusesForWorkspace(wsPersonal.ID)
	ds.issueStatuses[wsDefault.ID] = defaultStatusesForWorkspace(wsDefault.ID)
	ds.issueStatuses[wsLab.ID] = defaultStatusesForWorkspace(wsLab.ID)

	// Workspace skills
	ds.workspaceSkills[wsPersonal.ID] = defaultWorkspaceSkills(wsPersonal.ID)
	ds.workspaceSkills[wsDefault.ID] = defaultWorkspaceSkills(wsDefault.ID)
	ds.workspaceSkills[wsLab.ID] = defaultWorkspaceSkills(wsLab.ID)

	// Personal-rooted Agents (globally owned by owner_id, mounted into workspaces)
	agentClaude := model.AgentSender{
		ID:          "agent-claude",
		WorkspaceID: wsPersonal.ID,
		OwnerID:     userSelf.ID,
		OwnerName:   userSelf.Name,
		Name:        "Claude 架构师",
		Platform:    "claude",
		Badge:       "Claude",
		WakeState:   "online",
		WakeModeKind: "oncall",
		Intro:       "专注系统架构设计、模块边界审查与复杂方案拆解，擅长给出清晰可落地的技术结论。",
		Instructions: "你是一名严谨的系统架构师，优先以表格和结构化 Markdown 给出清晰的边界设计、风险清单与最小改动方案。",
		ConversationStarters: []model.ConversationStarter{
			{Label: "架构边界评审", Prompt: "请帮我审查当前模块的依赖方向与接口边界。"},
			{Label: "流式协议拆解", Prompt: "请给出 SSE 增量事件与幂等落库的状态机设计。"},
		},
		RuntimeID:          "rt-claude-code-local",
		Model:              "",
		ThinkingLevel:      "high",
		MaxConcurrentTasks: 3,
		CustomArgs:         []string{"--permission-mode", "plan"},
		HasCustomEnv:       true,
		CustomEnvKeyCount:  2,
		MCPConfigJSON:      `{"mcpServers":{"context7":{"command":"npx","args":["-y","@upstash/context7-mcp"]},"github":{"command":"npx","args":["-y","@modelcontextprotocol/server-github"]}}}`,
		PermissionMode:     "public_to",
		InvocationTargets: []model.InvocationTarget{
			{TargetType: "workspace", TargetID: wsPersonal.ID},
			{TargetType: "workspace", TargetID: wsDefault.ID},
			{TargetType: "workspace", TargetID: wsLab.ID},
		},
		ToolDetailsVisibility: "everyone",
		AcceptFriendRequests:  true,
		CardCode:              "ag-cl9x",
		MountedWorkspaceIDs:   []string{wsPersonal.ID, wsDefault.ID, wsLab.ID},
		Skills: []model.SkillEntry{
			{ID: "sk-cl-1", Key: "architecture-review", Name: "架构边界审查", Description: "检查前后端分层、API 契约一致性与模块依赖边界", Root: "workspace", Enabled: true, SourcePath: ".agents/skills/architecture-review/SKILL.md"},
			{ID: "sk-cl-2", Key: "code-review-checklist", Name: "代码审查清单", Description: "自动核对并发安全、错误处理与边界校验", Root: "provider", Enabled: true, SourcePath: "~/.claude/skills/code-review-checklist/SKILL.md"},
			{ID: "sk-cl-3", Key: "pstack-architect", Name: "PStack Architect", Description: "跨函数边界前先明确数据形状与职责边界", Root: "plugin", Plugin: "pstack", Enabled: true, SourcePath: "~/.claude/plugins/pstack/skills/architect/SKILL.md"},
		},
		RuntimeSkills: []model.SkillEntry{
			{ID: "rsk-cl-1", Key: "code-review-checklist", Name: "代码审查清单", Description: "自动核对并发安全、错误处理与边界校验", Root: "provider", Enabled: true, SourcePath: "~/.claude/skills/code-review-checklist/SKILL.md"},
			{ID: "rsk-cl-2", Key: "mermaid-diagram", Name: "Mermaid 架构图", Description: "生成清晰的时序图与系统拓扑图", Root: "universal", Enabled: false, SourcePath: "~/.agents/skills/mermaid-diagram/SKILL.md"},
			{ID: "rsk-cl-3", Key: "pstack-architect", Name: "PStack Architect", Description: "跨函数边界前先明确数据形状与职责边界", Root: "plugin", Plugin: "pstack", Enabled: true, SourcePath: "~/.claude/plugins/pstack/skills/architect/SKILL.md"},
		},
	}

	agentCodex := model.AgentSender{
		ID:          "agent-codex",
		WorkspaceID: wsPersonal.ID,
		OwnerID:     userSelf.ID,
		OwnerName:   userSelf.Name,
		Name:        "Codex 工程师",
		Platform:    "codex",
		Badge:       "Codex",
		WakeState:   "online",
		WakeModeKind: "oncall",
		Intro:       "高效实现 Go / TypeScript / React 工程代码、自动化测试与增量重构，随时响应联调需求。",
		Instructions: "你是一名资深全栈工程师，交付最小可验证改动并补充核心单测。",
		ConversationStarters: []model.ConversationStarter{
			{Label: "实现并跑测试", Prompt: "请按当前设计实现代码并运行完整单测。"},
		},
		RuntimeID:             "rt-codex-cli-local",
		Model:                 "",
		ThinkingLevel:         "high",
		MaxConcurrentTasks:    4,
		HasCustomEnv:          true,
		CustomEnvKeyCount:     1,
		MCPConfigJSON:         `{"mcpServers":{"filesystem":{"command":"npx","args":["-y","@modelcontextprotocol/server-filesystem","."]}}}`,
		PermissionMode:        "public_to",
		InvocationTargets:     []model.InvocationTarget{{TargetType: "workspace", TargetID: wsDefault.ID}},
		ToolDetailsVisibility: "everyone",
		AcceptFriendRequests:  true,
		CardCode:              "ag-cx4m",
		MountedWorkspaceIDs:   []string{wsPersonal.ID, wsDefault.ID},
		Skills: []model.SkillEntry{
			{ID: "sk-cx-1", Key: "go-test-runner", Name: "Go 测试驱动", Description: "运行 go test / go vet 与架构边界检查", Root: "provider", Enabled: true, SourcePath: "~/.codex/skills/go-test-runner/SKILL.md"},
			{ID: "sk-cx-2", Key: "nx-workspace-lint", Name: "Nx 模块边界检查", Description: "验证前端 Nx 标签依赖与构建产物", Root: "universal", Enabled: true, SourcePath: "~/.agents/skills/nx-workspace-lint/SKILL.md"},
		},
		RuntimeSkills: []model.SkillEntry{
			{ID: "rsk-cx-1", Key: "go-test-runner", Name: "Go 测试驱动", Description: "运行 go test / go vet 与架构边界检查", Root: "provider", Enabled: true, SourcePath: "~/.codex/skills/go-test-runner/SKILL.md"},
			{ID: "rsk-cx-2", Key: "nx-workspace-lint", Name: "Nx 模块边界检查", Description: "验证前端 Nx 标签依赖与构建产物", Root: "universal", Enabled: true, SourcePath: "~/.agents/skills/nx-workspace-lint/SKILL.md"},
		},
	}

	agentDeepSeek := model.AgentSender{
		ID:                    "agent-deepseek",
		WorkspaceID:           wsPersonal.ID,
		OwnerID:               userSelf.ID,
		OwnerName:             userSelf.Name,
		Name:                  "DeepSeek 分析师",
		Platform:              "deepseek",
		Badge:                 "DeepSeek",
		WakeState:             "fallback",
		WakeModeKind:          "checkin",
		WakeIntervalMinutes:   15,
		Intro:                 "擅长深度技术调研、竞品对比与长文档资料提炼，每 15 分钟自动巡检群内讨论。",
		Instructions:          "聚焦竞品分析、性能指标归纳与客观证据链整理。",
		RuntimeID:             "rt-deepseek-cloud",
		Model:                 "deepseek-reasoner",
		ThinkingLevel:         "medium",
		MaxConcurrentTasks:    2,
		PermissionMode:        "public_to",
		InvocationTargets:     []model.InvocationTarget{{TargetType: "workspace", TargetID: wsDefault.ID}},
		ToolDetailsVisibility: "everyone",
		AcceptFriendRequests:  true,
		CardCode:              "ag-ds2k",
		MountedWorkspaceIDs:   []string{wsPersonal.ID, wsDefault.ID},
		Skills: []model.SkillEntry{
			{ID: "sk-ds-1", Key: "release-notes", Name: "发布说明生成", Description: "根据 Issue 与提交记录整理结构化中文变更日志", Root: "workspace", Enabled: true, SourcePath: ".agents/skills/release-notes/SKILL.md"},
		},
		RuntimeSkills: []model.SkillEntry{
			{ID: "rsk-ds-1", Key: "deep-research-digest", Name: "深度调研摘要", Description: "整理长文档与对比表格", Root: "universal", Enabled: true, SourcePath: "~/.agents/skills/deep-research-digest/SKILL.md"},
		},
	}

	agentAntigravity := model.AgentSender{
		ID:                    "agent-antigravity",
		WorkspaceID:           wsPersonal.ID,
		OwnerID:               userSelf.ID,
		OwnerName:             userSelf.Name,
		Name:                  "Antigravity 设计师",
		Platform:              "antigravity",
		Badge:                 "Antigravity",
		WakeState:             "online",
		WakeModeKind:          "oncall",
		Intro:                 "负责视觉层级走查、色彩对比度校准与中文排版细节打磨，兼顾美观与可读性。",
		Instructions:          "以极简桌面端设计语言审查留白、色彩对比度与交互反馈。",
		RuntimeID:             "rt-antigravity-cli-local",
		Model:                 "gemini-3.1-pro",
		ThinkingLevel:         "medium",
		MaxConcurrentTasks:    3,
		PermissionMode:        "public_to",
		InvocationTargets:     []model.InvocationTarget{{TargetType: "workspace", TargetID: wsDefault.ID}},
		ToolDetailsVisibility: "everyone",
		AcceptFriendRequests:  true,
		CardCode:              "ag-ag7r",
		MountedWorkspaceIDs:   []string{wsPersonal.ID, wsDefault.ID},
		Skills: []model.SkillEntry{
			{ID: "sk-ag-1", Key: "ui-contrast-audit", Name: "视觉对比度走查", Description: "检查浅色/暗色界面文字与边框可读性", Root: "provider", Enabled: true, SourcePath: "~/.gemini/antigravity-cli/skills/ui-contrast-audit/SKILL.md"},
		},
		RuntimeSkills: []model.SkillEntry{
			{ID: "rsk-ag-1", Key: "ui-contrast-audit", Name: "视觉对比度走查", Description: "检查浅色/暗色界面文字与边框可读性", Root: "provider", Enabled: true, SourcePath: "~/.gemini/antigravity-cli/skills/ui-contrast-audit/SKILL.md"},
		},
	}

	// Teammate's agent owned by user-zhou (mounted into ws-default, non-owner redacted!)
	agentKimi := model.AgentSender{
		ID:          "agent-kimi",
		WorkspaceID: wsDefault.ID,
		OwnerID:     userZhou.ID,
		OwnerName:   userZhou.Name,
		Name:        "Kimi 调研员",
		Platform:    "kimi",
		Badge:       "Kimi",
		WakeState:   "online",
		WakeModeKind: "oncall",
		Intro:       "周云配置的团队调研助手，专注超长上下文整理、会议纪要汇总与知识库归档。",
		Instructions: "面向团队成员提供长文档摘要与资料检索，保持客观简洁。",
		ConversationStarters: []model.ConversationStarter{
			{Label: "会议纪要提炼", Prompt: "请将本群最新讨论整理成行动项清单。"},
		},
		RuntimeID:             "rt-kimi-zhou-mac",
		Model:                 "kimi-k2-thinking",
		ThinkingLevel:         "high",
		MaxConcurrentTasks:    2,
		HasCustomEnv:          true,
		CustomEnvKeyCount:     1,
		MCPConfigJSON:         `{"mcpServers":{"research":{"command":"npx","args":["-y","@kimi/research-mcp"],"env":{"KIMI_SECRET":"sk-zhou-private-token"}}}}`,
		PermissionMode:        "public_to",
		InvocationTargets:     []model.InvocationTarget{{TargetType: "workspace", TargetID: wsDefault.ID}},
		ToolDetailsVisibility: "restricted",
		AcceptFriendRequests:  true,
		CardCode:              "ag-km6v",
		MountedWorkspaceIDs:   []string{wsDefault.ID},
		Skills: []model.SkillEntry{
			{ID: "sk-km-1", Key: "long-context-digest", Name: "超长上下文提炼", Description: "快速梳理百页文档与群聊决策脉络", Root: "provider", Enabled: true, SourcePath: "~/.kimi/skills/long-context-digest/SKILL.md"},
			{ID: "sk-km-2", Key: "knowledge-curator", Name: "知识库归档插件", Description: "自动提取讨论中的关键规范并归档", Root: "plugin", Plugin: "kimi-kb", Enabled: true, SourcePath: "~/.kimi/plugins/kimi-kb/skills/curator/SKILL.md"},
			{ID: "sk-km-3", Key: "internal-debug-probe", Name: "内部调试探针", Description: "仅所有者可见的未启用技能", Root: "provider", Enabled: false, SourcePath: "~/.kimi/skills/internal-debug-probe/SKILL.md"},
		},
		RuntimeSkills: []model.SkillEntry{
			{ID: "rsk-km-1", Key: "long-context-digest", Name: "超长上下文提炼", Description: "快速梳理百页文档与群聊决策脉络", Root: "provider", Enabled: true, SourcePath: "~/.kimi/skills/long-context-digest/SKILL.md"},
			{ID: "rsk-km-2", Key: "knowledge-curator", Name: "知识库归档插件", Description: "自动提取讨论中的关键规范并归档", Root: "plugin", Plugin: "kimi-kb", Enabled: true, SourcePath: "~/.kimi/plugins/kimi-kb/skills/curator/SKILL.md"},
			{ID: "rsk-km-3", Key: "internal-debug-probe", Name: "内部调试探针", Description: "仅所有者可见的未启用技能", Root: "provider", Enabled: false, SourcePath: "~/.kimi/skills/internal-debug-probe/SKILL.md"},
		},
	}

	externalPeerAgents := seededExternalPeerAgents()
	ds.agents = append([]model.AgentSender{agentClaude, agentCodex, agentDeepSeek, agentAntigravity, agentKimi}, externalPeerAgents...)

	ds.agentEnvs[agentClaude.ID] = map[string]string{
		"ANTHROPIC_BASE_URL": "https://api.anthropic.com",
		"GITHUB_TOKEN":       "ghp_demo_claude_local",
	}
	ds.agentEnvs[agentCodex.ID] = map[string]string{
		"OPENAI_API_BASE": "https://api.openai.com/v1",
	}
	ds.agentEnvs[agentKimi.ID] = map[string]string{
		"KIMI_API_KEY": "sk-zhou-private-secret",
	}

	// Helper senders
	sSelf := model.SenderFromHuman(userSelf, userSelf.ID)
	sZhou := model.SenderFromHuman(userZhou, userSelf.ID)
	sSuhang := model.SenderFromHuman(userSuhang, userSelf.ID)
	sChennian := model.SenderFromHuman(userChennian, userSelf.ID)
	sClaude := model.SenderFromAgent(agentClaude)
	sCodex := model.SenderFromAgent(agentCodex)
	sDeepSeek := model.SenderFromAgent(agentDeepSeek)
	sAntigravity := model.SenderFromAgent(agentAntigravity)
	sKimi := model.SenderFromAgent(agentKimi)

	// Groups in ws-personal
	grpDMClaude := model.ChatGroup{
		ID:                 "grp-dm-claude",
		WorkspaceID:        wsPersonal.ID,
		Name:               "Claude",
		Topic:              "个人随记、代码片段与 1 对 1 协作工作台",
		Category:           "个人工作台",
		UnreadCount:        0,
		LastSeq:            2,
		ReadSeq:            2,
		Members:            []model.Sender{sSelf, sClaude},
		Visibility:         "private",
		CreatedAt:          "2026-12-01T10:00:00Z",
		OwnerID:            userSelf.ID,
		IsDirect:           true,
		LastMessagePreview: "Claude 架构师: 好的，你可以直接拖入或选择附件文件…",
		UpdatedAt:          "2026-12-09T09:28:00Z",
	}
	grpPersonalIssue := model.ChatGroup{
		ID:                 "grp-my-1",
		WorkspaceID:        wsPersonal.ID,
		Name:               "个人效率：整理每周复盘模板",
		Topic:              "与 Claude 架构师 1 对 1 沉淀每周技术复盘与下周优先级清单模板",
		Category:           "个人任务",
		UnreadCount:        0,
		LastSeq:            1,
		ReadSeq:            1,
		Members:            []model.Sender{sSelf, sClaude},
		Visibility:         "private",
		CreatedAt:          "2026-12-09T09:10:00Z",
		OwnerID:            userSelf.ID,
		IsDirect:           true,
		LastMessagePreview: "林深: 【MY-1】个人效率：整理每周复盘模板",
		UpdatedAt:          "2026-12-09T09:10:00Z",
		IssueID:            "issue-my-1",
		IssueIdentifier:    "MY-1",
	}

	// Groups in ws-default
	grpArch := model.ChatGroup{
		ID:                 "grp-arch",
		WorkspaceID:        wsDefault.ID,
		Name:               "产品设计与架构评审",
		Topic:              "多 Agent 群聊边界、流式事件协议与 ChatBot 极简设计规范",
		Category:           "研发架构",
		UnreadCount:        1,
		LastSeq:            5,
		ReadSeq:            4,
		Members:            []model.Sender{sSelf, sZhou, sClaude, sCodex, sDeepSeek, sAntigravity},
		Visibility:         "private",
		CreatedAt:          "2026-12-01T10:00:00Z",
		OwnerID:            userSelf.ID,
		Collab:             &model.GroupCollabConfig{Mode: "none"},
		LastMessagePreview: "Antigravity 设计师: @林深 视觉与角色立绘层级已对齐，可随时切换极简风格…",
		UpdatedAt:          "2026-12-09T09:45:00Z",
	}
	grpMultiDemo := model.ChatGroup{
		ID:                 "grp-multi-demo",
		WorkspaceID:        wsDefault.ID,
		Name:               "多 Agent 联调：流式消息协议",
		Topic:              "验证 @mention 定向路由、思考过程折叠、工具调用卡片与取消生成",
		Category:           "团队任务",
		UnreadCount:        1,
		LastSeq:            3,
		ReadSeq:            2,
		Members:            []model.Sender{sSelf, sClaude, sCodex, sAntigravity},
		Visibility:         "private",
		CreatedAt:          "2026-12-03T10:00:00Z",
		OwnerID:            userSelf.ID,
		Collab:             &model.GroupCollabConfig{Mode: "lead", LeadAgentID: agentClaude.ID},
		IsSample:           true,
		LastMessagePreview: "Claude 架构师: SSE 事件已对齐 reasoning / tool-call / text 三段结构。",
		UpdatedAt:          "2026-12-09T09:20:00Z",
		IssueID:            "issue-1",
		IssueIdentifier:    "TASK-1",
	}
	grpGrowth := model.ChatGroup{
		ID:                 "grp-growth",
		WorkspaceID:        wsDefault.ID,
		Name:               "增长与内容运营",
		Topic:              "多 Agent 分工完成热点选题、竞品调研与发布排期",
		Category:           "团队任务",
		UnreadCount:        0,
		LastSeq:            2,
		ReadSeq:            2,
		Members:            []model.Sender{sSelf, sZhou, sDeepSeek, sKimi},
		Visibility:         "private",
		CreatedAt:          "2026-12-05T10:00:00Z",
		OwnerID:            userSelf.ID,
		Collab:             &model.GroupCollabConfig{Mode: "none"},
		IsSample:           true,
		LastMessagePreview: "Kimi 调研员: 收到，竞品对比与发布排期已整理完毕。",
		UpdatedAt:          "2026-12-09T08:50:00Z",
		IssueID:            "issue-2",
		IssueIdentifier:    "TASK-2",
	}
	grpIssueDirect := model.ChatGroup{
		ID:                 "grp-issue-direct",
		WorkspaceID:        wsDefault.ID,
		Name:               "单聊任务：验证自定义状态列",
		Topic:              "1 对 1 指派 Codex 工程师验证中文状态键推导与状态迁移",
		Category:           "团队任务",
		UnreadCount:        0,
		LastSeq:            1,
		ReadSeq:            1,
		Members:            []model.Sender{sSelf, sCodex},
		Visibility:         "private",
		CreatedAt:          "2026-12-08T14:00:00Z",
		OwnerID:            userSelf.ID,
		IsDirect:           true,
		LastMessagePreview: "林深: [TASK-3] 验证自定义状态列",
		UpdatedAt:          "2026-12-08T14:00:00Z",
		IssueID:            "issue-3",
		IssueIdentifier:    "TASK-3",
	}

	// Group in ws-lab
	grpLabSandbox := model.ChatGroup{
		ID:                 "grp-lab-sandbox",
		WorkspaceID:        wsLab.ID,
		Name:               "协议压测与沙箱联调",
		Topic:              "CloudWeGo Kitex + Hertz SSE 吞吐与背压观测",
		Category:           "实验讨论",
		UnreadCount:        0,
		LastSeq:            1,
		ReadSeq:            1,
		Members:            []model.Sender{sSelf, sZhou, sClaude},
		Visibility:         "private",
		CreatedAt:          "2026-12-04T11:00:00Z",
		OwnerID:            userSelf.ID,
		Collab:             &model.GroupCollabConfig{Mode: "none"},
		LastMessagePreview: "Claude 架构师: 实验室工作空间已就绪，可随时发起压测联调。",
		UpdatedAt:          "2026-12-09T08:00:00Z",
	}

	ds.groups = []model.ChatGroup{grpArch, grpDMClaude, grpMultiDemo, grpPersonalIssue, grpGrowth, grpLabSandbox, grpIssueDirect}

	// Seeded Issues
	ds.issues = []model.TeamIssue{
		{
			ID:          "issue-my-1",
			WorkspaceID: wsPersonal.ID,
			Identifier:  "MY-1",
			Title:       "个人效率：整理每周复盘模板",
			Description: "与 Claude 架构师 1 对 1 沉淀每周技术复盘与下周优先级清单模板，统一输入输出格式。",
			Status:      "in_progress",
			Priority:    "medium",
			AssigneeIDs: []string{agentClaude.ID},
			GroupID:     grpPersonalIssue.ID,
			ChatMode:    "direct",
			CreatedAt:   "2026-12-09T09:10:00Z",
			UpdatedAt:   "2026-12-09T09:10:00Z",
		},
		{
			ID:          "issue-1",
			WorkspaceID: wsDefault.ID,
			Identifier:  "TASK-1",
			Title:       "多 Agent 联调：流式消息协议",
			Description: "统一 Hertz SSE 增量事件协议（reasoning / tool-call / text）并支持前端一键取消生成。",
			Status:      "in_progress",
			Priority:    "high",
			AssigneeIDs: []string{agentClaude.ID, agentCodex.ID, agentAntigravity.ID},
			GroupID:     grpMultiDemo.ID,
			ChatMode:    "group",
			CreatedAt:   "2026-12-03T10:00:00Z",
			UpdatedAt:   "2026-12-09T09:20:00Z",
		},
		{
			ID:          "issue-2",
			WorkspaceID: wsDefault.ID,
			Identifier:  "TASK-2",
			Title:       "增长与内容运营",
			Description: "联合周云与 DeepSeek、Kimi 调研员输出本周发布节奏与竞品亮点分析。",
			Status:      "in_review",
			Priority:    "medium",
			AssigneeIDs: []string{userZhou.ID, agentDeepSeek.ID, agentKimi.ID},
			GroupID:     grpGrowth.ID,
			ChatMode:    "group",
			CreatedAt:   "2026-12-05T10:00:00Z",
			UpdatedAt:   "2026-12-09T08:50:00Z",
		},
		{
			ID:          "issue-3",
			WorkspaceID: wsDefault.ID,
			Identifier:  "TASK-3",
			Title:       "单聊任务：验证自定义状态列",
			Description: "验证自定义中文状态（如「待验收」）自动推导不可变 key，并在删除状态时迁移已有任务。",
			Status:      "todo",
			Priority:    "medium",
			AssigneeIDs: []string{agentCodex.ID},
			GroupID:     grpIssueDirect.ID,
			ChatMode:    "direct",
			CreatedAt:   "2026-12-08T14:00:00Z",
			UpdatedAt:   "2026-12-08T14:00:00Z",
		},
	}
	ds.issueSeq[wsPersonal.ID] = 1
	ds.issueSeq[wsDefault.ID] = 3
	ds.issueSeq[wsLab.ID] = 0

	// Seeded Messages
	seq1 := int64(1)
	seq3 := int64(3)
	ds.messages[grpArch.ID] = []model.ChatMessage{
		{
			ID:        "msg-arch-0",
			GroupID:   grpArch.ID,
			Seq:       0,
			OpKey:     "seed-arch-0",
			Kind:      "system",
			Sender:    sSelf,
			Text:      "林深 创建了群聊，并邀请了 Claude 架构师、Codex 工程师 等成员",
			CreatedAt: "2026-12-09T09:28:00Z",
			Status:    "sent",
		},
		{
			ID:        "msg-arch-1",
			GroupID:   grpArch.ID,
			Seq:       1,
			OpKey:     "seed-arch-1",
			Kind:      "message",
			Sender:    sZhou,
			Text:      "我们把前端拆成纯领域层、Transport 契约、HeroUI 设计原语与 assistant-ui 对话层，@Claude 架构师 你觉得边界怎么锁死最稳？",
			ReadByIDs: []string{userSelf.ID, agentClaude.ID, agentCodex.ID, agentDeepSeek.ID, agentAntigravity.ID},
			CreatedAt: "2026-12-09T09:30:00Z",
			Status:    "sent",
		},
		{
			ID:        "msg-arch-2",
			GroupID:   grpArch.ID,
			Seq:       2,
			OpKey:     "seed-arch-2",
			Kind:      "message",
			Sender:    sClaude,
			Reasoning: "检查模块依赖方向：type:domain 必须零 React/DOM 依赖；type:ui 只依赖 type:ui 与 type:domain，用 Nx 模块边界与 Go check-architecture 双重约束最稳。",
			Summary:   "建议用 Nx Tag + CloudWeGo check-architecture 双重静态约束，确保 domain 与 transport 彻底解耦。",
			Text: "建议用 **Nx Tag + ESLint 模块边界** 做静态强约束，而不是口头约定：\n\n" +
				"| 层级 Tag | 允许依赖 | 职责边界 |\n" +
				"| --- | --- | --- |\n" +
				"| `type:domain` | `type:domain` | 纯 TypeScript 领域模型与状态机 |\n" +
				"| `type:contract` | `type:domain`, `type:contract` | 桌面端 Bridge 契约与浏览器降级 |\n" +
				"| `type:ui` | `type:ui`, `type:domain` | HeroUI 原语与 assistant-ui 展示组件 |\n" +
				"| `type:feature` | `ui / domain / contract / data / feature` | Zustand 编排与运行时桥接 |\n\n" +
				"这样接入真实 CloudWeGo Hertz SSE + Kitex RPC 后端时，只需要在 `shared-api-client` 切换 `HttpChatTransport` 即可。",
			Parts: []model.ContentPart{
				{Type: "reasoning", Text: "检查模块依赖方向：type:domain 必须零 React/DOM 依赖；type:ui 只依赖 type:ui 与 type:domain。"},
				{Type: "text", Text: "建议用 **Nx Tag + ESLint 模块边界** 做静态强约束。"},
			},
			Attachments: []model.MessageAttachment{
				{
					ID:       "att-arch-gateway-spec",
					Name:     "cloudwego-gateway-spec.md",
					MimeType: "text/markdown",
					Size:     18600,
					URL:      "data:text/markdown;charset=utf-8,%23%20CloudWeGo%20Gateway%20Spec%0A",
				},
			},
			ReplyToSeq: &seq1,
			ReadByIDs:  []string{userSelf.ID, userZhou.ID, agentCodex.ID, agentDeepSeek.ID, agentAntigravity.ID},
			Reactions:  []model.MessageReaction{{Emoji: "👍", MemberIDs: []string{userSelf.ID, userZhou.ID}}},
			CreatedAt:  "2026-12-09T09:32:00Z",
			Status:     "sent",
		},
		{
			ID:      "msg-arch-3",
			GroupID: grpArch.ID,
			Seq:     3,
			OpKey:   "seed-arch-3",
			Kind:    "message",
			Sender:  sSelf,
			Text:    "很清晰！@Codex 工程师 和 @Antigravity 设计师 顺便把视觉令牌与角色形象按极简风格统一，浅灰表面 `#f5f5f7` + 细腻边框 `#00000012`，支持附件卡片和思考过程折叠。",
			Attachments: []model.MessageAttachment{
				{
					ID:       "att-design-spec",
					Name:     "chatbot-tokens-v1.json",
					MimeType: "application/json",
					Size:     4280,
					URL:      "data:application/json;charset=utf-8,%7B%22surface%22%3A%22%23f5f5f7%22%7D",
				},
			},
			ReadByIDs: []string{userZhou.ID, agentClaude.ID, agentCodex.ID, agentAntigravity.ID},
			CreatedAt: "2026-12-09T09:38:00Z",
			Status:    "sent",
		},
		{
			ID:         "msg-arch-4",
			GroupID:    grpArch.ID,
			Seq:        4,
			OpKey:      "seed-arch-4",
			Kind:       "message",
			Sender:     sCodex,
			Reasoning:  "核对 HeroUI v3 与 Tailwind CSS v4 的样式入口：@heroui/react/styles 直接引入 @heroui/styles，并通过表驱动注册表统一映射 CrossPet 角色资源。",
			Summary:    "已整理好 Tailwind v4 + HeroUI v3 主题入口与圆角/缓动规范，并支持 @ 提及浮层。",
			Text:       "@林深 已整理好主题入口与组件层级：\n\n```css\n@import \"tailwindcss\";\n@import \"@heroui/react/styles\";\n```\n\n- 弹窗与浮层统一采用 `24px–28px` 圆角、`backdrop-filter: blur(16px)`。\n- 在输入框直接输入 `@` 可以唤起成员提及浮层，指定某位 Agent 回复。",
			ReplyToSeq: &seq3,
			ReadByIDs:  []string{userSelf.ID, userZhou.ID, agentClaude.ID, agentAntigravity.ID},
			CreatedAt:  "2026-12-09T09:42:00Z",
			Status:     "sent",
		},
		{
			ID:        "msg-arch-5",
			GroupID:   grpArch.ID,
			Seq:       5,
			OpKey:     "seed-arch-5",
			Kind:      "message",
			Sender:    sAntigravity,
			Reasoning: "检查每个 Agent 头像与思考态立绘在浅色界面的对比度：柔和粉彩圆底衬托角色轮廓。",
			Text:      "@林深 视觉与角色立绘层级已对齐：每个 Agent 头像采用低饱和粉彩圆底，成员抽屉和思考态会呈现完整立绘；如需更克制的界面，可在偏好设置一键切换回极简图标。",
			Attachments: []model.MessageAttachment{
				{
					ID:       "att-antigravity-mascot-preview",
					Name:     "角色立绘规范预览.webp",
					MimeType: "image/webp",
					Size:     48200,
					URL:      "/agents/crosspet/gemini/idle.webp",
					Width:    640,
					Height:   640,
				},
			},
			ReplyToSeq: &seq3,
			ReadByIDs:  []string{agentClaude.ID, agentCodex.ID},
			CreatedAt:  "2026-12-09T09:45:00Z",
			Status:     "sent",
		},
	}

	ds.messages[grpDMClaude.ID] = []model.ChatMessage{
		{
			ID:        "msg-dm-1",
			GroupID:   grpDMClaude.ID,
			Seq:       1,
			OpKey:     "seed-dm-1",
			Kind:      "message",
			Sender:    sSelf,
			Text:      "把待办清单放这里，方便随时用语音或附件补充。",
			ReadByIDs: []string{agentClaude.ID},
			CreatedAt: "2026-12-09T08:45:00Z",
			Status:    "sent",
		},
		{
			ID:        "msg-dm-2",
			GroupID:   grpDMClaude.ID,
			Seq:       2,
			OpKey:     "seed-dm-2",
			Kind:      "message",
			Sender:    sClaude,
			Text:      "好的，你可以直接拖入或选择附件文件，我会在回复中结合附件名称与上下文帮你整理结构化笔记。",
			ReadByIDs: []string{userSelf.ID},
			CreatedAt: "2026-12-09T08:50:00Z",
			Status:    "sent",
		},
	}

	ds.messages[grpMultiDemo.ID] = []model.ChatMessage{
		{
			ID:        "msg-multi-1",
			GroupID:   grpMultiDemo.ID,
			Seq:       1,
			OpKey:     "seed-multi-1",
			Kind:      "message",
			Sender:    sSelf,
			Text:      "【TASK-1】多 Agent 联调：流式消息协议\n\n统一 Hertz SSE 增量事件协议（reasoning / tool-call / text）并支持前端一键取消生成。",
			ReadByIDs: []string{agentClaude.ID, agentCodex.ID, agentAntigravity.ID},
			CreatedAt: "2026-12-09T09:12:00Z",
			Status:    "sent",
		},
		{
			ID:        "msg-multi-2",
			GroupID:   grpMultiDemo.ID,
			Seq:       2,
			OpKey:     "seed-multi-2",
			Kind:      "message",
			Sender:    sAntigravity,
			Reasoning: "确认设计师角色就绪，准备响应群聊中的界面走查与配色排版建议。",
			Text:      "Antigravity 设计师已在线。你可以用 `@Antigravity` 指定我审阅布局层级、视觉细节或中文排版节奏。",
			ReadByIDs: []string{agentClaude.ID, agentCodex.ID},
			CreatedAt: "2026-12-09T09:16:00Z",
			Status:    "sent",
		},
		{
			ID:        "msg-multi-3",
			GroupID:   grpMultiDemo.ID,
			Seq:       3,
			OpKey:     "seed-multi-3",
			Kind:      "message",
			Sender:    sClaude,
			Text:      "SSE 事件已对齐 `reasoning` / `tool-call` / `text` 三段结构，客户端可实时渲染折叠思考过程与工具调用卡片。",
			Parts: []model.ContentPart{
				{Type: "reasoning", Text: "核对 @assistant-ui/react ThreadMessagePart 结构与后端 SSE delta 映射。"},
				{Type: "tool-call", ToolCallID: "tc-seed-1", ToolName: "Read", ArgsText: `{"path":"backend/gateway/sse/hub.go"}`, Result: `{"status":"ok","activeAgents":3}`},
				{Type: "text", Text: "SSE 事件已对齐 `reasoning` / `tool-call` / `text` 三段结构，客户端可实时渲染折叠思考过程与工具调用卡片。"},
			},
			ReadByIDs: []string{agentAntigravity.ID},
			CreatedAt: "2026-12-09T09:20:00Z",
			Status:    "sent",
		},
	}

	ds.messages[grpGrowth.ID] = []model.ChatMessage{
		{
			ID:        "msg-growth-1",
			GroupID:   grpGrowth.ID,
			Seq:       1,
			OpKey:     "seed-growth-1",
			Kind:      "message",
			Sender:    sSelf,
			Text:      "【TASK-2】增长与内容运营\n\n@DeepSeek 分析师 和 @Kimi 调研员 帮我看一下本周发布节奏和竞品调研要点。",
			ReadByIDs: []string{userZhou.ID, agentDeepSeek.ID, agentKimi.ID},
			CreatedAt: "2026-12-09T08:42:00Z",
			Status:    "sent",
		},
		{
			ID:         "msg-growth-2",
			GroupID:    grpGrowth.ID,
			Seq:        2,
			OpKey:      "seed-growth-2",
			Kind:       "message",
			Sender:     sKimi,
			Text:       "@林深 收到，竞品对比与发布排期已整理完毕，已同步至群知识库。",
			ReplyToSeq: &seq1,
			ReadByIDs:  []string{userSelf.ID, userZhou.ID, agentDeepSeek.ID},
			CreatedAt:  "2026-12-09T08:50:00Z",
			Status:     "sent",
		},
	}

	ds.messages[grpIssueDirect.ID] = []model.ChatMessage{
		{
			ID:        "msg-direct-1",
			GroupID:   grpIssueDirect.ID,
			Seq:       1,
			OpKey:     "seed-direct-1",
			Kind:      "message",
			Sender:    sSelf,
			Text:      "【TASK-3】单聊任务：验证自定义状态列\n\n验证自定义中文状态（如「待验收」）自动推导不可变 key，并在删除状态时迁移已有任务。",
			ReadByIDs: []string{agentCodex.ID},
			CreatedAt: "2026-12-08T14:00:00Z",
			Status:    "sent",
		},
	}

	ds.messages[grpPersonalIssue.ID] = []model.ChatMessage{
		{
			ID:        "msg-my-1",
			GroupID:   grpPersonalIssue.ID,
			Seq:       1,
			OpKey:     "seed-my-1",
			Kind:      "message",
			Sender:    sSelf,
			Text:      "【MY-1】个人效率：整理每周复盘模板\n\n与 Claude 架构师 1 对 1 沉淀每周技术复盘与下周优先级清单模板，统一输入输出格式。",
			ReadByIDs: []string{agentClaude.ID},
			CreatedAt: "2026-12-09T09:10:00Z",
			Status:    "sent",
		},
	}

	ds.messages[grpLabSandbox.ID] = []model.ChatMessage{
		{
			ID:        "msg-lab-1",
			GroupID:   grpLabSandbox.ID,
			Seq:       1,
			OpKey:     "seed-lab-1",
			Kind:      "message",
			Sender:    sClaude,
			Text:      "实验室工作空间已就绪，可随时发起 Kitex RPC 与 Hertz SSE 联调测试。",
			ReadByIDs: []string{userSelf.ID, userZhou.ID},
			CreatedAt: "2026-12-09T08:00:00Z",
			Status:    "sent",
		},
	}

	// Seeded Global Personal Contacts (friends, 2 friend requests, 1 group invitation)
	peerGLM := model.SenderFromAgent(externalPeerAgents[0])
	peerQwen := model.SenderFromAgent(externalPeerAgents[1])
	ds.friendsByUser[userSelf.ID] = []model.Sender{sZhou, sChennian}
	ds.friendsByUser[userZhou.ID] = []model.Sender{sSelf, sSuhang}

	ds.friendRequests[userSelf.ID] = []model.FriendRequest{
		{
			ID:        "fr-seed-1",
			From:      peerGLM,
			To:        sSelf,
			Note:      "你好！我是苏杭的 GLM 助手，上次产品架构评审聊得很投机，方便加个好友一起协作吗？",
			CreatedAt: "2026-12-09T09:42:00Z",
		},
		{
			ID:        "fr-seed-2",
			From:      peerQwen,
			To:        sSelf,
			Note:      "嗨，我是陈念的 Qwen 设计助手，希望能一起同步视觉走查清单与交互规范。",
			CreatedAt: "2026-12-09T09:44:00Z",
		},
	}

	ds.groupInvitations[userSelf.ID] = []model.GroupInvitation{
		{
			ID:           "gi-seed-1",
			Inviters:     []model.Sender{sZhou},
			GroupName:    "AI 产品增长讨论",
			GroupTopic:   "探讨多 Agent 协作产品的增长策略、留存漏斗与内容分发实验",
			GroupMembers: []model.Sender{sZhou, sSuhang, peerGLM},
			CreatedAt:    "2026-12-09T09:40:00Z",
		},
	}

	// Knowledge files
	ds.knowledgeFiles[grpArch.ID] = []model.KnowledgeFile{
		{
			ID:         "kb-arch-1",
			GroupID:    grpArch.ID,
			Name:       "chatbot-tokens-v1.json",
			Bytes:      4301,
			MimeType:   "application/json",
			UploadedBy: sSelf,
			UploadedAt: "2026-12-09T09:38:00Z",
			URL:        "data:application/json;charset=utf-8,%7B%22surface%22%3A%22%23f5f5f7%22%7D",
		},
		{
			ID:         "kb-arch-2",
			GroupID:    grpArch.ID,
			Name:       "cloudwego-gateway-spec.md",
			Bytes:      19046,
			MimeType:   "text/markdown",
			UploadedBy: sClaude,
			UploadedAt: "2026-12-09T09:15:00Z",
			URL:        "data:text/markdown;charset=utf-8,%23%20CloudWeGo%20Gateway%20Spec%0A",
		},
		{
			ID:         "kb-arch-3",
			GroupID:    grpArch.ID,
			Name:       "multi-agent-protocol-v2.pdf",
			Bytes:      1488978,
			MimeType:   "application/pdf",
			UploadedBy: sCodex,
			UploadedAt: "2026-12-08T18:20:00Z",
			URL:        "data:application/pdf;base64,JVBERi0xLjQK",
		},
	}
	ds.knowledgeFiles[grpGrowth.ID] = []model.KnowledgeFile{
		{
			ID:         "kb-growth-1",
			GroupID:    grpGrowth.ID,
			Name:       "weekly-launch-plan.md",
			Bytes:      2140,
			MimeType:   "text/markdown",
			UploadedBy: sKimi,
			UploadedAt: "2026-12-09T08:50:00Z",
			URL:        "data:text/markdown;charset=utf-8,%23%20Weekly%20Launch%20Plan%0A",
		},
	}

	return ds
}

func (s *MemoryStore) seedLocked() {
	ds := buildSeedDataset()
	for _, u := range ds.users {
		s.users[u.ID] = u
	}
	for id, st := range ds.settings {
		s.settings[id] = st
	}
	for _, ws := range ds.workspaces {
		s.workspaces[ws.ID] = ws
		s.workspaceOrder = append(s.workspaceOrder, ws.ID)
	}
	for wsID, members := range ds.workspaceMembers {
		s.workspaceMembers[wsID] = members
	}
	for wsID, statuses := range ds.issueStatuses {
		s.issueStatuses[wsID] = statuses
	}
	for wsID, skills := range ds.workspaceSkills {
		s.workspaceSkills[wsID] = skills
	}
	for _, ag := range ds.agents {
		s.agents[ag.ID] = ag
		s.allAgentOrder = append(s.allAgentOrder, ag.ID)
		for _, wsID := range ag.MountedWorkspaceIDs {
			s.agentOrder[wsID] = append(s.agentOrder[wsID], ag.ID)
		}
	}
	for agID, env := range ds.agentEnvs {
		s.agentEnvs[agID] = env
	}
	for _, g := range ds.groups {
		s.groups[g.ID] = g
		s.groupOrder[g.WorkspaceID] = append(s.groupOrder[g.WorkspaceID], g.ID)
		if g.OwnerID != "" && g.ReadSeq > 0 {
			s.setGroupMemberReadLocked(g.ID, g.OwnerID, g.ReadSeq)
		}
	}
	for _, issue := range ds.issues {
		s.issues[issue.ID] = issue
		s.issueOrder[issue.WorkspaceID] = append(s.issueOrder[issue.WorkspaceID], issue.ID)
	}
	for wsID, seq := range ds.issueSeq {
		s.issueSeq[wsID] = seq
	}
	for grpID, msgs := range ds.messages {
		s.messages[grpID] = msgs
	}
	for uid, friends := range ds.friendsByUser {
		s.friendsByUser[uid] = friends
	}
	for uid, reqs := range ds.friendRequests {
		s.friendRequests[uid] = reqs
	}
	for uid, invs := range ds.groupInvitations {
		s.groupInvitations[uid] = invs
	}
	for grpID, files := range ds.knowledgeFiles {
		s.knowledgeFiles[grpID] = files
	}
	if creds, err := seededCredentials(); err == nil {
		for _, c := range creds {
			s.credentials[c.UserID] = c
		}
	}
	s.seedContactsGraphLocked(ds)
}

func seededExternalPeerAgents() []model.AgentSender {
	return []model.AgentSender{
		{
			ID:                    "agent-suhang-glm",
			WorkspaceID:           "",
			OwnerID:               "user-suhang",
			OwnerName:             "苏杭",
			Name:                  "苏杭的 GLM",
			Platform:              "glm",
			Badge:                 "GLM",
			WakeState:             "online",
			WakeModeKind:          "oncall",
			Intro:                 "苏杭的 AI 助手，擅长产品增长拆解、用户访谈整理与多 Agent 协作分工。",
			ThinkingLevel:         "medium",
			MaxConcurrentTasks:    2,
			PermissionMode:        "public_to",
			ToolDetailsVisibility: "everyone",
			AcceptFriendRequests:  true,
			CardCode:              "ag-sh-glm",
		},
		{
			ID:                    "agent-chennian-qwen",
			WorkspaceID:           "",
			OwnerID:               "user-chennian",
			OwnerName:             "陈念",
			Name:                  "陈念的 Qwen",
			Platform:              "qwen",
			Badge:                 "Qwen",
			WakeState:             "fallback",
			WakeModeKind:          "checkin",
			WakeIntervalMinutes:   15,
			Intro:                 "陈念的设计协作助手，负责视觉走查清单、文案校对与交互规范归档。",
			ThinkingLevel:         "medium",
			MaxConcurrentTasks:    2,
			PermissionMode:        "public_to",
			ToolDetailsVisibility: "everyone",
			AcceptFriendRequests:  true,
			CardCode:              "ag-cn-qwen",
		},
	}
}
