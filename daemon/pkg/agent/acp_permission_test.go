package agent

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

func TestSelectACPPermissionOptionChoiceGuard(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name      string
		title     string
		options   string
		wantID    string
		wantGrant bool
		wantOK    bool
	}{
		{
			name:      "AskUserQuestion selects skip, never an answer",
			title:     "AskUserQuestion",
			options:   `[{"optionId":"q0_opt_0","name":"Delete the branch","kind":"allow_once"},{"optionId":"q0_opt_1","name":"Keep it","kind":"allow_once"},{"optionId":"q0_skip","name":"Skip","kind":"reject_once"}]`,
			wantID:    "q0_skip",
			wantGrant: false,
			wantOK:    true,
		},
		{
			name:      "AskUserQuestion case-insensitive with single allow_once still skips",
			title:     "  askuserquestion ",
			options:   `[{"optionId":"q0_opt_0","name":"Only answer","kind":"allow_once"},{"optionId":"q0_skip","name":"Skip","kind":"reject_once"}]`,
			wantID:    "q0_skip",
			wantGrant: false,
			wantOK:    true,
		},
		{
			name:      "several allow_once options are a choice, not a grant",
			title:     "Which branch?",
			options:   `[{"optionId":"q0_opt_0","name":"main","kind":"allow_once"},{"optionId":"q0_opt_1","name":"dev","kind":"allow_once"},{"optionId":"q0_skip","name":"Skip","kind":"reject_once"}]`,
			wantID:    "q0_skip",
			wantGrant: false,
			wantOK:    true,
		},
		{
			name:      "multi-option plan review selects revise instead of plan_opt_0",
			title:     "ExitPlanMode",
			options:   `[{"optionId":"plan_opt_0","name":"Option A","kind":"allow_once"},{"optionId":"plan_opt_1","name":"Option B","kind":"allow_once"},{"optionId":"plan_revise","name":"Revise","kind":"reject_once"},{"optionId":"plan_reject_and_exit","name":"Reject and Exit","kind":"reject_once"}]`,
			wantID:    "plan_revise",
			wantGrant: false,
			wantOK:    true,
		},
		{
			name:      "choice with session-scoped id still not granted",
			title:     "Pick option",
			options:   `[{"optionId":"a","kind":"allow_once"},{"optionId":"b","kind":"allow_once"},{"optionId":"approve_for_session","kind":"allow_always"},{"optionId":"reject","kind":"reject_once"}]`,
			wantID:    "reject",
			wantGrant: false,
			wantOK:    true,
		},
		{
			name:      "question without skip returns ok=false",
			title:     "AskUserQuestion",
			options:   `[{"optionId":"q0_opt_0","name":"A","kind":"allow_once"},{"optionId":"q0_opt_1","name":"B","kind":"allow_once"}]`,
			wantID:    "",
			wantGrant: false,
			wantOK:    false,
		},
		{
			name:      "ordinary single allow_once approval still granted",
			title:     "Write file",
			options:   `[{"optionId":"allow_once","name":"Allow edit","kind":"allow_once"},{"optionId":"deny","name":"Deny","kind":"reject_once"}]`,
			wantID:    "allow_once",
			wantGrant: true,
			wantOK:    true,
		},
		{
			name:      "ordinary command approval prefers session-scoped grant",
			title:     "Run shell command",
			options:   `[{"optionId":"allow_once","kind":"allow_once"},{"optionId":"allow_session","kind":"allow_always"},{"optionId":"allow_always","kind":"allow_always"},{"optionId":"deny","kind":"reject_once"}]`,
			wantID:    "allow_session",
			wantGrant: true,
			wantOK:    true,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			params := json.RawMessage(fmt.Sprintf(`{"toolCall":{"title":%q},"options":%s}`, tc.title, tc.options))
			gotID, gotGrant, gotOK := selectACPPermissionOption(params)
			if gotID != tc.wantID || gotGrant != tc.wantGrant || gotOK != tc.wantOK {
				t.Errorf("selectACPPermissionOption() = (%q, %v, %v), want (%q, %v, %v)",
					gotID, gotGrant, gotOK, tc.wantID, tc.wantGrant, tc.wantOK)
			}
		})
	}
}

func TestACPClientHandlesChoiceRequestWithNilLogger(t *testing.T) {
	t.Parallel()

	var buf strings.Builder
	c := &hermesClient{
		stdin: &buf,
	}
	c.handleLine(`{"jsonrpc":"2.0","id":42,"method":"session/request_permission","params":{"toolCall":{"title":"AskUserQuestion"},"options":[{"optionId":"q0_opt_0","kind":"allow_once"},{"optionId":"q0_opt_1","kind":"allow_once"},{"optionId":"q0_skip","kind":"reject_once"}]}}`)

	var resp struct {
		ID     int `json:"id"`
		Result struct {
			Outcome struct {
				Outcome  string `json:"outcome"`
				OptionID string `json:"optionId"`
			} `json:"outcome"`
		} `json:"result"`
		Error *struct {
			Code int `json:"code"`
		} `json:"error"`
	}
	if err := json.Unmarshal([]byte(strings.TrimSpace(buf.String())), &resp); err != nil {
		t.Fatalf("unmarshal response %q: %v", buf.String(), err)
	}
	if resp.Error != nil {
		t.Fatalf("unexpected error response: %+v", resp.Error)
	}
	if resp.ID != 42 || resp.Result.Outcome.Outcome != "selected" || resp.Result.Outcome.OptionID != "q0_skip" {
		t.Fatalf("unexpected response: %+v", resp)
	}
}
