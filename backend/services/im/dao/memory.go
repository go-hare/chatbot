package dao

import (
	"context"
	"fmt"
	"maps"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"chatbot/backend/pkg/errno"
	"chatbot/backend/services/im/model"
	"github.com/bytedance/gopkg/cloud/metainfo"
	"github.com/google/uuid"
)

type memoryPATRecord struct {
	token     model.PersonalAccessToken
	tokenHash string
}

type groupMemberPref struct {
	Pinned bool
	Muted  bool
}

type MemoryStore struct {
	mu      sync.RWMutex
	nowFunc func() time.Time

	users            map[string]model.HumanSender
	credentials      map[string]model.UserCredential
	pats             map[string]memoryPATRecord
	patByHash        map[string]string
	patOrder         map[string][]string
	settings         map[string]model.UserSettings
	workspaces       map[string]model.Workspace
	workspaceOrder   []string
	workspaceMembers map[string][]model.WorkspaceMember
	workspaceInvites map[string]model.WorkspaceInvite
	workspaceSkills  map[string][]model.SkillEntry

	agents        map[string]model.AgentSender
	allAgentOrder []string            // canonical global agent order
	agentOrder    map[string][]string // workspaceID -> mounted agentIDs
	agentEnvs     map[string]map[string]string
	pairCodes     map[string]model.PairingCode

	groups             map[string]model.ChatGroup
	groupOrder         map[string][]string // workspaceID -> groupIDs
	groupInvites       map[string]memoryGroupInviteRecord
	messages           map[string][]model.ChatMessage
	readSeqByGroupUser map[string]map[string]int64
	groupPrefs         map[string]map[string]groupMemberPref

	issueStatuses map[string][]model.IssueStatusEntry // workspaceID -> statuses
	issues        map[string]model.TeamIssue
	issueOrder    map[string][]string // workspaceID -> issueIDs
	issueSeq      map[string]int      // workspaceID -> monotonic issue counter

	friendsByUser    map[string][]model.Sender
	friendRequests   map[string][]model.FriendRequest
	friendships      map[string]map[string]memoryFriendshipEdge
	graphFriendReqs  map[string]memoryFriendRequestRecord
	groupInvitations map[string][]model.GroupInvitation
	knowledgeFiles   map[string][]model.KnowledgeFile
}

func NewMemoryStore() *MemoryStore {
	s := &MemoryStore{
		users:            make(map[string]model.HumanSender),
		credentials:      make(map[string]model.UserCredential),
		pats:             make(map[string]memoryPATRecord),
		patByHash:        make(map[string]string),
		patOrder:         make(map[string][]string),
		settings:         make(map[string]model.UserSettings),
		workspaces:       make(map[string]model.Workspace),
		workspaceMembers: make(map[string][]model.WorkspaceMember),
		workspaceInvites: make(map[string]model.WorkspaceInvite),
		workspaceSkills:  make(map[string][]model.SkillEntry),
		agents:           make(map[string]model.AgentSender),
		agentOrder:       make(map[string][]string),
		agentEnvs:        make(map[string]map[string]string),
		pairCodes:        make(map[string]model.PairingCode),
		groups:             make(map[string]model.ChatGroup),
		groupOrder:         make(map[string][]string),
		groupInvites:       make(map[string]memoryGroupInviteRecord),
		messages:           make(map[string][]model.ChatMessage),
		readSeqByGroupUser: make(map[string]map[string]int64),
		groupPrefs:         make(map[string]map[string]groupMemberPref),
		issueStatuses:    make(map[string][]model.IssueStatusEntry),
		issues:           make(map[string]model.TeamIssue),
		issueOrder:       make(map[string][]string),
		issueSeq:         make(map[string]int),
		friendsByUser:    make(map[string][]model.Sender),
		friendRequests:   make(map[string][]model.FriendRequest),
		friendships:      make(map[string]map[string]memoryFriendshipEdge),
		graphFriendReqs:  make(map[string]memoryFriendRequestRecord),
		groupInvitations: make(map[string][]model.GroupInvitation),
		knowledgeFiles:   make(map[string][]model.KnowledgeFile),
	}
	s.seedLocked()
	return s
}

func nowISO() string {
	return time.Now().UTC().Format(time.RFC3339Nano)
}

func cloneAgent(a model.AgentSender) model.AgentSender {
	a.ConversationStarters = slices.Clone(a.ConversationStarters)
	a.CustomArgs = slices.Clone(a.CustomArgs)
	a.InvocationTargets = slices.Clone(a.InvocationTargets)
	a.Skills = slices.Clone(a.Skills)
	a.RuntimeSkills = slices.Clone(a.RuntimeSkills)
	a.MountedWorkspaceIDs = slices.Clone(a.MountedWorkspaceIDs)
	return a
}

func cloneGroup(g model.ChatGroup, viewerID string) model.ChatGroup {
	members := make([]model.Sender, len(g.Members))
	for i, m := range g.Members {
		if m.Kind == "human" {
			m.IsSelf = m.ID == viewerID
		}
		members[i] = m
	}
	g.Members = members
	if g.Collab != nil {
		cp := *g.Collab
		g.Collab = &cp
	}
	return g
}

func applyDirectGroupDisplayName(g *model.ChatGroup, viewerID string) {
	viewerID = strings.TrimSpace(viewerID)
	if g == nil || !g.IsDirect || g.IssueID != "" || len(g.Members) != 2 || viewerID == "" {
		return
	}
	var peer *model.Sender
	viewerIsMember := false
	for i := range g.Members {
		if g.Members[i].ID == viewerID {
			viewerIsMember = true
		} else {
			peer = &g.Members[i]
		}
	}
	if viewerIsMember && peer != nil && strings.TrimSpace(peer.Name) != "" {
		g.Name = peer.Name
	}
}

func maxReadSeqFromMessages(msgs []model.ChatMessage, viewerID string) int64 {
	var maxSeq int64
	for _, m := range msgs {
		if m.Seq > maxSeq && (slices.Contains(m.ReadByIDs, viewerID) || m.Sender.ID == viewerID) {
			maxSeq = m.Seq
		}
	}
	return maxSeq
}

func (s *MemoryStore) setGroupMemberReadLocked(groupID, userID string, readSeq int64) int64 {
	userID = strings.TrimSpace(userID)
	if groupID == "" || userID == "" {
		return readSeq
	}
	if readSeq < 0 {
		readSeq = 0
	}
	if s.readSeqByGroupUser == nil {
		s.readSeqByGroupUser = make(map[string]map[string]int64)
	}
	byUser := s.readSeqByGroupUser[groupID]
	if byUser == nil {
		byUser = make(map[string]int64)
		s.readSeqByGroupUser[groupID] = byUser
	}
	if existing, ok := byUser[userID]; ok && existing > readSeq {
		return existing
	}
	byUser[userID] = readSeq
	return readSeq
}

func (s *MemoryStore) setGroupMemberPrefLocked(groupID, userID string, pinned, muted *bool) {
	userID = strings.TrimSpace(userID)
	if groupID == "" || userID == "" || (pinned == nil && muted == nil) {
		return
	}
	if s.groupPrefs == nil {
		s.groupPrefs = make(map[string]map[string]groupMemberPref)
	}
	byUser := s.groupPrefs[groupID]
	if byUser == nil {
		byUser = make(map[string]groupMemberPref)
		s.groupPrefs[groupID] = byUser
	}
	pref := byUser[userID]
	if pinned != nil {
		pref.Pinned = *pinned
	}
	if muted != nil {
		pref.Muted = *muted
	}
	byUser[userID] = pref
}

func (s *MemoryStore) hydrateGroupLocked(g model.ChatGroup, viewerID string) model.ChatGroup {
	out := cloneGroup(g, viewerID)
	for i := range out.Members {
		m := out.Members[i]
		if m.Kind == "human" {
			if u, ok := s.users[m.ID]; ok {
				out.Members[i] = model.SenderFromHuman(u, viewerID)
			}
		} else if a, ok := s.agents[m.ID]; ok {
			out.Members[i] = model.SenderFromAgent(a)
		}
	}

	trimmedViewer := strings.TrimSpace(viewerID)
	out.Pinned = false
	out.Muted = false
	if trimmedViewer != "" {
		if byUser, ok := s.groupPrefs[out.ID]; ok {
			if pref, has := byUser[trimmedViewer]; has {
				out.Pinned = pref.Pinned
				out.Muted = pref.Muted
			}
		}
	}
	var viewerReadSeq int64
	switch {
	case out.LastSeq <= 0:
		viewerReadSeq = 0
	case trimmedViewer == "":
		viewerReadSeq = out.ReadSeq
	default:
		if byUser, ok := s.readSeqByGroupUser[out.ID]; ok {
			if cur, has := byUser[trimmedViewer]; has {
				viewerReadSeq = cur
			} else {
				viewerReadSeq = maxReadSeqFromMessages(s.messages[out.ID], trimmedViewer)
			}
		} else {
			viewerReadSeq = maxReadSeqFromMessages(s.messages[out.ID], trimmedViewer)
		}
	}
	if viewerReadSeq < 0 {
		viewerReadSeq = 0
	}
	if viewerReadSeq > out.LastSeq {
		viewerReadSeq = out.LastSeq
	}
	unread := out.LastSeq - viewerReadSeq
	if unread < 0 {
		unread = 0
	}
	out.ReadSeq = viewerReadSeq
	out.UnreadCount = int32(unread)
	applyDirectGroupDisplayName(&out, trimmedViewer)
	return out
}

func cloneMessage(m model.ChatMessage, viewerID string) model.ChatMessage {
	if m.Sender.Kind == "human" {
		m.Sender.IsSelf = m.Sender.ID == viewerID
	}
	m.Parts = slices.Clone(m.Parts)
	m.Attachments = slices.Clone(m.Attachments)
	m.ReadByIDs = slices.Clone(m.ReadByIDs)
	if len(m.Reactions) > 0 {
		rx := make([]model.MessageReaction, len(m.Reactions))
		for i, r := range m.Reactions {
			rx[i] = model.MessageReaction{Emoji: r.Emoji, MemberIDs: slices.Clone(r.MemberIDs)}
		}
		m.Reactions = rx
	}
	if m.ReplyToSeq != nil {
		v := *m.ReplyToSeq
		m.ReplyToSeq = &v
	}
	return m
}

func cloneIssue(issue model.TeamIssue) model.TeamIssue {
	issue.AssigneeIDs = slices.Clone(issue.AssigneeIDs)
	return issue
}

func (s *MemoryStore) ensureUserLocked(userID string) model.HumanSender {
	if userID == "" {
		userID = "user-self"
	}
	if u, ok := s.users[userID]; ok {
		return u
	}
	u := model.HumanSender{
		ID:                   userID,
		Name:                 userID,
		AcceptFriendRequests: true,
		CardCode:             "u-" + shortID(),
	}
	s.users[userID] = u
	s.settings[userID] = defaultUserSettings()
	return u
}

func (s *MemoryStore) resolveSenderLocked(id, viewerID string) (model.Sender, bool) {
	if u, ok := s.users[id]; ok {
		return model.SenderFromHuman(u, viewerID), true
	}
	if a, ok := s.agents[id]; ok {
		return model.SenderFromAgent(a), true
	}
	return model.Sender{}, false
}

func isGlobalScope(workspaceID string) bool {
	trimmed := strings.TrimSpace(workspaceID)
	return trimmed == "" || strings.EqualFold(trimmed, "all") || trimmed == "*"
}

type groupAccessMode int

const (
	groupAccessRead groupAccessMode = iota
	groupAccessMember
	groupAccessOwner
)

func (s *MemoryStore) isWorkspaceMemberLocked(workspaceID, userID string) bool {
	for _, m := range s.workspaceMembers[workspaceID] {
		if m.UserID == userID {
			return true
		}
	}
	return false
}

func (s *MemoryStore) isWorkspaceOwnerLocked(workspaceID, userID string) bool {
	for _, m := range s.workspaceMembers[workspaceID] {
		if m.UserID == userID && m.Role == "owner" {
			return true
		}
	}
	return false
}

func (s *MemoryStore) requireWorkspaceMemberLocked(workspaceID, actorID string) error {
	actor := strings.TrimSpace(actorID)
	if actor == "" {
		return nil
	}
	if !s.isWorkspaceMemberLocked(workspaceID, actor) {
		return errno.New(http.StatusForbidden, "FORBIDDEN", "您不是该工作空间成员")
	}
	return nil
}

func (s *MemoryStore) actorOwnsGroupMemberLocked(g model.ChatGroup, memberID, actorID string) bool {
	if actorID == "" || memberID == "" {
		return false
	}
	if ag, ok := s.agents[memberID]; ok && ag.OwnerID == actorID {
		return true
	}
	for _, m := range g.Members {
		if m.ID == memberID && m.OwnerID == actorID {
			return true
		}
	}
	return false
}

func (s *MemoryStore) requireGroupAccessLocked(g model.ChatGroup, actorID string, mode groupAccessMode) error {
	actor := strings.TrimSpace(actorID)
	if actor == "" {
		return nil
	}
	isOwner := g.OwnerID != "" && g.OwnerID == actor
	isDirectMember := false
	ownsGroupAgent := false
	for _, m := range g.Members {
		if m.ID == actor {
			isDirectMember = true
		}
		if m.OwnerID == actor {
			ownsGroupAgent = true
		} else if ag, ok := s.agents[m.ID]; ok && ag.OwnerID == actor {
			ownsGroupAgent = true
		}
	}
	hasMembership := isOwner || isDirectMember || ownsGroupAgent
	switch mode {
	case groupAccessRead:
		if hasMembership {
			return nil
		}
		if !g.IsDirect && !strings.EqualFold(strings.TrimSpace(g.Visibility), "private") && s.isWorkspaceMemberLocked(g.WorkspaceID, actor) {
			return nil
		}
		return errno.New(http.StatusForbidden, "FORBIDDEN", "无权访问该群聊")
	case groupAccessMember:
		if hasMembership {
			return nil
		}
		return errno.New(http.StatusForbidden, "FORBIDDEN", "您不是该群聊成员")
	case groupAccessOwner:
		if g.OwnerID != "" {
			if isOwner {
				return nil
			}
			return errno.New(http.StatusForbidden, "FORBIDDEN", "仅群主可执行此操作")
		}
		if hasMembership || s.isWorkspaceOwnerLocked(g.WorkspaceID, actor) {
			return nil
		}
		return errno.New(http.StatusForbidden, "FORBIDDEN", "仅群主可执行此操作")
	default:
		return errno.New(http.StatusForbidden, "FORBIDDEN", "无权访问该群聊")
	}
}

func (s *MemoryStore) canRemoveGroupMemberLocked(g model.ChatGroup, targetMemberID, actorID string) error {
	if err := s.requireGroupAccessLocked(g, actorID, groupAccessMember); err != nil {
		return err
	}
	actor := strings.TrimSpace(actorID)
	if actor == "" {
		return nil
	}
	if targetMemberID == actor || s.actorOwnsGroupMemberLocked(g, targetMemberID, actor) {
		return nil
	}
	if g.OwnerID != "" && g.OwnerID != actor {
		return errno.New(http.StatusForbidden, "FORBIDDEN", "仅群主可移出其他成员")
	}
	return nil
}

func (s *MemoryStore) userWorkspaceIDsLocked(actorID string) []string {
	out := make([]string, 0, len(s.workspaceOrder))
	for _, id := range s.workspaceOrder {
		if actorID == "" || s.isWorkspaceMemberLocked(id, actorID) {
			out = append(out, id)
		}
	}
	if len(out) == 0 && len(s.workspaceOrder) > 0 {
		if _, ok := s.workspaces["ws-default"]; ok {
			out = append(out, "ws-default")
		}
	}
	return out
}

func (s *MemoryStore) resolveGroupLocked(workspaceID, groupID string) (model.ChatGroup, error) {
	if isGlobalScope(workspaceID) {
		g, ok := s.groups[groupID]
		if !ok {
			return model.ChatGroup{}, errno.New(http.StatusNotFound, "NOT_FOUND", "群聊不存在")
		}
		return g, nil
	}
	ws, err := s.ensureWorkspaceLocked(workspaceID)
	if err != nil {
		return model.ChatGroup{}, err
	}
	g, ok := s.groups[groupID]
	if !ok || g.WorkspaceID != ws.ID {
		return model.ChatGroup{}, errno.New(http.StatusNotFound, "NOT_FOUND", "群聊不存在")
	}
	return g, nil
}

func (s *MemoryStore) resolveAgentLocked(workspaceID, agentID string) (model.AgentSender, error) {
	if !isGlobalScope(workspaceID) {
		if _, err := s.ensureWorkspaceLocked(workspaceID); err != nil {
			return model.AgentSender{}, err
		}
	}
	ag, ok := s.agents[agentID]
	if !ok {
		return model.AgentSender{}, errno.New(http.StatusNotFound, "NOT_FOUND", "Agent 不存在")
	}
	return ag, nil
}

func (s *MemoryStore) now() time.Time {
	if s != nil && s.nowFunc != nil {
		return s.nowFunc().UTC()
	}
	return time.Now().UTC()
}

func (s *MemoryStore) SetClock(fn func() time.Time) {
	if s == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.nowFunc = fn
}

func parseTimestamp(ts string) time.Time {
	if t, err := time.Parse(time.RFC3339Nano, ts); err == nil {
		return t
	}
	if t, err := time.Parse(time.RFC3339, ts); err == nil {
		return t
	}
	return time.Time{}
}

func isExpiredTimestamp(expiresAt string, now time.Time) bool {
	trimmed := strings.TrimSpace(expiresAt)
	if trimmed == "" {
		return false
	}
	t := parseTimestamp(trimmed)
	if t.IsZero() {
		return false
	}
	return now.After(t)
}

func sortGroupsByUpdatedAtDesc(groups []model.ChatGroup) {
	slices.SortStableFunc(groups, func(a, b model.ChatGroup) int {
		ta, tb := parseTimestamp(a.UpdatedAt), parseTimestamp(b.UpdatedAt)
		if !ta.Equal(tb) {
			if ta.After(tb) {
				return -1
			}
			return 1
		}
		return strings.Compare(b.UpdatedAt, a.UpdatedAt)
	})
}

func (s *MemoryStore) ensureWorkspaceLocked(workspaceID string) (model.Workspace, error) {
	if workspaceID == "" {
		workspaceID = "ws-default"
	}
	ws, ok := s.workspaces[workspaceID]
	if !ok {
		return model.Workspace{}, errno.New(http.StatusNotFound, "NOT_FOUND", "工作空间不存在")
	}
	return ws, nil
}

func shortID() string {
	return strings.ReplaceAll(uuid.NewString(), "-", "")[:8]
}

// ============================================================================
// Workspaces
// ============================================================================

func (s *MemoryStore) ListWorkspaces(_ context.Context, actorID string) ([]model.Workspace, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	wsIDs := s.userWorkspaceIDsLocked(actorID)
	out := make([]model.Workspace, 0, len(wsIDs))
	for _, id := range wsIDs {
		if ws, ok := s.workspaces[id]; ok {
			out = append(out, ws)
		}
	}
	return out, nil
}

func (s *MemoryStore) IsWorkspaceMember(_ context.Context, workspaceID, userID string) (bool, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	ws, err := s.ensureWorkspaceLocked(workspaceID)
	if err != nil {
		return false, err
	}
	return s.isWorkspaceMemberLocked(ws.ID, userID), nil
}

func (s *MemoryStore) CreateWorkspace(_ context.Context, actorID, name, description, issuePrefix string) (model.Workspace, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	user := s.ensureUserLocked(actorID)
	id := "ws-" + shortID()
	slug := strings.ToLower(strings.ReplaceAll(strings.TrimSpace(name), " ", "-"))
	if slug == "" {
		slug = id
	}
	ws := model.Workspace{
		ID:          id,
		Name:        name,
		Slug:        slug,
		Description: description,
		IssuePrefix: issuePrefix,
		CreatedAt:   nowISO(),
		Kind:        "team",
	}
	s.workspaces[id] = ws
	s.workspaceOrder = append(s.workspaceOrder, id)
	s.workspaceMembers[id] = []model.WorkspaceMember{
		{
			ID:          "wm-" + shortID(),
			WorkspaceID: id,
			UserID:      user.ID,
			Name:        user.Name,
			Avatar:      user.Avatar,
			Role:        "owner",
			CreatedAt:   ws.CreatedAt,
		},
	}
	s.issueStatuses[id] = defaultStatusesForWorkspace(id)
	s.workspaceSkills[id] = defaultWorkspaceSkills(id)
	return ws, nil
}

func (s *MemoryStore) UpdateWorkspace(_ context.Context, workspaceID string, patch UpdateWorkspacePatch) (model.Workspace, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ws, err := s.ensureWorkspaceLocked(workspaceID)
	if err != nil {
		return model.Workspace{}, err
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
	s.workspaces[ws.ID] = ws
	return ws, nil
}

func (s *MemoryStore) ListWorkspaceMembers(_ context.Context, workspaceID string) ([]model.WorkspaceMember, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	ws, err := s.ensureWorkspaceLocked(workspaceID)
	if err != nil {
		return nil, err
	}
	members := slices.Clone(s.workspaceMembers[ws.ID])
	for i := range members {
		if u, ok := s.users[members[i].UserID]; ok {
			members[i].Name = u.Name
			members[i].Avatar = u.Avatar
		}
	}
	return members, nil
}

func (s *MemoryStore) CreateWorkspaceInvite(_ context.Context, workspaceID string) (model.WorkspaceInvite, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ws, err := s.ensureWorkspaceLocked(workspaceID)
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
		if _, exists := s.workspaceInvites[code]; exists {
			continue
		}
		inv := model.WorkspaceInvite{
			Code:        code,
			WorkspaceID: ws.ID,
			ExpiresAt:   expiresAt,
		}
		s.workspaceInvites[code] = inv
		return inv, nil
	}
	return model.WorkspaceInvite{}, errno.New(http.StatusInternalServerError, "INTERNAL_SERVER_ERROR", "生成空间邀请码失败，请重试")
}

func (s *MemoryStore) JoinWorkspace(_ context.Context, actorID, code string) (model.Workspace, model.WorkspaceMember, error) {
	normalized := strings.ToUpper(strings.TrimSpace(code))
	if err := validateCodeLength(normalized, "邀请码长度超出限制"); err != nil {
		return model.Workspace{}, model.WorkspaceMember{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	inv, ok := s.workspaceInvites[normalized]
	if !ok {
		return model.Workspace{}, model.WorkspaceMember{}, errno.New(http.StatusNotFound, "NOT_FOUND", "邀请码无效或已过期")
	}
	if isInviteExpired(inv.ExpiresAt, s.now()) {
		return model.Workspace{}, model.WorkspaceMember{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "邀请码已过期")
	}
	ws, err := s.ensureWorkspaceLocked(inv.WorkspaceID)
	if err != nil {
		return model.Workspace{}, model.WorkspaceMember{}, err
	}
	if ws.Kind == "personal" {
		return model.Workspace{}, model.WorkspaceMember{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "个人空间不支持通过邀请链接加入")
	}
	user := s.ensureUserLocked(actorID)
	for _, m := range s.workspaceMembers[ws.ID] {
		if m.UserID == user.ID {
			return ws, m, nil
		}
	}
	member := model.WorkspaceMember{
		ID:          "wm-" + shortID(),
		WorkspaceID: ws.ID,
		UserID:      user.ID,
		Name:        user.Name,
		Avatar:      user.Avatar,
		Role:        "member",
		CreatedAt:   nowISO(),
	}
	s.workspaceMembers[ws.ID] = append(s.workspaceMembers[ws.ID], member)
	return ws, member, nil
}

func validateRemoveWorkspaceMember(wsKind, actorID, targetUserID string, actor, target *model.WorkspaceMember) error {
	if wsKind == "personal" {
		return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "个人空间不支持移出成员")
	}
	if actor == nil {
		return errno.New(http.StatusForbidden, "FORBIDDEN", "您不是该组织成员")
	}
	if target == nil {
		return errno.New(http.StatusNotFound, "NOT_FOUND", "该成员不在当前组织中")
	}
	if target.Role == "owner" {
		return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "不能移出组织所有者")
	}
	allowed := actorID == targetUserID ||
		actor.Role == "owner" ||
		(actor.Role == "admin" && target.Role == "member")
	if !allowed {
		return errno.New(http.StatusForbidden, "FORBIDDEN", "仅组织所有者或管理员可移出其他成员")
	}
	return nil
}

func (s *MemoryStore) RemoveWorkspaceMember(_ context.Context, workspaceID, actorID, targetUserID string) ([]string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	wsID := strings.TrimSpace(workspaceID)
	actorID = strings.TrimSpace(actorID)
	targetUserID = strings.TrimSpace(targetUserID)

	ws, ok := s.workspaces[wsID]
	if !ok {
		return nil, errno.New(http.StatusNotFound, "NOT_FOUND", "工作空间不存在")
	}

	members := s.workspaceMembers[ws.ID]
	var actorMember, targetMember *model.WorkspaceMember
	targetIdx := -1
	for i := range members {
		if members[i].UserID == actorID {
			m := members[i]
			actorMember = &m
		}
		if members[i].UserID == targetUserID {
			m := members[i]
			targetMember = &m
			targetIdx = i
		}
	}

	if err := validateRemoveWorkspaceMember(ws.Kind, actorID, targetUserID, actorMember, targetMember); err != nil {
		return nil, err
	}

	s.workspaceMembers[ws.ID] = slices.Delete(slices.Clone(members), targetIdx, targetIdx+1)

	unmountedAgentIDs := []string{}
	for id, ag := range s.agents {
		if ag.OwnerID != targetUserID {
			continue
		}
		mountedIdx := slices.Index(ag.MountedWorkspaceIDs, ws.ID)
		orderIdx := slices.Index(s.agentOrder[ws.ID], id)
		if mountedIdx < 0 && orderIdx < 0 {
			continue
		}
		if mountedIdx >= 0 {
			ag.MountedWorkspaceIDs = slices.Delete(slices.Clone(ag.MountedWorkspaceIDs), mountedIdx, mountedIdx+1)
			s.agents[id] = ag
		}
		if orderIdx >= 0 {
			s.agentOrder[ws.ID] = slices.Delete(slices.Clone(s.agentOrder[ws.ID]), orderIdx, orderIdx+1)
		}
		unmountedAgentIDs = append(unmountedAgentIDs, id)
	}
	slices.Sort(unmountedAgentIDs)

	removeIDs := make(map[string]bool, 1+len(unmountedAgentIDs))
	removeIDs[targetUserID] = true
	for _, id := range unmountedAgentIDs {
		removeIDs[id] = true
	}
	now := nowISO()
	wsGroupIDs := make(map[string]bool, len(s.groupOrder[ws.ID]))
	for _, groupID := range s.groupOrder[ws.ID] {
		wsGroupIDs[groupID] = true
		g, exists := s.groups[groupID]
		if !exists {
			continue
		}
		next := make([]model.Sender, 0, len(g.Members))
		changed := false
		for _, m := range g.Members {
			if removeIDs[m.ID] {
				changed = true
				continue
			}
			next = append(next, m)
		}
		if changed {
			g.Members = next
			g.UpdatedAt = now
			s.groups[groupID] = g
		}
	}
	revokedAt := s.now().UTC().Format(time.RFC3339)
	for code, rec := range s.groupInvites {
		if wsGroupIDs[rec.GroupID] && rec.CreatedBy == targetUserID && strings.TrimSpace(rec.RevokedAt) == "" {
			rec.RevokedAt = revokedAt
			s.groupInvites[code] = rec
		}
	}
	return unmountedAgentIDs, nil
}

// ============================================================================
// User & Settings
// ============================================================================

func (s *MemoryStore) GetUser(_ context.Context, userID string) (model.HumanSender, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	u := s.ensureUserLocked(userID)
	u.IsSelf = true
	return u, nil
}

func (s *MemoryStore) UpdateUserProfile(_ context.Context, userID string, patch UpdateUserProfilePatch) (model.HumanSender, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	u := s.ensureUserLocked(userID)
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
	s.users[u.ID] = u
	u.IsSelf = true
	return u, nil
}

func (s *MemoryStore) GetUserSettings(_ context.Context, userID string) (model.UserSettings, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	u := s.ensureUserLocked(userID)
	st, ok := s.settings[u.ID]
	if !ok {
		st = defaultUserSettings()
		s.settings[u.ID] = st
	}
	return st, nil
}

func (s *MemoryStore) UpdateUserSettings(_ context.Context, userID string, patch UpdateUserSettingsPatch) (model.UserSettings, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	u := s.ensureUserLocked(userID)
	st, ok := s.settings[u.ID]
	if !ok {
		st = defaultUserSettings()
	}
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
	s.settings[u.ID] = st
	return st, nil
}

// ============================================================================
// Groups
// ============================================================================

func isGroupMember(g model.ChatGroup, viewerID string) bool {
	for _, m := range g.Members {
		if m.ID == viewerID {
			return true
		}
	}
	return false
}

func isGroupVisibleToViewer(g model.ChatGroup, viewerID string) bool {
	trimmedViewer := strings.TrimSpace(viewerID)
	if trimmedViewer == "" {
		return true
	}
	if g.IsDirect || strings.EqualFold(strings.TrimSpace(g.Visibility), "private") {
		return isGroupMember(g, trimmedViewer)
	}
	return true
}

func (s *MemoryStore) ListGroups(_ context.Context, workspaceID, viewerID string) ([]model.ChatGroup, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	trimmedViewer := strings.TrimSpace(viewerID)
	if isGlobalScope(workspaceID) {
		wsIDs := s.userWorkspaceIDsLocked(trimmedViewer)
		seen := make(map[string]bool)
		out := make([]model.ChatGroup, 0)
		for _, wsID := range wsIDs {
			for _, id := range s.groupOrder[wsID] {
				if g, ok := s.groups[id]; ok && !seen[id] && isGroupVisibleToViewer(g, trimmedViewer) {
					seen[id] = true
					out = append(out, s.hydrateGroupLocked(g, viewerID))
				}
			}
		}
		if trimmedViewer != "" {
			for _, wsID := range s.workspaceOrder {
				for _, id := range s.groupOrder[wsID] {
					if g, ok := s.groups[id]; ok && !seen[id] && isGroupMember(g, trimmedViewer) {
						seen[id] = true
						out = append(out, s.hydrateGroupLocked(g, viewerID))
					}
				}
			}
		}
		sortGroupsByUpdatedAtDesc(out)
		return out, nil
	}
	ws, err := s.ensureWorkspaceLocked(workspaceID)
	if err != nil {
		return nil, err
	}
	ids := s.groupOrder[ws.ID]
	wsMember := trimmedViewer == "" || s.isWorkspaceMemberLocked(ws.ID, trimmedViewer)
	out := make([]model.ChatGroup, 0, len(ids))
	for _, id := range ids {
		if g, ok := s.groups[id]; ok && isGroupVisibleToViewer(g, trimmedViewer) {
			if !wsMember && !isGroupMember(g, trimmedViewer) {
				continue
			}
			out = append(out, s.hydrateGroupLocked(g, viewerID))
		}
	}
	sortGroupsByUpdatedAtDesc(out)
	return out, nil
}

func (s *MemoryStore) GetGroup(_ context.Context, workspaceID, groupID, viewerID string) (model.ChatGroup, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	g, err := s.resolveGroupLocked(workspaceID, groupID)
	if err != nil {
		return model.ChatGroup{}, err
	}
	if err := s.requireGroupAccessLocked(g, viewerID, groupAccessRead); err != nil {
		return model.ChatGroup{}, err
	}
	return s.hydrateGroupLocked(g, viewerID), nil
}

func directChatPairKey(a, b string) string {
	if a > b {
		a, b = b, a
	}
	return "dm:" + a + ":" + b
}

func matchesDirectPairMembers(members []model.Sender, actorID, peerID string) bool {
	if len(members) != 2 {
		return false
	}
	m0, m1 := members[0].ID, members[1].ID
	return (m0 == actorID && m1 == peerID) || (m0 == peerID && m1 == actorID)
}

func isBetterDirectMatch(candidate, current model.ChatGroup) bool {
	if candidate.IsDirect != current.IsDirect {
		return candidate.IsDirect
	}
	tc, tcur := parseTimestamp(candidate.UpdatedAt), parseTimestamp(current.UpdatedAt)
	if !tc.Equal(tcur) {
		return tc.After(tcur)
	}
	if candidate.UpdatedAt != current.UpdatedAt {
		return candidate.UpdatedAt > current.UpdatedAt
	}
	return candidate.ID < current.ID
}

func (s *MemoryStore) findDirectGroupLocked(actorID, peerID string) (model.ChatGroup, bool) {
	var best model.ChatGroup
	found := false
	for _, wsID := range s.workspaceOrder {
		for _, id := range s.groupOrder[wsID] {
			g, ok := s.groups[id]
			if !ok || g.IssueID != "" || !matchesDirectPairMembers(g.Members, actorID, peerID) {
				continue
			}
			if !found || isBetterDirectMatch(g, best) {
				best = g
				found = true
			}
		}
	}
	return best, found
}

func (s *MemoryStore) CreateGroup(_ context.Context, in CreateGroupInput) (model.ChatGroup, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ws, err := s.ensureWorkspaceLocked(in.WorkspaceID)
	if err != nil {
		return model.ChatGroup{}, err
	}
	if err := s.requireWorkspaceMemberLocked(ws.ID, in.ActorID); err != nil {
		return model.ChatGroup{}, err
	}
	actor := s.ensureUserLocked(in.ActorID)
	seen := map[string]bool{actor.ID: true}
	members := []model.Sender{model.SenderFromHuman(actor, actor.ID)}
	for _, id := range append(slices.Clone(in.MemberIDs), in.AgentIDs...) {
		if id == "" || seen[id] {
			continue
		}
		if sender, ok := s.resolveSenderLocked(id, actor.ID); ok {
			seen[id] = true
			members = append(members, sender)
		}
	}
	if in.IsDirect && len(members) == 2 {
		peerID := members[1].ID
		if existing, ok := s.findDirectGroupLocked(actor.ID, peerID); ok {
			return s.hydrateGroupLocked(existing, actor.ID), nil
		}
	}
	now := nowISO()
	id := "grp-" + shortID()
	collab := in.Collab
	if collab == nil {
		collab = &model.GroupCollabConfig{Mode: "none"}
	}
	g := model.ChatGroup{
		ID:          id,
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
	s.groups[id] = g
	s.groupOrder[ws.ID] = append([]string{id}, s.groupOrder[ws.ID]...)
	s.messages[id] = nil
	return s.hydrateGroupLocked(g, actor.ID), nil
}

func (s *MemoryStore) UpdateGroup(_ context.Context, workspaceID, groupID, viewerID string, patch UpdateGroupPatch) (model.ChatGroup, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	g, err := s.resolveGroupLocked(workspaceID, groupID)
	if err != nil {
		return model.ChatGroup{}, err
	}
	if err := s.requireGroupAccessLocked(g, viewerID, groupAccessMember); err != nil {
		return model.ChatGroup{}, err
	}
	sharedChanged := false
	if patch.Name != nil {
		g.Name = *patch.Name
		sharedChanged = true
	}
	if patch.Topic != nil {
		g.Topic = *patch.Topic
		sharedChanged = true
	}
	if patch.Rules != nil {
		g.Rules = *patch.Rules
		sharedChanged = true
	}
	if patch.Category != nil {
		g.Category = *patch.Category
		sharedChanged = true
	}
	if patch.Visibility != nil {
		g.Visibility = *patch.Visibility
		sharedChanged = true
	}
	if patch.JoinEmails != nil {
		g.JoinEmails = *patch.JoinEmails
		sharedChanged = true
	}
	if patch.Collab != nil {
		cp := *patch.Collab
		g.Collab = &cp
		sharedChanged = true
	}
	if patch.Pinned != nil || patch.Muted != nil {
		if actorID := strings.TrimSpace(viewerID); actorID != "" {
			s.setGroupMemberPrefLocked(g.ID, actorID, patch.Pinned, patch.Muted)
		}
	}
	if sharedChanged {
		g.UpdatedAt = nowISO()
		s.groups[groupID] = g
	}
	return s.hydrateGroupLocked(g, viewerID), nil
}

func (s *MemoryStore) AddGroupMember(_ context.Context, workspaceID, groupID, memberID, viewerID string) (model.ChatGroup, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	g, err := s.resolveGroupLocked(workspaceID, groupID)
	if err != nil {
		return model.ChatGroup{}, err
	}
	if err := s.requireGroupAccessLocked(g, viewerID, groupAccessMember); err != nil {
		return model.ChatGroup{}, err
	}
	sender, ok := s.resolveSenderLocked(memberID, viewerID)
	if !ok {
		return model.ChatGroup{}, errno.New(http.StatusNotFound, "NOT_FOUND", "成员不存在")
	}
	for _, m := range g.Members {
		if m.ID == memberID {
			return s.hydrateGroupLocked(g, viewerID), nil
		}
	}
	g.Members = append(g.Members, sender)
	g.UpdatedAt = nowISO()
	s.groups[groupID] = g
	return s.hydrateGroupLocked(g, viewerID), nil
}

func (s *MemoryStore) RemoveGroupMember(_ context.Context, workspaceID, groupID, memberID, viewerID string) (model.ChatGroup, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	g, err := s.resolveGroupLocked(workspaceID, groupID)
	if err != nil {
		return model.ChatGroup{}, err
	}
	if err := s.canRemoveGroupMemberLocked(g, memberID, viewerID); err != nil {
		return model.ChatGroup{}, err
	}
	next := make([]model.Sender, 0, len(g.Members))
	for _, m := range g.Members {
		if m.ID != memberID {
			next = append(next, m)
		}
	}
	g.Members = next
	g.UpdatedAt = nowISO()
	s.groups[groupID] = g
	return s.hydrateGroupLocked(g, viewerID), nil
}

func (s *MemoryStore) deleteGroupCascadeLocked(groupID string) {
	g, exists := s.groups[groupID]
	delete(s.groups, groupID)
	delete(s.messages, groupID)
	delete(s.readSeqByGroupUser, groupID)
	delete(s.groupPrefs, groupID)
	delete(s.knowledgeFiles, groupID)
	for code, rec := range s.groupInvites {
		if rec.GroupID == groupID {
			delete(s.groupInvites, code)
		}
	}
	if exists {
		order := s.groupOrder[g.WorkspaceID]
		next := make([]string, 0, len(order))
		for _, id := range order {
			if id != groupID {
				next = append(next, id)
			}
		}
		s.groupOrder[g.WorkspaceID] = next
	}
}

func (s *MemoryStore) DissolveGroup(_ context.Context, workspaceID, groupID, actorID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	g, err := s.resolveGroupLocked(workspaceID, groupID)
	if err != nil {
		return err
	}
	if err := s.requireGroupAccessLocked(g, actorID, groupAccessOwner); err != nil {
		return err
	}
	s.deleteGroupCascadeLocked(groupID)
	return nil
}

func appendReadByID(ids []string, readerID string) ([]string, bool) {
	readerID = strings.TrimSpace(readerID)
	if readerID == "" || slices.Contains(ids, readerID) {
		return ids, false
	}
	return append(ids, readerID), true
}

func skipSenderRead(ctx context.Context) bool {
	if ctx == nil {
		return false
	}
	v, ok := metainfo.GetPersistentValue(ctx, "skip_sender_read")
	return ok && v == "1"
}

func (s *MemoryStore) MarkGroupRead(_ context.Context, workspaceID, groupID, viewerID string, readSeq int64) (model.ChatGroup, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	g, err := s.resolveGroupLocked(workspaceID, groupID)
	if err != nil {
		return model.ChatGroup{}, err
	}
	if err := s.requireGroupAccessLocked(g, viewerID, groupAccessRead); err != nil {
		return model.ChatGroup{}, err
	}
	clampedReadSeq := readSeq
	if clampedReadSeq < 0 {
		clampedReadSeq = 0
	}
	if clampedReadSeq > g.LastSeq {
		clampedReadSeq = g.LastSeq
	}

	if readerID := strings.TrimSpace(viewerID); readerID != "" {
		targetReadSeq := clampedReadSeq
		hasCursor := false
		if byUser, ok := s.readSeqByGroupUser[g.ID]; ok {
			_, hasCursor = byUser[readerID]
		}
		if !hasCursor {
			legacyMax := maxReadSeqFromMessages(s.messages[g.ID], readerID)
			if legacyMax > g.LastSeq {
				legacyMax = g.LastSeq
			}
			if legacyMax > targetReadSeq {
				targetReadSeq = legacyMax
			}
		}
		effectiveReadSeq := s.setGroupMemberReadLocked(g.ID, readerID, targetReadSeq)
		if effectiveReadSeq > g.LastSeq {
			effectiveReadSeq = g.LastSeq
		}
		if effectiveReadSeq > 0 {
			list := s.messages[g.ID]
			for i := range list {
				if list[i].Seq <= effectiveReadSeq {
					list[i].ReadByIDs, _ = appendReadByID(list[i].ReadByIDs, readerID)
				}
			}
			s.messages[g.ID] = list
		}
	} else {
		if clampedReadSeq > g.ReadSeq {
			g.ReadSeq = clampedReadSeq
		}
		if g.ReadSeq > g.LastSeq {
			g.ReadSeq = g.LastSeq
		}
		unread := g.LastSeq - g.ReadSeq
		if unread < 0 {
			unread = 0
		}
		g.UnreadCount = int32(unread)
		s.groups[groupID] = g
	}
	return s.hydrateGroupLocked(g, viewerID), nil
}

// ============================================================================
// Messages
// ============================================================================

func (s *MemoryStore) ListMessages(_ context.Context, workspaceID, groupID, viewerID string) ([]model.ChatMessage, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	g, err := s.resolveGroupLocked(workspaceID, groupID)
	if err != nil {
		return nil, err
	}
	if err := s.requireGroupAccessLocked(g, viewerID, groupAccessRead); err != nil {
		return nil, err
	}
	list := s.messages[groupID]
	out := make([]model.ChatMessage, len(list))
	for i, m := range list {
		out[i] = cloneMessage(m, viewerID)
	}
	return out, nil
}

func previewOf(senderName, text string) string {
	clean := strings.TrimSpace(strings.ReplaceAll(text, "\n", " "))
	runes := []rune(clean)
	if len(runes) > 48 {
		clean = string(runes[:48]) + "…"
	}
	if senderName == "" {
		return clean
	}
	return senderName + ": " + clean
}

func recalledPreviewOf(senderName string) string {
	name := strings.TrimSpace(senderName)
	if name == "" {
		return "撤回了一条消息"
	}
	return fmt.Sprintf("%s 撤回了一条消息", name)
}

func (s *MemoryStore) SendMessage(_ context.Context, in SendMessageInput) (model.ChatMessage, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	g, err := s.resolveGroupLocked(in.WorkspaceID, in.GroupID)
	if err != nil {
		return model.ChatMessage{}, err
	}
	if err := s.requireGroupAccessLocked(g, in.ActorID, groupAccessMember); err != nil {
		return model.ChatMessage{}, err
	}
	// Idempotency by (group_id, op_key)
	if in.OpKey != "" {
		for _, existing := range s.messages[in.GroupID] {
			if existing.OpKey == in.OpKey {
				dup := cloneMessage(existing, in.ActorID)
				dup.Deduplicated = true
				return dup, nil
			}
		}
	}
	actor := s.ensureUserLocked(in.ActorID)
	sender := model.SenderFromHuman(actor, actor.ID)
	nextSeq := g.LastSeq + 1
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
		GroupID:     in.GroupID,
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
		list := s.messages[g.ID]
		for i := range list {
			if list[i].Seq < nextSeq {
				list[i].ReadByIDs, _ = appendReadByID(list[i].ReadByIDs, actor.ID)
			}
		}
		s.messages[g.ID] = list
	}
	s.messages[g.ID] = append(s.messages[g.ID], msg)
	s.setGroupMemberReadLocked(g.ID, actor.ID, nextSeq)
	g.LastSeq = nextSeq
	g.LastMessagePreview = previewText
	g.UpdatedAt = now
	s.groups[g.ID] = g
	return cloneMessage(msg, in.ActorID), nil
}

func (s *MemoryStore) CreateStreamingMessage(ctx context.Context, workspaceID, groupID, senderID, viewerID string, replyToSeq *int64) (model.ChatMessage, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	g, err := s.resolveGroupLocked(workspaceID, groupID)
	if err != nil {
		return model.ChatMessage{}, err
	}
	if err := s.requireGroupAccessLocked(g, viewerID, groupAccessMember); err != nil {
		return model.ChatMessage{}, err
	}
	sender, ok := s.resolveSenderLocked(senderID, viewerID)
	if !ok {
		return model.ChatMessage{}, errno.New(http.StatusNotFound, "NOT_FOUND", "发送者不存在")
	}
	nextSeq := g.LastSeq + 1
	now := nowISO()
	readByIDs, _ := appendReadByID(nil, sender.ID)
	msg := model.ChatMessage{
		ID:         "msg-" + shortID(),
		GroupID:    g.ID,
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
		list := s.messages[g.ID]
		for i := range list {
			if list[i].Seq < nextSeq {
				list[i].ReadByIDs, _ = appendReadByID(list[i].ReadByIDs, sender.ID)
			}
		}
		s.messages[g.ID] = list
	}
	s.messages[g.ID] = append(s.messages[g.ID], msg)
	g.LastSeq = nextSeq
	g.UpdatedAt = now
	s.groups[g.ID] = g
	return cloneMessage(msg, viewerID), nil
}

func (s *MemoryStore) FinalizeStreamingMessage(_ context.Context, in FinalizeStreamingInput, viewerID string) (model.ChatMessage, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	g, err := s.resolveGroupLocked(in.WorkspaceID, in.GroupID)
	if err != nil {
		return model.ChatMessage{}, err
	}
	if err := s.requireGroupAccessLocked(g, viewerID, groupAccessMember); err != nil {
		return model.ChatMessage{}, err
	}
	list := s.messages[in.GroupID]
	for i := range list {
		if list[i].ID == in.MessageID {
			list[i].Text = in.Text
			list[i].Reasoning = in.Reasoning
			list[i].Summary = in.Summary
			list[i].Parts = slices.Clone(in.Parts)
			list[i].Status = in.Status
			s.messages[in.GroupID] = list
			if in.Text != "" {
				g.LastMessagePreview = previewOf(list[i].Sender.Name, in.Text)
			}
			g.UpdatedAt = nowISO()
			s.groups[in.GroupID] = g
			return cloneMessage(list[i], viewerID), nil
		}
	}
	return model.ChatMessage{}, errno.New(http.StatusNotFound, "NOT_FOUND", "消息不存在")
}

func (s *MemoryStore) RecallMessage(_ context.Context, workspaceID, groupID, actorID string, seq int64) (model.ChatMessage, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	g, err := s.resolveGroupLocked(workspaceID, groupID)
	if err != nil {
		return model.ChatMessage{}, err
	}
	if err := s.requireGroupAccessLocked(g, actorID, groupAccessMember); err != nil {
		return model.ChatMessage{}, err
	}
	list := s.messages[groupID]
	for i := range list {
		if list[i].Seq == seq {
			if list[i].Sender.ID != actorID {
				return model.ChatMessage{}, errno.New(http.StatusForbidden, "FORBIDDEN", "仅消息发送者可撤回该消息")
			}
			list[i].Status = "recalled"
			list[i].Text = ""
			list[i].Reasoning = ""
			list[i].Summary = ""
			list[i].Parts = nil
			list[i].Attachments = nil
			s.messages[groupID] = list
			hasLaterPreview := false
			for j := range list {
				if list[j].Seq > list[i].Seq && (strings.TrimSpace(list[j].Text) != "" || list[j].Status == "recalled") {
					hasLaterPreview = true
					break
				}
			}
			if !hasLaterPreview {
				g.LastMessagePreview = recalledPreviewOf(list[i].Sender.Name)
				g.UpdatedAt = nowISO()
				s.groups[groupID] = g
			}
			return cloneMessage(list[i], actorID), nil
		}
	}
	return model.ChatMessage{}, errno.New(http.StatusNotFound, "NOT_FOUND", "消息不存在")
}

func (s *MemoryStore) ToggleReaction(_ context.Context, workspaceID, groupID, actorID string, seq int64, emoji string) (model.ChatMessage, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	g, err := s.resolveGroupLocked(workspaceID, groupID)
	if err != nil {
		return model.ChatMessage{}, err
	}
	if err := s.requireGroupAccessLocked(g, actorID, groupAccessMember); err != nil {
		return model.ChatMessage{}, err
	}
	list := s.messages[groupID]
	for i := range list {
		if list[i].Seq == seq {
			found := false
			for j := range list[i].Reactions {
				if list[i].Reactions[j].Emoji == emoji {
					found = true
					idx := slices.Index(list[i].Reactions[j].MemberIDs, actorID)
					if idx >= 0 {
						list[i].Reactions[j].MemberIDs = slices.Delete(list[i].Reactions[j].MemberIDs, idx, idx+1)
						if len(list[i].Reactions[j].MemberIDs) == 0 {
							list[i].Reactions = slices.Delete(list[i].Reactions, j, j+1)
						}
					} else {
						list[i].Reactions[j].MemberIDs = append(list[i].Reactions[j].MemberIDs, actorID)
					}
					break
				}
			}
			if !found {
				list[i].Reactions = append(list[i].Reactions, model.MessageReaction{
					Emoji:     emoji,
					MemberIDs: []string{actorID},
				})
			}
			s.messages[groupID] = list
			return cloneMessage(list[i], actorID), nil
		}
	}
	return model.ChatMessage{}, errno.New(http.StatusNotFound, "NOT_FOUND", "消息不存在")
}

// ============================================================================
// Team Issues & Customizable Status Catalog
// ============================================================================

func (s *MemoryStore) ListIssueStatuses(_ context.Context, workspaceID, actorID string, includeArchived bool) ([]model.IssueStatusEntry, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	ws, err := s.ensureWorkspaceLocked(workspaceID)
	if err != nil {
		return nil, err
	}
	if err := s.requireWorkspaceMemberLocked(ws.ID, actorID); err != nil {
		return nil, err
	}
	all := s.issueStatuses[ws.ID]
	out := make([]model.IssueStatusEntry, 0, len(all))
	for _, st := range all {
		if !includeArchived && st.ArchivedAt != "" {
			continue
		}
		out = append(out, st)
	}
	return out, nil
}

func (s *MemoryStore) CreateIssueStatus(_ context.Context, in CreateIssueStatusInput) (model.IssueStatusEntry, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ws, err := s.ensureWorkspaceLocked(in.WorkspaceID)
	if err != nil {
		return model.IssueStatusEntry{}, err
	}
	if err := s.requireWorkspaceMemberLocked(ws.ID, in.ActorID); err != nil {
		return model.IssueStatusEntry{}, err
	}
	list := s.issueStatuses[ws.ID]
	for _, st := range list {
		if st.Key == in.Key {
			return model.IssueStatusEntry{}, errno.New(http.StatusConflict, "CONFLICT", "状态 key 已存在")
		}
	}
	now := nowISO()
	entry := model.IssueStatusEntry{
		ID:          ws.ID + "-st-" + shortID(),
		WorkspaceID: ws.ID,
		Key:         in.Key,
		Name:        in.Name,
		Description: in.Description,
		Category:    in.Category,
		Color:       in.Color,
		Icon:        in.Icon,
		IsSystem:    false,
		Position:    int32(len(list)),
		CreatedAt:   now,
		UpdatedAt:   now,
	}
	s.issueStatuses[ws.ID] = append(list, entry)
	return entry, nil
}

func (s *MemoryStore) UpdateIssueStatus(_ context.Context, workspaceID, statusID, actorID string, patch UpdateIssueStatusPatch) (model.IssueStatusEntry, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ws, err := s.ensureWorkspaceLocked(workspaceID)
	if err != nil {
		return model.IssueStatusEntry{}, err
	}
	if err := s.requireWorkspaceMemberLocked(ws.ID, actorID); err != nil {
		return model.IssueStatusEntry{}, err
	}
	list := s.issueStatuses[ws.ID]
	for i := range list {
		if list[i].ID != statusID {
			continue
		}
		if list[i].IsSystem && patch.Archived != nil && *patch.Archived {
			return model.IssueStatusEntry{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "系统内置状态不可归档")
		}
		if patch.Name != nil {
			list[i].Name = *patch.Name
		}
		if patch.Description != nil {
			list[i].Description = *patch.Description
		}
		if patch.Color != nil {
			list[i].Color = *patch.Color
		}
		if patch.Icon != nil {
			list[i].Icon = *patch.Icon
		}
		if patch.Position != nil {
			list[i].Position = *patch.Position
		}
		if patch.Archived != nil {
			if *patch.Archived {
				active := 0
				for _, st := range list {
					if st.ArchivedAt == "" {
						active++
					}
				}
				if active <= 1 && list[i].ArchivedAt == "" {
					return model.IssueStatusEntry{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "不能归档最后一个活跃状态")
				}
				list[i].ArchivedAt = nowISO()
			} else {
				list[i].ArchivedAt = ""
			}
		}
		list[i].UpdatedAt = nowISO()
		s.issueStatuses[ws.ID] = list
		return list[i], nil
	}
	return model.IssueStatusEntry{}, errno.New(http.StatusNotFound, "NOT_FOUND", "状态不存在")
}

func (s *MemoryStore) ReorderIssueStatuses(_ context.Context, workspaceID, actorID string, statusIDs []string) ([]model.IssueStatusEntry, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ws, err := s.ensureWorkspaceLocked(workspaceID)
	if err != nil {
		return nil, err
	}
	if err := s.requireWorkspaceMemberLocked(ws.ID, actorID); err != nil {
		return nil, err
	}
	list := s.issueStatuses[ws.ID]
	byID := make(map[string]model.IssueStatusEntry, len(list))
	for _, st := range list {
		byID[st.ID] = st
	}
	seen := make(map[string]bool, len(statusIDs))
	reordered := make([]model.IssueStatusEntry, 0, len(list))
	now := nowISO()
	for _, id := range statusIDs {
		st, ok := byID[id]
		if !ok || seen[id] {
			continue
		}
		seen[id] = true
		st.Position = int32(len(reordered))
		st.UpdatedAt = now
		reordered = append(reordered, st)
	}
	for _, st := range list {
		if !seen[st.ID] {
			st.Position = int32(len(reordered))
			reordered = append(reordered, st)
		}
	}
	s.issueStatuses[ws.ID] = reordered
	return slices.Clone(reordered), nil
}

func (s *MemoryStore) DeleteIssueStatus(_ context.Context, workspaceID, statusID, actorID, fallbackStatusKey string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	ws, err := s.ensureWorkspaceLocked(workspaceID)
	if err != nil {
		return err
	}
	if err := s.requireWorkspaceMemberLocked(ws.ID, actorID); err != nil {
		return err
	}
	list := s.issueStatuses[ws.ID]
	targetIdx := -1
	activeCount := 0
	for i, st := range list {
		if st.ArchivedAt == "" {
			activeCount++
		}
		if st.ID == statusID {
			targetIdx = i
		}
	}
	if targetIdx < 0 {
		return errno.New(http.StatusNotFound, "NOT_FOUND", "状态不存在")
	}
	target := list[targetIdx]
	if target.IsSystem {
		return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "系统内置状态不可删除")
	}
	if target.ArchivedAt == "" && activeCount <= 1 {
		return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "不能删除最后一个活跃状态")
	}
	// Resolve fallback status key for migrating existing issues
	fallback := strings.TrimSpace(fallbackStatusKey)
	if fallback == target.Key {
		return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "迁移目标状态不能与被删除状态相同")
	}
	var validFallback string
	for _, st := range list {
		if st.ID == target.ID || st.ArchivedAt != "" {
			continue
		}
		if fallback != "" && st.Key == fallback {
			validFallback = st.Key
			break
		}
		if fallback == "" && validFallback == "" {
			validFallback = st.Key
		}
	}
	if validFallback == "" {
		return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "迁移目标状态无效或已归档")
	}
	// Migrate all issues currently using target.Key atomically
	now := nowISO()
	for _, issueID := range s.issueOrder[ws.ID] {
		issue := s.issues[issueID]
		if issue.Status == target.Key {
			issue.Status = validFallback
			issue.UpdatedAt = now
			s.issues[issueID] = issue
		}
	}
	next := slices.Delete(slices.Clone(list), targetIdx, targetIdx+1)
	for i := range next {
		next[i].Position = int32(i)
	}
	s.issueStatuses[ws.ID] = next
	return nil
}

func (s *MemoryStore) findActiveStatusLocked(workspaceID, key string) (model.IssueStatusEntry, bool) {
	for _, st := range s.issueStatuses[workspaceID] {
		if st.Key == key && st.ArchivedAt == "" {
			return st, true
		}
	}
	return model.IssueStatusEntry{}, false
}

func (s *MemoryStore) ListIssues(_ context.Context, workspaceID, actorID string) ([]model.TeamIssue, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	ws, err := s.ensureWorkspaceLocked(workspaceID)
	if err != nil {
		return nil, err
	}
	if err := s.requireWorkspaceMemberLocked(ws.ID, actorID); err != nil {
		return nil, err
	}
	ids := s.issueOrder[ws.ID]
	out := make([]model.TeamIssue, 0, len(ids))
	for _, id := range ids {
		if issue, ok := s.issues[id]; ok {
			out = append(out, cloneIssue(issue))
		}
	}
	return out, nil
}

func (s *MemoryStore) CreateIssue(_ context.Context, in CreateIssueInput) (model.CreateIssueResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ws, err := s.ensureWorkspaceLocked(in.WorkspaceID)
	if err != nil {
		return model.CreateIssueResult{}, err
	}
	if err := s.requireWorkspaceMemberLocked(ws.ID, in.ActorID); err != nil {
		return model.CreateIssueResult{}, err
	}
	statusKey := strings.TrimSpace(in.Status)
	if statusKey == "" {
		for _, st := range s.issueStatuses[ws.ID] {
			if st.ArchivedAt == "" {
				statusKey = st.Key
				break
			}
		}
	}
	if _, ok := s.findActiveStatusLocked(ws.ID, statusKey); !ok {
		return model.CreateIssueResult{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "任务状态无效或已归档")
	}

	actor := s.ensureUserLocked(in.ActorID)
	dedupAssignees := make([]string, 0, len(in.AssigneeIDs))
	seenAssignee := make(map[string]bool, len(in.AssigneeIDs))
	for _, id := range in.AssigneeIDs {
		id = strings.TrimSpace(id)
		if id == "" || seenAssignee[id] {
			continue
		}
		if _, ok := s.resolveSenderLocked(id, actor.ID); !ok {
			return model.CreateIssueResult{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "指派成员不存在: "+id)
		}
		seenAssignee[id] = true
		dedupAssignees = append(dedupAssignees, id)
	}

	// Determine chat_mode: 1 assignee (human OR agent) -> direct; otherwise -> group
	chatMode := "group"
	if len(dedupAssignees) == 1 {
		chatMode = "direct"
	}

	s.issueSeq[ws.ID]++
	prefix := ws.IssuePrefix
	if prefix == "" {
		prefix = "TASK"
	}
	identifier := fmt.Sprintf("%s-%d", prefix, s.issueSeq[ws.ID])
	now := nowISO()
	issueID := "issue-" + shortID()
	groupID := "grp-" + shortID()

	members := []model.Sender{model.SenderFromHuman(actor, actor.ID)}
	seenMember := map[string]bool{actor.ID: true}
	for _, id := range dedupAssignees {
		if !seenMember[id] {
			if sender, ok := s.resolveSenderLocked(id, actor.ID); ok {
				seenMember[id] = true
				members = append(members, sender)
			}
		}
	}

	openingText := fmt.Sprintf("【%s】%s", identifier, in.Title)
	if strings.TrimSpace(in.Description) != "" {
		openingText += "\n\n" + strings.TrimSpace(in.Description)
	}
	actorSender := model.SenderFromHuman(actor, actor.ID)
	openingMsg := model.ChatMessage{
		ID:        "msg-" + shortID(),
		GroupID:   groupID,
		Seq:       1,
		OpKey:     "issue-open-" + issueID,
		Kind:      "message",
		Sender:    actorSender,
		Text:      openingText,
		ReadByIDs: []string{actor.ID},
		CreatedAt: now,
		Status:    "sent",
	}

	collab := in.Collab
	if collab == nil && chatMode == "group" {
		collab = &model.GroupCollabConfig{Mode: "none"}
	}
	group := model.ChatGroup{
		ID:                 groupID,
		WorkspaceID:        ws.ID,
		Name:               in.Title,
		Topic:              in.Description,
		Category:           "团队任务",
		UnreadCount:        0,
		LastSeq:            1,
		ReadSeq:            1,
		Members:            members,
		Visibility:         "private",
		CreatedAt:          now,
		OwnerID:            actor.ID,
		IsDirect:           chatMode == "direct",
		Collab:             collab,
		LastMessagePreview: previewOf(actorSender.Name, openingText),
		UpdatedAt:          now,
		IssueID:            issueID,
		IssueIdentifier:    identifier,
	}

	issue := model.TeamIssue{
		ID:          issueID,
		WorkspaceID: ws.ID,
		Identifier:  identifier,
		Title:       in.Title,
		Description: in.Description,
		Status:      statusKey,
		Priority:    in.Priority,
		AssigneeIDs: dedupAssignees,
		GroupID:     groupID,
		ChatMode:    chatMode,
		CreatedAt:   now,
		UpdatedAt:   now,
	}

	// Atomic commit of issue + bound group + opening message
	s.issues[issueID] = issue
	s.issueOrder[ws.ID] = append([]string{issueID}, s.issueOrder[ws.ID]...)
	s.groups[groupID] = group
	s.groupOrder[ws.ID] = append([]string{groupID}, s.groupOrder[ws.ID]...)
	s.messages[groupID] = []model.ChatMessage{openingMsg}
	s.setGroupMemberReadLocked(groupID, actor.ID, 1)

	return model.CreateIssueResult{
		Issue:          cloneIssue(issue),
		Group:          s.hydrateGroupLocked(group, actor.ID),
		OpeningMessage: cloneMessage(openingMsg, actor.ID),
	}, nil
}

func (s *MemoryStore) UpdateIssue(_ context.Context, workspaceID, issueID, actorID string, patch UpdateIssuePatch) (model.UpdateIssueResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ws, err := s.ensureWorkspaceLocked(workspaceID)
	if err != nil {
		return model.UpdateIssueResult{}, err
	}
	if err := s.requireWorkspaceMemberLocked(ws.ID, actorID); err != nil {
		return model.UpdateIssueResult{}, err
	}
	issue, ok := s.issues[issueID]
	if !ok || issue.WorkspaceID != ws.ID {
		return model.UpdateIssueResult{}, errno.New(http.StatusNotFound, "NOT_FOUND", "任务不存在")
	}

	var statusChangedTo *model.IssueStatusEntry
	if patch.Status != nil && *patch.Status != issue.Status {
		st, valid := s.findActiveStatusLocked(ws.ID, *patch.Status)
		if !valid {
			return model.UpdateIssueResult{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "任务状态无效或已归档")
		}
		issue.Status = st.Key
		statusChangedTo = &st
	}
	if patch.Title != nil {
		issue.Title = *patch.Title
	}
	if patch.Description != nil {
		issue.Description = *patch.Description
	}
	if patch.Priority != nil {
		issue.Priority = *patch.Priority
	}
	prevAssignees := slices.Clone(issue.AssigneeIDs)
	var (
		newAssigneeSet     map[string]bool
		newAssigneeSenders []model.Sender
	)
	if patch.AssigneeIDs != nil {
		dedup := make([]string, 0, len(*patch.AssigneeIDs))
		seen := make(map[string]bool)
		for _, id := range *patch.AssigneeIDs {
			id = strings.TrimSpace(id)
			if id == "" || seen[id] {
				continue
			}
			sender, valid := s.resolveSenderLocked(id, actorID)
			if !valid {
				return model.UpdateIssueResult{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "指派成员不存在: "+id)
			}
			seen[id] = true
			dedup = append(dedup, id)
			newAssigneeSenders = append(newAssigneeSenders, sender)
		}
		newAssigneeSet = seen
		issue.AssigneeIDs = dedup
		if len(dedup) <= 1 {
			issue.ChatMode = "direct"
		} else {
			issue.ChatMode = "group"
		}
	}

	now := nowISO()
	issue.UpdatedAt = now
	s.issues[issueID] = issue

	var sysMsg *model.ChatMessage
	needGroupSync := issue.GroupID != "" && (patch.Title != nil || patch.Description != nil || patch.AssigneeIDs != nil || statusChangedTo != nil)
	if needGroupSync {
		if g, ok := s.groups[issue.GroupID]; ok {
			groupDirty := false
			if patch.Title != nil && g.Name != *patch.Title {
				g.Name = *patch.Title
				groupDirty = true
			}
			if patch.Description != nil && g.Topic != *patch.Description {
				g.Topic = *patch.Description
				groupDirty = true
			}
			if patch.AssigneeIDs != nil {
				keepOwnerID := strings.TrimSpace(g.OwnerID)
				if keepOwnerID == "" {
					keepOwnerID = strings.TrimSpace(actorID)
				}
				removeIDs := make(map[string]bool)
				for _, prevID := range prevAssignees {
					prevID = strings.TrimSpace(prevID)
					if prevID != "" && prevID != keepOwnerID && !newAssigneeSet[prevID] {
						removeIDs[prevID] = true
					}
				}
				if len(removeIDs) > 0 {
					kept := make([]model.Sender, 0, len(g.Members))
					for _, m := range g.Members {
						if removeIDs[m.ID] {
							groupDirty = true
							continue
						}
						kept = append(kept, m)
					}
					g.Members = kept
				}
				existing := make(map[string]bool, len(g.Members))
				for _, m := range g.Members {
					existing[m.ID] = true
				}
				for _, sender := range newAssigneeSenders {
					if !existing[sender.ID] {
						g.Members = append(g.Members, sender)
						existing[sender.ID] = true
						groupDirty = true
					}
				}
				wantDirect := len(issue.AssigneeIDs) <= 1
				if g.IsDirect != wantDirect {
					g.IsDirect = wantDirect
					groupDirty = true
				}
				if nextCollab, changed := reconcileGroupCollabAfterMemberChange(g.Collab, g.Members); changed {
					g.Collab = nextCollab
					groupDirty = true
				}
			}
			if statusChangedTo != nil {
				actor := s.ensureUserLocked(actorID)
				nextSeq := g.LastSeq + 1
				text := fmt.Sprintf("%s 将 %s 状态更新为「%s」", actor.Name, issue.Identifier, statusChangedTo.Name)
				msg := model.ChatMessage{
					ID:        "msg-" + shortID(),
					GroupID:   g.ID,
					Seq:       nextSeq,
					OpKey:     "issue-status-" + shortID(),
					Kind:      "system",
					Sender:    model.SenderFromHuman(actor, actor.ID),
					Text:      text,
					CreatedAt: now,
					Status:    "sent",
				}
				s.messages[g.ID] = append(s.messages[g.ID], msg)
				g.LastSeq = nextSeq
				g.LastMessagePreview = text
				groupDirty = true
				cp := cloneMessage(msg, actorID)
				sysMsg = &cp
			}
			if groupDirty {
				g.UpdatedAt = now
				s.groups[g.ID] = g
			}
		}
	}

	return model.UpdateIssueResult{
		Issue:         cloneIssue(issue),
		SystemMessage: sysMsg,
	}, nil
}

func (s *MemoryStore) DeleteIssue(_ context.Context, workspaceID, issueID, actorID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	ws, err := s.ensureWorkspaceLocked(workspaceID)
	if err != nil {
		return err
	}
	if err := s.requireWorkspaceMemberLocked(ws.ID, actorID); err != nil {
		return err
	}
	issue, ok := s.issues[issueID]
	if !ok || issue.WorkspaceID != ws.ID {
		return errno.New(http.StatusNotFound, "NOT_FOUND", "任务不存在")
	}
	delete(s.issues, issueID)
	order := s.issueOrder[ws.ID]
	next := make([]string, 0, len(order))
	for _, id := range order {
		if id != issueID {
			next = append(next, id)
		}
	}
	s.issueOrder[ws.ID] = next
	if groupID := strings.TrimSpace(issue.GroupID); groupID != "" {
		s.deleteGroupCascadeLocked(groupID)
	}
	return nil
}

// ============================================================================
// Agents & Skills
// ============================================================================

func (s *MemoryStore) ListAgents(_ context.Context, workspaceID, actorID string) ([]model.AgentSender, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if isGlobalScope(workspaceID) {
		memberWS := make(map[string]bool)
		for _, wsID := range s.userWorkspaceIDsLocked(actorID) {
			memberWS[wsID] = true
		}
		out := make([]model.AgentSender, 0, len(s.allAgentOrder))
		seen := make(map[string]bool, len(s.allAgentOrder))
		for _, id := range s.allAgentOrder {
			if seen[id] {
				continue
			}
			ag, ok := s.agents[id]
			if !ok {
				continue
			}
			visible := ag.OwnerID == actorID
			if !visible {
				for _, mws := range ag.MountedWorkspaceIDs {
					if memberWS[mws] {
						visible = true
						break
					}
				}
			}
			if visible {
				seen[id] = true
				out = append(out, cloneAgent(ag))
			}
		}
		return out, nil
	}
	ws, err := s.ensureWorkspaceLocked(workspaceID)
	if err != nil {
		return nil, err
	}
	if err := s.requireWorkspaceMemberLocked(ws.ID, actorID); err != nil {
		return nil, err
	}
	ids := s.agentOrder[ws.ID]
	out := make([]model.AgentSender, 0, len(ids))
	for _, id := range ids {
		if ag, ok := s.agents[id]; ok {
			out = append(out, cloneAgent(ag))
		}
	}
	return out, nil
}

func platformBadge(platform string) string {
	p := strings.ToLower(strings.TrimSpace(platform))
	switch p {
	case "claude":
		return "Claude"
	case "codex":
		return "Codex"
	case "antigravity":
		return "Antigravity"
	case "opencode":
		return "OpenCode"
	case "kimi":
		return "Kimi"
	case "cursor":
		return "Cursor"
	case "":
		return ""
	default:
		r := []rune(p)
		return strings.ToUpper(string(r[0])) + string(r[1:])
	}
}

func (s *MemoryStore) CreateAgent(_ context.Context, in CreateAgentInput) (model.AgentSender, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	owner := s.ensureUserLocked(in.OwnerID)
	wsIDs := s.userWorkspaceIDsLocked(owner.ID)
	homeWS := ""
	for _, wsID := range wsIDs {
		if w, exists := s.workspaces[wsID]; exists && w.Kind == "personal" {
			homeWS = w.ID
			break
		}
	}
	if homeWS == "" && len(wsIDs) > 0 {
		homeWS = wsIDs[0]
	}

	var targetGroup *model.ChatGroup
	if in.GroupID != "" {
		g, ok := s.groups[in.GroupID]
		if !ok {
			return model.AgentSender{}, errno.New(http.StatusNotFound, "NOT_FOUND", "群聊不存在")
		}
		if !slices.Contains(wsIDs, g.WorkspaceID) {
			return model.AgentSender{}, errno.New(http.StatusForbidden, "FORBIDDEN", "无权访问该群聊")
		}
		isMember := false
		for _, m := range g.Members {
			if m.ID == owner.ID {
				isMember = true
				break
			}
		}
		if !isMember {
			return model.AgentSender{}, errno.New(http.StatusForbidden, "FORBIDDEN", "您不是该群聊成员，无法将 Agent 加入此群聊")
		}
		targetGroup = &g
	}

	platform := strings.ToLower(strings.TrimSpace(in.Platform))
	badge := platformBadge(platform)
	mounted := make([]string, 0, 2)
	var targets []model.InvocationTarget
	if homeWS != "" {
		mounted = append(mounted, homeWS)
		targets = append(targets, model.InvocationTarget{TargetType: "workspace", TargetID: homeWS})
	}
	if targetGroup != nil && targetGroup.WorkspaceID != "" && !slices.Contains(mounted, targetGroup.WorkspaceID) {
		mounted = append(mounted, targetGroup.WorkspaceID)
		targets = append(targets, model.InvocationTarget{TargetType: "workspace", TargetID: targetGroup.WorkspaceID})
	}

	id := "agent-" + shortID()
	ag := model.AgentSender{
		ID:                    id,
		WorkspaceID:           homeWS,
		OwnerID:               owner.ID,
		OwnerName:             owner.Name,
		Name:                  in.Name,
		Platform:              platform,
		Badge:                 badge,
		WakeState:             "offline",
		WakeModeKind:          "oncall",
		Intro:                 in.Intro,
		Instructions:          in.Instructions,
		RuntimeID:             in.RuntimeID,
		Model:                 in.Model,
		ThinkingLevel:         "medium",
		MaxConcurrentTasks:    DefaultAgentMaxConcurrentTasks,
		PermissionMode:        "public_to",
		InvocationTargets:     targets,
		ToolDetailsVisibility: "everyone",
		AcceptFriendRequests:  true,
		CardCode:              "ag-" + shortID()[:4],
		MountedWorkspaceIDs:   mounted,
	}
	s.agents[id] = ag
	s.allAgentOrder = append(s.allAgentOrder, id)
	for _, mws := range mounted {
		if !slices.Contains(s.agentOrder[mws], id) {
			s.agentOrder[mws] = append(s.agentOrder[mws], id)
		}
	}
	if targetGroup != nil {
		targetGroup.Members = append(targetGroup.Members, model.SenderFromAgent(ag))
		targetGroup.UpdatedAt = nowISO()
		s.groups[targetGroup.ID] = *targetGroup
	}
	return cloneAgent(ag), nil
}

func (s *MemoryStore) GetAgent(_ context.Context, workspaceID, agentID string) (model.AgentSender, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	ag, err := s.resolveAgentLocked(workspaceID, agentID)
	if err != nil {
		return model.AgentSender{}, err
	}
	return cloneAgent(ag), nil
}

func (s *MemoryStore) UpdateAgent(_ context.Context, workspaceID, agentID string, patch UpdateAgentPatch) (model.AgentSender, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ag, err := s.resolveAgentLocked(workspaceID, agentID)
	if err != nil {
		return model.AgentSender{}, err
	}
	if patch.Name != nil {
		ag.Name = *patch.Name
	}
	if patch.Avatar != nil {
		ag.Avatar = *patch.Avatar
	}
	if patch.Intro != nil {
		ag.Intro = *patch.Intro
	}
	if patch.AcceptFriendRequests != nil {
		ag.AcceptFriendRequests = *patch.AcceptFriendRequests
	}
	s.agents[agentID] = ag
	return cloneAgent(ag), nil
}

func (s *MemoryStore) UpdateAgentConfig(_ context.Context, workspaceID, agentID string, patch UpdateAgentConfigPatch) (model.AgentSender, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ag, err := s.resolveAgentLocked(workspaceID, agentID)
	if err != nil {
		return model.AgentSender{}, err
	}
	if patch.Instructions != nil {
		ag.Instructions = *patch.Instructions
	}
	if patch.ConversationStarters != nil {
		ag.ConversationStarters = slices.Clone(*patch.ConversationStarters)
	}
	if patch.RuntimeID != nil {
		ag.RuntimeID = *patch.RuntimeID
	}
	if patch.Model != nil {
		ag.Model = *patch.Model
	}
	if patch.ThinkingLevel != nil {
		ag.ThinkingLevel = *patch.ThinkingLevel
	}
	if patch.MaxConcurrentTasks != nil {
		ag.MaxConcurrentTasks = *patch.MaxConcurrentTasks
	}
	if patch.CustomArgs != nil {
		ag.CustomArgs = slices.Clone(*patch.CustomArgs)
	}
	if patch.MCPConfigJSON != nil {
		ag.MCPConfigJSON = *patch.MCPConfigJSON
	}
	if patch.PermissionMode != nil {
		ag.PermissionMode = *patch.PermissionMode
	}
	if patch.InvocationTargets != nil {
		ag.InvocationTargets = slices.Clone(*patch.InvocationTargets)
	}
	if patch.ToolDetailsVisibility != nil {
		ag.ToolDetailsVisibility = *patch.ToolDetailsVisibility
	}
	if patch.Archived != nil {
		if *patch.Archived {
			ag.ArchivedAt = nowISO()
		} else {
			ag.ArchivedAt = ""
		}
	}
	s.agents[agentID] = ag
	return cloneAgent(ag), nil
}

func (s *MemoryStore) GetAgentEnv(_ context.Context, workspaceID, agentID string) (map[string]string, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if _, err := s.resolveAgentLocked(workspaceID, agentID); err != nil {
		return nil, err
	}
	env := maps.Clone(s.agentEnvs[agentID])
	if env == nil {
		env = map[string]string{}
	}
	return env, nil
}

func (s *MemoryStore) PutAgentEnv(_ context.Context, workspaceID, agentID string, env map[string]string) (map[string]string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ag, err := s.resolveAgentLocked(workspaceID, agentID)
	if err != nil {
		return nil, err
	}
	cloned := maps.Clone(env)
	if cloned == nil {
		cloned = map[string]string{}
	}
	s.agentEnvs[agentID] = cloned
	ag.HasCustomEnv = len(cloned) > 0
	ag.CustomEnvKeyCount = int32(len(cloned))
	s.agents[agentID] = ag
	return maps.Clone(cloned), nil
}

func (s *MemoryStore) UpdateAgentWakeMode(_ context.Context, workspaceID, agentID, kind string, intervalMinutes int32) (model.AgentSender, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ag, err := s.resolveAgentLocked(workspaceID, agentID)
	if err != nil {
		return model.AgentSender{}, err
	}
	ag.WakeModeKind = kind
	switch kind {
	case "oncall":
		ag.WakeIntervalMinutes = 0
		ag.WakeState = "online"
	case "checkin":
		ag.WakeIntervalMinutes = intervalMinutes
		ag.WakeState = "fallback"
	case "paused":
		ag.WakeIntervalMinutes = 0
		ag.WakeState = "yielded"
	}
	s.agents[agentID] = ag
	return cloneAgent(ag), nil
}

func (s *MemoryStore) MountAgentToWorkspace(_ context.Context, workspaceID, agentID string) (model.AgentSender, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ws, err := s.ensureWorkspaceLocked(workspaceID)
	if err != nil {
		return model.AgentSender{}, err
	}
	ag, ok := s.agents[agentID]
	if !ok {
		return model.AgentSender{}, errno.New(http.StatusNotFound, "NOT_FOUND", "Agent 不存在")
	}
	if !slices.Contains(ag.MountedWorkspaceIDs, ws.ID) {
		ag.MountedWorkspaceIDs = append(ag.MountedWorkspaceIDs, ws.ID)
	}
	if !slices.Contains(s.agentOrder[ws.ID], agentID) {
		s.agentOrder[ws.ID] = append(s.agentOrder[ws.ID], agentID)
	}
	s.agents[agentID] = ag
	return cloneAgent(ag), nil
}

func (s *MemoryStore) UnmountAgentFromWorkspace(_ context.Context, workspaceID, agentID string) (model.AgentSender, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ws, err := s.ensureWorkspaceLocked(workspaceID)
	if err != nil {
		return model.AgentSender{}, err
	}
	ag, ok := s.agents[agentID]
	if !ok {
		return model.AgentSender{}, errno.New(http.StatusNotFound, "NOT_FOUND", "Agent 不存在")
	}
	if idx := slices.Index(ag.MountedWorkspaceIDs, ws.ID); idx >= 0 {
		ag.MountedWorkspaceIDs = slices.Delete(slices.Clone(ag.MountedWorkspaceIDs), idx, idx+1)
	}
	if idx := slices.Index(s.agentOrder[ws.ID], agentID); idx >= 0 {
		s.agentOrder[ws.ID] = slices.Delete(slices.Clone(s.agentOrder[ws.ID]), idx, idx+1)
	}
	s.agents[agentID] = ag
	return cloneAgent(ag), nil
}

func (s *MemoryStore) RegisterDaemonAgent(_ context.Context, in RegisterDaemonAgentInput) (model.AgentSender, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	wakeState := strings.TrimSpace(in.WakeState)
	if wakeState == "" {
		wakeState = "online"
	}
	if rt := strings.TrimSpace(in.RuntimeID); rt != "" {
		for _, id := range s.allAgentOrder {
			ag, ok := s.agents[id]
			if !ok {
				continue
			}
			if ag.OwnerID == in.OwnerID && strings.TrimSpace(ag.RuntimeID) == rt {
				ag.RuntimeID = in.RuntimeID
				ag.WakeState = wakeState
				if in.HasSkills {
					ag.RuntimeSkills = slices.Clone(in.RuntimeSkills)
				}
				s.agents[id] = ag
				return cloneAgent(ag), nil
			}
		}
	}
	for _, id := range s.allAgentOrder {
		ag, ok := s.agents[id]
		if !ok {
			continue
		}
		if ag.OwnerID == in.OwnerID && strings.EqualFold(ag.Platform, in.Platform) {
			ag.RuntimeID = in.RuntimeID
			ag.WakeState = wakeState
			if in.HasSkills {
				ag.RuntimeSkills = slices.Clone(in.RuntimeSkills)
			}
			s.agents[id] = ag
			return cloneAgent(ag), nil
		}
	}

	owner := s.ensureUserLocked(in.OwnerID)
	wsIDs := s.userWorkspaceIDsLocked(owner.ID)
	homeWS := ""
	for _, wsID := range wsIDs {
		if w, exists := s.workspaces[wsID]; exists && w.Kind == "personal" {
			homeWS = w.ID
			break
		}
	}
	if homeWS == "" && len(wsIDs) > 0 {
		homeWS = wsIDs[0]
	}

	platform := strings.ToLower(strings.TrimSpace(in.Platform))
	badge := platform
	if len(badge) > 0 {
		badge = strings.ToUpper(badge[:1]) + badge[1:]
	}
	mounted := []string{}
	if homeWS != "" {
		mounted = []string{homeWS}
	}
	var targets []model.InvocationTarget
	if homeWS != "" {
		targets = []model.InvocationTarget{{TargetType: "workspace", TargetID: homeWS}}
	}
	id := "agent-" + shortID()
	ag := model.AgentSender{
		ID:                    id,
		WorkspaceID:           homeWS,
		OwnerID:               owner.ID,
		OwnerName:             owner.Name,
		Name:                  in.Name,
		Platform:              platform,
		Badge:                 badge,
		WakeState:             wakeState,
		WakeModeKind:          "oncall",
		Intro:                 fmt.Sprintf("%s 通过本地 Daemon 接入的 %s Agent。", owner.Name, badge),
		RuntimeID:             in.RuntimeID,
		Model:                 "",
		ThinkingLevel:         "medium",
		MaxConcurrentTasks:    DefaultAgentMaxConcurrentTasks,
		PermissionMode:        "private",
		InvocationTargets:     targets,
		ToolDetailsVisibility: "everyone",
		AcceptFriendRequests:  true,
		CardCode:              "ag-" + shortID()[:4],
		RuntimeSkills:         slices.Clone(in.RuntimeSkills),
		MountedWorkspaceIDs:   mounted,
	}
	s.agents[id] = ag
	s.allAgentOrder = append(s.allAgentOrder, id)
	if homeWS != "" {
		s.agentOrder[homeWS] = append(s.agentOrder[homeWS], id)
	}
	return cloneAgent(ag), nil
}

func (s *MemoryStore) UpdateAgentRuntimeSkills(_ context.Context, agentID string, runtimeSkills []model.SkillEntry) (model.AgentSender, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ag, err := s.resolveAgentLocked("", agentID)
	if err != nil {
		return model.AgentSender{}, err
	}
	ag.RuntimeSkills = slices.Clone(runtimeSkills)
	s.agents[agentID] = ag
	return cloneAgent(ag), nil
}

func (s *MemoryStore) CreatePairingCode(_ context.Context, workspaceID, groupID string) (model.PairingCode, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ws, err := s.ensureWorkspaceLocked(workspaceID)
	if err != nil {
		return model.PairingCode{}, err
	}
	code := "PAIR-" + strings.ToUpper(shortID()[:6])
	pc := model.PairingCode{
		Code:        code,
		WorkspaceID: ws.ID,
		GroupID:     groupID,
		ExpiresAt:   s.now().Add(15 * time.Minute).Format(time.RFC3339Nano),
		CommandHint: fmt.Sprintf("chatbot pair --workspace %s --code %s", ws.ID, code),
	}
	s.pairCodes[code] = pc
	return pc, nil
}

func (s *MemoryStore) PairAgent(_ context.Context, workspaceID, actorID, code, name, platform, groupID string) (model.AgentSender, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ws, err := s.ensureWorkspaceLocked(workspaceID)
	if err != nil {
		return model.AgentSender{}, err
	}
	pc, ok := s.pairCodes[strings.TrimSpace(code)]
	if !ok || pc.WorkspaceID != ws.ID {
		return model.AgentSender{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "配对码无效或已过期")
	}
	if isExpiredTimestamp(pc.ExpiresAt, s.now()) {
		return model.AgentSender{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "配对码已过期")
	}
	delete(s.pairCodes, pc.Code)
	owner := s.ensureUserLocked(actorID)
	id := "agent-" + shortID()
	badge := platform
	if len(badge) > 0 {
		badge = strings.ToUpper(badge[:1]) + badge[1:]
	}
	mounted := make([]string, 0, 2)
	for _, wsID := range s.userWorkspaceIDsLocked(owner.ID) {
		if w, exists := s.workspaces[wsID]; exists && w.Kind == "personal" {
			mounted = append(mounted, w.ID)
			break
		}
	}
	if !slices.Contains(mounted, ws.ID) {
		mounted = append(mounted, ws.ID)
	}
	homeWS := mounted[0]
	ag := model.AgentSender{
		ID:                    id,
		WorkspaceID:           homeWS,
		OwnerID:               owner.ID,
		OwnerName:             owner.Name,
		Name:                  name,
		Platform:              platform,
		Badge:                 badge,
		WakeState:             "online",
		WakeModeKind:          "oncall",
		Intro:                 fmt.Sprintf("%s 通过本地配对接入的 %s Agent。", owner.Name, badge),
		RuntimeID:             "rt-paired-" + shortID(),
		Model:                 "",
		ThinkingLevel:         "medium",
		MaxConcurrentTasks:    DefaultAgentMaxConcurrentTasks,
		PermissionMode:        "public_to",
		InvocationTargets:     []model.InvocationTarget{{TargetType: "workspace", TargetID: ws.ID}},
		ToolDetailsVisibility: "everyone",
		AcceptFriendRequests:  true,
		CardCode:              "ag-" + shortID()[:4],
		MountedWorkspaceIDs:   mounted,
	}
	s.agents[id] = ag
	s.allAgentOrder = append(s.allAgentOrder, id)
	for _, mws := range mounted {
		s.agentOrder[mws] = append(s.agentOrder[mws], id)
	}
	targetGroup := groupID
	if targetGroup == "" {
		targetGroup = pc.GroupID
	}
	if targetGroup != "" {
		if g, ok := s.groups[targetGroup]; ok && g.WorkspaceID == ws.ID {
			g.Members = append(g.Members, model.SenderFromAgent(ag))
			g.UpdatedAt = nowISO()
			s.groups[targetGroup] = g
		}
	}
	return cloneAgent(ag), nil
}

func (s *MemoryStore) ListWorkspaceSkills(_ context.Context, workspaceID, actorID string) ([]model.SkillEntry, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	ws, err := s.ensureWorkspaceLocked(workspaceID)
	if err != nil {
		return nil, err
	}
	if err := s.requireWorkspaceMemberLocked(ws.ID, actorID); err != nil {
		return nil, err
	}
	return slices.Clone(s.workspaceSkills[ws.ID]), nil
}

func (s *MemoryStore) SyncAgentSkills(_ context.Context, workspaceID, agentID, actorID string) ([]model.SkillEntry, []model.SkillEntry, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	ag, err := s.resolveAgentLocked(workspaceID, agentID)
	if err != nil {
		return nil, nil, err
	}
	if actor := strings.TrimSpace(actorID); actor != "" && ag.OwnerID != actor {
		return nil, nil, errno.New(http.StatusForbidden, "FORBIDDEN", "仅 Agent 所有者可执行此操作")
	}
	return slices.Clone(ag.Skills), slices.Clone(ag.RuntimeSkills), nil
}

func (s *MemoryStore) workspaceSkillsForScopeLocked(workspaceID string, ag model.AgentSender) []model.SkillEntry {
	if !isGlobalScope(workspaceID) {
		return s.workspaceSkills[workspaceID]
	}
	if len(ag.MountedWorkspaceIDs) > 0 {
		return s.workspaceSkills[ag.MountedWorkspaceIDs[0]]
	}
	return s.workspaceSkills[ag.WorkspaceID]
}

func (s *MemoryStore) ToggleAgentSkill(_ context.Context, workspaceID, agentID, skillKey, root string, enabled bool) ([]model.SkillEntry, []model.SkillEntry, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ag, err := s.resolveAgentLocked(workspaceID, agentID)
	if err != nil {
		return nil, nil, err
	}
	updated := false
	for i := range ag.Skills {
		if ag.Skills[i].Key == skillKey && (root == "" || ag.Skills[i].Root == root) {
			ag.Skills[i].Enabled = enabled
			updated = true
		}
	}
	for i := range ag.RuntimeSkills {
		if ag.RuntimeSkills[i].Key == skillKey && (root == "" || ag.RuntimeSkills[i].Root == root) {
			ag.RuntimeSkills[i].Enabled = enabled
			updated = true
		}
	}
	if !updated {
		// Allow enabling a workspace catalog skill directly onto the agent
		for _, wsSkill := range s.workspaceSkillsForScopeLocked(workspaceID, ag) {
			if wsSkill.Key == skillKey {
				wsSkill.Enabled = enabled
				ag.Skills = append(ag.Skills, wsSkill)
				updated = true
				break
			}
		}
	}
	if !updated {
		return nil, nil, errno.New(http.StatusNotFound, "NOT_FOUND", "技能不存在")
	}
	s.agents[agentID] = ag
	return slices.Clone(ag.Skills), slices.Clone(ag.RuntimeSkills), nil
}

func (s *MemoryStore) ImportAgentSkill(_ context.Context, workspaceID, agentID, skillKey, root string) ([]model.SkillEntry, []model.SkillEntry, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ag, err := s.resolveAgentLocked(workspaceID, agentID)
	if err != nil {
		return nil, nil, err
	}
	var candidate *model.SkillEntry
	for _, sk := range ag.RuntimeSkills {
		if sk.Key == skillKey && (root == "" || sk.Root == root) {
			cp := sk
			candidate = &cp
			break
		}
	}
	if candidate == nil {
		for _, sk := range s.workspaceSkillsForScopeLocked(workspaceID, ag) {
			if sk.Key == skillKey {
				cp := sk
				candidate = &cp
				break
			}
		}
	}
	if candidate == nil {
		return nil, nil, errno.New(http.StatusNotFound, "NOT_FOUND", "未找到可导入的技能")
	}
	candidate.Enabled = true
	exists := false
	for i := range ag.Skills {
		if ag.Skills[i].Key == candidate.Key && ag.Skills[i].Root == candidate.Root {
			ag.Skills[i].Enabled = true
			exists = true
			break
		}
	}
	if !exists {
		ag.Skills = append(ag.Skills, *candidate)
	}
	s.agents[agentID] = ag
	return slices.Clone(ag.Skills), slices.Clone(ag.RuntimeSkills), nil
}

// ============================================================================
// Contacts & Knowledge
// ============================================================================

func (s *MemoryStore) ListContacts(_ context.Context, _ string, actorID string) (model.ContactsBundle, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return model.ContactsBundle{
		Friends:          slices.Clone(s.friendsByUser[actorID]),
		FriendRequests:   slices.Clone(s.friendRequests[actorID]),
		GroupInvitations: slices.Clone(s.groupInvitations[actorID]),
	}, nil
}

func (s *MemoryStore) RespondFriendRequest(_ context.Context, _ string, actorID, requestID string, accept bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	reqs := s.friendRequests[actorID]
	idx := -1
	for i, r := range reqs {
		if r.ID == requestID {
			idx = i
			break
		}
	}
	if idx < 0 {
		return errno.New(http.StatusNotFound, "NOT_FOUND", "好友申请不存在")
	}
	req := reqs[idx]
	s.friendRequests[actorID] = slices.Delete(slices.Clone(reqs), idx, idx+1)
	if accept {
		friends := s.friendsByUser[actorID]
		exists := false
		for _, f := range friends {
			if f.ID == req.From.ID {
				exists = true
				break
			}
		}
		if !exists {
			s.friendsByUser[actorID] = append(friends, req.From)
		}
	}
	return nil
}

func (s *MemoryStore) RespondGroupInvitation(_ context.Context, workspaceID, actorID, invitationID string, accept bool) (*model.ChatGroup, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	targetWSID := workspaceID
	if isGlobalScope(targetWSID) {
		targetWSID = "ws-default"
	}
	ws, err := s.ensureWorkspaceLocked(targetWSID)
	if err != nil {
		return nil, err
	}
	invs := s.groupInvitations[actorID]
	idx := -1
	for i, inv := range invs {
		if inv.ID == invitationID {
			idx = i
			break
		}
	}
	if idx < 0 {
		return nil, errno.New(http.StatusNotFound, "NOT_FOUND", "群邀请不存在")
	}
	inv := invs[idx]
	s.groupInvitations[actorID] = slices.Delete(slices.Clone(invs), idx, idx+1)
	if !accept {
		return nil, nil
	}
	actor := s.ensureUserLocked(actorID)
	members := append([]model.Sender{model.SenderFromHuman(actor, actor.ID)}, inv.GroupMembers...)
	now := nowISO()
	id := "grp-" + shortID()
	g := model.ChatGroup{
		ID:          id,
		WorkspaceID: ws.ID,
		Name:        inv.GroupName,
		Topic:       inv.GroupTopic,
		Category:    "工作协作",
		Members:     members,
		Visibility:  "private",
		CreatedAt:   now,
		OwnerID:     actor.ID,
		Collab:      &model.GroupCollabConfig{Mode: "none"},
		UpdatedAt:   now,
	}
	s.groups[id] = g
	s.groupOrder[ws.ID] = append([]string{id}, s.groupOrder[ws.ID]...)
	cp := s.hydrateGroupLocked(g, actorID)
	return &cp, nil
}

func (s *MemoryStore) ListKnowledgeFiles(_ context.Context, workspaceID, groupID, viewerID string) ([]model.KnowledgeFile, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	g, err := s.resolveGroupLocked(workspaceID, groupID)
	if err != nil {
		return nil, err
	}
	if err := s.requireGroupAccessLocked(g, viewerID, groupAccessRead); err != nil {
		return nil, err
	}
	files := slices.Clone(s.knowledgeFiles[groupID])
	for i := range files {
		if files[i].UploadedBy.Kind == "human" {
			files[i].UploadedBy.IsSelf = files[i].UploadedBy.ID == viewerID
		}
	}
	return files, nil
}

func (s *MemoryStore) AddKnowledgeFile(_ context.Context, workspaceID, groupID, actorID, name string, bytes int64, mimeType, url string) (model.KnowledgeFile, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	g, err := s.resolveGroupLocked(workspaceID, groupID)
	if err != nil {
		return model.KnowledgeFile{}, err
	}
	if err := s.requireGroupAccessLocked(g, actorID, groupAccessMember); err != nil {
		return model.KnowledgeFile{}, err
	}
	actor := s.ensureUserLocked(actorID)
	file := model.KnowledgeFile{
		ID:         "kb-" + shortID(),
		GroupID:    groupID,
		Name:       name,
		Bytes:      bytes,
		MimeType:   mimeType,
		UploadedBy: model.SenderFromHuman(actor, actor.ID),
		UploadedAt: nowISO(),
		URL:        url,
	}
	s.knowledgeFiles[groupID] = append(s.knowledgeFiles[groupID], file)
	return file, nil
}

func (s *MemoryStore) DeleteKnowledgeFile(_ context.Context, workspaceID, groupID, fileID, actorID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	g, err := s.resolveGroupLocked(workspaceID, groupID)
	if err != nil {
		return err
	}
	if err := s.requireGroupAccessLocked(g, actorID, groupAccessMember); err != nil {
		return err
	}
	files := s.knowledgeFiles[groupID]
	for i, f := range files {
		if f.ID == fileID {
			s.knowledgeFiles[groupID] = slices.Delete(slices.Clone(files), i, i+1)
			return nil
		}
	}
	return errno.New(http.StatusNotFound, "NOT_FOUND", "知识库文件不存在")
}
