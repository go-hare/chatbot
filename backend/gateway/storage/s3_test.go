package storage

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestS3BlobStorePutGetDeleteAndSigV4(t *testing.T) {
	var (
		mu       sync.Mutex
		objects  = make(map[string][]byte)
		authHdrs = make([]string, 0)
		paths    = make([]string, 0)
	)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		authHdrs = append(authHdrs, r.Header.Get("Authorization"))
		paths = append(paths, r.Method+" "+r.URL.Path)
		mu.Unlock()

		auth := r.Header.Get("Authorization")
		if !strings.HasPrefix(auth, "AWS4-HMAC-SHA256 Credential=AKIA_TEST/20261214/us-east-1/s3/aws4_request, ") {
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte("bad sigv4 auth header: " + auth))
			return
		}
		if r.Header.Get("X-Amz-Date") != "20261214T120000Z" {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		if r.Header.Get("X-Amz-Content-Sha256") == "" {
			w.WriteHeader(http.StatusBadRequest)
			return
		}

		switch r.Method {
		case http.MethodPut:
			body, _ := io.ReadAll(r.Body)
			mu.Lock()
			objects[r.URL.Path] = body
			mu.Unlock()
			w.WriteHeader(http.StatusOK)
		case http.MethodGet:
			mu.Lock()
			data, ok := objects[r.URL.Path]
			mu.Unlock()
			if !ok {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(data)
		case http.MethodDelete:
			mu.Lock()
			delete(objects, r.URL.Path)
			mu.Unlock()
			w.WriteHeader(http.StatusNoContent)
		default:
			w.WriteHeader(http.StatusMethodNotAllowed)
		}
	}))
	defer srv.Close()

	store, err := NewS3BlobStore(S3Config{
		Bucket:          "chatbot-uploads",
		Region:          "us-east-1",
		Endpoint:        srv.URL,
		AccessKeyID:     "AKIA_TEST",
		SecretAccessKey: "SECRET_TEST",
		KeyPrefix:       "uploads",
		UsePathStyle:    true,
	})
	if err != nil {
		t.Fatalf("NewS3BlobStore: %v", err)
	}
	store.nowFunc = func() time.Time {
		return time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	}

	ctx := context.Background()
	payload := []byte("hello-s3-blob-content")
	if err := store.Put(ctx, "upl-abc123/report final.txt", "text/plain; charset=utf-8", payload); err != nil {
		t.Fatalf("Put: %v", err)
	}

	got, found, err := store.Get(ctx, "upl-abc123/report final.txt")
	if err != nil || !found || !bytes.Equal(got, payload) {
		t.Fatalf("Get = (%q, %v, %v), want %q", string(got), found, err, string(payload))
	}

	if err := store.Delete(ctx, "upl-abc123/report final.txt"); err != nil {
		t.Fatalf("Delete: %v", err)
	}

	_, foundAfter, err := store.Get(ctx, "upl-abc123/report final.txt")
	if err != nil || foundAfter {
		t.Fatalf("Get after delete = (found=%v, err=%v), want (false, nil)", foundAfter, err)
	}

	mu.Lock()
	defer mu.Unlock()
	if len(paths) < 4 || paths[0] != "PUT /chatbot-uploads/uploads/upl-abc123/report final.txt" {
		t.Fatalf("unexpected request paths: %+v", paths)
	}
}

func TestNewS3BlobStoreFromEnvFallbackAndValidation(t *testing.T) {
	t.Setenv("S3_BUCKET", "")
	store, err := NewS3BlobStoreFromEnv()
	if err != nil || store != nil {
		t.Fatalf("expected (nil, nil) when S3_BUCKET unset, got (%v, %v)", store, err)
	}

	t.Setenv("S3_BUCKET", "my-bucket")
	t.Setenv("AWS_ACCESS_KEY_ID", "")
	t.Setenv("S3_ACCESS_KEY", "")
	t.Setenv("AWS_SECRET_ACCESS_KEY", "")
	t.Setenv("S3_SECRET_KEY", "")
	if _, err := NewS3BlobStoreFromEnv(); err == nil {
		t.Fatalf("expected error when S3_BUCKET set without credentials")
	}
}
