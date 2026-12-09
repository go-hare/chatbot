package service

import (
	"chatbot/backend/kitex_gen/demo"
	"chatbot/backend/services/demo/logic/item"
)

type Handler struct{ items item.Logic }

func New(items item.Logic) demo.DemoService { return &Handler{items: items} }
