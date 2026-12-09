package logic

import (
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"unicode"

	"chatbot/backend/pkg/errno"
	"chatbot/backend/services/im/model"
)

var (
	validStatusCategories = map[string]bool{
		"unstarted": true,
		"started":   true,
		"done":      true,
		"closed":    true,
	}
	validStatusIcons = map[string]bool{
		"dotted":         true,
		"circle":         true,
		"half":           true,
		"three_quarters": true,
		"check":          true,
		"slash":          true,
		"cross":          true,
	}
	validPriorities = map[string]bool{
		"urgent": true,
		"high":   true,
		"medium": true,
		"low":    true,
	}
	hexColorRe = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)
	keySlugRe  = regexp.MustCompile(`^[a-z0-9][a-z0-9_]{0,47}$`)
)

// SlugifyASCII converts ASCII letters/digits to a snake_case key.
// Non-ASCII names (e.g., Chinese "待验收") yield an empty string.
func SlugifyASCII(input string) string {
	var b strings.Builder
	prevUnderscore := true
	for _, r := range strings.ToLower(strings.TrimSpace(input)) {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9':
			b.WriteRune(r)
			prevUnderscore = false
		case r == '_' || r == '-' || unicode.IsSpace(r):
			if !prevUnderscore {
				b.WriteByte('_')
				prevUnderscore = true
			}
		}
	}
	out := strings.Trim(b.String(), "_")
	if len(out) > 48 {
		out = strings.TrimRight(out[:48], "_")
	}
	return out
}

// DeriveStatusKey derives an immutable, workspace-unique status key.
// When explicitKey is empty:
//   - ASCII names produce a snake_case slug (with _2, _3 suffix on collision).
//   - Non-Latin names (e.g. "待验收" under category "started") fall back to "<category>_<N>"
//     starting at max(1, countInCategory) so e.g. 2 existing started statuses yield "started_2".
func DeriveStatusKey(explicitKey, name, category string, existing []model.IssueStatusEntry) (string, error) {
	used := make(map[string]bool, len(existing))
	inCategory := 0
	for _, st := range existing {
		used[st.Key] = true
		if st.Category == category {
			inCategory++
		}
	}

	rawKey := strings.TrimSpace(strings.ToLower(explicitKey))
	if rawKey != "" {
		if !keySlugRe.MatchString(rawKey) {
			return "", errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "状态 key 仅允许小写字母、数字与下划线")
		}
		if used[rawKey] {
			return "", errno.New(http.StatusConflict, "CONFLICT", "状态 key 已存在")
		}
		return rawKey, nil
	}

	if slug := SlugifyASCII(name); slug != "" {
		if !used[slug] {
			return slug, nil
		}
		for n := 2; ; n++ {
			candidate := fmt.Sprintf("%s_%d", slug, n)
			if !used[candidate] {
				return candidate, nil
			}
		}
	}

	start := inCategory
	if start < 1 {
		start = 1
	}
	for n := start; ; n++ {
		candidate := fmt.Sprintf("%s_%d", category, n)
		if !used[candidate] {
			return candidate, nil
		}
	}
}

func validateStatusCategory(category string) error {
	if !validStatusCategories[category] {
		return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "状态分类必须为 unstarted/started/done/closed")
	}
	return nil
}

func validateStatusColor(color string) (string, error) {
	color = strings.TrimSpace(color)
	if color == "" {
		return "#64748b", nil
	}
	if !hexColorRe.MatchString(color) {
		return "", errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "状态颜色必须为 #rrggbb 十六进制格式")
	}
	return strings.ToLower(color), nil
}

func validateStatusIcon(icon, category string) (string, error) {
	icon = strings.TrimSpace(icon)
	if icon == "" {
		switch category {
		case "unstarted":
			return "circle", nil
		case "started":
			return "half", nil
		case "done":
			return "check", nil
		case "closed":
			return "cross", nil
		default:
			return "dotted", nil
		}
	}
	if !validStatusIcons[icon] {
		return "", errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "状态图标无效")
	}
	return icon, nil
}
