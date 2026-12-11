package dao

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"sync"

	"chatbot/backend/pkg/errno"
	"chatbot/backend/services/im/model"
	"golang.org/x/crypto/bcrypt"
)

func bcryptSecret(password string) []byte {
	if len(password) <= 72 {
		return []byte(password)
	}
	sum := sha256.Sum256([]byte(password))
	return []byte("sha256:" + hex.EncodeToString(sum[:]))
}

func HashPassword(password string) (string, error) {
	hash, err := bcrypt.GenerateFromPassword(bcryptSecret(password), bcrypt.DefaultCost)
	if err != nil {
		return "", errno.New(http.StatusInternalServerError, "INTERNAL_SERVER_ERROR", "密码加密失败").WithCause(err)
	}
	return string(hash), nil
}

func VerifyPassword(hash, password string) bool {
	if hash == "" || password == "" {
		return false
	}
	return bcrypt.CompareHashAndPassword([]byte(hash), bcryptSecret(password)) == nil
}

func HashPAT(plainToken string) string {
	sum := sha256.Sum256([]byte(plainToken))
	return hex.EncodeToString(sum[:])
}

func GeneratePAT() (plainToken, prefix, hash string, err error) {
	var raw [32]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", "", "", fmt.Errorf("生成随机令牌失败: %w", err)
	}
	plainToken = "pat_" + hex.EncodeToString(raw[:])
	prefix = plainToken[:12]
	hash = HashPAT(plainToken)
	return plainToken, prefix, hash, nil
}

var (
	seedCredsOnce sync.Once
	seedCredsData []model.UserCredential
	seedCredsErr  error
)

func seededCredentials() ([]model.UserCredential, error) {
	seedCredsOnce.Do(func() {
		const created = "2026-12-01T08:00:00Z"
		hSelf, err := HashPassword("password123")
		if err != nil {
			seedCredsErr = err
			return
		}
		hZhou, err := HashPassword("password123")
		if err != nil {
			seedCredsErr = err
			return
		}
		seedCredsData = []model.UserCredential{
			{
				UserID:       "user-self",
				Username:     "linshen",
				Email:        "lin@chatbot.local",
				PasswordHash: hSelf,
				CreatedAt:    created,
				UpdatedAt:    created,
			},
			{
				UserID:       "user-zhou",
				Username:     "zhouyun",
				Email:        "zhou@chatbot.local",
				PasswordHash: hZhou,
				CreatedAt:    created,
				UpdatedAt:    created,
			},
		}
	})
	if seedCredsErr != nil {
		return nil, seedCredsErr
	}
	out := make([]model.UserCredential, len(seedCredsData))
	copy(out, seedCredsData)
	return out, nil
}

func personalDefaultStatusesForWorkspace(workspaceID, created string) []model.IssueStatusEntry {
	if created == "" {
		created = nowISO()
	}
	return []model.IssueStatusEntry{
		{
			ID:          workspaceID + "-st-backlog",
			WorkspaceID: workspaceID,
			Key:         "backlog",
			Name:        "待规划",
			Description: "收集中的想法与备选任务",
			Category:    "unstarted",
			Color:       "#94a3b8",
			Icon:        "dotted",
			IsSystem:    false,
			Position:    0,
			CreatedAt:   created,
			UpdatedAt:   created,
		},
		{
			ID:          workspaceID + "-st-todo",
			WorkspaceID: workspaceID,
			Key:         "todo",
			Name:        "待办",
			Description: "已规划待启动的任务",
			Category:    "unstarted",
			Color:       "#64748b",
			Icon:        "circle",
			IsSystem:    true,
			Position:    1,
			CreatedAt:   created,
			UpdatedAt:   created,
		},
		{
			ID:          workspaceID + "-st-in-progress",
			WorkspaceID: workspaceID,
			Key:         "in_progress",
			Name:        "进行中",
			Description: "成员或 Agent 正在推进执行",
			Category:    "started",
			Color:       "#2563eb",
			Icon:        "half",
			IsSystem:    false,
			Position:    2,
			CreatedAt:   created,
			UpdatedAt:   created,
		},
		{
			ID:          workspaceID + "-st-in-review",
			WorkspaceID: workspaceID,
			Key:         "in_review",
			Name:        "评审中",
			Description: "等待架构或视觉走查确认",
			Category:    "started",
			Color:       "#7c3aed",
			Icon:        "three_quarters",
			IsSystem:    false,
			Position:    3,
			CreatedAt:   created,
			UpdatedAt:   created,
		},
		{
			ID:          workspaceID + "-st-done",
			WorkspaceID: workspaceID,
			Key:         "done",
			Name:        "已完成",
			Description: "已验证并交付的任务",
			Category:    "done",
			Color:       "#16a34a",
			Icon:        "check",
			IsSystem:    true,
			Position:    4,
			CreatedAt:   created,
			UpdatedAt:   created,
		},
		{
			ID:          workspaceID + "-st-cancelled",
			WorkspaceID: workspaceID,
			Key:         "cancelled",
			Name:        "已取消",
			Description: "不再执行的任务",
			Category:    "closed",
			Color:       "#94a3b8",
			Icon:        "cross",
			IsSystem:    true,
			Position:    5,
			CreatedAt:   created,
			UpdatedAt:   created,
		},
	}
}
