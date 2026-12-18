package daemon

import (
	"strings"
	"testing"

	"chatbot/daemon/pkg/protocol"
)

func TestBuildChatPromptOwnerVsNonOwner(t *testing.T) {
	t.Parallel()

	base := protocol.DaemonTask{
		GroupName:  "Platform Engineering",
		GroupTopic: "Daemon Architecture",
		SenderName: "Alice",
		Prompt:     "Please check the build logs.",
		History: []protocol.HistoryMessage{
			{SenderName: "Bob", SenderKind: "human", Text: "Deploy started"},
			{SenderName: "Claude", SenderKind: "agent", Text: "Monitoring pipeline"},
		},
		AgentConfig: protocol.TaskAgentConfig{
			Instructions: "Always answer briefly.",
		},
	}

	ownerTask := base
	ownerTask.IsOwnerTurn = true
	ownerPrompt := BuildChatPrompt(ownerTask)

	for _, want := range []string{
		"Group: Platform Engineering",
		"Topic: Daemon Architecture",
		"Always answer briefly.",
		"[human] Bob: Deploy started",
		"[agent] Claude: Monitoring pipeline",
		"Current Message from Alice:\nPlease check the build logs.",
	} {
		if !strings.Contains(ownerPrompt, want) {
			t.Errorf("owner prompt missing %q:\n%s", want, ownerPrompt)
		}
	}
	if strings.Contains(ownerPrompt, "non-owner chat participant") {
		t.Errorf("owner prompt must not contain non-owner safety reminder:\n%s", ownerPrompt)
	}

	guestTask := base
	guestTask.IsOwnerTurn = false
	guestPrompt := BuildChatPrompt(guestTask)
	if !strings.Contains(guestPrompt, "non-owner chat participant") {
		t.Errorf("non-owner prompt must include safety reminder:\n%s", guestPrompt)
	}
}

func TestBuildChatPromptWithAttachments(t *testing.T) {
	t.Parallel()

	task := protocol.DaemonTask{
		GroupName:   "Design",
		SenderName:  "Alice",
		Prompt:      "Please summarize the attached files.",
		IsOwnerTurn: true,
	}

	plain := BuildChatPromptWithAttachments(task, nil)
	if strings.Contains(plain, "## 附件文件") {
		t.Fatalf("prompt without attachments must not include attachment section:\n%s", plain)
	}

	atts := []LocalAttachment{
		{
			Name:      "report.png",
			MimeType:  "image/png",
			Size:      12345,
			LocalPath: "/tmp/chatbot-task-attachments-123/01-report.png",
			Width:     800,
			Height:    600,
		},
		{
			Name:      "notes.txt",
			MimeType:  "text/plain",
			Size:      420,
			LocalPath: "/tmp/chatbot-task-attachments-123/02-notes.txt",
		},
	}

	got := BuildChatPromptWithAttachments(task, atts)

	wantSnippets := []string{
		"## 附件文件（已下载到本地，可直接读取分析）",
		"- `report.png` (image/png, 12345 bytes, 800x600): `/tmp/chatbot-task-attachments-123/01-report.png`",
		"- `notes.txt` (text/plain, 420 bytes): `/tmp/chatbot-task-attachments-123/02-notes.txt`",
		"请使用本地文件读取工具直接读取上述路径中的附件内容后再回答用户问题。",
		"Current Message from Alice:\nPlease summarize the attached files.",
	}
	for _, want := range wantSnippets {
		if !strings.Contains(got, want) {
			t.Errorf("prompt missing %q:\n%s", want, got)
		}
	}

	attIdx := strings.Index(got, "## 附件文件（已下载到本地，可直接读取分析）")
	msgIdx := strings.Index(got, "Current Message from Alice:")
	if attIdx < 0 || msgIdx < 0 || attIdx >= msgIdx {
		t.Errorf("expected attachment section before user message (attIdx=%d, msgIdx=%d):\n%s", attIdx, msgIdx, got)
	}
}

func TestBuildChatPromptWithSidebarBrowserOptions(t *testing.T) {
	t.Parallel()

	ownerTask := protocol.DaemonTask{
		GroupName:   "Research",
		SenderName:  "Alice",
		Prompt:      "打开百度",
		IsOwnerTurn: true,
	}

	withBrowser := BuildChatPromptWithOptions(ownerTask, BuildChatPromptOptions{
		SidebarBrowserEnabled: true,
	})
	for _, want := range []string{
		"chatbot_browser",
		"chatbot_browser_open_tab",
		"chatbot_browser_list_tabs",
		"chatbot_browser_action",
		"chatbot_browser_webmcp_list",
		"chatbot_browser_webmcp_call",
		"chatbot_browser_release",
		"TAB_LOCKED",
		"do NOT search local source code",
	} {
		if !strings.Contains(withBrowser, want) {
			t.Errorf("owner sidebar-enabled prompt missing %q:\n%s", want, withBrowser)
		}
	}

	withoutBrowser := BuildChatPromptWithOptions(ownerTask, BuildChatPromptOptions{
		SidebarBrowserEnabled: false,
	})
	if strings.Contains(withoutBrowser, "chatbot_browser_open_tab") {
		t.Errorf("prompt with SidebarBrowserEnabled=false must not mention sidebar tools:\n%s", withoutBrowser)
	}

	nonOwnerTask := ownerTask
	nonOwnerTask.IsOwnerTurn = false
	nonOwnerPrompt := BuildChatPromptWithOptions(nonOwnerTask, BuildChatPromptOptions{
		SidebarBrowserEnabled: true,
	})
	if strings.Contains(nonOwnerPrompt, "chatbot_browser_open_tab") {
		t.Errorf("non-owner prompt must never include sidebar browser tools even if option is true:\n%s", nonOwnerPrompt)
	}
	if !strings.Contains(nonOwnerPrompt, "non-owner chat participant") {
		t.Errorf("non-owner prompt must retain safety reminder:\n%s", nonOwnerPrompt)
	}
}

func TestBuildChatPromptWithAskOptions(t *testing.T) {
	t.Parallel()

	ownerTask := protocol.DaemonTask{
		GroupName:   "Product",
		SenderName:  "Alice",
		Prompt:      "Help me pick a database.",
		IsOwnerTurn: true,
	}

	withAsk := BuildChatPromptWithOptions(ownerTask, BuildChatPromptOptions{
		AskOptionsEnabled:     true,
		SidebarBrowserEnabled: false,
	})
	for _, want := range []string{
		"chatbot_ask_options",
		"interactive option card",
		"description",
		"recommended: true",
		"without repeating the options in plain text",
	} {
		if !strings.Contains(withAsk, want) {
			t.Errorf("owner ask-options prompt missing %q:\n%s", want, withAsk)
		}
	}
	if strings.Contains(withAsk, "chatbot_browser_open_tab") {
		t.Errorf("interaction-only prompt must not mention sidebar browser tools:\n%s", withAsk)
	}

	withoutAsk := BuildChatPromptWithOptions(ownerTask, BuildChatPromptOptions{
		AskOptionsEnabled: false,
	})
	if strings.Contains(withoutAsk, "chatbot_ask_options") {
		t.Errorf("prompt with AskOptionsEnabled=false must not mention chatbot_ask_options:\n%s", withoutAsk)
	}

	nonOwnerTask := ownerTask
	nonOwnerTask.IsOwnerTurn = false
	nonOwnerPrompt := BuildChatPromptWithOptions(nonOwnerTask, BuildChatPromptOptions{
		AskOptionsEnabled: true,
	})
	if strings.Contains(nonOwnerPrompt, "chatbot_ask_options") {
		t.Errorf("non-owner prompt must never include chatbot_ask_options even if option is true:\n%s", nonOwnerPrompt)
	}
	if !strings.Contains(nonOwnerPrompt, "non-owner chat participant") {
		t.Errorf("non-owner prompt must retain safety reminder:\n%s", nonOwnerPrompt)
	}
}

func TestBuildChatPromptWithScheduleTools(t *testing.T) {
	t.Parallel()

	ownerTask := protocol.DaemonTask{
		GroupID:     "grp-ops-1",
		GroupName:   "Ops",
		SenderName:  "Alice",
		Prompt:      "每天早上9点提醒我检查构建状态",
		IsOwnerTurn: true,
	}

	withSchedule := BuildChatPromptWithOptions(ownerTask, BuildChatPromptOptions{
		ScheduleToolsEnabled: true,
	})
	for _, want := range []string{
		"chatbot_schedule_create",
		"chatbot_schedule_list",
		"chatbot_schedule_update",
		"chatbot_schedule_delete",
		"crontab",
		"sleep",
		"next run time",
	} {
		if !strings.Contains(withSchedule, want) {
			t.Errorf("owner schedule-enabled prompt missing %q:\n%s", want, withSchedule)
		}
	}

	withoutSchedule := BuildChatPromptWithOptions(ownerTask, BuildChatPromptOptions{
		ScheduleToolsEnabled: false,
	})
	if strings.Contains(withoutSchedule, "chatbot_schedule_create") {
		t.Errorf("prompt with ScheduleToolsEnabled=false must not mention schedule tools:\n%s", withoutSchedule)
	}

	nonOwnerTask := ownerTask
	nonOwnerTask.IsOwnerTurn = false
	nonOwnerPrompt := BuildChatPromptWithOptions(nonOwnerTask, BuildChatPromptOptions{
		ScheduleToolsEnabled: true,
	})
	if strings.Contains(nonOwnerPrompt, "chatbot_schedule_create") {
		t.Errorf("non-owner prompt must never include schedule tools even if option is true:\n%s", nonOwnerPrompt)
	}
	if !strings.Contains(nonOwnerPrompt, "non-owner chat participant") {
		t.Errorf("non-owner prompt must retain safety reminder:\n%s", nonOwnerPrompt)
	}
}

func TestBuildChatPromptWithGroupRules(t *testing.T) {
	t.Parallel()

	ownerTask := protocol.DaemonTask{
		GroupName:   "Platform",
		SenderName:  "Alice",
		Prompt:      "Summarize the release checklist.",
		GroupRules:  "1. 统一使用中文回复。\n2. 引用文档需给出文件名。",
		IsOwnerTurn: true,
	}

	ownerPrompt := BuildChatPrompt(ownerTask)
	wantRules := "## 群聊规则\n1. 统一使用中文回复。\n2. 引用文档需给出文件名。"
	if !strings.Contains(ownerPrompt, wantRules) {
		t.Fatalf("owner prompt missing group rules section:\n%s", ownerPrompt)
	}

	// Non-owner turn must keep host safety disclaimer strictly ABOVE group rules.
	nonOwnerTask := ownerTask
	nonOwnerTask.IsOwnerTurn = false
	nonOwnerPrompt := BuildChatPrompt(nonOwnerTask)
	safetyIdx := strings.Index(nonOwnerPrompt, "Security Notice:")
	rulesIdx := strings.Index(nonOwnerPrompt, "## 群聊规则")
	if safetyIdx < 0 || rulesIdx < 0 {
		t.Fatalf("non-owner prompt must contain both Security Notice and ## 群聊规则:\n%s", nonOwnerPrompt)
	}
	if safetyIdx >= rulesIdx {
		t.Fatalf("Security Notice (idx=%d) must appear above ## 群聊规则 (idx=%d):\n%s", safetyIdx, rulesIdx, nonOwnerPrompt)
	}

	// Empty or whitespace-only rules must omit the section.
	emptyRulesTask := ownerTask
	emptyRulesTask.GroupRules = "   \n\t  "
	emptyPrompt := BuildChatPrompt(emptyRulesTask)
	if strings.Contains(emptyPrompt, "## 群聊规则") {
		t.Fatalf("prompt with empty GroupRules must omit ## 群聊规则:\n%s", emptyPrompt)
	}
}

func TestBuildChatPromptWithKnowledgeFiles(t *testing.T) {
	t.Parallel()

	baseTask := protocol.DaemonTask{
		GroupName:   "Knowledge",
		SenderName:  "Alice",
		Prompt:      "What is our deployment policy?",
		IsOwnerTurn: true,
	}

	// Empty knowledge files must omit section.
	emptyPrompt := BuildChatPromptWithOptions(baseTask, BuildChatPromptOptions{})
	if strings.Contains(emptyPrompt, "## 群知识库文件") {
		t.Fatalf("prompt without knowledge files must omit ## 群知识库文件:\n%s", emptyPrompt)
	}

	// Mix of locally staged and index-only knowledge files.
	got := BuildChatPromptWithOptions(baseTask, BuildChatPromptOptions{
		StagedKnowledgeFiles: []StagedKnowledgeFile{
			{
				Name:        "deploy-policy.md",
				MimeType:    "text/markdown",
				Size:        1536,
				AddedByName: "Alice",
				LocalPath:   "/tmp/kb-123/01-deploy-policy.md",
			},
			{
				Name:        "architecture-diagram.pdf",
				MimeType:    "application/pdf",
				Size:        3670016, // 3.5 MB
				AddedByName: "Bob",
				LocalPath:   "",
			},
			{
				Name: "tiny-note.txt",
				Size: 512,
			},
		},
	})

	for _, want := range []string{
		"## 群知识库文件",
		"- `deploy-policy.md` (1.5 KB, 添加人: Alice)，本地路径: /tmp/kb-123/01-deploy-policy.md",
		"- `architecture-diagram.pdf` (3.5 MB, 添加人: Bob)",
		"- `tiny-note.txt` (512 B)",
		knowledgeReadReminder,
	} {
		if !strings.Contains(got, want) {
			t.Errorf("prompt missing %q:\n%s", want, got)
		}
	}
	if strings.Contains(got, "architecture-diagram.pdf` (3.5 MB, 添加人: Bob)，本地路径:") {
		t.Errorf("index-only knowledge file must not include 本地路径:\n%s", got)
	}

	// Fallback to index-only rendering when task.KnowledgeFiles is populated without StagedKnowledgeFiles.
	indexOnlyTask := baseTask
	indexOnlyTask.KnowledgeFiles = []protocol.TaskKnowledgeFile{
		{
			ID:          "kb-1",
			Name:        "runbook.md",
			Size:        2048,
			AddedByName: "Carol",
		},
	}
	indexOnlyPrompt := BuildChatPrompt(indexOnlyTask)
	if !strings.Contains(indexOnlyPrompt, "## 群知识库文件\n- `runbook.md` (2 KB, 添加人: Carol)") {
		t.Fatalf("expected index-only knowledge section, got:\n%s", indexOnlyPrompt)
	}
	if strings.Contains(indexOnlyPrompt, "本地路径:") || strings.Contains(indexOnlyPrompt, knowledgeReadReminder) {
		t.Fatalf("index-only prompt must not mention local paths:\n%s", indexOnlyPrompt)
	}
}

func TestBuildChatPromptIncludesBackgroundTaskSafetyByPlatform(t *testing.T) {
	t.Parallel()

	claudePrompt := BuildChatPromptWithOptions(protocol.DaemonTask{
		Platform:    "claude",
		Prompt:      "实现功能",
		IsOwnerTurn: true,
	}, BuildChatPromptOptions{Platform: "claude"})
	if !strings.Contains(claudePrompt, "## Background Task Safety") ||
		!strings.Contains(claudePrompt, "There is no background-completion wakeup") {
		t.Fatalf("expected default Background Task Safety section for claude:\n%s", claudePrompt)
	}

	agyPrompt := BuildChatPromptWithOptions(protocol.DaemonTask{
		Platform:    "antigravity",
		Prompt:      "实现功能",
		IsOwnerTurn: true,
	}, BuildChatPromptOptions{Platform: "antigravity"})
	if !strings.Contains(agyPrompt, "## Background Task Safety") ||
		!strings.Contains(agyPrompt, "`agy -p`") {
		t.Fatalf("expected antigravity Background Task Safety section:\n%s", agyPrompt)
	}
}

func TestBuildChatPromptWithCuaDriverOptions(t *testing.T) {
	t.Parallel()

	ownerTask := protocol.DaemonTask{
		GroupName:   "Desktop",
		SenderName:  "Alice",
		Prompt:      "帮我打开系统设置",
		IsOwnerTurn: true,
	}

	withCua := BuildChatPromptWithOptions(ownerTask, BuildChatPromptOptions{
		CuaDriverEnabled: true,
	})
	for _, want := range []string{
		"MCP server: chatbot_desktop",
		"chatbot_desktop MCP tools",
		"list_apps",
		"check_permissions",
		"本地运行环境 -> 桌面操控",
	} {
		if !strings.Contains(withCua, want) {
			t.Errorf("owner desktop-control prompt missing %q:\n%s", want, withCua)
		}
	}
	if strings.Contains(strings.ToLower(withCua), "cua") {
		t.Errorf("owner desktop-control prompt must not expose cua wording:\n%s", withCua)
	}

	withoutCua := BuildChatPromptWithOptions(ownerTask, BuildChatPromptOptions{
		CuaDriverEnabled: false,
	})
	if strings.Contains(withoutCua, "MCP server: chatbot_desktop") || strings.Contains(withoutCua, "cua-driver") {
		t.Errorf("prompt with CuaDriverEnabled=false must not mention desktop control:\n%s", withoutCua)
	}

	withCuaCLI := BuildChatPromptWithOptions(ownerTask, BuildChatPromptOptions{
		CuaDriverMode: CuaDriverPromptModeCLI,
	})
	for _, want := range []string{
		"Native Desktop Control (CLI: cua-driver):",
		"cua-driver list-tools",
		"cua-driver describe <tool>",
		"cua-driver call <tool> '<json>'",
		"本地运行环境 -> 桌面操控",
	} {
		if !strings.Contains(withCuaCLI, want) {
			t.Errorf("owner CLI desktop-control prompt missing %q:\n%s", want, withCuaCLI)
		}
	}
	if strings.Contains(withCuaCLI, "chatbot_desktop") {
		t.Errorf("CLI desktop-control prompt must not advertise MCP server chatbot_desktop:\n%s", withCuaCLI)
	}

	nonOwnerTask := ownerTask
	nonOwnerTask.IsOwnerTurn = false
	nonOwnerPrompt := BuildChatPromptWithOptions(nonOwnerTask, BuildChatPromptOptions{
		CuaDriverEnabled: true,
		CuaDriverMode:    CuaDriverPromptModeMCP,
	})
	if strings.Contains(nonOwnerPrompt, "MCP server: chatbot_desktop") || strings.Contains(nonOwnerPrompt, "cua-driver") {
		t.Errorf("non-owner prompt must never include desktop control even if option is true:\n%s", nonOwnerPrompt)
	}
	nonOwnerCLIPrompt := BuildChatPromptWithOptions(nonOwnerTask, BuildChatPromptOptions{
		CuaDriverMode: CuaDriverPromptModeCLI,
	})
	if strings.Contains(nonOwnerCLIPrompt, "cua-driver") || strings.Contains(nonOwnerCLIPrompt, "Native Desktop Control") {
		t.Errorf("non-owner prompt must never include CLI desktop control even if CuaDriverMode=cli:\n%s", nonOwnerCLIPrompt)
	}
	if !strings.Contains(nonOwnerPrompt, "non-owner chat participant") {
		t.Errorf("non-owner prompt must retain safety reminder:\n%s", nonOwnerPrompt)
	}
}
