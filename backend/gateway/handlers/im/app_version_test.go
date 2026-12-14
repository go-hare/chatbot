package im_test

import (
	"encoding/json"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	imhandler "chatbot/backend/gateway/handlers/im"
	"chatbot/backend/gateway/router"
	"chatbot/backend/gateway/sse"
	"github.com/cloudwego/hertz/pkg/app/server"
	"github.com/cloudwego/hertz/pkg/common/ut"
)

type appVersionEnvelope struct {
	Code   int32                        `json:"code"`
	Msg    string                       `json:"msg"`
	Reason string                       `json:"reason"`
	Data   imhandler.AppVersionResponse `json:"data"`
}

func newTestAppVersionEngine(t *testing.T) *server.Hertz {
	t.Helper()
	h := server.New(server.WithHandleMethodNotAllowed(true))
	hub := sse.NewEventHub()
	t.Cleanup(hub.Close)
	handler := imhandler.New(nil, hub, sse.NewAgentResponder(nil, hub), []byte("app-version-test-secret"))
	router.Register(h, handler, []byte("app-version-test-secret"))
	return h
}

func TestCompareSemver(t *testing.T) {
	cases := []struct {
		name string
		a    string
		b    string
		want int
	}{
		{"equal", "1.2.3", "1.2.3", 0},
		{"leading v ignored", "v1.2.3", "1.2.3", 0},
		{"uppercase V ignored", "V2.0.0", "1.9.9", 1},
		{"patch greater", "0.0.2", "0.0.1", 1},
		{"minor lesser", "1.2.0", "1.10.0", -1},
		{"major greater", "2.0.0", "1.99.99", 1},
		{"short form equals zero patch", "1.2", "1.2.0", 0},
		{"stable greater than prerelease", "1.0.0", "1.0.0-beta.1", 1},
		{"prerelease lesser than stable", "1.0.0-rc.1", "1.0.0", -1},
		{"prerelease alpha vs beta", "1.0.0-alpha.1", "1.0.0-beta.1", -1},
		{"prerelease numeric identifier compare", "1.0.0-beta.2", "1.0.0-beta.10", -1},
		{"prerelease numeric lower than lexical", "1.0.0-1", "1.0.0-alpha", -1},
		{"prerelease longer set higher", "1.0.0-alpha", "1.0.0-alpha.1", -1},
		{"build metadata ignored", "1.0.0+build.1", "1.0.0+build.2", 0},
		{"invalid left returns 0", "not-a-semver", "1.0.0", 0},
		{"invalid right returns 0", "1.0.0", "1.x.0", 0},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := imhandler.CompareSemver(tc.a, tc.b); got != tc.want {
				t.Fatalf("CompareSemver(%q, %q) = %d, want %d", tc.a, tc.b, got, tc.want)
			}
		})
	}
}

func TestAppVersionPlatformAndArchResolution(t *testing.T) {
	manifestPath := filepath.Join(t.TempDir(), "release.json")
	manifestJSON := `{
  "version": "1.2.0",
  "publishedAt": "2026-12-11T08:00:00Z",
  "notes": "Release 1.2.0",
  "mandatory": false,
  "minSupportedVersion": "1.0.0",
  "downloadUrl": "https://releases.example.com/chatbot-1.2.0-universal.zip",
  "releasePageUrl": "https://releases.example.com/v1.2.0",
  "sha256": "top-level-sha",
  "size": 1000,
  "assets": {
    "darwin-arm64": {
      "downloadUrl": "https://releases.example.com/chatbot-1.2.0-arm64.dmg",
      "sha256": "darwin-arm64-sha",
      "size": 2048
    },
    "darwin-x64": {
      "downloadUrl": "https://releases.example.com/chatbot-1.2.0-x64.dmg",
      "sha256": "darwin-x64-sha",
      "size": 3072
    },
    "win32-x64": {
      "downloadUrl": "https://releases.example.com/chatbot-1.2.0-setup.exe",
      "sha256": "win32-x64-sha",
      "size": 4096
    },
    "linux": {
      "downloadUrl": "https://releases.example.com/chatbot-1.2.0.AppImage",
      "sha256": "linux-sha",
      "size": 5120
    },
    "linux-arm64": {
      "downloadUrl": "",
      "sha256": "",
      "size": 0
    }
  }
}`
	if err := os.WriteFile(manifestPath, []byte(manifestJSON), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CHATBOT_RELEASE_MANIFEST_PATH", manifestPath)

	h := newTestAppVersionEngine(t)

	cases := []struct {
		name        string
		query       string
		wantURL     string
		wantSha256  string
		wantSize    int64
		wantUpdate  bool
		wantRelease string
	}{
		{
			name:        "electron-mac aarch64 resolves darwin-arm64",
			query:       "?platform=electron-mac&arch=aarch64&currentVersion=1.1.0",
			wantURL:     "https://releases.example.com/chatbot-1.2.0-arm64.dmg",
			wantSha256:  "darwin-arm64-sha",
			wantSize:    2048,
			wantUpdate:  true,
			wantRelease: "https://releases.example.com/v1.2.0",
		},
		{
			name:        "macos x86_64 resolves darwin-x64",
			query:       "?platform=macos&arch=x86_64&currentVersion=1.2.0",
			wantURL:     "https://releases.example.com/chatbot-1.2.0-x64.dmg",
			wantSha256:  "darwin-x64-sha",
			wantSize:    3072,
			wantUpdate:  false,
			wantRelease: "https://releases.example.com/v1.2.0",
		},
		{
			name:        "electron-win amd64 resolves win32-x64",
			query:       "?platform=electron-win&arch=amd64&currentVersion=1.0.0",
			wantURL:     "https://releases.example.com/chatbot-1.2.0-setup.exe",
			wantSha256:  "win32-x64-sha",
			wantSize:    4096,
			wantUpdate:  true,
			wantRelease: "https://releases.example.com/v1.2.0",
		},
		{
			name:        "electron-linux arm64 falls back to linux platform asset",
			query:       "?platform=electron-linux&arch=arm64&currentVersion=1.0.0",
			wantURL:     "https://releases.example.com/chatbot-1.2.0.AppImage",
			wantSha256:  "linux-sha",
			wantSize:    5120,
			wantUpdate:  true,
			wantRelease: "https://releases.example.com/v1.2.0",
		},
		{
			name:        "web falls back to top-level downloadUrl",
			query:       "?platform=web&currentVersion=1.0.0",
			wantURL:     "https://releases.example.com/chatbot-1.2.0-universal.zip",
			wantSha256:  "top-level-sha",
			wantSize:    1000,
			wantUpdate:  true,
			wantRelease: "https://releases.example.com/v1.2.0",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			w := ut.PerformRequest(h.Engine, http.MethodGet, "/api/v1/app/version"+tc.query, nil)
			if w.Code != http.StatusOK {
				t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
			}
			var env appVersionEnvelope
			if err := json.Unmarshal(w.Body.Bytes(), &env); err != nil {
				t.Fatal(err)
			}
			if env.Code != http.StatusOK {
				t.Fatalf("envelope code = %d, want 200", env.Code)
			}
			got := env.Data
			if got.DownloadURL != tc.wantURL || got.Sha256 != tc.wantSha256 || got.Size != tc.wantSize || got.HasUpdate != tc.wantUpdate || got.ReleasePageURL != tc.wantRelease {
				t.Fatalf("got = %+v, want url=%q sha=%q size=%d hasUpdate=%v releasePage=%q", got, tc.wantURL, tc.wantSha256, tc.wantSize, tc.wantUpdate, tc.wantRelease)
			}
		})
	}
}

func TestAppVersionUnsafeURLFiltering(t *testing.T) {
	manifestPath := filepath.Join(t.TempDir(), "release.json")
	manifestJSON := `{
  "version": "1.0.1",
  "publishedAt": "2026-12-11T08:00:00Z",
  "notes": "Security check",
  "downloadUrl": "file:///etc/passwd",
  "releasePageUrl": "javascript:alert(1)",
  "assets": {
    "darwin-arm64": {
      "downloadUrl": "javascript:alert('xss')",
      "sha256": "abc",
      "size": 100
    },
    "win32-x64": {
      "downloadUrl": "http://downloads.internal.local/chatbot.exe",
      "sha256": "def",
      "size": 200
    }
  }
}`
	if err := os.WriteFile(manifestPath, []byte(manifestJSON), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CHATBOT_RELEASE_MANIFEST_PATH", manifestPath)

	h := newTestAppVersionEngine(t)

	w1 := ut.PerformRequest(h.Engine, http.MethodGet, "/api/v1/app/version?platform=darwin&arch=arm64", nil)
	if w1.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", w1.Code, w1.Body.String())
	}
	var env1 appVersionEnvelope
	if err := json.Unmarshal(w1.Body.Bytes(), &env1); err != nil {
		t.Fatal(err)
	}
	if env1.Data.DownloadURL != "" {
		t.Fatalf("expected javascript downloadUrl to be stripped, got %q", env1.Data.DownloadURL)
	}
	if env1.Data.ReleasePageURL != "" {
		t.Fatalf("expected javascript releasePageUrl to be stripped, got %q", env1.Data.ReleasePageURL)
	}

	w2 := ut.PerformRequest(h.Engine, http.MethodGet, "/api/v1/app/version?platform=web", nil)
	var env2 appVersionEnvelope
	if err := json.Unmarshal(w2.Body.Bytes(), &env2); err != nil {
		t.Fatal(err)
	}
	if env2.Data.DownloadURL != "" {
		t.Fatalf("expected file:// downloadUrl to be stripped, got %q", env2.Data.DownloadURL)
	}

	w3 := ut.PerformRequest(h.Engine, http.MethodGet, "/api/v1/app/version?platform=win32&arch=x64", nil)
	var env3 appVersionEnvelope
	if err := json.Unmarshal(w3.Body.Bytes(), &env3); err != nil {
		t.Fatal(err)
	}
	if env3.Data.DownloadURL != "http://downloads.internal.local/chatbot.exe" {
		t.Fatalf("expected valid http downloadUrl to be kept, got %q", env3.Data.DownloadURL)
	}
}

func TestAppVersionMandatoryMinSupportedEnforcement(t *testing.T) {
	manifestPath := filepath.Join(t.TempDir(), "release.json")
	manifestJSON := `{
  "version": "2.0.0",
  "publishedAt": "2026-12-11T08:00:00Z",
  "notes": "Breaking protocol upgrade",
  "mandatory": false,
  "minSupportedVersion": "1.5.0"
}`
	if err := os.WriteFile(manifestPath, []byte(manifestJSON), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CHATBOT_RELEASE_MANIFEST_PATH", manifestPath)

	h := newTestAppVersionEngine(t)

	cases := []struct {
		name          string
		currentVer    string
		wantHasUpdate bool
		wantMandatory bool
	}{
		{"below minSupported forces mandatory", "1.4.9", true, true},
		{"at minSupported stays optional update", "1.5.0", true, false},
		{"prerelease of latest has update", "2.0.0-beta.1", true, false},
		{"at latest no update", "2.0.0", false, false},
		{"no currentVersion no forced update", "", false, false},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			path := "/api/v1/app/version"
			if tc.currentVer != "" {
				path += "?currentVersion=" + tc.currentVer
			}
			w := ut.PerformRequest(h.Engine, http.MethodGet, path, nil)
			if w.Code != http.StatusOK {
				t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
			}
			var env appVersionEnvelope
			if err := json.Unmarshal(w.Body.Bytes(), &env); err != nil {
				t.Fatal(err)
			}
			if env.Data.HasUpdate != tc.wantHasUpdate || env.Data.Mandatory != tc.wantMandatory {
				t.Fatalf("current=%q -> hasUpdate=%v mandatory=%v, want hasUpdate=%v mandatory=%v",
					tc.currentVer, env.Data.HasUpdate, env.Data.Mandatory, tc.wantHasUpdate, tc.wantMandatory)
			}
		})
	}
}

func TestAppVersionHotReloadAndErrorHandling(t *testing.T) {
	tmpDir := t.TempDir()
	manifestPath := filepath.Join(tmpDir, "release.json")
	t.Setenv("CHATBOT_RELEASE_MANIFEST_PATH", manifestPath)

	h := newTestAppVersionEngine(t)

	// 1. Missing manifest file returns built-in 0.0.1 fallback (never 500)
	wMissing := ut.PerformRequest(h.Engine, http.MethodGet, "/api/v1/app/version?currentVersion=0.0.1", nil)
	if wMissing.Code != http.StatusOK {
		t.Fatalf("missing manifest status = %d, want 200; body=%s", wMissing.Code, wMissing.Body.String())
	}
	if cc := wMissing.Header().Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", cc)
	}
	var envMissing appVersionEnvelope
	if err := json.Unmarshal(wMissing.Body.Bytes(), &envMissing); err != nil {
		t.Fatal(err)
	}
	if envMissing.Data.Version != "0.0.1" || envMissing.Data.HasUpdate {
		t.Fatalf("fallback data = %+v, want version=0.0.1 hasUpdate=false", envMissing.Data)
	}

	// 2. Write v0.1.0 manifest -> immediately visible without restart
	v1 := `{"version":"0.1.0","publishedAt":"2026-12-11T09:00:00Z","notes":"First release","minSupportedVersion":"0.0.1"}`
	if err := os.WriteFile(manifestPath, []byte(v1), 0o600); err != nil {
		t.Fatal(err)
	}
	wV1 := ut.PerformRequest(h.Engine, http.MethodGet, "/api/v1/app/version?currentVersion=0.0.1", nil)
	if wV1.Code != http.StatusOK {
		t.Fatalf("v1 status = %d, body = %s", wV1.Code, wV1.Body.String())
	}
	var envV1 appVersionEnvelope
	if err := json.Unmarshal(wV1.Body.Bytes(), &envV1); err != nil {
		t.Fatal(err)
	}
	if envV1.Data.Version != "0.1.0" || !envV1.Data.HasUpdate || envV1.Data.Notes != "First release" {
		t.Fatalf("v1 data = %+v", envV1.Data)
	}

	// 3. Hot-reload v0.2.0 manifest -> immediately visible on next request
	v2 := `{"version":"0.2.0","publishedAt":"2026-12-11T10:00:00Z","notes":"Second release","mandatory":true,"minSupportedVersion":"0.1.0"}`
	if err := os.WriteFile(manifestPath, []byte(v2), 0o600); err != nil {
		t.Fatal(err)
	}
	wV2 := ut.PerformRequest(h.Engine, http.MethodGet, "/api/v1/app/version?currentVersion=0.1.0", nil)
	if wV2.Code != http.StatusOK {
		t.Fatalf("v2 status = %d, body = %s", wV2.Code, wV2.Body.String())
	}
	var envV2 appVersionEnvelope
	if err := json.Unmarshal(wV2.Body.Bytes(), &envV2); err != nil {
		t.Fatal(err)
	}
	if envV2.Data.Version != "0.2.0" || !envV2.Data.HasUpdate || !envV2.Data.Mandatory || envV2.Data.Notes != "Second release" {
		t.Fatalf("v2 data = %+v", envV2.Data)
	}

	// 4. Malformed JSON in explicit manifest returns 500
	if err := os.WriteFile(manifestPath, []byte(`{"version":`), 0o600); err != nil {
		t.Fatal(err)
	}
	wBad := ut.PerformRequest(h.Engine, http.MethodGet, "/api/v1/app/version", nil)
	if wBad.Code != http.StatusInternalServerError {
		t.Fatalf("malformed manifest status = %d, want 500; body=%s", wBad.Code, wBad.Body.String())
	}
}

func TestAppVersionDefaultResourceManifestContract(t *testing.T) {
	manifestPath := filepath.Join("..", "..", "resources", "release.json")
	if _, err := os.Stat(manifestPath); err != nil {
		t.Fatalf("expected gateway/resources/release.json to exist: %v", err)
	}
	t.Setenv("CHATBOT_RELEASE_MANIFEST_PATH", manifestPath)

	h := newTestAppVersionEngine(t)
	wBase := ut.PerformRequest(h.Engine, http.MethodGet, "/api/v1/app/version?platform=darwin&arch=arm64", nil)
	if wBase.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", wBase.Code, wBase.Body.String())
	}

	var raw struct {
		Code int32                  `json:"code"`
		Msg  string                 `json:"msg"`
		Data map[string]interface{} `json:"data"`
	}
	if err := json.Unmarshal(wBase.Body.Bytes(), &raw); err != nil {
		t.Fatal(err)
	}
	requiredKeys := []string{
		"version",
		"publishedAt",
		"notes",
		"mandatory",
		"minSupportedVersion",
		"hasUpdate",
		"downloadUrl",
		"releasePageUrl",
		"sha256",
		"size",
	}
	for _, k := range requiredKeys {
		if _, ok := raw.Data[k]; !ok {
			t.Fatalf("response data missing required contract field %q; body=%s", k, wBase.Body.String())
		}
	}

	manifestVersion, ok := raw.Data["version"].(string)
	if !ok || strings.TrimSpace(manifestVersion) == "" {
		t.Fatalf("expected non-empty string version, got %#v", raw.Data["version"])
	}
	if imhandler.CompareSemver(manifestVersion, "0.0.0") <= 0 {
		t.Fatalf("expected valid SemVer version > 0.0.0, got %q", manifestVersion)
	}

	wSame := ut.PerformRequest(
		h.Engine,
		http.MethodGet,
		"/api/v1/app/version?platform=darwin&arch=arm64&currentVersion="+url.QueryEscape(manifestVersion),
		nil,
	)
	if wSame.Code != http.StatusOK {
		t.Fatalf("same-version status = %d, body = %s", wSame.Code, wSame.Body.String())
	}
	var envSame appVersionEnvelope
	if err := json.Unmarshal(wSame.Body.Bytes(), &envSame); err != nil {
		t.Fatal(err)
	}
	if envSame.Data.Version != manifestVersion || envSame.Data.HasUpdate {
		t.Fatalf("querying with currentVersion=%q expected hasUpdate=false, got %+v", manifestVersion, envSame.Data)
	}

	wOlder := ut.PerformRequest(
		h.Engine,
		http.MethodGet,
		"/api/v1/app/version?platform=darwin&arch=arm64&currentVersion=0.0.0",
		nil,
	)
	if wOlder.Code != http.StatusOK {
		t.Fatalf("older-version status = %d, body = %s", wOlder.Code, wOlder.Body.String())
	}
	var envOlder appVersionEnvelope
	if err := json.Unmarshal(wOlder.Body.Bytes(), &envOlder); err != nil {
		t.Fatal(err)
	}
	if envOlder.Data.Version != manifestVersion || !envOlder.Data.HasUpdate {
		t.Fatalf("querying with currentVersion=0.0.0 expected hasUpdate=true, got %+v", envOlder.Data)
	}
}
