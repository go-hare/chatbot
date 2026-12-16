package im

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"

	"chatbot/backend/pkg/errno"
	"chatbot/backend/pkg/response"
	"github.com/cloudwego/hertz/pkg/app"
	"github.com/google/uuid"
)

const (
	maxUploadBytes         = 20 << 20 // 20 MiB
	defaultUploadsDir      = ".data/uploads"
	uploadMetaFileName     = ".meta.json"
	uploadBlobMetaFileName = "_meta.json"
	maxUploadFilenameRunes = 120
)

var (
	uploadIDPattern = regexp.MustCompile(`^upl-[a-zA-Z0-9_-]+$`)

	inlineSafeImageMIMEs = map[string]struct{}{
		"image/png":  {},
		"image/jpeg": {},
		"image/webp": {},
		"image/gif":  {},
		"image/avif": {},
	}

	inlineSafeAudioVideoMIMEs = map[string]struct{}{
		"audio/mpeg": {},
		"audio/wav":  {},
		"audio/ogg":  {},
		"audio/mp4":  {},
		"audio/webm": {},
		"audio/aac":  {},
		"audio/flac": {},
		"video/mp4":  {},
		"video/webm": {},
		"video/ogg":  {},
	}

	uploadExtMIMETypes = map[string]string{
		".svg":      "image/svg+xml",
		".md":       "text/markdown; charset=utf-8",
		".markdown": "text/markdown; charset=utf-8",
		".txt":      "text/plain; charset=utf-8",
		".log":      "text/plain; charset=utf-8",
		".json":     "application/json",
		".csv":      "text/csv; charset=utf-8",
		".yaml":     "application/yaml",
		".yml":      "application/yaml",
		".pdf":      "application/pdf",
		".zip":      "application/zip",
		".gz":       "application/gzip",
		".tar":      "application/x-tar",
		".html":     "text/html; charset=utf-8",
		".htm":      "text/html; charset=utf-8",
		".js":       "application/javascript",
		".mjs":      "application/javascript",
		".css":      "text/css; charset=utf-8",
		".xml":      "application/xml",
		".mp3":      "audio/mpeg",
		".wav":      "audio/wav",
		".mp4":      "video/mp4",
		".webm":     "video/webm",
	}
)

type uploadMeta struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	SafeName    string `json:"safeName"`
	MimeType    string `json:"mimeType"`
	Size        int64  `json:"size"`
	UploaderID  string `json:"uploaderId"`
	WorkspaceID string `json:"workspaceId,omitempty"`
}

type uploadResponse struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	MimeType string `json:"mimeType"`
	Size     int64  `json:"size"`
	URL      string `json:"url"`
}

func (h *Handler) resolveUploadsDir() string {
	if h != nil && strings.TrimSpace(h.uploadsDir) != "" {
		return strings.TrimSpace(h.uploadsDir)
	}
	if dir := strings.TrimSpace(os.Getenv("UPLOADS_DIR")); dir != "" {
		return dir
	}
	return defaultUploadsDir
}

func (h *Handler) isCallerInWorkspace(ctx context.Context, wsID string) (bool, error) {
	if h == nil || h.client == nil || strings.TrimSpace(wsID) == "" {
		return false, nil
	}
	wsResp, err := h.client.ListWorkspaces(ctx)
	if err != nil {
		return false, err
	}
	for _, w := range wsResp.GetWorkspaces() {
		if w != nil && w.Id == wsID {
			return true, nil
		}
	}
	return false, nil
}

// UploadFile handles POST /api/v1/uploads (multipart/form-data with field "file").
func (h *Handler) UploadFile(ctx context.Context, c *app.RequestContext) {
	fh, err := c.FormFile("file")
	if err != nil || fh == nil {
		response.Reply(c, nil, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "缺少上传文件字段 file"))
		return
	}
	if fh.Size > maxUploadBytes {
		response.Reply(c, nil, errno.New(http.StatusRequestEntityTooLarge, "PAYLOAD_TOO_LARGE", "上传文件大小不能超过 20MB"))
		return
	}

	uploadWS := strings.TrimSpace(string(c.GetHeader("X-Workspace-ID")))
	if uploadWS == "" {
		uploadWS = strings.TrimSpace(c.Query("workspaceId"))
	}
	if isGlobalScopeParam(uploadWS) {
		uploadWS = ""
	}
	if uploadWS != "" && h.client != nil {
		allowed, wsErr := h.isCallerInWorkspace(ctx, uploadWS)
		if wsErr != nil {
			response.Reply(c, nil, wsErr)
			return
		}
		if !allowed {
			response.Reply(c, nil, errno.New(http.StatusForbidden, "FORBIDDEN", "您不是该工作空间成员"))
			return
		}
	}

	src, err := fh.Open()
	if err != nil {
		response.Reply(c, nil, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "无法读取上传文件"))
		return
	}
	defer src.Close()

	// Read up to 512 bytes first for MIME sniffing and emptiness check.
	head := make([]byte, 512)
	headN, readErr := io.ReadFull(src, head)
	if readErr != nil && !errors.Is(readErr, io.EOF) && !errors.Is(readErr, io.ErrUnexpectedEOF) {
		response.Reply(c, nil, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "读取上传文件失败"))
		return
	}
	head = head[:headN]
	if headN == 0 {
		response.Reply(c, nil, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "上传文件不能为空"))
		return
	}

	safeName := sanitizeUploadFilename(fh.Filename)
	displayName := sanitizeDisplayFilename(fh.Filename)
	if displayName == "" {
		displayName = safeName
	}
	mimeType := detectUploadMIME(head, safeName)

	id := "upl-" + strings.ReplaceAll(uuid.NewString(), "-", "")[:12]

	if h.uploadBlobStore != nil {
		var buf bytes.Buffer
		buf.Write(head)
		remainingLimit := int64(maxUploadBytes) - int64(len(head)) + 1
		if _, copyErr := io.Copy(&buf, io.LimitReader(src, remainingLimit)); copyErr != nil {
			response.Reply(c, nil, errno.New(http.StatusInternalServerError, "INTERNAL_SERVER_ERROR", "读取上传文件失败"))
			return
		}
		data := buf.Bytes()
		totalSize := int64(len(data))
		if totalSize > maxUploadBytes {
			response.Reply(c, nil, errno.New(http.StatusRequestEntityTooLarge, "PAYLOAD_TOO_LARGE", "上传文件大小不能超过 20MB"))
			return
		}
		meta := uploadMeta{
			ID:          id,
			Name:        displayName,
			SafeName:    safeName,
			MimeType:    mimeType,
			Size:        totalSize,
			UploaderID:  actorID(c),
			WorkspaceID: uploadWS,
		}
		metaBytes, err := json.Marshal(meta)
		if err != nil {
			response.Reply(c, nil, errno.New(http.StatusInternalServerError, "INTERNAL_SERVER_ERROR", "序列化上传元数据失败"))
			return
		}
		blobKey := id + "/" + safeName
		metaKey := id + "/" + uploadBlobMetaFileName
		if err := h.uploadBlobStore.Put(ctx, blobKey, mimeType, data); err != nil {
			response.Reply(c, nil, errno.New(http.StatusInternalServerError, "INTERNAL_SERVER_ERROR", "保存上传文件到对象存储失败"))
			return
		}
		if err := h.uploadBlobStore.Put(ctx, metaKey, "application/json", metaBytes); err != nil {
			_ = h.uploadBlobStore.Delete(ctx, blobKey)
			response.Reply(c, nil, errno.New(http.StatusInternalServerError, "INTERNAL_SERVER_ERROR", "写入上传元数据到对象存储失败"))
			return
		}
		response.Success(c, uploadResponse{
			ID:       id,
			Name:     displayName,
			MimeType: mimeType,
			Size:     totalSize,
			URL:      fmt.Sprintf("/api/v1/uploads/%s/%s", id, url.PathEscape(safeName)),
		})
		return
	}

	uploadsRoot := h.resolveUploadsDir()
	itemDir := filepath.Join(uploadsRoot, id)
	if err := os.MkdirAll(itemDir, 0o755); err != nil {
		response.Reply(c, nil, errno.New(http.StatusInternalServerError, "INTERNAL_SERVER_ERROR", "创建上传目录失败"))
		return
	}

	cleanupDir := true
	defer func() {
		if cleanupDir {
			_ = os.RemoveAll(itemDir)
		}
	}()

	destPath := filepath.Join(itemDir, safeName)
	dst, err := os.OpenFile(destPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		response.Reply(c, nil, errno.New(http.StatusInternalServerError, "INTERNAL_SERVER_ERROR", "保存上传文件失败"))
		return
	}

	writtenHead, writeErr := dst.Write(head)
	if writeErr != nil {
		_ = dst.Close()
		response.Reply(c, nil, errno.New(http.StatusInternalServerError, "INTERNAL_SERVER_ERROR", "写入上传文件失败"))
		return
	}

	remainingLimit := int64(maxUploadBytes) - int64(writtenHead) + 1
	copiedRest, copyErr := io.Copy(dst, io.LimitReader(src, remainingLimit))
	closeErr := dst.Close()
	if copyErr != nil || closeErr != nil {
		response.Reply(c, nil, errno.New(http.StatusInternalServerError, "INTERNAL_SERVER_ERROR", "写入上传文件失败"))
		return
	}

	totalSize := int64(writtenHead) + copiedRest
	if totalSize > maxUploadBytes {
		response.Reply(c, nil, errno.New(http.StatusRequestEntityTooLarge, "PAYLOAD_TOO_LARGE", "上传文件大小不能超过 20MB"))
		return
	}

	meta := uploadMeta{
		ID:          id,
		Name:        displayName,
		SafeName:    safeName,
		MimeType:    mimeType,
		Size:        totalSize,
		UploaderID:  actorID(c),
		WorkspaceID: uploadWS,
	}
	metaBytes, err := json.Marshal(meta)
	if err != nil {
		response.Reply(c, nil, errno.New(http.StatusInternalServerError, "INTERNAL_SERVER_ERROR", "序列化上传元数据失败"))
		return
	}
	if err := os.WriteFile(filepath.Join(itemDir, uploadMetaFileName), metaBytes, 0o644); err != nil {
		response.Reply(c, nil, errno.New(http.StatusInternalServerError, "INTERNAL_SERVER_ERROR", "写入上传元数据失败"))
		return
	}

	cleanupDir = false
	response.Success(c, uploadResponse{
		ID:       id,
		Name:     displayName,
		MimeType: mimeType,
		Size:     totalSize,
		URL:      fmt.Sprintf("/api/v1/uploads/%s/%s", id, url.PathEscape(safeName)),
	})
}

// GetUpload handles GET /api/v1/uploads/:id/:filename with strict path-traversal and XSS guards.
func (h *Handler) GetUpload(ctx context.Context, c *app.RequestContext) {
	id := strings.TrimSpace(c.Param("id"))
	filename := c.Param("filename")

	if !isValidUploadID(id) || !isValidUploadFilename(filename) {
		response.Reply(c, nil, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "非法的文件标识或文件名"))
		return
	}

	if h.uploadBlobStore != nil {
		mimeType := ""
		displayName := filename
		var meta uploadMeta
		rawMeta, foundMeta, metaErr := h.uploadBlobStore.Get(ctx, id+"/"+uploadBlobMetaFileName)
		if metaErr != nil {
			response.Reply(c, nil, errno.New(http.StatusInternalServerError, "INTERNAL_SERVER_ERROR", "从对象存储读取元数据失败"))
			return
		}
		if !foundMeta {
			response.Reply(c, nil, errno.New(http.StatusNotFound, "NOT_FOUND", "文件不存在"))
			return
		}
		if err := json.Unmarshal(rawMeta, &meta); err != nil {
			response.Reply(c, nil, errno.New(http.StatusInternalServerError, "INTERNAL_SERVER_ERROR", "解析对象存储元数据失败"))
			return
		}
		if strings.TrimSpace(meta.MimeType) != "" {
			mimeType = strings.TrimSpace(meta.MimeType)
		}
		if strings.TrimSpace(meta.Name) != "" {
			displayName = strings.TrimSpace(meta.Name)
		}
		if err := h.authorizeUploadRead(ctx, c, meta); err != nil {
			response.Reply(c, nil, err)
			return
		}
		data, found, getErr := h.uploadBlobStore.Get(ctx, id+"/"+filename)
		if getErr != nil {
			response.Reply(c, nil, errno.New(http.StatusInternalServerError, "INTERNAL_SERVER_ERROR", "从对象存储读取文件失败"))
			return
		}
		if !found {
			response.Reply(c, nil, errno.New(http.StatusNotFound, "NOT_FOUND", "文件不存在"))
			return
		}
		h.writeUploadResponse(c, filename, displayName, mimeType, data)
		return
	}

	uploadsRoot, err := filepath.Abs(h.resolveUploadsDir())
	if err != nil {
		response.Reply(c, nil, errno.New(http.StatusInternalServerError, "INTERNAL_SERVER_ERROR", "解析上传目录失败"))
		return
	}
	itemDir := filepath.Join(uploadsRoot, id)
	targetPath := filepath.Join(itemDir, filename)
	if filepath.Dir(targetPath) != itemDir || !strings.HasPrefix(targetPath, itemDir+string(os.PathSeparator)) {
		response.Reply(c, nil, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "非法的文件路径"))
		return
	}

	info, err := os.Lstat(targetPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			response.Reply(c, nil, errno.New(http.StatusNotFound, "NOT_FOUND", "文件不存在"))
			return
		}
		response.Reply(c, nil, errno.New(http.StatusInternalServerError, "INTERNAL_SERVER_ERROR", "读取文件信息失败"))
		return
	}
	if !info.Mode().IsRegular() {
		response.Reply(c, nil, errno.New(http.StatusNotFound, "NOT_FOUND", "文件不存在"))
		return
	}

	mimeType := ""
	displayName := filename
	var meta uploadMeta
	rawMeta, metaErr := os.ReadFile(filepath.Join(itemDir, uploadMetaFileName))
	if metaErr != nil {
		if errors.Is(metaErr, os.ErrNotExist) {
			response.Reply(c, nil, errno.New(http.StatusNotFound, "NOT_FOUND", "文件不存在"))
			return
		}
		response.Reply(c, nil, errno.New(http.StatusInternalServerError, "INTERNAL_SERVER_ERROR", "读取上传元数据失败"))
		return
	}
	if err := json.Unmarshal(rawMeta, &meta); err != nil {
		response.Reply(c, nil, errno.New(http.StatusInternalServerError, "INTERNAL_SERVER_ERROR", "解析上传元数据失败"))
		return
	}
	if strings.TrimSpace(meta.MimeType) != "" {
		mimeType = strings.TrimSpace(meta.MimeType)
	}
	if strings.TrimSpace(meta.Name) != "" {
		displayName = strings.TrimSpace(meta.Name)
	}

	if err := h.authorizeUploadRead(ctx, c, meta); err != nil {
		response.Reply(c, nil, err)
		return
	}

	data, err := os.ReadFile(targetPath)
	if err != nil {
		response.Reply(c, nil, errno.New(http.StatusInternalServerError, "INTERNAL_SERVER_ERROR", "读取文件内容失败"))
		return
	}
	h.writeUploadResponse(c, filename, displayName, mimeType, data)
}

func (h *Handler) authorizeUploadRead(ctx context.Context, c *app.RequestContext, meta uploadMeta) error {
	uid := actorID(c)
	if requestAuthKind(c) == AuthKindTask {
		return errno.New(http.StatusForbidden, "FORBIDDEN", "Task Token 无权访问上传文件")
	}
	if requestAuthKind(c) == AuthKindDaemon {
		if boundWS := requestDaemonTokenWorkspaceID(c); boundWS != "" {
			if strings.TrimSpace(meta.WorkspaceID) != boundWS {
				return errno.New(http.StatusForbidden, "FORBIDDEN", "Daemon Token 仅限访问所属工作空间的上传文件")
			}
		}
	}
	uploaderID := strings.TrimSpace(meta.UploaderID)
	if uploaderID != "" && uid != "" && uid != uploaderID {
		allowed := false
		if wsID := strings.TrimSpace(meta.WorkspaceID); wsID != "" && h.client != nil {
			ok, wsErr := h.isCallerInWorkspace(ctx, wsID)
			if wsErr != nil {
				return wsErr
			}
			allowed = ok
		}
		if !allowed {
			return errno.New(http.StatusForbidden, "FORBIDDEN", "无权访问该上传文件")
		}
	}
	return nil
}

func (h *Handler) writeUploadResponse(c *app.RequestContext, filename, displayName, mimeType string, data []byte) {
	if mimeType == "" {
		head := data
		if len(head) > 512 {
			head = head[:512]
		}
		mimeType = detectUploadMIME(head, filename)
	}

	forceDownload := strings.EqualFold(strings.TrimSpace(string(c.QueryArgs().Peek("download"))), "1") ||
		strings.EqualFold(strings.TrimSpace(string(c.QueryArgs().Peek("download"))), "true")
	dispositionType := "attachment"
	if !forceDownload && isSafeInlineMediaMIME(mimeType, data) {
		dispositionType = "inline"
	}

	c.Response.Header.Set("X-Content-Type-Options", "nosniff")
	c.Response.Header.Set("Cache-Control", "private, max-age=31536000")
	c.Response.Header.Set("Content-Disposition", formatContentDisposition(dispositionType, displayName))
	c.Data(http.StatusOK, mimeType, data)
}

func isValidUploadID(id string) bool {
	if !uploadIDPattern.MatchString(id) {
		return false
	}
	if strings.Contains(id, "..") || strings.ContainsAny(id, "/\\\x00") {
		return false
	}
	return true
}

func isValidUploadFilename(name string) bool {
	if !checkSingleFilenameSegment(name) {
		return false
	}
	if unescaped, err := url.PathUnescape(name); err != nil {
		return false
	} else if unescaped != name && !checkSingleFilenameSegment(unescaped) {
		return false
	}
	return true
}

func checkSingleFilenameSegment(name string) bool {
	if name == "" || name == "." || name == ".." || name == uploadMetaFileName || name == uploadBlobMetaFileName {
		return false
	}
	if strings.Contains(name, "..") || strings.ContainsAny(name, "/\\\x00") {
		return false
	}
	if filepath.Base(name) != name {
		return false
	}
	for _, r := range name {
		if r < 0x20 || r == 0x7f {
			return false
		}
	}
	return true
}

func sanitizeDisplayFilename(raw string) string {
	cleaned := strings.ReplaceAll(raw, "\\", "/")
	base := path.Base(cleaned)
	if base == "." || base == "/" || base == ".." {
		return ""
	}
	var b strings.Builder
	for _, r := range base {
		if r < 0x20 || r == 0x7f || r == '/' || r == '\\' {
			continue
		}
		b.WriteRune(r)
	}
	return strings.TrimSpace(b.String())
}

func sanitizeUploadFilename(raw string) string {
	cleaned := strings.ReplaceAll(raw, "\\", "/")
	base := path.Base(cleaned)
	if base == "." || base == "/" || base == ".." {
		return "upload.bin"
	}
	var b strings.Builder
	for _, r := range base {
		if r < 0x20 || r == 0x7f || r == '/' || r == '\\' || r == '"' || r == '\'' || r == ';' || r == '?' || r == '#' || r == '%' {
			continue
		}
		b.WriteRune(r)
	}
	s := b.String()
	for strings.Contains(s, "..") {
		s = strings.ReplaceAll(s, "..", ".")
	}
	s = strings.TrimLeft(s, ". ")
	s = strings.TrimRight(s, " ")
	if s == "" || s == "." || s == ".." || s == uploadMetaFileName || s == uploadBlobMetaFileName {
		return "upload.bin"
	}
	runes := []rune(s)
	if len(runes) > maxUploadFilenameRunes {
		ext := filepath.Ext(s)
		extRunes := []rune(ext)
		if len(extRunes) > 0 && len(extRunes) <= 20 && len(extRunes) < maxUploadFilenameRunes {
			stemLen := maxUploadFilenameRunes - len(extRunes)
			stem := strings.TrimRight(string(runes[:stemLen]), ". ")
			if stem == "" {
				return "upload" + ext
			}
			s = stem + ext
		} else {
			s = strings.TrimRight(string(runes[:maxUploadFilenameRunes]), ". ")
			if s == "" {
				return "upload.bin"
			}
		}
	}
	return s
}

func detectUploadMIME(head []byte, filename string) string {
	detected := http.DetectContentType(head)
	baseDetected := mediaBaseType(detected)
	ext := strings.ToLower(filepath.Ext(filename))

	// Sniff AVIF ISO BMFF magic box explicitly when Go's DetectContentType falls back to octet-stream.
	if ext == ".avif" && baseDetected == "application/octet-stream" && isAVIFMagic(head) {
		return "image/avif"
	}

	// Never let file extension override a concrete sniffed binary/raster/HTML type into a safe raster image.
	if ext == ".svg" && (baseDetected == "text/plain" || baseDetected == "text/xml" || baseDetected == "application/xml" || baseDetected == "application/octet-stream") {
		return "image/svg+xml"
	}

	if mapped, ok := uploadExtMIMETypes[ext]; ok {
		if baseDetected == "application/octet-stream" || baseDetected == "text/plain" || baseDetected == "text/xml" || baseDetected == "application/xml" {
			return mapped
		}
		if ext == ".gz" && baseDetected == "application/x-gzip" {
			return mapped
		}
	}

	return detected
}

func isAVIFMagic(head []byte) bool {
	if len(head) < 12 || string(head[4:8]) != "ftyp" {
		return false
	}
	limit := len(head)
	if limit > 32 {
		limit = 32
	}
	brands := string(head[8:limit])
	return strings.Contains(brands, "avif") || strings.Contains(brands, "avis")
}

func mediaBaseType(mimeType string) string {
	mt, _, err := mime.ParseMediaType(mimeType)
	if err == nil && mt != "" {
		return strings.ToLower(mt)
	}
	base, _, _ := strings.Cut(mimeType, ";")
	return strings.ToLower(strings.TrimSpace(base))
}

func isSafeInlineImageMIME(mimeType string) bool {
	_, ok := inlineSafeImageMIMEs[mediaBaseType(mimeType)]
	return ok
}

func isPDFMagic(data []byte) bool {
	head := data
	if len(head) > 64 {
		head = head[:64]
	}
	return bytes.HasPrefix(bytes.TrimLeft(head, " \t\r\n"), []byte("%PDF-"))
}

func isSafeInlineMediaMIME(mimeType string, data []byte) bool {
	if isSafeInlineImageMIME(mimeType) {
		return true
	}
	base := mediaBaseType(mimeType)
	if base == "application/pdf" {
		return isPDFMagic(data)
	}
	_, ok := inlineSafeAudioVideoMIMEs[base]
	return ok
}

func formatContentDisposition(dispositionType, filename string) string {
	clean := sanitizeDisplayFilename(filename)
	if clean == "" {
		clean = "upload.bin"
	}
	formatted := mime.FormatMediaType(dispositionType, map[string]string{"filename": clean})
	if formatted == "" {
		return dispositionType
	}
	return formatted
}
