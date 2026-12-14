package daemon

import (
	"sort"
	"strings"
)

const maxClaimRecoveryHeldTaskIDs = 4096

// holdTask atomically registers taskID as held by this daemon.
// Returns false if taskID is already held so duplicate deliveries never spawn a second goroutine.
func (d *Daemon) holdTask(taskID string) bool {
	taskID = strings.TrimSpace(taskID)
	if d == nil || taskID == "" {
		return false
	}
	d.heldMu.Lock()
	defer d.heldMu.Unlock()
	if d.heldTasks == nil {
		d.heldTasks = make(map[string]struct{})
	}
	if _, exists := d.heldTasks[taskID]; exists {
		return false
	}
	d.heldTasks[taskID] = struct{}{}
	return true
}

func (d *Daemon) releaseHeldTask(taskID string) {
	taskID = strings.TrimSpace(taskID)
	if d == nil || taskID == "" {
		return
	}
	d.heldMu.Lock()
	delete(d.heldTasks, taskID)
	d.heldMu.Unlock()
}

func (d *Daemon) markClaimRecoveryPending() {
	if d == nil {
		return
	}
	d.claimRecoveryPending.Store(true)
}

func (d *Daemon) finishClaimRecovery() {
	if d == nil {
		return
	}
	d.claimRecoveryPending.Store(false)
}

// claimRecoveryHeldTaskIDs builds the union of in-flight held task IDs and
// persisted on-disk pending terminal report task IDs.
// Fail-closed: returns ok=false if the disk queue cannot be read or exceeds 4096 IDs
// so the caller omits recoverUndelivered rather than risking duplicate delivery.
func (d *Daemon) claimRecoveryHeldTaskIDs() ([]string, bool) {
	if d == nil {
		return nil, false
	}
	seen := make(map[string]struct{})
	d.heldMu.RLock()
	for id := range d.heldTasks {
		if trimmed := strings.TrimSpace(id); trimmed != "" {
			seen[trimmed] = struct{}{}
		}
	}
	d.heldMu.RUnlock()

	if d.terminalReports != nil {
		reports, err := d.terminalReports.list()
		if err != nil {
			d.logger.Warn("unable to read terminal report queue for claim recovery; omitting heldTaskIds (fail-closed)", "error", err)
			return nil, false
		}
		for _, rep := range reports {
			if trimmed := strings.TrimSpace(rep.TaskID); trimmed != "" {
				seen[trimmed] = struct{}{}
			}
		}
	}

	if len(seen) > maxClaimRecoveryHeldTaskIDs {
		d.logger.Warn("held task IDs exceed recovery cap; omitting heldTaskIds (fail-closed)", "count", len(seen))
		return nil, false
	}
	out := make([]string, 0, len(seen))
	for id := range seen {
		out = append(out, id)
	}
	sort.Strings(out)
	return out, true
}
