package logic

import (
	"context"
	"net/http"
	"strings"

	"chatbot/backend/pkg/errno"
	"chatbot/backend/services/im/dao"
	"chatbot/backend/services/im/model"
)

func validateUsername(raw string) (string, error) {
	u := strings.ToLower(strings.TrimSpace(raw))
	if len(u) < 3 || len(u) > 32 {
		return "", errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "用户名长度需为 3 到 32 个字符")
	}
	for i := 0; i < len(u); i++ {
		c := u[i]
		ok := (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '.' || c == '_' || c == '-'
		if !ok {
			return "", errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "用户名仅支持小写字母、数字及 . _ -")
		}
	}
	return u, nil
}

func validateEmail(raw string) (string, error) {
	email := strings.ToLower(strings.TrimSpace(raw))
	if len(email) == 0 || len(email) > 254 || strings.ContainsAny(email, " \t\r\n") {
		return "", errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "邮箱格式无效")
	}
	at := strings.IndexByte(email, '@')
	if at <= 0 || at != strings.LastIndexByte(email, '@') || at == len(email)-1 {
		return "", errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "邮箱格式无效")
	}
	domain := email[at+1:]
	dot := strings.IndexByte(domain, '.')
	if dot <= 0 || strings.HasSuffix(domain, ".") {
		return "", errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "邮箱格式无效")
	}
	return email, nil
}

func validatePassword(password string) error {
	if len(password) < 6 || len(password) > 128 {
		return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "密码长度需为 6 到 128 个字符")
	}
	return nil
}

func (s *Service) RegisterUser(ctx context.Context, in dao.RegisterUserInput) (model.AuthAccount, error) {
	username, err := validateUsername(in.Username)
	if err != nil {
		return model.AuthAccount{}, err
	}
	email, err := validateEmail(in.Email)
	if err != nil {
		return model.AuthAccount{}, err
	}
	if err := validatePassword(in.Password); err != nil {
		return model.AuthAccount{}, err
	}
	displayName := strings.TrimSpace(in.DisplayName)
	if displayName == "" {
		displayName = username
	}
	if len([]rune(displayName)) > 60 {
		return model.AuthAccount{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "显示名称超出长度限制")
	}
	return s.store.RegisterUser(ctx, dao.RegisterUserInput{
		Username:    username,
		Email:       email,
		Password:    in.Password,
		DisplayName: displayName,
	})
}

func (s *Service) AuthenticateUser(ctx context.Context, identifier, password string) (model.AuthAccount, error) {
	ident := strings.ToLower(strings.TrimSpace(identifier))
	if ident == "" || password == "" {
		return model.AuthAccount{}, errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "账号或密码错误")
	}
	return s.store.AuthenticateUser(ctx, ident, password)
}

func (s *Service) GetAuthAccount(ctx context.Context, userID string) (model.AuthAccount, error) {
	uid, err := requireNonEmpty(userID, "用户 ID", 80)
	if err != nil {
		return model.AuthAccount{}, err
	}
	return s.store.GetAuthAccount(ctx, uid)
}

func (s *Service) ChangePassword(ctx context.Context, actorID, oldPassword, newPassword string) error {
	if oldPassword == "" {
		return errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "原密码不能为空")
	}
	if err := validatePassword(newPassword); err != nil {
		return err
	}
	return s.store.ChangePassword(ctx, normalizeActor(actorID), oldPassword, newPassword)
}

func (s *Service) CreatePersonalAccessToken(ctx context.Context, actorID, name string, expiresInDays *int32) (model.CreatePATResult, error) {
	cleanName, err := requireNonEmpty(name, "令牌名称", 80)
	if err != nil {
		return model.CreatePATResult{}, err
	}
	if expiresInDays != nil && (*expiresInDays <= 0 || *expiresInDays > 3650) {
		return model.CreatePATResult{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "有效期天数需在 1 到 3650 之间")
	}
	return s.store.CreatePersonalAccessToken(ctx, normalizeActor(actorID), cleanName, expiresInDays)
}

func (s *Service) ListPersonalAccessTokens(ctx context.Context, actorID string) ([]model.PersonalAccessToken, error) {
	return s.store.ListPersonalAccessTokens(ctx, normalizeActor(actorID))
}

func (s *Service) RevokePersonalAccessToken(ctx context.Context, actorID, tokenID string) error {
	cleanID, err := requireNonEmpty(tokenID, "令牌 ID", 80)
	if err != nil {
		return err
	}
	return s.store.RevokePersonalAccessToken(ctx, normalizeActor(actorID), cleanID)
}

func (s *Service) ResolvePersonalAccessToken(ctx context.Context, tokenHash string) (model.AuthAccount, error) {
	hash := strings.TrimSpace(tokenHash)
	if hash == "" {
		return model.AuthAccount{}, errno.New(http.StatusUnauthorized, "UNAUTHORIZED", "无效或已吊销的访问令牌")
	}
	return s.store.ResolvePersonalAccessToken(ctx, hash)
}
