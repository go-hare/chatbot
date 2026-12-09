package daemon

import (
	"strings"
	"unicode/utf8"

	"chatbot/daemon/pkg/redact"
)

// toolOutputPreviewBudget caps the byte size of tool_result previews sent over the wire.
const toolOutputPreviewBudget = 8192

// sanitizeText removes embedded NUL bytes and replaces invalid UTF-8 sequences
// so strings safely serialize through JSON and Postgres TEXT columns.
func sanitizeText(s string) string {
	if !strings.ContainsRune(s, 0) && utf8.ValidString(s) {
		return s
	}
	return strings.ReplaceAll(strings.ToValidUTF8(s, "\uFFFD"), "\x00", "")
}

// toolOutputPreview redacts secrets, sanitizes UTF-8/NULs, and returns the
// longest valid UTF-8 prefix within toolOutputPreviewBudget.
func toolOutputPreview(raw string) (preview string, truncated bool) {
	output := sanitizeText(redact.Text(raw))
	if len(output) <= toolOutputPreviewBudget {
		return output, false
	}
	end := toolOutputPreviewBudget
	for end > 0 && !utf8.RuneStart(output[end]) {
		end--
	}
	return output[:end], true
}
