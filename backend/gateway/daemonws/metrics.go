package daemonws

import (
	"fmt"
	"strings"
	"sync/atomic"
)

// Metrics tracks lightweight atomic operational counters for the daemon control plane.
type Metrics struct {
	WSConnectionsActive      atomic.Int64
	WSConnectsTotal          atomic.Int64
	WSDisconnectsTotal       atomic.Int64
	ClaimsTotal              atomic.Int64
	ClaimHitsTotal           atomic.Int64
	WakeupsSentTotal         atomic.Int64
	CancelsSentTotal         atomic.Int64
	SupplementsSentTotal     atomic.Int64
	RemoteSignalsReceived    atomic.Int64
	RPCTimeoutsTotal         atomic.Int64
	SweeperTicksTotal        atomic.Int64
	SweeperExpiredDispatched atomic.Int64
	SweeperExpiredCancelling atomic.Int64
	SweeperExpiredRunning    atomic.Int64
	SweeperExpiredQueued     atomic.Int64
}

// DefaultMetrics is the process-wide daemon control-plane metrics registry.
var DefaultMetrics = &Metrics{}

// RenderPrometheus formats metrics in standard Prometheus text exposition format.
func (m *Metrics) RenderPrometheus() string {
	if m == nil {
		return ""
	}
	var b strings.Builder
	writeGauge := func(name, help string, v int64) {
		fmt.Fprintf(&b, "# HELP %s %s\n# TYPE %s gauge\n%s %d\n", name, help, name, name, v)
	}
	writeCounter := func(name, help string, v int64) {
		fmt.Fprintf(&b, "# HELP %s %s\n# TYPE %s counter\n%s %d\n", name, help, name, name, v)
	}
	writeGauge("chatbot_daemon_ws_connections_active", "Current active local daemon WebSocket connections.", m.WSConnectionsActive.Load())
	writeCounter("chatbot_daemon_ws_connects_total", "Total daemon WebSocket connections established.", m.WSConnectsTotal.Load())
	writeCounter("chatbot_daemon_ws_disconnects_total", "Total daemon WebSocket disconnections.", m.WSDisconnectsTotal.Load())
	writeCounter("chatbot_daemon_claims_total", "Total daemon task claim attempts.", m.ClaimsTotal.Load())
	writeCounter("chatbot_daemon_claim_hits_total", "Total daemon task claims that returned a task.", m.ClaimHitsTotal.Load())
	writeCounter("chatbot_daemon_wakeups_sent_total", "Total task_available wakeups dispatched.", m.WakeupsSentTotal.Load())
	writeCounter("chatbot_daemon_cancels_sent_total", "Total task_cancel signals dispatched.", m.CancelsSentTotal.Load())
	writeCounter("chatbot_daemon_supplements_sent_total", "Total task_supplement_available signals dispatched.", m.SupplementsSentTotal.Load())
	writeCounter("chatbot_daemon_remote_signals_received_total", "Total cross-node daemon signals received from cluster relay.", m.RemoteSignalsReceived.Load())
	writeCounter("chatbot_daemon_rpc_timeouts_total", "Total daemon WS RPC requests cancelled by timeout budget.", m.RPCTimeoutsTotal.Load())
	writeCounter("chatbot_daemon_sweeper_ticks_total", "Total background daemon task sweeper ticks executed.", m.SweeperTicksTotal.Load())
	writeCounter("chatbot_daemon_sweeper_expired_dispatched_total", "Total dispatched tasks expired after dispatch timeout.", m.SweeperExpiredDispatched.Load())
	writeCounter("chatbot_daemon_sweeper_expired_cancelling_total", "Total cancelling tasks settled after 60s drain grace.", m.SweeperExpiredCancelling.Load())
	writeCounter("chatbot_daemon_sweeper_expired_running_total", "Total offline running tasks failed after 3h grace.", m.SweeperExpiredRunning.Load())
	writeCounter("chatbot_daemon_sweeper_expired_queued_total", "Total offline queued tasks failed after 3h grace.", m.SweeperExpiredQueued.Load())
	return b.String()
}
