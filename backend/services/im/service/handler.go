package service

import (
	"context"

	"chatbot/backend/kitex_gen/im"
	applog "chatbot/backend/pkg/log"
	"chatbot/backend/services/im/logic"
	"github.com/bytedance/gopkg/cloud/metainfo"
)

type Handler struct {
	logic *logic.Service
}

func New(l *logic.Service) *Handler {
	return &Handler{logic: l}
}

func actorFromContext(ctx context.Context) string {
	if id, ok := metainfo.GetPersistentValue(ctx, "user_id"); ok && id != "" {
		return id
	}
	return "user-self"
}

func (h *Handler) Ping(ctx context.Context) (*im.PingResponse, error) {
	return &im.PingResponse{
		Message:   "pong",
		RequestId: applog.RequestID(ctx),
	}, nil
}

var _ im.IMService = (*Handler)(nil)
