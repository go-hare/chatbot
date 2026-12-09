package config_test

import (
	"os"
	"path/filepath"
	"testing"

	"chatbot/backend/services/im/config"
)

func TestLoadDefaultsAndValidation(t *testing.T) {
	path := filepath.Join(t.TempDir(), "im.yaml")
	if err := os.WriteFile(path, []byte("{}\n"), 0600); err != nil {
		t.Fatal(err)
	}
	c, err := config.Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if c.Process.Name != "im" || c.RPC.Name != "im-rpc" || c.RPC.Addr != "127.0.0.1:8810" || c.Storage.Driver != "memory" {
		t.Fatalf("默认配置异常: %+v", c)
	}
	if err := os.WriteFile(path, []byte("storage:\n  driver: sqlite\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := config.Load(path); err == nil {
		t.Fatal("非法 storage.driver 应该校验失败")
	}
}
