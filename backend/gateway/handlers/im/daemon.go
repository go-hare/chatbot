package im

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"chatbot/backend/gateway/daemonws"
	"chatbot/backend/gateway/dto"
	"chatbot/backend/gateway/sse"
	"chatbot/backend/kitex_gen/im"
	"chatbot/backend/pkg/errno"
	"chatbot/backend/pkg/response"
	imdao "chatbot/backend/services/im/dao"
	"github.com/bytedance/gopkg/cloud/metainfo"
	"github.com/cloudwego/hertz/pkg/app"
	"github.com/google/uuid"
	"github.com/hertz-contrib/websocket"
)

func isAllowedDaemonWSOrigin(rawOrigin string) bool {
	origin := strings.TrimSpace(rawOrigin)
	if origin == "" {
		return true
	}
	u, err := url.Parse(origin)
	if err != nil {
		return false
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return false
	}
	host := strings.ToLower(u.Hostname())
	return host == "localhost" || host == "127.0.0.1" || host == "::1"
}

var daemonWSUpgrader = websocket.HertzUpgrader{
	CheckOrigin: func(c *app.RequestContext) bool {
		return isAllowedDaemonWSOrigin(string(c.GetHeader("Origin")))
	},
}

type registerDaemonAgentItem struct {
	Platform   string            `json:"platform"`
	Name       string            `json:"name"`
	CLIPath    string            `json:"cliPath"`
	CLIVersion string            `json:"cliVersion"`
	Workdir    string            `json:"workdir"`
	Skills     *[]dto.SkillEntry `json:"skills"`
}

type registerDaemonBody struct {
	DaemonID               string                    `json:"daemonId"`
	BootID                 string                    `json:"bootId"`
	Hostname               string                    `json:"hostname"`
	Version                string                    `json:"version"`
	Capabilities           []string                  `json:"capabilities"`
	PendingTerminalTaskIDs []string                  `json:"pendingTerminalTaskIds"`
	Agents                 []registerDaemonAgentItem `json:"agents"`
}

type registeredDaemonRuntime struct {
	RuntimeID string `json:"runtimeId"`
	AgentID   string `json:"agentId"`
	Platform  string `json:"platform"`
	Name      string `json:"name"`
}

type registerDaemonResp struct {
	DaemonID string                    `json:"daemonId"`
	Runtimes []registeredDaemonRuntime `json:"runtimes"`
}

func toThriftSkillEntries(list []dto.SkillEntry) []*im.SkillEntry {
	out := make([]*im.SkillEntry, 0, len(list))
	for _, sk := range list {
		id := strings.TrimSpace(sk.ID)
		key := strings.TrimSpace(sk.Key)
		name := strings.TrimSpace(sk.Name)
		root := strings.TrimSpace(sk.Root)
		if key == "" && name != "" {
			key = name
		}
		if name == "" {
			name = key
		}
		if id == "" {
			id = "rsk-" + root + "-" + key
		}
		out = append(out, &im.SkillEntry{
			Id:          id,
			Key:         key,
			Name:        name,
			Description: sk.Description,
			Root:        root,
			Plugin:      sk.Plugin,
			Enabled:     sk.Enabled,
			SourcePath:  sk.SourcePath,
		})
	}
	return out
}

func (h *Handler) RegisterDaemon(ctx context.Context, c *app.RequestContext) {
	var body registerDaemonBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	daemonID := strings.TrimSpace(body.DaemonID)
	if daemonID == "" {
		response.Reply(c, nil, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "daemonId 不能为空"))
		return
	}
	if err := h.checkDaemonBinding(c, daemonID, "", ""); err != nil {
		response.Reply(c, nil, err)
		return
	}
	if len(body.Agents) == 0 {
		response.Reply(c, nil, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "agents 不能为空"))
		return
	}

	uid := actorID(c)
	bootID := strings.TrimSpace(body.BootID)
	runtimes := make([]registeredDaemonRuntime, 0, len(body.Agents))
	registeredRuntimeIDs := make([]string, 0, len(body.Agents))
	platformRuntime := make(map[string]string, len(body.Agents))
	runtimeSet := make(map[string]bool, len(body.Agents))
	primaryBound := make(map[string]bool, len(body.Agents))
	for _, item := range body.Agents {
		platform := strings.ToLower(strings.TrimSpace(item.Platform))
		if platform == "" {
			response.Reply(c, nil, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "agent platform 不能为空"))
			return
		}
		name := strings.TrimSpace(item.Name)
		if name == "" {
			name = strings.ToUpper(platform[:1]) + platform[1:]
		}
		runtimeID := daemonID + ":" + platform
		if existingRT, exists, rtLookupErr := h.getDaemonRuntimeStore().GetRuntimeByID(ctx, runtimeID); rtLookupErr == nil && exists {
			if existingOwner := strings.TrimSpace(existingRT.OwnerUserID); existingOwner != "" && existingOwner != uid {
				response.Reply(c, nil, errno.New(http.StatusForbidden, "FORBIDDEN", "Runtime 已被其他用户占用"))
				return
			}
		}
		if h.daemonHub != nil {
			if existingOwner, ok := h.daemonHub.RuntimeOwner(runtimeID); ok && existingOwner != "" && existingOwner != uid {
				response.Reply(c, nil, errno.New(http.StatusForbidden, "FORBIDDEN", "Runtime 已被其他用户占用"))
				return
			}
		}
		wakeState := "offline"
		req := &im.RegisterDaemonAgentRequest{
			Platform:  platform,
			Name:      name,
			RuntimeId: runtimeID,
			WakeState: &wakeState,
		}
		if item.Skills != nil {
			req.RuntimeSkills = toThriftSkillEntries(*item.Skills)
		}
		resp, err := h.client.RegisterDaemonAgent(ctx, req)
		if err != nil {
			response.Reply(c, nil, err)
			return
		}
		ag := dto.FromAgent(resp)
		capsJSON := "[]"
		if len(body.Capabilities) > 0 {
			if raw, mErr := json.Marshal(body.Capabilities); mErr == nil {
				capsJSON = string(raw)
			}
		}
		if rtErr := h.getDaemonRuntimeStore().UpsertRuntimeBinding(ctx, imdao.DaemonRuntimeRecord{
			RuntimeID:        runtimeID,
			OwnerUserID:      uid,
			DaemonID:         daemonID,
			AgentID:          ag.ID,
			Platform:         ag.Platform,
			BootID:           bootID,
			CapabilitiesJSON: capsJSON,
			Status:           "online",
		}); rtErr != nil {
			if errors.Is(rtErr, imdao.ErrRuntimeOwnershipConflict) {
				response.Reply(c, nil, errno.New(http.StatusForbidden, "FORBIDDEN", "Runtime 已被其他用户占用"))
				return
			}
			slog.Warn("持久化 Daemon Runtime 绑定失败", "runtime_id", runtimeID, "error", rtErr)
		}
		if h.daemonHub != nil {
			h.daemonHub.BindAgentRuntime(ag.ID, uid, runtimeID, ag.Platform)
			h.daemonHub.NotifyRuntimeRegistered(runtimeID, bootID, body.Capabilities)
		}
		registeredRuntimeIDs = append(registeredRuntimeIDs, runtimeID)
		platformRuntime[platform] = runtimeID
		runtimeSet[runtimeID] = true
		primaryBound[ag.ID] = true
		h.applyLivePresenceToAgent(&ag)
		h.publishAgentUpdated(ag)
		runtimes = append(runtimes, registeredDaemonRuntime{
			RuntimeID: runtimeID,
			AgentID:   ag.ID,
			Platform:  ag.Platform,
			Name:      ag.Name,
		})
	}
	if h.daemonHub != nil && h.client != nil {
		boundWS := requestDaemonTokenWorkspaceID(c)
		listWS := "all"
		if boundWS != "" {
			listWS = boundWS
		}
		if listResp, listErr := h.client.ListAgents(ctx, &im.ListAgentsRequest{WorkspaceId: listWS}); listErr == nil {
			extraAgentIDs := make([]string, 0, len(listResp.GetAgents()))
			for _, a := range listResp.GetAgents() {
				if a != nil && a.OwnerId == uid && !primaryBound[a.Id] {
					if boundWS != "" && strings.TrimSpace(a.WorkspaceId) != boundWS {
						continue
					}
					extraAgentIDs = append(extraAgentIDs, a.Id)
				}
			}
			extraWorkdirs, _ := h.getAgentWorkdirStore().GetWorkdirsByAgentIDs(ctx, extraAgentIDs)
			for _, a := range listResp.GetAgents() {
				if a == nil || a.OwnerId != uid || primaryBound[a.Id] {
					continue
				}
				if boundWS != "" && strings.TrimSpace(a.WorkspaceId) != boundWS {
					continue
				}
				rt := strings.TrimSpace(a.RuntimeId)
				matchedRuntime := ""
				if rt != "" && runtimeSet[rt] {
					matchedRuntime = rt
				} else if fallbackRT, ok := platformRuntime[strings.ToLower(strings.TrimSpace(a.Platform))]; ok {
					_, alreadyOnline := h.daemonHub.OnlineRuntimeForAgent(a.Id)
					hasPinnedWorkdir := rt != "" && strings.TrimSpace(extraWorkdirs[a.Id]) != ""
					if !alreadyOnline && !hasPinnedWorkdir {
						matchedRuntime = fallbackRT
					}
				}
				if matchedRuntime == "" {
					continue
				}
				_ = h.getDaemonRuntimeStore().UpsertAgentBinding(ctx, imdao.AgentRuntimeBinding{
					AgentID:     a.Id,
					OwnerUserID: uid,
					RuntimeID:   matchedRuntime,
					DaemonID:    daemonID,
					Platform:    a.Platform,
					WorkspaceID: strings.TrimSpace(a.WorkspaceId),
				})
				h.daemonHub.BindAgentRuntime(a.Id, uid, matchedRuntime, a.Platform)
				extraAg := dto.FromAgent(a)
				h.applyLivePresenceToAgent(&extraAg)
				h.publishAgentUpdated(extraAg)
			}
		}
	}
	if bootID != "" && len(registeredRuntimeIDs) > 0 {
		h.recoverOrphanedTasksForNewBoot(ctx, uid, registeredRuntimeIDs, bootID, body.PendingTerminalTaskIDs)
	}
	response.Success(c, registerDaemonResp{
		DaemonID: daemonID,
		Runtimes: runtimes,
	})
}

type deregisterDaemonBody struct {
	DaemonID   string   `json:"daemonId"`
	RuntimeIDs []string `json:"runtimeIds"`
}

func (h *Handler) DeregisterDaemon(ctx context.Context, c *app.RequestContext) {
	var body deregisterDaemonBody
	if err := bindOptionalJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	daemonID := strings.TrimSpace(body.DaemonID)
	if daemonID == "" && requestAuthKind(c) == AuthKindDaemon {
		daemonID = requestDaemonTokenDaemonID(c)
	}
	if err := h.checkDaemonBinding(c, daemonID, "", ""); err != nil {
		response.Reply(c, nil, err)
		return
	}
	runtimeIDs := make([]string, 0, len(body.RuntimeIDs))
	seen := make(map[string]struct{}, len(body.RuntimeIDs))
	for _, raw := range body.RuntimeIDs {
		rt := strings.TrimSpace(raw)
		if rt == "" {
			continue
		}
		if err := h.checkDaemonBinding(c, "", rt, ""); err != nil {
			response.Reply(c, nil, err)
			return
		}
		if _, dup := seen[rt]; !dup {
			seen[rt] = struct{}{}
			runtimeIDs = append(runtimeIDs, rt)
		}
	}
	uid := actorID(c)
	affectedAgents := make([]string, 0)
	if len(runtimeIDs) == 0 && daemonID != "" {
		if rows, err := h.getDaemonRuntimeStore().ListRuntimesByOwner(ctx, uid); err == nil {
			for _, rec := range rows {
				if rec.DaemonID == daemonID {
					if _, dup := seen[rec.RuntimeID]; !dup {
						seen[rec.RuntimeID] = struct{}{}
						runtimeIDs = append(runtimeIDs, rec.RuntimeID)
					}
					if strings.TrimSpace(rec.AgentID) != "" {
						affectedAgents = append(affectedAgents, rec.AgentID)
					}
				}
			}
		}
	} else {
		for _, rt := range runtimeIDs {
			if rec, ok, err := h.getDaemonRuntimeStore().GetRuntimeByID(ctx, rt); err == nil && ok && rec.OwnerUserID == uid && strings.TrimSpace(rec.AgentID) != "" {
				affectedAgents = append(affectedAgents, rec.AgentID)
			}
		}
	}
	if daemonID == "" && len(runtimeIDs) == 0 {
		response.Reply(c, nil, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "daemonId 或 runtimeIds 不能为空"))
		return
	}
	if len(runtimeIDs) > 0 {
		_ = h.getDaemonRuntimeStore().MarkRuntimesOffline(ctx, uid, runtimeIDs)
		if h.daemonHub != nil {
			h.daemonHub.MarkRuntimesOfflineForce(uid, runtimeIDs)
		}
	}
	if len(affectedAgents) > 0 {
		go func(owner string, agents []string) {
			for _, agID := range agents {
				h.broadcastDaemonAgentPresence(owner, agID, "")
			}
		}(uid, affectedAgents)
	}
	response.Success(c, map[string]any{
		"deregistered": true,
		"daemonId":     daemonID,
		"runtimeIds":   runtimeIDs,
	})
}

func (h *Handler) GetDaemonStatus(_ context.Context, c *app.RequestContext) {
	runtimes := make([]daemonws.OnlineRuntimeInfo, 0)
	if h.daemonHub != nil {
		runtimes = h.daemonHub.ListOnlineRuntimesForUser(actorID(c))
	}
	if requestAuthKind(c) == AuthKindDaemon {
		boundDaemonID := requestDaemonTokenDaemonID(c)
		filtered := make([]daemonws.OnlineRuntimeInfo, 0, len(runtimes))
		for _, rt := range runtimes {
			if rt.DaemonID == boundDaemonID || strings.HasPrefix(rt.RuntimeID, boundDaemonID+":") {
				filtered = append(filtered, rt)
			}
		}
		runtimes = filtered
	}
	response.Success(c, map[string]any{
		"runtimes": runtimes,
	})
}

func (h *Handler) DaemonWebSocket(_ context.Context, c *app.RequestContext) {
	if h.daemonHub == nil {
		response.Reply(c, nil, errno.New(http.StatusServiceUnavailable, "SERVICE_UNAVAILABLE", "Daemon Hub 未就绪"))
		return
	}
	daemonID := strings.TrimSpace(c.Query("daemonId"))
	rawRuntimes := strings.TrimSpace(c.Query("runtimeIds"))
	var runtimeIDs []string
	for _, part := range strings.Split(rawRuntimes, ",") {
		if rt := strings.TrimSpace(part); rt != "" {
			runtimeIDs = append(runtimeIDs, rt)
		}
	}
	if daemonID == "" || len(runtimeIDs) == 0 {
		response.Reply(c, nil, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "daemonId 与 runtimeIds 不能为空"))
		return
	}
	if err := h.checkDaemonBinding(c, daemonID, "", ""); err != nil {
		response.Reply(c, nil, err)
		return
	}
	for _, rt := range runtimeIDs {
		if err := h.checkDaemonBinding(c, "", rt, ""); err != nil {
			response.Reply(c, nil, err)
			return
		}
	}
	uid := actorID(c)
	wsScope := requestDaemonTokenWorkspaceID(c)
	connAuth := daemonws.ConnAuth{
		Kind:      requestAuthKind(c),
		TokenID:   requestDaemonTokenID(c),
		TokenHash: requestAuthTokenHash(c),
	}
	if err := daemonWSUpgrader.Upgrade(c, func(conn *websocket.Conn) {
		h.daemonHub.RegisterConnWithAuth(uid, daemonID, wsScope, connAuth, runtimeIDs, conn)
	}); err != nil {
		slog.Debug("daemon websocket upgrade failed", "daemon_id", daemonID, "user_id", uid, "error", err)
	}
}

type claimDaemonTaskBody struct {
	RuntimeID          string   `json:"runtimeId"`
	RuntimeIDs         []string `json:"runtimeIds"`
	MaxTasks           int      `json:"maxTasks"`
	HeldTaskIDs        []string `json:"heldTaskIds"`
	RecoverUndelivered bool     `json:"recoverUndelivered"`
}

func (h *Handler) ClaimDaemonTask(ctx context.Context, c *app.RequestContext) {
	var body claimDaemonTaskBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	if len(body.HeldTaskIDs) > imdao.MaxHeldTaskIDs {
		response.Reply(c, nil, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "heldTaskIds 数量不能超过 4096"))
		return
	}
	runtimeIDs := make([]string, 0, len(body.RuntimeIDs)+1)
	seen := make(map[string]struct{}, len(body.RuntimeIDs)+1)
	for _, rawRT := range body.RuntimeIDs {
		if rt := strings.TrimSpace(rawRT); rt != "" {
			if _, dup := seen[rt]; !dup {
				seen[rt] = struct{}{}
				runtimeIDs = append(runtimeIDs, rt)
			}
		}
	}
	if rt := strings.TrimSpace(body.RuntimeID); rt != "" {
		if _, dup := seen[rt]; !dup {
			seen[rt] = struct{}{}
			runtimeIDs = append(runtimeIDs, rt)
		}
	}
	if len(runtimeIDs) == 0 {
		response.Reply(c, nil, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "runtimeId 或 runtimeIds 不能为空"))
		return
	}
	for _, rt := range runtimeIDs {
		if err := h.checkDaemonBinding(c, "", rt, ""); err != nil {
			response.Reply(c, nil, err)
			return
		}
	}
	maxTasks := body.MaxTasks
	if maxTasks <= 0 {
		if len(body.RuntimeIDs) > 0 || body.RecoverUndelivered {
			maxTasks = len(runtimeIDs)
		} else {
			maxTasks = 1
		}
	}
	if maxTasks > imdao.MaxBatchClaimTasks {
		maxTasks = imdao.MaxBatchClaimTasks
	}
	var tasks []*daemonws.DaemonTask
	if h.daemonHub != nil {
		tasks = h.daemonHub.ClaimTasksBatchContext(ctx, actorID(c), runtimeIDs, requestDaemonTokenWorkspaceID(c), maxTasks, body.HeldTaskIDs, body.RecoverUndelivered)
	}
	var first *daemonws.DaemonTask
	if len(tasks) > 0 {
		first = tasks[0]
	}
	response.Success(c, map[string]any{
		"task":  first,
		"tasks": tasks,
	})
}

func (h *Handler) GetDaemonTaskStatus(ctx context.Context, c *app.RequestContext) {
	taskID := strings.TrimSpace(c.Param("id"))
	if err := h.checkTaskTokenScope(c, taskID); err != nil {
		response.Reply(c, nil, err)
		return
	}
	if taskID == "" {
		response.Reply(c, nil, errno.New(http.StatusNotFound, "NOT_FOUND", "任务不存在"))
		return
	}
	uid := actorID(c)
	var (
		status      string
		runtimeID   string
		workspaceID string
		ownerUserID string
	)
	if rec, exists, err := h.getDaemonTaskStore().GetTask(ctx, taskID); err == nil && exists {
		status = rec.Status
		runtimeID = rec.RuntimeID
		workspaceID = rec.WorkspaceID
		ownerUserID = rec.OwnerUserID
	} else if h.daemonHub != nil {
		if active, ok := h.daemonHub.GetRunningTask(taskID); ok && active != nil {
			active.Mu.Lock()
			switch {
			case active.Done:
				status = imdao.DaemonTaskStatusSucceeded
			case active.CancelRequested:
				status = imdao.DaemonTaskStatusCancelling
			case active.Started:
				status = imdao.DaemonTaskStatusRunning
			default:
				status = imdao.DaemonTaskStatusDispatched
			}
			active.Mu.Unlock()
			runtimeID = active.Task.RuntimeID
			workspaceID = active.Task.WorkspaceID
			ownerUserID = active.OwnerUserID
		}
	}
	if status == "" {
		response.Reply(c, nil, errno.New(http.StatusNotFound, "NOT_FOUND", "任务不存在"))
		return
	}
	if ownerUserID != "" && ownerUserID != uid {
		response.Reply(c, nil, errno.New(http.StatusForbidden, "FORBIDDEN", "无权查看其他用户的 Daemon 任务"))
		return
	}
	if err := h.checkTaskTokenScope(c, taskID, runtimeID); err != nil {
		response.Reply(c, nil, err)
		return
	}
	if err := h.checkDaemonBinding(c, "", runtimeID, workspaceID); err != nil {
		response.Reply(c, nil, err)
		return
	}
	response.Success(c, map[string]any{
		"taskId":   taskID,
		"status":   status,
		"terminal": imdao.IsTerminalDaemonTaskStatus(status),
	})
}

func (h *Handler) resolveOwnedTaskForWrite(ctx context.Context, taskID, uid string) (*daemonws.ActiveTask, string, string, string, bool, error) {
	if h.daemonHub == nil || taskID == "" {
		return nil, "", "", "", false, errno.New(http.StatusNotFound, "NOT_FOUND", "任务不存在")
	}
	rec, dbExists, dbErr := h.getDaemonTaskStore().GetTask(ctx, taskID)
	if dbErr == nil && dbExists {
		if rec.OwnerUserID != "" && rec.OwnerUserID != uid {
			return nil, "", "", "", false, errno.New(http.StatusForbidden, "FORBIDDEN", "无权操作其他用户的 Daemon 任务")
		}
		var active *daemonws.ActiveTask
		if mem, ok := h.daemonHub.GetRunningTask(taskID); ok {
			active = mem
		} else if imdao.IsActiveDaemonTaskStatus(rec.Status) {
			active = h.daemonHub.RehydrateRunningTask(activeTaskFromRecord(rec))
		}
		if active != nil {
			h.daemonHub.TouchRunningTask(taskID)
		}
		return active, rec.RuntimeID, rec.WorkspaceID, rec.Status, true, nil
	}
	if active, ok := h.daemonHub.GetRunningTask(taskID); ok && active != nil {
		if active.OwnerUserID != "" && active.OwnerUserID != uid {
			return nil, "", "", "", false, errno.New(http.StatusForbidden, "FORBIDDEN", "无权操作其他用户的 Daemon 任务")
		}
		active.Mu.Lock()
		st := imdao.DaemonTaskStatusDispatched
		switch {
		case active.Done:
			st = imdao.DaemonTaskStatusSucceeded
		case active.CancelRequested:
			st = imdao.DaemonTaskStatusCancelling
		case active.Started:
			st = imdao.DaemonTaskStatusRunning
		}
		active.Mu.Unlock()
		h.daemonHub.TouchRunningTask(taskID)
		return active, active.Task.RuntimeID, active.Task.WorkspaceID, st, false, nil
	}
	return nil, "", "", "", false, errno.New(http.StatusNotFound, "NOT_FOUND", "任务不存在")
}

func (h *Handler) ExtendDaemonTaskPrepareLease(ctx context.Context, c *app.RequestContext) {
	taskID := strings.TrimSpace(c.Param("id"))
	if err := h.checkTaskTokenScope(c, taskID); err != nil {
		response.Reply(c, nil, err)
		return
	}
	_, runtimeID, workspaceID, status, inDB, err := h.resolveOwnedTaskForWrite(ctx, taskID, actorID(c))
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	if err := h.checkTaskTokenScope(c, taskID, runtimeID); err != nil {
		response.Reply(c, nil, err)
		return
	}
	if err := h.checkDaemonBinding(c, "", runtimeID, workspaceID); err != nil {
		response.Reply(c, nil, err)
		return
	}
	if status == imdao.DaemonTaskStatusCancelling || status == imdao.DaemonTaskStatusCancelled {
		response.Reply(c, nil, errno.New(http.StatusConflict, "TASK_CANCELLED", "任务已取消，无法续期准备租约"))
		return
	}
	if imdao.IsTerminalDaemonTaskStatus(status) {
		response.Reply(c, nil, errno.New(http.StatusConflict, "TASK_TERMINAL", "任务已进入终态，无法续期准备租约"))
		return
	}
	if !inDB {
		response.Success(c, map[string]any{
			"extended":     true,
			"taskId":       taskID,
			"leaseSeconds": int(imdao.DefaultTaskPrepareLease.Seconds()),
		})
		return
	}
	extended, leaseErr := h.getDaemonTaskStore().ExtendTaskPrepareLease(ctx, taskID, runtimeID, requestTaskTokenClaimGen(c), imdao.DefaultTaskPrepareLease)
	if leaseErr != nil {
		switch {
		case errors.Is(leaseErr, imdao.ErrTaskCancelled):
			response.Reply(c, nil, errno.New(http.StatusConflict, "TASK_CANCELLED", "任务已取消，无法续期准备租约"))
		case errors.Is(leaseErr, imdao.ErrTaskTerminal):
			response.Reply(c, nil, errno.New(http.StatusConflict, "TASK_TERMINAL", "任务已进入终态，无法续期准备租约"))
		case errors.Is(leaseErr, imdao.ErrTaskStaleClaim):
			response.Reply(c, nil, errno.New(http.StatusConflict, "TASK_STALE_CLAIM", "任务已被更新的领取接管，无法续期准备租约"))
		default:
			slog.Warn("延长 Daemon 任务 prepare_lease 失败", "task_id", taskID, "error", leaseErr)
			response.Reply(c, nil, errno.New(http.StatusInternalServerError, "INTERNAL", "延长任务准备租约失败"))
		}
		return
	}
	response.Success(c, map[string]any{
		"extended":     extended,
		"taskId":       taskID,
		"leaseSeconds": int(imdao.DefaultTaskPrepareLease.Seconds()),
	})
}

type pinDaemonTaskSessionBody struct {
	SessionID string `json:"sessionId"`
}

func (h *Handler) PinDaemonTaskSession(ctx context.Context, c *app.RequestContext) {
	var body pinDaemonTaskSessionBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	sessionID := stripNUL(strings.TrimSpace(body.SessionID))
	if sessionID == "" {
		response.Reply(c, nil, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "sessionId 不能为空"))
		return
	}
	taskID := strings.TrimSpace(c.Param("id"))
	if err := h.checkTaskTokenScope(c, taskID); err != nil {
		response.Reply(c, nil, err)
		return
	}
	uid := actorID(c)
	active, runtimeID, workspaceID, err := h.resolveOwnedTaskForSessionPin(ctx, taskID, uid)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	if err := h.checkTaskTokenScope(c, taskID, runtimeID); err != nil {
		response.Reply(c, nil, err)
		return
	}
	if err := h.checkDaemonBinding(c, "", runtimeID, workspaceID); err != nil {
		response.Reply(c, nil, err)
		return
	}
	if active != nil {
		active.Mu.Lock()
		active.SessionID = sessionID
		active.Mu.Unlock()
	}
	if pinErr := h.getDaemonTaskStore().PinTaskSession(ctx, taskID, sessionID); pinErr != nil {
		slog.Warn("持久化 Daemon 任务 session_id 失败", "task_id", taskID, "error", pinErr)
		response.Reply(c, nil, errno.New(http.StatusInternalServerError, "INTERNAL", "记录任务会话失败"))
		return
	}
	response.Success(c, map[string]any{
		"pinned":    true,
		"taskId":    taskID,
		"sessionId": sessionID,
	})
}

func (h *Handler) resolveOwnedTaskForSessionPin(ctx context.Context, taskID, uid string) (*daemonws.ActiveTask, string, string, error) {
	if h.daemonHub == nil || taskID == "" {
		return nil, "", "", errno.New(http.StatusNotFound, "NOT_FOUND", "任务不存在")
	}
	if active, ok := h.daemonHub.GetRunningTask(taskID); ok {
		if active.OwnerUserID != "" && active.OwnerUserID != uid {
			return nil, "", "", errno.New(http.StatusForbidden, "FORBIDDEN", "无权操作其他用户的 Daemon 任务")
		}
		h.daemonHub.TouchRunningTask(taskID)
		return active, active.Task.RuntimeID, active.Task.WorkspaceID, nil
	}
	rec, exists, err := h.getDaemonTaskStore().GetTask(ctx, taskID)
	if err != nil || !exists {
		return nil, "", "", errno.New(http.StatusNotFound, "NOT_FOUND", "任务不存在")
	}
	if rec.OwnerUserID != "" && rec.OwnerUserID != uid {
		return nil, "", "", errno.New(http.StatusForbidden, "FORBIDDEN", "无权操作其他用户的 Daemon 任务")
	}
	if imdao.IsActiveDaemonTaskStatus(rec.Status) {
		active := h.daemonHub.RehydrateRunningTask(activeTaskFromRecord(rec))
		h.daemonHub.TouchRunningTask(taskID)
		return active, rec.RuntimeID, rec.WorkspaceID, nil
	}
	if rec.Status == imdao.DaemonTaskStatusCancelled {
		return nil, rec.RuntimeID, rec.WorkspaceID, nil
	}
	return nil, "", "", errno.New(http.StatusConflict, "CONFLICT", "任务已进入终态，无法写入会话 ID")
}

type startDaemonTaskBody struct {
	SessionID string `json:"sessionId"`
	BootID    string `json:"bootId"`
}

func (h *Handler) StartDaemonTask(ctx context.Context, c *app.RequestContext) {
	var body startDaemonTaskBody
	if err := bindOptionalJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	taskID := strings.TrimSpace(c.Param("id"))
	if err := h.checkTaskTokenScope(c, taskID); err != nil {
		response.Reply(c, nil, err)
		return
	}
	active, runtimeID, workspaceID, status, inDB, err := h.resolveOwnedTaskForWrite(ctx, taskID, actorID(c))
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	if err := h.checkTaskTokenScope(c, taskID, runtimeID); err != nil {
		response.Reply(c, nil, err)
		return
	}
	if err := h.checkDaemonBinding(c, "", runtimeID, workspaceID); err != nil {
		response.Reply(c, nil, err)
		return
	}
	if status == imdao.DaemonTaskStatusCancelling || status == imdao.DaemonTaskStatusCancelled {
		response.Reply(c, nil, errno.New(http.StatusConflict, "TASK_CANCELLED", "任务已取消，禁止启动"))
		return
	}
	if imdao.IsTerminalDaemonTaskStatus(status) {
		response.Reply(c, nil, errno.New(http.StatusConflict, "TASK_TERMINAL", "任务已进入终态，禁止启动"))
		return
	}
	sessionID := stripNUL(strings.TrimSpace(body.SessionID))
	if sessionID == "" && active != nil {
		active.Mu.Lock()
		sessionID = active.SessionID
		active.Mu.Unlock()
	}
	if inDB {
		startErr := h.getDaemonTaskStore().TransitionTaskStarted(
			ctx,
			taskID,
			runtimeID,
			strings.TrimSpace(body.BootID),
			sessionID,
			requestTaskTokenClaimGen(c),
		)
		if startErr != nil {
			switch {
			case errors.Is(startErr, imdao.ErrTaskCancelled):
				response.Reply(c, nil, errno.New(http.StatusConflict, "TASK_CANCELLED", "任务已取消，禁止启动"))
			case errors.Is(startErr, imdao.ErrTaskTerminal):
				response.Reply(c, nil, errno.New(http.StatusConflict, "TASK_TERMINAL", "任务已进入终态，禁止启动"))
			case errors.Is(startErr, imdao.ErrTaskStaleClaim):
				response.Reply(c, nil, errno.New(http.StatusConflict, "TASK_STALE_CLAIM", "任务已被更新的领取接管，禁止启动"))
			default:
				slog.Warn("标记 Daemon 任务进入 running 状态失败", "task_id", taskID, "error", startErr)
				response.Reply(c, nil, errno.New(http.StatusInternalServerError, "INTERNAL", "启动任务状态更新失败"))
			}
			return
		}
	}
	if active != nil {
		active.Mu.Lock()
		active.Started = true
		if sessionID != "" {
			active.SessionID = sessionID
		}
		active.Mu.Unlock()
	}
	response.Success(c, map[string]any{"started": true, "taskId": taskID})
}

const (
	restrictedToolInputPlaceholder  = "[受限工具调用详情已隐藏]"
	restrictedToolOutputPlaceholder = "[受限工具输出已隐藏]"
)

func isRestrictedToolDetails(active *daemonws.ActiveTask) bool {
	if active == nil {
		return false
	}
	return strings.EqualFold(strings.TrimSpace(active.ToolDetailsVisibility), "restricted")
}

func stripNUL(s string) string {
	if !strings.ContainsRune(s, '\x00') {
		return s
	}
	return strings.ReplaceAll(s, "\x00", "")
}

func redactTaskParts(parts []*dto.ContentPart, restricted bool) {
	for _, p := range parts {
		if p == nil {
			continue
		}
		if p.Text != "" {
			p.Text = stripNUL(sse.RedactSecrets(p.Text))
		}
		if p.Type == "tool-call" {
			p.ToolName = stripNUL(p.ToolName)
			p.ToolCallID = stripNUL(p.ToolCallID)
			p.ParentCallID = stripNUL(p.ParentCallID)
			if restricted {
				if p.ArgsText != "" {
					p.ArgsText = restrictedToolInputPlaceholder
				}
				if p.Result != "" {
					p.Result = restrictedToolOutputPlaceholder
				}
			} else {
				if p.ArgsText != "" {
					p.ArgsText = stripNUL(sse.RedactSecrets(p.ArgsText))
				}
				if p.Result != "" {
					p.Result = stripNUL(sse.RedactSecrets(p.Result))
				}
			}
		}
	}
}

type daemonTaskEventsBody struct {
	Events []daemonws.TaskEvent `json:"events"`
}

const gatewayToolOutputBudget = 8192

func truncateToolOutputUTF8(s string, maxBytes int) string {
	if maxBytes <= 0 || len(s) <= maxBytes {
		return s
	}
	end := maxBytes
	for end > 0 && !utf8.RuneStart(s[end]) {
		end--
	}
	return s[:end]
}

func orderTaskEventsBySeq(events []daemonws.TaskEvent) []daemonws.TaskEvent {
	if len(events) <= 1 {
		return events
	}
	ordered := append([]daemonws.TaskEvent(nil), events...)
	var seqIdx []int
	var seqEvs []daemonws.TaskEvent
	for i, ev := range ordered {
		if ev.Seq > 0 {
			seqIdx = append(seqIdx, i)
			seqEvs = append(seqEvs, ev)
		}
	}
	if len(seqEvs) <= 1 {
		return ordered
	}
	sort.SliceStable(seqEvs, func(i, j int) bool {
		return seqEvs[i].Seq < seqEvs[j].Seq
	})
	for k, origIdx := range seqIdx {
		ordered[origIdx] = seqEvs[k]
	}
	return ordered
}

func applyTaskEventsToState(
	events []daemonws.TaskEvent,
	restricted bool,
	groupID, messageID string,
	lastSeq *int,
	textBuf *string,
	reasoningBuf *string,
	parts *[]*dto.ContentPart,
) ([]map[string]any, int) {
	ordered := orderTaskEventsBySeq(events)
	toolCalls := make(map[string]*dto.ContentPart, len(*parts))
	for _, p := range *parts {
		if p != nil && p.Type == "tool-call" && p.ToolCallID != "" {
			toolCalls[p.ToolCallID] = p
		}
	}
	var textB, reasoningB strings.Builder
	textB.WriteString(stripNUL(*textBuf))
	reasoningB.WriteString(stripNUL(*reasoningBuf))
	curParts := *parts
	ssePayloads := make([]map[string]any, 0, len(ordered))
	applied := 0

	for _, ev := range ordered {
		if ev.Seq > 0 && lastSeq != nil {
			if ev.Seq <= *lastSeq {
				continue
			}
			*lastSeq = ev.Seq
		}
		applied++
		parentCallID := stripNUL(strings.TrimSpace(ev.ParentCallID))
		switch ev.Type {
		case "thinking":
			rawContent := stripNUL(ev.Content)
			if rawContent == "" {
				continue
			}
			content := stripNUL(sse.RedactSecrets(rawContent))
			if parentCallID == "" {
				reasoningB.WriteString(content)
			}
			if n := len(curParts); n > 0 && curParts[n-1].Type == "reasoning" && curParts[n-1].ParentCallID == parentCallID {
				curParts[n-1].Text += content
			} else {
				curParts = append(curParts, &dto.ContentPart{
					Type:         "reasoning",
					Text:         content,
					ParentCallID: parentCallID,
				})
			}
			payload := map[string]any{
				"type":      "message.part.delta",
				"groupId":   groupID,
				"messageId": messageID,
				"partType":  "reasoning",
				"textDelta": content,
			}
			if parentCallID != "" {
				payload["parentCallId"] = parentCallID
			}
			ssePayloads = append(ssePayloads, payload)
		case "text":
			rawContent := stripNUL(ev.Content)
			if rawContent == "" {
				continue
			}
			content := stripNUL(sse.RedactSecrets(rawContent))
			if parentCallID == "" {
				textB.WriteString(content)
			}
			if n := len(curParts); n > 0 && curParts[n-1].Type == "text" && curParts[n-1].ParentCallID == parentCallID {
				curParts[n-1].Text += content
			} else {
				curParts = append(curParts, &dto.ContentPart{
					Type:         "text",
					Text:         content,
					ParentCallID: parentCallID,
				})
			}
			payload := map[string]any{
				"type":      "message.part.delta",
				"groupId":   groupID,
				"messageId": messageID,
				"partType":  "text",
				"textDelta": content,
			}
			if parentCallID != "" {
				payload["parentCallId"] = parentCallID
			}
			ssePayloads = append(ssePayloads, payload)
		case "tool_use":
			callID := stripNUL(strings.TrimSpace(ev.CallID))
			if callID == "" {
				callID = "tc-" + strings.ReplaceAll(uuid.NewString(), "-", "")[:8]
			}
			toolName := stripNUL(ev.Tool)
			argsText := "{}"
			if restricted {
				argsText = restrictedToolInputPlaceholder
			} else {
				if len(ev.Input) > 0 {
					if b, mErr := json.Marshal(ev.Input); mErr == nil {
						argsText = string(b)
					}
				}
				argsText = stripNUL(sse.RedactSecrets(argsText))
			}
			part := &dto.ContentPart{
				Type:         "tool-call",
				ToolCallID:   callID,
				ToolName:     toolName,
				ArgsText:     argsText,
				ParentCallID: parentCallID,
			}
			toolCalls[callID] = part
			curParts = append(curParts, part)
			payload := map[string]any{
				"type":       "message.part.delta",
				"groupId":    groupID,
				"messageId":  messageID,
				"partType":   "tool-call-start",
				"toolCallId": callID,
				"toolName":   toolName,
				"argsText":   argsText,
			}
			if parentCallID != "" {
				payload["parentCallId"] = parentCallID
			}
			ssePayloads = append(ssePayloads, payload)
		case "tool_result":
			callID := stripNUL(strings.TrimSpace(ev.CallID))
			toolName := stripNUL(ev.Tool)
			outputText := truncateToolOutputUTF8(stripNUL(sse.RedactSecrets(stripNUL(ev.Output))), gatewayToolOutputBudget)
			if restricted {
				outputText = restrictedToolOutputPlaceholder
			}
			if part, exists := toolCalls[callID]; exists {
				part.Result = outputText
				part.IsError = ev.IsError
				if toolName == "" {
					toolName = part.ToolName
				}
				if parentCallID == "" {
					parentCallID = part.ParentCallID
				}
			} else {
				if toolName == "" {
					toolName = "Tool"
				}
				part := &dto.ContentPart{
					Type:         "tool-call",
					ToolCallID:   callID,
					ToolName:     toolName,
					ArgsText:     "{}",
					Result:       outputText,
					IsError:      ev.IsError,
					ParentCallID: parentCallID,
				}
				if callID != "" {
					toolCalls[callID] = part
				}
				curParts = append(curParts, part)
			}
			payload := map[string]any{
				"type":       "message.part.delta",
				"groupId":    groupID,
				"messageId":  messageID,
				"partType":   "tool-call-result",
				"toolCallId": callID,
				"toolName":   toolName,
				"result":     outputText,
				"isError":    ev.IsError,
			}
			if parentCallID != "" {
				payload["parentCallId"] = parentCallID
			}
			ssePayloads = append(ssePayloads, payload)
		case "error":
			rawContent := stripNUL(ev.Content)
			if rawContent == "" {
				continue
			}
			content := stripNUL(sse.RedactSecrets(rawContent))
			if parentCallID == "" {
				textB.WriteString(content)
			}
			if n := len(curParts); n > 0 && curParts[n-1].Type == "text" && curParts[n-1].ParentCallID == parentCallID {
				curParts[n-1].Text += content
			} else {
				curParts = append(curParts, &dto.ContentPart{
					Type:         "text",
					Text:         content,
					ParentCallID: parentCallID,
				})
			}
			payload := map[string]any{
				"type":      "message.part.delta",
				"groupId":   groupID,
				"messageId": messageID,
				"partType":  "text",
				"textDelta": content,
			}
			if parentCallID != "" {
				payload["parentCallId"] = parentCallID
			}
			ssePayloads = append(ssePayloads, payload)
		}
	}
	*textBuf = textB.String()
	*reasoningBuf = reasoningB.String()
	*parts = curParts
	return ssePayloads, applied
}

func syncActiveFromDBRecord(active *daemonws.ActiveTask, rec imdao.DaemonTaskRecord) {
	if active == nil {
		return
	}
	var parts []*dto.ContentPart
	if strings.TrimSpace(rec.PartsJSON) != "" {
		_ = json.Unmarshal([]byte(rec.PartsJSON), &parts)
	}
	toolCalls := make(map[string]*dto.ContentPart, len(parts))
	for _, p := range parts {
		if p != nil && p.Type == "tool-call" && p.ToolCallID != "" {
			toolCalls[p.ToolCallID] = p
		}
	}
	active.Mu.Lock()
	active.TextBuf.Reset()
	active.TextBuf.WriteString(rec.TextBuf)
	active.ReasoningBuf.Reset()
	active.ReasoningBuf.WriteString(rec.ReasoningBuf)
	active.Parts = parts
	active.ToolCalls = toolCalls
	if rec.ClaimGen > active.ClaimGen {
		active.ClaimGen = rec.ClaimGen
	}
	if rec.LastEventSeq > active.LastEventSeq {
		active.LastEventSeq = rec.LastEventSeq
	}
	if strings.TrimSpace(rec.SessionID) != "" {
		active.SessionID = rec.SessionID
	}
	if rec.Status == imdao.DaemonTaskStatusCancelling {
		active.CancelRequested = true
	}
	active.Mu.Unlock()
}

func (h *Handler) PushDaemonTaskEvents(ctx context.Context, c *app.RequestContext) {
	var body daemonTaskEventsBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	taskID := strings.TrimSpace(c.Param("id"))
	if err := h.checkTaskTokenScope(c, taskID); err != nil {
		response.Reply(c, nil, err)
		return
	}
	active, runtimeID, workspaceID, status, _, err := h.resolveOwnedTaskForWrite(ctx, taskID, actorID(c))
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	if err := h.checkTaskTokenScope(c, taskID, runtimeID); err != nil {
		response.Reply(c, nil, err)
		return
	}
	if err := h.checkDaemonBinding(c, "", runtimeID, workspaceID); err != nil {
		response.Reply(c, nil, err)
		return
	}
	if imdao.IsTerminalDaemonTaskStatus(status) || active == nil {
		reason := "TASK_TERMINAL"
		if status == imdao.DaemonTaskStatusCancelled {
			reason = "TASK_CANCELLED"
		}
		response.Reply(c, nil, errno.New(http.StatusConflict, reason, "任务已进入终态，拒绝写入流式事件"))
		return
	}
	restricted := isRestrictedToolDetails(active)

	var ssePayloads []map[string]any
	var applied int
	updatedRec, foundInDB, atomicErr := h.getDaemonTaskStore().UpdateTaskProgressAtomic(ctx, taskID, func(rec *imdao.DaemonTaskRecord) {
		var parts []*dto.ContentPart
		if strings.TrimSpace(rec.PartsJSON) != "" {
			_ = json.Unmarshal([]byte(rec.PartsJSON), &parts)
		}
		ssePayloads, applied = applyTaskEventsToState(
			body.Events,
			restricted,
			active.Task.GroupID,
			active.Task.MessageID,
			&rec.LastEventSeq,
			&rec.TextBuf,
			&rec.ReasoningBuf,
			&parts,
		)
		rec.PartsJSON = marshalTaskPartsJSON(parts)
	})
	if atomicErr != nil {
		slog.Warn("原子持久化 Daemon 任务进度失败", "task_id", taskID, "error", atomicErr)
	}
	if foundInDB {
		syncActiveFromDBRecord(active, updatedRec)
	} else {
		if rec, exists, getErr := h.getDaemonTaskStore().GetTask(ctx, taskID); getErr == nil && exists && imdao.IsTerminalDaemonTaskStatus(rec.Status) {
			reason := "TASK_TERMINAL"
			if rec.Status == imdao.DaemonTaskStatusCancelled {
				reason = "TASK_CANCELLED"
			}
			response.Reply(c, nil, errno.New(http.StatusConflict, reason, "任务已进入终态，拒绝写入流式事件"))
			return
		}
		active.Mu.Lock()
		if active.Done {
			active.Mu.Unlock()
			response.Reply(c, nil, errno.New(http.StatusConflict, "TASK_TERMINAL", "任务已进入终态，拒绝写入流式事件"))
			return
		}
		textStr := active.TextBuf.String()
		reasoningStr := active.ReasoningBuf.String()
		parts := active.Parts
		ssePayloads, applied = applyTaskEventsToState(
			body.Events,
			restricted,
			active.Task.GroupID,
			active.Task.MessageID,
			&active.LastEventSeq,
			&textStr,
			&reasoningStr,
			&parts,
		)
		active.TextBuf.Reset()
		active.TextBuf.WriteString(textStr)
		active.ReasoningBuf.Reset()
		active.ReasoningBuf.WriteString(reasoningStr)
		active.Parts = parts
		active.ToolCalls = make(map[string]*dto.ContentPart, len(parts))
		for _, p := range parts {
			if p != nil && p.Type == "tool-call" && p.ToolCallID != "" {
				active.ToolCalls[p.ToolCallID] = p
			}
		}
		active.Mu.Unlock()
	}

	if h.hub != nil {
		for _, payload := range ssePayloads {
			h.publishTaskEvent(active, "message.part.delta", payload)
		}
	}
	response.Success(c, map[string]any{"accepted": applied})
}

type completeDaemonTaskBody struct {
	Output    string         `json:"output"`
	Reasoning string         `json:"reasoning"`
	SessionID string         `json:"sessionId"`
	Usage     map[string]any `json:"usage"`
}

func (h *Handler) CompleteDaemonTask(ctx context.Context, c *app.RequestContext) {
	var body completeDaemonTaskBody
	if err := bindOptionalJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	taskID := strings.TrimSpace(c.Param("id"))
	if err := h.checkTaskTokenScope(c, taskID); err != nil {
		response.Reply(c, nil, err)
		return
	}
	uid := actorID(c)
	active, alreadyTerminal, err := h.resolveOwnedTaskForTerminal(ctx, taskID, uid)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	if alreadyTerminal {
		response.Success(c, map[string]any{"completed": true, "alreadyTerminal": true})
		return
	}
	if err := h.checkTaskTokenScope(c, taskID, active.Task.RuntimeID); err != nil {
		response.Reply(c, nil, err)
		return
	}
	if err := h.checkDaemonBinding(c, "", active.Task.RuntimeID, active.Task.WorkspaceID); err != nil {
		response.Reply(c, nil, err)
		return
	}

	dbRec, dbExists, _ := h.getDaemonTaskStore().GetTask(ctx, taskID)
	if dbExists {
		if imdao.IsTerminalDaemonTaskStatus(dbRec.Status) {
			if h.daemonHub != nil {
				h.daemonHub.FinishTask(taskID)
			}
			response.Success(c, map[string]any{"completed": true, "alreadyTerminal": true})
			return
		}
		syncActiveFromDBRecord(active, dbRec)
	}
	active.Mu.Lock()
	wasCancelling := active.CancelRequested || (dbExists && dbRec.Status == imdao.DaemonTaskStatusCancelling)
	active.Mu.Unlock()

	if wasCancelling {
		finalMsg, finErr := h.finalizeDaemonTaskFailure(ctx, active, true, "任务已取消")
		if finErr != nil {
			response.Reply(c, nil, finErr)
			return
		}
		changed, prevStatus, transErr := h.getDaemonTaskStore().TransitionTaskTerminal(ctx, taskID, imdao.DaemonTaskStatusCancelled)
		if transErr != nil {
			slog.Warn("更新取消中 Daemon 任务终态失败", "task_id", taskID, "error", transErr)
			response.Reply(c, nil, errno.New(http.StatusInternalServerError, "INTERNAL", "更新任务终态失败，请重试"))
			return
		}
		if h.daemonHub != nil {
			h.daemonHub.FinishTask(taskID)
			msgID := finalMsg.ID
			if msgID == "" {
				msgID = active.Task.MessageID
			}
			h.daemonHub.NotifyTaskFinishedWithOutcome(active.Task.RuntimeID, taskID, "failed", msgID, "任务已取消")
		}
		if !changed && imdao.IsTerminalDaemonTaskStatus(prevStatus) {
			response.Success(c, map[string]any{"completed": true, "alreadyTerminal": true})
			return
		}
		response.Success(c, finalMsg)
		return
	}

	active.Mu.Lock()
	if active.Done {
		active.Mu.Unlock()
		active.NotifyTerminal("succeeded", active.Task.MessageID, "")
		response.Success(c, map[string]any{"completed": true})
		return
	}
	if sid := stripNUL(strings.TrimSpace(body.SessionID)); sid != "" {
		active.SessionID = sid
	}
	restricted := isRestrictedToolDetails(active)
	reasoning := stripNUL(sse.RedactSecrets(active.ReasoningBuf.String()))
	partsSnapshot := append([]*dto.ContentPart(nil), active.Parts...)
	if reasoning == "" && body.Reasoning != "" {
		reasoning = stripNUL(sse.RedactSecrets(stripNUL(body.Reasoning)))
		partsSnapshot = append([]*dto.ContentPart{{Type: "reasoning", Text: reasoning}}, partsSnapshot...)
	}
	text := stripNUL(sse.RedactSecrets(active.TextBuf.String()))
	if text == "" && body.Output != "" {
		text = stripNUL(sse.RedactSecrets(stripNUL(body.Output)))
		partsSnapshot = append(partsSnapshot, &dto.ContentPart{Type: "text", Text: text})
	}
	redactTaskParts(partsSnapshot, restricted)
	parts := dto.ToThriftParts(partsSnapshot)
	active.Mu.Unlock()

	// Finalize IM message FIRST (idempotent by messageId) before marking DB terminal,
	// so transient IMService errors allow daemon retries without stranding the chat bubble in "streaming".
	finalMsg, err := h.finalizeDaemonMessage(ctx, active, text, reasoning, parts, "sent")
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	changed, prevStatus, transErr := h.getDaemonTaskStore().TransitionTaskTerminal(ctx, taskID, imdao.DaemonTaskStatusSucceeded)
	if transErr != nil {
		slog.Warn("更新 Daemon 任务终态失败", "task_id", taskID, "error", transErr)
		response.Reply(c, nil, errno.New(http.StatusInternalServerError, "INTERNAL", "更新任务终态失败，请重试"))
		return
	}
	active.Mu.Lock()
	active.Done = true
	active.Parts = partsSnapshot
	active.Mu.Unlock()
	if h.daemonHub != nil {
		if finished, ok := h.daemonHub.FinishTask(taskID); ok {
			active = finished
		}
	}
	msgID := finalMsg.ID
	if msgID == "" {
		msgID = active.Task.MessageID
	}
	if h.daemonHub != nil {
		h.daemonHub.NotifyTaskFinishedWithOutcome(active.Task.RuntimeID, taskID, "succeeded", msgID, "")
	}
	if !changed && imdao.IsTerminalDaemonTaskStatus(prevStatus) {
		response.Success(c, map[string]any{"completed": true, "alreadyTerminal": true})
		return
	}
	active.NotifyTerminal("succeeded", msgID, "")
	if h.responder != nil {
		h.responder.OnAgentReplyCompleted(active, finalMsg)
	}
	response.Success(c, finalMsg)
}

type failDaemonTaskBody struct {
	Error     string `json:"error"`
	Cancelled bool   `json:"cancelled"`
}

func (h *Handler) FailDaemonTask(ctx context.Context, c *app.RequestContext) {
	var body failDaemonTaskBody
	if err := bindOptionalJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	taskID := strings.TrimSpace(c.Param("id"))
	if err := h.checkTaskTokenScope(c, taskID); err != nil {
		response.Reply(c, nil, err)
		return
	}
	uid := actorID(c)
	active, alreadyTerminal, err := h.resolveOwnedTaskForTerminal(ctx, taskID, uid)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	if alreadyTerminal {
		response.Success(c, map[string]any{"failed": true, "alreadyTerminal": true})
		return
	}
	if err := h.checkTaskTokenScope(c, taskID, active.Task.RuntimeID); err != nil {
		response.Reply(c, nil, err)
		return
	}
	if err := h.checkDaemonBinding(c, "", active.Task.RuntimeID, active.Task.WorkspaceID); err != nil {
		response.Reply(c, nil, err)
		return
	}

	dbRec, dbExists, _ := h.getDaemonTaskStore().GetTask(ctx, taskID)
	if dbExists {
		if imdao.IsTerminalDaemonTaskStatus(dbRec.Status) {
			if h.daemonHub != nil {
				h.daemonHub.FinishTask(taskID)
			}
			response.Success(c, map[string]any{"failed": true, "alreadyTerminal": true})
			return
		}
		syncActiveFromDBRecord(active, dbRec)
	}
	active.Mu.Lock()
	isCancelled := body.Cancelled || active.CancelRequested || (dbExists && dbRec.Status == imdao.DaemonTaskStatusCancelling)
	active.Mu.Unlock()

	finalMsg, err := h.finalizeDaemonTaskFailure(ctx, active, isCancelled, stripNUL(body.Error))
	if err != nil {
		response.Reply(c, nil, err)
		return
	}

	targetStatus := imdao.DaemonTaskStatusFailed
	if isCancelled {
		targetStatus = imdao.DaemonTaskStatusCancelled
	}
	changed, prevStatus, transErr := h.getDaemonTaskStore().TransitionTaskTerminal(ctx, taskID, targetStatus)
	if transErr != nil {
		slog.Warn("更新 Daemon 失败任务终态失败", "task_id", taskID, "error", transErr)
		response.Reply(c, nil, errno.New(http.StatusInternalServerError, "INTERNAL", "更新任务终态失败，请重试"))
		return
	}
	if h.daemonHub != nil {
		h.daemonHub.FinishTask(taskID)
		msgID := finalMsg.ID
		if msgID == "" {
			msgID = active.Task.MessageID
		}
		termErr := strings.TrimSpace(body.Error)
		if isCancelled && termErr == "" {
			termErr = "任务已取消"
		}
		h.daemonHub.NotifyTaskFinishedWithOutcome(active.Task.RuntimeID, taskID, "failed", msgID, termErr)
	}
	if !changed && imdao.IsTerminalDaemonTaskStatus(prevStatus) {
		response.Success(c, map[string]any{"failed": true, "alreadyTerminal": true})
		return
	}
	response.Success(c, finalMsg)
}

type updateDaemonSkillsBody struct {
	Skills []dto.SkillEntry `json:"skills"`
}

func (h *Handler) UpdateDaemonAgentSkills(ctx context.Context, c *app.RequestContext) {
	var body updateDaemonSkillsBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	agentID := strings.TrimSpace(c.Param("id"))
	if requestAuthKind(c) == AuthKindDaemon {
		rtID := ""
		wsID := ""
		boundWS := requestDaemonTokenWorkspaceID(c)
		if b, ok, err := h.getDaemonRuntimeStore().GetAgentBinding(ctx, agentID); err == nil && ok {
			rtID = strings.TrimSpace(b.RuntimeID)
			wsID = strings.TrimSpace(b.WorkspaceID)
		}
		if rtID == "" {
			if rec, ok, err := h.getDaemonRuntimeStore().GetRuntimeByAgentID(ctx, agentID); err == nil && ok {
				rtID = strings.TrimSpace(rec.RuntimeID)
			}
		}
		if (rtID == "" || (boundWS != "" && wsID == "")) && h.client != nil {
			if listResp, err := h.client.ListAgents(ctx, &im.ListAgentsRequest{WorkspaceId: "all"}); err == nil {
				for _, a := range listResp.GetAgents() {
					if a != nil && a.Id == agentID {
						if rtID == "" {
							rtID = strings.TrimSpace(a.RuntimeId)
						}
						if wsID == "" {
							wsID = strings.TrimSpace(a.WorkspaceId)
						}
						break
					}
				}
			}
		}
		if rtID == "" {
			response.Reply(c, nil, errno.New(http.StatusForbidden, "FORBIDDEN", "Daemon Token 无权修改未绑定到该 Daemon 的 Agent 技能"))
			return
		}
		if boundWS != "" && wsID == "" {
			response.Reply(c, nil, errno.New(http.StatusForbidden, "FORBIDDEN", "无法验证目标 Agent 所属工作空间"))
			return
		}
		if err := h.checkDaemonBinding(c, "", rtID, wsID); err != nil {
			response.Reply(c, nil, err)
			return
		}
	}
	resp, err := h.client.UpdateAgentRuntimeSkills(ctx, &im.UpdateAgentRuntimeSkillsRequest{
		AgentId:       agentID,
		RuntimeSkills: toThriftSkillEntries(body.Skills),
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	ag := dto.FromAgent(resp)
	h.applyLivePresenceToAgent(&ag)
	h.publishAgentUpdated(ag)
	response.Success(c, ag)
}

func marshalTaskPartsJSON(parts []*dto.ContentPart) string {
	if len(parts) == 0 {
		return "[]"
	}
	raw, err := json.Marshal(parts)
	if err != nil {
		return "[]"
	}
	return string(raw)
}

func activeTaskFromRecord(rec imdao.DaemonTaskRecord) *daemonws.ActiveTask {
	var topics []string
	if strings.TrimSpace(rec.EventTopicsJSON) != "" {
		_ = json.Unmarshal([]byte(rec.EventTopicsJSON), &topics)
	}
	var parts []*dto.ContentPart
	if strings.TrimSpace(rec.PartsJSON) != "" {
		_ = json.Unmarshal([]byte(rec.PartsJSON), &parts)
	}
	toolCalls := make(map[string]*dto.ContentPart)
	for _, p := range parts {
		if p != nil && p.Type == "tool-call" && p.ToolCallID != "" {
			toolCalls[p.ToolCallID] = p
		}
	}
	task := daemonws.DaemonTask{
		TaskID:      rec.TaskID,
		RuntimeID:   rec.RuntimeID,
		AgentID:     rec.AgentID,
		WorkspaceID: rec.WorkspaceID,
		GroupID:     rec.GroupID,
		MessageID:   rec.MessageID,
		IsOwnerTurn: rec.IsOwnerTurn,
	}
	if strings.TrimSpace(rec.TaskPayloadJSON) != "" {
		var restored daemonws.DaemonTask
		if err := json.Unmarshal([]byte(rec.TaskPayloadJSON), &restored); err == nil && restored.TaskID != "" {
			task = restored
		}
	}
	active := &daemonws.ActiveTask{
		Task:                  task,
		BootID:                rec.BootID,
		OwnerUserID:           rec.OwnerUserID,
		ActorID:               rec.ActorID,
		RequestID:             rec.RequestID,
		AgentName:             rec.AgentName,
		ToolDetailsVisibility: rec.ToolDetailsVisibility,
		IsOwnerTurn:           rec.IsOwnerTurn,
		EventTopics:           topics,
		IsPrivateEvent:        rec.IsPrivateEvent,
		Parts:                 parts,
		ToolCalls:             toolCalls,
		SessionID:             rec.SessionID,
		ClaimGen:              rec.ClaimGen,
		LastEventSeq:          rec.LastEventSeq,
		Started:               rec.Status != imdao.DaemonTaskStatusQueued,
		CancelRequested:       rec.Status == imdao.DaemonTaskStatusCancelling,
		HandoffDepth:          rec.HandoffDepth,
	}
	active.TextBuf.WriteString(rec.TextBuf)
	active.ReasoningBuf.WriteString(rec.ReasoningBuf)
	return active
}

func buildDaemonTaskRecord(active *daemonws.ActiveTask, status string) imdao.DaemonTaskRecord {
	active.Mu.Lock()
	defer active.Mu.Unlock()
	topicsRaw, _ := json.Marshal(active.EventTopics)
	scrubbed := active.Task
	scrubbed.TaskToken = ""
	scrubbed.AgentConfig.CustomEnv = nil
	if active.IsOwnerTurn {
		scrubbed.AgentConfig.MCPConfigJSON = ""
	}
	payloadRaw, _ := json.Marshal(scrubbed)
	daemonID := ""
	if idx := strings.Index(active.Task.RuntimeID, ":"); idx > 0 {
		daemonID = active.Task.RuntimeID[:idx]
	}
	return imdao.DaemonTaskRecord{
		TaskID:                active.Task.TaskID,
		RuntimeID:             active.Task.RuntimeID,
		DaemonID:              daemonID,
		BootID:                active.BootID,
		AgentID:               active.Task.AgentID,
		AgentName:             active.AgentName,
		OwnerUserID:           active.OwnerUserID,
		ActorID:               active.ActorID,
		RequestID:             active.RequestID,
		WorkspaceID:           active.Task.WorkspaceID,
		GroupID:               active.Task.GroupID,
		MessageID:             active.Task.MessageID,
		IsOwnerTurn:           active.IsOwnerTurn,
		ToolDetailsVisibility: active.ToolDetailsVisibility,
		EventTopicsJSON:       string(topicsRaw),
		IsPrivateEvent:        active.IsPrivateEvent,
		TaskPayloadJSON:       string(payloadRaw),
		MaxConcurrentTasks:    active.Task.AgentConfig.MaxConcurrentTasks,
		Status:                status,
		TextBuf:               active.TextBuf.String(),
		ReasoningBuf:          active.ReasoningBuf.String(),
		PartsJSON:             marshalTaskPartsJSON(active.Parts),
		SessionID:             active.SessionID,
		ClaimGen:              active.ClaimGen,
		LastEventSeq:          active.LastEventSeq,
		HandoffDepth:          active.HandoffDepth,
	}
}

func (h *Handler) hydrateClaimedDBTask(ctx context.Context, rec imdao.DaemonTaskRecord) (*daemonws.ActiveTask, error) {
	active := activeTaskFromRecord(rec)
	active.Started = false
	if active.IsOwnerTurn && h.client != nil && strings.TrimSpace(active.Task.AgentID) != "" {
		ownerCtx := ctx
		if oid := strings.TrimSpace(rec.OwnerUserID); oid != "" {
			ownerCtx = metainfo.WithPersistentValue(ownerCtx, "user_id", oid)
		}
		envResp, envErr := h.client.GetAgentEnv(ownerCtx, &im.GetAgentEnvRequest{AgentId: active.Task.AgentID})
		if envErr != nil {
			slog.Warn("拉取 Owner 任务环境变量失败，拒绝无凭据执行并退回队列", "task_id", rec.TaskID, "agent_id", active.Task.AgentID, "error", envErr)
			return nil, envErr
		}
		if envResp != nil && len(envResp.Env) > 0 {
			clonedEnv := make(map[string]string, len(envResp.Env))
			for k, v := range envResp.Env {
				clonedEnv[k] = v
			}
			active.Task.AgentConfig.CustomEnv = clonedEnv
		}
		listResp, listErr := h.client.ListAgents(ownerCtx, &im.ListAgentsRequest{WorkspaceId: "all"})
		if listErr != nil {
			slog.Warn("拉取 Owner 任务 MCP 配置失败，拒绝无配置执行并退回队列", "task_id", rec.TaskID, "agent_id", active.Task.AgentID, "error", listErr)
			return nil, listErr
		}
		if listResp != nil {
			for _, ag := range listResp.GetAgents() {
				if ag != nil && ag.Id == active.Task.AgentID {
					active.Task.AgentConfig.MCPConfigJSON = ag.McpConfigJson
					break
				}
			}
		}
	} else if !active.IsOwnerTurn {
		active.Task.AgentConfig.CustomEnv = nil
		active.Task.AgentConfig.MCPConfigJSON = "{}"
	}
	return active, nil
}

func (h *Handler) claimNextDBDaemonTask(parentCtx context.Context, ownerUserID, runtimeID, bootID, workspaceScope string) (*daemonws.ActiveTask, bool) {
	if h == nil || strings.TrimSpace(runtimeID) == "" {
		return nil, false
	}
	if parentCtx == nil {
		parentCtx = context.Background()
	}
	ctx, cancel := context.WithTimeout(parentCtx, 5*time.Second)
	defer cancel()
	rec, ok, err := h.getDaemonTaskStore().ClaimNextQueuedTask(ctx, ownerUserID, runtimeID, bootID, workspaceScope)
	if err != nil {
		slog.Warn("数据库原子领取 Daemon 排队任务失败", "runtime_id", runtimeID, "error", err)
		return nil, false
	}
	if !ok {
		return nil, false
	}
	active, hydErr := h.hydrateClaimedDBTask(ctx, rec)
	if hydErr != nil {
		if reqErr := h.getDaemonTaskStore().RequeueDispatchedTask(ctx, rec.TaskID, rec.ClaimGen); reqErr != nil {
			slog.Warn("退回未完成凭据拉取的 Daemon 任务失败", "task_id", rec.TaskID, "error", reqErr)
		}
		return nil, false
	}
	return active, true
}

func (h *Handler) claimBatchDBDaemonTasks(
	parentCtx context.Context,
	ownerUserID string,
	runtimeIDs []string,
	bootID, workspaceScope string,
	maxTasks int,
	heldTaskIDs []string,
	includeRecovery bool,
) []*daemonws.ActiveTask {
	if h == nil || len(runtimeIDs) == 0 {
		return nil
	}
	if parentCtx == nil {
		parentCtx = context.Background()
	}
	ctx, cancel := context.WithTimeout(parentCtx, 8*time.Second)
	defer cancel()
	rows, err := h.getDaemonTaskStore().ClaimTasksForRuntimes(ctx, ownerUserID, runtimeIDs, bootID, workspaceScope, maxTasks, heldTaskIDs, includeRecovery)
	if err != nil {
		slog.Warn("数据库批量领取 Daemon 任务失败", "runtime_count", len(runtimeIDs), "error", err)
		return nil
	}
	if len(rows) == 0 {
		return nil
	}
	out := make([]*daemonws.ActiveTask, 0, len(rows))
	for _, rec := range rows {
		active, hydErr := h.hydrateClaimedDBTask(ctx, rec)
		if hydErr != nil {
			if reqErr := h.getDaemonTaskStore().RequeueDispatchedTask(ctx, rec.TaskID, rec.ClaimGen); reqErr != nil {
				slog.Warn("退回未完成凭据拉取的批量 Daemon 任务失败", "task_id", rec.TaskID, "error", reqErr)
			}
			continue
		}
		out = append(out, active)
	}
	return out
}

func (h *Handler) loadCancellingDaemonTasks(runtimeIDs []string) []daemonws.CancelRelayTarget {
	if h == nil || len(runtimeIDs) == 0 {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	rows, err := h.getDaemonTaskStore().ListRunningTasksByRuntimes(ctx, runtimeIDs)
	if err != nil || len(rows) == 0 {
		return nil
	}
	var out []daemonws.CancelRelayTarget
	for _, rec := range rows {
		if rec.Status == imdao.DaemonTaskStatusCancelling {
			out = append(out, daemonws.CancelRelayTarget{
				TaskID:    rec.TaskID,
				RuntimeID: rec.RuntimeID,
			})
		}
	}
	return out
}

func (h *Handler) checkDaemonWSConnAuth(ctx context.Context, userID string, auth daemonws.ConnAuth) bool {
	if h == nil {
		return false
	}
	if ctx == nil {
		ctx = context.Background()
	}
	switch auth.Kind {
	case AuthKindDaemon:
		if strings.TrimSpace(auth.TokenHash) == "" {
			return false
		}
		resolved, err := h.ResolveDaemonToken(ctx, auth.TokenHash)
		if err != nil {
			return false
		}
		if strings.TrimSpace(resolved.OwnerUserID) != strings.TrimSpace(userID) {
			return false
		}
		if auth.TokenID != "" && resolved.TokenID != auth.TokenID {
			return false
		}
		return true
	case AuthKindPAT:
		if strings.TrimSpace(auth.TokenHash) == "" {
			return false
		}
		resolvedUID, err := h.ResolvePAT(ctx, auth.TokenHash)
		if err != nil {
			return false
		}
		return strings.TrimSpace(resolvedUID) == strings.TrimSpace(userID)
	default:
		return true
	}
}

func (h *Handler) resolveDBRuntime(agentID, runtimeID string) (daemonws.DBRuntimeInfo, bool) {
	if h == nil {
		return daemonws.DBRuntimeInfo{}, false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	var (
		rec imdao.DaemonRuntimeRecord
		ok  bool
		err error
	)
	if rt := strings.TrimSpace(runtimeID); rt != "" {
		rec, ok, err = h.getDaemonRuntimeStore().GetRuntimeByID(ctx, rt)
	} else if aid := strings.TrimSpace(agentID); aid != "" {
		rec, ok, err = h.getDaemonRuntimeStore().GetRuntimeByAgentID(ctx, aid)
	}
	if err != nil || !ok {
		return daemonws.DBRuntimeInfo{}, false
	}
	var caps []string
	if strings.TrimSpace(rec.CapabilitiesJSON) != "" {
		_ = json.Unmarshal([]byte(rec.CapabilitiesJSON), &caps)
	}
	return daemonws.DBRuntimeInfo{
		RuntimeID:    rec.RuntimeID,
		OwnerUserID:  rec.OwnerUserID,
		DaemonID:     rec.DaemonID,
		AgentID:      rec.AgentID,
		Platform:     rec.Platform,
		BootID:       rec.BootID,
		Capabilities: caps,
	}, true
}

func (h *Handler) touchDBRuntimeHeartbeat(runtimeIDs []string, bootID string) {
	if h == nil || len(runtimeIDs) == 0 {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_ = h.getDaemonRuntimeStore().TouchRuntimeHeartbeat(ctx, runtimeIDs, bootID)
}

func (h *Handler) cancelDBGroupTasks(groupID, agentID, cancelledByID string) ([]string, []daemonws.CancelRelayTarget) {
	if h == nil || strings.TrimSpace(groupID) == "" {
		return nil, nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	rows, err := h.getDaemonTaskStore().ListActiveAndQueuedTasksByGroup(ctx, groupID, agentID)
	if err != nil || len(rows) == 0 {
		return nil, nil
	}
	now := time.Now().UTC()
	cancelledIDs := make([]string, 0, len(rows))
	relayTargets := make([]daemonws.CancelRelayTarget, 0, len(rows))
	for _, rec := range rows {
		switch rec.Status {
		case imdao.DaemonTaskStatusQueued:
			cancelled, transErr := h.getDaemonTaskStore().CancelQueuedTaskIfQueued(ctx, rec.TaskID)
			if transErr == nil && cancelled {
				cancelledIDs = append(cancelledIDs, rec.TaskID)
				var active *daemonws.ActiveTask
				if h.daemonHub != nil {
					if popped, ok := h.daemonHub.RemovePendingTask(rec.TaskID); ok && popped != nil {
						active = popped
					}
				}
				if active == nil {
					active = activeTaskFromRecord(rec)
				}
				_, _ = h.finalizeDaemonTaskFailure(ctx, active, true, "任务已取消")
				if h.daemonHub != nil {
					h.daemonHub.NotifyTaskFinishedWithOutcome(rec.RuntimeID, rec.TaskID, "failed", active.Task.MessageID, "任务已取消")
				}
			}
		case imdao.DaemonTaskStatusDispatched, imdao.DaemonTaskStatusRunning, imdao.DaemonTaskStatusCancelling:
			changed, existing, transErr := h.getDaemonTaskStore().TransitionTaskCancelling(ctx, rec.TaskID, cancelledByID, now)
			if transErr == nil && (changed || existing == imdao.DaemonTaskStatusCancelling) {
				cancelledIDs = append(cancelledIDs, rec.TaskID)
				relayTargets = append(relayTargets, daemonws.CancelRelayTarget{
					TaskID:    rec.TaskID,
					RuntimeID: rec.RuntimeID,
				})
			}
		}
	}
	return cancelledIDs, relayTargets
}

func (h *Handler) findDBActiveTaskByGroupAgent(groupID, agentID string) (*daemonws.ActiveTask, bool) {
	if h == nil || strings.TrimSpace(groupID) == "" || strings.TrimSpace(agentID) == "" {
		return nil, false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	rec, ok, err := h.getDaemonTaskStore().FindActiveTaskByGroupAgent(ctx, groupID, agentID)
	if err != nil || !ok {
		return nil, false
	}
	return activeTaskFromRecord(rec), true
}

func (h *Handler) hasDBActiveGroupTask(groupID, agentID string) bool {
	if h == nil || strings.TrimSpace(groupID) == "" {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	active, err := h.getDaemonTaskStore().HasActiveGroupTask(ctx, groupID, agentID)
	return err == nil && active
}

func (h *Handler) listDBRuntimeAgents(runtimeID string) []daemonws.OnlineAgentRef {
	if h == nil || strings.TrimSpace(runtimeID) == "" {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	rows, err := h.getDaemonRuntimeStore().ListAgentBindingsByRuntime(ctx, runtimeID)
	if err != nil || len(rows) == 0 {
		return nil
	}
	out := make([]daemonws.OnlineAgentRef, 0, len(rows))
	for _, r := range rows {
		out = append(out, daemonws.OnlineAgentRef{
			AgentID:   r.AgentID,
			OwnerID:   r.OwnerUserID,
			RuntimeID: r.RuntimeID,
		})
	}
	return out
}

func (h *Handler) listAllDBAgentBindings() []daemonws.OnlineAgentRef {
	if h == nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	rows, err := h.getDaemonRuntimeStore().ListAllAgentBindings(ctx)
	if err != nil || len(rows) == 0 {
		return nil
	}
	out := make([]daemonws.OnlineAgentRef, 0, len(rows))
	for _, r := range rows {
		out = append(out, daemonws.OnlineAgentRef{
			AgentID:   r.AgentID,
			OwnerID:   r.OwnerUserID,
			RuntimeID: r.RuntimeID,
		})
	}
	return out
}

func (h *Handler) handleDaemonTaskEnqueued(active *daemonws.ActiveTask) {
	if h == nil || active == nil || strings.TrimSpace(active.Task.TaskID) == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	rec := buildDaemonTaskRecord(active, imdao.DaemonTaskStatusQueued)
	if err := h.getDaemonTaskStore().EnqueueTask(ctx, rec); err != nil {
		slog.Warn("持久化 Daemon 排队任务失败", "task_id", rec.TaskID, "error", err)
	}
}

func (h *Handler) loadQueuedDaemonTasks(runtimeID string) []*daemonws.ActiveTask {
	if h == nil || strings.TrimSpace(runtimeID) == "" {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	rows, err := h.getDaemonTaskStore().ListQueuedTasksByRuntime(ctx, runtimeID, 20)
	if err != nil || len(rows) == 0 {
		return nil
	}
	out := make([]*daemonws.ActiveTask, 0, len(rows))
	for _, rec := range rows {
		out = append(out, activeTaskFromRecord(rec))
	}
	return out
}

func (h *Handler) claimPersistedDaemonTask(taskID, bootID string) bool {
	if h == nil || strings.TrimSpace(taskID) == "" {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	claimed, err := h.getDaemonTaskStore().TransitionTaskRunning(ctx, taskID, bootID)
	if err != nil {
		slog.Warn("原子领取 Daemon 持久化任务失败", "task_id", taskID, "error", err)
		return false
	}
	if claimed {
		return true
	}
	_, exists, getErr := h.getDaemonTaskStore().GetTask(ctx, taskID)
	if getErr != nil {
		return false
	}
	return !exists
}

func (h *Handler) handleDaemonRunningCancel(active *daemonws.ActiveTask) {
	if h == nil || active == nil || strings.TrimSpace(active.Task.TaskID) == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_, _, err := h.getDaemonTaskStore().TransitionTaskCancelling(ctx, active.Task.TaskID, "", time.Now().UTC())
	if err != nil {
		slog.Warn("标记 Daemon 任务取消宽限状态失败", "task_id", active.Task.TaskID, "error", err)
	}
}

func (h *Handler) handleDaemonTaskClaimed(active *daemonws.ActiveTask) {
	if h == nil || active == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	h.persistRunningTask(ctx, active)
}

func (h *Handler) persistRunningTask(ctx context.Context, active *daemonws.ActiveTask) {
	if h == nil || active == nil || strings.TrimSpace(active.Task.TaskID) == "" {
		return
	}
	rec := buildDaemonTaskRecord(active, imdao.DaemonTaskStatusRunning)
	if err := h.getDaemonTaskStore().UpsertRunningTask(ctx, rec); err != nil {
		slog.Warn("持久化 Daemon 运行任务失败", "task_id", rec.TaskID, "error", err)
	}
}

func (h *Handler) recoverOrphanedTasksForNewBoot(ctx context.Context, uid string, runtimeIDs []string, newBootID string, pendingTerminalTaskIDs []string) {
	if h == nil || len(runtimeIDs) == 0 || strings.TrimSpace(newBootID) == "" {
		return
	}
	skipTerminal := make(map[string]struct{}, len(pendingTerminalTaskIDs))
	for _, tid := range pendingTerminalTaskIDs {
		if trimmed := strings.TrimSpace(tid); trimmed != "" {
			skipTerminal[trimmed] = struct{}{}
		}
	}
	recovered := make(map[string]*daemonws.ActiveTask)
	if h.daemonHub != nil {
		for _, active := range h.daemonHub.EvictRunningTasksForOldBoot(runtimeIDs, newBootID, pendingTerminalTaskIDs...) {
			if active != nil && active.Task.TaskID != "" {
				recovered[active.Task.TaskID] = active
			}
		}
	}
	store := h.getDaemonTaskStore()
	if rows, err := store.ListRunningTasksByRuntimes(ctx, runtimeIDs); err == nil {
		for _, rec := range rows {
			if _, awaitingReplay := skipTerminal[rec.TaskID]; awaitingReplay {
				continue
			}
			if rec.OwnerUserID != "" && uid != "" && rec.OwnerUserID != uid {
				continue
			}
			prevBoot := strings.TrimSpace(rec.BootID)
			if prevBoot == "" || prevBoot == newBootID {
				continue
			}
			if existing, exists := recovered[rec.TaskID]; exists {
				syncActiveFromDBRecord(existing, rec)
			} else {
				recovered[rec.TaskID] = activeTaskFromRecord(rec)
			}
		}
	}
	const bootRestartErrMsg = "本地 Daemon 进程已重启，原任务已中断"
	for taskID, active := range recovered {
		if rec, exists, getErr := store.GetTask(ctx, taskID); getErr == nil && exists {
			if imdao.IsTerminalDaemonTaskStatus(rec.Status) {
				continue
			}
			syncActiveFromDBRecord(active, rec)
		}
		finalMsg, finErr := h.finalizeDaemonTaskFailure(ctx, active, false, bootRestartErrMsg)
		if finErr != nil {
			slog.Warn("重启后回收旧 Daemon 孤儿任务失败，保留非终态等待重试", "task_id", taskID, "error", finErr)
			continue
		}
		changed, prevStatus, transErr := store.TransitionTaskTerminal(ctx, taskID, imdao.DaemonTaskStatusFailed)
		if transErr != nil {
			slog.Warn("重启后标记孤儿任务终态失败", "task_id", taskID, "error", transErr)
			continue
		}
		if !changed && imdao.IsTerminalDaemonTaskStatus(prevStatus) {
			continue
		}
		if h.daemonHub != nil {
			msgID := finalMsg.ID
			if msgID == "" {
				msgID = active.Task.MessageID
			}
			h.daemonHub.NotifyTaskFinishedWithOutcome(active.Task.RuntimeID, taskID, "failed", msgID, bootRestartErrMsg)
		}
	}
}

const (
	daemonCancelDrainGrace  = 60 * time.Second
	daemonDispatchedTimeout = 5 * time.Minute
)

func (h *Handler) StartDaemonTaskSweeper(ctx context.Context) {
	if h == nil {
		return
	}
	go func() {
		ticker := time.NewTicker(30 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				h.sweepStaleDaemonTasks(ctx)
			}
		}
	}()
}

func (h *Handler) sweepStaleDaemonTasks(ctx context.Context) {
	store := h.getDaemonTaskStore()
	now := time.Now().UTC()
	daemonws.DefaultMetrics.SweeperTicksTotal.Add(1)

	// Stage 1: settle cancelling tasks whose 60s drain grace has elapsed without daemon ack.
	if cancellingRows, err := store.ListExpiredCancellingTasks(ctx, now.Add(-daemonCancelDrainGrace), 100); err == nil {
		for _, rec := range cancellingRows {
			var active *daemonws.ActiveTask
			if h.daemonHub != nil {
				if mem, ok := h.daemonHub.GetRunningTask(rec.TaskID); ok {
					active = mem
					syncActiveFromDBRecord(active, rec)
				}
			}
			if active == nil {
				active = activeTaskFromRecord(rec)
			}
			finalMsg, finErr := h.finalizeDaemonTaskFailure(ctx, active, true, "任务已取消")
			if finErr != nil {
				slog.Warn("后台结算超时取消 Daemon 任务失败，等待下轮重试", "task_id", rec.TaskID, "error", finErr)
				continue
			}
			changed, _, transErr := store.TransitionTaskTerminal(ctx, rec.TaskID, imdao.DaemonTaskStatusCancelled)
			if transErr != nil || !changed {
				continue
			}
			daemonws.DefaultMetrics.SweeperExpiredCancelling.Add(1)
			if h.daemonHub != nil {
				h.daemonHub.FinishTask(rec.TaskID)
				msgID := finalMsg.ID
				if msgID == "" {
					msgID = rec.MessageID
				}
				h.daemonHub.NotifyTaskFinishedWithOutcome(rec.RuntimeID, rec.TaskID, "failed", msgID, "任务已取消")
			}
		}
	}

	// Stage 2: fail dispatched tasks that were claimed but never called /start within 5m.
	if dispatchedRows, err := store.ListExpiredDispatchedTasks(ctx, now.Add(-daemonDispatchedTimeout), 100); err == nil {
		const dispatchedErrMsg = "本地 Daemon 领取任务后未及时启动，任务已中止"
		for _, rec := range dispatchedRows {
			var active *daemonws.ActiveTask
			if h.daemonHub != nil {
				if mem, ok := h.daemonHub.GetRunningTask(rec.TaskID); ok {
					active = mem
					syncActiveFromDBRecord(active, rec)
				}
			}
			if active == nil {
				active = activeTaskFromRecord(rec)
			}
			finalMsg, finErr := h.finalizeDaemonTaskFailure(ctx, active, false, dispatchedErrMsg)
			if finErr != nil {
				slog.Warn("后台清理超时 dispatched Daemon 任务失败，等待下轮重试", "task_id", rec.TaskID, "error", finErr)
				continue
			}
			changed, _, transErr := store.TransitionTaskTerminal(ctx, rec.TaskID, imdao.DaemonTaskStatusFailed)
			if transErr != nil || !changed {
				continue
			}
			daemonws.DefaultMetrics.SweeperExpiredDispatched.Add(1)
			if h.daemonHub != nil {
				h.daemonHub.FinishTask(rec.TaskID)
				msgID := finalMsg.ID
				if msgID == "" {
					msgID = rec.MessageID
				}
				h.daemonHub.NotifyTaskFinishedWithOutcome(rec.RuntimeID, rec.TaskID, "failed", msgID, dispatchedErrMsg)
			}
		}
	}

	// Stage 3: fail stale running tasks after 3h offline grace (cluster-aware liveness check).
	staleCutoff := now.Add(-3 * time.Hour)
	if rows, err := store.ListStaleRunningTasks(ctx, staleCutoff, 100); err == nil {
		const staleRunningErrMsg = "本地 Daemon 连接超时断开"
		for _, rec := range rows {
			if h.daemonHub != nil && h.daemonHub.IsRuntimeAliveCluster(rec.RuntimeID) {
				continue
			}
			var active *daemonws.ActiveTask
			if h.daemonHub != nil {
				if mem, ok := h.daemonHub.GetRunningTask(rec.TaskID); ok {
					active = mem
					syncActiveFromDBRecord(active, rec)
				}
			}
			if active == nil {
				active = activeTaskFromRecord(rec)
			}
			finalMsg, finErr := h.finalizeDaemonTaskFailure(ctx, active, false, staleRunningErrMsg)
			if finErr != nil {
				slog.Warn("后台清理超时 Daemon 任务失败，等待下轮重试", "task_id", rec.TaskID, "error", finErr)
				continue
			}
			changed, _, transErr := store.TransitionTaskTerminal(ctx, rec.TaskID, imdao.DaemonTaskStatusFailed)
			if transErr != nil || !changed {
				continue
			}
			daemonws.DefaultMetrics.SweeperExpiredRunning.Add(1)
			if h.daemonHub != nil {
				h.daemonHub.FinishTask(rec.TaskID)
				msgID := finalMsg.ID
				if msgID == "" {
					msgID = rec.MessageID
				}
				h.daemonHub.NotifyTaskFinishedWithOutcome(rec.RuntimeID, rec.TaskID, "failed", msgID, staleRunningErrMsg)
			}
		}
	}

	// Stage 4: expire unclaimed queued tasks older than 3h and evict stale local pending entry.
	if queuedRows, err := store.ListStaleQueuedTasks(ctx, staleCutoff, 100); err == nil {
		const staleQueuedErrMsg = "排队任务等待超时"
		for _, rec := range queuedRows {
			active := activeTaskFromRecord(rec)
			finalMsg, finErr := h.finalizeDaemonTaskFailure(ctx, active, false, staleQueuedErrMsg)
			if finErr != nil {
				slog.Warn("后台清理超时排队 Daemon 任务失败，等待下轮重试", "task_id", rec.TaskID, "error", finErr)
				continue
			}
			changed, _, transErr := store.TransitionTaskTerminal(ctx, rec.TaskID, imdao.DaemonTaskStatusFailed)
			if transErr != nil || !changed {
				continue
			}
			daemonws.DefaultMetrics.SweeperExpiredQueued.Add(1)
			if h.daemonHub != nil {
				if popped, ok := h.daemonHub.RemovePendingTask(rec.TaskID); ok && popped != nil {
					msgID := finalMsg.ID
					if msgID == "" {
						msgID = rec.MessageID
					}
					popped.NotifyTerminal("failed", msgID, staleQueuedErrMsg)
				}
				msgID := finalMsg.ID
				if msgID == "" {
					msgID = rec.MessageID
				}
				h.daemonHub.NotifyTaskFinishedWithOutcome(rec.RuntimeID, rec.TaskID, "failed", msgID, staleQueuedErrMsg)
			}
		}
	}

	// Stage 5: mark crashed runtimes offline in Postgres after 3m without DB heartbeat refresh,
	// and prune terminal task rows & old supplements older than 24h.
	_, _ = h.getDaemonRuntimeStore().MarkStaleRuntimesOffline(ctx, now.Add(-3*time.Minute))
	_ = store.PruneOldTerminalTasks(ctx, now.Add(-24*time.Hour))
}

func (h *Handler) requireOwnedRunningTask(ctx context.Context, taskID, uid string) (*daemonws.ActiveTask, error) {
	if h.daemonHub == nil || taskID == "" {
		return nil, errno.New(http.StatusNotFound, "NOT_FOUND", "任务不存在")
	}
	active, ok := h.daemonHub.GetRunningTask(taskID)
	if !ok {
		rec, exists, err := h.getDaemonTaskStore().GetTask(ctx, taskID)
		if err != nil || !exists || !imdao.IsActiveDaemonTaskStatus(rec.Status) {
			return nil, errno.New(http.StatusNotFound, "NOT_FOUND", "任务不存在")
		}
		if rec.OwnerUserID != "" && rec.OwnerUserID != uid {
			return nil, errno.New(http.StatusForbidden, "FORBIDDEN", "无权操作其他用户的 Daemon 任务")
		}
		active = h.daemonHub.RehydrateRunningTask(activeTaskFromRecord(rec))
	}
	if active.OwnerUserID != "" && active.OwnerUserID != uid {
		return nil, errno.New(http.StatusForbidden, "FORBIDDEN", "无权操作其他用户的 Daemon 任务")
	}
	h.daemonHub.TouchRunningTask(taskID)
	return active, nil
}

type appendTaskSupplementBody struct {
	Prompt          string `json:"prompt"`
	SenderName      string `json:"senderName"`
	ClientRequestID string `json:"clientRequestId"`
}

type taskSupplementDTO struct {
	ID         string `json:"id"`
	TaskID     string `json:"taskId"`
	SenderName string `json:"senderName"`
	Prompt     string `json:"prompt"`
	CreatedAt  string `json:"createdAt"`
}

// appendMidFlightSupplement persists a supplement for an active running task and wakes the daemon.
func (h *Handler) appendMidFlightSupplement(ctx context.Context, active *daemonws.ActiveTask, senderID, senderName, prompt string, clientRequestID ...string) (imdao.DaemonTaskSupplementRecord, bool) {
	cleanPrompt := stripNUL(strings.TrimSpace(prompt))
	if h == nil || active == nil || cleanPrompt == "" {
		return imdao.DaemonTaskSupplementRecord{}, false
	}
	active.Mu.Lock()
	if active.Done || active.CancelRequested {
		active.Mu.Unlock()
		return imdao.DaemonTaskSupplementRecord{}, false
	}
	taskID := active.Task.TaskID
	runtimeID := active.Task.RuntimeID
	groupID := active.Task.GroupID
	active.Mu.Unlock()

	reqID := ""
	if len(clientRequestID) > 0 {
		reqID = stripNUL(strings.TrimSpace(clientRequestID[0]))
	}
	rec, err := h.getDaemonTaskStore().CreateTaskSupplement(ctx, imdao.DaemonTaskSupplementRecord{
		TaskID:          taskID,
		RuntimeID:       runtimeID,
		GroupID:         groupID,
		SenderID:        stripNUL(strings.TrimSpace(senderID)),
		SenderName:      stripNUL(strings.TrimSpace(senderName)),
		Prompt:          cleanPrompt,
		ClientRequestID: reqID,
	})
	if err != nil {
		if errors.Is(err, imdao.ErrTaskNotSupplementable) {
			slog.Debug("目标任务已不可追加补充消息，回退为新任务", "task_id", taskID)
		} else {
			slog.Warn("创建运行中任务补充消息失败", "task_id", taskID, "error", err)
		}
		return imdao.DaemonTaskSupplementRecord{}, false
	}
	if h.daemonHub != nil {
		h.daemonHub.NotifyTaskSupplement(runtimeID, taskID, rec.ID)
	}
	return rec, true
}

func (h *Handler) AppendDaemonTaskSupplement(ctx context.Context, c *app.RequestContext) {
	if kind := requestAuthKind(c); kind == AuthKindTask || kind == AuthKindDaemon {
		response.Reply(c, nil, errno.New(http.StatusForbidden, "FORBIDDEN", "仅用户会话可追加任务补充指令"))
		return
	}
	var body appendTaskSupplementBody
	if err := bindJSON(c, &body); err != nil {
		response.Reply(c, nil, err)
		return
	}
	prompt := stripNUL(strings.TrimSpace(body.Prompt))
	if prompt == "" {
		response.Reply(c, nil, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "补充消息内容不能为空"))
		return
	}
	taskID := strings.TrimSpace(c.Param("id"))
	uid := actorID(c)
	active, err := h.requireOwnedRunningTask(ctx, taskID, uid)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	senderName := stripNUL(strings.TrimSpace(body.SenderName))
	if senderName == "" {
		senderName = uid
	}
	rec, ok := h.appendMidFlightSupplement(ctx, active, uid, senderName, prompt, body.ClientRequestID)
	if !ok {
		response.Reply(c, nil, errno.New(http.StatusConflict, "CONFLICT", "任务已进入终止或取消状态，无法追加补充指令"))
		return
	}
	response.Success(c, taskSupplementDTO{
		ID:         rec.ID,
		TaskID:     rec.TaskID,
		SenderName: rec.SenderName,
		Prompt:     rec.Prompt,
		CreatedAt:  rec.CreatedAt.UTC().Format(time.RFC3339),
	})
}

func (h *Handler) ClaimDaemonTaskSupplements(ctx context.Context, c *app.RequestContext) {
	taskID := strings.TrimSpace(c.Param("id"))
	if err := h.checkTaskTokenScope(c, taskID); err != nil {
		response.Reply(c, nil, err)
		return
	}
	uid := actorID(c)
	active, err := h.requireOwnedRunningTask(ctx, taskID, uid)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	if err := h.checkTaskTokenScope(c, taskID, active.Task.RuntimeID); err != nil {
		response.Reply(c, nil, err)
		return
	}
	if err := h.checkDaemonBinding(c, "", active.Task.RuntimeID, active.Task.WorkspaceID); err != nil {
		response.Reply(c, nil, err)
		return
	}
	rows, err := h.getDaemonTaskStore().ClaimPendingTaskSupplements(ctx, taskID)
	if err != nil {
		response.Reply(c, nil, errno.New(http.StatusInternalServerError, "INTERNAL", "领取任务补充消息失败"))
		return
	}
	out := make([]taskSupplementDTO, 0, len(rows))
	for _, r := range rows {
		out = append(out, taskSupplementDTO{
			ID:         r.ID,
			TaskID:     r.TaskID,
			SenderName: r.SenderName,
			Prompt:     r.Prompt,
			CreatedAt:  r.CreatedAt.UTC().Format(time.RFC3339),
		})
	}
	response.Success(c, map[string]any{"supplements": out})
}

func (h *Handler) resolveOwnedTaskForTerminal(ctx context.Context, taskID, uid string) (*daemonws.ActiveTask, bool, error) {
	if h.daemonHub == nil || taskID == "" {
		return nil, false, errno.New(http.StatusNotFound, "NOT_FOUND", "任务不存在")
	}
	if active, ok := h.daemonHub.GetRunningTask(taskID); ok {
		if active.OwnerUserID != "" && active.OwnerUserID != uid {
			return nil, false, errno.New(http.StatusForbidden, "FORBIDDEN", "无权操作其他用户的 Daemon 任务")
		}
		h.daemonHub.TouchRunningTask(taskID)
		return active, false, nil
	}
	rec, exists, err := h.getDaemonTaskStore().GetTask(ctx, taskID)
	if err != nil || !exists {
		return nil, false, errno.New(http.StatusNotFound, "NOT_FOUND", "任务不存在")
	}
	if rec.OwnerUserID != "" && rec.OwnerUserID != uid {
		return nil, false, errno.New(http.StatusForbidden, "FORBIDDEN", "无权操作其他用户的 Daemon 任务")
	}
	if imdao.IsTerminalDaemonTaskStatus(rec.Status) {
		return nil, true, nil
	}
	return activeTaskFromRecord(rec), false, nil
}

func (h *Handler) handleDaemonDisconnect(orphaned []*daemonws.ActiveTask) {
	const disconnectErrMsg = "本地 Daemon 连接已断开"
	store := h.getDaemonTaskStore()
	for _, active := range orphaned {
		if active == nil {
			continue
		}
		taskID := strings.TrimSpace(active.Task.TaskID)
		if taskID != "" {
			if rec, exists, getErr := store.GetTask(context.Background(), taskID); getErr == nil && exists {
				if imdao.IsTerminalDaemonTaskStatus(rec.Status) {
					// Task already settled on this or a peer gateway node; never overwrite its final message.
					continue
				}
				syncActiveFromDBRecord(active, rec)
			}
		}
		finalMsg, finErr := h.finalizeDaemonTaskFailure(context.Background(), active, false, disconnectErrMsg)
		if finErr != nil {
			slog.Warn("断开连接后终止 Daemon 任务失败，保留非终态等待重试", "task_id", taskID, "error", finErr)
			continue
		}
		if taskID != "" {
			changed, prevStatus, err := store.TransitionTaskTerminal(context.Background(), taskID, imdao.DaemonTaskStatusFailed)
			if err != nil {
				slog.Warn("断开连接后标记 Daemon 任务终态失败", "task_id", taskID, "error", err)
				continue
			}
			if !changed && imdao.IsTerminalDaemonTaskStatus(prevStatus) {
				continue
			}
			if h.daemonHub != nil {
				msgID := finalMsg.ID
				if msgID == "" {
					msgID = active.Task.MessageID
				}
				h.daemonHub.NotifyTaskFinishedWithOutcome(active.Task.RuntimeID, taskID, "failed", msgID, disconnectErrMsg)
			}
		}
	}
}

func (h *Handler) handleDaemonPendingCancel(cancelled *daemonws.ActiveTask) {
	if cancelled == nil {
		return
	}
	if cancelled.Task.TaskID != "" {
		cancelledInDB, err := h.getDaemonTaskStore().CancelQueuedTaskIfQueued(context.Background(), cancelled.Task.TaskID)
		if err == nil && !cancelledInDB {
			// Check whether the task exists in DB (already claimed/running/terminal); if so, do NOT cancel it here.
			if _, exists, getErr := h.getDaemonTaskStore().GetTask(context.Background(), cancelled.Task.TaskID); getErr == nil && exists {
				return
			}
		}
	}
	if _, err := h.finalizeDaemonTaskFailure(context.Background(), cancelled, true, ""); err != nil {
		slog.Warn("取消待执行 Daemon 任务失败", "task_id", cancelled.Task.TaskID, "error", err)
	}
}

func (h *Handler) handleDaemonRuntimeOnline(ownerID, agentID, runtimeID string) {
	if h == nil || h.hub == nil || h.client == nil || strings.TrimSpace(agentID) == "" {
		return
	}
	if h.daemonHub != nil {
		if _, online := h.daemonHub.OnlineRuntimeForAgent(agentID); !online {
			return
		}
	}
	h.broadcastDaemonAgentPresence(ownerID, agentID, runtimeID)
}

func (h *Handler) handleDaemonRuntimeOffline(ownerID, agentID, runtimeID string) {
	if h == nil || h.hub == nil || h.client == nil || strings.TrimSpace(agentID) == "" {
		return
	}
	if h.daemonHub != nil {
		if _, online := h.daemonHub.OnlineRuntimeForAgent(agentID); online {
			return
		}
	}
	h.broadcastDaemonAgentPresence(ownerID, agentID, runtimeID)
}

func (h *Handler) broadcastDaemonAgentPresence(ownerID, agentID, runtimeID string) {
	rpcCtx := context.Background()
	if ownerID = strings.TrimSpace(ownerID); ownerID != "" {
		rpcCtx = metainfo.WithPersistentValue(rpcCtx, "user_id", ownerID)
	}
	ctx, cancel := context.WithTimeout(rpcCtx, 3*time.Second)
	defer cancel()

	resp, err := h.client.ListAgents(ctx, &im.ListAgentsRequest{WorkspaceId: "all"})
	if err != nil {
		slog.Debug("Daemon 状态变化后查询 Agent 失败", "agent_id", agentID, "runtime_id", runtimeID, "error", err)
		return
	}
	for _, a := range resp.GetAgents() {
		if a == nil || a.Id != agentID {
			continue
		}
		ag := dto.FromAgent(a)
		h.applyLivePresenceToAgent(&ag)
		h.publishAgentUpdated(ag)
		return
	}
}

func (h *Handler) finalizeDaemonTaskFailure(ctx context.Context, active *daemonws.ActiveTask, cancelled bool, errMsg string) (dto.ChatMessage, error) {
	active.Mu.Lock()
	if active.Done {
		active.Mu.Unlock()
		return dto.ChatMessage{}, nil
	}
	status := "error"
	termErr := stripNUL(sse.RedactSecrets(stripNUL(strings.TrimSpace(errMsg))))
	if cancelled {
		status = "cancelled"
		if termErr == "" {
			termErr = "任务已取消"
		}
	} else if termErr == "" {
		termErr = "本地 Daemon 执行失败"
	}
	restricted := isRestrictedToolDetails(active)
	reasoning := stripNUL(sse.RedactSecrets(stripNUL(active.ReasoningBuf.String())))
	text := stripNUL(sse.RedactSecrets(stripNUL(active.TextBuf.String())))
	partsSnapshot := append([]*dto.ContentPart(nil), active.Parts...)
	if !cancelled && termErr != "" {
		if strings.TrimSpace(text) == "" {
			text = termErr
			partsSnapshot = append(partsSnapshot, &dto.ContentPart{Type: "text", Text: text})
		} else {
			notice := "\n\n> ⚠️ " + termErr
			text += notice
			partsSnapshot = append(partsSnapshot, &dto.ContentPart{Type: "text", Text: notice})
		}
	}
	redactTaskParts(partsSnapshot, restricted)
	parts := dto.ToThriftParts(partsSnapshot)
	active.Mu.Unlock()

	finalMsg, err := h.finalizeDaemonMessage(ctx, active, text, reasoning, parts, status)
	if err != nil {
		return dto.ChatMessage{}, err
	}
	active.Mu.Lock()
	active.Done = true
	active.Parts = partsSnapshot
	active.Mu.Unlock()
	msgID := finalMsg.ID
	if msgID == "" {
		msgID = active.Task.MessageID
	}
	active.NotifyTerminal("failed", msgID, termErr)
	return finalMsg, nil
}

func (h *Handler) publishTaskEvent(active *daemonws.ActiveTask, eventType string, payload any) {
	if h == nil || h.hub == nil || active == nil {
		return
	}
	if len(active.EventTopics) > 0 {
		if active.IsPrivateEvent {
			h.hub.PublishPrivate(active.EventTopics, eventType, payload)
			return
		}
		h.hub.PublishMany(active.EventTopics, eventType, payload)
		return
	}
	if active.IsPrivateEvent {
		return
	}
	h.hub.Publish(active.Task.WorkspaceID, eventType, payload)
}

func (h *Handler) finalizeDaemonMessage(ctx context.Context, active *daemonws.ActiveTask, text, reasoning string, parts []*im.ContentPart, finalStatus string) (dto.ChatMessage, error) {
	rpcCtx := ctx
	if rpcCtx == nil {
		rpcCtx = context.Background()
	}
	if active.ActorID != "" {
		rpcCtx = metainfo.WithPersistentValue(rpcCtx, "user_id", active.ActorID)
	}
	if active.RequestID != "" {
		rpcCtx = metainfo.WithPersistentValue(rpcCtx, "request_id", active.RequestID)
	}
	finCtx, cancel := context.WithTimeout(rpcCtx, 5*time.Second)
	defer cancel()

	var msgDTO dto.ChatMessage
	if h.client != nil {
		finalMsg, err := h.client.FinalizeStreamingMessage(finCtx, &im.FinalizeStreamingMessageRequest{
			WorkspaceId: active.Task.WorkspaceID,
			GroupId:     active.Task.GroupID,
			MessageId:   active.Task.MessageID,
			Text:        text,
			Reasoning:   reasoning,
			Parts:       parts,
			Status:      finalStatus,
		})
		if err != nil {
			h.publishTaskEvent(active, "agent.thinking", map[string]any{
				"type":     "agent.thinking",
				"groupId":  active.Task.GroupID,
				"agentId":  active.Task.AgentID,
				"thinking": false,
			})
			return dto.ChatMessage{}, err
		}
		msgDTO = dto.FromMessage(finalMsg)
	}

	h.publishTaskEvent(active, "message.completed", map[string]any{
		"type":      "message.completed",
		"groupId":   active.Task.GroupID,
		"messageId": active.Task.MessageID,
		"status":    finalStatus,
		"message":   msgDTO,
	})
	h.publishTaskEvent(active, "agent.thinking", map[string]any{
		"type":     "agent.thinking",
		"groupId":  active.Task.GroupID,
		"agentId":  active.Task.AgentID,
		"thinking": false,
	})
	return msgDTO, nil
}
