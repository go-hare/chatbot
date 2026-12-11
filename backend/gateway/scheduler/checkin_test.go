package scheduler_test

import (
	"context"
	"fmt"
	"os"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"

	"chatbot/backend/gateway/daemonws"
	"chatbot/backend/gateway/dto"
	"chatbot/backend/gateway/scheduler"
	"chatbot/backend/gateway/sse"
	"chatbot/backend/kitex_gen/im"
	"chatbot/backend/kitex_gen/im/imservice"
	"chatbot/backend/pkg/boot"
	"github.com/cloudwego/kitex/client/callopt"
)

type checkinIMClient struct {
	imservice.Client

	mu               sync.Mutex
	agentsByOwner    map[string][]*im.AgentSender
	groupsByOwner    map[string][]*im.ChatGroup
	messagesByGroup  map[string][]*im.ChatMessage
	listGroupsCalls  int
	listMessagesCall int
}

func (c *checkinIMClient) ListAgents(ctx context.Context, _ *im.ListAgentsRequest, _ ...callopt.Option) (*im.ListAgentsResponse, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	var out []*im.AgentSender
	for _, list := range c.agentsByOwner {
		out = append(out, list...)
	}
	return &im.ListAgentsResponse{Agents: out}, nil
}

func (c *checkinIMClient) ListGroups(_ context.Context, _ *im.ListGroupsRequest, _ ...callopt.Option) (*im.ListGroupsResponse, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.listGroupsCalls++
	var out []*im.ChatGroup
	for _, list := range c.groupsByOwner {
		out = append(out, list...)
	}
	return &im.ListGroupsResponse{Groups: out}, nil
}

func (c *checkinIMClient) ListMessages(_ context.Context, req *im.ListMessagesRequest, _ ...callopt.Option) (*im.ListMessagesResponse, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.listMessagesCall++
	msgs := c.messagesByGroup[req.GroupId]
	cp := make([]*im.ChatMessage, len(msgs))
	copy(cp, msgs)
	return &im.ListMessagesResponse{Messages: cp}, nil
}

type checkinPresence struct {
	mu          sync.RWMutex
	online      []daemonws.OnlineAgentRef
	busyGroups  map[string]bool
	byAgentRT   map[string]string
}

func (p *checkinPresence) OnlineRuntimeForAgent(agentID string) (string, bool) {
	p.mu.RLock()
	defer p.mu.RUnlock()
	rt, ok := p.byAgentRT[agentID]
	return rt, ok
}

func (p *checkinPresence) ListOnlineAgents() []daemonws.OnlineAgentRef {
	p.mu.RLock()
	defer p.mu.RUnlock()
	out := make([]daemonws.OnlineAgentRef, len(p.online))
	copy(out, p.online)
	return out
}

func (p *checkinPresence) HasActiveGroupTask(groupID string) bool {
	p.mu.RLock()
	defer p.mu.RUnlock()
	return p.busyGroups[groupID]
}

func (p *checkinPresence) setBusy(groupID string, busy bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.busyGroups == nil {
		p.busyGroups = make(map[string]bool)
	}
	p.busyGroups[groupID] = busy
}

type checkinDispatch struct {
	workspaceID string
	ownerID     string
	requestID   string
	group       dto.ChatGroup
	agent       dto.Sender
	prompt      string
	replyToSeq  *int64
	onTerminal  func(status, messageID, errMsg string)
}

type fakeCheckinResponder struct {
	fakeResponder
	checkinCh chan checkinDispatch
}

func newFakeCheckinResponder() *fakeCheckinResponder {
	return &fakeCheckinResponder{
		fakeResponder: *newFakeResponder(),
		checkinCh:     make(chan checkinDispatch, 16),
	}
}

func (r *fakeCheckinResponder) TriggerForCheckin(
	workspaceID, ownerID, requestID string,
	group dto.ChatGroup,
	agent dto.Sender,
	prompt string,
	replyToSeq *int64,
	onTerminal func(status, messageID, errMsg string),
) {
	var seqCopy *int64
	if replyToSeq != nil {
		v := *replyToSeq
		seqCopy = &v
	}
	r.checkinCh <- checkinDispatch{
		workspaceID: workspaceID,
		ownerID:     ownerID,
		requestID:   requestID,
		group:       group,
		agent:       agent,
		prompt:      prompt,
		replyToSeq:  seqCopy,
		onTerminal:  onTerminal,
	}
}

func setupCheckinFixture(t *testing.T, intervalMinutes int32, initialLastSeq int64) (
	*scheduler.Engine,
	*scheduler.MemoryStore,
	*checkinIMClient,
	*checkinPresence,
	*fakeCheckinResponder,
	*time.Time,
) {
	t.Helper()
	store := scheduler.NewMemoryStore()
	now := time.Date(2026, 6, 1, 10, 0, 0, 0, time.UTC)

	imCli := &checkinIMClient{
		agentsByOwner: map[string][]*im.AgentSender{
			"user-self": {
				{
					Id:                  "agent-checker",
					OwnerId:             "user-self",
					Name:                "巡检助手",
					Platform:            "claude",
					WakeModeKind:        "checkin",
					WakeIntervalMinutes: intervalMinutes,
				},
			},
		},
		groupsByOwner: map[string][]*im.ChatGroup{
			"user-self": {
				{
					Id:          "grp-eng",
					WorkspaceId: "ws-default",
					Name:        "研发群",
					LastSeq:     initialLastSeq,
					Members: []*im.Sender{
						{Kind: "human", Id: "user-self", Name: "Lin"},
						{Kind: "agent", Id: "agent-checker", Name: "巡检助手", OwnerId: "user-self", WakeModeKind: "checkin", WakeIntervalMinutes: intervalMinutes},
					},
				},
			},
		},
		messagesByGroup: map[string][]*im.ChatMessage{},
	}

	pres := &checkinPresence{
		online: []daemonws.OnlineAgentRef{
			{AgentID: "agent-checker", OwnerID: "user-self", RuntimeID: "d1:claude"},
		},
		byAgentRT:  map[string]string{"agent-checker": "d1:claude"},
		busyGroups: map[string]bool{},
	}
	resp := newFakeCheckinResponder()
	hub := sse.NewEventHub()
	t.Cleanup(hub.Close)

	eng := scheduler.NewEngine(store, imCli, hub, pres, resp)
	eng.SetNowFunc(func() time.Time { return now })
	return eng, store, imCli, pres, resp, &now
}

func TestCheckinBaselineIntervalFilteringDispatchAndQuietFastPath(t *testing.T) {
	eng, store, imCli, _, resp, now := setupCheckinFixture(t, 15, 10)
	ctx := context.Background()

	// 1. First tick seeds baseline at group.LastSeq=10 without triggering historical spam.
	eng.TickCheckins(ctx)
	select {
	case d := <-resp.checkinCh:
		t.Fatalf("first baseline tick must not dispatch checkin: %+v", d)
	default:
	}
	cur, ok, err := store.GetCheckinCursor(ctx, "agent-checker", "grp-eng")
	if err != nil || !ok || cur.LastCheckedSeq != 10 || cur.LastStatus != scheduler.CheckinStatusBaseline {
		t.Fatalf("unexpected baseline cursor: %+v ok=%v err=%v", cur, ok, err)
	}

	// 2. New unread message arrives, but only 10 minutes elapsed (< 15m interval) -> must NOT trigger.
	imCli.groupsByOwner["user-self"][0].LastSeq = 17
	longText := strings.Repeat("字", 650)
	imCli.messagesByGroup["grp-eng"] = []*im.ChatMessage{
		{Id: "m10", Seq: 10, Text: "historical", Sender: &im.Sender{Kind: "human", Id: "user-self", Name: "Lin"}},
		{Id: "m11", Seq: 11, Kind: "system", Text: "成员加入了群聊"},
		{Id: "m12", Seq: 12, Status: "recalled", Text: "撤回的消息", Sender: &im.Sender{Kind: "human", Id: "user-self", Name: "Lin"}},
		{Id: "m13", Seq: 13, Text: "agent 自己的发言", Sender: &im.Sender{Kind: "agent", Id: "agent-checker", Name: "巡检助手"}},
		{Id: "m14", Seq: 14, Text: "已读消息", ReadByIds: []string{"agent-checker"}, Sender: &im.Sender{Kind: "human", Id: "user-self", Name: "Lin"}},
		{Id: "m15", Seq: 15, Text: longText, Sender: &im.Sender{Kind: "human", Id: "user-self", Name: "Lin"}},
		{Id: "m16", Seq: 16, Text: "请看看这个报错截图", Attachments: []*im.MessageAttachment{{Id: "a1"}, {Id: "a2"}}, Sender: &im.Sender{Kind: "human", Id: "user-zhou", Name: "Zhou"}},
		{Id: "m17", Seq: 17, Status: "streaming", Text: "正在生成中...", Sender: &im.Sender{Kind: "agent", Id: "agent-other", Name: "Codex"}},
	}

	*now = now.Add(10 * time.Minute)
	eng.TickCheckins(ctx)
	select {
	case d := <-resp.checkinCh:
		t.Fatalf("tick before interval elapsed must not dispatch: %+v", d)
	default:
	}

	// 3. Advance past 15m interval -> dispatches ONLY m15 & m16, advances cursor to 16 (not 17 because m17 is streaming).
	*now = now.Add(5 * time.Minute)
	eng.TickCheckins(ctx)

	var d checkinDispatch
	select {
	case d = <-resp.checkinCh:
	case <-time.After(time.Second):
		t.Fatal("expected checkin dispatch after interval elapsed")
	}

	if d.agent.ID != "agent-checker" || d.ownerID != "user-self" || d.group.ID != "grp-eng" {
		t.Fatalf("unexpected dispatch target: %+v", d)
	}
	if d.replyToSeq == nil || *d.replyToSeq != 16 {
		t.Fatalf("expected replyToSeq=16, got %v", d.replyToSeq)
	}
	// Verify filtering & formatting in prompt.
	for _, excluded := range []string{"historical", "成员加入了群聊", "撤回的消息", "agent 自己的发言", "已读消息", "正在生成中"} {
		if strings.Contains(d.prompt, excluded) {
			t.Fatalf("prompt should exclude %q, got:\n%s", excluded, d.prompt)
		}
	}
	if !strings.Contains(d.prompt, "Zhou：请看看这个报错截图 [附件 x2]") {
		t.Fatalf("prompt missing expected unread message with attachment hint:\n%s", d.prompt)
	}
	if !strings.Contains(d.prompt, strings.Repeat("字", 600)+"…") || strings.Contains(d.prompt, strings.Repeat("字", 601)) {
		t.Fatalf("prompt did not truncate 650-rune text to 600 runes with ellipsis:\n%s", d.prompt)
	}

	// Cursor must already be running at LastCheckedSeq=16 before terminal callback.
	curRunning, _, _ := store.GetCheckinCursor(ctx, "agent-checker", "grp-eng")
	if curRunning.LastStatus != scheduler.CheckinStatusRunning || curRunning.LastCheckedSeq != 16 {
		t.Fatalf("expected running cursor at seq 16, got %+v", curRunning)
	}

	// 4. Overlap guard: another tick while running must NOT double-dispatch even if time advances.
	*now = now.Add(20 * time.Minute)
	imCli.groupsByOwner["user-self"][0].LastSeq = 20
	imCli.messagesByGroup["grp-eng"] = append(imCli.messagesByGroup["grp-eng"], &im.ChatMessage{
		Id: "m20", Seq: 20, Text: "新消息到达", Sender: &im.Sender{Kind: "human", Id: "user-self", Name: "Lin"},
	})
	eng.TickCheckins(ctx)
	select {
	case dup := <-resp.checkinCh:
		t.Fatalf("overlap tick must not double-dispatch: %+v", dup)
	default:
	}

	// Complete first check-in -> cursor becomes succeeded.
	d.onTerminal(scheduler.CheckinStatusSucceeded, "msg-summary-1", "")
	curDone, _, _ := store.GetCheckinCursor(ctx, "agent-checker", "grp-eng")
	if curDone.LastStatus != scheduler.CheckinStatusSucceeded || curDone.LastError != "" {
		t.Fatalf("expected succeeded cursor after terminal callback, got %+v", curDone)
	}

	// 5. Quiet group fast-path: set LastSeq == LastCheckedSeq, advance interval -> advances LastCheckinAt to idle without ListMessages or responder dispatch.
	imCli.groupsByOwner["user-self"][0].LastSeq = curDone.LastCheckedSeq
	beforeListMsgs := imCli.listMessagesCall
	*now = curDone.LastCheckinAt.Add(15 * time.Minute)
	eng.TickCheckins(ctx)
	select {
	case unexpected := <-resp.checkinCh:
		t.Fatalf("quiet group must not dispatch: %+v", unexpected)
	default:
	}
	if imCli.listMessagesCall != beforeListMsgs {
		t.Fatalf("quiet group fast-path must skip ListMessages, calls before=%d after=%d", beforeListMsgs, imCli.listMessagesCall)
	}
	curIdle, _, _ := store.GetCheckinCursor(ctx, "agent-checker", "grp-eng")
	if curIdle.LastStatus != scheduler.CheckinStatusIdle || !curIdle.LastCheckinAt.Equal(*now) {
		t.Fatalf("expected idle cursor with advanced LastCheckinAt, got %+v", curIdle)
	}
}

func TestCheckinPromptCapsAt30UnreadMessages(t *testing.T) {
	eng, _, imCli, _, resp, now := setupCheckinFixture(t, 10, 0)
	ctx := context.Background()

	eng.TickCheckins(ctx) // seed baseline at seq 0

	imCli.groupsByOwner["user-self"][0].LastSeq = 35
	msgs := make([]*im.ChatMessage, 0, 35)
	for i := int64(1); i <= 35; i++ {
		msgs = append(msgs, &im.ChatMessage{
			Id:     fmt.Sprintf("m%d", i),
			Seq:    i,
			Text:   fmt.Sprintf("消息内容-%02d", i),
			Sender: &im.Sender{Kind: "human", Id: "user-self", Name: "Lin"},
		})
	}
	imCli.messagesByGroup["grp-eng"] = msgs

	*now = now.Add(10 * time.Minute)
	eng.TickCheckins(ctx)

	var d checkinDispatch
	select {
	case d = <-resp.checkinCh:
	case <-time.After(time.Second):
		t.Fatal("expected checkin dispatch")
	}
	defer d.onTerminal(scheduler.CheckinStatusSucceeded, "", "")

	if !strings.Contains(d.prompt, "已省略更早的 5 条") {
		t.Fatalf("expected prompt to mention 5 omitted messages:\n%s", d.prompt)
	}
	if strings.Contains(d.prompt, "消息内容-05") {
		t.Fatalf("prompt should omit message 5:\n%s", d.prompt)
	}
	if !strings.Contains(d.prompt, "消息内容-06") || !strings.Contains(d.prompt, "消息内容-35") {
		t.Fatalf("prompt should include latest 30 messages (6..35):\n%s", d.prompt)
	}
	if utf8.RuneCountInString(d.prompt) == 0 {
		t.Fatal("empty prompt")
	}
}

func TestCheckinBusyGroupProtectionAndSkippedBusyRetry(t *testing.T) {
	eng, store, imCli, pres, resp, now := setupCheckinFixture(t, 15, 5)
	ctx := context.Background()

	// Seed baseline at seq 5.
	eng.TickCheckins(ctx)
	baselineCur, _, _ := store.GetCheckinCursor(ctx, "agent-checker", "grp-eng")

	// Add unread message at seq 6 and advance past interval.
	imCli.groupsByOwner["user-self"][0].LastSeq = 6
	imCli.messagesByGroup["grp-eng"] = []*im.ChatMessage{
		{Id: "m6", Seq: 6, Text: "请巡检最新进展", Sender: &im.Sender{Kind: "human", Id: "user-self", Name: "Lin"}},
	}
	*now = now.Add(15 * time.Minute)

	// 1. Group is busy in Hub -> skips BEFORE ListMessages and does NOT advance cursor.
	pres.setBusy("grp-eng", true)
	eng.TickCheckins(ctx)
	select {
	case d := <-resp.checkinCh:
		t.Fatalf("busy group must not dispatch checkin: %+v", d)
	default:
	}
	afterBusy, _, _ := store.GetCheckinCursor(ctx, "agent-checker", "grp-eng")
	if afterBusy.LastCheckedSeq != baselineCur.LastCheckedSeq || !afterBusy.LastCheckinAt.Equal(baselineCur.LastCheckinAt) {
		t.Fatalf("busy skip must not advance cursor: before=%+v after=%+v", baselineCur, afterBusy)
	}

	// 2. Group becomes idle -> dispatches, then responder returns skipped_busy (late race) -> cursor rolls back so next tick retries!
	pres.setBusy("grp-eng", false)
	eng.TickCheckins(ctx)
	var d1 checkinDispatch
	select {
	case d1 = <-resp.checkinCh:
	case <-time.After(time.Second):
		t.Fatal("expected dispatch once group became idle")
	}
	d1.onTerminal(scheduler.CheckinStatusSkippedBusy, "", "群聊当前有进行中的回复，跳过本次巡检")

	rolledBack, _, _ := store.GetCheckinCursor(ctx, "agent-checker", "grp-eng")
	if rolledBack.LastCheckedSeq != 5 || !rolledBack.LastCheckinAt.Equal(baselineCur.LastCheckinAt) || rolledBack.LastStatus != scheduler.CheckinStatusSkippedBusy {
		t.Fatalf("skipped_busy must restore LastCheckedSeq & LastCheckinAt: %+v", rolledBack)
	}

	// 3. Immediate next tick retries and succeeds cleanly.
	eng.TickCheckins(ctx)
	var d2 checkinDispatch
	select {
	case d2 = <-resp.checkinCh:
	case <-time.After(time.Second):
		t.Fatal("expected retry dispatch after skipped_busy rollback")
	}
	d2.onTerminal(scheduler.CheckinStatusSucceeded, "msg-ok", "")

	finalCur, _, _ := store.GetCheckinCursor(ctx, "agent-checker", "grp-eng")
	if finalCur.LastCheckedSeq != 6 || finalCur.LastStatus != scheduler.CheckinStatusSucceeded {
		t.Fatalf("expected final cursor at seq 6 succeeded, got %+v", finalCur)
	}
}

func TestSyncAgentCheckinBaselineAndCleanup(t *testing.T) {
	eng, store, imCli, _, _, now := setupCheckinFixture(t, 15, 25)
	ctx := context.Background()

	// Switching to checkin seeds baseline at group.LastSeq=25.
	eng.SyncAgentCheckinBaseline(ctx, "user-self", "agent-checker", "checkin")
	cur, ok, err := store.GetCheckinCursor(ctx, "agent-checker", "grp-eng")
	if err != nil || !ok || cur.LastCheckedSeq != 25 || cur.LastStatus != scheduler.CheckinStatusBaseline || !cur.LastCheckinAt.Equal(*now) {
		t.Fatalf("unexpected synced baseline cursor: %+v ok=%v err=%v", cur, ok, err)
	}

	// Switching to oncall deletes cursors.
	eng.SyncAgentCheckinBaseline(ctx, "user-self", "agent-checker", "oncall")
	if _, ok, _ := store.GetCheckinCursor(ctx, "agent-checker", "grp-eng"); ok {
		t.Fatal("expected cursor to be deleted when switching away from checkin to oncall")
	}

	// Re-seed and switch to paused -> deletes cursors.
	eng.SyncAgentCheckinBaseline(ctx, "user-self", "agent-checker", "checkin")
	eng.SyncAgentCheckinBaseline(ctx, "user-self", "agent-checker", "paused")
	if _, ok, _ := store.GetCheckinCursor(ctx, "agent-checker", "grp-eng"); ok {
		t.Fatal("expected cursor to be deleted when switching away from checkin to paused")
	}

	// CleanupJobsForRemovedMember also deletes cursors for unmountedAgentIDs.
	eng.SyncAgentCheckinBaseline(ctx, "user-self", "agent-checker", "checkin")
	if err := eng.CleanupJobsForRemovedMember(ctx, "ws-default", "user-self", []string{"agent-checker"}); err != nil {
		t.Fatalf("CleanupJobsForRemovedMember failed: %v", err)
	}
	if _, ok, _ := store.GetCheckinCursor(ctx, "agent-checker", "grp-eng"); ok {
		t.Fatal("expected cursor to be deleted by CleanupJobsForRemovedMember")
	}

	// Non-checkin online agents should NOT cause unnecessary ListGroups calls during TickCheckins.
	imCli.agentsByOwner["user-self"][0].WakeModeKind = "oncall"
	beforeGroups := imCli.listGroupsCalls
	eng.TickCheckins(ctx)
	if imCli.listGroupsCalls != beforeGroups {
		t.Fatalf("TickCheckins should skip ListGroups when owner has no checkin agents, before=%d after=%d", beforeGroups, imCli.listGroupsCalls)
	}
}

func TestPostgresStoreCheckinCursorPersistence(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("TEST_DATABASE_DSN"))
	if dsn == "" {
		t.Skip("TEST_DATABASE_DSN 未设置，跳过 Postgres 定时巡检游标持久化测试")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	db, err := boot.InitDB(ctx, boot.DatabaseConf{
		DSN:                    dsn,
		MaxOpenConns:           5,
		MaxIdleConns:           2,
		ConnMaxLifetimeSeconds: 300,
		SQLLogLevel:            "warn",
	})
	if err != nil {
		t.Fatalf("boot.InitDB failed: %v", err)
	}
	defer db.Close()

	store, err := scheduler.NewPostgresStore(db)
	if err != nil {
		t.Fatalf("NewPostgresStore failed: %v", err)
	}

	agentID := "agent-pg-checkin-test"
	groupID := "grp-pg-checkin-test"
	t.Cleanup(func() {
		_ = store.DeleteCheckinCursorsForAgent(context.Background(), agentID)
	})

	now := time.Now().UTC().Truncate(time.Microsecond)
	saved, err := store.UpsertCheckinCursor(ctx, scheduler.AgentCheckinCursor{
		AgentID:        agentID,
		GroupID:        groupID,
		WorkspaceID:    "ws-default",
		LastCheckedSeq: 12,
		LastCheckinAt:  now,
		LastStatus:     scheduler.CheckinStatusBaseline,
		UpdatedAt:      now,
	})
	if err != nil || saved.LastCheckedSeq != 12 {
		t.Fatalf("first UpsertCheckinCursor failed: %+v %v", saved, err)
	}

	later := now.Add(15 * time.Minute)
	updated, err := store.UpsertCheckinCursor(ctx, scheduler.AgentCheckinCursor{
		AgentID:        agentID,
		GroupID:        groupID,
		WorkspaceID:    "ws-default",
		LastCheckedSeq: 25,
		LastCheckinAt:  later,
		LastStatus:     scheduler.CheckinStatusSucceeded,
		UpdatedAt:      later,
	})
	if err != nil || updated.LastCheckedSeq != 25 || updated.LastStatus != scheduler.CheckinStatusSucceeded {
		t.Fatalf("second UpsertCheckinCursor failed: %+v %v", updated, err)
	}

	got, ok, err := store.GetCheckinCursor(ctx, agentID, groupID)
	if err != nil || !ok || got.LastCheckedSeq != 25 || !got.LastCheckinAt.Equal(later) {
		t.Fatalf("GetCheckinCursor mismatch: %+v ok=%v err=%v", got, ok, err)
	}

	if err := store.DeleteCheckinCursorsForAgent(ctx, agentID); err != nil {
		t.Fatalf("DeleteCheckinCursorsForAgent failed: %v", err)
	}
	if _, ok, err := store.GetCheckinCursor(ctx, agentID, groupID); err != nil || ok {
		t.Fatalf("expected deleted cursor, got ok=%v err=%v", ok, err)
	}
}
