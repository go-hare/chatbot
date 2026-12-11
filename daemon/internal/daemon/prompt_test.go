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
