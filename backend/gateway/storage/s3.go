package storage

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strings"
	"time"
)

const (
	defaultS3Region    = "us-west-2"
	defaultS3KeyPrefix = "uploads"
	maxS3GetBytes      = 25 << 20 // 25 MiB safety cap (> 20 MiB upload limit)
)

// S3Config configures an S3-compatible BlobStore (AWS S3, Cloudflare R2, MinIO, Aliyun OSS, Tencent COS).
type S3Config struct {
	Bucket          string
	Region          string
	Endpoint        string
	AccessKeyID     string
	SecretAccessKey string
	SessionToken    string
	KeyPrefix       string
	UsePathStyle    bool
}

// LoadS3ConfigFromEnv reads S3 configuration from standard environment variables.
// When S3_BUCKET is unset, Enabled() is false and callers fall back to local disk.
func LoadS3ConfigFromEnv() S3Config {
	bucket := strings.TrimSpace(os.Getenv("S3_BUCKET"))
	region := strings.TrimSpace(os.Getenv("S3_REGION"))
	if region == "" {
		region = strings.TrimSpace(os.Getenv("AWS_REGION"))
	}
	if region == "" {
		region = defaultS3Region
	}
	endpoint := strings.TrimSpace(os.Getenv("AWS_ENDPOINT_URL"))
	if endpoint == "" {
		endpoint = strings.TrimSpace(os.Getenv("S3_ENDPOINT"))
	}
	accessKey := strings.TrimSpace(os.Getenv("AWS_ACCESS_KEY_ID"))
	if accessKey == "" {
		accessKey = strings.TrimSpace(os.Getenv("S3_ACCESS_KEY"))
	}
	secretKey := strings.TrimSpace(os.Getenv("AWS_SECRET_ACCESS_KEY"))
	if secretKey == "" {
		secretKey = strings.TrimSpace(os.Getenv("S3_SECRET_KEY"))
	}
	sessionToken := strings.TrimSpace(os.Getenv("AWS_SESSION_TOKEN"))
	prefix := strings.Trim(strings.TrimSpace(os.Getenv("S3_KEY_PREFIX")), "/")
	if prefix == "" {
		prefix = defaultS3KeyPrefix
	}

	usePathStyle := endpoint != ""
	if rawPS := strings.TrimSpace(os.Getenv("S3_USE_PATH_STYLE")); rawPS != "" {
		usePathStyle = strings.EqualFold(rawPS, "true") || rawPS == "1"
	}

	return S3Config{
		Bucket:          bucket,
		Region:          region,
		Endpoint:        endpoint,
		AccessKeyID:     accessKey,
		SecretAccessKey: secretKey,
		SessionToken:    sessionToken,
		KeyPrefix:       prefix,
		UsePathStyle:    usePathStyle,
	}
}

func (c S3Config) Enabled() bool {
	return strings.TrimSpace(c.Bucket) != ""
}

// S3BlobStore implements BlobStore using pure-Go AWS Signature Version 4 over net/http.
type S3BlobStore struct {
	cfg     S3Config
	client  *http.Client
	nowFunc func() time.Time
}

var _ BlobStore = (*S3BlobStore)(nil)

// NewS3BlobStore constructs an S3BlobStore from cfg.
func NewS3BlobStore(cfg S3Config) (*S3BlobStore, error) {
	cfg.Bucket = strings.TrimSpace(cfg.Bucket)
	if cfg.Bucket == "" {
		return nil, errors.New("S3 bucket is required")
	}
	if strings.TrimSpace(cfg.Region) == "" {
		cfg.Region = defaultS3Region
	}
	if strings.TrimSpace(cfg.AccessKeyID) == "" || strings.TrimSpace(cfg.SecretAccessKey) == "" {
		return nil, errors.New("S3 credentials (AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY) are required when S3_BUCKET is set")
	}
	cfg.KeyPrefix = strings.Trim(strings.TrimSpace(cfg.KeyPrefix), "/")
	return &S3BlobStore{
		cfg: cfg,
		client: &http.Client{
			Timeout: 30 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}, nil
}

// NewS3BlobStoreFromEnv returns (nil, nil) if S3_BUCKET is unset, or a configured S3BlobStore otherwise.
func NewS3BlobStoreFromEnv() (*S3BlobStore, error) {
	cfg := LoadS3ConfigFromEnv()
	if !cfg.Enabled() {
		return nil, nil
	}
	return NewS3BlobStore(cfg)
}

func (s *S3BlobStore) Bucket() string {
	if s == nil {
		return ""
	}
	return s.cfg.Bucket
}

func (s *S3BlobStore) Endpoint() string {
	if s == nil {
		return ""
	}
	return s.cfg.Endpoint
}

func (s *S3BlobStore) now() time.Time {
	if s.nowFunc != nil {
		return s.nowFunc().UTC()
	}
	return time.Now().UTC()
}

func (s *S3BlobStore) objectKey(key string) string {
	clean := strings.TrimLeft(strings.TrimSpace(key), "/")
	if s.cfg.KeyPrefix == "" {
		return clean
	}
	return s.cfg.KeyPrefix + "/" + clean
}

func (s *S3BlobStore) buildObjectURL(key string) (rawURL string, canonicalURI string, hostHeader string, err error) {
	objKey := s.objectKey(key)
	encodedKey := awsEncodeURIPath(objKey)

	var base *url.URL
	if ep := strings.TrimSpace(s.cfg.Endpoint); ep != "" {
		if !strings.Contains(ep, "://") {
			ep = "https://" + ep
		}
		base, err = url.Parse(strings.TrimRight(ep, "/"))
		if err != nil {
			return "", "", "", fmt.Errorf("parse S3 endpoint: %w", err)
		}
	} else {
		base = &url.URL{
			Scheme: "https",
			Host:   fmt.Sprintf("s3.%s.amazonaws.com", s.cfg.Region),
		}
	}

	host := base.Host
	basePath := strings.TrimRight(base.Path, "/")
	if s.cfg.UsePathStyle {
		canonicalURI = basePath + "/" + awsEncodePathSegment(s.cfg.Bucket) + "/" + encodedKey
	} else {
		host = s.cfg.Bucket + "." + host
		canonicalURI = basePath + "/" + encodedKey
	}
	if !strings.HasPrefix(canonicalURI, "/") {
		canonicalURI = "/" + canonicalURI
	}
	rawURL = fmt.Sprintf("%s://%s%s", base.Scheme, host, canonicalURI)
	return rawURL, canonicalURI, host, nil
}

func (s *S3BlobStore) doSigned(ctx context.Context, method, key, contentType string, body []byte) (*http.Response, error) {
	rawURL, canonicalURI, hostHeader, err := s.buildObjectURL(key)
	if err != nil {
		return nil, err
	}
	var bodyReader io.Reader
	if body != nil {
		bodyReader = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, rawURL, bodyReader)
	if err != nil {
		return nil, err
	}
	req.Host = hostHeader
	if body != nil {
		req.ContentLength = int64(len(body))
	}

	now := s.now()
	amzDate := now.Format("20060102T150405Z")
	dateStamp := now.Format("20060102")

	payloadHash := sha256HexBytes(body)
	headersToSign := map[string]string{
		"host":                 hostHeader,
		"x-amz-content-sha256": payloadHash,
		"x-amz-date":           amzDate,
	}
	req.Header.Set("X-Amz-Content-Sha256", payloadHash)
	req.Header.Set("X-Amz-Date", amzDate)
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
		headersToSign["content-type"] = contentType
	}
	if s.cfg.SessionToken != "" {
		req.Header.Set("X-Amz-Security-Token", s.cfg.SessionToken)
		headersToSign["x-amz-security-token"] = s.cfg.SessionToken
	}

	signedNames := make([]string, 0, len(headersToSign))
	for k := range headersToSign {
		signedNames = append(signedNames, k)
	}
	sort.Strings(signedNames)

	var canonHeaders strings.Builder
	for _, k := range signedNames {
		canonHeaders.WriteString(k)
		canonHeaders.WriteByte(':')
		canonHeaders.WriteString(strings.TrimSpace(headersToSign[k]))
		canonHeaders.WriteByte('\n')
	}
	signedHeadersStr := strings.Join(signedNames, ";")

	canonicalReq := strings.Join([]string{
		method,
		canonicalURI,
		"",
		canonHeaders.String(),
		signedHeadersStr,
		payloadHash,
	}, "\n")

	credentialScope := fmt.Sprintf("%s/%s/s3/aws4_request", dateStamp, s.cfg.Region)
	stringToSign := strings.Join([]string{
		"AWS4-HMAC-SHA256",
		amzDate,
		credentialScope,
		sha256HexBytes([]byte(canonicalReq)),
	}, "\n")

	signingKey := deriveAWS4SigningKey(s.cfg.SecretAccessKey, dateStamp, s.cfg.Region, "s3")
	signature := hex.EncodeToString(hmacSHA256(signingKey, []byte(stringToSign)))

	authHeader := fmt.Sprintf("AWS4-HMAC-SHA256 Credential=%s/%s, SignedHeaders=%s, Signature=%s",
		s.cfg.AccessKeyID, credentialScope, signedHeadersStr, signature)
	req.Header.Set("Authorization", authHeader)

	return s.client.Do(req)
}

func (s *S3BlobStore) Put(ctx context.Context, key, contentType string, data []byte) error {
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	resp, err := s.doSigned(ctx, http.MethodPut, key, contentType, data)
	if err != nil {
		return fmt.Errorf("s3 put %s: %w", key, err)
	}
	defer func() {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		_ = resp.Body.Close()
	}()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 2048))
		return fmt.Errorf("s3 put %s failed (%d): %s", key, resp.StatusCode, strings.TrimSpace(string(msg)))
	}
	return nil
}

func (s *S3BlobStore) Get(ctx context.Context, key string) ([]byte, bool, error) {
	resp, err := s.doSigned(ctx, http.MethodGet, key, "", nil)
	if err != nil {
		return nil, false, fmt.Errorf("s3 get %s: %w", key, err)
	}
	defer func() {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		_ = resp.Body.Close()
	}()
	if resp.StatusCode == http.StatusNotFound {
		return nil, false, nil
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 2048))
		return nil, false, fmt.Errorf("s3 get %s failed (%d): %s", key, resp.StatusCode, strings.TrimSpace(string(msg)))
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxS3GetBytes+1))
	if err != nil {
		return nil, false, fmt.Errorf("s3 read %s: %w", key, err)
	}
	if len(data) > maxS3GetBytes {
		return nil, false, fmt.Errorf("s3 object %s exceeds max size", key)
	}
	return data, true, nil
}

func (s *S3BlobStore) Delete(ctx context.Context, key string) error {
	resp, err := s.doSigned(ctx, http.MethodDelete, key, "", nil)
	if err != nil {
		return fmt.Errorf("s3 delete %s: %w", key, err)
	}
	defer func() {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		_ = resp.Body.Close()
	}()
	if resp.StatusCode == http.StatusNotFound || (resp.StatusCode >= 200 && resp.StatusCode < 300) {
		return nil
	}
	msg, _ := io.ReadAll(io.LimitReader(resp.Body, 2048))
	return fmt.Errorf("s3 delete %s failed (%d): %s", key, resp.StatusCode, strings.TrimSpace(string(msg)))
}

func sha256HexBytes(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func hmacSHA256(key, data []byte) []byte {
	mac := hmac.New(sha256.New, key)
	mac.Write(data)
	return mac.Sum(nil)
}

func deriveAWS4SigningKey(secretKey, dateStamp, region, service string) []byte {
	kDate := hmacSHA256([]byte("AWS4"+secretKey), []byte(dateStamp))
	kRegion := hmacSHA256(kDate, []byte(region))
	kService := hmacSHA256(kRegion, []byte(service))
	return hmacSHA256(kService, []byte("aws4_request"))
}

func awsEncodeURIPath(p string) string {
	parts := strings.Split(strings.TrimLeft(p, "/"), "/")
	encoded := make([]string, 0, len(parts))
	for _, seg := range parts {
		if seg == "" {
			continue
		}
		encoded = append(encoded, awsEncodePathSegment(seg))
	}
	return strings.Join(encoded, "/")
}

func awsEncodePathSegment(seg string) string {
	var b strings.Builder
	b.Grow(len(seg))
	for i := 0; i < len(seg); i++ {
		c := seg[i]
		if (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') ||
			c == '-' || c == '_' || c == '.' || c == '~' {
			b.WriteByte(c)
		} else {
			fmt.Fprintf(&b, "%%%02X", c)
		}
	}
	return b.String()
}
