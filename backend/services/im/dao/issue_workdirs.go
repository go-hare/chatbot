package dao

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"chatbot/backend/pkg/errno"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const (
	pgIssueWorkdirsMigrationLockID int64 = 70421004
	maxIssueWorkdirRunes                 = 1024
)

const issueWorkdirsDDL = `
CREATE TABLE IF NOT EXISTS issue_workdirs (
    issue_id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL DEFAULT '',
    workspace_id TEXT NOT NULL,
    workdir TEXT NOT NULL,
    updated_by TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_issue_workdirs_group_id
    ON issue_workdirs (group_id) WHERE group_id <> '';
`

// IssueWorkdirStore persists per-issue local execution directory bindings.
type IssueWorkdirStore interface {
	SetIssueWorkdir(ctx context.Context, issueID, groupID, workspaceID, workdir, actorID string) error
	GetWorkdirsByIssueIDs(ctx context.Context, issueIDs []string) (map[string]string, error)
	GetWorkdirByGroupID(ctx context.Context, groupID string) (string, error)
	DeleteByIssueID(ctx context.Context, issueID string) error
	DeleteByGroupID(ctx context.Context, groupID string) error
}

type issueWorkdirRow struct {
	IssueID     string `gorm:"column:issue_id;primaryKey"`
	GroupID     string `gorm:"column:group_id"`
	WorkspaceID string `gorm:"column:workspace_id"`
	Workdir     string `gorm:"column:workdir"`
	UpdatedBy   string `gorm:"column:updated_by"`
	UpdatedAt   string `gorm:"column:updated_at"`
}

func (issueWorkdirRow) TableName() string { return "issue_workdirs" }

var (
	_ IssueWorkdirStore = (*PostgresIssueWorkdirStore)(nil)
	_ IssueWorkdirStore = (*MemoryIssueWorkdirStore)(nil)
)

// ValidateIssueWorkdir rejects control characters, NUL bytes, newlines, and paths longer than
// 1024 runes, and returns the whitespace-trimmed path (empty string means clear/unset).
func ValidateIssueWorkdir(raw string) (string, error) {
	for _, r := range raw {
		if r == 0 || r == '\n' || r == '\r' || unicode.IsControl(r) {
			return "", errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "执行目录路径不能包含控制字符或换行符")
		}
	}
	trimmed := strings.TrimSpace(raw)
	if utf8.RuneCountInString(trimmed) > maxIssueWorkdirRunes {
		return "", errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "执行目录路径长度不能超过 1024 个字符")
	}
	return trimmed, nil
}

// ============================================================================
// PostgreSQL IssueWorkdirStore
// ============================================================================

type PostgresIssueWorkdirStore struct {
	db      *gorm.DB
	nowFunc func() time.Time
}

func (s *PostgresIssueWorkdirStore) now() time.Time {
	if s != nil && s.nowFunc != nil {
		return s.nowFunc().UTC()
	}
	return time.Now().UTC()
}

func ensureIssueWorkdirsTableTx(tx *gorm.DB) error {
	if err := tx.Exec("SELECT pg_advisory_xact_lock(?)", pgIssueWorkdirsMigrationLockID).Error; err != nil {
		return fmt.Errorf("获取 issue_workdirs 表迁移锁失败: %w", err)
	}
	if err := tx.Exec(issueWorkdirsDDL).Error; err != nil {
		return fmt.Errorf("初始化 issue_workdirs 表失败: %w", err)
	}
	return nil
}

func EnsureIssueWorkdirsTable(db *gorm.DB) error {
	if db == nil {
		return fmt.Errorf("数据库未初始化")
	}
	return db.Transaction(ensureIssueWorkdirsTableTx)
}

func NewPostgresIssueWorkdirStore(db *gorm.DB) (*PostgresIssueWorkdirStore, error) {
	if err := EnsureIssueWorkdirsTable(db); err != nil {
		return nil, err
	}
	return &PostgresIssueWorkdirStore{db: db}, nil
}

func (s *PostgresIssueWorkdirStore) SetIssueWorkdir(ctx context.Context, issueID, groupID, workspaceID, workdir, actorID string) error {
	issueID = strings.TrimSpace(issueID)
	if issueID == "" {
		return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "任务 ID 不能为空")
	}
	cleaned, err := ValidateIssueWorkdir(workdir)
	if err != nil {
		return err
	}
	if cleaned == "" {
		return s.DeleteByIssueID(ctx, issueID)
	}
	row := issueWorkdirRow{
		IssueID:     issueID,
		GroupID:     strings.TrimSpace(groupID),
		WorkspaceID: strings.TrimSpace(workspaceID),
		Workdir:     cleaned,
		UpdatedBy:   strings.TrimSpace(actorID),
		UpdatedAt:   s.now().UTC().Format(time.RFC3339Nano),
	}
	return s.db.WithContext(ctx).Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "issue_id"}},
		DoUpdates: clause.AssignmentColumns([]string{"group_id", "workspace_id", "workdir", "updated_by", "updated_at"}),
	}).Create(&row).Error
}

func (s *PostgresIssueWorkdirStore) GetWorkdirsByIssueIDs(ctx context.Context, issueIDs []string) (map[string]string, error) {
	uniqueIDs := dedupeNonEmptyIDs(issueIDs...)
	out := make(map[string]string, len(uniqueIDs))
	if len(uniqueIDs) == 0 {
		return out, nil
	}
	var rows []issueWorkdirRow
	if err := s.db.WithContext(ctx).
		Select("issue_id, workdir").
		Where("issue_id IN ?", uniqueIDs).
		Find(&rows).Error; err != nil {
		return nil, err
	}
	for _, r := range rows {
		if r.IssueID != "" && r.Workdir != "" {
			out[r.IssueID] = r.Workdir
		}
	}
	return out, nil
}

func (s *PostgresIssueWorkdirStore) GetWorkdirByGroupID(ctx context.Context, groupID string) (string, error) {
	groupID = strings.TrimSpace(groupID)
	if groupID == "" {
		return "", nil
	}
	var row issueWorkdirRow
	err := s.db.WithContext(ctx).
		Select("workdir").
		Where("group_id = ?", groupID).
		Order("updated_at DESC, issue_id ASC").
		First(&row).Error
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return "", nil
		}
		return "", err
	}
	return row.Workdir, nil
}

func (s *PostgresIssueWorkdirStore) DeleteByIssueID(ctx context.Context, issueID string) error {
	issueID = strings.TrimSpace(issueID)
	if issueID == "" {
		return nil
	}
	return s.db.WithContext(ctx).Where("issue_id = ?", issueID).Delete(&issueWorkdirRow{}).Error
}

func (s *PostgresIssueWorkdirStore) DeleteByGroupID(ctx context.Context, groupID string) error {
	groupID = strings.TrimSpace(groupID)
	if groupID == "" {
		return nil
	}
	return s.db.WithContext(ctx).Where("group_id = ?", groupID).Delete(&issueWorkdirRow{}).Error
}

// ============================================================================
// Memory IssueWorkdirStore
// ============================================================================

type memoryIssueWorkdirRecord struct {
	IssueID     string
	GroupID     string
	WorkspaceID string
	Workdir     string
	UpdatedBy   string
	UpdatedAt   string
}

type MemoryIssueWorkdirStore struct {
	mu      sync.RWMutex
	byIssue map[string]memoryIssueWorkdirRecord
	nowFunc func() time.Time
}

func NewMemoryIssueWorkdirStore() *MemoryIssueWorkdirStore {
	return &MemoryIssueWorkdirStore{
		byIssue: make(map[string]memoryIssueWorkdirRecord),
	}
}

func (s *MemoryIssueWorkdirStore) now() time.Time {
	if s != nil && s.nowFunc != nil {
		return s.nowFunc().UTC()
	}
	return time.Now().UTC()
}

func (s *MemoryIssueWorkdirStore) SetIssueWorkdir(_ context.Context, issueID, groupID, workspaceID, workdir, actorID string) error {
	issueID = strings.TrimSpace(issueID)
	if issueID == "" {
		return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "任务 ID 不能为空")
	}
	cleaned, err := ValidateIssueWorkdir(workdir)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if cleaned == "" {
		delete(s.byIssue, issueID)
		return nil
	}
	if s.byIssue == nil {
		s.byIssue = make(map[string]memoryIssueWorkdirRecord)
	}
	s.byIssue[issueID] = memoryIssueWorkdirRecord{
		IssueID:     issueID,
		GroupID:     strings.TrimSpace(groupID),
		WorkspaceID: strings.TrimSpace(workspaceID),
		Workdir:     cleaned,
		UpdatedBy:   strings.TrimSpace(actorID),
		UpdatedAt:   s.now().UTC().Format(time.RFC3339Nano),
	}
	return nil
}

func (s *MemoryIssueWorkdirStore) GetWorkdirsByIssueIDs(_ context.Context, issueIDs []string) (map[string]string, error) {
	uniqueIDs := dedupeNonEmptyIDs(issueIDs...)
	out := make(map[string]string, len(uniqueIDs))
	if len(uniqueIDs) == 0 {
		return out, nil
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, id := range uniqueIDs {
		if rec, ok := s.byIssue[id]; ok && rec.Workdir != "" {
			out[id] = rec.Workdir
		}
	}
	return out, nil
}

func (s *MemoryIssueWorkdirStore) GetWorkdirByGroupID(_ context.Context, groupID string) (string, error) {
	groupID = strings.TrimSpace(groupID)
	if groupID == "" {
		return "", nil
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	var best *memoryIssueWorkdirRecord
	for _, rec := range s.byIssue {
		if rec.GroupID != groupID {
			continue
		}
		if best == nil || rec.UpdatedAt > best.UpdatedAt || (rec.UpdatedAt == best.UpdatedAt && rec.IssueID < best.IssueID) {
			cp := rec
			best = &cp
		}
	}
	if best == nil {
		return "", nil
	}
	return best.Workdir, nil
}

func (s *MemoryIssueWorkdirStore) DeleteByIssueID(_ context.Context, issueID string) error {
	issueID = strings.TrimSpace(issueID)
	if issueID == "" {
		return nil
	}
	s.mu.Lock()
	delete(s.byIssue, issueID)
	s.mu.Unlock()
	return nil
}

func (s *MemoryIssueWorkdirStore) DeleteByGroupID(_ context.Context, groupID string) error {
	groupID = strings.TrimSpace(groupID)
	if groupID == "" {
		return nil
	}
	s.mu.Lock()
	for id, rec := range s.byIssue {
		if rec.GroupID == groupID {
			delete(s.byIssue, id)
		}
	}
	s.mu.Unlock()
	return nil
}
