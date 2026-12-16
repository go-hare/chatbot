package daemon

import (
	"crypto/tls"
	"crypto/x509"
	"log/slog"
	"net/http"
	"os"
	"runtime"
	"strings"
	"sync"
	"time"
)

const (
	daemonCABundleEnv          = "CHATBOT_CA_BUNDLE"
	daemonHTTP2SendPingTimeout = 15 * time.Second
	daemonHTTP2PingTimeout     = 10 * time.Second
)

type daemonRootCASources struct {
	goos       string
	getenv     func(string) string
	readFile   func(string) ([]byte, error)
	systemPool func() (*x509.CertPool, error)
}

func buildDaemonRootCAs(src daemonRootCASources) (*x509.CertPool, []string) {
	type bundle struct{ env, path string }
	var bundles []bundle
	if p := strings.TrimSpace(src.getenv(daemonCABundleEnv)); p != "" {
		bundles = append(bundles, bundle{daemonCABundleEnv, p})
	}
	if src.goos == "windows" || src.goos == "darwin" {
		if p := strings.TrimSpace(src.getenv("SSL_CERT_FILE")); p != "" {
			bundles = append(bundles, bundle{"SSL_CERT_FILE", p})
		}
	}
	if len(bundles) == 0 {
		return nil, nil
	}

	var warnings []string
	pool, err := src.systemPool()
	if err != nil || pool == nil {
		msg := "cannot load system certificate pool"
		if err != nil {
			msg += ": " + err.Error()
		}
		return nil, []string{msg + "; ignoring extra CA bundles and using system roots"}
	}

	added := false
	for _, b := range bundles {
		data, err := src.readFile(b.path)
		if err != nil {
			warnings = append(warnings, b.env+": cannot read CA bundle "+b.path+": "+err.Error()+"; skipping it")
			continue
		}
		if !pool.AppendCertsFromPEM(data) {
			warnings = append(warnings, b.env+": no PEM certificates found in "+b.path+"; skipping it")
			continue
		}
		added = true
	}
	if !added {
		return nil, append(warnings, "no extra CA bundle loaded; using system roots")
	}
	return pool, warnings
}

var loadDaemonRootCAs = sync.OnceValue(func() *x509.CertPool {
	pool, warnings := buildDaemonRootCAs(daemonRootCASources{
		goos:       runtime.GOOS,
		getenv:     os.Getenv,
		readFile:   os.ReadFile,
		systemPool: x509.SystemCertPool,
	})
	for _, w := range warnings {
		slog.Warn("tls: " + w)
	}
	return pool
})

func daemonRootCAs() *x509.CertPool {
	return loadDaemonRootCAs()
}

// daemonTLSClientConfig returns a TLS client config carrying any configured
// extra CA trust roots, or nil when system defaults apply. Shared by both the
// REST HTTP transport and the WebSocket dialer.
func daemonTLSClientConfig() *tls.Config {
	pool := daemonRootCAs()
	if pool == nil {
		return nil
	}
	return &tls.Config{RootCAs: pool}
}

func applyDaemonRootCAs(t *http.Transport, pool *x509.CertPool) {
	if t == nil || pool == nil {
		return
	}
	if t.TLSClientConfig == nil {
		t.TLSClientConfig = &tls.Config{}
	} else {
		t.TLSClientConfig = t.TLSClientConfig.Clone()
	}
	t.TLSClientConfig.RootCAs = pool
}

// newDaemonHTTPTransport builds a dedicated cloned http.Transport configured
// with HTTP/2 ping health checks and any custom CA roots from CHATBOT_CA_BUNDLE
// or SSL_CERT_FILE (macOS/Windows).
func newDaemonHTTPTransport() *http.Transport {
	var cloned *http.Transport
	if base, ok := http.DefaultTransport.(*http.Transport); ok && base != nil {
		cloned = base.Clone()
	} else {
		cloned = &http.Transport{
			Proxy: http.ProxyFromEnvironment,
		}
	}
	if cloned.HTTP2 == nil {
		cloned.HTTP2 = &http.HTTP2Config{}
	}
	cloned.HTTP2.SendPingTimeout = daemonHTTP2SendPingTimeout
	cloned.HTTP2.PingTimeout = daemonHTTP2PingTimeout
	applyDaemonRootCAs(cloned, daemonRootCAs())
	return cloned
}
