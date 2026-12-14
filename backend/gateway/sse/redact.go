package sse

import "regexp"

const (
	redactedPlaceholder           = "[REDACTED]"
	redactedPrivateKeyPlaceholder = "[REDACTED:PRIVATE_KEY]"
)

type secretRule struct {
	re          *regexp.Regexp
	replacement string
}

var secretRedactionRules = []secretRule{
	{
		re:          regexp.MustCompile(`-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----`),
		replacement: redactedPrivateKeyPlaceholder,
	},
	{
		re:          regexp.MustCompile(`(?i)\b(postgres(?:ql)?|mysql|redis|https?)://([^:\s/@]+):([^@\s/]+)@`),
		replacement: "${1}://${2}:" + redactedPlaceholder + "@",
	},
	{
		re:          regexp.MustCompile(`(?i)(Authorization:\s*Bearer\s+)[A-Za-z0-9._~+/=-]{8,}`),
		replacement: "${1}" + redactedPlaceholder,
	},
	{
		re:          regexp.MustCompile(`(?i)\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}`),
		replacement: "${1}" + redactedPlaceholder,
	},
	{
		re:          regexp.MustCompile(`\bpat_[A-Za-z0-9_-]{8,}`),
		replacement: redactedPlaceholder,
	},
	{
		re:          regexp.MustCompile(`\bsk-(?:ant-)?[A-Za-z0-9_-]{12,}`),
		replacement: redactedPlaceholder,
	},
	{
		re:          regexp.MustCompile(`\bgh[pousr]_[A-Za-z0-9_]{12,}`),
		replacement: redactedPlaceholder,
	},
	{
		re:          regexp.MustCompile(`\bxox[baprs]-[A-Za-z0-9-]{10,}`),
		replacement: redactedPlaceholder,
	},
	{
		re:          regexp.MustCompile(`\bAKIA[0-9A-Z]{16}\b`),
		replacement: redactedPlaceholder,
	},
}

// RedactSecrets scrubs common credential tokens, private keys, bearer headers,
// and embedded URL passwords from daemon output before persistence or SSE broadcast.
func RedactSecrets(text string) string {
	if text == "" {
		return ""
	}
	out := text
	for _, rule := range secretRedactionRules {
		out = rule.re.ReplaceAllString(out, rule.replacement)
	}
	return out
}
