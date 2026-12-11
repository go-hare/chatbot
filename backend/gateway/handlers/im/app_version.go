package im

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"

	"chatbot/backend/pkg/errno"
	applog "chatbot/backend/pkg/log"
	"chatbot/backend/pkg/response"
	"github.com/cloudwego/hertz/pkg/app"
)

const (
	releaseManifestEnvKey = "CHATBOT_RELEASE_MANIFEST_PATH"
	defaultAppVersion     = "0.0.1"
	defaultPublishedAt    = "2026-12-11T00:00:00Z"
	defaultReleaseNotes   = "ChatBot 桌面端当前版本。"
)

var defaultReleaseManifestPaths = []string{
	"gateway/resources/release.json",
	"resources/release.json",
}

type ReleaseAsset struct {
	DownloadURL string `json:"downloadUrl"`
	Sha256      string `json:"sha256,omitempty"`
	Size        int64  `json:"size,omitempty"`
}

type ReleaseManifest struct {
	Version             string                  `json:"version"`
	PublishedAt         string                  `json:"publishedAt"`
	Notes               string                  `json:"notes"`
	Mandatory           bool                    `json:"mandatory"`
	MinSupportedVersion string                  `json:"minSupportedVersion"`
	DownloadURL         string                  `json:"downloadUrl"`
	ReleasePageURL      string                  `json:"releasePageUrl"`
	Sha256              string                  `json:"sha256"`
	Size                int64                   `json:"size"`
	Assets              map[string]ReleaseAsset `json:"assets,omitempty"`
}

type AppVersionResponse struct {
	Version             string `json:"version"`
	PublishedAt         string `json:"publishedAt"`
	Notes               string `json:"notes"`
	Mandatory           bool   `json:"mandatory"`
	MinSupportedVersion string `json:"minSupportedVersion"`
	HasUpdate           bool   `json:"hasUpdate"`
	DownloadURL         string `json:"downloadUrl"`
	ReleasePageURL      string `json:"releasePageUrl"`
	Sha256              string `json:"sha256"`
	Size                int64  `json:"size"`
}

func defaultReleaseManifest() ReleaseManifest {
	return ReleaseManifest{
		Version:             defaultAppVersion,
		PublishedAt:         defaultPublishedAt,
		Notes:               defaultReleaseNotes,
		Mandatory:           false,
		MinSupportedVersion: defaultAppVersion,
		DownloadURL:         "",
		ReleasePageURL:      "",
		Sha256:              "",
		Size:                0,
	}
}

func (h *Handler) GetAppVersion(ctx context.Context, c *app.RequestContext) {
	manifest, err := loadReleaseManifest(ctx)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}

	platform := c.Query("platform")
	arch := c.Query("arch")
	currentVersion := strings.TrimSpace(c.Query("currentVersion"))

	c.Response.Header.Set("Cache-Control", "no-store")
	response.Success(c, resolveAppVersion(manifest, platform, arch, currentVersion))
}

func loadReleaseManifest(ctx context.Context) (ReleaseManifest, error) {
	if explicitPath := strings.TrimSpace(os.Getenv(releaseManifestEnvKey)); explicitPath != "" {
		return readManifestFile(ctx, explicitPath)
	}

	for _, candidate := range defaultReleaseManifestPaths {
		manifest, found, err := tryReadManifestFile(ctx, candidate)
		if err != nil {
			return ReleaseManifest{}, err
		}
		if found {
			return manifest, nil
		}
	}

	return defaultReleaseManifest(), nil
}

func readManifestFile(ctx context.Context, path string) (ReleaseManifest, error) {
	manifest, found, err := tryReadManifestFile(ctx, path)
	if err != nil {
		return ReleaseManifest{}, err
	}
	if !found {
		return defaultReleaseManifest(), nil
	}
	return manifest, nil
}

func tryReadManifestFile(ctx context.Context, path string) (ReleaseManifest, bool, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return ReleaseManifest{}, false, nil
		}
		applog.WarnContext(ctx, "failed to read release manifest", "path", path, "error", err)
		return ReleaseManifest{}, false, errno.New(http.StatusInternalServerError, "INTERNAL_SERVER_ERROR", "无法读取版本清单")
	}

	var manifest ReleaseManifest
	if err := json.Unmarshal(raw, &manifest); err != nil {
		applog.WarnContext(ctx, "invalid release manifest json", "path", path, "error", err)
		return ReleaseManifest{}, false, errno.New(http.StatusInternalServerError, "INTERNAL_SERVER_ERROR", "版本清单 JSON 格式无效")
	}

	if strings.TrimSpace(manifest.Version) == "" {
		manifest.Version = defaultAppVersion
	}
	return manifest, true, nil
}

func resolveAppVersion(manifest ReleaseManifest, platform, arch, currentVersion string) AppVersionResponse {
	version := strings.TrimSpace(manifest.Version)
	if version == "" {
		version = defaultAppVersion
	}
	minSupported := strings.TrimSpace(manifest.MinSupportedVersion)
	cur := strings.TrimSpace(currentVersion)

	hasUpdate := cur != "" && CompareSemver(version, cur) > 0
	mandatory := manifest.Mandatory || (cur != "" && minSupported != "" && CompareSemver(minSupported, cur) > 0)

	asset := selectReleaseAsset(manifest, normalizePlatform(platform), normalizeArch(arch))
	size := asset.Size
	if size < 0 {
		size = 0
	}

	return AppVersionResponse{
		Version:             version,
		PublishedAt:         strings.TrimSpace(manifest.PublishedAt),
		Notes:               manifest.Notes,
		Mandatory:           mandatory,
		MinSupportedVersion: minSupported,
		HasUpdate:           hasUpdate,
		DownloadURL:         sanitizeHTTPURL(asset.DownloadURL),
		ReleasePageURL:      sanitizeHTTPURL(manifest.ReleasePageURL),
		Sha256:              strings.TrimSpace(asset.Sha256),
		Size:                size,
	}
}

func normalizePlatform(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "electron-mac", "mac", "macos", "darwin":
		return "darwin"
	case "electron-win", "win", "windows", "win32":
		return "win32"
	case "electron-linux", "linux":
		return "linux"
	case "web":
		return "web"
	default:
		return strings.ToLower(strings.TrimSpace(raw))
	}
}

func normalizeArch(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "arm64", "aarch64":
		return "arm64"
	case "x64", "amd64", "x86_64":
		return "x64"
	default:
		return strings.ToLower(strings.TrimSpace(raw))
	}
}

func selectReleaseAsset(manifest ReleaseManifest, normPlatform, normArch string) ReleaseAsset {
	if normPlatform != "" && normArch != "" {
		if asset, ok := lookupAsset(manifest.Assets, normPlatform+"-"+normArch); ok && strings.TrimSpace(asset.DownloadURL) != "" {
			return asset
		}
	}
	if normPlatform != "" {
		if asset, ok := lookupAsset(manifest.Assets, normPlatform); ok && strings.TrimSpace(asset.DownloadURL) != "" {
			return asset
		}
	}
	return ReleaseAsset{
		DownloadURL: manifest.DownloadURL,
		Sha256:      manifest.Sha256,
		Size:        manifest.Size,
	}
}

func lookupAsset(assets map[string]ReleaseAsset, key string) (ReleaseAsset, bool) {
	if len(assets) == 0 {
		return ReleaseAsset{}, false
	}
	if asset, ok := assets[key]; ok {
		return asset, true
	}
	for k, v := range assets {
		if strings.EqualFold(strings.TrimSpace(k), key) {
			return v, true
		}
	}
	return ReleaseAsset{}, false
}

func sanitizeHTTPURL(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	for _, r := range trimmed {
		if r < 0x20 || r == 0x7f {
			return ""
		}
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return ""
	}
	scheme := strings.ToLower(parsed.Scheme)
	if (scheme != "http" && scheme != "https") || strings.TrimSpace(parsed.Host) == "" {
		return ""
	}
	return trimmed
}

type semver struct {
	major      int
	minor      int
	patch      int
	prerelease []string
}

// CompareSemver compares two SemVer strings, returning -1 if a < b, 0 if a == b
// (or if either cannot be parsed), and 1 if a > b.
func CompareSemver(a, b string) int {
	va, okA := parseSemver(a)
	vb, okB := parseSemver(b)
	if !okA || !okB {
		return 0
	}
	if va.major != vb.major {
		return compareInt(va.major, vb.major)
	}
	if va.minor != vb.minor {
		return compareInt(va.minor, vb.minor)
	}
	if va.patch != vb.patch {
		return compareInt(va.patch, vb.patch)
	}
	return comparePrerelease(va.prerelease, vb.prerelease)
}

func parseSemver(raw string) (semver, bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return semver{}, false
	}
	if s[0] == 'v' || s[0] == 'V' {
		s = s[1:]
	}
	if idx := strings.IndexByte(s, '+'); idx >= 0 {
		s = s[:idx]
	}
	var prerelease []string
	if idx := strings.IndexByte(s, '-'); idx >= 0 {
		pre := s[idx+1:]
		if pre == "" {
			return semver{}, false
		}
		prerelease = strings.Split(pre, ".")
		for _, id := range prerelease {
			if id == "" {
				return semver{}, false
			}
		}
		s = s[:idx]
	}

	parts := strings.Split(s, ".")
	if len(parts) < 1 || len(parts) > 3 {
		return semver{}, false
	}
	nums := [3]int{}
	for i, part := range parts {
		if !isASCIIUint(part) {
			return semver{}, false
		}
		n, err := strconv.Atoi(part)
		if err != nil || n < 0 {
			return semver{}, false
		}
		nums[i] = n
	}
	return semver{
		major:      nums[0],
		minor:      nums[1],
		patch:      nums[2],
		prerelease: prerelease,
	}, true
}

func comparePrerelease(a, b []string) int {
	switch {
	case len(a) == 0 && len(b) == 0:
		return 0
	case len(a) == 0:
		return 1
	case len(b) == 0:
		return -1
	}

	limit := len(a)
	if len(b) < limit {
		limit = len(b)
	}
	for i := 0; i < limit; i++ {
		if a[i] == b[i] {
			continue
		}
		aNum := isASCIIUint(a[i])
		bNum := isASCIIUint(b[i])
		switch {
		case aNum && bNum:
			ai, errA := strconv.Atoi(a[i])
			bi, errB := strconv.Atoi(b[i])
			if errA == nil && errB == nil {
				if cmp := compareInt(ai, bi); cmp != 0 {
					return cmp
				}
			}
		case aNum != bNum:
			if aNum {
				return -1
			}
			return 1
		default:
			if a[i] < b[i] {
				return -1
			}
			return 1
		}
	}
	return compareInt(len(a), len(b))
}

func isASCIIUint(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

func compareInt(a, b int) int {
	if a < b {
		return -1
	}
	if a > b {
		return 1
	}
	return 0
}
