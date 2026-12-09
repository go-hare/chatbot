package dao_test

import (
	"testing"

	"chatbot/backend/services/im/dao"
)

func TestInitDrivers(t *testing.T) {
	stores, err := dao.Init("memory", nil)
	if err != nil || stores.IM == nil {
		t.Fatalf("memory 初始化失败: %v", err)
	}
	if _, err := dao.Init("postgres", nil); err == nil {
		t.Fatal("postgres 缺少数据库时应该失败")
	}
	if _, err := dao.Init("unknown", nil); err == nil {
		t.Fatal("未知驱动应该失败")
	}
}
