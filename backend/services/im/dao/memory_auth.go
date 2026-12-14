package dao

import (
	"context"
	"net/http"
	"strings"
	"time"

	"chatbot/backend/pkg/errno"
	"chatbot/backend/services/im/model"
)

func (s *MemoryStore) RegisterUser(_ context.Context, in RegisterUserInput) (model.AuthAccount, error) {
	username := strings.ToLower(strings.TrimSpace(in.Username))
	email := strings.ToLower(strings.TrimSpace(in.Email))
	displayName := strings.TrimSpace(in.DisplayName)
	if displayName == "" {
		displayName = username
	}
	hash, err := HashPassword(in.Password)
	if err != nil {
		return model.AuthAccount{}, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	for _, existing := range s.credentials {
		if existing.Username == username {
			return model.AuthAccount{}, errno.New(http.StatusConflict, "ALREADY_EXISTS", "用户名已被占用")
		}
		if existing.Email == email {
			return model.AuthAccount{}, errno.New(http.StatusConflict, "ALREADY_EXISTS", "邮箱已被注册")
		}
	}

	now := nowISO()
	uid := "user-" + shortID()
	user := model.HumanSender{
		ID:                   uid,
		Name:                 displayName,
		Avatar:               "",
		IsSelf:               true,
		Intro:                "",
		AcceptFriendRequests: true,
		CardCode:             "u-" + shortID(),
	}
	cred := model.UserCredential{
		UserID:       uid,
		Username:     username,
		Email:        email,
		PasswordHash: hash,
		CreatedAt:    now,
		UpdatedAt:    now,
	}

	wsID := "ws-personal-" + uid
	ws := model.Workspace{
		ID:          wsID,
		Name:        "个人空间",
		Slug:        "personal-" + uid,
		Description: "个人私密工作台、1 对 1 Agent 对话与个人效率任务",
		IssuePrefix: "MY",
		CreatedAt:   now,
		Kind:        "personal",
	}
	member := model.WorkspaceMember{
		ID:          "wm-" + shortID(),
		WorkspaceID: wsID,
		UserID:      uid,
		Name:        displayName,
		Avatar:      "",
		Role:        "owner",
		CreatedAt:   now,
	}
	statuses := personalDefaultStatusesForWorkspace(wsID, now)
	onboarding := buildNewUserOnboarding(wsID, user, now)

	s.users[uid] = user
	s.settings[uid] = defaultUserSettings()
	s.credentials[uid] = cred
	s.workspaces[wsID] = ws
	s.workspaceOrder = append(s.workspaceOrder, wsID)
	s.workspaceMembers[wsID] = []model.WorkspaceMember{member}
	s.issueStatuses[wsID] = statuses
	s.workspaceSkills[wsID] = defaultWorkspaceSkills(wsID)
	for _, seed := range onboarding {
		s.groups[seed.Group.ID] = seed.Group
		s.groupOrder[wsID] = append(s.groupOrder[wsID], seed.Group.ID)
		s.messages[seed.Group.ID] = seed.Messages
		if seed.Group.LastSeq > 0 {
			s.setGroupMemberReadLocked(seed.Group.ID, uid, seed.Group.LastSeq)
		}
		if seed.Group.Pinned || seed.Group.Muted {
			pinned, muted := seed.Group.Pinned, seed.Group.Muted
			s.setGroupMemberPrefLocked(seed.Group.ID, uid, &pinned, &muted)
		}
	}

	return model.AuthAccount{
		UserID:   uid,
		Username: username,
		Email:    email,
		User:     user,
	}, nil
}

func (s *MemoryStore) AuthenticateUser(_ context.Context, identifier, password string) (model.AuthAccount, error) {
	ident := strings.ToLower(strings.TrimSpace(identifier))
	if ident == "" || password == "" {
		return model.AuthAccount{}, errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "账号或密码错误")
	}

	s.mu.RLock()
	var matched *model.UserCredential
	var user model.HumanSender
	for _, c := range s.credentials {
		if c.Email == ident || c.Username == ident {
			cp := c
			matched = &cp
			user = s.users[c.UserID]
			break
		}
	}
	s.mu.RUnlock()

	if matched == nil || !VerifyPassword(matched.PasswordHash, password) {
		return model.AuthAccount{}, errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "账号或密码错误")
	}
	user.IsSelf = true
	return model.AuthAccount{
		UserID:   matched.UserID,
		Username: matched.Username,
		Email:    matched.Email,
		User:     user,
	}, nil
}

func (s *MemoryStore) GetAuthAccount(_ context.Context, userID string) (model.AuthAccount, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	cred, ok := s.credentials[userID]
	if !ok {
		return model.AuthAccount{}, errno.New(http.StatusNotFound, "NOT_FOUND", "账号不存在")
	}
	user, ok := s.users[userID]
	if !ok {
		return model.AuthAccount{}, errno.New(http.StatusNotFound, "NOT_FOUND", "用户不存在")
	}
	user.IsSelf = true
	return model.AuthAccount{
		UserID:   cred.UserID,
		Username: cred.Username,
		Email:    cred.Email,
		User:     user,
	}, nil
}

func (s *MemoryStore) ChangePassword(_ context.Context, actorID, oldPassword, newPassword string) error {
	s.mu.RLock()
	cred, ok := s.credentials[actorID]
	s.mu.RUnlock()
	if !ok {
		return errno.New(http.StatusNotFound, "NOT_FOUND", "账号不存在")
	}
	if !VerifyPassword(cred.PasswordHash, oldPassword) {
		return errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "原密码错误")
	}
	newHash, err := HashPassword(newPassword)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	cur, ok := s.credentials[actorID]
	if !ok {
		return errno.New(http.StatusNotFound, "NOT_FOUND", "账号不存在")
	}
	cur.PasswordHash = newHash
	cur.UpdatedAt = nowISO()
	s.credentials[actorID] = cur
	return nil
}

func (s *MemoryStore) CreatePersonalAccessToken(_ context.Context, actorID, name string, expiresInDays *int32) (model.CreatePATResult, error) {
	plain, prefix, hash, err := GeneratePAT()
	if err != nil {
		return model.CreatePATResult{}, errno.New(http.StatusInternalServerError, "INTERNAL_SERVER_ERROR", "生成访问令牌失败").WithCause(err)
	}
	now := time.Now().UTC()
	nowStr := now.Format(time.RFC3339Nano)
	expiresAt := ""
	if expiresInDays != nil && *expiresInDays > 0 {
		expiresAt = now.Add(time.Duration(*expiresInDays) * 24 * time.Hour).Format(time.RFC3339Nano)
	}
	pat := model.PersonalAccessToken{
		ID:          "pat-" + shortID(),
		UserID:      actorID,
		Name:        name,
		TokenPrefix: prefix,
		LastUsedAt:  "",
		ExpiresAt:   expiresAt,
		RevokedAt:   "",
		CreatedAt:   nowStr,
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	s.pats[pat.ID] = memoryPATRecord{token: pat, tokenHash: hash}
	s.patByHash[hash] = pat.ID
	s.patOrder[actorID] = append([]string{pat.ID}, s.patOrder[actorID]...)

	return model.CreatePATResult{
		Token:      pat,
		PlainToken: plain,
	}, nil
}

func (s *MemoryStore) ListPersonalAccessTokens(_ context.Context, actorID string) ([]model.PersonalAccessToken, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	ids := s.patOrder[actorID]
	out := make([]model.PersonalAccessToken, 0, len(ids))
	for _, id := range ids {
		if rec, ok := s.pats[id]; ok {
			out = append(out, rec.token)
		}
	}
	return out, nil
}

func (s *MemoryStore) RevokePersonalAccessToken(_ context.Context, actorID, tokenID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.pats[tokenID]
	if !ok {
		return errno.New(http.StatusNotFound, "NOT_FOUND", "访问令牌不存在")
	}
	if rec.token.UserID != actorID {
		return errno.New(http.StatusForbidden, "FORBIDDEN", "无权吊销他人的访问令牌")
	}
	if rec.token.RevokedAt == "" {
		rec.token.RevokedAt = nowISO()
		s.pats[tokenID] = rec
	}
	return nil
}

func (s *MemoryStore) ResolvePersonalAccessToken(_ context.Context, tokenHash string) (model.AuthAccount, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	id, ok := s.patByHash[tokenHash]
	if !ok {
		return model.AuthAccount{}, errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "无效或已吊销的访问令牌")
	}
	rec, ok := s.pats[id]
	if !ok || rec.token.RevokedAt != "" {
		return model.AuthAccount{}, errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "无效或已吊销的访问令牌")
	}
	if rec.token.ExpiresAt != "" {
		exp := parseTimestamp(rec.token.ExpiresAt)
		if !exp.IsZero() && time.Now().UTC().After(exp) {
			return model.AuthAccount{}, errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "访问令牌已过期")
		}
	}
	rec.token.LastUsedAt = nowISO()
	s.pats[id] = rec

	cred, ok := s.credentials[rec.token.UserID]
	if !ok {
		return model.AuthAccount{}, errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "令牌关联账号不存在")
	}
	user, ok := s.users[rec.token.UserID]
	if !ok {
		return model.AuthAccount{}, errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "令牌关联用户不存在")
	}
	user.IsSelf = true
	return model.AuthAccount{
		UserID:         cred.UserID,
		Username:       cred.Username,
		Email:          cred.Email,
		User:           user,
		TokenExpiresAt: rec.token.ExpiresAt,
	}, nil
}
