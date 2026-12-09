package service

import (
	"context"

	"chatbot/backend/kitex_gen/im"
	"chatbot/backend/services/im/dao"
)

func (h *Handler) RegisterUser(ctx context.Context, req *im.RegisterUserReq) (*im.AuthAccount, error) {
	acct, err := h.logic.RegisterUser(ctx, dao.RegisterUserInput{
		Username:    req.GetUsername(),
		Email:       req.GetEmail(),
		Password:    req.GetPassword(),
		DisplayName: req.GetDisplayName(),
	})
	if err != nil {
		return nil, err
	}
	return toThriftAuthAccount(acct), nil
}

func (h *Handler) AuthenticateUser(ctx context.Context, req *im.AuthenticateUserReq) (*im.AuthAccount, error) {
	acct, err := h.logic.AuthenticateUser(ctx, req.GetIdentifier(), req.GetPassword())
	if err != nil {
		return nil, err
	}
	return toThriftAuthAccount(acct), nil
}

func (h *Handler) GetAuthAccount(ctx context.Context, userID string) (*im.AuthAccount, error) {
	acct, err := h.logic.GetAuthAccount(ctx, userID)
	if err != nil {
		return nil, err
	}
	return toThriftAuthAccount(acct), nil
}

func (h *Handler) ChangePassword(ctx context.Context, req *im.ChangePasswordReq) (*im.EmptyResp, error) {
	if err := h.logic.ChangePassword(ctx, actorFromContext(ctx), req.GetOldPassword(), req.GetNewPassword_()); err != nil {
		return nil, err
	}
	return &im.EmptyResp{}, nil
}

func (h *Handler) CreatePersonalAccessToken(ctx context.Context, req *im.CreatePATReq) (*im.CreatePATResp, error) {
	res, err := h.logic.CreatePersonalAccessToken(ctx, actorFromContext(ctx), req.GetName(), req.ExpiresInDays)
	if err != nil {
		return nil, err
	}
	return &im.CreatePATResp{
		Token:      toThriftPAT(res.Token),
		PlainToken: res.PlainToken,
	}, nil
}

func (h *Handler) ListPersonalAccessTokens(ctx context.Context) (*im.ListPATsResp, error) {
	list, err := h.logic.ListPersonalAccessTokens(ctx, actorFromContext(ctx))
	if err != nil {
		return nil, err
	}
	return &im.ListPATsResp{
		Tokens: toThriftPATs(list),
	}, nil
}

func (h *Handler) RevokePersonalAccessToken(ctx context.Context, tokenID string) (*im.EmptyResp, error) {
	if err := h.logic.RevokePersonalAccessToken(ctx, actorFromContext(ctx), tokenID); err != nil {
		return nil, err
	}
	return &im.EmptyResp{}, nil
}

func (h *Handler) ResolvePersonalAccessToken(ctx context.Context, tokenHash string) (*im.AuthAccount, error) {
	acct, err := h.logic.ResolvePersonalAccessToken(ctx, tokenHash)
	if err != nil {
		return nil, err
	}
	return toThriftAuthAccount(acct), nil
}
