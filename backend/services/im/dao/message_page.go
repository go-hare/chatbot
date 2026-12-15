package dao

import (
	"context"
	"fmt"

	"chatbot/backend/services/im/model"
	"gorm.io/gorm"
)

// MessagePageStore provides indexed cursor pagination over persisted group messages.
type MessagePageStore interface {
	ListMessagesPage(ctx context.Context, groupID, viewerID string, beforeSeq int64, limit int) ([]model.ChatMessage, bool, error)
}

type PostgresMessagePageStore struct {
	db *gorm.DB
}

func NewPostgresMessagePageStore(db *gorm.DB) *PostgresMessagePageStore {
	return &PostgresMessagePageStore{db: db}
}

// ListMessagesPage fetches the newest `limit` messages for groupID (optionally
// strictly older than beforeSeq) in chronological seq ASC order, plus hasMore.
// It uses the (group_id, seq) index with ORDER BY seq DESC LIMIT limit+1 so
// opening a long conversation never scans older rows.
func (s *PostgresMessagePageStore) ListMessagesPage(
	ctx context.Context,
	groupID, viewerID string,
	beforeSeq int64,
	limit int,
) ([]model.ChatMessage, bool, error) {
	if s == nil || s.db == nil {
		return nil, false, fmt.Errorf("postgres message page store is not initialized")
	}
	if limit <= 0 {
		limit = 50
	}
	tx := s.db.WithContext(ctx).Where("group_id = ?", groupID)
	if beforeSeq > 0 {
		tx = tx.Where("seq < ?", beforeSeq)
	}
	var rows []messageRow
	if err := tx.Order("seq DESC").Limit(limit + 1).Find(&rows).Error; err != nil {
		return nil, false, err
	}
	hasMore := len(rows) > limit
	if hasMore {
		rows = rows[:limit]
	}
	for i, j := 0, len(rows)-1; i < j; i, j = i+1, j-1 {
		rows[i], rows[j] = rows[j], rows[i]
	}
	out := make([]model.ChatMessage, len(rows))
	for i, r := range rows {
		out[i] = r.toModel(viewerID)
	}
	return out, hasMore, nil
}
