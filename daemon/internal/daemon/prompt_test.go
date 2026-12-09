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
