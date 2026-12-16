package agent

import (
	"strings"
	"testing"
)

func TestSanitizeAgentDiagnosticStripsANSISequences(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name string
		in   string
		want string
	}{
		{
			name: "dim red reset CSI",
			in:   "\x1b[2m2026-12-16\x1b[0m \x1b[31merror:\x1b[0m failed to connect",
			want: "2026-12-16 error: failed to connect",
		},
		{
			name: "OSC BEL and ST sequences stop at own terminator",
			in:   "\x1b]0;window title\x07prefix \x1b]8;;https://example.com\x1b\\link\x1b]8;;\x1b\\ suffix",
			want: "prefix link suffix",
		},
		{
			name: "stray control bytes dropped while newline and tab kept",
			in:   "\x1b[31mboom\x1b[0m\r\n\tline2\x00",
			want: "boom\n\tline2",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := sanitizeAgentDiagnostic(tc.in)
			if got != tc.want {
				t.Errorf("sanitizeAgentDiagnostic(%q) = %q, want %q", tc.in, got, tc.want)
			}
			for _, leftover := range []string{"[2m", "[31m", "[0m"} {
				if strings.Contains(got, leftover) {
					t.Errorf("ANSI fragment %q leaked into %q", leftover, got)
				}
			}
		})
	}
}
