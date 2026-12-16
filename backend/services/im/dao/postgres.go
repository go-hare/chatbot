package dao

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"chatbot/backend/pkg/boot"
	"chatbot/backend/pkg/errno"
	"chatbot/backend/services/im/model"
	sqlschema "chatbot/backend/services/im/model/sql"
)

const pgSeedAdvisoryLockID int64 = 70421001

const groupMemberReadsDDL = `
CREATE TABLE IF NOT EXISTS group_member_reads (
    group_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    read_seq BIGINT NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (group_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_group_member_reads_user_id
    ON group_member_reads (user_id);
`

const groupMemberPrefsDDL = `
CREATE TABLE IF NOT EXISTS group_member_prefs (
    group_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    pinned BOOLEAN NOT NULL DEFAULT FALSE,
    muted BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (group_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_group_member_prefs_user_id
    ON group_member_prefs (user_id);
`

type PostgresStore struct {
	db      *gorm.DB
	nowFunc func() time.Time
}

func (s *PostgresStore) now() time.Time {
	if s != nil && s.nowFunc != nil {
		return s.nowFunc().UTC()
	}
	return time.Now().UTC()
}

var _ Store = (*PostgresStore)(nil)

func NewPostgresStore(db boot.Database) (*PostgresStore, error) {
	if db == nil || db.GORM() == nil {
		return nil, fmt.Errorf("postgres 驱动缺少已初始化数据库")
	}
	s := &PostgresStore{db: db.GORM()}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err := s.seedIfEmpty(ctx); err != nil {
		return nil, err
	}
	return s, nil
}

func (s *PostgresStore) seedIfEmpty(ctx context.Context) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("SELECT pg_advisory_xact_lock(?)", pgSeedAdvisoryLockID).Error; err != nil {
			return fmt.Errorf("获取初始化锁失败: %w", err)
		}
		if err := tx.Exec(sqlschema.SchemaSQL).Error; err != nil {
			return fmt.Errorf("初始化 PostgreSQL schema 失败: %w", err)
		}
		if err := tx.Exec(groupMemberReadsDDL).Error; err != nil {
			return fmt.Errorf("初始化 group_member_reads 表失败: %w", err)
		}
		if err := tx.Exec(groupMemberPrefsDDL).Error; err != nil {
			return fmt.Errorf("初始化 group_member_prefs 表失败: %w", err)
		}
		var count int64
		if err := tx.Model(&workspaceRow{}).Count(&count).Error; err != nil {
			return fmt.Errorf("检查 workspaces 表失败，请确认已应用 services/im/model/sql/im.sql: %w", err)
		}
		if count > 0 {
			if err := s.ensureSeedCredentials(tx); err != nil {
				return err
			}
			if err := ensureContactsGraphTablesTx(tx); err != nil {
				return err
			}
			if err := ensureGroupInvitesTableTx(tx); err != nil {
				return err
			}
			if err := ensureIssueWorkdirsTableTx(tx); err != nil {
				return err
			}
			return ensureAgentWorkdirsTableTx(tx)
		}

		ds := buildSeedDataset()

		for _, u := range ds.users {
			st, ok := ds.settings[u.ID]
			if !ok {
				st = defaultUserSettings()
			}
			row := userRow{
				ID:                   u.ID,
				Name:                 u.Name,
				Avatar:               u.Avatar,
				Intro:                u.Intro,
				AcceptFriendRequests: u.AcceptFriendRequests,
				CardCode:             u.CardCode,
				SettingsJSON:         mustJSON(st, "{}"),
			}
			if err := tx.Clauses(clause.OnConflict{
				Columns:   []clause.Column{{Name: "id"}},
				DoNothing: true,
			}).Create(&row).Error; err != nil {
				return err
			}
		}

		for _, ws := range ds.workspaces {
			row := workspaceRow{
				ID:          ws.ID,
				Name:        ws.Name,
				Slug:        ws.Slug,
				Description: ws.Description,
				IssuePrefix: ws.IssuePrefix,
				AvatarURL:   ws.AvatarURL,
				Kind:        ws.Kind,
				IssueSeq:    ds.issueSeq[ws.ID],
				CreatedAt:   ws.CreatedAt,
			}
			if err := tx.Create(&row).Error; err != nil {
				return err
			}
			for _, m := range ds.workspaceMembers[ws.ID] {
				mrow := workspaceMemberRow{
					ID:          m.ID,
					WorkspaceID: m.WorkspaceID,
					UserID:      m.UserID,
					Name:        m.Name,
					Avatar:      m.Avatar,
					Role:        m.Role,
					CreatedAt:   m.CreatedAt,
				}
				if err := tx.Create(&mrow).Error; err != nil {
					return err
				}
			}
			for _, st := range ds.issueStatuses[ws.ID] {
				srow := issueStatusRowFromModel(st)
				if err := tx.Create(&srow).Error; err != nil {
					return err
				}
			}
			for _, sk := range ds.workspaceSkills[ws.ID] {
				krow := workspaceSkillRowFromModel(ws.ID, sk)
				if err := tx.Create(&krow).Error; err != nil {
					return err
				}
			}
		}

		for idx, ag := range ds.agents {
			arow := agentRowFromModel(ag, ds.agentEnvs[ag.ID], int32(idx), fmt.Sprintf("2026-12-01T09:00:%02dZ", idx))
			if err := tx.Clauses(clause.OnConflict{
				Columns:   []clause.Column{{Name: "id"}},
				DoNothing: true,
			}).Create(&arow).Error; err != nil {
				return err
			}
			for bIdx, wsID := range ag.MountedWorkspaceIDs {
				brow := workspaceAgentBindingRow{
					WorkspaceID: wsID,
					AgentID:     ag.ID,
					CreatedAt:   fmt.Sprintf("2026-12-01T09:%02d:%02dZ", idx, bIdx),
				}
				if err := tx.Create(&brow).Error; err != nil {
					return err
				}
			}
		}

		groupWorkspace := make(map[string]string, len(ds.groups))
		for _, g := range ds.groups {
			groupWorkspace[g.ID] = g.WorkspaceID
			grow := groupRowFromModel(g)
			if err := tx.Create(&grow).Error; err != nil {
				return err
			}
			if g.OwnerID != "" && g.ReadSeq > 0 {
				if _, err := s.upsertGroupMemberRead(tx, g.ID, g.OwnerID, g.ReadSeq); err != nil {
					return err
				}
			}
			if g.OwnerID != "" && (g.Pinned || g.Muted) {
				pinned, muted := g.Pinned, g.Muted
				if err := s.upsertGroupMemberPref(tx, g.ID, g.OwnerID, &pinned, &muted); err != nil {
					return err
				}
			}
		}

		for _, issue := range ds.issues {
			irow := issueRowFromModel(issue)
			if err := tx.Create(&irow).Error; err != nil {
				return err
			}
		}

		for grpID, msgs := range ds.messages {
			wsID := groupWorkspace[grpID]
			for _, msg := range msgs {
				mrow := messageRowFromModel(wsID, msg)
				if err := tx.Create(&mrow).Error; err != nil {
					return err
				}
			}
		}

		contactUsers := make(map[string]bool)
		for uid := range ds.friendsByUser {
			contactUsers[uid] = true
		}
		for uid := range ds.friendRequests {
			contactUsers[uid] = true
		}
		for uid := range ds.groupInvitations {
			contactUsers[uid] = true
		}
		for uid := range contactUsers {
			crow := userContactsRow{
				UserID:               uid,
				FriendsJSON:          mustJSON(ds.friendsByUser[uid], "[]"),
				FriendRequestsJSON:   mustJSON(ds.friendRequests[uid], "[]"),
				GroupInvitationsJSON: mustJSON(ds.groupInvitations[uid], "[]"),
			}
			if err := tx.Create(&crow).Error; err != nil {
				return err
			}
		}

		for grpID, files := range ds.knowledgeFiles {
			wsID := groupWorkspace[grpID]
			for _, f := range files {
				frow := knowledgeFileRowFromModel(wsID, f)
				if err := tx.Create(&frow).Error; err != nil {
					return err
				}
			}
		}

		if err := s.ensureSeedCredentials(tx); err != nil {
			return err
		}
		if err := ensureContactsGraphTablesTx(tx); err != nil {
			return err
		}
		if err := ensureGroupInvitesTableTx(tx); err != nil {
			return err
		}
		if err := ensureIssueWorkdirsTableTx(tx); err != nil {
			return err
		}
		return ensureAgentWorkdirsTableTx(tx)
	})
}

func (s *PostgresStore) ensureSeedCredentials(tx *gorm.DB) error {
	creds, err := seededCredentials()
	if err != nil {
		return err
	}
	for _, c := range creds {
		row := userCredentialRow{
			UserID:       c.UserID,
			Username:     c.Username,
			Email:        c.Email,
			PasswordHash: c.PasswordHash,
			CreatedAt:    c.CreatedAt,
			UpdatedAt:    c.UpdatedAt,
		}
		if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&row).Error; err != nil {
			return fmt.Errorf("初始化 user_credentials 失败，请确认已应用 services/im/model/sql/im.sql: %w", err)
		}
	}
	return nil
}

// ============================================================================
// Internal Helpers
// ============================================================================

func (s *PostgresStore) ensureWorkspace(tx *gorm.DB, workspaceID string) (workspaceRow, error) {
	if workspaceID == "" {
		workspaceID = "ws-default"
	}
	var row workspaceRow
	if err := tx.Where("id = ?", workspaceID).First(&row).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return workspaceRow{}, errno.New(http.StatusNotFound, "NOT_FOUND", "工作空间不存在")
		}
		return workspaceRow{}, err
	}
	return row, nil
}

func (s *PostgresStore) ensureUser(tx *gorm.DB, userID string) (userRow, error) {
	if userID == "" {
		userID = "user-self"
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

func (s *PostgresStore) resolveSender(tx *gorm.DB, id, viewerID string) (model.Sender, bool, error) {
	var u userRow
	err := tx.Where("id = ?", id).First(&u).Error
	if err == nil {
		return model.SenderFromHuman(u.toModel(u.ID == viewerID), viewerID), true, nil
	}
	if !errors.Is(err, gorm.ErrRecordNotFound) {
		return model.Sender{}, false, err
	}
	var ag agentRow
	err = tx.Where("id = ?", id).First(&ag).Error
	if err == nil {
		return model.SenderFromAgent(ag.toModel(nil)), true, nil
	}
	if !errors.Is(err, gorm.ErrRecordNotFound) {
		return model.Sender{}, false, err
	}
	return model.Sender{}, false, nil
}

func (s *PostgresStore) userWorkspaceIDs(tx *gorm.DB, actorID string) ([]string, error) {
	var ids []string
	if actorID == "" {
		if err := tx.Model(&workspaceRow{}).Order("created_at ASC, id ASC").Pluck("id", &ids).Error; err != nil {
			return nil, err
		}
		return ids, nil
	}
	err := tx.Table("workspaces").
		Select("workspaces.id").
		Joins("INNER JOIN workspace_members ON workspace_members.workspace_id = workspaces.id").
		Where("workspace_members.user_id = ?", actorID).
		Order("workspaces.created_at ASC, workspaces.id ASC").
		Pluck("workspaces.id", &ids).Error
	if err != nil {
		return nil, err
	}
	if len(ids) == 0 {
		var exists int64
		if err := tx.Model(&workspaceRow{}).Where("id = ?", "ws-default").Count(&exists).Error; err != nil {
			return nil, err
		}
		if exists > 0 {
			ids = append(ids, "ws-default")
		}
	}
	return ids, nil
}

func (s *PostgresStore) isWorkspaceMemberTx(tx *gorm.DB, workspaceID, userID string) (bool, error) {
	var count int64
	if err := tx.Model(&workspaceMemberRow{}).Where("workspace_id = ? AND user_id = ?", workspaceID, userID).Count(&count).Error; err != nil {
		return false, err
	}
	return count > 0, nil
}

func (s *PostgresStore) isWorkspaceOwnerTx(tx *gorm.DB, workspaceID, userID string) (bool, error) {
	var count int64
	if err := tx.Model(&workspaceMemberRow{}).Where("workspace_id = ? AND user_id = ? AND role = 'owner'", workspaceID, userID).Count(&count).Error; err != nil {
		return false, err
	}
	return count > 0, nil
}

func (s *PostgresStore) requireWorkspaceMemberTx(tx *gorm.DB, workspaceID, actorID string) error {
	actor := strings.TrimSpace(actorID)
	if actor == "" {
		return nil
	}
	ok, err := s.isWorkspaceMemberTx(tx, workspaceID, actor)
	if err != nil {
		return err
	}
	if !ok {
		return errno.New(http.StatusForbidden, "FORBIDDEN", "您不是该工作空间成员")
	}
	return nil
}

func (s *PostgresStore) actorOwnsGroupMemberTx(tx *gorm.DB, row groupRow, memberID, actorID string) (bool, error) {
	if actorID == "" || memberID == "" {
		return false, nil
	}
	for _, sn := range unmarshalJSONSlice[model.Sender](row.MemberSnapshotsJSON) {
		if sn.ID == memberID && sn.OwnerID == actorID {
			return true, nil
		}
	}
	var count int64
	if err := tx.Model(&agentRow{}).Where("id = ? AND owner_id = ?", memberID, actorID).Count(&count).Error; err != nil {
		return false, err
	}
	return count > 0, nil
}

func (s *PostgresStore) requireGroupAccessTx(tx *gorm.DB, row groupRow, actorID string, mode groupAccessMode) error {
	actor := strings.TrimSpace(actorID)
	if actor == "" {
		return nil
	}
	ids := unmarshalJSONSlice[string](row.MemberIDsJSON)
	snaps := unmarshalJSONSlice[model.Sender](row.MemberSnapshotsJSON)
	if len(ids) == 0 && len(snaps) > 0 {
		ids = make([]string, len(snaps))
		for i, sn := range snaps {
			ids[i] = sn.ID
		}
	}
	isOwner := row.OwnerID != "" && row.OwnerID == actor
	isDirectMember := slices.Contains(ids, actor)
	ownsGroupAgent := false
	for _, sn := range snaps {
		if sn.OwnerID == actor {
			ownsGroupAgent = true
			break
		}
	}
	if !isOwner && !isDirectMember && !ownsGroupAgent && len(ids) > 0 {
		var cnt int64
		if err := tx.Model(&agentRow{}).Where("id IN ? AND owner_id = ?", ids, actor).Count(&cnt).Error; err != nil {
			return err
		}
		ownsGroupAgent = cnt > 0
	}
	hasMembership := isOwner || isDirectMember || ownsGroupAgent
	switch mode {
	case groupAccessRead:
		if hasMembership {
			return nil
		}
		if !row.IsDirect && !strings.EqualFold(strings.TrimSpace(row.Visibility), "private") {
			ok, err := s.isWorkspaceMemberTx(tx, row.WorkspaceID, actor)
			if err != nil {
				return err
			}
			if ok {
				return nil
			}
		}
		return errno.New(http.StatusForbidden, "FORBIDDEN", "无权访问该群聊")
	case groupAccessMember:
		if hasMembership {
			return nil
		}
		return errno.New(http.StatusForbidden, "FORBIDDEN", "您不是该群聊成员")
	case groupAccessOwner:
		if row.OwnerID != "" {
			if isOwner {
				return nil
			}
			return errno.New(http.StatusForbidden, "FORBIDDEN", "仅群主可执行此操作")
		}
		if hasMembership {
			return nil
		}
		isWSOwner, err := s.isWorkspaceOwnerTx(tx, row.WorkspaceID, actor)
		if err != nil {
			return err
		}
		if isWSOwner {
			return nil
		}
		return errno.New(http.StatusForbidden, "FORBIDDEN", "仅群主可执行此操作")
	default:
		return errno.New(http.StatusForbidden, "FORBIDDEN", "无权访问该群聊")
	}
}

func (s *PostgresStore) canRemoveGroupMemberTx(tx *gorm.DB, row groupRow, targetMemberID, actorID string) error {
	if err := s.requireGroupAccessTx(tx, row, actorID, groupAccessMember); err != nil {
		return err
	}
	actor := strings.TrimSpace(actorID)
	if actor == "" {
		return nil
	}
	if targetMemberID == actor {
		return nil
	}
	ownsTarget, err := s.actorOwnsGroupMemberTx(tx, row, targetMemberID, actor)
	if err != nil {
		return err
	}
	if ownsTarget {
		return nil
	}
	if row.OwnerID != "" && row.OwnerID != actor {
		return errno.New(http.StatusForbidden, "FORBIDDEN", "仅群主可移出其他成员")
	}
	return nil
}

func (s *PostgresStore) resolveGroup(tx *gorm.DB, workspaceID, groupID string, forUpdate bool) (groupRow, error) {
	if !isGlobalScope(workspaceID) {
		ws, err := s.ensureWorkspace(tx, workspaceID)
		if err != nil {
			return groupRow{}, err
		}
		workspaceID = ws.ID
	}
	q := tx
	if forUpdate {
		q = q.Clauses(clause.Locking{Strength: "UPDATE"})
	}
	var row groupRow
	if err := q.Where("id = ?", groupID).First(&row).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return groupRow{}, errno.New(http.StatusNotFound, "NOT_FOUND", "群聊不存在")
		}
		return groupRow{}, err
	}
	if !isGlobalScope(workspaceID) && row.WorkspaceID != workspaceID {
		return groupRow{}, errno.New(http.StatusNotFound, "NOT_FOUND", "群聊不存在")
	}
	return row, nil
}

func (s *PostgresStore) upsertGroupMemberRead(tx *gorm.DB, groupID, userID string, readSeq int64) (int64, error) {
	userID = strings.TrimSpace(userID)
	if groupID == "" || userID == "" {
		return readSeq, nil
	}
	if readSeq < 0 {
		readSeq = 0
	}
	var effective int64
	err := tx.Raw(
		`INSERT INTO group_member_reads (group_id, user_id, read_seq, updated_at)
		 VALUES (?, ?, ?, ?)
		 ON CONFLICT (group_id, user_id)
		 DO UPDATE SET
		     read_seq = GREATEST(group_member_reads.read_seq, EXCLUDED.read_seq),
		     updated_at = EXCLUDED.updated_at
		 RETURNING read_seq`,
		groupID, userID, readSeq, s.now(),
	).Scan(&effective).Error
	if err != nil {
		return 0, err
	}
	return effective, nil
}

func (s *PostgresStore) upsertGroupMemberPref(tx *gorm.DB, groupID, userID string, pinned, muted *bool) error {
	userID = strings.TrimSpace(userID)
	if groupID == "" || userID == "" || (pinned == nil && muted == nil) {
		return nil
	}
	now := s.now().UTC().Format(time.RFC3339Nano)
	initPinned := pinned != nil && *pinned
	initMuted := muted != nil && *muted
	switch {
	case pinned != nil && muted != nil:
		return tx.Exec(
			`INSERT INTO group_member_prefs (group_id, user_id, pinned, muted, updated_at)
			 VALUES (?, ?, ?, ?, ?)
			 ON CONFLICT (group_id, user_id)
			 DO UPDATE SET
			     pinned = EXCLUDED.pinned,
			     muted = EXCLUDED.muted,
			     updated_at = EXCLUDED.updated_at`,
			groupID, userID, initPinned, initMuted, now,
		).Error
	case pinned != nil:
		return tx.Exec(
			`INSERT INTO group_member_prefs (group_id, user_id, pinned, muted, updated_at)
			 VALUES (?, ?, ?, FALSE, ?)
			 ON CONFLICT (group_id, user_id)
			 DO UPDATE SET
			     pinned = EXCLUDED.pinned,
			     updated_at = EXCLUDED.updated_at`,
			groupID, userID, initPinned, now,
		).Error
	default:
		return tx.Exec(
			`INSERT INTO group_member_prefs (group_id, user_id, pinned, muted, updated_at)
			 VALUES (?, ?, FALSE, ?, ?)
			 ON CONFLICT (group_id, user_id)
			 DO UPDATE SET
			     muted = EXCLUDED.muted,
			     updated_at = EXCLUDED.updated_at`,
			groupID, userID, initMuted, now,
		).Error
	}
}

func (s *PostgresStore) legacyMaxReadSeqs(tx *gorm.DB, groupIDs []string, viewerID string) (map[string]int64, error) {
	out := make(map[string]int64, len(groupIDs))
	trimmedViewer := strings.TrimSpace(viewerID)
	if trimmedViewer == "" || len(groupIDs) == 0 {
		return out, nil
	}
	type groupMaxSeq struct {
		GroupID string `gorm:"column:group_id"`
		MaxSeq  int64  `gorm:"column:max_seq"`
	}
	var maxRows []groupMaxSeq
	viewerJSON := mustJSON([]string{trimmedViewer}, "[]")
	if err := tx.Table("messages").
		Select("group_id, MAX(seq) AS max_seq").
		Where(
			"group_id IN ? AND (read_by_ids_json @> CAST(? AS jsonb) OR sender_json->>'ID' = ? OR sender_json->>'id' = ?)",
			groupIDs, viewerJSON, trimmedViewer, trimmedViewer,
		).
		Group("group_id").
		Scan(&maxRows).Error; err != nil {
		return nil, err
	}
	for _, mr := range maxRows {
		out[mr.GroupID] = mr.MaxSeq
	}
	return out, nil
}

func (s *PostgresStore) hydrateGroups(tx *gorm.DB, rows []groupRow, viewerID string) ([]model.ChatGroup, error) {
	if len(rows) == 0 {
		return []model.ChatGroup{}, nil
	}
	idSet := make(map[string]struct{})
	memberIDLists := make([][]string, len(rows))
	snapshotMaps := make([]map[string]model.Sender, len(rows))
	allGroupIDs := make([]string, len(rows))
	nonEmptyGroupIDs := make([]string, 0, len(rows))
	for i, r := range rows {
		allGroupIDs[i] = r.ID
		if r.LastSeq > 0 {
			nonEmptyGroupIDs = append(nonEmptyGroupIDs, r.ID)
		}
		ids := unmarshalJSONSlice[string](r.MemberIDsJSON)
		snaps := unmarshalJSONSlice[model.Sender](r.MemberSnapshotsJSON)
		snapMap := make(map[string]model.Sender, len(snaps))
		for _, sn := range snaps {
			snapMap[sn.ID] = sn
		}
		if len(ids) == 0 && len(snaps) > 0 {
			ids = make([]string, len(snaps))
			for j, sn := range snaps {
				ids[j] = sn.ID
			}
		}
		memberIDLists[i] = ids
		snapshotMaps[i] = snapMap
		for _, id := range ids {
			idSet[id] = struct{}{}
		}
	}

	allIDs := make([]string, 0, len(idSet))
	for id := range idSet {
		allIDs = append(allIDs, id)
	}
	usersByID := make(map[string]userRow)
	agentsByID := make(map[string]agentRow)
	if len(allIDs) > 0 {
		var urows []userRow
		if err := tx.Where("id IN ?", allIDs).Find(&urows).Error; err != nil {
			return nil, err
		}
		for _, u := range urows {
			usersByID[u.ID] = u
		}
		var arows []agentRow
		if err := tx.Where("id IN ?", allIDs).Find(&arows).Error; err != nil {
			return nil, err
		}
		for _, a := range arows {
			agentsByID[a.ID] = a
		}
	}

	trimmedViewer := strings.TrimSpace(viewerID)
	prefsByGroup := make(map[string]groupMemberPrefRow)
	if trimmedViewer != "" && len(allGroupIDs) > 0 {
		var prefRows []groupMemberPrefRow
		if err := tx.Where("user_id = ? AND group_id IN ?", trimmedViewer, allGroupIDs).Find(&prefRows).Error; err != nil {
			return nil, err
		}
		for _, pr := range prefRows {
			prefsByGroup[pr.GroupID] = pr
		}
	}
	cursorByGroup := make(map[string]int64)
	fallbackByGroup := make(map[string]int64)
	if trimmedViewer != "" && len(nonEmptyGroupIDs) > 0 {
		var readRows []groupMemberReadRow
		if err := tx.Where("user_id = ? AND group_id IN ?", trimmedViewer, nonEmptyGroupIDs).Find(&readRows).Error; err != nil {
			return nil, err
		}
		for _, rr := range readRows {
			cursorByGroup[rr.GroupID] = rr.ReadSeq
		}
		missingGroupIDs := make([]string, 0, len(nonEmptyGroupIDs))
		for _, gid := range nonEmptyGroupIDs {
			if _, ok := cursorByGroup[gid]; !ok {
				missingGroupIDs = append(missingGroupIDs, gid)
			}
		}
		if len(missingGroupIDs) > 0 {
			var err error
			fallbackByGroup, err = s.legacyMaxReadSeqs(tx, missingGroupIDs, trimmedViewer)
			if err != nil {
				return nil, err
			}
		}
	}

	out := make([]model.ChatGroup, len(rows))
	for i, r := range rows {
		ids := memberIDLists[i]
		snapMap := snapshotMaps[i]
		members := make([]model.Sender, 0, len(ids))
		for _, id := range ids {
			if u, ok := usersByID[id]; ok {
				members = append(members, model.SenderFromHuman(u.toModel(u.ID == viewerID), viewerID))
			} else if a, ok := agentsByID[id]; ok {
				members = append(members, model.SenderFromAgent(a.toModel(nil)))
			} else if sn, ok := snapMap[id]; ok {
				if sn.Kind == "human" {
					sn.IsSelf = sn.ID == viewerID
				}
				members = append(members, sn)
			}
		}
		g := r.toModel(members)
		g.Pinned = false
		g.Muted = false
		if pr, ok := prefsByGroup[r.ID]; ok {
			g.Pinned = pr.Pinned
			g.Muted = pr.Muted
		}
		var viewerReadSeq int64
		switch {
		case r.LastSeq <= 0:
			viewerReadSeq = 0
		case trimmedViewer == "":
			viewerReadSeq = r.ReadSeq
		default:
			if cur, ok := cursorByGroup[r.ID]; ok {
				viewerReadSeq = cur
			} else {
				viewerReadSeq = fallbackByGroup[r.ID]
			}
		}
		if viewerReadSeq < 0 {
			viewerReadSeq = 0
		}
		if viewerReadSeq > r.LastSeq {
			viewerReadSeq = r.LastSeq
		}
		unread := r.LastSeq - viewerReadSeq
		if unread < 0 {
			unread = 0
		}
		g.ReadSeq = viewerReadSeq
		g.UnreadCount = int32(unread)
		applyDirectGroupDisplayName(&g, trimmedViewer)
		out[i] = g
	}
	return out, nil
}

func (s *PostgresStore) hydrateGroup(tx *gorm.DB, row groupRow, viewerID string) (model.ChatGroup, error) {
	list, err := s.hydrateGroups(tx, []groupRow{row}, viewerID)
	if err != nil {
		return model.ChatGroup{}, err
	}
	return list[0], nil
}

func appendMemberToGroupRow(row *groupRow, sender model.Sender) bool {
	ids := unmarshalJSONSlice[string](row.MemberIDsJSON)
	if slices.Contains(ids, sender.ID) {
		return false
	}
	ids = append(ids, sender.ID)
	snaps := unmarshalJSONSlice[model.Sender](row.MemberSnapshotsJSON)
	snaps = append(snaps, sender)
	row.MemberIDsJSON = mustJSON(ids, "[]")
	row.MemberSnapshotsJSON = mustJSON(snaps, "[]")
	return true
}

func removeMemberFromGroupRow(row *groupRow, memberID string) {
	removeMembersFromGroupRow(row, map[string]bool{memberID: true})
}

func removeMembersFromGroupRow(row *groupRow, removeIDs map[string]bool) bool {
	ids := unmarshalJSONSlice[string](row.MemberIDsJSON)
	changed := false
	nextIDs := make([]string, 0, len(ids))
	for _, id := range ids {
		if removeIDs[id] {
			changed = true
			continue
		}
		nextIDs = append(nextIDs, id)
	}
	snaps := unmarshalJSONSlice[model.Sender](row.MemberSnapshotsJSON)
	nextSnaps := make([]model.Sender, 0, len(snaps))
	for _, sn := range snaps {
		if removeIDs[sn.ID] {
			changed = true
			continue
		}
		nextSnaps = append(nextSnaps, sn)
	}
	if !changed {
		return false
	}
	row.MemberIDsJSON = mustJSON(nextIDs, "[]")
	row.MemberSnapshotsJSON = mustJSON(nextSnaps, "[]")
	return true
}

// ============================================================================
// Workspaces
// ============================================================================

func (s *PostgresStore) ListWorkspaces(ctx context.Context, actorID string) ([]model.Workspace, error) {
	tx := s.db.WithContext(ctx)
	wsIDs, err := s.userWorkspaceIDs(tx, actorID)
	if err != nil {
		return nil, err
	}
	if len(wsIDs) == 0 {
		return []model.Workspace{}, nil
	}
	var rows []workspaceRow
	if err := tx.Where("id IN ?", wsIDs).Order("created_at ASC, id ASC").Find(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]model.Workspace, len(rows))
	for i, r := range rows {
		out[i] = r.toModel()
	}
	return out, nil
}

func (s *PostgresStore) IsWorkspaceMember(ctx context.Context, workspaceID, userID string) (bool, error) {
	tx := s.db.WithContext(ctx)
	ws, err := s.ensureWorkspace(tx, workspaceID)
	if err != nil {
		return false, err
	}
	var count int64
	if err := tx.Model(&workspaceMemberRow{}).Where("workspace_id = ? AND user_id = ?", ws.ID, userID).Count(&count).Error; err != nil {
		return false, err
	}
	return count > 0, nil
}

func (s *PostgresStore) CreateWorkspace(ctx context.Context, actorID, name, description, issuePrefix string) (model.Workspace, error) {
	var created model.Workspace
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		user, err := s.ensureUser(tx, actorID)
		if err != nil {
			return err
		}
		id := "ws-" + shortID()
		slug := strings.ToLower(strings.ReplaceAll(strings.TrimSpace(name), " ", "-"))
		if slug == "" {
			slug = id
		}
		now := nowISO()
		ws := workspaceRow{
			ID:          id,
			Name:        name,
			Slug:        slug,
			Description: description,
			IssuePrefix: issuePrefix,
			Kind:        "team",
			IssueSeq:    0,
			CreatedAt:   now,
		}
		if err := tx.Create(&ws).Error; err != nil {
			return err
		}
		member := workspaceMemberRow{
			ID:          "wm-" + shortID(),
			WorkspaceID: id,
			UserID:      user.ID,
			Name:        user.Name,
			Avatar:      user.Avatar,
			Role:        "owner",
			CreatedAt:   now,
		}
		if err := tx.Create(&member).Error; err != nil {
			return err
		}
		for _, st := range defaultStatusesForWorkspace(id) {
			srow := issueStatusRowFromModel(st)
			if err := tx.Create(&srow).Error; err != nil {
				return err
			}
		}
		for _, sk := range defaultWorkspaceSkills(id) {
			krow := workspaceSkillRowFromModel(id, sk)
			if err := tx.Create(&krow).Error; err != nil {
				return err
			}
		}
		created = ws.toModel()
		return nil
	})
	return created, err
}

func (s *PostgresStore) UpdateWorkspace(ctx context.Context, workspaceID string, patch UpdateWorkspacePatch) (model.Workspace, error) {
	var updated model.Workspace
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		ws, err := s.ensureWorkspace(tx, workspaceID)
		if err != nil {
			return err
		}
		if patch.Name != nil {
			ws.Name = *patch.Name
		}
		if patch.Description != nil {
			ws.Description = *patch.Description
		}
		if patch.IssuePrefix != nil {
			ws.IssuePrefix = *patch.IssuePrefix
		}
		if err := tx.Save(&ws).Error; err != nil {
			return err
		}
		updated = ws.toModel()
		return nil
	})
	return updated, err
}

func (s *PostgresStore) ListWorkspaceMembers(ctx context.Context, workspaceID string) ([]model.WorkspaceMember, error) {
	tx := s.db.WithContext(ctx)
	ws, err := s.ensureWorkspace(tx, workspaceID)
	if err != nil {
		return nil, err
	}
	var rows []workspaceMemberRow
	if err := tx.Where("workspace_id = ?", ws.ID).Order("created_at ASC, id ASC").Find(&rows).Error; err != nil {
		return nil, err
	}
	userIDs := make([]string, len(rows))
	for i, r := range rows {
		userIDs[i] = r.UserID
	}
	usersByID := make(map[string]userRow)
	if len(userIDs) > 0 {
		var urows []userRow
		if err := tx.Where("id IN ?", userIDs).Find(&urows).Error; err != nil {
			return nil, err
		}
		for _, u := range urows {
			usersByID[u.ID] = u
		}
	}
	out := make([]model.WorkspaceMember, len(rows))
	for i, r := range rows {
		m := r.toModel()
		if u, ok := usersByID[m.UserID]; ok {
			m.Name = u.Name
			m.Avatar = u.Avatar
		}
		out[i] = m
	}
	return out, nil
}

func (s *PostgresStore) CreateWorkspaceInvite(ctx context.Context, workspaceID string) (model.WorkspaceInvite, error) {
	tx := s.db.WithContext(ctx)
	ws, err := s.ensureWorkspace(tx, workspaceID)
	if err != nil {
		return model.WorkspaceInvite{}, err
	}
	if ws.Kind == "personal" {
		return model.WorkspaceInvite{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "个人空间不支持生成邀请链接")
	}
	expiresAt := s.now().UTC().Add(24 * time.Hour).Format(time.RFC3339)
	for range inviteCodeMaxRetries {
		code, err := generateWorkspaceInviteCode()
		if err != nil {
			return model.WorkspaceInvite{}, errno.New(http.StatusInternalServerError, "INTERNAL_SERVER_ERROR", "生成空间邀请码失败，请重试")
		}
		inv := workspaceInviteRow{
			Code:        code,
			WorkspaceID: ws.ID,
			ExpiresAt:   expiresAt,
		}
		res := tx.Clauses(clause.OnConflict{
			Columns:   []clause.Column{{Name: "code"}},
			DoNothing: true,
		}).Create(&inv)
		if res.Error != nil {
			return model.WorkspaceInvite{}, res.Error
		}
		if res.RowsAffected > 0 {
			return inv.toModel(), nil
		}
	}
	return model.WorkspaceInvite{}, errno.New(http.StatusInternalServerError, "INTERNAL_SERVER_ERROR", "生成空间邀请码失败，请重试")
}

func (s *PostgresStore) JoinWorkspace(ctx context.Context, actorID, code string) (model.Workspace, model.WorkspaceMember, error) {
	var outWS model.Workspace
	var outMember model.WorkspaceMember
	normalized := strings.ToUpper(strings.TrimSpace(code))
	if err := validateCodeLength(normalized, "邀请码长度超出限制"); err != nil {
		return model.Workspace{}, model.WorkspaceMember{}, err
	}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var inv workspaceInviteRow
		if err := tx.Where("code = ?", normalized).First(&inv).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return errno.New(http.StatusNotFound, "NOT_FOUND", "邀请码无效或已过期")
			}
			return err
		}
		if isInviteExpired(inv.ExpiresAt, s.now()) {
			return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "邀请码已过期")
		}
		ws, err := s.ensureWorkspace(tx, inv.WorkspaceID)
		if err != nil {
			return err
		}
		if ws.Kind == "personal" {
			return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "个人空间不支持通过邀请链接加入")
		}
		user, err := s.ensureUser(tx, actorID)
		if err != nil {
			return err
		}
		var existing workspaceMemberRow
		err = tx.Where("workspace_id = ? AND user_id = ?", ws.ID, user.ID).First(&existing).Error
		if err == nil {
			outWS = ws.toModel()
			outMember = existing.toModel()
			return nil
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		member := workspaceMemberRow{
			ID:          "wm-" + shortID(),
			WorkspaceID: ws.ID,
			UserID:      user.ID,
			Name:        user.Name,
			Avatar:      user.Avatar,
			Role:        "member",
			CreatedAt:   nowISO(),
		}
		res := tx.Clauses(clause.OnConflict{
			Columns:   []clause.Column{{Name: "workspace_id"}, {Name: "user_id"}},
			DoNothing: true,
		}).Create(&member)
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 0 {
			if err := tx.Where("workspace_id = ? AND user_id = ?", ws.ID, user.ID).First(&existing).Error; err != nil {
				return err
			}
			outWS = ws.toModel()
			outMember = existing.toModel()
			return nil
		}
		outWS = ws.toModel()
		outMember = member.toModel()
		return nil
	})
	return outWS, outMember, err
}

func RemoveWorkspaceMemberWithDB(ctx context.Context, db *gorm.DB, workspaceID, actorID, targetUserID string) ([]string, error) {
	if db == nil {
		return nil, errno.New(http.StatusInternalServerError, "INTERNAL_SERVER_ERROR", "数据库未初始化")
	}

	wsID := strings.TrimSpace(workspaceID)
	actorID = strings.TrimSpace(actorID)
	targetUserID = strings.TrimSpace(targetUserID)

	unmountedAgentIDs := []string{}
	err := db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var ws workspaceRow
		if err := tx.Where("id = ?", wsID).First(&ws).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return errno.New(http.StatusNotFound, "NOT_FOUND", "工作空间不存在")
			}
			return err
		}
		if ws.Kind == "personal" {
			return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "个人空间不支持移出成员")
		}

		userIDs := []string{actorID}
		if targetUserID != actorID {
			userIDs = append(userIDs, targetUserID)
		}
		var memberRows []workspaceMemberRow
		if err := tx.Where("workspace_id = ? AND user_id IN ?", ws.ID, userIDs).Find(&memberRows).Error; err != nil {
			return err
		}
		var actorMember, targetMember *model.WorkspaceMember
		for _, r := range memberRows {
			m := r.toModel()
			if m.UserID == actorID {
				mc := m
				actorMember = &mc
			}
			if m.UserID == targetUserID {
				mc := m
				targetMember = &mc
			}
		}

		if err := validateRemoveWorkspaceMember(ws.Kind, actorID, targetUserID, actorMember, targetMember); err != nil {
			return err
		}

		if err := tx.Where("workspace_id = ? AND user_id = ?", ws.ID, targetUserID).Delete(&workspaceMemberRow{}).Error; err != nil {
			return err
		}

		var agentIDs []string
		if err := tx.Table("workspace_agent_bindings").
			Select("workspace_agent_bindings.agent_id").
			Joins("INNER JOIN agents ON agents.id = workspace_agent_bindings.agent_id").
			Where("workspace_agent_bindings.workspace_id = ? AND agents.owner_id = ?", ws.ID, targetUserID).
			Order("workspace_agent_bindings.agent_id ASC").
			Pluck("workspace_agent_bindings.agent_id", &agentIDs).Error; err != nil {
			return err
		}
		if len(agentIDs) > 0 {
			if err := tx.Where("workspace_id = ? AND agent_id IN ?", ws.ID, agentIDs).
				Delete(&workspaceAgentBindingRow{}).Error; err != nil {
				return err
			}
			slices.Sort(agentIDs)
			unmountedAgentIDs = agentIDs
		}

		removeIDs := make(map[string]bool, 1+len(unmountedAgentIDs))
		removeIDs[targetUserID] = true
		for _, id := range unmountedAgentIDs {
			removeIDs[id] = true
		}
		var groupRows []groupRow
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			Where("workspace_id = ?", ws.ID).
			Find(&groupRows).Error; err != nil {
			return err
		}
		now := nowISO()
		groupIDs := make([]string, 0, len(groupRows))
		for i := range groupRows {
			groupIDs = append(groupIDs, groupRows[i].ID)
			if removeMembersFromGroupRow(&groupRows[i], removeIDs) {
				groupRows[i].UpdatedAt = now
				if err := tx.Save(&groupRows[i]).Error; err != nil {
					return err
				}
			}
		}
		if len(groupIDs) > 0 && tx.Migrator().HasTable("group_invites") {
			revokedAt := time.Now().UTC().Format(time.RFC3339)
			if err := tx.Model(&groupInviteRow{}).
				Where("group_id IN ? AND created_by = ? AND revoked_at = ''", groupIDs, targetUserID).
				Update("revoked_at", revokedAt).Error; err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return unmountedAgentIDs, nil
}

func (s *PostgresStore) RemoveWorkspaceMember(ctx context.Context, workspaceID, actorID, targetUserID string) ([]string, error) {
	return RemoveWorkspaceMemberWithDB(ctx, s.db, workspaceID, actorID, targetUserID)
}

// ============================================================================
// User & Settings
// ============================================================================

func (s *PostgresStore) GetUser(ctx context.Context, userID string) (model.HumanSender, error) {
	u, err := s.ensureUser(s.db.WithContext(ctx), userID)
	if err != nil {
		return model.HumanSender{}, err
	}
	return u.toModel(true), nil
}

func (s *PostgresStore) UpdateUserProfile(ctx context.Context, userID string, patch UpdateUserProfilePatch) (model.HumanSender, error) {
	var out model.HumanSender
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		u, err := s.ensureUser(tx, userID)
		if err != nil {
			return err
		}
		if patch.Name != nil {
			u.Name = *patch.Name
		}
		if patch.Avatar != nil {
			u.Avatar = *patch.Avatar
		}
		if patch.Intro != nil {
			u.Intro = *patch.Intro
		}
		if patch.AcceptFriendRequests != nil {
			u.AcceptFriendRequests = *patch.AcceptFriendRequests
		}
		if err := tx.Save(&u).Error; err != nil {
			return err
		}
		out = u.toModel(true)
		return nil
	})
	return out, err
}

func (s *PostgresStore) GetUserSettings(ctx context.Context, userID string) (model.UserSettings, error) {
	u, err := s.ensureUser(s.db.WithContext(ctx), userID)
	if err != nil {
		return model.UserSettings{}, err
	}
	return u.settings(), nil
}

func (s *PostgresStore) UpdateUserSettings(ctx context.Context, userID string, patch UpdateUserSettingsPatch) (model.UserSettings, error) {
	var out model.UserSettings
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		u, err := s.ensureUser(tx, userID)
		if err != nil {
			return err
		}
		st := u.settings()
		if patch.NotificationsEnabled != nil {
			st.NotificationsEnabled = *patch.NotificationsEnabled
		}
		if patch.SoundEnabled != nil {
			st.SoundEnabled = *patch.SoundEnabled
		}
		if patch.VoiceDictationEnabled != nil {
			st.VoiceDictationEnabled = *patch.VoiceDictationEnabled
		}
		if patch.Density != nil {
			st.Density = *patch.Density
		}
		if patch.Theme != nil {
			st.Theme = *patch.Theme
		}
		if patch.AvatarTheme != nil {
			st.AvatarTheme = *patch.AvatarTheme
		}
		if patch.LocalAgentFallbackConsent != nil {
			st.LocalAgentFallbackConsent = *patch.LocalAgentFallbackConsent
		}
		if patch.Locale != nil {
			st.Locale = *patch.Locale
		}
		if patch.ExpandLongMessages != nil {
			st.ExpandLongMessages = *patch.ExpandLongMessages
		}
		u.SettingsJSON = mustJSON(st, "{}")
		if err := tx.Save(&u).Error; err != nil {
			return err
		}
		out = st
		return nil
	})
	return out, err
}

// ============================================================================
// Groups
// ============================================================================

func (s *PostgresStore) ListGroups(ctx context.Context, workspaceID, viewerID string) ([]model.ChatGroup, error) {
	tx := s.db.WithContext(ctx)
	trimmedViewer := strings.TrimSpace(viewerID)
	var rows []groupRow
	if isGlobalScope(workspaceID) {
		wsIDs, err := s.userWorkspaceIDs(tx, trimmedViewer)
		if err != nil {
			return nil, err
		}
		if trimmedViewer == "" {
			if len(wsIDs) == 0 {
				return []model.ChatGroup{}, nil
			}
			if err := tx.Where("workspace_id IN ?", wsIDs).Find(&rows).Error; err != nil {
				return nil, err
			}
		} else {
			viewerJSON := mustJSON([]string{trimmedViewer}, "[]")
			if len(wsIDs) == 0 {
				if err := tx.Where("member_ids_json @> CAST(? AS jsonb)", viewerJSON).Find(&rows).Error; err != nil {
					return nil, err
				}
			} else {
				if err := tx.Where(
					"(workspace_id IN ? AND is_direct = FALSE AND LOWER(visibility) <> 'private') OR member_ids_json @> CAST(? AS jsonb)",
					wsIDs, viewerJSON,
				).Find(&rows).Error; err != nil {
					return nil, err
				}
			}
		}
	} else {
		ws, err := s.ensureWorkspace(tx, workspaceID)
		if err != nil {
			return nil, err
		}
		if trimmedViewer == "" {
			if err := tx.Where("workspace_id = ?", ws.ID).Find(&rows).Error; err != nil {
				return nil, err
			}
		} else {
			viewerJSON := mustJSON([]string{trimmedViewer}, "[]")
			wsMember, err := s.isWorkspaceMemberTx(tx, ws.ID, trimmedViewer)
			if err != nil {
				return nil, err
			}
			if wsMember {
				if err := tx.Where(
					"workspace_id = ? AND ((is_direct = FALSE AND LOWER(visibility) <> 'private') OR member_ids_json @> CAST(? AS jsonb))",
					ws.ID, viewerJSON,
				).Find(&rows).Error; err != nil {
					return nil, err
				}
			} else {
				if err := tx.Where(
					"workspace_id = ? AND member_ids_json @> CAST(? AS jsonb)",
					ws.ID, viewerJSON,
				).Find(&rows).Error; err != nil {
					return nil, err
				}
			}
		}
	}
	out, err := s.hydrateGroups(tx, rows, viewerID)
	if err != nil {
		return nil, err
	}
	sortGroupsByUpdatedAtDesc(out)
	return out, nil
}

func (s *PostgresStore) GetGroup(ctx context.Context, workspaceID, groupID, viewerID string) (model.ChatGroup, error) {
	tx := s.db.WithContext(ctx)
	row, err := s.resolveGroup(tx, workspaceID, groupID, false)
	if err != nil {
		return model.ChatGroup{}, err
	}
	if err := s.requireGroupAccessTx(tx, row, viewerID, groupAccessRead); err != nil {
		return model.ChatGroup{}, err
	}
	return s.hydrateGroup(tx, row, viewerID)
}

func (s *PostgresStore) CreateGroup(ctx context.Context, in CreateGroupInput) (model.ChatGroup, error) {
	var out model.ChatGroup
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		ws, err := s.ensureWorkspace(tx, in.WorkspaceID)
		if err != nil {
			return err
		}
		if err := s.requireWorkspaceMemberTx(tx, ws.ID, in.ActorID); err != nil {
			return err
		}
		actor, err := s.ensureUser(tx, in.ActorID)
		if err != nil {
			return err
		}
		seen := map[string]bool{actor.ID: true}
		members := []model.Sender{model.SenderFromHuman(actor.toModel(true), actor.ID)}
		for _, id := range append(slices.Clone(in.MemberIDs), in.AgentIDs...) {
			if id == "" || seen[id] {
				continue
			}
			sender, ok, err := s.resolveSender(tx, id, actor.ID)
			if err != nil {
				return err
			}
			if ok {
				seen[id] = true
				members = append(members, sender)
			}
		}
		if in.IsDirect && len(members) == 2 {
			peerID := members[1].ID
			pairKey := directChatPairKey(actor.ID, peerID)
			if err := tx.Exec("SELECT pg_advisory_xact_lock(hashtext(?))", pairKey).Error; err != nil {
				return err
			}
			pairJSON := mustJSON([]string{actor.ID, peerID}, "[]")
			var existing groupRow
			err := tx.Where(
				"issue_id = '' AND jsonb_typeof(member_ids_json) = 'array' AND jsonb_array_length(member_ids_json) = 2 AND member_ids_json @> CAST(? AS jsonb)",
				pairJSON,
			).Order("is_direct DESC, updated_at DESC, id ASC").Take(&existing).Error
			if err == nil {
				out, err = s.hydrateGroup(tx, existing, actor.ID)
				return err
			}
			if !errors.Is(err, gorm.ErrRecordNotFound) {
				return err
			}
		}
		now := nowISO()
		collab := in.Collab
		if collab == nil {
			collab = &model.GroupCollabConfig{Mode: "none"}
		}
		g := model.ChatGroup{
			ID:          "grp-" + shortID(),
			WorkspaceID: ws.ID,
			Name:        in.Name,
			Topic:       in.Topic,
			Category:    in.Category,
			Members:     members,
			Visibility:  "private",
			CreatedAt:   now,
			OwnerID:     actor.ID,
			IsDirect:    in.IsDirect,
			Collab:      collab,
			UpdatedAt:   now,
		}
		row := groupRowFromModel(g)
		if err := tx.Create(&row).Error; err != nil {
			return err
		}
		out, err = s.hydrateGroup(tx, row, actor.ID)
		return err
	})
	return out, err
}

func (s *PostgresStore) UpdateGroup(ctx context.Context, workspaceID, groupID, viewerID string, patch UpdateGroupPatch) (model.ChatGroup, error) {
	var out model.ChatGroup
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		row, err := s.resolveGroup(tx, workspaceID, groupID, true)
		if err != nil {
			return err
		}
		if err := s.requireGroupAccessTx(tx, row, viewerID, groupAccessMember); err != nil {
			return err
		}
		sharedChanged := false
		if patch.Name != nil {
			row.Name = *patch.Name
			sharedChanged = true
		}
		if patch.Topic != nil {
			row.Topic = *patch.Topic
			sharedChanged = true
		}
		if patch.Rules != nil {
			row.Rules = *patch.Rules
			sharedChanged = true
		}
		if patch.Category != nil {
			row.Category = *patch.Category
			sharedChanged = true
		}
		if patch.Visibility != nil {
			row.Visibility = *patch.Visibility
			sharedChanged = true
		}
		if patch.JoinEmails != nil {
			row.JoinEmails = *patch.JoinEmails
			sharedChanged = true
		}
		if patch.Collab != nil {
			raw := mustJSON(patch.Collab, "{}")
			row.CollabJSON = &raw
			sharedChanged = true
		}
		if patch.Pinned != nil || patch.Muted != nil {
			if actorID := strings.TrimSpace(viewerID); actorID != "" {
				if err := s.upsertGroupMemberPref(tx, row.ID, actorID, patch.Pinned, patch.Muted); err != nil {
					return err
				}
			}
		}
		if sharedChanged {
			row.UpdatedAt = nowISO()
			if err := tx.Save(&row).Error; err != nil {
				return err
			}
		}
		out, err = s.hydrateGroup(tx, row, viewerID)
		return err
	})
	return out, err
}

func (s *PostgresStore) AddGroupMember(ctx context.Context, workspaceID, groupID, memberID, viewerID string) (model.ChatGroup, error) {
	var out model.ChatGroup
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		row, err := s.resolveGroup(tx, workspaceID, groupID, true)
		if err != nil {
			return err
		}
		if err := s.requireGroupAccessTx(tx, row, viewerID, groupAccessMember); err != nil {
			return err
		}
		sender, ok, err := s.resolveSender(tx, memberID, viewerID)
		if err != nil {
			return err
		}
		if !ok {
			return errno.New(http.StatusNotFound, "NOT_FOUND", "成员不存在")
		}
		if appendMemberToGroupRow(&row, sender) {
			row.UpdatedAt = nowISO()
			if err := tx.Save(&row).Error; err != nil {
				return err
			}
		}
		out, err = s.hydrateGroup(tx, row, viewerID)
		return err
	})
	return out, err
}

func (s *PostgresStore) RemoveGroupMember(ctx context.Context, workspaceID, groupID, memberID, viewerID string) (model.ChatGroup, error) {
	var out model.ChatGroup
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		row, err := s.resolveGroup(tx, workspaceID, groupID, true)
		if err != nil {
			return err
		}
		if err := s.canRemoveGroupMemberTx(tx, row, memberID, viewerID); err != nil {
			return err
		}
		removeMemberFromGroupRow(&row, memberID)
		row.UpdatedAt = nowISO()
		if err := tx.Save(&row).Error; err != nil {
			return err
		}
		out, err = s.hydrateGroup(tx, row, viewerID)
		return err
	})
	return out, err
}

func deleteGroupCascadeTx(tx *gorm.DB, groupID string) error {
	if err := tx.Where("group_id = ?", groupID).Delete(&messageRow{}).Error; err != nil {
		return err
	}
	if err := tx.Where("group_id = ?", groupID).Delete(&groupMemberReadRow{}).Error; err != nil {
		return err
	}
	if err := tx.Where("group_id = ?", groupID).Delete(&groupMemberPrefRow{}).Error; err != nil {
		return err
	}
	if err := tx.Where("group_id = ?", groupID).Delete(&knowledgeFileRow{}).Error; err != nil {
		return err
	}
	if tx.Migrator().HasTable("group_invites") {
		if err := tx.Where("group_id = ?", groupID).Delete(&groupInviteRow{}).Error; err != nil {
			return err
		}
	}
	if tx.Migrator().HasTable("scheduled_jobs") {
		if err := tx.Exec("DELETE FROM scheduled_jobs WHERE group_id = ?", groupID).Error; err != nil {
			return err
		}
	}
	if tx.Migrator().HasTable("agent_checkin_cursors") {
		if err := tx.Exec("DELETE FROM agent_checkin_cursors WHERE group_id = ?", groupID).Error; err != nil {
			return err
		}
	}
	if tx.Migrator().HasTable("issue_workdirs") {
		if err := tx.Exec("DELETE FROM issue_workdirs WHERE group_id = ?", groupID).Error; err != nil {
			return err
		}
	}
	return tx.Where("id = ?", groupID).Delete(&groupRow{}).Error
}

func (s *PostgresStore) DissolveGroup(ctx context.Context, workspaceID, groupID, actorID string) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		row, err := s.resolveGroup(tx, workspaceID, groupID, true)
		if err != nil {
			return err
		}
		if err := s.requireGroupAccessTx(tx, row, actorID, groupAccessOwner); err != nil {
			return err
		}
		return deleteGroupCascadeTx(tx, row.ID)
	})
}

func (s *PostgresStore) appendReaderToMessages(tx *gorm.DB, groupID string, maxSeq int64, readerID string) error {
	readerID = strings.TrimSpace(readerID)
	if readerID == "" || maxSeq <= 0 {
		return nil
	}
	readerJSON := mustJSON([]string{readerID}, "[]")
	return tx.Exec(
		`UPDATE messages
		 SET read_by_ids_json = read_by_ids_json || CAST(? AS jsonb)
		 WHERE group_id = ? AND seq <= ? AND NOT (read_by_ids_json @> CAST(? AS jsonb))`,
		readerJSON, groupID, maxSeq, readerJSON,
	).Error
}

func (s *PostgresStore) MarkGroupRead(ctx context.Context, workspaceID, groupID, viewerID string, readSeq int64) (model.ChatGroup, error) {
	var out model.ChatGroup
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		row, err := s.resolveGroup(tx, workspaceID, groupID, true)
		if err != nil {
			return err
		}
		if err := s.requireGroupAccessTx(tx, row, viewerID, groupAccessRead); err != nil {
			return err
		}
		clampedReadSeq := readSeq
		if clampedReadSeq < 0 {
			clampedReadSeq = 0
		}
		if clampedReadSeq > row.LastSeq {
			clampedReadSeq = row.LastSeq
		}
		if readerID := strings.TrimSpace(viewerID); readerID != "" {
			var existingCount int64
			if err := tx.Model(&groupMemberReadRow{}).
				Where("group_id = ? AND user_id = ?", row.ID, readerID).
				Count(&existingCount).Error; err != nil {
				return err
			}
			targetReadSeq := clampedReadSeq
			if existingCount == 0 {
				legacyMap, err := s.legacyMaxReadSeqs(tx, []string{row.ID}, readerID)
				if err != nil {
					return err
				}
				legacyMax := legacyMap[row.ID]
				if legacyMax > row.LastSeq {
					legacyMax = row.LastSeq
				}
				if legacyMax > targetReadSeq {
					targetReadSeq = legacyMax
				}
			}
			effectiveReadSeq, err := s.upsertGroupMemberRead(tx, row.ID, readerID, targetReadSeq)
			if err != nil {
				return err
			}
			if effectiveReadSeq > row.LastSeq {
				effectiveReadSeq = row.LastSeq
			}
			if err := s.appendReaderToMessages(tx, row.ID, effectiveReadSeq, readerID); err != nil {
				return err
			}
		} else {
			if clampedReadSeq > row.ReadSeq {
				row.ReadSeq = clampedReadSeq
			}
			if row.ReadSeq > row.LastSeq {
				row.ReadSeq = row.LastSeq
			}
			unread := row.LastSeq - row.ReadSeq
			if unread < 0 {
				unread = 0
			}
			row.UnreadCount = int32(unread)
			if err := tx.Save(&row).Error; err != nil {
				return err
			}
		}
		out, err = s.hydrateGroup(tx, row, viewerID)
		return err
	})
	return out, err
}

// ============================================================================
// Messages
// ============================================================================

func (s *PostgresStore) ListMessages(ctx context.Context, workspaceID, groupID, viewerID string) ([]model.ChatMessage, error) {
	tx := s.db.WithContext(ctx)
	row, err := s.resolveGroup(tx, workspaceID, groupID, false)
	if err != nil {
		return nil, err
	}
	if err := s.requireGroupAccessTx(tx, row, viewerID, groupAccessRead); err != nil {
		return nil, err
	}
	var rows []messageRow
	if err := tx.Where("group_id = ?", groupID).Order("seq ASC").Find(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]model.ChatMessage, len(rows))
	for i, r := range rows {
		out[i] = r.toModel(viewerID)
	}
	return out, nil
}

func (s *PostgresStore) SendMessage(ctx context.Context, in SendMessageInput) (model.ChatMessage, error) {
	var out model.ChatMessage
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		grp, err := s.resolveGroup(tx, in.WorkspaceID, in.GroupID, true)
		if err != nil {
			return err
		}
		if err := s.requireGroupAccessTx(tx, grp, in.ActorID, groupAccessMember); err != nil {
			return err
		}
		if in.OpKey != "" {
			var existing messageRow
			err := tx.Where("group_id = ? AND op_key = ?", grp.ID, in.OpKey).First(&existing).Error
			if err == nil {
				out = existing.toModel(in.ActorID)
				out.Deduplicated = true
				return nil
			}
			if !errors.Is(err, gorm.ErrRecordNotFound) {
				return err
			}
		}
		actor, err := s.ensureUser(tx, in.ActorID)
		if err != nil {
			return err
		}
		sender := model.SenderFromHuman(actor.toModel(true), actor.ID)
		nextSeq := grp.LastSeq + 1
		now := nowISO()
		opKey := in.OpKey
		if opKey == "" {
			opKey = "op-" + shortID()
		}
		kind := "message"
		msgText := in.Text
		previewText := previewOf(sender.Name, in.Text)
		if strings.HasPrefix(opKey, ContextResetOpKeyPrefix) {
			kind = "system"
			msgText = fmt.Sprintf("%s 开启了新会话，以上上下文已清空", sender.Name)
			previewText = fmt.Sprintf("%s 开启了新会话", sender.Name)
		}
		msg := model.ChatMessage{
			ID:          "msg-" + shortID(),
			GroupID:     grp.ID,
			Seq:         nextSeq,
			OpKey:       opKey,
			Kind:        kind,
			Sender:      sender,
			Text:        msgText,
			Attachments: slices.Clone(in.Attachments),
			ReplyToSeq:  in.ReplyToSeq,
			ReadByIDs:   []string{actor.ID},
			CreatedAt:   now,
			Status:      "sent",
		}
		if actor.ID != "" && nextSeq > 1 {
			if err := s.appendReaderToMessages(tx, grp.ID, nextSeq-1, actor.ID); err != nil {
				return err
			}
		}
		mrow := messageRowFromModel(grp.WorkspaceID, msg)
		if err := tx.Create(&mrow).Error; err != nil {
			return err
		}
		if _, err := s.upsertGroupMemberRead(tx, grp.ID, actor.ID, nextSeq); err != nil {
			return err
		}
		grp.LastSeq = nextSeq
		grp.LastMessagePreview = previewText
		grp.UpdatedAt = now
		if err := tx.Save(&grp).Error; err != nil {
			return err
		}
		out = cloneMessage(msg, in.ActorID)
		return nil
	})
	return out, err
}

func (s *PostgresStore) CreateStreamingMessage(ctx context.Context, workspaceID, groupID, senderID, viewerID string, replyToSeq *int64) (model.ChatMessage, error) {
	var out model.ChatMessage
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		grp, err := s.resolveGroup(tx, workspaceID, groupID, true)
		if err != nil {
			return err
		}
		if err := s.requireGroupAccessTx(tx, grp, viewerID, groupAccessMember); err != nil {
			return err
		}
		sender, ok, err := s.resolveSender(tx, senderID, viewerID)
		if err != nil {
			return err
		}
		if !ok {
			return errno.New(http.StatusNotFound, "NOT_FOUND", "发送者不存在")
		}
		nextSeq := grp.LastSeq + 1
		now := nowISO()
		readByIDs, _ := appendReadByID(nil, sender.ID)
		msg := model.ChatMessage{
			ID:         "msg-" + shortID(),
			GroupID:    grp.ID,
			Seq:        nextSeq,
			OpKey:      "stream-" + shortID(),
			Kind:       "message",
			Sender:     sender,
			ReplyToSeq: replyToSeq,
			ReadByIDs:  readByIDs,
			CreatedAt:  now,
			Status:     "streaming",
		}
		if !skipSenderRead(ctx) && sender.ID != "" && nextSeq > 1 {
			if err := s.appendReaderToMessages(tx, grp.ID, nextSeq-1, sender.ID); err != nil {
				return err
			}
		}
		mrow := messageRowFromModel(grp.WorkspaceID, msg)
		if err := tx.Create(&mrow).Error; err != nil {
			return err
		}
		grp.LastSeq = nextSeq
		grp.UpdatedAt = now
		if err := tx.Save(&grp).Error; err != nil {
			return err
		}
		out = cloneMessage(msg, viewerID)
		return nil
	})
	return out, err
}

func (s *PostgresStore) FinalizeStreamingMessage(ctx context.Context, in FinalizeStreamingInput, viewerID string) (model.ChatMessage, error) {
	var out model.ChatMessage
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		grp, err := s.resolveGroup(tx, in.WorkspaceID, in.GroupID, true)
		if err != nil {
			return err
		}
		if err := s.requireGroupAccessTx(tx, grp, viewerID, groupAccessMember); err != nil {
			return err
		}
		var mrow messageRow
		if err := tx.Where("id = ? AND group_id = ?", in.MessageID, grp.ID).First(&mrow).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return errno.New(http.StatusNotFound, "NOT_FOUND", "消息不存在")
			}
			return err
		}
		mrow.Text = in.Text
		mrow.Reasoning = in.Reasoning
		mrow.Summary = in.Summary
		mrow.PartsJSON = mustJSON(in.Parts, "[]")
		mrow.Status = in.Status
		if err := tx.Save(&mrow).Error; err != nil {
			return err
		}
		msg := mrow.toModel(viewerID)
		if in.Text != "" {
			grp.LastMessagePreview = previewOf(msg.Sender.Name, in.Text)
		}
		grp.UpdatedAt = nowISO()
		if err := tx.Save(&grp).Error; err != nil {
			return err
		}
		out = msg
		return nil
	})
	return out, err
}

func (s *PostgresStore) RecallMessage(ctx context.Context, workspaceID, groupID, actorID string, seq int64) (model.ChatMessage, error) {
	var out model.ChatMessage
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		grp, err := s.resolveGroup(tx, workspaceID, groupID, true)
		if err != nil {
			return err
		}
		if err := s.requireGroupAccessTx(tx, grp, actorID, groupAccessMember); err != nil {
			return err
		}
		var mrow messageRow
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("group_id = ? AND seq = ?", grp.ID, seq).First(&mrow).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return errno.New(http.StatusNotFound, "NOT_FOUND", "消息不存在")
			}
			return err
		}
		existing := mrow.toModel(actorID)
		if existing.Sender.ID != actorID {
			return errno.New(http.StatusForbidden, "FORBIDDEN", "仅消息发送者可撤回该消息")
		}
		mrow.Status = "recalled"
		mrow.Text = ""
		mrow.Reasoning = ""
		mrow.Summary = ""
		mrow.PartsJSON = "[]"
		mrow.AttachmentsJSON = "[]"
		if err := tx.Save(&mrow).Error; err != nil {
			return err
		}
		var laterPreviewCount int64
		if err := tx.Model(&messageRow{}).
			Where("group_id = ? AND seq > ? AND (BTRIM(text) <> '' OR status = 'recalled')", grp.ID, mrow.Seq).
			Count(&laterPreviewCount).Error; err != nil {
			return err
		}
		if laterPreviewCount == 0 {
			grp.LastMessagePreview = recalledPreviewOf(existing.Sender.Name)
			grp.UpdatedAt = nowISO()
			if err := tx.Save(&grp).Error; err != nil {
				return err
			}
		}
		out = mrow.toModel(actorID)
		return nil
	})
	return out, err
}

func (s *PostgresStore) ToggleReaction(ctx context.Context, workspaceID, groupID, actorID string, seq int64, emoji string) (model.ChatMessage, error) {
	var out model.ChatMessage
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		grp, err := s.resolveGroup(tx, workspaceID, groupID, false)
		if err != nil {
			return err
		}
		if err := s.requireGroupAccessTx(tx, grp, actorID, groupAccessMember); err != nil {
			return err
		}
		var mrow messageRow
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("group_id = ? AND seq = ?", grp.ID, seq).First(&mrow).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return errno.New(http.StatusNotFound, "NOT_FOUND", "消息不存在")
			}
			return err
		}
		reactions := unmarshalJSONSlice[model.MessageReaction](mrow.ReactionsJSON)
		found := false
		for j := range reactions {
			if reactions[j].Emoji == emoji {
				found = true
				idx := slices.Index(reactions[j].MemberIDs, actorID)
				if idx >= 0 {
					reactions[j].MemberIDs = slices.Delete(reactions[j].MemberIDs, idx, idx+1)
					if len(reactions[j].MemberIDs) == 0 {
						reactions = slices.Delete(reactions, j, j+1)
					}
				} else {
					reactions[j].MemberIDs = append(reactions[j].MemberIDs, actorID)
				}
				break
			}
		}
		if !found {
			reactions = append(reactions, model.MessageReaction{
				Emoji:     emoji,
				MemberIDs: []string{actorID},
			})
		}
		mrow.ReactionsJSON = mustJSON(reactions, "[]")
		if err := tx.Save(&mrow).Error; err != nil {
			return err
		}
		out = mrow.toModel(actorID)
		return nil
	})
	return out, err
}
