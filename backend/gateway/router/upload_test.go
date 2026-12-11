package router_test

import (
	"bytes"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Minimal valid 1x1 PNG image bytes.
var samplePNGBytes = []byte{
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
	0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
	0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
	0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
	0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
	0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
	0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
	0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
	0x42, 0x60, 0x82,
}

func TestUploadsEndToEndSecurityAndLimits(t *testing.T) {
	uploadsDir := t.TempDir()
	t.Setenv("UPLOADS_DIR", uploadsDir)

	addr, _, _ := startGatewayForDaemonTest(t)
	base := "http://" + addr
	httpClient := &http.Client{Timeout: 10 * time.Second}

	type apiEnv struct {
		Code   int             `json:"code"`
		Reason string          `json:"reason"`
		Msg    string          `json:"msg"`
		Data   json.RawMessage `json:"data"`
	}
	type uploadData struct {
		ID       string `json:"id"`
		Name     string `json:"name"`
		MimeType string `json:"mimeType"`
		Size     int64  `json:"size"`
		URL      string `json:"url"`
	}

	// Login to obtain both Bearer token and chatbot_session HttpOnly cookie.
	loginReq, err := http.NewRequest(http.MethodPost, base+"/api/v1/auth/login", strings.NewReader(`{"identifier":"lin@chatbot.local","password":"password123"}`))
	if err != nil {
		t.Fatal(err)
	}
	loginReq.Header.Set("Content-Type", "application/json")
	loginResp, err := httpClient.Do(loginReq)
	if err != nil {
		t.Fatalf("login failed: %v", err)
	}
	defer loginResp.Body.Close()
	if loginResp.StatusCode != http.StatusOK {
		t.Fatalf("login status = %d", loginResp.StatusCode)
	}
	var sessionCookie *http.Cookie
	for _, ck := range loginResp.Cookies() {
		if ck.Name == "chatbot_session" {
			sessionCookie = ck
			break
		}
	}
	if sessionCookie == nil {
		t.Fatal("expected chatbot_session cookie on login")
	}
	var loginEnv apiEnv
	_ = json.NewDecoder(loginResp.Body).Decode(&loginEnv)
	var loginData struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(loginEnv.Data, &loginData)

	uploadMultipart := func(fieldName, fileName string, content []byte, bearer string, cookie *http.Cookie) (int, apiEnv) {
		t.Helper()
		var buf bytes.Buffer
		mw := multipart.NewWriter(&buf)
		if fieldName != "" {
			part, err := mw.CreateFormFile(fieldName, fileName)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := part.Write(content); err != nil {
				t.Fatal(err)
			}
		}
		if err := mw.Close(); err != nil {
			t.Fatal(err)
		}
		req, err := http.NewRequest(http.MethodPost, base+"/api/v1/uploads", &buf)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", mw.FormDataContentType())
		if bearer != "" {
			req.Header.Set("Authorization", "Bearer "+bearer)
		}
		if cookie != nil {
			req.AddCookie(cookie)
		}
		resp, err := httpClient.Do(req)
		if err != nil {
			t.Fatalf("upload request failed: %v", err)
		}
		defer resp.Body.Close()
		raw, _ := io.ReadAll(resp.Body)
		var out apiEnv
		if err := json.Unmarshal(raw, &out); err != nil {
			t.Fatalf("non-json upload response (%d): %s", resp.StatusCode, raw)
		}
		return resp.StatusCode, out
	}

	// 1. Unauthenticated upload rejected with 401.
	code, _ := uploadMultipart("file", "a.png", samplePNGBytes, "", nil)
	if code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated upload status = %d, want 401", code)
	}

	// 2. Missing file field or empty file -> 400 INVALID_ARGUMENT.
	code, env := uploadMultipart("", "", nil, loginData.Token, nil)
	if code != http.StatusBadRequest || env.Reason != "INVALID_ARGUMENT" {
		t.Fatalf("missing file field = %d %+v, want 400 INVALID_ARGUMENT", code, env)
	}
	code, env = uploadMultipart("file", "empty.txt", nil, loginData.Token, nil)
	if code != http.StatusBadRequest || env.Reason != "INVALID_ARGUMENT" {
		t.Fatalf("empty file = %d %+v, want 400 INVALID_ARGUMENT", code, env)
	}

	// 3. Upload valid PNG -> persisted on disk and downloadable inline via chatbot_session cookie.
	code, env = uploadMultipart("file", "arch-diagram.png", samplePNGBytes, loginData.Token, nil)
	if code != http.StatusOK {
		t.Fatalf("png upload failed: %d %+v", code, env)
	}
	var pngUpload uploadData
	if err := json.Unmarshal(env.Data, &pngUpload); err != nil {
		t.Fatalf("unmarshal png upload failed: %v", err)
	}
	if !strings.HasPrefix(pngUpload.ID, "upl-") || pngUpload.Name != "arch-diagram.png" || pngUpload.MimeType != "image/png" || pngUpload.Size != int64(len(samplePNGBytes)) {
		t.Fatalf("unexpected png upload metadata: %+v", pngUpload)
	}
	if pngUpload.URL != "/api/v1/uploads/"+pngUpload.ID+"/arch-diagram.png" {
		t.Fatalf("unexpected png upload url: %q", pngUpload.URL)
	}

	// Unauthenticated GET returns 401.
	unauthGet, err := httpClient.Get(base + pngUpload.URL)
	if err != nil {
		t.Fatal(err)
	}
	unauthGet.Body.Close()
	if unauthGet.StatusCode != http.StatusUnauthorized {
		t.Fatalf("unauthenticated GET upload status = %d, want 401", unauthGet.StatusCode)
	}

	// Cookie-authenticated GET (simulating browser <img src>) returns 200 + inline + nosniff + exact bytes.
	imgReq, _ := http.NewRequest(http.MethodGet, base+pngUpload.URL, nil)
	imgReq.AddCookie(sessionCookie)
	imgResp, err := httpClient.Do(imgReq)
	if err != nil {
		t.Fatal(err)
	}
	imgBytes, _ := io.ReadAll(imgResp.Body)
	imgResp.Body.Close()
	if imgResp.StatusCode != http.StatusOK {
		t.Fatalf("cookie GET png status = %d, want 200", imgResp.StatusCode)
	}
	if !bytes.Equal(imgBytes, samplePNGBytes) {
		t.Fatalf("downloaded png bytes mismatch: got %d bytes", len(imgBytes))
	}
	if imgResp.Header.Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("X-Content-Type-Options = %q, want nosniff", imgResp.Header.Get("X-Content-Type-Options"))
	}
	if imgResp.Header.Get("Cache-Control") != "private, max-age=31536000" {
		t.Fatalf("Cache-Control = %q", imgResp.Header.Get("Cache-Control"))
	}
	if !strings.HasPrefix(imgResp.Header.Get("Content-Disposition"), "inline") {
		t.Fatalf("Content-Disposition for PNG = %q, want inline", imgResp.Header.Get("Content-Disposition"))
	}
	if !strings.HasPrefix(imgResp.Header.Get("Content-Type"), "image/png") {
		t.Fatalf("Content-Type for PNG = %q, want image/png", imgResp.Header.Get("Content-Type"))
	}

	// 4. Upload markdown text file -> forced Content-Disposition: attachment.
	mdBody := []byte("# Release Notes\n- real uploads\n")
	code, env = uploadMultipart("file", "notes.md", mdBody, loginData.Token, nil)
	if code != http.StatusOK {
		t.Fatalf("md upload failed: %d %+v", code, env)
	}
	var mdUpload uploadData
	_ = json.Unmarshal(env.Data, &mdUpload)
	if !strings.HasPrefix(mdUpload.MimeType, "text/markdown") {
		t.Fatalf("md mimeType = %q, want text/markdown*", mdUpload.MimeType)
	}
	mdReq, _ := http.NewRequest(http.MethodGet, base+mdUpload.URL, nil)
	mdReq.Header.Set("Authorization", "Bearer "+loginData.Token)
	mdResp, err := httpClient.Do(mdReq)
	if err != nil {
		t.Fatal(err)
	}
	gotMD, _ := io.ReadAll(mdResp.Body)
	mdResp.Body.Close()
	if mdResp.StatusCode != http.StatusOK || !bytes.Equal(gotMD, mdBody) {
		t.Fatalf("md download mismatch: status=%d body=%q", mdResp.StatusCode, gotMD)
	}
	if !strings.HasPrefix(mdResp.Header.Get("Content-Disposition"), "attachment") {
		t.Fatalf("Content-Disposition for md = %q, want attachment", mdResp.Header.Get("Content-Disposition"))
	}

	// 5. XSS safety: SVG and HTML-disguised-as-PNG must both force attachment.
	svgBody := []byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`)
	code, env = uploadMultipart("file", "icon.svg", svgBody, loginData.Token, nil)
	if code != http.StatusOK {
		t.Fatalf("svg upload failed: %d %+v", code, env)
	}
	var svgUpload uploadData
	_ = json.Unmarshal(env.Data, &svgUpload)
	if svgUpload.MimeType != "image/svg+xml" {
		t.Fatalf("svg mimeType = %q, want image/svg+xml", svgUpload.MimeType)
	}
	svgReq, _ := http.NewRequest(http.MethodGet, base+svgUpload.URL, nil)
	svgReq.AddCookie(sessionCookie)
	svgResp, err := httpClient.Do(svgReq)
	if err != nil {
		t.Fatal(err)
	}
	svgResp.Body.Close()
	if !strings.HasPrefix(svgResp.Header.Get("Content-Disposition"), "attachment") {
		t.Fatalf("Content-Disposition for SVG = %q, want attachment", svgResp.Header.Get("Content-Disposition"))
	}

	htmlSpoof := []byte(`<!doctype html><html><body><script>alert(1)</script></body></html>`)
	code, env = uploadMultipart("file", "spoof.png", htmlSpoof, loginData.Token, nil)
	if code != http.StatusOK {
		t.Fatalf("html spoof upload failed: %d %+v", code, env)
	}
	var spoofUpload uploadData
	_ = json.Unmarshal(env.Data, &spoofUpload)
	if strings.HasPrefix(spoofUpload.MimeType, "image/") {
		t.Fatalf("HTML content spoofed as .png must not be classified as image/*, got %q", spoofUpload.MimeType)
	}
	spoofReq, _ := http.NewRequest(http.MethodGet, base+spoofUpload.URL, nil)
	spoofReq.AddCookie(sessionCookie)
	spoofResp, err := httpClient.Do(spoofReq)
	if err != nil {
		t.Fatal(err)
	}
	spoofResp.Body.Close()
	if !strings.HasPrefix(spoofResp.Header.Get("Content-Disposition"), "attachment") {
		t.Fatalf("Content-Disposition for spoofed HTML = %q, want attachment", spoofResp.Header.Get("Content-Disposition"))
	}

	// 5b. Valid PDF renders inline by default and forces attachment with ?download=1; HTML spoofed as PDF forces attachment.
	pdfBody := []byte("%PDF-1.4\n%test\n")
	code, env = uploadMultipart("file", "guide.pdf", pdfBody, loginData.Token, nil)
	if code != http.StatusOK {
		t.Fatalf("pdf upload failed: %d %+v", code, env)
	}
	var pdfUpload uploadData
	if err := json.Unmarshal(env.Data, &pdfUpload); err != nil {
		t.Fatalf("unmarshal pdf upload failed: %v", err)
	}
	if pdfUpload.MimeType != "application/pdf" {
		t.Fatalf("pdf mimeType = %q, want application/pdf", pdfUpload.MimeType)
	}

	pdfReq, _ := http.NewRequest(http.MethodGet, base+pdfUpload.URL, nil)
	pdfReq.AddCookie(sessionCookie)
	pdfResp, err := httpClient.Do(pdfReq)
	if err != nil {
		t.Fatal(err)
	}
	gotPDF, _ := io.ReadAll(pdfResp.Body)
	pdfResp.Body.Close()
	if pdfResp.StatusCode != http.StatusOK || !bytes.Equal(gotPDF, pdfBody) {
		t.Fatalf("pdf inline GET mismatch: status=%d body=%q", pdfResp.StatusCode, gotPDF)
	}
	if !strings.HasPrefix(pdfResp.Header.Get("Content-Type"), "application/pdf") {
		t.Fatalf("Content-Type for PDF = %q, want application/pdf", pdfResp.Header.Get("Content-Type"))
	}
	if !strings.HasPrefix(pdfResp.Header.Get("Content-Disposition"), "inline") {
		t.Fatalf("Content-Disposition for PDF = %q, want inline", pdfResp.Header.Get("Content-Disposition"))
	}

	pdfDownloadReq, _ := http.NewRequest(http.MethodGet, base+pdfUpload.URL+"?download=1", nil)
	pdfDownloadReq.AddCookie(sessionCookie)
	pdfDownloadResp, err := httpClient.Do(pdfDownloadReq)
	if err != nil {
		t.Fatal(err)
	}
	pdfDownloadResp.Body.Close()
	if pdfDownloadResp.StatusCode != http.StatusOK {
		t.Fatalf("pdf download GET status = %d, want 200", pdfDownloadResp.StatusCode)
	}
	if !strings.HasPrefix(pdfDownloadResp.Header.Get("Content-Disposition"), "attachment") {
		t.Fatalf("Content-Disposition for PDF with ?download=1 = %q, want attachment", pdfDownloadResp.Header.Get("Content-Disposition"))
	}

	htmlSpoofPDF := []byte(`<!doctype html><script>alert(1)</script>`)
	code, env = uploadMultipart("file", "spoof.pdf", htmlSpoofPDF, loginData.Token, nil)
	if code != http.StatusOK {
		t.Fatalf("html spoof pdf upload failed: %d %+v", code, env)
	}
	var spoofPDFUpload uploadData
	_ = json.Unmarshal(env.Data, &spoofPDFUpload)
	spoofPDFReq, _ := http.NewRequest(http.MethodGet, base+spoofPDFUpload.URL, nil)
	spoofPDFReq.AddCookie(sessionCookie)
	spoofPDFResp, err := httpClient.Do(spoofPDFReq)
	if err != nil {
		t.Fatal(err)
	}
	spoofPDFResp.Body.Close()
	if !strings.HasPrefix(spoofPDFResp.Header.Get("Content-Disposition"), "attachment") {
		t.Fatalf("Content-Disposition for HTML spoofed as PDF = %q, want attachment", spoofPDFResp.Header.Get("Content-Disposition"))
	}

	textSpoofPDF := []byte("not a real pdf payload")
	code, env = uploadMultipart("file", "fake.pdf", textSpoofPDF, loginData.Token, nil)
	if code != http.StatusOK {
		t.Fatalf("text spoof pdf upload failed: %d %+v", code, env)
	}
	var textSpoofPDFUpload uploadData
	_ = json.Unmarshal(env.Data, &textSpoofPDFUpload)
	textSpoofPDFReq, _ := http.NewRequest(http.MethodGet, base+textSpoofPDFUpload.URL, nil)
	textSpoofPDFReq.AddCookie(sessionCookie)
	textSpoofPDFResp, err := httpClient.Do(textSpoofPDFReq)
	if err != nil {
		t.Fatal(err)
	}
	textSpoofPDFResp.Body.Close()
	if !strings.HasPrefix(textSpoofPDFResp.Header.Get("Content-Disposition"), "attachment") {
		t.Fatalf("Content-Disposition for non-PDF magic bytes named .pdf = %q, want attachment", textSpoofPDFResp.Header.Get("Content-Disposition"))
	}

	// 6. Filename sanitization (traversal + control chars + >120 rune cap).
	longName := "../../" + strings.Repeat("a", 150) + ".txt"
	code, env = uploadMultipart("file", longName, []byte("sanitized"), loginData.Token, nil)
	if code != http.StatusOK {
		t.Fatalf("long filename upload failed: %d %+v", code, env)
	}
	var longUpload uploadData
	_ = json.Unmarshal(env.Data, &longUpload)
	storedBase := filepath.Base(longUpload.URL)
	if len([]rune(storedBase)) > 120 || !strings.HasSuffix(storedBase, ".txt") || strings.Contains(storedBase, "..") {
		t.Fatalf("sanitized filename violates rules: %q (len=%d)", storedBase, len([]rune(storedBase)))
	}

	// 7. Oversized upload (> 20 MiB) rejected with 413 and leaves no orphan directory.
	beforeEntries, _ := os.ReadDir(uploadsDir)
	oversized := bytes.Repeat([]byte("x"), (20<<20)+1)
	code, env = uploadMultipart("file", "too-big.bin", oversized, loginData.Token, nil)
	if code != http.StatusRequestEntityTooLarge && code != http.StatusBadRequest {
		t.Fatalf("oversized upload status = %d %+v, want 413 or 400", code, env)
	}
	afterEntries, _ := os.ReadDir(uploadsDir)
	if len(afterEntries) != len(beforeEntries) {
		t.Fatalf("oversized upload left orphan entries on disk: before=%d after=%d", len(beforeEntries), len(afterEntries))
	}

	// 8. Path traversal & .meta.json access rejected with 400 or 404.
	for _, badPath := range []string{
		"/api/v1/uploads/bad..id/file.txt",
		"/api/v1/uploads/..%2Fetc/passwd",
		"/api/v1/uploads/" + pngUpload.ID + "/..%2Fsecret.txt",
		"/api/v1/uploads/" + pngUpload.ID + "/.meta.json",
		"/api/v1/uploads/upl-missing0001/nope.png",
	} {
		req, _ := http.NewRequest(http.MethodGet, base+badPath, nil)
		req.Header.Set("Authorization", "Bearer "+loginData.Token)
		resp, err := httpClient.Do(req)
		if err != nil {
			t.Fatalf("GET %s failed: %v", badPath, err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusBadRequest && resp.StatusCode != http.StatusNotFound {
			t.Fatalf("GET %s status = %d, want 400 or 404", badPath, resp.StatusCode)
		}
	}
}
