package dao

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

const pgDaemonTokensMigrationLockID int64 = 70421007

const DaemonTokenPrefix = "mdt_"

const daemonTokensDDL = `
CREATE TABLE IF NOT EXISTS daemon_tokens (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL,
    daemon_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL DEFAULT '',
    token_prefix TEXT NOT NULL DEFAULT '',
    token_hash TEXT NOT NULL UNIQUE,
    last_used_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_daemon_tokens_owner
    ON daemon_tokens (owner_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_daemon_tokens_daemon
    ON daemon_tokens (daemon_id, owner_user_id);
`

// DaemonTokenRecord represents a dedicated machine/daemon credential (`mdt_...`)
// strictly scoped to one owner and daemon_id (and optionally one workspace_id).
type DaemonTokenRecord struct {
	ID          string     `gorm:"column:id;primaryKey"`
	OwnerUserID string     `gorm:"column:owner_user_id"`
	DaemonID    string     `gorm:"column:daemon_id"`
	WorkspaceID string     `gorm:"column:workspace_id"`
	Name        string     `gorm:"column:name"`
	TokenPrefix string     `gorm:"column:token_prefix"`
	TokenHash   string     `gorm:"column:token_hash"`
	LastUsedAt  *time.Time `gorm:"column:last_used_at"`
	ExpiresAt   *time.Time `gorm:"column:expires_at"`
	RevokedAt   *time.Time `gorm:"column:revoked_at"`
	CreatedAt   time.Time  `gorm:"column:created_at"`
}

func (DaemonTokenRecord) TableName() string { return "daemon_tokens" }

// DaemonTokenStore manages dedicated `mdt_` daemon credentials.
type DaemonTokenStore interface {
	CreateDaemonToken(ctx context.Context, ownerUserID, daemonID, workspaceID, name string, expiresAt *time.Time) (DaemonTokenRecord, string, error)
	ResolveDaemonToken(ctx context.Context, tokenHash string) (DaemonTokenRecord, bool, error)
	ListDaemonTokens(ctx context.Context, ownerUserID string) ([]DaemonTokenRecord, error)
	RevokeDaemonToken(ctx context.Context, ownerUserID, tokenID string) error
	RevokeDaemonTokenReturningHash(ctx context.Context, ownerUserID, tokenID string) (string, error)
}

var (
	_ DaemonTokenStore = (*PostgresDaemonTokenStore)(nil)
	_ DaemonTokenStore = (*MemoryDaemonTokenStore)(nil)
)

func generatePlainDaemonToken() (plain, prefix, hash string, err error) {
	buf := make([]byte, 32)
	if _, err = rand.Read(buf); err != nil {
		return "", "", "", err
	}
	plain = DaemonTokenPrefix + hex.EncodeToString(buf)
	prefix = plain[:12]
	sum := sha256.Sum256([]byte(plain))
	hash = hex.EncodeToString(sum[:])
	return plain, prefix, hash, nil
}

// ============================================================================
// PostgreSQL DaemonTokenStore
// ============================================================================

type PostgresDaemonTokenStore struct {
	db      *gorm.DB
	nowFunc func() time.Time
}

func NewPostgresDaemonTokenStore(db *gorm.DB) (*PostgresDaemonTokenStore, error) {
	if db == nil {
		return nil, errors.New("postgres db is nil")
	}
	s := &PostgresDaemonTokenStore{db: db}
	if err := s.migrate(); err != nil {
		return nil, err
	}
	return s, nil
}

func (s *PostgresDaemonTokenStore) now() time.Time {
	if s.nowFunc != nil {
		return s.nowFunc().UTC()
	}
	return time.Now().UTC()
}

func (s *PostgresDaemonTokenStore) migrate() error {
	return s.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("SELECT pg_advisory_xact_lock(?)", pgDaemonTokensMigrationLockID).Error; err != nil {
			return fmt.Errorf("acquire daemon_tokens migration lock: %w", err)
		}
		if err := tx.Exec(daemonTokensDDL).Error; err != nil {
			return fmt.Errorf("migrate daemon_tokens: %w", err)
		}
		return nil
	})
}

func (s *PostgresDaemonTokenStore) CreateDaemonToken(ctx context.Context, ownerUserID, daemonID, workspaceID, name string, expiresAt *time.Time) (DaemonTokenRecord, string, error) {
	ownerUserID = strings.TrimSpace(ownerUserID)
	daemonID = strings.TrimSpace(daemonID)
	workspaceID = strings.TrimSpace(workspaceID)
	name = strings.TrimSpace(name)
	if ownerUserID == "" || daemonID == "" {
		return DaemonTokenRecord{}, "", errors.New("ownerUserID and daemonID are required")
	}
	if name == "" {
		name = daemonID
	}
	plain, prefix, hash, err := generatePlainDaemonToken()
	if err != nil {
		return DaemonTokenRecord{}, "", err
	}
	rec := DaemonTokenRecord{
		ID:          "dtok-" + strings.ReplaceAll(uuid.NewString(), "-", "")[:12],
		OwnerUserID: ownerUserID,
		DaemonID:    daemonID,
		WorkspaceID: workspaceID,
		Name:        name,
		TokenPrefix: prefix,
		TokenHash:   hash,
		ExpiresAt:   expiresAt,
		CreatedAt:   s.now(),
	}
	if err := s.db.WithContext(ctx).Create(&rec).Error; err != nil {
		return DaemonTokenRecord{}, "", err
	}
	return rec, plain, nil
}

func (s *PostgresDaemonTokenStore) ResolveDaemonToken(ctx context.Context, tokenHash string) (DaemonTokenRecord, bool, error) {
	tokenHash = strings.TrimSpace(tokenHash)
	if tokenHash == "" {
		return DaemonTokenRecord{}, false, nil
	}
	var rec DaemonTokenRecord
	err := s.db.WithContext(ctx).Where("token_hash = ?", tokenHash).First(&rec).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return DaemonTokenRecord{}, false, nil
	}
	if err != nil {
		return DaemonTokenRecord{}, false, err
	}
	now := s.now()
	if rec.RevokedAt != nil {
		return DaemonTokenRecord{}, false, nil
	}
	if rec.ExpiresAt != nil && !rec.ExpiresAt.After(now) {
		return DaemonTokenRecord{}, false, nil
	}
	if rec.LastUsedAt == nil || now.Sub(*rec.LastUsedAt) > time.Minute {
		_ = s.db.WithContext(ctx).Model(&DaemonTokenRecord{}).Where("id = ?", rec.ID).Update("last_used_at", now).Error
		rec.LastUsedAt = &now
	}
	return rec, true, nil
}

func (s *PostgresDaemonTokenStore) ListDaemonTokens(ctx context.Context, ownerUserID string) ([]DaemonTokenRecord, error) {
	ownerUserID = strings.TrimSpace(ownerUserID)
	if ownerUserID == "" {
		return nil, nil
	}
	var rows []DaemonTokenRecord
	if err := s.db.WithContext(ctx).
		Where("owner_user_id = ?", ownerUserID).
		Order("created_at DESC").
		Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

func (s *PostgresDaemonTokenStore) RevokeDaemonToken(ctx context.Context, ownerUserID, tokenID string) error {
	_, err := s.RevokeDaemonTokenReturningHash(ctx, ownerUserID, tokenID)
	return err
}

func (s *PostgresDaemonTokenStore) RevokeDaemonTokenReturningHash(ctx context.Context, ownerUserID, tokenID string) (string, error) {
	now := s.now()
	var revokedHash string
	res := s.db.WithContext(ctx).Raw(
		"UPDATE daemon_tokens SET revoked_at = ? WHERE id = ? AND owner_user_id = ? AND revoked_at IS NULL RETURNING token_hash",
		now, strings.TrimSpace(tokenID), strings.TrimSpace(ownerUserID),
	).Scan(&revokedHash)
	if res.Error != nil {
		return "", res.Error
	}
	if res.RowsAffected == 0 {
		return "", gorm.ErrRecordNotFound
	}
	return revokedHash, nil
}

// ============================================================================
// In-Memory DaemonTokenStore
// ============================================================================

type MemoryDaemonTokenStore struct {
	mu      sync.RWMutex
	byID    map[string]DaemonTokenRecord
	byHash  map[string]string
	nowFunc func() time.Time
}

func NewMemoryDaemonTokenStore() *MemoryDaemonTokenStore {
	return &MemoryDaemonTokenStore{
		byID:   make(map[string]DaemonTokenRecord),
		byHash: make(map[string]string),
	}
}

func (s *MemoryDaemonTokenStore) now() time.Time {
	if s.nowFunc != nil {
		return s.nowFunc().UTC()
	}
	return time.Now().UTC()
}

func (s *MemoryDaemonTokenStore) CreateDaemonToken(_ context.Context, ownerUserID, daemonID, workspaceID, name string, expiresAt *time.Time) (DaemonTokenRecord, string, error) {
	ownerUserID = strings.TrimSpace(ownerUserID)
	daemonID = strings.TrimSpace(daemonID)
	workspaceID = strings.TrimSpace(workspaceID)
	name = strings.TrimSpace(name)
	if ownerUserID == "" || daemonID == "" {
		return DaemonTokenRecord{}, "", errors.New("ownerUserID and daemonID are required")
	}
	if name == "" {
		name = daemonID
	}
	plain, prefix, hash, err := generatePlainDaemonToken()
	if err != nil {
		return DaemonTokenRecord{}, "", err
	}
	rec := DaemonTokenRecord{
		ID:          "dtok-" + strings.ReplaceAll(uuid.NewString(), "-", "")[:12],
		OwnerUserID: ownerUserID,
		DaemonID:    daemonID,
		WorkspaceID: workspaceID,
		Name:        name,
		TokenPrefix: prefix,
		TokenHash:   hash,
		ExpiresAt:   expiresAt,
		CreatedAt:   s.now(),
	}
	s.mu.Lock()
	s.byID[rec.ID] = rec
	s.byHash[hash] = rec.ID
	s.mu.Unlock()
	return rec, plain, nil
}

func (s *MemoryDaemonTokenStore) ResolveDaemonToken(_ context.Context, tokenHash string) (DaemonTokenRecord, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	id, ok := s.byHash[strings.TrimSpace(tokenHash)]
	if !ok {
		return DaemonTokenRecord{}, false, nil
	}
	rec, ok := s.byID[id]
	if !ok || rec.RevokedAt != nil {
		return DaemonTokenRecord{}, false, nil
	}
	now := s.now()
	if rec.ExpiresAt != nil && !rec.ExpiresAt.After(now) {
		return DaemonTokenRecord{}, false, nil
	}
	rec.LastUsedAt = &now
	s.byID[id] = rec
	return rec, true, nil
}

func (s *MemoryDaemonTokenStore) ListDaemonTokens(_ context.Context, ownerUserID string) ([]DaemonTokenRecord, error) {
	ownerUserID = strings.TrimSpace(ownerUserID)
	s.mu.RLock()
	defer s.mu.RUnlock()
	var out []DaemonTokenRecord
	for _, rec := range s.byID {
		if rec.OwnerUserID == ownerUserID {
			out = append(out, rec)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].CreatedAt.After(out[j].CreatedAt)
	})
	return out, nil
}

func (s *MemoryDaemonTokenStore) RevokeDaemonToken(ctx context.Context, ownerUserID, tokenID string) error {
	_, err := s.RevokeDaemonTokenReturningHash(ctx, ownerUserID, tokenID)
	return err
}

func (s *MemoryDaemonTokenStore) RevokeDaemonTokenReturningHash(_ context.Context, ownerUserID, tokenID string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	id := strings.TrimSpace(tokenID)
	rec, ok := s.byID[id]
	if !ok || rec.OwnerUserID != strings.TrimSpace(ownerUserID) || rec.RevokedAt != nil {
		return "", gorm.ErrRecordNotFound
	}
	now := s.now()
	rec.RevokedAt = &now
	s.byID[id] = rec
	return rec.TokenHash, nil
}
