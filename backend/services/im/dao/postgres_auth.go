package dao

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"gorm.io/gorm"

	"chatbot/backend/pkg/errno"
	"chatbot/backend/services/im/model"
)

func isUniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

func (s *PostgresStore) RegisterUser(ctx context.Context, in RegisterUserInput) (model.AuthAccount, error) {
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

	var account model.AuthAccount
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var existing userCredentialRow
		err := tx.Where("username = ? OR email = ?", username, email).First(&existing).Error
		if err == nil {
			if existing.Username == username {
				return errno.New(http.StatusConflict, "ALREADY_EXISTS", "用户名已被占用")
			}
			return errno.New(http.StatusConflict, "ALREADY_EXISTS", "邮箱已被注册")
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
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
		uRow := userRow{
			ID:                   user.ID,
			Name:                 user.Name,
			Avatar:               user.Avatar,
			Intro:                user.Intro,
			AcceptFriendRequests: user.AcceptFriendRequests,
			CardCode:             user.CardCode,
			SettingsJSON:         mustJSON(defaultUserSettings(), "{}"),
		}
		if err := tx.Create(&uRow).Error; err != nil {
			return err
		}

		cRow := userCredentialRow{
			UserID:       uid,
			Username:     username,
			Email:        email,
			PasswordHash: hash,
			CreatedAt:    now,
			UpdatedAt:    now,
		}
		if err := tx.Create(&cRow).Error; err != nil {
			if isUniqueViolation(err) {
				return errno.New(http.StatusConflict, "ALREADY_EXISTS", "用户名或邮箱已被占用")
			}
			return err
		}

		wsID := "ws-personal-" + uid
		wsRow := workspaceRow{
			ID:          wsID,
			Name:        "个人空间",
			Slug:        "personal-" + uid,
			Description: "个人私密工作台、1 对 1 Agent 对话与个人效率任务",
			IssuePrefix: "MY",
			Kind:        "personal",
			IssueSeq:    0,
			CreatedAt:   now,
		}
		if err := tx.Create(&wsRow).Error; err != nil {
			return err
		}

		mRow := workspaceMemberRow{
			ID:          "wm-" + shortID(),
			WorkspaceID: wsID,
			UserID:      uid,
			Name:        displayName,
			Avatar:      "",
			Role:        "owner",
			CreatedAt:   now,
		}
		if err := tx.Create(&mRow).Error; err != nil {
			return err
		}

		for _, st := range personalDefaultStatusesForWorkspace(wsID, now) {
			sRow := issueStatusRowFromModel(st)
			if err := tx.Create(&sRow).Error; err != nil {
				return err
			}
		}

		for _, sk := range defaultWorkspaceSkills(wsID) {
			kRow := workspaceSkillRowFromModel(wsID, sk)
			if err := tx.Create(&kRow).Error; err != nil {
				return err
			}
		}

		for _, seed := range buildNewUserOnboarding(wsID, user, now) {
			gRow := groupRowFromModel(seed.Group)
			if err := tx.Create(&gRow).Error; err != nil {
				return err
			}
			for _, msg := range seed.Messages {
				mRow := messageRowFromModel(wsID, msg)
				if err := tx.Create(&mRow).Error; err != nil {
					return err
				}
			}
			if seed.Group.LastSeq > 0 {
				if _, err := s.upsertGroupMemberRead(tx, seed.Group.ID, uid, seed.Group.LastSeq); err != nil {
					return err
				}
			}
			if seed.Group.Pinned || seed.Group.Muted {
				pinned, muted := seed.Group.Pinned, seed.Group.Muted
				if err := s.upsertGroupMemberPref(tx, seed.Group.ID, uid, &pinned, &muted); err != nil {
					return err
				}
			}
		}

		account = model.AuthAccount{
			UserID:   uid,
			Username: username,
			Email:    email,
			User:     user,
		}
		return nil
	})
	if err != nil {
		return model.AuthAccount{}, err
	}
	return account, nil
}

func (s *PostgresStore) AuthenticateUser(ctx context.Context, identifier, password string) (model.AuthAccount, error) {
	ident := strings.ToLower(strings.TrimSpace(identifier))
	if ident == "" || password == "" {
		return model.AuthAccount{}, errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "账号或密码错误")
	}

	var cred userCredentialRow
	err := s.db.WithContext(ctx).Where("email = ? OR username = ?", ident, ident).First(&cred).Error
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return model.AuthAccount{}, errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "账号或密码错误")
		}
		return model.AuthAccount{}, err
	}

	if !VerifyPassword(cred.PasswordHash, password) {
		return model.AuthAccount{}, errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "账号或密码错误")
	}

	var uRow userRow
	if err := s.db.WithContext(ctx).Where("id = ?", cred.UserID).First(&uRow).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return model.AuthAccount{}, errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "账号或密码错误")
		}
		return model.AuthAccount{}, err
	}

	return model.AuthAccount{
		UserID:   cred.UserID,
		Username: cred.Username,
		Email:    cred.Email,
		User:     uRow.toModel(true),
	}, nil
}

func (s *PostgresStore) GetAuthAccount(ctx context.Context, userID string) (model.AuthAccount, error) {
	var cred userCredentialRow
	if err := s.db.WithContext(ctx).Where("user_id = ?", userID).First(&cred).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return model.AuthAccount{}, errno.New(http.StatusNotFound, "NOT_FOUND", "账号不存在")
		}
		return model.AuthAccount{}, err
	}
	var uRow userRow
	if err := s.db.WithContext(ctx).Where("id = ?", userID).First(&uRow).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return model.AuthAccount{}, errno.New(http.StatusNotFound, "NOT_FOUND", "用户不存在")
		}
		return model.AuthAccount{}, err
	}
	return model.AuthAccount{
		UserID:   cred.UserID,
		Username: cred.Username,
		Email:    cred.Email,
		User:     uRow.toModel(true),
	}, nil
}

func (s *PostgresStore) ChangePassword(ctx context.Context, actorID, oldPassword, newPassword string) error {
	var cred userCredentialRow
	if err := s.db.WithContext(ctx).Where("user_id = ?", actorID).First(&cred).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return errno.New(http.StatusNotFound, "NOT_FOUND", "账号不存在")
		}
		return err
	}
	if !VerifyPassword(cred.PasswordHash, oldPassword) {
		return errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "原密码错误")
	}
	newHash, err := HashPassword(newPassword)
	if err != nil {
		return err
	}
	return s.db.WithContext(ctx).Model(&userCredentialRow{}).
		Where("user_id = ?", actorID).
		Updates(map[string]any{
			"password_hash": newHash,
			"updated_at":    nowISO(),
		}).Error
}

func (s *PostgresStore) CreatePersonalAccessToken(ctx context.Context, actorID, name string, expiresInDays *int32) (model.CreatePATResult, error) {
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
	row := personalAccessTokenRow{
		ID:          "pat-" + shortID(),
		UserID:      actorID,
		Name:        name,
		TokenPrefix: prefix,
		TokenHash:   hash,
		LastUsedAt:  "",
		ExpiresAt:   expiresAt,
		RevokedAt:   "",
		CreatedAt:   nowStr,
	}
	if err := s.db.WithContext(ctx).Create(&row).Error; err != nil {
		return model.CreatePATResult{}, err
	}
	return model.CreatePATResult{
		Token:      row.toModel(),
		PlainToken: plain,
	}, nil
}

func (s *PostgresStore) ListPersonalAccessTokens(ctx context.Context, actorID string) ([]model.PersonalAccessToken, error) {
	var rows []personalAccessTokenRow
	if err := s.db.WithContext(ctx).
		Where("user_id = ?", actorID).
		Order("created_at DESC, id DESC").
		Find(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]model.PersonalAccessToken, len(rows))
	for i, r := range rows {
		out[i] = r.toModel()
	}
	return out, nil
}

func (s *PostgresStore) RevokePersonalAccessToken(ctx context.Context, actorID, tokenID string) error {
	var row personalAccessTokenRow
	if err := s.db.WithContext(ctx).Where("id = ?", tokenID).First(&row).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return errno.New(http.StatusNotFound, "NOT_FOUND", "访问令牌不存在")
		}
		return err
	}
	if row.UserID != actorID {
		return errno.New(http.StatusForbidden, "FORBIDDEN", "无权吊销他人的访问令牌")
	}
	if row.RevokedAt != "" {
		return nil
	}
	return s.db.WithContext(ctx).Model(&personalAccessTokenRow{}).
		Where("id = ? AND user_id = ?", tokenID, actorID).
		Update("revoked_at", nowISO()).Error
}

func (s *PostgresStore) ResolvePersonalAccessToken(ctx context.Context, tokenHash string) (model.AuthAccount, error) {
	var row personalAccessTokenRow
	if err := s.db.WithContext(ctx).Where("token_hash = ?", tokenHash).First(&row).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return model.AuthAccount{}, errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "无效或已吊销的访问令牌")
		}
		return model.AuthAccount{}, err
	}
	if row.RevokedAt != "" {
		return model.AuthAccount{}, errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "无效或已吊销的访问令牌")
	}
	if row.ExpiresAt != "" {
		exp := parseTimestamp(row.ExpiresAt)
		if !exp.IsZero() && time.Now().UTC().After(exp) {
			return model.AuthAccount{}, errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "访问令牌已过期")
		}
	}

	if err := s.db.WithContext(ctx).Model(&personalAccessTokenRow{}).
		Where("id = ?", row.ID).
		Update("last_used_at", nowISO()).Error; err != nil {
		return model.AuthAccount{}, err
	}

	acct, err := s.GetAuthAccount(ctx, row.UserID)
	if err != nil {
		if errno.Code(err) == http.StatusNotFound {
			return model.AuthAccount{}, errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "令牌关联账号不存在")
		}
		return model.AuthAccount{}, err
	}
	acct.TokenExpiresAt = row.ExpiresAt
	return acct, nil
}
