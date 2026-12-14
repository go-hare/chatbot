package daemon

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"chatbot/daemon/pkg/protocol"
)

const (
	terminalReportVersion = 1

	terminalReportKindComplete = "complete"
	terminalReportKindFail     = "fail"

	defaultTerminalQuarantineMinAttempts = 3
	defaultTerminalQuarantineMinAge      = 10 * time.Minute

	defaultTerminalReplayInitialBackoff = 5 * time.Second
	defaultTerminalReplayMaxBackoff     = 5 * time.Minute
	defaultTerminalReplayWorkers        = 4
)

// pendingTerminalReport is persisted atomically on disk BEFORE sending complete/fail
// to the gateway so results survive gateway outages, network drops, and daemon restarts.
// Security invariant: never persist bearer tokens (pat_/mdt_/mtt_) in this struct.
type pendingTerminalReport struct {
	Version                   int                           `json:"version"`
	TaskID                    string                        `json:"taskId"`
	Kind                      string                        `json:"kind"` // "complete" or "fail"
	Complete                  *protocol.TaskCompleteRequest `json:"complete,omitempty"`
	Fail                      *protocol.TaskFailRequest     `json:"fail,omitempty"`
	CreatedAt                 time.Time                     `json:"createdAt"`
	UpdatedAt                 time.Time                     `json:"updatedAt"`
	Attempts                  int                           `json:"attempts"`
	LastError                 string                        `json:"lastError,omitempty"`
	PermanentRejectionCount   int                           `json:"permanentRejectionCount,omitempty"`
	FirstPermanentRejectionAt *time.Time                    `json:"firstPermanentRejectionAt,omitempty"`
}

// pendingTerminalReportStore persists undelivered terminal reports under:
//
//	<baseDir>/.pending-terminal-reports/v1/<namespace>/<sha256(taskID)>.json
//
// Quarantined reports (permanently rejected by server) are moved into failed/.
type pendingTerminalReportStore struct {
	dir                   string
	failedDir             string
	mu                    sync.Mutex
	nowFunc               func() time.Time
	quarantineMinAttempts int
	quarantineMinAge      time.Duration
}

func terminalReportNamespace(serverURL, daemonID string) string {
	normURL := strings.TrimRight(strings.TrimSpace(serverURL), "/")
	sum := sha256.Sum256([]byte(normURL + "\x00" + strings.TrimSpace(daemonID)))
	return hex.EncodeToString(sum[:])[:16]
}

func newPendingTerminalReportStore(baseDir, serverURL, daemonID string) (*pendingTerminalReportStore, error) {
	baseDir = strings.TrimSpace(baseDir)
	if baseDir == "" {
		dir, err := ConfigDir()
		if err != nil {
			return nil, err
		}
		baseDir = dir
	}
	ns := terminalReportNamespace(serverURL, daemonID)
	root := filepath.Join(baseDir, ".pending-terminal-reports")
	v1 := filepath.Join(root, "v1")
	nsDir := filepath.Join(v1, ns)
	failedDir := filepath.Join(nsDir, "failed")

	for _, d := range []string{baseDir, root, v1, nsDir, failedDir} {
		if err := ensureSafeDir(d, 0o700); err != nil {
			return nil, err
		}
	}
	return &pendingTerminalReportStore{
		dir:                   nsDir,
		failedDir:             failedDir,
		quarantineMinAttempts: defaultTerminalQuarantineMinAttempts,
		quarantineMinAge:      defaultTerminalQuarantineMinAge,
	}, nil
}

func ensureSafeDir(dir string, perm os.FileMode) error {
	if fi, err := os.Lstat(dir); err == nil {
		if fi.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("refusing symlink directory %s", dir)
		}
		if !fi.IsDir() {
			return fmt.Errorf("path %s is not a directory", dir)
		}
		return nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if err := os.MkdirAll(dir, perm); err != nil {
		return err
	}
	_ = os.Chmod(dir, perm)
	return nil
}

func (s *pendingTerminalReportStore) now() time.Time {
	if s != nil && s.nowFunc != nil {
		return s.nowFunc().UTC()
	}
	return time.Now().UTC()
}

func (s *pendingTerminalReportStore) fileNameForTask(taskID string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(taskID)))
	return hex.EncodeToString(sum[:]) + ".json"
}

func (s *pendingTerminalReportStore) filePathForTask(taskID string) string {
	return filepath.Join(s.dir, s.fileNameForTask(taskID))
}

func (s *pendingTerminalReportStore) save(rep pendingTerminalReport) error {
	if s == nil {
		return nil
	}
	rep.TaskID = strings.TrimSpace(rep.TaskID)
	if rep.TaskID == "" {
		return errors.New("taskId is required")
	}
	if rep.Version == 0 {
		rep.Version = terminalReportVersion
	}
	now := s.now()
	if rep.CreatedAt.IsZero() {
		rep.CreatedAt = now
	}
	rep.UpdatedAt = now

	raw, err := json.Marshal(rep)
	if err != nil {
		return err
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if err := ensureSafeDir(s.dir, 0o700); err != nil {
		return err
	}
	target := s.filePathForTask(rep.TaskID)
	return writeFileAtomic(target, raw, 0o600)
}

func writeFileAtomic(target string, data []byte, perm os.FileMode) error {
	if fi, err := os.Lstat(target); err == nil && fi.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("refusing to overwrite symlink %s", target)
	}
	dir := filepath.Dir(target)
	randBuf := make([]byte, 6)
	_, _ = rand.Read(randBuf)
	tmpPath := target + ".tmp." + hex.EncodeToString(randBuf)

	f, err := os.OpenFile(tmpPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, perm)
	if err != nil {
		return err
	}
	success := false
	defer func() {
		if !success {
			_ = f.Close()
			_ = os.Remove(tmpPath)
		}
	}()
	if _, err := f.Write(data); err != nil {
		return err
	}
	if err := f.Sync(); err != nil {
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, target); err != nil {
		return err
	}
	success = true
	if df, dErr := os.Open(dir); dErr == nil {
		_ = df.Sync()
		_ = df.Close()
	}
	return nil
}

func (s *pendingTerminalReportStore) delete(taskID string) error {
	if s == nil || strings.TrimSpace(taskID) == "" {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	err := os.Remove(s.filePathForTask(taskID))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

func (s *pendingTerminalReportStore) get(taskID string) (pendingTerminalReport, bool, error) {
	if s == nil || strings.TrimSpace(taskID) == "" {
		return pendingTerminalReport{}, false, nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return readTerminalReportFile(s.filePathForTask(taskID))
}

func readTerminalReportFile(path string) (pendingTerminalReport, bool, error) {
	fi, err := os.Lstat(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return pendingTerminalReport{}, false, nil
		}
		return pendingTerminalReport{}, false, err
	}
	if fi.Mode()&os.ModeSymlink != 0 || fi.IsDir() {
		return pendingTerminalReport{}, false, fmt.Errorf("invalid terminal report entry %s", path)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return pendingTerminalReport{}, false, err
	}
	var rep pendingTerminalReport
	if err := json.Unmarshal(raw, &rep); err != nil {
		return pendingTerminalReport{}, false, err
	}
	if strings.TrimSpace(rep.TaskID) == "" {
		return pendingTerminalReport{}, false, fmt.Errorf("terminal report %s missing taskId", path)
	}
	return rep, true, nil
}

func (s *pendingTerminalReportStore) list() ([]pendingTerminalReport, error) {
	if s == nil {
		return nil, nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	entries, err := os.ReadDir(s.dir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, nil
		}
		return nil, err
	}

	// Recover complete orphaned .tmp files if their primary .json does not exist.
	for _, entry := range entries {
		name := entry.Name()
		if !strings.Contains(name, ".json.tmp.") {
			continue
		}
		tmpPath := filepath.Join(s.dir, name)
		baseName := name[:strings.Index(name, ".tmp.")]
		primaryPath := filepath.Join(s.dir, baseName)
		if _, statErr := os.Lstat(primaryPath); statErr == nil {
			_ = os.Remove(tmpPath)
			continue
		}
		if rep, ok, rErr := readTerminalReportFile(tmpPath); rErr == nil && ok {
			_ = os.Rename(tmpPath, primaryPath)
			_ = rep
		} else if info, infoErr := entry.Info(); infoErr == nil && s.now().Sub(info.ModTime()) > 5*time.Minute {
			_ = os.Remove(tmpPath)
		}
	}

	entries, err = os.ReadDir(s.dir)
	if err != nil {
		return nil, err
	}
	var out []pendingTerminalReport
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		rep, ok, rErr := readTerminalReportFile(filepath.Join(s.dir, entry.Name()))
		if rErr != nil || !ok {
			continue
		}
		out = append(out, rep)
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].CreatedAt.Before(out[j].CreatedAt)
	})
	return out, nil
}

func (s *pendingTerminalReportStore) quarantine(rep pendingTerminalReport, reason string) error {
	if s == nil || strings.TrimSpace(rep.TaskID) == "" {
		return nil
	}
	rep.LastError = strings.TrimSpace(reason)
	rep.UpdatedAt = s.now()
	raw, err := json.Marshal(rep)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ensureSafeDir(s.failedDir, 0o700); err != nil {
		return err
	}
	failedPath := filepath.Join(s.failedDir, s.fileNameForTask(rep.TaskID))
	if err := writeFileAtomic(failedPath, raw, 0o600); err != nil {
		return err
	}
	_ = os.Remove(s.filePathForTask(rep.TaskID))
	return nil
}

// isPermanentTerminalRejection classifies whether err is a permanent client-side rejection
// that cannot succeed on retry. Transient errors (5xx, 408, 429, 401, network, generic
// proxy HTML 404) return permanent=false so the outbox keeps retrying indefinitely.
func isPermanentTerminalRejection(err error) (permanent bool, isNotFound bool) {
	var apiErr *APIError
	if !errors.As(err, &apiErr) {
		return false, false
	}
	switch apiErr.Status {
	case http.StatusBadRequest, http.StatusForbidden:
		return true, false
	case http.StatusNotFound:
		reason := strings.ToUpper(strings.TrimSpace(apiErr.Reason))
		msgLower := strings.ToLower(strings.TrimSpace(apiErr.Msg))
		if reason == "NOT_FOUND" || strings.Contains(msgLower, "not found") || strings.Contains(apiErr.Msg, "任务不存在") {
			return true, true
		}
		// Generic reverse-proxy / ingress 404 during rolling gateway restart is transient.
		return false, false
	default:
		return false, false
	}
}

func (d *Daemon) signalTerminalReportReplay() {
	if d == nil || d.terminalReplayWake == nil {
		return
	}
	select {
	case d.terminalReplayWake <- struct{}{}:
	default:
	}
}

func (d *Daemon) tryBeginTerminalDelivery(taskID string) bool {
	d.terminalDeliveryMu.Lock()
	defer d.terminalDeliveryMu.Unlock()
	if d.terminalDelivering == nil {
		d.terminalDelivering = make(map[string]struct{})
	}
	if _, busy := d.terminalDelivering[taskID]; busy {
		return false
	}
	d.terminalDelivering[taskID] = struct{}{}
	return true
}

func (d *Daemon) endTerminalDelivery(taskID string) {
	d.terminalDeliveryMu.Lock()
	delete(d.terminalDelivering, taskID)
	d.terminalDeliveryMu.Unlock()
}

// deliverTerminalReportOnce attempts one delivery of rep using primaryClient (falling back to
// d.client on 401), updates on-disk state, and deletes or quarantines rep as appropriate.
// Returns delivered=true if the report is settled (acked or quarantined).
func (d *Daemon) deliverTerminalReportOnce(ctx context.Context, primaryClient *Client, rep pendingTerminalReport) (delivered bool, err error) {
	if d == nil || strings.TrimSpace(rep.TaskID) == "" {
		return true, nil
	}
	cli := primaryClient
	if cli == nil {
		cli = d.client
	}
	if cli == nil {
		return false, errors.New("daemon client is nil")
	}

	// Quarantine corrupt/malformed local outbox entries immediately so they never retry forever.
	switch rep.Kind {
	case terminalReportKindComplete:
		if rep.Complete == nil {
			corruptErr := errors.New("corrupt terminal report: missing complete payload")
			if d.terminalReports != nil {
				_ = d.terminalReports.quarantine(rep, corruptErr.Error())
			}
			return true, corruptErr
		}
	case terminalReportKindFail:
		if rep.Fail == nil {
			corruptErr := errors.New("corrupt terminal report: missing fail payload")
			if d.terminalReports != nil {
				_ = d.terminalReports.quarantine(rep, corruptErr.Error())
			}
			return true, corruptErr
		}
	default:
		corruptErr := fmt.Errorf("corrupt terminal report: unknown kind %q", rep.Kind)
		if d.terminalReports != nil {
			_ = d.terminalReports.quarantine(rep, corruptErr.Error())
		}
		return true, corruptErr
	}

	send := func(c *Client) error {
		switch rep.Kind {
		case terminalReportKindComplete:
			return c.SendCompleteTaskOnce(ctx, rep.TaskID, *rep.Complete)
		case terminalReportKindFail:
			return c.SendFailTaskOnce(ctx, rep.TaskID, *rep.Fail)
		default:
			return fmt.Errorf("unknown terminal report kind %q", rep.Kind)
		}
	}

	err = send(cli)
	if isAPIStatusError(err, http.StatusUnauthorized) && cli != d.client && d.client != nil {
		d.logger.Warn("task token rejected during terminal report; retrying with daemon client", "task_id", rep.TaskID, "kind", rep.Kind)
		err = send(d.client)
	}
	if err == nil {
		if d.terminalReports != nil {
			if delErr := d.terminalReports.delete(rep.TaskID); delErr != nil {
				d.logger.Warn("failed deleting acknowledged terminal report", "task_id", rep.TaskID, "error", delErr)
			}
		}
		return true, nil
	}

	now := time.Now().UTC()
	if d.terminalReports != nil {
		now = d.terminalReports.now()
	}
	rep.Attempts++
	rep.LastError = err.Error()
	rep.UpdatedAt = now

	perm, isNotFound := isPermanentTerminalRejection(err)
	if perm {
		rep.PermanentRejectionCount++
		if rep.FirstPermanentRejectionAt == nil {
			ts := now
			rep.FirstPermanentRejectionAt = &ts
		}
		minAttempts := defaultTerminalQuarantineMinAttempts
		minAge := defaultTerminalQuarantineMinAge
		if d.terminalReports != nil {
			if d.terminalReports.quarantineMinAttempts > 0 {
				minAttempts = d.terminalReports.quarantineMinAttempts
			}
			if d.terminalReports.quarantineMinAge > 0 {
				minAge = d.terminalReports.quarantineMinAge
			}
		}
		if rep.PermanentRejectionCount >= minAttempts && now.Sub(*rep.FirstPermanentRejectionAt) >= minAge {
			d.logger.Error("quarantining permanently rejected terminal report",
				"task_id", rep.TaskID,
				"kind", rep.Kind,
				"rejections", rep.PermanentRejectionCount,
				"error", err,
			)
			if rep.Kind == terminalReportKindComplete && !isNotFound && d.client != nil {
				compCtx, compCancel := context.WithTimeout(context.Background(), 15*time.Second)
				_ = d.client.SendFailTaskOnce(compCtx, rep.TaskID, protocol.TaskFailRequest{
					Error: fmt.Sprintf("任务完成结果被服务端持续拒绝，已转失败隔离: %s", err.Error()),
				})
				compCancel()
			}
			if d.terminalReports != nil {
				_ = d.terminalReports.quarantine(rep, err.Error())
			}
			return true, err
		}
	} else {
		// Transient error resets permanent rejection tracking so transient outages
		// never accumulate toward quarantine.
		rep.PermanentRejectionCount = 0
		rep.FirstPermanentRejectionAt = nil
	}

	if d.terminalReports != nil {
		if saveErr := d.terminalReports.save(rep); saveErr != nil {
			d.logger.Warn("failed updating pending terminal report on disk", "task_id", rep.TaskID, "error", saveErr)
		}
	}
	return false, err
}

// submitTerminalReport persists rep to disk BEFORE sending to the gateway, runs bounded
// immediate delivery attempts with primaryClient (mtt_ with daemon-client fallback), and
// wakes the background replay loop if the report still awaits delivery.
func (d *Daemon) submitTerminalReport(primaryClient *Client, rep pendingTerminalReport) {
	if d == nil || strings.TrimSpace(rep.TaskID) == "" {
		return
	}
	if d.terminalReports != nil {
		if err := d.terminalReports.save(rep); err != nil {
			d.logger.Error("failed persisting terminal report before send", "task_id", rep.TaskID, "kind", rep.Kind, "error", err)
		}
	}
	if !d.tryBeginTerminalDelivery(rep.TaskID) {
		d.signalTerminalReportReplay()
		return
	}
	defer d.endTerminalDelivery(rep.TaskID)

	// Immediate bounded attempts: initial + short fast retries (2s, 4s) before handing off
	// longer outages to the persistent background replay loop so the task slot frees promptly.
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()

	backoffs := []time.Duration{0, 2 * time.Second, 4 * time.Second}
	cur := rep
	for i, wait := range backoffs {
		if wait > 0 {
			timer := time.NewTimer(wait)
			select {
			case <-ctx.Done():
				timer.Stop()
				d.signalTerminalReportReplay()
				return
			case <-timer.C:
			}
		}
		if d.terminalReports != nil {
			if latest, ok, err := d.terminalReports.get(cur.TaskID); err == nil && ok {
				cur = latest
			}
		}
		attemptCtx, attemptCancel := context.WithTimeout(ctx, 15*time.Second)
		settled, err := d.deliverTerminalReportOnce(attemptCtx, primaryClient, cur)
		attemptCancel()
		if settled {
			return
		}
		if i == len(backoffs)-1 {
			d.logger.Warn("terminal report deferred to persistent disk replay queue",
				"task_id", cur.TaskID,
				"kind", cur.Kind,
				"error", err,
			)
		}
	}
	d.signalTerminalReportReplay()
}

// replayPendingTerminalReportsOnce replays all currently persisted terminal reports with up
// to 4 concurrent workers. Returns remaining count (>0 means at least one report still pending).
func (d *Daemon) replayPendingTerminalReportsOnce(ctx context.Context) int {
	if d == nil || d.terminalReports == nil {
		return 0
	}
	reports, err := d.terminalReports.list()
	if err != nil {
		d.logger.Warn("failed listing pending terminal reports", "error", err)
		return 1
	}
	if len(reports) == 0 {
		return 0
	}

	sem := make(chan struct{}, defaultTerminalReplayWorkers)
	var wg sync.WaitGroup
	var remainingMu sync.Mutex
	remaining := 0

	for _, rep := range reports {
		if ctx.Err() != nil {
			remainingMu.Lock()
			remaining++
			remainingMu.Unlock()
			continue
		}
		if !d.tryBeginTerminalDelivery(rep.TaskID) {
			remainingMu.Lock()
			remaining++
			remainingMu.Unlock()
			continue
		}
		sem <- struct{}{}
		wg.Add(1)
		r := rep
		go func() {
			defer wg.Done()
			defer func() { <-sem }()
			defer d.endTerminalDelivery(r.TaskID)

			attemptCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
			settled, delErr := d.deliverTerminalReportOnce(attemptCtx, d.client, r)
			cancel()
			if !settled {
				if delErr != nil && ctx.Err() == nil {
					d.logger.Debug("terminal report replay still pending", "task_id", r.TaskID, "kind", r.Kind, "error", delErr)
				}
				remainingMu.Lock()
				remaining++
				remainingMu.Unlock()
			} else {
				d.logger.Info("replayed persisted terminal report", "task_id", r.TaskID, "kind", r.Kind)
			}
		}()
	}
	wg.Wait()
	return remaining
}

func (d *Daemon) terminalReportReplayLoop(ctx context.Context) {
	if d == nil || d.terminalReports == nil {
		return
	}
	backoff := defaultTerminalReplayInitialBackoff
	for {
		remaining := d.replayPendingTerminalReportsOnce(ctx)
		if ctx.Err() != nil {
			return
		}
		if remaining == 0 {
			backoff = defaultTerminalReplayInitialBackoff
			select {
			case <-ctx.Done():
				return
			case <-d.terminalReplayWake:
				continue
			}
		}

		timer := time.NewTimer(backoff)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-d.terminalReplayWake:
			timer.Stop()
			backoff = defaultTerminalReplayInitialBackoff
		case <-timer.C:
			backoff *= 2
			if backoff > defaultTerminalReplayMaxBackoff {
				backoff = defaultTerminalReplayMaxBackoff
			}
		}
	}
}
