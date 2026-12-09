package dao

import (
	"fmt"

	"chatbot/backend/pkg/boot"
)

type Stores struct {
	IM Store
}

func Init(driver string, db boot.Database) (Stores, error) {
	switch driver {
	case "", "memory":
		return Stores{IM: NewMemoryStore()}, nil
	case "postgres":
		if db == nil {
			return Stores{}, fmt.Errorf("postgres 驱动缺少已初始化数据库")
		}
		// Phase 1 uses MemoryStore; Postgres persistence hooks in Phase 2 via the same Store interface.
		return Stores{IM: NewMemoryStore()}, nil
	default:
		return Stores{}, fmt.Errorf("不支持的存储驱动: %s", driver)
	}
}
