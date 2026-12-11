package dao

import (
	"context"
	"errors"
	"fmt"
	"hash/fnv"
	"net/http"
	"slices"
	"sort"
	"strings"
	"time"

	"chatbot/backend/pkg/errno"
	"chatbot/backend/services/im/model"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const (
	pgContactsGraphMigrationLockID int64 = 70421002
	maxContactSearchResults              = 20
	contactSearchBucketQuota             = 10
	maxFriendRequestNoteRunes            = 200
)

const contactsGraphDDL = `
CREATE TABLE IF NOT EXISTS entity_friendships (
    owner_id TEXT NOT NULL,
    owner_kind TEXT NOT NULL,
    friend_id TEXT NOT NULL,
    friend_kind TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (owner_id, friend_id)
);

CREATE INDEX IF NOT EXISTS idx_entity_friendships_owner
    ON entity_friendships (owner_id, created_at DESC);

CREATE TABLE IF NOT EXISTS entity_friend_requests (
    id TEXT PRIMARY KEY,
    from_id TEXT NOT NULL,
    from_kind TEXT NOT NULL,
    to_id TEXT NOT NULL,
    to_kind TEXT NOT NULL,
    sender_user_id TEXT NOT NULL,
    target_user_id TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_entity_friend_requests_target_status
    ON entity_friend_requests (target_user_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_entity_friend_requests_sender_status
    ON entity_friend_requests (sender_user_id, status, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_entity_friend_requests_pending_pair
    ON entity_friend_requests (from_id, to_id)
    WHERE status = 'pending';
`

type ContactsOverview struct {
	Friends                []model.Sender
	FriendsByMemberID      map[string][]model.Sender
	FriendRequests         []model.FriendRequest
	OutgoingFriendRequests []model.FriendRequest
}

type ContactSearchHit struct {
	Sender           model.Sender
	Relation         string // none | friend | outgoing_pending | incoming_pending
	PendingRequestID string
}

type SendFriendRequestInput struct {
	FromID string
	ToID   string
	Query  string
	Note   string
}

type SendFriendRequestResult struct {
	Request         model.FriendRequest
	AutoAccepted    bool
	AffectedUserIDs []string
}

type RespondFriendRequestResult struct {
	Request         model.FriendRequest
	Accepted        bool
	AffectedUserIDs []string
}

type RemoveFriendResult struct {
	Deleted         bool
	OwnerID         string
	FriendID        string
	AffectedUserIDs []string
}

type ContactsGraphStore interface {
	GetContactsOverview(ctx context.Context, actorID string) (ContactsOverview, error)
	SearchContacts(ctx context.Context, actorID, forMemberID, query string) ([]ContactSearchHit, error)
	SendFriendRequest(ctx context.Context, actorID string, input SendFriendRequestInput) (SendFriendRequestResult, error)
	RespondFriendRequestGraph(ctx context.Context, actorID, requestID string, accept bool) (RespondFriendRequestResult, error)
	RemoveFriend(ctx context.Context, actorID, ownerID, friendID string) (RemoveFriendResult, error)
}

type entityFriendshipRow struct {
	OwnerID    string    `gorm:"column:owner_id;primaryKey"`
	OwnerKind  string    `gorm:"column:owner_kind"`
	FriendID   string    `gorm:"column:friend_id;primaryKey"`
	FriendKind string    `gorm:"column:friend_kind"`
	CreatedAt  time.Time `gorm:"column:created_at"`
}

func (entityFriendshipRow) TableName() string { return "entity_friendships" }

type entityFriendRequestRow struct {
	ID           string    `gorm:"column:id;primaryKey"`
	FromID       string    `gorm:"column:from_id"`
	FromKind     string    `gorm:"column:from_kind"`
	ToID         string    `gorm:"column:to_id"`
	ToKind       string    `gorm:"column:to_kind"`
	SenderUserID string    `gorm:"column:sender_user_id"`
	TargetUserID string    `gorm:"column:target_user_id"`
	Note         string    `gorm:"column:note"`
	Status       string    `gorm:"column:status"`
	CreatedAt    time.Time `gorm:"column:created_at"`
	UpdatedAt    time.Time `gorm:"column:updated_at"`
}

func (entityFriendRequestRow) TableName() string { return "entity_friend_requests" }

type memoryFriendshipEdge struct {
	OwnerID    string
	OwnerKind  string
	FriendID   string
	FriendKind string
	CreatedAt  time.Time
}

type memoryFriendRequestRecord struct {
	ID           string
	FromID       string
	FromKind     string
	ToID         string
	ToKind       string
	SenderUserID string
	TargetUserID string
	Note         string
	Status       string // pending | accepted | ignored
	CreatedAt    time.Time
	UpdatedAt    time.Time
}

type resolvedEntity struct {
	ID                   string
	Kind                 string // human | agent
	OwnerUserID          string
	AcceptFriendRequests bool
	Archived             bool
	Sender               model.Sender
}

var (
	_ ContactsGraphStore = (*MemoryStore)(nil)
	_ ContactsGraphStore = (*pgContactsGraphStore)(nil)
)

func normalizeEntityKind(raw string) string {
	if strings.EqualFold(strings.TrimSpace(raw), "agent") {
		return "agent"
	}
	return "human"
}

func sanitizeFriendNote(raw string) string {
	trimmed := strings.TrimSpace(raw)
	runes := []rune(trimmed)
	if len(runes) > maxFriendRequestNoteRunes {
		return string(runes[:maxFriendRequestNoteRunes])
	}
	return trimmed
}

func dedupeNonEmptyIDs(ids ...string) []string {
	out := make([]string, 0, len(ids))
	seen := make(map[string]bool, len(ids))
	for _, raw := range ids {
		id := strings.TrimSpace(raw)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		out = append(out, id)
	}
	return out
}

func parseLegacyTimestamp(raw string, fallback time.Time) time.Time {
	s := strings.TrimSpace(raw)
	if s == "" {
		return fallback
	}
	if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
		return t.UTC()
	}
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return t.UTC()
	}
	return fallback
}

func canonicalPairLockKey(a, b string) int64 {
	if a > b {
		a, b = b, a
	}
	h := fnv.New64a()
	_, _ = h.Write([]byte("contacts_pair:"))
	_, _ = h.Write([]byte(a))
	_, _ = h.Write([]byte("|"))
	_, _ = h.Write([]byte(b))
	return int64(h.Sum64())
}

func matchesHumanQuery(q string, u model.HumanSender, cred *model.UserCredential) bool {
	if q == "" {
		return true
	}
	if cred != nil && cred.Email != "" && strings.EqualFold(cred.Email, q) {
		return true
	}
	fields := []string{u.Name, u.CardCode, u.ID}
	if cred != nil {
		fields = append(fields, cred.Username)
	}
	for _, f := range fields {
		if f != "" && strings.Contains(strings.ToLower(f), q) {
			return true
		}
	}
	return false
}

func mergeContactSearchBuckets(humanHits, agentHits []ContactSearchHit, totalLimit, bucketQuota int) []ContactSearchHit {
	humanTake := min(len(humanHits), bucketQuota)
	agentTake := min(len(agentHits), bucketQuota)
	remaining := totalLimit - humanTake - agentTake
	if remaining > 0 && len(humanHits) > humanTake {
		extra := min(remaining, len(humanHits)-humanTake)
		humanTake += extra
		remaining -= extra
	}
	if remaining > 0 && len(agentHits) > agentTake {
		extra := min(remaining, len(agentHits)-agentTake)
		agentTake += extra
	}
	hits := make([]ContactSearchHit, 0, humanTake+agentTake)
	hits = append(hits, humanHits[:humanTake]...)
	hits = append(hits, agentHits[:agentTake]...)
	return hits
}

func matchesAgentQuery(q string, ag model.AgentSender) bool {
	if q == "" {
		return true
	}
	fields := []string{ag.Name, ag.CardCode, ag.ID, ag.Platform, ag.Badge}
	for _, f := range fields {
		if f != "" && strings.Contains(strings.ToLower(f), q) {
			return true
		}
	}
	return false
}

func resolveRelation(candidateID string, friends map[string]bool, outgoing, incoming map[string]string) (string, string) {
	if friends[candidateID] {
		return "friend", ""
	}
	if reqID, ok := outgoing[candidateID]; ok {
		return "outgoing_pending", reqID
	}
	if reqID, ok := incoming[candidateID]; ok {
		return "incoming_pending", reqID
	}
	return "none", ""
}

// ============================================================================
// PostgreSQL ContactsGraphStore & Idempotent Migration
// ============================================================================

type pgContactsGraphStore struct {
	db *gorm.DB
}

func EnsureContactsGraphTables(db *gorm.DB) error {
	if db == nil {
		return fmt.Errorf("数据库未初始化")
	}
	return db.Transaction(ensureContactsGraphTablesTx)
}

func ensureContactsGraphTablesTx(tx *gorm.DB) error {
	if err := tx.Exec("SELECT pg_advisory_xact_lock(?)", pgContactsGraphMigrationLockID).Error; err != nil {
		return fmt.Errorf("获取好友表迁移锁失败: %w", err)
	}
	if err := tx.Exec(contactsGraphDDL).Error; err != nil {
		return fmt.Errorf("初始化好友关系表失败: %w", err)
	}

		now := time.Now().UTC()

		// 1. Seed external peer agents idempotently so live resolution & search always find them.
		if tx.Migrator().HasTable("agents") {
			for idx, ag := range seededExternalPeerAgents() {
				arow := agentRowFromModel(ag, nil, int32(100+idx), fmt.Sprintf("2026-12-01T09:10:%02dZ", idx))
				if err := tx.Clauses(clause.OnConflict{
					Columns:   []clause.Column{{Name: "id"}},
					DoNothing: true,
				}).Create(&arow).Error; err != nil {
					return fmt.Errorf("初始化外部协作 Agent(%s) 失败: %w", ag.ID, err)
				}
			}
		}

		// 2. Migrate legacy user_contacts.friends_json & friend_requests_json idempotently.
		if !tx.Migrator().HasTable("user_contacts") {
			return nil
		}

		agentOwnerMap := make(map[string]string)
		if tx.Migrator().HasTable("agents") {
			var agRows []struct {
				ID      string `gorm:"column:id"`
				OwnerID string `gorm:"column:owner_id"`
			}
			if err := tx.Table("agents").Select("id, owner_id").Find(&agRows).Error; err != nil {
				return err
			}
			for _, a := range agRows {
				agentOwnerMap[a.ID] = a.OwnerID
			}
		}

		var rows []userContactsRow
		if err := tx.Order("user_id ASC").Find(&rows).Error; err != nil {
			return err
		}
		for _, row := range rows {
			legacyFriends := unmarshalJSONSlice[model.Sender](row.FriendsJSON)
			legacyReqs := unmarshalJSONSlice[model.FriendRequest](row.FriendRequestsJSON)
			if len(legacyFriends) == 0 && len(legacyReqs) == 0 {
				continue
			}

			for i, f := range legacyFriends {
				fid := strings.TrimSpace(f.ID)
				if fid == "" || fid == row.UserID {
					continue
				}
				fKind := normalizeEntityKind(f.Kind)
				if _, isAgent := agentOwnerMap[fid]; isAgent {
					fKind = "agent"
				}
				ts := now.Add(-time.Duration(len(legacyFriends)-i) * time.Second)
				edges := []entityFriendshipRow{
					{
						OwnerID:    row.UserID,
						OwnerKind:  "human",
						FriendID:   fid,
						FriendKind: fKind,
						CreatedAt:  ts,
					},
					{
						OwnerID:    fid,
						OwnerKind:  fKind,
						FriendID:   row.UserID,
						FriendKind: "human",
						CreatedAt:  ts,
					},
				}
				for _, edge := range edges {
					if err := tx.Clauses(clause.OnConflict{
						Columns:   []clause.Column{{Name: "owner_id"}, {Name: "friend_id"}},
						DoNothing: true,
					}).Create(&edge).Error; err != nil {
						return err
					}
				}
			}

			for _, req := range legacyReqs {
				reqID := strings.TrimSpace(req.ID)
				fromID := strings.TrimSpace(req.From.ID)
				toID := strings.TrimSpace(req.To.ID)
				if toID == "" {
					toID = row.UserID
				}
				if reqID == "" || fromID == "" || toID == "" || fromID == toID {
					continue
				}
				fromKind := normalizeEntityKind(req.From.Kind)
				if _, isAgent := agentOwnerMap[fromID]; isAgent {
					fromKind = "agent"
				}
				toKind := normalizeEntityKind(req.To.Kind)
				if _, isAgent := agentOwnerMap[toID]; isAgent {
					toKind = "agent"
				}
				senderUserID := fromID
				if fromKind == "agent" {
					senderUserID = strings.TrimSpace(req.From.OwnerID)
					if senderUserID == "" {
						senderUserID = agentOwnerMap[fromID]
					}
				}
				targetUserID := toID
				if toKind == "agent" {
					targetUserID = strings.TrimSpace(req.To.OwnerID)
					if targetUserID == "" {
						targetUserID = agentOwnerMap[toID]
					}
				}
				if targetUserID == "" {
					targetUserID = row.UserID
				}
				createdAt := parseLegacyTimestamp(req.CreatedAt, now)
				rrow := entityFriendRequestRow{
					ID:           reqID,
					FromID:       fromID,
					FromKind:     fromKind,
					ToID:         toID,
					ToKind:       toKind,
					SenderUserID: senderUserID,
					TargetUserID: targetUserID,
					Note:         sanitizeFriendNote(req.Note),
					Status:       "pending",
					CreatedAt:    createdAt,
					UpdatedAt:    createdAt,
				}
				if err := tx.Clauses(clause.OnConflict{
					Columns:   []clause.Column{{Name: "id"}},
					DoNothing: true,
				}).Create(&rrow).Error; err != nil {
					return err
				}
			}

			// Clear migrated legacy columns while leaving group_invitations_json untouched.
			updates := map[string]any{}
			if len(legacyFriends) > 0 {
				updates["friends_json"] = "[]"
			}
			if len(legacyReqs) > 0 {
				updates["friend_requests_json"] = "[]"
			}
			if len(updates) > 0 {
				if err := tx.Model(&userContactsRow{}).Where("user_id = ?", row.UserID).Updates(updates).Error; err != nil {
					return err
				}
			}
		}
		return nil
}

func NewPostgresContactsGraphStore(db *gorm.DB) (ContactsGraphStore, error) {
	if err := EnsureContactsGraphTables(db); err != nil {
		return nil, err
	}
	return &pgContactsGraphStore{db: db}, nil
}

func (s *pgContactsGraphStore) resolveSendersMap(tx *gorm.DB, viewerID string, ids []string) (map[string]model.Sender, error) {
	uniqueIDs := dedupeNonEmptyIDs(ids...)
	out := make(map[string]model.Sender, len(uniqueIDs))
	if len(uniqueIDs) == 0 {
		return out, nil
	}

	var uRows []userRow
	if err := tx.Where("id IN ?", uniqueIDs).Find(&uRows).Error; err != nil {
		return nil, err
	}
	for _, u := range uRows {
		out[u.ID] = model.SenderFromHuman(u.toModel(u.ID == viewerID), viewerID)
	}

	missing := make([]string, 0, len(uniqueIDs))
	for _, id := range uniqueIDs {
		if _, ok := out[id]; !ok {
			missing = append(missing, id)
		}
	}
	if len(missing) == 0 {
		return out, nil
	}

	var aRows []agentRow
	if err := tx.Where("id IN ?", missing).Find(&aRows).Error; err != nil {
		return nil, err
	}
	ownerIDs := make([]string, 0, len(aRows))
	for _, a := range aRows {
		if a.OwnerID != "" {
			ownerIDs = append(ownerIDs, a.OwnerID)
		}
	}
	ownerNames := make(map[string]string, len(ownerIDs))
	if uniqueOwners := dedupeNonEmptyIDs(ownerIDs...); len(uniqueOwners) > 0 {
		var owners []userRow
		if err := tx.Select("id, name").Where("id IN ?", uniqueOwners).Find(&owners).Error; err != nil {
			return nil, err
		}
		for _, o := range owners {
			ownerNames[o.ID] = o.Name
		}
	}
	for _, a := range aRows {
		ag := a.toModel(nil)
		if name, ok := ownerNames[ag.OwnerID]; ok && name != "" {
			ag.OwnerName = name
		}
		out[ag.ID] = model.SenderFromAgent(ag)
	}
	return out, nil
}

func (s *pgContactsGraphStore) resolveEntityByID(tx *gorm.DB, viewerID, id string) (resolvedEntity, bool, error) {
	id = strings.TrimSpace(id)
	if id == "" {
		return resolvedEntity{}, false, nil
	}
	var u userRow
	if err := tx.Where("id = ?", id).First(&u).Error; err == nil {
		return resolvedEntity{
			ID:                   u.ID,
			Kind:                 "human",
			OwnerUserID:          u.ID,
			AcceptFriendRequests: u.AcceptFriendRequests,
			Sender:               model.SenderFromHuman(u.toModel(u.ID == viewerID), viewerID),
		}, true, nil
	} else if !errors.Is(err, gorm.ErrRecordNotFound) {
		return resolvedEntity{}, false, err
	}

	var a agentRow
	if err := tx.Where("id = ?", id).First(&a).Error; err == nil {
		ag := a.toModel(nil)
		if ag.OwnerID != "" {
			var owner userRow
			if err := tx.Select("id, name").Where("id = ?", ag.OwnerID).First(&owner).Error; err == nil && owner.Name != "" {
				ag.OwnerName = owner.Name
			}
		}
		return resolvedEntity{
			ID:                   ag.ID,
			Kind:                 "agent",
			OwnerUserID:          ag.OwnerID,
			AcceptFriendRequests: ag.AcceptFriendRequests,
			Archived:             strings.TrimSpace(ag.ArchivedAt) != "",
			Sender:               model.SenderFromAgent(ag),
		}, true, nil
	} else if !errors.Is(err, gorm.ErrRecordNotFound) {
		return resolvedEntity{}, false, err
	}

	return resolvedEntity{}, false, nil
}

func (s *pgContactsGraphStore) resolveEntityByExactQuery(tx *gorm.DB, viewerID, query string) (resolvedEntity, bool, error) {
	q := strings.TrimSpace(query)
	if q == "" {
		return resolvedEntity{}, false, nil
	}
	qLower := strings.ToLower(q)

	// 1. Try user_credentials exact match on email or username.
	var cred userCredentialRow
	if err := tx.Where("LOWER(email) = ? OR LOWER(username) = ?", qLower, qLower).First(&cred).Error; err == nil {
		return s.resolveEntityByID(tx, viewerID, cred.UserID)
	} else if !errors.Is(err, gorm.ErrRecordNotFound) {
		return resolvedEntity{}, false, err
	}

	// 2. Try users exact match on id or card_code.
	var u userRow
	if err := tx.Where("LOWER(id) = ? OR LOWER(card_code) = ?", qLower, qLower).First(&u).Error; err == nil {
		return resolvedEntity{
			ID:                   u.ID,
			Kind:                 "human",
			OwnerUserID:          u.ID,
			AcceptFriendRequests: u.AcceptFriendRequests,
			Sender:               model.SenderFromHuman(u.toModel(u.ID == viewerID), viewerID),
		}, true, nil
	} else if !errors.Is(err, gorm.ErrRecordNotFound) {
		return resolvedEntity{}, false, err
	}

	// 3. Try non-archived agents exact match on id or card_code.
	var a agentRow
	if err := tx.Where("archived_at = '' AND (LOWER(id) = ? OR LOWER(card_code) = ?)", qLower, qLower).First(&a).Error; err == nil {
		return s.resolveEntityByID(tx, viewerID, a.ID)
	} else if !errors.Is(err, gorm.ErrRecordNotFound) {
		return resolvedEntity{}, false, err
	}

	return resolvedEntity{}, false, nil
}

func (s *pgContactsGraphStore) validateActorMember(tx *gorm.DB, actorID, memberID, forbiddenMsg string) (resolvedEntity, error) {
	memberID = strings.TrimSpace(memberID)
	if memberID == "" {
		memberID = actorID
	}
	ent, found, err := s.resolveEntityByID(tx, actorID, memberID)
	if err != nil {
		return resolvedEntity{}, err
	}
	if !found {
		return resolvedEntity{}, errno.New(http.StatusNotFound, "NOT_FOUND", "成员不存在")
	}
	if ent.Kind == "human" {
		if ent.ID != actorID {
			return resolvedEntity{}, errno.New(http.StatusForbidden, "FORBIDDEN", forbiddenMsg)
		}
		return ent, nil
	}
	if ent.OwnerUserID != actorID {
		return resolvedEntity{}, errno.New(http.StatusForbidden, "FORBIDDEN", forbiddenMsg)
	}
	if ent.Archived {
		return resolvedEntity{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "已归档的 Agent 无法执行该操作")
	}
	return ent, nil
}

func (s *pgContactsGraphStore) GetContactsOverview(ctx context.Context, actorID string) (ContactsOverview, error) {
	tx := s.db.WithContext(ctx)
	actorID = strings.TrimSpace(actorID)

	var ownedAgents []agentRow
	if err := tx.Where("owner_id = ? AND archived_at = ''", actorID).
		Order("sort_order ASC, created_at ASC, id ASC").
		Find(&ownedAgents).Error; err != nil {
		return ContactsOverview{}, err
	}

	ownerIDs := make([]string, 0, 1+len(ownedAgents))
	ownerIDs = append(ownerIDs, actorID)
	for _, a := range ownedAgents {
		ownerIDs = append(ownerIDs, a.ID)
	}

	friendsByMemberID := make(map[string][]model.Sender, len(ownerIDs))
	for _, id := range ownerIDs {
		friendsByMemberID[id] = []model.Sender{}
	}

	var edges []entityFriendshipRow
	if err := tx.Where("owner_id IN ?", ownerIDs).
		Order("created_at DESC, friend_id ASC").
		Find(&edges).Error; err != nil {
		return ContactsOverview{}, err
	}

	var incomingRows []entityFriendRequestRow
	if err := tx.Where("target_user_id = ? AND status = ?", actorID, "pending").
		Order("created_at DESC, id ASC").
		Find(&incomingRows).Error; err != nil {
		return ContactsOverview{}, err
	}

	var outgoingRows []entityFriendRequestRow
	if err := tx.Where("sender_user_id = ? AND status = ?", actorID, "pending").
		Order("created_at DESC, id ASC").
		Find(&outgoingRows).Error; err != nil {
		return ContactsOverview{}, err
	}

	entityIDs := make([]string, 0, len(edges)+2*(len(incomingRows)+len(outgoingRows)))
	for _, e := range edges {
		entityIDs = append(entityIDs, e.FriendID)
	}
	for _, r := range incomingRows {
		entityIDs = append(entityIDs, r.FromID, r.ToID)
	}
	for _, r := range outgoingRows {
		entityIDs = append(entityIDs, r.FromID, r.ToID)
	}

	senders, err := s.resolveSendersMap(tx, actorID, entityIDs)
	if err != nil {
		return ContactsOverview{}, err
	}

	for _, e := range edges {
		if friend, ok := senders[e.FriendID]; ok {
			friendsByMemberID[e.OwnerID] = append(friendsByMemberID[e.OwnerID], friend)
		}
	}

	mapRequests := func(rows []entityFriendRequestRow) []model.FriendRequest {
		out := make([]model.FriendRequest, 0, len(rows))
		for _, r := range rows {
			from, okFrom := senders[r.FromID]
			to, okTo := senders[r.ToID]
			if !okFrom || !okTo {
				continue
			}
			out = append(out, model.FriendRequest{
				ID:        r.ID,
				From:      from,
				To:        to,
				Note:      r.Note,
				CreatedAt: r.CreatedAt.UTC().Format(time.RFC3339Nano),
			})
		}
		return out
	}

	friends := slices.Clone(friendsByMemberID[actorID])
	if friends == nil {
		friends = []model.Sender{}
	}

	return ContactsOverview{
		Friends:                friends,
		FriendsByMemberID:      friendsByMemberID,
		FriendRequests:         mapRequests(incomingRows),
		OutgoingFriendRequests: mapRequests(outgoingRows),
	}, nil
}

func (s *pgContactsGraphStore) SearchContacts(ctx context.Context, actorID, forMemberID, query string) ([]ContactSearchHit, error) {
	tx := s.db.WithContext(ctx)
	actorID = strings.TrimSpace(actorID)

	member, err := s.validateActorMember(tx, actorID, forMemberID, "无权以该成员身份搜索联系人")
	if err != nil {
		return nil, err
	}
	ownerID := member.ID
	q := strings.ToLower(strings.TrimSpace(query))

	var uRows []userRow
	if err := tx.Order("id ASC").Find(&uRows).Error; err != nil {
		return nil, err
	}
	var credRows []userCredentialRow
	if err := tx.Select("user_id", "email", "username").Find(&credRows).Error; err != nil {
		return nil, err
	}
	credsByUser := make(map[string]model.UserCredential, len(credRows))
	for _, c := range credRows {
		credsByUser[c.UserID] = c.toModel()
	}
	userNames := make(map[string]string, len(uRows))
	for _, u := range uRows {
		userNames[u.ID] = u.Name
	}

	var aRows []agentRow
	if err := tx.Where("archived_at = ''").Order("sort_order ASC, created_at ASC, id ASC").Find(&aRows).Error; err != nil {
		return nil, err
	}

	var edges []entityFriendshipRow
	if err := tx.Where("owner_id = ?", ownerID).Find(&edges).Error; err != nil {
		return nil, err
	}
	friendSet := make(map[string]bool, len(edges))
	for _, e := range edges {
		friendSet[e.FriendID] = true
	}

	var pendingReqs []entityFriendRequestRow
	if err := tx.Where("status = ? AND (from_id = ? OR to_id = ?)", "pending", ownerID, ownerID).Find(&pendingReqs).Error; err != nil {
		return nil, err
	}
	outgoing := make(map[string]string)
	incoming := make(map[string]string)
	for _, r := range pendingReqs {
		if r.FromID == ownerID {
			outgoing[r.ToID] = r.ID
		} else if r.ToID == ownerID {
			incoming[r.FromID] = r.ID
		}
	}

	humanHits := make([]ContactSearchHit, 0, maxContactSearchResults)
	for _, u := range uRows {
		if u.ID == ownerID {
			continue
		}
		if q == "" && ownerID != actorID && u.ID == actorID {
			continue
		}
		hum := u.toModel(u.ID == actorID)
		var credPtr *model.UserCredential
		if c, ok := credsByUser[u.ID]; ok {
			cc := c
			credPtr = &cc
		}
		if !matchesHumanQuery(q, hum, credPtr) {
			continue
		}
		rel, pendingID := resolveRelation(u.ID, friendSet, outgoing, incoming)
		humanHits = append(humanHits, ContactSearchHit{
			Sender:           model.SenderFromHuman(hum, actorID),
			Relation:         rel,
			PendingRequestID: pendingID,
		})
		if len(humanHits) >= maxContactSearchResults {
			break
		}
	}

	agentHits := make([]ContactSearchHit, 0, maxContactSearchResults)
	for _, a := range aRows {
		if a.ID == ownerID {
			continue
		}
		if q == "" && ownerID == actorID && a.OwnerID == actorID {
			continue
		}
		ag := a.toModel(nil)
		if name, ok := userNames[ag.OwnerID]; ok && name != "" {
			ag.OwnerName = name
		}
		if !matchesAgentQuery(q, ag) {
			continue
		}
		rel, pendingID := resolveRelation(ag.ID, friendSet, outgoing, incoming)
		agentHits = append(agentHits, ContactSearchHit{
			Sender:           model.SenderFromAgent(ag),
			Relation:         rel,
			PendingRequestID: pendingID,
		})
		if len(agentHits) >= maxContactSearchResults {
			break
		}
	}

	return mergeContactSearchBuckets(humanHits, agentHits, maxContactSearchResults, contactSearchBucketQuota), nil
}

func (s *pgContactsGraphStore) SendFriendRequest(ctx context.Context, actorID string, input SendFriendRequestInput) (SendFriendRequestResult, error) {
	actorID = strings.TrimSpace(actorID)
	note := sanitizeFriendNote(input.Note)

	var out SendFriendRequestResult
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		fromEnt, err := s.validateActorMember(tx, actorID, input.FromID, "无权以该身份发送好友申请")
		if err != nil {
			return err
		}

		var toEnt resolvedEntity
		var found bool
		if toID := strings.TrimSpace(input.ToID); toID != "" {
			toEnt, found, err = s.resolveEntityByID(tx, actorID, toID)
		} else {
			toEnt, found, err = s.resolveEntityByExactQuery(tx, actorID, input.Query)
		}
		if err != nil {
			return err
		}
		if !found || toEnt.Archived {
			return errno.New(http.StatusNotFound, "NOT_FOUND", "未找到该用户或 Agent")
		}
		if fromEnt.ID == toEnt.ID {
			return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "不能添加自己为好友")
		}

		if err := tx.Exec("SELECT pg_advisory_xact_lock(?)", canonicalPairLockKey(fromEnt.ID, toEnt.ID)).Error; err != nil {
			return err
		}

		// Already friends check
		var existingFriendCount int64
		if err := tx.Model(&entityFriendshipRow{}).
			Where("owner_id = ? AND friend_id = ?", fromEnt.ID, toEnt.ID).
			Count(&existingFriendCount).Error; err != nil {
			return err
		}
		if existingFriendCount > 0 {
			return errno.New(http.StatusConflict, "CONFLICT", "你们已经是好友了")
		}

		now := time.Now().UTC()

		// Reverse pending request check -> auto-accept in the same transaction
		var reverseReq entityFriendRequestRow
		err = tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			Where("from_id = ? AND to_id = ? AND status = ?", toEnt.ID, fromEnt.ID, "pending").
			Order("created_at ASC").
			First(&reverseReq).Error
		if err == nil {
			if err := tx.Model(&entityFriendRequestRow{}).
				Where("id = ?", reverseReq.ID).
				Updates(map[string]any{"status": "accepted", "updated_at": now}).Error; err != nil {
				return err
			}
			edges := []entityFriendshipRow{
				{
					OwnerID:    fromEnt.ID,
					OwnerKind:  fromEnt.Kind,
					FriendID:   toEnt.ID,
					FriendKind: toEnt.Kind,
					CreatedAt:  now,
				},
				{
					OwnerID:    toEnt.ID,
					OwnerKind:  toEnt.Kind,
					FriendID:   fromEnt.ID,
					FriendKind: fromEnt.Kind,
					CreatedAt:  now,
				},
			}
			for _, edge := range edges {
				if err := tx.Clauses(clause.OnConflict{
					Columns:   []clause.Column{{Name: "owner_id"}, {Name: "friend_id"}},
					DoNothing: true,
				}).Create(&edge).Error; err != nil {
					return err
				}
			}
			out = SendFriendRequestResult{
				Request: model.FriendRequest{
					ID:        reverseReq.ID,
					From:      toEnt.Sender,
					To:        fromEnt.Sender,
					Note:      reverseReq.Note,
					CreatedAt: reverseReq.CreatedAt.UTC().Format(time.RFC3339Nano),
				},
				AutoAccepted:    true,
				AffectedUserIDs: dedupeNonEmptyIDs(fromEnt.OwnerUserID, toEnt.OwnerUserID),
			}
			return nil
		} else if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}

		// Duplicate outgoing pending request check
		var dupCount int64
		if err := tx.Model(&entityFriendRequestRow{}).
			Where("from_id = ? AND to_id = ? AND status = ?", fromEnt.ID, toEnt.ID, "pending").
			Count(&dupCount).Error; err != nil {
			return err
		}
		if dupCount > 0 {
			return errno.New(http.StatusConflict, "CONFLICT", "已发送好友申请，等待对方确认")
		}

		// Target accepts friend requests check
		if !toEnt.AcceptFriendRequests {
			return errno.New(http.StatusForbidden, "FORBIDDEN", "对方暂不接收好友申请")
		}

		reqRow := entityFriendRequestRow{
			ID:           "fr-" + shortID(),
			FromID:       fromEnt.ID,
			FromKind:     fromEnt.Kind,
			ToID:         toEnt.ID,
			ToKind:       toEnt.Kind,
			SenderUserID: fromEnt.OwnerUserID,
			TargetUserID: toEnt.OwnerUserID,
			Note:         note,
			Status:       "pending",
			CreatedAt:    now,
			UpdatedAt:    now,
		}
		if err := tx.Create(&reqRow).Error; err != nil {
			return err
		}
		out = SendFriendRequestResult{
			Request: model.FriendRequest{
				ID:        reqRow.ID,
				From:      fromEnt.Sender,
				To:        toEnt.Sender,
				Note:      reqRow.Note,
				CreatedAt: reqRow.CreatedAt.UTC().Format(time.RFC3339Nano),
			},
			AutoAccepted:    false,
			AffectedUserIDs: dedupeNonEmptyIDs(fromEnt.OwnerUserID, toEnt.OwnerUserID),
		}
		return nil
	})
	return out, err
}

func (s *pgContactsGraphStore) RespondFriendRequestGraph(ctx context.Context, actorID, requestID string, accept bool) (RespondFriendRequestResult, error) {
	actorID = strings.TrimSpace(actorID)
	requestID = strings.TrimSpace(requestID)

	var out RespondFriendRequestResult
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var initialReq entityFriendRequestRow
		if err := tx.Where("id = ? AND status = ?", requestID, "pending").First(&initialReq).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return errno.New(http.StatusNotFound, "NOT_FOUND", "好友申请不存在")
			}
			return err
		}
		// Acquire canonical pair lock BEFORE row FOR UPDATE to match SendFriendRequest lock ordering.
		if err := tx.Exec("SELECT pg_advisory_xact_lock(?)", canonicalPairLockKey(initialReq.FromID, initialReq.ToID)).Error; err != nil {
			return err
		}

		var reqRow entityFriendRequestRow
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			Where("id = ? AND status = ?", requestID, "pending").
			First(&reqRow).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return errno.New(http.StatusNotFound, "NOT_FOUND", "好友申请不存在")
			}
			return err
		}
		if reqRow.TargetUserID != actorID {
			return errno.New(http.StatusForbidden, "FORBIDDEN", "无权处理该好友申请")
		}

		now := time.Now().UTC()
		newStatus := "ignored"
		if accept {
			fromEnt, foundFrom, err := s.resolveEntityByID(tx, actorID, reqRow.FromID)
			if err != nil {
				return err
			}
			toEnt, foundTo, err := s.resolveEntityByID(tx, actorID, reqRow.ToID)
			if err != nil {
				return err
			}
			if !foundFrom || !foundTo {
				return errno.New(http.StatusNotFound, "NOT_FOUND", "好友申请关联的用户或 Agent 不存在")
			}
			if fromEnt.Archived || toEnt.Archived {
				return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "已归档的 Agent 无法建立好友关系")
			}

			newStatus = "accepted"
			edges := []entityFriendshipRow{
				{
					OwnerID:    reqRow.FromID,
					OwnerKind:  reqRow.FromKind,
					FriendID:   reqRow.ToID,
					FriendKind: reqRow.ToKind,
					CreatedAt:  now,
				},
				{
					OwnerID:    reqRow.ToID,
					OwnerKind:  reqRow.ToKind,
					FriendID:   reqRow.FromID,
					FriendKind: reqRow.FromKind,
					CreatedAt:  now,
				},
			}
			for _, edge := range edges {
				if err := tx.Clauses(clause.OnConflict{
					Columns:   []clause.Column{{Name: "owner_id"}, {Name: "friend_id"}},
					DoNothing: true,
				}).Create(&edge).Error; err != nil {
					return err
				}
			}
			if err := tx.Model(&entityFriendRequestRow{}).
				Where("from_id = ? AND to_id = ? AND status = ?", reqRow.ToID, reqRow.FromID, "pending").
				Updates(map[string]any{"status": "accepted", "updated_at": now}).Error; err != nil {
				return err
			}
		}

		if err := tx.Model(&entityFriendRequestRow{}).
			Where("id = ?", reqRow.ID).
			Updates(map[string]any{"status": newStatus, "updated_at": now}).Error; err != nil {
			return err
		}

		senders, err := s.resolveSendersMap(tx, actorID, []string{reqRow.FromID, reqRow.ToID})
		if err != nil {
			return err
		}

		out = RespondFriendRequestResult{
			Request: model.FriendRequest{
				ID:        reqRow.ID,
				From:      senders[reqRow.FromID],
				To:        senders[reqRow.ToID],
				Note:      reqRow.Note,
				CreatedAt: reqRow.CreatedAt.UTC().Format(time.RFC3339Nano),
			},
			Accepted:        accept,
			AffectedUserIDs: dedupeNonEmptyIDs(reqRow.SenderUserID, reqRow.TargetUserID),
		}
		return nil
	})
	return out, err
}

func (s *pgContactsGraphStore) RemoveFriend(ctx context.Context, actorID, ownerID, friendID string) (RemoveFriendResult, error) {
	actorID = strings.TrimSpace(actorID)
	friendID = strings.TrimSpace(friendID)
	if friendID == "" {
		return RemoveFriendResult{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "好友 ID 不能为空")
	}

	var out RemoveFriendResult
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		ownerEnt, err := s.validateActorMember(tx, actorID, ownerID, "无权管理该成员的好友关系")
		if err != nil {
			return err
		}

		if err := tx.Exec("SELECT pg_advisory_xact_lock(?)", canonicalPairLockKey(ownerEnt.ID, friendID)).Error; err != nil {
			return err
		}

		friendHumanUserID := ""
		if friendEnt, found, err := s.resolveEntityByID(tx, actorID, friendID); err != nil {
			return err
		} else if found {
			friendHumanUserID = friendEnt.OwnerUserID
		}

		delRes := tx.Where(
			"(owner_id = ? AND friend_id = ?) OR (owner_id = ? AND friend_id = ?)",
			ownerEnt.ID, friendID, friendID, ownerEnt.ID,
		).Delete(&entityFriendshipRow{})
		if delRes.Error != nil {
			return delRes.Error
		}

		out = RemoveFriendResult{
			Deleted:         delRes.RowsAffected > 0,
			OwnerID:         ownerEnt.ID,
			FriendID:        friendID,
			AffectedUserIDs: dedupeNonEmptyIDs(ownerEnt.OwnerUserID, friendHumanUserID),
		}
		return nil
	})
	return out, err
}

// ============================================================================
// MemoryStore ContactsGraphStore Implementation
// ============================================================================

func (s *MemoryStore) seedContactsGraphLocked(ds seedDataset) {
	baseTime := time.Date(2026, 12, 9, 9, 0, 0, 0, time.UTC)
	if s.friendships == nil {
		s.friendships = make(map[string]map[string]memoryFriendshipEdge)
	}
	if s.graphFriendReqs == nil {
		s.graphFriendReqs = make(map[string]memoryFriendRequestRecord)
	}

	userIDs := make([]string, 0, len(ds.friendsByUser))
	for uid := range ds.friendsByUser {
		userIDs = append(userIDs, uid)
	}
	sort.Strings(userIDs)

	step := 0
	for _, uid := range userIDs {
		for _, f := range ds.friendsByUser[uid] {
			fid := strings.TrimSpace(f.ID)
			if fid == "" || fid == uid {
				continue
			}
			fKind := normalizeEntityKind(f.Kind)
			if _, ok := s.agents[fid]; ok {
				fKind = "agent"
			}
			step++
			ts := baseTime.Add(time.Duration(step) * time.Second)
			s.addFriendshipEdgeLocked(uid, "human", fid, fKind, ts)
			s.addFriendshipEdgeLocked(fid, fKind, uid, "human", ts)
		}
	}

	reqUsers := make([]string, 0, len(ds.friendRequests))
	for uid := range ds.friendRequests {
		reqUsers = append(reqUsers, uid)
	}
	sort.Strings(reqUsers)
	for _, uid := range reqUsers {
		for _, r := range ds.friendRequests[uid] {
			if r.ID == "" || r.From.ID == "" {
				continue
			}
			toID := r.To.ID
			if toID == "" {
				toID = uid
			}
			fromKind := normalizeEntityKind(r.From.Kind)
			if _, ok := s.agents[r.From.ID]; ok {
				fromKind = "agent"
			}
			toKind := normalizeEntityKind(r.To.Kind)
			if _, ok := s.agents[toID]; ok {
				toKind = "agent"
			}
			senderUserID := r.From.ID
			if fromKind == "agent" {
				if ag, ok := s.agents[r.From.ID]; ok && ag.OwnerID != "" {
					senderUserID = ag.OwnerID
				} else {
					senderUserID = r.From.OwnerID
				}
			}
			targetUserID := toID
			if toKind == "agent" {
				if ag, ok := s.agents[toID]; ok && ag.OwnerID != "" {
					targetUserID = ag.OwnerID
				} else {
					targetUserID = r.To.OwnerID
				}
			}
			if targetUserID == "" {
				targetUserID = uid
			}
			ts := parseLegacyTimestamp(r.CreatedAt, baseTime)
			s.graphFriendReqs[r.ID] = memoryFriendRequestRecord{
				ID:           r.ID,
				FromID:       r.From.ID,
				FromKind:     fromKind,
				ToID:         toID,
				ToKind:       toKind,
				SenderUserID: senderUserID,
				TargetUserID: targetUserID,
				Note:         sanitizeFriendNote(r.Note),
				Status:       "pending",
				CreatedAt:    ts,
				UpdatedAt:    ts,
			}
		}
	}
}

func (s *MemoryStore) addFriendshipEdgeLocked(ownerID, ownerKind, friendID, friendKind string, ts time.Time) {
	if s.friendships[ownerID] == nil {
		s.friendships[ownerID] = make(map[string]memoryFriendshipEdge)
	}
	if _, exists := s.friendships[ownerID][friendID]; exists {
		return
	}
	s.friendships[ownerID][friendID] = memoryFriendshipEdge{
		OwnerID:    ownerID,
		OwnerKind:  ownerKind,
		FriendID:   friendID,
		FriendKind: friendKind,
		CreatedAt:  ts,
	}
}

func (s *MemoryStore) resolveMemoryEntityLocked(viewerID, id string) (resolvedEntity, bool) {
	id = strings.TrimSpace(id)
	if id == "" {
		return resolvedEntity{}, false
	}
	if u, ok := s.users[id]; ok {
		return resolvedEntity{
			ID:                   u.ID,
			Kind:                 "human",
			OwnerUserID:          u.ID,
			AcceptFriendRequests: u.AcceptFriendRequests,
			Sender:               model.SenderFromHuman(u, viewerID),
		}, true
	}
	if ag, ok := s.agents[id]; ok {
		if owner, okOwner := s.users[ag.OwnerID]; okOwner && owner.Name != "" {
			ag.OwnerName = owner.Name
		}
		return resolvedEntity{
			ID:                   ag.ID,
			Kind:                 "agent",
			OwnerUserID:          ag.OwnerID,
			AcceptFriendRequests: ag.AcceptFriendRequests,
			Archived:             strings.TrimSpace(ag.ArchivedAt) != "",
			Sender:               model.SenderFromAgent(ag),
		}, true
	}
	return resolvedEntity{}, false
}

func (s *MemoryStore) resolveMemoryEntityByExactQueryLocked(viewerID, query string) (resolvedEntity, bool) {
	q := strings.ToLower(strings.TrimSpace(query))
	if q == "" {
		return resolvedEntity{}, false
	}
	for _, cred := range s.credentials {
		if strings.ToLower(cred.Email) == q || strings.ToLower(cred.Username) == q {
			return s.resolveMemoryEntityLocked(viewerID, cred.UserID)
		}
	}
	for _, u := range s.users {
		if strings.ToLower(u.ID) == q || (u.CardCode != "" && strings.ToLower(u.CardCode) == q) {
			return s.resolveMemoryEntityLocked(viewerID, u.ID)
		}
	}
	for _, id := range s.allAgentOrder {
		ag, ok := s.agents[id]
		if !ok || strings.TrimSpace(ag.ArchivedAt) != "" {
			continue
		}
		if strings.ToLower(ag.ID) == q || (ag.CardCode != "" && strings.ToLower(ag.CardCode) == q) {
			return s.resolveMemoryEntityLocked(viewerID, ag.ID)
		}
	}
	return resolvedEntity{}, false
}

func (s *MemoryStore) validateMemoryActorMemberLocked(actorID, memberID, forbiddenMsg string) (resolvedEntity, error) {
	memberID = strings.TrimSpace(memberID)
	if memberID == "" {
		memberID = actorID
	}
	ent, found := s.resolveMemoryEntityLocked(actorID, memberID)
	if !found {
		return resolvedEntity{}, errno.New(http.StatusNotFound, "NOT_FOUND", "成员不存在")
	}
	if ent.Kind == "human" {
		if ent.ID != actorID {
			return resolvedEntity{}, errno.New(http.StatusForbidden, "FORBIDDEN", forbiddenMsg)
		}
		return ent, nil
	}
	if ent.OwnerUserID != actorID {
		return resolvedEntity{}, errno.New(http.StatusForbidden, "FORBIDDEN", forbiddenMsg)
	}
	if ent.Archived {
		return resolvedEntity{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "已归档的 Agent 无法执行该操作")
	}
	return ent, nil
}

func (s *MemoryStore) GetContactsOverview(_ context.Context, actorID string) (ContactsOverview, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	actorID = strings.TrimSpace(actorID)
	ownerIDs := []string{actorID}
	for _, id := range s.allAgentOrder {
		ag, ok := s.agents[id]
		if ok && ag.OwnerID == actorID && strings.TrimSpace(ag.ArchivedAt) == "" {
			ownerIDs = append(ownerIDs, ag.ID)
		}
	}

	friendsByMemberID := make(map[string][]model.Sender, len(ownerIDs))
	for _, oid := range ownerIDs {
		edgesMap := s.friendships[oid]
		edges := make([]memoryFriendshipEdge, 0, len(edgesMap))
		for _, e := range edgesMap {
			edges = append(edges, e)
		}
		sort.Slice(edges, func(i, j int) bool {
			if !edges[i].CreatedAt.Equal(edges[j].CreatedAt) {
				return edges[i].CreatedAt.After(edges[j].CreatedAt)
			}
			return edges[i].FriendID < edges[j].FriendID
		})
		list := make([]model.Sender, 0, len(edges))
		for _, e := range edges {
			if ent, ok := s.resolveMemoryEntityLocked(actorID, e.FriendID); ok {
				list = append(list, ent.Sender)
			}
		}
		friendsByMemberID[oid] = list
	}

	var incomingRecords []memoryFriendRequestRecord
	var outgoingRecords []memoryFriendRequestRecord
	for _, r := range s.graphFriendReqs {
		if r.Status != "pending" {
			continue
		}
		if r.TargetUserID == actorID {
			incomingRecords = append(incomingRecords, r)
		}
		if r.SenderUserID == actorID {
			outgoingRecords = append(outgoingRecords, r)
		}
	}
	sortReqs := func(recs []memoryFriendRequestRecord) []model.FriendRequest {
		sort.Slice(recs, func(i, j int) bool {
			if !recs[i].CreatedAt.Equal(recs[j].CreatedAt) {
				return recs[i].CreatedAt.After(recs[j].CreatedAt)
			}
			return recs[i].ID < recs[j].ID
		})
		out := make([]model.FriendRequest, 0, len(recs))
		for _, r := range recs {
			fromEnt, okFrom := s.resolveMemoryEntityLocked(actorID, r.FromID)
			toEnt, okTo := s.resolveMemoryEntityLocked(actorID, r.ToID)
			if !okFrom || !okTo {
				continue
			}
			out = append(out, model.FriendRequest{
				ID:        r.ID,
				From:      fromEnt.Sender,
				To:        toEnt.Sender,
				Note:      r.Note,
				CreatedAt: r.CreatedAt.UTC().Format(time.RFC3339Nano),
			})
		}
		return out
	}

	friends := slices.Clone(friendsByMemberID[actorID])
	if friends == nil {
		friends = []model.Sender{}
	}

	return ContactsOverview{
		Friends:                friends,
		FriendsByMemberID:      friendsByMemberID,
		FriendRequests:         sortReqs(incomingRecords),
		OutgoingFriendRequests: sortReqs(outgoingRecords),
	}, nil
}

func (s *MemoryStore) SearchContacts(_ context.Context, actorID, forMemberID, query string) ([]ContactSearchHit, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	actorID = strings.TrimSpace(actorID)
	member, err := s.validateMemoryActorMemberLocked(actorID, forMemberID, "无权以该成员身份搜索联系人")
	if err != nil {
		return nil, err
	}
	ownerID := member.ID
	q := strings.ToLower(strings.TrimSpace(query))

	friendSet := make(map[string]bool, len(s.friendships[ownerID]))
	for fid := range s.friendships[ownerID] {
		friendSet[fid] = true
	}
	outgoing := make(map[string]string)
	incoming := make(map[string]string)
	for _, r := range s.graphFriendReqs {
		if r.Status != "pending" {
			continue
		}
		if r.FromID == ownerID {
			outgoing[r.ToID] = r.ID
		} else if r.ToID == ownerID {
			incoming[r.FromID] = r.ID
		}
	}

	userIDs := make([]string, 0, len(s.users))
	for uid := range s.users {
		userIDs = append(userIDs, uid)
	}
	sort.Strings(userIDs)

	humanHits := make([]ContactSearchHit, 0, maxContactSearchResults)
	for _, uid := range userIDs {
		if uid == ownerID {
			continue
		}
		if q == "" && ownerID != actorID && uid == actorID {
			continue
		}
		u := s.users[uid]
		var credPtr *model.UserCredential
		if c, ok := s.credentials[uid]; ok {
			cc := c
			credPtr = &cc
		}
		if !matchesHumanQuery(q, u, credPtr) {
			continue
		}
		rel, pendingID := resolveRelation(uid, friendSet, outgoing, incoming)
		humanHits = append(humanHits, ContactSearchHit{
			Sender:           model.SenderFromHuman(u, actorID),
			Relation:         rel,
			PendingRequestID: pendingID,
		})
		if len(humanHits) >= maxContactSearchResults {
			break
		}
	}

	agentHits := make([]ContactSearchHit, 0, maxContactSearchResults)
	for _, id := range s.allAgentOrder {
		ag, ok := s.agents[id]
		if !ok || strings.TrimSpace(ag.ArchivedAt) != "" {
			continue
		}
		if ag.ID == ownerID {
			continue
		}
		if q == "" && ownerID == actorID && ag.OwnerID == actorID {
			continue
		}
		if owner, okOwner := s.users[ag.OwnerID]; okOwner && owner.Name != "" {
			ag.OwnerName = owner.Name
		}
		if !matchesAgentQuery(q, ag) {
			continue
		}
		rel, pendingID := resolveRelation(ag.ID, friendSet, outgoing, incoming)
		agentHits = append(agentHits, ContactSearchHit{
			Sender:           model.SenderFromAgent(ag),
			Relation:         rel,
			PendingRequestID: pendingID,
		})
		if len(agentHits) >= maxContactSearchResults {
			break
		}
	}

	return mergeContactSearchBuckets(humanHits, agentHits, maxContactSearchResults, contactSearchBucketQuota), nil
}

func (s *MemoryStore) SendFriendRequest(_ context.Context, actorID string, input SendFriendRequestInput) (SendFriendRequestResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	actorID = strings.TrimSpace(actorID)
	note := sanitizeFriendNote(input.Note)

	fromEnt, err := s.validateMemoryActorMemberLocked(actorID, input.FromID, "无权以该身份发送好友申请")
	if err != nil {
		return SendFriendRequestResult{}, err
	}

	var toEnt resolvedEntity
	var found bool
	if toID := strings.TrimSpace(input.ToID); toID != "" {
		toEnt, found = s.resolveMemoryEntityLocked(actorID, toID)
	} else {
		toEnt, found = s.resolveMemoryEntityByExactQueryLocked(actorID, input.Query)
	}
	if !found || toEnt.Archived {
		return SendFriendRequestResult{}, errno.New(http.StatusNotFound, "NOT_FOUND", "未找到该用户或 Agent")
	}
	if fromEnt.ID == toEnt.ID {
		return SendFriendRequestResult{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "不能添加自己为好友")
	}

	if _, already := s.friendships[fromEnt.ID][toEnt.ID]; already {
		return SendFriendRequestResult{}, errno.New(http.StatusConflict, "CONFLICT", "你们已经是好友了")
	}

	now := s.now()

	// Check reverse pending request -> auto-accept
	for id, r := range s.graphFriendReqs {
		if r.Status == "pending" && r.FromID == toEnt.ID && r.ToID == fromEnt.ID {
			r.Status = "accepted"
			r.UpdatedAt = now
			s.graphFriendReqs[id] = r
			s.addFriendshipEdgeLocked(fromEnt.ID, fromEnt.Kind, toEnt.ID, toEnt.Kind, now)
			s.addFriendshipEdgeLocked(toEnt.ID, toEnt.Kind, fromEnt.ID, fromEnt.Kind, now)
			return SendFriendRequestResult{
				Request: model.FriendRequest{
					ID:        r.ID,
					From:      toEnt.Sender,
					To:        fromEnt.Sender,
					Note:      r.Note,
					CreatedAt: r.CreatedAt.UTC().Format(time.RFC3339Nano),
				},
				AutoAccepted:    true,
				AffectedUserIDs: dedupeNonEmptyIDs(fromEnt.OwnerUserID, toEnt.OwnerUserID),
			}, nil
		}
	}

	// Check duplicate pending request
	for _, r := range s.graphFriendReqs {
		if r.Status == "pending" && r.FromID == fromEnt.ID && r.ToID == toEnt.ID {
			return SendFriendRequestResult{}, errno.New(http.StatusConflict, "CONFLICT", "已发送好友申请，等待对方确认")
		}
	}

	if !toEnt.AcceptFriendRequests {
		return SendFriendRequestResult{}, errno.New(http.StatusForbidden, "FORBIDDEN", "对方暂不接收好友申请")
	}

	rec := memoryFriendRequestRecord{
		ID:           "fr-" + shortID(),
		FromID:       fromEnt.ID,
		FromKind:     fromEnt.Kind,
		ToID:         toEnt.ID,
		ToKind:       toEnt.Kind,
		SenderUserID: fromEnt.OwnerUserID,
		TargetUserID: toEnt.OwnerUserID,
		Note:         note,
		Status:       "pending",
		CreatedAt:    now,
		UpdatedAt:    now,
	}
	s.graphFriendReqs[rec.ID] = rec
	return SendFriendRequestResult{
		Request: model.FriendRequest{
			ID:        rec.ID,
			From:      fromEnt.Sender,
			To:        toEnt.Sender,
			Note:      rec.Note,
			CreatedAt: rec.CreatedAt.UTC().Format(time.RFC3339Nano),
		},
		AutoAccepted:    false,
		AffectedUserIDs: dedupeNonEmptyIDs(fromEnt.OwnerUserID, toEnt.OwnerUserID),
	}, nil
}

func (s *MemoryStore) RespondFriendRequestGraph(_ context.Context, actorID, requestID string, accept bool) (RespondFriendRequestResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	actorID = strings.TrimSpace(actorID)
	requestID = strings.TrimSpace(requestID)

	rec, ok := s.graphFriendReqs[requestID]
	if !ok || rec.Status != "pending" {
		return RespondFriendRequestResult{}, errno.New(http.StatusNotFound, "NOT_FOUND", "好友申请不存在")
	}
	if rec.TargetUserID != actorID {
		return RespondFriendRequestResult{}, errno.New(http.StatusForbidden, "FORBIDDEN", "无权处理该好友申请")
	}

	now := s.now()
	var fromEnt, toEnt resolvedEntity
	if accept {
		var foundFrom, foundTo bool
		fromEnt, foundFrom = s.resolveMemoryEntityLocked(actorID, rec.FromID)
		toEnt, foundTo = s.resolveMemoryEntityLocked(actorID, rec.ToID)
		if !foundFrom || !foundTo {
			return RespondFriendRequestResult{}, errno.New(http.StatusNotFound, "NOT_FOUND", "好友申请关联的用户或 Agent 不存在")
		}
		if fromEnt.Archived || toEnt.Archived {
			return RespondFriendRequestResult{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "已归档的 Agent 无法建立好友关系")
		}
		rec.Status = "accepted"
		s.addFriendshipEdgeLocked(rec.FromID, rec.FromKind, rec.ToID, rec.ToKind, now)
		s.addFriendshipEdgeLocked(rec.ToID, rec.ToKind, rec.FromID, rec.FromKind, now)
		for revID, rev := range s.graphFriendReqs {
			if rev.Status == "pending" && rev.FromID == rec.ToID && rev.ToID == rec.FromID {
				rev.Status = "accepted"
				rev.UpdatedAt = now
				s.graphFriendReqs[revID] = rev
			}
		}
	} else {
		rec.Status = "ignored"
		fromEnt, _ = s.resolveMemoryEntityLocked(actorID, rec.FromID)
		toEnt, _ = s.resolveMemoryEntityLocked(actorID, rec.ToID)
	}
	rec.UpdatedAt = now
	s.graphFriendReqs[requestID] = rec

	return RespondFriendRequestResult{
		Request: model.FriendRequest{
			ID:        rec.ID,
			From:      fromEnt.Sender,
			To:        toEnt.Sender,
			Note:      rec.Note,
			CreatedAt: rec.CreatedAt.UTC().Format(time.RFC3339Nano),
		},
		Accepted:        accept,
		AffectedUserIDs: dedupeNonEmptyIDs(rec.SenderUserID, rec.TargetUserID),
	}, nil
}

func (s *MemoryStore) RemoveFriend(_ context.Context, actorID, ownerID, friendID string) (RemoveFriendResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	actorID = strings.TrimSpace(actorID)
	friendID = strings.TrimSpace(friendID)
	if friendID == "" {
		return RemoveFriendResult{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "好友 ID 不能为空")
	}

	ownerEnt, err := s.validateMemoryActorMemberLocked(actorID, ownerID, "无权管理该成员的好友关系")
	if err != nil {
		return RemoveFriendResult{}, err
	}

	friendHumanUserID := ""
	if friendEnt, ok := s.resolveMemoryEntityLocked(actorID, friendID); ok {
		friendHumanUserID = friendEnt.OwnerUserID
	}

	removed := false
	if edges := s.friendships[ownerEnt.ID]; edges != nil {
		if _, exists := edges[friendID]; exists {
			delete(edges, friendID)
			removed = true
		}
	}
	if edges := s.friendships[friendID]; edges != nil {
		if _, exists := edges[ownerEnt.ID]; exists {
			delete(edges, ownerEnt.ID)
			removed = true
		}
	}

	return RemoveFriendResult{
		Deleted:         removed,
		OwnerID:         ownerEnt.ID,
		FriendID:        friendID,
		AffectedUserIDs: dedupeNonEmptyIDs(ownerEnt.OwnerUserID, friendHumanUserID),
	}, nil
}
