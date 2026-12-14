package dao

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"chatbot/backend/pkg/errno"
	"chatbot/backend/services/im/model"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const (
	pgGroupInvitesMigrationLockID int64 = 70421003
	groupInviteTTL                      = 7 * 24 * time.Hour

	inviteCodeAlphabet       = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
	inviteCodeRandomLen      = 16
	inviteCodeMaxRetries     = 8
	maxInviteOrCardCodeRunes = 64
)

const groupInvitesDDL = `
CREATE TABLE IF NOT EXISTS group_invites (
    code TEXT PRIMARY KEY,
    group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    created_by TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    revoked_at TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_group_invites_group_id
    ON group_invites (group_id);
`

const (
	usersCardCodeLowerIndexDDL = `
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_card_code_lower
    ON users (LOWER(card_code))
    WHERE card_code <> '';
`
	agentsCardCodeLowerIndexDDL = `
CREATE UNIQUE INDEX IF NOT EXISTS idx_agents_card_code_lower
    ON agents (LOWER(card_code))
    WHERE card_code <> '';
`
)

type GroupInvite struct {
	Code      string `json:"code"`
	GroupID   string `json:"groupId"`
	CreatedBy string `json:"createdBy"`
	ExpiresAt string `json:"expiresAt"`
}

type InvitePreview struct {
	Kind        string `json:"kind"` // "workspace" | "group"
	Code        string `json:"code"`
	Valid       bool   `json:"valid"`
	Expired     bool   `json:"expired"`
	ExpiresAt   string `json:"expiresAt,omitempty"`
	WorkspaceID string `json:"workspaceId,omitempty"`
	GroupID     string `json:"groupId,omitempty"`
	Name        string `json:"name,omitempty"`
	Description string `json:"description,omitempty"`
	Avatar      string `json:"avatar,omitempty"`
	MemberCount int    `json:"memberCount,omitempty"`
}

type CardPreview struct {
	CardCode string `json:"cardCode"`
	Valid    bool   `json:"valid"`
	Kind     string `json:"kind,omitempty"` // "human" | "agent"
	Name     string `json:"name,omitempty"`
	Avatar   string `json:"avatar,omitempty"`
	Badge    string `json:"badge,omitempty"`
	Platform string `json:"platform,omitempty"`
}

type InviteStore interface {
	CreateGroupInvite(ctx context.Context, actorID, groupID string, reset bool) (GroupInvite, error)
	JoinGroupByInvite(ctx context.Context, actorID, code string) (groupID string, alreadyMember bool, err error)
	PreviewInvite(ctx context.Context, code string) (InvitePreview, error)
	PreviewCard(ctx context.Context, cardCode string) (CardPreview, error)
}

type groupInviteRow struct {
	Code      string `gorm:"column:code;primaryKey"`
	GroupID   string `gorm:"column:group_id"`
	CreatedBy string `gorm:"column:created_by"`
	ExpiresAt string `gorm:"column:expires_at"`
	RevokedAt string `gorm:"column:revoked_at"`
}

func (groupInviteRow) TableName() string { return "group_invites" }

func (r groupInviteRow) toModel() GroupInvite {
	return GroupInvite{
		Code:      r.Code,
		GroupID:   r.GroupID,
		CreatedBy: r.CreatedBy,
		ExpiresAt: r.ExpiresAt,
	}
}

type memoryGroupInviteRecord struct {
	Code      string
	GroupID   string
	CreatedBy string
	ExpiresAt string
	RevokedAt string
}

func (r memoryGroupInviteRecord) toModel() GroupInvite {
	return GroupInvite{
		Code:      r.Code,
		GroupID:   r.GroupID,
		CreatedBy: r.CreatedBy,
		ExpiresAt: r.ExpiresAt,
	}
}

var (
	_ InviteStore = (*PostgresInviteStore)(nil)
	_ InviteStore = (*MemoryStore)(nil)
	_ InviteStore = (*MemoryInviteStore)(nil)
)

func groupRowMemberIDs(row groupRow) []string {
	ids := unmarshalJSONSlice[string](row.MemberIDsJSON)
	if len(ids) == 0 {
		snaps := unmarshalJSONSlice[model.Sender](row.MemberSnapshotsJSON)
		if len(snaps) > 0 {
			ids = make([]string, len(snaps))
			for i, sn := range snaps {
				ids[i] = sn.ID
			}
		}
	}
	return ids
}

func generateSecureInviteCode(prefix string) (string, error) {
	var buf [inviteCodeRandomLen]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return "", fmt.Errorf("生成安全随机邀请码失败: %w", err)
	}
	var b strings.Builder
	b.Grow(len(prefix) + inviteCodeRandomLen)
	b.WriteString(prefix)
	for _, v := range buf {
		// len(inviteCodeAlphabet) == 32 (exact power of two), so masking with 0x1f is unbiased.
		b.WriteByte(inviteCodeAlphabet[v&0x1f])
	}
	return b.String(), nil
}

func generateGroupInviteCode() (string, error) {
	return generateSecureInviteCode("GRP-")
}

func generateWorkspaceInviteCode() (string, error) {
	return generateSecureInviteCode("INV-")
}

// isInviteExpired fails closed: missing or unparseable timestamps are treated as expired,
// and an invite is expired once now >= expiresAt.
func isInviteExpired(expiresAt string, now time.Time) bool {
	trimmed := strings.TrimSpace(expiresAt)
	if trimmed == "" {
		return true
	}
	t := parseTimestamp(trimmed)
	if t.IsZero() {
		return true
	}
	return !now.Before(t)
}

func validateCodeLength(code, errMsg string) error {
	if utf8.RuneCountInString(code) > maxInviteOrCardCodeRunes {
		return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", errMsg)
	}
	return nil
}

// ============================================================================
// PostgreSQL InviteStore
// ============================================================================

type PostgresInviteStore struct {
	db      *gorm.DB
	nowFunc func() time.Time
}

func (s *PostgresInviteStore) now() time.Time {
	if s != nil && s.nowFunc != nil {
		return s.nowFunc().UTC()
	}
	return time.Now().UTC()
}

func (s *PostgresInviteStore) SetClock(fn func() time.Time) {
	if s == nil {
		return
	}
	s.nowFunc = fn
}

func ensureGroupInvitesTableTx(tx *gorm.DB) error {
	if err := tx.Exec("SELECT pg_advisory_xact_lock(?)", pgGroupInvitesMigrationLockID).Error; err != nil {
		return fmt.Errorf("获取群邀请表迁移锁失败: %w", err)
	}
	if err := tx.Exec(groupInvitesDDL).Error; err != nil {
		return fmt.Errorf("初始化 group_invites 表失败: %w", err)
	}
	if tx.Migrator().HasTable("users") {
		if err := tx.Exec(usersCardCodeLowerIndexDDL).Error; err != nil {
			return fmt.Errorf("初始化 users card_code 索引失败: %w", err)
		}
	}
	if tx.Migrator().HasTable("agents") {
		if err := tx.Exec(agentsCardCodeLowerIndexDDL).Error; err != nil {
			return fmt.Errorf("初始化 agents card_code 索引失败: %w", err)
		}
	}
	return nil
}

func EnsureGroupInvitesTable(db *gorm.DB) error {
	if db == nil {
		return fmt.Errorf("数据库未初始化")
	}
	return db.Transaction(ensureGroupInvitesTableTx)
}

func NewPostgresInviteStore(db *gorm.DB) (*PostgresInviteStore, error) {
	if err := EnsureGroupInvitesTable(db); err != nil {
		return nil, err
	}
	return &PostgresInviteStore{db: db}, nil
}

func (s *PostgresInviteStore) ensureUserTx(tx *gorm.DB, userID string) (userRow, error) {
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return userRow{}, errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "需要登录身份")
	}
	var row userRow
	err := tx.Where("id = ?", userID).First(&row).Error
	if err == nil {
		return row, nil
	}
	if !errors.Is(err, gorm.ErrRecordNotFound) {
		return userRow{}, err
	}
	row = userRow{
		ID:                   userID,
		Name:                 userID,
		AcceptFriendRequests: true,
		CardCode:             "u-" + shortID(),
		SettingsJSON:         mustJSON(defaultUserSettings(), "{}"),
	}
	if err := tx.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "id"}}, DoNothing: true}).Create(&row).Error; err != nil {
		return userRow{}, err
	}
	if err := tx.Where("id = ?", userID).First(&row).Error; err != nil {
		return userRow{}, err
	}
	return row, nil
}

func (s *PostgresInviteStore) CreateGroupInvite(ctx context.Context, actorID, groupID string, reset bool) (GroupInvite, error) {
	actorID = strings.TrimSpace(actorID)
	if actorID == "" {
		return GroupInvite{}, errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "需要登录身份")
	}
	groupID = strings.TrimSpace(groupID)
	if groupID == "" {
		return GroupInvite{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "群聊 ID 不能为空")
	}

	var out GroupInvite
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var group groupRow
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			Where("id = ?", groupID).
			First(&group).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return errno.New(http.StatusNotFound, "NOT_FOUND", "群聊不存在")
			}
			return err
		}
		if group.IsDirect {
			return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "私聊不支持生成邀请链接")
		}
		if strings.TrimSpace(group.WorkspaceID) != "" {
			var ws workspaceRow
			if err := tx.Select("id, kind").Where("id = ?", group.WorkspaceID).First(&ws).Error; err != nil {
				if errors.Is(err, gorm.ErrRecordNotFound) {
					return errno.New(http.StatusNotFound, "NOT_FOUND", "工作空间不存在")
				}
				return err
			}
			if ws.Kind == "personal" {
				return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "个人空间群聊不支持生成邀请链接")
			}
		}
		if !slices.Contains(groupRowMemberIDs(group), actorID) {
			return errno.New(http.StatusForbidden, "FORBIDDEN", "您不是该群聊成员")
		}

		now := s.now()
		nowStr := now.UTC().Format(time.RFC3339)
		if reset {
			if err := tx.Model(&groupInviteRow{}).
				Where("group_id = ? AND revoked_at = ''", group.ID).
				Update("revoked_at", nowStr).Error; err != nil {
				return err
			}
		} else {
			var existing []groupInviteRow
			if err := tx.Where("group_id = ? AND revoked_at = ''", group.ID).
				Find(&existing).Error; err != nil {
				return err
			}
			var best *groupInviteRow
			var bestExp time.Time
			for i := range existing {
				inv := existing[i]
				if isInviteExpired(inv.ExpiresAt, now) {
					continue
				}
				invExp := parseTimestamp(inv.ExpiresAt)
				if best == nil || invExp.After(bestExp) || (invExp.Equal(bestExp) && inv.Code > best.Code) {
					cp := inv
					best = &cp
					bestExp = invExp
				}
			}
			if best != nil {
				out = best.toModel()
				return nil
			}
		}

		expiresAt := now.UTC().Add(groupInviteTTL).Format(time.RFC3339)
		for range inviteCodeMaxRetries {
			code, err := generateGroupInviteCode()
			if err != nil {
				return errno.New(http.StatusInternalServerError, "INTERNAL_SERVER_ERROR", "生成群邀请码失败，请重试")
			}
			candidate := groupInviteRow{
				Code:      code,
				GroupID:   group.ID,
				CreatedBy: actorID,
				ExpiresAt: expiresAt,
				RevokedAt: "",
			}
			res := tx.Clauses(clause.OnConflict{
				Columns:   []clause.Column{{Name: "code"}},
				DoNothing: true,
			}).Create(&candidate)
			if res.Error != nil {
				return res.Error
			}
			if res.RowsAffected > 0 {
				out = candidate.toModel()
				return nil
			}
		}
		return errno.New(http.StatusInternalServerError, "INTERNAL_SERVER_ERROR", "生成群邀请码失败，请重试")
	})
	return out, err
}

func (s *PostgresInviteStore) JoinGroupByInvite(ctx context.Context, actorID, code string) (string, bool, error) {
	actorID = strings.TrimSpace(actorID)
	if actorID == "" {
		return "", false, errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "需要登录身份")
	}
	normalized := strings.ToUpper(strings.TrimSpace(code))
	if normalized == "" {
		return "", false, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "邀请码不能为空")
	}
	if err := validateCodeLength(normalized, "邀请码长度超出限制"); err != nil {
		return "", false, err
	}

	var outGroupID string
	var outAlreadyMember bool
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		// Step 1: Resolve group_id without taking a lock on group_invites so we can acquire
		// groups FOR UPDATE first, matching the lock order (groups -> group_invites) of
		// CreateGroupInvite and RemoveWorkspaceMemberWithDB.
		var initialInv groupInviteRow
		if err := tx.Select("code, group_id").Where("code = ?", normalized).First(&initialInv).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return errno.New(http.StatusNotFound, "NOT_FOUND", "邀请链接无效或已重置")
			}
			return err
		}

		// Step 2: Lock groups row first to serialize against concurrent reset/dissolve/join.
		var group groupRow
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			Where("id = ?", initialInv.GroupID).
			First(&group).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return errno.New(http.StatusNotFound, "NOT_FOUND", "邀请链接无效或已重置")
			}
			return err
		}

		// Step 3: Re-verify group_invites AFTER holding groups FOR UPDATE to prevent TOCTOU.
		var inv groupInviteRow
		if err := tx.Clauses(clause.Locking{Strength: "SHARE"}).
			Where("code = ?", normalized).
			First(&inv).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return errno.New(http.StatusNotFound, "NOT_FOUND", "邀请链接无效或已重置")
			}
			return err
		}
		if inv.GroupID != group.ID || strings.TrimSpace(inv.RevokedAt) != "" {
			return errno.New(http.StatusNotFound, "NOT_FOUND", "邀请链接无效或已重置")
		}
		if isInviteExpired(inv.ExpiresAt, s.now()) {
			return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "邀请链接已过期")
		}
		if group.IsDirect {
			return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "私聊不支持通过邀请链接加入")
		}
		if strings.TrimSpace(group.WorkspaceID) != "" {
			var ws workspaceRow
			if err := tx.Select("id, kind").Where("id = ?", group.WorkspaceID).First(&ws).Error; err != nil {
				if errors.Is(err, gorm.ErrRecordNotFound) {
					return errno.New(http.StatusNotFound, "NOT_FOUND", "邀请链接无效或已重置")
				}
				return err
			}
			if ws.Kind == "personal" {
				return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "个人空间群聊不支持通过邀请链接加入")
			}
			var wsMemberCount int64
			if err := tx.Model(&workspaceMemberRow{}).
				Where("workspace_id = ? AND user_id = ?", group.WorkspaceID, actorID).
				Count(&wsMemberCount).Error; err != nil {
				return err
			}
			if wsMemberCount == 0 {
				return errno.New(http.StatusForbidden, "FORBIDDEN", "仅该组织空间成员可加入此群聊，请先加入对应组织空间")
			}
		}

		memberIDs := groupRowMemberIDs(group)
		if slices.Contains(memberIDs, actorID) {
			outGroupID = group.ID
			outAlreadyMember = true
			return nil
		}

		user, err := s.ensureUserTx(tx, actorID)
		if err != nil {
			return err
		}
		if len(unmarshalJSONSlice[string](group.MemberIDsJSON)) == 0 && len(memberIDs) > 0 {
			group.MemberIDsJSON = mustJSON(memberIDs, "[]")
		}
		sender := model.SenderFromHuman(user.toModel(false), "")
		if appendMemberToGroupRow(&group, sender) {
			group.UpdatedAt = s.now().UTC().Format(time.RFC3339Nano)
			if err := tx.Save(&group).Error; err != nil {
				return err
			}
		}
		outGroupID = group.ID
		outAlreadyMember = false
		return nil
	})
	return outGroupID, outAlreadyMember, err
}

func (s *PostgresInviteStore) PreviewInvite(ctx context.Context, code string) (InvitePreview, error) {
	normalized := strings.ToUpper(strings.TrimSpace(code))
	if err := validateCodeLength(normalized, "邀请码长度超出限制"); err != nil {
		return InvitePreview{}, err
	}
	tx := s.db.WithContext(ctx)

	switch {
	case strings.HasPrefix(normalized, "INV-"):
		var inv workspaceInviteRow
		if err := tx.Where("code = ?", normalized).First(&inv).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return InvitePreview{}, errno.New(http.StatusNotFound, "NOT_FOUND", "邀请链接无效或已失效")
			}
			return InvitePreview{}, err
		}
		var ws workspaceRow
		if err := tx.Select("id, kind, name, description, avatar_url").
			Where("id = ?", inv.WorkspaceID).
			First(&ws).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return InvitePreview{}, errno.New(http.StatusNotFound, "NOT_FOUND", "邀请链接无效或已失效")
			}
			return InvitePreview{}, err
		}
		if ws.Kind == "personal" {
			return InvitePreview{}, errno.New(http.StatusNotFound, "NOT_FOUND", "邀请链接无效或已重置")
		}
		var memberCount int64
		if err := tx.Model(&workspaceMemberRow{}).Where("workspace_id = ?", ws.ID).Count(&memberCount).Error; err != nil {
			return InvitePreview{}, err
		}
		expired := isInviteExpired(inv.ExpiresAt, s.now())
		return InvitePreview{
			Kind:        "workspace",
			Code:        inv.Code,
			Valid:       !expired,
			Expired:     expired,
			ExpiresAt:   inv.ExpiresAt,
			WorkspaceID: ws.ID,
			Name:        ws.Name,
			Description: ws.Description,
			Avatar:      ws.AvatarURL,
			MemberCount: int(memberCount),
		}, nil

	case strings.HasPrefix(normalized, "GRP-"):
		var inv groupInviteRow
		if err := tx.Where("code = ?", normalized).First(&inv).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return InvitePreview{}, errno.New(http.StatusNotFound, "NOT_FOUND", "邀请链接无效或已重置")
			}
			return InvitePreview{}, err
		}
		if strings.TrimSpace(inv.RevokedAt) != "" {
			return InvitePreview{}, errno.New(http.StatusNotFound, "NOT_FOUND", "邀请链接无效或已重置")
		}
		var group groupRow
		if err := tx.Select("id, workspace_id, name, topic, is_direct, member_ids_json, member_snapshots_json").
			Where("id = ?", inv.GroupID).
			First(&group).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return InvitePreview{}, errno.New(http.StatusNotFound, "NOT_FOUND", "邀请链接无效或已重置")
			}
			return InvitePreview{}, err
		}
		if group.IsDirect {
			return InvitePreview{}, errno.New(http.StatusNotFound, "NOT_FOUND", "邀请链接无效或已重置")
		}
		if strings.TrimSpace(group.WorkspaceID) != "" {
			var ws workspaceRow
			if err := tx.Select("id, kind").Where("id = ?", group.WorkspaceID).First(&ws).Error; err != nil {
				if errors.Is(err, gorm.ErrRecordNotFound) {
					return InvitePreview{}, errno.New(http.StatusNotFound, "NOT_FOUND", "邀请链接无效或已重置")
				}
				return InvitePreview{}, err
			}
			if ws.Kind == "personal" {
				return InvitePreview{}, errno.New(http.StatusNotFound, "NOT_FOUND", "邀请链接无效或已重置")
			}
		}
		expired := isInviteExpired(inv.ExpiresAt, s.now())
		return InvitePreview{
			Kind:        "group",
			Code:        inv.Code,
			Valid:       !expired,
			Expired:     expired,
			ExpiresAt:   inv.ExpiresAt,
			GroupID:     group.ID,
			Name:        group.Name,
			Description: group.Topic,
			MemberCount: len(groupRowMemberIDs(group)),
		}, nil

	default:
		return InvitePreview{}, errno.New(http.StatusNotFound, "NOT_FOUND", "邀请链接无效或已失效")
	}
}

func (s *PostgresInviteStore) PreviewCard(ctx context.Context, cardCode string) (CardPreview, error) {
	trimmed := strings.TrimSpace(cardCode)
	if trimmed == "" {
		return CardPreview{}, errno.New(http.StatusNotFound, "NOT_FOUND", "名片不存在")
	}
	if err := validateCodeLength(trimmed, "名片码长度超出限制"); err != nil {
		return CardPreview{}, err
	}
	lower := strings.ToLower(trimmed)
	tx := s.db.WithContext(ctx)

	var u userRow
	err := tx.Select("id, name, avatar, card_code").
		Where("card_code <> '' AND LOWER(card_code) = ?", lower).
		First(&u).Error
	if err == nil {
		return CardPreview{
			CardCode: u.CardCode,
			Valid:    true,
			Kind:     "human",
			Name:     u.Name,
			Avatar:   u.Avatar,
		}, nil
	}
	if !errors.Is(err, gorm.ErrRecordNotFound) {
		return CardPreview{}, err
	}

	var a agentRow
	err = tx.Select("id, name, avatar, badge, platform, card_code").
		Where("archived_at = '' AND card_code <> '' AND LOWER(card_code) = ?", lower).
		First(&a).Error
	if err == nil {
		return CardPreview{
			CardCode: a.CardCode,
			Valid:    true,
			Kind:     "agent",
			Name:     a.Name,
			Avatar:   a.Avatar,
			Badge:    a.Badge,
			Platform: a.Platform,
		}, nil
	}
	if !errors.Is(err, gorm.ErrRecordNotFound) {
		return CardPreview{}, err
	}

	return CardPreview{}, errno.New(http.StatusNotFound, "NOT_FOUND", "名片不存在")
}

// ============================================================================
// MemoryStore InviteStore Implementation & MemoryInviteStore Wrapper
// ============================================================================

func (s *MemoryStore) CreateGroupInvite(_ context.Context, actorID, groupID string, reset bool) (GroupInvite, error) {
	actorID = strings.TrimSpace(actorID)
	if actorID == "" {
		return GroupInvite{}, errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "需要登录身份")
	}
	groupID = strings.TrimSpace(groupID)
	if groupID == "" {
		return GroupInvite{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "群聊 ID 不能为空")
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	g, ok := s.groups[groupID]
	if !ok {
		return GroupInvite{}, errno.New(http.StatusNotFound, "NOT_FOUND", "群聊不存在")
	}
	if g.IsDirect {
		return GroupInvite{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "私聊不支持生成邀请链接")
	}
	if strings.TrimSpace(g.WorkspaceID) != "" {
		ws, wsOK := s.workspaces[g.WorkspaceID]
		if !wsOK {
			return GroupInvite{}, errno.New(http.StatusNotFound, "NOT_FOUND", "工作空间不存在")
		}
		if ws.Kind == "personal" {
			return GroupInvite{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "个人空间群聊不支持生成邀请链接")
		}
	}
	if !isGroupMember(g, actorID) {
		return GroupInvite{}, errno.New(http.StatusForbidden, "FORBIDDEN", "您不是该群聊成员")
	}

	if s.groupInvites == nil {
		s.groupInvites = make(map[string]memoryGroupInviteRecord)
	}
	now := s.now()
	nowStr := now.UTC().Format(time.RFC3339)
	if reset {
		for code, rec := range s.groupInvites {
			if rec.GroupID == g.ID && strings.TrimSpace(rec.RevokedAt) == "" {
				rec.RevokedAt = nowStr
				s.groupInvites[code] = rec
			}
		}
	} else {
		var best *memoryGroupInviteRecord
		var bestExp time.Time
		for _, rec := range s.groupInvites {
			if rec.GroupID != g.ID || strings.TrimSpace(rec.RevokedAt) != "" || isInviteExpired(rec.ExpiresAt, now) {
				continue
			}
			recExp := parseTimestamp(rec.ExpiresAt)
			if best == nil || recExp.After(bestExp) || (recExp.Equal(bestExp) && rec.Code > best.Code) {
				cp := rec
				best = &cp
				bestExp = recExp
			}
		}
		if best != nil {
			return best.toModel(), nil
		}
	}

	expiresAt := now.UTC().Add(groupInviteTTL).Format(time.RFC3339)
	for range inviteCodeMaxRetries {
		code, err := generateGroupInviteCode()
		if err != nil {
			return GroupInvite{}, errno.New(http.StatusInternalServerError, "INTERNAL_SERVER_ERROR", "生成群邀请码失败，请重试")
		}
		if _, exists := s.groupInvites[code]; exists {
			continue
		}
		rec := memoryGroupInviteRecord{
			Code:      code,
			GroupID:   g.ID,
			CreatedBy: actorID,
			ExpiresAt: expiresAt,
			RevokedAt: "",
		}
		s.groupInvites[code] = rec
		return rec.toModel(), nil
	}
	return GroupInvite{}, errno.New(http.StatusInternalServerError, "INTERNAL_SERVER_ERROR", "生成群邀请码失败，请重试")
}

func (s *MemoryStore) JoinGroupByInvite(_ context.Context, actorID, code string) (string, bool, error) {
	actorID = strings.TrimSpace(actorID)
	if actorID == "" {
		return "", false, errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "需要登录身份")
	}
	normalized := strings.ToUpper(strings.TrimSpace(code))
	if normalized == "" {
		return "", false, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "邀请码不能为空")
	}
	if err := validateCodeLength(normalized, "邀请码长度超出限制"); err != nil {
		return "", false, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	rec, ok := s.groupInvites[normalized]
	if !ok || strings.TrimSpace(rec.RevokedAt) != "" {
		return "", false, errno.New(http.StatusNotFound, "NOT_FOUND", "邀请链接无效或已重置")
	}
	if isInviteExpired(rec.ExpiresAt, s.now()) {
		return "", false, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "邀请链接已过期")
	}
	g, ok := s.groups[rec.GroupID]
	if !ok {
		return "", false, errno.New(http.StatusNotFound, "NOT_FOUND", "邀请链接无效或已重置")
	}
	if g.IsDirect {
		return "", false, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "私聊不支持通过邀请链接加入")
	}
	if strings.TrimSpace(g.WorkspaceID) != "" {
		ws, wsOK := s.workspaces[g.WorkspaceID]
		if !wsOK {
			return "", false, errno.New(http.StatusNotFound, "NOT_FOUND", "邀请链接无效或已重置")
		}
		if ws.Kind == "personal" {
			return "", false, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "个人空间群聊不支持通过邀请链接加入")
		}
		if !s.isWorkspaceMemberLocked(g.WorkspaceID, actorID) {
			return "", false, errno.New(http.StatusForbidden, "FORBIDDEN", "仅该组织空间成员可加入此群聊，请先加入对应组织空间")
		}
	}
	if isGroupMember(g, actorID) {
		return g.ID, true, nil
	}

	u := s.ensureUserLocked(actorID)
	g.Members = append(g.Members, model.SenderFromHuman(u, ""))
	g.UpdatedAt = s.now().UTC().Format(time.RFC3339Nano)
	s.groups[g.ID] = g
	return g.ID, false, nil
}

func (s *MemoryStore) PreviewInvite(_ context.Context, code string) (InvitePreview, error) {
	normalized := strings.ToUpper(strings.TrimSpace(code))
	if err := validateCodeLength(normalized, "邀请码长度超出限制"); err != nil {
		return InvitePreview{}, err
	}

	s.mu.RLock()
	defer s.mu.RUnlock()

	switch {
	case strings.HasPrefix(normalized, "INV-"):
		inv, ok := s.workspaceInvites[normalized]
		if !ok {
			return InvitePreview{}, errno.New(http.StatusNotFound, "NOT_FOUND", "邀请链接无效或已失效")
		}
		ws, ok := s.workspaces[inv.WorkspaceID]
		if !ok {
			return InvitePreview{}, errno.New(http.StatusNotFound, "NOT_FOUND", "邀请链接无效或已失效")
		}
		if ws.Kind == "personal" {
			return InvitePreview{}, errno.New(http.StatusNotFound, "NOT_FOUND", "邀请链接无效或已重置")
		}
		expired := isInviteExpired(inv.ExpiresAt, s.now())
		return InvitePreview{
			Kind:        "workspace",
			Code:        inv.Code,
			Valid:       !expired,
			Expired:     expired,
			ExpiresAt:   inv.ExpiresAt,
			WorkspaceID: ws.ID,
			Name:        ws.Name,
			Description: ws.Description,
			Avatar:      ws.AvatarURL,
			MemberCount: len(s.workspaceMembers[ws.ID]),
		}, nil

	case strings.HasPrefix(normalized, "GRP-"):
		rec, ok := s.groupInvites[normalized]
		if !ok || strings.TrimSpace(rec.RevokedAt) != "" {
			return InvitePreview{}, errno.New(http.StatusNotFound, "NOT_FOUND", "邀请链接无效或已重置")
		}
		g, ok := s.groups[rec.GroupID]
		if !ok || g.IsDirect {
			return InvitePreview{}, errno.New(http.StatusNotFound, "NOT_FOUND", "邀请链接无效或已重置")
		}
		if strings.TrimSpace(g.WorkspaceID) != "" {
			ws, wsOK := s.workspaces[g.WorkspaceID]
			if !wsOK || ws.Kind == "personal" {
				return InvitePreview{}, errno.New(http.StatusNotFound, "NOT_FOUND", "邀请链接无效或已重置")
			}
		}
		expired := isInviteExpired(rec.ExpiresAt, s.now())
		return InvitePreview{
			Kind:        "group",
			Code:        rec.Code,
			Valid:       !expired,
			Expired:     expired,
			ExpiresAt:   rec.ExpiresAt,
			GroupID:     g.ID,
			Name:        g.Name,
			Description: g.Topic,
			MemberCount: len(g.Members),
		}, nil

	default:
		return InvitePreview{}, errno.New(http.StatusNotFound, "NOT_FOUND", "邀请链接无效或已失效")
	}
}

func (s *MemoryStore) PreviewCard(_ context.Context, cardCode string) (CardPreview, error) {
	trimmed := strings.TrimSpace(cardCode)
	if trimmed == "" {
		return CardPreview{}, errno.New(http.StatusNotFound, "NOT_FOUND", "名片不存在")
	}
	if err := validateCodeLength(trimmed, "名片码长度超出限制"); err != nil {
		return CardPreview{}, err
	}

	s.mu.RLock()
	defer s.mu.RUnlock()

	for _, u := range s.users {
		if strings.TrimSpace(u.CardCode) != "" && strings.EqualFold(u.CardCode, trimmed) {
			return CardPreview{
				CardCode: u.CardCode,
				Valid:    true,
				Kind:     "human",
				Name:     u.Name,
				Avatar:   u.Avatar,
			}, nil
		}
	}
	for _, a := range s.agents {
		if strings.TrimSpace(a.ArchivedAt) != "" {
			continue
		}
		if strings.TrimSpace(a.CardCode) != "" && strings.EqualFold(a.CardCode, trimmed) {
			return CardPreview{
				CardCode: a.CardCode,
				Valid:    true,
				Kind:     "agent",
				Name:     a.Name,
				Avatar:   a.Avatar,
				Badge:    a.Badge,
				Platform: a.Platform,
			}, nil
		}
	}
	return CardPreview{}, errno.New(http.StatusNotFound, "NOT_FOUND", "名片不存在")
}

// MemoryInviteStore wraps a MemoryStore so callers without PostgreSQL can use a
// standalone InviteStore or share state with an existing MemoryStore.
type MemoryInviteStore struct {
	store *MemoryStore
}

func NewMemoryInviteStore(backing ...*MemoryStore) *MemoryInviteStore {
	var st *MemoryStore
	if len(backing) > 0 && backing[0] != nil {
		st = backing[0]
	} else {
		st = NewMemoryStore()
	}
	return &MemoryInviteStore{store: st}
}

func (m *MemoryInviteStore) CreateGroupInvite(ctx context.Context, actorID, groupID string, reset bool) (GroupInvite, error) {
	return m.store.CreateGroupInvite(ctx, actorID, groupID, reset)
}

func (m *MemoryInviteStore) JoinGroupByInvite(ctx context.Context, actorID, code string) (string, bool, error) {
	return m.store.JoinGroupByInvite(ctx, actorID, code)
}

func (m *MemoryInviteStore) PreviewInvite(ctx context.Context, code string) (InvitePreview, error) {
	return m.store.PreviewInvite(ctx, code)
}

func (m *MemoryInviteStore) PreviewCard(ctx context.Context, cardCode string) (CardPreview, error) {
	return m.store.PreviewCard(ctx, cardCode)
}
