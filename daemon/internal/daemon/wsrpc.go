package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"time"

	"chatbot/daemon/pkg/protocol"
	"github.com/google/uuid"
)

var (
	errWSRPCUnavailable     = errors.New("ws rpc: no active connection")
	errWSRPCUncertain       = errors.New("ws rpc: sent but outcome unknown (connection lost)")
	errWSRPCWriteBufferFull = errors.New("ws rpc: write buffer full")
)

const (
	wsRPCDefaultTimeout = 10 * time.Second
	wsRPCResponseGrace  = 2 * time.Second
)

// wsClaimUncertainFallbackDelay bounds the cooldown after an uncertain WS
// tasks.claim frame (sent but lost connection/response) before issuing a
// single HTTP fallback claim, avoiding double-claiming or hammering a wedged WS.
var wsClaimUncertainFallbackDelay = 2 * time.Second

// wsOutbound is a frame queued for the WS writer. It is cancelable so an RPC
// caller that gives up before the frame hits the socket prevents late delivery
// and avoids double-claiming on HTTP fallback.
type wsOutbound struct {
	data     []byte
	mu       sync.Mutex
	sent     bool
	canceled bool
}

func (o *wsOutbound) beginWrite() bool {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.canceled {
		return false
	}
	o.sent = true
	return true
}

func (o *wsOutbound) cancel() bool {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.sent {
		return false
	}
	o.canceled = true
	return true
}

// wsRPCClient multiplexes daemon:rpc_request / daemon:rpc_response frames over
// the active WebSocket control connection.
type wsRPCClient struct {
	mu        sync.Mutex
	pending   map[string]chan protocol.RPCResponsePayload
	sendFrame func([]byte) (*wsOutbound, error)
	grace     time.Duration
}

func newWSRPCClient(grace time.Duration) *wsRPCClient {
	return &wsRPCClient{
		pending: make(map[string]chan protocol.RPCResponsePayload),
		grace:   grace,
	}
}

func (c *wsRPCClient) attach(sendFrame func([]byte) (*wsOutbound, error)) {
	c.mu.Lock()
	c.sendFrame = sendFrame
	for id, ch := range c.pending {
		close(ch)
		delete(c.pending, id)
	}
	c.mu.Unlock()
}

func (c *wsRPCClient) connected() bool {
	if c == nil {
		return false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.sendFrame != nil
}

func (c *wsRPCClient) Call(ctx context.Context, method string, timeout time.Duration, reqBody, respBody any) (int, error) {
	if c == nil {
		return 0, errWSRPCUnavailable
	}
	var rawReq json.RawMessage
	if reqBody != nil {
		b, err := json.Marshal(reqBody)
		if err != nil {
			return 0, fmt.Errorf("ws rpc: marshal request: %w", err)
		}
		rawReq = b
	}

	id := uuid.NewString()
	timeoutMs := 0
	if timeout > 0 {
		timeoutMs = int(timeout.Milliseconds())
	}
	frame, err := json.Marshal(protocol.WSMessage{
		Type: protocol.EventDaemonRPCRequest,
		Payload: marshalRaw(protocol.RPCRequestPayload{
			RequestID: id,
			Method:    method,
			TimeoutMs: timeoutMs,
			Body:      rawReq,
		}),
	})
	if err != nil {
		return 0, fmt.Errorf("ws rpc: marshal frame: %w", err)
	}

	ch := make(chan protocol.RPCResponsePayload, 1)
	c.mu.Lock()
	if c.sendFrame == nil {
		c.mu.Unlock()
		return 0, errWSRPCUnavailable
	}
	send := c.sendFrame
	c.pending[id] = ch
	c.mu.Unlock()

	defer func() {
		c.mu.Lock()
		delete(c.pending, id)
		c.mu.Unlock()
	}()

	item, err := send(frame)
	if err != nil {
		return 0, fmt.Errorf("ws rpc: send: %w", err)
	}

	giveUp := func() error {
		if item.cancel() {
			return errWSRPCUnavailable
		}
		return errWSRPCUncertain
	}

	wait := timeout + c.grace
	if wait <= 0 {
		wait = wsRPCDefaultTimeout
	}
	timer := time.NewTimer(wait)
	defer timer.Stop()

	select {
	case resp, ok := <-ch:
		if !ok {
			return 0, giveUp()
		}
		if resp.Status >= 200 && resp.Status < 300 {
			if respBody != nil && len(resp.Body) > 0 {
				if err := json.Unmarshal(resp.Body, respBody); err != nil {
					return resp.Status, fmt.Errorf("ws rpc: decode response: %w", err)
				}
			}
			return resp.Status, nil
		}
		msg := resp.Error
		if msg == "" {
			msg = fmt.Sprintf("ws rpc status %d", resp.Status)
		}
		return resp.Status, errors.New(msg)
	case <-timer.C:
		if err := giveUp(); errors.Is(err, errWSRPCUncertain) {
			return 0, err
		}
		return 0, fmt.Errorf("ws rpc: timeout after %s: %w", wait, errWSRPCUnavailable)
	case <-ctx.Done():
		item.cancel()
		return 0, ctx.Err()
	}
}

func (c *wsRPCClient) deliver(resp protocol.RPCResponsePayload) {
	if c == nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	ch, ok := c.pending[resp.RequestID]
	if !ok {
		return
	}
	select {
	case ch <- resp:
	default:
	}
}

func marshalRaw(v any) json.RawMessage {
	data, err := json.Marshal(v)
	if err != nil {
		return nil
	}
	return data
}
