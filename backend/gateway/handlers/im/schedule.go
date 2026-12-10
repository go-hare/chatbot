package im

import (
	"context"
	"net/http"
	"strings"
	"time"

	"chatbot/backend/gateway/dto"
	"chatbot/backend/gateway/scheduler"
	"chatbot/backend/kitex_gen/im"
	"chatbot/backend/pkg/errno"
	"chatbot/backend/pkg/response"
	"github.com/cloudwego/hertz/pkg/app"
)

func (h *Handler) requireScheduler() (*scheduler.Engine, error) {
	if h == nil || h.scheduler == nil || h.scheduler.Store() == nil {
		return nil, errno.New(http.StatusServiceUnavailable, "SERVICE_UNAVAILABLE", "定时任务调度器未就绪")
	}
	return h.scheduler, nil
}

func (h *Handler) fetchGroupForActor(ctx context.Context, groupID string) (dto.ChatGroup, error) {
	if strings.TrimSpace(groupID) == "" {
		return dto.ChatGroup{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "groupId 不能为空")
	}
	resp, err := h.client.GetGroup(ctx, &im.GetGroupRequest{
		WorkspaceId: "all",
		GroupId:     groupID,
	})
	if err != nil {
		return dto.ChatGroup{}, err
	}
	return dto.FromGroup(resp), nil
}

func findOwnedGroupAgent(group dto.ChatGroup, agentID, uid string) (dto.Sender, error) {
	trimmedID := strings.TrimSpace(agentID)
	for _, m := range group.Members {
		if m.Kind == "agent" && m.ID == trimmedID {
			if m.OwnerID != uid {
				return dto.Sender{}, errno.New(http.StatusForbidden, "FORBIDDEN", "只能为自己拥有的 Agent 配置定时任务")
			}
			return m, nil
		}
	}
	return dto.Sender{}, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "指定的 Agent 不在该群聊中")
}

func (h *Handler) ListGroupSchedules(ctx context.Context, c *app.RequestContext) {
	eng, err := h.requireScheduler()
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	groupID := strings.TrimSpace(c.Param("id"))
	if _, err := h.fetchGroupForActor(ctx, groupID); err != nil {
		response.Reply(c, nil, err)
		return
	}
	jobs, err := eng.Store().ListByGroup(ctx, groupID)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	response.Success(c, map[string]any{"jobs": jobs})
}

func (h *Handler) CreateGroupSchedule(ctx context.Context, c *app.RequestContext) {
	eng, err := h.requireScheduler()
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	var input scheduler.CreateJobInput
	if err := bindJSON(c, &input); err != nil {
		response.Reply(c, nil, err)
		return
	}
	groupID := strings.TrimSpace(c.Param("id"))
	group, err := h.fetchGroupForActor(ctx, groupID)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}

	uid := actorID(c)
	cleanSpec, err := scheduler.ValidateJobSpec(input.Name, input.Prompt, input.AgentID, scheduler.ScheduleSpec{
		ScheduleType:    input.ScheduleType,
		CronExpr:        input.CronExpr,
		IntervalMinutes: input.IntervalMinutes,
		RunAt:           input.RunAt,
		Timezone:        input.Timezone,
	})
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	agent, err := findOwnedGroupAgent(group, input.AgentID, uid)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}

	now := time.Now().UTC()
	if cleanSpec.ScheduleType == scheduler.ScheduleTypeOnce {
		runAtTime, parseErr := scheduler.ParseRunAt(cleanSpec.RunAt)
		if parseErr != nil {
			response.Reply(c, nil, parseErr)
			return
		}
		if !runAtTime.After(now) {
			response.Reply(c, nil, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "单次定时任务的执行时间必须晚于当前时间"))
			return
		}
	}

	enabled := true
	if input.Enabled != nil {
		enabled = *input.Enabled
	}
	var nextRunAt *time.Time
	if enabled {
		next, cErr := scheduler.ComputeNextRun(cleanSpec, now)
		if cErr != nil {
			response.Reply(c, nil, cErr)
			return
		}
		nextRunAt = next
	}

	job := scheduler.ScheduledJob{
		ID:              scheduler.NewJobID(),
		WorkspaceID:     group.WorkspaceID,
		GroupID:         group.ID,
		Name:            strings.TrimSpace(input.Name),
		Prompt:          strings.TrimSpace(input.Prompt),
		AgentID:         agent.ID,
		AgentName:       agent.Name,
		OwnerID:         uid,
		ScheduleType:    cleanSpec.ScheduleType,
		CronExpr:        cleanSpec.CronExpr,
		IntervalMinutes: cleanSpec.IntervalMinutes,
		RunAt:           cleanSpec.RunAt,
		Timezone:        cleanSpec.Timezone,
		Enabled:         enabled,
		NextRunAt:       nextRunAt,
		CreatedAt:       now,
		UpdatedAt:       now,
	}

	saved, err := eng.Store().Create(ctx, job)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	eng.PublishScheduleUpdated(saved)
	response.Success(c, saved)
}

func (h *Handler) UpdateGroupSchedule(ctx context.Context, c *app.RequestContext) {
	eng, err := h.requireScheduler()
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	var input scheduler.UpdateJobInput
	if err := bindJSON(c, &input); err != nil {
		response.Reply(c, nil, err)
		return
	}
	groupID := strings.TrimSpace(c.Param("id"))
	jobID := strings.TrimSpace(c.Param("jobId"))
	group, err := h.fetchGroupForActor(ctx, groupID)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}

	job, err := eng.Store().Get(ctx, jobID)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	if job.GroupID != groupID {
		response.Reply(c, nil, errno.New(http.StatusNotFound, "NOT_FOUND", "定时任务不存在"))
		return
	}
	uid := actorID(c)
	if job.OwnerID != uid {
		response.Reply(c, nil, errno.New(http.StatusForbidden, "FORBIDDEN", "无权修改其他用户的定时任务"))
		return
	}

	wasEnabled := job.Enabled
	specChanged := false

	if input.Name != nil {
		job.Name = strings.TrimSpace(*input.Name)
	}
	if input.Prompt != nil {
		job.Prompt = strings.TrimSpace(*input.Prompt)
	}
	if input.AgentID != nil && strings.TrimSpace(*input.AgentID) != job.AgentID {
		agent, aErr := findOwnedGroupAgent(group, *input.AgentID, uid)
		if aErr != nil {
			response.Reply(c, nil, aErr)
			return
		}
		job.AgentID = agent.ID
		job.AgentName = agent.Name
	}
	if input.ScheduleType != nil {
		job.ScheduleType = strings.TrimSpace(*input.ScheduleType)
		specChanged = true
	}
	if input.CronExpr != nil {
		job.CronExpr = strings.TrimSpace(*input.CronExpr)
		specChanged = true
	}
	if input.IntervalMinutes != nil {
		job.IntervalMinutes = *input.IntervalMinutes
		specChanged = true
	}
	if input.RunAt != nil {
		job.RunAt = strings.TrimSpace(*input.RunAt)
		specChanged = true
	}
	if input.Timezone != nil {
		job.Timezone = strings.TrimSpace(*input.Timezone)
		specChanged = true
	}
	if input.Enabled != nil {
		job.Enabled = *input.Enabled
	}

	cleanSpec, err := scheduler.ValidateJobSpec(job.Name, job.Prompt, job.AgentID, job.Spec())
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	job.ScheduleType = cleanSpec.ScheduleType
	job.CronExpr = cleanSpec.CronExpr
	job.IntervalMinutes = cleanSpec.IntervalMinutes
	job.RunAt = cleanSpec.RunAt
	job.Timezone = cleanSpec.Timezone

	now := time.Now().UTC()
	if !job.Enabled {
		job.NextRunAt = nil
	} else if specChanged || !wasEnabled || job.NextRunAt == nil {
		next, cErr := scheduler.ComputeNextRun(cleanSpec, now)
		if cErr != nil {
			response.Reply(c, nil, cErr)
			return
		}
		if cleanSpec.ScheduleType == scheduler.ScheduleTypeOnce && next == nil {
			response.Reply(c, nil, errno.New(http.StatusBadRequest, "INVALID_ARGUMENT", "单次定时任务的执行时间必须晚于当前时间"))
			return
		}
		job.NextRunAt = next
	}
	job.UpdatedAt = now

	saved, err := eng.Store().Update(ctx, job)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	eng.PublishScheduleUpdated(saved)
	response.Success(c, saved)
}

func (h *Handler) DeleteGroupSchedule(ctx context.Context, c *app.RequestContext) {
	eng, err := h.requireScheduler()
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	groupID := strings.TrimSpace(c.Param("id"))
	jobID := strings.TrimSpace(c.Param("jobId"))
	if _, err := h.fetchGroupForActor(ctx, groupID); err != nil {
		response.Reply(c, nil, err)
		return
	}
	job, err := eng.Store().Get(ctx, jobID)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	if job.GroupID != groupID {
		response.Reply(c, nil, errno.New(http.StatusNotFound, "NOT_FOUND", "定时任务不存在"))
		return
	}
	if job.OwnerID != actorID(c) {
		response.Reply(c, nil, errno.New(http.StatusForbidden, "FORBIDDEN", "无权删除其他用户的定时任务"))
		return
	}
	if err := eng.Store().Delete(ctx, groupID, jobID); err != nil {
		response.Reply(c, nil, err)
		return
	}
	eng.PublishScheduleDeleted(job.WorkspaceID, job.GroupID, job.ID)
	response.Success(c, map[string]any{"deleted": true})
}

func (h *Handler) RunGroupScheduleNow(ctx context.Context, c *app.RequestContext) {
	eng, err := h.requireScheduler()
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	groupID := strings.TrimSpace(c.Param("id"))
	jobID := strings.TrimSpace(c.Param("jobId"))
	if _, err := h.fetchGroupForActor(ctx, groupID); err != nil {
		response.Reply(c, nil, err)
		return
	}
	job, err := eng.Store().Get(ctx, jobID)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	if job.GroupID != groupID {
		response.Reply(c, nil, errno.New(http.StatusNotFound, "NOT_FOUND", "定时任务不存在"))
		return
	}
	if job.OwnerID != actorID(c) {
		response.Reply(c, nil, errno.New(http.StatusForbidden, "FORBIDDEN", "无权触发其他用户的定时任务"))
		return
	}
	run, err := eng.TriggerJob(ctx, job, scheduler.TriggerManual)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	response.Success(c, run)
}

func (h *Handler) ListScheduledJobRuns(ctx context.Context, c *app.RequestContext) {
	eng, err := h.requireScheduler()
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	groupID := strings.TrimSpace(c.Param("id"))
	jobID := strings.TrimSpace(c.Param("jobId"))
	if _, err := h.fetchGroupForActor(ctx, groupID); err != nil {
		response.Reply(c, nil, err)
		return
	}
	job, err := eng.Store().Get(ctx, jobID)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	if job.GroupID != groupID {
		response.Reply(c, nil, errno.New(http.StatusNotFound, "NOT_FOUND", "定时任务不存在"))
		return
	}
	runs, err := eng.Store().ListRuns(ctx, jobID, 20)
	if err != nil {
		response.Reply(c, nil, err)
		return
	}
	response.Success(c, map[string]any{"runs": runs})
}
