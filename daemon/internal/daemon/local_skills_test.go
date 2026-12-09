package daemon

import (
	"os"
	"path/filepath"
	"testing"
)

func writeSkillFile(t *testing.T, dir, content string) {
	t.Helper()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", dir, err)
	}
	if err := os.WriteFile(filepath.Join(dir, "SKILL.md"), []byte(content), 0o644); err != nil {
		t.Fatalf("write SKILL.md: %v", err)
	}
}

func TestScanLocalSkillsThreeRootsAndPriority(t *testing.T) {
	home := t.TempDir()
	t.Setenv("CLAUDE_CONFIG_DIR", "")

	// 1. Provider root (~/.claude/skills)
	writeSkillFile(t, filepath.Join(home, ".claude", "skills", "shared-skill"), `---
name: provider-shared
description: "Provider version wins"
---
# Body
`)
	writeSkillFile(t, filepath.Join(home, ".claude", "skills", "nested", "deep"), `---
name: deep-skill
description: >
  Multiline description
  folded neatly
---
`)

	// 2. Universal root (~/.agents/skills)
	// Same key as provider root -> must be shadowed by provider root.
	writeSkillFile(t, filepath.Join(home, ".agents", "skills", "shared-skill"), `---
name: universal-shared
description: Should be shadowed
---
`)
	writeSkillFile(t, filepath.Join(home, ".agents", "skills", "universal-only"), `---
name: universal-only
description: Shared across tools
---
`)

	// 3. Plugin root (~/.claude/settings.json + installed_plugins.json)
	pluginInstall := filepath.Join(home, "plugin-cache", "pstack", "1.0.0")
	if err := os.MkdirAll(filepath.Join(pluginInstall, ".claude-plugin"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(pluginInstall, ".claude-plugin", "plugin.json"), []byte(`{"name":"pstack"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	writeSkillFile(t, filepath.Join(pluginInstall, "skills", "poteto-mode"), `---
name: poteto-mode
description: Engineering workflow
---
`)

	if err := os.MkdirAll(filepath.Join(home, ".claude", "plugins"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, ".claude", "settings.json"), []byte(`{
		"enabledPlugins": {
			"pstack@local": true,
			"disabled@local": false
		}
	}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, ".claude", "plugins", "installed_plugins.json"), []byte(`{
		"plugins": {
			"pstack@local": [{"scope": "user", "installPath": "`+filepath.ToSlash(pluginInstall)+`"}]
		}
	}`), 0o644); err != nil {
		t.Fatal(err)
	}

	skills, err := scanLocalSkillsWithHome("claude", home)
	if err != nil {
		t.Fatalf("scanLocalSkillsWithHome: %v", err)
	}

	byKey := make(map[string]struct {
		name, desc, root, plugin string
		enabled                  bool
	})
	for _, s := range skills {
		byKey[s.Key] = struct {
			name, desc, root, plugin string
			enabled                  bool
		}{s.Name, s.Description, s.Root, s.Plugin, s.Enabled}
	}

	if len(skills) != 4 {
		t.Fatalf("got %d skills (%+v), want 4", len(skills), skills)
	}

	shared := byKey["shared-skill"]
	if shared.root != "provider" || shared.name != "provider-shared" || shared.desc != "Provider version wins" {
		t.Fatalf("provider priority failed for shared-skill: %+v", shared)
	}

	deep := byKey["nested/deep"]
	if deep.root != "provider" || deep.desc != "Multiline description folded neatly" {
		t.Fatalf("nested/deep mismatch: %+v", deep)
	}

	univ := byKey["universal-only"]
	if univ.root != "universal" || !univ.enabled {
		t.Fatalf("universal-only mismatch: %+v", univ)
	}

	plug := byKey["pstack:poteto-mode"]
	if plug.root != "plugin" || plug.plugin != "pstack@local" || plug.name != "pstack:poteto-mode" {
		t.Fatalf("plugin skill mismatch: %+v", plug)
	}
}

func TestScanLocalSkillsAntigravityChecksBothGeminiRoots(t *testing.T) {
	home := t.TempDir()
	writeSkillFile(t, filepath.Join(home, ".gemini", "antigravity-cli", "skills", "agy-native"), `---
name: agy-native
description: Native agy skill
---
`)
	writeSkillFile(t, filepath.Join(home, ".gemini", "skills", "gemini-shared"), `---
name: gemini-shared
description: Gemini skill
---
`)

	skills, err := scanLocalSkillsWithHome("antigravity", home)
	if err != nil {
		t.Fatalf("scanLocalSkillsWithHome(antigravity): %v", err)
	}
	if len(skills) != 2 {
		t.Fatalf("expected 2 antigravity skills, got %+v", skills)
	}
}
