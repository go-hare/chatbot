package dto_test

import (
	"encoding/json"
	"strings"
	"testing"

	"chatbot/backend/gateway/dto"
	"chatbot/backend/kitex_gen/im"
)

func TestSubagentChildPartCodecRoundTrip(t *testing.T) {
	cases := []struct {
		name         string
		parentCallID string
		child        dto.ContentPart
	}{
		{
			name:         "reasoning",
			parentCallID: "tc-parent-1",
			child: dto.ContentPart{
				Type:         "reasoning",
				Text:         "child thinking step",
				ParentCallID: "ignored-during-encode",
			},
		},
		{
			name:         "text",
			parentCallID: "tc-parent-2",
			child: dto.ContentPart{
				Type: "text",
				Text: "child summary output",
			},
		},
		{
			name:         "tool-call success",
			parentCallID: "tc-parent-3",
			child: dto.ContentPart{
				Type:       "tool-call",
				ToolCallID: "tc-child-read",
				ToolName:   "Read",
				ArgsText:   `{"path":"README.md"}`,
				Result:     "# Chatbot",
				IsError:    false,
			},
		},
		{
			name:         "tool-call error",
			parentCallID: "tc-parent-4",
			child: dto.ContentPart{
				Type:       "tool-call",
				ToolCallID: "tc-child-bash",
				ToolName:   "Bash",
				ArgsText:   `{"cmd":"false"}`,
				Result:     "exit status 1",
				IsError:    true,
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			encoded := dto.EncodeSubagentChildPart(tc.parentCallID, tc.child)
			if encoded.Type != dto.SubagentChildPartType {
				t.Fatalf("encoded.Type = %q, want %q", encoded.Type, dto.SubagentChildPartType)
			}
			if encoded.ToolCallId != tc.parentCallID {
				t.Fatalf("encoded.ToolCallId = %q, want %q", encoded.ToolCallId, tc.parentCallID)
			}
			if strings.Contains(encoded.Text, "parentCallId") {
				t.Fatalf("encoded JSON should not duplicate parentCallId: %s", encoded.Text)
			}

			decoded, ok := dto.DecodeSubagentChildPart(encoded)
			if !ok {
				t.Fatalf("DecodeSubagentChildPart returned ok=false for %+v", encoded)
			}
			want := tc.child
			want.ParentCallID = tc.parentCallID
			if decoded != want {
				t.Fatalf("decoded = %+v, want %+v", decoded, want)
			}
		})
	}
}

func TestDecodeSubagentChildPartInvalidAndFallback(t *testing.T) {
	if _, ok := dto.DecodeSubagentChildPart(nil); ok {
		t.Fatal("expected ok=false for nil part")
	}
	if _, ok := dto.DecodeSubagentChildPart(&im.ContentPart{Type: "text", Text: "plain"}); ok {
		t.Fatal("expected ok=false for non-subagent part")
	}
	malformed := &im.ContentPart{
		Type:       dto.SubagentChildPartType,
		ToolCallId: "tc-parent-bad",
		Text:       "{not valid json",
	}
	if _, ok := dto.DecodeSubagentChildPart(malformed); ok {
		t.Fatal("expected ok=false for malformed JSON")
	}

	// FromMessage must decode valid child parts and fall back safely on malformed JSON without panicking.
	thriftParts := dto.ToThriftParts([]*dto.ContentPart{
		{Type: "tool-call", ToolCallID: "tc-parent-1", ToolName: "Task", ArgsText: `{"task":"audit"}`, Result: "ok"},
		{Type: "tool-call", ToolCallID: "tc-child-1", ToolName: "Read", ArgsText: `{"path":"a.go"}`, Result: "package a", ParentCallID: "tc-parent-1"},
		{Type: "text", Text: "top-level reply"},
	})
	thriftParts = append(thriftParts, malformed)

	msg := dto.FromMessage(&im.ChatMessage{
		Id:    "msg-1",
		Text:  "top-level reply",
		Parts: thriftParts,
	})
	if len(msg.Parts) != 4 {
		t.Fatalf("len(msg.Parts) = %d, want 4", len(msg.Parts))
	}
	if msg.Parts[0].ParentCallID != "" || msg.Parts[0].ToolCallID != "tc-parent-1" {
		t.Fatalf("unexpected top-level part[0]: %+v", msg.Parts[0])
	}
	if msg.Parts[1].ParentCallID != "tc-parent-1" || msg.Parts[1].ToolCallID != "tc-child-1" || msg.Parts[1].ToolName != "Read" || msg.Parts[1].Result != "package a" {
		t.Fatalf("unexpected decoded child part[1]: %+v", msg.Parts[1])
	}
	if msg.Parts[2].ParentCallID != "" || msg.Parts[2].Type != "text" || msg.Parts[2].Text != "top-level reply" {
		t.Fatalf("unexpected top-level part[2]: %+v", msg.Parts[2])
	}
	if msg.Parts[3].Type != dto.SubagentChildPartType || msg.Parts[3].Text != "{not valid json" {
		t.Fatalf("unexpected fallback part[3]: %+v", msg.Parts[3])
	}

	raw, err := json.Marshal(msg.Parts[1])
	if err != nil {
		t.Fatalf("marshal decoded child part failed: %v", err)
	}
	if !strings.Contains(string(raw), `"parentCallId":"tc-parent-1"`) {
		t.Fatalf("expected parentCallId in JSON output, got %s", raw)
	}
}

func TestContentPartMarshalJSONPreservesRequiredStringFields(t *testing.T) {
	msg := dto.FromMessage(&im.ChatMessage{
		Id:   "msg-orphan-result",
		Text: "done",
		Parts: []*im.ContentPart{
			{
				Type:       "tool-call",
				ToolCallId: "call_orphan_1",
				ToolName:   "",
				ArgsText:   "",
				Result_:    "ok",
			},
			{
				Type: "text",
				Text: "",
			},
			{
				Type: "reasoning",
				Text: "",
			},
		},
	})

	if msg.Parts[0].ArgsText != "{}" {
		t.Fatalf("orphan tool-call ArgsText = %q, want {}", msg.Parts[0].ArgsText)
	}
	if msg.Parts[0].ToolName != "Tool" {
		t.Fatalf("orphan tool-call ToolName = %q, want Tool", msg.Parts[0].ToolName)
	}

	raw, err := json.Marshal(msg.Parts)
	if err != nil {
		t.Fatalf("marshal parts failed: %v", err)
	}
	var decoded []map[string]any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatalf("unmarshal parts failed: %v", err)
	}
	if len(decoded) != 3 {
		t.Fatalf("len(decoded) = %d, want 3", len(decoded))
	}
	for _, field := range []string{"toolCallId", "toolName", "argsText"} {
		if _, ok := decoded[0][field].(string); !ok {
			t.Fatalf("tool-call missing string field %q in %s", field, raw)
		}
	}
	if _, ok := decoded[1]["text"].(string); !ok {
		t.Fatalf("empty text part missing string field text in %s", raw)
	}
	if _, ok := decoded[2]["text"].(string); !ok {
		t.Fatalf("empty reasoning part missing string field text in %s", raw)
	}
}
