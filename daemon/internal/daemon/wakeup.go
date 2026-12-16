package daemon

import (
	"context"
	"encoding/json"
	"fmt"
	"math/rand"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"chatbot/daemon/pkg/protocol"
	"github.com/gorilla/websocket"
)

const (
	wsMaxBackoff       = 30 * time.Second
	wsReadLimit  int64 = 64 << 20
	wsWriteWait        = 10 * time.Second
)

var (
	wsInitialBackoff = time.Second
	wsPongWait       = 60 * time.Second
)

func daemonWSURL(serverURL, daemonID string, runtimeIDs []string) (string, error) {
	u, err := url.Parse(strings.TrimRight(strings.TrimSpace(serverURL), "/"))
	if err != nil {
		return "", fmt.Errorf("parse server url: %w", err)
	}
	switch strings.ToLower(u.Scheme) {
	case "http":
		u.Scheme = "ws"
	case "https":
		u.Scheme = "wss"
	case "ws", "wss":
	default:
		return "", fmt.Errorf("unsupported server url scheme %q", u.Scheme)
	}
	u.Path = strings.TrimRight(u.Path, "/") + "/api/v1/daemon/ws"
	q := u.Query()
	q.Set("daemonId", daemonID)
	if len(runtimeIDs) > 0 {
		q.Set("runtimeIds", strings.Join(runtimeIDs, ","))
	}
	u.RawQuery = q.Encode()
	return u.String(), nil
}

func jitterDuration(d time.Duration) time.Duration {
	if d <= 0 {
		return d
	}
	spread := d / 5
	if spread <= 0 {
		return d
	}
	delta := time.Duration(rand.Int63n(int64(spread)*2+1)) - spread
	return d + delta
}

func (d *Daemon) runWSLoop(ctx context.Context) {
	backoff := wsInitialBackoff
	needsReRegister := false

	waitBackoff := func() bool {
		timer := time.NewTimer(jitterDuration(backoff))
		select {
		case <-ctx.Done():
			timer.Stop()
			return false
		case <-timer.C:
		}
		if backoff < wsMaxBackoff {
			backoff *= 2
			if backoff > wsMaxBackoff {
				backoff = wsMaxBackoff
			}
		}
		return true
	}

	for {
		if needsReRegister {
			if regErr := d.registerAndSyncSkills(ctx); regErr != nil {
				if ctx.Err() != nil {
					return
				}
				d.logger.Warn("daemon re-registration failed; retrying", "error", regErr, "retry_in", backoff)
				if !waitBackoff() {
					return
				}
				continue
			}
			needsReRegister = false
		}

		connectedFor, err := d.runWSConnection(ctx)
		if ctx.Err() != nil {
			return
		}
		needsReRegister = true
		if connectedFor >= 10*time.Second {
			backoff = wsInitialBackoff
		}
		if err != nil {
			d.logger.Warn("daemon websocket disconnected; reconnecting", "error", err, "retry_in", backoff)
		}
		if !waitBackoff() {
			return
		}
	}
}

func (d *Daemon) runWSConnection(ctx context.Context) (time.Duration, error) {
	runtimeIDs := d.runtimeIDs()
	daemonID := d.daemonID()
	wsURL, err := daemonWSURL(d.cfg.ServerURL, daemonID, runtimeIDs)
	if err != nil {
		return 0, err
	}

	headers := http.Header{}
	if token := d.client.Token(); token != "" {
		headers.Set("Authorization", "Bearer "+token)
	}

	dialer := websocket.Dialer{
		HandshakeTimeout: 10 * time.Second,
		Proxy:            http.ProxyFromEnvironment,
		TLSClientConfig:  daemonTLSClientConfig(),
	}
	conn, _, err := dialer.DialContext(ctx, wsURL, headers)
	if err != nil {
		return 0, err
	}
	connectedAt := time.Now()
	uptime := func() time.Duration { return time.Since(connectedAt) }

	d.configureWSReadLiveness(conn)

	d.logger.Info("daemon websocket connected", "daemon_id", daemonID, "runtimes", len(runtimeIDs))

	writeBufSize := 32
	if 2*len(runtimeIDs) > writeBufSize {
		writeBufSize = 2 * len(runtimeIDs)
	}
	writes := make(chan *wsOutbound, writeBufSize)
	writerDone := make(chan struct{})
	go d.runWSWriter(conn, writes, writerDone)

	var sendMu sync.Mutex
	sendClosed := false
	d.wsRPC.attach(func(frame []byte) (*wsOutbound, error) {
		sendMu.Lock()
		defer sendMu.Unlock()
		if sendClosed {
			return nil, errWSRPCUnavailable
		}
		item := &wsOutbound{data: frame}
		select {
		case writes <- item:
			return item, nil
		default:
			return nil, errWSRPCWriteBufferFull
		}
	})

	hbCtx, cancelHB := context.WithCancel(ctx)
	hbDone := make(chan struct{})
	go func() {
		defer close(hbDone)
		d.runWSHeartbeat(hbCtx, runtimeIDs, writes)
	}()

	errCh := make(chan error, 1)
	go func() {
		errCh <- d.readWSMessages(conn)
	}()

	// Trigger an immediate claim sweep, pending terminal report replay, and
	// active-task cancellation reconciliation upon (re)connect.
	signalPollerWakeup(d.pollWakeup)
	d.signalTerminalReportReplay()
	go d.reconcileActiveTaskCancellations(hbCtx)

	defer func() {
		_ = conn.Close()
		d.wsRPC.attach(nil)
		signalPollerWakeup(d.pollWakeup)
		sendMu.Lock()
		sendClosed = true
		sendMu.Unlock()
		cancelHB()
		<-hbDone
		close(writes)
		<-writerDone
	}()

	select {
	case <-ctx.Done():
		return uptime(), ctx.Err()
	case err := <-errCh:
		return uptime(), err
	}
}

func (d *Daemon) runWSWriter(conn *websocket.Conn, writes <-chan *wsOutbound, done chan<- struct{}) {
	defer close(done)
	for item := range writes {
		if !item.beginWrite() {
			continue
		}
		_ = conn.SetWriteDeadline(time.Now().Add(wsWriteWait))
		if err := conn.WriteMessage(websocket.TextMessage, item.data); err != nil {
			d.logger.Debug("daemon websocket write failed", "error", err)
			_ = conn.Close()
			for range writes {
			}
			return
		}
	}
}

func (d *Daemon) runWSHeartbeat(ctx context.Context, runtimeIDs []string, writes chan<- *wsOutbound) {
	d.sendWSHeartbeat(ctx, runtimeIDs, writes)
	interval := d.cfg.HeartbeatInterval
	if interval <= 0 {
		interval = DefaultHeartbeatInterval
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			d.sendWSHeartbeat(ctx, runtimeIDs, writes)
		}
	}
}

func (d *Daemon) sendWSHeartbeat(ctx context.Context, runtimeIDs []string, writes chan<- *wsOutbound) {
	frame, err := json.Marshal(protocol.WSMessage{
		Type: protocol.EventDaemonHeartbeat,
		Payload: marshalRaw(protocol.HeartbeatPayload{
			DaemonID:   d.daemonID(),
			RuntimeIDs: runtimeIDs,
		}),
	})
	if err != nil {
		return
	}
	select {
	case writes <- &wsOutbound{data: frame}:
	case <-ctx.Done():
	default:
		d.logger.Debug("daemon heartbeat dropped: writer queue full")
	}
}

func (d *Daemon) configureWSReadLiveness(conn *websocket.Conn) {
	conn.SetReadLimit(wsReadLimit)
	if err := conn.SetReadDeadline(time.Now().Add(wsPongWait)); err != nil && d != nil && d.logger != nil {
		d.logger.Debug("daemon websocket read deadline failed", "error", err)
	}
	conn.SetPongHandler(func(string) error {
		return conn.SetReadDeadline(time.Now().Add(wsPongWait))
	})
	conn.SetPingHandler(func(appData string) error {
		if err := conn.SetReadDeadline(time.Now().Add(wsPongWait)); err != nil {
			return err
		}
		return conn.WriteControl(websocket.PongMessage, []byte(appData), time.Now().Add(wsWriteWait))
	})
}

func (d *Daemon) readWSMessages(conn *websocket.Conn) error {
	for {
		_, data, err := conn.ReadMessage()
		if err != nil {
			return err
		}
		_ = conn.SetReadDeadline(time.Now().Add(wsPongWait))

		var msg protocol.WSMessage
		if err := json.Unmarshal(data, &msg); err != nil {
			d.logger.Debug("ignoring malformed websocket frame", "error", err)
			continue
		}
		d.handleWSMessage(msg)
	}
}

func (d *Daemon) handleWSMessage(msg protocol.WSMessage) {
	switch msg.Type {
	case protocol.EventDaemonHeartbeatAck:
		var ack protocol.HeartbeatAckPayload
		if err := json.Unmarshal(msg.Payload, &ack); err == nil {
			d.logger.Debug("daemon heartbeat ack", "daemon_id", ack.DaemonID, "status", ack.Status)
		}
	case protocol.EventDaemonTaskAvailable:
		var ev protocol.TaskAvailablePayload
		if err := json.Unmarshal(msg.Payload, &ev); err == nil {
			d.logger.Debug("task available wakeup", "runtime_id", ev.RuntimeID, "task_id", ev.TaskID)
		}
		signalPollerWakeup(d.pollWakeup)
	case protocol.EventDaemonTaskCancel:
		var ev protocol.TaskCancelPayload
		if err := json.Unmarshal(msg.Payload, &ev); err != nil {
			d.logger.Debug("malformed task_cancel payload", "error", err)
			return
		}
		d.cancelTask(ev.TaskID)
	case protocol.EventDaemonTaskSupplementAvailable:
		var ev protocol.TaskSupplementAvailablePayload
		if err := json.Unmarshal(msg.Payload, &ev); err != nil {
			d.logger.Debug("malformed task_supplement_available payload", "error", err)
			return
		}
		d.notifyTaskSupplement(ev.TaskID)
	case protocol.EventDaemonRPCResponse:
		var resp protocol.RPCResponsePayload
		if err := json.Unmarshal(msg.Payload, &resp); err != nil {
			d.logger.Debug("malformed rpc_response payload", "error", err)
			return
		}
		d.wsRPC.deliver(resp)
	default:
		d.logger.Debug("ignoring unknown websocket event", "type", msg.Type)
	}
}
