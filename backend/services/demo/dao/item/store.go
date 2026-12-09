package item

import (
	"context"

	"chatbot/backend/services/demo/model"
)

type Store interface {
	Create(context.Context, model.Item) error
	Get(context.Context, string) (model.Item, error)
	List(context.Context) ([]model.Item, error)
	Update(context.Context, model.Item) error
	Delete(context.Context, string) error
}
