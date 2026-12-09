package service

import (
	"context"

	"chatbot/backend/kitex_gen/demo"
	applog "chatbot/backend/pkg/log"
)

func (h *Handler) Ping(ctx context.Context) (*demo.PingResponse, error) {
	return &demo.PingResponse{Message: "pong", RequestId: applog.RequestID(ctx)}, nil
}
