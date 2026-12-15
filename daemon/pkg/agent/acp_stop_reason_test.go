package agent

import (
	"errors"
	"strings"
	"testing"

	"chatbot/daemon/pkg/taskfailure"
)

func TestFailACPRunOnStopReason(t *testing.T) {
	for _, tc := range []struct {
		name       string
		status     string
		errText    string
		stopReason string
		wantStatus string
		wantSubstr string
	}{
		{name: "end_turn completes", status: "completed", stopReason: "end_turn", wantStatus: "completed"},
		{name: "empty stopReason completes", status: "completed", stopReason: "", wantStatus: "completed"},
		{name: "cancelled stays completed here", status: "completed", stopReason: "cancelled", wantStatus: "completed"},
		{name: "refusal fails", status: "completed", stopReason: "refusal", wantStatus: "failed", wantSubstr: "provider refused"},
		{name: "max_tokens fails without token+limit pair", status: "completed", stopReason: "max_tokens", wantStatus: "failed", wantSubstr: "output length limit"},
		{name: "max_turn_requests fails", status: "completed", stopReason: "max_turn_requests", wantStatus: "failed", wantSubstr: "maximum number of model requests"},
		{name: "unknown stopReason fails", status: "completed", stopReason: "guardrail_block", wantStatus: "failed", wantSubstr: "stopReason=guardrail_block"},
		{name: "existing failure preserved", status: "failed", errText: "specific stderr error", stopReason: "refusal", wantStatus: "failed", wantSubstr: "specific stderr error"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			gotStatus, gotErr := failACPRunOnStopReason("grok", tc.status, tc.errText, tc.stopReason)
			if gotStatus != tc.wantStatus {
				t.Fatalf("status = %q, want %q", gotStatus, tc.wantStatus)
			}
			if tc.wantSubstr != "" && !strings.Contains(gotErr, tc.wantSubstr) {
				t.Fatalf("err = %q, want substring %q", gotErr, tc.wantSubstr)
			}
			if tc.stopReason == "max_tokens" && taskfailure.Classify(gotErr) == taskfailure.ReasonAgentContextOverflow {
				t.Fatalf("max_tokens message %q must not classify as context_overflow", gotErr)
			}
		})
	}
}

func TestAntigravityConversationMissingAndTransientMidTurn(t *testing.T) {
	const sid = "b8b263a4-4b2f-4339-acc9-78b248e2b606"
	if !antigravityConversationMissing(`error: conversation "`+sid+`" not found`, sid) {
		t.Fatal("expected exact missing conversation ID to match")
	}
	if antigravityConversationMissing(`error: conversation "00000000-0000-0000-0000-000000000000" not found`, sid) {
		t.Fatal("different conversation ID must not match")
	}
	if !antigravityTransientMidTurnError(antigravityUpstreamNotFoundError, true) {
		t.Fatal("generic 404 after a completed tool should be transient")
	}
	if antigravityTransientMidTurnError(antigravityUpstreamNotFoundError, false) {
		t.Fatal("generic 404 before any tool finished must not be transient")
	}
	tagged := taskfailure.AntigravityTransientFailurePrefix + ": " + antigravityUpstreamNotFoundError
	if got := taskfailure.Classify(tagged); got != taskfailure.ReasonAgentProviderNetwork {
		t.Fatalf("Classify(%q) = %q, want %q", tagged, got, taskfailure.ReasonAgentProviderNetwork)
	}
}

func TestCheckThinkingLevelCodexOmittedModelReturnsUnverified(t *testing.T) {
	load := func() (Catalog, error) {
		return Catalog{
			Models: []Model{
				{
					ID: "gpt-5.4",
					Thinking: &ModelThinking{
						SupportedLevels: []ThinkingLevel{{Value: "high", Label: "High"}},
					},
				},
			},
		}, nil
	}
	_, err := CheckThinkingLevelWith(load, "codex", "custom-catalog-model", "high")
	if !errors.Is(err, errUnverifiedCatalog) {
		t.Fatalf("expected errUnverifiedCatalog for omitted codex model, got %v", err)
	}
	if got := codexEffortLabel["persistent"]; got != "Persistent" {
		t.Fatalf("codexEffortLabel[persistent] = %q, want Persistent", got)
	}
}
