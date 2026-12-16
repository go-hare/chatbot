package daemon

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"

	"chatbot/daemon/pkg/agent"
	"chatbot/daemon/pkg/protocol"
)

const (
	maxLocalSkillFileSize int64 = 1 << 20
	maxLocalSkillDirDepth       = 4

	localSkillRootProvider  = "provider"
	localSkillRootUniversal = "universal"
	localSkillRootPlugin    = "plugin"
)

type localSkillRoot struct {
	path      string
	kind      string
	keyPrefix string
	plugin    string
}

// ScanLocalSkills scans the 3 skill roots (provider, universal, plugin) for the
// given platform and returns deduplicated protocol.SkillEntry records sorted by Key.
func ScanLocalSkills(platform string) ([]protocol.SkillEntry, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, fmt.Errorf("resolve user home: %w", err)
	}
	return scanLocalSkillsWithHome(platform, home)
}

func scanLocalSkillsWithHome(platform, home string) ([]protocol.SkillEntry, error) {
	roots, supported := localSkillRootsForProvider(platform, home)
	if !supported {
		return nil, nil
	}

	skills := make([]protocol.SkillEntry, 0)
	seenKeys := make(map[string]bool)

	for _, root := range roots {
		if _, err := os.Stat(root.path); err != nil {
			if os.IsNotExist(err) {
				continue
			}
			continue
		}
		rootSkills := make([]protocol.SkillEntry, 0)
		visited := make(map[string]bool)
		enumerateLocalSkills(home, root, root.path, root.path, 0, visited, &rootSkills)
		for _, s := range rootSkills {
			if seenKeys[s.Key] {
				continue
			}
			seenKeys[s.Key] = true
			skills = append(skills, s)
		}
	}

	sort.Slice(skills, func(i, j int) bool {
		return skills[i].Key < skills[j].Key
	})
	return skills, nil
}

func localSkillRootsForProvider(provider, home string) ([]localSkillRoot, bool) {
	var providerRoot string
	var additionalProviderRoots []string
	var claudeConfigDir string

	if desc, ok := agent.BuiltinRuntimeByID(provider); ok {
		providerRoot = filepath.Join(home, filepath.FromSlash(desc.UserSkillsDir))
	} else {
		switch provider {
		case "claude":
			claudeConfigDir = filepath.Join(home, ".claude")
			if configured := os.Getenv("CLAUDE_CONFIG_DIR"); filepath.IsAbs(configured) {
				claudeConfigDir = configured
			}
			providerRoot = filepath.Join(claudeConfigDir, "skills")
		case "codex":
			codexHome := strings.TrimSpace(os.Getenv("CODEX_HOME"))
			if codexHome == "" {
				codexHome = filepath.Join(home, ".codex")
			}
			providerRoot = filepath.Join(codexHome, "skills")
		case "copilot":
			providerRoot = filepath.Join(home, ".copilot", "skills")
		case "opencode":
			providerRoot = filepath.Join(home, ".config", "opencode", "skills")
		case "pi":
			providerRoot = filepath.Join(home, ".pi", "agent", "skills")
		case "cursor":
			providerRoot = filepath.Join(home, ".cursor", "skills")
		case "kimi":
			providerRoot = filepath.Join(home, ".kimi", "skills")
		case "antigravity":
			providerRoot = filepath.Join(home, ".gemini", "antigravity-cli", "skills")
			additionalProviderRoots = []string{filepath.Join(home, ".gemini", "skills")}
		case "grok":
			grokHome := strings.TrimSpace(os.Getenv("GROK_HOME"))
			if grokHome == "" {
				grokHome = filepath.Join(home, ".grok")
			}
			providerRoot = filepath.Join(grokHome, "skills")
		case "qwen":
			qwenHome := strings.TrimSpace(os.Getenv("QWEN_HOME"))
			if qwenHome == "" {
				qwenHome = filepath.Join(home, ".qwen")
			}
			providerRoot = filepath.Join(qwenHome, "skills")
		default:
			return nil, false
		}
	}

	roots := make([]localSkillRoot, 0, 4)
	if providerRoot != "" {
		roots = append(roots, localSkillRoot{path: providerRoot, kind: localSkillRootProvider})
	}
	for _, p := range additionalProviderRoots {
		roots = append(roots, localSkillRoot{path: p, kind: localSkillRootProvider})
	}
	roots = append(roots, localSkillRoot{
		path: filepath.Join(home, ".agents", "skills"),
		kind: localSkillRootUniversal,
	})
	if provider == "claude" {
		for _, plugin := range listEnabledClaudePlugins(claudeConfigDir) {
			manifest, _ := readClaudePluginManifest(plugin.InstallPath)
			for _, p := range claudePluginComponentPaths(
				plugin.InstallPath,
				manifest.Skills,
				filepath.Join(plugin.InstallPath, "skills"),
			) {
				roots = append(roots, localSkillRoot{
					path:      p,
					kind:      localSkillRootPlugin,
					keyPrefix: plugin.Name + ":",
					plugin:    plugin.ID,
				})
			}
		}
	}
	return roots, true
}

func enumerateLocalSkills(
	home string,
	root localSkillRoot,
	walkRoot, currentDir string,
	depth int,
	visited map[string]bool,
	skills *[]protocol.SkillEntry,
) {
	if depth > maxLocalSkillDirDepth {
		return
	}
	resolved, err := filepath.EvalSymlinks(currentDir)
	if err != nil {
		return
	}
	if visited[resolved] {
		return
	}
	visited[resolved] = true

	entries, err := os.ReadDir(currentDir)
	if err != nil {
		return
	}

	for _, entry := range entries {
		name := entry.Name()
		if isIgnoredLocalSkillEntry(name) {
			continue
		}
		path := filepath.Join(currentDir, name)
		info, statErr := os.Stat(path)
		if statErr != nil || !info.IsDir() {
			continue
		}

		mainPath := filepath.Join(path, "SKILL.md")
		if _, err := os.Stat(mainPath); err == nil {
			rel, err := filepath.Rel(walkRoot, path)
			if err != nil {
				continue
			}
			key, err := normalizeLocalSkillKey(rel)
			if err != nil {
				continue
			}
			key = root.keyPrefix + key

			content, err := readLocalSkillMainFile(path)
			if err != nil {
				continue
			}
			skillName, description := parseSkillFrontmatter(content)
			if root.plugin != "" {
				skillName = key
			} else if skillName == "" {
				skillName = filepath.Base(path)
			}

			*skills = append(*skills, protocol.SkillEntry{
				Key:         key,
				Name:        skillName,
				Description: description,
				Root:        root.kind,
				Plugin:      root.plugin,
				SourcePath:  relativizeHomePath(path, home),
				Enabled:     true,
			})
			continue
		}

		enumerateLocalSkills(home, root, walkRoot, path, depth+1, visited, skills)
	}
}

func isIgnoredLocalSkillEntry(name string) bool {
	if name == "" || strings.HasPrefix(name, ".") {
		return true
	}
	switch strings.ToLower(name) {
	case "license", "license.md", "license.txt":
		return true
	default:
		return false
	}
}

func normalizeLocalSkillKey(key string) (string, error) {
	if strings.TrimSpace(key) == "" {
		return "", fmt.Errorf("skill key is required")
	}
	cleaned := filepath.Clean(filepath.FromSlash(strings.TrimSpace(key)))
	if cleaned == "." || filepath.IsAbs(cleaned) || strings.HasPrefix(cleaned, "..") {
		return "", fmt.Errorf("invalid skill key")
	}
	return filepath.ToSlash(cleaned), nil
}

func relativizeHomePath(path, home string) string {
	return relativizeHomePathForOS(path, home, runtime.GOOS)
}

func relativizeHomePathForOS(path, home, goos string) string {
	if home == "" {
		return filepath.ToSlash(path)
	}
	normPath := strings.ReplaceAll(path, `\`, "/")
	normHome := strings.TrimRight(strings.ReplaceAll(home, `\`, "/"), "/")
	if goos == "windows" {
		if strings.EqualFold(normPath, normHome) {
			return "~"
		}
		prefix := normHome + "/"
		if len(normPath) >= len(prefix) && strings.EqualFold(normPath[:len(prefix)], prefix) {
			return "~/" + normPath[len(prefix):]
		}
		return normPath
	}
	if normPath == normHome {
		return "~"
	}
	prefix := normHome + "/"
	if strings.HasPrefix(normPath, prefix) {
		return "~/" + strings.TrimPrefix(normPath, prefix)
	}
	return normPath
}

func readLocalSkillMainFile(skillDir string) (string, error) {
	mainPath := filepath.Join(skillDir, "SKILL.md")
	info, err := os.Stat(mainPath)
	if err != nil {
		return "", err
	}
	if info.Size() > maxLocalSkillFileSize {
		return "", fmt.Errorf("SKILL.md exceeds %d bytes", maxLocalSkillFileSize)
	}
	content, err := os.ReadFile(mainPath)
	if err != nil {
		return "", err
	}
	return string(content), nil
}

// parseSkillFrontmatter extracts name and description from YAML frontmatter
// without pulling a full YAML dependency into the daemon module.
func parseSkillFrontmatter(content string) (name, description string) {
	trimmed := strings.TrimPrefix(content, "\uFEFF")
	if !strings.HasPrefix(trimmed, "---\n") && !strings.HasPrefix(trimmed, "---\r\n") {
		return "", ""
	}
	lines := strings.Split(strings.ReplaceAll(trimmed, "\r\n", "\n"), "\n")
	endIdx := -1
	for i := 1; i < len(lines); i++ {
		if strings.TrimSpace(lines[i]) == "---" {
			endIdx = i
			break
		}
	}
	if endIdx < 0 {
		return "", ""
	}

	for i := 1; i < endIdx; i++ {
		line := lines[i]
		if len(line) == 0 || line[0] == ' ' || line[0] == '\t' || strings.HasPrefix(strings.TrimSpace(line), "#") {
			continue
		}
		k, rest, ok := strings.Cut(line, ":")
		if !ok {
			continue
		}
		key := strings.ToLower(strings.TrimSpace(k))
		if key != "name" && key != "description" {
			continue
		}
		val := strings.TrimSpace(rest)
		if val == "|" || val == "|-" || val == ">" || val == ">-" {
			fold := strings.HasPrefix(val, ">")
			var block []string
			for i+1 < endIdx {
				next := lines[i+1]
				if len(next) > 0 && (next[0] == ' ' || next[0] == '\t') {
					block = append(block, strings.TrimSpace(next))
					i++
					continue
				}
				if strings.TrimSpace(next) == "" {
					block = append(block, "")
					i++
					continue
				}
				break
			}
			if fold {
				val = strings.TrimSpace(strings.Join(block, " "))
			} else {
				val = strings.TrimSpace(strings.Join(block, "\n"))
			}
		} else {
			val = unquoteFrontmatterScalar(val)
		}
		switch key {
		case "name":
			name = val
		case "description":
			description = val
		}
	}
	return strings.TrimSpace(name), strings.TrimSpace(description)
}

func unquoteFrontmatterScalar(val string) string {
	val = strings.TrimSpace(val)
	if len(val) >= 2 {
		if (val[0] == '"' && val[len(val)-1] == '"') || (val[0] == '\'' && val[len(val)-1] == '\'') {
			return val[1 : len(val)-1]
		}
	}
	return val
}
